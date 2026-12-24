import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

const detailPage = read("./ExpenseClaimDetailPage.vue");
const reviewView = read("./components/ExpenseClaimReviewView.vue");
const uploader = read("./components/ExpenseClaimAttachmentUploader.vue");
const gallery = read("./components/ExpenseClaimAttachmentGallery.vue");

describe("费用报销附件自动上传与全屏直显体验约束", () => {
  it("选完附件后通过自定义触发器立即自动上传，不展示等待时钟文件列表", () => {
    expect(uploader).toContain('theme="custom"');
    expect(uploader).toContain(':model-value="[]"');
    expect(uploader).toContain('@change="handleUploadChange"');
    expect(uploader).toContain('emit("selectFiles", rawFiles)');
    expect(detailPage).not.toContain("上传并绑定附件");
  });

  it("附件上传中或存在失败附件时拦截提交审批，防止漏传附件", () => {
    expect(detailPage).toContain("if (attachmentUploading.value)");
    expect(detailPage).toContain("if (failedAttachmentFiles.value.length > 0)");
    expect(detailPage).toContain(':disabled="attachmentUploading"');
  });

  it("在费用详情主屏和办理费用审批页面均直接展示费用明细与附件直显画廊，且不重复渲染提交记录快照", () => {
    const detailGalleryMatches = detailPage.match(/<ExpenseClaimAttachmentGallery/gu) ?? [];
    const reviewGalleryMatches = reviewView.match(/<ExpenseClaimAttachmentGallery/gu) ?? [];
    expect(detailGalleryMatches.length).toBe(1);
    expect(reviewGalleryMatches.length).toBe(1);
    expect(detailPage).not.toContain("ExpenseClaimSubmissionHistory");
    expect(detailPage).toContain('v-if="actionPage === \'review\'"');
    expect(detailPage).toContain("<ExpenseClaimReviewView");
    expect(reviewView).toContain('aria-label="审批核对资料"');
    expect(detailPage).toContain(':wide="actionPage === \'edit-draft\' || actionPage === \'review\'"');
    expect(gallery).toContain('mode="full-screen"');
  });

  it("当账号兼任系统管理员无法审批时展示明确中文提示", () => {
    expect(detailPage).toContain("detail.approval?.reviewBlockedReason");
  });
});
