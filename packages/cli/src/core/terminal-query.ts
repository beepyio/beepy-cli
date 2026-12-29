// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { closeSync, constants, openSync, readSync, writeSync } from "node:fs";
import { ReadStream } from "node:tty";
import { ExitCode } from "./exit-codes.js";

/** After the answer time, input is still swallowed up to this long until the end mark, so a late answer never leaks. */
const DRAIN_MS = 200;
/** OSC 11 (background colour?) then DA1 (which terminal?): every terminal answers DA1, and in order. */
const QUESTION = "\x1b]11;?\x07\x1b[c";
// eslint-disable-next-line no-control-regex -- the DA1 answer is an escape sequence
const DA1_ANSWER = /\x1b\[\?[0-9;]*c/;

/** While the terminal is read in raw mode, Ctrl-C is this byte and no signal. No answer of a terminal holds it. */
const CTRL_C = "\x03";
/** How long the signal may take to end the program. */
const SIGNAL_MS = 100;

/** What lies in the terminal and is not read yet; never waits for more. Without raw mode, whole lines only. */
function unread(): string {
  try {
    const fd = openSync("/dev/tty", constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
    try {
      const bytes = Buffer.alloc(4_096);
      return bytes.toString("latin1", 0, readSync(fd, bytes));
    } finally {
      closeSync(fd);
    }
  } catch {
    // There is nothing.
    return "";
  }
}

/** Does what the terminal does at a Ctrl-C: every program in the foreground gets the signal, and it ends this one. */
function interrupt(): void {
  setTimeout(() => process.exit(ExitCode.Interrupted), SIGNAL_MS);
  process.kill(0, "SIGINT");
}

/**
 * Asks the controlling terminal for its background colour and returns its raw answer ("" when it gave none in
 * `timeoutMs`), or null when there is no terminal to ask. The terminal is read in raw mode (nothing is echoed) until
 * its DA1 answer, which comes after any OSC 11 answer: the answer is never left for the shell or a wrapped command to
 * read. A terminal that does not answer in time is still read up to {@link DRAIN_MS} for a late answer. Both times
 * count from the question. A Ctrl-C typed meanwhile ends the program as at any other time, once the answer is read or
 * the wait is over.
 */
export function queryBackground(timeoutMs: number): Promise<string | null> {
  let fd: number;
  let tty: ReadStream;
  try {
    fd = openSync("/dev/tty", "r+");
    tty = new ReadStream(fd);
    tty.setRawMode(true);
  } catch {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let input = "";
    let answer: string | null = null;
    let done = false;
    const timers: NodeJS.Timeout[] = [];
    const finish = () => {
      if (done) return;
      done = true;
      timers.forEach(clearTimeout);
      tty.off("data", onData);
      // On a busy computer the time can be over before what came in time is read, so what still lies there counts. It
      // must be read in raw mode: after it, a line without its end stays in the terminal, for the shell.
      let rest = unread();
      try {
        tty.setRawMode(false);
      } catch {
        // The terminal is gone; nothing is left to restore.
      }
      // From here on a Ctrl-C is a signal again. One typed just before may still wait as a byte.
      rest += unread();
      tty.destroy();
      input += rest;
      if (input.includes(CTRL_C)) interrupt();
      else resolve(rest === "" ? (answer ?? input) : input);
    };
    const onData = (chunk: Buffer) => {
      input += chunk.toString("latin1");
      // A Ctrl-C waits for the answer too: one that comes after the end would be typed into the shell.
      if (DA1_ANSWER.test(input)) finish();
    };
    tty.on("data", onData);
    tty.on("error", finish);
    try {
      writeSync(fd, QUESTION);
    } catch {
      finish();
      return;
    }
    // Only now: a busy computer can take long to get here, and the terminal has its whole time from the question on.
    timers.push(
      // In time: what came so far is the answer; later bytes are only swallowed.
      setTimeout(() => {
        answer = input;
      }, timeoutMs),
      setTimeout(finish, timeoutMs + DRAIN_MS),
    );
  });
}
