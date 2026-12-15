<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/beepy-cli-banner-dark.svg">
    <img alt="beepy. cli" src=".github/assets/beepy-cli-banner-light.svg" width="830">
  </picture>
</p>

<p align="center">
  <strong>Get a ping on your phone when your terminal, script or CI needs you.</strong><br>
  Send posts and asks from the command line to yourself and your team in the Beepy mobile app.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@beepyio/cli"><img alt="npm version" src="https://img.shields.io/npm/v/@beepyio/cli?label=npm&color=264D83&style=flat-square&labelColor=13253D"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-545B65?style=flat-square&labelColor=13253D"></a>
  <a href="https://github.com/beepyio/beepy-cli/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/beepyio/beepy-cli/actions/workflows/ci.yml/badge.svg?branch=main"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: reduce)" srcset=".github/assets/beepy-cli-demo-dark.png">
    <source media="(prefers-reduced-motion: reduce)" srcset=".github/assets/beepy-cli-demo-light.png">
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/beepy-cli-demo-dark.svg">
    <img alt="beepy login, beepy send and beepy ask --wait in a terminal, with the post and the ask arriving on a phone" src=".github/assets/beepy-cli-demo-light.svg" width="830">
  </picture>
</p>

<p align="center">
  <a href="https://docs.beepy.io/cli">Docs</a> ·
  <a href="https://app.beepy.io">Web dashboard</a> ·
  <a href="https://status.beepy.io">Status</a> ·
  <a href="https://beepy.io/support">Support</a>
</p>

## What it is

`beepy` sends posts and asks from your terminal, scripts, CI and AI agents to **you and your team** in the Beepy mobile app (iOS, Android). You read them on your phone and answer asks there: Approve / Deny, an option, or a short text. The command can wait for that answer.

**What it is not:** Beepy is not a push-notification service or SDK for your own app. It cannot send notifications to your app's users. Everything goes to members of your Beepy workspace, in the Beepy mobile app.

## You need

- **A Beepy account:** sign up in the [web dashboard](https://app.beepy.io) or in the mobile app.
- **The Beepy mobile app** (iOS, Android) on your phone, signed in to the same account: posts and asks arrive there. Links on [beepy.io](https://beepy.io).

## Install

The package is **`@beepyio/cli`**. The npm package named `beepy` belongs to someone else: do not install it.

```sh
# npm (Node.js 22.12+, also Windows)
npm install -g @beepyio/cli

# No install: run it once with npx
npx @beepyio/cli send "Hello"

# Homebrew
brew install beepyio/tap/beepy

# Single-file program (macOS, Linux)
curl -fsSL https://beepy.io/install.sh | sh
```

Checksums and other options: [reference](docs/reference.md#install). Windows: npm only.

## Update

```sh
npm install -g @beepyio/cli@latest   # npm
brew upgrade beepy                   # Homebrew
curl -fsSL https://beepy.io/install.sh | sh   # single-file program: run the install script again
```

`beepy` tells you once a day when a newer version is out (not in CI; `BEEPY_NO_UPDATE_CHECK=1` turns it off).

## Uninstall

```sh
beepy logout --all          # first: revoke the keys `beepy login` made and remove them
npm uninstall -g @beepyio/cli   # npm
brew uninstall beepy            # Homebrew
rm ~/.local/bin/beepy           # single-file program (or the folder you installed it to)
```

What stays behind, to remove by hand if you want: the settings folder `~/.config/beepy` (`%APPDATA%\beepy` on Windows), keychain entries named `beepy-cli`, and the files `beepy agent setup` wrote (`beepy agent status` lists them). [Details](docs/reference.md#uninstall).

## Quick start

```sh
# 1. Sign in (opens the browser)
beepy login

# 2. Send your first post
beepy send "Hello from my terminal"

# 3. Ask, wait, use the answer
beepy ask --confirm "Ship it?" --wait=5m && echo "Approved"
```

No browser (server, CI, AI agent)? Make an API key in the web dashboard and set `BEEPY_API_KEY` instead of step 1.

## Commands

| Command                       | What it does                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `beepy login`                 | Sign in with the browser and keep the API key on this computer                       |
| `beepy logout`                | Revoke the key `beepy login` made and remove it                                      |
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

Every command takes `--json`, `--profile <name>`, `--no-color` and `--help`. `beepy <command> --help` lists every option with examples.

## Environment

| Variable        | Use                                                                |
| --------------- | ------------------------------------------------------------------ |
| `BEEPY_API_KEY` | API key to use; wins over a stored key and every profile           |
| `BEEPY_PROFILE` | Profile to use; `--profile` wins                                   |
| `BEEPY_CHANNEL` | Channel (name or ID) for `send`, `ask` and `run`; `--channel` wins |
| `BEEPY_API_URL` | Another API address                                                |
| `BEEPY_MCP_URL` | Another MCP address (`beepy mcp`)                                  |
| `NO_COLOR`      | No color at all                                                    |

More (`BEEPY_CONFIG_DIR`, `BEEPY_NO_UPDATE_CHECK`, `BEEPY_THEME`, `FORCE_COLOR`, `CI` …): [every variable](docs/reference.md#environment).

## For AI agents and scripts

- **Set up your coding agent in one command:** `beepy agent setup --mcp` installs the Beepy skill where Claude Code, Cursor or Codex reads it and adds `beepy mcp` to its MCP settings. No key is written. [Details](docs/reference.md#coding-agents-beepy-agent-setup).
- **Connect an agent over MCP:** add `beepy mcp` as a stdio MCP server in your agent. The first time it connects, your browser opens a consent page; approve it and the agent can use Beepy. No API key; the connection is kept in the OS keychain and reused. [Details](docs/reference.md#mcp-server-for-ai-agents-beepy-mcp).
- **Sign in without a browser:** set `BEEPY_API_KEY`. `beepy login` needs a browser and fails in CI.
- **Choose the channel:** pass `--channel <channel>` (a name or an ID) or set `BEEPY_CHANNEL`, unless a default channel is set or the key reaches one channel only.
- **Read the result:** add `--json`. The command prints one JSON object on stdout, without color; an error is a JSON object with `code` and `title`, and a non-zero exit code (64 for a wrong use, such as an unknown option). `beepy run --json` prints its events on stderr and leaves stdout to the command. `--dry-run` on `send`, `ask`, `resolve` and `run` prints the request and sends nothing (no key, no network; exit 0 valid, 64 not).
- **Get an answer:** `beepy ask` needs `--wait` to return the answer. `--confirm --wait` exits 0 on Approve and 5 on Deny. With `--option` or `--allow-text`, stdout holds only the answer (the option key, or the text).
- **Exit codes are stable:** 0 done · 1 error · 2 ask expired · 3 ask canceled · 4 no answer before the wait ended · 5 denied · 64 wrong usage · 75 paused, try later · 130 stopped with Ctrl-C. [Details](docs/reference.md#exit-codes).
- **No prompts:** no command asks for input on the terminal. stdin is read only when `send` has no title, for `--body -`, and for `login --with-key`.

**[Full reference](docs/reference.md):** profiles, channels, sending, asking and waiting, `run`, dry run, JSON output, colors, every variable and exit code.

## Privacy, security, help, contributing, license

- **Privacy:** no telemetry. The CLI talks only to the Beepy API, to the Beepy MCP server when you run `beepy mcp`, and to the web dashboard in your browser when you sign in, plus a daily version check on GitHub (`BEEPY_NO_UPDATE_CHECK=1` turns it off). [Details](docs/reference.md#privacy). [Privacy Policy](https://beepy.io/privacy) · [Terms of Service](https://beepy.io/terms).
- **Security:** report problems privately, as [`SECURITY.md`](SECURITY.md) describes. Never in a public issue.
- **Getting help:** [docs](https://docs.beepy.io/cli) for how-to; [Beepy support](https://beepy.io/support) for your account, billing or delivery; [issues](https://github.com/beepyio/beepy-cli/issues) for a bug in the CLI or the SDK.
- **Contributing:** see [`CONTRIBUTING.md`](CONTRIBUTING.md) (setup, testing a build) and the [Code of Conduct](CODE_OF_CONDUCT.md).
- **License:** [MIT](LICENSE). Copyright (c) 2026 Joystery LTD. The Beepy name and logos are trademarks of Joystery LTD and are not covered by the code license.
