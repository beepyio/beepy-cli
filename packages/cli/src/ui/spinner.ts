import type { Io } from "./io.js";
import type { Style } from "./style.js";

const FRAME_MS = 100;
/** Filled elements per frame (12 × 100 ms = 1.2 s): ghost, dash → dot → dot → amber dot, hold, fade. */
const FILLED = [0, 1, 2, 3, 4, 4, 4, 4, 4, -1, -1, 0];

/**
 * One frame of the Morse b at text size, `━•••` (ASCII `-...`): in a terminal cell the dash is about three dots long and
 * the gaps about one dot, as in Morse, in 4 cells.
 */
export function spinnerFrame(style: Style, frame: number): string {
  const elements = style.ascii ? ["-", ".", ".", "."] : ["━", "•", "•", "•"];
  const filled = FILLED[frame % FILLED.length] ?? 0;
  const parts = elements.map((element, i) => {
    if (filled === -1 || i >= filled) return style.paint("muted", element);
    return i === 3 ? style.bold(style.paint("amber", element)) : element;
  });
  return parts.join("");
}

export interface Spinner {
  stop(): void;
}

/** The spinner moves only in a colour terminal on stderr (CI, pipes, NO_COLOR, `--json`: no spinner, no cursor moves). */
export function animates(io: Io, style: Style): boolean {
  return style.level !== 0 && io.errIsTTY === true;
}

/**
 * The Morse b on stderr while waiting; `text` may change from frame to frame (a time left). Where it cannot move, the
 * text is printed once as a line.
 */
export function startSpinner(io: Io, style: Style, text: string | (() => string)): Spinner {
  const current = typeof text === "string" ? () => text : text;
  if (!animates(io, style)) {
    io.err(`${current()}\n`);
    return { stop: () => undefined };
  }
  let frame = 0;
  const draw = () => {
    io.err(`\r${spinnerFrame(style, frame)}  ${current()}\x1b[K`);
    frame += 1;
  };
  draw();
  const timer = setInterval(draw, FRAME_MS);
  return {
    stop: () => {
      clearInterval(timer);
      io.err("\r\x1b[2K");
    },
  };
}
