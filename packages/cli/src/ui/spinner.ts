// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Output } from "./output.js";
import type { Role, Style } from "./style.js";

export const FRAME_MS = 180;

/** One dot of a frame: lit (•) or resting (·), and its colour. */
type Dot = readonly [lit: boolean, role: Role];
const REST: Dot = [false, "subtle"];

/**
 * The wait pulse, 6 frames × 180 ms ≈ 1 Hz: dots 1 and 2 light up in `accent`, dot 3 arrives in `amber` and stays one
 * beat longer, glows amber while resting, then all three rest.
 */
export const FRAMES: readonly (readonly [Dot, Dot, Dot])[] = [
  [[true, "accent"], REST, REST],
  [REST, [true, "accent"], REST],
  [REST, REST, [true, "amber"]],
  [REST, REST, [true, "amber"]],
  [REST, REST, [false, "amber"]],
  [REST, REST, REST],
];

/** One frame, always 5 cells: `• · ·` (ASCII `o . .`). Without colour only the shape moves. */
export function pulseFrame(style: Style, frame: number): string {
  const dots = FRAMES[frame % FRAMES.length] ?? FRAMES[0] ?? [];
  const glyph = (lit: boolean) => (style.ascii ? (lit ? "o" : ".") : lit ? "•" : "·");
  return dots.map(([lit, role]) => style.paint(role, glyph(lit))).join(" ");
}

export interface Spinner {
  stop(): void;
}

/**
 * The wait pulse on stderr while waiting, then `text` (it may change from frame to frame: a time). Where nobody watches
 * (CI, pipes, `--json`) there is no movement and no cursor move: `still` (or `text`) is printed once after `...`. `stop`
 * leaves a clean line.
 */
export function startSpinner(
  out: Output,
  style: Style,
  text: string | (() => string),
  still?: string,
): Spinner {
  const current = typeof text === "string" ? () => text : text;
  if (!out.moving) {
    out.hint(`... ${still ?? current()}`);
    return { stop: () => undefined };
  }
  let frame = 0;
  const draw = () => {
    out.io.err(`\r${pulseFrame(style, frame)}  ${current()}\x1b[K`);
    frame += 1;
  };
  draw();
  const timer = setInterval(draw, FRAME_MS);
  return {
    stop: () => {
      clearInterval(timer);
      out.io.err("\r\x1b[2K");
    },
  };
}
