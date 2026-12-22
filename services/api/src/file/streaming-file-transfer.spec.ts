import { createHash } from "node:crypto";
import { access, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { EventEmitter } from "node:events";
import type { AuditService } from "../audit/audit.service";
import type { PrismaService } from "../database/prisma.service";
import { FileController } from "./file.controller";
import { FileService, PrivateFileStorage } from "./file.service";
import { collectReadableToBuffer } from "./streaming-zip";
import { createHybridDiskStorage } from "./uploaded-file";

describe("Non-buffering file transfer, COS presigned GET, and hybrid diskStorage upload", () => {
  const originalEnv = { ...process.env };
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "jg-wave1c-file-"));
    process.env.FILE_STORAGE_ROOT = tempRoot;
    process.env.FILE_DOWNLOAD_SECRET = "wave1c-test-download-secret";
    delete process.env.FILE_STORAGE_DRIVER;
    delete process.env.COS_BUCKET;
    delete process.env.COS_REGION;
    delete process.env.COS_SECRET_ID;
    delete process.env.COS_SECRET_KEY;
    delete process.env.COS_SESSION_TOKEN;
    delete process.env.FILE_DOWNLOAD_COS_PRESIGNED_REDIRECT;
    delete process.env.FILE_DOWNLOAD_PRESIGNED_GET_ENABLED;
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    await rm(tempRoot, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  it("streams local file reads and writes via temp file without full-buffer copy and cleans up temp file", async () => {
    const storage = new PrivateFileStorage();
    const payload = Buffer.from(
      "%PDF-1.4\n%" +
        "streamed-upload-payload-".repeat(2000) +
        "\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\nxref\n0 4\n0000000000 65535 f \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n",
      "utf8"
    );
    const tempUpload = join(tempRoot, "incoming-upload.tmp");
    await writeFile(tempUpload, payload);

    const createdFiles: Array<Record<string, unknown>> = [];
    const prisma = {
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          fileObject: {
            create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
              createdFiles.push(data);
              return data;
            })
          }
        })
      )
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage
    );

    const registered = await service.uploadPrivateFileFromTempFile({
      originalName: "大合同扫描件.pdf",
      mimeType: "application/pdf",
      sizeBytes: payload.length,
      uploadedByUserId: "contract-staff-1",
      tempFilePath: tempUpload
    });

    // Temp file MUST be unconditionally removed after upload.
    await expect(access(tempUpload)).rejects.toMatchObject({ code: "ENOENT" });
    expect(registered.contentSha256).toBe(createHash("sha256").update(payload).digest("hex"));
    expect(createdFiles).toHaveLength(1);

    // Stream read back without full-file storage.read()
    const stream = await storage.openReadStream(registered.objectKey);
    const readBack = await collectReadableToBuffer(stream);
    expect(readBack).toEqual(payload);
  });

  it("cleans up temp file even when upload validation fails", async () => {
    const storage = new PrivateFileStorage();
    const tempUpload = join(tempRoot, "bad-ext.tmp");
    await writeFile(tempUpload, Buffer.from("not-allowed"));
    const service = new FileService(
      { $transaction: jest.fn() } as unknown as PrismaService,
      { record: jest.fn() } as unknown as AuditService,
      storage
    );

    await expect(
      service.uploadPrivateFileFromTempFile({
        originalName: "malware.exe",
        mimeType: "application/octet-stream",
        sizeBytes: 11,
        uploadedByUserId: "user-1",
        tempFilePath: tempUpload
      })
    ).rejects.toThrow("文件格式不支持");

    await expect(access(tempUpload)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("spills Multer hybrid storage to disk above threshold and stays in memory below threshold", async () => {
    const engine = createHybridDiskStorage(64);

    // Below threshold -> memory buffer
    const smallInfo = await new Promise<{ buffer?: Buffer; path?: string; size?: number }>((resolve, reject) => {
      engine._handleFile(
        {} as never,
        { stream: Readable.from([Buffer.from("small-payload")]) },
        (err, info) => (err ? reject(err) : resolve(info ?? {}))
      );
    });
    expect(smallInfo.buffer).toEqual(Buffer.from("small-payload"));
    expect(smallInfo.path).toBeUndefined();

    // Above threshold -> temp file on disk
    const bigPayload = Buffer.alloc(256, 0x42);
    const bigInfo = await new Promise<{ buffer?: Buffer; path?: string; size?: number }>((resolve, reject) => {
      engine._handleFile(
        {} as never,
        { stream: Readable.from([bigPayload.subarray(0, 40), bigPayload.subarray(40)]) },
        (err, info) => (err ? reject(err) : resolve(info ?? {}))
      );
    });
    expect(bigInfo.buffer).toBeUndefined();
    expect(bigInfo.path).toBeTruthy();
    expect(bigInfo.size).toBe(256);
    expect(await readFile(bigInfo.path!)).toEqual(bigPayload);

    await new Promise<void>((resolve) => engine._removeFile({} as never, bigInfo, () => resolve()));
    await expect(access(bigInfo.path!)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("generates short-lived COS presigned GET URL with HMAC-SHA1 signature and clamps TTL to 60-300s", () => {
    process.env.FILE_STORAGE_DRIVER = "cos";
    process.env.COS_BUCKET = "jiangkong-private-1250000000";
    process.env.COS_REGION = "ap-chengdu";
    process.env.COS_SECRET_ID = "AKIDTEST123456";
    process.env.COS_SECRET_KEY = "SECRETKEYTEST123456";

    const storage = new PrivateFileStorage();
    const signed = storage.createPresignedGetUrl("uploads/2026/合同原件.pdf", {
      originalName: "合同原件.pdf",
      mimeType: "application/pdf",
      accessMode: "download",
      ttlSeconds: 9999 // must clamp to 300s
    });

    expect(signed).not.toBeNull();
    // Verify RAW COS V5 query string uses literal `;` delimiters (NEVER `%3B`) and ASCII-sorted params.
    expect(signed!.url).toMatch(/&q-sign-time=\d+;\d+&q-key-time=\d+;\d+&q-header-list=host&q-url-param-list=response-cache-control;response-content-disposition;response-content-type&q-signature=[0-9a-f]{40}$/u);
    expect(signed!.url).not.toContain("q-sign-time=" + encodeURIComponent(";"));
    expect(signed!.url).not.toMatch(/q-(?:sign-time|key-time|url-param-list)=[^&]*%3B/iu);

    const parsed = new URL(signed!.url);
    expect(parsed.origin).toBe("https://jiangkong-private-1250000000.cos.ap-chengdu.myqcloud.com");
    expect(parsed.searchParams.get("q-sign-algorithm")).toBe("sha1");
    expect(parsed.searchParams.get("q-ak")).toBe("AKIDTEST123456");
    expect(parsed.searchParams.get("q-header-list")).toBe("host");
    expect(parsed.searchParams.get("q-signature")).toMatch(/^[0-9a-f]{40}$/u);
    expect(parsed.searchParams.get("response-cache-control")).toBe("private, no-store");
    expect(parsed.searchParams.get("response-content-disposition")).toContain("attachment; filename*=UTF-8''");
    expect(parsed.searchParams.get("response-content-type")).toBe("application/pdf");

    const [startSec, endSec] = (parsed.searchParams.get("q-key-time") ?? "").split(";").map(Number);
    expect(endSec - startSec).toBe(300);
  });

  it("authorizes and audits BEFORE returning COS presigned GET in createPresignedDownload", async () => {
    process.env.FILE_STORAGE_DRIVER = "cos";
    process.env.COS_BUCKET = "jiangkong-private-1250000000";
    process.env.COS_REGION = "ap-chengdu";
    process.env.COS_SECRET_ID = "AKIDTEST123456";
    process.env.COS_SECRET_KEY = "SECRETKEYTEST123456";

    const storage = new PrivateFileStorage();
    const fileRecord = {
      id: "file-cos-1",
      bucket: "jiangkong-private-1250000000",
      objectKey: "uploads/test-1.pdf",
      originalName: "结算资料.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1024,
      uploadedByUserId: "actor-1",
      storageStatus: "active",
      contentSha256: "a".repeat(64)
    };
    const tx = {
      fileObject: { findUnique: jest.fn().mockResolvedValue(fileRecord) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractArchiveEvidenceFile: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage
    );
    jest.spyOn(service as unknown as {
      assertCanDownloadFileObject: (...args: unknown[]) => Promise<undefined>;
    }, "assertCanDownloadFileObject").mockResolvedValue(undefined);

    const result = await service.createPresignedDownload("file-cos-1", {
      actorUserId: "actor-1",
      downloadReason: "合同归档复核"
    });

    expect(result.delivery).toBe("presigned_cos");
    if (result.delivery === "presigned_cos") {
      expect(result.presignedUrl).toContain("jiangkong-private-1250000000.cos.ap-chengdu.myqcloud.com");
      expect(result.presignedUrl).toContain("q-signature=");
    }
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "actor-1",
        action: "file.download",
        businessType: "file_object",
        businessId: "file-cos-1",
        metadata: expect.objectContaining({
          delivery: "presigned_cos",
          downloadReason: "合同归档复核"
        })
      })
    );
  });

  it("keeps Authorization-bearing fetch callers on direct streaming even when COS redirect flag is enabled", async () => {
    process.env.FILE_DOWNLOAD_COS_PRESIGNED_REDIRECT = "true";
    const openPrivateFileDownload = jest.fn().mockResolvedValue({
      mode: "stream",
      file: { id: "f-1", originalName: "合同.pdf", mimeType: "application/pdf", sizeBytes: 5 },
      stream: Readable.from([Buffer.from("%PDF-")]),
      accessMode: "download"
    });
    const controller = new FileController({ openPrivateFileDownload } as never);
    const res = Object.assign(new EventEmitter(), { set: jest.fn(), status: jest.fn() });

    await controller.download(
      "f-1",
      "user-1",
      "2099-01-01T00:00:00.000Z",
      "reason",
      "download",
      "tok",
      res,
      undefined,
      undefined,
      { headers: { authorization: "Bearer jwt-token", "sec-fetch-mode": "navigate" } }
    );

    expect(openPrivateFileDownload).toHaveBeenCalledWith(
      "f-1",
      expect.anything(),
      expect.objectContaining({ allowPresignedRedirect: false })
    );
  });

  it("allows opt-in presigned redirect when delivery=redirect or browser navigation without Authorization", async () => {
    process.env.FILE_DOWNLOAD_COS_PRESIGNED_REDIRECT = "true";
    const openPrivateFileDownload = jest.fn().mockResolvedValue({
      mode: "redirect",
      file: { id: "f-1", originalName: "合同.pdf", mimeType: "application/pdf", sizeBytes: 5 },
      presignedUrl: "https://bucket.cos.ap-chengdu.myqcloud.com/uploads/f-1.pdf?q-signature=abc",
      expiresAt: "2099-01-01T00:02:00.000Z",
      accessMode: "download"
    });
    const controller = new FileController({ openPrivateFileDownload } as never);
    const res = Object.assign(new EventEmitter(), { set: jest.fn(), status: jest.fn() });

    await controller.download(
      "f-1",
      "user-1",
      "2099-01-01T00:00:00.000Z",
      "reason",
      "download",
      "tok",
      res,
      undefined,
      undefined,
      { headers: { "sec-fetch-mode": "navigate" } }
    );

    expect(openPrivateFileDownload).toHaveBeenCalledWith(
      "f-1",
      expect.anything(),
      expect.objectContaining({ allowPresignedRedirect: true })
    );
    expect(res.status).toHaveBeenCalledWith(302);
    expect(res.set).toHaveBeenCalledWith(
      expect.objectContaining({
        Location: "https://bucket.cos.ap-chengdu.myqcloud.com/uploads/f-1.pdf?q-signature=abc",
        "Cache-Control": "private, no-store"
      })
    );
  });

  it("negotiates presigned download on POST /files/:fileId/download-ticket?delivery=presigned while keeping default unchanged", async () => {
    const createDownloadTicket = jest.fn().mockResolvedValue({
      downloadUrl: "/files/f-1/download?token=legacy",
      expiresAt: "2099-01-01T00:02:00.000Z"
    });
    const createPresignedDownload = jest.fn().mockResolvedValue({
      delivery: "presigned_cos",
      presignedUrl: "https://bucket.cos.ap-chengdu.myqcloud.com/uploads/f-1.pdf?q-signature=abc",
      expiresAt: "2099-01-01T00:02:00.000Z"
    });
    const controller = new FileController({
      createDownloadTicket,
      createPresignedDownload
    } as never);

    const legacy = await controller.createDownloadTicket(
      "f-1",
      { id: "user-1" } as never,
      { downloadReason: "审阅" }
    );
    expect(legacy).toEqual({
      downloadUrl: "/files/f-1/download?token=legacy",
      expiresAt: "2099-01-01T00:02:00.000Z"
    });
    expect(createDownloadTicket).toHaveBeenCalledTimes(1);
    expect(createPresignedDownload).not.toHaveBeenCalled();

    const presigned = await controller.createDownloadTicket(
      "f-1",
      { id: "user-1" } as never,
      { downloadReason: "审阅" },
      "presigned"
    );
    expect(presigned).toEqual({
      delivery: "presigned_cos",
      presignedUrl: "https://bucket.cos.ap-chengdu.myqcloud.com/uploads/f-1.pdf?q-signature=abc",
      expiresAt: "2099-01-01T00:02:00.000Z"
    });
    expect(createPresignedDownload).toHaveBeenCalledTimes(1);
  });

  it("never redirects Authorization-bearing requests even when delivery=redirect is passed", async () => {
    const openPrivateFileDownload = jest.fn().mockResolvedValue({
      mode: "stream",
      file: { id: "f-1", originalName: "合同.pdf", mimeType: "application/pdf", sizeBytes: 5 },
      stream: Readable.from([Buffer.from("%PDF-")]),
      accessMode: "download"
    });
    const controller = new FileController({ openPrivateFileDownload } as never);
    const res = Object.assign(new EventEmitter(), { set: jest.fn(), status: jest.fn() });

    await controller.download(
      "f-1",
      "user-1",
      "2099-01-01T00:00:00.000Z",
      "reason",
      "download",
      "tok",
      res,
      undefined,
      "redirect",
      { headers: { authorization: "Bearer jwt-token" } }
    );

    expect(openPrivateFileDownload).toHaveBeenCalledWith(
      "f-1",
      expect.anything(),
      expect.objectContaining({ allowPresignedRedirect: false })
    );
  });

  it("does not leak temp files when upload aborts during spill mkdir, preserves chunks during drain, and checks exact temp file size", async () => {
    const uploadDir = join(tmpdir(), "jiangkong-multipart-uploads");
    const beforeFiles = new Set(await readdir(uploadDir).catch(() => []));
    const engine = createHybridDiskStorage(16);

    // 1. Abort immediately while startSpillToDisk is awaiting mkdir()
    const abortStream = new PassThrough();
    const abortPromise = new Promise<unknown>((resolve) => {
      engine._handleFile({} as never, { stream: abortStream }, (err) => resolve(err));
    });
    abortStream.write(Buffer.alloc(32, 0x61));
    abortStream.emit("aborted");
    const abortErr = await abortPromise;
    expect(abortErr).toBeInstanceOf(Error);
    // Give any async spill microtask time to settle
    await new Promise((r) => setTimeout(r, 40));
    const afterAbortFiles = (await readdir(uploadDir).catch(() => [])).filter((f) => !beforeFiles.has(f));
    expect(afterAbortFiles).toEqual([]);

    // 2. Chunks arriving while spilling MUST all flush in exact order with zero dropped bytes
    const burstStream = new PassThrough();
    const burstPromise = new Promise<{ path?: string; size?: number }>((resolve, reject) => {
      engine._handleFile({} as never, { stream: burstStream }, (err, info) =>
        err ? reject(err) : resolve(info ?? {})
      );
    });
    const part1 = Buffer.alloc(64 * 1024, 0x41);
    const part2 = Buffer.alloc(64 * 1024, 0x42);
    const part3 = Buffer.alloc(64 * 1024, 0x43);
    burstStream.write(part1);
    burstStream.write(part2);
    burstStream.end(part3);
    const burstInfo = await burstPromise;
    expect(burstInfo.path).toBeTruthy();
    expect(burstInfo.size).toBe(part1.length + part2.length + part3.length);
    const diskBytes = await readFile(burstInfo.path!);
    expect(diskBytes).toEqual(Buffer.concat([part1, part2, part3]));

    // 3. uploadPrivateFileFromTempFile rejects mismatched sizeBytes and cleans up temp file
    const storage = new PrivateFileStorage();
    const service = new FileService(
      { $transaction: jest.fn() } as unknown as PrismaService,
      { record: jest.fn() } as unknown as AuditService,
      storage
    );
    await expect(
      service.uploadPrivateFileFromTempFile({
        originalName: "截断文件.pdf",
        mimeType: "application/pdf",
        sizeBytes: diskBytes.length + 100,
        uploadedByUserId: "user-1",
        tempFilePath: burstInfo.path!
      })
    ).rejects.toThrow("上传文件不完整");
    await expect(access(burstInfo.path!)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("destroys opened read stream if download audit write fails", async () => {
    const storage = new PrivateFileStorage();
    const fileRecord = {
      id: "file-audit-fail",
      bucket: "local-private",
      objectKey: "uploads/test.pdf",
      originalName: "合同.pdf",
      mimeType: "application/pdf",
      sizeBytes: 5,
      uploadedByUserId: "actor-1",
      storageStatus: "active",
      contentSha256: createHash("sha256").update("%PDF-").digest("hex")
    };
    const tx = {
      fileObject: { findUnique: jest.fn().mockResolvedValue(fileRecord) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractArchiveEvidenceFile: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)),
      ...tx
    };
    const audit = { record: jest.fn().mockRejectedValue(new Error("audit_db_down")) };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage
    );
    const leakedStream = new PassThrough();
    jest.spyOn(service as unknown as {
      verifyDownloadToken: () => boolean;
    }, "verifyDownloadToken").mockReturnValue(true);
    jest.spyOn(service as unknown as {
      assertCanDownloadFileObject: () => Promise<undefined>;
    }, "assertCanDownloadFileObject").mockResolvedValue(undefined);
    jest.spyOn(service as unknown as {
      openVerifiedFileReadStream: () => Promise<Readable>;
    }, "openVerifiedFileReadStream").mockResolvedValue(leakedStream);

    await expect(
      service.openPrivateFileDownload("file-audit-fail", {
        actorUserId: "actor-1",
        expiresAt: "2099-01-01T00:00:00.000Z",
        jti: "jti-audit-fail",
        token: "valid-token",
        downloadReason: "核对"
      })
    ).rejects.toThrow("audit_db_down");
    expect(leakedStream.destroyed).toBe(true);
  });

  it("does not consume jti or record download audit when storage read fails on openPrivateFileDownload", async () => {
    const storage = new PrivateFileStorage();
    const fileRecord = {
      id: "file-missing-storage",
      bucket: "local-private",
      objectKey: "uploads/missing.pdf",
      originalName: "缺失文件.pdf",
      mimeType: "application/pdf",
      sizeBytes: 5,
      uploadedByUserId: "actor-1",
      storageStatus: "active",
      contentSha256: createHash("sha256").update("%PDF-").digest("hex")
    };
    const tx = {
      fileObject: { findUnique: jest.fn().mockResolvedValue(fileRecord) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractArchiveEvidenceFile: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)),
      ...tx
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage
    );
    jest.spyOn(service as unknown as { verifyDownloadToken: () => boolean }, "verifyDownloadToken").mockReturnValue(true);
    jest.spyOn(service as unknown as { assertCanDownloadFileObject: () => Promise<undefined> }, "assertCanDownloadFileObject").mockResolvedValue(undefined);
    const openSpy = jest.spyOn(service as unknown as { openVerifiedFileReadStream: () => Promise<Readable> }, "openVerifiedFileReadStream")
      .mockRejectedValueOnce(new Error("资料文件暂时无法读取，请稍后重试或联系管理员核对私有存储"))
      .mockResolvedValueOnce(Readable.from([Buffer.from("%PDF-")]));

    const ticketInput = {
      actorUserId: "actor-1",
      expiresAt: "2099-01-01T00:00:00.000Z",
      jti: "jti-survives-storage-error",
      token: "valid-token",
      downloadReason: "核对"
    };

    await expect(service.openPrivateFileDownload("file-missing-storage", ticketInput))
      .rejects.toThrow("资料文件暂时无法读取");
    expect(audit.record).not.toHaveBeenCalled();

    // Retry with the exact same jti succeeds once storage is readable again.
    const retry = await service.openPrivateFileDownload("file-missing-storage", ticketInput);
    expect(retry.mode).toBe("stream");
    expect(openSpy).toHaveBeenCalledTimes(2);
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "file.download" }));

    // Subsequent replay with the same jti is now rejected.
    await expect(service.openPrivateFileDownload("file-missing-storage", ticketInput))
      .rejects.toThrow("下载链接已使用或已失效");
  });

  it("defers file.package.download audit until all entries succeed and aborts without fake audit when storage is missing", async () => {
    const storage = new PrivateFileStorage();
    const payload = Buffer.from("%PDF-1.4\npackage-ok");
    const okFile = {
      id: "pkg-ok",
      bucket: "local-private",
      objectKey: "uploads/pkg-ok.pdf",
      originalName: "正常文件.pdf",
      mimeType: "application/pdf",
      sizeBytes: payload.length,
      uploadedByUserId: "actor-1",
      storageStatus: "active",
      contentSha256: createHash("sha256").update(payload).digest("hex")
    };
    const missingFile = {
      ...okFile,
      id: "pkg-missing",
      objectKey: "uploads/pkg-missing.pdf",
      originalName: "缺失文件.pdf"
    };
    const tx = {
      fileObject: { findMany: jest.fn().mockResolvedValue([okFile, missingFile]) },
      contractArchiveEvidenceFile: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage
    );
    jest.spyOn(service as unknown as { assertCanDownloadFileObject: () => Promise<undefined> }, "assertCanDownloadFileObject").mockResolvedValue(undefined);
    jest.spyOn(storage, "assertReadable").mockImplementation(async (objectKey: string) => {
      if (objectKey === missingFile.objectKey) {
        throw new Error("本地文件读取失败");
      }
    });

    await expect(service.createDownloadPackageStream(["pkg-ok", "pkg-missing"], "actor-1"))
      .rejects.toThrow("本地文件读取失败");
    expect(audit.record).not.toHaveBeenCalled();

    // Now test happy path: audit runs only after ZIP stream finalizes.
    tx.fileObject.findMany.mockResolvedValue([okFile]);
    jest.spyOn(storage, "assertReadable").mockResolvedValue(undefined);
    jest.spyOn(service as unknown as { openVerifiedFileReadStream: () => Promise<Readable> }, "openVerifiedFileReadStream")
      .mockResolvedValue(Readable.from([payload]));
    const result = await service.createDownloadPackageStream(["pkg-ok"], "actor-1");
    expect(audit.record).not.toHaveBeenCalled();
    const zipBuffer = await collectReadableToBuffer(result.stream);
    expect(zipBuffer.subarray(0, 2).toString()).toBe("PK");
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "file.package.download",
      businessType: "file_package"
    }));
  });

  it("signs Content-MD5 and x-cos-server-side-encryption AES256 on streaming COS PUT uploads (#673)", async () => {
    process.env.FILE_STORAGE_DRIVER = "cos";
    process.env.COS_BUCKET = "jiangkong-private-1250000000";
    process.env.COS_REGION = "ap-chengdu";
    process.env.COS_SECRET_ID = "AKIDTEST123456";
    process.env.COS_SECRET_KEY = "SECRETKEYTEST123456";

    const payload = Buffer.from("streaming-cos-sse-payload-".repeat(128), "utf8");
    const tempUpload = join(tempRoot, "streaming-cos.tmp");
    await writeFile(tempUpload, payload);

    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      body: { cancel: jest.fn().mockResolvedValue(undefined) }
    } as unknown as Response);

    const storage = new PrivateFileStorage();
    await storage.writeFromFile("uploads/2026/streamed.pdf", tempUpload, payload.length);

    const putHeaders = (fetchMock.mock.calls[0]?.[1] as { headers?: Record<string, string> })?.headers;
    expect(putHeaders?.["Content-Length"]).toBe(String(payload.length));
    expect(putHeaders?.["Content-MD5"]).toBe(createHash("md5").update(payload).digest("base64"));
    expect(putHeaders?.["x-cos-server-side-encryption"]).toBe("AES256");
    expect(putHeaders?.Authorization).toContain(
      "q-header-list=content-md5;host;x-cos-server-side-encryption&"
    );

    process.env.COS_SERVER_SIDE_ENCRYPTION = "none";
    await storage.writeFromFile("uploads/2026/streamed-no-sse.pdf", tempUpload, payload.length);
    const optOutHeaders = (fetchMock.mock.calls[1]?.[1] as { headers?: Record<string, string> })?.headers;
    expect(optOutHeaders?.["Content-MD5"]).toBe(createHash("md5").update(payload).digest("base64"));
    expect(optOutHeaders?.["x-cos-server-side-encryption"]).toBeUndefined();
    expect(optOutHeaders?.Authorization).toContain("q-header-list=content-md5;host&");
  });

  it("forwards jti and delivery to FileService and rejects unsigned delivery=redirect smuggling", async () => {
    process.env.FILE_STORAGE_DRIVER = "cos";
    process.env.COS_BUCKET = "jiangkong-private-1250000000";
    process.env.COS_REGION = "ap-chengdu";
    process.env.COS_SECRET_ID = "dummy-id";
    process.env.COS_SECRET_KEY = "dummy-key";

    const storage = new PrivateFileStorage();
    const payload = Buffer.from("%PDF-1.4\nstream-check");
    const fileRecord = {
      id: "file-redirect-check",
      bucket: "jiangkong-private-1250000000",
      objectKey: "uploads/file-redirect-check.pdf",
      originalName: "合同.pdf",
      mimeType: "application/pdf",
      sizeBytes: payload.length,
      uploadedByUserId: "actor-1",
      storageStatus: "active",
      contentSha256: createHash("sha256").update(payload).digest("hex")
    };
    const tx = {
      fileObject: { findUnique: jest.fn().mockResolvedValue(fileRecord) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, mustChangePassword: false }) },
      contractArchiveEvidenceFile: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new FileService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      storage
    );
    jest.spyOn(service as unknown as {
      assertCanDownloadFileObject: (...args: unknown[]) => Promise<undefined>;
    }, "assertCanDownloadFileObject").mockResolvedValue(undefined);

    const ticket = await service.createDownloadTicket("file-redirect-check", {
      actorUserId: "actor-1",
      downloadReason: "核对"
    });
    const url = new URL(`http://local${ticket.downloadUrl}`);
    const controller = new FileController(service);
    const res = Object.assign(new EventEmitter(), { set: jest.fn(), status: jest.fn() });

    await expect(
      controller.download(
        "file-redirect-check",
        url.searchParams.get("actorUserId") ?? "",
        url.searchParams.get("expiresAt") ?? "",
        url.searchParams.get("downloadReason") ?? "",
        "download",
        url.searchParams.get("token") ?? "",
        res,
        undefined,
        "redirect",
        { headers: {} },
        url.searchParams.get("jti") ?? ""
      )
    ).rejects.toThrow("下载链接校验失败，请重新申请下载");
    expect(res.status).not.toHaveBeenCalled();
  });
});
