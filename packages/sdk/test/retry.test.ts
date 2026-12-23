// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import {
  BeepyApiError,
  BeepyNetworkError,
  defaultSleep,
  MAX_TRIES,
  retryDelayS,
  withRetries,
  type Problem,
} from "../src/index.js";

const apiError = (status: number, code: Problem["code"], retryAfterS: number | null = null) =>
  new BeepyApiError(
    status,
    { type: "about:blank", title: "x", status, code, request_id: "r" },
    null,
    retryAfterS,
  );

describe("retryDelayS", () => {
  it("retries network errors, 5xx, rate limits and a key still in progress", () => {
    expect(retryDelayS(new BeepyNetworkError("https://api.beepy.io", "timeout"), 1)).toBe(1);
    expect(retryDelayS(new BeepyNetworkError("https://api.beepy.io", "ECONNRESET"), 2)).toBe(2);
    expect(retryDelayS(apiError(502, "internal_error"), 1)).toBe(1);
    expect(retryDelayS(apiError(503, "service_unavailable", 3), 1)).toBe(3);
    expect(retryDelayS(apiError(429, "rate_limited", 4), 1)).toBe(4);
    expect(retryDelayS(apiError(409, "idempotency_in_progress"), 1)).toBe(1);
  });

  it("treats a long Retry-After, a pause, a quota and other errors as final", () => {
    expect(retryDelayS(apiError(429, "rate_limited", 30), 1)).toBeNull();
    expect(retryDelayS(apiError(503, "feature_paused", 2), 1)).toBeNull();
    expect(retryDelayS(apiError(429, "limit_exceeded", 2), 1)).toBeNull();
    expect(retryDelayS(apiError(422, "validation_failed"), 1)).toBeNull();
    expect(retryDelayS(new Error("bug"), 1)).toBeNull();
  });
});

describe("withRetries", () => {
  it(`stops after ${String(MAX_TRIES)} tries and waits as told`, async () => {
    const slept: number[] = [];
    const heard: [number, number][] = [];
    let calls = 0;
    const failing = () => {
      calls += 1;
      return Promise.reject(apiError(503, "service_unavailable", 2));
    };
    await expect(
      withRetries(failing, {
        sleep: (ms) => {
          slept.push(ms);
          return Promise.resolve();
        },
        onRetry: (_error, waitS, nextTry) => heard.push([waitS, nextTry]),
      }),
    ).rejects.toBeInstanceOf(BeepyApiError);
    expect(calls).toBe(MAX_TRIES);
    expect(slept).toEqual([2000, 2000]);
    expect(heard).toEqual([
      [2, 2],
      [2, 3],
    ]);
  });

  it("returns the first success and never retries with maxTries 1", async () => {
    let calls = 0;
    const flaky = () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new BeepyNetworkError("https://api.beepy.io", "timeout"))
        : Promise.resolve("ok");
    };
    const sleep = () => Promise.resolve();
    await expect(withRetries(flaky, { sleep })).resolves.toBe("ok");
    calls = 0;
    await expect(withRetries(flaky, { sleep, maxTries: 1 })).rejects.toBeInstanceOf(
      BeepyNetworkError,
    );
    expect(calls).toBe(1);
  });
});

describe("defaultSleep", () => {
  it("wakes at once when its signal aborts", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const sleeping = defaultSleep(60_000, controller.signal);
    controller.abort();
    await sleeping;
    await defaultSleep(60_000, controller.signal);
    await defaultSleep(1);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
