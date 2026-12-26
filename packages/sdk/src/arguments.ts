// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { isObject } from "./shapes.js";

// What a caller gives is checked before any request. No text quotes the value: a key given by mistake would end in logs.

function checkText(name: string, value: unknown): void {
  if (typeof value !== "string") throw new TypeError(`${name} must be a text`);
}

/** An ID or run key becomes one part of the path. An empty one, `.` and `..` would make it the path of another call. */
export function checkId(name: string, id: string): void {
  checkText(name, id);
  if (id === "" || id === "." || id === "..") {
    throw new TypeError(`${name} must be an ID, not empty, "." or ".."`);
  }
}

/** Control characters, and what is not Latin-1: `fetch` refuses such a header. */
// eslint-disable-next-line no-control-regex
const NOT_IN_A_HEADER = /[\x00-\x1f\x7f]|[^\x00-\xff]/;

/** A value a header can carry. */
export function checkHeaderValue(name: string, value: string): void {
  checkText(name, value);
  if (NOT_IN_A_HEADER.test(value)) {
    throw new TypeError(`${name} holds a line break or another character a header cannot carry`);
  }
}

/** The caller's idempotency key: a header can carry it, and it is not blank (the API would see none). */
export function checkIdempotencyKey(key: string): void {
  checkHeaderValue("idempotencyKey", key);
  if (key.trim() === "") throw new TypeError("idempotencyKey must not be blank");
}

/** The time limit of a call: a number above 0. */
export function checkTimeLimit(name: string, ms: number): void {
  if (typeof ms !== "number" || !(ms > 0)) throw new TypeError(`${name} must be a number above 0`);
}

/** The time limit of a wait: a number. 0 or less is none left, so the ask is read once. */
export function checkWaitLimit(name: string, ms: number): void {
  if (typeof ms !== "number" || Number.isNaN(ms)) throw new TypeError(`${name} must be a number`);
}

/** The caller's signal. The platform's own error for a wrong one quotes it. */
export function checkSignal(signal: AbortSignal | undefined): void {
  if (signal === undefined) return;
  const given: unknown = signal;
  if (!isObject(given) || typeof given.addEventListener !== "function") {
    throw new TypeError("signal must be an AbortSignal");
  }
}

/** The JSON of a request body that is an object. `name` is what the caller knows it as. */
export function jsonBody(name: string, body: object): string {
  if (!isObject(body)) throw new TypeError(`${name} must be an object`);
  return jsonText(body);
}

/** The JSON of any request body. Bytes have no JSON form of their own, so they are refused wherever they stand. */
export function jsonText(body: unknown): string {
  let json: string;
  const found = { bytes: false };
  try {
    json = JSON.stringify(body, function (this: Record<string, unknown>, name, value: unknown) {
      // `value` is what a Buffer's own `toJSON` made of it; the holder still has the bytes.
      const given = this[name];
      if (ArrayBuffer.isView(given) || given instanceof ArrayBuffer) found.bytes = true;
      return value;
    });
  } catch {
    throw new TypeError("the request body cannot be written as JSON");
  }
  if (found.bytes) throw new TypeError("the request body holds bytes; send text");
  // A function or a symbol has none, whatever the type of `stringify` says.
  if (typeof (json as unknown) !== "string")
    throw new TypeError("the request body cannot be written as JSON");
  return json;
}

/** What the API takes out of a line of `details`: characters nobody sees, and spaces at its ends. */
const NOT_IN_A_LINE =
  // eslint-disable-next-line no-misleading-character-class -- each is looked for by itself
  /^ | $|\u034f|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2065\u2800\u3164\uffa0\ufff0-\ufff8]|[\u{e0000}-\u{e0fff}]|(?<!\p{So})[\ufe00-\ufe0f]/u;

/**
 * The lines of an ask's `details` stand in it as they will be shown. One that the API would change could not be compared
 * with what comes back, and the ask would be on a phone by then.
 */
export function checkDetailLines(ask: unknown): void {
  const details = isObject(ask) ? ask.details : null;
  if (!isObject(details)) return;
  for (const name of ["about", "where", "changes", "checks"]) {
    const line = details[name];
    if (typeof line === "string" && (line === "" || NOT_IN_A_LINE.test(line))) {
      throw new TypeError(
        `details.${name} must be one line, not empty, without spaces at its ends and characters nobody sees`,
      );
    }
  }
}
