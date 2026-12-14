// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD

/** One line of a diff: kept (` `), removed (`-`) or added (`+`); `gap` stands for kept lines left out. */
export type DiffLine =
  | { readonly mark: " " | "-" | "+"; readonly text: string }
  | { readonly mark: "gap"; readonly count: number };

const CONTEXT = 2;

/** A line diff of two small texts (longest common subsequence), with `CONTEXT` kept lines around each change. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.replace(/\n$/, "").split("\n");
  const b = after === "" ? [] : after.replace(/\n$/, "").split("\n");
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    const row = lcs[i] ?? [];
    const next = lcs[i + 1] ?? [];
    for (let j = m - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? (next[j + 1] ?? 0) + 1 : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const all: { mark: " " | "-" | "+"; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      all.push({ mark: " ", text: a[i] ?? "" });
      i++;
      j++;
    } else if (i < n && (j === m || (lcs[i + 1]?.[j] ?? 0) >= (lcs[i]?.[j + 1] ?? 0))) {
      all.push({ mark: "-", text: a[i] ?? "" });
      i++;
    } else {
      all.push({ mark: "+", text: b[j] ?? "" });
      j++;
    }
  }
  const near = all.map((_, k) =>
    all.slice(Math.max(0, k - CONTEXT), k + CONTEXT + 1).some((line) => line.mark !== " "),
  );
  const out: DiffLine[] = [];
  let skipped = 0;
  all.forEach((line, k) => {
    if (near[k] === true) {
      if (skipped > 0) out.push({ mark: "gap", count: skipped });
      skipped = 0;
      out.push(line);
    } else skipped++;
  });
  if (skipped > 0) out.push({ mark: "gap", count: skipped });
  return out;
}
