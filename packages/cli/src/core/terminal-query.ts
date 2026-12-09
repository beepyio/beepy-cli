// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import { openSync, writeSync } from "node:fs";
import { ReadStream } from "node:tty";

/** After the answer time, input is still swallowed up to this long until the end mark, so a late answer never leaks. */
const DRAIN_MS = 200;
/** OSC 11 (background colour?) then DA1 (which terminal?): every terminal answers DA1, and in order. */
const QUESTION = "\x1b]11;?\x07\x1b[c";
// eslint-disable-next-line no-control-regex -- the DA1 answer is an escape sequence
const DA1_ANSWER = /\x1b\[\?[0-9;]*c/;

/**
 * Asks the controlling terminal for its background colour and returns its raw answer ("" when it gave none in
 * `timeoutMs`), or null when there is no terminal to ask. The terminal is read in raw mode (nothing is echoed) until
 * its DA1 answer, which comes after any OSC 11 answer: the answer is never left for the shell or a wrapped command to
 * read. A terminal that does not answer in time is still read up to {@link DRAIN_MS} for a late answer.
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
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(answerTimer);
      clearTimeout(drainTimer);
      tty.off("data", onData);
      try {
        tty.setRawMode(false);
      } catch {
        // The terminal is gone; nothing is left to restore.
      }
      tty.destroy();
      resolve(answer ?? input);
    };
    const onData = (chunk: Buffer) => {
      input += chunk.toString("latin1");
      if (DA1_ANSWER.test(input)) finish();
    };
    // In time: what came so far is the answer; later bytes are only swallowed.
    const answerTimer = setTimeout(() => {
      answer = input;
    }, timeoutMs);
    const drainTimer = setTimeout(finish, timeoutMs + DRAIN_MS);
    tty.on("data", onData);
    tty.on("error", finish);
    try {
      writeSync(fd, QUESTION);
    } catch {
      finish();
    }
  });
}
