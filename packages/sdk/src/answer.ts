// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { BeepyNetworkError, systemCode, toBeepyApiError } from "./errors.js";

/** An answer larger than this after unpacking is not read to its end. */
const MAX_ANSWER_BYTES = 32 * 1024 * 1024;

/** What a runtime calls an answer it cannot unpack (zlib, Brotli and Zstandard in Node.js and Bun). */
const NOT_UNPACKED = /^(Z_|ERR__ERROR_FORMAT|ERR_BROTLI|ERR_ZSTD|Zlib|Brotli|Zstd)/;

/** The statuses whose answer has no body: the runtime's own `Response` refuses even an empty one. */
const BODYLESS = new Set([204, 205]);

/** Lets go of what is still coming: `cancel` of a web stream, `destroy` of a Node.js stream, `return` of a generator. */
export function drop(source: unknown): void {
  const { cancel, destroy, return: end } = (source ?? {}) as Record<string, unknown>;
  const stop = [cancel, destroy, end].find((method) => typeof method === "function");
  if (stop === undefined) return;
  void (async () => {
    await (stop as () => unknown).call(source);
  })().catch(() => undefined);
}

/** A body that comes in pieces. */
interface Pieces {
  next(): Promise<{ readonly done?: boolean | undefined; readonly value?: unknown }>;
  /** What to {@link drop} to end it. */
  readonly source: unknown;
}

/**
 * What the runtime or a library such as node-fetch made the response of: the class that calls itself a `Response`, the
 * lowest one when somebody extends it. A class written by hand has none.
 */
function madeOf(response: Response): Partial<Response> {
  if (response instanceof Response) return Response.prototype;
  let made: Partial<Response> = {};
  let at = Object.getPrototypeOf(response) as object | null;
  for (; at !== null; at = Object.getPrototypeOf(at) as object | null) {
    const named = Object.hasOwn(at, Symbol.toStringTag);
    if (named && Reflect.get(at, Symbol.toStringTag, response) === "Response") made = at;
  }
  return made;
}

/**
 * Whether the response has a `text` or `json` that somebody wrote: an object or a class written by hand, a response that
 * was read already and hands its text on, a proxy. Then only these say what the body is.
 */
function speaksForItself(response: Response): boolean {
  const made = madeOf(response);
  return response.text !== made.text || response.json !== made.json;
}

/** The body in pieces: a web stream, or the Node.js stream of node-fetch and cross-fetch; null when it has none. */
function piecesOf(response: Response): Pieces | null {
  if (speaksForItself(response)) return null;
  const body = response.body as Partial<ReadableStream & AsyncIterable<unknown>> | null | undefined;
  if (typeof body?.getReader === "function") {
    const reader = (body as ReadableStream).getReader();
    return { next: () => reader.read(), source: reader };
  }
  if (typeof body?.[Symbol.asyncIterator] === "function") {
    const iterator = (body as AsyncIterable<unknown>)[Symbol.asyncIterator]();
    return { next: () => iterator.next(), source: body };
  }
  return null;
}

function bytesOf(piece: unknown): Uint8Array {
  if (typeof piece === "string") return new TextEncoder().encode(piece);
  if (ArrayBuffer.isView(piece))
    return new Uint8Array(piece.buffer, piece.byteOffset, piece.byteLength);
  if (piece instanceof ArrayBuffer) return new Uint8Array(piece);
  throw new TypeError("a piece of the body is neither bytes nor text");
}

async function readAll(
  pieces: Pieces,
  response: Response,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const stop = () => {
    drop(pieces.source);
  };
  signal.addEventListener("abort", stop);
  try {
    for (;;) {
      const { done, value } = await pieces.next();
      if (done === true) break;
      const part = bytesOf(value);
      size += part.byteLength;
      if (size > MAX_ANSWER_BYTES) {
        stop();
        throw toBeepyApiError(response, null);
      }
      parts.push(part);
    }
  } catch (error) {
    if (NOT_UNPACKED.test(systemCode(error) ?? "")) throw toBeepyApiError(response, null);
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return whole;
}

/** What a response says about itself, next to its body. */
const FACTS = ["ok", "status", "statusText", "url", "type", "redirected", "headers"] as const;
type Facts = Pick<Response, (typeof FACTS)[number]>;

/** `made` with those of `facts` laid over it that it does not have itself; a clone of it gets them too. */
function withFacts(made: Response, facts: Facts): Response {
  const own: PropertyDescriptorMap = {
    // The runtime's `clone` copies only what `made` was built with.
    clone: {
      value: () => withFacts(Response.prototype.clone.call(made), facts),
      configurable: true,
      writable: true,
    },
  };
  for (const name of FACTS) {
    const same = name === "headers" ? facts.headers instanceof Headers : made[name] === facts[name];
    if (!same) own[name] = { value: facts[name], configurable: true };
  }
  return Object.defineProperties(made, own);
}

/**
 * The response with this body. It is built with the status, `statusText` and headers it came with, so whatever is done
 * with it (a clone, `blob()`, `new Response(r.body, r)`) knows them. Only what a new `Response` cannot be given is laid
 * over it: the address, and what an own `fetch` or a server may send but the runtime refuses (a status above 599, a
 * `statusText` outside Latin-1, headers that only have `get`).
 */
function withBody(response: Response, body: Uint8Array<ArrayBuffer> | null): Response {
  const { ok, status, statusText, url, type, redirected, headers } = response;
  const init: ResponseInit = {};
  const listed = Symbol.iterator in ((headers as Headers | undefined) ?? {});
  for (const part of [{ status }, { statusText }, listed ? { headers } : {}]) {
    try {
      // Tried without the bytes: each try would copy them.
      new Response(body === null ? null : "", part);
      Object.assign(init, part);
    } catch {
      // Refused: laid over it below.
    }
  }
  const facts = { ok, status, statusText, url, type, redirected, headers };
  return withFacts(new Response(body, init), facts);
}

/**
 * The answer with its body read. The status decides first: a redirect fails at once, and an answer with the status
 * `done` needs no body, so neither waits for one that is cut or never comes. The latter goes on with its body unread, for
 * a middleware that wants it; the caller has to {@link drop} it. A body that cannot be unpacked, or is too
 * large, is an API error with the answer's status: the call reached a server, so it is no lost connection.
 *
 * An own `fetch` may give less than a whole `Response`. One whose body does not come in pieces goes on as it is, and
 * its `text` or `json` is read; the size has no limit then. Once `signal` aborts, what is still coming is let go.
 */
export async function readAnswer(
  response: Response,
  origin: string,
  done: number | null,
  signal: AbortSignal,
): Promise<Response> {
  const { status } = response;
  if (signal.aborted) {
    drop(response.body);
    throw signal.reason;
  }
  if (response.type === "opaqueredirect" || (status >= 300 && status < 400)) {
    drop(response.body);
    throw new BeepyNetworkError(origin, "redirect");
  }
  if (status === done) {
    if (response.ok) return response;
    // An object that does not say `ok`: its body would be read as that of an error.
    drop(response.body);
    return withBody(response, null);
  }
  const pieces = piecesOf(response);
  if (pieces === null) return response;
  const body = await readAll(pieces, response, signal);
  return withBody(response, body.byteLength === 0 && BODYLESS.has(status) ? null : body);
}
