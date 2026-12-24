import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { COMPANY_ROLE_RESOLUTION_ERROR } from "../auth/company-role-resolver.service";
import { ContractLegacyDebtOffsetService } from "./contract-legacy-debt-offset.service";

type MakeServiceOpts = {
  roles: string[];
  passwordOk?: boolean;
  settlements?: Array<{ amountCents: bigint }>;
  signedSettlements?: Array<{ settlementAmountYuan: Prisma.Decimal }>;
  takeovers?: Array<{ historicalSettledCents: bigint }>;
  priorOffsets?: Array<{
    id: string;
    status: string;
    amountCents: bigint;
  }>;
  priorCashReturns?: Array<{ grossReturnedAmountCents: bigint }>;
  existingRecord?: Record<string, unknown> | null;
  hasCompletedCloseStage?: boolean;
};

function makeService(opts: MakeServiceOpts) {
  const createdRecords: Array<Record<string, unknown>> = [];
  const updatedRecords: Array<Record<string, unknown>> = [];
  const auditEvents: Array<Record<string, unknown>> = [];

  const tx = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "actor-1", isActive: true })
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        opts.roles.map((key, idx) => ({
          positionId: `pos-${idx}`,
          projectId: null,
          position: { key }
        }))
      )
    },
    position: {
      findMany: jest.fn().mockResolvedValue(
        opts.roles.map((key, idx) => ({ id: `pos-${idx}`, key }))
      )
    },
    project: {
      findFirst: jest.fn().mockResolvedValue({
        id: "proj-1",
        code: "JGXM-001",
        name: "新项目一号"
      }),
      findMany: jest.fn().mockResolvedValue([
        { id: "proj-1", code: "JGXM-001", name: "新项目一号" }
      ])
    },
    contract: {
      findFirst: jest.fn().mockResolvedValue({
        id: "contract-1",
        projectId: "proj-1",
        code: "HT-2026-001",
        temporaryCode: null,
        name: "钢筋供应合同",
        counterparty: "昆明钢贸公司",
        contractTypeKey: "material",
        companyEntityId: "co-1",
        companyEntityName: "雄程商贸"
      })
    },
    contractVersion: {
      findFirst: jest.fn().mockResolvedValue({
        contractId: "contract-1",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "co-1",
        companyEntityNameSnapshot: "雄程商贸",
        draftData: null
      })
    },
    companyEntity: {
      findFirst: jest.fn().mockResolvedValue({
        id: "co-1",
        name: "雄程商贸",
        isActive: true
      }),
      findUnique: jest.fn().mockResolvedValue({
        id: "co-1",
        name: "雄程商贸",
        isActive: true
      })
    },
    settlement: {
      findMany: jest
        .fn()
        .mockResolvedValue(opts.settlements ?? [{ amountCents: 300_000_000n }])
    },
    signedContractSettlement: {
      findMany: jest.fn().mockResolvedValue(opts.signedSettlements ?? [])
    },
    contractTakeover: {
      findMany: jest.fn().mockResolvedValue(opts.takeovers ?? [])
    },
    projectCashReturnRegistration: {
      findMany: jest.fn().mockResolvedValue(opts.priorCashReturns ?? [])
    },
    projectCloseStageVersion: {
      findMany: jest.fn().mockResolvedValue(
        opts.hasCompletedCloseStage
          ? [
              {
                id: "stage-1",
                stageKey: "project_cost_settled",
                revision: 1,
                status: "completed",
                projectionCutoffAt: new Date("2026-12-01T00:00:00.000Z")
              }
            ]
          : []
      )
    },
    projectCloseImpact: {
      create: jest.fn().mockResolvedValue({ id: "impact-1" })
    },
    projectLedgerWatermark: {
      upsert: jest.fn().mockResolvedValue({})
    },
    contractLegacyDebtOffset: {
      findUnique: jest.fn().mockImplementation(async (args: { where: Record<string, unknown> }) => {
        if (args.where.idempotencyKey) return null;
        return opts.existingRecord ?? null;
      }),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue(opts.priorOffsets ?? []),
      create: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => {
        const row = {
          id: "ld-new-1",
          revision: 1,
          createdAt: new Date("2026-12-18T02:00:00.000Z"),
          updatedAt: new Date("2026-12-18T02:00:00.000Z"),
          returnedAt: null,
          returnReason: null,
          cancelledAt: null,
          cancelReason: null,
          reversedAt: null,
          reversalReason: null,
          reviewNote: null,
          project: { id: "proj-1", code: "JGXM-001", name: "新项目一号" },
          evidenceFile: null,
          createdBy: { id: "actor-1", name: "经办人" },
          confirmedBy: args.data.confirmedByUserId
            ? { id: args.data.confirmedByUserId, name: "财务主管" }
            : null,
          returnedBy: null,
          cancelledBy: null,
          reversedBy: null,
          ...args.data
        };
        createdRecords.push(row);
        return row;
      }),
      update: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => {
        const merged = {
          ...(opts.existingRecord ?? {}),
          ...args.data,
          project: { id: "proj-1", code: "JGXM-001", name: "新项目一号" },
          evidenceFile: null,
          createdBy: { id: "u-submitter", name: "合同经办" },
          confirmedBy: args.data.confirmedByUserId
            ? { id: args.data.confirmedByUserId, name: "财务主管" }
            : null,
          returnedBy: args.data.returnedByUserId
            ? { id: args.data.returnedByUserId, name: "财务主管" }
            : null,
          cancelledBy: null,
          reversedBy: args.data.reversedByUserId
            ? { id: args.data.reversedByUserId, name: "财务主管" }
            : null
        };
        updatedRecords.push(merged);
        return merged;
      })
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1)
  };

  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx))
  };
  const audit = {
    record: jest.fn().mockImplementation(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditEvents.push(entry);
    })
  };
  const auth = {
    confirmPassword: jest.fn().mockImplementation(async () => {
      if (opts.passwordOk === false) {
        throw new ForbiddenException("密码核验失败");
      }
    })
  };
  const reviewNotifications = {
    queuePendingReview: jest.fn().mockResolvedValue(true),
    queueReturned: jest.fn().mockResolvedValue(true),
    afterCommit: jest.fn().mockResolvedValue(undefined)
  };

  const service = new ContractLegacyDebtOffsetService(
    prisma as never,
    audit as never,
    auth as never,
    undefined,
    reviewNotifications as never
  );

  return {
    service,
    tx,
    auth,
    audit,
    auditEvents,
    createdRecords,
    updatedRecords,
    reviewNotifications
  };
}

describe("ContractLegacyDebtOffsetService", () => {
  const validPayload = {
    projectId: "proj-1",
    sourceKind: "inside_contract" as const,
    contractId: "contract-1",
    linkedCompanyEntityId: "co-1",
    supplierName: "昆明钢贸公司",
    legacyProjectName: "2020年老高速项目",
    amountYuan: "1200000.00",
    occurredOn: "2026-12-18",
    evidenceReference: "三方对账确认单 2026-12-18",
    idempotencyKey: "idem-ld-1"
  };

  it("blocks read-only roles (finance_accountant / chairman / general_manager) from creating offsets", async () => {
    for (const role of ["finance_accountant", "chairman", "general_manager"]) {
      const { service } = makeService({ roles: [role] });
      await expect(service.create("actor-1", validPayload)).rejects.toThrow(
        ForbiddenException
      );
    }
  });

  it("submits as pending_review for contract_staff and notifies finance_director without modifying bank/contract tables", async () => {
    const { service, createdRecords, reviewNotifications, auth } = makeService({
      roles: ["contract_staff"],
      settlements: [{ amountCents: 200_000_000n }] // 200万 settled
    });

    const result = await service.create("actor-1", validPayload);
    expect(result.status).toBe("pending_review");
    expect(result.amountYuan).toBe("1200000.0000");
    expect(result.legacyProjectName).toBe("2020年老高速项目");
    expect(createdRecords).toHaveLength(1);
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(reviewNotifications.queuePendingReview).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reviewKind: "contract_legacy_debt_offset" })
    );
  });

  it("requires password for finance_director self-submit and confirms immediately", async () => {
    const { service: missingPwd } = makeService({
      roles: ["finance_director"],
      settlements: [{ amountCents: 200_000_000n }]
    });
    await expect(missingPwd.create("actor-1", validPayload)).rejects.toThrow(
      BadRequestException
    );

    const { service, auth, auditEvents } = makeService({
      roles: ["finance_director"],
      settlements: [{ amountCents: 200_000_000n }]
    });
    const res = await service.create("actor-1", {
      ...validPayload,
      confirmationPassword: "correct-password"
    });
    expect(res.status).toBe("confirmed");
    expect(auth.confirmPassword).toHaveBeenCalledTimes(1);
    expect(auditEvents.some(e => e.action === "contract_legacy_debt_offset.create_direct_confirm")).toBe(true);
  });

  it("enforces anti-negative-cost hard guard combining Settlement + SignedContractSettlement + ContractTakeover against prior offsets + ProjectCashReturnRegistration(reduceOriginalCost=true)", async () => {
    // Settled cost: 100万 (Settlement) + 50万 (Signed) + 30万 (Takeover) = 180万
    // Occupied: 40万 (prior confirmed offset) + 30万 (cash return reduceOriginalCost=true) = 70万
    // Remaining offsettable = 110万 -> candidate 120万 MUST be rejected!
    const { service } = makeService({
      roles: ["contract_director"],
      settlements: [{ amountCents: 100_000_000n }],
      signedSettlements: [{ settlementAmountYuan: new Prisma.Decimal("500000.0000") }],
      takeovers: [{ historicalSettledCents: 30_000_000n }],
      priorOffsets: [{ id: "ld-old", status: "confirmed", amountCents: 40_000_000n }],
      priorCashReturns: [{ grossReturnedAmountCents: 30_000_000n }]
    });

    await expect(service.create("actor-1", validPayload)).rejects.toThrow(
      ConflictException
    );
  });

  it("allows finance_director to confirm a pending_review record and blocks non-finance_director reviewers", async () => {
    const pendingRow = {
      id: "ld-pending-1",
      code: "LD-20261218-001",
      status: "pending_review",
      revision: 1,
      projectId: "proj-1",
      sourceKind: "inside_contract",
      contractId: "contract-1",
      affiliateContractFactId: null,
      linkedCompanyEntityId: "co-1",
      linkedCompanyNameSnapshot: "雄程商贸",
      contractCodeSnapshot: "HT-2026-001",
      contractNameSnapshot: "钢筋供应合同",
      supplierName: "昆明钢贸公司",
      legacyProjectName: "2020年老高速项目",
      amountCents: 100_000_000n,
      occurredOn: "2026-12-18",
      evidenceReference: "对账单",
      evidenceFileId: null,
      note: null,
      createdByUserId: "u-submitter",
      createdAt: new Date("2026-12-18T02:00:00.000Z"),
      updatedAt: new Date("2026-12-18T02:00:00.000Z"),
      confirmedAt: null,
      confirmedByUserId: null,
      reviewNote: null,
      returnedAt: null,
      returnedByUserId: null,
      returnReason: null,
      cancelledAt: null,
      cancelledByUserId: null,
      cancelReason: null,
      reversedAt: null,
      reversedByUserId: null,
      reversalReason: null
    };

    const { service: nonFd } = makeService({
      roles: ["contract_director"],
      existingRecord: pendingRow
    });
    await expect(
      nonFd.confirm("actor-1", "ld-pending-1", {
        expectedRevision: 1,
        reviewNote: "同意"
      })
    ).rejects.toThrow(ForbiddenException);

    const { service: fd, auditEvents } = makeService({
      roles: ["finance_director"],
      existingRecord: pendingRow,
      settlements: [{ amountCents: 200_000_000n }]
    });
    const confirmed = await fd.confirm("actor-1", "ld-pending-1", {
      expectedRevision: 1,
      reviewNote: "核对无误，同意核销"
    });
    expect(confirmed.status).toBe("confirmed");
    expect(auditEvents.some(e => e.action === "contract_legacy_debt_offset.confirm")).toBe(true);
  });

  it("allows finance_director to reverse a confirmed offset with password confirmation and records audit log", async () => {
    const confirmedRow = {
      id: "ld-confirmed-1",
      code: "LD-20261218-002",
      status: "confirmed",
      revision: 1,
      projectId: "proj-1",
      sourceKind: "inside_contract",
      contractId: "contract-1",
      affiliateContractFactId: null,
      linkedCompanyEntityId: "co-1",
      linkedCompanyNameSnapshot: "雄程商贸",
      contractCodeSnapshot: "HT-2026-001",
      contractNameSnapshot: "钢筋供应合同",
      supplierName: "昆明钢贸公司",
      legacyProjectName: "2020年老高速项目",
      amountCents: 80_000_000n,
      occurredOn: "2026-12-18",
      evidenceReference: "对账单",
      evidenceFileId: null,
      note: null,
      createdByUserId: "u-submitter",
      createdAt: new Date("2026-12-18T02:00:00.000Z"),
      updatedAt: new Date("2026-12-18T02:00:00.000Z"),
      confirmedAt: new Date("2026-12-18T03:00:00.000Z"),
      confirmedByUserId: "actor-1",
      reviewNote: "核对通过",
      returnedAt: null,
      returnedByUserId: null,
      returnReason: null,
      cancelledAt: null,
      cancelledByUserId: null,
      cancelReason: null,
      reversedAt: null,
      reversedByUserId: null,
      reversalReason: null,
      reversalIdempotencyKey: null
    };

    const { service: fd, auth, auditEvents } = makeService({
      roles: ["finance_director"],
      existingRecord: confirmedRow
    });

    const reversed = await fd.reverse("actor-1", "ld-confirmed-1", {
      reversalReason: "核销金额填写有误，需重新登记",
      confirmationPassword: "fd-password",
      idempotencyKey: "rev-idem-1"
    });

    expect(reversed.status).toBe("reversed");
    expect(auth.confirmPassword).toHaveBeenCalledTimes(1);
    expect(auditEvents.some(e => e.action === "contract_legacy_debt_offset.reverse")).toBe(true);
  });

  it("computes contractSummary (paper settled - legacy debt offset = true project cost) and supplier/legacyProject list breakdowns", async () => {
    const fullOffsetRow = {
      id: "ld-1",
      code: "LD-20261218-001",
      status: "confirmed",
      revision: 1,
      projectId: "proj-1",
      sourceKind: "inside_contract",
      contractId: "contract-1",
      affiliateContractFactId: null,
      linkedCompanyEntityId: "co-1",
      linkedCompanyNameSnapshot: "雄程商贸",
      contractCodeSnapshot: "HT-2026-001",
      contractNameSnapshot: "钢材合同",
      supplierName: "昆明钢贸公司",
      legacyProjectName: "老项目甲",
      amountCents: 120_000_000n,
      occurredOn: "2026-12-18",
      evidenceReference: "凭证1",
      evidenceFileId: null,
      note: null,
      createdByUserId: "u-1",
      createdAt: new Date("2026-12-18T02:00:00.000Z"),
      updatedAt: new Date("2026-12-18T02:00:00.000Z"),
      confirmedAt: new Date("2026-12-18T03:00:00.000Z"),
      confirmedByUserId: "u-fd",
      reviewNote: "ok",
      returnedAt: null,
      returnedByUserId: null,
      returnReason: null,
      cancelledAt: null,
      cancelledByUserId: null,
      cancelReason: null,
      reversedAt: null,
      reversedByUserId: null,
      reversalReason: null,
      project: { id: "proj-1", code: "JGXM-001", name: "新项目一号" },
      evidenceFile: null,
      createdBy: { id: "u-1", name: "合同经办" },
      confirmedBy: { id: "u-fd", name: "财务主管" },
      returnedBy: null,
      cancelledBy: null,
      reversedBy: null
    };
    const { service, tx } = makeService({
      roles: ["finance_accountant"],
      settlements: [{ amountCents: 300_000_000n }],
      priorOffsets: [fullOffsetRow]
    });

    const summary = await service.contractSummary("actor-1", {
      contractId: "contract-1"
    });
    expect(summary.paperSettledYuan).toBe("3000000.0000");
    expect(summary.confirmedOffsetYuan).toBe("1200000.0000");
    expect(summary.realProjectCostYuan).toBe("1800000.0000");
    expect(summary.remainingOffsettableYuan).toBe("1800000.0000");
    expect(summary.canCreate).toBe(false);

    // Now test list() supplier + legacyProject aggregation
    tx.contractLegacyDebtOffset.findMany.mockResolvedValueOnce([
      {
        id: "ld-a",
        code: "LD-20261218-001",
        status: "confirmed",
        revision: 1,
        projectId: "proj-1",
        sourceKind: "inside_contract",
        contractId: "contract-1",
        affiliateContractFactId: null,
        linkedCompanyEntityId: "co-1",
        linkedCompanyNameSnapshot: "雄程商贸",
        contractCodeSnapshot: "HT-2026-001",
        contractNameSnapshot: "钢材合同",
        supplierName: "昆明钢贸公司",
        legacyProjectName: "老项目甲",
        amountCents: 50_000_000n,
        occurredOn: "2026-12-18",
        evidenceReference: "凭证1",
        evidenceFileId: null,
        note: null,
        createdByUserId: "u-1",
        createdAt: new Date("2026-12-18T02:00:00.000Z"),
        updatedAt: new Date("2026-12-18T02:00:00.000Z"),
        confirmedAt: new Date("2026-12-18T03:00:00.000Z"),
        confirmedByUserId: "u-fd",
        reviewNote: "ok",
        returnedAt: null,
        returnedByUserId: null,
        returnReason: null,
        cancelledAt: null,
        cancelledByUserId: null,
        cancelReason: null,
        reversedAt: null,
        reversedByUserId: null,
        reversalReason: null,
        project: { id: "proj-1", code: "JGXM-001", name: "新项目一号" },
        evidenceFile: null,
        createdBy: { id: "u-1", name: "合同经办" },
        confirmedBy: { id: "u-fd", name: "财务主管" },
        returnedBy: null,
        cancelledBy: null,
        reversedBy: null
      },
      {
        id: "ld-b",
        code: "LD-20261218-002",
        status: "confirmed",
        revision: 1,
        projectId: "proj-1",
        sourceKind: "inside_contract",
        contractId: "contract-1",
        affiliateContractFactId: null,
        linkedCompanyEntityId: "co-1",
        linkedCompanyNameSnapshot: "雄程商贸",
        contractCodeSnapshot: "HT-2026-001",
        contractNameSnapshot: "钢材合同",
        supplierName: "昆明钢贸公司",
        legacyProjectName: "老项目甲",
        amountCents: 30_000_000n,
        occurredOn: "2026-12-18",
        evidenceReference: "凭证2",
        evidenceFileId: null,
        note: null,
        createdByUserId: "u-1",
        createdAt: new Date("2026-12-18T02:00:00.000Z"),
        updatedAt: new Date("2026-12-18T02:00:00.000Z"),
        confirmedAt: new Date("2026-12-18T04:00:00.000Z"),
        confirmedByUserId: "u-fd",
        reviewNote: "ok",
        returnedAt: null,
        returnedByUserId: null,
        returnReason: null,
        cancelledAt: null,
        cancelledByUserId: null,
        cancelReason: null,
        reversedAt: null,
        reversedByUserId: null,
        reversalReason: null,
        project: { id: "proj-1", code: "JGXM-001", name: "新项目一号" },
        evidenceFile: null,
        createdBy: { id: "u-1", name: "合同经办" },
        confirmedBy: { id: "u-fd", name: "财务主管" },
        returnedBy: null,
        cancelledBy: null,
        reversedBy: null
      }
    ]);

    const listRes = await service.list("actor-1", {});
    expect(listRes.summary.confirmedCount).toBe(2);
    expect(listRes.summary.totalConfirmedAmountYuan).toBe("800000.0000");
    expect(listRes.summary.bySupplier).toEqual([
      {
        supplierName: "昆明钢贸公司",
        count: 2,
        totalAmountCents: "80000000",
        totalAmountYuan: "800000.0000"
      }
    ]);
    expect(listRes.summary.byLegacyProject).toEqual([
      {
        legacyProjectName: "老项目甲",
        count: 2,
        totalAmountCents: "80000000",
        totalAmountYuan: "800000.0000"
      }
    ]);
  });

  it("returns empty readonly list without querying offset rows for non-read roles or project-only active users, while keeping write/options forbidden", async () => {
    // Use a valid global non-read role (`material_director`) because project-only
    // roles such as `material_staff` are invalid when stored with `projectId: null`.
    const { service, tx } = makeService({ roles: ["material_director"] });
    const listRes = await service.list("actor-1", {
      status: "pending_review",
      includeReversed: "false"
    });
    expect(listRes).toEqual({
      items: [],
      summary: {
        confirmedCount: 0,
        pendingCount: 0,
        totalConfirmedAmountCents: "0",
        totalConfirmedAmountYuan: "0.0000",
        totalPendingAmountCents: "0",
        totalPendingAmountYuan: "0.0000",
        bySupplier: [],
        byLegacyProject: []
      },
      canCreate: false,
      isFinanceDirector: false
    });
    expect(tx.contractLegacyDebtOffset.findMany).not.toHaveBeenCalled();
    await expect(service.options("actor-1")).rejects.toThrow(ForbiddenException);

    const projectOnly = makeService({ roles: [] });
    await expect(projectOnly.service.list("actor-1", {})).resolves.toMatchObject({
      items: [],
      canCreate: false,
      isFinanceDirector: false
    });
    expect(projectOnly.tx.contractLegacyDebtOffset.findMany).not.toHaveBeenCalled();
  });

  it("propagates database, timeout, and unexpected errors in list() instead of returning an empty ledger", async () => {
    const dbFailure = new Error("Connection terminated unexpectedly");
    const directDbFail = makeService({ roles: ["finance_director"] });
    jest
      .spyOn(
        (directDbFail.service as unknown as {
          roles: { resolveActiveRoleScopesInTransaction: jest.Mock };
        }).roles,
        "resolveActiveRoleScopesInTransaction"
      )
      .mockRejectedValueOnce(dbFailure);
    await expect(directDbFail.service.list("actor-1", {})).rejects.toThrow(dbFailure);
    expect(directDbFail.tx.contractLegacyDebtOffset.findMany).not.toHaveBeenCalled();

    // When CompanyRoleResolverService wraps a DB error into COMPANY_ROLE_RESOLUTION_ERROR
    // during userPosition lookup, re-reading directly must let the DB error propagate.
    const positionDbFail = makeService({ roles: ["finance_director"] });
    jest
      .spyOn(
        (positionDbFail.service as unknown as {
          roles: { resolveActiveRoleScopesInTransaction: jest.Mock };
        }).roles,
        "resolveActiveRoleScopesInTransaction"
      )
      .mockRejectedValueOnce(new Error(COMPANY_ROLE_RESOLUTION_ERROR));
    positionDbFail.tx.userPosition.findMany.mockRejectedValueOnce(new Error("statement timeout"));
    await expect(positionDbFail.service.list("actor-1", {})).rejects.toThrow("statement timeout");

    // When user is active AND has global positions, COMPANY_ROLE_RESOLUTION_ERROR indicates
    // a data/position query fault and must propagate rather than masking as empty ledger.
    const metaFault = makeService({ roles: ["finance_director"] });
    jest
      .spyOn(
        (metaFault.service as unknown as {
          roles: { resolveActiveRoleScopesInTransaction: jest.Mock };
        }).roles,
        "resolveActiveRoleScopesInTransaction"
      )
      .mockRejectedValueOnce(new Error(COMPANY_ROLE_RESOLUTION_ERROR));
    await expect(metaFault.service.list("actor-1", {})).rejects.toThrow(
      COMPANY_ROLE_RESOLUTION_ERROR
    );

    // Inactive user must still fail with ForbiddenException.
    const inactive = makeService({ roles: [] });
    inactive.tx.user.findUnique.mockResolvedValue({ id: "actor-1", isActive: false });
    await expect(inactive.service.list("actor-1", {})).rejects.toThrow(ForbiddenException);

    // Explicit ForbiddenException from role resolver still yields empty read-only probe result.
    const explicitForbidden = makeService({ roles: ["material_staff"] });
    jest
      .spyOn(
        (explicitForbidden.service as unknown as {
          roles: { resolveActiveRoleScopesInTransaction: jest.Mock };
        }).roles,
        "resolveActiveRoleScopesInTransaction"
      )
      .mockRejectedValueOnce(new ForbiddenException("无权访问"));
    await expect(explicitForbidden.service.list("actor-1", {})).resolves.toMatchObject({
      items: [],
      summary: {
        confirmedCount: 0,
        pendingCount: 0,
        totalConfirmedAmountCents: "0",
        totalPendingAmountCents: "0"
      },
      canCreate: false,
      isFinanceDirector: false
    });
    expect(explicitForbidden.tx.contractLegacyDebtOffset.findMany).not.toHaveBeenCalled();
  });

  it("computeContractCostPosition excludes historical_takeover settlements and deduplicates overlapping Settlement/SignedContractSettlement codes", async () => {
    const { service, tx } = makeService({ roles: ["finance_director"] });
    tx.settlement.findMany.mockResolvedValue([
      // Historical takeover duplicate (must be excluded even if returned by a mock ignoring where)
      { code: "JS-HIST", periodLabel: "期初接管", sourceType: "historical_takeover", sourceTakeoverId: "tk-1", amountCents: 500_000n },
      // Overlapping with signed settlement number "JS-001" (must NOT be double-counted!)
      { code: "JS-001", periodLabel: "第1期", sourceType: "system", sourceTakeoverId: null, amountCents: 300_000n },
      // Distinct system settlement (must be counted)
      { code: "JS-002", periodLabel: "第2期", sourceType: "system", sourceTakeoverId: null, amountCents: 200_000n }
    ]);
    tx.signedContractSettlement.findMany.mockResolvedValue([
      { number: " js-001 ", amountYuan: "3000.0000" }
    ]);
    tx.contractTakeover.findMany.mockResolvedValue([
      { historicalSettledCents: 500_000n }
    ]);
    tx.contractLegacyDebtOffset.findMany.mockResolvedValue([]);
    tx.projectCashReturnRegistration.findMany.mockResolvedValue([]);

    const pos = await service.computeContractCostPosition(tx as never, {
      contractId: "ct-1",
      affiliateContractFactId: null
    });

    // 500_000 (takeover) + 300_000 (signed JS-001) + 200_000 (system JS-002) = 1_000_000 (NO double count!)
    expect(pos.confirmedSettledCents).toBe(1_000_000n);
    expect(tx.settlement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sourceType: { not: "historical_takeover" },
          sourceTakeoverId: null
        })
      })
    );
  });

  it("reverse acquires FOR UPDATE row lock on ContractLegacyDebtOffset before reading existing record", async () => {
    const { service, tx } = makeService({ roles: ["finance_director"] });
    const callOrder: string[] = [];
    tx.$queryRaw = jest.fn(async () => {
      callOrder.push("lock");
      return [{ id: "off-1" }];
    });
    const baseRow = {
      id: "off-1",
      code: "DK-001",
      projectId: "proj-1",
      sourceKind: "inside_contract",
      contractId: "ct-1",
      affiliateContractFactId: null,
      linkedCompanyEntityId: "co-1",
      contractCodeSnapshot: "HT-001",
      contractNameSnapshot: "测试合同",
      counterpartyName: "供应商甲",
      linkedCompanyNameSnapshot: "甲公司",
      amountCents: 100_000n,
      effectiveOn: "2026-12-10",
      reason: "抵扣老项目旧欠",
      note: null,
      status: "confirmed",
      revision: 1,
      createdByUserId: "creator-1",
      createdAt: new Date("2026-12-10T00:00:00.000Z"),
      confirmedByUserId: "actor-1",
      confirmedAt: new Date("2026-12-10T01:00:00.000Z"),
      reversedByUserId: null,
      reversedAt: null,
      reversalReason: null,
      reversalIdempotencyKey: null,
      returnedReason: null,
      cancelledReason: null,
      createdBy: { id: "creator-1", name: "经办人" },
      confirmedBy: { id: "actor-1", name: "财务主管" },
      reversedBy: null,
      returnedBy: null,
      cancelledBy: null,
      project: { id: "proj-1", code: "P1", name: "项目一" },
      linkedCompanyEntity: { id: "co-1", name: "甲公司" },
      contract: { id: "ct-1", code: "HT-001", name: "测试合同" },
      affiliateContractFact: null
    };
    tx.contractLegacyDebtOffset.findUnique.mockImplementation(async () => {
      callOrder.push("findUnique");
      return baseRow;
    });
    tx.contractLegacyDebtOffset.update.mockResolvedValue({
      ...baseRow,
      status: "reversed",
      reversedByUserId: "actor-1",
      reversedAt: new Date("2026-12-11T00:00:00.000Z"),
      reversalReason: "录入错误冲销",
      reversalIdempotencyKey: "rev-key-1",
      reversedBy: { id: "actor-1", name: "财务主管" }
    });

    await service.reverse("actor-1", "off-1", {
      reversalReason: "录入错误冲销",
      confirmationPassword: "secret",
      idempotencyKey: "rev-key-1"
    });

    expect(callOrder[0]).toBe("lock");
    expect(callOrder[1]).toBe("findUnique");
    expect(tx.$queryRaw).toHaveBeenCalled();
  });
});
