// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { approved, type Ask, type AskAnswer, type WaitResult } from "../src/index.js";

const CONFIRM = {
  key: "confirm",
  options: [
    { key: "approve", label: "Approve", recommended: true },
    { key: "deny", label: "Deny", recommended: false },
  ],
  multi: false,
  allow_text: false,
};

const pending = (over: Partial<Ask> = {}): Ask => ({
  id: "0193f0a9-1111-7aaa-8bbb-000000000001",
  post_id: "0193f0a9-1111-7aaa-8bbb-000000000002",
  channel_id: null,
  kind: "deploy",
  title: "Ship v2.4.1 to production?",
  text: null,
  questions: [CONFIRM],
  ref: null,
  tags: [],
  tone: "neutral",
  status: "pending",
  expires_at: "2026-12-09T14:52:00Z",
  answer: null,
  created_at: "2026-12-09T14:42:00Z",
  ...over,
});

const answer = (answers: AskAnswer["answers"], over: Partial<AskAnswer> = {}): AskAnswer => ({
  answers,
  answered_by: { first_name: "Dana", last_name: "Whitfield" },
  answered_at: "2026-12-09T14:43:12Z",
  answered_as: "recipient",
  source: "app",
  ...over,
});

const answeredWith = (answers: AskAnswer["answers"], over: Partial<AskAnswer> = {}): Ask =>
  pending({ status: "answered", answer: answer(answers, over) });

const APPROVED = answeredWith({ confirm: { options: ["approve"] } });
const DENIED = answeredWith({ confirm: { options: ["deny"] } });

describe("approved", () => {
  it("is true only for an answered ask whose confirm question chose approve", () => {
    expect(approved(APPROVED)).toBe(true);
    expect(approved({ ask: APPROVED, end: "answered" })).toBe(true);
  });

  it("is false for Deny, a text answer, an empty answer or another question's approve", () => {
    expect(approved(DENIED)).toBe(false);
    expect(approved(answeredWith({ confirm: { text: "approve" } }))).toBe(false);
    expect(approved(answeredWith({ confirm: {} }))).toBe(false);
    expect(approved(answeredWith({}))).toBe(false);
    expect(approved(answeredWith({ other: { options: ["approve"] } }))).toBe(false);
  });

  it("is false for a multi-select answer that chose approve and another option", () => {
    expect(approved(answeredWith({ confirm: { options: ["approve", "deny"] } }))).toBe(false);
    expect(approved(answeredWith({ confirm: { options: ["deny", "approve"] } }))).toBe(false);
    expect(
      approved(answeredWith({ q: { options: ["ship", "hold"] } }), {
        question: "q",
        option: "ship",
      }),
    ).toBe(false);
    expect(
      approved(answeredWith({ q: { options: ["ship"] } }), { question: "q", option: "ship" }),
    ).toBe(true);
  });

  // The caller that checks only `end === "answered"`, or only `ask.status`, must not get a yes from a pending ask.
  it("is false for a pending ask, whatever stray answer it carries", () => {
    expect(approved(pending())).toBe(false);
    expect(approved(pending({ answer: answer({ confirm: { options: ["approve"] } }) }))).toBe(
      false,
    );
  });

  it("is false for every wait end but answered", () => {
    const ends: WaitResult["end"][] = ["open", "expired", "cancelled", "aborted"];
    for (const end of ends) {
      expect(approved({ ask: pending(), end })).toBe(false);
      // Even when the ask in the result already holds an approve, the wait did not end on it.
      expect(approved({ ask: APPROVED, end })).toBe(false);
    }
    expect(approved({ ask: pending(), end: "answered" })).toBe(false);
  });

  it("is false for an expired or cancelled ask and for no ask at all", () => {
    expect(approved(pending({ status: "expired" }))).toBe(false);
    expect(approved(pending({ status: "cancelled" }))).toBe(false);
    expect(approved(null)).toBe(false);
    expect(approved(undefined)).toBe(false);
  });

  it("reads another question and option when named", () => {
    const ask = answeredWith({ ship: { options: ["go"] } });
    expect(approved(ask, { question: "ship", option: "go" })).toBe(true);
    expect(approved(ask, { question: "ship" })).toBe(false);
    expect(approved(ask)).toBe(false);
  });

  it("counts a test key's answer and a stand-in's answer, as the fields say", () => {
    const test = answeredWith(
      { confirm: { options: ["approve"] } },
      { source: "test", answered_by: null },
    );
    const standIn = answeredWith(
      { confirm: { options: ["approve"] } },
      { answered_as: "stand_in" },
    );
    expect(approved(test)).toBe(true);
    expect(approved(standIn)).toBe(true);
  });
});
