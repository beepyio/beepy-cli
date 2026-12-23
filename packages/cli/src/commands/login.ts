// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { KeyInfo } from "@beepyio/sdk";
import { InvalidArgumentError, type Command } from "commander";
import { createApi } from "../core/api.js";
import { resolveApiUrl } from "../core/api-url.js";
import { isCi } from "../core/ci.js";
import { ApiError, CliError, isKeyGone } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import { isApiKeyShape, keyHint } from "../core/key-mask.js";
import { hostProfiles, type HostProfiles, type Identity, type Storage } from "../core/key-store.js";
import {
  autoName,
  identityOf,
  profileKey,
  rememberIdentity,
  requestedProfile,
  sameIdentity,
  saveProfile,
  setLocalChannel,
  type Requested,
  type Selected,
} from "../core/profiles.js";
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
  readonly newChannel?: string;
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
  readonly profile: { readonly name: string; readonly active: boolean; readonly replaced: boolean };
  readonly account: { readonly id: string; readonly email: string | null } | null;
  readonly workspace: { readonly id: string; readonly name: string } | null;
  readonly channel_access: KeyInfo["channel_access"];
  readonly channels: readonly { readonly id: string; readonly name: string }[];
  readonly api_key_id: string;
  readonly scope: string;
  readonly key: { readonly prefix: string; readonly last4: string };
  readonly stored_in: Storage;
}

function resultFrom(
  status: LoginResult["status"],
  info: KeyInfo,
  storage: Storage,
  profile: LoginResult["profile"],
): LoginResult {
  return {
    status,
    profile,
    account:
      info.maker === null || info.maker === undefined
        ? null
        : { id: info.maker.id, email: info.maker.email },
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

/** What happens after the sign-in, said on stderr under the result. */
interface After {
  readonly machine: string | null;
  readonly previousRevoked: boolean | null;
  /** The default channel kept on this computer, cleared because the new key does not reach it. */
  readonly defaultCleared?: string | null;
  readonly nowActive: boolean;
  readonly renameFrom: string | null;
  readonly requested: string | null;
}

function printResult(out: Output, rt: Runtime, result: LoginResult, after: After): void {
  if (out.json) {
    out.data(result);
    return;
  }
  const s = out.out;
  const reach = reachText(result.channel_access, result.channels);
  const email = result.account?.email ?? null;
  const workspace = clean(result.workspace?.name ?? "—");
  const whoIn = email === null ? workspace : `${clean(email)} ${s.sym("dot")} ${workspace}`;
  const lead =
    result.status === "already_signed_in"
      ? t.alreadySignedIn
      : result.profile.replaced
        ? t.signedInAgain
        : t.signedIn;
  const tagText = t.profileTag(result.profile.name);
  const rest = `${s.paint("subtle", s.sym("arr"))} ${s.paint("accent", clean(reach))} ${s.paint("subtle", tagText)}`;
  const first = `${s.paint("success", s.sym("ok"))} ${s.bold(lead)} ${whoIn}`;
  // A long e-mail would wrap the line: the channel and the profile go on the next line instead.
  const plainLength = [s.sym("ok"), lead, whoIn, s.sym("arr"), clean(reach), tagText].join(
    " ",
  ).length;
  if (plainLength <= out.width) out.line(`${first} ${rest}`);
  else {
    out.line(first);
    out.line(`  ${rest}`);
  }
  const stored = t.storedIn(maskedKey(s, result.key), storageText(rt, result.stored_in, "where"));
  out.line(`  ${s.paint("muted", stored)}`);
  if (after.nowActive) out.line(`  ${s.paint("muted", t.nowUsing(result.profile.name))}`);
  if (after.machine !== null) {
    out.line(`  ${s.paint("muted", t.next)}  ${s.paint("accent", t.nextCommand(after.machine))}`);
  } else {
    out.line(`  ${s.paint("muted", t.addAnother)} ${s.paint("accent", t.addAnotherCommand)}`);
  }
}

function printAfter(out: Output, rt: Runtime, profile: string, after: After): void {
  if (out.json) return;
  const s = out.err;
  if (after.previousRevoked === true)
    out.hint(`${s.paint("success", s.sym("ok"))} ${t.previousOfProfileRevoked(profile)}`);
  if (after.previousRevoked === false)
    out.hint(`${s.paint("warning", s.sym("warn"))} ${t.previousNotRevoked}`);
  if (after.defaultCleared !== undefined && after.defaultCleared !== null)
    out.hint(
      `${s.paint("warning", s.sym("warn"))} ${t.defaultCleared(clean(after.defaultCleared))}`,
    );
  if (after.renameFrom !== null && after.requested !== null)
    out.hint(s.paint("muted", t.renameHint(after.renameFrom, after.requested)));
  if ((rt.env.BEEPY_API_KEY?.trim() ?? "") !== "")
    out.hint(`${s.paint("warning", s.sym("warn"))} ${t.envWins}`);
}

/** Revokes a key with itself. `true` done, `null` it was already gone, `false` it could not be revoked. */
async function revokeWith(rt: Runtime, apiUrl: string, key: string): Promise<boolean | null> {
  try {
    await createApi(rt, apiUrl, key).revokeKey();
    return true;
  } catch (error) {
    return isKeyGone(error) ? null : false;
  }
}

/** The profile `login` signs in again when nothing new is asked: the requested one, else the active or only one. */
function loginTarget(host: HostProfiles, requested: Requested | null): Selected | null {
  if (requested !== null) {
    const profile = host.profiles[requested.name];
    return profile === undefined
      ? null
      : { name: requested.name, profile, source: requested.source };
  }
  const names = Object.keys(host.profiles);
  const name = host.active ?? (names.length === 1 ? (names[0] ?? null) : null);
  const profile = name === null ? undefined : host.profiles[name];
  return name === null || profile === undefined ? null : { name, profile, source: "active" };
}

/** Profiles carried over from the first layout do not know whose they are yet: ask the API with their own keys. */
async function learnIdentities(rt: Runtime, apiUrl: string): Promise<HostProfiles> {
  const host = await hostProfiles(rt, apiUrl);
  let changed = false;
  for (const [name, profile] of Object.entries(host.profiles)) {
    if (profile.identity !== null) continue;
    const key = await profileKey(rt, profile);
    if (key === null) continue;
    try {
      await rememberIdentity(rt, apiUrl, name, await createApi(rt, apiUrl, key).getKey());
      changed = true;
    } catch (error) {
      // A key the API refuses keeps an unknown identity; it is replaced only when it is the profile asked for.
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
  }
  return changed ? hostProfiles(rt, apiUrl) : host;
}

type Decision =
  | { readonly kind: "replace"; readonly name: string; readonly renameFrom: string | null }
  | { readonly kind: "new"; readonly name: string; readonly activate: boolean }
  | { readonly kind: "refuse"; readonly name: string; readonly has: Identity | null };

/** Same identity → that profile gets the new key; a named profile of someone else is refused; else a new profile. */
function decide(
  host: HostProfiles,
  requested: Requested | null,
  target: Selected | null,
  identity: Identity,
): Decision {
  const match = Object.entries(host.profiles).find(([, p]) => sameIdentity(p.identity, identity));
  if (requested !== null) {
    const named = host.profiles[requested.name];
    if (named !== undefined) {
      if (named.identity === null || sameIdentity(named.identity, identity))
        return { kind: "replace", name: requested.name, renameFrom: null };
      return { kind: "refuse", name: requested.name, has: named.identity };
    }
    if (match !== undefined) return { kind: "replace", name: match[0], renameFrom: match[0] };
    return { kind: "new", name: requested.name, activate: false };
  }
  if (match !== undefined) return { kind: "replace", name: match[0], renameFrom: null };
  if (target?.profile.identity === null)
    return { kind: "replace", name: target.name, renameFrom: null };
  return { kind: "new", name: autoName(host, identity), activate: true };
}

const who = (identity: Identity | null): string =>
  [identity?.email, identity?.workspace_name]
    .filter((x): x is string => x !== null && x !== undefined)
    .map(clean)
    .join(" · ") || "—";

interface FreshKey {
  readonly key: string;
  readonly keyId: string;
  readonly madeByLogin: boolean;
  readonly machine: string | null;
}

/** Reads the new key's identity, decides which profile it is, stores it and revokes the key it replaced. */
async function keep(
  rt: Runtime,
  out: Output,
  scope: Scope,
  apiUrl: string,
  requested: Requested | null,
  target: Selected | null,
  fresh: FreshKey,
): Promise<ExitCode> {
  let info: KeyInfo;
  try {
    info = await createApi(rt, apiUrl, fresh.key).getKey();
  } catch (error) {
    if (fresh.madeByLogin && (await revokeWith(rt, apiUrl, fresh.key)) === false)
      scope.after = { lines: [messages.errors.newKeyLeft] };
    throw error;
  }
  const identity = identityOf(info);
  const host = await learnIdentities(rt, apiUrl);
  const decision = decide(host, requested, target, identity);
  if (decision.kind === "refuse") {
    const e = messages.errors;
    // `null`: it no longer works. A key the person gave (`--with-key`) is theirs and is left alone.
    const left = fresh.madeByLogin && (await revokeWith(rt, apiUrl, fresh.key)) === false;
    const revoked = fresh.madeByLogin && !left;
    scope.after = {
      lines: [...(left ? [e.newKeyLeft] : []), revoked ? e.mismatchAfter : e.mismatchKeyLeft],
    };
    throw new CliError(
      "profile_identity_mismatch",
      messages.errors.mismatch(decision.name, who(decision.has), who(identity)),
    );
  }
  const before = host.profiles[decision.name];
  const previousKey = before === undefined ? null : await profileKey(rt, before);
  out.hint(out.err.paint("muted", `${t.saving}${out.err.sym("ell")}`));
  const saved = await saveProfile(
    rt,
    apiUrl,
    decision.name,
    {
      key: fresh.key,
      key_id: fresh.keyId,
      made_by_login: fresh.madeByLogin,
      hint: keyHint(fresh.key),
      identity,
    },
    { activate: decision.kind === "new" && decision.activate },
  );
  if (saved.fellBackFrom !== null) {
    out.hint(
      `${out.err.paint("warning", out.err.sym("warn"))} ${t.savedToFile(
        storageText(rt, saved.fellBackFrom, "name"),
        storageText(rt, "file", "name"),
        rt.platform !== "win32",
      )}`,
    );
  }
  scope.key = keyInUse(rt, fresh.key, saved.storage, decision.name);
  const after = await hostProfiles(rt, apiUrl);
  const replaced = decision.kind === "replace";
  const previousRevoked =
    previousKey !== null && before?.made_by_login === true && before.key_id !== fresh.keyId
      ? await revokeWith(rt, apiUrl, previousKey)
      : null;
  const kept = after.profiles[decision.name]?.channel ?? null;
  const reached = info.reached_channels;
  const fullList = reached !== undefined && (info.reached_count ?? 0) <= reached.length;
  const defaultGone = kept !== null && fullList && !reached.some((c) => c.id === kept.id);
  if (defaultGone) await setLocalChannel(rt, apiUrl, decision.name, null);
  const isActive = after.active === decision.name;
  const result = resultFrom("signed_in", info, saved.storage, {
    name: decision.name,
    active: isActive,
    replaced,
  });
  const notes: After = {
    machine: fresh.machine,
    previousRevoked,
    defaultCleared: defaultGone ? kept.name : null,
    nowActive: isActive && host.active !== decision.name && Object.keys(after.profiles).length > 1,
    renameFrom: decision.kind === "replace" ? decision.renameFrom : null,
    requested: requested?.name ?? null,
  };
  printResult(out, rt, result, notes);
  printAfter(out, rt, decision.name, notes);
  return ExitCode.Ok;
}

async function loginWithKey(
  rt: Runtime,
  out: Output,
  scope: Scope,
  apiUrl: string,
  requested: Requested | null,
  target: Selected | null,
): Promise<ExitCode> {
  if (rt.stdinIsTTY) throw new CliError("key_stdin_required");
  const key = (await rt.readStdin()).trim();
  if (!isApiKeyShape(key)) throw new CliError("key_invalid_format");
  scope.key = keyInUse(rt, key, "stdin");
  const info = await createApi(rt, apiUrl, key).getKey();
  return keep(rt, out, scope, apiUrl, requested, target, {
    key,
    keyId: info.id,
    madeByLogin: false,
    machine: machineName(rt.hostname),
  });
}

async function loginInBrowser(
  rt: Runtime,
  out: Output,
  scope: Scope,
  apiUrl: string,
  opts: LoginOptions,
  requested: Requested | null,
  target: Selected | null,
  hasProfiles: boolean,
): Promise<ExitCode> {
  if (isCi(rt.env)) throw new CliError("login_needs_browser");
  // The consent preselects the channels of the key being replaced; a plain `--new` adds a profile, so it sends none.
  const again = target !== null && (opts.new !== true || requested !== null);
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
        channelName: opts.newChannel,
        previousKeyId: again ? target.profile.key_id : undefined,
        selectAccount: hasProfiles,
      }),
    pages: {
      done: browserPage("done", t.page.doneTitle, t.page.doneText),
      failed: browserPage("failed", t.page.failedTitle, t.page.failedText),
      used: browserPage("failed", t.page.usedTitle, t.page.failedText),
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
    return await keep(rt, out, scope, apiUrl, requested, target, {
      key: answer.access_token,
      keyId: answer.api_key_id,
      madeByLogin: true,
      machine,
    });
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
  const requested = requestedProfile(rt, scope.profile);
  const host = await hostProfiles(rt, apiUrl);
  const target = loginTarget(host, requested);
  if (opts.withKey === true) return loginWithKey(rt, out, scope, apiUrl, requested, target);
  const stored = target === null ? null : await profileKey(rt, target.profile);
  if (target !== null && stored !== null && opts.new !== true) {
    scope.key = keyInUse(rt, stored, target.profile.storage, target.name);
    try {
      const info = await createApi(rt, apiUrl, stored).getKey();
      await rememberIdentity(rt, apiUrl, target.name, info);
      const profile = { name: target.name, active: host.active === target.name, replaced: false };
      const notes: After = {
        machine: null,
        previousRevoked: null,
        nowActive: false,
        renameFrom: null,
        requested: null,
      };
      printResult(
        out,
        rt,
        resultFrom("already_signed_in", info, target.profile.storage, profile),
        notes,
      );
      printAfter(out, rt, target.name, notes);
      return ExitCode.Ok;
    } catch (error) {
      // A stored key the API no longer takes (revoked in the web dashboard) is replaced through the browser.
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
    scope.key = null;
  }
  const hasProfiles = Object.keys(host.profiles).length > 0;
  return loginInBrowser(rt, out, scope, apiUrl, opts, requested, target, hasProfiles);
}

export const registerLogin: RegisterCommand = (program, ctx) => {
  program
    .command("login")
    .description(messages.commands.login)
    .option("--with-key", t.options.withKey)
    .option("--new", t.options.new)
    .option("--new-channel <name>", t.options.newChannel, channelName)
    .option("--no-browser", t.options.noBrowser)
    .addHelpText("after", t.examples)
    .action(async (opts: LoginOptions, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => login(ctx.rt, out, scope, opts));
    });
};
