// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import type { Ask } from "@beepyio/sdk";
import { answeredBefore } from "../src/core/ask-wait.js";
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

type Try = (o: { sleep: (seconds: number) => void }) => object | Response;

/**
 * Runs `beepy ask` with a key of its own. Each `POST /v1/asks` takes the next of `tries`: an ask is the replay Beepy
 * sends (200, `Idempotent-Replayed`, `Date`), a Response goes out as it is, and a throw is a lost answer. This
 * computer's clock is `skewS` off the server's.
 */
async function ask(
  tries: readonly Try[],
  o: { args?: readonly string[]; skewS?: number; date?: boolean; waited?: object } = {},
) {
  let serverNow = START;
  const keys: (string | null)[] = [];
  const paths: string[] = [];
  const sleep = (seconds: number) => {
    serverNow += seconds * 1000;
  };
  const api: Handler = (request) => {
    const path = new URL(request.url).pathname;
    paths.push(`${request.method} ${path}`);
    if (path === "/v1/key")
      return json(200, keyInfo({ channels: [{ id: CHANNEL, name: "Deploys" }] }));
    if (request.method !== "POST") return json(200, o.waited ?? answered(at(60)));
    keys.push(request.headers.get("Idempotency-Key"));
    const result = tries[keys.length - 1]?.({ sleep });
    if (result === undefined) return problem(404, "not_found", "Not found.");
    if (result instanceof Response) return result;
    const date = o.date === false ? {} : { Date: new Date(serverNow).toUTCString() };
    return asSent(request, json(200, result, { "Idempotent-Replayed": "true", ...date }));
  };
  const { rt } = fakeRuntime({
    api,
    now: () => serverNow + (o.skewS ?? 0) * 1000,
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

describe("beepy ask --confirm with the idempotency key of an ask answered before this run", () => {
  it("does not take the old Approve: exits 1, says when, by whom and what to do", async () => {
    const { code, stdout, stderr, paths } = await ask([() => answered(OLD)]);
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toBe(
      "? Deploy?\n" +
        "  Already sent to Hugsy › #Deploys with this idempotency key\n" +
        "✗ This ask was answered before this run: Approved by Dana Whitfield at 14:33.\n" +
        "  Nobody was asked now. To ask again, use a new --idempotency-key.\n",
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
      title: "This ask was answered before this run: Approved by Dana Whitfield at 14:33.",
      detail: "Nobody was asked now. To ask again, use a new --idempotency-key.",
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
    expect(stderr).toContain(`answered before this run: ${line}\n`);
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
    expect(stderr).toContain("answered before this run");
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

  it("its own second try after a lost answer: the Approve given in between counts", async () => {
    for (const skewS of [0, -7200, 7200]) {
      const { code, keys } = await ask([lost, () => answered(at(5))], { skewS });
      expect(code).toBe(0);
      expect(keys).toEqual(["deploy-8841", "deploy-8841"]);
    }
  });

  it("its own second try that finds an old Approve does not take it, whatever this clock says", async () => {
    for (const skewS of [0, -7200, 7200])
      for (const old of [OLD, at(-1), at(0)])
        expect((await ask([lost, () => answered(old)], { skewS })).code).toBe(1);
  });

  it("a clock that jumps between two tries does not make an old answer a new one", () => {
    const old = answered(OLD) as unknown as Ask;
    for (const lastAt of [START + 86_400_000, START - 86_400_000])
      expect(answeredBefore(old, { count: 2, firstAt: START, lastAt }, START + 16_000)).toBe(true);
  });

  it("without the server's time a second try cannot tell, so it is no yes", async () => {
    expect((await ask([lost, () => answered(at(5))], { date: false })).code).toBe(1);
  });
});

describe("beepy ask, where an old answer is not a yes for a command", () => {
  it("without --idempotency-key every run has its own key: a second try counts as before", async () => {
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
