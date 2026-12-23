// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import {
  BeepyApiError,
  BeepyNetworkError,
  createBeepy,
  type Ask,
  type BeepyOptions,
} from "../src/index.js";

const ASK_ID = "0193f0a9-1111-7aaa-8bbb-000000000001";
const ask = (over: Partial<Ask> = {}): Ask => ({
  id: ASK_ID,
  post_id: "0193f0a9-1111-7aaa-8bbb-000000000002",
  channel_id: null,
  kind: "other",
  title: "Deploy?",
  questions: [{ key: "confirm", multi: false, allow_text: false }],
  tags: [],
  tone: "neutral",
  status: "pending",
  expires_at: "2026-12-09T14:52:00Z",
  answer: null,
  created_at: "2026-12-09T14:42:00Z",
  ...over,
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/problem+json", ...headers },
  });

const problem = (status: number, code: string) => ({
  type: "about:blank",
  title: "x",
  status,
  code,
});

/** A Beepy client on a scripted fetch, a fake clock and a recording sleep. */
function setup(
  answer: (request: Request, n: number) => Response | Promise<Response>,
  over: Partial<BeepyOptions> = {},
) {
  const requests: Request[] = [];
  const slept: number[] = [];
  const clock = { now: 0 };
  const beepy = createBeepy({
    apiKey: "bpy_test_example",
    fetch: (request) => {
      requests.push(request);
      return Promise.resolve(answer(request, requests.length));
    },
    sleep: (ms) => {
      slept.push(ms);
      clock.now += ms;
      return Promise.resolve();
    },
    now: () => clock.now,
    newIdempotencyKey: () => "generated-key",
    ...over,
  });
  return { beepy, requests, slept, clock };
}

const path = (request: Request | undefined) => (request ? new URL(request.url).pathname : "");

describe("resource methods", () => {
  it("creates a post with a generated idempotency key and keeps it across retries", async () => {
    const { beepy, requests, slept } = setup((_r, n) =>
      n === 1
        ? json(503, problem(503, "service_unavailable"), { "Retry-After": "2" })
        : json(201, { id: "post-1" }, { "Idempotent-Replayed": "true" }),
    );
    const result = await beepy.posts.create({ title: "Deploy finished" });
    expect(result).toEqual({ data: { id: "post-1" }, replayed: false });
    expect(requests.map((r) => r.headers.get("Idempotency-Key"))).toEqual([
      "generated-key",
      "generated-key",
    ]);
    expect(slept).toEqual([2000]);
    expect(path(requests[0])).toBe("/v1/posts");
    expect(await requests[1]?.json()).toEqual({ title: "Deploy finished" });
  });

  it("sends the caller's idempotency key and generates one with crypto when none is set", async () => {
    const { beepy, requests } = setup(() => json(201, { id: "post-1" }));
    await beepy.posts.create({ title: "x" }, { idempotencyKey: "mine" });
    expect(requests[0]?.headers.get("Idempotency-Key")).toBe("mine");

    const plain = createBeepy({
      apiKey: "bpy_test_example",
      fetch: (request) => {
        requests.push(request);
        return Promise.resolve(json(201, { id: "post-2" }));
      },
    });
    await plain.posts.create({ title: "x" });
    expect(requests[1]?.headers.get("Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("resolves a post without an idempotency key (the call is safe to repeat)", async () => {
    const { beepy, requests } = setup(() => json(200, { id: "post-1" }));
    await beepy.posts.resolve("post-1");
    expect(path(requests[0])).toBe("/v1/posts/post-1/resolve");
    expect(requests[0]?.headers.get("Idempotency-Key")).toBeNull();
  });

  it("reads and revokes the key, lists channels and gets an ask", async () => {
    const { beepy, requests } = setup((request) => {
      const p = path(request);
      if (p === "/v1/key/revoke") return new Response(null, { status: 204 });
      if (p === "/v1/channels") return json(200, { data: [], next_cursor: null });
      if (p === `/v1/asks/${ASK_ID}`) return json(200, ask());
      return json(200, { id: "key-1" });
    });
    expect(await beepy.key.get()).toEqual({ id: "key-1" });
    await beepy.key.revoke();
    expect(await beepy.channels.list("c-2")).toEqual({ data: [], next_cursor: null });
    expect((await beepy.asks.get(ASK_ID)).id).toBe(ASK_ID);
    expect(requests.map((r) => `${r.method} ${path(r)}`)).toEqual([
      "GET /v1/key",
      "POST /v1/key/revoke",
      "GET /v1/channels",
      `GET /v1/asks/${ASK_ID}`,
    ]);
    const query = new URL(requests[2]?.url ?? "").searchParams;
    expect([query.get("type"), query.get("limit"), query.get("cursor")]).toEqual([
      "api",
      "100",
      "c-2",
    ]);
  });

  it("starts, heartbeats and ends a run; a 200 start is a replay", async () => {
    const { beepy, requests } = setup((request) => {
      const p = path(request);
      if (p === "/v1/runs") return json(200, { id: "run-1" });
      if (request.method === "PATCH") return json(202, { run_id: "run-1", seq: 1 });
      return json(200, { id: "run-1", status: "succeeded" });
    });
    expect(await beepy.runs.start({ title: "nightly", run_key: "k" })).toEqual({
      data: { id: "run-1" },
      replayed: true,
    });
    await beepy.runs.heartbeat("run-1");
    expect(await beepy.runs.end("run-1", { result: "succeeded" })).toEqual({
      id: "run-1",
      status: "succeeded",
      replayed: false,
    });
    expect(requests.map((r) => `${r.method} ${path(r)}`)).toEqual([
      "POST /v1/runs",
      "PATCH /v1/runs/run-1",
      "POST /v1/runs/run-1/end",
    ]);
    expect(await requests[1]?.json()).toEqual({});
    expect(requests[2]?.headers.get("Idempotency-Key")).toBe("generated-key");
  });

  it("throws a typed BeepyApiError for a final error, without retrying", async () => {
    const { beepy, requests } = setup(() =>
      json(429, problem(429, "limit_exceeded"), { "X-Request-Id": "req-9", "Retry-After": "60" }),
    );
    const error = await beepy.posts.create({ title: "x" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BeepyApiError);
    expect(error).toMatchObject({ status: 429, code: "limit_exceeded", requestId: "req-9" });
    expect(requests).toHaveLength(1);
  });

  it("turns a failed fetch into a BeepyNetworkError after the tries are used", async () => {
    const heard: number[] = [];
    const { beepy, requests, slept } = setup(
      () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
      },
      { baseUrl: "http://localhost:8000/", onRetry: (_e, _w, next) => heard.push(next) },
    );
    const error = await beepy.key.get().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BeepyNetworkError);
    expect(error).toMatchObject({ url: "http://localhost:8000", reason: "ECONNREFUSED" });
    expect(requests).toHaveLength(3);
    expect(slept).toEqual([1000, 2000]);
    expect(heard).toEqual([2, 3]);
  });

  it("throws when a 2xx that should carry a body has none", async () => {
    const { beepy } = setup(() => new Response(null, { status: 204 }));
    await expect(beepy.key.get()).rejects.toBeInstanceOf(BeepyApiError);
  });
});

describe("waiting for an answer", () => {
  it("is paced by retry_after_s until the ask is answered", async () => {
    const { beepy, requests, slept } = setup((_r, n) =>
      n < 3
        ? json(200, ask({ retry_after_s: 2 }))
        : json(200, ask({ status: "answered", answer: null })),
    );
    const result = await beepy.asks.waitForAnswer(ask());
    expect(result.end).toBe("answered");
    expect(slept).toEqual([2000, 2000]);
    expect(requests.every((r) => path(r) === `/v1/asks/${ASK_ID}/wait`)).toBe(true);
  });

  it("uses Retry-After, then a 1 s pause, and never calls again at once", async () => {
    const { beepy, slept } = setup((_r, n) =>
      n === 1
        ? json(200, ask(), { "Retry-After": "3" })
        : n === 2
          ? json(200, ask())
          : json(200, ask({ status: "expired" })),
    );
    const result = await beepy.asks.waitForAnswer(ASK_ID);
    expect(result.end).toBe("expired");
    expect(slept).toEqual([3000, 1000]);
  });

  it("treats a busy API as pending with a 5 s pause and throws a refused call", async () => {
    const busy = setup((_r, n) =>
      n === 1
        ? json(503, problem(503, "service_unavailable"))
        : json(200, ask({ status: "cancelled" })),
    );
    expect((await busy.beepy.asks.waitForAnswer(ask())).end).toBe("cancelled");
    expect(busy.slept).toEqual([5000]);

    const refused = setup(() => json(404, problem(404, "not_found")));
    await expect(refused.beepy.asks.waitForAnswer(ask())).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("reads the ask once at the deadline and reports progress on each step", async () => {
    const progress: number[] = [];
    const { beepy, requests } = setup((request) =>
      path(request).endsWith("/wait") ? json(200, ask({ retry_after_s: 30 })) : json(200, ask()),
    );
    const result = await beepy.asks.waitForAnswer(ask(), {
      timeoutMs: 150_000,
      onProgress: (left) => progress.push(left),
    });
    expect(result.end).toBe("open");
    expect(progress).toEqual([90_000, 30_000]);
    expect(path(requests.at(-1))).toBe(`/v1/asks/${ASK_ID}`);
  });

  it("stops at once when the signal aborts", async () => {
    const controller = new AbortController();
    const { beepy, requests } = setup(() => {
      controller.abort();
      return json(200, ask({ retry_after_s: 5 }));
    });
    const result = await beepy.asks.waitForAnswer(ask(), { signal: controller.signal });
    expect(result.end).toBe("aborted");
    expect(requests).toHaveLength(1);
  });

  it("creates an ask and waits for it", async () => {
    const { beepy, requests } = setup((request) =>
      request.method === "POST"
        ? json(201, ask())
        : json(200, ask({ status: "answered", answer: null })),
    );
    const result = await beepy.asks.createAndWait({
      title: "Deploy?",
      kind: "deploy",
      expires_in: 600,
      questions: [{ key: "confirm", multi: false, allow_text: false }],
    });
    expect(result).toMatchObject({ end: "answered", replayed: false });
    expect(requests.map((r) => `${r.method} ${path(r)}`)).toEqual([
      "POST /v1/asks",
      `GET /v1/asks/${ASK_ID}/wait`,
    ]);
    expect(requests[0]?.headers.get("Idempotency-Key")).toBe("generated-key");
  });

  it("does one wait call with asks.wait and reports the pause", async () => {
    const { beepy } = setup(() => json(200, ask({ retry_after_s: 4 })));
    const poll = await beepy.asks.wait(ASK_ID);
    expect(poll.retryAfterS).toBe(4);
    expect(poll.ask.status).toBe("pending");
  });
});
