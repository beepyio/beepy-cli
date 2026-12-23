// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  approved,
  BeepyApiError,
  BeepyNetworkError,
  createBeepy,
  defaultSleep,
  retryDelayS,
  toBeepyApiError,
  withRetries,
} from "../src/index.js";
import { API_KEY, ASK_ID, caught, scripted, withServer } from "./helpers.js";

const POST = { title: "Deploy finished" };
const CREATED = { id: "0193f0a9-2222-7aaa-8bbb-000000000001", title: "Deploy finished" };
const problem = (over: Record<string, unknown>) => ({ title: "Something went wrong.", ...over });
const noSleep = () => Promise.resolve();

describe("a redirect", () => {
  it.each(["whole", "cut", "never"])(
    "fails at once with the reason redirect, its body %s",
    async (body) => {
      const hits = await withServer(
        (_req, res) => {
          res.writeHead(302, { Location: "http://127.0.0.1:1/", "Content-Length": "20" });
          if (body === "whole") res.end("x".repeat(20));
          else res.write("x");
          if (body === "cut") setTimeout(() => res.destroy(), 20);
        },
        async (baseUrl) => {
          const beepy = createBeepy({ apiKey: API_KEY, baseUrl, timeoutMs: 1_000, sleep: noSleep });
          for (const call of [
            () => beepy.asks.get(ASK_ID),
            () => beepy.posts.create(POST),
            () => beepy.key.revoke(),
            () => beepy.asks.waitForAnswer(ASK_ID, { timeoutMs: 1_000 }),
          ]) {
            const error = await caught(call());
            expect(error).toBeInstanceOf(BeepyNetworkError);
            expect(error).toMatchObject({ reason: "redirect" });
          }
        },
      );
      expect(hits).toBe(4);
    },
  );

  it("is one too when an own fetch hands the 3xx over", async () => {
    const { beepy, requests } = scripted([[307, null, { Location: "https://example.com" }]]);
    expect(await caught(beepy.key.get())).toMatchObject({ reason: "redirect" });
    expect(requests).toHaveLength(1);
  });
});

describe("timeoutMs", () => {
  const LIMIT_MS = 300;

  /** A server that never answers the first `slow` requests, and what the call and the clock say. */
  async function slowServer(slow: number, options: { maxTries?: number } = {}) {
    let outcome: unknown;
    let tookMs = 0;
    let seen = 0;
    const hits = await withServer(
      (_req, res) => {
        seen += 1;
        if (seen <= slow) return;
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify(CREATED));
      },
      async (baseUrl) => {
        const beepy = createBeepy({
          apiKey: API_KEY,
          baseUrl,
          timeoutMs: LIMIT_MS,
          sleep: noSleep,
          ...options,
        });
        const start = performance.now();
        outcome = await beepy.posts.create(POST).catch((error: unknown) => error);
        tookMs = performance.now() - start;
      },
    );
    return { hits, outcome, tookMs };
  }

  // Timers may fire a little early, so the lower bounds leave some room.
  it("is the limit of one try: a call of three tries can take three times as long", async () => {
    const { hits, outcome, tookMs } = await slowServer(3);
    expect(hits).toBe(3);
    expect(outcome).toBeInstanceOf(BeepyNetworkError);
    expect(outcome).toMatchObject({ reason: "timeout" });
    expect(tookMs).toBeGreaterThan(LIMIT_MS * 2.8);
  });

  it("starts again with each try, so a call can work after more than one limit", async () => {
    const { hits, outcome, tookMs } = await slowServer(2);
    expect(hits).toBe(3);
    expect(outcome).toMatchObject({ data: { id: CREATED.id } });
    expect(tookMs).toBeGreaterThan(LIMIT_MS * 1.8);
  });

  it("is the limit of the call when there is one try", async () => {
    const { hits, outcome } = await slowServer(1, { maxTries: 1 });
    expect(hits).toBe(1);
    expect(outcome).toMatchObject({ reason: "timeout" });
  });
});

describe("Retry-After", () => {
  const seconds = (value: string, inProblem?: unknown) =>
    toBeepyApiError(
      new Response(null, { status: 429, headers: { "Retry-After": value } }),
      problem({ code: "rate_limited", retry_after_s: inProblem }),
    ).retryAfterS;

  it("counts only when it is digits; else the problem's own number does", () => {
    expect(seconds("7")).toBe(7);
    expect(seconds("0")).toBe(0);
    expect(seconds("0002")).toBe(2);
    for (const other of ["", "1e1", "0x10", "-1", "1.0", "+3", "Wed, 21 Oct 2026 07:28:00 GMT"]) {
      expect(seconds(other)).toBeNull();
      expect(seconds(other, 4)).toBe(4);
    }
  });

  it("has no upper length: a very long one is never waited for", async () => {
    for (const digits of ["18446744073709551617", "9".repeat(400)]) {
      expect(seconds(digits)).toBe(Number.MAX_SAFE_INTEGER);
      const { beepy, requests } = scripted([
        [429, problem({ code: "rate_limited" }), { "Retry-After": digits }],
      ]);
      expect(await caught(beepy.posts.create(POST))).toMatchObject({ code: "rate_limited" });
      expect(requests).toHaveLength(1);
    }
  });
});

describe("a problem", () => {
  it("with an empty code is none: the code is http_<status> and the status decides", async () => {
    const final = scripted([[422, problem({ code: "" })]]);
    const error = await caught(final.beepy.posts.create(POST));
    expect(error).toMatchObject({ code: "http_422", message: "http_422", problem: null });
    expect(new BeepyApiError(422, problem({ code: "" }) as never, null).code).toBe("http_422");
    for (const status of [429, 503]) {
      const { beepy, requests } = scripted([
        [status, problem({ code: "" })],
        [201, CREATED],
      ]);
      expect((await beepy.posts.create(POST)).data.id).toBe(CREATED.id);
      expect(requests).toHaveLength(2);
    }
  });

  it("that is missing from a 429 (a gateway's own) is tried again with the same key", async () => {
    const { beepy, requests, slept } = scripted([
      [429, { message: "Too Many Requests" }],
      [201, CREATED],
    ]);
    await beepy.posts.create(POST);
    const keys = requests.map((r) => r.headers.get("Idempotency-Key"));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(slept).toEqual([1_000]);
    expect(retryDelayS(new BeepyApiError(429, null, null, 30), 1)).toBeNull();
  });

  it("keeps its code when other fields have a wrong type; those are passed over", async () => {
    const { beepy } = scripted([
      [
        409,
        problem({
          code: "conflict",
          status: 409,
          detail: { text: "later" },
          request_id: 7,
          errors: "none",
          limit: "many",
          ask: "answered",
          later: { new: true },
        }),
      ],
    ]);
    const error = (await caught(beepy.posts.resolve("p1"))) as BeepyApiError;
    expect(error.problem).toEqual(problem({ code: "conflict", status: 409, later: { new: true } }));
    expect(error.requestId).toBeNull();
    const wait = scripted([
      [429, problem({ code: "rate_limited", retry_after_s: "soon" })],
      [201, CREATED],
    ]);
    await wait.beepy.posts.create(POST);
    expect(wait.slept).toEqual([1_000]);
  });
});

describe("a 2xx that cannot be read", () => {
  it.each([
    ["a web page", "<html></html>"],
    ["nothing", null],
    ["a list", "[]"],
    ["null", "null"],
    ["a text", '"ok"'],
    ["cut JSON", '{"id":'],
  ])("is http_<status> and final: %s", async (_what, body) => {
    for (const call of ["key", "post"] as const) {
      const { beepy, requests } = scripted([[200, body, { "X-Request-Id": "req_1" }]]);
      const error = await caught(call === "key" ? beepy.key.get() : beepy.posts.create(POST));
      expect(error).toBeInstanceOf(BeepyApiError);
      expect(error).toMatchObject({ code: "http_200", problem: null, requestId: "req_1" });
      expect(requests).toHaveLength(1);
    }
  });

  it("is http_<status> and final when it cannot be unpacked or is larger than 32 MB", async () => {
    const big = gzipSync(Buffer.alloc(33 * 1024 * 1024, " "));
    for (const body of [Buffer.from("this is not gzip"), big]) {
      const hits = await withServer(
        (_req, res) => {
          res.writeHead(200, { "Content-Encoding": "gzip" });
          res.end(body);
        },
        async (baseUrl) => {
          const beepy = createBeepy({ apiKey: API_KEY, baseUrl, sleep: noSleep });
          expect(await caught(beepy.key.get())).toMatchObject({ status: 200, code: "http_200" });
        },
      );
      expect(hits).toBe(1);
    }
  });

  it("reads a packed answer, and tries again after one that was cut", async () => {
    let n = 0;
    const text = JSON.stringify({ ...CREATED, text: "é".repeat(100_000) });
    const hits = await withServer(
      (_req, res) => {
        n += 1;
        if (n === 1) {
          res.writeHead(200, { "Content-Length": "500" });
          res.write('{"id":');
          setTimeout(() => res.destroy(), 20);
        } else {
          res.writeHead(200, { "Content-Encoding": "gzip" });
          res.end(gzipSync(text));
        }
      },
      async (baseUrl) => {
        const beepy = createBeepy({ apiKey: API_KEY, baseUrl, sleep: noSleep });
        expect((await beepy.posts.create(POST)).data).toEqual(JSON.parse(text));
      },
    );
    expect(hits).toBe(2);
  });
});

describe("the key", () => {
  it("is taken out of the reason when an own fetch quotes it", async () => {
    const { beepy } = scripted([new Error(`refused header "Bearer ${API_KEY}"`)], { maxTries: 1 });
    const error = (await caught(beepy.key.get())) as BeepyNetworkError;
    expect(error.reason).toBe('refused header "Bearer <key>"');
    expect(JSON.stringify([error.message, error.stack, Object.entries(error)])).not.toContain(
      API_KEY,
    );
  });
});

describe("the caller's own abort", () => {
  it("ends the call at once, without another try, and the wait between two tries too", async () => {
    const before = scripted([[200, CREATED]]);
    const gone = AbortSignal.abort();
    expect(await caught(before.beepy.posts.create(POST, { signal: gone }))).toMatchObject({
      name: "BeepyNetworkError",
      reason: "aborted",
    });
    expect(before.requests).toHaveLength(0);

    const controller = new AbortController();
    const between = scripted([[503, null]], {
      sleep: defaultSleep,
      onRetry: () => {
        controller.abort();
      },
    });
    const started = Date.now();
    await caught(between.beepy.key.get({ signal: controller.signal }));
    expect(between.requests).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(900);
  });

  it("is heard by withRetries", async () => {
    let tries = 0;
    const action = () => {
      tries += 1;
      return Promise.reject(new BeepyNetworkError("https://api.beepy.io", "ECONNRESET"));
    };
    await caught(withRetries(action, { sleep: noSleep, signal: AbortSignal.abort() }));
    expect(tries).toBe(1);
  });
});

describe("the User-Agent", () => {
  it("names the runtime and its version behind the SDK", async () => {
    const { beepy, requests } = scripted([[200, {}]], { userAgent: "kit-example/1.0" });
    await beepy.key.get();
    const [major = "", minor = ""] = process.versions.node.split(".");
    expect(requests[0]?.headers.get("User-Agent")).toMatch(
      new RegExp(`^kit-example/1\\.0 beepy-sdk-ts/\\S+ node/${major}\\.${minor}$`),
    );
  });
});

describe("approved", () => {
  const ask = (over: Record<string, unknown> = {}) => ({
    id: ASK_ID,
    status: "answered",
    answer: { answers: { confirm: { options: ["approve"] } } },
    ...over,
  });
  it("is false, never a crash, on an answer it cannot read", () => {
    for (const value of [
      ask({ answer: { answers: null } }),
      ask({ answer: {} }),
      ask({ answer: "approve" }),
      ask({ answer: { answers: { confirm: null } } }),
      ask({ answer: { answers: { confirm: { options: "approve" } } } }),
      { end: "answered" },
      { end: "answered", ask: null },
      "approve",
      true,
    ]) {
      expect(approved(value as never)).toBe(false);
    }
  });
  it("still reads an ask that has a field named end", () => {
    expect(approved(ask({ end: "2026-12-09T14:43:12Z" }) as never)).toBe(true);
    expect(approved({ ask: ask(), end: "open" } as never)).toBe(false);
    // Another ask inside this one, whatever it is there for, is not this one's answer.
    const inside = { ask: ask(), end: "answered" };
    expect(approved(ask({ status: "pending", answer: null, ...inside }) as never)).toBe(false);
    expect(approved({ ask: ask(), end: "answered" } as never)).toBe(true);
  });
});
