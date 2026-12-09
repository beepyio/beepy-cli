import type { KeyInfo } from "@beepyio/sdk";
import { InvalidArgumentError, type Command } from "commander";
import { createApi } from "../core/api.js";
import { resolveApiUrl } from "../core/api-url.js";
import { isCi } from "../core/ci.js";
import { ApiError, CliError } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import { isApiKeyShape } from "../core/key-mask.js";
import { loadStoredKey, storeKey, type ResolvedKey, type Storage } from "../core/key-store.js";
import type { Runtime } from "../core/runtime.js";
import {
  authorizeUrl,
  createPkce,
  exchangeCode,
  machineName,
  matchCode,
  newState,
  SIGN_IN_TIMEOUT_MS,
  startLoopback,
} from "../core/sign-in.js";
import { messages } from "../i18n/index.js";
import type { Output } from "../ui/output.js";
import { browserPage } from "../ui/page.js";
import { clean } from "../ui/layout.js";
import { startSpinner } from "../ui/spinner.js";
import { runAction, type RegisterCommand, type Scope } from "./context.js";
import { keyInUse, maskedKey, reachText, storageText } from "./render.js";

const t = messages.login;

interface LoginOptions {
  readonly withKey?: boolean;
  readonly channel?: string;
  readonly new?: boolean;
  readonly browser: boolean;
}

function channelName(value: string): string {
  const name = value.trim();
  if (name.length < 1 || name.length > 60) throw new InvalidArgumentError(t.channelInvalid);
  return name;
}

/** One shape for `--json`, whether the key is new or was already there. */
interface LoginResult {
  readonly status: "signed_in" | "already_signed_in";
  readonly workspace: { readonly id: string; readonly name: string } | null;
  readonly channel_access: KeyInfo["channel_access"];
  readonly channels: readonly { readonly id: string; readonly name: string }[];
  readonly api_key_id: string;
  readonly scope: string;
  readonly key: { readonly prefix: string; readonly last4: string };
  readonly stored_in: Storage;
}

function resultFrom(status: LoginResult["status"], info: KeyInfo, storage: Storage): LoginResult {
  return {
    status,
    workspace:
      info.workspace === null ? null : { id: info.workspace.id, name: info.workspace.name },
    channel_access: info.channel_access,
    channels: info.channels ?? [],
    api_key_id: info.id,
    scope: info.scopes.join(" "),
    key: { prefix: info.prefix, last4: info.last4 },
    stored_in: storage,
  };
}

function printResult(out: Output, rt: Runtime, result: LoginResult, machine: string | null): void {
  if (out.json) {
    out.data(result);
    return;
  }
  const s = out.out;
  const reach = reachText(result.channel_access, result.channels);
  const where = `${clean(result.workspace?.name ?? "—")} ${s.paint("subtle", s.sym("arr"))} ${s.paint("accent", clean(reach))}`;
  const head = s.bold(result.status === "signed_in" ? t.signedIn : t.alreadySignedIn);
  const key = s.paint("subtle", `(${maskedKey(s, result.key)})`);
  out.line(`${s.paint("success", s.sym("ok"))} ${head} ${where} ${key}`);
  out.line(`  ${s.paint("muted", t.storedIn(storageText(rt, result.stored_in, "where")))}`);
  if (machine !== null) {
    out.line(`  ${s.paint("muted", t.next)}  ${s.paint("accent", t.nextCommand(machine))}`);
  } else out.line(`  ${s.paint("muted", t.again)} ${s.paint("accent", t.againCommand)}`);
}

/** Revokes the key this computer used before when it is replaced: nobody could reach it from here any more. */
async function revokePrevious(
  rt: Runtime,
  apiUrl: string,
  previous: ResolvedKey | null,
  newKeyId: string,
) {
  if (previous?.meta?.made_by_login !== true || previous.meta.key_id === newKeyId) return null;
  try {
    await createApi(rt, apiUrl, previous.key).revokeKey();
    return true;
  } catch (error) {
    return error instanceof ApiError && error.status === 401 ? null : false;
  }
}

function printAfter(out: Output, rt: Runtime, previousRevoked: boolean | null): void {
  if (out.json) return;
  const s = out.err;
  if (previousRevoked === true) out.hint(`${s.paint("success", s.sym("ok"))} ${t.previousRevoked}`);
  if (previousRevoked === false)
    out.hint(`${s.paint("warning", s.sym("warn"))} ${t.previousNotRevoked}`);
  if ((rt.env.BEEPY_API_KEY?.trim() ?? "") !== "")
    out.hint(`${s.paint("warning", s.sym("warn"))} ${t.envWins}`);
}

async function loginWithKey(
  rt: Runtime,
  out: Output,
  scope: Scope,
  apiUrl: string,
): Promise<ExitCode> {
  if (rt.stdinIsTTY) throw new CliError("key_stdin_required");
  const key = (await rt.readStdin()).trim();
  if (!isApiKeyShape(key)) throw new CliError("key_invalid_format");
  scope.key = keyInUse(rt, key, "stdin");
  const info = await createApi(rt, apiUrl, key).getKey();
  const previous = await loadStoredKey(rt, apiUrl);
  const storage = await storeKey(rt, apiUrl, key, { key_id: info.id, made_by_login: false });
  printResult(out, rt, resultFrom("signed_in", info, storage), machineName(rt.hostname));
  printAfter(out, rt, await revokePrevious(rt, apiUrl, previous, info.id));
  return ExitCode.Ok;
}

async function loginInBrowser(
  rt: Runtime,
  out: Output,
  scope: Scope,
  apiUrl: string,
  opts: LoginOptions,
  previous: ResolvedKey | null,
): Promise<ExitCode> {
  if (isCi(rt.env)) throw new CliError("login_needs_browser");
  const pkce = createPkce();
  const state = newState();
  const machine = machineName(rt.hostname);
  const loopback = await startLoopback({
    state,
    authorizeUrl: (redirectUri) =>
      authorizeUrl(apiUrl, {
        redirectUri,
        challenge: pkce.challenge,
        state,
        machineName: machine,
        channelName: opts.channel,
      }),
    pages: {
      done: browserPage(t.page.doneTitle, t.page.doneText),
      failed: browserPage(t.page.failedTitle, t.page.failedText),
    },
  });
  try {
    const s = out.err;
    if (opts.browser) await rt.openUrl(loopback.localUrl);
    out.hint(s.paint("muted", opts.browser ? t.opening : t.openManually));
    out.hint(`  ${s.link(loopback.localUrl)}`);
    out.hint();
    out.hint(
      `  ${s.paint("muted", t.matchingCode)}  ${s.paint("highlight", matchCode(pkce.challenge))}`,
    );
    out.hint(`  ${s.paint("muted", t.matchingHint)}`);
    out.hint();
    const spinner = startSpinner(
      out,
      s,
      s.paint("muted", t.waiting),
      `${t.waiting}${s.sym("ell")}`,
    );
    let code: string;
    try {
      code = await loopback.wait(SIGN_IN_TIMEOUT_MS);
    } finally {
      spinner.stop();
    }
    const answer = await exchangeCode(rt, apiUrl, {
      code,
      redirectUri: loopback.redirectUri,
      verifier: pkce.verifier,
    });
    const storage = await storeKey(rt, apiUrl, answer.access_token, {
      key_id: answer.api_key_id,
      made_by_login: true,
    });
    scope.key = keyInUse(rt, answer.access_token, storage);
    const info = await createApi(rt, apiUrl, answer.access_token).getKey();
    printResult(out, rt, resultFrom("signed_in", info, storage), machine);
    printAfter(out, rt, await revokePrevious(rt, apiUrl, previous, answer.api_key_id));
    return ExitCode.Ok;
  } finally {
    await loopback.close();
  }
}

async function login(
  rt: Runtime,
  out: Output,
  scope: Scope,
  opts: LoginOptions,
): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  if (opts.withKey === true) return loginWithKey(rt, out, scope, apiUrl);
  const stored = await loadStoredKey(rt, apiUrl);
  if (stored !== null && opts.new !== true) {
    scope.key = keyInUse(rt, stored.key, stored.source);
    try {
      const info = await createApi(rt, apiUrl, stored.key).getKey();
      printResult(
        out,
        rt,
        resultFrom("already_signed_in", info, stored.meta?.storage ?? "file"),
        null,
      );
      printAfter(out, rt, null);
      return ExitCode.Ok;
    } catch (error) {
      // A stored key the API no longer takes (revoked in the web panel) is simply replaced.
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
    scope.key = null;
  }
  const working = stored !== null && opts.new === true ? stored : null;
  return loginInBrowser(rt, out, scope, apiUrl, opts, working);
}

export const registerLogin: RegisterCommand = (program, ctx) => {
  program
    .command("login")
    .description(messages.commands.login)
    .option("--with-key", t.options.withKey)
    .option("--channel <name>", t.options.channel, channelName)
    .option("--new", t.options.new)
    .option("--no-browser", t.options.noBrowser)
    .action(async (opts: LoginOptions, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => login(ctx.rt, out, scope, opts));
    });
};
