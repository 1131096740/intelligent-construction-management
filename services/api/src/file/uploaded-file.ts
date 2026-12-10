import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  type Type
} from "@nestjs/common";
import { FileInterceptor as NestFileInterceptor } from "@nestjs/platform-express";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finalize } from "rxjs/operators";

export interface MemoryUploadedFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
  path?: string;
}

export interface DiskOrMemoryUploadedFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer?: Buffer;
  path?: string;
}

type FileInterceptorOptions = NonNullable<
  Parameters<typeof NestFileInterceptor>[1]
> & {
  /**
   * Uploads larger than this byte threshold spill seamlessly to a private temp file
   * on disk so large files (e.g. 50-100 MiB PDFs) never double in V8 heap.
   */
  diskThresholdBytes?: number;
};
type MulterLimits = NonNullable<FileInterceptorOptions["limits"]> & {
  fieldArrayIndexLimit: number;
};

// All current multipart business forms are flat (file plus scalar metadata), so
// no legitimate route needs a positive bracket-array index. Multer 2.3.0 makes
// this limit available to prevent attacker-controlled sparse-array allocation.
export const MULTIPART_FIELD_ARRAY_INDEX_LIMIT = 0;

const UNSAFE_MULTIPART_FIELD_CODES = new Set([
  "INVALID_FIELD_NAME",
  "LIMIT_FIELD_ARRAY_INDEX",
  "LIMIT_FIELD_NESTING"
]);

export const DEFAULT_MULTIPART_FILE_SIZE_LIMIT_BYTES = 104_857_600;
export const DEFAULT_DISK_UPLOAD_THRESHOLD_BYTES = 5 * 1024 * 1024;

function configuredDiskThresholdBytes(): number {
  const parsed = Number(process.env.FILE_UPLOAD_DISK_THRESHOLD_BYTES ?? DEFAULT_DISK_UPLOAD_THRESHOLD_BYTES);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_DISK_UPLOAD_THRESHOLD_BYTES;
}

function uploadTempRoot(): string {
  return join(tmpdir(), "jiangkong-multipart-uploads");
}

interface MulterStreamingFile {
  stream: NodeJS.ReadableStream;
}

interface MulterStorageEngine {
  _handleFile(
    req: unknown,
    file: MulterStreamingFile,
    callback: (error?: unknown, info?: Partial<DiskOrMemoryUploadedFile>) => void
  ): void;
  _removeFile(
    req: unknown,
    file: Partial<DiskOrMemoryUploadedFile>,
    callback: (error: Error | null) => void
  ): void;
}

/**
 * Hybrid Multer storage engine:
 * - Files <= threshold stay in memory (`file.buffer`) with zero extra disk I/O.
 * - The instant a file exceeds `thresholdBytes`, buffered chunks flush to a private
 *   mode-0600 temp file and remaining bytes stream directly to disk (`file.path`),
 *   keeping Node V8 heap under ~threshold regardless of upload size.
 */
export function createHybridDiskStorage(thresholdBytes: number): MulterStorageEngine {
  return {
    _handleFile(_req, file, callback) {
      let totalSize = 0;
      let memoryChunks: Buffer[] = [];
      let fileStream: ReturnType<typeof createWriteStream> | null = null;
      let tempPath: string | null = null;
      let spilling = false;
      let pendingChunks: Buffer[] = [];
      let streamEnded = false;
      let settled = false;

      const finishError = (err: unknown) => {
        if (settled) return;
        settled = true;
        memoryChunks = [];
        pendingChunks = [];
        fileStream?.destroy();
        const pathToRemove = tempPath;
        if (pathToRemove) {
          void rm(pathToRemove, { force: true }).catch(() => undefined);
        }
        callback(err);
      };

      const waitForWriteDrain = (ws: ReturnType<typeof createWriteStream>) =>
        new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            ws.off("drain", onDrain);
            ws.off("error", onErr);
            ws.off("close", onClose);
          };
          const onDrain = () => {
            cleanup();
            resolve();
          };
          const onErr = (err: Error) => {
            cleanup();
            reject(err);
          };
          const onClose = () => {
            cleanup();
            if (settled) {
              resolve();
            } else {
              reject(new Error("上传临时文件流已提前关闭"));
            }
          };
          ws.once("drain", onDrain);
          ws.once("error", onErr);
          ws.once("close", onClose);
        });

      const finishSuccess = () => {
        if (settled) return;
        settled = true;
        if (tempPath) {
          callback(null, {
            path: tempPath,
            size: totalSize
          });
        } else {
          callback(null, {
            buffer: Buffer.concat(memoryChunks, totalSize),
            size: totalSize
          });
        }
      };

      const startSpillToDisk = async () => {
        spilling = true;
        file.stream.pause();
        let createdPath: string | null = null;
        let ws: ReturnType<typeof createWriteStream> | null = null;
        try {
          const dir = uploadTempRoot();
          await mkdir(dir, { recursive: true, mode: 0o700 });
          if (settled) {
            return;
          }
          const nextPath = join(dir, `upload-${randomUUID()}.tmp`);
          createdPath = nextPath;
          tempPath = nextPath;
          ws = createWriteStream(nextPath, { flags: "wx", mode: 0o600 });
          fileStream = ws;

          ws.on("error", (err) => finishError(err));

          let chunksToFlush = [...memoryChunks, ...pendingChunks];
          memoryChunks = [];
          pendingChunks = [];

          while (chunksToFlush.length > 0) {
            for (const chunk of chunksToFlush) {
              if (settled) {
                ws.destroy();
                void rm(nextPath, { force: true }).catch(() => undefined);
                return;
              }
              if (!ws.write(chunk)) {
                await waitForWriteDrain(ws);
                if (settled) {
                  ws.destroy();
                  void rm(nextPath, { force: true }).catch(() => undefined);
                  return;
                }
              }
            }
            if (pendingChunks.length > 0) {
              chunksToFlush = pendingChunks;
              pendingChunks = [];
            } else {
              chunksToFlush = [];
            }
          }

          if (settled) {
            ws.destroy();
            void rm(nextPath, { force: true }).catch(() => undefined);
            return;
          }

          spilling = false;
          if (streamEnded) {
            ws.once("finish", finishSuccess);
            ws.end();
          } else {
            file.stream.resume();
          }
        } catch (error) {
          ws?.destroy();
          if (createdPath) {
            void rm(createdPath, { force: true }).catch(() => undefined);
          }
          finishError(error);
        }
      };

      file.stream.on("data", (rawChunk: Buffer | Uint8Array) => {
        if (settled) return;
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        totalSize += chunk.length;

        if (spilling) {
          pendingChunks.push(chunk);
          return;
        }

        if (fileStream) {
          if (!fileStream.write(chunk)) {
            file.stream.pause();
            fileStream.once("drain", () => {
              if (!settled) file.stream.resume();
            });
          }
          return;
        }

        memoryChunks.push(chunk);
        if (totalSize > thresholdBytes) {
          void startSpillToDisk();
        }
      });

      file.stream.on("error", (err) => finishError(err));
      file.stream.on("aborted", () => finishError(new Error("文件上传连接已中断")));

      file.stream.on("end", () => {
        streamEnded = true;
        if (settled || spilling) return;
        if (fileStream) {
          fileStream.once("finish", finishSuccess);
          fileStream.end();
        } else {
          finishSuccess();
        }
      });

      file.stream.on("close", () => {
        if (!settled && !streamEnded) {
          finishError(new Error("文件上传未完成"));
        }
      });
    },

    _removeFile(_req, file, callback) {
      if (file.path) {
        void rm(file.path, { force: true })
          .then(() => callback(null))
          .catch(() => callback(null));
        return;
      }
      delete file.buffer;
      callback(null);
    }
  };
}

export async function cleanupTempUploadFile(filePath: string | undefined): Promise<void> {
  if (!filePath) return;
  await rm(filePath, { force: true }).catch(() => undefined);
}

export function FileInterceptor(
  fieldName: string,
  localOptions: FileInterceptorOptions = {}
): Type<NestInterceptor> {
  const { diskThresholdBytes, ...multerOptions } = localOptions;
  const configuredDefault = Number(process.env.FILE_UPLOAD_MAX_BYTES ?? DEFAULT_MULTIPART_FILE_SIZE_LIMIT_BYTES);
  const fallbackFileSize = Number.isFinite(configuredDefault) && configuredDefault > 0
    ? configuredDefault
    : DEFAULT_MULTIPART_FILE_SIZE_LIMIT_BYTES;
  const limits: MulterLimits = {
    fileSize: fallbackFileSize,
    ...multerOptions.limits,
    fieldArrayIndexLimit: MULTIPART_FIELD_ARRAY_INDEX_LIMIT
  };
  const storage = multerOptions.storage ?? (
    diskThresholdBytes !== undefined
      ? createHybridDiskStorage(diskThresholdBytes)
      : undefined
  );
  const BaseInterceptor = NestFileInterceptor(fieldName, {
    ...multerOptions,
    ...(storage ? { storage } : {}),
    limits
  });

  class SafeMultipartFileInterceptor extends BaseInterceptor {
    override async intercept(context: ExecutionContext, next: CallHandler) {
      const request = context.switchToHttp().getRequest<{ file?: DiskOrMemoryUploadedFile }>();
      try {
        const observable = await super.intercept(context, next);
        return observable.pipe(
          finalize(() => {
            const tempPath = request?.file?.path;
            if (tempPath) {
              void cleanupTempUploadFile(tempPath);
            }
          })
        );
      } catch (error) {
        const tempPath = request?.file?.path;
        if (tempPath) {
          await cleanupTempUploadFile(tempPath);
        }
        const code =
          error && typeof error === "object" && "code" in error
            ? String(error.code)
            : "";
        if (UNSAFE_MULTIPART_FIELD_CODES.has(code)) {
          throw new BadRequestException("上传表单结构不正确，请检查后重试");
        }
        throw error;
      }
    }
  }

  return SafeMultipartFileInterceptor;
}

export function resolveDiskUploadThresholdBytes(): number {
  return configuredDiskThresholdBytes();
}

export function normalizeUploadedOriginalName(originalName: string) {
  const decoded = Buffer.from(originalName, "latin1").toString("utf8");
  const looksLikeMojibake = /[\u00c0-\u00ff]/.test(originalName);
  const decodedToChinese = /[\u4e00-\u9fff]/.test(decoded);
  const alreadyChinese = /[\u4e00-\u9fff]/.test(originalName);

  if (
    looksLikeMojibake &&
    decodedToChinese &&
    !alreadyChinese &&
    !decoded.includes("\uFFFD")
  ) {
    return decoded;
  }
  return originalName;
}
