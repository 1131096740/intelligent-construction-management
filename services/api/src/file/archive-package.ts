import { BadRequestException } from "@nestjs/common";
import type { Readable } from "node:stream";
import {
  buildZipBufferSync,
  shouldStoreWithoutCompression,
  StreamingZipWriter
} from "./streaming-zip";

export const ARCHIVE_PACKAGE_MAX_FILES = 50;
export const ARCHIVE_PACKAGE_MAX_BYTES = 200 * 1024 * 1024;

export interface ArchivePackageSelectionFile {
  id: string;
  sizeBytes: number;
}

export interface ArchivePackageEntry {
  fileName: string;
  buffer: Buffer;
}

export interface ArchivePackageStreamSource {
  fileName: string;
  sizeBytes: number;
  expectedSha256?: string;
  open: (signal?: AbortSignal) => Promise<Readable | Buffer>;
}

export function assertArchivePackageSelection(
  files: readonly ArchivePackageSelectionFile[]
): void {
  if (files.length === 0) {
    throw new BadRequestException("请选择要打包下载的资料");
  }
  if (files.length > ARCHIVE_PACKAGE_MAX_FILES) {
    throw new BadRequestException(
      `单次最多打包 ${ARCHIVE_PACKAGE_MAX_FILES} 份资料，请减少选择后重试`
    );
  }
  const totalBytes = files.reduce((total, file) => total + Math.max(0, file.sizeBytes), 0);
  if (totalBytes > ARCHIVE_PACKAGE_MAX_BYTES) {
    throw new BadRequestException("打包资料总量超过 200MB，请分批下载");
  }
}

export function buildArchivePackageBuffer(
  entries: readonly ArchivePackageEntry[]
): Buffer {
  if (entries.length === 0) {
    throw new BadRequestException("请选择要打包下载的资料");
  }
  const usedNames = new Map<string, number>();
  const zipEntries = entries.map((entry) => {
    const entryPath = allocateArchiveEntryName(entry.fileName, usedNames);
    return {
      entryPath,
      data: entry.buffer,
      compress: !shouldStoreWithoutCompression(entryPath)
    };
  });
  return buildZipBufferSync(zipEntries);
}

/**
 * Streams a ZIP archive directly into a Readable without buffering all files in RAM.
 * Already-compressed files (PDF, images, DOCX, XLSX, ZIP) use STORE (level 0).
 */
export function createArchivePackageStream(
  sources: readonly ArchivePackageStreamSource[],
  options: {
    signal?: AbortSignal;
    onComplete?: () => Promise<void> | void;
    onFinally?: () => void;
  } = {}
): Readable {
  if (sources.length === 0) {
    options.onFinally?.();
    throw new BadRequestException("请选择要打包下载的资料");
  }

  const writer = new StreamingZipWriter();
  const controller = new AbortController();
  const externalSignal = options.signal;

  const abortFromExternal = () => {
    controller.abort();
    writer.abort(new Error("打包下载已取消"));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      abortFromExternal();
    } else {
      externalSignal.addEventListener("abort", abortFromExternal, { once: true });
    }
  }

  writer.output.once("close", () => {
    if (!writer.output.writableEnded) {
      controller.abort();
    }
  });

  const usedNames = new Map<string, number>();

  void (async () => {
    try {
      for (const source of sources) {
        if (controller.signal.aborted) {
          throw new Error("打包下载已取消");
        }
        const entryPath = allocateArchiveEntryName(source.fileName, usedNames);
        const compress = !shouldStoreWithoutCompression(entryPath);
        const payload = await source.open(controller.signal);
        if (Buffer.isBuffer(payload)) {
          if (payload.length !== source.sizeBytes) {
            throw new Error("资料文件大小与登记记录不一致");
          }
          await writer.addBufferEntry(entryPath, payload, {
            compress,
            signal: controller.signal
          });
        } else {
          await writer.addStreamEntry(entryPath, payload, {
            compress,
            expectedSizeBytes: source.sizeBytes,
            expectedSha256: source.expectedSha256,
            signal: controller.signal
          });
        }
      }
      await writer.finalize(controller.signal, { deferEnd: true });
      await options.onComplete?.();
      writer.end();
    } catch (error) {
      writer.abort(error instanceof Error ? error : new Error(String(error)));
    } finally {
      externalSignal?.removeEventListener("abort", abortFromExternal);
      options.onFinally?.();
    }
  })();

  return writer.output;
}

export function allocateArchiveEntryName(
  fileName: string,
  usedNames: Map<string, number>
): string {
  const baseName = safeArchiveEntryName(fileName);
  const occurrence = (usedNames.get(baseName) ?? 0) + 1;
  usedNames.set(baseName, occurrence);
  return occurrence === 1 ? baseName : numberedFileName(baseName, occurrence);
}

export function archivePackageFileName(now: Date = new Date()): string {
  const beijing = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const date = [
    beijing.getUTCFullYear(),
    String(beijing.getUTCMonth() + 1).padStart(2, "0"),
    String(beijing.getUTCDate()).padStart(2, "0")
  ].join("");
  const time = [
    String(beijing.getUTCHours()).padStart(2, "0"),
    String(beijing.getUTCMinutes()).padStart(2, "0")
  ].join("");
  return `资料库打包-${date}-${time}.zip`;
}

function safeArchiveEntryName(fileName: string): string {
  const normalized = fileName
    .replace(/[\\/]+/gu, "_")
    .replace(/^\.+/u, "")
    // eslint-disable-next-line no-control-regex -- Strip literal control characters from archive entry names.
    .replace(/[\u0000-\u001f\u007f]/gu, "")
    .trim();
  return normalized || "资料文件";
}

function numberedFileName(fileName: string, occurrence: number): string {
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0) return `${fileName} (${occurrence})`;
  return `${fileName.slice(0, dotIndex)} (${occurrence})${fileName.slice(dotIndex)}`;
}
