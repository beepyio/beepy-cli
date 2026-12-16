// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Builds the single-file `beepy` programs with Bun, packs each as beepy-<os>-<arch>.tar.gz (program + LICENSE) and writes
// SHA256SUMS next to them. Usage: node scripts/build-programs.ts [--out <folder>] [<os>-<arch> ...]
// Needs Bun (the BUN environment variable or `bun` on PATH) and the built SDK (`npm run build`). Bun cross-compiles the Linux
// targets from any machine; the macOS targets are built on macOS so they can be signed.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

/** Release name → Bun target. x64 uses the baseline build: it also runs on CPUs (and emulators) without AVX2. */
export const TARGETS = {
  "darwin-arm64": "bun-darwin-arm64",
  "darwin-x64": "bun-darwin-x64-baseline",
  "linux-arm64": "bun-linux-arm64",
  "linux-x64": "bun-linux-x64-baseline",
} as const;
type Target = keyof typeof TARGETS;

const root = resolve(import.meta.dirname, "..");
const { values, positionals } = parseArgs({
  options: { out: { type: "string", default: "release" } },
  allowPositionals: true,
});
const out = resolve(values.out);
const targets = (positionals.length > 0 ? positionals : Object.keys(TARGETS)) as Target[];
for (const target of targets) {
  if (!(target in TARGETS))
    throw new Error(`Unknown target ${target}; one of ${Object.keys(TARGETS).join(", ")}`);
  if (target.startsWith("darwin-") && process.platform !== "darwin") {
    throw new Error(
      `${target} is built on macOS, where codesign can sign it (Bun's own signature breaks in a cross-build)`,
    );
  }
}

function run(file: string, args: readonly string[], cwd = root): void {
  const result = spawnSync(file, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0)
    throw new Error(`${file} ${args.join(" ")} exited ${String(result.status)}`);
}

/**
 * Owner 0 instead of the build machine's user, and no extended attributes (macOS tar would add Apple-only headers that GNU
 * tar warns about). bsdtar on macOS and GNU tar on Linux spell the owner options differently.
 */
const TAR_FLAGS =
  process.platform === "darwin"
    ? ["--no-xattrs", "--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root"]
    : ["--no-xattrs", "--owner=0", "--group=0", "--numeric-owner"];

const bun = process.env.BUN ?? "bun";
await rm(out, { recursive: true, force: true });
const sums: string[] = [];
for (const target of targets) {
  const stage = join(out, "stage", target);
  await mkdir(stage, { recursive: true });
  run(bun, [
    "build",
    "packages/cli/src/bin/beepy.ts",
    "--compile",
    "--minify",
    `--target=${TARGETS[target]}`,
    // A program a user runs anywhere must not read .env or bunfig.toml from the folder it is started in.
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
    "--outfile",
    join(stage, "beepy"),
  ]);
  if (target.startsWith("darwin-")) {
    // macOS refuses arm64 programs without a valid signature; an ad-hoc one is enough for curl and Homebrew installs.
    run("codesign", ["--remove-signature", join(stage, "beepy")]);
    run("codesign", ["--force", "--sign", "-", join(stage, "beepy")]);
    run("codesign", ["--verify", "--strict", join(stage, "beepy")]);
  }
  await copyFile(join(root, "LICENSE"), join(stage, "LICENSE"));
  const archive = `beepy-${target}.tar.gz`;
  run("tar", [...TAR_FLAGS, "-czf", join(out, archive), "-C", stage, "beepy", "LICENSE"]);
  const digest = createHash("sha256")
    .update(await readFile(join(out, archive)))
    .digest("hex");
  sums.push(`${digest}  ${archive}`);
}
await rm(join(out, "stage"), { recursive: true, force: true });
await writeFile(join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);
console.log(`\n${sums.join("\n")}\nWritten to ${out}`);
