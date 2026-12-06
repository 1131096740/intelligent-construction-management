import { BadRequestException, Injectable, Logger, ServiceUnavailableException, type OnModuleDestroy } from "@nestjs/common";
import { access, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import sharpModule = require("sharp");
import { sanitizeContractHtml } from "./contract-html-sanitizer";

const sharp = sharpModule as unknown as typeof import("sharp").default;

export interface ContractPdfAttachment {
  originalName: string;
  mimeType: string;
  buffer: Buffer;
}

const A4_PORTRAIT: readonly [number, number] = [595.28, 841.89];
const A4_LANDSCAPE: readonly [number, number] = [841.89, 595.28];
const ATTACHMENT_MARGIN = 36;

const SYSTEM_CHROMIUM = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome"
];
const FONT_PATH = resolve(__dirname, "../../assets/fonts/NotoSansSC-Regular.otf");
const PDF_EPOCH = new Date("2000-01-01T00:00:00.000Z");

export async function findContractChromiumExecutable() {
  const candidates = [process.env.CHROME_EXECUTABLE_PATH?.trim(), chromium.executablePath(), ...SYSTEM_CHROMIUM];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Continue to the next installed executable.
    }
  }
  return null;
}

function printDocument(html: string, fontFace: string) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <style>
    ${fontFace}
    @page {
      size: A4; margin: 22mm 18mm 22mm 18mm;
      @bottom-center {
        content: "第 " counter(page) " 页 / 共 " counter(pages) " 页";
        font: 9pt "Contract Chinese", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
      }
    }
    * { box-sizing: border-box; }
    body { margin: 0; color: #141414; font: 11pt/1.65 "Contract Chinese", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-synthesis: weight style; overflow-wrap: anywhere; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    h1,h2,h3,h4 { line-height: 1.4; margin: 4mm 0 2mm; break-after: avoid; }
    h1 { font-size: 20pt; } h2 { font-size: 14pt; } h3 { font-size: 12pt; } h4 { font-size: 11pt; }
    .contract-title { text-align: center; margin-top: 0; }
    .contract-meta { margin-bottom: 5mm; }
    p { margin: 0 0 2mm; orphans: 2; widows: 2; }
    ol,ul { padding-left: 8mm; margin: 2mm 0 3mm; }
    li > p, td p, th p { margin: 0; }
    blockquote { border-left: 1pt solid #777; padding-left: 3mm; margin-left: 0; }
    table { width: 100%; max-width: 100%; table-layout: fixed; border-collapse: collapse; margin: 2.5mm 0 4mm; }
    thead { display: table-header-group; } tfoot { display: table-footer-group; }
    tr { break-inside: avoid; }
    th,td { border: .5pt solid #4b4b4b; padding: 1.5mm 2mm; text-align: left; vertical-align: top; }
    th { background: #f1f1f1; font-weight: 700; }
    .bill-table { font-size: 9.5pt; }
    .info-table tr > :first-child { width: 28%; }
    .bill-table tr > :first-child { width: 9%; }
    .notion-bill-table { font-size: 9pt; line-height: 1.35; }
    .notion-bill-table th, .notion-bill-table td { padding: 1mm; overflow-wrap: anywhere; }
    .notion-bill-table tr > :first-child { width: auto; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :first-child { width: 12%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :nth-child(2),
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :nth-child(11) { width: 9%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :nth-child(3) { width: 4%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :is(:nth-child(4), :nth-child(5)) { width: 6%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :is(:nth-child(6), :nth-child(7)) { width: 10.5%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :is(:nth-child(8), :nth-child(9), :nth-child(10)) { width: 11%; }
    .signature-table { break-inside: avoid; }
    .signature-table td { width: 50%; height: 32mm; padding: 3mm; }
    .signature-table p { margin-bottom: 4mm; }
    .contract-page-break { break-before: page; }
  </style></head><body>${html}</body></html>`;
}

@Injectable()
export class ContractHtmlPdfService implements OnModuleDestroy {
  private readonly logger = new Logger(ContractHtmlPdfService.name);
  private browser: Browser | undefined;
  private fontFace: Promise<string> | undefined;
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  private closing = false;

  async render(html: string, attachments: readonly ContractPdfAttachment[] = []): Promise<Buffer> {
    if (this.closing || this.pending >= 8) {
      throw new ServiceUnavailableException("正文 PDF 正在处理，请稍后重试");
    }
    const sanitized = sanitizeContractHtml(html);
    this.pending += 1;
    const task = this.queue.then(() => this.renderQueued(sanitized.html, attachments));
    this.queue = task.then(() => undefined, () => undefined);
    try {
      return await task;
    } finally {
      this.pending -= 1;
    }
  }

  private async renderQueued(html: string, attachments: readonly ContractPdfAttachment[]) {
    let context: BrowserContext | undefined;
    let pdfTimeout: NodeJS.Timeout | undefined;
    try {
      if (this.closing) throw new ServiceUnavailableException("正文 PDF 服务正在重启，请稍后重试");
      if (!this.browser?.isConnected()) {
        const executablePath = await findContractChromiumExecutable();
        if (!executablePath) throw new ServiceUnavailableException("正文 PDF 服务暂未就绪，请联系管理员");
        this.browser = await chromium.launch({
          executablePath,
          timeout: 15_000,
          args: ["--disable-background-networking", "--disable-component-update", "--no-proxy-server"]
        });
      }
      this.fontFace ??= readFile(FONT_PATH).then(
        (font) => `@font-face { font-family: "Contract Chinese"; src: url(data:font/otf;base64,${font.toString("base64")}) format("opentype"); font-display: block; }`,
        () => ""
      );
      context = await this.browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block", offline: true });
      const page = await context.newPage();
      await page.route("**/*", (route) => route.abort());
      await page.setContent(printDocument(html, await this.fontFace), { waitUntil: "load", timeout: 15_000 });
      const bytes = await Promise.race([
        page.pdf({ preferCSSPageSize: true, printBackground: true }),
        new Promise<never>((_resolve, reject) => {
          pdfTimeout = setTimeout(() => reject(new Error("正文 PDF 生成超时")), 20_000);
        })
      ]);
      const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
      for (const attachment of attachments) {
        await this.appendAttachment(pdf, attachment);
      }
      pdf.setCreationDate(PDF_EPOCH);
      pdf.setModificationDate(PDF_EPOCH);
      return Buffer.from(await pdf.save());
    } catch (error) {
      await this.closeBrowser();
      if (error instanceof ServiceUnavailableException || error instanceof BadRequestException) throw error;
      this.logger.error("生成合同正文 PDF 失败");
      throw new ServiceUnavailableException("正文 PDF 生成失败，请稍后重试");
    } finally {
      clearTimeout(pdfTimeout);
      await context?.close().catch(() => this.logger.warn("关闭合同正文打印页面失败"));
    }
  }

  private async appendAttachment(pdf: PDFDocument, attachment: ContractPdfAttachment) {
    try {
      if (attachment.mimeType === "application/pdf") {
        const source = await PDFDocument.load(attachment.buffer, { ignoreEncryption: true, updateMetadata: false });
        const pages = await pdf.copyPages(source, source.getPageIndices());
        for (const page of pages) pdf.addPage(page);
        return;
      }
      if (/^image\/(jpeg|png|webp)$/iu.test(attachment.mimeType)) {
        const pipeline = sharp(attachment.buffer).rotate().resize(2400, 2400, { fit: "inside", withoutEnlargement: true });
        const embedded = attachment.mimeType === "image/jpeg"
          ? await pdf.embedJpg(await pipeline.jpeg({ quality: 88 }).toBuffer())
          : await pdf.embedPng(await pipeline.png().toBuffer());
        const [pageWidth, pageHeight] = embedded.width > embedded.height * 1.15 ? A4_LANDSCAPE : A4_PORTRAIT;
        const maxWidth = pageWidth - ATTACHMENT_MARGIN * 2;
        const maxHeight = pageHeight - ATTACHMENT_MARGIN * 2;
        const scale = Math.min(maxWidth / embedded.width, maxHeight / embedded.height);
        const drawWidth = embedded.width * scale;
        const drawHeight = embedded.height * scale;
        const page = pdf.addPage([pageWidth, pageHeight]);
        page.drawImage(embedded, {
          x: (pageWidth - drawWidth) / 2,
          y: (pageHeight - drawHeight) / 2,
          width: drawWidth,
          height: drawHeight
        });
      }
    } catch {
      throw new BadRequestException("资质附件无法合并进合同正文，请确认附件未加密且文件完好");
    }
  }

  private async closeBrowser() {
    const browser = this.browser;
    this.browser = undefined;
    await browser?.close().catch(() => this.logger.warn("关闭合同正文打印程序失败"));
  }

  async onModuleDestroy() {
    this.closing = true;
    await this.queue;
    await this.closeBrowser();
  }
}
