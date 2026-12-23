import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { PaymentAmountService } from "./payment-amount.service";
import { PaymentRequestService } from "./payment-request.service";

function makeDraftPayment(overrides: Record<string, unknown> = {}) {
  const updatedAt = new Date("2026-12-23T08:00:00.000Z");
  return {
    id: "pay-1",
    code: "FK-2026-0001",
    projectId: "proj-1",
    sourceType: "settlement",
    paymentSubjectType: "our_company",
    contractId: "contract-1",
    contractVersionId: "cv-1",
    paymentTermsVersionId: "ptv-1",
    paymentTermsStageId: null,
    settlementId: "settle-1",
    signedSettlementId: null,
    signedSettlementConfirmationNo: null,
    signedSettlementConfirmedYuan: null,
    signedSettlementContractConfirmedYuan: null,
    signedSettlementOccupiedCents: null,
    signedSettlementBasisAt: null,
    affiliateContractFactId: null,
    affiliateContractLedgerId: null,
    affiliateSettlementFactId: null,
    contractDueBasis: null,
    paymentPlanId: null,
    status: "draft",
    requestedAmountCents: 10000n,
    approvedAmountCents: null,
    paidAmountCents: 0n,
    remainingWithdrawnCents: null,
    paymentMatter: "原付款事项",
    amountCalculationExplanation: "原计算说明",
    updatedAt,
    createdAt: updatedAt,
    ...overrides
  };
}

function makeFixture(options: {
  draftOverrides?: Record<string, unknown>;
  previousRoundOverrides?: Record<string, unknown>;
  targetProjectRoles?: string[];
  targetContractProjectId?: string;
} = {}) {
  const draft = makeDraftPayment(options.draftOverrides);
  const previousRound = {
    id: "round-prev",
    businessType: "payment_request",
    businessId: draft.id,
    flowType: "payment.approve",
    status: "withdrawn",
    applicantUserId: "applicant-1",
    frozenNodes: [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], protocolVersion: 1, executionMode: "serial", approvedRoleKeys: [] }
    ],
    ...options.previousRoundOverrides
  };
  const targetProjectId = options.targetContractProjectId ?? "proj-2";
  const roles = options.targetProjectRoles ?? ["contract_staff"];
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const notifications = {
    queue: jest.fn().mockResolvedValue(undefined),
    afterCommit: jest.fn().mockResolvedValue(undefined)
  };
  const tx = {
    $queryRaw: jest.fn().mockImplementation(async (query: unknown) => {
      const sql = Array.isArray(query)
        ? query.join("?")
        : (() => {
            const q = query as { sql?: string; strings?: string[] } | null | undefined;
            return q?.sql ?? (q?.strings ?? []).join("?");
          })();
      if (sql.includes('FROM "ProjectMember"') || sql.includes('FROM "UserPosition"')) {
        return [
          { userId: "u-1", roleKey: "project_manager", userIsActive: true },
          { userId: "u-2", roleKey: "comprehensive_director", userIsActive: true },
          { userId: "u-3", roleKey: "contract_director", userIsActive: true },
          { userId: "u-4", roleKey: "finance_director", userIsActive: true },
          { userId: "u-5", roleKey: "deputy_general_manager", userIsActive: true },
          { userId: "u-6", roleKey: "chairman", userIsActive: true }
        ];
      }
      return [{ id: draft.id }];
    }),
    paymentRequest: {
      findUnique: jest.fn().mockResolvedValue(draft),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockImplementation(async ({ data }) => ({
        ...draft,
        ...data,
        updatedAt: new Date("2026-12-23T09:00:00.000Z")
      }))
    },
    approvalInstance: {
      findFirst: jest.fn().mockResolvedValue(previousRound),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({ id: "round-new", status: "in_progress" })
    },
    approvalActionLog: {
      findFirst: jest.fn().mockResolvedValue({ id: "log-1" })
    },
    paymentExecution: {
      findFirst: jest.fn().mockResolvedValue(null)
    },
    projectFundingAllocation: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectFinancingQuotaUsage: {
      findMany: jest.fn().mockResolvedValue([])
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue({
        id: "cv-2",
        contractId: "contract-2",
        status: "effective",
        amountCents: 500000n,
        amountYuan: "5000.0000",
        amountLimitType: "fixed_total",
        effectiveAt: new Date("2026-01-01T00:00:00.000Z"),
        settlementMode: "direct_payment",
        settlementModeConfirmedAt: new Date("2026-01-02T00:00:00.000Z"),
        settlementModeConfirmedByUserId: "director-1",
        numericProtocolVersion: 2,
        signingSubjectType: "our_company",
        draftData: {}
      })
    },
    contract: {
      findUnique: jest.fn().mockResolvedValue({
        id: "contract-2",
        projectId: targetProjectId,
        contractTypeKey: "generic_contract",
        voidedAt: null
      })
    },
    paymentTermsVersion: {
      findFirst: jest.fn().mockResolvedValue({
        id: "ptv-2",
        contractId: "contract-2",
        contractVersionId: "cv-2",
        versionNo: 1,
        status: "effective",
        originalText: "按进度付款，每月25日支付"
      })
    },
    paymentTermsStage: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue({
        id: "stage-2",
        paymentTermsVersionId: "ptv-2",
        stageType: "progress",
        basis: "contract_amount",
        ratioBps: 5000,
        fixedAmountCents: null,
        triggerAnchor: "contract_effective",
        dueDays: 0,
        allowsEarlyPayment: true,
        allowsInstallments: true
      })
    },
    project: {
      findUnique: jest.fn().mockResolvedValue({ id: targetProjectId, operatingLedgerEffectiveDate: null })
    },
    projectMember: {
      findMany: jest.fn().mockImplementation(async (args?: { where?: { projectId?: string } }) => {
        if (args?.where?.projectId === draft.projectId) {
          return [{ positionKey: "contract_staff" }];
        }
        return roles.map((positionKey) => ({ positionKey }));
      })
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([])
    },
    user: {
      findMany: jest.fn().mockResolvedValue([{ id: "u-1", isActive: true }])
    },
    position: {
      findMany: jest.fn().mockResolvedValue([
        { id: "p-1", key: "project_manager" },
        { id: "p-2", key: "comprehensive_director" },
        { id: "p-3", key: "contract_director" },
        { id: "p-4", key: "finance_director" },
        { id: "p-5", key: "deputy_general_manager" },
        { id: "p-6", key: "chairman" }
      ])
    },
    contractTakeover: {
      findFirst: jest.fn().mockResolvedValue(null)
    },
    contractSignedChange: {
      findMany: jest.fn().mockResolvedValue([])
    },
    contractWorkCompletionFact: {
      findMany: jest.fn().mockResolvedValue([])
    },
    projectProxyPayment: {
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
    },
    settlement: {
      findMany: jest.fn().mockResolvedValue([])
    },
    businessEntrySubmissionSnapshot: {
      findFirst: jest.fn().mockResolvedValue(null)
    }
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
  };
  const service = new PaymentRequestService(
    new PaymentAmountService(),
    prisma as never,
    audit as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    notifications as never
  );
  return { service, tx, draft, audit, notifications };
}

describe("PaymentRequest Wave 2 full-field draft edit & saveDraft", () => {
  it("saveDraft allows atomic sourceType/projectId/contract switch on withdrawn draft without creating ApprovalInstance", async () => {
    const { service, tx, draft, audit } = makeFixture({
      draftOverrides: { status: "withdrawn" }
    });

    const saved = await service.saveDraft(draft.id, "applicant-1", {
      expectedUpdatedAt: draft.updatedAt.toISOString(),
      projectId: "proj-2",
      sourceType: "contract_due",
      paymentSubjectType: "our_company",
      contractVersionId: "cv-2",
      paymentTermsVersionId: "ptv-2",
      paymentTermsStageId: "stage-2",
      requestedAmountCents: "25000",
      paymentMatter: "切换到新项目合同直接付款",
      amountCalculationExplanation: "按合同进度节点计算"
    });

    expect(saved.status).toBe("draft");
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "pay-1" },
      data: expect.objectContaining({
        status: "draft",
        projectId: "proj-2",
        sourceType: "contract_due",
        contractId: "contract-2",
        contractVersionId: "cv-2",
        paymentTermsVersionId: "ptv-2",
        paymentTermsStageId: "stage-2",
        settlementId: null,
        signedSettlementId: null,
        affiliateContractFactId: null,
        affiliateSettlementFactId: null,
        requestedAmountCents: 25000n,
        approvedAmountCents: null
      })
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "payment.request.save_draft",
        businessId: "pay-1",
        metadata: expect.objectContaining({
          previousProjectId: "proj-1",
          projectId: "proj-2",
          previousSourceType: "settlement",
          sourceType: "contract_due",
          basisChanged: true
        })
      })
    );
  });

  it("saveDraft rejects cross-project switch when actor lacks payment.create permission on target project (403)", async () => {
    const { service, draft } = makeFixture({
      targetProjectRoles: ["engineering_tech"]
    });

    await expect(
      service.saveDraft(draft.id, "applicant-1", {
        expectedUpdatedAt: draft.updatedAt.toISOString(),
        projectId: "proj-2",
        sourceType: "contract_due",
        contractVersionId: "cv-2",
        paymentTermsVersionId: "ptv-2",
        paymentTermsStageId: "stage-2",
        requestedAmountCents: "20000"
      })
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("saveDraft rejects mismatched projectId and contract project ownership (400)", async () => {
    const { service, draft } = makeFixture({
      targetContractProjectId: "proj-other"
    });

    await expect(
      service.saveDraft(draft.id, "applicant-1", {
        expectedUpdatedAt: draft.updatedAt.toISOString(),
        projectId: "proj-2",
        sourceType: "contract_due",
        contractVersionId: "cv-2",
        paymentTermsVersionId: "ptv-2",
        paymentTermsStageId: "stage-2",
        requestedAmountCents: "20000"
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("saveDraft blocks editing already approved payment requests (409)", async () => {
    const { service, draft } = makeFixture({
      draftOverrides: { status: "approved_pending_payment", approvedAmountCents: 10000n }
    });

    await expect(
      service.saveDraft(draft.id, "applicant-1", {
        expectedUpdatedAt: draft.updatedAt.toISOString(),
        requestedAmountCents: "15000"
      })
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("reviseAndSubmit allows editing approval_rejected payment across sourceType and starts a fresh approval round", async () => {
    const { service, tx, draft } = makeFixture({
      draftOverrides: { status: "approval_rejected", approvedAmountCents: null },
      previousRoundOverrides: { status: "rejected" }
    });
    tx.projectMember.findMany.mockResolvedValue([
      { positionKey: "contract_staff" },
      { positionKey: "project_manager" },
      { positionKey: "comprehensive_director" },
      { positionKey: "contract_director" },
      { positionKey: "finance_director" },
      { positionKey: "deputy_general_manager" },
      { positionKey: "chairman" }
    ]);
    tx.userPosition.findMany.mockResolvedValue([
      { userId: "u-1", positionId: "p-1", projectId: null },
      { userId: "u-1", positionId: "p-2", projectId: null },
      { userId: "u-1", positionId: "p-3", projectId: null },
      { userId: "u-1", positionId: "p-4", projectId: null },
      { userId: "u-1", positionId: "p-5", projectId: null },
      { userId: "u-1", positionId: "p-6", projectId: null }
    ]);

    const submitted = await service.reviseAndSubmit(draft.id, "applicant-1", {
      expectedUpdatedAt: draft.updatedAt.toISOString(),
      projectId: "proj-2",
      sourceType: "contract_due",
      contractVersionId: "cv-2",
      paymentTermsVersionId: "ptv-2",
      paymentTermsStageId: "stage-2",
      requestedAmountCents: "18000",
      paymentMatter: "重提付款事项",
      amountCalculationExplanation: "重提计算依据"
    });

    expect(submitted.status).toBe("approval_pending");
    expect(tx.approvalInstance.create).toHaveBeenCalledTimes(1);
    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "pay-1" },
      data: expect.objectContaining({
        status: "approval_pending",
        projectId: "proj-2",
        sourceType: "contract_due",
        settlementId: null,
        contractVersionId: "cv-2",
        paymentTermsStageId: "stage-2"
      })
    });
  });

  it("approval_rejected saved to draft stays editable, resubmittable, and abandonable without deadlocking", async () => {
    const { service, tx, draft } = makeFixture({
      draftOverrides: { status: "approval_rejected", approvedAmountCents: null },
      previousRoundOverrides: {
        status: "rejected",
        frozenNodes: [{ name: "项目经理", mode: "any", roleKeys: ["project_manager"] }]
      }
    });
    tx.approvalActionLog.findFirst.mockResolvedValue({ id: "log-reject" });
    tx.paymentRequest.findUnique.mockImplementation(async () => draft);
    tx.paymentRequest.update.mockImplementation(async ({ data }) => {
      Object.assign(draft, data, { updatedAt: new Date(draft.updatedAt.getTime() + 1000) });
      return { ...draft };
    });

    // 1. approval_rejected -> PATCH /draft transitions to draft
    const firstSave = await service.saveDraft(draft.id, "applicant-1", {
      expectedUpdatedAt: draft.updatedAt.toISOString(),
      projectId: "proj-2",
      sourceType: "contract_due",
      contractVersionId: "cv-2",
      paymentTermsVersionId: "ptv-2",
      paymentTermsStageId: "stage-2",
      requestedAmountCents: "20000",
      paymentMatter: "驳回后首次暂存",
      amountCalculationExplanation: "按新合同计算"
    });
    expect(firstSave.status).toBe("draft");

    // 2. Subsequent PATCH /draft on the draft saved from approval_rejected must succeed
    const secondSave = await service.saveDraft(draft.id, "applicant-1", {
      expectedUpdatedAt: draft.updatedAt.toISOString(),
      projectId: "proj-2",
      sourceType: "contract_due",
      contractVersionId: "cv-2",
      paymentTermsVersionId: "ptv-2",
      paymentTermsStageId: "stage-2",
      requestedAmountCents: "22000",
      paymentMatter: "驳回后二次暂存",
      amountCalculationExplanation: "二次核对金额"
    });
    expect(secondSave.status).toBe("draft");

    // 3. Subsequent reviseAndSubmit must succeed and start a new approval round
    const resubmitted = await service.reviseAndSubmit(draft.id, "applicant-1", {
      expectedUpdatedAt: draft.updatedAt.toISOString(),
      projectId: "proj-2",
      sourceType: "contract_due",
      contractVersionId: "cv-2",
      paymentTermsVersionId: "ptv-2",
      paymentTermsStageId: "stage-2",
      requestedAmountCents: "22000",
      paymentMatter: "驳回后重提审批",
      amountCalculationExplanation: "确认重提"
    });
    expect(resubmitted.status).toBe("approval_pending");
    expect(tx.approvalInstance.create).toHaveBeenCalledTimes(1);
    expect(tx.approvalActionLog.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          approvalInstanceId: "round-prev",
          action: "reject"
        })
      })
    );
  });

  it("legacy non-serial/non-parallel withdrawn round saved to draft remains editable and resubmittable", async () => {
    const { service, tx, draft } = makeFixture({
      draftOverrides: { status: "draft", approvedAmountCents: null },
      previousRoundOverrides: {
        status: "withdrawn",
        frozenNodes: [{ name: "历史节点", mode: "any", roleKeys: ["project_manager"] }]
      }
    });
    tx.approvalActionLog.findFirst.mockResolvedValue({ id: "log-withdraw" });

    const saved = await service.saveDraft(draft.id, "applicant-1", {
      expectedUpdatedAt: draft.updatedAt.toISOString(),
      projectId: "proj-2",
      sourceType: "contract_due",
      contractVersionId: "cv-2",
      paymentTermsVersionId: "ptv-2",
      paymentTermsStageId: "stage-2",
      requestedAmountCents: "19000",
      paymentMatter: "历史撤回草稿继续编辑",
      amountCalculationExplanation: "按阶段核算"
    });
    expect(saved.status).toBe("draft");
  });
});
