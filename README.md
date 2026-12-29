<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/beepy-cli-banner-dark.svg">
    <img alt="Beepy CLI logo, then the command beepy ask --confirm &quot;Ship it?&quot; and its answer: Approved by Dana Whitfield after 42s" src=".github/assets/beepy-cli-banner-light.svg" width="830">
  </picture>
</p>

<p align="center">
  <strong>Get a ping on your phone when your terminal, script or CI needs you.</strong><br>
  Send posts and asks from the command line to yourself and your team in the Beepy mobile app.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@beepyio/cli"><img alt="npm version" src="https://img.shields.io/npm/v/@beepyio/cli?label=npm&color=264D83&style=flat-square&labelColor=13253D"></a>
  <a href="https://github.com/beepyio/beepy-cli/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/beepyio/beepy-cli/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-545B65?style=flat-square&labelColor=13253D"></a>
</p>

<p align="center">
  <a href="https://docs.beepy.io/cli">Docs</a> ·
  <a href="https://app.beepy.io">Web dashboard</a> ·
  <a href="https://status.beepy.io">Status</a> ·
  <a href="https://beepy.io/support">Support</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/beepy-cli-ask-story-dark.png">
    <img alt="beepy ask --confirm &quot;Deploy web@main to prod?&quot; is sent to Acme, #deploys and waits for an answer. Approve: Approved by Dana Whitfield after 42s, exit code 0. Deny: Denied by Dana Whitfield after 1m 5s, exit code 5." src=".github/assets/beepy-cli-ask-story-light.png" width="854">
  </picture>
</p>

## What it is

`beepy` sends posts and asks from your terminal, scripts, CI and AI agents to **you and your team** in the Beepy mobile app (iPhone, iPad and Android). You read them on your phone and answer asks there: Approve / Deny, an option, or a short text. The command can wait for that answer and exit with it.

Beepy is not a push-notification service for your own app: it cannot reach your app's users. Everything goes to members of your Beepy workspace, in the Beepy mobile app. To reach your app's own users, with their consent, there is [Beepy Connect](https://docs.beepy.io/connect).

## Install

You need a Beepy account ([web dashboard](https://app.beepy.io) or the mobile app) and the **Beepy mobile app** on your phone ([App Store](https://apps.apple.com/app/beepy/id6846029689) · [Google Play](https://play.google.com/store/apps/details?id=io.beepy.app)), signed in to the same account.

```sh
# npm (Node.js 22.12+, also Windows)
npm install -g @beepyio/cli

# Homebrew
brew install beepyio/tap/beepy

# Single-file program (macOS, Linux)
curl -fsSL https://beepy.io/install.sh | sh
```

No install: `npx @beepyio/cli send "Hello"`. The npm package named `beepy` belongs to someone else: install **`@beepyio/cli`**. Checksums and other options: [reference](docs/reference.md#install).

## Quick start

```sh
# 1. Sign in (opens the browser)
beepy login

# 2. Send your first post
beepy send "Hello from my terminal"

# 3. Ask, wait, use the answer
beepy ask --confirm "Ship it?" && echo "Approved"
```

Asks and `beepy run` need a paid plan (Pro or higher).

No browser (server, CI, AI agent)? Make an API key in the web dashboard and set `BEEPY_API_KEY` instead of step 1.

## Commands

| Command                       | What it does                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `beepy login`                 | Sign in with the browser and keep the API key on this computer                       |
| `beepy logout`                | Revoke the key `beepy login` made and remove it; ends `beepy mcp` connections too    |
| `beepy whoami`                | Show the profile, workspace, key and channels in use                                 |
| `beepy profiles`              | List profiles (one per workspace); `use`, `rename` or `remove` one                   |
| `beepy channels`              | List the channels the key reaches; `default <name>` keeps one per profile            |
| `beepy send "<title>" [text]` | Send a post (title and text from stdin when no title is given)                       |
| `beepy ask "<question>"`      | Send an ask (`--confirm`, `--option`, `--allow-text`); `--wait` waits for the answer |
| `beepy resolve <post-id>`     | Mark a post as resolved                                                              |
| `beepy run -- <command>`      | Run a command, post when it starts and ends, exit with its exit code                 |
| `beepy status`                | Check the connection to Beepy and the key in use                                     |
| `beepy mcp`                   | Local MCP server for an AI agent; connects with a consent in your browser, no key    |
| `beepy agent setup`           | Install the Beepy skill in Claude Code, Cursor or Codex; `--mcp` adds `beepy mcp`    |
| `beepy agent status`          | Show what `agent setup` installed and whether it is up to date                       |
| `beepy agent remove`          | Take out what `agent setup` installed; nothing else is touched                       |
| `beepy agent hook`            | For Claude Code: approve a shell command on your phone before it runs                |
| `beepy completion <shell>`    | Print a completion script for `bash`, `zsh` or `fish`                                |

Every command takes `--json`, `--profile <name>`, `--no-color`, `--quiet` (`-q`, nothing printed on success), `--debug` (each request on stderr) and `--help`. `beepy <command> --help` lists every option with examples.

## Exit codes

`beepy ask --confirm` waits for the answer and exits 0 only on Approve, 5 on Deny, never 0 without an answer. An Approve by a stand-in counts too; the result line shows it. With `-- <command>` behind the question the ask shows that command, an Approve starts exactly it, and the exit code is then the command's own. A code never changes its meaning.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/beepy-cli-exit-codes-dark.png">
    <img alt="What beepy ask prints for each exit code: 0 Approved by Dana Whitfield; 1 Not signed in, run beepy login or set BEEPY_API_KEY; 2 no answer, the ask expired at 14:30; 3 the ask was canceled by its sender; 4 no answer in 30s, the ask stays open in Beepy until 14:30, but a later answer starts nothing; 5 Denied by Dana Whitfield." src=".github/assets/beepy-cli-exit-codes-light.png" width="854">
  </picture>
</p>

<details>
<summary>Every exit code</summary>

| Code | Meaning                                                                                                               |
| ---- | --------------------------------------------------------------------------------------------------------------------- |
| 0    | Done. For `ask --confirm`: approved, and only then                                                                    |
| 1    | Error: not signed in, key refused, API not reachable, post not found …; `ask --confirm`: the ask was already answered |
| 2    | `ask --wait`: the ask expired without an answer                                                                       |
| 3    | `ask --wait`: the ask was canceled                                                                                    |
| 4    | `ask`: the wait ended, or `--confirm` did not wait; the ask is open                                                   |
| 5    | `ask --confirm`: denied, or any answer that is not Approve                                                            |
| 64   | Usage error: unknown option, invalid value, no title, no channel chosen                                               |
| 75   | Paused by Beepy for a while; try again later                                                                          |
| 130  | `ask --wait`: stopped with Ctrl-C; the ask is canceled, unless `--expires-in` is longer than the wait                 |

`beepy run` exits with the wrapped command's own code. [Exit codes](docs/reference.md#exit-codes) · [Asking and waiting](docs/reference.md#asking-and-waiting).

</details>

## Use with AI agents and scripts

- **Coding agents:** `beepy agent setup --mcp` installs the Beepy skill in Claude Code, Cursor or Codex and adds `beepy mcp`; `beepy agent remove` takes it out. [Coding agents](docs/reference.md#coding-agents-beepy-agent-setup) · [MCP server](docs/reference.md#mcp-server-for-ai-agents-beepy-mcp).
- **Approve what Claude Code runs:** with `beepy agent hook` in its settings, Claude Code shows you a command on your phone first and runs it only after your Approve. [How to set it up, and what it does not cover](docs/reference.md#approving-what-claude-code-runs-beepy-agent-hook).
- **No browser, no prompts:** set `BEEPY_API_KEY` and `BEEPY_CHANNEL`; no command asks for input on the terminal. [Environment](docs/reference.md#environment).
- **From TypeScript:** [`@beepyio/sdk`](packages/sdk/README.md) sends posts and asks, waits for the answer and checks webhooks in your own code.
- **Machine-readable:** `--json` prints one JSON object on stdout; `--dry-run` sends nothing; `--quiet` prints nothing on success. [JSON output](docs/reference.md#json-output) · [Dry run](docs/reference.md#dry-run).

## Environment

| Variable        | Use                                                                           |
| --------------- | ----------------------------------------------------------------------------- |
| `BEEPY_API_KEY` | API key to use; wins over a stored key and every profile                      |
| `BEEPY_PROFILE` | Profile to use; `--profile` wins                                              |
| `BEEPY_CHANNEL` | Channel (name or ID) for `send`, `ask` and `run`; `--channel` wins            |
| `BEEPY_API_URL` | Another API address                                                           |
| `BEEPY_MCP_URL` | Another MCP address (`beepy mcp`)                                             |
| `NO_COLOR`      | No color at all                                                               |
| `HTTPS_PROXY`   | A proxy for API calls (with `NO_PROXY`); see [proxy](docs/reference.md#proxy) |

More (`BEEPY_CONFIG_DIR`, `BEEPY_NO_UPDATE_CHECK`, `BEEPY_THEME`, `BEEPY_DEBUG`, `FORCE_COLOR`, `CI` …): [every variable](docs/reference.md#environment).

## Update

```sh
npm install -g @beepyio/cli@latest            # npm
brew upgrade beepy                            # Homebrew
curl -fsSL https://beepy.io/install.sh | sh   # single-file program: run the install script again
```

`beepy` tells you once a day when a newer version is out (not in CI; `BEEPY_NO_UPDATE_CHECK=1` turns it off).

## Uninstall

```sh
beepy logout --all              # first: revoke the keys `beepy login` made, end `beepy mcp` connections
beepy agent remove              # what `beepy agent setup` wrote (per folder; --scope user)
npm uninstall -g @beepyio/cli   # npm
brew uninstall beepy            # Homebrew
rm ~/.local/bin/beepy           # single-file program (or where you installed it)
```

Left behind, to remove by hand if you want: the settings folder `~/.config/beepy` (`%APPDATA%\beepy` on Windows) and keychain entries named `beepy-cli`. [Details](docs/reference.md#uninstall).

## Privacy, help and license

- **Privacy:** no telemetry. The CLI talks only to the Beepy API, to the Beepy MCP server when you run `beepy mcp`, and to the web dashboard in your browser when you sign in, plus a daily version check on GitHub (`BEEPY_NO_UPDATE_CHECK=1` turns it off). [Details](docs/reference.md#privacy) · [Privacy Policy](https://beepy.io/privacy) · [Terms of Service](https://beepy.io/terms).
- **Security:** report problems privately, as [`SECURITY.md`](SECURITY.md) describes. Never in a public issue.
- **Help:** [docs](https://docs.beepy.io/cli) for how-to; [Beepy support](https://beepy.io/support) for your account, billing or delivery; [issues](https://github.com/beepyio/beepy-cli/issues) for a bug in the CLI or the SDK.
- **Contributing:** [`CONTRIBUTING.md`](CONTRIBUTING.md) (setup, testing a build) and the [Code of Conduct](CODE_OF_CONDUCT.md).
- **License:** [MIT](LICENSE).
