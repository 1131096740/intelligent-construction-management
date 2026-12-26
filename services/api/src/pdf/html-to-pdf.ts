import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { degrees, PDFDocument } from "pdf-lib";
import sharpModule = require("sharp");
import { normalizePdfToUnicodeCmaps } from "./pdf-cjk-cmap";
import {
  DEFAULT_CHROMIUM_PDF_PRINT_TIMEOUT_MS,
  DEFAULT_CHROMIUM_RENDER_TIMEOUT_MS,
  resolveChromiumRenderTimeoutMs,
  sharedChromiumPool,
  type SharedChromiumPdfMargin,
  type SharedChromiumPool
} from "./shared-chromium.service";

const sharp = sharpModule as unknown as typeof import("sharp").default;
const FONTS_DIR = resolve(__dirname, "../../assets/fonts");
const FONT_PATH = resolve(FONTS_DIR, "NotoSansSC-Regular.otf");
const INTER_LATIN_VAR_FONT_PATH = resolve(FONTS_DIR, "inter-latin-digits-var.woff2");
const JG_SERIF_REGULAR_FONT_PATH = resolve(FONTS_DIR, "jg-serif-latin-regular.woff2");
const JG_SERIF_BOLD_FONT_PATH = resolve(FONTS_DIR, "jg-serif-latin-bold.woff2");

/**
 * 精准拉丁/数字/财务工程符号码位范围：
 * 覆盖基础拉丁、数字、半角 ¥(U+00A5)、°±²³×÷、短破折号 –、‰、→、数学减号 −、≈、≠、≤≥；
 * 严禁覆盖汉字、中文标点、全角 ￥(U+FFE5)、全角破折号 —(U+2014) 与省略号 …(U+2026)。
 */
export const PDF_LATIN_UNICODE_RANGE =
  "U+0020-007E, U+00A0, U+00A5, U+00B0-00B3, U+00D7, U+00F7, U+2013, U+2030, U+2192, U+2212, U+2248, U+2260, U+2264-2265";

export const DEFAULT_CJK_FONT_STACK =
  '"JG PDF Inter", "Inter", "Noto Sans CJK SC", "Source Han Sans SC", "Noto Sans SC", "Heiti SC", "STHeiti", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "WenQuanYi Zen Hei", "WenQuanYi Micro Hei", "Jiangkong Chinese", sans-serif';

export const DEFAULT_SERIF_TITLE_FONT_STACK =
  '"Liberation Serif", "JG PDF Serif", "Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", "SimSun", "Noto Sans CJK SC", "Source Han Sans SC", "Noto Sans SC", "Jiangkong Chinese", serif';

/**
 * Chromium `headerTemplate` / `footerTemplate` 运行于独立隔离帧，不继承主文档 `@font-face`，
 * 因此必须显式使用宿主机/操作系统可用字体栈。
 */
export const PDF_FOOTER_SYSTEM_FONT_STACK =
  "'Inter', 'Noto Sans CJK SC', 'Source Han Sans SC', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif";

export const OFFLINE_PDF_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; font-src data:; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'" />';

let sharedBundledLatinFontFaceCss: Promise<string> | undefined;
const sharedInlineCjkFontFaceCssByFamily = new Map<string, Promise<string>>();

export function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatMultilineHtml(value: string | number | null | undefined): string {
  return escapeHtml(value).replaceAll("\r\n", "\n").replaceAll("\n", "<br/>");
}

/**
 * 读取并进程级缓存内置的轻量开源西文/数字 WOFF2 字体（合计 ~65 KB），
 * 以 `data:font/woff2;base64,...` 内联 `@font-face` + 精准 `unicode-range` 供全断网 Chromium（macOS 与 Linux 一致）渲染，
 * 严不拦截汉字及中文标点。
 */
export async function getBundledPdfLatinFontFaceCss(): Promise<string> {
  sharedBundledLatinFontFaceCss ??= Promise.all([
    readFile(INTER_LATIN_VAR_FONT_PATH).catch(() => null),
    readFile(JG_SERIF_REGULAR_FONT_PATH).catch(() => null),
    readFile(JG_SERIF_BOLD_FONT_PATH).catch(() => null)
  ]).then(([interBuf, serifRegBuf, serifBoldBuf]) => {
    const rules: string[] = [];
    if (interBuf) {
      rules.push(
        `@font-face { font-family: "JG PDF Inter"; src: url(data:font/woff2;base64,${interBuf.toString("base64")}) format("woff2"); font-weight: 400 700; font-style: normal; font-display: block; unicode-range: ${PDF_LATIN_UNICODE_RANGE}; }`
      );
    }
    if (serifRegBuf) {
      rules.push(
        `@font-face { font-family: "JG PDF Serif"; src: url(data:font/woff2;base64,${serifRegBuf.toString("base64")}) format("woff2"); font-weight: 400; font-style: normal; font-display: block; unicode-range: ${PDF_LATIN_UNICODE_RANGE}; }`
      );
    }
    if (serifBoldBuf) {
      rules.push(
        `@font-face { font-family: "JG PDF Serif"; src: url(data:font/woff2;base64,${serifBoldBuf.toString("base64")}) format("woff2"); font-weight: 700; font-style: normal; font-display: block; unicode-range: ${PDF_LATIN_UNICODE_RANGE}; }`
      );
    }
    return rules.join("\n");
  });
  return sharedBundledLatinFontFaceCss;
}

/**
 * 默认返回进程级缓存的轻量西文/数字 WOFF2 `@font-face`（~65 KB 源文件，中文仍走 OS / fontconfig 磁盘映射，
 * 避免每次渲染向 HTML 注入 10.6 MB 中文字体 Base64）；
 * 仅在显式开启 PDF_INLINE_FONT_FALLBACK=true 时额外拼接内联中文字体 `@font-face`。
 */
export async function getOptionalInlineFontFaceCss(options?: {
  cjkFontFamily?: string;
}): Promise<string> {
  const latinCss = await getBundledPdfLatinFontFaceCss();
  if (process.env.PDF_INLINE_FONT_FALLBACK !== "true") {
    return latinCss;
  }
  const family = options?.cjkFontFamily?.trim() || "Jiangkong Chinese";
  let cjkPromise = sharedInlineCjkFontFaceCssByFamily.get(family);
  if (!cjkPromise) {
    cjkPromise = readFile(FONT_PATH).then(
      (font) =>
        `@font-face { font-family: "${family}"; src: url(data:font/otf;base64,${font.toString("base64")}) format("opentype"); font-weight: 100 900; font-style: normal; font-display: block; }`,
      () => ""
    );
    sharedInlineCjkFontFaceCssByFamily.set(family, cjkPromise);
  }
  const cjkCss = await cjkPromise;
  return [latinCss, cjkCss].filter(Boolean).join("\n");
}

export function detectRasterImageMime(buffer: Buffer): "image/png" | "image/jpeg" | "image/webp" | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

/**
 * 校验并解码光栅图片后编码为内联 Data URI。
 * 损坏或不支持的图像会立即抛出错误，不做静默降级。
 */
export async function validateRasterImageToDataUri(
  buffer: Buffer,
  options: {
    allowedMimes?: ReadonlyArray<"image/png" | "image/jpeg" | "image/webp">;
    invalidMessage: string;
    asBadRequest?: boolean;
  }
): Promise<string> {
  const mime = detectRasterImageMime(buffer);
  const allowed = options.allowedMimes ?? ["image/png", "image/jpeg", "image/webp"];
  if (!mime || !allowed.includes(mime)) {
    throw options.asBadRequest
      ? new BadRequestException(options.invalidMessage)
      : new Error(options.invalidMessage);
  }
  try {
    const instance = sharp(buffer);
    const meta = await instance.metadata();
    if (!meta.width || !meta.height) {
      throw new Error(options.invalidMessage);
    }
    await instance.stats();
  } catch {
    throw options.asBadRequest
      ? new BadRequestException(options.invalidMessage)
      : new Error(options.invalidMessage);
  }
  return `data:${mime};base64,${buffer.toString("base64")}`;
}

export interface RenderOfflineHtmlToPdfOptions {
  chromiumPool?: SharedChromiumPool;
  setContentTimeoutMs?: number;
  pdfPrintTimeoutMs?: number;
  unavailableMessage?: string;
  timeoutMessage?: string;
  failureMessage?: string;
  scale?: number;
  fitSinglePage?: boolean;
  displayHeaderFooter?: boolean;
  headerTemplate?: string;
  footerTemplate?: string;
  margin?: SharedChromiumPdfMargin;
  pageSize?: { width: number; height: number };
  normalizeBoxes?: boolean;
  normalizeCmaps?: boolean;
  useObjectStreams?: boolean;
}

const SINGLE_PAGE_FIT_SCALES = [0.92, 0.85, 0.78, 0.72, 0.66, 0.6, 0.54] as const;

export async function renderOfflineHtmlToPdf(
  html: string,
  options: RenderOfflineHtmlToPdfOptions = {}
): Promise<Buffer> {
  const pool = options.chromiumPool ?? sharedChromiumPool;
  const setContentTimeoutMs =
    options.setContentTimeoutMs ??
    resolveChromiumRenderTimeoutMs(
      process.env.PDF_CHROMIUM_RENDER_TIMEOUT_MS,
      DEFAULT_CHROMIUM_RENDER_TIMEOUT_MS
    );
  const pdfPrintTimeoutMs =
    options.pdfPrintTimeoutMs ??
    resolveChromiumRenderTimeoutMs(
      process.env.PDF_CHROMIUM_RENDER_TIMEOUT_MS,
      DEFAULT_CHROMIUM_PDF_PRINT_TIMEOUT_MS
    );
  const unavailableMessage =
    options.unavailableMessage ?? "PDF 渲染服务暂未就绪，请联系管理员";
  const timeoutMessage =
    options.timeoutMessage ?? "PDF 生成超时，请稍后重试";
  const failureMessage =
    options.failureMessage ?? "PDF 生成失败，请稍后重试";

  try {
    return await pool.withContext(
      async (context) => {
        let pdfTimeout: NodeJS.Timeout | undefined;
        const page = await context.newPage();
        try {
          await page.route("**/*", (route) => route.abort());
          await page.setContent(html, { waitUntil: "load", timeout: setContentTimeoutMs });

          const printWithScale = async (scale?: number): Promise<Buffer> => {
            const bytes = await Promise.race([
              page.pdf({
                preferCSSPageSize: true,
                printBackground: true,
                ...(scale !== undefined ? { scale } : {}),
                ...(options.displayHeaderFooter !== undefined
                  ? { displayHeaderFooter: options.displayHeaderFooter }
                  : {}),
                ...(options.headerTemplate !== undefined
                  ? { headerTemplate: options.headerTemplate }
                  : {}),
                ...(options.footerTemplate !== undefined
                  ? { footerTemplate: options.footerTemplate }
                  : {}),
                ...(options.margin !== undefined ? { margin: options.margin } : {})
              }),
              new Promise<never>((_resolve, reject) => {
                pdfTimeout = setTimeout(() => reject(new Error(timeoutMessage)), pdfPrintTimeoutMs);
                pdfTimeout.unref?.();
              })
            ]);
            clearTimeout(pdfTimeout);
            return Buffer.from(bytes);
          };

          const buffer = await printWithScale(options.scale);
          let pdf = await PDFDocument.load(buffer, { updateMetadata: false });

          if (options.fitSinglePage && pdf.getPageCount() > 1) {
            let lo = 0;
            let hi = SINGLE_PAGE_FIT_SCALES.length - 1;
            let bestPdf: PDFDocument | null = null;
            let lastPdf = pdf;
            while (lo <= hi) {
              const mid = (lo + hi) >> 1;
              const candidateBuffer = await printWithScale(SINGLE_PAGE_FIT_SCALES[mid]);
              const candidatePdf = await PDFDocument.load(candidateBuffer, {
                updateMetadata: false
              });
              lastPdf = candidatePdf;
              if (candidatePdf.getPageCount() === 1) {
                bestPdf = candidatePdf;
                hi = mid - 1;
              } else {
                lo = mid + 1;
              }
            }
            pdf = bestPdf ?? lastPdf;
          }

          for (const pdfPage of pdf.getPages()) {
            const targetWidth = options.pageSize?.width ?? pdfPage.getSize().width;
            const targetHeight = options.pageSize?.height ?? pdfPage.getSize().height;
            if (options.pageSize) {
              pdfPage.setSize(targetWidth, targetHeight);
            }
            if (options.normalizeBoxes) {
              pdfPage.setMediaBox(0, 0, targetWidth, targetHeight);
              pdfPage.setCropBox(0, 0, targetWidth, targetHeight);
              pdfPage.setRotation(degrees(0));
            }
          }

          if (options.normalizeCmaps !== false) {
            normalizePdfToUnicodeCmaps(pdf);
          }

          return Buffer.from(
            await pdf.save(
              options.useObjectStreams === false ? { useObjectStreams: false } : undefined
            )
          );
        } finally {
          clearTimeout(pdfTimeout);
          await page.close().catch(() => undefined);
        }
      },
      { unavailableMessage }
    );
  } catch (error) {
    if (error instanceof BadRequestException || error instanceof ServiceUnavailableException) {
      throw error;
    }
    throw new ServiceUnavailableException(failureMessage);
  }
}
