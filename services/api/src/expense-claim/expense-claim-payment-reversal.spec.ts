import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { OPERATING_IMPACT_KINDS } from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ExpenseClaimService } from "./expense-claim.service";

const LOAN_FINAL_DISBURSEMENT_TEMPLATE = "expense_claim_loan_final_disbursement_a5";
const LOAN_FINAL_DISBURSEMENT_SUPERSEDED_TEMPLATE = `${LOAN_FINAL_DISBURSEMENT_TEMPLATE}__superseded`;

function buildExpenseReversalFixture(options?: {
  claimType?: string;
  claimStatus?: string;
  projectId?: string | null;
  companyPayableAmountCents?: bigint;
  fundedAmountCents?: bigint;
  executionAmountCents?: bigint;
  executionStatus?: "confirmed" | "reversed";
  accountKind?: "company" | "public_cash";
  openingTreatment?: "not_included" | "included_in_opening";
  actorRoles?: string[];
  custodianId?: string | null;
  existingRefundCount?: number;
  hasSubsequentCorrection?: boolean;
  hasPendingReview?: boolean;
  remainingConfirmedExecutions?: Array<{ id: string; amountCents: bigint }>;
  existingOperatingFact?: boolean;
  pdfDocuments?: Array<{ id: string; businessType: string; businessId: string; fileId: string; templateKey: string }>;
  archiveRecords?: Array<{ id: string; businessType: string; businessId: string; fileId: string; departmentScope: string }>;
}) {
  const actorRoles = options?.actorRoles ?? ["finance_director"];
  const accountKind = options?.accountKind ?? "company";
  const openingTreatment = options?.openingTreatment ?? "not_included";
  const execAmountCents = options?.executionAmountCents ?? 15000n;
  const claim = {
    id: "claim-1",
    code: "BX-2026-001",
    claimType: options?.claimType ?? "reimbursement",
    status: options?.claimStatus ?? "paid",
    projectId: options?.projectId === undefined ? "proj-1" : options.projectId,
    companyEntityId: "co-a",
    companyPayableAmountCents: options?.companyPayableAmountCents ?? 15000n,
    fundedAmountCents: options?.fundedAmountCents ?? 15000n
  };

  const execution = {
    id: "exec-1",
    expenseClaimId: "claim-1",
    amountCents: execAmountCents,
    status: options?.executionStatus ?? "confirmed",
    reversedAt: options?.executionStatus === "reversed" ? new Date("2026-12-17T08:00:00Z") : null,
    reversedByUserId: options?.executionStatus === "reversed" ? "u-fd" : null,
    reversalReason: options?.executionStatus === "reversed" ? "已冲销原因" : null,
    reversalRegistrationId: options?.executionStatus === "reversed" ? "reg-rev-existing" : null,
    reversalIdempotencyKey: options?.executionStatus === "reversed" ? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" : null,
    registeredOperationalPayment: {
      id: "op-1",
      accountId: "acc-1",
      registrationId: openingTreatment === "included_in_opening" ? null : "reg-2",
      openingTreatment,
      actualPayerCompanyId: accountKind === "public_cash" ? null : "co-a",
      allocations:
        openingTreatment === "included_in_opening"
          ? []
          : [
              { paymentId: "op-1", sourceBatchId: "sb-v1-a", amountCents: 10000n },
              { paymentId: "op-1", sourceBatchId: "sb-v1-b", amountCents: 5000n }
            ],
      registration: openingTreatment === "included_in_opening" ? null : { id: "reg-2", version: 2 },
      account: {
        id: "acc-1",
        kind: accountKind,
        publicCashCustody:
          accountKind === "public_cash"
            ? { currentCustodianId: options?.custodianId ?? "u-comp" }
            : null
      },
      repayments: [],
      expensePublicCashCosts: []
    }
  };

  const createdRegs: Array<Record<string, unknown>> = [];
  let createdBatches: Array<Record<string, unknown>> = [];
  let updatedExec: Record<string, unknown> | null = null;
  let updatedClaim: Record<string, unknown> | null = null;
  const pdfDocuments = [...(options?.pdfDocuments ?? [])];
  const archiveRecords = [...(options?.archiveRecords ?? [])];
  const fileObjects = new Map<string, { id: string; storageStatus: string }>(
    [
      ...pdfDocuments.map((row) => [row.fileId, { id: row.fileId, storageStatus: "active" }] as const),
      ...archiveRecords.map((row) => [row.fileId, { id: row.fileId, storageStatus: "active" }] as const)
    ]
  );

  const currentConfirmedReg = {
    id: "reg-3",
    accountId: "acc-1",
    version: 3,
    status: "confirmed",
    asOfDate: "2026-12-10",
    balanceYuan: new Prisma.Decimal("850.0000"),
    coveredExecutionIds: [],
    sources: [
      {
        id: "sb-v3-a",
        lineNo: 1,
        sourceStatus: "known",
        sourceName: "自有资金A",
        projectStatus: "project",
        projectId: "proj-1",
        amountYuan: new Prisma.Decimal("500.0000")
      },
      {
        id: "sb-v3-b",
        lineNo: 2,
        sourceStatus: "known",
        sourceName: "自有资金B",
        projectStatus: "company_daily",
        projectId: null,
        amountYuan: new Prisma.Decimal("350.0000")
      }
    ]
  };

  const tx = {
    $queryRaw: jest.fn().mockImplementation(async () => [{ ...claim }]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findUnique: jest.fn().mockResolvedValue({ isActive: true })
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(actorRoles.map((_, idx) => ({ positionId: `pos-${idx}` })))
    },
    position: {
      findMany: jest.fn().mockResolvedValue(actorRoles.map((role, idx) => ({ id: `pos-${idx}`, key: role })))
    },
    expenseClaimPaymentExecution: {
      findFirst: jest.fn().mockResolvedValue(execution),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        updatedExec = { ...execution, ...data };
        return updatedExec;
      }),
      findMany: jest.fn().mockResolvedValue(options?.remainingConfirmedExecutions ?? [])
    },
    paymentExecutionRefund: {
      count: jest.fn().mockResolvedValue(options?.existingRefundCount ?? 0),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
    },
    registeredFundAccount: {
      update: jest.fn().mockResolvedValue({ id: "acc-1" })
    },
    fundAccountBalanceRegistration: {
      findFirst: jest.fn().mockImplementation(async ({ where }: { where?: { status?: string; kind?: string } }) => {
        if (where?.status === "pending_review") {
          return options?.hasPendingReview ? { id: "reg-pending" } : null;
        }
        if (where?.kind === "correction") {
          return options?.hasSubsequentCorrection ? { id: "reg-corr" } : null;
        }
        return currentConfirmedReg;
      }),
      findFirstOrThrow: jest.fn().mockResolvedValue({ id: "reg-3", version: 3 }),
      create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        const rec = { id: "reg-exp-rev-1", ...data };
        createdRegs.push(rec);
        return rec;
      })
    },
    fundAccountSourceBatch: {
      findMany: jest.fn().mockImplementation(async ({ where }: { where?: { registrationId?: string } }) => {
        if (where?.registrationId === "reg-2") {
          return [
            { id: "sb-v2-a", previousSourceBatchId: "sb-v1-a" },
            { id: "sb-v2-b", previousSourceBatchId: "sb-v1-b" }
          ];
        }
        return [
          { id: "sb-v2-a", previousSourceBatchId: "sb-v1-a" },
          { id: "sb-v2-b", previousSourceBatchId: "sb-v1-b" },
          { id: "sb-v3-a", previousSourceBatchId: "sb-v2-a" },
          { id: "sb-v3-b", previousSourceBatchId: "sb-v2-b" }
        ];
      }),
      createMany: jest.fn().mockImplementation(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        createdBatches = data;
        return { count: data.length };
      })
    },
    expenseClaim: {
      findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
        where.id === claim.id ? { ...claim, ...(updatedClaim ?? {}) } : null
      ),
      update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        updatedClaim = { ...claim, ...data };
        Object.assign(claim, data);
        return updatedClaim;
      })
    },
    pdfDocument: {
      findMany: jest.fn().mockImplementation(async ({ where }: { where?: { businessType?: string; businessId?: string; templateKey?: { in?: string[] } } }) =>
        pdfDocuments.filter(
          (row) =>
            (!where?.businessType || row.businessType === where.businessType) &&
            (!where?.businessId || row.businessId === where.businessId) &&
            (!where?.templateKey?.in || where.templateKey.in.includes(row.templateKey))
        )
      ),
      findFirst: jest.fn().mockImplementation(async ({ where }: { where?: { businessType?: string; businessId?: string; templateKey?: string } }) =>
        pdfDocuments.find(
          (row) =>
            (!where?.businessType || row.businessType === where.businessType) &&
            (!where?.businessId || row.businessId === where.businessId) &&
            (!where?.templateKey || row.templateKey === where.templateKey)
        ) ?? null
      ),
      create: jest.fn().mockImplementation(async ({ data }: { data: { businessType: string; businessId: string; fileId: string; templateKey: string } }) => {
        const created = { id: `pdf-new-${pdfDocuments.length + 1}`, ...data };
        pdfDocuments.push(created);
        return created;
      }),
      updateMany: jest.fn().mockImplementation(
        async ({
          where,
          data
        }: {
          where?: { id?: { in?: string[] }; businessType?: string; businessId?: string; templateKey?: string | { in?: string[] } };
          data: { templateKey?: string };
        }) => {
          let count = 0;
          for (const row of pdfDocuments) {
            const templateMatches =
              !where?.templateKey ||
              (typeof where.templateKey === "string"
                ? row.templateKey === where.templateKey
                : !where.templateKey.in || where.templateKey.in.includes(row.templateKey));
            const matches =
              (!where?.id?.in || where.id.in.includes(row.id)) &&
              (!where?.businessType || row.businessType === where.businessType) &&
              (!where?.businessId || row.businessId === where.businessId) &&
              templateMatches;
            if (matches) {
              if (data.templateKey !== undefined) row.templateKey = data.templateKey;
              count += 1;
            }
          }
          return { count };
        }
      ),
      delete: jest.fn(),
      deleteMany: jest.fn()
    },
    archiveRecord: {
      findMany: jest.fn().mockImplementation(async ({ where }: { where?: { businessType?: string; businessId?: string; fileId?: { in?: string[] } } }) =>
        archiveRecords.filter(
          (row) =>
            (!where?.businessType || row.businessType === where.businessType) &&
            (!where?.businessId || row.businessId === where.businessId) &&
            (!where?.fileId?.in || where.fileId.in.includes(row.fileId))
        )
      ),
      create: jest.fn().mockImplementation(async ({ data }: { data: { businessType: string; businessId: string; fileId: string; departmentScope: string } }) => {
        const created = { id: `arch-new-${archiveRecords.length + 1}`, ...data };
        archiveRecords.push(created);
        return created;
      }),
      updateMany: jest.fn().mockImplementation(
        async ({
          where,
          data
        }: {
          where?: { id?: { in?: string[] }; businessType?: string; businessId?: string };
          data: { businessType?: string };
        }) => {
          let count = 0;
          for (const row of archiveRecords) {
            const matches =
              (!where?.id?.in || where.id.in.includes(row.id)) &&
              (!where?.businessType || row.businessType === where.businessType) &&
              (!where?.businessId || row.businessId === where.businessId);
            if (matches) {
              if (data.businessType !== undefined) row.businessType = data.businessType;
              count += 1;
            }
          }
          return { count };
        }
      ),
      delete: jest.fn(),
      deleteMany: jest.fn()
    },
    fileObject: {
      delete: jest.fn(),
      deleteMany: jest.fn()
    },
    operatingFact: {
      findUnique: jest.fn().mockImplementation(async ({ where }: { where: { sourceType_sourceBusinessId: { sourceBusinessId: string } } }) => {
        if (!options?.existingOperatingFact) return null;
        if (where.sourceType_sourceBusinessId.sourceBusinessId === "exec-1") {
          return {
            id: "fact-orig-1",
            amountCents: execAmountCents,
            affiliateAssignmentId: "aff-1",
            affiliateBusinessPartyVersionId: "bpv-1",
            affiliateNameSnapshot: "施工企业甲",
            affiliateCreditCodeSnapshot: "91000000000000001X",
            operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00Z"),
            impacts: [
              {
                sourceImpactKey: "payable:claim-1",
                impactKind: "payable_decrease",
                amountCents: execAmountCents,
                direction: "decrease",
                subjectRole: "payee",
                subjectKind: "employee",
                subjectId: "emp-1"
              },
              {
                sourceImpactKey:
                  accountKind === "public_cash"
                    ? "public_cash_funds_decrease"
                    : "company_project_funds_decrease",
                impactKind:
                  accountKind === "public_cash"
                    ? "public_cash_funds_decrease"
                    : "company_project_funds_decrease",
                amountCents: execAmountCents,
                direction: "decrease",
                subjectRole: "actual_payer",
                subjectKind: accountKind === "public_cash" ? "public_cash" : "participating_company",
                subjectId: accountKind === "public_cash" ? "public_cash" : "co-a"
              }
            ]
          };
        }
        return null;
      })
    }
  };

  const prisma = {
    $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    expenseClaim: tx.expenseClaim,
    pdfDocument: tx.pdfDocument,
    archiveRecord: tx.archiveRecord,
    expenseClaimPaymentExecution: tx.expenseClaimPaymentExecution,
    paymentExecutionRefund: {
      ...tx.paymentExecutionRefund,
      findMany: jest.fn().mockResolvedValue([])
    },
    employeeProjectLoanEntry: {
      findMany: jest.fn().mockResolvedValue([])
    },
    project: {
      findUnique: jest.fn().mockResolvedValue({ code: "XM-001", name: "示范项目" })
    },
    registeredFundAccount: {
      findMany: jest.fn().mockResolvedValue([])
    }
  };
  const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const files = {
    uploadPrivateFile: jest.fn().mockImplementation(async ({ originalName }: { originalName: string }) => {
      const id = `file-regenerated-${fileObjects.size + 1}`;
      fileObjects.set(id, { id, storageStatus: "active" });
      return { id, originalName };
    })
  };
  const operatingLedger = { appendConfirmedSourceInTransaction: jest.fn().mockResolvedValue({ id: "fact-rev-1" }) };

  const service = new ExpenseClaimService(
    prisma as never,
    {} as never,
    audit as never,
    auth as never,
    undefined,
    files as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    operatingLedger as never
  );

  return {
    service,
    prisma,
    tx,
    auth,
    audit,
    files,
    operatingLedger,
    claim,
    pdfDocuments,
    archiveRecords,
    fileObjects,
    getCreatedRegs: () => createdRegs,
    getCreatedBatches: () => createdBatches,
    getUpdatedExec: () => updatedExec,
    getUpdatedClaim: () => updatedClaim
  };
}

describe("ExpenseClaimService - reversePaymentExecution", () => {
  it("reverses a company-paid reimbursement execution, restores balance/descendant batches, reverts claim status, appends operating reversal, and records audit", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      accountKind: "company",
      openingTreatment: "not_included",
      existingOperatingFact: true
    });

    const result = await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "付款账户录错需重新付款",
      confirmationPassword: "secret",
      expectedRegistrationId: "reg-3",
      idempotencyKey: "11111111-1111-4111-8111-111111111111"
    });

    expect(result).toEqual({
      executionId: "exec-1",
      expenseClaimId: "claim-1",
      paidAmountCents: "0",
      status: "approved_pending_payment",
      reversalRegistrationId: "reg-exp-rev-1",
      replayed: false
    });
    expect(fixture.auth.confirmPassword).toHaveBeenCalledWith("u-fd", "secret");
    expect(fixture.getCreatedRegs()).toHaveLength(1);
    expect(fixture.getCreatedRegs()[0]).toMatchObject({
      kind: "expense_payment_reversal",
      status: "confirmed",
      accountId: "acc-1",
      previousRegistrationId: "reg-3",
      version: 4
    });
    expect((fixture.getCreatedRegs()[0]!.balanceYuan as Prisma.Decimal).toFixed(4)).toBe("1000.0000");
    expect((fixture.getCreatedBatches()[0]!.amountYuan as Prisma.Decimal).toFixed(4)).toBe("600.0000");
    expect((fixture.getCreatedBatches()[1]!.amountYuan as Prisma.Decimal).toFixed(4)).toBe("400.0000");
    expect(fixture.getUpdatedExec()).toMatchObject({
      status: "reversed",
      reversedByUserId: "u-fd",
      reversalReason: "付款账户录错需重新付款",
      reversalRegistrationId: "reg-exp-rev-1"
    });
    expect(fixture.getUpdatedClaim()).toMatchObject({
      fundedAmountCents: 0n,
      status: "approved_pending_payment"
    });
    expect(fixture.operatingLedger.appendConfirmedSourceInTransaction).toHaveBeenCalledWith(
      fixture.tx,
      expect.objectContaining({
        adjustsFactId: "fact-orig-1",
        direction: "inflow",
        amountCents: 15000n,
        impacts: [
          expect.objectContaining({
            sourceImpactKey: "payable:claim-1",
            impactKind: "payable_decrease",
            amountCents: 15000n,
            direction: "increase"
          }),
          expect.objectContaining({
            sourceImpactKey: "company_project_funds_decrease",
            impactKind: "company_project_funds_decrease",
            amountCents: 15000n,
            direction: "increase"
          })
        ]
      }),
      "u-fd",
      "reversal"
    );
  });

  it("P0-8: preserves originalFact debtor/actualPayer/payee subjects and inherits included_in_opening openingTreatment on bank & public_cash reversals", async () => {
    // 1. Bank reversal preserves originalFact debtorSubject (cross-company proxy payment: company B paid for company A)
    const bankProxy = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      accountKind: "company",
      openingTreatment: "not_included",
      existingOperatingFact: true
    });
    bankProxy.tx.operatingFact.findUnique.mockImplementation(
      async ({ where }: { where: { sourceType_sourceBusinessId: { sourceBusinessId: string } } }) => {
        if (where.sourceType_sourceBusinessId.sourceBusinessId === "exec-1") {
          return {
            id: "fact-orig-bank-proxy",
            amountCents: 15000n,
            affiliateAssignmentId: "aff-1",
            affiliateBusinessPartyVersionId: "bpv-1",
            affiliateNameSnapshot: "施工企业甲",
            affiliateCreditCodeSnapshot: "91000000000000001X",
            operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00Z"),
            debtorSubjectKind: "participating_company",
            debtorSubjectId: "co-debtor-a",
            actualPayerSubjectKind: "participating_company",
            actualPayerSubjectId: "co-payer-b",
            payeeSubjectKind: "employee",
            payeeSubjectId: "emp-1",
            sourceSnapshot: { formalStatus: "confirmed", expenseClaimId: "claim-1" },
            impacts: [
              {
                sourceImpactKey: "payable:claim-1",
                impactKind: "payable_decrease",
                amountCents: 15000n,
                direction: "decrease",
                subjectRole: "payee",
                subjectKind: "employee",
                subjectId: "emp-1"
              },
              {
                sourceImpactKey: "company_project_funds_decrease",
                impactKind: "company_project_funds_decrease",
                amountCents: 15000n,
                direction: "decrease",
                subjectRole: "actual_payer",
                subjectKind: "participating_company",
                subjectId: "co-payer-b"
              }
            ]
          };
        }
        return null;
      }
    );

    await bankProxy.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "跨公司代付退票冲销",
      confirmationPassword: "secret",
      expectedRegistrationId: "reg-3",
      idempotencyKey: "11111111-1111-4111-8111-111111111191"
    });

    expect(bankProxy.operatingLedger.appendConfirmedSourceInTransaction).toHaveBeenCalledWith(
      bankProxy.tx,
      expect.objectContaining({
        sourceVersion: 2,
        adjustsFactId: "fact-orig-bank-proxy",
        direction: "inflow",
        subjects: {
          debtor: { kind: "participating_company", id: "co-debtor-a" },
          actualPayer: { kind: "participating_company", id: "co-payer-b" },
          payee: { kind: "employee", id: "emp-1" }
        },
        sourceSnapshot: expect.objectContaining({
          claimId: "claim-1",
          expenseClaimId: "claim-1",
          executionId: "exec-1",
          originalOperatingFactId: "fact-orig-bank-proxy"
        })
      }),
      "u-fd",
      "reversal"
    );
    const bankSnapshot = bankProxy.operatingLedger.appendConfirmedSourceInTransaction.mock.calls[0]![1].sourceSnapshot;
    expect(bankSnapshot).not.toHaveProperty("openingTreatment");

    // 2. included_in_opening bank reversal inherits openingTreatment and preserves subjects even when originalFact only has payable_decrease impact
    const bankOpening = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      accountKind: "company",
      openingTreatment: "included_in_opening",
      existingOperatingFact: true
    });
    bankOpening.tx.operatingFact.findUnique.mockImplementation(
      async ({ where }: { where: { sourceType_sourceBusinessId: { sourceBusinessId: string } } }) => {
        if (where.sourceType_sourceBusinessId.sourceBusinessId === "exec-1") {
          return {
            id: "fact-orig-opening-bank",
            amountCents: 15000n,
            affiliateAssignmentId: "aff-1",
            affiliateBusinessPartyVersionId: "bpv-1",
            affiliateNameSnapshot: "施工企业甲",
            affiliateCreditCodeSnapshot: "91000000000000001X",
            operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00Z"),
            debtorSubjectKind: "participating_company",
            debtorSubjectId: "co-a",
            actualPayerSubjectKind: "participating_company",
            actualPayerSubjectId: "co-a",
            payeeSubjectKind: "employee",
            payeeSubjectId: "emp-1",
            sourceSnapshot: {
              formalStatus: "confirmed",
              expenseClaimId: "claim-1",
              openingTreatment: "included_in_opening"
            },
            impacts: [
              {
                sourceImpactKey: "payable:claim-1",
                impactKind: "payable_decrease",
                amountCents: 15000n,
                direction: "decrease",
                subjectRole: "payee",
                subjectKind: "employee",
                subjectId: "emp-1"
              }
            ]
          };
        }
        return null;
      }
    );

    await bankOpening.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "期初已含对公实付重复冲销",
      confirmationPassword: "secret",
      idempotencyKey: "11111111-1111-4111-8111-111111111192"
    });

    expect(bankOpening.operatingLedger.appendConfirmedSourceInTransaction).toHaveBeenCalledWith(
      bankOpening.tx,
      expect.objectContaining({
        sourceVersion: 2,
        adjustsFactId: "fact-orig-opening-bank",
        subjects: {
          debtor: { kind: "participating_company", id: "co-a" },
          actualPayer: { kind: "participating_company", id: "co-a" },
          payee: { kind: "employee", id: "emp-1" }
        },
        sourceSnapshot: expect.objectContaining({
          claimId: "claim-1",
          expenseClaimId: "claim-1",
          openingTreatment: "included_in_opening"
        }),
        impacts: [
          expect.objectContaining({
            impactKind: "payable_decrease",
            direction: "increase",
            amountCents: 15000n
          })
        ]
      }),
      "u-fd",
      "reversal"
    );

    // 3. included_in_opening public_cash reversal preserves actualPayer=public_cash & inherits openingTreatment without funds impact
    const cashOpening = buildExpenseReversalFixture({
      actorRoles: ["comprehensive_director"],
      accountKind: "public_cash",
      custodianId: "u-comp",
      openingTreatment: "included_in_opening",
      existingOperatingFact: true
    });
    cashOpening.tx.operatingFact.findUnique.mockImplementation(
      async ({ where }: { where: { sourceType_sourceBusinessId: { sourceBusinessId: string } } }) => {
        if (where.sourceType_sourceBusinessId.sourceBusinessId === "exec-1") {
          return {
            id: "fact-orig-opening-cash",
            amountCents: 15000n,
            affiliateAssignmentId: "aff-1",
            affiliateBusinessPartyVersionId: "bpv-1",
            affiliateNameSnapshot: "施工企业甲",
            affiliateCreditCodeSnapshot: "91000000000000001X",
            operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00Z"),
            debtorSubjectKind: null,
            debtorSubjectId: null,
            actualPayerSubjectKind: "public_cash",
            actualPayerSubjectId: "public_cash",
            payeeSubjectKind: "employee",
            payeeSubjectId: "emp-1",
            sourceSnapshot: {
              formalStatus: "confirmed",
              expenseClaimId: "claim-1",
              openingTreatment: "included_in_opening"
            },
            impacts: [
              {
                sourceImpactKey: "payable:claim-1",
                impactKind: "payable_decrease",
                amountCents: 15000n,
                direction: "decrease",
                subjectRole: "payee",
                subjectKind: "employee",
                subjectId: "emp-1"
              }
            ]
          };
        }
        return null;
      }
    );

    await cashOpening.service.reversePaymentExecution("claim-1", "exec-1", "u-comp", {
      reason: "期初已含公共现金实付重复冲销",
      confirmationPassword: "secret",
      idempotencyKey: "11111111-1111-4111-8111-111111111193"
    });

    expect(cashOpening.operatingLedger.appendConfirmedSourceInTransaction).toHaveBeenCalledWith(
      cashOpening.tx,
      expect.objectContaining({
        sourceVersion: 2,
        adjustsFactId: "fact-orig-opening-cash",
        subjects: {
          actualPayer: { kind: "public_cash", id: "public_cash" },
          payee: { kind: "employee", id: "emp-1" }
        },
        sourceSnapshot: expect.objectContaining({
          claimId: "claim-1",
          expenseClaimId: "claim-1",
          openingTreatment: "included_in_opening"
        })
      }),
      "u-comp",
      "reversal"
    );
  });

  it("checks audit and pdf retention on standard company reversal", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      accountKind: "company",
      openingTreatment: "not_included",
      existingOperatingFact: true
    });
    await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "付款账户录错需重新付款",
      confirmationPassword: "secret",
      expectedRegistrationId: "reg-3",
      idempotencyKey: "11111111-1111-4111-8111-111111111199"
    });
    expect(fixture.audit.record).toHaveBeenCalledWith(
      fixture.tx,
      expect.objectContaining({
        action: "expense_claim.reimbursement.payment.reverse",
        businessId: "claim-1"
      })
    );
    expect(fixture.tx.pdfDocument.updateMany).not.toHaveBeenCalled();
    expect(fixture.tx.archiveRecord.updateMany).not.toHaveBeenCalled();
    expect(fixture.tx.pdfDocument.delete).not.toHaveBeenCalled();
    expect(fixture.tx.pdfDocument.deleteMany).not.toHaveBeenCalled();
    expect(fixture.tx.archiveRecord.delete).not.toHaveBeenCalled();
    expect(fixture.tx.archiveRecord.deleteMany).not.toHaveBeenCalled();
    expect(fixture.audit.record).not.toHaveBeenCalledWith(
      fixture.tx,
      expect.objectContaining({
        action: "expense_claim.reimbursement.final_pdf.invalidate"
      })
    );
  });

  it("reverses included_in_opening reimbursement execution without touching fund account balance", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      accountKind: "company",
      openingTreatment: "included_in_opening"
    });

    const result = await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "历史补登重复冲销",
      confirmationPassword: "secret",
      idempotencyKey: "22222222-2222-4222-8222-222222222222"
    });

    expect(result).toMatchObject({
      status: "approved_pending_payment",
      paidAmountCents: "0",
      reversalRegistrationId: null
    });
    expect(fixture.getCreatedRegs()).toHaveLength(0);
    expect(fixture.tx.fundAccountBalanceRegistration.create).not.toHaveBeenCalled();
    expect(fixture.getUpdatedExec()).toMatchObject({
      status: "reversed",
      reversalRegistrationId: null
    });
  });

  it("reverts claim to partially_paid when another confirmed execution remains", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      companyPayableAmountCents: 30000n,
      fundedAmountCents: 30000n,
      executionAmountCents: 15000n,
      remainingConfirmedExecutions: [{ id: "exec-2", amountCents: 15000n }]
    });

    const result = await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "第二笔录错冲销",
      confirmationPassword: "secret",
      idempotencyKey: "33333333-3333-4333-8333-333333333333"
    });

    expect(result).toMatchObject({
      paidAmountCents: "15000",
      status: "partially_paid"
    });
  });

  it("allows active comprehensive_director custodian to reverse public_cash reimbursement payment", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["comprehensive_director"],
      accountKind: "public_cash",
      custodianId: "u-comp"
    });

    const result = await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-comp", {
      reason: "公共现金录重冲销",
      confirmationPassword: "secret",
      idempotencyKey: "44444444-4444-4444-8444-444444444444"
    });

    expect(result.reversalRegistrationId).toBe("reg-exp-rev-1");
    expect(fixture.getCreatedRegs()[0]).toMatchObject({ kind: "expense_payment_reversal" });
  });

  it("emits valid canonical impactKind public_cash_funds_decrease with inverted direction (never undefined public_cash_funds_increase) on public_cash operating reversal", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["comprehensive_director"],
      accountKind: "public_cash",
      custodianId: "u-comp",
      existingOperatingFact: true
    });

    await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-comp", {
      reason: "公共现金实付冲销校验",
      confirmationPassword: "secret",
      expectedRegistrationId: "reg-3",
      idempotencyKey: "44444444-4444-4444-8444-444444444445"
    });

    expect(fixture.operatingLedger.appendConfirmedSourceInTransaction).toHaveBeenCalledTimes(1);
    const [, reversalInput, , entryKind] =
      fixture.operatingLedger.appendConfirmedSourceInTransaction.mock.calls[0];
    expect(entryKind).toBe("reversal");
    expect(reversalInput.impacts).toEqual([
      expect.objectContaining({
        sourceImpactKey: "payable:claim-1",
        impactKind: "payable_decrease",
        amountCents: 15000n,
        direction: "increase",
        subjectRole: "payee",
        subject: { kind: "employee", id: "emp-1" }
      }),
      expect.objectContaining({
        sourceImpactKey: "public_cash_funds_decrease",
        impactKind: "public_cash_funds_decrease",
        amountCents: 15000n,
        direction: "increase",
        subjectRole: "actual_payer",
        subject: { kind: "public_cash", id: "public_cash" }
      })
    ]);
    const validKinds = new Set<string>(OPERATING_IMPACT_KINDS);
    for (const impact of reversalInput.impacts) {
      expect(validKinds.has(impact.impactKind)).toBe(true);
      expect(impact.impactKind).not.toBe("public_cash_funds_increase");
    }
  });

  it("enforces strict account boundary: blocks finance_director on public_cash and blocks comprehensive_director on company account", async () => {
    const fdOnCash = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      accountKind: "public_cash",
      custodianId: "u-comp"
    });
    await expect(
      fdOnCash.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
        reason: "财务主管不能冲公共现金",
        confirmationPassword: "secret",
        idempotencyKey: "55555555-5555-4555-8555-555555555555"
      })
    ).rejects.toThrow(ForbiddenException);

    const compOnCompany = buildExpenseReversalFixture({
      actorRoles: ["comprehensive_director"],
      accountKind: "company"
    });
    await expect(
      compOnCompany.service.reversePaymentExecution("claim-1", "exec-1", "u-comp", {
        reason: "综合部主管不能冲对公户",
        confirmationPassword: "secret",
        idempotencyKey: "66666666-6666-4666-8666-666666666666"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("blocks reversal for incidental_expense, executions with active refunds, and executions crossed by confirmed correction", async () => {
    const incidental = buildExpenseReversalFixture({ claimType: "incidental_expense" });
    await expect(
      incidental.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
        reason: "非报销单测试",
        confirmationPassword: "secret",
        idempotencyKey: "77777777-7777-4777-8777-777777777777"
      })
    ).rejects.toThrow(BadRequestException);

    const withRefund = buildExpenseReversalFixture({ existingRefundCount: 1 });
    await expect(
      withRefund.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
        reason: "已有退款测试",
        confirmationPassword: "secret",
        idempotencyKey: "88888888-8888-4888-8888-888888888888"
      })
    ).rejects.toThrow(ConflictException);

    const afterCorrection = buildExpenseReversalFixture({ hasSubsequentCorrection: true });
    await expect(
      afterCorrection.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
        reason: "跨核对更正测试",
        confirmationPassword: "secret",
        idempotencyKey: "99999999-9999-4999-8999-999999999999"
      })
    ).rejects.toThrow(ConflictException);
    expect(afterCorrection.tx.fundAccountBalanceRegistration.create).not.toHaveBeenCalled();
  });

  it("replays idempotently when the same actor resubmits an already reversed execution with identical key and reason", async () => {
    const fixture = buildExpenseReversalFixture({
      executionStatus: "reversed",
      claimStatus: "approved_pending_payment",
      fundedAmountCents: 0n
    });

    const result = await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "已冲销原因",
      confirmationPassword: "secret",
      idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    });

    expect(result).toEqual({
      executionId: "exec-1",
      expenseClaimId: "claim-1",
      paidAmountCents: "0",
      status: "approved_pending_payment",
      reversalRegistrationId: "reg-rev-existing",
      replayed: true
    });
  });

  it("marks stale final payment PdfDocument & linked ArchiveRecord as __superseded via UPDATE (zero DELETE) with AuditLog on reversal while preserving approval_form and FileObject", async () => {
    const fixture = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      accountKind: "company",
      openingTreatment: "included_in_opening",
      pdfDocuments: [
        {
          id: "pdf-final-old",
          businessType: "expense_claim",
          businessId: "claim-1",
          fileId: "file-final-old",
          templateKey: "expense_claim_final_payment_a5"
        },
        {
          id: "pdf-loan-old",
          businessType: "expense_claim",
          businessId: "claim-1",
          fileId: "file-loan-old",
          templateKey: LOAN_FINAL_DISBURSEMENT_TEMPLATE
        },
        {
          id: "pdf-approval-keep",
          businessType: "expense_claim",
          businessId: "claim-1",
          fileId: "file-approval-keep",
          templateKey: "approval_form"
        }
      ],
      archiveRecords: [
        {
          id: "arch-final-old",
          businessType: "expense_claim",
          businessId: "claim-1",
          fileId: "file-final-old",
          departmentScope: "finance"
        },
        {
          id: "arch-other-claim-keep",
          businessType: "expense_claim",
          businessId: "claim-other",
          fileId: "file-other-claim",
          departmentScope: "finance"
        }
      ]
    });

    await fixture.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "收款户名录错需冲销重付",
      confirmationPassword: "secret",
      idempotencyKey: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    });

    // ZERO DELETE on any table (compatible with jiangkong_runtime least-privilege grants)
    expect(fixture.tx.pdfDocument.delete).not.toHaveBeenCalled();
    expect(fixture.tx.pdfDocument.deleteMany).not.toHaveBeenCalled();
    expect(fixture.tx.archiveRecord.delete).not.toHaveBeenCalled();
    expect(fixture.tx.archiveRecord.deleteMany).not.toHaveBeenCalled();
    expect(fixture.tx.fileObject.delete).not.toHaveBeenCalled();
    expect(fixture.tx.fileObject.deleteMany).not.toHaveBeenCalled();

    // Pure UPDATE rewrites each templateKey to `${templateKey}__superseded` and ArchiveRecord to `expense_claim__superseded`
    expect(fixture.tx.pdfDocument.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["pdf-final-old"] },
        businessType: "expense_claim",
        businessId: "claim-1",
        templateKey: "expense_claim_final_payment_a5"
      },
      data: { templateKey: "expense_claim_final_payment_a5__superseded" }
    });
    expect(fixture.tx.pdfDocument.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["pdf-loan-old"] },
        businessType: "expense_claim",
        businessId: "claim-1",
        templateKey: LOAN_FINAL_DISBURSEMENT_TEMPLATE
      },
      data: { templateKey: LOAN_FINAL_DISBURSEMENT_SUPERSEDED_TEMPLATE }
    });
    expect(fixture.tx.archiveRecord.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["arch-final-old"] },
        businessType: "expense_claim",
        businessId: "claim-1"
      },
      data: { businessType: "expense_claim__superseded" }
    });

    expect(fixture.pdfDocuments).toEqual([
      expect.objectContaining({
        id: "pdf-final-old",
        templateKey: "expense_claim_final_payment_a5__superseded",
        fileId: "file-final-old"
      }),
      expect.objectContaining({
        id: "pdf-loan-old",
        templateKey: LOAN_FINAL_DISBURSEMENT_SUPERSEDED_TEMPLATE,
        fileId: "file-loan-old"
      }),
      expect.objectContaining({
        id: "pdf-approval-keep",
        templateKey: "approval_form",
        fileId: "file-approval-keep"
      })
    ]);
    expect(fixture.archiveRecords).toEqual([
      expect.objectContaining({
        id: "arch-final-old",
        businessType: "expense_claim__superseded",
        fileId: "file-final-old"
      }),
      expect.objectContaining({
        id: "arch-other-claim-keep",
        businessType: "expense_claim",
        businessId: "claim-other"
      })
    ]);
    // FileObject retention is untouched
    expect(fixture.fileObjects.get("file-final-old")).toEqual({
      id: "file-final-old",
      storageStatus: "active"
    });

    // Structured AuditLog records invalidated pointers, superseded markers, and reversal reason
    expect(fixture.audit.record).toHaveBeenCalledWith(
      fixture.tx,
      expect.objectContaining({
        actorUserId: "u-fd",
        action: "expense_claim.reimbursement.final_pdf.invalidate",
        businessType: "expense_claim",
        businessId: "claim-1",
        metadata: expect.objectContaining({
          executionId: "exec-1",
          reason: "收款户名录错需冲销重付",
          pdfDocumentIds: ["pdf-final-old", "pdf-loan-old"],
          archiveRecordIds: ["arch-final-old"],
          fileIds: ["file-final-old", "file-loan-old"],
          templateKeys: ["expense_claim_final_payment_a5", "expense_claim_loan_final_disbursement_a5"],
          supersededTemplateKeys: [
            "expense_claim_final_payment_a5__superseded",
            "expense_claim_loan_final_disbursement_a5__superseded"
          ],
          supersededBusinessType: "expense_claim__superseded"
        })
      })
    );
  });

  it("blocks unpaid/reversed reimbursement and loan claims from returning stale final PDFs and regenerates a fresh PDF after re-payment", async () => {
    // 1. Even if a legacy stale final-payment PdfDocument still exists, unpaid/reversed reimbursement MUST NOT return it
    const staleReimb = buildExpenseReversalFixture({
      claimStatus: "approved_pending_payment",
      companyPayableAmountCents: 15000n,
      fundedAmountCents: 0n,
      remainingConfirmedExecutions: [],
      pdfDocuments: [
        {
          id: "pdf-stale-legacy",
          businessType: "expense_claim",
          businessId: "claim-1",
          fileId: "file-stale-legacy",
          templateKey: "expense_claim_final_payment_a5"
        }
      ]
    });
    await expect(
      staleReimb.service.generateReimbursementFinalPaymentPdf("claim-1", "u-fd")
    ).rejects.toThrow(BadRequestException);
    expect(staleReimb.files.uploadPrivateFile).not.toHaveBeenCalled();

    // 2. Same guard for loan final disbursement PDF: non-disbursed loan MUST NOT return stale existingPdf
    const staleLoan = buildExpenseReversalFixture({
      claimType: "loan",
      claimStatus: "approved_pending_disbursement",
      fundedAmountCents: 0n,
      pdfDocuments: [
        {
          id: "pdf-loan-stale",
          businessType: "expense_claim",
          businessId: "claim-1",
          fileId: "file-loan-stale",
          templateKey: LOAN_FINAL_DISBURSEMENT_TEMPLATE
        }
      ]
    });
    staleLoan.tx.expenseClaim.findUnique.mockResolvedValue({
      id: "claim-1",
      code: "JK-2026-001",
      claimType: "loan",
      status: "approved_pending_disbursement",
      companyEntityNameSnapshot: "施工企业甲",
      loanFundingChannel: "company",
      projectId: "proj-1",
      applicantNameSnapshot: "张三",
      handledByNameSnapshot: "张三",
      payeeNameSnapshot: "张三",
      payeeAccountNameSnapshot: "张三工行卡",
      reason: "项目备用金",
      requestedAmountCents: 20000n,
      fundedAmountCents: 0n
    });
    await expect(
      staleLoan.service.generateLoanFinalDisbursementPdf("claim-1", "u-fd")
    ).rejects.toThrow(BadRequestException);
    expect(staleLoan.files.uploadPrivateFile).not.toHaveBeenCalled();

    // 3. End-to-end: paid claim -> reversePaymentExecution invalidates stale PDF -> blocked while unpaid -> re-paid -> regenerates fresh PDF
    const flow = buildExpenseReversalFixture({
      actorRoles: ["finance_director"],
      accountKind: "company",
      openingTreatment: "included_in_opening",
      claimStatus: "paid",
      companyPayableAmountCents: 15000n,
      fundedAmountCents: 15000n,
      pdfDocuments: [
        {
          id: "pdf-v1",
          businessType: "expense_claim",
          businessId: "claim-1",
          fileId: "file-v1",
          templateKey: "expense_claim_final_payment_a5"
        },
        {
          id: "pdf-approval-v1",
          businessType: "expense_claim",
          businessId: "claim-1",
          fileId: "file-approval-v1",
          templateKey: "approval_form"
        }
      ],
      archiveRecords: [
        {
          id: "arch-v1",
          businessType: "expense_claim",
          businessId: "claim-1",
          fileId: "file-v1",
          departmentScope: "finance"
        }
      ]
    });

    await flow.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "银行退票冲销重付",
      confirmationPassword: "secret",
      idempotencyKey: "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
    });
    expect(flow.claim.status).toBe("approved_pending_payment");
    expect(flow.pdfDocuments).toEqual([
      expect.objectContaining({ id: "pdf-v1", templateKey: "expense_claim_final_payment_a5__superseded" }),
      expect.objectContaining({ id: "pdf-approval-v1", templateKey: "approval_form" })
    ]);
    expect(flow.archiveRecords).toEqual([
      expect.objectContaining({ id: "arch-v1", businessType: "expense_claim__superseded", fileId: "file-v1" })
    ]);

    // While unpaid after reversal, final PDF generation is rejected
    await expect(
      flow.service.generateReimbursementFinalPaymentPdf("claim-1", "u-fd")
    ).rejects.toThrow(BadRequestException);

    // Simulate re-payment completion with a new confirmed execution
    const repaidClaim = {
      id: "claim-1",
      code: "BX-2026-001",
      claimType: "reimbursement",
      status: "paid",
      companyEntityNameSnapshot: "施工企业甲",
      paymentSubjectNameSnapshot: "施工企业甲",
      projectId: "proj-1",
      applicantNameSnapshot: "张三",
      handledByNameSnapshot: "张三",
      payeeNameSnapshot: "张三",
      payeeAccountNameSnapshot: "张三工行卡",
      reason: "项目差旅报销",
      requestedAmountCents: 15000n,
      requestedAmountYuan: new Prisma.Decimal("150.0000"),
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 15000n,
      fundedAmountCents: 15000n
    };
    Object.assign(flow.claim, { status: "paid", fundedAmountCents: 15000n });
    flow.tx.expenseClaim.findUnique.mockResolvedValue(repaidClaim);
    flow.tx.expenseClaimPaymentExecution.findMany.mockResolvedValue([
      {
        id: "exec-repaid-2",
        paidAt: new Date("2026-12-28T00:00:00Z"),
        paymentMethod: "银行转账",
        amountCents: 15000n,
        note: "重付实付",
        registeredOperationalPayment: { actualPayerName: "施工企业甲" },
        paymentBatch: null
      }
    ]);

    const regenerated = await flow.service.generateReimbursementFinalPaymentPdf("claim-1", "u-fd");
    expect(regenerated.existed).toBe(false);
    expect(regenerated.fileId).not.toBe("file-v1");
    expect(flow.files.uploadPrivateFile).toHaveBeenCalledTimes(1);
    expect(flow.pdfDocuments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "pdf-v1", templateKey: "expense_claim_final_payment_a5__superseded" }),
        expect.objectContaining({ id: "pdf-approval-v1", templateKey: "approval_form" }),
        expect.objectContaining({
          id: regenerated.pdfDocumentId,
          fileId: regenerated.fileId,
          templateKey: "expense_claim_final_payment_a5"
        })
      ])
    );
    expect(flow.archiveRecords).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "arch-v1", businessType: "expense_claim__superseded", fileId: "file-v1" }),
        expect.objectContaining({
          businessType: "expense_claim",
          businessId: "claim-1",
          fileId: regenerated.fileId,
          departmentScope: "finance"
        })
      ])
    );

    // 4. Race guard (FOR SHARE): if claim leaves "paid" state mid-render before transaction commits, PDF/ArchiveRecord MUST NOT be created
    const raceFixture = buildExpenseReversalFixture({
      claimStatus: "paid",
      companyPayableAmountCents: 15000n,
      fundedAmountCents: 15000n
    });
    raceFixture.tx.expenseClaim.findUnique.mockResolvedValue(repaidClaim);
    raceFixture.tx.$queryRaw.mockResolvedValueOnce([{ status: "approved_pending_payment" }]);
    raceFixture.tx.expenseClaimPaymentExecution.findMany.mockResolvedValue([
      {
        id: "exec-race-1",
        paidAt: new Date("2026-12-28T00:00:00Z"),
        paymentMethod: "银行转账",
        amountCents: 15000n,
        note: null,
        registeredOperationalPayment: { actualPayerName: "施工企业甲" },
        paymentBatch: null
      }
    ]);
    await expect(
      raceFixture.service.generateReimbursementFinalPaymentPdf("claim-1", "u-fd")
    ).rejects.toThrow(BadRequestException);
    expect(raceFixture.tx.pdfDocument.create).not.toHaveBeenCalled();
    expect(raceFixture.tx.archiveRecord.create).not.toHaveBeenCalled();
  });

  it("locks Project FOR UPDATE before ExpenseClaim FOR UPDATE during reversal and rejects project drift", async () => {
    const f = buildExpenseReversalFixture({ projectId: "proj-1", executionStatus: "confirmed" });
    const sqlLog: string[] = [];
    f.tx.$queryRaw.mockImplementation(async (query: { sql?: string }) => {
      const sql = String(query?.sql ?? "");
      sqlLog.push(sql);
      if (sql.includes('FROM "Project"')) return [{ id: "proj-1" }];
      if (sql.includes('FROM "ExpenseClaim"')) {
        return [{
          id: "claim-1",
          code: "BX-2026-001",
          claimType: "reimbursement",
          status: "paid",
          projectId: "proj-1",
          companyEntityId: "co-a",
          companyPayableAmountCents: 15000n,
          fundedAmountCents: 15000n,
          voidedRemainingAmountCents: 0n,
          closedShortAt: null
        }];
      }
      return [{ id: "acc-1" }];
    });

    await f.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
      reason: "核对锁顺序冲销",
      confirmationPassword: "pwd",
      idempotencyKey: "11111111-1111-4111-8111-111111111111"
    });
    expect(sqlLog[0]).toContain('FROM "Project"');
    expect(sqlLog[1]).toContain('FROM "ExpenseClaim"');
    expect(sqlLog[2]).toContain('FROM public."RegisteredFundAccount"');

    // Drift between pre-read and FOR UPDATE fails closed with 409
    f.tx.$queryRaw.mockReset().mockImplementation(async (query: { sql?: string }) => {
      const sql = String(query?.sql ?? "");
      if (sql.includes('FROM "Project"')) return [{ id: "proj-1" }];
      return [{
        id: "claim-1",
        code: "BX-2026-001",
        claimType: "reimbursement",
        status: "paid",
        projectId: "proj-2",
        companyEntityId: "co-a",
        companyPayableAmountCents: 15000n,
        fundedAmountCents: 15000n,
        voidedRemainingAmountCents: 0n,
        closedShortAt: null
      }];
    });
    await expect(
      f.service.reversePaymentExecution("claim-1", "exec-1", "u-fd", {
        reason: "项目范围漂移测试",
        confirmationPassword: "pwd",
        idempotencyKey: "22222222-2222-4222-8222-222222222222"
      })
    ).rejects.toThrow("报销单所属项目范围已变化，请刷新后重试");
  });
});

describe("Migration #410 SQL invariants", () => {
  const migrationPath = join(
    __dirname,
    "../../prisma/migrations/20261218040000_phase3_principal_return_and_expense_reversal/migration.sql"
  );
  const sql = readFileSync(migrationPath, "utf8");

  it("registers principal_return_reversal and expense_payment_reversal kinds while preserving prior kinds", () => {
    expect(sql).toContain("'principal_return_reversal'");
    expect(sql).toContain("'expense_payment_reversal'");
    expect(sql).toContain("'company_pool_receipt_reversal'");
    expect(sql).toContain("'temporary_contract_advance_refund'");
  });

  it("enforces least-privilege column grants and PUBLIC-execute leak verification without touching FileObject triggers", () => {
    expect(sql).toContain("REVOKE ALL ON FUNCTION");
    expect(sql).toContain("GRANT UPDATE");
    expect(sql).toContain("DO $privilege_verify$");
    expect(sql).toContain("MIGRATION_410_PUBLIC_EXECUTE_LEAK");
    expect(sql).not.toContain("CREATE OR REPLACE FUNCTION public.jg_file_business_binding_columns");
  });
});
