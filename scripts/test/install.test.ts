// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Runs install/install.sh with stand-ins for curl, wget and gh on a PATH that holds nothing else: no network.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../../install/install.sh");
const RELEASE = "https://github.com/beepyio/beepy-cli/releases";

/** What install.sh uses besides curl, wget and gh. The checksum tools are three names for one job. */
const TOOLS = [
  ..."awk cat chmod cp cut dirname env grep gzip head mkdir mktemp mv rm sed sh sort tail tar tr".split(
    " ",
  ),
  ..."uname ldd sysctl sha256sum shasum openssl".split(" "),
];

/** Links, not wrapper scripts: macOS checks every new program file once, which takes a third of a second each. */
const tools = mkdtempSync(join(tmpdir(), "beepy-install-tools-"));
for (const tool of process.platform === "win32" ? [] : TOOLS) {
  const found = spawnSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" });
  const path = found.stdout.trim();
  if (path.startsWith("/")) symlinkSync(path, join(tools, tool));
}
afterAll(() => {
  rmSync(tools, { recursive: true, force: true });
});

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function executable(path: string, text: string) {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** A computer with a release to download. `log` holds one line per call of a stand-in. */
function computer(fakes: { curl?: string; wget?: string; gh?: string }) {
  const root = mkdtempSync(join(tmpdir(), "beepy-install-test-"));
  made.push(root);
  const bin = join(root, "bin");
  const files = join(root, "release");
  const target = join(root, "installed");
  const log = join(root, "log");
  mkdirSync(bin);
  mkdirSync(files);
  writeFileSync(log, "");
  executable(join(files, "beepy"), "#!/bin/sh\necho 1.2.3\n");
  const os = process.platform === "darwin" ? "darwin" : "linux";
  const archive = `beepy-${os}-${process.arch === "arm64" ? "arm64" : "x64"}.tar.gz`;
  const packed = spawnSync("tar", ["-czf", join(files, archive), "-C", files, "beepy"]);
  expect(packed.status).toBe(0);
  const sum = createHash("sha256")
    .update(readFileSync(join(files, archive)))
    .digest("hex");
  writeFileSync(join(files, "SHA256SUMS"), `${sum}  ${archive}\n`);
  for (const [name, body] of Object.entries(fakes))
    executable(
      join(bin, name),
      `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "${log}"\nfiles="${files}"\n${body}\n`,
    );
  const install = (env: Record<string, string> = {}) => {
    const ran = spawnSync("/bin/sh", [SCRIPT], {
      encoding: "utf8",
      env: { PATH: `${bin}:${tools}`, HOME: root, BEEPY_INSTALL_DIR: target, ...env },
    });
    return {
      status: ran.status,
      text: ran.stdout + ran.stderr,
      calls: readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== ""),
      installed: existsSync(join(target, "beepy")),
    };
  };
  return { install, archive, files };
}

/** Copies the asked file: the address is the last argument, the target the one after -o. */
const CURL = `while [ $# -gt 1 ]; do [ "$1" = -o ] && to="$2"; shift; done
cp "$files/\${1##*/}" "$to"`;

/** GNU wget with -S --max-redirect=0: a redirect is an error, its address is in the headers. REDIRECT is where to. */
const wget = (redirect: string) => `while [ $# -gt 1 ]; do [ "$1" = -O ] && to="$2"; shift; done
case "$1" in
  https://github.com/*) printf '  HTTP/1.1 302 Found\\r\\n  Location: ${redirect}/%s\\r\\n0 redirections exceeded.\\n' "\${1##*/}" >&2; exit 8 ;;
  *) cp "$files/\${1##*/}" "$to" ;;
esac`;

const gh = (o: { signedIn: boolean; verifies: boolean }) => `case "$1 $2" in
  "attestation verify") [ "$3" = --help ] || exit ${o.verifies ? "0" : "1"} ;;
  "auth status") exit ${o.signedIn ? "0" : "1"} ;;
  *) exit 1 ;;
esac`;

describe.skipIf(process.platform === "win32")("install.sh", () => {
  it("installs the latest release, or the version BEEPY_VERSION names, with or without its v", () => {
    const { install, archive } = computer({ curl: CURL });
    const latest = install();
    expect(latest.status, latest.text).toBe(0);
    expect(latest.installed).toBe(true);
    expect(latest.calls.join("\n")).toContain(`${RELEASE}/latest/download/${archive}`);
    for (const version of ["1.2.3", "v1.2.3", "1.2.3-beta.1"]) {
      const named = install({ BEEPY_VERSION: version });
      expect(named.status, named.text).toBe(0);
      expect(named.calls.join("\n")).toContain(
        `${RELEASE}/download/v${version.replace(/^v/, "")}/${archive}`,
      );
    }
  });

  it("refuses a BEEPY_VERSION that is not a version, before any download", () => {
    const { install } = computer({ curl: CURL });
    for (const version of [
      "../../../../someone/else/releases/download/v1.2.3",
      "1.2.3/../../v0.0.1",
      "1.2.3?x=1",
      "1.2.3\n../../else",
      "1.2.3 --output /tmp/x",
      "$(id)",
      "..",
      "1.2",
      "v",
      "main",
    ]) {
      const ran = install({ BEEPY_VERSION: version });
      expect(ran.status, version).toBe(1);
      expect(ran.text).toContain("BEEPY_VERSION must be a release version such as 1.2.3");
      expect(ran.calls).toEqual([]);
      expect(ran.installed).toBe(false);
    }
  });

  it("installs nothing when the SHA-256 is another one", () => {
    const { install, files } = computer({ curl: CURL });
    const sums = join(files, "SHA256SUMS");
    writeFileSync(sums, readFileSync(sums, "utf8").replace(/^.{8}/, "00000000"));
    const ran = install();
    expect(ran.status).toBe(1);
    expect(ran.text).toContain("SHA-256 mismatch");
    expect(ran.installed).toBe(false);
  });

  it("asks a signed-in GitHub CLI for the build provenance, and installs nothing when it is not confirmed", () => {
    const good = computer({ curl: CURL, gh: gh({ signedIn: true, verifies: true }) });
    const ran = good.install();
    expect(ran.status, ran.text).toBe(0);
    expect(ran.text).toContain("Build provenance checked: beepyio/beepy-cli");
    expect(ran.calls.at(-1)).toMatch(
      new RegExp(`^gh attestation verify /.*/${good.archive} --repo beepyio/beepy-cli$`),
    );
    const bad = computer({ curl: CURL, gh: gh({ signedIn: true, verifies: false }) }).install();
    expect(bad.status).toBe(1);
    expect(bad.text).toContain("Nothing was installed");
    expect(bad.installed).toBe(false);
  });

  it("says that the provenance was not checked without a signed-in GitHub CLI, and installs", () => {
    for (const fakes of [
      { curl: CURL },
      { curl: CURL, gh: gh({ signedIn: false, verifies: true }) },
    ]) {
      const ran = computer(fakes).install();
      expect(ran.status, ran.text).toBe(0);
      expect(ran.text).toContain("Build provenance not checked");
      expect(ran.installed).toBe(true);
    }
  });

  it("follows wget's redirects to https only", () => {
    const good = computer({ wget: wget("https://files.example.test") }).install();
    expect(good.status, good.text).toBe(0);
    expect(good.installed).toBe(true);
    expect(good.calls.every((call) => call.includes("--max-redirect=0"))).toBe(true);
    const plain = computer({ wget: wget("http://files.example.test") }).install();
    expect(plain.status).toBe(1);
    expect(plain.text).toContain("not https");
    expect(plain.calls).toHaveLength(1);
    expect(plain.installed).toBe(false);
  });

  it("stops after five redirects, and when the server gives no file", () => {
    const loop = computer({ wget: wget("https://github.com/again") }).install();
    expect(loop.status).toBe(1);
    expect(loop.calls).toHaveLength(6);
    const missing = computer({ wget: "echo '  HTTP/1.1 404 Not Found' >&2; exit 8" }).install();
    expect(missing.status).toBe(1);
    expect(missing.text).toContain("could not download");
    expect(missing.calls).toHaveLength(1);
  });
});
