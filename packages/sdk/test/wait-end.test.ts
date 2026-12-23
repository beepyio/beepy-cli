// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import type { Ask } from "../src/index.js";
import { ASK_ID, caught, scripted, type Answer } from "./helpers.js";

const pending = (over: Record<string, unknown> = {}): Answer => [
  200,
  { id: ASK_ID, status: "pending", retry_after_s: 5, ...over },
];
const PENDING = { id: ASK_ID, status: "pending" } as Ask;
const DOWN: Answer = [503, { code: "service_unavailable", title: "Try again." }];
/** A fetch that never answers and ends only with its signal. */
const silent = (heard: Request[]) => (request: Request) =>
  new Promise<Response>((_done, fail) => {
    heard.push(request);
    request.signal.addEventListener("abort", () => {
      fail(request.signal.reason as Error);
    });
  });

describe("the read at the time limit", () => {
  it("is one try, whatever the client's maxTries, and its error is thrown", async () => {
    for (const last of [DOWN, new TypeError("fetch failed")]) {
      const { beepy, requests } = scripted([pending(), last], { maxTries: 3 });
      await expect(beepy.asks.waitForAnswer(ASK_ID, { timeoutMs: 2_000 })).rejects.toThrow();
      expect(requests).toHaveLength(2);
    }
  });

  it("is tried again when the wait itself asks for it", async () => {
    const heard: number[] = [];
    const { beepy } = scripted([pending(), DOWN, pending({ status: "answered" })]);
    const result = await beepy.asks.waitForAnswer(ASK_ID, {
      timeoutMs: 2_000,
      maxTries: 2,
      onRetry: (_error, _waitS, nextTry) => heard.push(nextTry),
    });
    expect(result.end).toBe("answered");
    expect(heard).toEqual([2]);
  });

  it("lasts 10 s at most, all its tries together, when the API is silent", async () => {
    const heard: Request[] = [];
    const { beepy } = scripted([], { fetch: silent(heard), now: () => Date.now() });
    const started = Date.now();
    const call = beepy.asks.waitForAnswer(ASK_ID, { timeoutMs: 50, maxTries: 3 });
    expect(await caught(call)).toMatchObject({ reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(11_500);
    expect(heard).toHaveLength(2);
  }, 60_000);

  it("ends with the caller's signal: aborted, with the ask as last seen", async () => {
    const heard: Request[] = [];
    const { beepy } = scripted([], { fetch: silent(heard), now: () => Date.now() });
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 200);
    const started = Date.now();
    const o = { timeoutMs: 50, signal: controller.signal };
    expect(await beepy.asks.waitForAnswer(PENDING, o)).toEqual({ ask: PENDING, end: "aborted" });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(heard).toHaveLength(2);
  }, 60_000);
});

describe("the pause of a wait", () => {
  it("is 1 s when the API names 0 seconds or less", async () => {
    const { beepy, slept } = scripted([
      pending({ retry_after_s: 0 }),
      pending({ retry_after_s: -3 }),
      pending({ status: "answered" }),
    ]);
    expect((await beepy.asks.waitForAnswer(ASK_ID)).end).toBe("answered");
    expect(slept).toEqual([1_000, 1_000]);
  });

  it("ends at the time limit when Retry-After is very long", async () => {
    const [status, body] = pending({ retry_after_s: null });
    const { beepy, slept } = scripted([
      [status, body, { "Retry-After": "9".repeat(400) }],
      pending({ status: "answered" }),
    ]);
    expect((await beepy.asks.waitForAnswer(ASK_ID, { timeoutMs: 12_000 })).end).toBe("answered");
    expect(slept).toEqual([12_000]);
  });

  it("is kept when progressEveryMs is 0", async () => {
    const { beepy, slept } = scripted([pending(), pending({ status: "answered" })]);
    await beepy.asks.waitForAnswer(ASK_ID, { progressEveryMs: 0 });
    expect(slept).toEqual([5_000]);
  });
});

describe("a fetch of the caller's own that never ends, whatever its signal", () => {
  const deaf = () => new Promise<Response>(() => undefined);
  const calls = (o: Partial<Parameters<typeof scripted>[1]> = {}) =>
    scripted([], { fetch: deaf, now: () => Date.now(), timeoutMs: 100, maxTries: 1, ...o }).beepy;

  it("ends with the time limit of the call", async () => {
    const beepy = calls();
    for (const call of [beepy.key.get(), beepy.posts.create({ title: "x" })]) {
      expect(await caught(call)).toMatchObject({ reason: "timeout" });
    }
  });

  it("ends with the time limit of the wait", async () => {
    const wait = calls().asks.waitForAnswer(ASK_ID, { timeoutMs: 100, maxTries: 3 });
    expect(await caught(wait)).toMatchObject({ reason: "timeout" });
  });

  it("ends with the caller's signal, and leaves no listener on it", async () => {
    const controller = new AbortController();
    const { signal } = controller;
    let listeners = 0;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = (...a: Parameters<typeof add>) => {
      listeners += 1;
      add(...a);
    };
    signal.removeEventListener = (...a: Parameters<typeof remove>) => {
      listeners -= 1;
      remove(...a);
    };
    await caught(calls().key.get({ signal }));
    expect(listeners).toBe(0);
    const call = caught(calls({ timeoutMs: 60_000 }).key.get({ signal }));
    controller.abort();
    expect(await call).toMatchObject({ reason: "aborted" });
  });
});
