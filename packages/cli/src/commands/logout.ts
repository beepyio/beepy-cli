// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Command } from "commander";
import { apiHost, mcpGoesWithApi, resolveApiUrl, resolveMcpUrl } from "../core/api-url.js";
import { endConnection } from "../core/mcp-end.js";
import { connectionProfiles } from "../core/mcp-store.js";
import { createApi } from "../core/api.js";
import { isKeyGone } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import { keyHint } from "../core/key-mask.js";
import { hostProfiles, type Profile, type Storage } from "../core/key-store.js";
import {
  FIRST_PROFILE,
  forgetProfile,
  profileKey,
  profileNames,
  requestedProfile,
  selectProfile,
} from "../core/profiles.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import type { Output } from "../ui/output.js";
import { runAction, type RegisterCommand, type Scope } from "./context.js";
import { keyInUse, maskedKey, storageText } from "./render.js";

const t = messages.logout;

/** What signing out of one profile did. */
export interface SignedOut {
  readonly name: string;
  readonly revoked: boolean;
  readonly madeByLogin: boolean;
  /** The key was no longer in the store, so nobody could be told to end it. */
  readonly keyMissing: boolean;
  readonly key: { readonly prefix: string; readonly last4: string };
  readonly removedFrom: Storage;
  /** The active profile after. */
  readonly active: string | null;
}

/** Revokes the key `beepy login` made (`POST /v1/key/revoke`), then forgets the profile. A pasted key is only forgotten. */
export async function signOut(
  rt: Runtime,
  scope: Scope,
  apiUrl: string,
  name: string,
  profile: Profile,
): Promise<SignedOut> {
  const key = await profileKey(rt, profile);
  let revoked = false;
  if (key !== null) {
    scope.key = keyInUse(rt, key, profile.storage, name);
    if (profile.made_by_login) {
      try {
        await createApi(rt, apiUrl, key).revokeKey();
        revoked = true;
      } catch (error) {
        // The key is already revoked (web dashboard), so there is nothing left to end. Any other end keeps the copy here:
        // it may be the only one, and the key may still work.
        if (!isKeyGone(error)) throw error;
      }
    }
  }
  const active = await forgetProfile(rt, apiUrl, name);
  const hint = key === null ? (profile.key ?? { prefix: "", last4: "" }) : keyHint(key);
  return {
    name,
    revoked,
    madeByLogin: profile.made_by_login,
    keyMissing: key === null,
    key: hint,
    removedFrom: profile.storage,
    active,
  };
}

/** A `beepy mcp` connection that went with its profile; `revoked` is false when the server could not be told. */
export interface EndedMcp {
  readonly profile: string;
  readonly revoked: boolean;
}

export interface McpSignOut {
  readonly ended: readonly EndedMcp[];
  /** Profiles whose connection stays: it is with another server than the one signed out of. */
  readonly left: readonly string[];
}

/** Ends the `beepy mcp` connections kept under these profile names: signed out means no agent acts for them any more. */
export async function endMcp(rt: Runtime, names: readonly string[]): Promise<McpSignOut> {
  const mcpUrl = resolveMcpUrl(rt.env);
  const kept = (await connectionProfiles(rt, mcpUrl)).filter((name) => names.includes(name));
  if (!mcpGoesWithApi(rt.env)) return { ended: [], left: kept };
  const ended: EndedMcp[] = [];
  for (const profile of kept) {
    const one = await endConnection(rt, mcpUrl, profile);
    if (one !== null) ended.push({ profile, revoked: one.revoked });
  }
  return { ended, left: [] };
}

/** The connections in a command's JSON: the field is there only when one was ended. */
export const mcpJson = ({ ended }: McpSignOut) =>
  ended.length === 0 ? {} : { mcp_connections: ended };

export function printMcpSignOut(out: Output, { ended, left }: McpSignOut): void {
  if (out.json) return;
  for (const profile of left) out.hint(out.err.paint("muted", t.mcpLeft(profile)));
  for (const { profile, revoked } of ended) {
    if (revoked) out.line(`  ${t.mcpEnded(profile)}`);
    else out.hint(`${out.err.paint("warning", out.err.sym("warn"))} ${t.mcpRemoved(profile)}`);
  }
}

const asJson = (done: SignedOut) => ({
  profile: done.name,
  revoked: done.revoked,
  key: done.key,
  removed_from: done.removedFrom,
});

function printSignedOut(out: Output, rt: Runtime, done: SignedOut, many: boolean): void {
  const s = out.out;
  const key = maskedKey(s, done.key);
  const where = storageText(rt, done.removedFrom, "where");
  out.line(`${s.paint("success", s.sym("ok"))} ${many ? t.profileGone(done.name) : t.signedOut}`);
  const text = !done.madeByLogin
    ? t.removedOnly
    : done.revoked
      ? t.revokedAndRemoved
      : done.keyMissing
        ? t.notFound
        : t.goneAndRemoved;
  out.line(`  ${text(key, where)}`);
  if (!done.madeByLogin) out.line(`  ${t.stillWorks}`);
}

/** After the active profile went: the one left is used now, or the person picks one of several. */
export function printNextActive(
  out: Output,
  before: string | null,
  after: string | null,
  left: number,
) {
  if (out.json || before === after) return;
  if (after !== null) out.hint(out.err.paint("muted", t.nowUsing(after)));
  else if (left > 1) out.hint(out.err.paint("muted", t.chooseNext));
}

async function logout(
  rt: Runtime,
  out: Output,
  scope: Scope,
  o: { readonly all?: boolean },
): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const envSet = (rt.env.BEEPY_API_KEY?.trim() ?? "") !== "";
  const host = await hostProfiles(rt, apiUrl);
  let mcp: McpSignOut;
  if (o.all === true) {
    const done: SignedOut[] = [];
    for (const name of profileNames(host)) {
      const profile = host.profiles[name];
      if (profile !== undefined) done.push(await signOut(rt, scope, apiUrl, name, profile));
    }
    mcp = await endMcp(rt, await connectionProfiles(rt, resolveMcpUrl(rt.env)));
    if (out.json)
      out.data({
        status: done.length === 0 ? "not_signed_in" : "signed_out",
        profiles: done.map(asJson),
        ...mcpJson(mcp),
      });
    else if (done.length === 0) out.line(t.nothing(apiHost(apiUrl)));
    else for (const d of done) printSignedOut(out, rt, d, true);
  } else {
    const selected = selectProfile(host, requestedProfile(rt, scope.profile), apiHost(apiUrl));
    if (selected === null) {
      // `beepy mcp` works without a sign-in and keeps its connection under the first profile's name then.
      mcp = await endMcp(rt, [FIRST_PROFILE]);
      if (out.json)
        out.data({
          status: "not_signed_in",
          revoked: false,
          key: null,
          removed_from: null,
          ...mcpJson(mcp),
        });
      else out.line(t.nothing(apiHost(apiUrl)));
    } else {
      const done = await signOut(rt, scope, apiUrl, selected.name, selected.profile);
      mcp = await endMcp(rt, [done.name]);
      const left = Object.keys(host.profiles).length - 1;
      if (out.json)
        out.data({
          status: "signed_out",
          ...asJson(done),
          active: done.active,
          ...mcpJson(mcp),
        });
      else printSignedOut(out, rt, done, left > 0);
      printNextActive(out, host.active, done.active, left);
    }
  }
  printMcpSignOut(out, mcp);
  if (envSet && !out.json)
    out.hint(`${out.err.paint("warning", out.err.sym("warn"))} ${t.envStill}`);
  return ExitCode.Ok;
}

export const registerLogout: RegisterCommand = (program, ctx) => {
  program
    .command("logout")
    .description(messages.commands.logout)
    .option("--all", t.all)
    .action(async (opts: { all?: boolean }, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => logout(ctx.rt, out, scope, opts));
    });
};
