import type { Command } from "commander";
import type { KeyInfo } from "@beepyio/sdk";
import { createApi } from "../core/api.js";
import { resolveApiUrl } from "../core/api-url.js";
import { CliError } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import { resolveKey } from "../core/key-store.js";
import type { Runtime } from "../core/runtime.js";
import { CLI_VERSION } from "../core/version.js";
import { messages } from "../i18n/index.js";
import { count, keyValues } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import { runAction, type RegisterCommand, type Scope } from "./context.js";
import { keyInUse, maskedKey, reachText } from "./render.js";

const t = messages.whoami;

/** The workspace's posts and asks this month (`GET /v1/key` gives the workspace's counts, not the key's own). */
function usageText(info: KeyInfo): string | null {
  const used = (key: string, word: (n: number, shown: string) => string) => {
    const line = info.usage?.find((u) => u.limit_key === key);
    return line === undefined ? [] : [word(line.used, count(line.used))];
  };
  const parts = [...used("posts_month", t.posts), ...used("asks_month", t.asks)];
  return parts.length === 0 ? null : t.usage(parts);
}

function channelCell(info: KeyInfo): string | readonly string[] {
  if (info.channel_access === "all" || (info.channels ?? []).length <= 3) {
    return reachText(info.channel_access, info.channels);
  }
  return (info.channels ?? []).map((c) => c.name);
}

/** `GET /v1/key`: who the key belongs to, what it reaches and what it may do; then the CLI's version, as in `status`. */
async function whoami(rt: Runtime, out: Output, scope: Scope): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const key = await resolveKey(rt, apiUrl);
  if (key === null) throw new CliError("not_signed_in");
  const shown = keyInUse(rt, key.key, key.source);
  scope.key = shown;
  const info = await createApi(rt, apiUrl, key.key).getKey();
  if (out.json) {
    out.data(info);
    return ExitCode.Ok;
  }
  const s = out.out;
  const dot = ` ${s.sym("dot")} `;
  const rows: [string, string | readonly string[]][] = [
    [t.workspace, info.workspace?.name ?? "—"],
    [t.key, `${info.name}${dot}${maskedKey(s, { prefix: info.prefix, last4: info.last4 })}`],
    [t.storedIn, shown.from],
    [t.channels, channelCell(info)],
  ];
  if (info.mode !== undefined) rows.push([t.mode, info.mode === "test" ? t.modeTest : t.modeLive]);
  rows.push([t.can, info.scopes.map((name) => messages.scopes[name] ?? name).join(", ")]);
  const usage = usageText(info);
  if (usage !== null) rows.push([t.usageLabel, usage]);
  rows.push([
    messages.status.version,
    messages.status.versionLine(CLI_VERSION, rt.nodeVersion, `${rt.platform}-${rt.arch}`),
  ]);
  out.io.out(keyValues(rows, out.width));
  return ExitCode.Ok;
}

export const registerWhoami: RegisterCommand = (program, ctx) => {
  program
    .command("whoami")
    .description(messages.commands.whoami)
    .action(async (_opts: unknown, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => whoami(ctx.rt, out, scope));
    });
};
