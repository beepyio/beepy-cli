<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/beepy-cli-lockup-color-on-dark.svg">
    <img alt="beepy. cli" src=".github/assets/beepy-cli-lockup-color-on-light.svg" height="56">
  </picture>
</p>

<p align="center">
  <strong>Get a ping on your phone when your terminal, script or CI needs you.</strong><br>
  Send notifications, ask yes / no questions and report runs from the command line.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Status: in development" src="https://img.shields.io/badge/status-in%20development-orange.svg">
</p>

<!-- Terminal demo (animated SVG) goes here before the first release. -->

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
| `beepy send "<title>" ["<text>"]`   | Send one post; reads the text from stdin when piped                                |
| `beepy ask "<title>"`               | Ask a question (options, free text or `--confirm`); `--wait` blocks until answered |
| `beepy run -- <command>`            | Run a command, report success or failure, keep its exit code                       |
| `beepy status`                      | Check the connection and the account                                               |

Every command supports `--json` for scripts and `--help` for details. Exit codes are stable and documented.

<!-- Full command reference links here once the docs site is live. -->

## Privacy

The CLI sends no telemetry. It talks only to the Beepy API, and, at most once a day in an interactive terminal, checks whether a newer version exists (turn this off with `BEEPY_NO_UPDATE_CHECK=1`; it is always off in CI).

## Security

Please do not open public issues for security problems. Report them privately as described in [`SECURITY.md`](SECURITY.md).

## Contributing

Contributions are welcome once the first release is out. [`CONTRIBUTING.md`](CONTRIBUTING.md) describes the setup, the layout and the pull request flow; commits follow [Conventional Commits](https://www.conventionalcommits.org/). Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

The code is released under the [MIT License](LICENSE). Copyright (c) 2026 Joystery LTD.
The Beepy name and logos are trademarks of Joystery LTD and are not covered by the code licence.
