// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CliError } from "./errors.js";
import type { Runtime } from "./runtime.js";
import {
  CREDENTIAL_NOT_FOUND,
  credentialArgs,
  credentialTarget,
  powershellPath,
  restrictToOwner,
} from "./windows-store.js";

/**
 * Where a key lives: the OS keychain (macOS), the Secret Service keyring (Linux), the Credential Manager (Windows), or a
 * file only its owner can read.
 */
export type Storage = "keychain" | "keyring" | "credential_manager" | "file";
export type KeySource = Storage | "env";

/** Who a stored key belongs to, as `GET /v1/key` said when it was last read. Any field may be unknown (`null`). */
export interface Identity {
  readonly account_id: string | null;
  readonly email: string | null;
  readonly workspace_id: string | null;
  readonly workspace_slug: string | null;
  readonly workspace_name: string | null;
}

/** The two ids that tell one identity from another. */
export type IdentityIds = Pick<Identity, "account_id" | "workspace_id">;

export interface ChannelRef {
  readonly id: string;
  readonly name: string;
}

/** One stored key on this computer and what the CLI knows about it (never the key itself). */
export interface Profile {
  /** The keychain / keyring account name, or the `credentials.json` entry, that holds the key. */
  readonly secret_ref: string;
  readonly storage: Storage;
  readonly key_id: string;
  /** True when `beepy login` made the key through the browser; `logout` then revokes it. */
  readonly made_by_login: boolean;
  readonly key: { readonly prefix: string; readonly last4: string } | null;
  /** `null` until the key was read once (a profile carried over from the first file layout). */
  readonly identity: Identity | null;
  /** The default channel kept on this computer for this profile, or `null`. */
  readonly channel: ChannelRef | null;
  readonly saved_at: string | null;
  readonly checked_at: string | null;
}

/** The profiles of one API address and the one commands use when nothing else picks one. */
export interface HostProfiles {
  readonly active: string | null;
  readonly profiles: Readonly<Record<string, Profile>>;
}

export interface Config {
  readonly version: 2;
  readonly hosts: Readonly<Record<string, HostProfiles>>;
}

export const EMPTY_HOST: HostProfiles = { active: null, profiles: {} };
const CONFIG = "config.json";
const KEY_FILE = "credentials.json";
const CONFIG_VERSION = 2;

const SERVICE = "beepy-cli";
const LABEL = "Beepy CLI";

/** The folder the person named in `BEEPY_CONFIG_DIR`, or null: then it is Beepy's own default folder. */
function namedDir(rt: Runtime): string | null {
  const named = rt.env.BEEPY_CONFIG_DIR?.trim() ?? "";
  return named === "" ? null : named;
}

/** `BEEPY_CONFIG_DIR`, else `%APPDATA%\beepy` on Windows, else `$XDG_CONFIG_HOME/beepy` or `~/.config/beepy`. */
export function configDir(rt: Runtime): string {
  const named = namedDir(rt);
  if (named !== null) return named;
  if (rt.platform === "win32") {
    return join(rt.env.APPDATA ?? join(rt.homedir, "AppData", "Roaming"), "beepy");
  }
  const xdg = rt.env.XDG_CONFIG_HOME?.trim();
  return join(xdg !== undefined && xdg !== "" ? xdg : join(rt.homedir, ".config"), "beepy");
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** A failed write of the settings or a key as the CLI error it shows; a CLI error of its own (an unsafe folder) stays. */
export function storeFailed(error: unknown): CliError {
  if (error instanceof CliError) return error;
  return new CliError("key_store_failed", error instanceof Error ? error.message : String(error));
}

/** The user ID of this process on POSIX systems; null on Windows, where modes and owners do not apply. */
function ownUid(rt: Runtime): number | null {
  return rt.platform === "win32" || typeof process.getuid !== "function" ? null : process.getuid();
}

/**
 * The config folder is the person's own (POSIX). One that every user may write (a shared folder such as `/tmp` set as
 * `BEEPY_CONFIG_DIR`), or one of another user that a group may write, is refused, never changed: whoever can write
 * there can swap the settings or the stored key, and the folder is probably shared on purpose.
 *
 * Beepy's own default folder is made 0700 (also when its group may write, as `umask 002` leaves it), so `mkdir`'s mode
 * holds for a folder that was already there. A folder named in `BEEPY_CONFIG_DIR` may be a project, a home folder or a
 * shared volume, so its mode is never touched: others may read it (every file in it is 0600), and one its group may
 * write is refused with what to do. A missing folder passes.
 */
export async function checkConfigDir(rt: Runtime): Promise<void> {
  const uid = ownUid(rt);
  if (uid === null) return;
  const dir = configDir(rt);
  let info;
  try {
    info = await stat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const worldWritable = (info.mode & 0o002) !== 0;
  const othersGroupWritable = info.uid !== uid && (info.mode & 0o020) !== 0;
  if (worldWritable || othersGroupWritable) throw new CliError("config_dir_unsafe", dir);
  if (info.uid !== uid) return;
  if (namedDir(rt) === null) {
    if ((info.mode & 0o077) !== 0) await chmod(dir, 0o700);
  } else if ((info.mode & 0o020) !== 0) {
    throw new CliError("config_dir_group_writable", dir);
  }
}

/**
 * Writes a file readable only by its owner (0600 in a 0700 folder), replacing it in one step. The temporary file has
 * a random name and is created new (never through an existing file or link). Windows ignores those modes, so a file
 * that holds a `secret` is made owner-only there with `icacls` while it is still empty; when that fails, nothing is
 * written.
 */
export async function writePrivate(
  rt: Runtime,
  name: string,
  value: unknown,
  o: { readonly secret?: boolean } = {},
): Promise<void> {
  const dir = configDir(rt);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await checkConfigDir(rt);
  const path = join(dir, name);
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  if (o.secret === true && rt.platform === "win32") {
    await writeFile(temp, "", { mode: 0o600, flag: "wx" });
    if (!(await restrictToOwner(rt, temp))) {
      await rm(temp, { force: true });
      throw new Error(`could not make ${path} readable only by you (icacls)`);
    }
  }
  try {
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, {
      mode: 0o600,
      flag: o.secret === true && rt.platform === "win32" ? "w" : "wx",
    });
    await chmod(temp, 0o600);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const isStorage = (value: unknown): value is Storage =>
  value === "keychain" || value === "keyring" || value === "credential_manager" || value === "file";

function readIdentity(value: unknown): Identity | null {
  if (!isObject(value)) return null;
  return {
    account_id: text(value.account_id),
    email: text(value.email),
    workspace_id: text(value.workspace_id),
    workspace_slug: text(value.workspace_slug),
    workspace_name: text(value.workspace_name),
  };
}

function readProfile(value: unknown): Profile | null {
  if (!isObject(value)) return null;
  const ref = text(value.secret_ref);
  const keyId = text(value.key_id);
  if (ref === null || keyId === null || !isStorage(value.storage)) return null;
  if (typeof value.made_by_login !== "boolean") return null;
  const key = isObject(value.key) ? value.key : null;
  const prefix = text(key?.prefix);
  const last4 = text(key?.last4);
  const channel = isObject(value.channel) ? value.channel : null;
  const channelId = text(channel?.id);
  return {
    secret_ref: ref,
    storage: value.storage,
    key_id: keyId,
    made_by_login: value.made_by_login,
    key: prefix !== null && last4 !== null ? { prefix, last4 } : null,
    identity: readIdentity(value.identity),
    channel: channelId === null ? null : { id: channelId, name: text(channel?.name) ?? channelId },
    saved_at: text(value.saved_at),
    checked_at: text(value.checked_at),
  };
}

/** Profile names: lower case letters, digits, `_` and `-`, up to 32, and never a name every object has (`constructor`). */
const PROFILE_NAME = /^[a-z0-9_-]{1,32}$/;

export function isProfileName(name: string): boolean {
  return PROFILE_NAME.test(name) && !(name in Object.prototype);
}

/** Profiles whose name breaks the rule (a hand-edited or planted `config.json`) are left out, as if they were not there. */
function readHost(value: unknown): HostProfiles {
  if (!isObject(value) || !isObject(value.profiles)) return EMPTY_HOST;
  const profiles: Record<string, Profile> = {};
  for (const [name, raw] of Object.entries(value.profiles)) {
    const profile = isProfileName(name) ? readProfile(raw) : null;
    if (profile !== null) profiles[name] = profile;
  }
  const active = text(value.active);
  return { active: active !== null && Object.hasOwn(profiles, active) ? active : null, profiles };
}

/** The first layout (one key per API address) as profile `default`: the key stays where it is, under the same name. */
function fromV1(raw: Json): Config {
  const hosts: Record<string, HostProfiles> = {};
  for (const [apiUrl, meta] of Object.entries(isObject(raw.hosts) ? raw.hosts : {})) {
    if (!isObject(meta) || !isStorage(meta.storage) || apiUrl in Object.prototype) continue;
    const keyId = text(meta.key_id);
    if (keyId === null || typeof meta.made_by_login !== "boolean") continue;
    const profile: Profile = {
      secret_ref: apiUrl,
      storage: meta.storage,
      key_id: keyId,
      made_by_login: meta.made_by_login,
      key: null,
      identity: null,
      channel: null,
      saved_at: null,
      checked_at: null,
    };
    hosts[apiUrl] = { active: "default", profiles: { default: profile } };
  }
  return { version: CONFIG_VERSION, hosts };
}

/**
 * `config.json`, moved from the first layout to profiles on the first read (no secret moves). A file from a newer beepy is
 * never read or overwritten. When the moved file cannot be written, the moved shape is still used and written next time.
 * A config folder that others may write is refused before the file is read, as for writes: anyone could have planted it.
 */
export async function readConfig(rt: Runtime): Promise<Config> {
  await checkConfigDir(rt);
  const raw = await readJson(join(configDir(rt), CONFIG));
  if (!isObject(raw)) return { version: CONFIG_VERSION, hosts: {} };
  const version = raw.version ?? 1;
  if (typeof version === "number" && version > CONFIG_VERSION) throw new CliError("config_too_new");
  if (version !== CONFIG_VERSION) {
    const moved = fromV1(raw);
    try {
      await writePrivate(rt, CONFIG, moved);
    } catch {
      // A folder that cannot be written now keeps the first layout on disk; it is moved on a later run.
    }
    return moved;
  }
  const hosts: Record<string, HostProfiles> = {};
  for (const [apiUrl, host] of Object.entries(isObject(raw.hosts) ? raw.hosts : {})) {
    if (!(apiUrl in Object.prototype)) hosts[apiUrl] = readHost(host);
  }
  return { version: CONFIG_VERSION, hosts };
}

/** The profiles of one API address. */
export async function hostProfiles(rt: Runtime, apiUrl: string): Promise<HostProfiles> {
  return (await readConfig(rt)).hosts[apiUrl] ?? EMPTY_HOST;
}

/** Reads, changes and writes the profiles of one API address; an address left with none is dropped. */
export async function updateHost(
  rt: Runtime,
  apiUrl: string,
  change: (host: HostProfiles) => HostProfiles,
): Promise<HostProfiles> {
  const config = await readConfig(rt);
  const next = change(config.hosts[apiUrl] ?? EMPTY_HOST);
  const hosts = Object.fromEntries(Object.entries(config.hosts).filter(([url]) => url !== apiUrl));
  if (Object.keys(next.profiles).length > 0) hosts[apiUrl] = next;
  try {
    await writePrivate(rt, CONFIG, { version: CONFIG_VERSION, hosts });
  } catch (error) {
    throw storeFailed(error);
  }
  return next;
}

/**
 * The key file. A copy that others may read (POSIX, a file this user owns, made by hand or copied in) is made 0600
 * before it is used, as `ssh` insists on for its keys.
 */
async function readKeyFile(rt: Runtime): Promise<Record<string, string>> {
  await checkConfigDir(rt);
  const path = join(configDir(rt), KEY_FILE);
  const uid = ownUid(rt);
  if (uid !== null) {
    try {
      const info = await stat(path);
      if ((info.mode & 0o077) !== 0 && info.uid === uid) await chmod(path, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const raw = await readJson(path);
  const keys: Record<string, string> = {};
  if (isObject(raw)) {
    for (const [ref, key] of Object.entries(raw)) {
      if (typeof key === "string") keys[ref] = key;
    }
  }
  return keys;
}

interface SecureStore {
  readonly kind: Exclude<Storage, "file">;
  get(account: string): Promise<string | null>;
  set(account: string, key: string): Promise<boolean>;
  delete(account: string): Promise<void>;
}

/** Values given to `security -i` sit inside double quotes; these characters could break out of them. */
const UNSAFE_FOR_SECURITY = /["\\\r\n]/;

/**
 * How long saving a key to the keychain may take. A keychain that waits for a person (locked, or no screen session as
 * over SSH) would otherwise hold the terminal for a minute; past this the key goes to the owner-only file.
 */
export const KEYCHAIN_SAVE_TIMEOUT_MS = 10_000;

/** macOS: the login keychain through `/usr/bin/security`; the key goes in on stdin, never on the command line. */
function macKeychain(rt: Runtime): SecureStore {
  const security = "/usr/bin/security";
  const find = (account: string, timeoutMs?: number) =>
    rt.exec(
      security,
      ["find-generic-password", "-a", account, "-s", SERVICE, "-w"],
      undefined,
      timeoutMs,
    );
  return {
    kind: "keychain",
    async get(account) {
      const r = await find(account);
      const key = r.stdout.trim();
      return r.code === 0 && key !== "" ? key : null;
    },
    async set(account, key) {
      if (UNSAFE_FOR_SECURITY.test(account) || UNSAFE_FOR_SECURITY.test(key)) return false;
      const line = `add-generic-password -U -a "${account}" -s "${SERVICE}" -l "${LABEL}" -w "${key}"\n`;
      await rt.exec(security, ["-i"], line, KEYCHAIN_SAVE_TIMEOUT_MS);
      const r = await find(account, KEYCHAIN_SAVE_TIMEOUT_MS);
      return r.code === 0 && r.stdout.trim() === key;
    },
    async delete(account) {
      await rt.exec(security, ["delete-generic-password", "-a", account, "-s", SERVICE]);
    },
  };
}

/** Linux: the Secret Service (GNOME Keyring, KWallet) through `secret-tool`; the key goes in on stdin. */
function secretTool(rt: Runtime): SecureStore {
  const attrs = (account: string) => ["service", SERVICE, "account", account];
  return {
    kind: "keyring",
    async get(account) {
      const r = await rt.exec("secret-tool", ["lookup", ...attrs(account)]);
      const key = r.stdout.trim();
      return r.code === 0 && key !== "" ? key : null;
    },
    async set(account, key) {
      const r = await rt.exec("secret-tool", ["store", `--label=${LABEL}`, ...attrs(account)], key);
      return r.code === 0 && (await this.get(account)) === key;
    },
    async delete(account) {
      await rt.exec("secret-tool", ["clear", ...attrs(account)]);
    },
  };
}

/** A name or key with a line break would split the stdin lines the Credential Manager script reads. */
const UNSAFE_FOR_LINES = /[\r\n]/;

/**
 * Windows: the Credential Manager through `powershell.exe` (advapi32 `CredRead` / `CredWrite` / `CredDelete`). The
 * script is fixed; the entry name and the key go in on stdin, never on the command line or in a file.
 */
function windowsCredentials(rt: Runtime): SecureStore {
  const run = (op: "get" | "set" | "delete", lines: readonly string[]) =>
    rt.exec(powershellPath(rt), credentialArgs(op), `${lines.join("\n")}\n`);
  return {
    kind: "credential_manager",
    async get(account) {
      if (UNSAFE_FOR_LINES.test(account)) return null;
      const r = await run("get", [credentialTarget(account)]);
      if (r.code === CREDENTIAL_NOT_FOUND) return null;
      const key = r.stdout.trim();
      return r.code === 0 && key !== "" ? key : null;
    },
    async set(account, key) {
      if (UNSAFE_FOR_LINES.test(account) || UNSAFE_FOR_LINES.test(key)) return false;
      const r = await run("set", [credentialTarget(account), key]);
      return r.code === 0 && (await this.get(account)) === key;
    },
    async delete(account) {
      if (UNSAFE_FOR_LINES.test(account)) return;
      await run("delete", [credentialTarget(account)]);
    },
  };
}

function secureStoreFor(rt: Runtime, kind?: Storage): SecureStore | null {
  if (rt.platform === "darwin" && (kind === undefined || kind === "keychain"))
    return macKeychain(rt);
  if (rt.platform === "linux" && (kind === undefined || kind === "keyring")) return secretTool(rt);
  if (rt.platform === "win32" && (kind === undefined || kind === "credential_manager"))
    return windowsCredentials(rt);
  return null;
}

/** A missing tool or a keyring that cannot be reached counts as "no secure store here". */
async function attempt<T>(step: () => Promise<T>, otherwise: T): Promise<T> {
  try {
    return await step();
  } catch {
    return otherwise;
  }
}

async function writeKeyFile(rt: Runtime, ref: string, key: string | null): Promise<void> {
  const current = await readKeyFile(rt);
  if (key === null && !(ref in current)) return;
  const keys = Object.fromEntries(Object.entries(current).filter(([name]) => name !== ref));
  if (key !== null) keys[ref] = key;
  if (Object.keys(keys).length === 0) {
    await rm(join(configDir(rt), KEY_FILE), { force: true });
    return;
  }
  await writePrivate(rt, KEY_FILE, keys, { secret: true });
}

/** Where a key went, and the secure store that was tried and could not take it (the key went to the file instead). */
export interface PutResult {
  readonly storage: Storage;
  readonly fellBackFrom: Storage | null;
}

/** Keeps a key under a name: the secure store when there is one, else the owner-only file. */
export async function putSecret(rt: Runtime, ref: string, key: string): Promise<PutResult> {
  try {
    const secure = secureStoreFor(rt);
    if (secure !== null && (await attempt(() => secure.set(ref, key), false))) {
      await writeKeyFile(rt, ref, null);
      return { storage: secure.kind, fellBackFrom: null };
    }
    await writeKeyFile(rt, ref, key);
    return { storage: "file", fellBackFrom: secure?.kind ?? null };
  } catch (error) {
    throw storeFailed(error);
  }
}

/** The key kept under a name, or null when it is gone. */
export async function getSecret(
  rt: Runtime,
  ref: string,
  storage: Storage,
): Promise<string | null> {
  if (storage === "file") return (await readKeyFile(rt))[ref] ?? null;
  const secure = secureStoreFor(rt, storage);
  return secure === null ? null : attempt(() => secure.get(ref), null);
}

/** Removes the key kept under a name, wherever it is. */
export async function deleteSecret(rt: Runtime, ref: string, storage: Storage): Promise<void> {
  const secure = secureStoreFor(rt, storage);
  if (secure !== null) await attempt(() => secure.delete(ref), undefined);
  await writeKeyFile(rt, ref, null);
}

/**
 * Windows: copies a key kept in the file (by an older beepy, or when the Credential Manager could not be used) into
 * the Credential Manager. The file keeps it until the caller has pointed the profile at the new place. Returns the new
 * place, or null when the key stays in the file.
 */
export async function secureFileKey(
  rt: Runtime,
  ref: string,
  key: string,
): Promise<Storage | null> {
  if (rt.platform !== "win32") return null;
  const secure = secureStoreFor(rt);
  if (secure === null) return null;
  return (await attempt(() => secure.set(ref, key), false)) ? secure.kind : null;
}
