import { describe, expect, it } from "vitest";
import type { GetParams, LrclibClient, SearchParams } from "./lrclib.js";
import { LrclibError } from "./lrclib.js";
import type { LrclibTrack } from "./match.js";
import { findLyrics } from "./resolve.js";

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
