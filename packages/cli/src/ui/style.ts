/**
 * Colour roles for output. Meaning is always symbol + word; colour only helps. `highlight` is a value to look at or type
 * (a matching code, a URL, a command) in amber; `amber` is the brand dot (the spinner's last dot).
 */
export type Role = "muted" | "accent" | "success" | "warning" | "error" | "amber" | "highlight";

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

/** The terminal's background from `COLORFGBG` ("fg;bg"); null when unknown (then the theme's 16 colours, amber aside). */
export function background(env: Env): Background | null {
  const bg = Number((env.COLORFGBG ?? "").split(";").at(-1));
  if (!Number.isInteger(bg) || (env.COLORFGBG ?? "") === "") return null;
  return bg === 7 || (bg >= 9 && bg <= 15) ? "light" : "dark";
}

/** ASCII symbols when the locale is not UTF-8 or on the old Windows console. */
export function useAscii(env: Env, platform: NodeJS.Platform): boolean {
  if (platform === "win32") return env.WT_SESSION === undefined;
  const locale = [env.LC_ALL, env.LC_CTYPE, env.LANG].find((v) => v !== undefined && v !== "");
  return locale === undefined || !/utf-?8/i.test(locale);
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

const ANSI16: Record<Role, string> = {
  muted: "2",
  accent: "36",
  success: "32",
  warning: "33",
  error: "31",
  amber: "33",
  highlight: "33",
};
const X256: Record<Background, Record<Role, number>> = {
  light: {
    muted: 240,
    accent: 24,
    success: 29,
    warning: 94,
    error: 124,
    amber: 208,
    highlight: 130,
  },
  dark: {
    muted: 145,
    accent: 110,
    success: 114,
    warning: 221,
    error: 210,
    amber: 208,
    highlight: 208,
  },
};
const TRUECOLOR: Record<Background, Record<Role, string>> = {
  light: {
    muted: "#545B65",
    accent: "#264D83",
    success: "#137738",
    warning: "#886200",
    error: "#B32322",
    amber: "#FF9805",
    highlight: "#8F4F00",
  },
  dark: {
    muted: "#AAAEB5",
    accent: "#9FC0EE",
    success: "#7CD591",
    warning: "#F1C961",
    error: "#FF988C",
    amber: "#FF9805",
    highlight: "#FF9805",
  },
};

/**
 * Amber is ours on any background, so it keeps its 256 / truecolor value when the background is unknown (as on a dark
 * one); the other roles then use the theme's 16 colours, which the theme keeps readable.
 */
const OWN_COLOUR: ReadonlySet<Role> = new Set(["amber", "highlight"]);

function sgrFor(level: ColorLevel, bg: Background | null, role: Role): string {
  const known = bg ?? (OWN_COLOUR.has(role) ? "dark" : null);
  if (level === 1 || known === null) return ANSI16[role];
  if (level === 2) return `38;5;${String(X256[known][role])}`;
  const hex = TRUECOLOR[known][role];
  const rgb = [1, 3, 5].map((i) => String(parseInt(hex.slice(i, i + 2), 16)));
  return `38;2;${rgb.join(";")}`;
}

export interface Style {
  readonly level: ColorLevel;
  readonly ascii: boolean;
  paint(role: Role, text: string): string;
  bold(text: string): string;
  sym(name: SymbolName): string;
}

export function createStyle(level: ColorLevel, bg: Background | null, ascii: boolean): Style {
  const wrap = (open: string, close: string, text: string) =>
    level === 0 || text === "" ? text : `\x1b[${open}m${text}\x1b[${close}m`;
  return {
    level,
    ascii,
    paint: (role, text) => {
      const sgr = sgrFor(level, bg, role);
      return wrap(sgr, sgr === "2" ? "22" : "39", text);
    },
    bold: (text) => wrap("1", "22", text),
    sym: (name) => SYMBOLS[name][ascii ? 1 : 0],
  };
}

/** Text without escape codes, for measuring. */
export function plain(text: string): string {
  // eslint-disable-next-line no-control-regex -- escape codes are what this removes
  return text.replace(/\x1b\[[0-9;]*m/g, "");
}
