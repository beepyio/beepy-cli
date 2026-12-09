// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import { Option, type Command } from "commander";
import type { BodyType, KeyInfo, PostCreate, PostWriteResult, Priority, Tone } from "@beepyio/sdk";
import { withRetries } from "../core/api.js";
import { ExitCode } from "../core/exit-codes.js";
import {
  checkChannel,
  checkTags,
  checkCollapseKey,
  checkEvent,
  checkUrl,
  chooseChannel,
  composeMessage,
  expiresInSeconds,
  droppedTags,
  idempotencyKey,
  wantedById,
  MAX_INPUT_BYTES,
  readBody,
} from "../core/post-input.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { clean, fitLine, wrapWords } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import type { Role } from "../ui/style.js";
import { runAction, type RegisterCommand, type Scope } from "./context.js";
import { offlineChannel, printDryRun } from "./dry-run.js";
import {
  allChannels,
  channelWanted,
  toChannel,
  collect,
  PRIORITIES,
  retryNotice,
  placeWith,
  signedIn,
  tagWarnings,
  TONES,
  whereText,
} from "./post-shared.js";

const t = messages.send;

const BODY_TYPES: readonly BodyType[] = ["text", "json", "xml", "form", "log"];
const TONE_ROLES: Readonly<Record<string, Role>> = {
  info: "accent",
  success: "success",
  warning: "warning",
  error: "error",
};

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
  readonly dryRun?: boolean;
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

/** One result line, e.g. `✓ Sent "Backup done" to dana-mbp  ● success`; the title is cut so it fits the terminal. */
function resultLine(out: Output, post: PostWriteResult, where: string, replayed: boolean): string {
  const s = out.out;
  const toneRole = TONE_ROLES[post.tone];
  const toneWord = messages.tones[post.tone];
  const tone =
    toneRole === undefined || toneWord === undefined
      ? ""
      : `  ${s.paint(toneRole, s.sym("bullet"))} ${s.paint("muted", toneWord)}`;
  const em = (text: string) => s.bold(text);
  const channel = s.paint("accent", where);
  const sentence = (title: string) => {
    if (replayed) return t.replayed(title, channel, em);
    switch (post.outcome) {
      case "updated":
        return t.updated(title, channel, String(post.revision), em);
      case "unchanged":
        return t.unchanged(title, channel, em);
      case "duplicate":
        return t.duplicate(title, em);
      default:
        return t.sent(title, channel, em);
    }
  };
  const symbol =
    post.outcome === "duplicate"
      ? s.paint("warning", s.sym("warn"))
      : s.paint("success", s.sym("ok"));
  const line = (shown: string) => `${symbol} ${sentence(shown)}${tone}`;
  return fitLine(line, clean(post.title), out.width, s.sym("ell"));
}

/** `POST /v1/posts`: one post, from the arguments or from stdin. */
async function send(
  rt: Runtime,
  out: Output,
  scope: Scope,
  args: { title: string | undefined; text: string | undefined },
  o: SendOptions,
): Promise<ExitCode> {
  if (o.channel !== undefined) checkChannel(o.channel);
  if (o.event !== undefined) checkEvent(o.event);
  checkTags(o.tag ?? []);
  if (o.collapseKey !== undefined) checkCollapseKey(o.collapseKey);
  const url = o.url === undefined ? undefined : checkUrl(o.url);
  const expiresIn = o.expiresIn === undefined ? undefined : expiresInSeconds(o.expiresIn);
  const key = idempotencyKey(o.idempotencyKey);
  const body = o.body === undefined ? undefined : await readBody(rt, o.body);
  // stdin is read only when it was asked for: no title argument (the post comes from stdin) or `--body -`. A title
  // argument never waits on stdin, so a tool or loop that leaves an open pipe on stdin does not hang the command.
  const messageFromStdin = args.title === undefined && o.body !== "-" && rt.stdinIsPiped;
  const stdin = messageFromStdin ? await rt.readStdin(MAX_INPUT_BYTES) : undefined;
  const message = composeMessage(args.title, args.text, stdin);
  const extra = {
    ...(url === undefined ? {} : { url }),
    ...(expiresIn === undefined ? {} : { expiresIn }),
    ...(body === undefined ? {} : { body }),
  };

  if (o.dryRun === true) {
    const { channelId, wanted } = await offlineChannel(rt, scope, o.channel);
    return printDryRun(rt, out, scope, {
      method: "POST",
      path: "/v1/posts",
      idempotencyKey: key,
      body: postBody(message.title, message.text, channelId, o, extra),
      channel: wanted,
      ignoredTags: droppedTags(o.tag ?? []),
    });
  }

  const { api, place, local } = await signedIn(rt, scope, {
    not_found: messages.errors.hints.send_not_found,
    insufficient_scope: messages.errors.hints.insufficient_scope,
  });
  const onRetry = retryNotice(out);
  const wanted = channelWanted(rt, o.channel, local);
  const info: KeyInfo | null =
    out.json && wantedById(wanted) ? null : await withRetries(rt, () => api.getKey(), onRetry);
  const choice = await chooseChannel(info, wanted, () => allChannels(rt, api, onRetry));
  const request = postBody(message.title, message.text, choice.channelId, o, extra);
  const { data: post, replayed } = await toChannel(wanted, () =>
    withRetries(rt, () => api.createPost(request, key), onRetry),
  );

  if (out.json) {
    out.data(post);
    return ExitCode.Ok;
  }
  const userKey = o.idempotencyKey !== undefined;
  const where = whereText(
    post.channel_id,
    choice,
    placeWith(place, info?.workspace?.name),
    out.out,
  );
  const isReplay = replayed && userKey;
  out.line(resultLine(out, post, where, isReplay));
  const s = out.out;
  if (post.outcome === "duplicate" && !isReplay) {
    for (const line of wrapWords(t.duplicateWhy(where), out.width - 2)) {
      out.line(`  ${s.paint("muted", line)}`);
    }
  }
  out.line(`  ${s.paint("subtle", t.post(post.id))}`);
  if (post.dry_run === true) out.line(`  ${s.paint("warning", t.testKey)}`);
  tagWarnings(out, post.ignored_tags);
  return ExitCode.Ok;
}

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
    .option("--dry-run", messages.dryRun.option)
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
