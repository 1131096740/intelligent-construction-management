import { BadRequestException } from "@nestjs/common";
import { PDFDocument } from "pdf-lib";
import sharpModule = require("sharp");
import { pdfPublicTextItems } from "../approval/approval-pdf-text.test-support";
import {
  DEFAULT_CJK_FONT_STACK,
  OFFLINE_PDF_CSP_META,
  detectRasterImageMime,
  escapeHtml,
  formatMultilineHtml,
  renderOfflineHtmlToPdf,
  validateRasterImageToDataUri
} from "./html-to-pdf";
import { sharedChromiumPool } from "./shared-chromium.service";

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
});
