import { describe, expect, it } from "vitest";
import { lineAt, parseLrc, type LrcLine } from "./lrc.js";

describe("parseLrc timestamps", () => {
  it("parses [mm:ss.xx] (centiseconds)", () => {
    expect(parseLrc("[01:02.34]Hello").lines).toEqual([{ timeMs: 62_340, text: "Hello" }]);
  });

  it("parses [mm:ss.xxx] (milliseconds)", () => {
    expect(parseLrc("[00:05.123]Hi").lines).toEqual([{ timeMs: 5_123, text: "Hi" }]);
  });

  it("parses [mm:ss] without fraction", () => {
    expect(parseLrc("[03:00]End").lines).toEqual([{ timeMs: 180_000, text: "End" }]);
  });

  it("parses single-digit fraction as tenths", () => {
    expect(parseLrc("[00:01.5]x").lines[0]?.timeMs).toBe(1_500);
  });

  it("accepts ':' as the fraction separator", () => {
    expect(parseLrc("[00:01:25]x").lines[0]?.timeMs).toBe(1_250);
  });

  it("accepts minutes above 99", () => {
    expect(parseLrc("[100:00.00]long").lines[0]?.timeMs).toBe(6_000_000);
  });

  it("expands multiple timestamps on one line", () => {
    const { lines } = parseLrc("[00:10.00][01:20.00] Chorus line");
    expect(lines).toEqual([
      { timeMs: 10_000, text: "Chorus line" },
      { timeMs: 80_000, text: "Chorus line" },
    ]);
  });

  it("allows whitespace between multiple timestamps", () => {
    const { lines } = parseLrc("[00:01.00] [00:02.00] a");
    expect(lines.map((l) => l.timeMs)).toEqual([1_000, 2_000]);
  });

  it("sorts lines by time", () => {
    const { lines } = parseLrc("[00:30.00]c\n[00:10.00]a\n[00:20.00]b");
    expect(lines.map((l) => l.text)).toEqual(["a", "b", "c"]);
  });

  it("keeps original order for identical timestamps (stable sort)", () => {
    const { lines } = parseLrc("[00:10.00]first\n[00:10.00]second");
    expect(lines.map((l) => l.text)).toEqual(["first", "second"]);
  });

  it("interleaves repeated chorus timestamps correctly", () => {
    const text = "[00:01.00]verse\n[00:02.00][00:04.00]chorus\n[00:03.00]bridge";
    expect(parseLrc(text).lines.map((l) => l.text)).toEqual([
      "verse",
      "chorus",
      "bridge",
      "chorus",
    ]);
  });
});

describe("parseLrc blank lines, endings and junk", () => {
  it("keeps timestamped empty lines as instrumental gaps", () => {
    const { lines } = parseLrc("[00:01.00]sing\n[00:05.00]\n[00:09.00]again");
    expect(lines).toEqual([
      { timeMs: 1_000, text: "sing" },
      { timeMs: 5_000, text: "" },
      { timeMs: 9_000, text: "again" },
    ]);
  });

  it("treats whitespace-only lyric text as an empty gap", () => {
    expect(parseLrc("[00:05.00]    ").lines).toEqual([{ timeMs: 5_000, text: "" }]);
  });

  it("skips completely blank untimed lines", () => {
    expect(parseLrc("\n\n[00:01.00]a\n\n\n[00:02.00]b\n").lines).toHaveLength(2);
  });

  it("handles CRLF line endings", () => {
    const { lines, meta } = parseLrc("[ti:Song]\r\n[00:01.00]one\r\n[00:02.00]two\r\n");
    expect(meta["ti"]).toBe("Song");
    expect(lines).toEqual([
      { timeMs: 1_000, text: "one" },
      { timeMs: 2_000, text: "two" },
    ]);
  });

  it("handles old Mac CR line endings", () => {
    expect(parseLrc("[00:01.00]one\r[00:02.00]two").lines).toHaveLength(2);
  });

  it("ignores junk lines", () => {
    const text = [
      "random header text",
      "[not a tag",
      "[00:xx.00]broken",
      "[00:75.00]seconds out of range",
      "<html>",
      "[00:01.00]real",
    ].join("\n");
    expect(parseLrc(text).lines).toEqual([{ timeMs: 1_000, text: "real" }]);
  });

  it("returns empty result for empty input", () => {
    expect(parseLrc("")).toEqual({ lines: [], meta: {} });
  });

  it("strips enhanced-LRC word timestamps", () => {
    const { lines } = parseLrc("[00:01.00]<00:01.00>Hello <00:01.50>world");
    expect(lines[0]?.text).toBe("Hello world");
  });

  it("preserves brackets inside lyric text", () => {
    expect(parseLrc("[00:01.00]Oh [yeah] (oh)").lines[0]?.text).toBe("Oh [yeah] (oh)");
  });

  it("keeps non-latin text", () => {
    expect(parseLrc("[00:01.00]केसरिया तेरा इश्क़ है पिया").lines[0]?.text).toBe(
      "केसरिया तेरा इश्क़ है पिया",
    );
  });
});

describe("parseLrc metadata and offset", () => {
  it("collects ar, ti, al, length metadata", () => {
    const text = "[ar: Arijit Singh]\n[ti:Kesariya]\n[al:Brahmastra]\n[length: 04:28]\n[00:01.00]x";
    expect(parseLrc(text).meta).toEqual({
      ar: "Arijit Singh",
      ti: "Kesariya",
      al: "Brahmastra",
      length: "04:28",
    });
  });

  it("lower-cases metadata keys and keeps unknown tags", () => {
    expect(parseLrc("[AR:Someone]\n[by:lrc maker]").meta).toEqual({
      ar: "Someone",
      by: "lrc maker",
    });
  });

  it("applies a positive offset (lyrics earlier)", () => {
    const { lines, meta } = parseLrc("[offset:+500]\n[00:02.00]a");
    expect(meta["offset"]).toBe("+500");
    expect(lines[0]?.timeMs).toBe(1_500);
  });

  it("applies a negative offset (lyrics later)", () => {
    expect(parseLrc("[offset:-250]\n[00:02.00]a").lines[0]?.timeMs).toBe(2_250);
  });

  it("applies offset even when the tag comes after the lines", () => {
    expect(parseLrc("[00:02.00]a\n[offset:1000]").lines[0]?.timeMs).toBe(1_000);
  });

  it("clamps offset results at zero", () => {
    expect(parseLrc("[offset:5000]\n[00:01.00]a").lines[0]?.timeMs).toBe(0);
  });

  it("ignores a non-numeric offset", () => {
    expect(parseLrc("[offset:abc]\n[00:01.00]a").lines[0]?.timeMs).toBe(1_000);
  });
});

describe("lineAt", () => {
  const lines: LrcLine[] = [
    { timeMs: 1_000, text: "a" },
    { timeMs: 2_000, text: "b" },
    { timeMs: 3_000, text: "" },
    { timeMs: 4_000, text: "d" },
  ];

  it("returns -1 before the first line", () => {
    expect(lineAt(lines, 0)).toBe(-1);
    expect(lineAt(lines, 999)).toBe(-1);
  });

  it("returns the line exactly at its start time", () => {
    expect(lineAt(lines, 1_000)).toBe(0);
    expect(lineAt(lines, 3_000)).toBe(2);
  });

  it("returns the current line between timestamps", () => {
    expect(lineAt(lines, 1_500)).toBe(0);
    expect(lineAt(lines, 2_999)).toBe(1);
  });

  it("returns the last line after the end", () => {
    expect(lineAt(lines, 999_999)).toBe(3);
  });

  it("returns -1 for an empty list", () => {
    expect(lineAt([], 5_000)).toBe(-1);
  });

  it("returns the last of several lines sharing a timestamp", () => {
    const dup: LrcLine[] = [
      { timeMs: 1_000, text: "x" },
      { timeMs: 1_000, text: "y" },
      { timeMs: 2_000, text: "z" },
    ];
    expect(lineAt(dup, 1_000)).toBe(1);
  });

  it("agrees with a linear scan on a large list", () => {
    const many: LrcLine[] = Array.from({ length: 500 }, (_, i) => ({ timeMs: i * 37, text: "" }));
    for (const pos of [-5, 0, 36, 37, 1_000, 9_999, 18_463, 20_000]) {
      let expected = -1;
      many.forEach((l, i) => {
        if (l.timeMs <= pos) expected = i;
      });
      expect(lineAt(many, pos)).toBe(expected);
    }
  });
});
