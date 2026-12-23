import {
  DEFAULT_OFFICE_PREVIEW_CACHE_MAX_BYTES,
  DEFAULT_OFFICE_PREVIEW_CACHE_MAX_ITEM_BYTES,
  DEFAULT_OFFICE_PREVIEW_CACHE_TTL_MS,
  OfficePreviewMemoryCache
} from "./office-preview-memory-cache";

function makePdfBuffer(sizeBytes: number, tag = "1.7"): Buffer {
  const header = Buffer.from(`%PDF-${tag}-`, "ascii");
  if (sizeBytes <= header.length) {
    return header.subarray(0, sizeBytes);
  }
  const buf = Buffer.alloc(sizeBytes, 0x41);
  header.copy(buf, 0);
  return buf;
}

describe("OfficePreviewMemoryCache", () => {
  it("uses safe defaults and supports valid env overrides with fallback on invalid values", () => {
    const defaultCache = new OfficePreviewMemoryCache({ env: {} });
    expect(defaultCache.stats()).toEqual({
      entryCount: 0,
      totalBytes: 0,
      maxBytes: DEFAULT_OFFICE_PREVIEW_CACHE_MAX_BYTES
    });
    expect(DEFAULT_OFFICE_PREVIEW_CACHE_MAX_BYTES).toBe(48 * 1024 * 1024);
    expect(DEFAULT_OFFICE_PREVIEW_CACHE_MAX_ITEM_BYTES).toBe(15 * 1024 * 1024);
    expect(DEFAULT_OFFICE_PREVIEW_CACHE_TTL_MS).toBe(60 * 60 * 1000);

    const envOverrideCache = new OfficePreviewMemoryCache({
      env: {
        OFFICE_PREVIEW_CACHE_MAX_BYTES: "1024",
        OFFICE_PREVIEW_CACHE_MAX_ITEM_BYTES: "512",
        OFFICE_PREVIEW_CACHE_TTL_MS: "5000"
      }
    });
    expect(envOverrideCache.stats()).toEqual({
      entryCount: 0,
      totalBytes: 0,
      maxBytes: 1024
    });

    const invalidEnvCache = new OfficePreviewMemoryCache({
      env: {
        OFFICE_PREVIEW_CACHE_MAX_BYTES: "-100",
        OFFICE_PREVIEW_CACHE_MAX_ITEM_BYTES: "NaN",
        OFFICE_PREVIEW_CACHE_TTL_MS: "Infinity"
      }
    });
    expect(invalidEnvCache.stats().maxBytes).toBe(DEFAULT_OFFICE_PREVIEW_CACHE_MAX_BYTES);

    const invalidOptionsCache = new OfficePreviewMemoryCache({
      maxBytes: Number.NaN,
      maxItemBytes: -1,
      ttlMs: Number.POSITIVE_INFINITY,
      env: {}
    });
    expect(invalidOptionsCache.stats().maxBytes).toBe(DEFAULT_OFFICE_PREVIEW_CACHE_MAX_BYTES);
  });

  it("stores and retrieves valid PDF buffers and rejects non-PDF buffers", () => {
    const cache = new OfficePreviewMemoryCache({ maxBytes: 1024, maxItemBytes: 512, env: {} });
    const pdf = makePdfBuffer(64, "doc");

    expect(cache.set("file-1", "preview-cache/v1/file-1/sha1.pdf", pdf)).toBe(true);
    expect(cache.get("preview-cache/v1/file-1/sha1.pdf")).toEqual(pdf);
    expect(cache.get("preview-cache/v1/missing/sha.pdf")).toBeNull();
    expect(cache.stats()).toEqual({ entryCount: 1, totalBytes: 64, maxBytes: 1024 });

    // Non-PDF or malformed buffers must be rejected without touching existing entries
    expect(cache.set("file-2", "preview-cache/v1/file-2/bad.pdf", Buffer.from("<html>no</html>"))).toBe(
      false
    );
    expect(cache.set("file-2", "preview-cache/v1/file-2/short.pdf", Buffer.from("%PD"))).toBe(false);
    expect(cache.set("file-2", "preview-cache/v1/file-2/empty.pdf", Buffer.alloc(0))).toBe(false);
    expect(cache.get("preview-cache/v1/file-2/bad.pdf")).toBeNull();
    expect(cache.stats()).toEqual({ entryCount: 1, totalBytes: 64, maxBytes: 1024 });
  });

  it("evicts entries in strict LRU order and refreshes recency on get()", () => {
    const cache = new OfficePreviewMemoryCache({ maxBytes: 250, maxItemBytes: 200, env: {} });
    const a = makePdfBuffer(100, "A");
    const b = makePdfBuffer(100, "B");
    const c = makePdfBuffer(100, "C");

    expect(cache.set("file-a", "k-a", a)).toBe(true);
    expect(cache.set("file-b", "k-b", b)).toBe(true);
    expect(cache.stats()).toEqual({ entryCount: 2, totalBytes: 200, maxBytes: 250 });

    // Touch k-a so k-b becomes the least recently used entry
    expect(cache.get("k-a")).toEqual(a);

    // Inserting k-c (100B) requires evicting k-b (oldest untouched)
    expect(cache.set("file-c", "k-c", c)).toBe(true);
    expect(cache.get("k-b")).toBeNull();
    expect(cache.get("k-a")).toEqual(a);
    expect(cache.get("k-c")).toEqual(c);
    expect(cache.stats()).toEqual({ entryCount: 2, totalBytes: 200, maxBytes: 250 });
  });

  it("strictly enforces the 48 MiB hard ceiling and skips items larger than 15 MiB", () => {
    const cache = new OfficePreviewMemoryCache({ env: {} });
    const fourMiB = 4 * 1024 * 1024;
    const sixteenMiB = 16 * 1024 * 1024;

    // Single item over 15 MiB is safely skipped
    expect(cache.set("huge", "k-huge", makePdfBuffer(sixteenMiB, "huge"))).toBe(false);
    expect(cache.stats()).toEqual({
      entryCount: 0,
      totalBytes: 0,
      maxBytes: DEFAULT_OFFICE_PREVIEW_CACHE_MAX_BYTES
    });

    // Write 15 items x 4 MiB = 60 MiB attempted; hard cap of 48 MiB must never be exceeded
    for (let i = 0; i < 15; i += 1) {
      const ok = cache.set(`file-${i}`, `k-${i}`, makePdfBuffer(fourMiB, String(i)));
      expect(ok).toBe(true);
      const stats = cache.stats();
      expect(stats.totalBytes).toBeLessThanOrEqual(DEFAULT_OFFICE_PREVIEW_CACHE_MAX_BYTES);
    }

    expect(cache.stats()).toEqual({
      entryCount: 12,
      totalBytes: 48 * 1024 * 1024,
      maxBytes: DEFAULT_OFFICE_PREVIEW_CACHE_MAX_BYTES
    });
    // Oldest 3 entries evicted, latest 12 retained
    expect(cache.get("k-0")).toBeNull();
    expect(cache.get("k-1")).toBeNull();
    expect(cache.get("k-2")).toBeNull();
    expect(cache.get("k-3")).not.toBeNull();
    expect(cache.get("k-14")).not.toBeNull();
  });

  it("skips items larger than maxBytes when maxBytes < maxItemBytes without evicting existing entries", () => {
    const cache = new OfficePreviewMemoryCache({ maxBytes: 128, maxItemBytes: 512, env: {} });
    const small = makePdfBuffer(64, "small");
    const tooBigForCap = makePdfBuffer(200, "big");

    expect(cache.set("file-1", "k-1", small)).toBe(true);
    expect(cache.set("file-2", "k-2", tooBigForCap)).toBe(false);
    expect(cache.get("k-1")).toEqual(small);
    expect(cache.stats()).toEqual({ entryCount: 1, totalBytes: 64, maxBytes: 128 });
  });

  it("expires entries using injectable clock and prunes expired items before LRU eviction", () => {
    let now = 1_000_000;
    const cache = new OfficePreviewMemoryCache({
      maxBytes: 200,
      maxItemBytes: 150,
      ttlMs: 10_000,
      now: () => now,
      env: {}
    });

    const a = makePdfBuffer(100, "A");
    const b = makePdfBuffer(100, "B");
    const c = makePdfBuffer(100, "C");

    expect(cache.set("file-a", "k-a", a)).toBe(true);
    now += 5_000;
    expect(cache.set("file-b", "k-b", b)).toBe(true);

    // Just before k-a expires (t = 1_009_999)
    now = 1_009_999;
    expect(cache.get("k-a")).toEqual(a);

    // At exact expiry (t = 1_010_000), k-a expires even though it was just read; k-b is still valid
    now = 1_010_000;
    expect(cache.get("k-a")).toBeNull();
    expect(cache.stats()).toEqual({ entryCount: 1, totalBytes: 100, maxBytes: 200 });

    // Re-insert k-a at t = 1_010_000 (expires at 1_020_000); k-b expires at 1_015_000
    expect(cache.set("file-a", "k-a", a)).toBe(true);
    // Advance so k-b is expired while k-a is still live
    now = 1_015_000;
    // Inserting k-c must prune expired k-b first, preserving live k-a!
    expect(cache.set("file-c", "k-c", c)).toBe(true);
    expect(cache.get("k-b")).toBeNull();
    expect(cache.get("k-a")).toEqual(a);
    expect(cache.get("k-c")).toEqual(c);
    expect(cache.stats()).toEqual({ entryCount: 2, totalBytes: 200, maxBytes: 200 });
  });

  it("disables caching cleanly when maxBytes, maxItemBytes, or ttlMs is 0", () => {
    const zeroCap = new OfficePreviewMemoryCache({ env: { OFFICE_PREVIEW_CACHE_MAX_BYTES: "0" } });
    const zeroItem = new OfficePreviewMemoryCache({
      env: { OFFICE_PREVIEW_CACHE_MAX_ITEM_BYTES: "0" }
    });
    const zeroTtl = new OfficePreviewMemoryCache({ env: { OFFICE_PREVIEW_CACHE_TTL_MS: "0" } });
    const pdf = makePdfBuffer(64, "zero");

    expect(zeroCap.set("f1", "k1", pdf)).toBe(false);
    expect(zeroCap.get("k1")).toBeNull();
    expect(zeroCap.stats()).toEqual({ entryCount: 0, totalBytes: 0, maxBytes: 0 });

    expect(zeroItem.set("f1", "k1", pdf)).toBe(false);
    expect(zeroItem.stats().entryCount).toBe(0);

    expect(zeroTtl.set("f1", "k1", pdf)).toBe(false);
    expect(zeroTtl.stats().entryCount).toBe(0);
  });

  it("evicts all versions for a fileId via evictByFileId and resets totalBytes accurately", () => {
    const cache = new OfficePreviewMemoryCache({ maxBytes: 1024, maxItemBytes: 512, env: {} });
    const v1 = makePdfBuffer(100, "v1");
    const v2 = makePdfBuffer(150, "v2");
    const other = makePdfBuffer(80, "other");

    expect(cache.set("file-target", "preview-cache/v1/file-target/sha1.pdf", v1, "uploads/t1.docx")).toBe(
      true
    );
    expect(cache.set("file-target", "preview-cache/v1/file-target/sha2.pdf", v2, "uploads/t2.docx")).toBe(
      true
    );
    expect(cache.set("file-keep", "preview-cache/v1/file-keep/sha3.pdf", other, "uploads/keep.docx")).toBe(
      true
    );
    expect(cache.stats()).toEqual({ entryCount: 3, totalBytes: 330, maxBytes: 1024 });

    expect(cache.evictByFileId("file-target")).toBe(2);
    expect(cache.get("preview-cache/v1/file-target/sha1.pdf")).toBeNull();
    expect(cache.get("preview-cache/v1/file-target/sha2.pdf")).toBeNull();
    expect(cache.get("preview-cache/v1/file-keep/sha3.pdf")).toEqual(other);
    expect(cache.stats()).toEqual({ entryCount: 1, totalBytes: 80, maxBytes: 1024 });

    // Evicting the remaining file by objectKey brings bytes accurately to 0
    expect(cache.evictByObjectKeys(["uploads/keep.docx"])).toBe(1);
    expect(cache.stats()).toEqual({ entryCount: 0, totalBytes: 0, maxBytes: 1024 });
    expect(cache.evictByFileId("file-target")).toBe(0);
  });

  it("updates byte accounting accurately when replacing an existing cacheKey and supports clear()", () => {
    const cache = new OfficePreviewMemoryCache({ maxBytes: 300, maxItemBytes: 300, env: {} });
    const first = makePdfBuffer(120, "first");
    const bigger = makePdfBuffer(200, "bigger");
    const smaller = makePdfBuffer(50, "smaller");

    expect(cache.set("file-1", "k-same", first)).toBe(true);
    expect(cache.stats()).toEqual({ entryCount: 1, totalBytes: 120, maxBytes: 300 });

    // Replace with a larger buffer on the same key
    expect(cache.set("file-1", "k-same", bigger)).toBe(true);
    expect(cache.get("k-same")).toEqual(bigger);
    expect(cache.stats()).toEqual({ entryCount: 1, totalBytes: 200, maxBytes: 300 });

    // Replace with a smaller buffer on the same key
    expect(cache.set("file-1", "k-same", smaller)).toBe(true);
    expect(cache.get("k-same")).toEqual(smaller);
    expect(cache.stats()).toEqual({ entryCount: 1, totalBytes: 50, maxBytes: 300 });

    // Stats only expose entryCount, totalBytes, maxBytes
    expect(Object.keys(cache.stats()).sort()).toEqual(["entryCount", "maxBytes", "totalBytes"]);

    cache.clear();
    expect(cache.get("k-same")).toBeNull();
    expect(cache.stats()).toEqual({ entryCount: 0, totalBytes: 0, maxBytes: 300 });
  });
});
