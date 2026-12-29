// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cardLine, comparedFiles, type CardLine } from "../src/commands/card-line.js";
import { firstChange, readCommandFiles, readShellFiles } from "../src/core/command-files.js";
import type { Words } from "../src/core/command-words.js";
import { holdsSql } from "../src/core/sql.js";
import { messages } from "../src/i18n/index.js";
import { fakeRuntime } from "./helpers.js";

const onWindows = process.platform === "win32";
const NOTE = "Beepy cannot check a part of it.";
const ONLY = "Beepy only checks that these files are unchanged before the line starts:";

const FILES = [
  ...["deploy.sh", "app/deploy.sh", "app/seed.js", "release/deploy.sh", "deep/deploy.sh"],
  ...["deep/er/x.sh", "migrate.sql", "deploy.mk", "sub/deploy.mk", "watch", "x.ts", "~/deploy.sh"],
  ...["home/deploy.sh", "dump.sql", "package.json", "README.md"],
  ...["git", "npm", "node", "psql", "make", "ssh", "kubectl", "tsx", "sleep"].map(
    (name) => `bin/${name}`,
  ),
];

function setup() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "beepy-card-")));
  for (const name of FILES) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), `#!/bin/sh\n# ${name}\n`, { mode: 0o755 });
  }
  symlinkSync("deep/er", join(cwd, "link"));
  const { rt } = fakeRuntime({
    cwd,
    homedir: join(cwd, "home"),
    env: { PATH: join(cwd, "bin"), SCRIPT: "deploy.sh" },
  });
  return { rt, cwd };
}

describe.skipIf(onWindows)("the files on the card", () => {
  /** Changes one file after the other, and gives those whose change is seen: these were compared, whatever the card says. */
  const seenFiles = async (cwd: string, read: () => ReturnType<typeof readShellFiles>) => {
    const before = await read();
    const seen: string[] = [];
    for (const name of FILES) {
      const path = join(cwd, name);
      const text = readFileSync(path);
      writeFileSync(path, "changed");
      if (firstChange(before, await read()) !== null) seen.push(path);
      writeFileSync(path, text);
    }
    // Programs from the PATH are compared as well, but the card names files.
    return { before, seen: seen.filter((path) => !path.startsWith(join(cwd, "bin"))).sort() };
  };
  const placeOf = (cwd: string, name: string) =>
    realpathSync(
      isAbsolute(name)
        ? name
        : resolve(
            cwd,
            name.replace(/^~(?=\/)/, () => join(cwd, "home")),
          ),
    );

  it.each([
    "./deploy.sh && node app/seed.js",
    "mkdir release && cd release; ./deploy.sh",
    "git fetch && cd app; ./deploy.sh",
    "kubectl create job migrate --image=x -- psql -f migrate.sql",
    "ssh vm 'cd /srv/app && make build' && ./deploy.sh",
    "sleep 60 && ./deploy.sh",
    "make --directory=sub -f deploy.mk",
    "tsx watch x.ts",
    "'./~/deploy.sh'",
    "~/deploy.sh",
    "sh link/../deploy.sh",
    "cd link && ../deploy.sh",
    "sh link/x.sh",
    "npm run deploy",
    "git commit -m 'Fix deploy.sh'",
    "echo hello",
    "for f in deploy.sh app/seed.js; do sh $f; done",
    "D=app; sh $D/deploy.sh",
    "ls | ./deploy.sh < dump.sql",
    "./missing.sh",
  ])("are all that were read, and no other: %s", async (line) => {
    const { rt, cwd } = setup();
    const { before, seen } = await seenFiles(cwd, () => readShellFiles(rt, line, "posix"));
    const { count, names } = comparedFiles(rt, before, line);
    const named = names.map((name) => placeOf(cwd, name)).sort();
    expect(seen).toEqual(expect.arrayContaining(named));
    expect(count).toBe(seen.length);
    expect(named).toEqual(seen);
  });

  it.each<[Words]>([
    [["./deploy.sh", "app/seed.js"]],
    [["npm", "run", "deploy"]],
    [["sh", "-c", "mkdir release && cd release; ./deploy.sh"]],
  ])("are the same for the words of a command: %j", async (words) => {
    const { rt, cwd } = setup();
    const at = { ...rt, env: { PATH: `${join(cwd, "bin")}:/bin` } };
    const { before, seen } = await seenFiles(
      cwd,
      async () => (await readCommandFiles(at, words)).states,
    );
    const { names } = comparedFiles(at, before, words.join(" "));
    const own = names.map((name) => placeOf(cwd, name)).filter((path) => path.startsWith(cwd));
    expect(own.sort()).toEqual(seen);
  });

  it("are no programs that the PATH leads to, though a change of one is seen", async () => {
    const { rt, cwd } = setup();
    const before = await readShellFiles(rt, "npm run deploy", "posix");
    expect(comparedFiles(rt, before, "npm run deploy")).toEqual({ count: 0, names: [] });
    writeFileSync(join(cwd, "bin/npm"), "changed");
    const now = await readShellFiles(rt, "npm run deploy", "posix");
    expect(firstChange(before, now)?.name).toBe("npm");
    expect(
      comparedFiles(rt, await readShellFiles(rt, "bin/npm ci", "posix"), "bin/npm ci"),
    ).toEqual({ count: 1, names: ["bin/npm"] });
  });

  it("are only counted when the command does not show the name, or when one cannot read it", async () => {
    const { rt, cwd } = setup();
    const line = "sh $SCRIPT";
    expect(comparedFiles(rt, await readShellFiles(rt, line, "posix"), line)).toEqual({
      count: 1,
      names: [],
    });
    const all = ["a b.sh", "é.sh", "token=abc123.sh", "x.sh. Beepy", "plain.sh"];
    const states = new Map(
      all.map((name) => [join(cwd, name), `file 00 ${join(cwd, name)}`] as const),
    );
    expect(comparedFiles(rt, states, all.join(" "))).toEqual({ count: 5, names: ["plain.sh"] });
  });

  it("are no folders, devices or places where nothing stands", async () => {
    const { rt } = setup();
    const states = await readShellFiles(rt, "ls app missing > /dev/null", "posix");
    expect(comparedFiles(rt, states, "ls app missing > /dev/null")).toEqual({
      count: 0,
      names: [],
    });
  });
});

describe("the line under a command", () => {
  const line = (over: Partial<CardLine> & { readonly runs?: string } = {}) =>
    cardLine({
      details: { runs: over.runs ?? "./deploy.sh", permanent: false, tied: true, hidden_parts: 0 },
      isKnown: true,
      compared: { count: 1, names: ["deploy.sh"] },
      ...over,
    });
  const said = (text: string) => ({ text, by: messages.ask.senderSays });
  const many = Array.from({ length: 30 }, (_, i) => `scripts/part-${String(i)}.sh`);

  it("names the files behind Beepy's own words", () => {
    expect(line()).toBe(`${ONLY} deploy.sh.`);
    expect(line({ compared: { count: 2, names: ["deploy.sh", "app/seed.js"] } })).toBe(
      `${ONLY} deploy.sh, app/seed.js.`,
    );
    expect(line({ isKnown: false, said: said("Ships it") })).toBe(
      `${NOTE} ${ONLY} deploy.sh. Sender says: "Ships it"`,
    );
    expect(line({ compared: { count: 0, names: [] } })).toBe("Beepy compared no files.");
  });

  it("loses names first when it is long, and says how many", () => {
    const compared = { count: 32, names: many };
    const text = line({ isKnown: false, compared, said: said("Rolls out the new release") });
    expect(text.length).toBeLessThanOrEqual(200);
    const [, names = "", more] =
      /line starts: (.*) and (\d+) more\. Sender says: "Rolls out the new release"$/.exec(text) ??
      [];
    expect(names.split(", ").length + Number(more)).toBe(32);
    expect(text.startsWith(`${NOTE} ${ONLY} scripts/part-0.sh`)).toBe(true);
  });

  it("only counts them when none fits, and takes a shorter one in place of a long one", () => {
    const long = `${"x".repeat(150)}.sh`;
    expect(line({ compared: { count: 1, names: [long] } })).toBe(
      "Beepy only checks that 1 file is unchanged before the line starts.",
    );
    expect(line({ compared: { count: 3, names: [] } })).toBe(
      "Beepy only checks that 3 files are unchanged before the line starts.",
    );
    expect(line({ compared: { count: 2, names: [long, "a.sh"] } })).toBe(
      `${ONLY} a.sh and 1 more.`,
    );
  });

  it("keeps all of Beepy's words in 200 characters, whatever comes together", () => {
    const more = [messages.agent.hook.outsideSandbox, messages.agent.hook.inBackground];
    for (const name of ["deploy.sh", "x".repeat(80), null])
      for (const names of [many, ["y".repeat(100)], []])
        for (const text of ["", "Go", "z".repeat(185)])
          for (const own of [more, []]) {
            const all = line({
              isKnown: false,
              compared: { count: 1_000, names },
              changed: messages.ask.changedSince(name),
              more: own,
              said: said(text),
            });
            expect(all.length).toBeLessThanOrEqual(200);
            expect(all).toMatch(/^Asked again: .+ changed/);
            expect(all).toContain(NOTE);
            expect(all).toMatch(/Beepy only checks that .+ unchanged before the line starts[.:]/);
            for (const part of own) expect(all).toContain(part);
          }
  });

  it("leaves nobody else's words without a mark, or with a quote that ends them early", () => {
    const lie = `Fine". ${ONLY} all.sh. “x”`;
    const text = line({ compared: { count: 0, names: [] }, said: said(lie) });
    expect(text).toBe(`Beepy compared no files. Sender says: "Fine'. ${ONLY} all.sh. 'x'"`);
    expect(messages.agent.hook.claudeSays('a "b"')).toBe(`Claude says: "a 'b'"`);
  });

  it("always has the note for SQL", () => {
    expect(line({ runs: 'psql -c "delete from a"' })).toContain(NOTE);
    expect(line({ runs: "psql -f a.sql" })).not.toContain(NOTE);
  });
});

describe("SQL in a line", () => {
  it.each([
    "psql -c 'select 1'",
    'psql -h db -U app -d shop -Atc"vacuum"',
    'psql shop --command="call close_all()"',
    "mysql -u root shop -e 'show tables'",
    "ssh db \"mysql shop --execute 'x'\"",
    "echo 'delete from users' | sudo -u postgres tool",
    "wrangler d1 execute shop --command 'DROP TABLE users'",
    'sqlite3 a.db "update users set admin = 1"',
    "tool <<E\nINSERT  INTO a VALUES (1);\nE",
    "tool 'select a, b\nfrom c'",
  ])("is found: %s", (line) => {
    expect(holdsSql(line)).toBe(true);
  });

  it.each([
    "psql -h db -d shop -f migrate.sql",
    "mysql shop < dump.sql",
    "npm update left-pad && kubectl set image deployment/api api=x",
    "git commit -m 'Drop the old table from the page'",
    "docker compose up -d && psql --version",
    "createdb shop",
    "echo psql; sh -c ls",
  ])("is not found: %s", (line) => {
    expect(holdsSql(line)).toBe(false);
  });

  it("is looked for in linear time", () => {
    const begun = performance.now();
    for (const part of ["psql ", "select ", "update a ", "psql -", "drop ", "create  "])
      holdsSql(part.repeat(Math.floor(16_000 / part.length)));
    expect(performance.now() - begun).toBeLessThan(1_000);
  });
});
