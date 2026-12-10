import { describe, expect, it } from "vitest";
import {
  PDF_AUTO_EXPAND_MAX_PAGES,
  classifyInlineFileKind,
  createBoundedConcurrencyQueue,
  fileFormatBadge,
  formatInlineFileSize,
  resolveInlinePdfDisplayMode
} from "./inline-file-gallery";

describe("inline-file-gallery helpers", () => {
  it("classifies image, pdf, docx_with_pdf, and other formats accurately", () => {
    expect(classifyInlineFileKind({ fileName: "发票.jpg", mimeType: "image/jpeg" })).toBe("image");
    expect(classifyInlineFileKind({ fileName: "回单.png" })).toBe("image");
    expect(classifyInlineFileKind({ fileName: "合同.pdf", mimeType: "application/pdf" })).toBe("pdf");
    expect(
      classifyInlineFileKind({
        fileName: "施工合同.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        convertedPdfFileId: "pdf-converted-1"
      })
    ).toBe("docx_with_pdf");
    expect(
      classifyInlineFileKind({
        fileName: "未转码.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      })
    ).toBe("other");
    expect(classifyInlineFileKind({ fileName: "清单.xlsx" })).toBe("other");
    expect(classifyInlineFileKind({ fileName: "归档.zip" })).toBe("other");
    expect(classifyInlineFileKind({ fileName: "恶意.svg", mimeType: "image/svg+xml" })).toBe("other");
  });

  it("auto-expands 1-3 page PDFs and uses scrollable reader for 4+ pages until expanded", () => {
    expect(PDF_AUTO_EXPAND_MAX_PAGES).toBe(3);
    expect(resolveInlinePdfDisplayMode(1, false)).toBe("inline-all");
    expect(resolveInlinePdfDisplayMode(3, false)).toBe("inline-all");
    expect(resolveInlinePdfDisplayMode(4, false)).toBe("scrollable-reader");
    expect(resolveInlinePdfDisplayMode(12, false)).toBe("scrollable-reader");
    expect(resolveInlinePdfDisplayMode(12, true)).toBe("inline-all");
  });

  it("formats badges and sizes cleanly", () => {
    expect(fileFormatBadge("清单.xlsx")).toMatchObject({ label: "XLSX", theme: "success" });
    expect(fileFormatBadge("合同.docx")).toMatchObject({ label: "DOCX", theme: "primary" });
    expect(fileFormatBadge("归档.zip")).toMatchObject({ label: "ZIP", theme: "warning" });
    expect(fileFormatBadge("图纸.dwg")).toMatchObject({ label: "CAD", theme: "default" });
    expect(formatInlineFileSize(2048)).toBe("2.0 KB");
    expect(formatInlineFileSize(undefined)).toBe("");
  });

  it("bounds concurrent inline fetches strictly to maxConcurrent", async () => {
    const queue = createBoundedConcurrencyQueue(3);
    let running = 0;
    let peak = 0;

    const tasks = Array.from({ length: 10 }, (_, idx) =>
      queue.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 10));
        running -= 1;
        return idx;
      })
    );

    const results = await Promise.all(tasks);
    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(peak).toBeLessThanOrEqual(3);
    expect(queue.activeCount).toBe(0);
    expect(queue.pendingCount).toBe(0);
  });

  it("evicts queued tasks immediately when AbortSignal aborts without consuming a slot", async () => {
    const queue = createBoundedConcurrencyQueue(1);
    let releaseFirst!: () => void;
    const first = queue.run(
      () => new Promise<string>((resolve) => {
        releaseFirst = () => resolve("first");
      })
    );

    const controller = new AbortController();
    let abortedTaskRan = false;
    const aborted = queue.run(async () => {
      abortedTaskRan = true;
      return "should-not-run";
    }, controller.signal);

    expect(queue.pendingCount).toBe(1);
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    expect(queue.pendingCount).toBe(0);

    releaseFirst();
    await expect(first).resolves.toBe("first");
    expect(abortedTaskRan).toBe(false);
    expect(queue.activeCount).toBe(0);
  });
});
