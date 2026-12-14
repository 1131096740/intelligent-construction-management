import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { BankFeeAllocationError } from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createApiValidationPipe } from "../validation/api-validation";
import {
  BankFeeSummaryQueryDto,
  CancelBankFeeDto,
  ConfirmBankFeeDto,
  ListBankFeesQueryDto,
  RegisterBankFeeDto,
  ResubmitBankFeeDto,
  ReturnBankFeeDto,
  ReverseBankFeeDto
} from "./bank-fee.dto";
import {
  allowedBankFeeOpeningTreatmentsForActor,
  assertBankFeeReversalAuthority,
  assertCorporateScopeKey,
  BANK_FEE_CORRECTION_BLOCKED_MESSAGE,
  buildBankFeePayloadFingerprint,
  canActorReverseBankFee,
  evaluateBankFeeReversalEligibility,
  normalizeAttachedBankFeeInput,
  normalizeManualFeeSourceAllocations,
  normalizeStandaloneBankFeeInput,
  parseBankFeeDateRangeQuery,
  planBankFeeReversalBatchRestoration,
  resolveBankFeeCreateGovernance,
  summarizeBankFeeRecords,
  translateBankFeeAllocationError,
  validateBankFeeOpeningDatePolicy
} from "./bank-fee-validation";

const NOW = new Date("2026-12-14T08:00:00.000Z");

describe("bank-fee DTO ValidationPipe boundary", () => {
  const pipe = createApiValidationPipe();

  it("accepts valid RegisterBankFeeDto with nested manual allocations", async () => {
    const validated = (await pipe.transform(
      {
        scopeKey: "company:comp-1",
        expectedRegistrationId: "reg-1",
        openingTreatment: "post_opening_deduct",
        idempotencyKey: "bf-key-1",
        feeCategory: "account_management_fee",
        amountYuan: "30.50",
        occurredOn: "2026-12-14",
        evidenceReference: "2026年12月基本户账户管理月费",
        evidenceFileId: "file-1",
        note: "网银月结回单",
        feeSourceAllocations: [
          { sourceBatchId: "batch-1", amountYuan: "30.5000" }
        ]
      },
      { type: "body", metatype: RegisterBankFeeDto }
    )) as RegisterBankFeeDto;

    expect(validated).toBeInstanceOf(RegisterBankFeeDto);
    expect(validated.feeCategory).toBe("account_management_fee");
    expect(validated.feeSourceAllocations).toHaveLength(1);
  });

  it("rejects non-whitelisted fields and malformed payloads with Chinese validation messages", async () => {
    await expect(
      pipe.transform(
        {
          scopeKey: "company:comp-1",
          idempotencyKey: "bf-key-1",
          feeCategory: "transfer_fee",
          amountYuan: "15.00",
          occurredOn: "2026-12-14",
          evidenceReference: "手续费",
          rogueField: "evil"
        },
        { type: "body", metatype: RegisterBankFeeDto }
      )
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        {
          scopeKey: "company:comp-1",
          idempotencyKey: "bf-key-1",
          feeCategory: "bad_category",
          amountYuan: "15.00",
          occurredOn: "2026/12/14",
          evidenceReference: ""
        },
        { type: "body", metatype: RegisterBankFeeDto }
      )
    ).rejects.toThrow(BadRequestException);
  });

  it("validates Resubmit, Confirm, Return, Cancel, Reverse, List, and Summary DTOs", async () => {
    const resubmit = (await pipe.transform(
      {
        expectedRevision: 2,
        scopeKey: "company:comp-1",
        openingTreatment: "included_in_opening",
        feeCategory: "sms_fee",
        amountYuan: "12.00",
        occurredOn: "2026-11-30",
        evidenceReference: "补录11月短信服务费"
      },
      { type: "body", metatype: ResubmitBankFeeDto }
    )) as ResubmitBankFeeDto;
    expect(resubmit.expectedRevision).toBe(2);

    const confirm = (await pipe.transform(
      { expectedRevision: 1, reviewNote: "核对回单无误" },
      { type: "body", metatype: ConfirmBankFeeDto }
    )) as ConfirmBankFeeDto;
    expect(confirm.reviewNote).toBe("核对回单无误");

    const returned = (await pipe.transform(
      { expectedRevision: 1, returnReason: "日期与回单不一致" },
      { type: "body", metatype: ReturnBankFeeDto }
    )) as ReturnBankFeeDto;
    expect(returned.returnReason).toBe("日期与回单不一致");

    const cancelled = (await pipe.transform(
      { expectedRevision: 2, cancelReason: "重复登记放弃" },
      { type: "body", metatype: CancelBankFeeDto }
    )) as CancelBankFeeDto;
    expect(cancelled.cancelReason).toBe("重复登记放弃");

    const reversed = (await pipe.transform(
      {
        expectedRegistrationId: "reg-2",
        idempotencyKey: "rev-1",
        reason: "金额录错冲销",
        confirmationPassword: "secret"
      },
      { type: "body", metatype: ReverseBankFeeDto }
    )) as ReverseBankFeeDto;
    expect(reversed.reason).toBe("金额录错冲销");

    const listQuery = (await pipe.transform(
      { year: "2026", includeReversed: "false", feeCategory: "receipt_fee" },
      { type: "query", metatype: ListBankFeesQueryDto }
    )) as ListBankFeesQueryDto;
    expect(listQuery.year).toBe("2026");

    const summaryQuery = (await pipe.transform(
      { year: "2026", includeIncludedInOpening: "false" },
      { type: "query", metatype: BankFeeSummaryQueryDto }
    )) as BankFeeSummaryQueryDto;
    expect(summaryQuery.includeIncludedInOpening).toBe("false");
  });
});

describe("bank-fee governance & 3-state opening policy", () => {
  it("forbids public_cash and enforces D1 cashier/director direct effectiveness without approval threshold", () => {
    expect(() =>
      resolveBankFeeCreateGovernance({
        accountKind: "public_cash",
        openingTreatment: "post_opening_deduct",
        roles: ["finance_director"]
      })
    ).toThrow(BadRequestException);

    expect(
      resolveBankFeeCreateGovernance({
        accountKind: "company",
        openingTreatment: "post_opening_deduct",
        roles: ["finance_staff"]
      })
    ).toEqual({
      directConfirm: true,
      requiresPassword: false,
      actorTrack: "finance_staff"
    });

    expect(
      resolveBankFeeCreateGovernance({
        accountKind: "company",
        openingTreatment: "post_opening_deduct",
        roles: ["finance_director"]
      })
    ).toEqual({
      directConfirm: true,
      requiresPassword: false,
      actorTrack: "finance_director"
    });

    expect(
      resolveBankFeeCreateGovernance({
        accountKind: "company",
        openingTreatment: "included_in_opening",
        roles: ["finance_staff"]
      })
    ).toEqual({
      directConfirm: false,
      requiresPassword: false,
      actorTrack: "finance_staff"
    });

    expect(
      resolveBankFeeCreateGovernance({
        accountKind: "company",
        openingTreatment: "included_in_opening",
        roles: ["finance_director"]
      })
    ).toEqual({
      directConfirm: true,
      requiresPassword: true,
      actorTrack: "finance_director"
    });

    expect(() =>
      resolveBankFeeCreateGovernance({
        accountKind: "company",
        openingTreatment: "post_opening_deduct",
        roles: ["finance_accountant"]
      })
    ).toThrow(ForbiddenException);

    expect(() =>
      resolveBankFeeCreateGovernance({
        accountKind: "company",
        openingTreatment: "post_opening_deduct",
        roles: ["comprehensive_director"]
      })
    ).toThrow(ForbiddenException);
  });

  it("enforces reversal authority strictly for finance_director", () => {
    expect(canActorReverseBankFee(["finance_director"])).toBe(true);
    expect(canActorReverseBankFee(["finance_staff"])).toBe(false);
    expect(canActorReverseBankFee(["finance_accountant"])).toBe(false);
    expect(() => assertBankFeeReversalAuthority(["finance_staff"])).toThrow(
      ForbiddenException
    );
    expect(() => assertBankFeeReversalAuthority(["finance_director"])).not.toThrow();
  });

  it("computes allowed opening treatments for actors and 3-state locking", () => {
    expect(
      allowedBankFeeOpeningTreatmentsForActor({
        accountKind: "public_cash",
        roles: ["finance_director"],
        currentBalanceKnown: true,
        hasPendingCorrection: false
      }).allowedOpeningTreatments
    ).toEqual([]);

    expect(
      allowedBankFeeOpeningTreatmentsForActor({
        accountKind: "company",
        roles: ["finance_staff"],
        currentBalanceKnown: false,
        hasPendingCorrection: false
      })
    ).toMatchObject({
      allowedOpeningTreatments: ["included_in_opening"],
      canRegisterPostOpening: false,
      canRegisterHistorical: true,
      directConfirmForHistorical: false
    });

    expect(
      allowedBankFeeOpeningTreatmentsForActor({
        accountKind: "company",
        roles: ["finance_director"],
        currentBalanceKnown: true,
        hasPendingCorrection: true
      })
    ).toMatchObject({
      allowedOpeningTreatments: ["included_in_opening"],
      canRegisterPostOpening: false,
      directConfirmForHistorical: true,
      requiresPasswordForHistorical: true
    });

    expect(
      allowedBankFeeOpeningTreatmentsForActor({
        accountKind: "company",
        roles: ["finance_staff"],
        currentBalanceKnown: true,
        hasPendingCorrection: false
      })
    ).toMatchObject({
      allowedOpeningTreatments: ["post_opening_deduct", "included_in_opening"],
      canRegisterPostOpening: true,
      directConfirmForPostOpening: true
    });
  });

  it("enforces 3-state date & balance locking on create and resubmit", () => {
    expect(() =>
      validateBankFeeOpeningDatePolicy({
        accountKind: "company",
        occurredOn: "2026-12-01",
        openingTreatment: "post_opening_deduct",
        anchorAsOfDate: "2026-12-01",
        currentBalanceKnown: true,
        hasPendingCorrection: false
      })
    ).not.toThrow();

    expect(() =>
      validateBankFeeOpeningDatePolicy({
        accountKind: "company",
        occurredOn: "2026-11-30",
        openingTreatment: "post_opening_deduct",
        anchorAsOfDate: "2026-12-01",
        currentBalanceKnown: true
      })
    ).toThrow(BadRequestException);

    expect(() =>
      validateBankFeeOpeningDatePolicy({
        accountKind: "company",
        occurredOn: "2026-12-02",
        openingTreatment: "included_in_opening",
        anchorAsOfDate: "2026-12-01",
        currentBalanceKnown: false
      })
    ).toThrow(BadRequestException);

    expect(() =>
      validateBankFeeOpeningDatePolicy({
        accountKind: "company",
        occurredOn: "2026-12-05",
        openingTreatment: "post_opening_deduct",
        anchorAsOfDate: "2026-12-01",
        currentBalanceKnown: false
      })
    ).toThrow(ConflictException);

    expect(() =>
      validateBankFeeOpeningDatePolicy({
        accountKind: "company",
        occurredOn: "2026-12-05",
        openingTreatment: "post_opening_deduct",
        anchorAsOfDate: "2026-12-01",
        currentBalanceKnown: true,
        hasPendingCorrection: true
      })
    ).toThrow(ConflictException);

    expect(() =>
      validateBankFeeOpeningDatePolicy({
        accountKind: "company",
        occurredOn: "2026-11-20",
        openingTreatment: "post_opening_deduct",
        anchorAsOfDate: "2026-12-01",
        currentBalanceKnown: true,
        isResubmit: true
      })
    ).toThrow(BadRequestException);

    expect(() =>
      validateBankFeeOpeningDatePolicy({
        accountKind: "company",
        occurredOn: "2026-12-02",
        openingTreatment: "included_in_opening",
        anchorAsOfDate: "2026-12-01",
        currentBalanceKnown: true,
        isResubmit: true
      })
    ).toThrow(BadRequestException);
  });
});

describe("bank-fee input normalization & error translation", () => {
  it("validates corporate scopeKey and bans public_cash", () => {
    expect(assertCorporateScopeKey(" company:comp-1 ")).toEqual({
      scopeKey: "company:comp-1",
      companyEntityId: "comp-1"
    });
    expect(() => assertCorporateScopeKey("public_cash")).toThrow("公共现金");
    expect(() => assertCorporateScopeKey("other:1")).toThrow(BadRequestException);
  });

  it("normalizes standalone bank fee input and manual allocations", () => {
    const normalized = normalizeStandaloneBankFeeInput(
      {
        scopeKey: "company:comp-1",
        feeCategory: "online_banking_fee",
        amountYuan: "120.5",
        occurredOn: "2026-12-14",
        evidenceReference: " 2026年度网银年费 ",
        evidenceFileId: " file-9 ",
        note: "  ",
        feeSourceAllocations: [
          { sourceBatchId: "b2", amountYuan: "20.50" },
          { sourceBatchId: "b1", amountCents: "10000" }
        ]
      },
      NOW
    );

    expect(normalized).toEqual({
      scopeKey: "company:comp-1",
      companyEntityId: "comp-1",
      openingTreatment: "post_opening_deduct",
      feeCategory: "online_banking_fee",
      amountCents: 12050n,
      amountYuan4: "120.5000",
      amountYuan2: "120.50",
      occurredOn: "2026-12-14",
      evidenceReference: "2026年度网银年费",
      evidenceFileId: "file-9",
      note: null,
      manualAllocations: [
        { sourceBatchId: "b1", amountYuan: "100.0000" },
        { sourceBatchId: "b2", amountYuan: "20.5000" }
      ]
    });

    expect(() =>
      normalizeStandaloneBankFeeInput(
        {
          scopeKey: "company:comp-1",
          openingTreatment: "included_in_opening",
          feeCategory: "sms_fee",
          amountYuan: "10",
          occurredOn: "2026-12-01",
          evidenceReference: "历史扣费",
          feeSourceAllocations: [{ sourceBatchId: "b1", amountYuan: "10" }]
        },
        NOW
      )
    ).toThrow("不能填写资金来源扣减分摊");

    expect(() =>
      normalizeStandaloneBankFeeInput(
        {
          scopeKey: "company:comp-1",
          feeCategory: "sms_fee",
          amountYuan: "10",
          occurredOn: "2026-12-15",
          evidenceReference: "未来日期"
        },
        NOW
      )
    ).toThrow(BadRequestException);

    expect(() =>
      normalizeManualFeeSourceAllocations(
        [{ sourceBatchId: "b1", amountYuan: "9.0000" }],
        1000n
      )
    ).toThrow("合计必须严格等于");
  });

  it("normalizes attached bank fee input (zero skipped, negative rejected, positive defaults)", () => {
    expect(
      normalizeAttachedBankFeeInput(
        {
          sourceBusinessType: "contract_payment_execution",
          sourceBusinessId: "exec-1",
          bankFeeCents: 0n,
          occurredOn: "2026-12-14"
        },
        NOW
      )
    ).toEqual({ enabled: false });

    expect(
      normalizeAttachedBankFeeInput(
        {
          sourceBusinessType: "contract_payment_execution",
          sourceBusinessId: "exec-1",
          bankFeeCents: undefined,
          occurredOn: "2026-12-14"
        },
        NOW
      )
    ).toEqual({ enabled: false });

    expect(() =>
      normalizeAttachedBankFeeInput(
        {
          sourceBusinessType: "contract_payment_execution",
          sourceBusinessId: "exec-1",
          bankFeeCents: -100n,
          occurredOn: "2026-12-14"
        },
        NOW
      )
    ).toThrow(BadRequestException);

    const enabled = normalizeAttachedBankFeeInput(
      {
        sourceBusinessType: "expense_claim_payment_batch",
        sourceBusinessId: "batch-pay-1",
        sourceBusinessCodeSnapshot: "PLFK-20261214-001",
        bankFeeCents: "1525",
        occurredOn: "2026-12-14"
      },
      NOW
    );
    expect(enabled).toEqual({
      enabled: true,
      sourceBusinessType: "expense_claim_payment_batch",
      sourceBusinessId: "batch-pay-1",
      sourceBusinessCodeSnapshot: "PLFK-20261214-001",
      feeCategory: "transfer_fee",
      openingTreatment: "post_opening_deduct",
      amountCents: 1525n,
      amountYuan4: "15.2500",
      amountYuan2: "15.25",
      occurredOn: "2026-12-14",
      evidenceReference: "随单批量报销付款手续费 · 关联单据 PLFK-20261214-001"
    });
  });

  it("translates BankFeeAllocationError codes into NestJS HTTP exceptions and builds stable fingerprints", () => {
    expect(() =>
      translateBankFeeAllocationError(
        new BankFeeAllocationError("INSUFFICIENT_BALANCE", "余额不足")
      )
    ).toThrow(ConflictException);
    expect(() =>
      translateBankFeeAllocationError(
        new BankFeeAllocationError("MANUAL_ALLOCATION_INVALID", "手工金额错误")
      )
    ).toThrow(BadRequestException);

    const fp1 = buildBankFeePayloadFingerprint({ a: 1, b: "x" });
    const fp2 = buildBankFeePayloadFingerprint({ a: 1, b: "x" });
    expect(fp1).toHaveLength(64);
    expect(fp1).toBe(fp2);
  });
});

describe("bank-fee reversal eligibility, cross-correction block, and restoration", () => {
  const currentConfirmed = {
    id: "reg-v6",
    version: 6,
    balanceYuan: new Prisma.Decimal("85.0000"),
    sources: [
      {
        id: "b1-v6",
        lineNo: 1,
        amountYuan: new Prisma.Decimal("0.0000"),
        sourceStatus: "known",
        sourceName: "公司日常",
        projectStatus: "company_daily",
        projectId: null
      },
      {
        id: "b2-v6",
        lineNo: 2,
        amountYuan: new Prisma.Decimal("85.0000"),
        sourceStatus: "pending",
        sourceName: null,
        projectStatus: "pending",
        projectId: null
      }
    ]
  };
  const lineageBatches = [
    { id: "b1-v4", previousSourceBatchId: null },
    { id: "b2-v4", previousSourceBatchId: null },
    { id: "b1-v5", previousSourceBatchId: "b1-v4" },
    { id: "b2-v5", previousSourceBatchId: "b2-v4" },
    { id: "b1-v6", previousSourceBatchId: "b1-v5" },
    { id: "b2-v6", previousSourceBatchId: "b2-v5" }
  ];
  const allocations = [
    { sourceBatchId: "b1-v4", amountYuan: new Prisma.Decimal("10.0050") },
    { sourceBatchId: "b2-v4", amountYuan: new Prisma.Decimal("4.9950") }
  ];

  it("allows included_in_opening reversal without balance restoration", () => {
    const evalRes = evaluateBankFeeReversalEligibility({
      status: "confirmed",
      openingTreatment: "included_in_opening",
      currentConfirmed: null,
      pendingReview: false,
      lineageBatches: [],
      originRegistrationVersion: null,
      maxConfirmedCorrectionVersion: null,
      allocations: [],
      expectedFeeYuan: "15.0000"
    });
    expect(evalRes).toEqual({
      reversible: true,
      blockedReason: null,
      requiresBalanceRestore: false,
      targetRestorations: []
    });
  });

  it("blocks reversal across subsequent confirmed correction or pending correction or split batch", () => {
    const crossCorrection = evaluateBankFeeReversalEligibility({
      status: "confirmed",
      openingTreatment: "post_opening_deduct",
      currentConfirmed,
      pendingReview: false,
      lineageBatches,
      originRegistrationVersion: 5,
      maxConfirmedCorrectionVersion: 6,
      allocations,
      expectedFeeYuan: "15.0000"
    });
    expect(crossCorrection.reversible).toBe(false);
    expect(crossCorrection.blockedReason).toBe(BANK_FEE_CORRECTION_BLOCKED_MESSAGE);

    const pendingBlock = evaluateBankFeeReversalEligibility({
      status: "confirmed",
      openingTreatment: "post_opening_deduct",
      currentConfirmed,
      pendingReview: true,
      lineageBatches,
      originRegistrationVersion: 5,
      maxConfirmedCorrectionVersion: 4,
      allocations,
      expectedFeeYuan: "15.0000"
    });
    expect(pendingBlock.reversible).toBe(false);
    expect(pendingBlock.blockedReason).toContain("待复核余额更正");

    const splitBlock = evaluateBankFeeReversalEligibility({
      status: "confirmed",
      openingTreatment: "post_opening_deduct",
      currentConfirmed: {
        ...currentConfirmed,
        sources: [
          ...currentConfirmed.sources,
          {
            id: "b1-v6-split",
            lineNo: 3,
            amountYuan: new Prisma.Decimal("0.0000"),
            sourceStatus: "known",
            sourceName: "拆分",
            projectStatus: "company_daily",
            projectId: null
          }
        ]
      },
      pendingReview: false,
      lineageBatches: [
        ...lineageBatches,
        { id: "b1-v6-split", previousSourceBatchId: "b1-v5" }
      ],
      originRegistrationVersion: 5,
      maxConfirmedCorrectionVersion: 4,
      allocations,
      expectedFeeYuan: "15.0000"
    });
    expect(splitBlock.reversible).toBe(false);
    expect(splitBlock.blockedReason).toContain("已拆分");
  });

  it("traces descendant batches and restores exact 4-decimal balance conservation", () => {
    const evalOk = evaluateBankFeeReversalEligibility({
      status: "confirmed",
      openingTreatment: "post_opening_deduct",
      currentConfirmed,
      pendingReview: false,
      lineageBatches,
      originRegistrationVersion: 5,
      maxConfirmedCorrectionVersion: 4,
      allocations,
      expectedFeeYuan: "15.0000"
    });
    expect(evalOk).toEqual({
      reversible: true,
      blockedReason: null,
      requiresBalanceRestore: true,
      targetRestorations: [
        {
          originalSourceBatchId: "b1-v4",
          targetBatchId: "b1-v6",
          amountYuan: "10.0050"
        },
        {
          originalSourceBatchId: "b2-v4",
          targetBatchId: "b2-v6",
          amountYuan: "4.9950"
        }
      ]
    });

    const restored = planBankFeeReversalBatchRestoration({
      currentConfirmed,
      targetRestorations: evalOk.targetRestorations,
      expectedFeeYuan: "15.0000"
    });
    expect(restored.nextBalanceYuan).toBe("100.0000");
    expect(restored.clonedSources).toEqual([
      expect.objectContaining({
        previousSourceBatchId: "b1-v6",
        amountYuan: "10.0050"
      }),
      expect.objectContaining({
        previousSourceBatchId: "b2-v6",
        amountYuan: "89.9950"
      })
    ]);
  });
});

describe("bank-fee query date range & annual/company summary helpers", () => {
  it("parses year & date range filters cleanly", () => {
    expect(parseBankFeeDateRangeQuery({ year: "2026" })).toEqual({
      dateFrom: "2026-01-01",
      dateTo: "2026-12-31"
    });
    expect(
      parseBankFeeDateRangeQuery({
        year: "2026",
        dateFrom: "2026-03-01",
        dateTo: "2026-06-30"
      })
    ).toEqual({
      dateFrom: "2026-03-01",
      dateTo: "2026-06-30"
    });
    expect(() =>
      parseBankFeeDateRangeQuery({ dateFrom: "2026-07-01", dateTo: "2026-06-30" })
    ).toThrow(BadRequestException);
    expect(() =>
      parseBankFeeDateRangeQuery({ year: "2026", dateFrom: "2027-01-01" })
    ).toThrow(BadRequestException);
  });

  it("summarizes confirmed bank fees by company, category, month, and openingTreatment", () => {
    const records = [
      {
        status: "confirmed",
        openingTreatment: "post_opening_deduct",
        entryMode: "attached_to_payment",
        feeCategory: "transfer_fee",
        companyEntityId: "c1",
        companyName: "甲公司",
        amountCents: 1500n,
        occurredOn: "2026-12-10"
      },
      {
        status: "confirmed",
        openingTreatment: "included_in_opening",
        entryMode: "standalone",
        feeCategory: "account_management_fee",
        companyEntityId: "c1",
        companyName: "甲公司",
        amountCents: 3000n,
        occurredOn: "2026-11-20"
      },
      {
        status: "reversed",
        openingTreatment: "post_opening_deduct",
        entryMode: "standalone",
        feeCategory: "sms_fee",
        companyEntityId: "c2",
        companyName: "乙公司",
        amountCents: 9999n,
        occurredOn: "2026-12-05"
      },
      {
        status: "pending_review",
        openingTreatment: "included_in_opening",
        entryMode: "standalone",
        feeCategory: "sms_fee",
        companyEntityId: "c2",
        companyName: "乙公司",
        amountCents: 888n,
        occurredOn: "2026-11-05"
      }
    ];

    const withOpening = summarizeBankFeeRecords(records, {
      includeIncludedInOpening: true
    });
    expect(withOpening.confirmedPostOpeningAmountYuan).toBe("15.00");
    expect(withOpening.confirmedIncludedInOpeningAmountYuan).toBe("30.00");
    expect(withOpening.totalConfirmedAmountYuan).toBe("45.00");
    expect(withOpening.totalConfirmedCount).toBe(2);
    expect(withOpening.byCompany).toHaveLength(1);
    expect(withOpening.byCategory.map((c) => c.feeCategory)).toEqual([
      "account_management_fee",
      "transfer_fee"
    ]);
    expect(withOpening.byMonth.map((m) => m.month)).toEqual([
      "2026-11",
      "2026-12"
    ]);

    const postOnly = summarizeBankFeeRecords(records, {
      includeIncludedInOpening: false
    });
    expect(postOnly.totalConfirmedAmountYuan).toBe("15.00");
    expect(postOnly.confirmedIncludedInOpeningAmountYuan).toBe("30.00");
    expect(postOnly.totalConfirmedCount).toBe(1);
    expect(postOnly.byCategory).toHaveLength(1);
  });
});
