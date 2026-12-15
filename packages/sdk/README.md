# @beepyio/sdk

Typed TypeScript client for the [Beepy](https://beepy.io) public API: send posts, ask questions and report runs. Posts and asks
reach you and your team in the Beepy mobile app. It is generated from the published OpenAPI document, so every path, request and
response is typed.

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
import { createBeepyClient } from "@beepyio/sdk";

const beepy = createBeepyClient({ apiKey: process.env.BEEPY_API_KEY ?? "" });

const { data, error } = await beepy.POST("/v1/posts", {
  body: { title: "Deploy finished", text: "api v2.4.1 is live" },
  params: { header: { "Idempotency-Key": crypto.randomUUID() } },
});
if (error) throw new Error(`${error.title} (${error.code})`);
console.log(data.id);
```

Leave out `channel_id` when the key reaches one channel only; otherwise pass the channel's ID (`GET /v1/channels` lists them).

## Ask and wait for the answer

```ts
const { data: ask, error } = await beepy.POST("/v1/asks", {
  body: {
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
  params: { header: { "Idempotency-Key": crypto.randomUUID() } },
});
if (error) throw new Error(`${error.title} (${error.code})`);

// The wait call is held open by the server and returns as soon as the ask is answered, expired or canceled.
// While the ask is still pending, wait `retry_after_s` seconds and call again.
for (;;) {
  const { data, error } = await beepy.GET("/v1/asks/{ask_id}/wait", {
    params: { path: { ask_id: ask.id } },
  });
  if (error) throw new Error(`${error.title} (${error.code})`);
  if (data.status !== "pending") {
    console.log(data.status, data.answer?.answers["confirm"]?.options); // answered [ 'approve' ]
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, (data.retry_after_s ?? 5) * 1000));
}
```

## Test keys

With a test key (`bpy_test_…`) every request is checked as with a live key, but nothing is delivered and nobody is asked. An ask
made with a test key is answered by Beepy: by default with each question's recommended option. To test the other way, set
`test_outcome` on the ask, such as `{ status: "answered", answers: { confirm: { options: ["deny"] } } }` or
`{ status: "expired" }`.

## Errors

Every call returns `{ data, error, response }` and never throws for an HTTP error: exactly one of `data` and `error` is set. An
`error` is the API's problem response (`code`, `title`, `status`, and more fields per code); `response` is the raw `Response`
(status, headers such as `Retry-After`). A network failure throws, as `fetch` does.

On `429` or `503`, wait for `Retry-After` and send the same request again with the same `Idempotency-Key`: Beepy creates the post
or the ask once.

## Reference

- [API reference](https://docs.beepy.io/api): every path, field and error code.
- `createBeepyClient({ apiKey, baseUrl?, userAgent?, fetch? })`: `fetch` lets you pass your own (tests, proxies).
- Keep the API key in a secret store or an environment variable, never in code.

## Help and license

[Docs](https://docs.beepy.io) · [Beepy support](https://beepy.io/support) · [Issues](https://github.com/beepyio/beepy-cli/issues)
· [Security policy](https://github.com/beepyio/beepy-cli/security/policy) · [Privacy Policy](https://beepy.io/privacy) ·
[Terms of Service](https://beepy.io/terms)

MIT licensed. The Beepy name and logos are trademarks of Joystery LTD and are not covered by the code license.
