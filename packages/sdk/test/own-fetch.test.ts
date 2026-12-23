// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { Readable } from "node:stream";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { BeepyNetworkError, createBeepy, type BeepyOptions } from "../src/index.js";
import { API_KEY, ASK_ID, caught, withServer } from "./helpers.js";

const POST = { title: "Deploy finished" };
const CREATED = { id: "p1", title: "Déploiement", outcome: "created" };
const TEXT = JSON.stringify(CREATED);
const MB = 1024 * 1024;

/** A response of a library such as node-fetch: its own class, and a Node.js stream for the body. */
class LibraryResponse {
  static {
    Object.defineProperty(this.prototype, Symbol.toStringTag, { value: "Response" });
  }
  readonly statusText = "";
  readonly headers = new Headers({ "Content-Type": "application/json" });
  readonly body: unknown;
  readonly status: number;
  constructor(body: unknown, status = 201) {
    this.body = body;
    this.status = status;
  }
  get ok() {
    return this.status >= 200 && this.status < 300;
  }
  async text() {
    const parts = await Readable.from(this.body as Readable).toArray();
    return Buffer.concat(parts as Buffer[]).toString();
  }
  async json() {
    return JSON.parse(await this.text()) as unknown;
  }
}

/** A class somebody wrote around a response: only its `text` knows what the body says. */
class OwnClass {
  readonly ok = true;
  readonly status = 201;
  readonly headers = new Headers({ "Content-Type": "application/json" });
  readonly body: unknown;
  readonly #read: () => string | Promise<string>;
  constructor(body: unknown, read: () => string | Promise<string>) {
    this.body = body;
    this.#read = read;
  }
  async text() {
    return this.#read();
  }
  async json() {
    return JSON.parse(await this.text()) as unknown;
  }
}

/** A response written by hand, as a mock in somebody's tests. */
const byHand = (over: Record<string, unknown> = {}) => ({
  ok: true,
  status: 201,
  headers: new Headers({ "Content-Type": "application/json" }),
  json: () => Promise.resolve(CREATED),
  text: () => Promise.resolve(TEXT),
  ...over,
});

/** A client whose own `fetch` gives `make()` back, and how often it was called. */
function withFetch(make: () => unknown, over: Partial<BeepyOptions> = {}) {
  const fetch = vi.fn(() => Promise.resolve(make() as Response));
  const beepy = createBeepy({ apiKey: API_KEY, fetch, sleep: () => Promise.resolve(), ...over });
  return { beepy, fetch };
}

/** A body in pieces of 1 MB that never ends by itself, and how many were taken. */
function endless() {
  const taken = { pieces: 0 };
  const body = new Readable({
    read() {
      taken.pieces += 1;
      this.push(Buffer.alloc(MB, " "));
    },
  });
  return { body, taken };
}

describe("an own fetch whose response is not the runtime's own", () => {
  const bytes = Buffer.from(TEXT);
  // Cut inside the two bytes of "é".
  const at = bytes.indexOf(0xc3) + 1;
  it.each<[string, () => unknown]>([
    ["a Node.js stream", () => new LibraryResponse(Readable.from([bytes]))],
    [
      "a Node.js stream, a letter cut in two",
      () => new LibraryResponse(Readable.from([bytes.subarray(0, at), bytes.subarray(at)])),
    ],
    ["a stream of texts", () => new LibraryResponse(Readable.from([TEXT]))],
    [
      "a generator of ArrayBuffers",
      () =>
        new LibraryResponse(
          (async function* () {
            yield await Promise.resolve(Uint8Array.from(bytes).buffer);
          })(),
        ),
    ],
    ["an object", () => byHand()],
    ["an object with the body null", () => byHand({ body: null })],
    ["an object with a body that is no stream", () => byHand({ body: CREATED })],
    ["an object with only text", () => byHand({ json: undefined })],
    [
      "an object with only json and a Content-Length",
      () => byHand({ text: undefined, headers: new Headers({ "Content-Length": "9" }) }),
    ],
    ["an object without a status", () => byHand({ status: undefined })],
    ["headers that only have get", () => byHand({ headers: { get: () => null } })],
    ["headers in a Map", () => byHand({ headers: new Map() })],
    [
      "headers that only have get, and a stream",
      () =>
        Object.assign(new LibraryResponse(Readable.from([bytes])), {
          headers: { get: () => null },
        }),
    ],
    ["a statusText that is not ASCII", () => byHand({ statusText: "Créé – ok" })],
  ])("reads it: %s", async (_what, make) => {
    const { beepy, fetch } = withFetch(make);
    expect((await beepy.posts.create(POST)).data).toEqual(CREATED);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("takes the text of a response that says it itself, not its body again", async () => {
    const readBefore = async (response: Response) => {
      const text = await response.text();
      return Object.assign(response, { text: () => Promise.resolve(text) });
    };
    const response = () => new Response(TEXT, { status: 201 });
    const handedOn = await readBefore(response());
    const fromObject = await readBefore(response());
    const read = byHand({ body: fromObject.body, text: () => fromObject.text() });
    const packed = byHand({ body: Readable.from([Buffer.from("packed")]) });
    const bodyless = Object.assign(new Response(null, { status: 201 }), {
      text: () => Promise.resolve(TEXT),
    });
    class Changed extends Response {
      override text() {
        return Promise.resolve(TEXT);
      }
    }
    for (const own of [handedOn, read, packed, bodyless, new Changed("{}", { status: 201 })]) {
      const { beepy, fetch } = withFetch(() => own);
      expect((await beepy.posts.create(POST)).data).toEqual(CREATED);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it.each<[string, () => Promise<unknown>]>([
    [
      "its body was read already",
      async () => {
        const response = new Response(TEXT, { status: 201 });
        const kept = await response.text();
        return new OwnClass(response.body, () => kept);
      },
    ],
    [
      "its body is still packed",
      () => {
        const body = Readable.from([gzipSync(TEXT)]);
        const unpack = async () => gunzipSync(Buffer.concat(await body.toArray())).toString();
        return Promise.resolve(new OwnClass(body, unpack));
      },
    ],
    [
      "it extends the response of a library",
      () => {
        class Changed extends LibraryResponse {
          override text() {
            return Promise.resolve(TEXT);
          }
        }
        return Promise.resolve(new Changed(Readable.from(["not this"])));
      },
    ],
  ])("takes the text of a class written by hand: %s", async (_what, make) => {
    const own = await make();
    const { beepy, fetch } = withFetch(() => own);
    expect((await beepy.posts.create(POST)).data).toEqual(CREATED);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reads the body of a class that has no text or json", async () => {
    class OnlyBody {
      readonly ok = true;
      readonly status = 201;
      readonly headers = new Headers();
      readonly body = Readable.from([TEXT]);
    }
    const { beepy } = withFetch(() => new OnlyBody());
    expect((await beepy.posts.create(POST)).data).toEqual(CREATED);
  });

  it("is an API error with its status, its request ID and its wait", async () => {
    const problem = JSON.stringify({ title: "Slow down.", code: "rate_limited" });
    const headers = {
      get: (name: string) => ({ "X-Request-Id": "req_1", "Retry-After": "60" })[name] ?? null,
    };
    const stream = new LibraryResponse(Readable.from([Buffer.from(problem)]), 429);
    for (const response of [
      byHand({ ok: false, status: 429, headers, text: () => Promise.resolve(problem) }),
      Object.assign(stream, { headers }),
    ]) {
      const { beepy } = withFetch(() => response);
      expect(await caught(beepy.posts.create(POST))).toMatchObject({
        status: 429,
        code: "rate_limited",
        requestId: "req_1",
        retryAfterS: 60,
      });
    }
  });

  it("keeps a status that the runtime's own Response cannot have", async () => {
    for (const make of [
      () => byHand({ ok: false, status: 999, text: () => Promise.resolve("no") }),
      () => new LibraryResponse(Readable.from([Buffer.from("no")]), 999),
    ]) {
      const { beepy } = withFetch(make);
      expect(await caught(beepy.posts.create(POST))).toMatchObject({ code: "http_999" });
    }
  });

  it("ends a call that gives nothing back without its body, which is let go", async () => {
    for (const [status, call] of [
      [204, "revoke"],
      [202, "heartbeat"],
    ] as const) {
      const { body, taken } = endless();
      const responses = [
        new LibraryResponse(body, status),
        byHand({ status, body: null, text: undefined, json: undefined }),
        byHand({ status, body: null, text: undefined, json: undefined, ok: undefined }),
      ];
      for (const response of responses) {
        const { beepy, fetch } = withFetch(() => response);
        await (call === "revoke" ? beepy.key.revoke() : beepy.runs.heartbeat(ASK_ID));
        expect(fetch).toHaveBeenCalledTimes(1);
      }
      expect(body.destroyed).toBe(true);
      expect(taken.pieces).toBe(0);
    }
  });

  it("is a redirect with a 3xx, and its body is let go", async () => {
    const { body } = endless();
    const { beepy, fetch } = withFetch(() => new LibraryResponse(body, 302));
    expect(await caught(beepy.key.get())).toMatchObject({ reason: "redirect" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(body.destroyed).toBe(true);
  });

  it("gives its headers to beepy.request, or none when they cannot be listed", async () => {
    const answer = async (headers: unknown) =>
      (await withFetch(() => byHand({ headers })).beepy.request("GET", "/v1/new")).headers;
    expect(await answer(new Map([["X-One", "1"]]))).toEqual({ "x-one": "1" });
    expect(await answer({ get: () => null })).toEqual({});
  });
});

describe("the limits with an own fetch", () => {
  it("stop a Node.js stream at 32 MB: http_<status>, final", async () => {
    const { body, taken } = endless();
    const { beepy, fetch } = withFetch(() => new LibraryResponse(body));
    expect(await caught(beepy.posts.create(POST))).toMatchObject({ code: "http_201" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(taken.pieces).toBeLessThan(40);
    expect(body.destroyed).toBe(true);
  });

  it("let go of a body that is still coming at the time limit", async () => {
    const cancel = vi.fn();
    const silent = new Readable({ read: () => undefined });
    for (const make of [
      () => new LibraryResponse(silent),
      () => new Response(new ReadableStream({ cancel }), { status: 201 }),
    ]) {
      const { beepy } = withFetch(make, { timeoutMs: 50, maxTries: 1 });
      expect(await caught(beepy.posts.create(POST))).toMatchObject({ reason: "timeout" });
    }
    expect(silent.destroyed).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("let go of a response that comes after the time limit", async () => {
    const { body, taken } = endless();
    let answer: (response: Response) => void = () => undefined;
    const late = new Promise<Response>((done) => (answer = done));
    const beepy = createBeepy({
      apiKey: API_KEY,
      fetch: () => late,
      timeoutMs: 20,
      maxTries: 1,
    });
    expect(await caught(beepy.key.get())).toMatchObject({ reason: "timeout" });
    answer(new LibraryResponse(body, 200) as unknown as Response);
    await vi.waitFor(() => {
      expect(body.destroyed).toBe(true);
    });
    expect(taken.pieces).toBe(0);
  });
});

describe("the reason of a call that failed", () => {
  const reasonOf = async (fetch: BeepyOptions["fetch"]) => {
    const beepy = createBeepy({ apiKey: API_KEY, maxTries: 1, ...(fetch ? { fetch } : {}) });
    const error = await caught(beepy.posts.create(POST));
    expect(error).toBeInstanceOf(BeepyNetworkError);
    return (error as BeepyNetworkError).reason;
  };
  const quotes = () => new TypeError(`Bearer ${API_KEY} is no header value`);

  it("never says the request could not be built once fetch had it", async () => {
    expect(await reasonOf(() => Promise.reject(quotes()))).toBe("fetch failed");
    for (const response of [
      undefined,
      byHand({ headers: undefined }),
      byHand({ text: undefined }),
      byHand({ text: () => Promise.reject(quotes()) }),
      new LibraryResponse(Readable.from([7])),
    ]) {
      expect(await reasonOf(() => Promise.resolve(response as unknown as Response))).toBe(
        "the response could not be read",
      );
    }
  });

  it("says so when there was no request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("Request", function () {
      throw quotes();
    });
    try {
      expect(await reasonOf(fetch)).toBe("the request could not be built");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is the system's code when a Node.js stream is cut", async () => {
    await withServer(
      (_req, res) => {
        res.writeHead(201, { "Content-Length": "500" });
        res.write('{"id":');
        setTimeout(() => res.destroy(), 20);
      },
      async (baseUrl) => {
        const http = await import("node:http");
        const reason = await reasonOf(
          () =>
            new Promise((done) => {
              http.get(baseUrl, (message) => {
                done(new LibraryResponse(message) as unknown as Response);
              });
            }),
        );
        expect(reason).toBe("ECONNRESET");
      },
    );
  });
});

describe("the response a middleware sees", () => {
  type See = (response: Response) => unknown;
  const PROBLEM = JSON.stringify({ title: "Key revoked", code: "unauthorized" });
  const HEADERS = { "Content-Type": "application/json", "X-Request-Id": "req_1" };
  const FORM = { "Content-Type": "application/x-www-form-urlencoded" };

  /** What `see` makes of the response of one `posts.create`, and how the call ends when `see` gives back a response. */
  async function through(see: See, make: () => unknown) {
    const { beepy, fetch } = withFetch(make);
    const seen: unknown[] = [];
    beepy.client.use({
      onResponse: async ({ response }) => {
        const result = await see(response);
        if (result instanceof Response) return result;
        seen.push(result);
        return undefined;
      },
    });
    const end = await beepy.posts.create(POST).catch((error: unknown) => error);
    return { end, seen: seen[0], calls: fetch.mock.calls.length };
  }
  const answer =
    (body: string | null, status: number, headers: HeadersInit = HEADERS, statusText = "Said") =>
    () =>
      new Response(body, { status, statusText, headers });
  const library = (text: string, status: number, over: object = {}) =>
    Object.assign(new LibraryResponse(Readable.from([Buffer.from(text)]), status), {
      headers: new Headers(HEADERS),
      ...over,
    });
  const factsOf = (r: Response) => ({
    ok: r.ok,
    status: r.status,
    statusText: r.statusText,
    url: r.url,
    type: r.type,
    redirected: r.redirected,
    requestId: r.headers.get("X-Request-Id"),
  });

  it("has the address, type and headers of the runtime's own, and so has its clone", async () => {
    await withServer(
      (_request, response) => {
        response.writeHead(201, { ...HEADERS, "Set-Cookie": ["a=1", "b=2"] }).end(TEXT);
      },
      async (baseUrl) => {
        const plain = factsOf(await fetch(`${baseUrl}/v1/posts`));
        expect(plain).toMatchObject({ url: `${baseUrl}/v1/posts`, type: "basic", ok: true });
        const beepy = createBeepy({ apiKey: API_KEY, baseUrl });
        const seen: Response[] = [];
        beepy.client.use({
          onResponse: ({ response }) => {
            seen.push(response, response.clone(), response.clone().clone());
          },
        });
        await beepy.posts.create(POST);
        expect(seen.map(factsOf)).toEqual([plain, plain, plain]);
        for (const { headers } of seen) expect(headers.getSetCookie()).toEqual(["a=1", "b=2"]);
      },
    );
  });

  it.each<[string, () => unknown, object]>([
    ["an error", answer(PROBLEM, 401), { ok: false, status: 401, statusText: "Said" }],
    [
      "a status the runtime's own cannot have",
      () => library(PROBLEM, 600),
      { ok: false, status: 600 },
    ],
    [
      "a statusText the runtime's own cannot have",
      () => library(TEXT, 201, { statusText: "Создано" }),
      { ok: true, status: 201, statusText: "Создано" },
    ],
    [
      "an answer that was redirected",
      () =>
        Object.defineProperties(answer(TEXT, 201)(), {
          redirected: { value: true },
          url: { value: "https://proxy.example/" },
        }),
      { redirected: true, url: "https://proxy.example/", status: 201 },
    ],
  ])("says the same as its clones: %s", async (_what, make, facts) => {
    const { seen } = await through((r) => [r, r.clone(), r.clone().clone()].map(factsOf), make);
    const all = { requestId: "req_1", ...facts };
    expect(seen).toMatchObject([all, all, all]);
  });

  it("keeps headers that only have get on a clone, and never reads them as a list", async () => {
    const headers = { get: (name: string) => (name === "X-Request-Id" ? "req_1" : null) };
    const { seen } = await through(
      (r) => [r.clone().headers.get("X-Request-Id"), r.clone().headers.get("get")],
      () => library(TEXT, 201, { headers }),
    );
    expect(seen).toEqual(["req_1", null]);
  });

  it.each<[string, See]>([
    ["itself", (r) => r],
    ["a clone", (r) => r.clone()],
    ["a clone of a clone", (r) => r.clone().clone()],
    [
      "a clone, after it was read",
      async (r) => {
        const copy = r.clone();
        await r.text();
        return copy;
      },
    ],
    [
      "itself, after a clone was read",
      async (r) => {
        await r.clone().text();
        return r;
      },
    ],
    ["a new Response from it", (r) => new Response(r.body, r)],
  ])("ends the call as without a middleware when it gives back %s", async (_what, see) => {
    const refused = await through(see, answer(PROBLEM, 401));
    expect(refused.end).toMatchObject({ code: "unauthorized", status: 401, requestId: "req_1" });
    const sent = await through(see, answer(TEXT, 201));
    expect(sent.end).toMatchObject({ data: CREATED });
    let calls = 0;
    const busyOnce = () => (++calls === 1 ? answer("{}", 503)() : answer(TEXT, 201)());
    const again = await through(see, busyOnce);
    expect(again).toMatchObject({ end: { data: CREATED }, calls: 2 });
  });

  it("has a clone of its own: what is done to one does not reach the other", async () => {
    const { seen } = await through(
      async (r) => {
        const copy = r.clone();
        copy.headers.set("X-Request-Id", "other");
        await copy.text();
        return [r.headers.get("X-Request-Id"), r.bodyUsed, copy.bodyUsed];
      },
      answer(TEXT, 201),
    );
    expect(seen).toEqual(["req_1", false, true]);
  });

  it("cannot be cloned or read again once it was read, also when it was empty", async () => {
    for (const text of [TEXT, ""]) {
      const { seen } = await through(
        async (r) => {
          const read = await r.text();
          const cloned = await caught(Promise.resolve().then(() => r.clone()));
          return [read, r.bodyUsed, cloned, await caught(r.text())];
        },
        answer(text, 201),
      );
      expect(seen).toEqual([text, true, expect.any(TypeError), expect.any(TypeError)]);
    }
  });

  it("gives its body in every form", async () => {
    const forms = async (r: Response) => [
      (await r.clone().json()) as unknown,
      (await r.clone().arrayBuffer()).byteLength,
      (await r.clone().blob()).type,
      (await r.blob()).type,
    ];
    const type = "application/json";
    const size = Buffer.byteLength(TEXT);
    expect((await through(forms, answer(TEXT, 201))).seen).toEqual([CREATED, size, type, type]);
    const form = async (r: Response) => [
      (await r.clone().formData()).get("a"),
      (await r.formData()).get("a"),
    ];
    expect((await through(form, answer("a=1", 201, FORM))).seen).toEqual(["1", "1"]);
  });

  it("lets a middleware lay its own values over it", async () => {
    const { seen } = await through(
      (r) => {
        Object.defineProperty(r, "url", { value: "https://other.example/" });
        Object.defineProperty(r, "status", { value: 202 });
        r.clone = () => new Response("mine");
        return [r.url, r.status, r.clone().url, Object.keys(r), r instanceof Response];
      },
      answer(TEXT, 201),
    );
    expect(seen).toEqual(["https://other.example/", 202, "", [], true]);
  });

  it("still has the body of an answer that the call itself does not read", async () => {
    for (const make of [answer('{"seq":4}', 202), () => library('{"seq":4}', 202)]) {
      const seen: unknown[] = [];
      const { beepy } = withFetch(make);
      beepy.client.use({
        onResponse: async ({ response }) => {
          seen.push(await response.json(), response.status);
        },
      });
      await beepy.runs.heartbeat(ASK_ID);
      expect(seen).toEqual([{ seq: 4 }, 202]);
    }
  });

  it("lets go of a body nobody read, also when a middleware gives back a clone", async () => {
    for (const see of [(r: Response) => r, (r: Response) => r.clone()]) {
      const cancel = vi.fn();
      const { beepy } = withFetch(
        () => new Response(new ReadableStream({ cancel }), { status: 202 }),
      );
      beepy.client.use({ onResponse: ({ response }) => see(response) });
      await beepy.runs.heartbeat(ASK_ID);
      await vi.waitFor(() => {
        expect(cancel).toHaveBeenCalledTimes(1);
      });
    }
  });
});
