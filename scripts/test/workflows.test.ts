// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflow = (name: string): string =>
  readFileSync(resolve(import.meta.dirname, "../../.github/workflows", name), "utf8");
const release = workflow("release.yml");

describe("release.yml", () => {
  it("reads no npm token: npm publishes through trusted publishing", () => {
    expect(release).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN/);
    expect(release).toContain("id-token: write");
    expect(release).toContain("--provenance");
  });

  it("restores no cache in a job that makes or publishes a release", () => {
    expect(release).not.toMatch(/^\s*cache:/m);
    expect(release).not.toContain("actions/cache");
    const setups = release.split("actions/setup-node@").slice(1);
    expect(setups.length).toBeGreaterThan(3);
    for (const setup of setups) {
      const step = setup.split(/^ {6}- /m)[0] ?? "";
      expect(step).toContain("package-manager-cache: false");
    }
  });

  it("sets up Node.js in every job that runs a smoke test: `beepy mcp` is tried against a mock server", () => {
    const jobs = release
      .split(/^ {2}(?=[\w-]+:$)/m)
      .filter((job) => job.includes("scripts/smoke-"));
    expect(jobs.length).toBeGreaterThan(4);
    for (const job of jobs) expect(job).toContain("actions/setup-node@");
  });
});

describe("runs that fail although nothing is wrong", () => {
  it("asks for one macOS machine in CI", () => {
    const { jobs } = parse(workflow("ci.yml")) as {
      jobs: { test: { strategy: { matrix: { node: number[]; exclude: unknown[] } } } };
    };
    const { node, exclude } = jobs.test.strategy.matrix;
    expect(node).toEqual([22, 24]);
    expect(exclude).toEqual([{ os: "macos-latest", node: 22 }]);
  });

  it("deletes only the bot's own waiting runs on a Release PR branch", () => {
    const { jobs } = parse(workflow("release-please.yml")) as {
      jobs: Record<string, { permissions: unknown; steps: { run?: string }[] }>;
    };
    const job = jobs["remove-waiting-runs"];
    expect(job?.permissions).toEqual({ actions: "write" });
    const script = job?.steps[0]?.run ?? "";
    expect(script).toContain('.conclusion == "action_required"');
    expect(script).toContain('.actor.login == "github-actions[bot]"');
    expect(script).toContain('startswith("release-please--")');
  });
});
