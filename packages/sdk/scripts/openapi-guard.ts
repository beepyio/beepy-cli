// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { CST, Lexer, parse } from "yaml";

/**
 * Text that belongs to the people who write the API, not to its readers: section signs, "TBD", work-item ids such as `ab-12`,
 * dated or named decisions (one or several), review ids such as `review S-3`, team roles. The published contract never holds it; this guard makes sure a copy does not bring it in.
 * Kept equal to the patterns of the API's `beepy:contract-publish` command (same literals, two halves).
 */
const INTERNAL_TEXT =
  /\b[a-z]+-fix-\d+\b|\b(?:dash|cli|adm|admin|ops|pd|mob|stat|qa|devp|land|docs|pm)-\d+\b|\bdecisions?\s+"?20\d\d|\b20\d\d-\d\d-\d\d\b(?!T)|\bfounder\b|\bPM\b|\breview (?:[A-Z]-?)?\d+\b|\bR\d+-\d+\b|\b[OQ]\d+(?:-\d+)?\b|\bQ[A-Z]\d+\b|\bDM-\d+\b|§|design note|\bTBD\b|\b[a-z]{2,5}-(?:[a-z]+-)?\d{2}\b|\bround \d+\b|\bchapter \d+|\bdecisions?\s+["“]|\(decided\b|\bdecided[,;)]|\bstep [A-Z]\d+\b|\bnot drawn\b|\bT-[A-Z]*\d+\b|\bProduct Design\b/iu;
/** The case-sensitive half, so `v2.4.1`, `S256` and the word "proposal" stay: `PROPOSAL` and bare upper-case ids (`B17`, `K7`). */
const INTERNAL_TEXT_CASED = /\bPROPOSAL\b|\b[A-Z]{1,2}\d{1,2}\b/u;
const INTERNAL_KEYS = new Set(["x-status", "x-function"]);
const TEXT_KEYS = new Set(["title", "summary", "description"]);

export interface Finding {
  /** Where: a JSON pointer, or `comment` for a YAML comment. */
  readonly where: string;
  readonly text: string;
}

/** The first internal marker in a text, by position; the case-insensitive half wins a tie. Null when there is none. */
export function firstInternalText(text: string): string | null {
  const loose = INTERNAL_TEXT.exec(text);
  const cased = INTERNAL_TEXT_CASED.exec(text);
  if (loose === null) return cased?.[0] ?? null;
  if (cased === null || loose.index <= cased.index) return loose[0];
  return cased[0];
}

/** An OpenAPI extension key (`x-rate-limit`): every string under one is published text. */
function isExtension(key: string): boolean {
  return key.startsWith("x-");
}

function walk(
  node: unknown,
  path: string,
  key: string,
  inExtension: boolean,
  findings: Finding[],
): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => {
      walk(item, `${path}/${String(index)}`, "", inExtension, findings);
    });
    return;
  }
  if (node !== null && typeof node === "object") {
    for (const [childKey, child] of Object.entries(node)) {
      const childPath = `${path}/${childKey.replaceAll("~", "~0").replaceAll("/", "~1")}`;
      if (INTERNAL_KEYS.has(childKey)) {
        findings.push({ where: childPath, text: childKey });
      }
      walk(child, childPath, childKey, inExtension || isExtension(childKey), findings);
    }
    return;
  }
  if (typeof node === "string" && (inExtension || TEXT_KEYS.has(key))) {
    const match = firstInternalText(node);
    if (match !== null) findings.push({ where: path, text: match });
  }
}

/**
 * Every comment and internal marker in an OpenAPI document — in `title`, `summary`, `description` and every string under an
 * `x-*` extension; an empty list means the copy may be published. */
export function findInternalMarkers(source: string): Finding[] {
  const findings: Finding[] = [];
  for (const token of new Lexer().lex(source)) {
    if (CST.tokenType(token) === "comment") {
      findings.push({ where: "comment", text: token.trim() });
    }
  }
  walk(parse(source), "", "", false, findings);
  return findings;
}
