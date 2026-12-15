// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import * as http from "node:http";
import { proxyVariable } from "./debug.js";

/**
 * Proxy support. The single-file program (Bun) follows HTTPS_PROXY / HTTP_PROXY / NO_PROXY by itself. Node's `fetch`
 * does not, unless NODE_USE_ENV_PROXY=1 was set when Node started; on Node versions that have it,
 * `http.setGlobalProxyFromEnv()` turns the same on from inside, so both installs behave alike.
 */
export type ProxyState =
  /** No proxy variable is set. */
  | "none"
  /** The runtime follows the proxy variables. */
  | "followed"
  /** A proxy variable is set, but this Node cannot follow it: NODE_USE_ENV_PROXY=1 or a newer Node is needed. */
  | "unsupported";

let state: ProxyState = "none";

interface ProxyHooks {
  readonly setGlobalProxyFromEnv?: (env?: NodeJS.ProcessEnv) => unknown;
}

/** Makes Node's `fetch` follow the proxy variables when one is set; returns (and remembers) what came of it. */
export function followEnvProxy(
  env: NodeJS.ProcessEnv,
  compiled: boolean,
  hooks: ProxyHooks = http as ProxyHooks,
): ProxyState {
  if (proxyVariable(env) === null) state = "none";
  else if (compiled || (env.NODE_USE_ENV_PROXY ?? "") === "1") state = "followed";
  else if (typeof hooks.setGlobalProxyFromEnv === "function") {
    try {
      hooks.setGlobalProxyFromEnv(env);
      state = "followed";
    } catch {
      state = "unsupported";
    }
  } else state = "unsupported";
  return state;
}

/** True when a proxy variable is set that this run could not follow (shown under an "unreachable" error). */
export function proxyIgnored(): boolean {
  return state === "unsupported";
}

/** True when NO_PROXY (or no_proxy) exempts this host: `*`, the host itself, or a domain it is under (`.x.com`, `x.com`). */
function exempt(env: NodeJS.ProcessEnv, url: URL): boolean {
  const list = (env.NO_PROXY ?? env.no_proxy ?? "").toLowerCase();
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const port = url.port;
  return list
    .split(/[\s,]+/)
    .filter((entry) => entry !== "")
    .some((entry) => {
      if (entry === "*") return true;
      const at = entry.lastIndexOf(":");
      const bare = at > 0 && !entry.includes("]") && /^\d+$/.test(entry.slice(at + 1));
      const name = (bare ? entry.slice(0, at) : entry)
        .replace(/^\[|\]$/g, "")
        .replace(/^\*?\./, "");
      if (bare && entry.slice(at + 1) !== port) return false;
      return host === name || host.endsWith(`.${name}`);
    });
}

/** The proxy a request to `url` goes through, by the usual rule (https: HTTPS_PROXY, else HTTP_PROXY); null for none. */
export function proxyFor(env: NodeJS.ProcessEnv, url: URL): string | null {
  const names =
    url.protocol === "https:"
      ? ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]
      : ["HTTP_PROXY", "http_proxy"];
  const name = names.find((n) => (env[n] ?? "").trim() !== "") ?? null;
  return name === null || exempt(env, url) ? null : name;
}

/** Statuses a forwarding proxy answers with itself when it cannot reach the address, or wants a sign-in. */
const PROXY_STATUSES = new Set([407, 502, 503, 504]);

/**
 * A plain-http request through a proxy gets the proxy's own error page when the proxy fails (an https one gets a failed
 * tunnel instead). Such an answer is not the Beepy API's: it has no request ID and no problem body.
 */
export class ProxyAnswerError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Proxy answered ${String(status)} (HTTP proxy)`);
    this.name = "ProxyAnswerError";
    this.status = status;
  }
}

/** `fetch` that turns a proxy's own error answer into a network failure, so it reads as one. */
export function proxyAwareFetch(
  env: NodeJS.ProcessEnv,
  fetcher: (request: Request) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const response = await fetcher(request);
    if (!PROXY_STATUSES.has(response.status)) return response;
    const url = new URL(request.url);
    if (url.protocol !== "http:" || proxyFor(env, url) === null) return response;
    const type = response.headers.get("Content-Type") ?? "";
    if (response.headers.has("X-Request-Id") || type.includes("problem+json")) return response;
    await response.body?.cancel();
    throw new ProxyAnswerError(response.status);
  };
}
