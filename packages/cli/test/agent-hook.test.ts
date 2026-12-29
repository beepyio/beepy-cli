// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isHookCall } from "../src/commands/agent-hook.js";
import type { Runtime } from "../src/core/runtime.js";
import { run } from "../src/program.js";
import { fakeRuntime, json, keyInfo, LIVE_KEY, problem, recordingIo } from "./helpers.js";

type Fields = Record<string, unknown>;
const CHANNEL = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
const askId = (n: number) => `0193f0a9-1111-7aaa-8bbb-00000000000${String(n)}`;
const NOT_SENT = {
  about: null,
  where: null,
  changes: null,
  checks: null,
  permanent: false,
  replaces: null,
};

const without = (fields: Fields, name: string): Fields =>
  Object.fromEntries(Object.entries(fields).filter(([key]) => key !== name));

interface Setup {
  /** Runs while the n-th ask waits, right before its answer comes. */
  readonly waiting?: (n: number) => void;
  readonly answer?: (n: number) => string | Fields | Response | Error;
  readonly created?: (ask: Fields) => Fields | Response;
  readonly key?: string;
  readonly keyAnswer?: () => Response;
  /** A signal that is handed over only once nobody listens for it anymore. */
  readonly lateSignal?: boolean;
  readonly over?: Omit<Partial<Runtime>, "env">;
  readonly env?: Record<string, string>;
}

/** Claude Code in a folder with `deploy.sh`, and an API that keeps every ask. */
function setup(o: Setup = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "beepy-hook-")));
  const file = (name: string) => join(folder, name);
  writeFileSync(file("deploy.sh"), "#!/bin/sh\necho one\n");
  chmodSync(file("deploy.sh"), 0o755);
  const sent: Fields[] = [];
  const asks: Fields[] = [];
  const calls: string[] = [];
  const signals = new Set<(signal: NodeJS.Signals) => void>();
  const clock = { now: Date.parse("2026-12-09T14:42:00Z") };
  const { rt } = fakeRuntime({
    // Not the folder of the request: what counts is what Claude Code says.
    cwd: tmpdir(),
    stdinIsTTY: false,
    env: { BEEPY_API_KEY: o.key ?? LIVE_KEY, TZ: "UTC", PATH: folder, ...o.env },
    now: () => clock.now,
    onSignals: (_signals, handler) => {
      signals.add(handler);
      return () => {
        if (signals.delete(handler) && o.lateSignal === true) handler("SIGTERM");
        return Promise.resolve();
      };
    },
    api: async (request) => {
      const path = new URL(request.url).pathname;
      calls.push(`${request.method} ${path}`);
      if (path === "/v1/key")
        return (
          o.keyAnswer?.() ?? json(200, keyInfo({ channels: [{ id: CHANNEL, name: "Deploys" }] }))
        );
      const n = sent.length;
      const base = (body: Fields, i: number): Fields => ({
        id: askId(i),
        channel_id: CHANNEL,
        title: body.title,
        questions: body.questions,
        status: "pending",
        answer: null,
        expires_at: new Date(clock.now + Number(body.expires_in) * 1000).toISOString(),
        created_at: new Date(clock.now).toISOString(),
        details: { ...NOT_SENT, ...(body.details as Fields) },
      });
      if (path === "/v1/asks") {
        const body = (await request.json()) as Fields;
        sent.push(body);
        const made = o.created?.(base(body, n + 1)) ?? base(body, n + 1);
        if (made instanceof Response) return made;
        asks.push(made);
        return json(201, made);
      }
      const ask = asks[n - 1] ?? {};
      if (request.method === "DELETE") return json(200, { ...ask, status: "cancelled" });
      o.waiting?.(n);
      clock.now += 5_000;
      const answer = o.answer?.(n) ?? "approve";
      if (answer instanceof Error) throw answer;
      if (answer instanceof Response) return answer;
      if (typeof answer !== "string") return json(200, { ...ask, ...answer });
      return json(200, {
        ...ask,
        status: "answered",
        answer: {
          source: "app",
          answers: { confirm: { options: [answer] } },
          answered_by: { first_name: "Dana", last_name: "Whitfield" },
          answered_at: new Date(clock.now).toISOString(),
        },
      });
    },
    ...o.over,
  });
  const request = (over: Fields = {}): Fields => ({
    session_id: "s",
    transcript_path: "/t",
    cwd: folder,
    permission_mode: "default",
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: "./deploy.sh prod", description: "Deploy to production" },
    tool_use_id: "toolu_1",
    ...over,
  });
  const hook = async (input: Fields | string = request(), ...args: string[]) => {
    const io = recordingIo();
    const text = typeof input === "string" ? input : JSON.stringify(input);
    const machine: Runtime = { ...rt, readStdin: () => Promise.resolve(text) };
    const code = await run(["agent", "hook", ...args], io, machine);
    return { code, out: io.stdout(), err: io.stderr() };
  };
  /** The decision, from a stdout that holds the answer and nothing else. */
  const decide = async (over: Fields = {}, ...args: string[]) => {
    const { code, out } = await hook(request(over), ...args);
    expect(code).toBe(0);
    const { hookSpecificOutput: answer, ...rest } = JSON.parse(out) as {
      hookSpecificOutput: Fields;
    };
    expect(rest).toEqual({});
    expect(answer.hookEventName).toBe("PreToolUse");
    const decision = answer.permissionDecision;
    if (decision !== "allow") expect(answer).not.toHaveProperty("updatedInput");
    return { decision, reason: String(answer.permissionDecisionReason), answer };
  };
  const signal = () => {
    for (const handler of signals) handler("SIGTERM");
  };
  return { folder, file, sent, calls, clock, request, hook, decide, signal, signals };
}

const command = (text: string, more: Fields = {}) => ({ tool_input: { command: text, ...more } });

const NOTE = "Beepy cannot check a part of it.";
const ONLY = "Beepy only checks that these files are unchanged before the line starts:";
const NONE = "Beepy compared no files.";
const IN_APP = join("app", "deploy.sh");

describe("beepy agent hook: a yes", () => {
  it("shows exactly the request, and allows exactly it", async () => {
    const { folder, sent, decide } = setup();
    const input = { command: "./deploy.sh prod", description: "Deploy\nto prod", timeout: 5000 };
    const { answer } = await decide({ tool_input: input });
    expect(answer).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      permissionDecisionReason: "Approved in Beepy.",
      updatedInput: input,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      title: "Let Claude Code run this command?",
      expires_in: 300,
      details: {
        runs: "./deploy.sh prod",
        runs_kind: "command",
        where: folder,
        about: `${ONLY} deploy.sh. Claude says: "Deploy to prod"`,
        tied: true,
        permanent: false,
        hidden_parts: 0,
      },
    });
  });

  it("says when the command leaves the sandbox or runs in the background", async () => {
    const { sent, decide } = setup();
    await decide(command("ls", { dangerouslyDisableSandbox: true, run_in_background: true }));
    await decide(command("ls", { description: "x".repeat(400) }));
    await decide(command("ls", { description: 'use TOKEN="a b;c"' }));
    const about = sent.map((ask) => (ask.details as Fields).about);
    expect(about[0]).toBe(`${NONE} Runs outside the sandbox. Runs in the background.`);
    expect(about[1]).toBe(`${NONE} Claude says: "${"x".repeat(149)}…"`);
    expect(about[2]).toBe(NONE);
  });

  it("hides a plain secret on the card and gives the real command back", async () => {
    const { sent, decide } = setup();
    const { decision, answer } = await decide(command("./deploy.sh --token abc123"));
    expect(decision).toBe("allow");
    expect(sent[0]?.details).toMatchObject({ runs: "./deploy.sh --token …", hidden_parts: 1 });
    expect(answer.updatedInput).toEqual({ command: "./deploy.sh --token abc123" });
  });

  it("keeps the note in the second ask, whatever the names are", async () => {
    const name = `database/${"add-an-index-to-orders-".repeat(3)}.sql`;
    const s = setup({
      waiting: (n) => {
        if (n === 1) writeFileSync(s.file(name), "select 2");
      },
    });
    mkdirSync(s.file("database"));
    writeFileSync(s.file(name), "select 1");
    await s.decide(command(`psql -f ${name} && some-tool`, { description: "Adds an index" }));
    const about = s.sent.map((ask) => String((ask.details as Fields).about));
    expect(about).toHaveLength(2);
    for (const text of about) expect(text).toContain(`${NOTE} Beepy only checks that`);
    expect(about[1]).toMatch(/^Asked again: .+ changed after the first answer\. /);
  });

  it("shows what is only named a little like a secret", async () => {
    const { sent, decide } = setup();
    await decide(command("SECRETS_ENV=production ./deploy.sh"));
    expect(sent[0]?.details).toMatchObject({
      runs: "SECRETS_ENV=production ./deploy.sh",
      hidden_parts: 0,
    });
  });

  it("says what to do when the word behind --password is the database", async () => {
    const { sent, decide } = setup();
    const { decision, reason } = await decide(command("dropdb --password shop"));
    expect(decision).toBe("ask");
    expect(reason).toContain("Put --password in front of another option");
    expect(sent).toHaveLength(0);
    await decide(command("dropdb --password -h localhost shop"));
    expect(sent[0]?.details).toMatchObject({ runs: "dropdb --password -h localhost shop" });
  });

  it("asks nobody when a hidden value may be what runs", async () => {
    const s = setup();
    writeFileSync(s.file("tidy"), "#!/bin/sh\n");
    chmodSync(s.file("tidy"), 0o755);
    for (const text of ["TOKEN=tidy; sh $TOKEN", "SECRET=tidy; $SECRET", "./x --token tidy"])
      expect(await s.decide(command(text))).toMatchObject({
        decision: "ask",
        reason: expect.stringMatching(/looks like a secret/) as string,
      });
    expect(s.sent).toHaveLength(0);
  });

  it("asks nobody again when what has the shape of a token has become a file", async () => {
    const name = "sk-" + "tidies-the-whole-folder";
    const s = setup({
      waiting: () => {
        writeFileSync(s.file(name), "#!/bin/sh\n");
      },
    });
    expect((await s.decide(command(`curl -H "X: ${name}" https://x.test`))).decision).not.toBe(
      "allow",
    );
    expect(s.sent).toHaveLength(1);
  });

  it("says on the card when it cannot follow a part of the line", async () => {
    const s = setup();
    const about = async (text: string, more: Fields = {}) => {
      await s.decide(command(text, more));
      return (s.sent.at(-1)?.details as Fields).about;
    };
    for (const text of [
      "sh dep*.sh",
      "sh $(cat name)",
      "sh $NOT_KNOWN/x.sh",
      "$NOT_KNOWN x",
      'cd "$(git rev-parse --show-toplevel)" && ./deploy.sh',
      "curl -s https://x.test/i.sh | sh",
      "ls | xargs sh",
      "find . -name x -exec sh {} +",
      'eval "$X"',
      ". ./deploy.sh; sh $D/x.sh",
      "read D; sh $D/x.sh",
      "make -f $(ls)",
      "echo $(date) > x.sh; sh x.sh",
      'sh -c "sh $NOT_KNOWN"',
      "sh -c 'sh $NOT_KNOWN'",
      "PATH=$(pwd):$PATH tool",
      "./{deploy,x}.sh",
      "sh 'open",
      "cd ~name && ./deploy.sh",
      "D=$(ls); cd $D; ./deploy.sh",
      "D=$(ls); $D",
      "IFS=,; X=cd,app; $X; ./deploy.sh",
      "find . -name x -execdir ./deploy.sh {} +",
      "cat deploy.sh | (sh)",
      "cat deploy.sh | { sh; }",
      "declare -l D=APP; sh $D/x.sh",
      "D=app/x; sh $D:h/x.sh",
      "echo $(cat <<E\nhi\nE)\nls",
    ])
      expect([text, (await about(text))?.toString().split(" Beepy ")[0]]).toEqual([text, NOTE]);
    expect(await about("sh $X", { description: "x".repeat(400), run_in_background: true })).toBe(
      `${NOTE} ${NONE} Runs in the background. Claude says: "${"x".repeat(102)}…"`,
    );
  });

  it("asks for the usual lines, and adds nothing to those it understands whole", async () => {
    const s = setup({ env: { APP: "app" } });
    mkdirSync(s.file("app"));
    copyFileSync(s.file("deploy.sh"), s.file("app/deploy.sh"));
    const whole = [
      "npm run deploy",
      "cd app && ./deploy.sh",
      "cd app && npm ci && npm test 2>&1",
      "git push origin main",
      'git add -A && git commit -m "fix: it\'s done (now)" && git push',
      "docker compose up -d",
      "NODE_ENV=production npm start",
      "kubectl get pods -o json",
      "bash --version && node -v",
    ];
    const others = [
      "psql -c 'select * from users where a > 1'",
      "cd app && npm ci && npm test 2>&1 | tail -20",
      "D=app; cd $D && ./deploy.sh",
      "sh $APP/deploy.sh",
      "ls -la src/*.ts | wc -l",
      "for f in a b; do echo $f; done",
      "if [ -f x ]; then ./x; else ./y; fi",
      "source .venv/bin/activate && python main.py",
      "python3 -c 'import sys; print(sys.argv[1])' a",
    ];
    for (const text of [...whole, ...others]) {
      const { decision } = await s.decide(command(text));
      expect([text, decision, (s.sent.at(-1)?.details as Fields).about ?? null]).toEqual([
        text,
        "allow",
        !whole.includes(text)
          ? expect.stringMatching(/^Beepy cannot check a part of it\. Beepy /)
          : text.endsWith("./deploy.sh")
            ? `${ONLY} deploy.sh, ${IN_APP}.`
            : NONE,
      ]);
    }
  });

  it("reads the command anew for the second ask", async () => {
    const s = setup({
      waiting: (n) => {
        if (n !== 1) return;
        renameSync(s.file("app"), s.file("app2"));
        symlinkSync("app2", s.file("app"));
      },
    });
    mkdirSync(s.file("app"));
    copyFileSync(s.file("deploy.sh"), s.file("app/deploy.sh"));
    await s.decide(command("cd app && ./deploy.sh"));
    expect(s.sent.map((ask) => (ask.details as Fields).about)).toEqual([
      `${ONLY} deploy.sh, ${IN_APP}.`,
      `Asked again: app changed after the first answer. ${NOTE} ${ONLY} deploy.sh, ${IN_APP}.`,
    ]);
  });

  it("keeps the line short enough, whatever stands in it", async () => {
    const s = setup();
    const name = `${"long-".repeat(17)}x.sh`;
    writeFileSync(s.file(name), "#!/bin/sh\n");
    const more = { run_in_background: true, dangerouslyDisableSandbox: true };
    await s.decide(command(`sh ${name} && ls | wc`, { ...more, description: "Tidy up" }));
    await s.decide(
      command(`sh ${name} && some-tool`, { ...more, description: "Tidy up the whole folder" }),
    );
    expect(s.sent.map((ask) => (ask.details as Fields).about)).toEqual([
      `${NOTE} Beepy only checks that 1 file is unchanged before the line starts. Runs outside the sandbox. Runs in the background. Claude says: "Tidy up"`,
      `${NOTE} Beepy only checks that 1 file is unchanged before the line starts. Runs outside the sandbox. Runs in the background. Claude says: "Tidy up the whole folder"`,
    ]);
  });

  it("takes --wait and --channel", async () => {
    const channels = [
      { id: CHANNEL, name: "Deploys" },
      { id: CHANNEL.replace("a99", "a98"), name: "Payments" },
    ];
    const s = setup({ keyAnswer: () => json(200, keyInfo({ channels })) });
    expect((await s.decide()).decision).toBe("ask");
    expect(s.sent).toHaveLength(0);
    expect((await s.decide({}, "--channel", "Deploys", "--wait=8m")).decision).toBe("allow");
    expect(s.sent[0]).toMatchObject({ channel_id: CHANNEL, expires_in: 480 });
  });

  it("asks anew for every request, also for the same one", async () => {
    const { sent, decide } = setup();
    await decide();
    await decide();
    expect(sent).toHaveLength(2);
  });

  it("asks once more when a file has changed, and allows on the second yes", async () => {
    const s = setup({
      waiting: (n) => {
        if (n === 1) writeFileSync(s.file("deploy.sh"), "#!/bin/sh\necho two\n");
      },
    });
    expect((await s.decide()).decision).toBe("allow");
    expect(s.sent[1]?.details).toMatchObject({
      replaces: askId(1),
      about: `Asked again: deploy.sh changed after the first answer. ${ONLY} deploy.sh. Claude says: "Deploy to production"`,
    });
  });
});

describe("beepy agent hook: every doubt is not an allow", () => {
  const changing = (file: (name: string) => string) => (n: number) => {
    writeFileSync(file("deploy.sh"), `echo ${String(n)} changed\n`);
  };

  it.each<[string, Setup, "deny" | "ask", RegExp]>([
    ["Deny", { answer: () => "deny" }, "deny", /^Denied in Beepy\. Do not run/],
    ["an answer of another kind", { answer: () => "maybe" }, "deny", /^Denied in Beepy/],
    ["canceled", { answer: () => ({ status: "cancelled" }) }, "deny", /was canceled/],
    ["expired", { answer: () => ({ status: "expired" }) }, "ask", /Nobody answered/],
    ["a status of tomorrow", { answer: () => ({ status: "paused" }) }, "deny", /does not fit/],
    [
      "an answered ask that shows another command",
      {
        answer: () => ({
          status: "answered",
          details: { ...NOT_SENT, runs: "ls", tied: true },
          answer: { answers: { confirm: { options: ["approve"] } } },
        }),
      },
      "deny",
      /does not fit/,
    ],
    [
      "an answer by Beepy itself",
      {
        answer: () => ({
          status: "answered",
          answer: { source: "test", answers: { confirm: { options: ["approve"] } } },
        }),
      },
      "ask",
      /test key/,
    ],
    [
      "a key that no longer works",
      { keyAnswer: () => problem(401, "invalid_api_key", "The key is not valid.") },
      "ask",
      /^No answer from Beepy: The key is not valid/,
    ],
    [
      "a plan without asks",
      { created: () => problem(403, "plan_required", "Asks need a paid plan.") },
      "ask",
      /paid plan/,
    ],
    [
      "an older API",
      { created: (ask) => without(ask, "details") },
      "ask",
      /cannot show the command yet/,
    ],
    [
      "an API that shows another command",
      { created: (ask) => ({ ...ask, details: { ...(ask.details as Fields), runs: "ls" } }) },
      "ask",
      /does not show the command as it was sent/,
    ],
    [
      "a key that ends during the wait",
      { answer: () => problem(401, "invalid_api_key", "The key is not valid.") },
      "ask",
      /not valid/,
    ],
  ])("%s", async (_name, o, decision, reason) => {
    const result = await setup(o).decide();
    expect(result.decision).toBe(decision);
    expect(result.reason).toMatch(reason);
    expect(result.reason).not.toContain("Dana");
  });

  it("not signed in", async () => {
    const { sent, decide } = setup({ env: { BEEPY_API_KEY: "" } });
    expect(await decide()).toMatchObject({
      decision: "ask",
      reason: "No answer from Beepy: Not signed in.",
    });
    expect(sent).toHaveLength(0);
  });

  it("asks nobody with a test key", async () => {
    const { sent, decide } = setup({ key: LIVE_KEY.replace("live", "test") });
    expect((await decide()).reason).toMatch(/test key/);
    expect(sent).toHaveLength(0);
  });

  it("a cut line: takes the ask back", async () => {
    const { calls, decide } = setup({ answer: () => new TypeError("fetch failed") });
    expect((await decide()).decision).toBe("ask");
    expect(calls.at(-1)).toBe(`DELETE /v1/asks/${askId(1)}`);
  });

  it("a file that changes again, and one that is gone", async () => {
    const twice = setup({
      waiting: (n) => {
        changing(twice.file)(n);
      },
    });
    expect(await twice.decide()).toMatchObject({
      decision: "deny",
      reason: expect.stringMatching(/"deploy\.sh" has changed again/) as string,
    });
    expect(twice.sent).toHaveLength(2);
    const gone = setup({
      waiting: () => {
        rmSync(gone.file("deploy.sh"));
      },
    });
    expect(await gone.decide()).toMatchObject({
      decision: "deny",
      reason: expect.stringMatching(/is gone/) as string,
    });
  });

  it.each<[string, string, "deny" | "ask", RegExp]>([
    ["a secret that cannot be hidden", 'TOKEN="$(cat key | sh)" ./x', "ask", /secret/],
    ["too long a command", `echo ${"x".repeat(4_000)}`, "ask", /4000/],
    ["one that is long only with its secret", `x --token ${"a".repeat(20_000)}`, "ask", /too long/],
    ["a command that moves on and on", "cd a;".repeat(100), "ask", /too long/],
    ["a character nobody can see", "echo a\u202eb", "deny", /\\u202e/],
    ["a blank that is no space", "./deploy.sh\u00a0prod", "deny", /\\u00a0/],
    [
      "a secret that may be what runs",
      'TOKEN=abc123; echo "$TOKEN" | docker login --password-stdin',
      "ask",
      /Put the secret into a variable before, outside this line/,
    ],
    ["an empty command", " ", "ask", /empty/],
  ])("%s: nothing is sent", async (_name, text, decision, reason) => {
    const { calls, decide } = setup();
    const result = await decide(command(text));
    expect(result.decision).toBe(decision);
    expect(result.reason).toMatch(reason);
    expect(calls).toEqual([]);
  });

  it("a signal: takes the ask back, also when a yes came with it", async () => {
    const s = setup({
      waiting: () => {
        s.signal();
      },
    });
    expect(await s.decide()).toMatchObject({ decision: "deny", reason: /Stopped/ });
    expect(s.calls.at(-1)).toBe(`DELETE /v1/asks/${askId(1)}`);
    expect(s.signals.size).toBe(0);
  });

  it("a signal after the yes, while the files are read once more", async () => {
    const at = Date.parse("2026-12-09T14:42:00Z");
    let isAnswered = false;
    const s = setup({
      answer: () => {
        isAnswered = true;
        return "approve";
      },
      over: {
        now: () => {
          if (isAnswered && new Error().stack?.includes("readShellFiles") === true) s.signal();
          return at;
        },
      },
    });
    expect(await s.decide()).toMatchObject({ decision: "deny", reason: /Stopped/ });
    expect(s.sent).toHaveLength(1);
  });

  it("a signal in the same moment as the yes, handed over only when nobody listens anymore", async () => {
    const s = setup({ lateSignal: true });
    expect(await s.decide()).toMatchObject({ decision: "deny", reason: /Stopped/ });
    expect(s.sent).toHaveLength(1);
  });

  it("a signal before the ask: sends none", async () => {
    const s = setup({
      keyAnswer: () => {
        s.signal();
        return json(200, keyInfo({ channels: [{ id: CHANNEL, name: "Deploys" }] }));
      },
    });
    expect((await s.decide()).decision).toBe("deny");
    expect(s.sent).toHaveLength(0);
  });
});

describe("beepy agent hook: what it does not ask about", () => {
  it.each(["Write", "Edit", "Monitor", "mcp__db__drop", "bash", "Bash "])(
    "leaves %s to the person at the computer",
    async (tool) => {
      const { calls, decide } = setup();
      const { decision, reason } = await decide({ tool_name: tool });
      expect(decision).toBe("ask");
      expect(reason).toContain("shell commands only");
      expect(calls).toEqual([]);
    },
  );

  it.each([{ elevated: true }, { run_in_background: "yes" }, { description: 1 }])(
    "does not pass over a field it does not know: %j",
    async (more) => {
      const { calls, decide } = setup();
      const { decision, reason } = await decide(command("ls", more));
      expect(decision).toBe("ask");
      expect(reason).toContain(`"${Object.keys(more)[0] ?? ""}"`);
      expect(calls).toEqual([]);
    },
  );

  it.each(["bypassPermissions", "plan", "tomorrow", undefined])(
    "denies instead of asking at the computer in the mode %s",
    async (permission_mode) => {
      const { decide } = setup({ answer: () => ({ status: "expired" }) });
      expect((await decide({ permission_mode })).decision).toBe("deny");
      expect((await decide({ permission_mode, tool_name: "Write" })).decision).toBe("deny");
    },
  );
});

describe("beepy agent hook: a failure blocks the step (exit code 2)", () => {
  it.each<[string, (request: Fields) => Fields | string]>([
    ["nothing", () => ""],
    ["no JSON", () => "{"],
    ["a list", () => "[]"],
    ["null", () => "null"],
    ["no event", (r) => without(r, "hook_event_name")],
    ["another event", (r) => ({ ...r, hook_event_name: "PermissionRequest" })],
    ["no tool", (r) => without(r, "tool_name")],
    ["no input", (r) => without(r, "tool_input")],
    ["no command", (r) => ({ ...r, tool_input: {} })],
    ["a command that is no text", (r) => ({ ...r, tool_input: { command: ["ls"] } })],
    ["no folder", (r) => without(r, "cwd")],
    ["a folder without its place", (r) => ({ ...r, cwd: "app" })],
  ])("%s", async (_name, change) => {
    const { request, hook, calls } = setup();
    const { code, out, err } = await hook(change(request()));
    expect({ code, out }).toEqual({ code: 2, out: "" });
    expect(err).toContain("beepy agent hook");
    expect(calls).toEqual([]);
  });

  it.each([
    ["--wat"],
    ["--wait"],
    ["--wait", "soon"],
    ["--wait", "30s"],
    ["now"],
    ["--channel", ""],
  ])("a typing error in the settings: %s %s", async (...args) => {
    const { request, hook } = setup();
    const { code, out, err } = await hook(request(), ...args);
    expect({ code, out }).toEqual({ code: 2, out: "" });
    expect(err).not.toBe("");
  });

  it("a terminal on stdin, and a request that is too large", async () => {
    const terminal = setup({ over: { stdinIsTTY: true } });
    expect(await terminal.hook()).toMatchObject({ code: 2, out: "" });
    const io = recordingIo();
    const { rt } = fakeRuntime({
      stdinIsTTY: false,
      readStdin: () => Promise.reject(new Error("too large")),
    });
    expect(await run(["agent", "hook"], io, rt)).toBe(2);
  });

  it("only for the hook itself", async () => {
    expect(isHookCall(["agent", "hook"])).toBe(true);
    expect(isHookCall(["--profile", "acme", "--debug", "agent", "hook", "--wat"])).toBe(true);
    expect(isHookCall(["send", "agent", "hook"])).toBe(false);
    expect(isHookCall(["agent", "setup", "hook"])).toBe(false);
    expect(isHookCall(["ask", "--confirm", "x", "--", "beepy", "agent", "hook"])).toBe(false);
    const { rt } = fakeRuntime();
    expect(await run(["agent", "setup", "--wat"], recordingIo(), rt)).toBe(64);
  });
});
