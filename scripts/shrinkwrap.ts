// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Writes the package's npm-shrinkwrap.json from the workspace package-lock.json and takes it out again afterwards, so
// `npm install -g` gets the exact dependency tree CI tested. npm runs this in the package folder: `prepack` → `add`,
// `postpack` → `remove`. The file is git-ignored: it is made from the lockfile on every pack and never goes stale.
import { readFile, rm, writeFile } from "node:fs/promises";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { shrinkwrapFor, type Lockfile } from "./lib/shrinkwrap.ts";

const root = new URL("../", import.meta.url);
const FILE = "npm-shrinkwrap.json";

switch (process.argv[2]) {
  case "add": {
    const lock = JSON.parse(await readFile(new URL("package-lock.json", root), "utf8")) as Lockfile;
    const workspace = relative(fileURLToPath(root), process.cwd()).split("\\").join("/");
    await writeFile(FILE, `${JSON.stringify(shrinkwrapFor(lock, workspace), null, 2)}\n`);
    break;
  }
  case "remove":
    await rm(FILE, { force: true });
    break;
  default:
    console.error("Usage: node scripts/shrinkwrap.ts add|remove");
    process.exitCode = 64;
}
