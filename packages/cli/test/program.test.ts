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
    expect(io.stdout()).toContain("Get a ping on your phone");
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
