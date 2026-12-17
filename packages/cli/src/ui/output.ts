// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Io } from "./io.js";
import { jsonText, widthOf } from "./layout.js";
import {
  colorLevel,
  createStyle,
  supportsHyperlinks,
  useAscii,
  type Background,
  type Style,
} from "./style.js";

/** One command's output: results and data on stdout, hints and progress on stderr, each with its own style. */
export interface Output {
  readonly io: Io;
  readonly json: boolean;
  readonly out: Style;
  readonly err: Style;
  readonly width: number;
  /** The wait pulse moves (stderr is a terminal a person watches); else one still line. */
  readonly moving: boolean;
  line(text?: string): void;
  hint(text?: string): void;
  /** The one JSON object of `--json`, on stdout. */
  data(value: unknown): void;
}

export interface OutputOptions {
  readonly json: boolean;
  readonly noColor: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  /** The terminal's background when known (ui/theme.ts); null uses colours that read on both. */
  readonly background: Background | null;
  /** On a CI runner (core/ci.ts): nobody watches, so the wait pulse does not move. */
  readonly ci: boolean;
}

/** The colour level of each stream, before the background is known. */
export function levels(io: Io, o: Omit<OutputOptions, "background" | "platform" | "ci">) {
  return {
    out: colorLevel({ ...o, isTTY: io.outIsTTY === true }),
    err: colorLevel({ ...o, isTTY: io.errIsTTY === true }),
  };
}

export function createOutput(io: Io, o: OutputOptions): Output {
  const ascii = useAscii(o.env, o.platform) || o.json;
  const links = supportsHyperlinks(o.env);
  const level = levels(io, o);
  return {
    io,
    json: o.json,
    out: createStyle(level.out, o.background, ascii, links),
    err: createStyle(level.err, o.background, ascii, links),
    width: widthOf(io.columns),
    moving: io.errIsTTY === true && !o.json && o.env.TERM !== "dumb" && !o.ci,
    line: (text = "") => {
      io.out(`${text}\n`);
    },
    hint: (text = "") => {
      io.err(`${text}\n`);
    },
    data: (value) => {
      io.out(`${jsonText(value)}\n`);
    },
  };
}
