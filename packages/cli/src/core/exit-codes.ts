/** Exit codes are part of the CLI's public contract: a code is never renumbered or reused for another meaning. */
export const ExitCode = {
  Ok: 0,
  Failure: 1,
  Usage: 2,
} as const;

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];
