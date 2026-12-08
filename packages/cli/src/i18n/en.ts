/**
 * Every text the user sees, by key. English is the only language shipped; another language is a new file with the same
 * shape (`Messages`), chosen in ./index.ts.
 */
export const en = {
  program: {
    description: "Get a ping on your phone when your terminal, script or CI needs you.",
  },
  options: {
    version: "Show the version number",
    help: "Show help",
  },
  commands: {
    help: "Show help for a command",
  },
};

export type Messages = typeof en;
