// Copies the published Beepy public API contract into openapi/public.v1.yaml.
// Usage: npm run openapi:sync -w @beepyio/sdk -- <path or https URL of public.v1.yaml>, then npm run generate.
import { readFile, writeFile } from "node:fs/promises";
import { findInternalMarkers } from "./openapi-guard.ts";

const target = new URL("../openapi/public.v1.yaml", import.meta.url);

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

const source = process.argv[2];
if (source === undefined) {
  console.error("usage: openapi-sync <path or https URL of public.v1.yaml>");
  process.exitCode = 2;
} else {
  const text = await readSource(source);
  const findings = findInternalMarkers(text);
  if (findings.length > 0) {
    console.error("not copied, the file holds text that is not for publication:");
    for (const finding of findings) {
      console.error(`  ${finding.where}: ${finding.text}`);
    }
    process.exitCode = 1;
  } else {
    await writeFile(target, text);
    console.log("openapi/public.v1.yaml updated; now run: npm run generate");
  }
}
