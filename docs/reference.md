# Beepy CLI reference

Every detail behind the short [README](../README.md). For the options of one command, run `beepy <command> --help`.

Beepy sends posts and asks to you and your team in the Beepy mobile app. It is not a push-notification service or SDK for your own app: it cannot reach your app's users. To reach your app's own users, with their consent, there is [Beepy Connect](https://docs.beepy.io/connect).

- [Words used here](#words-used-here)
- [Install](#install)
- [Signing in](#signing-in)
- [Profiles](#profiles)
- [Channels](#channels)
- [Sending a post](#sending-a-post)
- [Asking and waiting](#asking-and-waiting)
- [Wrapping a command with run](#wrapping-a-command-with-run)
- [MCP server for AI agents: beepy mcp](#mcp-server-for-ai-agents-beepy-mcp)
- [Coding agents: beepy agent setup](#coding-agents-beepy-agent-setup)
- [Approving what Claude Code runs: beepy agent hook](#approving-what-claude-code-runs-beepy-agent-hook)
- [Shell completion](#shell-completion)
- [Quiet and debug](#quiet-and-debug)
- [Proxy](#proxy)
- [Dry run](#dry-run)
- [JSON output](#json-output)
- [Environment](#environment)
- [Colors](#colors)
- [Exit codes](#exit-codes)
- [Update](#update)
- [Uninstall](#uninstall)
- [Privacy](#privacy)

## Words used here

| Word      | Meaning                                                                                |
| --------- | -------------------------------------------------------------------------------------- |
| post      | One notification sent to a channel                                                     |
| ask       | A question you send; a person answers it on the phone                                  |
| answer    | The reply to an ask: an option (Approve, Deny, your own options) or a short text       |
| run       | A command wrapped with `beepy run`; Beepy shows a card when it starts and when it ends |
| channel   | Where posts go; the people who receive a channel get its notifications                 |
| workspace | Owns channels and members; one person alone is still a workspace                       |
| API key   | The key that sends; it reaches a list of channels                                      |
| profile   | CLI only: one stored API key on this computer with its workspace, under a local name   |
| test key  | An API key in test mode: everything is checked, nothing is delivered                   |

## Install

The package is `@beepyio/cli`. The npm package named `beepy` belongs to someone else: do not install it.

| Method                             | Command                                        | Needs          |
| ---------------------------------- | ---------------------------------------------- | -------------- |
| npm (macOS, Linux, Windows)        | `npm install -g @beepyio/cli`                  | Node.js 22.12+ |
| No install                         | `npx @beepyio/cli send "Hello"`                | Node.js 22.12+ |
| Homebrew                           | `brew install beepyio/tap/beepy`               | Homebrew       |
| Single-file program (macOS, Linux) | `curl -fsSL https://beepy.io/install.sh \| sh` | no Node.js     |

The install script:

- puts the `beepy` program in `~/.local/bin`, without `sudo`;
- checks the program's SHA-256 against the release's `SHA256SUMS` before installing it;
- also checks its [build provenance](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations) when the GitHub CLI (`gh`) is there and signed in, and installs nothing when GitHub does not confirm it. Without `gh` it says that this check was left out;
- takes `BEEPY_VERSION=1.2.3` to pick a version (anything that is not a version is refused) and `BEEPY_INSTALL_DIR` to pick another folder.

To read the script first: download it, read it, then run it.

Programs are built for macOS (Apple silicon, Intel) and Linux (x64, arm64, glibc). On Alpine and other musl systems, and on Windows, use npm.

Every release ships SHA-256 checksums (`SHA256SUMS` on the GitHub release).

## Signing in

There are two ways to give the CLI an API key.

### With the browser: `beepy login`

1. `beepy login` opens the browser and prints a matching code.
2. The consent page in the browser shows the same code. Approve only if the codes match.
3. The CLI receives an API key and keeps it on this computer.

`--no-browser` prints the address instead of opening the browser. `--new-channel <name>` suggests a name for a new channel on the consent page.

Where the key is kept:

| System               | Place                                                                                                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS                | the macOS Keychain                                                                                                                                                               |
| Linux                | the Secret Service keyring (`secret-tool`)                                                                                                                                       |
| Windows              | the Windows Credential Manager (a generic credential named `beepy-cli:…`, kept on this computer only)                                                                            |
| Other, or no keyring | a file only you can read: `~/.config/beepy/credentials.json`; on Windows `%APPDATA%\beepy\credentials.json`, made owner-only with `icacls` (beepy stores no key when that fails) |

When the macOS Keychain does not take the key within 10 seconds (it is locked, or waits for a person, as over SSH), beepy prints one line and keeps the key in `credentials.json` (file mode 600) instead. A `credentials.json` that others can read (copied in by hand) is set back to mode 600 before beepy uses it.

On Windows, a key that an older beepy kept in the file moves into the Credential Manager the first time it is used. `beepy whoami` and `beepy status` show where the key in use is stored.

`beepy login` again, when you are already signed in, only checks the key in use. `beepy logout` revokes the key that `beepy login` made and removes it from this computer; `beepy logout --all` signs out of every profile of the API address in use. When Beepy cannot be told, the key stays on this computer and the command exits 1, as the key may still work: run it again. The `beepy mcp` connection of a profile you sign out of ends with it, on the server and on this computer (with `--all`: every connection).

`beepy login` needs a browser on this computer. It fails in CI (when `CI` is set).

### With a key from the web dashboard

For servers, CI and AI agents:

- set `BEEPY_API_KEY`, or
- store the key once: `beepy login --with-key < key.txt` (the key is read from stdin, never from an argument).

`BEEPY_API_KEY` always wins over a stored key and over every profile. `beepy logout` removes a key stored with `--with-key` from this computer but does not revoke it; revoke it in the web dashboard. A `BEEPY_API_KEY` that is not a Beepy API key (a line break in it, two values, another service's secret) is refused before anything is sent, and is never shown.

The CLI never prints a key in full, only its prefix and last four characters.

### Checking

- `beepy whoami` shows the profile, account, workspace, key, channels, default channel and mode (live or test) in use.
- `beepy status` checks the connection to the Beepy API and the key in use.

## Profiles

Each workspace you sign in to is a **profile**: one stored key with a local name.

| Command                             | What it does                                                             |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `beepy profiles`                    | List the profiles on this computer (no network)                          |
| `beepy profiles list --check`       | Also ask the API whether each key still works                            |
| `beepy profiles use <name>`         | Use this profile from now on                                             |
| `beepy profiles rename <old> <new>` | Rename a profile; the key stays where it is                              |
| `beepy profiles remove <name>`      | Sign out of one profile: revoke the key `beepy login` made and remove it |

Which profile a command uses, first match wins:

1. `BEEPY_API_KEY` is set: no profile is used; `--profile` and `BEEPY_PROFILE` are ignored with a warning.
2. `--profile <name>`
3. `BEEPY_PROFILE`
4. the profile chosen with `beepy profiles use` (or the only profile)

To use one profile per folder, set `BEEPY_PROFILE` there, for example with direnv: `echo 'export BEEPY_PROFILE=hugsy' >> .envrc`.

### Adding a profile or a new key: `beepy login --new`

`beepy login --new` always opens the browser. The workspace you approve decides what happens:

| You approve…                           | Result                                                                                                                                                     |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a workspace that already has a profile | That profile gets the new key. The old key is revoked if `beepy login` made it. The profile's default channel stays, unless the new key does not reach it. |
| any other workspace                    | A new profile, named after the workspace, and used from now on.                                                                                            |

With `--profile <name> --new`:

| `<name>` is…        | Result                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| an existing profile | That profile gets a new key. You must approve the same workspace; another one is refused, nothing changes, and the new key is revoked. |
| a new name          | A new profile with that name, not put in use. If the workspace already has a profile, that profile gets the key instead.               |

Every other profile keeps its key.

## Channels

- `beepy channels` lists the channels the key in use reaches.
- `beepy channels default <channel>` keeps a default channel for the profile, on this computer only. The key itself does not change.
- `beepy channels default` shows the default in use; `beepy channels default --clear` forgets it.

Which channel `send`, `ask` and `run` use, first match wins:

1. `--channel <channel>`
2. `BEEPY_CHANNEL`
3. the profile's default on this computer
4. the key's own default channel (set in the web dashboard or at sign-in)
5. the key's only channel, when it reaches exactly one

If none applies, the command stops with exit code 64 and asks for `--channel`. Two channels with the same name: pass the ID. With `BEEPY_API_KEY` there is no profile, so use `BEEPY_CHANNEL` instead of `beepy channels default`.

## Sending a post

```sh
beepy send "Backup done"
beepy send "Deploy finished" "web is live" --tone success
printf "Backup done\n12 GB" | beepy send
df -h | beepy send "Disk report" --body - --channel Ops
beepy send "Build failed" --body @build.log --body-type log
```

**Title and text.** The first argument is the title (up to 200 characters), the second the text under it (up to 1000). Without a title argument, the post comes from stdin: the first line is the title, the rest is the text.

**stdin.** With a title argument, stdin is read only for `--body -`. So a pipe that nobody closes never keeps the CLI waiting. stdin is never read from a terminal. Inside a `while read` loop, give a title.

**Options.**

| Option                    | Use                                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `--channel <channel>`     | The channel (see [Channels](#channels))                                                                          |
| `--priority <level>`      | How the push arrives: `low` (silent), `normal`, `urgent`                                                         |
| `--tone <tone>`           | What the post means, shown as an icon and a color: `neutral`, `info`, `success`, `warning`, `error`              |
| `--tag <tag>`             | A label; repeat for more, up to 5 (more exits 64 before anything is sent)                                        |
| `--url <url>`             | The link the post opens (https only)                                                                             |
| `--event <label>`         | A free label for the kind of event, such as `deploy.finished`                                                    |
| `--collapse-key <key>`    | Update the open post with this key instead of sending a new one                                                  |
| `--expires-in <duration>` | How long the push may still be delivered: `90s`, `30m`, `4h`, `7d`                                               |
| `--body <source>`         | Data shown in the post's viewer: `-` for stdin, `@file`, or the value itself (by plan, at most 256 KB)           |
| `--body-type <type>`      | How the viewer shows the body: `text`, `json`, `xml`, `form`, `log`. Default: `json` when it parses, else `text` |
| `--idempotency-key <key>` | Your own key, so a repeated run does not send twice (kept 24 hours)                                              |
| `--dry-run`               | See [Dry run](#dry-run)                                                                                          |

**Result.** `beepy send` prints where the post went and its ID. `beepy resolve <post-id>` marks that post as resolved. With `--json`, both print the API's response as it is.

**No double sends.**

- The same post (same title, text and options) sent again to the same channel with the same key within a minute is not sent again. The CLI prints `Not sent again` with the reason and exits 0. To send it anyway, wait a minute or change the title or text.
- Every send carries an idempotency key. When the API cannot be reached or is busy, the CLI tries up to 3 times in all with the same key, so a retry never sends a second post.
- `--idempotency-key <key>` reuses your own key across runs, for example in a CI job that is re-run. This is for `send`: with `ask`, a used key brings back the old ask with its old answer, so every decision needs a new key ([The same key again](#the-same-key-again)).

**Test key.** With a test key the CLI prints `Test key: nothing is delivered.`

## Asking and waiting

```sh
beepy ask --confirm "Deploy web@main to prod?" && ./deploy.sh
env=$(beepy ask "Deploy where?" --option stg=Staging --option prod=Prod --wait)
beepy ask "Anything to add to the release notes?" --allow-text --wait=1h
git log --oneline -5 | beepy ask "Ship these?" --confirm --body - --wait=30m
```

`beepy ask` sends one question to the Beepy mobile app. The question is always the first argument; text under it is the second. `--body` adds more text (`-` for stdin, `@file`, or the value); it counts toward the 1,000 characters of the text. stdin is read only for `--body -` and `--data -`, never to find a missing question.

### Kinds of answer

An ask takes exactly one of these:

| Option                        | The person sees                       | Notes                                             |
| ----------------------------- | ------------------------------------- | ------------------------------------------------- |
| `--confirm`                   | two buttons, **Approve** and **Deny** | cannot be mixed with `--option` or `--allow-text` |
| `--option key=Label` (2 to 4) | one button per option                 | add `--allow-text` to also allow a short text     |
| `--allow-text` alone          | a text field                          | up to 280 characters                              |

### Starting the command after a yes

```bash
beepy ask --confirm "Deploy to production?" --where "api-prod · /srv/api" -- ./deploy.sh production
```

The words after `--` are the command. The ask shows them, and only an Approve starts them: once, exactly these words, without a shell.

- **The command goes behind the question, and needs `--confirm`.** Without a question in front of it, or without `--confirm`, `--` starts nothing: it only lets the question or its text start with a dash. In PowerShell write `'--'` in quotes when beepy was installed with npm, as PowerShell removes a plain `--`.
- **No shell.** `$HOME`, `*`, `|`, `&&` and `>` after `--` reach the program as they are; what your own shell replaces before that is what the ask shows. For a shell command use `-- sh -c '…'`. On Windows, `.cmd` and `.bat` files and commands such as `del` need `cmd.exe`; the CLI makes every word safe for it.
- **How the words are shown.** A plain word stands as it is, and one with a space or a sign a shell acts on in `'…'`. What one could not tell apart by eye is written out in `$'…'`: a line break as `\n`, a tab as `\t`, spaces at an end or side by side as `\x20`, and characters that are invisible, change the direction of the text or are written from right to left as `\u202e`. Two different commands never look the same, but for hidden secrets and for letters that look like others (a Cyrillic `а` and a Latin `a`).
- **Files.** The CLI reads the program and every file named in the command before it asks, and again right before it starts (SHA-256 of the content, and where a link leads).
  - The ask names these files: "Beepy only checks that these files are unchanged before the line starts: deploy.sh." [What that says, and what not](#what-beepy-understands-of-a-command)
  - When one has changed, nothing starts. The CLI asks once more for the rest of the wait; the new ask names the file and takes the place of the first one, which then shows that it no longer counts. A second change ends with exit code 1, and so does a change when less than a minute is left.
  - When one is gone or can no longer be read, nothing starts: exit code 1. A file that cannot be read before the ask stops it too, such as `sudo` on macOS, which nobody but root may read; put `sudo` inside a script of yours.
- **What this does not cover:**
  - what a script or program loads on its own: other scripts, libraries, the settings it reads, what it downloads
  - the program that runs a script (`#!/usr/bin/env python3`)
  - inside `sh -c '…'`, and behind programs that start others: whatever the CLI does not understand as a whole. The ask says so then: "Beepy cannot check a part of it." [What it understands](#what-beepy-understands-of-a-command) is a short list.
  - what is inside a folder that the command names, and environment variables
  - the time between the last check and the start: files are read one after the other, so with a very big one it can be seconds
- **stdin, stdout and stderr are the command's.** Beepy's own lines all go to stderr. `--data -` uses up stdin.
- **Exit code:** the command's own once it has started; before that beepy's, as in the table [below](#exit-codes). The two can be the same number: the command may exit 5 too. `--json` tells them apart: the last line on stderr is one JSON object with `started` (true or false), `exit_code`, `signal`, `duration_s` and `ask`. An error in front of that comes on stdout as usual, with `started: false`.
- **Ctrl-C** while the ask waits cancels it and starts nothing; while the command runs, it reaches the command. `SIGTERM` is passed on too. When a signal ends the command, beepy ends with the same signal.
- **Refused with a command** (exit code 64, nothing is sent): `--runs`, your own text and `--body`, `--no-wait`, `--idempotency-key` (each yes counts for one start), a `--wait` under 1 minute, and an `--expires-in` longer than the wait. `--dry-run` shows the request, starts nothing and exits 4.
- With a test key, `--test-answer approve` starts the command for real, although nobody was asked.

The options of the next part say more about the command. All but `--runs` work here too.

### Showing what a yes starts

```bash
beepy ask --confirm "Deploy to production?" --runs "./deploy.sh production" --where "api-prod · /srv/api" --changes "2 tables" && ./deploy.sh production
```

| Option             | The person sees                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `--runs <command>` | the command, letter for letter, up to 4,000 characters; line breaks and tabs stay                                      |
| `--where <line>`   | where it runs                                                                                                          |
| `--changes <line>` | what it changes                                                                                                        |
| `--checks <line>`  | what was checked                                                                                                       |
| `--about <line>`   | one line about it                                                                                                      |
| `--permanent`      | that it can't be undone                                                                                                |
| `--data <source>`  | a diff, JSON or text to open, up to 256 KB: `-` for stdin, `@file`, or the value; sent as it is, also without `--runs` |

- **`--runs` shows the command, it does not start it.** The shell starts what stands after `&&`, and the CLI cannot see that. So the ask says "Beepy compared no files." Write the same command there, or better [let the CLI start it](#starting-the-command-after-a-yes).
- `--where`, `--changes`, `--checks`, `--about` and `--permanent` need `--runs` or a command after `--`. Each line holds up to 185 characters. The ask marks them as yours: `Sender says: "2 tables"`, with `'` for a double quote inside. Beepy's own sentences stand in front of your line of `--about`; when all of it is longer than 200 characters, the end of yours is cut.
- With a command Beepy writes the text of the ask from these facts, so that every version of the app shows the command. Your own text and `--body` are refused (exit code 64).
- **An answer counts only for what was sent.** The CLI compares the command and what stands beside it with the ask Beepy made. If they differ, or the API cannot show a command yet, it cancels the ask and exits 1. It compares the command and the place again when the answer comes; if they differ then, it exits 1.
- **Secrets.** Plain secrets in the command and in the lines become `…` on your computer, before anything is sent, by the same shapes as in [`beepy run --tail`](#wrapping-a-command-with-run); the CLI says how many it hid in the command. A name counts as that of a secret when it ends as one does, such as `API_KEY`, `DB_PASSWORD` or `DB_PASS`, also with an environment or an age behind it (`API_KEY_PROD`, `TOKEN_V2`), and when the words behind it only say which secret it is (`DB_PASSWORD_ADMIN`, `API_KEY_STRIPE`, `API_KEYS`). When the last word says that the value is something else, such as `SECRETS_ENV`, `token_type`, `TOKEN_TTL` or `DB_PASSWORD_USER`, or the name is one like `existingSecret`, the value is shown, unless the value itself looks like a secret (16 or more letters and digits in a row, a UUID, or a long random word) or is hidden elsewhere in the command. A value with a space or a character that a shell acts on is never hidden, as the person must see all that runs. The CLI does not send such an ask: exit code 64. The same goes for a value that looks like a secret but stands where none goes, as it may be what runs or where. The CLI hides a value only in front of a program (`API_KEY=…`), behind an option for a secret (`--token …`), behind options that it knows (`curl -H`, `docker run -e`, `helm --set`, `gh secret set --body` …) and in an address (`https://user:…@host`). It refuses every other place, such as a folder, a file, or a text that `echo` writes, and also a word behind a `--password` that takes no value (`psql`, `dropdb`, `mysql`: there it is the database; put `--password` in front of another option), a variable that is used for anything but a secret, or any secret in a line that makes itself what it runs (`curl … | sh`, `$(…)` in the place of a program). Put the secret into a variable before, outside that line, or let the command read it from a file. Some values it cannot tell for certain: one behind an option that is only named like a secret (`./deploy.sh --rotate-token production`), and `API_KEY=…` as a word behind a program (`heroku config:set API_KEY=…`). A name with one more word (`DB_PASSWORD_ADMIN=…`) and a value that only itself looks like a secret (`TOKEN_TYPE=ghp_…`) are two more. It hides those too, and the ask says "Beepy cannot check a part of it.", as the hidden part may be what the command is about. A program that gets a hidden value as its argument may still run it; the CLI sees only what a shell would run. The name of a variable is no secret and stays: `--runs './x --token "$TOKEN"'`. Use single quotes there, else your shell puts the value in its place. In a command after `--`, a secret counts as plain only when the whole word is. No filter finds every secret, such as one after `-p` of a program the CLI does not know.
- A command with a character that nobody can see (a control character, a right-to-left mark, a zero-width space), or with a blank that looks like a space and is none (a no-break space), is refused with exit code 64. The error names the character.

#### What beepy understands of a command

[`-- <command>`](#starting-the-command-after-a-yes) and [`beepy agent hook`](#approving-what-claude-code-runs-beepy-agent-hook) compare the files that a command names, and the ask says how far that goes.

**"Beepy only checks that these files are unchanged before the line starts: deploy.sh, app/seed.js."** These files were read before the ask, and nothing starts when one of them has changed by the time they are read again after the yes.

- **It does not say which file runs.** The CLI reads every file that a word of the command may name, from every folder that the command may go to. For `mkdir release && cd release; ./deploy.sh` that is `deploy.sh` and `release/deploy.sh`, whichever of them the shell starts.
- **A file that is not in the sentence was not compared.** When there are too many, or a name cannot be shown, the sentence says how many more there are.
- **It is about files on this computer, before the line starts.** What an earlier command of the line fetches or builds comes later, and a file of the same name in a container or behind `ssh` is another file.
- Programs that the CLI finds on the `PATH` (`git`, `node`) are compared too, but not named.

**"Beepy compared no files."** The command names none that is there. `npm run deploy`, `make deploy` or `npx tool` alone are such commands: what they start stands in their own settings (`package.json`, `Makefile`), which the CLI does not read.

**"Beepy cannot check a part of it."** There may be more to the command than the CLI can tell, and you decide. This note is missing only when all of this holds:

- The line is plain words, joined by `&&`, `;` or line breaks. `>`, `>>`, `<` with the name of a file and `2>&1` may stand in it. A pipe, `||`, a loop, `if`, `$(…)`, a pattern (`*.sh`) or a here-document brings the note.
- Every program is one that the CLI knows (`git`, `npm`, `docker`, `curl` …), a script given by its path (`./deploy.sh`), or a script behind `sh`, `bash`, `node`, `python3` and the like. `sh -c '…'` is read by the same rules. Programs that start what they find or are given (`find`, `xargs`, `eval`, `awk`) and those that the CLI does not know bring the note.
- Every script is there, under the name that the line gives it: `node scripts/deploy` brings the note, as `node` starts `scripts/deploy.js`.
- `cd` goes to one folder that is there and is no link, and no program is sent to a folder that the CLI does not follow (`pnpm --filter api exec ./deploy.sh`).
- A variable stands only where a script or `echo` takes a word, or where a secret goes, in double quotes: `-H "Authorization: Bearer $TOKEN"`.
- Only variables that change nothing of what runs are set, such as `API_KEY` or `NODE_ENV`, not `PATH` or `HOME`.
- No script or file is used after a command that may have made or replaced it. That is every command but those that only read (`ls`, `cat`, `git status` …): `git pull && ./deploy.sh`, `npm run build && node dist/deploy.js` and `./build.sh && ./deploy.sh` bring the note.
- All that is hidden is [surely a secret](#showing-what-a-yes-starts).
- There is no SQL in it that the CLI recognizes, as in `psql -c "…"`. It does not recognize all SQL.

So the note does not say that something is wrong. It says that a yes covers more than the CLI could compare.

### Waiting

- **`--confirm` always waits**, 10 minutes unless `--wait` says otherwise, and exits 0 only on Approve. So `beepy ask --confirm "Deploy?" && ./deploy.sh` deploys only when someone approves.
- **`--confirm --no-wait`:** the CLI prints the ask ID and exits 4 (the ask is open), never 0. Read the answer later in Beepy.
- **`--option` or `--allow-text` without `--wait`** (or with `--no-wait`): the CLI prints the ask ID and exits 0. It does not return the answer.
- **With `--wait`:** the CLI waits for the answer, 10 minutes by default. Set another time with `--wait=30m` (1 second to 7 days). Write the value with `=`, or put `--wait` after the question.
- In a terminal the CLI shows the time left. In CI it prints one line at the start and one line a minute, so a quiet job is not stopped for silence.
- **Ctrl-C stops waiting and cancels the ask** (exit code 130), so nobody can answer it anymore. The exit code is 130 whatever became of the ask, also when an Approve came first or in the same moment. That holds until beepy has ended: after that the Approve stands, and your shell may have started what follows. On Windows and in the single-file program, a Ctrl-C in the very instant in which beepy stops waiting, a fraction of a millisecond, can still be lost. The CLI gives the cancel 3 seconds; when it fails, it says that the ask may still be open. A second Ctrl-C ends the CLI at once. An ask with an `--expires-in` longer than the wait stays open, as you asked.
- `SIGTERM` ends the CLI at once, without a cancel: the ask stays open in Beepy until its time is over, but a later answer starts nothing.
- `--wait` is how long the CLI waits. `--expires-in` is how long the ask stays open in Beepy (from 1 minute up to your plan's limit, at most 7 days).
- **Without `--expires-in` the ask ends when the wait ends** (exit code 2), so nobody can approve it after the command has stopped waiting. It stays open at least 1 minute, also when `--wait` is shorter, and at most 1 hour: for a longer wait give both, such as `--wait=4h --expires-in=4h`. With `--no-wait`, or without `--wait`, it stays open 1 hour.
- **When the wait ends first** (exit code 4), because `--expires-in` is longer than `--wait` or `--wait` is under a minute, the ask stays open in Beepy, but a later answer starts nothing. The CLI says so, with `--json` on stderr; the ask in `--json` then has `status: "pending"`.

### Reading the answer

| Ask                                | stdout with `--wait`                         | Exit code                                         |
| ---------------------------------- | -------------------------------------------- | ------------------------------------------------- |
| `--confirm`                        | a result line                                | 0 only on Approve, 5 on Deny or any other answer  |
| `--option` and / or `--allow-text` | only the answer: the option key, or the text | 0 only on an answer the question allows           |
| any                                |                                              | 2 expired · 3 canceled · 4 wait ended, still open |

Anything else exits 1 and is never taken for an answer: an ask that ended with a status this version of the CLI does not know, one that counts as answered without an answer in it or with one the question does not allow (another option, an empty text, a text without `--allow-text`), a reply that is not about this ask, or an ask that no longer shows what `--runs` and `--where` sent.

When a stand-in answers for the person asked, their answer counts like any other: `--confirm` exits 0 on their Approve too. The result line then says `(stand-in)`, and the ask in `--json` has `answer.answered_as: "stand_in"`.

When the wait fails after the ask was sent (exit code 1), the error names the ask, as it may still be open in Beepy; with `--json` the error holds its ID as `ask_id`. The last read, when the time of `--wait` is over, takes at most 10 seconds.

All other lines go to stderr, so `answer=$(beepy ask … --wait)` holds only the answer. With `--json`, stdout holds the ask as the API sent it last, answer included.

### Other options

`--kind` (what the ask is about: one short word of `a-z 0-9 _`, up to 32, such as `deploy`, `delete`, `spend` or `access`; default `other`), `--ref <id>` (your own ID, sent back with the ask), `--channel`, `--priority`, `--tone`, `--tag`, `--url`, `--idempotency-key` and `--dry-run` work as in [Sending a post](#sending-a-post). Running again with the same `--idempotency-key` does not send a second ask: it brings back the old one with its old answer, so use a new key for every decision.

### The same key again

A key brings back its ask for 24 hours: the one that was sent, as it is now. So give each thing you ask about its own key, such as one with the number of the run **and** of the attempt.

- **Still open:** the CLI waits for its answer as usual.
- **Already answered:** `--confirm` does not take that answer, Approve or Deny, as it may have been given to an earlier run. It exits 1, says who answered and when, and asks for a new key. With `--json` it prints an error with the code `ask_already_answered`, a `detail` that asks for a new key, `ask_id`, and the ask under `ask`. An `--option` or `--allow-text` ask with `--wait` does give that answer again.
- **Expired or canceled:** exit code 2 or 3 again. To ask again, use a new key.
- **Another question, text, option, `--wait` or `--expires-in` with the same key:** the API refuses it (`idempotency_key_reused`, exit code 1), as `--wait` also sets how long the ask stays open.

The same holds when the CLI's first try fails and it sends the ask again by itself. If the ask is still open then, the CLI waits for its answer as usual. If it is already answered, `--confirm` does not take that answer, even when somebody gave it in the seconds between the two tries: the CLI cannot tell it from an old one for certain. Without `--idempotency-key` every run has a key of its own, so there is no old answer, and an Approve given in those seconds counts.

### Test keys and plans

- With a test key nobody is asked and the CLI prints `TEST`. Without `--test-answer` nobody answers, and the ask expires. `--test-answer <option key or text>` makes Beepy answer, so a pipeline can test both ways (for `--confirm`: `approve` or `deny`).
- Asks need a paid plan (Pro or higher).

## Wrapping a command with run

```sh
beepy run -- npm run deploy
beepy run --title "Nightly backup" --tail 20 -- ./backup.sh
beepy run --channel Deploys -- terraform apply -auto-approve
```

`beepy run -- <command> [args…]` posts a card when the command starts, runs the command, and ends the card with **succeeded**, **failed** or **canceled**. Runs need a paid plan (Pro or higher).

**Exit code.** `beepy run` always exits with the command's own exit code. If the command cannot start, the code is 127 (not found) or 126 (not runnable), as in a shell.

**Finding the command.** A bare name (`npm`, `terraform`) is looked up in `PATH`, as a shell does. On Windows the current folder is never searched (cmd.exe would search it first, so a cloned repository could slip in its own `npm.cmd`), as with `NoDefaultCurrentDirectoryInExePath`, and relative `PATH` entries are skipped; write `.\deploy` for a program in the current folder.

**A Beepy problem never breaks your command.** Not signed in, API not reachable, key refused: the CLI prints one warning and runs the command anyway. `--strict` makes a command that succeeded exit 1 in that case.

**Output.** The command's input and output are left untouched. beepy's own lines go to stderr and start with a symbol: `›` when the command starts, `✓` when it succeeded, `✗` when it failed, `!` for a warning (`>`, `+`, `x`, `!` where the terminal cannot show them).

**What is sent.**

- Nothing from the command's output, unless you pass `--tail <N>`. Then the last N lines (1 to 1000) go into the end post, without color codes, with Beepy keys shown as prefix and last 4 characters, and with well-known secret shapes replaced by `…`: private key blocks, values named like secrets (`DB_PASSWORD=…`, `--token …`, `"token": "…"`, `?api_key=…`), passwords in URLs, after `mysql -p` and in `curl -u name:…`, `Bearer` and `Basic` values, and tokens from AWS (`AKIA…`), GitHub, GitLab, Slack, Stripe, npm, Google, OpenAI and Anthropic, and JWTs. This is a best effort, not a guarantee: logs can hold secrets of other shapes, so use `--tail` only where that is safe. With `--tail` the output passes through a pipe, so some programs drop their colors.
- The card's title: the program and up to two plain subcommand words (`npm run deploy`, `terraform apply`). Options and values are never used, because they often hold tokens. `--title` sets your own title.

**Signals.** Ctrl-C and `SIGTERM` reach the command. A command stopped that way ends the card as canceled, and beepy ends with the same signal, so the calling shell or script stops too. If beepy itself is killed, Beepy marks the card stale after a while without news. During a long command the CLI updates the card every 5 minutes to keep it alive.

**Options.** `--channel`, `--priority` and `--url` work as in `send`. `--run-key <key>` names the run (1 to 128 of `A-Z a-z 0-9 . _ : / -`, not shaped like a UUID): a run that is still running with the same key is continued instead of starting a second card. By default every call gets its own key.

**JSON.** With `--json`, beepy prints one JSON object per event on stderr (`started`, then `finished`, `failed` or `cancelled`) and leaves stdout to the command.

**Test key.** The card is marked `TEST` and nothing is delivered.

## MCP server for AI agents: `beepy mcp`

`beepy mcp` runs a local MCP server on stdin and stdout for an AI agent (any MCP client that starts a stdio server). It passes every message to the hosted Beepy MCP server (`https://mcp.beepy.io/mcp`) and every response back unchanged: the agent sees Beepy's own tools, prompts and resources.

Add it to your agent as a stdio server with the command `beepy mcp`. For example, in a JSON MCP config:

```json
{ "mcpServers": { "beepy": { "command": "beepy", "args": ["mcp"] } } }
```

- **Consent, no key.** The first time the agent connects, `beepy mcp` opens your browser on Beepy's consent page (OAuth with PKCE, like `beepy login`). The page names the agent (for example `claude-code (beepy mcp)`); approve the connection there. `--no-browser` prints the address on stderr instead of opening it. Then `beepy mcp` says on stderr who approved it, for which workspace: `connected as <e-mail> · <workspace>`. If that is not you, run `beepy mcp --disconnect`.
- **Kept and reused.** The connection's tokens are kept in the OS keychain (Keychain on macOS, Secret Service on Linux, Credential Manager on Windows; an owner-only file when there is none) and refreshed on their own. Later runs need no browser.
- **For whom the agent acts.** Every start says it on stderr: `beepy mcp: the agent acts for <e-mail> · <workspace>`. If the profile was signed in to another account or workspace since you approved the connection, `beepy mcp` refuses every call until you run `beepy mcp --disconnect`; the next start then asks for a fresh consent.
- **Disconnect.** `beepy mcp --disconnect` ends the profile's connection on the server, removes its tokens and record from this computer, then stops; `--json` prints `{"status":"disconnected"|"not_connected","profile","mcp_host","revoked"}`. `revoked` is `false` when the server could not be told: the connection is gone from this computer, and you end it in the web dashboard. `beepy logout` and `beepy profiles remove` do the same for the profile they sign out (`mcp_connections` in their `--json`). A `beepy mcp` that is still running stops acting for you.
- **Revoked or expired.** Revoke the connection in the web dashboard. The next time the agent calls, `beepy mcp` says so on stderr and opens a fresh consent. If a consent is denied or not given within 10 minutes, every call returns a "not connected" error until `beepy mcp` starts again (it never opens tabs in a loop).
- **Profiles.** `--profile <name>` (or `BEEPY_PROFILE`) keeps a separate connection under that name, so two agents or two workspaces can each have their own. Without it, the active profile's name is used, else `default`. `beepy mcp` does not need `beepy login`.
- **No browser.** In CI (when `CI` is set) `beepy mcp` cannot ask for consent. A tool that cannot open a browser uses an API key with `beepy ask` and `beepy send` instead.
- **At most 8 calls at a time.** `beepy mcp` sends up to 8 messages to the hosted server at once; it reads the next message from the agent when one of them has its response.
- **Errors.** When the hosted server cannot respond to a call itself, the agent gets a JSON-RPC error: `-32001` not connected, `-32002` too many calls (`data.retry_after_s`), `-32003` the server could not be reached, `-32600` a message the server did not take, `-32603` any other server failure (`data.status`). stderr carries one short line per event and never a token.
- `BEEPY_MCP_URL` points `beepy mcp` at another MCP address (`https://` only; `http://` for `localhost`).

## Coding agents: `beepy agent setup`

`beepy agent setup` installs the Beepy skill (how to send posts and asks, from the docs site's `/SKILL.md`) where a coding agent reads it. The skill ships inside the CLI and matches its version; nothing is downloaded. With `--mcp` it also adds `beepy mcp` (above) to the agent's MCP settings.

```bash
beepy agent setup                     # the agent found in this folder
beepy agent setup --agent all --mcp   # Claude Code, Cursor and Codex, with MCP
beepy agent setup --scope user        # your home folder: every project
beepy agent setup --dry-run           # show the changes, write nothing
beepy agent status                    # what is installed, and if it is up to date
beepy agent remove                    # take it out again (--dry-run shows what goes)
```

| Agent (`--agent`) | Skill (`--scope project` / `user`)                                         | MCP (`--mcp`)                                 |
| ----------------- | -------------------------------------------------------------------------- | --------------------------------------------- |
| `claude-code`     | `.claude/skills/beepy/SKILL.md` / `~/.claude/skills/beepy/SKILL.md`        | `.mcp.json` / `~/.claude.json`                |
| `cursor`          | `.cursor/rules/beepy.mdc` / not supported (Cursor keeps user rules itself) | `.cursor/mcp.json` / `~/.cursor/mcp.json`     |
| `codex`           | a marked section of `AGENTS.md` / `~/.codex/AGENTS.md`                     | `.codex/config.toml` / `~/.codex/config.toml` |

- **Which agent.** `--agent auto` (the default) looks for `.claude/`, `CLAUDE.md` or `.mcp.json` (Claude Code), `.cursor/` (Cursor), `AGENTS.md` or `.codex/` (Codex) in the current folder, or in the home folder with `--scope user`. When none is found, it exits 64 and asks for `--agent`. `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are followed.
- **Only its own part.** The skill file and the Cursor rule carry a "Managed by beepy agent setup" line; `AGENTS.md` and `config.toml` get a block between `beepy:start` and `beepy:end`. A re-run rewrites only that part and keeps everything else; when nothing changed it writes nothing. The MCP entry is the `beepy` server under `mcpServers`; other servers and settings are kept.
- **Not its own.** A skill file or a `beepy` MCP entry that beepy did not write is left alone and the command exits 1; `--force` replaces it. A `mcp_servers.beepy` table in `config.toml` that beepy did not write is never changed. A file that cannot be read (bad JSON, a `beepy:start` without its end) is left alone and the command exits 1.
- **No links in the project.** With `--scope project`, a file or a folder on the way to it (`AGENTS.md`, `.codex/`, `.claude/` …) that is a symbolic link is left alone, never read or written (`symlink`), and the command exits 1: a cloned repository cannot point setup at a file outside it. The same holds for `remove`. In your home folder (`--scope user`) links are followed, as dotfile managers use them.
- **No key.** Nothing secret is written: the skill tells the agent to read `BEEPY_API_KEY`, and `beepy mcp` signs in with a consent in your browser. Restart the agent after `--mcp` so it reads its MCP settings.
- **Status.** `beepy agent status` shows each part as up to date, older (written by an older beepy-cli; run `beepy agent setup` again), changed by hand, not set up, or not written by beepy. `--json` on both commands prints one object (`changes` or `parts`, each with `agent`, `part`, `path` and `action` or `state`).
- **Remove.** `beepy agent remove` (same `--agent`, `--scope` and `--dry-run`) takes out only what setup wrote: the marked skill file or Cursor rule, the `beepy:start` … `beepy:end` block, and the `beepy` MCP entry when it is the one setup writes. A file left empty is deleted; everything else stays byte for byte. A file or entry beepy did not write is left alone; a block without its end exits 1. `--json` prints `changes` with `action` (`remove`, `absent`, `not_managed`, `unreadable`, `unsupported`, `symlink`) and `file_deleted`.

## Approving what Claude Code runs: `beepy agent hook`

`beepy agent hook` is a [hook](https://code.claude.com/docs/en/hooks) for Claude Code. Before Claude Code runs a shell command that matters, Beepy shows you the command on your phone. An Approve lets exactly that command run; nothing else does.

Add it to `.claude/settings.json` in a project, or to `~/.claude/settings.json` for all of them:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "beepy agent hook",
            "if": "Bash(git push *)",
            "timeout": 600,
            "onFailure": "block"
          }
        ]
      }
    ]
  }
}
```

- **`if` picks the commands that matter**, one rule for each entry under the inner `hooks`: for a second rule, copy the entry. Without `if`, every shell command asks. Claude Code calls this filter a best effort; for a command that must never run, add a `deny` rule to its permissions too.
- **Keep `onFailure`.** Without it, Claude Code goes on with a step when beepy is not installed, too old to know the hook, or stopped at the `timeout`. It needs Claude Code 2.1.295 or later.
- **Keep `timeout` (in seconds) at least 2 minutes above `--wait`.** `--wait` is how long beepy waits for the answer: 5 minutes unless you set it, and at least 1. For more time change both, such as `beepy agent hook --wait=30m` with `"timeout": 1920`.
- `--channel` and `--profile` work as everywhere, and so do `BEEPY_API_KEY` and `BEEPY_CHANNEL`. Sign in first (`beepy login`): the hook has no terminal to ask you on.
- For PowerShell, add an entry with the matcher `PowerShell`, and `PowerShell(…)` in `if`.

The ask shows the command letter for letter, the folder, and what Claude says about the command, in quotes behind "Claude says:". In front of that it names [the files that beepy compared](#what-beepy-understands-of-a-command). It also says when the command is to run outside Claude Code's sandbox, or in the background. Secrets are hidden [as with `--runs`](#showing-what-a-yes-starts). When beepy does not [understand the command as a whole](#what-beepy-understands-of-a-command), the ask says "Beepy cannot check a part of it."

| What happens                                                                                                                                               | Claude Code                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Approve                                                                                                                                                    | runs the command              |
| Deny, or the ask is canceled in Beepy                                                                                                                      | does not run it               |
| A file that the command names changes while the ask waits                                                                                                  | beepy asks once more          |
| It changes a second time, is gone, or less than a minute is left                                                                                           | does not run it               |
| You stop Claude Code while the ask waits                                                                                                                   | does not run it               |
| The command holds a character that nobody can see, or a blank that is no space                                                                             | does not run it               |
| Nobody answers in time                                                                                                                                     | asks you at the computer      |
| beepy cannot ask: not signed in, no connection, a plan without asks, a secret that cannot be hidden or may be what runs, a command over 4,000 characters … | asks you at the computer      |
| Another tool than Bash or PowerShell, or a request beepy does not know in full                                                                             | asks you at the computer      |
| beepy cannot read the request, or an option of the hook is wrong                                                                                           | does not run it (exit code 2) |

- **Asks you at the computer** is Claude Code's own prompt, with the reason in it. It comes even when one of your `allow` rules matches the command. Where nobody can answer that prompt (`claude -p`), Claude Code does not run the command. In the modes `bypassPermissions` and `plan` the hook says no instead, as Claude Code may not prompt there.
- **Your permission rules still hold.** An Approve does not lift a `deny` or `ask` rule, and in plan mode Claude Code does not take it.
- When Claude Code is stopped, the ask is canceled in Beepy. When beepy itself is killed, the ask stays open until its time is over, but a later answer starts nothing.

**What this does not cover:**

- **Other tools.** File edits, MCP tools and all the rest never go to your phone. Without a matcher for them the hook does not see them at all; with one (`"matcher": "*"`), Claude Code asks you at the computer each time.
- Commands of the Monitor tool. A `Bash` matcher sees them too, but Claude Code asks you again at the computer after your Approve.
- Shell commands that a skill runs while it loads.
- Changes to the settings themselves: whoever can change the settings file can take the hook out.
- What a script or program does on its own, as [with `-- <command>`](#starting-the-command-after-a-yes). beepy compares the files that the command names, and the programs it finds on the `PATH`. It follows many commands further than that, through variables, loops and `$(…)`, and asks again when a file there has changed. The ask [names the files](#what-beepy-understands-of-a-command) that it compared, and says when it does not understand the line as a whole. The time between the last check and the start is not covered.
- Lines for PowerShell are read less closely: the ask says more often that a part of them cannot be checked.
- Aliases and functions from your own shell settings, and what `make`, `npm run`, `npx` and the like start by their own settings. The ask names no file then.
- A second hook that rewrites commands. beepy hands the approved command back, but Claude Code does not say whose version runs then.

## Shell completion

```bash
source <(beepy completion bash)                               # add to ~/.bashrc to keep it
source <(beepy completion zsh)                                # add to ~/.zshrc to keep it
beepy completion fish > ~/.config/fish/completions/beepy.fish
```

The script completes commands, sub-commands, options and the values an option takes (`--agent`, `--tone`, `--priority` …).

## Quiet and debug

- `--quiet` (`-q`): nothing on stdout or stderr when the command works, for cron lines and scripts; an error still prints on stderr, and the exit code says what happened. With `--json` the JSON object still prints.
- `--debug` (or `BEEPY_DEBUG=1`): one line on stderr per request, for a support question: method, address without its query, the status or the network reason, the time taken and the request ID. It never prints a header, a key, a token or a body; a proxy variable is named, never its value.
- When the API cannot be reached, the error names the reason in words with its system code, for example `connection refused, nothing answers at that address and port: ECONNREFUSED` or `address not found in DNS: ENOTFOUND`.

## Proxy

`beepy` follows `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` (lower case too). The single-file program does this by itself; under Node, `beepy` turns Node's own proxy support on when the Node version has it. On a Node version without it, set `NODE_USE_ENV_PROXY=1` (Node 22.21+ or 24.5+); an "unreachable" error says so when a proxy variable is set and not followed. A call to this computer (`localhost`, `127.0.0.1`, `[::1]`) never goes through a proxy.

## Dry run

`--dry-run` works on `send`, `ask`, `resolve` and `run`.

- It checks the input on your computer and prints the request it would send: method, URL, headers (key masked) and body. With `--json` it prints one JSON object.
- It sends nothing. It needs no key and no network.
- Exit code 0: the input is valid. Exit code 64: it is not. `ask --confirm --dry-run` exits 4 for valid input: nobody approved it, so `… && ./deploy.sh` does not run.
- `beepy run --dry-run` and `beepy ask --dry-run … -- <command>` do not run the command.

A dry run cannot check what only the server knows: which channels the key reaches, a channel's name, plan limits. To check those without delivering anything, use a test key.

## JSON output

`--json` works on every command.

- stdout holds exactly one JSON object, without color or progress lines.
- For `send`, `ask` and `resolve` it is the API's response as it is.
- An error is also one JSON object on stdout, with at least `code` and `title`, for example `{"code":"not_signed_in","title":"Not signed in."}`. The exit code tells success from failure.
- `beepy run --json` is the exception: its events go to stderr, one JSON object per line, and stdout belongs to the wrapped command.
- A usage error is a JSON object too, with exit code 64 and no help: an unknown command (`unknown_command`), an unknown option (`unknown_option`), an option without its value (`option_value_missing`), a value the option does not take (`option_value_invalid`), a missing argument (`argument_missing`), too many arguments (`too_many_arguments`). For example `{"code":"unknown_option","title":"Unknown option: --bogus. See beepy <command> --help."}`. Without `--json`, the error and the command's help go to stderr.
- `--json` counts anywhere before `--`; after `--` it belongs to the command `beepy run` starts.
- Field names in `--json` output do not change between versions.

## Environment

| Variable                | Use                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BEEPY_API_KEY`         | API key to use; wins over a stored key and every profile                                                                                                                                                                                                                                                             |
| `BEEPY_PROFILE`         | Profile to use; `--profile` wins                                                                                                                                                                                                                                                                                     |
| `BEEPY_CHANNEL`         | Channel (name or ID) for `send`, `ask` and `run`; `--channel` wins                                                                                                                                                                                                                                                   |
| `BEEPY_API_URL`         | Another API address (`https://` only; `http://` for `localhost`)                                                                                                                                                                                                                                                     |
| `BEEPY_MCP_URL`         | Another MCP address for `beepy mcp` (`https://` only; `http://` for `localhost`)                                                                                                                                                                                                                                     |
| `BEEPY_CONFIG_DIR`      | Folder for the CLI's own files (default `~/.config/beepy`, or `$XDG_CONFIG_HOME/beepy`; `%APPDATA%\beepy` on Windows). On macOS and Linux beepy keeps its default folder at mode 700. It never changes the mode of a folder you name here, and refuses one that your group or other users can write (such as `/tmp`) |
| `BEEPY_THEME`           | `dark` or `light`: your terminal's background, when colors read badly                                                                                                                                                                                                                                                |
| `BEEPY_NO_UPDATE_CHECK` | `1` turns off the daily version check                                                                                                                                                                                                                                                                                |
| `BEEPY_DEBUG`           | `1`: same as `--debug`                                                                                                                                                                                                                                                                                               |
| `HTTPS_PROXY`           | A proxy for API calls, with `HTTP_PROXY` and `NO_PROXY` ([Proxy](#proxy))                                                                                                                                                                                                                                            |
| `NO_COLOR`              | No color at all ([no-color.org](https://no-color.org))                                                                                                                                                                                                                                                               |
| `FORCE_COLOR`           | Color even when the output is not a terminal                                                                                                                                                                                                                                                                         |
| `CI`                    | Set by CI systems: no browser sign-in or consent, no moving progress, no version check                                                                                                                                                                                                                               |

## Colors

Colors follow your terminal's background, so they stay readable on dark and light themes. The CLI finds the background in this order:

1. `BEEPY_THEME` (`dark` or `light`).
2. It asks the terminal for its background color. Only in an interactive terminal on this computer: not over SSH, not in CI, not on Windows. An answer within 45 ms counts; nothing shows on screen.
3. `COLORFGBG`.
4. None of these: colors that read on both backgrounds.

No color at all: `--json`, `--no-color`, `NO_COLOR`, and output that is not a terminal (unless `FORCE_COLOR` is set).

## Exit codes

Exit codes are stable: a code never changes its meaning.

| Code | Meaning                                                                                                                                                                                                          |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Done. For `ask --confirm`: approved, and only then                                                                                                                                                               |
| 1    | Error: not signed in, key refused, API not reachable, post not found …; `ask --confirm`: the ask was already answered; `ask` with a command: Beepy does not show what was sent, or a file has changed or is gone |
| 2    | `ask --wait`: the ask expired without an answer                                                                                                                                                                  |
| 3    | `ask --wait`: the ask was canceled                                                                                                                                                                               |
| 4    | `ask`: the wait ended, or `--confirm` did not wait; the ask is open                                                                                                                                              |
| 5    | `ask --confirm`: denied, or any answer that is not Approve                                                                                                                                                       |
| 64   | Usage error: unknown option, invalid value, no title, no channel chosen, a secret in a command that cannot be hidden                                                                                             |
| 75   | Paused by Beepy for a while; try again later                                                                                                                                                                     |
| 130  | `ask --wait`: stopped with Ctrl-C; the ask is canceled, unless `--expires-in` is longer than the wait                                                                                                            |

Two calls exit with the own code of the command they started: `beepy run`, and `beepy ask --confirm … -- <command>` after an Approve ([more](#starting-the-command-after-a-yes)). `beepy run` exits 64 only when `beepy run` itself is used wrongly, before the command starts, and 1 with `--strict` when the command succeeded but Beepy could not be told.

## Update

| Installed with      | Update                                        |
| ------------------- | --------------------------------------------- |
| npm                 | `npm install -g @beepyio/cli@latest`          |
| Homebrew            | `brew upgrade beepy`                          |
| Single-file program | run the install script again (`curl … \| sh`) |

At most once a day, in an interactive terminal, the CLI says when a newer version is out, with the command for the way you installed it (see [Privacy](#privacy)).

## Uninstall

1. `beepy logout --all` revokes the keys `beepy login` made, ends the `beepy mcp` connections and removes both. Do this first: removing the program leaves them working.
2. Remove the program: `npm uninstall -g @beepyio/cli`, `brew uninstall beepy`, or delete the `beepy` file the install script put in `~/.local/bin` (or `BEEPY_INSTALL_DIR`).
3. What stays behind, to remove by hand if you want:
   - the settings folder: `~/.config/beepy` (`$XDG_CONFIG_HOME/beepy`; `%APPDATA%\beepy` on Windows; or `BEEPY_CONFIG_DIR`);
   - entries named `beepy-cli` in the OS keychain (macOS Keychain, Secret Service, Windows Credential Manager);
   - the files `beepy agent setup` wrote: `beepy agent remove` takes them out (run it per project folder, and with `--scope user`).

## Privacy

- The CLI sends no telemetry.
- It talks only to the Beepy API, to the Beepy MCP server (`mcp.beepy.io`) when you run `beepy mcp`, and to the web dashboard in your browser when you sign in with `beepy login`.
- Each request to the Beepy API names the versions of the CLI, its SDK and Node.js or Bun in its `User-Agent`.
- At most once a day, in an interactive terminal, it checks for a newer version by reading this repository's public release list on GitHub. Beepy does not see that request. When there is a newer version, the CLI prints one line with the update command for the way you installed it.
- Turn the check off with `BEEPY_NO_UPDATE_CHECK=1`. It is always off in CI and with `--json`.
