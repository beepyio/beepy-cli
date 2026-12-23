// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { BeepyWebhookError } from "./errors.js";
import type { Ask, Run } from "./generated/public-v1.js";
import { isAsk, isObject, isRun } from "./shapes.js";

/** How far the time of an event may be from this computer's clock when no `toleranceS` is given. */
const DEFAULT_TOLERANCE_S = 300;

type Bytes = Uint8Array<ArrayBuffer>;

export interface WebhookOptions {
  /**
   * How many seconds the time of an event may be from this computer's clock, earlier or later; 300 when left out. It
   * keeps out an event that somebody caught and sends again.
   */
  readonly toleranceS?: number;
}

/** An event whose signature is good. */
export interface WebhookEvent {
  /** The `webhook-id`. An event can arrive more than once: skip one whose ID you have handled. */
  readonly id: string;
  /** `ask.answered`, `run.ended` …; new types may come. */
  readonly type: string;
  /** When it happened, as the API sent it; empty when it did not say. */
  readonly timestamp: string;
  /** What the event carries, as the API sent it. */
  readonly data: Readonly<Record<string, unknown>>;
  /** The ask in `data`, for `approved(event.ask)`; null when there is none. */
  readonly ask: Ask | null;
  /** The run in `data`; null when there is none. */
  readonly run: Run | null;
}

/** `atob` alone would also take white space and a text that was cut. One simple loop: a long text cannot fill the stack. */
const isBase64 = (text: string) => text.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(text);

/** The bytes that base64 text stands for; none when it is something else. */
const decoded = (text: string): Bytes =>
  Uint8Array.from(isBase64(text) ? atob(text) : "", (character) => character.charCodeAt(0));

export function secretBytes(secret: unknown): Bytes {
  const bytes = decoded(typeof secret === "string" ? secret.trim().replace(/^whsec_/, "") : "");
  if (bytes.length === 0) throw new BeepyWebhookError("bad_secret");
  return bytes;
}

function bodyBytes(payload: unknown): Uint8Array {
  if (typeof payload === "string") return new TextEncoder().encode(payload);
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
  if (ArrayBuffer.isView(payload)) {
    return new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  }
  throw new TypeError(
    "payload must be the raw body as received, in bytes or text, not parsed JSON",
  );
}

/** The headers by their names in small letters. The first of one that is there twice counts; one that is no text is empty. */
function headersByName(headers: unknown): Map<string, string> {
  const wrong = () =>
    new TypeError("headers must be the headers of the request: an object, a Map or Headers");
  if (typeof headers !== "object" || headers === null) throw wrong();
  const pairs =
    Symbol.iterator in headers ? (headers as Iterable<unknown>) : Object.entries(headers);
  const found = new Map<string, string>();
  for (const pair of pairs) {
    if (!Array.isArray(pair)) throw wrong();
    const [name, given] = pair as unknown[];
    const value: unknown = Array.isArray(given) ? given[0] : given;
    const key = String(name).toLowerCase();
    if (!found.has(key)) found.set(key, typeof value === "string" ? value : "");
  }
  return found;
}

/** What the signature of an event is made of. A copy, so nothing that happens to `body` meanwhile changes it. */
export function signedBytes(id: string, time: string, body: Uint8Array): Bytes {
  const start = new TextEncoder().encode(`${id}.${time}.`);
  const signed = new Uint8Array(start.length + body.length);
  signed.set(start);
  signed.set(body, start.length);
  return signed;
}

export async function hmacOf(secret: Bytes, signed: Bytes): Promise<Uint8Array> {
  const hmac = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", secret, hmac, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
}

/** Compares in a time that does not tell how many bytes are equal. */
function isEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let different = 0;
  for (const [i, byte] of a.entries()) different |= byte ^ (b[i] ?? 0);
  return different === 0;
}

function eventOf(id: string, body: Uint8Array): WebhookEvent {
  let event: unknown;
  try {
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw new BeepyWebhookError("bad_payload");
  }
  if (!isObject(event) || typeof event.type !== "string") {
    throw new BeepyWebhookError("bad_payload");
  }
  const data = isObject(event.data) ? event.data : {};
  return {
    id,
    type: event.type,
    timestamp: typeof event.timestamp === "string" ? event.timestamp : "",
    data,
    ask: isAsk(data.ask) ? data.ask : null,
    run: isRun(data.run) ? data.run : null,
  };
}

/** Checks that webhook events come from Beepy (Standard Webhooks). It needs no API key and sends nothing. */
export class Webhook {
  readonly #secret: Bytes;
  readonly #toleranceS: number;

  /**
   * `secret` is the signing secret of the endpoint (`whsec_…`). One that is missing, empty or not base64 throws a
   * {@link BeepyWebhookError}.
   */
  constructor(secret: string, options: WebhookOptions = {}) {
    if (!isObject(options)) {
      throw new TypeError("the options must be an object, such as { toleranceS: 300 }");
    }
    const { toleranceS = DEFAULT_TOLERANCE_S } = options as WebhookOptions;
    if (!Number.isFinite(toleranceS) || toleranceS <= 0) {
      throw new TypeError("toleranceS must be a number of seconds above 0");
    }
    this.#toleranceS = toleranceS;
    this.#secret = secretBytes(secret);
  }

  /**
   * The event of a webhook request. It throws a {@link BeepyWebhookError} when the request is not from Beepy: then
   * trust nothing in it. Always `await` it, and use the event it returns, not the body.
   *
   * `payload` is the raw body as received, in bytes or text: JSON that was parsed and written again does not match.
   * `headers` are those of the request (Node.js `req.headers`, `Headers`, a `Map`), their names in any case.
   */
  async verify(
    payload: string | ArrayBuffer | ArrayBufferView,
    headers:
      | Iterable<readonly [string, string]>
      | Readonly<Record<string, string | readonly string[] | undefined>>,
  ): Promise<WebhookEvent> {
    const body = bodyBytes(payload);
    const found = headersByName(headers);
    const [id, time, signatures] = ["id", "timestamp", "signature"].map(
      (name) => found.get(`webhook-${name}`) ?? "",
    ) as [string, string, string];
    if (id === "" || time === "" || signatures === "") {
      throw new BeepyWebhookError("missing_header");
    }
    if (!/^[0-9]{1,15}$/.test(time)) throw new BeepyWebhookError("bad_timestamp");
    if (Math.abs(Date.now() / 1000 - Number(time)) > this.#toleranceS) {
      throw new BeepyWebhookError("timestamp_out_of_tolerance");
    }

    // What is checked is what is read below, whatever happens to the caller's buffer meanwhile.
    const signed = signedBytes(id, time, body);
    const start = signed.length - body.length;
    const expected = await hmacOf(this.#secret, signed);
    // Two entries while the secret of the endpoint is changed: one of the new secret, one of the old.
    const isSigned = signatures
      .split(" ")
      .some((entry) => entry.startsWith("v1,") && isEqual(decoded(entry.slice(3)), expected));
    if (!isSigned) throw new BeepyWebhookError("no_matching_signature");
    return eventOf(id, signed.subarray(start));
  }
}
