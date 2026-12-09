// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
/** Prefix of a Beepy key (`bpy_live_`, `bpy_test_`, `bpy_dev_`), or "" when the key has none. */
export function keyPrefix(key: string): string {
  return /^bp[a-z]_[a-z]+_/.exec(key)?.[0] ?? "";
}

/** The parts of a key that may be shown: its prefix and its last 4 characters, never more. */
export function keyHint(key: string): { readonly prefix: string; readonly last4: string } {
  return { prefix: keyPrefix(key), last4: key.length > 8 ? key.slice(-4) : "" };
}

/** An API key as the user may paste it: `bpy_` + letters, digits, `_` and `-`; at most 128 characters. */
export function isApiKeyShape(key: string): boolean {
  return /^bpy_[A-Za-z0-9_-]{8,124}$/.test(key);
}
