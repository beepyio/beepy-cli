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
 * A terminal with a shell in it. Once beepy asks for the colour, it answers after `answer` ms ("silent": never), and
 * the keys are typed after `delay` ms. When beepy has ended ("code-") and all of that is typed, the person types
 * `next`. Prints what the terminal showed.
 */
const TERMINAL = String.raw`
import os, pty, select, sys, time
answer, delay, keys, next, line = sys.argv[1], float(sys.argv[2]), *(a.encode() for a in sys.argv[3:5]), sys.argv[5]
REPLY = b"\x1b]11;rgb:1e1e/1e1e/1e1e\x07\x1b[?62;22c"
pid, fd = pty.fork()
if pid == 0: os.execv("/bin/sh", ["sh", "-c", line])
seen, typed, end = b"", None, time.time() + 30
while time.time() < end:
    wait = max(0, min(0.2, typed[0][0] - time.time())) if typed else 0.2
    if select.select([fd], [], [], wait)[0]:
        try: got = os.read(fd, 65536)
        except OSError: break
        if not got: break
        seen += got
        if typed is None and b"\x1b[c" in seen:
            typed = [(time.time() + delay / 1000, keys)]
            if answer != "silent": typed.insert(0, (time.time() + float(answer) / 1000, REPLY))
            typed.sort(key=lambda one: one[0])
    due = [one for one in typed or [] if one[0] <= time.time()]
    if due:
        typed = typed[len(due):]
        os.write(fd, b"".join(what for _, what in due))
    if next and typed == [] and b"code-" in seen:
        os.write(fd, next + b"\r")
        next = b""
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
      next = "",
    }: {
      answer?: number | "silent";
      delay?: number;
      before?: string;
      behind?: string;
      next?: string;
    } = {},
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
    const typed = [String(answer), String(delay), keys, next];
    const child = spawn("python3", ["-I", "-c", TERMINAL, ...typed, line], {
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
    [0, 0],
    [30, 0],
    [120, 60],
    [120, 120],
    [235, 60],
    [400, 60],
  ] as const)(
    "counts a Ctrl-C in a terminal that answers after %s ms, %i ms after its question",
    async (answer, delay) => {
      const { ran, asks } = await type(CTRL_C, { answer, delay });
      expect({ ran, asks }).toEqual({ ran: false, asks: 0 });
    },
  );

  it("counts it at any moment around the end of the wait", { timeout: 60_000 }, async () => {
    for (let delay = 235; delay <= 255; delay += 2)
      expect((await type(CTRL_C, { delay })).ran).toBe(false);
  });

  // The wait ends 245 ms after the question. The latest answer comes at 150 ms, not just before the end: a busy computer
  // types it late, and one that comes after the end is the shell's. terminal-query.test.ts holds the length of the wait.
  it.each([
    [30, 0],
    [120, 0],
    [120, 60],
    [150, 0],
    [150, 60],
    [150, 120],
  ])(
    "leaves nothing of an answer after %i ms for the shell, with a Ctrl-C after %i ms",
    { retry: 4 },
    async (answer, delay) => {
      const { ran, asks, seen } = await type(CTRL_C, {
        ...{ answer, delay, next: "ls" },
        before: "trap : INT; ",
        behind: '; echo "code-$?"; read -r next; echo "next=[$next]"',
      });
      expect({ ran, asks }).toEqual({ ran: false, asks: 0 });
      expect(seen).toContain("code-130");
      expect(seen).toContain("next=[ls]");
      expect(seen).not.toContain("rgb:");
    },
  );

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
    const { ran, asks } = await type("", { answer: 0 });
    expect({ ran, asks }).toEqual({ ran: true, asks: 1 });
  });
});
