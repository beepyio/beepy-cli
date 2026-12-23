// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it, test } from "vitest";
// The example of "Test your code" in README.md, word for word but for the import of `test`.
import { approved, type Beepy } from "@beepyio/sdk";
import { createFakeBeepy } from "@beepyio/sdk/testing";

async function deploy(beepy: Beepy, version: string) {
  const options = [
    { key: "approve", label: "Approve", recommended: true },
    { key: "deny", label: "Deny", recommended: false },
  ];
  const result = await beepy.asks.createAndWait({
    title: `Ship ${version}?`,
    kind: "deploy",
    expires_in: 600,
    questions: [{ key: "confirm", options, multi: false, allow_text: false }],
  });
  return approved(result);
}

test("approved", async () => {
  const fake = createFakeBeepy();
  fake.approve();
  assert.equal(await deploy(fake.client, "v2.4.1"), true);
  assert.equal(fake.sentAsks[0]?.title, "Ship v2.4.1?");
});

test("denied", async () => {
  const fake = createFakeBeepy();
  fake.deny();
  assert.equal(await deploy(fake.client, "v2.4.1"), false);
  assert.equal(fake.sentAsks.length, 1);
});
// The end of the example.

it("is what README.md shows", () => {
  const read = (path: string) => readFileSync(resolve(import.meta.dirname, path), "utf8");
  const [, rest = ""] = read("readme.test.ts").split("but for the import of `test`.\n");
  const [example = ""] = rest.split("// The end of the example.");
  const start = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\n';
  expect(read("../README.md")).toContain(`\`\`\`ts\n${start}${example}\`\`\`\n`);
});
