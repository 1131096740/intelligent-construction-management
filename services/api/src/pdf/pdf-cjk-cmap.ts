import { decodePDFRawStream, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";

const CJK_RADICAL_SUPPLEMENT_MAP: Readonly<Record<number, number>> = {
  0x2e9f: 0x6bcd, // ⺟ -> 母
  0x2ea0: 0x6c11, // ⺠ -> 民
  0x2ea9: 0x738b, // ⺩ -> 王
  0x2eab: 0x76ee, // ⺫ -> 目
  0x2eb4: 0x7f51, // ⺴ -> 网
  0x2ebc: 0x8089, // ⺼ -> 肉
  0x2ec4: 0x897f, // ⻄ -> 西
  0x2ec5: 0x89c1, // ⻅ -> 见
  0x2ec6: 0x89d2, // ⻆ -> 角
  0x2ec9: 0x8d1d, // ⻉ -> 贝
  0x2ecb: 0x8f66, // ⻋ -> 车
  0x2ed1: 0x9577, // ⻑ -> 長
  0x2ed3: 0x957f, // ⻓ -> 长
  0x2ed4: 0x95e8, // ⻔ -> 门
  0x2ed8: 0x9752, // ⻘ -> 青
  0x2ed9: 0x97e6, // ⻙ -> 韦
  0x2eda: 0x9875, // ⻚ -> 页
  0x2edb: 0x98ce, // ⻛ -> 风
  0x2edc: 0x98de, // ⻜ -> 飞
  0x2ee2: 0x9a6c, // ⻢ -> 马
  0x2ee3: 0x9aa8, // ⻣ -> 骨
  0x2ee4: 0x9b3c, // ⻤ -> 鬼
  0x2ee5: 0x9c7c, // ⻥ -> 鱼
  0x2ee6: 0x9e1f, // ⻦ -> 鸟
  0x2ee7: 0x5364, // ⻧ -> 卤
  0x2ee8: 0x9ea6, // ⻨ -> 麦
  0x2ee9: 0x9ec4, // ⻩ -> 黄
  0x2eeb: 0x6589, // ⻫ -> 齊
  0x2eec: 0x9f50, // ⻬ -> 齐
  0x2eed: 0x6b6f, // ⻭ -> 歯
  0x2eee: 0x9f7f, // ⻮ -> 齿
  0x2eef: 0x7adc, // ⻯ -> 竜
  0x2ef0: 0x9f99, // ⻰ -> 龙
  0x2ef3: 0x9f9f // ⻳ -> 龟
};

function normalizeCjkRadicalCodePoint(cp: number): number {
  if (cp >= 0x2f00 && cp <= 0x2fd5) {
    const normalized = String.fromCodePoint(cp).normalize("NFKC");
    if (normalized.length === 1) {
      return normalized.codePointAt(0) ?? cp;
    }
  }
  return CJK_RADICAL_SUPPLEMENT_MAP[cp] ?? cp;
}

function formatHex4(cp: number): string {
  return cp.toString(16).toUpperCase().padStart(4, "0");
}

function normalizeToUnicodeCmapText(cmap: string): string {
  let updated = cmap.replace(/beginbfchar([\s\S]*?)endbfchar/g, (_match, body: string) => {
    const rewritten = body.replace(
      /(<[0-9A-Fa-f]+>\s*)<([0-9A-Fa-f]{4})>/g,
      (entry, src: string, dstHex: string) => {
        const cp = parseInt(dstHex, 16);
        const normalized = normalizeCjkRadicalCodePoint(cp);
        return normalized === cp ? entry : `${src}<${formatHex4(normalized)}>`;
      }
    );
    return `beginbfchar${rewritten}endbfchar`;
  });

  updated = updated.replace(/beginbfrange([\s\S]*?)endbfrange/g, (_match, body: string) => {
    const rewritten = body
      .replace(
        /(<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>\s*)\[([^\]]+)\]/g,
        (_entry, prefix: string, list: string) => {
          const mappedList = list.replace(/<([0-9A-Fa-f]{4})>/g, (token, hex: string) => {
            const cp = parseInt(hex, 16);
            const normalized = normalizeCjkRadicalCodePoint(cp);
            return normalized === cp ? token : `<${formatHex4(normalized)}>`;
          });
          return `${prefix}[${mappedList}]`;
        }
      )
      .replace(
        /(<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*)<([0-9A-Fa-f]{4})>/g,
        (entry, prefix: string, startHex: string, endHex: string, dstHex: string) => {
          const start = parseInt(startHex, 16);
          const end = parseInt(endHex, 16);
          const dst = parseInt(dstHex, 16);
          const count = end - start + 1;
          if (count <= 0 || count > 256) return entry;
          let changed = false;
          const mapped: string[] = [];
          for (let offset = 0; offset < count; offset += 1) {
            const cp = dst + offset;
            const normalized = normalizeCjkRadicalCodePoint(cp);
            if (normalized !== cp) changed = true;
            mapped.push(`<${formatHex4(normalized)}>`);
          }
          return changed ? `${prefix}[${mapped.join(" ")}]` : entry;
        }
      );
    return `beginbfrange${rewritten}endbfrange`;
  });

  return updated;
}

/**
 * Chromium/Skia 嵌入 NotoSansSC-Regular.otf 时，共享字形（方/目/人/金/用/工/日/民/见/长/页等）
 * 的 ToUnicode CMap 会优先映射到低位康熙部首（U+2E80..U+2FD5），导致 PDF 文本复制与搜索异常。
 * 这里将 ToUnicode CMap 中的康熙/CJK 部首统一归一化为标准中文汉字码位。
 */
export function normalizePdfToUnicodeCmaps(pdf: PDFDocument): void {
  for (const [ref, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    if (object.getContentsSize() > 128_000) continue;
    let decoded: Uint8Array;
    try {
      const filter = object.dict.get(PDFName.of("Filter"))?.toString();
      if (filter && filter !== "/FlateDecode") continue;
      decoded = filter === "/FlateDecode" ? decodePDFRawStream(object).decode() : object.getContents();
    } catch {
      continue;
    }
    const text = Buffer.from(decoded).toString("latin1");
    if (!text.includes("begincmap") || !text.includes("endcmap")) continue;
    const normalized = normalizeToUnicodeCmapText(text);
    if (normalized === text) continue;
    const replacement = pdf.context.flateStream(Buffer.from(normalized, "latin1"));
    pdf.context.assign(ref, replacement);
  }
}
