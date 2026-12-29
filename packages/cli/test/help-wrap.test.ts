// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { run } from "../src/program.js";
import { fakeRuntime, recordingIo } from "./helpers.js";

/** The help of a command (`[]` is the top one). */
async function help(path: readonly string[]): Promise<string> {
  const io = recordingIo();
  await run([...path, "--help"], io, fakeRuntime().rt);
  return io.stdout();
}

/** The subcommands a help lists under "Commands:". */
function subcommands(text: string): string[] {
  const at = text.indexOf("\nCommands:\n");
  if (at === -1) return [];
  const names: string[] = [];
  for (const line of text.slice(at + 11).split("\n")) {
    const m = /^ {2}([a-z][a-z-]*)\b/.exec(line);
    if (m === null) {
      if (!line.startsWith("   ")) break;
      continue;
    }
    if (m[1] !== "help") names.push(m[1] ?? "");
  }
  return names;
}

async function everyHelp(): Promise<Map<string, string>> {
  const all = new Map<string, string>();
  const queue: string[][] = [[]];
  while (queue.length > 0) {
    const path = queue.shift() ?? [];
    const text = await help(path);
    all.set(["beepy", ...path].join(" "), text);
    for (const name of subcommands(text)) queue.push([...path, name]);
  }
  return all;
}

/** A line of running text: not indented, not a heading, not a two-column row. */
const prose = (line: string) =>
  line !== "" && !/^\s/.test(line) && !line.endsWith(":") && !line.includes("  ");

const WIDTH = 80;

describe("help text", () => {
  it("wraps running text evenly: no line breaks early while the next word would still fit", async () => {
    const helps = await everyHelp();
    expect(helps.size).toBeGreaterThan(10);
    const early: string[] = [];
    for (const [command, text] of helps) {
      const lines = text.split("\n");
      for (let i = 0; i + 1 < lines.length; i++) {
        const a = lines[i] ?? "";
        const b = lines[i + 1] ?? "";
        if (!prose(a) || !prose(b)) continue;
        const next = b.split(" ")[0] ?? "";
        if (a.length + 1 + next.length <= WIDTH - 6) early.push(`${command}: "${a}"`);
      }
    }
    expect(early).toEqual([]);
  });

  it("has no running text wider than 80 columns", async () => {
    const wide = [...(await everyHelp())].flatMap(([command, text]) =>
      text
        .split("\n")
        .flatMap((line) => (prose(line) && line.length > WIDTH ? [`${command}: "${line}"`] : [])),
    );
    expect(wide).toEqual([]);
  });
});
