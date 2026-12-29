// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd

import { handsOn } from "./shell-walk.js";

const list = (names: string): ReadonlySet<string> => new Set(names.trim().split(/\s+/));

/** Shells whose lines and scripts are read here. */
export const PLAIN_SHELLS = list("sh bash zsh dash");
/** They run the script that their first word names. */
export const SCRIPT_RUNNERS = list("node python python3 ruby php perl tsx ts-node");
/** They only read, print or tidy up, and start nothing, whatever their words are. */
export const ONLY_READ = list(`
  echo cat ls grep egrep fgrep head tail wc cut tr uniq true false mkdir rmdir rm touch chmod chown kill sleep date pwd
  which basename dirname realpath readlink stat file du df diff cmp jq
`);
/** Of these, one knows that they put files in their place, from elsewhere. */
const MOVE_FILES = list("cp mv ln install rsync scp tar unzip gunzip gzip curl wget");
/**
 * Programs that one knows: they do their own work with the words they are given. A program that is not in here may start
 * another one, so nothing is said of it. To leave one out costs a needless note, never a missing one; one that starts
 * what its words, its input or a search give it does not belong in here.
 */
const DO_THEIR_WORK = list(`
  git gh glab npm npx pnpm yarn bun corepack docker podman kubectl helm terraform tofu pulumi cdk sls serverless
  aws gcloud az flyctl fly vercel netlify wrangler heroku firebase supabase stripe expo eas
  ssh psql pg_dump pg_restore createdb dropdb mysql mysqldump mariadb redis-cli mongosh sqlite3 prisma
  make cargo go dotnet composer poetry uv pip pip3 bundle rake gradle gradlew mvn mvnw
  tsc eslint prettier vitest jest pytest ruff mypy next vite turbo nx phpunit artisan
  systemctl launchctl sort rg zip
`);

/** Subcommands of git that leave the files of the folder as they are. */
const GIT_KEEPS = list(
  "add commit push fetch status log diff show tag branch remote rev-parse describe ls-files blame",
);
const GIT_CHANGES = list(
  "pull checkout switch merge rebase stash reset restore clone init cherry-pick revert rm mv worktree",
);
/** A word with which one of the others brings files from elsewhere. */
const BRINGS = /^(?:cp|sync|clone|download|checkout|get|pull|pull-request|pr|repo)$/;

export const isKnownProgram = (name: string): boolean =>
  ONLY_READ.has(name) || MOVE_FILES.has(name) || DO_THEIR_WORK.has(name) || name === "printf";

/** Programs that only handle files of this computer: no word of theirs is a secret. */
export const isFileTool = (name: string): boolean =>
  ONLY_READ.has(name) ||
  /^(?:printf|cp|mv|ln|install|tar|unzip|gunzip|gzip|zip|sort|rg)$/.test(name);

/** Whether git is asked for something that one knows, with nothing but a folder in front of it. */
export const isKnownGit = (args: readonly string[]): boolean => {
  const command = args[args[0] === "-C" ? 2 : 0] ?? "";
  return GIT_KEEPS.has(command) || GIT_CHANGES.has(command) || command === "--version";
};

/** `npx x`, `npm exec x`, `uv run x`: is it told to start a program that starts others itself? */
export function startsAnother(name: string, args: readonly string[]): boolean {
  const verb = /^(?:uv|poetry)$/.test(name) ? /^run$/ : /^(?:exec|dlx|x)$/;
  const from = name === "npx" ? 0 : args.findIndex((arg) => verb.test(arg)) + 1;
  if (
    name !== "npx" &&
    (from === 0 || !/^(?:npm|pnpm|yarn|bun|uv|poetry|bundle|composer|corepack)$/.test(name))
  )
    return false;
  return args.slice(from).some((arg) => handsOn(arg));
}

/** May the program have changed the files that a later command of the line runs? */
export const movesFiles = (name: string, args: readonly string[]): boolean =>
  MOVE_FILES.has(name) ||
  (name === "git"
    ? !GIT_KEEPS.has(args[args[0] === "-C" ? 2 : 0] ?? "")
    : /^(?:docker|podman|kubectl|aws|gcloud|az|gh|glab)$/.test(name) &&
      args.slice(0, 3).some((word) => BRINGS.test(word)));

/** `./deploy.sh`, `/srv/app/deploy`: a script of one's own. A program in a `bin` folder is known by its name, or not. */
export const isOwnScript = (program: string): boolean =>
  /[/\\]/.test(program) &&
  (/\.(?:sh|bash|zsh|py|rb|js|mjs|cjs|ts|php|pl|ps1)$/.test(program) ||
    !/(?:^|[/\\])s?bin[/\\]+(?:\.[/\\]+)*[^/\\]*$/i.test(program));

/** The name by which a program is known. */
export const baseName = (program: string): string => program.replace(/^.*[/\\]/s, "");

/** The name of a variable that says that it holds a secret, and not where one is or what gives it. */
export const isSecretName = (name: string): boolean =>
  /password|passwd|passphrase|secret|token|credentials?|(?:^|_)(?:api|access|private)?_?key(?:_id)?$|_(?:pass|pwd)$/i.test(
    name,
  ) && !/file|path|dir|helper|command|cmd|program|askpass|url|uri|host|server|name/i.test(name);

/** Variables that say where or how a program works, and that lead none to a file of its own. */
const HARMLESS = list(`
  NODE_ENV APP_ENV RAILS_ENV RACK_ENV FLASK_ENV CI TZ LANG LC_ALL NO_COLOR FORCE_COLOR PORT STAGE DATABASE_URL
  AWS_REGION AWS_DEFAULT_REGION AWS_PROFILE PGHOST PGPORT PGUSER PGDATABASE
`);

/** Whether a line may set this variable, and still run what it seems to run. */
export const isHarmlessName = (name: string): boolean => HARMLESS.has(name) || isSecretName(name);
