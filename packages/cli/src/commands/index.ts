// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { registerAgent } from "./agent.js";
import { registerAsk } from "./ask.js";
import { registerChannels } from "./channels.js";
import { registerCompletion } from "./completion.js";
import type { RegisterCommand } from "./context.js";
import { registerLogin } from "./login.js";
import { registerLogout } from "./logout.js";
import { registerMcp } from "./mcp.js";
import { registerProfiles } from "./profiles.js";
import { registerResolve } from "./resolve.js";
import { registerRun } from "./run.js";
import { registerSend } from "./send.js";
import { registerStatus } from "./status.js";
import { registerWhoami } from "./whoami.js";

export type { Context, RegisterCommand } from "./context.js";

/** Every command, in the order of `beepy --help`. */
export const commands: readonly RegisterCommand[] = [
  registerLogin,
  registerLogout,
  registerWhoami,
  registerProfiles,
  registerChannels,
  registerSend,
  registerAsk,
  registerResolve,
  registerRun,
  registerStatus,
  registerMcp,
  registerAgent,
  registerCompletion,
];
