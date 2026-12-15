import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { NonOperatingIncomeService } from "./non-operating-income.service";
import { POST_OPENING_CORRECTION_BLOCKED_MESSAGE } from "./fund-source-batch-occupancy";

const dec = (value: string) => new Prisma.Decimal(value);

describe("NonOperatingIncomeService", () => {
  const project = { id: "proj-1", code: "JGXM-001", name: "一标段工程", isActive: true };
  const company = { id: "co-1", name: "云南雄程商贸有限公司", isActive: true };

  function makeHarness(options: {
    actorRoles?: Record<string, string[]>;
    custodianId?: string | null;
    accountBalanceYuan?: string | null;
    accountAsOfDate?: string;
    hasCorrectionAfter?: boolean;
    heldTransferYuan?: string;
    existingRecord?: Record<string, unknown> | null;
    replayRecord?: Record<string, unknown> | null;
  } = {}) {
    const actorRoles: Record<string, string[]> = options.actorRoles ?? {
      "u-keeper": ["comprehensive_director"],
      "u-other-cd": ["comprehensive_director"],
      "u-fd": ["finance_director"],
      "u-fs": ["finance_staff"],
      "u-acc": ["finance_accountant"],
      "u-gm": ["general_manager"]
    };
    const custodianId =
      options.custodianId === undefined ? "u-keeper" : options.custodianId;
    const asOfDate = options.accountAsOfDate ?? "2026-12-07";
    const balanceYuan =
      options.accountBalanceYuan === undefined
        ? dec("10000.0000")
        : options.accountBalanceYuan === null
          ? null
          : dec(options.accountBalanceYuan);

    const publicAccount = {
      id: "acc-public",
      scopeKey: "public_cash",
      kind: "public_cash",
      companyEntityId: null,
      company: null,
      publicCashCustody: custodianId ? { currentCustodianId: custodianId } : null
    };
    const companyAccount = {
      id: "acc-co-1",
      scopeKey: "company:co-1",
      kind: "company",
      companyEntityId: "co-1",
      company,
      publicCashCustody: null
    };

    const currentPublicReg = {
      id: "reg-pub-1",
      accountId: "acc-public",
      version: 1,
      kind: "opening",
      status: "confirmed",
      asOfDate,
      balanceYuan,
      coveredExecutionIds: [],
      sources: [
        {
          id: "batch-pub-1",
          registrationId: "reg-pub-1",
          lineNo: 1,
          previousSourceBatchId: null,
          sourceStatus: "known",
          sourceName: "期初现金",
          projectStatus: "company_daily",
          projectId: null,
          amountYuan: balanceYuan ?? dec("0.0000")
        }
      ]
    };
    const currentCompanyReg = {
      id: "reg-co-1",
      accountId: "acc-co-1",
      version: 1,
      kind: "opening",
      status: "confirmed",
      asOfDate,
      balanceYuan,
      coveredExecutionIds: [],
      sources: [
        {
          id: "batch-co-1",
          registrationId: "reg-co-1",
          lineNo: 1,
          previousSourceBatchId: null,
          sourceStatus: "known",
          sourceName: "期初基本户",
          projectStatus: "company_daily",
          projectId: null,
          amountYuan: balanceYuan ?? dec("0.0000")
        }
      ]
    };

    const createdRegistrations: Array<Record<string, unknown>> = [];
    const createdBatches: Array<Record<string, unknown>> = [];
    const createdRecords: Array<Record<string, unknown>> = [];
    const updatedRecords: Array<Record<string, unknown>> = [];
    const rawQueries: string[] = [];

    const tx = {
      $queryRaw: jest.fn(async () => {
        rawQueries.push("queryRaw");
        return [{ id: "noi-1" }];
      }),
      $executeRaw: jest.fn(async (sql: Prisma.Sql) => {
        const text = Array.isArray(sql?.strings) ? sql.strings.join(" ") : String(sql);
        rawQueries.push(text);
        if (text.includes("RegisteredPrincipalReturnSource")) {
          throw new Error("FORBIDDEN_PRINCIPAL_RETURN_SOURCE_WRITE");
        }
        return 0;
      }),
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          isActive: true
        }))
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
          (actorRoles[where.userId] ?? []).map((key) => ({
            positionId: `pos-${key}`,
            projectId: null,
            position: { key }
          }))
        )
      },
      position: {
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) => {
          const allKeys = [...new Set(Object.values(actorRoles).flat())];
          return allKeys
            .map((key) => ({ id: `pos-${key}`, key }))
            .filter((row) => !where?.id?.in || where.id.in.includes(row.id));
        })
      },
      project: {
        findFirst: jest.fn(async ({ where }: { where: { id?: string } }) =>
          where.id === project.id ? project : null
        ),
        findMany: jest.fn(async () => [project])
      },
      publicCashCustody: {
        findUnique: jest.fn(async () =>
          custodianId
            ? {
                accountId: "acc-public",
                currentCustodianId: custodianId,
                currentCustodian: {
                  id: custodianId,
                  name: "杨颖",
                  isActive: true,
                  positions: [{ position: { key: "comprehensive_director" } }]
                }
              }
            : null
        )
      },
      registeredFundAccount: {
        findUnique: jest.fn(async ({ where }: { where: { scopeKey?: string; id?: string } }) => {
          if (where.scopeKey === "public_cash" || where.id === "acc-public") return publicAccount;
          if (where.scopeKey === "company:co-1" || where.id === "acc-co-1") return companyAccount;
          return null;
        }),
        findMany: jest.fn(async () => [
          { ...publicAccount, registrations: [currentPublicReg] },
          { ...companyAccount, registrations: [currentCompanyReg] }
        ]),
        update: jest.fn(async () => ({ id: "acc-public" }))
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn(async ({ where }: { where: { accountId: string; status?: string; kind?: string; version?: { gt: number } } }) => {
          if (where.kind === "correction") {
            return options.hasCorrectionAfter ? { id: "reg-corr", version: 99 } : null;
          }
          if (where.accountId === "acc-public") return currentPublicReg;
          if (where.accountId === "acc-co-1") return currentCompanyReg;
          return null;
        }),
        findMany: jest.fn(async ({ where }: { where?: { accountId?: string } }) =>
          where?.accountId === "acc-public" ? [{ id: "reg-pub-1" }] : [{ id: "reg-co-1" }]
        ),
        count: jest.fn(async () => 0),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: `reg-new-${createdRegistrations.length + 1}`, ...data };
          createdRegistrations.push(row);
          return row;
        })
      },
      fundAccountSourceBatch: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: `batch-new-${createdBatches.length + 1}`, ...data };
          createdBatches.push(row);
          return row;
        }),
        createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
          createdBatches.push(...data);
          return { count: data.length };
        }),
        findMany: jest.fn(async () => [
          ...currentPublicReg.sources,
          ...currentCompanyReg.sources
        ])
      },
      registeredFundTransferLine: {
        findMany: jest.fn(async () =>
          options.heldTransferYuan
            ? [
                {
                  id: "tl-1",
                  transferId: "tr-1",
                  sourceBatchId: "batch-co-1",
                  sourceBatch: currentCompanyReg.sources[0],
                  amountYuan: dec(options.heldTransferYuan),
                  transfer: { id: "tr-1", status: "pending_receipt" }
                }
              ]
            : []
        )
      },
      registeredPaymentFunding: {
        findMany: jest.fn(async () => [])
      },
      registeredFundPaymentAllocation: {
        findMany: jest.fn(async () => [])
      },
      fileObject: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          uploadedByUserId: "u-fs",
          storageStatus: "active"
        }))
      },
      projectCashReturnRegistration: { findFirst: jest.fn(async () => null) },
      registeredFundAdvanceReceipt: { findFirst: jest.fn(async () => null) },
      offlinePaidBackfillRecord: { findFirst: jest.fn(async () => null) },
      nonOperatingIncomeRegistration: {
        findFirst: jest.fn(async () => null),
        findUnique: jest.fn(async ({ where }: { where: { id?: string; idempotencyKey?: string; reversalIdempotencyKey?: string } }) => {
          if (where.idempotencyKey || where.reversalIdempotencyKey) {
            return options.replayRecord ?? null;
          }
          return options.existingRecord ?? null;
        }),
        findUniqueOrThrow: jest.fn(async () => ({
          ...(options.existingRecord ?? {}),
          ...(updatedRecords.at(-1) ?? {})
        })),
        findMany: jest.fn(async () => (options.existingRecord ? [options.existingRecord] : [])),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: `noi-${createdRecords.length + 1}`,
            createdAt: new Date("2026-12-10T04:00:00.000Z"),
            ...data
          };
          createdRecords.push(row);
          return row;
        }),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const merged = { ...(options.existingRecord ?? {}), ...data };
          updatedRecords.push(merged);
          return merged;
        })
      }
    };

    const prisma = {
      $transaction: jest.fn((work: (client: unknown) => Promise<unknown>) => work(tx))
    };
    const audit = { record: jest.fn(async () => undefined) };
    const auth = {
      confirmPassword: jest.fn(async (_uid: string, pwd: string) => {
        if (pwd !== "RightPass#1") {
          throw new BadRequestException("当前登录密码不正确");
        }
      })
    };
    const reviewNotifications = {
      queuePendingReview: jest.fn().mockResolvedValue(true),
      queueReturned: jest.fn().mockResolvedValue(true),
      afterCommit: jest.fn().mockResolvedValue(undefined)
    };
    const service = new NonOperatingIncomeService(
      prisma as never,
      audit as never,
      auth as never,
      undefined,
      reviewNotifications as never
    );

    return {
      service,
      tx,
      audit,
      auth,
      reviewNotifications,
      createdRegistrations,
      createdBatches,
      createdRecords,
      updatedRecords,
      rawQueries
    };
  }

  it("returns active accounts, projects, and preset income categories from options()", async () => {
    const { service } = makeHarness();
    const keeperOpts = await service.options("u-keeper");
    expect(keeperOpts.incomeCategories).toHaveLength(5);
    expect(keeperOpts.projects).toEqual([project]);
    expect(keeperOpts.accounts.map((a) => a.scopeKey)).toEqual(["public_cash"]);
    expect(keeperOpts.accounts[0]).toMatchObject({
      canRegisterPostOpening: true,
      canRegisterHistorical: true,
      directConfirmForHistorical: true,
      requiresPasswordForHistorical: true
    });

    const fdOpts = await service.options("u-fd");
    expect(fdOpts.accounts.map((a) => a.scopeKey)).toEqual(["public_cash", "company:co-1"]);
    expect(fdOpts.accounts[0]).toMatchObject({
      canRegisterPostOpening: false,
      canRegisterHistorical: true,
      directConfirmForHistorical: true
    });
    expect(fdOpts.accounts[1]).toMatchObject({
      canRegisterPostOpening: true,
      canRegisterHistorical: true,
      directConfirmForHistorical: true
    });

    await expect(service.options("u-acc")).rejects.toThrow(ForbiddenException);
  });

  it("registers post_opening_add project & company_daily non-operating income with exact source batch and never writes RegisteredPrincipalReturnSource", async () => {
    const { service, createdRegistrations, createdBatches, createdRecords, rawQueries } =
      makeHarness();

    const projectResult = await service.register("u-keeper", {
      scopeKey: "public_cash",
      expectedRegistrationId: "reg-pub-1",
      openingTreatment: "post_opening_add",
      idempotencyKey: "noi-key-1",
      projectId: "proj-1",
      incomeCategory: "scrap_sale",
      payerName: "昆明废钢回收站",
      amountYuan: "3500.50",
      receivedOn: "2026-12-08",
      evidenceReference: "现金收据#001"
    });

    expect(projectResult).toMatchObject({
      status: "confirmed",
      openingTreatment: "post_opening_add",
      amountCents: "350050",
      amountYuan: "3500.5000",
      registeredBalanceYuan: "13500.5000"
    });
    expect(createdRegistrations[0]).toMatchObject({
      kind: "non_operating_income_receipt",
      asOfDate: "2026-12-07"
    });
    expect(createdBatches[0]).toMatchObject({
      sourceStatus: "known",
      projectStatus: "project",
      projectId: "proj-1"
    });
    expect(createdRecords[0]).toMatchObject({
      accountKind: "public_cash",
      companyEntityId: null,
      custodianUserId: "u-keeper",
      projectId: "proj-1",
      projectNameSnapshot: "一标段工程",
      amountCents: 350050n
    });
    expect(rawQueries.some((q) => q.includes("RegisteredPrincipalReturnSource"))).toBe(false);

    // Company daily (projectId = null) on company bank account by finance_staff
    const dailyHarness = makeHarness();
    const dailyResult = await dailyHarness.service.register("u-fs", {
      scopeKey: "company:co-1",
      expectedRegistrationId: "reg-co-1",
      openingTreatment: "post_opening_add",
      idempotencyKey: "noi-key-2",
      projectId: null,
      incomeCategory: "government_subsidy",
      payerName: "昆明市财政局",
      amountYuan: "12000",
      receivedOn: "2026-12-09",
      evidenceReference: "网银入账回单#002"
    });
    expect(dailyResult).toMatchObject({
      status: "confirmed",
      amountCents: "1200000",
      registeredBalanceYuan: "22000.0000"
    });
    expect(dailyHarness.createdBatches[0]).toMatchObject({
      sourceStatus: "known",
      projectStatus: "company_daily",
      projectId: null
    });
    expect(dailyHarness.createdRecords[0]).toMatchObject({
      accountKind: "company",
      companyEntityId: "co-1",
      custodianUserId: null,
      projectId: null,
      projectNameSnapshot: null
    });
  });

  it("enforces three-state date lock, dual-track roles, password confirmation, and unknown-balance historical fallback", async () => {
    const h = makeHarness();
    // Pre-asOfDate cannot use post_opening_add
    await expect(
      h.service.register("u-keeper", {
        scopeKey: "public_cash",
        expectedRegistrationId: "reg-pub-1",
        openingTreatment: "post_opening_add",
        idempotencyKey: "k-pre-post",
        projectId: "proj-1",
        incomeCategory: "scrap_sale",
        payerName: "废料商",
        amountYuan: "100",
        receivedOn: "2026-12-06",
        evidenceReference: "旧单"
      })
    ).rejects.toThrow(BadRequestException);

    // Post-asOfDate cannot use included_in_opening
    await expect(
      h.service.register("u-fd", {
        scopeKey: "company:co-1",
        openingTreatment: "included_in_opening",
        idempotencyKey: "k-post-hist",
        projectId: "proj-1",
        incomeCategory: "scrap_sale",
        payerName: "废料商",
        amountYuan: "100",
        receivedOn: "2026-12-08",
        evidenceReference: "新单",
        confirmationPassword: "RightPass#1"
      })
    ).rejects.toThrow(BadRequestException);

    // Non-custodian comprehensive_director rejected on public_cash
    await expect(
      h.service.register("u-other-cd", {
        scopeKey: "public_cash",
        openingTreatment: "included_in_opening",
        idempotencyKey: "k-other-cd",
        projectId: "proj-1",
        incomeCategory: "scrap_sale",
        payerName: "废料商",
        amountYuan: "100",
        receivedOn: "2026-12-05",
        evidenceReference: "越权单",
        confirmationPassword: "RightPass#1"
      })
    ).rejects.toThrow(ForbiddenException);

    // Direct-confirm historical requires password
    await expect(
      h.service.register("u-fd", {
        scopeKey: "public_cash",
        openingTreatment: "included_in_opening",
        idempotencyKey: "k-fd-nopwd",
        projectId: "proj-1",
        incomeCategory: "penalty_income",
        payerName: "违约单位",
        amountYuan: "500",
        receivedOn: "2026-12-05",
        evidenceReference: "罚款收据"
      })
    ).rejects.toThrow(BadRequestException);

    // Direct-confirm historical succeeds with right password without mutating balance
    const directRes = await h.service.register("u-fd", {
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      idempotencyKey: "k-fd-ok",
      projectId: "proj-1",
      incomeCategory: "penalty_income",
      payerName: "违约单位",
      amountYuan: "500",
      receivedOn: "2026-12-05",
      evidenceReference: "罚款收据",
      confirmationPassword: "RightPass#1"
    });
    expect(directRes).toMatchObject({
      status: "confirmed",
      openingTreatment: "included_in_opening",
      registrationId: null,
      sourceBatchId: null,
      registeredBalanceYuan: null
    });
    expect(h.createdRegistrations).toHaveLength(0);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "fund_account.non_operating_income.create_direct_confirm" })
    );

    // Unknown balance: rejects post_opening_add, allows included_in_opening
    const unknownBal = makeHarness({ accountBalanceYuan: null });
    await expect(
      unknownBal.service.register("u-fs", {
        scopeKey: "company:co-1",
        expectedRegistrationId: "reg-co-1",
        openingTreatment: "post_opening_add",
        idempotencyKey: "k-unk-post",
        incomeCategory: "interest_and_other",
        payerName: "银行利息",
        amountYuan: "88.88",
        receivedOn: "2026-12-08",
        evidenceReference: "利息单"
      })
    ).rejects.toThrow(ConflictException);

    const pendingAssist = await unknownBal.service.register("u-fs", {
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      idempotencyKey: "k-unk-hist",
      incomeCategory: "interest_and_other",
      payerName: "银行利息",
      amountYuan: "88.88",
      receivedOn: "2026-12-05",
      evidenceReference: "历史利息单"
    });
    expect(pendingAssist).toMatchObject({
      status: "pending_review",
      openingTreatment: "included_in_opening",
      registrationId: null
    });
  });

  it("blocks post_opening_add reversal across confirmed correction or held transfer, while allowing included_in_opening reversal by finance_director without createdByUserId restriction", async () => {
    const baseConfirmedPost = {
      id: "noi-post-1",
      code: "YYW-20261208-001",
      status: "confirmed",
      revision: 1,
      openingTreatment: "post_opening_add",
      anchorAsOfDate: "2026-12-07",
      accountId: "acc-co-1",
      scopeKey: "company:co-1",
      accountKind: "company",
      accountNameSnapshot: company.name,
      companyEntityId: "co-1",
      projectId: "proj-1",
      projectNameSnapshot: project.name,
      incomeCategory: "scrap_sale",
      payerName: "废钢买家",
      amountCents: 600000n,
      receivedOn: "2026-12-08",
      evidenceReference: "入账回单",
      evidenceFile: null,
      note: null,
      registrationId: "reg-co-1",
      sourceBatchId: "batch-co-1",
      registration: { id: "reg-co-1", version: 1, balanceYuan: dec("10000.0000") },
      account: {
        id: "acc-co-1",
        scopeKey: "company:co-1",
        kind: "company",
        companyEntityId: "co-1",
        company,
        publicCashCustody: null
      },
      project,
      createdByUserId: "u-fs",
      createdBy: { id: "u-fs", name: "出纳" },
      createdAt: new Date("2026-12-08T02:00:00Z"),
      confirmedAt: new Date("2026-12-08T02:00:00Z"),
      confirmedByUserId: "u-fs",
      confirmedBy: { id: "u-fs", name: "出纳" },
      reviewNote: null,
      returnedAt: null,
      returnedBy: null,
      returnReason: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      reversedAt: null,
      reversedBy: null,
      reversalReason: null
    };

    // 1. Blocked across confirmed correction
    const corrHarness = makeHarness({
      existingRecord: baseConfirmedPost,
      hasCorrectionAfter: true
    });
    await expect(
      corrHarness.service.reverse("u-fd", "noi-post-1", {
        expectedRegistrationId: "reg-co-1",
        idempotencyKey: "rev-corr-1",
        reason: "金额录错",
        confirmationPassword: "RightPass#1"
      })
    ).rejects.toThrow(POST_OPENING_CORRECTION_BLOCKED_MESSAGE);

    // 2. Blocked when held transfer consumes part of the source batch (10000 - 5000 = 5000 < 6000)
    const heldHarness = makeHarness({
      existingRecord: baseConfirmedPost,
      heldTransferYuan: "5000.0000"
    });
    await expect(
      heldHarness.service.reverse("u-fd", "noi-post-1", {
        expectedRegistrationId: "reg-co-1",
        idempotencyKey: "rev-held-1",
        reason: "金额录错",
        confirmationPassword: "RightPass#1"
      })
    ).rejects.toThrow(ConflictException);

    // 3. included_in_opening reversal succeeds even after correction, and allows finance_director to reverse keeper's record
    const histRecord = {
      ...baseConfirmedPost,
      id: "noi-hist-1",
      openingTreatment: "included_in_opening",
      accountId: "acc-public",
      scopeKey: "public_cash",
      accountKind: "public_cash",
      accountNameSnapshot: "公共现金",
      companyEntityId: null,
      registrationId: null,
      sourceBatchId: null,
      registration: null,
      account: {
        id: "acc-public",
        scopeKey: "public_cash",
        kind: "public_cash",
        companyEntityId: null,
        company: null,
        publicCashCustody: { currentCustodianId: "u-keeper" }
      },
      createdByUserId: "u-keeper"
    };
    const histHarness = makeHarness({
      existingRecord: histRecord,
      hasCorrectionAfter: true
    });
    const revRes = await histHarness.service.reverse("u-fd", "noi-hist-1", {
      idempotencyKey: "rev-hist-1",
      reason: "重复补录作废",
      confirmationPassword: "RightPass#1"
    });
    expect(revRes).toMatchObject({
      id: "noi-hist-1",
      status: "reversed",
      openingTreatment: "included_in_opening",
      reversalRegistrationId: null,
      registeredBalanceYuan: null
    });
    expect(histHarness.createdRegistrations).toHaveLength(0);

    // 4. Accountant & GM read-only check: list & detail allowed with all write buttons false
    const readHarness = makeHarness({ existingRecord: histRecord });
    const accList = await readHarness.service.list("u-acc", {});
    expect(accList.items).toHaveLength(1);
    expect(accList.items[0]).toMatchObject({
      handlerName: expect.any(String),
      summary: expect.any(String),
      createdAt: expect.any(String),
      canConfirm: false,
      canReturn: false,
      canResubmit: false,
      canCancel: false,
      canReverse: false,
      reversible: false
    });
    const gmDetail = await readHarness.service.detail("u-gm", "noi-hist-1");
    expect(gmDetail.canReverse).toBe(false);
  });

  it("supports assist-track pending_review -> return -> resubmit (keeping openingTreatment locked) -> confirm and returned -> cancel", async () => {
    const basePending = {
      id: "noi-assist-1",
      code: "YYW-20261205-001",
      status: "pending_review",
      revision: 1,
      openingTreatment: "included_in_opening",
      anchorAsOfDate: "2026-12-07",
      accountId: "acc-co-1",
      scopeKey: "company:co-1",
      accountKind: "company",
      accountNameSnapshot: company.name,
      companyEntityId: "co-1",
      projectId: "proj-1",
      projectNameSnapshot: project.name,
      incomeCategory: "insurance_claim",
      payerName: "人保财险",
      amountCents: 250000n,
      receivedOn: "2026-12-05",
      evidenceReference: "理赔单#1",
      evidenceFileId: "file-1",
      evidenceFile: { id: "file-1", originalName: "claim.pdf", mimeType: "application/pdf", sizeBytes: 1024 },
      note: null,
      registrationId: null,
      sourceBatchId: null,
      registration: null,
      account: {
        id: "acc-co-1",
        scopeKey: "company:co-1",
        kind: "company",
        companyEntityId: "co-1",
        company,
        publicCashCustody: null
      },
      project,
      createdByUserId: "u-fs",
      createdBy: { id: "u-fs", name: "出纳" },
      createdAt: new Date("2026-12-10T01:00:00Z"),
      confirmedAt: null,
      confirmedByUserId: null,
      confirmedBy: null,
      reviewNote: null,
      returnedAt: null,
      returnedByUserId: null,
      returnedBy: null,
      returnReason: null,
      cancelledAt: null,
      cancelledByUserId: null,
      cancelledBy: null,
      cancelReason: null,
      reversedAt: null,
      reversedByUserId: null,
      reversedBy: null,
      reversalReason: null
    };

    // 1. finance_director returns pending_review
    const retH = makeHarness({ existingRecord: basePending });
    const returned = await retH.service.returnRecord("u-fd", "noi-assist-1", {
      expectedRevision: 1,
      returnReason: "请补全理赔编号"
    });
    expect(returned.status).toBe("returned");
    expect(retH.updatedRecords[0]).toMatchObject({ status: "returned", returnReason: "请补全理赔编号" });

    // 2. Resubmit rejects post_opening_add and post-asOfDate
    const returnedRow = { ...basePending, status: "returned", returnReason: "请补全理赔编号" };
    const resubH = makeHarness({ existingRecord: returnedRow });
    await expect(
      resubH.service.resubmit("u-fs", "noi-assist-1", {
        expectedRevision: 1,
        scopeKey: "company:co-1",
        openingTreatment: "post_opening_add",
        projectId: "proj-1",
        incomeCategory: "insurance_claim",
        payerName: "人保财险",
        amountYuan: "2500.00",
        receivedOn: "2026-12-05",
        evidenceReference: "理赔单#1-补全"
      })
    ).rejects.toThrow(BadRequestException);

    // Non-creator cannot resubmit
    await expect(
      resubH.service.resubmit("u-fd", "noi-assist-1", {
        expectedRevision: 1,
        scopeKey: "company:co-1",
        openingTreatment: "included_in_opening",
        projectId: "proj-1",
        incomeCategory: "insurance_claim",
        payerName: "人保财险",
        amountYuan: "2500.00",
        receivedOn: "2026-12-05",
        evidenceReference: "理赔单#1-补全"
      })
    ).rejects.toThrow(ForbiddenException);

    // Valid resubmit increments revision and preserves existing evidence file
    const resubmitted = await resubH.service.resubmit("u-fs", "noi-assist-1", {
      expectedRevision: 1,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      projectId: "proj-1",
      incomeCategory: "insurance_claim",
      payerName: "人保财险",
      amountYuan: "2600.00",
      receivedOn: "2026-12-05",
      evidenceReference: "理赔单#1-补全",
      evidenceFileId: "file-1"
    });
    expect(resubmitted.status).toBe("pending_review");
    expect(resubH.updatedRecords[0]).toMatchObject({
      status: "pending_review",
      revision: 2,
      amountCents: 260000n,
      evidenceFileId: "file-1"
    });

    // 3. Confirm pending_review (revision 2)
    const confirmH = makeHarness({ existingRecord: { ...basePending, revision: 2 } });
    const confirmed = await confirmH.service.confirm("u-fd", "noi-assist-1", {
      expectedRevision: 2,
      reviewNote: "已核对银行回单"
    });
    expect(confirmed.status).toBe("confirmed");

    // 4. Cancel returned draft by original creator (and reject non-creator)
    const cancelH = makeHarness({ existingRecord: returnedRow });
    await expect(
      cancelH.service.cancel("u-fd", "noi-assist-1", {
        expectedRevision: 1,
        cancelReason: "越权作废"
      })
    ).rejects.toThrow(ForbiddenException);
    const cancelled = await cancelH.service.cancel("u-fs", "noi-assist-1", {
      expectedRevision: 1,
      cancelReason: "实为核对日后到账，改走实时登记"
    });
    expect(cancelled.status).toBe("cancelled");
  });

  it("queues fund_ledger review SMS on pending_review create/resubmit and returned SMS on returnRecord", async () => {
    const createH = makeHarness();
    const created = await createH.service.register("u-fs", {
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      incomeCategory: "insurance_claim",
      payerName: "人保财险",
      amountYuan: "2500.00",
      receivedOn: "2026-12-05",
      evidenceReference: "理赔单#sms",
      idempotencyKey: "noi-sms-create-1"
    });
    expect(created.status).toBe("pending_review");
    expect(createH.reviewNotifications.queuePendingReview).toHaveBeenCalledWith(createH.tx, {
      reviewKind: "non_operating_income",
      businessId: created.id,
      revision: 1,
      actorUserId: "u-fs"
    });
    expect(createH.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

    const basePending = {
      id: "noi-sms-1",
      code: "YYW-20261208-001",
      status: "pending_review",
      revision: 1,
      openingTreatment: "included_in_opening",
      anchorAsOfDate: "2026-12-08",
      accountId: "acc-co-1",
      scopeKey: "company:co-1",
      accountKind: "company",
      accountNameSnapshot: "华建公司",
      companyEntityId: "co-1",
      projectId: null,
      projectNameSnapshot: null,
      incomeCategory: "insurance_claim",
      payerName: "人保财险",
      amountCents: 250000n,
      receivedOn: "2026-12-05",
      evidenceReference: "理赔单#sms",
      evidenceFileId: null,
      note: null,
      custodianUserId: null,
      registrationId: null,
      sourceBatchId: null,
      createdByUserId: "u-fs",
      createdAt: new Date("2026-12-08T01:00:00.000Z"),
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
      reversalRegistrationId: null,
      account: { id: "acc-co-1", scopeKey: "company:co-1", kind: "company", companyEntityId: "co-1", company: { name: "华建公司" } },
      project: null,
      createdBy: { id: "u-fs", name: "出纳" },
      confirmedBy: null,
      returnedBy: null,
      cancelledBy: null,
      reversedBy: null
    };
    const retH = makeHarness({ existingRecord: basePending });
    await retH.service.returnRecord("u-fd", "noi-sms-1", {
      expectedRevision: 1,
      returnReason: "缺附件"
    });
    expect(retH.reviewNotifications.queueReturned).toHaveBeenCalledWith(retH.tx, {
      reviewKind: "non_operating_income",
      businessId: "noi-sms-1",
      revision: 1,
      recipientUserId: "u-fs",
      actorUserId: "u-fd"
    });
    expect(retH.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

    const resubH = makeHarness({ existingRecord: { ...basePending, status: "returned" } });
    await resubH.service.resubmit("u-fs", "noi-sms-1", {
      expectedRevision: 1,
      scopeKey: "company:co-1",
      openingTreatment: "included_in_opening",
      incomeCategory: "insurance_claim",
      payerName: "人保财险",
      amountYuan: "2600.00",
      receivedOn: "2026-12-05",
      evidenceReference: "理赔单#sms-2"
    });
    expect(resubH.reviewNotifications.queuePendingReview).toHaveBeenCalledWith(resubH.tx, {
      reviewKind: "non_operating_income",
      businessId: "noi-sms-1",
      revision: 2,
      actorUserId: "u-fs"
    });
    expect(resubH.reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);
  });
});
