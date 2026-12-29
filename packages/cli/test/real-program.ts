// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";

const packages = resolve(import.meta.dirname, "../..");

/** The sources as JavaScript. */
function compile(from: string, to: string): void {
  for (const file of readdirSync(from, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts") || file.endsWith(".d.ts")) continue;
    const { outputText } = ts.transpileModule(readFileSync(join(from, file), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 },
    });
    const out = join(to, file.replace(/\.ts$/, ".js"));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, outputText);
  }
}

/**
 * The CLI as a program of its own, for what only a real process shows: signals, and how it ends. Returns a new folder
 * with the sources of the CLI as JavaScript in `cli/`; the caller removes it.
 */
export function buildProgram(): string {
  const dir = mkdtempSync(join(tmpdir(), "beepy-program-"));
  const sdk = join(dir, "node_modules/@beepyio/sdk");
  compile(join(packages, "cli/src"), join(dir, "cli"));
  compile(join(packages, "sdk/src"), join(sdk, "dist"));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  cpSync(join(packages, "sdk/package.json"), join(sdk, "package.json"));
  for (const one of ["cli", "sdk"]) {
    const { dependencies = {} } = JSON.parse(
      readFileSync(join(packages, one, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    for (const name of Object.keys(dependencies))
      if (name !== "@beepyio/sdk")
        symlinkSync(
          resolve(packages, "../node_modules", name),
          join(dir, "node_modules", name),
          "junction",
        );
  }
  return dir;
}
