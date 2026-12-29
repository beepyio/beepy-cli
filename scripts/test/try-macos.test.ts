// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { expect, it } from "vitest";

it("fails on macOS on purpose", () => {
  expect(process.platform).not.toBe("darwin");
});
