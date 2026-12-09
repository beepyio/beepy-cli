// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import type { Command } from "commander";
import type { KeyInfo } from "@beepyio/sdk";
import { createApi, type Api } from "../core/api.js";
import { resolveApiUrl } from "../core/api-url.js";
import { CliError } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import type { ChannelRef } from "../core/key-store.js";
import {
  chooseChannel,
  isUuid,
  reachedList,
  wantedChannel,
  type WantedChannel,
} from "../core/post-input.js";
import { rememberIdentity, setLocalChannel, type ResolvedKey } from "../core/profiles.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { clean } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import { findKey, runAction, type RegisterCommand, type Scope } from "./context.js";
import { allChannels, retryNotice } from "./post-shared.js";
import { printTable } from "./profiles.js";

const t = messages.channels;

/** Where the channel of a send without `--channel` comes from. */
export type DefaultSource = "env" | "local" | "key" | "only";

export interface DefaultInUse {
  readonly channel: { readonly id: string | null; readonly name: string } | null;
  readonly source: DefaultSource | null;
}

interface Named {
  readonly id: string;
  readonly name: string;
}

/** The channels the key reaches: the full list from the API, else (an older API) the key's own list. */
function channelsOf(info: KeyInfo): readonly Named[] {
  return info.reached_channels ?? info.channels ?? [];
}

/** The channel a send without `--channel` goes to: `BEEPY_CHANNEL`, the local default, the key's default, its only one. */
export function defaultInUse(info: KeyInfo, wanted: WantedChannel | undefined): DefaultInUse {
  if (wanted !== undefined && wanted.source !== "option") {
    const value = wanted.value.trim();
    const match = channelsOf(info).find((c) =>
      isUuid(value) ? c.id === value.toLowerCase() : c.name.toLowerCase() === value.toLowerCase(),
    );
    const name = match?.name ?? wanted.name ?? value;
    return {
      channel: { id: match?.id ?? (isUuid(value) ? value : null), name },
      source: wanted.source,
    };
  }
  if (info.default_channel !== null && info.default_channel !== undefined)
    return { channel: info.default_channel, source: "key" };
  const reached =
    reachedList(info) ?? (info.channel_access === "custom" ? (info.channels ?? []) : null);
  const [only] = reached ?? [];
  if (reached?.length === 1 && only !== undefined) return { channel: only, source: "only" };
  return { channel: null, source: null };
}

/** The key in use and what `GET /v1/key` says about it; a profile's cache is refreshed on the way. */
async function readKey(
  rt: Runtime,
  scope: Scope,
): Promise<{ readonly key: ResolvedKey; readonly api: Api; readonly info: KeyInfo }> {
  const apiUrl = resolveApiUrl(rt.env);
  const key = await findKey(rt, scope, apiUrl);
  if (key === null) throw new CliError("not_signed_in");
  const api = createApi(rt, apiUrl, key.key);
  const info = await api.getKey();
  if (key.profile !== null) await rememberIdentity(rt, apiUrl, key.profile.name, info);
  return { key, api, info };
}

const envOrLocal = (rt: Runtime, key: ResolvedKey) =>
  wantedChannel(undefined, rt.env.BEEPY_CHANNEL, key.profile?.profile.channel);

async function list(rt: Runtime, out: Output, scope: Scope): Promise<ExitCode> {
  const { key, info } = await readKey(rt, scope);
  const local = key.profile?.profile.channel ?? null;
  const inUse = defaultInUse(info, envOrLocal(rt, key));
  const channels = channelsOf(info).map((c) => ({
    id: c.id,
    name: c.name,
    key_default: info.default_channel?.id === c.id,
    local_default: local?.id === c.id,
  }));
  if (out.json) {
    out.data({
      profile: key.profile?.name ?? null,
      workspace: info.workspace,
      channel_access: info.channel_access,
      reached_count: info.reached_count ?? channels.length,
      channels,
      default: inUse.channel === null ? null : { ...inUse.channel, source: inUse.source },
    });
    return ExitCode.Ok;
  }
  const s = out.out;
  const workspace = clean(info.workspace?.name ?? "—");
  out.line(
    s.bold(
      key.profile === null
        ? t.titleOfKey(workspace)
        : t.titleOfProfile(key.profile.name, workspace),
    ),
  );
  if (channels.length === 0) {
    out.line(`  ${s.paint("muted", t.none)}`);
    return ExitCode.Ok;
  }
  const rows = channels.map((c) => {
    const marks = [
      ...(c.key_default ? [t.markKey] : []),
      ...(c.local_default ? [t.markHere] : []),
    ].join(", ");
    const used = inUse.channel?.id === c.id;
    return {
      mark: used ? s.paint("accent", "*") : " ",
      cells: [clean(c.name), marks, c.id],
      paint: [
        (x: string) => (used ? s.paint("accent", x) : x),
        (x: string) => s.paint("muted", x),
        (x: string) => s.paint("subtle", x),
      ],
    };
  });
  printTable(out, s, [t.name, t.default, t.id], rows);
  const total = info.reached_count ?? channels.length;
  if (total > channels.length)
    out.line(`  ${s.paint("muted", t.more(String(channels.length), String(total)))}`);
  out.line();
  out.line(`  ${s.paint("muted", t.legendUsed)}`);
  out.line(`  ${s.paint("muted", t.legendMarks)}`);
  return ExitCode.Ok;
}

async function show(rt: Runtime, out: Output, scope: Scope): Promise<ExitCode> {
  const { key, info } = await readKey(rt, scope);
  const inUse = defaultInUse(info, envOrLocal(rt, key));
  if (out.json) {
    out.data({
      profile: key.profile?.name ?? null,
      channel: inUse.channel,
      source: inUse.source,
    });
    return ExitCode.Ok;
  }
  const s = out.out;
  if (inUse.channel === null || inUse.source === null) {
    out.line(t.noDefault);
    out.line(`  ${s.paint("muted", t.noDefaultHint)}`);
    return ExitCode.Ok;
  }
  out.line(
    `${t.defaultIs} ${s.paint("accent", `#${clean(inUse.channel.name)}`)} ${s.paint("subtle", `${s.sym("dot")} ${t.sources[inUse.source]}`)}`,
  );
  return ExitCode.Ok;
}

async function setDefault(
  rt: Runtime,
  out: Output,
  scope: Scope,
  value: string | undefined,
  clear: boolean,
): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const found = await findKey(rt, scope, apiUrl);
  if (found === null) throw new CliError("not_signed_in");
  if (found.profile === null) throw new CliError("channel_default_needs_profile");
  const profile = found.profile.name;
  const s = out.out;
  if (clear) {
    await setLocalChannel(rt, apiUrl, profile, null);
    if (out.json) out.data({ status: "cleared", profile });
    else out.line(`${s.paint("success", s.sym("ok"))} ${t.cleared(profile)}`);
    return ExitCode.Ok;
  }
  const { api, info } = await readKey(rt, scope);
  const wanted: WantedChannel = { value: value ?? "", source: "option" };
  const choice = await chooseChannel(info, wanted, () => allChannels(rt, api, retryNotice(out)));
  const id = choice.channelId ?? "";
  if (reachedList(info) !== null && !choice.names.has(id))
    throw new CliError(
      "channel_not_found",
      wanted.value,
      channelsOf(info).map((c) => c.name),
    );
  const channel: ChannelRef = { id, name: choice.names.get(id) ?? id };
  await setLocalChannel(rt, apiUrl, profile, channel);
  if (out.json) {
    out.data({ status: "set", profile, channel });
    return ExitCode.Ok;
  }
  out.line(
    `${s.paint("success", s.sym("ok"))} ${t.set(profile, s.paint("accent", `#${clean(channel.name)}`))}`,
  );
  out.line(`  ${s.paint("muted", t.setNote)}`);
  if ((rt.env.BEEPY_CHANNEL?.trim() ?? "") !== "")
    out.hint(`${out.err.paint("warning", out.err.sym("warn"))} ${t.envWins}`);
  return ExitCode.Ok;
}

export const registerChannels: RegisterCommand = (program, ctx) => {
  const channels = program
    .command("channels")
    .description(messages.commands.channels)
    .addHelpText("after", t.examples);
  channels
    .command("list", { isDefault: true })
    .description(t.list)
    .action(async (_opts: unknown, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => list(ctx.rt, out, scope));
    });
  channels
    .command("default")
    .description(t.defaultCommand)
    .argument("[name or id]", t.defaultArg)
    .option("--clear", t.clear)
    .action(async (value: string | undefined, opts: { clear?: boolean }, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) =>
        value === undefined && opts.clear !== true
          ? show(ctx.rt, out, scope)
          : setDefault(ctx.rt, out, scope, value, opts.clear === true),
      );
    });
};
