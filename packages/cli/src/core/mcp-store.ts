// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { CliError } from "./errors.js";
import {
  configDir,
  deleteSecret,
  getSecret,
  isProfileName,
  putSecret,
  checkConfigDir,
  storeFailed,
  writePrivate,
  type IdentityIds,
  type Storage,
} from "./key-store.js";
import type { Runtime } from "./runtime.js";

/**
 * Who approved a connection and for which workspace, as the token answer names them, so the person can see for whom the
 * agent acts. The texts come from the server: whoever prints them cleans them first.
 */
export interface McpHolder extends IdentityIds {
  /** null for a deleted account, or a server that does not say. */
  readonly email: string | null;
  readonly name: string | null;
  readonly workspace: string | null;
}

/**
 * What `beepy mcp` keeps for one MCP address and profile: the OAuth client it registered, whom it acts for and where its
 * tokens are. Never the tokens themselves; they live in the OS keychain (or the owner-only file) like a profile's key.
 */
export interface McpConnection {
  readonly client_id: string;
  readonly token_endpoint: string;
  /** RFC 8707 resource the tokens are bound to (the MCP address the server names). */
  readonly resource: string;
  /** Where the server ends the connection (RFC 7009); null when not known (saved by beepy 0.1.1 or older). */
  readonly revocation_endpoint: string | null;
  /** Who approved it; null when not known (saved by beepy 0.1.1 or older, or a server that does not say). */
  readonly holder: McpHolder | null;
  /** Whom the profile belonged to at the approval; null when it was not signed in, or not known. */
  readonly profile_identity: IdentityIds | null;
  readonly secret_ref: string;
  readonly storage: Storage;
  readonly saved_at: string;
}

/** The token pair of a connection. `expires_at`: milliseconds since the epoch. */
export interface McpTokens {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expires_at: number;
}

const FILE = "mcp.json";
const VERSION = 1;

type Connections = Record<string, Record<string, McpConnection>>;
type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;
const isStorage = (value: unknown): value is Storage =>
  value === "keychain" || value === "keyring" || value === "credential_manager" || value === "file";

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

function readHolder(value: unknown): McpHolder | null {
  if (!isObject(value)) return null;
  return {
    account_id: text(value.account_id),
    email: text(value.email),
    name: text(value.name),
    workspace_id: text(value.workspace_id),
    workspace: text(value.workspace),
  };
}

function readOne(value: unknown): McpConnection | null {
  if (!isObject(value)) return null;
  const { client_id, token_endpoint, resource, secret_ref, storage, saved_at } = value;
  if (
    typeof client_id !== "string" ||
    typeof token_endpoint !== "string" ||
    typeof resource !== "string" ||
    typeof secret_ref !== "string" ||
    !isStorage(storage)
  )
    return null;
  const profile = value.profile_identity;
  return {
    client_id,
    token_endpoint,
    resource,
    revocation_endpoint: text(value.revocation_endpoint),
    holder: readHolder(value.holder),
    profile_identity: isObject(profile)
      ? { account_id: text(profile.account_id), workspace_id: text(profile.workspace_id) }
      : null,
    secret_ref,
    storage,
    saved_at: typeof saved_at === "string" ? saved_at : "",
  };
}

async function readAll(rt: Runtime): Promise<Connections> {
  await checkConfigDir(rt);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(configDir(rt), FILE), "utf8")) as unknown;
  } catch {
    // No file yet, or a damaged one: no connection (the next consent writes a good file).
    return {};
  }
  if (!isObject(raw)) return {};
  if (typeof raw.version === "number" && raw.version > VERSION)
    throw new CliError("config_too_new");
  const all: Connections = {};
  for (const [url, byProfile] of Object.entries(isObject(raw.connections) ? raw.connections : {})) {
    if (!isObject(byProfile) || url in Object.prototype) continue;
    for (const [profile, value] of Object.entries(byProfile)) {
      const one = isProfileName(profile) ? readOne(value) : null;
      if (one !== null) (all[url] ??= {})[profile] = one;
    }
  }
  return all;
}

async function writeAll(rt: Runtime, all: Connections): Promise<void> {
  try {
    await writePrivate(rt, FILE, { version: VERSION, connections: all });
  } catch (error) {
    throw storeFailed(error);
  }
}

/** The keychain entry name of a connection: one per MCP address and profile. */
export const tokenRef = (mcpUrl: string, profile: string): string => `${mcpUrl}#mcp:${profile}`;

/** Tokens go in as one value without quotes (the macOS keychain takes no `"` in a value). */
const encode = (tokens: McpTokens): string =>
  Buffer.from(JSON.stringify(tokens)).toString("base64url");

function decode(value: string): McpTokens | null {
  try {
    const raw = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as unknown;
    if (
      isObject(raw) &&
      typeof raw.access_token === "string" &&
      typeof raw.refresh_token === "string" &&
      typeof raw.expires_at === "number"
    )
      return {
        access_token: raw.access_token,
        refresh_token: raw.refresh_token,
        expires_at: raw.expires_at,
      };
  } catch {
    // Not ours: treated as no tokens.
  }
  return null;
}

export interface Stored {
  readonly connection: McpConnection;
  readonly tokens: McpTokens;
}

/** The stored connection of an MCP address and profile with its tokens, or null when there is none (or they are gone). */
export async function readConnection(
  rt: Runtime,
  mcpUrl: string,
  profile: string,
): Promise<Stored | null> {
  const connection = (await readAll(rt))[mcpUrl]?.[profile];
  if (connection === undefined) return null;
  const secret = await getSecret(rt, connection.secret_ref, connection.storage);
  const tokens = secret === null ? null : decode(secret);
  return tokens === null ? null : { connection, tokens };
}

/** Keeps a connection and its tokens; returns where the tokens went. */
export async function saveConnection(
  rt: Runtime,
  mcpUrl: string,
  profile: string,
  c: Omit<McpConnection, "secret_ref" | "storage" | "saved_at">,
  tokens: McpTokens,
): Promise<McpConnection> {
  const ref = tokenRef(mcpUrl, profile);
  const { storage } = await putSecret(rt, ref, encode(tokens));
  const connection: McpConnection = {
    ...c,
    secret_ref: ref,
    storage,
    saved_at: new Date(rt.now()).toISOString(),
  };
  const all = await readAll(rt);
  const old = all[mcpUrl]?.[profile];
  (all[mcpUrl] ??= {})[profile] = connection;
  await writeAll(rt, all);
  if (old !== undefined && old.storage !== storage) await deleteSecret(rt, ref, old.storage);
  return connection;
}

/** The profile names this computer keeps a connection under for the MCP address. */
export async function connectionProfiles(rt: Runtime, mcpUrl: string): Promise<string[]> {
  return Object.keys((await readAll(rt))[mcpUrl] ?? {}).sort();
}

/** True when this computer keeps a connection for the MCP address and profile (its tokens may have run out). */
export async function hasConnection(
  rt: Runtime,
  mcpUrl: string,
  profile: string,
): Promise<boolean> {
  return (await readAll(rt))[mcpUrl]?.[profile] !== undefined;
}

/** Removes a connection and its tokens from this computer (it was revoked, or its refresh token expired). */
export async function forgetConnection(
  rt: Runtime,
  mcpUrl: string,
  profile: string,
): Promise<void> {
  const all = await readAll(rt);
  const old = all[mcpUrl]?.[profile];
  if (old === undefined) return;
  await deleteSecret(rt, old.secret_ref, old.storage);
  const rest = Object.fromEntries(
    Object.entries(all[mcpUrl] ?? {}).filter(([name]) => name !== profile),
  );
  const others = Object.fromEntries(Object.entries(all).filter(([url]) => url !== mcpUrl));
  await writeAll(rt, Object.keys(rest).length === 0 ? others : { ...others, [mcpUrl]: rest });
}
