import { describe, expect, it, vi } from "vitest";
import { isSafariOrIosWebKit, printPdfBlob } from "./pdf-print";

const SAFARI_MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const IOS_CHROME_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1";
const CHROME_MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const EDGE_WIN_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";

function createFakeDocument() {
  const createdAnchors: Array<{ href: string; download: string; clicked: boolean; removed: boolean }> = [];
  const createdIframes: Array<{
    style: Record<string, string>;
    src: string;
    onload: (() => void) | null;
    contentWindow: {
      focus: ReturnType<typeof vi.fn>;
      print: ReturnType<typeof vi.fn>;
      addEventListener: ReturnType<typeof vi.fn>;
    } | null;
    setAttribute: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
  }> = [];

  const body = {
    appendChild: vi.fn()
  };

  const documentRef = {
    body,
    createElement: vi.fn((tag: string) => {
      if (tag === "a") {
        const anchor = {
          href: "",
          download: "",
          clicked: false,
          removed: false,
          click() {
            this.clicked = true;
          },
          remove() {
            this.removed = true;
          }
        };
        createdAnchors.push(anchor);
        return anchor;
      }
      if (tag === "iframe") {
        const iframe = {
          style: {} as Record<string, string>,
          src: "",
          onload: null as (() => void) | null,
          contentWindow: {
            focus: vi.fn(),
            print: vi.fn(),
            addEventListener: vi.fn()
          },
          setAttribute: vi.fn(),
          remove: vi.fn()
        };
        createdIframes.push(iframe);
        return iframe;
      }
      throw new Error(`Unexpected tag: ${tag}`);
    })
  } as unknown as Pick<Document, "createElement" | "body">;

  return { documentRef, body, createdAnchors, createdIframes };
}

describe("pdf-print", () => {
  it("detects macOS Safari and iOS WebKit browsers accurately without false positives on Chrome/Edge", () => {
    expect(isSafariOrIosWebKit(SAFARI_MAC_UA)).toBe(true);
    expect(isSafariOrIosWebKit(IOS_CHROME_UA)).toBe(true);
    expect(isSafariOrIosWebKit(CHROME_MAC_UA)).toBe(false);
    expect(isSafariOrIosWebKit(EDGE_WIN_UA)).toBe(false);
    expect(isSafariOrIosWebKit("")).toBe(false);
  });

  it("uses openBlobInNewTab on Safari/iOS WebKit synchronous clicks instead of a hidden blank iframe", () => {
    const blob = new Blob(["%PDF-1.7"], { type: "application/pdf" });
    const open = vi.fn().mockReturnValue(null);
    const { documentRef, createdIframes } = createFakeDocument();

    const result = printPdfBlob(blob, {
      fileName: "审批单.pdf",
      userAgent: SAFARI_MAC_UA,
      windowRef: { open, setTimeout: vi.fn() as unknown as Window["setTimeout"] },
      documentRef,
      createObjectURL: () => "blob:https://example.invalid/safari-pdf",
      revokeObjectURL: vi.fn()
    });

    expect(result.ok).toBe(true);
    expect(result.mode).toBe("new_tab");
    expect(createdIframes).toHaveLength(0);
    expect(open).toHaveBeenCalledWith(
      "blob:https://example.invalid/safari-pdf",
      "_blank",
      "noopener,noreferrer"
    );
  });

  it("gracefully falls back when Safari/iOS printing happens after an async await (popup blocker risk)", () => {
    const blob = new Blob(["%PDF-1.7"], { type: "application/pdf" });
    const open = vi.fn();
    const onFallback = vi.fn();
    const { documentRef, createdIframes } = createFakeDocument();

    const result = printPdfBlob(blob, {
      fileName: "批量审批单.pdf",
      afterAsyncGesture: true,
      onFallback,
      userAgent: IOS_CHROME_UA,
      windowRef: { open, setTimeout: vi.fn() as unknown as Window["setTimeout"] },
      documentRef,
      createObjectURL: () => "blob:https://example.invalid/ios-pdf",
      revokeObjectURL: vi.fn()
    });

    expect(result.ok).toBe(true);
    expect(result.mode).toBe("download_fallback");
    expect(result.message).toContain("Safari");
    expect(onFallback).toHaveBeenCalledWith(blob, "safari_async_popup_blocked");
    expect(open).not.toHaveBeenCalled();
    expect(createdIframes).toHaveLength(0);
  });

  it("downloads the PDF automatically when Safari popup opening fails without a custom onFallback", () => {
    const blob = new Blob(["%PDF-1.7"], { type: "application/pdf" });
    const open = vi.fn(() => {
      throw new Error("Popup blocked");
    });
    const revokeObjectURL = vi.fn();
    const { documentRef, createdAnchors } = createFakeDocument();

    const result = printPdfBlob(blob, {
      fileName: "受限环境审批单.pdf",
      userAgent: SAFARI_MAC_UA,
      windowRef: { open, setTimeout: vi.fn() as unknown as Window["setTimeout"] },
      documentRef,
      createObjectURL: () => "blob:https://example.invalid/download-fallback",
      revokeObjectURL
    });

    expect(result.ok).toBe(true);
    expect(result.mode).toBe("download_fallback");
    expect(createdAnchors).toHaveLength(1);
    expect(createdAnchors[0]).toMatchObject({
      href: "blob:https://example.invalid/download-fallback",
      download: "受限环境审批单.pdf",
      clicked: true,
      removed: true
    });
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:https://example.invalid/download-fallback");
  });

  it("prints via hidden iframe on Chromium browsers and falls back to openBlobInNewTab if iframe printing throws", () => {
    const blob = new Blob(["%PDF-1.7"], { type: "application/pdf" });
    const open = vi.fn().mockReturnValue(null);
    const revokeObjectURL = vi.fn();
    const { documentRef, createdIframes } = createFakeDocument();

    const result = printPdfBlob(blob, {
      fileName: "审批单.pdf",
      userAgent: CHROME_MAC_UA,
      windowRef: { open, setTimeout: vi.fn() as unknown as Window["setTimeout"] },
      documentRef,
      createObjectURL: vi
        .fn()
        .mockReturnValueOnce("blob:https://example.invalid/iframe-url")
        .mockReturnValueOnce("blob:https://example.invalid/fallback-tab-url"),
      revokeObjectURL
    });

    expect(result).toEqual({ ok: true, mode: "iframe" });
    expect(createdIframes).toHaveLength(1);
    const iframe = createdIframes[0]!;
    expect(iframe.src).toBe("blob:https://example.invalid/iframe-url");

    // Simulate Chromium iframe print failure -> cleans up iframe and opens new tab safely
    iframe.contentWindow!.print.mockImplementationOnce(() => {
      throw new Error("print failed");
    });
    iframe.onload?.();

    expect(iframe.remove).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:https://example.invalid/iframe-url");
    expect(open).toHaveBeenCalledWith(
      "blob:https://example.invalid/fallback-tab-url",
      "_blank",
      "noopener,noreferrer"
    );
  });

  it("normalizes empty-MIME PDF blobs to application/pdf on Safari while honestly reporting download_fallback for non-PDF MIME", () => {
    const emptyMimePdf = new Blob(["%PDF-1.7"]);
    const open = vi.fn().mockReturnValue(null);
    const { documentRef, createdAnchors } = createFakeDocument();

    const pdfResult = printPdfBlob(emptyMimePdf, {
      fileName: "无类型头审批单.pdf",
      userAgent: SAFARI_MAC_UA,
      windowRef: { open, setTimeout: vi.fn() as unknown as Window["setTimeout"] },
      documentRef,
      createObjectURL: (b) => {
        expect(b.type).toBe("application/pdf");
        return "blob:https://example.invalid/normalized-pdf";
      },
      revokeObjectURL: vi.fn()
    });
    expect(pdfResult.ok).toBe(true);
    expect(pdfResult.mode).toBe("new_tab");
    expect(open).toHaveBeenCalledWith(
      "blob:https://example.invalid/normalized-pdf",
      "_blank",
      "noopener,noreferrer"
    );

    open.mockClear();
    const htmlBlob = new Blob(["<script>alert(1)</script>"], { type: "text/html" });
    const htmlResult = printPdfBlob(htmlBlob, {
      fileName: "unexpected.html",
      userAgent: SAFARI_MAC_UA,
      windowRef: { open, setTimeout: vi.fn() as unknown as Window["setTimeout"] },
      documentRef,
      createObjectURL: () => "blob:https://example.invalid/safe-download",
      revokeObjectURL: vi.fn()
    });
    expect(htmlResult.ok).toBe(true);
    expect(htmlResult.mode).toBe("download_fallback");
    expect(open).not.toHaveBeenCalled();
    expect(createdAnchors).toHaveLength(1);
    expect(createdAnchors[0]!.download).toBe("unexpected.html");
  });
});
