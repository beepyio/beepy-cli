// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Command } from "commander";
import { apiHost, resolveApiUrl, resolveMcpUrl } from "../core/api-url.js";
import { CliError, NetworkError, SignInError } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import { hostProfiles } from "../core/key-store.js";
import { McpSetupError, type McpHolder } from "../core/mcp-auth.js";
import { forgetConnection, hasConnection } from "../core/mcp-store.js";
import { McpBridge, McpHttpError, NotConnectedError, type McpEvent } from "../core/mcp-proxy.js";
import { FIRST_PROFILE, requestedProfile } from "../core/profiles.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { clean } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import { browserPage } from "../ui/page.js";
import type { Style } from "../ui/style.js";
import { runAction, type RegisterCommand, type Scope } from "./context.js";
import { problemJson } from "./render.js";

const t = messages.mcp;

interface McpOptions {
  readonly browser: boolean;
  readonly disconnect?: boolean;
}

/** One line for a failure: on stderr, and as the message of a JSON-RPC error. Never a token. */
export function describeMcpError(error: unknown): string {
  if (error instanceof NotConnectedError) {
    let reason = error.reason;
    while (reason instanceof NotConnectedError) reason = reason.reason;
    return t.notConnected(describeMcpError(reason));
  }
  if (error === "needs_browser") return t.needsBrowser;
  if (error instanceof CliError && error.code === "login_timeout") return t.timeout;
  if (error instanceof CliError && error.code === "login_link_reused") return t.linkReused;
  if (error instanceof SignInError && error.error === "access_denied") return t.denied;
  if (error instanceof McpSetupError) return t.setup(clean(error.reason));
  if (error instanceof NetworkError) return t.unreachable(apiHost(error.url));
  if (error instanceof McpHttpError) {
    if (error.status === 401) return t.unauthorized;
    if (error.status === 403) return t.insufficientScope;
    if (error.status === 429) return t.rateLimited(String(error.retryAfterS ?? 60));
    if (error.status === 413) return t.tooLarge;
    if (error.status === 400) return t.badRequest;
    return t.serverFailed(String(error.status));
  }
  const title = problemJson(error).title;
  return typeof title === "string" ? clean(title) : String(title);
}

/**
 * The connected line: whose consent it was (e-mail, else name) and the workspace, so the person sees the agent acts for
 * them and not for someone else who approved first. Server texts, so cleaned.
 */
function connectedText(s: Style, holder: McpHolder | null): string {
  const who = holder?.email ?? holder?.name ?? null;
  const workspace = holder?.workspace ?? null;
  if (who === null) return workspace === null ? t.connected : t.connectedTo(clean(workspace));
  return t.connectedAs(
    workspace === null ? clean(who) : `${clean(who)} ${s.sym("dot")} ${clean(workspace)}`,
  );
}

function say(out: Output, event: McpEvent): void {
  const s = out.err;
  switch (event.kind) {
    case "consent_needed":
      out.hint(s.paint("muted", event.opened ? t.consentOpened : t.consentManual));
      out.hint(`  ${s.link(event.url)}`);
      out.hint(s.paint("muted", t.waiting));
      return;
    case "connected":
      out.hint(`${s.paint("success", s.sym("ok"))} ${connectedText(s, event.holder)}`);
      return;
    case "connection_ended":
      out.hint(`${s.paint("warning", s.sym("warn"))} ${t.ended}`);
      return;
    case "not_connected":
      out.hint(
        `${s.paint("error", s.sym("err"))} ${t.failed(describeMcpError(new NotConnectedError(event.reason)))}`,
      );
      return;
    case "call_failed":
      out.hint(
        `${s.paint("warning", s.sym("warn"))} ${t.callFailed(clean(event.method ?? "message"), describeMcpError(event.reason))}`,
      );
  }
}

/** The connection slot: the requested profile, else the active one of the API address, else `default`. */
async function profileName(rt: Runtime, scope: Scope): Promise<string> {
  const requested = requestedProfile(rt, scope.profile);
  if (requested !== null) return requested.name;
  return (await hostProfiles(rt, resolveApiUrl(rt.env))).active ?? FIRST_PROFILE;
}

/** `beepy mcp --disconnect`: the connection's tokens and record leave this computer; the grant ends in the dashboard. */
async function disconnect(rt: Runtime, out: Output, scope: Scope): Promise<ExitCode> {
  const mcpUrl = resolveMcpUrl(rt.env);
  const profile = await profileName(rt, scope);
  const had = await hasConnection(rt, mcpUrl, profile);
  if (had) await forgetConnection(rt, mcpUrl, profile);
  if (out.json) {
    out.data({
      status: had ? "disconnected" : "not_connected",
      profile,
      mcp_host: apiHost(mcpUrl),
    });
    return ExitCode.Ok;
  }
  const s = out.out;
  if (!had) {
    out.line(t.disconnect.nothing(profile, apiHost(mcpUrl)));
    return ExitCode.Ok;
  }
  out.line(`${s.paint("success", s.sym("ok"))} ${t.disconnect.done(profile, apiHost(mcpUrl))}`);
  out.hint(s.paint("muted", t.disconnect.revoke));
  return ExitCode.Ok;
}

async function mcp(rt: Runtime, out: Output, scope: Scope, opts: McpOptions): Promise<ExitCode> {
  if (opts.disconnect === true) return disconnect(rt, out, scope);
  const mcpUrl = resolveMcpUrl(rt.env);
  const profile = await profileName(rt, scope);
  out.hint(out.err.paint("muted", t.serving(apiHost(mcpUrl), profile)));
  const bridge = new McpBridge({
    rt,
    mcpUrl,
    profile,
    browser: opts.browser,
    pages: {
      done: browserPage("done", t.page.doneTitle, t.page.doneText),
      failed: browserPage("failed", t.page.failedTitle, t.page.failedText),
      used: browserPage("failed", t.page.usedTitle, t.page.failedText),
    },
    write: (line) => {
      out.io.out(line);
    },
    event: (event) => {
      say(out, event);
    },
    describe: describeMcpError,
  });
  await bridge.serve(rt.stdinLines());
  return ExitCode.Ok;
}

export const registerMcp: RegisterCommand = (program, ctx) => {
  program
    .command("mcp")
    .description(messages.commands.mcp)
    .option("--no-browser", t.options.noBrowser)
    .option("--disconnect", t.options.disconnect)
    .addHelpText("after", t.examples)
    .action(async (opts: McpOptions, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => mcp(ctx.rt, out, scope, opts));
    });
};
