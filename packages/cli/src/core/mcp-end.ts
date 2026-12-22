// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { discover, revokeMcpTokens } from "./mcp-auth.js";
import { forgetConnection, hasConnection, readConnection } from "./mcp-store.js";
import type { Runtime } from "./runtime.js";

/** What ending a connection did: `revoked` is false when the server could not be told (it is gone from here anyway). */
export interface EndedConnection {
  readonly revoked: boolean;
}

/**
 * Ends the `beepy mcp` connection of an MCP address and profile: first on the server, so a copy of its tokens stops
 * working too, then on this computer. Null when there was none. A server that cannot be reached never keeps the
 * connection here; the caller says where else it can be ended.
 */
export async function endConnection(
  rt: Runtime,
  mcpUrl: string,
  profile: string,
): Promise<EndedConnection | null> {
  if (!(await hasConnection(rt, mcpUrl, profile))) return null;
  const revoked = await revoke(rt, mcpUrl, profile).catch(() => false);
  await forgetConnection(rt, mcpUrl, profile);
  return { revoked };
}

async function revoke(rt: Runtime, mcpUrl: string, profile: string): Promise<boolean> {
  const stored = await readConnection(rt, mcpUrl, profile);
  if (stored === null) return false;
  // A connection saved by beepy 0.1.1 or older does not name the address: the server's metadata does.
  const endpoint =
    stored.connection.revocation_endpoint ?? (await discover(rt, mcpUrl)).revocationEndpoint;
  if (endpoint === null) return false;
  await revokeMcpTokens(rt, {
    endpoint,
    clientId: stored.connection.client_id,
    refreshToken: stored.tokens.refresh_token,
  });
  return true;
}
