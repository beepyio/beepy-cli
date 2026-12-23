// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_TRIES, retryDelayS, withRetries } from "../src/core/api.js";
import { ApiError, CliError, NetworkError } from "../src/core/errors.js";
import {
  checkPostId,
  checkUrl,
  chooseChannel,
  wantedChannel,
  type WantedChannel,
  composeMessage,
  expiresInSeconds,
  idempotencyKey,
  MAX_INPUT_BYTES,
  parseDuration,
  readBody,
} from "../src/core/post-input.js";
import { clean, fitLine } from "../src/ui/layout.js";
import { fakeRuntime, keyInfo } from "./helpers.js";

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof CliError ? error.code : String(error);
  }
  return null;
};
const PAYMENTS = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
const DEPLOYS = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a98";

describe("composeMessage", () => {
  it("takes the title and text from the arguments", () => {
    expect(composeMessage("Backup done", "12 GB", undefined)).toEqual({
      title: "Backup done",
      text: "12 GB",
    });
    expect(composeMessage("  Backup done  ", undefined, undefined)).toEqual({
      title: "Backup done",
      text: undefined,
    });
  });

  it("reads the first line as the title and the rest as text", () => {
    expect(composeMessage("Deploy finished\r\n> web is live", undefined, undefined)).toEqual({
      title: "Deploy finished",
      text: "> web is live",
    });
    expect(composeMessage(undefined, undefined, "\n\nBackup done\n12 GB\nin 4m\n")).toEqual({
      title: "Backup done",
      text: "12 GB\nin 4m",
    });
  });

  it("puts stdin under a title argument", () => {
    expect(composeMessage("Disk almost full", undefined, "/dev/sda1 93%\n")).toEqual({
      title: "Disk almost full",
      text: "/dev/sda1 93%",
    });
  });

  it("refuses a post without a title", () => {
    expect(code(() => composeMessage(undefined, undefined, undefined))).toBe("title_missing");
    expect(code(() => composeMessage("   ", "text", undefined))).toBe("title_missing");
    expect(code(() => composeMessage(undefined, undefined, "\n \n"))).toBe("title_missing");
  });
});

describe("option values", () => {
  it("reads durations", () => {
    expect(parseDuration("90")).toBe(90);
    expect(parseDuration("30m")).toBe(1800);
    expect(parseDuration("1h30m")).toBe(5400);
    expect(parseDuration("7D")).toBe(604_800);
    expect(parseDuration("soon")).toBeNull();
    expect(parseDuration("1.5h")).toBeNull();
    expect(expiresInSeconds("4h")).toBe(14_400);
    expect(code(() => expiresInSeconds("59s"))).toBe("expires_in_invalid");
    expect(code(() => expiresInSeconds("8d"))).toBe("expires_in_invalid");
  });

  it("takes https links only", () => {
    expect(checkUrl("https://ci.example.com/1")).toBe("https://ci.example.com/1");
    expect(code(() => checkUrl("http://ci.example.com"))).toBe("url_invalid");
    expect(code(() => checkUrl("ci.example.com"))).toBe("url_invalid");
  });

  it("makes a new idempotency key per call, or checks a given one", () => {
    const a = idempotencyKey(undefined);
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(idempotencyKey(undefined)).not.toBe(a);
    expect(idempotencyKey("deploy-4821")).toBe("deploy-4821");
    expect(code(() => idempotencyKey("two words"))).toBe("idempotency_key_invalid");
    expect(code(() => idempotencyKey("x".repeat(256)))).toBe("idempotency_key_invalid");
  });

  it("checks post ids", () => {
    expect(checkPostId(" 0193F0A9-4D2E-7C11-B0A1-6F5E4D3C2B1A ")).toBe(
      "0193f0a9-4d2e-7c11-b0a1-6f5e4d3c2b1a",
    );
    expect(code(() => checkPostId("42"))).toBe("post_id_invalid");
  });
});

describe("readBody", () => {
  const dir = mkdtempSync(join(tmpdir(), "beepy-body-"));

  it("reads stdin, a file, or the value itself", async () => {
    const { rt } = fakeRuntime({ readStdin: () => Promise.resolve('{"rate":0.07}') });
    writeFileSync(join(dir, "build.log"), "step 1\nstep 2\n");
    expect(await readBody(rt, "-")).toBe('{"rate":0.07}');
    expect(await readBody(rt, `@${join(dir, "build.log")}`)).toBe("step 1\nstep 2\n");
    expect(await readBody(rt, "plain words")).toBe("plain words");
  });

  it("refuses a missing file and one larger than 256 KB", async () => {
    const { rt } = fakeRuntime();
    writeFileSync(join(dir, "big.log"), "x".repeat(MAX_INPUT_BYTES + 1));
    writeFileSync(join(dir, "fits.log"), "x".repeat(MAX_INPUT_BYTES));
    await expect(readBody(rt, `@${join(dir, "nope.log")}`)).rejects.toMatchObject({
      code: "body_file_unreadable",
    });
    await expect(readBody(rt, `@${join(dir, "big.log")}`)).rejects.toMatchObject({
      code: "input_too_large",
    });
    expect((await readBody(rt, `@${join(dir, "fits.log")}`)).length).toBe(MAX_INPUT_BYTES);
  });
});

describe("chooseChannel", () => {
  const none = () => Promise.reject(new Error("must not list"));
  const one = keyInfo({ channels: [{ id: PAYMENTS, name: "Payments" }] });
  const opt = (value: string): WantedChannel => ({ value, source: "option" });
  const reached = [
    { id: PAYMENTS, name: "Payments", recipients: "team" as const, default: false },
    { id: DEPLOYS, name: "Deploys", recipients: "team" as const, default: true },
  ];

  it("lets the API imply a key's only channel and names it", async () => {
    const choice = await chooseChannel(one, undefined, none);
    expect(choice.channelId).toBeUndefined();
    expect(choice.names.get(PAYMENTS)).toBe("Payments");
    expect((await chooseChannel(null, undefined, none)).channelId).toBeUndefined();
  });

  it("needs --channel when the key reaches more than one", async () => {
    await expect(chooseChannel(keyInfo(), undefined, none)).rejects.toMatchObject({
      code: "channel_required",
      items: ["Payments", "Deploys"],
    });
    const all = keyInfo({ channel_access: "all", channels: null });
    await expect(chooseChannel(all, undefined, none)).rejects.toMatchObject({
      code: "channel_required",
      items: [],
    });
  });

  it("finds a channel by name in the key's list, any case", async () => {
    expect((await chooseChannel(keyInfo(), opt(" deploys "), none)).channelId).toBe(DEPLOYS);
    await expect(chooseChannel(keyInfo(), opt("Ops"), none)).rejects.toMatchObject({
      code: "channel_not_found",
      items: ["Payments", "Deploys"],
    });
    const twins = keyInfo({
      channels: [
        { id: PAYMENTS, name: "Ops" },
        { id: DEPLOYS, name: "ops" },
      ],
    });
    await expect(chooseChannel(twins, opt("Ops"), none)).rejects.toMatchObject({
      code: "channel_ambiguous",
      items: [`Ops (${PAYMENTS})`, `ops (${DEPLOYS})`],
    });
  });

  it("takes an id as it is", async () => {
    const choice = await chooseChannel(null, opt(DEPLOYS.toUpperCase()), none);
    expect(choice.channelId).toBe(DEPLOYS);
  });

  it("lists channels for a name only when a key that reaches all may list them", async () => {
    const all = keyInfo({ channel_access: "all", channels: null });
    await expect(chooseChannel(all, opt("Deploys"), none)).rejects.toMatchObject({
      code: "channel_needs_id",
    });
    const reader = keyInfo({
      channel_access: "all",
      channels: null,
      scopes: ["posts:write", "channels:read"],
    });
    const choice = await chooseChannel(reader, opt("Deploys"), () =>
      Promise.resolve([{ id: DEPLOYS, name: "Deploys" }]),
    );
    expect(choice).toMatchObject({ channelId: DEPLOYS });
    expect(choice.names.get(DEPLOYS)).toBe("Deploys");
  });

  it("leaves the channel to the key when it has a default", async () => {
    const info = keyInfo({ default_channel: { id: DEPLOYS, name: "Deploys" } });
    const choice = await chooseChannel(info, undefined, none);
    expect(choice.channelId).toBeUndefined();
    expect(choice.names.get(DEPLOYS)).toBe("Deploys");
  });

  it("finds names for a key that reaches all channels in the channels it reaches", async () => {
    const all = keyInfo({
      channel_access: "all",
      channels: null,
      reached_channels: reached,
      reached_count: 2,
    });
    expect((await chooseChannel(all, opt("deploys"), none)).channelId).toBe(DEPLOYS);
    await expect(chooseChannel(all, undefined, none)).rejects.toMatchObject({
      code: "channel_required",
      items: ["Payments", "Deploys"],
    });
  });

  it("refuses a key that reaches no channel before sending", async () => {
    const empty = keyInfo({ reached_channels: [], reached_count: 0 });
    await expect(chooseChannel(empty, undefined, none)).rejects.toMatchObject({
      code: "key_has_no_channels",
    });
  });

  it("sends the default kept on this computer by id, and stops when the key no longer reaches it", async () => {
    const local: WantedChannel = { value: DEPLOYS, source: "local", name: "Deploys" };
    const info = keyInfo({ reached_channels: reached, reached_count: 2 });
    expect(await chooseChannel(info, local, none)).toMatchObject({ channelId: DEPLOYS });
    expect((await chooseChannel(null, local, none)).names.get(DEPLOYS)).toBe("Deploys");
    const gone = keyInfo({ reached_channels: reached.slice(0, 1), reached_count: 1 });
    await expect(chooseChannel(gone, local, none)).rejects.toMatchObject({
      code: "channel_default_gone",
    });
  });
});

describe("wantedChannel", () => {
  const local = { id: DEPLOYS, name: "Deploys" };

  it("takes --channel, then BEEPY_CHANNEL, then the default on this computer", () => {
    expect(wantedChannel("Ops", "Alerts", local)).toEqual({ value: "Ops", source: "option" });
    expect(wantedChannel(undefined, " Alerts ", local)).toEqual({ value: "Alerts", source: "env" });
    expect(wantedChannel(undefined, "", local)).toEqual({
      value: DEPLOYS,
      source: "local",
      name: "Deploys",
    });
    expect(wantedChannel(undefined, undefined, null)).toBeUndefined();
  });

  it("checks BEEPY_CHANNEL like --channel", () => {
    expect(() => wantedChannel(undefined, "x".repeat(61), null)).toThrow(
      expect.objectContaining({ code: "channel_name_invalid" }),
    );
  });
});

describe("retries", () => {
  const problem = (status: number, c: string, retryAfterS: number | null = null) =>
    new ApiError(
      status,
      { type: "t", title: "x", status, code: c as never, request_id: "r" },
      "r",
      retryAfterS,
    );

  it("tries again only when another call can help", () => {
    expect(retryDelayS(new NetworkError("https://api.beepy.io", "timeout"), 1)).toBe(1);
    expect(retryDelayS(new NetworkError("https://api.beepy.io", "ECONNRESET"), 2)).toBe(2);
    expect(retryDelayS(problem(502, "internal_error"), 1)).toBe(1);
    expect(retryDelayS(problem(503, "service_unavailable", 3), 1)).toBe(3);
    expect(retryDelayS(problem(429, "rate_limited", 4), 1)).toBe(4);
    expect(retryDelayS(problem(409, "idempotency_in_progress"), 1)).toBe(1);
    expect(retryDelayS(problem(429, "rate_limited", 30), 1)).toBeNull();
    expect(retryDelayS(problem(503, "feature_paused", 2), 1)).toBeNull();
    expect(retryDelayS(problem(429, "limit_exceeded", 2), 1)).toBeNull();
    expect(retryDelayS(problem(422, "validation_failed"), 1)).toBeNull();
    expect(retryDelayS(new CliError("not_signed_in"), 1)).toBeNull();
  });

  it(`stops after ${String(MAX_TRIES)} tries and waits as told`, async () => {
    const waits: number[] = [];
    const { rt } = fakeRuntime({
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
    let calls = 0;
    const failing = () => {
      calls += 1;
      return Promise.reject(new NetworkError("https://api.beepy.io", "ECONNREFUSED"));
    };
    await expect(withRetries(rt, failing)).rejects.toBeInstanceOf(NetworkError);
    expect(calls).toBe(MAX_TRIES);
    expect(waits).toEqual([1000, 2000]);
  });
});

describe("outside text", () => {
  it("drops control and bidi characters and makes one line", () => {
    expect(clean("Deploy\x1b[31m done‮!\r\nnext\tline\u0007")).toBe("Deploy[31m done! next line");
  });

  it("cuts the text, not the frame, to fit the width", () => {
    const line = fitLine((title) => `✓ Sent "${title}" to Ops`, "a".repeat(100), 40, "…");
    expect(line).toBe(`✓ Sent "${"a".repeat(23)}…" to Ops`);
    expect(line.length).toBe(40);
    expect(fitLine((x) => `[${x}]`, "short", 40, "…")).toBe("[short]");
    expect(fitLine((x) => `${"#".repeat(50)}${x}`, "👩‍💻👩‍💻👩‍💻", 40, "…")).toBe(`${"#".repeat(50)}👩‍💻…`);
  });
});
