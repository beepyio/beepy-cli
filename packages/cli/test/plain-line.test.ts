// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  firstChange,
  followCommand,
  followLine,
  readCommandFiles,
  readShellFiles,
} from "../src/core/command-files.js";
import { comparedLine } from "../src/commands/compared.js";
import type { Words } from "../src/core/command-words.js";
import { fakeRuntime } from "./helpers.js";

const onWindows = process.platform === "win32";

function setup(env: Record<string, string> = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "beepy-plain-")));
  for (const folder of ["app", "app/sub", "other", "home", "deep/er"])
    mkdirSync(join(cwd, folder), { recursive: true });
  symlinkSync("deep/er", join(cwd, "link"));
  for (const name of [
    ...["deploy.sh", "app/deploy.sh", "app/sub/deploy.sh", "deep/deploy.sh", "home/deploy.sh"],
    ...["app/seed.js", "manage.py", "shop.sql", "app/x.mk", "tasks.rb", "k8s.yaml", "b.yaml"],
    "deploy.ps1",
    "app/deploy.ps1",
  ])
    writeFileSync(join(cwd, name), "#!/bin/sh\n", { mode: 0o755 });
  const { rt } = fakeRuntime({
    cwd,
    homedir: join(cwd, "home"),
    env: { PATH: "/usr/bin:/bin", STAGE: "prod", TOKEN: "abc123", ...env },
  });
  return { rt, cwd };
}

const isKnown = (line: string, env?: Record<string, string>) =>
  followLine(setup(env).rt, line, "posix").isKnown;

describe.skipIf(onWindows)("a line that is understood whole", () => {
  it.each([
    "./deploy.sh production",
    '"./deploy.sh" "to production"',
    "cd app && ./deploy.sh",
    "cd app; cd sub; ls",
    "cd app\n./deploy.sh\n",
    "cd -- app && ./deploy.sh && cd ..",
    "~/deploy.sh now",
    "sh deploy.sh --all",
    "bash app/deploy.sh 2>&1",
    "bash -lc 'cd app && ./deploy.sh'",
    'sh -c "npm test && npm run build"',
    'git add -A && git commit -m "Fix the form; it\'s done" && git push origin main',
    "npm ci >/dev/null 2>&1 && npm run build",
    "docker build -t app:1.2 . && docker push app:1.2",
    'curl -X POST -d \'{"ref":"main"}\' https://x.test/a',
    'curl -X POST -d "{\\"ref\\":\\"main\\"}" https://x.test/a',
    "curl -X POST \\\n  -H 'Accept: text/plain' \\\n  https://x.test",
    "ssh deploy@x.test 'cd /srv && docker compose up -d'",
    "API_KEY=abc123 ./deploy.sh",
    "export API_KEY=abc123 && ./deploy.sh",
    'API_KEY=abc123; curl -H "Authorization: Bearer $API_KEY" https://x.test',
    './deploy.sh --token "$TOKEN"',
    './deploy.sh "$STAGE"',
    "NODE_ENV=production node app/seed.js --env prod",
    "npm run test && npm start",
    "npx vitest run && uv run pytest",
    'psql -c "select count(*) from a"',
    'git commit -m "Why? Fix main (again)"',
    "curl 'https://x.test/a?b=1'",
    "python3 manage.py migrate && systemctl restart app",
    "sudo -u app ./deploy.sh",
    "pg_dump shop > shop.sql",
    "psql shop < shop.sql",
  ])("carries no note: %s", (line) => {
    expect(isKnown(line)).toBe(true);
  });

  it.each([
    // more than words
    "ls | sort",
    "ls || ./deploy.sh",
    "./deploy.sh &",
    "(./deploy.sh)",
    "{ ./deploy.sh; }",
    "! ./deploy.sh",
    "if true; then ./deploy.sh; fi",
    "for f in a b; do ./deploy.sh $f; done",
    "while true; do ./deploy.sh; done",
    "f() { ./deploy.sh; }; f",
    "cat <<E\nx\nE",
    "cat <<< x",
    "./deploy.sh # now",
    "(( 1 )); ./deploy.sh",
    "[[ -f a ]] && ./deploy.sh",
    // words that a shell makes itself
    "sh *.sh",
    "sh deploy.s?",
    "sh deploy.s[h]",
    "sh {deploy,x}.sh",
    "sh $(echo deploy.sh)",
    "sh `echo deploy.sh`",
    "sh dep\\loy.sh",
    "sh dep\\\nloy.sh",
    "sh $'deploy.sh'",
    'sh $"deploy.sh"',
    "sh =deploy.sh",
    "sh ~ann/deploy.sh",
    "sh deploy.s<1-3>",
    "sh s<1-3>.sh",
    "sh <1-3>.sh",
    "sh a>b deploy.sh",
    "ls a^b",
    'echo "$((1 + 1))"',
    'echo "`date`"',
    // variables in the place of anything but a plain argument
    "$TOOL now",
    "sh $FILE",
    'sh "$FILE"',
    "cd $DIR && ./deploy.sh",
    "cd app && npm run $TASK",
    "make $TASK",
    "docker run $IMAGE",
    'ls > "$FILE"',
    './deploy.sh "$1"',
    './deploy.sh "$@"',
    './deploy.sh "${A:-b}"',
    './deploy.sh "$A:t"',
    './deploy.sh "$A[1]"',
    "sh -c './deploy.sh $0'",
    "sh -c './deploy.sh' a b",
    // names that change what runs, or that nobody here knows
    "PATH=app ./deploy.sh",
    'export "PATH=app"; ls',
    "HOME=app sh -c 'cd; ls'",
    "CDPATH=app; cd sub; ls",
    "A=b ./deploy.sh",
    'env "A=b" ls',
    "API_KEY=$X ./deploy.sh",
    "API_KEY=(a b) ./deploy.sh",
    "API_KEY+=b ./deploy.sh",
    "export -n API_KEY; ./deploy.sh",
    // folders
    "cd link && ./deploy.sh",
    "cd link/.. && ./deploy.sh",
    "cd missing && ./deploy.sh",
    "cd && ./deploy.sh",
    "cd - && ./deploy.sh",
    "cd -P app && ./deploy.sh",
    "cd app other && ./deploy.sh",
    "pushd app && ./deploy.sh",
    "sh link/../deploy.sh",
    "sh app/../deploy.sh",
    "terraform -chdir=app apply",
    // programs that start what they find or are given, and unknown ones
    "find . -name '*.sh' -exec {} ';'",
    "xargs sh < list.txt",
    "awk '{ print }' a",
    "eval ls",
    "exec -a x ls",
    ". ./deploy.sh",
    "source ./deploy.sh",
    "trap ls EXIT",
    "alias a=ls; a",
    "set -x; ls",
    "read A; ls",
    "printf -v A b; ls",
    "sh",
    "sh < deploy.sh",
    "sh -s < deploy.sh",
    "sh /dev/stdin",
    "sh -oc errexit ls",
    "SH deploy.sh",
    "/bin/SH deploy.sh",
    "/usr/bin/xargs ls",
    "../../../../../../../../../../usr/bin/xargs ls",
    "node -e 'run()'",
    "python3 -c 'run()'",
    "python3 -m tool",
    "time -p ls",
    "sudo -s",
    "sudo some-tool",
    "sudo ls",
    "sudo sh -c 'cd; ./deploy.sh'",
    "some-tool now",
    "git -c alias.x='!cd app && ./deploy.sh' x",
    "npm exec -- xargs sh",
    "npx find . -exec {} ';'",
    "uv run env ls",
    "bundle exec awk x",
    "npm exec -c './dep*.sh'",
    "npm exec -c 'cat a | sh'",
    "make FILE='dep?.sh'",
    // what an earlier command of the line may have put there
    "git pull && ./deploy.sh",
    "cp -R other app && sh app/deploy.sh",
    "ls > deploy.sh && sh deploy.sh",
    "curl -o deploy.sh https://x.test && sh deploy.sh",
    "git pull && make -f app/x.mk",
    "git pull && psql -f shop.sql",
    "git pull && psql shop < shop.sql",
    'git pull && sqlite3 a.db ".read shop.sql"',
    "git pull && rake -f tasks.rb",
    "git pull && bun app/seed.js",
    "git pull && uv run manage.py",
    "git pull && pnpm exec ./deploy.sh",
    "git pull && bash -v < deploy.sh",
    "npm run build && node app/seed.js",
    "npm run build && bun dist/new.js",
    "npm run build && pnpm exec ./dist/new",
    "make build && ./deploy.sh",
    "./deploy.sh && app/deploy.sh",
    "node app/seed.js; ./deploy.sh",
    "go build -o deploy.sh ./cmd && ./deploy.sh",
    "aws --profile prod s3 cp s3://a/deploy.sh deploy.sh && sh deploy.sh",
    "aws s3api get-object --bucket a --key deploy.sh deploy.sh && sh deploy.sh",
    "kubectl --context prod cp a:/deploy.sh deploy.sh && sh deploy.sh",
    "docker compose -f b.yaml cp api:/deploy.sh deploy.sh && ./deploy.sh",
    "git log --output=deploy.sh && ./deploy.sh",
    "git commit -m x && ./deploy.sh",
    "uniq shop.sql deploy.sh && ./deploy.sh",
    "rm app/seed && node app/seed.js",
    "> deploy.sh\n./deploy.sh",
    // files that the program looks for under another name, or in another folder
    "node app/seed",
    "node app",
    "node .",
    "sh -c 'node app/seed'",
    "python3 missing.py",
    "bun app/seed",
    "bun app",
    "rake -r ./app/seed",
    "./missing.sh",
    "pnpm --filter api exec ./deploy.sh",
    "pnpm -r exec ./deploy.sh",
    "pnpm -F api exec ./deploy.sh",
    "npm exec -w api -c ./deploy.sh",
    "npm exec --workspace=api -c ./deploy.sh",
    "npm exec prettier -w api",
    "npx -w api prettier",
    "yarn workspace api exec ./deploy.sh",
    "make -Capp -f x.mk",
    "make -kC app -f x.mk",
    "make -C app -C sub -f x.mk",
    "make --directory=app --directory=sub -f x.mk",
    'make run CMD="cd app && ./deploy.sh"',
    './deploy.sh --cmd="cd app && ./deploy.sh"',
    "psql -c '\\cd app' -f shop.sql",
    'sqlite3 a.db ".cd app" ".read shop.sql"',
    "HOME+=/x; cd app && ./deploy.sh",
    "CDPATH+=./x; cd app && ./deploy.sh",
    "app/python3 -m tool",
    "~/shims/python3 -m tool",
    // a variable where no secret goes
    'dropdb --password "$STAGE"',
    'helm upgrade --pass-credentials "$STAGE"',
    // no end, or no beginning
    "",
    "echo 'a",
    'echo "a',
    "&& ls",
    "ls &&",
  ])("carries the note: %s", (line) => {
    expect(isKnown(line)).toBe(false);
  });

  it("carries the note for a script that is no file but a pipe with a name", () => {
    const { rt, cwd } = setup();
    execFileSync("mkfifo", [join(cwd, "pipe.sh")]);
    expect(followLine(rt, "sh pipe.sh", "posix").isKnown).toBe(false);
  });

  it("carries the note where the surroundings change what a word stands for", () => {
    expect(isKnown("cd app && ./deploy.sh", { CDPATH: "/srv" })).toBe(false);
    expect(isKnown("cd ./app && ./deploy.sh", { CDPATH: "/srv" })).toBe(true);
  });

  it("holds for the words of a command as for a line", () => {
    const { rt } = setup();
    const known = (...words: Words) => followCommand(rt, words).isKnown;
    expect(known("./deploy.sh", "a b", "$HOME", "*")).toBe(true);
    expect(known("sh", "-c", "cd app && ./deploy.sh")).toBe(true);
    expect(known("sh", "-c", "sh *.sh")).toBe(false);
    expect(known("sh", "-c", 'sh "$1"', "x", "deploy.sh")).toBe(false);
    expect(known("xargs", "sh")).toBe(false);
    expect(known("A=b", "ls")).toBe(false);
  });

  it("reads a long line in linear time", () => {
    const { rt } = setup();
    const begun = performance.now();
    for (const part of [
      "a ",
      "'a' ",
      '"\\"" ',
      "ls; ",
      "sh -c '",
      "cd app; cd ..; ",
      "A=b ",
      "npm app/x ",
      "npm; npm app/x.sh; ",
      "\\\n",
    ])
      followLine(rt, part.repeat(Math.floor(16_000 / part.length)), "posix");
    expect(performance.now() - begun).toBeLessThan(3_000);
  });
});

describe.skipIf(onWindows)("the files that the ask names", () => {
  const named = async (line: string) => {
    const { rt } = setup();
    const { compared } = followLine(rt, line, "posix");
    return comparedLine(rt, compared, await readShellFiles(rt, line, "posix"), line);
  };

  it.each([
    ["./deploy.sh production", "deploy.sh"],
    ["cd app && ./deploy.sh && cd ..", "app/deploy.sh"],
    ["~/deploy.sh", "home/deploy.sh"],
    ["cd app/sub && ../deploy.sh", "app/deploy.sh"],
    ["API_KEY=abc123 node app/seed.js --all", "app/seed.js"],
    ["env API_KEY=abc123 ./deploy.sh > a.log 2>&1", "deploy.sh"],
    ["sh -c 'cd app && sh deploy.sh'", "app/deploy.sh"],
    ["python3 manage.py migrate --settings=shop.sql && systemctl restart app", "manage.py"],
    ["psql -h db.x.test -d shop -f shop.sql", "shop.sql"],
    ["mysql shop < shop.sql", "shop.sql"],
    ["make -f app/x.mk deploy", "app/x.mk"],
    ["kubectl apply -f k8s.yaml -f b.yaml", "k8s.yaml, b.yaml"],
    ["docker compose -f k8s.yaml -f b.yaml up -d", "k8s.yaml, b.yaml"],
    ["helm upgrade api ./app -f b.yaml", "b.yaml"],
    // the first one was compared, the second one may be another by then
    ["./deploy.sh && app/deploy.sh", null],
    ["node app/seed.js && ./deploy.sh", "app/seed.js"],
  ])("are those that were compared: %s", async (line, names) => {
    expect(await named(line)).toBe(names === null ? undefined : `Compared: ${names}.`);
  });

  it.each([
    "npm run deploy",
    "make deploy",
    "git add deploy.sh",
    "cat deploy.sh && git pull && make deploy",
    "npm run build && node app/seed.js",
    "git pull && ./deploy.sh",
    "./deploy.sh; git pull; ./deploy.sh",
    "./deploy.sh; git pull; sh DEPLOY.SH",
    "./deploy.sh && some-tool && sh deploy.sh",
    "cp app/deploy.sh deploy.sh && ./deploy.sh",
    "ls > deploy.sh; ./deploy.sh",
    "node app/seed",
    "./missing.sh",
    "ls | ./deploy.sh",
    "sh *.sh",
    "pnpm --filter api exec ./deploy.sh",
    "make -C app -f x.mk",
    "make --directory=app -f x.mk",
    "psql -c '\\cd app' -f shop.sql",
    // they run it on another computer, or in a container
    "ssh a@x.test ./deploy.sh",
    "docker compose exec db psql -f shop.sql",
    "docker run app ./deploy.sh",
    "kubectl exec a -- make -f app/x.mk",
    "cd link && ./deploy.sh",
    "cd missing && ./deploy.sh",
  ])("are none that the line could replace or find elsewhere: %s", async (line) => {
    expect(await named(line)).toBeUndefined();
  });

  it("are named only as far as the ask shows them, and as one can read them", async () => {
    const { rt, cwd } = setup();
    const { compared } = followLine(rt, "./deploy.sh", "posix");
    const states = await readShellFiles(rt, "./deploy.sh", "posix");
    expect(comparedLine(rt, compared, states, "./…")).toBeUndefined();
    expect(comparedLine(rt, compared, new Map(), "./deploy.sh")).toBeUndefined();
    const all = ["a b.sh", "é.sh", "token=abc123.sh", "plain.sh"].map((name) => join(cwd, name));
    const files = new Map(all.map((path) => [path, "file x"]));
    expect(comparedLine(rt, new Set(all), files, all.join(" "))).toBe(
      "Compared: plain.sh and 3 more.",
    );
    const many = Array.from({ length: 30 }, (_, i) => join(cwd, `script-${String(i)}.sh`));
    const line = comparedLine(
      rt,
      new Set(many),
      new Map(many.map((path) => [path, "file x"])),
      many.join(" "),
    );
    expect(line).toMatch(/^Compared: script-0\.sh, .* and \d+ more\.$/);
    expect(line?.length).toBeLessThanOrEqual(120);
  });

  it("holds for the words of a command as for a line", async () => {
    const { rt } = setup();
    const words: Words = ["./deploy.sh", "a b", "$HOME"];
    const { states } = await readCommandFiles(rt, words);
    const { compared } = followCommand(rt, words);
    expect(comparedLine(rt, compared, states, words.join(" "))).toBe("Compared: deploy.sh.");
  });
});

describe.skipIf(onWindows)("the files behind a line", () => {
  const changed = async (line: string, change: (cwd: string) => void) => {
    const { rt, cwd } = setup();
    const before = await readShellFiles(rt, line, "posix");
    change(cwd);
    return firstChange(before, await readShellFiles(rt, line, "posix"))?.name;
  };
  const write = (name: string) => (cwd: string) => {
    writeFileSync(join(cwd, name), "other", { mode: 0o755 });
  };

  it("are looked for where the system goes behind a link", async () => {
    expect(await changed("cd link && sh ../deploy.sh", write("deep/deploy.sh"))).toBe("deploy.sh");
    expect(await changed("sh link/../deploy.sh", write("deep/deploy.sh"))).toBe("deploy.sh");
  });

  it("count as changed when a folder has become a link", async () => {
    const swap = (cwd: string) => {
      renameSync(join(cwd, "app"), join(cwd, "app2"));
      symlinkSync("app2", join(cwd, "app"));
    };
    expect(await changed("cd app && ls", swap)).toBe("app");
  });

  it("are found behind a quoted NAME=value", async () => {
    const { rt, cwd } = setup();
    mkdirSync(join(cwd, "bin"));
    write("bin/tool")(cwd);
    const at = { ...rt, env: { PATH: join(cwd, "bin") } };
    const line = 'env "A=b" tool';
    const before = await readShellFiles(at, line, "posix");
    write("bin/tool")(cwd);
    expect(firstChange(before, await readShellFiles(at, line, "posix"))).toBeNull();
    writeFileSync(join(cwd, "bin/tool"), "more");
    expect(firstChange(before, await readShellFiles(at, line, "posix"))?.name).toBe("tool");
  });
});

describe("a line for PowerShell", () => {
  const known = (line: string) => followLine(setup().rt, line, "powershell").isKnown;
  it.skipIf(onWindows).each([
    ["./deploy.ps1 -Stage prod", true],
    ["cd app; ./deploy.ps1", true],
    ["Set-Location app; git push", true],
    ["& './deploy.ps1'", true],
    ["& $env:APP/deploy.ps1", false],
    ["ls | % { ./x.ps1 }", false],
    ["Start-Process deploy.ps1", false],
    ["$HOME = 'a'; cd ~", false],
    [". ./deploy.ps1", false],
    ["cd app/..; ./deploy.ps1", false],
    ["Set-Alias a b; a", false],
    ["& { ./a.ps1 }", false],
    ["@(1)", false],
  ])("%s", (line, isWhole) => {
    expect(known(line)).toBe(isWhole);
  });
});
