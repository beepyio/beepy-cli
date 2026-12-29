# Contributing

Thanks for helping to improve the Beepy CLI and the TypeScript client for the Beepy API (`@beepyio/sdk`). It is not a push SDK
for your own app. Larger changes are easier to agree on in an issue before a pull request.

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE) of this repository, and that you
follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems go through the [security policy](SECURITY.md), never an issue.

## Setup

You need Node.js 22.18 or later (24 recommended) and npm. Users need 22.12; contributors need 22.18 because the `.ts` scripts
run in Node without a build step.

```sh
git clone https://github.com/beepyio/beepy-cli.git
cd beepy-cli
npm ci
npm run build
node packages/cli/dist/bin/beepy.js --help
```

## Scripts

| Script                  | What it does                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| `npm run check`         | Everything CI checks: lint, format, types, tests with coverage, build, package check, audit |
| `npm run lint`          | ESLint (typescript-eslint strict, type-checked) including the import rules below            |
| `npm run format`        | Prettier; `npm run format:check` only checks                                                |
| `npm run typecheck`     | TypeScript in every package                                                                 |
| `npm test`              | Vitest; `npm run coverage` adds the coverage report (80 % minimum)                          |
| `npm run build`         | Compiles `packages/*/src` to `dist/`                                                        |
| `npm run check:package` | The packed packages' `exports` and types: publint and arethetypeswrong                      |
| `npm run build:test`    | A test version in `test-build/` (npm packages + this computer's program); see below         |
| `npm run generate`      | Regenerates the SDK types from `packages/sdk/openapi/public.v1.yaml`                        |
| `npm run secrets`       | Scans the git history for secrets (needs [gitleaks](https://github.com/gitleaks/gitleaks))  |

## Layout

```
packages/
  sdk/                    @beepyio/sdk: typed client for the Beepy public API
    openapi/              the published API contract (a copy, never edited by hand)
    scripts/              contract sync and its guard
    src/generated/        types generated from the contract (never edited by hand)
    src/                  client, version, public entry (index.ts)
  cli/                    @beepyio/cli: the `beepy` command
    src/bin/              process boundary: arguments, output streams, exit code
    src/program.ts        the command-line program and its global options
    src/commands/         one file per command
    src/core/             configuration, credentials, API access, exit codes (no terminal output, no text)
    src/ui/               terminal output: colors, symbols, JSON
    src/i18n/             every text the user sees, by key
install/install.sh        the curl installer (macOS, Linux): downloads a release program, checks its SHA-256 and provenance
scripts/                  release tooling: single-file programs, Homebrew formula, npm and program smoke tests
.github/workflows/        CI, macOS, release, Release PR, CodeQL, Scorecard, PR title check
```

Imports go one way, and ESLint enforces it: `bin → program → commands → core | ui | i18n`.

- `core/` never imports `commands/`, `ui/`, `i18n/`, `program.ts` or the argument parser, so it stays free of terminal code and text.
- `ui/` and `i18n/` never import `core/` or `commands/`; they render or hold what they are given.
- Only `core/` creates the API client; other folders import SDK types with `import type`.
- The SDK uses web APIs only (`fetch`, `URL`, `Request`): no Node.js built-ins, so it runs in Node.js, Bun, Deno and edge runtimes.

Source files, tests and scripts included, start with the license header `// SPDX-License-Identifier: MIT` and `// Copyright (c) 2026 Joystery Ltd` (under the shebang, if any); `npm run lint` checks it and `npx eslint --fix` adds it.

## Testing a build

You can try a change before it is released. Build a test version from your clone, after the [setup](#setup). Nothing is published.

```sh
npm run build:test
```

This writes the folder `test-build/` with:

- both npm packages (`@beepyio/sdk` and `@beepyio/cli`) as `.tgz` files;
- on macOS and Linux with [Bun](https://bun.sh) installed: the single-file `beepy` program for this computer.

The version is `<version>-test.<commits>.g<commit>`, with `.dirty` at the end when there are uncommitted changes. So `beepy --version` tells you which build you are running.

Install the two packages together, because the CLI needs the SDK from the same build. Or run the single-file program as it is:

```sh
npm install -g ./test-build/beepyio-sdk-*.tgz ./test-build/beepyio-cli-*.tgz
./test-build/beepy --version
```

To point the build at another API, set `BEEPY_API_URL` (`https://`, or `http://` for `localhost`):

```sh
BEEPY_API_URL=http://localhost:8000 beepy status
```

To check your input without a key or an API, add `--dry-run` to `send`, `ask`, `resolve` or `run`.

Remove the test version again:

```sh
npm uninstall -g @beepyio/cli @beepyio/sdk
```

## The API contract and the SDK

The SDK types are generated from the published contract of the Beepy public API, never written by hand, and `packages/sdk/openapi/public.v1.yaml` is a copy of that contract, never edited by hand either. A maintainer exports the contract from the Beepy API (its contract publisher writes the public `public.v1.yaml` to a file), then copies it in:

```sh
npm run openapi:sync -w @beepyio/sdk -- <published public.v1.yaml>
# or: BEEPY_OPENAPI_FILE=<published public.v1.yaml> npm run openapi:sync -w @beepyio/sdk
npm run generate
```

The argument wins over `BEEPY_OPENAPI_FILE`; an `https://` address works too. The sync runs the guard on the file first and refuses one that still holds comments or internal notes, leaving the copy as it was. CI fails when the generated types do not match the contract.

## Code

- TypeScript `strict`, no `any`; small functions with one job; comments say why, not what.
- Every behavior change has a test (Vitest, next to the package in `test/`).
- Every text the user sees comes from `packages/cli/src/i18n/`; dates and numbers are formatted for the user's locale.
- Exit codes and `--json` output are a public contract: never renumber a code or rename a field.
- No telemetry. The CLI talks only to the Beepy API address it is configured for (and, at most once a day in an interactive
  terminal, checks for a newer version).
- API keys are never printed in full, logged or written into tests and fixtures. Use made-up keys such as `bpy_test_example`.
- A new dependency needs a reason in the pull request: what it does, its license and its size. Fewer is better.

## Commits and pull requests

- Branch from `main`: `feat/<topic>` or `fix/<topic>`.
- Open a pull request against `main`. CI must be green and a maintainer reviews it. Pull requests are squash-merged.
- The pull request title becomes the commit on `main`, so it follows [Conventional Commits](https://www.conventionalcommits.org/):
  `feat(cli): add beepy send`, `fix(sdk): keep the base URL path`, `docs: explain exit codes`. Scopes: `cli`, `sdk`, `deps`.
- Releases are cut by the maintainers from `main`; [`RELEASING.md`](RELEASING.md) describes the pipeline.
