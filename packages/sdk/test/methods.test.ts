// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { BeepyApiError, type Beepy } from "../src/index.js";
import { ASK_ID, caught, scripted, type Answer } from "./helpers.js";

const POST_ID = "0193f0a9-2222-7aaa-8bbb-000000000001";
const RUN_KEY = "deploy:api/8841";
const RUN_PATH = "/v1/runs/deploy%3Aapi%2F8841";
const HTML = "<html><body>Sign in to the network</body></html>";
const UNAVAILABLE: Answer = [503, { code: "service_unavailable", title: "Try again." }];

const pathOf = (request: Request | undefined) => {
  const url = new URL(request?.url ?? "");
  return url.pathname + url.search;
};

describe("a read of one object", () => {
  const reads: [string, string, (b: Beepy) => Promise<unknown>][] = [
    ["posts.get", `/v1/posts/${POST_ID}`, (b) => b.posts.get(POST_ID)],
    ["runs.get", RUN_PATH, (b) => b.runs.get(RUN_KEY)],
    ["channels.get", "/v1/channels/c1", (b) => b.channels.get("c1")],
  ];

  it.each(reads)("%s returns the object, after a second try too", async (_name, path, call) => {
    const body = { id: "x1", title: "Deploy", new_field: { a: 1 } };
    const { beepy, requests, slept } = scripted([UNAVAILABLE, [200, body]]);
    expect(await call(beepy)).toEqual(body);
    expect(requests.map((r) => [r.method, pathOf(r)])).toEqual([
      ["GET", path],
      ["GET", path],
    ]);
    expect(requests[0]?.headers.has("Idempotency-Key")).toBe(false);
    expect(slept).toEqual([1000]);
  });

  it.each(reads)("%s: what is not the API's object is a final error", async (_n, _p, call) => {
    for (const body of [HTML, [], { id: 7 }]) {
      const { beepy, requests } = scripted([[200, body]]);
      expect(await caught(call(beepy))).toMatchObject({ code: "http_200", problem: null });
      expect(requests).toHaveLength(1);
    }
  });
});

describe("a list", () => {
  it("posts.list sends every filter it is given, a tag once for each", async () => {
    const page = { data: [{ id: POST_ID, title: "A" }], next_cursor: "n1" };
    const { beepy, requests } = scripted([[200, page]]);
    const got = await beepy.posts.list({
      channel_id: "c1",
      status: "open",
      sender: "self",
      collapse_key: "deploy:api",
      tag: ["deploy", "a&b"],
      tone: "success",
      limit: 2,
      cursor: "bmV3+MTc5/w==",
    });
    expect(got).toEqual(page);
    const query = new URL(requests[0]?.url ?? "").searchParams;
    expect([...query]).toEqual([
      ["channel_id", "c1"],
      ["status", "open"],
      ["sender", "self"],
      ["collapse_key", "deploy:api"],
      ["tag", "deploy"],
      ["tag", "a&b"],
      ["tone", "success"],
      ["limit", "2"],
      ["cursor", "bmV3+MTc5/w=="],
    ]);
  });

  it("asks.list sends its filters", async () => {
    const { beepy, requests } = scripted([[200, { data: [], next_cursor: null }]]);
    expect(await beepy.asks.list({ ref: "pr-7", status: "pending" })).toEqual({
      data: [],
      next_cursor: null,
    });
    expect(pathOf(requests[0])).toBe("/v1/asks?ref=pr-7&status=pending");
  });

  it("sends nothing that is not given, and takes the cursor of a last page", async () => {
    for (const query of [undefined, {}, { cursor: null }, { limit: undefined, tag: [] }]) {
      const { beepy, requests } = scripted([[200, { data: [], next_cursor: null }]]);
      await beepy.posts.list(query as Parameters<Beepy["posts"]["list"]>[0]);
      await beepy.asks.list(query as Parameters<Beepy["asks"]["list"]>[0]);
      expect(requests.map(pathOf)).toEqual(["/v1/posts", "/v1/asks"]);
    }
  });

  it("refuses filters that are no object: a cursor alone would be lost", async () => {
    for (const query of ["bmV3", 5, null, ["a"]] as unknown as Record<string, string>[]) {
      const { beepy, requests } = scripted([[200, { data: [], next_cursor: null }]]);
      expect(await caught(beepy.posts.list(query))).toBeInstanceOf(TypeError);
      expect(await caught(beepy.asks.list(query))).toBeInstanceOf(TypeError);
      expect(requests).toHaveLength(0);
    }
  });

  it("with an entry that is null or of another type is a final error", async () => {
    for (const data of [[null], ["a"], [{ id: 5 }], {}]) {
      const { beepy, requests } = scripted([[200, { data, next_cursor: null }]]);
      expect(await caught(beepy.posts.list())).toMatchObject({ code: "http_200" });
      expect(await caught(beepy.asks.list())).toMatchObject({ code: "http_200" });
      expect(requests).toHaveLength(2);
    }
  });
});

describe("posts.retract", () => {
  it("is a DELETE without a key, done on 204, and safe to try again", async () => {
    const { beepy, requests } = scripted([new TypeError("fetch failed"), [204, null]]);
    await expect(beepy.posts.retract(POST_ID)).resolves.toBeUndefined();
    expect(requests.map((r) => [r.method, pathOf(r)])).toEqual([
      ["DELETE", `/v1/posts/${POST_ID}`],
      ["DELETE", `/v1/posts/${POST_ID}`],
    ]);
    expect(requests[1]?.headers.has("Idempotency-Key")).toBe(false);
  });

  it("is not done on any other 2xx", async () => {
    const answers: Answer[] = [
      [200, HTML],
      [200, { message: "Service is starting" }],
      [202, null],
    ];
    for (const answer of answers) {
      const { beepy, requests } = scripted([answer]);
      const error = await caught(beepy.posts.retract(POST_ID));
      expect(error).toBeInstanceOf(BeepyApiError);
      expect(error).toMatchObject({ code: `http_${String(answer[0])}`, problem: null });
      expect(requests).toHaveLength(1);
    }
  });
});

describe("asks.cancel", () => {
  const cancelled = { id: ASK_ID, title: "Ship it?", status: "cancelled" };

  it("returns the ask, its ID in any case", async () => {
    for (const id of [ASK_ID, ASK_ID.toUpperCase()]) {
      const { beepy, requests } = scripted([[200, { ...cancelled, id }]]);
      expect(await beepy.asks.cancel(ASK_ID)).toEqual({ ...cancelled, id });
      expect([requests[0]?.method, pathOf(requests[0])]).toEqual(["DELETE", `/v1/asks/${ASK_ID}`]);
      expect(requests[0]?.headers.has("Idempotency-Key")).toBe(false);
    }
  });

  it("another ask, or one without an ID or status, is a final error", async () => {
    for (const over of [{ id: POST_ID }, { id: null }, { id: undefined }, { status: null }]) {
      const { beepy, requests } = scripted([[200, { ...cancelled, ...over }]]);
      expect(await caught(beepy.asks.cancel(ASK_ID))).toMatchObject({ code: "http_200" });
      expect(requests).toHaveLength(1);
    }
  });

  it("an answered ask is a final 409 with the ask in the problem", async () => {
    const ask = { id: POST_ID, status: "answered" };
    const body = { code: "ask_already_answered", title: "The ask is already answered.", ask };
    const { beepy, requests } = scripted([[409, body]]);
    const error = await caught(beepy.asks.cancel(ASK_ID));
    expect(error).toMatchObject({ code: "ask_already_answered", problem: { ask } });
    expect(requests).toHaveLength(1);
  });
});

describe("runs.update", () => {
  it("sends the fields, a progress of 0 too, and is done on 202", async () => {
    const update = { step_index: 1, step_label: "Build", progress: 0 };
    const { beepy, requests } = scripted([[202, { run_id: "r1", seq: 2 }]]);
    await expect(beepy.runs.update(RUN_KEY, update)).resolves.toBeUndefined();
    expect([requests[0]?.method, pathOf(requests[0])]).toEqual(["PATCH", RUN_PATH]);
    expect(await requests[0]?.json()).toEqual(update);
    expect(requests[0]?.headers.has("Idempotency-Key")).toBe(false);
  });

  it("is not done on any other 2xx", async () => {
    const answers: Answer[] = [
      [200, HTML],
      [200, { run_id: "r1", seq: 2 }],
      [204, null],
    ];
    for (const answer of answers) {
      const { beepy, requests } = scripted([answer]);
      const error = await caught(beepy.runs.update(RUN_KEY, { progress: 40 }));
      expect(error).toMatchObject({ code: `http_${String(answer[0])}`, problem: null });
      expect(requests).toHaveLength(1);
    }
  });

  it("refuses an update that is no object", async () => {
    for (const update of [undefined, null, 40, "40"] as unknown as { progress: number }[]) {
      const { beepy, requests } = scripted([[202, null]]);
      expect(await caught(beepy.runs.update(RUN_KEY, update))).toBeInstanceOf(TypeError);
      expect(requests).toHaveLength(0);
    }
  });
});

describe("the signal of the caller", () => {
  const calls: [string, (b: Beepy, signal: AbortSignal) => Promise<unknown>][] = [
    ["posts.get", (b, signal) => b.posts.get(POST_ID, { signal })],
    ["posts.list", (b, signal) => b.posts.list({}, { signal })],
    ["posts.retract", (b, signal) => b.posts.retract(POST_ID, { signal })],
    ["asks.list", (b, signal) => b.asks.list({}, { signal })],
    ["asks.cancel", (b, signal) => b.asks.cancel(ASK_ID, { signal })],
    ["runs.get", (b, signal) => b.runs.get(RUN_KEY, { signal })],
    ["runs.update", (b, signal) => b.runs.update(RUN_KEY, {}, { signal })],
    ["channels.get", (b, signal) => b.channels.get("c1", { signal })],
    ["request", (b, signal) => b.request("GET", "/v1/key", { signal })],
  ];
  it.each(calls)("ends %s without another try", async (_name, call) => {
    const stop = new AbortController();
    const { beepy, requests } = scripted([], {
      fetch: () => {
        stop.abort();
        return new Promise<Response>(() => undefined);
      },
    });
    expect(await caught(call(beepy, stop.signal))).toMatchObject({ reason: "aborted" });
    expect(requests).toHaveLength(0);
  });
});
