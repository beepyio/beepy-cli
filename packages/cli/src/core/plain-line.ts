// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { resolve } from "node:path";
import {
  baseName,
  isHarmlessName,
  isKnownGit,
  isKnownProgram,
  isOwnScript,
  movesFiles,
  ONLY_READ,
  PLAIN_SHELLS,
  SCRIPT_RUNNERS,
  startsAnother,
} from "./known-programs.js";
import { isSecretOption } from "./secret-mask.js";

/*
 * Tells whether a line is understood whole. It knows a small part of what a shell does, and says "no" to all the rest:
 * so what is missing here costs a note too many on the ask, never one too few. Whoever adds something has to be sure
 * that every shell reads it in the same way, and that all it runs is named in the line.
 */

/** What a line meets when it runs. */
export interface PlainWorld {
  readonly cwd: string;
  readonly homedir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Is it a folder now, with no link on the way from `from` to it? */
  readonly isRealFolder: (from: string, to: string) => boolean;
}

/** Stands in a word for the value of a variable. */
const VALUE = "\0";

interface PlainWord {
  /** Without its quotes; each variable is a {@link VALUE}. */
  readonly text: string;
  /** It holds a variable outside quotes, whose value the shell may cut into words. */
  readonly isLoose: boolean;
  /** `NAME=…` as a shell knows it: the name stands outside quotes. */
  readonly sets: string | null;
}

interface PlainCommand {
  readonly words: readonly PlainWord[];
  /** It writes into a file. */
  readonly writes: boolean;
}

const MAX_NESTING = 4;

const BLANKS = /[ \t]+(?:\\\n[ \t]*)*/y;
const SEPARATOR = /&&|;|\n/y;
const BARE = /[\p{L}\p{N}_.,:/@%+=-]+/uy;
const SINGLE = /'([^']*)'/y;
const DOUBLE_TEXT = /[^"\\$`]+/y;
/** In zsh, `$NAME:h` and `$NAME[1]` are parts of the value. */
const VARIABLE = /\$(?:[A-Za-z_]\w*(?![\w:[])|\{[A-Za-z_]\w*\})/y;
/** `2>&1`, `>file`, `<file` */
const NUMBER_TO_NUMBER = /[12]?>&[12](?=[ \t\n;]|$)/y;
const REDIRECT = /[12]?>>?(?![>&|(])|<(?![<&>(])/y;
const SETS = /^([A-Za-z_]\w*)=/;

/** Cuts a line for a POSIX shell into commands; null when it holds anything but plain words and what joins them. */
function plainCommands(line: string, homedir: string): PlainCommand[] | null {
  let at = 0;
  const give = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const match = pattern.exec(line);
    if (match !== null) at += match[0].length;
    return match;
  };
  const isEnd = () => at >= line.length || /[ \t\n;&<>]/.test(line.charAt(at));

  /** What stands in double quotes, from behind the first one; null when it is not plain. */
  const quoted = (): string | null => {
    let text = "";
    for (;;) {
      const sign = line[at];
      if (sign === undefined || sign === "`") return null;
      if (sign === '"') {
        at += 1;
        return text;
      }
      if (sign === "\\") {
        const next = line[at + 1];
        if (next === undefined || next === "\n") return null;
        text += /["\\$`]/.test(next) ? next : `\\${next}`;
        at += 2;
      } else if (sign === "$") {
        if (give(VARIABLE) === null) return null;
        text += VALUE;
      } else text += give(DOUBLE_TEXT)?.[0] ?? "";
    }
  };

  const word = (): PlainWord | null => {
    let text = "";
    let isLoose = false;
    let sets: string | null = null;
    // `=x` is a program's path in zsh, and only a home folder of one's own is known.
    if (line[at] === "=") return null;
    if (line[at] === "~") {
      at += 1;
      if (!isEnd() && line[at] !== "/") return null;
      text = homedir;
    } else sets = SETS.exec(line.slice(at, at + 200))?.[1] ?? null;
    while (!isEnd()) {
      const sign = line[at];
      if (sign === "'") {
        const inner = give(SINGLE)?.[1];
        if (inner === undefined) return null;
        text += inner;
      } else if (sign === '"') {
        at += 1;
        const inner = quoted();
        if (inner === null) return null;
        text += inner;
      } else if (sign === "$") {
        if (give(VARIABLE) === null) return null;
        text += VALUE;
        isLoose = true;
      } else {
        const bare = give(BARE)?.[0];
        if (bare === undefined) return null;
        text += bare;
      }
    }
    return { text, isLoose, sets };
  };

  if (line.includes(VALUE)) return null;
  const commands: PlainCommand[] = [];
  let words: PlainWord[] = [];
  let writes = false;
  /** `&&` waits for a command. */
  let isOpen = false;
  while (at < line.length) {
    if (give(BLANKS) !== null) continue;
    const separator = give(SEPARATOR)?.[0];
    if (separator !== undefined) {
      if (words.length > 0) commands.push({ words, writes });
      else if (separator !== "\n") return null;
      isOpen = separator === "&&" || (isOpen && words.length === 0);
      words = [];
      writes = false;
      continue;
    }
    // Only by itself, between two blanks, is it one in every shell.
    if (at === 0 || /[ \t\n;&]/.test(line.charAt(at - 1))) {
      if (give(NUMBER_TO_NUMBER) !== null) continue;
      const redirect = give(REDIRECT)?.[0];
      if (redirect !== undefined) {
        give(BLANKS);
        const file = isEnd() ? null : word();
        if (file === null || file.text === "" || !isPlainText(file.text)) return null;
        if (/[<>&]/.test(line.charAt(at)) && !line.startsWith("&&", at)) return null;
        if (redirect !== "<" && file.text !== "/dev/null") writes = true;
        continue;
      }
    }
    // `&`, `<<`, `>(` … begin no word.
    const next = isEnd() ? null : word();
    if (next === null) return null;
    words.push(next);
  }
  if (words.length > 0) commands.push({ words, writes });
  else if (isOpen) return null;
  return commands.length === 0 ? null : commands;
}

/** The same for PowerShell, of which even less is known here. */
function powershellCommands(line: string): PlainCommand[] | null {
  // It takes round quotes for quotes, so none may stand in a text either.
  if (/[\0$`\u2018-\u201f]/.test(line)) return null;
  const texts = [""];
  for (const [piece] of line.matchAll(/'[^']*'|"[^"]*"|[^;&\n'"]+|&&|[\s\S]/g)) {
    const last = texts.length - 1;
    if (/^(?:;|&&|\n)$/.test(piece)) texts.push("");
    // In front of a program, `&` starts it; behind one it is something else.
    else if (piece !== "&") texts[last] = (texts[last] ?? "") + piece;
    else if ((texts[last] ?? "").trim() !== "") return null;
  }
  const commands: PlainCommand[] = [];
  for (const one of texts.map((text) => text.trim()).filter((text) => text !== "")) {
    const words: PlainWord[] = [];
    let rest = one;
    while (rest !== "") {
      const match = /^(?:'([^']*)'|"([^"]*)"|([\p{L}\p{N}_.:\\/=+-]+))(?:\s+|$)/u.exec(rest);
      if (match === null) return null;
      words.push({ text: match[1] ?? match[2] ?? match[3] ?? "", isLoose: false, sets: null });
      rest = rest.slice(match[0].length);
    }
    commands.push({ words, writes: false });
  }
  return commands.length === 0 ? null : commands;
}

/** No variable, no way back out of a folder (which may be a link), and no file that is a part of the system's own view. */
function isPlainText(text: string): boolean {
  if (text.includes(VALUE) || /(?:^|[=@:])\/+(?:dev|proc)\/(?!null$)/i.test(text)) return false;
  let isInside = false;
  for (const part of text.split(/[/\\]/)) {
    if (part === ".." && isInside) return false;
    if (part !== "" && part !== "." && part !== "..") isInside = true;
  }
  return true;
}

/** What a program might take for a line of its own, or for a pattern. */
const MAY_BE_A_LINE =
  /[$`]|(?:^|[\s;&|(!"'])(?:cd|pushd|popd|eval|source|sh|\.)\s|[;&|]\s*\w*sh$|[\w./-][*[]|\*[\w./-]|\?[\w.]/;
const ADDRESSES = /https?:\/\/[^\s'"*[\]$`]+/g;
/** An option that sends a program to another folder, but for those that are followed. */
const SENDS_ELSEWHERE =
  /^--?(?!(?:cwd|chdir|directory|prefix|dir|work-tree|project-directory|working-directory|workdir)(?:=|$))[\w-]*(?:dir|directory|cwd|root|prefix|folder|work-tree)(?:=|$)|^-(?:cwd|chdir|directory|dir)=/i;
const HEADER = /^[\w-]+: ?(?:(?:Bearer|Basic|Token) )?\0$/i;

/** A variable where only a secret goes. One without quotes could be more than one word. */
const isSecretPlace = ({ text, isLoose }: PlainWord, previous: string): boolean =>
  !isLoose &&
  ((text === VALUE && isSecretOption(previous)) ||
    (HEADER.test(text) && /^(?:-H|--header)$/.test(previous)) ||
    (text.endsWith(`=${VALUE}`) && isSecretOption(text.slice(0, -2))));

class Judge {
  private folder: string;
  /** Files may stand elsewhere, or be others, than before the line. */
  private hasMoved = false;

  private readonly world: PlainWorld;
  private readonly shell: "posix" | "powershell";
  private readonly nesting: number;

  constructor(world: PlainWorld, shell: "posix" | "powershell", nesting = 0) {
    this.world = world;
    this.folder = world.cwd;
    this.shell = shell;
    this.nesting = nesting;
  }

  isPlain(commands: readonly PlainCommand[] | null): boolean {
    return (
      commands?.every(({ words, writes }) => {
        const isPlain = this.command(words);
        this.hasMoved ||= writes;
        return isPlain;
      }) === true
    );
  }

  private command(words: readonly PlainWord[]): boolean {
    let start = 0;
    if (this.shell === "posix")
      for (let word = words[start]; word !== undefined && word.sets !== null; word = words[start]) {
        if (!isHarmlessSet(word)) return false;
        start += 1;
      }
    const rest = words.slice(start);
    return rest.length === 0 || this.program(rest, start === 0 ? "line" : "wrapped");
  }

  /** `place`: where the program stands: in the line itself, behind another program, or behind one that changes the user. */
  private program(words: readonly PlainWord[], place: "line" | "wrapped" | "sudo"): boolean {
    const [first, ...args] = words;
    if (first === undefined || first.text === "" || !isPlainText(first.text)) return false;
    if (isOwnScript(first.text)) return this.starts(args);
    // `sudo` may look for a program in other folders than the `PATH` says.
    if (place === "sudo" && !/[/\\]/.test(first.text)) return false;
    const name = baseName(first.text);
    if (this.shell === "powershell" && /^(?:cd|set-location)$/i.test(name)) return this.move(args);
    if (place === "line" && name === "cd") return this.move(args);
    if (this.shell === "posix") {
      if (place === "line" && name === "export")
        return args.length > 0 && args.every((arg) => arg.sets !== null && isHarmlessSet(arg));
      if (place !== "sudo" && /^(?:sudo|env|nohup|time|timeout)$/.test(name))
        return this.wrapper(name, args);
    }
    const isVersion = args.length === 1 && /^(?:--version|-[vV])$/.test(args[0]?.text ?? "");
    if (PLAIN_SHELLS.has(name) || SCRIPT_RUNNERS.has(name)) {
      if (isVersion) return true;
      const [script, line] = args;
      if (script === undefined || script.text === "" || !isPlainText(script.text)) return false;
      if (PLAIN_SHELLS.has(name) && /^-[le]{0,2}c$/.test(script.text))
        return place !== "sudo" && args.length === 2 && line !== undefined && this.inner(line.text);
      return !script.text.startsWith("-") && this.starts(args.slice(1));
    }
    return isKnownProgram(name) && this.known(name, args);
  }

  /** A script that the line names. */
  private starts(args: readonly PlainWord[]): boolean {
    return !this.hasMoved && args.every(({ text }) => isPlainText(text.replaceAll(VALUE, "x")));
  }

  private known(name: string, args: readonly PlainWord[]): boolean {
    const texts = args.map(({ text }) => text);
    if (name === "git" && !isKnownGit(texts)) return false;
    if (startsAnother(name, texts)) return false;
    if (name === "printf" && texts[0]?.startsWith("-") !== false) return false;
    if (movesFiles(name, texts)) this.hasMoved = true;
    // What another computer runs is not on this one.
    const isRemote =
      name === "ssh" &&
      texts.length === 2 &&
      /^[\w.@-]+$/.test(texts[0] ?? "") &&
      !texts[0]?.startsWith("-");
    const onlyReads = ONLY_READ.has(name) || name === "printf";
    return args.every((arg, i) => {
      const { text } = arg;
      if (text.includes(VALUE)) return name === "echo" || isSecretPlace(arg, texts[i - 1] ?? "");
      if (!isPlainText(text) || SENDS_ELSEWHERE.test(text)) return false;
      return onlyReads || isRemote || !MAY_BE_A_LINE.test(text.replace(ADDRESSES, ""));
    });
  }

  /** `sudo -u app x`, `env NAME=value x`, `timeout 5 x`: another program behind it. */
  private wrapper(name: string, args: readonly PlainWord[]): boolean {
    let at = 0;
    if (name === "sudo")
      for (; /^-[nEu]$/.test(args[at]?.text ?? ""); at += 1) if (args[at]?.text === "-u") at += 1;
    if (name === "timeout") {
      if (!/^\d+[smh]?$/.test(args[at]?.text ?? "")) return false;
      at += 1;
    }
    if (name === "sudo" || name === "env")
      for (; SETS.test(args[at]?.text ?? ""); at += 1) {
        const { text, isLoose } = args[at] ?? { text: "", isLoose: false };
        if (!isHarmlessSet({ text, isLoose, sets: SETS.exec(text)?.[1] ?? null })) return false;
      }
    return this.program(args.slice(at), name === "sudo" ? "sudo" : "wrapped");
  }

  private inner(line: string): boolean {
    if (this.nesting >= MAX_NESTING) return false;
    const judge = new Judge({ ...this.world, cwd: this.folder }, "posix", this.nesting + 1);
    judge.hasMoved = this.hasMoved;
    const isPlain = judge.isPlain(plainCommands(line, this.world.homedir));
    this.hasMoved = judge.hasMoved;
    return isPlain;
  }

  private move(args: readonly PlainWord[]): boolean {
    const [to, more] = args[0]?.text === "--" ? args.slice(1) : args;
    if (to === undefined || more !== undefined) return false;
    const { text } = to;
    if (text === "" || /^[-+]/.test(text) || !isPlainText(text)) return false;
    // With this set, a shell looks for the folder elsewhere first.
    if ((this.world.env.CDPATH ?? "") !== "" && !/^(?:\/|\.{1,2}(?:\/|$))/.test(text)) return false;
    if (!this.world.isRealFolder(this.folder, text)) return false;
    this.folder = resolve(this.folder, text);
    return true;
  }
}

/** `NAME=value` with a value that is known, and a name that changes nothing of what runs. */
function isHarmlessSet({ text, sets }: PlainWord): boolean {
  return sets !== null && isHarmlessName(sets) && !text.includes(VALUE);
}

/** Whether all that a line runs, and where, stands in the line itself. */
export function isPlainLine(
  line: string,
  world: PlainWorld,
  shell: "posix" | "powershell",
): boolean {
  return new Judge(world, shell).isPlain(
    shell === "posix" ? plainCommands(line, world.homedir) : powershellCommands(line),
  );
}

/** The same for a program and its arguments, which no shell reads before it starts. */
export function isPlainCommand(words: readonly string[], world: PlainWorld): boolean {
  if (words.some((word) => word.includes(VALUE))) return false;
  const plain = words.map((text) => ({ text, isLoose: false, sets: null }));
  return new Judge(world, "posix").isPlain([{ words: plain, writes: false }]);
}
