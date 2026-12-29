// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
export { createBeepyClient, DEFAULT_BASE_URL } from "./client.js";
export type { BeepyClient, BeepyClientOptions } from "./client.js";
export { approved, approvedFor } from "./approval.js";
export type { AboutToStart, ApprovedOptions } from "./approval.js";
export { createBeepy } from "./beepy.js";
export type {
  AskListParams,
  AskPoll,
  AsksResource,
  Beepy,
  BeepyOptions,
  CallOptions,
  ChannelListParams,
  ChannelsResource,
  KeyResource,
  PostListParams,
  PostsResource,
  RunsResource,
  WaitEnd,
  WaitForAnswerOptions,
  WaitResult,
  WriteOptions,
  Written,
} from "./beepy.js";
export {
  BeepyApiError,
  BeepyDetailsError,
  BeepyNetworkError,
  BeepyWebhookError,
  networkReason,
  toBeepyApiError,
} from "./errors.js";
export type { RawRequest, RawResponse } from "./raw-request.js";
export { defaultSleep, MAX_TRIES, retryDelayS, withRetries } from "./retry.js";
export type { OnRetry, RetryOptions, Sleep } from "./retry.js";
export { SDK_VERSION } from "./version.js";
export { Webhook } from "./webhook.js";
export type { WebhookEvent, WebhookOptions } from "./webhook.js";
/**
 * The API's schema types by name. 0.x: these names follow the API contract (`openapi/public.v1.yaml`), so a rename
 * there is a rename here. The raw `components` / `operations` maps and the parameter and header types stay internal.
 */
export type {
  AppStatus,
  Ask,
  AskAnswer,
  AskChange,
  AskCreate,
  AskDetails,
  AskDetailsInput,
  AskEscalation,
  AskOption,
  AskPage,
  AskQuestion,
  AskStatus,
  BodySummary,
  BodyType,
  Channel,
  ChannelCode,
  ChannelCreate,
  ChannelPage,
  ChannelType,
  CliTokenAnswer,
  ConnectCapability,
  ConnectConnection,
  ConnectConnectionPage,
  ConnectLink,
  ConnectLinkCreate,
  ConnectMode,
  DeliveryReport,
  DeliveryState,
  DryRun,
  ErrorCode,
  EventApp,
  EventAsk,
  EventBase,
  EventConnection,
  EventEndpointVerify,
  EventPostConfirmed,
  EventPostOnIt,
  EventPostRef,
  EventPostResolved,
  EventRunEnded,
  IgnoredTag,
  IgnoredTags,
  KeyInfo,
  KeyMode,
  OAuthError,
  paths,
  Pause,
  PersonName,
  Post,
  PostBody,
  PostCreate,
  PostPage,
  PostStatus,
  PostTags,
  PostTagsInput,
  PostWriteResult,
  Priority,
  Problem,
  Run,
  RunEnd,
  RunStart,
  RunStatus,
  RunUpdate,
  Sender,
  SenderType,
  TestOutcome,
  Timestamp,
  Tone,
  UsageLine,
  Uuid,
} from "./generated/public-v1.js";
