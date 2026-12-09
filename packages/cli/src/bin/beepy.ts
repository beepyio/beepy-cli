#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import { run } from "../program.js";

process.exitCode = await run(process.argv.slice(2), {
  out: (text) => {
    process.stdout.write(text);
  },
  err: (text) => {
    process.stderr.write(text);
  },
  outIsTTY: process.stdout.isTTY,
  errIsTTY: process.stderr.isTTY,
  columns: process.stderr.columns,
});
