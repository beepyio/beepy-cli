// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  processRuntime,
  type Child,
  type ChildExit,
  type Program,
  type Runtime,
} from "../src/core/runtime.js";
import { run } from "../src/program.js";
import { fakeRuntime, json, keyInfo, LIVE_KEY, problem, recordingIo } from "./helpers.js";

const onWindows = process.platform === "win32";
const isRoot = process.getuid?.() === 0;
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

type Fields = Record<string, unknown>;

interface Setup {
  /** Runs while the n-th ask waits, right before its answer comes. */
  readonly waiting?: (n: number) => void;
  /** The option chosen for the n-th ask, or how else it ends. */
  readonly answer?: (n: number) => string | Fields | Response;
  readonly created?: (ask: Fields) => Fields | Response;
  readonly exit?: ChildExit;
  readonly over?: Omit<Partial<Runtime>, "env">;
  readonly env?: Record<string, string>;
}

/** An API that keeps every ask, a folder with `deploy.sh` in it, and a machine that records what is started. */
function setup(o: Setup = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "beepy-command-")));
  const file = (name: string) => join(folder, name);
  writeFileSync(file("deploy.sh"), "#!/bin/sh\necho one\n");
  chmodSync(file("deploy.sh"), 0o755);
  const sent: Fields[] = [];
  const keys: (string | null)[] = [];
  const asks: Fields[] = [];
  const calls: string[] = [];
  const started: { argv: readonly string[]; program: Program | undefined }[] = [];
  const raised: string[] = [];
  const clock = { now: Date.parse("2026-12-09T14:42:00Z") };
  const { rt } = fakeRuntime({
    cwd: folder,
    env: { BEEPY_API_KEY: LIVE_KEY, TZ: "UTC", PATH: folder, ...o.env },
    now: () => clock.now,
    api: async (request) => {
      const path = new URL(request.url).pathname;
      calls.push(`${request.method} ${path}`);
      if (path === "/v1/key")
        return json(200, keyInfo({ channels: [{ id: CHANNEL, name: "Deploys" }] }));
      if (path === "/v1/asks") {
        const body = (await request.json()) as Fields;
        sent.push(body);
        keys.push(request.headers.get("Idempotency-Key"));
        const ask: Fields = {
          id: askId(sent.length),
          channel_id: CHANNEL,
          title: body.title,
          questions: body.questions,
          status: "pending",
          answer: null,
          expires_at: new Date(clock.now + Number(body.expires_in) * 1000).toISOString(),
          created_at: new Date(clock.now).toISOString(),
          details: { ...NOT_SENT, ...(body.details as Fields) },
        };
        asks.push(ask);
        const made = o.created?.(ask) ?? ask;
        return made instanceof Response ? made : json(201, made);
      }
      const n = sent.length;
      const ask = asks[n - 1] ?? {};
      if (request.method === "DELETE") return json(200, { ...ask, status: "cancelled" });
      o.waiting?.(n);
      clock.now += 5_000;
      const answer = o.answer?.(n) ?? "approve";
      if (answer instanceof Response) return answer;
      if (typeof answer !== "string") return json(200, { ...ask, ...answer });
      return json(200, {
        ...ask,
        status: "answered",
        answer: {
          answers: { confirm: { options: [answer] } },
          answered_by: { first_name: "Dana", last_name: "Whitfield" },
          answered_at: new Date(clock.now).toISOString(),
        },
      });
    },
    spawn: (argv, _onOutput, program): Child => {
      started.push({ argv, program });
      return {
        exited: Promise.resolve(o.exit ?? { code: 0, signal: null }),
        kill: () => undefined,
      };
    },
    raise: (signal) => {
      raised.push(signal);
    },
    ...o.over,
  });
  const ask = async (...args: string[]) => {
    const io = recordingIo();
    const code = await run(["ask", ...args], io, rt);
    return { code, out: io.stdout(), err: io.stderr() };
  };
  const details = (n: number) => sent[n - 1]?.details as Fields;
  return { folder, file, sent, keys, calls, started, raised, clock, ask, details, rt };
}

const ONLY = "Beepy only checks that these files are unchanged before the line starts:";
const CONFIRM = ["--confirm", "Deploy?"];
const DEPLOY = ["--", "./deploy.sh", "prod"];
const edit = (path: string) => {
  writeFileSync(path, "#!/bin/sh\necho two\n");
};

describe("beepy ask --confirm … -- <command>", () => {
  it("shows the words, starts exactly them after an Approve, once, and leaves stdout to the command", async () => {
    const m = setup();
    const { code, out, err } = await m.ask(...CONFIRM, "--where", "api-prod", ...DEPLOY, "a b");
    expect(code).toBe(0);
    expect(m.details(1)).toEqual({
      runs: "./deploy.sh prod 'a b'",
      runs_kind: "command",
      where: 'Sender says: "api-prod"',
      about: `${ONLY} deploy.sh.`,
      permanent: false,
      tied: true,
      hidden_parts: 0,
    });
    expect(m.sent[0]).not.toHaveProperty("text");
    expect(m.sent[0]).toMatchObject({ expires_in: 600 });
    expect(m.started).toEqual([
      {
        argv: ["./deploy.sh", "prod", "a b"],
        program: { kind: "file", path: "./deploy.sh" },
      },
    ]);
    expect(out).toBe("");
    expect(err).toBe(
      "? Deploy?\n  Sent to Hugsy › #Deploys · Approve or Deny in Beepy\n" +
        "  Runs: ./deploy.sh prod 'a b'\n... Waiting for an answer (up to 10m)\n" +
        "✓ Approved by Dana Whitfield after 5s\n✓ Finished  exit 0 · 0s\n",
    );
  });

  it("the command's own exit code comes back, also one that beepy uses itself", async () => {
    for (const own of [1, 5, 64, 200]) {
      const m = setup({ exit: { code: own, signal: null } });
      const { code, err } = await m.ask(...CONFIRM, ...DEPLOY);
      expect(code).toBe(own);
      expect(err).toContain(`✗ Failed  exit ${String(own)} · 0s\n`);
      const { code: again, out, err: line } = await m.ask("--json", ...CONFIRM, ...DEPLOY);
      expect(again).toBe(own);
      expect(out).toBe("");
      expect(JSON.parse(line.trimEnd().split("\n").at(-1) ?? "")).toMatchObject({
        started: true,
        exit_code: own,
        signal: null,
        ask: { status: "answered" },
      });
    }
  });

  it("ends with the signal that ended the command", async () => {
    const m = setup({ exit: { code: null, signal: "SIGTERM" } });
    const { code, err } = await m.ask(...CONFIRM, ...DEPLOY);
    expect(code).toBe(143);
    expect(m.raised).toEqual(["SIGTERM"]);
    expect(err).toContain("Stopped  SIGTERM");
  });

  const noYes: [string, number, Fields | string][] = [
    ["Deny", 5, "deny"],
    ["expired", 2, { status: "expired" }],
    ["canceled", 3, { status: "cancelled" }],
    ["an unknown status", 1, { status: "paused" }],
    ["answered without an answer", 1, { status: "answered", answer: null }],
    ["another command in the answer", 1, { details: { runs: "./other.sh" }, status: "answered" }],
  ];
  it.each(noYes)("%s starts nothing: exit %i", async (_name, exit, answer) => {
    const m = setup({ answer: () => answer });
    expect((await m.ask(...CONFIRM, ...DEPLOY)).code).toBe(exit);
    const { code, out, err } = await m.ask("--json", "--quiet", ...CONFIRM, ...DEPLOY);
    expect(code).toBe(exit);
    expect(out).toBe("");
    expect(JSON.parse(err)).toMatchObject({ started: false, exit_code: exit, ask: {} });
    expect(m.started).toEqual([]);
  });

  it("a wrong key, a cut line, and an API that does not show the command start nothing", async () => {
    const wrong: Setup[] = [
      { created: () => problem(401, "invalid_api_key", "Not a key.") },
      { answer: () => problem(401, "invalid_api_key", "Not a key.") },
      {
        answer: () => {
          throw new TypeError("fetch failed");
        },
      },
      { created: (ask) => ({ ...ask, details: null }) },
      { created: (ask) => ({ ...ask, details: { ...(ask.details as Fields), tied: false } }) },
    ];
    for (const o of wrong) {
      const m = setup(o);
      const { code, out } = await m.ask("--json", ...CONFIRM, ...DEPLOY);
      expect([1, 4]).toContain(code);
      if (out !== "") expect(JSON.parse(out)).toMatchObject({ started: false });
      expect(m.started).toEqual([]);
    }
  });

  it("Ctrl-C while it waits cancels the ask and starts nothing, also when the Approve comes with it", async () => {
    let press: () => void = () => undefined;
    const m = setup({
      waiting: () => {
        press();
      },
      over: {
        onInterrupt: (handler) => {
          press = handler;
          return () => Promise.resolve();
        },
      },
    });
    const { code } = await m.ask(...CONFIRM, ...DEPLOY);
    expect(code).toBe(130);
    expect(m.started).toEqual([]);
  });

  it("passes signals on to the command; Ctrl-C only without a terminal, where the command does not get it itself", async () => {
    for (const [hasTerminal, passed] of [
      [false, ["SIGINT", "SIGTERM"]],
      [true, ["SIGTERM"]],
    ] as const) {
      const got: string[] = [];
      const m = setup({
        over: {
          hasTerminal,
          onSignals: (_signals, handler) => {
            handler("SIGINT");
            handler("SIGTERM");
            return () => Promise.resolve();
          },
          spawn: () => ({
            exited: Promise.resolve({ code: 0, signal: null }),
            kill: (signal) => got.push(signal),
          }),
        },
      });
      await m.ask(...CONFIRM, ...DEPLOY);
      expect(got).toEqual(passed);
    }
  });

  it("a computer that slept through the wait starts nothing", async () => {
    const slept = setup({
      waiting: () => {
        slept.clock.now += 3_600_000;
      },
    });
    const { code, err } = await slept.ask(...CONFIRM, ...DEPLOY);
    expect(code).toBe(1);
    expect(err).toContain("The wait was over before the answer was read");
    expect(slept.started).toEqual([]);
  });

  it("says why a command did not start: exit 1, not a code of the command", async () => {
    const m = setup({
      over: {
        spawn: () => {
          const exited = Promise.reject<ChildExit>(
            Object.assign(new Error("x"), { code: "EACCES" }),
          );
          exited.catch(() => undefined);
          return { exited, kill: () => undefined };
        },
      },
    });
    const { code, out } = await m.ask("--json", ...CONFIRM, ...DEPLOY);
    expect(code).toBe(1);
    expect(JSON.parse(out)).toMatchObject({ code: "command_not_started", started: false });
  });

  it("hides a secret on the card and starts the command with the real one", async () => {
    const secret = "hunter".repeat(2);
    const m = setup();
    const { code, err } = await m.ask(
      ...CONFIRM,
      ...DEPLOY,
      "--token",
      secret,
      `--key-secret=${secret}`,
    );
    expect(code).toBe(0);
    expect(m.details(1)).toMatchObject({
      runs: "./deploy.sh prod --token … --key-secret=…",
      hidden_parts: 2,
    });
    expect(JSON.stringify(m.sent) + err).not.toContain(secret);
    expect(err).toContain("2 secrets hidden");
    expect(m.started[0]?.argv.slice(2)).toEqual(["--token", secret, `--key-secret=${secret}`]);
  });
});

describe("a file that changes while the ask waits", () => {
  it("starts nothing and asks once more, in place of the first ask, for the rest of the wait", async () => {
    const m = setup({
      waiting: (n) => {
        if (n === 1) edit(m.file("deploy.sh"));
      },
    });
    const { code, err } = await m.ask(...CONFIRM, "--about", "Release 2", ...DEPLOY);
    expect(code).toBe(0);
    expect(m.sent).toHaveLength(2);
    expect(m.details(2)).toEqual({
      ...m.details(1),
      about: `Asked again: deploy.sh changed after the first answer. ${ONLY} deploy.sh. Sender says: "Release 2"`,
      replaces: askId(1),
    });
    expect(m.sent[1]).toMatchObject({ title: "Deploy?", expires_in: 595 });
    expect(new Set(m.keys).size).toBe(2);
    expect(err).toContain('"deploy.sh" has changed since the ask was sent');
    expect(m.started).toHaveLength(1);
  });

  it("a Deny to the second ask starts nothing, and a second change ends it: exit 1", async () => {
    const denied = setup({
      waiting: (n) => {
        if (n === 1) edit(denied.file("deploy.sh"));
      },
      answer: (n) => (n === 1 ? "approve" : "deny"),
    });
    expect((await denied.ask(...CONFIRM, ...DEPLOY)).code).toBe(5);
    expect(denied.started).toEqual([]);

    const twice = setup({
      waiting: (n) => {
        writeFileSync(twice.file("deploy.sh"), `echo ${String(n)}`);
      },
    });
    const { code, err } = await twice.ask(...CONFIRM, ...DEPLOY);
    expect(code).toBe(1);
    expect(err).toContain('"deploy.sh" has changed again');
    expect(twice.sent).toHaveLength(2);
    expect(twice.started).toEqual([]);
  });

  it("asks no second time when less than a minute is left", async () => {
    const m = setup({
      waiting: () => {
        edit(m.file("deploy.sh"));
        m.clock.now += 20_000;
      },
    });
    const { code, err } = await m.ask(...CONFIRM, "--wait=80s", ...DEPLOY);
    expect(code).toBe(1);
    expect(err).toContain("less than a minute is left");
    expect(m.sent).toHaveLength(1);
    expect(m.started).toEqual([]);
  });

  it("a program or a file that is gone starts nothing: exit 1, no second ask", async () => {
    for (const [gone, command] of [
      ["deploy.sh", DEPLOY],
      ["a.yml", ["--", "./deploy.sh", "a.yml"]],
    ] as const) {
      const m = setup({
        waiting: () => {
          rmSync(m.file(gone));
        },
      });
      writeFileSync(m.file("a.yml"), "a");
      const { code, err } = await m.ask(...CONFIRM, ...command);
      expect(code).toBe(1);
      expect(err).toContain(`"${gone}" is gone`);
      expect(m.sent).toHaveLength(1);
      expect(m.started).toEqual([]);
    }
  });

  const named: string[][] = [
    ["conf/a.yml"],
    ["--config=conf/a.yml"],
    ["-fconf/a.yml"],
    ["@conf/a.yml"],
    ["--data=@conf/a.yml"],
    ["conf/a.yml:/etc/a.yml"],
    ["sh -c './deploy.sh; ./conf/a.yml'"],
    ["type=bind,src=conf/a.yml"],
  ];
  it.each(named)("sees a change of the file named in %j", async (word) => {
    const m = setup({
      waiting: () => {
        writeFileSync(m.file("conf/a.yml"), "two");
      },
      answer: (n) => (n === 1 ? "approve" : "deny"),
    });
    mkdirSync(m.file("conf"));
    writeFileSync(m.file("conf/a.yml"), "one");
    expect((await m.ask(...CONFIRM, "--", "./deploy.sh", word)).code).toBe(5);
    expect(m.sent).toHaveLength(2);
    expect(m.started).toEqual([]);
  });

  it("sees a file that was not there before the ask", async () => {
    const m = setup({
      waiting: () => {
        writeFileSync(m.file("late.py"), "x");
      },
      answer: (n) => (n === 1 ? "approve" : "deny"),
    });
    expect((await m.ask(...CONFIRM, "--", "./deploy.sh", "late.py")).code).toBe(5);
    expect(m.started).toEqual([]);
  });

  it("shows what --data @file holds now in the second ask", async () => {
    const m = setup({
      waiting: () => {
        edit(m.file("deploy.sh"));
      },
      answer: (n) => (n === 1 ? "approve" : "deny"),
    });
    await m.ask(...CONFIRM, "--data", `@${m.file("deploy.sh")}`, ...DEPLOY);
    expect(m.sent.map((body) => body.body)).toEqual([
      "#!/bin/sh\necho one\n",
      "#!/bin/sh\necho two\n",
    ]);
  });

  it.skipIf(onWindows)("follows a line for a shell to the file it starts", async () => {
    const m = setup({
      env: { PATH: "/bin" },
      answer: (n) => (n === 1 ? "approve" : "deny"),
      waiting: () => {
        writeFileSync(m.file("app/run.sh"), "#!/bin/sh\necho two\n");
      },
    });
    mkdirSync(m.file("app"));
    writeFileSync(m.file("app/run.sh"), "#!/bin/sh\necho one\n");
    await m.ask(...CONFIRM, "--", "sh", "-c", "D=app; cd -- $D && sh run.sh");
    expect(m.sent).toHaveLength(2);
    expect(m.started).toHaveLength(0);
  });

  it.skipIf(onWindows)("says in the ask when it cannot follow a part of the command", async () => {
    const m = setup({ env: { PATH: "/bin" } });
    const note = "Beepy cannot check a part of it.";
    await m.ask(...CONFIRM, "--", "sh", "-c", "sh dep*.sh");
    expect(m.details(1).about).toBe(`${note} Beepy compared no files.`);
    await m.ask(...CONFIRM, "--about", "Ships it", "--", "sh", "-c", "sh $(ls)");
    expect(m.details(2).about).toBe(`${note} Beepy compared no files. Sender says: "Ships it"`);
    await m.ask(...CONFIRM, "--about", "Ships it", "--", "sh", "-c", "sh ./deploy.sh");
    expect(m.details(3).about).toBe(`${ONLY} deploy.sh. Sender says: "Ships it"`);
    await m.ask(...CONFIRM, "--", "./deploy.sh", "--rotate-token", "production");
    expect(m.details(4).about).toBe(`${note} ${ONLY} deploy.sh.`);
  });

  it("sends nothing when what it would hide is the name of a file", async () => {
    const m = setup();
    for (const words of [
      ["--", "./deploy.sh", "--token", "deploy.sh"],
      ["--runs", "./x --token deploy.sh"],
    ])
      expect(await m.ask(...CONFIRM, ...words)).toMatchObject({ code: 64 });
    expect(m.sent).toHaveLength(0);
  });

  it("does not name a file in the ask whose name is hidden there", async () => {
    const secret = "hunter".repeat(2);
    const m = setup({
      waiting: () => {
        writeFileSync(m.file(secret), "x");
      },
    });
    await m.ask(...CONFIRM, ...DEPLOY, "--token", secret);
    expect(m.details(2).about).toBe(
      `Asked again: a file that Beepy checks changed after the first answer. Beepy cannot check a part of it. ${ONLY} deploy.sh and 1 more.`,
    );
    expect(JSON.stringify(m.sent)).not.toContain(secret);
  });

  it.skipIf(onWindows)(
    "sees another program first on the PATH, and a link that leads elsewhere",
    async () => {
      const m = setup({
        env: { PATH: "" },
        answer: (n) => (n === 1 ? "approve" : "deny"),
        waiting: () => {
          copyFileSync(m.file("deploy.sh"), m.file("first/deploy.sh"));
        },
      });
      mkdirSync(m.file("first"));
      Object.assign(m.rt.env, { PATH: `${m.file("first")}:${m.folder}` });
      expect((await m.ask(...CONFIRM, "--", "deploy.sh")).code).toBe(5);
      expect(m.started).toEqual([]);

      const linked = setup({
        answer: (n) => (n === 1 ? "approve" : "deny"),
        waiting: () => {
          rmSync(linked.file("now"));
          symlinkSync("b.sh", linked.file("now"));
        },
      });
      copyFileSync(linked.file("deploy.sh"), linked.file("b.sh"));
      symlinkSync("deploy.sh", linked.file("now"));
      expect((await linked.ask(...CONFIRM, "--", "./now")).code).toBe(5);
      expect(linked.started).toEqual([]);
    },
  );

  it.skipIf(onWindows || isRoot)(
    "a file that cannot be read starts nothing, before and after",
    async () => {
      const before = setup();
      writeFileSync(before.file("a.yml"), "x", { mode: 0o000 });
      const early = await before.ask(...CONFIRM, "--", "./deploy.sh", "a.yml");
      expect(early.code).toBe(1);
      expect(early.err).toContain('Could not read "a.yml"');
      expect(before.calls).toEqual([]);

      const after = setup({
        waiting: () => {
          chmodSync(after.file("a.yml"), 0o000);
        },
      });
      writeFileSync(after.file("a.yml"), "x");
      expect((await after.ask(...CONFIRM, "--", "./deploy.sh", "a.yml")).code).toBe(1);
      expect(after.sent).toHaveLength(1);
      expect(after.started).toEqual([]);
    },
  );
});

describe("wrong use exits 64 before any call", () => {
  const wrong: [string[], string][] = [
    [[...CONFIRM, "--"], "There is no command after --"],
    [[...CONFIRM, "--", ""], 'There is no program ""'],
    [[...CONFIRM, "--", "./none.sh"], 'There is no program "./none.sh"'],
    [[...CONFIRM, "--", "none"], 'There is no program "none"'],
    [[...CONFIRM, "--runs", "x", ...DEPLOY], "Give the command once"],
    [[...CONFIRM, "--no-wait", ...DEPLOY], "leave out --no-wait"],
    [[...CONFIRM, "--wait=30s", ...DEPLOY], "must end with the wait"],
    [[...CONFIRM, "--wait=5m", "--expires-in", "10m", ...DEPLOY], "must end with the wait"],
    [[...CONFIRM, "--idempotency-key", "k", ...DEPLOY], "takes no --idempotency-key"],
    [[...CONFIRM, "Text", ...DEPLOY], "Beepy writes the text"],
    [[...CONFIRM, "--body", "-", ...DEPLOY], "Beepy writes the text"],
    [[...CONFIRM, ...DEPLOY, "--token", "a b"], "a secret that cannot be hidden"],
    [[...CONFIRM, ...DEPLOY, "x".repeat(4_000)], "takes up to 4000"],
    [["--confirm", "Q", "./deploy.sh", "prod"], "Too many arguments"],
  ];
  it.each(wrong)("%j", async (args, text) => {
    const m = setup();
    const { code, err } = await m.ask(...args);
    expect(err.toLowerCase()).toContain(text.toLowerCase());
    expect(code).toBe(64);
    expect(m.calls).toEqual([]);
    expect(m.started).toEqual([]);
  });

  it("options of the command are its own, also those that beepy has", async () => {
    const m = setup();
    const own = ["./deploy.sh", "--json", "--quiet", "--wait", "-V", "--", "--no-wait"];
    const { code, err } = await m.ask(...CONFIRM, "--", ...own);
    expect(code).toBe(0);
    expect(err).toContain("Approved");
    expect(m.started[0]?.argv).toEqual(own);
  });

  it("--dry-run shows the request, asks nobody and starts nothing: exit 4", async () => {
    const m = setup();
    const { code, out } = await m.ask(...CONFIRM, "--dry-run", ...DEPLOY);
    expect(code).toBe(4);
    expect(out).toContain('"runs": "./deploy.sh prod"');
    expect(m.calls).toEqual([]);
    expect(m.started).toEqual([]);
  });

  it("a -- in front of the question still only allows a dash in it", async () => {
    const m = setup({ created: (ask) => ({ ...ask, details: undefined }) });
    const { code } = await m.ask("--confirm", "--", "-5 degrees?", "text");
    expect(code).toBe(0);
    expect(m.sent[0]).toMatchObject({ title: "-5 degrees?", text: "text" });
    expect(m.started).toEqual([]);
  });
});

describe("with real programs", () => {
  const realSpawn: Runtime["spawn"] = (argv, onOutput, program) =>
    processRuntime().spawn(argv, onOutput, program);
  const PRINT =
    'require("node:fs").writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)))';
  const HOSTILE = [
    "a b",
    "",
    "$HOME",
    "%PATH%",
    "*",
    "it's",
    'say "x"',
    "a;b",
    "&calc",
    "a\\",
    "é",
  ];

  it("the program gets exactly the words that were shown", async () => {
    const m = setup({ over: { spawn: realSpawn } });
    writeFileSync(m.file("print.cjs"), PRINT);
    const command = [process.execPath, m.file("print.cjs"), m.file("out.json"), ...HOSTILE, "a\nb"];
    const { code, err } = await m.ask(...CONFIRM, "--", ...command);
    expect(err).toContain("Finished");
    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(m.file("out.json"), "utf8"))).toEqual([...HOSTILE, "a\nb"]);
  });

  it.skipIf(onWindows)(
    "a script on the PATH starts from the file that was checked, by its own name",
    async () => {
      const m = setup({ over: { spawn: realSpawn } });
      writeFileSync(
        m.file("beepy-test-who"),
        `#!/bin/sh\nprintf '%s|%s' "$0" "$1" > ${m.file("out.txt")}\nexit 7\n`,
        {
          mode: 0o755,
        },
      );
      expect((await m.ask(...CONFIRM, "--", "beepy-test-who", "$HOME")).code).toBe(7);
      expect(readFileSync(m.file("out.txt"), "utf8")).toBe(`${m.file("beepy-test-who")}|$HOME`);
    },
  );

  it.skipIf(onWindows)("a script sees its own name as it was typed", async () => {
    const m = setup({ over: { spawn: realSpawn, cwd: process.cwd() } });
    const typed = relative(process.cwd(), m.file("name.sh"));
    writeFileSync(m.file("name.sh"), `#!/bin/sh\nprintf '%s' "$0" > ${m.file("out.txt")}\n`, {
      mode: 0o755,
    });
    expect((await m.ask(...CONFIRM, "--", typed)).code).toBe(0);
    expect(readFileSync(m.file("out.txt"), "utf8")).toBe(typed);
  });

  describe.runIf(onWindows)("on Windows", () => {
    const windows = (waiting?: Setup["waiting"]) => {
      const m = setup({
        ...(waiting === undefined ? {} : { waiting }),
        answer: (n) => (n === 1 ? "approve" : "deny"),
        over: { spawn: realSpawn, platform: "win32" },
        env: {
          PATHEXT: ".COM;.EXE;.BAT;.CMD",
          SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
        },
      });
      writeFileSync(m.file("print.cjs"), PRINT);
      writeFileSync(
        m.file("print.cmd"),
        `@"${process.execPath}" "${m.file("print.cjs")}" "${m.file("out.json")}" %*\r\n`,
      );
      return m;
    };

    it("a .cmd file on the PATH gets exactly the words", async () => {
      const m = windows();
      expect((await m.ask(...CONFIRM, "--", "print", ...HOSTILE)).code).toBe(0);
      expect(JSON.parse(readFileSync(m.file("out.json"), "utf8"))).toEqual(HOSTILE);
      expect(m.details(1).runs).toMatch(/^print 'a b' '' '\$HOME' %PATH% '\*'/);
    });

    it("a .cmd file that changes while the ask waits is asked about again", async () => {
      const m = windows((n) => {
        if (n === 1) writeFileSync(m.file("print.cmd"), "@echo two\r\n");
      });
      expect((await m.ask(...CONFIRM, "--", "print", "a")).code).toBe(5);
      expect(m.sent).toHaveLength(2);
    });

    it("refuses a line break for a .cmd file before anybody is asked", async () => {
      const m = windows();
      const { code, err } = await m.ask(...CONFIRM, "--", "print", "a\nb");
      expect(code).toBe(64);
      expect(err).toContain("line break");
      expect(m.calls).toEqual([]);
    });
  });
});
