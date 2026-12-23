// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { ApiError, CliError, NetworkError, SignInError } from "../src/core/errors.js";
import {
  authorizeUrl,
  CLI_CLIENT_ID,
  createPkce,
  exchangeCode,
  machineName,
  matchCode,
  newState,
  startLoopback,
} from "../src/core/sign-in.js";
import { fakeRuntime, json, problem } from "./helpers.js";
import { createHash } from "node:crypto";

const pages = { done: "<p>done</p>", failed: "<p>failed</p>", used: "<p>used</p>" };
const STATE = "right-state-1234567890ab";

describe("sign-in pieces", () => {
  it("prints the matching code of the contract's test vector", () => {
    expect(matchCode("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")).toBe("WRB-QWZ");
  });

  it("makes a PKCE S256 pair and a long random state", () => {
    const { verifier, challenge } = createPkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(newState().length).toBeGreaterThanOrEqual(16);
    expect(newState()).not.toBe(newState());
  });

  it("names the computer without its domain, at most 64 characters", () => {
    expect(machineName("dana-mbp.local")).toBe("dana-mbp");
    expect(machineName("x".repeat(80))).toHaveLength(64);
  });

  it("builds the authorize address of the contract", () => {
    const url = new URL(
      authorizeUrl("http://127.0.0.1:8000", {
        redirectUri: "http://127.0.0.1:5000/callback",
        challenge: "abc",
        state: "s".repeat(32),
        machineName: "dana-mbp",
        channelName: "build-01",
      }),
    );
    expect(url.origin + url.pathname).toBe("http://127.0.0.1:8000/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: CLI_CLIENT_ID,
      redirect_uri: "http://127.0.0.1:5000/callback",
      code_challenge: "abc",
      code_challenge_method: "S256",
      state: "s".repeat(32),
      resource: "https://api.beepy.io/v1",
      machine_name: "dana-mbp",
      channel_name: "build-01",
    });
  });
});

describe("loopback listener", () => {
  it("forwards its secret path to the consent and takes only the callback with the right state", async () => {
    const loopback = await startLoopback({
      state: STATE,
      authorizeUrl: (r) => `https://example.test/a?r=${r}`,
      pages,
    });
    try {
      expect(loopback.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
      expect(loopback.localUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/s\/[A-Za-z0-9_-]{32}$/);
      const forward = await fetch(loopback.localUrl, { redirect: "manual" });
      expect(forward.status).toBe(302);
      expect(forward.headers.get("Location")).toBe(
        `https://example.test/a?r=${loopback.redirectUri}`,
      );
      expect((await fetch(`${loopback.localUrl}x`)).status).toBe(404);
      expect((await fetch(loopback.localUrl, { method: "POST" })).status).toBe(405);
      const wrong = await fetch(`${loopback.redirectUri}?code=x&state=wrong`);
      expect(wrong.status).toBe(400);
      const waiting = loopback.wait(5_000);
      const right = await fetch(`${loopback.redirectUri}?code=bpo_ac_1&state=${STATE}`);
      expect(right.status).toBe(200);
      expect(right.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(await right.text()).toBe(pages.done);
      await expect(waiting).resolves.toBe("bpo_ac_1");
    } finally {
      await loopback.close();
    }
  });

  it("gives another local program nothing: / and guessed paths are 404, the link forwards only once", async () => {
    // A second program on this computer finds the port and asks it for the consent address (state + PKCE challenge).
    const loopback = await startLoopback({
      state: STATE,
      authorizeUrl: (r) => `https://example.test/a?state=${STATE}&code_challenge=CHALLENGE&r=${r}`,
      pages,
    });
    try {
      const origin = new URL(loopback.localUrl).origin;
      for (const path of [
        "/",
        "/s",
        "/s/",
        "/callback",
        "/index.html",
        "/s/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      ]) {
        const probe = await fetch(`${origin}${path}`, { redirect: "manual" });
        const body = await probe.text();
        expect(probe.status, path).toBe(path === "/callback" ? 400 : 404);
        expect(probe.headers.get("Location"), path).toBeNull();
        expect(body, path).not.toContain(STATE);
        expect(body, path).not.toContain("CHALLENGE");
      }
      // Without the state the callback takes nothing.
      const forged = await fetch(`${loopback.redirectUri}?code=ATTACKER_CODE`);
      expect(forged.status).toBe(400);
      const stopped = expect(loopback.wait(5_000)).rejects.toEqual(
        new CliError("login_link_reused"),
      );
      // One side opens the link (it read it from a process list), then the other: the link forwards once, and the
      // second request stops the sign-in, so the code of a consent the first side approves is never taken.
      const first = await fetch(loopback.localUrl, { redirect: "manual" });
      expect(first.status).toBe(302);
      const again = await fetch(loopback.localUrl, { redirect: "manual" });
      expect(again.status).toBe(410);
      expect(again.headers.get("Location")).toBeNull();
      expect(again.headers.get("Cache-Control")).toBe("no-store");
      expect(await again.text()).toBe(pages.used);
      await stopped;
      const late = await fetch(`${loopback.redirectUri}?code=ATTACKER_CODE&state=${STATE}`);
      expect(late.status).toBe(400);
    } finally {
      await loopback.close();
    }
  });

  it("refuses a state too short to be a secret", async () => {
    for (const state of ["", "short"]) {
      await expect(
        startLoopback({ state, authorizeUrl: () => "https://example.test/", pages }),
      ).rejects.toThrow("state too short");
    }
    const loopback = await startLoopback({
      state: newState(),
      authorizeUrl: () => "https://example.test/",
      pages,
    });
    await loopback.close();
  });

  it("refuses another Host header (DNS rebinding)", async () => {
    const loopback = await startLoopback({
      state: STATE,
      authorizeUrl: () => "https://example.test/",
      pages,
    });
    try {
      const { request } = await import("node:http");
      const status = await new Promise<number | undefined>((resolve) => {
        request(loopback.localUrl, { headers: { Host: "evil.example:80" } }, (res) => {
          resolve(res.statusCode);
          res.resume();
        }).end();
      });
      expect(status).toBe(400);
    } finally {
      await loopback.close();
    }
  });

  it("passes on a denial from the browser and times out when nobody answers", async () => {
    const loopback = await startLoopback({
      state: STATE,
      authorizeUrl: () => "https://example.test/",
      pages,
    });
    try {
      const denied = expect(loopback.wait(5_000)).rejects.toEqual(
        new SignInError("access_denied", null),
      );
      await fetch(`${loopback.redirectUri}?error=access_denied&state=${STATE}`);
      await denied;
    } finally {
      await loopback.close();
    }
    const idle = await startLoopback({
      state: STATE,
      authorizeUrl: () => "https://example.test/",
      pages,
    });
    try {
      await expect(idle.wait(10)).rejects.toEqual(new CliError("login_timeout"));
    } finally {
      await idle.close();
    }
  });
});

describe("exchangeCode", () => {
  const params = {
    code: "bpo_ac_1",
    redirectUri: "http://127.0.0.1:5000/callback",
    verifier: "v".repeat(43),
  };

  it("posts the form of the contract and returns the key answer", async () => {
    const answer = { access_token: "bpy_live_x", token_type: "Bearer", api_key_id: "k1" };
    const { rt, requests } = fakeRuntime({ api: () => json(200, answer) });
    await expect(exchangeCode(rt, "http://127.0.0.1:8000", params)).resolves.toEqual(answer);
    const [request] = requests;
    expect(request?.url).toBe("http://127.0.0.1:8000/oauth/token");
    expect(request?.headers.get("Content-Type")).toBe("application/x-www-form-urlencoded");
    expect(request?.headers.get("Authorization")).toBeNull();
    expect(Object.fromEntries(new URLSearchParams(await request?.text()))).toEqual({
      grant_type: "authorization_code",
      client_id: CLI_CLIENT_ID,
      code: "bpo_ac_1",
      redirect_uri: params.redirectUri,
      code_verifier: params.verifier,
    });
  });

  it("turns OAuth errors, 429 and other answers into errors", async () => {
    const oauth = fakeRuntime({
      api: () => json(400, { error: "invalid_grant", error_description: "used" }),
    }).rt;
    await expect(exchangeCode(oauth, "http://x.test", params)).rejects.toEqual(
      new SignInError("invalid_grant", "used"),
    );
    const limited = fakeRuntime({
      api: () => json(429, { error: "invalid_request" }, { "Retry-After": "30" }),
    }).rt;
    await expect(exchangeCode(limited, "http://x.test", params)).rejects.toMatchObject({
      retryAfterS: 30,
    });
    const broken = fakeRuntime({ api: () => problem(503, "feature_paused", "Paused.") }).rt;
    await expect(exchangeCode(broken, "http://x.test", params)).rejects.toBeInstanceOf(ApiError);
    const text = fakeRuntime({ api: () => new Response("Bad gateway", { status: 502 }) }).rt;
    await expect(exchangeCode(text, "http://x.test", params)).rejects.toMatchObject({
      status: 502,
      problem: null,
    });
    const offline = fakeRuntime({
      api: () => Promise.reject(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } })),
    }).rt;
    await expect(exchangeCode(offline, "http://x.test", params)).rejects.toEqual(
      new NetworkError("http://x.test", "ECONNREFUSED"),
    );
  });
});
