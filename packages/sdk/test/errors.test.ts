// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { createServer, type AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { BeepyApiError, BeepyNetworkError, networkReason, toBeepyApiError } from "../src/index.js";

const problem = (code: string, extra: Record<string, unknown> = {}) => ({
  type: `https://docs.beepy.io/errors/${code}`,
  title: "Something went wrong",
  status: 429,
  code,
  ...extra,
});

describe("BeepyApiError", () => {
  it("carries the problem code, the request ID and Retry-After", () => {
    const response = new Response(null, {
      status: 429,
      headers: { "X-Request-Id": "req-1", "Retry-After": "4" },
    });
    const error = toBeepyApiError(response, problem("rate_limited"));
    expect(error).toBeInstanceOf(BeepyApiError);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("BeepyApiError");
    expect(error.status).toBe(429);
    expect(error.code).toBe("rate_limited");
    expect(error.message).toBe("rate_limited");
    expect(error.requestId).toBe("req-1");
    expect(error.retryAfterS).toBe(4);
  });

  it("falls back to the problem's own fields without headers", () => {
    const error = toBeepyApiError(
      new Response(null, { status: 503 }),
      problem("service_unavailable", { request_id: "req-2", retry_after_s: 3 }),
    );
    expect(error.requestId).toBe("req-2");
    expect(error.retryAfterS).toBe(3);
  });

  it("names a bare HTTP status when the body is not a problem", () => {
    const error = toBeepyApiError(new Response(null, { status: 502 }), "Bad gateway");
    expect(error.problem).toBeNull();
    expect(error.code).toBe("http_502");
    expect(error.requestId).toBeNull();
    expect(error.retryAfterS).toBeNull();
  });
});

describe("networkReason", () => {
  it("prefers the system error code, then timeout, then the message", () => {
    const refused = new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    expect(networkReason(refused)).toBe("ECONNREFUSED");
    expect(networkReason(new DOMException("late", "TimeoutError"))).toBe("timeout");
    expect(networkReason(new Error("socket hang up"))).toBe("socket hang up");
    expect(networkReason("odd")).toBe("odd");
  });

  it("reads a refused loopback (AggregateError cause) and Bun's own code", () => {
    const all = Object.assign(new AggregateError([{ code: "ECONNREFUSED" }, {}], ""), {});
    expect(networkReason(new TypeError("fetch failed", { cause: all }))).toBe("ECONNREFUSED");
    const bun = Object.assign(new TypeError("Unable to connect"), { code: "ECONNREFUSED" });
    expect(networkReason(bun)).toBe("ECONNREFUSED");
    expect(networkReason(new TypeError("fetch failed", { cause: { message: "x" } }))).toBe(
      "fetch failed",
    );
    const blocked = new TypeError("fetch failed", { cause: new Error("bad port") });
    expect(networkReason(blocked)).toBe("bad port");
    // undici's catch-all code names no reason: the message does (an HTTP proxy's own 407); with no message, the code.
    const proxy407 = Object.assign(new Error("Proxy Authentication Required (407)"), {
      code: "UND_ERR_INVALID_ARG",
    });
    expect(networkReason(new TypeError("fetch failed", { cause: proxy407 }))).toBe(
      "Proxy Authentication Required (407)",
    );
    const bare = Object.assign(new Error(""), { code: "UND_ERR_INVALID_ARG" });
    expect(networkReason(new TypeError("fetch failed", { cause: bare }))).toBe(
      "UND_ERR_INVALID_ARG",
    );
    const error = new BeepyNetworkError("https://api.beepy.io", "ENOTFOUND");
    expect(error.name).toBe("BeepyNetworkError");
    expect(error.url).toBe("https://api.beepy.io");
    expect(error.reason).toBe("ENOTFOUND");
  });
});

describe("networkReason on a request that could not be built", () => {
  it("never passes on a text that may quote a header", () => {
    // Node's own text, made by Node; then the one Bun uses.
    let node: unknown;
    try {
      new Headers().set("Authorization", "Bearer bpy_live_FAKEFAKEFAKEFAKE1234\nsecond-line");
    } catch (error) {
      node = error;
    }
    expect((node as Error).message).toContain("FAKEFAKE");
    expect(networkReason(node)).toBe("the request could not be built");
    expect(networkReason(new TypeError("Header 'authorization' has invalid value"))).toBe(
      "the request could not be built",
    );
  });

  it("keeps what fetch says when there was no answer", () => {
    for (const text of ["fetch failed", "Failed to fetch", "Load failed"])
      expect(networkReason(new TypeError(text))).toBe(text);
  });
});

describe("networkReason on a real unreachable address", () => {
  it("names the system code under Node's bare fetch failed", async () => {
    const server = createServer();
    await new Promise<void>((done) => {
      server.listen(0, "127.0.0.1", done);
    });
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((done) => {
      server.close(() => {
        done();
      });
    });
    const failure: unknown = await fetch(`http://127.0.0.1:${String(port)}/v1/key`).catch(
      (error: unknown) => error,
    );
    expect(networkReason(failure)).toBe("ECONNREFUSED");
  });
});
