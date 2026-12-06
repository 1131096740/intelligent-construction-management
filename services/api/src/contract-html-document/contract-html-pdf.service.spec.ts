import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { decodePDFRawStream, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import sharpModule = require("sharp");
import { ContractHtmlPdfService, findContractChromiumExecutable } from "./contract-html-pdf.service";

const sharp = sharpModule as unknown as typeof import("sharp").default;

describe("合同正文 A4 PDF", () => {
  jest.setTimeout(65_000);

  it("在真实 Chromium 中打印中文多页，阻断外部请求，并产生稳定的字节", async () => {
    expect(await findContractChromiumExecutable()).toBeTruthy();
    const browserPdf = new ContractHtmlPdfService();
    let requests = 0;
    const server = createServer((_req, res) => { requests += 1; res.end("unexpected"); });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const target = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const html = `<h1>材料采购合同</h1><link rel="stylesheet" href="${target}"><img src="${target}">
        <script>fetch("${target}")</script><div style="background:url(${target})"><h2>一、合同双方</h2></div>
        <table><thead><tr><th>项目名称</th><th>价款</th></tr></thead><tbody>
        ${"<tr><td>工程项目钢材</td><td>人民币壹佰元整</td></tr>".repeat(38)}
        </tbody></table><h2>二、合同签署</h2><p>甲方盖章、乙方盖章</p>`;
      const [first, second] = await Promise.all([browserPdf.render(html), browserPdf.render(html)]);
      expect(first.subarray(0, 5).toString()).toBe("%PDF-");
      expect(second.equals(first)).toBe(true);
      const pdf = await PDFDocument.load(first);
      expect(pdf.getPageCount()).toBeGreaterThan(1);
      for (const page of pdf.getPages()) {
        expect(page.getWidth()).toBeCloseTo(595, 0);
        expect(page.getHeight()).toBeCloseTo(842, 0);
      }
      const resources = pdf.getPage(0).node.Resources();
      expect(resources?.toString()).toContain("/Font");
      const fontMaps = pdf.context.enumerateIndirectObjects()
        .map(([, object]) => object)
        .filter((object): object is PDFRawStream => object instanceof PDFRawStream &&
          object.dict.get(PDFName.of("Filter"))?.toString() === "/FlateDecode" &&
          object.getContentsSize() < 32_000)
        .map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString())
        .filter((value) => value.includes("begincmap"))
        .join("\n");
      // 第、页、共 only appear in the printed margin, proving the Chinese footer was embedded.
      for (const codePoint of ["7B2C", "5171"]) expect(fontMaps.toUpperCase()).toContain(`<${codePoint}>`);
      expect(fontMaps).toMatch(/<(?:9875|2eda)>/iu);
      expect(requests).toBe(0);
    } finally {
      await browserPdf.onModuleDestroy();
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("自动将上传的资质 PDF 和图片作为 A4 附页拼接在合同正文 PDF 末尾", async () => {
    const browserPdf = new ContractHtmlPdfService();
    try {
      const attachmentPdf = await PDFDocument.create();
      attachmentPdf.addPage([595.28, 841.89]);
      attachmentPdf.addPage([595.28, 841.89]);
      const attachmentPdfBytes = Buffer.from(await attachmentPdf.save());
      const tinyPng = await sharp({
        create: { width: 240, height: 120, channels: 3, background: { r: 30, g: 120, b: 200 } }
      }).png().toBuffer();
      const html = "<h1>材料采购合同</h1><h2>合同附件清单</h2><ol><li>附件1：营业执照.pdf</li><li>附件2：资质照片.png</li></ol>";
      const bodyOnly = await PDFDocument.load(await browserPdf.render(html));
      const merged = await PDFDocument.load(await browserPdf.render(html, [
        { originalName: "营业执照.pdf", mimeType: "application/pdf", buffer: attachmentPdfBytes },
        { originalName: "资质照片.png", mimeType: "image/png", buffer: tinyPng }
      ]));
      expect(merged.getPageCount()).toBe(bodyOnly.getPageCount() + 3);
      const imagePage = merged.getPage(merged.getPageCount() - 1);
      expect(imagePage.getWidth()).toBeCloseTo(842, 0);
      expect(imagePage.getHeight()).toBeCloseTo(595, 0);
    } finally {
      await browserPdf.onModuleDestroy();
    }
  });
});
