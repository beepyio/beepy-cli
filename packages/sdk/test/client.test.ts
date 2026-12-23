// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  BeepyNetworkError,
  createBeepy,
  createBeepyClient,
  DEFAULT_BASE_URL,
  SDK_VERSION,
} from "../src/index.js";

const RUNTIME = `node/${/^\d+\.\d+/.exec(process.versions.node)?.[0] ?? ""}`;

function recordingFetch(body: unknown = {}) {
  const requests: Request[] = [];
  const fetch = (request: Request): Promise<Response> => {
    requests.push(request);
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  };
  return { requests, fetch };
}

describe("createBeepyClient", () => {
  it("calls the public API with the key as a Bearer token", async () => {
    const { requests, fetch } = recordingFetch({ id: "key-1" });
    const client = createBeepyClient({ apiKey: "bpy_test_example", fetch });

    const { data, error } = await client.GET("/v1/key");

    expect(error).toBeUndefined();
    expect(data).toEqual({ id: "key-1" });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.url).toBe(`${DEFAULT_BASE_URL}/v1/key`);
    expect(request?.headers.get("Authorization")).toBe("Bearer bpy_test_example");
    expect(request?.headers.get("User-Agent")).toBe(`beepy-sdk-ts/${SDK_VERSION} ${RUNTIME}`);
  });

  it("uses an own address without a trailing slash and puts the caller's product token first", async () => {
    const { requests, fetch } = recordingFetch();
    const client = createBeepyClient({
      apiKey: "  bpy_test_example  ",
      baseUrl: "http://localhost:8000/",
      userAgent: "beepy-cli/1.2.3",
      fetch,
    });

    await client.GET("/v1/key");

    const [request] = requests;
    expect(request?.url).toBe("http://localhost:8000/v1/key");
    expect(request?.headers.get("Authorization")).toBe("Bearer bpy_test_example");
    expect(request?.headers.get("User-Agent")).toBe(
      `beepy-cli/1.2.3 beepy-sdk-ts/${SDK_VERSION} ${RUNTIME}`,
    );
  });

  it("refuses an empty key", () => {
    expect(() => createBeepyClient({ apiKey: "   " })).toThrow(TypeError);
  });

  it("refuses a key a header cannot carry before any request, and never quotes it", () => {
    const { requests, fetch } = recordingFetch();
    const secret = "bpy_live_FAKEFAKEFAKEFAKE1234";
    for (const apiKey of [
      `${secret}\nsecond-line`,
      `${secret}\r\nX-Other: 1`,
      `${secret} ${secret}`,
      `${secret}\u0000`,
      `${secret}\u001b[2J`,
      `${secret}é`,
      `${secret}\u200b`,
    ]) {
      for (const make of [createBeepyClient, createBeepy]) {
        let thrown: unknown;
        try {
          make({ apiKey, fetch });
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(TypeError);
        const { message, stack } = thrown as TypeError;
        expect(message).toContain("a Beepy API key never has");
        expect(`${message}${stack ?? ""}`).not.toContain("FAKEFAKE");
      }
    }
    expect(requests).toEqual([]);
    // A line break at the end, as `cat key.txt` leaves it, is trimmed as before.
    expect(() => createBeepyClient({ apiKey: `${secret}\n`, fetch })).not.toThrow();
  });

  it("takes https, and plain http only for 127.0.0.1, ::1 or localhost, before a key is sent", () => {
    const { requests, fetch } = recordingFetch();
    const apiKey = "bpy_test_example";
    for (const baseUrl of [
      "http://api.example.com",
      "http://10.0.0.5:8000",
      "ftp://api.example.com",
      "https://user:pass@api.example.com",
      "https://api.example.com/?x=1",
      "not a url",
    ]) {
      expect(() => createBeepyClient({ apiKey, baseUrl, fetch })).toThrow(TypeError);
      expect(() => createBeepy({ apiKey, baseUrl, fetch })).toThrow(TypeError);
    }
    for (const baseUrl of [
      "https://api.example.com/",
      "http://127.0.0.1:8000",
      "http://[::1]:8000",
      "http://localhost",
    ]) {
      expect(() => createBeepyClient({ apiKey, baseUrl, fetch })).not.toThrow();
    }
    expect(requests).toHaveLength(0);
  });

  it("never follows a redirect: the request says so, and a real 302 fails without reaching the new address", async () => {
    const { requests, fetch } = recordingFetch();
    await createBeepyClient({ apiKey: "bpy_test_example", fetch }).GET("/v1/key");
    expect(requests[0]?.redirect).toBe("error");

    const reached: (string | undefined)[] = [];
    const elsewhere = http.createServer((req, res) => {
      reached.push(req.headers.authorization);
      res.end("{}");
    });
    await new Promise<void>((done) => elsewhere.listen(0, "127.0.0.1", done));
    const to = (elsewhere.address() as AddressInfo).port;
    const api = http.createServer((_req, res) => {
      res.writeHead(302, { Location: `http://localhost:${String(to)}/v1/key` });
      res.end();
    });
    await new Promise<void>((done) => api.listen(0, "127.0.0.1", done));
    const from = (api.address() as AddressInfo).port;
    try {
      const beepy = createBeepy({
        apiKey: "bpy_test_example",
        baseUrl: `http://127.0.0.1:${String(from)}`,
        maxTries: 1,
      });
      await expect(beepy.key.get()).rejects.toBeInstanceOf(BeepyNetworkError);
      expect(reached).toEqual([]);
    } finally {
      await new Promise((done) => api.close(done));
      await new Promise((done) => elsewhere.close(done));
    }
  });
});
