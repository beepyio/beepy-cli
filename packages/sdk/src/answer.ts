// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { BeepyNetworkError, systemCode, toBeepyApiError } from "./errors.js";

/** An answer larger than this after unpacking is not read to its end. */
const MAX_ANSWER_BYTES = 32 * 1024 * 1024;

/** What a runtime calls an answer it cannot unpack (zlib, Brotli and Zstandard in Node.js and Bun). */
const NOT_UNPACKED = /^(Z_|ERR__ERROR_FORMAT|ERR_BROTLI|ERR_ZSTD|Zlib|Brotli|Zstd)/;

/** Lets go of what is still coming: `cancel` of a web stream, `destroy` of a Node.js stream, `return` of a generator. */
function drop(source: unknown): void {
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
 * Whether somebody put a `text` or `json` of their own on the response: an object written by hand, a response that was
 * read already and hands its text on, a proxy. Then only these say what the body is.
 */
function speaksForItself(response: Response): boolean {
  const from: unknown =
    response instanceof Response ? Response.prototype : Object.getPrototypeOf(response);
  const made = (from ?? {}) as Partial<Response>;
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
): Promise<Uint8Array<ArrayBuffer> | null> {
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
  if (size === 0) return null;
  const whole = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return whole;
}

/**
 * The response with this body. Its status, address and headers stay those it came with: a new `Response` has no address
 * and refuses some that an own `fetch` may give (a status above 599, a `statusText` that is not ASCII, headers that only
 * have `get`).
 */
function withBody(response: Response, body: Uint8Array<ArrayBuffer> | null): Response {
  const { ok, status, statusText, url, headers } = response;
  return Object.defineProperties(new Response(body), {
    ok: { value: ok },
    status: { value: status },
    statusText: { value: statusText },
    url: { value: url },
    headers: { value: headers },
  });
}

/**
 * The answer with its body read. The status decides first: a redirect fails at once, and an answer with the status
 * `done` needs no body, so neither waits for one that is cut or never comes. A body that cannot be unpacked, or is too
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
    drop(response.body);
    return withBody(response, null);
  }
  const pieces = piecesOf(response);
  return pieces === null ? response : withBody(response, await readAll(pieces, response, signal));
}
