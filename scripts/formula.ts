// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Writes the Homebrew formula for a release from its SHA256SUMS.
// Usage: node scripts/formula.ts --version <x.y.z> --sums <SHA256SUMS> [--base-url <folder URL>] [--out beepy.rb]
// The base URL defaults to the version's GitHub release; a file:// URL lets a local tap try the formula before a release.
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { parseSums, renderFormula } from "./lib/release.ts";

const { values } = parseArgs({
  options: {
    version: { type: "string" },
    sums: { type: "string" },
    "base-url": { type: "string" },
    out: { type: "string" },
  },
});
if (values.version === undefined || values.sums === undefined) {
  console.error(
    "Usage: node scripts/formula.ts --version <x.y.z> --sums <SHA256SUMS> [--base-url <URL>] [--out <file>]",
  );
  process.exit(64);
}
const formula = renderFormula(
  values.version.replace(/^v/, ""),
  parseSums(await readFile(values.sums, "utf8")),
  values["base-url"]?.replace(/\/$/, ""),
);
if (values.out === undefined) process.stdout.write(formula);
else await writeFile(values.out, formula);
