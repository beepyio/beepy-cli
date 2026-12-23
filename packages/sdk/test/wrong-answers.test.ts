// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
  approved,
  BeepyApiError,
  createBeepy,
  type AskCreate,
  type Beepy,
  type BeepyOptions,
} from "../src/index.js";

// What a server that is not Beepy, or not well, can answer: none of it may read as a yes or as done.
const MINE = "0193f0a9-1111-7aaa-8bbb-00000000000a";
const OTHER = "0193f0a9-1111-7aaa-8bbb-00000000000b";
const APPROVE = {
  answers: { confirm: { options: ["approve"] } },
  answered_by: null,
  answered_at: "2026-12-09T14:43:12Z",
};
const approvedAsk = (over: Record<string, unknown> = {}) => ({
  id: MINE,
  title: "Ship it?",
  questions: [],
  status: "answered",
  answer: APPROVE,
  ...over,
});
const QUESTION: AskCreate = { title: "Ship it?", kind: "deploy", expires_in: 600, questions: [] };

type Answer = readonly [status: number, body: unknown, headers?: Record<string, string>];

/** A client whose tries are answered one after the other (the last answer repeats); null = no answer. */
function setup(answers: readonly (Answer | null)[], over: Partial<BeepyOptions> = {}) {
  const requests: Request[] = [];
  const beepy = createBeepy({
    apiKey: "bpy_test_example",
    fetch: (request) => {
      requests.push(request);
      const answer = answers[Math.min(requests.length, answers.length) - 1] ?? null;
      if (answer === null) return Promise.reject(new TypeError("fetch failed"));
      const [status, body, headers] = answer;
      const text = body === null ? null : typeof body === "string" ? body : JSON.stringify(body);
      return Promise.resolve(new Response(text, { status, ...(headers ? { headers } : {}) }));
    },
    sleep: () => Promise.resolve(),
    ...over,
  });
  return { beepy, requests };
}

const caught = (call: Promise<unknown>) =>
  call.then(
    () => "no error",
    (error: unknown) => error,
  );

describe("an answer about another ask, or about none", () => {
  const wrong: [string, unknown][] = [
    ["another ask's approve", approvedAsk({ id: OTHER })],
    ["an approve without an id", approvedAsk({ id: undefined })],
    ["an approve whose id is null", approvedAsk({ id: null })],
    ["an approve whose id is a number", approvedAsk({ id: 7 })],
    ["the ask without a status", approvedAsk({ status: undefined })],
    ["the ask with an empty status", approvedAsk({ status: "" })],
    ["an empty object", {}],
    ["a gateway's own JSON", { message: "Service is starting" }],
    ["a list", [approvedAsk()]],
    ["null", "null"],
    ["a text", '"answered"'],
  ];
  const calls: [string, (beepy: Beepy) => Promise<unknown>][] = [
    ["get", (b) => b.asks.get(MINE)],
    ["wait", (b) => b.asks.wait(MINE)],
    ["waitForAnswer", (b) => b.asks.waitForAnswer(MINE)],
  ];
  describe.each(calls)("asks.%s", (_name, call) => {
    it.each(wrong)("refuses %s, without a second try", async (_what, body) => {
      const { beepy, requests } = setup([[200, body]]);
      const error = await caught(call(beepy));
      expect(error).toBeInstanceOf(BeepyApiError);
      expect(error).toMatchObject({ status: 200, code: "http_200", problem: null });
      expect(requests).toHaveLength(1);
    });
  });

  it("refuses it in createAndWait: from the create, from the wait and from the last read", async () => {
    const pending = approvedAsk({ status: "pending", answer: null });
    for (const body of [approvedAsk({ id: undefined }), approvedAsk({ status: undefined }), {}]) {
      const { beepy, requests } = setup([[201, body]]);
      expect(await caught(beepy.asks.createAndWait(QUESTION))).toMatchObject({ code: "http_201" });
      expect(requests).toHaveLength(1);
      expect(await caught(beepy.asks.create(QUESTION))).toMatchObject({ code: "http_201" });
    }
    const waits = setup([
      [201, pending],
      [200, approvedAsk({ id: OTHER })],
    ]);
    expect(await caught(waits.beepy.asks.createAndWait(QUESTION))).toMatchObject({
      code: "http_200",
    });
    let now = 0;
    const last = setup(
      [
        [201, pending],
        [200, pending],
        [200, approvedAsk({ id: OTHER })],
      ],
      { now: () => (now += 400) },
    );
    expect(
      await caught(last.beepy.asks.createAndWait(QUESTION, { timeoutMs: 1_000 })),
    ).toMatchObject({ code: "http_200" });
  });

  it("takes the same id in other letters", async () => {
    const { beepy } = setup([[200, approvedAsk({ id: MINE.toUpperCase() })]]);
    expect(approved(await beepy.asks.get(MINE))).toBe(true);
    expect(approved((await beepy.asks.wait(MINE)).ask)).toBe(true);
    expect(approved(await beepy.asks.waitForAnswer(MINE))).toBe(true);
  });

  it("ends the wait on a status it does not know, and never as answered or approved", async () => {
    const { beepy } = setup([[200, approvedAsk({ status: "superseded" })]]);
    const result = await beepy.asks.waitForAnswer(MINE);
    expect(result.end).toBe("superseded");
    expect(approved(result)).toBe(false);
  });
});

describe("a method that returns nothing", () => {
  const calls: [string, number, (beepy: Beepy) => Promise<void>][] = [
    ["key.revoke", 204, (b) => b.key.revoke()],
    ["runs.heartbeat", 202, (b) => b.runs.heartbeat("run-1")],
  ];
  describe.each(calls)("%s", (_name, good, call) => {
    it.each([
      ["200, empty", 200, ""],
      ["200 with JSON", 200, { message: "Service is starting" }],
      ["200 with a web page", 200, "<html>Sign in</html>"],
      ["201", 201, {}],
      ["the other one's status", good === 204 ? 202 : 204, null],
    ])("refuses %s, without a second try", async (_what, status, body) => {
      const { beepy, requests } = setup([[status, body]]);
      const error = await caught(call(beepy));
      expect(error).toBeInstanceOf(BeepyApiError);
      expect(error).toMatchObject({ status, code: `http_${String(status)}` });
      expect(requests).toHaveLength(1);
    });

    it(`is done on ${String(good)}`, async () => {
      const { beepy } = setup([[good, good === 204 ? null : { run_id: "run-1", seq: 2 }]]);
      await expect(call(beepy)).resolves.toBeUndefined();
    });
  });

  const gone: Answer = [401, { code: "invalid_api_key", title: "The API key is not valid." }];
  it("counts a key that is gone on the second try as revoked, but not on the first", async () => {
    await expect(setup([null, gone]).beepy.key.revoke()).resolves.toBeUndefined();
    expect(await caught(setup([gone]).beepy.key.revoke())).toMatchObject({
      code: "invalid_api_key",
    });
  });

  it("does not take another 401 on the second try for the API's word", async () => {
    const proxy: Answer = [401, "<html>Sign in to the proxy</html>"];
    expect(await caught(setup([null, proxy]).beepy.key.revoke())).toMatchObject({
      code: "http_401",
    });
    // Only the revoke ends a key: a heartbeat with a key that is gone has failed.
    expect(await caught(setup([null, gone]).beepy.runs.heartbeat("run-1"))).toMatchObject({
      code: "invalid_api_key",
    });
  });
});

describe("replayed", () => {
  const again = { "Idempotent-Replayed": "true" };
  const writes: [string, (beepy: Beepy, idempotencyKey?: string) => Promise<unknown>][] = [
    ["posts.create", (b, k) => b.posts.create({ title: "x" }, k ? { idempotencyKey: k } : {})],
    ["asks.create", (b, k) => b.asks.create(QUESTION, k ? { idempotencyKey: k } : {})],
    [
      "asks.createAndWait",
      (b, k) => b.asks.createAndWait(QUESTION, k ? { idempotencyKey: k } : {}),
    ],
    [
      "runs.start",
      (b, k) => b.runs.start({ title: "x", run_key: "k" }, k ? { idempotencyKey: k } : {}),
    ],
  ];
  it.each(writes)("%s: false when only its own first answer was lost", async (_name, write) => {
    const { beepy, requests } = setup([null, [201, approvedAsk(), again]]);
    expect(await write(beepy)).toMatchObject({ replayed: false });
    expect(requests).toHaveLength(2);
  });

  it.each(writes)("%s: true for an earlier call with the caller's key", async (_name, write) => {
    expect(await write(setup([[201, approvedAsk(), again]]).beepy, "mine")).toMatchObject({
      replayed: true,
    });
    expect(await write(setup([[201, approvedAsk()]]).beepy, "mine")).toMatchObject({
      replayed: false,
    });
  });

  it("stays true for a run that already runs with this run key", async () => {
    const { beepy } = setup([[200, { id: "run-1" }]]);
    expect(await beepy.runs.start({ title: "x", run_key: "k" })).toMatchObject({ replayed: true });
  });
});

describe("a key in the wrong option", () => {
  const SECRET = "bpy_live_FAKEFAKEFAKEFAKE1234";
  const shown = (error: unknown) => inspect(error, { showHidden: true, depth: Infinity });

  it.each([SECRET, `${SECRET}\n`, `http://${SECRET}`, `https://${SECRET}@x.io`, `${SECRET}://x`])(
    "is never quoted when it is the baseUrl (%#)",
    (baseUrl) => {
      let thrown: unknown;
      try {
        createBeepy({ apiKey: "https://api.beepy.io", baseUrl });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(TypeError);
      expect(shown(thrown)).not.toContain("FAKEFAKE");
      expect((thrown as Error).message).toMatch(/^baseUrl /);
    },
  );

  const options = [
    "userAgent",
    "timeoutMs",
    "maxTries",
    "fetch",
    "sleep",
    "now",
    "newIdempotencyKey",
    "onRetry",
  ];
  const callOptions = ["idempotencyKey", "signal", "timeoutMs", "maxTries", "progressEveryMs"];
  // A line break makes a header refuse the value, which is when an error would quote it.
  const values = [SECRET, `${SECRET}\nx`];
  const calls = (b: Beepy, o: object): (() => Promise<unknown>)[] => [
    () => b.key.get(o),
    () => b.posts.create({ title: "x" }, o),
    () => b.asks.get(MINE, o),
    () => b.asks.waitForAnswer(MINE, o),
    () => b.asks.createAndWait(QUESTION, o),
    () => b.runs.start({ title: "x", run_key: "k" }, o),
    () => b.runs.heartbeat("run-1", o),
  ];
  const errorsOf = async (make: () => (() => Promise<unknown>)[]) => {
    const errors: unknown[] = [];
    try {
      for (const call of make())
        await call().catch((error: unknown) => {
          errors.push(error);
        });
    } catch (error) {
      errors.push(error);
    }
    return errors;
  };
  const failing: Answer = [500, {}];

  it.each(options.flatMap((name) => values.map((value) => [name, value] as const)))(
    "is never quoted when it is the client's %s",
    async (name, value) => {
      const errors = await errorsOf(() =>
        calls(setup([failing], { [name]: value }).beepy, { timeoutMs: 20 }),
      );
      expect(errors.map(shown).join("\n")).not.toContain("FAKEFAKE");
    },
  );

  it.each(callOptions.flatMap((name) => values.map((value) => [name, value] as const)))(
    "is never quoted when it is a call's %s",
    async (name, value) => {
      const { beepy } = setup([failing]);
      const errors = await errorsOf(() => calls(beepy, { timeoutMs: 20, [name]: value }));
      expect(errors.map(shown).join("\n")).not.toContain("FAKEFAKE");
    },
  );
});
