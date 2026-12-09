import type { Command } from "commander";
import { isCi } from "../core/ci.js";
import type { Runtime } from "../core/runtime.js";
import type { Io } from "../ui/io.js";
import { createOutput, levels, type Output } from "../ui/output.js";
import type { Background } from "../ui/style.js";
import { detectBackground } from "../ui/theme.js";
import { renderError, type KeyInUse } from "./render.js";

/** What every command gets: the streams, the machine, and the exit code it ends with. */
export interface Context {
  readonly io: Io;
  readonly rt: Runtime;
  /** One of the named exit codes, or for `beepy run` the wrapped command's own code. */
  exitCode: number;
  /** The terminal's background once a command found it (the update notice after it uses the same). */
  background?: Background | null;
}

/** Adds one command to the program. Every file in this folder exports one; the list grows command by command. */
export type RegisterCommand = (program: Command, ctx: Context) => void;

/** Per run: the key a command is using (so an error can say which key the API refused) and its own error advice. */
export interface Scope {
  key: KeyInUse | null;
  /** Advice by problem code, shown under the API's error. */
  hints: Readonly<Record<string, string>>;
}

/** Runs a command body with its output; any error becomes the error screen and its exit code. */
export async function runAction(
  ctx: Context,
  cmd: Command,
  body: (out: Output, scope: Scope) => Promise<number>,
): Promise<void> {
  const globals = cmd.optsWithGlobals<{ json?: boolean; color?: boolean }>();
  const o = {
    json: globals.json === true,
    noColor: globals.color === false,
    env: ctx.rt.env,
    platform: ctx.rt.platform,
    ci: isCi(ctx.rt.env),
  };
  const level = levels(ctx.io, o);
  ctx.background = await detectBackground({
    env: ctx.rt.env,
    platform: ctx.rt.platform,
    stdinIsTTY: ctx.rt.stdinIsTTY,
    ci: o.ci,
    colored: level.out > 0 || level.err > 0,
    coloredTTY:
      (level.out > 0 && ctx.io.outIsTTY === true) || (level.err > 0 && ctx.io.errIsTTY === true),
    query: (timeoutMs) => ctx.rt.queryBackground(timeoutMs),
  });
  const out = createOutput(ctx.io, { ...o, background: ctx.background });
  const scope: Scope = { key: null, hints: {} };
  try {
    ctx.exitCode = await body(out, scope);
  } catch (error) {
    ctx.exitCode = renderError(out, error, scope.key, scope.hints);
  }
}
