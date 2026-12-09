<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/beepy-cli-banner-dark.svg">
    <img alt="beepy. cli" src=".github/assets/beepy-cli-banner-light.svg" width="830">
  </picture>
</p>

<p align="center">
  <strong>Get a ping on your phone when your terminal, script or CI needs you.</strong><br>
  Send notifications, ask yes / no questions and report runs from the command line.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-545B65?style=flat-square&labelColor=13253D"></a>
  <a href="https://github.com/beepyio/beepy-cli/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/beepyio/beepy-cli/ci.yml?branch=main&style=flat-square&label=CI&labelColor=13253D"></a>
  <img alt="Status: in development" src="https://img.shields.io/badge/status-in%20development-orange.svg?style=flat-square&labelColor=13253D">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: reduce)" srcset=".github/assets/beepy-cli-demo-dark.png">
    <source media="(prefers-reduced-motion: reduce)" srcset=".github/assets/beepy-cli-demo-light.png">
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/beepy-cli-demo-dark.svg">
    <img alt="beepy login, beepy send and beepy ask --wait in a terminal, with the post and the ask arriving on a phone" src=".github/assets/beepy-cli-demo-light.svg" width="830">
  </picture>
</p>

<!-- npm badge goes into the row above with the first release. -->

> [!NOTE]
> The Beepy CLI is in development and not published yet. Commands below show the planned interface and may change before the first release.

## Why

Long builds, deploys, backups and AI agents run while you are away from the screen. `beepy` tells your phone when they finish, fail or need a decision, and waits for your answer when you ask it to.

- **Send** a post when something happens: `beepy send "Backup done"`
- **Ask** and wait for an answer: `beepy ask --confirm "Deploy to prod?" --wait=10m && ./deploy.sh`
- **Run** a command and hear how it ended: `beepy run -- ./build.sh`

## Install

_Available with the first release._

| Method                        | Command                                        |
| ----------------------------- | ---------------------------------------------- |
| npm (Node 22+)                | `npm install -g @beepyio/cli`                  |
| npx, no install               | `npx @beepyio/cli send "Hello"`                |
| Homebrew (macOS, Linux)       | `brew install beepyio/tap/beepy`               |
| Install script (Linux, macOS) | `curl -fsSL https://beepy.io/install.sh \| sh` |
| Windows                       | npm (above)                                    |

Every release ships SHA-256 checksums, and npm packages are published from GitHub Actions with [provenance](https://docs.npmjs.com/generating-provenance-statements). Prefer to read the install script before running it? Download it, read it, then run it.

The install script puts the single-file `beepy` program (no Node.js needed) in `~/.local/bin` without `sudo`, after checking its SHA-256 against the release's `SHA256SUMS`. `BEEPY_VERSION=1.2.3` picks a version and `BEEPY_INSTALL_DIR` another folder. Programs are built for macOS (Apple silicon, Intel) and Linux (x64, arm64, glibc); on Alpine and other musl systems, and on Windows, use npm.

## Quick start

```sh
# 1. Sign in (opens the browser on your laptop)
beepy login

# 2. Send your first post
beepy send "Hello from my terminal"

# 3. Ask a question and use the answer
beepy ask --confirm "Ship it?" --wait=5m && echo "Approved"
```

On a server or in CI, sign in with a key instead of the browser:

```sh
export BEEPY_API_KEY=...   # store it as a CI secret, never in the repo
beepy send "Deploy finished" --tone success
```

## Commands

| Command                             | What it does                                                                       |
| ----------------------------------- | ---------------------------------------------------------------------------------- |
| `beepy login` / `logout` / `whoami` | Sign in, sign out, show who you are signed in as                                   |
| `beepy send "<title>" ["<text>"]`   | Send one post; with no title, reads the post from stdin                            |
| `beepy resolve <post id>`           | Mark a post as resolved                                                            |
| `beepy ask "<title>"`               | Ask a question (options, free text or `--confirm`); `--wait` blocks until answered |
| `beepy run -- <command>`            | Run a command, report success or failure, keep its exit code                       |
| `beepy status`                      | Check the connection and the account                                               |

Every command supports `--json` for scripts (one JSON object on stdout, no colour) and `--help` for details.

### Signing in

`beepy login` opens the browser, shows a matching code in the terminal and on the consent page, and keeps the API key it receives on this computer: in the macOS Keychain, in the Secret Service keyring on Linux (`secret-tool`), otherwise in a file only you can read (`~/.config/beepy/credentials.json`, `%APPDATA%\beepy` on Windows). `beepy logout` revokes that key and removes it.

Each workspace you sign in to is a **profile** with its own key. `beepy login` again only checks the key in use; `beepy login --new` always opens the browser, and the workspace you approve decides what happens:

- a workspace that already has a profile gets the new key in that profile (the old key is revoked when `beepy login` made it, and the profile's default channel stays unless the new key does not reach it);
- any other workspace becomes a new profile, named after the workspace, and is used from now on.

`beepy login --profile <name> --new` gets a new key for that profile only, and refuses a different workspace; a name that is not a profile yet becomes a new one, not put in use (unless the workspace already has a profile, which then gets the key). Every other profile keeps its key either way. `beepy profiles` lists them, `beepy profiles use <name>` switches, and `--profile <name>` or `BEEPY_PROFILE` picks one for a single command.

On a server, use a key made in the web panel: set `BEEPY_API_KEY`, or store it once with `beepy login --with-key < key.txt`. `BEEPY_API_KEY` always wins over a stored key. The CLI never prints a key, only its prefix and last four characters.

| Variable           | Use                                                                  |
| ------------------ | -------------------------------------------------------------------- |
| `BEEPY_API_KEY`    | API key to use; wins over a stored key                               |
| `BEEPY_API_URL`    | Another API address (`https://` only; `http://` for `localhost`)     |
| `BEEPY_CONFIG_DIR` | Folder for the CLI's own files                                       |
| `NO_COLOR`         | No colour at all ([no-color.org](https://no-color.org))              |
| `FORCE_COLOR`      | Colour even when the output is not a terminal                        |
| `BEEPY_THEME`      | `dark` or `light`: your terminal's background, when it guesses wrong |

Colours follow your terminal's background so they stay readable on dark and light themes. The CLI takes `BEEPY_THEME` first; otherwise, in an interactive terminal on this computer (not over SSH), it asks the terminal for its background colour (an answer within 45 ms counts; the answer never shows on screen); then `COLORFGBG`; and when none of these says, it uses colours that read on both. `--json`, `--no-color`, `NO_COLOR` and output that is not a terminal have no colour at all.

### Sending posts

The first line is the title and the rest is the text: from the arguments, or from stdin when no title is given (`printf "Backup done\n12 GB" | beepy send`). With a title, stdin is read only for `--body -`, so a command's output goes into the post's body (`df -h | beepy send "Disk report" --body -`) and a pipe nobody closes never keeps the CLI waiting. stdin is never read from a terminal or `/dev/null`; inside a `while read` loop, give a title.

- `--channel <name or id>` picks the channel when the key reaches more than one; a key with one channel needs none.
- `--priority`, `--tone`, `--tag` (up to 5), `--url` (https), `--event`, `--collapse-key` (update the open post with the same key), `--expires-in` (`30m`, `4h`, `7d`), `--body` (`-` for stdin, `@file`, or the value) and `--body-type` map to the fields of `POST /v1/posts`.
- The same post (same title, text and options) sent again to the same channel with the same key within a minute is not sent twice: the CLI prints `! Not sent again` with the reason and exits 0. To send it anyway, wait a minute or change the title or text.
- Every send carries an idempotency key, and the CLI tries again (at most 3 times, same key) when the API cannot be reached or is busy, so a post is never sent twice. `--idempotency-key <key>` reuses your own key across runs, for example a CI job that is re-run.
- `beepy send` prints where the post went and its id; `beepy resolve <post id>` closes it. With `--json`, both print the API's answer as is.

### Asking and waiting

`beepy ask` sends one question to the phone. The question is always the first argument, and text under it the second; `--body` adds more text (`-` for stdin, `@file`, or the value), so `git log --oneline -5 | beepy ask "Ship these?" --confirm --body - --wait` shows the commits under the question. stdin is read only for `--body -`, never to find a missing question. It takes one kind of answer:

- `--confirm`: two buttons, **Approve** and **Deny**. With `--wait`, only Approve exits 0, so it can guard the next step:
  `beepy ask --confirm "Deploy web@main to prod?" --wait=10m && ./deploy.sh`
- `--option key=Label` (2 to 4), optionally with `--allow-text`: the person picks one, or writes a few words.
- `--allow-text` alone: an answer in the person's own words (up to 280 characters).

Without `--wait`, `beepy ask` prints the ask id and exits. With `--wait` (10 minutes, or `--wait=30m`) it waits for the answer: three pulsing dots with the time left in a terminal, and in CI one line at the start and one a minute, so a quiet job is not stopped for silence. The server paces the wait; the CLI only calls again when it is told to. Ctrl-C stops waiting and leaves the ask open in Beepy.

With `--wait`, an `--option` or `--allow-text` ask prints only the answer on stdout (the chosen option key, or the text), so `env=$(beepy ask "Deploy where?" --option stg=Staging --option prod=Prod --wait)` works; the other lines go to stderr. With `--json`, the ask is printed as the API sent it last, answer included.

`--expires-in` (how long the ask stays open, default 1 hour), `--kind`, `--ref` (your own id), `--channel`, `--priority`, `--tone`, `--tag`, `--url` and `--idempotency-key` map to the fields of `POST /v1/asks`; re-running with the same `--idempotency-key` waits on the same ask. With a test key nobody is asked and the CLI prints `TEST`; `--test-answer <option key or text>` makes Beepy answer, so a pipeline can test both ways. Asks are not on the Free plan.

### Wrapping a command

`beepy run -- <command> [args…]` starts a progress card in Beepy, runs the command, and ends the card with **succeeded** or **failed** when the command ends:

```bash
beepy run -- npm run deploy
beepy run --title "Nightly backup" --tail 20 -- ./backup.sh
```

- The command's input and output are left untouched (colours included). beepy's own two lines go to stderr and start with `beepy`.
- **beepy exits with the command's own exit code**, always. If the command cannot start, the code is 127 (not found) or 126 (not runnable), as in a shell.
- A problem with Beepy (not signed in, the API not reachable, a refused key) is one warning line; the command runs anyway, because a notification problem must never break a deploy. `--strict` makes a command that succeeded exit 1 in that case.
- Nothing from the command's output is sent unless you pass `--tail <N>`: then the last N lines (1 to 1000) go into the end post, without colour codes and with the key in use masked. Logs can hold secrets; use it only where that is safe. With `--tail`, the output passes through a pipe, so some programs drop their colours.
- The card's title is the program and up to two plain subcommand words (`npm run deploy`, `terraform apply`), never options or values, which often hold tokens. `--title` sets your own.
- Ctrl-C and `SIGTERM` reach the command; a command stopped that way ends the card **cancelled**, and beepy ends with the same signal, so the calling shell or script stops too. If beepy itself is killed, Beepy marks the card stale once no news has come for a while. A long command keeps its card alive with a small update every 5 minutes.
- `--channel`, `--priority` and `--url` map to the fields of `POST /v1/runs`. `--run-key <key>` names the run; a run still running with the same key is continued instead of starting a second card (by default every call gets its own key).
- With `--json`, beepy prints one JSON object per event on stderr (`started`, then `finished`, `failed` or `cancelled`) and leaves stdout to the command. With a test key, the card is marked `TEST` and nothing is delivered.

### Dry run

`--dry-run` on `send`, `resolve`, `ask` and `run` checks the input on your computer and prints the request it would send (method, URL, headers with the key masked, body; with `--json` as one JSON object) instead of sending it. It needs no key and no network, exits 0 when the input is valid and 64 when it is not, and `beepy run --dry-run` does not run the command. It cannot see what only the server knows (which channels the key reaches, a channel's name, plan limits); a test key checks those without delivering anything.

### Exit codes

Exit codes are stable: a code never changes its meaning.

| Code | Meaning                                                                |
| ---- | ---------------------------------------------------------------------- |
| 0    | Done                                                                   |
| 1    | Error: not signed in, key refused, API not reachable, post not found … |
| 2    | `ask`: the ask expired without an answer                               |
| 3    | `ask`: the ask was cancelled                                           |
| 4    | `ask --wait`: the wait ended and the ask is still open                 |
| 5    | `ask --confirm`: denied (any answer but Approve)                       |
| 64   | Usage error: unknown option, invalid value, no title, no `--channel`   |
| 75   | Paused by Beepy for a while; try again later                           |
| 130  | `ask --wait`: stopped with Ctrl-C; the ask stays open                  |

`beepy run` is the exception: it always exits with the wrapped command's own code (64 only when `beepy run` itself is used wrongly, before the command starts).

<!-- Full command reference links here once the docs site is live. -->

## Testing a build

To try a change before it is released, build a test version from a clone (see [`CONTRIBUTING.md`](CONTRIBUTING.md) for the setup). Nothing is published.

```sh
npm run build:test
```

It writes `test-build/`: both npm packages and, on macOS and Linux with [Bun](https://bun.sh) installed, the single-file `beepy` program for this computer. The version is `<version>-test.<commits>.g<commit>` (`.dirty` with uncommitted changes), so `beepy --version` names the build. Install the packages together (the CLI needs the SDK from the same build), or run the program as it is:

```sh
npm install -g ./test-build/beepyio-sdk-*.tgz ./test-build/beepyio-cli-*.tgz
./test-build/beepy --version
```

Point it at another API with `BEEPY_API_URL` (`https://`, or `http://` for `localhost`), for example `BEEPY_API_URL=http://localhost:8000 beepy status`. Remove it again with `npm uninstall -g @beepyio/cli @beepyio/sdk`.

## Privacy

The CLI sends no telemetry. It talks only to the Beepy API, and, at most once a day in an interactive terminal, checks whether a newer version exists by reading this repository's public release list on GitHub (Beepy does not see that request). When there is one, it prints one line with the update command for how you installed it. Turn this off with `BEEPY_NO_UPDATE_CHECK=1`; it is always off in CI and with `--json`.

## Security

Please do not open public issues for security problems. Report them privately as described in [`SECURITY.md`](SECURITY.md).

## Contributing

Contributions are welcome once the first release is out. [`CONTRIBUTING.md`](CONTRIBUTING.md) describes the setup, the layout and the pull request flow; commits follow [Conventional Commits](https://www.conventionalcommits.org/). Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

The code is released under the [MIT License](LICENSE). Copyright (c) 2026 Joystery LTD.
The Beepy name and logos are trademarks of Joystery LTD and are not covered by the code licence.
