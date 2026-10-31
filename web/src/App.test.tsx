import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import indexHtml from "../index.html?raw";
import App from "./App";

const TOKEN = "header.payload.signature";

type Reply = Response | Promise<Response> | ((init: RequestInit) => Response | Promise<Response>);

interface Call {
  url: string;
  init: RequestInit;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Stub fetch with one queue of replies per path; record every call. */
function stubApi(routes: Record<string, Reply[]>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, init });
      const queue = routes[url];
      if (!queue || queue.length === 0) throw new Error(`unexpected request to ${url}`);
      const reply = queue.length > 1 ? queue.shift()! : queue[0];
      return typeof reply === "function" ? reply(init) : reply;
    }),
  );
  return calls;
}

function config(threshold = 0.5, timeout = 600): Reply[] {
  return [json({ hallucination_threshold: threshold, chat_timeout: timeout })];
}

// A factory, not one Response: a second sign-in would find the body already read.
function signedIn(): Reply[] {
  return [() => json({ access_token: TOKEN, token_type: "bearer" })];
}

/** A /chat reply that never arrives and fails only when its signal aborts. */
function abortable(init: RequestInit): Promise<Response> {
  return new Promise<Response>((_, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
}

function chatCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.url === "/api/chat");
}

function body(call: Call): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

async function signIn(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.type(screen.getByLabelText("Usuário"), "farmer");
  await user.type(screen.getByLabelText("Senha"), "correct horse");
  await user.click(screen.getByRole("button", { name: "Entrar" }));
  await screen.findByLabelText("Sua pergunta");
}

async function ask(user: ReturnType<typeof userEvent.setup>, question: string): Promise<void> {
  await user.clear(screen.getByLabelText("Sua pergunta"));
  await user.type(screen.getByLabelText("Sua pergunta"), question);
  await user.click(screen.getByRole("button", { name: "Enviar" }));
}

/** The state each agent head on the page reports, in page order. */
function heads(): (string | null)[] {
  return Array.from(document.querySelectorAll(".agent-head"), (head) =>
    head.getAttribute("data-state"),
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("web app", () => {
  it("sign_in_keeps_the_token_in_memory", async () => {
    const calls = stubApi({ "/api/config": config(), "/api/auth/token": signedIn() });
    const user = userEvent.setup();
    render(<App />);

    expect(screen.queryByLabelText("Sua pergunta")).toBeNull();
    await signIn(user);

    const login = calls.find((call) => call.url === "/api/auth/token")!;
    expect(login.init.method).toBe("POST");
    const form = new URLSearchParams(String(login.init.body));
    expect(form.get("username")).toBe("farmer");
    expect(form.get("password")).toBe("correct horse");
    await waitFor(() =>
      expect((screen.getByLabelText("Sua pergunta") as HTMLTextAreaElement).disabled).toBe(false),
    );
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).not.toContain(TOKEN);
  });

  it("a_question_carries_the_token_session_and_profile", async () => {
    const calls = stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [json({ answer: "Apply lime.", hallucination_score: 0.1 })],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await user.clear(screen.getByLabelText("Nome"));
    await user.type(screen.getByLabelText("Nome"), "Ana");
    await user.selectOptions(screen.getByLabelText("Nível de conhecimento"), "expert");
    await ask(user, "How do I correct soil acidity?");
    await screen.findByText("Apply lime.");

    const [chat] = chatCalls(calls);
    expect(chat.init.method).toBe("POST");
    expect(new Headers(chat.init.headers).get("Authorization")).toBe(`Bearer ${TOKEN}`);
    const sent = body(chat);
    expect(sent.question).toBe("How do I correct soil acidity?");
    expect(sent.profile).toEqual({ name: "Ana", expertise: "expert" });
    expect(typeof sent.session_id).toBe("string");
    expect(String(sent.session_id).length).toBeGreaterThan(0);
  });

  const failures: [string, Reply, RegExp][] = [
    [
      "a timeout",
      (init) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
      /ainda pode terminar/i,
    ],
    [
      "a body that stalls",
      // Headers arrive at once, then the body never ends: the timeout must cover it too.
      (init) =>
        new Response(
          new ReadableStream({
            start(stream) {
              init.signal?.addEventListener("abort", () =>
                stream.error(new DOMException("aborted", "AbortError")),
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      /ainda pode terminar/i,
    ],
    ["a 503", json({ detail: "unavailable" }, 503), /serviço está iniciando/i],
    ["a 504", json({ detail: "timeout" }, 504), /demorou mais que o limite/i],
    [
      "a network error",
      () => Promise.reject(new TypeError("Failed to fetch")),
      /conectar ao servidor/i,
    ],
  ];

  it.each(failures)(
    "a_failed_question_is_not_resent: %s",
    { timeout: 10_000 },
    async (_name, reply, message) => {
      // A 50 ms chat timeout, so the timeout case fires within the test.
      const calls = stubApi({
        "/api/config": config(0.5, 0.05),
        "/api/auth/token": signedIn(),
        "/api/chat": [reply],
      });
      const user = userEvent.setup();
      render(<App />);
      await signIn(user);

      await ask(user, "How much lime per hectare?");

      expect(await screen.findByRole("alert")).toHaveProperty(
        "textContent",
        expect.stringMatching(message),
      );
      // Well past a 1 s retry backoff, the shortest the Gradio page used.
      await new Promise((resolve) => setTimeout(resolve, 2500));
      expect(chatCalls(calls)).toHaveLength(1);
      expect((screen.getByLabelText("Sua pergunta") as HTMLTextAreaElement).value).toBe(
        "How much lime per hectare?",
      );
    },
  );

  it("the_settings_can_be_loaded_again", async () => {
    stubApi({
      "/api/config": [json({ detail: "error" }, 500), ...config()],
      "/api/auth/token": signedIn(),
      "/api/chat": [json({ answer: "Apply lime.", hallucination_score: 0.1 })],
    });
    const user = userEvent.setup();
    render(<App />);

    expect((await screen.findByRole("alert")).textContent).toMatch(/configurações da página/i);
    await user.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

    await signIn(user);
    await ask(user, "How much lime per hectare?");
    await screen.findByText("Apply lime.");
  });

  it("another_account_starts_a_clean_conversation", async () => {
    const calls = stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [
        json({ answer: "First answer.", hallucination_score: 0.1 }),
        json({ detail: "Could not validate credentials" }, 401),
        json({ answer: "Other answer.", hallucination_score: 0.1 }),
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);
    await ask(user, "First question?");
    await screen.findByText("First answer.");
    await ask(user, "Second question?");
    await screen.findByRole("button", { name: "Entrar" });

    await user.clear(screen.getByLabelText("Usuário"));
    await user.type(screen.getByLabelText("Usuário"), "other");
    await user.type(screen.getByLabelText("Senha"), "battery staple");
    await user.click(screen.getByRole("button", { name: "Entrar" }));
    await screen.findByText("Conta: other");

    expect(screen.queryByText("First answer.")).toBeNull();
    await ask(user, "Third question?");
    await screen.findByText("Other answer.");
    const [first, , third] = chatCalls(calls);
    expect(body(third).session_id).not.toBe(body(first).session_id);
  });

  it("the_same_account_signing_in_again_keeps_the_conversation", async () => {
    const calls = stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [
        json({ answer: "First answer.", hallucination_score: 0.1 }),
        json({ detail: "Could not validate credentials" }, 401),
        json({ answer: "Later answer.", hallucination_score: 0.1 }),
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);
    await ask(user, "First question?");
    await screen.findByText("First answer.");
    await ask(user, "Second question?");
    await screen.findByRole("button", { name: "Entrar" });

    await user.type(screen.getByLabelText("Senha"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Entrar" }));
    await screen.findByText("Conta: farmer");

    expect(screen.getByText("First answer.")).toBeTruthy();
    await ask(user, "Third question?");
    await screen.findByText("Later answer.");
    const [first, , third] = chatCalls(calls);
    expect(body(third).session_id).toBe(body(first).session_id);
  });

  it("unauthorized_signs_out", async () => {
    stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [json({ detail: "Could not validate credentials" }, 401)],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await ask(user, "How much lime per hectare?");

    expect((await screen.findByRole("alert")).textContent).toMatch(/entre de novo/i);
    expect(screen.queryByLabelText("Sua pergunta")).toBeNull();
    expect(screen.getByRole("button", { name: "Entrar" })).toBeTruthy();
  });

  it("each_score_sits_under_its_answer", async () => {
    stubApi({
      "/api/config": config(0.5),
      "/api/auth/token": signedIn(),
      "/api/chat": [
        json({ answer: "First answer.", hallucination_score: 0.1 }),
        json({ answer: "Second answer.", hallucination_score: 0.9 }),
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await ask(user, "First question?");
    await screen.findByText("First answer.");
    await ask(user, "Second question?");
    await screen.findByText("Second answer.");

    const first = screen.getByText("First answer.").closest("article")!;
    const second = screen.getByText("Second answer.").closest("article")!;
    expect(within(first).getByText(/0,10/)).toBeTruthy();
    expect(within(first).getByText("baixo")).toBeTruthy();
    expect(within(second).getByText(/0,90/)).toBeTruthy();
    expect(within(second).getByText("alto")).toBeTruthy();
  });

  it("new_session_keeps_the_sign_in", async () => {
    const calls = stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [json({ answer: "An answer.", hallucination_score: 0.1 })],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await ask(user, "First question?");
    await screen.findByText("An answer.");
    await user.click(screen.getByRole("button", { name: "Nova conversa" }));

    expect(screen.queryByText("An answer.")).toBeNull();
    await ask(user, "Second question?");
    await waitFor(() => expect(chatCalls(calls)).toHaveLength(2));

    const [before, after] = chatCalls(calls);
    expect(body(after).session_id).not.toBe(body(before).session_id);
    expect(new Headers(after.init.headers).get("Authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("starts_without_a_secure_context", async () => {
    // Over plain HTTP on a LAN address the browser offers getRandomValues but not
    // randomUUID, which exists only in a secure context.
    const { getRandomValues } = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: getRandomValues.bind(globalThis.crypto) });
    const calls = stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [json({ answer: "An answer.", hallucination_score: 0.1 })],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await ask(user, "First question?");
    await screen.findByText("An answer.");
    await user.click(screen.getByRole("button", { name: "Nova conversa" }));
    await ask(user, "Second question?");
    await waitFor(() => expect(chatCalls(calls)).toHaveLength(2));

    const [before, after] = chatCalls(calls).map((call) => String(body(call).session_id));
    expect(before).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(after).not.toBe(before);
  });

  it("a_draft_typed_while_waiting_is_kept", async () => {
    let answer: (response: Response) => void = () => {};
    stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [() => new Promise<Response>((resolve) => (answer = resolve))],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await ask(user, "First question?");
    await screen.findByText(/consultando o boletim 100/i);
    await user.clear(screen.getByLabelText("Sua pergunta"));
    await user.type(screen.getByLabelText("Sua pergunta"), "Next question?");
    answer(json({ answer: "An answer.", hallucination_score: 0.1 }));
    await screen.findByText("An answer.");

    expect((screen.getByLabelText("Sua pergunta") as HTMLTextAreaElement).value).toBe(
      "Next question?",
    );
  });

  it("markdown_renders_without_html", async () => {
    stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [
        json({
          answer: "Use **dolomitic lime**.\n\n<img src=x onerror=alert(1)>",
          hallucination_score: 0.1,
        }),
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await ask(user, "Which lime?");

    const bold = await screen.findByText("dolomitic lime");
    expect(bold.tagName).toBe("STRONG");
    const answer = bold.closest("article")!;
    expect(answer.querySelector("img")).toBeNull();
    expect(answer.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("user_copy_is_portuguese", async () => {
    stubApi({ "/api/config": config(), "/api/auth/token": signedIn() });
    const user = userEvent.setup();
    render(<App />);

    for (const label of ["Usuário", "Senha"]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "Entrar" })).toBeTruthy();
    await signIn(user);
    for (const label of ["Nome", "Nível de conhecimento", "Sua pergunta"]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    for (const name of ["Nova conversa", "Sair", "Enviar"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    expect(indexHtml).toContain('<html lang="pt-BR">');
  });

  it("sign_in_has_its_own_screen", async () => {
    stubApi({ "/api/config": config(), "/api/auth/token": signedIn() });
    const user = userEvent.setup();
    render(<App />);

    expect(screen.getByLabelText("Usuário")).toBeTruthy();
    expect(screen.queryByLabelText("Sua pergunta")).toBeNull();
    expect(screen.queryByRole("button", { name: "Nova conversa" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();

    await signIn(user);
    expect(screen.queryByLabelText("Usuário")).toBeNull();
    expect(screen.queryByLabelText("Senha")).toBeNull();
    expect(screen.getByLabelText("Sua pergunta")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Nova conversa" })).toBeTruthy();
  });

  it("sign_out_clears_the_conversation", async () => {
    let answer: (response: Response) => void = () => {};
    const calls = stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [
        json({ answer: "First answer.", hallucination_score: 0.1 }),
        () => new Promise<Response>((resolve) => (answer = resolve)),
        json({ answer: "Later answer.", hallucination_score: 0.1 }),
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);
    await user.clear(screen.getByLabelText("Nome"));
    await user.type(screen.getByLabelText("Nome"), "Ana");
    await ask(user, "First question?");
    await screen.findByText("First answer.");

    // A pending question keeps "Sair" disabled: its answer must not land after sign-out.
    await ask(user, "Second question?");
    await screen.findByText(/consultando o boletim 100/i);
    expect((screen.getByRole("button", { name: "Sair" }) as HTMLButtonElement).disabled).toBe(true);
    answer(json({ answer: "Second answer.", hallucination_score: 0.1 }));
    await screen.findByText("Second answer.");

    await user.type(screen.getByLabelText("Sua pergunta"), "A draft");
    await user.click(screen.getByRole("button", { name: "Sair" }));
    expect((screen.getByLabelText("Usuário") as HTMLInputElement).value).toBe("");
    expect(screen.queryByLabelText("Sua pergunta")).toBeNull();

    await signIn(user);
    expect(screen.queryByText("First answer.")).toBeNull();
    expect(screen.queryByText("Second answer.")).toBeNull();
    expect((screen.getByLabelText("Nome") as HTMLInputElement).value).toBe("Produtor");
    expect((screen.getByLabelText("Sua pergunta") as HTMLTextAreaElement).value).toBe("");
    await ask(user, "Third question?");
    await screen.findByText("Later answer.");
    const [first, , third] = chatCalls(calls);
    expect(body(third).session_id).not.toBe(body(first).session_id);
  });

  it("the_agent_head_follows_the_request", async () => {
    let answer: (response: Response) => void = () => {};
    stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [
        () => new Promise<Response>((resolve) => (answer = resolve)),
        json({ detail: "unavailable" }, 503),
        abortable,
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);
    expect(heads()).toEqual(["idle"]);

    // Text in the composer turns the empty conversation's head to the reader.
    await user.type(screen.getByLabelText("Sua pergunta"), "First");
    expect(heads()).toEqual(["attentive"]);
    await user.clear(screen.getByLabelText("Sua pergunta"));
    expect(heads()).toEqual(["idle"]);

    await ask(user, "First question?");
    await waitFor(() => expect(heads()).toEqual(["processing"]));
    // A request that stays pending keeps the state: nothing advances it on a timer.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(heads()).toEqual(["processing"]);

    answer(json({ answer: "An answer.", hallucination_score: 0.1 }));
    await screen.findByText("An answer.");
    expect(heads()).toEqual(["done"]);

    await ask(user, "Second question?");
    await screen.findByRole("alert");
    expect(heads()).toEqual(["done", "error"]);

    await ask(user, "Third question?");
    await user.click(await screen.findByRole("button", { name: "Cancelar" }));
    await screen.findByText("Você cancelou esta pergunta.");
    expect(heads()).toEqual(["done", "error"]);
  });

  it("tables_render", async () => {
    stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [
        json({
          answer: "| Cultura | Dose |\n| --- | --- |\n| Soja | 2 t/ha |",
          hallucination_score: 0.1,
        }),
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await ask(user, "Which dose?");

    const table = await screen.findByRole("table");
    expect(within(table).getByRole("cell", { name: "Soja" })).toBeTruthy();
    expect(within(table).getByRole("cell", { name: "2 t/ha" })).toBeTruthy();
  });

  it("each_message_shows_its_time", async () => {
    const sentAt = new Date("2026-10-30T13:05:00Z");
    const arrivedAt = new Date("2026-10-30T13:09:00Z");
    // Only Date is faked: the timers the test helpers wait on keep running.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      stubApi({
        "/api/config": config(),
        "/api/auth/token": signedIn(),
        "/api/chat": [
          () => {
            vi.setSystemTime(arrivedAt);
            return json({ answer: "An answer.", hallucination_score: 0.1 });
          },
        ],
      });
      const user = userEvent.setup();
      render(<App />);
      await signIn(user);

      vi.setSystemTime(sentAt);
      await ask(user, "First question?");
      await screen.findByText("An answer.");

      const question = screen.getByText("First question?").closest("li")!;
      const answer = screen.getByText("An answer.").closest("article")!;
      expect(question.querySelector("time")!.dateTime).toBe(sentAt.toISOString());
      expect(answer.querySelector("time")!.dateTime).toBe(arrivedAt.toISOString());
    } finally {
      vi.useRealTimers();
    }
  });

  it("a_failed_question_stays_visible", async () => {
    let fail: (response: Response) => void = () => {};
    stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [() => new Promise<Response>((resolve) => (fail = resolve))],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await ask(user, "Which lime?");
    await screen.findByText(/consultando o boletim 100/i);
    await user.clear(screen.getByLabelText("Sua pergunta"));
    await user.type(screen.getByLabelText("Sua pergunta"), "A new draft");
    fail(json({ detail: "unavailable" }, 503));

    const error = await screen.findByRole("alert");
    const entry = error.closest("li")!;
    expect(within(entry).getByText("Which lime?")).toBeTruthy();
    expect((screen.getByLabelText("Sua pergunta") as HTMLTextAreaElement).value).toBe(
      "A new draft",
    );
  });

  it("reading_back_is_not_interrupted", async () => {
    let answer: (response: Response) => void = () => {};
    stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [
        json({ answer: "First answer.", hallucination_score: 0.1 }),
        () => new Promise<Response>((resolve) => (answer = resolve)),
      ],
    });
    // jsdom has no layout: the scroll calls and the chat's geometry are set by hand.
    const scrolls = vi.fn();
    Element.prototype.scrollIntoView = scrolls;
    try {
      const user = userEvent.setup();
      render(<App />);
      await signIn(user);
      await ask(user, "First question?");
      await screen.findByText("First answer.");

      scrolls.mockClear();
      await ask(user, "Second question?");
      await screen.findByText(/consultando o boletim 100/i);
      expect(scrolls).toHaveBeenCalled();

      const chat = document.querySelector(".chat")!;
      Object.defineProperty(chat, "scrollHeight", { value: 2000, configurable: true });
      Object.defineProperty(chat, "clientHeight", { value: 500, configurable: true });
      chat.scrollTop = 0;
      fireEvent.scroll(chat);
      scrolls.mockClear();
      answer(json({ answer: "Second answer.", hallucination_score: 0.1 }));
      await screen.findByText("Second answer.");

      expect(scrolls).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("copy_needs_a_clipboard: with a clipboard", async () => {
    stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [json({ answer: "Use **lime**.", hallucination_score: 0.1 })],
    });
    // setup() puts its own clipboard stub on navigator.
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await ask(user, "Which lime?");
    await screen.findByText("lime");
    await user.click(screen.getByRole("button", { name: "Copiar" }));

    expect(await navigator.clipboard.readText()).toBe("Use **lime**.");
  });

  it("copy_needs_a_clipboard: a refused write", async () => {
    stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [json({ answer: "An answer.", hallucination_score: 0.1 })],
    });
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new DOMException("Write permission denied.", "NotAllowedError"),
    );
    render(<App />);
    await signIn(user);
    await ask(user, "First question?");
    await screen.findByText("An answer.");

    await user.click(screen.getByRole("button", { name: "Copiar" }));

    expect(await screen.findByRole("button", { name: "Falha ao copiar" })).toBeTruthy();
  });

  it("copy_needs_a_clipboard: without a clipboard", async () => {
    stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [json({ answer: "An answer.", hallucination_score: 0.1 })],
    });
    const user = userEvent.setup();
    // A plain-HTTP origin has no clipboard API.
    const own = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    try {
      render(<App />);
      await signIn(user);
      await ask(user, "First question?");
      await screen.findByText("An answer.");

      expect(screen.queryByRole("button", { name: /copiar/i })).toBeNull();
    } finally {
      if (own) Object.defineProperty(navigator, "clipboard", own);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("the_menu_toggles_the_sidebar", async () => {
    stubApi({ "/api/config": config(), "/api/auth/token": signedIn() });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    const menu = screen.getByRole("button", { name: "Menu" });
    const sidebar = document.getElementById(menu.getAttribute("aria-controls")!)!;
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    expect(sidebar.dataset.open).toBe("false");

    await user.click(menu);
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    expect(sidebar.dataset.open).toBe("true");

    await user.click(menu);
    expect(menu.getAttribute("aria-expanded")).toBe("false");
  });

  it("sign_up_creates_the_account_and_signs_in", async () => {
    const calls = stubApi({
      "/api/config": config(),
      "/api/auth/register": [json({ message: "User registered", username: "new_farmer" }, 201)],
      "/api/auth/token": signedIn(),
    });
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Criar conta" }));
    expect(screen.getByRole("heading", { name: "Criar conta" })).toBeTruthy();
    await user.type(screen.getByLabelText("Usuário"), "new_farmer");
    await user.type(screen.getByLabelText("Senha"), "long enough");
    await user.click(screen.getByRole("button", { name: "Criar conta" }));
    await screen.findByLabelText("Sua pergunta");

    const urls = calls.map((call) => call.url);
    expect(urls.indexOf("/api/auth/register")).toBeGreaterThanOrEqual(0);
    expect(urls.indexOf("/api/auth/register")).toBeLessThan(urls.indexOf("/api/auth/token"));
    const register = calls.find((call) => call.url === "/api/auth/register")!;
    expect(register.init.method).toBe("POST");
    expect(new Headers(register.init.headers).get("Content-Type")).toBe("application/json");
    expect(body(register)).toEqual({ username: "new_farmer", password: "long enough" });
    const login = new URLSearchParams(
      String(calls.find((call) => call.url === "/api/auth/token")!.init.body),
    );
    expect(login.get("username")).toBe("new_farmer");
    expect(login.get("password")).toBe("long enough");
  });

  it("sign_up_checks_the_fields_first", async () => {
    const calls = stubApi({ "/api/config": config() });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Criar conta" }));

    const name = screen.getByLabelText("Usuário");
    const password = screen.getByLabelText("Senha");
    await user.type(name, "two words");
    await user.type(password, "1234567");
    await user.click(screen.getByRole("button", { name: "Criar conta" }));

    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(password.getAttribute("aria-invalid")).toBe("true");
    const described = (field: HTMLElement) =>
      (field.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ");
    expect(described(name)).toMatch(/letras, números/i);
    expect(described(password)).toMatch(/8 a 128 caracteres/i);
    expect(calls.some((call) => call.url === "/api/auth/register")).toBe(false);
  });

  it("sign_up_explains_a_taken_name", async () => {
    stubApi({
      "/api/config": config(),
      "/api/auth/register": [json({ detail: "Username already registered" }, 400)],
    });
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Criar conta" }));
    await user.type(screen.getByLabelText("Usuário"), "farmer");
    await user.type(screen.getByLabelText("Senha"), "long enough");
    await user.click(screen.getByRole("button", { name: "Criar conta" }));

    expect((await screen.findByRole("alert")).textContent).toMatch(/esse usuário já existe/i);
    expect(screen.getByRole("heading", { name: "Criar conta" })).toBeTruthy();
    expect(screen.queryByLabelText("Sua pergunta")).toBeNull();
  });

  it("sign_up_and_sign_in_switch", async () => {
    stubApi({ "/api/config": config() });
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByRole("heading", { name: "Entrar" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Criar conta" }));
    expect(screen.getByRole("heading", { name: "Criar conta" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Entrar" }));

    expect(screen.getByRole("heading", { name: "Entrar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Entrar" }).getAttribute("type")).toBe("submit");
  });

  const plainFailures: [string, Reply][] = [
    ["a network error", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a 503", json({ detail: "unavailable" }, 503)],
    ["a 504", json({ detail: "timeout" }, 504)],
    ["a timeout", abortable],
    ["a 429", json({ detail: "rate limited" }, 429)],
    ["a 500", json({ detail: "boom" }, 500)],
    ["a 422", json({ detail: "invalid" }, 422)],
  ];

  it.each(plainFailures)("errors_name_no_backend: %s", async (_name, reply) => {
    // A 50 ms chat timeout, so the timeout case fires within the test.
    stubApi({
      "/api/config": config(0.5, 0.05),
      "/api/auth/token": signedIn(),
      "/api/chat": [reply],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await ask(user, "How much lime per hectare?");

    const text = (await screen.findByRole("alert")).textContent ?? "";
    expect(text.startsWith("Não foi possível responder agora.")).toBe(true);
    expect(text).not.toMatch(/ollama|qdrant|gateway|\bapi\b/i);
    expect(text).not.toMatch(/\b\d{3}\b/);
  });

  it("retry_sends_the_same_question_once", async () => {
    const calls = stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [
        json({ detail: "unavailable" }, 503),
        json({ answer: "Apply lime.", hallucination_score: 0.1 }),
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);
    await ask(user, "How much lime per hectare?");
    await screen.findByRole("alert");

    await user.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByText("Apply lime.");

    expect(screen.queryByRole("alert")).toBeNull();
    expect(chatCalls(calls)).toHaveLength(2);
    const [first, second] = chatCalls(calls);
    expect(body(second).question).toBe(body(first).question);
  });

  it("a_rejected_question_goes_back_to_the_composer", async () => {
    const calls = stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [json({ detail: "invalid" }, 422)],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);
    await ask(user, "How much lime per hectare?");
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();

    const field = screen.getByLabelText("Sua pergunta") as HTMLTextAreaElement;
    await user.clear(field);
    await user.click(screen.getByRole("button", { name: "Editar pergunta" }));

    expect(field.value).toBe("How much lime per hectare?");
    expect(document.activeElement).toBe(field);
    expect(chatCalls(calls)).toHaveLength(1);
  });

  it("waiting_shows_the_elapsed_time", { timeout: 10_000 }, async () => {
    const sentAt = new Date("2026-10-30T13:05:00Z");
    // Only Date is faked: the page's one-second interval keeps running on real time.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      stubApi({
        "/api/config": config(),
        "/api/auth/token": signedIn(),
        "/api/chat": [() => new Promise<Response>(() => {})],
      });
      const user = userEvent.setup();
      render(<App />);
      await signIn(user);

      vi.setSystemTime(sentAt);
      await ask(user, "First question?");
      expect((await screen.findByRole("status")).textContent).toBe("Consultando o Boletim 100");
      expect(screen.getByText("0 s")).toBeTruthy();

      vi.setSystemTime(new Date(sentAt.getTime() + 8_000));
      expect(await screen.findByText("8 s", undefined, { timeout: 2500 })).toBeTruthy();
      vi.setSystemTime(new Date(sentAt.getTime() + 72_000));
      expect(await screen.findByText("1 min 12 s", undefined, { timeout: 2500 })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancel_stops_the_wait", async () => {
    let signal: AbortSignal | undefined;
    const calls = stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [
        (init) => {
          signal = init.signal ?? undefined;
          return abortable(init);
        },
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);
    await ask(user, "Which lime?");

    await user.click(await screen.findByRole("button", { name: "Cancelar" }));

    expect(await screen.findByText("Você cancelou esta pergunta.")).toBeTruthy();
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    expect(screen.queryByText(/demorou mais que o limite/i)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(chatCalls(calls)).toHaveLength(1);
  });

  it("examples_fill_the_composer", async () => {
    const calls = stubApi({ "/api/config": config(), "/api/auth/token": signedIn() });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    await user.click(screen.getByRole("button", { name: "Como calcular a dose de calcário?" }));

    const field = screen.getByLabelText("Sua pergunta") as HTMLTextAreaElement;
    expect(field.value).toBe("Como calcular a dose de calcário?");
    expect(document.activeElement).toBe(field);
    expect(chatCalls(calls)).toHaveLength(0);
  });

  it("the_score_reads_as_risk_of_error", async () => {
    stubApi({
      "/api/config": config(0.5),
      "/api/auth/token": signedIn(),
      "/api/chat": [
        json({ answer: "First answer.", hallucination_score: 0.1 }),
        json({ answer: "Second answer.", hallucination_score: 0.9 }),
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);
    await ask(user, "First question?");
    await screen.findByText("First answer.");
    await ask(user, "Second question?");
    await screen.findByText("Second answer.");

    const score = (answer: string) =>
      screen.getByText(answer).closest("article")?.querySelector(".score")?.textContent;
    expect(score("First answer.")).toBe("Risco de erro: baixo (pontuação 0,10)");
    expect(score("Second answer.")).toBe("Risco de erro: alto (pontuação 0,90)");
  });

  it("the_profile_lives_in_the_footer", async () => {
    const calls = stubApi({
      "/api/config": config(),
      "/api/auth/token": signedIn(),
      "/api/chat": [json({ answer: "An answer.", hallucination_score: 0.1 })],
    });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    const profile = document.querySelector<HTMLElement>("#sidebar details");
    expect(profile).not.toBeNull();
    const summary = profile!.querySelector("summary")!;
    expect(summary.textContent).toContain("Produtor");
    expect(summary.textContent).toContain("Intermediário");

    await user.click(summary);
    expect(within(profile!).getByLabelText("Nome")).toBeTruthy();
    expect(within(profile!).getByText("Conta: farmer")).toBeTruthy();
    await user.selectOptions(within(profile!).getByLabelText("Nível de conhecimento"), "expert");
    expect(summary.textContent).toContain("Especialista");

    await ask(user, "First question?");
    await screen.findByText("An answer.");
    const sessionId = String(body(chatCalls(calls)[0]).session_id);
    expect(document.body.textContent).not.toContain(sessionId.slice(0, 8));
    expect(screen.queryByText(/conectado como/i)).toBeNull();
  });

  it("the_brand_is_text", async () => {
    stubApi({ "/api/config": config(), "/api/auth/token": signedIn() });
    const user = userEvent.setup();
    render(<App />);
    await signIn(user);

    const sidebar = document.getElementById("sidebar")!;
    expect(sidebar.querySelector(".wordmark")?.textContent).toBe("SmartB100");
    expect(within(sidebar).queryByRole("img", { name: "SmartB100" })).toBeNull();
  });

  it("the_page_declares_its_theme_colour", () => {
    expect(indexHtml).toContain('<meta name="theme-color" content="#F5F6F3" />');
  });
});
