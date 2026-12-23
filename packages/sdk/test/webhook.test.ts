// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { createHmac } from "node:crypto";
import http from "node:http";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approved, BeepyWebhookError, Webhook } from "../src/index.js";
import { caught, withServer } from "./helpers.js";

// Made here, so that no text in this file looks like a secret.
const RAW_SECRET = "kit-example-key-not-a-real-one!!";
const SECRET = `whsec_${btoa(RAW_SECRET)}`;
const ID = "msg_2fKitExample0002";
const SIGNED_AT = 1796271760;
const EVENT = {
  type: "post.confirmed",
  timestamp: "2026-12-03T04:22:40Z",
  data: { recipients: 4 },
};
const BODY = JSON.stringify(EVENT);

type Headers3 = Record<"webhook-id" | "webhook-timestamp" | "webhook-signature", string>;

/** The signature as Node.js makes it, not the code under test. */
const sign = (body: string | Uint8Array, id = ID, at: string | number = SIGNED_AT) =>
  `v1,${createHmac("sha256", RAW_SECRET)
    .update(`${id}.${String(at)}.`)
    .update(body)
    .digest("base64")}`;

const headersFor = (body: string | Uint8Array, over: Partial<Headers3> = {}): Headers3 => ({
  "webhook-id": ID,
  "webhook-timestamp": String(SIGNED_AT),
  "webhook-signature": sign(body),
  ...over,
});

const verify = (body: string, over: Partial<Headers3> = {}, webhook = new Webhook(SECRET)) =>
  webhook.verify(body, headersFor(body, over));

const at = (seconds: number) => vi.setSystemTime(seconds * 1000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(SIGNED_AT + 30);
});
afterEach(() => vi.useRealTimers());

describe("an event that Beepy signed", () => {
  it("comes back as it was sent, with the ID of its header", async () => {
    expect(await verify(BODY)).toEqual({ id: ID, ...EVENT, ask: null, run: null });
  });

  it("is read as it was checked, also when the caller's buffer is handed on meanwhile", async () => {
    const payload = new TextEncoder().encode(BODY).buffer;
    const checked = new Webhook(SECRET).verify(payload, headersFor(BODY));
    structuredClone(payload, { transfer: [payload] });
    expect(payload.byteLength).toBe(0);
    expect(await checked).toMatchObject(EVENT);
  });

  it("is accepted with a signature made elsewhere", async () => {
    const headers = headersFor("", {
      "webhook-signature": "v1,CfTijSqw1BXhPhDpYepvv77Xl3ScWuVJloXYL58cxZ4=",
    });
    // The signature is good, so what is wrong is the body.
    expect(await caught(new Webhook(SECRET).verify("not json", headers))).toMatchObject({
      reason: "bad_payload",
    });
    expect(await caught(new Webhook(SECRET).verify("not jsom", headers))).toMatchObject({
      reason: "no_matching_signature",
    });
  });

  it("carries its ask and its run", async () => {
    const answer = { answers: { confirm: { options: ["approve"] } } };
    const ask = { id: "a1", title: "Ship it?", status: "answered", answer };
    const asked = await verify(JSON.stringify({ ...EVENT, type: "ask.answered", data: { ask } }));
    expect(asked.ask).toEqual(ask);
    expect(asked.run).toBeNull();
    expect(approved(asked.ask)).toBe(true);
    const run = { id: "r1", status: "succeeded" };
    const ended = await verify(JSON.stringify({ ...EVENT, type: "run.ended", data: { run } }));
    expect([ended.ask, ended.run]).toEqual([null, run]);
  });

  it("may have a type nobody knows yet", async () => {
    const body = JSON.stringify({ ...EVENT, type: "post.archived" });
    expect(await verify(body)).toMatchObject({ type: "post.archived", data: EVENT.data });
  });

  it("only its type decides that it is one; a field of a wrong type reads as empty", async () => {
    const ask = {
      id: "a1",
      status: "answered",
      answer: { answers: { confirm: { options: [null] } } },
    };
    const got = await verify(
      JSON.stringify({ type: "x", timestamp: 7, data: { ask, run: "soon" } }),
    );
    expect(got).toEqual({
      id: ID,
      type: "x",
      timestamp: "",
      data: { ask, run: "soon" },
      ask: null,
      run: null,
    });
    for (const data of [undefined, null, "a", [1]])
      expect((await verify(JSON.stringify({ type: "x", data }))).data).toEqual({});
  });

  it("is read from bytes, from text and from an ArrayBuffer", async () => {
    const body = ' { "type" : "post.on_it",\n\t"data":{"name":"Zoë Łukasz ✓ 🚀"} }\n';
    const bytes = new TextEncoder().encode(body);
    const inside = new Uint8Array(bytes.length + 8);
    inside.set(bytes, 4);
    for (const payload of [body, bytes, Buffer.from(body), bytes.buffer, inside.subarray(4, -4)]) {
      const event = await new Webhook(SECRET).verify(payload, headersFor(body));
      expect(event.data).toEqual({ name: "Zoë Łukasz ✓ 🚀" });
    }
  });

  it("is what was signed, also when the buffer changes meanwhile", async () => {
    const bytes = Buffer.from(BODY);
    const pending = new Webhook(SECRET).verify(bytes, headersFor(BODY));
    bytes.write("post.forged!!!", BODY.indexOf("post."));
    expect(await pending).toMatchObject(EVENT);
  });

  it("comes through a real server, from the headers of Node.js and of fetch", async () => {
    const events: unknown[] = [];
    const hits = await withServer(
      (req, res) => {
        const parts: Buffer[] = [];
        req.on("data", (part: Buffer) => parts.push(part));
        req.on("end", () => {
          void new Webhook(SECRET).verify(Buffer.concat(parts), req.headers).then((event) => {
            events.push(event);
            res.end();
          });
        });
      },
      async (baseUrl) => {
        const request = { method: "POST", body: BODY, headers: headersFor(BODY) };
        await fetch(baseUrl, request);
        const { headers } = new Request(baseUrl, request);
        events.push(await new Webhook(SECRET).verify(BODY, headers));
      },
    );
    expect(hits).toBe(1);
    expect(events).toEqual([expect.objectContaining(EVENT), expect.objectContaining(EVENT)]);
    expect(http.METHODS).toContain("POST");
  });
});

describe("the headers", () => {
  it("count in any case; a name that is there twice counts once, the first", async () => {
    const upper = Object.fromEntries(
      Object.entries(headersFor(BODY)).map(([name, value]) => [name.toUpperCase(), value]),
    );
    const webhook = new Webhook(SECRET);
    for (const headers of [
      upper,
      new Map(Object.entries(upper)),
      Object.entries(headersFor(BODY)),
      { ...headersFor(BODY), "Webhook-Id": "other" },
      { ...headersFor(BODY), "webhook-id": [ID, "other"] },
    ])
      expect((await webhook.verify(BODY, headers)).id).toBe(ID);
    const other = { "Webhook-Id": "other", ...headersFor(BODY) };
    expect(await caught(webhook.verify(BODY, other))).toMatchObject({
      reason: "no_matching_signature",
    });
  });

  it("are all three needed", async () => {
    for (const name of Object.keys(headersFor(BODY))) {
      for (const value of ["", undefined, null, 5, []]) {
        const headers = { ...headersFor(BODY), [name]: value };
        expect(await caught(new Webhook(SECRET).verify(BODY, headers))).toMatchObject({
          name: "BeepyWebhookError",
          message: "missing_header",
          reason: "missing_header",
        });
      }
    }
  });

  it("the time is 1 to 15 digits, also when it was signed like that", async () => {
    const times = ["yesterday", "+1796271760", "1796271760.5", "1e9", "0x6b", "1796271760\n"];
    for (const time of [...times, " 1796271760", "١٧٩٦٢٧١٧٦٠", "1".repeat(16)]) {
      const over = { "webhook-timestamp": time, "webhook-signature": sign(BODY, ID, time) };
      expect(await caught(verify(BODY, over))).toMatchObject({ reason: "bad_timestamp" });
    }
  });

  it("the time may be off by the tolerance, parts of a second counted, and no more", async () => {
    const reasonAt = async (seconds: number, webhook?: Webhook) => {
      at(seconds);
      const got = await caught(verify(BODY, {}, webhook));
      return got instanceof BeepyWebhookError ? got.reason : got;
    };
    for (const off of [300, 299.6, -300, -299.6])
      expect(await reasonAt(SIGNED_AT + off)).toBe("no error");
    for (const off of [300.4, 301, -300.4, -301, 1e9])
      expect(await reasonAt(SIGNED_AT + off)).toBe("timestamp_out_of_tolerance");
    const strict = new Webhook(SECRET, { toleranceS: 0.5 });
    expect(await reasonAt(SIGNED_AT + 0.4, strict)).toBe("no error");
    expect(await reasonAt(SIGNED_AT + 0.6, strict)).toBe("timestamp_out_of_tolerance");
  });

  it("one good v1 signature is enough; every other entry is passed over", async () => {
    const good = sign(BODY);
    const old = `v1,${btoa("x".repeat(32))}`;
    for (const signature of [
      `${old} ${good}`,
      `${good} ${old}`,
      `v2,AAAA v1,*** v1, v1 , ${good}`,
      `  ${good}  `,
    ])
      expect((await verify(BODY, { "webhook-signature": signature })).id).toBe(ID);
    for (const signature of [
      old,
      good.replace("v1,", "v2,"),
      good.replace("v1,", ""),
      good.replace("v1,", "V1,"),
      good.slice(0, -1),
      good.slice(0, 20),
      `${good}AAAA`,
      `v1,${good}`,
      "v1,",
      "v1",
    ])
      expect(await caught(verify(BODY, { "webhook-signature": signature }))).toMatchObject({
        reason: "no_matching_signature",
      });
  });
});

describe("an event that is not Beepy's, or was changed", () => {
  it("does not match", async () => {
    const wrong = async (over: Partial<Headers3>, body = BODY, webhook = new Webhook(SECRET)) => {
      const error = await caught(webhook.verify(body, headersFor(BODY, over)));
      expect(error).toBeInstanceOf(BeepyWebhookError);
      expect(error).toMatchObject({ reason: "no_matching_signature" });
    };
    await wrong({}, `${BODY} `);
    await wrong({}, BODY.replace("4", "5"));
    await wrong({}, "");
    await wrong({ "webhook-id": "msg_other" });
    await wrong({ "webhook-timestamp": String(SIGNED_AT + 1) });
    await wrong({}, BODY, new Webhook(`whsec_${btoa("another-key-that-is-not-real-too")}`));
  });

  it("is no event when the signed body is none", async () => {
    const bodies = ["", "not json", "[]", "null", '"type"', "{}", '{"type":null}', '{"type":7}'];
    for (const body of bodies)
      expect(await caught(verify(body))).toMatchObject({ reason: "bad_payload" });
    const notText = new Uint8Array([0x7b, 0xff, 0x7d]);
    const error = await caught(new Webhook(SECRET).verify(notText, headersFor(notText)));
    expect(error).toMatchObject({ reason: "bad_payload" });
  });
});

it("a signature or a secret of any length is only a wrong one", async () => {
  const long = "A".repeat(20_000_000);
  expect(await caught(verify(BODY, { "webhook-signature": `v1,${long}` }))).toMatchObject({
    reason: "no_matching_signature",
  });
  expect(() => new Webhook(`${long}*`)).toThrow(/^bad_secret$/);
});

describe("a mistake in the calling code", () => {
  it("a parsed body, or headers that are none, are a TypeError that says so", async () => {
    const webhook = new Webhook(SECRET);
    for (const payload of [EVENT, undefined, null, 5, [1]] as unknown as string[])
      expect(await caught(webhook.verify(payload, headersFor(BODY)))).toEqual(
        new TypeError(
          "payload must be the raw body as received, in bytes or text, not parsed JSON",
        ),
      );
    const flat = ["webhook-id", ID];
    for (const headers of [undefined, null, "a", 5, flat] as unknown as Headers3[])
      expect(await caught(webhook.verify(BODY, headers))).toEqual(
        new TypeError("headers must be the headers of the request: an object, a Map or Headers"),
      );
  });

  it("a secret that is missing, empty or not base64 is refused when the Webhook is made", () => {
    const secrets = [
      "",
      " ",
      "whsec_",
      "whsec_not*base64",
      "whsec_YWJ",
      "whsec_YW Jj",
      "a===",
      "=",
    ];
    for (const secret of [...secrets, undefined, null, 5] as string[]) {
      const make = () => new Webhook(secret);
      expect(make).toThrow(BeepyWebhookError);
      expect(make).toThrow(/^bad_secret$/);
    }
  });

  it("a secret works without whsec_ and with white space around it", async () => {
    for (const secret of [btoa(RAW_SECRET), ` ${SECRET}\n`])
      expect((await verify(BODY, {}, new Webhook(secret))).id).toBe(ID);
  });

  it("a tolerance that would let everything or nothing through is a TypeError", () => {
    for (const toleranceS of [0, -1, Number.NaN, Infinity, "300", null] as number[])
      expect(() => new Webhook(SECRET, { toleranceS })).toThrow(TypeError);
    // The seconds given in place of the options would be passed over.
    for (const options of [60, null, "60"] as unknown as object[])
      expect(() => new Webhook(SECRET, options)).toThrow(TypeError);
  });

  it("the secret is in nothing that is printed", async () => {
    const webhook = new Webhook(SECRET);
    const error = await caught(webhook.verify("x", headersFor("y")));
    const texts = [webhook, error].flatMap((x) => [
      inspect(x, { depth: 9, showHidden: true }),
      JSON.stringify(x),
      String(x),
    ]);
    for (const text of texts) {
      expect(text).not.toContain(SECRET.slice(6));
      expect(text).not.toContain(RAW_SECRET);
      expect(text).not.toContain("107, 105, 116");
    }
  });
});
