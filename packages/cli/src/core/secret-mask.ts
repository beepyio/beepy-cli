// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { isApiKeyShape, keyHint } from "./key-mask.js";

/*
 * Masking of well-known secret shapes in command output that goes into a post (`beepy run --tail`). A best effort: it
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

function maskNamed(text: string): string {
  return text.replace(
    NAMED,
    (
      whole: string,
      name: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      bare: string | undefined,
    ) => {
      if (bare !== undefined) return `${name}${isApiKeyShape(bare) ? beepyKey(bare) : "…"}`;
      const quoted = doubleQuoted ?? singleQuoted ?? "";
      if (quoted === "" || quoted.includes("…")) return whole;
      const quote = doubleQuoted === undefined ? "'" : '"';
      return `${name}${quote}${isApiKeyShape(quoted) ? beepyKey(quoted) : "…"}${quote}`;
    },
  );
}

/**
 * The text with secrets hidden: the key in use (whatever its shape), Beepy keys, private key blocks, values named like
 * secrets (`DB_PASSWORD=…`, `"token": "…"`) and well-known token shapes.
 */
export function maskSecrets(text: string, apiKey: string | null): string {
  // The key in use first and whole, so no shape below can hide only a part of it.
  let out = apiKey === null || apiKey === "" ? text : text.split(apiKey).join(beepyKey(apiKey));
  out = maskNamed(maskPem(out));
  for (const shape of TOKENS) out = out.replace(shape, (_whole, prefix: string) => `${prefix}…`);
  return out.replace(BEEPY_KEY, beepyKey);
}
