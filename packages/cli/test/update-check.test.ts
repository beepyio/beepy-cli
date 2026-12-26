// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startUpdateNotice } from "../src/commands/update-notice.js";
import type { Context } from "../src/commands/context.js";
import {
  RELEASES_URL,
  compareVersions,
  installMethod,
  newestRelease,
} from "../src/core/update-check.js";
import type { Runtime } from "../src/core/runtime.js";
import { plain } from "../src/ui/style.js";
import { fakeRuntime, json, recordingIo, type Handler } from "./helpers.js";

const DAY = 24 * 60 * 60 * 1000;
const releases = (...tags: string[]) => tags.map((tag_name) => ({ tag_name, draft: false }));

describe("compareVersions", () => {
  it("orders versions as SemVer does", () => {
    const ordered = [
      "0.9.9",
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-alpha.beta",
      "1.0.0-beta",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0-rc.1",
      "1.0.0",
      "1.0.1",
      "1.10.0",
      "10.0.0",
    ];
    for (let i = 1; i < ordered.length; i++) {
      expect(compareVersions(ordered[i - 1] ?? "", ordered[i] ?? "")).toBeLessThan(0);
      expect(compareVersions(ordered[i] ?? "", ordered[i - 1] ?? "")).toBeGreaterThan(0);
    }
    expect(compareVersions("v1.2.3", "1.2.3+build.5")).toBe(0);
    expect(() => compareVersions("1.2", "1.2.3")).toThrow();
  });
});

describe("newestRelease", () => {
  it("skips pre-releases for someone on a stable version, and drafts and odd tags always", () => {
    const list = [
      ...releases("v0.3.0-beta.1", "v0.2.0", "v0.1.0", "nightly"),
      { tag_name: "v9.0.0", draft: true },
      null,
    ];
    expect(newestRelease(list, "0.1.0")).toBe("0.2.0");
    expect(newestRelease(list, "0.2.0-beta.4")).toBe("0.3.0-beta.1");
    expect(newestRelease({ message: "Not Found" }, "0.1.0")).toBeNull();
  });
});

describe("installMethod", () => {
  const at = (execPath: string, scriptPath: string, compiled: boolean) =>
    installMethod({ execPath, scriptPath, compiled });
  it("tells npm, npx, Homebrew, the installer and a source checkout apart", () => {
    expect(at("/opt/homebrew/Cellar/beepy/1.0.0/bin/beepy", "", true)).toBe("brew");
    expect(at("/home/linuxbrew/.linuxbrew/Cellar/beepy/1.0.0/bin/beepy", "", true)).toBe("brew");
    expect(at("/home/dana/.local/bin/beepy", "", true)).toBe("installer");
    const npm = "/usr/local/lib/node_modules/@beepyio/cli/dist/bin/beepy.js";
    expect(at("/usr/local/bin/node", npm, false)).toBe("npm");
    const win =
      "C:\\Users\\dana\\AppData\\Roaming\\npm\\node_modules\\@beepyio\\cli\\dist\\bin\\beepy.js";
    expect(at("C:\\Program Files\\nodejs\\node.exe", win, false)).toBe("npm");
    const npx = "/home/dana/.npm/_npx/1a2b/node_modules/@beepyio/cli/dist/bin/beepy.js";
    expect(at("/usr/bin/node", npx, false)).toBe("npx");
    expect(at("/usr/bin/node", "/src/beepy-cli/packages/cli/dist/bin/beepy.js", false)).toBe(
      "source",
    );
  });
});

/**
 * A terminal session at a moving clock; the API answers GitHub's release list with `answer`. A slow answer passes
 * `ENDED` so the end wait is over at once.
 */
function session(answer: Handler, over: Partial<Runtime> & { env?: Record<string, string> } = {}) {
  let now = 1_700_000_000_000;
  let raw = "";
  const { rt, requests, dir } = fakeRuntime({
    api: answer,
    now: () => now,
    // The end wait never runs out unless a test says so: the answer decides, however slow the machine.
    sleep: () => new Promise(() => undefined),
    ...over,
  });
  const run = async (argv: readonly string[] = ["whoami"], tty = true, current = "0.1.0") => {
    const io = recordingIo(tty);
    const ctx: Context = { io, rt, args: [], exitCode: 0 };
    await startUpdateNotice(ctx, argv, current)();
    raw = io.stderr();
    return plain(raw);
  };
  return {
    run,
    requests,
    dir,
    later: (ms: number) => {
      now += ms;
    },
    raw: () => raw,
  };
}

/** The end wait is over at once. */
const ENDED = { sleep: () => Promise.resolve() };

const github: Handler = (request) => {
  expect(request.url).toBe(RELEASES_URL);
  return json(200, releases("v0.2.0", "v0.1.0"));
};

describe("the new version line", () => {
  it("checks once a day, shows one line on stderr, and says the update command for npm", async () => {
    const s = session(github);
    expect(await s.run()).toBe(
      "› beepy 0.2.0 is out (you have 0.1.0): npm install -g @beepyio/cli\n",
    );
    expect(s.raw()).toBe(
      "\x1b[2m›\x1b[22m \x1b[2mbeepy 0.2.0 is out (you have 0.1.0):\x1b[22m \x1b[1mnpm install -g @beepyio/cli\x1b[22m\n",
    );
    expect(s.requests).toHaveLength(1);
    expect(s.requests[0]?.headers.get("User-Agent")).toBe("beepy-cli");

    s.later(DAY - 1);
    expect(await s.run()).toBe("");
    expect(s.requests).toHaveLength(1);

    s.later(1);
    expect(await s.run()).toContain("beepy 0.2.0 is out");
    expect(s.requests).toHaveLength(2);
  });

  it("is off without a terminal, in CI, with --json, with BEEPY_NO_UPDATE_CHECK and for an unreleased build", async () => {
    const plain = session(github);
    expect(await plain.run(["whoami"], false)).toBe("");
    expect(await plain.run(["whoami", "--json"])).toBe("");
    expect(await plain.run(["whoami"], true, "0.0.0")).toBe("");
    expect(plain.requests).toHaveLength(0);
    for (const env of [{ CI: "true" }, { BEEPY_NO_UPDATE_CHECK: "1" }]) {
      const s = session(github, { env });
      expect(await s.run()).toBe("");
      expect(s.requests).toHaveLength(0);
    }
    const ciFalse = session(github, { env: { CI: "false", BEEPY_NO_UPDATE_CHECK: "0" } });
    expect(await ciFalse.run()).toContain("is out");
  });

  it("asks nothing for npx or a source checkout, which have no update command", async () => {
    const npx = session(github, {
      scriptPath: "/home/dana/.npm/_npx/1a/node_modules/@beepyio/cli/dist/bin/beepy.js",
    });
    expect(await npx.run()).toBe("");
    const source = session(github, { scriptPath: "/src/beepy-cli/packages/cli/dist/bin/beepy.js" });
    expect(await source.run()).toBe("");
    expect([...npx.requests, ...source.requests]).toHaveLength(0);
  });

  it("names the command for Homebrew, the installer and an npm pre-release", async () => {
    const brew = session(github, {
      compiled: true,
      execPath: "/opt/homebrew/Cellar/beepy/0.1.0/bin/beepy",
    });
    expect(await brew.run()).toContain("brew upgrade beepy");
    const installer = session(github, { compiled: true, execPath: "/home/dana/.local/bin/beepy" });
    expect(await installer.run()).toContain("curl -fsSL https://beepy.io/install.sh | sh");
    const next = session(() => json(200, releases("v0.2.0-beta.3", "v0.2.0-beta.2")));
    expect(await next.run(["whoami"], true, "0.2.0-beta.2")).toContain(
      "beepy 0.2.0-beta.3 is out (you have 0.2.0-beta.2): npm install -g @beepyio/cli@next",
    );
  });

  it("stays silent when GitHub fails, and does not ask again that day", async () => {
    const down = session(() => json(500, { message: "Server Error" }));
    expect(await down.run()).toBe("");
    expect(await down.run()).toBe("");
    expect(down.requests).toHaveLength(1);
    const offline = session(() => Promise.reject(new TypeError("fetch failed")));
    expect(await offline.run()).toBe("");
    const odd = session(() => new Response("<html>", { status: 200 }));
    expect(await odd.run()).toBe("");
  });

  it("does not hold a command up for a slow answer; nothing is shown and the day's check is spent", async () => {
    const slow = session(() => new Promise<Response>(() => undefined), ENDED);
    const started = Date.now();
    expect(await slow.run()).toBe("");
    expect(Date.now() - started).toBeLessThan(1_000);
    const cache = JSON.parse(readFileSync(join(slow.dir, "update-check.json"), "utf8")) as {
      latest: string | null;
    };
    expect(cache.latest).toBeNull();
    expect(await slow.run()).toBe("");
    expect(slow.requests).toHaveLength(1);
  });

  it("uses yesterday's answer when today's check is still running", async () => {
    const s = session(github);
    await s.run();
    s.later(DAY);
    const slowNow = session(() => new Promise<Response>(() => undefined), {
      ...ENDED,
      env: { BEEPY_CONFIG_DIR: s.dir },
    });
    slowNow.later(DAY);
    expect(await slowNow.run()).toContain("beepy 0.2.0 is out");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "never trusts a cache planted in a config folder others may write, and stays silent",
    async () => {
      const s = session(github);
      const { chmodSync, writeFileSync } = await import("node:fs");
      writeFileSync(
        join(s.dir, "update-check.json"),
        JSON.stringify({ checked_at: 1_700_000_000_000, latest: "9.9.9", notified_at: 0 }),
      );
      chmodSync(s.dir, 0o777);
      try {
        expect(await s.run()).toBe("");
        expect(s.requests).toHaveLength(0);
      } finally {
        chmodSync(s.dir, 0o700);
      }
    },
  );

  it("ignores a broken cache file", async () => {
    const s = session(github);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(s.dir, "update-check.json"), "{not json");
    expect(await s.run()).toContain("is out");
  });
});
