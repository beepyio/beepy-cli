// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CliError } from "../src/core/errors.js";
import {
  checkRunKey,
  checkRunTitle,
  createTail,
  defaultTitle,
  newRunKey,
  tailLines,
} from "../src/core/run-input.js";
import {
  batchArgument,
  findWindowsProgram,
  opener,
  LINE_BREAK_REFUSED,
  processRuntime,
  windowsSpawn,
  type WindowsLookup,
  type WindowsProgram,
} from "../src/core/runtime.js";

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof CliError ? error.code : "other";
  }
  return "none";
};
const bytes = (text: string) => new TextEncoder().encode(text);

describe("default run title", () => {
  it("keeps the program and up to two plain subcommand words", () => {
    expect(defaultTitle(["npm", "run", "deploy"])).toBe("npm run deploy");
    expect(defaultTitle(["terraform", "apply", "-auto-approve"])).toBe("terraform apply");
    expect(defaultTitle(["git", "push", "origin", "main"])).toBe("git push origin");
    expect(defaultTitle(["node", "scripts/deploy.js"])).toBe("node scripts/deploy.js");
    expect(defaultTitle(["./deploy.sh"])).toBe("./deploy.sh");
  });

  it("stops at options, values, digits and capitals, so tokens never reach the title", () => {
    expect(defaultTitle(["curl", "-H", "Authorization: Bearer x"])).toBe("curl");
    expect(defaultTitle(["./notify.sh", "ghp_AbC123"])).toBe("./notify.sh");
    expect(defaultTitle(["psql", "postgres://u:p@db/x"])).toBe("psql");
    expect(defaultTitle(["login", "hunter2"])).toBe("login");
    expect(defaultTitle(["npm", "run", "build:prod"])).toBe("npm run");
    expect(defaultTitle(["sh", "-c", "deploy --token x"])).toBe("sh");
  });

  it("is one clean line of at most 200 characters", () => {
    expect(defaultTitle(["a\nb\x1b[31m"])).toBe("a b[31m");
    expect(defaultTitle(["\n"])).toBe("command");
    expect(Array.from(defaultTitle([`/${"x".repeat(300)}`]))).toHaveLength(200);
  });
});

describe("run flags", () => {
  it("--title: 1 to 200 characters on one line", () => {
    expect(checkRunTitle("  Deploy\tweb  ")).toBe("Deploy web");
    expect(code(() => checkRunTitle(" "))).toBe("run_title_invalid");
    expect(code(() => checkRunTitle("é".repeat(201)))).toBe("run_title_invalid");
    expect(checkRunTitle("é".repeat(200))).toHaveLength(200);
  });

  it("--run-key: the API's characters, never a UUID; new keys are random and never UUID-shaped", () => {
    expect(checkRunKey("github:acme/api:9912")).toBe("github:acme/api:9912");
    expect(code(() => checkRunKey(""))).toBe("run_key_invalid");
    expect(code(() => checkRunKey("a b"))).toBe("run_key_invalid");
    expect(code(() => checkRunKey("x".repeat(129)))).toBe("run_key_invalid");
    expect(code(() => checkRunKey("0193f0b0-aaaa-7bbb-8ccc-000000000010"))).toBe("run_key_invalid");
    const key = newRunKey();
    expect(key).toMatch(/^cli-[0-9a-f]{24}$/);
    expect(checkRunKey(key)).toBe(key);
    expect(newRunKey()).not.toBe(key);
  });

  it("--tail: 1 to 1000 lines", () => {
    expect(tailLines("1")).toBe(1);
    expect(tailLines("1000")).toBe(1000);
    for (const bad of ["0", "1001", "-1", "1.5", "ten", "", "00000"]) {
      expect(
        code(() => tailLines(bad)),
        bad,
      ).toBe("tail_invalid");
    }
  });
});

describe("output tail", () => {
  it("keeps the last lines across chunks, joins split UTF-8, keeps the last line without a newline", () => {
    const tail = createTail(2, () => null);
    const euro = bytes("€");
    tail.push(bytes("one\ntwo\nthr"));
    tail.push(euro.slice(0, 1));
    tail.push(euro.slice(1));
    tail.push(bytes("ee\nfour"));
    expect(tail.text()).toBe("thr€ee\nfour");
  });

  it("shows what a progress line ended with and drops escape codes and control characters, keeping tabs", () => {
    const tail = createTail(5, () => null);
    tail.push(bytes("10%\r50%\r100%\n\x1b]0;title\x07ok\tdone\x07\r\n\x1b[1;31mred\x1b[0m\x1bc\n"));
    expect(tail.text()).toBe("100%\nok\tdone\nred");
  });

  it("masks the key in use, read when the text is made", () => {
    let key: string | null = null;
    const tail = createTail(5, () => key);
    tail.push(bytes("BEEPY_API_KEY=bpy_live_exampleexamplex7Qd\n"));
    key = "bpy_live_exampleexamplex7Qd";
    expect(tail.text()).toBe("BEEPY_API_KEY=bpy_live_…x7Qd");
    expect(createTail(1, () => "").text()).toBe("");
  });

  it("masks well-known secret shapes in the tail", () => {
    const tail = createTail(5, () => null);
    const awsId = `AKIA${"Q7".repeat(8)}`;
    tail.push(bytes(`export DB_PASSWORD=${"s3cr".repeat(3)}\naws id ${awsId}\nbuild ok\n`));
    expect(tail.text()).toBe("export DB_PASSWORD=…\naws id AKIA…\nbuild ok");
  });

  it("never grows past 256 KB, even for output without line breaks", () => {
    const tail = createTail(3, () => null);
    tail.push(bytes("x".repeat(300_000)));
    expect(tail.text()).toHaveLength(262_144);
    const lines = createTail(1000, () => null);
    for (let i = 0; i < 1000; i += 1) lines.push(bytes(`${String(i)} ${"y".repeat(400)}\n`));
    const text = lines.text();
    expect(text.length).toBeLessThanOrEqual(262_144);
    expect(text.endsWith(`999 ${"y".repeat(400)}`)).toBe(true);
    expect(/^\d+ y/.test(text)).toBe(true);
  });
});

/**
 * What cmd.exe does to the text after `/s /c`, by its documented rules: the outer quotes come off, `%VAR%` is expanded
 * (`%cd:~,%` is an empty slice; an undefined name keeps its `%` and the scan goes on at the next one), then `"` flips the
 * in-quotes state and, outside quotes, `^` takes the next character as it is. `unquoted` collects the characters that
 * would end the command or start another (`&`, `|`, `<`, `>`, `(`, `)`) seen outside quotes. With `env` null, no
 * `%VAR%` is expanded: a batch file's line after `%*` is put in, which cmd.exe does not scan for `%` again.
 */
function cmdParse(text: string, env: Readonly<Record<string, string>> | null) {
  let expanded = env === null ? text : "";
  for (let i = 0; env !== null && i < text.length;) {
    const end = text[i] === "%" ? text.indexOf("%", i + 1) : -1;
    if (end === -1) {
      expanded += text[i] ?? "";
      i += 1;
      continue;
    }
    const name = text.slice(i + 1, end);
    const slice = /^(\w+):~,$/.exec(name);
    if (slice !== null && env[slice[1] ?? ""] !== undefined) {
      i = end + 1;
    } else if (env[name] !== undefined) {
      expanded += env[name];
      i = end + 1;
    } else {
      expanded += "%";
      i += 1;
    }
  }
  let out = "";
  let inQuotes = false;
  const unquoted: string[] = [];
  for (let i = 0; i < expanded.length; i += 1) {
    const c = expanded[i] ?? "";
    if (c === '"') inQuotes = !inQuotes;
    else if (!inQuotes && c === "^") {
      i += 1;
      out += expanded[i] ?? "";
      continue;
    } else if (!inQuotes && /[&|<>()]/.test(c)) unquoted.push(c);
    out += c;
  }
  return { out, unquoted };
}

/** How a program built on the C runtime splits its command line into arguments (rules since 2008). */
function crtArgs(line: string): string[] {
  const args: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (line[i] === " " || line[i] === "\t") i += 1;
    if (i >= line.length) break;
    let arg = "";
    let inQuotes = false;
    while (i < line.length && (inQuotes || (line[i] !== " " && line[i] !== "\t"))) {
      let slashes = 0;
      while (line[i] === "\\") {
        slashes += 1;
        i += 1;
      }
      if (line[i] === '"') {
        arg += "\\".repeat(Math.floor(slashes / 2));
        if (slashes % 2 === 1) {
          arg += '"';
          i += 1;
        } else if (inQuotes && line[i + 1] === '"') {
          arg += '"';
          i += 2;
        } else {
          inQuotes = !inQuotes;
          i += 1;
        }
      } else {
        arg += "\\".repeat(slashes);
        if (i < line.length) arg += line[i] ?? "";
        i += 1;
      }
    }
    args.push(arg);
  }
  return args;
}

/** Arguments that broke the old cmd.exe quoting, and the other characters cmd.exe reads. */
const HOSTILE = [
  'a"&calc&"b',
  "%PATH%",
  "100%",
  "50% and %PATH% and %cd%",
  "a^b",
  "!PATH!",
  "(x)",
  "a|b",
  "<in >out",
  "",
  "a b",
  'say "hi"',
  "C:\\dir with space\\",
  'a\\"b',
  '\\\\"&calc',
  "tab\there",
  "été",
  "--flag=value",
];
const CMD_ENV = { PATH: "EXPANDED", cd: "C:\\work" };

describe("windows: beepy run never lets cmd.exe read the arguments as commands", () => {
  const exe: WindowsProgram = { kind: "file", path: "C:\\nodejs\\node.exe" };
  const shim: WindowsProgram = { kind: "file", path: "C:\\work\\node_modules\\.bin\\notify.cmd" };

  it("starts a program (.exe, .com) directly with the arguments as they are, without cmd.exe", () => {
    expect(windowsSpawn(["node", "notify.js", 'a"&calc&"b'], exe, "C:\\Windows\\System32")).toEqual(
      { file: "C:\\nodejs\\node.exe", args: ["notify.js", 'a"&calc&"b'], verbatim: false },
    );
    const com = windowsSpawn(["more", ...HOSTILE], { kind: "file", path: "C:\\W\\more.COM" }, "S");
    expect(com).toEqual({ file: "C:\\W\\more.COM", args: HOSTILE, verbatim: false });
  });

  it("runs a .cmd / .bat file through cmd.exe so the file gets exactly the arguments, even when it passes %* on", () => {
    const plan = windowsSpawn(["notify", ...HOSTILE], shim, "C:\\Windows\\System32");
    expect(plan.file).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(plan.verbatim).toBe(true);
    expect(plan.args.slice(0, 5)).toEqual(["/e:ON", "/v:OFF", "/d", "/s", "/c"]);
    const text = plan.args[5] ?? "";
    expect(text.startsWith('"') && text.endsWith('"')).toBe(true);
    const first = cmdParse(text.slice(1, -1), CMD_ENV);
    expect(first.unquoted).toEqual([]);
    expect(first.out).not.toContain("EXPANDED");
    // The shim's own line: `"node" "notify.js" %*`. cmd.exe reads the arguments a second time there.
    const rest = first.out.slice(first.out.indexOf('" ') + 2);
    const second = cmdParse(`"C:\\nodejs\\node.exe" "notify.js" ${rest}`, null);
    expect(second.unquoted).toEqual([]);
    expect(crtArgs(second.out)).toEqual(["C:\\nodejs\\node.exe", "notify.js", ...HOSTILE]);
    expect(crtArgs(first.out)).toEqual([shim.path, ...HOSTILE]);
  });

  it("names a built-in command bare, makes a % in a file name safe, and leaves plain arguments as they are", () => {
    const echo = windowsSpawn(["ECHO", "a&b"], { kind: "builtin", name: "echo" }, "S");
    expect(echo.args[5]).toBe('"echo "a&b""');
    const odd = windowsSpawn(["x"], { kind: "file", path: "C:\\100%\\x.bat" }, "S");
    expect(cmdParse((odd.args[5] ?? "").slice(1, -1), CMD_ENV).out).toBe('"C:\\100%\\x.bat"');
    expect(batchArgument("Deploy:prod/v1.2_@main")).toBe("Deploy:prod/v1.2_@main");
    // `=`, `,` and `;` split a batch file's `%1` `%2` …: quoted.
    expect(batchArgument("--title=a,b;c")).toBe('"--title=a,b;c"');
    expect(batchArgument("C:\\dir\\")).toBe('"C:\\dir\\\\"');
  });

  it("refuses an argument with a line break where cmd.exe would read it", () => {
    for (const arg of ["a\nb", "a\r\n&calc"]) {
      expect(() => windowsSpawn(["notify", arg], shim, "S")).toThrow(
        expect.objectContaining({ code: LINE_BREAK_REFUSED }),
      );
    }
    expect(windowsSpawn(["node", "a\nb"], exe, "S").args).toEqual(["a\nb"]);
  });

  it("finds a program on Windows as cmd.exe does, but never a bare name in the current folder", () => {
    const files = new Set([
      "c:\\work\\deploy.cmd",
      "c:\\tools\\terraform.exe",
      "c:\\work\\bin\\job.ps1",
      "c:\\npm\\npm",
      "c:\\npm\\npm.cmd",
    ]);
    const lookup: WindowsLookup = {
      cwd: "C:\\work",
      path: 'C:\\Windows;"C:\\tools";;C:\\npm',
      pathext: ".COM;.EXE;.BAT;.CMD",
      isFile: (path: string) => files.has(path.toLowerCase()),
    };
    const find = (file: string, over: Partial<WindowsLookup> = {}) =>
      findWindowsProgram(file, { ...lookup, ...over });
    expect(find("terraform")).toEqual({ kind: "file", path: "C:\\tools\\terraform.EXE" });
    expect(find("TERRAFORM.EXE")).toEqual({ kind: "file", path: "C:\\tools\\TERRAFORM.EXE" });
    // CWE-427: a bare name never finds the current folder's file (cmd.exe would); a path to it does.
    expect(find("deploy")).toBeNull();
    expect(find(".\\deploy")).toEqual({ kind: "file", path: "C:\\work\\deploy.CMD" });
    expect(find("./deploy")).toEqual({ kind: "file", path: "C:\\work\\deploy.CMD" });
    files.add("c:\\work\\npm.cmd");
    expect(find("npm")).toEqual({ kind: "file", path: "C:\\npm\\npm.CMD" });
    expect(find("deploy", { path: ".;bin;C:\\tools" })).toBeNull();
    files.delete("c:\\work\\npm.cmd");
    expect(find("npm")).toEqual({ kind: "file", path: "C:\\npm\\npm.CMD" });
    expect(find("bin\\job.ps1")).toEqual({ kind: "file", path: "C:\\work\\bin\\job.ps1" });
    expect(find("C:\\tools\\terraform")).toEqual({
      kind: "file",
      path: "C:\\tools\\terraform.EXE",
    });
    expect(find("echo")).toEqual({ kind: "builtin", name: "echo" });
    expect(find("DIR")).toEqual({ kind: "builtin", name: "dir" });
    expect(find("beepy-test-no-such-program")).toBeNull();
    expect(find("bin\\deploy")).toBeNull();
    expect(find("terraform", { path: undefined })).toBeNull();
    expect(find("job", { cwd: "C:\\work\\bin", pathext: undefined })).toBeNull();
  });

  it("opens the browser on Windows through cmd.exe by its full path, never a bare cmd", () => {
    const [file, args] = opener("win32", "http://127.0.0.1:5/s/x", { SystemRoot: "D:\\Win" });
    expect(file).toBe("D:\\Win\\System32\\cmd.exe");
    expect(args).toEqual(["/c", "start", '""', "http://127.0.0.1:5/s/x"]);
    expect(opener("darwin", "u")).toEqual(["open", ["u"]]);
    expect(opener("linux", "u")).toEqual(["xdg-open", ["u"]]);
  });
});

describe("process runtime: the wrapped command", () => {
  const rt = processRuntime();

  it("passes the exit code on", async () => {
    await expect(rt.spawn([process.execPath, "-e", "process.exit(3)"]).exited).resolves.toEqual({
      code: 3,
      signal: null,
    });
  });

  it("with onOutput, hands over every byte the command writes", async () => {
    const chunks: Uint8Array[] = [];
    const script =
      "process.stdout.write('tail check out\\n'); process.stderr.write('tail check err\\n')";
    const child = rt.spawn([process.execPath, "-e", script], (chunk) => {
      chunks.push(chunk);
    });
    await expect(child.exited).resolves.toEqual({ code: 0, signal: null });
    const seen = Buffer.concat(chunks).toString();
    expect(seen).toContain("tail check out\n");
    expect(seen).toContain("tail check err\n");
  });

  it("hands hostile arguments to a program unchanged (the program runs directly, also on Windows)", async () => {
    const chunks: Uint8Array[] = [];
    const script = "process.stdout.write('\\n' + JSON.stringify(process.argv.slice(1)) + '\\n')";
    const args = HOSTILE.filter((arg) => arg !== "");
    const child = rt.spawn([process.execPath, "-e", script, ...args], (chunk) => {
      chunks.push(chunk);
    });
    await expect(child.exited).resolves.toEqual({ code: 0, signal: null });
    expect(JSON.parse(Buffer.concat(chunks).toString().trim())).toEqual(args);
  });

  it.runIf(process.platform === "win32")(
    "hands hostile arguments to a .cmd file that passes %* on, and no injected command runs",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "beepy-run-"));
      try {
        const print = join(dir, "print.js");
        writeFileSync(
          print,
          "process.stdout.write('\\n' + JSON.stringify(process.argv.slice(2)) + '\\n')",
        );
        writeFileSync(join(dir, "print.cmd"), `@"${process.execPath}" "${print}" %*\r\n`);
        const args = [...HOSTILE, 'a"&echo INJECTED&"b'];
        const chunks: Uint8Array[] = [];
        const child = rt.spawn([join(dir, "print.cmd"), ...args], (chunk) => {
          chunks.push(chunk);
        });
        await expect(child.exited).resolves.toEqual({ code: 0, signal: null });
        const out = Buffer.concat(chunks).toString().trim();
        expect(out.split(/\r?\n/)).toHaveLength(1);
        expect(JSON.parse(out)).toEqual(args);
        await expect(rt.spawn([join(dir, "print.cmd"), "a\nb"]).exited).rejects.toMatchObject({
          code: LINE_BREAK_REFUSED,
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")("reports the signal that ended the command", async () => {
    const child = rt.spawn([process.execPath, "-e", "setTimeout(() => {}, 10000)"]);
    child.kill("SIGTERM");
    await expect(child.exited).resolves.toEqual({ code: null, signal: "SIGTERM" });
    child.kill("SIGTERM");
  });

  it("rejects with ENOENT when the program does not exist", async () => {
    await expect(rt.spawn(["beepy-test-no-such-program"]).exited).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("listens for signals until removed", () => {
    const seen: string[] = [];
    const off = rt.onSignals(["SIGUSR2"], (signal) => {
      seen.push(signal);
    });
    expect(process.listenerCount("SIGUSR2")).toBeGreaterThan(0);
    off();
    expect(process.listenerCount("SIGUSR2")).toBe(0);
    expect(typeof rt.hasTerminal).toBe("boolean");
  });
});
