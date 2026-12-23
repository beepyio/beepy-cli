// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd

/** The longest a timer can run (24.8 days); a longer one fires at once. */
export const MAX_TIMER_MS = 2_147_483_647;

/** A signal that aborts after `ms`: parts of a millisecond are rounded up, and more than a timer can hold is cut. */
export const timeoutSignal = (ms: number): AbortSignal =>
  AbortSignal.timeout(Math.min(Math.max(Math.ceil(ms), 0), MAX_TIMER_MS));

/** Aborts when the first of the signals does; those left out count as none. */
export function anySignal(...signals: readonly (AbortSignal | undefined)[]): AbortSignal {
  return AbortSignal.any(signals.filter((s) => s !== undefined));
}
