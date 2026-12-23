import {
  BadRequestException,
  ConflictException
} from "@nestjs/common";
import * as ExcelJS from "exceljs";
import * as approvalPdfRenderer from "../approval/approval-pdf-html-renderer";
import { GeneralProcurementService } from "../general-procurement/general-procurement.service";
import { ExpenseClaimService } from "./expense-claim.service";
import { renderExpenseClaimApprovalForm } from "./expense-claim-approval-form-renderer";
import {
  autoCloseLinkedProcurementsOnApproval,
  isUntouchedSpotPlaceholderPayment,
  MAX_MERGED_PROCUREMENT_LINKS,
  normalizeProcurementLinkInput,
  validateEligibleProcurementsForReimbursement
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
      expect(
        isUntouchedSpotPlaceholderPayment({
          ...placeholder,
          merchantNameSnapshot: "测试商户"
        })
      ).toBe(false);
      expect(
        isUntouchedSpotPlaceholderPayment({
          ...placeholder,
          lineCount: 1
        })
      ).toBe(false);
      expect(
        isUntouchedSpotPlaceholderPayment({
          ...placeholder,
          activeReservationCount: 1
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

      // Active touched payment no longer blocks closure (closing never locks cashier payment execution)
      tx.spotProcurementPayment.findMany.mockResolvedValue([
        { ...placeholder, settlementAmountCents: 1000n }
      ]);
      const resWithActivePayment = await autoCloseLinkedProcurementsOnApproval(
        tx as never,
        audit as never,
        {
          claimId: "claim-sp-1",
          claimCode: "BX-20261211-002",
          actorUserId: "leader-1",
          linkedProcurementKind: "spot_material"
        }
      );
      expect(resWithActivePayment.closedIds).toEqual(["sp-v1"]);
      expect(resWithActivePayment.invalidatedPlaceholderIds).toEqual([]);
    });

    it("rejects auto-closure when linked GP or SP is abandoned/voided/abnormally_terminated, and locks reviewed SP receipt", async () => {
      const gpTx = {
        expenseClaimProcurementLink: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "l-1",
              procurementKind: "general",
              generalProcurementId: "gp-void",
              spotProcurementId: null,
              sortOrder: 1
            }
          ])
        },
        generalProcurement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "gp-void",
              code: "ZHCG-VOID",
              projectId: "p-1",
              status: "voided",
              requestProtocolVersion: 2,
              closedAt: null
            }
          ])
        }
      };
      await expect(
        autoCloseLinkedProcurementsOnApproval(gpTx as never, undefined, {
          claimId: "claim-1",
          claimCode: "BX-1",
          actorUserId: "leader-1",
          linkedProcurementKind: "general"
        })
      ).rejects.toThrow(ConflictException);

      const receiptUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      const spTx = {
        expenseClaimProcurementLink: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "l-2",
              procurementKind: "spot_material",
              generalProcurementId: null,
              spotProcurementId: "sp-1",
              sortOrder: 1
            }
          ])
        },
        spotProcurement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "sp-1",
              code: "LXCG-001",
              projectId: "p-1",
              currentVersionId: "ver-1",
              status: "approved_in_progress",
              closedAt: null,
              abandonedAt: null,
              voidedAt: null
            }
          ]),
          updateMany: jest.fn().mockResolvedValue({ count: 1 })
        },
        spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementReceipt: {
          findMany: jest.fn().mockResolvedValue([
            { id: "rec-1", procurementId: "sp-1", status: "reviewed", lockedAt: null }
          ]),
          updateMany: receiptUpdateMany
        }
      };
      await autoCloseLinkedProcurementsOnApproval(spTx as never, undefined, {
        claimId: "claim-2",
        claimCode: "BX-2",
        actorUserId: "leader-1",
        linkedProcurementKind: "spot_material"
      });
      expect(receiptUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "rec-1", status: "reviewed", lockedAt: null },
          data: expect.objectContaining({ status: "locked" })
        })
      );

      spTx.spotProcurement.findMany.mockResolvedValue([
        {
          id: "sp-1",
          code: "LXCG-001",
          projectId: "p-1",
          currentVersionId: "ver-1",
          status: "abnormally_terminated",
          closedAt: null,
          abandonedAt: null,
          voidedAt: null
        }
      ]);
      await expect(
        autoCloseLinkedProcurementsOnApproval(spTx as never, undefined, {
          claimId: "claim-2",
          claimCode: "BX-2",
          actorUserId: "leader-1",
          linkedProcurementKind: "spot_material"
        })
      ).rejects.toThrow(ConflictException);
    });
  });

  describe("validateEligibleProcurementsForReimbursement", () => {
    it("enforces same-project/company-daily constraints and bidirectional direct-payment mutex", async () => {
      const gpTx = {
        generalProcurement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "gp-1",
              code: "ZHCG-1",
              scope: "project",
              projectId: "p-1",
              companyEntityId: "c-1",
              status: "approved_pending_procurement",
              requestProtocolVersion: 2
            },
            {
              id: "gp-2",
              code: "ZHCG-2",
              scope: "project",
              projectId: "p-2",
              companyEntityId: "c-1",
              status: "approved_pending_procurement",
              requestProtocolVersion: 2
            }
          ])
        },
        actualPurchaseBatch: { findFirst: jest.fn().mockResolvedValue(null) },
        expenseClaim: { findFirst: jest.fn().mockResolvedValue(null) },
        expenseClaimProcurementLink: { findFirst: jest.fn().mockResolvedValue(null) }
      };

      await expect(
        validateEligibleProcurementsForReimbursement(gpTx as never, {
          kind: "general",
          procurementIds: ["gp-1", "gp-2"],
          expectedProjectId: "p-1",
          allowSameScopeCompanyDaily: true
        })
      ).rejects.toThrow(BadRequestException);

      // Mixing company_daily GP with project claim fails
      gpTx.generalProcurement.findMany.mockResolvedValue([
        {
          id: "gp-daily",
          code: "ZHCG-D1",
          scope: "company_daily",
          projectId: null,
          companyEntityId: "c-1",
          status: "approved_pending_procurement",
          requestProtocolVersion: 2
        }
      ]);
      await expect(
        validateEligibleProcurementsForReimbursement(gpTx as never, {
          kind: "general",
          procurementIds: ["gp-daily"],
          expectedProjectId: "p-1",
          allowSameScopeCompanyDaily: true
        })
      ).rejects.toThrow(BadRequestException);

      // Owner Decision C: active direct payment (incidental_expense) no longer mutually excludes reimbursement
      gpTx.generalProcurement.findMany.mockResolvedValue([
        {
          id: "gp-1",
          code: "ZHCG-1",
          scope: "project",
          projectId: "p-1",
          companyEntityId: "c-1",
          status: "approved_pending_procurement",
          requestProtocolVersion: 2
        }
      ]);
      gpTx.expenseClaim.findFirst.mockResolvedValue({
        code: "LXFY-001",
        generalProcurementId: "gp-1"
      });
      await expect(
        validateEligibleProcurementsForReimbursement(gpTx as never, {
          kind: "general",
          procurementIds: ["gp-1"],
          expectedProjectId: "p-1",
          allowSameScopeCompanyDaily: true
        })
      ).resolves.toEqual({ resolvedProjectId: "p-1", resolvedCompanyEntityId: "c-1" });

      // SP direct payment (non-placeholder) blocks reimbursement while untouched placeholder is exempt
      const spTx = {
        spotProcurement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "sp-1",
              code: "LXCG-1",
              projectId: "p-1",
              status: "approved_in_progress",
              currentVersionId: "ver-1",
              closedAt: null,
              abandonedAt: null,
              voidedAt: null
            }
          ])
        },
        spotProcurementVersion: {
          findMany: jest.fn().mockResolvedValue([{ id: "ver-1", requestProtocolVersion: 1 }])
        },
        actualPurchaseBatch: { findFirst: jest.fn().mockResolvedValue(null) },
        expenseClaim: { findFirst: jest.fn().mockResolvedValue(null) },
        expenseClaimProcurementLink: { findFirst: jest.fn().mockResolvedValue(null) },
        spotProcurementPayment: {
          findMany: jest.fn().mockResolvedValue([
            {
              procurementId: "sp-1",
              code: "LXCG-1-P1",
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
            }
          ])
        }
      };

      await expect(
        validateEligibleProcurementsForReimbursement(spTx as never, {
          kind: "spot_material",
          procurementIds: ["sp-1"],
          expectedProjectId: "p-1"
        })
      ).resolves.toEqual({ resolvedProjectId: "p-1", resolvedCompanyEntityId: null });

      spTx.spotProcurementPayment.findMany.mockResolvedValue([
        {
          procurementId: "sp-1",
          code: "LXCG-1-P1",
          status: "draft",
          draftOrigin: "auto_after_procurement_approval",
          paymentType: "company_direct",
          payeeNameSnapshot: "供应商",
          settlementAmountCents: 1000n,
          companyPaymentAmountCents: 1000n,
          supplierBalanceAmountCents: 0n,
          approvalAmountCents: 0n,
          submittedAt: null,
          actualPurchaseBatchId: null,
          paidAmountCents: 0n,
          executedSupplierBalanceAmountCents: 0n,
          canceledAmountCents: 0n
        }
      ]);
      await expect(
        validateEligibleProcurementsForReimbursement(spTx as never, {
          kind: "spot_material",
          procurementIds: ["sp-1"],
          expectedProjectId: "p-1"
        })
      ).resolves.toEqual({ resolvedProjectId: "p-1", resolvedCompanyEntityId: null });

      // Pending revision on SpotProcurementVersion blocks reimbursement with 409 ConflictException
      const spRevisionTx = {
        ...spTx,
        spotProcurementVersion: {
          findMany: jest.fn().mockResolvedValue([{ id: "ver-1", requestProtocolVersion: 2, status: "approved" }]),
          findFirst: jest.fn().mockResolvedValue({ procurementId: "sp-1" })
        },
        spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementReceipt: { findFirst: jest.fn().mockResolvedValue(null) }
      };
      await expect(
        validateEligibleProcurementsForReimbursement(spRevisionTx as never, {
          kind: "spot_material",
          procurementIds: ["sp-1"],
          expectedProjectId: "p-1"
        })
      ).rejects.toThrow(ConflictException);

      // Active/confirmed SpotProcurementReceipt blocks reimbursement with 409 ConflictException
      const spReceiptTx = {
        ...spTx,
        spotProcurementVersion: {
          findMany: jest.fn().mockResolvedValue([{ id: "ver-1", requestProtocolVersion: 2, status: "approved" }]),
          findFirst: jest.fn().mockResolvedValue(null)
        },
        spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementReceipt: { findFirst: jest.fn().mockResolvedValue({ procurementId: "sp-1" }) }
      };
      await expect(
        validateEligibleProcurementsForReimbursement(spReceiptTx as never, {
          kind: "spot_material",
          procurementIds: ["sp-1"],
          expectedProjectId: "p-1"
        })
      ).rejects.toThrow(ConflictException);
    });
  });

  describe("GeneralProcurementService.exportLedger anti-double-count", () => {
    it("exports non-numeric merged reimbursement label and anti-double-count footer note", async () => {
      const now = new Date("2026-12-11T00:00:00.000Z");
      const gpRows = [
        {
          id: "gp-1",
          code: "ZHCG-20261211-001",
          scope: "project",
          projectId: "p-1",
          companyEntityId: "c-1",
          companyNameSnapshot: "一公司",
          applicantUserId: "u-1",
          applicantNameSnapshot: "张三",
          category: "office_supplies",
          reason: "打印纸",
          requestProtocolVersion: 2,
          estimatedAmount: "100.0000",
          requestedAmountCents: null,
          status: "closed",
          revision: 2,
          createdAt: now,
          updatedAt: now
        },
        {
          id: "gp-2",
          code: "ZHCG-20261211-002",
          scope: "project",
          projectId: "p-1",
          companyEntityId: "c-1",
          companyNameSnapshot: "一公司",
          applicantUserId: "u-1",
          applicantNameSnapshot: "张三",
          category: "office_supplies",
          reason: "硒鼓",
          requestProtocolVersion: 2,
          estimatedAmount: "150.0000",
          requestedAmountCents: null,
          status: "closed",
          revision: 2,
          createdAt: now,
          updatedAt: now
        }
      ];
      const prisma = {
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1", projectId: null }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "comprehensive_director" }]) },
        project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "测试项目" }]) },
        generalProcurement: { findMany: jest.fn().mockResolvedValue(gpRows) },
        actualPurchaseBatch: { findMany: jest.fn().mockResolvedValue([]) },
        expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
        expenseClaimProcurementLink: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce([
              {
                generalProcurementId: "gp-1",
                expenseClaimId: "claim-merged",
                expenseClaim: {
                  id: "claim-merged",
                  code: "BX-20261211-001",
                  claimType: "reimbursement",
                  status: "approved_pending_payment",
                  payeeNameSnapshot: "张三",
                  applicantNameSnapshot: "张三",
                  requestedAmountCents: 25000n,
                  fundedAmountCents: 0n
                }
              },
              {
                generalProcurementId: "gp-2",
                expenseClaimId: "claim-merged",
                expenseClaim: {
                  id: "claim-merged",
                  code: "BX-20261211-001",
                  claimType: "reimbursement",
                  status: "approved_pending_payment",
                  payeeNameSnapshot: "张三",
                  applicantNameSnapshot: "张三",
                  requestedAmountCents: 25000n,
                  fundedAmountCents: 0n
                }
              }
            ])
            .mockResolvedValueOnce([
              { expenseClaimId: "claim-merged" },
              { expenseClaimId: "claim-merged" }
            ])
        },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const downloadAnomalyMonitor = {
        recordDownloadAndInspect: jest.fn().mockResolvedValue({
          alerted: false,
          suppressedByCooldown: false,
          windowFileCount: 1,
          windowTotalBytes: 1000,
          channelsNotified: []
        })
      };
      const svc = new GeneralProcurementService(
        prisma as never,
        { visibleProjectIds: jest.fn() } as never,
        {} as never,
        audit as never,
        {} as never,
        {} as never,
        {} as never,
        downloadAnomalyMonitor as never
      );

      const exported = await svc.exportLedger("actor-1", {});
      expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
        actorUserId: "actor-1",
        fileCount: 1,
        totalBytes: exported.buffer.length,
        source: "ledger_export",
        targetLabel: "综合采购台账（2 行）"
      });
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(exported.buffer as unknown as ExcelJS.Buffer);
      const sheet = workbook.getWorksheet("综合采购台账");
      expect(sheet).toBeDefined();
      const texts: string[] = [];
      sheet!.eachRow((row) => {
        row.eachCell((cell) => {
          if (cell.value != null) texts.push(String(cell.value));
        });
      });
      expect(texts.some((t) => t.includes("合并报销（共2单合计¥250.00，单号BX-20261211-001）"))).toBe(true);
      expect(texts.some((t) => t.includes("不含待确定金额及合并报销整单金额"))).toBe(true);
    });
  });

  describe("ExpenseClaimService.editReturnedDraft non-reimbursement guard", () => {
    it("rejects linking procurements on returned incidental_expense or loan drafts with BadRequestException (400)", async () => {
      const updatedAt = new Date("2026-12-10T08:00:00.000Z");
      const makeService = (claimType: "incidental_expense" | "loan") => {
        const tx = {
          expenseClaim: {
            findUnique: jest.fn().mockResolvedValue({
              id: "claim-1",
              claimType,
              generalProcurementId: null,
              spotProcurementId: null,
              linkedProcurementKind: null,
              actualPurchaseBatchId: null,
              handledByUserId: "user-1",
              applicantUserId: "user-1",
              status: "returned",
              updatedAt
            })
          },
          expenseClaimProcurementLink: {
            findMany: jest.fn().mockResolvedValue([])
          },
          $queryRaw: jest.fn().mockResolvedValue([{ isActive: true }])
        };
        const prisma = {
          $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) =>
            cb(tx)
          )
        };
        return new ExpenseClaimService(
          prisma as never,
          {} as never,
          { record: jest.fn() } as never
        );
      };

      const incidentalSvc = makeService("incidental_expense");
      await expect(
        incidentalSvc.editReturnedDraft("claim-1", "user-1", {
          expectedUpdatedAt: updatedAt.toISOString(),
          reason: "修改零星费用",
          requestedAmountCents: "10000",
          generalProcurementId: "gp-1"
        })
      ).rejects.toThrow(new BadRequestException("只有费用报销可以关联采购申请"));

      await expect(
        incidentalSvc.editReturnedDraft("claim-1", "user-1", {
          expectedUpdatedAt: updatedAt.toISOString(),
          reason: "修改零星费用",
          requestedAmountCents: "10000",
          generalProcurementIds: ["gp-1"]
        })
      ).rejects.toThrow(new BadRequestException("只有费用报销可以关联采购申请"));

      const loanSvc = makeService("loan");
      await expect(
        loanSvc.editReturnedDraft("claim-1", "user-1", {
          expectedUpdatedAt: updatedAt.toISOString(),
          reason: "修改员工借款",
          requestedAmountCents: "10000",
          spotProcurementId: "sp-1"
        })
      ).rejects.toThrow(new BadRequestException("只有费用报销可以关联采购申请"));
    });

    it("editReturnedDraft allows cross-kind procurement switching (general <-> spot_material) in safe 3-phase order", async () => {
      const updatedAt = new Date("2026-12-10T01:00:00Z");
      const gpId = "11111111-1111-4111-8111-111111111111";
      const spId = "22222222-2222-4222-8222-222222222222";
      const events: string[] = [];
      const tx = {
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue({
            id: "claim-1",
            code: "BX-1",
            claimType: "reimbursement",
            status: "draft",
            projectId: "proj-1",
            companyEntityId: "company-1",
            handledByUserId: "user-1",
            applicantUserId: "user-1",
            linkedProcurementKind: "general",
            generalProcurementId: null,
            spotProcurementId: null,
            actualPurchaseBatchId: null,
            costBearingCompanySpecified: false,
            costBearingCompanyEntityId: null,
            requestedAmountCents: 10000n,
            loanOffsetAmountCents: 0n,
            fundedAmountCents: 0n,
            updatedAt,
            voidedAt: null
          }),
          update: jest.fn().mockImplementation(async () => {
            events.push("update_claim");
            return {
              id: "claim-1",
              code: "BX-1",
              claimType: "reimbursement",
              status: "draft",
              updatedAt: new Date("2026-12-10T01:00:01Z"),
              requestedAmountCents: 10000n,
              requestedAmountYuan: null
            };
          })
        },
        expenseClaimProcurementLink: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "lnk-1",
              procurementKind: "general",
              generalProcurementId: gpId,
              spotProcurementId: null,
              sortOrder: 1
            }
          ]),
          updateMany: jest.fn().mockImplementation(async () => {
            events.push("release_old_links");
            return { count: 1 };
          }),
          createMany: jest.fn().mockImplementation(async () => {
            events.push("insert_new_links");
            return { count: 1 };
          })
        },
        spotProcurement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: spId,
              code: "LX-1",
              projectId: "proj-1",
              status: "approved_in_progress",
              currentVersionId: "ver-1",
              closedAt: null,
              abandonedAt: null,
              voidedAt: null
            }
          ])
        },
        spotProcurementVersion: {
          findMany: jest.fn().mockResolvedValue([
            { id: "ver-1", requestProtocolVersion: 2, status: "approved" }
          ]),
          findFirst: jest.fn().mockResolvedValue(null)
        },
        spotProcurementReceipt: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        actualPurchaseBatch: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        auditLog: {
          findMany: jest.fn().mockResolvedValue([])
        },
        $queryRaw: jest.fn().mockResolvedValue([{ isActive: true }])
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const svc = new ExpenseClaimService(prisma as never, {} as never, { record: jest.fn() } as never);
      const res = await svc.editReturnedDraft("claim-1", "user-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        reason: "跨类型切换为零星材料采购",
        spotProcurementIds: [spId]
      });
      expect(res.status).toBe("draft");
      expect(events).toEqual(["release_old_links", "update_claim", "insert_new_links"]);
      expect(tx.expenseClaim.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ linkedProcurementKind: "spot_material" })
        })
      );
    });

    it("autoCloseLinkedProcurementsOnApproval skips already-closed GP V2 and SP and emits spec audit action names", async () => {
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const gpTx = {
        expenseClaimProcurementLink: {
          findMany: jest.fn().mockResolvedValue([
            { id: "l1", kind: "general", generalProcurementId: "gp-closed", spotProcurementId: null },
            { id: "l2", kind: "general", generalProcurementId: "gp-open", spotProcurementId: null }
          ])
        },
        generalProcurement: {
          findMany: jest.fn().mockResolvedValue([
            { id: "gp-closed", code: "CG-1", projectId: "p-1", status: "closed", requestProtocolVersion: 2 },
            { id: "gp-open", code: "CG-2", projectId: "p-1", status: "approved_pending_procurement", requestProtocolVersion: 2 }
          ]),
          update: jest.fn().mockResolvedValue({})
        }
      };
      const gpRes = await autoCloseLinkedProcurementsOnApproval(
        gpTx as never,
        audit as never,
        {
          claimId: "claim-1",
          claimCode: "BX-1",
          linkedProcurementKind: "general",
          actorUserId: "approver-1"
        }
      );
      expect(gpRes.alreadyClosedIds).toEqual(["gp-closed"]);
      expect(gpRes.closedIds).toEqual(["gp-open"]);
      expect(audit.record).toHaveBeenCalledWith(
        gpTx,
        expect.objectContaining({
          action: "general_procurement.close",
          metadata: expect.objectContaining({ trigger: "expense_claim.approval.auto_close" })
        })
      );

      audit.record.mockClear();
      const spTx = {
        expenseClaimProcurementLink: {
          findMany: jest.fn().mockResolvedValue([
            { id: "s1", kind: "spot_material", generalProcurementId: null, spotProcurementId: "sp-closed" }
          ])
        },
        spotProcurement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "sp-closed",
              code: "LX-1",
              projectId: "p-1",
              currentVersionId: "v-1",
              status: "closed",
              closedAt: new Date("2026-12-09T00:00:00Z"),
              abandonedAt: null,
              voidedAt: null
            }
          ]),
          updateMany: jest.fn()
        },
        spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
        spotProcurementReceipt: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const spRes = await autoCloseLinkedProcurementsOnApproval(
        spTx as never,
        audit as never,
        {
          claimId: "claim-2",
          claimCode: "BX-2",
          linkedProcurementKind: "spot_material",
          actorUserId: "approver-1"
        }
      );
      expect(spRes.alreadyClosedIds).toEqual(["sp-closed"]);
      expect(spRes.closedIds).toEqual([]);
      expect(spTx.spotProcurement.updateMany).not.toHaveBeenCalled();
    });
  });
});
