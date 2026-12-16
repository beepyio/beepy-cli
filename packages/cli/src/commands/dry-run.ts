// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { IgnoredTag } from "@beepyio/sdk";
import { CLIENT_USER_AGENT } from "../core/api.js";
import { resolveApiUrl } from "../core/api-url.js";
import { ExitCode } from "../core/exit-codes.js";
import { isUuid, wantedChannel, type WantedChannel } from "../core/post-input.js";
import { resolveKey } from "../core/profiles.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { clean } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import { findKey, type Scope } from "./context.js";
import { maskedKey } from "./render.js";
import { tagWarnings } from "./post-shared.js";

const t = messages.dryRun;

/** A call that would come after the request (the ask's wait, the run's end), shown as a note. */
export interface LaterCall {
  readonly method: string;
  readonly path: string;
  readonly note: (call: string) => string;
}

/** The request a command would send, as `--dry-run` shows it. */
export interface DryRequest {
  readonly method: "POST";
  readonly path: string;
  /** Left out for a call that takes none (it is safe to repeat). */
  readonly idempotencyKey?: string;
  readonly body?: object;
  /** The channel asked for (a name is looked up only when the request is sent); undefined = the key decides. */
  readonly channel?: WantedChannel | undefined;
  readonly ignoredTags?: IgnoredTag[];
  readonly later?: LaterCall;
}

/**
 * The channel a request names without asking the API: `--channel`, `BEEPY_CHANNEL`, or the profile's default on this
 * computer. An id goes into the body, a name only into the notes.
 */
export async function offlineChannel(
  rt: Runtime,
  scope: Scope,
  option: string | undefined,
): Promise<{ readonly channelId: string | undefined; readonly wanted: WantedChannel | undefined }> {
  const needsProfile = option === undefined && (rt.env.BEEPY_CHANNEL?.trim() ?? "") === "";
  const found = needsProfile
    ? await resolveKey(rt, resolveApiUrl(rt.env), { profile: scope.profile }).catch(() => null)
    : null;
  const wanted = wantedChannel(option, rt.env.BEEPY_CHANNEL, found?.profile?.profile.channel);
  const value = wanted?.value.trim();
  const byId = value !== undefined && (wanted?.source === "local" || isUuid(value));
  return { channelId: byId ? value.toLowerCase() : undefined, wanted };
}

/** The note under a dry run that says which channel the request goes to, and why. */
function channelNote(wanted: WantedChannel | undefined): string {
  if (wanted === undefined) return t.channelImplied;
  if (wanted.source === "local") return t.channelLocal(clean(wanted.name ?? wanted.value));
  const value = clean(wanted.value.trim());
  const from = wanted.source === "env" ? t.fromEnv : t.fromOption;
  return isUuid(value) ? t.channelById(from) : t.channelByName(value, from);
}

/**
 * `--dry-run`: the request the command would send (method, URL, headers with the key masked, body), and nothing sent.
 * No call is made; the key is only looked up on this computer to show which one would be used. Exit 0: the command's
 * own checks passed (they exit 64 before this).
 */
export async function printDryRun(
  rt: Runtime,
  out: Output,
  scope: Scope,
  r: DryRequest,
): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const url = `${apiUrl}${r.path}`;
  const found = await findKey(rt, scope, apiUrl).catch(() => null);
  const key = found === null ? null : scope.key;
  const asked = r.channel?.source === "local" ? undefined : r.channel?.value.trim();
  const named = asked !== undefined && !isUuid(asked) ? clean(asked) : null;
  const ignored = r.ignoredTags ?? [];
  const s = out.out;
  const masked = key === null ? null : `Bearer ${maskedKey(s, key)}`;
  const headers: Record<string, string | null> = {
    Authorization: masked,
    ...(r.idempotencyKey === undefined ? {} : { "Idempotency-Key": r.idempotencyKey }),
    ...(r.body === undefined ? {} : { "Content-Type": "application/json" }),
    "User-Agent": CLIENT_USER_AGENT,
  };

  if (out.json) {
    out.data({
      dry_run: true,
      method: r.method,
      url,
      headers,
      body: r.body ?? null,
      ...(named === null ? {} : { channel_name: named }),
      ...(ignored.length === 0 ? {} : { ignored_tags: ignored }),
      ...(r.later === undefined ? {} : { then: [{ method: r.later.method, path: r.later.path }] }),
    });
    return ExitCode.Ok;
  }

  out.line(s.paint("accent", t.header));
  out.line(`${s.bold(r.method)} ${url}`);
  for (const [name, value] of Object.entries(headers)) {
    const shown =
      name === "Authorization" && key !== null
        ? `${value ?? ""} ${s.paint("muted", `(${key.from})`)}`
        : (value ?? t.noKey);
    out.line(`${s.paint("muted", `${name}:`)} ${shown}`);
  }
  if (r.body !== undefined) {
    out.line();
    out.line(JSON.stringify(r.body, null, 2));
  }

  if (r.body !== undefined) out.hint(`  ${channelNote(r.channel)}`);
  tagWarnings(out, ignored);
  if (r.later !== undefined) out.hint(`  ${r.later.note(`${r.later.method} ${r.later.path}`)}`);
  return ExitCode.Ok;
}
