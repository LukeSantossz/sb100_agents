import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

import mark from "../../docs/brand/smartb100-mark.svg";
import AgentHead from "./AgentHead";
import {
  ApiError,
  type Expertise,
  PASSWORD_MAX,
  PASSWORD_MIN,
  type PageConfig,
  USERNAME_PATTERN,
  askQuestion,
  fetchConfig,
  register,
  signIn,
} from "./api";
import { BAND_LABELS, classifyScore, formatScore } from "./score";

interface Turn {
  id: number;
  question: string;
  askedAt: Date;
  answer: string;
  answeredAt: Date;
  score: number;
}

interface Pending {
  question: string;
  askedAt: Date;
}

interface Failure extends Pending {
  message: string;
  /** A rejected question is edited, not resent; a cancelled one has no cause to show. */
  kind: "failed" | "rejected" | "cancelled";
}

type Mode = "sign-in" | "sign-up";

interface FieldErrors {
  username?: string;
  password?: string;
}

// How close to the bottom, in pixels, still counts as reading the newest message.
const NEAR_BOTTOM = 80;

const EXPERTISE: [Expertise, string][] = [
  ["beginner", "Iniciante"],
  ["intermediate", "Intermediário"],
  ["expert", "Especialista"],
];

const EXAMPLES = [
  "Como calcular a dose de calcário?",
  "Quanto de fósforo usar no milho?",
  "O que é saturação por bases?",
];

const DEFAULT_NAME = "Produtor";
const DEFAULT_EXPERTISE: Expertise = "intermediate";

const REMARK_PLUGINS = [remarkGfm];

const FAILED_LEAD = "Não foi possível responder agora.";

function userMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : "Algo deu errado. Tente de novo.";
}

// A v4 UUID from getRandomValues. crypto.randomUUID exists only in a secure context,
// and the Docker page is plain HTTP when opened from another machine on the LAN.
function newSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

// navigator.clipboard, like randomUUID, exists only in a secure context. Without it a
// copy button would do nothing, so none is shown.
function hasClipboard(): boolean {
  return typeof navigator !== "undefined" && navigator.clipboard !== undefined;
}

/** The API's own rules for a new account, so a request that would fail is never sent. */
function checkAccount(username: string, password: string): FieldErrors {
  const errors: FieldErrors = {};
  if (!USERNAME_PATTERN.test(username)) {
    errors.username = "Use de 1 a 50 letras, números, - ou _, sem espaços.";
  }
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    errors.password = `A senha precisa de ${PASSWORD_MIN} a ${PASSWORD_MAX} caracteres.`;
  }
  return errors;
}

/** "8 s", then "1 min 12 s" from one minute on. */
function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** The mark beside the name set in the page font, so the name reads as text. */
function Brand() {
  return (
    <p className="brand">
      <img src={mark} alt="" width="28" height="28" />
      <span className="wordmark">
        Smart<b>B100</b>
      </span>
    </p>
  );
}

/** The browser's clock at send or arrival; the API returns no timestamp. */
function Time({ at }: { at: Date }) {
  return (
    <time dateTime={at.toISOString()}>
      {at.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
    </time>
  );
}

function Score({ score, threshold }: { score: number; threshold: number }) {
  const band = classifyScore(score, threshold);
  return (
    <p className={`score score-${band}`}>
      Risco de erro: <strong>{BAND_LABELS[band]}</strong> (pontuação {formatScore(score)})
    </p>
  );
}

function Question({ text, at }: { text: string; at: Date }) {
  return (
    <div className="question">
      <p>{text}</p>
      <Time at={at} />
    </div>
  );
}

/**
 * The pending answer. Only the fixed text is a live region: the elapsed time changes
 * every second and would otherwise interrupt a screen reader each time.
 */
function Waiting({ since, onCancel }: { since: Date; onCancel: () => void }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const seconds = Math.max(0, Math.floor((now - since.getTime()) / 1000));
  return (
    <div className="waiting">
      <p role="status">Consultando o Boletim 100</p>
      <time dateTime={`PT${seconds}S`}>{formatElapsed(seconds)}</time>
      <button type="button" className="quiet" onClick={onCancel}>
        Cancelar
      </button>
    </div>
  );
}

const COPY_LABELS = { idle: "Copiar", copied: "Copiado", failed: "Falha ao copiar" };

function CopyButton({ text }: { text: string }) {
  const [status, setStatus] = useState<keyof typeof COPY_LABELS>("idle");

  useEffect(() => {
    if (status === "idle") return;
    const timer = setTimeout(() => setStatus("idle"), 2000);
    return () => clearTimeout(timer);
  }, [status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      // A denied permission copies nothing; say so rather than look unchanged.
      setStatus("failed");
    }
  }

  return (
    <button type="button" className="quiet" onClick={() => void copy()}>
      {COPY_LABELS[status]}
    </button>
  );
}

export default function App() {
  const [config, setConfig] = useState<PageConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  // The token lives in this state only: a reload signs the user out, and no
  // script on the page can read it back from storage.
  const [token, setToken] = useState<string | null>(null);
  const [signedInAs, setSignedInAs] = useState("");
  const [mode, setMode] = useState<Mode>("sign-in");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const [name, setName] = useState(DEFAULT_NAME);
  const [expertise, setExpertise] = useState<Expertise>(DEFAULT_EXPERTISE);
  const [sessionId, setSessionId] = useState(newSessionId);

  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [chatError, setChatError] = useState<Failure | null>(null);

  // Below 48rem the sidebar is closed until the Menu button opens it.
  const [menuOpen, setMenuOpen] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const chat = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);
  const cancel = useRef<AbortController | null>(null);
  const canCopy = hasClipboard();

  function loadConfig() {
    setConfigError(null);
    fetchConfig()
      .then(setConfig)
      .catch((error: unknown) => setConfigError(userMessage(error)));
  }

  useEffect(loadConfig, []);

  function trackScroll() {
    const el = chat.current;
    if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM;
  }

  // A question just sent always scrolls into view. An answer or error that arrives
  // scrolls only for a reader at the bottom, so one reading back keeps their place.
  // jsdom has no scrollIntoView, hence the optional call.
  useEffect(() => {
    if (pending !== null || atBottom.current) end.current?.scrollIntoView?.({ block: "end" });
  }, [turns, pending, chatError]);

  // The field grows with its text; the stylesheet caps it at eight lines, then it
  // scrolls. Browsers with field-sizing: content do this on their own.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [question, token]);

  function switchMode(next: Mode) {
    setMode(next);
    setPassword("");
    setSignInError(null);
    setFieldErrors({});
  }

  function enterChat(newToken: string) {
    setToken(newToken);
    // Another account must not see, or continue, the previous account's conversation.
    if (signedInAs && username !== signedInAs) {
      setSessionId(newSessionId());
      setTurns([]);
    }
    setSignedInAs(username);
    setPassword("");
    setChatError(null);
    setMenuOpen(false);
    setMode("sign-in");
  }

  async function handleSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!username || !password) {
      setSignInError("Informe usuário e senha para entrar.");
      return;
    }
    setSigningIn(true);
    setSignInError(null);
    try {
      enterChat(await signIn(username, password));
    } catch (error) {
      setSignInError(userMessage(error));
    } finally {
      setSigningIn(false);
    }
  }

  async function handleSignUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors = checkAccount(username, password);
    setFieldErrors(errors);
    setSignInError(null);
    if (errors.username || errors.password) return;
    setSigningIn(true);
    try {
      await register(username, password);
    } catch (error) {
      setSignInError(userMessage(error));
      setSigningIn(false);
      return;
    }
    try {
      enterChat(await signIn(username, password));
    } catch (error) {
      // The account exists now; only the sign-in failed, so offer that form.
      setMode("sign-in");
      setPassword("");
      setSignInError(`Conta criada. ${userMessage(error)}`);
    } finally {
      setSigningIn(false);
    }
  }

  async function send(text: string) {
    if (!token || !config || pending || !text) return;
    const askedAt = new Date();
    const controller = new AbortController();
    cancel.current = controller;
    setPending({ question: text, askedAt });
    setChatError(null);
    try {
      const reply = await askQuestion(
        token,
        sessionId,
        text,
        { name, expertise },
        config.chat_timeout,
        controller.signal,
      );
      setTurns((previous) => [
        ...previous,
        {
          id: previous.length,
          question: text,
          askedAt,
          answer: reply.answer,
          answeredAt: new Date(),
          score: reply.hallucination_score,
        },
      ]);
      // The field stays editable while waiting; keep a draft of the next question.
      setQuestion((current) => (current.trim() === text ? "" : current));
    } catch (error) {
      // The failed question stays on screen with one action. Sending it again is the
      // user's call. An expired token sends the user back to sign in, with the
      // conversation kept in memory.
      if (error instanceof ApiError && error.kind === "unauthorized") {
        setToken(null);
        setSignInError(userMessage(error));
      } else {
        const kind =
          error instanceof ApiError && (error.kind === "rejected" || error.kind === "cancelled")
            ? error.kind
            : "failed";
        setChatError({ question: text, askedAt, message: userMessage(error), kind });
      }
    } finally {
      cancel.current = null;
      setPending(null);
    }
  }

  function fillComposer(text: string) {
    setQuestion(text);
    field.current?.focus();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send(question.trim());
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send(question.trim());
    }
  }

  function newSession() {
    setSessionId(newSessionId());
    setTurns([]);
    setChatError(null);
    setMenuOpen(false);
  }

  function signOut() {
    setToken(null);
    setSignedInAs("");
    setUsername("");
    setPassword("");
    setSignInError(null);
    setName(DEFAULT_NAME);
    setExpertise(DEFAULT_EXPERTISE);
    setQuestion("");
    newSession();
  }

  const configNotice = configError && (
    <div className="notice notice-row">
      <p role="alert">{configError}</p>
      <button type="button" onClick={loadConfig}>
        Tentar de novo
      </button>
    </div>
  );

  if (token === null) {
    const signingUp = mode === "sign-up";
    const heading = signingUp ? "Criar conta" : "Entrar";
    return (
      <main className="sign-in">
        <div className="sign-in-inner stack">
          <Brand />
          {configNotice}
          <form
            onSubmit={signingUp ? handleSignUp : handleSignIn}
            className="stack"
            aria-labelledby="sign-in-heading"
            noValidate
          >
            <div className="sign-in-head">
              <h1 id="sign-in-heading">{heading}</h1>
              <p className="lead">Respostas sobre calagem e adubação, do Boletim 100 do IAC.</p>
            </div>
            <div className="field">
              <label>
                Usuário
                <input
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  autoComplete="username"
                  aria-invalid={fieldErrors.username ? true : undefined}
                  aria-describedby={fieldErrors.username ? "username-error" : undefined}
                />
              </label>
              {fieldErrors.username && (
                <p id="username-error" className="field-error">
                  {fieldErrors.username}
                </p>
              )}
            </div>
            <div className="field">
              <label>
                Senha
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete={signingUp ? "new-password" : "current-password"}
                  aria-invalid={fieldErrors.password ? true : undefined}
                  aria-describedby={
                    signingUp
                      ? ["password-hint", fieldErrors.password && "password-error"]
                          .filter(Boolean)
                          .join(" ")
                      : undefined
                  }
                />
              </label>
              {signingUp && (
                <p id="password-hint" className="hint">
                  Pelo menos 8 caracteres.
                </p>
              )}
              {fieldErrors.password && (
                <p id="password-error" className="field-error">
                  {fieldErrors.password}
                </p>
              )}
            </div>
            <button type="submit" disabled={signingIn}>
              {heading}
            </button>
            {signInError && (
              <p className="notice" role="alert">
                {signInError}
              </p>
            )}
          </form>
          <p className="switch">
            {signingUp ? "Já tem conta? " : "Não tem conta? "}
            <button
              type="button"
              className="link"
              onClick={() => switchMode(signingUp ? "sign-in" : "sign-up")}
            >
              {signingUp ? "Entrar" : "Criar conta"}
            </button>
          </p>
        </div>
      </main>
    );
  }

  const canAsk = config !== null && pending === null;
  const empty = turns.length === 0 && pending === null && chatError === null;
  const expertiseLabel = EXPERTISE.find(([value]) => value === expertise)?.[1];

  return (
    <div className="app">
      <header className="topbar">
        <button
          type="button"
          className="menu-toggle"
          aria-controls="sidebar"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          Menu
        </button>
        <Brand />
      </header>

      <aside id="sidebar" className="sidebar" data-open={String(menuOpen)}>
        <Brand />

        <button type="button" className="new-chat" onClick={newSession} disabled={pending !== null}>
          Nova conversa
        </button>

        <footer className="account">
          <details className="profile">
            <summary>
              <span className="profile-name">{name.trim() || DEFAULT_NAME}</span>
              <span className="profile-level">{expertiseLabel}</span>
            </summary>
            <div className="stack profile-fields">
              <label>
                Nome
                <input value={name} maxLength={255} onChange={(event) => setName(event.target.value)} />
              </label>
              <label>
                Nível de conhecimento
                <select
                  value={expertise}
                  onChange={(event) => setExpertise(event.target.value as Expertise)}
                >
                  {EXPERTISE.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="hint">Conta: {signedInAs}</p>
            </div>
          </details>
          <button type="button" className="quiet" onClick={signOut} disabled={pending !== null}>
            Sair
          </button>
        </footer>
      </aside>

      <div className="main">
        {configNotice}

        <main className="chat" ref={chat} onScroll={trackScroll}>
          {empty ? (
            <div className="empty">
              <AgentHead state={question.trim() ? "attentive" : "idle"} />
              <h1>O que você quer saber?</h1>
              <p>Respostas do Boletim 100 do IAC sobre calagem e adubação.</p>
              <ul className="examples" aria-label="Exemplos de perguntas">
                {EXAMPLES.map((example) => (
                  <li key={example}>
                    <button type="button" onClick={() => fillComposer(example)}>
                      {example}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <ol className="conversation" aria-label="Conversa">
              {turns.map((turn) => (
                <li key={turn.id}>
                  <Question text={turn.question} at={turn.askedAt} />
                  <article className="answer">
                    <AgentHead state="done" />
                    <div className="answer-body">
                      <div className="markdown">
                        <Markdown remarkPlugins={REMARK_PLUGINS}>{turn.answer}</Markdown>
                      </div>
                      <footer className="answer-meta">
                        {config && (
                          <Score score={turn.score} threshold={config.hallucination_threshold} />
                        )}
                        <Time at={turn.answeredAt} />
                        {canCopy && <CopyButton text={turn.answer} />}
                      </footer>
                    </div>
                  </article>
                </li>
              ))}
              {pending !== null && (
                <li>
                  <Question text={pending.question} at={pending.askedAt} />
                  <div className="answer">
                    <AgentHead state="processing" />
                    <Waiting since={pending.askedAt} onCancel={() => cancel.current?.abort()} />
                  </div>
                </li>
              )}
              {chatError !== null && (
                <li>
                  <Question text={chatError.question} at={chatError.askedAt} />
                  <div className="answer">
                    <AgentHead state="error" />
                    <div className="failure">
                      {chatError.kind === "cancelled" ? (
                        <p>{chatError.message}</p>
                      ) : (
                        <p role="alert">
                          <strong>{FAILED_LEAD}</strong> {chatError.message}
                        </p>
                      )}
                      {chatError.kind === "rejected" ? (
                        <button type="button" onClick={() => fillComposer(chatError.question)}>
                          Editar pergunta
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void send(chatError.question)}
                          disabled={!canAsk}
                        >
                          Tentar de novo
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              )}
            </ol>
          )}
          <div ref={end} />
        </main>

        <div className="composer-bar">
          <form onSubmit={handleSubmit} className="composer">
            <label htmlFor="question" className="visually-hidden">
              Sua pergunta
            </label>
            <textarea
              id="question"
              ref={field}
              rows={1}
              maxLength={2000}
              value={question}
              placeholder="Pergunte sobre calagem e adubação"
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={handleKeyDown}
            />
            <button type="submit" disabled={!canAsk || !question.trim()}>
              Enviar
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
