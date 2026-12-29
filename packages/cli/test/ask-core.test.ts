// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Ask } from "@beepyio/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../src/core/api.js";
import { waitForAnswer } from "../src/core/ask-wait.js";
import { processRuntime } from "../src/core/runtime.js";
import { clock, duration, minutesLeft, timeOfDay } from "../src/ui/time.js";
import { fakeRuntime, json, LIVE_KEY } from "./helpers.js";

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

describe("time texts", () => {
  it.each([
    [0, "0s"],
    [40, "40s"],
    [72, "1m 12s"],
    [600, "10m"],
    [5_400, "1h 30m"],
    [3_661, "1h 1m"],
    [90_061, "1d 1h"],
  ])("duration(%d) = %s", (seconds, text) => {
    expect(duration(seconds)).toBe(text);
  });

  it("shows the time left as m:ss, or h:mm:ss past an hour", () => {
    expect(clock(588_000)).toBe("9:48");
    expect(clock(600_000)).toBe("10:00");
    expect(clock(3_725_000)).toBe("1:02:05");
    expect(clock(-5)).toBe("0:00");
    expect(minutesLeft(480_001)).toBe(9);
    expect(minutesLeft(10)).toBe(1);
  });

  it("names the day only when it is not today, and survives a TZ that Intl does not know", () => {
    const now = Date.parse("2026-12-09T10:00:00Z");
    const utc = { locale: "en-GB", timeZone: "UTC" };
    expect(timeOfDay("2026-12-09T14:52:00Z", now, utc)).toBe("14:52");
    expect(timeOfDay("2026-12-10T09:05:00Z", now, utc)).toBe("10 Dec, 09:05");
    expect(
      timeOfDay("2026-12-09T16:00:00Z", now, { locale: "en-GB", timeZone: "Asia/Tokyo" }),
    ).toBe("10 Dec, 01:00");
    expect(timeOfDay("not a date", now, utc)).toBeNull();
    expect(
      timeOfDay("2026-12-09T14:52:00Z", now, { locale: "en-GB", timeZone: ":/etc/localtime" }),
    ).toMatch(/\d\d:52$/);
  });
});

describe("the wait loop", () => {
  it("never calls again at once when a pending answer has no retry_after_s", async () => {
    let calls = 0;
    const slept: number[] = [];
    let now = 0;
    const { rt } = fakeRuntime({
      api: () => {
        calls += 1;
        return json(200, calls < 3 ? ask() : ask({ status: "expired" }));
      },
      now: () => now,
      sleep: (ms) => {
        slept.push(ms);
        now += ms;
        return Promise.resolve();
      },
    });
    const api = createApi(rt, "https://api.beepy.io", LIVE_KEY);
    const result = await waitForAnswer(api, ask(), {
      waitMs: 600_000,
      stop: new AbortController().signal,
    });
    expect(result.end).toBe("expired");
    expect(slept).toEqual([1_000, 1_000]);
  });

  it("ends a held call at the deadline, then reads the ask once", async () => {
    const paths: string[] = [];
    const { rt } = fakeRuntime({
      api: (request) => {
        const path = new URL(request.url).pathname;
        paths.push(path);
        if (path.endsWith("/wait")) {
          return new Promise<Response>((_resolve, reject) => {
            request.signal.addEventListener("abort", () => {
              reject(request.signal.reason as Error);
            });
          });
        }
        return json(200, ask());
      },
      now: () => 0,
    });
    const api = createApi(rt, "https://api.beepy.io", LIVE_KEY);
    const result = await waitForAnswer(api, ask(), {
      waitMs: 300,
      stop: new AbortController().signal,
    });
    expect(result.end).toBe("open");
    expect(paths).toEqual([`/v1/asks/${ASK_ID}/wait`, `/v1/asks/${ASK_ID}`]);
  });
});

describe("the process runtime", () => {
  it("wakes a sleep at once when its signal aborts", async () => {
    const rt = processRuntime();
    const controller = new AbortController();
    const started = Date.now();
    const sleeping = rt.sleep(60_000, controller.signal);
    controller.abort();
    await sleeping;
    await rt.sleep(5_000, controller.signal);
    await rt.sleep(1);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("adds a Ctrl-C handler and takes it away again", async () => {
    const rt = processRuntime();
    const before = process.listenerCount("SIGINT");
    const off = rt.onInterrupt(() => undefined);
    expect(process.listenerCount("SIGINT")).toBe(before + 1);
    await off();
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  describe("once Ctrl-C was pressed", () => {
    const press = () => {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      const exit = vi.spyOn(process, "exit").mockReturnValue(undefined as never);
      const before = process.listeners("SIGINT");
      const handler = vi.fn();
      const off = processRuntime().onInterrupt(handler);
      const added = () => process.listeners("SIGINT").filter((one) => !before.includes(one));
      const signal = () => {
        for (const listener of added()) listener("SIGINT");
      };
      signal();
      void off();
      return { exit, handler, added, signal };
    };
    afterEach(() => {
      vi.runAllTimers();
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("takes the copy that npm and npx pass on for the same press; a second press ends the process", () => {
      const { handler, added, signal } = press();
      // A listener is what keeps the process alive when the signal comes again.
      expect(added()).toHaveLength(1);
      signal();
      expect(handler).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(300);
      expect(added()).toEqual([]);
    });

    it("ends the process with 130 when something still holds it after 4 seconds", () => {
      const { exit } = press();
      vi.advanceTimersByTime(3_900);
      expect(exit).not.toHaveBeenCalled();
      vi.advanceTimersByTime(100);
      expect(exit).toHaveBeenCalledWith(130);
    });
  });
});
