import { ForbiddenException } from "@nestjs/common";
import { PDFDocument } from "pdf-lib";
import { sharedChromiumPool } from "../pdf/shared-chromium.service";
import type { SettlementDocumentInput } from "./settlement-document-renderer";
import { SettlementService } from "./settlement.service";

afterAll(async () => {
  await sharedChromiumPool.close();
});

function fixture() {
  const round = { id: "round-1", status: "in_progress", updatedAt: new Date("2026-12-05T00:00:00.000Z") };
  const input: SettlementDocumentInput = {
    settlementId: "s-1", settlementCode: "JS-01", periodLabel: "2026-11", status: "approval_pending",
    projectName: "东区项目", contractCode: "HT-01", contractName: "施工合同",
    counterparty: "乙公司", companyEntityName: "甲公司", amountCents: 1000n, invoiceType: "增值税专用发票",
    taxMode: "单一税率", defaultTaxRatePercent: "9", taxFactRevision: 1,
    payableAmountCents: 1000n, previousEffectiveSettlementCents: 0n,
    isFinal: false, generatedAt: round.updatedAt, lines: [], approvalRows: []
  };
  const prisma = {
    settlement: { findUnique: jest.fn().mockResolvedValue({ status: input.status }) },
    approvalInstance: { findFirst: jest.fn().mockResolvedValue(round) },
    user: { findUnique: jest.fn().mockResolvedValue({ name: "结算经办人" }) },
    $transaction: (work: (tx: unknown) => unknown) => work(prisma)
  };
  const auth = { confirmPassword: jest.fn() };
  const fileAccess = { assertCanViewApprovalFlow: jest.fn(), canViewApprovalFlow: jest.fn().mockResolvedValue(true) };
  const audit = { record: jest.fn() };
  const approvalForms = { renderForDownload: jest.fn().mockResolvedValue({ fileName: "正式结算审批单.pdf" }) };
  const service = new SettlementService(prisma as never, audit as never, auth as never, fileAccess as never, approvalForms as never);
  const documentInput = jest.spyOn(service as unknown as {
    loadSettlementDocumentInput: (tx: unknown, id: string) => Promise<SettlementDocumentInput>;
  }, "loadSettlementDocumentInput").mockResolvedValue(input);
  return { service, prisma, round, auth, fileAccess, audit, approvalForms, documentInput };
}

it.each(["approval_pending", "in_approval"])("downloads a watermarked pending settlement preview for %s", async (status) => {
  const { service, prisma, round, auth, fileAccess, audit, approvalForms } = fixture();
  prisma.settlement.findUnique.mockResolvedValue({ status });
  await expect(service.canDownloadPendingApprovalPdf("s-1", "actor")).resolves.toBe(true);
  const download = await service.downloadLatestApprovalPdf("s-1", "actor", "current-password", "核对结算");
  expect(download.fileName).toBe("审批未完成-JS-01-结算审批单.pdf");
  const pdf = await PDFDocument.load(download.buffer);
  expect(pdf.getPageCount()).toBeGreaterThan(0);
  expect(auth.confirmPassword).toHaveBeenCalledWith("actor", "current-password");
  expect(fileAccess.assertCanViewApprovalFlow).toHaveBeenCalledWith("settlement", "s-1", "actor");
  expect(audit.record).toHaveBeenCalledWith(prisma, {
    actorUserId: "actor", action: "approval.form.download", businessType: "settlement", businessId: "s-1",
    metadata: { approvalInstanceId: round.id, businessCode: "JS-01", downloadReason: "核对结算", incomplete: true }
  });
  expect(approvalForms.renderForDownload).not.toHaveBeenCalled();
});

it("rejects a viewer without access before reading or auditing the pending document", async () => {
  const { service, fileAccess, audit, documentInput } = fixture();
  fileAccess.assertCanViewApprovalFlow.mockRejectedValue(new ForbiddenException());
  await expect(service.downloadLatestApprovalPdf("s-1", "actor", "current-password", "核对结算"))
    .rejects.toBeInstanceOf(ForbiddenException);
  expect(documentInput).not.toHaveBeenCalled();
  expect(audit.record).not.toHaveBeenCalled();
});

it("uses the existing official download after approval", async () => {
  const { service, prisma, approvalForms, documentInput } = fixture();
  prisma.settlement.findUnique.mockResolvedValue({ status: "effective" });
  await expect(service.downloadLatestApprovalPdf("s-1", "actor", "current-password", "归档"))
    .resolves.toEqual({ fileName: "正式结算审批单.pdf" });
  expect(approvalForms.renderForDownload).toHaveBeenCalledWith("settlement", "s-1", "actor", "current-password", "归档");
  expect(documentInput).not.toHaveBeenCalled();
});

it("allows passwordless and reasonless pending settlement approval PDF download with auto audit reason while enforcing RBAC", async () => {
  const { service, prisma, round, auth, fileAccess, audit } = fixture();
  prisma.settlement.findUnique.mockResolvedValue({ status: "in_approval" });

  const download = await service.downloadLatestApprovalPdf("s-1", "actor");
  expect(download.fileName).toBe("审批未完成-JS-01-结算审批单.pdf");
  expect(auth.confirmPassword).not.toHaveBeenCalled();
  expect(fileAccess.assertCanViewApprovalFlow).toHaveBeenCalledWith("settlement", "s-1", "actor");
  expect(audit.record).toHaveBeenCalledWith(prisma, {
    actorUserId: "actor",
    action: "approval.form.download",
    businessType: "settlement",
    businessId: "s-1",
    metadata: {
      approvalInstanceId: round.id,
      businessCode: "JS-01",
      downloadReason: "结算审批单下载",
      incomplete: true
    }
  });

  fileAccess.assertCanViewApprovalFlow.mockRejectedValueOnce(new ForbiddenException("无权查看"));
  await expect(service.downloadLatestApprovalPdf("s-1", "outsider")).rejects.toBeInstanceOf(ForbiddenException);
});

it("supports inline preview disposition on both pending and official settlement approval PDFs while keeping watermark and preview audit", async () => {
  const { service, prisma, round, fileAccess, audit, approvalForms } = fixture();
  prisma.settlement.findUnique.mockResolvedValue({ status: "in_approval" });

  const preview = await service.downloadLatestApprovalPdf("s-1", "actor", undefined, undefined, "inline");
  expect(preview.fileName).toBe("审批未完成-JS-01-结算审批单.pdf");
  const pdf = await PDFDocument.load(preview.buffer);
  expect(pdf.getPageCount()).toBeGreaterThan(0);
  expect(fileAccess.assertCanViewApprovalFlow).toHaveBeenCalledWith("settlement", "s-1", "actor");
  expect(audit.record).toHaveBeenCalledWith(prisma, {
    actorUserId: "actor",
    action: "approval.form.preview",
    businessType: "settlement",
    businessId: "s-1",
    metadata: {
      approvalInstanceId: round.id,
      businessCode: "JS-01",
      downloadReason: "结算审批单在线预览",
      incomplete: true
    }
  });

  prisma.settlement.findUnique.mockResolvedValue({ status: "effective" });
  await expect(
    service.downloadLatestApprovalPdf("s-1", "actor", undefined, "结算单在线查看", "inline")
  ).resolves.toEqual({ fileName: "正式结算审批单.pdf" });
  expect(approvalForms.renderForDownload).toHaveBeenCalledWith(
    "settlement",
    "s-1",
    "actor",
    undefined,
    "结算单在线查看",
    undefined,
    "inline"
  );
});
