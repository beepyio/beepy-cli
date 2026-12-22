// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Runs `beepy mcp` as an agent does, against a mock MCP server on this computer: every message sent the moment it starts must
// be answered. No account, key or network needed.
// Usage: node scripts/smoke-mcp.ts <beepy command> [its arguments]
import { smokeMcp } from "./lib/mcp-smoke.ts";

const [command, ...args] = process.argv.slice(2);
if (command === undefined) throw new Error("Usage: node scripts/smoke-mcp.ts <beepy command> …");

await smokeMcp(command, args, (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) process.exitCode = 1;
});
