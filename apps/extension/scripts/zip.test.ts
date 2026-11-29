import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createZip } from "./zip";

/** Reads a zip back through its central directory (enough to verify our writer). */
function readZip(zip: Buffer): Map<string, Buffer> {
  const eocd = zip.length - 22;
  expect(zip.readUInt32LE(eocd)).toBe(0x06054b50);
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(p)).toBe(0x02014b50);
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    const localNameLen = zip.readUInt16LE(local + 26);
    const start = local + 30 + localNameLen;
    const body = zip.subarray(start, start + size);
    out.set(name, method === 8 ? inflateRawSync(body) : Buffer.from(body));
    p += 46 + nameLen;
  }
  return out;
}

describe("createZip", () => {
  it("round-trips deflated and stored entries", () => {
    const text = Buffer.from('{"manifest_version":3}'.repeat(50));
    const tiny = Buffer.from("x");
    const zip = createZip([
      { name: "manifest.json", data: text },
      { name: "icons/16x16.png", data: tiny },
    ]);
    const files = readZip(zip);
    expect([...files.keys()]).toEqual(["manifest.json", "icons/16x16.png"]);
    expect(files.get("manifest.json")?.equals(text)).toBe(true);
    expect(files.get("icons/16x16.png")?.equals(tiny)).toBe(true);
  });

  it("is reproducible", () => {
    const entries = [{ name: "a.txt", data: Buffer.from("hello hello hello") }];
    expect(createZip(entries).equals(createZip(entries))).toBe(true);
  });

  it("refuses unsafe entry names", () => {
    for (const name of ["", "/abs", "a\\b", "../up", "a/../b"]) {
      expect(() => createZip([{ name, data: Buffer.from("") }])).toThrow(/invalid zip entry/);
    }
  });

  it("an empty archive is just the end record", () => {
    expect(createZip([]).length).toBe(22);
  });
});
