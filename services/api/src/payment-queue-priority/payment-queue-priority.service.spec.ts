import { ConflictException, ForbiddenException } from "@nestjs/common";
import { PaymentQueuePriorityService } from "./payment-queue-priority.service";

describe("PaymentQueuePriorityService", () => {
  function buildService(options: {
    globalRoles: string[];
    projectRoles?: string[];
    claim?: Record<string, unknown> | null;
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
});
