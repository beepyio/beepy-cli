// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Run } from "@beepyio/sdk";
import { describe, expect, it } from "vitest";
import {
  LINE_BREAK_REFUSED,
  type Child,
  type ChildExit,
  type Runtime,
} from "../src/core/runtime.js";
import { run } from "../src/program.js";
import { plain } from "../src/ui/style.js";
import {
  fakeRuntime,
  json,
  keyInfo,
  LIVE_KEY,
  problem,
  recordingIo,
  type Handler,
} from "./helpers.js";

const DEPLOYS = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a98";
const RUN_ID = "0193f0b0-aaaa-7bbb-8ccc-000000000010";
const POST_ID = "0193f0b0-aaaa-7bbb-8ccc-000000000011";
const ONE_CHANNEL = keyInfo({ channels: [{ id: DEPLOYS, name: "Deploys" }] });
const HEAD_START_MS = 2_000;
const HEARTBEAT_MS = 300_000;

function runOf(over: Partial<Run> = {}): Run {
  return {
    id: RUN_ID,
    post_id: POST_ID,
    channel_id: DEPLOYS,
    run_key: "cli-x",
    title: "npm run deploy",
    status: "running",
    seq: 0,
    started_at: "2026-12-09T01:00:00Z",
    ...over,
  };
}

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | null;
  readonly idempotencyKey: string | null;
}

/** The runs API: `GET /v1/key`, start (201), heartbeat (202) and end (the run with the result). */
function runsApi(
  o: {
    info?: unknown;
    start?: (body: Record<string, unknown>) => Response | Promise<Response>;
    end?: (body: Record<string, unknown>, n: number) => Response | Promise<Response>;
    heartbeat?: (n: number) => Response;
  } = {},
) {
  const calls: Call[] = [];
  const handler: Handler = async (request) => {
    const path = new URL(request.url).pathname;
    const text = request.method === "GET" ? "" : await request.text();
    const body = text === "" ? null : (JSON.parse(text) as Record<string, unknown>);
    calls.push({
      method: request.method,
      path,
      body,
      idempotencyKey: request.headers.get("Idempotency-Key"),
    });
    if (path === "/v1/key") return json(200, o.info ?? ONE_CHANNEL);
    if (path === "/v1/runs" && request.method === "POST") {
      return (
        o.start ?? ((b) => json(201, runOf({ run_key: String(b.run_key), title: String(b.title) })))
      )(body ?? {});
    }
    if (path === `/v1/runs/${RUN_ID}` && request.method === "PATCH") {
      const n = calls.filter((c) => c.method === "PATCH").length;
      return o.heartbeat?.(n) ?? json(202, { run_id: RUN_ID, seq: n });
    }
    if (path === `/v1/runs/${RUN_ID}/end`) {
      const n = calls.filter((c) => c.path.endsWith("/end")).length;
      return (
        o.end ??
        ((b) =>
          json(200, runOf({ status: b.result as Run["status"], ended_at: "2026-12-09T01:03:12Z" })))
      )(body ?? {}, n);
    }
    return problem(404, "not_found", "Not found.");
  };
  return { handler, calls };
}

/**
 * A runtime whose command ends as told. Head start and heartbeat sleeps last until aborted (unless `heartbeats` lets
 * some pass); retry sleeps pass at once. The clock moves 192 s while the command runs.
 */
function setup(
  api: Handler,
  o: {
    exit?: ChildExit | Error;
    output?: readonly string[];
    heartbeats?: number;
    env?: Record<string, string>;
    over?: Partial<Omit<Runtime, "env">>;
    beforeExit?: (ctx: {
      kill: string[];
      signal: (s: NodeJS.Signals) => void;
    }) => Promise<void> | void;
  } = {},
) {
  const spawned: { argv: readonly string[]; piped: boolean }[] = [];
  const killed: string[] = [];
  const raised: string[] = [];
  const sleeps: number[] = [];
  let heartbeatsLeft = o.heartbeats ?? 0;
  let clock = 1_000_000;
  let handler: ((signal: NodeJS.Signals) => void) | null = null;
  let signals: readonly string[] = [];
  const { rt, requests } = fakeRuntime({
    api,
    env: { BEEPY_API_KEY: LIVE_KEY, ...o.env },
    now: () => clock,
    sleep: (ms, signal) => {
      sleeps.push(ms);
      // Retry waits pass at once; the head start and the heartbeat pause (both abortable) last until aborted.
      if (signal === undefined) return Promise.resolve();
      if (ms === HEARTBEAT_MS && heartbeatsLeft > 0) {
        heartbeatsLeft -= 1;
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        if (signal.aborted) resolve();
        signal.addEventListener("abort", () => {
          resolve();
        });
      });
    },
    onSignals: (list, h) => {
      signals = list;
      handler = h;
      return () => {
        handler = null;
        return Promise.resolve();
      };
    },
    raise: (signal) => {
      raised.push(signal);
    },
    spawn: (argv, onOutput): Child => {
      spawned.push({ argv, piped: onOutput !== undefined });
      for (const chunk of o.output ?? []) onOutput?.(new TextEncoder().encode(chunk));
      const exited = (async () => {
        // The command "runs" once beepy listens for signals to pass on (right after it spawned the command).
        await until(() => handler !== null);
        await o.beforeExit?.({
          kill: killed,
          signal: (s) => {
            handler?.(s);
          },
        });
        clock += 192_000;
        if (o.exit instanceof Error) throw o.exit;
        return o.exit ?? { code: 0, signal: null };
      })();
      return {
        exited,
        kill: (signal) => {
          killed.push(signal);
        },
      };
    },
    ...o.over,
  });
  return { rt, requests, spawned, killed, raised, sleeps, signals: () => signals };
}

/** Waits until `ready()` holds, one turn of the event loop at a time (or gives up after many turns). */
async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !ready(); i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const spawnError = (code: string) => Object.assign(new Error(code), { code });
const ends = (calls: readonly Call[]) => calls.filter((c) => c.path.endsWith("/end"));

describe("beepy run", () => {
  it("starts a run, runs the command untouched, ends it and passes exit 0 through (the drawn done state)", async () => {
    const api = runsApi();
    const s = setup(api.handler);
    const io = recordingIo();
    expect(await run(["run", "--", "npm", "run", "deploy"], io, s.rt)).toBe(0);
    expect(io.stdout()).toBe("");
    expect(io.stderr()).toBe(
      '› Started "npm run deploy" · posted to Hugsy › #Deploys\n' +
        '✓ Finished "npm run deploy"  exit 0 · 3m 12s\n' +
        `  Posted to Hugsy › #Deploys · Post ${POST_ID}\n`,
    );
    expect(s.spawned).toEqual([{ argv: ["npm", "run", "deploy"], piped: false }]);
    expect(api.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /v1/key",
      "POST /v1/runs",
      `POST /v1/runs/${RUN_ID}/end`,
    ]);
    const start = api.calls[1];
    expect(start?.body).toEqual({ run_key: start?.body?.run_key, title: "npm run deploy" });
    expect(start?.body?.run_key).toMatch(/^cli-[0-9a-f]{24}$/);
    expect(start?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(ends(api.calls)[0]?.body).toEqual({
      result: "succeeded",
      text: "Exit code 0 after 3m 12s.",
    });
    expect(ends(api.calls)[0]?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(s.raised).toEqual([]);
    expect(io.stderr()).not.toContain(LIVE_KEY);
  });

  it("passes a failing command's own exit code through and ends the run failed (the drawn failed state)", async () => {
    const api = runsApi();
    const s = setup(api.handler, { exit: { code: 3, signal: null } });
    const io = recordingIo(true);
    expect(await run(["run", "--", "npm", "run", "deploy"], io, s.rt)).toBe(3);
    const lines = plain(io.stderr());
    expect(lines).toContain('✗ Failed "npm run deploy"  exit 3 · 3m 12s');
    expect(io.stderr()).toContain("\x1b["); // a terminal gets colour
    expect(ends(api.calls)[0]?.body).toEqual({
      result: "failed",
      text: "Exit code 3 after 3m 12s.",
    });
  });

  it("keeps option values and tokens out of the default title; --title, --url, --priority, --channel go to the start", async () => {
    const api = runsApi({ info: keyInfo() });
    const s = setup(api.handler);
    const io = recordingIo();
    const argv = ["./notify.sh", "-k", "Xy7value", "deploy"];
    expect(await run(["run", "--channel", "Deploys", "--", ...argv], io, s.rt)).toBe(0);
    expect(api.calls[1]?.body).toMatchObject({ title: "./notify.sh", channel_id: DEPLOYS });
    expect(JSON.stringify(api.calls)).not.toContain("Xy7value");
    expect(s.spawned[0]?.argv).toEqual(argv);

    const api2 = runsApi();
    const s2 = setup(api2.handler);
    const args = [
      "run",
      "--title",
      "Deploy web",
      "--url",
      "https://ci.example.com/1",
      "--priority",
      "urgent",
    ];
    expect(
      await run([...args, "--run-key", "github:acme/web:42", "--", "make"], recordingIo(), s2.rt),
    ).toBe(0);
    expect(api2.calls[1]?.body).toEqual({
      run_key: "github:acme/web:42",
      title: "Deploy web",
      url: "https://ci.example.com/1",
      priority: "urgent",
    });
  });

  it("stops before running anything on a wrong use of beepy run itself (exit 64)", async () => {
    for (const args of [
      ["run"],
      ["run", "--title", " ", "--", "ls"],
      ["run", "--title", "x".repeat(201), "--", "ls"],
      ["run", "--run-key", "0193f0b0-aaaa-7bbb-8ccc-000000000010", "--", "ls"],
      ["run", "--run-key", "has space", "--", "ls"],
      ["run", "--tail", "0", "--", "ls"],
      ["run", "--tail", "1001", "--", "ls"],
      ["run", "--tail", "ten", "--", "ls"],
      ["run", "--url", "http://ci.example.com", "--", "ls"],
      ["run", "--priority", "loud", "--", "ls"],
    ]) {
      const api = runsApi();
      const s = setup(api.handler);
      expect(await run(args, recordingIo(), s.rt), args.join(" ")).toBe(64);
      expect(s.spawned).toEqual([]);
      expect(api.calls).toEqual([]);
    }
  });

  it("runs the command anyway when Beepy cannot be told, with one warning; --strict turns a success into exit 1", async () => {
    const down: Handler = () => Promise.reject(new TypeError("fetch failed"));
    for (const [args, exit, expected] of [
      [[], { code: 0, signal: null }, 0],
      [["--strict"], { code: 0, signal: null }, 1],
      [["--strict"], { code: 2, signal: null }, 2],
    ] as const) {
      const s = setup(down, { exit });
      const io = recordingIo();
      expect(await run(["run", ...args, "--", "make"], io, s.rt)).toBe(expected);
      expect(s.spawned).toHaveLength(1);
      expect(io.stderr()).toMatch(
        /^! Not posted: Could not reach the Beepy API at api\.beepy\.io\. \(/,
      );
      expect(io.stderr()).toMatch(/ {2}exit \d · 3m 12s\n$/);
    }
  });

  it("runs the command without a key and says how to sign in", async () => {
    const s = setup(runsApi().handler, { env: { BEEPY_API_KEY: "" } });
    const io = recordingIo();
    expect(await run(["run", "--", "make"], io, s.rt)).toBe(0);
    expect(io.stderr()).toContain(
      "! Not posted: Not signed in. Run beepy login, or set BEEPY_API_KEY.",
    );
    expect(s.spawned).toHaveLength(1);
  });

  it("warns when the key reaches several channels and no --channel is given, and still runs the command", async () => {
    const api = runsApi({ info: keyInfo() });
    const s = setup(api.handler);
    const io = recordingIo();
    expect(await run(["run", "--", "make"], io, s.rt)).toBe(0);
    expect(io.stderr()).toContain("! Not posted: This key reaches several channels");
    expect(api.calls.map((c) => c.path)).toEqual(["/v1/key"]);
  });

  it("shows an API refusal at the start with its code, e.g. a plan without runs", async () => {
    const api = runsApi({
      start: () => problem(403, "plan_required", "Runs are not on your plan."),
    });
    const s = setup(api.handler);
    const io = recordingIo();
    expect(await run(["run", "--", "make"], io, s.rt)).toBe(0);
    expect(io.stderr()).toContain("! Not posted: Runs are not on your plan. (403 plan_required)");
    expect(ends(api.calls)).toEqual([]);
  });

  it("warns when the end cannot be posted after the retries; --strict exits 1 then", async () => {
    for (const [args, expected] of [
      [[], 0],
      [["--strict"], 1],
    ] as const) {
      const api = runsApi({ end: () => problem(503, "server_error", "Something broke.") });
      const s = setup(api.handler);
      const io = recordingIo();
      expect(await run(["run", ...args, "--", "make"], io, s.rt)).toBe(expected);
      expect(ends(api.calls)).toHaveLength(3);
      expect(new Set(ends(api.calls).map((c) => c.idempotencyKey)).size).toBe(1);
      expect(io.stderr()).toContain(
        "! The end was not posted: Something broke. (503 server_error)",
      );
      expect(io.stderr()).toContain(`exit 0 · 3m 12s\n  Not posted · Post ${POST_ID}\n`);
    }
  });

  it("says so when the run was already ended in Beepy (its post resolved while the command ran)", async () => {
    const api = runsApi({ end: () => json(200, runOf({ status: "cancelled" })) });
    const s = setup(api.handler);
    const io = recordingIo();
    expect(await run(["run", "--", "make"], io, s.rt)).toBe(0);
    expect(io.stderr()).toContain(
      '✓ Finished "make"  exit 0 · 3m 12s\n  Already cancelled in Beepy',
    );
  });

  it("ends the run cancelled when the command is stopped by a signal, and ends beepy with the same signal", async () => {
    const api = runsApi();
    const s = setup(api.handler, { exit: { code: null, signal: "SIGINT" } });
    const io = recordingIo();
    expect(await run(["run", "--", "terraform", "apply"], io, s.rt)).toBe(130);
    expect(ends(api.calls)[0]?.body).toEqual({
      result: "cancelled",
      text: "Stopped by SIGINT after 3m 12s.",
    });
    expect(io.stderr()).toContain('! Stopped "terraform apply"  SIGINT · 3m 12s');
    expect(s.raised).toEqual(["SIGINT"]);
  });

  // Windows has no SIGPIPE: a command whose reader went away gets a write error there and ends with its own exit code.
  it.skipIf(process.platform === "win32")(
    "ends the run cancelled, not failed, when the command's reader went away (SIGPIPE)",
    async () => {
      const api = runsApi();
      const s = setup(api.handler, { exit: { code: null, signal: "SIGPIPE" } });
      expect(await run(["run", "--", "yes"], recordingIo(), s.rt)).toBe(141);
      expect(ends(api.calls)[0]?.body).toMatchObject({ result: "cancelled" });
      expect(s.raised).toEqual(["SIGPIPE"]);
    },
  );

  it("ends the run failed when the command crashes on a signal (SIGKILL, SIGSEGV)", async () => {
    const api = runsApi();
    const s = setup(api.handler, { exit: { code: null, signal: "SIGKILL" } });
    const io = recordingIo();
    expect(await run(["run", "--", "make"], io, s.rt)).toBe(137);
    expect(ends(api.calls)[0]?.body).toMatchObject({ result: "failed" });
    expect(io.stderr()).toContain('✗ Failed "make"  SIGKILL · 3m 12s');
  });

  it("exits 127 / 126 like a shell when the command cannot start, and the run ends failed", async () => {
    for (const [code, exit, why] of [
      ["ENOENT", 127, "command not found"],
      ["EACCES", 126, "not allowed to run it"],
      [LINE_BREAK_REFUSED, 126, "an argument holds a line break"],
    ] as const) {
      const api = runsApi();
      const s = setup(api.handler, { exit: spawnError(code) });
      const io = recordingIo();
      expect(await run(["run", "--", "./deploy.sh"], io, s.rt)).toBe(exit);
      expect(io.stderr()).toContain(
        `✗ Could not start "./deploy.sh": ${why}  exit ${String(exit)}\n  Posted to Hugsy › #Deploys`,
      );
      expect(ends(api.calls)[0]?.body).toEqual({
        result: "failed",
        text: `Could not start: ${why}.`,
      });
    }
  });

  it("passes SIGTERM and SIGHUP on; SIGINT only when no terminal is attached (there Ctrl-C reaches the command itself)", async () => {
    for (const [hasTerminal, expected] of [
      [true, ["SIGTERM", "SIGHUP"]],
      [false, ["SIGINT", "SIGTERM", "SIGHUP"]],
    ] as const) {
      const s = setup(runsApi().handler, {
        over: { hasTerminal },
        beforeExit: ({ signal }) => {
          signal("SIGINT");
          signal("SIGTERM");
          signal("SIGHUP");
        },
      });
      expect(await run(["run", "--", "make"], recordingIo(), s.rt)).toBe(0);
      expect(s.signals()).toEqual(["SIGINT", "SIGTERM", "SIGHUP"]);
      expect(s.killed).toEqual(expected);
    }
  });

  it("keeps a long run alive with empty updates and stops them when the run is no longer running", async () => {
    const api = runsApi({
      heartbeat: (n) =>
        n < 3 ? json(202, { run_id: RUN_ID, seq: n }) : problem(409, "run_not_running", "Ended."),
    });
    const s = setup(api.handler, {
      heartbeats: 5,
      beforeExit: () => until(() => api.calls.filter((c) => c.method === "PATCH").length >= 3),
    });
    expect(await run(["run", "--", "make"], recordingIo(), s.rt)).toBe(0);
    const patches = api.calls.filter((c) => c.method === "PATCH");
    expect(patches).toHaveLength(3);
    expect(patches[0]?.body).toEqual({});
  });

  it("does not hold the command for a slow start: it starts after the head start and the line comes later", async () => {
    // The start call is held until the command has run; the command waits for the call to arrive (no turn counting).
    let arrived: (answer: (r: Response) => void) => void = () => undefined;
    const startArrived = new Promise<(r: Response) => void>((resolve) => {
      arrived = resolve;
    });
    const api = runsApi({
      start: () =>
        new Promise<Response>((resolve) => {
          arrived(resolve);
        }),
    });
    const order: string[] = [];
    const s = setup(api.handler, {
      over: {
        sleep: (ms) => (ms === HEAD_START_MS ? Promise.resolve() : new Promise(() => undefined)),
      },
      beforeExit: async () => {
        const answer = await startArrived;
        order.push("command");
        answer(json(201, runOf()));
      },
    });
    const io = recordingIo();
    const code = run(
      ["run", "--", "make"],
      {
        ...io,
        err: (text) => {
          order.push(text.slice(0, 14));
          io.err(text);
        },
      },
      s.rt,
    );
    expect(await code).toBe(0);
    expect(order[0]).toBe("command");
    expect(order[1]).toBe('› Started "mak');
    expect(ends(api.calls)).toHaveLength(1);
  });

  it("with --tail, pipes the output through and puts its last lines in the end post: no escape codes, key masked", async () => {
    const api = runsApi();
    const output = [
      "\x1b[32mstep 1\x1b[0m\n",
      "progress 10%\rprogress 100%\n",
      `token ${LIVE_KEY} used\n`,
      "Error: upload failed",
    ];
    const s = setup(api.handler, { exit: { code: 1, signal: null }, output });
    expect(await run(["run", "--tail", "3", "--", "make"], recordingIo(), s.rt)).toBe(1);
    expect(s.spawned[0]?.piped).toBe(true);
    expect(ends(api.calls)[0]?.body).toEqual({
      result: "failed",
      text: "Exit code 1 after 3m 12s.",
      body: "progress 100%\ntoken bpy_live_…x7Qd used\nError: upload failed",
      body_type: "log",
    });
  });

  it("marks a test key's run TEST", async () => {
    const api = runsApi({ start: () => json(201, runOf({ dry_run: true })) });
    const s = setup(api.handler);
    const io = recordingIo();
    expect(await run(["run", "--", "make"], io, s.rt)).toBe(0);
    expect(io.stderr()).toContain("  TEST · test key: no push, nothing is delivered.");
  });

  it("--json: one event per line on stderr, nothing on stdout", async () => {
    const api = runsApi();
    const s = setup(api.handler, { exit: { code: 1, signal: null } });
    const io = recordingIo(true);
    expect(await run(["run", "--json", "--", "npm", "run", "deploy"], io, s.rt)).toBe(1);
    expect(io.stdout()).toBe("");
    const events = io
      .stderr()
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(events[0]?.run_key).toMatch(/^cli-/);
    expect(events).toEqual([
      {
        event: "started",
        title: "npm run deploy",
        run_key: events[0]?.run_key,
        posted: true,
        run_id: RUN_ID,
        post_id: POST_ID,
        channel_id: DEPLOYS,
        dry_run: false,
      },
      {
        event: "failed",
        title: "npm run deploy",
        result: "failed",
        exit_code: 1,
        signal: null,
        duration_s: 192,
        posted: true,
        run_id: RUN_ID,
        post_id: POST_ID,
      },
    ]);
  });

  it("--json: a failed start and end carry the problem; posted is false", async () => {
    const api = runsApi({
      start: () => problem(403, "plan_required", "Runs are not on your plan."),
    });
    const s = setup(api.handler);
    const io = recordingIo();
    expect(await run(["run", "--json", "--", "true"], io, s.rt)).toBe(0);
    const [started, finished] = io
      .stderr()
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(started).toMatchObject({
      event: "started",
      posted: false,
      problem: { code: "plan_required" },
    });
    expect(finished).toMatchObject({
      event: "finished",
      posted: false,
      run_id: null,
      exit_code: 0,
    });

    const api2 = runsApi({ end: () => json(200, runOf({ status: "cancelled" })) });
    const io2 = recordingIo();
    expect(await run(["run", "--json", "--", "true"], io2, setup(api2.handler).rt)).toBe(0);
    expect(io2.stderr()).toContain('"posted":false,"run_id"');
    expect(io2.stderr()).toContain('"status":"cancelled"');

    const api3 = runsApi({ end: () => problem(400, "validation_failed", "Bad end.") });
    const io3 = recordingIo();
    expect(await run(["run", "--json", "--", "true"], io3, setup(api3.handler).rt)).toBe(0);
    expect(io3.stderr()).toContain('"problem":{');
  });

  it("NO_COLOR and a non-UTF-8 locale give plain ASCII lines", async () => {
    const s = setup(runsApi().handler, { env: { NO_COLOR: "1", LANG: "C" } });
    const io = recordingIo(true);
    expect(await run(["run", "--", "make"], io, s.rt)).toBe(0);
    expect(io.stderr()).toBe(
      '> Started "make" - posted to Hugsy > #Deploys\n+ Finished "make"  exit 0 - 3m 12s\n' +
        `  Posted to Hugsy > #Deploys - Post ${POST_ID}\n`,
    );
  });
});
