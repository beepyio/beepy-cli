// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { WORDMARK_ON_DARK, WORDMARK_ON_LIGHT } from "./wordmark.js";

/** Which way the browser step ended. */
export type PageState = "done" | "failed";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);

const icon = (paths: string) =>
  `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

const MARKS: Record<PageState, string> = {
  done: icon('<path d="M20 6 9 17l-5-5"/>'),
  failed: icon('<circle cx="12" cy="12" r="9.5"/><path d="M12 7.5v5.5M12 16.5v.01"/>'),
};

// Public legal and help pages, the same as the web dashboard footer.
const LEGAL_LINKS: readonly (readonly [string, string])[] = [
  ["Terms", "https://beepy.io/terms"],
  ["Privacy", "https://beepy.io/privacy"],
  ["Help", "https://beepy.io/support"],
];
const LEGAL = LEGAL_LINKS.map(
  ([label, url]) => `<a href="${url}" rel="noreferrer">${label}</a>`,
).join("");

// Brand colours, light and dark; the dark set follows the browser's colour scheme.
const STYLE = `:root{color-scheme:light dark;--canvas:#F0F5FC;--card:#FFFFFF;--line:#D8E0EC;--text:#19202A;--muted:#545B65;--ok:#137738;--okSoft:#E2F3E8;--warn:#886200;--warnSoft:#FAF0D4}
@media (prefers-color-scheme:dark){:root{--canvas:#0E131A;--card:#191E27;--line:#30363F;--text:#ECEFF3;--muted:#AAAEB5;--ok:#7CD591;--okSoft:#12291B;--warn:#F1C961;--warnSoft:#2C2510}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;background:var(--canvas);color:var(--text);font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
header{height:64px;flex:none;display:flex;align-items:center;padding:0 32px}
.wm{display:block;height:26px;width:auto}.wd{display:none}
@media (prefers-color-scheme:dark){.wl{display:none}.wd{display:block}}
main{flex:1;display:flex;align-items:center;justify-content:center;padding:16px}
section{width:100%;max-width:400px;text-align:center;background:var(--card);border-radius:20px;padding:40px 40px 32px;box-shadow:0 0 0 1px var(--line)}
.halo{width:56px;height:56px;border-radius:28px;display:flex;align-items:center;justify-content:center;margin:0 auto 18px}
.done .halo{background:var(--okSoft);color:var(--ok)}.failed .halo{background:var(--warnSoft);color:var(--warn)}
h1{font-size:26px;line-height:32px;font-weight:700;letter-spacing:-.01em;margin:0 0 6px}
p{font-size:15px;line-height:22px;color:var(--muted);margin:0}
footer{flex:none;display:flex;justify-content:space-between;align-items:center;padding:16px 32px;font-size:13px;color:var(--muted)}
nav{display:flex;gap:18px}nav a{color:var(--muted);text-decoration:none}nav a:hover{text-decoration:underline}
@media (max-width:599px){header{height:56px;padding:0 20px;justify-content:center}.wm{height:24px}main{padding:24px 20px}section{background:none;box-shadow:none;padding:0}footer{flex-direction:column;gap:6px;padding:12px 20px 20px}}`;

/**
 * The small page the browser shows when it comes back to the CLI.
 * Self-contained: inline CSS and SVG only, no scripts, no outside resources.
 */
export function browserPage(
  state: PageState,
  title: string,
  text: string,
  year = new Date().getFullYear(),
): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
${STYLE}
</style></head>
<body class="${state}"><header><span role="img" aria-label="beepy.">${WORDMARK_ON_LIGHT}${WORDMARK_ON_DARK}</span></header>
<main><section><span class="halo">${MARKS[state]}</span><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></section></main>
<footer><nav>${LEGAL}</nav><span>&#169; ${String(year)} Beepy</span></footer></body></html>
`;
}
