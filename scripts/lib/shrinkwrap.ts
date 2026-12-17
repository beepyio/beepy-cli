// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
/** Builds a published package's `npm-shrinkwrap.json` from the workspace lockfile: no file or process access here. */

const REGISTRY = "https://registry.npmjs.org/";

/** One entry of a lockfile v3 `packages` map. */
export interface LockEntry {
  readonly version?: string;
  readonly resolved?: string;
  readonly integrity?: string;
  readonly link?: boolean;
  readonly dev?: boolean;
  readonly devOptional?: boolean;
  readonly peer?: boolean;
  readonly extraneous?: boolean;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly [field: string]: unknown;
}

export interface Lockfile {
  readonly name?: string;
  readonly version?: string;
  readonly lockfileVersion: number;
  readonly requires?: boolean;
  readonly packages: Readonly<Record<string, LockEntry>>;
}

/** The folder whose `node_modules` Node looks in next: `a/node_modules/b` → `a`; a top-level package → the root (""). */
function parent(dir: string): string {
  const cut = dir.lastIndexOf("/node_modules/");
  return cut === -1 ? "" : dir.slice(0, cut);
}

/** Where Node finds `name` from the package at `from`: its own `node_modules`, then each parent's, up to the root. */
function locate(lock: Lockfile, from: string, name: string): string | null {
  for (let dir = from; ; dir = parent(dir)) {
    const at = `${dir === "" ? "" : `${dir}/`}node_modules/${name}`;
    if (lock.packages[at] !== undefined) return at;
    if (dir === "") return null;
  }
}

/** Flags that describe the workspace's own install (dev tools, peers), not what a user of the package gets. */
const WORKSPACE_FLAGS = new Set(["dev", "devOptional", "peer", "extraneous"]);

function installable(entry: LockEntry, drop: readonly string[] = []): LockEntry {
  return Object.fromEntries(
    Object.entries(entry).filter(([field]) => !WORKSPACE_FLAGS.has(field) && !drop.includes(field)),
  );
}

/** The path a package found at `at` (root lockfile) gets inside the published package. */
function inside(at: string): string {
  return at.slice(at.indexOf("node_modules/"));
}

/** The registry address npm publishes a package version's tarball at (`@scope/name` → `@scope/name/-/name-1.0.0.tgz`). */
export function registryTarball(name: string, version: string): string {
  return `${REGISTRY}${name}/-/${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`;
}

/**
 * The shrinkwrap for the workspace at `workspace` (such as `packages/cli`): every package its runtime dependencies pull
 * in, with the version, registry address and integrity the workspace lockfile has, so `npm install -g` gets exactly what
 * was tested. npm installs only what a dependency's shrinkwrap lists, so a workspace dependency (another package of
 * this repository, published from the same release) is listed too: by its exact version and registry address, without
 * an integrity hash, which exists only once it is published.
 */
export function shrinkwrapFor(lock: Lockfile, workspace: string): Lockfile {
  if (lock.lockfileVersion !== 3) throw new Error("Needs a lockfile v3 (npm 9 or later).");
  const root = lock.packages[workspace];
  if (root === undefined) throw new Error(`No workspace ${workspace} in the lockfile.`);
  const out: Record<string, LockEntry> = {};
  const seen = new Set<string>();
  const put = (path: string, entry: LockEntry): void => {
    const before = out[path];
    if (before !== undefined && before.version !== entry.version)
      throw new Error(
        `${path} is needed in two versions: ${String(before.version)} and ${String(entry.version)}.`,
      );
    out[path] = entry;
  };
  const visit = (from: string, entry: LockEntry): void => {
    const names = { ...entry.dependencies, ...entry.optionalDependencies };
    for (const name of Object.keys(names)) {
      const at = locate(lock, from, name);
      if (at === null) {
        if (entry.optionalDependencies?.[name] !== undefined) continue;
        throw new Error(`${name} (needed by ${from}) is not in the lockfile.`);
      }
      if (seen.has(at)) continue;
      seen.add(at);
      const found = lock.packages[at] ?? {};
      if (found.link === true) {
        const real = found.resolved ?? "";
        const target = lock.packages[real];
        if (target?.version === undefined)
          throw new Error(`Workspace ${real} is not in the lockfile with a version.`);
        // A workspace's own entry carries its name; an installed package's entry does not.
        const own = installable(target, ["name"]);
        put(inside(at), { ...own, resolved: registryTarball(name, target.version) });
        visit(real, target);
        continue;
      }
      if (found.resolved?.startsWith(REGISTRY) !== true || typeof found.integrity !== "string")
        throw new Error(`${at} does not come from ${REGISTRY} with an integrity hash.`);
      put(inside(at), installable(found));
      visit(at, found);
    }
  };
  visit(workspace, root);
  const packages: Record<string, LockEntry> = { "": installable(root) };
  for (const path of Object.keys(out).sort()) packages[path] = out[path] ?? {};
  return {
    name: String(root.name),
    version: String(root.version),
    lockfileVersion: 3,
    requires: true,
    packages,
  };
}
