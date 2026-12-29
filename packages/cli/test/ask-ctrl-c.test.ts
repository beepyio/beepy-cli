// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Ask } from "@beepyio/sdk";
import type { Api } from "../src/core/api.js";
import { takeBack, waitForAnswer } from "../src/core/ask-wait.js";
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
const START = Date.parse("2026-12-09T14:42:00Z");

type Fields = Record<string, unknown>;

const approvedAt = (time: string): Fields => ({
  status: "answered",
  answer: {
    answers: { confirm: { options: ["approve"] } },
    answered_by: { first_name: "Dana", last_name: "Whitfield" },
    answered_at: `2026-12-09T${time}:00Z`,
    answered_as: "recipient",
    source: "app",
  },
});

/** The API's `409` to the cancel of an ask that has ended, with the ask in it. */
const ended = (code: string, ask: Fields) => json(409, { code, title: "t", status: 409, ask });

interface Setup {
  /** What the API answers to the cancel; it cancels the ask when left out. */
  readonly cancel?: (ask: Fields, tries: number) => Response | Promise<Response>;
  /** An Approve comes, and Ctrl-C is handed over only once the CLI has stopped listening for it. */
  readonly late?: boolean;
}

/** Runs `beepy ask` and presses Ctrl-C at its first wait call. */
async function stopped(args: readonly string[], o: Setup = {}) {
  let interrupt: () => void = () => undefined;
  let ask: Fields = {};
  const calls: string[] = [];
  let cancels = 0;
  const api: Handler = async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/v1/key")
      return json(200, keyInfo({ channels: [{ id: CHANNEL, name: "Deploys" }] }));
    calls.push(`${request.method} ${pathname}`);
    if (request.method === "POST") {
      const body = (await request.clone().json()) as Fields;
      ask = {
        id: ASK_ID,
        channel_id: CHANNEL,
        status: "pending",
        answer: null,
        created_at: new Date(START).toISOString(),
        expires_at: new Date(START + Number(body.expires_in) * 1000).toISOString(),
      };
      const answer = await asSent(request, json(201, ask));
      ask = (await answer.clone().json()) as Fields;
      return answer;
    }
    if (request.method === "DELETE") {
      cancels += 1;
      const done = { ...ask, status: "cancelled", cancelled_by: "sender" };
      return o.cancel === undefined ? json(200, done) : o.cancel(ask, cancels);
    }
    if (o.late === true) return json(200, { ...ask, ...approvedAt("14:43") });
    interrupt();
    return json(200, { ...ask, retry_after_s: 10 });
  };
  const { rt } = fakeRuntime({
    api,
    now: () => START,
    onInterrupt: (handler) => {
      interrupt = handler;
      return () => {
        if (o.late === true) handler();
        return Promise.resolve();
      };
    },
    env: { BEEPY_API_KEY: LIVE_KEY, TZ: "UTC" },
  });
  const io = recordingIo();
  const code = await run(["ask", "Deploy?", ...args], io, rt);
  return { code, calls, stdout: io.stdout(), stderr: io.stderr() };
}

const CANCEL = `DELETE /v1/asks/${ASK_ID}`;
const CANCELED = "! Stopped waiting. The ask is canceled in Beepy.\n";
const MAYBE_OPEN =
  "! Stopped waiting, but beepy could not cancel the ask: it may still be open in Beepy until 14:52. A later answer starts nothing.\n";

afterEach(() => {
  vi.useRealTimers();
});

describe("beepy ask, stopped with Ctrl-C", () => {
  it("cancels the ask, says so in one line and exits 130", async () => {
    const { code, calls, stdout } = await stopped(["--confirm"]);
    expect(code).toBe(130);
    expect(calls.filter((call) => call === CANCEL)).toHaveLength(1);
    expect(stdout).toBe(CANCELED);
  });

  it("does so for every kind of ask, and prints no answer on stdout", async () => {
    for (const kind of [["--allow-text"], ["--option", "a=A", "--option", "b=B"]]) {
      const { code, calls, stdout, stderr } = await stopped([...kind, "--wait"]);
      expect(code).toBe(130);
      expect(calls.at(-1)).toBe(CANCEL);
      expect(stdout).toBe("");
      expect(stderr).toContain(CANCELED);
    }
  });

  it("--json prints the canceled ask, and the line on stderr", async () => {
    const { code, stdout, stderr } = await stopped(["--confirm", "--json"]);
    expect(code).toBe(130);
    expect(JSON.parse(stdout)).toMatchObject({ id: ASK_ID, status: "cancelled" });
    expect(stderr).toContain(CANCELED);
  });

  it("--quiet cancels it too", async () => {
    const { code, calls, stdout, stderr } = await stopped(["--confirm", "--quiet"]);
    expect(code).toBe(130);
    expect(calls.at(-1)).toBe(CANCEL);
    expect(stdout + stderr).toBe("");
  });

  it("cancels an ask that would outlive a short wait only because Beepy keeps it a minute", async () => {
    expect((await stopped(["--confirm", "--wait=20s"])).stdout).toBe(CANCELED);
    expect((await stopped(["--confirm", "--expires-in=2m"])).stdout).toBe(CANCELED);
  });
});

describe("beepy ask, stopped with Ctrl-C, when the ask cannot be canceled", () => {
  it("answered first: says by whom, and an Approve still does not exit 0", async () => {
    const { code, stdout } = await stopped(["--confirm"], {
      cancel: (ask) => ended("ask_already_answered", { ...ask, ...approvedAt("14:43") }),
    });
    expect(code).toBe(130);
    expect(stdout).toBe(
      "! Stopped waiting. The ask already had an answer, which starts nothing: Approved by Dana Whitfield at 14:43.\n",
    );
  });

  it("an --option or --allow-text answer is named without its content, and not printed", async () => {
    const { code, stdout, stderr } = await stopped(["--allow-text", "--wait"], {
      cancel: (ask) =>
        ended("ask_already_answered", {
          ...ask,
          status: "answered",
          answer: {
            ...(approvedAt("14:43").answer as Fields),
            answers: { answer: { text: "ship" } },
          },
        }),
    });
    expect(code).toBe(130);
    expect(stdout).toBe("");
    expect(stderr).toContain("which starts nothing: Answered by Dana Whitfield at 14:43.\n");
  });

  it("expired first: says so", async () => {
    const { code, stdout } = await stopped(["--confirm"], {
      cancel: (ask) => ended("ask_expired", { ...ask, status: "expired" }),
    });
    expect(code).toBe(130);
    expect(stdout).toBe("! Stopped waiting. No answer: the ask expired at 14:52.\n");
  });

  it.each<[string, NonNullable<Setup["cancel"]>]>([
    ["refused", () => problem(403, "insufficient_scope", "The key lacks a scope.")],
    ["a gateway's page", () => new Response("<html>", { status: 200 })],
    ["another ask", (ask) => json(200, { ...ask, id: CHANNEL, status: "cancelled" })],
    ["a 409 without the ask", () => problem(409, "ask_expired", "The ask expired.")],
    [
      "a 409 about another ask",
      (ask) => ended("ask_already_answered", { ...ask, ...approvedAt("14:43"), id: CHANNEL }),
    ],
    ["no network", () => Promise.reject(new TypeError("fetch failed"))],
  ])("%s: says that the ask may still be open, exit 130", async (_name, cancel) => {
    const { code, stdout } = await stopped(["--confirm"], { cancel });
    expect(code).toBe(130);
    expect(stdout).toBe(MAYBE_OPEN);
  });

  it("a cancel that fails once is tried again", async () => {
    const { calls, stdout } = await stopped(["--confirm"], {
      cancel: (ask, tries) =>
        tries === 1
          ? problem(503, "unavailable", "Busy.")
          : json(200, { ...ask, status: "cancelled" }),
    });
    expect(calls.filter((call) => call === CANCEL)).toHaveLength(2);
    expect(stdout).toBe(CANCELED);
  });

  it("gives a cancel without an answer 3 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let done = false;
    let asked: () => void = () => undefined;
    const canceling = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const running = stopped(["--confirm"], {
      cancel: () => {
        asked();
        return new Promise<Response>(() => undefined);
      },
    }).then((result) => {
      done = true;
      return result;
    });
    await canceling;
    await vi.advanceTimersByTimeAsync(2_900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await running).toMatchObject({ code: 130, stdout: MAYBE_OPEN });
  });
});

describe("beepy ask --expires-in longer than the wait, stopped with Ctrl-C", () => {
  it("leaves the ask open, as asked, and says so", async () => {
    const args = ["--confirm", "--wait=2m", "--expires-in=1h"];
    const { code, calls, stdout } = await stopped(args);
    expect(code).toBe(130);
    expect(calls).not.toContain(CANCEL);
    expect(stdout).toBe(
      "! Stopped waiting. The ask stays open in Beepy until 15:42 (--expires-in), but a later answer starts nothing.\n",
    );
    const asJson = await stopped([...args, "--json"]);
    expect(JSON.parse(asJson.stdout)).toMatchObject({ status: "pending" });
    expect(asJson.stderr).toContain("stays open in Beepy until 15:42 (--expires-in)");
  });
});

describe("an answer that comes in the same moment as Ctrl-C", () => {
  const answered = { id: ASK_ID, ...approvedAt("14:43") } as unknown as Ask;

  it("does not end the wait as answered", async () => {
    const stop = new AbortController();
    const waiting = () => {
      stop.abort();
      return Promise.resolve({ ask: answered, end: "answered" });
    };
    const api = { beepy: { asks: { waitForAnswer: waiting } } } as unknown as Api;
    const result = await waitForAnswer(api, answered, { waitMs: 1_000, stop: stop.signal });
    expect(result).toEqual({ ask: answered, end: "interrupted" });
  });

  it("counts also when it is handed over only at the end", async () => {
    const { code, calls, stdout } = await stopped(["--confirm"], { late: true });
    expect(code).toBe(130);
    expect(calls).not.toContain(CANCEL);
    expect(stdout).toBe(
      "! Stopped waiting. The ask already had an answer, which starts nothing: Approved by Dana Whitfield at 14:43.\n",
    );
  });

  it("needs no cancel", async () => {
    const cancelAsk = vi.fn();
    expect(await takeBack({ cancelAsk } as unknown as Api, answered)).toBe(answered);
    expect(cancelAsk).not.toHaveBeenCalled();
  });
});
