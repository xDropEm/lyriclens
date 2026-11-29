/** Pure connection logic for the service worker (tested without Chrome). */
import { EXTENSION_PORTS, type DesktopMessage } from "@lyriclens/core";
import type { ConnectionState } from "../shared/messages";

/** Reconnect delays: 1 s, 2 s, 5 s, then 10 s. */
export const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000] as const;

export function backoffDelay(attempt: number): number {
  const i = Math.min(Math.max(0, Math.floor(attempt)), BACKOFF_MS.length - 1);
  return BACKOFF_MS[i] ?? 10_000;
}

/** Ports to try: the last one that worked first, then the documented range in order. */
export function portOrder(lastGood: number | null): number[] {
  const ports: number[] = [...EXTENSION_PORTS];
  if (lastGood === null || !ports.includes(lastGood)) return ports;
  return [lastGood, ...ports.filter((p) => p !== lastGood)];
}

export interface Snapshot {
  state: ConnectionState;
  port: number | null;
  error: string | null;
}

export type Effect =
  | "none"
  /** Paired: send the latest update of every tab. */
  | "flush"
  /** Rejected: close and do not reconnect automatically. */
  | "stop";

const REJECT_TEXT: Record<string, string> = {
  "bad-token": "This extension was removed in the LyricLens app. Click Reconnect to pair again.",
  denied: "Pairing was denied in the LyricLens app. Click Reconnect to ask again.",
  timeout:
    "Nobody approved the pairing in time. Click Reconnect and approve it in the LyricLens app.",
  "hello-required": "The desktop app did not receive our hello in time. Click Reconnect.",
};

/** Applies a message from the desktop to the connection state. */
export function onDesktopMessage(
  s: Snapshot,
  msg: DesktopMessage,
): { next: Snapshot; effect: Effect } {
  switch (msg.type) {
    case "welcome":
      return msg.status === "paired"
        ? { next: { ...s, state: "paired", error: null }, effect: "flush" }
        : { next: { ...s, state: "pending", error: null }, effect: "none" };
    case "paired":
      return { next: { ...s, state: "paired", error: null }, effect: "flush" };
    case "rejected":
      return {
        next: {
          ...s,
          state: "rejected",
          error: REJECT_TEXT[msg.reason] ?? `Rejected: ${msg.reason}`,
        },
        effect: "stop",
      };
    case "error":
      return { next: { ...s, error: `${msg.code}: ${msg.message}` }, effect: "none" };
    case "pong":
      return { next: s, effect: "none" };
  }
}

/** Whether to reconnect automatically after the socket closed. */
export function shouldReconnect(s: Snapshot): boolean {
  return s.state !== "rejected";
}
