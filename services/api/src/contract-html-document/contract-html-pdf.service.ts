import { BadRequestException, Inject, Injectable, Logger, Optional, ServiceUnavailableException, type OnModuleDestroy } from "@nestjs/common";
import { PDFDocument } from "pdf-lib";
import sharpModule = require("sharp");
import {
  ConcurrencyGate,
  parsePositiveIntEnv
} from "../common/concurrency-gate";
import {
  convertOfficeAttachmentToPdf,
  OfficeAttachmentValidationError
} from "../contract-document/libreoffice-converter";
import { OoxmlSecurityError } from "../contract-document/ooxml-security-validator";
import {
  OFFICE_PREVIEW_PDF_CONVERTER,
  type OfficePreviewPdfConverter
} from "../file/office-preview-pdf";
import { normalizePdfToUnicodeCmaps } from "../pdf/pdf-cjk-cmap";
import { buildCjkVectorOverlayPdf } from "../pdf/pdf-cjk-vector-overlay";
import {
  getPdfDisplayedPageGeometry,
  mapFullPageOverlayToPdfPage,
  mapRotatedEmbeddedPageToUprightFrame
} from "../pdf/pdf-page-rotation";
import {
  findSharedChromiumExecutable,
  SharedChromiumService,
  sharedChromiumPool,
  type SharedChromiumPool
} from "../pdf/shared-chromium.service";
import { sanitizeContractHtml } from "./contract-html-sanitizer";

const sharp = sharpModule as unknown as typeof import("sharp").default;

export const MAX_CONTRACT_HTML_PDF_PAGES = 200;
export const MAX_CONTRACT_HTML_PDF_IMAGE_PIXELS = 40_000_000;

export const contractHtmlPdfConcurrencyGate = new ConcurrencyGate({
  name: "contract-html-pdf",
  maxConcurrency: parsePositiveIntEnv(process.env.CONTRACT_HTML_PDF_MAX_CONCURRENCY, 2, { min: 1, max: 4 }),
  maxQueueSize: parsePositiveIntEnv(process.env.CONTRACT_HTML_PDF_MAX_QUEUE, 8, { min: 0, max: 32 }),
  queueTimeoutMs: parsePositiveIntEnv(process.env.CONTRACT_HTML_PDF_QUEUE_TIMEOUT_MS, 45_000, { min: 100, max: 300_000 }),
  busyMessage: "当前合同 PDF 生成请求较多，请稍后重试"
});

export interface ContractPdfAttachment {
  originalName: string;
  mimeType: string;
  buffer: Buffer;
  /** When true, `buffer` is already a converted PDF (e.g. reused from Office preview cache). */
  preConvertedPdf?: boolean;
}

export interface ContractHtmlPdfRenderOptions {
  /** Render a subtle repeating diagonal draft watermark (e.g. "草稿 · 仅供内部审阅") across every printed page. */
  draftWatermark?: boolean;
  /** Optional custom watermark label; defaults to DEFAULT_DRAFT_WATERMARK_TEXT when draftWatermark is true. */
  watermarkText?: string | null;
  /**
   * Suppress CSS `@page { @bottom-center }` page numbering when merged attachments are present
   * and `pdf-lib` stamps unified continuous `第 X 页 / 共 N 页` page numbers across all pages.
   */
  suppressPageFooter?: boolean;
}

export const DEFAULT_DRAFT_WATERMARK_TEXT = "草稿 · 仅供内部审阅";

// Open-source commercial-safe serif/kai/sans fallback stack before bundled NotoSansSC-Regular.otf (no proprietary fonts committed).
const OFFICIAL_BODY_FONT_STACK =
  '"Liberation Serif", "Times New Roman", "仿宋_GB2312", "FangSong_GB2312", "FangSong", "STFangsong", "Source Han Serif SC", "Noto Serif CJK SC", "Noto Serif SC", "Songti SC", "Noto Sans CJK SC", "Source Han Sans SC", "Noto Sans SC", "PingFang SC", serif';
const OFFICIAL_TITLE_FONT_STACK =
  '"Liberation Serif", "Times New Roman", "方正小标宋简体", "FZXiaoBiaoSong-B05S", "Source Han Serif SC", "Noto Serif CJK SC", "Noto Serif SC", "Songti SC", "STSong", "SimSun", "Noto Sans CJK SC", "Source Han Sans SC", "Noto Sans SC", "PingFang SC", serif';
const OFFICIAL_H2_FONT_STACK =
  '"Liberation Sans", "Times New Roman", "方正黑体简体", "FZHei-B01S", "黑体", "SimHei", "Noto Sans CJK SC", "Source Han Sans SC", "Noto Sans SC", "WenQuanYi Zen Hei", "Heiti SC", "STHeiti", "PingFang SC", sans-serif';
const OFFICIAL_H3_FONT_STACK =
  '"Liberation Serif", "Times New Roman", "楷体_GB2312", "KaiTi_GB2312", "KaiTi", "LXGW WenKai", "Kaiti SC", "STKaiti", "Source Han Serif SC", "Noto Serif CJK SC", "Noto Serif SC", "Noto Sans CJK SC", "Source Han Sans SC", "Noto Sans SC", "PingFang SC", serif';

const PDF_EPOCH = new Date("2000-01-01T00:00:00.000Z");

// Exact A4 dimensions in PDF points (72 pt/in) matching CSS `@page { size: A4; margin: 20mm }`.
const A4_PORTRAIT_WIDTH_PT = 595.28;
const A4_PORTRAIT_HEIGHT_PT = 841.89;
const MM_TO_PT = 72 / 25.4;
const APPENDIX_MARGIN_PT = 20 * MM_TO_PT;
const APPENDIX_HEADER_HEIGHT_PT = 28;
const APPENDIX_HEADER_GAP_PT = 6 * MM_TO_PT;

export async function findContractChromiumExecutable() {
  return findSharedChromiumExecutable();
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function buildWatermarkBackgroundUri(label: string): string {
  const safeLabel = escapeXmlText(label.trim().slice(0, 48));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="220" viewBox="0 0 320 220">` +
    `<text x="160" y="110" fill="#000000" fill-opacity="0.06" font-size="18" ` +
    `font-family="Source Han Serif SC, Noto Serif CJK SC, Noto Sans CJK SC, Source Han Sans SC, Noto Sans SC, sans-serif" ` +
    `text-anchor="middle" transform="rotate(-28 160 110)">${safeLabel}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function buildContractHtmlPrintDocument(html: string, options: ContractHtmlPdfRenderOptions = {}) {
  const watermarkLabel =
    options.watermarkText?.trim() || (options.draftWatermark ? DEFAULT_DRAFT_WATERMARK_TEXT : "");
  const watermarkCss = watermarkLabel
    ? `.contract-pdf-watermark {
      position: fixed; inset: 0; z-index: 999; pointer-events: none;
      background-repeat: repeat; background-size: 320px 220px;
      background-image: url("${buildWatermarkBackgroundUri(watermarkLabel)}");
      -webkit-print-color-adjust: exact; print-color-adjust: exact;
    }`
    : "";
  const watermarkMarkup = watermarkLabel
    ? '<div class="contract-pdf-watermark" aria-hidden="true"></div>'
    : "";
  const pageFooterCss = options.suppressPageFooter
    ? ""
    : `
      @bottom-center {
        content: "第 " counter(page) " 页 / 共 " counter(pages) " 页";
        font: 9pt ${OFFICIAL_BODY_FONT_STACK};
      }`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <style>
    @page {
      size: A4; margin: 25mm 30mm 25mm 30mm;${pageFooterCss}
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; color: #000000;
      font-family: ${OFFICIAL_BODY_FONT_STACK};
      font-size: 14pt; line-height: 25pt;
      font-synthesis: weight style; overflow-wrap: break-word; -webkit-print-color-adjust: exact; print-color-adjust: exact;
    }
    h1,h2,h3,h4 { margin: 0; line-height: 25pt; break-after: avoid; font-weight: 400; }
    h1 {
      font-family: ${OFFICIAL_TITLE_FONT_STACK};
      font-size: 22pt; line-height: 25pt; text-align: center; text-indent: 0; margin: 0 0 12pt;
    }
    h2 {
      font-family: ${OFFICIAL_H2_FONT_STACK};
      font-size: 14pt; font-weight: 400; text-indent: 2em; margin-top: 6pt;
    }
    h3 {
      font-family: ${OFFICIAL_H3_FONT_STACK};
      font-size: 14pt; text-indent: 2em;
    }
    h4 { font-size: 14pt; text-indent: 2em; }
    .contract-title { text-align: center; text-indent: 0; }
    .contract-meta { text-indent: 0; text-align: left; margin: 0; }
    p { margin: 0; text-indent: 2em; text-align: justify; text-justify: inter-ideograph; line-break: strict; line-height: 25pt; orphans: 3; widows: 3; }
    ol,ul { padding-left: 2em; margin: 0; }
    li { line-height: 25pt; text-align: justify; }
    li > p { margin: 0; text-indent: 0; }
    blockquote { border-left: 1pt solid #666; padding-left: 3mm; margin: 0; }
    table {
      width: 100%; max-width: 100%; table-layout: fixed; border-collapse: collapse; margin: 6pt 0;
      font-family: ${OFFICIAL_BODY_FONT_STACK};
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
    .info-table td, .info-table td p { font-variant-numeric: tabular-nums lining-nums; }
    .info-table td.num-col, .info-table p.num-col { text-align: right; white-space: nowrap; overflow-wrap: normal; font-variant-numeric: tabular-nums lining-nums; }
    .bill-table tr > :first-child { width: 9%; }
    .bill-table td.num-col, .bill-table p.num-col { text-align: right; white-space: nowrap; overflow-wrap: normal; font-variant-numeric: tabular-nums lining-nums; }
    .bill-table td.center-col, .bill-table p.center-col { text-align: center; white-space: nowrap; overflow-wrap: normal; }
    .bill-table:not(.notion-bill-table) tr > :first-child, .bill-table:not(.notion-bill-table) tr > :first-child p { text-align: center; font-variant-numeric: tabular-nums lining-nums; }
    .bill-table:not(.notion-bill-table) tbody td:nth-child(n+5), .bill-table:not(.notion-bill-table) tbody td:nth-child(n+5) p, .bill-table:not(.notion-bill-table) tfoot td:nth-child(n+5), .bill-table:not(.notion-bill-table) tfoot td:nth-child(n+5) p { text-align: right; font-variant-numeric: tabular-nums lining-nums; }
    .notion-bill-table { font-size: 8.5pt; line-height: 1.35; }
    .notion-bill-table th, .notion-bill-table td { padding: 1.2mm 0.8mm; overflow-wrap: anywhere; vertical-align: middle; }
    .notion-bill-table td.num-col, .notion-bill-table p.num-col { text-align: right; white-space: nowrap; overflow-wrap: normal; font-variant-numeric: tabular-nums lining-nums; }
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
    .signature-table p { margin: 0; text-indent: 0; line-height: 24pt; text-align: left; white-space: normal; overflow-wrap: anywhere; word-break: break-word; }
    .contract-page-break { break-before: page; }
    ${watermarkCss}
  </style></head><body>${watermarkMarkup}${html}</body></html>`;
}

async function renderAppendixTitleOverlayPdf(
  title: string,
  pageWidth: number,
  pageHeight: number,
  options: { fontSize?: number; topMarginPt?: number } = {}
): Promise<Buffer> {
  const fontSize = options.fontSize ?? 14;
  const topMarginPt = options.topMarginPt ?? APPENDIX_MARGIN_PT;
  return buildCjkVectorOverlayPdf(
    [
      {
        width: pageWidth,
        height: pageHeight,
        items: [
          {
            text: title,
            x: APPENDIX_MARGIN_PT,
            y: topMarginPt,
            width: pageWidth - APPENDIX_MARGIN_PT * 2,
            fontSize,
            color: "#000000",
            align: "center",
            lineBreak: false,
            ellipsis: true
          }
        ]
      }
    ],
    { metadataDate: PDF_EPOCH }
  );
}

async function stampUnifiedPageNumbers(pdf: PDFDocument): Promise<void> {
  const pages = pdf.getPages();
  const totalPages = pages.length;
  if (totalPages === 0) return;

  const geometries = pages.map((page) => getPdfDisplayedPageGeometry(page));
  const overlaySpecs = geometries.map((geometry, index) => {
    const width = geometry.displayedWidth > 0 ? geometry.displayedWidth : A4_PORTRAIT_WIDTH_PT;
    const height = geometry.displayedHeight > 0 ? geometry.displayedHeight : A4_PORTRAIT_HEIGHT_PT;
    const sideMargin = Math.min(24, width * 0.1);
    return {
      width,
      height,
      items: [
        {
          text: `第 ${index + 1} 页 / 共 ${totalPages} 页`,
          x: sideMargin,
          y: Math.max(8, height - 25),
          width: Math.max(40, width - sideMargin * 2),
          fontSize: 9,
          color: "#000000",
          align: "center" as const,
          lineBreak: false,
          ellipsis: true
        }
      ]
    };
  });

  const overlayBytes = await buildCjkVectorOverlayPdf(overlaySpecs, { metadataDate: PDF_EPOCH });
  const embeddedOverlays = await pdf.embedPdf(
    overlayBytes,
    overlaySpecs.map((_, index) => index)
  );
  pages.forEach((page, index) => {
    page.drawPage(embeddedOverlays[index], mapFullPageOverlayToPdfPage(geometries[index]));
  });
}

@Injectable()
export class ContractHtmlPdfService implements OnModuleDestroy {
  private readonly logger = new Logger(ContractHtmlPdfService.name);
  private readonly chromiumPool: SharedChromiumPool;
  private readonly renderGate: ConcurrencyGate;
  private readonly officeToPdfConverter: OfficePreviewPdfConverter;

  constructor(
    @Optional() sharedChromium?: SharedChromiumService,
    @Optional() renderGate?: ConcurrencyGate,
    @Optional() @Inject(OFFICE_PREVIEW_PDF_CONVERTER) officeToPdfConverter?: OfficePreviewPdfConverter
  ) {
    this.chromiumPool = sharedChromium?.pool ?? sharedChromiumPool;
    this.renderGate = renderGate ?? contractHtmlPdfConcurrencyGate;
    this.officeToPdfConverter = officeToPdfConverter ?? convertOfficeAttachmentToPdf;
  }

  async render(
    html: string,
    attachments: readonly ContractPdfAttachment[] = [],
    options: ContractHtmlPdfRenderOptions = {}
  ): Promise<Buffer> {
    const sanitized = sanitizeContractHtml(html);
    const hasAttachments = attachments.length > 0;
    const printOptions: ContractHtmlPdfRenderOptions = hasAttachments
      ? { ...options, suppressPageFooter: true }
      : options;
    return this.renderGate.run(async () => {
      let bodyBytes: Uint8Array;
      try {
        bodyBytes = await this.chromiumPool.withContext(
          async (context) => {
            let pdfTimeout: NodeJS.Timeout | undefined;
            const page = await context.newPage();
            try {
              await page.route("**/*", (route) => route.abort());
              await page.setContent(buildContractHtmlPrintDocument(sanitized.html, printOptions), { waitUntil: "load", timeout: 15_000 });
              return await Promise.race([
                page.pdf({ preferCSSPageSize: true, printBackground: true }),
                new Promise<never>((_resolve, reject) => {
                  pdfTimeout = setTimeout(() => reject(new Error("正文 PDF 生成超时")), 20_000);
                })
              ]);
            } finally {
              clearTimeout(pdfTimeout);
              await page.close().catch(() => undefined);
            }
          },
          { unavailableMessage: "正文 PDF 服务暂未就绪，请联系管理员" }
        );
      } catch (error) {
        if (error instanceof ServiceUnavailableException || error instanceof BadRequestException) throw error;
        this.logger.error("生成合同正文 PDF 失败");
        throw new ServiceUnavailableException("正文 PDF 生成失败，请稍后重试");
      }

      const pdf = await PDFDocument.load(bodyBytes, { updateMetadata: false });
      if (pdf.getPageCount() > MAX_CONTRACT_HTML_PDF_PAGES) {
        throw new BadRequestException(`合同正文与附件总页数超过系统限制（最多 ${MAX_CONTRACT_HTML_PDF_PAGES} 页）`);
      }
      for (let index = 0; index < attachments.length; index += 1) {
        await this.appendAttachment(pdf, attachments[index], index + 1);
      }
      if (hasAttachments) {
        await stampUnifiedPageNumbers(pdf);
      }
      normalizePdfToUnicodeCmaps(pdf);
      pdf.setCreationDate(PDF_EPOCH);
      pdf.setModificationDate(PDF_EPOCH);
      return Buffer.from(await pdf.save());
    });
  }

  /**
   * Appends PDF, Excel (.xls/.xlsx converted to PDF), or image attachments via pdf-lib.
   * Preserves exact A4 portrait/landscape dimensions, 20mm margins, Chinese title header, and aspect ratio.
   */
  private async appendAttachment(
    pdf: PDFDocument,
    attachment: ContractPdfAttachment,
    index: number
  ): Promise<void> {
    try {
      const normalizedMime = attachment.mimeType.split(";", 1)[0].trim().toLowerCase();
      if (
        normalizedMime === "application/vnd.ms-excel" ||
        normalizedMime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      ) {
        const extension = normalizedMime === "application/vnd.ms-excel" ? "xls" : "xlsx";
        let convertedPdfBytes: Buffer;
        if (attachment.preConvertedPdf) {
          convertedPdfBytes = attachment.buffer;
        } else {
          try {
            convertedPdfBytes = await this.officeToPdfConverter(attachment.buffer, extension);
          } catch (error) {
            if (error instanceof OoxmlSecurityError || error instanceof OfficeAttachmentValidationError) {
              throw new BadRequestException(error.message);
            }
            if (error instanceof BadRequestException || error instanceof ServiceUnavailableException) {
              throw error;
            }
            this.logger.error("合同 Excel 附件转换为 PDF 失败");
            throw new ServiceUnavailableException("Excel 附件转换为 PDF 失败，请稍后重试或检查表格内容");
          }
        }
        const source = await PDFDocument.load(convertedPdfBytes, { ignoreEncryption: true, updateMetadata: false });
        const sourcePages = source.getPages();
        if (pdf.getPageCount() + sourcePages.length > MAX_CONTRACT_HTML_PDF_PAGES) {
          throw new BadRequestException(`合同正文与附件总页数超过系统限制（最多 ${MAX_CONTRACT_HTML_PDF_PAGES} 页）`);
        }
        const baseLabel = `附件${index}：${attachment.originalName.replace(/\.[^.]+$/u, "")}`;
        const headerTopMarginPt = 14;
        const headerHeightPt = 18;
        const headerGapPt = 8;
        const sideMarginPt = 16;
        const bottomMarginPt = 28;
        for (let pageIndex = 0; pageIndex < sourcePages.length; pageIndex += 1) {
          const srcPage = sourcePages[pageIndex];
          const srcGeometry = getPdfDisplayedPageGeometry(srcPage);
          const pageWidth = srcGeometry.displayedWidth > 0 ? srcGeometry.displayedWidth : A4_PORTRAIT_WIDTH_PT;
          const pageHeight = srcGeometry.displayedHeight > 0 ? srcGeometry.displayedHeight : A4_PORTRAIT_HEIGHT_PT;
          const label = sourcePages.length > 1
            ? `${baseLabel}（${pageIndex + 1}/${sourcePages.length}）`
            : baseLabel;
          const titlePdfBytes = await renderAppendixTitleOverlayPdf(label, pageWidth, pageHeight, {
            fontSize: 11,
            topMarginPt: headerTopMarginPt
          });
          const [titleOverlay] = await pdf.embedPdf(titlePdfBytes, [0]);
          if (!srcPage.node.Contents()) {
            const [copiedPage] = await pdf.copyPages(source, [pageIndex]);
            copiedPage.drawPage(titleOverlay, mapFullPageOverlayToPdfPage(getPdfDisplayedPageGeometry(copiedPage)));
            pdf.addPage(copiedPage);
            continue;
          }
          const embedBoxes = srcGeometry.crop.width > 0 && srcGeometry.crop.height > 0
            ? [
                {
                  left: srcGeometry.crop.x,
                  bottom: srcGeometry.crop.y,
                  right: srcGeometry.crop.x + srcGeometry.crop.width,
                  top: srcGeometry.crop.y + srcGeometry.crop.height
                }
              ]
            : [];
          const [embeddedPage] = await pdf.embedPages([srcPage], embedBoxes);
          const page = pdf.addPage([pageWidth, pageHeight]);
          page.drawPage(titleOverlay, { x: 0, y: 0 });
          const maxFrameWidth = Math.max(72, pageWidth - sideMarginPt * 2);
          const maxFrameHeight = Math.max(
            72,
            pageHeight - headerTopMarginPt - headerHeightPt - headerGapPt - bottomMarginPt
          );
          const quarterTurn = srcGeometry.rotation === 90 || srcGeometry.rotation === 270;
          const embeddedVisualWidth = quarterTurn ? embeddedPage.height : embeddedPage.width;
          const embeddedVisualHeight = quarterTurn ? embeddedPage.width : embeddedPage.height;
          const scale = Math.min(maxFrameWidth / embeddedVisualWidth, maxFrameHeight / embeddedVisualHeight);
          const visualDrawWidth = embeddedVisualWidth * scale;
          const visualDrawHeight = embeddedVisualHeight * scale;
          const frameX = sideMarginPt + (maxFrameWidth - visualDrawWidth) / 2;
          const frameY = bottomMarginPt + (maxFrameHeight - visualDrawHeight) / 2;
          page.drawPage(
            embeddedPage,
            mapRotatedEmbeddedPageToUprightFrame({
              sourceRotation: srcGeometry.rotation,
              embeddedWidth: embeddedPage.width,
              embeddedHeight: embeddedPage.height,
              frameX,
              frameY,
              scale
            })
          );
        }
        return;
      }
      if (normalizedMime === "application/pdf") {
        const source = await PDFDocument.load(attachment.buffer, { ignoreEncryption: true, updateMetadata: false });
        const pageIndices = source.getPageIndices();
        if (pdf.getPageCount() + pageIndices.length > MAX_CONTRACT_HTML_PDF_PAGES) {
          throw new BadRequestException(`合同正文与附件总页数超过系统限制（最多 ${MAX_CONTRACT_HTML_PDF_PAGES} 页）`);
        }
        const pages = await pdf.copyPages(source, pageIndices);
        for (const page of pages) pdf.addPage(page);
        return;
      }
      if (/^image\/(jpeg|png|webp)$/iu.test(normalizedMime)) {
        if (pdf.getPageCount() + 1 > MAX_CONTRACT_HTML_PDF_PAGES) {
          throw new BadRequestException(`合同正文与附件总页数超过系统限制（最多 ${MAX_CONTRACT_HTML_PDF_PAGES} 页）`);
        }
        const pipeline = sharp(attachment.buffer, {
          limitInputPixels: MAX_CONTRACT_HTML_PDF_IMAGE_PIXELS,
          pages: 1
        })
          .rotate()
          .resize(2400, 2400, { fit: "inside", withoutEnlargement: true });
        const isJpeg = normalizedMime === "image/jpeg";
        const { data, info } = await (isJpeg ? pipeline.jpeg({ quality: 88 }) : pipeline.png()).toBuffer({
          resolveWithObject: true
        });
        const landscape = info.width > info.height * 1.15;
        const pageWidth = landscape ? A4_PORTRAIT_HEIGHT_PT : A4_PORTRAIT_WIDTH_PT;
        const pageHeight = landscape ? A4_PORTRAIT_WIDTH_PT : A4_PORTRAIT_HEIGHT_PT;
        const label = `附件${index}：${attachment.originalName.replace(/\.[^.]+$/u, "")}`;

        const embeddedImage = isJpeg ? await pdf.embedJpg(data) : await pdf.embedPng(data);
        const titlePdfBytes = await renderAppendixTitleOverlayPdf(label, pageWidth, pageHeight);
        const [titleOverlay] = await pdf.embedPdf(titlePdfBytes, [0]);

        const page = pdf.addPage([pageWidth, pageHeight]);
        page.drawPage(titleOverlay, { x: 0, y: 0 });

        const maxFrameWidth = pageWidth - APPENDIX_MARGIN_PT * 2;
        const maxFrameHeight = Math.max(
          72,
          pageHeight - APPENDIX_MARGIN_PT * 2 - APPENDIX_HEADER_HEIGHT_PT - APPENDIX_HEADER_GAP_PT
        );
        const scale = Math.min(maxFrameWidth / embeddedImage.width, maxFrameHeight / embeddedImage.height);
        const drawWidth = embeddedImage.width * scale;
        const drawHeight = embeddedImage.height * scale;
        const x = APPENDIX_MARGIN_PT + (maxFrameWidth - drawWidth) / 2;
        const y = APPENDIX_MARGIN_PT + (maxFrameHeight - drawHeight) / 2;
        page.drawImage(embeddedImage, { x, y, width: drawWidth, height: drawHeight });
      }
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof ServiceUnavailableException) throw error;
      if (error instanceof Error && /pixel limit|exceeds/i.test(error.message)) {
        throw new BadRequestException("资质附件图片像素尺寸超过系统限制，请压缩或调整分辨率后重试");
      }
      throw new BadRequestException("资质附件无法合并进合同正文，请确认附件未加密且文件完好");
    }
  }

  async onModuleDestroy() {
    await this.chromiumPool.close();
  }
}
