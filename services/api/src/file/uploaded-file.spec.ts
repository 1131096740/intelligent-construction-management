import "reflect-metadata";
import { Body, Controller, type INestApplication, Post, UploadedFile, UseInterceptors } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_DISK_UPLOAD_THRESHOLD_BYTES,
  DEFAULT_MULTIPART_FIELD_SIZE_LIMIT_BYTES,
  DEFAULT_MULTIPART_FIELDS_LIMIT,
  type DiskOrMemoryUploadedFile,
  FileInterceptor,
  readUploadedFileBuffer,
  readUploadedFileHeader,
  uploadMultipartPrivateFile
} from "./uploaded-file";

interface CapturedUpload {
  hasBuffer: boolean;
  hasPath: boolean;
  size: number;
  headerAscii: string;
  bodyText: string;
  tempFileExistedDuringHandler: boolean;
  lastTempPath?: string;
}

@Controller("test-uploaded-file")
class TestUploadedFileController {
  lastTempPath?: string;

  @Post("default")
  @UseInterceptors(FileInterceptor("file"))
  async uploadDefault(
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined,
    @Body() body: Record<string, unknown>
  ): Promise<CapturedUpload> {
    this.lastTempPath = file?.path;
    let tempFileExistedDuringHandler = false;
    if (file?.path) {
      await access(file.path);
      tempFileExistedDuringHandler = true;
    }
    const header = file ? await readUploadedFileHeader(file, 8) : Buffer.alloc(0);
    const buf = file ? await readUploadedFileBuffer(file) : Buffer.alloc(0);
    return {
      hasBuffer: Boolean(file?.buffer),
      hasPath: Boolean(file?.path),
      size: buf.length,
      headerAscii: header.toString("ascii"),
      bodyText: typeof body?.note === "string" ? body.note : "",
      tempFileExistedDuringHandler,
      lastTempPath: file?.path
    };
  }

  @Post("custom-override")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fields: 2,
        fieldSize: 64,
        parts: 3,
        fileSize: Infinity
      }
    })
  )
  uploadCustomOverride(@UploadedFile() file: DiskOrMemoryUploadedFile | undefined) {
    return { ok: true, size: file?.size ?? 0 };
  }

  @Post("unbounded-override")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fields: Infinity,
        fieldSize: Infinity,
        parts: Infinity,
        files: Infinity
      }
    })
  )
  uploadUnboundedOverride(@UploadedFile() file: DiskOrMemoryUploadedFile | undefined) {
    return { ok: true, size: file?.size ?? 0 };
  }
}

describe("uploaded-file FileInterceptor & multipart helpers", () => {
  let app: INestApplication;
  let controller: TestUploadedFileController;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [TestUploadedFileController]
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    controller = moduleRef.get(TestUploadedFileController);
    await app.listen(0, "127.0.0.1");
  });

  afterAll(async () => {
    await app?.close();
  });

  it("rejects excessive text field count, oversized field value, unexpected file field, and extra files with Chinese 400 (never 500)", async () => {
    const baseUrl = await app.getUrl();

    // 1. Exceed default fields limit (32)
    const manyFieldsForm = new FormData();
    for (let i = 0; i <= DEFAULT_MULTIPART_FIELDS_LIMIT; i += 1) {
      manyFieldsForm.append(`f${i}`, "v");
    }
    const manyFieldsRes = await fetch(`${baseUrl}/test-uploaded-file/default`, {
      method: "POST",
      body: manyFieldsForm
    });
    expect(manyFieldsRes.status).toBe(400);
    await expect(manyFieldsRes.json()).resolves.toMatchObject({
      message: "上传表单字段数量超过系统限制，请精简后重试"
    });

    // 2. Exceed default fieldSize limit (256 KiB)
    const bigFieldForm = new FormData();
    bigFieldForm.append("note", "a".repeat(DEFAULT_MULTIPART_FIELD_SIZE_LIMIT_BYTES + 1));
    const bigFieldRes = await fetch(`${baseUrl}/test-uploaded-file/default`, {
      method: "POST",
      body: bigFieldForm
    });
    expect(bigFieldRes.status).toBe(400);
    await expect(bigFieldRes.json()).resolves.toMatchObject({
      message: "上传表单文本字段内容超过系统限制，请缩减后重试"
    });

    // 3. Unexpected file field name (previously fell through @nestjs/platform-express as raw 500)
    const wrongFieldForm = new FormData();
    wrongFieldForm.append("wrongFile", new Blob([Buffer.from("%PDF-1.4")], { type: "application/pdf" }), "a.pdf");
    const wrongFieldRes = await fetch(`${baseUrl}/test-uploaded-file/default`, {
      method: "POST",
      body: wrongFieldForm
    });
    expect(wrongFieldRes.status).toBe(400);
    await expect(wrongFieldRes.json()).resolves.toMatchObject({
      message: "上传文件字段名称不正确，请检查后重试"
    });

    // 4. Multiple files when files=1
    const multiFileForm = new FormData();
    multiFileForm.append("file", new Blob([Buffer.from("a")]), "a.pdf");
    multiFileForm.append("file", new Blob([Buffer.from("b")]), "b.pdf");
    const multiFileRes = await fetch(`${baseUrl}/test-uploaded-file/default`, {
      method: "POST",
      body: multiFileForm
    });
    expect(multiFileRes.status).toBe(400);
    await expect(multiFileRes.json()).resolves.toMatchObject({
      message: "每次仅支持上传一个文件，请重新选择后重试"
    });
  });

  it("allows tighter route overrides and caps Infinity limits to hard maximums", async () => {
    const baseUrl = await app.getUrl();

    // Custom override: fieldSize=64 -> 65 bytes rejected
    const form = new FormData();
    form.append("note", "x".repeat(65));
    const res = await fetch(`${baseUrl}/test-uploaded-file/custom-override`, {
      method: "POST",
      body: form
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      message: "上传表单文本字段内容超过系统限制，请缩减后重试"
    });

    // Custom override: parts=3 (1 file + 2 fields OK, 1 file + 3 fields -> LIMIT_PART_COUNT or LIMIT_FIELD_COUNT)
    const customFieldsForm = new FormData();
    customFieldsForm.append("a", "1");
    customFieldsForm.append("b", "2");
    customFieldsForm.append("c", "3");
    const customFieldsRes = await fetch(`${baseUrl}/test-uploaded-file/custom-override`, {
      method: "POST",
      body: customFieldsForm
    });
    expect(customFieldsRes.status).toBe(400);

    // Unbounded override: Infinity falls back to finite defaults, NOT infinite
    const unboundedForm = new FormData();
    unboundedForm.append("note", "x".repeat(DEFAULT_MULTIPART_FIELD_SIZE_LIMIT_BYTES + 1));
    const unboundedRes = await fetch(`${baseUrl}/test-uploaded-file/unbounded-override`, {
      method: "POST",
      body: unboundedForm
    });
    expect(unboundedRes.status).toBe(400);
    await expect(unboundedRes.json()).resolves.toMatchObject({
      message: "上传表单文本字段内容超过系统限制，请缩减后重试"
    });
  });

  it("enables 5 MiB hybrid disk spill by default and cleans up temp files after response", async () => {
    const baseUrl = await app.getUrl();

    // <= 5 MiB stays in memory
    const smallBytes = Buffer.from("%PDF-1.7-small-payload");
    const smallForm = new FormData();
    smallForm.append("file", new Blob([smallBytes], { type: "application/pdf" }), "small.pdf");
    smallForm.append("note", "hello");
    const smallRes = await fetch(`${baseUrl}/test-uploaded-file/default`, {
      method: "POST",
      body: smallForm
    });
    expect(smallRes.status).toBe(201);
    await expect(smallRes.json()).resolves.toMatchObject({
      hasBuffer: true,
      hasPath: false,
      size: smallBytes.length,
      headerAscii: "%PDF-1.7",
      bodyText: "hello"
    });

    // > 5 MiB spills to private temp file on disk and is cleaned up automatically
    const bigBytes = Buffer.alloc(DEFAULT_DISK_UPLOAD_THRESHOLD_BYTES + 128, 0x41);
    Buffer.from("%PDF-1.7").copy(bigBytes, 0);
    const bigForm = new FormData();
    bigForm.append("file", new Blob([bigBytes], { type: "application/pdf" }), "large.pdf");
    const bigRes = await fetch(`${baseUrl}/test-uploaded-file/default`, {
      method: "POST",
      body: bigForm
    });
    expect(bigRes.status).toBe(201);
    const bigJson = (await bigRes.json()) as CapturedUpload;
    expect(bigJson).toMatchObject({
      hasBuffer: false,
      hasPath: true,
      size: bigBytes.length,
      headerAscii: "%PDF-1.7",
      tempFileExistedDuringHandler: true
    });
    expect(controller.lastTempPath).toBeTruthy();
    // Wait a tick for finalize cleanup promise
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(access(controller.lastTempPath!)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("routes uploadMultipartPrivateFile to uploadPrivateFileFromTempFile when file.path is set and uploadPrivateFile otherwise", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "uploaded-file-spec-"));
    const tempPath = join(tempDir, "sample.pdf");
    try {
      await writeFile(tempPath, Buffer.from("%PDF-1.7-temp-content"));
      const files = {
        uploadPrivateFile: jest.fn().mockResolvedValue({ id: "mem-1" }),
        uploadPrivateFileFromTempFile: jest.fn().mockResolvedValue({ id: "disk-1" })
      };

      await expect(
        uploadMultipartPrivateFile(
          files,
          {
            originalname: "合同.pdf",
            mimetype: "application/pdf",
            size: 21,
            path: tempPath
          },
          { uploadedByUserId: "user-1", idempotencyKey: "key-1" }
        )
      ).resolves.toEqual({ id: "disk-1" });
      expect(files.uploadPrivateFileFromTempFile).toHaveBeenCalledWith({
        originalName: "合同.pdf",
        mimeType: "application/pdf",
        sizeBytes: 21,
        uploadedByUserId: "user-1",
        idempotencyKey: "key-1",
        tempFilePath: tempPath
      });
      expect(files.uploadPrivateFile).not.toHaveBeenCalled();

      const memBuf = Buffer.from("%PDF-1.7-mem");
      await expect(
        uploadMultipartPrivateFile(
          files,
          {
            originalname: "附件.pdf",
            mimetype: "application/pdf",
            size: memBuf.length,
            buffer: memBuf
          },
          { uploadedByUserId: "user-2" }
        )
      ).resolves.toEqual({ id: "mem-1" });
      expect(files.uploadPrivateFile).toHaveBeenCalledWith({
        originalName: "附件.pdf",
        mimeType: "application/pdf",
        sizeBytes: memBuf.length,
        uploadedByUserId: "user-2",
        buffer: memBuf
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
