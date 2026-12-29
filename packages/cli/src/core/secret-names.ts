// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd

/** Which of several it is, by its environment or its age: `_PROD`, `_OLD`, `_V2`, `_2`. */
export const WHICH = String.raw`(?:[_.-]?(?:prod|production|preprod|live|test|testing|stage|staging|stg|dev|devel|development|local|sandbox|preview|beta|demo|qa|uat|ci|old|new|prev|previous|current|next|latest|primary|secondary|v?\d{1,8})){0,3}`;
const WHICH_AT_END = new RegExp(`${WHICH}$`, "i");
/** `API_KEY` for `API_KEY_PROD_OLD`: it is as much a secret as without what stands behind it. */
export const withoutWhich = (name: string): string => name.replace(WHICH_AT_END, "");

/** The short words for a password, behind another one: `DB_PASS`, `--db-pass`, but not `--pwd`. */
export const SHORT = String.raw`(?:_|(?<=[A-Za-z0-9])[.-])(?:pass|pwd)`;
const ENDS_AS_SECRET = new RegExp(
  `(?:password|passwd|passphrase|secret|token|credentials?|key|access[_-]?key[_-]?id|${SHORT})$`,
  "i",
);
const SHORT_WORD = new RegExp(`${SHORT}$`, "i");
/** `existingSecret` holds the name of one. */
const NAMES_ONE = /existing/i;
const LONG_WORD = String.raw`(?:password|passwd|passphrase|secret|token|credential|(?:api|access|private)[_-]?key)`;
const HOLDS_LONG_WORD = new RegExp(LONG_WORD, "i");
const HOLDS_SHORT_WORD = new RegExp(`${SHORT}(?=[_.-])`, "i");
/**
 * The last word of a name whose value is no secret: it says where one is, of which kind, how long it holds, whose it is.
 * Every other word only says which secret it is (`DB_PASSWORD_ADMIN`, `API_KEY_STRIPE`), so its value is hidden.
 */
const SAYS_WHAT = new RegExp(
  String.raw`(?:^|[_.-]|${LONG_WORD}s?)(?:${[
    "env|environment|region|zone|namespace|project|account|group|target|user|username|email|domain|tenant|realm",
    "names?|ids?|arn|ref|labels?|tags?|titles?|descriptions?|comments?|hints?|placeholder|dummy|news",
    "ur[li]s?|https?|endpoints?|hosts?|hostname|(?<!(?:key|password|passwd)s?[_.-]?)server|port|address|cidrs?",
    "files?|filename|filepath|path|dir|directory|folder|location|mount",
    "store|storage|manager|provider|backend|driver|engine|source|plugin|helper|command|cmd|program|stdin",
    "types?|kind|format|encoding|algorithms?|algo?|hashers?|method|grant|flow|strategy|mode|version|prefix|suffix",
    "headers?|fields?|param|parameter|claims?|property|attribute|table|column|index|selector|template|pattern|regexp?",
    "ttl|expiry|expires?|expiration|age|lifetime|duration|timeout|interval|period|validity|leeway|date|time|timestamp",
    "days?|hours?|minutes?|seconds?|secs?|ms|until|since|after|before",
    "length|len|size|min|max|minimum|maximum|limits?|count|budget|quota|usage|total|threshold|bits|bytes|decimals",
    "strength|score|cost|rounds|iterations|entropy|complexity|history|requirements?|symbol",
    "policy|policies|rules?|scopes?|roles?|permissions?|audience|aud|issuer|iss",
    "enabled?|disabled?|required|optional|allowed|active|status|state|check|validation|authentication",
    "action|rotation|rotate|renewal|revocation",
  ].join(
    "|",
  )})$|(?:expires?|valid|issued|created|updated|changed|rotated|revoked|used)[_.-]?(?:in|at|on)$`,
  "i",
);
/** `git -c alias.…=` holds a command. */
const RUNS = /(?:^|\.)alias\./i;
/** `max_tokens` counts them. */
const COUNTS =
  /(?:max|min|num|total|input|output|prompt|completion|context|new)[_.-]?tokens(?![a-z])/i;
/** `tokenizer`, `passwordless`: another word. */
const OTHER_WORD = /(?:token(?:i[sz]|ed)|password(?:less|ed)|secretar)/i;
/** Letters and digits without a break, as they are made by a machine and not by a person. */
const RUN = /[A-Za-z0-9]{16,}/g;
/** A UUID, as the `secret_id` of a Vault AppRole is one; not in an address, a folder or a scope (`<UUID>/.default`). */
const UUID = /^["']?[\w.-]{0,32}[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}(?![/\\])/i;
/** One word with the signs of Base64, which may break a run. */
const ONE_WORD = /^["']?([A-Za-z0-9][\w+/=-]{19,})["']?$/;
/** Where a small letter, a capital and a digit take turns. */
const TURN = /[a-z](?=[A-Z0-9])|[A-Z](?=[a-z0-9])|\d(?=[A-Za-z])/g;
/** In what is random they do so at every second character, in `prod-db-2024-us-east-1` hardly ever. */
const TURNS_IN_RANDOM = 0.4;

/**
 * Does the name end as that of a secret does: `DB_PASSWORD`, `apiKey`, `API_KEY_PROD`? `SECRETS_ENV` and `token_type`
 * say something else, so what stands behind them is shown.
 */
export const endsAsSecret = (name: string): boolean =>
  ENDS_AS_SECRET.test(withoutWhich(name)) && !NAMES_ONE.test(name);

/** Does the name hold a word for a secret and say with its last one that the value is something else? */
function saysWhat(name: string): boolean {
  const spelled = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
  return (
    NAMES_ONE.test(name) ||
    RUNS.test(name) ||
    OTHER_WORD.test(name) ||
    COUNTS.test(spelled) ||
    [spelled, withoutWhich(spelled)].some((one) => SAYS_WHAT.test(one))
  );
}

/**
 * Does the name say that it holds a secret, with a word behind it that says which one: `DB_PASSWORD_ADMIN`,
 * `apiKeyStripe`, `API_KEYS`? It may be something else after all, so the person is told when its value is hidden.
 */
export const saysWhichSecret = (name: string): boolean =>
  !endsAsSecret(name) &&
  (HOLDS_LONG_WORD.test(name) || HOLDS_SHORT_WORD.test(name)) &&
  !saysWhat(name);

/**
 * `DB_PASS`, `MYSQL_PWD`, `DB_PASS_ADMIN`: a password only by one of the short words, which also stand for a folder
 * (`HOST_PWD`).
 */
export const isByShortWord = (name: string): boolean =>
  SHORT_WORD.test(withoutWhich(name)) ||
  (HOLDS_SHORT_WORD.test(name) && !HOLDS_LONG_WORD.test(name));

function isRandomWord(value: string): boolean {
  const word = ONE_WORD.exec(value)?.[1];
  if (word === undefined || !/\d/.test(word)) return false;
  return (word.match(TURN)?.length ?? 0) >= word.length * TURNS_IN_RANDOM;
}

/** Does the value itself look like a secret, as that of `SECRET_KEY_BASE` or `VAULT_SECRET_ID`? */
export const looksLikeSecret = (value: string): boolean =>
  [...value.matchAll(RUN)].some(([run]) => /\d/.test(run) && /[A-Za-z]/.test(run)) ||
  UUID.test(value) ||
  isRandomWord(value);
