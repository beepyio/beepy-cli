// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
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

/** This computer: a proxy there would get the key in plain text, and could not reach the address meant. */
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** The variables with this computer added to the hosts that go past the proxy. */
function withDirectLoopback(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const given = (env.no_proxy ?? env.NO_PROXY ?? "").trim();
  // Alone it means no proxy at all; in a list it would be read as a host.
  if (given === "*") return env;
  const direct = [given, ...LOOPBACK_HOSTS, "::1"]
    .filter((entry) => entry !== "")
    .join(",");
  return { ...env, no_proxy: direct, NO_PROXY: direct };
}

/** Bun's `fetch` follows the proxy variables by itself; these options keep a call to this computer away from the proxy. */
export function directFetchOptions(url: URL): { readonly proxy: false } | undefined {
  return LOOPBACK_HOSTS.includes(url.hostname) ? { proxy: false } : undefined;
}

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
  else if (compiled) state = "followed";
  else {
    // With the switch Node follows them already; the call again only adds the direct hosts.
    const following = (env.NODE_USE_ENV_PROXY ?? "") === "1";
    try {
      const { setGlobalProxyFromEnv } = hooks;
      setGlobalProxyFromEnv?.(withDirectLoopback(env));
      state = following || setGlobalProxyFromEnv !== undefined ? "followed" : "unsupported";
    } catch {
      state = following ? "followed" : "unsupported";
    }
  }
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

/** The proxy a request to `url` goes through, by the usual rule (https: HTTPS_PROXY, else HTTP_PROXY); null for none, as for this computer. */
export function proxyFor(env: NodeJS.ProcessEnv, url: URL): string | null {
  const names =
    url.protocol === "https:"
      ? ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]
      : ["HTTP_PROXY", "http_proxy"];
  const name = names.find((n) => (env[n] ?? "").trim() !== "") ?? null;
  return name === null || LOOPBACK_HOSTS.includes(url.hostname) || exempt(env, url) ? null : name;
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
