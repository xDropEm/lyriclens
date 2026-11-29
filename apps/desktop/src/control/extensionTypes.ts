/** Payloads of the extension server's Tauri events/commands (src-tauri/src/extension_server). */
import type { PlaybackUpdate } from "@lyriclens/core";

export const ExtensionEvents = {
  playback: "extension-playback",
  status: "extension-status",
  pairingRequest: "extension-pairing-request",
  pairingResolved: "extension-pairing-resolved",
  tabGone: "extension-tab-gone",
} as const;

export const ExtensionCommands = {
  status: "get_extension_status",
  list: "list_extensions",
  pairings: "list_extension_pairings",
  respond: "respond_extension_pairing",
  forget: "forget_extension",
} as const;

export interface ExtensionStatus {
  state: "connected" | "stale" | "disconnected";
  clients: number;
  staleClients: number;
  pendingPairings: number;
  port: number | null;
}

export interface PlaybackEvent {
  clientId: number;
  origin: string;
  receivedAtMs: number;
  update: PlaybackUpdate;
}

/** A tab stopped reporting; `tabId` null = the whole client disconnected. */
export interface TabGoneEvent {
  clientId: number;
  tabId: number | null;
}

export interface PairingRequest {
  requestId: string;
  origin: string;
  extensionId: string;
  extVersion: string;
  expiresAtMs: number;
}

export interface PairingResolved {
  requestId: string;
  outcome: "approved" | "denied" | "expired";
}

export interface ExtensionSummary {
  origin: string;
  extensionId: string;
  approvedAtMs: number;
}
