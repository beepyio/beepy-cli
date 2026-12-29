# Releasing

How a Beepy CLI release is built and published. Releases are cut by the maintainers only.

## What a release ships

| Channel        | What                                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------- |
| npm            | `@beepyio/sdk` and `@beepyio/cli` (the `beepy` command), same version, with the LICENSE and provenance          |
| GitHub Release | `beepy-{darwin,linux}-{arm64,x64}.tar.gz` (program + LICENSE, attested), `SHA256SUMS`, `beepy.rb`, `install.sh` |
| Install script | [`install/install.sh`](install/install.sh): picks the program, checks its SHA-256 and provenance, no `sudo`     |
| Homebrew tap   | `beepy.rb` for `beepyio/homebrew-tap`: downloads the release program and pins its SHA-256                       |

Versions follow [SemVer](https://semver.org/): commands, flags, environment variables, exit codes and `--json` fields are the
public interface; human text is not. Every release is a plain `X.Y.Z` version on the npm `latest` tag and a GitHub Release that is
not marked as a pre-release, starting with `0.1.0`; there is no public `next` or beta channel. Until 1.0 a minor version may change
the public interface (the changelog says how). Tags (`vX.Y.Z`) are never moved: a mistake is fixed by a new release.

## Pipeline

1. Pull requests are squash-merged into `main` with [Conventional Commits](https://www.conventionalcommits.org/) titles.
2. **Release PR** (`.github/workflows/release-please.yml`, [release-please](https://github.com/googleapis/release-please)): opens
   or updates one pull request with the next version and the `CHANGELOG.md` entry. One version for the whole repository: it updates
   both `package.json` files, the CLI's pin on the SDK, `package-lock.json` and both `version.ts` files
   (`release-please-config.json`). The version comes from the commits since the last release: until 1.0, a `feat` or a breaking
   change raises the minor version (`bump-minor-pre-major`) and any other change the changelog shows (`fix`, `perf`, `deps`,
   `revert`) the patch version; commits that are only `docs`, `chore`, `refactor`, `test`, `build` or `ci` make no Release PR. The README shows the live npm version badge, so it needs no change.
3. **Release** (`.github/workflows/release.yml`): started on the new tag by the Release PR workflow, or by hand. It builds and
   checks everything a release ships:
   - npm: builds, packs (the LICENSE is copied in at pack time, and the CLI gets an `npm-shrinkwrap.json` made from
     `package-lock.json` by `scripts/shrinkwrap.ts`, so `npm install -g` gets the tested dependency tree), installs the tarballs into
     an empty project and runs `beepy` on Linux, macOS and Windows (`scripts/smoke-npm.ts`). The shrinkwrap names the SDK by its
     exact version on the registry, so the SDK is published before the CLI;
   - programs: builds them with [Bun](https://bun.sh) (`scripts/build-programs.ts`; macOS programs are built and signed ad hoc on
     macOS), installs each with `install/install.sh` from the built files and runs it (`scripts/smoke-program.sh`); Linux arm64 runs
     only once the repository is public;
   - both smoke tests start `beepy mcp` against a mock server and send `initialize` and more at once, as an agent does
     (`scripts/lib/mcp-smoke.ts`); a message without an answer stops the release;
   - `SHA256SUMS`, the Homebrew formula (`scripts/formula.ts`) and the install script as one artifact;
   - `npm publish --dry-run` on the `latest` dist-tag (a pre-release version such as `1.2.0-beta.1` fails the job), and a summary of what a release would publish.
4. **Publish** (the last job of `release.yml`, see below): npm, then the GitHub Release.

## What is on

- **CI** tests on Linux and Windows with Node.js 22 and 24.
- **macOS** tests on macOS with Node.js 24: weekly, on a manual run and on pull requests that change more than words (`*.md`,
  `LICENSE`, `.github/assets/`), not on a push. It starts a second workflow, **Test on macOS**, waits for it and fails when a
  step failed there. On a pull request that test takes the newest commit of the branch, not its merge with `main`. GitHub has
  few macOS machines: when none is free, **macOS** stays green with the notice "Not tested on macOS" and deletes the empty run.
  A pull request from a fork cannot start the test and gets the same notice. **Before a release, check that the test on macOS
  ran and passed on what is released**: start **macOS** by hand on `main`; its job must say "The tests passed on macOS". The
  Release workflow tries the packages and programs on macOS again.
- **Runs on a Release PR** are deleted by the Release PR workflow while they wait for an approval; GitHub would report them as
  failed at the merge. To run the checks on a Release PR anyway, close and reopen it by hand.
- **Release PR** runs on every push to `main`. Merging the Release PR tags `vX.Y.Z` at once (`force-tag-creation`), makes a
  **draft** GitHub Release with the changelog (`draft`), and starts **Release** on that tag with `publish` on (a tag or
  release made with the workflow token starts no workflow by itself).
- **Release** with `publish` on runs every job above and then **Publish**, in the GitHub environment `release`, where it waits
  for a reviewer. Publish:
  1. checks the files against `SHA256SUMS` and attests the four programs (build provenance:
     `gh attestation verify beepy-darwin-arm64.tar.gz --repo beepyio/beepy-cli`; `install.sh` runs the same check when the
     GitHub CLI is there and signed in);
  2. publishes `@beepyio/sdk`, then `@beepyio/cli`, on `latest` with `--provenance`, through npm trusted publishing. There is
     no npm token: none is stored, and the workflow reads none;
  3. uploads the programs, `SHA256SUMS`, `beepy.rb` and `install.sh` to the draft and publishes it as the latest release, not
     a pre-release. The draft stays hidden until its files are there, so `install.sh` never meets an empty latest release.
- No job of **Release** restores an npm cache, so what a release ships never comes from a cache that another run wrote.
- Only Publish can write (`contents: write`, `id-token: write`, `attestations: write`) and it runs no package scripts; every
  other job reads. A run that asks to publish anywhere but a `vX.Y.Z` tag on `main` in a public repository, or while the
  `release` environment lacks its reviewer or its tag rule, fails in **Release gate**.
- Re-running is safe: a version already on npm with the same tarball is skipped (a different tarball fails), and a published
  GitHub Release with the same `SHA256SUMS` is left as it is (different files fail: tags are never moved). Use **Re-run failed
  jobs**, so the files of the first attempt are the ones published.
- If the Release PR workflow could not start it, start **Release** by hand on the tag with `publish` on.

## Before the first release

Settings only a maintainer can make, in this order (names only; no secret is stored in this repository). Steps 1 to 8 are
done (`0.1.0` and `0.1.1`, 2026-12-21); step 9 is still open.

1. **npm:** organization `beepyio`, two-factor authentication required for every member.
2. **Repository public**, after a secret scan of the whole history. npm provenance, the attestations and the Linux arm64 test
   need a public repository; until then Release gate stops every publish run.
3. **GitHub environment `release`:** a required reviewer; deployment branches and tags: tags `v*.*.*` only (Release gate
   checks both). A tag ruleset on `v*` that blocks updates and deletions keeps tags from moving.
4. **Actions setting** "Allow GitHub Actions to create and approve pull requests", before this workflow reaches `main` (the
   Release PR workflow runs on that push). Pull requests opened with the workflow token start no CI: close and reopen the
   Release PR once (or give the action a GitHub App token).
5. **The first npm publish (0.1.0).** Done: npm adds a trusted publisher only to a package that exists, so 0.1.0 went out with
   a one-day access token, revoked right after. That way is closed: the workflow reads no token, every later version goes out
   through step 7.
6. **Merge the Release PR** (pinned to `0.1.0` by `release-as`) and approve Publish once every job is green. Then remove the
   `release-as` line in a pull request. Done: `0.1.0` is out and `release-as` is gone.
7. **Trusted publishers** on both packages (npmjs.com → package → Settings → Trusted publishing): GitHub Actions, repository
   `beepyio/beepy-cli`, workflow `release.yml`, environment `release`, allowed action **npm publish** (a new configuration
   allows only `npm stage publish` unless it is ticked). Done: `0.1.1` went out this way. A changed or new configuration
   expires unless it publishes within 2 days, so change one only when the next release is ready. Both packages must stay on
   "Require two-factor authentication and disallow tokens".
8. **Homebrew tap** `beepyio/homebrew-tap` (once 0.1.0 is out): a scheduled workflow there reads the newest release and opens a
   pull request with its `beepy.rb`, so this repository holds no credential for the tap. Done: see
   [Homebrew tap](#homebrew-tap).
9. **`https://beepy.io/install.sh`** (once 0.1.0 is out) serves `install.sh` from the newest release
   (`https://github.com/beepyio/beepy-cli/releases/latest/download/install.sh`).

## Homebrew tap

`Formula/beepy.rb` in [`beepyio/homebrew-tap`](https://github.com/beepyio/homebrew-tap) follows the releases by itself: its
workflow `follow-releases.yml` runs once a day (and by hand from its Actions tab) with only that repository's own token. It:

1. reads the newest release of this repository (not a draft or a pre-release) and downloads its `beepy.rb` and `SHA256SUMS`;
2. stops if `Formula/beepy.rb` is already the same file;
3. checks the new formula: its version is the tag's, every download URL points at that tag, and every `sha256` is the one in
   `SHA256SUMS`;
4. opens a pull request `feat: update beepy to X.Y.Z` from the branch `beepy-X.Y.Z` (one per version; while that branch
   exists, later runs leave it alone).

A maintainer reviews and merges that pull request; `brew upgrade beepy` then gets the new version. The tap needs the Actions
setting "Allow GitHub Actions to create and approve pull requests". GitHub turns off scheduled workflows in a public repository
after 60 days without activity: if releases are further apart, turn the workflow on again in the tap's Actions tab, or run it
by hand after a release.

## Trying the pipeline

Run **Release** from the Actions tab on any branch with `publish` off (the default): a dry run that publishes nothing.
Locally, with Bun installed and after `npm run build`:

```sh
node scripts/smoke-npm.ts                                  # pack, install, run beepy from the tarballs
node scripts/build-programs.ts linux-x64                   # macOS targets need a Mac
BEEPY_DOWNLOAD_URL="file://$PWD/release" BEEPY_INSTALL_DIR="$PWD/release/bin" sh install/install.sh
scripts/smoke-program.sh release/bin/beepy 0.0.0
```
