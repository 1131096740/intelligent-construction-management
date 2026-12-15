import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument as PdfFile } from "pdf-lib";
import PDFDocument = require("pdfkit");

export const FORM_V6_MARKER = "建工智管审批单V6";
export const EXPENSE_FORM_V7_MARKER = "建工智管费用审批单V7";

export function formalApprovalMarkerForBusinessType(businessType?: string): string {
  return businessType === "expense_claim" ? EXPENSE_FORM_V7_MARKER : FORM_V6_MARKER;
}

let cachedWatermarkFontBuffer: Buffer | null = null;
function getWatermarkFontBuffer(): Buffer {
  if (!cachedWatermarkFontBuffer) {
    cachedWatermarkFontBuffer = readFileSync(resolve(__dirname, "../../assets/fonts/NotoSansSC-Regular.otf"));
  }
  return cachedWatermarkFontBuffer;
}

/**
 * Overlay a download receipt onto an in-memory pdf-lib document without re-reading
 * business facts or signature profiles. Deduplicates overlay pages by page dimensions
 * so multi-page or batch-merged PDFs render only 1–2 overlay pages instead of N.
 */
export async function watermarkApprovalPdfDocument(pdf: PdfFile, lines: readonly string[]): Promise<Buffer> {
  const pages = pdf.getPages();
  if (!pages.length) return Buffer.from(await pdf.save());
  const uniqueSizes: Array<{ width: number; height: number }> = [];
  const sizeIndexByKey = new Map<string, number>();
  const pageOverlayIndices: number[] = [];
  for (const page of pages) {
    const { width, height } = page.getSize();
    const key = `${width.toFixed(2)}x${height.toFixed(2)}`;
    let idx = sizeIndexByKey.get(key);
    if (idx === undefined) {
      idx = uniqueSizes.length;
      sizeIndexByKey.set(key, idx);
      uniqueSizes.push({ width, height });
    }
    pageOverlayIndices.push(idx);
  }
  const overlay = new PDFDocument({ autoFirstPage: false });
  overlay.registerFont("cn", getWatermarkFontBuffer());
  const chunks: Buffer[] = [];
  overlay.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolveDone, rejectDone) => {
    overlay.on("end", () => resolveDone(Buffer.concat(chunks)));
    overlay.on("error", rejectDone);
  });
  const text = lines.join("  ·  ");
  for (const { width, height } of uniqueSizes) {
    overlay.addPage({ size: [width, height], margin: 0 });
    overlay.save().opacity(0.12).font("cn").fontSize(12).fillColor("#64748b");
    overlay.rotate(-25, { origin: [width / 2, height / 2] });
    overlay.text(text, 25, height / 2, { width: width - 50, align: "center" });
    overlay.restore();
  }
  overlay.end();
  const overlays = await pdf.embedPdf(
    await done,
    uniqueSizes.map((_, index) => index)
  );
  pages.forEach((page, index) => page.drawPage(overlays[pageOverlayIndices[index]], { x: 0, y: 0 }));
  return Buffer.from(await pdf.save());
}

/** Overlay a download receipt without re-reading business facts or signature profiles. */
export async function watermarkApprovalPdf(original: Buffer, lines: readonly string[]): Promise<Buffer> {
  const pdf = await PdfFile.load(original);
  return watermarkApprovalPdfDocument(pdf, lines);
}

export async function markFormalApprovalPdf(buffer: Buffer, businessType?: string): Promise<Buffer> {
  const pdf = await PdfFile.load(buffer);
  pdf.setKeywords([formalApprovalMarkerForBusinessType(businessType)]);
  return Buffer.from(await pdf.save());
}

export async function isFormalApprovalV6(buffer: Buffer): Promise<boolean> {
  const pdf = await PdfFile.load(buffer);
  return pdf.getKeywords() === FORM_V6_MARKER;
}

export async function isCurrentFormalApprovalPdf(
  buffer: Buffer,
  businessType?: string
): Promise<boolean> {
  const pdf = await PdfFile.load(buffer);
  return pdf.getKeywords() === formalApprovalMarkerForBusinessType(businessType);
}
