// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { plain, type Style } from "./style.js";

/** Output is never wider than 80 columns, and narrower when the terminal is. */
export function widthOf(columns: number | undefined): number {
  return Math.min(columns !== undefined && columns > 20 ? columns : 80, 80);
}

/** The key column of a key–value block: 15 cells (wider only for a longer key). */
const KEY_GUTTER = 15;

/**
 * Key–value block (whoami): indented two spaces, the key in `muted` in a fixed 15-cell column; a list value that does
 * not fit goes on lines under the value. Values come painted; `comma` is the painted list separator.
 */
export function keyValues(
  rows: readonly (readonly [string, string | readonly string[]])[],
  width: number,
  style: Style,
): string {
  const keyWidth = Math.max(KEY_GUTTER, ...rows.map(([key]) => key.length + 2));
  const comma = style.paint("subtle", ",");
  const lines: string[] = [];
  for (const [key, value] of rows) {
    const items = typeof value === "string" ? [value] : value;
    const wrapped = wrapItems(items, width - 2 - keyWidth, comma);
    wrapped.forEach((line, i) => {
      const label =
        i === 0
          ? `${style.paint("muted", key)}${" ".repeat(keyWidth - key.length)}`
          : " ".repeat(keyWidth);
      lines.push(`  ${label}${line}`.trimEnd());
    });
  }
  return `${lines.join("\n")}\n`;
}

/** Joins items with ", " and starts a new line before an item that would pass the width; an item is never broken. */
export function wrapItems(items: readonly string[], width: number, comma = ","): string[] {
  return wrapPieces(
    items.map((item, i) => (i < items.length - 1 ? `${item}${comma}` : item)),
    width,
  );
}

/** A sentence over lines of at most `width` columns, broken only at spaces. */
export function wrapWords(text: string, width: number): string[] {
  return wrapPieces(text.split(" "), width);
}

function wrapPieces(pieces: readonly string[], width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const piece of pieces) {
    const next = line === "" ? piece : `${line} ${piece}`;
    if (line !== "" && plain(next).length > width) {
      lines.push(line);
      line = piece;
    } else {
      line = next;
    }
  }
  lines.push(line);
  return lines;
}

/** Thousands with a comma (`1,204`): English is the only language shipped. */
export function count(n: number): string {
  return n.toLocaleString("en-US");
}

/**
 * Text from outside the CLI (titles, channel and key names from the API) made safe for one terminal line: control and
 * bidi characters are removed, so no escape sequence can act; line breaks and tabs become spaces. A text the API left
 * out is an empty one.
 */
export function clean(text: string | null | undefined): string {
  return (
    (text ?? "")
      .replace(/[\t\n\r]+/g, " ")
      // eslint-disable-next-line no-control-regex -- control characters are what this removes
      .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
  );
}

/**
 * JSON for the terminal or a pipe: `JSON.stringify`, with the characters it leaves raw that `clean` removes (DEL, C1
 * controls, bidi marks such as U+202E) written as `\uXXXX`. Those only occur inside strings, so the JSON stays valid
 * and parses to the same value.
 */
export function jsonText(value: unknown, space?: number): string {
  return JSON.stringify(value, null, space).replace(
    /[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

const graphemes = (text: string) =>
  Array.from(new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text), (g) => g.segment);

/**
 * A line built around outside text (a post title), never wider than `width`: when it does not fit, the text is cut
 * and ends with the ellipsis. The text keeps at least one character.
 */
export function fitLine(
  build: (text: string) => string,
  text: string,
  width: number,
  ellipsis: string,
): string {
  const full = build(text);
  const over = plain(full).length - width;
  if (over <= 0) return full;
  const parts = graphemes(text);
  const keep = Math.max(1, parts.length - over - ellipsis.length);
  return build(`${parts.slice(0, keep).join("").trimEnd()}${ellipsis}`);
}
