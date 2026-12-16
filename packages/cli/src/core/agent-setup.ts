// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { lstat, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  foldersToRemove,
  missingFolders,
  rememberFolders,
  removeFolders,
} from "./agent-folders.js";
import { SKILL_TEXT } from "./agent-skill.js";
import { removeNested, setNested } from "./json-edit.js";
import type { Runtime } from "./runtime.js";
import { CLI_VERSION } from "./version.js";

/**
 * `beepy agent setup`: puts the Beepy skill (and, when asked, the `beepy mcp` server) where a coding agent reads it.
 * Only the part beepy owns is ever written: a file that carries the beepy marker, or the marked block in a shared file.
 * Everything else in a file is kept as it is. Never a key or a token: the MCP entry runs `beepy mcp`, which asks for a
 * consent in the browser.
 */

export const AGENTS = ["claude-code", "cursor", "codex"] as const;
export type AgentId = (typeof AGENTS)[number];
export type AgentScope = "project" | "user";
export type PartKind = "skill" | "mcp";

/** What setup does with one file. */
export type Action =
  | "create"
  | "update"
  | "unchanged"
  /** The file or MCP entry is there but beepy did not write it; left alone (`--force` replaces it). */
  | "not_managed"
  /** The file could not be read as it should be (bad JSON, a beepy block without its end); left alone. */
  | "unreadable"
  /** The agent has no file for this part in this scope (Cursor keeps user rules in its settings). */
  | "unsupported"
  /** The file, or a folder on the way to it inside the project, is a symbolic link; left alone, never read or written. */
  | "symlink";

export interface Change {
  readonly agent: AgentId;
  readonly kind: PartKind;
  /** Null when unsupported. */
  readonly path: string | null;
  readonly action: Action;
  /** The beepy-cli version that wrote the installed copy, when beepy wrote it. */
  readonly installed: string | null;
  readonly before: string | null;
  readonly after: string | null;
}

export interface SetupOptions {
  readonly mcp: boolean;
  readonly force: boolean;
}

/** The program an agent starts for the MCP server: `beepy mcp`, found on PATH. */
const MCP_COMMAND = "beepy";
const MCP_ARGS = ["mcp"];

// ---- where each agent reads --------------------------------------------------------------------------------------------

function claudeHome(rt: Runtime): string {
  const dir = rt.env.CLAUDE_CONFIG_DIR;
  return dir !== undefined && dir !== "" ? dir : join(rt.homedir, ".claude");
}

function codexHome(rt: Runtime): string {
  const dir = rt.env.CODEX_HOME;
  return dir !== undefined && dir !== "" ? dir : join(rt.homedir, ".codex");
}

/** The skill file and the MCP config of an agent in a scope. */
export function agentPaths(
  rt: Runtime,
  agent: AgentId,
  scope: AgentScope,
): { readonly skill: string | null; readonly mcp: string } {
  const root = rt.cwd;
  switch (agent) {
    case "claude-code": {
      if (scope === "project") {
        return {
          skill: join(root, ".claude", "skills", "beepy", "SKILL.md"),
          mcp: join(root, ".mcp.json"),
        };
      }
      const home = claudeHome(rt);
      const config = rt.env.CLAUDE_CONFIG_DIR;
      return {
        skill: join(home, "skills", "beepy", "SKILL.md"),
        mcp:
          config !== undefined && config !== ""
            ? join(config, ".claude.json")
            : join(rt.homedir, ".claude.json"),
      };
    }
    case "cursor":
      return scope === "project"
        ? {
            skill: join(root, ".cursor", "rules", "beepy.mdc"),
            mcp: join(root, ".cursor", "mcp.json"),
          }
        : { skill: null, mcp: join(rt.homedir, ".cursor", "mcp.json") };
    case "codex":
      return scope === "project"
        ? { skill: join(root, "AGENTS.md"), mcp: join(root, ".codex", "config.toml") }
        : { skill: join(codexHome(rt), "AGENTS.md"), mcp: join(codexHome(rt), "config.toml") };
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** The agents whose files are in the project folder (or, for `user`, in the home folder). */
export async function detectAgents(rt: Runtime, scope: AgentScope): Promise<AgentId[]> {
  const signs: Record<AgentId, readonly string[]> =
    scope === "project"
      ? {
          "claude-code": [".claude", "CLAUDE.md", ".mcp.json"].map((p) => join(rt.cwd, p)),
          cursor: [".cursor", ".cursorrules"].map((p) => join(rt.cwd, p)),
          codex: ["AGENTS.md", ".codex"].map((p) => join(rt.cwd, p)),
        }
      : {
          "claude-code": [claudeHome(rt)],
          cursor: [join(rt.homedir, ".cursor")],
          codex: [codexHome(rt)],
        };
  const found: AgentId[] = [];
  for (const agent of AGENTS) {
    const hits = await Promise.all(signs[agent].map(exists));
    if (hits.includes(true)) found.push(agent);
  }
  return found;
}

// ---- the skill text per agent ------------------------------------------------------------------------------------------

/** The skill file split at its front matter. */
function skillParts(): { readonly description: string; readonly body: string } {
  const end = SKILL_TEXT.indexOf("\n---\n", 4);
  const front = SKILL_TEXT.slice(4, end);
  const description = /^description: (.*)$/m.exec(front)?.[1] ?? "";
  return { description, body: SKILL_TEXT.slice(end + 5).replace(/^\n+/, "") };
}

const managedLine = (version: string) =>
  `<!-- Managed by beepy agent setup (beepy-cli ${version}). Run it again to update; changes here are replaced. -->`;
const MANAGED = /<!-- Managed by beepy agent setup \(beepy-cli ([^)\s]+)\)/;
const BLOCK_START = /^<!-- beepy:start \(beepy-cli ([^)\s]+)\).*-->$/m;
const BLOCK_END = /^<!-- beepy:end -->$/m;

/** Claude Code: the skill file as published, with the beepy marker after its front matter. */
function claudeSkill(): string {
  const end = SKILL_TEXT.indexOf("\n---\n", 4) + 5;
  return `${SKILL_TEXT.slice(0, end)}${managedLine(CLI_VERSION)}\n${SKILL_TEXT.slice(end)}`;
}

/** Cursor: a rule the agent picks by its description. */
function cursorRule(): string {
  const { description, body } = skillParts();
  return `---\ndescription: ${description}\nalwaysApply: false\n---\n${managedLine(CLI_VERSION)}\n\n${body}`;
}

/** Headings one level down (outside code blocks), so the skill sits as one section of AGENTS.md. */
function demoted(text: string): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (line.startsWith("```")) fenced = !fenced;
      return !fenced && /^#{1,5} /.test(line) ? `#${line}` : line;
    })
    .join("\n");
}

/** Codex: the marked section of AGENTS.md. */
function codexBlock(): string {
  const body = demoted(skillParts().body).replace(/\n+$/, "");
  return [
    `<!-- beepy:start (beepy-cli ${CLI_VERSION}): managed by beepy agent setup; run it again to update -->`,
    body,
    "<!-- beepy:end -->",
  ].join("\n");
}

// ---- reading and planning ----------------------------------------------------------------------------------------------

/**
 * True when the file, or a folder between `base` and it, is a symbolic link (Node reports a Windows junction as one too).
 * A cloned repository can commit `AGENTS.md -> ../.bashrc` or `.codex -> ~/.codex`; following it would change a file
 * outside the project. `base` itself may be a link (a project opened through one).
 */
async function throughLink(base: string, path: string): Promise<boolean> {
  const rel = relative(base, path);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
  let current = base;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return false;
      throw error;
    }
  }
  return false;
}

/**
 * The folder whose files must not be reached through a link: the project for `--scope project` (someone else may
 * have written it). Null for `--scope user`: the home folder is the person's own, and dotfile managers link
 * `~/.claude.json` or `~/.codex/AGENTS.md` on purpose.
 */
const guardedFolder = (rt: Runtime, scope: AgentScope): string | null =>
  scope === "project" ? rt.cwd : null;

async function linked(rt: Runtime, scope: AgentScope, path: string): Promise<boolean> {
  const base = guardedFolder(rt, scope);
  return base !== null && (await throughLink(base, path));
}

/** Thrown when a link appears between planning and writing; nothing more is written. */
export class LinkedPathError extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`A symbolic link appeared on the way to ${path}; nothing more was written.`);
    this.name = "LinkedPathError";
    this.path = path;
  }
}

const LINKED = {
  action: "symlink" as const,
  installed: null,
  before: null,
  after: null,
};

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

type Planned = Pick<Change, "action" | "installed" | "after">;

/** A file beepy owns whole (Claude Code skill, Cursor rule). */
function wholeFile(before: string | null, wanted: string, force: boolean): Planned {
  if (before === null) return { action: "create", installed: null, after: wanted };
  const installed = MANAGED.exec(before)?.[1] ?? null;
  if (before === wanted) return { action: "unchanged", installed, after: before };
  if (installed === null && !force) return { action: "not_managed", installed, after: null };
  return { action: "update", installed, after: wanted };
}

/** A shared file with beepy's marked block (`start`/`end` lines); the rest stays byte for byte. */
function markedBlock(before: string | null, block: string, start: RegExp, end: RegExp): Planned {
  if (before === null) return { action: "create", installed: null, after: `${block}\n` };
  const s = start.exec(before);
  if (s === null) {
    const gap =
      before === "" ? "" : before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
    return { action: "update", installed: null, after: `${before}${gap}${block}\n` };
  }
  const tail = before.slice(s.index);
  const e = end.exec(tail);
  if (e === null) return { action: "unreadable", installed: s[1] ?? null, after: null };
  const after = `${before.slice(0, s.index)}${block}${tail.slice(e.index + e[0].length)}`;
  return { action: after === before ? "unchanged" : "update", installed: s[1] ?? null, after };
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Keys sorted, so two entries compare by what they say. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** A JSON config with `mcpServers` (Claude Code, Cursor). */
function jsonServer(before: string | null, entry: Json, force: boolean): Planned {
  if (before === null) {
    return {
      action: "create",
      installed: null,
      after: `${JSON.stringify({ mcpServers: { beepy: entry } }, null, 2)}\n`,
    };
  }
  let config: unknown;
  try {
    config = before.trim() === "" ? {} : JSON.parse(before);
  } catch {
    return { action: "unreadable", installed: null, after: null };
  }
  if (!isObject(config)) return { action: "unreadable", installed: null, after: null };
  const servers = config.mcpServers ?? {};
  if (!isObject(servers)) return { action: "unreadable", installed: null, after: null };
  const current = servers.beepy;
  if (current !== undefined && canonical(current) === canonical(entry)) {
    return { action: "unchanged", installed: null, after: before };
  }
  if (current !== undefined && !force)
    return { action: "not_managed", installed: null, after: null };
  // Only the beepy entry changes: the other servers, their order and their layout stay byte for byte.
  const after =
    before.trim() === ""
      ? `${JSON.stringify({ mcpServers: { beepy: entry } }, null, 2)}\n`
      : setNested(before, "mcpServers", "beepy", entry);
  return { action: "update", installed: null, after };
}

const TOML_START = /^# beepy:start\b.*$/m;
const TOML_END = /^# beepy:end$/m;
const TOML_BLOCK = [
  "# beepy:start (managed by beepy agent setup)",
  "[mcp_servers.beepy]",
  `command = ${JSON.stringify(MCP_COMMAND)}`,
  `args = ${JSON.stringify(MCP_ARGS)}`,
  "# beepy:end",
].join("\n");

/** Codex's config.toml. A `mcp_servers.beepy` table beepy did not write is never touched, even with `--force`. */
function tomlServer(before: string | null): Planned {
  if (
    before !== null &&
    !TOML_START.test(before) &&
    /^\s*\[\s*mcp_servers\.["']?beepy["']?\s*\]/m.test(before)
  ) {
    return { action: "not_managed", installed: null, after: null };
  }
  const planned = markedBlock(before, TOML_BLOCK, TOML_START, TOML_END);
  return { ...planned, installed: null };
}

/** What setup would do for one agent, without writing. */
export async function planSetup(
  rt: Runtime,
  agent: AgentId,
  scope: AgentScope,
  opts: SetupOptions,
): Promise<Change[]> {
  const paths = agentPaths(rt, agent, scope);
  const changes: Change[] = [];
  if (paths.skill === null) {
    changes.push({
      agent,
      kind: "skill",
      path: null,
      action: "unsupported",
      installed: null,
      before: null,
      after: null,
    });
  } else if (await linked(rt, scope, paths.skill)) {
    changes.push({ agent, kind: "skill", path: paths.skill, ...LINKED });
  } else {
    const before = await readText(paths.skill);
    const planned =
      agent === "codex"
        ? markedBlock(before, codexBlock(), BLOCK_START, BLOCK_END)
        : wholeFile(before, agent === "cursor" ? cursorRule() : claudeSkill(), opts.force);
    changes.push({ agent, kind: "skill", path: paths.skill, before, ...planned });
  }
  if (opts.mcp && (await linked(rt, scope, paths.mcp))) {
    changes.push({ agent, kind: "mcp", path: paths.mcp, ...LINKED });
  } else if (opts.mcp) {
    const before = await readText(paths.mcp);
    const planned =
      agent === "codex" ? tomlServer(before) : jsonServer(before, mcpEntry(agent), opts.force);
    changes.push({ agent, kind: "mcp", path: paths.mcp, before, ...planned });
  }
  return changes;
}

/** The MCP entry setup writes for an agent (JSON configs). */
function mcpEntry(agent: AgentId): Json {
  return agent === "claude-code"
    ? { type: "stdio", command: MCP_COMMAND, args: MCP_ARGS }
    : { command: MCP_COMMAND, args: MCP_ARGS };
}

/**
 * Writes the files of `create` / `update` changes (folders made as needed, and noted so remove can take them out).
 * The path is checked for links again just before each write (`scope` as planned).
 */
export async function applyChanges(
  rt: Runtime,
  changes: readonly Change[],
  scope: AgentScope,
): Promise<void> {
  const made: string[] = [];
  try {
    await writeChanges(rt, scope, changes, made);
  } finally {
    await rememberFolders(rt, made);
  }
}

async function writeChanges(
  rt: Runtime,
  scope: AgentScope,
  changes: readonly Change[],
  made: string[],
): Promise<void> {
  for (const change of changes) {
    if (
      (change.action !== "create" && change.action !== "update") ||
      change.path === null ||
      change.after === null
    ) {
      continue;
    }
    if (await linked(rt, scope, change.path)) throw new LinkedPathError(change.path);
    const missing = await missingFolders(dirname(change.path));
    await mkdir(dirname(change.path), { recursive: true });
    made.push(...missing);
    await writeFile(change.path, change.after);
  }
}

// ---- remove -----------------------------------------------------------------------------------------------------------

/** What `beepy agent remove` does with one file. */
export type RemoveAction =
  /** beepy's part goes; `after` null deletes the file (nothing else was in it). */
  | "remove"
  /** Nothing of beepy's is there. */
  | "absent"
  /** There, but beepy did not write it; left alone. */
  | "not_managed"
  /** Could not be read as it should be; left alone. */
  | "unreadable"
  | "unsupported"
  /** The file, or a folder on the way to it inside the project, is a symbolic link; left alone. */
  | "symlink";

export interface Removal {
  readonly agent: AgentId;
  readonly kind: PartKind;
  readonly path: string | null;
  readonly action: RemoveAction;
  readonly installed: string | null;
  readonly before: string | null;
  /** The file after: null deletes it. */
  readonly after: string | null;
}

type PlannedRemoval = Pick<Removal, "action" | "installed" | "after">;

/** A file beepy owns whole: removed only when it carries the beepy marker. */
function removeWhole(before: string | null): PlannedRemoval {
  if (before === null) return { action: "absent", installed: null, after: null };
  const installed = MANAGED.exec(before)?.[1] ?? null;
  return installed === null
    ? { action: "not_managed", installed, after: null }
    : { action: "remove", installed, after: null };
}

/** beepy's marked block out of a shared file, with the blank line setup put before it; the rest stays byte for byte. */
function removeBlock(before: string | null, start: RegExp, end: RegExp): PlannedRemoval {
  if (before === null) return { action: "absent", installed: null, after: null };
  const s = start.exec(before);
  if (s === null) return { action: "absent", installed: null, after: null };
  const tail = before.slice(s.index);
  const e = end.exec(tail);
  if (e === null) return { action: "unreadable", installed: s[1] ?? null, after: null };
  const head = before.slice(0, s.index).replace(/\n+$/, "");
  const rest = tail.slice(e.index + e[0].length).replace(/^\n+/, "");
  const after = head === "" ? rest : rest === "" ? `${head}\n` : `${head}\n\n${rest}`;
  return { action: "remove", installed: s[1] ?? null, after: after.trim() === "" ? null : after };
}

/** The `beepy` entry out of `mcpServers`, only when it is the one setup writes. */
function removeJsonServer(before: string | null, entry: Json): PlannedRemoval {
  if (before === null) return { action: "absent", installed: null, after: null };
  let config: unknown;
  try {
    config = before.trim() === "" ? {} : JSON.parse(before);
  } catch {
    return { action: "unreadable", installed: null, after: null };
  }
  if (!isObject(config)) return { action: "unreadable", installed: null, after: null };
  const servers = config.mcpServers;
  if (servers === undefined) return { action: "absent", installed: null, after: null };
  if (!isObject(servers)) return { action: "unreadable", installed: null, after: null };
  if (servers.beepy === undefined) return { action: "absent", installed: null, after: null };
  if (canonical(servers.beepy) !== canonical(entry))
    return { action: "not_managed", installed: null, after: null };
  // Only the beepy entry goes (and `mcpServers` when it is left empty); the rest stays byte for byte.
  return { action: "remove", installed: null, after: removeNested(before, "mcpServers", "beepy") };
}

/** What remove would do for one agent, without writing: only parts beepy wrote are taken out. */
export async function planRemove(
  rt: Runtime,
  agent: AgentId,
  scope: AgentScope,
): Promise<Removal[]> {
  const paths = agentPaths(rt, agent, scope);
  const removals: Removal[] = [];
  if (paths.skill === null) {
    removals.push({
      agent,
      kind: "skill",
      path: null,
      action: "unsupported",
      installed: null,
      before: null,
      after: null,
    });
  } else if (await linked(rt, scope, paths.skill)) {
    removals.push({ agent, kind: "skill", path: paths.skill, ...LINKED });
  } else {
    const before = await readText(paths.skill);
    const planned =
      agent === "codex" ? removeBlock(before, BLOCK_START, BLOCK_END) : removeWhole(before);
    removals.push({ agent, kind: "skill", path: paths.skill, before, ...planned });
  }
  if (await linked(rt, scope, paths.mcp)) {
    removals.push({ agent, kind: "mcp", path: paths.mcp, ...LINKED });
    return removals;
  }
  const before = await readText(paths.mcp);
  const planned =
    agent === "codex"
      ? removeBlock(before, TOML_START, TOML_END)
      : removeJsonServer(before, mcpEntry(agent));
  removals.push({ agent, kind: "mcp", path: paths.mcp, before, ...planned });
  return removals;
}

/** The file is deleted (not rewritten) by this removal. */
const deletes = (r: Removal): r is Removal & { readonly path: string } =>
  r.action === "remove" && r.after === null && r.path !== null;

/**
 * The folders remove takes out with these removals: those setup made that are empty once beepy's files are gone, and
 * the Claude Code skill's own `beepy` folder. A folder that was there before setup, or holds anything else, stays.
 */
export async function planFolderRemoval(
  rt: Runtime,
  removals: readonly Removal[],
): Promise<string[]> {
  const paths = removals.flatMap((r) => (r.path === null ? [] : [r.path]));
  const deleted = removals.filter(deletes);
  const own = deleted
    .filter((r) => r.kind === "skill" && r.agent === "claude-code")
    .map((r) => dirname(r.path));
  return foldersToRemove(
    rt,
    paths,
    deleted.map((r) => r.path),
    own,
  );
}

/**
 * Applies `remove` removals: rewrites the file or deletes it, then deletes the folders `planFolderRemoval` chose. The
 * path is checked for links again just before each change (`scope` as planned).
 */
export async function applyRemovals(
  rt: Runtime,
  removals: readonly Removal[],
  folders: readonly string[],
  scope: AgentScope,
): Promise<void> {
  for (const removal of removals) {
    if (removal.action !== "remove" || removal.path === null) continue;
    if (await linked(rt, scope, removal.path)) throw new LinkedPathError(removal.path);
    if (removal.after !== null) await writeFile(removal.path, removal.after);
    else await rm(removal.path, { force: true });
  }
  await removeFolders(rt, folders);
}

// ---- status ------------------------------------------------------------------------------------------------------------

export type PartState =
  | "current"
  | "outdated"
  | "newer"
  | "changed"
  | "missing"
  | "not_managed"
  | "unreadable"
  | "unsupported"
  | "symlink";

export interface PartStatus {
  readonly agent: AgentId;
  readonly kind: PartKind;
  readonly path: string | null;
  readonly state: PartState;
  readonly installed: string | null;
}

/** -1, 0 or 1 by the numbers of two versions (a pre-release tail is ignored). */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .split(/[-+]/)[0]
      ?.split(".")
      .map((n) => Number.parseInt(n, 10) || 0) ?? [];
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

function stateOf(change: Change): PartState {
  switch (change.action) {
    case "unchanged":
      return "current";
    case "create":
      return "missing";
    case "not_managed":
    case "unreadable":
    case "unsupported":
    case "symlink":
      return change.action;
    case "update": {
      if (change.installed === null)
        return change.kind === "mcp" || change.agent === "codex" ? "missing" : "not_managed";
      const order = compareVersions(change.installed, CLI_VERSION);
      return order < 0 ? "outdated" : order > 0 ? "newer" : "changed";
    }
  }
}

/** What is installed for one agent: the skill and the MCP entry. */
export async function inspectAgent(
  rt: Runtime,
  agent: AgentId,
  scope: AgentScope,
): Promise<PartStatus[]> {
  const changes = await planSetup(rt, agent, scope, { mcp: true, force: false });
  return changes.map((change) => ({
    agent,
    kind: change.kind,
    path: change.path,
    state: stateOf(change),
    installed: change.installed,
  }));
}
