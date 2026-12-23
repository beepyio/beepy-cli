// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { describe, expect, it } from "vitest";
import { maskSecrets } from "../src/core/secret-mask.js";

// Secret-shaped test values are put together at run time, so secret scanners never see one in the source.
const fake = (prefix: string, body: string, times: number) => `${prefix}${body.repeat(times)}`;
const mask = (text: string) => maskSecrets(text, null);
/** A PEM marker line, such as `pem("BEGIN", "RSA")` for the first line of an RSA private key. */
const pem = (edge: "BEGIN" | "END", kind: string, block = "") =>
  `${"-".repeat(5)}${edge} ${kind} PRIVATE KEY${block}${"-".repeat(5)}`;

describe("secret shapes in --tail output", () => {
  it("hides well-known token shapes and keeps the prefix that names them", () => {
    const cases: readonly [string, string][] = [
      [fake("AKIA", "Q7", 8), "AKIA…"],
      [fake("ASIA", "Z", 16), "ASIA…"],
      [fake("ghp_", "aB3", 12), "ghp_…"],
      [fake("gho_", "x", 40), "gho_…"],
      [fake("github_pat_", "11Ab_", 8), "github_pat_…"],
      [fake("glpat-", "x-Y_", 6), "glpat-…"],
      [fake("xoxb-", "1234-", 6), "xoxb-…"],
      [
        fake("https://hooks.slack.com/services/", "T0/B1/", 4),
        "https://hooks.slack.com/services/…",
      ],
      [fake("sk_live_", "a1", 12), "sk_live_…"],
      [fake("rk_test_", "Zz", 12), "rk_test_…"],
      [fake("whsec_", "ab+/", 6), "whsec_…"],
      [fake("npm_", "a1B2", 9), "npm_…"],
      [fake("AIza", "S", 35), "AIza…"],
      [fake("sk-ant-", "api03_", 6), "sk-ant-…"],
      [fake("sk-proj-", "Ab-", 10), "sk-proj-…"],
      [`${fake("eyJ", "hbGc", 4)}.${fake("eyJ", "zdWI", 4)}.${fake("", "c2ln", 4)}`, "eyJ…"],
      [fake("Bearer ", "tok3n.", 4), "Bearer …"],
      [fake("Authorization: Basic ", "dXNl", 4), "Authorization: Basic …"],
      [
        `https://deploy:${fake("", "pw", 6)}@example.com/repo.git`,
        "https://deploy:…@example.com/repo.git",
      ],
    ];
    for (const [secret, shown] of cases) {
      expect(mask(`before ${secret} after`)).toBe(`before ${shown} after`);
    }
  });

  it("hides values whose name says they are secret, in env, flag, YAML, JSON and query style", () => {
    const value = fake("", "hunter", 2);
    expect(mask(`DB_PASSWORD=${value}`)).toBe("DB_PASSWORD=…");
    expect(mask(`--password=${value} --verbose`)).toBe("--password=… --verbose");
    expect(mask(`aws_secret_access_key = ${value}`)).toBe("aws_secret_access_key = …");
    expect(mask(`  client_secret: ${value}`)).toBe("  client_secret: …");
    expect(mask(`{"apiKey": "${value} two", "user": "ann"}`)).toBe(
      `{"apiKey": "…", "user": "ann"}`,
    );
    expect(mask(`passphrase='${value}'`)).toBe("passphrase='…'");
    expect(mask(`GET /hook?token=${value}&page=2`)).toBe("GET /hook?token=…&page=2");
    expect(mask(`password=""`)).toBe(`password=""`);
  });

  it("leaves ordinary output alone", () => {
    const plain = [
      "PWD=/home/ann/project",
      "author: Ann",
      "Basic authentication succeeded",
      "Bearer of good news",
      "https://example.com:8443/path",
      "AKIA is a prefix, AKIA1234 is too short",
      "ghp_short",
      "sk-learn 1.5 installed",
      "password reset sent",
    ].join("\n");
    expect(mask(plain)).toBe(plain);
  });

  it("hides private key blocks, also when the tail starts or ends inside one", () => {
    const body = fake("", "MIIEowIBAAKCAQEA\n", 3);
    const block = `${pem("BEGIN", "RSA")}\n${body}${pem("END", "RSA")}`;
    expect(mask(`key:\n${block}\ndone`)).toBe(
      `key:\n${pem("BEGIN", "RSA")}\n…\n${pem("END", "RSA")}\ndone`,
    );
    expect(mask(`${body}${pem("END", "OPENSSH")}\nok`)).toBe(`…\n${pem("END", "OPENSSH")}\nok`);
    expect(mask(`start\n${pem("BEGIN", "PGP", " BLOCK")}\n${body}`)).toBe(
      `start\n${pem("BEGIN", "PGP", " BLOCK")}\n…`,
    );
    const cert = `-----BEGIN CERTIFICATE-----\n${body}-----END CERTIFICATE-----`;
    expect(mask(cert)).toBe(cert);
  });

  it("shows a Beepy key as prefix and last 4, the key in use whatever its shape", () => {
    const key = fake("bpy_live_", "k3y", 8);
    expect(mask(`using ${key}`)).toBe(`using bpy_live_…${key.slice(-4)}`);
    expect(mask(`BEEPY_API_KEY=${key}`)).toBe(`BEEPY_API_KEY=bpy_live_…${key.slice(-4)}`);
    const odd = fake("bpy_live_", "ab!", 6);
    expect(maskSecrets(`key ${odd} end`, odd)).toBe(`key bpy_live_…${odd.slice(-4)} end`);
  });

  it("takes linear time on long lines", () => {
    const long = [
      "a".repeat(262_144),
      "a ".repeat(131_072),
      "password".repeat(32_768),
      "eyJ".repeat(87_381),
      `${pem("BEGIN", "RSA")}${"x".repeat(262_000)}`,
      "://a:".repeat(52_428),
    ];
    const started = performance.now();
    for (const text of long) mask(text);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
