// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { indentUnit, removeNested, setNested } from "../src/core/json-edit.js";

const ENTRY = { command: "beepy", args: ["mcp"] };

describe("setNested", () => {
  it("adds the outer object at the end of the root when it is missing", () => {
    const text = '{\n    "theme": "dark"\n}\n';
    expect(setNested(text, "mcpServers", "beepy", ENTRY)).toBe(
      '{\n    "theme": "dark",\n    "mcpServers": {\n        "beepy": {\n            "command": "beepy",\n            "args": [\n                "mcp"\n            ]\n        }\n    }\n}\n',
    );
  });

  it("fills an empty object and an empty file object", () => {
    expect(setNested('{ "mcpServers": {} }', "mcpServers", "beepy", { a: 1 })).toBe(
      '{ "mcpServers": {\n  "beepy": {\n    "a": 1\n  }\n} }',
    );
    expect(setNested("{}\n", "mcpServers", "beepy", 1)).toBe(
      '{\n  "mcpServers": {\n    "beepy": 1\n  }\n}\n',
    );
  });

  it("reads strings with quotes, braces and escapes as strings", () => {
    const text = '{"mcpServers":{"x":{"args":["a\\"}b","{[,"],"n":-1.5e3,"t":true,"z":null}}}';
    const after = setNested(text, "mcpServers", "beepy", 2);
    expect(after).toBe(text.replace("null}}}", 'null}, "beepy": 2}}'));
    expect(JSON.parse(after)).toEqual({
      ...(JSON.parse(text) as object),
      mcpServers: { ...(JSON.parse(text) as { mcpServers: object }).mcpServers, beepy: 2 },
    });
  });

  it("replaces only the value of an existing member", () => {
    const text = '{\n  "mcpServers": {\n    "beepy": {"old": true},\n    "b": 1\n  }\n}';
    expect(setNested(text, "mcpServers", "beepy", { v: 2 })).toBe(
      '{\n  "mcpServers": {\n    "beepy": {\n      "v": 2\n    },\n    "b": 1\n  }\n}',
    );
  });
});

describe("removeNested", () => {
  it("takes out the first, a middle and the last member with their commas", () => {
    const text = '{\n  "s": {\n    "a": 1,\n    "b": 2,\n    "c": 3\n  }\n}';
    expect(removeNested(text, "s", "a")).toBe('{\n  "s": {\n    "b": 2,\n    "c": 3\n  }\n}');
    expect(removeNested(text, "s", "b")).toBe('{\n  "s": {\n    "a": 1,\n    "c": 3\n  }\n}');
    expect(removeNested(text, "s", "c")).toBe('{\n  "s": {\n    "a": 1,\n    "b": 2\n  }\n}');
  });

  it("drops the outer object when it is left empty, and gives null when nothing is left", () => {
    expect(removeNested('{"keep": 1, "s": {"b": 2}}', "s", "b")).toBe('{"keep": 1}');
    expect(removeNested('{"s": {"b": 2}, "keep": 1}', "s", "b")).toBe('{"keep": 1}');
    expect(removeNested('{"s": {"b": 2}}\n', "s", "b")).toBeNull();
  });

  it("leaves the text alone when the member is not there", () => {
    expect(removeNested('{"s": {"a": 1}}', "s", "b")).toBe('{"s": {"a": 1}}');
    expect(removeNested('{"t": 1}', "s", "b")).toBe('{"t": 1}');
  });
});

describe("indentUnit", () => {
  it("is the first indented line's indent, else two spaces", () => {
    expect(indentUnit('{\n\t"a": 1\n}')).toBe("\t");
    expect(indentUnit('{"a": 1}')).toBe("  ");
  });
});
