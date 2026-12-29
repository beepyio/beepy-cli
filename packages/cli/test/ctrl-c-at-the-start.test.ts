// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { json, keyInfo, LIVE_KEY } from "./helpers.js";
import { buildProgram } from "./real-program.js";

/**
 * A terminal with a shell in it. Once beepy asks for the colour, it answers or not, and `delay` ms later the keys are
 * typed. Prints what the terminal showed.
 */
const TERMINAL = String.raw`
import os, pty, select, sys, time
answer, delay, keys, line = sys.argv[1], float(sys.argv[2]) / 1000, sys.argv[3].encode(), sys.argv[4]
pid, fd = pty.fork()
if pid == 0: os.execv("/bin/sh", ["sh", "-c", line])
seen, typeAt, end = b"", None, time.time() + 30
while time.time() < end:
    wait = 0.2 if typeAt is None else max(0, typeAt - time.time())
    if select.select([fd], [], [], wait)[0]:
        try: got = os.read(fd, 65536)
        except OSError: break
        if not got: break
        isFirst = b"\x1b[c" not in seen
        seen += got
        if isFirst and b"\x1b[c" in seen:
            reply = b"\x1b]11;rgb:1e1e/1e1e/1e1e\x07\x1b[?62;22c" if answer == "answers" else b""
            if delay == 0: os.write(fd, reply + keys)
            else:
                if reply: os.write(fd, reply)
                typeAt = time.time() + delay
    if typeAt is not None and time.time() >= typeAt:
        os.write(fd, keys)
        typeAt = None
sys.stdout.buffer.write(seen)
`;

const CTRL_C = "\x03";

const windows = process.platform === "win32";
const OPTIONS = { timeout: 30_000 };

describe.skipIf(windows)("a key at the start of beepy ask --confirm", OPTIONS, () => {
  let dir = "";
  beforeAll(() => {
    dir = buildProgram();
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Runs `beepy ask … && touch ran` in a terminal; every ask is approved at once. */
  async function type(
    keys: string,
    {
      answer = "silent",
      delay = 0,
      before = "",
      behind = "",
    }: { answer?: string; delay?: number; before?: string; behind?: string } = {},
  ) {
    const id = "0193f0a9-1111-7aaa-8bbb-00000000000c";
    const channel = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    let asks = 0;
    let ask: object = {};
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (part: Buffer) => (body += part.toString()));
      request.on("end", () => {
        const isNew = request.method === "POST" && request.url === "/v1/asks";
        if (isNew) {
          asks += 1;
          ask = {
            ...(JSON.parse(body) as object),
            ...{ id, channel_id: channel, status: "pending", answer: null, ignored_tags: [] },
            ...{ created_at: at(0), expires_at: at(600_000) },
          };
        } else {
          const yes = { confirm: { options: ["approve"] } };
          const answer = { answered_at: at(0), answered_as: "recipient", source: "app" };
          ask = { ...ask, status: "answered", answer: { ...answer, answers: yes } };
        }
        const isKey = request.url === "/v1/key";
        const key = json(200, keyInfo({ channels: [{ id: channel, name: "Deploys" }] })).text();
        void key.then((text) => {
          response.writeHead(isNew ? 201 : 200, { "Content-Type": "application/json" });
          response.end(isKey ? text : JSON.stringify(ask));
        });
      });
    });
    await new Promise<void>((next) => server.listen(0, "127.0.0.1", next));
    const work = mkdtempSync(join(dir, "work-"));
    const beepy = `"${process.execPath}" "${join(dir, "cli/bin/beepy.js")}"`;
    const line = `${before}${beepy} ask "Ship it?" --confirm --wait=20s && touch ran${behind}`;
    const child = spawn("python3", ["-I", "-c", TERMINAL, answer, String(delay), keys, line], {
      cwd: work,
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        TERM: "xterm-256color",
        BEEPY_CONFIG_DIR: join(dir, "config"),
        BEEPY_API_URL: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
        BEEPY_API_KEY: LIVE_KEY,
        BEEPY_NO_UPDATE_CHECK: "1",
      },
    });
    let seen = "";
    child.stdout.on("data", (part: Buffer) => (seen += part.toString()));
    await new Promise((next, fail) => child.on("close", next).on("error", fail));
    server.closeAllConnections();
    server.close();
    // Without its question the terminal has typed nothing, and the test would tell nothing.
    expect(seen).toContain("\x1b[c");
    return { ran: existsSync(join(work, "ran")), asks, seen };
  }

  it.each([
    ["silent", 0],
    ["silent", 30],
    ["silent", 60],
    ["silent", 120],
    ["silent", 200],
    ["answers", 0],
  ])(
    "counts a Ctrl-C in a terminal that is %s, %i ms after its question",
    async (answer, delay) => {
      const { ran, asks } = await type(CTRL_C, { answer, delay });
      expect({ ran, asks }).toEqual({ ran: false, asks: 0 });
    },
  );

  it("counts it at any moment around the end of the wait", { timeout: 60_000 }, async () => {
    for (let delay = 235; delay <= 255; delay += 2)
      expect((await type(CTRL_C, { delay })).ran).toBe(false);
  });

  it("counts it between other keys", async () => {
    expect((await type(`ab${CTRL_C}c`, { delay: 50 })).ran).toBe(false);
  });

  it("ends by the signal, and leaves the terminal as it was", async () => {
    // A shell that takes the signal itself goes on, and tells how beepy ended.
    const { ran, seen } = await type(CTRL_C, {
      delay: 50,
      before: "trap 'echo shell-too' INT; ",
      behind: '; echo "code-$?"; stty -a',
    });
    expect(ran).toBe(false);
    expect(seen).toContain("shell-too");
    expect(seen).toContain("code-130");
    expect(seen).toMatch(/\sicanon\s/);
    expect(seen).toMatch(/\secho\s/);
  });

  it.each(["x", "ls\r", "\x1b"])("goes on after another key: %j", async (keys) => {
    const { ran, asks } = await type(keys, { delay: 50 });
    expect({ ran, asks }).toEqual({ ran: true, asks: 1 });
  });

  it("goes on in a terminal that answers", async () => {
    const { ran, asks } = await type("", { answer: "answers" });
    expect({ ran, asks }).toEqual({ ran: true, asks: 1 });
  });
});
