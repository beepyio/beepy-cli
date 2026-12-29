// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import { createHook } from "node:async_hooks";
import { ExitCode } from "./exit-codes.js";

/*
 * Listening for signals, and stopping it without losing one. Node takes a signal from the system at once, but hands it
 * over only with the next turn of its event loop. One that comes in between finds no listener when the program stops
 * listening in the same turn, and does not end the program either: it is gone. From the outside nothing tells, but for
 * one thing: Node keeps the handle of such a signal for a turn longer. So a second handle, of a signal that nobody
 * sends, is closed with it: when that one is gone and the first is not, a signal was on its way.
 */

/** By default this signal does nothing, so listening for it for a moment changes nothing. */
const NEVER_SENT = "SIGURG";
/** Windows has no such signal. */
const canCompare = process.platform !== "win32";

const nothing = (): void => undefined;
const nextTurn = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/** Starts to listen, and tells the id of the handle that Node makes for it; null when it makes none, as Bun does. */
function listen(signal: NodeJS.Signals, handler: (signal: NodeJS.Signals) => void): number | null {
  const ids: number[] = [];
  const hook = createHook({
    init: (id, type) => {
      if (type === "SIGNALWRAP") ids.push(id);
    },
  }).enable();
  process.on(signal, handler);
  hook.disable();
  return ids[0] ?? null;
}

/**
 * Stops listening, and then calls `handler` for each signal that was on its way. From here on a signal ends the program,
 * as it does by default.
 */
async function stop(
  handles: ReadonlyMap<NodeJS.Signals, number | null>,
  handler: (signal: NodeJS.Signals) => void,
): Promise<void> {
  // What has come so far is handed over in the usual way. Where nothing can be compared, this is all there is.
  await nextTurn();
  await nextTurn();
  const gone = new Set<number>();
  const hook = createHook({
    destroy: (id) => {
      gone.add(id);
    },
  }).enable();
  const other = canCompare ? listen(NEVER_SENT, nothing) : null;
  if (canCompare) process.off(NEVER_SENT, nothing);
  for (const signal of handles.keys()) process.off(signal, handler);
  await nextTurn();
  hook.disable();
  if (other === null || !gone.has(other)) return;
  for (const [signal, id] of handles)
    // With another listener the handle stays, and that one gets the signal.
    if (id !== null && !gone.has(id) && process.listenerCount(signal) === 0) handler(signal);
}

/** Runs `handler` on every one of these signals until the returned function has stopped it. */
export function onSignals(
  signals: readonly NodeJS.Signals[],
  handler: (signal: NodeJS.Signals) => void,
): () => Promise<void> {
  const handles = new Map(signals.map((signal) => [signal, listen(signal, handler)]));
  let stopped: Promise<void> | null = null;
  return () => (stopped ??= stop(handles, handler));
}

/**
 * `npm run` and `npx` pass on the Ctrl-C that the terminal has already sent to every program in the foreground, so one
 * press comes twice, milliseconds apart. A SIGINT this soon after the first is that copy, not a second press.
 */
const SAME_PRESS_MS = 300;

/** After Ctrl-C, how long an open connection or a name lookup may still hold the process. */
const INTERRUPT_END_MS = 4_000;

/** Runs `handler` on the first Ctrl-C, until the returned function has stopped it. */
export function onInterrupt(handler: () => void): () => Promise<void> {
  let isPressed = false;
  const pressed = () => {
    if (isPressed) return;
    isPressed = true;
    process.on("SIGINT", nothing);
    setTimeout(() => process.off("SIGINT", nothing), SAME_PRESS_MS).unref();
    process.off("SIGINT", pressed);
    setTimeout(() => process.exit(ExitCode.Interrupted), INTERRUPT_END_MS).unref();
    handler();
  };
  return onSignals(["SIGINT"], pressed);
}
