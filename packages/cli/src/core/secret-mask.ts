// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { isApiKeyShape, keyHint } from "./key-mask.js";
import {
  endsAsSecret,
  isByShortWord,
  looksLikeSecret,
  saysWhichSecret,
  SHORT,
  WHICH,
} from "./secret-names.js";

/*
 * Masking of well-known secret shapes, in command output that goes into a post (`beepy run --tail`) and in a command that
 * somebody approves (`beepy ask --runs`). A best effort: it
 * hides what has a recognisable shape, never everything. Every hidden part becomes "…"; a fixed prefix that names the
 * kind of secret (`ghp_`, `AKIA`) stays, and a Beepy key keeps its prefix and last 4 characters, as everywhere else.
 * Every pattern is bounded or starts at a fixed text, so a long line costs linear time.
 */

const PEM_LABEL = "([A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?)";
const PEM_BLOCK = new RegExp(`-----BEGIN ${PEM_LABEL}-----[\\s\\S]*?(?:-----END \\1-----|$)`, "g");
const PEM_BEGIN = new RegExp(`-----BEGIN ${PEM_LABEL}-----`);
const PEM_END = new RegExp(`-----END ${PEM_LABEL}-----`);

/**
 * `name=` / `name:` where the name says that it holds a secret. The name may stand in quotes, and these in others: `"`,
 * `\"`, `\\\"`, `'\''`, `'"'"'`, or the `` `" `` of PowerShell. Beside the colon behind a name in quotes, the line may break
 * once on each side, as in JSON; a value without quotes on the next line could be the next command, so it is none.
 */
const NAME = "(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]{0,48}";
const WORD_IN_NAME =
  "(?:password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)[A-Za-z0-9_.-]{0,48}";
const SEPARATOR =
  /(?:(?:[\\`]{0,16}["']){1,6}(?:[ \t]{0,200}\r?\n)?[ \t]{0,200}:(?:[ \t]{0,200}\r?\n(?=[ \t]{0,200}[\\`]{0,16}["']))?[ \t]{0,200}|(?:[\\`]{0,16}["']){0,6}[ \t]{0,200}[:=][ \t]{0,200})/
    .source;
const NAMED = new RegExp(`${NAME}${WORD_IN_NAME}${SEPARATOR}`, "gi");
/** `DB_PASS`, `--db-pass`, `MYSQL_PWD_ADMIN`, but not `tests_passed`. */
const SHORT_WORD_IN_NAME = `${SHORT}(?:[_.-][A-Za-z0-9_.-]{0,48}|${WHICH})`;
/** In a command, also `DB_PASS=` and `MYSQL_PWD=`. Output keeps the longer words only. */
const NAMED_IN_COMMAND = new RegExp(
  `${NAME}(?:${WORD_IN_NAME}|${SHORT_WORD_IN_NAME})${SEPARATOR}`,
  "gi",
);

/** A Beepy key anywhere, not only the one in use. */
const BEEPY_KEY = /(?<![A-Za-z0-9_-])bpy_[A-Za-z0-9_-]{8,124}(?![A-Za-z0-9_-])/g;

/** Token shapes whose group 1 is a fixed prefix that may stay; what follows it is hidden. */
const TOKENS: readonly RegExp[] = [
  // AWS access key IDs
  /(?<![A-Z0-9])(AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}(?![A-Z0-9])/g,
  // GitHub tokens
  /(?<![A-Za-z0-9_])(gh[pousr]_)[A-Za-z0-9]{36,251}(?![A-Za-z0-9_])/g,
  /(?<![A-Za-z0-9_])(github_pat_)[A-Za-z0-9_]{22,240}/g,
  // GitLab personal access tokens
  /(?<![A-Za-z0-9_-])(glpat-)[A-Za-z0-9_-]{20,250}/g,
  // Slack tokens and incoming webhooks
  /(?<![A-Za-z0-9-])(xox[abeoprs]-)[A-Za-z0-9-]{10,250}/g,
  /(https:\/\/hooks\.slack\.com\/services\/)[A-Za-z0-9/]{8,200}/g,
  // Stripe secret and restricted keys, webhook secrets
  /(?<![A-Za-z0-9_])((?:sk|rk)_(?:live|test)_)[A-Za-z0-9]{10,247}/g,
  /(?<![A-Za-z0-9_])(whsec_)[A-Za-z0-9+/=]{16,200}/g,
  // npm tokens
  /(?<![A-Za-z0-9_])(npm_)[A-Za-z0-9]{36}(?![A-Za-z0-9])/g,
  // Google API keys
  /(?<![A-Za-z0-9_-])(AIza)[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
  // OpenAI and Anthropic style keys
  /(?<![A-Za-z0-9_-])(sk-(?:ant-|proj-)?)[A-Za-z0-9_-]{20,250}/g,
  // JSON Web Tokens
  /(?<![A-Za-z0-9_-])(eyJ)[A-Za-z0-9_-]{8,8192}\.eyJ[A-Za-z0-9_-]{8,8192}\.[A-Za-z0-9_-]{8,8192}/g,
  // HTTP authorization values
  /\b(Bearer[ \t]+)[A-Za-z0-9._~+/-]{16,}=*/g,
  /\b(Authorization:[ \t]*Basic[ \t]+)[A-Za-z0-9+/]{8,}=*/gi,
  // The password in a URL: scheme://user:password@host
  /(:\/\/[^\s/:@]{1,64}:)[^\s/@]{1,256}(?=@)/g,
];

function beepyKey(key: string): string {
  const { prefix, last4 } = keyHint(key);
  return `${prefix}…${last4}`;
}

/** What stands in place of a whole value. */
const hiddenValue = (value: string): string => (isApiKeyShape(value) ? beepyKey(value) : "…");

/** Private key blocks; a block cut off at the top (its BEGIN line not in the text) is hidden from the start. */
function maskPem(text: string): string {
  const end = PEM_END.exec(text);
  const begin = PEM_BEGIN.exec(text);
  let out = text;
  if (end !== null && (begin === null || begin.index > end.index))
    out = `…\n${text.slice(end.index)}`;
  return out.replace(PEM_BLOCK, (block, label: string) =>
    block.endsWith(`-----END ${label}-----`)
      ? `-----BEGIN ${label}-----\n…\n-----END ${label}-----`
      : `-----BEGIN ${label}-----\n…`,
  );
}

/** A secret that was found: its value, and what the decision to hide it may depend on. */
interface Found {
  readonly value: string;
  /** For a `name=value`: the name with its separator, and the text after the value and its quote. */
  readonly named?: { readonly name: string; readonly after: string };
  /** For a token shape: all of it, and a few characters in front of it and behind it. */
  readonly shape?: { readonly whole: string; readonly before: string; readonly after: string };
  /** The value begins with a quote that never ends, so where it does is not known. */
  readonly isOpen?: boolean;
}

/** Whether to hide what was found. */
type Decide = (found: Found) => boolean;

/** A value with the quotes around it. */
interface Value {
  readonly open: string;
  readonly value: string;
  readonly close: string;
  readonly isOpen: boolean;
}

/** One quote with the escapes in front of it. */
const QUOTE = /[\\`]{0,16}["']/g;
const FIRST_QUOTE = /[\\`]{0,16}["']/y;
/** A single quote inside single quotes, as a shell needs it written, and the same with double quotes. */
const QUOTED_QUOTE = /'\\''|'"'"'|"'"'"/y;
const DOUBLE_QUOTED = /"((?:[^"\\\n]|\\.)*)"/y;
/** In YAML and SQL, `''` is a quote inside the value. */
const SINGLE_QUOTED = /'((?:[^'\n]|'')*)'/y;
/** Behind `""`, the value of `""name"":""value""`. */
const BEHIND_EMPTY = /[\p{L}\p{N}_][^\s"'&,;…]*/uy;

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** Where the line of a place ends, for places from left to right. A long line is looked through only once. */
function lineEnds(text: string): (at: number) => number {
  let end = -1;
  return (at) => {
    if (at > end) end = text.indexOf("\n", at);
    if (end === -1) end = text.length;
    return end;
  };
}

/** The value that begins at `at` with a quote; null when that quote holds nothing. */
function quotedAt(text: string, at: number, lineEnd: number): Value | null {
  const idiom = matchAt(QUOTED_QUOTE, text, at)?.[0];
  const open = idiom ?? matchAt(FIRST_QUOTE, text, at)?.[0] ?? "";
  const from = at + open.length;
  const line = text.slice(from, lineEnd);
  const ending = (to: number): Value => ({
    open,
    value: line.slice(0, to),
    close: open,
    isOpen: false,
  });
  if (idiom !== undefined) {
    const to = line.indexOf(idiom);
    if (to !== -1) return ending(to);
  } else if (open.length === 1) {
    const whole = matchAt(open === '"' ? DOUBLE_QUOTED : SINGLE_QUOTED, text, at);
    if (whole?.[1] === "") {
      const behind = matchAt(BEHIND_EMPTY, text, at + 2)?.[0];
      if (behind === undefined) return null;
      const pair = open + open;
      const close = text.startsWith(pair, at + 2 + behind.length) ? pair : "";
      return { open: pair, value: behind, close, isOpen: false };
    }
    if (whole !== null) return ending(whole[1]?.length ?? 0);
  } else
    for (const { 0: quote, index } of line.matchAll(QUOTE)) {
      if (quote === open) return index === 0 ? null : ending(index);
      // The same quote with fewer escapes ends the text around the value.
      if (quote.at(-1) === open.at(-1) && quote.length < open.length) break;
    }
  return { open, value: line, close: "", isOpen: true };
}

const BARE_VALUE = /[^\s"'&,;…]+(?=[\s"'&,;]|$)/y;

function bareAt(text: string, at: number, pattern: RegExp): Value | null {
  const found = matchAt(pattern, text, at)?.[0];
  if (found === undefined) return null;
  // `\"password: x\"`: the escape belongs to the quote behind the value.
  const isEscape = /["']/.test(text.charAt(at + found.length));
  const value = isEscape ? found.replace(/[\\`]{1,16}$/, "") : found;
  return value === "" ? null : { open: "", value, close: "", isOpen: false };
}

const startsQuoted = (text: string, at: number): boolean => matchAt(FIRST_QUOTE, text, at) !== null;
/** A quote with a space or nothing behind it is the end of a text (`grep 'token="' src`), not the start of a value. */
const holdsNothing = ({ value, isOpen }: Value): boolean => isOpen && /^["']?(?:\s|$)/.test(value);

function maskNamed(text: string, hides: Decide, pattern: RegExp): string {
  let out = "";
  let from = 0;
  const lineEnd = lineEnds(text);
  pattern.lastIndex = 0;
  for (let name = pattern.exec(text); name !== null; name = pattern.exec(text)) {
    const at = name.index + name[0].length;
    const found = startsQuoted(text, at)
      ? quotedAt(text, at, lineEnd(at))
      : bareAt(text, at, BARE_VALUE);
    if (found === null) continue;
    const { open, value, close, isOpen } = found;
    // The value may begin on the next line.
    const goesOn = value === "" && text[at + open.length] === "\n";
    if (holdsNothing(found) && !goesOn) continue;
    if (open !== "" && !isOpen && value.includes("…")) continue;
    const end = at + open.length + value.length + close.length;
    const named = { name: name[0], after: text.slice(end, end + 64) };
    if (!hides({ value, named, isOpen })) continue;
    out += `${text.slice(from, at)}${open}${hiddenValue(value)}${close}`;
    from = end;
    pattern.lastIndex = end;
  }
  return out + text.slice(from);
}

/** What may stand between a program and its option: quoted parts, escaped characters, and all that ends no command. */
const BETWEEN = String.raw`(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|[^\n|;&"'\\])*?(?<=\s)`;
/** One word of a command, its quoted parts included. */
const WORD = /(?:"[^"\n]*"|'[^'\n]*'|[^\s"'|;&])+/y;
/** How far behind a program its options are looked for. */
const REACH = 4_000;
const REACH_IN_OUTPUT = 1_000;

/** Programs that take a password in an option that does not say so. */
const OPTIONS: readonly {
  readonly program: RegExp;
  readonly option: RegExp;
  /** The password is what follows the first colon (`name:password`). */
  readonly afterColon: boolean;
  /** What a shell puts in its place (`"$(cat token.txt)"`) shows no secret. */
  readonly mayBeMade?: boolean;
}[] = [
  {
    program: /(?<![\w.-])(?:mysql[a-z]{0,10}|mariadb(?:-[a-z]{1,10})?)(?:\.exe)?(?=\s)/g,
    option: new RegExp(`^${BETWEEN}-p(?=[^\\s;|&)])`),
    afterColon: false,
  },
  {
    program: /(?<![\w.-])curl(?:\.exe)?(?=\s)/g,
    option: new RegExp(
      `^${BETWEEN}(?:-[A-Za-z]{0,10}?u|--(?:proxy-)?user)(?:[ \\t]+|=)?(?=[^\\s;|&)])`,
    ),
    afterColon: true,
  },
  {
    program: /(?<![\w.-])gh(?:\.exe)?[ \t]+secret[ \t]+set(?=\s)/g,
    option: new RegExp(`^${BETWEEN}(?:-b|--body)(?:[ \\t]+|=)(?=[^\\s;|&)])`),
    afterColon: false,
    mayBeMade: true,
  },
];

/** All of it is what a command prints. */
const MADE = /^\$\([^()]*\)$/;

/** An option that takes a secret as the next word: `--password x`, `-token x`. One that switches something takes none. */
const SECRET_OPTION = String.raw`--?(?!-|(?:no|show|skip|print|list|enable|disable|require|allow|without)-)[\w.-]{0,48}?(?:password|passwd|passphrase|secret|token|(?:api|auth|access|private|secret)[_-]?key|credentials?)`;
/** The option with what separates it from its value. */
const SPACED = new RegExp(
  String.raw`(?<![\w./-])${SECRET_OPTION}(?:[ \t]|\\\r?\n){1,64}(?=[^\s])`,
  "gi",
);
const BARE_WORD = /[^\s"'|;&<>()#-][^\s"'|;&<>()]*/y;
const IS_SECRET_OPTION = new RegExp(`^${SECRET_OPTION}$`, "i");
/** Is this the name of an option whose value is a secret? */
export const isSecretOption = (word: string): boolean => IS_SECRET_OPTION.test(word);
/** The option's value is a file (`--private-key ~/.ssh/deploy`), or names one (`--secret id=npmrc,src=.npmrc`). */
const VISIBLE_PLACE = /^(?:~|\.{1,2})\/|^[A-Za-z]:[\\/]/;
const isNoSecret = (option: string, value: string): boolean =>
  VISIBLE_PLACE.test(value) ||
  (value.startsWith("/") && /(?:private[_-]?key|credentials?)$/i.test(option)) ||
  (/-secret$/i.test(option) && /^(?:id|type|src|source|env|target)=/.test(value));

/** `--password x`: what follows an option that is named like a secret. */
function maskSpaced(text: string, hides: Decide): string {
  let out = "";
  let from = 0;
  const lineEnd = lineEnds(text);
  SPACED.lastIndex = 0;
  for (let lead = SPACED.exec(text); lead !== null; lead = SPACED.exec(text)) {
    const at = lead.index + lead[0].length;
    const found = startsQuoted(text, at)
      ? quotedAt(text, at, lineEnd(at))
      : bareAt(text, at, BARE_WORD);
    if (found === null) continue;
    const { open, value, close, isOpen } = found;
    const option = lead[0].replace(/[\s\\]+$/, "");
    if ((value === "" && !isOpen) || value === "…" || isNoSecret(option, value)) continue;
    const end = at + open.length + value.length + close.length;
    const named = { name: `${option}=`, after: text.slice(end, end + 64) };
    if (!hides({ value, named, isOpen })) continue;
    out += `${text.slice(from, at)}${isOpen ? "" : open}${hiddenValue(value)}${close}`;
    from = end;
    SPACED.lastIndex = end;
  }
  return out + text.slice(from);
}

/** The word without the quotes around all of it, and that quote. */
function unquoted(word: string): { readonly inner: string; readonly quote: string } {
  const quote = word.charAt(0);
  const isWhole = /^(["'])(?:(?!\1).)*\1$/.test(word);
  return isWhole ? { inner: word.slice(1, -1), quote } : { inner: word, quote: "" };
}

function maskOptions(text: string, hides: Decide, reach: number): string {
  let out = text;
  for (const { program, option, afterColon, mayBeMade } of OPTIONS) {
    let done = "";
    let at = 0;
    for (const match of out.matchAll(program)) {
      let from = match.index + match[0].length;
      while (from >= at) {
        const found = option.exec(out.slice(from, from + reach));
        if (found === null) break;
        const start = from + found[0].length;
        WORD.lastIndex = start;
        const word = WORD.exec(out)?.[0];
        if (word === undefined) {
          // A quote that never ends: where the value does is not known.
          hides({ value: out.slice(start, start + 1) });
          break;
        }
        const { inner, quote } = unquoted(word);
        const cut = afterColon ? inner.indexOf(":") + 1 : 0;
        const value = inner.slice(cut);
        const isMade = mayBeMade === true && MADE.test(value);
        if ((cut > 0 || !afterColon) && value !== "" && !isMade && hides({ value })) {
          done += `${out.slice(at, start)}${quote}${inner.slice(0, cut)}…${quote}`;
          at = start + word.length;
        }
        from = start + word.length;
      }
    }
    out = done + out.slice(at);
  }
  return out;
}

const shapeAt = (whole: string, at: number, all: string): NonNullable<Found["shape"]> => ({
  whole,
  before: all.slice(Math.max(0, at - 3), at),
  after: all.slice(at + whole.length, at + whole.length + 2),
});

function maskShapes(text: string, hides: Decide, reach: number, named = NAMED): string {
  let out = maskOptions(maskSpaced(maskNamed(text, hides, named), hides), hides, reach);
  for (const shape of TOKENS)
    out = out.replace(shape, (whole: string, prefix: string, at: number, all: string) =>
      hides({ value: whole.slice(prefix.length), shape: shapeAt(whole, at, all) })
        ? `${prefix}…`
        : whole,
    );
  return out.replace(BEEPY_KEY, (key: string, at: number, all: string) =>
    hides({ value: key, shape: shapeAt(key, at, all) }) ? beepyKey(key) : key,
  );
}

/**
 * The text with secrets hidden: the key in use (whatever its shape), Beepy keys, private key blocks, values named like
 * secrets (`DB_PASSWORD=…`, `"token": "…"`, `--token …`), the password of `mysql -p…` and `curl -u name:…`, and well-known token
 * shapes. For output, which nobody approves: a value is hidden whole, whatever it holds.
 */
export function maskSecrets(text: string, apiKey: string | null): string {
  // The key in use first and whole, so no shape below can hide only a part of it.
  const out = apiKey === null || apiKey === "" ? text : text.split(apiKey).join(beepyKey(apiKey));
  return maskShapes(maskPem(out), () => true, REACH_IN_OUTPUT);
}

/** Nothing in it is acted on by a shell, and one can see it. */
const PLAIN = /^(?=.*[\p{L}\p{N}])[\p{L}\p{N}_.,:/@%+=~-]+$/u;
/** Only the name of a variable, which is no secret: `$TOKEN`, `${TOKEN}`, `%TOKEN%`, `$env:TOKEN`. */
const VARIABLE = /^(["']?)(?:\$(?:env:)?[A-Za-z_]\w*|\$\{[A-Za-z_]\w*\}|%[A-Za-z_]\w*%)\1$/;
/** A name that says its value is no secret but where one is, or what gives it: that value may run, so it stays. */
const POINTER =
  /(?:file|path|dir|helper|command|cmd|program|url|uri|host|server|name)(?:[\\`]{0,16}["']){0,6}\s*[:=]\s*$|\balias\.[\w-]*=$/i;
/** `API_KEY_SERVER` says which key it is, and not where one is. */
const pointsElsewhere = (named: string): boolean =>
  POINTER.test(named) && !saysWhichSecret(bareName(named));
/** A file or an address: it may be what runs. */
const PLACE = /^(?:[./~]|[A-Za-z]:[\\/])|:\/\//;
/** What stands in front of a part of a path, which may be what runs; not that of an address (`https://token@host`). */
const IN_A_PATH = /(?<!:\/)\/$|\\$/;
/** The value goes on behind what was found of it. Another `name=` after a comma is no part of it. */
const GOES_ON = /^(?:[\\`]{0,16}["'])?[\p{L}\p{N}_]|^,(?![\w.-]+[=:])[\p{L}\p{N}_]/u;
/** `$NAME\\"tail`: more than the variable. */
const ESCAPED_TAIL = /^[\\`]{1,16}["'][\p{L}\p{N}_]/u;
/** A token shape goes on where no token does: `ghp_….sh` is the name of a file. */
const SHAPE_GOES_ON = /^(?:\.?[\p{L}\p{N}_]|[/\\])/u;
/** `NAME= word`: for a shell an empty value, and `word` is the program it starts. */
const EMPTY_VALUE = /[^\s:=]=[ \t]+$/;

/** A secret stands in the command that cannot be hidden without hiding what a shell acts on. */
class NotPlain extends Error {}

/** `"token_type": ` without what separates it from its value. */
const bareName = (named: string): string => /^[\w.-]*/.exec(named)?.[0] ?? "";
/** What switches something on or off is no secret: `PASSWORD_LOGIN=true`. */
const SWITCH = /^(?:true|false|yes|no|on|off|null|none)$/i;
/** Has the value nothing of a secret but a word somewhere in its name? */
function isOrdinary(named: string, value: string): boolean {
  const name = bareName(named);
  if (endsAsSecret(name) || looksLikeSecret(value)) return false;
  return !saysWhichSecret(name) || SWITCH.test(value);
}

/** Hides only a value that is plain; throws {@link NotPlain} when it is neither that nor surely no secret. */
const hidesOrThrows: Decide = ({ value, named, shape, isOpen }) => {
  if (isOpen === true) throw new NotPlain();
  if (VARIABLE.test(value)) {
    if (ESCAPED_TAIL.test(named?.after ?? "")) throw new NotPlain();
    return false;
  }
  // What an earlier shape has hidden already is no longer there to judge.
  const isPlain = PLAIN.test(value.replaceAll("…", "x"));
  if (!isPlain || IN_A_PATH.test(shape?.before ?? "") || SHAPE_GOES_ON.test(shape?.after ?? ""))
    throw new NotPlain();
  if (named === undefined) return true;
  if (pointsElsewhere(named.name)) return false;
  if (
    GOES_ON.test(named.after) ||
    value.startsWith("=") ||
    PLACE.test(value) ||
    EMPTY_VALUE.test(named.name)
  )
    throw new NotPlain();
  return true;
};

/** What a folder or a variable may end with, or go on behind: `$PWD/app`, `${HOST_PWD:-$PWD}`, but not `$ecret!9`. */
const PATH_GOES_ON = String.raw`(?:["']?$|[/}]|\\[\w.])`;
/** `/srv/my app`, `.`, `../app`, `~ann/app`, `C:\app`, `\\nas\app`. */
const FOLDER = new RegExp(
  String.raw`^["']?(?:/|[.~][\w.-]*${PATH_GOES_ON}|[A-Za-z]:[\\/]|\\{2,16}[\w.-]+\\)`,
);
/** `${PWD}`, `${PWD%/*}`; a value may be cut at a space in it. */
const IN_BRACES = String.raw`\\{0,16}\$\{[#!]?\w+(?:[^\w}][^}]*)?(?:\}|$)`;
/**
 * `$(pwd)`, `` `pwd` ``, `$PWD/app`, `${PWD%/*}`, `$1`, `%CD%\app`. Only a name in capitals or in `{…}` may go on with
 * another sign (`$PWD:ro`, `$PWD-old`) or stand behind a `\`, as inside of quotes for another shell: `"\$ecret"` and
 * `'$ecret-9'` are passwords. No two forms in a group begin alike, so a long value costs linear time.
 */
const MADE_BY_SHELL = new RegExp(
  [
    String.raw`^["']?\\{0,16}(?:\$\(|${"`"})`,
    String.raw`^["']?(?:\$(?:env:)?[A-Za-z_]\w*|\\{1,16}\$[A-Z_][A-Z0-9_]*|\$[\d@*]|%[A-Za-z_]\w*%|${IN_BRACES})+${PATH_GOES_ON}`,
    String.raw`^["']?(?:\\{0,16}\$[A-Z_][A-Z0-9_]*|${IN_BRACES})+[).:-]`,
  ].join("|"),
);
/** The short words for a password stand for a folder too: `HOST_PWD=/srv/app`, `HOST_PWD=$(pwd)`. */
const isFolder = (value: string): boolean => FOLDER.test(value) || MADE_BY_SHELL.test(value);

/** As {@link hidesOrThrows}, but a folder behind a short word is shown, and is no reason to refuse. */
const hidesPlain: Decide = (found) => {
  const { value, named } = found;
  if (named === undefined || !isByShortWord(bareName(named.name))) return hidesOrThrows(found);
  // `${HOST_PWD:-/srv/app}`: what stands in for a variable without a value, which may be nothing.
  const isDefault = named.name.endsWith(":") && /^[-=+?]/.test(value);
  const given = isDefault ? value.slice(1) : value;
  if (isFolder(given) || (isDefault && given.startsWith("}"))) return false;
  return hidesOrThrows(found);
};

/** A command as it is shown to the person who approves it. */
export interface MaskedCommand {
  readonly text: string;
  /** How many secrets are hidden in it, each as `…`. */
  readonly hidden: number;
}

/** A hidden value as it was, which never leaves this computer. */
export interface Hidden {
  readonly text: string;
  /** Only its shape says that it is a secret, no name in front of it. */
  readonly isShape: boolean;
}

/**
 * Masks with {@link hidesPlain}, and leaves what stands behind a name that does not end as a secret's does. When such a
 * value is hidden elsewhere (`password=x&password_confirmation=x`), it masks once more and hides it there too.
 */
function maskPlain<T>(mask: (hides: Decide, add: (one: Hidden) => void) => T, found: Hidden[]): T {
  const once = (known: ReadonlySet<string>) => {
    const hidden: Hidden[] = [];
    const left = new Set<string>();
    const add = (one: Hidden) => {
      hidden.push(one);
    };
    const hides: Decide = (one) => {
      const { value, named, shape } = one;
      if (named !== undefined && isOrdinary(named.name, value) && !known.has(value)) {
        left.add(value);
        return false;
      }
      if (!hidesPlain(one)) return false;
      add({ text: shape?.whole ?? value, isShape: shape !== undefined });
      return true;
    };
    return { masked: mask(hides, add), hidden, left };
  };
  let result = once(new Set());
  const again = result.hidden.map(({ text }) => text).filter((text) => result.left.has(text));
  if (again.length > 0) result = once(new Set(again));
  found.push(...result.hidden);
  return result.masked;
}

/**
 * The command with its secrets hidden, for the person who approves it. That person must see all that a shell acts on, so
 * only plain values are hidden: letters, digits and a few signs. Null when it holds a secret, or what looks like one,
 * that is not plain: then it can be neither hidden nor sent. What it hides is added to `found`.
 */
export const maskCommand = (command: string, found: Hidden[] = []): MaskedCommand | null =>
  maskPlain((hides) => maskLine(command, hides), found);

function maskLine(command: string, hides: Decide): MaskedCommand | null {
  if (PEM_BEGIN.test(command) || PEM_END.test(command)) return null;
  const hide = (text: string) => maskShapes(text, hides, REACH, NAMED_IN_COMMAND);
  try {
    if (command.includes("…")) {
      // Its own `…` would read as a hidden secret beside a real one, and could be a part of one.
      const other = command.replaceAll("…", "x");
      return hide(other) === other ? { text: command, hidden: 0 } : null;
    }
    const text = hide(command);
    return { text, hidden: text.split("…").length - 1 };
  } catch (error) {
    if (error instanceof NotPlain) return null;
    throw error;
  }
}

/** `NAME=value`, `--name=value` as one word, where the name says it holds a secret. */
const NAMED_WORD = new RegExp(
  String.raw`^([\w.-]{0,96}?(?:(?:password|passwd|passphrase|secret|token|(?:api|access|private)[_-]?key|credentials?)[\w.-]{0,48}|${SHORT_WORD_IN_NAME})=)([\s\S]+)$`,
  "i",
);
/** `password=x,tag=v2`: a list of its own, whose other parts are no secret. An option or a variable holds one value. */
const LISTS_MORE = /^(?!-|[A-Z0-9_]+=)[^=]*=.*,[\w.-]+=/s;

/** `-uname:password` or `--user=name:password` as one word. */
const CURL_USER_WORD = /^((?:-[A-Za-z]{0,10}?u|--(?:proxy-)?user=)[^:]*:)([\s\S]+)$/;

/** A word cut into what is shown and the secret behind it; null when no secret is known to stand there. */
type Cut = { readonly lead: string; readonly value: string } | null;

const MYSQL = /^(?:mysql[a-z]*|mariadb(?:-[a-z]+)?)(?:\.exe)?$/i;
const CURL = /^curl(?:\.exe)?$/i;

/** What stands in front of a word. */
interface Before {
  readonly previous: string;
  /** One of the words calls this program, itself or through another (`sudo mysql`). */
  readonly mysql: boolean;
  readonly curl: boolean;
  /** `gh secret set` stands in front. */
  readonly ghSecret: boolean;
}

const isGh = (word = ""): boolean => /^(?:.*[/\\])?gh(?:\.exe)?$/s.test(word);

/** Finds the secret that a word is, or ends with. */
function secretIn(word: string, { previous, mysql, curl, ghSecret }: Before): Cut {
  if (IS_SECRET_OPTION.test(previous) && !word.startsWith("-") && !isNoSecret(previous, word))
    return { lead: "", value: word };
  if (/^(?:bearer|basic)$/i.test(previous) && /^[\w.~+/=-]{8,}$/.test(word))
    return { lead: "", value: word };
  if (ghSecret) {
    if (/^(?:-b|--body)$/.test(previous)) return { lead: "", value: word };
    const joined = /^(-b=|--body=)([\s\S]+)$/.exec(word);
    if (joined !== null) return { lead: joined[1] ?? "", value: joined[2] ?? "" };
  }
  if (mysql && /^-p[\s\S]/.test(word)) return { lead: "-p", value: word.slice(2) };
  if (curl) {
    const isNext = /^(?:-[A-Za-z]{0,10}?u|--(?:proxy-)?user)$/.test(previous);
    const user = (isNext ? /^([^:]*:)([\s\S]+)$/ : CURL_USER_WORD).exec(word);
    if (user !== null) return { lead: user[1] ?? "", value: user[2] ?? "" };
  }
  const named = NAMED_WORD.exec(word);
  const [, lead = "", value = ""] = named ?? [];
  if (named === null || pointsElsewhere(lead) || LISTS_MORE.test(word)) return null;
  if (isByShortWord(bareName(lead)) && isFolder(value)) return null;
  return isOrdinary(lead, value) ? null : { lead, value };
}

/**
 * As {@link maskCommand}, for a command given as its words. Where a word ends is known here, so a secret with a quote, a
 * space or a `;` in it is seen whole, and refused.
 */
export const maskWords = (
  words: readonly string[],
  found: Hidden[] = [],
): readonly MaskedCommand[] | null => maskPlain((hides, add) => maskEach(words, hides, add), found);

function maskEach(
  words: readonly string[],
  hides: Decide,
  add: (one: Hidden) => void,
): readonly MaskedCommand[] | null {
  const masked: MaskedCommand[] = [];
  let before: Before = { previous: "", mysql: false, curl: false, ghSecret: false };
  for (const [at, word] of words.entries()) {
    const cut = secretIn(word, before);
    const name = word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1);
    before = {
      previous: word,
      mysql: before.mysql || MYSQL.test(name),
      curl: before.curl || CURL.test(name),
      ghSecret:
        before.ghSecret || (word === "set" && words[at - 1] === "secret" && isGh(words[at - 2])),
    };
    if (cut === null || cut.value === "" || VARIABLE.test(cut.value)) {
      const shown = maskLine(word, hides);
      if (shown === null) return null;
      masked.push(shown);
      continue;
    }
    if (!PLAIN.test(cut.value) || PLACE.test(cut.value) || cut.lead.includes("…")) return null;
    add({ text: cut.value, isShape: false });
    masked.push({ text: `${cut.lead}${hiddenValue(cut.value)}`, hidden: 1 });
  }
  return masked;
}

/**
 * Does every `mark` in this text stand where a secret goes: behind a name that says so, in a header, in the address of a
 * server? A mark that would be shown there is used as something else.
 */
export function standsAsSecret(text: string, mark: string): boolean {
  const hides: Decide = ({ value, named }) =>
    value.includes(mark) &&
    (named === undefined || !(POINTER.test(named.name) || EMPTY_VALUE.test(named.name)));
  return !maskShapes(text, hides, REACH).includes(mark);
}
