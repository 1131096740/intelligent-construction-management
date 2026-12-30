jest.mock("../contract-ledger/contract-proxy-capacity", () => ({ contractProxyPaid: jest.fn().mockResolvedValue(0n), contractProxyPaidForContract: jest.fn().mockResolvedValue(0n) }));
import { NotFoundException } from "@nestjs/common";
import * as ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import { PaymentReadService } from "./payment-read.service";

function withSignedAgreementLookup(prisma: object, explicitDetailProjection = false): never {
  const fixture = prisma as {
    $queryRaw?: (query: unknown, ...args: unknown[]) => unknown;
    paymentExecution?: { findMany(args: object): Promise<object[]> };
    financeRecord?: { findMany(args: object): Promise<object[]> };
    paymentExecutionAllocation?: { findMany(args: object): Promise<object[]> };
    pdfDocument?: { findMany(args: object): Promise<object[]> };
    businessEntrySubmissionSnapshot?: { findMany(args: object): Promise<object[]> };
  };
  return {
    ...prisma,
    async $queryRaw(query: unknown, ...args: unknown[]) {
      if (!explicitDetailProjection && Array.isArray(query) && query.join("").includes("jg_read_payment_detail_activity_v1")) {
        const where = { paymentRequestId: args[0] };
        const [executions, finance] = await Promise.all([
          fixture.paymentExecution?.findMany({ where, orderBy: { paidAt: "desc" } }) ?? [],
          fixture.financeRecord?.findMany({ where }) ?? []
        ]);
        return [
          ...executions.map(row => ({ kind: "execution", ...row })),
          ...finance.map(row => ({ kind: "finance", ...row }))
        ];
      }
      if (!explicitDetailProjection && Array.isArray(query)) {
        const sql = query.join("");
        if (sql.includes("jg_read_payment_detail_allocations_v1")) return fixture.paymentExecutionAllocation?.findMany({
          where: { paymentRequestId: args[0] }, orderBy: [{ createdAt: "asc" }, { allocationOrder: "asc" }]
        }) ?? [];
        if (sql.includes("jg_read_payment_detail_pdf_v1")) return fixture.pdfDocument?.findMany({
          where: { businessType: "payment_request", businessId: args[0] }, orderBy: { createdAt: "desc" }
        }) ?? [];
        if (sql.includes("jg_read_payment_detail_snapshots_v1")) {
          const finance = Boolean(args[3]);
          return fixture.businessEntrySubmissionSnapshot?.findMany({
            where: finance
              ? { projectId: args[1], sceneKey: "payment_finance_record", entityType: "finance_record" }
              : { projectId: args[1], sceneKey: { in: ["payment_request", "payment_approval_amount"] },
                  entityType: "payment_request", entityId: args[0] },
            orderBy: [{ frozenAt: "asc" }, { id: "asc" }]
          }) ?? [];
        }
      }
      return fixture.$queryRaw?.(query, ...args) ?? [];
    }
  } as never;
}

describe("PaymentReadService", () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date("2026-07-08T00:00:00.000Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("builds payment ledger rows and summary from persisted requests and executions", async () => {
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "payment-1",
            projectId: "project-1",
            contractId: "contract-1",
            settlementId: "settlement-1",
            code: "FK-2026-011",
            status: "approved_pending_payment",
            requestedAmountCents: 49300000n,
            approvedAmountCents: 49300000n,
            paidAmountCents: 0n,
            updatedAt: new Date("2026-06-30T10:00:00.000Z")
          },
          {
            id: "payment-2",
            projectId: "project-1",
            contractId: "contract-1",
            settlementId: "settlement-2",
            code: "FK-2026-012",
            status: "paid",
            requestedAmountCents: 20000000n,
            approvedAmountCents: 20000000n,
            paidAmountCents: 0n,
            updatedAt: new Date("2026-07-01T10:00:00.000Z")
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            code: "JS-2026-031"
          },
          {
            id: "settlement-2",
            code: "JS-2026-032"
          }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "project-1",
            name: "总部综合楼"
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "contract-1", code: "HT-2026-001", name: "材料采购合同" }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentRequestId: "payment-2",
            amountCents: 20000000n
          }
        ])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const ledger = await service.listRecent(20);

    expect(prisma.paymentRequest.findMany).toHaveBeenCalledWith({
      take: 20,
      orderBy: { createdAt: "desc" }
    });
    expect(ledger.rows[0]).toMatchObject({
      id: "FK-2026-011",
      paymentNo: "FK-2026-011",
      settlementNo: "JS-2026-031",
      contractNo: "HT-2026-001 · 材料采购合同",
      project: "总部综合楼",
      requestedAmount: "¥493,000.00",
      approvalStatus: "已通过",
      paymentStatus: "已批待付",
      currentNode: "出纳付款登记",
      ownerDepartment: "出纳/财务",
      pendingOwner: "出纳/财务",
      stalledFor: "7天",
      returnReason: "-",
      nextAction: "出纳付款登记"
    });
    expect(ledger.rows[1]).toMatchObject({
      paymentNo: "FK-2026-012",
      paymentStatus: "已付款",
      currentNode: "财务入账"
    });
    expect(ledger.summary).toEqual({
      total: 2,
      pendingApproval: 0,
      orSign: 0,
      pendingPayment: 1,
      paid: 1
    });
  });

  it("aligns listRecent summary.pendingPayment with listLedger statistics.pendingPayment (excludes partially_paid)", async () => {
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "payment-part",
            projectId: "project-1",
            contractId: "contract-1",
            settlementId: "settlement-1",
            code: "FK-2026-006",
            status: "partially_paid",
            requestedAmountCents: 25600000n,
            approvedAmountCents: 25600000n,
            paidAmountCents: 12800000n,
            remainingWithdrawnCents: null,
            updatedAt: new Date("2026-07-01T10:00:00.000Z")
          },
          {
            id: "payment-approved",
            projectId: "project-1",
            contractId: "contract-1",
            settlementId: "settlement-1",
            code: "FK-2026-007",
            status: "approved_pending_payment",
            requestedAmountCents: 10000000n,
            approvedAmountCents: 10000000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null,
            updatedAt: new Date("2026-07-01T11:00:00.000Z")
          },
          {
            id: "payment-withdrawn-rem",
            projectId: "project-1",
            contractId: "contract-1",
            settlementId: "settlement-1",
            code: "FK-2026-008",
            status: "approved_pending_payment",
            requestedAmountCents: 10000000n,
            approvedAmountCents: 10000000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: 10000000n,
            updatedAt: new Date("2026-07-01T12:00:00.000Z")
          }
        ])
      },
      settlement: { findMany: jest.fn().mockResolvedValue([{ id: "settlement-1", code: "JS-2026-018" }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "示范项目" }]) },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "contract-1", code: "HT-2026-001", name: "钢材采购合同" }]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([{ paymentRequestId: "payment-part", amountCents: 12800000n }]) }
    };
    const service = new PaymentReadService(
      withSignedAgreementLookup(prisma),
      { effectiveRoleKeys: async () => ["finance_staff"] } as never
    );
    const recent = await service.listRecent(20);
    const ledger = await service.listLedger({ view: "formal_ledger" }, undefined, "actor-1");
    expect(recent.summary.pendingPayment).toBe(1);
    expect(ledger.statistics.pendingPayment).toBe(1);
    expect(recent.summary.pendingPayment).toBe(ledger.statistics.pendingPayment);
  });

  it("unions activated historical takeover payments into the formal payment ledger", async () => {
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "takeover-1",
            projectId: "project-1",
            contractId: "contract-1",
            historicalInitialSettlementId: "settlement-opening-1",
            activatedAt: new Date("2026-07-01T09:00:00.000Z")
          }
        ])
      },
      contractTakeoverHistoricalPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "historical-payment-1",
            takeoverId: "takeover-1",
            rowKey: "row-1",
            sequenceNo: 1,
            amountCents: 700_00n,
            paidAt: new Date("2026-05-20T00:00:00.000Z"),
            status: "activated",
            activatedAt: new Date("2026-07-01T09:00:00.000Z"),
            updatedAt: new Date("2026-07-01T09:00:00.000Z")
          }
        ])
      },
      contractTakeoverHistoricalPaymentVoucher: {
        findMany: jest.fn().mockResolvedValue([
          {
            historicalPaymentId: "historical-payment-1",
            fileId: "voucher-file-1",
            displayOrder: 1
          },
          {
            historicalPaymentId: "historical-payment-1",
            fileId: "voucher-file-2",
            displayOrder: 2
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-opening-1",
            code: "HT-OPEN-takeover-1"
          }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-1", name: "总部综合楼" }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "contract-1", code: "HT-HIS-001", name: "历史采购合同" }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), {effectiveRoleKeys: async () => ["finance_staff"]} as never);

    const ledger = await service.listLedger(
      { view: "formal_ledger", page: 1, pageSize: 20 },
      ["project-1"],
      "finance-user"
    );

    expect(
      prisma.contractTakeover.findMany
    ).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        projectId: { in: ["project-1"] },
        activatedAt: { not: null }
      }
    }));
    expect(ledger.rows).toEqual([
      expect.objectContaining({
        id: "historical-payment-1",
        paymentNo: "历史实付-1",
        contractNo: "HT-HIS-001 · 历史采购合同",
        settlementNo: "HT-OPEN-takeover-1",
        project: "总部综合楼",
        requestedAmountCents: "70000",
        paidAmountCents: "70000",
        approvalStatus: "无需审批",
        paymentStatus: "已付款",
        sourceType: "historical_takeover",
        sourceLabel: "历史接管",
        natureLabel: "已发生实付，不重新审批",
        voucherFileIds: ["voucher-file-1", "voucher-file-2"],
        ledgerView: "formal_ledger",
        availableActions: []
      })
    ]);
    expect(ledger.statistics).toMatchObject({
      formalRequestedAmountCents: "70000",
      formalPaidAmountCents: "70000",
      pendingApproval: 0,
      pendingPayment: 0,
      paid: 1
    });
  });

  it("filters payment ledger by visible projects", async () => {
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findMany: jest.fn()
      },
      project: {
        findMany: jest.fn()
      },
      contract: {
        findMany: jest.fn()
      },
      paymentExecution: {
        findMany: jest.fn()
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    await service.listRecent(20, ["project-1"]);

    expect(prisma.paymentRequest.findMany).toHaveBeenCalledWith({
      where: { projectId: { in: ["project-1"] } },
      take: 20,
      orderBy: { createdAt: "desc" }
    });
  });

  it("projects returned drafts separately from approval work and abandoned requests as ended", async () => {
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "payment-returned",
            projectId: "project-1",
            contractId: "contract-1",
            settlementId: "settlement-1",
            code: "FK-RETURNED",
            status: "draft",
            requestedAmountCents: 10_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n,
            updatedAt: new Date("2026-07-19T10:00:00.000Z")
          },
          {
            id: "payment-abandoned",
            projectId: "project-1",
            contractId: "contract-1",
            settlementId: "settlement-1",
            code: "FK-ABANDONED",
            status: "abandoned",
            requestedAmountCents: 20_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n,
            updatedAt: new Date("2026-07-19T11:00:00.000Z")
          }
        ])
      },
      settlement: { findMany: jest.fn().mockResolvedValue([{ id: "settlement-1", code: "JS-1" }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "项目一" }]) },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "contract-1", code: "HT-1", name: "合同一" }]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "approval-returned",
            businessId: "payment-returned",
            status: "returned_to_applicant",
            applicantUserId: "applicant-1",
            createdAt: new Date("2026-07-19T09:00:00.000Z")
          }
        ])
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([{ approvalInstanceId: "approval-returned", action: "return_to_applicant", actorUserId: "reviewer" }])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), {effectiveRoleKeys: async () => ["finance_staff"]} as never);

    const ledger = await service.listRecent(20);

    expect(ledger.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        paymentNo: "FK-RETURNED",
        lifecycleKind: "approval_draft",
        ledgerView: "returned_for_revision",
        approvalStatus: "退回待修改",
        currentNode: "补充付款申请或放弃申请",
        pendingOwner: "申请人",
        returnReason: "审批退回待修改，查看审批历史"
      }),
      expect.objectContaining({
        paymentNo: "FK-ABANDONED",
        ledgerView: "ended"
      })
    ]));
    expect(ledger.summary.pendingApproval).toBe(0);

    const returnedPage = await service.listLedger(
      { view: "returned_for_revision", page: 1, pageSize: 10 },
      ["project-1"],
      "applicant-1"
    );
    expect(returnedPage).toMatchObject({
      hasPersistentDraft: false,
      view: "returned_for_revision",
      pagination: { page: 1, pageSize: 10, total: 1, totalPages: 1 },
      viewCounts: {
        formal_ledger: 0,
        my_drafts: 0,
        returned_for_revision: 1,
        ended: 1
      },
      statistics: {
        formalRequestedAmountCents: "0",
        formalPaidAmountCents: "0"
      }
    });
    expect(returnedPage.rows[0]).toMatchObject({
      paymentNo: "FK-RETURNED",
      lifecycleUpdatedAt: "2026-07-19T10:00:00.000Z",
      availableActions: ["abandon_application"]
    });

    const observerPage = await service.listLedger(
      { view: "returned_for_revision" },
      ["project-1"],
      "observer-1"
    );
    expect(observerPage.rows).toEqual([]);
    expect(observerPage.viewCounts.returned_for_revision).toBe(0);
  });

  it.each([
    ["applicant-1", true],
    ["other-user", false]
  ] as const)(
    "exposes payment abandonment on returned detail only to the current applicant %s",
    async (actorUserId, expected) => {
      const returnedApproval = {
        id: "approval-returned",
        status: "returned_to_applicant",
        applicantUserId: "applicant-1",
        frozenNodes: [],
        currentNodeIndex: 0
      };
      const prisma = {
        $queryRaw: async () => actorUserId === "applicant-1" ? [{id:"approval-returned"}] : [],
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "payment-returned",
            projectId: "project-1",
            contractId: "contract-1",
            settlementId: "settlement-1",
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-version-1",
            paymentTermsStageId: null,
            sourceType: "settlement",
            code: "FK-RETURNED",
            status: "draft",
            requestedAmountCents: 10_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n,
            updatedAt: new Date("2026-07-19T10:00:00.000Z")
          })
        },
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "settlement-1",
            code: "JS-1",
            periodLabel: "本期",
            status: "effective"
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({ id: "contract-version-1", versionNo: 1 })
        },
        paymentTermsVersion: {
          findUnique: jest.fn().mockResolvedValue({ id: "terms-version-1", versionNo: 1 })
        },
        paymentTermsStage: { findFirst: jest.fn().mockResolvedValue(null) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        financeRecord: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: {
          findFirst: jest.fn().mockImplementation(({ where }: { where: { status?: string } }) =>
            where.status === "in_progress" ? null : returnedApproval
          )
        },
        approvalActionLog: {
          findFirst: jest.fn().mockResolvedValue({ id: "return-action-1" }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "return-action-1",
              action: "return_to_applicant",
              actorUserId: "reviewer-1",
              comment: "补充付款依据",
              metadata: null,
              approvedRoleKey: "finance_director",
              representedUserId: "reviewer-1",
              createdAt: new Date("2026-07-19T09:00:00.000Z")
            }
          ])
        },
        user: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const projectVisibility = {
        effectiveRoleKeys: jest.fn().mockResolvedValue([])
      };
      const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);

      if (actorUserId !== "applicant-1") {
        await expect(service.getDetail("payment-returned", undefined, actorUserId)).rejects.toThrow("未找到付款申请");
        return;
      }
      const detail = await service.getDetail("payment-returned", undefined, actorUserId);

      expect(detail.availableActions.some((action) => action.key === "abandon_application"))
        .toBe(expected);
      expect(detail).toMatchObject({
        lifecycleKind: "approval_draft",
        ledgerView: "returned_for_revision",
        nextStep: "补充付款申请或放弃申请",
        currentOwner: "申请人",
        returnReason: "审批退回待修改，查看审批历史",
        lifecycleUpdatedAt: "2026-07-19T10:00:00.000Z"
      });
      expect(detail.meta).toContainEqual(
        expect.objectContaining({ label: "审批状态", value: "退回待修改" })
      );
      expect(detail.meta).toContainEqual(
        expect.objectContaining({ label: "下一步动作", value: "补充付款申请或放弃申请" })
      );
    }
  );

  it("does not expose internal payment approval status values in read model labels", () => {
    const service = new PaymentReadService({} as never);
    const approvalStatusView = (
      service as unknown as { approvalStatusView(status: string): { label: string } }
    ).approvalStatusView;

    expect(approvalStatusView.call(service, "internal_status").label).toBe(
      "付款审批状态未读取"
    );
    expect(approvalStatusView.call(service, "approval_rejected").label).toBe("已退回");
    expect(approvalStatusView.call(service, "rejected").label).toBe("已退回");
  });

  it("builds payment ledger rows for contract advance requests without settlement", async () => {
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "payment-advance-1",
            projectId: "project-1",
            contractId: "contract-advance-1",
            settlementId: null,
            sourceType: "contract_advance",
            code: "FK-YF-2026-001",
            status: "approval_pending",
            requestedAmountCents: 10000000n,
            approvedAmountCents: null,
            paidAmountCents: 0n,
            updatedAt: new Date("2026-07-20T10:00:00.000Z")
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "project-1",
            name: "总部综合楼"
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "contract-advance-1", code: "HT-YF-001", name: "预付款合同" }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const ledger = await service.listRecent(20);

    expect(prisma.settlement.findMany).not.toHaveBeenCalled();
    expect(ledger.rows[0]).toMatchObject({
      paymentNo: "FK-YF-2026-001",
      settlementNo: "合同预付款",
      contractNo: "HT-YF-001 · 预付款合同",
      project: "总部综合楼",
      requestedAmount: "¥100,000.00",
      approvalStatus: "审批中"
    });
  });

  it("labels new frozen-stage direct payments without using legacy settlement wording", async () => {
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([{
          id: "payment-direct-1",
          projectId: "project-1",
          contractId: "contract-1",
          settlementId: null,
          sourceType: "contract_due",
          paymentTermsStageId: "stage-1",
          code: "FK-TY-2026-001",
          status: "approval_pending",
          requestedAmountCents: 100_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          updatedAt: new Date("2026-07-18T00:00:00.000Z")
        }])
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "项目一" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([{ id: "contract-1", code: "HT-TY-001", name: "通用合同" }])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const ledger = await service.listRecent(20);

    expect(ledger.rows[0]?.settlementNo).toBe("合同冻结阶段直接付款");
  });

  it.each([
    { current: "按合同结算支付 85%", legacy: "按合同结算支付 85%", approved: null, snapshot: null, changed: false },
    { current: "按合同结算支付 90%", legacy: "按合同结算支付 90%", approved: null, snapshot: null, changed: true },
    { current: "补充约定支付 95%", legacy: "按合同结算支付 90%", approved: "补充约定支付 95%", snapshot: null, changed: true },
    { current: "补充约定支付 95%", legacy: "按合同结算支付 90%", approved: "补充约定支付 95%", snapshot: "补充约定支付 95%", changed: false },
    { current: "补充约定支付 95%", legacy: "按合同结算支付 90%", approved: "补充约定支付 95%", snapshot: "首次补充支付 88%", changed: true }
  ])("compares signed payment agreement without changing the frozen stage ($changed)", async ({ current, legacy, approved, snapshot, changed }) => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          projectId: "project-1",
          settlementId: "settlement-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-2",
          paymentTermsVersionId: "terms-version-2",
          code: "FK-2026-011",
          status: "approved_pending_payment",
          requestedAmountCents: 49300000n,
          approvedAmountCents: 49300000n,
          paidAmountCents: 12000000n
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          code: "JS-2026-031",
          periodLabel: "2026-06",
          status: "effective"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-2",
          versionNo: 2
        })
      },
      $queryRaw: jest.fn(async (query: TemplateStringsArray) => {
        const sql = query.join("");
        if (sql.includes("jg_read_payment_detail_activity_v1")) return [
          { kind: "execution", id: "execution-1", amountCents: 12000000n, voucherFileId: "file-voucher-1",
            executedByUserId: "user-cashier", createdAt: new Date("2026-07-01T09:00:00.000Z") },
          { kind: "finance", id: "finance-1", amountCents: 5000000n }
        ];
        if (sql.includes("jg_read_payment_detail_pdf_v1")) return [
          { id: "pdf-document-1", fileId: "file-pdf-1", templateKey: "payment_finance_archive",
            createdAt: new Date("2026-07-01T10:00:00.000Z") }
        ];
        if (sql.includes("jg_read_payment_detail_allocations_v1") || sql.includes("jg_read_payment_detail_snapshots_v1")) return [];
        return [{ submittedText: snapshot, currentText: approved }];
      }),
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "terms-version-2",
          versionNo: 2,
          status: "superseded",
          originalText: "按合同结算支付 85%"
        }),
        findFirst: jest.fn().mockResolvedValue({ originalText: legacy })
      },
      paymentTermsStage: {
        findFirst: jest.fn().mockResolvedValue({
          id: "stage-progress",
          name: "进度款",
          ratioBps: 8500,
          dueDays: 20,
          requiresInvoice: true
        })
      },
      paymentExecution: { findMany: jest.fn().mockRejectedValue(new Error("42501 PaymentExecution")) },
      financeRecord: { findMany: jest.fn().mockRejectedValue(new Error("42501 FinanceRecord")) },
      paymentExecutionAllocation: { findMany: jest.fn().mockRejectedValue(new Error("42501 PaymentExecutionAllocation")) },
      pdfDocument: { findMany: jest.fn().mockRejectedValue(new Error("42501 PdfDocument")) },
      businessEntrySubmissionSnapshot: { findMany: jest.fn().mockRejectedValue(new Error("42501 BusinessEntrySubmissionSnapshot")) },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-voucher-1",
            originalName: "FK-2026-011-银行回单.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024,
            uploadedByUserId: "user-cashier",
            createdAt: new Date("2026-07-01T08:55:00.000Z")
          },
          {
            id: "file-pdf-1",
            originalName: "FK-2026-011-财务归档.pdf",
            mimeType: "application/pdf",
            sizeBytes: 2048,
            uploadedByUserId: "user-finance",
            createdAt: new Date("2026-07-01T10:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "user-cashier", name: "出纳" },
          { id: "user-finance", name: "财务" }
        ])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma, true));

    const detail = await service.getDetail("FK-2026-011");

    expect(prisma.paymentRequest.findFirst).toHaveBeenCalledWith({
      where: { OR: [{ id: "FK-2026-011" }, { code: "FK-2026-011" }] }
    });
    expect(prisma.$queryRaw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining("jg_read_payment_contract_agreement_detail_v1")]),
      "payment-1", "project-1", "contract-1"
    );
    if (approved === null) {
      expect(prisma.paymentTermsVersion.findFirst).toHaveBeenCalledWith({
        where: { contractId: "contract-1", status: "effective" },
        orderBy: { versionNo: "desc" },
        select: { originalText: true }
      });
    } else {
      expect(prisma.paymentTermsVersion.findFirst).not.toHaveBeenCalled();
    }
    expect(prisma.$queryRaw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining("jg_read_payment_detail_activity_v1")]),
      "payment-1", "project-1", "contract-1"
    );
    expect(prisma.paymentExecution.findMany).not.toHaveBeenCalled();
    expect(prisma.financeRecord.findMany).not.toHaveBeenCalled();
    expect(prisma.paymentExecutionAllocation.findMany).not.toHaveBeenCalled();
    expect(prisma.pdfDocument.findMany).not.toHaveBeenCalled();
    expect(prisma.businessEntrySubmissionSnapshot.findMany).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining("jg_read_payment_detail_snapshots_v1")]),
      "payment-1", "project-1", "contract-1", false
    );
    expect(prisma.$queryRaw).not.toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining("jg_read_payment_detail_snapshots_v1")]),
      "payment-1", "project-1", "contract-1", true
    );
    expect(detail.baseInfo).toContainEqual({ label: "付款比例", value: "85%" });
    if (!changed) {
      expect(detail.meta).not.toContainEqual(expect.objectContaining({ label: "付款约定" }));
      expect(detail.baseInfo).not.toContainEqual(expect.objectContaining({ label: "最新付款约定" }));
      expect(detail.baseInfo).toContainEqual({ label: "付款约定原文", value: current });
    } else {
      expect(detail.meta).toContainEqual({ label: "付款约定", value: "约定已更新，请核对提交时和最新约定" });
      expect(detail.baseInfo).toEqual(expect.arrayContaining([
        { label: "提交时付款约定", value: snapshot ?? "按合同结算支付 85%" },
        { label: "最新付款约定", value: current }
      ]));
    }
    expect(detail.id).toBe("FK-2026-011");
    expect(detail.title).toBe("FK-2026-011 · 2026-06付款申请");
    expect(detail.baseInfo).toContainEqual({ label: "申请金额", value: "¥493,000.00" });
    expect(detail.baseInfo).toContainEqual({ label: "本笔已付金额", value: "¥120,000.00" });
    expect(detail.baseInfo).toContainEqual({ label: "发票要求", value: "需提供发票" });
    expect(detail.approvalSteps.map((step) => step.label)).toEqual([
      "付款申请",
      "项目经理审批",
      "综合部主管审批",
      "合同部主管审批",
      "财务主管审批",
      "副总经理审批",
      "董事长或总经理任一人审批",
      "审批通过"
    ]);
    expect(detail.executionSteps.map((step) => step.label)).toContain("付款凭证上传");
    expect(detail.approvalSteps.at(-1)).toMatchObject({
      label: "审批通过",
      status: "已批待付",
      tone: "warning"
    });
    expect(detail.executionSteps.at(-1)).toMatchObject({
      label: "付款完成",
      status: "未完成",
      tone: "danger"
    });
    expect(detail.evidenceFiles).toEqual([
      {
        recordId: "execution-1",
        fileId: "file-voucher-1",
        fileName: "FK-2026-011-银行回单.pdf",
        purpose: "付款凭证",
        mimeType: "application/pdf",
        sizeBytes: 1024,
        status: "uploaded",
        statusLabel: "已上传",
        uploadedByName: "出纳",
        uploadedAt: "2026-07-01T08:55:00.000Z",
        confirmedByName: null,
        confirmedAt: null,
        canDownload: true,
        disabledReason: null
      },
      {
        recordId: "pdf-document-1",
        fileId: "file-pdf-1",
        fileName: "FK-2026-011-财务归档.pdf",
        purpose: "财务入账凭证 PDF",
        mimeType: "application/pdf",
        sizeBytes: 2048,
        status: "archived",
        statusLabel: "已入账留存",
        uploadedByName: "财务",
        uploadedAt: "2026-07-01T10:00:00.000Z",
        confirmedByName: null,
        confirmedAt: null,
        canDownload: true,
        disabledReason: null
      }
    ]);
    expect(detail.executionCoverages).toEqual([
      {
        id: "execution-1",
        executionCode: "FK-2026-011 · 第1笔",
        paidAt: "2026-07-01T09:00:00.000Z",
        paidAmount: "¥120,000.00",
        voucherName: "FK-2026-011-银行回单.pdf",
        financeRecordedAmount: "¥50,000.00",
        unrecordedAmount: "¥70,000.00",
        coverageStatus: "部分入账"
      }
    ]);
    expect(detail.traceRules).toContain("审批通过不等于实际付款完成");
    expect(detail.chainLinks.map((link) => link.to)).toEqual([
      "/settlements/JS-2026-031",
      "/archives",
      "/audit"
    ]);
  });

  it("does not expose internal user accounts when payment evidence uploader names are unavailable", async () => {
    const prisma = {
      pdfDocument: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pdf-document-1",
            fileId: "file-pdf-1",
            templateKey: "payment_finance_archive",
            createdAt: new Date("2026-07-01T10:00:00.000Z")
          }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-voucher-1",
            originalName: "银行回单.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024,
            uploadedByUserId: "voucher-upload-internal-id",
            createdAt: new Date("2026-07-01T09:00:00.000Z")
          },
          {
            id: "file-pdf-1",
            originalName: "财务归档.pdf",
            mimeType: "application/pdf",
            sizeBytes: 2048,
            uploadedByUserId: "pdf-upload-internal-id",
            createdAt: new Date("2026-07-01T10:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));
    const evidenceFiles = await (
      service as unknown as {
        paymentEvidenceFiles(
          paymentId: string,
          executions: Array<{
            id: string;
            voucherFileId?: string | null;
            executedByUserId?: string | null;
            createdAt?: Date;
          }>
        ): Promise<Array<{ uploadedByName: string }>>;
      }
    ).paymentEvidenceFiles("payment-1", [
      {
        id: "execution-1",
        voucherFileId: "file-voucher-1",
        executedByUserId: "executor-internal-id",
        createdAt: new Date("2026-07-01T09:30:00.000Z")
      }
    ]);

    expect(evidenceFiles.map((file) => file.uploadedByName)).toEqual([
      "上传人未读取",
      "上传人未读取"
    ]);
  });

  it("uses the voucher file uploader and upload time for payment evidence metadata", async () => {
    const prisma = {
      pdfDocument: {
        findMany: jest.fn().mockResolvedValue([])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-voucher-1",
            originalName: "银行回单.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024,
            uploadedByUserId: "voucher-uploader-id",
            createdAt: new Date("2026-07-01T09:00:00.000Z")
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "voucher-uploader-id",
            name: "付款凭证上传人"
          },
          {
            id: "payment-executor-id",
            name: "付款登记人"
          }
        ])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));
    const evidenceFiles = await (
      service as unknown as {
        paymentEvidenceFiles(
          paymentId: string,
          executions: Array<{
            id: string;
            voucherFileId?: string | null;
            executedByUserId?: string | null;
            createdAt?: Date;
          }>
        ): Promise<Array<{ uploadedByName: string; uploadedAt: string }>>;
      }
    ).paymentEvidenceFiles("payment-1", [
      {
        id: "execution-1",
        voucherFileId: "file-voucher-1",
        executedByUserId: "payment-executor-id",
        createdAt: new Date("2026-07-01T09:30:00.000Z")
      }
    ]);

    expect(evidenceFiles).toEqual([
      expect.objectContaining({
        uploadedByName: "付款凭证上传人",
        uploadedAt: "2026-07-01T09:00:00.000Z"
      })
    ]);
  });

  it("exposes enabled payment execution action for cashier after approval", async () => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          projectId: "project-1",
          settlementId: "settlement-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-2",
          paymentTermsVersionId: "terms-version-2",
          code: "FK-2026-011",
          status: "approved_pending_payment",
          requestedAmountCents: 49300000n,
          approvedAmountCents: 49300000n,
          paidAmountCents: 0n,
          updatedAt: new Date("2026-07-31T01:02:03.000Z")
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          code: "JS-2026-031",
          periodLabel: "2026-06",
          status: "effective"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "contract-version-2", versionNo: 2 })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "terms-version-2", versionNo: 2 })
      },
      paymentTermsStage: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: "user-cashier",
          isActive: true
        })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { positionId: "position-finance-staff" }
        ])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-finance-staff", key: "finance_staff" }
        ])
      }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_staff"])
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);

    const detail = await service.getDetail("FK-2026-011", undefined, "user-cashier");

    expect(projectVisibility.effectiveRoleKeys).toHaveBeenCalledWith("user-cashier", "project-1");
    expect(detail.primaryAction).toBe("record_execution");
    expect(detail.availableActionKeys).toContain("record_execution");
    expect(detail.availableActions).toContainEqual({
      key: "record_execution",
      label: "登记实际付款",
      kind: "primary",
      enabled: true,
      disabledReason: null,
      requiredAction: "payment.execution",
      requiresPassword: true,
      requiresFile: true
    });
    expect(detail).toMatchObject({
      executionContext: {
        expectedPaymentUpdatedAt: "2026-07-31T01:02:03.000Z"
      }
    });
    expect(detail.disabledReasons).toEqual([]);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "user-cashier" },
      select: { id: true, isActive: true }
    });
    expect(prisma.userPosition.findMany).toHaveBeenCalledWith({
      where: { userId: "user-cashier", projectId: "project-1" },
      select: { positionId: true }
    });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
      where: { userId: "user-cashier", projectId: "project-1" },
      select: { positionKey: true }
    });

    projectVisibility.effectiveRoleKeys.mockResolvedValueOnce([]);
    await expect(service.getDetail("FK-2026-011", undefined, "user-observer")).rejects.toThrow("未找到付款申请");

    projectVisibility.effectiveRoleKeys.mockResolvedValueOnce(["finance_staff"]);
    prisma.user.findUnique.mockResolvedValueOnce({
      id: "user-global-finance",
      isActive: true
    });
    prisma.userPosition.findMany.mockResolvedValueOnce([]);
    prisma.projectMember.findMany.mockResolvedValueOnce([]);
    const globalOnlyFinanceDetail = await service.getDetail(
      "FK-2026-011",
      undefined,
      "user-global-finance"
    );
    expect(globalOnlyFinanceDetail.availableActions).toContainEqual(
      expect.objectContaining({
        key: "record_execution",
        enabled: false,
        disabledReason: "只有当前项目在职财务人员可以登记实际付款"
      })
    );
    expect(globalOnlyFinanceDetail.executionContext).toBeNull();

    projectVisibility.effectiveRoleKeys.mockResolvedValueOnce(["finance_staff"]);
    prisma.user.findUnique.mockResolvedValueOnce({
      id: "user-inactive-finance",
      isActive: false
    });
    const inactiveFinanceDetail = await service.getDetail(
      "FK-2026-011",
      undefined,
      "user-inactive-finance"
    );
    expect(inactiveFinanceDetail.availableActions).toContainEqual(
      expect.objectContaining({
        key: "record_execution",
        enabled: false,
        disabledReason: "只有当前项目在职财务人员可以登记实际付款"
      })
    );
    expect(inactiveFinanceDetail.executionContext).toBeNull();
  });

  it("does not expose a missing payment while preserving the exact id/code lookup", async () => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    await expect(service.getDetail("FK-2026-011", ["project-1"])).rejects.toThrow(
      "未找到付款申请，请刷新付款台账后重试"
    );
    expect(prisma.paymentRequest.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [{ id: "FK-2026-011" }, { code: "FK-2026-011" }]
      }
    });
  });

  it.each([
    {
      name: "linked settlement",
      settlement: null,
      contractVersion: { id: "contract-version-2", versionNo: 2 },
      terms: { id: "terms-version-2", versionNo: 2 },
      message: "未找到关联结算，请先核对结算归档记录"
    },
    {
      name: "contract version",
      settlement: { id: "settlement-1", code: "JS-2026-031", periodLabel: "2026-06", status: "effective" },
      contractVersion: null,
      terms: { id: "terms-version-2", versionNo: 2 },
      message: "未找到关联合同版本，请先核对合同归档记录"
    },
    {
      name: "payment terms version",
      settlement: { id: "settlement-1", code: "JS-2026-031", periodLabel: "2026-06", status: "effective" },
      contractVersion: { id: "contract-version-2", versionNo: 2 },
      terms: null,
      message: "未找到合同付款条款版本，请先核对合同归档记录"
    }
  ])("rejects payment detail when $name cannot be found", async ({ settlement, contractVersion, terms, message }) => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          projectId: "project-1",
          settlementId: "settlement-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-2",
          paymentTermsVersionId: "terms-version-2",
          code: "FK-2026-011",
          status: "approved_pending_payment",
          requestedAmountCents: 49300000n,
          approvedAmountCents: 49300000n,
          paidAmountCents: 0n
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue(settlement)
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(contractVersion)
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue(terms)
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    await expect(service.getDetail("FK-2026-011")).rejects.toThrow(message);
  });

  it("links a contract advance to its frozen contract version without requiring settlement", async () => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-advance-1",
          sourceType: "contract_advance",
          settlementId: null,
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          code: "FK-YF-2026-001",
          status: "approved_pending_payment",
          requestedAmountCents: 10000000n,
          approvedAmountCents: 10000000n,
          paidAmountCents: 0n
        })
      },
      settlement: {
        findUnique: jest.fn()
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          currentVersionId: "contract-version-2"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          versionNo: 1
        })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          versionNo: 1
        })
      },
      paymentTermsStage: {
        findFirst: jest.fn().mockResolvedValue({
          id: "stage-advance",
          name: "预付款",
          ratioBps: 1000,
          dueDays: 30
        })
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const detail = await service.getDetail("FK-YF-2026-001");

    expect(prisma.contractVersion.findUnique).toHaveBeenCalledWith({ where: { id: "contract-version-1" } });
    expect(prisma.settlement.findUnique).not.toHaveBeenCalled();
    expect(prisma.paymentTermsStage.findFirst).toHaveBeenCalledWith({
      where: {
        paymentTermsVersionId: "terms-version-1",
        stageType: "advance",
        basis: "contract_amount",
        triggerAnchor: "contract_effective"
      },
      orderBy: { createdAt: "asc" }
    });
    expect(detail.title).toBe("FK-YF-2026-001 · 幕墙分包合同 · 合同预付款申请");
    expect(detail.baseInfo).toContainEqual({ label: "付款来源", value: "合同预付款" });
    expect(detail.baseInfo).toContainEqual({ label: "关联合同", value: "HT-2026-009 · 幕墙分包合同" });
    expect(detail.traceRules).toContain("预付款按合同生效日和账期计算，不依赖结算单");
    expect(detail.chainLinks.map((link) => link.to)).toEqual([
      "/contracts/HT-2026-009?versionId=contract-version-1&sourceDocument=1",
      "/archives",
      "/audit"
    ]);
  });

  it("builds contract-level due payment detail with execution allocation ledger rows", async () => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-due-1",
          sourceType: "contract_due",
          settlementId: null,
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          code: "FK-HT-2026-001",
          status: "paid",
          requestedAmountCents: 100_000n,
          approvedAmountCents: 100_000n,
          paidAmountCents: 100_000n
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            sourceType: "contract_due",
            status: "paid",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            paidAmountCents: 100_000n
          }
        ])
      },
      settlement: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            code: "JS-2026-031",
            periodLabel: "2026-06"
          },
          {
            id: "settlement-2",
            code: "JS-2026-032",
            periodLabel: "2026-07"
          }
        ])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-009",
          name: "幕墙分包合同"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          versionNo: 1
        })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          versionNo: 1
        })
      },
      paymentTermsStage: {
        findFirst: jest.fn().mockResolvedValue({
          id: "stage-progress",
          name: "进度款",
          ratioBps: 8000,
          dueDays: 0
        })
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "execution-1",
            amountCents: 60_000n,
            paidAt: new Date("2026-07-01T00:00:00.000Z"),
            createdAt: new Date("2026-07-01T00:00:00.000Z")
          },
          {
            id: "execution-2",
            amountCents: 40_000n,
            paidAt: new Date("2026-07-02T00:00:00.000Z"),
            createdAt: new Date("2026-07-02T00:00:00.000Z")
          }
        ])
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "allocation-0",
            paymentExecutionId: "execution-1",
            settlementId: "settlement-1",
            stageName: "进度款",
            stageType: "progress",
            allocationType: "advance_deduction",
            amountCents: 10_000n,
            allocationOrder: 0
          },
          {
            id: "allocation-1",
            paymentExecutionId: "execution-1",
            settlementId: "settlement-1",
            stageName: "进度款",
            stageType: "progress",
            allocationType: "contract_due_payment",
            amountCents: 60_000n,
            allocationOrder: 1
          },
          {
            id: "allocation-2",
            paymentExecutionId: "execution-2",
            settlementId: "settlement-2",
            stageName: "进度款",
            stageType: "progress",
            allocationType: "contract_due_payment",
            amountCents: 40_000n,
            allocationOrder: 0
          }
        ])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const detail = await service.getDetail("FK-HT-2026-001");

    expect(prisma.settlement.findUnique).not.toHaveBeenCalled();
    expect(prisma.paymentExecutionAllocation.findMany).toHaveBeenCalledWith({
      where: { paymentRequestId: "payment-due-1" },
      orderBy: [{ createdAt: "asc" }, { allocationOrder: "asc" }]
    });
    expect(prisma.settlement.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["settlement-1", "settlement-2"] } },
      select: { id: true, code: true, periodLabel: true }
    });
    expect(detail.title).toBe("FK-HT-2026-001 · 幕墙分包合同 · 合同累计结算付款申请");
    expect(detail.executionAllocations).toEqual([
      {
        id: "allocation-0",
        executionCode: "FK-HT-2026-001 · 第1笔",
        settlementNo: "JS-2026-031 · 2026-06",
        stageName: "进度款",
        allocationType: "预付款扣回",
        amountCents: "10000"
      },
      {
        id: "allocation-1",
        executionCode: "FK-HT-2026-001 · 第1笔",
        settlementNo: "JS-2026-031 · 2026-06",
        stageName: "进度款",
        allocationType: "合同累计结算付款分摊",
        amountCents: "60000"
      },
      {
        id: "allocation-2",
        executionCode: "FK-HT-2026-001 · 第2笔",
        settlementNo: "JS-2026-032 · 2026-07",
        stageName: "进度款",
        allocationType: "合同累计结算付款分摊",
        amountCents: "40000"
      }
    ]);
    expect(detail.traceRules).toContain(
      "付款申请按合同下全部已生效结算累计计算，实付后自动生成分摊台账"
    );
    expect(detail.directPaymentSummary).toMatchObject({
      amountNature: "fixed_limit",
      cumulativeRequestedCents: "100000",
      cumulativeApprovedCents: "100000",
      cumulativePaidCents: "100000",
      afterCurrentRequestCents: "100000"
    });
  });

  it("fails closed when a frozen payment stage belongs to another terms version", async () => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-generic-1",
          settlementId: null,
          sourceType: "contract_due",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          paymentTermsStageId: "stage-other-terms",
          projectId: "project-1",
          code: "FK-TY-2026-001",
          status: "approval_pending",
          requestedAmountCents: 100_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n
        })
      },
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "contract-1" }) },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "contract-version-1", versionNo: 1 })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "terms-version-1", versionNo: 1 })
      },
      paymentTermsStage: {
        findUnique: jest.fn().mockResolvedValue({
          id: "stage-other-terms",
          paymentTermsVersionId: "terms-version-2"
        }),
        findFirst: jest.fn()
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      financeRecord: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    await expect(service.getDetail("FK-TY-2026-001")).rejects.toThrow(
      "付款申请冻结的付款阶段与付款条款不一致，请联系管理员核对"
    );
    expect(prisma.paymentTermsStage.findUnique).toHaveBeenCalledWith({
      where: { id: "stage-other-terms" }
    });
    expect(prisma.paymentTermsStage.findFirst).not.toHaveBeenCalled();
  });

  it("does not show actual payment block message before approval passes", async () => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          settlementId: "settlement-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          code: "FK-2026-012",
          status: "approval_pending",
          requestedAmountCents: 5000000n,
          approvedAmountCents: null,
          paidAmountCents: 0n
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          code: "JS-2026-032",
          periodLabel: "2026-06",
          status: "effective"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          versionNo: 1
        })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          versionNo: 1
        })
      },
      paymentTermsStage: {
        findFirst: jest.fn().mockResolvedValue({
          id: "stage-progress",
          name: "进度款",
          ratioBps: 8000,
          dueDays: 30
        })
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const detail = await service.getDetail("FK-2026-012");

    expect(detail.executionBlockMessage).toContain("付款申请仍在审批中");
    expect(detail.executionBlockMessage).not.toContain("付款审批已通过");
  });

  it("shows partial payment execution as payable instead of waiting for approval", async () => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          settlementId: "settlement-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          code: "FK-2026-013",
          status: "partially_paid",
          requestedAmountCents: 5000000n,
          approvedAmountCents: 5000000n,
          paidAmountCents: 2000000n
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          code: "JS-2026-033",
          periodLabel: "2026-06",
          status: "partially_paid"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          versionNo: 1
        })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          versionNo: 1
        })
      },
      paymentTermsStage: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "execution-1", amountCents: 2000000n }
        ])
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const detail = await service.getDetail("FK-2026-013");

    expect(detail.meta).toContainEqual({ label: "实付状态", value: "部分付款", tone: "warning" });
    expect(detail.meta).toContainEqual({ label: "下一步动作", value: "继续出纳付款登记", tone: "warning" });
    expect(detail.approvalSteps.at(-1)).toMatchObject({
      label: "审批通过",
      status: "已批待付",
      tone: "warning"
    });
    expect(detail.executionBlockMessage).toContain("已登记部分实际付款");
  });

  it("exposes finance entry for partially paid requests", async () => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          projectId: "project-1",
          settlementId: "settlement-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          code: "FK-2026-013",
          status: "partially_paid",
          requestedAmountCents: 5000000n,
          approvedAmountCents: 5000000n,
          paidAmountCents: 2000000n
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          code: "JS-2026-033",
          periodLabel: "2026-06",
          status: "partially_paid"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          versionNo: 1
        })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          versionNo: 1
        })
      },
      paymentTermsStage: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "execution-1", amountCents: 2000000n }
        ])
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: "user-finance",
          isActive: true
        })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { positionId: "position-finance-accountant" }
        ])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { key: "finance_accountant" }
        ])
      }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_accountant"])
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);

    const detail = await service.getDetail("FK-2026-013", undefined, "user-finance");

    expect(detail.availableActions.some((a) => a.key === "record_finance")).toBe(false);
    expect(detail.availableActions.some((a) => a.key === "archive_pdf")).toBe(false);
  });

  it("enables payment pdf archive once actual payment execution is recorded", async () => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          projectId: "project-1",
          settlementId: "settlement-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          code: "FK-2026-014",
          status: "paid",
          requestedAmountCents: 5000000n,
          approvedAmountCents: 5000000n,
          paidAmountCents: 5000000n
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          code: "JS-2026-034",
          periodLabel: "2026-06",
          status: "partially_paid"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "contract-version-1", versionNo: 1 })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "terms-version-1", versionNo: 1 })
      },
      paymentTermsStage: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "execution-1", amountCents: 5000000n }
        ])
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_accountant"])
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);

    const detail = await service.getDetail("FK-2026-014", undefined, "user-finance");

    expect(detail.availableActions.some((a) => a.key === "record_finance")).toBe(false);
    expect(detail.availableActions).toContainEqual(
      expect.objectContaining({
        key: "archive_pdf",
        enabled: true,
        disabledReason: null
      })
    );
  });

  it.each([
    {
      accessKind: "frozen assignment",
      assignments: [{
        kind: "transfer",
        fromUserId: "finance-director-1",
        fromRoleKey: "finance_director",
        toUserId: "delegatee-1"
      }],
      delegatorRows: [],
      activeUsers: []
    },
    {
      accessKind: "standing delegation",
      assignments: [],
      delegatorRows: [{ fromUserId: "finance-director-1" }],
      activeUsers: [
        { id: "finance-director-1", isActive: true },
        { id: "delegatee-1", isActive: true }
      ]
    }
  ])("enables approval review outside the ledger scope for a $accessKind recipient", async ({
    assignments,
    delegatorRows,
    activeUsers
  }) => {
    const frozenNode = {
      roleKeys: ["finance_director"],
      candidateUserIdsByRole: {
        finance_director: ["finance-director-1"]
      },
      candidateUserIds: ["finance-director-1"],
      ...(assignments.length ? { assignments } : {})
    };
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          projectId: "project-1",
          settlementId: "settlement-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          code: "FK-2026-015",
          status: "approval_pending",
          requestedAmountCents: 5000000n,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          updatedAt: new Date("2026-07-31T01:00:00.000Z")
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          code: "JS-2026-035",
          periodLabel: "2026-06",
          status: "effective"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "contract-version-1", versionNo: 1 })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "terms-version-1", versionNo: 1 })
      },
      paymentTermsStage: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([])
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          status: "in_progress",
          applicantUserId: "applicant-1",
          frozenNodes: [frozenNode],
          currentNodeIndex: 0,
          updatedAt: new Date("2026-07-31T01:01:00.000Z")
        }),
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          frozenNodes: [frozenNode],
          currentNodeIndex: 0,
          updatedAt: new Date("2026-07-31T01:01:00.000Z")
        }])
      },
      approvalDelegation: {
        groupBy: jest.fn().mockResolvedValue(delegatorRows)
      },
      user: {
        findMany: jest.fn().mockResolvedValue(activeUsers)
      }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockImplementation((userId: string) => {
        if (userId === "finance-director-1") return ["finance_director"];
        return [];
      })
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);

    const detail = await service.getDetail("FK-2026-015", [], "delegatee-1");

    expect(prisma.paymentRequest.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [{ id: "FK-2026-015" }, { code: "FK-2026-015" }]
      }
    });
    expect(prisma.approvalInstance.findMany).toHaveBeenCalledWith({
      where: {
        businessType: "payment_request",
        businessId: "payment-1",
        flowType: "payment.approve",
        status: "in_progress"
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 2,
      select: {
        id: true,
        applicantUserId: true,
        frozenNodes: true,
        currentNodeIndex: true,
        updatedAt: true
      }
    });
    expect(detail.primaryAction).toBe("review_approval");
    expect(detail.reviewApprovalContext).toEqual({
      expectedPaymentUpdatedAt: "2026-07-31T01:00:00.000Z",
      expectedApprovalInstanceId: "approval-instance-1",
      expectedNodeIndex: 0,
      expectedApprovalUpdatedAt: "2026-07-31T01:01:00.000Z"
    });
    expect(detail.availableActions).toContainEqual(
      expect.objectContaining({
        key: "review_approval",
        enabled: true,
        disabledReason: null
      })
    );
  });

  it("hides a payment outside the ledger scope from an unrelated authenticated user", async () => {
    const settlementFindUnique = jest.fn();
    const contractVersionFindUnique = jest.fn();
    const paymentTermsVersionFindUnique = jest.fn();
    const rawQuery = jest.fn();
    const prisma = {
      $queryRaw: rawQuery,
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          projectId: "project-1",
          code: "FK-2026-016",
          status: "approval_pending"
        })
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: { findUnique: settlementFindUnique },
      contractVersion: { findUnique: contractVersionFindUnique },
      paymentTermsVersion: { findUnique: paymentTermsVersionFindUnique }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue([])
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);

    await expect(
      service.getDetail("FK-2026-016", [], "unrelated-user")
    ).rejects.toThrow("未找到付款申请，请刷新付款台账后重试");
    expect(settlementFindUnique).not.toHaveBeenCalled();
    expect(contractVersionFindUnique).not.toHaveBeenCalled();
    expect(paymentTermsVersionFindUnique).not.toHaveBeenCalled();
    expect(rawQuery).not.toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining("jg_read_payment_contract_agreement_detail_v1")]),
      expect.anything(), expect.anything(), expect.anything()
    );
    expect(rawQuery).not.toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining("jg_read_payment_detail_activity_v1")]),
      expect.anything(), expect.anything(), expect.anything()
    );
  });

  it("hides a stale approval assignment after the payment leaves approval pending", async () => {
    const contractFindUnique = jest.fn();
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          projectId: "project-1",
          contractId: "contract-1",
          code: "FK-2026-017",
          status: "paid"
        })
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          frozenNodes: [{
            roleKeys: ["finance_director"],
            candidateUserIdsByRole: {
              finance_director: ["finance-director-1"]
            },
            candidateUserIds: ["finance-director-1"],
            assignments: [{
              kind: "transfer",
              fromUserId: "finance-director-1",
              fromRoleKey: "finance_director",
              toUserId: "assigned-1"
            }]
          }],
          currentNodeIndex: 0,
          updatedAt: new Date("2026-07-31T01:01:00.000Z")
        }])
      },
      contract: { findUnique: contractFindUnique }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue([])
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);

    await expect(
      service.getDetail("FK-2026-017", [], "assigned-1")
    ).rejects.toThrow("未找到付款申请，请刷新付款台账后重试");
    expect(contractFindUnique).not.toHaveBeenCalled();
  });

  it("fails closed when more than one payment approval instance is in progress", async () => {
    const prisma = {
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          applicantUserId: "applicant-1",
          frozenNodes: [{ roleKeys: ["finance_director"] }],
          currentNodeIndex: 0
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "approval-instance-1",
            applicantUserId: "applicant-1",
            frozenNodes: [{ roleKeys: ["finance_director"] }],
            currentNodeIndex: 0,
            updatedAt: new Date("2026-07-31T01:01:00.000Z")
          },
          {
            id: "approval-instance-2",
            applicantUserId: "applicant-1",
            frozenNodes: [{ roleKeys: ["finance_director"] }],
            currentNodeIndex: 0,
            updatedAt: new Date("2026-07-31T01:02:00.000Z")
          }
        ])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), {} as never) as unknown as {
      canReviewCurrentApproval(
        businessType: string,
        businessId: string,
        projectId: string,
        roleKeys: string[],
        actorUserId: string
      ): Promise<{
        access: {
          canAct: boolean;
          canReview: boolean;
          requiresSelfReviewConfirmation: boolean;
        };
        approval: unknown;
      }>;
    };

    await expect(service.canReviewCurrentApproval(
      "payment_request",
      "payment-1",
      "project-1",
      ["finance_director"],
      "finance-director-1"
    )).resolves.toEqual({
      access: {
        canAct: false,
        canReview: false,
        requiresSelfReviewConfirmation: false
      },
      approval: null
    });
  });

  it("enables governed approval review for a frozen assignment recipient", async () => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          frozenNodes: [{
            roleKeys: ["finance_director"],
            candidateUserIdsByRole: { finance_director: ["finance-director-1"] },
            candidateUserIds: ["finance-director-1"],
            assignments: [{
              kind: "transfer",
              fromUserId: "finance-director-1",
              fromRoleKey: "finance_director",
              toUserId: "assigned-1"
            }]
          }],
          currentNodeIndex: 0,
          updatedAt: new Date("2026-07-31T01:01:00.000Z")
        }])
      },
      approvalDelegation: { groupBy: jest.fn() }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), {} as never) as unknown as {
      canReviewCurrentApproval(
        businessType: string,
        businessId: string,
        projectId: string,
        roleKeys: string[],
        actorUserId: string
      ): Promise<{
        access: { canAct: boolean; canReview: boolean };
        approval: unknown;
      }>;
    };

    await expect(service.canReviewCurrentApproval(
      "payment_request",
      "payment-1",
      "project-1",
      [],
      "assigned-1"
    )).resolves.toMatchObject({
      access: { canAct: true, canReview: true }
    });
    expect(prisma.approvalDelegation.groupBy).not.toHaveBeenCalled();
  });

  it("does not enable standing delegation review when the delegator is inactive", async () => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          frozenNodes: [{ roleKeys: ["finance_director"] }],
          currentNodeIndex: 0,
          updatedAt: new Date("2026-07-31T01:01:00.000Z")
        }])
      },
      approvalDelegation: {
        groupBy: jest.fn().mockResolvedValue([{ fromUserId: "finance-director-1" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "finance-director-1", isActive: false },
          { id: "delegatee-1", isActive: true }
        ])
      }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockImplementation((userId: string) =>
        userId === "finance-director-1" ? ["finance_director"] : []
      )
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never) as unknown as {
      canReviewCurrentApproval(
        businessType: string,
        businessId: string,
        projectId: string,
        roleKeys: string[],
        actorUserId: string
      ): Promise<{
        access: { canReview: boolean };
        approval: unknown;
      }>;
    };

    const review = await service.canReviewCurrentApproval(
      "payment_request",
      "payment-1",
      "project-1",
      [],
      "delegatee-1"
    );

    expect(review.access.canReview).toBe(false);
  });

  it("为本人发起的总经理付款终审节点返回自审确认标记", async () => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          applicantUserId: "leader-1",
          frozenNodes: [{ roleKeys: ["chairman", "general_manager"] }],
          currentNodeIndex: 0,
          updatedAt: new Date("2026-07-31T01:01:00.000Z")
        }])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma)) as unknown as {
      canReviewCurrentApproval(
        businessType: string,
        businessId: string,
        projectId: string,
        roleKeys: string[],
        actorUserId: string
      ): Promise<{
        access: {
          canAct: boolean;
          canReview: boolean;
          requiresSelfReviewConfirmation: boolean;
        };
        approval: unknown;
      }>;
      paymentActions(
        status: string,
        roleKeys: never[],
        canRecordExecution: boolean,
        access: unknown,
        executionComplete: boolean,
        financeRecordedAmountCents: bigint,
        paidAmountCents: bigint,
        evidenceFiles: never[]
      ): Array<Record<string, unknown>>;
    };

    const review = await service.canReviewCurrentApproval(
      "payment_request",
      "payment-1",
      "project-1",
      ["general_manager"],
      "leader-1"
    );
    expect(review.access).toEqual({
      canAct: true,
      canReview: true,
      requiresSelfReviewConfirmation: true
    });
    expect(
      service.paymentActions(
        "approval_pending",
        ["general_manager"] as never[],
        false,
        review.access,
        false,
        0n,
        0n,
        []
      )
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "review_approval",
          enabled: true,
          requiresSelfReviewConfirmation: true
        })
      ])
    );
  });

  it("shows finance entry as recorded after finance records cover paid amount", async () => {
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          settlementId: "settlement-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          code: "FK-2026-014",
          status: "paid",
          requestedAmountCents: 5000000n,
          approvedAmountCents: 5000000n,
          paidAmountCents: 5000000n
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          code: "JS-2026-034",
          periodLabel: "2026-06",
          status: "partially_paid"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          versionNo: 1
        })
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          versionNo: 1
        })
      },
      paymentTermsStage: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "execution-1", amountCents: 5000000n }
        ])
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([
          { id: "finance-1", amountCents: 5000000n }
        ])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const detail = await service.getDetail("FK-2026-014");

    expect(detail.executionSteps).toContainEqual({
      label: "财务入账",
      status: "已入账",
      owner: "财务部",
      tone: "success"
    });
  });

  it.each([
    {
      name: "without a contract version",
      prisma: {},
      contractVersionId: "",
      rawAsOf: undefined,
      message: "请选择要申请付款的合同版本"
    },
    {
      name: "with an invalid as-of date",
      prisma: {},
      contractVersionId: "contract-version-1",
      rawAsOf: "not-a-date",
      message: "付款申请基准日期格式不正确，请重新选择日期"
    },
    {
      name: "when the contract version cannot be found",
      prisma: {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue(null)
        }
      },
      contractVersionId: "contract-version-1",
      rawAsOf: "2026-07-20T00:00:00.000Z",
      message: "未找到合同版本，请刷新合同台账后重试"
    },
    {
      name: "when the contract version is not effective",
      prisma: {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "approval_pending"
          })
        }
      },
      contractVersionId: "contract-version-1",
      rawAsOf: "2026-07-20T00:00:00.000Z",
      message: "当前合同版本尚未归档生效，不能发起付款申请"
    },
    {
      name: "when the linked contract cannot be found",
      prisma: {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "effective"
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue(null)
        }
      },
      contractVersionId: "contract-version-1",
      rawAsOf: "2026-07-20T00:00:00.000Z",
      message: "未找到关联合同，请先核对合同台账"
    }
  ])(
    "rejects contract payment application preview $name",
    async ({ prisma, contractVersionId, rawAsOf, message }) => {
      const service = new PaymentReadService(withSignedAgreementLookup(prisma));

      await expect(service.getContractApplication(contractVersionId, rawAsOf)).rejects.toThrow(
        message
      );
    }
  );

  it("builds a contract-level payment application preview from all effective settlements", async () => {
    const prisma = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          versionNo: 1,
          status: "effective",
          amountCents: 1_000_000n,
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-version-1",
            amountCents: 1_000_000n
          }
        ])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-009",
          name: "幕墙分包合同",
          projectId: "project-1",
          contractTypeKey: "generic_contract"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "terms-version-1"
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-due",
            code: "JS-2026-031",
            periodLabel: "2026-06",
            status: "effective",
            amountCents: 100_000n,
            paidAmountCents: 10_000n,
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-version-1",
            isFinal: false,
            createdAt: new Date("2026-06-10T00:00:00.000Z"),
            updatedAt: new Date("2026-06-10T00:00:00.000Z")
          },
          {
            id: "settlement-not-due",
            code: "JS-2026-032",
            periodLabel: "2026-07",
            status: "effective",
            amountCents: 50_000n,
            paidAmountCents: 0n,
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-version-1",
            isFinal: false,
            createdAt: new Date("2026-07-10T00:00:00.000Z"),
            updatedAt: new Date("2026-07-10T00:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: "settlement-due",
            confirmedAt: new Date("2026-06-01T00:00:00.000Z")
          },
          {
            settlementId: "settlement-not-due",
            confirmedAt: new Date("2026-07-10T00:00:00.000Z")
          }
        ])
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-progress",
            paymentTermsVersionId: "terms-version-1",
            name: "进度款",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 8000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            triggerEvent: "结算归档确认",
            dueDays: 30,
            advanceDeductionMode: "none",
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null,
            requiresInvoice: true
          },
          {
            id: "stage-advance",
            paymentTermsVersionId: "terms-version-1",
            name: "预付款",
            stageType: "advance",
            basis: "contract_amount",
            ratioBps: 1000,
            fixedAmountCents: null,
            triggerAnchor: "contract_effective",
            triggerEvent: "合同生效",
            dueDays: 0,
            advanceDeductionMode: "per_settlement_ratio",
            advanceDeductionRatioBps: 2000,
            advanceDeductionStartRatioBps: null,
            requiresInvoice: false
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: "settlement-due",
            sourceType: "settlement",
            paymentTermsVersionId: "terms-version-1",
            status: "approved_pending_payment",
            requestedAmountCents: 30_000n,
            approvedAmountCents: 30_000n,
            paidAmountCents: 0n
          },
          {
            settlementId: null,
            sourceType: "contract_advance",
            paymentTermsVersionId: "terms-version-1",
            status: "paid",
            requestedAmountCents: 50_000n,
            approvedAmountCents: 50_000n,
            paidAmountCents: 50_000n
          }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            amountCents: 5_000n
          }
        ])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const preview = await service.getContractApplication(
      "contract-version-1",
      "2026-07-20T00:00:00.000Z"
    );

    expect(prisma.settlement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ contractId: "contract-1" })
      })
    );
    expect(preview.contract).toEqual({
      contractId: "contract-1",
      contractVersionId: "contract-version-1",
      contractNo: "HT-2026-009",
      contractName: "幕墙分包合同",
      contractVersion: "合同 v1",
      contractTypeKey: "generic_contract",
      projectId: "project-1",
      projectName: "总部综合楼"
    });
    expect(preview.capacity).toMatchObject({
      cumulativeEffectiveSettlementCents: "150000",
      duePayableCents: "80000",
      occupiedCents: "45000",
      proxyPaidCents: "5000",
      advanceDeductionCents: "20000",
      maxRequestableCents: "15000"
    });
    expect(preview.genericContractCapacity).toEqual({
      contractAmountCents: "1000000",
      contractOccupiedCents: "85000",
      contractRemainingCents: "915000"
    });
    expect(preview.capacityExplanation).toEqual([
      expect.objectContaining({ label: "合同金额", amountCents: "1000000" }),
      expect.objectContaining({ label: "扣合同已占用金额", amountCents: "85000" }),
      expect.objectContaining({ label: "合同当前剩余额度", amountCents: "915000" })
    ]);
    expect(prisma.projectProxyPayment.findMany).toHaveBeenCalledWith({
      where: {
        voidedAt: null,
        OR: [
          { contractId: "contract-1" },
          { settlementId: { in: ["settlement-due", "settlement-not-due"] } }
        ]
      },
      select: { amountCents: true }
    });
    expect(preview.advanceDeduction).toMatchObject({
      paidAdvanceCents: "50000",
      currentDeductionCents: "20000",
      remainingAdvanceToDeductCents: "30000"
    });
    expect((preview as unknown as {
      directPaymentSummary: unknown;
    }).directPaymentSummary).toEqual({
      amountNature: "fixed_limit",
      unlimitedTotal: false,
      cumulativeRequestedCents: "0",
      cumulativeApprovedCents: "0",
      cumulativePaidCents: "0"
    });
    expect(preview.sections.map((section) => section.type)).toEqual(["advance", "progress"]);
    expect(prisma.paymentTermsStage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ requiresInvoice: true })
      })
    );
    expect(preview.sections[1]).toMatchObject({
      type: "progress",
      title: "进度款"
    });
    expect(preview.sections[1].rows).toEqual([
      expect.objectContaining({
        source: "JS-2026-031 · 2026-06",
        currentSettlementAmountCents: "100000",
        cumulativeBeforeAmountCents: "0",
        cumulativeAfterAmountCents: "100000",
        expectedPayableAt: "2026-07-01",
        invoiceRequirement: "需提供发票",
        isDue: true,
        includableAmountCents: "80000"
      }),
      expect.objectContaining({
        source: "JS-2026-032 · 2026-07",
        cumulativeBeforeAmountCents: "100000",
        cumulativeAfterAmountCents: "150000",
        expectedPayableAt: "2026-08-09",
        invoiceRequirement: "需提供发票",
        isDue: false,
        includableAmountCents: "0"
      })
    ]);
    expect(preview.formula).toContain("当前生效合同金额 - 合同已占用金额");
  });

  it("previews an effective V2 text-only agreement with genuinely unknown remaining capacity", async () => {
    const prisma = {
      contractVersion: { findUnique: jest.fn().mockResolvedValue({
        id: "version", contractId: "contract", versionNo: 1, status: "effective",
        numericProtocolVersion: 2, amountCents: 0n, amountLimitType: "unlimited",
        settlementMode: "direct_payment", settlementModeConfirmedAt: new Date("2026-06-01"),
        settlementModeConfirmedByUserId: "director", effectiveAt: new Date("2026-06-04")
      }) },
      contract: { findUnique: jest.fn().mockResolvedValue({
        id: "contract", code: "HT-1", name: "巡检服务合同", projectId: "project", contractTypeKey: "other"
      }) },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "示例项目" }) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([{ id: "terms", originalText: "按实际服务经双方确认后付款" }]) },
      paymentTermsStage: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([{
        settlementId: null, sourceType: "contract_due", paymentTermsVersionId: "terms", status: "partially_paid",
        requestedAmountCents: 40_000n, approvedAmountCents: 35_000n, paidAmountCents: 20_000n, paymentTermsStageId: null
      }]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([{ agreementText: "按月核对服务记录后付款" }])
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));
    await expect(service.getContractApplication("version", "2026-07-20")).resolves.toMatchObject({
      paymentMode: "text_agreement", availableStages: [],
      textAgreement: { paymentTermsVersionId: "terms", agreementText: "按月核对服务记录后付款", fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u) },
      genericContractCapacity: { contractAmountCents: null, contractRemainingCents: null },
      capacity: { maxRequestableCents: null, duePayableCents: null, actualPaidCents: "20000" },
      directPaymentSummary: { cumulativeApprovedCents: "35000", cumulativePaidCents: "20000" }
    });
    expect(prisma.paymentTermsStage.findMany).not.toHaveBeenCalled();
  });

  it("returns unlimited direct-payment cumulative risk without inventing a contract cap", async () => {
    const prisma = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-unlimited",
          contractId: "contract-unlimited",
          versionNo: 1,
          status: "effective",
          amountCents: 0n,
          pricingNature: "framework",
          amountLimitType: "unlimited",
          effectiveAt: new Date("2026-06-01T00:00:00.000Z"),
          settlementMode: "direct_payment",
          settlementModeConfirmedAt: new Date("2026-06-02T00:00:00.000Z")
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-unlimited",
          code: "HT-WGDZJ-001",
          name: "驻场服务无固定总价合同",
          projectId: "project-1",
          contractTypeKey: "generic_contract"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: "terms-unlimited" }])
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-unlimited",
            paymentTermsVersionId: "terms-unlimited",
            name: "按月据实支付",
            stageType: "progress",
            basis: "contract_amount",
            ratioBps: null,
            fixedAmountCents: 10_000n,
            triggerAnchor: "contract_effective",
            triggerEvent: "服务发生并核验",
            dueDays: 0,
            advanceDeductionMode: "none",
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null,
            requiresInvoice: true,
            allowsEarlyPayment: true,
            allowsInstallments: false
          }
        ])
      },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: null,
            sourceType: "contract_due",
            paymentTermsVersionId: "terms-unlimited",
            paymentTermsStageId: "stage-unlimited",
            status: "approval_pending",
            requestedAmountCents: 30_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n
          },
          {
            settlementId: null,
            sourceType: "contract_due",
            paymentTermsVersionId: "terms-unlimited",
            paymentTermsStageId: "stage-unlimited",
            status: "paid",
            requestedAmountCents: 50_000n,
            approvedAmountCents: 45_000n,
            paidAmountCents: 45_000n
          }
        ])
      },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const preview = await service.getContractApplication(
      "contract-version-unlimited",
      "2026-07-20T00:00:00.000Z"
    );

    expect(preview.directPaymentSummary).toEqual({
      amountNature: "unlimited_total",
      unlimitedTotal: true,
      cumulativeRequestedCents: "80000",
      cumulativeApprovedCents: "45000",
      cumulativePaidCents: "45000"
    });
    expect(preview.genericContractCapacity).toEqual({
      contractAmountCents: "0",
      contractOccupiedCents: "75000",
      contractRemainingCents: "0"
    });
    expect(preview.availableStages[0]).toMatchObject({
      disabledReason: null,
      maxRequestableCents: "0"
    });
    expect(preview.formula).toContain("不设置合同金额上限");
  });

  it("reflects approved ContractSignedChange effective cap in direct-payment preview for generic contracts", async () => {
    const buildPrisma = (effectiveAmountRow: { effectiveAmountYuan: Prisma.Decimal | null } | null) => ({
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "v-gen-preview",
          contractId: "c-gen-preview",
          versionNo: 1,
          status: "effective",
          numericProtocolVersion: 2,
          amountCents: 100_000n,
          amountYuan: new Prisma.Decimal("1000.0000"),
          amountLimitType: "capped",
          effectiveAt: new Date("2026-06-01T00:00:00.000Z"),
          settlementMode: "direct_payment",
          settlementModeConfirmedAt: new Date("2026-06-02T00:00:00.000Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-gen-preview",
          projectId: "project-1",
          code: "HT-GEN-PREVIEW",
          name: "直付服务合同",
          contractTypeKey: "generic_contract"
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "总部综合楼" }) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([{ id: "terms-gen-preview" }]) },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-gen-preview",
            paymentTermsVersionId: "terms-gen-preview",
            name: "阶段全款",
            stageType: "progress",
            basis: "contract_amount",
            ratioBps: 10000,
            fixedAmountCents: null,
            triggerAnchor: "contract_effective",
            triggerEvent: "服务完成",
            dueDays: 0,
            advanceDeductionMode: "none",
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null,
            requiresInvoice: true,
            allowsEarlyPayment: true,
            allowsInstallments: true
          }
        ])
      },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn((query: TemplateStringsArray) => {
        if (
          Array.isArray(query) &&
          query.join("").includes("jg_read_effective_contract_change_amount_v1")
        ) {
          return Promise.resolve(effectiveAmountRow ? [effectiveAmountRow] : []);
        }
        return Promise.resolve([]);
      })
    });

    const increased = await new PaymentReadService(
      withSignedAgreementLookup(buildPrisma({ effectiveAmountYuan: new Prisma.Decimal("1500.0000") }))
    ).getContractApplication("v-gen-preview", "2026-07-20T00:00:00.000Z");
    expect(increased.genericContractCapacity).toEqual({
      contractAmountCents: "150000",
      contractOccupiedCents: "0",
      contractRemainingCents: "150000"
    });
    expect(increased.availableStages[0]).toMatchObject({ maxRequestableCents: "150000" });

    const decreased = await new PaymentReadService(
      withSignedAgreementLookup(buildPrisma({ effectiveAmountYuan: new Prisma.Decimal("600.0000") }))
    ).getContractApplication("v-gen-preview", "2026-07-20T00:00:00.000Z");
    expect(decreased.genericContractCapacity).toEqual({
      contractAmountCents: "60000",
      contractOccupiedCents: "0",
      contractRemainingCents: "60000"
    });
    expect(decreased.availableStages[0]).toMatchObject({ maxRequestableCents: "60000" });
  });

  it("builds contract payment application preview with historical takeover balance breakdown", async () => {
    const confirmedAt = new Date("2026-07-01T00:00:00.000Z");
    const prisma = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          versionNo: 1,
          status: "effective",
          amountCents: BigInt(1_000_000),
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-version-1",
            amountCents: BigInt(1_000_000)
          }
        ])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          code: "HT-HIS-001",
          temporaryCode: null,
          name: "历史幕墙分包合同",
          contractTypeKey: "generic_contract"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: "terms-version-1" }])
      },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt,
          historicalSettledCents: BigInt(200_000),
          historicalApprovalPendingPaymentCents: BigInt(0),
          historicalApprovedPendingPaymentCents: BigInt(20_000),
          historicalPaidCents: BigInt(50_000),
          historicalProxyPaidCents: BigInt(10_000),
          historicalAdvancePaidCents: BigInt(40_000),
          historicalAdvanceDeductedCents: BigInt(10_000),
          historicalRetentionWithheldCents: BigInt(12_000),
          historicalRetentionReleasedCents: BigInt(5_000),
          otherConfirmedOccupancyCents: BigInt(0)
        })
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            code: "JS-2026-041",
            periodLabel: "2026-07",
            status: "effective",
            amountCents: 100_000n,
            paidAmountCents: 10_000n,
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-version-1",
            isFinal: false,
            createdAt: new Date("2026-07-01T00:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: "settlement-1",
            confirmedAt: new Date("2026-07-01T00:00:00.000Z")
          }
        ])
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-progress",
            paymentTermsVersionId: "terms-version-1",
            name: "进度款",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 8000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            triggerEvent: "结算归档确认",
            dueDays: 0,
            advanceDeductionMode: "none",
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null
          },
          {
            id: "stage-advance",
            paymentTermsVersionId: "terms-version-1",
            name: "预付款",
            stageType: "advance",
            basis: "contract_amount",
            ratioBps: 1000,
            fixedAmountCents: null,
            triggerAnchor: "contract_effective",
            triggerEvent: "合同生效",
            dueDays: 0,
            advanceDeductionMode: "per_settlement_ratio",
            advanceDeductionRatioBps: 2000,
            advanceDeductionStartRatioBps: null
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: "settlement-1",
            sourceType: "settlement",
            paymentTermsVersionId: "terms-version-1",
            status: "approved_pending_payment",
            requestedAmountCents: 10_000n,
            approvedAmountCents: 10_000n,
            paidAmountCents: 0n
          }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const preview = await service.getContractApplication(
      "contract-version-1",
      "2026-07-20T00:00:00.000Z"
    );

    expect(preview.capacity).toMatchObject({
      systemCumulativeEffectiveSettlementCents: "100000",
      historicalSettledCents: "200000",
      cumulativeEffectiveSettlementCents: "300000",
      duePayableCents: "80000",
      actualPaidCents: "10000",
      approvedPendingCents: "10000",
      proxyPaidCents: "0",
      historicalPaidCents: "50000",
      historicalApprovedPendingCents: "20000",
      historicalProxyPaidCents: "10000",
      historicalOccupiedCents: "87000",
      advanceDeductionCents: "10000",
      maxRequestableCents: "0"
    });
    expect(preview.historicalBalance).toEqual({
      settledCents: "200000",
      approvalPendingPaymentCents: "0",
      approvedPendingPaymentCents: "20000",
      paidCents: "50000",
      proxyPaidCents: "10000",
      advancePaidCents: "40000",
      advanceDeductedCents: "10000",
      retentionWithheldCents: "12000",
      retentionReleasedCents: "5000",
      otherConfirmedOccupancyCents: "0"
    });
    expect(preview.advanceDeduction).toMatchObject({
      paidAdvanceCents: "40000",
      systemPaidAdvanceCents: "0",
      historicalAdvancePaidCents: "40000",
      historicalAdvanceDeductedCents: "10000",
      currentDeductionCents: "10000",
      remainingAdvanceToDeductCents: "20000"
    });
    expect(preview.capacityExplanation).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "合同金额" }),
        expect.objectContaining({ label: "扣合同已占用金额" }),
        expect.objectContaining({ label: "合同当前剩余额度" })
      ])
    );
  });

  it("reads payment capacity when a historical contract change baseline is missing", async () => {
    const confirmedAt = new Date("2026-07-01T00:00:00.000Z");
    const prisma = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          versionNo: 1,
          status: "effective",
          changeType: "historical_takeover",
          originalBaseAmountCents: null,
          amountCents: BigInt(100_000),
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-version-1",
            amountCents: BigInt(100_000)
          }
        ])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          code: "HT-HIS-002",
          temporaryCode: null,
          name: "历史期初付款合同",
          contractTypeKey: "generic_contract"
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "总部综合楼"
        })
      },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: "terms-version-1" }])
      },
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt,
          historicalSettledCents: BigInt(100_000),
          historicalApprovalPendingPaymentCents: BigInt(0),
          historicalApprovedPendingPaymentCents: BigInt(10_000),
          historicalPaidCents: BigInt(40_000),
          historicalProxyPaidCents: BigInt(0),
          historicalAdvancePaidCents: BigInt(0),
          historicalAdvanceDeductedCents: BigInt(0),
          historicalRetentionWithheldCents: BigInt(0),
          historicalRetentionReleasedCents: BigInt(0),
          otherConfirmedOccupancyCents: BigInt(5_000)
        })
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-takeover-initial",
            code: "HT-HIS-002-期初结算",
            periodLabel: "历史期初",
            status: "effective",
            amountCents: 100_000n,
            paidAmountCents: 40_000n,
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-version-1",
            isFinal: false,
            sourceType: "historical_takeover",
            sourceTakeoverId: "takeover-1",
            createdAt: new Date("2026-07-01T00:00:00.000Z")
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-progress",
            paymentTermsVersionId: "terms-version-1",
            name: "结算款",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 10000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            triggerEvent: "结算归档确认",
            dueDays: 0,
            advanceDeductionMode: "none",
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));

    const preview = await service.getContractApplication(
      "contract-version-1",
      "2026-07-20T00:00:00.000Z"
    );

    expect(preview.capacity).toMatchObject({
      duePayableCents: "100000",
      actualPaidCents: "40000",
      approvedPendingCents: "0",
      historicalPaidCents: "0",
      historicalApprovedPendingCents: "10000",
      historicalOtherConfirmedOccupancyCents: "5000",
      maxRequestableCents: "45000"
    });
    expect(preview.capacityExplanation).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "合同金额" }),
        expect.objectContaining({ label: "扣合同已占用金额" }),
        expect.objectContaining({ label: "合同当前剩余额度", tone: "success" })
      ])
    );
    expect(preview.capacityExplanation).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          note: "含历史接管已付款"
        })
      ])
    );
  });

  it.each([
    ["冻结候选调岗后", "finance-director-1", [], false],
    ["同岗位非冻结候选", "finance-director-2", ["finance_director"], false]
  ] as const)("受治理付款节点%s按当前任职控制", async (_label, actorUserId, roleKeys, expected) => {
    const prisma = {
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          frozenNodes: [{
            roleKeys: ["finance_director"],
            candidateUserIdsByRole: { finance_director: ["finance-director-1"] },
            candidateUserIds: ["finance-director-1"]
          }],
          currentNodeIndex: 0,
          updatedAt: new Date("2026-07-31T01:01:00.000Z")
        }])
      },
      approvalDelegation: { groupBy: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), {
      effectiveRoleKeys: jest.fn().mockResolvedValue([])
    } as never) as unknown as {
      canReviewCurrentApproval(
        businessType: string,
        businessId: string,
        projectId: string,
        roleKeys: string[],
        actorUserId: string
      ): Promise<{
        access: { canAct: boolean; canReview: boolean };
        approval: unknown;
      }>;
    };

    const review = await service.canReviewCurrentApproval(
      "payment_request",
      "payment-1",
      "project-1",
      [...roleKeys],
      actorUserId
    );

    expect(review.access.canAct).toBe(expected);
    expect(review.access.canReview).toBe(expected);
  });

  it("exports only rows already filtered by the visibility read model", async () => {
    // ExcelJS 写缓冲区依赖真实定时器。
    jest.useRealTimers();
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
    const service = new PaymentReadService({} as never, {} as never, undefined, audit as never, undefined, downloadAnomalyMonitor as never);
    const visibleRow = {
      id: "payment-1",
      paymentNo: "FK-001",
      contractRelationshipLabel: "下游合同",
      contractNo: "HT-001 · 幕墙分包合同",
      settlementNo: "合同累计结算",
      project: "总部综合楼",
      projectId: "project-1",
      contractId: "contract-1",
      signingParty: "四川建工智管建筑工程有限公司",
      counterparty: "=HYPERLINK(\"http://evil.example\")",
      requestedAmount: "¥1,000.00",
      approvalStatus: "已批待付",
      approvalTone: "warning",
      paymentStatus: "未付款",
      paymentTone: "default",
      currentNode: "待付款",
      ownerDepartment: "财务部",
      pendingOwner: "财务部",
      stalledFor: "1天",
      returnReason: "-",
      nextAction: "登记实付",
      lifecycleKind: "formal_record",
      ledgerView: "formal_ledger",
      lifecycleUpdatedAt: "2026-11-20T01:00:00.000Z",
      requestedAmountCents: "100000",
      paidAmountCents: "0",
      availableActions: [],
      blockedReasons: [],
      updatedAt: "2026/11/20 09:00:00"
    };
    jest.spyOn(service, "listRecent").mockResolvedValue({
      rows: [visibleRow],
      summary: { total: 1, pendingApproval: 0, orSign: 0, pendingPayment: 1, paid: 0 }
    } as never);

    const result = await service.exportLedger(["project-1"], "finance-user", {
      keyword: "幕墙",
      columns: "paymentNo,requestedAmountYuan"
    });

    // 导出只消费 listRecent 返回的可见行，不自行扩大范围。
    expect(service.listRecent).toHaveBeenCalledWith(undefined, ["project-1"], {
      all: true,
      actorUserId: "finance-user"
    });
    expect(audit.record).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        action: "payment.ledger.export",
        metadata: expect.objectContaining({
          exportedRows: 1,
          scope: "all_filtered_visible_payment_records",
          filters: expect.objectContaining({ keyword: "幕墙" })
        })
      })
    );

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.worksheets[0];
    const headers = (sheet.getRow(1).values as unknown[]).slice(1) as string[];
    expect(headers).toEqual([
      "付款编号",
      "项目",
      "付款方（签约主体）",
      "收款方（相对方）",
      "申请金额（元）"
    ]);
    expect(sheet.getRow(2).getCell(1).value).toBe("FK-001");
    expect(sheet.getRow(2).getCell(4).value).toBe(
      "'=HYPERLINK(\"http://evil.example\")"
    );
    expect(sheet.getRow(2).getCell(5).value).toBe(1000);
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
      actorUserId: "finance-user",
      fileCount: 1,
      totalBytes: result.buffer.length,
      source: "ledger_export",
      targetLabel: "付款台账（1 行）"
    });
  }, 20_000);

  it("returns contract_advance application preview with effective total, agreement text, and 30% warning summary (#559)", async () => {
    const prisma = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-adv-1",
          contractId: "contract-adv-1",
          versionNo: 1,
          status: "effective",
          effectiveAt: new Date("2026-12-01T00:00:00.000Z"),
          amountCents: 100_000_000n,
          amountYuan: new Prisma.Decimal("1000000.0000"),
          amountLimitType: "capped",
          numericProtocolVersion: 2,
          settlementMode: "settlement_required",
          signingSubjectType: "our_company",
          paymentAgreementText: "签合同后付 20% 预付款，发货结算时自动抵扣"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-adv-1",
          projectId: "project-1",
          code: "HT-MAT-2026-001",
          name: "钢筋采购合同",
          contractTypeKey: "material_purchase",
          voidedAt: null
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "project-1", name: "一期项目" })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-adv-1",
          originalText: "旧条款原文"
        })
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-adv-paid",
            sourceType: "contract_advance",
            status: "paid",
            requestedAmountCents: 35_000_000n,
            approvedAmountCents: 35_000_000n,
            paidAmountCents: 35_000_000n,
            remainingWithdrawnCents: null
          }
        ])
      },
      $queryRaw: jest.fn((query: TemplateStringsArray | { strings?: readonly string[] }) => {
        const sql = Array.isArray(query)
          ? query.join(" ")
          : "strings" in query
            ? (query.strings ?? []).join(" ")
            : "";
        if (sql.includes("jg_read_text_payment_agreement_v1")) {
          return Promise.resolve([{ agreementText: "签合同后付 20% 预付款（补充协议更新）" }]);
        }
        return Promise.resolve([]);
      })
    };
    const service = new PaymentReadService(prisma as never);

    const preview = await service.getContractApplication("cv-adv-1", undefined, "contract_advance");

    expect(preview.paymentMode).toBe("contract_advance");
    expect(preview.paymentAgreementText).toBe("签合同后付 20% 预付款（补充协议更新）");
    expect(preview.advanceSummary).toMatchObject({
      unlimitedTotal: false,
      contractAmountCents: "100000000",
      contractOccupiedCents: "35000000",
      contractRemainingCents: "65000000",
      advancePaidCents: "35000000",
      warningThresholdRatioBps: 3000,
      warningThresholdAmountCents: "30000000"
    });
    expect(preview.advanceSummary?.currentWarning.exceedsThreshold).toBe(true);
    expect(preview.advanceSummary?.currentWarning.cumulativePercentText).toBe("35.00%");
    expect(preview.capacity.maxRequestableCents).toBe("65000000");
  });

  it("synthesizes read-only opening paid rows for confirmed simple historical takeovers without double-counting detailed rows or upward contracts", async () => {
    const activatedAt = new Date("2026-12-01T08:00:00.000Z");
    const prisma = {
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tk-simple-down",
            projectId: "proj-1",
            contractId: "c-simple-down",
            contractVersionId: "cv-simple-down",
            takeoverStatus: "confirmed",
            takeoverLevel: "A",
            historicalInitialSettlementId: "set-open-1",
            historicalPaidCents: 60_000_00n,
            historicalAdvancePaidCents: 10_000_00n,
            historicalProxyPaidCents: 5_000_00n,
            activatedAt
          },
          {
            id: "tk-detailed",
            projectId: "proj-1",
            contractId: "c-detailed",
            contractVersionId: "cv-detailed",
            takeoverStatus: "confirmed",
            takeoverLevel: "NONE",
            historicalInitialSettlementId: null,
            historicalPaidCents: 20_000_00n,
            historicalAdvancePaidCents: 0n,
            historicalProxyPaidCents: 0n,
            activatedAt
          },
          {
            id: "tk-simple-upward",
            projectId: "proj-1",
            contractId: "c-simple-upward",
            contractVersionId: "cv-simple-upward",
            takeoverStatus: "confirmed",
            takeoverLevel: "A",
            historicalInitialSettlementId: null,
            historicalPaidCents: 99_000_00n,
            historicalAdvancePaidCents: 0n,
            historicalProxyPaidCents: 0n,
            activatedAt
          },
          {
            id: "tk-voided",
            projectId: "proj-1",
            contractId: "c-voided",
            contractVersionId: "cv-simple-down",
            takeoverStatus: "confirmed",
            takeoverLevel: "A",
            historicalInitialSettlementId: null,
            historicalPaidCents: 88_000_00n,
            historicalAdvancePaidCents: 0n,
            historicalProxyPaidCents: 0n,
            activatedAt
          }
        ])
      },
      contractTakeoverHistoricalPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "hp-1",
            takeoverId: "tk-detailed",
            rowKey: "r1",
            sequenceNo: 1,
            amountCents: 20_000_00n,
            paidAt: activatedAt,
            status: "activated",
            activatedAt,
            updatedAt: activatedAt
          }
        ])
      },
      contractTakeoverHistoricalPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "set-open-1",
            code: "HT-OPEN-tk-simple-down",
            sourceType: "historical_takeover"
          }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "成都示范项目" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-simple-down",
            code: "HT-2026-011",
            name: "外墙幕墙合同",
            companyEntityName: "四川建工一公司",
            counterparty: "幕墙工程公司"
          },
          {
            id: "c-detailed",
            code: "HT-2026-012",
            name: "土石方分包合同",
            companyEntityName: "四川建工一公司",
            counterparty: "土方公司"
          },
          {
            id: "c-simple-upward",
            code: "DS-2026-001",
            name: "对上主合同",
            companyEntityName: "四川建工一公司",
            counterparty: "四川建工一公司"
          },
          {
            id: "c-voided",
            code: "HT-2026-VOID",
            name: "已作废历史合同",
            companyEntityName: "四川建工一公司",
            counterparty: "作废分包方",
            voidedAt: activatedAt
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-simple-down",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            companyEntityVersionId: "cv-1",
            companyEntityNameSnapshot: "四川建工一公司",
            affiliateAssignmentId: null,
            affiliateBusinessPartyVersionId: null,
            affiliateNameSnapshot: null,
            draftData: {
              historicalTakeover: true,
              relationship: "inside",
              simpleTakeover: { entry: "simple_takeover" }
            }
          },
          {
            id: "cv-detailed",
            signingSubjectType: "affiliate",
            companyEntityIdSnapshot: null,
            companyEntityVersionId: null,
            companyEntityNameSnapshot: null,
            affiliateAssignmentId: "aff-1",
            affiliateBusinessPartyVersionId: "bpv-1",
            affiliateNameSnapshot: "施工企业甲",
            draftData: null
          },
          {
            id: "cv-simple-upward",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            companyEntityVersionId: "cv-1",
            companyEntityNameSnapshot: "四川建工一公司",
            affiliateAssignmentId: null,
            affiliateBusinessPartyVersionId: null,
            affiliateNameSnapshot: null,
            draftData: {
              historicalTakeover: true,
              relationship: "upward",
              simpleTakeover: { entry: "simple_takeover" }
            }
          }
        ])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      effectiveRoleKeysByProject: jest
        .fn()
        .mockResolvedValue(new Map([["proj-1", ["finance_director"]]]))
    };
    const service = new PaymentReadService(prisma as never, visibility as never);

    const ledger = await service.listLedger({ view: "formal_ledger" }, ["proj-1"], "u-finance");

    // Detailed row (20k) + simple opening paid row (60k + 10k + 5k = 75k); upward (99k) excluded!
    expect(ledger.rows).toHaveLength(2);
    const openingRow = ledger.rows.find((row) => row.id === "simple-opening-paid:tk-simple-down");
    expect(openingRow).toMatchObject({
      paymentNo: "HT-2026-011 · 历史期初已付",
      settlementNo: "HT-2026-011 · 历史期初",
      sourceType: "historical_takeover",
      sourceLabel: "历史接管期初",
      requestedAmount: "¥75,000.00",
      requestedAmountCents: "7500000",
      paidAmountCents: "7500000",
      approvalStatus: "无需审批",
      paymentStatus: "已付款",
      paymentMatter: "历史接管期初已付（含历史预付、含总包代付）",
      detailPath: "/历史合同接管?projectId=proj-1&takeoverId=tk-simple-down"
    });
    expect(openingRow?.settlementNo).not.toContain("HT-OPEN-");
    const detailedRow = ledger.rows.find((row) => row.id === "hp-1");
    expect(detailedRow).toMatchObject({
      paymentNo: "历史实付-1",
      paidAmountCents: "2000000",
      signingParty: "施工企业甲",
      detailPath: "/历史合同接管?projectId=proj-1&takeoverId=tk-detailed"
    });
    expect(ledger.statistics.formalPaidAmountCents).toBe("9500000");

    // Keyword filter matches readable paymentNo "历史期初已付"
    const filtered = await service.listLedger(
      { view: "formal_ledger", keyword: "历史期初已付" },
      ["proj-1"],
      "u-finance"
    );
    expect(filtered.rows.map((row) => row.id)).toEqual(["simple-opening-paid:tk-simple-down"]);
  });

  it("enforces visibleProjectIds and payment.create role in getContractApplication and getAffiliateContractApplication (P1-1)", async () => {
    const prisma = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-b",
          contractId: "contract-b",
          status: "effective"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-b",
          projectId: "project-b",
          contractTypeKey: "generic_contract"
        })
      }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["project-a"]),
      effectiveRoleKeys: jest.fn().mockResolvedValue(["employee"])
    };
    const service = new PaymentReadService(prisma as never, visibility as never);

    await expect(
      service.getContractApplication("cv-b", undefined, undefined, "user-1")
    ).rejects.toThrow("当前账号无权查看该项目的付款申请信息");

    await expect(
      service.getContractApplication("cv-b", undefined, "contract_advance", "user-1")
    ).rejects.toThrow("当前账号无权查看该项目的付款申请信息");

    await expect(
      service.getAffiliateContractApplication("project-b", "fact-1", "user-1")
    ).rejects.toThrow("当前账号无权查看该项目的付款申请信息");

    visibility.visibleProjectIds.mockResolvedValue(["project-b"]);
    await expect(
      service.getContractApplication("cv-b", undefined, undefined, "user-1")
    ).rejects.toThrow("当前账号缺少查看该项目付款申请额度所需的岗位权限");
  });

  it("P0-6: resolves signingParty and counterparty from contractVersion and affiliateContractFact in listLedger and Excel export", async () => {
    jest.useRealTimers();
    const updatedAt = new Date("2026-12-12T08:00:00.000Z");
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-in-aff",
            code: "FK-BW-001",
            projectId: "proj-1",
            contractId: "c-aff",
            contractVersionId: "cv-aff",
            settlementId: null,
            signedSettlementId: null,
            affiliateContractFactId: null,
            affiliateSettlementFactId: null,
            paymentTermsStageId: null,
            sourceType: "affiliate_direct_payment",
            paymentSubjectType: "affiliate",
            contractDueBasis: null,
            paymentMatter: "系统内表外直接付款",
            status: "approved_pending_payment",
            requestedAmountCents: 300_000n,
            approvedAmountCents: 300_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null,
            abandonReason: null,
            updatedAt
          },
          {
            id: "pay-standalone-aff",
            code: "FK-BW-002",
            projectId: "proj-1",
            contractId: null,
            contractVersionId: null,
            settlementId: null,
            signedSettlementId: null,
            affiliateContractFactId: "aff-fact-1",
            affiliateSettlementFactId: null,
            paymentTermsStageId: null,
            sourceType: "affiliate_direct_payment",
            paymentSubjectType: "affiliate",
            contractDueBasis: null,
            paymentMatter: "独立表外合同事实付款",
            status: "approved_pending_payment",
            requestedAmountCents: 200_000n,
            approvedAmountCents: 200_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null,
            abandonReason: null,
            updatedAt
          },
          {
            id: "pay-inside",
            code: "FK-BN-001",
            projectId: "proj-1",
            contractId: "c-inside",
            contractVersionId: "cv-inside",
            settlementId: null,
            signedSettlementId: null,
            affiliateContractFactId: null,
            affiliateSettlementFactId: null,
            paymentTermsStageId: null,
            sourceType: "contract_advance",
            paymentSubjectType: "our_company",
            contractDueBasis: null,
            paymentMatter: "表内合同预付款",
            status: "approved_pending_payment",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null,
            abandonReason: null,
            updatedAt
          }
        ])
      },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeoverHistoricalPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeoverHistoricalPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "成都示范项目" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-aff",
            code: "HT-BW-001",
            name: "表外土建合同",
            companyEntityName: null,
            counterparty: "成都宏泰劳务公司",
            voidedAt: null
          },
          {
            id: "c-inside",
            code: "HT-BN-001",
            name: "表内钢筋合同",
            companyEntityName: null,
            counterparty: "华西钢材供应公司",
            voidedAt: null
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-aff",
            signingSubjectType: "affiliate",
            companyEntityIdSnapshot: null,
            companyEntityVersionId: null,
            companyEntityNameSnapshot: null,
            affiliateAssignmentId: "aff-assign-1",
            affiliateBusinessPartyVersionId: "bpv-aff-1",
            affiliateNameSnapshot: "中铁总包施工企业",
            draftData: null
          },
          {
            id: "cv-inside",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            companyEntityVersionId: "co-v1",
            companyEntityNameSnapshot: "四川建工智管工程有限公司",
            affiliateAssignmentId: null,
            affiliateBusinessPartyVersionId: null,
            affiliateNameSnapshot: null,
            draftData: null
          }
        ])
      },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "aff-fact-1",
            ledgerId: "ledger-1",
            externalContractReference: "EXT-2026-009",
            counterpartyName: "云南混凝土供应商",
            affiliateNameSnapshot: "云南建投施工企业"
          }
        ])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn().mockResolvedValue({}) }
    };
    const visibility = {
      effectiveRoleKeysByProject: jest
        .fn()
        .mockResolvedValue(new Map([["proj-1", ["finance_director"]]]))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new PaymentReadService(prisma as never, visibility as never, undefined, audit as never);

    const ledger = await service.listLedger({ view: "formal_ledger" }, ["proj-1"], "u-finance");
    expect(ledger.rows.find((row) => row.paymentNo === "FK-BW-001")).toMatchObject({
      signingParty: "中铁总包施工企业",
      counterparty: "成都宏泰劳务公司"
    });
    expect(ledger.rows.find((row) => row.paymentNo === "FK-BW-002")).toMatchObject({
      signingParty: "云南建投施工企业",
      counterparty: "云南混凝土供应商"
    });
    expect(ledger.rows.find((row) => row.paymentNo === "FK-BN-001")).toMatchObject({
      signingParty: "四川建工智管工程有限公司",
      counterparty: "华西钢材供应公司"
    });

    const exported = await service.exportLedger(["proj-1"], "u-finance", { view: "formal_ledger" });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.buffer as never);
    const sheet = workbook.getWorksheet("付款台账");
    expect(sheet).toBeDefined();
    const dataRows: string[] = [];
    sheet?.eachRow((row, rowNumber) => {
      const serialized = row.values ? JSON.stringify(row.values) : "";
      if (rowNumber > 1 && !serialized.includes("合计（不含待确定金额）")) {
        dataRows.push(serialized);
      }
    });
    const joined = dataRows.join("\n");
    expect(joined).toContain("中铁总包施工企业");
    expect(joined).toContain("成都宏泰劳务公司");
    expect(joined).toContain("云南建投施工企业");
    expect(joined).toContain("云南混凝土供应商");
    expect(joined).toContain("四川建工智管工程有限公司");
    expect(joined).not.toContain("待确定");
  });

  it("advances executionSteps accurately with remainingWithdrawnCents and voucher presence, and whitelists only payment_finance_archive in paymentEvidenceFiles (P0-22)", async () => {
    const fileObjectFindMany = jest.fn().mockResolvedValue([
      {
        id: "file-voucher-1",
        originalName: "FK-2026-0393-银行回单.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1024,
        uploadedByUserId: "u-cashier",
        createdAt: new Date("2026-12-20T01:05:00.000Z")
      },
      {
        id: "file-finance-1",
        originalName: "FK-2026-0393-财务入账凭证.pdf",
        mimeType: "application/pdf",
        sizeBytes: 2048,
        uploadedByUserId: "u-finance",
        createdAt: new Date("2026-12-20T01:10:00.000Z")
      }
    ]);
    const userFindMany = jest.fn().mockResolvedValue([
      { id: "u-cashier", name: "出纳甲" },
      { id: "u-finance", name: "财务乙" }
    ]);
    const queryRaw = jest.fn().mockResolvedValue([
      { id: "pdf-approval", fileId: "file-approval-1", templateKey: "approval_form", createdAt: new Date("2026-12-20T01:00:00.000Z") },
      { id: "pdf-settlement", fileId: "file-settlement-1", templateKey: "settlement_approval_latest", createdAt: new Date("2026-12-20T01:01:00.000Z") },
      { id: "pdf-spot", fileId: "file-spot-1", templateKey: "spot_procurement_approval_original_v1", createdAt: new Date("2026-12-20T01:02:00.000Z") }
    ]);
    const service = new PaymentReadService(
      {
        $queryRaw: queryRaw,
        fileObject: { findMany: fileObjectFindMany },
        user: { findMany: userFindMany }
      } as never
    );

    const internals = service as unknown as {
      executionSteps: (
        status: string,
        paidAmountCents: bigint,
        payableAmountCents: bigint,
        financeRecordedAmountCents?: bigint,
        options?: {
          remainingWithdrawnCents?: bigint | null;
          hasExecutionVoucher?: boolean;
          allExecutionsHaveVoucher?: boolean;
        }
      ) => Array<{ label: string; status: string; tone: string }>;
      paymentEvidenceFiles: (
        payment: { id: string; projectId: string; contractId: string },
        executions: Array<{ id: string; voucherFileId: string | null }>
      ) => Promise<Array<{ recordId: string; fileId: string; purpose: string; statusLabel: string; canDownload: boolean; disabledReason: string | null }>>;
    };

    const paidNoVoucherSteps = internals.executionSteps("paid", 1000000n, 1000000n, 0n);
    expect(paidNoVoucherSteps[0]).toMatchObject({ label: "已批待付", status: "已完成", tone: "success" });
    expect(paidNoVoucherSteps[1]).toMatchObject({ label: "出纳付款登记", status: "已完成", tone: "success" });
    expect(paidNoVoucherSteps[2]).toMatchObject({ label: "付款凭证上传", status: "待补传", tone: "warning" });
    expect(paidNoVoucherSteps[4]).toMatchObject({ label: "付款完成", status: "已完成", tone: "success" });

    const paidWithVoucherSteps = internals.executionSteps("paid", 1000000n, 1000000n, 1000000n, {
      hasExecutionVoucher: true,
      allExecutionsHaveVoucher: true
    });
    expect(paidWithVoucherSteps[2]).toMatchObject({ label: "付款凭证上传", status: "已上传", tone: "success" });
    expect(paidWithVoucherSteps[3]).toMatchObject({ label: "财务入账", status: "已入账", tone: "success" });

    const partialVoucherSteps = internals.executionSteps("partially_paid", 600000n, 1000000n, 0n, {
      hasExecutionVoucher: true,
      allExecutionsHaveVoucher: false
    });
    expect(partialVoucherSteps[0]).toMatchObject({ label: "已批待付", status: "已完成", tone: "success" });
    expect(partialVoucherSteps[1]).toMatchObject({ label: "出纳付款登记", status: "已部分登记", tone: "primary" });
    expect(partialVoucherSteps[2]).toMatchObject({ label: "付款凭证上传", status: "部分已上传（待补传）", tone: "warning" });
    expect(partialVoucherSteps[4]).toMatchObject({ label: "付款完成", status: "未完成", tone: "danger" });

    const withdrawnPartialSteps = internals.executionSteps("partially_paid", 400000n, 1000000n, 0n, {
      remainingWithdrawnCents: 600000n,
      hasExecutionVoucher: true,
      allExecutionsHaveVoucher: true
    });
    expect(withdrawnPartialSteps[1]).toMatchObject({ label: "出纳付款登记", status: "已登记（余款已撤回）", tone: "success" });
    expect(withdrawnPartialSteps[2]).toMatchObject({ label: "付款凭证上传", status: "已上传", tone: "success" });
    expect(withdrawnPartialSteps[3]).toMatchObject({ label: "财务入账", status: "待处理", tone: "primary" });
    expect(withdrawnPartialSteps[4]).toMatchObject({ label: "付款完成", status: "余款已撤回（已结束）", tone: "default" });

    const withdrawnZeroPaidSteps = internals.executionSteps("approved_pending_payment", 0n, 1000000n, 0n, {
      remainingWithdrawnCents: 1000000n,
      hasExecutionVoucher: false,
      allExecutionsHaveVoucher: false
    });
    expect(withdrawnZeroPaidSteps[1]).toMatchObject({ label: "出纳付款登记", status: "无需付款（余款已撤回）", tone: "default" });
    expect(withdrawnZeroPaidSteps[2]).toMatchObject({ label: "付款凭证上传", status: "无需上传", tone: "default" });
    expect(withdrawnZeroPaidSteps[3]).toMatchObject({ label: "财务入账", status: "无需入账", tone: "default" });
    expect(withdrawnZeroPaidSteps[4]).toMatchObject({ label: "付款完成", status: "余款已撤回（已结束）", tone: "default" });

    // Only approval-form PDFs present -> excluded cleanly without wasted file/user DB lookups
    const approvalOnlyEvidence = await internals.paymentEvidenceFiles(
      { id: "p-1", projectId: "proj-1", contractId: "c-1" },
      []
    );
    expect(approvalOnlyEvidence).toEqual([]);
    expect(fileObjectFindMany).not.toHaveBeenCalled();
    expect(userFindMany).not.toHaveBeenCalled();

    // Mixed approval forms + superseded finance archive + active payment_finance_archive + execution voucher
    queryRaw.mockResolvedValueOnce([
      { id: "pdf-approval", fileId: "file-approval-1", templateKey: "approval_form", createdAt: new Date("2026-12-20T01:00:00.000Z") },
      { id: "pdf-settlement", fileId: "file-settlement-1", templateKey: "settlement_approval_latest", createdAt: new Date("2026-12-20T01:01:00.000Z") },
      { id: "pdf-spot", fileId: "file-spot-1", templateKey: "spot_procurement_approval_original_v1", createdAt: new Date("2026-12-20T01:02:00.000Z") },
      { id: "pdf-superseded", fileId: "file-superseded-1", templateKey: "payment_finance_archive__superseded", createdAt: new Date("2026-12-20T01:03:00.000Z") },
      { id: "pdf-finance", fileId: "file-finance-1", templateKey: "payment_finance_archive", createdAt: new Date("2026-12-20T01:10:00.000Z") }
    ]);
    const mixedEvidence = await internals.paymentEvidenceFiles(
      { id: "p-1", projectId: "proj-1", contractId: "c-1" },
      [{ id: "exec-1", voucherFileId: "file-voucher-1" }]
    );
    expect(fileObjectFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["file-voucher-1", "file-finance-1"] } },
      select: { id: true, originalName: true, mimeType: true, sizeBytes: true, uploadedByUserId: true, createdAt: true }
    });
    expect(mixedEvidence).toEqual([
      expect.objectContaining({
        recordId: "exec-1",
        fileId: "file-voucher-1",
        purpose: "付款凭证",
        statusLabel: "已上传",
        canDownload: true,
        disabledReason: null
      }),
      expect.objectContaining({
        recordId: "pdf-finance",
        fileId: "file-finance-1",
        purpose: "财务入账凭证 PDF",
        statusLabel: "已入账留存",
        canDownload: true,
        disabledReason: null
      })
    ]);

    const labelInternals = service as unknown as {
      allocationTypeLabel: (allocationType: string) => string;
      paymentPdfPurposeLabel: (templateKey: string) => string;
    };
    expect(labelInternals.allocationTypeLabel("settlement")).toBe("结算款付款分摊");
    expect(labelInternals.allocationTypeLabel("historical_advance")).toBe("历史预付款抵扣");
    expect(labelInternals.allocationTypeLabel("abnormal_overpay")).toBe("超额付款待核对");
    expect(labelInternals.allocationTypeLabel("unknown_alloc")).toBe("其他分摊/抵扣");
    expect(labelInternals.paymentPdfPurposeLabel("custom_internal_template")).toBe("财务入账凭证 PDF");
  });

  it("exposes serialV1 withdrawApprovalContext only to applicant before first approval, hides it from non-applicants and after approval, and re-exposes on resubmitted round", async () => {
    const freshSerialNodes = [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
    ];
    const buildSerialDetailService = (opts: {
      instanceId?: string;
      currentNodeIndex?: number;
      frozenNodes?: unknown;
      approveLog?: { id: string; action: string; actorUserId?: string; createdAt: Date } | null;
      roleKeys?: string[];
    } = {}) => {
      const approval = {
        id: opts.instanceId ?? "serial-round-1",
        flowType: "payment.approve",
        businessType: "payment_request",
        businessId: "payment-serial-1",
        status: "in_progress",
        currentNodeIndex: opts.currentNodeIndex ?? 0,
        frozenNodes: opts.frozenNodes ?? freshSerialNodes,
        applicantUserId: "applicant-1",
        createdAt: new Date("2026-12-23T01:00:00.000Z"),
        updatedAt: new Date("2026-12-23T01:00:00.000Z")
      };
      const prisma = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: approval.id }]),
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "payment-serial-1",
            projectId: "project-1",
            contractId: "contract-1",
            contractVersionId: "contract-version-1",
            settlementId: "settlement-1",
            paymentTermsVersionId: "terms-version-1",
            paymentTermsStageId: null,
            paymentPlanId: null,
            code: "FK-SER-READ-1",
            status: "approval_pending",
            requestedAmountCents: 10_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n,
            updatedAt: new Date("2026-12-23T01:00:00.000Z")
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", code: "PRJ-1", name: "测试项目" }) },
        contract: { findUnique: jest.fn().mockResolvedValue({ id: "contract-1", code: "HT-1", name: "测试合同" }) },
        settlement: { findUnique: jest.fn().mockResolvedValue({ id: "settlement-1", code: "JS-1", periodLabel: "本期", status: "effective" }) },
        contractVersion: { findUnique: jest.fn().mockResolvedValue({ id: "contract-version-1", versionNo: 1 }) },
        paymentTermsVersion: { findUnique: jest.fn().mockResolvedValue({ id: "terms-version-1", versionNo: 1 }) },
        paymentTermsStage: { findFirst: jest.fn().mockResolvedValue(null) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        financeRecord: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue(approval),
          findMany: jest.fn().mockResolvedValue([approval])
        },
        approvalActionLog: {
          findFirst: jest.fn().mockResolvedValue(opts.approveLog ?? null),
          findMany: jest.fn().mockResolvedValue(opts.approveLog ? [opts.approveLog] : [])
        },
        user: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const projectVisibility = {
        effectiveRoleKeys: jest.fn().mockResolvedValue(opts.roleKeys ?? ["contract_staff"])
      };
      return new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);
    };

    // 1. Applicant before first approval -> gets withdrawApprovalContext and enabled withdraw_approval
    const applicantDetail = await buildSerialDetailService().getDetail("payment-serial-1", undefined, "applicant-1");
    expect(applicantDetail.withdrawApprovalContext).toEqual({ expectedApprovalInstanceId: "serial-round-1" });
    expect(applicantDetail.availableActions.find((a) => a.key === "withdraw_approval")?.enabled).toBe(true);

    // 2. Non-applicant even with payment.create role (contract_director) -> no withdrawApprovalContext and disabled withdraw_approval
    const otherDetail = await buildSerialDetailService({ roleKeys: ["contract_director"] }).getDetail("payment-serial-1", undefined, "other-director");
    expect(otherDetail.withdrawApprovalContext).toBeUndefined();
    expect(otherDetail.availableActions.find((a) => a.key === "withdraw_approval")?.enabled).toBe(false);

    // 3. Applicant after first approver approved -> no withdrawApprovalContext and disabled withdraw_approval
    const afterApprovalDetail = await buildSerialDetailService({
      currentNodeIndex: 1,
      frozenNodes: [
        { ...freshSerialNodes[0], approvedRoleKeys: ["project_manager"] },
        freshSerialNodes[1]
      ],
      approveLog: {
        id: "log-approve-1",
        action: "approve",
        actorUserId: "pm-1",
        createdAt: new Date("2026-12-23T01:05:00.000Z")
      }
    }).getDetail("payment-serial-1", undefined, "applicant-1");
    expect(afterApprovalDetail.withdrawApprovalContext).toBeUndefined();
    expect(afterApprovalDetail.availableActions.find((a) => a.key === "withdraw_approval")?.enabled).toBe(false);

    // 4. Fresh resubmitted round -> applicant gets new withdrawApprovalContext again
    const resubmittedDetail = await buildSerialDetailService({ instanceId: "serial-round-2" }).getDetail("payment-serial-1", undefined, "applicant-1");
    expect(resubmittedDetail.withdrawApprovalContext).toEqual({ expectedApprovalInstanceId: "serial-round-2" });
    expect(resubmittedDetail.availableActions.find((a) => a.key === "withdraw_approval")?.enabled).toBe(true);
  });

  it("deducts historicalAdvanceDeductedCents in simpleOpeningPaidRows, returns statistics.partiallyPaid, resolves English status alias, and deducts convertedTemporaryAdvanceCents in getContractApplication", async () => {
    const activatedAt = new Date("2026-12-01T00:00:00.000Z");
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-part-1",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            settlementId: null,
            signedSettlementId: null,
            paymentTermsVersionId: "ptv-1",
            paymentPlanId: null,
            sourceType: "contract_due",
            code: "FK-PART-001",
            status: "partially_paid",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            paidAmountCents: 40_000n,
            paymentMatter: "进度款",
            createdAt: activatedAt,
            updatedAt: activatedAt
          }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tk-open-1",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            takeoverStatus: "confirmed",
            takeoverLevel: "A",
            historicalInitialSettlementId: null,
            historicalPaidCents: 50_000n,
            historicalAdvancePaidCents: 40_000n,
            historicalAdvanceDeductedCents: 30_000n,
            historicalProxyPaidCents: 5_000n,
            activatedAt,
            createdAt: activatedAt
          }
        ]),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      contractTakeoverHistoricalPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeoverHistoricalPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "测试项目" }]),
        findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目" })
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-1",
            projectId: "proj-1",
            code: "HT-001",
            name: "测试合同",
            counterparty: "测试乙方",
            companyEntityName: "测试甲方",
            voidedAt: null
          }
        ]),
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          projectId: "proj-1",
          code: "HT-001",
          temporaryCode: null,
          name: "测试合同",
          contractTypeKey: "generic_contract"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-1",
            contractId: "c-1",
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "测试甲方",
            affiliateNameSnapshot: null,
            draftData: null
          }
        ]),
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-1",
          contractId: "c-1",
          versionNo: 1,
          status: "effective",
          amountCents: 100_000n,
          amountLimitType: "capped",
          effectiveAt: activatedAt,
          settlementMode: "direct_payment",
          settlementModeConfirmedAt: activatedAt
        })
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      paymentPlan: { findMany: jest.fn().mockResolvedValue([]) },
      paymentPlanItem: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([{ id: "ptv-1", originalText: "按约定直接付款" }])
      },
      paymentTermsStage: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      temporaryContractAdvanceContractConversion: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 35_000n }])
      },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]),
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"])
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), visibility as never);

    // 1. P0-5: simpleOpeningPaidRows keeps full level-A historical advance paid (deduction by legacy Settlement never evaporates paid cash):
    //    50,000 + 40,000 + 5,000 = 95,000
    const ledger = await service.listLedger({ view: "formal_ledger" }, ["proj-1"], "u-fin");
    const openingRow = ledger.rows.find((row) => row.id === "simple-opening-paid:tk-open-1");
    expect(openingRow?.requestedAmountCents).toBe("95000");
    expect(openingRow?.paidAmountCents).toBe("95000");
    expect(ledger.statistics.partiallyPaid).toBe(1);

    // 2. English status alias "paid" filters to "已付款" rows (matches openingRow, excludes partially_paid)
    const paidOnly = await service.listLedger(
      { view: "formal_ledger", status: "paid" },
      ["proj-1"],
      "u-fin"
    );
    expect(paidOnly.rows.map((r) => r.id)).toEqual(["simple-opening-paid:tk-open-1"]);

    // 3. getContractApplication deducts convertedTemporaryAdvanceCents (35,000)
    prisma.paymentRequest.findMany.mockResolvedValueOnce([]);
    const appPreview = await service.getContractApplication("cv-1", "2026-12-05");
    expect(appPreview.genericContractCapacity?.contractOccupiedCents).toBe("35000");
    expect(appPreview.genericContractCapacity?.contractRemainingCents).toBe("65000");
  });

  it("exposes paymentId, real payerCompanyName, counterparty bank info, applicantName, masks HT-OPEN-* UUIDs, and omits non-approver noise from blockedReasons", async () => {
    const createdAt = new Date("2026-12-20T02:00:00.000Z");
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pay-uuid-99",
          code: "FK-2026-9999",
          projectId: "project-1",
          settlementId: "set-open-1",
          signedSettlementId: null,
          sourceType: "settlement",
          contractDueBasis: null,
          contractId: "contract-1",
          contractVersionId: "cv-1",
          paymentTermsVersionId: "ptv-1",
          paymentTermsStageId: null,
          affiliateContractFactId: null,
          affiliateSettlementFactId: null,
          paymentPlanId: null,
          paymentSubjectType: "our_company",
          status: "approval_pending",
          requestedAmountCents: 150_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n,
          remainingWithdrawnCents: null,
          paymentMatter: "主体结构进度款",
          amountCalculationExplanation: "按期初结算余款支付",
          createdAt,
          updatedAt: createdAt
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          name: "星城建设一期项目",
          generalContractorCompanyEntityId: "ent-1"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-088",
          name: "主体结构劳务分包合同",
          counterparty: "鑫达建筑劳务有限公司",
          companyEntityId: "ent-1",
          companyEntityName: "中建星城建设集团有限公司"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-1",
          versionNo: 1,
          status: "effective",
          amountLimitType: "fixed",
          companyEntityNameSnapshot: "中建星城建设集团有限公司",
          draftData: null
        })
      },
      contractPartySnapshot: {
        findMany: jest.fn().mockResolvedValue([
          {
            roleKey: "party_a",
            snapshot: { name: "中建星城建设集团有限公司" }
          },
          {
            roleKey: "party_b",
            snapshot: {
              name: "鑫达建筑劳务有限公司",
              bankAccountName: "鑫达建筑劳务有限公司",
              bankName: "中国建设银行长沙分行",
              bankAccount: "43001234567890001122"
            }
          }
        ])
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "set-open-1",
          code: "HT-OPEN-3448efa2-6867-4e61-82a7-9092fe57bbdc",
          periodLabel: "历史接管期初",
          status: "effective",
          sourceType: "historical_takeover"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "set-open-1",
            code: "HT-OPEN-3448efa2-6867-4e61-82a7-9092fe57bbdc",
            periodLabel: "历史接管期初"
          }
        ])
      },
      paymentTermsVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "ptv-1", versionNo: 1, originalText: "按进度付款" })
      },
      paymentTermsStage: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      financeRecord: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "alloc-1",
            paymentExecutionId: "exec-1",
            settlementId: "set-open-1",
            stageName: "进度款",
            stageType: "progress",
            allocationType: "settlement_payment",
            amountCents: 150_000n,
            allocationOrder: 0
          }
        ])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "inst-99",
          status: "in_progress",
          currentNodeIndex: 0,
          applicantUserId: "user-applicant",
          frozenNodes: [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [] }],
          createdAt,
          updatedAt: createdAt
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "inst-99",
            status: "in_progress",
            currentNodeIndex: 0,
            applicantUserId: "user-applicant",
            frozenNodes: [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [] }],
            createdAt,
            updatedAt: createdAt
          }
        ])
      },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "user-applicant", name: "张经办" }),
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"])
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);
    const detail = await service.getDetail("FK-2026-9999", undefined, "user-applicant");

    expect(detail.id).toBe("FK-2026-9999");
    expect(detail.paymentId).toBe("pay-uuid-99");
    expect(detail.projectName).toBe("星城建设一期项目");
    expect(detail.contractId).toBe("contract-1");
    expect(detail.contractCode).toBe("HT-2026-088");
    expect(detail.contractName).toBe("主体结构劳务分包合同");
    expect(detail.payerCompanyName).toBe("中建星城建设集团有限公司");
    expect(detail.payeeName).toBe("鑫达建筑劳务有限公司");
    expect(detail.payeeAccountName).toBe("鑫达建筑劳务有限公司");
    expect(detail.payeeBankName).toBe("中国建设银行长沙分行");
    expect(detail.payeeBankAccount).toBe("43001234567890001122");
    expect(detail.applicantName).toBe("张经办");
    expect(detail.submittedAt).toBe(createdAt.toISOString());
    expect(detail.paymentMatter).toBe("主体结构进度款");
    expect(detail.amountCalculationExplanation).toBe("按期初结算余款支付");
    expect(detail.title).toContain("主体结构劳务分包合同");
    expect(JSON.stringify(detail.baseInfo)).not.toContain("HT-OPEN-");
    expect(detail.baseInfo).toContainEqual({ label: "关联结算", value: "HT-2026-088 · 历史期初结算" });
    expect(detail.baseInfo).toContainEqual({ label: "本笔已付金额", value: "¥0.00" });
    expect(detail.executionAllocations[0]?.settlementNo).toBe("HT-2026-088 · 历史期初结算");
    expect(JSON.stringify(detail.chainLinks)).not.toContain("HT-OPEN-");
    expect(detail.blockedReasons).toEqual([]);
    expect(detail.disabledReasons).toEqual([]);
    expect(detail.availableActions.some((a) => a.key === "remind_approval")).toBe(false);
  });

  it("filters #682 Option A and v2 takeover-root upward contracts out of historicalRows in payment ledger", async () => {
    const activatedAt = new Date("2026-10-05T00:00:00.000Z");
    const upwardDraft = {
      historicalTakeover: true,
      relationship: "upward",
      simpleTakeover: { entry: "simple_takeover" },
      historicalUpwardAuthority: {
        companyEntityId: "comp-1",
        companyEntityVersionId: "comp-v1",
        companyName: "我方公司",
        affiliate: { assignmentId: "aff-1", businessPartyVersionId: "bp-v1", name: "总包方" }
      }
    };
    const versions = new Map<string, Record<string, unknown>>([
      ["cv-down", { id: "cv-down", signingSubjectType: "our_company", companyEntityNameSnapshot: "我方公司", draftData: { relationship: "inside" } }],
      ["cv-up-opt-a", { id: "cv-up-opt-a", signingSubjectType: "our_company", companyEntityNameSnapshot: "我方公司", draftData: upwardDraft }],
      ["cv-up-v2", { id: "cv-up-v2", signingSubjectType: "our_company", companyEntityNameSnapshot: "我方公司", draftData: {} }],
      ["cv-up-v1-root", { id: "cv-up-v1-root", signingSubjectType: "our_company", companyEntityNameSnapshot: "我方公司", draftData: upwardDraft }]
    ]);
    const takeovers = [
      {
        id: "tk-down",
        projectId: "project-1",
        contractId: "c-down",
        contractVersionId: "cv-down",
        takeoverStatus: "confirmed",
        takeoverLevel: "A",
        historicalInitialSettlementId: null,
        historicalPaidCents: 70_000n,
        historicalAdvancePaidCents: 0n,
        historicalAdvanceDeductedCents: 0n,
        historicalProxyPaidCents: 0n,
        activatedAt,
        createdAt: activatedAt
      },
      {
        id: "tk-up-opt-a",
        projectId: "project-1",
        contractId: "c-up-opt-a",
        contractVersionId: "cv-up-opt-a",
        takeoverStatus: "confirmed",
        takeoverLevel: "A",
        historicalInitialSettlementId: null,
        historicalPaidCents: 90_000n,
        historicalAdvancePaidCents: 0n,
        historicalAdvanceDeductedCents: 0n,
        historicalProxyPaidCents: 0n,
        activatedAt,
        createdAt: activatedAt
      },
      {
        id: "tk-up-v2",
        projectId: "project-1",
        contractId: "c-up-v2",
        contractVersionId: "cv-up-v2",
        takeoverStatus: "confirmed",
        takeoverLevel: "A",
        historicalInitialSettlementId: null,
        historicalPaidCents: 80_000n,
        historicalAdvancePaidCents: 0n,
        historicalAdvanceDeductedCents: 0n,
        historicalProxyPaidCents: 0n,
        activatedAt,
        createdAt: activatedAt
      }
    ];
    const prisma = {
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: {
        findMany: jest.fn(async (args?: { where?: { contractId?: { in: string[] } } }) => {
          if (args?.where?.contractId?.in) {
            return [
              { contractId: "c-down", contractVersionId: "cv-down" },
              { contractId: "c-up-opt-a", contractVersionId: "cv-up-opt-a" },
              { contractId: "c-up-v2", contractVersionId: "cv-up-v1-root" }
            ];
          }
          return takeovers;
        })
      },
      contractTakeoverHistoricalPayment: {
        findMany: jest.fn().mockResolvedValue([
          { id: "hp-down", takeoverId: "tk-down", sequenceNo: 1, amountCents: 70_000n, status: "activated", activatedAt, createdAt: activatedAt, updatedAt: activatedAt },
          { id: "hp-up-a", takeoverId: "tk-up-opt-a", sequenceNo: 1, amountCents: 90_000n, status: "activated", activatedAt, createdAt: activatedAt, updatedAt: activatedAt },
          { id: "hp-up-v2", takeoverId: "tk-up-v2", sequenceNo: 1, amountCents: 80_000n, status: "activated", activatedAt, createdAt: activatedAt, updatedAt: activatedAt }
        ])
      },
      contractTakeoverHistoricalPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map((id) => versions.get(id)).filter(Boolean)
        )
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "总部综合楼" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-down", code: "HT-DOWN-1", name: "下游采购合同", counterparty: "供应商", voidedAt: null },
          { id: "c-up-opt-a", code: "HT-UP-A", name: "对上总包合同A", counterparty: "施工企业甲", voidedAt: null },
          { id: "c-up-v2", code: "HT-UP-V2", name: "对上总包合同V2", counterparty: "施工企业乙", voidedAt: null }
        ])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const service = new PaymentReadService(
      withSignedAgreementLookup(prisma),
      { effectiveRoleKeys: async () => ["finance_staff"] } as never
    );

    const ledger = await service.listLedger(
      { view: "formal_ledger", page: 1, pageSize: 20 },
      ["project-1"],
      "finance-user"
    );

    expect(ledger.rows.map((row) => row.id)).toEqual(["hp-down"]);
  });

  it("blocks upward contracts (Option A and v2 takeover root) at payment preview in getContractApplication and getContractAdvanceApplication", async () => {
    const upwardDraft = {
      historicalTakeover: true,
      relationship: "upward",
      simpleForm: { contractRelationship: "upward" }
    };
    const effectiveAt = new Date("2026-10-01T00:00:00.000Z");

    for (const scenario of [
      { draftData: upwardDraft, takeoverRoot: undefined },
      { draftData: {}, takeoverRoot: upwardDraft }
    ]) {
      const prisma = {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cv-up-2",
            contractId: "c-up-1",
            status: "effective",
            effectiveAt,
            signingSubjectType: "our_company",
            settlementMode: "direct_payment",
            settlementModeConfirmedAt: effectiveAt,
            draftData: scenario.draftData
          }),
          findMany: jest.fn().mockResolvedValue(
            scenario.takeoverRoot ? [{ id: "cv-up-v1", draftData: scenario.takeoverRoot }] : []
          )
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "c-up-1",
            projectId: "proj-1",
            contractTypeKey: "labor_subcontract",
            voidedAt: null
          })
        },
        contractTakeover: {
          findMany: jest.fn().mockResolvedValue(
            scenario.takeoverRoot
              ? [{ contractId: "c-up-1", contractVersionId: "cv-up-v1" }]
              : []
          )
        }
      };
      const service = new PaymentReadService(
        withSignedAgreementLookup(prisma),
        {
          visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
          effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"])
        } as never
      );

      await expect(
        service.getContractApplication("cv-up-2", undefined, undefined, "user-1")
      ).rejects.toThrow("对上合同为施工企业向我方拨款合同，不支持下游付款或资金计划业务");

      await expect(
        service.getContractApplication("cv-up-2", undefined, "contract_advance", "user-1")
      ).rejects.toThrow("对上合同为施工企业向我方拨款合同，不支持下游付款或资金计划业务");
    }
  });

  it("exposes contractTypeLabel and paymentSourceLabel across settlement, advance, direct, affiliate, and historical takeover ledger rows", async () => {
    const now = new Date("2026-12-27T04:00:00.000Z");
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-set",
            projectId: "project-1",
            contractId: "c-mat",
            contractVersionId: "cv-mat",
            settlementId: "set-1",
            signedSettlementId: null,
            affiliateContractFactId: null,
            affiliateSettlementFactId: null,
            sourceType: "settlement",
            paymentSubjectType: "our_company",
            code: "FK-SET-01",
            status: "approved_pending_payment",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            paidAmountCents: 0n,
            paymentMatter: "材料一期结算款",
            createdAt: now,
            updatedAt: now
          },
          {
            id: "pay-adv",
            projectId: "project-1",
            contractId: "c-eq",
            contractVersionId: "cv-eq",
            settlementId: null,
            signedSettlementId: null,
            affiliateContractFactId: null,
            affiliateSettlementFactId: null,
            sourceType: "contract_advance",
            paymentSubjectType: "our_company",
            code: "FK-ADV-01",
            status: "approved_pending_payment",
            requestedAmountCents: 50_000n,
            approvedAmountCents: 50_000n,
            paidAmountCents: 0n,
            paymentMatter: "设备进场预付",
            createdAt: now,
            updatedAt: now
          },
          {
            id: "pay-due",
            projectId: "project-1",
            contractId: "c-direct",
            contractVersionId: "cv-direct",
            settlementId: null,
            signedSettlementId: null,
            affiliateContractFactId: null,
            affiliateSettlementFactId: null,
            sourceType: "contract_due",
            paymentSubjectType: "our_company",
            code: "FK-DUE-01",
            status: "approved_pending_payment",
            requestedAmountCents: 30_000n,
            approvedAmountCents: 30_000n,
            paidAmountCents: 0n,
            paymentMatter: "按约定节点直付",
            createdAt: now,
            updatedAt: now
          },
          {
            id: "pay-aff-set",
            projectId: "project-1",
            contractId: null,
            contractVersionId: null,
            settlementId: null,
            signedSettlementId: null,
            affiliateContractFactId: "aff-fact-1",
            affiliateSettlementFactId: "aff-set-1",
            sourceType: "affiliate_settlement_fact",
            paymentSubjectType: "affiliate",
            code: "FK-AFF-SET",
            status: "approved_pending_payment",
            requestedAmountCents: 80_000n,
            approvedAmountCents: 80_000n,
            paidAmountCents: 0n,
            paymentMatter: "表外劳务结算付款",
            createdAt: now,
            updatedAt: now
          },
          {
            id: "pay-aff-direct",
            projectId: "project-1",
            contractId: null,
            contractVersionId: null,
            settlementId: null,
            signedSettlementFactId: null,
            affiliateContractFactId: "aff-fact-2",
            affiliateSettlementFactId: null,
            sourceType: "affiliate_direct_payment",
            paymentSubjectType: "affiliate",
            code: "FK-AFF-DIR",
            status: "approved_pending_payment",
            requestedAmountCents: 60_000n,
            approvedAmountCents: 60_000n,
            paidAmountCents: 0n,
            paymentMatter: "表外专业分包直付",
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "tk-1",
            projectId: "project-1",
            contractId: "c-mat",
            contractVersionId: "cv-mat",
            takeoverStatus: "confirmed",
            takeoverLevel: "full",
            historicalInitialSettlementId: null,
            historicalPaidCents: 200_000n,
            historicalAdvancePaidCents: 0n,
            historicalAdvanceDeductedCents: 0n,
            historicalProxyPaidCents: 0n,
            activatedAt: now,
            createdAt: now
          }
        ])
      },
      contractTakeoverHistoricalPayment: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeoverHistoricalPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([{ id: "set-1", code: "JS-001" }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", name: "测试项目" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-mat", code: "HT-MAT", name: "钢筋采购合同", contractTypeKey: "material_purchase", companyEntityName: "建工总公司", counterparty: "钢材厂", voidedAt: null },
          { id: "c-eq", code: "HT-EQ", name: "机械租赁合同", contractTypeKey: "equipment_rental", companyEntityName: "建工总公司", counterparty: "租赁公司", voidedAt: null },
          { id: "c-direct", code: "HT-DIR", name: "咨询服务合同", contractTypeKey: "other", companyEntityName: "建工总公司", counterparty: "咨询机构", voidedAt: null }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cv-mat", signingSubjectType: "our_company", settlementMode: "settlement_required", companyEntityNameSnapshot: "建工总公司", affiliateNameSnapshot: null, draftData: {} },
          { id: "cv-eq", signingSubjectType: "our_company", settlementMode: "settlement_required", companyEntityNameSnapshot: "建工总公司", affiliateNameSnapshot: null, draftData: {} },
          { id: "cv-direct", signingSubjectType: "our_company", settlementMode: "direct_payment", companyEntityNameSnapshot: "建工总公司", affiliateNameSnapshot: null, draftData: {} }
        ])
      },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([
          { id: "aff-fact-1", ledgerId: "l-1", contractType: "labor_subcontract", externalContractReference: "BW-LB-01", counterpartyName: "劳务公司", affiliateNameSnapshot: "表外施工企业" },
          { id: "aff-fact-2", ledgerId: "l-2", contractType: "professional_subcontract", externalContractReference: "BW-PR-01", counterpartyName: "幕墙公司", affiliateNameSnapshot: "表外施工企业" }
        ])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([{ id: "aff-set-1", periodLabel: "2026年12月" }])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma));
    const ledger = await service.listRecent(50);

    expect(ledger.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ paymentNo: "FK-SET-01", contractTypeLabel: "材料采购", paymentSourceLabel: "结算付款" }),
        expect.objectContaining({ paymentNo: "FK-ADV-01", contractTypeLabel: "设备租赁", paymentSourceLabel: "合同预付款" }),
        expect.objectContaining({ paymentNo: "FK-DUE-01", contractTypeLabel: "直接付款合同", paymentSourceLabel: "按合同约定直付" }),
        expect.objectContaining({ paymentNo: "FK-AFF-SET", contractTypeLabel: "劳务分包", paymentSourceLabel: "表外结算付款" }),
        expect.objectContaining({ paymentNo: "FK-AFF-DIR", contractTypeLabel: "专业分包", paymentSourceLabel: "表外直接付款" }),
        expect.objectContaining({ id: "simple-opening-paid:tk-1", contractTypeLabel: "材料采购", paymentSourceLabel: "历史接管期初" })
      ])
    );
  });

  it("Wave 4A Item 5: aggregates confirmed ProjectAffiliatePaymentFact in getDetail, computes exact remaining (0 when paid), and hides our-company cashier record_execution form", async () => {
    const now = new Date("2026-12-20T08:00:00.000Z");

    const buildAffiliateDetailFixture = (params: {
      status: string;
      approvedAmountCents: bigint;
      paymentPaidAmountCents: bigint;
      facts: Array<{
        id: string;
        amountCents: bigint;
        effectDirection: string;
        paidAt: Date;
        createdAt: Date;
        externalPaymentReference: string | null;
        evidenceFileId: string | null;
      }>;
      actorRoles: string[];
    }) => {
      const prisma = {
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "pay-aff-1",
            code: "FK-AFF-001",
            projectId: "project-1",
            contractId: null,
            contractVersionId: null,
            paymentTermsVersionId: null,
            paymentTermsStageId: null,
            settlementId: null,
            signedSettlementId: null,
            affiliateContractFactId: "aff-contract-1",
            affiliateContractLedgerId: "aff-ledger-1",
            affiliateSettlementFactId: "aff-settle-1",
            sourceType: "affiliate_settlement_fact",
            paymentSubjectType: "affiliate",
            status: params.status,
            requestedAmountCents: params.approvedAmountCents,
            approvedAmountCents: params.approvedAmountCents,
            paidAmountCents: params.paymentPaidAmountCents,
            remainingWithdrawnCents: null,
            paymentPlanId: null,
            paymentMatter: "表外施工企业劳务结算款",
            amountCalculationExplanation: "按表外确认结算",
            createdAt: now,
            updatedAt: now
          })
        },
        projectAffiliateContractFact: {
          findUnique: jest.fn().mockResolvedValue({
            id: "aff-contract-1",
            ledgerId: "aff-ledger-1",
            projectId: "project-1",
            affiliateNameSnapshot: "华建施工集团",
            externalContractReference: "BW-2026-001",
            counterpartyName: "劳务分包单位",
            counterpartyVersionId: null,
            description: "表外劳务合同",
            approvalApplicationId: null
          })
        },
        projectAffiliateSettlementFact: {
          findUnique: jest.fn().mockResolvedValue({
            id: "aff-settle-1",
            periodLabel: "2026年12月结算"
          })
        },
        projectAffiliatePaymentFact: {
          findMany: jest.fn().mockResolvedValue(params.facts),
          findFirst: jest.fn().mockResolvedValue(null)
        },
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: "project-1",
            name: "测试表外项目",
            generalContractorCompanyEntityId: null
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "ai-aff-1",
            businessType: "payment_request",
            businessId: "pay-aff-1",
            status: "approved",
            applicantUserId: "u-comp",
            currentNodeIndex: 1,
            frozenNodes: [],
            createdAt: now,
            updatedAt: now
          }),
          findMany: jest.fn().mockResolvedValue([])
        },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        userRole: {
          findMany: jest.fn().mockResolvedValue(
            params.actorRoles.map((roleKey) => ({
              role: { key: roleKey },
              scopeType: "global",
              projectId: null,
              isActive: true
            }))
          )
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ name: "综合部主管" }),
          findMany: jest.fn().mockResolvedValue([{ id: "u-comp", name: "综合部主管" }])
        },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        financeRecord: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
        pdfDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findMany: jest.fn().mockResolvedValue([]) },
        businessEntrySubmissionSnapshot: { findMany: jest.fn().mockResolvedValue([]) },
        auditLog: { findFirst: jest.fn().mockResolvedValue(null) }
      };
      const projectVisibility = {
        effectiveRoleKeys: jest.fn().mockResolvedValue(params.actorRoles)
      };
      return new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);
    };

    // Case 1: Fully paid by construction enterprise (50,000元), viewed by finance_director
    const paidService = buildAffiliateDetailFixture({
      status: "paid",
      approvedAmountCents: 5_000_000n,
      paymentPaidAmountCents: 5_000_000n,
      facts: [
        {
          id: "fact-paid-1",
          amountCents: 5_000_000n,
          effectDirection: "increase",
          paidAt: now,
          createdAt: now,
          externalPaymentReference: "SG-PAY-001",
          evidenceFileId: "file-aff-1"
        }
      ],
      actorRoles: ["finance_director", "comprehensive_director"]
    });
    const paidDetail = await paidService.getDetail("pay-aff-1", ["project-1"], "u-fd");

    expect(paidDetail.isAffiliateDirectPayment).toBe(true);
    expect(paidDetail.canAdjustApprovedAmount).toBe(false);
    expect(paidDetail.paidAmountCents).toBe("5000000");
    expect(paidDetail.meta.find((m) => m.label === "实付状态")?.value).toBe("已付款");
    expect(paidDetail.baseInfo.find((b) => b.label === "本笔已付金额")?.value).toBe("¥50,000.00");
    expect(paidDetail.remainderWithdrawalContext).toBeUndefined();
    expect(paidDetail.executionContext).toBeNull();
    expect(paidDetail.availableActions.some((a) => a.key === "record_execution")).toBe(false);
    expect(paidDetail.availableActions.some((a) => a.key === "record_finance")).toBe(false);
    expect(paidDetail.executionCoverages).toHaveLength(1);
    expect(paidDetail.executionCoverages[0]?.coverageStatus).toBe("施工企业已付");

    // Case 2: Partially paid by construction enterprise (30,000 increase - 10,000 decrease = 20,000 paid out of 50,000)
    // Viewed by finance_staff + comprehensive_director: MUST NOT expose our-company record_execution, and remainder MUST be 30,000 (not 50,000!)
    const partialService = buildAffiliateDetailFixture({
      status: "partially_paid",
      approvedAmountCents: 5_000_000n,
      paymentPaidAmountCents: 2_000_000n,
      facts: [
        {
          id: "fact-part-1",
          amountCents: 3_000_000n,
          effectDirection: "increase",
          paidAt: now,
          createdAt: now,
          externalPaymentReference: "SG-PAY-002",
          evidenceFileId: null
        },
        {
          id: "fact-part-adj",
          amountCents: 1_000_000n,
          effectDirection: "decrease",
          paidAt: now,
          createdAt: now,
          externalPaymentReference: "SG-ADJ-001",
          evidenceFileId: null
        }
      ],
      actorRoles: ["finance_staff", "comprehensive_director"]
    });
    const partialDetail = await partialService.getDetail("pay-aff-1", ["project-1"], "u-cashier");

    expect(partialDetail.isAffiliateDirectPayment).toBe(true);
    expect(partialDetail.canAdjustApprovedAmount).toBe(false);
    expect(partialDetail.paidAmountCents).toBe("2000000");
    expect(partialDetail.meta.find((m) => m.label === "实付状态")?.value).toBe("部分付款");
    expect(partialDetail.remainderWithdrawalContext?.remainingAmountCents).toBe("3000000");
    expect(partialDetail.executionContext).toBeNull();
    expect(partialDetail.availableActions.some((a) => a.key === "record_execution")).toBe(false);
  });

  it("sets isAffiliateDirectPayment=false on our_company payment even when contract classification mentions 施工企业, and excludes approval_form PDF + disabled download_file action on unpaid payment", async () => {
    const now = new Date("2026-12-28T04:15:41.000Z");
    const fileObjectFindMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pay-2293",
          code: "FK-2026-2293",
          projectId: "proj-1",
          contractId: "con-1",
          contractVersionId: "ver-1",
          settlementId: "set-1",
          paymentTermsVersionId: "terms-1",
          paymentTermsStageId: null,
          paymentPlanId: null,
          paymentSubjectType: "our_company",
          sourceType: "settlement",
          status: "approved_pending_payment",
          requestedAmountCents: 100_000n,
          approvedAmountCents: 100_000n,
          paidAmountCents: 0n,
          remainingWithdrawnCents: null,
          createdAt: now,
          updatedAt: now
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目" }) },
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "con-1", code: "HT-1", name: "表外关联施工企业合同" }) },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ver-1",
          versionNo: 1,
          signingSubjectType: "affiliate",
          affiliateAssignmentId: "aff-assign-1",
          affiliateBusinessPartyVersionId: "aff-party-ver-1"
        })
      },
      settlement: { findUnique: jest.fn().mockResolvedValue({ id: "set-1", code: "JS-1", periodLabel: "2026-12", status: "effective" }) },
      paymentTermsVersion: { findUnique: jest.fn().mockResolvedValue({ id: "terms-1", versionNo: 1, originalText: "按期付款" }) },
      paymentTermsStage: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      financeRecord: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      pdfDocument: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pdf-app-2293", fileId: "file-app-2293", templateKey: "approval_form", createdAt: now }
        ])
      },
      fileObject: { findMany: fileObjectFindMany },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-fd", isActive: true }),
        findMany: jest.fn().mockResolvedValue([])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "app-2293",
          status: "approved",
          applicantUserId: "u-applicant",
          currentNodeIndex: 1,
          frozenNodes: [],
          createdAt: now,
          updatedAt: now
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const projectVisibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"])
    };
    const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);
    const detail = await service.getDetail("pay-2293", ["proj-1"], "u-fd");

    expect(detail.meta.find((m) => m.label === "合同分类")?.value).toContain("施工企业");
    expect(detail.isAffiliateDirectPayment).toBe(false);
    expect(detail.canAdjustApprovedAmount).toBe(false);
    expect(detail.evidenceFiles).toEqual([]);
    expect(detail.availableActions.some((a) => a.key === "download_file")).toBe(false);
    expect(fileObjectFindMany).not.toHaveBeenCalled();
  });

  it("computes canAdjustApprovedAmount to match backend reviewApproval exact final-serial-node completion gate", async () => {
    const now = new Date("2026-12-28T05:00:00.000Z");
    const buildReviewService = (opts: {
      paymentStatus?: string;
      paymentPlanId?: string | null;
      currentNodeIndex: number;
      frozenNodes: unknown;
      actorRoles: string[];
      actorUserId?: string;
      applicantUserId?: string;
      activeDelegators?: Array<{ delegatorUserId: string; roleKeys: string[] }>;
    }) => {
      const approval = {
        id: "app-adjust-1",
        flowType: "payment.approve",
        businessType: "payment_request",
        businessId: "pay-adjust-1",
        status: "in_progress",
        currentNodeIndex: opts.currentNodeIndex,
        frozenNodes: opts.frozenNodes,
        applicantUserId: opts.applicantUserId ?? "u-applicant",
        createdAt: now,
        updatedAt: now
      };
      const prisma = {
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "pay-adjust-1",
            code: "FK-ADJ-1",
            projectId: "proj-1",
            contractId: "con-1",
            contractVersionId: "ver-1",
            settlementId: "set-1",
            paymentTermsVersionId: "terms-1",
            paymentTermsStageId: null,
            paymentPlanId: opts.paymentPlanId ?? null,
            paymentSubjectType: "our_company",
            sourceType: "settlement",
            status: opts.paymentStatus ?? "approval_pending",
            requestedAmountCents: 100_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null,
            createdAt: now,
            updatedAt: now
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目" }) },
        contract: { findUnique: jest.fn().mockResolvedValue({ id: "con-1", code: "HT-1", name: "测试合同" }) },
        contractVersion: { findUnique: jest.fn().mockResolvedValue({ id: "ver-1", versionNo: 1 }) },
        settlement: { findUnique: jest.fn().mockResolvedValue({ id: "set-1", code: "JS-1", periodLabel: "2026-12", status: "effective" }) },
        paymentTermsVersion: { findUnique: jest.fn().mockResolvedValue({ id: "terms-1", versionNo: 1, originalText: "按期付款" }) },
        paymentTermsStage: { findFirst: jest.fn().mockResolvedValue(null) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        financeRecord: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue(approval),
          findMany: jest.fn().mockResolvedValue(opts.paymentStatus && opts.paymentStatus !== "approval_pending" ? [] : [approval])
        },
        approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
        approvalDelegation: {
          findMany: jest.fn().mockResolvedValue(
            (opts.activeDelegators ?? []).map((d) => ({ fromUserId: d.delegatorUserId }))
          )
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: opts.actorUserId ?? "u-chairman", isActive: true }),
          findMany: jest.fn().mockResolvedValue([
            { id: opts.actorUserId ?? "u-dgm", isActive: true },
            ...(opts.activeDelegators ?? []).map((d) => ({ id: d.delegatorUserId, isActive: true }))
          ])
        },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const projectVisibility = {
        effectiveRoleKeys: jest.fn(async (userId: string) => {
          const delegator = (opts.activeDelegators ?? []).find((d) => d.delegatorUserId === userId);
          if (delegator) return delegator.roleKeys;
          return opts.actorRoles;
        }),
        effectiveRoleScopesInTransaction: jest.fn(async () => ({
          globalRoleKeys: opts.actorRoles,
          projectRoleKeys: []
        }))
      };
      return new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);
    };

    const serialTwoNodes = [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
      { name: "董事长或总经理", mode: "any", roleKeys: ["chairman", "general_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
    ];

    // 1. Non-final serial node (PM at index 0 of 2) -> false even though canReview is true
    const pmDetail = await buildReviewService({
      currentNodeIndex: 0,
      frozenNodes: serialTwoNodes,
      actorRoles: ["project_manager"]
    }).getDetail("pay-adjust-1", ["proj-1"], "u-pm");
    expect(pmDetail.reviewApprovalContext).not.toBeNull();
    expect(pmDetail.canAdjustApprovedAmount).toBe(false);

    // 2. Final serial OR-sign node (chairman at index 1 of 2) -> true
    const chairmanFinalDetail = await buildReviewService({
      currentNodeIndex: 1,
      frozenNodes: [
        { ...serialTwoNodes[0], approvedRoleKeys: ["project_manager"] },
        serialTwoNodes[1]
      ],
      actorRoles: ["chairman"]
    }).getDetail("pay-adjust-1", ["proj-1"], "u-chairman");
    expect(chairmanFinalDetail.reviewApprovalContext).not.toBeNull();
    expect(chairmanFinalDetail.canAdjustApprovedAmount).toBe(true);

    // 3. Final serial countersign ("all") node when neither approved yet -> false (first signer does NOT complete flow)
    const countersignNodes = [
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: ["finance_director"], protocolVersion: 1, executionMode: "serial" },
      { name: "双签终审", mode: "all", roleKeys: ["chairman", "general_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
    ];
    const firstCountersignerDetail = await buildReviewService({
      currentNodeIndex: 1,
      frozenNodes: countersignNodes,
      actorRoles: ["chairman"]
    }).getDetail("pay-adjust-1", ["proj-1"], "u-chairman");
    expect(firstCountersignerDetail.reviewApprovalContext).not.toBeNull();
    expect(firstCountersignerDetail.canAdjustApprovedAmount).toBe(false);

    // 4. Final serial countersign ("all") node when chairman already approved -> true for general_manager (completes flow!)
    const secondCountersignerDetail = await buildReviewService({
      currentNodeIndex: 1,
      frozenNodes: [
        countersignNodes[0],
        { ...countersignNodes[1], approvedRoleKeys: ["chairman"] }
      ],
      actorRoles: ["general_manager"]
    }).getDetail("pay-adjust-1", ["proj-1"], "u-gm");
    expect(secondCountersignerDetail.reviewApprovalContext).not.toBeNull();
    expect(secondCountersignerDetail.canAdjustApprovedAmount).toBe(true);

    // 5. Parallel round (ordinaryPaymentParallel) -> always false even on the sole remaining duty
    const parallelNodes = [
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: ["finance_director"], ordinaryPaymentParallel: true, protocolVersion: 1, executionMode: "parallel" },
      { name: "董事长或总经理", mode: "any", roleKeys: ["chairman", "general_manager"], approvedRoleKeys: [], ordinaryPaymentParallel: true, protocolVersion: 1, executionMode: "parallel" }
    ];
    const parallelDetail = await buildReviewService({
      currentNodeIndex: 1,
      frozenNodes: parallelNodes,
      actorRoles: ["chairman"]
    }).getDetail("pay-adjust-1", ["proj-1"], "u-chairman");
    expect(parallelDetail.reviewApprovalContext?.executionMode).toBe("parallel");
    expect(parallelDetail.canAdjustApprovedAmount).toBe(false);

    // 6. Standing delegation on final serial node -> true
    const delegatedFinalDetail = await buildReviewService({
      currentNodeIndex: 1,
      frozenNodes: [
        { ...serialTwoNodes[0], approvedRoleKeys: ["project_manager"] },
        serialTwoNodes[1]
      ],
      actorRoles: ["deputy_general_manager"],
      activeDelegators: [{ delegatorUserId: "u-chairman", roleKeys: ["chairman"] }]
    }).getDetail("pay-adjust-1", ["proj-1"], "u-dgm");
    expect(delegatedFinalDetail.reviewApprovalContext).not.toBeNull();
    expect(delegatedFinalDetail.canAdjustApprovedAmount).toBe(true);

    // 7. Non-approval_pending payment -> false
    const approvedDetail = await buildReviewService({
      paymentStatus: "approved_pending_payment",
      currentNodeIndex: 1,
      frozenNodes: serialTwoNodes,
      actorRoles: ["chairman"]
    }).getDetail("pay-adjust-1", ["proj-1"], "u-chairman");
    expect(approvedDetail.canAdjustApprovedAmount).toBe(false);
  });

  it("handles executionSteps voucher status accurately for affiliate direct payments, 0-cash full outbound-loan offsets, and 0-net refunded/corrected executions (BLOCKER-2)", async () => {
    const now = new Date("2026-12-28T05:00:00.000Z");

    // Case 1: Affiliate direct payments (decrease adjustment without file, non-written fact, historical synced with 0 facts, written missing file)
    const buildAffiliateStepsDetail = async (opts: {
      paymentPaidAmountCents: bigint;
      facts: Array<{
        id: string;
        amountCents: bigint;
        effectDirection: string;
        basisType?: string;
        paidAt: Date;
        createdAt: Date;
        externalPaymentReference: string | null;
        evidenceFileId: string | null;
      }>;
    }) => {
      const prisma = {
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "pay-aff-steps",
            code: "FK-AFF-STEPS",
            projectId: "proj-1",
            contractId: null,
            contractVersionId: null,
            settlementId: null,
            paymentTermsVersionId: null,
            paymentTermsStageId: null,
            paymentPlanId: null,
            paymentSubjectType: "affiliate",
            affiliateContractFactId: "aff-con-1",
            affiliateSettlementFactId: null,
            sourceType: "affiliate_direct_payment",
            status: "paid",
            requestedAmountCents: 5_000_000n,
            approvedAmountCents: 5_000_000n,
            paidAmountCents: opts.paymentPaidAmountCents,
            remainingWithdrawnCents: null,
            createdAt: now,
            updatedAt: now
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目" }) },
        projectAffiliateContractFact: {
          findUnique: jest.fn().mockResolvedValue({
            id: "aff-con-1",
            projectId: "proj-1",
            externalContractReference: "EXT-001",
            counterpartyName: "下游供应商",
            affiliateNameSnapshot: "挂靠施工企业",
            description: "按期支付"
          })
        },
        projectAffiliatePaymentFact: {
          findMany: jest.fn().mockResolvedValue(opts.facts),
          findFirst: jest.fn().mockResolvedValue(null)
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "app-aff-steps",
            status: "approved",
            applicantUserId: "u-comp",
            currentNodeIndex: 1,
            frozenNodes: [],
            createdAt: now,
            updatedAt: now
          }),
          findMany: jest.fn().mockResolvedValue([])
        },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "u-fd", name: "财务主管", isActive: true }),
          findMany: jest.fn().mockResolvedValue([])
        },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        financeRecord: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
        pdfDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findMany: jest.fn().mockResolvedValue([]) },
        businessEntrySubmissionSnapshot: { findMany: jest.fn().mockResolvedValue([]) },
        auditLog: { findFirst: jest.fn().mockResolvedValue(null) }
      };
      const projectVisibility = {
        effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"])
      };
      const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);
      return service.getDetail("pay-aff-steps", ["proj-1"], "u-fd");
    };

    // 1a: Written increase fact with evidenceFileId + decrease adjustment without evidenceFileId -> 已附凭据 (success)
    const affWithDecrease = await buildAffiliateStepsDetail({
      paymentPaidAmountCents: 5_000_000n,
      facts: [
        {
          id: "f-inc",
          amountCents: 6_000_000n,
          effectDirection: "increase",
          basisType: "written",
          paidAt: now,
          createdAt: now,
          externalPaymentReference: "SG-1",
          evidenceFileId: "file-aff-1"
        },
        {
          id: "f-dec",
          amountCents: 1_000_000n,
          effectDirection: "decrease",
          basisType: "oral",
          paidAt: now,
          createdAt: now,
          externalPaymentReference: "SG-ADJ-1",
          evidenceFileId: null
        }
      ]
    });
    expect(affWithDecrease.executionSteps[2]).toEqual({
      label: "付款凭证上传",
      status: "已附凭据",
      owner: "施工企业/项目财务",
      tone: "success"
    });

    // 1b: Non-written (oral) fact without evidenceFileId -> 外部实付已登记 (default, NOT warning 待补传)
    const affOral = await buildAffiliateStepsDetail({
      paymentPaidAmountCents: 5_000_000n,
      facts: [
        {
          id: "f-oral",
          amountCents: 5_000_000n,
          effectDirection: "increase",
          basisType: "oral",
          paidAt: now,
          createdAt: now,
          externalPaymentReference: null,
          evidenceFileId: null
        }
      ]
    });
    expect(affOral.executionSteps[2]).toEqual({
      label: "付款凭证上传",
      status: "外部实付已登记",
      owner: "施工企业/项目财务",
      tone: "default"
    });

    // 1c: Historical/synced paid affiliate payment with 0 fact rows -> 外部实付已登记 (default, NOT warning 待补传)
    const affHistorical = await buildAffiliateStepsDetail({
      paymentPaidAmountCents: 5_000_000n,
      facts: []
    });
    expect(affHistorical.executionSteps[2]).toEqual({
      label: "付款凭证上传",
      status: "外部实付已登记",
      owner: "施工企业/项目财务",
      tone: "default"
    });

    // 1d: Written increase fact genuinely missing evidenceFileId -> 待补传 (warning)
    const affWrittenMissing = await buildAffiliateStepsDetail({
      paymentPaidAmountCents: 5_000_000n,
      facts: [
        {
          id: "f-written-missing",
          amountCents: 5_000_000n,
          effectDirection: "increase",
          basisType: "written",
          paidAt: now,
          createdAt: now,
          externalPaymentReference: "SG-2",
          evidenceFileId: null
        }
      ]
    });
    expect(affWrittenMissing.executionSteps[2]).toEqual({
      label: "付款凭证上传",
      status: "待补传",
      owner: "施工企业/项目财务",
      tone: "warning"
    });

    // Case 2 & Case 3: our_company payments (0-cash full outbound-loan offset & 0-net refunded/corrected executions)
    const buildOurCompanyStepsDetail = async (opts: {
      executions: Array<{ id: string; amountCents: bigint; voucherFileId: string | null }>;
      offsets?: Array<{ paymentExecutionId: string; cashPaidCents: bigint }>;
      refunds?: Array<{ id: string; paymentRequestId: string; paymentExecutionId: string; amountCents: bigint; receivedAt: Date; fundRegistrationId: null }>;
      corrections?: Array<{ paymentRequestId: string; paymentExecutionId: string; amountDeltaCents: bigint }>;
      files?: Array<{ id: string; originalName: string; mimeType: string; sizeBytes: number; uploadedByUserId: string; createdAt: Date }>;
    }) => {
      const prisma = {
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "pay-our-steps",
            code: "FK-OUR-STEPS",
            projectId: "proj-1",
            contractId: "con-1",
            contractVersionId: "ver-1",
            settlementId: "set-1",
            paymentTermsVersionId: "terms-1",
            paymentTermsStageId: null,
            paymentPlanId: null,
            paymentSubjectType: "our_company",
            sourceType: "settlement",
            status: "paid",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            paidAmountCents: 100_000n,
            remainingWithdrawnCents: null,
            createdAt: now,
            updatedAt: now
          })
        },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目" }) },
        contract: { findUnique: jest.fn().mockResolvedValue({ id: "con-1", code: "HT-1", name: "测试合同" }) },
        contractVersion: { findUnique: jest.fn().mockResolvedValue({ id: "ver-1", versionNo: 1 }) },
        settlement: { findUnique: jest.fn().mockResolvedValue({ id: "set-1", code: "JS-1", periodLabel: "2026-12", status: "effective" }) },
        paymentTermsVersion: { findUnique: jest.fn().mockResolvedValue({ id: "terms-1", versionNo: 1, originalText: "按期付款" }) },
        paymentTermsStage: { findFirst: jest.fn().mockResolvedValue(null) },
        paymentExecution: {
          findMany: jest.fn().mockResolvedValue(
            opts.executions.map((e) => ({
              ...e,
              paidAt: now,
              createdAt: now,
              executedByUserId: "u-cashier"
            }))
          )
        },
        financeRecord: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionOutboundLoanOffset: {
          findMany: jest.fn().mockResolvedValue(opts.offsets ?? [])
        },
        registeredPaymentVoucher: {
          findUnique: jest.fn().mockResolvedValue(null)
        },
        paymentExecutionRefund: {
          findMany: jest.fn().mockResolvedValue(opts.refunds ?? [])
        },
        paymentExecutionCorrection: {
          findMany: jest.fn().mockResolvedValue(opts.corrections ?? [])
        },
        pdfDocument: { findMany: jest.fn().mockResolvedValue([]) },
        fileObject: { findMany: jest.fn().mockResolvedValue(opts.files ?? []) },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "u-fd", name: "财务主管", isActive: true }),
          findMany: jest.fn().mockResolvedValue([{ id: "u-cashier", name: "出纳甲" }])
        },
        approvalInstance: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const projectVisibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) };
      const service = new PaymentReadService(withSignedAgreementLookup(prisma), projectVisibility as never);
      return service.getDetail("pay-our-steps", ["proj-1"], "u-fd");
    };

    // Case 2: 0-cash full outbound-loan offset execution -> 无需上传 (default, NOT 待补传)
    const zeroCashOffsetDetail = await buildOurCompanyStepsDetail({
      executions: [{ id: "exec-offset-1", amountCents: 100_000n, voucherFileId: null }],
      offsets: [{ paymentExecutionId: "exec-offset-1", cashPaidCents: 0n }]
    });
    expect(zeroCashOffsetDetail.executionSteps[2]).toEqual({
      label: "付款凭证上传",
      status: "无需上传",
      owner: "出纳/财务",
      tone: "default"
    });

    // Case 3a: Unvouchered execution fully refunded (net = 0) alongside vouchered execution -> 已上传 (success)
    const refundedPlusVoucheredDetail = await buildOurCompanyStepsDetail({
      executions: [
        { id: "exec-refunded", amountCents: 100_000n, voucherFileId: null },
        { id: "exec-vouchered", amountCents: 100_000n, voucherFileId: "file-v2" }
      ],
      refunds: [
        {
          id: "ref-1",
          paymentRequestId: "pay-our-steps",
          paymentExecutionId: "exec-refunded",
          amountCents: 100_000n,
          receivedAt: now,
          fundRegistrationId: null
        }
      ],
      files: [
        {
          id: "file-v2",
          originalName: "FK-OUR-STEPS-回单.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          uploadedByUserId: "u-cashier",
          createdAt: now
        }
      ]
    });
    expect(refundedPlusVoucheredDetail.executionSteps[2]).toEqual({
      label: "付款凭证上传",
      status: "已上传",
      owner: "出纳/财务",
      tone: "success"
    });

    // Case 3b: Unvouchered execution corrected down to 0 net alongside vouchered execution -> 已上传 (success)
    const correctedToZeroPlusVoucheredDetail = await buildOurCompanyStepsDetail({
      executions: [
        { id: "exec-corrected-zero", amountCents: 100_000n, voucherFileId: null },
        { id: "exec-vouchered", amountCents: 100_000n, voucherFileId: "file-v2" }
      ],
      corrections: [
        {
          paymentRequestId: "pay-our-steps",
          paymentExecutionId: "exec-corrected-zero",
          amountDeltaCents: -100_000n
        }
      ],
      files: [
        {
          id: "file-v2",
          originalName: "FK-OUR-STEPS-回单.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          uploadedByUserId: "u-cashier",
          createdAt: now
        }
      ]
    });
    expect(correctedToZeroPlusVoucheredDetail.executionSteps[2]).toEqual({
      label: "付款凭证上传",
      status: "已上传",
      owner: "出纳/财务",
      tone: "success"
    });

    // Case 3c: Legacy paid with 0 voucher-required executions -> 无需上传 (default)
    const legacyInternals = new PaymentReadService({} as never) as unknown as {
      executionSteps: (
        status: string,
        paidAmountCents: bigint,
        payableAmountCents: bigint,
        financeRecordedAmountCents?: bigint,
        options?: { voucherRequiredCount?: number }
      ) => Array<{ label: string; status: string; owner?: string; tone: string }>;
    };
    expect(
      legacyInternals.executionSteps("paid", 100_000n, 100_000n, 100_000n, { voucherRequiredCount: 0 })[2]
    ).toEqual({
      label: "付款凭证上传",
      status: "无需上传",
      owner: "出纳/财务",
      tone: "default"
    });
  });

  it("B2/B9/B15: routes 0-paid #1009 full void to ended, keeps returned fund-plan child payments in returned_for_revision, isolates plain drafts from formal_ledger, and labels in_approval/withdrawn/voided", async () => {
    const now = new Date("2026-12-29T08:00:00.000Z");
    const prisma = {
      $queryRaw: jest.fn().mockImplementation(async () => [
        { id: "app-plan-ret" }
      ]),
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-zero-void",
            code: "FK-ZERO-VOID",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            sourceType: "settlement",
            paymentSubjectType: "our_company",
            status: "approved_pending_payment",
            requestedAmountCents: 500_000n,
            approvedAmountCents: 500_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: 500_000n,
            remainingVoidedAt: now,
            paymentMatter: "零付整单作废",
            createdAt: now,
            updatedAt: now
          },
          {
            id: "pay-short-void",
            code: "FK-SHORT-VOID",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            sourceType: "settlement",
            paymentSubjectType: "our_company",
            status: "partially_paid",
            requestedAmountCents: 1_000_000n,
            approvedAmountCents: 1_000_000n,
            paidAmountCents: 400_000n,
            remainingWithdrawnCents: 600_000n,
            remainingVoidedAt: now,
            paymentMatter: "部分付短结",
            createdAt: now,
            updatedAt: now
          },
          {
            id: "pay-plan-ret",
            code: "FK-PLAN-RET",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            paymentPlanId: "plan-1",
            sourceType: "settlement",
            paymentSubjectType: "our_company",
            status: "draft",
            requestedAmountCents: 200_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null,
            paymentMatter: "资金计划退回子单",
            createdAt: now,
            updatedAt: now
          },
          {
            id: "pay-plain-draft",
            code: "FK-PLAIN-DRAFT",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            sourceType: "settlement",
            paymentSubjectType: "our_company",
            status: "draft",
            requestedAmountCents: 300_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null,
            paymentMatter: "普通草稿",
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "示范项目" }]) },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "c-1", code: "HT-1", name: "合同1", counterparty: "供应商1", companyEntityName: "我方公司" }]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([{ id: "cv-1", contractId: "c-1", signingSubjectType: "our_company", companyEntityNameSnapshot: "我方公司" }]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentPlan: { findMany: jest.fn().mockResolvedValue([{ id: "plan-1", code: "JH-1", title: "资金计划" }]) },
      paymentPlanItem: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          { id: "app-plan-ret", businessType: "payment_request", businessId: "pay-plan-ret", applicantUserId: "u-fin", status: "returned_to_applicant", createdAt: now, updatedAt: now },
          { id: "app-plain", businessType: "payment_request", businessId: "pay-plain-draft", applicantUserId: "u-fin", status: "draft", createdAt: now, updatedAt: now }
        ])
      },
      approvalActionLog: {
        findMany: jest.fn().mockResolvedValue([
          { approvalInstanceId: "app-plan-ret", action: "return_to_applicant", actorUserId: "reviewer" }
        ])
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-fin", name: "财务主管" }]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd", projectId: null }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new PaymentReadService(
      withSignedAgreementLookup(prisma),
      {
        effectiveRoleKeys: async () => ["finance_director"],
        effectiveRoleKeysByProject: async () => new Map([["proj-1", ["finance_director"]]])
      } as never
    );

    // B15 labels
    const approvalStatusView = (
      service as unknown as { approvalStatusView(status: string): { label: string } }
    ).approvalStatusView;
    expect(approvalStatusView.call(service, "in_approval").label).toBe("审批中");
    expect(approvalStatusView.call(service, "withdrawn").label).toBe("已撤回");
    expect(approvalStatusView.call(service, "voided").label).toBe("已作废");

    const ledger = await service.listLedger({ view: "formal_ledger" }, ["proj-1"], "u-fin");
    // Only FK-SHORT-VOID stays in formal_ledger; FK-ZERO-VOID goes to ended; FK-PLAN-RET goes to returned_for_revision; FK-PLAIN-DRAFT goes to my_drafts!
    expect(ledger.rows.map((r) => r.paymentNo)).toEqual(["FK-SHORT-VOID"]);
    expect(ledger.rows[0]?.paymentStatus).toBe("已按实结清（余款已作废）");
    expect(ledger.viewCounts).toEqual({
      formal_ledger: 1,
      my_drafts: 1,
      returned_for_revision: 1,
      ended: 1
    });
    expect(ledger.statistics.formalRequestedAmountCents).toBe("1000000");
    expect(ledger.statistics.paid).toBe(1);

    const returnedLedger = await service.listLedger({ view: "returned_for_revision" }, ["proj-1"], "u-fin");
    expect(returnedLedger.rows.map((r) => r.paymentNo)).toEqual(["FK-PLAN-RET"]);

    const endedLedger = await service.listLedger({ view: "ended" }, ["proj-1"], "u-fin");
    expect(endedLedger.rows.map((r) => r.paymentNo)).toEqual(["FK-ZERO-VOID"]);
    expect(endedLedger.rows[0]?.paymentStatus).toBe("已整单作废（未付）");
  });

  it("B18: disables void_remaining for finance_director/finance_staff when affiliate payment has pending_confirm ProjectAffiliatePaymentFact", async () => {
    const now = new Date("2026-12-29T08:00:00.000Z");
    const prisma = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pay-aff-1",
          code: "FK-AFF-1",
          projectId: "proj-1",
          contractId: null,
          contractVersionId: null,
          affiliateContractFactId: "acf-1",
          affiliateSettlementFactId: null,
          settlementId: null,
          signedSettlementId: null,
          paymentTermsVersionId: null,
          paymentTermsStageId: null,
          sourceType: "affiliate_contract",
          paymentSubjectType: "affiliate",
          status: "approved_pending_payment",
          requestedAmountCents: 100_000n,
          approvedAmountCents: 100_000n,
          paidAmountCents: 0n,
          remainingWithdrawnCents: null,
          remainingVoidedAt: null,
          paymentMatter: "表外付款单",
          createdAt: now,
          updatedAt: now
        })
      },
      projectAffiliateContractFact: {
        findUnique: jest.fn().mockResolvedValue({
          id: "acf-1",
          ledgerId: "ledger-1",
          externalContractReference: "BW-001",
          counterpartyName: "班组A",
          affiliateNameSnapshot: "施工企业A"
        })
      },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({ id: "pending-apf-1" })
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      financeRecord: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
      pdfDocument: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "app-aff-1",
            businessType: "payment_request",
            businessId: "pay-aff-1",
            status: "approved",
            applicantUserId: "u-staff",
            frozenNodes: [],
            currentNodeIndex: 0,
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "示范项目" }) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u-fd", name: "财务主管" }]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd", projectId: null }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const service = new PaymentReadService(
      withSignedAgreementLookup(prisma),
      {
        effectiveRoleKeys: async () => ["finance_director"],
        effectiveRoleKeysByProject: async () => new Map([["proj-1", ["finance_director"]]])
      } as never
    );
    const detail = await service.getDetail("pay-aff-1", ["proj-1"], "u-fd");
    const voidAction = detail.availableActions.find((a) => a.key === "void_remaining");
    expect(voidAction).toBeDefined();
    expect(voidAction?.enabled).toBe(false);
    expect(voidAction?.disabledReason).toContain("待确认的实付记录");
    expect(prisma.projectAffiliatePaymentFact.findFirst).toHaveBeenCalled();
  });

  describe("R2 P1-1: PaymentPlan child payment detail visibility", () => {
    function buildPlanChildPrisma(options: {
      paymentStatus: string;
      planCreatedByUserId: string;
      planSubmittedByUserId?: string | null;
      queryRawMock?: jest.Mock;
    }) {
      const now = new Date("2026-12-30T01:00:00.000Z");
      return {
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([]),
          findFirst: jest.fn().mockResolvedValue({
            id: "pay-plan-child-1",
            code: "FK-PLAN-CHILD-1",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            paymentPlanId: "plan-1",
            affiliateContractFactId: null,
            affiliateSettlementFactId: null,
            settlementId: null,
            signedSettlementId: null,
            paymentTermsVersionId: "ptv-1",
            paymentTermsStageId: null,
            sourceType: "contract_due",
            paymentSubjectType: "our_company",
            status: options.paymentStatus,
            requestedAmountCents: 100_000n,
            approvedAmountCents: options.paymentStatus === "draft" ? null : 100_000n,
            paidAmountCents: options.paymentStatus === "paid" ? 100_000n : 0n,
            remainingWithdrawnCents: null,
            remainingVoidedAt: null,
            paymentMatter: "资金计划子付款单",
            createdAt: now,
            updatedAt: now
          })
        },
        paymentPlan: {
          findUnique: jest.fn().mockResolvedValue({
            id: "plan-1",
            code: "ZJJH-2026-001",
            title: "12月资金计划",
            createdByUserId: options.planCreatedByUserId,
            submittedByUserId: options.planSubmittedByUserId ?? null
          })
        },
        paymentPlanItem: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        paymentTermsVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "ptv-1",
            contractVersionId: "cv-1",
            versionNo: 1,
            originalText: "按进度付款",
            stages: []
          })
        },
        paymentTermsStage: {
          findFirst: jest.fn().mockResolvedValue(null),
          findUnique: jest.fn().mockResolvedValue(null)
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "c-1",
            code: "HT-1",
            name: "测试合同",
            counterparty: "供应商甲",
            companyEntityName: "我方建工"
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cv-1",
            contractId: "c-1",
            versionNo: 1,
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方建工"
          })
        },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        financeRecord: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionAllocation: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
        pdfDocument: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "示范项目" }) },
        fileObject: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findMany: jest.fn().mockResolvedValue([{ id: "u-staff", name: "合同员甲" }]) },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: options.queryRawMock ?? jest.fn().mockResolvedValue([])
      };
    }

    it("allows contract_staff who created/submitted the PaymentPlan to read both paid and draft child payments", async () => {
      for (const paymentStatus of ["paid", "draft"] as const) {
        const prisma = buildPlanChildPrisma({
          paymentStatus,
          planCreatedByUserId: "u-staff",
          planSubmittedByUserId: "u-staff"
        });
        const service = new PaymentReadService(
          withSignedAgreementLookup(prisma),
          {
            effectiveRoleKeys: async () => ["contract_staff"],
            effectiveRoleKeysByProject: async () => new Map([["proj-1", ["contract_staff"]]])
          } as never
        );
        const detail = await service.getDetail("FK-PLAN-CHILD-1", ["proj-1"], "u-staff");
        expect(detail.id).toBe("FK-PLAN-CHILD-1");
        expect(detail.paymentId).toBe("pay-plan-child-1");
        expect((detail as { paymentPlanId?: string }).paymentPlanId).toBe("plan-1");
      }
    });

    it("blocks unrelated contract_staff on paid/draft child payments and blocks non-owner privileged roles on draft child payments", async () => {
      const paidPrisma = buildPlanChildPrisma({
        paymentStatus: "paid",
        planCreatedByUserId: "u-staff",
        planSubmittedByUserId: "u-staff"
      });
      const unrelatedStaffService = new PaymentReadService(
        withSignedAgreementLookup(paidPrisma),
        {
          effectiveRoleKeys: async () => ["contract_staff"],
          effectiveRoleKeysByProject: async () => new Map([["proj-1", ["contract_staff"]]])
        } as never
      );
      await expect(
        unrelatedStaffService.getDetail("FK-PLAN-CHILD-1", ["proj-1"], "u-other-staff")
      ).rejects.toBeInstanceOf(NotFoundException);

      for (const roleKey of ["finance_director", "contract_director", "super_admin"] as const) {
        const draftPrisma = buildPlanChildPrisma({
          paymentStatus: "draft",
          planCreatedByUserId: "u-staff",
          planSubmittedByUserId: "u-staff"
        });
        const otherService = new PaymentReadService(
          withSignedAgreementLookup(draftPrisma),
          {
            effectiveRoleKeys: async () => [roleKey],
            effectiveRoleKeysByProject: async () => new Map([["proj-1", [roleKey]]])
          } as never
        );
        await expect(
          otherService.getDetail("FK-PLAN-CHILD-1", ["proj-1"], `u-${roleKey}`)
        ).rejects.toBeInstanceOf(NotFoundException);
      }
    });

    it("allows a non-sensitive PaymentPlan approver (e.g. material_director) via project_fund_plan approval chain", async () => {
      const queryRawMock = jest.fn().mockImplementation(async (sql: { values?: unknown[] }) => {
        const values = Array.isArray(sql?.values) ? sql.values : [];
        return values.includes("project_fund_plan") ? [{ id: "inst-plan-1" }] : [];
      });
      const prisma = buildPlanChildPrisma({
        paymentStatus: "paid",
        planCreatedByUserId: "u-staff",
        planSubmittedByUserId: "u-staff",
        queryRawMock
      });
      const service = new PaymentReadService(
        withSignedAgreementLookup(prisma),
        {
          effectiveRoleKeys: async () => ["material_director"],
          effectiveRoleKeysByProject: async () => new Map([["proj-1", ["material_director"]]])
        } as never
      );
      const detail = await service.getDetail("FK-PLAN-CHILD-1", ["proj-1"], "u-mat-dir");
      expect(detail.id).toBe("FK-PLAN-CHILD-1");
      expect(detail.paymentId).toBe("pay-plan-child-1");
      expect((detail as { paymentPlanId?: string }).paymentPlanId).toBe("plan-1");
      expect(
        queryRawMock.mock.calls.some(
          ([sql]: [{ values?: unknown[] }]) =>
            Array.isArray(sql?.values) && sql.values.includes("project_fund_plan")
        )
      ).toBe(true);
    });
  });
});
