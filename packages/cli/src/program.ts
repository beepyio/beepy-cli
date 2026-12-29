// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { Command, CommanderError, Help, Option } from "commander";
import { HOOK_BLOCKS, isHookCall } from "./commands/agent-hook.js";
import { commands, type Context } from "./commands/index.js";
import { problemJson } from "./commands/render.js";
import { startUpdateNotice } from "./commands/update-notice.js";
import { isCi } from "./core/ci.js";
import { debugFromEnv, withDebug } from "./core/debug.js";
import { CliError, type CliErrorCode } from "./core/errors.js";
import { ExitCode } from "./core/exit-codes.js";
import { processRuntime, type Runtime } from "./core/runtime.js";
import { CLI_VERSION } from "./core/version.js";
import { messages } from "./i18n/index.js";
import type { Io } from "./ui/io.js";
import { jsonText } from "./ui/layout.js";
import { createOutput } from "./ui/output.js";

export { endWith } from "./core/end.js";

/**
 * The `beepy` program with its global options and every command. A usage error the parser finds prints nothing itself
 * (no message, no help): run() prints it, as one JSON object with `--json`, else as one line and one hint.
 */
export function createProgram(ctx: Context, jsonErrors = false): Command {
  const { io } = ctx;
  const program = new Command("beepy")
    .description(messages.program.description)
    .version(CLI_VERSION, "-v, --version", messages.options.version)
    .addOption(new Option("-V").hideHelp())
    .helpOption("-h, --help", messages.options.help)
    .helpCommand("help [command]", messages.commands.help)
    .option("--json", messages.options.json)
    .option("--no-color", messages.options.noColor)
    .option("--profile <name>", messages.options.profile)
    .option("-q, --quiet", messages.options.quiet)
    .option("--debug", messages.options.debug)
    .configureHelp({
      showGlobalOptions: true,
      // `ask` parses its question as optional (for its own hints) but lists it as required, as its usage line does; the command after `--` stands only there.
      subcommandTerm: (command) =>
        command.name() === "ask"
          ? `ask ${command.usage().replace(/ \[-- .*/, "")}`
          : new Help().subcommandTerm(command),
    })
    .addHelpText("after", messages.program.environment)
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
      .configureHelp({ ...command.configureHelp(), visibleGlobalOptions: globalsOnly });
    // One blank line before the links: a help text that already ends with its own block (examples) brings it.
    const after = (command as unknown as Listening).listenerCount("afterHelp") > 0 ? "" : "\n";
    command.addHelpText("after", `${after}${messages.program.links}`);
    command.configureOutput({
      outputError: () => undefined,
      ...(jsonErrors ? { writeErr: () => undefined } : {}),
    });
  }
  // `-V` is a second spelling of `--version`, as many tools have it.
  program.on("option:V", () => {
    io.out(`${CLI_VERSION}\n`);
    throw new CommanderError(0, "commander.version", CLI_VERSION);
  });
  return program;
}

/** A command is an event emitter; its help texts are `afterHelp` listeners. */
interface Listening {
  listenerCount(event: string): number;
}

/** Runs the CLI with the arguments after the program name and returns the exit code. */
export async function run(
  argv: readonly string[],
  io: Io,
  base: Runtime = processRuntime(),
): Promise<number> {
  const args = argv.length === 0 ? ["--help"] : [...argv];
  const debug = hasFlag(args, "--debug") || debugFromEnv(base.env);
  const rt = debug
    ? withDebug(base, (line) => {
        io.err(`${line}\n`);
      })
    : base;
  const ctx: Context = { io, rt, args, exitCode: ExitCode.Ok };
  const jsonErrors = hasFlag(args, "--json");
  const program = createProgram(ctx, jsonErrors);
  const updateNotice = startUpdateNotice(ctx, args);
  let code: number;
  try {
    await program.parseAsync(args, { from: "user" });
    code = ctx.exitCode;
  } catch (error) {
    if (!(error instanceof CommanderError)) {
      if (!isHookCall(args)) throw error;
      io.err(`${messages.errors.hook_request_unreadable}\n`);
      return HOOK_BLOCKS;
    }
    code = error.exitCode === 0 ? ExitCode.Ok : ExitCode.Usage;
    if (code === ExitCode.Usage) printUsageError(error, args, jsonErrors, io, rt);
  }
  await updateNotice();
  return code !== ExitCode.Ok && isHookCall(args) ? HOOK_BLOCKS : code;
}

/**
 * A usage error: with `--json` one JSON object on stdout; else the message, a "Did you mean" for a near name, and one
 * hint to the command's help, on stderr. A command group called without its command (and `beepy help <unknown>`) has
 * already printed the help.
 */
function printUsageError(
  error: CommanderError,
  args: readonly string[],
  json: boolean,
  io: Io,
  rt: Runtime,
): void {
  const usage = usageError(error, args);
  const command = helpFor(error);
  const see = messages.errors.seeHelp(command);
  if (json) {
    const body = problemJson(usage);
    io.out(`${jsonText({ ...body, title: `${String(body.title)} ${see}` })}\n`);
    return;
  }
  if (error.code === "commander.help" && usage.code === "command_missing") return;
  const out = createOutput(io, {
    json: false,
    noColor: args.includes("--no-color"),
    env: rt.env,
    platform: rt.platform,
    background: null,
    ci: isCi(rt.env),
  });
  const s = out.err;
  out.hint(`${s.paint("error", s.sym("err"))} ${s.bold(String(problemJson(usage).title))}`);
  const near = suggestion(error.message);
  if (near !== null) out.hint(`  ${s.paint("muted", messages.errors.didYouMean(near))}`);
  out.hint(`  ${s.paint("muted", see)}`);
}

/** The command whose help answers the error: the one whose parser stopped, else `beepy`. */
function helpFor(error: CommanderError): string {
  return pathOf(thrownBy.get(error));
}

/** The parser's "(Did you mean x?)" name, only when it is at most 2 edits away from what was typed. */
function suggestion(message: string): string | null {
  const near = /Did you mean (?:one of )?([^\s?,]+)/.exec(message)?.[1];
  const typed = quoted(message);
  if (near === undefined || typed === "") return null;
  return editDistance(typed.replace(/^-+/, ""), near.replace(/^-+/, "")) <= 2 ? near : null;
}

/** Levenshtein distance between two short words. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_v, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      next.push(Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + cost));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/** Global options: shown in a sub-command's help, without `--version` (it is not an option of the sub-command). */
function globalsOnly(command: Command): Option[] {
  const options: Option[] = [];
  for (let c = command.parent; c !== null; c = c.parent) {
    options.push(...c.options.filter((option) => option.long !== "--version" && !option.hidden));
  }
  return options;
}

/** The command whose parser stopped with an error, for its full name in the `--json` error. */
const thrownBy = new WeakMap<CommanderError, Command>();

/** `beepy profiles list` for the `list` command under `profiles`. */
function pathOf(command: Command | undefined): string {
  const names: string[] = [];
  for (let c: Command | null = command ?? null; c !== null; c = c.parent) names.unshift(c.name());
  return names.length === 0 ? "beepy" : names.join(" ");
}

/** A global flag among the arguments, before a `--` that hands the rest to another program (as the parser reads it). */
export function hasFlag(args: readonly string[], ...flags: readonly string[]): boolean {
  const end = args.indexOf("--");
  const ours = end === -1 ? args : args.slice(0, end);
  return flags.some((flag) => ours.includes(flag));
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
