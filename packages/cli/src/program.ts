// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import { Command, CommanderError } from "commander";
import { commands, type Context } from "./commands/index.js";
import { startUpdateNotice } from "./commands/update-notice.js";
import { ExitCode } from "./core/exit-codes.js";
import { processRuntime, type Runtime } from "./core/runtime.js";
import { CLI_VERSION } from "./core/version.js";
import { messages } from "./i18n/index.js";
import type { Io } from "./ui/io.js";

/** The `beepy` program with its global options and every command. */
export function createProgram(ctx: Context): Command {
  const { io } = ctx;
  const program = new Command("beepy")
    .description(messages.program.description)
    .version(CLI_VERSION, "-v, --version", messages.options.version)
    .helpOption("-h, --help", messages.options.help)
    .helpCommand("help [command]", messages.commands.help)
    .option("--json", messages.options.json)
    .option("--no-color", messages.options.noColor)
    .option("--profile <name>", messages.options.profile)
    .configureHelp({ showGlobalOptions: true })
    .addHelpText("after", messages.program.environment)
    .showHelpAfterError()
    .exitOverride()
    .configureOutput({
      writeOut: (text) => {
        io.out(text);
      },
      writeErr: (text) => {
        io.err(text);
      },
    });
  for (const register of commands) {
    register(program, ctx);
  }
  const all = (list: readonly Command[]): Command[] => list.flatMap((c) => [c, ...all(c.commands)]);
  for (const command of all(program.commands)) {
    command.exitOverride().showHelpAfterError();
  }
  return program;
}

/** Runs the CLI with the arguments after the program name and returns the exit code. */
export async function run(
  argv: readonly string[],
  io: Io,
  rt: Runtime = processRuntime(),
): Promise<number> {
  const ctx: Context = { io, rt, exitCode: ExitCode.Ok };
  const program = createProgram(ctx);
  const args = argv.length === 0 ? ["--help"] : [...argv];
  const updateNotice = startUpdateNotice(ctx, args);
  let code: number;
  try {
    await program.parseAsync(args, { from: "user" });
    code = ctx.exitCode;
  } catch (error) {
    if (!(error instanceof CommanderError)) throw error;
    code = error.exitCode === 0 ? ExitCode.Ok : ExitCode.Usage;
  }
  await updateNotice();
  return code;
}
