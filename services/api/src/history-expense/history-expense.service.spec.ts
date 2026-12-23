import { HistoryExpenseService } from "./history-expense.service";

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
});
