// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import { DEFAULT_BASE_URL } from "@beepyio/sdk";
import { CliError } from "./errors.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The API address in use: `BEEPY_API_URL` or the public API. A key never travels over plain HTTP, so `http:` is
 * accepted only for this computer (127.0.0.1, ::1, localhost).
 */
export function resolveApiUrl(env: Readonly<Record<string, string | undefined>>): string {
  const raw = env.BEEPY_API_URL?.trim() ?? "";
  if (raw === "") return DEFAULT_BASE_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CliError("api_url_invalid", raw);
  }
  const usable = url.username === "" && url.password === "" && url.search === "" && url.hash === "";
  if (!usable || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw new CliError("api_url_invalid", raw);
  }
  if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new CliError("api_url_insecure", raw);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** Host and port of an API address, for display. */
export function apiHost(apiUrl: string): string {
  return new URL(apiUrl).host;
}
