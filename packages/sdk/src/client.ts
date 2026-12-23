// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import createFetchClient, { type Client, type ClientOptions } from "openapi-fetch";
import type { paths } from "./generated/public-v1.js";
import { checkHeaderValue } from "./arguments.js";
import { SDK_VERSION } from "./version.js";

/** Address of the Beepy public API. */
export const DEFAULT_BASE_URL = "https://api.beepy.io";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** What a key is made of: visible ASCII without spaces. Anything else would make `fetch` refuse the header, and quote it. */
const KEY_CHARACTERS = /^[\x21-\x7e]+$/;

/**
 * The API address without a trailing slash. It must use https (plain http only for 127.0.0.1, ::1 or localhost, as
 * the key would travel in clear) and hold no user name, password, query or fragment; anything else throws a
 * `TypeError`, before a key is ever sent.
 */
export function checkedBaseUrl(raw: string = DEFAULT_BASE_URL): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // Never quote it: a key given as the address by mistake would end in logs.
    throw new TypeError("baseUrl is not a URL");
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new TypeError("baseUrl must not hold a user name, password, query or fragment");
  }
  const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !loopbackHttp) {
    throw new TypeError("baseUrl must use https (http only for 127.0.0.1, ::1 or localhost)");
  }
  return raw.replace(/\/+$/, "");
}

/** ` node/22.24`: what this runs on, so it is known when a version is no longer in use; empty where it has no name. */
function runtimeToken(): string {
  const { process } = globalThis as {
    readonly process?: { readonly versions?: Readonly<Record<string, string | undefined>> };
  };
  // Bun and Deno name a Node.js version too, so they come first.
  for (const name of ["bun", "deno", "node"]) {
    const version = /^\d+\.\d+/.exec(process?.versions?.[name] ?? "")?.[0];
    if (version !== undefined) return ` ${name}/${version}`;
  }
  return "";
}

export interface BeepyClientOptions {
  /**
   * An API key (`bpy_live_…` or `bpy_test_…`). Sent as a Bearer token, never in a URL. One with a space, a line break or
   * another character a key never has throws a `TypeError` that does not quote it.
   */
  readonly apiKey: string;
  /**
   * API address; {@link DEFAULT_BASE_URL} when left out. https only (http for 127.0.0.1, ::1 or localhost); see
   * {@link checkedBaseUrl}.
   */
  readonly baseUrl?: string;
  /** Product token put in front of the SDK's own, for example `beepy-cli/1.2.3`. */
  readonly userAgent?: string;
  /**
   * Own `fetch` (tests, proxies); the global `fetch` when left out. It may give the response of a library such as
   * node-fetch, or an object with `ok`, `status`, `headers` (at least `get`) and `text`.
   */
  readonly fetch?: (request: Request) => Promise<Response>;
}

/** Typed client for every operation of the public API (`client.GET("/v1/key")`, `client.POST("/v1/posts", …)`). */
export type BeepyClient = Client<paths>;

/** Creates a client that signs every request with the API key. */
export function createBeepyClient(options: BeepyClientOptions): BeepyClient {
  const apiKey = options.apiKey.trim();
  if (apiKey === "") {
    throw new TypeError("apiKey must not be empty");
  }
  if (!KEY_CHARACTERS.test(apiKey)) {
    // Never quote the key: this text ends in logs.
    throw new TypeError(
      "apiKey holds a space, a line break or another character a Beepy API key never has",
    );
  }
  if (options.userAgent !== undefined) checkHeaderValue("userAgent", options.userAgent);
  const sdkToken = `beepy-sdk-ts/${SDK_VERSION}${runtimeToken()}`;
  const clientOptions: ClientOptions = {
    baseUrl: checkedBaseUrl(options.baseUrl),
    // The API never redirects: a redirect means something in between answered, so the call fails instead of
    // following it with the key.
    redirect: "error",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "User-Agent": options.userAgent === undefined ? sdkToken : `${options.userAgent} ${sdkToken}`,
    },
  };
  if (options.fetch !== undefined) {
    clientOptions.fetch = options.fetch;
  }
  return createFetchClient<paths>(clientOptions);
}
