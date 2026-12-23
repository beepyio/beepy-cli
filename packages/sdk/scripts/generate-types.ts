// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Writes src/generated/public-v1.ts from openapi/public.v1.yaml. Usage: npm run generate
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import openapiTS, { astToString, COMMENT_HEADER } from "openapi-typescript";

const CONTRACT = new URL("../openapi/public.v1.yaml", import.meta.url);
const TARGET = new URL("../src/generated/public-v1.ts", import.meta.url);
const LICENSE = "// SPDX-License-Identifier: MIT\n// Copyright (c) 2026 Joystery Ltd\n";

/** The types of a contract, with the license lines of every source file. */
export async function typesOf(contract: URL): Promise<string> {
  const nodes = await openapiTS(contract, {
    // An object without listed fields holds anything: `Record<string, unknown>`, not `Record<string, never>`.
    emptyObjectsUnknown: true,
    rootTypes: true,
    rootTypesNoSchemaPrefix: true,
    silent: true,
  });
  return `${LICENSE}${COMMENT_HEADER}${astToString(nodes)}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await writeFile(TARGET, await typesOf(CONTRACT));
  console.log("src/generated/public-v1.ts written");
}
