import {
  BadRequestException,
  ConflictException
} from "@nestjs/common";
import * as approvalPdfRenderer from "../approval/approval-pdf-html-renderer";
import { renderExpenseClaimApprovalForm } from "./expense-claim-approval-form-renderer";
import {
  autoCloseLinkedProcurementsOnApproval,
  isUntouchedSpotPlaceholderPayment,
  MAX_MERGED_PROCUREMENT_LINKS,
  normalizeProcurementLinkInput
} from "./expense-claim-procurement-links";
import { isPureExpenseReimbursement } from "./expense-claim-parallel-approval";

describe("expense-claim merged procurement rules (M1)", () => {
  describe("normalizeProcurementLinkInput & parallel classification", () => {
    it("deduplicates ordered IDs and enforces max 20, same-kind, non-batch, reimbursement-only rules", () => {
      const deduped = normalizeProcurementLinkInput({
        claimType: "reimbursement",
        generalProcurementIds: ["gp-1", "gp-2", "gp-1"]
      });
      expect(deduped).toEqual({ kind: "general", ids: ["gp-1", "gp-2"] });

      expect(() =>
        normalizeProcurementLinkInput({
          claimType: "reimbursement",
          generalProcurementIds: Array.from(
            { length: MAX_MERGED_PROCUREMENT_LINKS + 1 },
            (_, i) => `gp-${i + 1}`
          )
        })
      ).toThrow(BadRequestException);

      expect(() =>
        normalizeProcurementLinkInput({
          claimType: "reimbursement",
          generalProcurementIds: ["gp-1"],
          spotProcurementIds: ["sp-1"]
        })
      ).toThrow(BadRequestException);

      expect(() =>
        normalizeProcurementLinkInput({
          claimType: "reimbursement",
          generalProcurementIds: ["gp-1"],
          actualPurchaseBatchId: "batch-1"
        })
      ).toThrow(BadRequestException);

      expect(() =>
        normalizeProcurementLinkInput({
          claimType: "incidental_expense",
          spotProcurementIds: ["sp-1"]
        })
      ).toThrow(BadRequestException);

      expect(
        isPureExpenseReimbursement({
          claimType: "reimbursement",
          generalProcurementId: null,
          linkedProcurementKind: "spot_material",
          actualPurchaseBatchId: null
        })
      ).toBe(false);
    });
  });

  describe("approval form renderer", () => {
    it("renders reimbursement title before generalProcurementId and displays multi-procurement summary", async () => {
      const spy = jest
        .spyOn(approvalPdfRenderer, "renderApprovalFormV3Pdf")
        .mockResolvedValue(Buffer.from("%PDF-1.4\n"));
      try {
        const pdf = await renderExpenseClaimApprovalForm({
          claimType: "reimbursement",
          generalProcurementId: "gp-legacy-if-present",
          generalProcurementCode: null,
          linkedProcurementKind: "general",
          linkedProcurementCodes: ["ZHCG-20261211-001", "ZHCG-20261211-002"],
          code: "BX-20261211-001",
          companyName: "昆明测试公司",
          projectName: "测试项目",
          applicantName: "张三",
          handlerName: "李综合",
          submittedAt: new Date("2026-12-11T02:00:00.000Z"),
          reason: "合并报销办公用品",
          requestedAmountCents: 20000n,
          loanOffsetAmountCents: 0n,
          companyPayableAmountCents: 20000n,
          paymentMethod: "银行转账",
          payeeName: "张三",
          loanExpectedClearanceAt: null,
          lines: [
            {
              sortOrder: 1,
              expenseCategory: "办公用品",
              occurredOn: new Date("2026-12-11"),
              purpose: "打印纸",
              receiptCount: 2,
              amountCents: 20000n
            }
          ],
          approvals: [
            {
              position: "综合部主管",
              name: "王主管",
              comment: "同意",
              signedAt: new Date("2026-12-11T02:00:00.000Z"),
              signature: Buffer.from("iVBORw0KGgo=", "base64")
            }
          ],
          watermark: ["测试水印"]
        });
        expect(Buffer.isBuffer(pdf)).toBe(true);
        expect(spy).toHaveBeenCalledTimes(1);
        const arg = spy.mock.calls[0][0];
        expect(arg.title).toBe("费用报销单");
        expect(arg.infoFields).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              label: "关联综合采购",
              value: expect.stringContaining("ZHCG-20261211-001 等共 2 单")
            })
          ])
        );
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe("autoCloseLinkedProcurementsOnApproval", () => {
    it("auto-closes GP V2 & GP V1 archived while skipping GP V1 already closed without overwriting closedAt", async () => {
      const gpUpdate = jest.fn().mockResolvedValue({});
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const tx = {
        expenseClaimProcurementLink: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "l-1",
              procurementKind: "general",
              generalProcurementId: "gp-v2",
              spotProcurementId: null,
              sortOrder: 1
            },
            {
              id: "l-2",
              procurementKind: "general",
              generalProcurementId: "gp-v1-arch",
              spotProcurementId: null,
              sortOrder: 2
            },
            {
              id: "l-3",
              procurementKind: "general",
              generalProcurementId: "gp-v1-closed",
              spotProcurementId: null,
              sortOrder: 3
            }
          ])
        },
        generalProcurement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "gp-v2",
              code: "ZHCG-001",
              projectId: "p-1",
              status: "approved_pending_procurement",
              requestProtocolVersion: 2,
              closedAt: null
            },
            {
              id: "gp-v1-arch",
              code: "ZHCG-002",
              projectId: "p-1",
              status: "archived",
              requestProtocolVersion: 1,
              closedAt: null
            },
            {
              id: "gp-v1-closed",
              code: "ZHCG-003",
              projectId: "p-1",
              status: "closed",
              requestProtocolVersion: 1,
              closedAt: new Date("2026-12-01T00:00:00.000Z")
            }
          ]),
          update: gpUpdate
        }
      };

      const res = await autoCloseLinkedProcurementsOnApproval(
        tx as never,
        audit as never,
        {
          claimId: "claim-1",
          claimCode: "BX-20261211-001",
          actorUserId: "leader-1",
          linkedProcurementKind: "general"
        }
      );

      expect(res.closedIds).toEqual(["gp-v2", "gp-v1-arch"]);
      expect(res.alreadyClosedIds).toEqual(["gp-v1-closed"]);
      expect(gpUpdate).toHaveBeenCalledTimes(2);
      expect(audit.record).toHaveBeenCalledTimes(2);
    });

    it("auto-closes SP V2 & SP V1 and invalidates untouched auto_after_procurement_approval placeholders while rejecting real active payments", async () => {
      const placeholder = {
        id: "pay-placeholder",
        procurementId: "sp-v1",
        code: "LXCG-001-P1",
        status: "draft",
        draftOrigin: "auto_after_procurement_approval",
        paymentType: null,
        payeeNameSnapshot: null,
        settlementAmountCents: 0n,
        companyPaymentAmountCents: 0n,
        supplierBalanceAmountCents: 0n,
        approvalAmountCents: 0n,
        submittedAt: null,
        actualPurchaseBatchId: null,
        paidAmountCents: 0n,
        executedSupplierBalanceAmountCents: 0n,
        canceledAmountCents: 0n
      };
      expect(isUntouchedSpotPlaceholderPayment(placeholder)).toBe(true);
      expect(
        isUntouchedSpotPlaceholderPayment({
          ...placeholder,
          paymentType: "company_direct"
        })
      ).toBe(false);

      const spUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      const paymentUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const tx = {
        expenseClaimProcurementLink: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "l-1",
              procurementKind: "spot_material",
              generalProcurementId: null,
              spotProcurementId: "sp-v1",
              sortOrder: 1
            }
          ])
        },
        spotProcurement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "sp-v1",
              code: "LXCG-001",
              projectId: "p-1",
              currentVersionId: "sp-ver-1",
              status: "approved_in_progress",
              closedAt: null,
              abandonedAt: null,
              voidedAt: null
            }
          ]),
          updateMany: spUpdateMany
        },
        spotProcurementPayment: {
          findMany: jest.fn().mockResolvedValue([placeholder]),
          updateMany: paymentUpdateMany
        },
        spotProcurementReceipt: {
          findMany: jest.fn().mockResolvedValue([])
        }
      };

      const res = await autoCloseLinkedProcurementsOnApproval(
        tx as never,
        audit as never,
        {
          claimId: "claim-sp-1",
          claimCode: "BX-20261211-002",
          actorUserId: "leader-1",
          linkedProcurementKind: "spot_material"
        }
      );

      expect(res.closedIds).toEqual(["sp-v1"]);
      expect(res.invalidatedPlaceholderIds).toEqual(["pay-placeholder"]);
      expect(paymentUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "pay-placeholder", status: "draft", invalidatedAt: null },
          data: expect.objectContaining({
            status: "invalidated",
            invalidatedByUserId: "leader-1",
            invalidatedReason: expect.stringContaining("BX-20261211-002")
          })
        })
      );
      expect(spUpdateMany).toHaveBeenCalledTimes(1);

      // Active touched payment blocks closure with ConflictException
      tx.spotProcurementPayment.findMany.mockResolvedValue([
        { ...placeholder, settlementAmountCents: 1000n }
      ]);
      await expect(
        autoCloseLinkedProcurementsOnApproval(tx as never, audit as never, {
          claimId: "claim-sp-1",
          claimCode: "BX-20261211-002",
          actorUserId: "leader-1",
          linkedProcurementKind: "spot_material"
        })
      ).rejects.toThrow(ConflictException);
    });
  });
});
