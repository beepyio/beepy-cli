// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type {
  Ask,
  AskAnswer,
  AskChange,
  AskDetails,
  AskEscalation,
  AskOption,
  AskPage,
  AskQuestion,
  BodySummary,
  Channel,
  ChannelPage,
  KeyInfo,
  Pause,
  PersonName,
  Post,
  PostPage,
  PostWriteResult,
  Problem,
  Run,
  Sender,
  UsageLine,
} from "./generated/public-v1.js";

/**
 * The JSON type of each field the API returns. A field that is missing or null passes, and so does one that is not
 * listed: the API may leave out and add. A value of a list of words is only checked for being text, as new words may
 * come. A field with another type means that the answer is not the API's.
 */
export type Check = (value: unknown) => boolean;

/** A check that tells the type. It says nothing of missing fields: the API's own types promise more than it checks. */
export type Guard<T> = (value: unknown) => value is T;

type JsonObject = Readonly<Record<string, unknown>>;

export const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text: Check = (value) => typeof value === "string";
const whole: Check = (value) => Number.isInteger(value);
const flag: Check = (value) => typeof value === "boolean";
/** Every entry counts, null too: an entry is never dropped, so `["approve", null]` is no list of texts. */
const list =
  (entry: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every((x) => entry(x));
const mapOf =
  (entry: Check): Check =>
  (value) =>
    isObject(value) && Object.values(value).every((x) => entry(x));

/** The checks of an object's fields. The type keeps them complete: a field new in the contract does not compile here. */
type Fields<T> = Readonly<Record<keyof Required<T>, Check>>;

const passes = (check: Check, value: unknown) =>
  value === undefined || value === null || check(value);

const shape =
  <T>(fields: Fields<T>): Guard<T> =>
  (value): value is T =>
    isObject(value) &&
    Object.entries<Check>(fields).every(([name, check]) => passes(check, value[name]));

type Item<T> = NonNullable<T> extends readonly (infer U)[] ? U : never;

const sender = shape<Sender>({ type: text, id: text, name: text });
const ignoredTag = shape<Item<PostWriteResult["ignored_tags"]>>({ tag: text, reason: text });

const postFields: Fields<Post> = {
  id: text,
  channel_id: text,
  connection_id: text,
  is_test: flag,
  dry_run: flag,
  sender,
  title: text,
  text,
  priority: text,
  url: text,
  links: list(
    shape<Item<Post["links"]>>({ url: text, host: text, label: text, kind: text, file_name: text }),
  ),
  event: text,
  tags: list(text),
  tone: text,
  collapse_key: text,
  revision: whole,
  body_summary: shape<BodySummary>({
    type: text,
    keys: whole,
    lines: whole,
    rows: whole,
    bytes: whole,
    invalid: flag,
    language: text,
  }),
  status: text,
  resolved_at: text,
  resolved_by: sender,
  ask_id: text,
  run_id: text,
  expires_at: text,
  created_at: text,
  updated_at: text,
};
export const isPost = shape<Post>(postFields);
export const isPostWriteResult = shape<PostWriteResult>({
  ...postFields,
  outcome: text,
  priority_applied: text,
  ignored_tags: list(ignoredTag),
});

export const isAsk = shape<Ask>({
  id: text,
  post_id: text,
  channel_id: text,
  connection_id: text,
  dry_run: flag,
  kind: text,
  title: text,
  text,
  details: shape<AskDetails>({
    runs: text,
    runs_kind: text,
    about: text,
    where: text,
    changes: text,
    checks: text,
    permanent: flag,
    tied: flag,
    hidden_parts: whole,
    replaces: text,
  }),
  changed: shape<AskChange>({ at: text, now: text, ask_id: text }),
  questions: list(
    shape<AskQuestion>({
      key: text,
      text,
      options: list(
        shape<AskOption>({ key: text, label: text, description: text, recommended: flag }),
      ),
      multi: flag,
      allow_text: flag,
    }),
  ),
  ref: text,
  metadata: isObject,
  tags: list(text),
  tone: text,
  ignored_tags: list(ignoredTag),
  callback_endpoint_id: text,
  status: text,
  expires_at: text,
  answer: shape<AskAnswer>({
    answers: mapOf(shape<AskAnswer["answers"][string]>({ options: list(text), text })),
    answered_by: shape<PersonName>({ user_id: text, first_name: text, last_name: text }),
    answered_at: text,
    answered_as: text,
    source: text,
  }),
  cancelled_at: text,
  cancelled_by: text,
  escalation: shape<AskEscalation>({
    step: text,
    escalated_at: text,
    stand_in_notified_at: text,
    stand_in_skipped_reason: text,
  }),
  created_at: text,
  retry_after_s: whole,
});

export const isRun = shape<Run>({
  id: text,
  post_id: text,
  channel_id: text,
  run_key: text,
  dry_run: flag,
  title: text,
  status: text,
  seq: whole,
  step_index: whole,
  step_count: whole,
  step_label: text,
  progress: whole,
  result_text: text,
  started_at: text,
  last_update_at: text,
  ended_at: text,
});

export const isChannel = shape<Channel>({
  id: text,
  code: text,
  type: text,
  recipients: text,
  name: text,
  description: text,
  paused: shape<Pause>({ at: text, reason: text, until: text }),
  created_at: text,
});

export const isPostPage = shape<PostPage>({ data: list(isPost), next_cursor: text });
export const isAskPage = shape<AskPage>({ data: list(isAsk), next_cursor: text });
export const isChannelPage = shape<ChannelPage>({ data: list(isChannel), next_cursor: text });

export const isKeyInfo = shape<KeyInfo>({
  id: text,
  kind: text,
  mode: text,
  name: text,
  prefix: text,
  last4: text,
  scopes: list(text),
  workspace: shape<NonNullable<KeyInfo["workspace"]>>({ id: text, name: text, plan_key: text }),
  app: shape<NonNullable<KeyInfo["app"]>>({ id: text, name: text, status: text, mode: text }),
  channel_access: text,
  channels: list(shape<Item<KeyInfo["channels"]>>({ id: text, name: text })),
  default_channel: shape<NonNullable<KeyInfo["default_channel"]>>({ id: text, name: text }),
  reached_channels: list(
    shape<Item<KeyInfo["reached_channels"]>>({
      id: text,
      name: text,
      recipients: text,
      default: flag,
    }),
  ),
  reached_count: whole,
  maker: shape<NonNullable<KeyInfo["maker"]>>({ id: text, name: text, email: text }),
  origin: text,
  expires_at: text,
  rate_limit_per_minute: whole,
  usage: list(shape<UsageLine>({ limit_key: text, limit: whole, used: whole, resets_at: text })),
});

const problemFields: Fields<Problem> = {
  type: text,
  title: text,
  status: whole,
  detail: text,
  code: text,
  request_id: text,
  errors: list(shape<Item<Problem["errors"]>>({ field: text, code: text, message: text })),
  limit_key: text,
  limit: whole,
  used: whole,
  resets_at: text,
  retry_after_s: whole,
  surface: text,
  scope: text,
  ask: isAsk,
  platform: text,
  min_version: text,
  latest_version: text,
  store_url: text,
};

/**
 * The problem in the body of an error; null when it is none (it needs a `code` and a `title`). A field with another type
 * is left out: the code still says what happened.
 */
export function problemOf(body: unknown): Problem | null {
  if (!isObject(body)) return null;
  if (typeof body.code !== "string" || body.code === "" || typeof body.title !== "string") {
    return null;
  }
  const wrong = Object.entries<Check>(problemFields)
    .filter(([name, check]) => !passes(check, body[name]))
    .map(([name]) => name);
  if (wrong.length === 0) return body as unknown as Problem;
  return Object.fromEntries(
    Object.entries(body).filter(([name]) => !wrong.includes(name)),
  ) as unknown as Problem;
}
