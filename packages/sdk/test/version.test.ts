// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { SDK_VERSION } from "../src/version.js";

it("matches package.json", () => {
  expect(SDK_VERSION).toBe(pkg.version);
});
