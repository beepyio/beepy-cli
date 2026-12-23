// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { toBeepyApiError } from "./errors.js";
import { isObject } from "./shapes.js";

type QueryValue = string | number | boolean | null | undefined;

/** What a {@link Beepy.request} sends besides its method and path. */
export interface RawRequest {
  /** What stands behind the `?`; a list is sent as one `name=value` for each entry, null and undefined are left out. */
  readonly query?: Readonly<Record<string, QueryValue | readonly QueryValue[]>>;
  /** The request body, sent as JSON. There is none when it is left out or null. */
  readonly json?: unknown;
  /** Sent as `Idempotency-Key`. Only with one is a call other than `GET` and `DELETE` tried again. */
  readonly idempotencyKey?: string;
  /** Ends the call at once, without another try: it throws a `BeepyNetworkError` with the reason `aborted`. */
  readonly signal?: AbortSignal;
}

/** The answer to a {@link Beepy.request}. */
export interface RawResponse {
  /** HTTP status, always a 2xx: anything else throws. */
  readonly status: number;
  /** The headers, their names in small letters; the values of one that came twice are joined with `, `. */
  readonly headers: Readonly<Record<string, string>>;
  /** The JSON of the answer as it came, not checked; null when the answer has no body. */
  readonly json: unknown;
}

export function checkRequest(options: RawRequest): void {
  if (!isObject(options)) {
    throw new TypeError(
      "the options of request must be an object, such as { query: { limit: 25 } }",
    );
  }
}

/** Methods `fetch` never sends. */
const NOT_SENT = new Set(["CONNECT", "TRACE", "TRACK"]);

export function checkMethod(method: string): void {
  if (typeof method !== "string" || !/^[A-Z]+$/.test(method) || NOT_SENT.has(method)) {
    throw new TypeError("method must be an HTTP method in capital letters, such as GET");
  }
}

/** Visible ASCII without `?`, `#` and `\`. */
const PATH_CHARACTERS = /^[\x21\x22\x24-\x3e\x40-\x5b\x5d-\x7e]+$/;
/** `.` or `..`, each dot also percent-encoded: a server or proxy may read it as another path. */
const DOTS = /^(?:\.|%2e){1,2}$/i;

/** The path stands right behind the API address, so it must stay a path, and stay below `/v1/`. */
export function checkPath(path: string): void {
  if (typeof path !== "string" || !path.startsWith("/v1/")) {
    throw new TypeError("path must be a text that starts with /v1/");
  }
  if (!PATH_CHARACTERS.test(path)) {
    throw new TypeError(
      "path holds a character that must be percent-encoded, or a query: use the option query for that",
    );
  }
  if (path.split("/").some((part) => DOTS.test(part))) {
    throw new TypeError("path must have no part that is . or ..");
  }
}

function encoded(value: string): string {
  try {
    return encodeURIComponent(value);
  } catch {
    // Half of a surrogate pair has no form in UTF-8.
    throw new TypeError("the query holds a text that is not valid");
  }
}

function queryValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)))
    return String(value);
  throw new TypeError("a query value must be a text, a finite number, true or false");
}

/** The query as it stands in the address, without its `?`. */
export function queryText(query: object = {}): string {
  if (!isObject(query)) throw new TypeError("the query must be an object, such as { limit: 25 }");
  return Object.entries(query)
    .flatMap(([name, given]) =>
      (Array.isArray(given) ? (given as unknown[]) : [given])
        .filter((value) => value !== undefined && value !== null)
        .map((value) => `${encoded(name)}=${encoded(queryValue(value))}`),
    )
    .join("&");
}

function headersOf(response: Response): Record<string, string> {
  const found = new Map<string, string>();
  // Those of an own `fetch` may have only `get`, so they cannot be listed.
  const headers: Partial<Headers> = response.headers;
  // Only `Set-Cookie` comes more than once; every other header is joined already.
  headers.forEach?.((value, given) => {
    const name = given.toLowerCase();
    const before = found.get(name);
    found.set(name, before === undefined ? value : `${before}, ${value}`);
  });
  return Object.fromEntries(found);
}

/** The answer of a 2xx with the text of its body. */
export function rawResponse(response: Response, text: unknown): RawResponse {
  let json: unknown = null;
  if (typeof text === "string" && text !== "") {
    try {
      json = JSON.parse(text);
    } catch {
      throw toBeepyApiError(response, null);
    }
  }
  return { status: response.status, headers: headersOf(response), json };
}
