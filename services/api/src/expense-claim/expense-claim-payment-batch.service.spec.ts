import { Prisma } from "@prisma/client";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { ExpenseClaimPaymentBatchService } from "./expense-claim-payment-batch.service";
import { ExpenseClaimPaymentExecutionOperatingSourceAdapter } from "./expense-claim-operating-source.adapter";
import { FileService } from "../file/file.service";
import { appendRegisteredOperationalPaymentBatch } from "../fund-account/registered-operational-payment";

function makeBaseClaims() {
  return [
    {
      id: "claim-1",
      code: "BX-2026-0001",
      claimType: "reimbursement",
      status: "approved_pending_payment",
      projectId: "proj-1",
      reason: "项目材料报销",
      companyEntityId: "company-1",
      companyEntityNameSnapshot: "建工一公司",
      applicantUserId: "emp-1",
      applicantNameSnapshot: "张三",
      applicantPhoneSnapshot: "13800000001",
      payeeNameSnapshot: "张三",
      payeeAccountNameSnapshot: "张三",
      payeeBankNameSnapshot: "建行昆明分行",
      payeeBankAccountSnapshot: "6227000100020003",
      requestedAmountCents: 10000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 10000n,
      fundedAmountCents: 0n,
      approvedAt: new Date("2026-12-10T01:00:00Z"),
      voidedAt: null
    },
    {
      id: "claim-2",
      code: "BX-2026-0002",
      claimType: "reimbursement",
      status: "partially_paid",
      projectId: null,
      reason: "公司日常办公报销",
      companyEntityId: "company-1",
      companyEntityNameSnapshot: "建工一公司",
      applicantUserId: "emp-1",
      applicantNameSnapshot: "张三",
      applicantPhoneSnapshot: "13800000001",
      payeeNameSnapshot: "张三",
      payeeAccountNameSnapshot: "张三",
      payeeBankNameSnapshot: "建行昆明分行",
      payeeBankAccountSnapshot: "6227-0001-0002-0003",
      requestedAmountCents: 8000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 8000n,
      fundedAmountCents: 3000n,
      approvedAt: new Date("2026-12-10T02:00:00Z"),
      voidedAt: null
    }
  ];
}

function makeRolePrisma(roleKey = "finance_staff") {
  return {
    user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
    userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1", projectId: null }]) },
    position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: roleKey }]) }
  };
}

describe("ExpenseClaimPaymentBatchService & chained funding (#710)", () => {
  it("preview rejects mismatched bank account across claims", async () => {
    const claims = makeBaseClaims();
    claims[1].payeeBankAccountSnapshot = "6228480011223344";
    const prisma = {
      ...makeRolePrisma("finance_staff"),
      expenseClaim: { findMany: jest.fn().mockResolvedValue(claims) }
    };
    const svc = new ExpenseClaimPaymentBatchService(
      prisma as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never
    );

    await expect(
      svc.preview("cashier-1", { claimIds: ["claim-1", "claim-2"], scopeKey: "company:company-1" })
    ).rejects.toThrow(BadRequestException);
  });

  it("preview enforces public_cash custodian isolation", async () => {
    const prisma = {
      ...makeRolePrisma("finance_staff"),
      registeredFundAccount: { findUnique: jest.fn().mockResolvedValue(null) }
    };
    const svc = new ExpenseClaimPaymentBatchService(
      prisma as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never
    );

    await expect(
      svc.preview("cashier-1", { claimIds: ["claim-1", "claim-2"], scopeKey: "public_cash" })
    ).rejects.toThrow(ForbiddenException);
  });

  it("preview computes remaining payables across project and company-daily claims", async () => {
    const claims = makeBaseClaims();
    const prisma = {
      ...makeRolePrisma("finance_staff"),
      expenseClaim: { findMany: jest.fn().mockResolvedValue(claims) },
      expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([{ id: "exec-old", expenseClaimId: "claim-2" }]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", code: "PRJ-1", name: "测试项目" }]) }
    };
    const svc = new ExpenseClaimPaymentBatchService(
      prisma as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never
    );

    const preview = await svc.preview("cashier-1", {
      claimIds: ["claim-1", "claim-2"],
      scopeKey: "company:company-1"
    });
    expect(preview.claimCount).toBe(2);
    expect(preview.totalAmountCents).toBe("15000");
    expect(preview.payeeCompatibility.matchedBankAccount).toBe("6227000100020003");
    expect(preview.claims.map((c) => c.remainingPayableCents)).toEqual(["10000", "5000"]);
  });

  it("appendRegisteredOperationalPaymentBatch chains balance clones and updates writeRevision once in not_included mode", async () => {
    const registrationCreates: Array<Record<string, unknown>> = [];
    const batchCreates: Array<Record<string, unknown>> = [];
    const opCreates: Array<Record<string, unknown>> = [];
    const updateCalls: Array<Record<string, unknown>> = [];
    const originReg = {
      id: "reg-base",
      accountId: "acc-1",
      asOfDate: "2026-12-01",
      balanceYuan: new Prisma.Decimal("500.0000"),
      status: "confirmed",
      kind: "reconciliation",
      version: 1,
      coveredExecutionIds: [],
      createdAt: new Date("2026-12-01T00:00:00Z"),
      sources: [
        {
          id: "src-base-1",
          lineNo: 1,
          projectId: "proj-1",
          sourceStatus: "confirmed",
          sourceName: "项目1回款",
          projectStatus: "project",
          amountYuan: new Prisma.Decimal("300.0000")
        },
        {
          id: "src-base-2",
          lineNo: 2,
          projectId: null,
          sourceStatus: "company_owned",
          sourceName: "公司自有资金",
          projectStatus: "company_daily",
          amountYuan: new Prisma.Decimal("200.0000")
        }
      ]
    };

    const tx = {
      ...makeRolePrisma("finance_staff"),
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: "reg-base" }])
        .mockResolvedValueOnce([
          {
            sourceBatchId: "src-base-2",
            companyId: "c1",
            continuous: true,
            projectAdvanceId: null
          }
        ]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: "acc-1",
          scopeKey: "company:c1",
          kind: "company",
          companyEntityId: "c1",
          company: {
            id: "c1",
            name: "一公司",
            isActive: true,
            unifiedSocialCreditCode: "91530100TEST000001"
          },
          writeRevision: 4
        }),
        update: jest.fn().mockImplementation((args) => {
          updateCalls.push(args);
          return Promise.resolve({ id: "acc-1", writeRevision: 5 });
        })
      },
      registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockResolvedValue(originReg),
        findFirstOrThrow: jest.fn().mockResolvedValue(originReg),
        findMany: jest.fn().mockResolvedValue([{ id: "reg-base" }]),
        create: jest.fn().mockImplementation((args) => {
          const generatedId = args.data.id ?? `reg-new-${registrationCreates.length}`;
          registrationCreates.push({ ...args.data, id: generatedId });
          return Promise.resolve({ id: generatedId });
        })
      },
      registeredFundAdvanceReceipt: {
        findMany: jest.fn().mockResolvedValue([
          {
            sourceBatchId: "src-base-2",
            companyOwned: { companyId: "c1" }
          }
        ])
      },
      fundAccountSourceBatch: {
        findMany: jest.fn().mockResolvedValue(originReg.sources),
        createMany: jest.fn().mockImplementation((args) => {
          batchCreates.push(...args.data);
          return Promise.resolve({ count: args.data.length });
        })
      },
      registeredOperationalPayment: {
        create: jest.fn().mockImplementation((args) => {
          opCreates.push(args.data);
          return Promise.resolve({
            id: args.data.id,
            registrationId: args.data.registrationId,
            openingTreatment: args.data.openingTreatment,
            openingReason: args.data.openingReason,
            openingEvidence: args.data.openingEvidence,
            actualPayerCompanyId: args.data.actualPayerCompanyId,
            actualPayerName: args.data.actualPayerName,
            originalDebtorCompanyId: args.data.originalDebtorCompanyId
          });
        })
      }
    };

    const results = await appendRegisteredOperationalPaymentBatch(tx as never, {
      scopeKey: "company:c1",
      expectedRegistrationId: "reg-base",
      openingTreatment: "not_included",
      actorUserId: "cashier-1",
      paidAt: new Date("2026-12-10T00:00:00Z"),
      items: [
        {
          executionId: "exec-1",
          projectId: "proj-1",
          originalDebtorCompanyId: "c1",
          amountCents: 10000n,
          sourceAllocations: [{ sourceBatchId: "src-base-1", amountCents: "10000" }]
        },
        {
          executionId: "exec-2",
          projectId: null,
          originalDebtorCompanyId: "c-other",
          amountCents: 5000n,
          sourceAllocations: [{ sourceBatchId: "src-base-2", amountCents: "5000" }]
        }
      ]
    });

    expect(results.size).toBe(2);
    expect(tx.registeredFundAccount.findUnique).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].where).toEqual({ id: "acc-1" });
    expect(registrationCreates).toHaveLength(2);
    expect(String(registrationCreates[0].balanceYuan)).toBe("400");
    expect(String(registrationCreates[1].balanceYuan)).toBe("350");
    // Item 2 translates origin sourceBatchId "src-base-2" into item 1's cloned id before writing allocation
    const reg1Id = String(registrationCreates[0].id);
    const clonedSrc2FromItem1 = batchCreates.find(
      (b) => b.registrationId === reg1Id && b.projectId === null
    );
    expect(clonedSrc2FromItem1).toBeDefined();
    expect(opCreates).toHaveLength(2);
    expect(results.get("exec-1")).toMatchObject({
      actualPayerCompanyId: "c1"
    });
    expect(results.get("exec-1")!.openingTreatment).toBeUndefined();
    expect(opCreates[1].allocations).toEqual({
      create: [{ sourceBatchId: clonedSrc2FromItem1!.id, amountCents: 5000n }]
    });
    expect(opCreates[1].openingTreatment).toBe("not_included");
  });

  it("appendRegisteredOperationalPaymentBatch supports #704 included_in_opening without changing balance", async () => {
    const openingOpCreates: Array<Record<string, unknown>> = [];
    const tx = {
      ...makeRolePrisma("finance_staff"),
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: "reg-base" }])
        .mockResolvedValueOnce([
          {
            sourceBatchId: "src-base-2",
            companyId: "c1",
            continuous: true,
            projectAdvanceId: null
          }
        ]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: "acc-1",
          scopeKey: "company:c1",
          kind: "company",
          companyEntityId: "c1",
          company: {
            id: "c1",
            name: "一公司",
            isActive: true,
            unifiedSocialCreditCode: "91530100TEST000001"
          },
          writeRevision: 2
        }),
        update: jest.fn().mockResolvedValue({ id: "acc-1", writeRevision: 3 })
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockResolvedValue({
          id: "reg-base",
          accountId: "acc-1",
          asOfDate: "2026-12-10",
          balanceYuan: new Prisma.Decimal("500.0000"),
          status: "confirmed",
          kind: "reconciliation",
          version: 1,
          coveredExecutionIds: [],
          createdAt: new Date("2026-12-10T00:00:00Z"),
          sources: []
        })
      },
      registeredOperationalPayment: {
        create: jest.fn().mockImplementation((args) => {
          openingOpCreates.push(args.data);
          return Promise.resolve({
            id: args.data.id,
            registrationId: null,
            openingTreatment: args.data.openingTreatment,
            openingReason: args.data.openingReason,
            openingEvidence: args.data.openingEvidence,
            actualPayerCompanyId: args.data.actualPayerCompanyId,
            actualPayerName: args.data.actualPayerName,
            originalDebtorCompanyId: args.data.originalDebtorCompanyId
          });
        })
      }
    };

    const results = await appendRegisteredOperationalPaymentBatch(tx as never, {
      scopeKey: "company:c1",
      expectedRegistrationId: "reg-base",
      openingTreatment: "included_in_opening",
      openingReason: "期初前已合付核销",
      actorUserId: "cashier-1",
      paidAt: new Date("2026-12-09T00:00:00Z"),
      items: [
        {
          executionId: "exec-1",
          projectId: "proj-1",
          originalDebtorCompanyId: "c1",
          amountCents: 10000n,
          sourceAllocations: []
        },
        {
          executionId: "exec-2",
          projectId: null,
          originalDebtorCompanyId: "c1",
          amountCents: 5000n,
          sourceAllocations: []
        }
      ]
    });

    expect(results.size).toBe(2);
    expect(results.get("exec-1")!.openingTreatment).toBe("included_in_opening");
    expect(openingOpCreates[0].registrationId).toBeNull();
    expect(tx.$executeRaw).toHaveBeenCalled();
  });

  it("handles idempotency replay and conflict on ExpenseClaimPaymentBatchService.recordBatchPayment", async () => {
    const claims = makeBaseClaims();
    const dto = {
      idempotencyKey: "idem-1",
      voucherFileId: "file-1",
      paymentMethod: "bank_transfer",
      paidAt: "2026-12-10",
      confirmationPassword: "pw",
      registeredFunding: {
        scopeKey: "company:company-1",
        expectedRegistrationId: "reg-base",
        openingTreatment: "not_included" as const
      },
      items: [
        { expenseClaimId: "claim-1", amountCents: "10000", sourceAllocations: [{ sourceBatchId: "src-1", amountCents: "10000" }] },
        { expenseClaimId: "claim-2", amountCents: "5000", sourceAllocations: [{ sourceBatchId: "src-2", amountCents: "5000" }] }
      ]
    };
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          actorUserId: "cashier-1",
          paidAt: "2026-12-10",
          paymentMethod: "bank_transfer",
          voucherFileId: "file-1",
          note: null,
          registeredFunding: {
            scopeKey: "company:company-1",
            expectedRegistrationId: "reg-base",
            openingTreatment: "not_included",
            openingReason: null,
            openingEvidence: null
          },
          items: [
            { expenseClaimId: "claim-1", amountCents: "10000", sourceAllocations: [["src-1", "10000"]] },
            { expenseClaimId: "claim-2", amountCents: "5000", sourceAllocations: [["src-2", "5000"]] }
          ]
        }),
        "utf8"
      )
      .digest("hex");

    const existingBatch = {
      id: "batch-1",
      code: "HBFK-20261210-0001",
      idempotencyKey: "idem-1",
      payloadFingerprint: fingerprint,
      accountId: "acc-1",
      scopeKey: "company:company-1",
      actualPayerCompanyId: "company-1",
      actualPayerName: "建工一公司",
      payeeIdentityKey: "user:emp-1",
      payeeDisplayName: "张三",
      voucherFileId: "file-1",
      paymentMethod: "bank_transfer",
      paidAt: new Date("2026-12-10T00:00:00Z"),
      totalAmountCents: 15000n,
      claimCount: 2,
      note: null,
      recordedByUserId: "cashier-1",
      createdAt: new Date("2026-12-10T01:00:00Z"),
      executions: [
        { id: "exec-1", expenseClaimId: "claim-1", amountCents: 10000n },
        { id: "exec-2", expenseClaimId: "claim-2", amountCents: 5000n }
      ]
    };

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue(claims),
      expenseClaimPaymentBatch: { findUnique: jest.fn().mockResolvedValue(existingBatch) }
    };
    const prisma = {
      ...makeRolePrisma("finance_staff"),
      $transaction: jest.fn().mockImplementation(async (fn) => fn(tx))
    };
    const svc = new ExpenseClaimPaymentBatchService(
      prisma as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
    );

    const replay = await svc.recordBatchPayment("cashier-1", dto);
    expect(replay.replayed).toBe(true);
    expect(replay.code).toBe("HBFK-20261210-0001");

    await expect(
      svc.recordBatchPayment("cashier-1", { ...dto, paymentMethod: "cash" })
    ).rejects.toThrow(ConflictException);
  });

  it("operating source adapter uses paymentBatch.voucherFileId and preserves #704 openingTreatment", () => {
    const adapter = new ExpenseClaimPaymentExecutionOperatingSourceAdapter();
    const mapped = adapter.toOperatingFactInput({
      projectId: "proj-1",
      sourceType: "expense_claim_payment_execution",
      sourceBusinessId: "exec-1",
      sourceBusinessCode: "BX-2026-0001/实付/exec-1",
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: {
        formalStatus: "confirmed",
        expenseClaimId: "claim-1",
        claimType: "reimbursement",
        registeredFunding: {
          id: "op-1",
          actualPayerCompanyId: "company-1",
          actualPayerName: "建工一公司",
          originalDebtorCompanyId: "company-1"
        },
        openingTreatment: "included_in_opening",
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        applicantPhoneSnapshot: "13800000001",
        payeeNameSnapshot: "张三",
        amountCents: "10000",
        paidAt: "2026-12-10T00:00:00.000Z",
        confirmedAt: "2026-12-10T00:00:00.000Z",
        paymentMethod: "bank_transfer",
        voucherFileId: "batch-voucher-1",
        paymentBatchId: "batch-1",
        paymentBatchCode: "HBFK-20261210-0001",
        recordedByUserId: "cashier-1",
        note: null,
        operatingLedgerEffectiveDate: "2026-01-01T00:00:00.000Z",
        affiliate: {
          assignmentId: "aff-1",
          businessPartyVersionId: "bpv-1",
          name: "云南建工总包",
          creditCode: "91530100MA00000000"
        }
      }
    } as never);

    expect(mapped.entryKind).toBe("original");
    expect(mapped.input.sourceSnapshot).toMatchObject({
      paymentBatchId: "batch-1",
      paymentBatchCode: "HBFK-20261210-0001",
      voucherFileId: "batch-voucher-1",
      openingTreatment: "included_in_opening"
    });
    expect(mapped.input.evidenceLevel).toBe("A");
  });

  it("FileService enforces strict ACL on batch voucher without exposing unrelated project viewers", async () => {
    const tx = {
      ...makeRolePrisma("material_staff"),
      $queryRaw: jest.fn().mockResolvedValue([{ state: "installed", ownerSettlementVoucher: true }]),
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "batch-voucher-1",
          originalName: "batch.pdf",
          mimeType: "application/pdf",
          sizeBytes: 128n,
          contentSha256: "abc",
          storageKey: "k",
          storageStatus: "active",
          uploadedByUserId: "cashier-1"
        })
      },
      contractFormalFile: { findFirst: jest.fn().mockResolvedValue(null) },
      settlementFormalFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentVoucherFile: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      registeredPaymentVoucher: { findFirst: jest.fn().mockResolvedValue(null) },
      spotProcurementPaymentArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
      spotProcurementPaymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      expenseClaimAttachment: { findFirst: jest.fn().mockResolvedValue(null) },
      expenseClaimPaymentExecution: { findFirst: jest.fn().mockResolvedValue(null) },
      expenseClaimPaymentBatch: {
        findFirst: jest.fn().mockResolvedValue({
          id: "batch-1",
          recordedByUserId: "cashier-1",
          executions: [{ expenseClaimId: "claim-1" }]
        })
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "claim-1",
            projectId: "proj-1",
            applicantUserId: "emp-1",
            handledByUserId: "emp-1",
            approvalInstanceId: null
          }
        ])
      },
      employeeProjectLoanEntry: { findFirst: jest.fn().mockResolvedValue(null) },
      employeeLoanRepayment: { findFirst: jest.fn().mockResolvedValue(null) },
      archiveRecord: { findFirst: jest.fn().mockResolvedValue(null) },
      pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ projectId: "proj-other", position: { key: "material_staff" } }]) }
    };
    const prisma = {
      $transaction: jest.fn().mockImplementation(async (fn) => fn(tx)),
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, deletedAt: null }) }
    };
    const svc = new FileService(
      prisma as never,
      { record: jest.fn() } as never,
      { visibleProjectIds: jest.fn().mockResolvedValue(["proj-other"]), effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["material_staff"] }) } as never
    );

    await expect(svc.getDownloadTicketCapability("batch-voucher-1", "unrelated-user")).rejects.toThrow(ForbiddenException);
  });

  it("enforces same-payee rules across user:, custom:, and external: (phone/bank collisions & holder mismatch)", async () => {
    const makeSvc = (claims: Array<Record<string, unknown>>) => {
      const prisma = {
        ...makeRolePrisma("finance_staff"),
        expenseClaim: { findMany: jest.fn().mockResolvedValue(claims) },
        expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", code: "PRJ-1", name: "测试项目" }]) }
      };
      return new ExpenseClaimPaymentBatchService(
        prisma as never,
        { record: jest.fn() } as never,
        { allocateDaily: jest.fn() } as never,
        { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
        { generateReimbursementFinalPaymentPdf: jest.fn() } as never
      );
    };

    // 1. Holder (account name) mismatch -> 400
    const holderMismatch = makeBaseClaims();
    holderMismatch[1].payeeAccountNameSnapshot = "李四";
    await expect(
      makeSvc(holderMismatch).preview("cashier-1", { claimIds: ["claim-1", "claim-2"], scopeKey: "company:company-1" })
    ).rejects.toThrow(BadRequestException);

    // 2. Custom payee (differs from applicantNameSnapshot) -> same custom payee allowed
    const customClaims = makeBaseClaims().map((c) => ({
      ...c,
      payeeNameSnapshot: "第三方收款户",
      payeeAccountNameSnapshot: "第三方收款户"
    }));
    const customOk = await makeSvc(customClaims).preview("cashier-1", {
      claimIds: ["claim-1", "claim-2"],
      scopeKey: "company:company-1"
    });
    expect(customOk.payeeCompatibility.payeeIdentityKey).toBe("custom:第三方收款户");

    // Mixing custom: with user: rejected (even for same applicantUserId)
    const customMixed = makeBaseClaims();
    customMixed[1].payeeNameSnapshot = "第三方收款户";
    customMixed[1].payeeAccountNameSnapshot = "第三方收款户";
    await expect(
      makeSvc(customMixed).preview("cashier-1", { claimIds: ["claim-1", "claim-2"], scopeKey: "company:company-1" })
    ).rejects.toThrow(BadRequestException);

    // 3. External (account-less employee) payee: identical phone allowed, conflicting phone rejected, missing phone+bank rejected
    const externalClaims = makeBaseClaims().map((c) => ({
      ...c,
      applicantUserId: null,
      applicantNameSnapshot: "外聘王五",
      payeeNameSnapshot: "外聘王五",
      payeeAccountNameSnapshot: "外聘王五",
      payeeBankAccountSnapshot: null,
      applicantPhoneSnapshot: "13911112222"
    }));
    const extPhoneOk = await makeSvc(externalClaims).preview("cashier-1", {
      claimIds: ["claim-1", "claim-2"],
      scopeKey: "company:company-1"
    });
    expect(extPhoneOk.payeeCompatibility.payeeIdentityKey).toBe("external:外聘王五");

    const extPhoneConflict = externalClaims.map((c, idx) =>
      idx === 1 ? { ...c, applicantPhoneSnapshot: "13911113333" } : c
    );
    await expect(
      makeSvc(extPhoneConflict).preview("cashier-1", { claimIds: ["claim-1", "claim-2"], scopeKey: "company:company-1" })
    ).rejects.toThrow(BadRequestException);

    const extNoPhoneNoBank = externalClaims.map((c) => ({ ...c, applicantPhoneSnapshot: null }));
    await expect(
      makeSvc(extNoPhoneNoBank).preview("cashier-1", { claimIds: ["claim-1", "claim-2"], scopeKey: "company:company-1" })
    ).rejects.toThrow(BadRequestException);

    // Mixing external: and user: for same name rejected
    const extVsUser: Array<Record<string, unknown>> = makeBaseClaims().map((c, idx) =>
      idx === 1 ? { ...c, applicantUserId: null } : c
    );
    await expect(
      makeSvc(extVsUser).preview("cashier-1", { claimIds: ["claim-1", "claim-2"], scopeKey: "company:company-1" })
    ).rejects.toThrow(BadRequestException);
  });

  it("enforces role separation (finance_director rejected on both company & public_cash, custodian rejected on company) and batch size bounds", async () => {
    const buildSvc = (roleKey: string, custodianId = "custodian-1") => {
      const prisma = {
        ...makeRolePrisma(roleKey),
        registeredFundAccount: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cash-acc",
            publicCashCustody: { currentCustodianId: custodianId }
          })
        }
      };
      return new ExpenseClaimPaymentBatchService(
        prisma as never,
        { record: jest.fn() } as never,
        { allocateDaily: jest.fn() } as never,
        { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
        { generateReimbursementFinalPaymentPdf: jest.fn() } as never
      );
    };

    // finance_director allowed on company voucher upload & preview (proxy mode), rejected on public_cash
    const fdSvc = buildSvc("finance_director");
    await expect(fdSvc.assertCanUploadBatchVoucher("fd-1", "company:company-1")).resolves.toBeUndefined();
    await expect(
      fdSvc.preview("fd-1", { claimIds: ["c1", "c2"], scopeKey: "public_cash" })
    ).rejects.toThrow(ForbiddenException);
    await expect(fdSvc.assertCanUploadBatchVoucher("fd-1", "public_cash")).rejects.toThrow(ForbiddenException);
    await expect(
      fdSvc.recordBatchPayment("fd-1", {
        idempotencyKey: "batch-fd-missing-reason",
        paidAt: "2026-12-10",
        paymentMethod: "银行转账",
        voucherFileId: "file-1",
        confirmationPassword: "pwd",
        registeredFunding: { scopeKey: "company:company-1", expectedRegistrationId: "reg-1" },
        items: [
          { expenseClaimId: "c1", amountCents: "100", sourceAllocations: [{ sourceBatchId: "b1", amountCents: "100" }] },
          { expenseClaimId: "c2", amountCents: "100", sourceAllocations: [{ sourceBatchId: "b1", amountCents: "100" }] }
        ]
      })
    ).rejects.toThrow("财务主管代出纳办理对公实付必须填写代办原因（2-500字）");

    // finance_accountant rejected on both company and public_cash
    const accountantSvc = buildSvc("finance_accountant");
    await expect(
      accountantSvc.preview("acc-1", { claimIds: ["c1", "c2"], scopeKey: "company:company-1" })
    ).rejects.toThrow(ForbiddenException);
    await expect(accountantSvc.assertCanUploadBatchVoucher("acc-1", "company:company-1")).rejects.toThrow(
      ForbiddenException
    );

    // comprehensive_director custodian rejected on company
    const custodianSvc = buildSvc("comprehensive_director", "custodian-1");
    await expect(
      custodianSvc.preview("custodian-1", { claimIds: ["c1", "c2"], scopeKey: "company:company-1" })
    ).rejects.toThrow(ForbiddenException);
    await expect(custodianSvc.assertCanUploadBatchVoucher("custodian-1", "company:company-1")).rejects.toThrow(
      ForbiddenException
    );

    // non-custodian comprehensive_director rejected on public_cash
    await expect(
      custodianSvc.preview("other-director", { claimIds: ["c1", "c2"], scopeKey: "public_cash" })
    ).rejects.toThrow(ForbiddenException);
    await expect(custodianSvc.assertCanUploadBatchVoucher("other-director", "public_cash")).rejects.toThrow(
      ForbiddenException
    );

    // < 2 or > 50 claims rejected with 400
    const cashierSvc = buildSvc("finance_staff");
    await expect(
      cashierSvc.preview("cashier-1", { claimIds: ["only-1"], scopeKey: "company:company-1" })
    ).rejects.toThrow(BadRequestException);
    await expect(
      cashierSvc.preview("cashier-1", {
        claimIds: Array.from({ length: 51 }, (_, i) => `c-${i}`),
        scopeKey: "company:company-1"
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("recordBatchPayment rejects holder/bank mismatch (400) before account debit and enforces #704 paidAt date boundaries", async () => {
    const claims = makeBaseClaims();
    claims[1].payeeAccountNameSnapshot = "另一户名";
    const tx = { $queryRaw: jest.fn().mockResolvedValue(claims), expenseClaimPaymentBatch: { findUnique: jest.fn().mockResolvedValue(null) } };
    const prisma = {
      ...makeRolePrisma("finance_staff"),
      $transaction: jest.fn().mockImplementation(async (fn) => fn(tx))
    };
    const svc = new ExpenseClaimPaymentBatchService(
      prisma as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
    );

    await expect(
      svc.recordBatchPayment("cashier-1", {
        idempotencyKey: "idem-mismatch",
        voucherFileId: "file-1",
        paymentMethod: "bank_transfer",
        paidAt: "2026-12-10",
        confirmationPassword: "pw",
        registeredFunding: { scopeKey: "company:company-1", expectedRegistrationId: "reg-1", openingTreatment: "not_included" },
        items: [
          { expenseClaimId: "claim-1", amountCents: "10000", sourceAllocations: [{ sourceBatchId: "src-1", amountCents: "10000" }] },
          { expenseClaimId: "claim-2", amountCents: "5000", sourceAllocations: [{ sourceBatchId: "src-2", amountCents: "5000" }] }
        ]
      })
    ).rejects.toThrow(BadRequestException);

    // Date boundary checks in appendRegisteredOperationalPaymentBatch
    const boundaryTx = {
      ...makeRolePrisma("finance_staff"),
      $queryRaw: jest.fn().mockResolvedValue([{ id: "reg-base" }]),
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: "acc-1",
          scopeKey: "company:c1",
          kind: "company",
          companyEntityId: "c1",
          company: { id: "c1", name: "一公司", isActive: true, unifiedSocialCreditCode: "91530100TEST000001" },
          writeRevision: 1
        })
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockResolvedValue({
          id: "reg-base",
          accountId: "acc-1",
          asOfDate: "2026-12-05",
          balanceYuan: new Prisma.Decimal("500.0000"),
          status: "confirmed",
          kind: "reconciliation",
          version: 1,
          coveredExecutionIds: [],
          createdAt: new Date("2026-12-05T00:00:00Z"),
          sources: []
        })
      }
    };

    // not_included with paidAt < asOfDate (2026-12-04 < 2026-12-05) -> 400
    await expect(
      appendRegisteredOperationalPaymentBatch(boundaryTx as never, {
        scopeKey: "company:c1",
        expectedRegistrationId: "reg-base",
        openingTreatment: "not_included",
        actorUserId: "cashier-1",
        paidAt: new Date("2026-12-04T00:00:00Z"),
        items: [
          { executionId: "e1", projectId: "p1", originalDebtorCompanyId: "c1", amountCents: 100n, sourceAllocations: [{ sourceBatchId: "s1", amountCents: "100" }] }
        ]
      })
    ).rejects.toThrow(BadRequestException);

    // included_in_opening with paidAt > asOfDate (2026-12-06 > 2026-12-05) -> 400
    await expect(
      appendRegisteredOperationalPaymentBatch(boundaryTx as never, {
        scopeKey: "company:c1",
        expectedRegistrationId: "reg-base",
        openingTreatment: "included_in_opening",
        openingReason: "期初前已合付",
        actorUserId: "cashier-1",
        paidAt: new Date("2026-12-06T00:00:00Z"),
        items: [
          { executionId: "e1", projectId: "p1", originalDebtorCompanyId: "c1", amountCents: 100n, sourceAllocations: [] }
        ]
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("preview() recovers existing batch via idempotencyKey and enforces actor authorization", async () => {
    const existingBatch = {
      id: "batch-1",
      code: "HBFK-2026-0001",
      paidAt: new Date("2026-12-10T00:00:00Z"),
      totalAmountCents: 15000n,
      claimCount: 2,
      scopeKey: "company:company-1",
      accountId: "acc-1",
      recordedByUserId: "cashier-1",
      payeeIdentityKey: "user:emp-1",
      payeeDisplayName: "张三",
      executions: [
        { id: "exec-1", expenseClaimId: "claim-1", amountCents: 10000n },
        { id: "exec-2", expenseClaimId: "claim-2", amountCents: 5000n }
      ]
    };

    const prismaCashier = {
      ...makeRolePrisma("finance_staff"),
      expenseClaimPaymentBatch: {
        findUnique: jest.fn().mockResolvedValue(existingBatch)
      }
    };
    const svcCashier = new ExpenseClaimPaymentBatchService(
      prismaCashier as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );

    const recovered = await svcCashier.preview("cashier-1", {
      claimIds: ["claim-1", "claim-2"],
      idempotencyKey: "idem-recover-1"
    });
    expect(recovered).toMatchObject({
      alreadyRecorded: true,
      claimCount: 2,
      totalAmountCents: "15000",
      recordedBatch: {
        id: "batch-1",
        code: "HBFK-2026-0001",
        totalAmountCents: "15000",
        claimCount: 2,
        scopeKey: "company:company-1",
        accountId: "acc-1",
        executions: [
          { id: "exec-1", expenseClaimId: "claim-1", amountCents: "10000" },
          { id: "exec-2", expenseClaimId: "claim-2", amountCents: "5000" }
        ]
      }
    });

    // Custodian cannot recover a company-account batch recorded by cashier-1
    const prismaCustodian = {
      ...makeRolePrisma("comprehensive_director"),
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: "acc-cash",
          publicCashCustody: { currentCustodianId: "custodian-1" }
        })
      },
      expenseClaimPaymentBatch: {
        findUnique: jest.fn().mockResolvedValue(existingBatch)
      }
    };
    const svcCustodian = new ExpenseClaimPaymentBatchService(
      prismaCustodian as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );
    await expect(
      svcCustodian.preview("custodian-1", {
        claimIds: ["claim-1", "claim-2"],
        idempotencyKey: "idem-recover-1"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("passes extended 30s timeout to prisma.$transaction in recordBatchPayment", async () => {
    const txSpy = jest.fn().mockResolvedValue({
      id: "batch-1",
      code: "HBFK-1",
      totalAmountCents: 10000n,
      claimCount: 2,
      voucherFileId: "file-1",
      scopeKey: "company:c1",
      actualPayerCompanyId: "c1",
      actualPayerName: "一公司",
      payeeIdentityKey: "user:u1",
      payeeDisplayName: "张三",
      paidAt: "2026-12-10T00:00:00.000Z",
      executions: [],
      claimIdsForPdf: [],
      replayed: true
    });
    const prisma = {
      ...makeRolePrisma("finance_staff"),
      $transaction: txSpy
    };
    const svc = new ExpenseClaimPaymentBatchService(
      prisma as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
    );
    await svc.recordBatchPayment("cashier-1", {
      idempotencyKey: "idem-tx-timeout",
      voucherFileId: "file-1",
      paymentMethod: "bank_transfer",
      paidAt: "2026-12-10",
      confirmationPassword: "pw",
      registeredFunding: { scopeKey: "company:c1", expectedRegistrationId: "reg-1", openingTreatment: "not_included" },
      items: [
        { expenseClaimId: "claim-1", amountCents: "5000", sourceAllocations: [{ sourceBatchId: "src-1", amountCents: "5000" }] },
        { expenseClaimId: "claim-2", amountCents: "5000", sourceAllocations: [{ sourceBatchId: "src-1", amountCents: "5000" }] }
      ]
    });
    expect(txSpy).toHaveBeenCalledWith(expect.any(Function), { timeout: 30_000, maxWait: 10_000 });
  });

  it("blocks comprehensive_director from executing company bank account batch payment even if guard were bypassed", async () => {
    const prisma = {
      ...makeRolePrisma("comprehensive_director"),
      $transaction: jest.fn()
    };
    const svc = new ExpenseClaimPaymentBatchService(
      prisma as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
    );
    await expect(
      svc.recordBatchPayment("comp-dir-1", {
        idempotencyKey: "idem-role-bypass-test",
        voucherFileId: "file-1",
        paymentMethod: "bank_transfer",
        paidAt: "2026-12-10",
        confirmationPassword: "pw",
        registeredFunding: { scopeKey: "company:c1", expectedRegistrationId: "reg-1", openingTreatment: "not_included" },
        items: [
          { expenseClaimId: "claim-1", amountCents: "5000", sourceAllocations: [{ sourceBatchId: "src-1", amountCents: "5000" }] },
          { expenseClaimId: "claim-2", amountCents: "5000", sourceAllocations: [{ sourceBatchId: "src-1", amountCents: "5000" }] }
        ]
      })
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("translates concurrent P2002 on idempotencyKey with mismatched payload into 409 ConflictException", async () => {
    const p2002 = Object.assign(new Error("Unique constraint failed on ExpenseClaimPaymentBatch_idempotencyKey_key"), {
      code: "P2002",
      meta: { target: ["idempotencyKey"] }
    });
    const prisma = {
      ...makeRolePrisma("finance_staff"),
      $transaction: jest.fn().mockRejectedValue(p2002),
      expenseClaimPaymentBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: "batch-existing",
          payloadFingerprint: "different-fingerprint",
          executions: []
        })
      }
    };
    const svc = new ExpenseClaimPaymentBatchService(
      prisma as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
    );
    await expect(
      svc.recordBatchPayment("cashier-1", {
        idempotencyKey: "idem-concurrent-p2002",
        voucherFileId: "file-1",
        paymentMethod: "bank_transfer",
        paidAt: "2026-12-10",
        confirmationPassword: "pw",
        registeredFunding: { scopeKey: "company:c1", expectedRegistrationId: "reg-1", openingTreatment: "not_included" },
        items: [
          { expenseClaimId: "claim-1", amountCents: "5000", sourceAllocations: [{ sourceBatchId: "src-1", amountCents: "5000" }] },
          { expenseClaimId: "claim-2", amountCents: "5000", sourceAllocations: [{ sourceBatchId: "src-1", amountCents: "5000" }] }
        ]
      })
    ).rejects.toThrow(ConflictException);
  });

  it("shared batch voucher ACL allows OR-sign chairman/GM and denies comprehensive_staff proxy handler", async () => {
    const fileSvc = new FileService({} as never, {} as never, {} as never, {} as never, {} as never);
    const makeTx = (actorRoles: string[]) => ({
      expenseClaimPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([{ expenseClaimId: "claim-1" }, { expenseClaimId: "claim-2" }])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "claim-1",
            projectId: "proj-1",
            applicantUserId: "emp-1",
            handledByUserId: "comp-staff-1",
            approvalInstanceId: "inst-1"
          },
          {
            id: "claim-2",
            projectId: "proj-2",
            applicantUserId: "emp-1",
            handledByUserId: "emp-1",
            approvalInstanceId: "inst-2"
          }
        ])
      },
      approvalActionLog: { findFirst: jest.fn().mockResolvedValue(null) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue(actorRoles.map((_r, i) => ({ positionId: `p-${i}`, projectId: null })))
      },
      position: {
        findMany: jest.fn().mockResolvedValue(actorRoles.map((r, i) => ({ id: `p-${i}`, key: r })))
      }
    });

    const canRead = (fileSvc as unknown as {
      canActorReadExpenseClaimPaymentBatchVoucher: (
        tx: unknown,
        batch: { id: string; recordedByUserId: string },
        actorUserId: string
      ) => Promise<boolean>;
    }).canActorReadExpenseClaimPaymentBatchVoucher.bind(fileSvc);

    const roleSpy = jest.spyOn(
      fileSvc as unknown as { loadActorRoleKeys: (tx: unknown, actorUserId: string, projectId: string) => Promise<string[]> },
      "loadActorRoleKeys"
    );

    const batchStub = {
      id: "batch-1",
      recordedByUserId: "cashier-1",
      executions: [{ expenseClaimId: "claim-1" }, { expenseClaimId: "claim-2" }]
    };

    // Non-signing OR-sign general_manager CAN download shared batch voucher
    roleSpy.mockResolvedValue(["general_manager"]);
    await expect(canRead(makeTx(["general_manager"]), batchStub, "gm-1")).resolves.toBe(true);
    // comprehensive_staff who only proxy-filed claim-1 CANNOT download cross-project shared batch voucher
    roleSpy.mockResolvedValue(["comprehensive_staff"]);
    await expect(canRead(makeTx(["comprehensive_staff"]), batchStub, "comp-staff-1")).resolves.toBe(false);
  });

  it("locks sorted Projects FOR UPDATE before ExpenseClaims FOR UPDATE and rejects project-scope drift", async () => {
    const claims = makeBaseClaims();
    const dto = {
      idempotencyKey: "idem-lock-order",
      voucherFileId: "file-1",
      paymentMethod: "bank_transfer",
      paidAt: "2026-12-10",
      confirmationPassword: "pw",
      registeredFunding: {
        scopeKey: "company:company-1",
        expectedRegistrationId: "reg-base",
        openingTreatment: "not_included" as const
      },
      items: [
        { expenseClaimId: "claim-1", amountCents: "10000", sourceAllocations: [{ sourceBatchId: "src-1", amountCents: "10000" }] },
        { expenseClaimId: "claim-2", amountCents: "5000", sourceAllocations: [{ sourceBatchId: "src-2", amountCents: "5000" }] }
      ]
    };

    const queryLog: string[] = [];
    const tx = {
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          { id: "claim-1", projectId: "proj-2" },
          { id: "claim-2", projectId: "proj-1" }
        ])
      },
      $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string; values?: unknown[] }) => {
        const sql = String(query?.sql ?? "");
        queryLog.push(sql);
        if (sql.includes('FROM public."Project"')) {
          expect(query.values).toEqual([["proj-1", "proj-2"]]);
          return [{ id: "proj-1", isActive: true }, { id: "proj-2", isActive: true }];
        }
        if (sql.includes('FROM public."ExpenseClaim"')) {
          return claims.map((c, idx) => ({ ...c, projectId: idx === 0 ? "proj-2" : "proj-1" }));
        }
        return [];
      }),
      expenseClaimPaymentBatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: "batch-lock",
          code: "HBFK-LOCK-1",
          payloadFingerprint: "mismatch-to-stop-early-after-locks"
        })
      }
    };
    const prisma = {
      ...makeRolePrisma("finance_staff"),
      $transaction: jest.fn().mockImplementation(async (fn) => fn(tx))
    };
    const svc = new ExpenseClaimPaymentBatchService(
      prisma as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
    );

    await expect(svc.recordBatchPayment("cashier-1", dto)).rejects.toThrow(ConflictException);
    expect(queryLog).toHaveLength(2);
    expect(queryLog[0]).toContain('FROM public."Project"');
    expect(queryLog[0]).toContain('"isActive"');
    expect(queryLog[1]).toContain('FROM public."ExpenseClaim"');

    // If a claim's projectId drifted between pre-read and FOR UPDATE lock, reject cleanly with ConflictException
    tx.$queryRaw.mockReset().mockImplementation(async (query: { sql?: string }) => {
      const sql = String(query?.sql ?? "");
      if (sql.includes('FROM public."Project"')) {
        return [{ id: "proj-1", isActive: true }, { id: "proj-2", isActive: true }];
      }
      if (sql.includes('FROM public."ExpenseClaim"')) {
        return claims.map((c, idx) => ({ ...c, projectId: idx === 0 ? "proj-3" : "proj-1" }));
      }
      return [];
    });
    await expect(svc.recordBatchPayment("cashier-1", dto)).rejects.toThrow("报销单所属项目范围已变化，请刷新后重试");

    // Inactive project must be rejected with HTTP 400 before locking ExpenseClaim
    const inactiveQueryLog: string[] = [];
    tx.$queryRaw.mockReset().mockImplementation(async (query: { sql?: string }) => {
      const sql = String(query?.sql ?? "");
      inactiveQueryLog.push(sql);
      if (sql.includes('FROM public."Project"')) {
        return [{ id: "proj-1", isActive: true }, { id: "proj-2", isActive: false }];
      }
      return [];
    });
    await expect(svc.recordBatchPayment("cashier-1", dto)).rejects.toEqual(
      new BadRequestException("项目不存在或已停用，不能登记实际付款")
    );
    expect(inactiveQueryLog).toHaveLength(1);
    expect(inactiveQueryLog[0]).toContain('FROM public."Project"');

    // Missing project row must also be rejected with HTTP 400
    tx.$queryRaw.mockReset().mockImplementation(async (query: { sql?: string }) => {
      const sql = String(query?.sql ?? "");
      if (sql.includes('FROM public."Project"')) {
        return [{ id: "proj-1", isActive: true }];
      }
      return [];
    });
    await expect(svc.recordBatchPayment("cashier-1", dto)).rejects.toEqual(
      new BadRequestException("项目不存在或已停用，不能登记实际付款")
    );
  });

  it("P0-9: preview resolves originalDebtorCompanyId via costBearingCompanySpecified/costBearingCompanyEntityId instead of stale claim.companyEntityId", async () => {
    const claims = makeBaseClaims();
    Object.assign(claims[0]!, {
      companyEntityId: "company-a",
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: null
    });
    Object.assign(claims[1]!, {
      companyEntityId: "company-a",
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: "company-b"
    });
    const prisma = {
      ...makeRolePrisma("finance_staff"),
      expenseClaim: { findMany: jest.fn().mockResolvedValue(claims) },
      expenseClaimPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "proj-1", code: "PRJ-1", name: "测试项目" }]) }
    };
    const svc = new ExpenseClaimPaymentBatchService(
      prisma as never,
      { record: jest.fn() } as never,
      { allocateDaily: jest.fn() } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      { generateReimbursementFinalPaymentPdf: jest.fn() } as never
    );

    const preview = await svc.preview("cashier-1", {
      claimIds: ["claim-1", "claim-2"],
      scopeKey: "company:company-b"
    });
    expect(preview.claims[0]!.originalDebtorCompanyId).toBeNull();
    expect(preview.claims[1]!.originalDebtorCompanyId).toBe("company-b");
  });
});
