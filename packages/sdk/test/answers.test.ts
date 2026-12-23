// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { BeepyApiError, type Beepy } from "../src/index.js";
import { ASK_ID, caught, scripted } from "./helpers.js";

const ID = "0193f0a9-2222-7aaa-8bbb-000000000001";
const RUN = { run_key: "deploy", title: "Deploy" };
const writes: [string, (b: Beepy) => Promise<unknown>][] = [
  ["posts.create", (b) => b.posts.create({ title: "Deploy finished" })],
  ["posts.resolve", (b) => b.posts.resolve(ID)],
  ["runs.start", (b) => b.runs.start(RUN)],
  ["runs.end", (b) => b.runs.end(ID, { result: "succeeded" })],
];

describe("the answer to a write without an ID", () => {
  it.each(writes)("is http_<status> and final: %s", async (_name, call) => {
    for (const body of [{ message: "Service is starting" }, { id: null }, { id: "" }]) {
      const { beepy, requests } = scripted([[200, body]]);
      const error = await caught(call(beepy));
      expect(error).toBeInstanceOf(BeepyApiError);
      expect(error).toMatchObject({ code: "http_200", problem: null });
      expect(requests).toHaveLength(1);
    }
  });
});

describe("runs.end", () => {
  it("says whether the answer is that of an earlier call", async () => {
    const answer = [
      200,
      { id: ID, status: "succeeded" },
      { "Idempotent-Replayed": "true" },
    ] as const;
    const { beepy } = scripted([answer]);
    const end = { result: "succeeded" } as const;
    expect(await beepy.runs.end(ID, end)).toEqual({ id: ID, status: "succeeded", replayed: false });
    expect(await beepy.runs.end(ID, end, { idempotencyKey: "k" })).toMatchObject({
      replayed: true,
    });
  });
});

describe("a known field of another type", () => {
  const answer = (over: Record<string, unknown>) => ({
    answers: { confirm: { options: ["approve"] } },
    ...over,
  });
  const ask = (over: Record<string, unknown>) => ({ id: ASK_ID, status: "answered", ...over });
  it.each([
    [
      "approve and null",
      ask({ answer: answer({ answers: { confirm: { options: ["approve", null] } } }) }),
    ],
    [
      "a number among the options",
      ask({ answer: answer({ answers: { confirm: { options: ["approve", 7] } } }) }),
    ],
    [
      "null for one answer",
      ask({ answer: answer({ answers: { confirm: { options: ["approve"] }, b: null } }) }),
    ],
    ["null among the questions", ask({ questions: [{ key: "confirm" }, null] })],
    ["a number among the tags", ask({ tags: ["deploy", 7] })],
    ["a text for the answer", ask({ answer: "approve" })],
    ["a wait of 1.5 s", ask({ retry_after_s: 1.5 })],
  ])("refuses the ask: %s", async (_what, body) => {
    for (const call of [
      (b: Beepy) => b.asks.get(ASK_ID),
      (b: Beepy) => b.asks.wait(ASK_ID),
      (b: Beepy) => b.asks.waitForAnswer(ASK_ID),
    ]) {
      const { beepy, requests } = scripted([[200, body]]);
      expect(await caught(call(beepy))).toMatchObject({ code: "http_200" });
      expect(requests).toHaveLength(1);
    }
  });

  it("refuses the answer to a write, which is not sent again, and a page", async () => {
    for (const over of [{ revision: "1" }, { revision: 3.5 }, { sender: "CI" }, { links: {} }]) {
      const { beepy, requests } = scripted([[201, { id: ID, ...over }]]);
      const error = await caught(beepy.posts.create({ title: "Deploy finished" }));
      expect(error).toMatchObject({ code: "http_201" });
      expect(requests).toHaveLength(1);
    }
    const page = scripted([[200, { data: [{ id: ID, name: 7 }], next_cursor: null }]]);
    expect(await caught(page.beepy.channels.list())).toMatchObject({ code: "http_200" });
  });

  it("takes missing, null and unknown fields, unknown values and 3.0", async () => {
    const body = `{"id":"${ID}","title":null,"revision":3.0,"status":"archived","new":[1,null]}`;
    const { beepy } = scripted([[201, body]]);
    const { data } = await beepy.posts.create({ title: "Deploy finished" });
    expect(data).toEqual({ id: ID, title: null, revision: 3, status: "archived", new: [1, null] });
  });
});

// The checks are written by hand, so the contract is their judge: every field, with every type it allows, is taken.
describe("the checks of the fields and the contract", () => {
  interface Schema {
    $ref?: string;
    type?: string | string[];
    properties?: Record<string, Schema>;
    items?: Schema;
    additionalProperties?: Schema | boolean;
    allOf?: Schema[];
    oneOf?: Schema[];
    anyOf?: Schema[];
    enum?: unknown[];
    const?: unknown;
  }
  const contract = parse(
    readFileSync(new URL("../openapi/public.v1.yaml", import.meta.url), "utf8"),
  ) as { components: { schemas: Record<string, Schema> } };
  const named = (name: string) => contract.components.schemas[name] ?? {};
  const resolved = (s: Schema): Schema =>
    s.$ref === undefined ? s : resolved(named(s.$ref.split("/").at(-1) ?? ""));
  const fieldsOf = (raw: Schema): Record<string, Schema> => {
    const s = resolved(raw);
    return Object.assign({}, ...(s.allOf ?? []).map(fieldsOf), s.properties) as Record<
      string,
      Schema
    >;
  };
  /** One value for each type a field may have, null left out. */
  const samples = (raw: Schema, depth = 0): unknown[] => {
    const s = resolved(raw);
    const other = s.oneOf ?? s.anyOf;
    if (other !== undefined) return other.flatMap((x) => samples(x, depth));
    const types = s.type === undefined ? [] : [s.type].flat();
    if (types.length === 0 && (s.properties ?? s.allOf) !== undefined) types.push("object");
    return types.flatMap((type): unknown[] => {
      if (type === "string") return ["a value no list has"];
      if (type === "integer") return [3];
      if (type === "number") return [3.5];
      if (type === "boolean") return [true];
      if (type === "array") return [[], ...samples(s.items ?? {}, depth + 1).map((x) => [x])];
      if (type !== "object") return [];
      const inner = typeof s.additionalProperties === "object" ? s.additionalProperties : null;
      const fields = depth > 6 ? [] : Object.entries(fieldsOf(s));
      return [
        {},
        ...(inner === null ? [] : samples(inner, depth + 1).map((x) => ({ any: x }))),
        ...fields.flatMap(([name, field]) => samples(field, depth + 1).map((x) => ({ [name]: x }))),
      ];
    });
  };
  const returned: [string, (b: Beepy) => Promise<unknown>, Record<string, unknown>][] = [
    ["PostWriteResult", (b) => b.posts.create({ title: "x" }), { id: ID }],
    ["Post", (b) => b.posts.resolve(ID), { id: ID }],
    ["Ask", (b) => b.asks.get(ASK_ID), { id: ASK_ID, status: "pending" }],
    ["Run", (b) => b.runs.start(RUN), { id: ID }],
    ["KeyInfo", (b) => b.key.get(), {}],
    ["ChannelPage", (b) => b.channels.list(), {}],
  ];
  it.each(returned)("agree for %s", async (name, call, base) => {
    const fields = Object.entries(fieldsOf(named(name)));
    expect(fields.length).toBeGreaterThan(1);
    let tried = 0;
    for (const [field, schema] of fields) {
      if (field in base) continue;
      const allowed = samples(schema);
      expect(allowed.length, `${name}.${field} has a type`).toBeGreaterThan(0);
      for (const value of [null, ...allowed]) {
        const { beepy } = scripted([[200, { ...base, [field]: value }]]);
        expect(await caught(call(beepy)), `${name}.${field}: ${JSON.stringify(value)}`).toBe(
          "no error",
        );
        tried += 1;
      }
      const wrong = allowed.some((x) => typeof x === "string") ? 7 : "text";
      const { beepy } = scripted([[200, { ...base, [field]: wrong }]]);
      expect(await caught(call(beepy)), `${name}.${field}: wrong type`).toMatchObject({
        code: "http_200",
      });
    }
    expect(tried).toBeGreaterThan(fields.length);
  });
});
