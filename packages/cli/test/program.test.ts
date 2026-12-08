import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { ExitCode } from "../src/core/exit-codes.js";
import { CLI_VERSION } from "../src/core/version.js";
import { run } from "../src/program.js";
import type { Io } from "../src/ui/io.js";

function recordingIo(): Io & { stdout: () => string; stderr: () => string } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out: (text) => {
      out.push(text);
    },
    err: (text) => {
      err.push(text);
    },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

describe("beepy", () => {
  it("prints the version", async () => {
    const io = recordingIo();
    expect(await run(["--version"], io)).toBe(ExitCode.Ok);
    expect(io.stdout()).toBe(`${CLI_VERSION}\n`);
    expect(io.stderr()).toBe("");
  });

  it("prints the help", async () => {
    const io = recordingIo();
    expect(await run(["--help"], io)).toBe(ExitCode.Ok);
    expect(io.stdout()).toContain("Usage: beepy");
    expect(io.stdout()).toContain("Get a ping on your phone");
  });

  it("prints the help when called without arguments", async () => {
    const io = recordingIo();
    expect(await run([], io)).toBe(ExitCode.Ok);
    expect(io.stdout()).toContain("Usage: beepy");
  });

  it("ends with the usage exit code on an unknown option", async () => {
    const io = recordingIo();
    expect(await run(["--no-such-option"], io)).toBe(ExitCode.Usage);
    expect(io.stderr()).toContain("--no-such-option");
  });

  it("keeps its version equal to package.json", () => {
    expect(CLI_VERSION).toBe(pkg.version);
  });
});
