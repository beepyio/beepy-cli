// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import type { Ask, AskCreate, PostCreate, RunEnd } from "../src/index.js";

// `npm run typecheck` is the judge here: each of these is a request the API takes.
describe("the types of a JSON object the caller fills", () => {
  it("take any object as body and as metadata", () => {
    const post: PostCreate = { title: "Built", body: { build: 42, ok: true, steps: ["a", null] } };
    const end: RunEnd = { result: "succeeded", body: { tests: { passed: 12 } } };
    const metadata: NonNullable<AskCreate["metadata"]> = { deploy_id: "8841", tries: 2 };
    const back: NonNullable<Ask["metadata"]> = metadata;
    expect([post.body, end.body, back.deploy_id]).toEqual([
      { build: 42, ok: true, steps: ["a", null] },
      { tests: { passed: 12 } },
      "8841",
    ]);
  });
});
