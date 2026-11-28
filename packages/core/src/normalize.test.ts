import { describe, expect, it } from "vitest";
import { classifyChannel, cleanTitle, primaryArtist, type CleanedTitle } from "./normalize.js";
import { isLabelChannel } from "./labels.js";

type Case = [raw: string, channel: string | undefined, expected: Partial<CleanedTitle>];

const english: Case[] = [
  [
    "Ed Sheeran - Shape of You (Official Music Video)",
    "Ed Sheeran",
    { title: "Shape of You", artist: "Ed Sheeran", confidence: "high" },
  ],
  [
    "Adele - Hello (Official Music Video)",
    "AdeleVEVO",
    { title: "Hello", artist: "Adele", confidence: "high" },
  ],
  [
    "Shape of You",
    "Ed Sheeran - Topic",
    { title: "Shape of You", artist: "Ed Sheeran", confidence: "high" },
  ],
  [
    "Blinding Lights",
    "The Weeknd - Topic",
    { title: "Blinding Lights", artist: "The Weeknd", confidence: "high" },
  ],
  [
    "The Weeknd - Blinding Lights (Official Video)",
    "TheWeekndVEVO",
    { title: "Blinding Lights", artist: "The Weeknd", confidence: "high" },
  ],
  [
    "Queen – Bohemian Rhapsody (Official Video Remastered)",
    "Queen Official",
    { title: "Bohemian Rhapsody", artist: "Queen", confidence: "high" },
  ],
  [
    "Coldplay - Yellow (Official Video)",
    undefined,
    { title: "Yellow", artist: "Coldplay", confidence: "medium" },
  ],
  [
    "Imagine Dragons - Believer (Lyrics)",
    "7clouds",
    { title: "Believer", artist: "Imagine Dragons", confidence: "medium" },
  ],
  [
    "Mark Ronson - Uptown Funk (Official Video) ft. Bruno Mars",
    "Mark Ronson",
    { title: "Uptown Funk", artist: "Mark Ronson", confidence: "high" },
  ],
  [
    "Major Lazer & DJ Snake - Lean On (feat. MØ) (Official Music Video)",
    "Major Lazer Official",
    { title: "Lean On", artist: "Major Lazer", confidence: "high" },
  ],
  [
    "Daft Punk - Get Lucky (Official Audio) ft. Pharrell Williams, Nile Rodgers",
    undefined,
    { title: "Get Lucky", artist: "Daft Punk" },
  ],
  [
    "Dua Lipa - Levitating Featuring DaBaby (Official Music Video)",
    "Dua Lipa",
    { title: "Levitating", artist: "Dua Lipa", confidence: "high" },
  ],
  [
    "Diljit Dosanjh x Sia - Hass Hass (Official Video)",
    "Diljit Dosanjh",
    { title: "Hass Hass", artist: "Diljit Dosanjh", confidence: "high" },
  ],
  [
    "The Beatles - Hey Jude (Remastered 2015)",
    undefined,
    { title: "Hey Jude", artist: "The Beatles" },
  ],
  [
    "Here Comes The Sun (Remastered 2009)",
    "The Beatles - Topic",
    { title: "Here Comes The Sun", artist: "The Beatles", confidence: "high" },
  ],
  [
    "Hotel California - 2013 Remaster",
    "Eagles - Topic",
    { title: "Hotel California", artist: "Eagles", confidence: "high" },
  ],
  [
    "Nirvana - Smells Like Teen Spirit [HD]",
    undefined,
    { title: "Smells Like Teen Spirit", artist: "Nirvana" },
  ],
  [
    "Rick Astley - Never Gonna Give You Up (Official Music Video) [4K Remaster]",
    "Rick Astley",
    { title: "Never Gonna Give You Up", confidence: "high" },
  ],
  [
    "Billie Eilish - bad guy (Official Lyric Video)",
    undefined,
    { title: "bad guy", artist: "Billie Eilish" },
  ],
  [
    "Coldplay - Fix You (Live in Buenos Aires)",
    "Coldplay",
    { title: "Fix You", artist: "Coldplay", isLive: true },
  ],
  ["Ed Sheeran - Perfect [Live at Wembley Stadium]", undefined, { title: "Perfect", isLive: true }],
  [
    "Hozier - Take Me To Church - Live",
    undefined,
    { title: "Take Me To Church", artist: "Hozier", isLive: true },
  ],
  ["Opus - Live Is Life", undefined, { title: "Live Is Life", artist: "Opus", isLive: false }],
  [
    "Taylor Swift - Long Live (Taylor's Version) (Lyric Video)",
    "Taylor Swift",
    { title: "Long Live (Taylor's Version)", isLive: false },
  ],
  ["Lana Del Rey - Video Games", undefined, { title: "Video Games", artist: "Lana Del Rey" }],
  ["Prince - 1999 (Official Video)", undefined, { title: "1999", artist: "Prince" }],
  [
    "Tame Impala - The Less I Know The Better (Official Visualizer)",
    undefined,
    { title: "The Less I Know The Better" },
  ],
  [
    "Luis Fonsi - Despacito ft. Daddy Yankee",
    "LuisFonsiVEVO",
    { title: "Despacito", artist: "Luis Fonsi", confidence: "high" },
  ],
  [
    "Lady Gaga, Bradley Cooper - Shallow (A Star Is Born)",
    undefined,
    { title: "Shallow (A Star Is Born)", artist: "Lady Gaga" },
  ],
  [
    "Shakira - Waka Waka (This Time for Africa) (The Official 2010 FIFA World Cup™ Song)",
    undefined,
    { title: "Waka Waka (This Time for Africa)", artist: "Shakira" },
  ],
  [
    "BLACKPINK - 'How You Like That' M/V",
    "BLACKPINK",
    { title: "How You Like That", artist: "BLACKPINK", confidence: "high" },
  ],
  [
    "Bad Habits - Ed Sheeran",
    "Ed Sheeran",
    { title: "Bad Habits", artist: "Ed Sheeran", confidence: "high" },
  ],
  ["Coldplay—Yellow", undefined, { title: "Yellow", artist: "Coldplay" }],
  [
    "AC/DC - Back In Black (Official Video)",
    undefined,
    { title: "Back In Black", artist: "AC/DC" },
  ],
  [
    "JAY-Z - Empire State Of Mind ft. Alicia Keys",
    undefined,
    { title: "Empire State Of Mind", artist: "JAY-Z" },
  ],
  [
    "Ed Sheeran - Perfect 💖 (Official Music Video)",
    undefined,
    { title: "Perfect", artist: "Ed Sheeran" },
  ],
  ["Mr. Brightside", "The Killers - Topic", { title: "Mr. Brightside", artist: "The Killers" }],
  ["Hello", undefined, { title: "Hello", confidence: "low" }],
];

const bollywood: Case[] = [
  [
    "Kesariya - Brahmastra | Ranbir Kapoor | Alia Bhatt | Pritam | Arijit Singh | Amitabh Bhattacharya",
    "Sony Music India",
    { title: "Kesariya", album: "Brahmastra", confidence: "low" },
  ],
  [
    "Tum Hi Ho - Aashiqui 2 Full Video Song HD | Aditya Roy Kapur, Shraddha Kapoor | Music - Mithoon",
    "T-Series",
    { title: "Tum Hi Ho", album: "Aashiqui 2", confidence: "low" },
  ],
  [
    'Kesariya (From "Brahmastra")',
    "Arijit Singh - Topic",
    { title: "Kesariya", album: "Brahmastra", artist: "Arijit Singh", confidence: "high" },
  ],
  [
    "Raataan Lambiyan (From “Shershaah”)",
    "Jubin Nautiyal - Topic",
    { title: "Raataan Lambiyan", album: "Shershaah", artist: "Jubin Nautiyal" },
  ],
  [
    'Raataan Lambiyan - From "Shershaah"',
    "Jubin Nautiyal - Topic",
    { title: "Raataan Lambiyan", album: "Shershaah" },
  ],
  [
    "Apna Bana Le | Bhediya | Varun Dhawan, Kriti Sanon | Sachin-Jigar, Arijit Singh, Amitabh B",
    "Zee Music Company",
    { title: "Apna Bana Le", album: "Bhediya", confidence: "low" },
  ],
  [
    "Chaleya | Jawan | Arijit Singh",
    "T-Series",
    { title: "Chaleya", album: "Jawan", artist: "Arijit Singh", confidence: "medium" },
  ],
  [
    "Lyrical: Kesariya | Brahmastra | Arijit Singh",
    "Sony Music India",
    { title: "Kesariya", album: "Brahmastra", artist: "Arijit Singh" },
  ],
  [
    "Kesariya Lyrical Video | Brahmastra | Ranbir, Alia | Pritam, Arijit Singh",
    "Sony Music India",
    { title: "Kesariya", album: "Brahmastra" },
  ],
  [
    "Tere Vaaste (Lyrical) | Zara Hatke Zara Bachke | Vicky K, Sara A | Sachin-Jigar, Varun J, Amitabh B",
    "Saregama Music",
    { title: "Tere Vaaste", album: "Zara Hatke Zara Bachke" },
  ],
  [
    "Kesariya - Brahmastra",
    "Sony Music India",
    { title: "Kesariya", album: "Brahmastra", confidence: "low" },
  ],
  ["Kesariya - Brahmastra", "SonyMusicIndiaVEVO", { title: "Kesariya", album: "Brahmastra" }],
  [
    "Arijit Singh - Tum Hi Ho",
    "Arijit Singh",
    { title: "Tum Hi Ho", artist: "Arijit Singh", confidence: "high" },
  ],
  ["Tum Hi Ho", "T-Series", { title: "Tum Hi Ho", confidence: "low" }],
  [
    "Tum Hi Ho",
    "Arijit Singh",
    { title: "Tum Hi Ho", artist: "Arijit Singh", confidence: "medium" },
  ],
  [
    "Chaiyya Chaiyya Full Song | Dil Se | Shah Rukh Khan, Malaika Arora | Sukhwinder Singh, Sapna Awasthi",
    "Venus",
    { title: "Chaiyya Chaiyya", album: "Dil Se" },
  ],
  [
    "Channa Mereya - Full Song | Ae Dil Hai Mushkil | Ranbir | Anushka | Arijit | Pritam",
    "Sony Music India",
    { title: "Channa Mereya", album: "Ae Dil Hai Mushkil" },
  ],
  [
    "Raabta (Kehte Hain Khuda Ne) Full Song | Agent Vinod | Saif Ali Khan, Kareena Kapoor | Pritam",
    "T-Series",
    { title: "Raabta (Kehte Hain Khuda Ne)", album: "Agent Vinod" },
  ],
  [
    "Naatu Naatu (Full Video Song) | RRR | NTR, Ram Charan | M M Kreem | SS Rajamouli",
    "Lahari Music | T-Series",
    { title: "Naatu Naatu", album: "RRR" },
  ],
  [
    "Kesariya - Brahmastra | Ranbir | Alia | Arijit #Kesariya #Brahmastra",
    "Sony Music India",
    { title: "Kesariya", album: "Brahmastra" },
  ],
  [
    "Srivalli (Full Video) | Pushpa | Allu Arjun, Rashmika | Javed Ali | DSP",
    "Aditya Music",
    { title: "Srivalli", album: "Pushpa" },
  ],
  [
    "Arabic Kuthu - Video Song | Beast | Thalapathy Vijay | Anirudh",
    "Sun TV",
    { title: "Arabic Kuthu", album: "Beast", confidence: "low" },
  ],
  [
    "Ve Kamleya - Lyrical | Rocky Aur Rani Kii Prem Kahaani | Arijit, Shreya",
    "Saregama Music",
    { title: "Ve Kamleya", album: "Rocky Aur Rani Kii Prem Kahaani" },
  ],
  [
    "Kalank Title Track - Lyrical | Arijit Singh",
    "T-Series",
    { title: "Kalank Title Track", artist: "Arijit Singh", confidence: "low" },
  ],
  [
    "Ghungroo Song | War | Hrithik Roshan, Vaani Kapoor | Arijit Singh, Shilpa Rao",
    "YRF",
    { title: "Ghungroo Song", album: "War" },
  ],
  [
    "Tum Se Hi (Audio Song) | Jab We Met | Mohit Chauhan",
    "Tips Official",
    { title: "Tum Se Hi", artist: "Mohit Chauhan" },
  ],
  [
    "Pasoori | Ali Sethi x Shae Gill",
    "Speed Records",
    { title: "Pasoori", artist: "Ali Sethi", confidence: "low" },
  ],
  [
    "Ishq Wala Love - Full Song Audio | Student Of The Year",
    "Times Music",
    { title: "Ishq Wala Love", confidence: "low" },
  ],
  [
    "Mann Mera (Lyrical Video) - Table No. 21 | Gajendra Verma",
    "Eros Now Music",
    { title: "Mann Mera", album: "Table No. 21" },
  ],
  [
    "Butta Bomma - Full Video Song (4K) | Ala Vaikunthapurramuloo",
    "Aditya Music",
    { title: "Butta Bomma" },
  ],
  [
    "Rowdy Baby (Official Video) | Maari 2 | Dhanush, Sai Pallavi | Yuvan Shankar Raja",
    "Wunderbar Studios",
    { title: "Rowdy Baby", album: "Maari 2" },
  ],
  [
    "Vaathi Coming Video Song | Master | Thalapathy Vijay | Anirudh",
    "Sony Music South",
    { title: "Vaathi Coming", album: "Master" },
  ],
  [
    "Lungi Dance - Official Full Song Video | Chennai Express | Yo Yo Honey Singh",
    "UMG",
    { title: "Lungi Dance", album: "Chennai Express" },
  ],
  [
    "Kun Faya Kun (Live) | A.R. Rahman",
    "Think Music India",
    { title: "Kun Faya Kun", isLive: true },
  ],
  ["Saiyaara Title Song (Lyrical) | Faheem Abdullah", "YRF", { title: "Saiyaara Title Song" }],
];

describe("cleanTitle — English titles", () => {
  it.each(english)("%s  [%s]", (raw, channel, expected) => {
    expect(cleanTitle(raw, channel)).toMatchObject(expected);
  });
});

describe("cleanTitle — Hindi / Bollywood / Indian titles", () => {
  it.each(bollywood)("%s  [%s]", (raw, channel, expected) => {
    expect(cleanTitle(raw, channel)).toMatchObject(expected);
  });
});

describe("cleanTitle — invariants", () => {
  it("never sets an artist from a label channel", () => {
    for (const label of [
      "T-Series",
      "Sony Music India",
      "Zee Music Company",
      "YRF",
      "Warner Music India",
      "UMG",
    ]) {
      expect(cleanTitle("Some Song", label).artist).toBeUndefined();
    }
  });

  it("omits artist and album keys when unknown", () => {
    const r = cleanTitle("Hello");
    expect("artist" in r).toBe(false);
    expect("album" in r).toBe(false);
  });

  it("falls back to the raw title when everything is noise", () => {
    expect(cleanTitle("Official Music Video")).toMatchObject({
      title: "Official Music Video",
      confidence: "low",
    });
  });

  it("does not split on hyphens inside words", () => {
    expect(cleanTitle("Sachin-Jigar Medley").title).toBe("Sachin-Jigar Medley");
  });

  it("collapses whitespace and non-breaking spaces", () => {
    expect(cleanTitle("Coldplay\u00a0-\u00a0  Yellow   ").title).toBe("Yellow");
  });
});

describe("classifyChannel", () => {
  it("strips ' - Topic' and trusts it as artist", () => {
    expect(classifyChannel("Arijit Singh - Topic")).toEqual({
      kind: "topic",
      artist: "Arijit Singh",
    });
  });

  it("strips VEVO and splits camel case", () => {
    expect(classifyChannel("TaylorSwiftVEVO")).toEqual({ kind: "vevo", artist: "Taylor Swift" });
    expect(classifyChannel("Bon Jovi VEVO")).toEqual({ kind: "vevo", artist: "Bon Jovi" });
  });

  it("treats a VEVO channel of a label as a label", () => {
    expect(classifyChannel("SonyMusicIndiaVEVO").kind).toBe("label");
    expect(classifyChannel("VEVO").kind).toBe("label");
  });

  it("recognises label channels regardless of punctuation and case", () => {
    expect(classifyChannel("tseries")).toEqual({ kind: "label", titleOrder: "song-first" });
    expect(classifyChannel("T Series").kind).toBe("label");
    expect(classifyChannel("Universal Music India").kind).toBe("label");
    expect(classifyChannel("Warner Music India").kind).toBe("label");
  });

  it("returns none for missing channel", () => {
    expect(classifyChannel(undefined)).toEqual({ kind: "none" });
    expect(classifyChannel("   ")).toEqual({ kind: "none" });
  });

  it("strips an 'Official' suffix from artist channels", () => {
    expect(classifyChannel("Queen Official")).toEqual({ kind: "channel", artist: "Queen" });
  });
});

describe("labels", () => {
  it("lists all required label channels", () => {
    for (const name of [
      "T-Series",
      "Sony Music India",
      "Zee Music Company",
      "Saregama Music",
      "YRF",
      "Tips Official",
      "Speed Records",
      "Times Music",
      "Venus",
      "Eros Now Music",
      "Aditya Music",
      "Lahari Music",
      "Think Music India",
      "UMG",
      "Universal Music India",
      "Warner Music India",
    ]) {
      expect(isLabelChannel(name), name).toBe(true);
    }
  });

  it("does not flag artist channels", () => {
    expect(isLabelChannel("Arijit Singh")).toBe(false);
    expect(isLabelChannel("Ed Sheeran")).toBe(false);
  });
});

describe("primaryArtist", () => {
  it.each([
    ["Arijit Singh", "Arijit Singh"],
    ["Mark Ronson feat. Bruno Mars", "Mark Ronson"],
    ["Mark Ronson ft. Bruno Mars", "Mark Ronson"],
    ["Mark Ronson featuring Bruno Mars", "Mark Ronson"],
    ["Diljit Dosanjh x Sia", "Diljit Dosanjh"],
    ["Major Lazer & DJ Snake", "Major Lazer"],
    ["Lady Gaga, Bradley Cooper", "Lady Gaga"],
    ["Sachin-Jigar, Arijit Singh", "Sachin-Jigar"],
    ["Defeated Sanity", "Defeated Sanity"],
  ])("%s -> %s", (input, expected) => {
    expect(primaryArtist(input)).toBe(expected);
  });
});
