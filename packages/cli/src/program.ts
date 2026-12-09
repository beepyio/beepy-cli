// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import { Command, CommanderError } from "commander";
import { commands, type Context } from "./commands/index.js";
import { problemJson } from "./commands/render.js";
import { startUpdateNotice } from "./commands/update-notice.js";
import { CliError, type CliErrorCode } from "./core/errors.js";
import { ExitCode } from "./core/exit-codes.js";
import { processRuntime, type Runtime } from "./core/runtime.js";
import { CLI_VERSION } from "./core/version.js";
import { messages } from "./i18n/index.js";
import type { Io } from "./ui/io.js";

/**
 * The `beepy` program with its global options and every command. With `jsonErrors`, a usage error the parser finds
 * prints nothing itself (no message, no help): run() prints it as one JSON object.
 */
export function createProgram(ctx: Context, jsonErrors = false): Command {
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
  for (const command of [program, ...all(program.commands)]) {
    command
      .exitOverride((error) => {
        thrownBy.set(error, command);
        throw error;
      })
      .showHelpAfterError(!jsonErrors);
    if (jsonErrors) {
      command.configureOutput({ outputError: () => undefined, writeErr: () => undefined });
    }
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
  const args = argv.length === 0 ? ["--help"] : [...argv];
  const jsonErrors = wantsJson(args);
  const program = createProgram(ctx, jsonErrors);
  const updateNotice = startUpdateNotice(ctx, args);
  let code: number;
  try {
    await program.parseAsync(args, { from: "user" });
    code = ctx.exitCode;
  } catch (error) {
    if (!(error instanceof CommanderError)) throw error;
    code = error.exitCode === 0 ? ExitCode.Ok : ExitCode.Usage;
    const usage = code === ExitCode.Usage && jsonErrors ? usageError(error, args) : null;
    if (usage !== null) io.out(`${JSON.stringify(problemJson(usage))}\n`);
  }
  await updateNotice();
  return code;
}

/** The command whose parser stopped with an error, for its full name in the `--json` error. */
const thrownBy = new WeakMap<CommanderError, Command>();

/** `beepy profiles list` for the `list` command under `profiles`. */
function pathOf(command: Command | undefined): string {
  const names: string[] = [];
  for (let c: Command | null = command ?? null; c !== null; c = c.parent) names.unshift(c.name());
  return names.length === 0 ? "beepy" : names.join(" ");
}

/** `--json` among the arguments, before a `--` that hands the rest to another program (as the parser reads it). */
function wantsJson(args: readonly string[]): boolean {
  const end = args.indexOf("--");
  return (end === -1 ? args : args.slice(0, end)).includes("--json");
}

/** The first quoted name in a parser message: `unknown option '--bogus'` → `--bogus`. */
function quoted(message: string): string {
  return /'([^']*)'/.exec(message)?.[1] ?? "";
}

/** Option flags without their value: `--title <title>` → `--title`. */
function flagsOf(message: string): string {
  return quoted(message).replace(/\s*[<[].*$/, "");
}

/** The parser's message without its `error: ` lead and without a "Did you mean" line. */
function plain(message: string): string {
  return message.replace(/^error: /, "").split("\n")[0] ?? "";
}

/**
 * A value the option does not take, in words: `option '--tone <tone>' argument 'loud' is invalid. Allowed choices are
 * a, b.` → `--tone takes a, b, not "loud".`; a check of our own already says what is wrong after `is invalid.`.
 */
function invalidValue(message: string): string {
  const text = plain(message);
  const found = /^option '([^']*)' argument '(.*)' is invalid\.\s*(.*)$/.exec(text);
  if (found === null) return text;
  const [, flags = "", value = "", rest = ""] = found;
  const choices = /^Allowed choices are (.*)\.$/.exec(rest)?.[1];
  if (choices !== undefined) {
    return messages.errors.optionChoices(flags.replace(/\s*[<[].*$/, ""), choices, value);
  }
  return rest === "" ? text : rest;
}

const PARSER_CODES: Readonly<Record<string, readonly [CliErrorCode, (message: string) => string]>> =
  {
    "commander.unknownCommand": ["unknown_command", quoted],
    "commander.unknownOption": ["unknown_option", quoted],
    "commander.optionMissingArgument": ["option_value_missing", flagsOf],
    "commander.missingMandatoryOptionValue": ["option_required", flagsOf],
    "commander.invalidArgument": ["option_value_invalid", invalidValue],
    "commander.missingArgument": ["argument_missing", quoted],
  };

/**
 * A usage error of the parser as the CliError `--json` prints. The parser shows the help as an error in two cases:
 * `beepy help <unknown command>`, and a command group called without its command.
 */
function usageError(error: CommanderError, args: readonly string[]): CliError {
  const command = pathOf(thrownBy.get(error));
  if (error.code === "commander.excessArguments")
    return new CliError("too_many_arguments", command);
  if (error.code === "commander.help") {
    const at = args.indexOf("help");
    const asked = at === -1 ? undefined : args[at + 1];
    return asked !== undefined && command === "beepy"
      ? new CliError("unknown_command", asked)
      : new CliError("command_missing", command);
  }
  const [code, detail] = PARSER_CODES[error.code] ?? ["usage_invalid", plain];
  return new CliError(code, detail(error.message));
}
