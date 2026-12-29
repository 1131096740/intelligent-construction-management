import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

const detailPage = read("./ExpenseClaimDetailPage.vue");
const uploader = read("./components/ExpenseClaimAttachmentUploader.vue");
const gallery = read("./components/ExpenseClaimAttachmentGallery.vue");
const baseUploader = read("../../components/JgFileUploader.vue");

describe("费用报销附件自动上传与全屏直显体验约束", () => {
  it("选完/拖入/粘贴附件后通过统一 JgFileUploader 立即自动上传，不展示等待时钟文件列表", () => {
    expect(uploader).toContain("<JgFileUploader");
    expect(uploader).toContain(':model-value="[]"');
    expect(uploader).toContain('@select-files="handleSelectedFiles"');
    expect(uploader).toContain('emit("selectFiles", rawFiles)');
    expect(baseUploader).toContain('theme="custom"');
    expect(baseUploader).toContain(':auto-upload="false"');
    expect(baseUploader).toContain(':upload-pasted-files="false"');
    expect(detailPage).not.toContain("上传并绑定附件");
  });

  it("附件上传中或存在失败附件时拦截提交审批，防止漏传附件", () => {
    expect(detailPage).toContain("if (attachmentUploading.value)");
    expect(detailPage).toContain("if (failedAttachmentFiles.value.length > 0)");
    expect(detailPage).toContain(':disabled="attachmentUploading"');
  });

  it("在费用详情主屏直接展示费用明细与附件直显画廊，透传审后追加件可删清单且不重复渲染提交记录快照", () => {
    const detailGalleryMatches = detailPage.match(/<ExpenseClaimAttachmentGallery/gu) ?? [];
    expect(detailGalleryMatches.length).toBe(1);
    expect(detailPage).toContain(':removable-attachment-ids="removableAttachmentIds"');
    expect(detailPage).not.toContain("ExpenseClaimSubmissionHistory");
    expect(detailPage).not.toContain("ExpenseClaimReviewView");
    expect(detailPage).toContain(':wide="actionPage === \'edit-draft\'"');
    expect(gallery).toContain('mode="full-screen"');
    expect(gallery).toContain(':z-index="2550"');
    expect(gallery).not.toContain("<t-popconfirm");
  });

  it("当账号兼任系统管理员无法审批时展示明确中文提示", () => {
    expect(detailPage).toContain("detail.approval?.reviewBlockedReason");
  });
});
