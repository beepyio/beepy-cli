// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createBeepy, type BeepyOptions } from "../src/index.js";

export const API_KEY = "bpy_test_example";
export const ASK_ID = "0193f0a9-1111-7aaa-8bbb-00000000000a";

export type Answer = readonly [status: number, body: unknown, headers?: Record<string, string>];

/** A client whose tries are answered one after the other (the last answer repeats), on a clock that only sleeps move. */
export function scripted(answers: readonly (Answer | Error)[], over: Partial<BeepyOptions> = {}) {
  const requests: Request[] = [];
  const slept: number[] = [];
  const clock = { now: 0 };
  const beepy = createBeepy({
    apiKey: API_KEY,
    fetch: (request) => {
      requests.push(request);
      const answer = answers[Math.min(requests.length, answers.length) - 1];
      if (answer === undefined || answer instanceof Error)
        return Promise.reject(answer ?? new TypeError("fetch failed"));
      const [status, body, headers] = answer;
      const text = body === null ? null : typeof body === "string" ? body : JSON.stringify(body);
      return Promise.resolve(new Response(text, { status, ...(headers ? { headers } : {}) }));
    },
    sleep: (ms) => {
      slept.push(ms);
      clock.now += ms;
      return Promise.resolve();
    },
    now: () => clock.now,
    ...over,
  });
  return { beepy, requests, slept, clock };
}

/** What a call ended with: its error, or the text "no error". */
export const caught = (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => "no error",
    (error: unknown) => error,
  );

/** Runs `body` against a real server on this computer; returns how many requests reached it. */
export async function withServer(
  handler: http.RequestListener,
  body: (baseUrl: string) => Promise<void>,
): Promise<number> {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    handler(req, res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    await body(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  return hits;
}
