// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd

/** Which of several it is, by its environment or its age: `_PROD`, `_OLD`, `_V2`, `_2`. */
export const WHICH = String.raw`(?:[_.-]?(?:prod|production|preprod|live|test|testing|stage|staging|stg|dev|devel|development|local|sandbox|preview|beta|demo|qa|uat|ci|old|new|prev|previous|current|next|latest|primary|secondary|v?\d{1,8})){0,3}`;
const WHICH_AT_END = new RegExp(`${WHICH}$`, "i");
/** `API_KEY` for `API_KEY_PROD_OLD`: it is as much a secret as without what stands behind it. */
export const withoutWhich = (name: string): string => name.replace(WHICH_AT_END, "");

const ENDS_AS_SECRET =
  /(?:password|passwd|passphrase|secret|token|credentials?|key|access[_-]?key[_-]?id|_pass|_pwd)$/i;
const SHORT_WORD = /_(?:pass|pwd)$/i;
/** `existingSecret` holds the name of one. */
const NAMES_ONE = /existing/i;
/** Letters and digits without a break, as they are made by a machine and not by a person. */
const RUN = /[A-Za-z0-9]{16,}/g;

/**
 * Does the name end as that of a secret does: `DB_PASSWORD`, `apiKey`, `API_KEY_PROD`? `SECRETS_ENV` and `token_type`
 * say something else, so what stands behind them is shown.
 */
export const endsAsSecret = (name: string): boolean =>
  ENDS_AS_SECRET.test(withoutWhich(name)) && !NAMES_ONE.test(name);

/** `DB_PASS`, `MYSQL_PWD`: a password by one of the short words, which also stand for a folder (`HOST_PWD`). */
export const endsInShortWord = (name: string): boolean => SHORT_WORD.test(withoutWhich(name));

/** Does the value itself look like a secret, as that of `SECRET_KEY_BASE`? */
export const looksLikeSecret = (value: string): boolean =>
  [...value.matchAll(RUN)].some(([run]) => /\d/.test(run) && /[A-Za-z]/.test(run));
