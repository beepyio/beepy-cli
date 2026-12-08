import type { Command } from "commander";
import { apiHost, resolveApiUrl } from "../core/api-url.js";
import { createApi } from "../core/api.js";
import { ApiError } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import { forgetKey, loadStoredKey } from "../core/key-store.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import type { Output } from "../ui/output.js";
import { runAction, type RegisterCommand, type Scope } from "./context.js";
import { keyInUse, maskedKey, storageText } from "./render.js";

const t = messages.logout;

/** Revokes the key `beepy login` made (`POST /v1/key/revoke`), then forgets it. A pasted key is only forgotten. */
async function logout(rt: Runtime, out: Output, scope: Scope): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const envSet = (rt.env.BEEPY_API_KEY?.trim() ?? "") !== "";
  const stored = await loadStoredKey(rt, apiUrl);
  const s = out.out;
  if (stored === null) {
    if (out.json)
      out.data({ status: "not_signed_in", revoked: false, key: null, removed_from: null });
    else out.line(t.nothing(apiHost(apiUrl)));
  } else {
    const shown = keyInUse(rt, stored.key, stored.source);
    scope.key = shown;
    let revoked = false;
    if (stored.meta?.made_by_login === true) {
      try {
        await createApi(rt, apiUrl, stored.key).revokeKey();
        revoked = true;
      } catch (error) {
        // 401: the key is already revoked (web panel), so there is nothing left to end.
        if (!(error instanceof ApiError && error.status === 401)) throw error;
      }
    }
    await forgetKey(rt, apiUrl);
    if (out.json) {
      out.data({
        status: "signed_out",
        revoked,
        key: { prefix: shown.prefix, last4: shown.last4 },
        removed_from: stored.source,
      });
    } else {
      const key = maskedKey(s, shown);
      const where = storageText(rt, stored.source, "where");
      const made = stored.meta?.made_by_login === true;
      out.line(`${s.paint("success", s.sym("ok"))} ${t.signedOut}`);
      out.line(`  ${made ? t.revokedAndRemoved(key, where) : t.removedOnly(key, where)}`);
      if (!made) out.line(`  ${t.stillWorks}`);
    }
  }
  if (envSet && !out.json)
    out.hint(`${out.err.paint("warning", out.err.sym("warn"))} ${t.envStill}`);
  return ExitCode.Ok;
}

export const registerLogout: RegisterCommand = (program, ctx) => {
  program
    .command("logout")
    .description(messages.commands.logout)
    .action(async (_opts: unknown, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => logout(ctx.rt, out, scope));
    });
};
