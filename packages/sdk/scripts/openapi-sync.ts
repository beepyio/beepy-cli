// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Copies the published Beepy public API contract into openapi/public.v1.yaml, after the guard has checked it.
// Usage: npm run openapi:sync -w @beepyio/sdk -- <published public.v1.yaml>, or set BEEPY_OPENAPI_FILE; then npm run generate.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { findInternalMarkers, type Finding } from "./openapi-guard.ts";

/** The environment variable that names the published contract when no argument is given. */
export const SOURCE_ENV = "BEEPY_OPENAPI_FILE";

const TARGET = new URL("../openapi/public.v1.yaml", import.meta.url);

/** The contract to copy: the first argument, else {@link SOURCE_ENV}; null when neither is given. */
export function sourceOf(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const source = (args[0] ?? env[SOURCE_ENV] ?? "").trim();
  return source === "" ? null : source;
}

async function readSource(source: string): Promise<string> {
  if (!source.startsWith("https://")) {
    return readFile(source, "utf8");
  }
  const response = await fetch(source);
  if (!response.ok) {
    throw new Error(`GET ${source} answered ${String(response.status)}`);
  }
  return response.text();
}

export type SyncResult =
  { readonly copied: true } | { readonly copied: false; readonly findings: readonly Finding[] };

/** Copies `source` over `target` only when the guard finds nothing that is not for publication. */
export async function syncContract(source: string, target: URL | string): Promise<SyncResult> {
  const text = await readSource(source);
  const findings = findInternalMarkers(text);
  if (findings.length > 0) return { copied: false, findings };
  await writeFile(target, text);
  return { copied: true };
}

async function main(): Promise<void> {
  const source = sourceOf(process.argv.slice(2), process.env);
  if (source === null) {
    console.error(`usage: openapi-sync <published public.v1.yaml>, or set ${SOURCE_ENV}`);
    process.exitCode = 2;
    return;
  }
  const result = await syncContract(source, TARGET);
  if (!result.copied) {
    console.error("not copied, the file holds text that is not for publication:");
    for (const finding of result.findings) {
      console.error(`  ${finding.where}: ${finding.text}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log("openapi/public.v1.yaml updated; now run: npm run generate");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
