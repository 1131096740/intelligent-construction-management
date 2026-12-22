import { describe, expect, it } from "vitest";
import {
  buildPdfDocumentInit,
  classifyPdfPreviewError,
  isRenderingCancelledError
} from "./pdf-preview-helpers";

describe("pdf-preview-helpers", () => {
  it("builds same-origin offline document init options with trailing slashes", () => {
    expect(buildPdfDocumentInit("blob:demo")).toEqual({
      url: "blob:demo",
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdfjs/standard_fonts/"
    });
  });

  it("classifies invalid/placeholder PDF exceptions clearly", () => {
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
      expect(result.allowDownloadHint).toBe(false);
      expect(result.message).toContain("历史占位存根");
    }
  });

  it("classifies encrypted PDF exceptions clearly", () => {
    const err = new Error("No password given");
    err.name = "PasswordException";
    const result = classifyPdfPreviewError(err, "保密合同.pdf", "load");
    expect(result.kind).toBe("password");
    expect(result.allowDownloadHint).toBe(true);
    expect(result.message).toContain("已加密");
  });

  it("detects rendering cancellation errors by name or message", () => {
    const byName = new Error("cancelled");
    byName.name = "RenderingCancelledException";
    expect(isRenderingCancelledError(byName)).toBe(true);
    expect(isRenderingCancelledError(new Error("RenderingCancelledException"))).toBe(true);
    expect(isRenderingCancelledError(new Error("canvas crash"))).toBe(false);
  });
});
