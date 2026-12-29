// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd

/** A piece of a word. */
export type Part =
  | { readonly kind: "text"; readonly text: string; readonly quoted: boolean }
  /** `$NAME`, `${NAME}`, or `${NAME:-word}` with the word it falls back to. */
  | {
      readonly kind: "name";
      readonly name: string;
      readonly quoted: boolean;
      readonly fallback: Word | null;
    }
  /** `NAME=(a b)` */
  | { readonly kind: "list"; readonly words: readonly Word[] }
  /** What only the running shell knows. `inLine`: it comes from the line itself, such as `$(…)`. */
  | { readonly kind: "unknown"; readonly inLine: boolean };

export interface Word {
  readonly parts: readonly Part[];
  /** It holds a pattern (`*.sh`, `{a,b}`) that the shell replaces. */
  readonly isPattern: boolean;
}

export interface Redirect {
  /** `file`: the word is a file. `text`: the word is what the command reads (`<<`, `<<<`). */
  readonly kind: "file" | "text";
  readonly writes: boolean;
  /** It is what the command reads as its input, not through another number (`3<file`). */
  readonly isInput: boolean;
  readonly word: Word;
}

export interface CommandStep {
  readonly kind: "command";
  readonly words: readonly Word[];
  readonly redirects: readonly Redirect[];
  /** How it hangs together with the command in front of it. */
  readonly joined: "first" | "and" | "or" | "pipe";
  /** Another command reads what it writes. */
  readonly pipes: boolean;
}

/** A shell line as a flat list, in the order in which it runs. */
export type Step =
  | CommandStep
  /** The end of `a && b || c`. */
  | { readonly kind: "end" }
  /** `( … )` and `$( … )`: what happens to folders and variables in there stays in there. */
  | { readonly kind: "enter" | "leave" }
  /** `if`, `case`, a loop, a function: it may run, or not, or in part. */
  | { readonly kind: "begin" | "otherwise" }
  | { readonly kind: "close"; readonly loops: boolean }
  | { readonly kind: "for"; readonly name: string; readonly words: readonly Word[] };

export interface ShellLine {
  readonly steps: readonly Step[];
  /** False when a quote or a bracket never ends, or when it is nested too deep to read. */
  readonly isWhole: boolean;
  /** It gives a name to commands of its own, so that a name may stand for something else than elsewhere. */
  readonly namesCommands: boolean;
}

const MAX_DEPTH = 40;
/** What a sum never holds: signs that end a command, quotes, a path, or two words side by side. */
const NO_SUM = /[;\n'"`\\]|\.\/|[\w)}][ \t]+(?:[\w.$]|\/\w)/;

/** Only a space, a tab and a line break end a word; another kind of space is a part of it. */
const PLAIN_RUN = /[^\\'"$` \t\n;&|()<>]+/y;
const DOUBLE_RUN = /[^\\"$`]+/y;
const BRACE_RUN = /[^\\'"$`}]+/y;
const PARAMETER = /([!#]?)([A-Za-z_]\w*|\d+|[@*#?$!-])/y;
const NAME = /[A-Za-z_]\w*|[0-9@*#?$!-]/y;
const REDIRECT = /&>>?|<<<|<<-?|<&|<>|>>|>&|>\||[<>]/y;

const ESCAPES: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};

/** What `$'…'` stands for. */
function decoded(text: string): string {
  return text.replace(
    /\\(?:x([0-9a-f]{1,2})|u([0-9a-f]{1,4})|U([0-9a-f]{1,8})|([0-7]{1,3})|([\s\S]))/gi,
    (all: string, x?: string, u?: string, long?: string, octal?: string, other?: string) => {
      const hex = x ?? u ?? long;
      const code = hex !== undefined ? parseInt(hex, 16) : parseInt(octal ?? "", 8);
      if (other === undefined) return code <= 0x10ffff ? String.fromCodePoint(code) : all;
      return ESCAPES[other] ?? other;
    },
  );
}

function holdsPattern(text: string): boolean {
  if (text.includes("://")) return false;
  if (/[*?]/.test(text)) return true;
  const open = text.indexOf("[");
  if (open !== -1 && text.includes("]", open + 2)) return true;
  const brace = text.indexOf("{");
  const inside = brace === -1 ? "" : text.slice(brace, text.lastIndexOf("}") + 1);
  return inside.includes(",") || inside.includes("..");
}

const text = (value: string, quoted: boolean): Part => ({ kind: "text", text: value, quoted });
const wordOf = (parts: readonly Part[]): Word => ({
  parts,
  isPattern: holdsPattern(
    parts.map((part) => (part.kind === "text" && !part.quoted ? part.text : "_")).join(""),
  ),
});

/** The text of a word that is written without quotes; null for every other one. */
function bareText(word: Word | undefined): string | null {
  const [part, more] = word?.parts ?? [];
  return part?.kind === "text" && !part.quoted && more === undefined ? part.text : null;
}

interface Heredoc {
  readonly end: string;
  readonly isLiteral: boolean;
  readonly trimsTabs: boolean;
  readonly done: (body: Word) => void;
}

/** What is open around a command. */
type Block = "if" | "loop" | "case" | "function" | "group";

class Reader {
  readonly steps: Step[] = [];
  isWhole = true;
  namesCommands = false;
  private at = 0;
  private depth = 0;
  private heredocs: Heredoc[] = [];
  /** Where a `((` is known to begin no sum, so that nothing is read twice at every level. */
  private readonly brackets = new Set<number>();

  private readonly line: string;

  constructor(line: string) {
    this.line = line;
  }

  read(): ShellLine {
    while (this.at < this.line.length) {
      this.list(false);
      // A bracket that closes nothing.
      this.at += 1;
    }
    return { steps: this.steps, isWhole: this.isWhole, namesCommands: this.namesCommands };
  }

  private give(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.at;
    const match = pattern.exec(this.line);
    if (match !== null) this.at += match[0].length;
    return match;
  }

  private has(sign: string): boolean {
    return this.line.startsWith(sign, this.at);
  }

  /** Nothing behind this place can be read as a shell would. */
  private giveUp(): void {
    this.isWhole = false;
    this.at = this.line.length;
  }

  private deeper(read: () => void): void {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) this.giveUp();
    else read();
    this.depth -= 1;
  }

  /** Commands up to the end, or up to the `)` that ends them, which stays. */
  private list(inBrackets: boolean): void {
    const blocks: Block[] = [];
    let words: Word[] = [];
    let redirects: Redirect[] = [];
    let joined: CommandStep["joined"] = "first";
    let wantsPattern = false;
    /** The next `{ … }` is the body of a function. */
    let isBody = false;

    const flush = (pipes: boolean) => {
      if (words.length > 0 || redirects.length > 0)
        this.steps.push({ kind: "command", words, redirects, joined, pipes });
      words = [];
      redirects = [];
    };
    const end = () => {
      flush(false);
      this.steps.push({ kind: "end" });
      joined = "first";
    };
    const close = () => {
      const block = blocks.pop();
      if (block !== undefined && block !== "group")
        this.steps.push({ kind: "close", loops: block === "loop" || block === "function" });
    };
    const open = (block: Block) => {
      blocks.push(block);
      if (block !== "group") this.steps.push({ kind: "begin" });
    };

    /** A word that belongs to the shell itself, where a command begins. */
    const isKeyword = (word: string | null): boolean => {
      switch (word) {
        case "if":
          open("if");
          return true;
        case "while":
        case "until":
          open("loop");
          return true;
        case "for":
        case "select":
          open("loop");
          this.forHead();
          return true;
        case "case":
          open("case");
          this.blanks();
          this.word();
          this.blanks(true);
          this.word();
          wantsPattern = true;
          return true;
        case "function":
          this.blanks();
          this.word();
          isBody = true;
          this.namesCommands = true;
          return true;
        case "{":
          open(isBody ? "function" : "group");
          isBody = false;
          return true;
        case "else":
        case "elif":
          this.steps.push({ kind: "otherwise" });
          return true;
        case "fi":
        case "done":
        case "esac":
        case "}":
          close();
          return true;
        case "then":
        case "do":
        case "!":
        case "time":
        case "coproc":
          return true;
        default:
          return false;
      }
    };

    while (this.at < this.line.length) {
      this.blanks();
      if (wantsPattern) {
        wantsPattern = false;
        if (this.casePattern()) close();
        continue;
      }
      const sign = this.line[this.at];
      if (sign === undefined) break;
      if (sign === "\n") {
        this.at += 1;
        end();
        this.bodies();
      } else if (sign === ")") {
        if (inBrackets) break;
        this.at += 1;
      } else if (sign === ";") {
        this.at += 1;
        end();
        if (this.give(/[;&]+/y) !== null && blocks.at(-1) === "case") {
          this.steps.push({ kind: "otherwise" });
          wantsPattern = true;
        }
      } else if (sign === "|" || (sign === "&" && !this.has("&>"))) {
        const operator = this.give(/&&|\|\||\|&?|&/y)?.[0];
        if (operator === "&") end();
        else {
          flush(operator?.startsWith("|") === true && operator !== "||");
          joined = operator === "&&" ? "and" : operator === "||" ? "or" : "pipe";
        }
      } else if (sign === "(" && words.length === 0) {
        if (this.arithmetic()) continue;
        this.at += 1;
        this.nested();
      } else if (sign === "(") {
        // `name()`: what follows is its body.
        isBody = words.length === 1 && this.give(/\([ \t]*\)/y) !== null;
        if (isBody) {
          this.namesCommands = true;
          words = [];
          continue;
        }
        this.isWhole = false;
        this.at += 1;
        this.nested();
      } else if ((sign === "<" || sign === ">" || sign === "&") && !/[<>]\(/.test(this.next(2))) {
        this.redirect(redirects, "0");
      } else {
        // `2>file`: the number is no word of its own.
        const number = this.give(/\d+(?=[<>])/y)?.[0];
        if (number !== undefined) {
          this.redirect(redirects, number);
          continue;
        }
        const word = this.word();
        const bare = bareText(word);
        if (words.length === 0 && isKeyword(bare)) continue;
        words.push(word);
        if (bare === "[[" && words.length === 1) this.condition(words);
      }
    }
    end();
    while (blocks.length > 0) close();
  }

  private next(count: number): string {
    return this.line.slice(this.at, this.at + count);
  }

  /** Spaces and comments; with `lines`, line breaks too. */
  private blanks(lines = false): void {
    while (this.give(/(?:[ \t]|\\\n)+/y) !== null || (lines && this.give(/\n+/y) !== null));
    if (this.has("#")) this.give(/#[^\n]*/y);
  }

  /** `for NAME in a b c` */
  private forHead(): void {
    this.blanks();
    if (this.arithmetic(true)) return;
    const name = this.give(/[A-Za-z_]\w*/y)?.[0];
    if (name === undefined) return;
    const words: Word[] = [];
    this.blanks(true);
    if (this.give(/in(?=[ \t\n])/y) !== null) {
      this.blanks();
      while (this.at < this.line.length && !/[;&|()\n]/.test(this.next(1))) {
        const from = this.at;
        words.push(this.word());
        if (this.at === from) this.at += 1;
        this.blanks();
      }
    } else words.push(wordOf([{ kind: "unknown", inLine: true }]));
    this.steps.push({ kind: "for", name, words });
  }

  /** The pattern of a `case`, up to its `)`. True when there is none anymore, but the end. */
  private casePattern(): boolean {
    this.blanks(true);
    if (this.has("(")) this.at += 1;
    while (this.at < this.line.length && !this.has(")")) {
      const from = this.at;
      const word = this.word();
      if (bareText(word) === "esac") return true;
      if (this.at === from) this.at += 1;
      this.blanks(true);
    }
    this.at += 1;
    return false;
  }

  /** `[[ … ]]`, where `<`, `(` and `&&` are no signs of the shell. */
  private condition(words: Word[]): void {
    while (this.at < this.line.length) {
      this.blanks(true);
      const from = this.at;
      const word = this.word();
      words.push(word);
      if (bareText(word) === "]]") return;
      if (this.at === from) this.at += 1;
    }
    this.isWhole = false;
  }

  private redirect(redirects: Redirect[], number: string): void {
    const isInput = /^0+$/.test(number);
    const sign = this.give(REDIRECT)?.[0] ?? "";
    if (sign === "") {
      this.at += 1;
      return;
    }
    this.blanks();
    const word = this.word();
    if (sign === "<<" || sign === "<<-") {
      const parts = word.parts.filter((part) => part.kind === "text");
      this.heredocs.push({
        end: parts.map((part) => part.text).join(""),
        isLiteral: parts.some((part) => part.quoted),
        trimsTabs: sign === "<<-",
        done: (body) => redirects.push({ kind: "text", writes: false, isInput, word: body }),
      });
      return;
    }
    // `2>&1` and `>&-` name no file.
    if (sign.endsWith("&") && /^(?:\d+|-)$/.test(bareText(word) ?? "")) return;
    redirects.push({
      kind: sign === "<<<" ? "text" : "file",
      writes: sign.includes(">"),
      isInput: isInput && !sign.startsWith(">"),
      word,
    });
  }

  /** The texts behind `<<`, which begin on the next line. */
  private bodies(): void {
    const waiting = this.heredocs;
    this.heredocs = [];
    for (const { end, isLiteral, trimsTabs, done } of waiting) {
      const from = this.at;
      let to = -1;
      while (this.at < this.line.length) {
        const start = this.at;
        const stop = this.line.indexOf("\n", start);
        this.at = stop === -1 ? this.line.length : stop + 1;
        const one = this.line.slice(start, stop === -1 ? undefined : stop);
        if ((trimsTabs ? one.replace(/^\t+/, "") : one) !== end) continue;
        to = start;
        break;
      }
      // Where such a text ends without its last line, shells do not agree.
      if (to === -1) this.isWhole = false;
      const body = this.line.slice(from, to === -1 ? undefined : to);
      if (isLiteral) done(wordOf([text(body, true)]));
      else
        done(
          this.inside(body, (reader, parts) => {
            reader.quoted(parts, false);
          }),
        );
    }
  }

  /** Reads another text, such as the one between backticks, into the same steps. */
  private inside(other: string, read: (reader: Reader, parts: Part[]) => void): Word {
    const parts: Part[] = [];
    this.deeper(() => {
      const reader = new Reader(other);
      reader.depth = this.depth;
      read(reader, parts);
      for (const step of reader.steps) this.steps.push(step);
      this.isWhole &&= reader.isWhole;
      this.namesCommands ||= reader.namesCommands;
    });
    return wordOf(parts);
  }

  private nested(): void {
    this.deeper(() => {
      this.steps.push({ kind: "enter" });
      this.list(true);
      if (this.has(")")) this.at += 1;
      else this.isWhole = false;
      this.steps.push({ kind: "leave" });
    });
  }

  /** `((…))`. False, with nothing read, when it is a bracket in a bracket: `((a); b)`. */
  private arithmetic(isLoop = false): boolean {
    const from = this.at;
    if (!this.has("((") || this.brackets.has(from)) return false;
    const { isWhole } = this;
    const count = this.steps.length;
    let open = 2;
    this.at += 2;
    this.deeper(() => {
      const parts: Part[] = [];
      while (open > 0 && this.at < this.line.length) {
        const sign = this.line[this.at] ?? "";
        if (sign === "$") this.dollar(parts, true);
        else if (sign === "`") this.backticks(parts);
        else {
          this.at += 1;
          if (sign === "(") open += 1;
          if (sign === ")") open -= 1;
        }
      }
    });
    // zsh runs `((a; b))` as commands, so only what can be nothing but a sum is one.
    const isSum = isLoop || !NO_SUM.test(this.line.slice(from + 2, this.at - 2));
    if (open === 0 && this.line[this.at - 2] === ")" && isSum) return true;
    this.brackets.add(from);
    this.steps.length = count;
    this.isWhole = isWhole;
    this.at = from;
    return false;
  }

  private word(): Word {
    const parts: Part[] = [];
    while (this.at < this.line.length) {
      const run = this.give(PLAIN_RUN)?.[0];
      if (run !== undefined) {
        parts.push(text(run, false));
        continue;
      }
      const sign = this.line[this.at] ?? "";
      if (sign === "\\") this.escaped(parts);
      else if (sign === "'") this.single(parts);
      else if (sign === '"') {
        this.at += 1;
        parts.push(text("", true));
        this.quoted(parts, true);
      } else if (sign === "$") this.dollar(parts, false);
      else if (sign === "`") this.backticks(parts);
      else if (/^[<>]\(/.test(this.next(2)) && parts.length === 0) {
        this.at += 2;
        this.nested();
        parts.push({ kind: "unknown", inLine: true });
      } else if (sign === "(" && /^[A-Za-z_]\w*\+?=$/.test(bareText(wordOf(parts)) ?? "")) {
        parts.push({ kind: "list", words: this.elements() });
      } else break;
    }
    return wordOf(parts);
  }

  /** The elements of `NAME=(a b)`. */
  private elements(): Word[] {
    const words: Word[] = [];
    this.at += 1;
    this.deeper(() => {
      this.blanks(true);
      while (this.at < this.line.length && !this.has(")")) {
        const from = this.at;
        words.push(this.word());
        if (this.at === from) this.at += 1;
        this.blanks(true);
      }
    });
    this.at += 1;
    return words;
  }

  private escaped(parts: Part[]): void {
    const next = this.line[this.at + 1];
    this.at += 2;
    if (next !== undefined && next !== "\n") parts.push(text(next, true));
  }

  private single(parts: Part[]): void {
    const stop = this.line.indexOf("'", this.at + 1);
    if (stop === -1) this.isWhole = false;
    const to = stop === -1 ? this.line.length : stop;
    parts.push(text(this.line.slice(this.at + 1, to), true));
    this.at = to + 1;
  }

  /** What stands between double quotes, or in a text whose variables a shell fills in. */
  private quoted(parts: Part[], untilQuote: boolean): void {
    while (this.at < this.line.length) {
      const run = this.give(DOUBLE_RUN)?.[0];
      if (run !== undefined) parts.push(text(run, true));
      const sign = this.line[this.at];
      if (sign === '"') {
        this.at += 1;
        if (untilQuote) return;
        parts.push(text(sign, true));
      } else if (sign === "\\") {
        const next = this.line[this.at + 1] ?? "";
        this.at += 2;
        if (next !== "\n") parts.push(text(/[\\$`"]/.test(next) ? next : `\\${next}`, true));
      } else if (sign === "$") this.dollar(parts, true);
      else if (sign === "`") this.backticks(parts);
    }
    if (untilQuote) this.isWhole = false;
  }

  private backticks(parts: Part[]): void {
    const inner = this.give(/`((?:[^\\`]|\\[\s\S])*)`/y)?.[1];
    if (inner === undefined) {
      this.giveUp();
      return;
    }
    this.steps.push({ kind: "enter" });
    this.inside(inner.replace(/\\([\\`$])/g, "$1"), (reader) => {
      reader.read();
    });
    this.steps.push({ kind: "leave" });
    parts.push({ kind: "unknown", inLine: true });
  }

  private dollar(parts: Part[], quoted: boolean): void {
    this.at += 1;
    if (this.arithmetic()) parts.push({ kind: "unknown", inLine: false });
    else if (this.has("(")) {
      this.at += 1;
      this.nested();
      parts.push({ kind: "unknown", inLine: true });
    } else if (this.has("{")) {
      this.at += 1;
      this.deeper(() => {
        this.parameter(parts, quoted);
      });
    } else if (!quoted && this.has("'")) {
      const inner = this.give(/'((?:[^\\']|\\[\s\S])*)'/y)?.[1];
      if (inner === undefined) this.giveUp();
      else parts.push(text(decoded(inner), true));
    } else if (!quoted && this.has('"')) {
      this.at += 1;
      parts.push(text("", true));
      this.quoted(parts, true);
    } else {
      const name = this.give(NAME)?.[0];
      // zsh takes `$NAME:h` for a part of the value, bash for the value and `:h`.
      const isPart = name !== undefined && /^:[ahrelutpqQAP](?!\w)/.test(this.next(3));
      parts.push(
        name === undefined ? text("$", true) : { kind: "name", name, quoted, fallback: null },
      );
      if (isPart) parts.push({ kind: "unknown", inLine: false });
    }
  }

  /** `${…}`, from behind its bracket. */
  private parameter(parts: Part[], quoted: boolean): void {
    const [, sign, name] = this.give(PARAMETER) ?? [];
    if (name !== undefined && sign === "" && this.has("}")) {
      this.at += 1;
      parts.push({ kind: "name", name, quoted, fallback: null });
      return;
    }
    const hasFallback = name !== undefined && sign === "" && this.give(/:?[-=]/y) !== null;
    const inner: Part[] = [];
    while (this.at < this.line.length && !this.has("}")) {
      const run = this.give(BRACE_RUN)?.[0];
      if (run !== undefined) inner.push(text(run, quoted));
      const next = this.line[this.at];
      if (next === "\\") this.escaped(inner);
      else if (next === "'" && !quoted) this.single(inner);
      else if (next === "'") {
        this.at += 1;
        inner.push(text(next, true));
      } else if (next === '"') {
        this.at += 1;
        this.quoted(inner, true);
      } else if (next === "$") this.dollar(inner, quoted);
      else if (next === "`") this.backticks(inner);
    }
    if (this.has("}")) this.at += 1;
    else this.isWhole = false;
    parts.push(
      hasFallback
        ? { kind: "name", name, quoted, fallback: wordOf(inner) }
        : // `${#NAME}` is a number; the rest is made from what the line may have set.
          { kind: "unknown", inLine: sign !== "#" },
    );
  }
}

/** Reads a line as a POSIX shell, bash or zsh would, without running any of it. */
export function readShellLine(line: string): ShellLine {
  return new Reader(line).read();
}
