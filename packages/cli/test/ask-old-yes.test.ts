// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { run } from "../src/program.js";
import {
  asSent,
  fakeRuntime,
  json,
  keyInfo,
  LIVE_KEY,
  problem,
  recordingIo,
  type Handler,
} from "./helpers.js";

const CHANNEL = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
const ASK_ID = "0193f0a9-1111-7aaa-8bbb-00000000000c";
/** The server's time when the run starts. */
const START = Date.parse("2026-12-09T14:42:00Z");
const DANA = { first_name: "Dana", last_name: "Whitfield" };

const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();

function answered(answeredAt: string, option = "approve", over: object = {}) {
  return {
    id: ASK_ID,
    channel_id: CHANNEL,
    title: "Deploy?",
    status: "answered",
    created_at: "2026-12-09T14:30:00Z",
    expires_at: "2026-12-09T14:40:00Z",
    answer: {
      answers: { confirm: { options: [option] } },
      answered_by: DANA,
      answered_at: answeredAt,
      answered_as: "recipient",
      source: "app",
      ...over,
    },
  };
}
const OLD = "2026-12-09T14:33:00Z";

/** What a try can do: let time pass, or set this computer's clock ahead (or back, below 0). */
interface Clocks {
  readonly sleep: (seconds: number) => void;
  readonly jump: (seconds: number) => void;
}
type Try = (o: Clocks) => object | Response;

/**
 * Runs `beepy ask` with a key of its own. Each `POST /v1/asks` takes the next of `tries`: an ask is the replay Beepy
 * sends (200, `Idempotent-Replayed`, `Date`), a Response goes out as it is, and a throw is a lost answer. This
 * computer's clock is `skewS` off the real time, and the `Date` of the answers is `dateSkewS` off it.
 */
async function ask(
  tries: readonly Try[],
  o: { args?: readonly string[]; skewS?: number; dateSkewS?: number; date?: boolean } = {},
) {
  let serverNow = START;
  let skewS = o.skewS ?? 0;
  const keys: (string | null)[] = [];
  const paths: string[] = [];
  const sleep = (seconds: number) => {
    serverNow += seconds * 1000;
  };
  const jump = (seconds: number) => {
    skewS += seconds;
  };
  const api: Handler = (request) => {
    const path = new URL(request.url).pathname;
    paths.push(`${request.method} ${path}`);
    if (path === "/v1/key")
      return json(200, keyInfo({ channels: [{ id: CHANNEL, name: "Deploys" }] }));
    if (request.method !== "POST") return json(200, answered(at(60)));
    keys.push(request.headers.get("Idempotency-Key"));
    const result = tries[keys.length - 1]?.({ sleep, jump });
    if (result === undefined) return problem(404, "not_found", "Not found.");
    if (result instanceof Response) return result;
    const dated = new Date(serverNow + (o.dateSkewS ?? 0) * 1000).toUTCString();
    const date = o.date === false ? {} : { Date: dated };
    return asSent(request, json(200, result, { "Idempotent-Replayed": "true", ...date }));
  };
  const { rt } = fakeRuntime({
    api,
    now: () => serverNow + skewS * 1000,
    sleep: (ms) => {
      sleep(ms / 1000);
      return Promise.resolve();
    },
    env: { BEEPY_API_KEY: LIVE_KEY, TZ: "UTC" },
  });
  const io = recordingIo();
  const args = o.args ?? ["--confirm", "--idempotency-key", "deploy-8841"];
  const code = await run(["ask", "Deploy?", ...args], io, rt);
  return { code, stdout: io.stdout(), stderr: io.stderr(), keys, paths };
}

const lost: Try = ({ sleep }) => {
  sleep(15);
  throw new TypeError("fetch failed");
};
const unavailable: Try = () => problem(503, "unavailable", "Unavailable.");
const inProgress: Try = () => problem(409, "idempotency_in_progress", "In progress.");

/** The sentence of an answer that does not count, true whenever that answer was given. */
const SAID =
  "✗ This ask was already answered: Approved by Dana Whitfield at 14:33.\n" +
  "  That answer does not count now. To ask again, use a new --idempotency-key.\n";

describe("beepy ask --confirm with the idempotency key of an ask answered before this run", () => {
  it("does not take the old Approve: exits 1, says when, by whom and what to do", async () => {
    const { code, stdout, stderr, paths } = await ask([() => answered(OLD)]);
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toBe(
      "? Deploy?\n" + "  Already sent to Hugsy › #Deploys with this idempotency key\n" + SAID,
    );
    expect(paths).toEqual(["GET /v1/key", "POST /v1/asks"]);
  });

  it("--json gives an error with the ask in it, and no answer where a script would look for one", async () => {
    const args = ["--confirm", "--idempotency-key", "k", "--json"];
    const { code, stdout } = await ask([() => answered(OLD)], { args });
    expect(code).toBe(1);
    const error = JSON.parse(stdout) as Record<string, unknown>;
    expect(error).toEqual({
      code: "ask_already_answered",
      title: "This ask was already answered: Approved by Dana Whitfield at 14:33.",
      detail: "That answer does not count now. To ask again, use a new --idempotency-key.",
      ask_id: ASK_ID,
      ask: expect.objectContaining({ ...answered(OLD) }) as unknown,
    });
  });

  it.each([
    ["Deny", answered(OLD, "deny"), "Denied by Dana Whitfield at 14:33."],
    [
      "a stand-in's Approve",
      answered(OLD, "approve", { answered_as: "stand_in" }),
      "Approved by Dana Whitfield (stand-in) at 14:33.",
    ],
    [
      "a test answer",
      answered(OLD, "approve", { source: "test", answered_by: null }),
      "Approved by Beepy (TEST) at 14:33.",
    ],
    [
      "yesterday's, by nobody named",
      answered("2026-12-08T09:05:00Z", "approve", { answered_by: null }),
      "Approved at 8 Dec, 09:05.",
    ],
  ])("%s", async (_what, old, line) => {
    const { code, stderr } = await ask([() => old]);
    expect(code).toBe(1);
    expect(stderr).toContain(`already answered: ${line}\n`);
  });

  it("an answer that cannot be read is no yes either", async () => {
    for (const answer of [null, {}, { answers: { confirm: { options: ["approve"] } } }])
      expect((await ask([() => ({ ...answered(OLD), answer })])).code).toBe(1);
  });

  it("does not need the replay header, which something in between may drop", async () => {
    expect((await ask([() => json(200, answered(OLD))])).code).toBe(1);
  });

  it("--no-wait says the same, not that nobody has approved yet", async () => {
    const args = ["--confirm", "--idempotency-key", "k", "--no-wait"];
    const { code, stderr } = await ask([() => answered(OLD)], { args });
    expect(code).toBe(1);
    expect(stderr).toContain("already answered");
    expect(stderr).not.toContain("nobody has approved yet");
  });
});

describe("beepy ask --confirm with a key, when this run gets the answer", () => {
  it("an ask that is still open is waited for, and its Approve counts", async () => {
    const open = { ...answered(OLD), status: "pending", answer: null };
    const { code, stdout } = await ask([() => open]);
    expect(code).toBe(0);
    expect(stdout).toContain("✓ Approved by Dana Whitfield");
  });

  it("a second try that finds the run's own ask still open waits for it, and its Approve counts", async () => {
    const open = { ...answered(OLD), status: "pending", answer: null };
    for (const first of [lost, unavailable, inProgress])
      for (const clocks of [{}, { skewS: 7200 }, { dateSkewS: -7200 }, { date: false }]) {
        const { code, keys, paths } = await ask([first, () => open], clocks);
        expect(code).toBe(0);
        expect(keys).toEqual(["deploy-8841", "deploy-8841"]);
        expect(paths.at(-1)).toMatch(/^GET \/v1\/asks\//);
      }
  });
});

describe("beepy ask --confirm with a key, when a later try finds the ask answered", () => {
  /** Every way a first try fails and is sent again. */
  const failing = [
    ["cut", lost],
    ["503", unavailable],
    ["409", inProgress],
  ] as const;
  /** Seconds this computer's clock jumps between the tries, and seconds it or the server's `Date` is off all along. */
  const jumps = [0, 300, -300, 86_400, -86_400];
  const skews = [0, 600, -600, 7200, -7200];
  const olds = [OLD, at(-300), at(-30), at(-1), at(0)];

  it.each(failing)(
    "after a %s it never takes an old Approve, whatever a clock says",
    async (_what, first) => {
      const taken: string[] = [];
      const runs = olds.flatMap((old) => [
        ...jumps.map((jumpS) => ({ old, jumpS, skewS: 0, dateSkewS: 0 })),
        ...skews.map((skewS) => ({ old, jumpS: 0, skewS, dateSkewS: 0 })),
        ...skews.map((dateSkewS) => ({ old, jumpS: 0, skewS: 0, dateSkewS })),
      ]);
      for (const { old, jumpS, ...clocks } of runs) {
        const failed: Try = (o) => {
          o.jump(jumpS);
          return first(o);
        };
        const { code } = await ask([failed, () => answered(old)], clocks);
        if (code !== 1) taken.push(JSON.stringify({ exit: code, old, jumpS, ...clocks }));
      }
      expect(taken).toEqual([]);
    },
  );

  it("nor on the third try", async () => {
    const { code, keys } = await ask([lost, unavailable, () => answered(at(-300))], {
      dateSkewS: -600,
    });
    expect(code).toBe(1);
    expect(keys).toHaveLength(3);
  });

  it("an Approve given between two tries does not count either, and what it says is true", async () => {
    const { code, stdout, stderr, paths } = await ask([lost, () => answered(at(5))]);
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain(SAID.replace("14:33", "14:42"));
    expect(stderr).not.toMatch(/before this run|Nobody was asked/);
    expect(paths).toEqual(["GET /v1/key", "POST /v1/asks", "POST /v1/asks"]);
  });
});

describe("beepy ask, where an old answer is not a yes for a command", () => {
  it("without --idempotency-key every run has its own key: an Approve that a second try finds is its own", async () => {
    expect((await ask([lost, () => answered(at(5))], { args: ["--confirm"] })).code).toBe(0);
  });

  it("--option still brings back the answer of its key", async () => {
    const old = answered(OLD, "approve", { answers: { answer: { options: ["prod"] } } });
    const args = ["--option", "stg=S", "--option", "prod=P", "--wait", "--idempotency-key", "k"];
    const { code, stdout } = await ask([() => old], { args });
    expect(code).toBe(0);
    expect(stdout).toBe("prod\n");
  });
});
