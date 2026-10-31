/**
 * Calls to the SmartB100 API. Every path starts with /api, which the Vite dev
 * server and nginx both proxy to the API with the prefix stripped.
 *
 * Every error thrown here carries a message meant for the user, in Portuguese like
 * the rest of the page. Status codes, URLs and backend names stay out of it.
 */

export type Expertise = "beginner" | "intermediate" | "expert";

export interface Profile {
  name: string;
  expertise: Expertise;
}

export interface PageConfig {
  hallucination_threshold: number;
  /** Seconds the page waits for POST /chat. */
  chat_timeout: number;
}

export interface Answer {
  answer: string;
  hallucination_score: number;
}

/**
 * What the page can do about an error.
 *
 * - `unauthorized`: the API rejected the token, so the user must sign in again.
 * - `rejected`: the API refused the question itself; resending it unchanged fails again.
 * - `cancelled`: the user stopped the wait.
 * - `failed`: anything else; sending again may work.
 */
export type ErrorKind = "unauthorized" | "rejected" | "cancelled" | "failed";

export class ApiError extends Error {
  readonly kind: ErrorKind;

  constructor(message: string, kind: ErrorKind = "failed") {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
  }
}

const UNREACHABLE = "Não foi possível conectar ao servidor.";

/** The rules POST /auth/register applies, checked on the page before sending. */
export const USERNAME_PATTERN = /^[A-Za-z0-9_-]{1,50}$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

export async function fetchConfig(): Promise<PageConfig> {
  let response: Response;
  try {
    response = await fetch("/api/config");
  } catch {
    throw new ApiError(`${UNREACHABLE} Verifique se ele está rodando e tente de novo.`);
  }
  if (!response.ok) throw new ApiError("Não foi possível carregar as configurações da página.");
  return (await response.json()) as PageConfig;
}

/** Exchange a username and password for a JWT. */
export async function signIn(username: string, password: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch("/api/auth/token", {
      method: "POST",
      body: new URLSearchParams({ username, password }),
    });
  } catch {
    throw new ApiError(`${UNREACHABLE} Tente de novo.`);
  }
  if (response.status === 401) {
    throw new ApiError("Falha ao entrar: usuário ou senha incorretos.");
  }
  if (response.status === 429) throw new ApiError("Muitas tentativas. Aguarde um minuto e tente de novo.");
  if (!response.ok) throw new ApiError("Falha ao entrar. Tente de novo.");
  const body = (await response.json()) as { access_token: string };
  return body.access_token;
}

/** Create an account. Signing in with it is a separate call. */
export async function register(username: string, password: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
  } catch {
    throw new ApiError(`${UNREACHABLE} Tente de novo.`);
  }
  if (response.status === 400) throw new ApiError("Esse usuário já existe. Escolha outro nome.");
  if (response.status === 422) {
    throw new ApiError(
      "Confira os campos: o usuário aceita de 1 a 50 letras, números, - ou _, e a senha " +
        "precisa de 8 a 128 caracteres.",
    );
  }
  if (response.status === 429) {
    throw new ApiError("Muitas contas criadas a partir desta rede. Tente de novo em uma hora.");
  }
  if (!response.ok) throw new ApiError("Não foi possível criar a conta. Tente de novo.");
}

const TOO_SLOW =
  "A resposta demorou mais que o limite. O servidor ainda pode terminar e registrar " +
  "esta pergunta, então enviar de novo pode repeti-la.";

function chatFailure(status: number): ApiError {
  if (status === 401) return new ApiError("Sua sessão expirou. Entre de novo.", "unauthorized");
  if (status === 429) return new ApiError("Muitas perguntas seguidas. Aguarde alguns segundos.");
  if (status === 503) return new ApiError("O serviço está iniciando. Tente de novo em alguns instantes.");
  if (status === 504) return new ApiError(TOO_SLOW);
  if (status >= 400 && status < 500) return new ApiError("O servidor recusou esta pergunta.", "rejected");
  return new ApiError("O servidor encontrou um problema.");
}

/**
 * Send one question to POST /chat, once.
 *
 * Never retried: /chat records the turn, so a resend after a timeout or a 5xx can
 * answer and store the same question twice (#99). The user decides to resend.
 * `cancel` aborts the wait in the browser; the server may still finish the turn.
 */
export async function askQuestion(
  token: string,
  sessionId: string,
  question: string,
  profile: Profile,
  timeoutSeconds: number,
  cancel?: AbortSignal,
): Promise<Answer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutSeconds * 1000);
  const stop = () => controller.abort();
  cancel?.addEventListener("abort", stop);
  // The timer runs until the body is read: a server that sends its headers and then
  // stalls must not keep the page waiting past the timeout.
  try {
    let response: Response;
    try {
      response = await fetch("/api/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, question, profile }),
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) throw error;
      throw new ApiError(UNREACHABLE);
    }
    if (!response.ok) throw chatFailure(response.status);
    return (await response.json()) as Answer;
  } catch (error) {
    if (cancel?.aborted) throw new ApiError("Você cancelou esta pergunta.", "cancelled");
    if (controller.signal.aborted) throw new ApiError(TOO_SLOW);
    throw error;
  } finally {
    clearTimeout(timer);
    cancel?.removeEventListener("abort", stop);
  }
}
