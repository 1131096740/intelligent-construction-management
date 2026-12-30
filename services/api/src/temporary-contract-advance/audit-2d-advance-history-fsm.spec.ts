import { BadRequestException, ConflictException } from "@nestjs/common";
import { TemporaryContractAdvanceOperatingSourceAdapter } from "./temporary-contract-advance-operating-source.adapter";
import { TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE } from "./temporary-contract-advance.domain";
import { CompanyHistoryExpenseService } from "../history-expense/company-history-expense.service";
import { HistoryExpenseService } from "../history-expense/history-expense.service";
import { historyExpenseUnpostedFingerprint } from "../history-expense/history-expense.domain";

describe("Audit 2D: TemporaryContractAdvance operating adapter (public_cash refund & cross-company creditor)", () => {
  const adapter = new TemporaryContractAdvanceOperatingSourceAdapter();
  const baseProjectTx = {
    project: {
      findUnique: jest.fn().mockResolvedValue({
        operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z")
      })
    },
    projectAffiliateAssignment: {
      findFirst: jest.fn().mockResolvedValue({
        id: "aff-1",
        businessPartyVersionId: "bpv-aff-1",
        affiliateNameSnapshot: "挂靠施工企业",
        affiliateCreditCodeSnapshot: "91520100MA00000001"
      })
    }
  };

  it("emits public_cash_funds_increase + payee=public_cash when refund goes into public_cash account", async () => {
    const tx = {
      ...baseProjectTx,
      temporaryContractAdvanceRefund: {
        findFirst: jest.fn().mockResolvedValue({
          id: "ref-pub-1",
          executionId: "exec-1",
          amountCents: 30_000n,
          receivedAt: new Date("2026-12-09T00:00:00.000Z"),
          voucherFileId: "v-1",
          recordedByUserId: "keeper-1",
          createdAt: new Date("2026-12-09T08:00:00.000Z"),
          account: { kind: "public_cash", companyEntityId: null },
          execution: { companyEntityIdSnapshot: "company-b" },
          advance: {
            id: "adv-1",
            code: "ZFK-001",
            projectId: "proj-1",
            payerCompanyEntityId: "company-a",
            payeeBusinessPartyVersionId: "party-1",
            payeeNameSnapshot: "供应商甲"
          }
        })
      }
    };

    const snap = await adapter.readSourceSnapshot(tx as never, {
      projectId: "proj-1",
      sourceType: TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE,
      sourceBusinessId: "refund:ref-pub-1"
    });
    expect(snap?.sourceSnapshot).toMatchObject({
      fundingChannel: "public_cash",
      companyEntityId: "company-b"
    });

    const mapped = adapter.toOperatingFactInput(snap!);
    expect(mapped.input.factKind).toBe("fund_movement");
    expect(mapped.input.direction).toBe("inflow");
    expect(mapped.input.subjects.payee).toEqual({ kind: "public_cash", id: "public_cash" });
    expect(mapped.input.subjects.creditor).toEqual({
      kind: "participating_company",
      id: "company-b"
    });
    expect(mapped.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "public_cash_funds_increase",
        direction: "increase",
        subjectRole: "payee",
        subject: { kind: "public_cash", id: "public_cash" },
        amountCents: 30_000n
      }),
      expect.objectContaining({
        impactKind: "receivable_decrease",
        direction: "decrease",
        subjectRole: "creditor",
        subject: { kind: "participating_company", id: "company-b" },
        amountCents: 30_000n
      })
    ]);
  });

  it("clears actual paying company (Company B) receivable on cross-company contract_bind & multi-company FIFO expense_conversion", async () => {
    const txSingleCross = {
      ...baseProjectTx,
      temporaryContractAdvanceContractConversion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "bind-1",
          contractId: "c-1",
          contractVersionId: "cv-1",
          amountCents: 100_000n,
          convertedByUserId: "u-1",
          convertedAt: new Date("2026-12-10T00:00:00.000Z"),
          advance: {
            id: "adv-cross",
            code: "ZFK-CROSS",
            projectId: "proj-1",
            payerCompanyEntityId: "company-a",
            payeeBusinessPartyVersionId: "party-1",
            payeeNameSnapshot: "供应商甲"
          }
        })
      },
      temporaryContractAdvanceExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exec-b",
            amountCents: 100_000n,
            companyEntityIdSnapshot: "company-b",
            paidAt: new Date("2026-12-05T00:00:00.000Z"),
            createdAt: new Date("2026-12-05T01:00:00.000Z")
          }
        ])
      }
    };

    const bindSnap = await adapter.readSourceSnapshot(txSingleCross as never, {
      projectId: "proj-1",
      sourceType: TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE,
      sourceBusinessId: "bind:bind-1"
    });
    const bindFact = adapter.toOperatingFactInput(bindSnap!);
    expect(bindFact.input.subjects.debtor).toEqual({
      kind: "participating_company",
      id: "company-a"
    });
    expect(bindFact.input.subjects.creditor).toEqual({
      kind: "participating_company",
      id: "company-b"
    });
    expect(bindFact.input.impacts[0]).toEqual(
      expect.objectContaining({
        impactKind: "receivable_decrease",
        subjectRole: "creditor",
        subject: { kind: "participating_company", id: "company-b" },
        amountCents: 100_000n
      })
    );

    // Multi-company executions (Company B paid 60k, Company A paid 40k) -> expense_conversion of 80k splits 60k B + 20k A
    const txMulti = {
      ...baseProjectTx,
      temporaryContractAdvanceExpenseConversion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "exp-1",
          code: "ZFY-1",
          amountCents: 80_000n,
          costCategoryCode: "temporary_service",
          requestedByUserId: "u-1",
          approvedByUserId: "u-2",
          approvedAt: new Date("2026-12-12T00:00:00.000Z"),
          advance: {
            id: "adv-multi",
            code: "ZFK-MULTI",
            projectId: "proj-1",
            payerCompanyEntityId: "company-a",
            payeeBusinessPartyVersionId: "party-1",
            payeeNameSnapshot: "供应商甲"
          }
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exp-1",
            amountCents: 80_000n,
            approvedAt: new Date("2026-12-12T00:00:00.000Z")
          }
        ])
      },
      temporaryContractAdvanceExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exec-1",
            amountCents: 60_000n,
            companyEntityIdSnapshot: "company-b",
            paidAt: new Date("2026-12-05T00:00:00.000Z"),
            createdAt: new Date("2026-12-05T01:00:00.000Z")
          },
          {
            id: "exec-2",
            amountCents: 40_000n,
            companyEntityIdSnapshot: "company-a",
            paidAt: new Date("2026-12-06T00:00:00.000Z"),
            createdAt: new Date("2026-12-06T01:00:00.000Z")
          }
        ])
      },
      temporaryContractAdvanceRefund: {
        findMany: jest.fn().mockResolvedValue([])
      },
      temporaryContractAdvanceContractConversion: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };

    const expSnap = await adapter.readSourceSnapshot(txMulti as never, {
      projectId: "proj-1",
      sourceType: TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE,
      sourceBusinessId: "expense:exp-1"
    });
    const expFact = adapter.toOperatingFactInput(expSnap!);
    expect(expFact.input.subjects.costBearingCompany).toEqual({
      kind: "participating_company",
      id: "company-a"
    });
    expect(expFact.input.impacts).toEqual([
      expect.objectContaining({
        impactKind: "confirmed_cost",
        amountCents: 80_000n,
        subject: { kind: "participating_company", id: "company-a" }
      }),
      expect.objectContaining({
        impactKind: "receivable_decrease",
        amountCents: 60_000n,
        subject: { kind: "participating_company", id: "company-b" }
      }),
      expect.objectContaining({
        impactKind: "receivable_decrease",
        amountCents: 20_000n,
        subject: { kind: "participating_company", id: "company-a" }
      })
    ]);
  });
});

describe("Audit 2D: CompanyHistoryExpenseService.abandon fingerprint release & precheck exclusion", () => {
  it("releases importFingerprint on abandon and excludes abandoned batches from duplicate precheck", async () => {
    const batch = {
      id: "batch-ab-1",
      companyEntityId: "company-1",
      batchNo: "GSFY-AB-1",
      importFingerprint: "fp-orig-1",
      revision: 2,
      confirmedRevision: null,
      confirmationKey: null,
      confirmedAt: null,
      confirmedByUserId: null,
      activatedAt: null,
      status: "draft",
      withdrawnAt: new Date("2026-12-20T08:00:00.000Z"),
      withdrawnByUserId: "creator-1",
      withdrawReason: "重导",
      abandonedAt: null,
      abandonedByUserId: null,
      abandonReason: null,
      createdByUserId: "creator-1",
      createdAt: new Date("2026-12-20T08:00:00.000Z"),
      rows: [
        {
          id: "row-1",
          batchId: "batch-ab-1",
          rowNo: 1,
          businessRef: "REF-AB-1",
          occurredAt: new Date("2026-08-01T00:00:00.000Z"),
          amountCents: 50_000n,
          paidCents: 50_000n,
          paymentStatus: "paid",
          costCategoryCode: "project_daily_expense",
          valuesSnapshot: {
            businessRef: "REF-AB-1",
            occurredAt: "2026-08-01",
            purpose: "办公耗材",
            costCategoryCode: "project_daily_expense",
            amountYuan: "500.00",
            paymentStatus: "paid",
            paidAmountYuan: "500.00",
            costBearingCompanyName: "测试公司",
            sourceDescription: "发票"
          },
          issues: [],
          duplicateStatus: "none",
          duplicateNote: null,
          reviewStatus: "pending",
          reviewConclusion: null,
          revision: 1,
          correctedRowId: null
        }
      ]
    };

    const rowFindMany = jest.fn().mockResolvedValue([]);
    const batchUpdate = jest.fn().mockImplementation(async ({ data }) => {
      Object.assign(batch, {
        ...data,
        revision: batch.revision + 1
      });
      return batch;
    });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "company-1" }]),
      companyEntity: {
        findFirst: jest.fn().mockResolvedValue({
          id: "company-1",
          name: "测试公司",
          isActive: true,
          currentVersionNo: 1,
          unifiedSocialCreditCode: "91310000123456789X"
        })
      },
      companyHistoryExpenseBatch: {
        findFirst: jest.fn().mockImplementation(async () => ({ ...batch, rows: [...batch.rows] })),
        update: batchUpdate
      },
      companyHistoryExpenseRow: {
        findMany: rowFindMany
      },
      companyHistoryExpenseFact: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
      companyEntity: tx.companyEntity,
      companyHistoryExpenseRow: tx.companyHistoryExpenseRow
    };
    const service = new CompanyHistoryExpenseService(
      prisma as never,
      {
        resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_staff"]),
        resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_staff"])
      } as never,
      { assertCanRead: jest.fn().mockResolvedValue(undefined) } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never
    );

    await service.abandon("company-1", "batch-ab-1", "creator-1", {
      expectedRevision: 2,
      reason: "放弃重新导入"
    });
    expect(batchUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "abandoned",
          importFingerprint: "fp-orig-1:abandoned:batch-ab-1"
        })
      })
    );

    await service.precheck("company-1", "creator-1", {
      rows: [{ values: batch.rows[0]!.valuesSnapshot }]
    });
    expect(rowFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          batch: { companyEntityId: "company-1", status: { not: "abandoned" } }
        })
      })
    );
  });
});

describe("Audit 2D: HistoryExpenseService OperatingTakeoverBatch FSM guards", () => {
  function makeBatchService(batchState: Record<string, unknown>) {
    const batchUpdate = jest.fn().mockImplementation(async ({ data }) => {
      if (data.revision?.increment) {
        batchState.revision = Number(batchState.revision) + Number(data.revision.increment);
      }
      if (data.status) batchState.status = data.status;
      return batchState;
    });
    const confirmationCreate = jest.fn().mockImplementation(async ({ data }) => {
      const conf = { ...data, confirmedAt: new Date("2026-12-20T10:00:00.000Z") };
      (batchState.confirmations as unknown[]).unshift(conf);
      return conf;
    });
    const activationCreate = jest.fn().mockResolvedValue({ id: "act-1" });
    const activationUpdate = jest.fn().mockResolvedValue({ id: "act-1" });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: batchState.id }]),
      operatingTakeoverBatch: {
        findFirstOrThrow: jest.fn().mockImplementation(async () => batchState),
        update: batchUpdate
      },
      operatingTakeoverConfirmation: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: confirmationCreate
      },
      operatingTakeoverRow: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockImplementation(async () => batchState.rows)
      },
      operatingTakeoverActivation: {
        create: activationCreate,
        update: activationUpdate
      },
      project: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "proj-1",
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z"),
          takeoverStatus: "operating_with_takeover",
          isActive: true
        })
      }
    };
    const prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-1",
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
    };
    const service = new HistoryExpenseService(
      prisma as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never
    );
    jest.spyOn(service, "detail").mockResolvedValue({ id: batchState.id } as never);
    return { service, batchUpdate, confirmationCreate };
  }

  it("requires confirmation for all-not_occurred batches, preserves partially_activated on confirm, increments revision on activate, and rejects re-activating terminal batches", async () => {
    const unpostedRow = {
      id: "row-2",
      rowNo: 2,
      revision: 1,
      reviewStatus: "not_occurred",
      amountCents: 0n,
      generatedFactId: null,
      valuesSnapshot: { businessRef: "HIS-2", amountYuan: "0.00" }
    };
    const batchState = {
      id: "batch-otb-1",
      projectId: "proj-1",
      batchNo: "LSFY-1",
      status: "partially_activated",
      revision: 2,
      rows: [
        {
          id: "row-1",
          rowNo: 1,
          revision: 1,
          reviewStatus: "activated",
          amountCents: 10_000n,
          generatedFactId: "fact-1",
          valuesSnapshot: { businessRef: "HIS-1", amountYuan: "100.00" }
        },
        unpostedRow
      ],
      confirmations: [] as Array<Record<string, unknown>>,
      activation: { id: "act-1", generatedFactIds: ["fact-1"] }
    };
    const { service, batchUpdate } = makeBatchService(batchState);

    // 1. All remaining unposted rows = not_occurred CANNOT bypass confirmation!
    await expect(
      service.activate("proj-1", "batch-otb-1", "dir-1", { expectedRevision: 2 })
    ).rejects.toThrow(BadRequestException);

    // 2. Confirm succeeds for remaining not_occurred closure AND preserves status = partially_activated (no regression to under_review!)
    await service.confirm("proj-1", "batch-otb-1", "dir-1", {
      expectedRevision: 2,
      idempotencyKey: "k-conf-1",
      note: "余行确未发生"
    });
    expect(batchState.status).toBe("partially_activated");
    expect(batchState.revision).toBe(3);
    expect((batchState.confirmations[0]!.snapshot as { fingerprint: string }).fingerprint).toBe(
      historyExpenseUnpostedFingerprint(batchState.rows)
    );

    // 3. Activate now closes the batch to activated AND increments revision (3 -> 4)
    await service.activate("proj-1", "batch-otb-1", "dir-1", { expectedRevision: 3 });
    expect(batchUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "activated",
          revision: { increment: 1 }
        })
      })
    );
    expect(batchState.status).toBe("activated");
    expect(batchState.revision).toBe(4);

    // 4. Re-activating a terminal activated batch throws ConflictException
    await expect(
      service.activate("proj-1", "batch-otb-1", "dir-1", { expectedRevision: 4 })
    ).rejects.toThrow(ConflictException);
  });
});
