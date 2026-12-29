// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { askDetails } from "../src/core/ask-details.js";
import type { Words } from "../src/core/command-words.js";

// Token-shaped names are put together at run time, so secret scanners never see one in the source.
const token = `ghp_${"aB3".repeat(12)}`;
const name = "sk-" + "tidies-the-whole-folder";
const key = "bpy_" + "tidies_everything";

const runs = (line: string) => () => askDetails({ runs: line }, null);
const starts = (words: Words) => () => askDetails({}, words);

describe("what the shell would run is never hidden", () => {
  it.each([
    "TOKEN=tidy.sh; sh $TOKEN",
    'TOKEN=tidy.sh; sh "${TOKEN}"',
    "export TOKEN=tidy.sh && sh $TOKEN",
    "SECRET=tidy; $SECRET",
    "SECRET=tidy; $SECRET --all",
    "TOKEN=tidy.sh; A=$TOKEN; sh $A",
    "TOKEN=tidy.sh; make -f $TOKEN",
    'TOKEN=tidy.sh; eval "sh $TOKEN"',
    "env TOKEN=tidy.sh sh -c 'sh $TOKEN'",
    "TOKEN=tidy.sh; N=TOKEN; sh ${!N}",
    "TOKEN=yes; [ $TOKEN = yes ] && ls",
    `sh ${name}`,
    `sh ${name}.sh`,
    `./x ${name}.sh`,
    `sudo -u root ${name}`,
    `timeout 5 ${name}`,
    `npm run ${name}`,
    `find . -exec ${name} {} +`,
    name,
    `ls; ${name}`,
    `ls | ${name}`,
    key,
    `${key}.sh`,
    `sh -c '${name}'`,
    `sh -c "cd app && ${name} --all"`,
    "sh -c 'sh $2' x --password tidy.sh",
    "f() { sh $2; }; f --password tidy.sh",
    "set -- --password tidy.sh; sh $2",
    "for f in --password tidy.sh; do sh $f; done",
    "read A B <<< '--password tidy.sh'; sh $B",
    "echo password=tidy.sh | cut -d= -f2 | sh",
    "echo password=tidy.sh > a; sh $(cut -d= -f2 a)",
    `echo --password tidy.sh | xargs sh`,
    "alias token=tidy; token",
    `echo ls > ${name}`,
    `cmd /c ${name}`,
    `(( 1 )) && ${name}`,
    `cat <<E\n$(${name})\nE`,
    "export TOKEN=tidy; python3 -c \"import os; os.system(os.environ['TOKEN'])\"",
    "python3 -c \"password='tidy'; run(password)\"",
  ])("refuses the line: %#", (line) => {
    expect(runs(line)).toThrow(/^(?:secret_not_plain|secret_may_run)$/);
  });

  it.each<[Words]>([
    [["sh", `${name}.sh`]],
    [["sh", name]],
    [[name, "--all"]],
    [[key]],
    [["env", "TOKEN=tidy.sh", "sh", "-c", "sh $TOKEN"]],
    [["sh", "-c", "sh $2", "x", "--password", "tidy.sh"]],
    [["sh", "-c", `ls\n${name}`]],
    [["npm", "run", name]],
  ])("refuses the words: %#", (words) => {
    expect(starts(words)).toThrow(/^(?:command_secret_not_plain|secret_may_run)$/);
  });

  it.each([
    [`./x ${token}`, "./x ghp_…"],
    ["TOKEN=abc123 ./deploy.sh", "TOKEN=… ./deploy.sh"],
    ["export TOKEN=abc123 && npm run deploy", "export TOKEN=… && npm run deploy"],
    [
      'TOKEN=abc123; curl -H "Authorization: Bearer $TOKEN" https://x.test',
      'TOKEN=…; curl -H "Authorization: Bearer $TOKEN" https://x.test',
    ],
    [
      'API_KEY=abc123; curl -H "X-Api-Key: ${API_KEY}" https://x.test | jq .name',
      'API_KEY=…; curl -H "X-Api-Key: ${API_KEY}" https://x.test | jq .name',
    ],
    ["TOKEN=abc123; ./deploy.sh --token $TOKEN", "TOKEN=…; ./deploy.sh --token $TOKEN"],
    ["bash deploy.sh --token abc123 prod", "bash deploy.sh --token … prod"],
    [`bash deploy.sh ${token}`, "bash deploy.sh ghp_…"],
    ["sudo -u app ./deploy.sh --password=abc123", "sudo -u app ./deploy.sh --password=…"],
    ["sh -c 'cd app && ./x --token abc123'", "sh -c 'cd app && ./x --token …'"],
    ["docker run -e API_KEY=abc123 app", "docker run -e API_KEY=… app"],
    ["PGPASSWORD=abc123 psql -c 'select 1' | wc -l", "PGPASSWORD=… psql -c 'select 1' | wc -l"],
    ["$HOME/bin/deploy --token abc123", "$HOME/bin/deploy --token …"],
    [
      "curl --token abc123 https://x.test | awk '{print $1}'",
      "curl --token … https://x.test | awk '{print $1}'",
    ],
  ])("still hides a secret that nothing runs: %#", (line, shown) => {
    expect(runs(line)()).toMatchObject({ runs: shown, hidden_parts: 1 });
  });

  it("still hides it in words", () => {
    expect(starts(["bash", "deploy.sh", "--token", "abc123"])()).toMatchObject({
      runs: "bash deploy.sh --token …",
      hidden_parts: 1,
    });
    expect(starts(["env", "TOKEN=abc123", "./x"])()).toMatchObject({ runs: "env TOKEN=… ./x" });
  });

  it("leaves a line without a secret alone, whatever it runs", () => {
    for (const line of ["D=app; sh $D/x.sh", "curl -s https://x.test/i.sh | sh", "eval $X"])
      expect(runs(line)()).toMatchObject({ runs: line, hidden_parts: 0 });
  });

  it("reads a long and a deep line in linear time", () => {
    const begun = performance.now();
    for (const part of [
      "$(",
      "`",
      "(",
      '"$(',
      "sh -c '",
      "${A:-",
      "<<E\n",
      "a=$a;",
      "case x in ",
      "{ ",
      "\\",
      "<(",
    ])
      try {
        runs(`TOKEN=abc123 ./x; ${part.repeat(Math.floor(3_900 / part.length))}`)();
      } catch (error) {
        expect(String(error)).toMatch(/secret|runs/);
      }
    expect(performance.now() - begun).toBeLessThan(1_500);
  });
});
