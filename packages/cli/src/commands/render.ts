// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import type { KeyInfo, Problem } from "@beepyio/sdk";
import { ExitCode } from "../core/exit-codes.js";
import { ApiError, CliError, isKeyGone, NetworkError, SignInError } from "../core/errors.js";
import { proxyIgnored } from "../core/proxy.js";
import { apiHost } from "../core/api-url.js";
import { keyHint } from "../core/key-mask.js";
import { configDir, type KeySource } from "../core/key-store.js";
import type { Runtime } from "../core/runtime.js";
import { messages as t } from "../i18n/index.js";
import { clean, wrapItems } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import type { Style } from "../ui/style.js";

export type ShownSource = KeySource | "stdin";

/** The key a command is using, as it may be shown: prefix + last 4 and where it came from. */
export interface KeyInUse {
  readonly prefix: string;
  readonly last4: string;
  readonly source: ShownSource;
  /** "BEEPY_API_KEY", "macOS Keychain", "~/.config/beepy/credentials.json" … */
  readonly from: string;
  /** The profile the key belongs to, when it came from one. */
  readonly profile: string | null;
}

export function keyInUse(
  rt: Runtime,
  key: string,
  source: ShownSource,
  profile: string | null = null,
): KeyInUse {
  return { ...keyHint(key), source, from: storageText(rt, source, "name"), profile };
}

/** `bpy_live_…x7Qd`: never more of a key than its prefix and last 4. */
export function maskedKey(
  style: Style,
  k: { readonly prefix: string; readonly last4: string },
): string {
  return `${k.prefix}${style.sym("ell")}${k.last4}`;
}

/** `~/.config/beepy/credentials.json` instead of the full home path. */
function keyFilePath(rt: Runtime): string {
  const path = `${configDir(rt)}/credentials.json`.replace(/\\/g, "/");
  const home = rt.homedir.replace(/\\/g, "/");
  return home !== "" && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** Where a key lives, for a sentence ("the macOS Keychain") or a table cell ("macOS Keychain"). */
export function storageText(rt: Runtime, source: ShownSource, form: "where" | "name"): string {
  if (source === "file") return t.storage.file[form](keyFilePath(rt));
  return t.storage[source][form];
}

/** What a key reaches: "all API channels", the names (up to 3), or "N channels". */
export function reachText(
  access: KeyInfo["channel_access"],
  channels: readonly { readonly name: string }[] | null | undefined,
): string {
  if (access === "all") return t.reach.all;
  const names = (channels ?? []).map((c) => clean(c.name));
  if (names.length === 0) return t.whoami.none;
  return names.length <= 3 ? names.join(", ") : t.reach.many(String(names.length));
}

/** An error as the Problem object `--json` prints. */
export function problemJson(error: unknown): Record<string, unknown> {
  if (error instanceof ApiError) {
    if (error.problem !== null) return error.problem;
    return {
      code: error.message,
      title: t.errors.apiFailed,
      status: error.status,
      request_id: error.requestId,
    };
  }
  if (error instanceof NetworkError)
    return {
      code: "api_unreachable",
      title: t.errors.unreachable(apiHost(error.url)),
      detail: error.reason,
    };
  if (error instanceof SignInError)
    return { code: error.error, title: signInText(error), detail: error.description };
  if (error instanceof CliError) {
    return {
      code: error.code,
      title: cliText(error),
      ...(error.items.length > 0 ? { [itemsOf(error).field]: error.items } : {}),
    };
  }
  return {
    code: "internal_error",
    title: clean(error instanceof Error ? error.message : String(error)),
  };
}

function signInText(error: SignInError): string {
  const s = t.errors.signIn;
  if (error.retryAfterS !== null) return s.rate_limited(String(error.retryAfterS));
  if (
    error.error === "access_denied" ||
    error.error === "invalid_grant" ||
    error.error === "state_mismatch"
  ) {
    return s[error.error];
  }
  return s.other(error.error);
}

function cliText(error: CliError): string {
  const text = t.errors[error.code];
  return typeof text === "function" ? text(clean(error.detail ?? "")) : text;
}

/** Codes whose detail is already part of the text, or must not be shown (an address may hold a password). */
function showsDetail(error: CliError): boolean {
  const text = t.errors[error.code];
  return (
    typeof text !== "function" &&
    error.code !== "api_url_invalid" &&
    error.code !== "api_url_insecure"
  );
}

/** A hint is advice, or a lead-in and a command to copy (the command in the highlight role). */
type Hint = string | { readonly text: string; readonly command: string };

const ASK_EXAMPLE: Hint = { text: t.errors.forExample, command: t.errors.askExample };

const CLI_HINTS: Partial<Record<CliError["code"], Hint>> = {
  not_signed_in: t.errors.not_signed_in_hint,
  login_needs_browser: t.errors.login_needs_browser_hint,
  login_link_reused: t.errors.login_link_reused_hint,
  env_key_invalid: t.errors.env_key_invalid_hint,
  title_missing: t.errors.title_missing_hint,
  ask_title_missing: ASK_EXAMPLE,
  ask_question_missing: ASK_EXAMPLE,
  ask_already_answered: t.errors.ask_already_answered_hint,
  ask_text_with_runs: t.errors.ask_text_with_runs_hint,
  secret_not_plain: t.errors.secret_not_plain_hint,
  secret_may_run: t.errors.secret_may_run_hint,
  password_takes_no_value: t.errors.password_takes_no_value_hint,
  command_outlives_wait: t.errors.command_outlives_wait_hint,
  command_not_found: t.errors.command_not_found_hint,
  command_secret_not_plain: t.errors.command_secret_not_plain_hint,
  channel_needs_id: t.errors.channel_needs_id_hint,
  key_has_no_channels: t.errors.key_has_no_channels_hint,
  channel_default_gone: t.errors.channel_default_gone_hint,
  channel_default_needs_profile: t.errors.channel_default_needs_profile_hint,
  wait_invalid: t.errors.wait_invalid_hint,
  text_too_long: t.errors.text_too_long_hint,
};

/** Advice for API problems any command can meet. */
const API_HINTS: Readonly<Record<string, string>> = {
  key_has_no_channels: t.errors.key_has_no_channels_hint,
};

/** What the names under an error are: the channels a key reaches, or the option keys of an ask. */
function itemsOf(error: CliError): { readonly field: string; readonly label: string } {
  if (error.code === "test_answer_invalid") return { field: "options", label: t.errors.options };
  if (error.code === "profile_not_found" || error.code === "profile_not_chosen")
    return { field: "profiles", label: t.errors.profiles };
  return { field: "channels", label: t.errors.channels };
}

/** The exit code of an error: 75 for a pause, 64 for a wrong use of the command, else 1. */
function exitFor(error: unknown): ExitCode {
  if (error instanceof ApiError && error.problem?.code === "feature_paused") return ExitCode.Paused;
  if (error instanceof CliError && error.isUsage) return ExitCode.Usage;
  return ExitCode.Failure;
}

/** What an error leaves behind, such as an ask that is still open: its lines, and fields for `--json`. */
export interface ErrorAfter {
  readonly lines: readonly string[];
  readonly json?: Readonly<Record<string, unknown>>;
}

/**
 * The error screen: what happened → which key → what to do → Request ID. `hints` adds a command's own advice by problem
 * code (`not_found` means something else for send and for resolve). Returns the exit code.
 */
export function renderError(
  out: Output,
  error: unknown,
  key: KeyInUse | null,
  hints: Readonly<Record<string, string>> = {},
  after: ErrorAfter | null = null,
): ExitCode {
  const exit = renderProblem(out, error, key, hints, after?.json);
  if (!out.json)
    for (const line of after?.lines ?? []) out.hint(`  ${out.err.paint("muted", line)}`);
  return exit;
}

function renderProblem(
  out: Output,
  error: unknown,
  key: KeyInUse | null,
  hints: Readonly<Record<string, string>>,
  fields: Readonly<Record<string, unknown>> | undefined,
): ExitCode {
  const paused = error instanceof ApiError && error.problem?.code === "feature_paused";
  const exit = exitFor(error);
  if (out.json) {
    out.data({ ...problemJson(error), ...fields });
    return exit;
  }
  const s = out.err;
  const lead = (text: string, after = "", symbol: string = s.paint("error", s.sym("err"))) => {
    out.hint(`${symbol} ${s.bold(text)}${after === "" ? "" : ` ${after}`}`);
  };
  const more = (text: string) => {
    out.hint(`  ${text}`);
  };
  if (error instanceof ApiError) {
    const p: Problem | null = error.problem;
    const code = s.paint("subtle", `(${String(error.status)} ${clean(p?.code ?? error.message)})`);
    if (paused) {
      lead(
        clean(p?.detail ?? p?.title ?? t.errors.apiFailed),
        "",
        s.paint("accent", s.sym("pause")),
      );
    } else if (isKeyGone(error) && key !== null && key.profile !== null) {
      lead(t.errors.invalidProfileKey(key.profile), code);
      more(s.paint("muted", t.errors.invalidProfileWhy));
      more(s.paint("muted", t.errors.keyLine(maskedKey(s, key), key.from)));
      for (const line of t.errors.profileAdvice(key.profile)) more(s.paint("muted", line));
    } else if (error.status === 401) {
      lead(clean(p?.title ?? t.errors.invalidKeyTitle), code);
      if (key !== null) {
        more(s.paint("muted", t.errors.keyLine(maskedKey(s, key), key.from)));
        const advice =
          key.source === "env" ? t.errors.invalidKeyFromEnv : t.errors.invalidKeyStored;
        more(`${s.paint("muted", advice)} ${s.paint("highlight", t.errors.loginCommand)}`);
      }
    } else {
      lead(clean(p?.title ?? t.errors.apiFailed), code);
      if (p?.detail !== undefined) more(s.paint("muted", clean(p.detail)));
      for (const field of (p?.errors ?? []).slice(0, 5)) {
        more(s.paint("muted", t.errors.fieldError(clean(field.field), clean(field.message))));
      }
      const hint = hints[p?.code ?? ""] ?? API_HINTS[p?.code ?? ""];
      if (hint !== undefined) more(s.paint("muted", hint));
    }
    if (error.requestId !== null)
      more(s.paint("subtle", t.errors.requestId(clean(error.requestId))));
    return exit;
  }
  if (error instanceof NetworkError) {
    lead(t.errors.unreachable(apiHost(error.url)));
    more(s.paint("subtle", `(${t.errors.network(clean(error.reason))})`));
    more(
      `${s.paint("muted", t.errors.unreachableHint)} ${s.paint("highlight", t.errors.statusCommand)}`,
    );
    if (proxyIgnored()) more(s.paint("muted", t.errors.proxyIgnored));
    return exit;
  }
  if (error instanceof SignInError) {
    lead(signInText(error));
    if (error.description !== null && error.description !== "") {
      more(s.paint("muted", clean(error.description)));
    }
    return exit;
  }
  if (error instanceof CliError) {
    lead(cliText(error));
    const hint = CLI_HINTS[error.code];
    if (typeof hint === "string") more(s.paint("muted", hint));
    else if (hint !== undefined) {
      more(`${s.paint("muted", hint.text)} ${s.paint("highlight", hint.command)}`);
    }
    if (error.items.length > 0) {
      const { label } = itemsOf(error);
      const items = error.items.map(clean);
      const [first = "", ...rest] = wrapItems(items, out.width - 2 - label.length - 1);
      more(`${s.paint("muted", label)} ${first}`);
      for (const line of rest) more(`${" ".repeat(label.length + 1)}${line}`);
    }
    if (error.detail !== undefined && showsDetail(error))
      more(s.paint("subtle", clean(error.detail)));
    return exit;
  }
  lead(clean(error instanceof Error ? error.message : String(error)));
  return exit;
}
