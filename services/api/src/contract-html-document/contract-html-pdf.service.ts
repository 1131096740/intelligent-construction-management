import { BadRequestException, Injectable, Logger, ServiceUnavailableException, type OnModuleDestroy } from "@nestjs/common";
import { access, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import sharpModule = require("sharp");
import { sanitizeContractHtml, escapeContractHtml } from "./contract-html-sanitizer";

const sharp = sharpModule as unknown as typeof import("sharp").default;

export interface ContractPdfAttachment {
  originalName: string;
  mimeType: string;
  buffer: Buffer;
}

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
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <style>
    ${fontFace}
    @page {
      size: A4; margin: 25mm 30mm 25mm 30mm;
      @bottom-center {
        content: "第 " counter(page) " 页 / 共 " counter(pages) " 页";
        font: 9pt "Times New Roman", "仿宋_GB2312", "FangSong_GB2312", "FangSong", "STFangsong", "Contract Chinese", serif;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; color: #000000;
      font-family: "Times New Roman", "仿宋_GB2312", "FangSong_GB2312", "FangSong", "STFangsong", "Songti SC", "Contract Chinese", serif;
      font-size: 14pt; line-height: 25pt;
      font-synthesis: weight style; overflow-wrap: anywhere; -webkit-print-color-adjust: exact; print-color-adjust: exact;
    }
    h1,h2,h3,h4 { margin: 0; line-height: 25pt; break-after: avoid; font-weight: 400; }
    h1 {
      font-family: "Times New Roman", "方正小标宋简体", "FZXiaoBiaoSong-B05S", "Songti SC", "STSong", "SimSun", "Contract Chinese", serif;
      font-size: 22pt; line-height: 25pt; text-align: center; text-indent: 0; margin: 0 0 12pt;
    }
    h2 {
      font-family: "Times New Roman", "方正黑体简体", "FZHei-B01S", "黑体", "SimHei", "Heiti SC", "STHeiti", "Contract Chinese", sans-serif;
      font-size: 14pt; font-weight: 400; text-indent: 2em; margin-top: 6pt;
    }
    h3 {
      font-family: "Times New Roman", "楷体_GB2312", "KaiTi_GB2312", "KaiTi", "Kaiti SC", "STKaiti", "Contract Chinese", serif;
      font-size: 14pt; text-indent: 2em;
    }
    h4 { font-size: 14pt; text-indent: 2em; }
    .contract-title { text-align: center; text-indent: 0; }
    .contract-meta { text-indent: 0; text-align: left; margin: 0; }
    p { margin: 0; text-indent: 2em; text-align: justify; text-justify: inter-ideograph; line-break: strict; line-height: 25pt; }
    ol,ul { padding-left: 2em; margin: 0; }
    li { line-height: 25pt; text-align: justify; }
    li > p { margin: 0; text-indent: 0; }
    blockquote { border-left: 1pt solid #666; padding-left: 3mm; margin: 0; }
    table {
      width: 100%; max-width: 100%; table-layout: fixed; border-collapse: collapse; margin: 6pt 0;
      font-family: "Times New Roman", "仿宋_GB2312", "FangSong_GB2312", "FangSong", "STFangsong", "Songti SC", "Contract Chinese", serif;
      font-size: 10.5pt; line-height: 1.4;
    }
    thead { display: table-header-group; } tfoot { display: table-footer-group; }
    tr { break-inside: avoid; }
    th,td { border: .5pt solid #000000; padding: 1.5mm 2mm; text-align: left; vertical-align: middle; }
    th { background: #f5f5f5; font-weight: 700; text-align: center; }
    td p, th p { margin: 0; text-indent: 0; line-height: 1.4; }
    th p { text-align: center; }
    .bill-table { font-size: 9pt; }
    .info-table tr > :first-child { width: 28%; text-align: center; }
    .info-table tr > :first-child p { text-align: center; }
    .bill-table tr > :first-child { width: 9%; }
    .notion-bill-table { font-size: 8.5pt; line-height: 1.35; }
    .notion-bill-table th, .notion-bill-table td { padding: 1.2mm 0.8mm; overflow-wrap: anywhere; vertical-align: middle; }
    .notion-bill-table td.num-col, .notion-bill-table p.num-col { text-align: right; white-space: nowrap; overflow-wrap: normal; font-variant-numeric: tabular-nums; }
    .notion-bill-table td.center-col, .notion-bill-table p.center-col { text-align: center; white-space: nowrap; overflow-wrap: normal; }
    .notion-bill-table tr > :first-child { width: auto; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :first-child { width: 11%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :nth-child(2) { width: 7.5%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :nth-child(3) { width: 5.5%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :nth-child(4) { width: 6.5%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :nth-child(5) { width: 5.5%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :is(:nth-child(6), :nth-child(7)) { width: 9.5%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :is(:nth-child(8), :nth-child(10)) { width: 13%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :nth-child(9) { width: 10.5%; }
    .notion-bill-table tr:has(> :nth-child(11):last-child) > :nth-child(11) { width: 8.5%; }
    .signature-table { break-inside: avoid; font-size: 12pt; line-height: 24pt; margin-top: 8pt; }
    .signature-table td { width: 50%; height: 42mm; padding: 3.5mm 4mm; vertical-align: top; }
    .signature-table p { margin: 0; text-indent: 0; line-height: 24pt; text-align: left; white-space: nowrap; }
    .contract-page-break { break-before: page; }
  </style></head><body>${html}</body></html>`;
}

function imageAppendixDocument(title: string, dataUri: string, landscape: boolean, fontFace: string) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <style>
    ${fontFace}
    @page { size: A4 ${landscape ? "landscape" : "portrait"}; margin: 20mm 20mm 20mm 20mm; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; }
    body { display: flex; flex-direction: column; align-items: center; color: #000000; font-synthesis: weight style; }
    h2 {
      width: 100%; margin: 0 0 6mm; text-align: center; font-weight: 400; font-size: 14pt; line-height: 25pt;
      font-family: "Times New Roman", "方正黑体简体", "FZHei-B01S", "黑体", "SimHei", "Heiti SC", "STHeiti", "Contract Chinese", sans-serif;
    }
    .frame { flex: 1; width: 100%; min-height: 0; display: flex; align-items: center; justify-content: center; }
    img { max-width: 100%; max-height: ${landscape ? "155mm" : "240mm"}; object-fit: contain; display: block; }
  </style></head><body><h2>${escapeContractHtml(title)}</h2><div class="frame"><img src="${dataUri}" alt=""></div></body></html>`;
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
      const fontFace = await this.fontFace;
      context = await this.browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block", offline: true });
      const page = await context.newPage();
      await page.route("**/*", (route) => route.abort());
      await page.setContent(printDocument(html, fontFace), { waitUntil: "load", timeout: 15_000 });
      const bytes = await Promise.race([
        page.pdf({ preferCSSPageSize: true, printBackground: true }),
        new Promise<never>((_resolve, reject) => {
          pdfTimeout = setTimeout(() => reject(new Error("正文 PDF 生成超时")), 20_000);
        })
      ]);
      const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
      for (let index = 0; index < attachments.length; index++) {
        await this.appendAttachment(pdf, context, fontFace, attachments[index], index + 1);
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

  private async appendAttachment(
    pdf: PDFDocument,
    context: BrowserContext,
    fontFace: string,
    attachment: ContractPdfAttachment,
    index: number
  ) {
    try {
      if (attachment.mimeType === "application/pdf") {
        const source = await PDFDocument.load(attachment.buffer, { ignoreEncryption: true, updateMetadata: false });
        const pages = await pdf.copyPages(source, source.getPageIndices());
        for (const page of pages) pdf.addPage(page);
        return;
      }
      if (/^image\/(jpeg|png|webp)$/iu.test(attachment.mimeType)) {
        const pipeline = sharp(attachment.buffer).rotate().resize(2400, 2400, { fit: "inside", withoutEnlargement: true });
        const isJpeg = attachment.mimeType.toLowerCase() === "image/jpeg";
        const { data, info } = await (isJpeg ? pipeline.jpeg({ quality: 88 }) : pipeline.png()).toBuffer({ resolveWithObject: true });
        const landscape = info.width > info.height * 1.15;
        const mime = isJpeg ? "image/jpeg" : "image/png";
        const dataUri = `data:${mime};base64,${data.toString("base64")}`;
        const label = `附件${index}：${attachment.originalName.replace(/\.[^.]+$/u, "")}`;
        const appendixPage = await context.newPage();
        try {
          await appendixPage.route("**/*", (route) => route.abort());
          await appendixPage.setContent(imageAppendixDocument(label, dataUri, landscape, fontFace), { waitUntil: "load", timeout: 15_000 });
          const appendixBytes = await appendixPage.pdf({ preferCSSPageSize: true, printBackground: true });
          const appendixPdf = await PDFDocument.load(appendixBytes, { updateMetadata: false });
          const pages = await pdf.copyPages(appendixPdf, appendixPdf.getPageIndices());
          for (const item of pages) pdf.addPage(item);
        } finally {
          await appendixPage.close().catch(() => undefined);
        }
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
