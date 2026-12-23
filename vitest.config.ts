// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The CLI's tests run against the SDK's sources, so no build is needed first (same as `paths` in packages/cli/tsconfig.json).
    alias: {
      "@beepyio/sdk/testing": fileURLToPath(
        new URL("packages/sdk/src/testing.ts", import.meta.url),
      ),
      "@beepyio/sdk": fileURLToPath(new URL("packages/sdk/src/index.ts", import.meta.url)),
    },
  },
  test: {
    include: ["packages/*/test/**/*.test.ts", "scripts/test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts"],
      exclude: ["packages/sdk/src/generated/**", "packages/cli/src/bin/**"],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
