import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { ProjectService } from "./project.service";

function makeQuotaFixture(options: {
  financingStatus?: string;
  exceptionStatus?: string;
  hasApproveLog?: boolean;
  projectActive?: boolean;
  exceptionRoundStatus?: string;
} = {}) {
  const now = new Date("2026-12-23T08:00:00.000Z");
  const futureDate = new Date("2028-01-01T00:00:00.000Z");
  const financingQuota = {
    id: "fq-1",
    projectId: "proj-1",
    amountCents: 100000n,
    reason: "垫资周转",
    validUntil: futureDate,
    attachmentFileId: "file-1",
    attachmentFileSha256Snapshot: "a".repeat(64),
    requestedByUserId: "applicant-1",
    requestedByRoleKey: "finance_accountant",
    requestIdempotencyKey: "11111111-1111-4111-8111-111111111111",
    requestFingerprint: "f".repeat(64),
    status: options.financingStatus ?? "approval_pending",
    approvedByUserId: null,
    approvedAt: null,
    terminatedByUserId: null,
    terminatedAt: null,
    terminationReason: null,
    createdAt: now,
    updatedAt: now
  };
  const exceptionQuota = {
    id: "seq-1",
    projectId: "proj-1",
    contractId: "contract-1",
    amountCents: 50000n,
    reason: "结算例外申请",
    validUntil: futureDate,
    attachmentFileId: "file-2",
    requestedByUserId: "applicant-1",
    approvedByUserId: null,
    approvedAt: null,
    status: options.exceptionStatus ?? "approval_pending",
    createdAt: now,
    updatedAt: now
  };
  const activeFinancingRound = {
    id: "fq-round-1",
    businessId: financingQuota.id,
    applicantUserId: "applicant-1",
    status: "in_progress",
    currentNodeIndex: 0,
    frozenNodes: [
      { name: "财务主管", mode: "any", roleKeys: ["finance_director"], protocolVersion: 1, executionMode: "serial", approvedRoleKeys: [] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], protocolVersion: 1, executionMode: "serial", approvedRoleKeys: [] }
    ],
    createdAt: now,
    updatedAt: now
  };
  const activeExceptionRound = {
    id: "seq-round-1",
    businessId: exceptionQuota.id,
    applicantUserId: "applicant-1",
    status: options.exceptionRoundStatus ?? "in_progress",
    currentNodeIndex: 0,
    frozenNodes: [
      { name: "合同部主管", mode: "any", roleKeys: ["contract_director"], approvedRoleKeys: [] }
    ],
    createdAt: now,
    updatedAt: now
  };

  const projectActive = options.projectActive ?? true;
  const tx = {
    $queryRaw: jest.fn().mockImplementation(async (query: { strings?: string[] }) => {
      const sql = (query.strings ?? []).join("?");
      if (sql.includes('FROM "Project"')) return projectActive ? [{ id: "proj-1" }] : [];
      if (sql.includes('FROM "ProjectFinancingQuota"')) return [financingQuota];
      if (sql.includes('FROM "ProjectSettlementExceptionQuota"')) return [exceptionQuota];
      if (sql.includes('FROM "ApprovalInstance"')) {
        return sql.includes("project_settlement_exception_quota")
          ? [activeExceptionRound]
          : [activeFinancingRound];
      }
      return [];
    }),
    project: {
      findFirst: jest.fn().mockResolvedValue({ id: "proj-1", code: "P001", name: "测试项目" })
    },
    contract: {
      findFirst: jest.fn().mockResolvedValue({ id: "contract-2" })
    },
    projectFinancingQuota: {
      findMany: jest.fn().mockResolvedValue([financingQuota]),
      update: jest.fn().mockImplementation(async ({ data }) => ({ ...financingQuota, ...data }))
    },
    projectSettlementExceptionQuota: {
      findFirst: jest.fn().mockResolvedValue(exceptionQuota),
      findMany: jest.fn().mockResolvedValue([exceptionQuota]),
      update: jest.fn().mockImplementation(async ({ data }) => ({ ...exceptionQuota, ...data }))
    },
    projectFundingAllocation: { findMany: jest.fn().mockResolvedValue([]) },
    projectReceipt: { findMany: jest.fn().mockResolvedValue([]) },
    projectUpstreamFundFact: { findMany: jest.fn().mockResolvedValue([]) },
    userPosition: { findMany: jest.fn().mockResolvedValue([]) },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findMany: jest.fn().mockResolvedValue([{ id: "applicant-1", name: "申请人" }]) },
    approvalInstance: {
      findMany: jest.fn().mockImplementation(async ({ where }) =>
        where.businessType === "project_financing_quota"
          ? [activeFinancingRound]
          : [activeExceptionRound]
      ),
      findFirst: jest.fn().mockImplementation(async ({ where } = {}) => {
        const statuses: string[] | undefined = where?.status?.in;
        if (statuses && !statuses.includes(activeExceptionRound.status)) {
          return null;
        }
        return activeExceptionRound;
      }),
      update: jest.fn().mockImplementation(async ({ data }) => {
        if (typeof data?.status === "string") {
          activeExceptionRound.status = data.status;
        }
        return { status: activeExceptionRound.status };
      }),
      create: jest.fn().mockResolvedValue({ id: "new-round-2", status: "in_progress" })
    },
    approvalActionLog: {
      findFirst: jest.fn().mockResolvedValue(options.hasApproveLog ? { id: "log-app", action: "approve" } : null),
      findMany: jest.fn().mockResolvedValue(
        options.hasApproveLog
          ? [{ approvalInstanceId: activeFinancingRound.id, action: "approve" }, { approvalInstanceId: activeExceptionRound.id, action: "approve" }]
          : []
      ),
      create: jest.fn().mockResolvedValue({ id: "log-withdraw" })
    }
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    projectFinancingQuota: {
      findUnique: jest.fn().mockResolvedValue({ projectId: "proj-1" })
    },
    projectSettlementExceptionQuota: {
      findUnique: jest.fn().mockResolvedValue({ projectId: "proj-1" })
    }
  };
  const funding = {
    assertFundingLedgerCoverage: jest.fn().mockReturnValue({
      allocationSummary: { netUsedBySource: new Map<string, bigint>() }
    })
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new ProjectService(prisma as never, audit as never, undefined, funding as never);
  return { service, tx, financingQuota, exceptionQuota, audit };
}

describe("ProjectFinancingQuota & ProjectSettlementExceptionQuota Wave 2 withdrawal & draft lifecycle", () => {
  it("financing quota: withdraw before first approval -> draft, edit draft, resubmit -> new round, abandon -> abandoned", async () => {
    const { service, tx, financingQuota } = makeQuotaFixture();

    const wbBefore = await service.getProjectFinancingQuotaWorkbench("proj-1", "applicant-1");
    expect(wbBefore.rows[0]).toMatchObject({
      canWithdrawApproval: true,
      canEditDraft: false,
      canAbandonDraft: false
    });

    const withdrawn = await service.withdrawProjectFinancingQuotaById("fq-1", "applicant-1", {
      reason: "金额需要调整"
    });
    expect(withdrawn.status).toBe("draft");
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: "withdraw", actorUserId: "applicant-1" })
      })
    );

    financingQuota.status = "draft";
    const edited = await service.updateProjectFinancingQuotaDraft("proj-1", "fq-1", "applicant-1", {
      amountCents: "120000",
      reason: "调整后的垫资原因",
      validUntil: "2028-06-01"
    });
    expect(edited.amountCents).toBe("120000");

    const resubmitted = await service.resubmitProjectFinancingQuota("proj-1", "fq-1", "applicant-1");
    expect(resubmitted.status).toBe("approval_pending");
    expect(resubmitted.approvalInstanceId).toBe("new-round-2");

    const abandoned = await service.abandonProjectFinancingQuota("proj-1", "fq-1", "applicant-1", {
      reason: "取消垫资"
    });
    expect(abandoned.status).toBe("abandoned");
  });

  it("financing quota: blocks withdrawal after first approval (409) and non-applicant (403)", async () => {
    const approved = makeQuotaFixture({ hasApproveLog: true });
    const wbAfter = await approved.service.getProjectFinancingQuotaWorkbench("proj-1", "applicant-1");
    expect(wbAfter.rows[0]?.canWithdrawApproval).toBe(false);
    await expect(
      approved.service.withdrawProjectFinancingQuota("proj-1", "fq-1", "applicant-1")
    ).rejects.toBeInstanceOf(ConflictException);

    const other = makeQuotaFixture();
    await expect(
      other.service.withdrawProjectFinancingQuota("proj-1", "fq-1", "other-user")
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("settlement exception quota: list flags, withdraw before first approval -> draft, edit, resubmit, abandon, block after approval", async () => {
    const { service, exceptionQuota } = makeQuotaFixture();

    const listBefore = await service.listSettlementExceptionQuotas("proj-1", "applicant-1");
    expect(listBefore[0]).toMatchObject({
      canWithdrawApproval: true,
      canEditDraft: false,
      canAbandonDraft: false
    });

    const withdrawn = await service.withdrawSettlementExceptionQuotaById("seq-1", "applicant-1", {
      reason: "换合同重提"
    });
    expect(withdrawn.status).toBe("draft");

    exceptionQuota.status = "draft";
    const updated = await service.updateSettlementExceptionQuotaDraft("proj-1", "seq-1", "applicant-1", {
      contractId: "contract-2",
      amountCents: "60000",
      reason: "更新后例外原因"
    });
    expect(updated.contractId).toBe("contract-2");
    expect(updated.amountCents).toBe("60000");

    const resubmitted = await service.resubmitSettlementExceptionQuota("proj-1", "seq-1", "applicant-1");
    expect(resubmitted.status).toBe("approval_pending");
    expect(resubmitted.approvalInstanceId).toBe("new-round-2");

    const abandoned = await service.abandonSettlementExceptionQuota("proj-1", "seq-1", "applicant-1", {
      reason: "不需要了"
    });
    expect(abandoned.status).toBe("abandoned");

    const approved = makeQuotaFixture({ hasApproveLog: true });
    await expect(
      approved.service.withdrawSettlementExceptionQuota("proj-1", "seq-1", "applicant-1")
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("settlement exception quota: locks Project -> Quota -> ApprovalInstance FOR UPDATE, rejects inactive project and duplicate active round", async () => {
    const active = makeQuotaFixture();
    await active.service.withdrawSettlementExceptionQuota("proj-1", "seq-1", "applicant-1");
    const lockedSqls = active.tx.$queryRaw.mock.calls.map((call: [{ strings?: string[] }]) =>
      (call[0]?.strings ?? []).join("?")
    );
    expect(lockedSqls.some((s: string) => s.includes('FROM "Project"') && s.includes("FOR UPDATE"))).toBe(true);
    expect(
      lockedSqls.some((s: string) => s.includes('FROM "ProjectSettlementExceptionQuota"') && s.includes("FOR UPDATE"))
    ).toBe(true);
    expect(
      lockedSqls.some((s: string) => s.includes('FROM "ApprovalInstance"') && s.includes("FOR UPDATE"))
    ).toBe(true);

    const inactive = makeQuotaFixture({ projectActive: false });
    await expect(
      inactive.service.withdrawSettlementExceptionQuota("proj-1", "seq-1", "applicant-1")
    ).rejects.toBeInstanceOf(NotFoundException);

    const inactiveDraft = makeQuotaFixture({ projectActive: false, exceptionStatus: "draft" });
    await expect(
      inactiveDraft.service.updateSettlementExceptionQuotaDraft("proj-1", "seq-1", "applicant-1", {
        reason: "修改原因"
      })
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      inactiveDraft.service.resubmitSettlementExceptionQuota("proj-1", "seq-1", "applicant-1")
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      inactiveDraft.service.abandonSettlementExceptionQuota("proj-1", "seq-1", "applicant-1")
    ).rejects.toBeInstanceOf(NotFoundException);

    const dupRound = makeQuotaFixture({ exceptionStatus: "draft", exceptionRoundStatus: "in_progress" });
    await expect(
      dupRound.service.resubmitSettlementExceptionQuota("proj-1", "seq-1", "applicant-1")
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
