// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { DEFAULT_BASE_URL } from "@beepyio/sdk";
import { CliError, type CliErrorCode } from "./errors.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The API address in use: `BEEPY_API_URL` or the public API. A key never travels over plain HTTP, so `http:` is
 * accepted only for this computer (127.0.0.1, ::1, localhost).
 */
export function resolveApiUrl(env: Readonly<Record<string, string | undefined>>): string {
  const raw = env.BEEPY_API_URL?.trim() ?? "";
  if (raw === "") return DEFAULT_BASE_URL;
  return checkedUrl(raw, "api_url_invalid", "api_url_insecure");
}

/** The hosted MCP server `beepy mcp` connects to. */
export const DEFAULT_MCP_URL = "https://mcp.beepy.io/mcp";

/** The MCP address in use: `BEEPY_MCP_URL` or the hosted MCP server; the same https rule as the API address. */
export function resolveMcpUrl(env: Readonly<Record<string, string | undefined>>): string {
  const raw = env.BEEPY_MCP_URL?.trim() ?? "";
  if (raw === "") return DEFAULT_MCP_URL;
  return checkedUrl(raw, "mcp_url_invalid", "mcp_url_insecure");
}

/**
 * Whether the MCP address in use goes with the API address: both public, or both set by the person. With only one of
 * them set (a local API beside the hosted MCP server) they are different servers, and a profile says nothing about a
 * connection.
 */
export function mcpGoesWithApi(env: Readonly<Record<string, string | undefined>>): boolean {
  return (resolveApiUrl(env) === DEFAULT_BASE_URL) === (resolveMcpUrl(env) === DEFAULT_MCP_URL);
}

/** An address that is https (http only on this computer), without user, query or fragment; no trailing slash. */
export function checkedUrl(
  raw: string,
  invalid: CliErrorCode = "api_url_invalid",
  insecure: CliErrorCode = "api_url_insecure",
): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CliError(invalid, raw);
  }
  const usable = url.username === "" && url.password === "" && url.search === "" && url.hash === "";
  if (!usable || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw new CliError(invalid, raw);
  }
  if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new CliError(insecure, raw);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** Host and port of an API address, for display. */
export function apiHost(apiUrl: string): string {
  return new URL(apiUrl).host;
}
