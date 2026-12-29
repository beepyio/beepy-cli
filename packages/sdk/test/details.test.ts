// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import {
  approved,
  approvedFor,
  BeepyApiError,
  BeepyDetailsError,
  type Ask,
  type AskCreate,
  type AskDetails,
  type AskDetailsInput,
} from "../src/index.js";
import { createFakeBeepy } from "../src/testing.js";
import { ASK_ID, caught, scripted, type Answer } from "./helpers.js";

const CONFIRM = {
  key: "confirm",
  options: [
    { key: "approve", label: "Approve", recommended: true },
    { key: "deny", label: "Deny", recommended: false },
  ],
  multi: false,
  allow_text: false,
};
const RUNS = "./deploy.sh --env production";
const WHERE = "api-prod · /srv/api";
const SENT: AskDetailsInput = {
  runs: RUNS,
  runs_kind: "command",
  where: WHERE,
  changes: "2 tables",
  permanent: false,
  tied: true,
  hidden_parts: 0,
};
/** As the API sends them back: every field, null for what was not sent. */
const BACK: AskDetails = { about: null, checks: null, replaces: null, ...SENT } as AskDetails;

const body = (details: unknown = SENT) =>
  ({
    title: "Deploy?",
    kind: "deploy",
    expires_in: 600,
    questions: [CONFIRM],
    details,
  }) as unknown as AskCreate;

const ask = (over: object = {}): Ask =>
  ({
    id: ASK_ID,
    title: "Deploy?",
    questions: [CONFIRM],
    status: "pending",
    answer: null,
    details: BACK,
    ...over,
  }) as unknown as Ask;

const YES = { answers: { confirm: { options: ["approve"] } } };
const NO = { answers: { confirm: { options: ["deny"] } } };
const yes = (over: object = {}) => ask({ status: "answered", answer: YES, ...over });
const without = (name: string) =>
  Object.fromEntries(Object.entries(ask()).filter(([key]) => key !== name));

describe("the details of a new ask", () => {
  it("are sent as given, and the ask that shows them comes back", async () => {
    const { beepy, requests } = scripted([[201, ask()]]);
    const { data } = await beepy.asks.create(body());
    expect(data.details).toEqual(BACK);
    expect(await requests[0]?.json()).toMatchObject({ details: SENT });
    expect(requests).toHaveLength(1);
  });

  it("may leave out all but what runs", async () => {
    const back = { ...BACK, runs_kind: null, where: null, changes: null, tied: false };
    const { beepy } = scripted([[201, ask({ details: back })]]);
    expect((await beepy.asks.create(body({ runs: RUNS }))).data.id).toBe(ASK_ID);
  });

  it("compare the ID of a replaced ask in any case", async () => {
    const details = { ...SENT, replaces: ASK_ID.toUpperCase() };
    const { beepy } = scripted([[201, ask({ details: { ...BACK, replaces: ASK_ID } })]]);
    expect((await beepy.asks.create(body(details))).data.id).toBe(ASK_ID);
  });

  const others: [string, object][] = [
    ["none, as from an older API", without("details")],
    ["null", ask({ details: null })],
    ["another command", ask({ details: { ...BACK, runs: `${RUNS} ` } })],
    ["a command cut short", ask({ details: { ...BACK, runs: "./deploy.sh" } })],
    ["no command", ask({ details: { ...BACK, runs: null } })],
    ["another place", ask({ details: { ...BACK, where: "api-stage" } })],
    ["no place", ask({ details: { ...BACK, where: null } })],
    ["other changes", ask({ details: { ...BACK, changes: "none" } })],
    ["a line nobody sent", ask({ details: { ...BACK, checks: "14 passed" } })],
    ["another kind", ask({ details: { ...BACK, runs_kind: "query" } })],
    ["no promise", ask({ details: { ...BACK, tied: false } })],
    ["permanent", ask({ details: { ...BACK, permanent: true } })],
    ["another number of hidden parts", ask({ details: { ...BACK, hidden_parts: 1 } })],
    ["another ask replaced", ask({ details: { ...BACK, replaces: ASK_ID } })],
  ];
  it.each(others)("%s: the ask is canceled and named by the error", async (_name, back) => {
    for (const make of ["create", "createAndWait"] as const) {
      const cancelled = { ...back, status: "cancelled" };
      const { beepy, requests } = scripted([
        [201, back],
        [200, cancelled],
      ]);
      const error = await caught(beepy.asks[make](body()));
      expect(error).toBeInstanceOf(BeepyDetailsError);
      expect(error).toBeInstanceOf(BeepyApiError);
      expect(error).toMatchObject({
        name: "BeepyDetailsError",
        message: "details_not_shown",
        code: "details_not_shown",
        status: 201,
        ask: { id: ASK_ID, status: "cancelled" },
      });
      expect(requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
        "POST /v1/asks",
        `DELETE /v1/asks/${ASK_ID}`,
      ]);
    }
  });

  it("the cancel is tried again, also when the client makes one try only", async () => {
    const { beepy, requests } = scripted(
      [
        [201, without("details")],
        [503, null],
        [200, { ...without("details"), status: "cancelled" }],
      ],
      { maxTries: 1 },
    );
    expect(await caught(beepy.asks.create(body()))).toMatchObject({ ask: { status: "cancelled" } });
    expect(requests).toHaveLength(3);
  });

  it("a cancel that fails leaves the ask as it came back: it may still be open", async () => {
    const failures: Answer[] = [[403, { code: "insufficient_scope", title: "No." }]];
    const { beepy } = scripted([[201, without("details")], ...failures]);
    expect(await caught(beepy.asks.create(body()))).toMatchObject({
      code: "details_not_shown",
      ask: { id: ASK_ID, status: "pending" },
    });
  });

  it("a cancel that comes too late gives the ask as it ended", async () => {
    const ended = { ...without("details"), status: "answered", answer: YES };
    const { beepy } = scripted([
      [201, without("details")],
      [409, { code: "ask_already_answered", title: "Answered.", ask: ended }],
    ]);
    const error = await caught(beepy.asks.create(body()));
    expect(error).toMatchObject({ code: "details_not_shown", ask: { status: "answered" } });
  });

  it("an ask that has ended is not canceled", async () => {
    const { beepy, requests } = scripted([[200, yes({ details: null })]]);
    expect(await caught(beepy.asks.create(body()))).toMatchObject({ ask: { status: "answered" } });
    expect(requests).toHaveLength(1);
  });

  it("another ask than the one that was sent is never canceled", async () => {
    const { beepy, requests } = scripted([[201, ask({ title: "Order lunch?", details: null })]]);
    expect(await caught(beepy.asks.create(body()))).toMatchObject({ code: "http_201" });
    expect(requests).toHaveLength(1);
  });

  it("an ask sent without details is taken whatever details come back", async () => {
    const { beepy, requests } = scripted([[201, ask()]]);
    expect((await beepy.asks.create(body(undefined))).data.id).toBe(ASK_ID);
    expect(requests).toHaveLength(1);
  });

  const cleaned: [string, unknown][] = [
    ["a line break at its end", "2 tables\n"],
    ["a space at its start", " 2 tables"],
    ["a tab", "2\ttables"],
    ["a right-to-left mark", "2 tables\u202e"],
    ["a zero-width space", "2\u200btables"],
    ["nothing", ""],
  ];
  it.each(cleaned)("a line with %s, which Beepy would change, is refused", async (_name, line) => {
    for (const name of ["about", "where", "changes", "checks"]) {
      const { beepy, requests } = scripted([[201, ask()]]);
      const error = await caught(beepy.asks.create(body({ ...SENT, [name]: line })));
      expect(error).toBeInstanceOf(TypeError);
      expect(String(error)).toContain(`details.${name}`);
      expect(requests).toHaveLength(0);
    }
  });
});

describe("approvedFor", () => {
  const start = { runs: RUNS, where: WHERE };

  it("is true for a yes to exactly this command in this place", () => {
    expect(approvedFor(yes(), start)).toBe(true);
    expect(approvedFor({ ask: yes(), end: "answered" }, start)).toBe(true);
    expect(approvedFor(yes(), SENT)).toBe(true);
    const nowhere = yes({ details: { ...BACK, where: null } });
    expect(approvedFor(nowhere, { runs: RUNS })).toBe(true);
    expect(approvedFor(nowhere, { runs: RUNS, where: null })).toBe(true);
  });

  it("is false for everything that approved is false for", () => {
    const nos = [
      ask(),
      ask({ status: "answered", answer: NO }),
      yes({ status: "expired" }),
      yes({ status: "cancelled" }),
      { ask: yes(), end: "open" },
      { ask: yes(), end: "aborted" },
      null,
      undefined,
    ] as Ask[];
    for (const no of nos) expect(approvedFor(no, start)).toBe(false);
  });

  const other: [string, object][] = [
    ["another command", { runs: "./deploy.sh --env staging", where: WHERE }],
    ["one more space", { runs: `${RUNS} `, where: WHERE }],
    ["other capitals", { runs: RUNS.toUpperCase(), where: WHERE }],
    ["a character nobody sees", { runs: `${RUNS}\u200b`, where: WHERE }],
    ["a letter that looks alike", { runs: RUNS.replace("e", "\u0435"), where: WHERE }],
    ["another place", { runs: RUNS, where: "api-stage" }],
    ["a place that was not named", { runs: RUNS }],
    ["an empty place", { runs: RUNS, where: "" }],
    ["no command", { where: WHERE }],
  ];
  it.each(other)("is false for %s", (_name, about) => {
    expect(approvedFor(yes(), about as typeof start)).toBe(false);
  });

  it("is false when the ask shows no place but one was named", () => {
    expect(approvedFor(yes({ details: { ...BACK, where: null } }), start)).toBe(false);
  });

  it("is false for the same accent written in another way", () => {
    const shown = yes({ details: { ...BACK, runs: "./caf\u00e9.sh" } });
    expect(approvedFor(shown, { runs: "./cafe\u0301.sh", where: WHERE })).toBe(false);
  });

  it("is false for an ask without details, whatever is asked for", () => {
    for (const details of [undefined, null, {}, [], "x", { runs: undefined }, { runs: "" }]) {
      const bare = yes({ details });
      expect(approved(bare)).toBe(true);
      for (const about of [start, {}, { runs: undefined }, { runs: "" }, null, undefined])
        expect(approvedFor(bare, about as typeof start)).toBe(false);
    }
  });

  it("is false once a newer ask has taken its place", () => {
    const changed = { at: "2026-12-26T10:00:00Z", now: "./other.sh", ask_id: ASK_ID };
    expect(approvedFor(yes({ changed }), start)).toBe(false);
    expect(approvedFor(yes({ changed: null }), start)).toBe(true);
  });

  it("reads another question and option when named", () => {
    const go = yes({ answer: { answers: { ship: { options: ["go"] } } } });
    expect(approvedFor(go, start)).toBe(false);
    expect(approvedFor(go, start, { question: "ship", option: "go" })).toBe(true);
  });
});

describe("the fake for tests", () => {
  it("shows the details that were sent", async () => {
    const fake = createFakeBeepy();
    fake.approve();
    const result = await fake.client.asks.createAndWait(body({ runs: RUNS, where: WHERE }));
    expect(result.ask.details).toEqual({
      ...BACK,
      runs_kind: null,
      changes: null,
      tied: false,
    });
    expect(approvedFor(result, { runs: RUNS, where: WHERE })).toBe(true);
    expect(approvedFor(result, { runs: "./other.sh", where: WHERE })).toBe(false);
    expect(fake.sentAsks[0]?.details).toEqual({ runs: RUNS, where: WHERE });
  });
});
