// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
/** Where the CLI writes: the process streams in bin/, a recorder in tests. */
export interface Io {
  out(text: string): void;
  err(text: string): void;
  /** stdout / stderr are terminals (colour, spinner); false when left out. */
  readonly outIsTTY?: boolean;
  readonly errIsTTY?: boolean;
  /** Terminal width; output never goes wider than 80 columns. */
  readonly columns?: number;
}
