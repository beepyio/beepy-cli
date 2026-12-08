import type { Io } from "./io.js";
import { widthOf } from "./layout.js";
import { background, colorLevel, createStyle, useAscii, type Style } from "./style.js";

/** One command's output: results and data on stdout, hints and progress on stderr, each with its own style. */
export interface Output {
  readonly io: Io;
  readonly json: boolean;
  readonly out: Style;
  readonly err: Style;
  readonly width: number;
  line(text?: string): void;
  hint(text?: string): void;
  /** The one JSON object of `--json`, on stdout. */
  data(value: unknown): void;
}

export function createOutput(
  io: Io,
  o: {
    readonly json: boolean;
    readonly noColor: boolean;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly platform: NodeJS.Platform;
  },
): Output {
  const bg = background(o.env);
  const ascii = useAscii(o.env, o.platform);
  const styleFor = (isTTY: boolean | undefined) =>
    createStyle(colorLevel({ ...o, isTTY: isTTY === true }), bg, ascii || o.json);
  return {
    io,
    json: o.json,
    out: styleFor(io.outIsTTY),
    err: styleFor(io.errIsTTY),
    width: widthOf(io.columns),
    line: (text = "") => {
      io.out(`${text}\n`);
    },
    hint: (text = "") => {
      io.err(`${text}\n`);
    },
    data: (value) => {
      io.out(`${JSON.stringify(value)}\n`);
    },
  };
}
