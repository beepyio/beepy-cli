// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { approved, type AskCreate } from "../src/index.js";
import { ASK_ID, caught, scripted } from "./helpers.js";

const APPROVE = { key: "approve", label: "Approve" };
const DENY = { key: "deny", label: "Deny" };
const CONFIRM = { key: "confirm", options: [APPROVE, DENY] };
const REGION = { key: "region", options: [{ key: "eu", label: "Europe" }] };
const SENT = { title: "Ship v2.4.1?", kind: "deploy", expires_in: 600, questions: [CONFIRM] };
const answers = { confirm: { options: ["approve"] } };

/** Creates `sent` and gets back an ask with `Approve` that differs from it by `back`. */
const create = (sent: object, back: object, status = 201) => {
  const ask = { id: ASK_ID, ...SENT, ...sent, status: "answered", answer: { answers }, ...back };
  const { beepy, requests } = scripted([[status, ask]]);
  const body = { ...SENT, ...sent } as unknown as AskCreate;
  return { beepy, requests, body };
};

describe("the answer to a new ask must be that ask", () => {
  const others: [string, object, object][] = [
    ["another title", {}, { title: "Order lunch?" }],
    ["another number in the title", {}, { title: "Ship v2.4.2?" }],
    ["the title in capitals", {}, { title: "SHIP V2.4.1?" }],
    [
      "another title without an ASCII letter",
      { title: "部署到生产环境吗？" },
      { title: "删除生产数据库吗？" },
    ],
    ["no title", {}, { title: null }],
    ["no title for one that is only spaces", { title: " " }, { title: undefined }],
    ["no questions", {}, { questions: null }],
    ["another question", {}, { questions: [{ ...CONFIRM, key: "lunch" }] }],
    ["one question more", {}, { questions: [CONFIRM, REGION] }],
    ["one question less", { questions: [CONFIRM, REGION] }, { questions: [CONFIRM] }],
    [
      "questions in another order",
      { questions: [CONFIRM, REGION] },
      { questions: [REGION, CONFIRM] },
    ],
    ["options in another order", {}, { questions: [{ ...CONFIRM, options: [DENY, APPROVE] }] }],
    ["no options", {}, { questions: [{ key: "confirm" }] }],
    [
      "an option key with a space",
      {},
      { questions: [{ ...CONFIRM, options: [{ ...APPROVE, key: "approve " }, DENY] }] },
    ],
    ["a question key in capitals", {}, { questions: [{ ...CONFIRM, key: "CONFIRM" }] }],
  ];
  it.each(others)("%s is http_<status>, once", async (_name, sent, back) => {
    for (const status of [201, 200]) {
      const one = create(sent, back, status);
      expect(await caught(one.beepy.asks.create(one.body))).toMatchObject({
        code: `http_${String(status)}`,
        status,
        problem: null,
      });
      expect(one.requests).toHaveLength(1);
      const two = create(sent, back, status);
      expect(await caught(two.beepy.asks.createAndWait(two.body))).toMatchObject({ status });
      expect(two.requests).toHaveLength(1);
    }
  });

  const same: [string, object, object][] = [
    ["as sent", {}, {}],
    ["a title cleaned", { title: "  Ship\n\tv2.4.1? " }, { title: "Shipv2.4.1?" }],
    [
      "control and bidi characters gone",
      { title: "Ship \u202ev2\u202c\u0085?\u0007" },
      { title: "Ship v2?" },
    ],
    [
      "other spaces",
      { title: "\ufeffShip\u00a0v2\u2009to\u3000prod\u205f" },
      { title: "Ship v2 to prod" },
    ],
    [
      "labels and texts cleaned",
      {},
      {
        text: "x",
        questions: [{ ...CONFIRM, text: "y", options: [{ ...APPROVE, label: "Yes" }, DENY] }],
      },
    ],
  ];
  it.each(same)("%s is that ask", async (_name, sent, back) => {
    const { beepy, body } = create(sent, back);
    expect(approved(await beepy.asks.createAndWait(body))).toBe(true);
  });

  it("no options and an empty list of them are the same", async () => {
    const free = { key: "reason", text: "Why?", allow_text: true };
    const { beepy, body } = create(
      { questions: [free] },
      { questions: [{ ...free, options: [] }] },
    );
    expect((await beepy.asks.create(body)).data.id).toBe(ASK_ID);
  });

  it("compares with what was sent, not with what the caller changed since", async () => {
    const { beepy, body } = create({}, {});
    const call = beepy.asks.create(body);
    (body as { title: string }).title = "Order lunch?";
    expect((await call).data.title).toBe(SENT.title);
  });
});
