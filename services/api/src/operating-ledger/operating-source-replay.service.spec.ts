import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import type { AppendOperatingFactInput } from "./operating-ledger.service";
import {
  OperatingSourceAdapterRegistry,
  type OperatingSourceAdapter,
  type OperatingSourceFactInput,
  type OperatingSourceSnapshot
} from "./operating-source-adapter";
import {
  missingOperatingSourceReplayService,
  OperatingSourceReplayService
} from "./operating-source-replay.service";

describe("OperatingSourceReplayService", () => {
  it("closes the adapter set and rejects duplicate or missing source types", () => {
    const adapter = createAdapter();

    expect(
      () => new OperatingSourceAdapterRegistry([adapter, adapter])
    ).toThrow("经营来源适配器重复");
    expect(() => new OperatingSourceAdapterRegistry([]).require("expense_claim"))
      .toThrow("缺少经营来源适配器");
    expect(() =>
      new OperatingSourceAdapterRegistry([], ["expense_claim"]).assertComplete()
    ).toThrow("缺少经营来源适配器");
    expect(() => new OperatingSourceAdapterRegistry([]).assertComplete()).toThrow(
      "经营来源类型目录尚未配置"
    );
  });

  it("replays a frozen formal source through the ledger transaction idempotently", async () => {
    const snapshot = sourceSnapshot();
    const adapter = createAdapter(snapshot);
    const harness = createHarness({ adapter });
    harness.ledger.replayFromSourceInTransaction
      .mockResolvedValueOnce(writeResult(true))
      .mockResolvedValueOnce(writeResult(false));

    const first = await harness.service.replaySource(
      sourceLocator(),
      "finance-user"
    );
    const repeated = await harness.service.replaySource(
      sourceLocator(),
      "finance-user"
    );

    expect(first).toEqual(writeResult(true));
    expect(repeated).toEqual(writeResult(false));
    expect(harness.ledger.assertProjectFinanceAccessInTransaction).toHaveBeenCalledTimes(2);
    expect(harness.ledger.replayFromSourceInTransaction).toHaveBeenCalledTimes(2);
    expect(harness.prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it("replays frozen corrections and reversals with their original fact reference", async () => {
    const correctionSnapshot = sourceSnapshot({
      sourceBusinessId: "correction-1",
      sourceBusinessCode: "来源更正一号",
      sourceSnapshot: { businessCode: "来源更正一号", amountCents: "1000" }
    });
    const correction = mappedFact("correction", {
      ...factInput(),
      sourceBusinessId: correctionSnapshot.sourceBusinessId,
      sourceBusinessCode: correctionSnapshot.sourceBusinessCode,
      idempotencyKey: "correction-1",
      sourceSnapshot: correctionSnapshot.sourceSnapshot,
      adjustsFactId: "original-fact"
    });
    const correctionHarness = createHarness({
      adapter: createAdapter(correctionSnapshot, correction)
    });
    correctionHarness.ledger.replayFromSourceInTransaction.mockResolvedValue(writeResult(true));

    await correctionHarness.service.replaySource(
      sourceLocator(correctionSnapshot),
      "finance-user"
    );

    expect(correctionHarness.ledger.replayFromSourceInTransaction).toHaveBeenCalledWith(
      correctionHarness.tx,
      correction.input,
      "finance-user",
      "correction"
    );

    const reversalSnapshot = sourceSnapshot({
      sourceBusinessId: "reversal-1",
      sourceBusinessCode: "来源冲销一号",
      sourceSnapshot: { businessCode: "来源冲销一号", amountCents: "1000" }
    });
    const reversal = mappedFact("reversal", {
      ...factInput(),
      sourceBusinessId: reversalSnapshot.sourceBusinessId,
      sourceBusinessCode: reversalSnapshot.sourceBusinessCode,
      idempotencyKey: "reversal-1",
      sourceSnapshot: reversalSnapshot.sourceSnapshot,
      adjustsFactId: "original-fact",
      impacts: [
        {
          ...factInput().impacts[0]!,
          amountCents: 1000n,
          direction: "decrease"
        }
      ]
    });
    const reversalHarness = createHarness({
      adapter: createAdapter(reversalSnapshot, reversal)
    });
    reversalHarness.ledger.replayFromSourceInTransaction.mockResolvedValue(writeResult(true));

    await reversalHarness.service.replaySource(
      sourceLocator(reversalSnapshot),
      "finance-user"
    );

    expect(reversalHarness.ledger.replayFromSourceInTransaction).toHaveBeenCalledWith(
      reversalHarness.tx,
      reversal.input,
      "finance-user",
      "reversal"
    );
  });

  it("rejects a frozen correction without its original fact reference", async () => {
    const snapshot = sourceSnapshot();
    const harness = createHarness({
      adapter: createAdapter(snapshot, mappedFact("correction", factInput()))
    });

    await expect(harness.service.replaySource(sourceLocator(snapshot), "finance-user")).rejects.toThrow(
      "来源更正或冲销必须引用原经营事实"
    );
    expect(harness.ledger.replayFromSourceInTransaction).not.toHaveBeenCalled();
  });

  it("checks project finance permission before reading any source state", async () => {
    const adapter = createAdapter();
    const harness = createHarness({ adapter });
    harness.ledger.assertProjectFinanceAccessInTransaction.mockRejectedValue(
      new ForbiddenException("只有当前项目财务人员可以登记经营事实")
    );

    await expect(
      harness.service.replaySource(sourceLocator(), "project-manager")
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(adapter.readSourceSnapshot).not.toHaveBeenCalled();
    expect(harness.ledger.replayFromSourceInTransaction).not.toHaveBeenCalled();
  });

  it("appends a source-domain confirmation in the same transaction only when the ledger is enabled", async () => {
    const adapter = createAdapter();
    const harness = createHarness({ adapter });
    harness.tx.project.findUnique.mockResolvedValueOnce({
      operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
    });
    harness.ledger.appendConfirmedSourceInTransaction.mockResolvedValue(
      writeResult(true)
    );

    await expect(
      harness.service.appendConfirmedSourceIfEnabledInTransaction(
        harness.tx as never,
        sourceLocator(),
        "contract-director"
      )
    ).resolves.toEqual(writeResult(true));
    expect(adapter.readSourceSnapshot).toHaveBeenCalledWith(
      harness.tx,
      sourceLocator()
    );
    expect(harness.ledger.appendConfirmedSourceInTransaction).toHaveBeenCalledWith(
      harness.tx,
      factInput(),
      "contract-director"
    );

    harness.tx.project.findUnique.mockResolvedValueOnce({
      operatingLedgerEffectiveDate: null
    });
    await expect(
      harness.service.appendConfirmedSourceIfEnabledInTransaction(
        harness.tx as never,
        sourceLocator(),
        "contract-director"
      )
    ).resolves.toBeNull();
    expect(adapter.readSourceSnapshot).toHaveBeenCalledTimes(1);
  });

  it("allows only an employee-loan repayment reversal from the business confirmation entry point", async () => {
    const snapshot = sourceSnapshot({ sourceType: "employee_project_loan_entry" });
    const adapter = createAdapter(
      snapshot,
      mappedFact("reversal", {
        ...factInput(),
        sourceType: snapshot.sourceType,
        adjustsFactId: "original-fact"
      })
    );
    const harness = createHarness({ adapter });
    harness.tx.project.findUnique.mockResolvedValue({
      operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
    });

    harness.ledger.appendConfirmedEmployeeLoanReversalInTransaction.mockResolvedValue(
      writeResult(true)
    );

    await expect(
      harness.service.appendConfirmedSourceIfEnabledInTransaction(
        harness.tx as never,
        sourceLocator(snapshot),
        "contract-director"
      )
    ).resolves.toEqual(writeResult(true));
    expect(harness.ledger.appendConfirmedEmployeeLoanReversalInTransaction).toHaveBeenCalledWith(
      harness.tx,
      expect.objectContaining({ adjustsFactId: "original-fact" }),
      "contract-director"
    );
    expect(harness.ledger.appendConfirmedSourceInTransaction).not.toHaveBeenCalled();
  });

  it("materializes a confirmed reclassification of an unreconciled difference without requiring the original to be in the ledger", async () => {
    const reclassificationSourceSnapshot = {
      entryKind: "reclassification",
      factType: "affiliate_deduction",
      adjustsFactId: "difference-1"
    };
    const snapshot = sourceSnapshot({
      sourceType: "project_upstream_fund_fact",
      sourceBusinessId: "reclassification-1",
      sourceBusinessCode: "到账差额重分类一号",
      sourceSnapshot: reclassificationSourceSnapshot
    });
    const input = {
      ...factInput(),
      sourceType: snapshot.sourceType,
      sourceBusinessId: snapshot.sourceBusinessId,
      sourceBusinessCode: snapshot.sourceBusinessCode,
      idempotencyKey: snapshot.sourceBusinessId,
      adjustsFactId: "difference-1",
      sourceSnapshot: reclassificationSourceSnapshot
    };
    const harness = createHarness({
      adapter: createAdapter(snapshot, mappedFact("correction", input))
    });
    harness.tx.project.findUnique.mockResolvedValue({
      operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
    });
    const originalDifference = { id: "difference-1" };
    (harness.tx as typeof harness.tx & {
      projectUpstreamFundFact: { findFirst: jest.Mock };
      operatingFact: { findUnique: jest.Mock };
    }).projectUpstreamFundFact = {
      findFirst: jest.fn().mockResolvedValue(originalDifference)
    };
    (harness.tx as typeof harness.tx & {
      operatingFact: { findUnique: jest.Mock };
    }).operatingFact = {
      findUnique: jest.fn().mockResolvedValue(null)
    };
    harness.ledger.appendConfirmedSourceInTransaction.mockResolvedValue(
      writeResult(true)
    );

    await expect(
      harness.service.appendConfirmedSourceIfEnabledInTransaction(
        harness.tx as never,
        sourceLocator(snapshot),
        "finance-director"
      )
    ).resolves.toEqual(writeResult(true));
    expect(
      (harness.tx as typeof harness.tx & {
        projectUpstreamFundFact: { findFirst: jest.Mock };
      }).projectUpstreamFundFact.findFirst
    ).toHaveBeenCalledWith({
      where: {
        id: "difference-1",
        projectId: "project-1",
        factType: "unreconciled_receipt_difference",
        status: "pending_reconciliation"
      },
      select: { id: true }
    });
    expect(harness.ledger.appendConfirmedSourceInTransaction).toHaveBeenCalledWith(
      harness.tx,
      expect.objectContaining({
        sourceBusinessId: "reclassification-1",
        adjustsFactId: undefined,
        sourceSnapshot: expect.objectContaining({
          entryKind: "reclassification",
          adjustsFactId: "difference-1"
        })
      }),
      "finance-director"
    );
  });

  it("continues to reject every other correction or reversal from the business confirmation entry point", async () => {
    const adapter = createAdapter(
      sourceSnapshot(),
      mappedFact("correction", { ...factInput(), adjustsFactId: "original-fact" })
    );
    const harness = createHarness({ adapter });
    harness.tx.project.findUnique.mockResolvedValue({
      operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
    });

    await expect(
      harness.service.appendConfirmedSourceIfEnabledInTransaction(
        harness.tx as never,
        sourceLocator(),
        "contract-director"
      )
    ).rejects.toThrow("正式业务来源写入只接受原始经营事实");
    expect(
      harness.ledger.appendConfirmedEmployeeLoanReversalInTransaction
    ).not.toHaveBeenCalled();
    expect(harness.ledger.appendConfirmedSourceInTransaction).not.toHaveBeenCalled();
  });

  it("fails closed when an enabled project is missing the source projection service", async () => {
    const harness = createHarness();
    harness.tx.project.findUnique.mockResolvedValue({
      operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
    });

    await expect(
      missingOperatingSourceReplayService().appendConfirmedSourceIfEnabledInTransaction(
        harness.tx as never,
        sourceLocator(),
        "finance-user"
      )
    ).rejects.toThrow("经营账来源投影服务未注入");
  });

  it("fails before opening a transaction when the requested adapter is missing", async () => {
    const harness = createHarness();

    await expect(
      harness.service.replaySource(sourceLocator(), "finance-user")
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(harness.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects a non-formal snapshot or an adapter that changes source coordinates", async () => {
    const draft = {
      ...sourceSnapshot(),
      status: "draft"
    } as unknown as OperatingSourceSnapshot;
    const draftHarness = createHarness({ adapter: createAdapter(draft) });
    await expect(
      draftHarness.service.replaySource(sourceLocator(), "finance-user")
    ).rejects.toThrow("只有正式来源快照可以重放");

    const changedCoordinateAdapter = createAdapter(
      sourceSnapshot(),
      mappedFact("original", {
        ...factInput(),
        sourceBusinessId: "other-source"
      })
    );
    const changedHarness = createHarness({ adapter: changedCoordinateAdapter });
    await expect(
      changedHarness.service.replaySource(sourceLocator(), "finance-user")
    ).rejects.toThrow("来源坐标不一致");
  });

  it("compares a project in a database read-only transaction without appending facts", async () => {
    const harness = createHarness({ adapter: createAdapter() });

    const report = await harness.service.compareProject(
      "project-1",
      "finance-user"
    );

    expect(harness.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(harness.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
    expect(harness.ledger.readFactsInTransaction).toHaveBeenCalledWith(
      harness.tx,
      "project-1",
      "finance-user"
    );
    expect(harness.ledger.replayFromSourceInTransaction).not.toHaveBeenCalled();
    expect(report.summary).toEqual({
      expectedFacts: 1,
      actualFacts: 0,
      expectedImpacts: 1,
      actualImpacts: 0,
      differenceCount: 1
    });
    expect(report.differences[0]).toEqual(
      expect.objectContaining({
        sourceType: "pol04_test_source",
        sourceBusinessId: "source-1",
        sourceBusinessCode: "来源业务一号",
        message: expect.stringContaining("缺少经营事实")
      })
    );
  });

  it("fails closed when stored facts contain a source type outside the registry", async () => {
    const harness = createHarness({
      requiredSourceTypes: ["pol04_test_source"],
      actualFacts: [
        {
          sourceType: "unregistered_source",
          sourceBusinessId: "unknown-1",
          sourceBusinessCode: "未知来源一号",
          impacts: []
        }
      ]
    });

    await expect(
      harness.service.compareProject("project-1", "finance-user")
    ).rejects.toThrow("缺少经营来源适配器");
  });

  it("fails closed before comparing when the required source catalog is absent", async () => {
    const harness = createHarness();

    await expect(
      harness.service.compareProject("project-1", "finance-user")
    ).rejects.toThrow("经营来源类型目录尚未配置");
    expect(harness.prisma.$transaction).not.toHaveBeenCalled();
  });

  describe("compareProject Pre-Wave-3A / 历史只读快照格式演进兼容与真实差异红线", () => {
    it("Pre-Wave-3A simple-opening-paid（settlement_payable_offset 零预付）缺 normalPaidCents/advancePaidCents 归零一致", async () => {
      const expected = simpleOpeningPaidFactInput({
        takeoverId: "tk-normal-1",
        mode: "settlement_payable_offset",
        normalPaidCents: 500_000n,
        advancePaidCents: 0n
      });
      const legacySnapshot = omitKeys(expected.sourceSnapshot, [
        "normalPaidCents",
        "advancePaidCents"
      ]);
      const actual = storedFactFromInput(expected, {
        sourceSnapshot: legacySnapshot
      });

      const report = await runCompareCase(expected, [actual]);
      expect(report.consistent).toBe(true);
      expect(report.summary.differenceCount).toBe(0);
      expect(report.differences).toEqual([]);
    });

    it("Pre-Wave-3A 3 份超结算合同（amountCents=结算核销额，同快照 totalHistoricalPaidCents 精确吻合且 payable_decrease 一致）归零一致", async () => {
      const expected = simpleOpeningPaidFactInput({
        takeoverId: "tk-overpay-1",
        mode: "settlement_payable_offset",
        normalPaidCents: 104_005_985n,
        advancePaidCents: 5_274_015n
      });
      const legacySnapshot = {
        ...omitKeys(expected.sourceSnapshot, ["normalPaidCents", "advancePaidCents"]),
        amountCents: "104005985"
      };
      const actual = storedFactFromInput(expected, {
        amountCents: 104_005_985n,
        sourceSnapshot: legacySnapshot
      });

      const report = await runCompareCase(expected, [actual]);
      expect(report.consistent).toBe(true);
      expect(report.summary.differenceCount).toBe(0);
      expect(report.differences).toEqual([]);
    });

    it("Pre-Wave-3A generic_historical_cost 与 upward_receivable_offset 缺拆分键但金额严格一致时归零，差 1 分必报差异", async () => {
      for (const mode of ["generic_historical_cost", "upward_receivable_offset"] as const) {
        const expected = simpleOpeningPaidFactInput({
          takeoverId: `tk-${mode}`,
          mode,
          normalPaidCents: 800_000n,
          advancePaidCents: mode === "generic_historical_cost" ? 200_000n : 0n
        });
        const legacySnapshot = omitKeys(expected.sourceSnapshot, [
          "normalPaidCents",
          "advancePaidCents"
        ]);
        const matchingActual = storedFactFromInput(expected, {
          sourceSnapshot: legacySnapshot
        });
        const okReport = await runCompareCase(expected, [matchingActual]);
        expect(okReport.consistent).toBe(true);

        const offByOneActual = storedFactFromInput(expected, {
          amountCents: expected.amountCents - 1n,
          sourceSnapshot: {
            ...legacySnapshot,
            amountCents: (expected.amountCents - 1n).toString()
          }
        });
        const diffReport = await runCompareCase(expected, [offByOneActual]);
        expect(diffReport.consistent).toBe(false);
        expect(diffReport.differences.map((item) => item.field)).toEqual(
          expect.arrayContaining(["金额（元）", "来源冻结快照"])
        );
      }
    });

    it("红线：Pre-Wave-3A 超结算合同金额差 1 分、totalHistoricalPaidCents 不等、impact 异常或新写入带错拆分键时必报差异", async () => {
      const expected = simpleOpeningPaidFactInput({
        takeoverId: "tk-overpay-strict",
        mode: "settlement_payable_offset",
        normalPaidCents: 62_590_000n,
        advancePaidCents: 19_162_500n
      });
      const baseLegacySnapshot = {
        ...omitKeys(expected.sourceSnapshot, ["normalPaidCents", "advancePaidCents"]),
        amountCents: "62590000"
      };

      // 1. actual.amountCents 差 1 分
      const badFactAmount = storedFactFromInput(expected, {
        amountCents: 62_589_999n,
        sourceSnapshot: baseLegacySnapshot
      });
      const r1 = await runCompareCase(expected, [badFactAmount]);
      expect(r1.consistent).toBe(false);
      expect(r1.differences.map((d) => d.field)).toContain("金额（元）");

      // 2. 快照内 totalHistoricalPaidCents 差 1 分
      const badTotal = storedFactFromInput(expected, {
        amountCents: 62_590_000n,
        sourceSnapshot: {
          ...baseLegacySnapshot,
          totalHistoricalPaidCents: "81752499"
        }
      });
      const r2 = await runCompareCase(expected, [badTotal]);
      expect(r2.consistent).toBe(false);
      expect(r2.differences.map((d) => d.field)).toEqual(
        expect.arrayContaining(["金额（元）", "来源冻结快照"])
      );

      // 3. impact 金额差 1 分或 impactKind 错位
      const badImpact = storedFactFromInput(expected, {
        amountCents: 62_590_000n,
        sourceSnapshot: baseLegacySnapshot,
        impacts: [
          {
            ...storedImpactFromInput(expected.impacts[0]!),
            amountCents: 62_589_999n
          }
        ]
      });
      const r3 = await runCompareCase(expected, [badImpact]);
      expect(r3.consistent).toBe(false);
      expect(r3.differences.some((d) => d.kind === "impact_mismatch")).toBe(true);
      expect(r3.differences.some((d) => d.kind === "fact_mismatch" && d.field === "金额（元）")).toBe(true);

      // 4. 新写入（已带 normalPaidCents）却有错误 amountCents，绝不按 Pre-Wave-3A 放过
      const badPostWave3A = storedFactFromInput(expected, {
        amountCents: 62_590_000n,
        sourceSnapshot: {
          ...expected.sourceSnapshot,
          amountCents: "62590000"
        }
      });
      const r4 = await runCompareCase(expected, [badPostWave3A]);
      expect(r4.consistent).toBe(false);
      expect(r4.differences.map((d) => d.field)).toEqual(
        expect.arrayContaining(["金额（元）", "来源冻结快照"])
      );

      // 5. 债务主体错位必报差异
      const badDebtor = storedFactFromInput(expected, {
        amountCents: 62_590_000n,
        sourceSnapshot: baseLegacySnapshot,
        debtorSubjectId: "company-wrong"
      });
      const r5 = await runCompareCase(expected, [badDebtor]);
      expect(r5.consistent).toBe(false);
      expect(r5.differences.map((d) => d.field)).toContain("债务主体");
    });

    it("红线：零结算纯预付（advance_opening_paid）在重放前必须继续报 missing_fact", async () => {
      const expected = simpleOpeningPaidFactInput({
        takeoverId: "tk-pure-advance-1",
        mode: "advance_opening_paid",
        normalPaidCents: 0n,
        advancePaidCents: 10_200_000n
      });

      const report = await runCompareCase(expected, []);
      expect(report.consistent).toBe(false);
      expect(report.summary.expectedFacts).toBe(1);
      expect(report.summary.actualFacts).toBe(0);
      expect(report.differences).toEqual([
        expect.objectContaining({
          kind: "missing_fact",
          sourceType: "contract_takeover_historical_payment",
          sourceBusinessId: "simple-opening-paid:tk-pure-advance-1"
        })
      ]);
    });

    it("Pre-Wave-3B expense_claim_payment_execution（BX-20261216-001 显式项目承担）缺新增可选键归零，debtor 错位必报差异", async () => {
      const expected = expenseClaimPaymentFactInput({
        companyEntityId: "company-shushun",
        costBearingCompanyEntityId: null
      });
      const legacySnapshot = omitKeys(expected.sourceSnapshot, [
        "companyEntityId",
        "costBearingCompanyEntityId"
      ]);

      // 正例：#1033 后 debtor 均为 null，仅旧快照缺 Wave 3B 新增两可选键 -> 0 差异
      const actualClean = storedFactFromInput(expected, {
        sourceSnapshot: legacySnapshot
      });
      const okReport = await runCompareCase(expected, [actualClean]);
      expect(okReport.consistent).toBe(true);
      expect(okReport.differences).toEqual([]);

      // 反例 1：实际 debtor 错位为公司 -> 必报债务主体 + 来源冻结快照差异
      const actualWrongDebtor = storedFactFromInput(expected, {
        sourceSnapshot: legacySnapshot,
        debtorSubjectKind: "participating_company",
        debtorSubjectId: "company-shushun"
      });
      const badDebtorReport = await runCompareCase(expected, [actualWrongDebtor]);
      expect(badDebtorReport.consistent).toBe(false);
      expect(badDebtorReport.differences.map((d) => d.field)).toEqual(
        expect.arrayContaining(["债务主体类型", "债务主体", "来源冻结快照"])
      );

      // 反例 2：旧快照已有错误的 companyEntityId（非缺失键）-> 绝不覆盖，必报来源冻结快照差异
      const actualWrongSnapCompany = storedFactFromInput(expected, {
        sourceSnapshot: {
          ...legacySnapshot,
          companyEntityId: "company-tampered"
        }
      });
      const badSnapReport = await runCompareCase(expected, [actualWrongSnapCompany]);
      expect(badSnapReport.consistent).toBe(false);
      expect(badSnapReport.differences.map((d) => d.field)).toContain("来源冻结快照");

      // 正例 2：公共现金实付（originalDebtorCompanyId=null，未显式设 costBearingCompanySpecified）缺 companyEntityId 且 debtor=null -> 归零
      const expectedPublicCash = {
        ...expected,
        sourceSnapshot: {
          ...omitKeys(expected.sourceSnapshot, ["costBearingCompanyEntityId"]),
          registeredFunding: {
            id: "rf-cash-1",
            actualPayerCompanyId: null,
            actualPayerName: "公共现金",
            originalDebtorCompanyId: null
          }
        }
      };
      const actualPublicCash = storedFactFromInput(expectedPublicCash, {
        sourceSnapshot: omitKeys(expectedPublicCash.sourceSnapshot, ["companyEntityId"])
      });
      const publicCashReport = await runCompareCase(expectedPublicCash, [actualPublicCash]);
      expect(publicCashReport.consistent).toBe(true);
    });

    it("旧 contract_version 缺 numericProtocolVersion/空值可选键时精准归一，协议版本/金额/非空键不符必报差异", async () => {
      // 1. V1 合同：旧快照缺 numericProtocolVersion（默认 1）与空值可选键（supersedesVersionId/priorAmount/sourceAmountStatus）-> 归零
      const expectedV1 = contractVersionFactInputV1();
      const actualV1 = storedFactFromInput(expectedV1, {
        numericProtocolVersion: 1,
        sourceSnapshot: omitKeys(expectedV1.sourceSnapshot, [
          "numericProtocolVersion",
          "supersedesVersionId",
          "priorAmount",
          "sourceAmountStatus"
        ])
      });
      const v1Ok = await runCompareCase(expectedV1, [actualV1]);
      expect(v1Ok.consistent).toBe(true);
      expect(v1Ok.differences).toEqual([]);

      // 2. V2 合同：金额严格一致且缺 numericProtocolVersion / numericFacts -> 归零；amountYuan 差 0.0001 或协议版本不同必报差异
      const expectedV2 = contractVersionFactInputV2("1200.5000");
      const actualV2Ok = storedFactFromInput(expectedV2, {
        numericProtocolVersion: 2,
        amountCents: null,
        amountYuan: new Prisma.Decimal("1200.5000"),
        sourceSnapshot: omitKeys(expectedV2.sourceSnapshot, [
          "numericProtocolVersion",
          "numericFacts",
          "priorAmount",
          "supersedesVersionId"
        ])
      });
      const v2Ok = await runCompareCase(expectedV2, [actualV2Ok]);
      expect(v2Ok.consistent).toBe(true);

      const actualV2BadAmount = storedFactFromInput(expectedV2, {
        numericProtocolVersion: 2,
        amountCents: null,
        amountYuan: new Prisma.Decimal("1200.5001"),
        sourceSnapshot: omitKeys(expectedV2.sourceSnapshot, [
          "numericProtocolVersion",
          "numericFacts"
        ])
      });
      const v2BadAmount = await runCompareCase(expectedV2, [actualV2BadAmount]);
      expect(v2BadAmount.consistent).toBe(false);
      expect(v2BadAmount.differences.map((d) => d.field)).toContain("来源冻结快照");

      // 3. 协议版本 1 vs 2 不一致必报差异
      const actualV1AgainstV2 = storedFactFromInput(expectedV2, {
        numericProtocolVersion: 1,
        amountCents: 120_050n,
        amountYuan: null,
        sourceSnapshot: omitKeys(expectedV2.sourceSnapshot, [
          "numericProtocolVersion",
          "numericFacts"
        ])
      });
      const protoMismatch = await runCompareCase(expectedV2, [actualV1AgainstV2]);
      expect(protoMismatch.consistent).toBe(false);
      expect(protoMismatch.differences.map((d) => d.field)).toEqual(
        expect.arrayContaining(["金额（元）", "来源冻结快照"])
      );

      // 4. 非空 supersedesVersionId 缺失绝不放过
      const expectedWithPredecessor = {
        ...expectedV1,
        sourceSnapshot: {
          ...expectedV1.sourceSnapshot,
          supersedesVersionId: "cv-prev-1"
        }
      };
      const actualMissingNonNull = storedFactFromInput(expectedWithPredecessor, {
        sourceSnapshot: omitKeys(expectedWithPredecessor.sourceSnapshot, [
          "supersedesVersionId"
        ])
      });
      const nonNullReport = await runCompareCase(expectedWithPredecessor, [
        actualMissingNonNull
      ]);
      expect(nonNullReport.consistent).toBe(false);
      expect(nonNullReport.differences.map((d) => d.field)).toContain("来源冻结快照");
    });
  });
});

function omitKeys(
  record: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  const drop = new Set(keys);
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => !drop.has(key))
  );
}

async function runCompareCase(
  expectedInput: AppendOperatingFactInput,
  actualFacts: unknown[]
) {
  const snapshot: OperatingSourceSnapshot = {
    projectId: expectedInput.projectId,
    sourceType: expectedInput.sourceType,
    sourceBusinessId: expectedInput.sourceBusinessId,
    sourceBusinessCode: expectedInput.sourceBusinessCode,
    sourceVersion: expectedInput.sourceVersion,
    status: "confirmed",
    sourceSnapshot: expectedInput.sourceSnapshot
  };
  const adapter = createAdapter(snapshot, {
    entryKind: "original",
    input: expectedInput
  });
  const harness = createHarness({
    adapter,
    actualFacts
  });
  harness.ledger.materializeSourceForComparisonInTransaction.mockResolvedValue({
    input: expectedInput,
    entryKind: "original",
    operatingLedgerEffectiveDateSnapshot: new Date("2026-10-16T00:00:00.000Z"),
    subjectSnapshot: {},
    impactSnapshots: new Map(
      expectedInput.impacts.map((impact) => [
        impact.sourceImpactKey,
        impact.impactSnapshot ?? {}
      ])
    )
  });
  return harness.service.compareProject(expectedInput.projectId, "finance-user");
}

function storedImpactFromInput(impact: AppendOperatingFactInput["impacts"][number]) {
  return {
    id: `impact-${impact.sourceImpactKey}`,
    factId: "fact-1",
    projectId: "project-1",
    idempotencyKey: impact.idempotencyKey,
    sourceImpactKey: impact.sourceImpactKey,
    impactKind: impact.impactKind,
    amountCents: impact.amountCents,
    numericProtocolVersion: impact.numericProtocolVersion ?? 1,
    amountYuan:
      impact.numericProtocolVersion === 2 && impact.amountYuan !== null
        ? new Prisma.Decimal(impact.amountYuan)
        : null,
    direction: impact.direction,
    subjectRole: impact.subjectRole ?? null,
    subjectKind: impact.subject?.kind ?? null,
    subjectId: impact.subject?.id ?? null,
    costCategoryCode: impact.costCategoryCode ?? null,
    fundPurpose: impact.fundPurpose ?? null,
    description: impact.description ?? null,
    impactSnapshot: impact.impactSnapshot ?? {}
  };
}

function storedFactFromInput(
  input: AppendOperatingFactInput,
  overrides: Record<string, unknown> = {}
) {
  return {
    id: "fact-1",
    projectId: input.projectId,
    sourceType: input.sourceType,
    sourceBusinessId: input.sourceBusinessId,
    sourceBusinessCode: input.sourceBusinessCode,
    sourceVersion: input.sourceVersion,
    occurredAt: input.occurredAt,
    confirmedAt: input.confirmedAt,
    confirmedByUserId: input.confirmedByUserId,
    factKind: input.factKind,
    operatingLevel: input.operatingLevel,
    evidenceLevel: input.evidenceLevel,
    amountCents: input.amountCents,
    numericProtocolVersion: input.numericProtocolVersion ?? 1,
    amountYuan:
      input.numericProtocolVersion === 2 && input.amountYuan !== null
        ? new Prisma.Decimal(input.amountYuan)
        : null,
    currencyCode: input.currencyCode,
    direction: input.direction,
    isBeforeOperatingLedgerEffectiveDate: input.isBeforeOperatingLedgerEffectiveDate,
    affiliateAssignmentId: input.affiliateAssignmentId,
    affiliateBusinessPartyVersionId: input.affiliateBusinessPartyVersionId,
    affiliateNameSnapshot: input.affiliateNameSnapshot,
    affiliateCreditCodeSnapshot: input.affiliateCreditCodeSnapshot ?? null,
    historicalTakeoverBatchId: input.historicalTakeoverBatchId ?? null,
    idempotencyKey: input.idempotencyKey,
    entryKind: "original",
    adjustsFactId: null,
    status: "confirmed",
    sourceSnapshot: input.sourceSnapshot,
    basisSnapshot: input.basisSnapshot ?? null,
    operatingLedgerEffectiveDateSnapshot: new Date("2026-10-16T00:00:00.000Z"),
    subjectSnapshot: {},
    debtorSubjectKind: input.subjects.debtor?.kind ?? null,
    debtorSubjectId: input.subjects.debtor?.id ?? null,
    creditorSubjectKind: input.subjects.creditor?.kind ?? null,
    creditorSubjectId: input.subjects.creditor?.id ?? null,
    approvedPayerSubjectKind: input.subjects.approvedPayer?.kind ?? null,
    approvedPayerSubjectId: input.subjects.approvedPayer?.id ?? null,
    actualPayerSubjectKind: input.subjects.actualPayer?.kind ?? null,
    actualPayerSubjectId: input.subjects.actualPayer?.id ?? null,
    payeeSubjectKind: input.subjects.payee?.kind ?? null,
    payeeSubjectId: input.subjects.payee?.id ?? null,
    costBearingCompanySubjectKind: input.subjects.costBearingCompany?.kind ?? null,
    costBearingCompanySubjectId: input.subjects.costBearingCompany?.id ?? null,
    impacts: input.impacts.map((impact) => storedImpactFromInput(impact)),
    ...overrides
  };
}

function simpleOpeningPaidFactInput(options: {
  takeoverId: string;
  mode:
    | "settlement_payable_offset"
    | "advance_opening_paid"
    | "generic_historical_cost"
    | "upward_receivable_offset";
  normalPaidCents: bigint;
  advancePaidCents: bigint;
}) {
  const totalPaidCents = options.normalPaidCents + options.advancePaidCents;
  const bookingAmountCents =
    options.mode === "upward_receivable_offset"
      ? options.normalPaidCents
      : options.mode === "advance_opening_paid"
        ? options.advancePaidCents
        : totalPaidCents;
  const sourceBusinessId = `simple-opening-paid:${options.takeoverId}`;
  const approvedPayer = {
    kind: "participating_company" as const,
    id: "company-1"
  };
  const payee =
    options.mode === "upward_receivable_offset"
      ? { kind: "participating_company" as const, id: "company-1" }
      : { kind: "downstream_counterparty" as const, id: "party-b-1" };
  const impacts: Extract<AppendOperatingFactInput, { amountCents: bigint }>["impacts"] =
    options.mode === "settlement_payable_offset"
      ? [
          {
            idempotencyKey: `contract_takeover_historical_payment:${sourceBusinessId}:payable:settle-1`,
            sourceImpactKey: "payable:settle-1",
            impactKind: "payable_decrease",
            amountCents: options.normalPaidCents,
            direction: "decrease",
            subjectRole: "payee",
            subject: payee,
            description: "历史合同接管期初已付核销期初应付，不扣减当前项目可用资金"
          }
        ]
      : options.mode === "advance_opening_paid"
        ? [
            {
              idempotencyKey: `contract_takeover_historical_payment:${sourceBusinessId}:advance_opening_paid`,
              sourceImpactKey: "advance_opening_paid_notice",
              impactKind: "evidence_gap_notice",
              amountCents: options.advancePaidCents,
              direction: "notice",
              subjectRole: "payee",
              subject: payee,
              description: "历史合同接管超结算期初预付款"
            }
          ]
        : options.mode === "generic_historical_cost"
          ? [
              {
                idempotencyKey: `contract_takeover_historical_payment:${sourceBusinessId}:confirmed_cost`,
                sourceImpactKey: "confirmed_cost",
                impactKind: "confirmed_cost",
                amountCents: bookingAmountCents,
                direction: "increase",
                subjectRole: "debtor",
                subject: approvedPayer,
                costCategoryCode: "other_project_cost",
                description: "通用类历史合同接管期初已付确认历史经营成本"
              }
            ]
          : [
              {
                idempotencyKey: `contract_takeover_historical_payment:${sourceBusinessId}:receivable:settle-1`,
                sourceImpactKey: "receivable:settle-1",
                impactKind: "receivable_decrease",
                amountCents: bookingAmountCents,
                direction: "decrease",
                subjectRole: "creditor",
                subject: payee,
                description: "对上历史期初已收核销期初内部应收"
              }
            ];
  return {
    ...factInput(),
    sourceType: "contract_takeover_historical_payment",
    sourceBusinessId,
    sourceBusinessCode: `HT-${options.takeoverId}/历史期初已付`,
    idempotencyKey: `contract_takeover_historical_payment:${sourceBusinessId}`,
    factKind:
      options.mode === "generic_historical_cost"
        ? ("expense" as const)
        : options.mode === "upward_receivable_offset"
          ? ("fund_movement" as const)
          : ("downstream_payment" as const),
    operatingLevel:
      options.mode === "upward_receivable_offset"
        ? ("participating_company" as const)
        : ("project" as const),
    amountCents: bookingAmountCents,
    direction:
      options.mode === "generic_historical_cost"
        ? ("neutral" as const)
        : options.mode === "upward_receivable_offset"
          ? ("inflow" as const)
          : ("outflow" as const),
    sourceSnapshot: {
      formalStatus: "confirmed",
      simpleOpeningPaidMode: options.mode,
      takeoverId: options.takeoverId,
      contractId: "contract-1",
      contractVersionId: "cv-1",
      amountCents: bookingAmountCents.toString(),
      normalPaidCents: options.normalPaidCents.toString(),
      advancePaidCents: options.advancePaidCents.toString(),
      totalHistoricalPaidCents: totalPaidCents.toString(),
      historicalAdvancePaidCents: options.advancePaidCents.toString(),
      historicalInitialSettlementId:
        options.mode === "advance_opening_paid" ? null : "settle-1",
      payeeVersionId: "party-b-1"
    },
    subjects:
      options.mode === "generic_historical_cost"
        ? {
            debtor: approvedPayer,
            costBearingCompany: approvedPayer,
            creditor: payee
          }
        : options.mode === "upward_receivable_offset"
          ? {
              debtor: approvedPayer,
              approvedPayer,
              actualPayer: approvedPayer,
              payee,
              creditor: payee
            }
          : {
              debtor: approvedPayer,
              approvedPayer,
              actualPayer: approvedPayer,
              payee
            },
    impacts
  };
}

function expenseClaimPaymentFactInput(options: {
  companyEntityId: string | null;
  costBearingCompanyEntityId: string | null;
}) {
  return {
    ...factInput(),
    sourceType: "expense_claim_payment_execution",
    sourceBusinessId: "exec-bx-1",
    sourceBusinessCode: "BX-20261216-001/实付/exec-bx-1",
    idempotencyKey: "expense_claim_payment_execution:exec-bx-1",
    factKind: "downstream_payment" as const,
    amountCents: 2_159_297n,
    direction: "outflow" as const,
    sourceSnapshot: {
      formalStatus: "confirmed",
      expenseClaimId: "claim-1",
      claimType: "reimbursement",
      registeredFunding: {
        id: "rf-1",
        actualPayerCompanyId: "company-shushun",
        actualPayerName: "云南署舜",
        originalDebtorCompanyId: "company-shushun"
      },
      companyEntityId: options.companyEntityId,
      costBearingCompanyEntityId: options.costBearingCompanyEntityId,
      amountCents: "2159297",
      voucherFileId: "file-1"
    },
    subjects: {
      actualPayer: { kind: "participating_company" as const, id: "company-shushun" },
      payee: { kind: "employee" as const, id: "emp-1" }
    },
    impacts: [
      {
        idempotencyKey: "expense_claim_payment_execution:exec-bx-1:payable",
        sourceImpactKey: "payable:claim-1",
        impactKind: "payable_decrease" as const,
        amountCents: 2_159_297n,
        direction: "decrease" as const,
        subjectRole: "payee" as const,
        subject: { kind: "employee" as const, id: "emp-1" }
      }
    ]
  };
}

function contractVersionFactInputV1() {
  return {
    ...factInput(),
    sourceType: "contract_version",
    sourceBusinessId: "cv-legacy-1",
    sourceBusinessCode: "HT-LEGACY-001",
    idempotencyKey: "contract_version:cv-legacy-1",
    factKind: "downstream_contract" as const,
    amountCents: 100_000n,
    direction: "neutral" as const,
    sourceSnapshot: {
      contractId: "contract-legacy-1",
      contractVersionId: "cv-legacy-1",
      contractRelationship: "inside",
      numericProtocolVersion: 1,
      amountCents: "100000",
      commitmentDeltaCents: "100000",
      supersedesVersionId: null,
      priorAmount: null,
      sourceAmountStatus: null
    },
    subjects: {
      debtor: { kind: "participating_company" as const, id: "company-1" },
      creditor: { kind: "downstream_counterparty" as const, id: "party-b-1" }
    },
    impacts: [
      {
        idempotencyKey: "contract_version:cv-legacy-1:commitment",
        sourceImpactKey: "contract_commitment_reference",
        impactKind: "contract_commitment_reference" as const,
        amountCents: 100_000n,
        direction: "increase" as const,
        subjectRole: "debtor" as const,
        subject: { kind: "participating_company" as const, id: "company-1" }
      }
    ]
  };
}

function contractVersionFactInputV2(amountYuan: string): AppendOperatingFactInput {
  return {
    projectId: "project-1",
    sourceType: "contract_version",
    sourceBusinessId: "cv-v2-1",
    sourceBusinessCode: "HT-V2-001",
    sourceVersion: 1,
    idempotencyKey: "contract_version:cv-v2-1",
    occurredAt: new Date("2026-12-10T00:00:00.000Z"),
    confirmedAt: new Date("2026-12-10T01:00:00.000Z"),
    confirmedByUserId: "finance-user",
    factKind: "downstream_contract",
    operatingLevel: "project",
    evidenceLevel: "A",
    numericProtocolVersion: 2,
    amountCents: null,
    amountYuan,
    currencyCode: "CNY",
    direction: "neutral",
    isBeforeOperatingLedgerEffectiveDate: false,
    affiliateAssignmentId: "assignment-1",
    affiliateBusinessPartyVersionId: "affiliate-version-1",
    affiliateNameSnapshot: "施工企业",
    sourceSnapshot: {
      contractId: "contract-v2-1",
      contractVersionId: "cv-v2-1",
      contractRelationship: "inside",
      numericProtocolVersion: 2,
      amountYuan,
      commitmentDeltaYuan: amountYuan,
      priorAmount: null,
      supersedesVersionId: null,
      numericFacts: {
        protocolVersion: 2,
        amountState: "known",
        amountYuan
      }
    },
    subjects: {
      debtor: { kind: "participating_company", id: "company-1" },
      creditor: { kind: "downstream_counterparty", id: "party-b-1" }
    },
    impacts: [
      {
        idempotencyKey: "contract_version:cv-v2-1:commitment",
        sourceImpactKey: "contract_commitment_reference",
        impactKind: "contract_commitment_reference",
        numericProtocolVersion: 2,
        amountCents: null,
        amountYuan,
        direction: "increase",
        subjectRole: "debtor",
        subject: { kind: "participating_company", id: "company-1" },
        impactSnapshot: {
          numericFacts: {
            protocolVersion: 2,
            amountState: "known",
            amountYuan
          }
        }
      }
    ]
  };
}

function createHarness(options: {
  adapter?: OperatingSourceAdapter;
  actualFacts?: unknown[];
  requiredSourceTypes?: string[];
} = {}) {
  const tx = {
    $executeRaw: jest.fn(),
    project: { findUnique: jest.fn() }
  };
  const prisma = {
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
      callback(tx)
    )
  };
  const ledger = {
    assertProjectFinanceAccessInTransaction: jest.fn(),
    appendConfirmedSourceInTransaction: jest.fn(),
    appendConfirmedEmployeeLoanReversalInTransaction: jest.fn(),
    replayFromSourceInTransaction: jest.fn(),
    readFactsInTransaction: jest.fn().mockResolvedValue(options.actualFacts ?? []),
    materializeSourceForComparisonInTransaction: jest.fn().mockResolvedValue({
      input: factInput(),
      entryKind: "original",
      operatingLedgerEffectiveDateSnapshot: new Date("2026-08-01T00:00:00.000Z"),
      subjectSnapshot: {},
      impactSnapshots: new Map([["cost", {}]])
    })
  };
  const registry = new OperatingSourceAdapterRegistry(
    options.adapter ? [options.adapter] : [],
    options.requiredSourceTypes ??
      (options.adapter ? [options.adapter.sourceType] : undefined)
  );
  const service = new OperatingSourceReplayService(
    prisma as never,
    ledger as never,
    registry
  );
  return { service, prisma, ledger, tx };
}

function createAdapter(
  snapshot = sourceSnapshot(),
  mappedInput = mappedFact()
): OperatingSourceAdapter {
  return {
    sourceType: snapshot.sourceType,
    readProjectSnapshots: jest.fn().mockResolvedValue([snapshot]),
    readSourceSnapshot: jest.fn().mockResolvedValue(snapshot),
    toOperatingFactInput: jest.fn().mockReturnValue(mappedInput)
  };
}

function sourceSnapshot(
  overrides: Partial<OperatingSourceSnapshot> = {}
): OperatingSourceSnapshot {
  return {
    projectId: "project-1",
    sourceType: "pol04_test_source",
    sourceBusinessId: "source-1",
    sourceBusinessCode: "来源业务一号",
    sourceVersion: 1,
    status: "confirmed",
    sourceSnapshot: { businessCode: "来源业务一号", amountCents: "1000" },
    ...overrides
  };
}

function sourceLocator(snapshot = sourceSnapshot()) {
  return {
    projectId: snapshot.projectId,
    sourceType: snapshot.sourceType,
    sourceBusinessId: snapshot.sourceBusinessId
  };
}

function mappedFact(
  entryKind: OperatingSourceFactInput["entryKind"] = "original",
  input = factInput()
): OperatingSourceFactInput {
  return { entryKind, input };
}

function factInput(): Omit<Extract<AppendOperatingFactInput, { amountCents: bigint }>, "impacts"> & { impacts: Array<Extract<AppendOperatingFactInput["impacts"][number], { amountCents: bigint }>> } {
  return {
    projectId: "project-1",
    sourceType: "pol04_test_source",
    sourceBusinessId: "source-1",
    sourceBusinessCode: "来源业务一号",
    sourceVersion: 1,
    idempotencyKey: "source-1",
    occurredAt: new Date("2026-08-14T00:00:00.000Z"),
    confirmedAt: new Date("2026-08-14T01:00:00.000Z"),
    confirmedByUserId: "finance-user",
    factKind: "expense",
    operatingLevel: "project",
    evidenceLevel: "A",
    amountCents: 1000n,
    currencyCode: "CNY",
    direction: "outflow",
    isBeforeOperatingLedgerEffectiveDate: false,
    affiliateAssignmentId: "assignment-1",
    affiliateBusinessPartyVersionId: "affiliate-version-1",
    affiliateNameSnapshot: "施工企业",
    sourceSnapshot: { businessCode: "来源业务一号", amountCents: "1000" },
    subjects: {
      costBearingCompany: { kind: "participating_company", id: "company-version-1" }
    },
    impacts: [
      {
        idempotencyKey: "source-1-cost",
        sourceImpactKey: "cost",
        impactKind: "confirmed_cost",
        amountCents: 1000n,
        direction: "increase",
        costCategoryCode: "project_daily_expense"
      }
    ]
  };
}

function writeResult(created: boolean) {
  return {
    id: "fact-1",
    projectId: "project-1",
    sourceType: "pol04_test_source",
    sourceBusinessId: "source-1",
    created,
    impactIds: ["impact-1"]
  };
}
