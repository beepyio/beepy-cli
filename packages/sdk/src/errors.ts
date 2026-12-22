// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Problem } from "./generated/public-v1.js";

/** The API answered with an error: a problem response (RFC 9457) or, rarely, a bare HTTP status. */
export class BeepyApiError extends Error {
  /** HTTP status of the answer. */
  readonly status: number;
  /** The problem body when the API sent one; its fields depend on `code`. */
  readonly problem: Problem | null;
  /** `X-Request-Id` of the answer (or `request_id` of the problem): quote it when you contact support. */
  readonly requestId: string | null;
  /** Seconds the API asked to wait (`Retry-After`, or `retry_after_s` in the problem); null when it did not say. */
  readonly retryAfterS: number | null;

  constructor(
    status: number,
    problem: Problem | null,
    requestId: string | null,
    retryAfterS: number | null = null,
  ) {
    super(problem?.code ?? `http_${String(status)}`);
    this.name = "BeepyApiError";
    this.status = status;
    this.problem = problem;
    this.requestId = requestId;
    this.retryAfterS = retryAfterS;
  }

  /** The stable error code of the API (`validation_failed`, `rate_limited` …), or `http_<status>` without a problem body. */
  get code(): string {
    return this.problem?.code ?? `http_${String(this.status)}`;
  }
}

/** The request never got an HTTP answer: DNS, refused connection, TLS, timeout. */
export class BeepyNetworkError extends Error {
  /** The address called (its origin). */
  readonly url: string;
  /** A short reason: a system error code (`ECONNREFUSED`, `ENOTFOUND` …), `timeout`, or the message. */
  readonly reason: string;

  constructor(url: string, reason: string) {
    super(reason);
    this.name = "BeepyNetworkError";
    this.url = url;
    this.reason = reason;
  }
}

function isProblem(body: unknown): body is Problem {
  if (typeof body !== "object" || body === null) return false;
  const p = body as Record<string, unknown>;
  return typeof p.code === "string" && typeof p.title === "string";
}

/** Turns a non-2xx answer into a {@link BeepyApiError}; `body` is the parsed JSON (or text) of the answer. */
export function toBeepyApiError(response: Response, body: unknown): BeepyApiError {
  const problem = isProblem(body) ? body : null;
  const requestId = response.headers.get("X-Request-Id") ?? problem?.request_id ?? null;
  const header = Number(response.headers.get("Retry-After") ?? "");
  const retryAfterS =
    response.headers.has("Retry-After") && Number.isInteger(header) && header >= 0
      ? header
      : (problem?.retry_after_s ?? null);
  return new BeepyApiError(response.status, problem, requestId, retryAfterS);
}

/** The system error code an error carries (`code` of Node's cause, Bun's own `code`, or the first of an AggregateError). */
function codeOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as { code?: unknown; errors?: unknown };
  if (typeof v.code === "string" && v.code !== "") return v.code;
  if (Array.isArray(v.errors)) {
    for (const inner of v.errors) {
      const code = codeOf(inner);
      if (code !== null) return code;
    }
  }
  return null;
}

/** The deepest message in a cause chain ("bad port" under Node's bare "fetch failed"); null when there is none. */
function causeMessage(value: unknown, depth = 0): string | null {
  if (!(value instanceof Error) || depth > 4) return null;
  const inner = causeMessage((value as Error & { cause?: unknown }).cause, depth + 1);
  return inner ?? (value.message === "" ? null : value.message);
}

/**
 * Codes that name no reason, only that undici refused: their message says what happened (an HTTP proxy's own 407 is
 * `UND_ERR_INVALID_ARG` "Proxy Authentication Required (407)"), so the message is the reason.
 */
const VAGUE_CODES = new Set(["UND_ERR_INVALID_ARG"]);

/** What `fetch` itself says when there was no answer (Node, Chrome, Safari, Firefox). */
const FETCH_FAILED = new Set([
  "fetch failed",
  "Failed to fetch",
  "Load failed",
  "NetworkError when attempting to fetch resource.",
]);

/** The reason for a request that could not even be built. */
const NOT_BUILT = "the request could not be built";

/**
 * A short reason for a failed `fetch`: the system error code (ECONNREFUSED, ENOTFOUND, CERT_HAS_EXPIRED …), `timeout`,
 * or the deepest message. Reads Node's `cause` (also an AggregateError when every address of a name refused) and Bun's `code`.
 * A `TypeError` with neither is not about the network: the request could not be built, and its text may quote a header
 * (the key), so that text is never passed on.
 */
export function networkReason(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return "timeout";
    const cause = (error as Error & { cause?: unknown }).cause;
    const code = codeOf(cause) ?? codeOf(error);
    if (code !== null && !VAGUE_CODES.has(code)) return code;
    const reason = causeMessage(cause) ?? code;
    if (reason !== null) return reason;
    return error instanceof TypeError && !FETCH_FAILED.has(error.message)
      ? NOT_BUILT
      : error.message;
  }
  return String(error);
}
