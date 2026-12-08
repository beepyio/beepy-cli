import { CST, Lexer, parse } from "yaml";

/**
 * Text that belongs to the people who write the API, not to its readers: section signs, "TBD", work-item ids such as `ab-12`,
 * dated decision references. The published contract never holds it; this guard makes sure a copy does not bring it in.
 */
const INTERNAL_TEXT =
  /§|design note|\bTBD\b|\b[a-z]{2,5}-(?:[a-z]+-)?\d{2}\b|\bdecision \d{4}-\d{2}-\d{2}\b/i;
const INTERNAL_KEYS = new Set(["x-status", "x-function"]);
const TEXT_KEYS = new Set(["title", "summary", "description"]);

export interface Finding {
  /** Where: a JSON pointer, or `comment` for a YAML comment. */
  readonly where: string;
  readonly text: string;
}

function walk(node: unknown, path: string, key: string, findings: Finding[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => {
      walk(item, `${path}/${String(index)}`, "", findings);
    });
    return;
  }
  if (node !== null && typeof node === "object") {
    for (const [childKey, child] of Object.entries(node)) {
      const childPath = `${path}/${childKey.replaceAll("~", "~0").replaceAll("/", "~1")}`;
      if (INTERNAL_KEYS.has(childKey)) {
        findings.push({ where: childPath, text: childKey });
      }
      walk(child, childPath, childKey, findings);
    }
    return;
  }
  if (typeof node === "string" && TEXT_KEYS.has(key) && INTERNAL_TEXT.test(node)) {
    const match = INTERNAL_TEXT.exec(node)?.[0] ?? "";
    findings.push({ where: path, text: match });
  }
}

/** Every comment and internal marker in an OpenAPI document; an empty list means the copy may be published. */
export function findInternalMarkers(source: string): Finding[] {
  const findings: Finding[] = [];
  for (const token of new Lexer().lex(source)) {
    if (CST.tokenType(token) === "comment") {
      findings.push({ where: "comment", text: token.trim() });
    }
  }
  walk(parse(source), "", "", findings);
  return findings;
}
