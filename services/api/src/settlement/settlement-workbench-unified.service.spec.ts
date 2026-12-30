import * as ExcelJS from "exceljs";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { SettlementWorkbenchUnifiedService } from "./settlement-workbench-unified.service";

function makeDate(iso: string) {
  return new Date(iso);
}

function createHarness(options?: {
  visibleProjectIds?: string[];
  rolesByProject?: Map<string, string[]>;
  projects?: Array<{ id: string; name: string; contractingMode?: string | null }>;
  signedSettlements?: Array<Record<string, unknown>>;
  affiliateSettlementFacts?: Array<Record<string, unknown>>;
  upstreamOwnerSettlements?: Array<Record<string, unknown>>;
  legacySettlements?: Array<Record<string, unknown>>;
  contracts?: Array<Record<string, unknown>>;
  contractVersions?: Array<Record<string, unknown>>;
  outsideContractFacts?: Array<Record<string, unknown>>;
  upwardContracts?: Array<Record<string, unknown>>;
  users?: Array<{ id: string; name: string }>;
  ledgerResult?: {
    rows: Array<Record<string, unknown>>;
    totals: Array<{ relationship: string; count: number }>;
  };
}) {
  const visibleProjectIds = options?.visibleProjectIds ?? ["p-1", "p-2"];
  const rolesByProject =
    options?.rolesByProject ??
    new Map<string, string[]>([
      ["p-1", ["contract_director"]],
      ["p-2", ["contract_director"]]
    ]);

  const prisma = {
    project: {
      findMany: jest.fn().mockResolvedValue(
        options?.projects ?? [
          { id: "p-1", name: "甲项目", contractingMode: "external_construction_enterprise" },
          { id: "p-2", name: "乙自营项目", contractingMode: "self_operated" }
        ]
      )
    },
    signedContractSettlement: {
      findMany: jest.fn().mockResolvedValue(options?.signedSettlements ?? [])
    },
    projectAffiliateSettlementFact: {
      findMany: jest.fn().mockImplementation(async (args?: { select?: { contractLedgerId?: boolean } }) => {
        if (args?.select?.contractLedgerId) return [];
        return options?.affiliateSettlementFacts ?? [];
      })
    },
    projectUpstreamSettlement: {
      findMany: jest.fn().mockResolvedValue(options?.upstreamOwnerSettlements ?? [])
    },
    settlement: {
      findMany: jest.fn().mockResolvedValue(options?.legacySettlements ?? [])
    },
    settlementDraft: {
      findMany: jest.fn().mockResolvedValue([
        { id: "legacy-draft-404", projectId: "p-1", code: "OLD-DRAFT-404", status: "draft" }
      ])
    },
    contract: {
      findMany: jest.fn().mockResolvedValue(options?.contracts ?? [])
    },
    contractVersion: {
      findMany: jest.fn().mockResolvedValue(options?.contractVersions ?? [])
    },
    projectAffiliateContractFact: {
      findMany: jest.fn().mockResolvedValue(options?.outsideContractFacts ?? [])
    },
    projectAffiliateCompanyContract: {
      findMany: jest.fn().mockResolvedValue(options?.upwardContracts ?? [])
    },
    user: {
      findMany: jest.fn().mockResolvedValue(
        options?.users ?? [
          { id: "u-staff", name: "合同员甲" },
          { id: "u-director", name: "合同主管乙" },
          { id: "u-other", name: "经办丙" }
        ]
      )
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([])
    },
    approvalInstance: {
      findMany: jest.fn().mockResolvedValue([])
    },
    $queryRaw: jest.fn().mockResolvedValue([])
  };

  const visibility = {
    visibleProjectIds: jest.fn().mockResolvedValue(visibleProjectIds),
    effectiveRoleKeysByProject: jest.fn().mockResolvedValue(rolesByProject)
  };

  const relationshipLedger = {
    list: jest.fn().mockResolvedValue(
      options?.ledgerResult ?? {
        rows: [
          { id: "eff-1", relationship: "inside" },
          { id: "eff-2", relationship: "outside" },
          { id: "eff-3", relationship: "owner" },
          { id: "eff-4", relationship: "unclassified" }
        ],
        totals: [
          { relationship: "inside", count: 1 },
          { relationship: "outside", count: 1 },
          { relationship: "owner", count: 1 },
          { relationship: "unclassified", count: 1 }
        ]
      }
    )
  };

  const audit = {
    record: jest.fn().mockResolvedValue({ id: "audit-1" })
  };

  const downloadAnomalyMonitor = {
    recordDownloadAndInspect: jest.fn().mockResolvedValue(undefined)
  };

  const service = new SettlementWorkbenchUnifiedService(
    prisma as never,
    visibility as never,
    relationshipLedger as never,
    audit as never,
    downloadAnomalyMonitor as never
  );

  return { prisma, visibility, relationshipLedger, audit, downloadAnomalyMonitor, service };
}

describe("SettlementWorkbenchUnifiedService (Plan B Phase 3)", () => {
  it("aggregates 4 active sources, enforces S1 (1A exit), eliminates B12 SettlementDraft, and separates B15 approval_rejected into ended", async () => {
    const { prisma, service } = createHarness({
      contracts: [
        {
          id: "c-1",
          code: "HT-001",
          temporaryCode: null,
          name: "钢筋采购合同",
          counterparty: "钢材供应商",
          companyEntityName: "四川建工智管"
        }
      ],
      contractVersions: [
        {
          id: "cv-1",
          contractId: "c-1",
          versionNo: 1,
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-1",
          companyEntityVersionId: "cov-1",
          companyEntityNameSnapshot: "四川建工智管",
          affiliateNameSnapshot: null,
          draftData: null
        }
      ],
      signedSettlements: [
        {
          id: "scs-pending",
          projectId: "p-1",
          contractKind: "downstream",
          contractId: "c-1",
          ownerUserId: "u-staff",
          number: "JS-SIGNED-001",
          amountYuan: { toString: () => "120000.1234" },
          settlementCategory: "progress",
          grossAmountYuan: null,
          deductionAmountYuan: { toString: () => "0" },
          retentionWithheldYuan: { toString: () => "0" },
          payableAmountYuan: { toString: () => "120000.1234" },
          state: "pending_review",
          revision: 1,
          reviewReason: null,
          confirmedContractSource: null,
          createdAt: makeDate("2026-12-20T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-25T08:00:00.000Z")
        },
        {
          id: "scs-draft",
          projectId: "p-1",
          contractKind: "downstream",
          contractId: "c-1",
          ownerUserId: "u-staff",
          number: null,
          amountYuan: null,
          settlementCategory: null,
          grossAmountYuan: null,
          deductionAmountYuan: { toString: () => "0" },
          retentionWithheldYuan: { toString: () => "0" },
          payableAmountYuan: null,
          state: "draft",
          revision: 3,
          reviewReason: null,
          confirmedContractSource: null,
          createdAt: makeDate("2026-12-21T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-26T08:00:00.000Z")
        },
        {
          id: "scs-returned",
          projectId: "p-1",
          contractKind: "downstream",
          contractId: "c-1",
          ownerUserId: "u-staff",
          number: "JS-SIGNED-002",
          amountYuan: { toString: () => "-5000.0000" },
          settlementCategory: "final",
          grossAmountYuan: null,
          deductionAmountYuan: { toString: () => "0" },
          retentionWithheldYuan: { toString: () => "0" },
          payableAmountYuan: { toString: () => "-5000.0000" },
          state: "returned",
          revision: 2,
          reviewReason: "附件缺签章",
          confirmedContractSource: null,
          createdAt: makeDate("2026-12-22T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-27T08:00:00.000Z")
        },
        {
          // Even if DB returned a confirmed record in a stub, FSM must exclude it (S1 1A)
          id: "scs-confirmed-must-exit",
          projectId: "p-1",
          contractKind: "downstream",
          contractId: "c-1",
          ownerUserId: "u-staff",
          number: "JS-CONFIRMED",
          amountYuan: { toString: () => "50000.0000" },
          state: "confirmed",
          revision: 1,
          createdAt: makeDate("2026-12-19T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-19T08:00:00.000Z")
        }
      ],
      affiliateSettlementFacts: [
        {
          id: "asf-pending",
          projectId: "p-1",
          contractLedgerId: "ext-ledger-1",
          affiliateCompanyContractId: null,
          effectDirection: "decrease",
          counterpartyName: "劳务班组",
          periodLabel: "2026年12月扣减结算",
          amountCents: 300_000n,
          affiliateNameSnapshot: "施工企业甲",
          recordedByUserId: "u-staff",
          confirmedByUserId: null,
          status: "pending_confirm",
          createdAt: makeDate("2026-12-23T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-24T08:00:00.000Z")
        }
      ],
      upstreamOwnerSettlements: [
        {
          id: "us-pending",
          projectId: "p-1",
          periodLabel: "第3期业主结算",
          approvingPartyName: "城投业主",
          affiliateNameSnapshot: "施工企业甲",
          approvedAmountCents: 80_000_000n,
          isFinal: false,
          recordedByUserId: "u-staff",
          confirmedByUserId: null,
          status: "pending_confirm",
          voidedAt: null,
          voidReason: null,
          createdAt: makeDate("2026-12-22T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-23T08:00:00.000Z")
        },
        {
          id: "us-voided",
          projectId: "p-1",
          periodLabel: "作废业主结算",
          approvingPartyName: "城投业主",
          affiliateNameSnapshot: "施工企业甲",
          approvedAmountCents: 10_000_000n,
          isFinal: false,
          recordedByUserId: "u-staff",
          confirmedByUserId: null,
          status: "confirmed",
          voidedAt: makeDate("2026-12-28T00:00:00.000Z"),
          voidReason: "录入错误作废",
          createdAt: makeDate("2026-12-18T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-28T00:00:00.000Z")
        }
      ],
      legacySettlements: [
        {
          id: "leg-in-progress",
          projectId: "p-1",
          contractId: "c-1",
          contractVersionId: "cv-1",
          code: "JS-LEG-001",
          periodLabel: "2026-11",
          status: "pending_archive_confirm",
          amountCents: 45_000_000n,
          payableAmountCents: 45_000_000n,
          isFinal: false,
          preparedByUserId: "u-staff",
          createdAt: makeDate("2026-12-15T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-22T08:00:00.000Z")
        },
        {
          id: "leg-rejected",
          projectId: "p-1",
          contractId: "c-1",
          contractVersionId: "cv-1",
          code: "JS-LEG-REJ",
          periodLabel: "2026-10",
          status: "approval_rejected",
          amountCents: 10_000_000n,
          payableAmountCents: 10_000_000n,
          isFinal: false,
          preparedByUserId: "u-staff",
          createdAt: makeDate("2026-12-10T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-11T08:00:00.000Z")
        },
        {
          id: "leg-effective-must-exit",
          projectId: "p-1",
          contractId: "c-1",
          contractVersionId: "cv-1",
          code: "JS-LEG-EFF",
          periodLabel: "2026-09",
          status: "effective",
          amountCents: 20_000_000n,
          payableAmountCents: 20_000_000n,
          isFinal: false,
          preparedByUserId: "u-staff",
          createdAt: makeDate("2026-12-01T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-02T08:00:00.000Z")
        }
      ]
    });

    const inProgress = await service.listUnified("u-director", { view: "in_progress" });
    expect(prisma.settlementDraft.findMany).not.toHaveBeenCalled();
    expect(inProgress.viewCounts).toEqual({
      in_progress: 4,
      my_drafts: 1,
      returned_for_revision: 1,
      ended: 2
    });
    expect(inProgress.stageCounts).toEqual({
      pending_review: 1,
      pending_confirm: 2,
      legacy_in_progress: 1,
      returned_for_revision: 1
    });
    expect(inProgress.effectiveCrossCount).toEqual({
      canReadLedger: true,
      effectiveTotal: 4,
      effectiveByCategory: { inside: 1, outside: 1, upward: 0, owner: 1 },
      unclassifiedCount: 1
    });
    expect(inProgress.items.map((row) => row.rowKey)).toEqual([
      "signed_contract_settlement:scs-pending",
      "affiliate_settlement_fact:asf-pending",
      "upstream_owner_settlement:us-pending",
      "legacy_settlement:leg-in-progress"
    ]);
    const signedPending = inProgress.items[0]!;
    expect(signedPending).toMatchObject({
      amountYuan: "120000.1234",
      amountCents: null,
      direction: "positive",
      stage: "pending_review",
      primaryActionLabel: "去复核",
      isMyTurn: true,
      targetPath: "/结算工作台/已签登记?projectId=p-1&contractId=c-1&settlementId=scs-pending"
    });
    const affiliateNeg = inProgress.items[1]!;
    expect(affiliateNeg).toMatchObject({
      relationship: "outside",
      direction: "negative",
      amountCents: "-300000",
      amountYuan: "-3000.0000",
      primaryActionLabel: "去确认",
      targetPath:
        "/项目经营?projectId=p-1&tab=affiliate-business&subTab=settlement&recordId=asf-pending"
    });

    const ended = await service.listUnified("u-director", { view: "ended" });
    const rejectedLegacy = ended.items.find((row) => row.entityId === "leg-rejected");
    expect(rejectedLegacy).toMatchObject({
      bucket: "ended",
      stage: "ended",
      status: "approval_rejected",
      statusLabel: "审批已驳回",
      currentHandlerNames: [],
      isMyTurn: false
    });

    const returned = await service.listUnified("u-director", { view: "returned_for_revision" });
    expect(returned.items[0]).toMatchObject({
      entityId: "scs-returned",
      direction: "negative",
      returnReason: "附件缺签章"
    });
  });

  it("enforces 14-role ledger boundary, hides others' drafts, and protects non-overview / read-only roles with safe targetPath=''", async () => {
    const sharedRows = {
      signedSettlements: [
        {
          id: "scs-draft-other",
          projectId: "p-1",
          contractKind: "downstream",
          contractId: "c-1",
          ownerUserId: "u-other",
          number: "JS-D-OTHER",
          amountYuan: { toString: () => "1000.0000" },
          state: "draft",
          revision: 1,
          createdAt: makeDate("2026-12-20T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-20T08:00:00.000Z")
        },
        {
          id: "scs-draft-mine",
          projectId: "p-1",
          contractKind: "downstream",
          contractId: "c-1",
          ownerUserId: "u-staff",
          number: "JS-D-MINE",
          amountYuan: { toString: () => "2000.0000" },
          state: "draft",
          revision: 2,
          createdAt: makeDate("2026-12-21T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-21T08:00:00.000Z")
        },
        {
          id: "scs-pending-other",
          projectId: "p-1",
          contractKind: "downstream",
          contractId: "c-1",
          ownerUserId: "u-other",
          number: "JS-P-OTHER",
          amountYuan: { toString: () => "3000.0000" },
          state: "pending_review",
          revision: 1,
          createdAt: makeDate("2026-12-22T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-22T08:00:00.000Z")
        }
      ],
      affiliateSettlementFacts: [
        {
          id: "asf-1",
          projectId: "p-1",
          contractLedgerId: "ext-1",
          affiliateCompanyContractId: null,
          effectDirection: "increase",
          counterpartyName: "班组A",
          periodLabel: "12月表外结算",
          amountCents: 500_000n,
          affiliateNameSnapshot: "施工企业甲",
          recordedByUserId: "u-other",
          confirmedByUserId: null,
          status: "pending_confirm",
          createdAt: makeDate("2026-12-23T08:00:00.000Z"),
          updatedAt: makeDate("2026-12-23T08:00:00.000Z")
        }
      ]
    };

    // 1. budget_staff (in 14-role SETTLEMENT_LEDGER_READ_ROLE_KEYS, NO /项目经营, NO /结算工作台/已签登记)
    const budgetHarness = createHarness({
      ...sharedRows,
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["budget_staff"]]])
    });
    const budgetRes = await budgetHarness.service.listUnified("u-budget", { view: "in_progress" });
    expect(budgetRes.effectiveCrossCount.canReadLedger).toBe(true);
    expect(budgetRes.effectiveCrossCount.effectiveTotal).toBe(4);
    expect(budgetRes.viewCounts.my_drafts).toBe(0); // cannot see anyone else's drafts
    expect(budgetRes.items).toHaveLength(2);
    for (const row of budgetRes.items) {
      expect(row.targetPath).toBe("");
      expect(row.primaryActionLabel).toBe("查看摘要");
    }

    // 2. contract_staff (in 14-role SETTLEMENT_LEDGER_READ_ROLE_KEYS, HAS /结算工作台/已签登记, NO /项目经营)
    const contractStaffHarness = createHarness({
      ...sharedRows,
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["contract_staff"]]])
    });
    const staffDrafts = await contractStaffHarness.service.listUnified("u-staff", {
      view: "my_drafts"
    });
    expect(staffDrafts.items.map((r) => r.entityId)).toEqual(["scs-draft-mine"]);
    expect(staffDrafts.items[0]).toMatchObject({
      canDeleteDraft: true,
      draftRevision: 2,
      primaryActionLabel: "继续编辑"
    });
    const staffInProgress = await contractStaffHarness.service.listUnified("u-staff", {
      view: "in_progress"
    });
    expect(
      staffInProgress.items.find((r) => r.entityId === "asf-1")
    ).toMatchObject({
      targetPath: "",
      primaryActionLabel: "查看摘要"
    });
    expect(
      staffInProgress.items.find((r) => r.entityId === "scs-pending-other")?.targetPath
    ).toContain("/结算工作台/已签登记?");

    // 3. material_staff (NOT in 14-role SETTLEMENT_LEDGER_READ_ROLE_KEYS)
    const nonLedgerHarness = createHarness({
      ...sharedRows,
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["material_staff"]]])
    });
    const nonLedgerRes = await nonLedgerHarness.service.listUnified("u-mat", {
      view: "in_progress"
    });
    expect(nonLedgerRes.effectiveCrossCount).toEqual({
      canReadLedger: false,
      effectiveTotal: 0,
      effectiveByCategory: { inside: 0, outside: 0, upward: 0, owner: 0 },
      unclassifiedCount: 0
    });
    expect(nonLedgerHarness.relationshipLedger.list).not.toHaveBeenCalled();
    expect(nonLedgerRes.items).toHaveLength(0);
    await expect(
      nonLedgerHarness.service.getLedgerCrossCounts("u-mat", "p-1")
    ).rejects.toThrow(ForbiddenException);
  });

  it("supports server-side filtering, dynamic viewCounts/stageCounts, sorting (nulls last), and pagination", async () => {
    const { service } = createHarness({
      projects: [
        { id: "p-1", name: "阿尔法项目", contractingMode: "external_construction_enterprise" },
        { id: "p-2", name: "贝塔项目", contractingMode: "self_operated" }
      ],
      signedSettlements: [
        {
          id: "scs-a",
          projectId: "p-2",
          contractKind: "downstream",
          contractId: "c-2",
          ownerUserId: "u-staff",
          number: "JS-A",
          amountYuan: { toString: () => "50000.0000" },
          state: "pending_review",
          revision: 1,
          createdAt: makeDate("2026-12-10T02:00:00.000Z"),
          updatedAt: makeDate("2026-12-20T02:00:00.000Z")
        },
        {
          id: "scs-b",
          projectId: "p-1",
          contractKind: "downstream",
          contractId: "c-1",
          ownerUserId: "u-staff",
          number: "JS-B",
          amountYuan: { toString: () => "-12000.0000" },
          state: "pending_review",
          revision: 1,
          createdAt: makeDate("2026-12-15T02:00:00.000Z"),
          updatedAt: makeDate("2026-12-25T02:00:00.000Z")
        },
        {
          id: "scs-c",
          projectId: "p-1",
          contractKind: "downstream",
          contractId: "c-1",
          ownerUserId: "u-staff",
          number: "JS-C",
          amountYuan: null,
          state: "draft",
          revision: 1,
          createdAt: makeDate("2026-12-15T03:00:00.000Z"),
          updatedAt: makeDate("2026-12-26T02:00:00.000Z")
        }
      ]
    });

    const negOnly = await service.listUnified("u-director", {
      view: "in_progress",
      direction: "negative"
    });
    expect(negOnly.viewCounts.in_progress).toBe(1);
    expect(negOnly.stageCounts.pending_review).toBe(1);
    expect(negOnly.items.map((r) => r.entityId)).toEqual(["scs-b"]);

    const dateFiltered = await service.listUnified("u-director", {
      view: "in_progress",
      dateFrom: "2026-12-15",
      dateTo: "2026-12-15"
    });
    expect(dateFiltered.viewCounts).toEqual({
      in_progress: 1,
      my_drafts: 1,
      returned_for_revision: 0,
      ended: 0
    });

    const sortedByProject = await service.listUnified("u-director", {
      view: "in_progress",
      sort: "projectName:asc",
      page: 1,
      pageSize: 1
    });
    expect(sortedByProject.meta).toEqual({ page: 1, pageSize: 1, total: 2, totalPages: 2 });
    expect(sortedByProject.items[0]?.projectName).toBe("阿尔法项目");

    await expect(
      service.listUnified("u-director", { dateFrom: "2026-12-20", dateTo: "2026-12-10" })
    ).rejects.toThrow(BadRequestException);
  });

  it("returns exact cross-counts aligned with ContractRelationshipLedger(settlements) and exports >100 rows without truncation", async () => {
    const manySigned = Array.from({ length: 125 }, (_, index) => ({
      id: `scs-${index + 1}`,
      projectId: "p-1",
      contractKind: "downstream",
      contractId: "c-1",
      ownerUserId: "u-staff",
      number: `JS-${String(index + 1).padStart(3, "0")}`,
      amountYuan: { toString: () => `${(index + 1) * 100}.0000` },
      state: "pending_review",
      revision: 1,
      createdAt: makeDate("2026-12-20T08:00:00.000Z"),
      updatedAt: makeDate("2026-12-20T08:00:00.000Z")
    }));
    const { service, audit, downloadAnomalyMonitor } = createHarness({
      signedSettlements: manySigned
    });

    const counts = await service.getLedgerCrossCounts("u-director", "p-1");
    expect(counts).toEqual({
      effectiveTotal: 4,
      effectiveByCategory: { inside: 1, outside: 1, upward: 0, owner: 1 },
      unclassifiedCount: 1,
      inProgressTotal: 125,
      inProgressByStage: {
        pending_review: 125,
        pending_confirm: 0,
        legacy_in_progress: 0
      }
    });

    const exported = await service.exportUnified("u-director", ["p-1"], {
      view: "in_progress",
      columns: "code,title,project,amount,status"
    });
    expect(exported.exportedRows).toBe(125);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("结算工作台-办理中");
    expect(sheet).toBeDefined();
    // Header row + 125 data rows (no 100-row truncation!)
    expect(sheet!.rowCount).toBeGreaterThanOrEqual(126);
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorUserId: "u-director",
        action: "settlement.workbench_unified.export",
        metadata: expect.objectContaining({ exportedRows: 125 })
      })
    );
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith(
      expect.objectContaining({ source: "ledger_export" })
    );
  });

  it("gates legacy_settlement targetPath by sensitiveBusinessReadAllowed so 4 newly granted settlement ledger roles get readonly summary instead of 404 on unrelated legacy rows", async () => {
    const legacyRow = {
      id: "leg-other-1",
      code: "JS-OLD-OTHER-1",
      projectId: "p-1",
      contractId: "c-1",
      contractVersionId: "cv-1",
      periodLabel: "2026-08",
      amountCents: 120_000n,
      payableAmountCents: 120_000n,
      status: "in_approval",
      isFinal: false,
      preparedByUserId: "u-other",
      createdAt: makeDate("2026-08-10T08:00:00.000Z"),
      updatedAt: makeDate("2026-08-11T08:00:00.000Z")
    };
    const legacyMineRow = {
      ...legacyRow,
      id: "leg-mine-1",
      code: "JS-OLD-MINE-1",
      preparedByUserId: "u-budget"
    };

    const budgetHarness = createHarness({
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["budget_staff"]]]),
      legacySettlements: [legacyRow, legacyMineRow]
    });
    const budgetRes = await budgetHarness.service.listUnified("u-budget", { view: "in_progress" });
    expect(budgetRes.items).toHaveLength(2);
    expect(budgetRes.items.find((r) => r.entityId === "leg-other-1")).toMatchObject({
      targetPath: "",
      primaryActionLabel: "查看摘要"
    });
    expect(budgetRes.items.find((r) => r.entityId === "leg-mine-1")).toMatchObject({
      targetPath: "/结算管理/leg-mine-1"
    });

    const directorHarness = createHarness({
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["contract_director"]]]),
      legacySettlements: [legacyRow]
    });
    const directorRes = await directorHarness.service.listUnified("u-director", { view: "in_progress" });
    expect(directorRes.items[0]).toMatchObject({
      entityId: "leg-other-1",
      targetPath: "/结算管理/leg-other-1"
    });
  });

  it("hides returned SignedContractSettlement from non-owner non-director roles (another contract_staff, budget_staff, super_admin) while keeping owner & contract_director access", async () => {
    const returnedSigned = {
      id: "scs-returned-private",
      projectId: "p-1",
      contractKind: "downstream",
      contractId: "c-1",
      ownerUserId: "u-staff",
      number: "JS-RET-PRIV",
      amountYuan: { toString: () => "8800.0000" },
      state: "returned",
      revision: 2,
      reviewReason: "发票未齐",
      createdAt: makeDate("2026-12-20T08:00:00.000Z"),
      updatedAt: makeDate("2026-12-21T08:00:00.000Z")
    };

    // Another contract_staff cannot see u-staff's returned draft
    const otherStaffHarness = createHarness({
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["contract_staff"]]]),
      signedSettlements: [returnedSigned]
    });
    const otherStaffRes = await otherStaffHarness.service.listUnified("u-other", {
      view: "returned_for_revision"
    });
    expect(otherStaffRes.viewCounts.returned_for_revision).toBe(0);
    expect(otherStaffRes.items).toHaveLength(0);

    // budget_staff (has 14-role ledger read) cannot see u-staff's returned draft
    const budgetHarness = createHarness({
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["budget_staff"]]]),
      signedSettlements: [returnedSigned]
    });
    const budgetRes = await budgetHarness.service.listUnified("u-budget", {
      view: "returned_for_revision"
    });
    expect(budgetRes.viewCounts.returned_for_revision).toBe(0);
    expect(budgetRes.items).toHaveLength(0);

    // super_admin cannot see u-staff's returned draft
    const adminHarness = createHarness({
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["super_admin"]]]),
      signedSettlements: [returnedSigned]
    });
    const adminRes = await adminHarness.service.listUnified("u-admin", {
      view: "returned_for_revision"
    });
    expect(adminRes.viewCounts.returned_for_revision).toBe(0);
    expect(adminRes.items).toHaveLength(0);

    // Owner (u-staff) CAN see their own returned draft
    const ownerHarness = createHarness({
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["contract_staff"]]]),
      signedSettlements: [returnedSigned]
    });
    const ownerRes = await ownerHarness.service.listUnified("u-staff", {
      view: "returned_for_revision"
    });
    expect(ownerRes.viewCounts.returned_for_revision).toBe(1);
    expect(ownerRes.items[0]).toMatchObject({
      entityId: "scs-returned-private",
      returnReason: "发票未齐"
    });

    // Project contract_director CAN supervise returned drafts
    const directorHarness = createHarness({
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["contract_director"]]]),
      signedSettlements: [returnedSigned]
    });
    const directorRes = await directorHarness.service.listUnified("u-director", {
      view: "returned_for_revision"
    });
    expect(directorRes.viewCounts.returned_for_revision).toBe(1);
    expect(directorRes.items[0]?.entityId).toBe("scs-returned-private");
  });

  it("populates legacy Settlement returnReason from latest ApprovalActionLog comment (with metadata fallback)", async () => {
    const legacyReturned = {
      id: "leg-ret-1",
      projectId: "p-1",
      contractId: "c-1",
      contractVersionId: "cv-1",
      code: "JS-LEG-RET-1",
      periodLabel: "2026-11",
      status: "returned",
      amountCents: 15_000_000n,
      payableAmountCents: 15_000_000n,
      isFinal: false,
      preparedByUserId: "u-staff",
      createdAt: makeDate("2026-12-10T08:00:00.000Z"),
      updatedAt: makeDate("2026-12-12T08:00:00.000Z")
    };
    const legacyRejected = {
      ...legacyReturned,
      id: "leg-rej-2",
      code: "JS-LEG-REJ-2",
      status: "approval_rejected"
    };

    const harness = createHarness({
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["contract_director"]]]),
      legacySettlements: [legacyReturned, legacyRejected]
    });
    harness.prisma.approvalInstance.findMany.mockResolvedValue([
      { id: "inst-ret-1", businessId: "leg-ret-1", status: "returned" },
      { id: "inst-rej-2", businessId: "leg-rej-2", status: "rejected" }
    ]);
    (harness.prisma as Record<string, unknown>).approvalActionLog = {
      findMany: jest.fn().mockResolvedValue([
        {
          approvalInstanceId: "inst-ret-1",
          action: "return_to_applicant",
          comment: "工程量核对表缺甲方签字",
          metadata: null
        },
        {
          approvalInstanceId: "inst-rej-2",
          action: "reject",
          comment: null,
          metadata: { reason: "超过合同暂定上限" }
        }
      ])
    };

    const returnedRes = await harness.service.listUnified("u-director", {
      view: "returned_for_revision"
    });
    expect(returnedRes.items[0]).toMatchObject({
      entityId: "leg-ret-1",
      returnReason: "工程量核对表缺甲方签字"
    });

    const endedRes = await harness.service.listUnified("u-director", {
      view: "ended"
    });
    expect(endedRes.items[0]).toMatchObject({
      entityId: "leg-rej-2",
      returnReason: "超过合同暂定上限"
    });
  });

  it("P1-3: restricts legacy Settlement draft/returned/withdrawn strictly to preparer or contract_director", async () => {
    const legacyPrivateRows = [
      {
        id: "leg-draft-priv",
        projectId: "p-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        code: "JS-LEG-DRAFT",
        periodLabel: "2026-11",
        status: "draft",
        amountCents: 100_000n,
        payableAmountCents: 100_000n,
        isFinal: false,
        preparedByUserId: "u-owner",
        createdAt: makeDate("2026-12-10T08:00:00.000Z"),
        updatedAt: makeDate("2026-12-12T08:00:00.000Z")
      },
      {
        id: "leg-ret-priv",
        projectId: "p-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        code: "JS-LEG-RET",
        periodLabel: "2026-11",
        status: "returned",
        amountCents: 200_000n,
        payableAmountCents: 200_000n,
        isFinal: false,
        preparedByUserId: "u-owner",
        createdAt: makeDate("2026-12-10T08:00:00.000Z"),
        updatedAt: makeDate("2026-12-12T08:00:00.000Z")
      },
      {
        id: "leg-wd-priv",
        projectId: "p-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        code: "JS-LEG-WD",
        periodLabel: "2026-11",
        status: "withdrawn",
        amountCents: 300_000n,
        payableAmountCents: 300_000n,
        isFinal: false,
        preparedByUserId: "u-owner",
        createdAt: makeDate("2026-12-10T08:00:00.000Z"),
        updatedAt: makeDate("2026-12-12T08:00:00.000Z")
      }
    ];

    // Non-owner settlement ledger roles (budget_staff, finance_director, other contract_staff) MUST see 0 rows
    for (const [actorId, role] of [
      ["u-budget", "budget_staff"],
      ["u-finance", "finance_director"],
      ["u-other-staff", "contract_staff"]
    ] as const) {
      const h = createHarness({
        visibleProjectIds: ["p-1"],
        rolesByProject: new Map([["p-1", [role]]]),
        legacySettlements: legacyPrivateRows
      });
      const res = await h.service.listUnified(actorId, { view: "returned_for_revision" });
      expect(res.items).toHaveLength(0);
    }

    // Preparer (u-owner) CAN see all 3
    const ownerHarness = createHarness({
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["contract_staff"]]]),
      legacySettlements: legacyPrivateRows
    });
    const ownerRes = await ownerHarness.service.listUnified("u-owner", { view: "returned_for_revision" });
    expect(ownerRes.items).toHaveLength(3);

    // contract_director CAN supervise all 3
    const dirHarness = createHarness({
      visibleProjectIds: ["p-1"],
      rolesByProject: new Map([["p-1", ["contract_director"]]]),
      legacySettlements: legacyPrivateRows
    });
    const dirRes = await dirHarness.service.listUnified("u-dir", { view: "returned_for_revision" });
    expect(dirRes.items).toHaveLength(3);
  });
});
