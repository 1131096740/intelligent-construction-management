import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PRIVATE_FILE_PREVIEW_TIMEOUT_MS,
  deleteUnlinkedPrivateFile,
  downloadPrivateFileByTicket
} from "./private-file.api";

describe("private-file.api P0-NEW-1 blob XSS protections", () => {
  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("degrades HTML and SVG responses in preview-blob mode to neutered octet-stream download instead of returning a previewable blob", async () => {
    vi.useFakeTimers();
    try {
      const clicked: Array<{ download: string; href: string }> = [];
      const createdBlobs: Blob[] = [];
      const revokeObjectURL = vi.fn();

      vi.stubGlobal("URL", {
        createObjectURL: vi.fn((blob: Blob) => {
          createdBlobs.push(blob);
          return "blob:https://jgzg.site/safe-download";
        }),
        revokeObjectURL
      });
      vi.stubGlobal("document", {
        createElement: vi.fn(() => {
          const anchor = {
            href: "",
            download: "",
            click: () => clicked.push({ download: anchor.download, href: anchor.href }),
            remove: vi.fn()
          };
          return anchor;
        }),
        body: {
          appendChild: vi.fn()
        }
      });

      for (const [contentType, fileName] of [
        ["text/html; charset=utf-8", "伪装合同.pdf"],
        ["image/svg+xml", "伪装印章.png"]
      ] as const) {
        const capability = { availableActions: ["create_private_file_download_ticket"] };
        const ticket = {
          downloadUrl: "/files/file-xss/download?token=signed",
          fileName,
          mimeType: contentType
        };
        vi.spyOn(globalThis, "fetch")
          .mockResolvedValueOnce(new Response(JSON.stringify(capability)))
          .mockResolvedValueOnce(new Response(JSON.stringify(ticket)))
          .mockResolvedValueOnce(
            new Response("<script>alert(1)</script>", {
              headers: { "content-type": contentType }
            })
          );

        const result = await downloadPrivateFileByTicket(
          "file-xss",
          { downloadReason: "查看附件", accessMode: "preview" },
          "preview-blob"
        );

        expect(result).toBeUndefined();
      }

      expect(createdBlobs).toHaveLength(2);
      expect(createdBlobs.every((blob) => blob.type === "application/octet-stream")).toBe(true);
      expect(clicked.map((entry) => entry.download)).toEqual(["伪装合同.pdf", "伪装印章.png"]);
      expect(revokeObjectURL).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ensures OwnerContractPanel passes accessMode: 'preview' when opening protected attachments", () => {
    const ownerContractPanel = readFileSync(
      resolve(__dirname, "../pages/projects/components/OwnerContractPanel.vue"),
      "utf8"
    );
    expect(ownerContractPanel).toMatch(
      /downloadPrivateFileByTicket\(\s*fileId,\s*\{\s*downloadReason:\s*`查看\$\{label\}`,\s*accessMode:\s*"preview"\s*\},\s*"preview-blob"/u
    );
  });

  it("returns application/pdf preview blob without retrying one-shot tickets on 503 and allows >30s cold Office conversions", async () => {
    expect(PRIVATE_FILE_PREVIEW_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);

    const capability = { availableActions: ["create_private_file_download_ticket"] };
    const ticket = {
      downloadUrl: "/files/file-doc/download?token=one-shot-jti",
      fileName: "12.钢材.doc",
      mimeType: "application/msword"
    };

    // 1. 503 from Office converter must NOT retry the consumed one-shot ticket
    const fetch503Spy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify(capability)))
      .mockResolvedValueOnce(new Response(JSON.stringify(ticket)))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ message: "文档在线预览转换服务暂时繁忙，请稍后重试或下载原件" }),
          {
            status: 503,
            headers: { "content-type": "application/json" }
          }
        )
      );

    await expect(
      downloadPrivateFileByTicket(
        "file-doc",
        { downloadReason: "在线预览合同附件", accessMode: "preview" },
        "preview-blob"
      )
    ).rejects.toThrow("文档在线预览转换服务暂时繁忙，请稍后重试或下载原件");
    expect(fetch503Spy).toHaveBeenCalledTimes(3);

    vi.restoreAllMocks();
    vi.useFakeTimers();
    try {
      // 2. Cold LibreOffice conversion taking >30s (e.g. 45s) succeeds under extended timeout and returns application/pdf
      let resolveSlowDownload!: (response: Response) => void;
      vi.spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response(JSON.stringify(capability)))
        .mockResolvedValueOnce(new Response(JSON.stringify(ticket)))
        .mockImplementationOnce(
          (_input, init) =>
            new Promise<Response>((resolve, reject) => {
              const signal = init?.signal;
              signal?.addEventListener("abort", () => {
                const err = new Error("signal timed out");
                err.name = "TimeoutError";
                reject(err);
              });
              resolveSlowDownload = resolve;
            })
        );

      const pendingPreview = downloadPrivateFileByTicket(
        "file-doc",
        { downloadReason: "在线预览合同附件", accessMode: "preview" },
        "preview-blob"
      );

      await vi.advanceTimersByTimeAsync(45_000);
      resolveSlowDownload(
        new Response("%PDF-1.4 converted", {
          status: 200,
          headers: { "content-type": "application/pdf" }
        })
      );

      const preview = await pendingPreview;
      expect(preview).toBeDefined();
      expect(preview?.mimeType).toBe("application/pdf");
      expect(preview?.blob.type).toBe("application/pdf");
      expect(preview?.fileName).toBe("12.钢材.doc");
    } finally {
      vi.useRealTimers();
    }
  });

  it("deleteUnlinkedPrivateFile sends DELETE /files/:fileId and returns discarded payload", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ id: "file-orphan-1", storageStatus: "discarded", discarded: true }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const result = await deleteUnlinkedPrivateFile("file-orphan-1");
    expect(result).toEqual({
      id: "file-orphan-1",
      storageStatus: "discarded",
      discarded: true
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [requestUrl, requestInit] = fetchSpy.mock.calls[0];
    expect(String(requestUrl)).toContain("/files/file-orphan-1");
    expect(requestInit?.method).toBe("DELETE");
  });
});
