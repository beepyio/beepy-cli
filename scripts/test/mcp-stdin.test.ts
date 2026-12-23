// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MCP_CASES, MESSAGES, runMcp } from "../lib/mcp-smoke.ts";

const hooks = new URL("./run-source.ts", import.meta.url).href;
const beepy = fileURLToPath(new URL("../../packages/cli/src/bin/beepy.ts", import.meta.url));

/** The other `beepy mcp` tests hand the lines in; here a real process reads its real stdin. */
describe("beepy mcp on a real stdin", () => {
  it.concurrent.each(MCP_CASES)(
    "answers every message sent the moment it starts: $name",
    { timeout: 30_000 },
    async (c) => {
      const { code, answered, posted, stderr } = await runMcp(
        process.execPath,
        ["--import", hooks, beepy],
        c,
      );
      const ids = Array.from({ length: MESSAGES }, (_, i) => i + 1);
      expect(
        [...answered].sort((a, b) => a - b),
        stderr,
      ).toEqual(ids);
      expect(code).toBe(0);
      expect(posted).toHaveLength(c.connected ? MESSAGES : 0);
      if (c.connected) {
        expect(posted[0]).toBe("initialize");
        expect(stderr).toContain("the agent acts for smoke@example.com");
      }
    },
  );
});
