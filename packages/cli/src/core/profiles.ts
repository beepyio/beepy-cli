// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { KeyInfo } from "@beepyio/sdk";
import { CliError } from "./errors.js";
import { isApiKeyShape } from "./key-mask.js";
import {
  type ChannelRef,
  type IdentityIds,
  deleteSecret,
  getSecret,
  hostProfiles,
  isProfileName,
  putSecret,
  secureFileKey,
  updateHost,
  type HostProfiles,
  type Identity,
  type KeySource,
  type Profile,
  type Storage,
} from "./key-store.js";
import type { Runtime } from "./runtime.js";

const NAME_MAX = 32;
export const FIRST_PROFILE = "default";

/** How a profile was picked: `--profile`, `BEEPY_PROFILE`, the active one, or the only one there is. */
export type ProfileSource = "option" | "env" | "active" | "only";

export interface Requested {
  readonly name: string;
  readonly source: "option" | "env";
}

export interface Selected {
  readonly name: string;
  readonly profile: Profile;
  readonly source: ProfileSource;
}

/** The key a command uses, and the profile it came from (none for `BEEPY_API_KEY`). */
export interface ResolvedKey {
  readonly key: string;
  readonly source: KeySource;
  readonly profile: Selected | null;
  /** How many profiles this API address has (the result line names the profile when there are several). */
  readonly profileCount: number;
}

/** What a command passes in: its `--profile`, and where a warning goes. */
export interface ProfileChoice {
  readonly profile?: string | undefined;
  readonly warn?: (text: "env_key_wins", requested: Requested) => void;
}

export function checkProfileName(name: string): string {
  if (!isProfileName(name)) throw new CliError("profile_name_invalid", name);
  return name;
}

/** `--profile` first, then `BEEPY_PROFILE`; both are checked for a valid name. */
export function requestedProfile(rt: Runtime, option: string | undefined): Requested | null {
  if (option !== undefined) return { name: checkProfileName(option), source: "option" };
  const fromEnv = rt.env.BEEPY_PROFILE?.trim() ?? "";
  return fromEnv === "" ? null : { name: checkProfileName(fromEnv), source: "env" };
}

export const profileNames = (host: HostProfiles): string[] => Object.keys(host.profiles).sort();

/**
 * The profile commands use on one API address: the requested one, else the active one, else the only one. A requested
 * name that is not there, or several profiles with none active, is an error; it never falls back to another profile.
 */
export function selectProfile(
  host: HostProfiles,
  requested: Requested | null,
  apiHost: string,
): Selected | null {
  if (requested !== null) {
    const profile = host.profiles[requested.name];
    if (profile === undefined) {
      throw new CliError(
        "profile_not_found",
        `"${requested.name}" on ${apiHost}`,
        profileNames(host),
      );
    }
    return { name: requested.name, profile, source: requested.source };
  }
  const names = profileNames(host);
  if (host.active !== null) {
    const profile = host.profiles[host.active];
    if (profile !== undefined) return { name: host.active, profile, source: "active" };
  }
  if (names.length === 0) return null;
  const [only] = names;
  if (names.length === 1 && only !== undefined) {
    const profile = host.profiles[only];
    if (profile !== undefined) return { name: only, profile, source: "only" };
  }
  throw new CliError("profile_not_chosen", undefined, names);
}

/**
 * `BEEPY_API_KEY` first (no profile), then the selected profile's stored key. A `BEEPY_API_KEY` that is not a Beepy key
 * (two lines, a cut or another service's secret) is refused here, before it can reach a request or a message.
 */
export async function resolveKey(
  rt: Runtime,
  apiUrl: string,
  choice: ProfileChoice = {},
): Promise<ResolvedKey | null> {
  const requested = requestedProfile(rt, choice.profile);
  const host = await hostProfiles(rt, apiUrl);
  const profileCount = Object.keys(host.profiles).length;
  const fromEnv = rt.env.BEEPY_API_KEY?.trim() ?? "";
  if (fromEnv !== "") {
    if (requested !== null) choice.warn?.("env_key_wins", requested);
    if (!isApiKeyShape(fromEnv)) throw new CliError("env_key_invalid");
    return { key: fromEnv, source: "env", profile: null, profileCount };
  }
  const selected = selectProfile(host, requested, new URL(apiUrl).host);
  if (selected === null) return null;
  const key = await getSecret(rt, selected.profile.secret_ref, selected.profile.storage);
  if (key === null) return null;
  const moved = await moveFileKey(rt, apiUrl, selected, key);
  return { key, source: moved.profile.storage, profile: moved, profileCount };
}

/**
 * Windows: a key found in the file goes to the Credential Manager on first use — the key first, then `config.json`
 * names the new place, then the key leaves the file. Any failure leaves the key in the file, where it still works.
 */
async function moveFileKey(
  rt: Runtime,
  apiUrl: string,
  selected: Selected,
  key: string,
): Promise<Selected> {
  const { profile } = selected;
  if (profile.storage !== "file") return selected;
  const storage = await secureFileKey(rt, profile.secret_ref, key);
  if (storage === null) return selected;
  try {
    let pointed = false;
    await updateHost(rt, apiUrl, (host) => {
      const now = host.profiles[selected.name];
      if (now?.secret_ref !== profile.secret_ref || now.storage !== "file") return host;
      pointed = true;
      return { ...host, profiles: { ...host.profiles, [selected.name]: { ...now, storage } } };
    });
    if (!(pointed as boolean)) return selected;
  } catch {
    return selected;
  }
  await deleteSecret(rt, profile.secret_ref, "file").catch(() => undefined);
  return { ...selected, profile: { ...profile, storage } };
}

/** The key a profile keeps, or null when it is gone from the store. */
export async function profileKey(rt: Runtime, profile: Profile): Promise<string | null> {
  return getSecret(rt, profile.secret_ref, profile.storage);
}

/** Who a key belongs to, from `GET /v1/key`: its maker (the e-mail only on `beepy login` keys) and its workspace. */
export function identityOf(info: KeyInfo): Identity {
  return {
    account_id: info.maker?.id ?? null,
    email: info.maker?.email ?? null,
    workspace_id: info.workspace?.id ?? null,
    workspace_slug: null,
    workspace_name: info.workspace?.name ?? null,
  };
}

/** Same API address is given; same workspace, and the same account when both sides know it. */
export function sameIdentity(a: IdentityIds | null, b: IdentityIds): boolean {
  if (a === null) return false;
  if (a.workspace_id === null || a.workspace_id !== b.workspace_id) return false;
  return a.account_id === null || b.account_id === null || a.account_id === b.account_id;
}

/** A workspace name as a profile name: `Hugsy` → `hugsy`. */
export function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, NAME_MAX)
    .replace(/-+$/, "");
  return slug === "" ? "workspace" : slug;
}

/**
 * `default` first; then the workspace slug; taken → `<slug>-<e-mail local part>`; still taken → `-2`, `-3` … A slug from
 * the server that is not a valid profile name is made into one first.
 */
export function autoName(host: HostProfiles, identity: Identity): string {
  const taken = (name: string) => !isProfileName(name) || Object.hasOwn(host.profiles, name);
  if (Object.keys(host.profiles).length === 0) return FIRST_PROFILE;
  const slug = identity.workspace_slug;
  const base =
    slug !== null && isProfileName(slug)
      ? slug
      : slugify(identity.workspace_name ?? slug ?? "workspace");
  const tries = [base];
  const local = identity.email?.split("@")[0];
  if (local !== undefined && local !== "") tries.push(`${base}-${slugify(local)}`);
  for (const name of tries.map((n) => n.slice(0, NAME_MAX))) {
    if (!taken(name)) return name;
  }
  const last = tries.at(-1) ?? base;
  for (let n = 2; ; n += 1) {
    const suffix = `-${String(n)}`;
    const name = `${last.slice(0, NAME_MAX - suffix.length)}${suffix}`;
    if (!taken(name)) return name;
  }
}

export interface NewKey {
  readonly key: string;
  readonly key_id: string;
  readonly made_by_login: boolean;
  readonly hint: { readonly prefix: string; readonly last4: string };
  readonly identity: Identity;
}

/**
 * Stores a key as profile `name` (new, or replacing that profile's key): the secret first under its own name, then
 * `config.json`, then the old secret goes. A crash never leaves a profile pointing at another profile's key.
 */
export async function saveProfile(
  rt: Runtime,
  apiUrl: string,
  name: string,
  k: NewKey,
  o: { readonly activate: boolean },
): Promise<{
  readonly storage: Storage;
  readonly fellBackFrom: Storage | null;
  readonly previous: Profile | null;
}> {
  const ref = `${apiUrl}#${k.key_id}`;
  const { storage, fellBackFrom } = await putSecret(rt, ref, k.key);
  const now = new Date().toISOString();
  let previous: Profile | null = null;
  await updateHost(rt, apiUrl, (host) => {
    previous = host.profiles[name] ?? null;
    const profile: Profile = {
      secret_ref: ref,
      storage,
      key_id: k.key_id,
      made_by_login: k.made_by_login,
      key: k.hint,
      identity: k.identity,
      channel: previous?.channel ?? null,
      saved_at: now,
      checked_at: now,
    };
    return {
      active: o.activate || host.active === null ? name : host.active,
      profiles: { ...host.profiles, [name]: profile },
    };
  });
  const old = previous as Profile | null;
  if (old !== null && old.secret_ref !== ref) await deleteSecret(rt, old.secret_ref, old.storage);
  return { storage, fellBackFrom, previous: old };
}

/** Keeps what `GET /v1/key` said about a profile's key, so `profiles` can show it without a call. */
export async function rememberIdentity(
  rt: Runtime,
  apiUrl: string,
  name: string,
  info: KeyInfo,
): Promise<void> {
  await updateHost(rt, apiUrl, (host) => {
    const profile = host.profiles[name];
    if (profile === undefined) return host;
    const known = identityOf(info);
    const identity: Identity = {
      ...known,
      account_id: known.account_id ?? profile.identity?.account_id ?? null,
      email: known.email ?? profile.identity?.email ?? null,
      workspace_slug: known.workspace_slug ?? profile.identity?.workspace_slug ?? null,
    };
    const updated: Profile = {
      ...profile,
      key: { prefix: info.prefix, last4: info.last4 },
      identity,
      checked_at: new Date().toISOString(),
    };
    return { ...host, profiles: { ...host.profiles, [name]: updated } };
  });
}

/**
 * Forgets a profile and its stored key. When it was the active one: the only one left becomes active, else none is.
 * Returns the active profile after.
 */
export async function forgetProfile(
  rt: Runtime,
  apiUrl: string,
  name: string,
): Promise<string | null> {
  let gone: Profile | null = null;
  const host = await updateHost(rt, apiUrl, (h) => {
    gone = h.profiles[name] ?? null;
    const profiles = Object.fromEntries(Object.entries(h.profiles).filter(([n]) => n !== name));
    const left = Object.keys(profiles);
    let active = h.active === name ? null : h.active;
    if (active === null && left.length === 1) active = left[0] ?? null;
    return { active, profiles };
  });
  const old = gone as Profile | null;
  if (old !== null) await deleteSecret(rt, old.secret_ref, old.storage);
  return host.active;
}

/** Keeps a default channel for one profile on this computer (`null` clears it); the key on the server is unchanged. */
export async function setLocalChannel(
  rt: Runtime,
  apiUrl: string,
  name: string,
  channel: ChannelRef | null,
): Promise<void> {
  await updateHost(rt, apiUrl, (host) => {
    const profile = host.profiles[name];
    if (profile === undefined) return host;
    return { ...host, profiles: { ...host.profiles, [name]: { ...profile, channel } } };
  });
}
