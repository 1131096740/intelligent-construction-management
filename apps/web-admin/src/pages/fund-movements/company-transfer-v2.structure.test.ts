import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("./CompanyTransferPage.vue", import.meta.url), "utf8");

describe("CompanyTransferPage V2 fund-account linkage & role governance", () => {
  it("simplifies V2 creation form: optional accountRemark and optional evidence attachment, no mandatory bank card inputs", () => {
    expect(page).toContain("银行账号 / 备注（选填）");
    expect(page).toContain("申请依据附件（选填）");
    expect(page).not.toContain("转出银行完整账号");
    expect(page).not.toContain("转入银行完整账号");
    expect(page).not.toContain("请上传互转申请依据");
  });

  it("supports V2 2-node serial approval copy, explicit action labels, and self-review reason and password", () => {
    expect(page).toContain('row.protocolVersion === 2');
    expect(page).toContain("approvalDuties");
    expect(page).toContain("selfReviewReason: comment.value.trim()");
    expect(page).toContain("提交审批");
    expect(page).toContain("按串行顺序依次推送「财务主管」初审 →「董事长 / 总经理」终审");
    expect(page).toContain("a.action === 'resubmit' ? '重新提交'");
    expect(page).toContain("a.action === 'return_to_previous' ? '退回上一节点'");
    expect(page).toContain("a.action === 'reject' ? '退回申请'");
    expect(page).not.toContain("并联审批");
    expect(page).not.toContain("同时推送「财务主管」与「董事长 / 总经理」多人审批");
  });

  it("wires V2 1-step registered execution, mandatory bank receipt, asOfDate check, DirectorProxyPaymentField, and director reversal", () => {
    expect(page).toContain("fetchCompanyTransferRegisteredExecutionContext");
    expect(page).toContain("uploadCompanyTransferRegisteredVoucher");
    expect(page).toContain("executeCompanyTransferRegistered");
    expect(page).toContain("reverseCompanyTransferRegisteredExecution");
    expect(page).toContain("<DirectorProxyPaymentField");
    expect(page).toContain("代出纳登记实际转账");
    expect(page).toContain("登记实际转账");
    expect(page).toContain("冲销该笔转账");
    expect(page).toContain("minRegisteredPaidOn");
    expect(page).toContain("hasLegacyV1ActiveRows");
  });

  it("integrates JgInlineFileGallery for transfer evidence and registered bank vouchers with preview-blob resolution", () => {
    expect(page).toContain('import JgInlineFileGallery from "../../components/JgInlineFileGallery.vue";');
    expect(page).toContain("<JgInlineFileGallery");
    expect(page).toContain("ensureTransferFilePreview");
    expect(page).toContain('accessMode: "preview"');
    expect(page).toContain('"preview-blob"');
    expect(page).toContain("buildTransferFileGalleryItems");
    expect(page).toContain("isFilePreviewOpen");
    expect(page).toContain("toggleFilePreview");
    expect(page).toContain("预览申请依据");
    expect(page).toContain("预览银行回单");
  });
});
