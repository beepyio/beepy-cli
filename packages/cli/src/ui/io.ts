/** Where the CLI writes: the process streams in bin/, a recorder in tests. */
export interface Io {
  out(text: string): void;
  err(text: string): void;
}
