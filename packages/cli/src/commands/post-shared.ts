// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { ChannelPage, IgnoredTags, Priority, Tone } from "@beepyio/sdk";
import { createApi, MAX_TRIES, withRetries, type Api } from "../core/api.js";
import { resolveApiUrl } from "../core/api-url.js";
import { ApiError, CliError } from "../core/errors.js";
import type { ChannelRef } from "../core/key-store.js";
import { wantedChannel, type ChannelChoice, type WantedChannel } from "../core/post-input.js";
import type { Runtime } from "../core/runtime.js";
import { messages as t } from "../i18n/index.js";
import { clean, fitLine } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import type { Style } from "../ui/style.js";
import { findKey, type Scope } from "./context.js";

export const PRIORITIES: readonly Priority[] = ["low", "normal", "urgent"];
export const TONES: readonly Tone[] = ["neutral", "info", "success", "warning", "error"];
/** Pages of `GET /v1/channels` read to find a channel by name (100 each). */
const MAX_CHANNEL_PAGES = 10;

/** A repeatable option (`--tag a --tag b`). */
export const collect = (value: string, previous: readonly string[] | undefined) => [
  ...(previous ?? []),
  value,
];

/** Where a post goes, beside the channel: the workspace, and the profile when this API address has several. */
export interface Place {
  readonly workspace: string | null;
  readonly profile: string | null;
}

/** The API with the key in use, and the key itself; the scope learns the key and the command's error advice. */
export async function signedIn(
  rt: Runtime,
  scope: Scope,
  hints: Readonly<Record<string, string>>,
): Promise<{
  readonly api: Api;
  readonly apiKey: string;
  readonly place: Place;
  /** The default channel the profile keeps on this computer, if any. */
  readonly local: ChannelRef | null;
}> {
  const apiUrl = resolveApiUrl(rt.env);
  const key = await findKey(rt, scope, apiUrl);
  if (key === null) throw new CliError("not_signed_in");
  scope.hints = hints;
  const place: Place = {
    workspace: key.profile?.profile.identity?.workspace_name ?? null,
    profile: key.profile !== null && key.profileCount > 1 ? key.profile.name : null,
  };
  return {
    api: createApi(rt, apiUrl, key.key),
    apiKey: key.key,
    place,
    local: key.profile?.profile.channel ?? null,
  };
}

/** The API with the key in use; the scope learns the key and the command's error advice. */
export async function signedInApi(
  rt: Runtime,
  scope: Scope,
  hints: Readonly<Record<string, string>>,
): Promise<Api> {
  return (await signedIn(rt, scope, hints)).api;
}

/** The channel asked for: `--channel`, else `BEEPY_CHANNEL`, else the profile's default on this computer. */
export function channelWanted(
  rt: Runtime,
  option: string | undefined,
  local: ChannelRef | null,
): WantedChannel | undefined {
  return wantedChannel(option, rt.env.BEEPY_CHANNEL, local);
}

/** A send to the local default that the API does not find (`404`) says so, instead of a bare "not found". */
export async function toChannel<T>(
  wanted: WantedChannel | undefined,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (wanted?.source === "local" && error instanceof ApiError && error.status === 404)
      throw new CliError("channel_default_gone", wanted.name ?? wanted.value);
    throw error;
  }
}

/** The place with the workspace the API named for this key, when this run read it. */
export function placeWith(place: Place, workspace: string | null | undefined): Place {
  return { ...place, workspace: workspace ?? place.workspace };
}

/** One warning line on stderr before each new try of a call. */
export function retryNotice(out: Output): (error: unknown, waitS: number, nextTry: number) => void {
  const s = out.err;
  return (error, waitS, nextTry) => {
    const reason =
      error instanceof ApiError
        ? t.retry.busy(clean(`${String(error.status)} ${error.problem?.code ?? error.message}`))
        : t.retry.unreachable;
    const text = t.retry.again(reason, String(waitS), String(nextTry), String(MAX_TRIES));
    out.hint(`${s.paint("warning", s.sym("warn"))} ${text}`);
  };
}

/** Every API channel of the workspace, to find one by name for a key that reaches all of them. */
export async function allChannels(rt: Runtime, api: Api, onRetry: ReturnType<typeof retryNotice>) {
  const channels: { id: string; name: string }[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_CHANNEL_PAGES; page += 1) {
    const at = cursor;
    const result: ChannelPage = await withRetries(rt, () => api.listChannels(at), onRetry);
    channels.push(...result.data);
    cursor = result.next_cursor;
    if (cursor === null) break;
  }
  return channels;
}

/** Where a post or an ask went: `Acme › #ops` (the channel's id when this run has no name), `· profile acme` with several. */
export function whereText(
  channelId: string | null | undefined,
  choice: ChannelChoice,
  place: Place,
  s: Style,
): string {
  const name =
    channelId === null || channelId === undefined ? undefined : choice.names.get(channelId);
  const channel =
    name === undefined ? t.send.channelById(channelId ?? "—") : t.send.channelName(clean(name));
  const where =
    place.workspace === null
      ? channel
      : t.send.where(clean(place.workspace), s.sym("arr"), channel);
  return place.profile === null ? where : t.send.viaProfile(where, s.sym("dot"), place.profile);
}

/** One warning line on stderr per tag the API left out. */
export function tagWarnings(out: Output, ignoredTags: IgnoredTags | undefined): void {
  const s = out.err;
  for (const ignored of ignoredTags ?? []) {
    const tag = ignored.tag === null ? t.send.tagNotText : clean(ignored.tag);
    const why = t.send.tagReasons[ignored.reason] ?? t.send.tagReasonOther;
    const line = (shown: string) =>
      `${s.paint("warning", s.sym("warn"))} ${t.send.tagDropped(shown, why)}`;
    out.hint(fitLine(line, tag, out.width, s.sym("ell")));
  }
}
