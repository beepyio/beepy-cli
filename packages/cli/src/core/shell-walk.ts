// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { resolve } from "node:path";
import { readShellLine, type CommandStep, type Step, type Word } from "./shell-line.js";

/** Stands in a line for a secret that is hidden there. */
export const HIDDEN = "…";

/** What a line meets when it runs. Without `env`, nothing is known of the variables around it. */
export interface World {
  readonly cwd: string;
  readonly homedir: string;
  readonly env: Readonly<Record<string, string | undefined>> | null;
}

/** What a line does, as far as one can tell without running it. */
export interface Walk {
  /** Every word with what is known filled in: each may name a file. */
  readonly texts: ReadonlySet<string>;
  /** What stands where a program does. */
  readonly programs: ReadonlySet<string>;
  /** Scripts that a shell reads: it looks for these on the `PATH` too, whether or not they can be started. */
  readonly scripts: ReadonlySet<string>;
  /** Every `PATH` that the line sets. */
  readonly searchPaths: ReadonlySet<string>;
  /** Every folder that the line may be in. */
  readonly folders: ReadonlySet<string>;
  /** False when something that may name a file, or run, is known only while the line runs. */
  readonly isKnown: boolean;
  /** Something that runs is made by the line itself (`$(…)`, `$1`, what comes through a pipe). */
  readonly makesWhatRuns: boolean;
  /** Programs in another language that stand in the line: `python -c '…'`. */
  readonly codes: readonly string[];
  /** Something that runs holds {@link HIDDEN}. */
  readonly hidesWhatRuns: boolean;
}

/** How much is known of a text: all, not all, or not all because the line itself makes it. */
type Doubt = 0 | 1 | 2;

interface Value {
  /** What it may be. */
  readonly texts: readonly string[];
  readonly doubt: Doubt;
}

interface State {
  folders: ReadonlySet<string>;
  readonly vars: Map<string, Value>;
}

/** One word of a command, for one choice of what its variables may hold. */
interface Arg {
  readonly text: string;
  readonly doubt: Doubt;
  /** `NAME=value`, or an array. */
  readonly sets: string | null;
}

/** No real line has more; a crafted one could take for ever. */
const MAX_CHOICES = 16;
const MAX_TEXT = 32_000;
const MAX_STEPS = 200_000;
const MAX_NESTING = 8;
const MAX_NAMES = 400;
export const MAX_FOLDERS = 40;

const SHELLS = /^(?:ba|da|z|k|mk|a|fi|c|tc)?sh$/;
const INTERPRETERS =
  /^(?:python[\d.]*|node|nodejs|deno|bun|tsx|ts-node|perl[\d.]*|ruby[\d.]*|php[\d.]*|lua[\d.]*|osascript|Rscript|groovy|tclsh|expect|pwsh|powershell|cmd|iex|invoke-expression)$/i;
const AWKS = /^[gmn]?awk$/;
/** An option behind which the program itself stands: `python -c '…'`, `node -e '…'`. */
const INLINE = /^-(?:[A-Za-z]*[ceEr]|p|pe|-eval|-print|-command|command|encodedcommand)$|^\/c$/i;
/** They start the program that their words name. */
const WRAPPERS =
  /^(?:sudo|doas|env|nohup|time|timeout|gtimeout|nice|ionice|chrt|taskset|stdbuf|setsid|setarch|xargs|exec|command|builtin|noglob|nocorrect|watch|parallel|flock|chroot|caffeinate|unbuffer|busybox|toybox|strace|ltrace|dtruss|script|su|runuser|start-process|start|repeat|systemd-run)$/i;
/** They run something of their own that a word names. */
const TASK_RUNNERS =
  /^(?:npm|pnpm|yarn|npx|pnpx|bunx|bun|deno|corepack|make|gmake|just|task|rake|bundle|gradlew?|mvnw?|ant|cargo|go|dotnet|composer|poetry|uv|uvx|pipx|tox|nox|docker|podman|kubectl|ssh|git|gh|systemctl|launchctl|service|open)$/i;
/** They take a whole line for a shell behind `-c`, or as their words. */
const LINE_TAKERS = /^(?:su|runuser|script|flock|watch|parallel)$/;
const MOVERS = /^(?:cd|chdir|pushd|popd)$/;
/** They only read, print or count: no word of theirs is run, or put where something may run it later. */
const READERS =
  /^(?:echo|printf|cat|ls|grep|egrep|fgrep|rg|head|tail|wc|sort|uniq|cut|tr|nl|column|jq|test|\[|\[\[|true|false|:|mkdir|rmdir|rm|touch|chmod|chown|kill|sleep|date|pwd|which|type|du|df|diff|cmp|stat|file|basename|dirname|realpath|wait|exit|return|break|continue|shift|export|declare|typeset|local|readonly|unset|set|read|mapfile|readarray|git|gh|open)$/;
/** Of what only reads: words with which it does more. */
const DOES_MORE =
  /^(?:apply|am|bisect|submodule|config|clone|filter-branch|extension|alias|-c|-x|--exec)$/;
const DECLARERS = /^(?:export|declare|typeset|local|readonly)$/;
const FILLERS = /^(?:read|mapfile|readarray|getopts|let|vared)$/;
const FOLDER_OPTION =
  /^(?:-C|--(?:cwd|chdir|directory|prefix|dir|work-tree|project-directory|working-directory|workdir))(?:=([\s\S]*))?$/;
const SETS = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?\+?=/;
/** A text that may be a line of its own which goes to another folder. */
const MOVES_IN_TEXT = /(?:^|[;&|(\n])\s*(?:cd|pushd)\s/;

/** Every program whose words count here. */
const KNOWN: readonly RegExp[] = [
  SHELLS,
  AWKS,
  INTERPRETERS,
  WRAPPERS,
  TASK_RUNNERS,
  LINE_TAKERS,
  MOVERS,
  DECLARERS,
  FILLERS,
  /^(?:eval|trap|alias|source|\.|printf|unset|set|shift)$/,
];

const maxDoubt = (a: Doubt, b: Doubt): Doubt => (a > b ? a : b);
/** In lower case, as not every system tells the case of a file name. */
const nameOf = (program: string) =>
  program
    .replace(/^.*[/\\]/s, "")
    .replace(/\.exe$/i, "")
    .toLowerCase();
const isOption = (word: string) => /^[-+]./.test(word);
/** A script of this name is what comes to the program from elsewhere. */
const isDevice = (path: string) => /^\/+(?:dev|proc)\//.test(path);
/** These take `NAME=value` as a word like any other, also in quotes. */
const TAKES_SETS = /^(?:env|sudo|doas|export|declare|typeset|local|readonly)$/;

/** Does a program of this name start another one, or run what its words or its input hold? */
export const handsOn = (program: string): boolean =>
  [SHELLS, INTERPRETERS, AWKS, WRAPPERS, LINE_TAKERS, MOVERS, DECLARERS, FILLERS].some((known) =>
    known.test(nameOf(program)),
  ) ||
  /^(?:find|fd|eval|trap|alias|source|\.|set|test|\[|\[\[|sed|vim?|ex|ed|emacs|expect|make-?)$/.test(
    nameOf(program),
  );

class Walker {
  readonly texts = new Set<string>();
  readonly programs = new Set<string>();
  readonly scripts = new Set<string>();
  readonly searchPaths = new Set<string>();
  readonly folders = new Set<string>();
  readonly codes: string[] = [];
  isKnown = true;
  makesWhatRuns = false;
  hidesWhatRuns = false;
  private steps = 0;
  private length = 0;
  private nesting = 0;
  /** Something has set variables that nobody here saw. */
  private isTainted = false;

  private readonly world: World;

  constructor(world: World) {
    this.world = world;
    this.folders.add(world.cwd);
  }

  /** Something is known only while it runs. */
  private miss(doubt: Doubt, runs: boolean): void {
    if (doubt > 0) this.isKnown = false;
    if (doubt === 2 && runs) this.makesWhatRuns = true;
  }

  /** What is run: a program, a script, a line. */
  private runs({ text, doubt }: Pick<Arg, "text" | "doubt">): void {
    this.miss(doubt, true);
    if (text.includes(HIDDEN)) this.hidesWhatRuns = true;
  }

  /** Too much for one line: nothing more is known of it. */
  private stop(): void {
    this.isKnown = false;
    this.makesWhatRuns = true;
  }

  walkWords(words: readonly string[]): void {
    const step: CommandStep = {
      kind: "command",
      words: words.map((text) => ({
        parts: [{ kind: "text", text, quoted: true }],
        isPattern: false,
      })),
      redirects: [],
      joined: "first",
      pipes: false,
    };
    this.walk([step], { folders: new Set([this.world.cwd]), vars: new Map() });
  }

  walkLine(line: string, state: State): State {
    this.length += line.length;
    if (this.nesting >= MAX_NESTING || this.length > 10 * MAX_TEXT) {
      this.stop();
      return state;
    }
    const { steps, isWhole } = readShellLine(line);
    if (!isWhole) this.stop();
    this.nesting += 1;
    const after = this.walk(steps, state);
    this.nesting -= 1;
    return after;
  }

  private walk(steps: readonly Step[], first: State): State {
    let state = first;
    /** The states in which `a && b` may have ended before its last command. */
    let ends: State[] = [];
    const outer: { state: State; ends: State[]; line: Pipeline }[] = [];
    const blocks: { from: number; before: State; ends: State[]; rounds: number }[] = [];
    let line = new Pipeline();

    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      this.steps += 1;
      if (step === undefined || this.steps > MAX_STEPS) {
        this.stop();
        break;
      }
      switch (step.kind) {
        case "command": {
          if (step.joined !== "pipe" && !line.isEmpty) {
            this.settle(line);
            line = new Pipeline();
          }
          if (step.joined === "or" && ends.length > 0) {
            state = united([state, ...ends], this.lookUp);
            ends = [state];
          }
          const before = state;
          state = this.command(step, state, line);
          // In `a || b && c`, c also comes after an a that went well, without b.
          if (step.joined === "or") state = united([state, before], this.lookUp);
          // `a && b` may end before b, and a `cd` may fail; setting a variable does not.
          if (state !== before && (step.joined !== "first" || state.folders !== before.folders))
            ends.push(before);
          if (ends.length > 8) ends = [united(ends, this.lookUp)];
          if (!step.pipes) {
            this.settle(line);
            line = new Pipeline();
          }
          break;
        }
        case "end":
          this.settle(line);
          line = new Pipeline();
          if (ends.length > 0) state = united([state, ...ends], this.lookUp);
          ends = [];
          break;
        case "enter":
          outer.push({ state, ends, line });
          ends = [];
          line = new Pipeline();
          break;
        case "leave": {
          const back = outer.pop();
          if (back !== undefined) ({ state, ends, line } = back);
          break;
        }
        case "begin":
          blocks.push({ from: i, before: state, ends: [], rounds: 0 });
          break;
        case "otherwise": {
          const block = blocks.at(-1);
          if (block === undefined) break;
          block.ends.push(state);
          state = block.before;
          break;
        }
        case "close": {
          const block = blocks.pop();
          if (block === undefined) break;
          const after = united([state, block.before, ...block.ends], this.lookUp);
          // What a round of a loop sets, the next one finds.
          if (step.loops && !isSame(after, block.before)) {
            if (block.rounds < 4) {
              blocks.push({ ...block, before: after, ends: [], rounds: block.rounds + 1 });
              i = block.from;
            } else this.stop();
          }
          state = after;
          break;
        }
        case "for": {
          const values = step.words.map((word) => this.expand(word, state));
          for (const value of values) for (const text of value.texts) this.texts.add(text);
          state = withVar(state, step.name, {
            texts: capped(
              step.words.flatMap((word, at) =>
                (values[at]?.texts ?? []).flatMap((text) => (splits(word) ? pieces(text) : [text])),
              ),
            ),
            doubt: values.reduce<Doubt>(
              (doubt, value) => maxDoubt(doubt, value.doubt),
              values.length > MAX_CHOICES ? 2 : 0,
            ),
          });
          break;
        }
      }
    }
    this.settle(line);
    return state;
  }

  private settle(line: Pipeline): void {
    if (line.doubt > 0 && !line.onlyReads) this.isKnown = false;
  }

  /** The value of a variable that the line has not set. */
  private readonly lookUp = (name: string, state: State): Value => {
    if (/^[?!$#-]$/.test(name)) return { texts: [""], doubt: 0 };
    if (/^(?:\d+|[@*_])$/.test(name)) return { texts: [`$${name}`], doubt: 2 };
    if (name === "PWD") return { texts: [...state.folders].slice(0, MAX_CHOICES), doubt: 0 };
    const value = this.world.env?.[name] ?? (name === "HOME" ? this.world.homedir : undefined);
    if (this.isTainted) return { texts: [value ?? `$${name}`], doubt: 2 };
    return value === undefined ? { texts: [`$${name}`], doubt: 1 } : { texts: [value], doubt: 0 };
  };

  private value(name: string, state: State): Value {
    return state.vars.get(name) ?? this.lookUp(name, state);
  }

  /** What a word may be once the shell has filled it in. */
  private expand(word: Word, state: State): Value {
    let texts = [""];
    const [first] = word.parts;
    // `~ann` is somebody's home folder, or a name that zsh gives to one.
    const isNamedHome = first?.kind === "text" && !first.quoted && /^~[^/]/.test(first.text);
    let doubt: Doubt = word.isPattern || isNamedHome ? 1 : 0;
    for (const [i, part] of word.parts.entries()) {
      let more: Value;
      switch (part.kind) {
        case "text":
          more = { texts: [part.quoted ? part.text : this.tilde(part.text, i === 0)], doubt: 0 };
          break;
        case "name": {
          more = this.value(part.name, state);
          // With an IFS of its own, the line is cut in other places than at spaces.
          if (!part.quoted && state.vars.has("IFS")) more = { ...more, doubt: 2 };
          if (part.fallback === null) break;
          const other = this.expand(part.fallback, state);
          const isSet = state.vars.has(part.name) || more.doubt !== 1;
          more = isSet
            ? { texts: [...more.texts, ...other.texts], doubt: maxDoubt(more.doubt, other.doubt) }
            : other;
          break;
        }
        case "list": {
          const values = part.words.map((one) => this.expand(one, state));
          more = { texts: [values.map((one) => one.texts.join(" ")).join(" ")], doubt: 2 };
          break;
        }
        case "unknown":
          more = { texts: [" "], doubt: part.inLine ? 2 : 1 };
      }
      doubt = maxDoubt(doubt, more.doubt);
      const all = texts.flatMap((begin) => more.texts.map((text) => begin + text));
      texts = capped(all);
      if (texts.length < new Set(all).size || texts.some((text) => text.length > MAX_TEXT)) {
        texts = texts.map((text) => text.slice(0, MAX_TEXT));
        doubt = 2;
      }
    }
    return { texts, doubt };
  }

  private tilde(text: string, isStart: boolean): string {
    const home = this.world.homedir;
    const out = isStart ? text.replace(/^~(?=\/|$)/, () => home) : text;
    return out.replace(/([=:])~(?=\/|$)/g, (_all, sign: string) => sign + home);
  }

  /** One command. Gives the same state back when it changes no folder and no variable. */
  private command(step: CommandStep, state: State, line: Pipeline): State {
    const values = step.words.map((word) => this.expand(word, state));
    for (const { texts } of values) for (const text of texts) this.texts.add(text);
    for (const { kind, word } of step.redirects) {
      const { texts, doubt } = this.expand(word, state);
      for (const text of texts) this.texts.add(text);
      if (kind !== "file") continue;
      this.miss(doubt, false);
      // The name of a file is no secret.
      if (texts.some((text) => text.includes(HIDDEN))) this.hidesWhatRuns = true;
    }
    const after: State[] = [];
    const choices = Math.max(1, ...values.map(({ texts }) => texts.length));
    for (let choice = 0; choice < choices; choice += 1) {
      const args = step.words.flatMap((word, i): Arg[] => {
        const { texts, doubt } = values[i] ?? { texts: [], doubt: 0 };
        const text = texts[Math.min(choice, texts.length - 1)] ?? "";
        const [part] = word.parts;
        const sets =
          part?.kind === "text" && !part.quoted ? (SETS.exec(part.text)?.[1] ?? null) : null;
        if (sets !== null || !splits(word)) return [{ text, doubt, sets }];
        const cut = pieces(text);
        // What is not known is not nothing.
        if (cut.length === 0 && doubt > 0) return [{ text, doubt, sets: null }];
        return cut.map((piece) => ({ text: piece, doubt, sets: null }));
      });
      after.push(this.chosen(step, args, state, line));
    }
    return after.every((one) => one === state) ? state : united(after, this.lookUp);
  }

  private chosen(step: CommandStep, args: readonly Arg[], before: State, line: Pipeline): State {
    let state = before;
    let start = 0;
    for (let arg = args[start]; arg !== undefined && arg.sets !== null; arg = args[start]) {
      state = this.assign(arg, state);
      start += 1;
    }
    const words = args.slice(start);
    if (words.length === 0) return state;
    // `A=b program` sets it for that program alone.
    const after = this.program(step, words, state, line);
    if (start === 0) return after;
    if (after === state) return before;
    const vars = new Map(after.vars);
    for (const { sets } of args.slice(0, start)) {
      const old = before.vars.get(sets ?? "");
      if (old === undefined) vars.delete(sets ?? "");
      else vars.set(sets ?? "", old);
    }
    return { ...after, vars };
  }

  private assign(arg: Arg, state: State): State {
    if (arg.sets === null) return state;
    const text = arg.text.slice(arg.text.indexOf("=") + 1);
    const isMore = /^[^=]*\+=/.test(arg.text);
    const old = isMore ? this.value(arg.sets, state) : { texts: [""], doubt: 0 as Doubt };
    const value: Value = {
      texts: capped(old.texts.map((begin) => (begin + text).slice(0, MAX_TEXT))),
      doubt: maxDoubt(old.doubt, arg.doubt),
    };
    if (arg.sets === "PATH") {
      for (const path of value.texts) this.searchPaths.add(path);
      this.miss(value.doubt, true);
    }
    if (state.vars.size > MAX_NAMES) this.steps = MAX_STEPS + 1;
    return withVar(state, arg.sets, value);
  }

  private program(step: CommandStep, all: readonly Arg[], before: State, line: Pipeline): State {
    let state = before;
    const taker = all.findIndex(({ text }) => TAKES_SETS.test(nameOf(text)));
    const words = all.map((word, i) =>
      taker !== -1 && i > taker && word.sets === null
        ? { ...word, sets: SETS.exec(word.text)?.[1] ?? null }
        : word,
    );
    /** Where a program may stand: `sudo -u ann env A=b deploy` has it in four places. */
    const places = [...leads(words, 0)];
    for (const [i, { text }] of words.entries())
      if (/^-(?:exec|ok)(?:dir)?$/.test(text)) {
        places.push(...leads(words, i + 1));
        // It runs in every folder where something is found.
        if (text.endsWith("dir")) this.isKnown = false;
      }
    const isReader = READERS.test(nameOf(words[0]?.text ?? ""));
    const onlyReads =
      isReader &&
      !words.some(({ text }) => DOES_MORE.test(text)) &&
      !step.redirects.some(
        ({ writes, word }) =>
          writes && this.expand(word, state).texts.some((to) => to !== "/dev/null"),
      );
    line.add(
      words.reduce<Doubt>((doubt, word) => maxDoubt(doubt, word.doubt), 0),
      onlyReads,
    );
    for (const i of places) {
      const word = words[i];
      if (word?.sets !== null || (i > 0 && isOption(word.text))) continue;
      this.runs(word);
      this.programs.add(word.text);
    }
    for (const [i, { text }] of words.entries()) {
      const folder = FOLDER_OPTION.exec(text);
      if (folder !== null) this.visit(state, folder[1] ?? words[i + 1]?.text ?? "");
      if (i > 0 && !isReader && /\s/.test(text) && MOVES_IN_TEXT.test(text))
        this.aside(text, state);
    }
    const isPlace = new Set(places);
    // `env A=b program` sets it for that program alone.
    let inner = state;
    for (const i of places) if (words[i] !== undefined) inner = this.assign(words[i], inner);
    for (const [i, { text }] of words.entries()) {
      // `echo sh x` runs no shell.
      if ((isReader && !isPlace.has(i)) || !KNOWN.some((known) => known.test(nameOf(text))))
        continue;
      this.steps += words.length - i;
      if (this.steps > MAX_STEPS) {
        this.stop();
        break;
      }
      const after = this.runner(step, words, i, isPlace.has(i), inner);
      if (after !== inner) state = inner = after;
    }
    return state;
  }

  /** What the program at this place does with the words behind it. */
  private runner(
    step: CommandStep,
    words: readonly Arg[],
    at: number,
    isPlace: boolean,
    state: State,
  ): State {
    const name = nameOf(words[at]?.text ?? "");
    const args = words.slice(at + 1);
    if (SHELLS.test(name)) this.shell(step, words, at, isPlace, state);
    else if (AWKS.test(name)) {
      if (args.some(({ text }) => text.includes(HIDDEN))) this.hidesWhatRuns = true;
      this.codes.push(...args.map(({ text }) => text));
    } else if (INTERPRETERS.test(name)) this.interpreter(step, args, isPlace, state);
    else if (WRAPPERS.test(name)) this.hiddenOperand(args);
    if (
      TASK_RUNNERS.test(name) &&
      args.some(({ text }, i) => isBareHidden(text, args[i - 1]?.text))
    )
      this.hidesWhatRuns = true;
    if (!isPlace) return state;
    // What comes through the pipe becomes words of the program.
    if (/^(?:xargs|parallel)$/.test(name) && step.joined === "pipe") {
      const program = [...leads(words, at)].at(-1) ?? at;
      const started = words[program]?.text ?? "";
      if (program === at || handsOn(started)) this.miss(2, true);
      else if (!READERS.test(nameOf(started))) this.miss(1, false);
    }
    if (LINE_TAKERS.test(name)) this.lineTaker(name, args, state);
    if (MOVERS.test(name)) return this.move(name, args, state);
    if (name === "eval") {
      const text = args.map((arg) => arg.text).join(" ");
      const doubt = args.reduce<Doubt>((sum, arg) => maxDoubt(sum, arg.doubt), 0);
      this.miss(doubt, true);
      if (doubt > 0) this.isTainted = true;
      return this.walkLine(text, state);
    }
    if (name === "trap" && args[0] !== undefined) {
      this.miss(args[0].doubt, true);
      this.walkLine(args[0].text, state);
    }
    if (name === "alias")
      for (const { text, doubt } of args) {
        this.runs({ text, doubt });
        this.walkLine(text.slice(text.indexOf("=") + 1), state);
      }
    if (name === "source" || name === ".") {
      if (args[0] !== undefined) {
        this.runs(isDevice(args[0].text) ? { ...args[0], doubt: 2 } : args[0]);
        this.scripts.add(args[0].text);
      }
      this.isTainted = true;
    }
    return this.sets(name, args, state);
  }

  /** The commands that set variables. */
  private sets(name: string, args: readonly Arg[], before: State): State {
    let state = before;
    if (DECLARERS.test(name)) {
      if (args.some(({ text }) => /^-\w*n/.test(text)) && name !== "export") this.isTainted = true;
      // `-l`, `-u` and `-i` change the value.
      const isOther = args.some(({ text }) => /^-\w*[luicLRZ]/.test(text));
      for (const arg of args) state = this.assign(isOther ? { ...arg, doubt: 2 } : arg, state);
    } else if (FILLERS.test(name) || (name === "printf" && args[0]?.text === "-v")) {
      for (const { text } of args)
        if (/^[A-Za-z_]\w*$/.test(text))
          state = withVar(state, text, { texts: [`$${text}`], doubt: 2 });
    } else if (name === "unset")
      for (const { text } of args) state = withVar(state, text, { texts: [""], doubt: 0 });
    else if (name === "set" || name === "shift")
      for (const key of state.vars.keys())
        if (/^[\d@*]/.test(key)) state = withVar(state, key, { texts: [`$${key}`], doubt: 2 });
    return state;
  }

  /** `sh -c 'line' name a b`, `sh script a b`, or a shell that reads what comes to it. */
  private shell(
    step: CommandStep,
    words: readonly Arg[],
    at: number,
    isPlace: boolean,
    state: State,
  ): void {
    const args = words.slice(at + 1);
    let i = 0;
    let takesLine = false;
    let readsInput = false;
    for (; i < args.length && isOption(args[i]?.text ?? ""); i += 1) {
      const { text } = args[i] ?? { text: "" };
      if (/^-[A-Za-z]*c/.test(text)) takesLine = true;
      if (/^-[A-Za-z]*s/.test(text)) readsInput = true;
      if (/^[-+][A-Za-z]*[oO]$|^--(?:rcfile|init-file)$/.test(text)) i += 1;
      if (text === "--") {
        i += 1;
        break;
      }
    }
    const operand = args[i];
    if (takesLine) {
      if (operand === undefined) return;
      this.miss(operand.doubt, true);
      this.inner(operand.text, args.slice(i + 1), state);
      return;
    }
    this.hiddenOperand(args);
    if (operand !== undefined && operand.text !== "-" && !readsInput) {
      // `find … -exec sh {} +`, `xargs -I{} sh {}`
      const isMade = operand.text.includes("{}") || isDevice(operand.text);
      this.runs(isMade ? { ...operand, doubt: 2 } : operand);
      this.scripts.add(operand.text);
      return;
    }
    if (isPlace && !args.some(({ text }) => /^--(?:version|help)$/.test(text)))
      this.input(step, words, at, state, true);
  }

  /** A program that reads what it runs from its input. */
  private input(
    step: CommandStep,
    words: readonly Arg[],
    at: number,
    state: State,
    isShell: boolean,
  ): void {
    const sources = step.redirects.filter(({ isInput }) => isInput);
    for (const { kind, word } of sources) {
      const { texts, doubt } = this.expand(word, state);
      for (const text of texts)
        if (kind === "text" && isShell) {
          this.miss(doubt, true);
          this.inner(text, [], state);
        } else this.runs({ text, doubt });
    }
    const isHanded = words.slice(0, at).some(({ text }) => nameOf(text) === "xargs");
    // Its input comes from a pipe, maybe from one around the brackets that it stands in.
    if (sources.length === 0 || isHanded) this.miss(2, true);
  }

  private interpreter(
    step: CommandStep,
    args: readonly Arg[],
    isPlace: boolean,
    state: State,
  ): void {
    const script = args.findIndex(
      ({ text }, i) => !isOption(text) && text !== "-" && !isOption(args[i - 1]?.text ?? ""),
    );
    // `cmd /c` has no dash, so it stands where a script would.
    const head = args.slice(0, script === -1 ? undefined : script + 1);
    if (head.some(({ text }) => INLINE.test(text))) {
      this.codes.push(...args.map(({ text }) => text));
      // In a program of its own, a hidden value could be what it runs.
      if (args.some(({ text }) => text.includes(HIDDEN))) this.hidesWhatRuns = true;
      for (const { doubt } of args) this.miss(doubt, true);
      return;
    }
    this.hiddenOperand(args);
    const { text, doubt } = args[script] ??
      args.find((arg) => !isOption(arg.text)) ?? { text: "-", doubt: 0 };
    if (text !== "-")
      this.runs({ text: "", doubt: text.includes("{}") || isDevice(text) ? 2 : doubt });
    else if (isPlace && !args.some((arg) => /^--?(?:version|help|v|h|V)$/.test(arg.text)))
      this.input(step, args, 0, state, false);
  }

  /** `sudo … program`, `sh … script`: refuses to have hidden what may be that program or script. */
  private hiddenOperand(args: readonly Arg[]): void {
    for (const [i, { text, sets }] of args.entries()) {
      const isValue = i > 0 && isOption(args[i - 1]?.text ?? "");
      if (!text.includes(HIDDEN)) {
        // Behind an option it may be the option's own value, and the program comes later.
        if (!isOption(text) && sets === null && !isValue) return;
      } else if (sets === null && !/^(?:-[^…]*|\w+)=/.test(text)) {
        this.hidesWhatRuns = true;
        return;
      }
    }
  }

  private lineTaker(name: string, args: readonly Arg[], state: State): void {
    const at = args.findIndex(({ text }) => /^(?:-[A-Za-z]*c|--command)$/.test(text));
    const taken = at === -1 ? (/^(?:watch|parallel)$/.test(name) ? args : []) : [args[at + 1]];
    const words = taken.filter((arg) => arg !== undefined);
    if (words.length === 0) return;
    for (const { doubt } of words) this.miss(doubt, true);
    const line = words
      .map(({ text }) => text)
      .filter((text) => at !== -1 || !isOption(text))
      .join(" ");
    this.inner(line, [], state);
  }

  /** A line that a shell of its own runs, with the words behind it as `$0`, `$1` … */
  private inner(line: string, args: readonly Arg[], state: State): void {
    const vars = new Map(state.vars);
    // What is not exported, the shell inside takes from around the line.
    for (const [name, value] of vars) {
      const around = this.world.env?.[name];
      if (around !== undefined && !value.texts.includes(around))
        vars.set(name, { ...value, texts: capped([...value.texts, around]) });
    }
    for (const key of [...vars.keys()]) if (/^[\d@*]/.test(key)) vars.delete(key);
    for (const [i, { text, doubt }] of args.entries())
      vars.set(String(i), { texts: [text], doubt });
    const rest = args.slice(1);
    const all: Value = {
      texts: [rest.map(({ text }) => text).join(" ")],
      doubt: rest.reduce<Doubt>((sum, { doubt }) => maxDoubt(sum, doubt), 0),
    };
    vars.set("@", all).set("*", all);
    this.walkLine(line, { folders: state.folders, vars });
  }

  /** Looks into a text that some program may run as a line, for the files it names alone. */
  private aside(text: string, state: State): void {
    const { isKnown, makesWhatRuns, hidesWhatRuns, isTainted } = this;
    this.inner(text, [], state);
    Object.assign(this, { isKnown, makesWhatRuns, hidesWhatRuns, isTainted });
  }

  private visit(state: State, to: string): ReadonlySet<string> {
    const folders = new Set<string>();
    for (const folder of state.folders) folders.add(resolve(folder, to));
    for (const folder of folders) this.folders.add(folder);
    if (this.folders.size > MAX_FOLDERS) this.steps = MAX_STEPS + 1;
    return folders;
  }

  private move(name: string, args: readonly Arg[], state: State): State {
    const end = args.findIndex(({ text }) => text === "--");
    const operands = args.filter(({ text }, i) => (end !== -1 && i > end) || !/^[-+]/.test(text));
    const [to, more] = operands;
    const isBack = name === "popd" || args.some(({ text }) => /^(?:-|[-+]\d+)$/.test(text));
    if (isBack || (to === undefined && name === "pushd"))
      return { ...state, folders: new Set([...state.folders, ...this.folders]) };
    if (to === undefined) return { ...state, folders: this.visit(state, this.world.homedir) };
    // `cd old new`, and `cd -P link/..`, which goes where the link leads.
    const isPhysical = args.some(({ text }) => /^-\w*P/.test(text)) && to.text.includes("..");
    if (to.doubt > 0 || more !== undefined || isPhysical) this.isKnown = false;
    const folders = new Set(this.visit(state, to.text));
    const path = this.value("CDPATH", state);
    if (path.doubt === 0 || state.vars.has("CDPATH"))
      for (const text of path.texts)
        for (const entry of text.split(":").filter((one) => one !== ""))
          for (const folder of this.visit(state, `${entry}/${to.text}`)) folders.add(folder);
    return { ...state, folders };
  }
}

/** The commands of `a | b`, of which each hands its output to the next. */
class Pipeline {
  isEmpty = true;
  doubt: Doubt = 0;
  onlyReads = true;

  add(doubt: Doubt, onlyReads: boolean): void {
    this.isEmpty = false;
    this.doubt = maxDoubt(this.doubt, doubt);
    this.onlyReads &&= onlyReads;
  }
}

/** The places from `from` on at which a program may stand: the first word, and more behind one that starts others. */
function* leads(words: readonly Arg[], from: number): Generator<number> {
  for (let i = from; i < words.length; i += 1) {
    yield i;
    const { text, sets } = words[i] ?? { text: "", sets: null };
    const isLead =
      sets !== null ||
      (i > from && isOption(text)) ||
      WRAPPERS.test(nameOf(text)) ||
      (i > from && /^[\d.]+[smhd]?$/.test(text)) ||
      (i > from && isOption(words[i - 1]?.text ?? ""));
    if (!isLead) return;
  }
}

/** A hidden word that no name in front of it calls a secret: only its shape does. */
function isBareHidden(text: string, previous: string | undefined): boolean {
  return (
    /^[^\s=:/…]*…/.test(text) &&
    !text.startsWith("-") &&
    !/^(?:-.*|bearer|basic)$/i.test(previous ?? "")
  );
}

/** Whether the shell cuts the word at the spaces of what it fills in. */
const splits = (word: Word): boolean =>
  word.parts.some((part) => part.kind === "name" && (!part.quoted || part.name === "@"));
const pieces = (text: string): string[] => text.split(/[ \t\n]+/).filter((piece) => piece !== "");

const capped = (texts: readonly string[]): string[] => [...new Set(texts)].slice(0, MAX_CHOICES);

function withVar(state: State, name: string, value: Value): State {
  return { ...state, vars: new Map(state.vars).set(name, value) };
}

/** The state when any of these may be the one. */
function united(states: readonly State[], lookUp: (name: string, state: State) => Value): State {
  const [first, ...others] = states;
  if (first === undefined) return { folders: new Set(), vars: new Map() };
  if (others.every((one) => one === first)) return first;
  const vars = new Map<string, Value>();
  for (const name of new Set(states.flatMap(({ vars: all }) => [...all.keys()]))) {
    const values = states.map((state) => state.vars.get(name) ?? lookUp(name, state));
    const all = new Set(values.flatMap(({ texts }) => texts));
    vars.set(name, {
      texts: capped([...all]),
      doubt: values.reduce<Doubt>(
        (doubt, value) => maxDoubt(doubt, value.doubt),
        all.size > MAX_CHOICES ? 2 : 0,
      ),
    });
  }
  return { folders: new Set(states.flatMap(({ folders }) => [...folders])), vars };
}

function isSame(a: State, b: State): boolean {
  if (a.folders.size !== b.folders.size || a.vars.size !== b.vars.size) return false;
  for (const [name, { texts, doubt }] of a.vars) {
    const other = b.vars.get(name);
    if (other?.doubt !== doubt || other.texts.length !== texts.length) return false;
  }
  return true;
}

/** Follows a line through its folders and variables, without running any of it. */
export function walkShellLine(line: string, world: World): Walk {
  const walker = new Walker(world);
  walker.walkLine(line, { folders: new Set([world.cwd]), vars: new Map() });
  return walker;
}

/** The same for a program and its arguments, which no shell reads before it starts. */
export function walkWords(words: readonly string[], world: World): Walk {
  const walker = new Walker(world);
  walker.walkWords(words);
  return walker;
}
