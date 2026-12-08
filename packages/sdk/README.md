# @beepyio/sdk

TypeScript SDK for the [Beepy](https://beepy.io) public API: send posts, ask questions and report runs. It runs wherever `fetch`
exists (Node.js 22+, Bun, Deno, edge runtimes) and is generated from the published OpenAPI document, so every path, request and
answer is typed.

> [!NOTE]
> In development and not published yet; the interface may change before the first release.

```ts
import { createBeepyClient } from "@beepyio/sdk";

const beepy = createBeepyClient({ apiKey: process.env.BEEPY_API_KEY ?? "" });
const { data, error } = await beepy.GET("/v1/key");
```

Keep the API key in a secret store or an environment variable, never in code.

MIT licensed. See the [repository](https://github.com/beepyio/beepy-cli) for the CLI, the contributing guide and the security policy.
