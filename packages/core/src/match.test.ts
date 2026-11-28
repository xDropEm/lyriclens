import { describe, expect, it } from "vitest";
import {
  durationScore,
  normalizeForMatch,
  pickBest,
  pickBestScored,
  ratio,
  scoreCandidate,
  tokenSetRatio,
  contextOverlap,
  titleSimilarity,
  type LrclibTrack,
} from "./match.js";

function track(overrides: Partial<LrclibTrack> = {}): LrclibTrack {
  return {
    id: 1,
    trackName: "Kesariya",
    artistName: "Arijit Singh",
    albumName: "Brahmastra",
    duration: 268,
    instrumental: false,
    plainLyrics: "plain",
    syncedLyrics: "[00:01.00]synced",
    ...overrides,
  };
}

describe("normalizeForMatch", () => {
  it("lower-cases, strips accents and punctuation", () => {
    expect(normalizeForMatch("Beyoncé — Halo!!")).toBe("beyonce halo");
    expect(normalizeForMatch("  MØ & Major-Lazer ")).toBe("mø major lazer");
  });

  it("keeps Devanagari letters and vowel signs", () => {
    expect(normalizeForMatch("केसरिया!")).toBe("केसरिया");
  });
});

describe("ratio / tokenSetRatio", () => {
  it("ratio is 1 for equal and 0 for completely different strings", () => {
    expect(ratio("abc", "abc")).toBe(1);
    expect(ratio("abc", "xyz")).toBe(0);
    expect(ratio("", "")).toBe(1);
  });

  it("ignores word order", () => {
    expect(tokenSetRatio("Singh Arijit", "Arijit Singh")).toBe(1);
  });

  it("scores a subset as a full match", () => {
    expect(tokenSetRatio("Kesariya", 'Kesariya (From "Brahmastra")')).toBe(1);
    expect(tokenSetRatio("Arijit Singh", "Pritam, Arijit Singh")).toBe(1);
  });

  it("ignores case, accents and punctuation", () => {
    expect(tokenSetRatio("beyonce", "Beyoncé")).toBe(1);
    expect(tokenSetRatio("Don't Stop Me Now", "dont stop me now")).toBeGreaterThan(0.9);
  });

  it("is high for small typos and low for unrelated titles", () => {
    expect(tokenSetRatio("Raataan Lambiyan", "Raatan Lambiyan")).toBeGreaterThan(0.85);
    expect(tokenSetRatio("Kesariya", "Tum Hi Ho")).toBeLessThan(0.3);
  });

  it("handles empty inputs", () => {
    expect(tokenSetRatio("", "")).toBe(1);
    expect(tokenSetRatio("abc", "")).toBe(0);
  });
});

describe("durationScore", () => {
  it.each([
    [200, 200, 1],
    [200, 202, 1],
    [200, 198, 1],
    [200, 208.5, 0.5],
    [200, 215, 0],
    [200, 300, 0],
  ])("%d vs %d -> %d", (q, c, expected) => {
    expect(durationScore(q, c)).toBeCloseTo(expected, 5);
  });

  it("decreases monotonically between 2s and 15s", () => {
    let last = 1;
    for (let d = 2; d <= 15; d += 0.5) {
      const s = durationScore(100, 100 + d);
      expect(s).toBeLessThanOrEqual(last);
      last = s;
    }
  });
});

describe("scoreCandidate", () => {
  it("is 1 for a perfect synced match", () => {
    expect(
      scoreCandidate({ title: "Kesariya", artist: "Arijit Singh", durationSec: 268 }, track()),
    ).toBe(1);
  });

  it("is within 0..1", () => {
    const s = scoreCandidate({ title: "x", artist: "y", durationSec: 1 }, track());
    expect(s).toBeGreaterThanOrEqual(0);
    expect(s).toBeLessThanOrEqual(1);
  });

  it("prefers synced over plain-only for the same match", () => {
    const q = { title: "Kesariya", artist: "Arijit Singh", durationSec: 268 };
    const synced = scoreCandidate(q, track());
    const plain = scoreCandidate(q, track({ syncedLyrics: null }));
    expect(synced).toBeGreaterThan(plain);
    expect(plain).toBeCloseTo(0.9, 5);
  });

  it("scores 0 when the candidate has no lyrics at all", () => {
    expect(
      scoreCandidate({ title: "Kesariya" }, track({ syncedLyrics: null, plainLyrics: null })),
    ).toBe(0);
  });

  it("treats whitespace-only lyrics as missing", () => {
    expect(
      scoreCandidate({ title: "Kesariya" }, track({ syncedLyrics: "  ", plainLyrics: "" })),
    ).toBe(0);
  });

  it("keeps instrumental tracks scorable", () => {
    const s = scoreCandidate(
      { title: "Kesariya" },
      track({ instrumental: true, syncedLyrics: null, plainLyrics: null }),
    );
    expect(s).toBeCloseTo(0.85, 5);
  });

  it("penalises duration mismatch", () => {
    const q = { title: "Kesariya", artist: "Arijit Singh", durationSec: 268 };
    expect(scoreCandidate(q, track({ duration: 300 }))).toBeCloseTo(0.8, 5);
  });

  it("penalises wrong artist", () => {
    const q = { title: "Kesariya", artist: "Arijit Singh", durationSec: 268 };
    expect(scoreCandidate(q, track({ artistName: "Lofi Cover Band" }))).toBeLessThan(0.8);
  });

  it("weights title and duration more when the artist is unknown", () => {
    const candidate = track({ duration: 300 });
    // Without artist, duration has 0.35 weight; with artist it has 0.2.
    expect(scoreCandidate({ title: "Kesariya", durationSec: 268 }, candidate)).toBeCloseTo(0.65, 5);
    expect(
      scoreCandidate({ title: "Kesariya", artist: "Arijit Singh", durationSec: 268 }, candidate),
    ).toBeCloseTo(0.8, 5);
  });

  it("renormalises when no duration is known", () => {
    expect(scoreCandidate({ title: "Kesariya", artist: "Arijit Singh" }, track())).toBe(1);
    expect(scoreCandidate({ title: "Kesariya" }, track())).toBe(1);
  });

  it("ignores a zero candidate duration", () => {
    expect(scoreCandidate({ title: "Kesariya", durationSec: 268 }, track({ duration: 0 }))).toBe(1);
  });
});

describe("pickBest", () => {
  const query = { title: "Kesariya", artist: "Arijit Singh", durationSec: 268 };

  it("returns null for no candidates", () => {
    expect(pickBest(query, [])).toBeNull();
  });

  it("returns null when nothing reaches minScore", () => {
    expect(
      pickBest(query, [track({ trackName: "Tum Hi Ho", artistName: "Someone", duration: 100 })]),
    ).toBeNull();
  });

  it("picks the closest duration among equal titles", () => {
    const a = track({ id: 1, duration: 290 });
    const b = track({ id: 2, duration: 269 });
    expect(pickBest(query, [a, b])?.id).toBe(2);
  });

  it("prefers a synced candidate over a plain one with the same metadata", () => {
    const plain = track({ id: 1, syncedLyrics: null });
    const synced = track({ id: 2 });
    expect(pickBest(query, [plain, synced])?.id).toBe(2);
  });

  it("keeps the first of equally scored candidates", () => {
    expect(pickBest(query, [track({ id: 1 }), track({ id: 2 })])?.id).toBe(1);
  });

  it("respects a custom minScore", () => {
    const meh = track({ duration: 300 });
    expect(pickBest(query, [meh], 0.9)).toBeNull();
    expect(pickBest(query, [meh], 0.5)?.id).toBe(1);
  });

  it("returns the score with pickBestScored", () => {
    expect(pickBestScored(query, [track()])).toEqual({ candidate: track(), score: 1 });
  });

  it("finds Bollywood tracks whose LRCLIB name includes the film", () => {
    const candidates = [
      track({ id: 10, trackName: "Kesariya (Lofi)", artistName: "Lofi Guy", duration: 180 }),
      track({
        id: 11,
        trackName: 'Kesariya (From "Brahmastra")',
        artistName: "Pritam, Arijit Singh",
        duration: 268,
      }),
    ];
    expect(pickBest({ title: "Kesariya", durationSec: 268 }, candidates)?.id).toBe(11);
  });
});

describe("contextOverlap", () => {
  const candidate = track({
    trackName: "Diwanay Dil | Coke Studio Nu.WAV · Talha Anjum · Sabaat Batin · Jokhay",
    artistName: "SHRAvity",
    albumName: "",
  });

  it("counts shared words outside the song title", () => {
    const n = contextOverlap(
      "Diwanay Dil | Coke Studio Nu.WAV | Young Stunners x Sabaat Batin x Jokhay",
      "Diwanay Dil",
      candidate,
    );
    // coke, studio, nu, wav, sabaat, batin, jokhay
    expect(n).toBe(7);
  });

  it("ignores the title's own words and common noise words", () => {
    expect(contextOverlap("Diwanay Dil (Official Video) Lyrics", "Diwanay Dil", candidate)).toBe(0);
  });

  it("is 0 for unrelated context", () => {
    expect(contextOverlap("Shabnam | Maanu", "Shabnam", candidate)).toBe(0);
  });
});

describe("titleSimilarity", () => {
  it("is 1 for decorated LRCLIB names of the same song", () => {
    expect(titleSimilarity("Kesariya", 'Kesariya (From "Brahmastra")')).toBe(1);
    expect(titleSimilarity("Tum Hi Ho", "Tum Hi Ho (Aashiqui 2)")).toBe(1);
    expect(
      titleSimilarity("Diwanay Dil", "Diwanay Dil | Coke Studio Nu.WAV · Talha Anjum · Jokhay"),
    ).toBe(1);
  });

  it("stays high for spelling variants", () => {
    expect(titleSimilarity("Raataan Lambiyan", "Raatan Lambiyan")).toBeGreaterThan(0.9);
  });

  it("is low when the candidate only contains the title word", () => {
    expect(titleSimilarity("Qissa", "Qissa-E-Gham Mein Tera Naam")).toBeLessThan(0.75);
    expect(titleSimilarity("Sachi", "Young Sachi")).toBeLessThan(0.75);
    expect(titleSimilarity("Shabnam", "Chand Tare Phool Shabnam Tumse Acha Kaun Hai")).toBeLessThan(
      0.75,
    );
  });
});
