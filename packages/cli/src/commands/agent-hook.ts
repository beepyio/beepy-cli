// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Command } from "commander";
import type { Ask } from "@beepyio/sdk";
import type { AskDetailsInput } from "@beepyio/sdk";
import { hiddenIn, saidLine, shellDetails, withAbout } from "../core/ask-details.js";
import { buildQuestion, waitSeconds } from "../core/ask-input.js";
import { takeBack } from "../core/ask-wait.js";
import { PASSED_ON } from "../core/child.js";
import {
  checkHidden,
  firstChange,
  followLine,
  readShellFiles,
  type FileStates,
} from "../core/command-files.js";
import { cardLine, comparedFiles } from "./card-line.js";
import { CliError, type CliErrorCode } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import {
  hookAnswer,
  readHookRequest,
  type HookRequest,
  type ShellRequest,
  type Verdict,
} from "../core/hook-request.js";
import { checkChannel } from "../core/post-input.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { clean, jsonText } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import { askSender, askWhileSame, DEFAULT_KIND, type Asking, type CommandAsk } from "./ask.js";
import { runAction, type Context, type Scope } from "./context.js";
import { problemJson } from "./render.js";

const t = messages.agent.hook;

/** Under the 10 minutes that Claude Code gives a hook: past those it stops the hook and goes on without its answer. */
const DEFAULT_WAIT = "5m";
/** The shortest time an ask can be open. */
const MIN_WAIT_S = 60;
/** A request holds what the tool gets, such as a whole file that Claude writes. */
const MAX_REQUEST_BYTES = 32 * 1024 * 1024;

/** Failures after which not even the person at the computer should be asked: the yes no longer fits, or nobody can judge. */
const DENIED: ReadonlySet<CliErrorCode> = new Set<CliErrorCode>([
  "command_file_gone",
  "command_changed_again",
  "command_no_time",
  "runs_unseen_character",
]);

/** What to do instead, for failures that a change of the command mends. */
const HINTS: Readonly<Partial<Record<CliErrorCode, string>>> = {
  secret_may_run: messages.errors.secret_may_run_hint,
  password_takes_no_value: messages.errors.password_takes_no_value_hint,
};

interface HookOptions {
  readonly wait: string;
  readonly channel?: string;
}

const deny = (reason: string): Verdict => ({ decision: "deny", reason });
const atTheDesk = (reason: string): Verdict => ({ decision: "ask", reason });

/**
 * A machine on which Ctrl-C, SIGTERM and SIGHUP all only stop the wait: Claude Code ends a hook with a signal, and the
 * ask is to be canceled then. One that came before the wait counts too.
 */
function stoppable(rt: Runtime) {
  let stopped = false;
  const handlers = new Set<() => void>();
  const off = rt.onSignals(PASSED_ON, () => {
    stopped = true;
    for (const handler of handlers) handler();
  });
  const onInterrupt: Runtime["onInterrupt"] = (handler) => {
    handlers.add(handler);
    if (stopped) handler();
    return () => {
      handlers.delete(handler);
      return Promise.resolve();
    };
  };
  return { rt: { ...rt, onInterrupt }, isStopped: () => stopped, off };
}

/** The line under the command: what beepy compared, what Claude Code asks for beside it, and what Claude says. */
const aboutLine = (
  rt: Runtime,
  run: ShellRequest,
  files: FileStates,
  details: AskDetailsInput,
  changed?: readonly string[],
): string =>
  cardLine({
    details,
    isKnown: followLine(rt, run.command, run.shell).isKnown,
    compared: comparedFiles(rt, files, details.runs),
    changed,
    more: [
      ...(run.outsideSandbox ? [t.outsideSandbox] : []),
      ...(run.inBackground ? [t.inBackground] : []),
    ],
    said: { text: saidLine(run.description), by: t.claudeSays },
  });

/** Asks on the phone whether the command may run, and says what that means for Claude Code. */
async function askFirst(
  base: Runtime,
  out: Output,
  scope: Scope,
  run: ShellRequest,
  o: { readonly waitS: number; readonly channel: string | undefined },
): Promise<Verdict> {
  const { rt, isStopped, off } = stoppable(base);
  /** The last ask that was sent, as long as its answer has not been read. */
  let open: { readonly api: Asking["api"]; readonly ask: Ask } | null = null;
  try {
    const shown = shellDetails(run.command, rt.cwd);
    const hidden = hiddenIn(run.command);
    let files = await readShellFiles(rt, run.command, run.shell);
    const about = (changed?: readonly string[]) => aboutLine(rt, run, files, shown, changed);
    await checkHidden(rt, hidden, files);
    const { channelId, ...sender } = await askSender(rt, out, scope, o.channel);
    // Nobody is asked with a test key, so there is no yes to wait for.
    if (scope.key?.prefix === "bpy_test_") return atTheDesk(t.testKey);
    const request: CommandAsk = {
      title: t.title,
      details: withAbout(shown, about()),
      questions: [
        buildQuestion(
          { confirm: true, options: [], allowText: false },
          { approve: messages.ask.approve, deny: messages.ask.deny },
        ),
      ],
      ...(channelId === undefined ? {} : { channel_id: channelId }),
      expires_in: o.waitS,
      kind: DEFAULT_KIND,
    };
    const [question] = request.questions;
    if (question === undefined) return deny(t.failed);
    const asking: Asking = {
      rt,
      out,
      scope,
      ...sender,
      create: async (body, key) => {
        if (isStopped()) throw new CliError("hook_stopped");
        const created = await sender.create(body, key);
        open = { api: sender.api, ask: created.data };
        return created;
      },
      question,
      confirm: true,
      lines: { style: out.err, write: () => undefined },
      starts: true,
      ownKey: false,
      keepOpen: false,
    };
    const { exit, ask } = await askWhileSame(asking, request, o.waitS, {
      changed: async () => {
        open = null;
        const now = await readShellFiles(rt, run.command, run.shell);
        await checkHidden(
          rt,
          hidden.filter(({ isShape }) => isShape),
          now,
        );
        const change = firstChange(files, now);
        files = now;
        return change;
      },
      about,
    });
    // A signal in the same moment as the yes counts too.
    if (exit === ExitCode.Ok) await off();
    if (isStopped()) return deny(t.stopped);
    switch (exit) {
      case ExitCode.Ok:
        return (ask.answer as Ask["answer"] | undefined)?.source === "test"
          ? atTheDesk(t.testKey)
          : { decision: "allow", reason: t.approved, input: run.input };
      case ExitCode.AskDenied:
        return deny(t.denied);
      case ExitCode.AskCancelled:
        return deny(t.cancelled);
      case ExitCode.AskExpired:
      case ExitCode.AskOpen:
        // Its time is over by this computer's clock; Beepy's may be a little behind.
        await takeBack(sender.api, ask);
        return atTheDesk(t.noAnswer);
      default:
        return deny(t.failed);
    }
  } catch (error) {
    const left = open as { readonly api: Asking["api"]; readonly ask: Ask } | null;
    // Nobody reads its answer anymore, so nobody should be able to give one.
    if (left !== null) await takeBack(left.api, left.ask);
    if (isStopped()) return deny(t.stopped);
    const { title } = problemJson(error);
    // What to do instead: the reason is all that Claude Code and the person at the computer get.
    const hint = error instanceof CliError ? HINTS[error.code] : undefined;
    const why = clean([String(title), ...(hint === undefined ? [] : [hint])].join(" "));
    return error instanceof CliError && DENIED.has(error.code)
      ? deny(t.notAllowed(why))
      : atTheDesk(t.notAsked(why));
  } finally {
    await off();
  }
}

/** Never "allow" without a yes; and "deny" in place of "ask" where Claude Code could go on without asking. */
async function decide(
  rt: Runtime,
  out: Output,
  scope: Scope,
  request: HookRequest,
  o: { readonly waitS: number; readonly channel: string | undefined },
): Promise<Verdict> {
  const { run, unknownField, tool, cwd } = request;
  const verdict =
    run === null
      ? atTheDesk(t.otherTool(clean(tool)))
      : unknownField !== null
        ? atTheDesk(t.unknownField(clean(unknownField)))
        : await askFirst({ ...rt, cwd }, out, scope, run, o);
  return verdict.decision === "ask" && !request.canPrompt
    ? deny(t.noPrompt(verdict.reason))
    : verdict;
}

/** Answers one request of Claude Code. A failure is no answer: it ends with exit code 2, which blocks the step. */
async function hook(rt: Runtime, loud: Output, scope: Scope, opts: HookOptions): Promise<ExitCode> {
  const waitS = waitSeconds(opts.wait);
  if (waitS < MIN_WAIT_S) throw new CliError("hook_wait_too_short");
  if (opts.channel !== undefined) checkChannel(opts.channel);
  if (rt.stdinIsTTY) throw new CliError("hook_input_missing");
  const request = readHookRequest(
    await rt.readStdin(MAX_REQUEST_BYTES).catch(() => {
      throw new CliError("hook_request_unreadable");
    }),
  );
  const none = () => undefined;
  // stdout holds the answer alone: one more line there, and Claude Code would not read it.
  const out: Output = { ...loud, json: false, moving: false, line: none, hint: none, data: none };
  const verdict = await decide(rt, out, scope, request, { waitS, channel: opts.channel });
  loud.io.out(`${jsonText(hookAnswer(verdict))}\n`);
  return ExitCode.Ok;
}

export function registerAgentHook(agent: Command, ctx: Context): void {
  agent
    .command("hook")
    .description(messages.commands.agentHook)
    .option("--wait <duration>", t.options.wait, DEFAULT_WAIT)
    .option("--channel <channel>", messages.send.options.channel)
    .addHelpText("after", t.help)
    .action(async (opts: HookOptions, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => hook(ctx.rt, out, scope, opts));
    });
}

/**
 * Is this a call of `beepy agent hook`? Claude Code lets the step go on after every exit code but 0 and 2, so whatever
 * fails in such a call, a typing error in the settings included, has to end with 2.
 */
export function isHookCall(args: readonly string[]): boolean {
  const words: string[] = [];
  for (let i = 0; i < args.length && words.length < 2; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "--profile") i += 1;
    else if (!arg.startsWith("-")) words.push(arg);
  }
  return words[0] === "agent" && words[1] === "hook";
}

/** The exit code that blocks the step in Claude Code. */
export const HOOK_BLOCKS = 2;
