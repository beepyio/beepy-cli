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

  it("keeps the help after a usage error when --json is not given", async () => {
    const io = recordingIo();
    expect(await run(["send", "--bogus"], io, fakeRuntime().rt)).toBe(ExitCode.Usage);
    expect(io.stdout()).toBe("");
    expect(io.stderr()).toContain("error: unknown option '--bogus'");
    expect(io.stderr()).toContain("Usage: beepy send");
  });

  describe("prints a usage error as one JSON object with --json, and no help", () => {
    const cases: [string, string[], Record<string, unknown>][] = [
      [
        "an unknown option",
        ["--json", "send", "--bogus"],
        { code: "unknown_option", title: "Unknown option: --bogus. See beepy <command> --help." },
      ],
      [
        "an unknown option before --json",
        ["whoami", "--bogus", "--json"],
        { code: "unknown_option", title: "Unknown option: --bogus. See beepy <command> --help." },
      ],
      [
        "a missing option value",
        ["send", "Deploy", "--json", "--channel"],
        { code: "option_value_missing", title: "--channel needs a value." },
      ],
      [
        "a missing argument",
        ["--json", "resolve"],
        { code: "argument_missing", title: "Missing argument: <post id>." },
      ],
      [
        "an unknown command",
        ["--json", "sned"],
        { code: "unknown_command", title: "Unknown command: sned. See beepy --help." },
      ],
      [
        "too many arguments",
        ["--json", "whoami", "extra"],
        { code: "too_many_arguments", title: "Too many arguments for beepy whoami." },
      ],
      [
        "too many arguments for a command under another",
        ["--json", "profiles", "use", "a", "b"],
        { code: "too_many_arguments", title: "Too many arguments for beepy profiles use." },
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
          title: '--tone takes neutral, info, success, warning, error, not "loud".',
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
      expect(body.title).toBe('--priority takes low, normal, urgent, not "loud".');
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
