// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { readdir, readFile, rmdir, stat } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { checkConfigDir, configDir, writePrivate } from "./key-store.js";
import type { Runtime } from "./runtime.js";

/**
 * The folders `beepy agent setup` made (`.claude/skills`, `.cursor/rules`, `.codex`, …), kept in beepy's own config
 * folder so `beepy agent remove` can take them out again once they are empty. A folder that was there before setup is
 * never listed, so remove never deletes it, even when it is empty.
 */

const FILE = "agent-folders.json";
const VERSION = 1;

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The folders setup made, as absolute paths. A missing or unreadable list, or one in a config folder others may write,
 * counts as empty: nothing is deleted.
 */
async function readMade(rt: Runtime): Promise<Set<string>> {
  try {
    await checkConfigDir(rt);
    const raw = JSON.parse(await readFile(join(configDir(rt), FILE), "utf8")) as unknown;
    const folders = (raw as { folders?: unknown } | null)?.folders;
    return new Set(Array.isArray(folders) ? folders.filter((f) => typeof f === "string") : []);
  } catch {
    return new Set();
  }
}

async function writeMade(rt: Runtime, made: ReadonlySet<string>): Promise<void> {
  await writePrivate(rt, FILE, { version: VERSION, folders: [...made].sort() });
}

/** `dir` and the folders above it that do not exist yet: what `mkdir -p dir` is about to make. */
export async function missingFolders(dir: string): Promise<string[]> {
  const missing: string[] = [];
  let current = dir;
  while (!(await exists(current))) {
    missing.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return missing;
}

/** Notes folders setup has just made. Best effort: when the list cannot be written, remove leaves them in place. */
export async function rememberFolders(rt: Runtime, made: readonly string[]): Promise<void> {
  if (made.length === 0) return;
  const all = await readMade(rt);
  for (const dir of made) all.add(dir);
  try {
    await writeMade(rt, all);
  } catch {
    // Not written: the folders stay after remove, which is the safe side.
  }
}

const depth = (path: string) => path.split(sep).length;

/**
 * The folders remove takes out after deleting `deleted`: folders setup made, above one of `paths`, that hold nothing
 * else once those files (and the deeper folders) are gone. `alwaysOwn` are beepy's own folders (the skill's `beepy`
 * folder), taken out when empty even if no list names them. Deepest first.
 */
export async function foldersToRemove(
  rt: Runtime,
  paths: readonly string[],
  deleted: readonly string[],
  alwaysOwn: readonly string[] = [],
): Promise<string[]> {
  const made = await readMade(rt);
  const candidates = new Set<string>();
  for (const own of alwaysOwn) candidates.add(own);
  for (const path of paths) {
    let dir = dirname(path);
    while (made.has(dir) || candidates.has(dir)) {
      candidates.add(dir);
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  const gone = new Set(deleted);
  const chosen: string[] = [];
  for (const dir of [...candidates].sort((a, b) => depth(b) - depth(a) || a.localeCompare(b))) {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    if (entries.every((name) => gone.has(join(dir, name)))) {
      chosen.push(dir);
      gone.add(dir);
    }
  }
  return chosen;
}

/** Deletes the chosen folders (deepest first; one that is no longer empty stays) and drops them from the list. */
export async function removeFolders(rt: Runtime, folders: readonly string[]): Promise<void> {
  if (folders.length === 0) return;
  const made = await readMade(rt);
  for (const dir of folders) {
    try {
      await rmdir(dir);
    } catch {
      // Something was added in the meantime, or it is gone already: left as it is.
    }
    if (!(await exists(dir))) made.delete(dir);
  }
  try {
    await writeMade(rt, made);
  } catch {
    // The list keeps folders that are gone; a later remove skips them.
  }
}
