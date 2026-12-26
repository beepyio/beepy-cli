// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { Option, type Command } from "commander";
import type {
  Ask,
  AskCreate,
  AskDetailsInput,
  AskQuestion,
  KeyInfo,
  Priority,
  Tone,
} from "@beepyio/sdk";
import { withRetries } from "../core/api.js";
import { askDetails, stillShows } from "../core/ask-details.js";
import {
  buildQuestion,
  checkKind,
  checkRef,
  defaultExpiresIn,
  testOutcome,
  waitSeconds,
} from "../core/ask-input.js";
import {
  answerText,
  askExitCode,
  chosenOptions,
  takeBack,
  waitForAnswer,
  type WaitResult,
} from "../core/ask-wait.js";
import { ExitCode } from "../core/exit-codes.js";
import {
  checkChannel,
  checkTags,
  checkUrl,
  chooseChannel,
  composeMessage,
  droppedTags,
  expiresInSeconds,
  idempotencyKey,
  wantedById,
  readBody,
} from "../core/post-input.js";
import { CliError, DetailsError } from "../core/errors.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { clean, fitLine } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import { startSpinner } from "../ui/spinner.js";
import type { Role, Style, SymbolName } from "../ui/style.js";
import { clock, duration, minutesLeft, timeOfDay } from "../ui/time.js";
import { runAction, type RegisterCommand, type Scope } from "./context.js";
import { offlineChannel, printDryRun } from "./dry-run.js";
import {
  allChannels,
  channelWanted,
  toChannel,
  collect,
  PRIORITIES,
  retryNotice,
  placeWith,
  signedIn,
  type signedInApi,
  tagWarnings,
  TONES,
  whereText,
} from "./post-shared.js";

const t = messages.ask;
/** The API's own default; the generated request type wants it written out. */
const DEFAULT_KIND = "other";

interface AskOptions {
  readonly confirm?: boolean;
  readonly option?: readonly string[];
  readonly allowText?: boolean;
  readonly runs?: string;
  readonly about?: string;
  readonly where?: string;
  readonly changes?: string;
  readonly checks?: string;
  readonly permanent?: boolean;
  readonly data?: string;
  /** `--wait [duration]`; false for `--no-wait`. */
  readonly wait?: boolean | string;
  readonly expiresIn?: string;
  readonly kind?: string;
  readonly ref?: string;
  readonly priority?: Priority;
  readonly tone?: Tone;
  readonly tag?: readonly string[];
  readonly url?: string;
  readonly body?: string;
  readonly channel?: string;
  readonly idempotencyKey?: string;
  readonly testAnswer?: string;
  readonly dryRun?: boolean;
}

/**
 * How long to wait, or null for no wait. `--confirm` waits by default: its exit code is 0 only on Approve, and an
 * ask nobody has answered yet is not an Approve. `--no-wait` sends it and exits 4 (open).
 */
function waitFor(wait: AskOptions["wait"], confirm: boolean): number | null {
  if (wait === false) return null;
  if (wait === undefined) return confirm ? waitSeconds(true) : null;
  return waitSeconds(wait);
}

/**
 * Where the lines for people go. Without `--wait`, on stdout like every result. With `--wait`, stdout holds only the
 * result: the result line of `--confirm`, or the answer alone of `--option` / `--allow-text`, so
 * `choice=$(beepy ask … --wait)` works; every other line goes to stderr.
 */
interface Lines {
  readonly style: Style;
  write(text: string): void;
}

function linesFor(out: Output, onStdout: boolean): Lines {
  return onStdout
    ? {
        style: out.out,
        write: (text) => {
          out.line(text);
        },
      }
    : {
        style: out.err,
        write: (text) => {
          out.hint(text);
        },
      };
}

/** The request body: only the fields that were given. */
function askBody(
  message: { title: string; text: string | undefined },
  question: AskQuestion,
  channelId: string | undefined,
  o: AskOptions,
  extra: {
    url?: string;
    expiresIn: number;
    kind?: string;
    ref?: string;
    details?: AskDetailsInput;
    data?: string;
  },
  test: AskCreate["test_outcome"],
): AskCreate {
  return {
    title: message.title,
    ...(message.text === undefined ? {} : { text: message.text }),
    ...(extra.details === undefined ? {} : { details: extra.details }),
    questions: [question],
    ...(channelId === undefined ? {} : { channel_id: channelId }),
    ...(o.priority === undefined ? {} : { priority: o.priority }),
    ...(o.tone === undefined ? {} : { tone: o.tone }),
    ...(o.tag === undefined ? {} : { tags: [...o.tag] }),
    ...(extra.url === undefined ? {} : { url: extra.url }),
    expires_in: extra.expiresIn,
    kind: extra.kind ?? DEFAULT_KIND,
    ...(extra.ref === undefined ? {} : { ref: extra.ref }),
    ...(test === undefined ? {} : { test_outcome: test }),
    ...(extra.data === undefined ? {} : { body: extra.data }),
  };
}

/** `? Deploy web@main to prod?` and where it went, as the ask is seen while it waits. */
function header(
  out: Output,
  lines: Lines,
  ask: Ask,
  where: string,
  o: {
    confirm: boolean;
    replayed: boolean;
    testAnswer: boolean;
    details: AskDetailsInput | undefined;
  },
): void {
  const s = lines.style;
  const question = (shown: string) => `${s.paint("accent", "?")} ${shown}`;
  lines.write(fitLine(question, clean(ask.title), out.width, s.sym("ell")));
  const sent = (shown: string) =>
    `  ${s.paint(
      "muted",
      o.replayed
        ? t.replayed(shown)
        : o.confirm
          ? t.sentConfirm(shown, s.sym("dot"))
          : t.sentOpen(shown, s.sym("dot")),
    )}`;
  lines.write(fitLine(sent, where, out.width, s.sym("ell")));
  if (o.details !== undefined) {
    const runs = (command: string) => `  ${s.paint("muted", t.runs(command))}`;
    lines.write(fitLine(runs, clean(o.details.runs), out.width, s.sym("ell")));
    if (o.details.hidden_parts > 0)
      lines.write(`  ${s.paint("muted", t.hiddenParts(o.details.hidden_parts))}`);
  }
  if (ask.dry_run === true) {
    const test = o.testAnswer ? t.testAnswered(s.sym("dot")) : t.test(s.sym("dot"));
    lines.write(`  ${s.paint("warning", test)}`);
  }
}

/** "by Dana Whitfield", "by Sam Lee (stand-in)", "by Beepy (TEST)", or null when the API does not name the person. */
function answeredBy(ask: Ask): string | null {
  const answer = ask.answer as Ask["answer"] | undefined;
  if (answer === null || answer === undefined) return null;
  if (answer.source === "test") return t.byTest;
  const person = answer.answered_by as typeof answer.answered_by | undefined;
  if (person === null || person === undefined) return null;
  const name = clean(`${person.first_name} ${person.last_name}`.trim());
  return answer.answered_as === "stand_in" ? t.byStandIn(name) : t.byPerson(name);
}

function secondsBetween(from: string, to: string): number {
  return Math.max(0, (Date.parse(to) - Date.parse(from)) / 1000);
}

/** The labels of the chosen options, as the person saw them. */
function chosenLabels(ask: Ask, question: AskQuestion): string[] {
  const labels = new Map((question.options ?? []).map((o) => [o.key, o.label]));
  return chosenOptions(ask, question.key).map((key) => clean(labels.get(key) ?? key));
}

/** A field of the ask for a line; "?" when the server left it out, so the line that says what happened still comes. */
const shown = (value: unknown): string => (typeof value === "string" ? clean(value) : "?");

/** A time of the ask as the person reads it; null when it is missing or no date. */
const timeText = (rt: Runtime, iso: unknown): string | null =>
  typeof iso === "string"
    ? timeOfDay(iso, rt.now(), { locale: messages.format.locale, timeZone: rt.env.TZ })
    : null;

/** "Approved by Dana Whitfield at 14:33": an answer that does not count for this run, without what it says. */
function unusedAnswer(rt: Runtime, ask: Ask, question: AskQuestion, confirm: boolean): string {
  const by = answeredBy(ask);
  const exit = confirm ? askExitCode({ ask, end: "answered" }, question, true) : null;
  const what =
    exit === ExitCode.Ok
      ? t.approved(by)
      : exit === ExitCode.AskDenied
        ? t.denied(by)
        : t.answered(by);
  const time = timeText(rt, (ask.answer as Ask["answer"] | undefined)?.answered_at);
  return time === null ? what : t.at(what, time);
}

/** Until when the ask is open. */
const untilText = (rt: Runtime, ask: Ask): string =>
  timeText(rt, ask.expires_at) ?? shown(ask.expires_at);

/** What Ctrl-C left behind: the ask canceled, ended before that, or open (as asked, or because the cancel failed). */
function stoppedText(
  rt: Runtime,
  ask: Ask,
  o: { confirm: boolean; question: AskQuestion; keepOpen: boolean },
): string {
  switch (ask.status) {
    case "cancelled":
      return t.stopped.cancelled;
    case "answered":
      return t.stopped.answered(unusedAnswer(rt, ask, o.question, o.confirm));
    case "expired":
      return t.stopped.expired(untilText(rt, ask));
    default:
      return o.keepOpen
        ? t.stopped.keptOpen(untilText(rt, ask))
        : t.stopped.maybeOpen(untilText(rt, ask));
  }
}

/** The one line that says how the wait ended. */
function resultLine(
  rt: Runtime,
  out: Output,
  s: Style,
  result: WaitResult,
  o: {
    confirm: boolean;
    question: AskQuestion;
    waitS: number;
    exit: ExitCode;
    keepOpen: boolean;
    details: AskDetailsInput | undefined;
  },
): string {
  const { ask } = result;
  const until = () => untilText(rt, ask);
  const lead = (role: Role, symbol: SymbolName, text: string) =>
    `${s.paint(role, s.sym(symbol))} ${text}`;
  const em = (text: string) => s.bold(text);
  switch (result.end) {
    case "answered": {
      if (o.exit === ExitCode.Failure) {
        const isOther = o.details !== undefined && !stillShows(ask, o.details);
        return lead("warning", "warn", isOther ? t.otherDetails : t.unreadable);
      }
      const by = answeredBy(ask);
      const after = s.paint(
        "subtle",
        t.after(duration(secondsBetween(ask.created_at, ask.answer?.answered_at ?? ""))),
      );
      if (o.confirm) {
        return o.exit === ExitCode.Ok
          ? lead("success", "ok", `${t.approved(by, em)} ${after}`)
          : lead("error", "err", `${t.denied(by, em)} ${after}`);
      }
      const labels = chosenLabels(ask, o.question);
      const line = (chosen: string) =>
        lead(
          "success",
          "ok",
          `${t.answered(by, em)} ${after}${chosen === "" ? "" : `: ${chosen}`}`,
        );
      return fitLine(line, labels.join(", "), out.width, s.sym("ell"));
    }
    case "expired":
      return lead("warning", "warn", t.expired(until()));
    case "cancelled":
      return lead("warning", "warn", t.cancelledBy[ask.cancelled_by ?? ""] ?? t.cancelled);
    case "open":
      return lead("warning", "warn", t.noAnswer(duration(o.waitS), until()));
    case "interrupted":
      return lead("warning", "warn", stoppedText(rt, ask, o));
    default:
      return lead("warning", "warn", t.unknownStatus(shown(ask.status)));
  }
}

/** The answer alone on stdout: each chosen option key on its own line, then the text. */
function printAnswer(out: Output, ask: Ask, question: AskQuestion): void {
  for (const key of chosenOptions(ask, question.key)) out.line(clean(key));
  const text = answerText(ask, question.key);
  if (text !== "") out.line(clean(text));
}

/** Waits with the Morse b and the time left on a terminal; elsewhere one line, then one line a minute. */
async function waitWithProgress(
  rt: Runtime,
  out: Output,
  run: { api: Awaited<ReturnType<typeof signedInApi>>; ask: Ask; waitS: number },
): Promise<WaitResult> {
  const s = out.err;
  const io = out.io;
  const moving = out.moving;
  const deadline = rt.now() + run.waitS * 1000;
  const spinner = startSpinner(
    out,
    s,
    () =>
      `${s.paint("muted", t.waitingFor)}  ${s.paint("subtle", t.timeLeft(clock(deadline - rt.now())))}`,
    t.waitingUpTo(duration(run.waitS), ""),
  );
  const notice = retryNotice(out);
  const controller = new AbortController();
  const off = rt.onInterrupt(() => {
    controller.abort();
  });
  try {
    return await waitForAnswer(run.api, run.ask, {
      waitMs: run.waitS * 1000,
      stop: controller.signal,
      ...(moving
        ? {}
        : {
            onMinute: (left: number) => {
              out.hint(t.stillWaiting(String(minutesLeft(left)), s.sym("dot")));
            },
          }),
      onRetry: (error, waitS, nextTry) => {
        if (moving) io.err("\r\x1b[2K");
        notice(error, waitS, nextTry);
      },
    });
  } finally {
    spinner.stop();
    off();
  }
}

/** The ask was made, but Beepy does not show what was sent: the SDK has canceled it, or tried to. */
function detailsNotShown(scope: Scope, { ask }: DetailsError): CliError {
  const id = clean(ask.id);
  const line = ask.status === "pending" ? t.maybeOpen(id) : t.notShownEnded(id);
  scope.after = { lines: [line], json: { ask_id: ask.id, ask } };
  const isMissing = ((ask.details as Ask["details"] | null) ?? null) === null;
  return new CliError(isMissing ? "details_not_supported" : "details_not_the_same");
}

/** `POST /v1/asks`, then with `--wait` the wait for its answer. */
async function ask(
  rt: Runtime,
  out: Output,
  scope: Scope,
  args: { title: string | undefined; text: string | undefined },
  o: AskOptions,
): Promise<ExitCode> {
  if (o.channel !== undefined) checkChannel(o.channel);
  const confirm = o.confirm === true;
  // `--wait Deploy?` takes the question as its value: that error, with its hint, comes first.
  const waitS = waitFor(o.wait, confirm);
  // The question is always an argument: a missing one is a usage error, never a wait on stdin.
  if (args.title === undefined) throw new CliError("ask_title_missing");
  const question = buildQuestion(
    { confirm, options: o.option ?? [], allowText: o.allowText === true },
    { approve: t.approve, deny: t.deny },
  );
  checkTags(o.tag ?? []);
  const url = o.url === undefined ? undefined : checkUrl(o.url);
  const expiresIn =
    o.expiresIn === undefined ? defaultExpiresIn(waitS) : expiresInSeconds(o.expiresIn);
  const kind = o.kind === undefined ? undefined : checkKind(o.kind);
  const ref = o.ref === undefined ? undefined : checkRef(o.ref);
  const test = o.testAnswer === undefined ? undefined : testOutcome(question, o.testAnswer);
  const key = idempotencyKey(o.idempotencyKey);
  const details = askDetails(o);
  if (o.body === "-" && o.data === "-") throw new CliError("ask_stdin_twice");
  // stdin is read only for `--body -` and `--data -`, so a tool or loop that leaves an open pipe on stdin does not hang the command.
  const body = o.body === undefined ? undefined : await readBody(rt, o.body);
  const message = composeMessage(args.title, args.text, body);
  // With what runs, Beepy writes the text itself, so that every app shows the command.
  if (details !== undefined && message.text !== undefined) throw new CliError("ask_text_with_runs");
  const data =
    o.data === undefined ? undefined : await readBody(rt, o.data, "data_file_unreadable");
  const extra = {
    ...(url === undefined ? {} : { url }),
    expiresIn,
    ...(kind === undefined ? {} : { kind }),
    ...(ref === undefined ? {} : { ref }),
    ...(details === undefined ? {} : { details }),
    ...(data === undefined ? {} : { data }),
  };

  if (o.dryRun === true) {
    const { channelId, wanted } = await offlineChannel(rt, scope, o.channel);
    const code = await printDryRun(rt, out, scope, {
      method: "POST",
      path: "/v1/asks",
      idempotencyKey: key,
      body: askBody(message, question, channelId, o, extra, test),
      channel: wanted,
      ignoredTags: droppedTags(o.tag ?? []),
      ...(waitS === null
        ? {}
        : {
            later: {
              method: "GET",
              path: "/v1/asks/{ask_id}/wait",
              note: (call: string) => messages.dryRun.thenWait(call, duration(waitS)),
            },
          }),
    });
    // Nobody approved a dry run: `beepy ask --confirm --dry-run … && deploy` must not deploy.
    if (!confirm || code !== ExitCode.Ok) return code;
    if (!out.json) out.hint(`  ${t.dryRunNotApproved}`);
    return ExitCode.AskOpen;
  }

  const { api, place, local } = await signedIn(rt, scope, {
    not_found: messages.errors.hints.ask_not_found,
    insufficient_scope: messages.errors.hints.insufficient_scope,
    plan_required: messages.errors.hints.plan_required,
  });
  const onRetry = retryNotice(out);
  const wanted = channelWanted(rt, o.channel, local);
  const info: KeyInfo | null =
    out.json && wantedById(wanted) ? null : await withRetries(rt, () => api.getKey(), onRetry);
  const choice = await chooseChannel(info, wanted, () => allChannels(rt, api, onRetry));
  const request = askBody(message, question, choice.channelId, o, extra, test);
  const { data: created, replayed } = await toChannel(wanted, () =>
    withRetries(rt, () => api.createAsk(request, key), onRetry),
  ).catch((error: unknown) => {
    throw error instanceof DetailsError ? detailsNotShown(scope, error) : error;
  });

  const lines = linesFor(out, waitS === null);
  if (!out.json) {
    header(
      out,
      lines,
      created,
      whereText(created.channel_id, choice, placeWith(place, info?.workspace?.name), out.out),
      {
        confirm,
        replayed: replayed && o.idempotencyKey !== undefined,
        testAnswer: test !== undefined,
        details,
      },
    );
    tagWarnings(out, created.ignored_tags);
  }
  // `--confirm` with a key of the caller's: an ask that comes back answered may be an earlier run's, and that yes is not
  // a yes to this one. On a later try it may also be this run's own, but only clocks could tell, and a clock can be
  // wrong: so it never counts. A key made for this run alone has no earlier answer.
  if (confirm && o.idempotencyKey !== undefined && created.status === "answered") {
    const detail = messages.errors.ask_already_answered_hint;
    scope.after = { lines: [], json: { detail, ask_id: created.id, ask: created } };
    throw new CliError("ask_already_answered", unusedAnswer(rt, created, question, true));
  }
  if (waitS === null) {
    if (out.json) out.data(created);
    else lines.write(`  ${t.askId(created.id)}`);
    if (!confirm) return ExitCode.Ok;
    // `--confirm --no-wait`: sent, not approved. Never 0, so `… && deploy` does not deploy.
    if (!out.json) out.hint(`  ${t.notWaiting}`);
    return ExitCode.AskOpen;
  }

  // From here a 404 is about the ask itself, not the channel it went to.
  scope.hints = { insufficient_scope: messages.errors.hints.insufficient_scope };
  // And whatever fails, the ask is on somebody's phone.
  scope.after = { lines: [t.maybeOpen(clean(created.id))], json: { ask_id: created.id } };
  const waited = await waitWithProgress(rt, out, { api, ask: created, waitS });
  // An `--expires-in` longer than the wait asks for an ask that outlives it, so Ctrl-C leaves that one open too.
  const keepOpen = o.expiresIn !== undefined && expiresIn > waitS;
  const result =
    waited.end === "interrupted" && !keepOpen
      ? { ...waited, ask: await takeBack(api, waited.ask) }
      : waited;
  const exit = askExitCode(result, question, confirm, details);
  const last = confirm && !out.json ? linesFor(out, true) : lines;
  const writeResult = () => {
    last.write(
      resultLine(rt, out, last.style, result, {
        confirm,
        question,
        waitS,
        exit,
        keepOpen,
        details,
      }),
    );
  };
  if (out.json) {
    // The ask alone does not say that nothing waits for its answer anymore: that line goes to stderr.
    if (result.end === "open" || result.end === "interrupted") writeResult();
    out.data(result.ask);
    return exit;
  }
  writeResult();
  if (!confirm && exit === ExitCode.Ok) printAnswer(out, result.ask, question);
  return exit;
}

export const registerAsk: RegisterCommand = (program, ctx) => {
  program
    .command("ask")
    .description(messages.commands.ask)
    // Parsed as optional so a missing question gets the ask's own hints; shown as required, as it is.
    .argument("[question]", t.args.title)
    .usage("[options] <question> [text]")
    .argument("[text]", t.args.text)
    .optionsGroup(t.groups.answer)
    .option("--confirm", t.options.confirm)
    .option("--option <key=Label>", t.options.option, collect)
    .option("--allow-text", t.options.allowText)
    .optionsGroup(t.groups.details)
    .option("--runs <command>", t.options.runs)
    .option("--where <line>", t.options.where)
    .option("--changes <line>", t.options.changes)
    .option("--checks <line>", t.options.checks)
    .option("--about <line>", t.options.about)
    .option("--permanent", t.options.permanent)
    .option("--data <source>", t.options.data)
    .optionsGroup(t.groups.waiting)
    .option("--wait [duration]", t.options.wait)
    .option("--no-wait", t.options.noWait)
    .option("--expires-in <duration>", t.options.expiresIn)
    .optionsGroup(t.groups.post)
    .option("--kind <kind>", t.options.kind)
    .option("--ref <id>", t.options.ref)
    .option("--channel <channel>", messages.send.options.channel)
    .addOption(new Option("--priority <level>", messages.send.options.priority).choices(PRIORITIES))
    .addOption(new Option("--tone <tone>", messages.send.options.tone).choices(TONES))
    .option("--tag <tag>", messages.send.options.tag, collect)
    .option("--url <url>", messages.send.options.url)
    .option("--body <source>", t.options.body)
    .option("--idempotency-key <key>", t.options.idempotencyKey)
    .optionsGroup(t.groups.testing)
    .option("--test-answer <answer>", t.options.testAnswer)
    .option("--dry-run", messages.dryRun.option)
    .addHelpText("after", t.examples)
    .action(
      async (
        title: string | undefined,
        text: string | undefined,
        _opts: AskOptions,
        cmd: Command,
      ) => {
        await runAction(ctx, cmd, (out, scope) =>
          ask(ctx.rt, out, scope, { title, text }, cmd.opts<AskOptions>()),
        );
      },
    );
};
