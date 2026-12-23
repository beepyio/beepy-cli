// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { BeepyNetworkError, systemCode, toBeepyApiError } from "./errors.js";

/** An answer larger than this after unpacking is not read to its end. */
const MAX_ANSWER_BYTES = 32 * 1024 * 1024;

/** What a runtime calls an answer it cannot unpack (zlib, Brotli and Zstandard in Node.js and Bun). */
const NOT_UNPACKED = /^(Z_|ERR__ERROR_FORMAT|ERR_BROTLI|ERR_ZSTD|Zlib|Brotli|Zstd)/;

function drop(body: ReadableStream | null): void {
  body?.cancel().catch(() => undefined);
}

async function readAll(response: Response): Promise<Uint8Array<ArrayBuffer> | null> {
  if (response.body === null) return null;
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    let part: Awaited<ReturnType<typeof reader.read>>;
    try {
      part = await reader.read();
    } catch (error) {
      if (NOT_UNPACKED.test(systemCode(error) ?? "")) throw toBeepyApiError(response, null);
      throw error;
    }
    if (part.done) break;
    size += part.value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      reader.cancel().catch(() => undefined);
      throw toBeepyApiError(response, null);
    }
    parts.push(part.value);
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
 * The answer with its body read. The status decides first: a redirect fails at once, and an answer with the status
 * `done` needs no body, so neither waits for one that is cut or never comes. A body that cannot be unpacked, or is too
 * large, is an API error with the answer's status: the call reached a server, so it is no lost connection.
 */
export async function readAnswer(
  response: Response,
  origin: string,
  done: number | null,
): Promise<Response> {
  const { status, statusText, headers } = response;
  if (response.type === "opaqueredirect" || (status >= 300 && status < 400)) {
    drop(response.body);
    throw new BeepyNetworkError(origin, "redirect");
  }
  if (status === done) {
    drop(response.body);
    return new Response(null, { status, statusText, headers });
  }
  return new Response(await readAll(response), { status, statusText, headers });
}
