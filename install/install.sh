#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Joystery Ltd
# Installs the beepy command line tool (macOS and Linux) from its GitHub release, after checking the SHA-256 of the download
# and, when the GitHub CLI (gh) is here and signed in, that this repository's own release run built it.
#
#   curl -fsSL https://beepy.io/install.sh | sh
#   curl -fsSL https://beepy.io/install.sh | BEEPY_VERSION=1.2.3 sh
#
# Settings, all optional:
#   BEEPY_VERSION       the release to install, e.g. 1.2.3 (default: the latest release)
#   BEEPY_INSTALL_DIR   where the beepy program goes (default: ~/.local/bin); never needs sudo
#   BEEPY_DOWNLOAD_URL  a folder holding the release files instead of GitHub (an https mirror, or file:// for testing)
#
# Windows: use npm (npm install -g @beepyio/cli). Source and releases: https://github.com/beepyio/beepy-cli
set -eu

REPO_NAME="beepyio/beepy-cli"
REPO="https://github.com/$REPO_NAME"

say() { printf '%s\n' "$*"; }
fail() {
  printf 'beepy install: %s\n' "$*" >&2
  exit 1
}

detect_target() {
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "this installer is for macOS and Linux. On Windows: npm install -g @beepyio/cli" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "no beepy program for $(uname -m). Install with npm instead: npm install -g @beepyio/cli" ;;
  esac
  # A shell running under Rosetta reports x86_64 on an Apple silicon Mac: take the native program.
  if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    arch=arm64
  fi
  if [ "$os" = linux ] && is_musl; then
    fail "the beepy program needs glibc; this system uses musl (Alpine?). Install with npm instead: npm install -g @beepyio/cli"
  fi
  target="$os-$arch"
}

is_musl() {
  for loader in /lib/ld-musl-*; do
    [ -e "$loader" ] && return 0
  done
  ldd --version 2>&1 | grep -qi musl
}

# The version becomes a part of the download address, so nothing but a version may be in it (no "/" or "..").
check_version() {
  case "$version" in
    latest) return ;;
    *[!0-9A-Za-z.-]*) ;;
    *) if printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'; then return; fi ;;
  esac
  fail "BEEPY_VERSION must be a release version such as 1.2.3, or latest"
}

# wget's own --https-only counts for recursive downloads only, so redirects are followed here: https ones, at most 5.
wget_https() { # url file
  next="$1"
  hops=0
  while [ "$hops" -le 5 ]; do
    case "$next" in
      https://*) ;;
      *) fail "the download was sent to an address that is not https. Nothing was installed." ;;
    esac
    if answer="$(wget -S --max-redirect=0 --tries=3 -O "$2" "$next" 2>&1)"; then return 0; fi
    next="$(printf '%s\n' "$answer" | tr -d '\r' | awk 'tolower($1) == "location:" { to = $2 } END { print to }')"
    [ -n "$next" ] || return 1
    hops=$((hops + 1))
  done
  return 1
}

download() { # url file
  if command -v curl >/dev/null 2>&1; then
    curl --proto "$PROTO" --tlsv1.2 -fsSL --retry 3 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    [ "$PROTO" = "=https" ] || fail "file:// downloads need curl"
    wget_https "$1" "$2"
  else
    fail "curl or wget is needed to download beepy"
  fi
}

sha256_of() { # file
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print $NF}'
  else
    fail "sha256sum, shasum or openssl is needed to check the download"
  fi
}

# SHA256SUMS comes from the same place as the program. The build provenance does not: GitHub signs it for the release run.
check_provenance() { # file
  [ "$PROTO" = "=https" ] || return 0
  if command -v gh >/dev/null 2>&1 && gh attestation verify --help >/dev/null 2>&1 &&
    gh auth status --hostname github.com >/dev/null 2>&1; then
    gh attestation verify "$1" --repo "$REPO_NAME" >/dev/null 2>&1 ||
      fail "GitHub does not confirm that $REPO_NAME built $archive. Nothing was installed. Try again; if it repeats, report it: $REPO/security"
    say "Build provenance checked: $REPO_NAME"
  else
    say "Build provenance not checked: that needs the GitHub CLI, signed in (gh auth login)."
  fi
}

path_hint() {
  case ":$PATH:" in
    *":$INSTALL_DIR:"*) return ;;
  esac
  say ""
  say "$INSTALL_DIR is not on your PATH. Add it, then open a new terminal:"
  case "${SHELL:-}" in
    */zsh) say "  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> ~/.zshrc" ;;
    */fish) say "  fish_add_path $INSTALL_DIR" ;;
    *) say "  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> ~/.profile" ;;
  esac
}

main() {
  version="${BEEPY_VERSION:-latest}"
  version="${version#v}"
  check_version
  INSTALL_DIR="${BEEPY_INSTALL_DIR:-$HOME/.local/bin}"
  detect_target

  if [ -n "${BEEPY_DOWNLOAD_URL:-}" ]; then
    base="${BEEPY_DOWNLOAD_URL%/}"
  elif [ "$version" = latest ]; then
    base="$REPO/releases/latest/download"
  else
    base="$REPO/releases/download/v$version"
  fi
  case "$base" in
    https://*) PROTO="=https" ;;
    file://*) PROTO="=file" ;;
    *) fail "BEEPY_DOWNLOAD_URL must start with https:// (or file:// for testing)" ;;
  esac

  archive="beepy-$target.tar.gz"
  tmp="$(mktemp -d 2>/dev/null || mktemp -d -t beepy)"
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 130' INT TERM

  say "Downloading beepy ($version, $target)..."
  download "$base/$archive" "$tmp/$archive" || fail "could not download $base/$archive"
  download "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "could not download $base/SHA256SUMS"

  expected="$(awk -v f="$archive" '$2 == f || $2 == "*" f {print $1}' "$tmp/SHA256SUMS")"
  [ -n "$expected" ] || fail "SHA256SUMS lists no $archive"
  actual="$(sha256_of "$tmp/$archive")"
  if [ "$actual" != "$expected" ]; then
    fail "SHA-256 mismatch for $archive (expected $expected, got $actual). Nothing was installed. Try again; if it repeats, report it: $REPO/security"
  fi
  say "SHA-256 checked: $actual"
  check_provenance "$tmp/$archive"

  tar -xzf "$tmp/$archive" -C "$tmp" beepy || fail "could not unpack $archive"
  mkdir -p "$INSTALL_DIR" || fail "could not create $INSTALL_DIR; set BEEPY_INSTALL_DIR to a folder you can write"
  # Copy beside the old program, then rename over it: a beepy that is running keeps working.
  cp "$tmp/beepy" "$INSTALL_DIR/.beepy.$$" || fail "could not write to $INSTALL_DIR; set BEEPY_INSTALL_DIR to a folder you can write"
  chmod 755 "$INSTALL_DIR/.beepy.$$"
  mv -f "$INSTALL_DIR/.beepy.$$" "$INSTALL_DIR/beepy"

  installed="$("$INSTALL_DIR/beepy" --version 2>/dev/null)" || fail "beepy was installed to $INSTALL_DIR/beepy but does not start"
  say "Installed beepy $installed to $INSTALL_DIR/beepy"
  path_hint
  say ""
  say "Next: beepy login"
}

main "$@"
