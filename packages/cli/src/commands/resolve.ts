import type { Command } from "commander";
import type { Post } from "@beepyio/sdk";
import { withRetries } from "../core/api.js";
import { ExitCode } from "../core/exit-codes.js";
import { checkPostId, idempotencyKey } from "../core/post-input.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { clean, fitLine } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import { runAction, type RegisterCommand, type Scope } from "./context.js";
import { retryNotice, signedInApi } from "./post-shared.js";

const t = messages.resolve;

function resultLine(out: Output, post: Post): string {
  const s = out.out;
  const line = (shown: string) => `${s.paint("success", s.sym("ok"))} ${t.resolved(shown)}`;
  return fitLine(line, clean(post.title), out.width, s.sym("ell"));
}

/** `POST /v1/posts/{id}/resolve`: closes a post as handled; an already resolved post answers the same. */
async function resolve(rt: Runtime, out: Output, scope: Scope, postArg: string): Promise<ExitCode> {
  const postId = checkPostId(postArg);
  const api = await signedInApi(rt, scope, {
    not_found: messages.errors.hints.resolve_not_found,
    insufficient_scope: messages.errors.hints.insufficient_scope,
  });
  const key = idempotencyKey(undefined);
  const { data: post } = await withRetries(
    rt,
    () => api.resolvePost(postId, key),
    retryNotice(out),
  );
  if (out.json) {
    out.data(post);
    return ExitCode.Ok;
  }
  out.line(resultLine(out, post));
  const by = post.resolved_by;
  const earlier =
    by !== null && by !== undefined && by.type !== "api_key"
      ? ` ${out.out.sym("dot")} ${t.resolvedBy(clean(by.name))}`
      : "";
  out.line(`  ${messages.send.post(post.id)}${earlier}`);
  return ExitCode.Ok;
}

export const registerResolve: RegisterCommand = (program, ctx) => {
  program
    .command("resolve")
    .description(messages.commands.resolve)
    .argument("<post id>", t.args.post)
    .action(async (postId: string, _opts: unknown, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => resolve(ctx.rt, out, scope, postId));
    });
};
