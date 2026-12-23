// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { createBeepy, defaultSleep, type AskCreate, type Beepy } from "../src/index.js";
import { API_KEY, ASK_ID, caught, scripted } from "./helpers.js";

const POST = { title: "Deploy finished" };
const QUESTION: AskCreate = { title: "Ship it?", kind: "deploy", expires_in: 600, questions: [] };

describe("a value no request can be made from is a TypeError before any request", () => {
  const calls: [string, (b: Beepy, id: string) => Promise<unknown>][] = [
    ["posts.get", (b, id) => b.posts.get(id)],
    ["posts.resolve", (b, id) => b.posts.resolve(id)],
    ["posts.retract", (b, id) => b.posts.retract(id)],
    ["channels.get", (b, id) => b.channels.get(id)],
    ["asks.get", (b, id) => b.asks.get(id)],
    ["asks.cancel", (b, id) => b.asks.cancel(id)],
    ["asks.wait", (b, id) => b.asks.wait(id)],
    ["asks.waitForAnswer", (b, id) => b.asks.waitForAnswer(id)],
    ["runs.get", (b, id) => b.runs.get(id)],
    ["runs.update", (b, id) => b.runs.update(id, { progress: 1 })],
    ["runs.heartbeat", (b, id) => b.runs.heartbeat(id)],
    ["runs.end", (b, id) => b.runs.end(id, { result: "succeeded" })],
  ];
  it.each(calls)("the ID of %s", async (_name, call) => {
    for (const id of ["", ".", "..", undefined as unknown as string]) {
      const { beepy, requests } = scripted([[200, {}]]);
      expect(await caught(call(beepy, id))).toBeInstanceOf(TypeError);
      expect(requests).toHaveLength(0);
    }
  });

  it("takes dots inside a run key", async () => {
    const { beepy, requests } = scripted([[202, null]]);
    await beepy.runs.heartbeat("v2..4");
    expect(requests[0]?.url).toMatch(/\/v1\/runs\/v2\.\.4$/);
  });

  it("a signal that is none, never quoted", async () => {
    for (const signal of [API_KEY, 5, {}, null] as unknown as AbortSignal[]) {
      const { beepy, requests } = scripted([[201, {}]]);
      for (const call of [
        beepy.posts.create(POST, { signal }),
        beepy.asks.waitForAnswer(ASK_ID, { signal }),
        beepy.asks.createAndWait(QUESTION, { signal }),
      ]) {
        const error = await caught(call);
        expect(error).toEqual(new TypeError("signal must be an AbortSignal"));
      }
      expect(requests).toHaveLength(0);
    }
  });

  it("the idempotency key", async () => {
    for (const idempotencyKey of ["", "  ", "a\nx-other: 1", "deploy-1\r\n", "a\u0000", "ключ"]) {
      const { beepy, requests } = scripted([[201, {}]]);
      for (const call of [
        beepy.posts.create(POST, { idempotencyKey }),
        beepy.asks.create(QUESTION, { idempotencyKey }),
        beepy.runs.start({ run_key: "r", title: "R" }, { idempotencyKey }),
        beepy.runs.end("r", { result: "succeeded" }, { idempotencyKey }),
      ]) {
        const error = await caught(call);
        expect(error).toBeInstanceOf(TypeError);
        expect((error as Error).message).toMatch(/idempotencyKey/);
      }
      expect(requests).toHaveLength(0);
    }
  });

  it("a value of another type: the text names the argument and what it must be", async () => {
    const { beepy, requests } = scripted([[200, {}]]);
    const wrong = (value: unknown) => value as never;
    const calls: [string, () => Promise<unknown>][] = [
      [
        "idempotencyKey must be a text",
        () => beepy.posts.create(POST, wrong({ idempotencyKey: 5 })),
      ],
      ["askId must be a text", () => beepy.asks.get(wrong(5))],
      ["post must be an object", () => beepy.posts.create(wrong("Deploy finished"))],
      ["ask must be an object", () => beepy.asks.create(wrong(undefined))],
      ["run must be an object", () => beepy.runs.start(wrong(null))],
      ["update must be an object", () => beepy.runs.update("r", wrong(undefined))],
      ["end must be an object", () => beepy.runs.end("r", wrong("succeeded"))],
      [
        "the options of request must be an object, such as { query: { limit: 25 } }",
        () => beepy.request("GET", "/v1/key", wrong(null)),
      ],
      [
        "the options of request must be an object, such as { query: { limit: 25 } }",
        () => beepy.request("GET", "/v1/key", wrong("limit=25")),
      ],
    ];
    for (const [text, call] of calls)
      expect(await caught(Promise.resolve().then(call))).toEqual(new TypeError(text));
    expect(() => createBeepy(wrong({ apiKey: API_KEY, userAgent: 5 }))).toThrow(
      new TypeError("userAgent must be a text"),
    );
    expect(requests).toHaveLength(0);
  });

  it("the product token; an empty one is none, as before", () => {
    for (const userAgent of ["a/1\r\nx: 1", "a\u0007", "приложение/1"])
      expect(() => createBeepy({ apiKey: API_KEY, userAgent })).toThrow(TypeError);
    expect(() => createBeepy({ apiKey: API_KEY, userAgent: "" })).not.toThrow();
  });

  it("the time limit of a call", () => {
    for (const timeoutMs of [0, -1, Number.NaN, "5" as unknown as number])
      expect(() => createBeepy({ apiKey: API_KEY, timeoutMs })).toThrow(TypeError);
  });

  it("a time limit of a wait that is no number: the ask is not made", async () => {
    for (const timeoutMs of [Number.NaN, "600" as unknown as number]) {
      const { beepy, requests } = scripted([[201, { id: ASK_ID, status: "pending" }]]);
      expect(await caught(beepy.asks.createAndWait(QUESTION, { timeoutMs }))).toBeInstanceOf(
        TypeError,
      );
      expect(await caught(beepy.asks.waitForAnswer(ASK_ID, { timeoutMs }))).toBeInstanceOf(
        TypeError,
      );
      expect(requests).toHaveLength(0);
    }
  });

  it("bytes, anywhere in a body, and a body JSON cannot hold", async () => {
    const circle: Record<string, unknown> = {};
    circle.self = circle;
    for (const body of [
      Buffer.from("log"),
      new Uint8Array(3),
      new ArrayBuffer(3),
      { build: new Uint8Array(3) },
      circle,
      { n: 1n },
    ]) {
      const { beepy, requests } = scripted([[201, {}]]);
      expect(await caught(beepy.posts.create({ ...POST, body: body as never }))).toBeInstanceOf(
        TypeError,
      );
      const end = { result: "succeeded", body: body as never } as const;
      expect(await caught(beepy.runs.end("r", end))).toBeInstanceOf(TypeError);
      expect(requests).toHaveLength(0);
    }
  });
});

describe("a time limit that works", () => {
  it("may be long, endless or hold parts of a millisecond", async () => {
    for (const timeoutMs of [1_500.5, 30 * 86_400_000, Number.POSITIVE_INFINITY]) {
      const { beepy, slept } = scripted(
        [
          [200, { id: ASK_ID, status: "pending", retry_after_s: 1 }],
          [200, { id: ASK_ID, status: "answered" }],
        ],
        { timeoutMs },
      );
      expect((await beepy.asks.waitForAnswer(ASK_ID, { timeoutMs })).end).toBe("answered");
      expect(slept).toEqual([1_000]);
    }
  });

  it("does not fire at once when it is longer than a timer can be", async () => {
    const controller = new AbortController();
    let woke = false;
    const sleeping = defaultSleep(30 * 86_400_000, controller.signal).then(() => {
      woke = true;
    });
    await defaultSleep(20);
    expect(woke).toBe(false);
    controller.abort();
    await sleeping;
  });
});

describe("channels.list", () => {
  it("sends exactly the filters of an object, and as before without one", async () => {
    const { beepy, requests } = scripted([[200, { data: [], next_cursor: null }]]);
    await beepy.channels.list({});
    await beepy.channels.list({ type: "api", limit: 2, cursor: "a+b==" });
    await beepy.channels.list({ limit: 5, cursor: null });
    await beepy.channels.list();
    await beepy.channels.list("next");
    expect(requests.map((r) => Object.fromEntries(new URL(r.url).searchParams))).toEqual([
      {},
      { type: "api", limit: "2", cursor: "a+b==" },
      { limit: "5" },
      { type: "api", limit: "100" },
      { type: "api", limit: "100", cursor: "next" },
    ]);
  });
});
