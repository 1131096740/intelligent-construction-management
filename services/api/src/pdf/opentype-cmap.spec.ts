import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseOpenTypeCmap, parseOpenTypeTableDirectory } from "./opentype-cmap";

const NOTO_FONT_PATH = join(__dirname, "../../assets/fonts/NotoSansSC-Regular.otf");

function buildSfntWithCmap(
  subtables: Array<{ platformId: number; encodingId: number; payload: Buffer }>,
  sfntVersion = 0x00010000
): Buffer {
  const headerSize = 12;
  const tableDirSize = 16;
  const cmapOffset = headerSize + tableDirSize;
  const encodingRecordsSize = 4 + subtables.length * 8;
  let relOffset = encodingRecordsSize;
  const cmapChunks: Buffer[] = [];
  const cmapHeader = Buffer.alloc(encodingRecordsSize);
  cmapHeader.writeUInt16BE(0, 0);
  cmapHeader.writeUInt16BE(subtables.length, 2);
  subtables.forEach((sub, index) => {
    const rec = 4 + index * 8;
    cmapHeader.writeUInt16BE(sub.platformId, rec);
    cmapHeader.writeUInt16BE(sub.encodingId, rec + 2);
    cmapHeader.writeUInt32BE(relOffset, rec + 4);
    relOffset += sub.payload.length;
    cmapChunks.push(sub.payload);
  });
  const cmapTable = Buffer.concat([cmapHeader, ...cmapChunks]);

  const sfnt = Buffer.alloc(cmapOffset + cmapTable.length);
  sfnt.writeUInt32BE(sfntVersion, 0);
  sfnt.writeUInt16BE(1, 4); // numTables
  sfnt.write("cmap", 12, "ascii");
  sfnt.writeUInt32BE(0, 16); // checksum
  sfnt.writeUInt32BE(cmapOffset, 20);
  sfnt.writeUInt32BE(cmapTable.length, 24);
  cmapTable.copy(sfnt, cmapOffset);
  return sfnt;
}

function buildFormat4Subtable(): Buffer {
  // Segments:
  // 0: 0x0041..0x005A ('A'..'Z') using idDelta = +10 (idRangeOffset = 0) -> 'A' = 75
  // 1: 0x4E00..0x4E02 using idRangeOffset into glyphIdArray [500, 0, 502], idDelta = 0
  // 2: 0xFFFF..0xFFFF sentinel
  const segCount = 3;
  const segCountX2 = segCount * 2;
  const glyphIdArray = [500, 0, 502];
  const length = 16 + segCount * 8 + glyphIdArray.length * 2;
  const buf = Buffer.alloc(length);
  buf.writeUInt16BE(4, 0);
  buf.writeUInt16BE(length, 2);
  buf.writeUInt16BE(0, 4);
  buf.writeUInt16BE(segCountX2, 6);

  const endCodeOff = 14;
  const startCodeOff = endCodeOff + segCountX2 + 2;
  const idDeltaOff = startCodeOff + segCountX2;
  const idRangeOffsetOff = idDeltaOff + segCountX2;
  const glyphArrayOff = idRangeOffsetOff + segCountX2;

  const endCodes = [0x005a, 0x4e02, 0xffff];
  const startCodes = [0x0041, 0x4e00, 0xffff];
  const idDeltas = [10, 0, 1];
  // For segment 1, distance from idRangeOffset[1] to glyphArray[0] is (segCount - 1) * 2 = 4 bytes.
  const idRangeOffsets = [0, (segCount - 1) * 2, 0];

  for (let i = 0; i < segCount; i += 1) {
    buf.writeUInt16BE(endCodes[i], endCodeOff + i * 2);
    buf.writeUInt16BE(startCodes[i], startCodeOff + i * 2);
    buf.writeInt16BE(idDeltas[i], idDeltaOff + i * 2);
    buf.writeUInt16BE(idRangeOffsets[i], idRangeOffsetOff + i * 2);
  }
  glyphIdArray.forEach((gid, i) => buf.writeUInt16BE(gid, glyphArrayOff + i * 2));
  return buf;
}

function buildFormat12Subtable(groups: Array<[number, number, number]>): Buffer {
  const length = 16 + groups.length * 12;
  const buf = Buffer.alloc(length);
  buf.writeUInt16BE(12, 0);
  buf.writeUInt16BE(0, 2);
  buf.writeUInt32BE(length, 4);
  buf.writeUInt32BE(0, 8);
  buf.writeUInt32BE(groups.length, 12);
  groups.forEach(([start, end, startGid], idx) => {
    const off = 16 + idx * 12;
    buf.writeUInt32BE(start, off);
    buf.writeUInt32BE(end, off + 4);
    buf.writeUInt32BE(startGid, off + 8);
  });
  return buf;
}

describe("opentype-cmap", () => {
  const notoBytes = readFileSync(NOTO_FONT_PATH);

  it("parses NotoSansSC-Regular.otf using format 12 and resolves CJK, ASCII, punctuation, and missing glyphs", () => {
    const tables = parseOpenTypeTableDirectory(notoBytes);
    expect(tables.has("cmap")).toBe(true);
    expect(tables.has("CFF ")).toBe(true);
    expect(tables.has("hmtx")).toBe(true);

    const cmap = parseOpenTypeCmap(notoBytes);
    expect(cmap.format).toBe(12);

    for (const ch of Array.from("建工智管合同结算付款·-:：（）0123456789ABCDEFabcdef ")) {
      const cp = ch.codePointAt(0)!;
      expect(cmap.hasGlyph(cp)).toBe(true);
      expect(cmap.getGlyphId(cp)).toBeGreaterThan(0);
    }

    // NotoSansSC-Regular.otf does not contain CJK Extension B 𠮷 or emoji 😀
    expect(cmap.hasGlyph("𠮷".codePointAt(0)!)).toBe(false);
    expect(cmap.getGlyphId("𠮷".codePointAt(0)!)).toBe(0);
    expect(cmap.hasGlyph("😀".codePointAt(0)!)).toBe(false);

    // Invalid code points return 0 / false safely
    expect(cmap.hasGlyph(-1)).toBe(false);
    expect(cmap.hasGlyph(0x110000)).toBe(false);
    expect(cmap.hasGlyph(Number.NaN)).toBe(false);
  });

  it("parses cmap format 4 with both idDelta and idRangeOffset glyphIdArray lookup", () => {
    const sfnt = buildSfntWithCmap([
      { platformId: 3, encodingId: 1, payload: buildFormat4Subtable() }
    ]);
    const cmap = parseOpenTypeCmap(sfnt);
    expect(cmap.format).toBe(4);

    // Delta segment 'A'..'Z'
    expect(cmap.getGlyphId(0x0041)).toBe(0x0041 + 10);
    expect(cmap.getGlyphId(0x005a)).toBe(0x005a + 10);
    expect(cmap.hasGlyph(0x0040)).toBe(false);
    expect(cmap.hasGlyph(0x005b)).toBe(false);

    // idRangeOffset glyphIdArray segment 0x4E00..0x4E02 -> [500, 0, 502]
    expect(cmap.getGlyphId(0x4e00)).toBe(500);
    expect(cmap.hasGlyph(0x4e00)).toBe(true);
    expect(cmap.getGlyphId(0x4e01)).toBe(0);
    expect(cmap.hasGlyph(0x4e01)).toBe(false);
    expect(cmap.getGlyphId(0x4e02)).toBe(502);

    // Astral plane code points return 0 on format 4
    expect(cmap.getGlyphId(0x20bb7)).toBe(0);
  });

  it("prioritizes format 12 (3,10)/(0,4) over format 4 (3,1) and supports CJK Extension B", () => {
    const fmt4 = buildFormat4Subtable();
    const fmt12 = buildFormat12Subtable([
      [0x0041, 0x005a, 100],
      [0x20bb7, 0x20bb9, 40000] // 𠮷 and neighbors in CJK Extension B
    ]);
    const sfnt = buildSfntWithCmap([
      { platformId: 3, encodingId: 1, payload: fmt4 },
      { platformId: 3, encodingId: 10, payload: fmt12 }
    ]);
    const cmap = parseOpenTypeCmap(sfnt);
    expect(cmap.format).toBe(12);
    expect(cmap.getGlyphId(0x0041)).toBe(100);
    expect(cmap.getGlyphId(0x20bb7)).toBe(40000);
    expect(cmap.getGlyphId(0x20bb8)).toBe(40001);
    expect(cmap.hasGlyph(0x20bb7)).toBe(true);
    expect(cmap.hasGlyph(0x20bba)).toBe(false);
  });

  it("supports TrueType Collection (ttcf) containers and sub-slice Buffers with non-zero byteOffset", () => {
    const innerSfnt = buildSfntWithCmap([
      { platformId: 0, encodingId: 4, payload: buildFormat12Subtable([[0x4e00, 0x4e05, 200]]) }
    ]);
    // Wrap innerSfnt inside a TTC header (16 bytes) and shift table offsets by 16
    const ttcHeaderSize = 16;
    const ttc = Buffer.alloc(ttcHeaderSize + innerSfnt.length);
    ttc.write("ttcf", 0, "ascii");
    ttc.writeUInt16BE(1, 4); // major
    ttc.writeUInt16BE(0, 6); // minor
    ttc.writeUInt32BE(1, 8); // numFonts
    ttc.writeUInt32BE(ttcHeaderSize, 12); // offset to font 0
    innerSfnt.copy(ttc, ttcHeaderSize);
    // In TTC files, table offsets inside SFNT records are relative to start of TTC file
    const origCmapOffset = innerSfnt.readUInt32BE(20);
    ttc.writeUInt32BE(origCmapOffset + ttcHeaderSize, ttcHeaderSize + 20);

    // Also wrap inside a larger buffer with non-zero byteOffset to verify DataView handling
    const padded = Buffer.concat([Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]), ttc]);
    const slice = padded.subarray(4);

    const cmap = parseOpenTypeCmap(slice);
    expect(cmap.format).toBe(12);
    expect(cmap.getGlyphId(0x4e00)).toBe(200);
    expect(cmap.getGlyphId(0x4e05)).toBe(205);
  });

  it("fails closed on invalid, truncated, or unsupported font buffers", () => {
    expect(() => parseOpenTypeCmap(Buffer.alloc(0))).toThrow();
    expect(() => parseOpenTypeCmap(Buffer.from("not a font"))).toThrow();
    expect(() => parseOpenTypeCmap(Buffer.from("OTTO\x00\x01\x00\x00\x00\x00\x00\x00"))).toThrow();
    expect(() => parseOpenTypeCmap(Buffer.from("ttcf\x00\x01\x00\x00\x00\x00\x00\x00"))).toThrow();
  });
});
