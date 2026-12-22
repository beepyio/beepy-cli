// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Installs the packed npm tarballs into an empty project and runs the `beepy` command npm links for them, as a user would.
// Usage: node scripts/smoke-npm.ts [folder with beepyio-sdk-*.tgz and beepyio-cli-*.tgz]
// Without a folder, both workspaces are packed first (build them before). Needs the npm registry for commander / openapi-fetch.
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { smokeMcp } from "./lib/mcp-smoke.ts";

const windows = process.platform === "win32";
const failures: string[] = [];

function check(ok: boolean, what: string): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
}

/** Runs a program; on Windows through cmd.exe, which npm's `.cmd` shims need. Arguments must not contain spaces. */
function run(
  file: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const result = spawnSync(file, args, { cwd, env, encoding: "utf8", shell: windows });
  if (result.error !== undefined) throw result.error;
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

async function packBoth(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "beepy-pack-"));
  const packed = run("npm", ["pack", "--workspaces", "--pack-destination", folder], process.cwd());
  if (packed.code !== 0) throw new Error(`npm pack failed:\n${packed.stderr}`);
  return folder;
}

async function tarball(folder: string, name: "sdk" | "cli"): Promise<string> {
  const file = (await readdir(folder)).find(
    (f) => f.startsWith(`beepyio-${name}-`) && f.endsWith(".tgz"),
  );
  if (file === undefined) throw new Error(`No beepyio-${name}-*.tgz in ${folder}`);
  return join(folder, file);
}

function contents(file: string): string[] {
  // A relative name: Git for Windows' GNU tar reads "C:..." as a remote host.
  const listed = run("tar", ["-tzf", basename(file)], dirname(file));
  if (listed.code !== 0) throw new Error(`tar could not list ${file}:\n${listed.stderr}`);
  return listed.stdout.split(/\r?\n/).filter((line) => line !== "");
}

function checkContents(file: string, name: string, needed: readonly string[]): void {
  const files = contents(file);
  for (const path of ["package/LICENSE", "package/README.md", "package/package.json", ...needed]) {
    check(files.includes(path), `${name} tarball has ${path.slice("package/".length)}`);
  }
  const stray = files.filter((f) => /\.map$|^package\/(src|test|scripts|openapi)\//.test(f));
  check(
    stray.length === 0,
    `${name} tarball has no sources, tests or source maps${stray.length > 0 ? `: ${stray.join(", ")}` : ""}`,
  );
}

const folder = process.argv[2] === undefined ? await packBoth() : resolve(process.argv[2]);
const sdk = await tarball(folder, "sdk");
const cli = await tarball(folder, "cli");
checkContents(sdk, "@beepyio/sdk", ["package/dist/index.js", "package/dist/index.d.ts"]);
checkContents(cli, "@beepyio/cli", ["package/dist/bin/beepy.js", "package/npm-shrinkwrap.json"]);

const project = await mkdtemp(join(tmpdir(), "beepy-smoke-"));
await writeFile(
  join(project, "package.json"),
  `${JSON.stringify({ name: "beepy-smoke", private: true })}\n`,
);
const installed = run("npm", ["install", "--no-audit", "--no-fund", sdk, cli], project);
check(installed.code === 0, "npm installs both tarballs into an empty project");
if (installed.code !== 0) console.log(installed.stderr);

const shim = join(project, "node_modules", ".bin", windows ? "beepy.cmd" : "beepy");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  BEEPY_CONFIG_DIR: project,
  BEEPY_NO_UPDATE_CHECK: "1",
  NO_COLOR: "1",
};
delete env.BEEPY_API_KEY;
const manifest = JSON.parse(
  await readFile(join(project, "node_modules", "@beepyio", "cli", "package.json"), "utf8"),
) as { version: string };

const version = run(shim, ["--version"], project, env);
check(
  version.code === 0 && version.stdout.trim() === manifest.version,
  `beepy --version prints ${manifest.version}`,
);

const help = run(shim, ["--help"], project, env);
check(help.code === 0 && help.stdout.includes("send"), "beepy --help lists the commands");

const dry = run(
  shim,
  ["send", "Smoke", "--channel", "deploys", "--dry-run", "--json"],
  project,
  env,
);
let request: { dry_run?: boolean; method?: string } = {};
try {
  request = JSON.parse(dry.stdout) as typeof request;
} catch {
  // checked below
}
check(
  dry.code === 0 && request.dry_run === true && request.method === "POST",
  "beepy send --dry-run --json, no key, no network",
);

const usage = run(shim, ["send", "--dry-run"], project, env);
check(usage.code === 64, "a usage error exits 64");

await smokeMcp(shim, [], check, windows);

if (failures.length > 0) {
  console.error(`\n${String(failures.length)} check(s) failed.`);
  process.exitCode = 1;
} else {
  console.log(
    `\nnpm smoke test passed (${manifest.version}, ${process.platform}-${process.arch}, Node ${process.versions.node}).`,
  );
}
