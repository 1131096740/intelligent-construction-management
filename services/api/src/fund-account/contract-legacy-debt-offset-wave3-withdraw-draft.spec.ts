import { ConflictException, ForbiddenException } from "@nestjs/common";
import { ContractLegacyDebtOffsetService } from "./contract-legacy-debt-offset.service";

describe("ContractLegacyDebtOffsetService — Wave 3 withdraw / draft edit / resubmit / cancel", () => {
  function createHarness(initialStatus = "pending_review") {
    const state = {
      record: {
        id: "offset-1",
        code: "LD-20261215-001",
        status: initialStatus,
        revision: 1,
        projectId: "proj-1",
        sourceKind: "inside_contract",
        contractId: "contract-1",
        affiliateContractFactId: null,
        linkedCompanyEntityId: "co-1",
        linkedCompanyNameSnapshot: "甲公司",
        contractCodeSnapshot: "HT-001",
        contractNameSnapshot: "钢筋合同",
        supplierName: "钢贸公司",
        legacyProjectName: "老项目A",
        amountCents: 1_000_000n,
        occurredOn: "2026-12-10",
        evidenceReference: "三方协议001",
        evidenceFileId: null,
        note: null,
        createdByUserId: "u-submitter",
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
        reversalReason: null,
        reversalIdempotencyKey: null,
        idempotencyKey: "idem-offset-1",
        payloadFingerprint: "fp-offset-1",
        createdAt: new Date("2026-12-10T00:00:00Z"),
        updatedAt: new Date("2026-12-10T00:00:00Z")
      } as Record<string, unknown>,
      audits: [] as Array<Record<string, unknown>>,
      sqlLogs: [] as string[],
      updateCalls: [] as Array<Record<string, unknown>>
    };

    const withRelations = () => ({
      ...state.record,
      project: { id: "proj-1", code: "P001", name: "新项目一号" },
      evidenceFile: null,
      createdBy: { id: "u-submitter", name: "经办人" },
      confirmedBy: null,
      returnedBy: null,
      cancelledBy: state.record.cancelledByUserId ? { id: "u-submitter", name: "经办人" } : null,
      reversedBy: null
    });

    const rolesByUser = new Map<string, string[]>([
      ["u-submitter", ["contract_staff"]],
      ["u-other", ["contract_staff"]],
      ["u-fd", ["finance_director"]]
    ]);

    const tx = {
      $queryRaw: jest.fn(async (strings: readonly string[]) => {
        if (Array.isArray(strings)) state.sqlLogs.push(strings.join(" "));
        return [];
      }),
      user: { findUnique: jest.fn(async () => ({ id: "u-submitter", isActive: true })) },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
          (rolesByUser.get(where.userId) ?? []).map((key) => ({
            positionId: `pos-${key}`,
            projectId: null,
            position: { key }
          }))
        )
      },
      position: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map((id) => ({ id, key: id.replace(/^pos-/u, "") }))
        )
      },
      project: {
        findFirst: jest.fn(async () => ({ id: "proj-1", code: "P001", name: "新项目一号" }))
      },
      contract: {
        findFirst: jest.fn(async () => ({
          id: "contract-1",
          projectId: "proj-1",
          code: "HT-001",
          temporaryCode: null,
          name: "钢筋合同",
          counterparty: "钢贸公司",
          contractTypeKey: "material",
          companyEntityId: "co-1",
          companyEntityName: "甲公司"
        }))
      },
      contractVersion: {
        findFirst: jest.fn(async () => ({
          contractId: "contract-1",
          versionNo: 1,
          status: "effective",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-1",
          companyEntityNameSnapshot: "甲公司",
          draftData: null
        }))
      },
      companyEntity: {
        findUnique: jest.fn(async () => ({ id: "co-1", name: "甲公司", isActive: true }))
      },
      settlement: {
        findMany: jest.fn(async () => [{ amountCents: 10_000_000n }])
      },
      signedContractSettlement: { findMany: jest.fn(async () => []) },
      contractTakeover: { findMany: jest.fn(async () => []) },
      projectCashReturnRegistration: { findMany: jest.fn(async () => []) },
      contractLegacyDebtOffset: {
        findUnique: jest.fn(async () => withRelations()),
        findMany: jest.fn(async () => []),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          state.updateCalls.push({ ...data });
          state.record = { ...state.record, ...data };
          return withRelations();
        })
      }
    };

    const prisma = {
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
    };
    const audit = {
      record: jest.fn(async (_tx: unknown, event: Record<string, unknown>) => {
        state.audits.push(event);
      })
    };
    const auth = { confirmPassword: jest.fn(async () => true) };
    const service = new ContractLegacyDebtOffsetService(
      prisma as never,
      audit as never,
      auth as never
    );

    return { state, service };
  }

  it("withdraws pending_review -> draft for creator with FOR UPDATE lock, rejects non-creator (403) and non-pending (409)", async () => {
    const { service, state } = createHarness("pending_review");

    await expect(
      service.withdraw("u-other", "offset-1", { reason: "他人撤回" })
    ).rejects.toThrow(ForbiddenException);

    const withdrawn = await service.withdraw("u-submitter", "offset-1", {
      reason: "金额录错需修改"
    });
    expect(withdrawn.status).toBe("draft");
    expect(withdrawn.statusLabel).toBe("草稿");
    expect(withdrawn.canWithdraw).toBe(false);
    expect(withdrawn.canEditDraft).toBe(true);
    expect(withdrawn.canResubmit).toBe(true);
    expect(withdrawn.canCancel).toBe(true);

    expect(
      state.sqlLogs.some(
        (sql) => sql.includes('public."ContractLegacyDebtOffset"') && sql.includes("FOR UPDATE")
      )
    ).toBe(true);
    expect(Object.keys(state.updateCalls[0]!)).toEqual(["status"]);
    expect(
      state.audits.some((e) => e.action === "contract_legacy_debt_offset.withdraw")
    ).toBe(true);

    // Already draft (or confirmed) cannot be withdrawn -> 409
    await expect(service.withdraw("u-submitter", "offset-1", {})).rejects.toThrow(ConflictException);
  });

  it("supports draft edit, draft resubmit (revision+1), and draft cancel (cancelled with default reason)", async () => {
    const { service, state } = createHarness("draft");

    // Non-creator blocked -> 403
    await expect(
      service.updateDraft("u-other", "offset-1", {
        projectId: "proj-1",
        sourceKind: "inside_contract",
        contractId: "contract-1",
        legacyProjectName: "老项目B",
        amountYuan: "15000.00",
        occurredOn: "2026-12-10",
        evidenceReference: "三方协议002"
      })
    ).rejects.toThrow(ForbiddenException);

    // Draft edit succeeds
    const edited = await service.updateDraft("u-submitter", "offset-1", {
      expectedRevision: 1,
      projectId: "proj-1",
      sourceKind: "inside_contract",
      contractId: "contract-1",
      legacyProjectName: "老项目B（修订）",
      amountYuan: "15000.00",
      occurredOn: "2026-12-10",
      evidenceReference: "三方协议002",
      note: "草稿更新"
    });
    expect(edited.status).toBe("draft");
    expect(edited.revision).toBe(1);
    expect(edited.legacyProjectName).toBe("老项目B（修订）");
    expect(
      state.audits.some((e) => e.action === "contract_legacy_debt_offset.update_draft")
    ).toBe(true);

    // Resubmit from draft -> pending_review with revision + 1
    const resubmitted = await service.resubmit("u-submitter", "offset-1", {
      expectedRevision: 1,
      projectId: "proj-1",
      sourceKind: "inside_contract",
      contractId: "contract-1",
      legacyProjectName: "老项目B（重提）",
      amountYuan: "15000.00",
      occurredOn: "2026-12-10",
      evidenceReference: "三方协议002"
    });
    expect(resubmitted.status).toBe("pending_review");
    expect(resubmitted.revision).toBe(2);

    // Withdraw again and cancel with optional empty reason -> defaults to non-empty cancelReason
    await service.withdraw("u-submitter", "offset-1", {});
    const cancelled = await service.cancel("u-submitter", "offset-1", {
      expectedRevision: 2
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancelReason).toBeTruthy();
    expect(cancelled.cancelledAt).toBeTruthy();
    expect(
      state.audits.some((e) => e.action === "contract_legacy_debt_offset.cancel")
    ).toBe(true);

    // Terminal cancelled cannot be edited or cancelled again -> 409
    await expect(
      service.updateDraft("u-submitter", "offset-1", {
        projectId: "proj-1",
        sourceKind: "inside_contract",
        contractId: "contract-1",
        legacyProjectName: "老项目B",
        amountYuan: "15000.00",
        occurredOn: "2026-12-10",
        evidenceReference: "三方协议002"
      })
    ).rejects.toThrow(ConflictException);
    await expect(service.cancel("u-submitter", "offset-1", {})).rejects.toThrow(ConflictException);
  });
});
