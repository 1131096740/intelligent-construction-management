import { SettlementReadService } from "./settlement-read.service";
import { SettlementService } from "./settlement.service";

const SETTLEMENT_UPDATED_AT = new Date("2026-08-02T04:00:00.000Z");
const APPROVAL_UPDATED_AT = new Date("2026-08-02T04:00:01.000Z");

function approvalInstance(
  overrides: Partial<{
    id: string;
    applicantUserId: string;
    currentNodeIndex: number;
    status: string;
    updatedAt: Date;
  }> = {}
) {
  return {
    id: "approval-instance-1",
    applicantUserId: "applicant-1",
    currentNodeIndex: 1,
    status: "in_progress",
    frozenNodes: [],
    updatedAt: APPROVAL_UPDATED_AT,
    ...overrides
  };
}

function readFixture(
  activeInstanceCount = 1,
  status = "approval_pending"
) {
  const settlement = {
    id: "settlement-1",
    projectId: "project-1",
    contractId: "contract-1",
    contractVersionId: "contract-version-1",
    paymentTermsVersionId: "terms-1",
    code: "JS-2026-001",
    periodLabel: "2026-07",
    status,
    sourceType: "system",
    amountCents: 500_000n,
    payableAmountCents: 500_000n,
    governanceVersion: null,
    preparedByUserId: "applicant-1",
    updatedAt: SETTLEMENT_UPDATED_AT
  };
  const instance = approvalInstance();
  const instances = Array.from({ length: activeInstanceCount }, (_, index) => ({
    ...instance,
    id: index === 0 ? instance.id : `approval-instance-${index + 1}`
  }));
  const prisma = {
    settlement: { findFirst: jest.fn().mockResolvedValue(settlement) },
    contract: {
      findUnique: jest.fn().mockResolvedValue({
        id: "contract-1",
        code: "HT-2026-001",
        name: "测试合同"
      })
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue({
        id: "contract-version-1",
        versionNo: 1,
        taxFactRevision: null
      })
    },
    paymentTermsVersion: {
      findUnique: jest.fn().mockResolvedValue({ id: "terms-1", versionNo: 1 })
    },
    paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
    paymentRequest: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([])
    },
    settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
    settlementLine: { findMany: jest.fn().mockResolvedValue([]) },
    businessEntrySubmissionSnapshot: { findMany: jest.fn().mockResolvedValue([]) },
    approvalInstance: {
      findFirst: jest.fn().mockResolvedValue(instance),
      findMany: jest.fn().mockResolvedValue(instances)
    },
    approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
  };
  const projectVisibility = {
    effectiveRoleKeys: jest.fn((actorUserId: string) =>
      Promise.resolve(actorUserId === "reviewer-1" ? ["contract_director"] : [])
    )
  };
  return {
    service: new SettlementReadService(prisma as never, projectVisibility as never)
  };
}

describe("Historical settlement approval actions", () => {
  it.each(["applicant-1", "reviewer-1"])("keeps the old settlement readable without live approval actions for %s", async (actorId) => {
    const { service } = readFixture();
    const detail = await service.getDetail("JS-2026-001", ["project-1"], actorId);

    expect(detail).toHaveProperty("withdrawApprovalContext", null);
    expect(detail.lifecycleUpdatedAt).toBe(SETTLEMENT_UPDATED_AT.toISOString());
    expect(detail.availableActions.some((action) => action.enabled &&
      ["review_approval", "withdraw_approval", "remind_approval", "transfer_approval", "delegate_approval"].includes(action.key)
    )).toBe(false);
    expect(detail.approvalTimeline).toEqual([]);
  });

  it("keeps archive confirmation and access to the completed approval PDF", async () => {
    const { service } = readFixture(1, "pending_archive_confirm");
    const detail = await service.getDetail("JS-2026-001", ["project-1"], "reviewer-1");

    expect(detail.availableActions.filter((action) => action.enabled).map((action) => action.key))
      .toEqual(expect.arrayContaining(["confirm_archive", "download_approval_form"]));
  });

  it.each([
    ["non-applicant", 1, "approval_pending", "reviewer-1"],
    ["missing active instance", 0, "approval_pending", "applicant-1"],
    ["duplicate active instances", 2, "approval_pending", "applicant-1"],
    ["terminal settlement", 1, "approved_pending_archive", "applicant-1"]
  ] as const)("does not publish withdrawal authority for %s", async (
    _label,
    count,
    status,
    actorUserId
  ) => {
    const { service } = readFixture(count, status);

    const detail = await service.getDetail(
      "JS-2026-001",
      ["project-1"],
      actorUserId
    );

    expect(detail).toHaveProperty("withdrawApprovalContext", null);
    expect(detail.availableActions.filter(
      (action) => action.key === "withdraw_approval" && action.enabled
    )).toEqual([]);
  });

  it("permanently removes retired settlement withdrawApproval from SettlementService", () => {
    expect("withdrawApproval" in SettlementService.prototype).toBe(false);
  });
});
