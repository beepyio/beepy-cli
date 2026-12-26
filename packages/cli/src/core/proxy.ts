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
  const direct = [given, ...LOOPBACK_HOSTS, "::1"].filter((entry) => entry !== "").join(",");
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
