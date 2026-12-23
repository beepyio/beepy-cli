# @beepyio/sdk

TypeScript SDK for the [Beepy](https://beepy.io) public API: send posts, ask questions and report runs. Posts and asks
reach you and your team in the Beepy mobile app. Resource methods with idempotency keys, retries and
waiting for a response, on a client generated from the published OpenAPI document, so every path, request and response is typed.

- **Runs on the server:** Node.js 22.12+, Bun, Deno and edge runtimes (anything with `fetch`). Never use it in a browser: the API
  allows no cross-origin calls, and an API key in a web page is a leaked key.
- **ESM only;** `require("@beepyio/sdk")` also works on Node.js 22.12+.
- **0.x:** the exported type names follow the API contract and may change in a minor version; the changelog says when.

You need a Beepy account and an API key: make one in the [web dashboard](https://app.beepy.io). The command line tool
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

Leave out `channel_id` when the key reaches one channel only; otherwise pass the channel's ID (`beepy.channels.list()` lists
them).

Every create call sends an `Idempotency-Key`: a new `crypto.randomUUID()`, or your own with
`beepy.posts.create(post, { idempotencyKey })`. The same key on a second call returns the stored answer of the first, so
nothing is made twice; `replayed` says when that happened (only with your own key: the SDK's own second try is no earlier call).

## Ask and wait for the response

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

`approved(result)` (or `approved(ask)`) is true only when the ask was answered and the person chose **Approve** on the
`confirm` question. Pending, `open`, `expired`, `cancelled`, `aborted`, Deny and a text answer are all false, so a deploy never
runs on a wait that ended without a yes. For another question or option, pass `{ question: "ship", option: "go" }`. A test
key's answer (`answer.source` is `test`) and a stand-in's (`answer.answered_as` is `stand_in`) count; check those fields when
they must not.

`result.end` is `answered`, `expired` or `cancelled` (the ask's own end), `open` (your `timeoutMs` passed and the ask is still open in
Beepy) or `aborted` (your `signal` fired). The wait is paced by the server: Beepy holds each call while the ask is young, then
says when to call again. For an ask you already have, call `beepy.asks.waitForAnswer(askOrId, { timeoutMs, signal })`;
`onProgress(leftMs)` is called once a minute while it waits.

## Test keys

With a test key (`bpy_test_…`) every request is checked as with a live key, but nothing is delivered and nobody is asked. An ask
made with a test key is responded to by Beepy: by default with each question's recommended option. To test the other way, set
`test_outcome` on the ask, such as `{ status: "answered", answers: { confirm: { options: ["deny"] } } }` or
`{ status: "expired" }`.

## Errors and retries

A call that fails throws:

- `BeepyApiError`: the API answered with an error. `code` is the stable error code (`validation_failed`, `rate_limited` …),
  `status` the HTTP status, `problem` the whole problem response, `requestId` the ID to quote to support, `retryAfterS` the
  wait the API asked for.
- `BeepyNetworkError`: no answer at all (`reason` is `ECONNREFUSED`, `ENOTFOUND`, `timeout` …).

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
`5xx` (not `503 feature_paused`), `429 rate_limited` and `409 idempotency_in_progress`. `Retry-After` is honored; a wait over
10 seconds is not waited for and the error is thrown. A quota (`limit_exceeded`) and other `4xx` are thrown at once. Set
`maxTries: 1` to turn retries off, and `onRetry` to hear about each one.

## Reference

`createBeepy(options)`:

| Option      | Default                |                                                                                     |
| ----------- | ---------------------- | ----------------------------------------------------------------------------------- |
| `apiKey`    | —                      | `bpy_live_…` or `bpy_test_…`; sent as a Bearer token                                |
| `baseUrl`   | `https://api.beepy.io` | https only (http for 127.0.0.1, ::1 or localhost); anything else throws `TypeError` |
| `userAgent` | —                      | your product token, put in front of the SDK's                                       |
| `timeoutMs` | `15000`                | time limit of one call                                                              |
| `maxTries`  | `3`                    | tries of one call in all                                                            |
| `onRetry`   | —                      | `(error, waitS, nextTry) => void`                                                   |
| `fetch`     | global `fetch`         | your own (tests, proxies)                                                           |

Every request is sent with `redirect: "error"`: the API never redirects, so a redirect fails the call (`BeepyNetworkError`) instead of carrying the key to another address.

| Resource         | Methods                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `beepy.key`      | `get()`, `revoke()`                                                                                                                 |
| `beepy.posts`    | `create(post, { idempotencyKey? })`, `resolve(postId)` (safe to repeat, no key)                                                     |
| `beepy.channels` | `list(cursor?)`                                                                                                                     |
| `beepy.asks`     | `create(ask, { idempotencyKey? })`, `get(askId)`, `wait(askId)`, `waitForAnswer(askOrId, options?)`, `createAndWait(ask, options?)` |
| `beepy.runs`     | `start(run, { idempotencyKey? })`, `heartbeat(runId)`, `end(runId, end, { idempotencyKey? })`                                       |

Every method takes a `signal` in its options. Writes return `{ data, replayed }`; reads return the object. For any other
operation, `beepy.client` is the typed HTTP client underneath (`createBeepyClient` makes one on its own):
`beepy.client.GET("/v1/posts/{post_id}", { params: { path: { post_id } } })` returns `{ data, error, response }` and does not
throw for an HTTP error.

- [API reference](https://docs.beepy.io/api): every path, field and error code.
- Keep the API key in a secret store or an environment variable, never in code.

## Help and license

[Docs](https://docs.beepy.io) · [Beepy support](https://beepy.io/support) · [Issues](https://github.com/beepyio/beepy-cli/issues)
· [Security policy](https://github.com/beepyio/beepy-cli/security/policy) · [Privacy Policy](https://beepy.io/privacy) ·
[Terms of Service](https://beepy.io/terms)

MIT licensed. The Beepy name and logos are trademarks of Joystery Ltd and are not covered by the code license.
