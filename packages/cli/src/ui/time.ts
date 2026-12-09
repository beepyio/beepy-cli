// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
const UNITS: readonly (readonly [string, number])[] = [
  ["d", 86_400],
  ["h", 3_600],
  ["m", 60],
  ["s", 1],
];

/** `40s`, `1m 12s`, `10m`, `1h 30m`, `2d 4h`: the two largest units, zeros left out. */
export function duration(seconds: number): string {
  let left = Math.max(0, Math.round(seconds));
  const parts: string[] = [];
  for (const [unit, size] of UNITS) {
    const n = Math.floor(left / size);
    left -= n * size;
    if (n > 0 && parts.length < 2) parts.push(`${String(n)}${unit}`);
    else if (parts.length > 0) break;
  }
  return parts.length === 0 ? "0s" : parts.join(" ");
}

/** Time left on a spinner line: `9:48`, `1:02:05`. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3_600);
  const m = Math.floor((total % 3_600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${String(h)}:${String(m).padStart(2, "0")}:${s}` : `${String(m)}:${s}`;
}

/** Whole minutes left, rounded up: `9m left` while 8m 01s to 9m are left. */
export function minutesLeft(ms: number): number {
  return Math.max(1, Math.ceil(ms / 60_000));
}

/** A moment as the person reads it: `14:52` on the same day, else `10 Dec, 14:52`; null when not a date. */
export function timeOfDay(
  iso: string,
  nowMs: number,
  o: { readonly locale: string; readonly timeZone?: string | undefined },
): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const zone = validZone(o.timeZone) ? { timeZone: o.timeZone } : {};
  const time = new Intl.DateTimeFormat(o.locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...zone,
  }).format(at);
  const day = (d: Date) =>
    new Intl.DateTimeFormat(o.locale, { day: "numeric", month: "short", ...zone }).format(d);
  return day(at) === day(new Date(nowMs)) ? time : `${day(at)}, ${time}`;
}

/** `TZ` as Intl takes it; a POSIX value such as `:/etc/localtime` is left to the system. */
function validZone(zone: string | undefined): zone is string {
  if (zone === undefined || zone === "") return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
