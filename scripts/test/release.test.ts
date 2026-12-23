// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { parseSums, releaseUrl, renderFormula } from "../lib/release.ts";

const sha = (c: string) => c.repeat(64);
const SUMS = [
  `${sha("a")}  beepy-darwin-arm64.tar.gz`,
  `${sha("b")}  beepy-darwin-x64.tar.gz`,
  `${sha("c")} *beepy-linux-arm64.tar.gz`,
  `${sha("d")}  beepy-linux-x64.tar.gz`,
  "",
].join("\n");

describe("parseSums", () => {
  it("reads sha256sum lines in text and binary form, and refuses anything else", () => {
    const sums = parseSums(SUMS);
    expect(sums.get("beepy-linux-arm64.tar.gz")).toBe(sha("c"));
    expect(sums.size).toBe(4);
    expect(() => parseSums("not a checksum line")).toThrow(/Not a SHA256SUMS line/);
  });
});

describe("renderFormula", () => {
  it("pins each program's SHA-256 under the right OS and CPU, from the version's release", () => {
    const formula = renderFormula("1.2.3", parseSums(SUMS));
    const url = releaseUrl("1.2.3");
    expect(url).toBe("https://github.com/beepyio/beepy-cli/releases/download/v1.2.3");
    expect(formula).toContain('version "1.2.3"');
    expect(formula).toContain(
      `  on_macos do\n    on_arm do\n      url "${url}/beepy-darwin-arm64.tar.gz"\n      sha256 "${sha("a")}"\n    end\n    on_intel do\n      url "${url}/beepy-darwin-x64.tar.gz"\n      sha256 "${sha("b")}"`,
    );
    expect(formula).toContain(
      `  on_linux do\n    on_arm do\n      url "${url}/beepy-linux-arm64.tar.gz"\n      sha256 "${sha("c")}"\n    end\n    on_intel do\n      url "${url}/beepy-linux-x64.tar.gz"\n      sha256 "${sha("d")}"`,
    );
    expect(formula).toContain('assert_match version.to_s, shell_output("#{bin}/beepy --version")');
    // Homebrew's style check allows 118 characters a line.
    expect(Math.max(...formula.split("\n").map((line) => line.length))).toBeLessThanOrEqual(118);
  });

  it("takes another base URL, and refuses a missing program or a bad version", () => {
    expect(renderFormula("1.2.3", parseSums(SUMS), "file:///tmp/release")).toContain(
      'url "file:///tmp/release/beepy-linux-x64.tar.gz"',
    );
    const three = parseSums(SUMS.split("\n").slice(1).join("\n"));
    expect(() => renderFormula("1.2.3", three)).toThrow(/beepy-darwin-arm64/);
    expect(() => renderFormula("latest", parseSums(SUMS))).toThrow(/Not a release version/);
  });
});
