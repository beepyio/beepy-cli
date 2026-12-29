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

interface Workflow {
  on: Record<string, unknown>;
  permissions: unknown;
  jobs: Record<
    string,
    {
      "runs-on": string;
      if?: string;
      permissions?: unknown;
      steps: { uses?: string; run?: string }[];
    }
  >;
}
const macos = parse(workflow("macos.yml")) as Workflow;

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

// GitHub has few macOS machines.
describe("runs that fail although nothing is wrong", () => {
  it("asks for a Mac in one job, alone in a workflow that only another one or a person starts", () => {
    const asksForMac = /macos/;
    const { jobs } = parse(workflow("ci.yml")) as { jobs: Record<string, unknown> };
    expect(JSON.stringify(jobs)).not.toMatch(asksForMac);
    for (const job of Object.values(macos.jobs)) expect(job["runs-on"]).toBe("ubuntu-latest");
    const test = parse(workflow("macos-test.yml")) as Workflow;
    expect(test.on).toEqual({ workflow_dispatch: null });
    expect(Object.values(test.jobs).map((job) => job["runs-on"])).toEqual(["macos-latest"]);
    expect(test.permissions).toEqual({ contents: "read" });
    // A run on main must not test other code, nor leave anything in main's cache.
    const text = workflow("macos-test.yml");
    expect(text).not.toMatch(/^\s*(ref|cache):/m);
    expect(text).toContain("package-manager-cache: false");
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

const script = (job: string): string => macos.jobs[job]?.steps.find((step) => step.run)?.run ?? "";
const hasTools = ["bash", "git", "jq"].every((tool) => spawnSync(tool, ["--version"]).status === 0);

describe("the macOS workflow", () => {
  it("may start and delete runs only in the job that checks out no code", () => {
    expect(macos.permissions).toEqual({ contents: "read" });
    expect(macos.jobs.look?.permissions).toBeUndefined();
    expect(macos.jobs.mac?.permissions).toEqual({ actions: "write" });
    expect(macos.jobs.mac?.steps.filter((step) => step.uses)).toEqual([]);
    expect(macos.jobs.mac?.if).toBe("${{ needs.look.outputs.needed == 'true' }}");
  });

  it("puts no outside text into a shell line", () => {
    for (const job of ["look", "mac"]) {
      expect(script(job)).not.toBe("");
      expect(script(job)).not.toContain("${{");
    }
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
      const run = spawnSync("bash", ["-e", "-c", script("look")], {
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

    it("asks for a Mac weekly and on a manual run", () => {
      expect(needed("schedule")).toBe("needed=true");
      expect(needed("workflow_dispatch")).toBe("needed=true");
      expect(needed("schedule", undefined, true)).toBe("needed=true");
      const code = (repo: string): void => {
        write(join(repo, "src/b.ts"), "x\n");
      };
      expect(needed("pull_request", code, true)).toBe("needed=false");
    });

    const step = (conclusion: string): unknown => ({ conclusion });
    const mac = (conclusion: string | null, steps: unknown[], status = "completed"): unknown => ({
      status,
      conclusion,
      steps,
    });

    interface GitHub {
      start?: unknown;
      /** The HTTP status of an answer that is not there. */
      refusal?: string;
      status?: string;
      jobs?: unknown[] | undefined;
    }
    /** Runs the script against a `gh` that answers from files and writes down what it was asked. */
    const wait = (
      { start = { workflow_run_id: 42 }, status = "completed", jobs, refusal = "422" }: GitHub,
      env: Record<string, string> = {},
    ): { status: number | null; stdout: string; calls: string[] } => {
      const bin = mkdtempSync(join(dir, "bin-"));
      const calls = join(bin, "calls");
      write(calls, "");
      if (start !== null) write(join(bin, "start.json"), JSON.stringify(start));
      if (jobs) write(join(bin, "jobs.json"), JSON.stringify({ jobs }));
      write(
        join(bin, "gh"),
        `#!/bin/bash
all="$*"
echo "\${all%%$'\\n'*}" >> "${calls}"
case "$*" in
  *DELETE*|*/cancel*) exit 0 ;;
  *dispatches*) answer=start ;;
  */jobs*) answer=jobs ;;
  *) echo "${status}"; exit 0 ;;
esac
while [ $# -gt 1 ]; do [ "$1" != --jq ] || filter="$2"; shift; done
if [ ! -f "${bin}/$answer.json" ]; then echo '{"message":"no","status":"${refusal}"}'; exit 1; fi
exec jq -r "$filter" "${bin}/$answer.json"
`,
      );
      chmodSync(join(bin, "gh"), 0o755);
      const run = spawnSync("bash", ["-e", "-c", `sleep() { :; }\n${script("mac")}`], {
        env: {
          ...process.env,
          PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
          FROM_FORK: "false",
          GITHUB_HEAD_REF: "",
          GITHUB_REF_NAME: "main",
          GITHUB_REPOSITORY: "o/r",
          GITHUB_SERVER_URL: "https://github.com",
          ...env,
        },
        encoding: "utf8",
      });
      const asked = readFileSync(calls, "utf8").trim();
      return { status: run.status, stdout: run.stdout, calls: asked ? asked.split("\n") : [] };
    };
    const passed = mac("success", [step("success"), step("skipped")]);

    it.each([
      ["passed", [passed], 0, "passed on macOS"],
      ["failed", [mac("failure", [step("success"), step("failure")])], 1, "macOS failed: https:"],
      ["never got a Mac", [mac("cancelled", [])], 0, "::notice title=Not tested on macOS"],
      ["was stopped", [mac("cancelled", [step("cancelled")])], 0, "::warning title=Not tested"],
      ["has no job", [], 1, "::error title=macOS::Could not read"],
      ["cannot be read", undefined, 1, "::error title=macOS::Could not read"],
    ])("reads a test that %s", (_, jobs, status, says) => {
      const run = wait({ jobs });
      expect(run.stdout).toContain(says);
      expect(run.status).toBe(status);
      const deleted = run.calls.filter((call) => call.includes("DELETE"));
      expect(deleted).toEqual(
        says.startsWith("::notice") ? ["api --method DELETE repos/o/r/actions/runs/42"] : [],
      );
    });

    it("starts the test on the branch of the pull request, and names no commit", () => {
      const branch = "fix/$(touch pwned)";
      const [start] = wait({ jobs: [passed] }, { GITHUB_HEAD_REF: branch }).calls;
      expect(start).toContain("/workflows/macos-test.yml/dispatches");
      expect(start).toContain(`-f ref=${branch} --jq`);
      expect(wait({ jobs: [passed] }).calls[0]).toContain("-f ref=main ");
    });

    it("starts nothing for a pull request from a fork", () => {
      const run = wait({}, { FROM_FORK: "true" });
      expect(run.stdout).toContain("::notice title=Not tested on macOS");
      expect(run).toMatchObject({ status: 0, calls: [] });
    });

    it("stays green while the workflow it starts is not on main yet", () => {
      const run = wait({ start: null, refusal: "404" });
      expect(run.stdout).toContain("::notice title=Not tested on macOS::macos-test.yml is not on");
      expect(run.status).toBe(0);
    });

    it.each([
      ["refuses", null, "Could not start"],
      ["names no run", {}, "did not say which run"],
    ])("fails when GitHub %s at the start", (_, start, says) => {
      const run = wait({ start });
      expect(run.stdout).toContain(says);
      expect(run.status).toBe(1);
    });

    it(
      "cancels a test that waits too long for a Mac, never one that runs",
      { timeout: 60_000 },
      () => {
        const cancels = (run: { calls: string[] }): number =>
          run.calls.filter((call) => call.includes("/cancel")).length;
        const waiting = wait({ status: "queued" });
        const running = wait({ status: "in_progress" });
        expect(cancels(waiting)).toBeGreaterThan(0);
        expect(cancels(running)).toBe(0);
        for (const run of [waiting, running]) {
          expect(run.stdout).toContain("did not end in time");
          expect(run.status).toBe(1);
        }
      },
    );
  });
});
