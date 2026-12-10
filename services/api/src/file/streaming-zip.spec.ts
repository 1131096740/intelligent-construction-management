import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import PizZip from "pizzip";
import {
  collectReadableToBuffer,
  shouldStoreWithoutCompression,
  StreamingZipWriter
} from "./streaming-zip";

describe("StreamingZipWriter", () => {
  it("classifies already-compressed formats as STORE (method 0)", () => {
    for (const name of ["合同.pdf", "照片.jpg", "扫描.JPEG", "印章.png", "图.webp", "正文.docx", "清单.xlsx", "归档.zip"]) {
      expect(shouldStoreWithoutCompression(name)).toBe(true);
    }
    for (const name of ["档案清单.json", "说明.txt", "导出.csv"]) {
      expect(shouldStoreWithoutCompression(name)).toBe(false);
    }
  });

  it("streams STORE and DEFLATE entries readable by PizZip with UTF-8 Chinese paths", async () => {
    const writer = new StreamingZipWriter();
    const pdfPayload = Buffer.from("%PDF-1.7\n合同正文二进制内容-测试\n", "utf8");
    const jsonPayload = Buffer.from(JSON.stringify({ project: "锦江项目", count: 2 }).repeat(20), "utf8");
    const pdfSha = createHash("sha256").update(pdfPayload).digest("hex");

    const collectPromise = collectReadableToBuffer(writer.output);

    await writer.addDirectory("01-合同正文");
    const streamRes = await writer.addStreamEntry(
      "01-合同正文/施工合同.pdf",
      Readable.from([pdfPayload.subarray(0, 10), pdfPayload.subarray(10)]),
      {
        compress: true, // .pdf must force STORE regardless
        expectedSizeBytes: pdfPayload.length,
        expectedSha256: pdfSha
      }
    );
    const jsonRes = await writer.addBufferEntry("档案清单.json", jsonPayload, { compress: true });
    await writer.finalize();

    expect(streamRes.method).toBe(0); // STORE
    expect(streamRes.bytesWritten).toBe(pdfPayload.length);
    expect(streamRes.compressedBytes).toBe(pdfPayload.length);
    expect(jsonRes.method).toBe(8); // DEFLATE
    expect(jsonRes.compressedBytes).toBeLessThan(jsonPayload.length);

    const zipBytes = await collectPromise;
    expect(zipBytes.subarray(0, 2).toString()).toBe("PK");

    const parsed = new PizZip(zipBytes);
    expect(parsed.file("01-合同正文/施工合同.pdf")?.asNodeBuffer()).toEqual(pdfPayload);
    expect(parsed.file("档案清单.json")?.asNodeBuffer()).toEqual(jsonPayload);
  });

  it("aborts immediately when streamed file SHA-256 does not match", async () => {
    const writer = new StreamingZipWriter();
    const readPromise = collectReadableToBuffer(writer.output).catch((err: unknown) => err);

    await expect(
      writer.addStreamEntry("合同.pdf", Readable.from([Buffer.from("tampered-bytes")]), {
        expectedSizeBytes: 14,
        expectedSha256: "0".repeat(64)
      })
    ).rejects.toThrow("资料文件完整性校验失败");

    writer.abort(new Error("integrity-failed"));
    await expect(readPromise).resolves.toBeInstanceOf(Error);
  });

  it("streams 200 files (~20 MiB total) without accumulating whole archive in memory", async () => {
    const writer = new StreamingZipWriter({ highWaterMark: 32 * 1024 });
    const chunkPayload = Buffer.alloc(100 * 1024, 0x41); // 100 KiB per file x 200 = ~20 MiB
    let totalConsumedBytes = 0;

    const consumerDone = new Promise<void>((resolve, reject) => {
      writer.output.on("data", (chunk: Buffer) => {
        totalConsumedBytes += chunk.length;
      });
      writer.output.on("end", resolve);
      writer.output.on("error", reject);
    });

    const heapBefore = process.memoryUsage().heapUsed;
    let peakHeapDelta = 0;

    for (let i = 0; i < 200; i += 1) {
      await writer.addStreamEntry(
        `batch/file-${i}.pdf`,
        Readable.from([chunkPayload.subarray(0, 50 * 1024), chunkPayload.subarray(50 * 1024)]),
        { expectedSizeBytes: chunkPayload.length }
      );
      const delta = process.memoryUsage().heapUsed - heapBefore;
      if (delta > peakHeapDelta) peakHeapDelta = delta;
    }
    await writer.finalize();
    await consumerDone;

    expect(totalConsumedBytes).toBeGreaterThan(200 * chunkPayload.length);
    expect(peakHeapDelta).toBeLessThan(20 * 1024 * 1024);
  });

  it("stops writing and cleans up source stream on client abort", async () => {
    const writer = new StreamingZipWriter();
    const controller = new AbortController();
    let destroyed = false;

    const slowSource = new Readable({
      read() {
        this.push(Buffer.alloc(16 * 1024, 0x55));
      },
      destroy(err, cb) {
        destroyed = true;
        cb(err);
      }
    });

    writer.output.resume();
    controller.abort();

    await expect(
      writer.addStreamEntry("large.pdf", slowSource, { signal: controller.signal })
    ).rejects.toThrow("ZIP 打包下载已中止");
    expect(destroyed || slowSource.destroyed).toBe(true);
  });

  it("destroys source and deflater cleanly without unhandledRejection when DEFLATE stream aborts mid-transfer", async () => {
    const writer = new StreamingZipWriter();
    const controller = new AbortController();
    let chunksPushed = 0;
    const deflateSource = new Readable({
      read() {
        chunksPushed += 1;
        if (chunksPushed > 20) {
          this.push(null);
          return;
        }
        this.push(Buffer.from("可压缩文本内容".repeat(400), "utf8"));
      }
    });

    // Abort right after the first compressed chunk leaves the output stream
    let consumed = 0;
    writer.output.on("data", () => {
      consumed += 1;
      if (consumed === 2) {
        controller.abort();
      }
    });

    await expect(
      writer.addStreamEntry("notes.txt", deflateSource, {
        compress: true,
        signal: controller.signal
      })
    ).rejects.toThrow();
    expect(deflateSource.destroyed).toBe(true);
  });
});
