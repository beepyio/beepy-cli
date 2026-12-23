// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { KeyInfo, PostWriteResult } from "@beepyio/sdk";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/core/key-store.js";
import { setLocalChannel } from "../src/core/profiles.js";
import { run } from "../src/program.js";
import {
  fakeRuntime,
  json,
  keyInfo,
  LIVE_KEY,
  problem,
  recordingIo,
  storeKey,
  type Handler,
} from "./helpers.js";

const API = "https://api.beepy.io";
const PAYMENTS = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
const DEPLOYS = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a98";
const ALERTS = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a97";
const POST_ID = "0193f0a9-4d2e-7c11-b0a1-6f5e4d3c2b1a";

const reached = (defaultId: string | null = PAYMENTS) =>
  [
    { id: PAYMENTS, name: "Payments" },
    { id: DEPLOYS, name: "Deploys" },
    { id: ALERTS, name: "Alerts" },
  ].map((c) => ({ ...c, recipients: "team" as const, default: c.id === defaultId }));

/** A key that reaches all API channels, with the key default Payments. */
const ALL = keyInfo({
  channel_access: "all",
  channels: null,
  reached_channels: reached(),
  reached_count: 3,
  default_channel: { id: PAYMENTS, name: "Payments" },
});

function post(channelId: string): PostWriteResult {
  return {
    id: POST_ID,
    channel_id: channelId,
    is_test: false,
    sender: { type: "api_key", id: "k", name: "CLI" },
    title: "Hi",
    text: null,
    priority: "normal",
    status: "open",
    revision: 1,
    expires_at: "2026-12-10T00:00:00Z",
    created_at: "2026-12-09T00:00:00Z",
    updated_at: "2026-12-09T00:00:00Z",
    links: [],
    tags: [],
    tone: "neutral",
    outcome: "created",
    ignored_tags: [],
  };
}

/** `GET /v1/key`, and `POST /v1/posts` that sends to the asked channel or the key default; unknown ids are `404`. */
function api(info: KeyInfo = ALL) {
  const sent: Record<string, unknown>[] = [];
  const handler: Handler = async (request) => {
    const path = new URL(request.url).pathname;
    if (request.headers.get("Authorization") !== `Bearer ${LIVE_KEY}`)
      return problem(401, "invalid_api_key", "The API key is not valid.");
    if (path === "/v1/key") return json(200, info);
    if (path === "/v1/posts") {
      const body = (await request.json()) as Record<string, unknown>;
      sent.push(body);
      const id = typeof body.channel_id === "string" ? body.channel_id : info.default_channel?.id;
      if (id === undefined) return problem(422, "invalid_request", "channel_id is required.");
      if (!(info.reached_channels ?? []).some((c) => c.id === id))
        return problem(404, "not_found", "Not found.");
      return json(201, post(id));
    }
    return problem(404, "not_found", "Not found.");
  };
  return { handler, sent };
}

async function signedIn(info: KeyInfo = ALL, env: Record<string, string> = {}) {
  const a = api(info);
  const m = fakeRuntime({ api: a.handler, env });
  await storeKey(m.rt, API, LIVE_KEY, { key_id: "k1", made_by_login: true }, "acme");
  return { ...m, sent: a.sent };
}

describe("beepy channels", () => {
  it("lists every channel the key reaches, also for a key that reaches all, and marks the defaults", async () => {
    const { rt } = await signedIn();
    await setLocalChannel(rt, API, "acme", { id: DEPLOYS, name: "Deploys" });
    const io = recordingIo();
    expect(await run(["channels"], io, rt)).toBe(0);
    expect(io.stdout()).toBe(
      [
        "Channels of profile acme (Hugsy)",
        "    NAME      DEFAULT  ID",
        `    Payments  key      ${PAYMENTS}`,
        `  * Deploys   here     ${DEPLOYS}`,
        `    Alerts             ${ALERTS}`,
        "",
        "  * where send, ask and run go without --channel",
        "  key: the key's own default (web dashboard) · here: default on this computer",
        "",
      ].join("\n"),
    );
    expect(
      io
        .stdout()
        .split("\n")
        .every((line) => line.length <= 80),
    ).toBe(true);
    const asJson = recordingIo();
    expect(await run(["--json", "channels"], asJson, rt)).toBe(0);
    expect(JSON.parse(asJson.stdout())).toMatchObject({
      profile: "acme",
      channel_access: "all",
      reached_count: 3,
      channels: [
        { id: PAYMENTS, name: "Payments", key_default: true, local_default: false },
        { id: DEPLOYS, name: "Deploys", key_default: false, local_default: true },
        { id: ALERTS, name: "Alerts", key_default: false, local_default: false },
      ],
      default: { id: DEPLOYS, name: "Deploys", source: "local" },
    });
  });

  it("keeps a default on this computer by name, refuses an unknown one and clears it", async () => {
    const { rt, requests } = await signedIn();
    const io = recordingIo();
    expect(await run(["channels", "default", "deploys"], io, rt)).toBe(0);
    expect(io.stdout()).toBe(
      "✓ Default channel for profile acme: #Deploys\n" +
        "  On this computer only; the key itself is unchanged.\n",
    );
    expect((await readConfig(rt)).hosts[API]?.profiles.acme?.channel).toEqual({
      id: DEPLOYS,
      name: "Deploys",
    });
    expect(requests.every((r) => r.method === "GET")).toBe(true);
    const shown = recordingIo();
    expect(await run(["channels", "default"], shown, rt)).toBe(0);
    expect(shown.stdout()).toBe("Default channel: #Deploys · default on this computer\n");

    const unknown = recordingIo();
    expect(await run(["channels", "default", "Ops"], unknown, rt)).toBe(64);
    expect(unknown.stderr()).toContain('This key reaches no channel named "Ops".');

    const cleared = recordingIo();
    expect(await run(["channels", "default", "--clear"], cleared, rt)).toBe(0);
    expect(cleared.stdout()).toContain("Default channel for profile acme cleared");
    const keyDefault = recordingIo();
    await run(["channels", "default"], keyDefault, rt);
    expect(keyDefault.stdout()).toBe("Default channel: #Payments · the key's default\n");
  });

  it("keeps no default under BEEPY_API_KEY: BEEPY_CHANNEL does that job", async () => {
    const a = api();
    const { rt } = fakeRuntime({ api: a.handler, env: { BEEPY_API_KEY: LIVE_KEY } });
    const io = recordingIo();
    expect(await run(["channels", "default", "Deploys"], io, rt)).toBe(1);
    expect(io.stderr()).toContain(
      "BEEPY_API_KEY is set, so there is no profile to keep a default.",
    );
    expect(io.stderr()).toContain("Set BEEPY_CHANNEL instead.");
    const env = { ...rt, env: { ...rt.env, BEEPY_CHANNEL: "alerts" } };
    const shown = recordingIo();
    expect(await run(["channels", "default"], shown, env)).toBe(0);
    expect(shown.stdout()).toBe("Default channel: #Alerts · from BEEPY_CHANNEL\n");
  });

  it("says when there is no default", async () => {
    const info = keyInfo({ reached_channels: reached(null), reached_count: 3 });
    const { rt } = await signedIn(info);
    const io = recordingIo();
    expect(await run(["channels", "default"], io, rt)).toBe(0);
    expect(io.stdout()).toContain("No default channel: send, ask and run need --channel.");
  });
});

describe("which channel send uses", () => {
  it("--channel, then BEEPY_CHANNEL, then the default on this computer, then the key's default", async () => {
    const { rt, sent } = await signedIn();
    const io = recordingIo();
    expect(await run(["send", "Hi"], io, rt)).toBe(0);
    expect(sent.at(-1)).toEqual({ title: "Hi" });
    expect(io.stdout()).toContain("to Hugsy › #Payments\n");

    await setLocalChannel(rt, API, "acme", { id: DEPLOYS, name: "Deploys" });
    const local = recordingIo();
    expect(await run(["send", "Hi"], local, rt)).toBe(0);
    expect(sent.at(-1)).toEqual({ title: "Hi", channel_id: DEPLOYS });
    expect(local.stdout()).toContain("to Hugsy › #Deploys\n");

    const env = { ...rt, env: { ...rt.env, BEEPY_CHANNEL: "alerts" } };
    const fromEnv = recordingIo();
    expect(await run(["send", "Hi"], fromEnv, env)).toBe(0);
    expect(sent.at(-1)).toEqual({ title: "Hi", channel_id: ALERTS });

    expect(await run(["send", "Hi", "--channel", "Payments"], recordingIo(), env)).toBe(0);
    expect(sent.at(-1)).toEqual({ title: "Hi", channel_id: PAYMENTS });
  });

  it("stops when the default on this computer is gone, and never falls back", async () => {
    const { rt, sent } = await signedIn();
    const gone = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a00";
    await setLocalChannel(rt, API, "acme", { id: gone, name: "Old" });
    const io = recordingIo();
    expect(await run(["send", "Hi"], io, rt)).toBe(1);
    expect(io.stderr()).toContain("#Old is not reached by this key anymore.");
    expect(io.stderr()).toContain("Pick another: beepy channels default <name>, or --clear it.");
    expect(sent).toEqual([]);

    // With --json the key is not read first; the API's 404 says the same.
    const asJson = recordingIo();
    expect(await run(["--json", "send", "Hi"], asJson, rt)).toBe(1);
    expect(JSON.parse(asJson.stdout())).toMatchObject({ code: "channel_default_gone" });
    expect(sent).toEqual([{ title: "Hi", channel_id: gone }]);
  });

  it("refuses a key that reaches no channel anymore", async () => {
    const empty = keyInfo({ reached_channels: [], reached_count: 0 });
    const { rt } = await signedIn(empty);
    const io = recordingIo();
    expect(await run(["send", "Hi"], io, rt)).toBe(1);
    expect(io.stderr()).toContain("This key reaches no channel anymore.");
    expect(io.stderr()).toContain(
      "Choose channels in the web dashboard, or run beepy login again.",
    );
  });

  it("says in a dry run where the channel comes from", async () => {
    const { rt, requests } = await signedIn();
    await setLocalChannel(rt, API, "acme", { id: DEPLOYS, name: "Deploys" });
    const io = recordingIo();
    expect(await run(["send", "Hi", "--dry-run"], io, rt)).toBe(0);
    expect(io.stdout()).toContain(`"channel_id": "${DEPLOYS}"`);
    expect(io.stderr()).toContain("Channel #Deploys: the default on this computer.");
    const env = { ...rt, env: { ...rt.env, BEEPY_CHANNEL: "Alerts" } };
    const fromEnv = recordingIo();
    expect(await run(["send", "Hi", "--dry-run"], fromEnv, env)).toBe(0);
    expect(fromEnv.stderr()).toContain(
      'Channel "Alerts" (from BEEPY_CHANNEL) is looked up by name when this is sent.',
    );
    expect(requests).toEqual([]);
  });
});
