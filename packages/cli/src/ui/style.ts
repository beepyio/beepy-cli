// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
/**
 * Colour roles for output, in three tiers: `primary` (the terminal's own foreground) for what happened, `muted` for
 * prose and labels, `subtle` for ids, times and separators; colour only as a signal. Meaning is always symbol + word.
 * `highlight` (bold) is the one value per block to match or type; `amber` is the brand dot (the wait pulse's last dot),
 * never text.
 */
export type Role =
  | "primary"
  | "muted"
  | "subtle"
  | "accent"
  | "success"
  | "warning"
  | "error"
  | "amber"
  | "highlight";

/** 0 none · 1 the theme's 16 colours · 2 xterm-256 · 3 truecolor. */
export type ColorLevel = 0 | 1 | 2 | 3;
export type Background = "light" | "dark";

type Env = Readonly<Record<string, string | undefined>>;

/** Colour level, first match wins. */
export function colorLevel(o: {
  readonly json: boolean;
  readonly noColor: boolean;
  readonly isTTY: boolean;
  readonly env: Env;
}): ColorLevel {
  const { env } = o;
  if (o.json) return 0;
  if ((env.NO_COLOR ?? "") !== "") return 0;
  if (o.noColor) return 0;
  const force = env.FORCE_COLOR;
  if (force !== undefined && force !== "0" && force !== "false") {
    return force === "2" ? 2 : force === "3" ? 3 : 1;
  }
  if (!o.isTTY) return 0;
  if (env.TERM === "dumb") return 0;
  if (env.COLORTERM === "truecolor" || env.COLORTERM === "24bit" || env.WT_SESSION !== undefined)
    return 3;
  if ((env.TERM ?? "").includes("256color")) return 2;
  return 1;
}

/** ASCII symbols when the locale is not UTF-8 or on the old Windows console. */
export function useAscii(env: Env, platform: NodeJS.Platform): boolean {
  if (platform === "win32") return env.WT_SESSION === undefined;
  const locale = [env.LC_ALL, env.LC_CTYPE, env.LANG].find((v) => v !== undefined && v !== "");
  return locale === undefined || !/utf-?8/i.test(locale);
}

/** Terminals known to show OSC 8 links; elsewhere a link is underlined text only. */
export function supportsHyperlinks(env: Env): boolean {
  const program = env.TERM_PROGRAM ?? "";
  if (["iTerm.app", "WezTerm", "vscode", "ghostty", "Hyper"].includes(program)) return true;
  if (env.WT_SESSION !== undefined || env.KITTY_WINDOW_ID !== undefined) return true;
  if (env.KONSOLE_VERSION !== undefined) return true;
  return Number(env.VTE_VERSION ?? "0") >= 5000;
}

const SYMBOLS = {
  ok: ["✓", "+"],
  err: ["✗", "x"],
  warn: ["!", "!"],
  pause: ["‖", "||"],
  arr: ["›", ">"],
  dot: ["·", "-"],
  ell: ["…", "..."],
  bullet: ["●", "*"],
} as const;
export type SymbolName = keyof typeof SYMBOLS;

type Polarity = Background | "unknown";
/** SGR parameters of a role at 16 colours, 256 colours and truecolor. */
type Codes = readonly [ansi16: string, x256: string, truecolor: string];

const x = (n: number) => `38;5;${String(n)}`;
const rgb = (hex: string) =>
  `38;2;${[1, 3, 5].map((i) => String(parseInt(hex.slice(i, i + 2), 16))).join(";")}`;
const same = (code: string): Codes => [code, code, code];

/**
 * The role table. A known background uses our own 256 / truecolor values (a theme may draw its ANSI cyan purple, so
 * the brand blue is pinned); an unknown one, and 16 colours, use the theme's ANSI colours (blue 34 / 94, never cyan 36;
 * dim instead of bright black). `primary` is always the terminal's own foreground.
 */
const ROLES: Record<Role, Record<Polarity, Codes>> = {
  primary: { dark: same("39"), light: same("39"), unknown: same("39") },
  muted: {
    dark: ["2", x(248), rgb("#AAAEB5")],
    light: ["2", x(240), rgb("#545B65")],
    unknown: same("2"),
  },
  subtle: {
    dark: ["2", x(244), rgb("#78808C")],
    light: ["2", x(242), rgb("#6E7682")],
    unknown: same("2"),
  },
  accent: {
    dark: ["94", x(111), rgb("#9FC0EE")],
    light: ["34", x(25), rgb("#264D83")],
    unknown: same("34"),
  },
  success: {
    dark: ["92", x(114), rgb("#7CD591")],
    light: ["32", x(28), rgb("#137738")],
    unknown: same("32"),
  },
  warning: {
    dark: ["93", x(221), rgb("#F1C961")],
    light: ["33", x(94), rgb("#886200")],
    unknown: same("33"),
  },
  error: {
    dark: ["91", x(210), rgb("#FF988C")],
    light: ["31", x(124), rgb("#B32322")],
    unknown: same("31"),
  },
  amber: {
    dark: ["93", x(208), rgb("#FF9805")],
    light: ["33", x(166), rgb("#D47200")],
    unknown: ["33", x(166), rgb("#D75F00")],
  },
  highlight: {
    dark: ["1;93", `1;${x(208)}`, `1;${rgb("#FF9805")}`],
    light: ["1;33", `1;${x(130)}`, `1;${rgb("#8F4F00")}`],
    unknown: same("1"),
  },
};

/** The SGR parameters that start a role; "" at level 0. */
export function sgrFor(level: ColorLevel, bg: Background | null, role: Role): string {
  if (level === 0) return "";
  return ROLES[role][bg ?? "unknown"][level - 1] ?? "";
}

/** The SGR parameters that end what `open` started: 22 for bold / dim, 39 for a colour. */
function closeFor(open: string): string {
  const parts = open.split(";");
  const weight = parts[0] === "1" || parts[0] === "2";
  const colour = parts.length > 1 || !weight;
  return [weight ? "22" : "", colour ? "39" : ""].filter((p) => p !== "").join(";");
}

export interface Style {
  readonly level: ColorLevel;
  readonly ascii: boolean;
  paint(role: Role, text: string): string;
  bold(text: string): string;
  /** An address underlined in `accent`; an OSC 8 link where the terminal shows them. */
  link(url: string): string;
  sym(name: SymbolName): string;
}

export function createStyle(
  level: ColorLevel,
  bg: Background | null,
  ascii: boolean,
  hyperlinks = false,
): Style {
  const wrap = (open: string, text: string) =>
    level === 0 || text === "" || open === ""
      ? text
      : `\x1b[${open}m${text}\x1b[${closeFor(open)}m`;
  const paint = (role: Role, text: string) => wrap(sgrFor(level, bg, role), text);
  return {
    level,
    ascii,
    paint,
    bold: (text) => wrap("1", text),
    link: (url) => {
      if (level === 0) return url;
      const shown = `\x1b[4m${paint("accent", url)}\x1b[24m`;
      return hyperlinks ? `\x1b]8;;${url}\x1b\\${shown}\x1b]8;;\x1b\\` : shown;
    },
    sym: (name) => SYMBOLS[name][ascii ? 1 : 0],
  };
}

/** Text without escape codes (colours and OSC 8 links), for measuring. */
export function plain(text: string): string {
  // eslint-disable-next-line no-control-regex -- escape codes are what this removes
  return text.replace(/\x1b\[[0-9;]*m|\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}
