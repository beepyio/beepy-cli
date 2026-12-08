import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CliError } from "./errors.js";
import type { Runtime } from "./runtime.js";

/** Where a key lives: the OS keychain (macOS), the Secret Service keyring (Linux), or a file only its owner can read. */
export type Storage = "keychain" | "keyring" | "file";
export type KeySource = Storage | "env";

/** What the CLI remembers about a stored key, next to it (never the key itself). */
export interface StoredMeta {
  readonly storage: Storage;
  readonly key_id: string;
  /** True when `beepy login` made the key through the browser; `logout` then revokes it. */
  readonly made_by_login: boolean;
}

export interface ResolvedKey {
  readonly key: string;
  readonly source: KeySource;
  readonly meta: StoredMeta | null;
}

interface Config {
  readonly version: 1;
  readonly hosts: Readonly<Record<string, StoredMeta>>;
}

const SERVICE = "beepy-cli";
const LABEL = "Beepy CLI";

/** `BEEPY_CONFIG_DIR`, else `%APPDATA%\beepy` on Windows, else `$XDG_CONFIG_HOME/beepy` or `~/.config/beepy`. */
export function configDir(rt: Runtime): string {
  const own = rt.env.BEEPY_CONFIG_DIR?.trim();
  if (own !== undefined && own !== "") return own;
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

/** Writes a file readable only by its owner (0600 in a 0700 folder), replacing it in one step. */
export async function writePrivate(rt: Runtime, name: string, value: unknown): Promise<void> {
  const dir = configDir(rt);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, name);
  const temp = `${path}.${String(process.pid)}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
}

function isMeta(value: unknown): value is StoredMeta {
  if (typeof value !== "object" || value === null) return false;
  const meta = value as Record<string, unknown>;
  return (
    (meta.storage === "keychain" || meta.storage === "keyring" || meta.storage === "file") &&
    typeof meta.key_id === "string" &&
    typeof meta.made_by_login === "boolean"
  );
}

async function readConfig(rt: Runtime): Promise<Config> {
  const raw = await readJson(join(configDir(rt), "config.json"));
  const hosts: Record<string, StoredMeta> = {};
  if (typeof raw === "object" && raw !== null && "hosts" in raw) {
    for (const [host, meta] of Object.entries(raw.hosts as Record<string, unknown>)) {
      if (isMeta(meta)) hosts[host] = meta;
    }
  }
  return { version: 1, hosts };
}

async function readKeyFile(rt: Runtime): Promise<Record<string, string>> {
  const raw = await readJson(join(configDir(rt), "credentials.json"));
  const keys: Record<string, string> = {};
  if (typeof raw === "object" && raw !== null) {
    for (const [host, key] of Object.entries(raw)) {
      if (typeof key === "string") keys[host] = key;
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

/** macOS: the login keychain through `/usr/bin/security`; the key goes in on stdin, never on the command line. */
function macKeychain(rt: Runtime): SecureStore {
  const security = "/usr/bin/security";
  return {
    kind: "keychain",
    async get(account) {
      const r = await rt.exec(security, [
        "find-generic-password",
        "-a",
        account,
        "-s",
        SERVICE,
        "-w",
      ]);
      const key = r.stdout.trim();
      return r.code === 0 && key !== "" ? key : null;
    },
    async set(account, key) {
      if (UNSAFE_FOR_SECURITY.test(account) || UNSAFE_FOR_SECURITY.test(key)) return false;
      const line = `add-generic-password -U -a "${account}" -s "${SERVICE}" -l "${LABEL}" -w "${key}"\n`;
      await rt.exec(security, ["-i"], line);
      return (await this.get(account)) === key;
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

function secureStoreFor(rt: Runtime, kind?: Storage): SecureStore | null {
  if (rt.platform === "darwin" && (kind === undefined || kind === "keychain"))
    return macKeychain(rt);
  if (rt.platform === "linux" && (kind === undefined || kind === "keyring")) return secretTool(rt);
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

async function writeKeyFile(rt: Runtime, apiUrl: string, key: string | null): Promise<void> {
  const current = await readKeyFile(rt);
  if (key === null && !(apiUrl in current)) return;
  const keys = Object.fromEntries(Object.entries(current).filter(([host]) => host !== apiUrl));
  if (key !== null) keys[apiUrl] = key;
  if (Object.keys(keys).length === 0) {
    await rm(join(configDir(rt), "credentials.json"), { force: true });
    return;
  }
  await writePrivate(rt, "credentials.json", keys);
}

async function writeMeta(rt: Runtime, apiUrl: string, meta: StoredMeta | null): Promise<void> {
  const config = await readConfig(rt);
  const hosts = Object.fromEntries(
    Object.entries(config.hosts).filter(([host]) => host !== apiUrl),
  );
  if (meta !== null) hosts[apiUrl] = meta;
  await writePrivate(rt, "config.json", { version: 1, hosts });
}

/** Keeps a key for one API address: the secure store when there is one, else the 0600 file. Returns where it went. */
export async function storeKey(
  rt: Runtime,
  apiUrl: string,
  key: string,
  meta: Omit<StoredMeta, "storage">,
): Promise<Storage> {
  try {
    const secure = secureStoreFor(rt);
    let storage: Storage = "file";
    if (secure !== null && (await attempt(() => secure.set(apiUrl, key), false))) {
      storage = secure.kind;
      await writeKeyFile(rt, apiUrl, null);
    } else {
      await writeKeyFile(rt, apiUrl, key);
    }
    await writeMeta(rt, apiUrl, { storage, ...meta });
    return storage;
  } catch (error) {
    throw new CliError("key_store_failed", error instanceof Error ? error.message : String(error));
  }
}

/** The stored key for an API address, or null. */
export async function loadStoredKey(rt: Runtime, apiUrl: string): Promise<ResolvedKey | null> {
  const meta = (await readConfig(rt)).hosts[apiUrl];
  if (meta === undefined) return null;
  let key: string | null;
  if (meta.storage === "file") {
    key = (await readKeyFile(rt))[apiUrl] ?? null;
  } else {
    const secure = secureStoreFor(rt, meta.storage);
    key = secure === null ? null : await attempt(() => secure.get(apiUrl), null);
  }
  return key === null ? null : { key, source: meta.storage, meta };
}

/** Removes the stored key and what the CLI remembers about it. */
export async function forgetKey(rt: Runtime, apiUrl: string): Promise<void> {
  const meta = (await readConfig(rt)).hosts[apiUrl];
  const secure = secureStoreFor(rt, meta?.storage);
  if (secure !== null) await attempt(() => secure.delete(apiUrl), undefined);
  await writeKeyFile(rt, apiUrl, null);
  if (meta !== undefined) await writeMeta(rt, apiUrl, null);
}

/** The key commands use: `BEEPY_API_KEY` first, then the stored one. */
export async function resolveKey(rt: Runtime, apiUrl: string): Promise<ResolvedKey | null> {
  const fromEnv = rt.env.BEEPY_API_KEY?.trim() ?? "";
  if (fromEnv !== "") return { key: fromEnv, source: "env", meta: null };
  return loadStoredKey(rt, apiUrl);
}
