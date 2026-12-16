// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Builds a test version for trying a change before a release; nothing is published.
// Usage: npm run build:test → test-build/: both npm tarballs and, on macOS and Linux with Bun installed, the single-file program
// for this computer. The version is <package version>-test.<commit count>.g<commit>[.dirty], so `beepy --version` names the build.
import { spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const out = join(root, "test-build");
const windows = process.platform === "win32";

function run(file: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): string {
  const result = spawnSync(file, args, { cwd: root, env, encoding: "utf8", shell: windows });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${file} ${args.join(" ")} exited ${String(result.status)}\n${result.stderr}`);
  }
  return result.stdout.trim();
}

const base = (
  JSON.parse(await readFile(join(root, "packages/cli/package.json"), "utf8")) as { version: string }
).version;
const count = run("git", ["rev-list", "--count", "HEAD"]);
const commit = run("git", ["rev-parse", "--short=7", "HEAD"]);
const dirty = run("git", ["status", "--porcelain", "--untracked-files=no"]) === "" ? "" : ".dirty";
const version = `${base.replace(/-.*$/, "")}-test.${count}.g${commit}${dirty}`;

/** The files that carry the version; each is put back as it was, whatever happens. */
const files = [
  "packages/cli/package.json",
  "packages/sdk/package.json",
  "packages/cli/src/core/version.ts",
  "packages/sdk/src/version.ts",
].map((path) => join(root, path));
const originals = await Promise.all(files.map((path) => readFile(path, "utf8")));

async function setVersion(): Promise<void> {
  for (const [i, path] of files.entries()) {
    const text = originals[i] ?? "";
    if (path.endsWith(".json")) {
      const manifest = JSON.parse(text) as {
        version: string;
        dependencies?: Record<string, string>;
      };
      manifest.version = version;
      if (manifest.dependencies?.["@beepyio/sdk"] !== undefined)
        manifest.dependencies["@beepyio/sdk"] = version;
      await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
    } else {
      await writeFile(
        path,
        text.replace(
          /"[^"]*"; \/\/ x-release-please-version/,
          `"${version}"; // x-release-please-version`,
        ),
      );
    }
  }
}

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
try {
  await setVersion();
  run("npm", ["run", "build"]);
  run("npm", ["pack", "--workspaces", "--pack-destination", out]);
  const target = `${process.platform}-${process.arch}`;
  if (
    (process.platform === "darwin" || process.platform === "linux") &&
    ["arm64", "x64"].includes(process.arch)
  ) {
    const bun = process.env.BUN ?? "bun";
    if (spawnSync(bun, ["--version"], { shell: windows }).status === 0) {
      run("node", ["scripts/build-programs.ts", "--out", join(out, "program"), target]);
      run("tar", ["-xzf", join(out, "program", `beepy-${target}.tar.gz`), "-C", out, "beepy"]);
      await rm(join(out, "program"), { recursive: true, force: true });
    } else {
      console.log("Bun not found: no single-file program (set BUN or put bun on PATH).");
    }
  }
} finally {
  await Promise.all(files.map((path, i) => writeFile(path, originals[i] ?? "")));
  run("npm", ["run", "build"]);
}
console.log(
  `\nTest build ${version} in ${out}:\n${(await readdir(out)).map((f) => `  ${f}`).join("\n")}`,
);
