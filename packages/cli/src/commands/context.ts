import type { Command } from "commander";
import type { Runtime } from "../core/runtime.js";
import type { Io } from "../ui/io.js";
import { createOutput, type Output } from "../ui/output.js";
import { renderError, type KeyInUse } from "./render.js";

/** What every command gets: the streams, the machine, and the exit code it ends with. */
export interface Context {
  readonly io: Io;
  readonly rt: Runtime;
  /** One of the named exit codes, or for `beepy run` the wrapped command's own code. */
  exitCode: number;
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
  const out = createOutput(ctx.io, {
    json: globals.json === true,
    noColor: globals.color === false,
    env: ctx.rt.env,
    platform: ctx.rt.platform,
  });
  const scope: Scope = { key: null, hints: {} };
  try {
    ctx.exitCode = await body(out, scope);
  } catch (error) {
    ctx.exitCode = renderError(out, error, scope.key, scope.hints);
  }
}
