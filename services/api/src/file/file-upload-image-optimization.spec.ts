import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharpModule = require("sharp");
import { FileService } from "./file.service";

const sharp = sharpModule as unknown as typeof import("sharp").default;

function createNoisyRgbRaw(width: number, height: number): Buffer {
  const raw = Buffer.alloc(width * height * 3);
  let seed = 0x9e3779b9;
  for (let i = 0; i < raw.length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    raw[i] = (seed >>> 24) & 0xff;
  }
  return raw;
}

describe("FileService uploadPrivateFile backend image fallback & idempotency", () => {
  let storageRoot: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    storageRoot = await mkdtemp(join(tmpdir(), "jg-file-opt-"));
    process.env.FILE_STORAGE_DRIVER = "local";
    process.env.FILE_STORAGE_ROOT = storageRoot;
    process.env.FILE_DOWNLOAD_SECRET = "test-download-secret-32-chars-minimum!!";
  });

  afterEach(async () => {
    process.env = originalEnv;
    await rm(storageRoot, { recursive: true, force: true });
  });

  it("compresses oversized opaque PNG on upload, persists consistent sha256/name/size, and replays cleanly on same idempotencyKey", async () => {
    const records = new Map<string, Record<string, unknown>>();
    const prisma: {
      fileObject: { findUnique: jest.Mock; create: jest.Mock };
      $transaction: jest.Mock;
    } = {
      fileObject: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => records.get(where.id) ?? null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          records.set(String(data.id), data);
          return data;
        })
      },
      $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>): Promise<unknown> => cb(prisma))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new FileService(prisma as never, audit as never);

    const raw = createNoisyRgbRaw(1200, 900);
    const bigOpaquePng = await sharp(raw, { raw: { width: 1200, height: 900, channels: 3 } })
      .png({ compressionLevel: 1 })
      .toBuffer();
    expect(bigOpaquePng.length).toBeGreaterThan(500 * 1024);

    const idempotencyKey = randomUUID();
    const first = await service.uploadPrivateFile({
      originalName: "工地大截图.png",
      mimeType: "image/png",
      sizeBytes: bigOpaquePng.length,
      buffer: bigOpaquePng,
      uploadedByUserId: "user-1",
      idempotencyKey
    });

    expect(first.originalName).toBe("工地大截图.jpg");
    expect(first.mimeType).toBe("image/jpeg");
    expect(first.sizeBytes).toBeLessThan(bigOpaquePng.length);

    const storedBytes = await readFile(join(storageRoot, first.objectKey));
    expect(storedBytes.length).toBe(first.sizeBytes);
    expect(createHash("sha256").update(storedBytes).digest("hex")).toBe(first.contentSha256);

    // Retrying with the exact same raw bytes & idempotencyKey MUST deterministically match and replay.
    const replayed = await service.uploadPrivateFile({
      originalName: "工地大截图.png",
      mimeType: "image/png",
      sizeBytes: bigOpaquePng.length,
      buffer: bigOpaquePng,
      uploadedByUserId: "user-1",
      idempotencyKey
    });
    expect(replayed.id).toBe(first.id);
    expect(replayed.contentSha256).toBe(first.contentSha256);
    expect(prisma.fileObject.create).toHaveBeenCalledTimes(1);
  });

  it("compresses temp-file >2400px JPEG via uploadPrivateFileFromTempFile and cleans up the temp file", async () => {
    const records = new Map<string, Record<string, unknown>>();
    const prisma: {
      fileObject: { findUnique: jest.Mock; create: jest.Mock };
      $transaction: jest.Mock;
    } = {
      fileObject: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => records.get(where.id) ?? null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          records.set(String(data.id), data);
          return data;
        })
      },
      $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>): Promise<unknown> => cb(prisma))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new FileService(prisma as never, audit as never);

    const raw = createNoisyRgbRaw(3000, 2000);
    const bigJpg = await sharp(raw, { raw: { width: 3000, height: 2000, channels: 3 } })
      .jpeg({ quality: 98 })
      .toBuffer();
    const tempFilePath = join(storageRoot, "incoming-temp.jpg");
    await writeFile(tempFilePath, bigJpg);

    const uploaded = await service.uploadPrivateFileFromTempFile({
      originalName: "现场超大图.jpg",
      mimeType: "image/jpeg",
      sizeBytes: bigJpg.length,
      tempFilePath,
      uploadedByUserId: "user-1"
    });

    expect(uploaded.mimeType).toBe("image/jpeg");
    expect(uploaded.sizeBytes).toBeLessThan(bigJpg.length);
    const storedMeta = await sharp(join(storageRoot, uploaded.objectKey)).metadata();
    expect(storedMeta.width).toBe(2400);
    expect(storedMeta.height).toBe(1600);
    await expect(readFile(tempFilePath)).rejects.toThrow();
  });
});
