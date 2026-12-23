// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { Command } from "commander";
import { createApi } from "../core/api.js";
import { apiHost, resolveApiUrl } from "../core/api-url.js";
import { CliError, isKeyGone } from "../core/errors.js";
import { ExitCode } from "../core/exit-codes.js";
import { hostProfiles, updateHost, type HostProfiles, type Profile } from "../core/key-store.js";
import {
  checkProfileName,
  profileKey,
  profileNames,
  rememberIdentity,
  type Selected,
} from "../core/profiles.js";
import type { Runtime } from "../core/runtime.js";
import { messages } from "../i18n/index.js";
import { clean } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import type { Style } from "../ui/style.js";
import { runAction, type RegisterCommand, type Scope } from "./context.js";
import { endMcp, mcpJson, printMcpSignOut, printNextActive, signOut } from "./logout.js";
import { maskedKey, storageText } from "./render.js";

const t = messages.profiles;

type State = keyof typeof t.states;

/** A profile by name on this API address, or `profile_not_found` with the names there are. */
function named(host: HostProfiles, apiUrl: string, name: string): Selected {
  checkProfileName(name);
  const profile = host.profiles[name];
  if (profile === undefined) {
    throw new CliError("profile_not_found", `"${name}" on ${apiHost(apiUrl)}`, profileNames(host));
  }
  return { name, profile, source: "option" };
}

/** `ok`, `revoked` (the API says the key no longer works), `unreachable`, or `missing` (the key is gone from the store); refreshes what is shown. */
async function checkOne(
  rt: Runtime,
  apiUrl: string,
  name: string,
  profile: Profile,
): Promise<State> {
  const key = await profileKey(rt, profile);
  if (key === null) return "missing";
  try {
    await rememberIdentity(rt, apiUrl, name, await createApi(rt, apiUrl, key).getKey());
    return "ok";
  } catch (error) {
    return isKeyGone(error) ? "revoked" : "unreachable";
  }
}

function asJson(name: string, p: Profile, active: boolean, rt: Runtime, state: State | undefined) {
  return {
    name,
    active,
    account: { email: p.identity?.email ?? null },
    workspace: {
      id: p.identity?.workspace_id ?? null,
      slug: p.identity?.workspace_slug ?? null,
      name: p.identity?.workspace_name ?? null,
    },
    key: p.key,
    made_by_login: p.made_by_login,
    stored_in: storageText(rt, p.storage, "name"),
    channel: p.channel,
    ...(state === undefined ? {} : { state }),
  };
}

/** Plain cells padded to the widest, painted after padding so colour codes do not count. */
export function printTable(
  out: Output,
  s: Style,
  head: readonly string[],
  rows: readonly {
    readonly mark: string;
    readonly cells: readonly string[];
    readonly paint: readonly ((x: string) => string)[];
  }[],
  shrink: readonly number[] = [],
): void {
  const widths = head.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (r.cells[i] ?? "").length)),
  );
  // Too wide for the terminal: the columns in `shrink` give up width first, down to 8, their cells cut with "…".
  const total = () => 4 + widths.reduce((a, b) => a + b, 0) + 2 * (widths.length - 1);
  for (const i of shrink) {
    const over = total() - out.width;
    if (over <= 0) break;
    widths[i] = Math.max(8, (widths[i] ?? 0) - over);
  }
  const ell = s.sym("ell");
  const fit = (c: string, i: number) => {
    const w = widths[i] ?? c.length;
    return c.length <= w ? c : `${c.slice(0, Math.max(0, w - ell.length))}${ell}`;
  };
  const pad = (cells: readonly string[], paint?: readonly ((x: string) => string)[]) =>
    cells
      .map((raw, i) => {
        const c = shrink.includes(i) ? fit(raw, i) : raw;
        const padded = i === cells.length - 1 ? c : c.padEnd(widths[i] ?? 0);
        return paint?.[i]?.(padded) ?? padded;
      })
      .join("  ");
  out.line(`    ${s.paint("subtle", pad(head))}`);
  for (const r of rows) out.line(`  ${r.mark} ${pad(r.cells, r.paint)}`);
}

async function list(rt: Runtime, out: Output, o: { readonly check?: boolean }): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const host = apiHost(apiUrl);
  const names = profileNames(await hostProfiles(rt, apiUrl));
  const states = new Map<string, State>();
  if (o.check === true) {
    const before = await hostProfiles(rt, apiUrl);
    for (const name of names) {
      const profile = before.profiles[name];
      if (profile !== undefined) states.set(name, await checkOne(rt, apiUrl, name, profile));
    }
  }
  const now = await hostProfiles(rt, apiUrl);
  const entries = names.flatMap((name) => {
    const p = now.profiles[name];
    return p === undefined ? [] : [{ name, p, active: now.active === name }];
  });
  if (out.json) {
    out.data({
      api_url: apiUrl,
      active: now.active,
      profiles: entries.map((e) => asJson(e.name, e.p, e.active, rt, states.get(e.name))),
    });
    return ExitCode.Ok;
  }
  const s = out.out;
  if (entries.length === 0) {
    out.line(t.none(host));
    return ExitCode.Ok;
  }
  out.line(s.bold(t.title(host)));
  const head = [
    t.name,
    t.account,
    t.workspace,
    t.channel,
    t.key,
    ...(o.check === true ? [t.state] : []),
  ];
  const muted = (x: string) => s.paint("muted", x);
  const subtle = (x: string) => s.paint("subtle", x);
  const stateColour: Record<State, (x: string) => string> = {
    ok: (x) => s.paint("success", x),
    revoked: (x) => s.paint("error", x),
    unreachable: (x) => s.paint("warning", x),
    missing: (x) => s.paint("error", x),
  };
  const rows = entries.map(({ name, p, active }) => {
    const state = states.get(name);
    return {
      mark: active ? s.paint("accent", "*") : " ",
      cells: [
        name,
        clean(p.identity?.email ?? t.unknown),
        clean(p.identity?.workspace_name ?? t.unknown),
        p.channel === null ? t.unknown : `#${clean(p.channel.name)}`,
        p.key === null ? t.unknown : maskedKey(s, p.key),
        ...(state === undefined ? [] : [t.states[state]]),
      ],
      paint: [
        (x: string) => (active ? s.paint("accent", x) : x),
        muted,
        (x: string) => x,
        muted,
        subtle,
        state === undefined ? muted : stateColour[state],
      ],
    };
  });
  printTable(out, s, head, rows, [1, 2]);
  out.line();
  out.line(
    now.active === null
      ? `  ${s.paint("muted", t.noneInUse)}`
      : `  ${s.paint("accent", "*")} ${s.paint("muted", t.inUse)}`,
  );
  return ExitCode.Ok;
}

async function use(rt: Runtime, out: Output, name: string): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const chosen = named(await hostProfiles(rt, apiUrl), apiUrl, name);
  await updateHost(rt, apiUrl, (host) => ({ ...host, active: chosen.name }));
  const id = chosen.profile.identity;
  const whoText = [id?.email, id?.workspace_name]
    .filter((x): x is string => x !== null && x !== undefined)
    .map(clean)
    .join(" · ");
  if (out.json) out.data({ status: "active", profile: chosen.name });
  else
    out.line(`${out.out.paint("success", out.out.sym("ok"))} ${t.nowUsing(chosen.name, whoText)}`);
  return ExitCode.Ok;
}

async function rename(rt: Runtime, out: Output, from: string, to: string): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const host = await hostProfiles(rt, apiUrl);
  const old = named(host, apiUrl, from);
  checkProfileName(to);
  if (to !== from && Object.hasOwn(host.profiles, to)) throw new CliError("profile_exists", to);
  await updateHost(rt, apiUrl, (h) => ({
    active: h.active === from ? to : h.active,
    profiles: Object.fromEntries(
      Object.entries(h.profiles).map(([n, p]) => [n === from ? to : n, p] as const),
    ),
  }));
  if (out.json) out.data({ status: "renamed", from: old.name, to });
  else out.line(`${out.out.paint("success", out.out.sym("ok"))} ${t.renamed(from, to)}`);
  return ExitCode.Ok;
}

async function remove(rt: Runtime, out: Output, scope: Scope, name: string): Promise<ExitCode> {
  const apiUrl = resolveApiUrl(rt.env);
  const host = await hostProfiles(rt, apiUrl);
  const chosen = named(host, apiUrl, name);
  const done = await signOut(rt, scope, apiUrl, chosen.name, chosen.profile);
  const mcp = await endMcp(rt, [done.name]);
  if (out.json) {
    out.data({
      status: "removed",
      profile: done.name,
      revoked: done.revoked,
      key: done.key,
      removed_from: done.removedFrom,
      active: done.active,
      ...mcpJson(mcp),
    });
  } else {
    const s = out.out;
    const key = maskedKey(s, done.key);
    const where = storageText(rt, done.removedFrom, "where");
    const text = !done.madeByLogin
      ? t.removedOnly
      : done.revoked
        ? t.removedRevoked
        : done.keyMissing
          ? t.removedNotFound
          : t.removedGone;
    out.line(`${s.paint("success", s.sym("ok"))} ${text(done.name, key, where)}`);
  }
  printMcpSignOut(out, mcp);
  printNextActive(out, host.active, done.active, Object.keys(host.profiles).length - 1);
  return ExitCode.Ok;
}

export const registerProfiles: RegisterCommand = (program, ctx) => {
  const profiles = program
    .command("profiles")
    .description(messages.commands.profiles)
    .addHelpText("after", t.examples);
  profiles
    .command("list", { isDefault: true })
    .description(t.list)
    .option("--check", t.check)
    .action(async (opts: { check?: boolean }, cmd: Command) => {
      await runAction(ctx, cmd, (out) => list(ctx.rt, out, opts));
    });
  profiles
    .command("use")
    .description(t.use)
    .argument("<name>")
    .action(async (name: string, _opts: unknown, cmd: Command) => {
      await runAction(ctx, cmd, (out) => use(ctx.rt, out, name));
    });
  profiles
    .command("rename")
    .description(t.rename)
    .argument("<old>")
    .argument("<new>")
    .action(async (from: string, to: string, _opts: unknown, cmd: Command) => {
      await runAction(ctx, cmd, (out) => rename(ctx.rt, out, from, to));
    });
  profiles
    .command("remove")
    .description(t.remove)
    .argument("<name>")
    .action(async (name: string, _opts: unknown, cmd: Command) => {
      await runAction(ctx, cmd, (out, scope) => remove(ctx.rt, out, scope, name));
    });
};
