import { describe, expect, it } from "vitest";
import {
  RELAY_CHANNEL,
  isPagePlayback,
  isRelayEnvelope,
  isRuntimeMessage,
  type PagePlayback,
} from "./messages";

const payload: PagePlayback = {
  type: "playback",
  protocolVersion: 1,
  source: "extension",
  videoId: "BddP6PYo2gs",
  url: "https://www.youtube.com/watch?v=BddP6PYo2gs",
  title: "Kesariya",
  channel: "Sony Music India",
  durationSec: 268,
  positionSec: 30,
  playbackRate: 1,
  paused: false,
  isAd: false,
  sentAtMs: 1,
};

describe("isPagePlayback", () => {
  it("accepts a valid payload", () => {
    expect(isPagePlayback(payload)).toBe(true);
    expect(
      isPagePlayback({ ...payload, cleanMeta: { title: "Kesariya", artist: "Arijit Singh" } }),
    ).toBe(true);
  });

  it("rejects a payload that already carries a tabId (the worker sets it)", () => {
    expect(isPagePlayback({ ...payload, tabId: 3 })).toBe(false);
  });

  it("rejects missing fields, wrong types and out-of-range values", () => {
    const missing: Record<string, unknown> = { ...payload };
    delete missing["paused"];
    expect(isPagePlayback(missing)).toBe(false);
    expect(isPagePlayback({ ...payload, positionSec: "1" })).toBe(false);
    expect(isPagePlayback({ ...payload, positionSec: -1 })).toBe(false);
    expect(isPagePlayback({ ...payload, playbackRate: 0 })).toBe(false);
    expect(isPagePlayback({ ...payload, protocolVersion: 2 })).toBe(false);
    expect(isPagePlayback({ ...payload, videoId: "" })).toBe(false);
  });

  it("rejects oversize strings", () => {
    expect(isPagePlayback({ ...payload, title: "x".repeat(513) })).toBe(false);
    expect(isPagePlayback({ ...payload, url: "x".repeat(2049) })).toBe(false);
    expect(isPagePlayback({ ...payload, cleanMeta: { title: "x".repeat(600), artist: "a" } })).toBe(
      false,
    );
  });
});

describe("isRelayEnvelope", () => {
  it("accepts our channel only", () => {
    expect(isRelayEnvelope({ channel: RELAY_CHANNEL, payload, metaSource: "page" })).toBe(true);
    expect(isRelayEnvelope({ channel: "other", payload, metaSource: "page" })).toBe(false);
    expect(isRelayEnvelope({ channel: RELAY_CHANNEL, payload, metaSource: "made-up" })).toBe(false);
    expect(
      isRelayEnvelope({
        channel: RELAY_CHANNEL,
        payload: { ...payload, isAd: "no" },
        metaSource: "page",
      }),
    ).toBe(false);
    expect(isRelayEnvelope("hello")).toBe(false);
    expect(isRelayEnvelope(null)).toBe(false);
  });
});

describe("isRuntimeMessage", () => {
  it("validates every message kind", () => {
    expect(isRuntimeMessage({ kind: "playback", payload, metaSource: "description" })).toBe(true);
    expect(isRuntimeMessage({ kind: "playback", payload: {}, metaSource: "description" })).toBe(
      false,
    );
    expect(isRuntimeMessage({ kind: "get-state" })).toBe(true);
    expect(isRuntimeMessage({ kind: "reconnect" })).toBe(true);
    expect(isRuntimeMessage({ kind: "delete-everything" })).toBe(false);
  });
});
