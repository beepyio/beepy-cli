import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findInternalMarkers } from "../scripts/openapi-guard.ts";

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
});
