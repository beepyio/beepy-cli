// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findInternalMarkers, firstInternalText } from "../scripts/openapi-guard.ts";
import { sourceOf, syncContract } from "../scripts/openapi-sync.ts";

describe("the vendored contract", () => {
  it("holds no comments and no internal markers", () => {
    const source = readFileSync(new URL("../openapi/public.v1.yaml", import.meta.url), "utf8");
    expect(findInternalMarkers(source)).toEqual([]);
  });
});

describe("findInternalMarkers", () => {
  it("finds comments, internal extensions and internal references in texts", () => {
    const source = [
      "# a note for the team",
      "openapi: 3.1.0",
      "info:",
      "  title: Example",
      "  description: Rules are in the design note.",
      "paths:",
      "  /v1/things:",
      "    get:",
      "      x-status: later",
      "      summary: List things (ab-12)",
      "",
    ].join("\n");

    expect(findInternalMarkers(source)).toEqual([
      { where: "comment", text: "# a note for the team" },
      { where: "/info/description", text: "design note" },
      { where: "/paths/~1v1~1things/get/x-status", text: "x-status" },
      { where: "/paths/~1v1~1things/get/summary", text: "ab-12" },
    ]);
  });

  it("keeps public text, markdown headings in block texts and example values", () => {
    const source = [
      "openapi: 3.1.0",
      "info:",
      "  title: Example",
      "  description: |",
      "    # Overview",
      "    Times are UTF-8 strings; hashes are SHA-256.",
      "components:",
      "  examples:",
      "    run:",
      "      value:",
      "        name: build-01",
      "",
    ].join("\n");

    expect(findInternalMarkers(source)).toEqual([]);
  });

  it("reads every string under an x-* extension, not only titles and descriptions", () => {
    const source = [
      "openapi: 3.1.0",
      "paths:",
      "  /v1/things:",
      "    post:",
      "      x-rate-limit: 20 calls a minute, then `429 rate_limited` (review S-3).",
      "      x-audit:",
      "        note: Logged (decisions 2026-12-15, review 4).",
      "      x-error-codes: [rate_limited]",
      '      description: No step-up (decisions "No step-up for customer accounts").',
      "      responses:",
      "        '200':",
      "          description: OK",
      "          content:",
      "            application/json:",
      "              schema:",
      "                properties:",
      "                  note:",
      "                    type: string",
      "                    default: review 4",
      "",
    ].join("\n");

    expect(findInternalMarkers(source)).toEqual([
      { where: "/paths/~1v1~1things/post/x-rate-limit", text: "review S-3" },
      { where: "/paths/~1v1~1things/post/x-audit/note", text: "decisions 2026" },
      { where: "/paths/~1v1~1things/post/description", text: 'decisions "' },
    ]);
  });
});

describe("firstInternalText", () => {
  it.each([
    ["Fixed in ab-fix-12.", "ab-fix-12"],
    ["See docs-3 for the layout.", "docs-3"],
    ["As agreed (decision 2026-01-05).", "decision 2026"],
    ["Changed on 2026-01-05 after a talk.", "2026-01-05"],
    ["The founder asked for it.", "founder"],
    ["Owned by the pm.", "pm"],
    ["Raised in review 4.", "review 4"],
    ["Raised in review S-3.", "review S-3"],
    ["Raised in review S3.", "review S3"],
    ['As agreed (decisions "Sign-in without an app").', 'decisions "'],
    ["As agreed (decisions 2026-01-05, 2026-01-06).", "decisions 2026"],
    ["Answer to Q13.", "Q13"],
    ["Rule O9-2 applies.", "O9-2"],
    ["Open point QA1 and DM-3.", "QA1"],
    ["Settled in round 2.", "round 2"],
    ["Explained in chapter 7.", "chapter 7"],
    ["Kept (decided earlier).", "(decided"],
    ["Built in step B2.", "step B2"],
    ["Screens not drawn yet.", "not drawn"],
    ["Tracked as T-AB12.", "T-AB12"],
    ["Asked by Product Design.", "Product Design"],
    ["Status: PROPOSAL.", "PROPOSAL"],
    ["Screen B17 shows it.", "B17"],
    ["Item K7 first, then the founder.", "K7"],
  ])("flags %j", (text, marker) => {
    expect(firstInternalText(text)).toBe(marker);
  });

  it.each([
    "Times are ISO 8601 strings like 2026-01-05T10:00:00Z.",
    "Version v2.4.1 uses PKCE with S256.",
    "A proposal waits for an answer.",
    "Hashes are SHA-256; text is UTF-8.",
    "Returns at most 100 items per page.",
  ])("keeps %j", (text) => {
    expect(firstInternalText(text)).toBeNull();
  });

  it("names the earliest marker of either half", () => {
    expect(firstInternalText("B17 before the founder")).toBe("B17");
    expect(firstInternalText("the founder before B17")).toBe("founder");
  });
});

describe("openapi-sync", () => {
  it("takes the published file from the argument, else from BEEPY_OPENAPI_FILE", () => {
    const env = { BEEPY_OPENAPI_FILE: "/exports/public.v1.yaml" };
    expect(sourceOf(["./public.v1.yaml"], env)).toBe("./public.v1.yaml");
    expect(sourceOf([], env)).toBe("/exports/public.v1.yaml");
    expect(sourceOf([], {})).toBeNull();
    expect(sourceOf([], { BEEPY_OPENAPI_FILE: "  " })).toBeNull();
  });

  it("copies a clean file and refuses one the guard flags, leaving the copy as it was", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openapi-sync-"));
    const target = join(dir, "copy.yaml");
    const clean = join(dir, "clean.yaml");
    const dirty = join(dir, "dirty.yaml");
    writeFileSync(target, "old\n");
    writeFileSync(clean, "openapi: 3.1.0\ninfo:\n  title: Example\n");
    writeFileSync(dirty, "# a note for the team\nopenapi: 3.1.0\n");

    expect(await syncContract(dirty, target)).toEqual({
      copied: false,
      findings: [{ where: "comment", text: "# a note for the team" }],
    });
    expect(readFileSync(target, "utf8")).toBe("old\n");
    expect(await syncContract(clean, target)).toEqual({ copied: true });
    expect(readFileSync(target, "utf8")).toBe(readFileSync(clean, "utf8"));
  });
});
