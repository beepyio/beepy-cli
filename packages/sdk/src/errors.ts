// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Ask, Problem } from "./generated/public-v1.js";
import { problemOf } from "./shapes.js";

/** The problem's `code`; `http_<status>` when there is no problem, or its code is empty. */
const codeFrom = (status: number, problem: Problem | null): string => {
  const code: string = problem?.code ?? "";
  return code === "" ? `http_${String(status)}` : code;
};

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
    super(codeFrom(status, problem));
    this.name = "BeepyApiError";
    this.status = status;
    this.problem = problem;
    this.requestId = requestId;
    this.retryAfterS = retryAfterS;
  }

  /** The stable error code of the API (`validation_failed`, `rate_limited` …), or `http_<status>` without a problem body. */
  get code(): string {
    return codeFrom(this.status, this.problem);
  }
}

/**
 * The ask was made, but Beepy does not show the `details` that were sent: they are missing (an API that does not know
 * them yet) or not the same. A yes to it would be a yes to something else, so the SDK has canceled it.
 */
export class BeepyDetailsError extends BeepyApiError {
  /** The ask after the cancel. When it is still `pending`, the cancel failed and it may be open in Beepy. */
  readonly ask: Ask;

  constructor(status: number, requestId: string | null, ask: Ask) {
    super(status, null, requestId);
    this.name = "BeepyDetailsError";
    this.message = this.code;
    this.ask = ask;
  }

  override get code(): "details_not_shown" {
    return "details_not_shown";
  }
}

/** The request never got an answer of the API: DNS, refused connection, TLS, timeout, or a redirect (never followed). */
export class BeepyNetworkError extends Error {
  /** The address called (its origin). */
  readonly url: string;
  /**
   * A short reason: a system error code (`ECONNREFUSED`, `ENOTFOUND` …), `timeout`, `redirect`, `aborted` (your own
   * signal), or the message.
   */
  readonly reason: string;

  constructor(url: string, reason: string) {
    super(reason);
    this.name = "BeepyNetworkError";
    this.url = url;
    this.reason = reason;
  }
}

/** A webhook request is not an event of Beepy, or the signing secret cannot be used. */
export class BeepyWebhookError extends Error {
  /**
   * `missing_header`, `bad_timestamp`, `timestamp_out_of_tolerance` (too old, or a clock that is wrong),
   * `no_matching_signature` (another secret, or not the raw body), `bad_payload` (signed, but no event), or `bad_secret`
   * when the `Webhook` is made.
   */
  readonly reason:
    | "missing_header"
    | "bad_timestamp"
    | "timestamp_out_of_tolerance"
    | "no_matching_signature"
    | "bad_secret"
    | "bad_payload";

  constructor(reason: BeepyWebhookError["reason"]) {
    super(reason);
    this.name = "BeepyWebhookError";
    this.reason = reason;
  }
}

/** The seconds of a `Retry-After` header: digits only, a very long number cut; null for a date or anything else. */
export function retryAfterHeader(headers: Headers): number | null {
  const value = headers.get("Retry-After") ?? "";
  return /^[0-9]+$/.test(value) ? Math.min(Number(value), Number.MAX_SAFE_INTEGER) : null;
}

/** Turns a non-2xx answer into a {@link BeepyApiError}; `body` is the parsed JSON (or text) of the answer. */
export function toBeepyApiError(response: Response, body: unknown): BeepyApiError {
  const problem = problemOf(body);
  const requestId = response.headers.get("X-Request-Id") ?? problem?.request_id ?? null;
  const retryAfterS = retryAfterHeader(response.headers) ?? problem?.retry_after_s ?? null;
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

/** The system error code of a failed request, from its cause or the error itself; null when there is none. */
export function systemCode(error: unknown): string | null {
  const cause = error instanceof Error ? (error as Error & { cause?: unknown }).cause : undefined;
  return codeOf(cause) ?? codeOf(error);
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

/** What a runtime says of a redirect, which no request here follows (Node.js, Bun, Deno, node-fetch). */
const REDIRECTED = /unexpected ?redirect|redirect mode/i;

/** The reason of a `TypeError` that names none, by how far the call came. */
export const UNCLEAR = {
  building: "the request could not be built",
  sending: "fetch failed",
  reading: "the response could not be read",
} as const;

/**
 * A short reason for a failed `fetch`: the system error code (ECONNREFUSED, ENOTFOUND, CERT_HAS_EXPIRED …), `timeout`,
 * `redirect`, or the deepest message. Reads Node's `cause` (also an AggregateError when every address of a name refused) and Bun's `code`.
 * A `TypeError` with neither is not about the network: the request could not be built, and its text may quote a header
 * (the key), so that text is never passed on.
 */
export function networkReason(error: unknown): string {
  return reasonOf(error, UNCLEAR.building);
}

/** {@link networkReason}, with `unclear` for a `TypeError` that names no reason. */
export function reasonOf(error: unknown, unclear: string): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return "timeout";
    const cause = (error as Error & { cause?: unknown }).cause;
    const code = systemCode(error);
    if (REDIRECTED.test(code ?? causeMessage(error) ?? "")) return "redirect";
    if (code !== null && !VAGUE_CODES.has(code)) return code;
    const reason = causeMessage(cause) ?? code;
    if (reason !== null) return reason;
    return error instanceof TypeError && !FETCH_FAILED.has(error.message) ? unclear : error.message;
  }
  return String(error);
}
