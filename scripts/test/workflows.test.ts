import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const release = readFileSync(
  resolve(import.meta.dirname, "../../.github/workflows/release.yml"),
  "utf8",
);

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
