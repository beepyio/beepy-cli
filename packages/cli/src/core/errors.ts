import type { OAuthError, Problem } from "@beepyio/sdk";

export type CliErrorCode =
  | "not_signed_in"
  | "api_url_invalid"
  | "api_url_insecure"
  | "key_invalid_format"
  | "key_stdin_required"
  | "login_needs_browser"
  | "login_timeout"
  | "login_listener_failed"
  | "key_store_failed";

/** A failure the CLI itself found (no API answer). `code` is a stable machine name; the text comes from i18n. */
export class CliError extends Error {
  readonly code: CliErrorCode;
  readonly detail: string | undefined;

  constructor(code: CliErrorCode, detail?: string) {
    super(code);
    this.name = "CliError";
    this.code = code;
    this.detail = detail;
  }
}

/** The API answered with a problem (RFC 9457). */
export class ApiError extends Error {
  readonly status: number;
  readonly problem: Problem | null;
  readonly requestId: string | null;

  constructor(status: number, problem: Problem | null, requestId: string | null) {
    super(problem?.code ?? `http_${String(status)}`);
    this.name = "ApiError";
    this.status = status;
    this.problem = problem;
    this.requestId = requestId;
  }
}

/** The Beepy API could not be reached (DNS, refused, TLS, timeout). */
export class NetworkError extends Error {
  readonly url: string;
  readonly reason: string;

  constructor(url: string, reason: string) {
    super(reason);
    this.name = "NetworkError";
    this.url = url;
    this.reason = reason;
  }
}

/** `/oauth/*` answered with an OAuth error, or the browser came back with one. */
export class SignInError extends Error {
  readonly error: OAuthError["error"] | "state_mismatch";
  readonly description: string | null;
  readonly retryAfterS: number | null;

  constructor(
    error: SignInError["error"],
    description: string | null,
    retryAfterS: number | null = null,
  ) {
    super(error);
    this.name = "SignInError";
    this.error = error;
    this.description = description;
    this.retryAfterS = retryAfterS;
  }
}
