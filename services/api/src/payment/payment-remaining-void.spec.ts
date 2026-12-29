import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import {
  assertVoidRemainingAuthority,
  finalizeVoidRemainingSideEffects,
  validateVoidRemainingInputs
} from "./payment-remaining-void.helper";
import { ExpenseClaimService } from "../expense-claim/expense-claim.service";
import { CompanyTransferRegisteredExecutionService } from "../company-transfer/company-transfer-registered-execution.service";
import { MeService } from "../me/me.service";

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
        where: { businessId: "claim-1", status: "queued" },
        data: { status: "cancelled", lastError: "payment_remaining_voided" }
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
      $queryRaw: jest.fn().mockResolvedValue(roles.map((key) => ({ key }))),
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
      { lockFundingContext: jest.fn().mockResolvedValue(undefined) } as never,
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
      {} as never,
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
      "/公司互转台账?recordId=ct-1",
      "/垫资本金归还/pr-1",
      "/借款总台账/对外出借/ol-1"
    ]);

    const cashierNotices = await collect("u-cashier", new Date("2026-12-29T08:00:00.000Z"));
    expect(cashierNotices).toHaveLength(0);
  });
});
