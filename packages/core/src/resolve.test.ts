import { describe, expect, it } from "vitest";
import type { GetParams, LrclibClient, SearchParams } from "./lrclib.js";
import { LrclibError } from "./lrclib.js";
import type { LrclibTrack } from "./match.js";
import { LookupCancelledError, findLyrics, hasLatinLyrics } from "./resolve.js";

function track(overrides: Partial<LrclibTrack>): LrclibTrack {
  return {
    id: 1,
    trackName: "Song",
    artistName: "Artist",
    albumName: "Album",
    duration: 200,
    instrumental: false,
    plainLyrics: "plain",
    syncedLyrics: "[00:01.00]synced",
    ...overrides,
  };
}

interface FakeOptions {
  get?: (p: GetParams) => LrclibTrack | null;
  search?: (p: SearchParams) => LrclibTrack[];
  fail?: boolean;
}

/** Fake client that records every call. */
function fakeClient(opts: FakeOptions) {
  const calls: string[] = [];
  const client: LrclibClient = {
    get(p) {
      calls.push(`get ${p.trackName} / ${p.artistName}${p.albumName ? ` / ${p.albumName}` : ""}`);
      if (opts.fail) return Promise.reject(new LrclibError("network", "offline"));
      return Promise.resolve(opts.get?.(p) ?? null);
    },
    search(p) {
      calls.push("q" in p ? `search q=${p.q}` : `search ${p.trackName} / ${p.artistName ?? ""}`);
      if (opts.fail) return Promise.reject(new LrclibError("network", "offline"));
      return Promise.resolve(opts.search?.(p) ?? []);
    },
    getById() {
      return Promise.resolve(null);
    },
  };
  return { client, calls };
}

const kesariya = track({
  id: 100,
  trackName: "Kesariya",
  artistName: "Arijit Singh",
  albumName: "Brahmastra",
  duration: 268,
});

describe("findLyrics", () => {
  it("(a) uses cleanMeta with /api/get first", async () => {
    const { client, calls } = fakeClient({
      get: (p) => (p.trackName === "Kesariya" && p.artistName === "Arijit Singh" ? kesariya : null),
    });
    const r = await findLyrics(
      {
        rawTitle: "whatever",
        durationSec: 268,
        cleanMeta: { title: "Kesariya", artist: "Arijit Singh", album: "Brahmastra" },
      },
      client,
    );
    expect(r).toEqual({ result: kesariya, strategyUsed: "clean-meta", score: 1 });
    expect(calls).toEqual(["get Kesariya / Arijit Singh / Brahmastra"]);
  });

  it("(b) cleans the title and uses /api/get with title + artist + duration", async () => {
    let seen: GetParams | undefined;
    const { client, calls } = fakeClient({
      get: (p) => {
        seen = p;
        return p.trackName === "Shape of You" && p.artistName === "Ed Sheeran"
          ? track({ id: 7, trackName: "Shape of You", artistName: "Ed Sheeran", duration: 234 })
          : null;
      },
    });
    const r = await findLyrics(
      {
        rawTitle: "Ed Sheeran - Shape of You (Official Music Video)",
        channel: "Ed Sheeran",
        durationSec: 234,
      },
      client,
    );
    expect(r.strategyUsed).toBe("get");
    expect(r.result?.id).toBe(7);
    expect(seen).toEqual({ trackName: "Shape of You", artistName: "Ed Sheeran", durationSec: 234 });
    expect(calls).toHaveLength(1);
  });

  it("prefers an explicit input.artist over the guessed one", async () => {
    const { client, calls } = fakeClient({});
    await findLyrics(
      { rawTitle: "Tum Hi Ho", channel: "T-Series", artist: "Arijit Singh" },
      client,
    );
    expect(calls[0]).toBe("get Tum Hi Ho / Arijit Singh");
  });

  it("(c) falls back to search by track + artist when /api/get misses", async () => {
    const { client, calls } = fakeClient({
      search: (p) =>
        "trackName" in p
          ? [track({ id: 2, trackName: "Yellow", artistName: "Coldplay", duration: 269 })]
          : [],
    });
    const r = await findLyrics(
      { rawTitle: "Coldplay - Yellow (Official Video)", durationSec: 270 },
      client,
    );
    expect(r.strategyUsed).toBe("search");
    expect(r.result?.id).toBe(2);
    expect(r.score).toBeGreaterThan(0.9);
    expect(calls).toEqual(["get Yellow / Coldplay", "search Yellow / Coldplay"]);
  });

  it("(d) searches by cleaned title only, scoring on duration, when the artist is unknown", async () => {
    const { client, calls } = fakeClient({
      search: () => [
        track({ id: 10, trackName: "Kesariya (Lofi)", artistName: "Someone", duration: 180 }),
        track({
          id: 11,
          trackName: 'Kesariya (From "Brahmastra")',
          artistName: "Pritam, Arijit Singh",
          duration: 268,
        }),
      ],
    });
    const r = await findLyrics(
      {
        rawTitle:
          "Kesariya - Brahmastra | Ranbir Kapoor | Alia Bhatt | Pritam | Arijit Singh | Amitabh Bhattacharya",
        channel: "Sony Music India",
        durationSec: 268,
      },
      client,
    );
    expect(calls).toEqual(["search q=Kesariya"]);
    expect(r.strategyUsed).toBe("search-title");
    expect(r.result?.id).toBe(11);
  });

  it("(d) is also tried when a guessed artist was wrong", async () => {
    const { client, calls } = fakeClient({
      search: (p) =>
        "q" in p
          ? [
              track({
                id: 5,
                trackName: "Chaleya",
                artistName: "Arijit Singh, Shilpa Rao",
                duration: 200,
              }),
            ]
          : [],
    });
    const r = await findLyrics(
      { rawTitle: "Chaleya | Jawan | Shah Rukh Khan", channel: "T-Series", durationSec: 200 },
      client,
    );
    expect(calls).toEqual([
      "get Chaleya / Shah Rukh Khan",
      "search Chaleya / Shah Rukh Khan",
      "search q=Chaleya",
    ]);
    expect(r).toMatchObject({ strategyUsed: "search-title", result: { id: 5 } });
  });

  it("ignores search results below minScore", async () => {
    const { client } = fakeClient({
      search: () => [
        track({ trackName: "Completely Different", artistName: "Nobody", duration: 50 }),
      ],
    });
    const r = await findLyrics({ rawTitle: "Kesariya", durationSec: 268 }, client);
    expect(r).toEqual({ result: null, strategyUsed: null, score: 0 });
  });

  it("(e) returns the best plain-lyrics record when no synced one passes", async () => {
    const plainOnly = track({
      id: 3,
      trackName: "Rare Song",
      artistName: "Indie",
      duration: 150,
      syncedLyrics: null,
    });
    const { client } = fakeClient({ search: () => [plainOnly] });
    const r = await findLyrics({ rawTitle: "Indie - Rare Song", durationSec: 150 }, client);
    expect(r.strategyUsed).toBe("plain-fallback");
    expect(r.result?.id).toBe(3);
    expect(r.score).toBeCloseTo(0.9, 5);
  });

  it("prefers a synced search result over a plain /api/get result", async () => {
    const plainGet = track({ id: 1, trackName: "Song", artistName: "Artist", syncedLyrics: null });
    const syncedSearch = track({ id: 2, trackName: "Song", artistName: "Artist" });
    const { client } = fakeClient({ get: () => plainGet, search: () => [syncedSearch] });
    const r = await findLyrics({ rawTitle: "Artist - Song", durationSec: 200 }, client);
    expect(r).toMatchObject({ strategyUsed: "search", result: { id: 2 } });
  });

  it("falls back to the plain /api/get result if nothing synced exists", async () => {
    const plainGet = track({ id: 1, trackName: "Song", artistName: "Artist", syncedLyrics: null });
    const { client } = fakeClient({ get: () => plainGet });
    const r = await findLyrics({ rawTitle: "Artist - Song", durationSec: 200 }, client);
    expect(r).toMatchObject({ strategyUsed: "plain-fallback", result: { id: 1 } });
  });

  it("accepts an instrumental record from /api/get", async () => {
    const inst = track({
      id: 9,
      trackName: "Interstellar Theme",
      artistName: "Hans Zimmer",
      instrumental: true,
      plainLyrics: null,
      syncedLyrics: null,
    });
    const { client } = fakeClient({ get: () => inst });
    const r = await findLyrics(
      { rawTitle: "Interstellar Theme", channel: "Hans Zimmer - Topic" },
      client,
    );
    expect(r).toMatchObject({ strategyUsed: "get", result: { id: 9 } });
  });

  it("does not repeat an identical /api/get after cleanMeta", async () => {
    const { client, calls } = fakeClient({});
    await findLyrics(
      {
        rawTitle: "Shape of You",
        channel: "Ed Sheeran - Topic",
        cleanMeta: { title: "Shape of You", artist: "Ed Sheeran" },
      },
      client,
    );
    expect(calls.filter((c) => c.startsWith("get"))).toEqual(["get Shape of You / Ed Sheeran"]);
  });

  it("skips cleanMeta with empty fields", async () => {
    const { client, calls } = fakeClient({});
    await findLyrics({ rawTitle: "Song", cleanMeta: { title: "", artist: "" } }, client);
    expect(calls).toEqual(["search q=Song"]);
  });

  it("returns not found when nothing matches", async () => {
    const { client } = fakeClient({});
    expect(await findLyrics({ rawTitle: "Artist - Song" }, client)).toEqual({
      result: null,
      strategyUsed: null,
      score: 0,
    });
  });

  it("rethrows when every request failed (offline)", async () => {
    const { client } = fakeClient({ fail: true });
    await expect(findLyrics({ rawTitle: "Artist - Song" }, client)).rejects.toMatchObject({
      kind: "network",
    });
  });

  it("continues past a failing step", async () => {
    let n = 0;
    const client: LrclibClient = {
      get: () => Promise.reject(new LrclibError("timeout", "slow")),
      search: () => {
        n++;
        return Promise.resolve([track({ id: 4, trackName: "Song", artistName: "Artist" })]);
      },
      getById: () => Promise.resolve(null),
    };
    const r = await findLyrics({ rawTitle: "Artist - Song", durationSec: 200 }, client);
    expect(r).toMatchObject({ strategyUsed: "search", result: { id: 4 } });
    expect(n).toBe(1);
  });

  it("honours a custom minScore", async () => {
    const meh = track({ trackName: "Song", artistName: "Artist", duration: 230 });
    const { client } = fakeClient({ search: () => [meh] });
    const strict = await findLyrics({ rawTitle: "Artist - Song", durationSec: 200 }, client, {
      minScore: 0.95,
    });
    expect(strict.result).toBeNull();
    const loose = await findLyrics({ rawTitle: "Artist - Song", durationSec: 200 }, client, {
      minScore: 0.5,
    });
    expect(loose.result).not.toBeNull();
  });
});

describe("findLyrics: clean titles and cancellation", () => {
  it("uses the title as-is when titleIsClean is set", async () => {
    const { client, calls } = fakeClient({});
    await findLyrics(
      { rawTitle: "Hey Jude - Remastered 2015", artist: "The Beatles", titleIsClean: true },
      client,
    );
    expect(calls[0]).toBe("get Hey Jude - Remastered 2015 / The Beatles");
  });

  it("without an artist, a clean title goes straight to title search", async () => {
    const { client, calls } = fakeClient({});
    await findLyrics({ rawTitle: "Song", titleIsClean: true }, client);
    expect(calls).toEqual(["search q=Song"]);
  });

  it("stops before the next request once the signal is aborted", async () => {
    const signal = { aborted: false };
    const { client, calls } = fakeClient({
      get: () => {
        signal.aborted = true;
        return null;
      },
    });
    await expect(
      findLyrics({ rawTitle: "Artist - Song" }, client, { signal }),
    ).rejects.toBeInstanceOf(LookupCancelledError);
    expect(calls).toEqual(["get Song / Artist"]);
  });

  it("does not start at all when already aborted", async () => {
    const { client, calls } = fakeClient({});
    await expect(
      findLyrics({ rawTitle: "Artist - Song" }, client, { signal: { aborted: true } }),
    ).rejects.toBeInstanceOf(LookupCancelledError);
    expect(calls).toEqual([]);
  });
});

describe("findLyrics: trusted artist guard", () => {
  const sameTitleOtherArtist = track({
    id: 30,
    trackName: "Always On Time",
    artistName: "Jona, Jonathan Manalo",
    duration: 224,
  });

  it("rejects a same-title song by another artist when the artist is trusted", async () => {
    // Reproduces a real mismatch: YouTube Music-style clean metadata from the browser.
    const { client } = fakeClient({ search: () => [sameTitleOtherArtist] });
    const r = await findLyrics(
      { rawTitle: "ALWAYS ON TIME", channel: "Talha Anjum", durationSec: 224 },
      client,
    );
    expect(r).toEqual({ result: null, strategyUsed: null, score: 0 });
  });

  it("also guards non-browser clean metadata", async () => {
    const { client } = fakeClient({ search: () => [sameTitleOtherArtist] });
    const r = await findLyrics(
      { rawTitle: "Always On Time", artist: "Talha Anjum", titleIsClean: true, durationSec: 224 },
      client,
    );
    expect(r.result).toBeNull();
  });

  it("still accepts the right artist from the title search", async () => {
    const right = track({
      id: 31,
      trackName: "Always On Time",
      artistName: "Talha Anjum",
      duration: 224,
    });
    const { client } = fakeClient({
      search: (p) => ("q" in p ? [sameTitleOtherArtist, right] : []),
    });
    const r = await findLyrics(
      { rawTitle: "ALWAYS ON TIME", channel: "Talha Anjum", durationSec: 224 },
      client,
    );
    expect(r).toMatchObject({ strategyUsed: "search-title", result: { id: 31 } });
  });

  it("does not guard a weak (low-confidence) artist guess", async () => {
    // "Song | Film | X": X is often an actor, so the real singer must still be found.
    const real = track({
      id: 32,
      trackName: "Chaleya",
      artistName: "Arijit Singh, Shilpa Rao",
      duration: 200,
    });
    const { client } = fakeClient({ search: (p) => ("q" in p ? [real] : []) });
    const r = await findLyrics(
      { rawTitle: "Chaleya | Jawan | Shah Rukh Khan", channel: "T-Series", durationSec: 200 },
      client,
    );
    expect(r).toMatchObject({ strategyUsed: "search-title", result: { id: 32 } });
  });

  it("guards the plain-lyrics fallback too", async () => {
    const plainOther = { ...sameTitleOtherArtist, syncedLyrics: null };
    const { client } = fakeClient({ search: () => [plainOther] });
    const r = await findLyrics(
      { rawTitle: "ALWAYS ON TIME", channel: "Talha Anjum", durationSec: 224 },
      client,
    );
    expect(r.strategyUsed).toBeNull();
  });
});

describe("findLyrics: duration mismatch needs corroboration without a trusted artist", () => {
  // Real cases observed in the cache.
  const diwanay = track({
    id: 40,
    trackName:
      "Diwanay Dil | Coke Studio Nu.WAV · Talha Anjum · Talhah Yunus · Sabaat Batin · Jokhay",
    artistName: "SHRAvity",
    albumName: "",
    duration: 231,
  });
  const otherShabnam = track({
    id: 41,
    trackName: "Chand Tare Phool Shabnam Tumse Acha Kaun Hai",
    artistName: "Tauseef Akhtar",
    albumName: "",
    duration: 304,
  });

  it("accepts a long-intro video when the rest of the title corroborates the candidate", async () => {
    const { client } = fakeClient({ search: (p) => ("q" in p ? [diwanay] : []) });
    const r = await findLyrics(
      {
        rawTitle: "Diwanay Dil | Coke Studio Nu.WAV | Young Stunners x Sabaat Batin x Jokhay",
        channel: "Coke Studio Pakistan",
        durationSec: 285,
      },
      client,
    );
    expect(r).toMatchObject({ strategyUsed: "search-title", result: { id: 40 } });
  });

  it("rejects a different song that only shares one title word (even with matching duration)", async () => {
    const sameLength = { ...otherShabnam, id: 43, duration: 224 };
    const { client: c2 } = fakeClient({ search: (p) => ("q" in p ? [sameLength] : []) });
    expect(
      (await findLyrics({ rawTitle: "Shabnam | Maanu", durationSec: 224 }, c2)).result,
    ).toBeNull();

    const { client } = fakeClient({ search: (p) => ("q" in p ? [otherShabnam] : []) });
    const r = await findLyrics({ rawTitle: "Shabnam | Maanu", durationSec: 224 }, client);
    expect(r.result).toBeNull();
  });

  it("does not need corroboration when the durations agree", async () => {
    const close = { ...otherShabnam, id: 42, trackName: "Shabnam", duration: 226 };
    const { client } = fakeClient({ search: (p) => ("q" in p ? [close] : []) });
    const r = await findLyrics({ rawTitle: "Shabnam | Maanu", durationSec: 224 }, client);
    expect(r.result?.id).toBe(42);
  });

  it("does not need corroboration when the video duration is unknown", async () => {
    const sameTitle = { ...otherShabnam, trackName: "Shabnam" };
    const { client } = fakeClient({ search: (p) => ("q" in p ? [sameTitle] : []) });
    const r = await findLyrics({ rawTitle: "Shabnam | Maanu" }, client);
    expect(r.result?.id).toBe(41);
  });
});

describe("findLyrics: preferLatin", () => {
  const devanagari = track({
    id: 50,
    trackName: "Kesariya",
    artistName: "Arijit Singh",
    duration: 268,
    syncedLyrics: "[00:10.00]केसरिया तेरा इश्क़ है पिया\n[00:15.00]रंग जाऊँ जो मैं हाथ लगाऊँ",
  });
  const romanized = track({
    id: 51,
    trackName: "Kesariya",
    artistName: "Arijit Singh",
    duration: 268,
    syncedLyrics:
      "[00:10.00]Kesariya tera ishq hai piya\n[00:15.00]Rang jaaun jo main haath lagaaun",
  });

  it("is off by default", async () => {
    const { client, calls } = fakeClient({ get: () => devanagari, search: () => [romanized] });
    const r = await findLyrics(
      { rawTitle: "Kesariya", artist: "Arijit Singh", durationSec: 268 },
      client,
    );
    expect(r.result?.id).toBe(50);
    expect(calls).toHaveLength(1);
  });

  it("swaps a Devanagari /api/get match for a romanized upload with one extra search", async () => {
    const { client, calls } = fakeClient({
      get: () => devanagari,
      search: () => [devanagari, romanized],
    });
    const r = await findLyrics(
      { rawTitle: "Kesariya", artist: "Arijit Singh", durationSec: 268 },
      client,
      { preferLatin: true },
    );
    expect(r).toMatchObject({ strategyUsed: "latin-alt", result: { id: 51 } });
    expect(calls).toEqual(["get Kesariya / Arijit Singh", "search Kesariya / Arijit Singh"]);
  });

  it("reuses results of a search that already ran", async () => {
    const { client, calls } = fakeClient({
      search: (p) => ("q" in p ? [devanagari, romanized] : []),
    });
    const r = await findLyrics(
      {
        rawTitle: "Kesariya - Brahmastra | Ranbir | Alia",
        channel: "Sony Music India",
        durationSec: 268,
      },
      client,
      { preferLatin: true },
    );
    expect(r.result?.id).toBe(51);
    expect(calls).toEqual(["search q=Kesariya"]);
  });

  it("keeps the original when no romanized version scores well enough", async () => {
    const farOff = { ...romanized, id: 52, duration: 400, artistName: "Cover Band" };
    const { client } = fakeClient({ get: () => devanagari, search: () => [farOff] });
    const r = await findLyrics(
      { rawTitle: "Kesariya", artist: "Arijit Singh", durationSec: 268 },
      client,
      { preferLatin: true },
    );
    expect(r).toMatchObject({ strategyUsed: "get", result: { id: 50 } });
  });

  it("does nothing extra when the match is already in English letters", async () => {
    const { client, calls } = fakeClient({ get: () => romanized });
    const r = await findLyrics(
      { rawTitle: "Kesariya", artist: "Arijit Singh", durationSec: 268 },
      client,
      { preferLatin: true },
    );
    expect(r.result?.id).toBe(51);
    expect(calls).toHaveLength(1);
  });

  it("hasLatinLyrics ignores timestamps", () => {
    expect(hasLatinLyrics(romanized)).toBe(true);
    expect(hasLatinLyrics(devanagari)).toBe(false);
  });
});

describe("findLyrics: real wrong matches from the cache", () => {
  it("does not match the ghazal 'Qissa-E-Gham Mein Tera Naam' for a rap song 'Qissa'", async () => {
    const ghazal = track({
      id: 24186915,
      trackName: "Qissa-E-Gham Mein Tera Naam",
      artistName: "Mehdi Hassan",
      duration: 214,
    });
    const { client } = fakeClient({ search: (p) => ("q" in p ? [ghazal] : []) });
    const r = await findLyrics(
      { rawTitle: "Qissa | Jami pe na sahi to aasman mein mil mujhe | Rap Song", durationSec: 214 },
      client,
    );
    expect(r.result).toBeNull();
  });

  it("does not match 'Young Sachi' for 'Sachi'", async () => {
    const other = track({
      id: 15491180,
      trackName: "Young Sachi",
      artistName: "Young Sachi",
      duration: 142,
      syncedLyrics: null,
    });
    const { client } = fakeClient({ search: () => [other] });
    const r = await findLyrics({ rawTitle: "Sachi | White Hill Beats", durationSec: 142 }, client);
    expect(r.result).toBeNull();
  });
});
