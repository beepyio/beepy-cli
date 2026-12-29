// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { quoteWord, shownWords, splitAskWords } from "../src/core/command-words.js";

const shown = (first: string, ...rest: string[]) => shownWords([first, ...rest]).text;

/** Reads the words back from what is shown, as a shell that knows `$'…'` would. */
function readBack(text: string): string[] {
  const words: string[] = [];
  let rest = text;
  while (rest !== "") {
    const ansi = /^\$'((?:[^'\\]|\\.)*)'(?: |$)/su.exec(rest);
    const single = /^'([^']*)'(?: |$)/su.exec(rest);
    const bare = /^([^ '$\\]+)(?: |$)/su.exec(rest);
    const found = ansi ?? single ?? bare;
    if (found === null) throw new Error(`cannot read ${rest}`);
    const inner = found[1] ?? "";
    words.push(
      ansi === null
        ? inner
        : inner.replace(
            /\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|U([0-9a-f]{8})|(.))/gu,
            (_all, x?: string, u?: string, long?: string, one?: string) => {
              const hex = x ?? u ?? long;
              if (hex !== undefined)
                return u === undefined
                  ? String.fromCodePoint(parseInt(hex, 16))
                  : String.fromCharCode(parseInt(hex, 16));
              return { n: "\n", r: "\r", t: "\t" }[one ?? ""] ?? one ?? "";
            },
          ),
    );
    rest = rest.slice(found[0].length);
  }
  return words;
}

describe("a command as the person sees it", () => {
  const cases: [string[], string][] = [
    [["./deploy.sh", "--env", "production"], "./deploy.sh --env production"],
    [["rsync", "-a", "a/", "ann@host:/srv/b"], "rsync -a a/ ann@host:/srv/b"],
    [["rm", "my file"], "rm 'my file'"],
    [["rm", "my", "file"], "rm my file"],
    [["x", "", "y"], "x '' y"],
    [["x", " "], "x $'\\x20'"],
    [["x", "a  b "], "x $'a\\x20\\x20b\\x20'"],
    [["x", "a\nb\tc\r"], "x $'a\\nb\\tc\\r'"],
    [["x", "a\\nb"], "x 'a\\nb'"],
    [["x", "it's"], "x $'it\\'s'"],
    [["x", "a\\'b"], "x $'a\\\\\\'b'"],
    [["x", "C:\\dir\\a.cmd"], "x 'C:\\dir\\a.cmd'"],
    [["x", "$HOME", "*", "a;b", "`id`"], "x '$HOME' '*' 'a;b' '`id`'"],
    [["x", "~/a", "--dir=~/a", "a~"], "x '~/a' '--dir=~/a' a~"],
    [["A=b", "x"], "'A=b' x"],
    [["env", "A=b", "x"], "env A=b x"],
    [["x", "evil\u202egnp.exe"], "x $'evil\\u202egnp.exe'"],
    [["x", "a\u200bb", "a\u00a0b", "a\u2003b"], "x $'a\\u200bb' $'a\\u00a0b' $'a\\u2003b'"],
    [["x", "\u001b[2K"], "x $'\\u001b[2K'"],
    [["x", "\u{e0041}"], "x $'\\U000e0041'"],
    [["x", "\u05d0", "1"], "x $'\\u05d0' 1"],
    [["x", "caf\u00e9"], "x caf\u00e9"],
    [["x", "cafe\u0301"], "x $'cafe\\u0301'"],
    [["x", "a\u0336b", "\u0301a"], "x $'a\\u0336b' $'\\u0301a'"],
    [["x", "a…b"], "x $'a\\u2026b'"],
    [["x", "\ud800"], "x $'\\ud800'"],
  ];
  it.each(cases)("%j", (words, text) => {
    const [first = "", ...rest] = words;
    expect(shownWords([first, ...rest])).toEqual({ text, hidden: 0 });
    expect(readBack(text)).toEqual(words);
  });

  it("two different lists of words never read the same", () => {
    const parts = ["a", " ", "'", "\\", "$", "\n", "n", '"', "", "\t", "=", "~", "…", "\u00a0"];
    const seen = new Map<string, string>();
    const lists: string[][] = [];
    for (const a of parts)
      for (const b of parts)
        for (const c of parts) lists.push([a + b + c], [a + b, c], [a, b + c], [a, b, c]);
    for (const list of lists) {
      const text = list.map((word) => quoteWord(word)).join(" ");
      expect(readBack(text)).toEqual(list);
      const key = JSON.stringify(list);
      expect(seen.get(text) ?? key).toBe(key);
      seen.set(text, key);
      // Only what one can see and tell apart: no break, no tab, no two spaces in a row.
      expect(text).not.toMatch(/[\n\t\u00a0]| {2}/);
    }
  });

  it("shows … only where a secret is hidden", () => {
    const secret = "hunter".repeat(2);
    expect(shownWords(["./x", "--token", secret, "…"])).toEqual({
      text: "./x --token … $'\\u2026'",
      hidden: 1,
    });
    expect(shown("curl", "-u", `ann lee:${secret}`)).toBe("curl -u 'ann lee:…'");
    expect(() => shown("./x", "--token", `${secret}!`)).toThrow("command_secret_not_plain");
  });
});

describe("the question, its text and the command", () => {
  const split = (operands: string[], args: string[]) => splitAskWords(operands, args, true);

  it("takes what follows -- for the command only behind a question", () => {
    expect(split(["Q", "./x", "a"], ["Q", "--confirm", "--", "./x", "a"])).toMatchObject({
      title: "Q",
      text: undefined,
      command: ["./x", "a"],
      isTooMany: false,
    });
    expect(split(["-Q?", "text"], ["--confirm", "--", "-Q?", "text"])).toMatchObject({
      title: "-Q?",
      text: "text",
      command: null,
    });
    expect(split(["Q", "text"], ["Q", "text"])).toMatchObject({ text: "text", command: null });
    expect(split(["Q"], ["Q", "--"])).toMatchObject({ command: [] });
    expect(split(["Q", "t", "./x"], ["Q", "t", "--", "./x"])).toMatchObject({
      text: "t",
      command: ["./x"],
    });
    expect(split(["Q", "./x", "a"], ["Q", "./x", "a"]).isTooMany).toBe(true);
  });

  it("takes no command without --confirm", () => {
    expect(splitAskWords(["Q", "./x"], ["Q", "--", "./x"], false)).toEqual({
      title: "Q",
      text: "./x",
      command: null,
      isTooMany: false,
    });
  });

  it("keeps a -- of the command, and passes over one that is the value of an option", () => {
    const own = ["npm", "run", "x", "--", "--flag"];
    expect(split(["Q", ...own], ["Q", "--", ...own]).command).toEqual(own);
    const args = ["--ref", "--", "Q", "--confirm"];
    expect(split(["Q"], args)).toMatchObject({ title: "Q", command: null });
    expect(split(["Q", "./x"], [...args, "--", "./x"]).command).toEqual(["./x"]);
  });
});
