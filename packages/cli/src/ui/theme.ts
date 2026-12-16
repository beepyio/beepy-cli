// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Background } from "./style.js";

type Env = Readonly<Record<string, string | undefined>>;

/** How long the terminal has to answer the background query before the next way is tried. */
export const QUERY_TIMEOUT_MS = 45;
/** Below this relative luminance (WCAG) a background is dark. */
const DARK_BELOW = 0.25;

/** `BEEPY_THEME=dark|light` names the background; anything else is left out. */
export function themeFromEnv(env: Env): Background | null {
  const value = (env.BEEPY_THEME ?? "").trim().toLowerCase();
  return value === "dark" || value === "light" ? value : null;
}

/** The background from `COLORFGBG` ("fg;bg", the last number): 0–6 and 8 dark, 7 and 9–15 light, else unknown. */
export function fromColorFgBg(env: Env): Background | null {
  const raw = (env.COLORFGBG ?? "").split(";").at(-1)?.trim() ?? "";
  if (!/^\d{1,2}$/.test(raw)) return null;
  const bg = Number(raw);
  if (bg > 15) return null;
  return bg === 7 || bg >= 9 ? "light" : "dark";
}

/**
 * The colour in a terminal's answer to OSC 11 (`ESC ] 11 ; rgb:RRRR/GGGG/BBBB` ended by BEL or ST), as 0–1 channels;
 * null when there is none. Each channel has 1 to 4 hex digits.
 */
export function parseOsc11(reply: string): readonly [number, number, number] | null {
  const match =
    // eslint-disable-next-line no-control-regex -- the answer is an escape sequence
    /\x1b\]11;rgba?:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})(?:\/[0-9a-f]{1,4})?(?:\x07|\x1b\\)/i.exec(
      reply,
    );
  if (match === null) return null;
  const channel = (hex: string) => parseInt(hex, 16) / (16 ** hex.length - 1);
  return [channel(match[1] ?? "0"), channel(match[2] ?? "0"), channel(match[3] ?? "0")];
}

/** WCAG 2.1 relative luminance of sRGB channels in 0–1. */
export function luminance([r, g, b]: readonly [number, number, number]): number {
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function polarityOf(rgb: readonly [number, number, number]): Background {
  return luminance(rgb) < DARK_BELOW ? "dark" : "light";
}

/**
 * The terminal may be asked: a person at an interactive local terminal (stdin and a coloured stream are terminals),
 * not a `dumb` one, not GNU screen (it does not pass the question on), not over SSH, not CI.
 */
export function mayQuery(o: {
  readonly env: Env;
  readonly platform: NodeJS.Platform;
  readonly stdinIsTTY: boolean;
  readonly coloredTTY: boolean;
  /** On a CI runner (core/ci.ts). */
  readonly ci: boolean;
}): boolean {
  const { env } = o;
  if (!o.stdinIsTTY || !o.coloredTTY || o.platform === "win32" || o.ci) return false;
  const term = env.TERM ?? "";
  if (term === "" || term === "dumb") return false;
  // Over SSH the answer may come after the wait and leak into the shell: the next ways decide there.
  if (env.SSH_CONNECTION !== undefined || env.SSH_TTY !== undefined) return false;
  return env.STY === undefined && !(term.startsWith("screen") && env.TMUX === undefined);
}

/**
 * The background, first answer wins: `BEEPY_THEME` → the terminal's answer to OSC 11 → `COLORFGBG` → unknown (null;
 * never guessed dark). Asked only when some output is coloured (`colored`): `--json`, `--no-color`, `NO_COLOR` and
 * streams that are not terminals never get here.
 */
export async function detectBackground(o: {
  readonly env: Env;
  readonly platform: NodeJS.Platform;
  readonly stdinIsTTY: boolean;
  readonly colored: boolean;
  readonly coloredTTY: boolean;
  readonly ci: boolean;
  readonly query: (timeoutMs: number) => Promise<string | null>;
}): Promise<Background | null> {
  if (!o.colored) return null;
  const named = themeFromEnv(o.env);
  if (named !== null) return named;
  if (mayQuery(o)) {
    const rgb = parseOsc11((await o.query(QUERY_TIMEOUT_MS)) ?? "");
    if (rgb !== null) return polarityOf(rgb);
  }
  return fromColorFgBg(o.env);
}
