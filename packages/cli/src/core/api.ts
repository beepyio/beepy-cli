import { createBeepyClient, type KeyInfo, type Problem } from "@beepyio/sdk";
import { ApiError, NetworkError } from "./errors.js";
import type { Runtime } from "./runtime.js";
import { CLI_VERSION } from "./version.js";

/** Product token in front of the SDK's own. */
export const USER_AGENT = `beepy-cli/${CLI_VERSION}`;

const TIMEOUT_MS = 15_000;

export interface Api {
  getKey(): Promise<KeyInfo>;
  revokeKey(): Promise<void>;
}

function isProblem(body: unknown): body is Problem {
  if (typeof body !== "object" || body === null) return false;
  const p = body as Record<string, unknown>;
  return typeof p.code === "string" && typeof p.title === "string";
}

/** Turns a non-2xx answer into an {@link ApiError}; the body is the parsed JSON (or text) of the answer. */
export function toApiError(response: Response, body: unknown): ApiError {
  const problem = isProblem(body) ? body : null;
  const requestId = response.headers.get("X-Request-Id") ?? problem?.request_id ?? null;
  return new ApiError(response.status, problem, requestId);
}

/** A short reason for a failed request: the system error code (ECONNREFUSED, ENOTFOUND …) or the message. */
export function networkReason(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return "timeout";
    const cause = (error as Error & { cause?: unknown }).cause;
    if (typeof cause === "object" && cause !== null && "code" in cause) return String(cause.code);
    return error.message;
  }
  return String(error);
}

async function call<T>(
  baseUrl: string,
  request: () => Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<{ data: T | undefined; response: Response }> {
  let result: { data?: T; error?: unknown; response: Response };
  try {
    result = await request();
  } catch (error) {
    throw new NetworkError(baseUrl, networkReason(error));
  }
  if (!result.response.ok) throw toApiError(result.response, result.error);
  return { data: result.data, response: result.response };
}

/** The API calls of this CLI, signed with one key. The only place that builds the SDK client. */
export function createApi(rt: Runtime, baseUrl: string, apiKey: string): Api {
  const client = createBeepyClient({
    apiKey,
    baseUrl,
    userAgent: USER_AGENT,
    fetch: (request) => rt.fetch(request),
  });
  const signal = () => AbortSignal.timeout(TIMEOUT_MS);
  return {
    async getKey() {
      const { data, response } = await call(baseUrl, () =>
        client.GET("/v1/key", { signal: signal() }),
      );
      if (data === undefined) throw toApiError(response, null);
      return data;
    },
    async revokeKey() {
      await call(baseUrl, () => client.POST("/v1/key/revoke", { signal: signal() }));
    },
  };
}

export interface Reachability {
  readonly reachable: boolean;
  readonly status: number | null;
  readonly latencyMs: number | null;
  readonly reason: string | null;
}

/** Calls the API without a key: any HTTP answer (a 401 too) means the API is there. */
export async function probeApi(rt: Runtime, baseUrl: string): Promise<Reachability> {
  const started = rt.now();
  try {
    const response = await rt.fetch(
      new Request(`${baseUrl}/v1/key`, {
        headers: { Accept: "application/json", "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    );
    await response.body?.cancel();
    const reachable = response.status < 500;
    return {
      reachable,
      status: response.status,
      latencyMs: rt.now() - started,
      reason: reachable ? null : `HTTP ${String(response.status)}`,
    };
  } catch (error) {
    return { reachable: false, status: null, latencyMs: null, reason: networkReason(error) };
  }
}
