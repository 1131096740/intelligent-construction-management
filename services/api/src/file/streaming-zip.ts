import { createHash } from "node:crypto";
import { extname } from "node:path";
import { PassThrough, type Readable } from "node:stream";
import * as zlib from "node:zlib";

const ALREADY_COMPRESSED_EXTENSIONS = new Set([
  ".pdf",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".docx",
  ".xlsx",
  ".pptx",
  ".zip",
  ".gz",
  ".7z",
  ".rar",
  ".mp4",
  ".mp3",
  ".woff2",
  ".avif",
  ".heic"
]);

const ZIP_METHOD_STORE = 0;
const ZIP_METHOD_DEFLATE = 8;
const ZIP_FLAG_DATA_DESCRIPTOR = 0x0008;
const ZIP_FLAG_UTF8 = 0x0800;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const nativeCrc32 = (zlib as unknown as {
  crc32?: (data: Uint8Array, value?: number) => number;
}).crc32;

export function updateCrc32(chunk: Uint8Array, current = 0): number {
  if (typeof nativeCrc32 === "function") {
    return nativeCrc32(chunk, current) >>> 0;
  }
  let crc = (current ^ 0xffffffff) >>> 0;
  for (let i = 0; i < chunk.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ chunk[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function shouldStoreWithoutCompression(fileName: string): boolean {
  const ext = extname(fileName).toLowerCase();
  return ALREADY_COMPRESSED_EXTENSIONS.has(ext);
}

interface CentralDirectoryRecord {
  nameBytes: Buffer;
  method: number;
  flags: number;
  dosTime: number;
  dosDate: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  externalAttributes: number;
}

export interface StreamingZipEntryOptions {
  /** Defaults to STORE (false) for already-compressed formats, and STORE unless explicitly requested. */
  compress?: boolean;
  date?: Date;
  expectedSizeBytes?: number;
  expectedSha256?: string;
  signal?: AbortSignal;
}

export interface StreamEntryResult {
  bytesWritten: number;
  compressedBytes: number;
  crc32: number;
  sha256?: string;
  method: number;
}

function encodeDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  return { dosTime, dosDate };
}

function buildLocalFileHeader(
  nameBytes: Buffer,
  method: number,
  flags: number,
  dosTime: number,
  dosDate: number,
  crc32: number,
  compressedSize: number,
  uncompressedSize: number
): Buffer {
  const header = Buffer.allocUnsafe(30 + nameBytes.length);
  header.writeUInt32LE(0x04034b50, 0); // Local file header signature
  header.writeUInt16LE(20, 4); // Version needed to extract (2.0)
  header.writeUInt16LE(flags, 6);
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(dosTime, 10);
  header.writeUInt16LE(dosDate, 12);
  header.writeUInt32LE(crc32 >>> 0, 14);
  header.writeUInt32LE(compressedSize >>> 0, 18);
  header.writeUInt32LE(uncompressedSize >>> 0, 22);
  header.writeUInt16LE(nameBytes.length, 26);
  header.writeUInt16LE(0, 28); // Extra field length
  nameBytes.copy(header, 30);
  return header;
}

function buildDataDescriptor(crc32: number, compressedSize: number, uncompressedSize: number): Buffer {
  const desc = Buffer.allocUnsafe(16);
  desc.writeUInt32LE(0x08074b50, 0); // Data descriptor signature
  desc.writeUInt32LE(crc32 >>> 0, 4);
  desc.writeUInt32LE(compressedSize >>> 0, 8);
  desc.writeUInt32LE(uncompressedSize >>> 0, 12);
  return desc;
}

function buildCentralDirectoryHeader(record: CentralDirectoryRecord): Buffer {
  const header = Buffer.allocUnsafe(46 + record.nameBytes.length);
  header.writeUInt32LE(0x02014b50, 0); // Central file header signature
  header.writeUInt16LE((3 << 8) | 20, 4); // Version made by: Unix (3), spec 2.0
  header.writeUInt16LE(20, 6); // Version needed to extract
  header.writeUInt16LE(record.flags, 8);
  header.writeUInt16LE(record.method, 10);
  header.writeUInt16LE(record.dosTime, 12);
  header.writeUInt16LE(record.dosDate, 14);
  header.writeUInt32LE(record.crc32 >>> 0, 16);
  header.writeUInt32LE(record.compressedSize >>> 0, 20);
  header.writeUInt32LE(record.uncompressedSize >>> 0, 24);
  header.writeUInt16LE(record.nameBytes.length, 28);
  header.writeUInt16LE(0, 30); // Extra field length
  header.writeUInt16LE(0, 32); // Comment length
  header.writeUInt16LE(0, 34); // Disk number start
  header.writeUInt16LE(0, 36); // Internal file attributes
  header.writeUInt32LE(record.externalAttributes >>> 0, 38);
  header.writeUInt32LE(record.localHeaderOffset >>> 0, 42);
  record.nameBytes.copy(header, 46);
  return header;
}

function buildEndOfCentralDirectory(
  entryCount: number,
  centralDirectorySize: number,
  centralDirectoryOffset: number
): Buffer {
  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // Number of this disk
  eocd.writeUInt16LE(0, 6); // Disk where CD starts
  eocd.writeUInt16LE(entryCount, 8);
  eocd.writeUInt16LE(entryCount, 10);
  eocd.writeUInt32LE(centralDirectorySize >>> 0, 12);
  eocd.writeUInt32LE(centralDirectoryOffset >>> 0, 16);
  eocd.writeUInt16LE(0, 20); // Comment length
  return eocd;
}

/**
 * True streaming ZIP archive writer with backpressure, abort safety, and zero whole-archive buffering.
 * Defaults to STORE (compression level 0) for already-compressed formats (PDF, JPG, PNG, WebP, DOCX, XLSX, ZIP).
 */
export class StreamingZipWriter {
  readonly output: PassThrough;
  private offset = 0;
  private readonly records: CentralDirectoryRecord[] = [];
  private finalized = false;
  private aborted = false;

  constructor(options?: { highWaterMark?: number }) {
    this.output = new PassThrough({
      highWaterMark: options?.highWaterMark ?? 64 * 1024
    });
  }

  private assertWritable(signal?: AbortSignal): void {
    if (this.finalized) {
      throw new Error("ZIP 打包流已结束，不能继续写入");
    }
    if (this.aborted || this.output.destroyed || this.output.writableEnded || signal?.aborted) {
      throw new Error("ZIP 打包下载已中止");
    }
  }

  private async writeChunk(chunk: Buffer, signal?: AbortSignal): Promise<void> {
    this.assertWritable(signal);
    this.offset += chunk.length;
    if (this.output.write(chunk)) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        this.output.off("drain", onDrain);
        this.output.off("close", onAbort);
        this.output.off("error", onError);
        signal?.removeEventListener("abort", onAbort);
      };
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onAbort = () => {
        cleanup();
        reject(new Error("ZIP 打包下载已中止"));
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };
      this.output.once("drain", onDrain);
      this.output.once("close", onAbort);
      this.output.once("error", onError);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  async addDirectory(dirPath: string, options: { date?: Date; signal?: AbortSignal } = {}): Promise<void> {
    this.assertWritable(options.signal);
    const normalized = dirPath.endsWith("/") ? dirPath : `${dirPath}/`;
    const nameBytes = Buffer.from(normalized, "utf8");
    const { dosTime, dosDate } = encodeDosDateTime(options.date ?? new Date());
    const localHeaderOffset = this.offset;
    const flags = ZIP_FLAG_UTF8;
    const header = buildLocalFileHeader(nameBytes, ZIP_METHOD_STORE, flags, dosTime, dosDate, 0, 0, 0);
    await this.writeChunk(header, options.signal);
    this.records.push({
      nameBytes,
      method: ZIP_METHOD_STORE,
      flags,
      dosTime,
      dosDate,
      crc32: 0,
      compressedSize: 0,
      uncompressedSize: 0,
      localHeaderOffset,
      externalAttributes: (0o040755 << 16) | 0x10
    });
  }

  async addBufferEntry(
    entryPath: string,
    data: Buffer,
    options: StreamingZipEntryOptions = {}
  ): Promise<StreamEntryResult> {
    this.assertWritable(options.signal);
    const nameBytes = Buffer.from(entryPath, "utf8");
    const { dosTime, dosDate } = encodeDosDateTime(options.date ?? new Date());
    const shouldCompress = options.compress === true && !shouldStoreWithoutCompression(entryPath);
    const method = shouldCompress ? ZIP_METHOD_DEFLATE : ZIP_METHOD_STORE;
    const crc = updateCrc32(data, 0);
    const payload = shouldCompress ? zlib.deflateRawSync(data, { level: 1 }) : data;
    const flags = ZIP_FLAG_UTF8;
    const localHeaderOffset = this.offset;

    const header = buildLocalFileHeader(
      nameBytes,
      method,
      flags,
      dosTime,
      dosDate,
      crc,
      payload.length,
      data.length
    );
    await this.writeChunk(header, options.signal);
    if (payload.length > 0) {
      await this.writeChunk(payload, options.signal);
    }

    this.records.push({
      nameBytes,
      method,
      flags,
      dosTime,
      dosDate,
      crc32: crc,
      compressedSize: payload.length,
      uncompressedSize: data.length,
      localHeaderOffset,
      externalAttributes: 0o100644 << 16
    });

    return {
      bytesWritten: data.length,
      compressedBytes: payload.length,
      crc32: crc,
      method
    };
  }

  async addStreamEntry(
    entryPath: string,
    source: Readable,
    options: StreamingZipEntryOptions = {}
  ): Promise<StreamEntryResult> {
    try {
      this.assertWritable(options.signal);
    } catch (error) {
      source.destroy();
      throw error;
    }
    const nameBytes = Buffer.from(entryPath, "utf8");
    const { dosTime, dosDate } = encodeDosDateTime(options.date ?? new Date());
    const shouldCompress = options.compress === true && !shouldStoreWithoutCompression(entryPath);
    const method = shouldCompress ? ZIP_METHOD_DEFLATE : ZIP_METHOD_STORE;
    const flags = ZIP_FLAG_UTF8 | ZIP_FLAG_DATA_DESCRIPTOR;
    const localHeaderOffset = this.offset;
    const header = buildLocalFileHeader(nameBytes, method, flags, dosTime, dosDate, 0, 0, 0);

    let crc = 0;
    let uncompressedSize = 0;
    let compressedSize = 0;
    const shaHash = options.expectedSha256 !== undefined ? createHash("sha256") : null;

    const abortListener = () => {
      source.destroy(new Error("ZIP 打包下载已中止"));
    };
    options.signal?.addEventListener("abort", abortListener, { once: true });

    try {
      await this.writeChunk(header, options.signal);

      if (method === ZIP_METHOD_STORE) {
        for await (const rawChunk of source) {
          this.assertWritable(options.signal);
          const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);
          if (chunk.length === 0) continue;
          crc = updateCrc32(chunk, crc);
          shaHash?.update(chunk);
          uncompressedSize += chunk.length;
          compressedSize += chunk.length;
          if (options.expectedSizeBytes !== undefined && uncompressedSize > options.expectedSizeBytes) {
            throw new Error("资料文件实际大小超出登记大小");
          }
          await this.writeChunk(chunk, options.signal);
        }
      } else {
        const deflater = zlib.createDeflateRaw({ level: 1 });
        let feedError: unknown = null;
        const feedPromise = (async () => {
          try {
            for await (const rawChunk of source) {
              this.assertWritable(options.signal);
              const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);
              if (chunk.length === 0) continue;
              crc = updateCrc32(chunk, crc);
              shaHash?.update(chunk);
              uncompressedSize += chunk.length;
              if (options.expectedSizeBytes !== undefined && uncompressedSize > options.expectedSizeBytes) {
                throw new Error("资料文件实际大小超出登记大小");
              }
              if (!deflater.write(chunk)) {
                await new Promise<void>((resolve, reject) => {
                  const cleanup = () => {
                    deflater.off("drain", onDrain);
                    deflater.off("error", onErr);
                    deflater.off("close", onClose);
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
                    reject(new Error("ZIP 压缩流已提前关闭"));
                  };
                  deflater.once("drain", onDrain);
                  deflater.once("error", onErr);
                  deflater.once("close", onClose);
                });
              }
            }
            deflater.end();
          } catch (error) {
            feedError = error;
            deflater.destroy(error instanceof Error ? error : new Error(String(error)));
          }
        })();

        try {
          for await (const compressedChunk of deflater) {
            this.assertWritable(options.signal);
            const chunk = Buffer.isBuffer(compressedChunk)
              ? compressedChunk
              : Buffer.from(compressedChunk as Uint8Array);
            compressedSize += chunk.length;
            await this.writeChunk(chunk, options.signal);
          }
        } catch (consumeError) {
          deflater.destroy();
          source.destroy();
          await feedPromise;
          throw consumeError;
        }
        await feedPromise;
        if (feedError !== null) {
          throw feedError;
        }
      }

      if (options.expectedSizeBytes !== undefined && uncompressedSize !== options.expectedSizeBytes) {
        throw new Error("资料文件大小与登记记录不一致");
      }
      const actualSha256 = shaHash?.digest("hex");
      if (options.expectedSha256 !== undefined && actualSha256 !== options.expectedSha256) {
        throw new Error("资料文件完整性校验失败");
      }

      await this.writeChunk(buildDataDescriptor(crc, compressedSize, uncompressedSize), options.signal);

      this.records.push({
        nameBytes,
        method,
        flags,
        dosTime,
        dosDate,
        crc32: crc,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
        externalAttributes: 0o100644 << 16
      });

      return {
        bytesWritten: uncompressedSize,
        compressedBytes: compressedSize,
        crc32: crc,
        ...(actualSha256 !== undefined ? { sha256: actualSha256 } : {}),
        method
      };
    } catch (error) {
      source.destroy();
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", abortListener);
    }
  }

  async finalize(signal?: AbortSignal, options?: { deferEnd?: boolean }): Promise<void> {
    if (this.finalized) return;
    this.assertWritable(signal);
    const centralDirectoryOffset = this.offset;
    for (const record of this.records) {
      await this.writeChunk(buildCentralDirectoryHeader(record), signal);
    }
    const centralDirectorySize = this.offset - centralDirectoryOffset;
    await this.writeChunk(
      buildEndOfCentralDirectory(this.records.length, centralDirectorySize, centralDirectoryOffset),
      signal
    );
    this.finalized = true;
    if (!options?.deferEnd) {
      this.output.end();
    }
  }

  end(): void {
    if (!this.aborted && !this.output.writableEnded && !this.output.destroyed) {
      this.output.end();
    }
  }

  abort(error?: Error): void {
    if (this.aborted) return;
    this.aborted = true;
    if (!this.output.destroyed) {
      this.output.destroy(error);
    }
  }
}

export async function collectReadableToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

export interface SyncZipBufferEntry {
  entryPath: string;
  data: Buffer;
  compress?: boolean;
  date?: Date;
}

/**
 * Synchronous ZIP builder for small in-memory callers; defaults to STORE (method 0)
 * for already-compressed formats so PDF/image/Office payloads never burn CPU on DEFLATE.
 */
export function buildZipBufferSync(entries: readonly SyncZipBufferEntry[]): Buffer {
  const parts: Buffer[] = [];
  const records: CentralDirectoryRecord[] = [];
  let offset = 0;
  const fallbackDate = new Date();

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.entryPath, "utf8");
    const { dosTime, dosDate } = encodeDosDateTime(entry.date ?? fallbackDate);
    const shouldCompress = entry.compress === true && !shouldStoreWithoutCompression(entry.entryPath);
    const method = shouldCompress ? ZIP_METHOD_DEFLATE : ZIP_METHOD_STORE;
    const crc = updateCrc32(entry.data, 0);
    const payload = shouldCompress ? zlib.deflateRawSync(entry.data, { level: 1 }) : entry.data;
    const flags = ZIP_FLAG_UTF8;
    const header = buildLocalFileHeader(
      nameBytes,
      method,
      flags,
      dosTime,
      dosDate,
      crc,
      payload.length,
      entry.data.length
    );
    parts.push(header);
    if (payload.length > 0) {
      parts.push(payload);
    }
    records.push({
      nameBytes,
      method,
      flags,
      dosTime,
      dosDate,
      crc32: crc,
      compressedSize: payload.length,
      uncompressedSize: entry.data.length,
      localHeaderOffset: offset,
      externalAttributes: 0o100644 << 16
    });
    offset += header.length + payload.length;
  }

  const centralDirectoryOffset = offset;
  let centralDirectorySize = 0;
  for (const record of records) {
    const cd = buildCentralDirectoryHeader(record);
    parts.push(cd);
    centralDirectorySize += cd.length;
  }
  parts.push(buildEndOfCentralDirectory(records.length, centralDirectorySize, centralDirectoryOffset));
  return Buffer.concat(parts);
}
