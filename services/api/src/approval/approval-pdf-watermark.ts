import { PDFDocument as PdfFile } from "pdf-lib";
import { buildCjkVectorOverlayPdf } from "../pdf/pdf-cjk-vector-overlay";
import {
  getPdfDisplayedPageGeometry,
  mapFullPageOverlayToPdfPage,
  type PdfDisplayedPageGeometry
} from "../pdf/pdf-page-rotation";

export const FORM_V6_MARKER = "建工智管审批单V6";
export const EXPENSE_FORM_V7_MARKER = "建工智管费用审批单V7";

export function formalApprovalMarkerForBusinessType(businessType?: string): string {
  return businessType === "expense_claim" ? EXPENSE_FORM_V7_MARKER : FORM_V6_MARKER;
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
  const pagePlacements: Array<{ overlayIndex: number; geometry: PdfDisplayedPageGeometry }> = [];
  for (const page of pages) {
    const geometry = getPdfDisplayedPageGeometry(page);
    const width = geometry.displayedWidth;
    const height = geometry.displayedHeight;
    const key = `${width.toFixed(2)}x${height.toFixed(2)}`;
    let idx = sizeIndexByKey.get(key);
    if (idx === undefined) {
      idx = uniqueSizes.length;
      sizeIndexByKey.set(key, idx);
      uniqueSizes.push({ width, height });
    }
    pagePlacements.push({ overlayIndex: idx, geometry });
  }
  const text = lines.join("  ·  ");
  const overlayBytes = await buildCjkVectorOverlayPdf(
    uniqueSizes.map(({ width, height }) => ({
      width,
      height,
      items: [
        {
          text,
          x: 25,
          y: height / 2,
          width: width - 50,
          fontSize: 12,
          color: "#64748b",
          opacity: 0.12,
          align: "center",
          rotateDegrees: -25,
          rotateOrigin: [width / 2, height / 2]
        }
      ]
    }))
  );
  const overlays = await pdf.embedPdf(
    overlayBytes,
    uniqueSizes.map((_, index) => index)
  );
  pages.forEach((page, index) => {
    const { overlayIndex, geometry } = pagePlacements[index];
    page.drawPage(overlays[overlayIndex], mapFullPageOverlayToPdfPage(geometry));
  });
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
