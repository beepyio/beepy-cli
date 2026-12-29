// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { constants } from "node:os";
import { ExitCode } from "./exit-codes.js";
import type { ChildExit, Program, Runtime, Stop } from "./runtime.js";

/** Signals passed on to a command that beepy started. */
export const PASSED_ON: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/** How a started command ended, or why it could not start. */
export type ChildEnd =
  | { readonly exit: ChildExit; readonly error: null }
  | { readonly exit: null; readonly error: unknown };

/** Starts a command, passes signals on to it, and waits for its end. Never throws. */
export async function runChild(
  rt: Runtime,
  argv: readonly [string, ...string[]],
  o: { readonly onOutput?: ((chunk: Uint8Array) => void) | undefined; readonly program?: Program },
): Promise<ChildEnd> {
  let off: Stop = () => Promise.resolve();
  try {
    const child = rt.spawn(argv, o.onOutput, o.program);
    off = rt.onSignals(PASSED_ON, (signal) => {
      // With a terminal, Ctrl-C has already reached the command; a second SIGINT makes some tools quit at once.
      if (signal === "SIGINT" && rt.hasTerminal) return;
      child.kill(signal);
    });
    return { exit: await child.exited, error: null };
  } catch (error) {
    return { exit: null, error };
  } finally {
    await off();
  }
}

/** The exit code to end with after a command: its own, or 128 + the signal's number, as the shells do. */
export function codeOf(exit: ChildExit): number {
  if (exit.signal === null) return exit.code ?? ExitCode.Failure;
  return 128 + ((constants.signals as Partial<Record<string, number>>)[exit.signal] ?? 0);
}
