import {
  BadRequestException,
  PayloadTooLargeException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  type Type
} from "@nestjs/common";
import { FileInterceptor as NestFileInterceptor } from "@nestjs/platform-express";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, readFile, rm } from "node:fs/promises";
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

export const DEFAULT_MULTIPART_FILE_SIZE_LIMIT_BYTES = 104_857_600;
export const MAX_MULTIPART_FILE_SIZE_LIMIT_BYTES = 512 * 1024 * 1024;
export const DEFAULT_DISK_UPLOAD_THRESHOLD_BYTES = 5 * 1024 * 1024;
export const DEFAULT_MULTIPART_FIELDS_LIMIT = 32;
export const MAX_MULTIPART_FIELDS_LIMIT = 128;
export const DEFAULT_MULTIPART_FIELD_SIZE_LIMIT_BYTES = 256 * 1024;
export const MAX_MULTIPART_FIELD_SIZE_LIMIT_BYTES = 1024 * 1024;
export const DEFAULT_MULTIPART_FIELD_NAME_SIZE_LIMIT_BYTES = 256;
export const MAX_MULTIPART_FIELD_NAME_SIZE_LIMIT_BYTES = 1024;
export const DEFAULT_MULTIPART_FILES_LIMIT = 1;
export const MAX_MULTIPART_FILES_LIMIT = 1;
export const DEFAULT_MULTIPART_PARTS_LIMIT = 33;
export const MAX_MULTIPART_PARTS_LIMIT = 132;

const MULTER_CODE_TO_MESSAGE: Record<string, string> = {
  INVALID_FIELD_NAME: "上传表单结构不正确，请检查后重试",
  LIMIT_FIELD_ARRAY_INDEX: "上传表单结构不正确，请检查后重试",
  LIMIT_FIELD_NESTING: "上传表单结构不正确，请检查后重试",
  LIMIT_FIELD_COUNT: "上传表单字段数量超过系统限制，请精简后重试",
  LIMIT_FIELD_VALUE: "上传表单文本字段内容超过系统限制，请缩减后重试",
  LIMIT_PART_COUNT: "上传表单内容项数量超过系统限制，请精简后重试",
  LIMIT_FILE_COUNT: "每次仅支持上传一个文件，请重新选择后重试",
  LIMIT_FIELD_KEY: "上传表单字段名称过长，请检查后重试",
  LIMIT_UNEXPECTED_FILE: "上传文件字段名称不正确，请检查后重试",
  MISSING_FIELD_NAME: "上传表单缺少字段名称，请检查后重试",
  STREAM_DESTROYED: "上传文件传输中断，请重新上传"
};

const MULTER_ENGLISH_MESSAGE_TO_CHINESE: Record<string, string> = {
  "Invalid field name": MULTER_CODE_TO_MESSAGE.INVALID_FIELD_NAME,
  "Field name array index too large": MULTER_CODE_TO_MESSAGE.LIMIT_FIELD_ARRAY_INDEX,
  "Field name nesting too deep": MULTER_CODE_TO_MESSAGE.LIMIT_FIELD_NESTING,
  "Too many fields": MULTER_CODE_TO_MESSAGE.LIMIT_FIELD_COUNT,
  "Field value too long": MULTER_CODE_TO_MESSAGE.LIMIT_FIELD_VALUE,
  "Too many parts": MULTER_CODE_TO_MESSAGE.LIMIT_PART_COUNT,
  "Too many files": MULTER_CODE_TO_MESSAGE.LIMIT_FILE_COUNT,
  "Field name too long": MULTER_CODE_TO_MESSAGE.LIMIT_FIELD_KEY,
  "Unexpected file field": MULTER_CODE_TO_MESSAGE.LIMIT_UNEXPECTED_FILE,
  "Unexpected field": MULTER_CODE_TO_MESSAGE.LIMIT_UNEXPECTED_FILE,
  "Field name missing": MULTER_CODE_TO_MESSAGE.MISSING_FIELD_NAME,
  "Multipart: Boundary not found": "上传请求格式不正确，请重新选择文件后重试",
  "Boundary not found": "上传请求格式不正确，请重新选择文件后重试",
  "Multipart: Unexpected end of form": "上传表单未完整传输，请重新上传",
  "Multipart: Unexpected end of file": "上传文件未完整传输，请重新上传",
  "Multipart: Malformed part header": "上传请求头格式不正确，请重新上传"
};

function findMulterChineseMessage(message: string): string | undefined {
  if (Object.hasOwn(MULTER_ENGLISH_MESSAGE_TO_CHINESE, message)) {
    return MULTER_ENGLISH_MESSAGE_TO_CHINESE[message];
  }
  for (const [englishMessage, chineseMessage] of Object.entries(MULTER_ENGLISH_MESSAGE_TO_CHINESE)) {
    // NestJS 11 Multer transformException appends ` - ${error.field}` when field is present.
    if (message.startsWith(`${englishMessage} - `)) {
      return chineseMessage;
    }
  }
  return undefined;
}

function resolveBoundedLimit(
  requested: number | undefined,
  defaultValue: number,
  hardMax: number,
  minValue = 1
): number {
  if (requested === undefined) {
    return Math.min(defaultValue, hardMax);
  }
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested < minValue) {
    return Math.min(defaultValue, hardMax);
  }
  return Math.min(Math.floor(requested), hardMax);
}

function mapMultipartUploadError(error: unknown): unknown {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
  if (code === "LIMIT_FILE_SIZE") {
    return new PayloadTooLargeException("上传文件大小超过系统限制，请压缩后重新上传");
  }
  if (code && Object.hasOwn(MULTER_CODE_TO_MESSAGE, code)) {
    return new BadRequestException(MULTER_CODE_TO_MESSAGE[code]);
  }
  if (code.startsWith("LIMIT_")) {
    return new BadRequestException("上传表单内容超出系统限制，请检查后重试");
  }
  if (
    error instanceof PayloadTooLargeException &&
    (error.message === "File too large" || error.message.startsWith("File too large - "))
  ) {
    return new PayloadTooLargeException("上传文件大小超过系统限制，请压缩后重新上传");
  }
  if (error instanceof BadRequestException) {
    const chineseMessage = findMulterChineseMessage(error.message);
    if (chineseMessage) {
      return new BadRequestException(chineseMessage);
    }
  }
  return error;
}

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
    ? Math.min(Math.floor(configuredDefault), MAX_MULTIPART_FILE_SIZE_LIMIT_BYTES)
    : DEFAULT_MULTIPART_FILE_SIZE_LIMIT_BYTES;
  const fields = resolveBoundedLimit(
    multerOptions.limits?.fields,
    DEFAULT_MULTIPART_FIELDS_LIMIT,
    MAX_MULTIPART_FIELDS_LIMIT,
    0
  );
  const files = resolveBoundedLimit(
    multerOptions.limits?.files,
    DEFAULT_MULTIPART_FILES_LIMIT,
    MAX_MULTIPART_FILES_LIMIT,
    1
  );
  const limits: MulterLimits = {
    ...multerOptions.limits,
    fileSize: resolveBoundedLimit(
      multerOptions.limits?.fileSize,
      fallbackFileSize,
      MAX_MULTIPART_FILE_SIZE_LIMIT_BYTES,
      1
    ),
    fields,
    files,
    fieldSize: resolveBoundedLimit(
      multerOptions.limits?.fieldSize,
      DEFAULT_MULTIPART_FIELD_SIZE_LIMIT_BYTES,
      MAX_MULTIPART_FIELD_SIZE_LIMIT_BYTES,
      1
    ),
    fieldNameSize: resolveBoundedLimit(
      multerOptions.limits?.fieldNameSize,
      DEFAULT_MULTIPART_FIELD_NAME_SIZE_LIMIT_BYTES,
      MAX_MULTIPART_FIELD_NAME_SIZE_LIMIT_BYTES,
      1
    ),
    parts: resolveBoundedLimit(
      multerOptions.limits?.parts,
      Math.max(DEFAULT_MULTIPART_PARTS_LIMIT, fields + files),
      MAX_MULTIPART_PARTS_LIMIT,
      1
    ),
    fieldArrayIndexLimit: MULTIPART_FIELD_ARRAY_INDEX_LIMIT
  };
  const effectiveThreshold =
    diskThresholdBytes !== undefined && Number.isFinite(diskThresholdBytes) && diskThresholdBytes >= 0
      ? diskThresholdBytes
      : resolveDiskUploadThresholdBytes();
  const storage = multerOptions.storage ?? createHybridDiskStorage(effectiveThreshold);
  const BaseInterceptor = NestFileInterceptor(fieldName, {
    ...multerOptions,
    storage,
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
        throw mapMultipartUploadError(error);
      }
    }
  }

  return SafeMultipartFileInterceptor;
}

export function resolveDiskUploadThresholdBytes(): number {
  return configuredDiskThresholdBytes();
}

export async function readUploadedFileBuffer(file: DiskOrMemoryUploadedFile): Promise<Buffer> {
  if (file.buffer) {
    return file.buffer;
  }
  if (file.path) {
    return readFile(file.path);
  }
  return Buffer.alloc(0);
}

export async function readUploadedFileHeader(
  file: DiskOrMemoryUploadedFile,
  maxBytes = 512
): Promise<Buffer> {
  const boundedBytes = Math.max(0, Math.floor(maxBytes));
  if (boundedBytes === 0) {
    return Buffer.alloc(0);
  }
  if (file.buffer) {
    return file.buffer.subarray(0, boundedBytes);
  }
  if (file.path) {
    const handle = await open(file.path, "r");
    try {
      const header = Buffer.alloc(boundedBytes);
      const { bytesRead } = await handle.read(header, 0, boundedBytes, 0);
      return header.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }
  return Buffer.alloc(0);
}

export interface MultipartFileUploadRest {
  originalName?: string;
  mimeType?: string;
  sizeBytes?: number;
  uploadedByUserId: string;
  idempotencyKey?: string;
  contractRichBodyVersionId?: string;
  contractCounterpartyScanVersionId?: string;
  contractQualificationVersionId?: string;
  approvalFormGenerationClaim?: {
    approvalInstanceId: string;
    claimToken: string;
  };
  settlementSignedDocumentGenerationClaim?: {
    settlementId: string;
    claimToken: string;
  };
}

export interface MultipartFileUploadFields {
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedByUserId: string;
  idempotencyKey?: string;
  contractRichBodyVersionId?: string;
  contractCounterpartyScanVersionId?: string;
  contractQualificationVersionId?: string;
  approvalFormGenerationClaim?: {
    approvalInstanceId: string;
    claimToken: string;
  };
  settlementSignedDocumentGenerationClaim?: {
    settlementId: string;
    claimToken: string;
  };
}

export interface SignedSettlementUploadedFileSummary {
  id: string;
  originalName: string;
  mimeType: string;
}

export function uploadMultipartPrivateFile(
  files: {
    uploadPrivateFile(input: MultipartFileUploadFields & { buffer: Buffer; signedSettlementProjectId: string }): Promise<SignedSettlementUploadedFileSummary>;
    uploadPrivateFileFromTempFile(input: MultipartFileUploadFields & { tempFilePath: string; signedSettlementProjectId: string }): Promise<SignedSettlementUploadedFileSummary>;
  },
  file: DiskOrMemoryUploadedFile,
  rest: MultipartFileUploadRest & { signedSettlementProjectId: string }
): Promise<SignedSettlementUploadedFileSummary>;
export function uploadMultipartPrivateFile<TResult>(
  files: {
    uploadPrivateFile(input: MultipartFileUploadFields & { buffer: Buffer; signedSettlementProjectId?: undefined }): Promise<TResult>;
    uploadPrivateFileFromTempFile(input: MultipartFileUploadFields & { tempFilePath: string; signedSettlementProjectId?: undefined }): Promise<TResult>;
  },
  file: DiskOrMemoryUploadedFile,
  rest: MultipartFileUploadRest & { signedSettlementProjectId?: undefined }
): Promise<TResult>;
export function uploadMultipartPrivateFile(
  files: {
    uploadPrivateFile(input: MultipartFileUploadFields & { buffer: Buffer; signedSettlementProjectId?: string }): Promise<unknown>;
    uploadPrivateFileFromTempFile(input: MultipartFileUploadFields & { tempFilePath: string; signedSettlementProjectId?: string }): Promise<unknown>;
  },
  file: DiskOrMemoryUploadedFile,
  rest: MultipartFileUploadRest & { signedSettlementProjectId?: string }
): Promise<unknown> {
  const { originalName, mimeType, sizeBytes, ...extra } = rest;
  const basePayload = {
    ...extra,
    originalName: originalName ?? normalizeUploadedOriginalName(file.originalname),
    mimeType: mimeType ?? file.mimetype,
    sizeBytes: sizeBytes ?? file.size
  };
  if (file.path) {
    return files.uploadPrivateFileFromTempFile({
      ...basePayload,
      tempFilePath: file.path
    });
  }
  return files.uploadPrivateFile({
    ...basePayload,
    buffer: file.buffer ?? Buffer.alloc(0)
  });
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
