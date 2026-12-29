// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd

/** One word of a shell line, with its quotes and escapes taken away. */
export interface ShellWord {
  readonly text: string;
  /** It stands where a shell looks for a program: at the start of the line, behind `;`, `&&`, `|`, `$(` … */
  readonly startsProgram: boolean;
}

const POSIX =
  /\\[\s\S]|'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\$\(|[;&|()\n`]|[<>]|[^\S\n]+|[^\\'"\s;&|()<>`$]+|[\s\S]/g;
/** In PowerShell a backslash is a part of a path, and the backtick is what escapes. */
const POWERSHELL =
  /`[\s\S]|'[^']*'|"(?:[^"`]|`[\s\S])*"|\$\(|[;&|()\n]|[<>]|[^\S\n]+|[^`'"\s;&|()<>$]+|[\s\S]/g;

/** What may stand in front of a program without being it. */
const LEADS =
  /^(?:\w+\+?=.*|-.*|[{}!]|then|do|else|elif|if|while|until|time|command|builtin|exec|env|nohup|sudo|xargs)$/s;

/**
 * The words of a shell line, as near as one gets without running it: enough to find the files it names. What a shell
 * would only know while it runs (a pattern, the output of `$(…)`) stays as it is written.
 */
export function shellWords(line: string, shell: "posix" | "powershell"): readonly ShellWord[] {
  const words: ShellWord[] = [];
  const escape = shell === "posix" ? "\\" : "`";
  let text: string | null = null;
  let startsProgram = true;
  const end = () => {
    if (text === null) return;
    words.push({ text, startsProgram });
    startsProgram &&= LEADS.test(text);
    text = null;
  };
  for (const [token] of line.matchAll(shell === "posix" ? POSIX : POWERSHELL)) {
    if (/^(?:\$\(|[;&|()\n`])$/.test(token)) {
      end();
      startsProgram = true;
    } else if (/^[<>]$/.test(token) || /^\s+$/.test(token)) end();
    else if (token.length > 1 && token.startsWith("'")) text = (text ?? "") + token.slice(1, -1);
    else if (token.length > 1 && token.startsWith('"'))
      text =
        (text ?? "") +
        token
          .slice(1, -1)
          .replace(shell === "posix" ? /\\(["\\$`\n])/g : /`([\s\S])/g, (_all, sign: string) =>
            sign === "\n" ? "" : sign,
          );
    else if (token.length > 1 && token.startsWith(escape))
      text = (text ?? "") + (token[1] === "\n" ? "" : token.slice(1));
    else text = (text ?? "") + token;
  }
  end();
  return words;
}
