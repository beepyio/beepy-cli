// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { isCi } from "../core/ci.js";
import { startUpdateCheck, type UpdateNotice } from "../core/update-check.js";
import { CLI_VERSION } from "../core/version.js";
import { messages } from "../i18n/index.js";
import { createOutput } from "../ui/output.js";
import type { Context } from "./context.js";

/** The command that updates this install; a pre-release from npm stays on the `next` tag. */
function updateCommand(notice: UpdateNotice): string {
  const t = messages.update;
  if (notice.method === "npm") return notice.latest.includes("-") ? t.npmNext : t.npm;
  return t[notice.method];
}

/** Off unless a person is watching: no terminal on stderr, CI, `--json`, `--quiet`, or BEEPY_NO_UPDATE_CHECK set. */
function wanted(ctx: Context, argv: readonly string[]): boolean {
  const off = ctx.rt.env.BEEPY_NO_UPDATE_CHECK ?? "";
  return (
    ctx.io.errIsTTY === true &&
    !isCi(ctx.rt.env) &&
    (off === "" || off === "0" || off === "false") &&
    !argv.includes("--json") &&
    !argv.includes("--quiet") &&
    !argv.includes("-q")
  );
}

/**
 * Starts the daily check alongside the command; the returned function, called once the command is done, writes the one
 * "new version" line on stderr when there is one to show.
 */
export function startUpdateNotice(
  ctx: Context,
  argv: readonly string[],
  current: string = CLI_VERSION,
): () => Promise<void> {
  if (!wanted(ctx, argv)) return () => Promise.resolve();
  const check = startUpdateCheck(ctx.rt, current);
  return async () => {
    const notice = await check.finish();
    if (notice === null) return;
    const out = createOutput(ctx.io, {
      json: false,
      noColor: argv.includes("--no-color"),
      env: ctx.rt.env,
      platform: ctx.rt.platform,
      background: ctx.background ?? null,
      ci: false,
    });
    const s = out.err;
    out.hint(
      `${s.paint("subtle", s.sym("arr"))} ${s.paint("muted", messages.update.available(notice.latest, notice.current))} ${s.paint("highlight", updateCommand(notice))}`,
    );
  };
}
