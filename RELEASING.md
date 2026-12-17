# Releasing

How a Beepy CLI release is built, and what is still switched off. Releases are cut by the maintainers only.

## What a release ships

| Channel        | What                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------- |
| npm            | `@beepyio/sdk` and `@beepyio/cli` (the `beepy` command), same version, each with the LICENSE |
| GitHub Release | `beepy-{darwin,linux}-{arm64,x64}.tar.gz` (single-file program + LICENSE) and `SHA256SUMS`   |
| Install script | [`install/install.sh`](install/install.sh): picks the program, checks its SHA-256, no `sudo` |
| Homebrew tap   | `beepy.rb` for `beepyio/homebrew-tap`: downloads the release program and pins its SHA-256    |

Versions follow [SemVer](https://semver.org/): commands, flags, environment variables, exit codes and `--json` fields are the
public interface; human text is not. Every release is a plain `X.Y.Z` version on the npm `latest` tag and a GitHub Release that is
not marked as a pre-release, starting with `0.1.0`; there is no public `next` or beta channel. Until 1.0 a minor version may change
the public interface (the changelog says how). Tags (`vX.Y.Z`) are never moved: a mistake is fixed by a new release.

## Pipeline

1. Pull requests are squash-merged into `main` with [Conventional Commits](https://www.conventionalcommits.org/) titles.
2. **Release PR** (`.github/workflows/release-please.yml`, [release-please](https://github.com/googleapis/release-please)): opens
   or updates one pull request with the next version and the `CHANGELOG.md` entry. One version for the whole repository: it updates
   both `package.json` files, the CLI's pin on the SDK, `package-lock.json` and both `version.ts` files
   (`release-please-config.json`). The first Release PR is pinned to `0.1.0` (`release-as`); remove that line once it is out. The
   README shows the live npm version badge, so it needs no change.
3. **Release** (`.github/workflows/release.yml`): on a `vX.Y.Z` tag or by hand. It builds and checks everything a release ships:
   - npm: builds, packs (the LICENSE is copied in at pack time, and the CLI gets an `npm-shrinkwrap.json` made from
     `package-lock.json` by `scripts/shrinkwrap.ts`, so `npm install -g` gets the tested dependency tree), installs the tarballs into
     an empty project and runs `beepy` on Linux, macOS and Windows (`scripts/smoke-npm.ts`). The shrinkwrap names the SDK by its
     exact version on the registry, so the SDK is published before the CLI;
   - programs: builds them with [Bun](https://bun.sh) (`scripts/build-programs.ts`; macOS programs are built and signed ad hoc on
     macOS), installs each with `install/install.sh` from the built files and runs it (`scripts/smoke-program.sh`); Linux arm64 runs
     only once the repository is public;
   - `SHA256SUMS`, the Homebrew formula (`scripts/formula.ts`) and the install script as one artifact;
   - `npm publish --dry-run` on the `latest` dist-tag (a pre-release version such as `1.2.0-beta.1` fails the job), and a summary of what a release would publish.

## Switched off until the first release

Today nothing can publish: the Release PR workflow runs by hand and never tags or makes a GitHub Release (`skip-github-release`),
and the Release workflow has no token, no `id-token` permission and only runs `npm publish --dry-run`. Before the first release,
a reviewed change switches it on, after these settings are in place (names only; no secret is stored in this repository):

- **npm:** organization `beepyio` with 2FA for every member. A trusted publisher (GitHub Actions, repository
  `beepyio/beepy-cli`, workflow `release.yml`, environment `release`) for both packages, so publishing needs no token and gets
  provenance. npm sets trusted publishers up on a package that exists: the first publish of each package is done once by hand by a
  maintainer (from the dry run's tarballs, `--tag latest`), or with a short-lived granular token in the secret `NPM_TOKEN` that is
  deleted right after.
- **GitHub environment `release`** with a required reviewer; the publish job runs in it with `id-token: write` (npm),
  `contents: write` (GitHub Release) and `attestations: write` (build provenance for the programs).
- **Release PR:** the repository setting "Allow GitHub Actions to create and approve pull requests". Pull requests opened with the
  workflow token start no CI: close and reopen the Release PR once (or give the action a GitHub App token).
- **Homebrew tap** `beepyio/homebrew-tap`: a scheduled workflow there reads the newest public release and opens a pull request with
  its `beepy.rb`, so this repository holds no credential for the tap.
- **`https://beepy.io/install.sh`** serves `install/install.sh` from the newest release tag.

## Trying the pipeline

Run **Release (dry run)** from the Actions tab on any branch. Locally, with Bun installed and after `npm run build`:

```sh
node scripts/smoke-npm.ts                                  # pack, install, run beepy from the tarballs
node scripts/build-programs.ts linux-x64                   # macOS targets need a Mac
BEEPY_DOWNLOAD_URL="file://$PWD/release" BEEPY_INSTALL_DIR="$PWD/release/bin" sh install/install.sh
scripts/smoke-program.sh release/bin/beepy 0.0.0
```
