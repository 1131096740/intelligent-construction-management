import { Inject, Injectable, Optional } from "@nestjs/common";
import { isValidCachedPdfBuffer } from "./office-preview-pdf";

export const DEFAULT_OFFICE_PREVIEW_CACHE_MAX_BYTES = 48 * 1024 * 1024;
export const DEFAULT_OFFICE_PREVIEW_CACHE_MAX_ITEM_BYTES = 15 * 1024 * 1024;
export const DEFAULT_OFFICE_PREVIEW_CACHE_TTL_MS = 60 * 60 * 1000;

export const OFFICE_PREVIEW_MEMORY_CACHE_OPTIONS = Symbol(
  "OFFICE_PREVIEW_MEMORY_CACHE_OPTIONS"
);

export interface OfficePreviewMemoryCacheOptions {
  maxBytes?: number;
  maxItemBytes?: number;
  ttlMs?: number;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
}

export interface OfficePreviewMemoryCacheStats {
  entryCount: number;
  totalBytes: number;
  maxBytes: number;
}

interface CacheEntry {
  fileId: string;
  cacheKey: string;
  objectKey?: string;
  buffer: Buffer;
  byteLength: number;
  expiresAt: number;
}

function resolveNonNegativeInt(value: number | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.floor(value);
}

function parseNonNegativeIntEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/u.test(trimmed)) {
    return fallback;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

/**
 * 进程内有界内存 LRU 缓存（专用于 Office 在线预览 PDF）。
 *
 * - 零落盘、零 COS 请求；
 * - 严格保证任意时刻 `totalBytes <= maxBytes`；
 * - 仅缓存合法 PDF Buffer，支持按 `fileId` / `objectKey` 精确驱逐与 TTL 自动淘汰；
 * - `stats()` 仅暴露计数与字节规模，绝不暴露内容、路径或文件名。
 */
@Injectable()
export class OfficePreviewMemoryCache {
  private readonly maxBytes: number;
  private readonly maxItemBytes: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, CacheEntry>();
  private readonly keysByFileId = new Map<string, Set<string>>();
  private readonly keysByObjectKey = new Map<string, Set<string>>();
  private totalBytes = 0;

  constructor(
    @Optional()
    @Inject(OFFICE_PREVIEW_MEMORY_CACHE_OPTIONS)
    options: OfficePreviewMemoryCacheOptions = {}
  ) {
    const env = options.env ?? process.env;
    this.maxBytes =
      options.maxBytes !== undefined
        ? resolveNonNegativeInt(options.maxBytes, DEFAULT_OFFICE_PREVIEW_CACHE_MAX_BYTES)
        : parseNonNegativeIntEnv(
            env.OFFICE_PREVIEW_CACHE_MAX_BYTES,
            DEFAULT_OFFICE_PREVIEW_CACHE_MAX_BYTES
          );
    this.maxItemBytes =
      options.maxItemBytes !== undefined
        ? resolveNonNegativeInt(options.maxItemBytes, DEFAULT_OFFICE_PREVIEW_CACHE_MAX_ITEM_BYTES)
        : parseNonNegativeIntEnv(
            env.OFFICE_PREVIEW_CACHE_MAX_ITEM_BYTES,
            DEFAULT_OFFICE_PREVIEW_CACHE_MAX_ITEM_BYTES
          );
    this.ttlMs =
      options.ttlMs !== undefined
        ? resolveNonNegativeInt(options.ttlMs, DEFAULT_OFFICE_PREVIEW_CACHE_TTL_MS)
        : parseNonNegativeIntEnv(
            env.OFFICE_PREVIEW_CACHE_TTL_MS,
            DEFAULT_OFFICE_PREVIEW_CACHE_TTL_MS
          );
    this.now = options.now ?? Date.now;
  }

  get(cacheKey: string): Buffer | null {
    if (!cacheKey) {
      return null;
    }
    const entry = this.entries.get(cacheKey);
    if (!entry) {
      return null;
    }
    const currentNow = this.now();
    if (entry.expiresAt <= currentNow) {
      this.deleteEntry(cacheKey);
      return null;
    }
    if (!isValidCachedPdfBuffer(entry.buffer)) {
      this.deleteEntry(cacheKey);
      return null;
    }
    // 命中时刷新 LRU 顺序：删除后重新插入 Map 尾部（最近使用）
    this.entries.delete(cacheKey);
    this.entries.set(cacheKey, entry);
    return entry.buffer;
  }

  set(fileId: string, cacheKey: string, pdfBuffer: Buffer, objectKey?: string): boolean {
    if (!fileId || !cacheKey) {
      return false;
    }
    if (!isValidCachedPdfBuffer(pdfBuffer)) {
      return false;
    }
    const byteLength = pdfBuffer.byteLength;
    if (
      this.maxBytes <= 0 ||
      this.maxItemBytes <= 0 ||
      this.ttlMs <= 0 ||
      byteLength <= 0 ||
      byteLength > this.maxItemBytes ||
      byteLength > this.maxBytes
    ) {
      return false;
    }

    const currentNow = this.now();
    this.deleteEntry(cacheKey);
    this.pruneExpired(currentNow);

    while (this.totalBytes + byteLength > this.maxBytes) {
      const oldest = this.entries.keys().next();
      if (oldest.done) {
        break;
      }
      this.deleteEntry(oldest.value);
    }

    if (this.totalBytes + byteLength > this.maxBytes) {
      return false;
    }

    const normalizedObjectKey = objectKey?.trim() || undefined;
    const entry: CacheEntry = {
      fileId,
      cacheKey,
      objectKey: normalizedObjectKey,
      buffer: pdfBuffer,
      byteLength,
      expiresAt: currentNow + this.ttlMs
    };

    this.entries.set(cacheKey, entry);
    this.totalBytes += byteLength;

    let fileKeys = this.keysByFileId.get(fileId);
    if (!fileKeys) {
      fileKeys = new Set<string>();
      this.keysByFileId.set(fileId, fileKeys);
    }
    fileKeys.add(cacheKey);

    if (normalizedObjectKey) {
      let objectKeys = this.keysByObjectKey.get(normalizedObjectKey);
      if (!objectKeys) {
        objectKeys = new Set<string>();
        this.keysByObjectKey.set(normalizedObjectKey, objectKeys);
      }
      objectKeys.add(cacheKey);
    }

    return true;
  }

  evictByFileId(fileId: string): number {
    if (!fileId) {
      return 0;
    }
    const keys = this.keysByFileId.get(fileId);
    if (!keys || keys.size === 0) {
      return 0;
    }
    let evicted = 0;
    for (const cacheKey of [...keys]) {
      if (this.deleteEntry(cacheKey)) {
        evicted += 1;
      }
    }
    return evicted;
  }

  evictByObjectKey(objectKey: string): number {
    const normalized = objectKey.trim();
    if (!normalized) {
      return 0;
    }
    const keys = this.keysByObjectKey.get(normalized);
    if (!keys || keys.size === 0) {
      return 0;
    }
    let evicted = 0;
    for (const cacheKey of [...keys]) {
      if (this.deleteEntry(cacheKey)) {
        evicted += 1;
      }
    }
    return evicted;
  }

  evictByObjectKeys(objectKeys: readonly string[]): number {
    let evicted = 0;
    for (const objectKey of objectKeys) {
      evicted += this.evictByObjectKey(objectKey);
    }
    return evicted;
  }

  clear(): void {
    this.entries.clear();
    this.keysByFileId.clear();
    this.keysByObjectKey.clear();
    this.totalBytes = 0;
  }

  stats(): OfficePreviewMemoryCacheStats {
    return {
      entryCount: this.entries.size,
      totalBytes: this.totalBytes,
      maxBytes: this.maxBytes
    };
  }

  private pruneExpired(currentNow: number): void {
    for (const [cacheKey, entry] of this.entries) {
      if (entry.expiresAt <= currentNow) {
        this.deleteEntry(cacheKey);
      }
    }
  }

  private deleteEntry(cacheKey: string): boolean {
    const existing = this.entries.get(cacheKey);
    if (!existing) {
      return false;
    }
    this.entries.delete(cacheKey);
    this.totalBytes -= existing.byteLength;
    if (this.totalBytes < 0) {
      this.totalBytes = 0;
    }

    const fileKeys = this.keysByFileId.get(existing.fileId);
    if (fileKeys) {
      fileKeys.delete(cacheKey);
      if (fileKeys.size === 0) {
        this.keysByFileId.delete(existing.fileId);
      }
    }

    if (existing.objectKey) {
      const objectKeys = this.keysByObjectKey.get(existing.objectKey);
      if (objectKeys) {
        objectKeys.delete(cacheKey);
        if (objectKeys.size === 0) {
          this.keysByObjectKey.delete(existing.objectKey);
        }
      }
    }

    return true;
  }
}
