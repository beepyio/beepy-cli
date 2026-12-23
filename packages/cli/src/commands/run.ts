// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { randomUUID } from "node:crypto";
import { constants } from "node:os";
import { Option, type Command } from "commander";
import type { KeyInfo, Priority, Run, RunEnd, RunStart } from "@beepyio/sdk";
import { withRetries, type Api } from "../core/api.js";
import { ApiError, CliError, NetworkError } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import { checkChannel, checkUrl, chooseChannel, wantedById } from "../core/post-input.js";
import {
  checkRunKey,
  checkRunTitle,
  createTail,
  defaultTitle,
  newRunKey,
  tailLines,
  type Tail,
} from "../core/run-input.js";
import { LINE_BREAK_REFUSED, type ChildExit, type Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { clean, fitLine, jsonText } from "../ui/layout.js";
import type { Style } from "../ui/style.js";
import type { Output } from "../ui/output.js";
import { duration } from "../ui/time.js";
import { runAction, type RegisterCommand, type Scope } from "./context.js";
import { offlineChannel, printDryRun } from "./dry-run.js";
import {
  allChannels,
  channelWanted,
  placeWith,
  PRIORITIES,
  signedIn,
  toChannel,
  whereText,
} from "./post-shared.js";
import { problemJson } from "./render.js";

const t = { ...messages.run, dryRunEnd: messages.dryRun.thenRunEnd };

/** How long the command waits for the start call at most; after that it starts anyway and the line comes later. */
const HEAD_START_MS = 2_000;
/** An empty update this often keeps a long run from going stale (the API marks it stale after an hour without one). */
const HEARTBEAT_MS = 5 * 60_000;
/** Signals passed on to the command. */
const PASSED_ON: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
/**
 * A command ended by one of these was stopped on purpose, or its reader went away (SIGPIPE): the run ends `cancelled`.
 * Others (SIGKILL, SIGSEGV …) are a crash: the run fails.
 */
const STOP_SIGNALS: ReadonlySet<string> = new Set([...PASSED_ON, "SIGPIPE"]);
/** Exit codes of the shells for a command that could not start. */
const NOT_FOUND = 127;
const NOT_RUNNABLE = 126;

interface RunOptions {
  readonly title?: string;
  readonly runKey?: string;
  readonly tail?: string;
  readonly priority?: Priority;
  readonly url?: string;
  readonly channel?: string;
  readonly strict?: boolean;
  readonly dryRun?: boolean;
}

/** The start call's outcome: the run and where it went, or why there is none. It never throws. */
type Started =
  | { readonly ok: true; readonly api: Api; readonly run: Run; readonly where: string }
  | { readonly ok: false; readonly error: unknown };

/** How the command ended, as the run and the exit code tell it. */
interface Outcome {
  readonly result: RunEnd["result"];
  readonly code: number;
  readonly signal: NodeJS.Signals | null;
  /** Why it could not start; null when it ran. */
  readonly notStarted: string | null;
}

/** The end call's outcome. */
type Ended =
  | { readonly state: "posted" | "already"; readonly run: Run }
  | { readonly state: "none" }
  | { readonly state: "failed"; readonly error: unknown };

/** An error in one line: what happened and its code, for a warning that must not stop the command. */
function reason(error: unknown): string {
  const p = problemJson(error);
  const title = clean(typeof p.title === "string" ? p.title : String(p.code));
  if (error instanceof ApiError) return `${title} (${String(error.status)} ${String(p.code)})`;
  if (error instanceof NetworkError)
    return `${title} (${messages.errors.network(clean(error.reason))})`;
  if (error instanceof CliError && error.code === "not_signed_in") {
    return `${title} ${messages.errors.not_signed_in_hint}`;
  }
  return title;
}

/** Key read, channel choice and `POST /v1/runs`, with the usual retries. */
async function startRun(
  rt: Runtime,
  scope: Scope,
  request: Omit<RunStart, "channel_id">,
  o: RunOptions,
  json: boolean,
  style: Style,
  onKey: (apiKey: string) => void,
): Promise<Started> {
  try {
    const { api, apiKey, place, local } = await signedIn(rt, scope, {});
    onKey(apiKey);
    const wanted = channelWanted(rt, o.channel, local);
    const info: KeyInfo | null =
      json && wantedById(wanted) ? null : await withRetries(rt, () => api.getKey());
    const choice = await chooseChannel(info, wanted, () => allChannels(rt, api, () => undefined));
    const body: RunStart = {
      ...request,
      ...(choice.channelId === undefined ? {} : { channel_id: choice.channelId }),
    };
    const startKey = randomUUID();
    const { data: run } = await toChannel(wanted, () =>
      withRetries(rt, () => api.startRun(body, startKey)),
    );
    return {
      ok: true,
      api,
      run,
      where: whereText(run.channel_id, choice, placeWith(place, info?.workspace?.name), style),
    };
  } catch (error) {
    return { ok: false, error };
  }
}

/** Empty updates until `stop` aborts; a run that is no longer running (409) or gone (404) needs no more. */
async function heartbeat(rt: Runtime, api: Api, runId: string, stop: AbortSignal): Promise<void> {
  for (;;) {
    await rt.sleep(HEARTBEAT_MS, stop);
    if (stop.aborted) return;
    try {
      await api.heartbeatRun(runId);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) return;
    }
  }
}

function outcomeOf(exit: ChildExit | null, spawnError: unknown): Outcome {
  if (exit === null) {
    const code = (spawnError as { code?: unknown } | null)?.code;
    const missing = code === "ENOENT";
    return {
      result: "failed",
      code: missing ? NOT_FOUND : NOT_RUNNABLE,
      signal: null,
      notStarted: missing ? t.notFound : code === LINE_BREAK_REFUSED ? t.lineBreak : t.notRunnable,
    };
  }
  if (exit.signal !== null) {
    const number = (constants.signals as Partial<Record<string, number>>)[exit.signal] ?? 0;
    return {
      result: STOP_SIGNALS.has(exit.signal) ? "cancelled" : "failed",
      code: 128 + number,
      signal: exit.signal,
      notStarted: null,
    };
  }
  const code = exit.code ?? ExitCode.Failure;
  return { result: code === 0 ? "succeeded" : "failed", code, signal: null, notStarted: null };
}

function endBody(outcome: Outcome, after: string, tail: Tail | null): RunEnd {
  const text =
    outcome.notStarted !== null
      ? t.endText.notStarted(outcome.notStarted)
      : outcome.signal !== null
        ? t.endText.signal(outcome.signal, after)
        : t.endText.exited(String(outcome.code), after);
  const log = tail?.text() ?? "";
  return {
    result: outcome.result,
    text,
    ...(log === "" ? {} : { body: log, body_type: "log" as const }),
  };
}

async function endRun(rt: Runtime, started: Started, body: RunEnd): Promise<Ended> {
  if (!started.ok) return { state: "none" };
  const endKey = randomUUID();
  try {
    const run = await withRetries(rt, () => started.api.endRun(started.run.id, body, endKey));
    return { state: run.status === body.result ? "posted" : "already", run };
  } catch (error) {
    return { state: "failed", error };
  }
}

/** Beepy's own lines: on stderr, each starting with a status symbol; with `--json`, one JSON object per event. */
function reporter(out: Output, title: string) {
  const s = out.err;
  const dot = s.sym("dot");
  const em = (text: string) => s.bold(text);
  const write = (symbol: string, build: (shown: string) => string, shown: string) => {
    const line = (text: string) => `${symbol} ${build(text)}`;
    out.hint(fitLine(line, shown, out.width, s.sym("ell")));
  };
  const warn = (text: string) => {
    write(s.paint("warning", s.sym("warn")), (x) => x, text);
  };
  const event = (value: Record<string, unknown>) => {
    out.hint(jsonText(value));
  };

  return {
    started(started: Started, runKey: string) {
      if (out.json) {
        event(
          started.ok
            ? {
                event: "started",
                title,
                run_key: started.run.run_key,
                posted: true,
                run_id: started.run.id,
                post_id: started.run.post_id,
                channel_id: started.run.channel_id,
                dry_run: started.run.dry_run === true,
              }
            : {
                event: "started",
                title,
                run_key: runKey,
                posted: false,
                problem: problemJson(started.error),
              },
        );
        return;
      }
      if (!started.ok) {
        warn(t.notPosted(reason(started.error)));
        return;
      }
      const where = started.where;
      write(
        s.paint("subtle", s.sym("arr")),
        (x) => s.paint("muted", t.started(x, where, dot)),
        clean(title),
      );
      if (started.run.dry_run === true) out.hint(`  ${s.paint("warning", t.test(dot))}`);
    },

    ended(outcome: Outcome, seconds: number, started: Started, ended: Ended) {
      const after = duration(seconds);
      if (out.json) {
        const run = ended.state === "posted" || ended.state === "already" ? ended.run : null;
        const name = { succeeded: "finished", failed: "failed", cancelled: "cancelled" }[
          outcome.result
        ];
        event({
          event: name,
          title,
          result: outcome.result,
          exit_code: outcome.code,
          signal: outcome.signal,
          duration_s: Math.round(seconds),
          posted: ended.state === "posted",
          run_id: started.ok ? started.run.id : null,
          post_id: started.ok ? started.run.post_id : null,
          ...(run !== null && ended.state === "already" ? { status: run.status } : {}),
          ...(ended.state === "failed" ? { problem: problemJson(ended.error) } : {}),
        });
        return;
      }
      if (ended.state === "failed") warn(t.endNotPosted(reason(ended.error)));
      const where = started.ok ? started.where : "";
      const post =
        ended.state === "posted"
          ? t.posted(where)
          : ended.state === "already"
            ? t.alreadyEnded(ended.run.status)
            : t.postNotPosted;
      // The API may leave the ID of the post out.
      const shownId: string | undefined = started.ok ? started.run.post_id : undefined;
      const postId = shownId ? s.paint("subtle", ` ${dot} ${messages.send.post(shownId)}`) : "";
      const failedExit = outcome.signal !== null || outcome.code !== 0;
      const exitPart = s.paint(
        failedExit ? "error" : "muted",
        outcome.signal ?? t.exit(String(outcome.code)),
      );
      const tail = (after: string | null) =>
        `  ${exitPart}${after === null ? "" : s.paint("subtle", ` ${dot} ${after}`)}`;
      if (outcome.notStarted !== null) {
        const why = outcome.notStarted;
        write(
          s.paint("error", s.sym("err")),
          (x) => `${t.couldNotStart(x, why, em)}${tail(null)}`,
          clean(title),
        );
      } else if (outcome.result === "succeeded") {
        write(
          s.paint("success", s.sym("ok")),
          (x) => `${t.finished(x, em)}${tail(after)}`,
          clean(title),
        );
      } else if (outcome.result === "cancelled") {
        write(
          s.paint("warning", s.sym("warn")),
          (x) => `${t.stopped(x, em)}${tail(after)}`,
          clean(title),
        );
      } else {
        write(
          s.paint("error", s.sym("err")),
          (x) => `${t.failed(x, em)}${tail(after)}`,
          clean(title),
        );
      }
      if (started.ok) out.hint(`  ${s.paint("muted", post)}${postId}`);
    },
  };
}

/**
 * Wraps a command: starts a run, runs the command with its input and output untouched, keeps the run alive, ends it
 * with the result, and exits with the command's own code. A problem with Beepy is a warning, never a reason to skip or
 * fail the command; only a wrong use of `beepy run` itself (exit 64) stops before the command runs.
 */
async function runCommand(
  rt: Runtime,
  out: Output,
  scope: Scope,
  argv: readonly [string, ...string[]],
  o: RunOptions,
): Promise<number> {
  const title = o.title === undefined ? defaultTitle(argv) : checkRunTitle(o.title);
  const runKey = o.runKey === undefined ? newRunKey() : checkRunKey(o.runKey);
  const tailCount = o.tail === undefined ? null : tailLines(o.tail);
  const url = o.url === undefined ? undefined : checkUrl(o.url);
  if (o.channel !== undefined) checkChannel(o.channel);
  const request: Omit<RunStart, "channel_id"> = {
    run_key: runKey,
    title,
    ...(url === undefined ? {} : { url }),
    ...(o.priority === undefined ? {} : { priority: o.priority }),
  };

  if (o.dryRun === true) {
    const { channelId, wanted } = await offlineChannel(rt, scope, o.channel);
    return printDryRun(rt, out, scope, {
      method: "POST",
      path: "/v1/runs",
      idempotencyKey: randomUUID(),
      body: { ...request, ...(channelId === undefined ? {} : { channel_id: channelId }) },
      channel: wanted,
      later: { method: "POST", path: "/v1/runs/{run_id}/end", note: t.dryRunEnd },
    });
  }

  const report = reporter(out, title);

  let apiKey: string | null = null;
  const stopHeartbeat = new AbortController();
  const starting = startRun(rt, scope, request, o, out.json, out.out, (key) => {
    apiKey = key;
  }).then((started) => {
    report.started(started, runKey);
    if (started.ok) void heartbeat(rt, started.api, started.run.id, stopHeartbeat.signal);
    return started;
  });
  const headStart = new AbortController();
  await Promise.race([starting, rt.sleep(HEAD_START_MS, headStart.signal)]);
  headStart.abort();

  const tail = tailCount === null ? null : createTail(tailCount, () => apiKey);
  const begun = rt.now();
  let exit: ChildExit | null = null;
  let spawnError: unknown = null;
  let off: () => void = () => undefined;
  try {
    const child = rt.spawn(
      argv,
      tail === null
        ? undefined
        : (chunk) => {
            tail.push(chunk);
          },
    );
    off = rt.onSignals(PASSED_ON, (signal) => {
      // With a terminal, Ctrl-C has already reached the command; a second SIGINT makes some tools quit at once.
      if (signal === "SIGINT" && rt.hasTerminal) return;
      child.kill(signal);
    });
    exit = await child.exited;
  } catch (error) {
    spawnError = error;
  } finally {
    off();
    stopHeartbeat.abort();
  }
  const seconds = (rt.now() - begun) / 1000;
  const outcome = outcomeOf(exit, spawnError);

  const started = await starting;
  const ended = await endRun(rt, started, endBody(outcome, duration(seconds), tail));
  report.ended(outcome, seconds, started, ended);

  if (outcome.signal !== null) rt.raise(outcome.signal);
  const beepyFailed = !started.ok || ended.state === "failed";
  return o.strict === true && beepyFailed && outcome.code === 0 ? ExitCode.Failure : outcome.code;
}

export const registerRun: RegisterCommand = (program, ctx) => {
  program
    .command("run")
    .description(messages.commands.run)
    .usage("[options] -- <command> [args...]")
    .argument("<command...>", t.args.command)
    .option("--title <title>", t.options.title)
    .option("--run-key <key>", t.options.runKey)
    .option("--tail <lines>", t.options.tail)
    .option("--channel <channel>", messages.send.options.channel)
    .addOption(new Option("--priority <level>", messages.send.options.priority).choices(PRIORITIES))
    .option("--url <url>", messages.send.options.url)
    .option("--strict", t.options.strict)
    .option("--dry-run", messages.dryRun.option)
    .addHelpText("after", t.examples)
    .action(async (argv: [string, ...string[]], _opts: RunOptions, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) =>
        runCommand(ctx.rt, out, scope, argv, cmd.opts<RunOptions>()),
      );
    });
};
