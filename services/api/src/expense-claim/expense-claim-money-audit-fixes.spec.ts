import * as ExcelJS from "exceljs";
import { expenseClaimFundingDuty } from "./expense-claim-funding-duty";
import { loadLinkedProcurementsForClaims } from "./expense-claim-procurement-links";
import { ExpenseClaimService } from "./expense-claim.service";

describe("ExpenseClaim money audit fixes (refunds, legacy reject zeroing, exact BigInt spot estimate)", () => {
  it("reopens cashier funding duty remaining amount after a payment refund on non-loan claims", () => {
    // Fully funded (10000 === 10000) without refund => no remaining duty
    expect(
      expenseClaimFundingDuty(
        {
          claimType: "reimbursement",
          status: "partially_paid",
          requestedAmountCents: 10000n,
          companyPayableAmountCents: 10000n,
          fundedAmountCents: 10000n,
          refundedAmountCents: 0n
        },
        true
      )
    ).toBeNull();

    // After 2500 refund => netFunded = 7500, remaining = 2500 -> duty active!
    const duty = expenseClaimFundingDuty(
      {
        claimType: "reimbursement",
        status: "partially_paid",
        requestedAmountCents: 10000n,
        companyPayableAmountCents: 10000n,
        fundedAmountCents: 10000n,
        refundedAmountCents: 2500n
      },
      true
    );
    expect(duty).toMatchObject({
      duty: "payment",
      remaining: 2500n
    });
  });

  it("accounts for confirmed-execution refunds in expenseLedger export (settledAmountYuan & outstandingAmountYuan)", async () => {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1", projectId: null }])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_director" }])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "claim-refunded-1",
            code: "BX-REFUND-01",
            claimType: "reimbursement",
            incidentalExpenseCategory: null,
            loanFundingChannel: null,
            status: "partially_paid",
            projectId: "proj-1",
            companyEntityNameSnapshot: "甲公司",
            paymentSubject: "company",
            paymentSubjectNameSnapshot: "甲公司",
            applicantUserId: "u-emp",
            applicantNameSnapshot: "张三",
            handledByNameSnapshot: "张三",
            reason: "差旅费报销",
            payeeNameSnapshot: "张三",
            payeeAccountNameSnapshot: "张三",
            requestedAmountCents: 100000n,
            requestedAmountYuan: null,
            loanOffsetAmountCents: 10000n,
            companyPayableAmountCents: 90000n,
            fundedAmountCents: 90000n,
            createdAt: new Date("2026-12-01T00:00:00Z"),
            submittedAt: new Date("2026-12-01T01:00:00Z"),
            updatedAt: new Date("2026-12-02T00:00:00Z")
          }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", code: "XM-1", name: "测试项目" }])
      },
      expenseClaimLine: {
        findMany: jest.fn().mockResolvedValue([{ expenseClaimId: "claim-refunded-1", expenseCategory: "差旅费" }])
      },
      expenseClaimPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([{ id: "exec-1", expenseClaimId: "claim-refunded-1" }])
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([
          { expenseClaimPaymentExecutionId: "exec-1", amountCents: 20000n }
        ])
      },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const service = new ExpenseClaimService(
      prisma as never,
      {} as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      { visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]) } as never
    );

    const exported = await service.exportLedger("u-fd", {});
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.buffer as unknown as ArrayBuffer);
    const sheet = workbook.getWorksheet("费用与报销台账");
    expect(sheet).toBeDefined();

    let headerRowNumber = -1;
    let settledCol = -1;
    let outstandingCol = -1;
    sheet!.eachRow((row, rowNumber) => {
      row.eachCell((cell, colNumber) => {
        const text = String(cell.value ?? "").trim();
        if (text === "已付款/冲销（元）") {
          headerRowNumber = rowNumber;
          settledCol = colNumber;
        }
        if (text === "待付金额（元）") {
          outstandingCol = colNumber;
        }
      });
    });

    expect(headerRowNumber).toBeGreaterThan(0);
    const dataRow = sheet!.getRow(headerRowNumber + 1);
    // loanOffset (100) + netFunded (900 - 200 = 700) = 800
    expect(dataRow.getCell(settledCol).value).toBe(800);
    // companyPayable (900) - netFunded (700) = 200
    expect(dataRow.getCell(outstandingCol).value).toBe(200);
  });

  it("zeros loanOffsetAmountCents and companyPayableAmountCents on legacy non-parallel reject", async () => {
    const claimUpdate = jest.fn().mockResolvedValue({ id: "claim-legacy-1", status: "rejected" });
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: "claim-legacy-1",
            code: "BX-LEGACY-01",
            claimType: "reimbursement",
            status: "approval_pending",
            projectId: "proj-1",
            companyEntityId: "co-1",
            costBearingCompanySpecified: false,
            costBearingCompanyEntityId: null,
            applicantUserId: "u-emp",
            handledByUserId: "u-emp",
            factWitnessUserId: null,
            requestedAmountCents: 10000n,
            loanOffsetAmountCents: 3000n,
            companyPayableAmountCents: 7000n,
            fundedAmountCents: 0n,
            approvalInstanceId: "inst-legacy-1",
            generalProcurementId: null,
            spotProcurementId: null,
            actualPurchaseBatchId: null,
            linkedProcurementKind: null,
            approvedAt: null,
            voidedAt: null
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "inst-legacy-1",
            currentNodeIndex: 0,
            applicantUserId: "u-emp",
            // Legacy non-scope protocol node (no candidateUserIdsByRole / roleScopesByRole)
            frozenNodes: [
              {
                name: "项目经理审批",
                mode: "any",
                roleKeys: ["project_manager"],
                candidateUserIds: ["u-pm"],
                approvedRoleKeys: []
              }
            ]
          }
        ]),
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, name: "项目经理" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ projectId: "proj-1", positionKey: "project_manager" }])
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      expenseLoanOffsetReservation: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaimProcurementLink: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      expenseClaim: { update: claimUpdate },
      approvalInstance: { update: jest.fn().mockResolvedValue({ id: "inst-legacy-1", status: "rejected" }) },
      approvalActionLog: { create: jest.fn().mockResolvedValue({ id: "log-1" }) }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
    };
    const service = new ExpenseClaimService(
      prisma as never,
      {} as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never
    );

    const res = await service.review("claim-legacy-1", "u-pm", {
      decision: "reject",
      comment: "历史非并联驳回"
    });

    expect(res).toEqual({ id: "claim-legacy-1", status: "rejected" });
    expect(claimUpdate).toHaveBeenCalledWith({
      where: { id: "claim-legacy-1" },
      data: {
        status: "rejected",
        loanOffsetAmountCents: 0n,
        companyPayableAmountCents: 0n
      }
    });
  });

  it("formats spot_material totalAmountCents with exact BigInt precision (no Number float precision loss above MAX_SAFE_INTEGER)", async () => {
    // 9007199254740993 cents > Number.MAX_SAFE_INTEGER (9007199254740991)
    const hugeCents = 9007199254740993n;
    const db = {
      expenseClaimProcurementLink: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "link-1",
            expenseClaimId: "claim-1",
            procurementKind: "spot_material",
            generalProcurementId: null,
            spotProcurementId: "sp-huge-1",
            sortOrder: 0
          }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sp-huge-1",
            code: "LXCG-HUGE",
            projectId: "proj-1",
            applicantUserId: "u-1",
            handlerUserId: "u-1",
            status: "approved_in_progress",
            currentVersionId: "ver-huge-1"
          }
        ])
      },
      spotProcurementVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ver-huge-1",
            reason: "超大金额精度验证",
            estimatedTotalAmount: null,
            totalAmountCents: hugeCents,
            applicationNameSnapshot: "申请人",
            purchaserNameSnapshot: "经办人",
            requestProtocolVersion: 1
          }
        ])
      },
      spotProcurementAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-1", name: "经办人" }]) }
    };

    const result = await loadLinkedProcurementsForClaims(db as never, ["claim-1"]);
    const items = result.get("claim-1") ?? [];
    expect(items).toHaveLength(1);
    expect(items[0]!.estimatedAmount).toBe("90071992547409.93");
  });
});
