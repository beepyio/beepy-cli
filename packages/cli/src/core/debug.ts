// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { networkReason } from "./api.js";
import type { Runtime } from "./runtime.js";
import { CLI_VERSION } from "./version.js";

/** `BEEPY_DEBUG` asks for the request lines too (1, true or yes). */
export function debugFromEnv(env: Runtime["env"]): boolean {
  const value = (env.BEEPY_DEBUG ?? "").trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

/** The proxy variable this run would see, by name only (its value can hold a password). */
export function proxyVariable(env: Runtime["env"]): string | null {
  for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) {
    if ((env[name] ?? "").trim() !== "") return name;
  }
  return null;
}

/** An address without its query and fragment (a query can carry a code or a state). */
function plainUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return "?";
  }
}

/**
 * The runtime with one stderr line per request: method, address (no query), status or failure reason, time taken and
 * the request ID. Never a header, a key, a token or a body.
 */
export function withDebug(rt: Runtime, write: (line: string) => void): Runtime {
  const proxy = proxyVariable(rt.env);
  const runtime = rt.compiled ? "single-file program" : `Node ${rt.nodeVersion}`;
  write(
    `debug: beepy-cli ${CLI_VERSION}, ${runtime}, ${rt.platform}-${rt.arch}; proxy variable: ${proxy ?? "none"}`,
  );
  return {
    ...rt,
    fetch: async (request) => {
      const started = rt.now();
      const what = `${request.method} ${plainUrl(request.url)}`;
      try {
        const response = await rt.fetch(request);
        const id = response.headers.get("X-Request-Id");
        write(
          `debug: ${what} → ${String(response.status)} in ${String(rt.now() - started)} ms${id === null ? "" : ` (request ID ${id})`}`,
        );
        return response;
      } catch (error) {
        write(
          `debug: ${what} → no answer after ${String(rt.now() - started)} ms (${networkReason(error)})`,
        );
        throw error;
      }
    },
  };
}
