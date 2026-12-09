// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import type { Command } from "commander";
import type { KeyInfo } from "@beepyio/sdk";
import { createApi } from "../core/api.js";
import { resolveApiUrl } from "../core/api-url.js";
import { CliError } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import { wantedChannel } from "../core/post-input.js";
import { rememberIdentity, type ResolvedKey } from "../core/profiles.js";
import type { Runtime } from "../core/runtime.js";
import { CLI_VERSION } from "../core/version.js";
import { messages } from "../i18n/index.js";
import { clean, count, keyValues } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import type { Style } from "../ui/style.js";
import { defaultInUse } from "./channels.js";
import { findKey, runAction, type RegisterCommand, type Scope } from "./context.js";
import { maskedKey, reachText } from "./render.js";

const t = messages.whoami;

/** The workspace's posts and asks this month (`GET /v1/key` gives the workspace's counts, not the key's own). */
function usageText(info: KeyInfo): string | null {
  const used = (key: string, word: (n: number, shown: string) => string) => {
    const line = info.usage?.find((u) => u.limit_key === key);
    return line === undefined ? [] : [word(line.used, count(line.used))];
  };
  const parts = [...used("posts_month", t.posts), ...used("asks_month", t.asks)];
  return parts.length === 0 ? null : t.usage(parts);
}

/** The channel names in `accent` (a list that may wrap), or "all API channels" / "N channels" / "none". */
function channelCell(info: KeyInfo, s: Style): string | readonly string[] {
  const names = (info.channels ?? []).map((c) => clean(c.name));
  if (info.channel_access === "all" || names.length === 0) {
    return reachText(info.channel_access, info.channels);
  }
  return names.map((name) => s.paint("accent", name));
}

/** The profile in use and how it was picked, or "none: BEEPY_API_KEY". */
export function profileText(key: ResolvedKey, s: Style): string {
  if (key.profile === null) return s.paint("muted", t.noProfile);
  const how = t.profileSources[key.profile.source];
  return `${s.paint("accent", key.profile.name)} ${s.paint("subtle", `${s.sym("dot")} ${how}`)}`;
}

/** `GET /v1/key`: who the key belongs to, what it reaches and what it may do; then the CLI's version, as in `status`. */
async function whoami(rt: Runtime, out: Output, scope: Scope): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const key = await findKey(rt, scope, apiUrl);
  if (key === null || scope.key === null) throw new CliError("not_signed_in");
  const shown = scope.key;
  const info = await createApi(rt, apiUrl, key.key).getKey();
  if (key.profile !== null) await rememberIdentity(rt, apiUrl, key.profile.name, info);
  if (out.json) {
    const cli = {
      profile: key.profile?.name ?? null,
      profile_source: key.profile?.source ?? null,
      local_channel: key.profile?.profile.channel ?? null,
    };
    out.data({ ...info, cli });
    return ExitCode.Ok;
  }
  const s = out.out;
  const workspace = clean(info.workspace?.name ?? "—");
  const name = clean(info.name);
  out.line(`${s.bold(workspace)} ${s.paint("subtle", s.sym("arr"))} ${s.paint("accent", name)}`);
  out.line();
  const masked = maskedKey(s, { prefix: info.prefix, last4: info.last4 });
  const email = key.profile?.profile.identity?.email ?? null;
  const rows: [string, string | readonly string[]][] = [
    [t.profile, profileText(key, s)],
    ...(email === null ? [] : [[t.account, clean(email)] as [string, string]]),
    [t.workspace, workspace],
    [t.key, `${name}  ${s.paint("subtle", masked)}`],
    [t.storedIn, shown.from],
    [t.channels, channelCell(info, s)],
  ];
  const inUse = defaultInUse(
    info,
    wantedChannel(undefined, rt.env.BEEPY_CHANNEL, key.profile?.profile.channel),
  );
  rows.push([
    t.defaultChannel,
    inUse.channel === null || inUse.source === null
      ? s.paint("muted", t.none)
      : `${s.paint("accent", `#${clean(inUse.channel.name)}`)} ${s.paint("subtle", `${s.sym("dot")} ${messages.channels.sources[inUse.source]}`)}`,
  ]);
  if (info.mode !== undefined) {
    rows.push([
      t.mode,
      info.mode === "test" ? s.paint("warning", t.modeTest) : s.paint("success", t.modeLive),
    ]);
  }
  rows.push([t.can, info.scopes.map((scope) => messages.scopes[scope] ?? scope).join(", ")]);
  const usage = usageText(info);
  if (usage !== null) rows.push([t.usageLabel, `${usage} ${s.paint("subtle", t.usageWhen)}`]);
  const v = messages.status;
  rows.push([
    v.version,
    `${v.versionMain(CLI_VERSION)} ${s.paint("subtle", v.versionMore(rt.nodeVersion, `${rt.platform}-${rt.arch}`))}`,
  ]);
  out.io.out(keyValues(rows, out.width, s));
  return ExitCode.Ok;
}

export const registerWhoami: RegisterCommand = (program, ctx) => {
  program
    .command("whoami")
    .description(messages.commands.whoami)
    .action(async (_opts: unknown, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => whoami(ctx.rt, out, scope));
    });
};
