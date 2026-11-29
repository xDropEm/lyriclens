import { describe, expect, it } from "vitest";
import {
  acceleratorFromKey,
  formatAccelerator,
  parseIgnoreList,
  type KeyLike,
} from "./appSettings.js";
import { buildCorrectionsFile, formatBytes, parseCorrectionsFile } from "./corrections.js";
import { createSourceArbiter } from "./source.js";

const key = (code: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

describe("acceleratorFromKey", () => {
  it("builds Ctrl+Alt+Shift+Super+code in a fixed order", () => {
    expect(acceleratorFromKey(key("KeyL", { ctrlKey: true, altKey: true }))).toEqual({
      kind: "ok",
      accelerator: "Ctrl+Alt+KeyL",
    });
    expect(
      acceleratorFromKey(
        key("ArrowUp", { metaKey: true, shiftKey: true, altKey: true, ctrlKey: true }),
      ),
    ).toEqual({ kind: "ok", accelerator: "Ctrl+Alt+Shift+Super+ArrowUp" });
  });

  it("waits while only modifiers are held", () => {
    expect(acceleratorFromKey(key("ControlLeft", { ctrlKey: true }))).toEqual({
      kind: "pending",
    });
    expect(acceleratorFromKey(key("AltRight", { altKey: true }))).toEqual({ kind: "pending" });
  });

  it("Escape alone cancels; Ctrl+Escape is just unsupported", () => {
    expect(acceleratorFromKey(key("Escape"))).toEqual({ kind: "cancel" });
    expect(acceleratorFromKey(key("Escape", { ctrlKey: true })).kind).toBe("invalid");
  });

  it("requires a modifier except for F-keys, and rejects Shift alone", () => {
    expect(acceleratorFromKey(key("KeyL")).kind).toBe("invalid");
    expect(acceleratorFromKey(key("F9"))).toEqual({ kind: "ok", accelerator: "F9" });
    expect(acceleratorFromKey(key("KeyL", { shiftKey: true })).kind).toBe("invalid");
    expect(acceleratorFromKey(key("F2", { shiftKey: true }))).toEqual({
      kind: "ok",
      accelerator: "Shift+F2",
    });
  });

  it("rejects keys the shortcut parser does not know", () => {
    expect(acceleratorFromKey(key("IntlRo", { ctrlKey: true })).kind).toBe("invalid");
    expect(acceleratorFromKey(key("", { ctrlKey: true })).kind).toBe("invalid");
  });
});

describe("formatAccelerator", () => {
  it("shows readable key names", () => {
    expect(formatAccelerator("Ctrl+Alt+KeyL")).toBe("Ctrl+Alt+L");
    expect(formatAccelerator("Ctrl+Alt+Shift+ArrowDown")).toBe("Ctrl+Alt+Shift+↓");
    expect(formatAccelerator("Ctrl+Alt+Digit0")).toBe("Ctrl+Alt+0");
    expect(formatAccelerator("Super+Numpad5")).toBe("Win+Num 5");
    expect(formatAccelerator("Ctrl+Slash")).toBe("Ctrl+/");
    expect(formatAccelerator("")).toBe("—");
  });
});

describe("parseIgnoreList", () => {
  it("splits lines and commas, trims and de-duplicates", () => {
    expect(parseIgnoreList(" Teams \nzoom, Zoom\n\n,Discord ")).toEqual([
      "Teams",
      "zoom",
      "Discord",
    ]);
    expect(parseIgnoreList("")).toEqual([]);
  });
});

describe("corrections file", () => {
  const data = {
    offsets: [{ key: "yt:BddP6PYo2gs", offsetMs: 12_250 }],
    manualMatches: [{ key: "spotify.exe|kesariya|arijit singh|268", lrclibId: 123 }],
    suppressed: ["yt:aaaaaaaaaaa"],
  };

  it("round-trips through JSON", () => {
    const file = buildCorrectionsFile(data, new Date("2026-11-29T10:00:00Z"));
    expect(file.exportedAt).toBe("2026-11-29T10:00:00.000Z");
    const parsed = parseCorrectionsFile(JSON.stringify(file));
    expect(parsed).toEqual({ ok: true, skipped: 0, file });
  });

  it("rejects files that are not corrections files", () => {
    expect(parseCorrectionsFile("{oops")).toMatchObject({ ok: false });
    expect(parseCorrectionsFile('{"format":"other"}')).toMatchObject({ ok: false });
    expect(parseCorrectionsFile('{"format":"lyriclens-corrections","version":9}')).toMatchObject({
      ok: false,
      error: "Unsupported file version 9.",
    });
  });

  it("skips invalid entries but keeps the valid ones", () => {
    const text = JSON.stringify({
      format: "lyriclens-corrections",
      version: 1,
      offsets: [
        { key: "a", offsetMs: 1.6 },
        { key: "", offsetMs: 1 },
        { key: "b", offsetMs: 999_999 },
        { key: "c", offsetMs: "1" },
      ],
      manualMatches: [{ key: "a", lrclibId: 5 }, { key: "b", lrclibId: -1 }, null],
      suppressed: ["x", 3, "  "],
    });
    const r = parseCorrectionsFile(text);
    expect(r).toMatchObject({
      ok: true,
      skipped: 7,
      file: {
        offsets: [{ key: "a", offsetMs: 2 }],
        manualMatches: [{ key: "a", lrclibId: 5 }],
        suppressed: ["x"],
      },
    });
  });

  it("treats missing lists as empty", () => {
    const r = parseCorrectionsFile('{"format":"lyriclens-corrections","version":1}');
    expect(r).toMatchObject({ ok: true, file: { offsets: [], manualMatches: [], suppressed: [] } });
  });
});

describe("formatBytes", () => {
  it("picks a readable unit", () => {
    expect(formatBytes(800)).toBe("800 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(5 * 1024 * 1024 + 100_000)).toBe("5.1 MB");
    expect(formatBytes(-1)).toBe("—");
  });
});

describe("arbiter clearTabs (extension source turned off)", () => {
  it("forgets every tab at once", () => {
    const a = createSourceArbiter({ debounceMs: 0 });
    a.updateTab(
      1,
      {
        type: "playback",
        protocolVersion: 1,
        source: "extension",
        tabId: 3,
        videoId: "BddP6PYo2gs",
        url: "https://www.youtube.com/watch?v=BddP6PYo2gs",
        title: "t",
        channel: "c",
        durationSec: 100,
        positionSec: 1,
        playbackRate: 1,
        paused: false,
        isAd: false,
        sentAtMs: 0,
      },
      0,
    );
    expect(a.evaluate(0).active.kind).toBe("extension");
    a.clearTabs();
    expect(a.evaluate(1).active).toEqual({ kind: "none" });
  });
});
