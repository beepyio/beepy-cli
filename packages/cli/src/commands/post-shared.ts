import { createApi, MAX_TRIES, type Api } from "../core/api.js";
import { resolveApiUrl } from "../core/api-url.js";
import { ApiError, CliError } from "../core/errors.js";
import { resolveKey } from "../core/key-store.js";
import type { Runtime } from "../core/runtime.js";
import { messages as t } from "../i18n/index.js";
import { clean } from "../ui/layout.js";
import type { Output } from "../ui/output.js";
import type { Scope } from "./context.js";
import { keyInUse } from "./render.js";

/** The API with the key in use; the scope learns the key and the command's error advice. */
export async function signedInApi(
  rt: Runtime,
  scope: Scope,
  hints: Readonly<Record<string, string>>,
): Promise<Api> {
  const apiUrl = resolveApiUrl(rt.env);
  const key = await resolveKey(rt, apiUrl);
  if (key === null) throw new CliError("not_signed_in");
  scope.key = keyInUse(rt, key.key, key.source);
  scope.hints = hints;
  return createApi(rt, apiUrl, key.key);
}

/** One warning line on stderr before each new try of a call. */
export function retryNotice(out: Output): (error: unknown, waitS: number, nextTry: number) => void {
  const s = out.err;
  return (error, waitS, nextTry) => {
    const reason =
      error instanceof ApiError
        ? t.retry.busy(clean(`${String(error.status)} ${error.problem?.code ?? error.message}`))
        : t.retry.unreachable;
    const text = t.retry.again(reason, String(waitS), String(nextTry), String(MAX_TRIES));
    out.hint(`${s.paint("warning", s.sym("warn"))} ${text}`);
  };
}
