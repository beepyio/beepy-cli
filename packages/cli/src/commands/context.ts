// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Command } from "commander";
import { isCi } from "../core/ci.js";
import { resolveKey, type ResolvedKey } from "../core/profiles.js";
import type { Runtime } from "../core/runtime.js";
import type { Io } from "../ui/io.js";
import { createOutput, levels, type Output } from "../ui/output.js";
import type { Background } from "../ui/style.js";
import { detectBackground } from "../ui/theme.js";
import { messages } from "../i18n/index.js";
import { keyInUse, renderError, type ErrorAfter, type KeyInUse } from "./render.js";

/** What every command gets: the streams, the machine, and the exit code it ends with. */
export interface Context {
  readonly io: Io;
  readonly rt: Runtime;
  /** The arguments as they were typed: only they tell where the `--` stood. */
  readonly args: readonly string[];
  /** One of the named exit codes, or the own code of a command that beepy started. */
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
  /** What an error leaves behind, once the command knows: lines under the error, and fields for its `--json` object. */
  after: ErrorAfter | null;
  /** The global `--profile`, when given. */
  readonly profile: string | undefined;
  /** One warning line on stderr. */
  readonly warn: (text: string) => void;
}

/** The key a command uses (`BEEPY_API_KEY`, else the selected profile); the scope learns it for the error screen. */
export async function findKey(
  rt: Runtime,
  scope: Scope,
  apiUrl: string,
): Promise<ResolvedKey | null> {
  const found = await resolveKey(rt, apiUrl, {
    profile: scope.profile,
    warn: (_code, requested) => {
      const what =
        requested.source === "option"
          ? `--profile ${requested.name}`
          : `BEEPY_PROFILE (${requested.name})`;
      scope.warn(messages.errors.envKeyWins(what));
    },
  });
  if (found !== null)
    scope.key = keyInUse(rt, found.key, found.source, found.profile?.name ?? null);
  return found;
}

/** Runs a command body with its output; any error becomes the error screen and its exit code. */
export async function runAction(
  ctx: Context,
  cmd: Command,
  body: (out: Output, scope: Scope) => Promise<number>,
): Promise<void> {
  const globals = cmd.optsWithGlobals<{
    json?: boolean;
    color?: boolean;
    profile?: string;
    quiet?: boolean;
  }>();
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
  const loud = createOutput(ctx.io, { ...o, background: ctx.background });
  const out = globals.quiet === true ? quieted(loud) : loud;
  const scope: Scope = {
    key: null,
    hints: {},
    after: null,
    profile: globals.profile,
    warn: (text) => {
      if (!out.json) out.hint(`${out.err.paint("warning", out.err.sym("warn"))} ${text}`);
    },
  };
  try {
    ctx.exitCode = await body(out, scope);
  } catch (error) {
    ctx.exitCode = renderError(loud, error, scope.key, scope.hints, scope.after);
  }
}

/** `--quiet`: the command prints nothing (its `--json` object still goes out); an error still shows, from `loud`. */
function quieted(loud: Output): Output {
  const none = () => undefined;
  return {
    ...loud,
    moving: false,
    line: none,
    hint: none,
    data: loud.json
      ? (value) => {
          loud.data(value);
        }
      : none,
  };
}
