// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { ExitCode } from "../src/core/exit-codes.js";
import { CLI_VERSION } from "../src/core/version.js";
import { run } from "../src/program.js";
import { fakeRuntime, recordingIo } from "./helpers.js";

describe("beepy", () => {
  it("prints the version", async () => {
    const io = recordingIo();
    expect(await run(["--version"], io, fakeRuntime().rt)).toBe(ExitCode.Ok);
    expect(io.stdout()).toBe(`${CLI_VERSION}\n`);
    expect(io.stderr()).toBe("");
  });

  it("prints the help with every command of this release so far", async () => {
    const io = recordingIo();
    expect(await run(["--help"], io, fakeRuntime().rt)).toBe(ExitCode.Ok);
    expect(io.stdout()).toContain("Usage: beepy");
    expect(io.stdout().replace(/\s+/g, " ")).toContain(
      "Send posts and asks from the command line to yourself and your team in the Beepy mobile app.",
    );
    for (const name of ["login", "logout", "whoami", "status", "--json", "--no-color"]) {
      expect(io.stdout()).toContain(name);
    }
  });

  it("prints the help when called without arguments", async () => {
    const io = recordingIo();
    expect(await run([], io, fakeRuntime().rt)).toBe(ExitCode.Ok);
    expect(io.stdout()).toContain("Usage: beepy");
  });

  it("ends with the usage exit code (64) on an unknown option, also after a command", async () => {
    const io = recordingIo();
    expect(await run(["--no-such-option"], io, fakeRuntime().rt)).toBe(ExitCode.Usage);
    expect(io.stderr()).toContain("--no-such-option");
    expect(await run(["whoami", "--bogus"], recordingIo(), fakeRuntime().rt)).toBe(64);
  });

  it("prints a usage error as its own line and one hint, not the whole help, without --json", async () => {
    const io = recordingIo();
    expect(await run(["send", "--bogus"], io, fakeRuntime().rt)).toBe(ExitCode.Usage);
    expect(io.stdout()).toBe("");
    expect(io.stderr()).toBe("✗ Unknown option: --bogus.\n  See beepy send --help.\n");
  });

  it("suggests a near command only when it is at most 2 edits away", async () => {
    const near = recordingIo();
    expect(await run(["sned"], near, fakeRuntime().rt)).toBe(ExitCode.Usage);
    expect(near.stderr()).toBe(
      "✗ Unknown command: sned.\n  Did you mean send?\n  See beepy --help.\n",
    );
    const far = recordingIo();
    expect(await run(["bogus"], far, fakeRuntime().rt)).toBe(ExitCode.Usage);
    expect(far.stderr()).toBe("✗ Unknown command: bogus.\n  See beepy --help.\n");
  });

  it("takes -V as well as -v and --version", async () => {
    const io = recordingIo();
    expect(await run(["-V"], io, fakeRuntime().rt)).toBe(ExitCode.Ok);
    expect(io.stdout()).toBe(`${CLI_VERSION}\n`);
  });

  it("ends every help with the docs and issues links, and keeps --version out of a command's options", async () => {
    const io = recordingIo();
    expect(await run(["send", "--help"], io, fakeRuntime().rt)).toBe(ExitCode.Ok);
    expect(io.stdout()).toContain("Docs:      https://docs.beepy.io/cli");
    expect(io.stdout()).toContain("Problems:  https://github.com/beepyio/beepy-cli/issues");
    expect(io.stdout()).toContain("--no-color");
    expect(io.stdout()).not.toContain("--version");
    const top = recordingIo();
    expect(await run(["--help"], top, fakeRuntime().rt)).toBe(ExitCode.Ok);
    expect(top.stdout()).toContain("ask [options] <question> [text]");
    expect(top.stdout()).toContain("resolve [options] <post-id>");
    expect(top.stdout()).toContain("BEEPY_NO_UPDATE_CHECK");
  });

  describe("prints a usage error as one JSON object with --json, and no help", () => {
    const cases: [string, string[], Record<string, unknown>][] = [
      [
        "an unknown option",
        ["--json", "send", "--bogus"],
        { code: "unknown_option", title: "Unknown option: --bogus. See beepy send --help." },
      ],
      [
        "an unknown option before --json",
        ["whoami", "--bogus", "--json"],
        { code: "unknown_option", title: "Unknown option: --bogus. See beepy whoami --help." },
      ],
      [
        "a missing option value",
        ["send", "Deploy", "--json", "--channel"],
        { code: "option_value_missing", title: "--channel needs a value. See beepy send --help." },
      ],
      [
        "a missing argument",
        ["--json", "resolve"],
        {
          code: "argument_missing",
          title: "Missing argument: <post-id>. See beepy resolve --help.",
        },
      ],
      [
        "an unknown command",
        ["--json", "sned"],
        { code: "unknown_command", title: "Unknown command: sned. See beepy --help." },
      ],
      [
        "too many arguments",
        ["--json", "whoami", "extra"],
        {
          code: "too_many_arguments",
          title: "Too many arguments for beepy whoami. See beepy whoami --help.",
        },
      ],
      [
        "too many arguments for a command under another",
        ["--json", "profiles", "use", "a", "b"],
        {
          code: "too_many_arguments",
          title: "Too many arguments for beepy profiles use. See beepy profiles use --help.",
        },
      ],
      [
        "an ask without its question",
        ["--json", "ask"],
        { code: "ask_title_missing", title: "The ask needs a question." },
      ],
      [
        "an ask whose question has no answers",
        ["--json", "ask", "Deploy?"],
        {
          code: "ask_question_missing",
          title: "The question needs answers: --confirm, 2 to 4 --option, or --allow-text.",
        },
      ],
      [
        "a value an option does not take",
        ["--json", "send", "x", "--tone", "loud"],
        {
          code: "option_value_invalid",
          title:
            '--tone takes neutral, info, success, warning, error, not "loud". See beepy send --help.',
        },
      ],
      [
        "help for an unknown command",
        ["--json", "help", "sned"],
        { code: "unknown_command", title: "Unknown command: sned. See beepy --help." },
      ],
    ];
    it.each(cases)("%s", async (_name, args, expected) => {
      const io = recordingIo();
      expect(await run(args, io, fakeRuntime().rt)).toBe(ExitCode.Usage);
      expect(JSON.parse(io.stdout())).toEqual(expected);
      expect(io.stdout().trim().split("\n")).toHaveLength(1);
      expect(io.stderr()).toBe("");
    });

    it("an invalid option value, with the reason", async () => {
      const io = recordingIo();
      expect(await run(["--json", "send", "x", "--priority", "loud"], io, fakeRuntime().rt)).toBe(
        ExitCode.Usage,
      );
      const body = JSON.parse(io.stdout()) as { code: string; title: string };
      expect(body.code).toBe("option_value_invalid");
      expect(body.title).toBe(
        '--priority takes low, normal, urgent, not "loud". See beepy send --help.',
      );
      expect(io.stderr()).toBe("");
    });

    it("not when --json comes after --, where it belongs to the wrapped command", async () => {
      const io = recordingIo();
      expect(await run(["run", "--bogus", "--", "make", "--json"], io, fakeRuntime().rt)).toBe(
        ExitCode.Usage,
      );
      expect(io.stdout()).toBe("");
      expect(io.stderr()).toContain("--bogus");
    });
  });

  it("keeps its version equal to package.json", () => {
    expect(CLI_VERSION).toBe(pkg.version);
  });

  it("keeps the published exit codes", () => {
    expect(ExitCode).toEqual({
      Ok: 0,
      Failure: 1,
      AskExpired: 2,
      AskCancelled: 3,
      AskOpen: 4,
      AskDenied: 5,
      Usage: 64,
      Paused: 75,
      Interrupted: 130,
    });
  });
});

describe("beepy completion", () => {
  const script = async (shell: string) => {
    const io = recordingIo();
    const code = await run(["completion", shell], io, fakeRuntime().rt);
    return { code, out: io.stdout(), err: io.stderr() };
  };

  it("bash: every command, sub-command, option and option value comes from the command tree", async () => {
    const r = await script("bash");
    expect(r.code).toBe(ExitCode.Ok);
    expect(r.out).toContain("complete -o default -F _beepy beepy");
    expect(r.out).toContain('"beepy agent") case "$w" in setup|status|remove|hook)');
    expect(r.out).toMatch(
      /--agent\) COMPREPLY=\(\$\(compgen -W "auto claude-code cursor codex all"/,
    );
    expect(r.out).toMatch(/"beepy ask"\)[\s\S]*--confirm[\s\S]*--quiet/);
    expect(r.err).toBe("");
  });

  it("zsh loads the bash script through bashcompinit; fish gets complete lines", async () => {
    const zsh = await script("zsh");
    expect(zsh.out.startsWith("#compdef beepy\n")).toBe(true);
    expect(zsh.out).toContain("bashcompinit");
    const fish = await script("fish");
    expect(fish.out).toContain(
      "complete -c beepy -n '__fish_seen_subcommand_from agent; and not __fish_seen_subcommand_from setup status remove hook' -a 'remove'",
    );
    expect(fish.out).toContain("-l tone -r -a 'neutral info success warning error'");
  });

  it("an unknown shell is a usage error", async () => {
    expect((await script("tcsh")).code).toBe(ExitCode.Usage);
  });
});
