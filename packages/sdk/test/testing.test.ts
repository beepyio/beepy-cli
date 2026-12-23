// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  approved,
  BeepyApiError,
  BeepyNetworkError,
  BeepyWebhookError,
  createBeepy,
  Webhook,
  type AskCreate,
  type AskQuestion,
  type Beepy,
} from "../src/index.js";
import { createFakeBeepy, signedEvent, type FakeBeepy } from "../src/testing.js";
import { caught } from "./helpers.js";

const question = (key: string, options: string[], more: Partial<AskQuestion> = {}) => ({
  key,
  options: options.map((option) => ({ key: option, label: option, recommended: false })),
  multi: false,
  allow_text: false,
  ...more,
});
const ask = (title = "Ship v2.4.1?", questions = [question("confirm", ["approve", "deny"])]) =>
  ({ title, kind: "deploy", expires_in: 600, questions }) satisfies AskCreate;

const ID = /^00000000-0000-7000-8000-\d{12}$/;
const UNKNOWN_ID = "0193f0a9-1111-7aaa-8bbb-000000000001";
const HOUR_MS = 3_600_000;

/** The text of a mistake: a plain `Error`, none of the SDK's. */
async function mistake(call: Promise<unknown>): Promise<string> {
  const error = await caught(call);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).name).toBe("Error");
  return (error as Error).message;
}

/** Nothing here may reach a network, and no test may wait. */
const network = vi.fn<typeof fetch>(() => Promise.reject(new Error("a request left the fake")));
beforeEach(() => vi.stubGlobal("fetch", network));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  expect(network).not.toHaveBeenCalled();
});

describe("what the person does", () => {
  const cases = [
    ["approve", "answered", "answered"],
    ["deny", "answered", "answered"],
    ["answer", "answered", "answered"],
    ["expire", "expired", "expired"],
    ["noAnswer", "pending", "open"],
  ] as const;

  it.each(cases)("%s: the ask reads as %s, a wait ends as %s", async (name, status, end) => {
    const yes = name === "approve" || name === "answer";
    const fake = createFakeBeepy();
    for (const line of [name, name]) {
      if (line === "answer") fake.answer({ confirm: "approve" });
      else fake[line]();
    }
    const result = await fake.client.asks.createAndWait(ask(), { timeoutMs: HOUR_MS });
    expect(result).toMatchObject({ end, ask: { status }, replayed: false });
    expect(approved(result)).toBe(yes);

    const { data: made } = await fake.client.asks.create(ask());
    expect(made).toMatchObject({ status: "pending", answer: null, title: "Ship v2.4.1?" });
    const read = await fake.client.asks.get(made.id);
    expect(read.status).toBe(status);
    expect(approved(read)).toBe(yes);
    const poll = await fake.client.asks.wait(made.id);
    expect(poll.ask).toEqual(read);
    expect(poll.retryAfterS).toBe(status === "pending" ? 30 : null);
    expect((await fake.client.asks.waitForAnswer(made)).end).toBe(end);
  });

  it("answers as a recipient in the app", async () => {
    const fake = createFakeBeepy();
    fake.approve();
    const { ask: read } = await fake.client.asks.createAndWait(ask());
    expect(read.answer).toEqual({
      answers: { confirm: { options: ["approve"] } },
      answered_by: { first_name: "Test", last_name: "Person" },
      answered_at: "2026-01-01T09:01:00Z",
      answered_as: "recipient",
      source: "app",
    });
  });

  it("answers other questions, with an option or a text", async () => {
    const fake = createFakeBeepy();
    fake.answer({ ship: "go", note: "After lunch", when: "now" });
    const result = await fake.client.asks.createAndWait(
      ask("Ship?", [
        question("ship", ["go", "stop"]),
        question("note", [], { allow_text: true }),
        question("when", ["now", "later"], { allow_text: true }),
      ]),
    );
    expect(approved(result, { question: "ship", option: "go" })).toBe(true);
    expect(result.ask.answer?.answers).toEqual({
      ship: { options: ["go"] },
      note: { text: "After lunch" },
      when: { options: ["now"] },
    });
  });

  it("takes keys that every object has", async () => {
    const fake = createFakeBeepy();
    fake.answer(JSON.parse('{"constructor":"a","__proto__":"b"}') as Record<string, string>);
    const questions = [question("constructor", ["a"]), question("__proto__", ["b"])];
    const { ask: read } = await fake.client.asks.createAndWait(ask("Ship?", questions));
    expect(JSON.stringify(read.answer?.answers)).toBe(
      '{"constructor":{"options":["a"]},"__proto__":{"options":["b"]}}',
    );
  });
});

describe("the script", () => {
  it("gives each ask one line, in order, and an ask sent before its line the next free one", async () => {
    const fake = createFakeBeepy();
    const { asks } = fake.client;
    const { data: early } = await asks.create(ask("Early"));
    fake.approve();
    fake.deny();
    const { data: second } = await asks.create(ask("Second"));
    expect(approved(await asks.get(early.id))).toBe(false);
    expect(approved(await asks.get(second.id))).toBe(true);
    expect(approved(await asks.get(early.id))).toBe(false);
  });

  it("gives asks that are sent at the same time their lines in the order they are sent", async () => {
    const fake = createFakeBeepy();
    const keys = Array.from({ length: 50 }, (_, i) => `k${String(i)}`);
    for (const key of keys) fake.answer({ [key]: "a" });
    const results = await Promise.all(
      keys.map((key, i) =>
        fake.client.asks.createAndWait(
          { ...ask("Ship?", [question(key, ["a"])]), text: "x".repeat((50 - i) * 2000) },
          { idempotencyKey: key },
        ),
      ),
    );
    expect(
      results.every((result, i) => approved(result, { question: `k${String(i)}`, option: "a" })),
    ).toBe(true);
    expect(fake.sent.map((request) => request.idempotencyKey)).toEqual(keys);
  });

  it("starts a failure when every ask line above it is taken", async () => {
    const fake = createFakeBeepy();
    fake.deny();
    fake.fail(503, "service_unavailable");
    const { posts, asks } = fake.client;
    await posts.create({ title: "Deploy started" });
    const { data: made } = await asks.create(ask());
    const failed = { status: 503, code: "service_unavailable" };
    expect(await caught(posts.create({ title: "Deployed" }))).toMatchObject(failed);
    expect(await caught(asks.cancel(made.id))).toMatchObject(failed);
    expect(await caught(asks.create(ask("Next?")))).toMatchObject(failed);
    // Only reads of an ask with a line go on.
    expect(approved(await asks.get(made.id))).toBe(false);
    expect((await asks.waitForAnswer(made.id)).end).toBe("answered");
    expect(fake.sentAsks.map(({ title }) => title)).toEqual(["Ship v2.4.1?", "Next?"]);
  });

  it("lets no ask without a line be read once a failure has begun", async () => {
    const fake = createFakeBeepy();
    const { data: made } = await fake.client.asks.create(ask());
    fake.noNetwork();
    expect(await caught(fake.client.asks.get(made.id))).toBeInstanceOf(BeepyNetworkError);
  });
});

describe("failures", () => {
  it("are tried again as the real API's, and stand in sent once", async () => {
    for (const [status, code] of [
      [429, "limit_exceeded"],
      [429, "rate_limited"],
      [503, "service_unavailable"],
      [503, "feature_paused"],
      [422, "validation_failed"],
    ] as const) {
      const fake = createFakeBeepy();
      fake.fail(status, code);
      const error = await caught(fake.client.posts.create({ title: "Deployed" }));
      expect(error).toBeInstanceOf(BeepyApiError);
      expect(error).toMatchObject({ status, code, problem: { code, status } });
      expect(fake.sent).toHaveLength(1);
    }
  });

  it("count one entry for each call without a key too, however alike they are", async () => {
    const fake = createFakeBeepy();
    fake.noNetwork();
    const { runs, posts } = fake.client;
    const calls = [
      runs.heartbeat("deploy"),
      runs.heartbeat("deploy"),
      posts.retract(UNKNOWN_ID),
      posts.resolve(UNKNOWN_ID),
      runs.heartbeat("deploy"),
    ];
    for (const call of calls) expect(await caught(call)).toBeInstanceOf(BeepyNetworkError);
    expect(fake.sent.map(({ method }) => method)).toEqual([
      "PATCH",
      "PATCH",
      "DELETE",
      "POST",
      "PATCH",
    ]);
  });

  it("without a network look as they do on a computer without one", async () => {
    const fake = createFakeBeepy();
    fake.noNetwork();
    expect(await caught(fake.client.posts.create({ title: "Deployed" }))).toMatchObject({
      name: "BeepyNetworkError",
      url: "https://beepy.invalid",
      reason: "ENOTFOUND",
    });
    expect(fake.sentPosts).toEqual([{ title: "Deployed" }]);
  });
});

describe("time", () => {
  it.each([0, 1, 600_000, HOUR_MS, 365 * 24 * HOUR_MS, 1e15, 1e300])(
    "ends a wait of %d ms at once",
    async (timeoutMs) => {
      for (const line of ["noAnswer", "noNetwork"] as const) {
        const fake = createFakeBeepy();
        const { data: made } = await fake.client.asks.create(ask());
        fake[line]();
        const start = performance.now();
        const wait = fake.client.asks.waitForAnswer(made.id, { timeoutMs });
        if (line === "noAnswer") expect((await wait).end).toBe("open");
        else expect(await caught(wait)).toBeInstanceOf(BeepyNetworkError);
        expect(performance.now() - start).toBeLessThan(1500);
      }
    },
  );

  it("calls a wait that never ends a mistake", async () => {
    const fake = createFakeBeepy();
    fake.noAnswer();
    const wait = fake.client.asks.createAndWait(ask(), { timeoutMs: Infinity });
    expect(await mistake(wait)).toMatch(/timeoutMs/);
  });

  it("moves in steps of 30 s for the first ten waits, so a code's own progress is heard", async () => {
    const fake = createFakeBeepy();
    fake.noAnswer();
    const left: number[] = [];
    await fake.client.asks.createAndWait(ask(), {
      timeoutMs: 300_000,
      onProgress: (ms) => left.push(ms / 1000),
    });
    expect(left).toEqual([240, 180, 120, 60]);
  });

  it("needs no timer: a test may stop them all", async () => {
    vi.useFakeTimers();
    const fake = createFakeBeepy();
    fake.noAnswer();
    expect((await fake.client.asks.createAndWait(ask())).end).toBe("open");
    fake.fail(503, "service_unavailable");
    expect(await caught(fake.client.key.get())).toBeInstanceOf(BeepyApiError);
  });

  it("does not hide the caller's own signal", async () => {
    const fake = createFakeBeepy();
    fake.noAnswer();
    const stop = new AbortController();
    const result = await fake.client.asks.createAndWait(ask(), {
      signal: stop.signal,
      onProgress: () => {
        stop.abort();
      },
    });
    expect(result.end).toBe("aborted");
    const again = fake.client.posts.create({ title: "x" }, { signal: stop.signal });
    expect(await caught(again)).toMatchObject({ reason: "aborted" });
    expect(fake.sentPosts).toEqual([]);
  });
});

describe("posts and runs", () => {
  it("come back with what was sent, an ID that counts up and a time, and a resolved post stays so", async () => {
    const { posts } = createFakeBeepy().client;
    const { data: post, replayed } = await posts.create({
      title: "Deployed",
      tags: ["deploy"],
      priority: "urgent",
      links: [{ url: "https://ci.example.com/8841", kind: "link", label: "Build" }],
      body: { build: 8841 },
    });
    expect(replayed).toBe(false);
    expect(post).toMatchObject({
      id: "00000000-0000-7000-8000-000000000001",
      title: "Deployed",
      tags: ["deploy"],
      priority: "urgent",
      status: "open",
      outcome: "created",
      links: [{ url: "https://ci.example.com/8841", host: "ci.example.com", label: "Build" }],
    });
    const { data: second } = await posts.create({ title: "Cache cleared" });
    expect(second.id).toBe("00000000-0000-7000-8000-000000000002");
    expect(second).toMatchObject({ priority: "normal", tone: "neutral", tags: [], links: [] });
    expect(await posts.get(post.id)).toMatchObject({ title: "Deployed", status: "open" });
    expect((await posts.resolve(post.id)).data).toMatchObject({ id: post.id, status: "resolved" });
    expect(await posts.get(post.id)).toMatchObject({ title: "Deployed", status: "resolved" });
    await posts.retract(second.id);
    // Of the user's own data: accepted, but not known afterwards.
    expect((await posts.resolve(UNKNOWN_ID)).data).toMatchObject({ id: UNKNOWN_ID, title: "" });
  });

  it("a run is found by its ID and its key, and reads as its end says", async () => {
    const { runs } = createFakeBeepy().client;
    const run_key = "deploy/api:8841 ü%";
    const { data: run } = await runs.start({ run_key, title: "Deploy api", step_count: 3 });
    expect(run).toMatchObject({ run_key, status: "running", step_count: 3 });
    expect(run.id).toMatch(ID);
    expect(run.post_id).toMatch(/^[0-9a-f-]{36}$/);
    await runs.update(run_key, { step_index: 1, step_label: "Build", progress: 0 });
    await runs.heartbeat(run.id);
    expect(await runs.get(run_key)).toMatchObject({ id: run.id, step_index: 1, progress: 0 });
    expect(await runs.end(run_key, { result: "failed", text: "Tests" })).toMatchObject({
      id: run.id,
      status: "failed",
      result_text: "Tests",
      replayed: false,
    });
    expect(await runs.get(run.id)).toMatchObject({ status: "failed", step_label: "Build" });
    // A second one with the key is a new run, and the key finds it.
    const { data: next } = await runs.start({ run_key, title: "Again" });
    expect((await runs.get(run_key)).id).toBe(next.id);
    expect((await runs.get(run.id)).title).toBe("Deploy api");
    expect(await runs.end(UNKNOWN_ID, { result: "succeeded" })).toMatchObject({ id: UNKNOWN_ID });
    const own = await runs.end("own-key", { result: "succeeded" });
    expect(own).toMatchObject({ run_key: "own-key", status: "succeeded" });
    expect(own.id).toMatch(ID);
  });

  it("an ask has a post_id, and reads as cancelled once it is, with a line or without", async () => {
    const fake = createFakeBeepy();
    fake.approve();
    const { asks } = fake.client;
    for (const title of ["With a line", "Without"]) {
      const { data: made } = await asks.create({ ...ask(title), ref: "r1", metadata: { a: 1 } });
      expect(made).toMatchObject({ ref: "r1", metadata: { a: 1 }, kind: "deploy" });
      expect(made.post_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(made.post_id).not.toBe(made.id);
      expect(await asks.cancel(made.id)).toMatchObject({ id: made.id, status: "cancelled" });
      const read = await asks.get(made.id);
      expect(read).toMatchObject({ status: "cancelled", answer: null, title });
      expect((await asks.waitForAnswer(made.id)).end).toBe("cancelled");
    }
    expect(await asks.cancel(UNKNOWN_ID)).toMatchObject({ id: UNKNOWN_ID, status: "cancelled" });
  });

  it("a field of a wrong type, which the API would refuse, is left out", async () => {
    const { posts, runs } = createFakeBeepy().client;
    const wrong = { title: "Deployed", text: 5, tags: ["a", 1] } as never;
    expect((await posts.create(wrong)).data).toMatchObject({ title: "Deployed", tags: [] });
    const { data: run } = await runs.start({ run_key: "a", title: "A" });
    await runs.update(run.id, { progress: "half" as never });
    expect((await runs.get("a")).progress ?? null).toBeNull();
  });
});

describe("a mistake", () => {
  const FIVE = /approve\(\), deny\(\), answer\(\.\.\.\), expire\(\) or noAnswer\(\)/;

  it("is an ask nobody answers, however it is read", async () => {
    const reads: ((beepy: Beepy, id: string) => Promise<unknown>)[] = [
      (beepy, id) => beepy.asks.get(id),
      (beepy, id) => beepy.asks.wait(id),
      (beepy, id) => beepy.asks.waitForAnswer(id),
      (beepy, id) => beepy.asks.waitForAnswer(id, { timeoutMs: 0 }),
      (beepy, id) => beepy.asks.waitForAnswer(id, { timeoutMs: Infinity }),
      (beepy, id) => beepy.request("GET", `/v1/asks/${id}`),
      (beepy, id) => beepy.client.GET("/v1/asks/{ask_id}", { params: { path: { ask_id: id } } }),
      (beepy) => beepy.asks.createAndWait(ask()),
    ];
    for (const read of reads) {
      const fake = createFakeBeepy();
      const { data: made } = await fake.client.asks.create(ask());
      const text = await mistake(read(fake.client, made.id));
      expect(text).toContain('"Ship v2.4.1?"');
      expect(text).toMatch(FIVE);
    }
  });

  it("is a second ask with one line, never an approval", async () => {
    const fake = createFakeBeepy();
    fake.approve();
    expect(approved(await fake.client.asks.createAndWait(ask()))).toBe(true);
    expect(await mistake(fake.client.asks.createAndWait(ask("And v2.4.2?")))).toContain("v2.4.2");
  });

  it("is raised at every later use, so code that catches everything does not hide it", async () => {
    const fake = createFakeBeepy();
    const { client } = fake;
    const text = await mistake(client.asks.createAndWait(ask()));
    const uses: (() => unknown)[] = [
      () => fake.sent,
      () => fake.sentPosts,
      () => fake.sentAsks,
      () => fake.client,
      () => {
        fake.approve();
      },
      () => {
        fake.deny();
      },
      () => {
        fake.answer({ confirm: "approve" });
      },
      () => {
        fake.expire();
      },
      () => {
        fake.noAnswer();
      },
      () => {
        fake.fail(503, "service_unavailable");
      },
      () => {
        fake.noNetwork();
      },
    ];
    for (const use of uses) expect(use).toThrow(text);
    expect(await mistake(client.posts.create({ title: "Deployed" }))).toBe(text);
    expect(await mistake(client.runs.heartbeat("deploy"))).toBe(text);
    expect(await mistake(client.client.GET("/v1/key"))).toBe(text);
  });

  it("is an answer that does not fit the ask", async () => {
    const other = ask("Ship v2.4.1?", [question("ship", ["approve", "deny"])]);
    const cases: [line: (fake: FakeBeepy) => void, sent: AskCreate, says: string[]][] = [
      [
        (fake) => {
          fake.answer({ confirm: "approve", ship: "go" });
        },
        ask(),
        ['"ship"', "confirm"],
      ],
      [
        (fake) => {
          fake.answer({ confirm: "yes" });
        },
        ask(),
        ['"yes"', '"confirm"', "approve, deny"],
      ],
      [
        (fake) => {
          fake.answer({});
        },
        ask(),
        ['"confirm"'],
      ],
      [
        (fake) => {
          fake.approve();
        },
        other,
        ["approve()", "ship"],
      ],
      [
        (fake) => {
          fake.deny();
        },
        ask("Ship v2.4.1?", [question("confirm", ["approve"])]),
        ["deny"],
      ],
      [
        (fake) => {
          fake.answer({ confirm: "approve" });
        },
        ask("Ship v2.4.1?", [question("confirm", ["approve"]), question("note", [])]),
        ['"note"'],
      ],
    ];
    for (const [line, sent, says] of cases) {
      const fake = createFakeBeepy();
      line(fake);
      const text = await mistake(fake.client.asks.createAndWait(sent));
      for (const part of [...says, '"Ship v2.4.1?"', "answer(...)"]) expect(text).toContain(part);
      expect(() => fake.sent).toThrow(text);
    }
  });

  it("is a line that cannot be", () => {
    const lines: ((fake: FakeBeepy) => void)[] = [
      (fake) => {
        fake.fail(200, "internal_error");
      },
      (fake) => {
        fake.fail(600, "internal_error");
      },
      (fake) => {
        fake.fail(500.5, "internal_error");
      },
      (fake) => {
        fake.fail("503" as never, "internal_error");
      },
      (fake) => {
        fake.fail(503, "");
      },
      (fake) => {
        fake.fail(503, " ");
      },
      (fake) => {
        fake.fail(503, undefined as never);
      },
      (fake) => {
        fake.answer("approve" as never);
      },
      (fake) => {
        fake.answer(null as never);
      },
      (fake) => {
        fake.answer(["approve"] as never);
      },
      (fake) => {
        fake.answer(new Map([["confirm", "approve"]]) as never);
      },
      (fake) => {
        fake.answer({ confirm: ["approve"] } as never);
      },
    ];
    for (const line of lines) {
      const fake = createFakeBeepy();
      expect(() => {
        line(fake);
      }).toThrow(/^(fail|answer)\(\.\.\.\)/);
      expect(() => fake.sent).toThrow();
    }
  });

  it("is a line below a failure", () => {
    for (const below of ["approve", "noAnswer", "noNetwork"] as const) {
      const fake = createFakeBeepy();
      fake.fail(503, "service_unavailable");
      expect(() => {
        fake[below]();
      }).toThrow(`${below}() stands below fail(...)`);
      expect(() => fake.sent).toThrow();
    }
  });

  it("is a call the fake does not play", async () => {
    const calls: ((beepy: Beepy) => Promise<unknown>)[] = [
      (beepy) => beepy.key.get(),
      (beepy) => beepy.key.revoke(),
      (beepy) => beepy.channels.list(),
      (beepy) => beepy.channels.get(UNKNOWN_ID),
      (beepy) => beepy.posts.list(),
      (beepy) => beepy.asks.list(),
      (beepy) => beepy.posts.get(UNKNOWN_ID),
      (beepy) => beepy.asks.get(UNKNOWN_ID),
      (beepy) => beepy.asks.wait(UNKNOWN_ID),
      (beepy) => beepy.runs.get("deploy"),
      (beepy) => beepy.posts.get("constructor"),
      (beepy) => beepy.request("GET", `/v1/posts/${UNKNOWN_ID}/delivery`),
      (beepy) => beepy.request("GET", "/v1/posts/%zz"),
      (beepy) => beepy.request("POST", "/v1/posts/", { json: { title: "x" } }),
      (beepy) => beepy.request("PUT", "/v1/posts"),
    ];
    for (const call of calls)
      expect(await mistake(call(createFakeBeepy().client))).toContain("baseUrl");
  });

  it("does not hide what the client itself refuses, which is no mistake of the script", async () => {
    const fake = createFakeBeepy();
    expect(await caught(fake.client.posts.get(""))).toBeInstanceOf(TypeError);
    expect(fake.sent).toEqual([]);
  });
});

describe("what was sent", () => {
  it("is each call that is no GET, with its body, its path as sent and its key", async () => {
    const fake = createFakeBeepy();
    fake.approve();
    const { client } = fake;
    await client.posts.create({ title: "Deployed" }, { idempotencyKey: "k1" });
    await client.asks.createAndWait(ask());
    await client.runs.heartbeat("deploy/api");
    await client.posts.retract(UNKNOWN_ID);
    await client.request("POST", "/v1/posts", { json: { title: "Raw" } });
    await client.client.DELETE("/v1/posts/{post_id}", { params: { path: { post_id: "p1" } } });
    expect(fake.sent).toEqual([
      { method: "POST", path: "/v1/posts", json: { title: "Deployed" }, idempotencyKey: "k1" },
      {
        method: "POST",
        path: "/v1/asks",
        json: ask(),
        idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      },
      { method: "PATCH", path: "/v1/runs/deploy%2Fapi", json: {}, idempotencyKey: null },
      { method: "DELETE", path: `/v1/posts/${UNKNOWN_ID}`, json: null, idempotencyKey: null },
      { method: "POST", path: "/v1/posts", json: { title: "Raw" }, idempotencyKey: null },
      { method: "DELETE", path: "/v1/posts/p1", json: null, idempotencyKey: null },
    ]);
    expect(fake.sentPosts).toEqual([{ title: "Deployed" }, { title: "Raw" }]);
    expect(fake.sentAsks).toEqual([ask()]);
  });

  it("is a copy, and empty when nothing was", async () => {
    const fake = createFakeBeepy();
    expect([fake.sent, fake.sentPosts, fake.sentAsks]).toEqual([[], [], []]);
    await fake.client.posts.create({ title: "Deployed", tags: ["a"] });
    fake.sentPosts[0]?.tags?.push("b");
    (fake.sent as unknown[]).pop();
    expect(fake.sentPosts).toEqual([{ title: "Deployed", tags: ["a"] }]);
  });
});

describe("the client", () => {
  it("has every name of the real one", () => {
    const names = (beepy: Beepy) =>
      Object.entries(beepy).map(([name, value]) => [
        name,
        typeof value,
        Object.keys(value as object),
      ]);
    const real = createBeepy({ apiKey: "bpy_test_example", fetch: network });
    expect(names(createFakeBeepy().client)).toEqual(names(real));
  });

  it("is one object, and a read of sent is a copy of that moment", async () => {
    const { client, ...fake } = createFakeBeepy();
    expect((await client.posts.create({ title: "Deployed" })).data.title).toBe("Deployed");
    expect(fake.sent).toEqual([]); // a copy from before the call
    const other = createFakeBeepy();
    expect(other.client).toBe(other.client);
  });

  it("reads no key and no address of the environment", async () => {
    vi.stubEnv("BEEPY_API_KEY", "bpy_live_real");
    vi.stubEnv("BEEPY_BASE_URL", "https://api.beepy.io");
    const fake = createFakeBeepy();
    const seen: Request[] = [];
    fake.client.client.use({
      onRequest: ({ request }) => {
        seen.push(request.clone());
      },
    });
    await fake.client.posts.create({ title: "Deployed" });
    expect(seen.map(({ url, headers }) => [url, headers.get("authorization")])).toEqual([
      ["https://beepy.invalid/v1/posts", "Bearer bpy_test_fake"],
    ]);
  });

  it("passes middleware on to its methods, until it is taken off", async () => {
    const { client } = createFakeBeepy();
    let heard = 0;
    const middleware = {
      onRequest: () => {
        heard += 1;
      },
    };
    client.client.use(middleware);
    await client.posts.create({ title: "One" });
    await client.client.POST("/v1/posts", {
      body: { title: "Two" },
      params: { header: { "Idempotency-Key": "k" } },
    });
    expect(heard).toBe(2);
    client.client.eject(middleware);
    await client.posts.create({ title: "Three" });
    expect(heard).toBe(2);
  });
});

describe("signedEvent", () => {
  const SECRET = `whsec_${btoa("kit-example-key-not-a-real-one!!")}`;
  const DATA = {
    ask: {
      id: "a1",
      status: "answered",
      answer: { answers: { confirm: { options: ["approve"] } } },
    },
  };

  it("passes the check of a Webhook with the same secret, and no other", async () => {
    const event = await signedEvent(SECRET, "ask.answered", DATA);
    const read = await new Webhook(SECRET).verify(event.payload, event.headers);
    expect(read).toMatchObject({ type: "ask.answered", data: DATA });
    expect(read.id).toBe(event.headers["webhook-id"]);
    expect(Math.abs(Date.parse(read.timestamp) - Date.now())).toBeLessThan(5000);
    expect(approved(read.ask)).toBe(true);
    const other = new Webhook(`whsec_${btoa("another")}`);
    expect(await caught(other.verify(event.payload, event.headers))).toMatchObject({
      reason: "no_matching_signature",
    });
  });

  it("is what an endpoint gets as a Request", async () => {
    const { payload, headers } = await signedEvent(SECRET, "run.ended", { run: { id: "ü" } });
    const request = new Request("https://example.com/beepy", {
      method: "POST",
      body: payload,
      headers,
    });
    const event = await new Webhook(SECRET).verify(await request.arrayBuffer(), request.headers);
    expect(event.run).toEqual({ id: "ü" });
  });

  it("has an ID of its own each time", async () => {
    const ids = [await signedEvent(SECRET, "a", {}), await signedEvent(SECRET, "a", {})].map(
      ({ headers }) => headers["webhook-id"],
    );
    expect(new Set(ids).size).toBe(2);
  });

  it("refuses a secret, a type or data that no event has", async () => {
    for (const secret of ["", "whsec_", "whsec_not base64", undefined as never]) {
      const error = await caught(signedEvent(secret, "ask.answered", DATA));
      expect(error).toBeInstanceOf(BeepyWebhookError);
      expect(error).toMatchObject({ reason: "bad_secret" });
    }
    for (const [type, data] of [
      ["", DATA],
      [undefined as never, DATA],
      ["ask.answered", undefined as never],
      ["ask.answered", "text" as never],
      ["ask.answered", { file: new Uint8Array(2) }],
    ] as const) {
      expect(await caught(signedEvent(SECRET, type, data))).toBeInstanceOf(TypeError);
    }
  });
});

describe("the package", () => {
  const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");

  it("does not load the helper with its normal import", () => {
    const seen = new Set<string>();
    const follow = (path: string) => {
      if (seen.has(path)) return;
      seen.add(path);
      for (const [, next = ""] of read(path).matchAll(/from "(\.[^"]+)\.js"/g)) {
        follow(`${dirname(path)}/${next.replace("./", "")}.ts`);
      }
    };
    follow("src/index.ts");
    expect(seen.has("src/beepy.ts")).toBe(true);
    expect([...seen].filter((path) => /testing|fake/.test(path))).toEqual([]);
  });

  it("has the helper under a name of its own", () => {
    const { exports } = JSON.parse(read("package.json")) as { exports: Record<string, unknown> };
    expect(exports["./testing"]).toEqual({
      types: "./dist/testing.d.ts",
      default: "./dist/testing.js",
    });
  });
});
