import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findInternalMarkers } from "../scripts/openapi-guard.ts";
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
