// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
// Puts the repository LICENSE into the package being packed and takes it out again afterwards.
// npm runs this in the package folder: `prepack` → `add`, `postpack` → `remove`. The copy is git-ignored.
import { copyFile, rm } from "node:fs/promises";

const license = new URL("../LICENSE", import.meta.url);

switch (process.argv[2]) {
  case "add":
    await copyFile(license, "LICENSE");
    break;
  case "remove":
    await rm("LICENSE", { force: true });
    break;
  default:
    console.error("Usage: node scripts/pack-license.ts add|remove");
    process.exitCode = 64;
}
