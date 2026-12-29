// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd

/** An order given to a program for databases on its command line. */
const ORDER =
  /(?<![\w.-])(?:psql|mysql|mariadb)(?:\.exe)?\s(?:[^\n|;&]{0,1000}?\s)?(?:-[A-Za-z]{0,8}[ce](?![\w-])|--(?:command|execute)(?![\w-]))/i;
/** A statement, wherever it stands. */
const STATEMENT =
  /\b(?:(?:insert|replace|merge)\s+into|delete\s+from|truncate\s+table|select\s[^;]{0,500}?\sfrom|update\s[^;&|]{1,200}?\sset|(?:create|alter|drop)\s+(?:table|database|schema|view|index|user|role|function|sequence|type|extension))\s/i;

/** Is there SQL in the line? It does more than one can tell from its words, so the ask always says so. */
export const holdsSql = (line: string): boolean => ORDER.test(line) || STATEMENT.test(line);
