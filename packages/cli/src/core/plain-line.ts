// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { resolve } from "node:path";
import {
  baseName,
  filesOf,
  holdsSecret,
  isHarmlessName,
  isKnownGit,
  isKnownProgram,
  isOwnScript,
  isRunner,
  keepsFiles,
  looksElsewhere,
  ONLY_READ,
  PLAIN_SHELLS,
  SCRIPT_RUNNERS,
  startsAnother,
} from "./known-programs.js";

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
  /** What stands there now, behind links too: a file (no pipe), a folder, or nothing of the two. */
  readonly kindOf: (from: string, name: string) => "file" | "folder" | null;
  /** Is there something of this name with an ending, such as `deploy.js` for `deploy`? */
  readonly hasLonger: (from: string, name: string) => boolean;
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
  /** The file that is its input. */
  readonly reads: string | null;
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
/** It sets a variable in some shells and is a program in others. */
const ADDS = /^[A-Za-z_]\w*\+=/;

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
    if (line[at] === "=" || ADDS.test(line.slice(at, at + 200))) return null;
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
  let reads: string | null = null;
  /** `&&` waits for a command. */
  let isOpen = false;
  while (at < line.length) {
    if (give(BLANKS) !== null) continue;
    const separator = give(SEPARATOR)?.[0];
    if (separator !== undefined) {
      if (words.length > 0) commands.push({ words, writes, reads });
      else if (separator !== "\n" || writes || reads !== null) return null;
      isOpen = separator === "&&" || (isOpen && words.length === 0);
      words = [];
      writes = false;
      reads = null;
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
        if (redirect === "<") {
          if (reads !== null) return null;
          reads = file.text;
        } else if (file.text !== "/dev/null") writes = true;
        continue;
      }
    }
    // `&`, `<<`, `>(` … begin no word.
    const next = isEnd() ? null : word();
    if (next === null) return null;
    words.push(next);
  }
  if (words.length > 0) commands.push({ words, writes, reads });
  else if (isOpen || writes || reads !== null) return null;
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
    commands.push({ words, writes: false, reads: null });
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
  /[$`]|(?:^|[\s;&|(!"'=@.\\])(?:cd|pushd|popd|eval|source|sh|\.)\s|[;&|]\s*\w*sh$|[\w./-][*[]|\*[\w./-]|\?[\w.]/;
const ADDRESSES = /https?:\/\/[^\s'"*[\]$`]+/g;
/** A word for a script that holds a line which goes to another folder. */
const MOVES_IN_IT = /(?:^|[\s;&|(!"'=@.\\])(?:cd|pushd|popd|chdir)\s/;
/** A part of an address is no file, and looking for one could be a call on Windows. */
const ANY_ADDRESS = /[a-z][a-z0-9+.-]*:\/\/[^\s'"`]*/gi;
/** What may stand around the name of a file in a word. */
const AROUND = /[\s'"`=,:;@|&()<>{}$]+/;
/** The name of a file by its ending, or by the way to it. */
const LIKE_A_FILE = /\.[A-Za-z]\w{0,9}$|^\.{1,2}[/\\]/;
/** An option that sends a program to another folder, but for those that are followed. */
const SENDS_ELSEWHERE =
  /^--?(?!(?:cwd|chdir|directory|prefix|dir|work-tree|project-directory|working-directory|workdir)(?:=|$))[\w-]*(?:dir|directory|cwd|root|prefix|folder|work-tree)(?:=|$)|^-(?:cwd|chdir|directory|dir)=/i;
const HEADER = /^[\w-]+: ?(?:(?:Bearer|Basic|Token) )?\0$/i;

/** A variable where only a secret goes. One without quotes could be more than one word. */
const isSecretPlace = (name: string, args: readonly PlainWord[], at: number): boolean => {
  const { text, isLoose } = args[at] ?? { text: "", isLoose: true };
  const texts = args.map((arg) => arg.text);
  return (
    !isLoose &&
    ((HEADER.test(text) && /^(?:-H|--header)$/.test(texts[at - 1] ?? "")) ||
      ((text === VALUE || /^--?[\w-]+=\0$/.test(text)) && holdsSecret(name, texts, at)))
  );
};

/** The parts of a word that may name a file. */
const partsOf = (text: string): readonly string[] => {
  const rest = text.replace(ANY_ADDRESS, " ");
  return [rest, ...rest.split(AROUND)].filter((part) => part !== "");
};

class Judge {
  private folder: string;
  /** Files may stand elsewhere, or be others, than before the line. */
  private hasMoved = false;
  /** The files that the line starts or reads as they were before it, by their paths. */
  compared = new Set<string>();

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
    if (commands === null) return false;
    let isPlain = true;
    for (const { words, writes, reads } of commands) {
      if (this.hasMoved) this.forget(words);
      const isKnown = this.command(words, reads);
      isPlain &&= isKnown;
      // Behind what is not understood, nothing is as it was.
      this.hasMoved ||= writes || !isKnown;
    }
    return isPlain;
  }

  /** A file that is named again after it may have changed is not the one that was compared. */
  private forget(words: readonly PlainWord[]): void {
    // Not every system tells the case of a file name.
    const texts = words.map(({ text }) => text.toLowerCase());
    for (const path of this.compared)
      if (texts.some((text) => text.includes(baseName(path).toLowerCase())))
        this.compared.delete(path);
  }

  private isFile(name: string): boolean {
    return this.world.kindOf(this.folder, name) === "file";
  }

  private remember(name: string): void {
    if (!this.hasMoved && this.isFile(name)) this.compared.add(resolve(this.folder, name));
  }

  private command(words: readonly PlainWord[], reads: string | null): boolean {
    let start = 0;
    if (this.shell === "posix")
      for (let word = words[start]; word !== undefined && word.sets !== null; word = words[start]) {
        if (!isHarmlessSet(word)) return false;
        start += 1;
      }
    const rest = words.slice(start);
    return rest.length === 0 || this.program(rest, start === 0 ? "line" : "wrapped", reads);
  }

  /** `place`: where the program stands: in the line itself, behind another program, or behind one that changes the user. */
  private program(
    words: readonly PlainWord[],
    place: "line" | "wrapped" | "sudo",
    reads: string | null,
  ): boolean {
    const [first, ...args] = words;
    if (first === undefined || first.text === "" || !isPlainText(first.text)) return false;
    if (isOwnScript(first.text) && !isRunner(first.text))
      return this.starts(first.text, args, reads);
    // `sudo` may look for a program in other folders than the `PATH` says.
    if (place === "sudo" && !/[/\\]/.test(first.text)) return false;
    const name = baseName(first.text);
    if (this.shell === "powershell" && /^(?:cd|set-location)$/i.test(name)) return this.move(args);
    if (place === "line" && name === "cd") return this.move(args);
    if (this.shell === "posix") {
      if (place === "line" && name === "export")
        return args.length > 0 && args.every((arg) => arg.sets !== null && isHarmlessSet(arg));
      if (place !== "sudo" && /^(?:sudo|env|nohup|time|timeout)$/.test(name))
        return this.wrapper(name, args, reads);
    }
    const isVersion = args.length === 1 && /^(?:--version|-[vV])$/.test(args[0]?.text ?? "");
    if (PLAIN_SHELLS.has(name) || SCRIPT_RUNNERS.has(name)) {
      // `bash -v` is something else when it gets a script.
      if (isVersion && reads === null) return true;
      const [script, line] = args;
      if (script === undefined || script.text === "" || !isPlainText(script.text)) return false;
      if (PLAIN_SHELLS.has(name) && /^-[le]{0,2}c$/.test(script.text))
        return place !== "sudo" && args.length === 2 && line !== undefined && this.inner(line.text);
      return !script.text.startsWith("-") && this.starts(script.text, args.slice(1), reads);
    }
    return isKnownProgram(name) && this.known(name, args, reads);
  }

  /** A script that the line names. It has to be there: for `deploy`, some programs start `deploy.js`. */
  private starts(script: string, args: readonly PlainWord[], reads: string | null): boolean {
    const isPlain =
      !this.hasMoved &&
      this.isFile(script) &&
      args.every(({ text }) => isPlainText(text.replaceAll(VALUE, "x")) && !MOVES_IN_IT.test(text));
    if (isPlain) for (const file of [script, reads ?? ""]) this.remember(file);
    // What it does to other files is not seen.
    this.hasMoved = true;
    return isPlain;
  }

  private known(name: string, args: readonly PlainWord[], reads: string | null): boolean {
    const texts = args.map(({ text }) => text);
    if (name === "git" && !isKnownGit(texts)) return false;
    if (startsAnother(name, texts) || looksElsewhere(name, texts)) return false;
    if (name === "printf" && texts[0]?.startsWith("-") !== false) return false;
    // What another computer runs is not on this one.
    const isRemote =
      name === "ssh" &&
      texts.length === 2 &&
      /^[\w.@-]+$/.test(texts[0] ?? "") &&
      !texts[0]?.startsWith("-");
    const onlyReads = ONLY_READ.has(name) || name === "printf";
    // It would work with a file that was not there yet, or was another one, before the line.
    if (this.hasMoved && !onlyReads && !isRemote && name !== "git")
      if (reads !== null || texts.some((text) => this.namesFile(text))) return false;
    if (!onlyReads && !isRemote && this.completes(name, texts)) return false;
    const isPlain = args.every(({ text }, i) => {
      if (text.includes(VALUE)) return name === "echo" || isSecretPlace(name, args, i);
      if (!isPlainText(text) || SENDS_ELSEWHERE.test(text)) return false;
      return onlyReads || isRemote || !MAY_BE_A_LINE.test(text.replace(ADDRESSES, ""));
    });
    if (isPlain && !onlyReads && name !== "git")
      for (const file of [...filesOf(name, texts), reads ?? ""]) this.remember(file);
    if (!isRemote && !keepsFiles(name, texts)) this.hasMoved = true;
    return isPlain;
  }

  private namesFile(text: string): boolean {
    return partsOf(text).some((part) => {
      const kind = this.world.kindOf(this.folder, part);
      return kind === "file" || (kind === null && LIKE_A_FILE.test(part));
    });
  }

  /** `bun app/seed`, `rake -r ./tasks`: may it start a file whose name is longer than the word? */
  private completes(name: string, texts: readonly string[]): boolean {
    const isScript = name === "bun" || name === "rake";
    if (name === "bun" && this.world.kindOf(this.folder, texts[0] ?? "") === "folder") return true;
    return texts.some((text) =>
      partsOf(text).some(
        (part) =>
          (isScript || /[/\\]/.test(part)) &&
          this.world.kindOf(this.folder, part) !== "file" &&
          this.world.hasLonger(this.folder, part),
      ),
    );
  }

  /** `sudo -u app x`, `env NAME=value x`, `timeout 5 x`: another program behind it. */
  private wrapper(name: string, args: readonly PlainWord[], reads: string | null): boolean {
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
    return this.program(args.slice(at), name === "sudo" ? "sudo" : "wrapped", reads);
  }

  private inner(line: string): boolean {
    if (this.nesting >= MAX_NESTING) return false;
    const judge = new Judge({ ...this.world, cwd: this.folder }, "posix", this.nesting + 1);
    judge.hasMoved = this.hasMoved;
    judge.compared = this.compared;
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

export interface Plain {
  /** All that the line runs, and where, stands in the line itself. */
  readonly isPlain: boolean;
  /** The files that it starts or reads as they are now, by their paths: none that it may replace before. */
  readonly compared: ReadonlySet<string>;
}

const judged = (judge: Judge, commands: readonly PlainCommand[] | null): Plain => ({
  isPlain: judge.isPlain(commands),
  compared: judge.compared,
});

export const readPlainLine = (
  line: string,
  world: PlainWorld,
  shell: "posix" | "powershell",
): Plain =>
  judged(
    new Judge(world, shell),
    shell === "posix" ? plainCommands(line, world.homedir) : powershellCommands(line),
  );

/** The same for a program and its arguments, which no shell reads before it starts. */
export function readPlainCommand(words: readonly string[], world: PlainWorld): Plain {
  const plain = words.map((text) => ({ text, isLoose: false, sets: null }));
  const isClear = !words.some((word) => word.includes(VALUE));
  return judged(
    new Judge(world, "posix"),
    isClear ? [{ words: plain, writes: false, reads: null }] : null,
  );
}
