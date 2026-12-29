// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type * as Fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryBackground } from "../src/core/terminal-query.js";

const REPLY = "\x1b]11;rgb:1e1e/1e1e/1e1e\x07\x1b[?62;22c";
const CTRL_C = "\x03";
/** The answer time asked for, and the whole wait: 200 ms more for a late answer. */
const ANSWER_MS = 45;
const WAIT_MS = 245;

/** A terminal: what was typed and not read yet, and what a test does at a call. */
const terminal = vi.hoisted(() => ({
  raw: false,
  typed: "",
  type: (chunk: string): void => {
    throw new Error(`nobody reads ${chunk}`);
  },
  onWrite: (): void => undefined,
  onRawEnd: (): void => undefined,
}));

vi.mock("node:fs", async (original) => ({
  ...(await original<typeof Fs>()),
  openSync: () => 99,
  closeSync: () => undefined,
  writeSync: () => {
    terminal.onWrite();
  },
  readSync: (_fd: number, bytes: Buffer) => {
    // Without raw mode a terminal hands out whole lines only.
    if (terminal.typed === "" || (!terminal.raw && !terminal.typed.includes("\n")))
      throw new Error("EAGAIN");
    const length = bytes.write(terminal.typed, "latin1");
    terminal.typed = "";
    return length;
  },
}));

vi.mock("node:tty", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    ReadStream: class extends EventEmitter {
      constructor() {
        super();
        terminal.type = (chunk) => this.emit("data", Buffer.from(chunk, "latin1"));
      }
      setRawMode(raw: boolean): void {
        terminal.raw = raw;
        if (!raw) terminal.onRawEnd();
      }
      destroy(): void {
        this.removeAllListeners();
      }
    },
  };
});

describe("the wait for the terminal's answer", () => {
  const kill = vi.spyOn(process, "kill");
  const exit = vi.spyOn(process, "exit");

  beforeEach(() => {
    vi.useFakeTimers();
    kill.mockReset().mockReturnValue(true);
    exit.mockReset().mockReturnValue(undefined as never);
    Object.assign(terminal, { raw: false, typed: "" });
    terminal.onWrite = terminal.onRawEnd = () => undefined;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Asks, and tells what came of it: undefined while it still waits. */
  function ask(): { answer?: string | null } {
    const asked: { answer?: string | null } = {};
    void queryBackground(ANSWER_MS).then((answer) => (asked.answer = answer));
    return asked;
  }

  it("counts from the question, however long the computer took to write it", async () => {
    terminal.onWrite = () => vi.advanceTimersByTime(171);
    const asked = ask();
    await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
    expect(asked).toEqual({});
    expect(terminal.raw).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toEqual({ answer: "" });
    expect(terminal.raw).toBe(false);
  });

  it("takes an answer that already lies there when the wait ends", async () => {
    const asked = ask();
    terminal.typed = REPLY;
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(terminal.typed).toBe("");
    expect(asked).toEqual({ answer: REPLY });
    expect(terminal.raw).toBe(false);
  });

  it("puts the end of an answer that lies there behind its beginning", async () => {
    const asked = ask();
    terminal.type(REPLY.slice(0, 9));
    terminal.typed = REPLY.slice(9);
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(asked).toEqual({ answer: REPLY });
  });

  it.each([CTRL_C, `${CTRL_C}${REPLY}`, `${REPLY}${CTRL_C}`])(
    "counts a Ctrl-C that already lies there when the wait ends: %j",
    async (typed) => {
      const asked = ask();
      terminal.typed = typed;
      await vi.advanceTimersByTimeAsync(WAIT_MS);
      expect(terminal.typed).toBe("");
      expect(kill).toHaveBeenCalledExactlyOnceWith(0, "SIGINT");
      expect(asked).toEqual({});
    },
  );

  it("counts a Ctrl-C typed while raw mode ends", async () => {
    terminal.onRawEnd = () => (terminal.typed = `${CTRL_C}\n`);
    const asked = ask();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(kill).toHaveBeenCalledExactlyOnceWith(0, "SIGINT");
    expect(asked).toEqual({});
  });

  it("ends at once, with no timer left, when the question cannot be written", async () => {
    terminal.onWrite = () => {
      throw new Error("EIO");
    };
    const asked = ask();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual({ answer: "" });
    expect(terminal.raw).toBe(false);
  });

  it("ends with the answer, with no timer left", async () => {
    const asked = ask();
    terminal.type(REPLY);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual({ answer: REPLY });
  });
});
