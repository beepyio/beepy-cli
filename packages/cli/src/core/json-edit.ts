// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Edits one member of a JSON file in place: every other byte of the file (other entries, their order, spacing and line
// ends) stays as the user wrote it. Only for text that `JSON.parse` already accepted.

interface Member {
  readonly key: string;
  /** Where the member's key string starts. */
  readonly keyStart: number;
  readonly valueStart: number;
  /** One past the member's value. */
  readonly valueEnd: number;
}

interface ObjectSpan {
  /** The `{`. */
  readonly open: number;
  /** The `}`. */
  readonly close: number;
  readonly members: readonly Member[];
}

function skipSpace(text: string, i: number): number {
  let at = i;
  while (at < text.length && " \t\r\n".includes(text.charAt(at))) at += 1;
  return at;
}

function stringEnd(text: string, start: number): number {
  let at = start + 1;
  while (at < text.length) {
    const c = text.charAt(at);
    if (c === "\\") at += 2;
    else if (c === '"') return at + 1;
    else at += 1;
  }
  throw new Error("unterminated string");
}

/** One past the value that starts at `start` (no leading space). */
function valueEnd(text: string, start: number): number {
  const c = text.charAt(start);
  if (c === '"') return stringEnd(text, start);
  if (c === "{" || c === "[") {
    const close = c === "{" ? "}" : "]";
    let at = skipSpace(text, start + 1);
    if (text.charAt(at) === close) return at + 1;
    for (;;) {
      if (c === "{") at = skipSpace(text, skipSpace(text, stringEnd(text, at)) + 1);
      at = skipSpace(text, valueEnd(text, at));
      const next = text.charAt(at);
      if (next === close) return at + 1;
      if (next !== ",") throw new Error(`unexpected ${next} at ${String(at)}`);
      at = skipSpace(text, at + 1);
    }
  }
  let at = start;
  while (at < text.length && !",}] \t\r\n".includes(text.charAt(at))) at += 1;
  return at;
}

function objectAt(text: string, open: number): ObjectSpan {
  const members: Member[] = [];
  let at = skipSpace(text, open + 1);
  if (text.charAt(at) === "}") return { open, close: at, members };
  for (;;) {
    const keyStart = at;
    const keyEnd = stringEnd(text, keyStart);
    const valueStart = skipSpace(text, skipSpace(text, keyEnd) + 1);
    const end = valueEnd(text, valueStart);
    members.push({
      key: JSON.parse(text.slice(keyStart, keyEnd)) as string,
      keyStart,
      valueStart,
      valueEnd: end,
    });
    at = skipSpace(text, end);
    if (text.charAt(at) === "}") return { open, close: at, members };
    at = skipSpace(text, at + 1);
  }
}

/** The spaces before position `at` on its own line, or null when something else stands before it on the line. */
function lineIndent(text: string, at: number): string | null {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const head = text.slice(lineStart, at);
  return /^[ \t]*$/.test(head) ? head : null;
}

/** The indent the file uses for one level (its first indented line); two spaces when it has none. */
export function indentUnit(text: string): string {
  return /\n([ \t]+)\S/.exec(text)?.[1] ?? "  ";
}

/** The file's line end: CRLF when it has any, else LF. */
function eolOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/** `value` as JSON laid out like `text`: one level is its indent unit, its line ends, every later line starts with `base`. */
function laidOut(text: string, value: unknown, base: string): string {
  return JSON.stringify(value, null, indentUnit(text)).replace(/\n/g, `${eolOf(text)}${base}`);
}

/** A member added after the object's last one, or as its only one, in the layout the object already has. */
function addMember(text: string, obj: ObjectSpan, key: string, value: unknown): string {
  const unit = indentUnit(text);
  const last = obj.members.at(-1);
  if (last === undefined) {
    const outer = lineIndent(text, obj.open) ?? "";
    const inner = `${outer}${unit}`;
    const eol = eolOf(text);
    const member = `${JSON.stringify(key)}: ${laidOut(text, value, inner)}`;
    return `${text.slice(0, obj.open + 1)}${eol}${inner}${member}${eol}${outer}${text.slice(obj.close)}`;
  }
  const indent = lineIndent(text, last.keyStart);
  const eol = eolOf(text);
  const member =
    indent === null
      ? `, ${JSON.stringify(key)}: ${JSON.stringify(value)}`
      : `,${eol}${indent}${JSON.stringify(key)}: ${laidOut(text, value, indent)}`;
  return `${text.slice(0, last.valueEnd)}${member}${text.slice(last.valueEnd)}`;
}

/** The member's value replaced, laid out at the member's own indent. */
function replaceValue(text: string, member: Member, value: unknown): string {
  const indent = lineIndent(text, member.keyStart);
  const shown = indent === null ? JSON.stringify(value) : laidOut(text, value, indent);
  return `${text.slice(0, member.valueStart)}${shown}${text.slice(member.valueEnd)}`;
}

/** The member taken out with its comma; an object left empty becomes `{}`. */
function dropMember(text: string, obj: ObjectSpan, index: number): string {
  const member = obj.members[index];
  if (member === undefined) return text;
  if (obj.members.length === 1) return `${text.slice(0, obj.open + 1)}${text.slice(obj.close)}`;
  const previous = obj.members[index - 1];
  if (previous !== undefined) {
    return `${text.slice(0, previous.valueEnd)}${text.slice(member.valueEnd)}`;
  }
  const next = obj.members[1];
  return next === undefined
    ? text
    : `${text.slice(0, member.keyStart)}${text.slice(next.keyStart)}`;
}

function rootOf(text: string): ObjectSpan {
  const open = skipSpace(text, 0);
  if (text.charAt(open) !== "{") throw new Error("not a JSON object");
  return objectAt(text, open);
}

/** `root[outer][inner] = value`, `outer` made when missing; the rest of `text` stays byte for byte. */
export function setNested(text: string, outer: string, inner: string, value: unknown): string {
  const root = rootOf(text);
  const parent = root.members.find((m) => m.key === outer);
  if (parent === undefined) return addMember(text, root, outer, { [inner]: value });
  const obj = objectAt(text, parent.valueStart);
  const current = obj.members.find((m) => m.key === inner);
  return current === undefined
    ? addMember(text, obj, inner, value)
    : replaceValue(text, current, value);
}

/**
 * `root[outer][inner]` taken out; `outer` too when it is left empty. Null when the whole file is left as an empty
 * object. The rest of `text` stays byte for byte.
 */
export function removeNested(text: string, outer: string, inner: string): string | null {
  const root = rootOf(text);
  const parentIndex = root.members.findIndex((m) => m.key === outer);
  const parent = root.members[parentIndex];
  if (parent === undefined) return text;
  const obj = objectAt(text, parent.valueStart);
  const index = obj.members.findIndex((m) => m.key === inner);
  if (index === -1) return text;
  if (obj.members.length > 1) return dropMember(text, obj, index);
  if (root.members.length === 1) return null;
  return dropMember(text, root, parentIndex);
}
