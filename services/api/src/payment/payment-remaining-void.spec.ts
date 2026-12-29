import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { requiredPastChinaDate } from "@jiangkong/shared-domain";
import {
  assertVoidRemainingAuthority,
  finalizeVoidRemainingSideEffects,
  validateVoidRemainingInputs
} from "./payment-remaining-void.helper";
import { registeredPaymentFingerprint } from "./registered-payment-funding";
import { outboundLoanOffsetFingerprint } from "./payment-outbound-loan-offset";
import { assertPaymentExecutionReceiptReplay } from "./payment-request-execution-receipt";
import { executePayment } from "./payment-request-execution";
import { ExpenseClaimService } from "../expense-claim/expense-claim.service";
import * as expenseClaimFinalPdf from "../expense-claim/expense-claim-final-payment-pdf";
import {
  buildExpenseClaimVoidRemainingOperatingSnapshot,
  ExpenseClaimApprovalOperatingSourceAdapter
} from "../expense-claim/expense-claim-operating-source.adapter";
import { OperatingLedgerService } from "../operating-ledger/operating-ledger.service";
import { SpotProcurementPaymentService } from "../spot-procurement/spot-procurement-payment.service";
import { TemporaryContractAdvanceService } from "../temporary-contract-advance/temporary-contract-advance.service";
import { LoanLedgerService } from "../loan-ledger/loan-ledger.service";
import { FinanceReportsService } from "../finance-reports/finance-reports.service";
import { CompanyTransferRegisteredExecutionService } from "../company-transfer/company-transfer-registered-execution.service";
import { MeService } from "../me/me.service";
import * as registeredOperationalPayment from "../fund-account/registered-operational-payment";

describe("payment-remaining-void helpers", () => {
  it("validates reason length (2-500) and requires non-empty confirmationPassword", () => {
    expect(() =>
      validateVoidRemainingInputs({ reason: "a", confirmationPassword: "secret" })
    ).toThrow(BadRequestException);
    expect(() =>
      validateVoidRemainingInputs({ reason: " ".repeat(5), confirmationPassword: "secret" })
    ).toThrow(BadRequestException);
    expect(() =>
      validateVoidRemainingInputs({ reason: "x".repeat(501), confirmationPassword: "secret" })
    ).toThrow(BadRequestException);
    expect(() =>
      validateVoidRemainingInputs({ reason: "实付尾差作废", confirmationPassword: "   " })
    ).toThrow(BadRequestException);

    expect(
      validateVoidRemainingInputs({
        reason: "  银行扣款少0.02元尾差作废  ",
        confirmationPassword: "  pass123  "
      })
    ).toEqual({
      reason: "银行扣款少0.02元尾差作废",
      confirmationPassword: "pass123"
    });
  });

  it("enforces Option A role authority across company, public_cash, and any channels", async () => {
    const makeTx = (globalRoles: string[], isActive = true) =>
      ({
        user: {
          findUnique: jest.fn().mockResolvedValue({ isActive })
        },
        userPosition: {
          findMany: jest
            .fn()
            .mockResolvedValue(globalRoles.map((k, idx) => ({ positionId: `p-${idx}-${k}` })))
        },
        position: {
          findMany: jest
            .fn()
            .mockResolvedValue(globalRoles.map((k, idx) => ({ id: `p-${idx}-${k}`, key: k })))
        }
      }) as never;

    // Allowed roles on company channel: finance_staff (global or project), finance_director
    await expect(
      assertVoidRemainingAuthority(makeTx(["finance_staff"]), {
        actorUserId: "u-cashier",
        channel: "company"
      })
    ).resolves.toMatchObject({ globalRoles: ["finance_staff"] });

    await expect(
      assertVoidRemainingAuthority(makeTx(["finance_director"]), {
        actorUserId: "u-fd",
        channel: "company"
      })
    ).resolves.toMatchObject({ globalRoles: ["finance_director"] });

    await expect(
      assertVoidRemainingAuthority(makeTx([]), {
        actorUserId: "u-proj-cashier",
        channel: "company",
        projectRoles: ["finance_staff"]
      })
    ).resolves.toMatchObject({ projectRoles: ["finance_staff"] });

    // Denied on company channel: comprehensive_director, finance_accountant, super_admin, employee, project_manager
    for (const deniedRole of [
      "comprehensive_director",
      "finance_accountant",
      "super_admin",
      "employee",
      "project_manager"
    ]) {
      await expect(
        assertVoidRemainingAuthority(makeTx([deniedRole]), {
          actorUserId: `u-${deniedRole}`,
          channel: "company"
        })
      ).rejects.toThrow(ForbiddenException);
    }

    // Public cash channel: comprehensive_director and finance_director allowed; finance_staff denied
    await expect(
      assertVoidRemainingAuthority(makeTx(["comprehensive_director"]), {
        actorUserId: "u-custodian",
        channel: "public_cash"
      })
    ).resolves.toMatchObject({ globalRoles: ["comprehensive_director"] });
    await expect(
      assertVoidRemainingAuthority(makeTx(["finance_director"]), {
        actorUserId: "u-fd",
        channel: "public_cash"
      })
    ).resolves.toMatchObject({ globalRoles: ["finance_director"] });
    await expect(
      assertVoidRemainingAuthority(makeTx(["finance_staff"]), {
        actorUserId: "u-cashier",
        channel: "public_cash"
      })
    ).rejects.toThrow(ForbiddenException);

    // Inactive actor rejected even with finance_director role
    await expect(
      assertVoidRemainingAuthority(makeTx(["finance_director"], false), {
        actorUserId: "u-disabled",
        channel: "company"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("writes dual audit records, notifies applicant + active finance_director (excluding actor), clears priority and cancels queued SMS", async () => {
    const auditRecords: Array<Record<string, unknown>> = [];
    const deletedPriorities: unknown[] = [];
    const cancelledOutbox: unknown[] = [];

    const tx = {
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-fd" }])
      },
      userPosition: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ userId: "u-fd-1" }, { userId: "u-fd-inactive" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "u-fd-1" }])
      },
      paymentQueuePriority: {
        deleteMany: jest.fn().mockImplementation(async (arg: unknown) => {
          deletedPriorities.push(arg);
          return { count: 1 };
        })
      },
      dutyNotificationOutbox: {
        updateMany: jest.fn().mockImplementation(async (arg: unknown) => {
          cancelledOutbox.push(arg);
          return { count: 1 };
        })
      }
    } as never;

    const audit = {
      record: jest.fn().mockImplementation(async (_tx: unknown, payload: Record<string, unknown>) => {
        auditRecords.push(payload);
      })
    } as never;

    await finalizeVoidRemainingSideEffects(tx, {
      audit,
      actorUserId: "u-cashier",
      domainAction: "expense_claim.remaining_voided",
      businessType: "expense_claim",
      businessId: "claim-1",
      code: "FY-20261229-001",
      projectId: null,
      originalApprovedCents: 3867805n,
      paidCents: 3867803n,
      voidedRemainingCents: 2n,
      reason: "银行扣款少0.02元尾差不再补付",
      applicantUserId: "u-applicant"
    });

    expect(auditRecords).toHaveLength(2);
    expect(auditRecords[0]).toMatchObject({
      action: "expense_claim.remaining_voided",
      businessType: "expense_claim",
      businessId: "claim-1"
    });
    expect(auditRecords[1]).toMatchObject({
      action: "payment.remaining_voided",
      businessType: "expense_claim",
      businessId: "claim-1",
      metadata: expect.objectContaining({
        code: "FY-20261229-001",
        isFullUnpaidVoid: false,
        voidedRemainingCents: "2",
        notifyUserIds: ["u-applicant", "u-fd-1"],
        noticeTitle: "待付申请单已按实结清并作废剩余（FY-20261229-001）"
      })
    });
    expect(deletedPriorities).toEqual([
      { where: { businessType: "expense_claim", businessId: "claim-1" } }
    ]);
    expect(cancelledOutbox).toEqual([
      {
        where: {
          businessId: "claim-1",
          noticeKind: { in: ["expense_claim_funding_duty_notification"] },
          status: "pending"
        },
        data: { status: "dead", lastError: "payment_remaining_voided" }
      }
    ]);
  });
});

describe("ExpenseClaimService.voidRemaining", () => {
  function buildExpenseClaimService(options: {
    claimRow: Record<string, unknown>;
    actorRoles: string[];
    hasOriginalOperatingFact?: boolean;
  }) {
    const updatedClaims: unknown[] = [];
    const operatingCorrections: unknown[] = [];
    const auditRecords: unknown[] = [];

    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-fd" }])
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(async (args?: { where?: { projectId?: unknown } }) => {
          if (args?.where?.projectId === null && !("userId" in (args.where ?? {}))) {
            return [{ userId: "u-fd" }];
          }
          return options.actorRoles.map((k, i) => ({
            positionId: `pos-${i}-${k}`,
            position: { key: k }
          }));
        })
      },
      position: {
        findMany: jest.fn().mockImplementation(async (args?: { where?: { key?: string } }) => {
          if (args?.where?.key === "finance_director") {
            return [{ id: "pos-fd" }];
          }
          return options.actorRoles.map((k, i) => ({ id: `pos-${i}-${k}`, key: k }));
        })
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      $queryRaw: jest.fn().mockResolvedValue([options.claimRow]),
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue(options.claimRow),
        update: jest.fn().mockImplementation(async (args: unknown) => {
          updatedClaims.push(args);
          return {};
        })
      },
      operatingFact: {
        findUnique: jest
          .fn()
          .mockImplementation(
            async (args: { where?: { sourceType_sourceBusinessId?: { sourceBusinessId?: string } } }) => {
              const bid = args?.where?.sourceType_sourceBusinessId?.sourceBusinessId ?? "";
              if (bid.endsWith(":void_remaining")) return null;
              if (!options.hasOriginalOperatingFact) return null;
              return {
                id: "fact-orig-1",
                operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00.000Z"),
                affiliateAssignmentId: "aff-1",
                affiliateBusinessPartyVersionId: "bpv-1",
                affiliateNameSnapshot: "云南测试公司",
                affiliateCreditCodeSnapshot: "91530000TEST0001"
              };
            }
          )
      },
      paymentQueuePriority: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
      dutyNotificationOutbox: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) }
    };

    const prisma = {
      ...tx,
      $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const audit = {
      record: jest.fn().mockImplementation(async (_t: unknown, payload: unknown) => {
        auditRecords.push(payload);
      })
    };
    const operatingLedger = {
      appendConfirmedSourceInTransaction: jest
        .fn()
        .mockImplementation(async (_t: unknown, fact: unknown, _actor: string, kind: string) => {
          operatingCorrections.push({ fact, kind });
          return { id: "fact-corr-1" };
        })
    };

    const service = new ExpenseClaimService(
      prisma as never,
      {} as never,
      audit as never,
      auth as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      operatingLedger as never
    );

    return { service, updatedClaims, operatingCorrections, auditRecords, auth };
  }

  it("short-closes partially paid company daily claim (¥0.02 tail difference) into status=paid without project OperatingFact", async () => {
    const { service, updatedClaims, operatingCorrections, auditRecords } =
      buildExpenseClaimService({
        actorRoles: ["finance_staff"],
        claimRow: {
          id: "claim-tax-1",
          code: "FY-20261214-001",
          claimType: "incidental_expense",
          status: "partially_paid",
          projectId: null,
          companyEntityId: "co-1",
          costBearingCompanySpecified: false,
          costBearingCompanyEntityId: null,
          actualPurchaseBatchId: null,
          incidentalExpenseCategory: "tax_and_fee",
          applicantUserId: "u-zengying",
          applicantNameSnapshot: "曾颖",
          applicantPhoneSnapshot: null,
          handledByUserId: "u-zengying",
          payeeNameSnapshot: "待报解预算收入直接划扣",
          paymentSubject: "company",
          paymentSubjectCompanyEntityId: "co-1",
          loanFundingChannel: null,
          requestedAmountCents: 3867805n,
          loanOffsetAmountCents: 0n,
          companyPayableAmountCents: 3867805n,
          fundedAmountCents: 3867803n,
          voidedRemainingAmountCents: 0n,
          closedShortAt: null
        }
      });

    const res = await service.voidRemaining("claim-tax-1", "u-cashier", {
      reason: "银行实际划扣少0.02元尾差，按实结清",
      confirmationPassword: "pwd"
    });

    expect(res).toMatchObject({
      id: "claim-tax-1",
      status: "paid",
      paidAmountCents: "3867803",
      voidedRemainingAmountCents: "2"
    });
    expect(updatedClaims[0]).toMatchObject({
      where: { id: "claim-tax-1" },
      data: expect.objectContaining({
        status: "paid",
        companyPayableAmountCents: 3867803n,
        voidedRemainingAmountCents: 2n
      })
    });
    expect(operatingCorrections).toHaveLength(0);
    expect(auditRecords).toHaveLength(2);
  });

  it("full-voids 0-paid project reimbursement into status=voided and appends negative OperatingFact correction", async () => {
    const { service, updatedClaims, operatingCorrections } = buildExpenseClaimService({
      actorRoles: ["finance_director"],
      hasOriginalOperatingFact: true,
      claimRow: {
        id: "claim-proj-1",
        code: "FY-20261229-002",
        claimType: "reimbursement",
        status: "approved_pending_payment",
        projectId: "proj-1",
        companyEntityId: "co-1",
        costBearingCompanySpecified: false,
        costBearingCompanyEntityId: null,
        actualPurchaseBatchId: null,
        incidentalExpenseCategory: null,
        applicantUserId: "u-applicant",
        applicantNameSnapshot: "张三",
        applicantPhoneSnapshot: "13800000000",
        handledByUserId: "u-applicant",
        payeeNameSnapshot: "张三",
        paymentSubject: "company",
        paymentSubjectCompanyEntityId: "co-1",
        loanFundingChannel: null,
        requestedAmountCents: 10000n,
        loanOffsetAmountCents: 0n,
        companyPayableAmountCents: 10000n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 0n,
        closedShortAt: null
      }
    });

    const res = await service.voidRemaining("claim-proj-1", "u-fd", {
      reason: "经办人取消报销，改为下月汇总",
      confirmationPassword: "pwd"
    });

    expect(res).toMatchObject({
      status: "voided",
      paidAmountCents: "0",
      voidedRemainingAmountCents: "10000"
    });
    expect(updatedClaims[0]).toMatchObject({
      data: expect.objectContaining({
        status: "voided",
        companyPayableAmountCents: 0n,
        voidedRemainingAmountCents: 10000n
      })
    });
    expect(operatingCorrections).toHaveLength(1);
    expect(operatingCorrections[0]).toMatchObject({
      kind: "correction",
      fact: expect.objectContaining({
        projectId: "proj-1",
        adjustsFactId: "fact-orig-1",
        amountCents: 10000n,
        impacts: expect.arrayContaining([
          expect.objectContaining({ impactKind: "confirmed_cost", direction: "decrease", amountCents: 10000n }),
          expect.objectContaining({ impactKind: "payable_decrease", direction: "decrease", amountCents: 10000n })
        ])
      })
    });
  });

  it("handles loan claim 0-disbursed full void (-> voided) and partial-disbursed short-close (-> disbursed)", async () => {
    const baseLoan = {
      id: "claim-loan-1",
      code: "JK-20261229-001",
      claimType: "loan",
      projectId: null,
      companyEntityId: "co-1",
      costBearingCompanySpecified: false,
      costBearingCompanyEntityId: null,
      actualPurchaseBatchId: null,
      incidentalExpenseCategory: null,
      applicantUserId: "u-borrower",
      applicantNameSnapshot: "李四",
      applicantPhoneSnapshot: null,
      handledByUserId: "u-borrower",
      payeeNameSnapshot: "李四",
      paymentSubject: "company",
      paymentSubjectCompanyEntityId: "co-1",
      loanFundingChannel: "company",
      requestedAmountCents: 50000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 0n,
      voidedRemainingAmountCents: 0n,
      closedShortAt: null
    };

    const zero = buildExpenseClaimService({
      actorRoles: ["finance_staff"],
      claimRow: { ...baseLoan, status: "approved_pending_disbursement", fundedAmountCents: 0n }
    });
    const zeroRes = await zero.service.voidRemaining("claim-loan-1", "u-cashier", {
      reason: "借款人取消备用金申请",
      confirmationPassword: "pwd"
    });
    expect(zeroRes).toMatchObject({ status: "voided", voidedRemainingAmountCents: "50000" });

    const partial = buildExpenseClaimService({
      actorRoles: ["finance_staff"],
      claimRow: { ...baseLoan, status: "partially_disbursed", fundedAmountCents: 30000n }
    });
    const partialRes = await partial.service.voidRemaining("claim-loan-1", "u-cashier", {
      reason: "实借300元已足够，剩余200元不再放款",
      confirmationPassword: "pwd"
    });
    expect(partialRes).toMatchObject({ status: "disbursed", voidedRemainingAmountCents: "20000" });
  });

  it("locks Project FOR UPDATE before ExpenseClaim FOR UPDATE during voidRemaining and rejects project drift", async () => {
    const projectClaim = {
      id: "claim-void-lock-1",
      code: "FY-20261229-LOCK",
      claimType: "incidental_expense",
      status: "partially_paid",
      projectId: "proj-lock-1",
      companyEntityId: "co-1",
      costBearingCompanySpecified: false,
      costBearingCompanyEntityId: null,
      actualPurchaseBatchId: null,
      incidentalExpenseCategory: "temporary_service",
      applicantUserId: "u-app",
      applicantNameSnapshot: "张三",
      applicantPhoneSnapshot: null,
      handledByUserId: "u-app",
      payeeNameSnapshot: "供应商A",
      paymentSubject: "company",
      paymentSubjectCompanyEntityId: "co-1",
      loanFundingChannel: null,
      requestedAmountCents: 10000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 10000n,
      fundedAmountCents: 6000n,
      voidedRemainingAmountCents: 0n,
      closedShortAt: null
    };
    const sqlLog: string[] = [];
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-fd" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-0", position: { key: "finance_staff" } }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-0", key: "finance_staff" }])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string }) => {
        const sql = String(query?.sql ?? "");
        sqlLog.push(sql);
        if (sql.includes('FROM "Project"')) return [{ id: "proj-lock-1" }];
        return [projectClaim];
      }),
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue(projectClaim),
        update: jest.fn().mockResolvedValue({})
      },
      operatingFact: { findUnique: jest.fn().mockResolvedValue(null) },
      paymentQueuePriority: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      dutyNotificationOutbox: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) }
    };
    const prisma = { ...tx, $transaction: async (fn: (c: typeof tx) => Promise<unknown>) => fn(tx) };
    const service = new ExpenseClaimService(
      prisma as never,
      {} as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
    );

    await service.voidRemaining("claim-void-lock-1", "u-cashier", {
      reason: "验证作废余款先锁项目再锁费用单",
      confirmationPassword: "pwd"
    });
    expect(sqlLog[0]).toContain('FROM "Project"');
    expect(sqlLog[1]).toContain('FROM "ExpenseClaim"');

    // Drift between pre-read and FOR UPDATE fails closed with 409
    tx.$queryRaw.mockReset().mockImplementation(async (query: { sql?: string }) => {
      const sql = String(query?.sql ?? "");
      if (sql.includes('FROM "Project"')) return [{ id: "proj-lock-1" }];
      return [{ ...projectClaim, projectId: "proj-lock-2" }];
    });
    await expect(
      service.voidRemaining("claim-void-lock-1", "u-cashier", {
        reason: "验证项目漂移拦截",
        confirmationPassword: "pwd"
      })
    ).rejects.toThrow("费用单所属项目范围已变化，请刷新后重试");
  });
});

describe("CompanyTransferRegisteredExecutionService.voidRemaining", () => {
  function buildTransferService(options: {
    confirmedExecCents: bigint;
    actorRoles?: string[];
  }) {
    const updated: unknown[] = [];
    const transferRow = {
      id: "ct-1",
      code: "HZ-20261225-C850EFB6",
      protocolVersion: 2,
      status: "approved",
      amountCents: 1500000n,
      voidedRemainingAmountCents: 0n,
      closedShortAt: null,
      sourceProjectId: "proj-1",
      destinationProjectId: null,
      applicantUserId: "u-applicant"
    };
    const roles = options.actorRoles ?? ["finance_staff"];
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-fd" }])
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(async (args?: { where?: { userId?: string } }) => {
          if (args?.where?.userId) {
            return roles.map((k, i) => ({ positionId: `p-${i}-${k}`, projectId: null }));
          }
          return [{ userId: "u-fd" }];
        })
      },
      position: {
        findMany: jest.fn().mockImplementation(async (args?: { where?: { key?: string } }) => {
          if (args?.where?.key === "finance_director") return [{ id: "pos-fd" }];
          return roles.map((k, i) => ({ id: `p-${i}-${k}`, key: k }));
        })
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockImplementation(async (query: { strings?: readonly string[] } | string) => {
        const sql = typeof query === "string" ? query : (query?.strings ?? []).join(" ");
        if (sql.includes('FROM "Project"')) {
          return [{ id: "proj-1", isActive: true }];
        }
        return roles.map((key) => ({ key }));
      }),
      companyTransfer: {
        findUnique: jest.fn().mockResolvedValue(transferRow),
        findUniqueOrThrow: jest.fn().mockResolvedValue(transferRow),
        update: jest.fn().mockImplementation(async (arg: unknown) => {
          updated.push(arg);
          return {};
        })
      },
      registeredCompanyTransferExecution: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            options.confirmedExecCents > 0n
              ? [{ amountCents: options.confirmedExecCents }]
              : []
          )
      },
      paymentQueuePriority: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      dutyNotificationOutbox: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) }
    };
    const prisma = {
      ...tx,
      $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined)
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new CompanyTransferRegisteredExecutionService(
      prisma as never,
      auth as never,
      audit as never,
      {} as never
    );
    return { service, updated, audit };
  }

  it("transitions 0-paid V2 company transfer to abandoned and partial-paid to approved with voidedRemainingAmountCents", async () => {
    const zero = buildTransferService({ confirmedExecCents: 0n });
    const zeroRes = await zero.service.voidRemaining("u-cashier", "ct-1", {
      reason: "资金计划调整取消本次互转",
      confirmationPassword: "pwd"
    });
    expect(zeroRes).toMatchObject({
      status: "abandoned",
      executedCents: "0",
      voidedRemainingAmountCents: "1500000"
    });
    expect(zero.updated[0]).toMatchObject({
      data: expect.objectContaining({
        status: "abandoned",
        voidedRemainingAmountCents: 1500000n
      })
    });

    const partial = buildTransferService({ confirmedExecCents: 500000n });
    const partialRes = await partial.service.voidRemaining("u-cashier", "ct-1", {
      reason: "已转5000元足够使用，作废剩余10000元额度",
      confirmationPassword: "pwd"
    });
    expect(partialRes).toMatchObject({
      status: "approved",
      executedCents: "500000",
      voidedRemainingAmountCents: "1000000"
    });
    expect(partial.updated[0]).toMatchObject({
      data: expect.objectContaining({
        status: "approved",
        voidedRemainingAmountCents: 1000000n
      })
    });
  });

  it("rejects non-Option-A actor (finance_accountant)", async () => {
    const denied = buildTransferService({
      confirmedExecCents: 0n,
      actorRoles: ["finance_accountant"]
    });
    await expect(
      denied.service.voidRemaining("u-acc", "ct-1", {
        reason: "尝试越权作废",
        confirmationPassword: "pwd"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("blocks reversing a confirmed execution after transfer has been short-closed", async () => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_director" }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "p-1", projectId: null }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", key: "finance_director" }]) },
      registeredCompanyTransferExecution: {
        findUnique: jest.fn().mockResolvedValue({
          id: "exec-1",
          transferId: "ct-1",
          status: "confirmed",
          transfer: {
            id: "ct-1",
            sourceProjectId: null,
            destinationProjectId: null,
            closedShortAt: new Date("2026-12-29T06:00:00.000Z"),
            voidedRemainingAmountCents: 1000000n
          }
        })
      }
    };
    const prisma = {
      ...tx,
      $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)
    };
    const service = new CompanyTransferRegisteredExecutionService(
      prisma as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { record: jest.fn() } as never,
      {} as never
    );

    await expect(
      service.reverse("u-fd", "ct-1", "exec-1", {
        idempotencyKey: "rev-short-closed-1",
        reason: "冲销测试",
        confirmationPassword: "pwd"
      })
    ).rejects.toThrow(ConflictException);
  });
});

describe("MeService.collectPaymentVoidNotices", () => {
  it("surfaces recent void notices only to notifyUserIds with exact Vue Router target paths for all 7 domains", async () => {
    const createdAt = new Date("2026-12-29T07:00:00.000Z");
    const prisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "log-1",
            businessType: "expense_claim",
            businessId: "ec-1",
            actorUserId: "u-cashier",
            createdAt,
            metadata: {
              code: "FY-001",
              notifyUserIds: ["u-applicant", "u-fd"],
              isFullUnpaidVoid: false,
              noticeTitle: "待付申请单已按实结清并作废剩余（FY-001）",
              noticeSummary: "已实付 ¥38678.03，作废剩余未付 ¥0.02；原因：尾差"
            }
          },
          {
            id: "log-2",
            businessType: "payment_request",
            businessId: "pay-1",
            actorUserId: "u-cashier",
            createdAt,
            metadata: { code: "FK-001", notifyUserIds: ["u-fd"], isFullUnpaidVoid: true }
          },
          {
            id: "log-3",
            businessType: "spot_procurement_payment",
            businessId: "sp-1",
            actorUserId: "u-cashier",
            createdAt,
            metadata: { code: "LC-001", notifyUserIds: ["u-fd"], isFullUnpaidVoid: false }
          },
          {
            id: "log-4",
            businessType: "temporary_contract_advance",
            businessId: "tca-1",
            actorUserId: "u-cashier",
            createdAt,
            metadata: { code: "ZF-001", notifyUserIds: ["u-fd"], isFullUnpaidVoid: true }
          },
          {
            id: "log-5",
            businessType: "company_transfer",
            businessId: "ct-1",
            actorUserId: "u-cashier",
            createdAt,
            metadata: { code: "HZ-001", notifyUserIds: ["u-fd"], isFullUnpaidVoid: false }
          },
          {
            id: "log-6",
            businessType: "registered_principal_return",
            businessId: "pr-1",
            actorUserId: "u-cashier",
            createdAt,
            metadata: { code: "PR-001", notifyUserIds: ["u-fd"], isFullUnpaidVoid: false }
          },
          {
            id: "log-7",
            businessType: "outbound_loan",
            businessId: "ol-1",
            actorUserId: "u-cashier",
            createdAt,
            metadata: { code: "CJ-001", notifyUserIds: ["u-fd"], isFullUnpaidVoid: true }
          }
        ])
      }
    };

    const meService = new MeService(prisma as never, {} as never);
    const collect = (
      meService as unknown as {
        collectPaymentVoidNotices: (userId: string, now: Date) => Promise<Array<Record<string, unknown>>>;
      }
    ).collectPaymentVoidNotices.bind(meService);

    const fdNotices = await collect("u-fd", new Date("2026-12-29T08:00:00.000Z"));
    expect(fdNotices.map((n) => n.targetPath)).toEqual([
      "/费用与报销/ec-1",
      "/付款管理/pay-1",
      "/零星材料付款/sp-1",
      "/待补合同暂付款/tca-1",
      "/公司互转台账?transferId=ct-1",
      "/垫资本金归还/pr-1",
      "/借款总台账/对外出借/ol-1"
    ]);

    const cashierNotices = await collect("u-cashier", new Date("2026-12-29T08:00:00.000Z"));
    expect(cashierNotices).toHaveLength(0);
  });
});

describe("Audit remediation regressions (P0/P1/P2 backend void fixes)", () => {
  it("P0-2: ExpenseClaimService.voidRemaining aggregates PaymentExecutionRefund and handles partial, full-paid-then-refunded, and 0-net-paid cases", async () => {
    const runVoidCase = async (params: {
      payableCents: bigint;
      fundedCents: bigint;
      refundedCents: bigint;
      loanOffsetAmountCents?: bigint;
    }) => {
      const updatedClaims: Array<{ data: Record<string, unknown> }> = [];
      const operatingCorrections: Array<{ fact: Record<string, unknown>; kind: string }> = [];
      const claimRow = {
        id: "claim-ref-1",
        code: "FY-20261229-REF1",
        claimType: "reimbursement",
        status: "partially_paid",
        projectId: "proj-1",
        companyEntityId: "co-1",
        costBearingCompanySpecified: false,
        costBearingCompanyEntityId: null,
        actualPurchaseBatchId: null,
        incidentalExpenseCategory: null,
        applicantUserId: "u-applicant",
        applicantNameSnapshot: "张三",
        applicantPhoneSnapshot: "13800000000",
        handledByUserId: "u-applicant",
        payeeNameSnapshot: "张三",
        paymentSubject: "company",
        paymentSubjectCompanyEntityId: "co-1",
        loanFundingChannel: null,
        requestedAmountCents: params.payableCents + (params.loanOffsetAmountCents ?? 0n),
        loanOffsetAmountCents: params.loanOffsetAmountCents ?? 0n,
        companyPayableAmountCents: params.payableCents,
        fundedAmountCents: params.fundedCents,
        voidedRemainingAmountCents: 0n,
        closedShortAt: null
      };
      const tx = {
        user: {
          findUnique: jest.fn().mockResolvedValue({ isActive: true }),
          findMany: jest.fn().mockResolvedValue([{ id: "u-fd" }])
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: "p-cashier", position: { key: "finance_staff" } }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "p-cashier", key: "finance_staff" }])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockResolvedValue([claimRow]),
        paymentExecutionRefund: {
          aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: params.refundedCents } })
        },
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue(claimRow),
          update: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => {
            updatedClaims.push(args);
            return {};
          })
        },
        operatingFact: {
          findUnique: jest.fn().mockImplementation(
            async (args: { where?: { sourceType_sourceBusinessId?: { sourceBusinessId?: string } } }) => {
              if (args?.where?.sourceType_sourceBusinessId?.sourceBusinessId?.endsWith(":void_remaining")) {
                return null;
              }
              return {
                id: "fact-orig-ref",
                operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00.000Z"),
                affiliateAssignmentId: "aff-1",
                affiliateBusinessPartyVersionId: "bpv-1",
                affiliateNameSnapshot: "施工企业甲",
                affiliateCreditCodeSnapshot: null
              };
            }
          )
        },
        paymentQueuePriority: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
        dutyNotificationOutbox: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) }
      };
      const prisma = { ...tx, $transaction: async (fn: (c: typeof tx) => Promise<unknown>) => fn(tx) };
      const service = new ExpenseClaimService(
        prisma as never,
        {} as never,
        { record: jest.fn().mockResolvedValue(undefined) } as never,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
        undefined, undefined, undefined, undefined, undefined,
        undefined, undefined, undefined, undefined,
        {
          appendConfirmedSourceInTransaction: jest.fn().mockImplementation(
            async (_t: unknown, fact: Record<string, unknown>, _a: string, kind: string) => {
              operatingCorrections.push({ fact, kind });
              return { id: "fact-corr-ref" };
            }
          )
        } as never
      );
      const res = await service.voidRemaining("claim-ref-1", "u-cashier", {
        reason: "退款后不再补付剩余金额",
        confirmationPassword: "pwd"
      });
      return { res, updated: updatedClaims[0]?.data, correction: operatingCorrections[0]?.fact };
    };

    // Paid 6000/10000, refunded 4000 -> netPaid=2000, voids 8000 -> status=paid
    const partialAfterRefund = await runVoidCase({
      payableCents: 10000n,
      fundedCents: 6000n,
      refundedCents: 4000n
    });
    expect(partialAfterRefund.res).toMatchObject({
      status: "paid",
      paidAmountCents: "2000",
      voidedRemainingAmountCents: "8000"
    });
    expect(partialAfterRefund.updated).toMatchObject({
      status: "paid",
      companyPayableAmountCents: 2000n,
      voidedRemainingAmountCents: 8000n
    });
    expect(partialAfterRefund.correction).toMatchObject({ amountCents: 8000n });

    // Paid 10000/10000, refunded 3000 -> netPaid=7000, voids 3000 (must NOT throw 409)
    const fullPaidThenRefunded = await runVoidCase({
      payableCents: 10000n,
      fundedCents: 10000n,
      refundedCents: 3000n
    });
    expect(fullPaidThenRefunded.res).toMatchObject({
      status: "paid",
      paidAmountCents: "7000",
      voidedRemainingAmountCents: "3000"
    });

    // Paid 6000/10000, refunded 6000 -> netPaid=0, loanOffset=0 -> full void status=voided
    const zeroNetPaid = await runVoidCase({
      payableCents: 10000n,
      fundedCents: 6000n,
      refundedCents: 6000n
    });
    expect(zeroNetPaid.res).toMatchObject({
      status: "voided",
      paidAmountCents: "0",
      voidedRemainingAmountCents: "10000"
    });
    expect(zeroNetPaid.updated).toMatchObject({
      status: "voided",
      companyPayableAmountCents: 0n,
      voidedRemainingAmountCents: 10000n
    });
  });

  it("P0-2: ExpenseClaimService.recordPayment({ voidRemainingAfterPayment: true }) uses netPaidCents when prior refund exists", async () => {
    const updatedClaims: Array<{ data: Record<string, unknown> }> = [];
    const operatingCorrections: Array<{ fact: Record<string, unknown> }> = [];
    const claimRow = {
      id: "claim-ref-pay-1",
      code: "FY-20261229-REF2",
      claimType: "reimbursement",
      status: "partially_paid",
      projectId: "proj-1",
      generalProcurementId: null,
      companyEntityId: "co-1",
      companyEntityNameSnapshot: "测试公司",
      costBearingCompanySpecified: false,
      costBearingCompanyEntityId: null,
      actualPurchaseBatchId: null,
      incidentalExpenseCategory: null,
      applicantUserId: "u-applicant",
      applicantNameSnapshot: "张三",
      applicantPhoneSnapshot: null,
      handledByUserId: "u-applicant",
      payeeNameSnapshot: "张三",
      paymentSubject: "company",
      paymentSubjectCompanyEntityId: "co-1",
      companyPayableAmountCents: 10000n,
      fundedAmountCents: 6000n,
      voidedRemainingAmountCents: 0n,
      closedShortAt: null,
      closedShortReason: null
    };
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-fd" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "p-cashier", position: { key: "finance_staff" } }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "p-cashier", key: "finance_staff" }])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockImplementation(async (query: { strings?: readonly string[] } | string) => {
        const sql = typeof query === "string" ? query : (query?.strings ?? []).join(" ");
        if (sql.includes('FROM "Project"')) {
          return [{ id: "proj-1", isActive: true }];
        }
        return [claimRow];
      }),
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue(claimRow),
        update: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => {
          updatedClaims.push(args);
          return {};
        })
      },
      expenseClaimPaymentExecution: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "exec-ref-2" })
      },
      paymentExecutionRefund: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 4000n } })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({ id: "voucher-ref-2", uploadedByUserId: "u-cashier" })
      },
      operatingFact: {
        findUnique: jest.fn().mockImplementation(
          async (args: { where?: { sourceType_sourceBusinessId?: { sourceBusinessId?: string } } }) => {
            if (args?.where?.sourceType_sourceBusinessId?.sourceBusinessId?.endsWith(":void_remaining")) {
              return null;
            }
            return {
              id: "fact-orig-ref2",
              operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00.000Z"),
              affiliateAssignmentId: "aff-1",
              affiliateBusinessPartyVersionId: "bpv-1",
              affiliateNameSnapshot: "施工企业甲",
              affiliateCreditCodeSnapshot: null
            };
          }
        )
      },
      paymentQueuePriority: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      dutyNotificationOutbox: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) }
    };
    const prisma = { ...tx, $transaction: async (fn: (c: typeof tx) => Promise<unknown>) => fn(tx) };
    const service = new ExpenseClaimService(
      prisma as never,
      {} as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      undefined,
      undefined,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(null) } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        appendConfirmedSourceInTransaction: jest.fn().mockImplementation(
          async (_t: unknown, fact: Record<string, unknown>) => {
            operatingCorrections.push({ fact });
            return { id: "fact-corr-ref2" };
          }
        )
      } as never
    );

    const appendSpy = jest
      .spyOn(registeredOperationalPayment, "appendRegisteredOperationalPayment")
      .mockResolvedValue({ actualPayerCompanyId: "co-1", relationshipEntryId: null });
    let res: Awaited<ReturnType<ExpenseClaimService["recordPayment"]>>;
    try {
      res = await service.recordPayment("claim-ref-pay-1", "u-cashier", {
        amountCents: "5000",
        paidAt: "2026-12-29",
        paymentMethod: "bank_transfer",
        voucherFileId: "voucher-ref-2",
        confirmationPassword: "pwd",
        registeredFunding: {
          scopeKey: "company:co-1",
          expectedRegistrationId: "44444444-4444-4444-8444-444444444444",
          openingTreatment: "included_in_opening",
          openingReason: "测试期初核对",
          openingEvidence: "测试依据"
        },
        voidRemainingAfterPayment: true,
        voidRemainingReason: "退款后补付50元结清，作废余款30元"
      });
    } finally {
      appendSpy.mockRestore();
    }

    expect(res).toMatchObject({ status: "paid" });
    // funded=6000+5000=11000, refunded=4000 => netPaid=7000, voidedRemaining=3000
    expect(updatedClaims[0]?.data).toMatchObject({
      fundedAmountCents: 11000n,
      companyPayableAmountCents: 7000n,
      voidedRemainingAmountCents: 3000n,
      status: "paid"
    });
    expect(operatingCorrections).toHaveLength(1);
    expect(operatingCorrections[0]?.fact).toMatchObject({ amountCents: 3000n });
  });

  it("P0-1: OperatingLedgerService permits unassigned costBearingCompany on expense_claim_approval :void_remaining correction", async () => {
    const prevSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    process.env.OPERATING_LEDGER_DB_WRITE_SECRET = "test-secret";
    try {
      const confirmedAt = new Date("2026-12-29T08:00:00.000Z");
      const snapshot = buildExpenseClaimVoidRemainingOperatingSnapshot({
        claim: {
          id: "claim-unassigned-1",
          code: "FY-20261229-UN1",
          claimType: "incidental_expense",
          projectId: "proj-1",
          companyEntityId: null,
          costBearingCompanySpecified: true,
          costBearingCompanyEntityId: null,
          actualPurchaseBatchId: null,
          incidentalExpenseCategory: "temporary_service",
          applicantUserId: "u-applicant",
          applicantNameSnapshot: "张三",
          payeeNameSnapshot: "零星服务商"
        },
        originalFact: {
          id: "fact-orig-unassigned",
          operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00.000Z"),
          affiliateAssignmentId: "aff-1",
          affiliateBusinessPartyVersionId: "bpv-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: null
        },
        voidedCents: 800n,
        actorUserId: "u-custodian",
        reason: "公共现金待付余款作废",
        confirmedAt
      });
      const mapped = new ExpenseClaimApprovalOperatingSourceAdapter().toOperatingFactInput(snapshot);
      expect(mapped.entryKind).toBe("correction");
      expect(mapped.input.subjects.costBearingCompany).toBeUndefined();

      const tx = {
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "u-custodian", isActive: true, name: "保管人" })
        },
        businessPartyVersion: {
          findUnique: jest.fn().mockResolvedValue(null)
        },
        $executeRaw: jest.fn().mockResolvedValue(1),
        $queryRaw: jest.fn().mockImplementation(async () => [
          {
            id: "fact-corr-unassigned",
            projectId: "proj-1",
            sourceType: "expense_claim_approval",
            sourceBusinessId: "claim-unassigned-1:void_remaining",
            sourceVersion: 2,
            entryKind: "correction",
            createdAt: confirmedAt
          }
        ]),
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: "proj-1",
            isActive: true,
            operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z"),
            contractingMode: "external_construction_enterprise",
            generalContractorCompanyEntityId: null
          })
        },
        projectAffiliateAssignment: {
          findFirst: jest.fn().mockResolvedValue({
            id: "aff-1",
            businessPartyVersionId: "bpv-1",
            affiliateNameSnapshot: "施工企业甲",
            affiliateCreditCodeSnapshot: null
          })
        },
        operatingFact: {
          findFirst: jest.fn().mockResolvedValue({
            id: "fact-orig-unassigned",
            sourceBusinessId: "claim-unassigned-1"
          }),
          findUnique: jest.fn().mockImplementation(
            async (args: { where?: { id?: string; sourceType_sourceBusinessId?: { sourceBusinessId?: string } } }) => {
              if (args?.where?.id === "fact-orig-unassigned") {
                return {
                  id: "fact-orig-unassigned",
                  projectId: "proj-1",
                  status: "confirmed",
                  entryKind: "original",
                  amountCents: 800n,
                  numericProtocolVersion: 1,
                  impacts: [],
                  adjustments: []
                };
              }
              return null;
            }
          )
        },
        operatingImpactEntry: {
          findUnique: jest.fn().mockResolvedValue(null)
        },
        expenseClaim: {
          findFirst: jest.fn().mockResolvedValue({ id: "claim-unassigned-1" })
        }
      };

      const ledger = new OperatingLedgerService(tx as never);
      await expect(
        ledger.appendConfirmedSourceInTransaction(tx as never, mapped.input, "u-custodian", "correction")
      ).resolves.toMatchObject({ created: true, id: "fact-corr-unassigned" });

      await expect(
        ledger.materializeSourceForComparisonInTransaction(tx as never, mapped.input, "correction")
      ).resolves.toMatchObject({ entryKind: "correction" });
    } finally {
      if (prevSecret === undefined) delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
      else process.env.OPERATING_LEDGER_DB_WRITE_SECRET = prevSecret;
    }
  });

  it("P1-7: ensureLoanFinalDisbursementPdf succeeds for short-closed loan and standalone voidRemaining triggers final PDF", async () => {
    const uploadedFiles: unknown[] = [];
    const createdPdfs: unknown[] = [];
    const claimRow = {
      id: "claim-loan-short-1",
      code: "JK-20261229-SHORT1",
      claimType: "loan",
      status: "disbursed",
      companyEntityNameSnapshot: "测试公司",
      loanFundingChannel: "company",
      projectId: null,
      applicantNameSnapshot: "李四",
      handledByNameSnapshot: "李四",
      payeeNameSnapshot: "李四",
      payeeAccountNameSnapshot: "李四",
      reason: "项目备用金",
      requestedAmountCents: 50000n,
      fundedAmountCents: 30000n,
      voidedRemainingAmountCents: 20000n
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ status: "disbursed" }]),
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue(claimRow)
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async (args: unknown) => {
          createdPdfs.push(args);
          return { id: "pdf-loan-1", fileId: "file-loan-pdf-1" };
        })
      },
      archiveRecord: {
        create: jest.fn().mockResolvedValue({ id: "archive-loan-1" })
      },
      employeeProjectLoanEntry: {
        findMany: jest.fn().mockResolvedValue([
          {
            occurredAt: new Date("2026-12-28T00:00:00.000Z"),
            paymentMethod: "bank_transfer",
            amountCents: 30000n,
            note: "首次放款300元",
            fundingChannel: "company",
            fundAccountId: null
          }
        ])
      }
    };
    const prisma = { ...tx, $transaction: async (fn: (c: typeof tx) => Promise<unknown>) => fn(tx) };
    const files = {
      uploadPrivateFile: jest.fn().mockImplementation(async (args: unknown) => {
        uploadedFiles.push(args);
        return { id: "file-loan-pdf-1" };
      })
    };
    const service = new ExpenseClaimService(
      prisma as never,
      {} as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      files as never
    );

    const pdfSpy = jest
      .spyOn(expenseClaimFinalPdf, "renderExpenseClaimFinalPaymentPdf")
      .mockResolvedValue(Buffer.from("%PDF-1.4"));
    try {
      const pdfResult = await service.generateLoanFinalDisbursementPdf("claim-loan-short-1", "u-cashier");
      expect(pdfResult).toEqual({
        pdfDocumentId: "pdf-loan-1",
        fileId: "file-loan-pdf-1",
        existed: false
      });
      expect(pdfSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          requestedAmountCents: 50000n,
          companyPayableAmountCents: 30000n,
          paidAmountCents: 30000n
        })
      );
      expect(uploadedFiles).toHaveLength(1);
      expect(createdPdfs).toHaveLength(1);
    } finally {
      pdfSpy.mockRestore();
    }
  });

  it("P0-3 & P2-14: SpotProcurementPaymentService.voidRemaining enforces 404/403 before password, appends direct_v2 operating correction, and refreshes archive on short-close to paid", async () => {
    const confirmPassword = jest.fn().mockResolvedValue(undefined);
    const tryCreateVersion = jest.fn().mockResolvedValue(undefined);
    const operatingCorrections: Array<{ fact: Record<string, unknown>; kind: string }> = [];

    // 1. 404 before password verification
    const notFoundPrisma = {
      spotProcurementPayment: { findUnique: jest.fn().mockResolvedValue(null) }
    };
    const notFoundSvc = new SpotProcurementPaymentService(
      notFoundPrisma as never,
      { record: jest.fn() } as never,
      { assertEnabled: jest.fn() } as never,
      { confirmPassword } as never,
      {} as never,
      { tryRefreshLatestForBusiness: jest.fn() } as never,
      {} as never
    );
    await expect(
      notFoundSvc.voidRemaining("sp-missing", "u-cashier", {
        reason: "测试不存在单据",
        confirmationPassword: "wrong"
      })
    ).rejects.toThrow(NotFoundException);
    expect(confirmPassword).not.toHaveBeenCalled();

    // 2. Partial short-close on non-batch direct_v2 payment -> appends OperatingFact correction + calls archives.tryCreateVersion
    const paymentRow = {
      id: "sp-direct-1",
      projectId: "proj-1",
      procurementId: "proc-1",
      procurementVersionId: "ver-1",
      code: "LC-20261229-001",
      status: "partially_paid",
      settlementAmountCents: 10000n,
      supplierBalanceAmountCents: 0n,
      companyPaymentAmountCents: 10000n,
      paidAmountCents: 6000n,
      executedSupplierBalanceAmountCents: 0n,
      canceledAmountCents: 0n,
      canceledCompanyPaymentAmountCents: 0n,
      canceledSupplierBalanceAmountCents: 0n,
      handlerUserId: "u-material",
      invalidatedAt: null,
      paymentType: "company_direct",
      payerAccountKind: "company",
      approvalAmountCents: 10000n,
      draftOrigin: "direct_v2",
      actualPurchaseBatchId: null,
      closedShortAt: null,
      closedShortReason: null
    };
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-cashier", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-fd" }])
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(async (args?: { where?: { userId?: string } }) => {
          if (args?.where?.userId) return [{ positionId: "p-cashier", position: { key: "finance_staff" } }];
          return [{ userId: "u-fd" }];
        })
      },
      position: {
        findMany: jest.fn().mockImplementation(async (args?: { where?: { key?: string } }) => {
          if (args?.where?.key === "finance_director") return [{ id: "pos-fd" }];
          return [{ id: "p-cashier", key: "finance_staff" }];
        })
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue(paymentRow),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      spotProcurementPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 6000n }])
      },
      operatingFact: {
        findUnique: jest.fn().mockImplementation(
          async (args: { where?: { sourceType_sourceBusinessId?: { sourceBusinessId?: string } } }) => {
            if (args?.where?.sourceType_sourceBusinessId?.sourceBusinessId?.endsWith(":void_remaining")) {
              return null;
            }
            return {
              id: "fact-spot-orig-1",
              operatingLedgerEffectiveDateSnapshot: new Date("2026-01-01T00:00:00.000Z"),
              affiliateAssignmentId: "aff-1",
              affiliateBusinessPartyVersionId: "bpv-1",
              affiliateNameSnapshot: "施工企业甲",
              affiliateCreditCodeSnapshot: null,
              costBearingCompanySubjectKind: "construction_enterprise",
              costBearingCompanySubjectId: "bpv-1"
            };
          }
        )
      },
      paymentQueuePriority: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      dutyNotificationOutbox: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: "ver-1",
            currentVersionId: "ver-1",
            versionStatus: "approved",
            rootStatus: "approved_in_progress",
            procurementId: "proc-1",
            projectId: "proj-1",
            requestProtocolVersion: 2
          }
        ])
        .mockResolvedValueOnce([paymentRow])
    };
    const prisma = { ...tx, $transaction: async (fn: (c: typeof tx) => Promise<unknown>) => fn(tx) };
    const spotSvc = new SpotProcurementPaymentService(
      prisma as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      { assertEnabled: jest.fn() } as never,
      { confirmPassword } as never,
      {} as never,
      { tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      { tryCreateVersion } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never,
      undefined,
      undefined,
      undefined,
      {
        appendConfirmedSourceInTransaction: jest.fn().mockImplementation(
          async (_t: unknown, fact: Record<string, unknown>, _a: string, kind: string) => {
            operatingCorrections.push({ fact, kind });
            return { id: "fact-spot-corr-1" };
          }
        )
      } as never
    );

    const res = await spotSvc.voidRemaining("sp-direct-1", "u-cashier", {
      reason: "尾差40元不再支付",
      confirmationPassword: "pwd"
    });
    expect(res).toMatchObject({ status: "paid", voidedRemainingAmountCents: "4000" });
    expect(operatingCorrections).toHaveLength(1);
    expect(operatingCorrections[0]).toMatchObject({
      kind: "correction",
      fact: expect.objectContaining({
        sourceType: "spot_procurement_payment_approval",
        sourceBusinessId: "sp-direct-1:void_remaining",
        adjustsFactId: "fact-spot-orig-1",
        amountCents: 4000n,
        direction: "inflow",
        impacts: [
          expect.objectContaining({
            impactKind: "confirmed_cost",
            direction: "decrease",
            costCategoryCode: "material",
            amountCents: 4000n,
            subject: { kind: "construction_enterprise", id: "bpv-1" }
          })
        ]
      })
    });
    expect(tryCreateVersion).toHaveBeenCalledWith("sp-direct-1", "u-cashier", "payment.remaining_voided");
  });

  it("P1-10: blocks comprehensive_director from 2-in-1 voidRemainingAfterPayment on PaymentRequest and TemporaryContractAdvance", async () => {
    const idempotencyKey = "11111111-1111-4111-8111-111111111111";
    const updatedAt = new Date("2026-12-29T00:00:00.000Z");

    // 1. PaymentRequest registered public_cash + voidRemainingAfterPayment -> 403 Forbidden
    const payPrisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { positionId: "p-comp", position: { key: "comprehensive_director" } }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "p-comp", key: "comprehensive_director" }])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: { findUnique: jest.fn().mockResolvedValue(null) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pay-1",
          projectId: "proj-1",
          paymentSubjectType: "our_company",
          contractId: "con-1",
          contractVersionId: "cv-1",
          updatedAt,
          remainingWithdrawnCents: null,
          status: "approved_pending_payment"
        })
      }
    };
    await expect(
      executePayment(
        {
          prisma: payPrisma as never,
          auth: { confirmPassword: jest.fn() } as never,
          audit: { record: jest.fn() } as never,
          takeoverBalances: undefined,
          operatingSources: { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never
        },
        "pay-1",
        "u-custodian",
        {
          expectedPaymentUpdatedAt: updatedAt.toISOString(),
          idempotencyKey,
          amountCents: "100",
          paidAt: "2026-12-29",
          scopeKey: "public_cash",
          expectedRegistrationId: "22222222-2222-4222-8222-222222222222",
          openingTreatment: "not_included",
          confirmationPassword: "pwd",
          voidRemainingAfterPayment: true,
          voidRemainingReason: "尝试通过公共现金越权作废余款"
        }
      )
    ).rejects.toThrow(ForbiddenException);

    // 2. TemporaryContractAdvance public_cash + voidRemainingAfterPayment -> 403 Forbidden
    const tcaPrisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true }) },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue({ id: "acc-pc", kind: "public_cash" })
      },
      publicCashCustody: {
        findUnique: jest.fn().mockResolvedValue({ currentCustodianId: "u-custodian" })
      },
      temporaryContractAdvanceExecution: { findUnique: jest.fn().mockResolvedValue(null) },
      temporaryContractAdvance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "tca-1",
          projectId: "proj-1",
          payerCompanyEntityId: "co-1",
          status: "approved_pending_payment",
          approvedAmountCents: 10000n,
          requestedAmountCents: 10000n,
          paidAmountCents: 0n,
          voidedRemainingAmountCents: 0n,
          updatedAt
        })
      }
    };
    const tcaSvc = new TemporaryContractAdvanceService(
      tcaPrisma as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      {
        effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
          globalRoleKeys: ["comprehensive_director"],
          projectRoleKeys: []
        })
      } as never,
      {} as never,
      { confirmPassword: jest.fn() } as never
    );
    await expect(
      tcaSvc.recordExecution("tca-1", "u-custodian", {
        expectedUpdatedAt: updatedAt.toISOString(),
        idempotencyKey,
        amountCents: "100",
        paidAt: "2026-12-29",
        voucherFileId: "v-1",
        scopeKey: "public_cash",
        confirmationPassword: "pwd",
        voidRemainingAfterPayment: true,
        voidRemainingReason: "尝试越权作废暂付款余款"
      })
    ).rejects.toThrow(ForbiddenException);
  });

  it("P2-11: TemporaryContractAdvanceService.voidRemaining persists voidedRemainingAmountCents + closedShort* on 0-paid abandoned void and refreshes approvalForms", async () => {
    const updatedRows: Array<{ data: Record<string, unknown> }> = [];
    const tryRefreshLatestForBusiness = jest.fn().mockResolvedValue(undefined);
    const tcaRow = {
      id: "tca-zero-1",
      code: "ZF-20261229-001",
      projectId: "proj-1",
      applicantUserId: "u-applicant",
      status: "approved_pending_payment",
      requestedAmountCents: 20000n,
      approvedAmountCents: 20000n,
      paidAmountCents: 0n,
      voidedRemainingAmountCents: 0n,
      convertedAmountCents: 0n,
      refundedAmountCents: 0n,
      expenseConvertedAmountCents: 0n,
      closedShortAt: null
    };
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-fd" }])
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "u-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd" }]) },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", isActive: true }) },
      $queryRaw: jest.fn().mockResolvedValue([tcaRow]),
      temporaryContractAdvance: {
        findUnique: jest.fn().mockResolvedValue(tcaRow),
        findUniqueOrThrow: jest.fn().mockResolvedValue(tcaRow),
        update: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => {
          updatedRows.push(args);
          return {};
        })
      },
      temporaryContractAdvanceExecution: { count: jest.fn().mockResolvedValue(0) },
      paymentQueuePriority: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      dutyNotificationOutbox: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) }
    };
    const prisma = { ...tx, $transaction: async (fn: (c: typeof tx) => Promise<unknown>) => fn(tx) };
    const svc = new TemporaryContractAdvanceService(
      prisma as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never,
      {
        effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
          globalRoleKeys: ["finance_staff"],
          projectRoleKeys: []
        })
      } as never,
      {} as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      undefined,
      { tryRefreshLatestForBusiness } as never
    );

    const res = await svc.voidRemaining("tca-zero-1", "u-cashier", {
      reason: "业务取消整单作废",
      confirmationPassword: "pwd"
    });
    expect(res).toMatchObject({ status: "abandoned", voidedRemainingAmountCents: "20000" });
    expect(updatedRows[0]?.data).toMatchObject({
      status: "abandoned",
      voidedRemainingAmountCents: 20000n,
      closedShortByUserId: "u-cashier",
      closedShortReason: "业务取消整单作废"
    });
    expect(updatedRows[0]?.data.closedShortAt).toBeInstanceOf(Date);
    expect(tryRefreshLatestForBusiness).toHaveBeenCalledWith(
      "temporary_contract_advance",
      "tca-zero-1",
      "u-cashier",
      "temporary_contract_advance.remaining_voided"
    );
  });

  it("P1-8: idempotency fingerprints and replay checks reject toggled voidRemainingAfterPayment across all 4 domains", async () => {
    const idempotencyKey = "33333333-3333-4333-8333-333333333333";

    // 1. PaymentRequest registeredPaymentFingerprint & outboundLoanOffsetFingerprint
    const baseRegistered = {
      idempotencyKey,
      expectedPaymentUpdatedAt: "2026-12-29T00:00:00.000Z",
      amountCents: "5000",
      paidAt: "2026-12-29",
      scopeKey: "company:co-1",
      expectedRegistrationId: "44444444-4444-4444-8444-444444444444",
      openingTreatment: "not_included" as const
    };
    const fpPlain = registeredPaymentFingerprint("pay-1", "u-cashier", baseRegistered);
    const fpVoid = registeredPaymentFingerprint("pay-1", "u-cashier", {
      ...baseRegistered,
      voidRemainingAfterPayment: true,
      voidRemainingReason: "尾差作废"
    });
    const fpVoidOtherReason = registeredPaymentFingerprint("pay-1", "u-cashier", {
      ...baseRegistered,
      voidRemainingAfterPayment: true,
      voidRemainingReason: "另一原因"
    });
    expect(fpPlain).not.toBe(fpVoid);
    expect(fpVoid).not.toBe(fpVoidOtherReason);

    const offsetPlain = outboundLoanOffsetFingerprint({
      paymentRequestId: "pay-1",
      actorUserId: "u-cashier",
      idempotencyKey,
      totalAmountCents: 5000n,
      cashPaidCents: 0n,
      offsetAmountCents: 5000n,
      counterpartyKey: "party:p-1",
      offsetNote: "抵扣",
      crossPartyBasis: null,
      crossPartyEvidenceFileId: null
    });
    const offsetVoid = outboundLoanOffsetFingerprint({
      paymentRequestId: "pay-1",
      actorUserId: "u-cashier",
      idempotencyKey,
      totalAmountCents: 5000n,
      cashPaidCents: 0n,
      offsetAmountCents: 5000n,
      counterpartyKey: "party:p-1",
      offsetNote: "抵扣",
      crossPartyBasis: null,
      crossPartyEvidenceFileId: null,
      voidRemainingAfterPayment: true,
      voidRemainingReason: "尾差作废"
    });
    expect(offsetPlain).not.toBe(offsetVoid);

    // 1b. PaymentRequest non-registered replay rejects toggled voidRemainingAfterPayment
    const replayPaidAt = new Date("2026-12-29T00:00:00.000Z");
    const payReplayTx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pay-1",
          projectId: "proj-1",
          contractId: "con-1",
          settlementId: null,
          contractVersionId: "cv-1",
          paymentSubjectType: "our_company",
          remainingWithdrawnCents: null,
          remainingVoidedAt: null,
          remainingVoidReason: null
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          contractId: "con-1",
          signingSubjectType: "our_company",
          draftData: null,
          companyEntityIdSnapshot: "co-1",
          companyEntityNameSnapshot: "测试公司",
          companyEntityCreditCodeSnapshot: "91530000TEST"
        })
      },
      contract: { findUnique: jest.fn().mockResolvedValue(null) }
    };
    await expect(
      assertPaymentExecutionReceiptReplay(
        { sharedAllocations: undefined },
        payReplayTx as never,
        {
          id: "exec-1",
          idempotencyKey,
          paymentRequestId: "pay-1",
          settlementId: null,
          paymentSubjectType: "our_company",
          companyEntityIdSnapshot: "co-1",
          companyEntityNameSnapshot: "测试公司",
          companyEntityCreditCodeSnapshot: "91530000TEST",
          amountCents: 5000n,
          paidAt: replayPaidAt,
          executedByUserId: "u-cashier",
          voucherFileId: "v-1",
          payerAttestationFingerprint: null
        },
        {
          paymentId: "pay-1",
          actorUserId: "u-cashier",
          idempotencyKey,
          amountCents: 5000n,
          paidAt: replayPaidAt,
          voucherFileId: "v-1",
          wagePayableBindings: [],
          payerAttestation: null,
          observationSelectionRef: null,
          voidRemainingAfterPayment: true,
          voidRemainingReason: "尾差作废"
        }
      )
    ).rejects.toThrow(ConflictException);

    // 2. ExpenseClaim recordPayment replay rejects toggled voidRemainingAfterPayment
    const ecReplayPrisma = {
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ec-1",
          claimType: "reimbursement",
          status: "partially_paid",
          projectId: "proj-1",
          companyEntityId: "co-1",
          companyEntityNameSnapshot: "测试公司",
          fundedAmountCents: 5000n,
          voidedRemainingAmountCents: 0n,
          closedShortAt: null,
          closedShortReason: null
        })
      },
      expenseClaimPaymentExecution: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ec-exec-1",
          expenseClaimId: "ec-1",
          amountCents: 5000n,
          paidAt: new Date("2026-12-29T00:00:00.000Z"),
          paymentMethod: "bank_transfer",
          recordedByUserId: "u-cashier",
          note: null
        })
      }
    };
    const ecSvc = new ExpenseClaimService(
      ecReplayPrisma as never,
      {} as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );
    await expect(
      ecSvc.recordPayment("ec-1", "u-cashier", {
        amountCents: "5000",
        paidAt: "2026-12-29",
        paymentMethod: "bank_transfer",
        voucherFileId: "v-ec-1",
        confirmationPassword: "pwd",
        registeredFunding: {
          scopeKey: "company:co-1",
          expectedRegistrationId: "44444444-4444-4444-8444-444444444444",
          openingTreatment: "included_in_opening",
          openingReason: "测试核对",
          openingEvidence: "测试依据"
        },
        voidRemainingAfterPayment: true,
        voidRemainingReason: "重放时新增作废"
      })
    ).rejects.toThrow(ConflictException);

    // 3. TemporaryContractAdvance recordExecution replay rejects toggled voidRemainingAfterPayment
    const tcaReplayPrisma = {
      temporaryContractAdvanceExecution: {
        findUnique: jest.fn().mockResolvedValue({
          id: "tca-exec-1",
          temporaryAdvanceId: "tca-1",
          amountCents: 5000n,
          paidAt: replayPaidAt
        })
      },
      temporaryContractAdvance: {
        findUnique: jest.fn().mockResolvedValue({
          voidedRemainingAmountCents: 0n,
          closedShortAt: null,
          closedShortReason: null
        })
      }
    };
    const tcaReplaySvc = new TemporaryContractAdvanceService(
      tcaReplayPrisma as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { confirmPassword: jest.fn() } as never
    );
    await expect(
      tcaReplaySvc.recordExecution("tca-1", "u-cashier", {
        expectedUpdatedAt: "2026-12-29T00:00:00.000Z",
        idempotencyKey,
        amountCents: "5000",
        paidAt: "2026-12-29",
        voucherFileId: "v-tca-1",
        confirmationPassword: "pwd",
        voidRemainingAfterPayment: true,
        voidRemainingReason: "重放时新增作废"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("P2-12: LoanLedgerService subtracts voidedRemainingYuan when summing totalLoanAmountYuan for short-closed OutboundLoans", async () => {
    const loanTx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_director" }]),
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "u-fd", isActive: true }),
        findMany: jest.fn().mockResolvedValue([])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { positionId: "pos-fd", projectId: null, position: { key: "finance_director" } }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }])
      },
      outboundLoan: {
        findMany: jest.fn().mockImplementation(async (args?: { where?: { entryMode?: string } }) => {
          if (args?.where?.entryMode === "backfill") return [];
          return [
            {
              id: "ol-short-1",
              code: "CJ-20261229-001",
              entryMode: "approval",
              status: "disbursed",
              fundingChannel: "company",
              companyEntityId: "co-1",
              borrowerKind: "external_person",
              borrowerNameSnapshot: "王五",
              counterpartyKey: "person:王五",
              projectId: null,
              projectNameSnapshot: null,
              reason: "短结借款测试",
              amountYuan: new Prisma.Decimal("1000.0000"),
              disbursedYuan: new Prisma.Decimal("600.0000"),
              voidedRemainingYuan: new Prisma.Decimal("400.0000"),
              disbursedOn: "2026-12-28",
              expectedRepayOn: "2027-01-31",
              createdByUserId: "u-fd",
              createdAt: new Date("2026-12-28T00:00:00.000Z")
            }
          ];
        })
      },
      outboundLoanDisbursement: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanWriteOff: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
      loanBilateralOffset: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = { ...loanTx, $transaction: async (fn: (c: typeof loanTx) => Promise<unknown>) => fn(loanTx) };
    const svc = new LoanLedgerService(prisma as never);
    const list = await svc.outbound("u-fd", { view: "by_loan" });
    expect(list.totals.totalLoanAmountYuan).toBe("600.0000");
  });

  it("P1-8 (cont.): SpotProcurementPaymentService.recordExecution and ExpenseClaimService.recordLoanDisbursement reject toggled voidRemainingAfterPayment on replay", async () => {
    const idempotencyKey = "55555555-5555-4555-8555-555555555555";
    const paidAt = new Date("2026-12-29T00:00:00.000Z");

    // 1. ExpenseClaim recordLoanDisbursement replay mismatch
    const loanReplayPrisma = {
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ec-loan-1",
          claimType: "loan",
          status: "partially_disbursed",
          applicantUserId: "u-borrower",
          applicantNameSnapshot: "李四",
          requestedAmountCents: 50000n,
          fundedAmountCents: 20000n,
          voidedRemainingAmountCents: 0n,
          closedShortAt: null,
          closedShortReason: null
        })
      },
      employeeProjectLoanEntry: {
        findFirst: jest.fn().mockResolvedValue({
          id: "loan-entry-1",
          sourceExpenseClaimId: "ec-loan-1",
          amountCents: 20000n,
          balanceDeltaCents: 20000n,
          occurredAt: paidAt,
          createdByUserId: "u-cashier",
          paymentMethod: "bank_transfer",
          note: null,
          openingTreatment: "not_included"
        })
      }
    };
    const loanSvc = new ExpenseClaimService(
      loanReplayPrisma as never,
      {} as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn() } as never
    );
    await expect(
      loanSvc.recordLoanDisbursement("ec-loan-1", "u-cashier", {
        amountCents: "20000",
        paidAt: "2026-12-29",
        paymentMethod: "bank_transfer",
        voucherFileId: "v-loan-1",
        confirmationPassword: "pwd",
        registeredFunding: {
          scopeKey: "company:co-1",
          expectedRegistrationId: "66666666-6666-4666-8666-666666666666",
          openingTreatment: "not_included"
        },
        voidRemainingAfterPayment: true,
        voidRemainingReason: "重放时新增作废剩余放款"
      })
    ).rejects.toThrow(ConflictException);

    // 2. SpotProcurementPayment recordExecution replay mismatch
    const spotPaymentRow = {
      id: "sp-replay-1",
      projectId: "proj-1",
      procurementId: "proc-1",
      procurementVersionId: "ver-1",
      code: "LC-20261229-REP1",
      status: "partially_paid",
      settlementAmountCents: 10000n,
      supplierBalanceAmountCents: 0n,
      companyPaymentAmountCents: 10000n,
      paidAmountCents: 4000n,
      executedSupplierBalanceAmountCents: 0n,
      canceledAmountCents: 0n,
      canceledCompanyPaymentAmountCents: 0n,
      canceledSupplierBalanceAmountCents: 0n,
      handlerUserId: "u-material",
      invalidatedAt: null,
      paymentType: null,
      payerAccountKind: "company",
      approvalAmountCents: 10000n,
      draftOrigin: "direct_v2",
      actualPurchaseBatchId: null,
      closedShortAt: null,
      closedShortReason: null
    };
    const spotTx = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: "u-cashier", isActive: true }) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "p-cashier", position: { key: "finance_staff" } }])
      },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "p-cashier", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue({ id: "sp-replay-1", projectId: "proj-1" })
      },
      spotProcurementPaymentExecution: {
        findUnique: jest.fn().mockResolvedValue({
          id: "sp-exec-1",
          paymentId: "sp-replay-1",
          amountCents: 4000n,
          paidAt,
          paymentMethod: "bank_transfer",
          executedByUserId: "u-cashier",
          voucherFileId: "v-sp-1",
          registeredOperationalPayment: null
        })
      },
      $queryRaw: jest.fn().mockImplementation(async (query: { strings?: readonly string[] } | string) => {
        const sql = typeof query === "string" ? query : (query?.strings ?? []).join(" ");
        if (sql.includes('FROM "Project"')) return [{ id: "proj-1", isActive: true }];
        if (sql.includes("RegisteredFundAccount")) return [{ id: "acc-1" }];
        if (sql.includes("SpotProcurementVersion") || sql.includes("currentVersionId")) {
          return [
            {
              id: "ver-1",
              currentVersionId: "ver-1",
              versionStatus: "approved",
              rootStatus: "approved_in_progress",
              procurementId: "proc-1",
              projectId: "proj-1",
              requestProtocolVersion: 2
            }
          ];
        }
        return [spotPaymentRow];
      })
    };
    const spotPrisma = { ...spotTx, $transaction: async (fn: (c: typeof spotTx) => Promise<unknown>) => fn(spotTx) };
    const spotReplaySvc = new SpotProcurementPaymentService(
      spotPrisma as never,
      { record: jest.fn() } as never,
      { assertEnabled: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      {
        assertCanDownloadFileById: jest.fn().mockResolvedValue(undefined),
        assertCanDownloadFile: jest.fn().mockResolvedValue(undefined)
      } as never,
      { tryRefreshLatestForBusiness: jest.fn() } as never,
      {} as never
    );
    await expect(
      spotReplaySvc.recordExecution("sp-replay-1", "u-cashier", {
        amountCents: "4000",
        paidAt: "2026-12-29",
        paymentMethod: "bank_transfer",
        voucherFileId: "v-sp-1",
        idempotencyKey,
        confirmationPassword: "pwd",
        registeredFunding: {
          scopeKey: "company:co-1",
          expectedRegistrationId: "44444444-4444-4444-8444-444444444444",
          openingTreatment: "included_in_opening",
          openingReason: "测试核对",
          openingEvidence: "测试依据"
        },
        voidRemainingAfterPayment: true,
        voidRemainingReason: "重放时新增作废剩余"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("#31 P1-2: replay of partial pay (voidRemainingAfterPayment=false) succeeds after a later standalone voidRemaining across all 4 domains while mutated true replay 409s", async () => {
    const idempotencyKey = "77777777-7777-4777-8777-777777777777";
    const paidAt = new Date("2026-12-29T00:00:00.000Z");
    const chinaPaidAt = requiredPastChinaDate("2026-12-29", "实付日期");
    const closedShortAt = new Date("2026-12-29T05:00:00.000Z");
    const standaloneReason = "事后独立作废剩余未付";

    // 1. PaymentRequest
    const payTx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pay-s1",
          projectId: "proj-1",
          contractId: "con-1",
          settlementId: null,
          contractVersionId: "cv-1",
          paymentSubjectType: "our_company",
          remainingWithdrawnCents: 6000n,
          remainingVoidedAt: closedShortAt,
          remainingVoidReason: standaloneReason
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          contractId: "con-1",
          signingSubjectType: "our_company",
          draftData: null,
          companyEntityIdSnapshot: "co-1",
          companyEntityNameSnapshot: "测试公司",
          companyEntityCreditCodeSnapshot: "91530000TEST"
        })
      },
      contract: { findUnique: jest.fn().mockResolvedValue(null) },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue({
          metadata: { mode: "short_close_standalone", reason: standaloneReason }
        })
      }
    };
    const payExec = {
      id: "exec-s1",
      idempotencyKey,
      paymentRequestId: "pay-s1",
      settlementId: null,
      paymentSubjectType: "our_company",
      companyEntityIdSnapshot: "co-1",
      companyEntityNameSnapshot: "测试公司",
      companyEntityCreditCodeSnapshot: "91530000TEST",
      amountCents: 4000n,
      paidAt,
      executedByUserId: "u-cashier",
      voucherFileId: "v-s1",
      payerAttestationFingerprint: null
    };
    await expect(
      assertPaymentExecutionReceiptReplay({ sharedAllocations: undefined }, payTx as never, payExec, {
        paymentId: "pay-s1",
        actorUserId: "u-cashier",
        idempotencyKey,
        amountCents: 4000n,
        paidAt,
        voucherFileId: "v-s1",
        wagePayableBindings: [],
        payerAttestation: null,
        observationSelectionRef: null,
        voidRemainingAfterPayment: false,
        voidRemainingReason: ""
      })
    ).resolves.toBeUndefined();
    await expect(
      assertPaymentExecutionReceiptReplay({ sharedAllocations: undefined }, payTx as never, payExec, {
        paymentId: "pay-s1",
        actorUserId: "u-cashier",
        idempotencyKey,
        amountCents: 4000n,
        paidAt,
        voucherFileId: "v-s1",
        wagePayableBindings: [],
        payerAttestation: null,
        observationSelectionRef: null,
        voidRemainingAfterPayment: true,
        voidRemainingReason: standaloneReason
      })
    ).rejects.toThrow(ConflictException);

    // 2. ExpenseClaim (reimbursement payment)
    const ecRow = {
      id: "ec-s1",
      claimType: "reimbursement",
      status: "paid",
      projectId: null,
      companyEntityId: "co-1",
      companyEntityNameSnapshot: "测试公司",
      fundedAmountCents: 4000n,
      companyPayableAmountCents: 4000n,
      voidedRemainingAmountCents: 6000n,
      closedShortAt,
      closedShortReason: standaloneReason
    };
    const ecTx = {
      $queryRaw: jest.fn().mockResolvedValue([ecRow]),
      expenseClaim: { findUnique: jest.fn().mockResolvedValue(ecRow) },
      expenseClaimPaymentExecution: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ec-exec-s1",
          expenseClaimId: "ec-s1",
          amountCents: 4000n,
          paidAt,
          paymentMethod: "bank_transfer",
          recordedByUserId: "u-cashier",
          note: null
        })
      },
      registeredOperationalPayment: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue({
          metadata: { mode: "short_close_standalone", reason: standaloneReason }
        })
      }
    };
    const ecPrisma = { ...ecTx, $transaction: async (fn: (c: typeof ecTx) => Promise<unknown>) => fn(ecTx) };
    const ecSvc = new ExpenseClaimService(
      ecPrisma as never,
      {} as never,
      { record: jest.fn() } as never,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
    );
    const readOpSpy = jest
      .spyOn(registeredOperationalPayment, "readRegisteredOperationalPayment")
      .mockResolvedValue({ actualPayerCompanyId: "co-1", relationshipEntryId: null });
    const sampleRegisteredFunding = {
      scopeKey: "company:co-1",
      expectedRegistrationId: "44444444-4444-4444-8444-444444444444",
      openingTreatment: "included_in_opening" as const,
      openingReason: "测试核对",
      openingEvidence: "测试依据"
    };
    try {
    await expect(
      ecSvc.recordPayment("ec-s1", "u-cashier", {
        amountCents: "4000",
        paidAt: "2026-12-29",
        paymentMethod: "bank_transfer",
        voucherFileId: "v-ec-s1",
        confirmationPassword: "pwd",
        registeredFunding: sampleRegisteredFunding,
        voidRemainingAfterPayment: false
      })
    ).resolves.toMatchObject({ id: "ec-exec-s1", status: "paid" });
    await expect(
      ecSvc.recordPayment("ec-s1", "u-cashier", {
        amountCents: "4000",
        paidAt: "2026-12-29",
        paymentMethod: "bank_transfer",
        voucherFileId: "v-ec-s1",
        confirmationPassword: "pwd",
        registeredFunding: sampleRegisteredFunding,
        voidRemainingAfterPayment: true,
        voidRemainingReason: standaloneReason
      })
    ).rejects.toThrow(ConflictException);

    // 3. SpotProcurementPayment
    const spRow = {
      id: "sp-s1",
      projectId: "proj-1",
      procurementId: "proc-1",
      procurementVersionId: "ver-1",
      code: "LC-S1",
      status: "paid",
      settlementAmountCents: 10000n,
      supplierBalanceAmountCents: 0n,
      companyPaymentAmountCents: 10000n,
      paidAmountCents: 4000n,
      executedSupplierBalanceAmountCents: 0n,
      canceledAmountCents: 6000n,
      canceledCompanyPaymentAmountCents: 6000n,
      canceledSupplierBalanceAmountCents: 0n,
      handlerUserId: "u-material",
      invalidatedAt: null,
      paymentType: null,
      payerAccountKind: "company",
      approvalAmountCents: 10000n,
      draftOrigin: "direct_v2",
      actualPurchaseBatchId: null,
      closedShortAt,
      closedShortReason: standaloneReason
    };
    const makeSpotTx = () => ({
      user: { findUnique: jest.fn().mockResolvedValue({ id: "u-cashier", isActive: true }) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "p-cashier", position: { key: "finance_staff" } }])
      },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "p-cashier", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findUnique: jest.fn().mockResolvedValue({ id: "sp-s1", projectId: "proj-1" }) },
      spotProcurementPaymentExecution: {
        findUnique: jest.fn().mockResolvedValue({
          id: "sp-exec-s1",
          paymentId: "sp-s1",
          amountCents: 4000n,
          paidAt: chinaPaidAt,
          paymentMethod: "bank_transfer",
          executedByUserId: "u-cashier",
          voucherFileId: "v-sp-s1",
          idempotencyKey,
          registeredOperationalPayment: null
        })
      },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue({
          metadata: { mode: "short_close_standalone", reason: standaloneReason }
        })
      },
      $queryRaw: jest.fn().mockImplementation(async (query: { strings?: readonly string[] } | string) => {
        const sql = typeof query === "string" ? query : (query?.strings ?? []).join(" ");
        if (sql.includes('FROM "Project"')) return [{ id: "proj-1", isActive: true }];
        if (sql.includes("RegisteredFundAccount")) return [{ id: "acc-1" }];
        if (sql.includes("SpotProcurementVersion") || sql.includes("currentVersionId")) {
          return [
            {
              id: "ver-1",
              currentVersionId: "ver-1",
              versionStatus: "approved",
              rootStatus: "approved_in_progress",
              procurementId: "proc-1",
              projectId: "proj-1",
              requestProtocolVersion: 2
            }
          ];
        }
        return [spRow];
      })
    });
    const buildSpotSvc = () => {
      const tx = makeSpotTx();
      const prisma = { ...tx, $transaction: async (fn: (c: typeof tx) => Promise<unknown>) => fn(tx) };
      return new SpotProcurementPaymentService(
        prisma as never,
        { record: jest.fn() } as never,
        { assertEnabled: jest.fn() } as never,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
        {
          assertCanDownloadFileById: jest.fn().mockResolvedValue(undefined),
          assertCanDownloadFile: jest.fn().mockResolvedValue(undefined)
        } as never,
        { tryRefreshLatestForBusiness: jest.fn().mockResolvedValue(undefined) } as never,
        {} as never
      );
    };
    await expect(
      buildSpotSvc().recordExecution("sp-s1", "u-cashier", {
        amountCents: "4000",
        paidAt: "2026-12-29",
        paymentMethod: "bank_transfer",
        voucherFileId: "v-sp-s1",
        idempotencyKey,
        confirmationPassword: "pwd",
        registeredFunding: sampleRegisteredFunding,
        voidRemainingAfterPayment: false
      })
    ).resolves.toMatchObject({ execution: expect.objectContaining({ id: "sp-exec-s1" }) });
    await expect(
      buildSpotSvc().recordExecution("sp-s1", "u-cashier", {
        amountCents: "4000",
        paidAt: "2026-12-29",
        paymentMethod: "bank_transfer",
        voucherFileId: "v-sp-s1",
        idempotencyKey,
        confirmationPassword: "pwd",
        registeredFunding: sampleRegisteredFunding,
        voidRemainingAfterPayment: true,
        voidRemainingReason: standaloneReason
      })
    ).rejects.toThrow(ConflictException);
    } finally {
      readOpSpy.mockRestore();
    }

    // 4. TemporaryContractAdvance
    const tcaPrisma = {
      temporaryContractAdvanceExecution: {
        findUnique: jest.fn().mockResolvedValue({
          id: "tca-exec-s1",
          temporaryAdvanceId: "tca-s1",
          amountCents: 4000n,
          paidAt
        })
      },
      temporaryContractAdvance: {
        findUnique: jest.fn().mockResolvedValue({
          voidedRemainingAmountCents: 6000n,
          closedShortAt,
          closedShortReason: standaloneReason
        })
      },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue({
          metadata: { mode: "short_close_standalone", reason: standaloneReason }
        })
      }
    };
    const tcaSvc = new TemporaryContractAdvanceService(
      tcaPrisma as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { confirmPassword: jest.fn() } as never
    );
    await expect(
      tcaSvc.recordExecution("tca-s1", "u-cashier", {
        expectedUpdatedAt: "2026-12-29T00:00:00.000Z",
        idempotencyKey,
        amountCents: "4000",
        paidAt: "2026-12-29",
        voucherFileId: "v-tca-s1",
        confirmationPassword: "pwd",
        voidRemainingAfterPayment: false
      })
    ).resolves.toMatchObject({ id: "tca-exec-s1", idempotent: true });
    await expect(
      tcaSvc.recordExecution("tca-s1", "u-cashier", {
        expectedUpdatedAt: "2026-12-29T00:00:00.000Z",
        idempotencyKey,
        amountCents: "4000",
        paidAt: "2026-12-29",
        voucherFileId: "v-tca-s1",
        confirmationPassword: "pwd",
        voidRemainingAfterPayment: true,
        voidRemainingReason: standaloneReason
      })
    ).rejects.toThrow(ConflictException);
  });

  it("#31 P1-3: FinanceReportsService computes exact net settled on refunded short-closed batch claims and overhead without double-subtraction", async () => {
    const fixedNow = new Date("2026-12-29T08:00:00.000Z");
    const emptyFindMany = () => jest.fn().mockResolvedValue([]);
    const baseTx = () => ({
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_director" }]),
      user: { findUnique: jest.fn().mockResolvedValue({ id: "u-fd", isActive: true }), findMany: emptyFindMany() },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd", projectId: null, position: { key: "finance_director" } }])
      },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", code: "XM-01", name: "测试项目" }]) },
      companyEntity: { findMany: emptyFindMany() },
      businessParty: { findMany: emptyFindMany() },
      contract: { findMany: emptyFindMany() },
      contractVersion: { findMany: emptyFindMany() },
      settlement: { findMany: emptyFindMany() },
      signedContractSettlement: { findMany: emptyFindMany() },
      paymentRequest: { findMany: emptyFindMany() },
      paymentExecution: { findMany: emptyFindMany() },
      contractInvoiceReceipt: { findMany: emptyFindMany() },
      invoiceRecord: { findMany: emptyFindMany() },
      contractLegacyDebtOffset: { findMany: emptyFindMany() },
      contractTakeoverFinancialItem: { findMany: emptyFindMany() },
      contractTakeoverBatch: { findMany: emptyFindMany() },
      projectProxyPayment: { findMany: emptyFindMany() },
      projectAffiliateContractFact: { findMany: emptyFindMany() },
      projectAffiliateSettlementFact: { findMany: emptyFindMany() },
      projectAffiliatePaymentFact: { findMany: emptyFindMany() },
      temporaryContractAdvance: { findMany: emptyFindMany() },
      temporaryContractAdvanceExecution: { findMany: emptyFindMany() },
      outboundLoan: { findMany: emptyFindMany() },
      outboundLoanDisbursement: { findMany: emptyFindMany() },
      outboundLoanRepayment: { findMany: emptyFindMany() },
      outboundLoanWriteOff: { findMany: emptyFindMany() },
      paymentExecutionOutboundLoanOffset: { findMany: emptyFindMany() },
      loanBilateralOffset: { findMany: emptyFindMany() },
      registeredFundAdvanceReceipt: { findMany: emptyFindMany() },
      registeredPrincipalReturnApplication: { findMany: emptyFindMany() },
      registeredPrincipalReturnPayment: { findMany: emptyFindMany() },
      spotProcurement: { findMany: emptyFindMany() },
      spotProcurementPayment: { findMany: emptyFindMany() },
      spotProcurementPaymentExecution: { findMany: emptyFindMany() },
      spotProcurementRefund: { findMany: emptyFindMany() },
      generalProcurement: { findMany: emptyFindMany() },
      actualPurchaseBatch: { findMany: emptyFindMany() },
      expenseClaim: { findMany: emptyFindMany() },
      expenseClaimPaymentExecution: { findMany: emptyFindMany() },
      paymentExecutionRefund: { findMany: emptyFindMany() },
      companyHistoryExpenseBatch: { findMany: emptyFindMany() },
      companyHistoryExpenseLine: { findMany: emptyFindMany() },
      bankFeeRegistration: { findMany: emptyFindMany() },
      projectCashReturn: { findMany: emptyFindMany() },
      nonOperatingIncome: { findMany: emptyFindMany() }
    });

    // 1. Batch-linked incidental_expense 1000, paid 600, short-closed 400, then post-short-close bank refund 200 -> settled = 400, supplier unpaid = 600
    const batchTx = baseTx();
    batchTx.actualPurchaseBatch.findMany.mockResolvedValue([
      {
        id: "batch-1",
        kind: "general",
        procurementId: "gp-1",
        projectId: "p-1",
        supplierName: "测试供应商甲",
        status: "cost_confirmed",
        effectiveTotalAmountCents: 100000n,
        note: "实采批次"
      }
    ]);
    batchTx.generalProcurement.findMany.mockResolvedValue([{ id: "gp-1", code: "ZHCG-01", status: "approved_pending_procurement" }]);
    batchTx.expenseClaim.findMany.mockResolvedValue([
      {
        id: "ec-batch-1",
        actualPurchaseBatchId: "batch-1",
        claimType: "incidental_expense",
        status: "paid",
        requestedAmountCents: 100000n,
        requestedAmountYuan: null,
        loanOffsetAmountCents: 0n,
        fundedAmountCents: 60000n,
        voidedRemainingAmountCents: 40000n
      }
    ]);
    batchTx.expenseClaimPaymentExecution.findMany.mockResolvedValue([
      { id: "ec-exec-b1", expenseClaimId: "ec-batch-1" }
    ]);
    batchTx.paymentExecutionRefund.findMany.mockResolvedValue([
      { expenseClaimPaymentExecutionId: "ec-exec-b1", amountCents: 20000n }
    ]);
    const batchPrisma = { ...batchTx, $transaction: async (fn: (c: typeof batchTx) => Promise<unknown>) => fn(batchTx) };
    const reportSvc1 = new FinanceReportsService(
      batchPrisma as never,
      { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
      { getSummary: jest.fn() } as never
    );
    const cpReport = await reportSvc1.getCounterpartiesReport("u-fd", {}, fixedNow);
    expect(cpReport.rows).toHaveLength(1);
    expect(cpReport.rows[0]!.procurementUnpaidYuan).toBe("600.00");

    // 2. Company overhead claimNetCents: pre-short-close refund (gross=1000, funded=600, refund=400, voided=800 -> net=200, NO double subtraction)
    //    AND post-short-close refund (gross=1000, funded=600, voided=400, refund=200 -> net=400)
    const overheadTx = baseTx();
    const dt = new Date("2026-06-15T00:00:00.000Z");
    overheadTx.expenseClaim.findMany.mockResolvedValue([
      {
        id: "ec-ov-pre",
        code: "FY-OV-PRE",
        claimType: "reimbursement",
        actualPurchaseBatchId: null,
        generalProcurementId: null,
        spotProcurementId: null,
        linkedProcurementKind: null,
        companyEntityId: "co-1",
        companyEntityNameSnapshot: "甲公司",
        paymentSubjectNameSnapshot: "甲公司",
        applicantNameSnapshot: "张三",
        reason: "短结前退款测试",
        requestedAmountCents: 100000n,
        requestedAmountYuan: null,
        loanOffsetAmountCents: 0n,
        fundedAmountCents: 60000n,
        voidedRemainingAmountCents: 80000n,
        approvedAt: dt,
        updatedAt: dt,
        createdAt: dt
      },
      {
        id: "ec-ov-post",
        code: "FY-OV-POST",
        claimType: "incidental_expense",
        actualPurchaseBatchId: null,
        generalProcurementId: null,
        spotProcurementId: null,
        linkedProcurementKind: null,
        companyEntityId: "co-1",
        companyEntityNameSnapshot: "甲公司",
        paymentSubjectNameSnapshot: "甲公司",
        applicantNameSnapshot: "李四",
        reason: "短结后退款测试",
        requestedAmountCents: 100000n,
        requestedAmountYuan: null,
        loanOffsetAmountCents: 0n,
        fundedAmountCents: 60000n,
        voidedRemainingAmountCents: 40000n,
        approvedAt: dt,
        updatedAt: dt,
        createdAt: dt
      }
    ]);
    overheadTx.expenseClaimPaymentExecution.findMany.mockResolvedValue([
      { id: "ov-exec-pre", expenseClaimId: "ec-ov-pre" },
      { id: "ov-exec-post", expenseClaimId: "ec-ov-post" }
    ]);
    overheadTx.paymentExecutionRefund.findMany.mockResolvedValue([
      { expenseClaimPaymentExecutionId: "ov-exec-pre", amountCents: 40000n },
      { expenseClaimPaymentExecutionId: "ov-exec-post", amountCents: 20000n }
    ]);
    const overheadPrisma = { ...overheadTx, $transaction: async (fn: (c: typeof overheadTx) => Promise<unknown>) => fn(overheadTx) };
    const reportSvc2 = new FinanceReportsService(
      overheadPrisma as never,
      { getProjectView: jest.fn(), getCompanyView: jest.fn() } as never,
      { getSummary: jest.fn() } as never
    );
    const ovReport = await reportSvc2.getCompanyOverheadReport("u-fd", { year: "2026", month: "6" }, fixedNow);
    // 200.00 + 400.00 = 600.00
    expect(ovReport.summary.reimbursementExpenseYuan).toBe("600.00");
  });

  it("#31 P2-4: finalizeVoidRemainingSideEffects cancels DutyNotificationOutbox by both payment.id and approval round.id when outboxBusinessId is provided", async () => {
    const outboxUpdate = jest.fn().mockResolvedValue({ count: 1 });
    const tx = {
      position: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      paymentQueuePriority: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      dutyNotificationOutbox: { updateMany: outboxUpdate }
    } as never;

    await finalizeVoidRemainingSideEffects(tx, {
      audit: { record: jest.fn().mockResolvedValue(undefined) } as never,
      actorUserId: "u-cashier",
      domainAction: "payment.request.remaining_voided",
      businessType: "payment_request",
      businessId: "pay-1",
      outboxBusinessId: "round-1",
      code: "FK-20261229-001",
      projectId: "proj-1",
      originalApprovedCents: 10000n,
      paidCents: 4000n,
      voidedRemainingCents: 6000n,
      reason: "余款作废",
      applicantUserId: "u-applicant"
    });

    expect(outboxUpdate).toHaveBeenCalledWith({
      where: {
        businessId: { in: ["pay-1", "round-1"] },
        noticeKind: { in: ["registered_payment_execution_notification_v1"] },
        status: "pending"
      },
      data: {
        status: "dead",
        lastError: "payment_remaining_voided"
      }
    });
  });
});
