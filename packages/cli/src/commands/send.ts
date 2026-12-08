import { Option, type Command } from "commander";
import type {
  BodyType,
  ChannelPage,
  KeyInfo,
  PostCreate,
  PostWriteResult,
  Priority,
  Tone,
} from "@beepyio/sdk";
import { withRetries, type Api } from "../core/api.js";
import { ExitCode } from "../core/exit-codes.js";
import {
  checkUrl,
  chooseChannel,
  composeMessage,
  expiresInSeconds,
  idempotencyKey,
  isUuid,
  MAX_INPUT_BYTES,
  readBody,
  type ChannelChoice,
} from "../core/post-input.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { clean, fitLine } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import type { Role } from "../ui/style.js";
import { runAction, type RegisterCommand, type Scope } from "./context.js";
import { retryNotice, signedInApi } from "./post-shared.js";

const t = messages.send;

const PRIORITIES: readonly Priority[] = ["low", "normal", "urgent"];
const TONES: readonly Tone[] = ["neutral", "info", "success", "warning", "error"];
const BODY_TYPES: readonly BodyType[] = ["text", "json", "xml", "form", "log"];
const TONE_ROLES: Readonly<Record<string, Role>> = {
  info: "accent",
  success: "success",
  warning: "warning",
  error: "error",
};
/** Pages of `GET /v1/channels` read to find a channel by name (100 each). */
const MAX_CHANNEL_PAGES = 10;

interface SendOptions {
  readonly channel?: string;
  readonly priority?: Priority;
  readonly tone?: Tone;
  readonly tag?: readonly string[];
  readonly url?: string;
  readonly event?: string;
  readonly collapseKey?: string;
  readonly expiresIn?: string;
  readonly body?: string;
  readonly bodyType?: BodyType;
  readonly idempotencyKey?: string;
}

async function allChannels(rt: Runtime, api: Api, onRetry: ReturnType<typeof retryNotice>) {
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

/** The request body: only the fields that were given. */
function postBody(
  title: string,
  text: string | undefined,
  channelId: string | undefined,
  o: SendOptions,
  extra: { url?: string; expiresIn?: number; body?: string },
): PostCreate {
  return {
    title,
    ...(text === undefined ? {} : { text }),
    ...(channelId === undefined ? {} : { channel_id: channelId }),
    ...(o.priority === undefined ? {} : { priority: o.priority }),
    ...(o.tone === undefined ? {} : { tone: o.tone }),
    ...(o.tag === undefined ? {} : { tags: [...o.tag] }),
    ...(extra.url === undefined ? {} : { url: extra.url }),
    ...(o.event === undefined ? {} : { event: o.event }),
    ...(o.collapseKey === undefined ? {} : { collapse_key: o.collapseKey }),
    ...(extra.expiresIn === undefined ? {} : { expires_in: extra.expiresIn }),
    ...(extra.body === undefined ? {} : { body: extra.body }),
    ...(o.bodyType === undefined ? {} : { body_type: o.bodyType }),
  };
}

/** Where the post went: the channel's name when this run knows it, else its id. */
function whereText(post: PostWriteResult, choice: ChannelChoice): string {
  const id = post.channel_id ?? null;
  if (id === null) return t.channelById("—");
  const name = choice.names.get(id);
  return name === undefined ? t.channelById(id) : clean(name);
}

/** One result line, e.g. `✓ Sent "Backup done" to dana-mbp  ● success`; the title is cut so it fits the terminal. */
function resultLine(out: Output, post: PostWriteResult, where: string, replayed: boolean): string {
  const s = out.out;
  const toneRole = TONE_ROLES[post.tone];
  const toneWord = messages.tones[post.tone];
  const tone =
    toneRole === undefined || toneWord === undefined
      ? ""
      : `  ${s.paint(toneRole, s.sym("bullet"))} ${toneWord}`;
  const sentence = (title: string) => {
    if (replayed) return t.replayed(title, where);
    switch (post.outcome) {
      case "updated":
        return t.updated(title, where, String(post.revision));
      case "unchanged":
        return t.unchanged(title, where);
      case "duplicate":
        return t.duplicate(title, where);
      default:
        return t.sent(title, where);
    }
  };
  const symbol =
    post.outcome === "duplicate"
      ? s.paint("warning", s.sym("warn"))
      : s.paint("success", s.sym("ok"));
  const line = (shown: string) => `${symbol} ${sentence(shown)}${tone}`;
  return fitLine(line, clean(post.title), out.width, s.sym("ell"));
}

function tagWarnings(out: Output, post: PostWriteResult): void {
  const s = out.err;
  for (const ignored of post.ignored_tags) {
    const tag = ignored.tag === null ? t.tagNotText : clean(ignored.tag);
    const why = t.tagReasons[ignored.reason] ?? t.tagReasonOther;
    const line = (shown: string) =>
      `${s.paint("warning", s.sym("warn"))} ${t.tagDropped(shown, why)}`;
    out.hint(fitLine(line, tag, out.width, s.sym("ell")));
  }
}

/** `POST /v1/posts`: one post, from the arguments and stdin. */
async function send(
  rt: Runtime,
  out: Output,
  scope: Scope,
  args: { title: string | undefined; text: string | undefined },
  o: SendOptions,
): Promise<ExitCode> {
  const url = o.url === undefined ? undefined : checkUrl(o.url);
  const expiresIn = o.expiresIn === undefined ? undefined : expiresInSeconds(o.expiresIn);
  const key = idempotencyKey(o.idempotencyKey);
  const body = o.body === undefined ? undefined : await readBody(rt, o.body);
  const textFromStdin = o.body !== "-" && args.text === undefined && rt.stdinIsPiped;
  const stdin = textFromStdin ? await rt.readStdin(MAX_INPUT_BYTES) : undefined;
  const message = composeMessage(args.title, args.text, stdin);

  const api = await signedInApi(rt, scope, {
    not_found: messages.errors.hints.send_not_found,
    insufficient_scope: messages.errors.hints.insufficient_scope,
  });
  const onRetry = retryNotice(out);
  const byId = o.channel !== undefined && isUuid(o.channel.trim());
  const info: KeyInfo | null =
    out.json && byId ? null : await withRetries(rt, () => api.getKey(), onRetry);
  const choice = await chooseChannel(info, o.channel, () => allChannels(rt, api, onRetry));
  const request = postBody(message.title, message.text, choice.channelId, o, {
    ...(url === undefined ? {} : { url }),
    ...(expiresIn === undefined ? {} : { expiresIn }),
    ...(body === undefined ? {} : { body }),
  });
  const { data: post, replayed } = await withRetries(
    rt,
    () => api.createPost(request, key),
    onRetry,
  );

  if (out.json) {
    out.data(post);
    return ExitCode.Ok;
  }
  const userKey = o.idempotencyKey !== undefined;
  out.line(resultLine(out, post, whereText(post, choice), replayed && userKey));
  out.line(`  ${t.post(post.id)}`);
  if (post.dry_run === true) out.line(`  ${t.testKey}`);
  tagWarnings(out, post);
  return ExitCode.Ok;
}

const collect = (value: string, previous: readonly string[] | undefined) => [
  ...(previous ?? []),
  value,
];

export const registerSend: RegisterCommand = (program, ctx) => {
  program
    .command("send")
    .description(messages.commands.send)
    .argument("[title]", t.args.title)
    .argument("[text]", t.args.text)
    .option("--channel <name or id>", t.options.channel)
    .addOption(new Option("--priority <level>", t.options.priority).choices(PRIORITIES))
    .addOption(new Option("--tone <tone>", t.options.tone).choices(TONES))
    .option("--tag <tag>", t.options.tag, collect)
    .option("--url <https url>", t.options.url)
    .option("--event <label>", t.options.event)
    .option("--collapse-key <key>", t.options.collapseKey)
    .option("--expires-in <duration>", t.options.expiresIn)
    .option("--body <source>", t.options.body)
    .addOption(new Option("--body-type <type>", t.options.bodyType).choices(BODY_TYPES))
    .option("--idempotency-key <key>", t.options.idempotencyKey)
    .addHelpText("after", t.examples)
    .action(
      async (
        title: string | undefined,
        text: string | undefined,
        _opts: SendOptions,
        cmd: Command,
      ) => {
        await runAction(ctx, cmd, (out, scope) =>
          send(ctx.rt, out, scope, { title, text }, cmd.opts<SendOptions>()),
        );
      },
    );
};
