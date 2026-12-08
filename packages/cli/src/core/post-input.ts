import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import type { Channel, IgnoredTag, KeyInfo } from "@beepyio/sdk";
import { CliError } from "./errors.js";
import type { Runtime } from "./runtime.js";

/** The most the CLI reads from stdin or a file: the API's largest body (256 KB). */
export const MAX_INPUT_BYTES = 262_144;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/** Limits of public.v1 (PostCreate, AskCreate, Channel), checked here so a wrong value exits 64 before any call. */
const MAX_TITLE = 200;
const MAX_TEXT = 1_000;
const MAX_EVENT = 64;
const MAX_COLLAPSE_KEY = 128;
const MAX_CHANNEL_NAME = 60;
const MAX_TAGS = 5;
/** A tag the API keeps: 1–32 of `a-z 0-9 . _ -`, starting with a letter or digit (after trimming and lower-casing). */
const TAG = /^[a-z0-9][a-z0-9._-]{0,31}$/;

const length = (text: string) => Array.from(text).length;

export interface Message {
  readonly title: string;
  readonly text: string | undefined;
}

const lines = (value: string) => value.replace(/\r\n?/g, "\n").split("\n");
const joinText = (parts: readonly (string | undefined)[]) => {
  const text = parts
    .filter((part): part is string => part !== undefined)
    .join("\n")
    .replace(/^\n+/, "")
    .trimEnd();
  return text === "" ? undefined : text;
};

/**
 * Title and text of a post. The first line is the title and everything after it is the text, from the title argument,
 * the text argument and stdin in that order. Without a title argument the first line of stdin is the title.
 */
export function composeMessage(
  titleArg: string | undefined,
  textArg: string | undefined,
  stdin: string | undefined,
): Message {
  if (titleArg === undefined) {
    const [first = "", ...rest] = lines((stdin ?? "").replace(/^\s*\n/, ""));
    const title = first.trim();
    if (title === "") throw new CliError("title_missing");
    return checkMessage({ title, text: joinText([rest.join("\n")]) });
  }
  const [first = "", ...rest] = lines(titleArg);
  const title = first.trim();
  if (title === "") throw new CliError("title_missing");
  return checkMessage({ title, text: joinText([rest.join("\n"), textArg, stdin]) });
}

/** Title 1–200 and text up to 1000 characters, as the API takes them. */
function checkMessage(message: Message): Message {
  const title = length(message.title);
  if (title > MAX_TITLE) throw new CliError("title_too_long", String(title));
  const text = message.text === undefined ? 0 : length(message.text);
  if (text > MAX_TEXT) throw new CliError("text_too_long", String(text));
  return message;
}

export function checkEvent(value: string): string {
  if (length(value) > MAX_EVENT) throw new CliError("event_invalid");
  return value;
}

export function checkCollapseKey(value: string): string {
  if (length(value) > MAX_COLLAPSE_KEY) throw new CliError("collapse_key_invalid");
  return value;
}

/** `--channel`: a channel id, or a name of 1–60 characters. */
export function checkChannel(value: string): string {
  const trimmed = value.trim();
  if (!isUuid(trimmed) && (trimmed === "" || length(trimmed) > MAX_CHANNEL_NAME)) {
    throw new CliError("channel_name_invalid");
  }
  return value;
}

/**
 * The tags the API will drop, by its own rules: not of the form, or past the first 5 (after trimming, lower-casing and
 * leaving out repeats). It drops them and still takes the post; the channel's 30-day tag cap is known only to the server.
 */
export function droppedTags(tags: readonly string[]): IgnoredTag[] {
  const dropped: IgnoredTag[] = [];
  const kept = new Set<string>();
  for (const raw of tags) {
    const tag = raw.trim().toLowerCase();
    if (!TAG.test(tag)) dropped.push({ tag: raw.slice(0, 64), reason: "invalid" });
    else if (kept.has(tag)) continue;
    else if (kept.size >= MAX_TAGS) dropped.push({ tag: raw.slice(0, 64), reason: "too_many" });
    else kept.add(tag);
  }
  return dropped;
}

/** Reads a file, refusing one larger than {@link MAX_INPUT_BYTES}. */
async function readSmallFile(path: string): Promise<string> {
  let handle;
  try {
    handle = await open(path, "r");
  } catch (error) {
    throw new CliError("body_file_unreadable", `${path} (${errorCode(error)})`);
  }
  try {
    const buffer = Buffer.alloc(MAX_INPUT_BYTES + 1);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (size > MAX_INPUT_BYTES) throw new CliError("input_too_large", String(MAX_INPUT_BYTES));
    }
    return buffer.subarray(0, size).toString("utf8");
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError("body_file_unreadable", `${path} (${errorCode(error)})`);
  } finally {
    await handle.close();
  }
}

function errorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" ? code : String(error);
}

/** `--body`: `-` = stdin, `@path` = a file, anything else = the value itself. */
export async function readBody(rt: Runtime, value: string): Promise<string> {
  if (value === "-") return rt.readStdin(MAX_INPUT_BYTES);
  if (value.startsWith("@")) return readSmallFile(value.slice(1));
  return value;
}

const UNIT_S: Readonly<Record<string, number>> = { s: 1, m: 60, h: 3_600, d: 86_400 };

/** `90` (seconds), `90s`, `30m`, `4h`, `7d` or a sum such as `1h30m`; null when it is none of these. */
export function parseDuration(value: string): number | null {
  const text = value.trim().toLowerCase();
  if (/^\d+$/.test(text)) return Number(text);
  if (!/^(\d+[smhd])+$/.test(text)) return null;
  let seconds = 0;
  for (const [, n = "0", unit = "s"] of text.matchAll(/(\d+)([smhd])/g)) {
    seconds += Number(n) * (UNIT_S[unit] ?? 1);
  }
  return seconds;
}

/** `--expires-in`: 1 minute to 7 days (the API's range). */
export function expiresInSeconds(value: string): number {
  const seconds = parseDuration(value);
  if (seconds === null || seconds < 60 || seconds > 604_800) {
    throw new CliError("expires_in_invalid", value);
  }
  return seconds;
}

/** `--url`: an absolute https address (the API takes no other). */
export function checkUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliError("url_invalid", value);
  }
  if (url.protocol !== "https:" || value.length > 2048) throw new CliError("url_invalid", value);
  return value;
}

/** One key per logical action; the same key on every try of it. `--idempotency-key` reuses one across runs. */
export function idempotencyKey(given: string | undefined): string {
  if (given === undefined) return randomUUID();
  if (!/^[!-~]{1,255}$/.test(given)) throw new CliError("idempotency_key_invalid");
  return given;
}

export function checkPostId(value: string): string {
  if (!isUuid(value.trim())) throw new CliError("post_id_invalid", value);
  return value.trim().toLowerCase();
}

export interface ChannelChoice {
  /** The channel to send to; undefined when the key's only channel is implied. */
  readonly channelId: string | undefined;
  /** Channel names this run knows, by id, to say where a post went. */
  readonly names: ReadonlyMap<string, string>;
}

type Named = Pick<Channel, "id" | "name">;
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The channel a post goes to. A key with one channel implies it; a key that reaches more needs `--channel`, by id or by
 * name. A name is looked up in the key's list, or, for a key that reaches all API channels, in `GET /v1/channels` when
 * the key may list channels.
 */
export async function chooseChannel(
  info: KeyInfo | null,
  wanted: string | undefined,
  listAll: () => Promise<readonly Named[]>,
): Promise<ChannelChoice> {
  const listed: readonly Named[] = info?.channels ?? [];
  const names = new Map(listed.map((c) => [c.id, c.name]));
  if (wanted === undefined) {
    const access = info?.channel_access ?? null;
    if (access === "all") throw new CliError("channel_required");
    if (access === "custom" && listed.length > 1) {
      throw new CliError(
        "channel_required",
        undefined,
        listed.map((c) => c.name),
      );
    }
    return { channelId: undefined, names };
  }
  if (isUuid(wanted.trim())) return { channelId: wanted.trim().toLowerCase(), names };
  let candidates = listed;
  if (info?.channel_access !== "custom") {
    if (!(info?.scopes ?? []).includes("channels:read")) throw new CliError("channel_needs_id");
    candidates = await listAll();
  }
  const found = candidates.filter((c) => sameName(c.name, wanted));
  if (found.length === 0) {
    throw new CliError(
      "channel_not_found",
      wanted,
      candidates.map((c) => c.name),
    );
  }
  if (found.length > 1) {
    throw new CliError(
      "channel_ambiguous",
      wanted,
      found.map((c) => `${c.name} (${c.id})`),
    );
  }
  const [match] = found as [Named];
  names.set(match.id, match.name);
  return { channelId: match.id, names };
}
