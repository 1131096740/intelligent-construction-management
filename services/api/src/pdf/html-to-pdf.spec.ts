import { BadRequestException } from "@nestjs/common";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import sharpModule = require("sharp");
import { pdfPublicTextItems } from "../approval/approval-pdf-text.test-support";
import {
  DEFAULT_CJK_FONT_STACK,
  DEFAULT_SERIF_TITLE_FONT_STACK,
  OFFLINE_PDF_CSP_META,
  PDF_FOOTER_SYSTEM_FONT_STACK,
  PDF_LATIN_UNICODE_RANGE,
  detectRasterImageMime,
  escapeHtml,
  formatMultilineHtml,
  getBundledPdfLatinFontFaceCss,
  getOptionalInlineFontFaceCss,
  renderOfflineHtmlToPdf,
  validateRasterImageToDataUri
} from "./html-to-pdf";
import { sharedChromiumPool } from "./shared-chromium.service";
import {
  VOUCHER_EMPTY_TEXT,
  VOUCHER_PDF_TOKENS,
  buildPdfHeaderTemplate,
  buildPdfPageNumberFooterTemplate,
  buildVoucherBaseCss,
  formatVoucherCurrency,
  formatVoucherDisplay
} from "./voucher-pdf-styles";

const sharp = sharpModule as unknown as typeof import("sharp").default;

describe("html-to-pdf shared helper", () => {
  afterAll(async () => {
    await sharedChromiumPool.close();
  });

  it("escapes HTML special characters and formats multiline strings safely", () => {
    expect(escapeHtml(`<script>alert("x" & 'y')</script>`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;"
    );
    expect(escapeHtml(null)).toBe("");
    expect(formatMultilineHtml("第一行\r\n第二行\n第三行")).toBe("第一行<br/>第二行<br/>第三行");
  });

  it("validates PNG/JPEG raster images and rejects corrupted buffers", async () => {
    const png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "#123456" }
    })
      .png()
      .toBuffer();
    expect(detectRasterImageMime(png)).toBe("image/png");
    const uri = await validateRasterImageToDataUri(png, { invalidMessage: "bad image" });
    expect(uri.startsWith("data:image/png;base64,")).toBe(true);

    await expect(
      validateRasterImageToDataUri(Buffer.from("not-an-image"), {
        invalidMessage: "签名图片损坏",
        asBadRequest: true
      })
    ).rejects.toThrow(BadRequestException);

    // Valid PNG magic header followed by truncated garbage must fail decoding
    const corruptPng = Buffer.concat([png.subarray(0, 16), Buffer.from("corrupt")]);
    await expect(
      validateRasterImageToDataUri(corruptPng, { invalidMessage: "证据图片损坏" })
    ).rejects.toThrow("证据图片损坏");
  });

  it("renders offline HTML to exact page size with normalized CJK text and fitSinglePage", async () => {
    const rows = Array.from({ length: 22 }, (_, i) => `<div style="height:24pt;">第 ${i + 1} 行：工程款项核对 &lt;A&amp;B&gt;</div>`).join("");
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8" />${OFFLINE_PDF_CSP_META}<style>
      @page { size: 595.28pt 419.53pt; margin: 16pt; }
      body { margin: 0; font-family: ${DEFAULT_CJK_FONT_STACK}; font-size: 9pt; }
    </style></head><body>${rows}</body></html>`;

    const pdfBytes = await renderOfflineHtmlToPdf(html, {
      pageSize: { width: 595.28, height: 419.53 },
      fitSinglePage: true,
      normalizeBoxes: true,
      useObjectStreams: false
    });

    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBe(1);
    const page = doc.getPage(0);
    expect(page.getSize().width).toBeCloseTo(595.28, 2);
    expect(page.getSize().height).toBeCloseTo(419.53, 2);
    expect(page.getMediaBox()).toEqual(page.getCropBox());
    expect(page.getRotation().angle).toBe(0);

    const compact = pdfPublicTextItems(pdfBytes).map((item) => item.text).join("").replace(/\s+/gu, "");
    expect(compact).toContain("第1行：工程款项核对<A&B>");
    expect(compact).toContain("第22行：工程款项核对<A&B>");
  });

  it("loads and caches bundled lightweight OFL 1.1 Latin/digit woff2 fonts (<500 KB total) with strict unicode-range", async () => {
    const fontsDir = resolve(__dirname, "../../assets/fonts");
    const fontFiles = [
      "inter-latin-digits-var.woff2",
      "jg-serif-latin-regular.woff2",
      "jg-serif-latin-bold.woff2"
    ];
    let totalBytes = 0;
    for (const file of fontFiles) {
      const info = await stat(resolve(fontsDir, file));
      expect(info.size).toBeGreaterThan(1_000);
      totalBytes += info.size;
    }
    expect(totalBytes).toBeLessThan(500 * 1024);
    await expect(stat(resolve(fontsDir, "LICENSE-FONTS.txt"))).resolves.toBeDefined();
    await expect(stat(resolve(fontsDir, "NotoSansSC-Regular.otf"))).resolves.toBeDefined();

    const css1 = await getBundledPdfLatinFontFaceCss();
    const css2 = await getBundledPdfLatinFontFaceCss();
    expect(css1).toBe(css2);
    expect(css1).toContain('font-family: "JG PDF Inter"');
    expect(css1).toContain('font-family: "JG PDF Serif"');
    expect(css1).toContain("data:font/woff2;base64,");
    expect(css1).toContain(`unicode-range: ${PDF_LATIN_UNICODE_RANGE}`);
    // Never intercept CJK ideographs, fullwidth yen, em-dash, or ellipsis
    expect(PDF_LATIN_UNICODE_RANGE).not.toContain("4E00");
    expect(PDF_LATIN_UNICODE_RANGE).not.toContain("FFE5");
    expect(PDF_LATIN_UNICODE_RANGE).not.toContain("2014");
    expect(PDF_LATIN_UNICODE_RANGE).not.toContain("2026");

    const parseStack = (stack: string) =>
      stack.split(",").map((item) => item.trim().replace(/^["']|["']$/gu, ""));

    expect(DEFAULT_CJK_FONT_STACK.startsWith('"JG PDF Inter"')).toBe(true);
    expect(DEFAULT_SERIF_TITLE_FONT_STACK.startsWith('"Liberation Serif", "JG PDF Serif"')).toBe(true);
    expect(PDF_FOOTER_SYSTEM_FONT_STACK).toContain("Noto Sans SC");

    // Sans-serif stacks must prioritize full-weight system CJK fonts ahead of Regular-only "Noto Sans SC"
    for (const stack of [
      DEFAULT_CJK_FONT_STACK,
      PDF_FOOTER_SYSTEM_FONT_STACK,
      VOUCHER_PDF_TOKENS.monoFontStack
    ]) {
      const fonts = parseStack(stack);
      const notoSansCjkIdx = fonts.indexOf("Noto Sans CJK SC");
      const sourceHanSansIdx = fonts.indexOf("Source Han Sans SC");
      const notoSansScIdx = fonts.indexOf("Noto Sans SC");
      expect(notoSansCjkIdx).toBeGreaterThan(-1);
      expect(sourceHanSansIdx).toBeGreaterThan(-1);
      expect(notoSansScIdx).toBeGreaterThan(-1);
      expect(notoSansCjkIdx).toBeLessThan(notoSansScIdx);
      expect(sourceHanSansIdx).toBeLessThan(notoSansScIdx);
    }

    // Serif title stack must keep Songti/Serif CJK fonts strictly ahead of any sans-serif CJK fallback
    const serifFonts = parseStack(DEFAULT_SERIF_TITLE_FONT_STACK);
    const serifNotoCjkIdx = serifFonts.indexOf("Noto Serif CJK SC");
    const serifSourceHanIdx = serifFonts.indexOf("Source Han Serif SC");
    const serifSongtiIdx = serifFonts.indexOf("Songti SC");
    const serifSimSunIdx = serifFonts.indexOf("SimSun");
    const serifFallbackSansCjkIdx = serifFonts.indexOf("Noto Sans CJK SC");
    const serifFallbackSansScIdx = serifFonts.indexOf("Noto Sans SC");
    expect(serifSongtiIdx).toBeGreaterThan(-1);
    expect(serifNotoCjkIdx).toBeGreaterThan(-1);
    expect(serifSourceHanIdx).toBeGreaterThan(-1);
    expect(serifSimSunIdx).toBeGreaterThan(-1);
    expect(serifFallbackSansCjkIdx).toBeGreaterThan(-1);
    expect(serifFallbackSansScIdx).toBeGreaterThan(-1);
    expect(serifSongtiIdx).toBeLessThan(serifFallbackSansCjkIdx);
    expect(serifNotoCjkIdx).toBeLessThan(serifFallbackSansCjkIdx);
    expect(serifSourceHanIdx).toBeLessThan(serifFallbackSansCjkIdx);
    expect(serifSimSunIdx).toBeLessThan(serifFallbackSansCjkIdx);
    expect(serifFallbackSansCjkIdx).toBeLessThan(serifFallbackSansScIdx);

    const optionalCss = await getOptionalInlineFontFaceCss();
    expect(optionalCss).toContain('font-family: "JG PDF Inter"');
  });

  it("provides shared V3 voucher CSS base, formatting helpers, and multi-page Chromium header/footer pagination", async () => {
    expect(formatVoucherDisplay("")).toBe(VOUCHER_EMPTY_TEXT);
    expect(formatVoucherDisplay(null)).toBe("—");
    expect(formatVoucherDisplay(" 正常文本 ")).toBe("正常文本");
    expect(formatVoucherCurrency("12,500.00")).toBe("¥12,500.00");
    expect(formatVoucherCurrency("￥12,500.00")).toBe("¥12,500.00");
    expect(formatVoucherCurrency("-12,500.00")).toBe("-¥12,500.00");
    expect(formatVoucherCurrency("¥-12,500.00")).toBe("-¥12,500.00");

    const css = buildVoucherBaseCss();
    expect(css).toContain("border-collapse: separate");
    expect(css).toContain("#111827");
    expect(css).toContain("#475569");
    expect(css).toContain("#f1f5f9");
    expect(css).toContain("#f8fafc");
    expect(css).toContain("tabular-nums lining-nums");
    expect(css).toContain('"tnum" 1, "lnum" 1');
    expect(css).toContain("line-break: strict");
    expect(css).toContain("orphans: 3");
    expect(css).toContain("widows: 3");

    const headerTpl = buildPdfHeaderTemplate({
      leftText: "测试凭证",
      rightText: "单号：TEST-001"
    });
    const footerTpl = buildPdfPageNumberFooterTemplate({ fontSize: "7.5pt" });
    expect(headerTpl).toContain("单号：TEST-001");
    expect(footerTpl).toContain("font-size:7.5pt");
    expect(footerTpl).toContain("pageNumber");
    expect(footerTpl).toContain("totalPages");

    const fontFaceCss = await getOptionalInlineFontFaceCss();
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8" />${OFFLINE_PDF_CSP_META}<style>
      ${fontFaceCss}
      @page { size: 595.28pt 841.89pt; margin: 14mm 12mm 14mm 12mm; }
      ${css}
    </style></head><body>
      <div class="v-sheet"><h1 class="v-title">第一页凭证</h1><p class="v-amount">¥12,345.67</p></div>
      <div style="page-break-before:always;" class="v-sheet"><h1 class="v-title">第二页凭证</h1><p class="v-amount">¥89,012.34</p></div>
    </body></html>`;

    const pdfBytes = await renderOfflineHtmlToPdf(html, {
      pageSize: { width: 595.28, height: 841.89 },
      displayHeaderFooter: true,
      headerTemplate: headerTpl,
      footerTemplate: footerTpl,
      margin: { top: "14mm", right: "12mm", bottom: "14mm", left: "12mm" }
    });
    const doc = await PDFDocument.load(pdfBytes);
    expect(doc.getPageCount()).toBe(2);
    const items = pdfPublicTextItems(pdfBytes);
    const page1 = items.filter((i) => i.page === 1).map((i) => i.text).join("").replace(/\s+/gu, "");
    const page2 = items.filter((i) => i.page === 2).map((i) => i.text).join("").replace(/\s+/gu, "");
    expect(page1).toContain("单号：TEST-001");
    expect(page1).toContain("第1页/共2页");
    expect(page1).toContain("¥12,345.67");
    expect(page2).toContain("单号：TEST-001");
    expect(page2).toContain("第2页/共2页");
    expect(page2).toContain("¥89,012.34");
  });

  it("keeps CJK + ASCII space + middot and Latin digits + space + 元 cohesive across mixed-font PDF runs", async () => {
    const fontFaceCss = await getOptionalInlineFontFaceCss();
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8" />${OFFLINE_PDF_CSP_META}<style>
      ${fontFaceCss}
      @page { size: 595pt 420pt; margin: 40pt; }
      body { margin: 0; font-family: ${DEFAULT_CJK_FONT_STACK}; font-size: 11pt; }
      h1 { font-size: 15pt; font-weight: 400; margin: 0 0 10pt 0; }
    </style></head><body>
      <h1>历史合同接管 · 期初结算确认依据</h1>
      <p>接管前历史已结算金额：1410175.88 元</p>
      <p>接管前历史已付金额：1180000.00 元</p>
    </body></html>`;

    const pdfBytes = await renderOfflineHtmlToPdf(html, {
      pageSize: { width: 595, height: 420 }
    });
    const extracted = pdfPublicTextItems(pdfBytes)
      .map((item) => item.text)
      .join("\n");
    expect(extracted).toContain("历史合同接管 · 期初结算确认依据");
    expect(extracted).toContain("1410175.88 元");
    expect(extracted).toContain("1180000.00 元");
  });
});
