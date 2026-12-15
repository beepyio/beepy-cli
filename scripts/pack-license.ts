// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
// Puts the repository LICENSE (and, with `readme`, the repository README) into the package being packed and takes them out
// again afterwards. npm runs this in the package folder: `prepack` → `add`, `postpack` → `remove`. The copies are git-ignored.
// The README's relative links and images point into the repository, so they are made absolute for the npm page.
import { copyFile, readFile, rm, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const repo = "https://github.com/beepyio/beepy-cli";
const raw = "https://raw.githubusercontent.com/beepyio/beepy-cli/main/";

/** Makes every relative address in Markdown links and HTML `src` / `srcset` / `href` attributes absolute. */
function absoluteReadme(text: string): string {
  const absolute = (path: string, image: boolean): string =>
    /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(path)
      ? path
      : `${image ? raw : `${repo}/blob/main/`}${path.replace(/^\.\//, "")}`;
  const isImage = (path: string): boolean => /\.(?:svg|png|jpe?g|gif|webp)(?:[?#].*)?$/i.test(path);
  return text
    .replace(
      /(\b(?:src|srcset|href)=")([^"]+)(")/g,
      (_m, a: string, path: string, b: string) => `${a}${absolute(path, isImage(path))}${b}`,
    )
    .replace(
      /(\]\()([^)\s]+)(\))/g,
      (_m, a: string, path: string, b: string) => `${a}${absolute(path, isImage(path))}${b}`,
    );
}

const [action, extra] = process.argv.slice(2);
const withReadme = extra === "readme";

switch (action) {
  case "add":
    await copyFile(new URL("LICENSE", root), "LICENSE");
    if (withReadme) {
      await writeFile(
        "README.md",
        absoluteReadme(await readFile(new URL("README.md", root), "utf8")),
      );
    }
    break;
  case "remove":
    await rm("LICENSE", { force: true });
    if (withReadme) await rm("README.md", { force: true });
    break;
  default:
    console.error("Usage: node scripts/pack-license.ts add|remove [readme]");
    process.exitCode = 64;
}
