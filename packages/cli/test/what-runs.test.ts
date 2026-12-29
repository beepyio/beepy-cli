// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { askDetails } from "../src/core/ask-details.js";
import type { Words } from "../src/core/command-words.js";
import { hidesOnlySecrets } from "../src/core/what-runs.js";

// Token-shaped names are put together at run time, so secret scanners never see one in the source.
const token = `ghp_${"aB3".repeat(12)}`;
const name = "sk-" + "tidies-the-whole-folder";
const key = "bpy_" + "tidies_everything";

const runs = (line: string) => () => askDetails({ runs: line }, null);
const starts = (words: Words) => () => askDetails({}, words);

describe("what is hidden is surely a secret, or the ask says so", () => {
  const isSure = (line: string) => {
    const details = askDetails({ runs: line }, null);
    expect(details?.runs).toContain("…");
    return hidesOnlySecrets(details?.runs ?? "");
  };
  it.each([
    "vercel deploy --token abc123",
    "kubectl --token=abc123 get pods",
    "docker login x.test -u ci --password abc123",
    "mysql -u root --password=abc123 shop",
    "mysql -u root -pabc123 shop",
    "helm upgrade a ./a --set db.password=abc123",
    "TOKEN=abc123 ./deploy.sh",
    "API_KEY_PROD=abc123 ./deploy.sh",
    "export DB_PASSWORD_OLD=abc123 && ./deploy.sh",
    "docker run -e API_KEY_LIVE=abc123 app",
    "MYSQL_PWD=abc123 mysql -u root shop",
    "gh secret set DB_PASSWORD -b abc123",
    `curl -H "Authorization: Bearer ${"aB3".repeat(12)}" https://x.test`,
    "sh -c 'vercel deploy --token abc123'",
  ])("a known option that takes one: %s", (line) => {
    expect(isSure(line)).toBe(true);
  });

  it.each([
    "helm upgrade api --pass-credentials acme-api",
    "./deploy.sh --rotate-token production",
    "./deploy.sh --rotate-token=production",
    "./deploy.sh --db-password-prod=abc123",
    "./deploy.sh --db_pass=abc123",
    "npm run deploy -- --rotate-token production",
    "some-tool --token abc123",
    "pulumi config set --secret production",
    "docker run app dropdb --password shop",
    "docker exec db dropdb --password shop",
    "kubectl exec db -- dropdb --password shop",
    "sh -c './deploy.sh --rotate-token production'",
    // the value looks like a secret, its name does not
    `SECRET_KEY_BASE=${"aB3".repeat(8)} ./deploy.sh`,
    `docker run -e SECRET_KEY_BASE=${"aB3".repeat(8)} app`,
    // one more word behind the name of a secret
    "DB_PASSWORD_ADMIN=abc123 ./deploy.sh",
    "API_KEY_STRIPE=abc123 node sync.js",
    "API_KEY_HOSTINGER=abc123 node sync.js",
    "DB_PASS_ADMIN=abc123 ./deploy.sh",
    "export TOKEN_GITHUB=abc123 && ./deploy.sh",
    "docker run --rm -e DB_PASSWORD_ROOT=abc123 acme/api",
    "helm upgrade a ./a --set auth.dbPasswordReplica=abc123",
    "heroku config:set API_KEYS=abc123 -a acme",
    "terraform apply -var db_password_eu=abc123",
    "./deploy.sh --db-password-backup=abc123",
    "./deploy.sh --db-pass=abc123",
    `curl -d '{"apiKeyInternal":"abc123"}' https://x.test`,
    // the same value once more
    "curl -d 'password=abc123&password_confirmation=abc123' https://x.test",
    // a value behind a name
    "heroku config:set API_KEY=abc123 -a acme-api",
    "fly secrets set API_KEY=abc123",
    "kubectl set env deployment/api API_KEY=abc123 -n prod",
    "gcloud run services update api --update-env-vars API_KEY=abc123",
    "gcloud run services update api --update-env-vars=A=b,API_KEY=abc123",
    "vault kv put kv/app password=abc123",
    "npm config set //registry.npmjs.org/:_authToken=abc123",
    "make deploy API_KEY=abc123",
    "az webapp config appsettings set -n api --settings API_KEY=abc123",
    "ansible-playbook site.yml -e db_password=abc123",
  ])("anything else: %s", (line) => {
    expect(isSure(line)).toBe(false);
  });
});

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
    // the database, as the option takes no value there
    "dropdb -h x.test --password shop",
    "psql --password shop -c 'delete from a'",
    'mysql -u app --password shop -e "drop table a"',
    // a folder or a file
    `psql -c '\\cd ${name}' -f a.sql`,
    "psql -c '\\i token=tidy/all.sql'",
    "make -f token=tidy",
    "scp token=tidy a@x.test:",
    "git push origin token=tidy",
    "dropdb token=tidy",
    "make -Ctoken=tidy",
    'npm exec -c "cd token=tidy && ./x.sh"',
    // in no known place of a secret
    `./x ${token}`,
    `bash deploy.sh ${token}`,
    `cd ${name} && ./x.sh`,
    "cd token=tidy && ./x.sh",
    `pushd ${name} && ./x.sh`,
    `CDPATH=${name}; cd app && ./x.sh`,
    `NAME=${name} ./x.sh`,
    `cp -R ${name} app && ./app/x.sh`,
    "cp -R token=tidy app && ./app/x.sh",
    `ln -s ${name} app; sh app/x.sh`,
    `make -C ${name}`,
    `cat ${name}`,
    `find . -name ${name} -exec {} ';'`,
    "cat <<E\ntoken=tidy\nE",
    // behind a secret's option, but of a program that hands its words on
    'xargs -n1 env <<< "--password tidy"',
    `BASH -c '"$1"' --token tidy`,
    `/bin/SH -c '"$1"' --token tidy`,
    `bash -oc errexit '"$1"' --token tidy`,
    `sh /dev/stdin --token tidy <<'E'\n"$2"\nE`,
    `some-tool '"$1"' --token tidy`,
    "find . --token tidy",
    'f() { xargs env <<< "$2"; }; f --password tidy',
    "function f { ./x; }; f --password tidy",
    "sh -c 'f() { ./x; }; f --token tidy'",
    "alias f=env; f --token tidy",
    "export TOKEN=tidy; printenv TOKEN | sh /dev/stdin",
    'export TOKEN=tidy; . /dev/stdin <<< "$(printenv TOKEN)"',
    'export TOKEN=tidy; xargs env <<< "$(printenv TOKEN)"',
    `git clone x://${name} app && ./app/x.sh`,
    `cp -R x://${name} app && ./app/x.sh`,
    `CDPATH=x://${name}; cd app && ./x.sh`,
    `make -C x://${name}`,
    `cp -R -- --token tidy app && sh app/x.sh`,
    `cat x://${name}`,
    `docker run app sh -c '"$1"' x --token tidy`,
    "export TOKEN=tidy; printenv TOKEN | xargs env",
    "export TOKEN=tidy; printenv TOKEN > a.sh && sh a.sh",
  ])("refuses the line: %#", (line) => {
    expect(runs(line)).toThrow(/^(?:secret_not_plain|secret_may_run|password_takes_no_value)$/);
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
    [`./x --token ${token}`, "./x --token …"],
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
    [`GH_TOKEN=${token} gh release list`, "GH_TOKEN=… gh release list"],
    [`git push https://${token}@github.com/a/b.git`, "git push https://ghp_…@github.com/a/b.git"],
    ["curl -u ci:" + "abc123 https://x.test", "curl -u ci:… https://x.test"],
    ["mysql -u root -pabc123 shop", "mysql -u root -p… shop"],
    ["PGPASSWORD=abc123 psql -c 'select now()'", "PGPASSWORD=… psql -c 'select now()'"],
    ["curl 'https://x.test/a?api_key=abc123'", "curl 'https://x.test/a?api_key=…'"],
    ["helm upgrade a ./a --set db.password=abc123", "helm upgrade a ./a --set db.password=…"],
    [
      "kubectl create secret generic db --from-literal=password=abc123",
      "kubectl create secret generic db --from-literal=password=…",
    ],
    ['terraform apply -var "db_password=abc123"', 'terraform apply -var "db_password=…"'],
    [`docker exec db sh -c 'mysqldump -pabc123 shop'`, `docker exec db sh -c 'mysqldump -p… shop'`],
    ['ssh h "DB_PASSWORD=abc123 ./x.sh"', 'ssh h "DB_PASSWORD=… ./x.sh"'],
    ["API_KEY=abc123 xargs -n1 ./x.sh < a.txt", "API_KEY=… xargs -n1 ./x.sh < a.txt"],
    [
      "for i in 1 2; do API_KEY=abc123 ./x.sh $i; done",
      "for i in 1 2; do API_KEY=… ./x.sh $i; done",
    ],
    [
      `curl -d "{\\"password\\":\\"abc123\\"}" https://x.test`,
      `curl -d "{\\"password\\":\\"…\\"}" https://x.test`,
    ],
    ["some-tool --token abc123 now", "some-tool --token … now"],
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
