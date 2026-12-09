// ESLint flat config: typescript-eslint strict + stylistic (type-checked), plus the import direction of each package.
import { builtinModules } from "node:module";
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

/** One restricted import: `regex` matches the import path. */
const banned = (regex, message, extra = {}) => ({ regex, message, ...extra });

const sdkDeepImport = banned("^@beepyio/sdk/", "Import the SDK from its entry, @beepyio/sdk.");
const sdkValues = banned(
  "^@beepyio/sdk$",
  "Only src/core/ builds the API client; elsewhere import SDK types with `import type`.",
  { allowTypeImports: true },
);
const commander = banned(
  "^commander$",
  "Only program.ts and src/commands/ know the argument parser.",
);
const program = banned(
  "(^|/)program(\\.js)?$",
  "program.ts is the top of the CLI; nothing imports it back.",
);
const folder = (names, why) =>
  banned(`(^|/)(${names.join("|")})(/|$)`, `Import direction: ${why} (see CONTRIBUTING.md).`);

/** CLI layers: bin → program → commands → core | ui | i18n. */
const cliLayers = [
  {
    files: ["packages/cli/src/core/**/*.ts"],
    patterns: [
      sdkDeepImport,
      commander,
      program,
      folder(["bin", "commands", "ui", "i18n"], "core/ holds no terminal code and no text"),
    ],
  },
  {
    files: ["packages/cli/src/ui/**/*.ts"],
    patterns: [
      sdkDeepImport,
      sdkValues,
      commander,
      program,
      folder(["bin", "commands", "core"], "ui/ only renders what it is given"),
    ],
  },
  {
    files: ["packages/cli/src/i18n/**/*.ts"],
    patterns: [
      sdkDeepImport,
      sdkValues,
      commander,
      program,
      folder(["bin", "commands", "core", "ui"], "i18n/ holds texts only"),
    ],
  },
  {
    files: ["packages/cli/src/commands/**/*.ts"],
    patterns: [
      sdkDeepImport,
      sdkValues,
      program,
      folder(["bin"], "commands never reach the process boundary"),
    ],
  },
  {
    files: ["packages/cli/src/program.ts"],
    patterns: [
      sdkDeepImport,
      sdkValues,
      folder(["bin"], "program.ts never reaches the process boundary"),
    ],
  },
  {
    files: ["packages/cli/src/bin/**/*.ts"],
    patterns: [
      sdkDeepImport,
      sdkValues,
      folder(["commands", "core", "ui", "i18n"], "bin/ only starts program.ts"),
    ],
  },
].map(({ files, patterns }) => ({
  files,
  rules: { "@typescript-eslint/no-restricted-imports": ["error", { patterns }] },
}));

/** The SDK runs wherever `fetch` exists (Node, Bun, Deno, edge runtimes): no Node built-ins, never the CLI. */
const sdkRuntime = {
  files: ["packages/sdk/src/**/*.ts"],
  rules: {
    "@typescript-eslint/no-restricted-imports": [
      "error",
      {
        paths: builtinModules.map((name) => ({
          name,
          message: "The SDK uses web APIs only (fetch, URL, Request).",
        })),
        patterns: [
          banned("^node:", "The SDK uses web APIs only (fetch, URL, Request)."),
          banned("^@beepyio/cli", "The SDK never depends on the CLI."),
        ],
      },
    ],
  },
};

/** Every hand-written source file starts with the licence header (after a shebang, if any). */
const LICENCE_HEADER = "// SPDX-License-Identifier: MIT\n// Copyright (c) 2026 Joystery LTD\n";
const licence = {
  rules: {
    header: {
      meta: {
        type: "problem",
        fixable: "code",
        messages: { missing: "Start the file with the licence header (see CONTRIBUTING.md)." },
        schema: [],
      },
      create(context) {
        return {
          Program() {
            const text = context.sourceCode.text;
            const shebang = /^#![^\n]*\n/.exec(text)?.[0] ?? "";
            if (text.startsWith(LICENCE_HEADER, shebang.length)) return;
            context.report({
              loc: { line: 1, column: 0 },
              messageId: "missing",
              fix: (fixer) =>
                fixer.insertTextBeforeRange([shebang.length, shebang.length], LICENCE_HEADER),
            });
          },
        };
      },
    },
  },
};

export default defineConfig(
  { ignores: ["**/dist/**", "**/coverage/**", "packages/sdk/src/generated/**"] },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-import-type-side-effects": "error",
      eqeqeq: ["error", "always"],
      "no-console": "error",
    },
  },
  ...cliLayers,
  sdkRuntime,
  {
    files: ["packages/sdk/scripts/**/*.ts", "scripts/**/*.ts"],
    rules: { "no-console": "off" },
  },
  {
    files: ["**/*.js"],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: [
      "packages/*/src/**/*.{ts,js,mjs}",
      "packages/*/scripts/**/*.{ts,js,mjs}",
      "scripts/**/*.{ts,js,mjs}",
    ],
    ignores: ["scripts/test/**"],
    plugins: { licence },
    rules: { "licence/header": "error" },
  },
);
