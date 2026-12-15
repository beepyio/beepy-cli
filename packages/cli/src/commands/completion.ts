// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import { Argument, type Command, type Option } from "commander";
import { ExitCode } from "../core/exit-codes.js";
import { messages } from "../i18n/index.js";
import type { RegisterCommand } from "./context.js";

const t = messages.completion;
const SHELLS = ["bash", "zsh", "fish"] as const;
type Shell = (typeof SHELLS)[number];

/** One command of the tree as completion needs it: its path, sub-commands, options and the values an option takes. */
interface Node {
  readonly path: readonly string[];
  readonly description: string;
  readonly commands: readonly string[];
  readonly options: readonly { readonly flags: readonly string[]; readonly description: string }[];
  readonly choices: Readonly<Record<string, readonly string[]>>;
  readonly takesValue: readonly string[];
}

function flagsOf(option: Option): string[] {
  return [option.short, option.long].filter((f): f is string => f !== undefined);
}

/** Every command under `root` (itself first), with the global options of the commands above it. */
export function commandTree(root: Command): Node[] {
  const nodes: Node[] = [];
  const walk = (command: Command, path: readonly string[], inherited: readonly Option[]) => {
    const own = command.options.filter((o) => !o.hidden);
    const options = [...own, ...inherited];
    const choices: Record<string, readonly string[]> = {};
    const takesValue: string[] = [];
    for (const option of options) {
      if (!option.required && !option.optional) continue;
      for (const flag of flagsOf(option)) {
        takesValue.push(flag);
        if (option.argChoices !== undefined) choices[flag] = option.argChoices;
      }
    }
    const subs = command.commands.filter((c) => !(c as Command & { _hidden?: boolean })._hidden);
    nodes.push({
      path,
      description: command.description(),
      // An argument with fixed values (`completion <shell>`) completes like a sub-command.
      commands: [
        ...subs.map((c) => c.name()),
        ...command.registeredArguments.flatMap((a) => a.argChoices ?? []),
      ],
      options: options.map((o) => ({ flags: flagsOf(o), description: o.description })),
      choices,
      takesValue,
    });
    const passOn = path.length === 0 ? own.filter((o) => o.long !== "--version") : inherited;
    for (const sub of subs) walk(sub, [...path, sub.name()], passOn);
  };
  walk(root, [], []);
  return nodes;
}

const words = (list: readonly string[]) => list.join(" ");

/** Bash (zsh loads the same through bashcompinit): the command path from the words typed, then its words. */
function bash(nodes: readonly Node[]): string {
  const cases = nodes.map((n) => {
    const key = n.path.length === 0 ? "beepy" : `beepy ${n.path.join(" ")}`;
    const choiceCases = Object.entries(n.choices)
      .map(
        ([flag, values]) =>
          `        ${flag}) COMPREPLY=($(compgen -W "${words(values)}" -- "$cur")); return ;;`,
      )
      .join("\n");
    const valueFlags =
      n.takesValue.length === 0 ? "" : `        ${n.takesValue.join("|")}) return ;;\n`;
    return [
      `    "${key}")`,
      `      case "$prev" in`,
      choiceCases,
      valueFlags.replace(/\n$/, ""),
      `      esac`,
      `      COMPREPLY=($(compgen -W "${words([...n.commands, ...n.options.flatMap((o) => o.flags)])}" -- "$cur"))`,
      `      ;;`,
    ]
      .filter((line) => line !== "")
      .join("\n");
  });
  const subs = nodes
    .filter((n) => n.commands.length > 0)
    .map((n) => {
      const key = n.path.length === 0 ? "beepy" : `beepy ${n.path.join(" ")}`;
      return `      "${key}") case "$w" in ${n.commands.join("|")}) path="$path $w" ;; esac ;;`;
    });
  return `# beepy completion for bash. Load it with: source <(beepy completion bash)
_beepy() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" prev="\${COMP_WORDS[COMP_CWORD-1]}"
  local path="beepy" w i
  COMPREPLY=()
  for ((i = 1; i < COMP_CWORD; i++)); do
    w="\${COMP_WORDS[i]}"
    [[ "$w" == "--" ]] && return
    case "$path" in
${subs.join("\n")}
    esac
  done
  case "$path" in
${cases.join("\n")}
  esac
}
complete -o default -F _beepy beepy
`;
}

function zsh(nodes: readonly Node[]): string {
  return `#compdef beepy
# beepy completion for zsh. Load it with: source <(beepy completion zsh)
autoload -U +X bashcompinit && bashcompinit
${bash(nodes).split("\n").slice(1).join("\n")}`;
}

const fishText = (text: string) => `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

function fish(nodes: readonly Node[]): string {
  const lines = [
    "# beepy completion for fish. Load it with: beepy completion fish | source",
    "complete -c beepy -f",
  ];
  for (const n of nodes) {
    const parent = n.path.slice(0, -1);
    const above = nodes.find((x) => words(x.path) === words(parent));
    const at = (path: readonly string[], node: Node | undefined) => {
      const seen = path.map((p) => `__fish_seen_subcommand_from ${p}`);
      const none =
        node === undefined || node.commands.length === 0
          ? []
          : [`not __fish_seen_subcommand_from ${node.commands.join(" ")}`];
      const all = [...seen, ...none];
      return all.length === 0 ? "" : ` -n ${fishText(all.join("; and "))}`;
    };
    if (n.path.length > 0) {
      lines.push(
        `complete -c beepy${at(parent, above)} -a ${fishText(n.path.at(-1) ?? "")} -d ${fishText(n.description)}`,
      );
    }
    const children = new Set(
      nodes
        .filter(
          (x) =>
            words(x.path.slice(0, -1)) === words(n.path) && x.path.length === n.path.length + 1,
        )
        .map((x) => x.path.at(-1)),
    );
    const values = n.commands.filter((c) => !children.has(c));
    if (values.length > 0)
      lines.push(`complete -c beepy${at(n.path, n)} -a ${fishText(words(values))}`);
    for (const option of n.options) {
      const long = option.flags.find((f) => f.startsWith("--"))?.slice(2);
      const short = option.flags.find((f) => /^-[^-]$/.test(f))?.slice(1);
      const values = option.flags.map((f) => n.choices[f]).find((v) => v !== undefined);
      const parts = [
        `complete -c beepy${at(n.path, n)}`,
        long === undefined ? "" : ` -l ${long}`,
        short === undefined ? "" : ` -s ${short}`,
        option.flags.some((f) => n.takesValue.includes(f)) ? " -r" : "",
        values === undefined ? "" : ` -a ${fishText(words(values))}`,
        ` -d ${fishText(option.description)}`,
      ];
      lines.push(parts.join(""));
    }
  }
  return `${lines.join("\n")}\n`;
}

export function completionScript(shell: Shell, root: Command): string {
  const nodes = commandTree(root);
  return shell === "bash" ? bash(nodes) : shell === "zsh" ? zsh(nodes) : fish(nodes);
}

export const registerCompletion: RegisterCommand = (program, ctx) => {
  program
    .command("completion")
    .description(messages.commands.completion)
    .addArgument(new Argument("<shell>", t.shell).choices(SHELLS))
    .addHelpText("after", t.examples)
    .action((shell: Shell) => {
      ctx.io.out(completionScript(shell, program));
      ctx.exitCode = ExitCode.Ok;
    });
};
