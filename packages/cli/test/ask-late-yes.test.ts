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
  recordingIo,
  type Handler,
} from "./helpers.js";

const CHANNEL = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
const ASK_ID = "0193f0a9-1111-7aaa-8bbb-00000000000b";
const START = Date.parse("2026-12-09T14:42:00Z");

/**
 * Runs the CLI against an API that keeps an ask open for its `expires_in`, as Beepy does: nobody answers, and from
 * `expires_at` on it reads as expired. Only a sleep moves the clock. `onWait` runs at each wait call.
 */
async function ask(
  args: readonly string[],
  onWait: (interrupt: () => void) => void = () => undefined,
) {
  let now = START;
  let expiresAt = 0;
  let interrupt: () => void = () => undefined;
  const sent: Record<string, unknown>[] = [];
  const state = () => ({
    id: ASK_ID,
    channel_id: CHANNEL,
    title: "Deploy?",
    status: now >= expiresAt ? "expired" : "pending",
    answer: null,
    created_at: new Date(START).toISOString(),
    expires_at: new Date(expiresAt).toISOString(),
  });
  const api: Handler = async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/v1/key")
      return json(200, keyInfo({ channels: [{ id: CHANNEL, name: "Deploys" }] }));
    if (request.method === "POST") {
      const body = (await request.clone().json()) as Record<string, unknown>;
      sent.push(body);
      expiresAt = now + Number(body.expires_in) * 1000;
      return asSent(request, json(201, state()));
    }
    if (path.endsWith("/wait")) onWait(interrupt);
    return json(200, { ...state(), retry_after_s: 10 });
  };
  const { rt } = fakeRuntime({
    api,
    now: () => now,
    sleep: (ms) => {
      now += ms;
      return Promise.resolve();
    },
    onInterrupt: (handler) => {
      interrupt = handler;
      return () => undefined;
    },
    env: { BEEPY_API_KEY: LIVE_KEY, TZ: "UTC" },
  });
  const io = recordingIo();
  const code = await run(["ask", "Deploy?", ...args], io, rt);
  return { code, expiresIn: sent[0]?.expires_in, stdout: io.stdout(), stderr: io.stderr() };
}

const LATER = "but a later answer starts nothing.";

describe("beepy ask: the ask ends when the command stops waiting", () => {
  it("--confirm: nobody can approve after the 10 minutes it waits", async () => {
    const { code, expiresIn, stdout } = await ask(["--confirm"]);
    expect(expiresIn).toBe(600);
    expect(code).toBe(2);
    expect(stdout).toBe("! No answer: the ask expired at 14:52.\n");
  });

  it.each([
    [["--confirm", "--wait=30m"], 1800],
    [["--allow-text", "--wait"], 600],
    [["--allow-text", "--wait=1h"], 3600],
    // Never longer than without this rule: a long wait does not leave a question open for days.
    [["--confirm", "--wait=2d"], 3600],
  ])("%j sends expires_in %i and exits 2", async (args, seconds) => {
    const { code, expiresIn } = await ask(args);
    expect(expiresIn).toBe(seconds);
    expect(code).toBe(2);
  });

  it("nothing waits: the ask stays open for an hour", async () => {
    expect(await ask(["--confirm", "--no-wait"])).toMatchObject({ code: 4, expiresIn: 3600 });
    expect(await ask(["--allow-text"])).toMatchObject({ code: 0, expiresIn: 3600 });
  });

  it("keeps the shortest time the API takes, and says that a later answer starts nothing", async () => {
    const { code, expiresIn, stdout } = await ask(["--confirm", "--wait=20s"]);
    expect(expiresIn).toBe(60);
    expect(code).toBe(4);
    expect(stdout).toBe(`! No answer in 20s. The ask stays open in Beepy until 14:43, ${LATER}\n`);
  });
});

describe("beepy ask --expires-in", () => {
  it("wins; longer than the wait, one line says that a later answer starts nothing", async () => {
    const { code, expiresIn, stdout } = await ask(["--confirm", "--wait=2m", "--expires-in=1h"]);
    expect(expiresIn).toBe(3600);
    expect(code).toBe(4);
    expect(stdout).toBe(`! No answer in 2m. The ask stays open in Beepy until 15:42, ${LATER}\n`);
  });

  it("wins when it is shorter than the wait too", async () => {
    const { code, expiresIn } = await ask(["--confirm", "--expires-in=2m"]);
    expect(expiresIn).toBe(120);
    expect(code).toBe(2);
  });

  it("with --json the ask reads pending, and the line goes to stderr", async () => {
    const args = ["--confirm", "--wait=2m", "--expires-in=1h", "--json"];
    const { code, stdout, stderr } = await ask(args);
    expect(code).toBe(4);
    expect(JSON.parse(stdout)).toMatchObject({ id: ASK_ID, status: "pending" });
    expect(stderr).toContain(`until 15:42, ${LATER}\n`);
    expect(JSON.parse((await ask(["--confirm", "--json"])).stdout)).toMatchObject({
      status: "expired",
    });
  });
});

describe("beepy ask, stopped with Ctrl-C", () => {
  it("exits 130 with the same line", async () => {
    const { code, stdout } = await ask(["--confirm"], (interrupt) => {
      interrupt();
    });
    expect(code).toBe(130);
    expect(stdout).toBe(`! Stopped waiting. The ask stays open in Beepy until 14:52, ${LATER}\n`);
  });
});
