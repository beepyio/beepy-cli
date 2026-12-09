// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
/**
 * Exit codes are part of the CLI's public contract: a code is never renumbered or reused for another meaning.
 * The README lists them. 2–5 belong to `beepy ask`; 64 and 75 follow sysexits.h (EX_USAGE, EX_TEMPFAIL); 130 is the
 * shells' code for a program stopped with Ctrl-C (128 + SIGINT).
 */
export const ExitCode = {
  Ok: 0,
  Failure: 1,
  AskExpired: 2,
  AskCancelled: 3,
  AskOpen: 4,
  AskDenied: 5,
  Usage: 64,
  Paused: 75,
  Interrupted: 130,
} as const;

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];
