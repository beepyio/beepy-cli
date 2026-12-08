import type { KeyInfo, Problem } from "@beepyio/sdk";
import { ExitCode } from "../core/exit-codes.js";
import { ApiError, CliError, NetworkError, SignInError } from "../core/errors.js";
import { apiHost } from "../core/api-url.js";
import { keyHint } from "../core/key-mask.js";
import { configDir, type KeySource } from "../core/key-store.js";
import type { Runtime } from "../core/runtime.js";
import { messages as t } from "../i18n/index.js";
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
}

export function keyInUse(rt: Runtime, key: string, source: ShownSource): KeyInUse {
  return { ...keyHint(key), source, from: storageText(rt, source, "name") };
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
  const names = (channels ?? []).map((c) => c.name);
  if (names.length === 0) return t.whoami.none;
  return names.length <= 3 ? names.join(", ") : t.reach.many(String(names.length));
}

function problemJson(error: unknown): Record<string, unknown> {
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
  if (error instanceof CliError) return { code: error.code, title: cliText(error) };
  return { code: "internal_error", title: error instanceof Error ? error.message : String(error) };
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
  return t.errors[error.code];
}

const CLI_HINTS: Partial<Record<CliError["code"], string>> = {
  not_signed_in: t.errors.not_signed_in_hint,
  login_needs_browser: t.errors.login_needs_browser_hint,
};

/** The error screen: what happened → which key → what to do → Request ID. Returns the exit code. */
export function renderError(out: Output, error: unknown, key: KeyInUse | null): ExitCode {
  const paused = error instanceof ApiError && error.problem?.code === "feature_paused";
  const exit = paused ? ExitCode.Paused : ExitCode.Failure;
  if (out.json) {
    out.data(problemJson(error));
    return exit;
  }
  const s = out.err;
  const lead = (text: string, symbol: string = s.paint("error", s.sym("err"))) => {
    out.hint(`${symbol} ${text}`);
  };
  const more = (text: string) => {
    out.hint(`  ${text}`);
  };
  if (error instanceof ApiError) {
    const p: Problem | null = error.problem;
    const code = s.paint("muted", `(${String(error.status)} ${p?.code ?? error.message})`);
    if (paused) {
      lead(p?.detail ?? p?.title ?? t.errors.apiFailed, s.paint("accent", s.sym("pause")));
    } else if (error.status === 401) {
      lead(`${p?.title ?? t.errors.invalidKeyTitle} ${code}`);
      if (key !== null) {
        more(t.errors.keyLine(maskedKey(s, key), key.from));
        const advice =
          key.source === "env" ? t.errors.invalidKeyFromEnv : t.errors.invalidKeyStored;
        more(`${advice} ${s.paint("accent", t.errors.loginCommand)}.`);
      }
    } else {
      lead(`${p?.title ?? t.errors.apiFailed} ${code}`);
      if (p?.detail !== undefined) more(p.detail);
    }
    if (error.requestId !== null) more(s.paint("muted", t.errors.requestId(error.requestId)));
    return exit;
  }
  if (error instanceof NetworkError) {
    lead(`${t.errors.unreachable(apiHost(error.url))} ${s.paint("muted", `(${error.reason})`)}`);
    return exit;
  }
  if (error instanceof SignInError) {
    lead(signInText(error));
    if (error.description !== null && error.description !== "") more(error.description);
    return exit;
  }
  if (error instanceof CliError) {
    lead(cliText(error));
    const hint = CLI_HINTS[error.code];
    if (hint !== undefined) more(hint);
    if (
      error.detail !== undefined &&
      error.code !== "api_url_invalid" &&
      error.code !== "api_url_insecure"
    ) {
      more(s.paint("muted", error.detail));
    }
    return exit;
  }
  lead(error instanceof Error ? error.message : String(error));
  return exit;
}
