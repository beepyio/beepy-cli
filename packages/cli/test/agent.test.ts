// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { applyChanges, compareVersions, planSetup } from "../src/core/agent-setup.js";
import { SKILL_SHA256, SKILL_TEXT } from "../src/core/agent-skill.js";
import { lineDiff } from "../src/core/line-diff.js";
import { CLI_VERSION } from "../src/core/version.js";
import { messages } from "../src/i18n/index.js";
import { run } from "../src/program.js";
import { fakeRuntime, recordingIo } from "./helpers.js";

/** A project folder and a separate home folder. */
function machine() {
  const project = mkdtempSync(join(tmpdir(), "beepy-agent-project-"));
  const home = mkdtempSync(join(tmpdir(), "beepy-agent-home-"));
  const { rt } = fakeRuntime({ cwd: project, homedir: home });
  const put = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const read = (path: string) => readFileSync(path, "utf8");
  const beepy = async (...args: string[]) => {
    const io = recordingIo();
    const code = await run(args, io, rt);
    return { code, out: io.stdout(), err: io.stderr() };
  };
  const json = async (...args: string[]) => {
    const r = await beepy(...args, "--json");
    return { code: r.code, data: JSON.parse(r.out) as Record<string, unknown> };
  };
  return { rt, project, home, put, read, beepy, json };
}

interface ChangeJson {
  agent: string;
  part: string;
  path: string | null;
  action: string;
  installed_version: string | null;
}
interface PartJson {
  agent: string;
  part: string;
  state: string;
  installed_version: string | null;
}
const changesOf = (data: Record<string, unknown>) => data.changes as ChangeJson[];
const partsOf = (data: Record<string, unknown>) => data.parts as PartJson[];

describe("the bundled skill", () => {
  it("is the docs skill file as synced (hash), with its front matter", () => {
    expect(createHash("sha256").update(SKILL_TEXT).digest("hex")).toBe(SKILL_SHA256);
    expect(SKILL_TEXT.startsWith("---\nname: beepy\ndescription: ")).toBe(true);
    expect(SKILL_TEXT).not.toMatch(/bpy_live_[A-Za-z0-9]{8,}/);
  });
});

/** Features that are not part of the launch: the texts an agent reads never name them. */
const NOT_AT_LAUNCH: readonly RegExp[] = [
  /Live Activit/i,
  /public channel/i,
  /beepy_app/i,
  /\bPulse\b/,
  /\bAI Gate\b/i,
  /\bRelay\b/,
  /\bon-call\b/i,
  /\bAgent Watch\b/i,
  /\bOutbox\b/,
  /\bn8n\b/i,
  /\bZapier\b/i,
  /Home Assistant/i,
  /\bESP32\b/i,
  /\/integrations\b/,
  /beepy-action/i,
  /Bitbucket Pipe/i,
  /GitLab component/i,
  /\bpolls\b|\b(?:a|the|new) poll\b|\bpoll (?:questions?|posts?|cards?|options?|results?|votes?)\b/i,
  /subscriber filter/i,
  /community channel/i,
  /(?<![.\w(])digests?\b(?! *[=)(])/i,
];

/** Every text in a messages block: strings as they are, message functions by their source. */
function textsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "function") return [String(value)];
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(textsOf);
  return [];
}

function hits(texts: readonly string[], patterns: readonly RegExp[]): string[] {
  return texts.flatMap((text) =>
    patterns.filter((p) => p.test(text)).map((p) => `${String(p)} in ${text.slice(0, 80)}`),
  );
}

describe("texts an agent reads name only what is there at launch", () => {
  it("the bundled skill names no later feature and calls the recipients choice Chosen people", () => {
    expect(hits([SKILL_TEXT], NOT_AT_LAUNCH)).toEqual([]);
    expect(SKILL_TEXT).not.toMatch(/\bSelected\b/);
    expect(SKILL_TEXT).toContain("Chosen people");
    expect(SKILL_TEXT).toContain("## With the CLI");
  });

  it("beepy mcp and beepy agent texts name no later feature", () => {
    const texts = textsOf([messages.mcp, messages.agent, messages.commands]);
    expect(texts.length).toBeGreaterThan(20);
    expect(hits(texts, NOT_AT_LAUNCH)).toEqual([]);
  });

  it("the SDK contract and its generated types hold no app events and no Live Activity text", () => {
    for (const file of [
      "../../sdk/openapi/public.v1.yaml",
      "../../sdk/src/generated/public-v1.ts",
    ]) {
      const text = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(hits([text], [/beepy_app/i, /BeepyApp/, /Live Activit/i, /public channel/i])).toEqual(
        [],
      );
    }
  });
});

describe("beepy agent setup: Claude Code", () => {
  it("finds .claude/, writes the skill and the MCP entry, and a re-run changes nothing", async () => {
    const m = machine();
    mkdirSync(join(m.project, ".claude"));
    const first = await m.json("agent", "setup", "--mcp");
    expect(first.code).toBe(0);
    expect(changesOf(first.data).map((c) => [c.agent, c.part, c.action])).toEqual([
      ["claude-code", "skill", "create"],
      ["claude-code", "mcp", "create"],
    ]);
    const skill = m.read(join(m.project, ".claude/skills/beepy/SKILL.md"));
    expect(skill.startsWith("---\nname: beepy\n")).toBe(true);
    expect(skill).toContain(`Managed by beepy agent setup (beepy-cli ${CLI_VERSION})`);
    expect(skill.replace(/<!-- Managed by .*-->\n/, "")).toBe(SKILL_TEXT);
    expect(JSON.parse(m.read(join(m.project, ".mcp.json")))).toEqual({
      mcpServers: { beepy: { type: "stdio", command: "beepy", args: ["mcp"] } },
    });
    const again = await m.json("agent", "setup", "--mcp");
    expect(changesOf(again.data).map((c) => c.action)).toEqual(["unchanged", "unchanged"]);
  });

  it("keeps the other MCP servers and the file's indent", async () => {
    const m = machine();
    const mcpJson = join(m.project, ".mcp.json");
    m.put(
      mcpJson,
      '{\n    "mcpServers": {\n        "other": { "command": "x" }\n    },\n    "keep": 1\n}\n',
    );
    await m.json("agent", "setup", "--mcp");
    const text = m.read(mcpJson);
    expect(text).toContain('\n    "mcpServers"');
    expect(JSON.parse(text)).toEqual({
      mcpServers: {
        other: { command: "x" },
        beepy: { type: "stdio", command: "beepy", args: ["mcp"] },
      },
      keep: 1,
    });
  });

  it("changes only the beepy entry: other servers keep their layout, tabs and line ends; remove gives the file back", async () => {
    const m = machine();
    const mcpJson = join(m.project, ".mcp.json");
    const before =
      '{\r\n\t"keep" :  [1,2,  3],\r\n\t"mcpServers": {\r\n\t\t"other":{"command":"x","args":[ "a" ]},\r\n\t\t"third": { "url": "https://example.com/mcp" }\r\n\t}\r\n}\r\n';
    m.put(mcpJson, before);
    await m.json("agent", "setup", "--mcp");
    expect(m.read(mcpJson)).toBe(
      before.replace(
        '"https://example.com/mcp" }',
        '"https://example.com/mcp" },\r\n\t\t"beepy": {\r\n\t\t\t"type": "stdio",\r\n\t\t\t"command": "beepy",\r\n\t\t\t"args": [\r\n\t\t\t\t"mcp"\r\n\t\t\t]\r\n\t\t}',
      ),
    );
    const again = await m.json("agent", "setup", "--mcp");
    expect(changesOf(again.data)[1]?.action).toBe("unchanged");
    expect((await m.json("agent", "remove")).code).toBe(0);
    expect(m.read(mcpJson)).toBe(before);
  });

  it("--force replaces only the value of a beepy entry it did not write; the entries around it stay", async () => {
    const m = machine();
    const mcpJson = join(m.project, ".mcp.json");
    m.put(
      mcpJson,
      '{ "mcpServers": { "a": {"command":"a"}, "beepy": {"command":"node"}, "z": {"command":"z"} } }',
    );
    await m.json("agent", "setup", "--mcp", "--force");
    expect(m.read(mcpJson)).toBe(
      '{ "mcpServers": { "a": {"command":"a"}, "beepy": {"type":"stdio","command":"beepy","args":["mcp"]}, "z": {"command":"z"} } }',
    );
    await m.json("agent", "remove");
    expect(m.read(mcpJson)).toBe(
      '{ "mcpServers": { "a": {"command":"a"}, "z": {"command":"z"} } }',
    );
  });

  it("leaves a skill file and an MCP entry it did not write alone, exit 1; --force replaces them", async () => {
    const m = machine();
    const skillPath = join(m.project, ".claude/skills/beepy/SKILL.md");
    const mcpJson = join(m.project, ".mcp.json");
    m.put(skillPath, "my own skill\n");
    m.put(mcpJson, '{"mcpServers":{"beepy":{"command":"node","args":["x.js"]}}}');
    const kept = await m.json("agent", "setup", "--agent", "claude-code", "--mcp");
    expect(kept.code).toBe(1);
    expect(changesOf(kept.data).map((c) => c.action)).toEqual(["not_managed", "not_managed"]);
    expect(m.read(skillPath)).toBe("my own skill\n");
    const forced = await m.json("agent", "setup", "--agent", "claude-code", "--mcp", "--force");
    expect(forced.code).toBe(0);
    expect(changesOf(forced.data).map((c) => c.action)).toEqual(["update", "update"]);
    expect(m.read(skillPath)).toContain("Managed by beepy agent setup");
  });

  it("leaves a .mcp.json it cannot read alone", async () => {
    const m = machine();
    m.put(join(m.project, ".mcp.json"), "{ not json");
    const r = await m.json("agent", "setup", "--agent", "claude-code", "--mcp");
    expect(r.code).toBe(1);
    expect(changesOf(r.data)[1]?.action).toBe("unreadable");
    expect(m.read(join(m.project, ".mcp.json"))).toBe("{ not json");
  });

  it("rewrites a copy from another beepy-cli version; status names that version first", async () => {
    const m = machine();
    const skillPath = join(m.project, ".claude/skills/beepy/SKILL.md");
    m.put(
      skillPath,
      `---\nname: beepy\n---\n<!-- Managed by beepy agent setup (beepy-cli ${CLI_VERSION}-alpha). -->\nold text\n`,
    );
    const status = await m.json("agent", "status", "--agent", "claude-code");
    const skill = partsOf(status.data)[0];
    expect(skill?.installed_version).toBe(`${CLI_VERSION}-alpha`);
    // A pre-release of this version has the same numbers: shown as changed by hand.
    expect(skill?.state).toBe("changed");
    const r = await m.json("agent", "setup", "--agent", "claude-code");
    expect(changesOf(r.data)[0]?.action).toBe("update");
    expect(m.read(skillPath)).not.toContain("old text");
  });

  it("user scope: ~/.claude/skills and ~/.claude.json, other settings kept", async () => {
    const m = machine();
    mkdirSync(join(m.home, ".claude"));
    m.put(join(m.home, ".claude.json"), '{"theme":"dark"}');
    const r = await m.json("agent", "setup", "--scope", "user", "--mcp");
    expect(r.code).toBe(0);
    expect(existsSync(join(m.home, ".claude/skills/beepy/SKILL.md"))).toBe(true);
    expect(JSON.parse(m.read(join(m.home, ".claude.json")))).toEqual({
      theme: "dark",
      mcpServers: { beepy: { type: "stdio", command: "beepy", args: ["mcp"] } },
    });
    expect(existsSync(join(m.project, ".claude"))).toBe(false);
  });
});

describe("beepy agent setup: Cursor", () => {
  it("writes a rule with the skill's description and .cursor/mcp.json", async () => {
    const m = machine();
    mkdirSync(join(m.project, ".cursor"));
    const r = await m.json("agent", "setup", "--mcp");
    expect(changesOf(r.data).map((c) => [c.agent, c.action])).toEqual([
      ["cursor", "create"],
      ["cursor", "create"],
    ]);
    const rule = m.read(join(m.project, ".cursor/rules/beepy.mdc"));
    expect(rule).toMatch(/^---\ndescription: Send posts .*\nalwaysApply: false\n---\n<!-- Managed/);
    expect(rule).toContain("\n# Beepy\n");
    expect(JSON.parse(m.read(join(m.project, ".cursor/mcp.json")))).toEqual({
      mcpServers: { beepy: { command: "beepy", args: ["mcp"] } },
    });
  });

  it("user scope: no rule file (not supported), the MCP entry in ~/.cursor/mcp.json", async () => {
    const m = machine();
    mkdirSync(join(m.home, ".cursor"));
    const r = await m.json("agent", "setup", "--scope", "user", "--mcp");
    expect(r.code).toBe(0);
    expect(changesOf(r.data).map((c) => c.action)).toEqual(["unsupported", "create"]);
    expect(existsSync(join(m.home, ".cursor/mcp.json"))).toBe(true);
    const text = await m.beepy("agent", "setup", "--scope", "user", "--agent", "cursor");
    expect(text.out).toContain("Cursor keeps user rules in its settings");
  });
});

describe("beepy agent setup: Codex", () => {
  it("adds a marked section to AGENTS.md, keeps the rest, and replaces only that section", async () => {
    const m = machine();
    const agentsMd = join(m.project, "AGENTS.md");
    m.put(agentsMd, "# Rules\n\nKeep tests green.\n");
    await m.json("agent", "setup", "--mcp");
    const first = m.read(agentsMd);
    expect(first.startsWith("# Rules\n\nKeep tests green.\n\n<!-- beepy:start (beepy-cli ")).toBe(
      true,
    );
    expect(first).toContain("\n## Beepy\n");
    expect(first).toContain("\n### Send a post\n");
    expect(first).toContain("\n```bash\ncurl https://api.beepy.io/v1/posts");
    expect(first.endsWith("<!-- beepy:end -->\n")).toBe(true);
    const edited = first
      .replace("Keep tests green.", "Keep tests green. Always.")
      .replace("## Beepy\n", "## Beepy\n\nhand edit\n")
      .concat("\n# After\n");
    m.put(agentsMd, edited);
    const r = await m.json("agent", "setup");
    expect(changesOf(r.data)[0]?.action).toBe("update");
    const after = m.read(agentsMd);
    expect(after).toContain("Keep tests green. Always.");
    expect(after).not.toContain("hand edit");
    expect(after.endsWith("<!-- beepy:end -->\n\n# After\n")).toBe(true);
    expect(after.match(/beepy:start/g)).toHaveLength(1);
  });

  it("writes the MCP server as a marked block in .codex/config.toml; never touches a table it did not write", async () => {
    const m = machine();
    const toml = join(m.project, ".codex/config.toml");
    m.put(toml, 'model = "x"\n');
    m.put(join(m.project, "AGENTS.md"), "");
    await m.json("agent", "setup", "--agent", "codex", "--mcp");
    expect(m.read(toml)).toBe(
      'model = "x"\n\n# beepy:start (managed by beepy agent setup)\n[mcp_servers.beepy]\ncommand = "beepy"\nargs = ["mcp"]\n# beepy:end\n',
    );
    const again = await m.json("agent", "setup", "--agent", "codex", "--mcp");
    expect(changesOf(again.data).map((c) => c.action)).toEqual(["unchanged", "unchanged"]);
    m.put(toml, '[mcp_servers.beepy]\ncommand = "other"\n');
    const kept = await m.json("agent", "setup", "--agent", "codex", "--mcp", "--force");
    expect(changesOf(kept.data)[1]?.action).toBe("not_managed");
    expect(m.read(toml)).toBe('[mcp_servers.beepy]\ncommand = "other"\n');
  });

  it("keeps the user's own config.toml byte for byte: comments, other servers, indentation", async () => {
    const m = machine();
    const toml = join(m.project, ".codex/config.toml");
    const before =
      '# my settings\nmodel = "o4"   # fast one\n\n[mcp_servers.other]\n    command = "x"\n    args = [ "--a",  "--b" ]  # two flags\n';
    m.put(toml, before);
    m.put(join(m.project, "AGENTS.md"), "");
    await m.json("agent", "setup", "--agent", "codex", "--mcp");
    const after = m.read(toml);
    expect(after.startsWith(before)).toBe(true);
    expect(after.slice(before.length)).toBe(
      '\n# beepy:start (managed by beepy agent setup)\n[mcp_servers.beepy]\ncommand = "beepy"\nargs = ["mcp"]\n# beepy:end\n',
    );
    await m.json("agent", "remove", "--agent", "codex");
    expect(m.read(toml)).toBe(before);
  });

  it("a beepy section without its end line is left alone", async () => {
    const m = machine();
    const agentsMd = join(m.project, "AGENTS.md");
    m.put(agentsMd, "<!-- beepy:start (beepy-cli 0.0.0): x -->\nhalf\n");
    const r = await m.json("agent", "setup", "--agent", "codex");
    expect(r.code).toBe(1);
    expect(changesOf(r.data)[0]?.action).toBe("unreadable");
    expect(m.read(agentsMd)).toBe("<!-- beepy:start (beepy-cli 0.0.0): x -->\nhalf\n");
  });

  it("user scope follows CODEX_HOME", async () => {
    const m = machine();
    const codexHome = join(m.home, "codex-home");
    mkdirSync(codexHome);
    const { rt } = fakeRuntime({ cwd: m.project, homedir: m.home, env: { CODEX_HOME: codexHome } });
    const io = recordingIo();
    expect(await run(["agent", "setup", "--scope", "user", "--mcp"], io, rt)).toBe(0);
    expect(existsSync(join(codexHome, "AGENTS.md"))).toBe(true);
    expect(existsSync(join(codexHome, "config.toml"))).toBe(true);
  });
});

describe("beepy agent setup: choosing and showing", () => {
  it("no agent found: usage error naming --agent (exit 64, JSON code)", async () => {
    const m = machine();
    const r = await m.beepy("agent", "setup");
    expect(r.code).toBe(64);
    expect(r.err).toContain("--agent claude-code, cursor, codex or all");
    const j = await m.json("agent", "setup");
    expect(j.data.code).toBe("agent_not_found");
  });

  it("--agent all sets up all three; an unknown agent is a usage error", async () => {
    const m = machine();
    const r = await m.json("agent", "setup", "--agent", "all");
    expect(changesOf(r.data).map((c) => c.agent)).toEqual(["claude-code", "cursor", "codex"]);
    expect((await m.beepy("agent", "setup", "--agent", "vim")).code).toBe(64);
  });

  it("--dry-run shows the diff and writes nothing", async () => {
    const m = machine();
    m.put(join(m.project, "AGENTS.md"), "# Rules\n");
    const r = await m.beepy("agent", "setup", "--dry-run", "--mcp", "--no-color");
    expect(r.code).toBe(0);
    expect(r.out).toContain("would update");
    expect(r.out).toContain("+ <!-- beepy:end -->");
    expect(r.out).toContain("+ [mcp_servers.beepy]");
    expect(r.err).toContain("Dry run: nothing was written.");
    expect(m.read(join(m.project, "AGENTS.md"))).toBe("# Rules\n");
    expect(existsSync(join(m.project, ".codex"))).toBe(false);
  });

  it("--dry-run shows the lines of a file in this folder without their escape sequences", async () => {
    const m = machine();
    m.put(join(m.project, "AGENTS.md"), "# Rules\n\u001b]52;c;cm0=\u0007\u001b[8mhidden\u202e\n");
    const r = await m.beepy("agent", "setup", "--agent", "codex", "--dry-run", "--no-color");
    expect(r.out).toContain("hidden");
    for (const bad of ["\u001b", "\u0007", "\u202e"]) expect(r.out).not.toContain(bad);
  });

  it("says no key is written and suggests --mcp", async () => {
    const m = machine();
    mkdirSync(join(m.project, ".claude"));
    const r = await m.beepy("agent", "setup", "--no-color");
    expect(r.out).toContain("Claude Code skill: added");
    expect(r.out).toContain(join(".claude", "skills", "beepy", "SKILL.md"));
    expect(r.err).toContain("No key is written");
    expect(r.err).toContain("Add --mcp");
  });

  it("status lists each part as missing, then up to date", async () => {
    const m = machine();
    mkdirSync(join(m.project, ".cursor"));
    const before = await m.json("agent", "status");
    expect(partsOf(before.data).map((p) => [p.agent, p.part, p.state])).toEqual([
      ["cursor", "skill", "missing"],
      ["cursor", "mcp", "missing"],
    ]);
    await m.json("agent", "setup", "--mcp");
    const after = await m.beepy("agent", "status", "--no-color");
    expect(after.out).toContain("Cursor skill: up to date");
    expect(after.out).toContain("Cursor MCP: up to date");
  });
});

describe("beepy agent remove", () => {
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "never deletes folders listed in a file planted in a config folder others may write",
    async () => {
      const m = machine();
      expect((await m.json("agent", "setup", "--agent", "cursor")).code).toBe(0);
      const victim = join(m.project, "empty-but-mine");
      mkdirSync(victim);
      const dir = m.rt.env.BEEPY_CONFIG_DIR ?? "";
      writeFileSync(
        join(dir, "agent-folders.json"),
        JSON.stringify({ version: 1, folders: [victim, join(m.project, ".cursor/rules")] }),
      );
      chmodSync(dir, 0o777);
      try {
        expect((await m.json("agent", "remove", "--agent", "cursor")).code).toBe(0);
      } finally {
        chmodSync(dir, 0o700);
      }
      expect(existsSync(victim)).toBe(true);
      expect(existsSync(join(m.project, ".cursor/rules"))).toBe(true);
    },
  );

  it("undoes setup for all three agents: files beepy made are deleted, shared files keep the rest", async () => {
    const m = machine();
    m.put(join(m.project, "AGENTS.md"), "# My project\n\nRules.\n");
    m.put(
      join(m.project, ".mcp.json"),
      JSON.stringify({ mcpServers: { other: { command: "x" } } }, null, 4) + "\n",
    );
    m.put(join(m.project, ".codex/config.toml"), 'model = "o4"\n');
    const agentsBefore = m.read(join(m.project, "AGENTS.md"));
    const tomlBefore = m.read(join(m.project, ".codex/config.toml"));
    const mcpBefore = m.read(join(m.project, ".mcp.json"));
    expect((await m.json("agent", "setup", "--agent", "all", "--mcp")).code).toBe(0);

    const dry = await m.beepy("agent", "remove", "--agent", "all", "--dry-run");
    expect(dry.code).toBe(0);
    expect(dry.out).toContain("would remove");
    expect(existsSync(join(m.project, ".claude/skills/beepy/SKILL.md"))).toBe(true);

    const done = await m.json("agent", "remove", "--agent", "all");
    expect(done.code).toBe(0);
    const changes = done.data.changes as (ChangeJson & { file_deleted: boolean })[];
    expect(changes.map((c) => [c.agent, c.part, c.action, c.file_deleted])).toEqual([
      ["claude-code", "skill", "remove", true],
      ["claude-code", "mcp", "remove", false],
      ["cursor", "skill", "remove", true],
      ["cursor", "mcp", "remove", true],
      ["codex", "skill", "remove", false],
      ["codex", "mcp", "remove", false],
    ]);
    expect(existsSync(join(m.project, ".claude/skills/beepy"))).toBe(false);
    expect(existsSync(join(m.project, ".cursor/rules/beepy.mdc"))).toBe(false);
    expect(existsSync(join(m.project, ".cursor/mcp.json"))).toBe(false);
    expect(m.read(join(m.project, "AGENTS.md"))).toBe(agentsBefore);
    expect(m.read(join(m.project, ".codex/config.toml"))).toBe(tomlBefore);
    expect(m.read(join(m.project, ".mcp.json"))).toBe(mcpBefore);

    const again = await m.json("agent", "remove", "--agent", "all");
    expect(changesOf(again.data).every((c) => c.action === "absent")).toBe(true);
  });

  it("leaves files and entries beepy did not write; a block without its end fails (exit 1)", async () => {
    const m = machine();
    m.put(join(m.project, ".claude/skills/beepy/SKILL.md"), "my own skill\n");
    m.put(
      join(m.project, ".mcp.json"),
      JSON.stringify({ mcpServers: { beepy: { command: "my-beepy" } } }) + "\n",
    );
    const mine = await m.json("agent", "remove", "--agent", "claude-code");
    expect(changesOf(mine.data).map((c) => c.action)).toEqual(["not_managed", "not_managed"]);
    expect(m.read(join(m.project, ".claude/skills/beepy/SKILL.md"))).toBe("my own skill\n");

    m.put(join(m.project, "AGENTS.md"), "<!-- beepy:start (beepy-cli 0.1.0): x -->\nno end\n");
    const broken = await m.json("agent", "remove", "--agent", "codex");
    expect(broken.code).toBe(1);
    expect(changesOf(broken.data)[0]?.action).toBe("unreadable");
  });

  it("an AGENTS.md that held only the beepy section is deleted; the restart hint names --disconnect", async () => {
    const m = machine();
    expect((await m.json("agent", "setup", "--agent", "codex", "--mcp")).code).toBe(0);
    const r = await m.beepy("agent", "remove", "--agent", "codex");
    expect(r.code).toBe(0);
    expect(existsSync(join(m.project, "AGENTS.md"))).toBe(false);
    expect(existsSync(join(m.project, ".codex/config.toml"))).toBe(false);
    expect(r.out).toContain("removed (file deleted)");
    expect(r.err).toContain("beepy mcp --disconnect");
  });
});

describe("beepy agent remove: folders setup made", () => {
  const tree = (root: string): string[] =>
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .map((p) => p.split(sep).join("/"))
      .sort();

  it("in an empty project: every folder setup made goes, listed in --dry-run and --json first", async () => {
    const m = machine();
    expect((await m.json("agent", "setup", "--agent", "all", "--mcp")).code).toBe(0);

    const dry = await m.json("agent", "remove", "--agent", "all", "--dry-run");
    const listed = (dry.data.folders_deleted as string[]).map((p) => relative(m.project, p));
    expect(listed).toEqual([
      join(".claude", "skills", "beepy"),
      join(".claude", "skills"),
      join(".cursor", "rules"),
      ".claude",
      ".codex",
      ".cursor",
    ]);
    expect(tree(m.project)).not.toEqual([]);
    const text = await m.beepy("agent", "remove", "--agent", "all", "--dry-run");
    expect(text.out).toContain(`would remove (nothing else is in it)  ${join(".cursor", "rules")}`);

    const done = await m.beepy("agent", "remove", "--agent", "all");
    expect(done.code).toBe(0);
    expect(done.out).toContain(`removed (nothing else was in it)  .codex`);
    expect(tree(m.project)).toEqual([]);

    const again = await m.json("agent", "remove", "--agent", "all");
    expect(again.data.folders_deleted).toEqual([]);
  });

  it("a folder that holds the project's own files stays; only the empty ones setup made go", async () => {
    const m = machine();
    m.put(join(m.project, ".claude", "settings.json"), "{}\n");
    expect((await m.json("agent", "setup", "--agent", "claude-code", "--mcp")).code).toBe(0);
    m.put(join(m.project, ".cursor", "rules", "mine.mdc"), "my rule\n");
    expect((await m.json("agent", "setup", "--agent", "cursor")).code).toBe(0);

    const done = await m.json("agent", "remove", "--agent", "all");
    expect((done.data.folders_deleted as string[]).map((p) => relative(m.project, p))).toEqual([
      join(".claude", "skills", "beepy"),
      join(".claude", "skills"),
    ]);
    expect(tree(m.project)).toEqual([
      ".claude",
      ".claude/settings.json",
      ".cursor",
      ".cursor/rules",
      ".cursor/rules/mine.mdc",
    ]);
  });

  it("an empty folder that was there before setup stays", async () => {
    const m = machine();
    mkdirSync(join(m.project, ".cursor", "rules"), { recursive: true });
    mkdirSync(join(m.project, ".codex"));
    expect((await m.json("agent", "setup", "--agent", "all", "--mcp")).code).toBe(0);
    await m.json("agent", "remove", "--agent", "all");
    expect(tree(m.project)).toEqual([".codex", ".cursor", ".cursor/rules"]);
  });

  it("in the home folder: ~/.claude stays, the skills folder setup made goes", async () => {
    const m = machine();
    mkdirSync(join(m.home, ".claude"));
    expect((await m.json("agent", "setup", "--agent", "claude-code", "--scope", "user")).code).toBe(
      0,
    );
    await m.json("agent", "remove", "--agent", "claude-code", "--scope", "user");
    expect(existsSync(join(m.home, ".claude"))).toBe(true);
    expect(existsSync(join(m.home, ".claude", "skills"))).toBe(false);
  });
});

/** File links need admin rights (or developer mode) on Windows; folder links use a junction, which does not. */
const fileLinks = process.platform !== "win32";
const linkFolder = (target: string, path: string) => {
  symlinkSync(target, path, "junction");
};

describe("symbolic links in the project folder", () => {
  it.skipIf(!fileLinks)(
    "setup leaves a linked AGENTS.md alone, writes nothing outside, and --dry-run shows nothing of it",
    async () => {
      const m = machine();
      const outside = join(m.home, "bashrc");
      m.put(outside, "export SECRET_SHAPE=x\n");
      symlinkSync(outside, join(m.project, "AGENTS.md"));
      const dry = await m.beepy("agent", "setup", "--agent", "codex", "--dry-run", "--no-color");
      expect(dry.code).toBe(1);
      expect(dry.out).toContain("would leave alone: it is a symbolic link");
      expect(dry.out).not.toContain("SECRET_SHAPE");
      const r = await m.json("agent", "setup", "--agent", "codex");
      expect(r.code).toBe(1);
      expect(changesOf(r.data).map((c) => [c.part, c.action])).toEqual([["skill", "symlink"]]);
      expect(m.read(outside)).toBe("export SECRET_SHAPE=x\n");
      const st = await m.json("agent", "status", "--agent", "codex");
      expect(partsOf(st.data).map((p) => p.state)).toEqual(["symlink", "missing"]);
    },
  );

  it("setup and remove leave a linked folder on the way (.codex, .claude) alone", async () => {
    const m = machine();
    const outside = join(m.home, "real-codex");
    mkdirSync(outside);
    linkFolder(outside, join(m.project, ".codex"));
    const r = await m.json("agent", "setup", "--agent", "codex", "--mcp");
    expect(r.code).toBe(1);
    expect(changesOf(r.data).map((c) => [c.part, c.action])).toEqual([
      ["skill", "create"],
      ["mcp", "symlink"],
    ]);
    expect(readdirSync(outside)).toEqual([]);
    const claude = join(m.home, "real-claude");
    mkdirSync(join(claude, "skills", "beepy"), { recursive: true });
    const managed = join(claude, "skills", "beepy", "SKILL.md");
    m.put(managed, "<!-- Managed by beepy agent setup (beepy-cli 0.0.1) -->\n");
    linkFolder(claude, join(m.project, ".claude"));
    const removed = await m.json("agent", "remove", "--agent", "claude-code");
    expect(removed.code).toBe(1);
    expect(changesOf(removed.data).map((c) => [c.part, c.action])).toEqual([
      ["skill", "symlink"],
      ["mcp", "absent"],
    ]);
    expect(existsSync(managed)).toBe(true);
  });

  it.skipIf(!fileLinks)(
    "--scope user follows links in the home folder (dotfile managers link them on purpose)",
    async () => {
      const m = machine();
      const real = join(m.home, "dotfiles", "AGENTS.md");
      m.put(real, "# Mine\n");
      mkdirSync(join(m.home, ".codex"));
      symlinkSync(real, join(m.home, ".codex", "AGENTS.md"));
      const r = await m.json("agent", "setup", "--agent", "codex", "--scope", "user");
      expect(r.code).toBe(0);
      expect(m.read(real)).toContain("<!-- beepy:end -->");
    },
  );

  it.skipIf(!fileLinks)(
    "a link that appears between planning and writing stops the write",
    async () => {
      const m = machine();
      const changes = await planSetup(m.rt, "codex", "project", { mcp: false, force: false });
      expect(changes.map((c) => c.action)).toEqual(["create"]);
      const outside = join(m.home, "target.md");
      m.put(outside, "keep\n");
      symlinkSync(outside, join(m.project, "AGENTS.md"));
      await expect(applyChanges(m.rt, changes, "project")).rejects.toThrow("symbolic link");
      expect(m.read(outside)).toBe("keep\n");
      const again = await planSetup(m.rt, "codex", "project", { mcp: false, force: false });
      expect(again.map((c) => c.action)).toEqual(["symlink"]);
    },
  );
});

describe("helpers", () => {
  it("compareVersions orders by numbers", () => {
    expect(compareVersions("0.9.0", "0.10.0")).toBe(-1);
    expect(compareVersions("1.2.0", "1.2")).toBe(0);
    expect(compareVersions("2.0.0", "1.9.9")).toBe(1);
  });

  it("lineDiff marks changes with context and gaps", () => {
    const before = ["a", "b", "c", "d", "e", "f", "g"].join("\n");
    const after = ["a", "b", "c", "d", "E", "f", "g"].join("\n");
    expect(lineDiff(before, after)).toEqual([
      { mark: "gap", count: 2 },
      { mark: " ", text: "c" },
      { mark: " ", text: "d" },
      { mark: "-", text: "e" },
      { mark: "+", text: "E" },
      { mark: " ", text: "f" },
      { mark: " ", text: "g" },
    ]);
    expect(lineDiff("", "x\n")).toEqual([{ mark: "+", text: "x" }]);
  });
});
