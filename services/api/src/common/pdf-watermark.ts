import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument as PdfLibDocument } from "pdf-lib";
import PDFDocument = require("pdfkit");

export interface WatermarkActor {
  name?: string | null;
  phone?: string | null;
}

export interface DynamicPdfWatermarkOptions {
  extraLines?: readonly string[];
  maxBytes?: number;
  at?: Date;
}

export interface DynamicPdfWatermarkResult {
  buffer: Buffer;
  watermarked: boolean;
  watermarkText: string;
  skippedReason?: string;
}

const DEFAULT_MAX_WATERMARK_PDF_BYTES = 25 * 1024 * 1024;
const PDF_HEADER_MAGIC = "%PDF-";

let cachedFontBuffer: Buffer | null = null;

function getCjkFontBuffer(): Buffer {
  if (!cachedFontBuffer) {
    cachedFontBuffer = readFileSync(resolve(__dirname, "../../assets/fonts/NotoSansSC-Regular.otf"));
  }
  return cachedFontBuffer;
}

export function formatMaskedPhoneTail(phone?: string | null): string {
  if (!phone) return "";
  const digits = phone.replace(/\D/gu, "");
  if (digits.length < 4) return "";
  return digits.slice(-4);
}

export function formatShanghaiWatermarkTimestamp(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

export function buildDynamicPdfWatermarkLines(
  actor: WatermarkActor,
  options: { extraLines?: readonly string[]; at?: Date } = {}
): string[] {
  const actorName = actor.name?.trim() || "授权用户";
  const tail = formatMaskedPhoneTail(actor.phone);
  const identity = tail ? `${actorName} 尾号${tail}` : actorName;
  const timestamp = formatShanghaiWatermarkTimestamp(options.at);
  const extra = (options.extraLines ?? []).map((line) => line.trim()).filter(Boolean);
  return [...extra, identity, timestamp, "建工智管·内部机密"];
}

export function buildDynamicPdfWatermarkText(
  actor: WatermarkActor,
  options: { extraLines?: readonly string[]; at?: Date } = {}
): string {
  return buildDynamicPdfWatermarkLines(actor, options).join(" · ");
}

/**
 * Adds a subtle diagonal translucent watermark + footer trace line onto an in-memory PDF
 * using pdf-lib + pdfkit with embedded NotoSansSC-Regular.otf (zero tofu boxes, deduplicated
 * overlay pages by dimensions for minimal RAM overhead).
 *
 * Fail-safe: oversized (>25 MiB by default) or encrypted/corrupt PDFs return the original
 * bytes cleanly with `watermarked: false` instead of crashing or causing OOM.
 */
export async function applyDynamicPdfWatermark(
  original: Buffer,
  actor: WatermarkActor,
  options: DynamicPdfWatermarkOptions = {}
): Promise<DynamicPdfWatermarkResult> {
  const watermarkText = buildDynamicPdfWatermarkText(actor, options);
  const maxBytes = options.maxBytes ?? Number(process.env.PDF_WATERMARK_MAX_BYTES ?? DEFAULT_MAX_WATERMARK_PDF_BYTES);

  if (process.env.PDF_DYNAMIC_WATERMARK_ENABLED === "false") {
    return { buffer: original, watermarked: false, watermarkText, skippedReason: "disabled" };
  }

  if (!original || original.length === 0) {
    return { buffer: original, watermarked: false, watermarkText, skippedReason: "empty_buffer" };
  }

  if (Number.isFinite(maxBytes) && maxBytes > 0 && original.length > maxBytes) {
    return { buffer: original, watermarked: false, watermarkText, skippedReason: "oversized_pdf" };
  }

  const head = original.subarray(0, 1024).toString("latin1");
  if (!head.includes(PDF_HEADER_MAGIC)) {
    return { buffer: original, watermarked: false, watermarkText, skippedReason: "not_pdf" };
  }

  try {
    const pdf = await PdfLibDocument.load(original, { ignoreEncryption: false });
    const pages = pdf.getPages();
    if (!pages.length) {
      return { buffer: original, watermarked: false, watermarkText, skippedReason: "no_pages" };
    }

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
    overlay.registerFont("cn", getCjkFontBuffer());
    const chunks: Buffer[] = [];
    overlay.on("data", (chunk: Buffer) => chunks.push(chunk));
    const done = new Promise<Buffer>((resolveDone, rejectDone) => {
      overlay.on("end", () => resolveDone(Buffer.concat(chunks)));
      overlay.on("error", rejectDone);
    });

    for (const { width, height } of uniqueSizes) {
      overlay.addPage({ size: [width, height], margin: 0 });
      // Subtle diagonal translucent watermark (two spaced bands for portrait/landscape clarity)
      const bandYs = [height * 0.34, height * 0.68];
      for (const y of bandYs) {
        overlay.save().opacity(0.1).font("cn").fontSize(12).fillColor("#4e5969");
        overlay.rotate(-24, { origin: [width / 2, y] });
        overlay.text(watermarkText, 24, y - 8, { width: Math.max(120, width - 48), align: "center" });
        overlay.restore();
      }
      // Subtle bottom footer line
      overlay.save().opacity(0.32).font("cn").fontSize(8).fillColor("#86909c");
      overlay.text(watermarkText, 24, Math.max(12, height - 22), {
        width: Math.max(120, width - 48),
        align: "right"
      });
      overlay.restore();
    }
    overlay.end();

    const overlays = await pdf.embedPdf(
      await done,
      uniqueSizes.map((_, index) => index)
    );
    pages.forEach((page, index) => {
      page.drawPage(overlays[pageOverlayIndices[index]], { x: 0, y: 0 });
    });

    return {
      buffer: Buffer.from(await pdf.save()),
      watermarked: true,
      watermarkText
    };
  } catch {
    return { buffer: original, watermarked: false, watermarkText, skippedReason: "pdf_load_failed" };
  }
}

export async function resolveWatermarkActorSafely(
  prisma: { user?: { findUnique?: (args: { where: { id: string }; select: { name: true; phone: true } }) => Promise<{ name?: string | null; phone?: string | null } | null> } } | undefined,
  actorUserId?: string | null,
  fallback?: WatermarkActor
): Promise<WatermarkActor> {
  if (fallback?.name && fallback.phone) {
    return fallback;
  }
  if (!actorUserId?.trim() || typeof prisma?.user?.findUnique !== "function") {
    return {
      name: fallback?.name ?? null,
      phone: fallback?.phone ?? null
    };
  }
  try {
    const user = await prisma.user.findUnique({
      where: { id: actorUserId.trim() },
      select: { name: true, phone: true }
    });
    return {
      name: user?.name ?? fallback?.name ?? null,
      phone: user?.phone ?? fallback?.phone ?? null
    };
  } catch {
    return {
      name: fallback?.name ?? null,
      phone: fallback?.phone ?? null
    };
  }
}
