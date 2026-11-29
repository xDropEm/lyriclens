// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import cards from "./__fixtures__/initial-data-music-cards.json";
import inforows from "./__fixtures__/initial-data-music-inforows.json";
import noMusic from "./__fixtures__/initial-data-no-music.json";
import navigate from "./__fixtures__/navigate-detail.json";
import playerResponse from "./__fixtures__/player-response.json";
import {
  buildPagePlayback,
  findMusicSection,
  initialDataVideoId,
  isAdShowing,
  mediaSessionMeta,
  navigateDetailData,
  pickVideo,
  readVideoDetails,
  textOf,
  videoIdFromUrl,
  type PageInfo,
  type VideoState,
} from "./parse";

describe("textOf", () => {
  it("reads every YouTube text shape", () => {
    expect(textOf("plain ")).toBe("plain");
    expect(textOf({ simpleText: "simple" })).toBe("simple");
    expect(textOf({ content: "content" })).toBe("content");
    expect(textOf({ runs: [{ text: "a" }, { text: ", " }, { text: "b" }] })).toBe("a, b");
    expect(textOf(null)).toBe("");
    expect(textOf({ runs: "nope" })).toBe("");
  });
});

describe("videoIdFromUrl", () => {
  it.each([
    ["https://www.youtube.com/watch?v=BddP6PYo2gs", "BddP6PYo2gs"],
    ["https://www.youtube.com/watch?app=desktop&v=BddP6PYo2gs&t=42s", "BddP6PYo2gs"],
    ["https://music.youtube.com/watch?v=kJQP7kiw5Fk&list=RDAMVM", "kJQP7kiw5Fk"],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["https://www.youtube.com/live/dQw4w9WgXcQ?feature=share", "dQw4w9WgXcQ"],
    ["https://youtu.be/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
  ])("%s", (url, id) => {
    expect(videoIdFromUrl(url)).toBe(id);
  });

  it.each(["https://www.youtube.com/", "https://www.youtube.com/watch?v=short", "not a url", ""])(
    "%s → null",
    (url) => {
      expect(videoIdFromUrl(url)).toBeNull();
    },
  );
});

describe("readVideoDetails", () => {
  it("reads title, author and length", () => {
    expect(readVideoDetails(playerResponse, "BddP6PYo2gs")).toEqual({
      videoId: "BddP6PYo2gs",
      title:
        "Kesariya - Brahmāstra | Ranbir Kapoor | Alia Bhatt | Pritam | Arijit Singh | Amitabh Bhattacharya",
      author: "Sony Music India",
      lengthSeconds: 268,
    });
  });

  it("ignores a stale player response after SPA navigation", () => {
    expect(readVideoDetails(playerResponse, "dQw4w9WgXcQ")).toBeNull();
  });

  it("accepts any video when no id is expected", () => {
    expect(readVideoDetails(playerResponse, null)?.videoId).toBe("BddP6PYo2gs");
  });

  it("never throws on garbage", () => {
    for (const bad of [
      null,
      undefined,
      42,
      "x",
      [],
      { videoDetails: "x" },
      { videoDetails: { videoId: 1 } },
    ]) {
      expect(readVideoDetails(bad, null)).toBeNull();
    }
  });

  it("treats a missing or zero length as unknown", () => {
    const r = readVideoDetails(
      { videoDetails: { videoId: "BddP6PYo2gs", title: "t", author: "a" } },
      null,
    );
    expect(r?.lengthSeconds).toBeNull();
  });
});

describe("findMusicSection", () => {
  it("reads the current 'Music' attribute cards and skips other card lists", () => {
    expect(findMusicSection(cards)).toEqual({
      title: 'Kesariya (From "Brahmastra")',
      artist: "Pritam, Arijit Singh, Amitabh Bhattacharya",
      album: 'Kesariya (From "Brahmastra")',
    });
  });

  it("reads the older SONG / ARTIST / ALBUM info rows", () => {
    expect(findMusicSection(inforows)).toEqual({
      title: "Despacito",
      artist: "Luis Fonsi, Daddy Yankee",
      album: "VIDA",
    });
  });

  it("reads the data inside a yt-navigate-finish detail", () => {
    const data = navigateDetailData(navigate);
    expect(initialDataVideoId(data)).toBe("BddP6PYo2gs");
    expect(findMusicSection(data)).toEqual({
      title: 'Kesariya (From "Brahmastra")',
      artist: "Pritam, Arijit Singh",
    });
  });

  it("returns null without a Music section", () => {
    expect(findMusicSection(noMusic)).toBeNull();
  });

  it("never throws on garbage or deeply nested data", () => {
    let deep: unknown = {
      horizontalCardListRenderer: { header: 1, cards: [null, 1, { videoAttributeViewModel: 5 }] },
    };
    for (let i = 0; i < 500; i++) deep = { child: deep, list: [deep] };
    for (const bad of [null, undefined, "x", 1, [], deep]) {
      expect(() => findMusicSection(bad)).not.toThrow();
      expect(findMusicSection(bad)).toBeNull();
    }
  });

  it("requires both song and artist", () => {
    const onlyTitle = {
      horizontalCardListRenderer: {
        header: { richListHeaderRenderer: { title: { simpleText: "Music" } } },
        cards: [{ videoAttributeViewModel: { title: "Song only" } }],
      },
    };
    expect(findMusicSection(onlyTitle)).toBeNull();
  });
});

describe("initialDataVideoId", () => {
  it("reads the current video id or null", () => {
    expect(initialDataVideoId(cards)).toBe("BddP6PYo2gs");
    expect(initialDataVideoId({})).toBeNull();
  });
});

describe("mediaSessionMeta", () => {
  const meta = { title: "Kesariya", artist: "Arijit Singh", album: "Brahmastra" };

  it("trusts the media session only on music.youtube.com", () => {
    expect(mediaSessionMeta(meta, "music.youtube.com")).toEqual(meta);
    expect(mediaSessionMeta(meta, "www.youtube.com")).toBeNull();
  });

  it("needs title and artist; album is optional", () => {
    expect(mediaSessionMeta({ title: "x" }, "music.youtube.com")).toBeNull();
    expect(mediaSessionMeta({ title: "x", artist: "y", album: "" }, "music.youtube.com")).toEqual({
      title: "x",
      artist: "y",
    });
    expect(mediaSessionMeta(null, "music.youtube.com")).toBeNull();
  });
});

describe("DOM helpers", () => {
  it("detects ads from the player classes", () => {
    document.body.innerHTML = '<div id="movie_player" class="html5-video-player"></div>';
    const player = document.getElementById("movie_player");
    expect(isAdShowing(player)).toBe(false);
    player?.classList.add("ad-showing");
    expect(isAdShowing(player)).toBe(true);
    player?.classList.replace("ad-showing", "ad-interrupting");
    expect(isAdShowing(player)).toBe(true);
    expect(isAdShowing(null)).toBe(false);
  });

  it("prefers the main player video, else a playing one, else the first", () => {
    document.body.innerHTML = '<video id="a"></video><video id="b"></video>';
    const [a, b] = [...document.querySelectorAll("video")];
    expect(pickVideo(document)?.id).toBe("a");
    // jsdom videos are paused; pretend b is playing
    if (b) Object.defineProperty(b, "paused", { value: false });
    expect(pickVideo(document)?.id).toBe("b");
    a?.classList.add("html5-main-video");
    expect(pickVideo(document)?.id).toBe("a");
    document.body.innerHTML = "";
    expect(pickVideo(document)).toBeNull();
  });
});

describe("buildPagePlayback", () => {
  const info: PageInfo = {
    videoId: "BddP6PYo2gs",
    url: "https://www.youtube.com/watch?v=BddP6PYo2gs",
    title: "Kesariya - Brahmāstra",
    channel: "Sony Music India",
    cleanMeta: { title: "Kesariya", artist: "Arijit Singh" },
  };
  const video: VideoState = {
    currentTime: 30.5,
    duration: 268.2,
    playbackRate: 1.25,
    paused: false,
    ended: false,
  };

  it("builds a protocol-valid update", () => {
    expect(buildPagePlayback(info, video, false, 1_000)).toEqual({
      type: "playback",
      protocolVersion: 1,
      source: "extension",
      videoId: "BddP6PYo2gs",
      url: "https://www.youtube.com/watch?v=BddP6PYo2gs",
      title: "Kesariya - Brahmāstra",
      channel: "Sony Music India",
      cleanMeta: { title: "Kesariya", artist: "Arijit Singh" },
      durationSec: 268.2,
      positionSec: 30.5,
      playbackRate: 1.25,
      paused: false,
      isAd: false,
      sentAtMs: 1_000,
    });
  });

  it("returns null without a video id or a usable duration", () => {
    expect(buildPagePlayback({ ...info, videoId: null }, video, false, 0)).toBeNull();
    expect(buildPagePlayback(info, { ...video, duration: Number.NaN }, false, 0)).toBeNull();
    expect(
      buildPagePlayback(info, { ...video, duration: Number.POSITIVE_INFINITY }, false, 0),
    ).toBeNull();
    expect(buildPagePlayback(info, { ...video, duration: 0 }, false, 0)).toBeNull();
  });

  it("marks ended videos as paused, clamps position and fixes odd rates", () => {
    const u = buildPagePlayback(
      info,
      { ...video, ended: true, currentTime: 999, playbackRate: 0 },
      true,
      0,
    );
    expect(u).toMatchObject({ paused: true, positionSec: 268.2, playbackRate: 1, isAd: true });
  });

  it("omits cleanMeta when unknown and truncates long strings", () => {
    const u = buildPagePlayback(
      { ...info, cleanMeta: null, title: "t".repeat(2000) },
      video,
      false,
      0,
    );
    expect(u && "cleanMeta" in u).toBe(false);
    expect(u?.title.length).toBe(512);
  });
});
