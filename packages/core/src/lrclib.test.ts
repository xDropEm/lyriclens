import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LRCLIB_USER_AGENT,
  LrclibError,
  createLrclibClient,
  parseTrack,
  type AbortSignalLike,
  type FetchInit,
  type FetchLike,
  type FetchResponse,
} from "./lrclib.js";

const TRACK = {
  id: 3396226,
  trackName: "I Want to Live",
  artistName: "Borislav Slavov",
  albumName: "Baldur's Gate 3 (Original Game Soundtrack)",
  duration: 233,
  instrumental: false,
  plainLyrics: "I feel your breath upon my neck",
  syncedLyrics: "[00:17.12] I feel your breath upon my neck",
};

function respond(status: number, body?: unknown): FetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => (body instanceof Error ? Promise.reject(body) : Promise.resolve(body)),
  };
}

interface Call {
  url: string;
  init: FetchInit | undefined;
}

function mockFetch(handler: (url: string) => FetchResponse | Promise<FetchResponse>) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return handler(url);
  };
  return { fetch, calls };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("lrclib client: get", () => {
  it("calls /api/get with snake_case params and rounded duration", async () => {
    const { fetch, calls } = mockFetch(() => respond(200, TRACK));
    const client = createLrclibClient({ fetch });
    const r = await client.get({
      trackName: "I Want to Live",
      artistName: "Borislav Slavov",
      albumName: "Baldur's Gate 3",
      durationSec: 232.6,
    });
    expect(r).toEqual(TRACK);
    const url = new URL(calls[0]?.url ?? "");
    expect(url.origin + url.pathname).toBe("https://lrclib.net/api/get");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      track_name: "I Want to Live",
      artist_name: "Borislav Slavov",
      album_name: "Baldur's Gate 3",
      duration: "233",
    });
  });

  it("omits optional params that are not given", async () => {
    const { fetch, calls } = mockFetch(() => respond(200, TRACK));
    await createLrclibClient({ fetch }).get({ trackName: "Kesariya", artistName: "Arijit Singh" });
    const url = new URL(calls[0]?.url ?? "");
    expect([...url.searchParams.keys()]).toEqual(["track_name", "artist_name"]);
  });

  it("encodes non-ASCII and reserved characters", async () => {
    const { fetch, calls } = mockFetch(() => respond(200, TRACK));
    await createLrclibClient({ fetch }).get({ trackName: "केसरिया & Co?", artistName: "A/B" });
    const url = new URL(calls[0]?.url ?? "");
    expect(url.searchParams.get("track_name")).toBe("केसरिया & Co?");
    expect(url.searchParams.get("artist_name")).toBe("A/B");
  });

  it("sends the LyricLens User-Agent", async () => {
    const { fetch, calls } = mockFetch(() => respond(200, TRACK));
    await createLrclibClient({ fetch }).get({ trackName: "x", artistName: "y" });
    expect(calls[0]?.init?.headers["User-Agent"]).toBe(
      "LyricLens/0.1 (https://github.com/xDropEm/lyriclens)",
    );
    expect(LRCLIB_USER_AGENT).toBe("LyricLens/0.1 (https://github.com/xDropEm/lyriclens)");
    expect(calls[0]?.init?.method).toBe("GET");
  });

  it("returns null on 404", async () => {
    const { fetch } = mockFetch(() =>
      respond(404, { code: 404, name: "TrackNotFound", message: "Failed to find specified track" }),
    );
    expect(await createLrclibClient({ fetch }).get({ trackName: "x", artistName: "y" })).toBeNull();
  });

  it("uses a custom base URL", async () => {
    const { fetch, calls } = mockFetch(() => respond(200, TRACK));
    await createLrclibClient({ fetch, baseUrl: "http://localhost:3000/api/" }).get({
      trackName: "x",
      artistName: "y",
    });
    expect(calls[0]?.url.startsWith("http://localhost:3000/api/get?")).toBe(true);
  });
});

describe("lrclib client: search", () => {
  it("searches with q", async () => {
    const { fetch, calls } = mockFetch(() => respond(200, [TRACK, { ...TRACK, id: 2 }]));
    const r = await createLrclibClient({ fetch }).search({ q: "kesariya arijit" });
    expect(r.map((t) => t.id)).toEqual([3396226, 2]);
    const url = new URL(calls[0]?.url ?? "");
    expect(url.pathname).toBe("/api/search");
    expect(url.searchParams.get("q")).toBe("kesariya arijit");
  });

  it("searches with track_name and optional artist_name", async () => {
    const { fetch, calls } = mockFetch(() => respond(200, []));
    const client = createLrclibClient({ fetch });
    await client.search({ trackName: "Kesariya", artistName: "Arijit Singh" });
    await client.search({ trackName: "Kesariya" });
    expect(Object.fromEntries(new URL(calls[0]?.url ?? "").searchParams)).toEqual({
      track_name: "Kesariya",
      artist_name: "Arijit Singh",
    });
    expect(Object.fromEntries(new URL(calls[1]?.url ?? "").searchParams)).toEqual({
      track_name: "Kesariya",
    });
  });

  it("returns [] on 404", async () => {
    const { fetch } = mockFetch(() => respond(404));
    expect(await createLrclibClient({ fetch }).search({ q: "x" })).toEqual([]);
  });

  it("throws invalid-response when the body is not an array", async () => {
    const { fetch } = mockFetch(() => respond(200, { nope: true }));
    await expect(createLrclibClient({ fetch }).search({ q: "x" })).rejects.toMatchObject({
      kind: "invalid-response",
    });
  });
});

describe("lrclib client: getById", () => {
  it("calls /api/get/{id}", async () => {
    const { fetch, calls } = mockFetch(() => respond(200, TRACK));
    expect(await createLrclibClient({ fetch }).getById(3396226)).toEqual(TRACK);
    expect(calls[0]?.url).toBe("https://lrclib.net/api/get/3396226");
  });

  it("returns null on 404", async () => {
    const { fetch } = mockFetch(() => respond(404));
    expect(await createLrclibClient({ fetch }).getById(1)).toBeNull();
  });

  it("rejects invalid ids without calling fetch", async () => {
    const { fetch, calls } = mockFetch(() => respond(200, TRACK));
    await expect(createLrclibClient({ fetch }).getById(-1)).rejects.toThrow(RangeError);
    await expect(createLrclibClient({ fetch }).getById(1.5)).rejects.toThrow(RangeError);
    expect(calls).toHaveLength(0);
  });
});

describe("lrclib client: errors", () => {
  it("throws a typed http error for 5xx", async () => {
    const { fetch } = mockFetch(() => respond(503));
    const err = await createLrclibClient({ fetch })
      .getById(1)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LrclibError);
    expect(err).toMatchObject({ kind: "http", status: 503, name: "LrclibError" });
  });

  it("throws a typed http error for 400", async () => {
    const { fetch } = mockFetch(() => respond(400, { code: 400 }));
    await expect(
      createLrclibClient({ fetch }).get({ trackName: "", artistName: "" }),
    ).rejects.toMatchObject({
      kind: "http",
      status: 400,
    });
  });

  it("wraps network failures", async () => {
    const fetch: FetchLike = () => Promise.reject(new TypeError("Failed to fetch"));
    const err = await createLrclibClient({ fetch })
      .getById(1)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: "network" });
    expect((err as LrclibError).cause).toBeInstanceOf(TypeError);
  });

  it("wraps invalid JSON", async () => {
    const { fetch } = mockFetch(() => respond(200, new SyntaxError("Unexpected token")));
    await expect(createLrclibClient({ fetch }).getById(1)).rejects.toMatchObject({
      kind: "invalid-response",
    });
  });

  it("wraps an unexpected track shape", async () => {
    const { fetch } = mockFetch(() => respond(200, { hello: "world" }));
    await expect(createLrclibClient({ fetch }).getById(1)).rejects.toMatchObject({
      kind: "invalid-response",
    });
  });

  it("times out after 8 seconds by default and aborts the request", async () => {
    vi.useFakeTimers();
    let signal: AbortSignalLike | undefined;
    const fetch: FetchLike = (_url, init) => {
      // The client attaches a runtime-only AbortSignal when AbortController exists.
      signal = (init as FetchInit & { signal?: AbortSignalLike }).signal;
      return new Promise<FetchResponse>(() => {
        /* never resolves */
      });
    };
    const promise = createLrclibClient({ fetch }).getById(1);
    const assertion = expect(promise).rejects.toMatchObject({ kind: "timeout" });
    await vi.advanceTimersByTimeAsync(7_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
    expect(signal?.aborted).toBe(true);
  });

  it("honours a custom timeout", async () => {
    vi.useFakeTimers();
    const fetch: FetchLike = () => new Promise<FetchResponse>(() => undefined);
    const promise = createLrclibClient({ fetch, timeoutMs: 100 }).getById(1);
    const assertion = expect(promise).rejects.toMatchObject({ kind: "timeout" });
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
  });

  it("does not time out a fast request", async () => {
    vi.useFakeTimers();
    const { fetch } = mockFetch(() => respond(200, TRACK));
    const r = await createLrclibClient({ fetch, timeoutMs: 50 }).getById(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(r?.id).toBe(TRACK.id);
  });
});

describe("parseTrack", () => {
  it("fills defaults for missing optional fields", () => {
    expect(parseTrack({ id: 1, trackName: "x" })).toEqual({
      id: 1,
      trackName: "x",
      artistName: "",
      albumName: "",
      duration: 0,
      instrumental: false,
      plainLyrics: null,
      syncedLyrics: null,
    });
  });

  it("rejects non-objects", () => {
    expect(() => parseTrack(null)).toThrow(LrclibError);
    expect(() => parseTrack([1])).toThrow(LrclibError);
    expect(() => parseTrack({ id: "1", trackName: "x" })).toThrow(LrclibError);
  });
});
