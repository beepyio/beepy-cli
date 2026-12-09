import { describe, expect, it, vi } from "vitest";
import { ApiError, CliError, NetworkError, SignInError } from "../src/core/errors.js";
import { ExitCode } from "../src/core/exit-codes.js";
import { processRuntime } from "../src/core/runtime.js";
import { renderError } from "../src/commands/render.js";
import { messages } from "../src/i18n/index.js";
import { createOutput } from "../src/ui/output.js";
import { startSpinner, spinnerFrame } from "../src/ui/spinner.js";
import { background, colorLevel, createStyle, plain, useAscii } from "../src/ui/style.js";
import { recordingIo } from "./helpers.js";

describe("colour level", () => {
  const level = (
    env: Record<string, string>,
    o: { json?: boolean; noColor?: boolean; isTTY?: boolean } = {},
  ) =>
    colorLevel({ json: o.json ?? false, noColor: o.noColor ?? false, isTTY: o.isTTY ?? true, env });

  it("takes the first rule that matches", () => {
    expect(level({ FORCE_COLOR: "3" }, { json: true })).toBe(0);
    expect(level({ NO_COLOR: "1", FORCE_COLOR: "3" })).toBe(0);
    expect(level({ FORCE_COLOR: "3" }, { noColor: true })).toBe(0);
    expect(level({ FORCE_COLOR: "1" }, { isTTY: false })).toBe(1);
    expect(level({ FORCE_COLOR: "2" }, { isTTY: false })).toBe(2);
    expect(level({ FORCE_COLOR: "3" }, { isTTY: false })).toBe(3);
    expect(level({ FORCE_COLOR: "0" }, { isTTY: false })).toBe(0);
    expect(level({ TERM: "dumb" })).toBe(0);
    expect(level({ COLORTERM: "truecolor" })).toBe(3);
    expect(level({ WT_SESSION: "x" })).toBe(3);
    expect(level({ TERM: "xterm-256color" })).toBe(2);
    expect(level({ TERM: "xterm" })).toBe(1);
  });

  it("reads the background from COLORFGBG and picks symbols by locale", () => {
    expect(background({ COLORFGBG: "0;15" })).toBe("light");
    expect(background({ COLORFGBG: "15;0" })).toBe("dark");
    expect(background({ COLORFGBG: "7;default;8" })).toBe("dark");
    expect(background({})).toBeNull();
    expect(useAscii({ LANG: "en_US.UTF-8" }, "linux")).toBe(false);
    expect(useAscii({ LC_ALL: "C", LANG: "en_US.UTF-8" }, "darwin")).toBe(true);
    expect(useAscii({}, "linux")).toBe(true);
    expect(useAscii({}, "win32")).toBe(true);
    expect(useAscii({ WT_SESSION: "1" }, "win32")).toBe(false);
  });

  it("paints truecolor and 256 per background, and the theme's 16 colours when it is unknown", () => {
    expect(createStyle(3, "light", false).paint("accent", "x")).toBe(
      "\x1b[38;2;38;77;131mx\x1b[39m",
    );
    expect(createStyle(3, "dark", false).paint("error", "x")).toBe(
      "\x1b[38;2;255;152;140mx\x1b[39m",
    );
    expect(createStyle(2, "dark", false).paint("success", "x")).toBe("\x1b[38;5;114mx\x1b[39m");
    expect(createStyle(3, null, false).paint("muted", "x")).toBe("\x1b[2mx\x1b[22m");
    expect(createStyle(1, "light", false).paint("warning", "x")).toBe("\x1b[33mx\x1b[39m");
    expect(createStyle(1, null, false).bold("x")).toBe("\x1b[1mx\x1b[22m");
    expect(createStyle(0, null, true).paint("error", "x")).toBe("x");
    expect(plain(createStyle(2, "light", false).paint("amber", "beep"))).toBe("beep");
  });

  it("paints highlighted values in amber, ours even when the background is unknown", () => {
    const amber = "\x1b[38;2;255;152;5mWRB-QWZ\x1b[39m";
    expect(createStyle(3, null, false).paint("highlight", "WRB-QWZ")).toBe(amber);
    expect(createStyle(3, "dark", false).paint("highlight", "WRB-QWZ")).toBe(amber);
    expect(createStyle(3, "light", false).paint("highlight", "WRB-QWZ")).toBe(
      "\x1b[38;2;143;79;0mWRB-QWZ\x1b[39m",
    );
    expect(createStyle(2, null, false).paint("highlight", "x")).toBe("\x1b[38;5;208mx\x1b[39m");
    expect(createStyle(2, "dark", false).paint("highlight", "x")).toBe("\x1b[38;5;208mx\x1b[39m");
    expect(createStyle(2, "light", false).paint("highlight", "x")).toBe("\x1b[38;5;130mx\x1b[39m");
    expect(createStyle(2, null, false).paint("amber", "x")).toBe("\x1b[38;5;208mx\x1b[39m");
    expect(createStyle(1, null, false).paint("highlight", "x")).toBe("\x1b[33mx\x1b[39m");
    expect(createStyle(3, null, false).paint("accent", "x")).toBe("\x1b[36mx\x1b[39m");
    for (const level of [1, 2, 3] as const) {
      for (const bg of ["light", "dark", null] as const) {
        expect(createStyle(level, bg, false).paint("highlight", "x")).not.toContain("[36m");
      }
    }
  });
});

describe("Morse b spinner", () => {
  it("draws the frames in Unicode and ASCII", () => {
    const style = createStyle(0, null, false);
    expect(spinnerFrame(style, 0)).toBe("━•••");
    expect(spinnerFrame(createStyle(0, null, true), 4)).toBe("-...");
    const colour = createStyle(1, null, false);
    expect(spinnerFrame(colour, 4)).toContain("\x1b[1m\x1b[33m•\x1b[39m\x1b[22m");
    expect(spinnerFrame(colour, 9)).toBe(
      ["━", "•", "•", "•"].map((e) => `\x1b[2m${e}\x1b[22m`).join(""),
    );
    for (let frame = 0; frame < 12; frame += 1) {
      expect(plain(spinnerFrame(createStyle(3, "dark", false), frame))).toHaveLength(4);
    }
  });

  it("spins only on a colour terminal and clears its line", () => {
    vi.useFakeTimers();
    try {
      const io = recordingIo(true);
      const spinner = startSpinner(io, createStyle(1, null, false), "Waiting…");
      vi.advanceTimersByTime(250);
      spinner.stop();
      expect(
        io
          .stderr()
          .split("\r")
          .filter((part) => part.includes("Waiting…")),
      ).toHaveLength(3);
      expect(io.stderr().endsWith("\r\x1b[2K")).toBe(true);
      const plainIo = recordingIo(false);
      startSpinner(plainIo, createStyle(0, null, false), "Waiting…").stop();
      expect(plainIo.stderr()).toBe("Waiting…\n");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("error screens", () => {
  const output = (json = false) => {
    const io = recordingIo();
    return {
      io,
      out: createOutput(io, {
        json,
        noColor: false,
        env: { LANG: "en_US.UTF-8" },
        platform: "linux",
      }),
    };
  };

  it("names the sign-in errors", () => {
    const cases: [SignInError, string][] = [
      [new SignInError("invalid_grant", null), messages.errors.signIn.invalid_grant],
      [new SignInError("state_mismatch", null), messages.errors.signIn.state_mismatch],
      [
        new SignInError("invalid_request", "The workspace is at its key limit.", 30),
        "Too many sign-ins from this address. Try again in 30 s.",
      ],
      [new SignInError("invalid_scope", null), "The sign-in did not work (invalid_scope)."],
    ];
    for (const [error, text] of cases) {
      const { io, out } = output();
      expect(renderError(out, error, null)).toBe(ExitCode.Failure);
      expect(io.stderr()).toContain(text);
    }
    const { io, out } = output(true);
    renderError(out, new SignInError("access_denied", null), null);
    expect(JSON.parse(io.stdout())).toEqual({
      code: "access_denied",
      title: messages.errors.signIn.access_denied,
      detail: null,
    });
  });

  it("shows an API problem with its detail, an answer without a problem, a network error and an unknown error", () => {
    const withDetail = output();
    const problem = {
      type: "t",
      title: "A limit is reached.",
      status: 403,
      code: "limit_exceeded",
      detail: "Keys: 50 of 50.",
      request_id: "r",
    } as const;
    renderError(withDetail.out, new ApiError(403, problem, "r"), null);
    expect(withDetail.io.stderr()).toBe(
      "✗ A limit is reached. (403 limit_exceeded)\n  Keys: 50 of 50.\n  Request ID: r\n",
    );
    const bare = output(true);
    renderError(bare.out, new ApiError(502, null, null), null);
    expect(JSON.parse(bare.io.stdout())).toEqual({
      code: "http_502",
      title: messages.errors.apiFailed,
      status: 502,
      request_id: null,
    });
    const offline = output(true);
    renderError(offline.out, new NetworkError("https://api.beepy.io", "timeout"), null);
    expect(JSON.parse(offline.io.stdout())).toMatchObject({
      code: "api_unreachable",
      detail: "timeout",
    });
    const odd = output();
    renderError(odd.out, new Error("boom"), null);
    expect(odd.io.stderr()).toBe("✗ boom\n");
    const oddJson = output(true);
    renderError(oddJson.out, "boom", null);
    expect(JSON.parse(oddJson.io.stdout())).toEqual({ code: "internal_error", title: "boom" });
    const insecure = output();
    renderError(insecure.out, new CliError("api_url_insecure", "http://x"), null);
    expect(insecure.io.stderr()).not.toContain("http://x");
    const stored = output();
    renderError(stored.out, new CliError("key_store_failed", "EACCES"), null);
    expect(stored.io.stderr()).toBe("✗ Could not store the key on this computer.\n  EACCES\n");
  });
});

describe("process runtime", () => {
  it("runs a program without a shell and reports a missing one", async () => {
    const rt = processRuntime();
    expect(rt.nodeVersion).toBe(process.versions.node);
    const ok = await rt.exec(
      process.execPath,
      ["-e", "process.stdin.pipe(process.stdout)"],
      "piped",
    );
    expect(ok).toEqual({ code: 0, stdout: "piped", stderr: "" });
    const failed = await rt.exec(process.execPath, ["-e", "process.exit(3)"]);
    expect(failed.code).toBe(3);
    await expect(rt.exec("beepy-no-such-program", [])).rejects.toMatchObject({ code: "ENOENT" });
    expect(rt.now()).toBeGreaterThan(0);
  });
});
