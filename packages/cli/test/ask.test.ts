// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Ask, AskAnswer } from "@beepyio/sdk";
import { describe, expect, it } from "vitest";
import type { Runtime } from "../src/core/runtime.js";
import { run } from "../src/program.js";
import {
  asSent,
  fakeRuntime,
  json,
  keyInfo,
  LIVE_KEY,
  problem,
  recordingIo,
  type Handler,
} from "./helpers.js";

const PAYMENTS = "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a99";
const ASK_ID = "0193f0a9-1111-7aaa-8bbb-000000000001";
const POST_ID = "0193f0a9-1111-7aaa-8bbb-000000000002";
const ONE_CHANNEL = keyInfo({ channels: [{ id: PAYMENTS, name: "Deploys" }] });
const CREATED = "2026-12-09T14:42:00Z";
const START = Date.parse(CREATED);

const CONFIRM = {
  key: "confirm",
  options: [
    { key: "approve", label: "Approve", recommended: true },
    { key: "deny", label: "Deny", recommended: false },
  ],
  multi: false,
  allow_text: false,
};

function pending(over: Partial<Ask> = {}): Ask {
  return {
    id: ASK_ID,
    post_id: POST_ID,
    channel_id: PAYMENTS,
    kind: "other",
    title: "Deploy web-panel@main to prod?",
    text: null,
    questions: [CONFIRM],
    ref: null,
    tags: [],
    tone: "neutral",
    status: "pending",
    expires_at: "2026-12-09T14:52:00Z",
    answer: null,
    created_at: CREATED,
    ...over,
  };
}

function answer(over: Partial<AskAnswer> = {}): AskAnswer {
  return {
    answers: { confirm: { options: ["approve"] } },
    answered_by: { first_name: "Dana", last_name: "Whitfield" },
    answered_at: "2026-12-09T14:43:12Z",
    answered_as: "recipient",
    source: "app",
    ...over,
  };
}

const answered = (over: Partial<AskAnswer> = {}, ask: Partial<Ask> = {}) =>
  pending({ status: "answered", answer: answer(over), ...ask });

type Step = Response | (() => Response | Promise<Response>);

interface Calls {
  readonly created: { body: Record<string, unknown>; idempotencyKey: string | null }[];
  readonly paths: string[];
}

/**
 * `GET /v1/key`, `POST /v1/asks` (answers `create`), then each `GET …/wait` takes the next step (the last one
 * repeats), and `GET /v1/asks/{id}` answers `final`.
 */
function asksApi(o: {
  info?: ReturnType<typeof keyInfo>;
  create?: (body: Record<string, unknown>) => Response;
  waits?: readonly Step[];
  final?: Step;
}): { handler: Handler; calls: Calls } {
  const calls: Calls = { created: [], paths: [] };
  let waitIndex = 0;
  const take = async (step: Step | undefined) =>
    step === undefined
      ? problem(404, "not_found", "Not found.")
      : typeof step === "function"
        ? step()
        : step.clone();
  const handler: Handler = async (request) => {
    const path = new URL(request.url).pathname;
    calls.paths.push(`${request.method} ${path}`);
    if (request.headers.get("Authorization") !== `Bearer ${LIVE_KEY}`)
      return problem(401, "invalid_api_key", "The API key is not valid.");
    if (path === "/v1/key") return json(200, o.info ?? ONE_CHANNEL);
    if (path === "/v1/asks" && request.method === "POST") {
      const body = (await request.clone().json()) as Record<string, unknown>;
      calls.created.push({ body, idempotencyKey: request.headers.get("Idempotency-Key") });
      return asSent(request, o.create === undefined ? json(201, pending()) : o.create(body));
    }
    if (path === `/v1/asks/${ASK_ID}/wait`) {
      const waits = o.waits ?? [];
      const step = waits[Math.min(waitIndex, waits.length - 1)];
      waitIndex += 1;
      return take(step);
    }
    if (path === `/v1/asks/${ASK_ID}`) return take(o.final);
    return problem(404, "not_found", "Not found.");
  };
  return { handler, calls };
}

/** A machine whose clock moves only when the CLI sleeps (or a step moves it). */
function clockSetup(api: Handler, env: Record<string, string> = {}) {
  let now = START;
  const slept: number[] = [];
  let interrupt: (() => void) | null = null;
  const { rt, requests } = fakeRuntime({
    api,
    now: () => now,
    sleep: (ms) => {
      slept.push(ms);
      now += ms;
      return Promise.resolve();
    },
    onInterrupt: (handler) => {
      interrupt = handler;
      return () => {
        interrupt = null;
        return Promise.resolve();
      };
    },
    env: { BEEPY_API_KEY: LIVE_KEY, TZ: "UTC", ...env },
  });
  return {
    rt,
    requests,
    slept,
    advance: (ms: number) => {
      now += ms;
    },
    interrupt: () => interrupt?.(),
  };
}

describe("beepy ask: the question", () => {
  it("--confirm --no-wait sends Approve / Deny, prints the ask id and exits 4, never 0", async () => {
    const api = asksApi({});
    const { rt } = clockSetup(api.handler);
    const io = recordingIo();
    const argv = ["ask", "--confirm", "Deploy web-panel@main to prod?", "--no-wait"];
    expect(await run(argv, io, rt)).toBe(4);
    expect(api.calls.created[0]?.body).toEqual({
      title: "Deploy web-panel@main to prod?",
      questions: [CONFIRM],
      kind: "other",
      expires_in: 3600,
    });
    expect(api.calls.created[0]?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(io.stdout()).toBe(
      "? Deploy web-panel@main to prod?\n" +
        "  Sent to Hugsy › #Deploys · Approve or Deny in Beepy\n" +
        `  Ask ${ASK_ID}\n`,
    );
    expect(io.stderr()).toBe(
      "  Not waiting (--no-wait): nobody has approved yet, so the exit code is 4.\n",
    );
    expect(api.calls.paths).toEqual(["GET /v1/key", "POST /v1/asks"]);
  });

  it("builds 2–4 options, with free text when asked, and sends every option the API takes", async () => {
    const api = asksApi({ info: keyInfo() });
    const { rt } = clockSetup(api.handler);
    const code = await run(
      [
        "ask",
        "Deploy where?",
        "web-panel@main passed CI",
        "--option",
        "stg=Staging",
        "--option",
        "prod = Production",
        "--allow-text",
        "--channel",
        "deploys",
        "--expires-in",
        "30m",
        "--kind",
        "deploy",
        "--ref",
        "job-8841",
        "--priority",
        "urgent",
        "--tone",
        "warning",
        "--tag",
        "deploy",
        "--url",
        "https://ci.example.com/8841",
        "--idempotency-key",
        "deploy-8841",
      ],
      recordingIo(),
      rt,
    );
    expect(code).toBe(0);
    expect(api.calls.created[0]).toEqual({
      idempotencyKey: "deploy-8841",
      body: {
        title: "Deploy where?",
        text: "web-panel@main passed CI",
        questions: [
          {
            key: "answer",
            options: [
              { key: "stg", label: "Staging", recommended: false },
              { key: "prod", label: "Production", recommended: false },
            ],
            multi: false,
            allow_text: true,
          },
        ],
        channel_id: "0193f0a2-7b1c-7d3e-9a4f-2c5d6e7f8a98",
        priority: "urgent",
        tone: "warning",
        tags: ["deploy"],
        url: "https://ci.example.com/8841",
        expires_in: 1800,
        kind: "deploy",
        ref: "job-8841",
      },
    });
  });

  it("asks a free-text question, with the text under it from stdin for --body -", async () => {
    const api = asksApi({});
    const { rt } = clockSetup(api.handler);
    const piped: Runtime = {
      ...rt,
      stdinIsPiped: true,
      readStdin: () => Promise.resolve("v2.4 ships today\nwith dark mode\n"),
    };
    const io = recordingIo();
    const argv = ["ask", "Anything for the release notes?", "--allow-text", "--body", "-"];
    expect(await run(argv, io, piped)).toBe(0);
    expect(api.calls.created[0]?.body).toMatchObject({
      title: "Anything for the release notes?",
      text: "v2.4 ships today\nwith dark mode",
      questions: [{ key: "answer", multi: false, allow_text: true }],
    });
    expect(io.stdout()).toContain("  Sent to Hugsy › #Deploys · Answer in Beepy\n");
  });

  it("never reads stdin without --body -, so an open pipe does not hang it", async () => {
    const api = asksApi({});
    const { rt } = clockSetup(api.handler);
    let reads = 0;
    const openPipe: Runtime = {
      ...rt,
      stdinIsPiped: true,
      readStdin: () => {
        reads += 1;
        return new Promise<string>(() => undefined);
      },
    };
    const noWait = ["--confirm", "--no-wait"];
    expect(await run(["ask", "Deploy?", ...noWait], recordingIo(), openPipe)).toBe(4);
    expect(await run(["ask", "Deploy?", "Text", ...noWait], recordingIo(), openPipe)).toBe(4);
    const missing = recordingIo();
    expect(await run(["ask", "--confirm"], missing, openPipe)).toBe(64);
    expect(missing.stderr()).toBe(
      '✗ The ask needs a question.\n  For example: beepy ask "Deploy?" --confirm --wait\n',
    );
    expect(reads).toBe(0);
    expect(api.calls.created.map((call) => call.body.text)).toEqual([undefined, "Text"]);
  });

  it("shows an example of a whole ask when the answers are missing, in the highlight role", async () => {
    const { rt } = clockSetup(asksApi({}).handler);
    const io = recordingIo();
    const coloured: Runtime = { ...rt, env: { ...rt.env, FORCE_COLOR: "1" } };
    expect(await run(["ask", "Deploy?"], io, coloured)).toBe(64);
    expect(io.stderr()).toContain(
      '\x1b[2mFor example:\x1b[22m \x1b[1mbeepy ask "Deploy?" --confirm --wait\x1b[22m',
    );
    const plain = recordingIo();
    expect(await run(["ask", "Deploy?"], plain, rt)).toBe(64);
    expect(plain.stderr()).toBe(
      "✗ The question needs answers: --confirm, 2 to 4 --option, or --allow-text.\n" +
        '  For example: beepy ask "Deploy?" --confirm --wait\n',
    );
  });

  it.each([
    [
      ["ask", "Deploy?"],
      "The question needs answers: --confirm, 2 to 4 --option, or --allow-text.",
    ],
    [["ask", "Deploy?", "--confirm", "--allow-text"], "--confirm is Approve / Deny only"],
    [
      ["ask", "Deploy?", "--option", "Yes"],
      '--option takes key=Label (key: a-z 0-9 _ -, up to 32), not "Yes".',
    ],
    [["ask", "Deploy?", "--option", "Y=Yes", "--option", "n=No"], 'not "Y=Yes"'],
    [["ask", "Deploy?", "--option", "y=Yes"], "An ask takes 2 to 4 --option, not 1."],
    [
      ["ask", "Deploy?", ...["a", "b", "c", "d", "e"].flatMap((k) => ["--option", `${k}=${k}`])],
      "not 5.",
    ],
    [
      ["ask", "Deploy?", "--option", "y=Yes", "--option", "y=Sure"],
      'Two --option have the key "y".',
    ],
    [
      ["ask", "Deploy?", "--confirm", "--wait=forever"],
      '--wait takes 1s to 7d, such as 10m or 1h, not "forever".',
    ],
    [
      ["ask", "--confirm", "--wait", "Deploy?"],
      "Write --wait=10m, or put --wait after the question.",
    ],
    [["ask", "Deploy?", "--confirm", "--kind", "Deploy!"], "--kind takes a-z 0-9 _ only"],
    [["ask", "Deploy?", "--confirm", "--ref", ""], "--ref takes 1 to 128 characters."],
    [["ask", "Deploy?", "--confirm", "--expires-in", "30s"], "--expires-in takes 1m to 7d"],
    [["ask", "--confirm"], "The ask needs a question."],
  ])("refuses %j with exit 64 before calling the API", async (args, text) => {
    const api = asksApi({});
    const { rt, requests } = clockSetup(api.handler);
    const io = recordingIo();
    expect(await run(args, io, rt)).toBe(64);
    expect(io.stderr()).toContain(text);
    expect(requests).toHaveLength(0);
  });

  it("lists the option keys when --test-answer names none of them", async () => {
    const { rt } = clockSetup(asksApi({}).handler);
    const io = recordingIo();
    const code = await run(["ask", "Deploy?", "--confirm", "--test-answer", "yes"], io, rt);
    expect(code).toBe(64);
    expect(io.stderr()).toBe(
      '✗ --test-answer "yes" is not an option key of this ask.\n  Options: approve, deny\n',
    );
    const asJson = recordingIo();
    await run(["ask", "Deploy?", "--confirm", "--test-answer", "yes", "--json"], asJson, rt);
    expect(JSON.parse(asJson.stdout())).toMatchObject({ options: ["approve", "deny"] });
  });

  it("needs --channel when the key reaches several channels (64)", async () => {
    const { rt } = clockSetup(asksApi({ info: keyInfo() }).handler);
    const io = recordingIo();
    expect(await run(["ask", "Deploy?", "--confirm"], io, rt)).toBe(64);
    expect(io.stderr()).toContain("Channels: Payments, Deploys");
  });

  it("says asks are not on the Free plan (exit 1)", async () => {
    const api = asksApi({
      create: () => problem(402, "plan_required", "This needs a paid plan."),
    });
    const { rt } = clockSetup(api.handler);
    const io = recordingIo();
    expect(await run(["ask", "Deploy?", "--confirm", "--wait"], io, rt)).toBe(1);
    expect(io.stderr()).toBe(
      "✗ This needs a paid plan. (402 plan_required)\n" +
        "  Asks are not on the Free plan.\n" +
        "  Request ID: req-1\n",
    );
    expect(io.stdout()).toBe("");
  });

  it("marks a test key's ask TEST and sends the answer Beepy gives with --test-answer", async () => {
    const api = asksApi({
      create: () => json(201, pending({ dry_run: true })),
      waits: [
        json(
          200,
          answered(
            {
              source: "test",
              answered_by: null,
              answered_at: "2026-12-09T14:42:02Z",
              answers: { confirm: { options: ["deny"] } },
            },
            { dry_run: true },
          ),
        ),
      ],
    });
    const { rt } = clockSetup(api.handler);
    const io = recordingIo();
    const code = await run(
      ["ask", "Deploy?", "--confirm", "--test-answer", "deny", "--wait"],
      io,
      rt,
    );
    expect(code).toBe(5);
    expect(api.calls.created[0]?.body.test_outcome).toEqual({
      status: "answered",
      answers: { confirm: { options: ["deny"] } },
      after_s: 2,
    });
    expect(io.stderr()).toContain("  TEST · test key: Beepy answers it; nobody is asked.\n");
    expect(io.stdout()).toBe("✗ Denied by Beepy (TEST) after 2s\n");
  });

  it("says nobody is asked for a test key's ask without --test-answer", async () => {
    const api = asksApi({ create: () => json(201, pending({ dry_run: true })) });
    const { rt } = clockSetup(api.handler);
    const io = recordingIo();
    expect(await run(["ask", "Deploy?", "--confirm", "--no-wait"], io, rt)).toBe(4);
    expect(io.stdout()).toContain("  TEST · test key: nobody is asked, nothing is delivered.\n");
  });

  it("names a replay of the same idempotency key", async () => {
    const api = asksApi({
      create: () => json(200, pending(), { "Idempotent-Replayed": "true" }),
    });
    const { rt } = clockSetup(api.handler);
    const io = recordingIo();
    const args = ["ask", "Deploy?", "--option", "a=A", "--option", "b=B"];
    expect(await run([...args, "--idempotency-key", "deploy-8841"], io, rt)).toBe(0);
    expect(io.stdout()).toContain("  Already sent to Hugsy › #Deploys with this idempotency key\n");
  });
});

// `beepy ask --confirm "Deploy?" && ./deploy.sh`, with no --wait: the deploy must run only on Approve.
describe("beepy ask --confirm without --wait: it waits, and exits 0 only on Approve", () => {
  const confirm = ["ask", "Deploy?", "--confirm"];

  it("waits 10m and exits 4 when nobody answers and --expires-in keeps the ask open", async () => {
    const api = asksApi({
      waits: [json(200, pending({ retry_after_s: 60 }), { "Retry-After": "60" })],
      final: json(200, pending()),
    });
    const io = recordingIo();
    const argv = [...confirm, "--expires-in=1h"];
    expect(await run(argv, io, clockSetup(api.handler).rt)).toBe(4);
    expect(io.stderr()).toContain("... Waiting for an answer (up to 10m)\n");
    expect(io.stdout()).toBe(
      "! No answer in 10m. The ask stays open in Beepy until 14:52, but a later answer starts nothing.\n",
    );
    expect(api.calls.paths).toContain(`GET /v1/asks/${ASK_ID}/wait`);
  });

  it.each([
    ["Approve", json(200, answered()), 0],
    ["Deny", json(200, answered({ answers: { confirm: { options: ["deny"] } } })), 5],
    ["a text answer", json(200, answered({ answers: { confirm: { text: "ok" } } })), 5],
    ["expiry", json(200, pending({ status: "expired" })), 2],
    ["cancellation", json(200, pending({ status: "cancelled" })), 3],
    ["a refused wait", problem(404, "not_found", "Not found."), 1],
  ])("on %s exits %i", async (_end, step, code) => {
    const api = asksApi({ waits: [step] });
    expect(await run(confirm, recordingIo(), clockSetup(api.handler).rt)).toBe(code);
  });

  it("--json waits too and prints the ask as it ended", async () => {
    const api = asksApi({ waits: [json(200, answered())] });
    const io = recordingIo();
    expect(await run([...confirm, "--json"], io, clockSetup(api.handler).rt)).toBe(0);
    expect(JSON.parse(io.stdout())).toEqual(answered());
  });

  it("an --option or --allow-text ask still exits 0 at once without --wait", async () => {
    const api = asksApi({});
    const argv = ["ask", "Where?", "--option", "a=A", "--option", "b=B"];
    expect(await run(argv, recordingIo(), clockSetup(api.handler).rt)).toBe(0);
    expect(await run([...argv, "--no-wait"], recordingIo(), clockSetup(api.handler).rt)).toBe(0);
    expect(api.calls.paths).not.toContain(`GET /v1/asks/${ASK_ID}/wait`);
  });
});

describe("beepy ask --wait: exit codes", () => {
  const confirmWait = ["ask", "Deploy web-panel@main to prod?", "--confirm", "--wait", "10m"];

  it("exits 0 only on Approve and says who approved and when", async () => {
    const api = asksApi({ waits: [json(200, answered())] });
    const { rt } = clockSetup(api.handler);
    const io = recordingIo();
    expect(await run(confirmWait, io, rt)).toBe(0);
    expect(io.stdout()).toBe("✓ Approved by Dana Whitfield after 1m 12s\n");
    expect(io.stderr()).toBe(
      "? Deploy web-panel@main to prod?\n" +
        "  Sent to Hugsy › #Deploys · Approve or Deny in Beepy\n" +
        "... Waiting for an answer (up to 10m)\n",
    );
    expect(api.calls.paths.slice(2)).toEqual([`GET /v1/asks/${ASK_ID}/wait`]);
  });

  it("exits 5 on Deny, and on any answer that is not Approve", async () => {
    const deny = asksApi({
      waits: [
        json(
          200,
          answered({
            answers: { confirm: { options: ["deny"] } },
            answered_at: "2026-12-09T14:42:40Z",
          }),
        ),
      ],
    });
    const io = recordingIo();
    expect(await run(confirmWait, io, clockSetup(deny.handler).rt)).toBe(5);
    expect(io.stdout()).toContain("✗ Denied by Dana Whitfield after 40s\n");
    const odd = asksApi({
      waits: [json(200, answered({ answers: { confirm: { text: "maybe" } } }))],
    });
    expect(await run(confirmWait, recordingIo(), clockSetup(odd.handler).rt)).toBe(5);
  });

  it("names a stand-in's answer", async () => {
    const api = asksApi({
      waits: [
        json(
          200,
          answered({
            answered_as: "stand_in",
            answered_by: { first_name: "Sam", last_name: "Lee" },
          }),
        ),
      ],
    });
    const io = recordingIo();
    expect(await run(confirmWait, io, clockSetup(api.handler).rt)).toBe(0);
    expect(io.stdout()).toContain("✓ Approved by Sam Lee (stand-in) after 1m 12s\n");
  });

  it("exits 2 when the ask expires", async () => {
    const api = asksApi({ waits: [json(200, pending({ status: "expired" }))] });
    const io = recordingIo();
    expect(await run(confirmWait, io, clockSetup(api.handler).rt)).toBe(2);
    expect(io.stdout()).toContain("! No answer: the ask expired at 14:52.\n");
  });

  it("exits 3 when the ask is cancelled, and says by whom", async () => {
    const api = asksApi({
      waits: [json(200, pending({ status: "cancelled", cancelled_by: "member" }))],
    });
    const io = recordingIo();
    expect(await run(confirmWait, io, clockSetup(api.handler).rt)).toBe(3);
    expect(io.stdout()).toContain("! The ask was canceled by an Owner or Admin.\n");
    const other = asksApi({ waits: [json(200, pending({ status: "cancelled" }))] });
    const io2 = recordingIo();
    expect(await run(confirmWait, io2, clockSetup(other.handler).rt)).toBe(3);
    expect(io2.stdout()).toContain("! The ask was canceled.\n");
  });

  it("exits 4 when the wait ends first: sleeps what the server says, a line a minute, one last read", async () => {
    const api = asksApi({
      waits: [json(200, pending({ retry_after_s: 30 }), { "Retry-After": "30" })],
      final: json(200, pending()),
    });
    const { rt, slept } = clockSetup(api.handler);
    const io = recordingIo();
    expect(await run(["ask", "Deploy?", "--confirm", "--wait=2m"], io, rt)).toBe(4);
    expect(slept).toEqual([30_000, 30_000, 30_000, 30_000]);
    expect(io.stderr()).toContain(
      "... Waiting for an answer (up to 2m)\nStill waiting · 1m left\n",
    );
    expect(io.stdout()).toBe(
      "! No answer in 2m. The ask stays open in Beepy until 14:52, but a later answer starts nothing.\n",
    );
    expect(api.calls.paths.at(-1)).toBe(`GET /v1/asks/${ASK_ID}`);
  });

  it("counts an answer that comes in the last read", async () => {
    const api = asksApi({
      waits: [json(200, pending({ retry_after_s: 60 }))],
      final: json(200, answered()),
    });
    const { rt } = clockSetup(api.handler);
    expect(await run(["ask", "Deploy?", "--confirm", "--wait=1m"], recordingIo(), rt)).toBe(0);
  });

  it("treats a busy or unreachable API as pending with a 5 s pause", async () => {
    let unreachable = true;
    const api = asksApi({
      waits: [
        problem(503, "service_unavailable", "Busy."),
        problem(429, "rate_limited", "Slow down."),
        () => {
          if (unreachable) {
            unreachable = false;
            throw new TypeError("fetch failed");
          }
          return json(200, answered());
        },
      ],
    });
    const { rt, slept } = clockSetup(api.handler);
    expect(await run(confirmWait, recordingIo(), rt)).toBe(0);
    expect(slept).toEqual([5_000, 5_000, 5_000]);
  });

  it("ends with exit 1 when the wait is refused", async () => {
    const api = asksApi({ waits: [problem(404, "not_found", "Not found.")] });
    const io = recordingIo();
    expect(await run(confirmWait, io, clockSetup(api.handler).rt)).toBe(1);
    expect(io.stderr()).toContain("✗ Not found. (404 not_found)\n  Request ID: req-1\n");
    expect(io.stderr()).not.toContain("does not reach it");
  });

  it("stops waiting on Ctrl-C (exit 130) without another wait call", async () => {
    let stop: () => void = () => undefined;
    const api = asksApi({
      waits: [
        () => {
          stop();
          return json(200, pending({ retry_after_s: 10 }));
        },
      ],
      final: json(200, pending({ status: "cancelled", cancelled_by: "sender" })),
    });
    const setup = clockSetup(api.handler);
    stop = setup.interrupt;
    const io = recordingIo();
    expect(await run(confirmWait, io, setup.rt)).toBe(130);
    expect(io.stdout()).toContain("! Stopped waiting. The ask is canceled in Beepy.\n");
    expect(setup.slept).toEqual([]);
  });

  it("shows the expiry with its day when it is not today", async () => {
    const api = asksApi({
      waits: [json(200, pending({ retry_after_s: 60 }))],
      final: json(200, pending({ expires_at: "2026-12-10T09:05:00Z" })),
    });
    const io = recordingIo();
    expect(
      await run(["ask", "Deploy?", "--confirm", "--wait=1m"], io, clockSetup(api.handler).rt),
    ).toBe(4);
    expect(io.stdout()).toContain("until 10 Dec, 09:05, but a later answer starts nothing.\n");
  });
});

describe("beepy ask --wait: the answer on stdout", () => {
  const options = (extra: string[] = []) => [
    "ask",
    "Deploy where?",
    "--option",
    "stg=Staging",
    "--option",
    "prod=Production",
    ...extra,
    "--wait",
  ];
  const question = {
    key: "answer",
    options: [
      { key: "stg", label: "Staging", recommended: false },
      { key: "prod", label: "Production", recommended: false },
    ],
    multi: false,
    allow_text: true,
  };

  it("prints only the chosen option key on stdout; the lines for people go to stderr", async () => {
    const api = asksApi({
      create: () => json(201, pending({ title: "Deploy where?", questions: [question] })),
      waits: [
        json(
          200,
          answered(
            { answers: { answer: { options: ["prod"] } } },
            { title: "Deploy where?", questions: [question] },
          ),
        ),
      ],
    });
    const io = recordingIo();
    expect(await run(options(), io, clockSetup(api.handler).rt)).toBe(0);
    expect(io.stdout()).toBe("prod\n");
    expect(io.stderr()).toBe(
      "? Deploy where?\n" +
        "  Sent to Hugsy › #Deploys · Answer in Beepy\n" +
        "... Waiting for an answer (up to 10m)\n" +
        "✓ Answered by Dana Whitfield after 1m 12s: Production\n",
    );
  });

  it("prints a text answer on one line, without control characters", async () => {
    const api = asksApi({
      create: () => json(201, pending({ questions: [question] })),
      waits: [
        json(
          200,
          answered(
            { answers: { answer: { text: "Hold it:\n\u001b[31mDB migration" } } },
            { questions: [question] },
          ),
        ),
      ],
    });
    const io = recordingIo();
    expect(await run(options(["--allow-text"]), io, clockSetup(api.handler).rt)).toBe(0);
    expect(io.stdout()).toBe("Hold it: [31mDB migration\n");
    expect(io.stderr()).toContain("✓ Answered by Dana Whitfield after 1m 12s\n");
  });

  it("exits 0 on any answer: only --confirm reads the choice", async () => {
    const api = asksApi({
      create: () => json(201, pending({ questions: [question] })),
      waits: [
        json(
          200,
          answered({ answers: { answer: { options: ["stg"] } } }, { questions: [question] }),
        ),
      ],
    });
    expect(await run(options(), recordingIo(), clockSetup(api.handler).rt)).toBe(0);
  });
});

describe("beepy ask --json", () => {
  it("prints the created ask with --no-wait (--confirm: exit 4)", async () => {
    const api = asksApi({});
    const io = recordingIo();
    const { title } = pending();
    const argv = ["ask", title, "--confirm", "--no-wait", "--json"];
    expect(await run(argv, io, clockSetup(api.handler).rt)).toBe(4);
    const { questions } = api.calls.created[0]?.body ?? {};
    expect(JSON.parse(io.stdout())).toEqual({ ...pending(), questions });
    expect(io.stderr()).toBe("");
  });

  it("prints the ask as the API sent it at the end; progress as plain text on stderr", async () => {
    const final = answered({ answers: { confirm: { options: ["deny"] } } });
    const api = asksApi({ waits: [json(200, final)] });
    const io = recordingIo(true);
    const { rt } = clockSetup(api.handler, { COLORTERM: "truecolor" });
    expect(await run(["ask", "Deploy?", "--confirm", "--wait", "--json"], io, rt)).toBe(5);
    expect(JSON.parse(io.stdout())).toEqual(final);
    expect(io.stderr()).toBe("... Waiting for an answer (up to 10m)\n");
  });

  it("prints the problem as JSON on an error", async () => {
    const api = asksApi({ create: () => problem(402, "plan_required", "This needs a paid plan.") });
    const io = recordingIo();
    expect(
      await run(["ask", "Deploy?", "--confirm", "--json"], io, clockSetup(api.handler).rt),
    ).toBe(1);
    expect(JSON.parse(io.stdout())).toMatchObject({ code: "plan_required" });
  });
});

describe("beepy ask in a colour terminal", () => {
  it("shows the wait pulse with the time left on stderr and colours the lines", async () => {
    const api = asksApi({ waits: [json(200, answered())] });
    const { rt } = clockSetup(api.handler, { COLORTERM: "truecolor", COLORFGBG: "0;15" });
    const io = recordingIo(true);
    const argv = ["ask", "Deploy web-panel@main to prod?", "--confirm", "--wait"];
    expect(await run(argv, io, rt)).toBe(0);
    expect(io.stderr()).toContain(
      "\x1b[38;2;84;91;101mWaiting for an answer\x1b[39m  \x1b[38;2;110;118;130m10:00 left\x1b[39m",
    );
    expect(io.stderr()).toContain(
      "\r\x1b[38;2;38;77;131m•\x1b[39m \x1b[38;2;110;118;130m·\x1b[39m",
    );
    expect(io.stderr()).toContain("\r\x1b[2K");
    expect(io.stderr()).toContain("\x1b[38;2;38;77;131m?\x1b[39m Deploy web-panel@main to prod?\n");
    expect(io.stdout()).toContain(
      "\x1b[38;2;19;119;56m✓\x1b[39m \x1b[1mApproved\x1b[22m by Dana Whitfield \x1b[38;2;110;118;130mafter",
    );
    expect(io.stdout() + io.stderr()).not.toContain(LIVE_KEY);
  });
});
