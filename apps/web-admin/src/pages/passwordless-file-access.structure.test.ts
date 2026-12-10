import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readSrc = (relativePath: string) =>
  readFileSync(new URL(`../${relativePath}`, import.meta.url), "utf8");

describe("Issue #671 passwordless file access & high-risk write password preservation", () => {
  it("removes promptSensitiveActionReason completely", () => {
    const confirmHelper = readSrc("pages/confirm-sensitive-action.ts");
    expect(confirmHelper).not.toContain("promptSensitiveActionReason");
  });

  it("removes legacy download password and manual download-reason popups across file view/download surfaces", () => {
    const projectOverview = readSrc("pages/projects/ProjectOperatingOverviewPage.vue");
    expect(projectOverview).not.toContain("promptSensitiveActionReason");
    expect(projectOverview).not.toContain("附件下载密码");
    expect(projectOverview).not.toContain("审批单下载密码");

    const signedSettlement = readSrc("pages/settlements/SignedContractSettlementPage.vue");
    expect(signedSettlement).not.toContain("预览已签结算附件");
    expect(signedSettlement).not.toContain("下载已签结算附件");
    expect(signedSettlement).toContain("<JgInlineFileGallery");
    expect(signedSettlement).toContain("<JgImageCompressToggle");

    const basisPanel = readSrc("pages/payments/SignedSettlementPaymentBasisPanel.vue");
    expect(basisPanel).not.toContain("SensitiveActionDialog");
    expect(basisPanel).not.toContain("require-password");

    const signedChanges = readSrc("pages/contracts/SignedContractChanges.vue");
    expect(signedChanges).not.toContain("确认下载签署原件");
    expect(signedChanges).not.toContain("<label>下载原因");

    const settlementTemplate = readSrc("pages/settlement-templates/SettlementTemplateEditorPage.vue");
    expect(settlementTemplate).not.toContain('label="下载原因"');

    const contractDetail = readSrc("pages/contracts/ContractDetailPage.vue");
    expect(contractDetail).not.toContain("确认下载敏感合同文件？");
    expect(contractDetail).not.toContain("确认预览合同正式文件？");

    const settlementDetail = readSrc("pages/settlements/SettlementDetailPage.vue");
    expect(settlementDetail).not.toContain("确认下载结算审批单？");
    expect(settlementDetail).not.toContain("确认下载敏感结算文件？");
    expect(settlementDetail).not.toContain("下载需当前密码");
    expect(settlementDetail).not.toContain("校验身份并记录下载原因");

    const paymentDetail = readSrc("pages/payments/PaymentDetailPage.vue");
    expect(paymentDetail).not.toContain("确认下载敏感付款文件？");
    expect(paymentDetail).not.toContain("文件下载须校验权限、当前密码和下载原因");
    expect(paymentDetail).not.toContain("下载需当前密码");
    expect(paymentDetail).toContain("<JgImageCompressToggle");
    expect(paymentDetail).toContain("<JgInlineFileGallery");
    expect(paymentDetail).toContain("paymentVoucherOriginalFile");
    expect(paymentDetail).toContain("watch(paymentVoucherKeepOriginal");

    const spotDetail = readSrc("pages/spot-procurement/SpotProcurementDetailPage.vue");
    expect(spotDetail).not.toContain('reasonLabel: "下载原因"');

    const receiptUploader = readSrc("pages/spot-procurement/components/ReceiptPhotoUploader.vue");
    expect(receiptUploader).toContain("originalFile");
    expect(receiptUploader).toContain("watch(keepOriginal");

    const companyTransfer = readSrc("pages/fund-movements/CompanyTransferPage.vue");
    expect(companyTransfer).not.toContain("请填写当前密码后查看申请依据");

    const bankVerification = readSrc("components/ContractBankVerificationPanel.vue");
    expect(bankVerification).not.toContain("原交易依据下载失败，请填写当前密码");
  });

  it("strictly preserves password and second-confirmation protections on high-risk write and money mutations", () => {
    const projectOverview = readSrc("pages/projects/ProjectOperatingOverviewPage.vue");
    expect(projectOverview).toContain("purchaseExecutionPassword");

    const paymentDetail = readSrc("pages/payments/PaymentDetailPage.vue");
    expect(paymentDetail).toContain("recordPaymentFinanceWithCapability");
    expect(paymentDetail).toContain("confirmationPassword: password");
    expect(paymentDetail).toContain("<SensitiveActionDialog");

    const settlementDetail = readSrc("pages/settlements/SettlementDetailPage.vue");
    expect(settlementDetail).toContain("archiveConfirm");
    expect(settlementDetail).toContain("generationRegeneration");
    expect(settlementDetail).toContain("requirePassword: true");

    const contractDetail = readSrc("pages/contracts/ContractDetailPage.vue");
    expect(contractDetail).toContain("archiveConfirm");
    expect(contractDetail).toContain("signingMaterialChange");

    const signedChanges = readSrc("pages/contracts/SignedContractChanges.vue");
    expect(signedChanges).toContain("requiresSelfReview");
    expect(signedChanges).toContain("confirmationPassword: password.value");

    const companyTransfer = readSrc("pages/fund-movements/CompanyTransferPage.vue");
    expect(companyTransfer).toContain("当前登录密码");
    expect(companyTransfer).toContain("confirmationPassword");

    const bankVerification = readSrc("components/ContractBankVerificationPanel.vue");
    expect(bankVerification).toContain("confirmationPassword:password.value");
  });

  it("integrates unified JgInlineFileGallery and smart image compression across shared attachment and upload components", () => {
    expect(readSrc("components/EvidenceFileCards.vue")).toContain("<JgInlineFileGallery");
    expect(readSrc("components/DurableFilePicker.vue")).toContain("<JgInlineFileGallery");
    expect(readSrc("components/DurableFilePicker.vue")).toContain("<JgImageCompressToggle");
    expect(readSrc("pages/expense-claims/components/ExpenseClaimAttachmentUploader.vue")).toContain("<JgImageCompressToggle");
    expect(readSrc("pages/expense-claims/components/ExpenseClaimAttachmentUploader.vue")).toContain("<JgInlineFileGallery");
    expect(readSrc("pages/spot-procurement/components/ReceiptPhotoUploader.vue")).toContain("<JgImageCompressToggle");
    expect(readSrc("pages/spot-procurement/components/ReceiptPhotoUploader.vue")).toContain("<JgInlineFileGallery");
    expect(readSrc("pages/general-procurement/GeneralProcurementDetailPage.vue")).toContain("<JgInlineFileGallery");
    expect(readSrc("pages/general-procurement/GeneralProcurementDetailPage.vue")).toContain("<JgImageCompressToggle");
    expect(readSrc("pages/payments/RegisteredPaymentExecutionPanel.vue")).toContain("<JgInlineFileGallery");
    expect(readSrc("pages/payments/RegisteredPaymentExecutionPanel.vue")).toContain("<JgImageCompressToggle");
  });
});
