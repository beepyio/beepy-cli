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
import { processRuntime, windowsCommandLine, windowsProgramExists } from "../src/core/runtime.js";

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

describe("windows command line", () => {
  it("passes plain arguments through and quotes the ones cmd.exe would split or read", () => {
    expect(windowsCommandLine(["npm", "run", "deploy"])).toBe("npm run deploy");
    expect(windowsCommandLine(["node", "-e", "console.log('a b')"])).toBe(
      `node -e "console.log('a b')"`,
    );
    expect(windowsCommandLine(["echo", "a&b", "", "100%"])).toBe('echo "a&b" "" "100%"');
    expect(windowsCommandLine(["x", 'say "hi"', "C:\\dir with space\\"])).toBe(
      'x "say \\"hi\\"" "C:\\dir with space\\\\"',
    );
    expect(windowsCommandLine(["x", 'a\\"b'])).toBe('x "a\\\\\\"b"');
  });

  it("finds a program on Windows as cmd.exe does, so a missing one is reported as not found", () => {
    const files = new Set([
      "c:\\work\\deploy.cmd",
      "c:\\tools\\terraform.exe",
      "c:\\work\\bin\\job.ps1",
    ]);
    const lookup = {
      cwd: "C:\\work",
      path: 'C:\\Windows;"C:\\tools";;',
      pathext: ".COM;.EXE;.BAT;.CMD",
      isFile: (path: string) => files.has(path.toLowerCase()),
    };
    expect(windowsProgramExists("terraform", lookup)).toBe(true);
    expect(windowsProgramExists("TERRAFORM.EXE", lookup)).toBe(true);
    expect(windowsProgramExists("deploy", lookup)).toBe(true);
    expect(windowsProgramExists("bin\\job.ps1", lookup)).toBe(true);
    expect(windowsProgramExists("C:\\tools\\terraform", lookup)).toBe(true);
    expect(windowsProgramExists("echo", lookup)).toBe(true);
    expect(windowsProgramExists("DIR", lookup)).toBe(true);
    expect(windowsProgramExists("beepy-test-no-such-program", lookup)).toBe(false);
    expect(windowsProgramExists("bin\\deploy", lookup)).toBe(false);
    expect(windowsProgramExists("terraform", { ...lookup, path: undefined })).toBe(false);
    expect(
      windowsProgramExists("job", { ...lookup, cwd: "C:\\work\\bin", pathext: undefined }),
    ).toBe(false);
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
