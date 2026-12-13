import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadPrivateFileByTicket } from "./private-file.api";

describe("private-file.api P0-NEW-1 blob XSS protections", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("degrades HTML and SVG responses in preview-blob mode to neutered octet-stream download instead of returning a previewable blob", async () => {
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
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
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
});
