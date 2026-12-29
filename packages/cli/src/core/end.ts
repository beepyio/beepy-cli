// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Readable } from "node:stream";

/** How long what nobody waits for may still hold the program: a connection to a proxy that never answers. */
const HELD_MS = 500;

const passedOn = new Set<Readable>();

/** Output of a command that is passed on: a program that the command left in the background may write on. */
export function holdFor(output: Readable): void {
  passedOn.add(output);
  output.once("close", () => passedOn.delete(output));
}

/**
 * All is done, so the program ends with this code: by itself when nothing is open anymore, else soon, once its own
 * output is written and that of a command it passes on has ended.
 */
export function endWith(code: number): void {
  process.exitCode = code;
  setInterval(() => {
    const isWritten = [process.stdout, process.stderr].every(
      (to) => to.writableLength === 0 || to.destroyed,
    );
    if (isWritten && passedOn.size === 0) process.exit(code);
  }, HELD_MS).unref();
}
