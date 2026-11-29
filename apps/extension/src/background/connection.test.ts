import { describe, expect, it } from "vitest";
import {
  backoffDelay,
  onDesktopMessage,
  portOrder,
  shouldReconnect,
  type Snapshot,
} from "./connection";

const base: Snapshot = { state: "connecting", port: 48765, error: null };

describe("backoffDelay", () => {
  it("goes 1 s, 2 s, 5 s, then stays at 10 s", () => {
    expect([0, 1, 2, 3, 4, 50].map(backoffDelay)).toEqual([
      1_000, 2_000, 5_000, 10_000, 10_000, 10_000,
    ]);
    expect(backoffDelay(-3)).toBe(1_000);
  });
});

describe("portOrder", () => {
  it("tries the documented range in order", () => {
    expect(portOrder(null)).toEqual([48765, 48766, 48767, 48768, 48769, 48770]);
  });

  it("tries the last good port first", () => {
    expect(portOrder(48767)).toEqual([48767, 48765, 48766, 48768, 48769, 48770]);
  });

  it("ignores a remembered port outside the range", () => {
    expect(portOrder(1234)[0]).toBe(48765);
  });
});

describe("onDesktopMessage", () => {
  it("welcome paired → paired + flush", () => {
    expect(
      onDesktopMessage(base, { type: "welcome", protocolVersion: 1, status: "paired" }),
    ).toEqual({
      next: { ...base, state: "paired" },
      effect: "flush",
    });
  });

  it("welcome pending → pending, then paired → paired + flush", () => {
    const pending = onDesktopMessage(base, {
      type: "welcome",
      protocolVersion: 1,
      status: "pending",
    });
    expect(pending).toEqual({ next: { ...base, state: "pending" }, effect: "none" });
    expect(onDesktopMessage(pending.next, { type: "paired", protocolVersion: 1 })).toEqual({
      next: { ...base, state: "paired" },
      effect: "flush",
    });
  });

  it("rejected → stop with a helpful message and no automatic reconnect", () => {
    const r = onDesktopMessage(base, { type: "rejected", protocolVersion: 1, reason: "bad-token" });
    expect(r.effect).toBe("stop");
    expect(r.next.state).toBe("rejected");
    expect(r.next.error).toMatch(/Reconnect/);
    expect(shouldReconnect(r.next)).toBe(false);
    expect(shouldReconnect(base)).toBe(true);
  });

  it("errors are recorded but keep the state; pong changes nothing", () => {
    const paired: Snapshot = { ...base, state: "paired" };
    const e = onDesktopMessage(paired, {
      type: "error",
      protocolVersion: 1,
      code: "too-large",
      message: "big",
    });
    expect(e).toEqual({ next: { ...paired, error: "too-large: big" }, effect: "none" });
    expect(onDesktopMessage(paired, { type: "pong", protocolVersion: 1 })).toEqual({
      next: paired,
      effect: "none",
    });
  });
});
