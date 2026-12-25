import { describe, expect, it, vi } from "vitest";
import {
  buildPdfDocumentInit,
  classifyPdfPreviewError,
  isRenderingCancelledError,
  logPdfPreviewError,
  sanitizePdfErrorMessage
} from "./pdf-preview-helpers";

describe("pdf-preview-helpers", () => {
  it("builds same-origin offline document init options for url string, url object, and Uint8Array data (preferring data)", () => {
    expect(buildPdfDocumentInit("blob:demo")).toEqual({
      url: "blob:demo",
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdfjs/standard_fonts/"
    });

    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const fromData = buildPdfDocumentInit({ data: bytes, url: "blob:ignored" });
    expect(fromData).toEqual({
      data: bytes,
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdfjs/standard_fonts/"
    });
    expect("url" in fromData).toBe(false);

    expect(buildPdfDocumentInit({ data: null, url: "blob:fallback" })).toEqual({
      url: "blob:fallback",
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdfjs/standard_fonts/"
    });

    expect(() => buildPdfDocumentInit({ data: null, url: "   " })).toThrow("Missing PDF document source");
  });

  it("classifies invalid/placeholder PDF exceptions clearly with PDF_INVALID", () => {
    for (const [name, message] of [
      ["InvalidPDFException", "Invalid PDF structure."],
      ["MissingPDFException", "Missing PDF"],
      ["FormatError", "bad XRef entry"],
      ["Error", "Invalid PDF structure."]
    ] as const) {
      const err = new Error(message);
      err.name = name;
      const result = classifyPdfPreviewError(err, "样本.pdf", "load");
      expect(result.kind).toBe("invalid");
      expect(result.code).toBe("PDF_INVALID");
      expect(result.allowDownloadHint).toBe(false);
      expect(result.message).toContain("文件格式异常或已损坏");
      expect(result.message).not.toContain("历史占位存根");
      expect(result.message).not.toContain("诊断码");
    }
  });

  it("classifies encrypted PDF exceptions clearly with PDF_PASSWORD", () => {
    const err = new Error("No password given");
    err.name = "PasswordException";
    const result = classifyPdfPreviewError(err, "保密合同.pdf", "load");
    expect(result.kind).toBe("password");
    expect(result.code).toBe("PDF_PASSWORD");
    expect(result.allowDownloadHint).toBe(true);
    expect(result.message).toContain("已加密");
    expect(result.message).not.toContain("诊断码");
  });

  it("classifies worker init, network/interceptor stream, browser compat, render, and generic load errors with structured codes and plain Chinese messages", () => {
    const workerErr = new Error('Setting up fake worker failed: "Failed to fetch dynamically imported module"');
    const workerRes = classifyPdfPreviewError(workerErr, "合同.pdf", "load");
    expect(workerRes.kind).toBe("load");
    expect(workerRes.code).toBe("PDF_WORKER_INIT");
    expect(workerRes.message).toContain("在线预览加载失败，请刷新页面或重试");
    expect(workerRes.message).not.toContain("预览引擎初始化异常");
    expect(workerRes.message).not.toContain("诊断码");

    const responseErr = Object.assign(new Error("Unexpected server response (0) while retrieving PDF"), {
      name: "UnexpectedResponseException",
      status: 0
    });
    const responseRes = classifyPdfPreviewError(responseErr, "合同.pdf", "load");
    expect(responseRes.kind).toBe("load");
    expect(responseRes.code).toBe("PDF_NETWORK_STREAM");
    expect(responseRes.message).toContain("网络波动或下载受阻");
    expect(responseRes.message).not.toContain("诊断码");

    const rawResponseErr = Object.assign(new Error("ResponseException"), {
      name: "ResponseException",
      status: 0
    });
    expect(classifyPdfPreviewError(rawResponseErr, "合同.pdf", "load").code).toBe("PDF_NETWORK_STREAM");

    const fetchErr = new TypeError("Failed to fetch");
    expect(classifyPdfPreviewError(fetchErr, "合同.pdf", "load").code).toBe("PDF_NETWORK_STREAM");

    const compatErr = new TypeError("map.getOrInsertComputed is not a function");
    const compatRes = classifyPdfPreviewError(compatErr, "合同.pdf", "load");
    expect(compatRes.kind).toBe("load");
    expect(compatRes.code).toBe("PDF_COMPAT");
    expect(compatRes.message).toContain("请更新浏览器或重试");
    expect(compatRes.message).not.toContain("浏览器内核兼容性受限");
    expect(compatRes.message).not.toContain("诊断码");

    const renderRes = classifyPdfPreviewError(new Error("canvas crash"), "合同.pdf", "render");
    expect(renderRes.kind).toBe("render");
    expect(renderRes.code).toBe("PDF_RENDER");
    expect(renderRes.message).toContain("渲染失败");
    expect(renderRes.message).not.toContain("诊断码");

    const pageRes = classifyPdfPreviewError(new Error("canvas crash"), "合同.pdf", "page");
    expect(pageRes.kind).toBe("render");
    expect(pageRes.code).toBe("PDF_RENDER");
    expect(pageRes.message).toContain("本页渲染失败");
    expect(pageRes.message).not.toContain("诊断码");

    const genericLoadRes = classifyPdfPreviewError(new Error("unexpected internal state"), "合同.pdf", "load");
    expect(genericLoadRes.kind).toBe("load");
    expect(genericLoadRes.code).toBe("PDF_LOAD");
    expect(genericLoadRes.message).toContain("加载失败，请重试");
    expect(genericLoadRes.message).not.toContain("诊断码");
  });

  it("redacts sensitive URL query parameters and tokens in error logs", () => {
    const raw =
      "Failed while loading https://cdn.example.com/private/doc.pdf?ticket=sec-123&token=abc-999 and /api/files/1?X-Amz-Signature=deadbeef";
    const sanitized = sanitizePdfErrorMessage(raw);
    expect(sanitized).not.toContain("sec-123");
    expect(sanitized).not.toContain("abc-999");
    expect(sanitized).not.toContain("deadbeef");
    expect(sanitized).toContain("https://cdn.example.com/private/doc.pdf?<redacted>");
    expect(sanitized).toContain("/api/files/1?<redacted>");

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const cause = new Error("Load failed for https://cos.example.com/a.pdf?ticket=topsecret");
    const classified = classifyPdfPreviewError(cause, "机密.pdf", "load");
    logPdfPreviewError("load", classified, cause);
    expect(errSpy).toHaveBeenCalledWith("[pdf-preview]", {
      stage: "load",
      code: "PDF_NETWORK_STREAM",
      errorName: "Error",
      errorMessage: "Load failed for https://cos.example.com/a.pdf?<redacted>"
    });
    errSpy.mockRestore();
  });

  it("detects rendering cancellation errors by name or message", () => {
    const byName = new Error("cancelled");
    byName.name = "RenderingCancelledException";
    expect(isRenderingCancelledError(byName)).toBe(true);
    expect(isRenderingCancelledError(new Error("RenderingCancelledException"))).toBe(true);
    expect(isRenderingCancelledError(new Error("canvas crash"))).toBe(false);
  });
});
