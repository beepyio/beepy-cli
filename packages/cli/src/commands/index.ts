import type { Command } from "commander";

/** Adds one command to the program. Every file in this folder exports one; the list grows command by command. */
export type RegisterCommand = (program: Command) => void;

export const commands: readonly RegisterCommand[] = [];
