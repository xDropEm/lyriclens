/**
 * Romanization of lyrics into English (Latin) letters, in the casual "Roman Hindi" style
 * people use online ("kesariya tera ishq hai piya"), not academic transliteration.
 *
 * - Devanagari (Hindi): rule-based, fairly reliable. Inherent-vowel ("schwa") deletion
 *   follows the usual right-to-left heuristic with a few guards.
 * - Urdu (Arabic script) is deliberately NOT converted: Urdu leaves short vowels
 *   unwritten, so rule-based output is wrong too often ("qissa" → "qasa"). Urdu lyrics
 *   are shown as written; English letters for them come from human-written sources
 *   (romanized LRCLIB uploads, see findLyrics `preferLatin`).
 * Latin text and other scripts pass through unchanged.
 */

export type Script = "latin" | "devanagari" | "arabic" | "gurmukhi" | "other" | "none";

function scriptOfChar(cp: number): Script | null {
  if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) || (cp >= 0xc0 && cp <= 0x24f)) {
    return "latin";
  }
  if (cp >= 0x0900 && cp <= 0x097f) return "devanagari";
  if (
    (cp >= 0x0600 && cp <= 0x06ff) ||
    (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0xfb50 && cp <= 0xfdff) ||
    (cp >= 0xfe70 && cp <= 0xfeff)
  ) {
    return "arabic";
  }
  if (cp >= 0x0a00 && cp <= 0x0a7f) return "gurmukhi";
  return null;
}

/** Share of letters per script (0..1); only letters are counted. */
export function scriptShares(text: string): Partial<Record<Script, number>> {
  const counts: Partial<Record<Script, number>> = {};
  let total = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    // count letters only (not vowel signs / combining marks, digits or punctuation)
    if (!/\p{L}/u.test(ch)) continue;
    const s = scriptOfChar(cp) ?? "other";
    counts[s] = (counts[s] ?? 0) + 1;
    total++;
  }
  if (total === 0) return {};
  const shares: Partial<Record<Script, number>> = {};
  for (const [k, v] of Object.entries(counts) as [Script, number][]) shares[k] = v / total;
  return shares;
}

/** The script most letters are written in ("none" without letters). */
export function dominantScript(text: string): Script {
  let best: Script = "none";
  let bestShare = 0;
  for (const [k, v] of Object.entries(scriptShares(text)) as [Script, number][]) {
    if (v > bestShare) {
      best = k;
      bestShare = v;
    }
  }
  return best;
}

/** True when at least `threshold` of the letters are Latin (default 80 %). */
export function isMostlyLatin(text: string, threshold = 0.8): boolean {
  const shares = scriptShares(text);
  if (Object.keys(shares).length === 0) return true;
  return (shares.latin ?? 0) >= threshold;
}

// ---------------------------------------------------------------------------
// Devanagari

const DEV_CONSONANTS: Record<string, string> = {
  क: "k",
  ख: "kh",
  ग: "g",
  घ: "gh",
  ङ: "n",
  च: "ch",
  छ: "chh",
  ज: "j",
  झ: "jh",
  ञ: "n",
  ट: "t",
  ठ: "th",
  ड: "d",
  ढ: "dh",
  ण: "n",
  त: "t",
  थ: "th",
  द: "d",
  ध: "dh",
  न: "n",
  ऩ: "n",
  प: "p",
  फ: "ph",
  ब: "b",
  भ: "bh",
  म: "m",
  य: "y",
  र: "r",
  ऱ: "r",
  ल: "l",
  ळ: "l",
  व: "v",
  श: "sh",
  ष: "sh",
  स: "s",
  ह: "h",
  // precomposed nukta letters (U+0958–U+095F); NFC text usually has them decomposed
  "\u0958": "q",
  "\u0959": "kh",
  "\u095a": "gh",
  "\u095b": "z",
  "\u095c": "d",
  "\u095d": "dh",
  "\u095e": "f",
  "\u095f": "y",
};

/** Consonant + nukta (U+093C) written as two code points. */
const DEV_NUKTA: Record<string, string> = {
  क: "q",
  ख: "kh",
  ग: "gh",
  ज: "z",
  ड: "d",
  ढ: "dh",
  फ: "f",
  य: "y",
};

/** Independent vowels: [medial/initial form, word-final form]. */
const DEV_VOWELS: Record<string, [string, string]> = {
  अ: ["a", "a"],
  आ: ["aa", "aa"],
  इ: ["i", "i"],
  ई: ["ee", "i"],
  उ: ["u", "u"],
  ऊ: ["oo", "u"],
  ऋ: ["ri", "ri"],
  ए: ["e", "e"],
  ऐ: ["ai", "ai"],
  ओ: ["o", "o"],
  औ: ["au", "au"],
  ऍ: ["e", "e"],
  ऑ: ["o", "o"],
};

/** Vowel signs (matras): [medial form, word-final form]. */
const DEV_MATRAS: Record<string, [string, string]> = {
  "ा": ["aa", "a"],
  "ि": ["i", "i"],
  "ी": ["ee", "i"],
  "ु": ["u", "u"],
  "ू": ["oo", "u"],
  "ृ": ["ri", "ri"],
  "े": ["e", "e"],
  "ै": ["ai", "ai"],
  "ो": ["o", "o"],
  "ौ": ["au", "au"],
  "ॅ": ["e", "e"],
  "ॉ": ["o", "o"],
};

const VIRAMA = "्";
const NUKTA = "़";
const ANUSVARA = "ं";
const CHANDRABINDU = "ँ";
const VISARGA = "ः";
const LABIALS = new Set(["p", "ph", "b", "bh", "m"]);

interface DevUnit {
  /** Romanized consonant ("" for an independent vowel). */
  cons: string;
  /** Vowel: null = inherent schwa (maybe deleted), "" = virama (none), else the vowel. */
  vowel: [string, string] | null | "";
  nasal: boolean;
  visarga: boolean;
}

function parseDevanagariWord(word: string): DevUnit[] {
  const chars = [...word];
  const units: DevUnit[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i] ?? "";
    const last = units[units.length - 1];
    if (ch === NUKTA) {
      // nukta after a plain consonant: look the base up again
      continue;
    }
    const next = chars[i + 1];
    if (DEV_CONSONANTS[ch] !== undefined) {
      const cons = next === NUKTA ? (DEV_NUKTA[ch] ?? DEV_CONSONANTS[ch]) : DEV_CONSONANTS[ch];
      units.push({ cons: cons ?? "", vowel: null, nasal: false, visarga: false });
    } else if (DEV_VOWELS[ch] !== undefined) {
      units.push({ cons: "", vowel: DEV_VOWELS[ch], nasal: false, visarga: false });
    } else if (DEV_MATRAS[ch] !== undefined && last && last.cons !== "") {
      last.vowel = DEV_MATRAS[ch];
    } else if (ch === VIRAMA && last) {
      last.vowel = "";
    } else if ((ch === ANUSVARA || ch === CHANDRABINDU) && last) {
      last.nasal = true;
    } else if (ch === VISARGA && last) {
      last.visarga = true;
    }
    // other marks are ignored
  }
  return units;
}

function hasVowel(u: DevUnit, deleted: boolean): boolean {
  if (u.vowel === "") return false;
  if (u.vowel === null) return !deleted;
  return true;
}

/** Decides which inherent schwas are silent (Hindi schwa deletion, right to left). */
function schwaDeletions(units: DevUnit[]): boolean[] {
  const n = units.length;
  const deleted = new Array<boolean>(n).fill(false);
  const last = units[n - 1];
  // word-final schwa is silent, except in one-letter words (न "na", क "ka")
  if (n > 1 && last && last.vowel === null && !last.nasal) deleted[n - 1] = true;

  for (let i = n - 2; i >= 1; i--) {
    const u = units[i];
    const prev = units[i - 1];
    const next = units[i + 1];
    if (!u || !prev || !next || u.vowel !== null || u.cons === "" || u.nasal) continue;
    if (!hasVowel(prev, deleted[i - 1] ?? false)) continue;
    if (!hasVowel(next, deleted[i + 1] ?? false) || next.cons === "") continue;
    // would create a 3-consonant cluster (e.g. ज़िंदगी "zindagi", not "zindgi")
    if (prev.nasal) continue;
    // keep "-riya / -siya" endings: केसरिया "kesariya", रसिया "rasiya"
    const after = units[i + 2];
    if (next.vowel !== null && next.vowel !== "" && next.vowel[0] === "i" && after?.cons === "y") {
      continue;
    }
    deleted[i] = true;
    i--; // never delete two schwas in a row
  }
  return deleted;
}

function romanizeDevanagariWord(word: string): string {
  const units = parseDevanagariWord(word);
  const deleted = schwaDeletions(units);
  let out = "";
  units.forEach((u, i) => {
    const isLast = i === units.length - 1;
    out += u.cons;
    if (u.vowel === null) {
      if (!deleted[i]) out += "a";
    } else if (u.vowel !== "") {
      out += isLast ? u.vowel[1] : u.vowel[0];
    }
    if (u.nasal) {
      const nextCons = units[i + 1]?.cons ?? "";
      // nasal "e" at the end of a word is written "-ein": में "mein", आँखें "aankhein"
      if (isLast && u.vowel !== null && u.vowel !== "" && u.vowel[1] === "e")
        out = out.slice(0, -1) + "ei";
      out += LABIALS.has(nextCons) ? "m" : "n";
    }
    if (u.visarga) out += "h";
  });
  return out;
}

const DEV_DIGITS = "०१२३४५६७८९";
const DEV_PUNCT: Record<string, string> = { "।": ".", "॥": "." };

// ---------------------------------------------------------------------------

function capitalizeFirst(s: string): string {
  const i = s.search(/\p{L}/u);
  if (i < 0) return s;
  return s.slice(0, i) + s.charAt(i).toUpperCase() + s.slice(i + 1);
}

// letters and signs only: digits (U+0966-096F) are mapped separately
const DEV_WORD = /[\u0900-\u0963\u0970-\u097f]+/g;

/**
 * Romanizes Devanagari (Hindi) words in one line or text; Latin words, numbers,
 * punctuation and every other script (including Urdu) are kept as they are. The first
 * letter of every line is capitalised when anything was romanized.
 */
export function romanizeText(text: string): string {
  let changed = false;
  let out = text.replace(DEV_WORD, (w) => {
    changed = true;
    return romanizeDevanagariWord(w);
  });
  if (!changed) return text;
  out = [...out]
    .map((ch) => {
      const dev = DEV_DIGITS.indexOf(ch);
      if (dev >= 0) return String(dev);
      return DEV_PUNCT[ch] ?? ch;
    })
    .join("");
  return out
    .split("\n")
    .map((line) => capitalizeFirst(line))
    .join("\n");
}
