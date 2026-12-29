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
const HANDLE_FILES = list("cp mv ln install rsync scp tar unzip gunzip gzip curl wget");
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
/** Of the first, those that start hooks, which may change any file. */
const GIT_STARTS_HOOKS = list("commit push");

export const isKnownProgram = (name: string): boolean =>
  ONLY_READ.has(name) || HANDLE_FILES.has(name) || DO_THEIR_WORK.has(name) || name === "printf";

/** Programs that only handle files of this computer: no word of theirs is a secret. */
export const isFileTool = (name: string): boolean =>
  ONLY_READ.has(name) ||
  /^(?:printf|cp|mv|ln|install|tar|unzip|gunzip|gzip|zip|sort|rg)$/.test(name);

/** Their plain words name files, branches or databases: `NAME=value` among them is no secret. */
export const namesThings = (name: string): boolean =>
  HANDLE_FILES.has(name) || name === "git" || MYSQL.test(name) || POSTGRES.test(name);

/** Whether git is asked for something that one knows, with nothing but a folder in front of it. */
export const isKnownGit = (args: readonly string[]): boolean => {
  const command = gitCommand(args);
  return GIT_KEEPS.has(command) || GIT_CHANGES.has(command) || command === "--version";
};

const gitCommand = (args: readonly string[]): string => args[args[0] === "-C" ? 2 : 0] ?? "";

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

/**
 * Are all files surely as they were, once this program has run? One that is not in here may have built, brought or
 * replaced what a later command of the line runs.
 */
export const keepsFiles = (name: string, args: readonly string[]): boolean =>
  name === "git"
    ? GIT_KEEPS.has(gitCommand(args)) &&
      !GIT_STARTS_HOOKS.has(gitCommand(args)) &&
      !args.some((arg) => arg.startsWith("--output"))
    : name === "printf" || (ONLY_READ.has(name) && !/^(?:rm|uniq)$/.test(name));

/** An option that sends a program to a folder, with the folder in it or behind it. */
const FOLDER_OPTION =
  /^(?:-C|--?(?:cwd|chdir|directory|prefix|dir|work-tree|project-directory|working-directory|workdir)(?:=.*)?)$/s;

/** May it look for the files that its words name in another folder than the one that is followed here? */
export function looksElsewhere(name: string, args: readonly string[]): boolean {
  if (args.some((arg) => /^-C./s.test(arg) || (name === "make" && /^-[A-Za-z]+C/.test(arg))))
    return true;
  if (args.filter((arg) => FOLDER_OPTION.test(arg)).length > 1) return true;
  if (name === "npx") return /^-(?!y$|-yes$)/.test(args[0] ?? "");
  if (!/^(?:npm|pnpm|yarn|bun)$/.test(name)) return false;
  // With an option in front, such as one that picks a package, it may start in the folder of that one.
  const at = args.findIndex((arg) => /^(?:exec|dlx|x)$/.test(arg));
  if (at === -1) return false;
  const end = args.indexOf("--");
  const own = name === "npm" ? args.slice(0, end === -1 ? undefined : end) : args.slice(0, at + 2);
  return at > 0 || own.some((arg) => /^-(?!-$)/.test(arg));
}

/** Options and words of a program that surely name a file in the folder where it starts. What is missing is not named. */
export function filesOf(name: string, args: readonly string[]): readonly string[] {
  if (args.some((arg) => FOLDER_OPTION.test(arg))) return [];
  const behind = (option: RegExp) => args.filter((_, i) => option.test(args[i - 1] ?? ""));
  const [first = ""] = args;
  switch (name) {
    // A file may send the program to another folder, where it looks for the next one.
    case "psql":
      return behind(/^(?:-f|--file)$/).slice(0, 1);
    case "make":
      return behind(/^(?:-f|--file|--makefile)$/).slice(0, 1);
    case "rake":
      return behind(/^(?:-f|--rakefile)$/).slice(0, 1);
    case "helm":
      return /^(?:upgrade|install|template)$/.test(first) ? behind(/^(?:-f|--values)$/) : [];
    case "kubectl":
      return /^(?:apply|create|delete|replace|diff)$/.test(first)
        ? behind(/^(?:-f|--filename)$/)
        : [];
    case "docker": {
      const files: string[] = [];
      // Behind the word that says what to do, `-f` may be an option of a program in a container.
      for (let at = 1; first === "compose" && /^(?:-f|--file)$/.test(args[at] ?? ""); at += 2)
        files.push(args[at + 1] ?? "");
      return files;
    }
    default:
      return [];
  }
}

const PASSWORD = /^--password$/;
const TOKEN = /^--token$/;
const MYSQL = /^(?:mysql[a-z]*|mariadb(?:-[a-z]+)?)$/;
const POSTGRES = /^(?:psql|pg_[a-z]+|createdb|dropdb|createuser|dropuser|vacuumdb|reindexdb)$/;

/** Options that take a secret as their value, by the program. Whoever adds one has to be sure of both. */
const SECRET_OPTIONS: readonly {
  readonly program: RegExp;
  readonly option: RegExp;
  /** Only as `--option=value`: without the `=`, what follows is no value. */
  readonly isJoined?: boolean;
  /** Only when the program does the work itself, and hands these words to no other. */
  readonly when?: (args: readonly string[]) => boolean;
}[] = [
  { program: MYSQL, option: PASSWORD, isJoined: true },
  { program: /^(?:docker|podman)$/, option: PASSWORD, when: ([first]) => first === "login" },
  {
    program: /^kubectl$/,
    option: /^--(?:token|password)$/,
    when: (args) =>
      args.some((arg) => /^(?:get|describe|apply|create|delete|rollout|scale|logs)$/.test(arg)) &&
      !args.some((arg) => /^(?:--|exec|run|debug)$/.test(arg)),
  },
  { program: /^helm$/, option: /^--(?:password|kube-token)$/ },
  { program: /^vercel$/, option: TOKEN },
  { program: /^cargo$/, option: TOKEN, when: ([first]) => /^(?:publish|yank)$/.test(first ?? "") },
  { program: /^(?:fly|flyctl)$/, option: /^--access-token$/, when: (args) => !args.includes("--") },
  { program: /^wget$/, option: /^--(?:http-|ftp-)?password$/ },
];

/** Is the word at `at` surely the value of an option for a secret, or does it hold one behind its `=`? */
export function holdsSecret(name: string, args: readonly string[], at: number): boolean {
  const text = args[at] ?? "";
  const joined = /^(--?[^=]+)=/.exec(text)?.[1];
  return SECRET_OPTIONS.some(
    ({ program, option, isJoined, when }) =>
      program.test(name) &&
      (joined === undefined
        ? isJoined !== true && !text.startsWith("-") && option.test(args[at - 1] ?? "")
        : option.test(joined)) &&
      when?.(args) !== false,
  );
}

/** Is it a switch in spite of its name, so that the word behind it is something else, such as the database? */
export const isPasswordSwitch = (name: string, option: string): boolean =>
  PASSWORD.test(option) && (MYSQL.test(name) || POSTGRES.test(name));

/** `./deploy.sh`, `/srv/app/deploy`: a script of one's own. A program in a `bin` folder is known by its name, or not. */
export const isOwnScript = (program: string): boolean =>
  /[/\\]/.test(program) &&
  (/\.(?:sh|bash|zsh|py|rb|js|mjs|cjs|ts|php|pl|ps1)$/.test(program) ||
    !/(?:^|[/\\])s?bin[/\\]+(?:\.[/\\]+)*[^/\\]*$/i.test(program));

/** A shell or a program that runs scripts, by a path of its own: it does more than its file says. */
export const isRunner = (program: string): boolean => {
  const name = baseName(program).replace(/[\d.]+$/, "");
  return PLAIN_SHELLS.has(name) || SCRIPT_RUNNERS.has(name);
};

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
