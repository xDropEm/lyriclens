import { describe, expect, it } from "vitest";
import { dominantScript, isMostlyLatin, romanizeText, scriptShares } from "./romanize.js";

describe("script detection", () => {
  it("detects the dominant script", () => {
    expect(dominantScript("Tum hi ho")).toBe("latin");
    expect(dominantScript("केसरिया तेरा इश्क़ है पिया")).toBe("devanagari");
    expect(dominantScript("دل دیوانہ ہے")).toBe("arabic");
    expect(dominantScript("ਤੇਰੇ ਨਾਲ")).toBe("gurmukhi");
    expect(dominantScript("123 !!")).toBe("none");
  });

  it("measures mixed text", () => {
    const shares = scriptShares("Love तुम");
    expect(shares.latin).toBeCloseTo(4 / 6, 5);
    expect(isMostlyLatin("Love you, मेरी जान", 0.8)).toBe(false);
    expect(isMostlyLatin("Oh oh oh, I love you so much ♪")).toBe(true);
    expect(isMostlyLatin("")).toBe(true);
  });
});

describe("romanizeText: Devanagari (Hindi)", () => {
  it.each([
    ["केसरिया", "Kesariya"],
    ["तेरा", "Tera"],
    ["इश्क़", "Ishq"],
    ["है", "Hai"],
    ["पिया", "Piya"],
    ["तुम", "Tum"],
    ["ही", "Hi"],
    ["हो", "Ho"],
    ["मैं", "Main"],
    ["प्यार", "Pyaar"],
    ["करना", "Karna"],
    ["समझना", "Samajhna"],
    ["दिल", "Dil"],
    ["ज़िंदगी", "Zindagi"],
    ["धड़कन", "Dhadkan"],
    ["संग", "Sang"],
    ["अंबर", "Ambar"],
    ["मोहब्बत", "Mohabbat"],
    ["सपना", "Sapna"],
    ["बरसात", "Barsaat"],
    ["जीना", "Jeena"],
    ["न", "Na"],
    ["आँखें", "Aankhein"],
    ["में", "Mein"],
    ["बहारें", "Bahaarein"],
  ])("%s → %s", (input, expected) => {
    expect(romanizeText(input)).toBe(expected);
  });

  it("romanizes a full line and capitalises only its first letter", () => {
    expect(romanizeText("केसरिया तेरा इश्क़ है पिया")).toBe("Kesariya tera ishq hai piya");
  });

  it("handles precomposed and decomposed nukta letters alike", () => {
    const precomposed = "\u095b\u093f\u0902\u0926\u0917\u0940"; // ज़ as one code point
    const decomposed = "\u091c\u093c\u093f\u0902\u0926\u0917\u0940"; // ज + nukta
    expect(romanizeText(precomposed)).toBe("Zindagi");
    expect(romanizeText(decomposed)).toBe("Zindagi");
  });

  it("keeps Latin words, numbers and punctuation in mixed lines", () => {
    expect(romanizeText("Baby, तुम ही हो!")).toBe("Baby, tum hi ho!");
    expect(romanizeText("दिल १२३।")).toBe("Dil 123.");
  });

  it("romanizes a real Devanagari lyric line from LRCLIB", () => {
    expect(romanizeText("किसी को नहीं सब कुछ हासिल कोई ना यहां")).toBe(
      "Kisi ko nahin sab kuchh haasil koi na yahan",
    );
  });

  it("romanizes each line of multi-line text", () => {
    expect(romanizeText("तुम ही हो\nदिल")).toBe("Tum hi ho\nDil");
  });
});

describe("romanizeText: Urdu is left as written", () => {
  it.each(["دل", "قصۂ غم میں تِرا نام نہ آنے دیں گے", "دل، رات۔ کیا؟ ۱۲"])("%s", (input) => {
    expect(romanizeText(input)).toBe(input);
  });

  it("converts only the Hindi words in a mixed Hindi/Urdu line", () => {
    expect(romanizeText("दिल دل")).toBe("Dil دل");
  });
});

describe("romanizeText: passthrough", () => {
  it("leaves English and empty text untouched", () => {
    expect(romanizeText("I'll be the static when you drift away")).toBe(
      "I'll be the static when you drift away",
    );
    expect(romanizeText("")).toBe("");
    expect(romanizeText("♪")).toBe("♪");
  });

  it("leaves scripts it does not handle unchanged", () => {
    expect(romanizeText("ਤੇਰੇ ਨਾਲ")).toBe("ਤੇਰੇ ਨਾਲ");
  });
});
