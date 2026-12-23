// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");

// `npm run lint` checks the TypeScript and JavaScript files; this one also sees the shell scripts and the generated types.
describe("the license lines", () => {
  it("open every source file, under the shebang if there is one", () => {
    const files = execFileSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "*.ts", "*.js", "*.mjs", "*.sh"],
      { cwd: ROOT, encoding: "utf8" },
    )
      .split("\n")
      .filter((file) => file !== "");
    expect(files.length).toBeGreaterThan(100);
    const without = files.filter((file) => {
      const mark = file.endsWith(".sh") ? "#" : "//";
      const lines = `${mark} SPDX-License-Identifier: MIT\n${mark} Copyright (c) 2026 Joystery Ltd\n`;
      const text = readFileSync(resolve(ROOT, file), "utf8").replace(/^#![^\n]*\n/, "");
      return !text.startsWith(lines);
    });
    expect(without).toEqual([]);
  });
});
