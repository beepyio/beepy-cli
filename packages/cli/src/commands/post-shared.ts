import type { ChannelPage, IgnoredTags, Priority, Tone } from "@beepyio/sdk";
import { createApi, MAX_TRIES, withRetries, type Api } from "../core/api.js";
import { resolveApiUrl } from "../core/api-url.js";
import { ApiError, CliError } from "../core/errors.js";
import { resolveKey } from "../core/key-store.js";
import type { ChannelChoice } from "../core/post-input.js";
import type { Runtime } from "../core/runtime.js";
import { messages as t } from "../i18n/index.js";
import { clean, fitLine } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import type { Scope } from "./context.js";
import { keyInUse } from "./render.js";

export const PRIORITIES: readonly Priority[] = ["low", "normal", "urgent"];
export const TONES: readonly Tone[] = ["neutral", "info", "success", "warning", "error"];
/** Pages of `GET /v1/channels` read to find a channel by name (100 each). */
const MAX_CHANNEL_PAGES = 10;

/** A repeatable option (`--tag a --tag b`). */
export const collect = (value: string, previous: readonly string[] | undefined) => [
  ...(previous ?? []),
  value,
];

/** The API with the key in use, and the key itself; the scope learns the key and the command's error advice. */
export async function signedIn(
  rt: Runtime,
  scope: Scope,
  hints: Readonly<Record<string, string>>,
): Promise<{ readonly api: Api; readonly apiKey: string }> {
  const apiUrl = resolveApiUrl(rt.env);
  const key = await resolveKey(rt, apiUrl);
  if (key === null) throw new CliError("not_signed_in");
  scope.key = keyInUse(rt, key.key, key.source);
  scope.hints = hints;
  return { api: createApi(rt, apiUrl, key.key), apiKey: key.key };
}

/** The API with the key in use; the scope learns the key and the command's error advice. */
export async function signedInApi(
  rt: Runtime,
  scope: Scope,
  hints: Readonly<Record<string, string>>,
): Promise<Api> {
  return (await signedIn(rt, scope, hints)).api;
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

/** Where a post or an ask went: the channel's name when this run knows it, else its id. */
export function whereText(channelId: string | null | undefined, choice: ChannelChoice): string {
  if (channelId === null || channelId === undefined) return t.send.channelById("—");
  const name = choice.names.get(channelId);
  return name === undefined ? t.send.channelById(channelId) : clean(name);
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
