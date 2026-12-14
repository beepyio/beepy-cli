// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import { relative, sep } from "node:path";
import { Option, type Command } from "commander";
import {
  AGENTS,
  applyChanges,
  detectAgents,
  inspectAgent,
  planSetup,
  type Action,
  type AgentId,
  type AgentScope,
  type Change,
  type PartStatus,
} from "../core/agent-setup.js";
import { CliError } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import { lineDiff } from "../core/line-diff.js";
import type { Runtime } from "../core/runtime.js";
import { CLI_VERSION } from "../core/version.js";
import { messages } from "../i18n/index.js";
import type { Output } from "../ui/output.js";
import type { Role } from "../ui/style.js";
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
};

function printDiff(out: Output, change: Change): void {
  if (change.after === null || (change.action !== "create" && change.action !== "update")) return;
  const s = out.out;
  for (const line of lineDiff(change.before ?? "", change.after)) {
    if (line.mark === "gap") out.line(s.paint("subtle", `    … ${String(line.count)}`));
    else if (line.mark === " ") out.line(s.paint("muted", `    ${line.text}`));
    else out.line(s.paint(line.mark === "+" ? "success" : "error", `  ${line.mark} ${line.text}`));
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
  if (!dryRun) await applyChanges(changes);
  const failed = changes.some((c) => c.action === "not_managed" || c.action === "unreadable");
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
};
