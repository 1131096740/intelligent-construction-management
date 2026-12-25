import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDict, PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import {
  parseOpenTypeCmap,
  parseOpenTypeTableDirectory,
  type OpenTypeCmap
} from "./opentype-cmap";

export type PathCommand =
  | { readonly type: "M"; readonly x: number; readonly y: number }
  | { readonly type: "L"; readonly x: number; readonly y: number }
  | {
      readonly type: "C";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly x3: number;
      readonly y3: number;
    }
  | { readonly type: "Z" };

export interface GlyphBoundingBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface GlyphOutline {
  readonly glyphId: number;
  readonly advanceWidth: number;
  readonly commands: readonly PathCommand[];
  readonly pdfPathOps: string;
  readonly bbox: GlyphBoundingBox | null;
}

interface CffSubrSet {
  readonly items: readonly Uint8Array[];
  readonly bias: number;
}

type FdSelectResolver = (glyphId: number) => number;

export interface ParsedCffOpenTypeFont {
  readonly unitsPerEm: number;
  readonly ascender: number;
  readonly descender: number;
  readonly lineGap: number;
  readonly numGlyphs: number;
  readonly cmap: OpenTypeCmap;
  getAdvanceWidth(glyphId: number): number;
  getGlyphOutline(glyphId: number): GlyphOutline;
}

export interface CjkTextLayoutOptions {
  readonly width?: number;
  readonly lineBreak?: boolean;
  readonly ellipsis?: boolean;
}

export interface CjkOverlayTextItem {
  readonly text: string;
  /** Left edge in PDFKit-style top-down points. */
  readonly x: number;
  /** Top edge in PDFKit-style top-down points. */
  readonly y: number;
  readonly fontSize: number;
  /** Optional text box width for alignment, wrapping, or ellipsis. */
  readonly width?: number;
  /** Optional text box height; lines beyond this height are clipped. */
  readonly height?: number;
  readonly align?: "left" | "center" | "right";
  /** Hex color string like `#4e5969` or `#000000`. Defaults to `#000000`. */
  readonly color?: string;
  /** Fill opacity in `[0, 1]`. Defaults to `1`. */
  readonly opacity?: number;
  /** Clockwise rotation in degrees in top-down space (matching PDFKit `rotate(deg, { origin })`). */
  readonly rotateDegrees?: number;
  /** Rotation origin `[x, yTop]` in top-down page coordinates. */
  readonly rotateOrigin?: readonly [number, number];
  /** Defaults to `true`. Set `false` for single-line rendering. */
  readonly lineBreak?: boolean;
  /** When `lineBreak: false` and `width` is set, truncates with `…`. */
  readonly ellipsis?: boolean;
}

export interface CjkOverlayPageSpec {
  readonly width: number;
  readonly height: number;
  readonly items: readonly CjkOverlayTextItem[];
}

export interface CjkOverlayBuildOptions {
  readonly font?: ParsedCffOpenTypeFont;
  /** Optional fixed CreationDate/ModDate for byte-deterministic overlay PDFs. */
  readonly metadataDate?: Date;
}

const DEFAULT_FONT_PATH = resolve(__dirname, "../../assets/fonts/NotoSansSC-Regular.otf");
const MAX_SUBR_CALL_DEPTH = 64;

let cachedDefaultFont: ParsedCffOpenTypeFont | null = null;

function toDataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function subrBias(count: number): number {
  if (count < 1240) return 107;
  if (count < 33900) return 1131;
  return 32768;
}

function readBigEndianUint(bytes: Uint8Array, pos: number, size: number): number {
  let value = 0;
  for (let index = 0; index < size; index += 1) {
    value = value * 256 + bytes[pos + index];
  }
  return value;
}

function parseCffIndex(cff: Uint8Array, offset: number): { items: Uint8Array[]; end: number } {
  if (offset + 2 > cff.byteLength) {
    throw new Error("字体 CFF 索引表头无效");
  }
  const view = toDataView(cff);
  const count = view.getUint16(offset, false);
  if (count === 0) {
    return { items: [], end: offset + 2 };
  }
  if (offset + 3 > cff.byteLength) {
    throw new Error("字体 CFF 索引偏移宽度无效");
  }
  const offSize = cff[offset + 2];
  if (offSize < 1 || offSize > 4) {
    throw new Error(`字体 CFF 索引偏移宽度不受支持：${offSize}`);
  }
  const offsetsStart = offset + 3;
  const offsetsEnd = offsetsStart + (count + 1) * offSize;
  if (offsetsEnd > cff.byteLength) {
    throw new Error("字体 CFF 索引偏移表越界");
  }
  const dataBase = offsetsEnd - 1;
  const items: Uint8Array[] = new Array(count);
  let prevOffset = readBigEndianUint(cff, offsetsStart, offSize);
  for (let index = 0; index < count; index += 1) {
    const nextOffset = readBigEndianUint(cff, offsetsStart + (index + 1) * offSize, offSize);
    const start = dataBase + prevOffset;
    const end = dataBase + nextOffset;
    if (nextOffset < prevOffset || end > cff.byteLength) {
      throw new Error("字体 CFF 索引条目范围越界");
    }
    items[index] = cff.subarray(start, end);
    prevOffset = nextOffset;
  }
  return { items, end: dataBase + prevOffset };
}

function parseCffDict(data: Uint8Array): Map<number, number[]> {
  const dict = new Map<number, number[]>();
  const view = toDataView(data);
  const stack: number[] = [];
  let pos = 0;
  while (pos < data.byteLength) {
    const b0 = data[pos++];
    if (b0 <= 21) {
      const op = b0 === 12 ? 1200 + data[pos++] : b0;
      dict.set(op, stack.splice(0));
    } else if (b0 === 28) {
      stack.push(view.getInt16(pos, false));
      pos += 2;
    } else if (b0 === 29) {
      stack.push(view.getInt32(pos, false));
      pos += 4;
    } else if (b0 === 30) {
      let realStr = "";
      let done = false;
      while (pos < data.byteLength && !done) {
        const byte = data[pos++];
        for (const nibble of [byte >>> 4, byte & 0x0f]) {
          if (nibble <= 9) realStr += String(nibble);
          else if (nibble === 0x0a) realStr += ".";
          else if (nibble === 0x0b) realStr += "E";
          else if (nibble === 0x0c) realStr += "E-";
          else if (nibble === 0x0e) realStr += "-";
          else if (nibble === 0x0f) {
            done = true;
            break;
          }
        }
      }
      stack.push(Number.parseFloat(realStr));
    } else if (b0 >= 32 && b0 <= 246) {
      stack.push(b0 - 139);
    } else if (b0 >= 247 && b0 <= 250) {
      stack.push((b0 - 247) * 256 + data[pos++] + 108);
    } else if (b0 >= 251 && b0 <= 254) {
      stack.push(-(b0 - 251) * 256 - data[pos++] - 108);
    } else {
      throw new Error(`字体 CFF 字典操作数字节无效：${b0}`);
    }
  }
  return dict;
}

function parseFdSelect(cff: Uint8Array, offset: number, numGlyphs: number): FdSelectResolver {
  const view = toDataView(cff);
  const format = cff[offset];
  if (format === 0) {
    if (offset + 1 + numGlyphs > cff.byteLength) {
      throw new Error("字体 CFF FDSelect 格式 0 越界");
    }
    return (glyphId: number) => (glyphId >= 0 && glyphId < numGlyphs ? cff[offset + 1 + glyphId] : 0);
  }
  if (format === 3) {
    const nRanges = view.getUint16(offset + 1, false);
    const sentinelOffset = offset + 3 + nRanges * 3;
    if (sentinelOffset + 2 > cff.byteLength) {
      throw new Error("字体 CFF FDSelect 格式 3 越界");
    }
    const firsts = new Uint16Array(nRanges);
    const fds = new Uint8Array(nRanges);
    for (let index = 0; index < nRanges; index += 1) {
      const entryOffset = offset + 3 + index * 3;
      firsts[index] = view.getUint16(entryOffset, false);
      fds[index] = cff[entryOffset + 2];
    }
    const sentinel = view.getUint16(sentinelOffset, false);
    return (glyphId: number) => {
      if (glyphId < 0 || glyphId >= sentinel || nRanges === 0) return 0;
      let low = 0;
      let high = nRanges - 1;
      while (low <= high) {
        const mid = (low + high) >>> 1;
        const rangeEnd = mid + 1 < nRanges ? firsts[mid + 1] : sentinel;
        if (glyphId < firsts[mid]) high = mid - 1;
        else if (glyphId >= rangeEnd) low = mid + 1;
        else return fds[mid];
      }
      return 0;
    };
  }
  if (format === 4) {
    const nRanges = view.getUint32(offset + 1, false);
    const sentinelOffset = offset + 5 + nRanges * 6;
    if (sentinelOffset + 4 > cff.byteLength) {
      throw new Error("字体 CFF FDSelect 格式 4 越界");
    }
    const firsts = new Uint32Array(nRanges);
    const fds = new Uint16Array(nRanges);
    for (let index = 0; index < nRanges; index += 1) {
      const entryOffset = offset + 5 + index * 6;
      firsts[index] = view.getUint32(entryOffset, false);
      fds[index] = view.getUint16(entryOffset + 4, false);
    }
    const sentinel = view.getUint32(sentinelOffset, false);
    return (glyphId: number) => {
      if (glyphId < 0 || glyphId >= sentinel || nRanges === 0) return 0;
      let low = 0;
      let high = nRanges - 1;
      while (low <= high) {
        const mid = (low + high) >>> 1;
        const rangeEnd = mid + 1 < nRanges ? firsts[mid + 1] : sentinel;
        if (glyphId < firsts[mid]) high = mid - 1;
        else if (glyphId >= rangeEnd) low = mid + 1;
        else return fds[mid];
      }
      return 0;
    };
  }
  throw new Error(`不支持的字体 CFF FDSelect 格式：${format}`);
}

function parsePrivateLocalSubrs(cff: Uint8Array, privateEntry: number[] | undefined): CffSubrSet {
  if (!privateEntry || privateEntry.length < 2) {
    return { items: [], bias: 107 };
  }
  const [privSize, privOffset] = privateEntry;
  if (privSize <= 0 || privOffset < 0 || privOffset + privSize > cff.byteLength) {
    return { items: [], bias: 107 };
  }
  const privDict = parseCffDict(cff.subarray(privOffset, privOffset + privSize));
  const subrsRelOffset = privDict.get(19)?.[0];
  if (subrsRelOffset === undefined) {
    return { items: [], bias: 107 };
  }
  const localIndex = parseCffIndex(cff, privOffset + subrsRelOffset);
  return { items: localIndex.items, bias: subrBias(localIndex.items.length) };
}

function formatPdfNumber(value: number, maxDecimals = 3): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Number(value.toFixed(maxDecimals));
  if (rounded === 0) return "0";
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(maxDecimals).replace(/\.?0+$/u, "");
}

function executeType2CharString(
  charString: Uint8Array,
  globalSubrs: CffSubrSet,
  localSubrs: CffSubrSet
): PathCommand[] {
  const commands: PathCommand[] = [];
  const stack: number[] = [];
  let x = 0;
  let y = 0;
  let nStems = 0;
  let haveWidth = false;
  let openSubpath = false;
  let callDepth = 0;

  const closeSubpath = () => {
    if (openSubpath) {
      commands.push({ type: "Z" });
      openSubpath = false;
    }
  };

  const moveTo = (dx: number, dy: number) => {
    closeSubpath();
    x += dx;
    y += dy;
    commands.push({ type: "M", x, y });
    openSubpath = true;
  };

  const lineTo = (dx: number, dy: number) => {
    x += dx;
    y += dy;
    commands.push({ type: "L", x, y });
  };

  const curveTo = (
    dx1: number,
    dy1: number,
    dx2: number,
    dy2: number,
    dx3: number,
    dy3: number
  ) => {
    const x1 = x + dx1;
    const y1 = y + dy1;
    const x2 = x1 + dx2;
    const y2 = y1 + dy2;
    const x3 = x2 + dx3;
    const y3 = y2 + dy3;
    commands.push({ type: "C", x1, y1, x2, y2, x3, y3 });
    x = x3;
    y = y3;
  };

  const run = (program: Uint8Array): boolean => {
    if (callDepth > MAX_SUBR_CALL_DEPTH) {
      throw new Error("字体字形子程序调用层级超限");
    }
    const view = toDataView(program);
    let pos = 0;
    while (pos < program.byteLength) {
      const b0 = program[pos++];
      if (b0 >= 32 && b0 <= 246) {
        stack.push(b0 - 139);
        continue;
      }
      if (b0 >= 247 && b0 <= 250) {
        stack.push((b0 - 247) * 256 + program[pos++] + 108);
        continue;
      }
      if (b0 >= 251 && b0 <= 254) {
        stack.push(-(b0 - 251) * 256 - program[pos++] - 108);
        continue;
      }
      if (b0 === 28) {
        stack.push(view.getInt16(pos, false));
        pos += 2;
        continue;
      }
      if (b0 === 255) {
        stack.push(view.getInt32(pos, false) / 65536);
        pos += 4;
        continue;
      }

      if (b0 === 10) {
        // callsubr
        const index = (stack.pop() ?? 0) + localSubrs.bias;
        const subr = localSubrs.items[index];
        if (!subr) throw new Error(`字体本地子程序索引无效：${index}`);
        callDepth += 1;
        const ended = run(subr);
        callDepth -= 1;
        if (ended) return true;
        continue;
      }
      if (b0 === 29) {
        // callgsubr
        const index = (stack.pop() ?? 0) + globalSubrs.bias;
        const subr = globalSubrs.items[index];
        if (!subr) throw new Error(`字体全局子程序索引无效：${index}`);
        callDepth += 1;
        const ended = run(subr);
        callDepth -= 1;
        if (ended) return true;
        continue;
      }
      if (b0 === 11) {
        // return
        return false;
      }
      if (b0 === 14) {
        // endchar
        closeSubpath();
        stack.length = 0;
        return true;
      }

      if (b0 === 1 || b0 === 3 || b0 === 18 || b0 === 23) {
        // hstem, vstem, hstemhm, vstemhm
        if (!haveWidth && (stack.length & 1) === 1) {
          stack.shift();
          haveWidth = true;
        }
        nStems += stack.length >>> 1;
        stack.length = 0;
        continue;
      }
      if (b0 === 19 || b0 === 20) {
        // hintmask, cntrmask
        if (!haveWidth && (stack.length & 1) === 1) {
          stack.shift();
          haveWidth = true;
        }
        nStems += stack.length >>> 1;
        stack.length = 0;
        pos += (nStems + 7) >>> 3;
        continue;
      }
      if (b0 === 21) {
        // rmoveto
        if (!haveWidth && stack.length > 2) {
          stack.shift();
          haveWidth = true;
        } else {
          haveWidth = true;
        }
        if (stack.length >= 2) {
          moveTo(stack[0], stack[1]);
        }
        stack.length = 0;
        continue;
      }
      if (b0 === 22) {
        // hmoveto
        if (!haveWidth && stack.length > 1) {
          stack.shift();
          haveWidth = true;
        } else {
          haveWidth = true;
        }
        if (stack.length >= 1) {
          moveTo(stack[0], 0);
        }
        stack.length = 0;
        continue;
      }
      if (b0 === 4) {
        // vmoveto
        if (!haveWidth && stack.length > 1) {
          stack.shift();
          haveWidth = true;
        } else {
          haveWidth = true;
        }
        if (stack.length >= 1) {
          moveTo(0, stack[0]);
        }
        stack.length = 0;
        continue;
      }
      if (b0 === 5) {
        // rlineto
        for (let index = 0; index + 1 < stack.length; index += 2) {
          lineTo(stack[index], stack[index + 1]);
        }
        stack.length = 0;
        continue;
      }
      if (b0 === 6 || b0 === 7) {
        // hlineto (6) / vlineto (7)
        let horizontal = b0 === 6;
        for (let index = 0; index < stack.length; index += 1) {
          if (horizontal) lineTo(stack[index], 0);
          else lineTo(0, stack[index]);
          horizontal = !horizontal;
        }
        stack.length = 0;
        continue;
      }
      if (b0 === 8) {
        // rrcurveto
        for (let index = 0; index + 5 < stack.length; index += 6) {
          curveTo(
            stack[index],
            stack[index + 1],
            stack[index + 2],
            stack[index + 3],
            stack[index + 4],
            stack[index + 5]
          );
        }
        stack.length = 0;
        continue;
      }
      if (b0 === 24) {
        // rcurveline
        const curveLimit = stack.length - 2;
        for (let index = 0; index + 5 < curveLimit; index += 6) {
          curveTo(
            stack[index],
            stack[index + 1],
            stack[index + 2],
            stack[index + 3],
            stack[index + 4],
            stack[index + 5]
          );
        }
        if (curveLimit >= 0) {
          lineTo(stack[curveLimit], stack[curveLimit + 1]);
        }
        stack.length = 0;
        continue;
      }
      if (b0 === 25) {
        // rlinecurve
        const lineLimit = stack.length - 6;
        for (let index = 0; index + 1 < lineLimit; index += 2) {
          lineTo(stack[index], stack[index + 1]);
        }
        if (lineLimit >= 0) {
          curveTo(
            stack[lineLimit],
            stack[lineLimit + 1],
            stack[lineLimit + 2],
            stack[lineLimit + 3],
            stack[lineLimit + 4],
            stack[lineLimit + 5]
          );
        }
        stack.length = 0;
        continue;
      }
      if (b0 === 26) {
        // vvcurveto
        let index = 0;
        let dx1 = 0;
        if ((stack.length & 3) === 1) {
          dx1 = stack[index++];
        }
        while (index + 3 < stack.length) {
          curveTo(dx1, stack[index], stack[index + 1], stack[index + 2], 0, stack[index + 3]);
          dx1 = 0;
          index += 4;
        }
        stack.length = 0;
        continue;
      }
      if (b0 === 27) {
        // hhcurveto
        let index = 0;
        let dy1 = 0;
        if ((stack.length & 3) === 1) {
          dy1 = stack[index++];
        }
        while (index + 3 < stack.length) {
          curveTo(stack[index], dy1, stack[index + 1], stack[index + 2], stack[index + 3], 0);
          dy1 = 0;
          index += 4;
        }
        stack.length = 0;
        continue;
      }
      if (b0 === 30 || b0 === 31) {
        // vhcurveto (30) / hvcurveto (31)
        let verticalFirst = b0 === 30;
        let index = 0;
        while (index + 3 < stack.length) {
          const remaining = stack.length - (index + 4);
          const extra = remaining === 1 ? stack[index + 4] : 0;
          if (verticalFirst) {
            curveTo(0, stack[index], stack[index + 1], stack[index + 2], stack[index + 3], extra);
          } else {
            curveTo(stack[index], 0, stack[index + 1], stack[index + 2], extra, stack[index + 3]);
          }
          index += remaining === 1 ? 5 : 4;
          verticalFirst = !verticalFirst;
        }
        stack.length = 0;
        continue;
      }
      if (b0 === 12) {
        const b1 = program[pos++];
        if (b1 === 34 && stack.length >= 7) {
          // hflex
          const [dx1, dx2, dy2, dx3, dx4, dx5, dx6] = stack;
          curveTo(dx1, 0, dx2, dy2, dx3, 0);
          curveTo(dx4, 0, dx5, -dy2, dx6, 0);
        } else if (b1 === 35 && stack.length >= 13) {
          // flex
          curveTo(stack[0], stack[1], stack[2], stack[3], stack[4], stack[5]);
          curveTo(stack[6], stack[7], stack[8], stack[9], stack[10], stack[11]);
        } else if (b1 === 36 && stack.length >= 9) {
          // hflex1
          const [dx1, dy1, dx2, dy2, dx3, dx4, dx5, dy5, dx6] = stack;
          curveTo(dx1, dy1, dx2, dy2, dx3, 0);
          curveTo(dx4, 0, dx5, dy5, dx6, -(dy1 + dy2 + dy5));
        } else if (b1 === 37 && stack.length >= 11) {
          // flex1
          const [dx1, dy1, dx2, dy2, dx3, dy3, dx4, dy4, dx5, dy5, d6] = stack;
          const dx = dx1 + dx2 + dx3 + dx4 + dx5;
          const dy = dy1 + dy2 + dy3 + dy4 + dy5;
          const dx6 = Math.abs(dx) > Math.abs(dy) ? d6 : -dx;
          const dy6 = Math.abs(dx) > Math.abs(dy) ? -dy : d6;
          curveTo(dx1, dy1, dx2, dy2, dx3, dy3);
          curveTo(dx4, dy4, dx5, dy5, dx6, dy6);
        } else {
          throw new Error(`不支持的字体字形扩展指令：12 ${b1}`);
        }
        stack.length = 0;
        continue;
      }

      throw new Error(`不支持的字体字形指令：${b0}`);
    }
    return false;
  };

  run(charString);
  closeSubpath();
  return commands;
}

function buildOutlineMetrics(
  glyphId: number,
  advanceWidth: number,
  commands: readonly PathCommand[]
): GlyphOutline {
  if (commands.length === 0) {
    return { glyphId, advanceWidth, commands, pdfPathOps: "", bbox: null };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const parts: string[] = new Array(commands.length);

  const includePoint = (px: number, py: number) => {
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  };

  for (let index = 0; index < commands.length; index += 1) {
    const cmd = commands[index];
    if (cmd.type === "M") {
      includePoint(cmd.x, cmd.y);
      parts[index] = `${formatPdfNumber(cmd.x)} ${formatPdfNumber(cmd.y)} m`;
    } else if (cmd.type === "L") {
      includePoint(cmd.x, cmd.y);
      parts[index] = `${formatPdfNumber(cmd.x)} ${formatPdfNumber(cmd.y)} l`;
    } else if (cmd.type === "C") {
      includePoint(cmd.x1, cmd.y1);
      includePoint(cmd.x2, cmd.y2);
      includePoint(cmd.x3, cmd.y3);
      parts[index] =
        `${formatPdfNumber(cmd.x1)} ${formatPdfNumber(cmd.y1)} ` +
        `${formatPdfNumber(cmd.x2)} ${formatPdfNumber(cmd.y2)} ` +
        `${formatPdfNumber(cmd.x3)} ${formatPdfNumber(cmd.y3)} c`;
    } else {
      parts[index] = "h";
    }
  }

  return {
    glyphId,
    advanceWidth,
    commands,
    pdfPathOps: parts.join("\n"),
    bbox: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null
  };
}

/**
 * Parses a CFF-based OpenType (`.otf`) font into a reusable, zero-dependency
 * glyph outline and metrics provider. Outlines are decoded lazily and cached per GID.
 */
export function parseCffOpenTypeFont(fontBytes: Uint8Array): ParsedCffOpenTypeFont {
  const tables = parseOpenTypeTableDirectory(fontBytes);
  const headRecord = tables.get("head");
  const hheaRecord = tables.get("hhea");
  const hmtxRecord = tables.get("hmtx");
  const cffRecord = tables.get("CFF ");
  if (!headRecord || !hheaRecord || !hmtxRecord || !cffRecord) {
    throw new Error("字体缺少矢量轮廓所需的 OpenType 核心表");
  }

  const view = toDataView(fontBytes);
  const unitsPerEm = view.getUint16(headRecord.offset + 18, false);
  const ascender = view.getInt16(hheaRecord.offset + 4, false);
  const descender = view.getInt16(hheaRecord.offset + 6, false);
  const lineGap = view.getInt16(hheaRecord.offset + 8, false);
  const numberOfHMetrics = view.getUint16(hheaRecord.offset + 34, false);
  if (unitsPerEm === 0 || numberOfHMetrics === 0) {
    throw new Error("字体度量头表参数无效");
  }
  if (numberOfHMetrics * 4 > hmtxRecord.length) {
    throw new Error("字体水平度量表范围越界");
  }

  const advanceWidths = new Uint16Array(numberOfHMetrics);
  for (let index = 0; index < numberOfHMetrics; index += 1) {
    advanceWidths[index] = view.getUint16(hmtxRecord.offset + index * 4, false);
  }
  const lastAdvanceWidth = advanceWidths[numberOfHMetrics - 1];

  const cmap = parseOpenTypeCmap(fontBytes);
  const cff = fontBytes.subarray(cffRecord.offset, cffRecord.offset + cffRecord.length);
  if (cff.byteLength < 4 || cff[0] !== 1) {
    throw new Error("不支持的字体 CFF 表版本");
  }

  const hdrSize = cff[2];
  const nameIndex = parseCffIndex(cff, hdrSize);
  const topDictIndex = parseCffIndex(cff, nameIndex.end);
  if (topDictIndex.items.length === 0) {
    throw new Error("字体 CFF 顶层字典为空");
  }
  const stringIndex = parseCffIndex(cff, topDictIndex.end);
  const globalSubrsIndex = parseCffIndex(cff, stringIndex.end);
  const globalSubrs: CffSubrSet = {
    items: globalSubrsIndex.items,
    bias: subrBias(globalSubrsIndex.items.length)
  };

  const topDict = parseCffDict(topDictIndex.items[0]);
  const charStringsOffset = topDict.get(17)?.[0];
  if (charStringsOffset === undefined) {
    throw new Error("字体 CFF 顶层字典缺少字形程序偏移");
  }
  const charStringsIndex = parseCffIndex(cff, charStringsOffset);
  const numGlyphs = charStringsIndex.items.length;

  let localSubrsByFd: CffSubrSet[];
  let resolveFd: FdSelectResolver;
  const fdArrayOffset = topDict.get(1236)?.[0];
  const fdSelectOffset = topDict.get(1237)?.[0];
  if (fdArrayOffset !== undefined && fdSelectOffset !== undefined) {
    const fdArrayIndex = parseCffIndex(cff, fdArrayOffset);
    localSubrsByFd = fdArrayIndex.items.map((fdBytes) => {
      const fdDict = parseCffDict(fdBytes);
      return parsePrivateLocalSubrs(cff, fdDict.get(18));
    });
    resolveFd = parseFdSelect(cff, fdSelectOffset, numGlyphs);
  } else {
    localSubrsByFd = [parsePrivateLocalSubrs(cff, topDict.get(18))];
    resolveFd = () => 0;
  }

  const outlineCache = new Map<number, GlyphOutline>();
  const getAdvanceWidth = (glyphId: number): number => {
    if (glyphId < 0 || glyphId >= numGlyphs) return 0;
    return glyphId < numberOfHMetrics ? advanceWidths[glyphId] : lastAdvanceWidth;
  };

  const getGlyphOutline = (glyphId: number): GlyphOutline => {
    const safeGid = glyphId >= 0 && glyphId < numGlyphs ? glyphId : 0;
    const cached = outlineCache.get(safeGid);
    if (cached) return cached;
    const fdIndex = resolveFd(safeGid);
    const localSubrs = localSubrsByFd[fdIndex] ?? { items: [], bias: 107 };
    const commands = executeType2CharString(
      charStringsIndex.items[safeGid],
      globalSubrs,
      localSubrs
    );
    const outline = buildOutlineMetrics(safeGid, getAdvanceWidth(safeGid), commands);
    outlineCache.set(safeGid, outline);
    return outline;
  };

  return {
    unitsPerEm,
    ascender,
    descender,
    lineGap,
    numGlyphs,
    cmap,
    getAdvanceWidth,
    getGlyphOutline
  };
}

/** Loads and caches the bundled NotoSansSC-Regular.otf font once per process. */
export function getDefaultCjkVectorFont(): ParsedCffOpenTypeFont {
  if (!cachedDefaultFont) {
    cachedDefaultFont = parseCffOpenTypeFont(readFileSync(DEFAULT_FONT_PATH));
  }
  return cachedDefaultFont;
}

export function extractGlyphOutline(
  font: ParsedCffOpenTypeFont,
  glyphId: number
): GlyphOutline {
  return font.getGlyphOutline(glyphId);
}

export function parseHexColorRgb(color = "#000000"): readonly [number, number, number] {
  const cleaned = color.trim().replace(/^#/u, "");
  if (/^[0-9a-f]{3}$/iu.test(cleaned)) {
    const r = Number.parseInt(cleaned[0] + cleaned[0], 16) / 255;
    const g = Number.parseInt(cleaned[1] + cleaned[1], 16) / 255;
    const b = Number.parseInt(cleaned[2] + cleaned[2], 16) / 255;
    return [r, g, b];
  }
  if (/^[0-9a-f]{6}$/iu.test(cleaned)) {
    const r = Number.parseInt(cleaned.slice(0, 2), 16) / 255;
    const g = Number.parseInt(cleaned.slice(2, 4), 16) / 255;
    const b = Number.parseInt(cleaned.slice(4, 6), 16) / 255;
    return [r, g, b];
  }
  return [0, 0, 0];
}

function toCodePoints(text: string): number[] {
  const result: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined) result.push(cp);
  }
  return result;
}

function measureCodePointsFontUnits(codePoints: readonly number[], font: ParsedCffOpenTypeFont): number {
  let total = 0;
  for (const cp of codePoints) {
    total += font.getAdvanceWidth(font.cmap.getGlyphId(cp));
  }
  return total;
}

export function measureCjkTextWidth(
  text: string,
  fontSize: number,
  font: ParsedCffOpenTypeFont = getDefaultCjkVectorFont()
): number {
  if (!text || fontSize <= 0) return 0;
  return (measureCodePointsFontUnits(toCodePoints(text), font) * fontSize) / font.unitsPerEm;
}

export function getCjkLineHeight(
  fontSize: number,
  font: ParsedCffOpenTypeFont = getDefaultCjkVectorFont()
): number {
  return ((font.ascender - font.descender + font.lineGap) * fontSize) / font.unitsPerEm;
}

function isAsciiWordChar(cp: number): boolean {
  return (
    (cp >= 0x30 && cp <= 0x39) || // 0-9
    (cp >= 0x41 && cp <= 0x5a) || // A-Z
    (cp >= 0x61 && cp <= 0x7a) || // a-z
    cp === 0x5f || // _
    cp === 0x2d || // -
    cp === 0x2e // .
  );
}

function truncateWithEllipsis(
  text: string,
  fontSize: number,
  maxWidth: number,
  font: ParsedCffOpenTypeFont
): string {
  if (measureCjkTextWidth(text, fontSize, font) <= maxWidth) {
    return text;
  }
  const ellipsis = font.cmap.hasGlyph(0x2026) ? "…" : "...";
  const ellipsisWidth = measureCjkTextWidth(ellipsis, fontSize, font);
  if (ellipsisWidth >= maxWidth) {
    return ellipsis;
  }
  const chars = Array.from(text);
  let width = 0;
  let kept = 0;
  for (let index = 0; index < chars.length; index += 1) {
    const charWidth = measureCjkTextWidth(chars[index], fontSize, font);
    if (width + charWidth + ellipsisWidth > maxWidth) {
      break;
    }
    width += charWidth;
    kept = index + 1;
  }
  return chars.slice(0, kept).join("") + ellipsis;
}

function wrapParagraph(
  paragraph: string,
  fontSize: number,
  maxWidth: number,
  font: ParsedCffOpenTypeFont
): string[] {
  if (!paragraph) return [""];
  if (measureCjkTextWidth(paragraph, fontSize, font) <= maxWidth) {
    return [paragraph];
  }

  // Tokenize into spaces, contiguous ASCII word tokens, and individual CJK/punctuation code points.
  const tokens: string[] = [];
  const chars = Array.from(paragraph);
  let index = 0;
  while (index < chars.length) {
    const ch = chars[index];
    const cp = ch.codePointAt(0) ?? 0;
    if (isAsciiWordChar(cp)) {
      let end = index + 1;
      while (end < chars.length && isAsciiWordChar(chars[end].codePointAt(0) ?? 0)) {
        end += 1;
      }
      tokens.push(chars.slice(index, end).join(""));
      index = end;
    } else {
      tokens.push(ch);
      index += 1;
    }
  }

  const lines: string[] = [];
  let current = "";
  let currentWidth = 0;

  const pushCurrent = () => {
    lines.push(current.replace(/[ \t]+$/u, ""));
    current = "";
    currentWidth = 0;
  };

  for (const token of tokens) {
    const isWhitespace = token === " " || token === "\t";
    if (isWhitespace && current.length === 0) {
      continue;
    }
    const tokenWidth = measureCjkTextWidth(token, fontSize, font);
    if (current.length > 0 && currentWidth + tokenWidth > maxWidth) {
      pushCurrent();
      if (isWhitespace) {
        continue;
      }
    }
    if (tokenWidth <= maxWidth || current.length > 0) {
      current += token;
      currentWidth += tokenWidth;
      continue;
    }
    // Single token wider than maxWidth: break character by character.
    for (const ch of Array.from(token)) {
      const chWidth = measureCjkTextWidth(ch, fontSize, font);
      if (current.length > 0 && currentWidth + chWidth > maxWidth) {
        pushCurrent();
      }
      current += ch;
      currentWidth += chWidth;
    }
  }

  if (current.length > 0 || lines.length === 0) {
    pushCurrent();
  }
  return lines;
}

export function layoutCjkTextLines(
  text: string,
  fontSize: number,
  options: CjkTextLayoutOptions = {},
  font: ParsedCffOpenTypeFont = getDefaultCjkVectorFont()
): string[] {
  if (!text) return [];
  if (options.lineBreak === false) {
    const singleLine = text.replace(/\r?\n/gu, " ");
    if (options.ellipsis && options.width && options.width > 0) {
      return [truncateWithEllipsis(singleLine, fontSize, options.width, font)];
    }
    return [singleLine];
  }

  const paragraphs = text.split(/\r?\n/u);
  if (!options.width || options.width <= 0) {
    return paragraphs;
  }
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    lines.push(...wrapParagraph(paragraph, fontSize, options.width, font));
  }
  return lines;
}

export function measureCjkTextHeight(
  text: string,
  fontSize: number,
  maxWidth?: number,
  font: ParsedCffOpenTypeFont = getDefaultCjkVectorFont()
): number {
  if (!text || fontSize <= 0) return 0;
  const lines = layoutCjkTextLines(text, fontSize, { width: maxWidth, lineBreak: true }, font);
  return lines.length * getCjkLineHeight(fontSize, font);
}

function buildRotationMatrixOps(
  angleDegreesTopDown: number,
  originX: number,
  originYTop: number,
  pageHeight: number
): string {
  // PDFKit rotates clockwise in top-down space; in PDF bottom-up space that equals CCW by -angle.
  const theta = (-angleDegreesTopDown * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const ox = originX;
  const oy = pageHeight - originYTop;
  const e = ox - ox * cos + oy * sin;
  const f = oy - ox * sin - oy * cos;
  return (
    `${formatPdfNumber(cos, 6)} ${formatPdfNumber(sin, 6)} ` +
    `${formatPdfNumber(-sin, 6)} ${formatPdfNumber(cos, 6)} ` +
    `${formatPdfNumber(e, 4)} ${formatPdfNumber(f, 4)} cm`
  );
}

function renderLineVectorOps(
  line: string,
  startX: number,
  baselinePdfY: number,
  fontSize: number,
  font: ParsedCffOpenTypeFont
): string {
  const codePoints = toCodePoints(line);
  if (codePoints.length === 0) return "";
  const scale = fontSize / font.unitsPerEm;
  const ops: string[] = [
    "q",
    `${formatPdfNumber(scale, 6)} 0 0 ${formatPdfNumber(scale, 6)} ` +
      `${formatPdfNumber(startX, 4)} ${formatPdfNumber(baselinePdfY, 4)} cm`
  ];
  let pendingAdvance = 0;
  let hasDrawnGlyph = false;

  for (const cp of codePoints) {
    const glyphId = font.cmap.getGlyphId(cp);
    const outline = font.getGlyphOutline(glyphId);
    if (outline.pdfPathOps.length > 0) {
      if (pendingAdvance !== 0) {
        ops.push(`1 0 0 1 ${formatPdfNumber(pendingAdvance, 3)} 0 cm`);
        pendingAdvance = 0;
      }
      ops.push(outline.pdfPathOps);
      ops.push("f");
      hasDrawnGlyph = true;
    }
    pendingAdvance += outline.advanceWidth;
  }

  ops.push("Q");
  return hasDrawnGlyph ? ops.join("\n") : "";
}

/**
 * Builds an in-memory vector-only PDF overlay (zero embedded fonts, zero Chromium,
 * zero pdfkit) where every CJK/Latin glyph is emitted directly as lossless PDF paths
 * (`m`/`l`/`c`/`h`/`f`) with exact `ExtGState` fill opacity, RGB color, rotation,
 * alignment, wrapping, and ellipsis.
 *
 * Callers embed the returned PDF into a destination `pdf-lib` document via
 * `pdf.embedPdf(overlayBytes, pageIndices)` so each unique page size becomes a
 * single reusable Form XObject.
 */
export async function buildCjkVectorOverlayPdf(
  pages: readonly CjkOverlayPageSpec[],
  options: CjkOverlayBuildOptions = {}
): Promise<Buffer> {
  const font = options.font ?? getDefaultCjkVectorFont();
  const doc = await PDFDocument.create();
  if (options.metadataDate) {
    doc.setCreationDate(options.metadataDate);
    doc.setModificationDate(options.metadataDate);
  }

  for (const pageSpec of pages) {
    const page = doc.addPage([pageSpec.width, pageSpec.height]);
    const alphaNameByKey = new Map<string, { name: string; alpha: number }>();
    const streamOps: string[] = [];

    const registerOpacity = (opacity: number): string | null => {
      const clamped = Math.max(0, Math.min(1, opacity));
      if (clamped >= 0.9999) return null;
      const key = clamped.toFixed(4);
      let entry = alphaNameByKey.get(key);
      if (!entry) {
        entry = { name: `GS${alphaNameByKey.size}`, alpha: Number(key) };
        alphaNameByKey.set(key, entry);
      }
      return entry.name;
    };

    for (const item of pageSpec.items) {
      if (!item.text || item.fontSize <= 0) continue;
      const lines = layoutCjkTextLines(
        item.text,
        item.fontSize,
        {
          width: item.width,
          lineBreak: item.lineBreak,
          ellipsis: item.ellipsis
        },
        font
      );
      if (lines.length === 0) continue;

      const lineHeight = getCjkLineHeight(item.fontSize, font);
      const ascenderPt = (font.ascender * item.fontSize) / font.unitsPerEm;
      const [r, g, b] = parseHexColorRgb(item.color);
      const gsName = registerOpacity(item.opacity ?? 1);
      const boxWidth = item.width && item.width > 0 ? item.width : 0;
      const align = item.align ?? "left";

      const itemOps: string[] = ["q"];
      if (gsName) {
        itemOps.push(`/${gsName} gs`);
      }
      itemOps.push(`${formatPdfNumber(r, 4)} ${formatPdfNumber(g, 4)} ${formatPdfNumber(b, 4)} rg`);

      if (item.rotateDegrees && item.rotateDegrees !== 0) {
        const [ox, oy] = item.rotateOrigin ?? [item.x, item.y];
        itemOps.push(buildRotationMatrixOps(item.rotateDegrees, ox, oy, pageSpec.height));
      }

      let drewAnyLine = false;
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const lineTopY = item.y + lineIndex * lineHeight;
        if (item.height !== undefined && lineIndex > 0 && (lineIndex + 1) * lineHeight > item.height + 0.01) {
          break;
        }
        const line = lines[lineIndex];
        const lineWidth = measureCjkTextWidth(line, item.fontSize, font);
        let lineX = item.x;
        if (boxWidth > 0) {
          if (align === "center") {
            lineX = item.x + (boxWidth - lineWidth) / 2;
          } else if (align === "right") {
            lineX = item.x + (boxWidth - lineWidth);
          }
        }
        const baselinePdfY = pageSpec.height - (lineTopY + ascenderPt);
        const lineOps = renderLineVectorOps(line, lineX, baselinePdfY, item.fontSize, font);
        if (lineOps.length > 0) {
          itemOps.push(lineOps);
          drewAnyLine = true;
        }
      }

      itemOps.push("Q");
      if (drewAnyLine) {
        streamOps.push(itemOps.join("\n"));
      }
    }

    if (alphaNameByKey.size > 0) {
      let resources = page.node.Resources();
      if (!resources) {
        resources = doc.context.obj({});
        page.node.set(PDFName.of("Resources"), resources);
      }
      let extGStateDict = resources.lookupMaybe(PDFName.of("ExtGState"), PDFDict);
      if (!extGStateDict) {
        extGStateDict = doc.context.obj({});
        resources.set(PDFName.of("ExtGState"), extGStateDict);
      }
      for (const { name, alpha } of alphaNameByKey.values()) {
        const gsRef = doc.context.register(
          doc.context.obj({
            Type: "ExtGState",
            ca: PDFNumber.of(alpha),
            CA: PDFNumber.of(alpha)
          })
        );
        extGStateDict.set(PDFName.of(name), gsRef);
      }
    }

    const contentStream = doc.context.flateStream(Buffer.from(streamOps.join("\n"), "latin1"));
    const contentRef = doc.context.register(contentStream);
    page.node.set(PDFName.of("Contents"), contentRef);
  }

  return Buffer.from(await doc.save({ useObjectStreams: false, addDefaultPage: false }));
}
