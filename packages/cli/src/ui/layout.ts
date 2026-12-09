import { plain } from "./style.js";

/** Output is never wider than 80 columns, and narrower when the terminal is. */
export function widthOf(columns: number | undefined): number {
  return Math.min(columns !== undefined && columns > 20 ? columns : 80, 80);
}

/** Key–value block: the key column is the longest key + 2; values that do not fit go on indented lines. */
export function keyValues(
  rows: readonly (readonly [string, string | readonly string[]])[],
  width: number,
): string {
  const keyWidth = Math.max(...rows.map(([key]) => key.length)) + 2;
  const lines: string[] = [];
  for (const [key, value] of rows) {
    const items = typeof value === "string" ? [value] : value;
    const wrapped = wrapItems(items, width - keyWidth);
    wrapped.forEach((line, i) => {
      lines.push(`${(i === 0 ? key : "").padEnd(keyWidth)}${line}`.trimEnd());
    });
  }
  return `${lines.join("\n")}\n`;
}

/** Joins items with ", " and starts a new line before an item that would pass the width; an item is never broken. */
export function wrapItems(items: readonly string[], width: number): string[] {
  return wrapPieces(
    items.map((item, i) => (i < items.length - 1 ? `${item},` : item)),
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
 * bidi characters are removed, so no escape sequence can act; line breaks and tabs become spaces.
 */
export function clean(text: string): string {
  return (
    text
      .replace(/[\t\n\r]+/g, " ")
      // eslint-disable-next-line no-control-regex -- control characters are what this removes
      .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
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
