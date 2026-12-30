import { ForbiddenException } from "@nestjs/common";
import { PaymentWorkbenchUnifiedService } from "./payment-workbench-unified.service";
import * as activeApprovalSummary from "../approval/active-approval-summary";
import * as pendingHandlerDisplay from "../approval/pending-handler-display";
import * as sensitiveRead from "../auth/sensitive-business-read";
import * as signedCapacity from "./signed-settlement-payment-capacity";
import * as exportWatermark from "../common/export-watermark";
import type { RoleKey } from "@jiangkong/shared-domain";

const T1 = new Date("2026-12-20T02:00:00.000Z");
const T2 = new Date("2026-12-25T04:00:00.000Z");
const T3 = new Date("2026-12-28T06:00:00.000Z");

function makeHarness(options?: {
  visibleProjectIds?: string[];
  rolesByProject?: Map<string, RoleKey[]>;
  ledgerRows?: Array<{ id: string; relationship: "inside" | "outside" | "non_contract" | "unclassified" }>;
  ledgerForbidden?: boolean;
}) {
  const visibleProjectIds = options?.visibleProjectIds ?? ["proj-1"];
  const rolesByProject =
    options?.rolesByProject ?? new Map<string, RoleKey[]>([["proj-1", ["finance_director"]]]);

  const prisma = {
    project: {
      findMany: jest.fn().mockResolvedValue([
        { id: "proj-1", name: "总部综合楼", contractingMode: "affiliated" },
        { id: "proj-2", name: "自营园区项目", contractingMode: "self_operated" }
      ])
    },
    userFormDraft: { findMany: jest.fn().mockResolvedValue([]) },
    paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
    paymentPlan: { findMany: jest.fn().mockResolvedValue([]) },
    contract: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "c-1",
          code: "HT-001",
          temporaryCode: null,
          name: "幕墙施工合同",
          counterparty: "华建幕墙公司",
          companyEntityName: "建工总公司"
        }
      ])
    },
    contractVersion: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "cv-1",
          contractId: "c-1",
          signingSubjectType: "our_company",
          companyEntityNameSnapshot: "建工总公司",
          affiliateNameSnapshot: null,
          companyEntityIdSnapshot: "co-1",
          companyEntityVersionId: "cov-1",
          affiliateAssignmentId: null,
          affiliateBusinessPartyVersionId: null,
          draftData: null
        }
      ])
    },
    projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
    projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
    contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
    approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
    approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
    user: {
      findMany: jest.fn().mockResolvedValue([
        { id: "u-fin", name: "财务主管" },
        { id: "u-staff", name: "合同员甲" },
        { id: "u-other", name: "合同员乙" }
      ])
    }
  };

  const visibility = {
    visibleProjectIds: jest.fn().mockResolvedValue(visibleProjectIds),
    effectiveRoleKeysByProject: jest.fn().mockResolvedValue(rolesByProject)
  };

  const ledgerRows = options?.ledgerRows ?? [
    { id: "exec-inside-1", relationship: "inside" as const },
    { id: "exec-outside-1", relationship: "outside" as const },
    { id: "exec-unclass-1", relationship: "unclassified" as const }
  ];
  const relationshipLedger = {
    list: options?.ledgerForbidden
      ? jest.fn().mockRejectedValue(new ForbiddenException("无权"))
      : jest.fn().mockResolvedValue({
          rows: ledgerRows,
          totals: [
            {
              relationship: "inside",
              count: ledgerRows.filter((r) => r.relationship === "inside").length
            },
            {
              relationship: "outside",
              count: ledgerRows.filter((r) => r.relationship === "outside").length
            },
            {
              relationship: "non_contract",
              count: ledgerRows.filter((r) => r.relationship === "non_contract").length
            },
            {
              relationship: "unclassified",
              count: ledgerRows.filter((r) => r.relationship === "unclassified").length
            }
          ]
        })
  };

  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const downloadAnomalyMonitor = {
    recordDownloadAndInspect: jest.fn().mockResolvedValue(undefined)
  };

  const service = new PaymentWorkbenchUnifiedService(
    prisma as never,
    visibility as never,
    relationshipLedger as never,
    audit as never,
    downloadAnomalyMonitor as never
  );

  return { prisma, visibility, relationshipLedger, audit, downloadAnomalyMonitor, service };
}

describe("PaymentWorkbenchUnifiedService (方案 B 第 2 期)", () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest
      .spyOn(activeApprovalSummary, "loadActiveApprovalSummaries")
      .mockResolvedValue(new Map());
    jest
      .spyOn(pendingHandlerDisplay, "resolveRoleHolderNamesBatch")
      .mockResolvedValue(new Map());
    jest
      .spyOn(exportWatermark, "watermarkExportedExcelBuffer")
      .mockImplementation(async (_prisma, _userId, buf) => buf);
  });

  it("严格执行 P1（全额付清退出工作台）、#1009 短结/整单作废入 ended 并展示进度摘要、补齐 3 类待确认与草稿", async () => {
    const { prisma, service } = makeHarness();
    jest
      .spyOn(sensitiveRead, "sensitiveBusinessReadAllowedBatch")
      .mockImplementation(async (_p, _t, _u, items) => new Set(items.map((i) => i.businessId)));
    jest
      .spyOn(signedCapacity, "loadSignedSettlementPaymentBasis")
      .mockResolvedValue({ suspended: true } as never);

    prisma.paymentRequest.findMany.mockResolvedValue([
      {
        id: "pr-paid",
        code: "FK-PAID",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        status: "paid",
        requestedAmountCents: 100_000n,
        approvedAmountCents: 100_000n,
        paidAmountCents: 100_000n,
        remainingWithdrawnCents: null,
        remainingVoidedAt: null,
        paymentMatter: "已付清进度款",
        paymentSubjectType: "our_company",
        createdAt: T1,
        updatedAt: T1
      },
      {
        id: "pr-partial",
        code: "FK-PARTIAL",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        status: "partially_paid",
        requestedAmountCents: 1_000_000_00n,
        approvedAmountCents: 1_000_000_00n,
        paidAmountCents: 400_000_00n,
        remainingWithdrawnCents: null,
        remainingVoidedAt: null,
        paymentMatter: "二期部分付款",
        paymentSubjectType: "our_company",
        createdAt: T2,
        updatedAt: T3
      },
      {
        id: "pr-paused",
        code: "FK-PAUSED",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        signedSettlementId: "ss-1",
        status: "approved_pending_payment",
        requestedAmountCents: 200_000n,
        approvedAmountCents: 200_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        remainingVoidedAt: null,
        paymentMatter: "容量暂停付款",
        paymentSubjectType: "our_company",
        createdAt: T2,
        updatedAt: T2
      },
      {
        id: "pr-short-void",
        code: "FK-SHORT-VOID",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        status: "partially_paid",
        requestedAmountCents: 1_000_000_00n,
        approvedAmountCents: 1_000_000_00n,
        paidAmountCents: 400_000_00n,
        remainingWithdrawnCents: 600_000_00n,
        remainingVoidedAt: T3,
        remainingVoidReason: "不再支付余款",
        paymentMatter: "短结结案付款",
        paymentSubjectType: "our_company",
        createdAt: T1,
        updatedAt: T3
      },
      {
        id: "pr-zero-void",
        code: "FK-ZERO-VOID",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        status: "approved_pending_payment",
        requestedAmountCents: 500_000_00n,
        approvedAmountCents: 500_000_00n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: 500_000_00n,
        remainingVoidedAt: T3,
        remainingVoidReason: "整单作废",
        paymentMatter: "零实付整单作废",
        paymentSubjectType: "our_company",
        createdAt: T1,
        updatedAt: T2
      },
      {
        id: "pr-plan-ret",
        code: "FK-PLAN-RET",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        paymentPlanId: "plan-1",
        status: "draft",
        requestedAmountCents: 300_000n,
        approvedAmountCents: null,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        paymentMatter: "资金计划退回子单",
        paymentSubjectType: "our_company",
        createdAt: T2,
        updatedAt: T3
      }
    ]);
    prisma.paymentPlan.findMany.mockResolvedValue([
      {
        id: "plan-1",
        code: "ZJJH-001",
        title: "12月资金计划",
        status: "returned",
        createdByUserId: "u-staff",
        submittedByUserId: "u-staff"
      }
    ]);
    prisma.userFormDraft.findMany.mockResolvedValue([
      {
        id: "draft-1",
        ownerUserId: "u-fin",
        formKey: "payment_request",
        title: "幕墙尾款暂存",
        amountText: "88000",
        projectId: "proj-1",
        payload: { contractId: "c-1", counterpartyName: "华建幕墙公司" },
        createdAt: T2,
        updatedAt: T3
      }
    ]);
    prisma.projectAffiliatePaymentFact.findMany.mockImplementation(async (args: { where: { status: string } }) =>
      args.where.status === "pending_confirm"
        ? [
            {
              id: "apf-1",
              projectId: "proj-1",
              contractLedgerId: "ext-ledger-1",
              paymentRequestId: null,
              externalPaymentReference: "BW-FK-01",
              affiliateNameSnapshot: "挂靠施工企业",
              counterpartyName: "班组甲",
              amountCents: 150_000n,
              description: "表外人工费实付",
              status: "pending_confirm",
              recordedByUserId: "u-staff",
              createdAt: T2,
              updatedAt: T3
            }
          ]
        : []
    );
    prisma.contractProxyExecution.findMany.mockResolvedValue([
      {
        id: "proxy-1",
        projectId: "proj-1",
        paymentRequestId: null,
        entryKind: "payment",
        amountCents: 250_000n,
        bankReference: "PROXY-01",
        reason: "关联公司代付材料款",
        status: "pending_confirm",
        recordedByUserId: "u-staff",
        frozenSource: {
          contractRelationship: "inside",
          reference: "HT-001",
          counterparty: "华建幕墙公司",
          debtor: { name: "建工总公司" },
          actualPayer: { name: "分公司乙" }
        },
        createdAt: T3
      }
    ]);
    prisma.paymentExecutionCorrection.findMany.mockImplementation(
      async (args: { where: { status: string | { not?: string } } }) =>
        args.where.status === "pending_confirm" ||
        (typeof args.where.status === "object" && args.where.status?.not === "confirmed")
          ? [
              {
                id: "corr-1",
                paymentExecutionId: "exec-1",
                paymentRequestId: "pr-partial",
                projectId: "proj-1",
                status: "pending_confirm",
                correctionReason: "更正实付日期与金额",
                originalAmountCents: 400_000_00n,
                correctedAmountCents: 420_000_00n,
                amountDeltaCents: 20_000_00n,
                originalPaidAt: new Date("2026-12-20T00:00:00.000Z"),
                correctedPaidAt: new Date("2026-12-18T00:00:00.000Z"),
                requestedByUserId: "u-fin",
                createdAt: T3,
                updatedAt: T3
              }
            ]
          : []
    );

    const inProgress = await service.listUnified("u-fin", { view: "in_progress" });
    // FK-PAID exited! In-progress = FK-PARTIAL + FK-PAUSED + apf-1 + proxy-1 + corr-1 = 5
    expect(inProgress.items.map((i) => i.rowKey)).not.toContain("payment_request:pr-paid");
    expect(inProgress.viewCounts).toEqual({
      in_progress: 5,
      my_drafts: 1,
      returned_for_revision: 0,
      ended: 2
    });
    expect(inProgress.stageCounts).toEqual({
      in_approval: 0,
      approved_pending_payment: 1, // FK-PAUSED (paid=0) maps cleanly so sum = 5!
      partially_paid: 1, // FK-PARTIAL
      pending_confirm: 3, // apf-1 + proxy-1 + corr-1
      returned_for_revision: 0 // FK-PLAN-RET 属于 u-staff，严格隐私隔离
    });
    expect(inProgress.paidLedgerCrossCount).toEqual({
      canReadLedger: true,
      paidTotal: 3,
      paidByCategory: { inside: 1, outside: 1, non_contract: 0 },
      unclassifiedCount: 1
    });

    const partialRow = inProgress.items.find((i) => i.entityId === "pr-partial");
    expect(partialRow).toMatchObject({
      stage: "partially_paid",
      paymentProgressSummary: "已付 ¥400,000.00 · 待付 ¥600,000.00",
      targetPath: "/付款管理/pr-partial?openPayment=1",
      primaryActionLabel: "继续登记实付"
    });
    expect(inProgress.items.find((i) => i.rowKey === "affiliate_payment_fact:apf-1")).toMatchObject({
      stage: "pending_confirm",
      primaryActionLabel: "去确认表外实付"
    });
    expect(inProgress.items.find((i) => i.rowKey === "contract_proxy_execution:proxy-1")).toMatchObject({
      stage: "pending_confirm",
      primaryActionLabel: "去确认代付"
    });
    expect(inProgress.items.find((i) => i.rowKey === "payment_execution_correction:corr-1")).toMatchObject({
      stage: "pending_confirm",
      targetPath: "/付款管理/pr-partial?tab=execution&correctionId=corr-1",
      primaryActionLabel: "去复核更正"
    });

    const ended = await service.listUnified("u-fin", { view: "ended" });
    expect(ended.items.map((i) => i.code).sort()).toEqual(["FK-SHORT-VOID", "FK-ZERO-VOID"]);
    expect(ended.items.find((i) => i.code === "FK-SHORT-VOID")).toMatchObject({
      closureKind: "short_closed_void",
      isRemainingVoided: true,
      paymentProgressSummary: "已实付 ¥400,000.00 · 余款 ¥600,000.00 作废"
    });
    expect(ended.items.find((i) => i.code === "FK-ZERO-VOID")).toMatchObject({
      closureKind: "full_unpaid_void",
      isRemainingVoided: true,
      paymentProgressSummary: "0 实付 · 整单作废 ¥500,000.00"
    });

    // R2 P1-4: returned/withdrawn draft payment requests are strictly private to the applicant /
    // PaymentPlan creator/submitter (u-fin cannot see u-staff's returned FK-PLAN-RET).
    const returnedForFin = await service.listUnified("u-fin", { view: "returned_for_revision" });
    expect(returnedForFin.items).toHaveLength(0);

    // The PaymentPlan creator/submitter (u-staff) CAN see FK-PLAN-RET in returned_for_revision
    const returnedForOwner = await service.listUnified("u-staff", { view: "returned_for_revision" });
    expect(returnedForOwner.items).toHaveLength(1);
    expect(returnedForOwner.items[0]).toMatchObject({
      code: "FK-PLAN-RET",
      sourceMode: "fund_plan_payment",
      paymentPlanId: "plan-1",
      paymentPlanCode: "ZJJH-001",
      targetPath: "/项目资金计划/plan-1",
      canAbandonReturned: false
    });

    const drafts = await service.listUnified("u-fin", { view: "my_drafts" });
    expect(drafts.items).toHaveLength(1);
    expect(drafts.items[0]).toMatchObject({
      rowKey: "user_form_draft:draft-1",
      draftId: "draft-1",
      canDeleteDraft: true,
      targetPath: "/付款工作台/新建?draftId=draft-1"
    });

    // Cross counts parity
    const cross = await service.getLedgerCrossCounts("u-fin");
    expect(cross).toEqual({
      paidTotal: 3,
      paidByCategory: { inside: 1, outside: 1, non_contract: 0 },
      unclassifiedCount: 1,
      inProgressTotal: 5,
      inProgressByStage: {
        in_approval: 0,
        approved_pending_payment: 1,
        partially_paid: 1,
        pending_confirm: 3
      }
    });
  });

  it("严守敏感台账隔离：无 ledger_payment 权的合同员仅见本人单据、不泄露他人单且 canReadLedger=false、拒绝 cross-counts/export", async () => {
    const { prisma, relationshipLedger, service } = makeHarness({
      rolesByProject: new Map<string, RoleKey[]>([["proj-1", ["contract_staff"]]])
    });
    // Only pr-mine is allowed by sensitiveBusinessReadAllowedBatch
    jest
      .spyOn(sensitiveRead, "sensitiveBusinessReadAllowedBatch")
      .mockResolvedValue(new Set(["pr-mine"]));

    prisma.paymentRequest.findMany.mockResolvedValue([
      {
        id: "pr-mine",
        code: "FK-MINE",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        status: "approval_pending",
        requestedAmountCents: 100_000n,
        approvedAmountCents: null,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        paymentMatter: "本人发起申请",
        paymentSubjectType: "our_company",
        createdAt: T2,
        updatedAt: T2
      },
      {
        id: "pr-secret",
        code: "FK-SECRET",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        status: "approved_pending_payment",
        requestedAmountCents: 999_000n,
        approvedAmountCents: 999_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        paymentMatter: "他人敏感付款",
        paymentSubjectType: "our_company",
        createdAt: T2,
        updatedAt: T3
      }
    ]);
    prisma.projectAffiliatePaymentFact.findMany.mockImplementation(async (args: { where: { status: string } }) =>
      args.where.status === "pending_confirm"
        ? [
            {
              id: "apf-other",
              projectId: "proj-1",
              contractLedgerId: "ext-1",
              paymentRequestId: null,
              affiliateNameSnapshot: "施工企业",
              counterpartyName: "他人班组",
              amountCents: 50_000n,
              status: "pending_confirm",
              recordedByUserId: "u-other",
              createdAt: T2,
              updatedAt: T2
            }
          ]
        : []
    );

    const result = await service.listUnified("u-staff");
    expect(result.items.map((r) => r.code)).toEqual(["FK-MINE"]);
    expect(result.paidLedgerCrossCount).toEqual({
      canReadLedger: false,
      paidTotal: 0,
      paidByCategory: { inside: 0, outside: 0, non_contract: 0 },
      unclassifiedCount: 0
    });
    expect(relationshipLedger.list).not.toHaveBeenCalled();

    await expect(service.getLedgerCrossCounts("u-staff")).rejects.toThrow(ForbiddenException);
    await expect(service.exportUnified("u-staff", {})).rejects.toThrow(ForbiddenException);
  });

  it("支持全量筛选（relationship/dateFrom/dateTo/keyword）、排序（amount/projectName）分页与导出（含 columns）", async () => {
    const { prisma, audit, service } = makeHarness({
      visibleProjectIds: ["proj-1", "proj-2"],
      rolesByProject: new Map<string, RoleKey[]>([
        ["proj-1", ["chairman"]],
        ["proj-2", ["chairman"]]
      ])
    });
    jest
      .spyOn(sensitiveRead, "sensitiveBusinessReadAllowedBatch")
      .mockImplementation(async (_p, _t, _u, items) => new Set(items.map((i) => i.businessId)));

    prisma.paymentRequest.findMany.mockResolvedValue([
      {
        id: "pr-a",
        code: "FK-A",
        projectId: "proj-2",
        contractId: null,
        contractVersionId: null,
        status: "approved_pending_payment",
        requestedAmountCents: 300_000n,
        approvedAmountCents: 300_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        paymentMatter: "无合同零星押金",
        paymentSubjectType: "our_company",
        createdAt: new Date("2026-12-10T02:00:00.000Z"),
        updatedAt: new Date("2026-12-10T02:00:00.000Z")
      },
      {
        id: "pr-b",
        code: "FK-B",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        status: "approved_pending_payment",
        requestedAmountCents: 900_000n,
        approvedAmountCents: 900_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        paymentMatter: "幕墙大额进度款",
        paymentSubjectType: "our_company",
        createdAt: new Date("2026-12-22T02:00:00.000Z"),
        updatedAt: new Date("2026-12-22T02:00:00.000Z")
      }
    ]);

    const sortedAmount = await service.listUnified("u-chair", {
      sort: "amount:desc",
      page: 1,
      pageSize: 1
    });
    expect(sortedAmount.meta).toEqual({ page: 1, pageSize: 1, total: 2, totalPages: 2 });
    expect(sortedAmount.items[0]?.code).toBe("FK-B");
    // Read-only chairman must NOT see cashier write action label
    expect(sortedAmount.items[0]?.primaryActionLabel).toBe("查看详情");

    const filteredDate = await service.listUnified("u-chair", {
      dateFrom: "2026-12-20",
      dateTo: "2026-12-31",
      relationship: "inside"
    });
    expect(filteredDate.items.map((r) => r.code)).toEqual(["FK-B"]);

    const exported = await service.exportUnified("u-chair", {
      view: "in_progress",
      columns: "code,title,payableAmountCents,statusLabel"
    });
    expect(exported.exportedRows).toBe(2);
    expect(exported.fileName).toContain("付款工作台-办理中-");
    expect(Buffer.isBuffer(exported.buffer)).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ action: "payment.workbench_unified.export" })
    );
  });

  it("跨页对账计数准确累计 non_contract 无合同实付分类并保持总笔数守恒", async () => {
    const { service } = makeHarness({
      ledgerRows: [
        { id: "exec-inside-1", relationship: "inside" },
        { id: "exec-outside-1", relationship: "outside" },
        { id: "exec-nc-1", relationship: "non_contract" },
        { id: "exec-nc-2", relationship: "non_contract" },
        { id: "exec-unclass-1", relationship: "unclassified" }
      ]
    });

    const cross = await service.getLedgerCrossCounts("u-fin");
    expect(cross.paidByCategory).toEqual({ inside: 1, outside: 1, non_contract: 2 });
    expect(cross.unclassifiedCount).toBe(1);
    expect(cross.paidTotal).toBe(5);
  });

  it("B9 生产真实写路径（plan.status=rejected + approval.status=rejected + log.comment）、独立退回非申请人只读摘要与综合部主管 ?openPayment=1", async () => {
    const { prisma, service } = makeHarness({
      rolesByProject: new Map<string, RoleKey[]>([
        ["proj-1", ["comprehensive_director"]]
      ])
    });
    jest
      .spyOn(sensitiveRead, "sensitiveBusinessReadAllowedBatch")
      .mockImplementation(async (_p, _t, _u, items) => new Set(items.map((i) => i.businessId)));

    prisma.paymentRequest.findMany.mockResolvedValue([
      {
        id: "pr-plan-rejected",
        code: "FK-PLAN-REJ",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        paymentPlanId: "plan-rej-1",
        status: "draft",
        requestedAmountCents: 300_000n,
        approvedAmountCents: null,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        paymentMatter: "资金计划驳回子单",
        paymentSubjectType: "our_company",
        createdAt: T2,
        updatedAt: T3
      },
      {
        id: "pr-ind-returned",
        code: "FK-IND-RET",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        paymentPlanId: null,
        status: "draft",
        requestedAmountCents: 200_000n,
        approvedAmountCents: null,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        paymentMatter: "独立申请退回单",
        paymentSubjectType: "our_company",
        createdAt: T2,
        updatedAt: T3
      },
      {
        id: "pr-ready-exec",
        code: "FK-READY-EXEC",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        paymentPlanId: null,
        status: "approved_pending_payment",
        requestedAmountCents: 150_000n,
        approvedAmountCents: 150_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        paymentMatter: "综合主管公共现金待付单",
        paymentSubjectType: "our_company",
        createdAt: T2,
        updatedAt: T3
      }
    ]);
    prisma.paymentPlan.findMany.mockResolvedValue([
      {
        id: "plan-rej-1",
        code: "ZJJH-REJ",
        title: "退回重报资金计划",
        status: "rejected",
        createdByUserId: "u-staff",
        submittedByUserId: "u-staff"
      }
    ]);
    prisma.approvalInstance.findMany.mockResolvedValue([
      {
        id: "ai-plan-rej",
        businessType: "project_fund_plan",
        businessId: "plan-rej-1",
        status: "rejected",
        applicantUserId: "u-staff",
        createdAt: T2,
        updatedAt: T3
      },
      {
        id: "ai-ind-ret",
        businessType: "payment_request",
        businessId: "pr-ind-returned",
        status: "returned_to_applicant",
        applicantUserId: "u-staff",
        createdAt: T2,
        updatedAt: T3
      }
    ]);
    prisma.approvalActionLog.findMany.mockResolvedValue([
      {
        approvalInstanceId: "ai-plan-rej",
        action: "reject",
        comment: "请补充工程量核对表",
        metadata: { paymentPlanId: "plan-rej-1" }
      },
      {
        approvalInstanceId: "ai-ind-ret",
        action: "return_to_applicant",
        comment: "收款账号与合同不一致",
        metadata: {}
      }
    ]);

    // 1. 综合部主管（非申请人）查看 returned_for_revision：
    // R2 P1-4 退回/撤回草稿严守隐私边界，非申请人（含敏感台账岗位）均不可见他人退回的资金计划子单或独立付款草稿
    const returnedByDirector = await service.listUnified("u-fin", { view: "returned_for_revision" });
    expect(returnedByDirector.items).toHaveLength(0);
    expect(returnedByDirector.viewCounts.returned_for_revision).toBe(0);

    // 2. 综合部主管查看办理中待付单：支持一键 ?openPayment=1 登记实付
    const inProgressByDirector = await service.listUnified("u-fin", { view: "in_progress" });
    expect(inProgressByDirector.items.find((r) => r.code === "FK-READY-EXEC")).toMatchObject({
      targetPath: "/付款管理/pr-ready-exec?openPayment=1",
      primaryActionLabel: "去登记实付",
      isMyTurn: true
    });

    // 3. 申请人本人（合同员）查看 returned_for_revision：资金计划子单进 returned_for_revision（绝不误落 my_drafts），独立退回单支持修改重提
    const staffHarness = makeHarness({
      rolesByProject: new Map<string, RoleKey[]>([["proj-1", ["contract_staff"]]])
    });
    staffHarness.prisma.paymentRequest.findMany.mockResolvedValue(
      await prisma.paymentRequest.findMany()
    );
    staffHarness.prisma.paymentPlan.findMany.mockResolvedValue(
      await prisma.paymentPlan.findMany()
    );
    staffHarness.prisma.approvalInstance.findMany.mockResolvedValue(
      await prisma.approvalInstance.findMany()
    );
    staffHarness.prisma.approvalActionLog.findMany.mockResolvedValue(
      await prisma.approvalActionLog.findMany()
    );
    const returnedByStaff = await staffHarness.service.listUnified("u-staff", {
      view: "returned_for_revision"
    });
    expect(returnedByStaff.viewCounts.my_drafts).toBe(0);
    expect(returnedByStaff.viewCounts.returned_for_revision).toBe(2);
    expect(returnedByStaff.items.find((r) => r.code === "FK-PLAN-REJ")).toMatchObject({
      targetPath: "/项目资金计划/plan-rej-1",
      primaryActionLabel: "修改资金计划",
      returnReason: "请补充工程量核对表"
    });
    expect(returnedByStaff.items.find((r) => r.code === "FK-IND-RET")).toMatchObject({
      targetPath: "/付款工作台/新建?resubmitPaymentId=pr-ind-returned",
      primaryActionLabel: "修改重提",
      returnReason: "收款账号与合同不一致"
    });
  });

  it("P1-3 + P1-10: scopes exported my_drafts to exportableProjectIds and surfaces Wave 3 proxy/correction draft, returned, ended rows with strict draft privacy", async () => {
    const dualHarness = makeHarness({
      visibleProjectIds: ["proj-A", "proj-B"],
      rolesByProject: new Map<string, RoleKey[]>([
        ["proj-A", ["finance_director"]],
        ["proj-B", ["contract_staff"]]
      ])
    });
    dualHarness.prisma.project.findMany.mockResolvedValue([
      { id: "proj-A", name: "可导出项目A", contractingMode: "affiliated" },
      { id: "proj-B", name: "无导出权项目B", contractingMode: "affiliated" }
    ]);
    dualHarness.prisma.userFormDraft.findMany.mockResolvedValue([
      {
        id: "draft-A",
        ownerUserId: "u-dual",
        formKey: "payment_request",
        title: "项目A草稿",
        amountText: "1000",
        projectId: "proj-A",
        payload: { counterpartyName: "收款A" },
        createdAt: T1,
        updatedAt: T2
      },
      {
        id: "draft-B",
        ownerUserId: "u-dual",
        formKey: "payment_request",
        title: "项目B无权导出草稿",
        amountText: "2000",
        projectId: "proj-B",
        payload: { counterpartyName: "收款B" },
        createdAt: T1,
        updatedAt: T3
      }
    ]);
    const exported = await dualHarness.service.exportUnified("u-dual", { view: "my_drafts" });
    expect(exported.exportedRows).toBe(1);

    // Wave 3 ContractProxyExecution & PaymentExecutionCorrection statuses
    const wave3Harness = makeHarness({
      visibleProjectIds: ["proj-1"],
      rolesByProject: new Map<string, RoleKey[]>([["proj-1", ["finance_director"]]])
    });
    wave3Harness.prisma.contractProxyExecution.findMany.mockResolvedValue([
      {
        id: "proxy-draft-mine",
        projectId: "proj-1",
        paymentRequestId: null,
        entryKind: "payment",
        amountCents: 10_000n,
        bankReference: "PX-D1",
        reason: "本人代付草稿",
        status: "draft",
        recordedByUserId: "u-fin",
        frozenSource: { contractRelationship: "inside", reference: "HT-1", counterparty: "乙", debtor: { name: "甲" }, actualPayer: { name: "丙" } },
        createdAt: T1
      },
      {
        id: "proxy-ret-other",
        projectId: "proj-1",
        paymentRequestId: null,
        entryKind: "payment",
        amountCents: 20_000n,
        bankReference: "PX-R1",
        reason: "他人退回代付",
        status: "returned",
        recordedByUserId: "u-other",
        frozenSource: { contractRelationship: "inside", reference: "HT-1", counterparty: "乙", debtor: { name: "甲" }, actualPayer: { name: "丙" } },
        createdAt: T2
      },
      {
        id: "proxy-cancelled",
        projectId: "proj-1",
        paymentRequestId: null,
        entryKind: "payment",
        amountCents: 30_000n,
        bankReference: "PX-C1",
        reason: "已取消代付",
        status: "cancelled",
        recordedByUserId: "u-other",
        frozenSource: { contractRelationship: "inside", reference: "HT-1", counterparty: "乙", debtor: { name: "甲" }, actualPayer: { name: "丙" } },
        createdAt: T3
      }
    ]);
    wave3Harness.prisma.paymentExecutionCorrection.findMany.mockResolvedValue([
      {
        id: "corr-draft-other",
        paymentExecutionId: "exec-1",
        paymentRequestId: "pr-1",
        projectId: "proj-1",
        status: "draft",
        correctionReason: "他人更正草稿",
        originalAmountCents: 10_000n,
        correctedAmountCents: 12_000n,
        amountDeltaCents: 2_000n,
        originalPaidAt: T1,
        correctedPaidAt: T1,
        requestedByUserId: "u-other",
        createdAt: T1,
        updatedAt: T1
      },
      {
        id: "corr-rejected",
        paymentExecutionId: "exec-1",
        paymentRequestId: "pr-1",
        projectId: "proj-1",
        status: "rejected",
        correctionReason: "已驳回更正",
        rejectionReason: "凭证不符",
        originalAmountCents: 10_000n,
        correctedAmountCents: 15_000n,
        amountDeltaCents: 5_000n,
        originalPaidAt: T1,
        correctedPaidAt: T1,
        requestedByUserId: "u-other",
        createdAt: T2,
        updatedAt: T2
      }
    ]);

    const finDrafts = await wave3Harness.service.listUnified("u-fin", { view: "my_drafts" });
    expect(finDrafts.items.map((r) => r.entityId)).toEqual(["proxy-draft-mine"]);

    // u-fin cannot see u-other's returned proxy execution
    const finReturned = await wave3Harness.service.listUnified("u-fin", { view: "returned_for_revision" });
    expect(finReturned.items).toHaveLength(0);

    // Ended includes cancelled proxy + rejected correction with rejectionReason
    const finEnded = await wave3Harness.service.listUnified("u-fin", { view: "ended" });
    expect(finEnded.items.map((r) => r.entityId).sort()).toEqual(["corr-rejected", "proxy-cancelled"]);
    expect(finEnded.items.find((r) => r.entityId === "corr-rejected")?.returnReason).toBe("凭证不符");
  });

  it("R2 P1-4: strictly isolates standalone returned/withdrawn PaymentRequest drafts to the applicant", async () => {
    const h = makeHarness({
      rolesByProject: new Map<string, RoleKey[]>([["proj-1", ["finance_director"]]])
    });
    h.prisma.paymentRequest.findMany.mockResolvedValue([
      {
        id: "pr-standalone-ret",
        code: "FK-RET-001",
        projectId: "proj-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        paymentPlanId: null,
        status: "draft",
        requestedAmountCents: 120_000n,
        approvedAmountCents: null,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        paymentMatter: "退回普通付款单",
        paymentSubjectType: "our_company",
        createdAt: T1,
        updatedAt: T2
      }
    ]);
    h.prisma.approvalInstance.findMany.mockResolvedValue([
      {
        id: "ai-ret-1",
        businessType: "payment_request",
        businessId: "pr-standalone-ret",
        status: "returned",
        applicantUserId: "u-staff",
        currentNodeIndex: 0,
        createdAt: T1,
        updatedAt: T2
      }
    ]);

    // finance_director (u-fin) MUST NOT see u-staff's returned draft payment
    const finReturned = await h.service.listUnified("u-fin", { view: "returned_for_revision" });
    expect(finReturned.items).toHaveLength(0);
    expect(finReturned.viewCounts.returned_for_revision).toBe(0);

    // Applicant u-staff CAN see their own returned draft payment
    const ownerReturned = await h.service.listUnified("u-staff", { view: "returned_for_revision" });
    expect(ownerReturned.items.map((row) => row.code)).toEqual(["FK-RET-001"]);
    expect(ownerReturned.viewCounts.returned_for_revision).toBe(1);
  });
});
