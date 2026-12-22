// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Command } from "commander";
import type { KeyInfo, Problem } from "@beepyio/sdk";
import { createApi, probeApi, type Reachability } from "../core/api.js";
import { apiHost, resolveApiUrl } from "../core/api-url.js";
import { ApiError, NetworkError } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import type { ResolvedKey } from "../core/profiles.js";
import type { Runtime } from "../core/runtime.js";
import { CLI_VERSION } from "../core/version.js";
import { messages } from "../i18n/index.js";
import { clean } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import { findKey, runAction, type RegisterCommand, type Scope } from "./context.js";
import { maskedKey, reachText, type KeyInUse } from "./render.js";
import { profileText } from "./whoami.js";

const t = messages.status;

interface Checked {
  readonly reach: Reachability;
  readonly info: KeyInfo | null;
  readonly rejected: ApiError | null;
}

/** With a key, one `GET /v1/key` answers both questions; without one, a keyless call shows the API is there. */
async function check(rt: Runtime, apiUrl: string, key: ResolvedKey | null): Promise<Checked> {
  if (key === null) return { reach: await probeApi(rt, apiUrl), info: null, rejected: null };
  const started = rt.now();
  try {
    const info = await createApi(rt, apiUrl, key.key).getKey();
    return {
      reach: { reachable: true, status: 200, latencyMs: rt.now() - started, reason: null },
      info,
      rejected: null,
    };
  } catch (error) {
    if (error instanceof NetworkError) {
      return {
        reach: { reachable: false, status: null, latencyMs: null, reason: error.reason },
        info: null,
        rejected: null,
      };
    }
    if (!(error instanceof ApiError)) throw error;
    const reachable = error.status < 500;
    return {
      reach: {
        reachable,
        status: error.status,
        latencyMs: rt.now() - started,
        reason: reachable ? null : `HTTP ${String(error.status)}`,
      },
      info: null,
      rejected: reachable ? error : null,
    };
  }
}

function printHuman(
  out: Output,
  apiUrl: string,
  c: Checked,
  shown: KeyInUse | null,
  rt: Runtime,
  key: ResolvedKey | null,
): void {
  const s = out.out;
  const ok = s.paint("success", s.sym("ok"));
  const bad = s.paint("error", s.sym("err"));
  const warn = s.paint("warning", s.sym("warn"));
  const dot = ` ${s.sym("dot")} `;
  const labels = [t.api, t.signedIn, t.profile, t.version];
  const pad = Math.max(...labels.map((l) => l.length)) + 2;
  const row = (symbol: string, label: string, value: string) => {
    out.line(`${symbol} ${label.padEnd(pad)}${value}`);
  };
  const host = apiHost(apiUrl);
  if (c.reach.reachable)
    row(ok, t.api, `${host}${dot}${t.latency(String(c.reach.latencyMs ?? 0))}`);
  else
    row(
      bad,
      t.api,
      `${host}${dot}${t.unreachable(messages.errors.network(clean(c.reach.reason ?? "?")))}`,
    );

  if (c.info !== null && shown !== null) {
    const where = `${clean(c.info.workspace?.name ?? "—")} ${s.sym("arr")} ${reachText(c.info.channel_access, c.info.channels)}`;
    row(ok, t.signedIn, `${where} (${maskedKey(s, shown)}, ${shown.from})`);
  } else if (c.rejected !== null && shown !== null) {
    const p: Problem | null = c.rejected.problem;
    const why = t.keyRejected(String(c.rejected.status), clean(p?.code ?? c.rejected.message));
    row(bad, t.signedIn, `${why}${dot}${maskedKey(s, shown)} ${shown.from}`);
  } else if (shown !== null) {
    row(warn, t.signedIn, t.notChecked);
  } else {
    row(warn, t.signedIn, t.notSignedIn);
  }
  if (key !== null) row(" ", t.profile, profileText(key, s));
  row(" ", t.version, t.versionLine(CLI_VERSION, rt.nodeVersion, `${rt.platform}-${rt.arch}`));
}

/** API reachable · signed in · version. Exit 0 only when the API answers and the key works. */
async function status(rt: Runtime, out: Output, scope: Scope): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const key = await findKey(rt, scope, apiUrl);
  const shown = key === null ? null : scope.key;
  const c = await check(rt, apiUrl, key);
  if (out.json) {
    out.data({
      api: {
        url: apiUrl,
        reachable: c.reach.reachable,
        status: c.reach.status,
        latency_ms: c.reach.latencyMs,
        reason: c.reach.reason,
      },
      signed_in: c.info !== null,
      key_source: key?.source ?? null,
      profile: key?.profile?.name ?? null,
      key: c.info,
      problem: c.rejected?.problem ?? null,
      version: { cli: CLI_VERSION, node: rt.nodeVersion, platform: `${rt.platform}-${rt.arch}` },
    });
  } else {
    printHuman(out, apiUrl, c, shown, rt, key);
  }
  return c.reach.reachable && c.info !== null ? ExitCode.Ok : ExitCode.Failure;
}

export const registerStatus: RegisterCommand = (program, ctx) => {
  program
    .command("status")
    .description(messages.commands.status)
    .action(async (_opts: unknown, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => status(ctx.rt, out, scope));
    });
};
