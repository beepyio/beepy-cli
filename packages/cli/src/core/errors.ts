// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { BeepyApiError, type OAuthError } from "@beepyio/sdk";

export type CliErrorCode =
  | "not_signed_in"
  | "api_url_invalid"
  | "api_url_insecure"
  | "key_invalid_format"
  | "env_key_invalid"
  | "key_stdin_required"
  | "login_needs_browser"
  | "login_timeout"
  | "login_listener_failed"
  | "login_link_reused"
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
  | "ask_already_answered"
  | "ask_text_with_runs"
  | "ask_stdin_twice"
  | "data_file_unreadable"
  | "runs_missing"
  | "runs_empty"
  | "runs_too_long"
  | "runs_unseen_character"
  | "detail_line_invalid"
  | "detail_line_too_long"
  | "secret_not_plain"
  | "secret_may_run"
  | "password_takes_no_value"
  | "command_empty"
  | "command_with_runs"
  | "command_no_wait"
  | "command_outlives_wait"
  | "command_own_key"
  | "command_not_found"
  | "command_line_break"
  | "command_secret_not_plain"
  | "command_file_unreadable"
  | "command_files_too_slow"
  | "command_file_gone"
  | "command_changed_again"
  | "command_no_time"
  | "command_too_late"
  | "command_not_started"
  | "details_not_supported"
  | "details_not_the_same"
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
  | "hook_input_missing"
  | "hook_request_unreadable"
  | "hook_event_unknown"
  | "hook_wait_too_short"
  | "hook_stopped"
  | "hook_folder_unclear"
  | "hook_command_too_long"
  | "agent_not_found"
  | "agent_path_linked"
  | "config_dir_unsafe"
  | "config_dir_group_writable";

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
  "ask_text_with_runs",
  "ask_stdin_twice",
  "runs_missing",
  "runs_empty",
  "runs_too_long",
  "runs_unseen_character",
  "detail_line_invalid",
  "detail_line_too_long",
  "secret_not_plain",
  "secret_may_run",
  "password_takes_no_value",
  "command_empty",
  "command_with_runs",
  "command_no_wait",
  "command_outlives_wait",
  "command_own_key",
  "command_not_found",
  "command_line_break",
  "command_secret_not_plain",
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

/** The API answered with a problem (RFC 9457), and the API could not be reached: the SDK's error classes. */
export {
  BeepyApiError as ApiError,
  BeepyDetailsError as DetailsError,
  BeepyNetworkError as NetworkError,
} from "@beepyio/sdk";

/** The API itself says that the key no longer works. A bare 401 is not that: a proxy or gateway sends those too. */
export function isKeyGone(error: unknown): boolean {
  return error instanceof BeepyApiError && error.status === 401 && error.code === "invalid_api_key";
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
