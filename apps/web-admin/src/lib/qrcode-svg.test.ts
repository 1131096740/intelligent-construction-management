import { describe, expect, it } from "vitest";
import { encodeQrMatrix, renderQrSvgDataUrl, type QrMatrix } from "./qrcode-svg";

// Independent ISO/IEC 18004 Table 9 (ECC Level M) block specs for independent decoder verification.
const ISO_TABLE9_M: Record<
  number,
  {
    totalCodewords: number;
    ecPerBlock: number;
    g1Blocks: number;
    g1Data: number;
    g2Blocks: number;
    g2Data: number;
  }
> = {
  1: { totalCodewords: 26, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0 },
  2: { totalCodewords: 44, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0 },
  3: { totalCodewords: 70, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0 },
  4: { totalCodewords: 100, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0 },
  5: { totalCodewords: 134, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0 },
  6: { totalCodewords: 172, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0 },
  7: { totalCodewords: 196, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0 },
  8: { totalCodewords: 242, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39 },
  9: { totalCodewords: 292, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37 },
  10: { totalCodewords: 346, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44 },
  11: { totalCodewords: 404, ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51 },
  12: { totalCodewords: 466, ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37 },
  13: { totalCodewords: 532, ecPerBlock: 22, g1Blocks: 8, g1Data: 37, g2Blocks: 1, g2Data: 38 },
  14: { totalCodewords: 581, ecPerBlock: 24, g1Blocks: 4, g1Data: 40, g2Blocks: 5, g2Data: 41 },
  15: { totalCodewords: 655, ecPerBlock: 24, g1Blocks: 5, g1Data: 41, g2Blocks: 5, g2Data: 42 },
  16: { totalCodewords: 733, ecPerBlock: 28, g1Blocks: 7, g1Data: 45, g2Blocks: 3, g2Data: 46 },
  17: { totalCodewords: 815, ecPerBlock: 28, g1Blocks: 10, g1Data: 46, g2Blocks: 1, g2Data: 47 },
  18: { totalCodewords: 901, ecPerBlock: 26, g1Blocks: 9, g1Data: 43, g2Blocks: 4, g2Data: 44 },
  19: { totalCodewords: 991, ecPerBlock: 26, g1Blocks: 3, g1Data: 44, g2Blocks: 11, g2Data: 45 },
  20: { totalCodewords: 1085, ecPerBlock: 26, g1Blocks: 3, g1Data: 41, g2Blocks: 13, g2Data: 42 }
};

const ISO_ALIGNMENT_CENTERS: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
  13: [6, 34, 62],
  14: [6, 26, 46, 66],
  15: [6, 26, 48, 70],
  16: [6, 26, 50, 74],
  17: [6, 30, 54, 78],
  18: [6, 30, 56, 82],
  19: [6, 30, 58, 86],
  20: [6, 34, 62, 90]
};

function gfMulBitwise(a: number, b: number): number {
  let x = a;
  let y = b;
  let result = 0;
  while (y > 0) {
    if ((y & 1) !== 0) result ^= x;
    x <<= 1;
    if ((x & 0x100) !== 0) x ^= 0x11d;
    y >>>= 1;
  }
  return result;
}

function gfPow(base: number, exp: number): number {
  let result = 1;
  let factor = base;
  let power = exp;
  while (power > 0) {
    if ((power & 1) !== 0) result = gfMulBitwise(result, factor);
    factor = gfMulBitwise(factor, factor);
    power >>>= 1;
  }
  return result;
}

function bchRemainder(value: number, generator: number, generatorDegree: number): number {
  let rem = value;
  for (let bit = 31; bit >= generatorDegree; bit -= 1) {
    if (((rem >>> bit) & 1) !== 0) {
      rem ^= generator << (bit - generatorDegree);
    }
  }
  return rem;
}

function maskBit(mask: number, row: number, col: number): number {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0 ? 1 : 0;
    case 1:
      return row % 2 === 0 ? 1 : 0;
    case 2:
      return col % 3 === 0 ? 1 : 0;
    case 3:
      return (row + col) % 3 === 0 ? 1 : 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0 ? 1 : 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0 ? 1 : 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0 ? 1 : 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0 ? 1 : 0;
    default:
      throw new Error(`Invalid mask ${mask}`);
  }
}

function getModule(matrix: QrMatrix, row: number, col: number): number {
  return matrix.modules[row * matrix.size + col];
}

function buildFunctionMask(version: number, size: number): Uint8Array {
  const fn = new Uint8Array(size * size);
  const mark = (r: number, c: number) => {
    if (r >= 0 && r < size && c >= 0 && c < size) fn[r * size + c] = 1;
  };

  // Finders + separators + format strips
  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < 9; c += 1) mark(r, c);
  }
  for (let r = 0; r < 9; r += 1) {
    for (let c = size - 8; c < size; c += 1) mark(r, c);
  }
  for (let r = size - 8; r < size; r += 1) {
    for (let c = 0; c < 9; c += 1) mark(r, c);
  }

  // Timing patterns
  for (let i = 0; i < size; i += 1) {
    mark(6, i);
    mark(i, 6);
  }

  // Alignment patterns
  const centers = ISO_ALIGNMENT_CENTERS[version];
  const last = centers.length - 1;
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          mark(centers[i] + dr, centers[j] + dc);
        }
      }
    }
  }

  // Version information blocks (V7+)
  if (version >= 7) {
    for (let a = 0; a < 6; a += 1) {
      for (let b = size - 11; b < size - 8; b += 1) {
        mark(a, b);
        mark(b, a);
      }
    }
  }

  return fn;
}

/**
 * Full independent ISO/IEC 18004 verifier & round-trip Byte-mode decoder.
 * Asserts structural patterns, BCH format/version parity, Reed-Solomon zero syndromes
 * across every interleaved block, pad byte conformance, and exact UTF-8 payload recovery.
 */
function verifyAndDecodeQrMatrix(matrix: QrMatrix): {
  decodedText: string;
  maskPattern: number;
  ecLevelBits: number;
} {
  const { version, size, modules } = matrix;
  expect(size).toBe(17 + 4 * version);
  expect(modules.length).toBe(size * size);
  for (let i = 0; i < modules.length; i += 1) {
    expect(modules[i] === 0 || modules[i] === 1).toBe(true);
  }

  // 1. Verify 3 finder patterns (7x7) and separators
  const finderOrigins: Array<[number, number]> = [
    [0, 0],
    [0, size - 7],
    [size - 7, 0]
  ];
  for (const [top, left] of finderOrigins) {
    for (let dr = -1; dr <= 7; dr += 1) {
      const r = top + dr;
      if (r < 0 || r >= size) continue;
      for (let dc = -1; dc <= 7; dc += 1) {
        const c = left + dc;
        if (c < 0 || c >= size) continue;
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const expected =
          inBox &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
            ? 1
            : 0;
        expect(getModule(matrix, r, c)).toBe(expected);
      }
    }
  }

  // 2. Verify timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    const expected = i % 2 === 0 ? 1 : 0;
    expect(getModule(matrix, 6, i)).toBe(expected);
    expect(getModule(matrix, i, 6)).toBe(expected);
  }

  // 3. Verify dark module
  expect(getModule(matrix, 4 * version + 9, 8)).toBe(1);

  // 4. Verify alignment patterns
  const centers = ISO_ALIGNMENT_CENTERS[version];
  const last = centers.length - 1;
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const expected = Math.max(Math.abs(dr), Math.abs(dc)) === 1 ? 0 : 1;
          expect(getModule(matrix, centers[i] + dr, centers[j] + dc)).toBe(expected);
        }
      }
    }
  }

  // 5. Read & verify BOTH format information copies + BCH(15,5) parity
  let fmt1 = 0;
  for (let i = 0; i <= 5; i += 1) fmt1 |= getModule(matrix, i, 8) << i;
  fmt1 |= getModule(matrix, 7, 8) << 6;
  fmt1 |= getModule(matrix, 8, 8) << 7;
  fmt1 |= getModule(matrix, 8, 7) << 8;
  for (let i = 9; i <= 14; i += 1) fmt1 |= getModule(matrix, 8, 14 - i) << i;

  let fmt2 = 0;
  for (let i = 0; i <= 7; i += 1) fmt2 |= getModule(matrix, 8, size - 1 - i) << i;
  for (let i = 8; i <= 14; i += 1) fmt2 |= getModule(matrix, size - 15 + i, 8) << i;

  expect(fmt1).toBe(fmt2);
  const unmaskedFmt = fmt1 ^ 0x5412;
  expect(bchRemainder(unmaskedFmt, 0x537, 10)).toBe(0);

  const formatData = unmaskedFmt >>> 10;
  const ecLevelBits = (formatData >>> 3) & 0b11;
  const maskPattern = formatData & 0b111;
  expect(ecLevelBits).toBe(0b00); // ECC Level M

  // 6. Read & verify BOTH version information copies + BCH(18,6) parity (V7+)
  if (version >= 7) {
    let verTopRight = 0;
    let verBottomLeft = 0;
    for (let i = 0; i < 18; i += 1) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      verTopRight |= getModule(matrix, a, b) << i;
      verBottomLeft |= getModule(matrix, b, a) << i;
    }
    expect(verTopRight).toBe(verBottomLeft);
    expect(bchRemainder(verTopRight, 0x1f25, 12)).toBe(0);
    expect(verTopRight >>> 12).toBe(version);
  }

  // 7. Extract and unmask bitstream in ISO zigzag order
  const fnMask = buildFunctionMask(version, size);
  const rawBits: number[] = [];
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const col = rightCol - dx;
        const idx = row * size + col;
        if (fnMask[idx] !== 0) continue;
        rawBits.push(modules[idx] ^ maskBit(maskPattern, row, col));
      }
    }
    upward = !upward;
  }

  const spec = ISO_TABLE9_M[version];
  expect(rawBits.length).toBeGreaterThanOrEqual(spec.totalCodewords * 8);
  expect(rawBits.length - spec.totalCodewords * 8).toBeLessThan(8);

  // Remainder bits must all be 0
  for (let i = spec.totalCodewords * 8; i < rawBits.length; i += 1) {
    expect(rawBits[i]).toBe(0);
  }

  const codewords = new Uint8Array(spec.totalCodewords);
  for (let i = 0; i < spec.totalCodewords; i += 1) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) {
      byte = (byte << 1) | rawBits[i * 8 + b];
    }
    codewords[i] = byte;
  }

  // 8. De-interleave into blocks and check Reed-Solomon syndromes
  const totalBlocks = spec.g1Blocks + spec.g2Blocks;
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  for (let b = 0; b < totalBlocks; b += 1) {
    dataBlocks.push([]);
    ecBlocks.push([]);
  }

  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  let cursor = 0;
  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      const limit = b < spec.g1Blocks ? spec.g1Data : spec.g2Data;
      if (i < limit) {
        dataBlocks[b].push(codewords[cursor]);
        cursor += 1;
      }
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      ecBlocks[b].push(codewords[cursor]);
      cursor += 1;
    }
  }
  expect(cursor).toBe(spec.totalCodewords);

  // Every block polynomial C(x) must evaluate to 0 at alpha^0 .. alpha^(ecPerBlock-1)
  for (let b = 0; b < totalBlocks; b += 1) {
    const blockBytes = [...dataBlocks[b], ...ecBlocks[b]];
    for (let rootExp = 0; rootExp < spec.ecPerBlock; rootExp += 1) {
      const x = gfPow(2, rootExp);
      let syndrome = 0;
      for (let i = 0; i < blockBytes.length; i += 1) {
        syndrome = gfMulBitwise(syndrome, x) ^ blockBytes[i];
      }
      expect(syndrome).toBe(0);
    }
  }

  // 9. Reassemble data bitstream and decode Byte-mode UTF-8 payload
  const dataBytes = Uint8Array.from(dataBlocks.flat());
  let bitPos = 0;
  const readBits = (count: number): number => {
    let val = 0;
    for (let i = 0; i < count; i += 1) {
      const bit = (dataBytes[bitPos >>> 3] >>> (7 - (bitPos & 7))) & 1;
      val = (val << 1) | bit;
      bitPos += 1;
    }
    return val;
  };

  const mode = readBits(4);
  expect(mode).toBe(0b0100); // Byte mode
  const countBits = version <= 9 ? 8 : 16;
  const byteLength = readBits(countBits);
  const payload = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i += 1) {
    payload[i] = readBits(8);
  }

  // Verify terminator bits (up to 4 zeros) and byte alignment zeros
  const remainingBits = dataBytes.length * 8 - bitPos;
  const termBits = Math.min(4, remainingBits);
  expect(readBits(termBits)).toBe(0);
  if ((bitPos & 7) !== 0) {
    expect(readBits(8 - (bitPos & 7))).toBe(0);
  }

  // Verify remaining pad codewords alternate 0xEC, 0x11
  let padIndex = 0;
  while (bitPos < dataBytes.length * 8) {
    expect(readBits(8)).toBe(padIndex % 2 === 0 ? 0xec : 0x11);
    padIndex += 1;
  }

  const decodedText = new TextDecoder("utf-8", { fatal: true }).decode(payload);
  return { decodedText, maskPattern, ecLevelBits };
}

describe("qrcode-svg (ISO/IEC 18004 zero-dependency encoder)", () => {
  it("selects the minimal ECC Level M version across V1, V2, V5, V7, V10, V14, and V20 boundaries", () => {
    const cases: Array<[number, number]> = [
      [1, 1],
      [14, 1],
      [15, 2],
      [26, 2],
      [84, 5],
      [122, 7],
      [123, 8],
      [180, 9],
      [181, 10],
      [213, 10],
      [214, 11],
      [362, 14],
      [666, 20]
    ];

    for (const [byteLen, expectedVersion] of cases) {
      const input = "a".repeat(byteLen);
      const matrix = encodeQrMatrix(input);
      expect(matrix.version).toBe(expectedVersion);
      expect(matrix.size).toBe(17 + 4 * expectedVersion);
      const { decodedText } = verifyAndDecodeQrMatrix(matrix);
      expect(decodedText).toBe(input);
    }
  });

  it("round-trips short strings, typical /手写签名 handoff URLs, long 250-byte URLs, and Chinese UTF-8", () => {
    const vectors = [
      "Hello, World!",
      "https://jgzg.example.com/%E6%89%8B%E5%86%99%E7%AD%BE%E5%90%8D?handoff=opaque-token-0123456789abcdef",
      "https://jgzg.example.com/手写签名?handoff=opaque-token-xyz",
      `https://jgzg.example.com/%E6%89%8B%E5%86%99%E7%AD%BE%E5%90%8D?handoff=${"A1b2C3d4E5".repeat(20)}`,
      "建工智管·手机扫码手写签名交接测试（支持UTF-8中文与符号：¥100,000.00）✅"
    ];

    for (const text of vectors) {
      const matrix = encodeQrMatrix(text);
      const result = verifyAndDecodeQrMatrix(matrix);
      expect(result.decodedText).toBe(text);
      expect(result.ecLevelBits).toBe(0b00);
      expect(result.maskPattern).toBeGreaterThanOrEqual(0);
      expect(result.maskPattern).toBeLessThanOrEqual(7);
    }
  });

  it("encodes BCH(18,6) version info accurately for Version 7+ (e.g. V7 = 0x07c94)", () => {
    const v7Matrix = encodeQrMatrix("x".repeat(122));
    expect(v7Matrix.version).toBe(7);
    const { size } = v7Matrix;

    let versionBits = 0;
    for (let i = 0; i < 18; i += 1) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      versionBits |= getModule(v7Matrix, a, b) << i;
    }
    expect(versionBits).toBe(0x07c94);
    expect(verifyAndDecodeQrMatrix(v7Matrix).decodedText).toBe("x".repeat(122));
  });

  it("renders a single-path SVG data URL without crispEdges whose path geometry matches the encoded matrix exactly", () => {
    const url = "https://jgzg.example.com/%E6%89%8B%E5%86%99%E7%AD%BE%E5%90%8D?handoff=token-2026";
    const matrix = encodeQrMatrix(url);
    const dataUrl = renderQrSvgDataUrl(url, { margin: 1, width: 240 });

    expect(dataUrl.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
    const svg = decodeURIComponent(dataUrl.slice("data:image/svg+xml;charset=utf-8,".length));

    const expectedViewBox = matrix.size + 2;
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('width="240" height="240"');
    expect(svg).toContain(`viewBox="0 0 ${expectedViewBox} ${expectedViewBox}"`);
    // Regression: forbid shape-rendering="crispEdges". WebKit/CoreGraphics disables antialiasing
    // for crispEdges, bloating dark paths and collapsing 1-module light gaps on 1x DPR displays
    // under fractional px/module scaling, causing Apple Vision / CoreImage decode failures.
    expect(svg).not.toContain("crispEdges");
    expect(svg).not.toContain("shape-rendering=");
    expect(svg).toContain('<rect width="100%" height="100%" fill="#ffffff"/>');

    // Reconstruct the bitmap directly from the SVG path runs and compare with matrix.modules
    const pathMatch = svg.match(/<path fill="#000000" d="([^"]+)"\/>/);
    expect(pathMatch).not.toBeNull();
    const reconstructed = new Uint8Array(matrix.size * matrix.size);
    const segmentRe = /M(\d+) (\d+)h(\d+)v1h-\3z/g;
    let match: RegExpExecArray | null;
    while ((match = segmentRe.exec(pathMatch![1])) !== null) {
      const x = Number(match[1]) - 1;
      const y = Number(match[2]) - 1;
      const runLen = Number(match[3]);
      for (let dx = 0; dx < runLen; dx += 1) {
        reconstructed[y * matrix.size + (x + dx)] = 1;
      }
    }
    expect(reconstructed).toEqual(matrix.modules);
  });

  it("supports default and custom margin/width SVG options", () => {
    const defaultSvg = decodeURIComponent(
      renderQrSvgDataUrl("abc").slice("data:image/svg+xml;charset=utf-8,".length)
    );
    expect(defaultSvg).toContain('width="240" height="240"');
    expect(defaultSvg).toContain('viewBox="0 0 23 23"'); // V1 (21) + 2 * default margin (1)

    const customSvg = decodeURIComponent(
      renderQrSvgDataUrl("abc", { margin: 4, width: 320 }).slice(
        "data:image/svg+xml;charset=utf-8,".length
      )
    );
    expect(customSvg).toContain('width="320" height="320"');
    expect(customSvg).toContain('viewBox="0 0 29 29"'); // V1 (21) + 2 * 4
  });

  it("throws descriptive errors for empty or oversized input", () => {
    expect(() => encodeQrMatrix("")).toThrow(/empty/i);
    expect(() => renderQrSvgDataUrl("")).toThrow(/empty/i);
    expect(() => encodeQrMatrix("a".repeat(667))).toThrow(/exceeds maximum capacity/i);
    expect(() => renderQrSvgDataUrl("汉".repeat(223))).toThrow(/exceeds maximum capacity/i); // 669 UTF-8 bytes
  });
});
