// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { isApiKeyShape, keyHint } from "./key-mask.js";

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

/** `name=value` / `name: value` where the name says it holds a secret. Groups: name with separator, the value. */
const NAMED =
  /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]{0,48}(?:password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)[A-Za-z0-9_.-]{0,48}["']?[ \t]{0,4}[:=][ \t]{0,4})(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'&,;…]+)(?=[\s"'&,;]|$))/gi;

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
  /** The three characters in front of a token shape. */
  readonly before?: string;
}

/** Whether to hide what was found. */
type Decide = (found: Found) => boolean;

function maskNamed(text: string, hides: Decide): string {
  return text.replace(
    NAMED,
    (
      whole: string,
      name: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      bare: string | undefined,
      at: number,
    ) => {
      const value = doubleQuoted ?? singleQuoted ?? bare ?? "";
      if (bare === undefined && (value === "" || value.includes("…"))) return whole;
      if (
        !hides({
          value,
          named: { name, after: text.slice(at + whole.length, at + whole.length + 64) },
        })
      )
        return whole;
      const quote = bare !== undefined ? "" : doubleQuoted === undefined ? "'" : '"';
      return `${name}${quote}${hiddenValue(value)}${quote}`;
    },
  );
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
];

/** An option that takes a secret as the next word: `--password x`, `-token x`. One that switches something takes none. */
const SECRET_OPTION = String.raw`--?(?!-|(?:no|show|skip|print|list|enable|disable|require|allow|without)-)[\w.-]{0,48}?(?:password|passwd|passphrase|secret|token|(?:api|auth|access|private|secret)[_-]?key|credentials?)`;
/** Groups: the option with what separates it, the value in double or single quotes, bare, or in a quote that never ends. */
const SPACED = new RegExp(
  String.raw`(?<![\w./-])(${SECRET_OPTION}(?:[ \t]|\\\r?\n){1,64})(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"'|;&<>()#-][^\s"'|;&<>()]*)|(["'][^\n]*))`,
  "gi",
);
const IS_SECRET_OPTION = new RegExp(`^${SECRET_OPTION}$`, "i");
/** The option's value is a file (`--private-key ~/.ssh/deploy`), or names one (`--secret id=npmrc,src=.npmrc`). */
const VISIBLE_PLACE = /^(?:~|\.{1,2})\/|^[A-Za-z]:[\\/]/;
const isNoSecret = (option: string, value: string): boolean =>
  VISIBLE_PLACE.test(value) ||
  (value.startsWith("/") && /(?:private[_-]?key|credentials?)$/i.test(option)) ||
  (/-secret$/i.test(option) && /^(?:id|type|src|source|env|target)=/.test(value));

/** `--password x`: what follows an option that is named like a secret. */
function maskSpaced(text: string, hides: Decide): string {
  return text.replace(
    SPACED,
    (
      whole: string,
      lead: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      bare: string | undefined,
      open: string | undefined,
      at: number,
    ) => {
      const value = doubleQuoted ?? singleQuoted ?? bare ?? open ?? "";
      const option = lead.replace(/[\s\\]+$/, "");
      if (value === "" || value === "…" || isNoSecret(option, value)) return whole;
      const end = at + whole.length;
      const named = { name: `${option}=`, after: text.slice(end, end + 64) };
      if (!hides({ value, named })) return whole;
      const quote = doubleQuoted !== undefined ? '"' : singleQuoted !== undefined ? "'" : "";
      return `${lead}${quote}${hiddenValue(value)}${quote}`;
    },
  );
}

/** The word without the quotes around all of it, and that quote. */
function unquoted(word: string): { readonly inner: string; readonly quote: string } {
  const quote = word.charAt(0);
  const isWhole = /^(["'])(?:(?!\1).)*\1$/.test(word);
  return isWhole ? { inner: word.slice(1, -1), quote } : { inner: word, quote: "" };
}

function maskOptions(text: string, hides: Decide, reach: number): string {
  let out = text;
  for (const { program, option, afterColon } of OPTIONS) {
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
        if ((cut > 0 || !afterColon) && value !== "" && hides({ value })) {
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

function maskShapes(text: string, hides: Decide, reach: number): string {
  let out = maskOptions(maskSpaced(maskNamed(text, hides), hides), hides, reach);
  for (const shape of TOKENS)
    out = out.replace(shape, (whole: string, prefix: string, at: number, all: string) =>
      hides({ value: whole.slice(prefix.length), before: all.slice(Math.max(0, at - 3), at) })
        ? `${prefix}…`
        : whole,
    );
  return out.replace(BEEPY_KEY, (key) => (hides({ value: key }) ? beepyKey(key) : key));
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
  /(?:file|path|dir|helper|command|cmd|program|url|uri|host|server|name)["']?\s*[:=]\s*$/i;
/** A file or an address: it may be what runs. */
const PLACE = /^(?:[./~]|[A-Za-z]:[\\/])|:\/\//;
/** What stands in front of a part of a path, which may be what runs; not that of an address (`https://token@host`). */
const IN_A_PATH = /(?<!:\/)\/$|\\$/;
/** The value goes on behind what was found of it. Another `name=` after a comma is no part of it. */
const GOES_ON = /^["']?[\p{L}\p{N}_]|^,(?![\w.-]+[=:])[\p{L}\p{N}_]/u;
/** `NAME= word`: for a shell an empty value, and `word` is the program it starts. */
const EMPTY_VALUE = /[^\s:=]=[ \t]+$/;

/** A secret stands in the command that cannot be hidden without hiding what a shell acts on. */
class NotPlain extends Error {}

/** Hides only a value that is plain; throws {@link NotPlain} when it is neither that nor surely no secret. */
const hidesPlain: Decide = ({ value, named, before }) => {
  if (VARIABLE.test(value)) return false;
  // What an earlier shape has hidden already is no longer there to judge.
  const isPlain = PLAIN.test(value.replaceAll("…", "x"));
  if (!isPlain || IN_A_PATH.test(before ?? "")) throw new NotPlain();
  if (named === undefined) return true;
  if (POINTER.test(named.name)) return false;
  if (
    GOES_ON.test(named.after) ||
    value.startsWith("=") ||
    PLACE.test(value) ||
    EMPTY_VALUE.test(named.name)
  )
    throw new NotPlain();
  return true;
};

/** A command as it is shown to the person who approves it. */
export interface MaskedCommand {
  readonly text: string;
  /** How many secrets are hidden in it, each as `…`. */
  readonly hidden: number;
}

/**
 * The command with its secrets hidden, for the person who approves it. That person must see all that a shell acts on, so
 * only plain values are hidden: letters, digits and a few signs. Null when it holds a secret, or what looks like one,
 * that is not plain: then it can be neither hidden nor sent.
 */
export function maskCommand(command: string): MaskedCommand | null {
  if (PEM_BEGIN.test(command) || PEM_END.test(command)) return null;
  const hide = (text: string) => maskShapes(text, hidesPlain, REACH);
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
const NAMED_WORD =
  /^([\w.-]{0,96}?(?:password|passwd|passphrase|secret|token|(?:api|access|private)[_-]?key|credentials?)[\w.-]{0,48}=)([\s\S]+)$/i;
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
}

/** Finds the secret that a word is, or ends with. */
function secretIn(word: string, { previous, mysql, curl }: Before): Cut {
  if (IS_SECRET_OPTION.test(previous) && !word.startsWith("-") && !isNoSecret(previous, word))
    return { lead: "", value: word };
  if (/^(?:bearer|basic)$/i.test(previous) && /^[\w.~+/=-]{8,}$/.test(word))
    return { lead: "", value: word };
  if (mysql && /^-p[\s\S]/.test(word)) return { lead: "-p", value: word.slice(2) };
  if (curl) {
    const isNext = /^(?:-[A-Za-z]{0,10}?u|--(?:proxy-)?user)$/.test(previous);
    const user = (isNext ? /^([^:]*:)([\s\S]+)$/ : CURL_USER_WORD).exec(word);
    if (user !== null) return { lead: user[1] ?? "", value: user[2] ?? "" };
  }
  const named = NAMED_WORD.exec(word);
  if (named === null || POINTER.test(named[1] ?? "") || LISTS_MORE.test(word)) return null;
  return { lead: named[1] ?? "", value: named[2] ?? "" };
}
/**
 * As {@link maskCommand}, for a command given as its words. Where a word ends is known here, so a secret with a quote, a
 * space or a `;` in it is seen whole, and refused.
 */
export function maskWords(words: readonly string[]): readonly MaskedCommand[] | null {
  const masked: MaskedCommand[] = [];
  let before: Before = { previous: "", mysql: false, curl: false };
  for (const word of words) {
    const cut = secretIn(word, before);
    const name = word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1);
    before = {
      previous: word,
      mysql: before.mysql || MYSQL.test(name),
      curl: before.curl || CURL.test(name),
    };
    if (cut === null || cut.value === "" || VARIABLE.test(cut.value)) {
      const shown = maskCommand(word);
      if (shown === null) return null;
      masked.push(shown);
      continue;
    }
    if (!PLAIN.test(cut.value) || PLACE.test(cut.value) || cut.lead.includes("…")) return null;
    masked.push({ text: `${cut.lead}${hiddenValue(cut.value)}`, hidden: 1 });
  }
  return masked;
}
