// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { firstChange, followLine, readShellFiles } from "../src/core/command-files.js";
import { shellWords } from "../src/core/shell-words.js";
import { fakeRuntime } from "./helpers.js";

const onWindows = process.platform === "win32";

describe("shellWords", () => {
  const texts = (line: string, shell: "posix" | "powershell" = "posix") =>
    shellWords(line, shell).map((word) => word.text);
  const programs = (line: string) =>
    shellWords(line, "posix")
      .filter((word) => word.startsProgram)
      .map((word) => word.text);

  it("cuts a line as a shell does", () => {
    expect(texts(`cd "my app" && ./deploy.sh 'a b' c\\ d >out.log`)).toEqual([
      "cd",
      "my app",
      "./deploy.sh",
      "a b",
      "c d",
      "out.log",
    ]);
    expect(texts(`a"b"'c'd "x\\"y" ''`)).toEqual(["abcd", 'x"y', ""]);
    expect(texts("one \\\n two")).toEqual(["one", "", "two"]);
    expect(texts("")).toEqual([]);
  });

  it("keeps the backslash of a path in PowerShell", () => {
    expect(texts("& C:\\tools\\deploy.ps1 a` b", "powershell")).toEqual([
      "C:\\tools\\deploy.ps1",
      "a b",
    ]);
  });

  it("tells where a program stands", () => {
    expect(programs("deploy prod && notify ok; (tidy x) | log")).toEqual([
      "deploy",
      "notify",
      "tidy",
      "log",
    ]);
    expect(programs('echo "$(date)" $(build x)')).toEqual(["echo", "build"]);
    expect(programs("A=1 sudo -n deploy prod")).toEqual(["A=1", "sudo", "-n", "deploy"]);
  });

  it("reads a long line and an open quote in linear time", () => {
    const begun = performance.now();
    for (const part of ["'", '"', "\\", "$(", "a=", '"\\', "cd a;", "`"])
      shellWords(part.repeat(4_000), "posix");
    expect(performance.now() - begun).toBeLessThan(500);
  });
});

describe.skipIf(onWindows)("readShellFiles", () => {
  function setup() {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "beepy-shell-")));
    const file = (name: string, text = "#!/bin/sh\n") => {
      writeFileSync(join(cwd, name), text);
      chmodSync(join(cwd, name), 0o755);
    };
    for (const folder of ["app", "app/sub", "my app", "bin", "home"]) mkdirSync(join(cwd, folder));
    const { rt } = fakeRuntime({
      cwd,
      homedir: join(cwd, "home"),
      env: { PATH: join(cwd, "bin"), APP: join(cwd, "app") },
    });
    /** What is seen of a change of `name` while the ask waits. */
    const seen = async (line: string, name: string) => {
      file(name);
      const before = await readShellFiles(rt, line, "posix");
      file(name, "#!/bin/sh\nother\n");
      return firstChange(before, await readShellFiles(rt, line, "posix"));
    };
    return { rt, cwd, file, seen };
  }

  it.each([
    ["./deploy.sh prod", "deploy.sh"],
    ["echo hi && sh deploy.sh", "deploy.sh"],
    ["cd app && ./deploy.sh", "app/deploy.sh"],
    ["cd app; cd sub; ./deploy.sh", "app/sub/deploy.sh"],
    ["(cd app && ls); cd bin && ./x.sh", "bin/x.sh"],
    ['cd "my app" && ./deploy.sh', "my app/deploy.sh"],
    ["git -C app apply fix.patch", "app/fix.patch"],
    ['"./my deploy.sh" prod', "my deploy.sh"],
    ["./my\\ deploy.sh prod", "my deploy.sh"],
    ["~/deploy.sh", "home/deploy.sh"],
    ["sh $HOME/deploy.sh", "home/deploy.sh"],
    ['sh "${APP}/deploy.sh"', "app/deploy.sh"],
    ["deploy prod", "bin/deploy"],
    ["A=1 sudo -n deploy prod", "bin/deploy"],
    ["psql < app/drop.sql", "app/drop.sql"],
    ["curl -d @body.json https://example.com", "body.json"],
    ["cd -- app && ./deploy.sh", "app/deploy.sh"],
    ["cd -P app && ./deploy.sh", "app/deploy.sh"],
    ["cd 2>/dev/null app && ./deploy.sh", "app/deploy.sh"],
    ["builtin cd app && ./deploy.sh", "app/deploy.sh"],
    ["cd app/sub/.. && ./deploy.sh", "app/deploy.sh"],
    ["pushd app >/dev/null && ./deploy.sh && popd", "app/deploy.sh"],
    ["cd bin; cd - ; ./deploy.sh", "deploy.sh"],
    ["(cd bin && ls); cd app; cd sub; ./x.sh", "app/sub/x.sh"],
    ['sh -c "cd app && ./deploy.sh"', "app/deploy.sh"],
    ["bash -lc 'cd app; ./deploy.sh'", "app/deploy.sh"],
    ["sudo -u app sh -c 'cd app; ./deploy.sh'", "app/deploy.sh"],
    ["sh -c 'cd \"$1\" && ./deploy.sh' x app", "app/deploy.sh"],
    ["su app -c 'cd app && ./deploy.sh'", "app/deploy.sh"],
    ["sh <<'E'\ncd app\n./deploy.sh\nE", "app/deploy.sh"],
    ["sh <<< 'cd app; ./deploy.sh'", "app/deploy.sh"],
    ["eval 'cd app; ./deploy.sh'", "app/deploy.sh"],
    ["eval cd app '&&' ./deploy.sh", "app/deploy.sh"],
    ["echo $(cd app && ./deploy.sh)", "app/deploy.sh"],
    ["echo `cd app && ./deploy.sh`", "app/deploy.sh"],
    ['echo "$(cd app && ./deploy.sh)"', "app/deploy.sh"],
    ["D=./app; sh $D/deploy.sh", "app/deploy.sh"],
    ["D=app\nsh $D/deploy.sh", "app/deploy.sh"],
    ["export D=app && sh ./$D/deploy.sh", "app/deploy.sh"],
    ["D=app; E=$D/sub; cd $E && ./x.sh", "app/sub/x.sh"],
    ['D=app; sh "${D}/deploy.sh"', "app/deploy.sh"],
    ["sh ${NOT_SET:-app}/deploy.sh", "app/deploy.sh"],
    ["D=bin; [ -d app ] && D=app; sh $D/deploy.sh", "app/deploy.sh"],
    ["for d in bin app; do sh $d/deploy.sh; done", "app/deploy.sh"],
    ["for d in bin app; do (cd $d && ./deploy.sh); done", "app/deploy.sh"],
    ["f=deploy.sh; while true; do sh $f; f=app/deploy.sh; done", "app/deploy.sh"],
    ["D=app sh -c 'sh $D/deploy.sh'", "app/deploy.sh"],
    ["run() { cd app; ./deploy.sh; }; run", "app/deploy.sh"],
    ["if true; then cd app; fi; ./deploy.sh", "app/deploy.sh"],
    ["cd missing; ./deploy.sh", "deploy.sh"],
    ["alias d='cd app && ./deploy.sh'; d", "app/deploy.sh"],
    ["X='sh app/deploy.sh'; $X", "app/deploy.sh"],
    ["PATH=./app:$PATH; tool", "app/tool"],
    ["sudo -u app deploy prod", "bin/deploy"],
    ["timeout 5 deploy prod", "bin/deploy"],
    ["find . -name x -exec deploy {} +", "bin/deploy"],
    ["env PATH=./app tool", "app/tool"],
    ["D=bin; env D=app sh -c 'sh $D/deploy.sh'", "app/deploy.sh"],
    ["repeat 1 cd app; ./deploy.sh", "app/deploy.sh"],
    ["systemd-run --working-directory=app ./deploy.sh", "app/deploy.sh"],
    ["sh a\u00a0b.sh", "a\u00a0b.sh"],
    ["D=app; true || D=bin && sh $D/deploy.sh", "app/deploy.sh"],
    ["true || cd bin && ./deploy.sh", "deploy.sh"],
    [". ./lib.sh; sh ${APP:-bin}/deploy.sh", "app/deploy.sh"],
    ["cd app; sh deploy.sh", "bin/deploy.sh"],
    ["cd app; . deploy.sh", "bin/deploy.sh"],
    ["((cd app && ls); cd app; ./deploy.sh)", "app/deploy.sh"],
    ["((cd app; ./deploy.sh))", "app/deploy.sh"],
    ["# don't\ncd app && ./deploy.sh", "app/deploy.sh"],
    ["cat <<E\nit's\nE\ncd app && ./deploy.sh", "app/deploy.sh"],
  ])("sees a change: %s", async (line, name) => {
    const { seen } = setup();
    expect(await seen(line, name)).toEqual({ name: name.split("/").at(-1), isGone: false });
  });

  it.each([
    ["cd app; ./deploy.ps1", "app/deploy.ps1", true],
    ["Set-Location app; ./deploy.ps1", "app/deploy.ps1", true],
    ["& $env:APP/deploy.ps1", "app/deploy.ps1", false],
    ["Set-Location -Path app; ./deploy.ps1", "deploy.ps1", false],
    ["$x = 'deploy.ps1'; & ./$x", "deploy.ps1", false],
    ["iex (cat deploy.ps1)", "deploy.ps1", false],
  ])("reads a line for PowerShell, and says when it cannot: %s", async (line, name, isKnown) => {
    const { rt, file } = setup();
    file(name);
    const before = await readShellFiles(rt, line, "powershell");
    file(name, "other");
    expect(firstChange(before, await readShellFiles(rt, line, "powershell"))?.name).toBe(
      "deploy.ps1",
    );
    expect(followLine(rt, line, "powershell").isKnown).toBe(isKnown);
  });

  it("says that a file is gone, and sees no change where there is none", async () => {
    const { rt, cwd, file } = setup();
    file("deploy.sh");
    const before = await readShellFiles(rt, "./deploy.sh", "posix");
    expect(firstChange(before, await readShellFiles(rt, "./deploy.sh", "posix"))).toBeNull();
    rmSync(join(cwd, "deploy.sh"));
    expect(firstChange(before, await readShellFiles(rt, "./deploy.sh", "posix"))).toEqual({
      name: "deploy.sh",
      isGone: true,
    });
  });

  it("fails on a file that it cannot read, and when reading takes too long", async () => {
    const { rt, cwd, file } = setup();
    file("deploy.sh");
    let now = 0;
    const slow = { ...rt, now: () => (now += 20_000) };
    await expect(readShellFiles(slow, "./deploy.sh a b", "posix")).rejects.toMatchObject({
      code: "command_files_too_slow",
    });
    if (process.getuid?.() === 0) return;
    chmodSync(join(cwd, "deploy.sh"), 0);
    await expect(readShellFiles(rt, "sh deploy.sh", "posix")).rejects.toMatchObject({
      code: "command_file_unreadable",
    });
  });
});
