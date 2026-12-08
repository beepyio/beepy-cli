import { plain } from "./style.js";

/** Output is never wider than 80 columns (terminal style guide). */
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
  const lines: string[] = [];
  let line = "";
  items.forEach((item, i) => {
    const piece = i < items.length - 1 ? `${item},` : item;
    const next = line === "" ? piece : `${line} ${piece}`;
    if (line !== "" && plain(next).length > width) {
      lines.push(line);
      line = piece;
    } else {
      line = next;
    }
  });
  lines.push(line);
  return lines;
}

/** Thousands with a comma (`1,204`): English is the only language shipped. */
export function count(n: number): string {
  return n.toLocaleString("en-US");
}
