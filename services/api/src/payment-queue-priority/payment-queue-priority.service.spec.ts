import { Prisma } from "@prisma/client";
import { ConflictException, ForbiddenException } from "@nestjs/common";
import { PaymentQueuePriorityService } from "./payment-queue-priority.service";

describe("PaymentQueuePriorityService", () => {
  function buildService(options: {
    globalRoles: string[];
    projectRoles?: string[];
    claim?: Record<string, unknown> | null;
    paymentRequest?: Record<string, unknown> | null;
    spotPayment?: Record<string, unknown> | null;
    principalReturn?: Record<string, unknown> | null;
    advanceReceipt?: Record<string, unknown> | null;
    paymentAdvance?: Record<string, unknown> | null;
    existingPriority?: Record<string, unknown> | null;
  }) {
    const upserted: unknown[] = [];
    const deleted: unknown[] = [];
    const audited: unknown[] = [];
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: "u-actor",
          name: "梁昆艳",
          isActive: true
        })
      },
      userPosition: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            options.globalRoles.map((key, idx) => ({ positionId: `pos-${idx}-${key}` }))
          )
      },
      position: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            options.globalRoles.map((key, idx) => ({ id: `pos-${idx}-${key}`, key }))
          )
      },
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue(
          options.claim === undefined
            ? {
                id: "claim-1",
                code: "FY-20261229-001",
                projectId: "proj-1",
                claimType: "incidental_expense",
                status: "approved_pending_payment",
                requestedAmountCents: 10000n,
                companyPayableAmountCents: 10000n,
                fundedAmountCents: 0n,
                voidedRemainingAmountCents: 0n,
                paymentSubject: "company",
                loanFundingChannel: null
              }
            : options.claim
        )
      },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue(options.paymentRequest ?? null)
      },
      spotProcurementPayment: {
        findUnique: jest.fn().mockResolvedValue(options.spotPayment ?? null)
      },
      registeredPrincipalReturnApplication: {
        findUnique: jest.fn().mockResolvedValue(options.principalReturn ?? null)
      },
      registeredFundAdvanceReceipt: {
        findUnique: jest.fn().mockResolvedValue(options.advanceReceipt ?? null)
      },
      registeredPaymentProjectAdvance: {
        findUnique: jest.fn().mockResolvedValue(options.paymentAdvance ?? null)
      },
      paymentQueuePriority: {
        findUnique: jest.fn().mockResolvedValue(options.existingPriority ?? null),
        upsert: jest.fn().mockImplementation(async (args: unknown) => {
          upserted.push(args);
          return { updatedAt: new Date("2026-12-29T06:00:00.000Z") };
        }),
        delete: jest.fn().mockImplementation(async (args: unknown) => {
          deleted.push(args);
          return {};
        })
      }
    };
    const prisma = {
      $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)
    };
    const audit = {
      record: jest.fn().mockImplementation(async (_tx: unknown, payload: unknown) => {
        audited.push(payload);
      })
    };
    const visibility = {
      effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
        globalRoleKeys: options.globalRoles,
        projectRoleKeys: options.projectRoles ?? []
      })
    };
    const service = new PaymentQueuePriorityService(
      prisma as never,
      audit as never,
      visibility as never
    );
    return { service, upserted, deleted, audited };
  }

  it("allows cashier, finance_director, chairman, and general_manager to mark urgent/deferred with optional note", async () => {
    for (const role of ["finance_staff", "finance_director", "chairman", "general_manager"]) {
      const { service, upserted, audited } = buildService({ globalRoles: [role] });
      const res = await service.setPriority("u-actor", {
        businessType: "expense_claim",
        businessId: "claim-1",
        priority: "urgent",
        note: "老板交代今天优先打款"
      });
      expect(res).toMatchObject({
        businessType: "expense_claim",
        businessId: "claim-1",
        priority: "urgent",
        note: "老板交代今天优先打款",
        updatedByName: "梁昆艳"
      });
      expect(upserted).toHaveLength(1);
      expect(audited).toHaveLength(1);
    }
  });

  it("blocks ordinary employee, project_manager, contract_staff, and accountant with 403", async () => {
    for (const role of ["employee", "project_manager", "contract_staff", "finance_accountant", "super_admin"]) {
      const { service } = buildService({ globalRoles: [role], projectRoles: [role] });
      await expect(
        service.setPriority("u-actor", {
          businessType: "expense_claim",
          businessId: "claim-1",
          priority: "urgent"
        })
      ).rejects.toThrow(ForbiddenException);
    }
  });

  it("allows comprehensive_director only on public-cash items and rejects company-only items with 403", async () => {
    const blocked = buildService({ globalRoles: ["comprehensive_director"] });
    await expect(
      blocked.service.setPriority("u-actor", {
        businessType: "expense_claim",
        businessId: "claim-1",
        priority: "deferred"
      })
    ).rejects.toThrow(ForbiddenException);

    const allowed = buildService({
      globalRoles: ["comprehensive_director"],
      claim: {
        id: "claim-cash",
        code: "FY-20261229-CASH",
        projectId: null,
        claimType: "reimbursement",
        status: "approved_pending_payment",
        requestedAmountCents: 5000n,
        companyPayableAmountCents: 5000n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 0n,
        paymentSubject: "public_cash",
        loanFundingChannel: null
      }
    });
    const res = await allowed.service.setPriority("u-actor", {
      businessType: "expense_claim",
      businessId: "claim-cash",
      priority: "deferred",
      note: "等票据补齐"
    });
    expect(res.priority).toBe("deferred");
  });

  it("rejects non-payable items with 409 and removes row when reset to normal with empty note", async () => {
    const paid = buildService({
      globalRoles: ["finance_staff"],
      claim: {
        id: "claim-paid",
        code: "FY-PAID",
        projectId: null,
        claimType: "reimbursement",
        status: "paid",
        requestedAmountCents: 5000n,
        companyPayableAmountCents: 5000n,
        fundedAmountCents: 5000n,
        voidedRemainingAmountCents: 0n,
        paymentSubject: "company",
        loanFundingChannel: null
      }
    });
    await expect(
      paid.service.setPriority("u-actor", {
        businessType: "expense_claim",
        businessId: "claim-paid",
        priority: "urgent"
      })
    ).rejects.toThrow(ConflictException);

    const reset = buildService({
      globalRoles: ["finance_staff"],
      existingPriority: { id: "prio-1", priority: "urgent", note: "old" }
    });
    await reset.service.setPriority("u-actor", {
      businessType: "expense_claim",
      businessId: "claim-1",
      priority: "normal",
      note: ""
    });
    expect(reset.deleted).toEqual([{ where: { id: "prio-1" } }]);
  });

  it("exposes accurate canEdit capability for cashier/leader vs unauthorized roles", async () => {
    const allowed = buildService({ globalRoles: ["finance_staff"] });
    await expect(
      allowed.service.getCapability("u-actor", "expense_claim", "claim-1")
    ).resolves.toEqual({ canEdit: true });

    const denied = buildService({ globalRoles: ["finance_accountant"] });
    await expect(
      denied.service.getCapability("u-actor", "expense_claim", "claim-1")
    ).resolves.toEqual({ canEdit: false });
  });

  it("aligns comprehensive_director public-cash permissions across payment_request, expense_claim, spot_procurement_payment, and registered_principal_return", async () => {
    // 1. payment_request (our_company) is NOT public cash -> comprehensive_director rejected with 403
    const ourCompanyPayment = buildService({
      globalRoles: ["comprehensive_director"],
      paymentRequest: {
        id: "pay-1",
        code: "FK-001",
        projectId: "proj-1",
        status: "approved_pending_payment",
        paymentSubjectType: "our_company",
        approvedAmountCents: 50000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null
      }
    });
    await expect(
      ourCompanyPayment.service.getCapability("u-actor", "payment_request", "pay-1")
    ).resolves.toEqual({ canEdit: false });
    await expect(
      ourCompanyPayment.service.setPriority("u-actor", {
        businessType: "payment_request",
        businessId: "pay-1",
        priority: "urgent"
      })
    ).rejects.toThrow(ForbiddenException);

    // 2. expense_claim with null or undecided paymentSubject / null loanFundingChannel -> routes to company, rejected for comprehensive_director
    for (const claim of [
      {
        id: "claim-null",
        code: "FY-NULL",
        projectId: "proj-1",
        claimType: "reimbursement",
        status: "approved_pending_payment",
        requestedAmountCents: 5000n,
        companyPayableAmountCents: 5000n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 0n,
        paymentSubject: null,
        loanFundingChannel: null
      },
      {
        id: "claim-undecided",
        code: "FY-UND",
        projectId: "proj-1",
        claimType: "incidental_expense",
        status: "approved_pending_payment",
        requestedAmountCents: 5000n,
        companyPayableAmountCents: 5000n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 0n,
        paymentSubject: "undecided",
        loanFundingChannel: null
      },
      {
        id: "loan-null",
        code: "JK-NULL",
        projectId: "proj-1",
        claimType: "loan",
        status: "approved_pending_disbursement",
        requestedAmountCents: 5000n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 0n,
        paymentSubject: null,
        loanFundingChannel: null
      }
    ]) {
      const ctx = buildService({ globalRoles: ["comprehensive_director"], claim });
      await expect(
        ctx.service.getCapability("u-actor", "expense_claim", claim.id)
      ).resolves.toEqual({ canEdit: false });
      await expect(
        ctx.service.setPriority("u-actor", {
          businessType: "expense_claim",
          businessId: claim.id,
          priority: "urgent"
        })
      ).rejects.toThrow(ForbiddenException);
    }

    // 2b. public_cash loan IS allowed for comprehensive_director
    const publicCashLoan = buildService({
      globalRoles: ["comprehensive_director"],
      claim: {
        id: "loan-cash",
        code: "JK-CASH",
        projectId: "proj-1",
        claimType: "loan",
        status: "approved_pending_disbursement",
        requestedAmountCents: 8000n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 0n,
        paymentSubject: null,
        loanFundingChannel: "public_cash"
      }
    });
    await expect(
      publicCashLoan.service.getCapability("u-actor", "expense_claim", "loan-cash")
    ).resolves.toEqual({ canEdit: true });

    // 3. spot_procurement_payment: public_cash allowed, null/pending/company denied
    const spotNull = buildService({
      globalRoles: ["comprehensive_director"],
      spotPayment: {
        id: "spot-null",
        code: "LCFK-NULL",
        projectId: "proj-1",
        status: "approved_pending_payment",
        invalidatedAt: null,
        companyPaymentAmountCents: 10000n,
        canceledCompanyPaymentAmountCents: 0n,
        paidAmountCents: 0n,
        payerAccountKind: null
      }
    });
    await expect(
      spotNull.service.getCapability("u-actor", "spot_procurement_payment", "spot-null")
    ).resolves.toEqual({ canEdit: false });

    const spotCash = buildService({
      globalRoles: ["comprehensive_director"],
      spotPayment: {
        id: "spot-cash",
        code: "LCFK-CASH",
        projectId: "proj-1",
        status: "approved_pending_payment",
        invalidatedAt: null,
        companyPaymentAmountCents: 10000n,
        canceledCompanyPaymentAmountCents: 0n,
        paidAmountCents: 0n,
        payerAccountKind: "public_cash"
      }
    });
    await expect(
      spotCash.service.getCapability("u-actor", "spot_procurement_payment", "spot-cash")
    ).resolves.toEqual({ canEdit: true });

    // 4. registered_principal_return sourced from payment_advance -> resolves public_cash vs company account
    const prPaymentAdvanceCash = buildService({
      globalRoles: ["comprehensive_director"],
      principalReturn: {
        id: "pr-pa-cash",
        sourceKind: "payment_advance",
        sourceId: "exec-cash-1",
        projectId: "proj-1",
        status: "approved",
        approvedYuan: new Prisma.Decimal("500.0000"),
        paidYuan: new Prisma.Decimal("0.0000")
      },
      paymentAdvance: { account: { kind: "public_cash" } }
    });
    await expect(
      prPaymentAdvanceCash.service.getCapability("u-actor", "registered_principal_return", "pr-pa-cash")
    ).resolves.toEqual({ canEdit: true });
    await expect(
      prPaymentAdvanceCash.service.setPriority("u-actor", {
        businessType: "registered_principal_return",
        businessId: "pr-pa-cash",
        priority: "urgent"
      })
    ).resolves.toMatchObject({ priority: "urgent" });

    const prPaymentAdvanceCompany = buildService({
      globalRoles: ["comprehensive_director"],
      principalReturn: {
        id: "pr-pa-company",
        sourceKind: "payment_advance",
        sourceId: "exec-comp-1",
        projectId: "proj-1",
        status: "approved",
        approvedYuan: new Prisma.Decimal("500.0000"),
        paidYuan: new Prisma.Decimal("0.0000")
      },
      paymentAdvance: { account: { kind: "company" } }
    });
    await expect(
      prPaymentAdvanceCompany.service.getCapability("u-actor", "registered_principal_return", "pr-pa-company")
    ).resolves.toEqual({ canEdit: false });
    await expect(
      prPaymentAdvanceCompany.service.setPriority("u-actor", {
        businessType: "registered_principal_return",
        businessId: "pr-pa-company",
        priority: "urgent"
      })
    ).rejects.toThrow(ForbiddenException);
  });
});
