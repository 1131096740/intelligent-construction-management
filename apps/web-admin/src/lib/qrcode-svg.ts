/**
 * Zero-dependency ISO/IEC 18004 QR Code encoder & SVG data URL renderer.
 *
 * Encodes UTF-8 text in Byte mode (0100) at Error Correction Level M across
 * Versions 1 through 20 (up to 666 UTF-8 bytes), selecting the minimum-penalty
 * mask across all 8 ISO mask patterns.
 */

export interface QrMatrix {
  version: number;
  size: number;
  modules: Uint8Array;
}

export interface QrSvgOptions {
  margin?: number;
  width?: number;
}

interface VersionSpec {
  version: number;
  totalCodewords: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1DataPerBlock: number;
  g2Blocks: number;
  g2DataPerBlock: number;
}

// ISO/IEC 18004 Table 9 — ECC Level M block structures for Versions 1..20.
const VERSION_SPECS_M: readonly VersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 10, g1Blocks: 1, g1DataPerBlock: 16, g2Blocks: 0, g2DataPerBlock: 0 },
  { version: 2, totalCodewords: 44, ecPerBlock: 16, g1Blocks: 1, g1DataPerBlock: 28, g2Blocks: 0, g2DataPerBlock: 0 },
  { version: 3, totalCodewords: 70, ecPerBlock: 26, g1Blocks: 1, g1DataPerBlock: 44, g2Blocks: 0, g2DataPerBlock: 0 },
  { version: 4, totalCodewords: 100, ecPerBlock: 18, g1Blocks: 2, g1DataPerBlock: 32, g2Blocks: 0, g2DataPerBlock: 0 },
  { version: 5, totalCodewords: 134, ecPerBlock: 24, g1Blocks: 2, g1DataPerBlock: 43, g2Blocks: 0, g2DataPerBlock: 0 },
  { version: 6, totalCodewords: 172, ecPerBlock: 16, g1Blocks: 4, g1DataPerBlock: 27, g2Blocks: 0, g2DataPerBlock: 0 },
  { version: 7, totalCodewords: 196, ecPerBlock: 18, g1Blocks: 4, g1DataPerBlock: 31, g2Blocks: 0, g2DataPerBlock: 0 },
  { version: 8, totalCodewords: 242, ecPerBlock: 22, g1Blocks: 2, g1DataPerBlock: 38, g2Blocks: 2, g2DataPerBlock: 39 },
  { version: 9, totalCodewords: 292, ecPerBlock: 22, g1Blocks: 3, g1DataPerBlock: 36, g2Blocks: 2, g2DataPerBlock: 37 },
  { version: 10, totalCodewords: 346, ecPerBlock: 26, g1Blocks: 4, g1DataPerBlock: 43, g2Blocks: 1, g2DataPerBlock: 44 },
  { version: 11, totalCodewords: 404, ecPerBlock: 30, g1Blocks: 1, g1DataPerBlock: 50, g2Blocks: 4, g2DataPerBlock: 51 },
  { version: 12, totalCodewords: 466, ecPerBlock: 22, g1Blocks: 6, g1DataPerBlock: 36, g2Blocks: 2, g2DataPerBlock: 37 },
  { version: 13, totalCodewords: 532, ecPerBlock: 22, g1Blocks: 8, g1DataPerBlock: 37, g2Blocks: 1, g2DataPerBlock: 38 },
  { version: 14, totalCodewords: 581, ecPerBlock: 24, g1Blocks: 4, g1DataPerBlock: 40, g2Blocks: 5, g2DataPerBlock: 41 },
  { version: 15, totalCodewords: 655, ecPerBlock: 24, g1Blocks: 5, g1DataPerBlock: 41, g2Blocks: 5, g2DataPerBlock: 42 },
  { version: 16, totalCodewords: 733, ecPerBlock: 28, g1Blocks: 7, g1DataPerBlock: 45, g2Blocks: 3, g2DataPerBlock: 46 },
  { version: 17, totalCodewords: 815, ecPerBlock: 28, g1Blocks: 10, g1DataPerBlock: 46, g2Blocks: 1, g2DataPerBlock: 47 },
  { version: 18, totalCodewords: 901, ecPerBlock: 26, g1Blocks: 9, g1DataPerBlock: 43, g2Blocks: 4, g2DataPerBlock: 44 },
  { version: 19, totalCodewords: 991, ecPerBlock: 26, g1Blocks: 3, g1DataPerBlock: 44, g2Blocks: 11, g2DataPerBlock: 45 },
  { version: 20, totalCodewords: 1085, ecPerBlock: 26, g1Blocks: 3, g1DataPerBlock: 41, g2Blocks: 13, g2DataPerBlock: 42 }
];

// ISO/IEC 18004 Annex E Table E.1 — Alignment pattern center coordinates (index = version).
const ALIGNMENT_COORDS: readonly (readonly number[])[] = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90]
];

// GF(256) lookup tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let value = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = value;
    GF_LOG[value] = i;
    value <<= 1;
    if ((value & 0x100) !== 0) {
      value ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

const rsGeneratorCache = new Map<number, Uint8Array>();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function getRsGeneratorPoly(ecCount: number): Uint8Array {
  const cached = rsGeneratorCache.get(ecCount);
  if (cached) return cached;

  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }

  rsGeneratorCache.set(ecCount, poly);
  return poly;
}

function computeRsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = getRsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);

  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j += 1) {
      rem[j] = rem[j + 1];
    }
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }

  return rem;
}

function totalDataCodewords(spec: VersionSpec): number {
  return spec.g1Blocks * spec.g1DataPerBlock + spec.g2Blocks * spec.g2DataPerBlock;
}

function byteCapacityForVersion(spec: VersionSpec): number {
  const dataBits = totalDataCodewords(spec) * 8;
  const headerBits = spec.version <= 9 ? 12 : 20;
  return Math.floor((dataBits - headerBits) / 8);
}

const MAX_BYTE_CAPACITY = byteCapacityForVersion(VERSION_SPECS_M[VERSION_SPECS_M.length - 1]);

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS_M) {
    if (byteLength <= byteCapacityForVersion(spec)) {
      return spec;
    }
  }
  throw new Error(
    `QR code input (${byteLength} bytes) exceeds maximum capacity (${MAX_BYTE_CAPACITY} bytes at ECC level M)`
  );
}

class BitBuffer {
  private readonly bytes: number[] = [];
  private bitLength = 0;

  appendBits(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i -= 1) {
      const bit = (value >>> i) & 1;
      const byteIndex = this.bitLength >>> 3;
      if (byteIndex === this.bytes.length) {
        this.bytes.push(0);
      }
      if (bit === 1) {
        this.bytes[byteIndex] |= 1 << (7 - (this.bitLength & 7));
      }
      this.bitLength += 1;
    }
  }

  get lengthInBits(): number {
    return this.bitLength;
  }

  toUint8Array(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

function encodeDataCodewords(payload: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataCapacityBytes = totalDataCodewords(spec);
  const dataCapacityBits = dataCapacityBytes * 8;
  const countBits = spec.version <= 9 ? 8 : 16;

  const buffer = new BitBuffer();
  // Mode indicator for Byte mode: 0100
  buffer.appendBits(0b0100, 4);
  buffer.appendBits(payload.length, countBits);
  for (let i = 0; i < payload.length; i += 1) {
    buffer.appendBits(payload[i], 8);
  }

  // Terminator: up to 4 zero bits
  const terminatorBits = Math.min(4, dataCapacityBits - buffer.lengthInBits);
  if (terminatorBits > 0) {
    buffer.appendBits(0, terminatorBits);
  }

  // Pad to next byte boundary
  const mod8 = buffer.lengthInBits & 7;
  if (mod8 !== 0) {
    buffer.appendBits(0, 8 - mod8);
  }

  // Alternating pad codewords 0xEC and 0x11
  let padToggle = 0;
  while (buffer.lengthInBits < dataCapacityBits) {
    buffer.appendBits(padToggle === 0 ? 0xec : 0x11, 8);
    padToggle ^= 1;
  }

  return buffer.toUint8Array();
}

function interleaveBlocks(dataCodewords: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];

  let offset = 0;
  for (let i = 0; i < spec.g1Blocks; i += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.g1DataPerBlock);
    dataBlocks.push(block);
    ecBlocks.push(computeRsRemainder(block, spec.ecPerBlock));
    offset += spec.g1DataPerBlock;
  }
  for (let i = 0; i < spec.g2Blocks; i += 1) {
    const block = dataCodewords.subarray(offset, offset + spec.g2DataPerBlock);
    dataBlocks.push(block);
    ecBlocks.push(computeRsRemainder(block, spec.ecPerBlock));
    offset += spec.g2DataPerBlock;
  }

  const result = new Uint8Array(spec.totalCodewords);
  let out = 0;

  const maxDataLen = Math.max(spec.g1DataPerBlock, spec.g2DataPerBlock);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < dataBlocks.length; b += 1) {
      if (i < dataBlocks[b].length) {
        result[out] = dataBlocks[b][i];
        out += 1;
      }
    }
  }

  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < ecBlocks.length; b += 1) {
      result[out] = ecBlocks[b][i];
      out += 1;
    }
  }

  return result;
}

// Format information BCH(15,5) with generator 0x537, masked by XOR 0x5412.
// ECC Level M indicator = 0b00.
function computeFormatBitsM(maskPattern: number): number {
  const data = maskPattern & 0b111;
  let rem = data << 10;
  for (let i = 4; i >= 0; i -= 1) {
    if (((rem >>> (i + 10)) & 1) !== 0) {
      rem ^= 0x537 << i;
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

// Version information BCH(18,6) with generator 0x1f25 (Versions 7+).
function computeVersionBits(version: number): number {
  let rem = version << 12;
  for (let i = 5; i >= 0; i -= 1) {
    if (((rem >>> (i + 12)) & 1) !== 0) {
      rem ^= 0x1f25 << i;
    }
  }
  return (version << 12) | rem;
}

function setFunctionModule(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  row: number,
  col: number,
  dark: boolean
): void {
  const idx = row * size + col;
  modules[idx] = dark ? 1 : 0;
  isFunction[idx] = 1;
}

function drawFinderPattern(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  topRow: number,
  leftCol: number
): void {
  for (let dr = -1; dr <= 7; dr += 1) {
    const r = topRow + dr;
    if (r < 0 || r >= size) continue;
    for (let dc = -1; dc <= 7; dc += 1) {
      const c = leftCol + dc;
      if (c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const dark =
        inOuter &&
        (dr === 0 ||
          dr === 6 ||
          dc === 0 ||
          dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      setFunctionModule(modules, isFunction, size, r, c, dark);
    }
  }
}

function drawAlignmentPattern(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  centerRow: number,
  centerCol: number
): void {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      setFunctionModule(modules, isFunction, size, centerRow + dr, centerCol + dc, dark);
    }
  }
}

function drawFunctionPatterns(
  modules: Uint8Array,
  isFunction: Uint8Array,
  version: number,
  size: number
): void {
  // 1. Three finder patterns + 1-module white separators
  drawFinderPattern(modules, isFunction, size, 0, 0);
  drawFinderPattern(modules, isFunction, size, 0, size - 7);
  drawFinderPattern(modules, isFunction, size, size - 7, 0);

  // 2. Alignment patterns (Version 2+)
  const coords = ALIGNMENT_COORDS[version];
  const last = coords.length - 1;
  for (let i = 0; i < coords.length; i += 1) {
    for (let j = 0; j < coords.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) {
        continue;
      }
      drawAlignmentPattern(modules, isFunction, size, coords[i], coords[j]);
    }
  }

  // 3. Timing patterns on row 6 and column 6
  for (let i = 8; i < size - 8; i += 1) {
    const dark = (i & 1) === 0;
    setFunctionModule(modules, isFunction, size, 6, i, dark);
    setFunctionModule(modules, isFunction, size, i, 6, dark);
  }

  // 4. Always-dark module at (4*V + 9, 8) = (size - 8, 8)
  setFunctionModule(modules, isFunction, size, 4 * version + 9, 8, true);

  // 5. Reserve format information areas (actual bits placed per mask)
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunctionModule(modules, isFunction, size, 8, i, false);
      setFunctionModule(modules, isFunction, size, i, 8, false);
    }
  }
  for (let i = 0; i < 7; i += 1) {
    setFunctionModule(modules, isFunction, size, size - 1 - i, 8, false);
  }
  for (let i = 0; i < 8; i += 1) {
    setFunctionModule(modules, isFunction, size, 8, size - 8 + i, false);
  }

  // 6. Version information blocks (Version 7+)
  if (version >= 7) {
    const versionBits = computeVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((versionBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunctionModule(modules, isFunction, size, a, b, dark);
      setFunctionModule(modules, isFunction, size, b, a, dark);
    }
  }
}

function drawFormatBits(modules: Uint8Array, size: number, maskPattern: number): void {
  const bits = computeFormatBitsM(maskPattern);

  // Copy 1 around top-left finder
  for (let i = 0; i <= 5; i += 1) {
    modules[i * size + 8] = (bits >>> i) & 1;
  }
  modules[7 * size + 8] = (bits >>> 6) & 1;
  modules[8 * size + 8] = (bits >>> 7) & 1;
  modules[8 * size + 7] = (bits >>> 8) & 1;
  for (let i = 9; i <= 14; i += 1) {
    modules[8 * size + (14 - i)] = (bits >>> i) & 1;
  }

  // Copy 2 around top-right and bottom-left finders
  for (let i = 0; i <= 7; i += 1) {
    modules[8 * size + (size - 1 - i)] = (bits >>> i) & 1;
  }
  for (let i = 8; i <= 14; i += 1) {
    modules[(size - 15 + i) * size + 8] = (bits >>> i) & 1;
  }
}

function placeDataBits(
  modules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  codewords: Uint8Array
): void {
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  let upward = true;

  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol = 5;
    }
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const col = rightCol - dx;
        const idx = row * size + col;
        if (isFunction[idx] !== 0) continue;

        let bit = 0;
        if (bitIndex < totalBits) {
          bit = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
          bitIndex += 1;
        }
        modules[idx] = bit;
      }
    }
    upward = !upward;
  }
}

function shouldMask(maskPattern: number, row: number, col: number): boolean {
  switch (maskPattern) {
    case 0:
      return ((row + col) & 1) === 0;
    case 1:
      return (row & 1) === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return ((Math.floor(row / 2) + Math.floor(col / 3)) & 1) === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return ((((row * col) % 2) + ((row * col) % 3)) & 1) === 0;
    case 7:
      return ((((row + col) % 2) + ((row * col) % 3)) & 1) === 0;
    default:
      return false;
  }
}

function applyMask(
  baseModules: Uint8Array,
  isFunction: Uint8Array,
  size: number,
  maskPattern: number
): Uint8Array {
  const masked = new Uint8Array(baseModules);
  for (let row = 0; row < size; row += 1) {
    const rowOffset = row * size;
    for (let col = 0; col < size; col += 1) {
      const idx = rowOffset + col;
      if (isFunction[idx] === 0 && shouldMask(maskPattern, row, col)) {
        masked[idx] ^= 1;
      }
    }
  }
  drawFormatBits(masked, size, maskPattern);
  return masked;
}

function evaluatePenalty(modules: Uint8Array, size: number): number {
  let penalty = 0;

  // Rule N1: 5+ consecutive same-colored modules in rows and columns
  for (let row = 0; row < size; row += 1) {
    const rowOffset = row * size;
    let runColor = modules[rowOffset];
    let runLength = 1;
    for (let col = 1; col < size; col += 1) {
      const color = modules[rowOffset + col];
      if (color === runColor) {
        runLength += 1;
      } else {
        if (runLength >= 5) penalty += runLength - 2;
        runColor = color;
        runLength = 1;
      }
    }
    if (runLength >= 5) penalty += runLength - 2;
  }

  for (let col = 0; col < size; col += 1) {
    let runColor = modules[col];
    let runLength = 1;
    for (let row = 1; row < size; row += 1) {
      const color = modules[row * size + col];
      if (color === runColor) {
        runLength += 1;
      } else {
        if (runLength >= 5) penalty += runLength - 2;
        runColor = color;
        runLength = 1;
      }
    }
    if (runLength >= 5) penalty += runLength - 2;
  }

  // Rule N2: 2x2 blocks of same color
  for (let row = 0; row < size - 1; row += 1) {
    const rowOffset = row * size;
    const nextRowOffset = rowOffset + size;
    for (let col = 0; col < size - 1; col += 1) {
      const color = modules[rowOffset + col];
      if (
        color === modules[rowOffset + col + 1] &&
        color === modules[nextRowOffset + col] &&
        color === modules[nextRowOffset + col + 1]
      ) {
        penalty += 3;
      }
    }
  }

  // Rule N3: 1:1:3:1:1 finder-like pattern with 4 light modules on either side
  // 0b10111010000 = 0x5d0, 0b00001011101 = 0x05d
  for (let row = 0; row < size; row += 1) {
    const rowOffset = row * size;
    let windowBits = 0;
    for (let col = 0; col < size; col += 1) {
      windowBits = ((windowBits << 1) | modules[rowOffset + col]) & 0x7ff;
      if (col >= 10 && (windowBits === 0x5d0 || windowBits === 0x05d)) {
        penalty += 40;
      }
    }
  }

  for (let col = 0; col < size; col += 1) {
    let windowBits = 0;
    for (let row = 0; row < size; row += 1) {
      windowBits = ((windowBits << 1) | modules[row * size + col]) & 0x7ff;
      if (row >= 10 && (windowBits === 0x5d0 || windowBits === 0x05d)) {
        penalty += 40;
      }
    }
  }

  // Rule N4: Balance of dark and light modules
  let darkCount = 0;
  const totalModules = size * size;
  for (let i = 0; i < totalModules; i += 1) {
    darkCount += modules[i];
  }
  const k = Math.floor(Math.abs(darkCount * 20 - totalModules * 10) / totalModules);
  penalty += k * 10;

  return penalty;
}

export function encodeQrMatrix(text: string): QrMatrix {
  if (typeof text !== "string" || text.length === 0) {
    throw new Error("QR code input must not be empty");
  }

  const payload = new TextEncoder().encode(text);
  const spec = selectVersion(payload.length);
  const size = 17 + 4 * spec.version;

  const dataCodewords = encodeDataCodewords(payload, spec);
  const fullCodewords = interleaveBlocks(dataCodewords, spec);

  const baseModules = new Uint8Array(size * size);
  const isFunction = new Uint8Array(size * size);

  drawFunctionPatterns(baseModules, isFunction, spec.version, size);
  placeDataBits(baseModules, isFunction, size, fullCodewords);

  let bestModules: Uint8Array | null = null;
  let bestPenalty = Number.POSITIVE_INFINITY;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = applyMask(baseModules, isFunction, size, mask);
    const penalty = evaluatePenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestModules = candidate;
    }
  }

  return {
    version: spec.version,
    size,
    modules: bestModules as Uint8Array
  };
}

export function renderQrSvgDataUrl(text: string, options: QrSvgOptions = {}): string {
  const margin =
    typeof options.margin === "number" && Number.isFinite(options.margin) && options.margin >= 0
      ? Math.floor(options.margin)
      : 1;
  const width =
    typeof options.width === "number" && Number.isFinite(options.width) && options.width > 0
      ? Math.round(options.width)
      : 240;

  const { size, modules } = encodeQrMatrix(text);
  const viewBoxSize = size + margin * 2;

  // Merge horizontally contiguous dark modules per row into a single compact <path>.
  const pathSegments: string[] = [];
  for (let row = 0; row < size; row += 1) {
    const rowOffset = row * size;
    let col = 0;
    while (col < size) {
      if (modules[rowOffset + col] === 0) {
        col += 1;
        continue;
      }
      const startCol = col;
      while (col < size && modules[rowOffset + col] === 1) {
        col += 1;
      }
      const runLength = col - startCol;
      pathSegments.push(`M${startCol + margin} ${row + margin}h${runLength}v1h-${runLength}z`);
    }
  }

  // Intentionally omit shape-rendering="crispEdges": WebKit/CoreGraphics maps it to
  // disabled antialiasing, which at non-integer px/module ratios (e.g. 1x DPR displays)
  // expands dark <path> strokes and narrows adjacent 1-module white gaps enough to break
  // Apple Vision and CoreImage QR decoding.
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${width}" ` +
    `viewBox="0 0 ${viewBoxSize} ${viewBoxSize}">` +
    `<rect width="100%" height="100%" fill="#ffffff"/>` +
    `<path fill="#000000" d="${pathSegments.join("")}"/>` +
    `</svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
