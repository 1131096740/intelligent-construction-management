export interface OpenTypeTableRecord {
  tag: string;
  offset: number;
  length: number;
}

export interface OpenTypeCmap {
  readonly format: 4 | 12;
  getGlyphId(codePoint: number): number;
  hasGlyph(codePoint: number): boolean;
}

const SFNT_TRUETYPE = 0x00010000;
const SFNT_OTTO = 0x4f54544f; // "OTTO"
const SFNT_TRUE = 0x74727565; // "true"
const SFNT_TYP1 = 0x74797031; // "typ1"
const TTC_TAG = 0x74746366; // "ttcf"

function toDataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function readAsciiTag(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

function isSupportedSfntVersion(version: number): boolean {
  return (
    version === SFNT_TRUETYPE ||
    version === SFNT_OTTO ||
    version === SFNT_TRUE ||
    version === SFNT_TYP1
  );
}

/**
 * Parses an OpenType / TrueType (or TTC collection) SFNT table directory.
 * All returned table offsets are byte offsets from the beginning of `fontBytes`.
 */
export function parseOpenTypeTableDirectory(
  fontBytes: Uint8Array,
  collectionIndex = 0
): Map<string, OpenTypeTableRecord> {
  if (!(fontBytes instanceof Uint8Array) || fontBytes.byteLength < 12) {
    throw new Error("字体文件无效：数据长度不足");
  }
  const view = toDataView(fontBytes);
  const magic = view.getUint32(0, false);

  let sfntOffset = 0;
  if (magic === TTC_TAG) {
    if (fontBytes.byteLength < 16) {
      throw new Error("字体集合文件头无效");
    }
    const numFonts = view.getUint32(8, false);
    if (
      numFonts === 0 ||
      !Number.isInteger(collectionIndex) ||
      collectionIndex < 0 ||
      collectionIndex >= numFonts ||
      12 + numFonts * 4 > fontBytes.byteLength
    ) {
      throw new Error("字体集合索引无效");
    }
    sfntOffset = view.getUint32(12 + collectionIndex * 4, false);
  }

  if (sfntOffset + 12 > fontBytes.byteLength) {
    throw new Error("字体文件头偏移越界");
  }
  const sfntVersion = view.getUint32(sfntOffset, false);
  if (!isSupportedSfntVersion(sfntVersion)) {
    throw new Error(`不支持的字体格式版本：0x${sfntVersion.toString(16)}`);
  }

  const numTables = view.getUint16(sfntOffset + 4, false);
  const directoryEnd = sfntOffset + 12 + numTables * 16;
  if (numTables === 0 || directoryEnd > fontBytes.byteLength) {
    throw new Error("字体表目录范围越界");
  }

  const tables = new Map<string, OpenTypeTableRecord>();
  for (let index = 0; index < numTables; index += 1) {
    const recordOffset = sfntOffset + 12 + index * 16;
    const tag = readAsciiTag(fontBytes, recordOffset);
    const offset = view.getUint32(recordOffset + 8, false);
    const length = view.getUint32(recordOffset + 12, false);
    if (offset > fontBytes.byteLength || offset + length > fontBytes.byteLength) {
      throw new Error(`字体数据表越界：${tag}`);
    }
    tables.set(tag, { tag, offset, length });
  }
  return tables;
}

function subtablePriority(platformId: number, encodingId: number, format: number): number | null {
  if (format === 12) {
    if (platformId === 3 && encodingId === 10) return 1;
    if (platformId === 0 && encodingId === 4) return 2;
    return 3;
  }
  if (format === 4) {
    if (platformId === 3 && encodingId === 1) return 4;
    if (platformId === 0 && encodingId === 3) return 5;
    if (platformId === 0) return 6;
    return 7;
  }
  return null;
}

function parseFormat12Subtable(
  view: DataView,
  subtableOffset: number,
  byteLength: number
): OpenTypeCmap {
  if (subtableOffset + 16 > byteLength) {
    throw new Error("字形映射表 Format 12 表头无效");
  }
  const numGroups = view.getUint32(subtableOffset + 12, false);
  const groupsStart = subtableOffset + 16;
  if (groupsStart + numGroups * 12 > byteLength) {
    throw new Error("字形映射表 Format 12 分组越界");
  }

  const startCodes = new Uint32Array(numGroups);
  const endCodes = new Uint32Array(numGroups);
  const startGlyphIds = new Uint32Array(numGroups);
  for (let index = 0; index < numGroups; index += 1) {
    const groupOffset = groupsStart + index * 12;
    startCodes[index] = view.getUint32(groupOffset, false);
    endCodes[index] = view.getUint32(groupOffset + 4, false);
    startGlyphIds[index] = view.getUint32(groupOffset + 8, false);
  }

  const getGlyphId = (codePoint: number): number => {
    if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
      return 0;
    }
    let low = 0;
    let high = numGroups - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      if (codePoint < startCodes[mid]) {
        high = mid - 1;
      } else if (codePoint > endCodes[mid]) {
        low = mid + 1;
      } else {
        return startGlyphIds[mid] + (codePoint - startCodes[mid]);
      }
    }
    return 0;
  };

  return {
    format: 12,
    getGlyphId,
    hasGlyph: (codePoint: number) => getGlyphId(codePoint) !== 0
  };
}

function parseFormat4Subtable(
  view: DataView,
  subtableOffset: number,
  byteLength: number
): OpenTypeCmap {
  if (subtableOffset + 14 > byteLength) {
    throw new Error("字形映射表 Format 4 表头无效");
  }
  const length = view.getUint16(subtableOffset + 2, false);
  if (length < 16 || subtableOffset + length > byteLength) {
    throw new Error("字形映射表 Format 4 长度越界");
  }
  const segCountX2 = view.getUint16(subtableOffset + 6, false);
  if (segCountX2 === 0 || (segCountX2 & 1) !== 0) {
    throw new Error("字形映射表 Format 4 分段计数无效");
  }
  const segCount = segCountX2 >>> 1;
  const endCodeOffset = subtableOffset + 14;
  const startCodeOffset = endCodeOffset + segCountX2 + 2;
  const idDeltaOffset = startCodeOffset + segCountX2;
  const idRangeOffsetBase = idDeltaOffset + segCountX2;
  const subtableEnd = subtableOffset + length;
  if (idRangeOffsetBase + segCountX2 > subtableEnd) {
    throw new Error("字形映射表 Format 4 分段数组越界");
  }

  const endCodes = new Uint16Array(segCount);
  const startCodes = new Uint16Array(segCount);
  const idDeltas = new Int16Array(segCount);
  const idRangeOffsets = new Uint16Array(segCount);
  for (let index = 0; index < segCount; index += 1) {
    const delta = index * 2;
    endCodes[index] = view.getUint16(endCodeOffset + delta, false);
    startCodes[index] = view.getUint16(startCodeOffset + delta, false);
    idDeltas[index] = view.getInt16(idDeltaOffset + delta, false);
    idRangeOffsets[index] = view.getUint16(idRangeOffsetBase + delta, false);
  }

  const getGlyphId = (codePoint: number): number => {
    if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0xffff) {
      return 0;
    }
    let low = 0;
    let high = segCount - 1;
    let segIndex = -1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      if (codePoint <= endCodes[mid]) {
        segIndex = mid;
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }
    if (segIndex < 0 || codePoint < startCodes[segIndex]) {
      return 0;
    }
    const rangeOffset = idRangeOffsets[segIndex];
    if (rangeOffset === 0) {
      return (codePoint + idDeltas[segIndex]) & 0xffff;
    }
    const glyphIdAddress =
      idRangeOffsetBase + segIndex * 2 + rangeOffset + (codePoint - startCodes[segIndex]) * 2;
    if (glyphIdAddress + 2 > subtableEnd) {
      return 0;
    }
    const glyphId = view.getUint16(glyphIdAddress, false);
    if (glyphId === 0) {
      return 0;
    }
    return (glyphId + idDeltas[segIndex]) & 0xffff;
  };

  return {
    format: 4,
    getGlyphId,
    hasGlyph: (codePoint: number) => getGlyphId(codePoint) !== 0
  };
}

/**
 * Parses the OpenType `cmap` table with Unicode subtable priority:
 * Format 12 `(3,10) / (0,4)` (full UCS-4 including CJK Extension B) first,
 * then Format 4 `(3,1) / (0,3)` (BMP).
 */
export function parseOpenTypeCmap(fontBytes: Uint8Array, collectionIndex = 0): OpenTypeCmap {
  const tables = parseOpenTypeTableDirectory(fontBytes, collectionIndex);
  const cmapRecord = tables.get("cmap");
  if (!cmapRecord || cmapRecord.length < 4) {
    throw new Error("字体缺少有效的字形映射表");
  }
  const view = toDataView(fontBytes);
  const cmapOffset = cmapRecord.offset;
  const numTables = view.getUint16(cmapOffset + 2, false);
  if (4 + numTables * 8 > cmapRecord.length) {
    throw new Error("字体字形映射表编码记录越界");
  }

  let bestRank = Number.POSITIVE_INFINITY;
  let bestFormat: 4 | 12 | null = null;
  let bestSubtableOffset = -1;

  for (let index = 0; index < numTables; index += 1) {
    const recordOffset = cmapOffset + 4 + index * 8;
    const platformId = view.getUint16(recordOffset, false);
    const encodingId = view.getUint16(recordOffset + 2, false);
    const relOffset = view.getUint32(recordOffset + 4, false);
    const subtableOffset = cmapOffset + relOffset;
    if (subtableOffset + 2 > fontBytes.byteLength) {
      continue;
    }
    const format = view.getUint16(subtableOffset, false);
    const rank = subtablePriority(platformId, encodingId, format);
    if (rank !== null && rank < bestRank) {
      bestRank = rank;
      bestFormat = format as 4 | 12;
      bestSubtableOffset = subtableOffset;
    }
  }

  if (bestFormat === 12) {
    return parseFormat12Subtable(view, bestSubtableOffset, fontBytes.byteLength);
  }
  if (bestFormat === 4) {
    return parseFormat4Subtable(view, bestSubtableOffset, fontBytes.byteLength);
  }
  throw new Error("字体未包含受支持的 Unicode 字形映射子表");
}
