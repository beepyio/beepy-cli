import type { RegisterCommand } from "./context.js";
import { registerLogin } from "./login.js";
import { registerLogout } from "./logout.js";
import { registerStatus } from "./status.js";
import { registerWhoami } from "./whoami.js";

export type { Context, RegisterCommand } from "./context.js";

/** Every command, in the order of `beepy --help`. */
export const commands: readonly RegisterCommand[] = [
  registerLogin,
  registerLogout,
  registerWhoami,
  registerStatus,
];
