// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { jsonBody } from "./arguments.js";
import { createBeepy, type Beepy } from "./beepy.js";
import { createBeepyClient, type BeepyClient } from "./client.js";
import { FAKE_ADDRESS, FakeApi } from "./fake-api.js";
import type { AskCreate, PostCreate } from "./generated/public-v1.js";
import { isObject } from "./shapes.js";
import { hmacOf, secretBytes, signedBytes } from "./webhook.js";

/** A request that a call has sent. */
export interface SentRequest {
  /** Such as `POST`. */
  readonly method: string;
  /** From `/v1/`, percent-encoded as it was sent. */
  readonly path: string;
  /** The body; null when there was none. */
  readonly json: unknown;
  readonly idempotencyKey: string | null;
}

/** A webhook event as it reaches your endpoint: what `Webhook.verify` takes. */
export interface SignedEvent {
  /** The raw body. */
  readonly payload: string;
  /** `webhook-id`, `webhook-timestamp` and `webhook-signature`. */
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * A Beepy for one test. Say what the person answers, give your code `client`, and look at what was sent. Make a new one
 * for every test.
 *
 * **The script.** `approve`, `deny`, `answer`, `expire` and `noAnswer` each belong to one ask, in the order the asks are
 * sent. An ask that was sent before its line takes the next free one when it is first read. `fail` and `noNetwork` start
 * when every line above them is taken, and last until the end of the test: then only an ask that has its line can still
 * be read. Posts, runs and the cancelling of an ask need no line.
 *
 * **Mistakes.** An ask nobody answers, an answer the ask does not have, a call the fake does not play: each is an `Error`
 * that is none of the SDK's, and its text names the fix. Every later use of the fake throws it again: when your code
 * catches every error, a test that ends with a look at `sentAsks` still fails.
 *
 * **What it does not play.** The checks of the API (limits, permissions, channels, the fields of a request), lists, a
 * second call with the same `idempotencyKey`, `collapse_key` or `run_key`, and the answer of a stand-in. For these use a
 * test key with the real API, or a normal client with a `baseUrl` at a server of your own.
 */
export interface FakeBeepy {
  /** The client for your code: the normal one, with its own checks, retries and waits. It can reach only this fake. */
  readonly client: Beepy;
  /** The person approves the next ask: `answer({ confirm: "approve" })`. */
  approve(): void;
  /** The person denies the next ask: `answer({ confirm: "deny" })`. */
  deny(): void;
  /**
   * The person answers the next ask, such as `{ ship: "go", note: "After lunch" }`. `answers` has each question of the
   * ask by its key. The value is the key of one of its options, or any text when the question has `allow_text`.
   */
  answer(answers: Readonly<Record<string, string>>): void;
  /** Nobody answers the next ask, and it expires. */
  expire(): void;
  /** Nobody has answered the next ask when the wait of your code ends. It stays open. */
  noAnswer(): void;
  /**
   * From here on the API answers with an error, such as `fail(429, "limit_exceeded")`, until the test ends. `status` is
   * from 400 to 599. The client tries again where it would do so with the real API.
   */
  fail(status: number, code: string): void;
  /** From here on there is no network, until the test ends: calls throw a `BeepyNetworkError`. */
  noNetwork(): void;
  /** Every request that is not a `GET`, in order. A call is there once, however many tries it took. */
  readonly sent: SentRequest[];
  /** The posts that were sent, in order, each with the fields your code gave. */
  readonly sentPosts: PostCreate[];
  /** The asks that were sent, in order, each with the fields your code gave. */
  readonly sentAsks: AskCreate[];
}

/** Made up, and an address that cannot exist. */
const CONNECTION = { apiKey: "bpy_test_fake", baseUrl: FAKE_ADDRESS };

type Methods = Record<string, (...given: unknown[]) => Promise<unknown>>;
type Middleware = Parameters<BeepyClient["use"]>;

/**
 * A client whose every call is made by a real client of its own, so the fake can tell a second try from a second call,
 * and a mistake comes out as it is: the client would make a `BeepyNetworkError` of it, as of all that `fetch` throws.
 */
function clientOf(api: FakeApi): Beepy {
  const own: Middleware = [];
  const http = createBeepyClient({
    ...CONNECTION,
    fetch: (request) => api.fetchOfOneCall()(request),
  });

  async function call<T>(run: (beepy: Beepy) => Promise<T>): Promise<T> {
    api.check();
    const { sleep, now } = api;
    const beepy = createBeepy({ ...CONNECTION, fetch: api.fetchOfOneCall(), sleep, now });
    beepy.client.use(...own);
    try {
      return await run(beepy);
    } finally {
      api.check();
    }
  }

  const names = createBeepy(CONNECTION);
  const resource = <K extends "key" | "posts" | "channels" | "asks" | "runs">(name: K): Beepy[K] =>
    Object.fromEntries(
      Object.keys(names[name]).map((method) => [
        method,
        (...given: unknown[]) =>
          call(async (beepy) => (beepy[name] as unknown as Methods)[method]?.(...given)),
      ]),
    ) as unknown as Beepy[K];

  return {
    key: resource("key"),
    posts: resource("posts"),
    channels: resource("channels"),
    asks: resource("asks"),
    runs: resource("runs"),
    request: (method, path, o) => call((beepy) => beepy.request(method, path, o)),
    client: {
      ...http,
      use(...middleware) {
        http.use(...middleware);
        own.push(...middleware);
      },
      eject(...middleware) {
        http.eject(...middleware);
        for (const one of middleware) {
          const at = own.indexOf(one);
          if (at !== -1) own.splice(at, 1);
        }
      },
    },
  };
}

/** Makes a {@link FakeBeepy} with an empty script. It reads nothing from the environment and opens no connection. */
export function createFakeBeepy(): FakeBeepy {
  const api = new FakeApi();
  const client = clientOf(api);
  return {
    get client() {
      api.check();
      return client;
    },
    approve() {
      api.addLine("approve()", "answered", { confirm: "approve" });
    },
    deny() {
      api.addLine("deny()", "answered", { confirm: "deny" });
    },
    answer(answers) {
      api.addLine("answer(...)", "answered", answers);
    },
    expire() {
      api.addLine("expire()", "expired", {});
    },
    noAnswer() {
      api.addLine("noAnswer()", "pending", {});
    },
    fail(status, code) {
      api.fail(status, code);
    },
    noNetwork() {
      api.noNetwork();
    },
    get sent() {
      return api.sent();
    },
    get sentPosts() {
      return api.sentTo("/v1/posts") as PostCreate[];
    },
    get sentAsks() {
      return api.sentTo("/v1/asks") as AskCreate[];
    },
  };
}

/**
 * A webhook event with a real signature and the time of now, for the test of your endpoint. Always `await` it.
 *
 * `secret` is the signing secret that your endpoint uses in the test: make one up, `whsec_` and base64. `type` is such as
 * `ask.answered`, and `data` what the event is about, such as `{ ask: { id: "a1", status: "answered" } }`. Each event has
 * a `webhook-id` of its own; send the same one twice to see that your endpoint skips the second.
 */
export async function signedEvent(
  secret: string,
  type: string,
  data: Readonly<Record<string, unknown>>,
): Promise<SignedEvent> {
  const key = secretBytes(secret);
  if (typeof type !== "string" || type === "") {
    throw new TypeError("type must be the type of an event, such as ask.answered");
  }
  if (!isObject(data)) throw new TypeError("data must be an object, such as { ask: { … } }");
  const id = `msg_${crypto.randomUUID()}`;
  const seconds = Math.floor(Date.now() / 1000);
  const timestamp = new Date(seconds * 1000).toISOString().replace(".000Z", "Z");
  const payload = jsonBody("the event", { type, timestamp, data });
  const signed = signedBytes(id, String(seconds), new TextEncoder().encode(payload));
  const signature = btoa(String.fromCharCode(...(await hmacOf(key, signed))));
  return {
    payload,
    headers: {
      "webhook-id": id,
      "webhook-timestamp": String(seconds),
      "webhook-signature": `v1,${signature}`,
    },
  };
}
