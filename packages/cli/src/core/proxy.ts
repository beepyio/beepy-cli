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
