// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { isAbsolute } from "node:path";
import { CliError } from "./errors.js";

/** The one event of Claude Code that `beepy agent hook` answers: it comes before a tool runs, and can stop it. */
export const HOOK_EVENT = "PreToolUse";

/** A command that Claude Code is about to run in a shell. */
export interface ShellRequest {
  readonly shell: "posix" | "powershell";
  readonly command: string;
  /** What Claude says that the command does. Nobody checked it. */
  readonly description: string | undefined;
  readonly inBackground: boolean;
  readonly outsideSandbox: boolean;
  /** The whole input of the tool, as it came. */
  readonly input: Readonly<Record<string, unknown>>;
}

/** What Claude Code hands in on stdin before a tool runs. */
export interface HookRequest {
  readonly tool: string;
  /** The folder that the tool runs in. */
  readonly cwd: string;
  /** Whether "ask" surely brings a prompt (or a denial, where nobody can answer one) in Claude Code's permission mode. */
  readonly canPrompt: boolean;
  /** Null for a tool that runs no shell command. */
  readonly run: ShellRequest | null;
  /** A field of the tool's input that this version does not know, so that nobody would hear of it; else null. */
  readonly unknownField: string | null;
}

const SHELLS: ReadonlyMap<string, ShellRequest["shell"]> = new Map([
  ["Bash", "posix"],
  ["PowerShell", "powershell"],
]);

/** The fields of a shell tool's input, and what each holds. */
const FIELDS: ReadonlyMap<string, string> = new Map([
  ["command", "string"],
  ["description", "string"],
  ["timeout", "number"],
  ["run_in_background", "boolean"],
  ["dangerouslyDisableSandbox", "boolean"],
]);

/**
 * Modes whose rules say that a hook's "ask" prompts, or denies where nobody can answer. `bypassPermissions` skips
 * prompts, and so may `plan` with it; a mode that this version does not know may too.
 */
const PROMPTING: ReadonlySet<unknown> = new Set(["default", "acceptEdits", "auto", "dontAsk"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads the request. Fails when it is none, or one of another event: there is no form to answer it in then. */
export function readHookRequest(text: string): HookRequest {
  let request: unknown;
  try {
    request = JSON.parse(text);
  } catch {
    throw new CliError("hook_request_unreadable");
  }
  if (!isObject(request)) throw new CliError("hook_request_unreadable");
  const { hook_event_name: event, tool_name: tool, tool_input: input, cwd } = request;
  if (typeof event === "string" && event !== HOOK_EVENT)
    throw new CliError("hook_event_unknown", event);
  if (
    event !== HOOK_EVENT ||
    typeof tool !== "string" ||
    tool === "" ||
    !isObject(input) ||
    typeof cwd !== "string" ||
    !isAbsolute(cwd)
  )
    throw new CliError("hook_request_unreadable");
  const canPrompt = PROMPTING.has(request.permission_mode);
  const shell = SHELLS.get(tool);
  if (shell === undefined) return { tool, cwd, canPrompt, run: null, unknownField: null };
  const { command, description } = input;
  if (typeof command !== "string") throw new CliError("hook_request_unreadable");
  const unknownField =
    Object.entries(input).find(([name, value]) => typeof value !== FIELDS.get(name))?.[0] ?? null;
  return {
    tool,
    cwd,
    canPrompt,
    run: {
      shell,
      command,
      description: typeof description === "string" ? description : undefined,
      inBackground: input.run_in_background === true,
      outsideSandbox: input.dangerouslyDisableSandbox === true,
      input,
    },
    unknownField,
  };
}

/** What the hook tells Claude Code: let the tool run, stop it, or have the person at the computer decide. */
export type Verdict =
  | { readonly decision: "allow"; readonly reason: string; readonly input: ShellRequest["input"] }
  | { readonly decision: "deny" | "ask"; readonly reason: string };

/** The verdict in the form that Claude Code reads from stdout. */
export function hookAnswer(verdict: Verdict): Record<string, unknown> {
  return {
    hookSpecificOutput: {
      hookEventName: HOOK_EVENT,
      permissionDecision: verdict.decision,
      permissionDecisionReason: verdict.reason,
      // The input that was approved, so that no other hook's change of it runs in its place.
      ...(verdict.decision === "allow" ? { updatedInput: verdict.input } : {}),
    },
  };
}
