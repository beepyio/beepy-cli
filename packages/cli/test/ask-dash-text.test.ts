// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { run } from "../src/program.js";
import { asSent, fakeRuntime, json, keyInfo, LIVE_KEY, recordingIo } from "./helpers.js";

const CHANNEL = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
const ASK_ID = "0193f0a9-1111-7aaa-8bbb-00000000000d";

async function ask(...args: string[]) {
  const sent: string[] = [];
  const started: unknown[] = [];
  const state = {
    id: ASK_ID,
    channel_id: CHANNEL,
    status: "pending",
    answer: null,
    created_at: "2026-12-09T14:42:00Z",
    expires_at: "2026-12-09T15:42:00Z",
  };
  let made: object = state;
  const { rt } = fakeRuntime({
    env: { BEEPY_API_KEY: LIVE_KEY, TZ: "UTC" },
    api: async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/v1/key")
        return json(200, keyInfo({ channels: [{ id: CHANNEL, name: "Deploys" }] }));
      if (request.method === "POST") {
        sent.push(await request.clone().text());
        const answer = await asSent(request, json(201, state));
        made = (await answer.clone().json()) as object;
        return answer;
      }
      const answer = {
        answers: { answer: { text: "Fine" } },
        answered_by: { first_name: "Dana", last_name: "Whitfield" },
        answered_at: "2026-12-09T14:43:12Z",
      };
      return json(200, { ...made, status: "answered", answer });
    },
    spawn: (argv) => {
      started.push(argv);
      return { exited: Promise.resolve({ code: 0, signal: null }), kill: () => undefined };
    },
  });
  const io = recordingIo();
  const code = await run(["ask", ...args], io, rt);
  return { code, out: io.stdout(), err: io.stderr(), sent, started };
}

const bodyOf = (text: string, expiresIn: number) =>
  `{"title":"Q","text":${JSON.stringify(text)},"questions":[{"key":"answer","multi":false,` +
  `"allow_text":true}],"expires_in":${String(expiresIn)},"kind":"other"}`;

describe("without --confirm, a word after -- is the text of the ask", () => {
  it.each(["text", "-5 degrees", "./deploy.sh"])("%s: sent, printed, exit 0", async (text) => {
    expect(await ask("--allow-text", "Q", "--", text)).toEqual({
      code: 0,
      out: "? Q\n  Sent to Hugsy › #Deploys · Answer in Beepy\n" + `  Ask ${ASK_ID}\n`,
      err: "",
      sent: [bodyOf(text, 3_600)],
      started: [],
    });
  });

  it("with --wait, stdout holds only the answer", async () => {
    expect(await ask("Q", "--allow-text", "--wait", "--", "text")).toEqual({
      code: 0,
      out: "Fine\n",
      err:
        "? Q\n  Sent to Hugsy › #Deploys · Answer in Beepy\n" +
        "... Waiting for an answer (up to 10m)\n✓ Answered by Dana Whitfield after 1m 12s\n",
      sent: [bodyOf("text", 600)],
      started: [],
    });
  });

  it("nothing after -- is no text", async () => {
    const { code, sent } = await ask("--allow-text", "Q", "--");
    expect(code).toBe(0);
    expect(sent[0]).not.toContain('"text":"');
  });

  it("more words than the question and its text are too many: exit 64", async () => {
    for (const args of [
      ["--allow-text", "Q", "--", "./deploy.sh", "prod"],
      ["--allow-text", "Q", "text", "--", "more"],
      ["Q", "--", "./deploy.sh", "--confirm"],
    ])
      expect(await ask(...args)).toEqual({
        code: 64,
        out: "",
        err: "✗ Too many arguments for beepy ask.\n  See beepy ask --help.\n",
        sent: [],
        started: [],
      });
  });

  it("a question without a way to answer is refused as before", async () => {
    const { code, err, sent } = await ask("Q", "--", "text");
    expect(code).toBe(64);
    expect(err).toContain(
      "The question needs answers: --confirm, 2 to 4 --option, or --allow-text.",
    );
    expect(sent).toEqual([]);
  });
});
