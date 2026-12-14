// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery LTD
import type { OAuthError, Problem } from "@beepyio/sdk";

export type CliErrorCode =
  | "not_signed_in"
  | "api_url_invalid"
  | "api_url_insecure"
  | "key_invalid_format"
  | "key_stdin_required"
  | "login_needs_browser"
  | "login_timeout"
  | "login_listener_failed"
  | "key_store_failed"
  | "title_missing"
  | "channel_required"
  | "channel_not_found"
  | "channel_ambiguous"
  | "channel_needs_id"
  | "key_has_no_channels"
  | "channel_default_gone"
  | "channel_default_needs_profile"
  | "post_id_invalid"
  | "url_invalid"
  | "expires_in_invalid"
  | "idempotency_key_invalid"
  | "input_too_large"
  | "body_file_unreadable"
  | "ask_title_missing"
  | "ask_question_missing"
  | "ask_confirm_mixed"
  | "option_invalid"
  | "option_count"
  | "option_duplicate"
  | "wait_invalid"
  | "kind_invalid"
  | "ref_invalid"
  | "test_answer_invalid"
  | "run_title_invalid"
  | "run_key_invalid"
  | "tail_invalid"
  | "title_too_long"
  | "text_too_long"
  | "tags_too_many"
  | "event_invalid"
  | "collapse_key_invalid"
  | "channel_name_invalid"
  | "config_too_new"
  | "profile_name_invalid"
  | "profile_not_found"
  | "profile_not_chosen"
  | "profile_identity_mismatch"
  | "profile_exists"
  | "unknown_command"
  | "unknown_option"
  | "command_missing"
  | "option_value_missing"
  | "option_value_invalid"
  | "option_required"
  | "argument_missing"
  | "too_many_arguments"
  | "usage_invalid"
  | "mcp_url_invalid"
  | "mcp_url_insecure"
  | "agent_not_found";

/** Codes that mean the command was used wrongly (a missing or invalid value): exit 64, not 1. */
const USAGE_CODES: ReadonlySet<CliErrorCode> = new Set<CliErrorCode>([
  "title_missing",
  "channel_required",
  "channel_not_found",
  "channel_ambiguous",
  "channel_needs_id",
  "post_id_invalid",
  "url_invalid",
  "expires_in_invalid",
  "idempotency_key_invalid",
  "input_too_large",
  "ask_title_missing",
  "ask_question_missing",
  "ask_confirm_mixed",
  "option_invalid",
  "option_count",
  "option_duplicate",
  "wait_invalid",
  "kind_invalid",
  "ref_invalid",
  "test_answer_invalid",
  "run_title_invalid",
  "run_key_invalid",
  "tail_invalid",
  "title_too_long",
  "text_too_long",
  "tags_too_many",
  "event_invalid",
  "collapse_key_invalid",
  "channel_name_invalid",
  "profile_name_invalid",
  "unknown_command",
  "unknown_option",
  "command_missing",
  "option_value_missing",
  "option_value_invalid",
  "option_required",
  "argument_missing",
  "too_many_arguments",
  "usage_invalid",
  "agent_not_found",
]);

/** A failure the CLI itself found (no API answer). `code` is a stable machine name; the text comes from i18n. */
export class CliError extends Error {
  readonly code: CliErrorCode;
  readonly detail: string | undefined;
  /** Names the person can pick from (the channels a key reaches), shown under the message. */
  readonly items: readonly string[];

  constructor(code: CliErrorCode, detail?: string, items: readonly string[] = []) {
    super(code);
    this.name = "CliError";
    this.code = code;
    this.detail = detail;
    this.items = items;
  }

  get isUsage(): boolean {
    return USAGE_CODES.has(this.code);
  }
}

/** The API answered with a problem (RFC 9457). */
export class ApiError extends Error {
  readonly status: number;
  readonly problem: Problem | null;
  readonly requestId: string | null;
  /** Seconds the API asked to wait (`Retry-After`, or `retry_after_s` in the problem); null when it did not say. */
  readonly retryAfterS: number | null;

  constructor(
    status: number,
    problem: Problem | null,
    requestId: string | null,
    retryAfterS: number | null = null,
  ) {
    super(problem?.code ?? `http_${String(status)}`);
    this.name = "ApiError";
    this.status = status;
    this.problem = problem;
    this.requestId = requestId;
    this.retryAfterS = retryAfterS;
  }
}

/** The Beepy API could not be reached (DNS, refused, TLS, timeout). */
export class NetworkError extends Error {
  readonly url: string;
  readonly reason: string;

  constructor(url: string, reason: string) {
    super(reason);
    this.name = "NetworkError";
    this.url = url;
    this.reason = reason;
  }
}

/** `/oauth/*` answered with an OAuth error, or the browser came back with one. */
export class SignInError extends Error {
  readonly error: OAuthError["error"] | "state_mismatch";
  readonly description: string | null;
  readonly retryAfterS: number | null;

  constructor(
    error: SignInError["error"],
    description: string | null,
    retryAfterS: number | null = null,
  ) {
    super(error);
    this.name = "SignInError";
    this.error = error;
    this.description = description;
    this.retryAfterS = retryAfterS;
  }
}
