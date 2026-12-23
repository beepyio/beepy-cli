// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Loaded with `node --import`: runs the command from its TypeScript sources, so a test can start it without a build.
import { registerHooks } from "node:module";

const sdk = new URL("../../packages/sdk/src/index.ts", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@beepyio/sdk") return nextResolve(sdk, context);
    const fromSource = /\/packages\/(cli|sdk)\/src\//.test(context.parentURL ?? "");
    if (fromSource && specifier.startsWith("."))
      return nextResolve(specifier.replace(/\.js$/, ".ts"), context);
    return nextResolve(specifier, context);
  },
});
