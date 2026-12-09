// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import createFetchClient, { type Client, type ClientOptions } from "openapi-fetch";
import type { paths } from "./generated/public-v1.js";
import { SDK_VERSION } from "./version.js";

/** Address of the Beepy public API. */
export const DEFAULT_BASE_URL = "https://api.beepy.io";

export interface BeepyClientOptions {
  /** An API key (`bpy_live_…` or `bpy_test_…`). Sent as a Bearer token, never in a URL. */
  readonly apiKey: string;
  /** API address; {@link DEFAULT_BASE_URL} when left out. */
  readonly baseUrl?: string;
  /** Product token put in front of the SDK's own, for example `beepy-cli/1.2.3`. */
  readonly userAgent?: string;
  /** Own `fetch` (tests, proxies); the global `fetch` when left out. */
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
  const sdkToken = `beepy-sdk-ts/${SDK_VERSION}`;
  const clientOptions: ClientOptions = {
    baseUrl: (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, ""),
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
