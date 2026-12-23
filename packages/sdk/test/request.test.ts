// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { BeepyApiError, BeepyNetworkError, createBeepy, type RawRequest } from "../src/index.js";
import { API_KEY, caught, scripted, withServer, type Answer } from "./helpers.js";

const LINKS = "/v1/connect/links";
const FAILED: Answer = [500, { code: "internal_error", title: "Something went wrong." }];

describe("beepy.request", () => {
  it("reads with the key and the query, and returns status, headers and JSON", async () => {
    const { beepy, requests } = scripted([[200, { data: [1] }, { "X-Request-Id": "req_1" }]]);
    const got = await beepy.request("GET", "/v1/posts/p1/delivery", {
      query: {
        limit: 2,
        cursor: "a+b/w==",
        tag: ["x", "y"],
        all: true,
        none: null,
        off: undefined,
      },
    });
    expect(got.status).toBe(200);
    expect(got.headers["x-request-id"]).toBe("req_1");
    expect(got.json).toEqual({ data: [1] });
    const url = new URL(requests[0]?.url ?? "");
    expect(url.pathname).toBe("/v1/posts/p1/delivery");
    expect([...url.searchParams]).toEqual([
      ["limit", "2"],
      ["cursor", "a+b/w=="],
      ["tag", "x"],
      ["tag", "y"],
      ["all", "true"],
    ]);
    expect(requests[0]?.headers.get("Authorization")).toBe(`Bearer ${API_KEY}`);
    expect(requests[0]?.headers.has("Content-Type")).toBe(false);
    expect(requests[0]?.headers.has("Idempotency-Key")).toBe(false);
  });

  it("encodes the names of a query too", async () => {
    const { beepy, requests } = scripted([[200, {}]]);
    await beepy.request("GET", "/v1/posts", { query: { "a&b=c#": "1" } });
    expect([...new URL(requests[0]?.url ?? "").searchParams]).toEqual([["a&b=c#", "1"]]);
  });

  it("has every header name in small letters, one that came twice joined", async () => {
    await withServer(
      (_req, res) => {
        res.setHeader("X-Two", ["a", "b"]);
        res.setHeader("Set-Cookie", ["c=1", "d=2"]);
        res.end("{}");
      },
      async (baseUrl) => {
        const { headers } = await createBeepy({ apiKey: API_KEY, baseUrl }).request("GET", "/v1/x");
        expect(headers).toMatchObject({ "x-two": "a, b", "set-cookie": "c=1, d=2" });
      },
    );
  });

  it("gives any JSON back, and null for an answer without a body", async () => {
    const answers: [Answer, unknown][] = [
      [
        [200, [1, null]],
        [1, null],
      ],
      [[200, "0"], 0],
      [[200, "null"], null],
      [[204, null], null],
      [[202, null], null],
    ];
    for (const [answer, json] of answers) {
      const { beepy } = scripted([answer]);
      expect(await beepy.request("GET", "/v1/x")).toMatchObject({ status: answer[0], json });
    }
  });

  it("a 2xx that is not JSON is a final API error", async () => {
    for (const body of ["<html></html>", " "]) {
      const { beepy, requests } = scripted([[200, body]]);
      const error = await caught(beepy.request("GET", "/v1/x"));
      expect(error).toBeInstanceOf(BeepyApiError);
      expect(error).toMatchObject({ code: "http_200", problem: null });
      expect(requests).toHaveLength(1);
    }
  });

  it("an error of the API and a redirect are those of every other call", async () => {
    const problem = { code: "not_found", title: "There is no such post." };
    const missing = scripted([[404, problem, { "X-Request-Id": "req_2" }]]);
    expect(await caught(missing.beepy.request("GET", "/v1/x"))).toMatchObject({
      code: "not_found",
      requestId: "req_2",
      problem,
    });
    const moved = scripted([[302, null, { Location: "https://example.com" }]]);
    const error = await caught(moved.beepy.request("GET", "/v1/x"));
    expect(error).toBeInstanceOf(BeepyNetworkError);
    expect(error).toMatchObject({ reason: "redirect" });
  });

  it("tries a GET and a DELETE again, any other method only with a key", async () => {
    const tries = async (method: string, o?: RawRequest) => {
      const { beepy, requests } = scripted([FAILED, [200, {}]]);
      await caught(beepy.request(method, LINKS, o));
      const keys = requests.map((r) => r.headers.get("Idempotency-Key"));
      return keys;
    };
    expect(await tries("GET")).toEqual([null, null]);
    expect(await tries("DELETE")).toEqual([null, null]);
    for (const method of ["POST", "PATCH", "PUT", "HEAD", "OPTIONS"])
      expect(await tries(method)).toEqual([null]);
    expect(await tries("POST", { idempotencyKey: "link:1" })).toEqual(["link:1", "link:1"]);
  });

  it("sends the body as JSON, the same on each try", async () => {
    for (const json of [{ a: "é" }, [1, 2], "text", 0, false]) {
      const { beepy, requests } = scripted([FAILED, [201, {}]]);
      await beepy.request("POST", LINKS, { json, idempotencyKey: "k" });
      expect(requests[0]?.headers.get("Content-Type")).toBe("application/json");
      expect(await Promise.all(requests.map((r) => r.json()))).toEqual([json, json]);
    }
    for (const json of [undefined, null]) {
      const { beepy, requests } = scripted([[200, {}]]);
      await beepy.request("POST", LINKS, { json });
      expect(await requests[0]?.text()).toBe("");
      expect(requests[0]?.headers.has("Content-Type")).toBe(false);
    }
  });

  it("sends a path that is encoded already as it is", async () => {
    const paths = ["/v1/runs/deploy%3Aapi%2Fv2..4", "/v1/a/{post_id}/...", "/v1/"];
    for (const path of paths) {
      const { beepy, requests } = scripted([[200, {}]]);
      await beepy.request("GET", path);
      const sent = new URL(requests[0]?.url ?? "").pathname;
      expect(sent.replaceAll("%7B", "{").replaceAll("%7D", "}")).toBe(path);
    }
  });

  it("goes through a middleware of the client underneath", async () => {
    const { beepy, requests } = scripted([[200, {}]]);
    beepy.client.use({
      onRequest({ request }) {
        request.headers.set("X-Trace", "t1");
      },
    });
    await beepy.request("GET", "/v1/key");
    expect(requests[0]?.headers.get("X-Trace")).toBe("t1");
  });
});

describe("what beepy.request refuses before any request", () => {
  const refused = async (method: unknown, path: unknown, o?: unknown) => {
    const { beepy, requests } = scripted([[200, {}]]);
    const error = await caught(beepy.request(method as string, path as string, o as RawRequest));
    expect(error, JSON.stringify([method, path])).toBeInstanceOf(TypeError);
    expect(requests).toHaveLength(0);
    return (error as TypeError).message;
  };

  it("a path that is not below /v1/, or could be read as another", async () => {
    const paths = [
      ...["", "/key", "v1/key", "/v1", "@example.com/v1/key", "https://example.com/v1/key"],
      ...["/v1/posts?limit=2", "/v1/posts#top", "/v1/posts\\..\\key", "/v1/posts /x"],
      ...["/v1/key\r\nx-other: 1", "/v1/\tkey", "/v1/posts/é", "/v1/a\u007f"],
      ...["/v1/../key", "/v1/posts/.", "/v1/..", "/v1/%2e%2e/key", "/v1/%2E./key", "/v1/.%2e"],
      ...[undefined, null, 5, ["/v1/key"], new URL("https://example.com/v1/key")],
    ];
    for (const path of paths) await refused("GET", path);
  });

  it("a method that is not in capital letters, or one fetch cannot send", async () => {
    for (const method of ["", "get", "GET /v1/posts", "GET\n", undefined, 5, ["GET"]])
      await refused(method, "/v1/key");
    for (const method of ["CONNECT", "TRACE", "TRACK"]) await refused(method, "/v1/key");
  });

  it("a body that is no JSON, bytes, or one on a GET", async () => {
    const loop: Record<string, unknown> = {};
    loop.loop = loop;
    const bodies = [loop, 5n, () => 1, Symbol("a"), new Uint8Array(2), { a: Buffer.from("x") }];
    for (const json of bodies) await refused("POST", LINKS, { json });
    await refused("GET", LINKS, { json: {} });
    await refused("HEAD", LINKS, { json: {} });
  });

  it("a query, key or signal of a wrong kind, never quoted", async () => {
    for (const query of ["limit=2", 5, ["a"]]) await refused("GET", "/v1/posts", { query });
    await refused("GET", "/v1/posts", { query: { a: "\ud800" } });
    for (const query of [{ a: { b: 1 } }, { a: [{}] }, { a: Symbol("s") }, { a: Number.NaN }])
      await refused("GET", "/v1/posts", { query });
    for (const idempotencyKey of ["", " ", "a\nb"])
      await refused("POST", LINKS, { idempotencyKey });
    expect(await refused("GET", "/v1/key", { signal: API_KEY })).not.toContain(API_KEY);
    expect(await refused("GET", `/v1/${API_KEY}?`)).not.toContain(API_KEY);
  });
});
