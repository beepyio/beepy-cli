// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  registryTarball,
  shrinkwrapFor,
  type LockEntry,
  type Lockfile,
} from "../lib/shrinkwrap.ts";

const REG = "https://registry.npmjs.org/";
const hash = (c: string) => `sha512-${c.repeat(86)}==`;
const from = (name: string, version: string) => ({
  version,
  resolved: registryTarball(name, version),
  integrity: hash(name.charAt(0)),
  license: "MIT",
});

/** A workspace lockfile: `app` needs `lib` (a workspace) and `a`; `lib` needs `b`; `a` needs its own `b`; dev tools too. */
const LOCK: Lockfile = {
  name: "workspace",
  lockfileVersion: 3,
  requires: true,
  packages: {
    "": { name: "workspace", workspaces: ["packages/app", "packages/lib"] },
    "packages/app": {
      name: "@s/app",
      version: "1.2.0",
      dependencies: { "@s/lib": "1.2.0", a: "1.0.0" },
      optionalDependencies: { gone: "1.0.0" },
      bin: { app: "dist/app.js" },
    },
    "packages/lib": {
      name: "@s/lib",
      version: "1.2.0",
      license: "MIT",
      dependencies: { b: "^2.0.0" },
    },
    "node_modules/@s/app": { resolved: "packages/app", link: true },
    "node_modules/@s/lib": { resolved: "packages/lib", link: true },
    "node_modules/a": { ...from("a", "1.0.0"), dependencies: { b: "^1.0.0" } },
    "node_modules/a/node_modules/b": from("b", "1.4.0"),
    "node_modules/b": { ...from("b", "2.1.0"), peer: true },
    "node_modules/eslint": { ...from("eslint", "10.0.0"), dev: true },
  },
};

describe("shrinkwrapFor", () => {
  it("lists every runtime package of the workspace, nested where npm put it, without workspace flags", () => {
    const sw = shrinkwrapFor(LOCK, "packages/app");
    expect(sw).toMatchObject({
      name: "@s/app",
      version: "1.2.0",
      lockfileVersion: 3,
      requires: true,
    });
    expect(Object.keys(sw.packages)).toEqual([
      "",
      "node_modules/@s/lib",
      "node_modules/a",
      "node_modules/a/node_modules/b",
      "node_modules/b",
    ]);
    expect(sw.packages[""]).toEqual(LOCK.packages["packages/app"]);
    expect(sw.packages["node_modules/b"]).toEqual(from("b", "2.1.0"));
    expect(sw.packages["node_modules/a/node_modules/b"]?.version).toBe("1.4.0");
  });

  it("lists a workspace dependency by exact version and registry address, without an integrity hash", () => {
    expect(shrinkwrapFor(LOCK, "packages/app").packages["node_modules/@s/lib"]).toEqual({
      version: "1.2.0",
      license: "MIT",
      dependencies: { b: "^2.0.0" },
      resolved: `${REG}@s/lib/-/lib-1.2.0.tgz`,
    });
    expect(registryTarball("commander", "15.1.0")).toBe(`${REG}commander/-/commander-15.1.0.tgz`);
  });

  it("refuses a lockfile it cannot pin from", () => {
    const withEntry = (path: string, entry: LockEntry): Lockfile => ({
      ...LOCK,
      packages: { ...LOCK.packages, [path]: entry },
    });
    expect(() => shrinkwrapFor({ ...LOCK, lockfileVersion: 2 }, "packages/app")).toThrow(/v3/);
    expect(() => shrinkwrapFor(LOCK, "packages/none")).toThrow(/No workspace/);
    expect(() =>
      shrinkwrapFor(
        withEntry("node_modules/a", { version: "1.0.0", resolved: "git+ssh://x" }),
        "packages/app",
      ),
    ).toThrow(/does not come from/);
    expect(() =>
      shrinkwrapFor(
        withEntry("node_modules/b", { version: "2.1.0", resolved: `${REG}b` }),
        "packages/app",
      ),
    ).toThrow(/integrity/);
    const noA = { ...LOCK, packages: { ...LOCK.packages } };
    delete (noA.packages as Record<string, unknown>)["node_modules/a"];
    expect(() => shrinkwrapFor(noA, "packages/app")).toThrow(/a \(needed by packages\/app\)/);
    // `lib` keeps its own `b` 2.9.0 while `app` uses the root `b` 2.1.0: both would land at node_modules/b.
    const both: Lockfile = {
      ...LOCK,
      packages: {
        ...LOCK.packages,
        "packages/app": {
          ...LOCK.packages["packages/app"],
          dependencies: { "@s/lib": "1.2.0", b: "^2.0.0" },
        },
        "packages/lib/node_modules/b": from("b", "2.9.0"),
      },
    };
    expect(() => shrinkwrapFor(both, "packages/app")).toThrow(
      /node_modules\/b is needed in two versions/,
    );
  });

  it("pins the CLI's whole runtime tree from this repository's lockfile", () => {
    const lock = JSON.parse(
      readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"),
    ) as Lockfile;
    const sw = shrinkwrapFor(lock, "packages/cli");
    expect(sw.name).toBe("@beepyio/cli");
    const paths = Object.keys(sw.packages);
    for (const needed of [
      "node_modules/@beepyio/sdk",
      "node_modules/commander",
      "node_modules/openapi-fetch",
    ])
      expect(paths).toContain(needed);
    for (const [path, entry] of Object.entries(sw.packages)) {
      expect(entry.dev ?? entry.devOptional).toBeUndefined();
      if (path === "" || path === "node_modules/@beepyio/sdk") continue;
      expect(entry.resolved?.startsWith(REG)).toBe(true);
      expect(entry.integrity).toMatch(/^sha512-/);
    }
    const pkg = JSON.parse(
      readFileSync(new URL("../../packages/cli/package.json", import.meta.url), "utf8"),
    ) as { files: string[]; scripts: Record<string, string> };
    expect(pkg.files).toContain("npm-shrinkwrap.json");
    expect(pkg.scripts.prepack).toContain("shrinkwrap.ts add");
    expect(pkg.scripts.postpack).toContain("shrinkwrap.ts remove");
  });
});
