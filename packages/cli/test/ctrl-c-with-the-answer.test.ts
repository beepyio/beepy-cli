// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { processRuntime } from "../src/core/runtime.js";
import { json, keyInfo, LIVE_KEY } from "./helpers.js";

const packages = resolve(import.meta.dirname, "../..");
const windows = process.platform === "win32";

/** The sources as JavaScript, for a program of its own: a real signal needs a real process. */
function compile(from: string, to: string): void {
  for (const file of readdirSync(from, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts") || file.endsWith(".d.ts")) continue;
    const { outputText } = ts.transpileModule(readFileSync(join(from, file), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 },
    });
    const out = join(to, file.replace(/\.ts$/, ".js"));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, outputText);
  }
}

describe.skipIf(windows)("a Ctrl-C in the same moment as the answer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Listens, stops, and gives what was handed over; `sendAt` is the moment at which the signal comes. */
  async function heard(sendAt: "before" | "while it stops" | "never", signal: NodeJS.Signals) {
    const handler = vi.fn();
    const off = processRuntime().onSignals([signal, "SIGHUP"], handler);
    await new Promise((next) => setImmediate(next));
    if (sendAt === "before") process.kill(process.pid, signal);
    const real = process.off.bind(process);
    const spy = vi.spyOn(process, "off").mockImplementation((name, listener) => {
      if (name === signal && sendAt === "while it stops") process.kill(process.pid, signal);
      return real(name, listener);
    });
    await off();
    spy.mockRestore();
    expect(process.listenerCount(signal)).toBe(0);
    return handler.mock.calls.map(([name]) => name as unknown);
  }

  it.each(["before", "while it stops"] as const)(
    "is handed over when it comes %s, before anybody has heard of it",
    async (sendAt) => {
      for (let i = 0; i < 50; i += 1) expect(await heard(sendAt, "SIGUSR2")).toEqual(["SIGUSR2"]);
    },
  );

  it("is not made up when there was none", async () => {
    for (let i = 0; i < 50; i += 1) expect(await heard("never", "SIGUSR2")).toEqual([]);
  });

  it("goes to another listener when there is one, and only to that", async () => {
    const other = vi.fn();
    const handler = vi.fn();
    process.on("SIGUSR2", other);
    await processRuntime().onSignals(["SIGUSR2"], handler)();
    process.kill(process.pid, "SIGUSR2");
    await vi.waitFor(() => {
      expect(other).toHaveBeenCalledTimes(1);
    });
    process.off("SIGUSR2", other);
    expect(handler).not.toHaveBeenCalled();
  });

  describe("beepy ask --confirm", () => {
    let dir = "";
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "beepy-ctrl-c-"));
      const sdk = join(dir, "node_modules/@beepyio/sdk");
      compile(join(packages, "cli/src"), join(dir, "cli"));
      compile(join(packages, "sdk/src"), join(sdk, "dist"));
      writeFileSync(join(dir, "package.json"), '{"type":"module"}');
      cpSync(join(packages, "sdk/package.json"), join(sdk, "package.json"));
      for (const one of ["cli", "sdk"]) {
        const { dependencies = {} } = JSON.parse(
          readFileSync(join(packages, one, "package.json"), "utf8"),
        ) as { dependencies?: Record<string, string> };
        for (const name of Object.keys(dependencies))
          if (name !== "@beepyio/sdk")
            symlinkSync(
              resolve(packages, "../node_modules", name),
              join(dir, "node_modules", name),
            );
      }
      // Notes when the program has ended: what comes after that is no longer its business.
      writeFileSync(
        join(dir, "end.js"),
        `import { writeFileSync } from "node:fs";
         process.on("exit", () => writeFileSync(process.env.END_FILE, String(process.hrtime.bigint())));`,
      );
    });
    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    /** The Approve leaves, and `delayMs` later the program gets one SIGINT. Null when it had ended before. */
    async function press(delayMs: number, run: number): Promise<number | string | null> {
      const id = "0193f0a9-1111-7aaa-8bbb-00000000000c";
      const channel = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
      let ask: Record<string, unknown> = {};
      const signal: { sent: bigint | null } = { sent: null };
      let pid = 0;
      const send = (from: bigint) => {
        while (process.hrtime.bigint() - from < BigInt(Math.round(delayMs * 1e6)));
        try {
          process.kill(pid, "SIGINT");
          signal.sent = process.hrtime.bigint();
        } catch {
          // It is gone.
        }
      };
      const answers = async (method: string, path: string, body: string): Promise<string> => {
        const now = Date.now();
        const at = (ms: number) => new Date(ms).toISOString();
        if (path === "/v1/key")
          return json(200, keyInfo({ channels: [{ id: channel, name: "Deploys" }] })).text();
        if (method === "POST")
          ask = {
            ...(JSON.parse(body) as object),
            ...{ id, channel_id: channel, status: "pending", answer: null, ignored_tags: [] },
            ...{ created_at: at(now), expires_at: at(now + 600_000) },
          };
        else {
          await new Promise((next) => setTimeout(next, 40));
          const answered = { answered_at: at(now), answered_as: "recipient", source: "app" };
          const yes = { confirm: { options: ["approve"] } };
          ask = { ...ask, status: "answered", answer: { ...answered, answers: yes } };
        }
        return JSON.stringify(ask);
      };
      const server = createServer((request, response) => {
        let body = "";
        request.on("data", (part: Buffer) => (body += part.toString()));
        request.on("end", () => {
          const { method = "", url = "" } = request;
          void answers(method, url, body).then((text) => {
            response.writeHead(method === "POST" ? 201 : 200, {
              "Content-Type": "application/json",
            });
            response.end(text);
            const from = process.hrtime.bigint();
            if (url.startsWith(`/v1/asks/${id}`) && signal.sent === null) setImmediate(send, from);
          });
        });
      });
      await new Promise<void>((next) => server.listen(0, "127.0.0.1", next));
      const endFile = join(dir, `end-${String(run)}`);
      const child = spawn(
        process.execPath,
        [
          ...["--import", pathToFileURL(join(dir, "end.js")).href, join(dir, "cli/bin/beepy.js")],
          ...["ask", "Ship it?", "--confirm", "--wait=20s"],
        ],
        {
          stdio: "ignore",
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            BEEPY_CONFIG_DIR: join(dir, "config"),
            BEEPY_API_URL: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
            BEEPY_API_KEY: LIVE_KEY,
            BEEPY_NO_UPDATE_CHECK: "1",
            END_FILE: endFile,
          },
        },
      );
      pid = child.pid ?? 0;
      const how = await new Promise<number | string | null>((next) => {
        child.on("close", (code, name) => {
          next(code ?? name);
        });
      });
      server.closeAllConnections();
      server.close();
      const { sent } = signal;
      if (sent === null) return null;
      return how === 0 && sent > BigInt(readFileSync(endFile, "utf8")) ? null : how;
    }

    it("never ends with 0, from 0 to 8 ms after the Approve", { timeout: 60_000 }, async () => {
      const RUNS = 48;
      const ends: (number | string | null)[] = [];
      let next = 0;
      const worker = async () => {
        for (let run = next++; run < RUNS; run = next++)
          ends.push(await press((8 * run) / RUNS, run));
      };
      await Promise.all([worker(), worker(), worker()]);
      const counted = ends.filter((end) => end !== null);
      expect(counted.length).toBeGreaterThan(RUNS / 3);
      // 130 of its own, or by the signal, which is 130 in a shell.
      expect(counted.filter((end) => end !== 130 && end !== "SIGINT")).toEqual([]);
    });
  });
});
