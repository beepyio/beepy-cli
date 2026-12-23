// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it, vi } from "vitest";
import { ApiError, CliError, NetworkError, SignInError } from "../src/core/errors.js";
import { ExitCode } from "../src/core/exit-codes.js";
import { processRuntime } from "../src/core/runtime.js";
import { renderError } from "../src/commands/render.js";
import { messages } from "../src/i18n/index.js";
import { createOutput } from "../src/ui/output.js";
import { browserPage } from "../src/ui/page.js";
import { FRAME_MS, FRAMES, pulseFrame, startSpinner } from "../src/ui/spinner.js";
import {
  colorLevel,
  createStyle,
  plain,
  sgrFor,
  supportsHyperlinks,
  useAscii,
  type Role,
} from "../src/ui/style.js";
import {
  detectBackground,
  fromColorFgBg,
  luminance,
  mayQuery,
  parseOsc11,
  polarityOf,
  QUERY_TIMEOUT_MS,
  themeFromEnv,
} from "../src/ui/theme.js";
import { jsonText } from "../src/ui/layout.js";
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

  it("picks symbols by locale", () => {
    expect(useAscii({ LANG: "en_US.UTF-8" }, "linux")).toBe(false);
    expect(useAscii({ LC_ALL: "C", LANG: "en_US.UTF-8" }, "darwin")).toBe(true);
    expect(useAscii({}, "linux")).toBe(true);
    expect(useAscii({}, "win32")).toBe(true);
    expect(useAscii({ WT_SESSION: "1" }, "win32")).toBe(false);
  });
});

describe("colour roles", () => {
  const sgr = (bg: "dark" | "light" | null, role: Role) =>
    ([1, 2, 3] as const).map((level) => sgrFor(level, bg, role));

  it("follows the role table: dark / light / unknown × 16 / 256 / truecolor", () => {
    const table: [Role, string[], string[], string[]][] = [
      ["primary", ["39", "39", "39"], ["39", "39", "39"], ["39", "39", "39"]],
      [
        "muted",
        ["2", "38;5;248", "38;2;170;174;181"],
        ["2", "38;5;240", "38;2;84;91;101"],
        ["2", "2", "2"],
      ],
      [
        "subtle",
        ["2", "38;5;244", "38;2;120;128;140"],
        ["2", "38;5;242", "38;2;110;118;130"],
        ["2", "2", "2"],
      ],
      [
        "accent",
        ["94", "38;5;111", "38;2;159;192;238"],
        ["34", "38;5;25", "38;2;38;77;131"],
        ["34", "34", "34"],
      ],
      [
        "success",
        ["92", "38;5;114", "38;2;124;213;145"],
        ["32", "38;5;28", "38;2;19;119;56"],
        ["32", "32", "32"],
      ],
      [
        "warning",
        ["93", "38;5;221", "38;2;241;201;97"],
        ["33", "38;5;94", "38;2;136;98;0"],
        ["33", "33", "33"],
      ],
      [
        "error",
        ["91", "38;5;210", "38;2;255;152;140"],
        ["31", "38;5;124", "38;2;179;35;34"],
        ["31", "31", "31"],
      ],
      [
        "amber",
        ["93", "38;5;208", "38;2;255;152;5"],
        ["33", "38;5;166", "38;2;212;114;0"],
        ["33", "38;5;166", "38;2;215;95;0"],
      ],
      [
        "highlight",
        ["1;93", "1;38;5;208", "1;38;2;255;152;5"],
        ["1;33", "1;38;5;130", "1;38;2;143;79;0"],
        ["1", "1", "1"],
      ],
    ];
    for (const [role, dark, light, unknown] of table) {
      expect(sgr("dark", role), role).toEqual(dark);
      expect(sgr("light", role), role).toEqual(light);
      expect(sgr(null, role), role).toEqual(unknown);
      expect(sgrFor(0, "dark", role)).toBe("");
    }
  });

  it("never uses the theme's cyan or bright black", () => {
    for (const bg of ["dark", "light", null] as const) {
      for (const role of ["accent", "muted", "subtle", "highlight"] as const) {
        for (const code of sgr(bg, role)) expect(code).not.toMatch(/^(1;)?(36|96|90)$/);
      }
    }
  });

  it("closes each code and keeps text plain without colour", () => {
    expect(createStyle(3, "light", false).paint("accent", "x")).toBe(
      "\x1b[38;2;38;77;131mx\x1b[39m",
    );
    expect(createStyle(3, null, false).paint("muted", "x")).toBe("\x1b[2mx\x1b[22m");
    expect(createStyle(2, "dark", false).paint("highlight", "x")).toBe(
      "\x1b[1;38;5;208mx\x1b[22;39m",
    );
    expect(createStyle(1, null, false).paint("highlight", "x")).toBe("\x1b[1mx\x1b[22m");
    expect(createStyle(1, null, false).bold("x")).toBe("\x1b[1mx\x1b[22m");
    expect(createStyle(0, "dark", true).paint("error", "x")).toBe("x");
    expect(plain(createStyle(2, "light", false).paint("amber", "beep"))).toBe("beep");
  });

  it("underlines links in accent, as OSC 8 links where the terminal shows them", () => {
    const url = "http://127.0.0.1:5000/s";
    expect(createStyle(0, null, false, true).link(url)).toBe(url);
    expect(createStyle(1, null, false).link(url)).toBe(`\x1b[4m\x1b[34m${url}\x1b[39m\x1b[24m`);
    const linked = createStyle(3, "dark", false, true).link(url);
    expect(linked.startsWith(`\x1b]8;;${url}\x1b\\`)).toBe(true);
    expect(plain(linked)).toBe(url);
    expect(supportsHyperlinks({ TERM_PROGRAM: "iTerm.app" })).toBe(true);
    expect(supportsHyperlinks({ VTE_VERSION: "7600" })).toBe(true);
    expect(supportsHyperlinks({ TERM_PROGRAM: "Apple_Terminal" })).toBe(false);
  });
});

describe("background detection", () => {
  const detect = (
    o: Partial<{
      env: Record<string, string>;
      stdinIsTTY: boolean;
      colored: boolean;
      coloredTTY: boolean;
    }>,
    answer: string | null = null,
  ) => {
    const query = vi.fn((timeoutMs: number) => Promise.resolve(timeoutMs > 0 ? answer : null));
    const result = detectBackground({
      env: { TERM: "xterm-256color", ...o.env },
      platform: "darwin",
      stdinIsTTY: o.stdinIsTTY ?? true,
      colored: o.colored ?? true,
      coloredTTY: o.coloredTTY ?? true,
      ci: o.env?.CI !== undefined,
      query,
    });
    return { result, query };
  };
  const dark = "\x1b]11;rgb:0e0e/1313/1a1a\x07\x1b[?62;22c";
  const light = "\x1b]11;rgb:ffff/ffff/ffff\x1b\\\x1b[?1;2c";

  it("asks nothing when nothing is coloured (--json, --no-color, NO_COLOR, not a terminal)", async () => {
    const { result, query } = detect({ colored: false, env: { BEEPY_THEME: "dark" } }, dark);
    expect(await result).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it("takes BEEPY_THEME first, then the terminal's answer, then COLORFGBG, else unknown", async () => {
    const named = detect({ env: { BEEPY_THEME: "Light", COLORFGBG: "15;0" } }, dark);
    expect(await named.result).toBe("light");
    expect(named.query).not.toHaveBeenCalled();
    const asked = detect({ env: { BEEPY_THEME: "auto", COLORFGBG: "0;15" } }, dark);
    expect(await asked.result).toBe("dark");
    expect(asked.query).toHaveBeenCalledWith(QUERY_TIMEOUT_MS);
    expect(await detect({}, light).result).toBe("light");
    expect(await detect({ env: { COLORFGBG: "0;15" } }, "\x1b[?62c").result).toBe("light");
    expect(await detect({ env: { COLORFGBG: "15;0" } }, null).result).toBe("dark");
    expect(await detect({}, "").result).toBeNull();
  });

  it("asks only a person's interactive terminal", async () => {
    const cases: Parameters<typeof detect>[0][] = [
      { stdinIsTTY: false },
      { coloredTTY: false },
      { env: { TERM: "dumb" } },
      { env: { STY: "1.pts" } },
      { env: { TERM: "screen-256color" } },
      { env: { CI: "true" } },
      { env: { SSH_CONNECTION: "10.0.0.2 52000 10.0.0.1 22" } },
      { env: { SSH_TTY: "/dev/pts/1" } },
    ];
    for (const c of cases) {
      const { result, query } = detect(c, dark);
      expect(await result).toBeNull();
      expect(query).not.toHaveBeenCalled();
    }
    expect(
      mayQuery({
        env: { TERM: "screen-256color", TMUX: "/tmp/t" },
        platform: "linux",
        stdinIsTTY: true,
        coloredTTY: true,
        ci: false,
      }),
    ).toBe(true);
    expect(
      mayQuery({
        env: { TERM: "xterm" },
        platform: "win32",
        stdinIsTTY: true,
        coloredTTY: true,
        ci: false,
      }),
    ).toBe(false);
  });

  it("reads the OSC 11 answer and splits dark from light at luminance 0.25", () => {
    expect(parseOsc11(dark)).toEqual([0x0e0e / 0xffff, 0x1313 / 0xffff, 0x1a1a / 0xffff]);
    expect(parseOsc11("\x1b]11;rgb:f/8/0\x07")).toEqual([1, 8 / 15, 0]);
    expect(parseOsc11("\x1b]11;rgba:ff/ff/ff/ff\x1b\\")).toEqual([1, 1, 1]);
    expect(parseOsc11("\x1b]11;rgb:zz/00/00\x07")).toBeNull();
    expect(parseOsc11("\x1b]11;rgb:ffff/ffff/ffff")).toBeNull();
    expect(polarityOf([0x1a / 255, 0x12 / 255, 0x24 / 255])).toBe("dark");
    expect(polarityOf([1, 1, 1])).toBe("light");
    expect(luminance([0.5, 0.5, 0.5])).toBeCloseTo(0.214, 3);
    expect(polarityOf([0.5, 0.5, 0.5])).toBe("dark");
    expect(polarityOf([0.6, 0.6, 0.6])).toBe("light");
  });

  it("reads COLORFGBG's last number", () => {
    expect(fromColorFgBg({ COLORFGBG: "0;15" })).toBe("light");
    expect(fromColorFgBg({ COLORFGBG: "15;0" })).toBe("dark");
    expect(fromColorFgBg({ COLORFGBG: "7;default;8" })).toBe("dark");
    expect(fromColorFgBg({ COLORFGBG: "0;7" })).toBe("light");
    expect(fromColorFgBg({ COLORFGBG: "15;default" })).toBeNull();
    expect(fromColorFgBg({ COLORFGBG: "0;16" })).toBeNull();
    expect(fromColorFgBg({})).toBeNull();
    expect(themeFromEnv({ BEEPY_THEME: " dark " })).toBe("dark");
    expect(themeFromEnv({ BEEPY_THEME: "solarized" })).toBeNull();
  });
});

describe("wait pulse", () => {
  const output = (tty: boolean, env: Record<string, string> = {}) => {
    const io = recordingIo(tty);
    const o = {
      json: false,
      noColor: false,
      env: { LANG: "en_US.UTF-8", TERM: "xterm", ...env },
      platform: "linux" as const,
    };
    return { io, out: createOutput(io, { ...o, background: "dark", ci: "CI" in env }) };
  };

  it("draws 6 frames of 5 cells: dots 1–2 accent, dot 3 amber one beat longer, then rest", () => {
    const shapes = [0, 1, 2, 3, 4, 5].map((f) => pulseFrame(createStyle(0, null, false), f));
    expect(shapes).toEqual(["• · ·", "· • ·", "· · •", "· · •", "· · ·", "· · ·"]);
    expect(pulseFrame(createStyle(0, null, true), 0)).toBe("o . .");
    expect(pulseFrame(createStyle(0, null, true), 5)).toBe(". . .");
    expect(pulseFrame(createStyle(0, null, false), 6)).toBe("• · ·");
    const roles = FRAMES.map((dots) => dots.map(([, role]) => role).join(","));
    expect(roles).toEqual([
      "accent,subtle,subtle",
      "subtle,accent,subtle",
      "subtle,subtle,amber",
      "subtle,subtle,amber",
      "subtle,subtle,amber",
      "subtle,subtle,subtle",
    ]);
    const dark = createStyle(3, "dark", false);
    expect(pulseFrame(dark, 2)).toContain("\x1b[38;2;255;152;5m•\x1b[39m");
    expect(pulseFrame(createStyle(1, "dark", false), 0)).toBe(
      "\x1b[94m•\x1b[39m \x1b[2m·\x1b[22m \x1b[2m·\x1b[22m",
    );
    for (let frame = 0; frame < 6; frame += 1) {
      expect(plain(pulseFrame(dark, frame))).toHaveLength(5);
    }
  });

  it("moves at 180 ms a frame on a terminal, also without colour, and clears its line", () => {
    vi.useFakeTimers();
    try {
      const { io, out } = output(true, { NO_COLOR: "1" });
      const spinner = startSpinner(out, out.err, "Waiting");
      vi.advanceTimersByTime(FRAME_MS * 2 + 10);
      spinner.stop();
      const frames = io
        .stderr()
        .split("\r")
        .filter((part) => part.includes("Waiting"));
      expect(frames.map((f) => f.slice(0, 5))).toEqual(["• · ·", "· • ·", "· · •"]);
      expect(io.stderr()).not.toContain("\x1b[3");
      expect(io.stderr().endsWith("\r\x1b[2K")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prints one still line where nobody watches (pipes, CI, dumb terminals)", () => {
    for (const [tty, env] of [
      [false, {}],
      [true, { CI: "1" }],
      [true, { TERM: "dumb" }],
    ] as const) {
      const { io, out } = output(tty, env);
      startSpinner(out, out.err, "moving", "Waiting for an answer (up to 10m)").stop();
      expect(io.stderr()).toBe("... Waiting for an answer (up to 10m)\n");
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
        background: null,
        ci: false,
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

  it("reports the exit code of a program that ends before reading its input", async () => {
    const rt = processRuntime();
    const input = "x".repeat(1 << 20);
    for (let i = 0; i < 3; i++) {
      const r = await rt.exec(process.execPath, ["-e", "process.exit(3)"], input);
      expect(r.code).toBe(3);
    }
  });
});

describe("browser return page", () => {
  const done = browserPage("done", "Signed in to Beepy", "Go back to the terminal.", 2026);
  const failed = browserPage("failed", "Sign-in not finished", "See the terminal.", 2026);

  it("shows the wordmark, a status mark, the title, one line and the footer", () => {
    expect(done).toContain('aria-label="beepy."');
    expect(done).toContain('<body class="done">');
    expect(done).toContain("<title>Signed in to Beepy</title>");
    expect(done).toContain("<h1>Signed in to Beepy</h1><p>Go back to the terminal.</p>");
    expect(done).toContain('<path d="M20 6 9 17l-5-5"/>');
    expect(done).toContain("<span>&#169; 2026 Beepy</span></footer>");
  });

  it("links the public Terms, Privacy and Help pages in the footer", () => {
    for (const html of [done, failed]) {
      expect(html).toContain(
        '<footer><nav><a href="https://beepy.io/terms" rel="noreferrer">Terms</a>' +
          '<a href="https://beepy.io/privacy" rel="noreferrer">Privacy</a>' +
          '<a href="https://beepy.io/support" rel="noreferrer">Help</a></nav>',
      );
    }
  });

  it("marks a failed step differently", () => {
    expect(failed).toContain('<body class="failed">');
    expect(failed).toContain("<h1>Sign-in not finished</h1><p>See the terminal.</p>");
    expect(failed).not.toContain('<path d="M20 6 9 17l-5-5"/>');
    expect(failed).toContain('<circle cx="12" cy="12" r="9.5"/>');
  });

  it("follows the browser colour scheme", () => {
    expect(done).toContain("color-scheme:light dark");
    expect(done).toContain("@media (prefers-color-scheme:dark)");
  });

  it("escapes the texts it is given", () => {
    const html = browserPage("failed", `<script>x</script>`, `a & "b" 'c' <i>`, 2026);
    expect(html).not.toContain("<script>x");
    expect(html).toContain("<h1>&#60;script&#62;x&#60;/script&#62;</h1>");
    expect(html).toContain("<p>a &#38; &#34;b&#34; &#39;c&#39; &#60;i&#62;</p>");
  });

  it("stays self-contained and small", () => {
    for (const html of [done, failed]) {
      expect(html).not.toMatch(/<script|<link|<img|<iframe|<form|@import|url\(|src=|action=/i);
      expect(html.match(/https?:\/\/[^"]*/g) ?? []).toEqual([
        "http://www.w3.org/2000/svg",
        "http://www.w3.org/2000/svg",
        "https://beepy.io/terms",
        "https://beepy.io/privacy",
        "https://beepy.io/support",
      ]);
      expect(Buffer.byteLength(html)).toBeLessThan(12_000);
    }
  });
});

describe("JSON output", () => {
  it("writes bidi marks, DEL and C1 controls as \\u escapes; the value parses back unchanged", () => {
    const value = { title: "Deploys\u202e\u2066x\u007f\u009b", n: 1 };
    const io = recordingIo();
    createOutput(io, {
      json: true,
      noColor: true,
      env: {},
      platform: "linux",
      background: null,
      ci: false,
    }).data(value);
    const text = io.stdout();
    expect(text).toBe('{"title":"Deploys\\u202e\\u2066x\\u007f\\u009b","n":1}\n');
    expect(JSON.parse(text)).toEqual(value);
    expect(jsonText({ a: "\u061c" }, 2)).toBe('{\n  "a": "\\u061c"\n}');
  });
});
