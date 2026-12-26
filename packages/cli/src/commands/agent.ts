// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { relative, sep } from "node:path";
import { Option, type Command } from "commander";
import {
  AGENTS,
  applyChanges,
  applyRemovals,
  detectAgents,
  inspectAgent,
  planFolderRemoval,
  planRemove,
  planSetup,
  LinkedPathError,
  type Action,
  type AgentId,
  type AgentScope,
  type Change,
  type PartStatus,
  type Removal,
  type RemoveAction,
} from "../core/agent-setup.js";
import { CliError } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import { lineDiff } from "../core/line-diff.js";
import type { Runtime } from "../core/runtime.js";
import { CLI_VERSION } from "../core/version.js";
import { messages } from "../i18n/index.js";
import { clean } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import type { Role } from "../ui/style.js";
import { registerAgentHook } from "./agent-hook.js";
import { runAction, type RegisterCommand } from "./context.js";

const t = messages.agent;

type AgentChoice = "auto" | "all" | AgentId;

interface TargetOptions {
  readonly agent: AgentChoice;
  readonly scope: AgentScope;
}

interface SetupFlags extends TargetOptions {
  readonly mcp?: boolean;
  readonly dryRun?: boolean;
  readonly force?: boolean;
}

/** The agents to work on: the one named, all three, or those whose files are found. */
async function chosenAgents(rt: Runtime, opts: TargetOptions): Promise<readonly AgentId[]> {
  if (opts.agent === "all") return AGENTS;
  if (opts.agent !== "auto") return [opts.agent];
  const found = await detectAgents(rt, opts.scope);
  if (found.length === 0) throw new CliError("agent_not_found", opts.scope);
  return found;
}

/** A path as a person reads it: relative to this folder for a project, `~/…` in the home folder. */
function shown(rt: Runtime, path: string | null): string {
  if (path === null) return "";
  const fromCwd = relative(rt.cwd, path);
  if (!fromCwd.startsWith("..") && fromCwd !== "") return fromCwd;
  const fromHome = relative(rt.homedir, path);
  return fromHome.startsWith("..") ? path : `~${sep}${fromHome}`;
}

const ACTION_ROLE: Record<Action, Role> = {
  create: "success",
  update: "success",
  unchanged: "muted",
  not_managed: "warning",
  unreadable: "error",
  unsupported: "muted",
  symlink: "warning",
};

/** Runs a write step; a link that appeared since planning stops it with a plain error (exit 1). */
async function guarded(rt: Runtime, write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (error) {
    if (error instanceof LinkedPathError)
      throw new CliError("agent_path_linked", shown(rt, error.path));
    throw error;
  }
}

function printDiff(out: Output, change: Change): void {
  if (change.after === null || (change.action !== "create" && change.action !== "update")) return;
  const s = out.out;
  for (const line of lineDiff(change.before ?? "", change.after)) {
    if (line.mark === "gap") out.line(s.paint("subtle", `    … ${String(line.count)}`));
    // Lines of a file in this folder (someone else may have written it): no escape sequence reaches the terminal.
    else if (line.mark === " ") out.line(s.paint("muted", `    ${clean(line.text)}`));
    else
      out.line(
        s.paint(line.mark === "+" ? "success" : "error", `  ${line.mark} ${clean(line.text)}`),
      );
  }
}

async function setup(rt: Runtime, out: Output, opts: SetupFlags): Promise<ExitCode> {
  const agents = await chosenAgents(rt, opts);
  const dryRun = opts.dryRun === true;
  const mcp = opts.mcp === true;
  const changes: Change[] = [];
  for (const agent of agents) {
    changes.push(...(await planSetup(rt, agent, opts.scope, { mcp, force: opts.force === true })));
  }
  if (!dryRun) await guarded(rt, () => applyChanges(rt, changes, opts.scope));
  const failed = changes.some(
    (c) => c.action === "not_managed" || c.action === "unreadable" || c.action === "symlink",
  );
  const code = failed ? ExitCode.Failure : ExitCode.Ok;
  if (out.json) {
    out.data({
      cli_version: CLI_VERSION,
      scope: opts.scope,
      dry_run: dryRun,
      changes: changes.map((c) => ({
        agent: c.agent,
        part: c.kind,
        path: c.path,
        action: c.action,
        installed_version: c.installed,
      })),
    });
    return code;
  }
  const s = out.out;
  const words = dryRun ? t.dryActions : t.actions;
  for (const change of changes) {
    const mark =
      change.action === "create" || change.action === "update"
        ? s.sym("ok")
        : change.action === "unchanged" || change.action === "unsupported"
          ? s.sym("dot")
          : s.sym("warn");
    const where =
      change.action === "unsupported" && change.agent === "cursor"
        ? t.unsupportedCursorUser
        : shown(rt, change.path);
    out.line(
      `${s.paint(ACTION_ROLE[change.action], mark)} ${s.bold(t.names[change.agent])} ${t.kinds[change.kind]}: ${s.paint(ACTION_ROLE[change.action], words[change.action])}  ${s.paint("subtle", where)}`,
    );
    if (dryRun) printDiff(out, change);
  }
  out.line();
  if (dryRun) out.hint(s.paint("muted", t.dryRun));
  out.hint(s.paint("muted", t.noKeyWritten));
  out.hint(s.paint("muted", mcp ? t.mcpNext : t.addMcp));
  return code;
}

function stateText(part: PartStatus): string {
  const v = part.installed ?? "";
  if (part.state === "outdated") return t.states.outdated(v);
  if (part.state === "newer") return t.states.newer(v);
  return t.states[part.state];
}

const STATE_ROLE: Record<PartStatus["state"], Role> = {
  current: "success",
  outdated: "warning",
  newer: "warning",
  changed: "warning",
  missing: "muted",
  not_managed: "warning",
  unreadable: "error",
  unsupported: "muted",
  symlink: "warning",
};

async function status(rt: Runtime, out: Output, opts: TargetOptions): Promise<ExitCode> {
  const agents = await chosenAgents(rt, opts);
  const parts: PartStatus[] = [];
  for (const agent of agents) parts.push(...(await inspectAgent(rt, agent, opts.scope)));
  if (out.json) {
    out.data({
      cli_version: CLI_VERSION,
      scope: opts.scope,
      parts: parts.map((p) => ({
        agent: p.agent,
        part: p.kind,
        path: p.path,
        state: p.state,
        installed_version: p.installed,
      })),
    });
    return ExitCode.Ok;
  }
  const s = out.out;
  for (const part of parts) {
    out.line(
      `${s.bold(t.names[part.agent])} ${t.kinds[part.kind]}: ${s.paint(STATE_ROLE[part.state], stateText(part))}  ${s.paint("subtle", shown(rt, part.path))}`,
    );
  }
  return ExitCode.Ok;
}

interface RemoveFlags extends TargetOptions {
  readonly dryRun?: boolean;
}

const REMOVE_ROLE: Record<RemoveAction, Role> = {
  remove: "success",
  absent: "muted",
  not_managed: "warning",
  unreadable: "error",
  unsupported: "muted",
  symlink: "warning",
};

/** `beepy agent remove`: the undo of setup. Only what beepy wrote goes; everything else in a file stays. */
async function remove(rt: Runtime, out: Output, opts: RemoveFlags): Promise<ExitCode> {
  const agents = await chosenAgents(rt, opts);
  const dryRun = opts.dryRun === true;
  const removals: Removal[] = [];
  for (const agent of agents) removals.push(...(await planRemove(rt, agent, opts.scope)));
  const folders = await planFolderRemoval(rt, removals);
  if (!dryRun) await guarded(rt, () => applyRemovals(rt, removals, folders, opts.scope));
  const failed = removals.some((r) => r.action === "unreadable" || r.action === "symlink");
  const code = failed ? ExitCode.Failure : ExitCode.Ok;
  if (out.json) {
    out.data({
      cli_version: CLI_VERSION,
      scope: opts.scope,
      dry_run: dryRun,
      changes: removals.map((r) => ({
        agent: r.agent,
        part: r.kind,
        path: r.path,
        action: r.action,
        file_deleted: r.action === "remove" && r.after === null,
        installed_version: r.installed,
      })),
      folders_deleted: folders,
    });
    return code;
  }
  const s = out.out;
  const words = dryRun ? t.dryRemoveActions : t.removeActions;
  for (const r of removals) {
    const mark =
      r.action === "remove"
        ? s.sym("ok")
        : r.action === "absent" || r.action === "unsupported"
          ? s.sym("dot")
          : s.sym("warn");
    const word = r.action === "remove" && r.after === null ? words.deleted : words[r.action];
    const where = r.action === "unsupported" ? "" : shown(rt, r.path);
    out.line(
      `${s.paint(REMOVE_ROLE[r.action], mark)} ${s.bold(t.names[r.agent])} ${t.kinds[r.kind]}: ${s.paint(REMOVE_ROLE[r.action], word)}  ${s.paint("subtle", where)}`,
    );
  }
  for (const folder of folders) {
    out.line(
      `${s.paint("success", s.sym("ok"))} ${s.bold(t.folder)}: ${s.paint("success", words.folder)}  ${s.paint("subtle", shown(rt, folder))}`,
    );
  }
  out.line();
  if (dryRun) out.hint(s.paint("muted", t.dryRun));
  if (removals.some((r) => r.kind === "mcp" && r.action === "remove"))
    out.hint(s.paint("muted", t.removeMcpNext));
  return code;
}

const agentOption = () =>
  new Option("--agent <agent>", t.options.agent)
    .choices(["auto", ...AGENTS, "all"])
    .default("auto");
const scopeOption = () =>
  new Option("--scope <scope>", t.options.scope).choices(["project", "user"]).default("project");

export const registerAgent: RegisterCommand = (program, ctx) => {
  const agent = program
    .command("agent")
    .description(messages.commands.agent)
    .addHelpText("after", t.examples);
  agent
    .command("setup")
    .description(messages.commands.agentSetup)
    .addOption(agentOption())
    .addOption(scopeOption())
    .option("--mcp", t.options.mcp)
    .option("--dry-run", t.options.dryRun)
    .option("--force", t.options.force)
    .addHelpText("after", t.examples)
    .action(async (opts: SetupFlags, cmd: Command) => {
      await runAction(ctx, cmd, (out) => setup(ctx.rt, out, opts));
    });
  agent
    .command("status")
    .description(messages.commands.agentStatus)
    .addOption(agentOption())
    .addOption(scopeOption())
    .action(async (opts: TargetOptions, cmd: Command) => {
      await runAction(ctx, cmd, (out) => status(ctx.rt, out, opts));
    });
  agent
    .command("remove")
    .description(messages.commands.agentRemove)
    .addOption(agentOption())
    .addOption(scopeOption())
    .option("--dry-run", t.options.dryRun)
    .action(async (opts: RemoveFlags, cmd: Command) => {
      await runAction(ctx, cmd, (out) => remove(ctx.rt, out, opts));
    });
  registerAgentHook(agent, ctx);
};
