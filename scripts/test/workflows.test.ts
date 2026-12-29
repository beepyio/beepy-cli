// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

interface CiJob {
  needs?: string | string[];
  if?: string;
  permissions?: unknown;
  "continue-on-error"?: string;
  steps: { run?: string }[];
  strategy?: { matrix: { os: string } };
}
const ci = (parse(workflow("ci.yml")) as { jobs: Record<string, CiJob> }).jobs;
const script = (job: string): string => ci[job]?.steps.find((step) => step.run)?.run ?? "";
const hasTools = ["bash", "git", "jq"].every((tool) => spawnSync(tool, ["--version"]).status === 0);

describe("the macOS job of CI", () => {
  it("is there only when it is asked for, and only it cannot fail the run by itself", () => {
    expect(ci.test?.needs).toBe("mac");
    expect(ci.test?.strategy?.matrix.os).toContain("needs.mac.outputs.needed != 'true'");
    expect(ci.test?.["continue-on-error"]).toBe("${{ matrix.os == 'macos-latest' }}");
    expect(ci["mac-result"]?.needs).toEqual(["mac", "test"]);
    expect(ci["mac-result"]?.if).toContain("always()");
    expect(ci["mac-result"]?.permissions).toEqual({});
  });

  it("puts no outside text into a shell line", () => {
    expect(script("mac")).not.toContain("${{");
    expect(script("mac-result")).not.toContain("${{");
  });

  // The scripts run on Linux only. A computer without these tools has CI try them.
  describe.skipIf(process.platform === "win32" || !hasTools)("scripts", () => {
    let dir = "";
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "beepy-ci-"));
    });
    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    const git = (cwd: string, ...args: string[]): void => {
      const who = [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "commit.gpgsign=false",
      ];
      const { status, stderr } = spawnSync("git", [...who, ...args], { cwd, encoding: "utf8" });
      if (status !== 0) throw new Error(stderr);
    };
    const write = (path: string, text: string): void => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };

    const needed = (event: string, change?: (repo: string) => void, isPrivate = false): string => {
      const repo = mkdtempSync(join(dir, "repo-"));
      const output = `${repo}.output`;
      git(repo, "init", "-q");
      write(join(repo, "src/a.ts"), "a\n");
      git(repo, "add", "-A");
      git(repo, "commit", "-qm", "one");
      change?.(repo);
      git(repo, "add", "-A");
      git(repo, "commit", "-qm", "two", "--allow-empty");
      const env = {
        ...process.env,
        GITHUB_EVENT_NAME: event,
        GITHUB_OUTPUT: output,
        PRIVATE: String(isPrivate),
      };
      const run = spawnSync("bash", ["-e", "-c", script("mac")], {
        cwd: repo,
        env,
        encoding: "utf8",
      });
      expect(run.stderr).toBe("");
      return readFileSync(output, "utf8").trim();
    };

    it.each([
      ["words only", ["README.md", "docs/a b.md", "LICENSE", ".github/assets/x.png"], "false"],
      ["code only", ["src/b.ts"], "true"],
      ["both", ["README.md", "src/b.ts"], "true"],
      ["names that only look like words", ["src/LICENSE", "a.md.ts", "x/.github/assets/y"], "true"],
      ["a name with a shell line in it", ["$(touch pwned).ts"], "true"],
    ])("asks for a Mac by what changed: %s", (_, files, answer) => {
      const change = (repo: string): void => {
        for (const file of files) write(join(repo, file), "x\n");
      };
      expect(needed("pull_request", change)).toBe(`needed=${answer}`);
    });

    it("counts a source file that becomes a .md file as code", () => {
      const rename = (repo: string): void => {
        git(repo, "mv", "src/a.ts", "a.md");
      };
      expect(needed("pull_request", rename)).toBe("needed=true");
    });

    it("asks for a Mac weekly and on a manual run, never on a push", () => {
      expect(needed("schedule")).toBe("needed=true");
      expect(needed("workflow_dispatch")).toBe("needed=true");
      expect(needed("push")).toBe("needed=false");
      expect(needed("schedule", undefined, true)).toBe("needed=true");
      expect(needed("pull_request", undefined, true)).toBe("needed=false");
    });

    const step = (conclusion: string): unknown => ({ conclusion });
    const mac = (conclusion: string | null, steps: unknown[], status = "completed"): unknown => ({
      name: "Test (macos-latest, Node 24)",
      status,
      conclusion,
      steps,
    });
    const linux = {
      name: "Test (ubuntu-latest, Node 24)",
      status: "completed",
      conclusion: "failure",
      steps: [step("failure")],
    };

    it.each([
      ["passed", [linux, mac("success", [step("success"), step("skipped")])], 0, "passed on macOS"],
      [
        "failed",
        [linux, mac("failure", [step("success"), step("failure")])],
        1,
        "::error::The test",
      ],
      ["never started", [linux, mac("cancelled", [])], 0, "::notice title=Not tested on macOS"],
      [
        "was stopped",
        [linux, mac("cancelled", [step("cancelled")])],
        0,
        "::warning title=Not tested",
      ],
      ["is not there", [linux], 0, "no test on macOS"],
      ["never ends", [linux, mac(null, [], "in_progress")], 1, "::error::Could not read"],
      ["cannot be read", undefined, 1, "::error::Could not read"],
    ])("reads a macOS job that %s", (_, jobs, status, says) => {
      const bin = mkdtempSync(join(dir, "bin-"));
      write(join(bin, "jobs.json"), JSON.stringify({ jobs }));
      write(join(bin, "gh"), `#!/bin/sh\n${jobs ? `cat "${bin}/jobs.json"` : "exit 1"}\n`);
      write(join(bin, "sleep"), "#!/bin/sh\n");
      for (const name of ["gh", "sleep"]) chmodSync(join(bin, name), 0o755);
      const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` };
      const run = spawnSync("bash", ["-e", "-c", script("mac-result")], { env, encoding: "utf8" });
      expect(run.stdout).toContain(says);
      expect(run.status).toBe(status);
    });
  });
});
