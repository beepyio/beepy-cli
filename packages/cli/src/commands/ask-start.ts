// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Ask } from "@beepyio/sdk";
import { codeOf, runChild } from "../core/child.js";
import type { Words } from "../core/command-words.js";
import { CliError } from "../core/errors.js";
import type { ChildExit, Program, Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { jsonText } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import { duration } from "../ui/time.js";

const t = messages.ask;

/**
 * `--json` with a command: one line on stderr, the last one, that says whether the command started, so whose exit code
 * it is. stdout belongs to the command. It comes with `--quiet` too, as every `--json` object does.
 */
export function printEnd(
  out: Output,
  ask: Ask,
  end: {
    readonly started: boolean;
    readonly exitCode: number;
    readonly signal?: ChildExit["signal"];
    readonly seconds?: number;
  },
): void {
  if (!out.json) return;
  const line = {
    started: end.started,
    exit_code: end.exitCode,
    signal: end.signal ?? null,
    duration_s: end.seconds === undefined ? null : Math.round(end.seconds),
    ask,
  };
  out.io.err(`${jsonText(line)}\n`);
}

/** `✓ Finished  exit 0 · 3s`, on stderr. */
function endLine(out: Output, exit: ChildExit, seconds: number): string {
  const s = out.err;
  const isOk = exit.signal === null && exit.code === 0;
  const [role, symbol, word] =
    exit.signal !== null
      ? (["warning", "warn", t.ended.stopped] as const)
      : isOk
        ? (["success", "ok", t.ended.ok] as const)
        : (["error", "err", t.ended.failed] as const);
  const how = s.paint(
    isOk ? "muted" : "error",
    exit.signal ?? messages.run.exit(String(exit.code)),
  );
  const after = s.paint("subtle", ` ${s.sym("dot")} ${duration(seconds)}`);
  return `${s.paint(role, s.sym(symbol))} ${s.bold(word)}  ${how}${after}`;
}

/** Starts the approved command, waits for its end, and returns its exit code. Fails when it could not start. */
export async function startCommand(
  rt: Runtime,
  out: Output,
  words: Words,
  program: Program,
  ask: Ask,
): Promise<number> {
  const begun = rt.now();
  const { exit, error } = await runChild(rt, words, { program });
  if (exit === null) {
    const isMissing = (error as { code?: unknown } | null)?.code === "ENOENT";
    throw new CliError(
      "command_not_started",
      isMissing ? messages.run.notFound : messages.run.notRunnable,
    );
  }
  const seconds = (rt.now() - begun) / 1000;
  const exitCode = codeOf(exit);
  if (!out.json) out.hint(endLine(out, exit, seconds));
  printEnd(out, ask, { started: true, exitCode, signal: exit.signal, seconds });
  if (exit.signal !== null) rt.raise(exit.signal);
  return exitCode;
}
