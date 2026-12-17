// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkConfigDir, configDir, writePrivate } from "./key-store.js";
import type { Runtime } from "./runtime.js";

/** How this beepy was installed: it decides the update command, and whether there is one to suggest at all. */
export type InstallMethod = "npm" | "brew" | "installer" | "npx" | "source";

export interface UpdateNotice {
  readonly latest: string;
  readonly current: string;
  readonly method: "npm" | "brew" | "installer";
}

export interface UpdateCheck {
  /** Waits a moment for a check that is still running, then says whether to show the line (and remembers that it did). */
  finish(): Promise<UpdateNotice | null>;
}

/** The public release list: the request goes to GitHub, so Beepy never learns which computers run the CLI. */
export const RELEASES_URL = "https://api.github.com/repos/beepyio/beepy-cli/releases?per_page=20";
const DAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 2_000;
/** The most a command's end waits for a check still running; a slower answer is used the next day. */
const END_WAIT_MS = 300;
const CACHE_FILE = "update-check.json";

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

interface Parsed {
  readonly core: readonly [number, number, number];
  readonly pre: readonly string[];
}

function parse(version: string): Parsed | null {
  const m = SEMVER.exec(version.trim());
  if (m === null) return null;
  return {
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] === undefined ? [] : m[4].split("."),
  };
}

export function isVersion(version: string): boolean {
  return parse(version) !== null;
}

/** SemVer precedence: below 0 when `a` is older than `b`, 0 when equal, above 0 when newer. Build metadata is ignored. */
export function compareVersions(a: string, b: string): number {
  const x = parse(a);
  const y = parse(b);
  if (x === null || y === null) throw new Error(`Not a version: ${x === null ? a : b}`);
  for (let i = 0; i < 3; i++) {
    const diff = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** The newest release in a GitHub release list; pre-releases count only for someone already on one. */
export function newestRelease(body: unknown, current: string): string | null {
  if (!Array.isArray(body)) return null;
  const onPrerelease = current.includes("-");
  let newest: string | null = null;
  for (const release of body as readonly unknown[]) {
    if (typeof release !== "object" || release === null) continue;
    const { tag_name: tag, draft } = release as { tag_name?: unknown; draft?: unknown };
    if (typeof tag !== "string" || draft === true || !isVersion(tag)) continue;
    const version = tag.replace(/^v/, "");
    if (version.includes("-") && !onPrerelease) continue;
    if (newest === null || compareVersions(version, newest) > 0) newest = version;
  }
  return newest;
}

/** Tells the install paths apart by where the running program lives. */
export function installMethod(
  rt: Pick<Runtime, "execPath" | "scriptPath" | "compiled">,
): InstallMethod {
  const norm = (path: string) => path.replaceAll("\\", "/");
  if (rt.compiled) return /\/Cellar\/|\/homebrew\//i.test(norm(rt.execPath)) ? "brew" : "installer";
  const script = norm(rt.scriptPath);
  if (script.includes("/_npx/")) return "npx";
  if (script.includes("/node_modules/@beepyio/cli/")) return "npm";
  return "source";
}

interface Cache {
  readonly checked_at: number;
  readonly latest: string | null;
  readonly notified_at: number;
}

/** The version cache; empty when missing, damaged, or in a config folder others may write. */
async function readCache(rt: Runtime): Promise<Cache> {
  try {
    await checkConfigDir(rt);
    const raw = JSON.parse(
      await readFile(join(configDir(rt), CACHE_FILE), "utf8"),
    ) as Partial<Cache>;
    return {
      checked_at: typeof raw.checked_at === "number" ? raw.checked_at : 0,
      latest: typeof raw.latest === "string" && isVersion(raw.latest) ? raw.latest : null,
      notified_at: typeof raw.notified_at === "number" ? raw.notified_at : 0,
    };
  } catch {
    return { checked_at: 0, latest: null, notified_at: 0 };
  }
}

async function fetchNewest(
  rt: Runtime,
  current: string,
  signal: AbortSignal,
): Promise<string | null> {
  const response = await rt.fetch(
    new Request(RELEASES_URL, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "beepy-cli" },
      signal,
    }),
  );
  if (!response.ok) return null;
  return newestRelease(await response.json(), current);
}

const NONE: UpdateCheck = { finish: () => Promise.resolve(null) };

/**
 * Starts the daily "new version" check. At most one request a day (the time is saved before the request, so a failed one is
 * not repeated), and the line at most once a day. Every failure is silent: the check never changes what a command does.
 */
export function startUpdateCheck(rt: Runtime, current: string): UpdateCheck {
  const method = installMethod(rt);
  if (!isVersion(current) || current === "0.0.0" || method === "npx" || method === "source")
    return NONE;
  const state = (async () => {
    const cache = await readCache(rt);
    if (rt.now() - cache.checked_at < DAY_MS) return { cache, fresh: null, abort: null };
    await writePrivate(rt, CACHE_FILE, { ...cache, checked_at: rt.now() });
    const abort = new AbortController();
    const timer = setTimeout(() => {
      abort.abort();
    }, REQUEST_TIMEOUT_MS);
    timer.unref();
    const fresh = fetchNewest(rt, current, abort.signal)
      .catch(() => null)
      .finally(() => {
        clearTimeout(timer);
      });
    return { cache, fresh, abort };
  })().catch(() => null);

  return {
    finish: async () => {
      try {
        const started = await state;
        if (started === null) return null;
        let latest = started.cache.latest;
        if (started.fresh !== null) {
          const ended = await Promise.race([
            started.fresh,
            rt.sleep(END_WAIT_MS).then(() => undefined),
          ]);
          started.abort.abort();
          if (ended !== undefined) {
            latest = ended;
            await writePrivate(rt, CACHE_FILE, { ...(await readCache(rt)), latest });
          }
        }
        if (latest === null || compareVersions(latest, current) <= 0) return null;
        const cache = await readCache(rt);
        if (rt.now() - cache.notified_at < DAY_MS) return null;
        await writePrivate(rt, CACHE_FILE, { ...cache, notified_at: rt.now() });
        return { latest, current, method };
      } catch {
        return null;
      }
    },
  };
}
