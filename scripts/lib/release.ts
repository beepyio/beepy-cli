// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
/** Release helpers shared by the scripts and their tests: no file or process access here. */

export const REPO_URL = "https://github.com/beepyio/beepy-cli";

/** The programs a release ships, as Homebrew sees them: `<os>-<arch>` → (on_macos | on_linux, on_arm | on_intel). */
const PLATFORMS = [
  { target: "darwin-arm64", os: "on_macos", cpu: "on_arm" },
  { target: "darwin-x64", os: "on_macos", cpu: "on_intel" },
  { target: "linux-arm64", os: "on_linux", cpu: "on_arm" },
  { target: "linux-x64", os: "on_linux", cpu: "on_intel" },
] as const;

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Reads a `sha256sum` listing ("<hex>  <file>", or "<hex> *<file>") into file → hex. */
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const [, sha, file] = /^([0-9a-f]{64}) [ *](\S+)$/.exec(line.trim()) ?? [];
    if (sha === undefined || file === undefined) throw new Error(`Not a SHA256SUMS line: ${line}`);
    sums.set(file, sha);
  }
  return sums;
}

/** The release folder URL that holds a version's files. */
export function releaseUrl(version: string): string {
  return `${REPO_URL}/releases/download/v${version}`;
}

/** The Homebrew formula for one release: it downloads the program for the machine and pins its SHA-256. */
export function renderFormula(
  version: string,
  sums: ReadonlyMap<string, string>,
  baseUrl = releaseUrl(version),
): string {
  if (!SEMVER.test(version)) throw new Error(`Not a release version: ${version}`);
  const block = (os: string) =>
    PLATFORMS.filter((p) => p.os === os)
      .map((p) => {
        const file = `beepy-${p.target}.tar.gz`;
        const sha = sums.get(file);
        if (sha === undefined) throw new Error(`SHA256SUMS lists no ${file}`);
        return [
          `    ${p.cpu} do`,
          `      url "${baseUrl}/${file}"`,
          `      sha256 "${sha}"`,
          "    end",
        ].join("\n");
      })
      .join("\n");
  return `# Generated from the release's SHA256SUMS by scripts/formula.ts in beepyio/beepy-cli; do not edit by hand.
class Beepy < Formula
  desc "Send posts and asks from the command line to you and your team in the Beepy app"
  homepage "${REPO_URL}"
  version "${version}"
  license "MIT"

  livecheck do
    url :stable
    strategy :github_latest
  end

  on_macos do
${block("on_macos")}
  end

  on_linux do
${block("on_linux")}
  end

  def install
    bin.install "beepy"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/beepy --version")
  end
end
`;
}
