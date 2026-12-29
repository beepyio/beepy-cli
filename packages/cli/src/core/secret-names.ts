// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd

const ENDS_AS_SECRET =
  /(?:password|passwd|passphrase|secret|token|credentials?|key|access[_-]?key[_-]?id|_pass|_pwd)(?:[_-]?\d{1,3})?$/i;
/** `existingSecret` holds the name of one. */
const NAMES_ONE = /existing/i;
/** Letters and digits without a break, as they are made by a machine and not by a person. */
const RUN = /[A-Za-z0-9]{16,}/g;

/**
 * Does the name end as that of a secret does: `DB_PASSWORD`, `apiKey`? `SECRETS_ENV` and `token_type` say something
 * else, so what stands behind them is shown.
 */
export const endsAsSecret = (name: string): boolean =>
  ENDS_AS_SECRET.test(name) && !NAMES_ONE.test(name);

/** Does the value itself look like a secret, as that of `SECRET_KEY_BASE`? */
export const looksLikeSecret = (value: string): boolean =>
  [...value.matchAll(RUN)].some(([run]) => /\d/.test(run) && /[A-Za-z]/.test(run));
