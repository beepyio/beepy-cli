import type { IgnoredTag } from "@beepyio/sdk";
import { CLIENT_USER_AGENT } from "../core/api.js";
import { resolveApiUrl } from "../core/api-url.js";
import { ExitCode } from "../core/exit-codes.js";
import { resolveKey } from "../core/key-store.js";
import { isUuid } from "../core/post-input.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { clean } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import { keyInUse, maskedKey } from "./render.js";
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
  readonly idempotencyKey: string;
  readonly body?: object;
  /** `--channel` as given: a name is looked up only when the request is sent; undefined = the key's only channel. */
  readonly channel?: string | undefined;
  readonly ignoredTags?: IgnoredTag[];
  readonly later?: LaterCall;
}

/** The channel a request names without asking the API: an id goes into the body, a name only into the notes. */
export function offlineChannel(wanted: string | undefined): {
  readonly channelId: string | undefined;
} {
  const trimmed = wanted?.trim();
  return {
    channelId: trimmed !== undefined && isUuid(trimmed) ? trimmed.toLowerCase() : undefined,
  };
}

/**
 * `--dry-run`: the request the command would send (method, URL, headers with the key masked, body), and nothing sent.
 * No call is made; the key is only looked up on this computer to show which one would be used. Exit 0: the command's
 * own checks passed (they exit 64 before this).
 */
export async function printDryRun(rt: Runtime, out: Output, r: DryRequest): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const url = `${apiUrl}${r.path}`;
  const found = await resolveKey(rt, apiUrl).catch(() => null);
  const key = found === null ? null : keyInUse(rt, found.key, found.source);
  const named =
    r.channel !== undefined && !isUuid(r.channel.trim()) ? clean(r.channel.trim()) : null;
  const ignored = r.ignoredTags ?? [];
  const s = out.out;
  const masked = key === null ? null : `Bearer ${maskedKey(s, key)}`;
  const headers: Record<string, string | null> = {
    Authorization: masked,
    "Idempotency-Key": r.idempotencyKey,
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

  if (named !== null) out.hint(`  ${t.channelByName(named)}`);
  else if (r.channel === undefined && r.body !== undefined) out.hint(`  ${t.channelImplied}`);
  tagWarnings(out, ignored);
  if (r.later !== undefined) out.hint(`  ${r.later.note(`${r.later.method} ${r.later.path}`)}`);
  return ExitCode.Ok;
}
