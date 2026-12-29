// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { spawn } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProgram } from "./real-program.js";

describe("the end of the program", () => {
  let dir = "";
  // Takes every connection and never answers, as a broken proxy does.
  const silent = createServer((socket) => {
    socket.on("error", () => undefined);
  });
  beforeAll(async () => {
    dir = buildProgram();
    await new Promise<void>((next) => silent.listen(0, "127.0.0.1", next));
  });
  afterAll(() => {
    silent.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Runs a module that is over with 3 while a connection is open, and says how and when it ended. */
  async function ends(before: string) {
    const file = join(dir, `end-${String(Math.random()).slice(2)}.js`);
    writeFileSync(
      file,
      `import { connect } from "node:net";
       import { spawn } from "node:child_process";
       import { endWith } from "./cli/core/end.js";
       import { processRuntime } from "./cli/core/runtime.js";
       await new Promise((next) => connect(${String((silent.address() as AddressInfo).port)}, "127.0.0.1", next));
       ${before}
       endWith(3);`,
    );
    const child = spawn(process.execPath, [file], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (part: Buffer) => (out += part.toString()));
    const limit = setTimeout(() => child.kill("SIGKILL"), 8_000);
    const code = await new Promise((next) => child.on("close", next));
    clearTimeout(limit);
    return { code, out };
  }

  it("does not wait for a connection that is never answered", async () => {
    expect(await ends("")).toEqual({ code: 3, out: "" });
  });

  it("writes all of its output first", async () => {
    const { code, out } = await ends('process.stdout.write("x".repeat(3_000_000));');
    expect(code).toBe(3);
    expect(out).toHaveLength(3_000_000);
  });

  it.skipIf(process.platform === "win32")(
    "waits for a program in the background whose output it passes on",
    async () => {
      const line = "(sleep 2; echo late) & echo now";
      const run = `await processRuntime().spawn(["sh", "-c", ${JSON.stringify(line)}], () => undefined).exited;`;
      expect(await ends(run)).toEqual({ code: 3, out: "now\nlate\n" });
    },
  );
});
