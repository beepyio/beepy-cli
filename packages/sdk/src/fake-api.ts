// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Ask, Post, Run } from "./generated/public-v1.js";
import { NOT_SENT } from "./same-ask.js";
import { isAsk, isObject, isPost, isRun, type Guard } from "./shapes.js";
import type { SentRequest } from "./testing.js";

/** No name that ends in `.invalid` can ever exist. */
export const FAKE_ADDRESS = "https://beepy.invalid";

// Every object has the same times.
const CREATED = "2026-01-01T09:00:00Z";
const CHANGED = "2026-01-01T09:01:00Z";
const EXPIRES = "2026-01-01T10:00:00Z";

const SENDER = { type: "api_key", name: "Test" } as const;
/** `retry_after_s` of an ask that is still pending. */
const PAUSE_S = 30;
/** How many wait calls for one ask take no time. */
const SHORT_WAITS = 10;
/** After so many wait calls for one ask its wait has no limit: any limit is over long before. */
const MAX_WAITS = 1000;

// What the API sends back of a request.
const OF_POST =
  "channel_id connection_id title text priority url links event tags tone collapse_key".split(" ");
const OF_ASK =
  "channel_id connection_id kind title text details questions ref metadata tags tone callback_endpoint_id".split(
    " ",
  );
const OF_RUN = "channel_id run_key title step_count step_label".split(" ");
const OF_UPDATE = "step_index step_count step_label progress".split(" ");

type Fields = Readonly<Record<string, unknown>>;

/** What the person does with one ask. */
interface Line {
  /** As it stands in the test, for the text of a mistake. */
  readonly name: string;
  readonly status: "answered" | "expired" | "pending";
  readonly answers: ReadonlyMap<string, string>;
}

/** An ask as it was sent, and its line of the script once it has one. */
interface SentAsk {
  ask: Ask;
  line: Line | null;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The fields of `names` that were sent. One of a wrong type, which the API would refuse, is left out. */
const kept = (names: readonly string[], isType: Guard<unknown>, sent: Fields): Fields =>
  Object.fromEntries(
    names
      .map((name) => [name, sent[name]] as const)
      .filter(([name, value]) => (value ?? null) !== null && isType({ [name]: value })),
  );

const listed = (keys: readonly string[]) => keys.join(", ") || "none";

const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).hostname : "");

const answer = (status: number, body: object) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const nothing = (status: number) => new Response(null, { status });

function jsonOf(body: string): unknown {
  if (body === "") return null;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

/** What stands behind `/v1/`. An ID or a run key may hold any character, so it is decoded by itself. */
function routeOf(method: string, path: string): { readonly route: string; readonly id: string } {
  const [kind = "", given, ...rest] = path.replace(/^\/v1\//, "").split("/");
  if (given === undefined) return { route: `${method} ${kind}`, id: "" };
  try {
    const id = decodeURIComponent(given);
    return { route: [`${method} ${kind}`, id === "" ? "" : "*", ...rest].join("/"), id };
  } catch {
    return { route: "", id: "" };
  }
}

/** The API and the clock behind a fake. It opens no connection. */
export class FakeApi {
  #mistake: string | null = null;
  #nowMs = 0;
  #lastId = 0;
  /** The ask lines that no ask has taken yet. */
  readonly #lines: Line[] = [];
  #failure: { readonly name: string; readonly answer: () => Response } | null = null;
  readonly #sent: (Omit<SentRequest, "json"> & { readonly body: string })[] = [];
  readonly #posts = new Map<string, Post>();
  readonly #asks = new Map<string, SentAsk>();
  readonly #runs = new Map<string, Run>();
  /** How many wait calls without an answer each ask got. */
  readonly #waits = new Map<string, number>();

  /** Settles when the request sent last has its answer. */
  #before: Promise<unknown> = Promise.resolve();

  readonly now = (): number => this.#nowMs;

  /** Moves the clock and returns at once. After a mistake it ends the call, which would else go on to its time limit. */
  readonly sleep = async (ms: number): Promise<void> => {
    this.check();
    this.#nowMs += ms;
    return Promise.resolve();
  };

  /** Every use of the fake goes through here: there is none after a mistake. */
  check(): void {
    if (this.#mistake !== null) throw new Error(this.#mistake);
  }

  #wrong(text: string): never {
    this.#mistake = text;
    throw new Error(text);
  }

  addLine(name: string, status: Line["status"], answers: unknown): void {
    this.#mustBeAboveFailure(name);
    const isPlain = isObject(answers) && !(answers instanceof Map);
    const entries = isPlain ? Object.entries(answers) : [];
    if (
      !isPlain ||
      !entries.every((pair): pair is [string, string] => typeof pair[1] === "string")
    ) {
      this.#wrong(
        `${name} takes an object: the key of each question, with the key of one of its options or a text, such as { confirm: "approve" }.`,
      );
    }
    this.#lines.push({ name, status, answers: new Map(entries) });
  }

  fail(status: unknown, code: unknown): void {
    this.#mustBeAboveFailure("fail(...)");
    if (typeof status !== "number" || !Number.isInteger(status) || status < 400 || status > 599) {
      this.#wrong(
        `fail(...) takes the status of an error, from 400 to 599, not ${String(status)}.`,
      );
    }
    if (typeof code !== "string" || code.trim() === "") {
      this.#wrong(
        'fail(...) takes the code that your code looks for, such as "limit_exceeded". It is empty.',
      );
    }
    const problem = { type: "about:blank", title: "The test asked for this error.", status, code };
    this.#failure = { name: "fail(...)", answer: () => answer(status, problem) };
  }

  noNetwork(): void {
    this.#mustBeAboveFailure("noNetwork()");
    const failed = () => {
      // As `fetch` fails in Node.js without a network.
      const cause = Object.assign(new Error("The test asked for no network"), {
        code: "ENOTFOUND",
      });
      throw new TypeError("fetch failed", { cause });
    };
    this.#failure = { name: "noNetwork()", answer: failed };
  }

  #mustBeAboveFailure(name: string): void {
    this.check();
    if (this.#failure === null) return;
    this.#wrong(
      `${name} stands below ${this.#failure.name}, which lasts until the end of the test. Put it above.`,
    );
  }

  sent(): SentRequest[] {
    this.check();
    return this.#sent.map(({ body, ...request }) => ({ ...request, json: jsonOf(body) }));
  }

  /** The bodies of what was sent to make something. */
  sentTo(path: string): object[] {
    return this.sent()
      .filter((request) => request.method === "POST" && request.path === path)
      .map(({ json }) => json)
      .filter(isObject);
  }

  /** The `fetch` of one call of the client: however many tries it takes, the call is in `sent` once. */
  fetchOfOneCall(): (request: Request) => Promise<Response> {
    let isListed = false;
    return (request) => {
      // One after the other, as they were sent: a body takes longer to read than none.
      const answered = Promise.all([request.text(), this.#before]).then(([body]) => {
        this.check();
        const { method, headers } = request;
        const { pathname, search } = new URL(request.url);
        const path = pathname + search;
        if (method !== "GET" && !isListed) {
          isListed = true;
          this.#sent.push({ method, path, body, idempotencyKey: headers.get("Idempotency-Key") });
        }
        const json = jsonOf(body);
        return this.#answerTo(method, path, isObject(json) ? json : {});
      });
      this.#before = answered.catch(() => undefined);
      return answered;
    };
  }

  #answerTo(method: string, path: string, sent: Fields): Response {
    const { route, id } = routeOf(method, path);
    const isWait = route === "GET asks/*/wait";
    const ask = isWait || route === "GET asks/*" ? this.#asks.get(id) : undefined;
    if (this.#failure !== null && this.#lines.length === 0 && (ask?.line ?? null) === null) {
      if (isWait) this.#hold(id);
      return this.#failure.answer();
    }
    if (ask !== undefined) {
      const read = this.#read(ask);
      if (isWait && read.status === "pending") this.#hold(id);
      return answer(200, read);
    }
    return (
      this.#aboutPosts(route, id, sent) ??
      this.#aboutAsks(route, id, sent) ??
      this.#aboutRuns(route, id, sent) ??
      this.#wrong(
        `The fake has no answer for ${method} ${path}. It plays the posts, asks and runs that this test makes with it, and no lists. For anything else give your code a normal client with a baseUrl at a server of your own.`,
      )
    );
  }

  /**
   * The API holds a wait call open, so time passes in it. The first ones for an ask take none. Then each takes twice as
   * long as the one before, so a wait with any limit ends after a few of them.
   */
  #hold(askId: string): void {
    const waits = (this.#waits.get(askId) ?? 0) + 1;
    this.#waits.set(askId, waits);
    if (waits > MAX_WAITS) {
      const title = this.#asks.get(askId)?.ask.title ?? askId;
      this.#wrong(
        `Your code never stops waiting for the ask "${title}": nobody answers it, and the wait has no time limit. Give the wait a timeoutMs.`,
      );
    }
    if (waits > SHORT_WAITS) this.#nowMs += PAUSE_S * 1000 * 2 ** (waits - SHORT_WAITS);
  }

  /** A made-up ID. The last digits count up; `kind` keeps the ID of a post that shows an ask or a run apart. */
  #idOf(kind: 8 | 9 | "a", count = this.#lastId): string {
    return `00000000-0000-7000-${String(kind)}000-${String(count).padStart(12, "0")}`;
  }

  #newId(): string {
    this.#lastId += 1;
    return this.#idOf(8);
  }

  #aboutPosts(route: string, id: string, sent: Fields): Response | null {
    const known = this.#posts.get(id);
    switch (route) {
      case "POST posts": {
        const post = this.#post(this.#newId(), sent);
        this.#posts.set(post.id, post);
        return answer(201, { ...post, outcome: "created", ignored_tags: [] });
      }
      case "GET posts/*":
        return known === undefined ? null : answer(200, known);
      case "POST posts/*/resolve": {
        const resolved: Post = {
          ...(known ?? this.#post(id, {})), // it may be of the user's own data
          status: "resolved",
          resolved_at: CHANGED,
          updated_at: CHANGED,
        };
        if (known !== undefined) this.#posts.set(id, resolved);
        return answer(200, resolved);
      }
      case "DELETE posts/*":
        return nothing(204);
      default:
        return null;
    }
  }

  #post(id: string, sent: Fields): Post {
    const post: Post = {
      channel_id: null,
      is_test: false,
      title: "",
      priority: "normal",
      links: [],
      tags: [],
      tone: "neutral",
      ...kept(OF_POST, isPost, sent),
      id,
      sender: SENDER,
      revision: 1,
      status: "open",
      expires_at: EXPIRES,
      created_at: CREATED,
      updated_at: CREATED,
    };
    return { ...post, links: post.links.map((link) => ({ ...link, host: hostOf(link.url) })) };
  }

  #aboutAsks(route: string, id: string, sent: Fields): Response | null {
    switch (route) {
      case "POST asks": {
        const ask = this.#ask(this.#newId(), sent);
        this.#asks.set(ask.id, { ask, line: this.#lines.shift() ?? null });
        return answer(201, ask);
      }
      case "DELETE asks/*": {
        const known = this.#asks.get(id) ?? { ask: this.#ask(id, {}), line: null };
        known.ask = {
          ...known.ask,
          status: "cancelled",
          cancelled_at: CHANGED,
          cancelled_by: "sender",
        };
        this.#asks.set(id, known);
        return answer(200, known.ask);
      }
      default:
        return null;
    }
  }

  #ask(id: string, sent: Fields): Ask {
    const fields: Partial<Ask> = kept(OF_ASK, isAsk, sent);
    return {
      channel_id: null,
      kind: "other",
      title: "",
      questions: [],
      tags: [],
      tone: "neutral",
      ...fields,
      ...(fields.details === undefined ? {} : { details: { ...NOT_SENT, ...fields.details } }),
      id,
      post_id: this.#idOf(9),
      status: "pending",
      expires_at: EXPIRES,
      answer: null,
      created_at: CREATED,
    };
  }

  /** An ask as it stands after its line of the script. */
  #read(sent: SentAsk): Ask {
    const { ask } = sent;
    if (ask.status === "cancelled") return ask;
    sent.line ??= this.#lines.shift() ?? null;
    const { line } = sent;
    if (line === null) {
      this.#wrong(
        `Nobody was told how to answer the ask "${ask.title}". Call approve(), deny(), answer(...), expire() or noAnswer() on the fake before your code sends the ask.`,
      );
    }
    if (line.status === "pending") return { ...ask, retry_after_s: PAUSE_S };
    if (line.status === "expired") return { ...ask, status: "expired" };
    return {
      ...ask,
      status: "answered",
      answer: {
        answers: this.#answersOf(ask, line),
        answered_by: { first_name: "Test", last_name: "Person" },
        answered_at: CHANGED,
        answered_as: "recipient",
        source: "app",
      },
    };
  }

  /** The answers of a line as the API writes them. They must fit the ask: each of its questions and no other. */
  #answersOf(ask: Ask, line: Line): NonNullable<Ask["answer"]>["answers"] {
    const keys = ask.questions.map(({ key }) => key);
    const all = `the ask "${ask.title}" has: ${listed(keys)}. Use answer(...) with each of its questions and no other.`;
    for (const key of line.answers.keys()) {
      if (!keys.includes(key))
        this.#wrong(`${line.name} answers the question "${key}", but ${all}`);
    }
    return Object.fromEntries(
      ask.questions.map((question): [string, { options: string[] } | { text: string }] => {
        const { key, allow_text: takesText } = question;
        const given = line.answers.get(key);
        const options = (question.options ?? []).map((option) => option.key);
        if (given === undefined) {
          this.#wrong(`${line.name} leaves out the question "${key}", but ${all}`);
        }
        if (options.includes(given)) return [key, { options: [given] }];
        if (takesText) return [key, { text: given }];
        this.#wrong(
          `${line.name} picks "${given}", but the question "${key}" of the ask "${ask.title}" has: ${listed(options)}. Use answer(...) with one of these.`,
        );
      }),
    );
  }

  #aboutRuns(route: string, id: string, sent: Fields): Response | null {
    // By its ID, else the newest one with this run key.
    const known = this.#runs.get(id) ?? [...this.#runs.values()].findLast((r) => r.run_key === id);
    switch (route) {
      case "POST runs": {
        const run = this.#run(this.#newId(), kept(OF_RUN, isRun, sent));
        this.#runs.set(run.id, run);
        return answer(201, run);
      }
      case "GET runs/*":
        return known === undefined ? null : answer(200, known);
      case "PATCH runs/*":
        if (known !== undefined) this.#report(known, kept(OF_UPDATE, isRun, sent));
        return nothing(202);
      case "POST runs/*/end": {
        const end = { status: sent.result ?? "succeeded", result_text: sent.text };
        const news = { ...kept(["status", "result_text"], isRun, end), ended_at: CHANGED };
        // It may be of the user's own data.
        const own = () =>
          UUID.test(id) ? this.#run(id, {}) : this.#run(this.#newId(), { run_key: id });
        return answer(200, this.#report(known ?? own(), news));
      }
      default:
        return null;
    }
  }

  #run(id: string, fields: Fields): Run {
    return {
      channel_id: this.#idOf("a", 1),
      run_key: "",
      title: "",
      ...fields,
      id,
      post_id: this.#idOf(9),
      status: "running",
      seq: 1,
      started_at: CREATED,
    };
  }

  /** A run after an update. One this test did not start is not kept. */
  #report(run: Run, news: Fields): Run {
    const reported: Run = { ...run, ...news, seq: run.seq + 1, last_update_at: CHANGED };
    if (this.#runs.has(run.id)) this.#runs.set(run.id, reported);
    return reported;
  }
}
