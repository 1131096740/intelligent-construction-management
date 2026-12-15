import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function readRelative(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

describe("Contract / Advance / Settlement-Basis / Owner-Contract inline preview gallery upgrade", () => {
  it("upgrades ExternalContractDetailPage draft and signed archive sections to JgInlineFileGallery", () => {
    const source = readRelative("./ExternalContractDetailPage.vue");
    expect(source).toContain('import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";');
    expect(source).toContain(':items="draftFileGalleryItems"');
    expect(source).toContain(':items="signedFileGalleryItems"');
    expect(source).toContain('preview-reason="在线预览表外/对上合同待审草稿文档"');
    expect(source).toContain('download-reason="查阅表外/对上合同待审草稿文档"');
    expect(source).toContain('preview-reason="在线预览表外/对上合同双方签章归档原件"');
    expect(source).toContain('download-reason="查阅表外/对上合同双方签章归档原件"');
    expect(source).toContain('mimeType: file.mimeType || undefined');
    expect(source).toContain("sizeBytes: file.sizeBytes");
    expect(source).toContain('<t-empty v-else description="暂未上传待审草稿文档" />');
    expect(source).not.toContain("下载查阅");
    expect(source).not.toContain("下载原件");
  });

  it("upgrades TemporaryContractAdvanceDetailPage attachments, executions, and refunds to JgInlineFileGallery", () => {
    const source = readRelative("../temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue");
    expect(source).toContain('import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";');
    expect(source).toContain(':items="attachmentGalleryItems"');
    expect(source).toContain(':items="executionVoucherGalleryMap[exec.id] ?? []"');
    expect(source).toContain(':items="refundVoucherGalleryMap[refund.id] ?? []"');
    expect(source).toContain(':preview-reason="`在线预览待补合同暂付款 ${item.code} 依据附件`"');
    expect(source).toContain(':download-reason="`下载待补合同暂付款 ${item.code} 依据附件`"');
    expect(source).toContain(':preview-reason="`在线预览暂付款 ${item.code} 打款凭证`"');
    expect(source).toContain(':download-reason="`下载暂付款 ${item.code} 打款凭证`"');
    expect(source).toContain(':preview-reason="`在线预览暂付款 ${item.code} 退款回单`"');
    expect(source).toContain(':download-reason="`下载暂付款 ${item.code} 退款回单`"');
    expect(source).not.toContain("下载凭证：");
    expect(source).not.toContain("下载回单：");
  });

  it("upgrades SignedContractChanges original attachment rows to JgInlineFileGallery while keeping capability gates", () => {
    const source = readRelative("./SignedContractChanges.vue");
    expect(source).toContain('import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";');
    expect(source).toContain('v-if="detail.canDownloadOriginals && row.appendixFileId"');
    expect(source).toContain(':items="changeGalleryItemsById[row.id] ?? []"');
    expect(source).toContain('mimeType: "application/pdf"');
    expect(source).toContain('preview-reason="合同补充/变更签署原件在线预览"');
    expect(source).toContain('download-reason="合同补充/变更签署原件下载"');
    expect(source).not.toContain("下载签署原件");
  });

  it("upgrades SignedSettlementPaymentBasisPanel contract, latest, and history attachments to JgInlineFileGallery", () => {
    const source = readRelative("../payments/SignedSettlementPaymentBasisPanel.vue");
    expect(source).toContain('import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";');
    expect(source).toContain(':items="contractAttachmentGalleryItems"');
    expect(source).toContain(':items="latestAttachmentGalleryItems"');
    expect(source).toContain(':items="historyGalleryItemsByKey[`${record.source}:${record.id}`] ?? []"');
    expect(source).toContain('openDownload(fileId, settlement, "preview", signal)');
    expect(source).toContain('openDownload(fileId, null, "preview", signal)');
    expect(source).toContain('use-download-event');
    expect(source).toContain('@download="openDownload"');
    expect(source).toContain("readSignedSettlementAttachment(");
    expect(source).toContain('accessMode === "preview" ? "preview-blob" : undefined');
    expect(source).toContain("canReadSignedAttachments");
  });

  it("upgrades OwnerContractPanel originals and supplements to JgInlineFileGallery without bloating table rows", () => {
    const source = readRelative("../projects/components/OwnerContractPanel.vue");
    expect(source).toContain('import JgInlineFileGallery from "../../../components/JgInlineFileGallery.vue";');
    expect(source).toContain(':items="contractOriginalGalleryItems"');
    expect(source).toContain(':items="supplementGalleryItemsById[supp.id] ?? []"');
    expect(source).toContain(':items="previewDialogGalleryItems"');
    expect(source).toContain("openProtectedFilePreview(");
    expect(source).not.toContain("openBlobInNewTab");
  });
});
