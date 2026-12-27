import {
  HistoryExpenseOperatingSourceAdapter,
  HistoryExpenseService
} from "./history-expense.service";
import {
  HISTORY_EXPENSE_CORRECTION_SOURCE_TYPE,
  HISTORY_EXPENSE_SOURCE_TYPE
} from "./history-expense.domain";

describe("HistoryExpenseService.verifyRow _history O(K) growth (#657)", () => {
  it("strips nested _history before appending so 20 consecutive edits stay linear O(K) while preserving full edit history", async () => {
    const rowState: {
      id: string;
      batchId: string;
      rowNo: number;
      sceneKey: string;
      businessRef: string | null;
      occurredAt: Date | null;
      amountCents: bigint | null;
      valuesSnapshot: Record<string, unknown>;
      reviewStatus: string;
      reviewConclusion: string | null;
      duplicateStatus: string;
      duplicateNote: string | null;
      generatedFactId: string | null;
      revision: number;
      issues: unknown[];
    } = {
      id: "row-1",
      batchId: "batch-1",
      rowNo: 1,
      sceneKey: "historical_expense",
      businessRef: "HIS-001",
      occurredAt: new Date("2026-07-01T00:00:00.000Z"),
      amountCents: 100_000n,
      valuesSnapshot: {
        businessRef: "HIS-001",
        occurredAt: "2026-07-01",
        amountYuan: "1000.00",
        purpose: "初始施工材料",
        costCategoryCode: "material",
        paymentStatus: "unknown",
        paidAmountYuan: null,
        costBearingCompanyName: "承担公司A",
        basisSource: "原始收据"
      },
      reviewStatus: "pending",
      reviewConclusion: "待补付款证明",
      duplicateStatus: "none",
      duplicateNote: null,
      generatedFactId: null,
      revision: 1,
      issues: []
    };

    const batchState = {
      id: "batch-1",
      projectId: "project-1",
      status: "under_review",
      revision: 1,
      confirmedRevision: null as number | null,
      confirmedAt: null as Date | null,
      confirmedByUserId: null as string | null,
      totalRows: 1,
      readyRows: 0,
      blockedRows: 1,
      warningRows: 0,
      createdAt: new Date("2026-07-10T00:00:00.000Z"),
      updatedAt: new Date("2026-07-10T00:00:00.000Z"),
      rows: [rowState]
    };

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: batchState.id }]),
      operatingTakeoverBatch: {
        findFirstOrThrow: jest.fn(async () => ({ ...batchState, rows: [{ ...rowState }] })),
        update: jest.fn(async () => {
          batchState.revision += 1;
          return batchState;
        })
      },
      operatingTakeoverRow: {
        updateMany: jest.fn(async ({ where, data }: { where: { revision: number }; data: Record<string, unknown> }) => {
          if (where.revision !== rowState.revision) return { count: 0 };
          rowState.businessRef = (data.businessRef as string | null) ?? null;
          rowState.occurredAt = (data.occurredAt as Date | null) ?? null;
          rowState.amountCents = (data.amountCents as bigint | null) ?? null;
          rowState.valuesSnapshot = data.valuesSnapshot as Record<string, unknown>;
          rowState.reviewStatus = data.reviewStatus as string;
          rowState.reviewConclusion = data.reviewConclusion as string | null;
          rowState.revision += 1;
          return { count: 1 };
        }),
        findMany: jest.fn(async () => [
          { reviewStatus: rowState.reviewStatus, generatedFactId: rowState.generatedFactId }
        ])
      },
      operatingTakeoverIssue: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockResolvedValue({ id: "issue-1" })
      }
    };

    const prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const visibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"])
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };

    const service = new HistoryExpenseService(
      prisma as never,
      visibility as never,
      audit as never,
      {} as never
    );
    jest.spyOn(service, "detail").mockResolvedValue({ id: "batch-1" } as never);

    const sizes: number[] = [];
    for (let edit = 1; edit <= 20; edit += 1) {
      await service.verifyRow("project-1", "batch-1", "row-1", "director-1", {
        expectedRevision: rowState.revision,
        reviewOutcome: "pending",
        note: `第${edit}次补充核对说明`,
        values: {
          purpose: `第${edit}版施工材料说明`
        }
      });
      sizes.push(Buffer.byteLength(JSON.stringify(rowState.valuesSnapshot), "utf8"));
    }

    const history = rowState.valuesSnapshot._history as Array<{
      at: string;
      byUserId: string;
      reviewStatus: string;
      reviewConclusion: string | null;
      values: Record<string, unknown>;
    }>;

    // 1. All 20 historical revisions are preserved in chronological order.
    expect(history).toHaveLength(20);
    expect(history[0]?.values.purpose).toBe("初始施工材料");
    expect(history[1]?.values.purpose).toBe("第1版施工材料说明");
    expect(history[19]?.values.purpose).toBe("第19版施工材料说明");
    expect(rowState.valuesSnapshot.purpose).toBe("第20版施工材料说明");

    // 2. Zero nested _history keys inside any history entry (O(K), never O(2^K)).
    for (const entry of history) {
      expect(entry.values).not.toHaveProperty("_history");
    }

    // 3. Linear byte growth: 20 edits stay tiny (< 25 KiB instead of > 100 MiB O(2^20)).
    expect(sizes[19]!).toBeLessThan(25_000);
    const firstDelta = sizes[1]! - sizes[0]!;
    const lastDelta = sizes[19]! - sizes[18]!;
    expect(lastDelta).toBeLessThan(firstDelta * 2);
  });

  it("allows finance_staff and comprehensive_director to manage while blocking finance_accountant from verifyRow", async () => {
    const prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      operatingTakeoverRow: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };

    const cashierService = new HistoryExpenseService(
      prisma as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_staff"]) } as never,
      audit as never,
      {} as never
    );
    expect((await cashierService.capability("project-1", "cashier-1")).actions).toEqual({
      manage: true,
      verify: false,
      confirm: false,
      activate: false,
      correct: false
    });

    const accountantService = new HistoryExpenseService(
      prisma as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_accountant"]) } as never,
      audit as never,
      {} as never
    );
    expect((await accountantService.capability("project-1", "accountant-1")).actions).toEqual({
      manage: false,
      verify: false,
      confirm: false,
      activate: false,
      correct: false
    });
    await expect(
      accountantService.verifyRow("project-1", "batch-1", "row-1", "accountant-1", {
        expectedRevision: 1,
        reviewOutcome: "pending",
        note: "会计不得写入"
      })
    ).rejects.toThrow("当前岗位无权办理历史费用");
  });

  it("T-09: excludes superseded original rows from batch summary after correction (1000 -> 700 reports 700, not 1700)", async () => {
    const originalRow = {
      id: "row-orig-1",
      rowNo: 1,
      businessRef: "HIS-001",
      occurredAt: new Date("2026-07-01T00:00:00.000Z"),
      amountCents: 100_000n,
      valuesSnapshot: {
        businessRef: "HIS-001",
        occurredAt: "2026-07-01",
        amountYuan: "1000.00",
        purpose: "原入账费用",
        costCategoryCode: "material",
        paymentStatus: "paid",
        paidAmountYuan: "1000.00",
        costBearingCompanyName: "承担公司A",
        sourceDescription: "原始票据"
      },
      reviewStatus: "activated",
      reviewConclusion: "已入账",
      duplicateStatus: "none",
      duplicateNote: null,
      revision: 1,
      generatedFactId: "fact-orig-1",
      issues: []
    };
    const correctedRow = {
      id: "row-corr-2",
      rowNo: 2,
      businessRef: "HIS-001",
      occurredAt: new Date("2026-07-01T00:00:00.000Z"),
      amountCents: 70_000n,
      valuesSnapshot: {
        businessRef: "HIS-001",
        occurredAt: "2026-07-01",
        amountYuan: "700.00",
        purpose: "更正后费用",
        costCategoryCode: "material",
        paymentStatus: "paid",
        paidAmountYuan: "700.00",
        costBearingCompanyName: "承担公司A",
        sourceDescription: "更正票据",
        _correction: {
          originalRowId: "row-orig-1",
          originalRowNo: 1,
          originalFactId: "fact-orig-1",
          originalAmountCents: "100000",
          reason: "原金额多录 300 元"
        }
      },
      reviewStatus: "activated",
      reviewConclusion: "更正原行 #1：原金额多录 300 元",
      duplicateStatus: "none",
      duplicateNote: null,
      revision: 1,
      generatedFactId: "fact-corr-2",
      issues: []
    };
    const batch = {
      id: "batch-1",
      projectId: "project-1",
      batchNo: "LSFY-20260710-001",
      sourceFileId: null,
      sourceFileName: null,
      status: "activated",
      revision: 3,
      importFingerprint: "fp-1",
      totalRows: 2,
      createdByUserId: "director-1",
      createdAt: new Date("2026-07-10T00:00:00.000Z"),
      activatedAt: new Date("2026-07-11T00:00:00.000Z"),
      rows: [originalRow, correctedRow],
      confirmations: [],
      activation: { id: "act-1" }
    };
    const prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "project-1",
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      operatingTakeoverBatch: {
        findFirst: jest.fn().mockResolvedValue(batch),
        findMany: jest.fn().mockResolvedValue([batch])
      }
    };
    const service = new HistoryExpenseService(
      prisma as never,
      { effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]) } as never,
      { record: jest.fn() } as never,
      {} as never
    );

    const detail = await service.detail("project-1", "batch-1", "director-1");
    expect(detail.rows).toHaveLength(2);
    expect(detail.activatedRows).toBe(2);
    expect(detail.summary.activatedRows).toBe(1);
    expect(detail.summary.postedAmountCents).toBe("70000");
    expect(detail.summary.totalAmountCents).toBe("70000");
    expect(detail.summary.paidAmountCents).toBe("70000");
    expect(detail.summary.categories).toEqual([
      expect.objectContaining({
        code: "material",
        rowCount: 1,
        amountCents: "70000",
        postedAmountCents: "70000"
      })
    ]);

    const listed = await service.list("project-1", "director-1");
    expect(listed[0]?.activatedRows).toBe(2);
  });

  it("T-09: HistoryExpenseOperatingSourceAdapter replays both history_expense_batch and history_expense_correction facts cleanly for compareProject", async () => {
    const batchAdapter = new HistoryExpenseOperatingSourceAdapter(HISTORY_EXPENSE_SOURCE_TYPE);
    const correctionAdapter = new HistoryExpenseOperatingSourceAdapter(
      HISTORY_EXPENSE_CORRECTION_SOURCE_TYPE
    );
    const storedOriginal = {
      id: "fact-1",
      projectId: "project-1",
      sourceType: HISTORY_EXPENSE_SOURCE_TYPE,
      sourceBusinessId: "row-1",
      sourceBusinessCode: "LSFY-1-1",
      sourceVersion: 1,
      idempotencyKey: "history_expense_batch:row-1:1",
      occurredAt: new Date("2026-07-01T00:00:00.000Z"),
      confirmedAt: new Date("2026-07-10T00:00:00.000Z"),
      confirmedByUserId: "director-1",
      factKind: "expense",
      operatingLevel: "project",
      evidenceLevel: "B",
      amountCents: 100_000n,
      currencyCode: "CNY",
      direction: "outflow",
      isBeforeOperatingLedgerEffectiveDate: true,
      affiliateAssignmentId: "aff-1",
      affiliateBusinessPartyVersionId: "aff-ver-1",
      affiliateNameSnapshot: "施工企业甲",
      affiliateCreditCodeSnapshot: null,
      historicalTakeoverBatchId: "batch-1",
      entryKind: "original",
      adjustsFactId: null,
      sourceSnapshot: { batchId: "batch-1", sceneKey: "historical_expense" },
      basisSnapshot: null,
      debtorSubjectKind: null,
      debtorSubjectId: null,
      creditorSubjectKind: null,
      creditorSubjectId: null,
      approvedPayerSubjectKind: null,
      approvedPayerSubjectId: null,
      actualPayerSubjectKind: null,
      actualPayerSubjectId: null,
      payeeSubjectKind: null,
      payeeSubjectId: null,
      costBearingCompanySubjectKind: "participating_company",
      costBearingCompanySubjectId: "company-1",
      impacts: [
        {
          idempotencyKey: "history_expense_batch:row-1:confirmed_cost",
          sourceImpactKey: "confirmed_cost",
          impactKind: "confirmed_cost",
          direction: "increase",
          amountCents: 100_000n,
          subjectRole: "cost_bearing_company",
          subjectKind: "participating_company",
          subjectId: "company-1",
          costCategoryCode: "material",
          fundPurpose: null,
          description: "历史材料费",
          impactSnapshot: {
            sceneKey: "historical_expense",
            reversed: false,
            subjectSnapshot: { kind: "participating_company", id: "company-1" }
          }
        }
      ]
    };
    const storedReversal = {
      ...storedOriginal,
      id: "fact-rev-1",
      sourceType: HISTORY_EXPENSE_CORRECTION_SOURCE_TYPE,
      sourceBusinessId: "row-1:correction:2:reversal",
      sourceBusinessCode: "LSFY-1-2-冲销",
      sourceVersion: 2,
      idempotencyKey: "history_expense_correction:row-1:1:reversal:2",
      direction: "inflow",
      entryKind: "reversal",
      adjustsFactId: "fact-1",
      impacts: [
        {
          ...storedOriginal.impacts[0],
          idempotencyKey: "history_expense_correction:reversal:row-2:row-1:confirmed_cost:reversal",
          direction: "decrease",
          impactSnapshot: { sceneKey: "historical_expense", reversed: true }
        }
      ]
    };

    const tx = {
      operatingFact: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([storedOriginal])
          .mockResolvedValueOnce([storedReversal]),
        findFirst: jest.fn().mockResolvedValue(storedReversal)
      }
    };

    const batchSnaps = await batchAdapter.readProjectSnapshots(tx as never, "project-1");
    expect(batchSnaps).toHaveLength(1);
    const mappedOrig = batchAdapter.toOperatingFactInput(batchSnaps[0]!);
    expect(mappedOrig.entryKind).toBe("original");
    expect(mappedOrig.input.amountCents).toBe(100_000n);
    expect(mappedOrig.input.impacts[0]?.impactSnapshot).toEqual({
      sceneKey: "historical_expense",
      reversed: false
    });

    const corrSnaps = await correctionAdapter.readProjectSnapshots(tx as never, "project-1");
    expect(corrSnaps).toHaveLength(1);
    const mappedRev = correctionAdapter.toOperatingFactInput(corrSnaps[0]!);
    expect(mappedRev.entryKind).toBe("reversal");
    expect(mappedRev.input.adjustsFactId).toBe("fact-1");
    expect(mappedRev.input.impacts[0]?.direction).toBe("decrease");
  });

  it("Wave 3B: writes debtor subject on unpaid/partially_paid history expense facts while omitting debtor for paid rows", async () => {
    const service = new HistoryExpenseService(
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const tx = {
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "aff-1",
          businessPartyVersionId: "aff-v1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: null
        })
      },
      projectParticipatingCompany: {
        findFirst: jest.fn().mockResolvedValue({ companyEntityId: "company-a" }),
        findMany: jest.fn().mockResolvedValue([{ companyEntityId: "company-a" }])
      },
      businessParty: {
        findFirst: jest.fn().mockResolvedValue({ id: "party-1" })
      }
    };
    const batch = { id: "batch-1", batchNo: "LSFY-20260710-001" };
    const confirmation = {
      confirmedAt: new Date("2026-07-10T00:00:00.000Z"),
      confirmedByUserId: "director-1"
    };
    const effectiveDate = new Date("2026-08-01T00:00:00.000Z");

    const buildFactInput = (
      service as unknown as {
        factInput: (
          ...args: unknown[]
        ) => Promise<{
          subjects: {
            costBearingCompany?: { kind: string; id: string };
            debtor?: { kind: string; id: string };
          };
          impacts: Array<{ impactKind: string }>;
        }>;
      }
    ).factInput.bind(service);

    const unpaidFact = await buildFactInput(
      tx,
      "project-1",
      batch,
      {
        id: "row-unpaid",
        rowNo: 1,
        occurredAt: new Date("2026-07-01T00:00:00.000Z"),
        amountCents: 100_000n,
        revision: 1,
        valuesSnapshot: {
          businessRef: "HIS-UNPAID",
          occurredAt: "2026-07-01",
          amountYuan: "1000.00",
          purpose: "未付历史费用",
          costCategoryCode: "material",
          paymentStatus: "unpaid",
          paidAmountYuan: null,
          costBearingCompanyName: "承担公司A",
          sourceDescription: "收据"
        }
      },
      confirmation,
      effectiveDate
    );
    expect(unpaidFact.impacts.some((i) => i.impactKind === "payable_increase")).toBe(true);
    expect(unpaidFact.subjects.debtor).toEqual({
      kind: "participating_company",
      id: "company-a"
    });

    const partialFact = await buildFactInput(
      tx,
      "project-1",
      batch,
      {
        id: "row-partial",
        rowNo: 2,
        occurredAt: new Date("2026-07-02T00:00:00.000Z"),
        amountCents: 100_000n,
        revision: 1,
        valuesSnapshot: {
          businessRef: "HIS-PARTIAL",
          occurredAt: "2026-07-02",
          amountYuan: "1000.00",
          purpose: "部分已付历史费用",
          costCategoryCode: "material",
          paymentStatus: "partially_paid",
          paidAmountYuan: "400.00",
          costBearingCompanyName: "承担公司A",
          sourceDescription: "收据"
        }
      },
      confirmation,
      effectiveDate
    );
    expect(partialFact.impacts.some((i) => i.impactKind === "payable_increase")).toBe(true);
    expect(partialFact.subjects.debtor).toEqual({
      kind: "participating_company",
      id: "company-a"
    });

    const paidFact = await buildFactInput(
      tx,
      "project-1",
      batch,
      {
        id: "row-paid",
        rowNo: 3,
        occurredAt: new Date("2026-07-03T00:00:00.000Z"),
        amountCents: 100_000n,
        revision: 1,
        valuesSnapshot: {
          businessRef: "HIS-PAID",
          occurredAt: "2026-07-03",
          amountYuan: "1000.00",
          purpose: "已付历史费用",
          costCategoryCode: "material",
          paymentStatus: "paid",
          paidAmountYuan: "1000.00",
          costBearingCompanyName: "承担公司A",
          sourceDescription: "发票"
        }
      },
      confirmation,
      effectiveDate
    );
    expect(paidFact.impacts.some((i) => i.impactKind === "payable_increase")).toBe(false);
    expect(paidFact.subjects.debtor).toBeUndefined();
    expect(paidFact.subjects.costBearingCompany).toEqual({
      kind: "participating_company",
      id: "company-a"
    });
  });
});
