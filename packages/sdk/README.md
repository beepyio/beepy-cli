# @beepyio/sdk

TypeScript SDK for the [Beepy](https://beepy.io) public API: send posts, ask questions and report runs. Posts and asks
reach you and your team in the Beepy mobile app. Resource methods with idempotency keys, retries and
waiting for an answer, on a client generated from the published OpenAPI document, so every path, request and response is typed.
It also checks [webhook signatures](#check-a-webhook-signature) and comes with a fake Beepy to [test your code](#test-your-code).

- **Runs on the server:** Node.js 22.12+, Bun, Deno and edge runtimes (anything with `fetch`). Never use it in a browser: the API
  allows no cross-origin calls, and an API key in a web page is a leaked key.
- **ESM only;** `require("@beepyio/sdk")` also works on Node.js 22.12+.
- **0.x:** the exported type names follow the API contract and may change in a minor version; the changelog says when.

You need a Beepy account, the **Beepy mobile app** on your phone
([App Store](https://apps.apple.com/app/beepy/id6846029689) · [Google Play](https://play.google.com/store/apps/details?id=io.beepy.app))
and an API key: make one in the [web dashboard](https://app.beepy.io). The command line tool
[`@beepyio/cli`](https://www.npmjs.com/package/@beepyio/cli) is built on this SDK.

## Install

```sh
npm install @beepyio/sdk
```

## Send a post

```ts
import { createBeepy } from "@beepyio/sdk";

const beepy = createBeepy({ apiKey: process.env.BEEPY_API_KEY ?? "" });

const { data: post } = await beepy.posts.create({
  title: "Deploy finished",
  text: "api v2.4.1 is live",
});
console.log(post.id);
```

Leave out `channel_id` when the key reaches one channel only or has a default channel; otherwise pass the channel's ID
(`beepy.channels.list()` lists them).

Every create call sends an `Idempotency-Key`: a new `crypto.randomUUID()`, or your own with
`beepy.posts.create(post, { idempotencyKey })`. The same key on a second call returns the stored response of the first, so
nothing is made twice; `replayed` says when that happened. It is set only with your own key: the SDK's own second try does not
count as an earlier call.

A post's `body` is a text, or any JSON object or list; send text instead of a `Buffer` or other bytes. JavaScript cannot
hold whole numbers above 2^53 exactly, so send long numeric IDs as text (`{ order: "9007199254740993" }`), in `body` and in
an ask's `metadata`.

## Ask and wait for the answer

```ts
import { approved } from "@beepyio/sdk";

const result = await beepy.asks.createAndWait(
  {
    title: "Ship v2.4.1 to production?",
    kind: "deploy",
    expires_in: 600,
    questions: [
      {
        key: "confirm",
        options: [
          { key: "approve", label: "Approve", recommended: true },
          { key: "deny", label: "Deny", recommended: false },
        ],
        multi: false,
        allow_text: false,
      },
    ],
  },
  { timeoutMs: 10 * 60_000 },
);

if (approved(result)) {
  // deploy
}
```

Asks and runs need a paid plan (Pro or higher).

**Always check with `approved(result)`, never with `if (result)`:** the result is an object, so `if (result)` is true after
Deny too, and after a wait that ended without an answer.

`approved(result)` (or `approved(ask)`) is true only when the ask was answered and the person chose **Approve** on the
`confirm` question. Pending, `open`, `expired`, `cancelled`, `aborted`, Deny and a text answer are all false, so a deploy never
runs on a wait that ended without a yes. For another question or option, pass `{ question: "ship", option: "go" }`. A test
key's answer (`answer.source` is `test`) and a stand-in's (`answer.answered_as` is `stand_in`) count; check those fields when
they must not.

`result.end` is `answered`, `expired` or `cancelled` (the ask's own end), `open` (your `timeoutMs` passed and the ask is still open in
Beepy) or `aborted` (your `signal` fired). The wait is paced by the server: Beepy holds each call while the ask is young, then
says when to call again. For an ask you already have, call `beepy.asks.waitForAnswer(askOrId, { timeoutMs, signal })`;
`onProgress(leftMs)` is called once a minute while it waits. When `timeoutMs` has passed, the ask is read once more, for at
most 10 seconds.

The key needs the permission `asks:write` to ask and `own:read` to wait for the answer. When `createAndWait` throws, the ask
may have been sent and still be open in Beepy, and the error does not name it. To keep its ID, call `asks.create` and then
`asks.waitForAnswer`.

### Show exactly what a yes starts

With `details` the ask shows what will run, letter for letter, and where. `approvedFor` is true only for a yes to exactly that
(`options` as in the example above):

```ts
import { approvedFor } from "@beepyio/sdk";

const command = "./deploy.sh --env production";
const where = "api-prod · /srv/api";

const result = await beepy.asks.createAndWait({
  title: "Deploy to production?",
  kind: "deploy",
  expires_in: 600,
  questions: [{ key: "confirm", options, multi: false, allow_text: false }],
  details: {
    runs: command,
    runs_kind: "command",
    where,
    changes: "2 tables",
    permanent: false,
    tied: true,
    hidden_parts: 0,
  },
});

if (approvedFor(result, { runs: command, where })) {
  // start exactly this command, once
}
```

- **Compare with what you are about to start**, right before you start it, not with what the ask holds. When the command has
  changed since, ask again, with the ID of the old ask in `details.replaces`. The old ask then has `changed`, and
  `approvedFor` is false for it.
- **Every doubt is a no:** an ask without `details`, one more space, a `where` that only one side names.
- **`tied: true` is your promise** that you start only what `runs` and `where` show, once. Beepy cannot check it, and the SDK
  does not know whether a yes was used before.
- **Hide secrets yourself:** put `…` in the place of each and count them in `hidden_parts`, then compare with that same text.
  Never hide what a shell acts on. Beepy refuses the keys it recognizes, but no filter finds every secret.
- `text` cannot be sent with `details`: Beepy writes it, for apps that do not show the details yet.

When Beepy does not show exactly the `details` you sent, for example an API that does not know them yet, `create` and
`createAndWait` cancel the ask and throw a `BeepyDetailsError` (code `details_not_shown`). Its `ask` is the ask after the cancel; if
that is still `pending`, the cancel failed and the ask may be open in Beepy.

## Test keys

With a test key (`bpy_test_…`) every request is checked as with a live key, but nothing is delivered and nobody is asked.
Without `test_outcome` nobody answers the ask, and it expires. To get an answer, set `test_outcome` on the ask. It is an object:

- `{ status: "answered", after_s: 2 }`: Beepy answers each question with its recommended option, else with the first.
- `{ status: "answered", after_s: 2, answers: { confirm: { options: ["deny"] } } }`: Beepy gives the answers you name.
- `{ status: "expired", after_s: 2 }`: the ask ends without an answer.

`after_s` is how many seconds later that happens (0 to 60). With a live key, `test_outcome` is refused.

## Errors and retries

A call that fails throws:

- `BeepyApiError`: the API responded with an error. `code` is the stable error code (`validation_failed`, `rate_limited` …),
  `status` the HTTP status, `problem` the whole problem response, `requestId` the ID to quote to support, `retryAfterS` the
  wait the API asked for.
- `BeepyNetworkError`: no response from the API (`reason` is `ECONNREFUSED`, `ENOTFOUND`, `timeout` …; `redirect` when
  something in between redirects the call; `aborted` when your `signal` ended it).
- `TypeError`: a value no request can be made from, such as an empty ID. It is thrown before anything is sent.

A `2xx` that is not Beepy's response (a sign-in page, a response over 32 MB, a gateway's own JSON in place of the response of a
write) is a `BeepyApiError` with the code `http_<status>`. So is a new ask that comes back as another ask (another title,
question or option).

```ts
import { BeepyApiError } from "@beepyio/sdk";

try {
  await beepy.posts.create({ title: "Deploy finished" });
} catch (error) {
  if (error instanceof BeepyApiError && error.code === "validation_failed") {
    console.error(error.problem);
  } else {
    throw error;
  }
}
```

Calls are tried up to 3 times, with the same idempotency key on every try, when another try can help: a network error, a
`5xx` (not `503 feature_paused`), `429 rate_limited`, a `429` without a problem body and `409 idempotency_in_progress`. `Retry-After` is honored; a wait over
10 seconds is not waited for and the error is thrown. A quota (`limit_exceeded`) and other `4xx` are thrown at once. Set
`maxTries: 1` to turn retries off, and `onRetry` to hear about each one. `asks.wait` is one try; `waitForAnswer` goes on after a busy API.

## Check a webhook signature

Beepy signs every webhook event. Check the raw body before you parse it. An event can arrive more than once: skip an `event.id`
you have already handled.

```ts
import { Webhook } from "@beepyio/sdk";

const webhook = new Webhook(process.env.BEEPY_WEBHOOK_SECRET ?? "");
const event = await webhook.verify(rawBody, request.headers); // throws BeepyWebhookError
```

`rawBody` is the body as received, in bytes or text: `await request.text()` of a `Request`, or `req.body` in Express with
`express.raw({ type: "*/*" })`.

## Test your code

Test your code with no network, no API key and no real wait. Give it `fake.client` and say what the person answers.

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { approved, type Beepy } from "@beepyio/sdk";
import { createFakeBeepy } from "@beepyio/sdk/testing";

async function deploy(beepy: Beepy, version: string) {
  const options = [
    { key: "approve", label: "Approve", recommended: true },
    { key: "deny", label: "Deny", recommended: false },
  ];
  const result = await beepy.asks.createAndWait({
    title: `Ship ${version}?`,
    kind: "deploy",
    expires_in: 600,
    questions: [{ key: "confirm", options, multi: false, allow_text: false }],
  });
  return approved(result);
}

test("approved", async () => {
  const fake = createFakeBeepy();
  fake.approve();
  assert.equal(await deploy(fake.client, "v2.4.1"), true);
  assert.equal(fake.sentAsks[0]?.title, "Ship v2.4.1?");
});

test("denied", async () => {
  const fake = createFakeBeepy();
  fake.deny();
  assert.equal(await deploy(fake.client, "v2.4.1"), false);
  assert.equal(fake.sentAsks.length, 1);
});
```

An ask without an answer in the script fails the test. If your code catches that error, the last line of `denied` still reports it.
A line of the script that no ask took is not reported, so check `fake.sentAsks` too. There are also `answer({ question: "option" })`,
`expire()`, `noAnswer()`, `fail(status, code)` and `noNetwork()`. For the test of a webhook endpoint,
`await signedEvent(secret, type, data)` gives the `payload` and `headers` of a signed event.

To try the real API, use a [test key](#test-keys).

## Reference

`createBeepy(options)`:

| Option      | Default                |                                                                                         |
| ----------- | ---------------------- | --------------------------------------------------------------------------------------- |
| `apiKey`    | —                      | `bpy_live_…` or `bpy_test_…`; sent as a Bearer token                                    |
| `baseUrl`   | `https://api.beepy.io` | https only (http for 127.0.0.1, ::1 or localhost); anything else throws `TypeError`     |
| `userAgent` | —                      | your product token, put in front of the SDK's (`beepy-sdk-ts/<version> node/<version>`) |
| `timeoutMs` | `15000`                | time limit of one try of a call                                                         |
| `maxTries`  | `3`                    | tries of one call in all                                                                |
| `onRetry`   | —                      | `(error, waitS, nextTry) => void`                                                       |
| `fetch`     | global `fetch`         | your own (tests, proxies)                                                               |

Your own `fetch` is given a `Request`. What it gives back can be a `Response`, that of a library such as node-fetch, or an object
with `ok`, `status`, `headers` (at least `get`) and `text`. A response larger than 32 MB is refused, but not when its `text` or
`json` is your own, on an object or in a class: then the SDK reads only that, not `body`. (A class whose `Symbol.toStringTag` is
`Response` counts as that of a library.)

Every request is sent with `redirect: "error"`: the API never redirects, so a redirect fails the call at once (`BeepyNetworkError`, reason `redirect`) instead of carrying the key to another address.

With `NODE_USE_ENV_PROXY=1`, Node.js sends calls to `http://localhost` through your proxy too, key included. If you use a local
`baseUrl` there, add `localhost,127.0.0.1,[::1]` to `NO_PROXY`.

| Resource         | Methods                                                                                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `beepy.key`      | `get()`, `revoke()`                                                                                                                                                               |
| `beepy.posts`    | `create(post, { idempotencyKey? })`, `get(postId)`, `list(filters?)`, `resolve(postId)`, `retract(postId)`                                                                        |
| `beepy.channels` | `get(channelId)`, `list(cursor?)` (API channels), `list({ type?, limit?, cursor? })`                                                                                              |
| `beepy.asks`     | `create(ask, { idempotencyKey? })`, `get(askId)`, `list(filters?)`, `cancel(askId)`, `wait(askId)`, `waitForAnswer(askOrId, options?)`, `createAndWait(ask, options?)`            |
| `beepy.runs`     | `start(run, { idempotencyKey? })`, `get(run)`, `update(run, { step_index?, step_count?, step_label?, text?, progress? })`, `heartbeat(run)`, `end(run, end, { idempotencyKey? })` |
| `beepy.request`  | `request(method, path, { query?, json?, idempotencyKey? })`: any other operation                                                                                                  |
| `Webhook`        | `new Webhook(secret, { toleranceS? })`, `await webhook.verify(rawBody, headers)`: the event, or a `BeepyWebhookError`                                                             |

Every method of `beepy` takes a `signal` in its last options. `create`, `start` and `resolve` return `{ data, replayed }`, `runs.end` the run with
`replayed`; every other method returns the object itself, and `revoke`, `retract`, `update` and `heartbeat` return nothing.
`resolve`, `retract` and `cancel` are safe to repeat and take no key.

A list is one page: pass its `next_cursor` as `cursor` for the next, until it is null. In `beepy.runs`, `run` is the run's ID or
its `run_key`; a key that reaches several channels needs the ID.

`beepy.request` calls an operation that has no method here, with the same key, time limit and errors:

```ts
const { json } = await beepy.request("GET", `/v1/posts/${post.id}/delivery`, {
  query: { limit: 50 },
});
```

It returns `{ status, headers, json }` and does not check what `json` holds. A `GET` and a `DELETE` are tried again like every other
call, any other method only with an `idempotencyKey`. Put each part of the path through `encodeURIComponent` when it can hold more than
letters, digits and dashes.

`beepy.client` is the typed HTTP client underneath (`createBeepyClient` makes one on its own):
`beepy.client.GET("/v1/posts/{post_id}", { params: { path: { post_id } } })` returns `{ data, error, response }`. It does not try
again and does not throw for an HTTP error.

- [API reference](https://docs.beepy.io/api): every path, field and error code.
- Keep the API key in a secret store or an environment variable, never in code.

## Help and license

[Docs](https://docs.beepy.io) · [Beepy support](https://beepy.io/support) · [Issues](https://github.com/beepyio/beepy-cli/issues)
· [Security policy](https://github.com/beepyio/beepy-cli/security/policy) · [Privacy Policy](https://beepy.io/privacy) ·
[Terms of Service](https://beepy.io/terms)

MIT licensed. The Beepy name and logos are trademarks of Joystery Ltd and are not covered by the code license.
