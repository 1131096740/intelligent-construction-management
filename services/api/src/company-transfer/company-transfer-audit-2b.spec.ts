import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { companyTransferProjectCash, companyTransferReservedProxy } from "./company-transfer.balance";
import { readLegacyTransferDebt } from "./company-transfer-legacy";
import { appendLegacyProxyBalances } from "./company-transfer-legacy-balances";
import { CompanyTransferReadService } from "./company-transfer-read.service";
import { CompanyTransferRegisteredExecutionService } from "./company-transfer-registered-execution.service";
import { summarizeCompanyTransfers } from "./company-transfer-summary";

describe("PR-2B Company Transfer regression guards", () => {
  describe("RegisteredOperationalPayment ghost debt & refund netting", () => {
    it("readLegacyTransferDebt rejects reversed expense execution and voided spot execution", async () => {
      const txReversedExpense = {
        registeredOperationalPayment: {
          findUnique: jest.fn().mockResolvedValue({
            id: "op-exp-rev",
            accountId: "acc-b",
            expenseExecutionId: "exp-exec-1",
            spotExecutionId: null,
            originalDebtorCompanyId: "co-a",
            actualPayerCompanyId: "co-b",
            projectId: "proj-1",
            amountCents: 50000n,
            paidAt: new Date("2026-12-01T00:00:00Z"),
            expenseExecution: { status: "reversed", reversedAt: new Date("2026-12-02T00:00:00Z"), refunds: [] },
            spotExecution: null
          })
        }
      };
      await expect(
        readLegacyTransferDebt(txReversedExpense as never, { originalOperationalPaymentId: "op-exp-rev" })
      ).rejects.toThrow(BadRequestException);

      const txVoidedSpot = {
        registeredOperationalPayment: {
          findUnique: jest.fn().mockResolvedValue({
            id: "op-spot-void",
            accountId: "acc-b",
            expenseExecutionId: null,
            spotExecutionId: "spot-exec-1",
            originalDebtorCompanyId: "co-a",
            actualPayerCompanyId: "co-b",
            projectId: "proj-1",
            amountCents: 80000n,
            paidAt: new Date("2026-12-01T00:00:00Z"),
            expenseExecution: null,
            spotExecution: { voidedAt: new Date("2026-12-03T00:00:00Z"), refunds: [] }
          })
        }
      };
      await expect(
        readLegacyTransferDebt(txVoidedSpot as never, { originalOperationalPaymentId: "op-spot-void" })
      ).rejects.toThrow(BadRequestException);
    });

    it("readLegacyTransferDebt nets refunds returned to payer company and respects asOf cutoff", async () => {
      const tx = {
        registeredOperationalPayment: {
          findUnique: jest.fn().mockResolvedValue({
            id: "op-exp-ref",
            accountId: "acc-b-1",
            expenseExecutionId: "exp-exec-2",
            spotExecutionId: null,
            originalDebtorCompanyId: "co-a",
            actualPayerCompanyId: "co-b",
            projectId: "proj-1",
            amountCents: 100000n,
            paidAt: new Date("2026-12-01T00:00:00Z"),
            expenseExecution: {
              status: "confirmed",
              reversedAt: null,
              refunds: [
                { amountCents: 30000n, accountId: "acc-b-1", receivedAt: new Date("2026-12-05T00:00:00Z") },
                { amountCents: 20000n, accountId: "acc-b-2", receivedAt: new Date("2026-12-10T00:00:00Z") },
                { amountCents: 15000n, accountId: "acc-other", receivedAt: new Date("2026-12-05T00:00:00Z") }
              ]
            },
            spotExecution: null
          })
        },
        registeredFundAccount: {
          findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => {
            if (where.id === "acc-b-2") return { companyEntityId: "co-b" };
            if (where.id === "acc-other") return { companyEntityId: "co-c" };
            return null;
          })
        }
      };

      const full = await readLegacyTransferDebt(tx as never, { originalOperationalPaymentId: "op-exp-ref" });
      expect(full?.remainingCents).toBe(50000n); // 100000 - 30000 - 20000 (ignores co-c refund)

      const asOfDec06 = await readLegacyTransferDebt(
        tx as never,
        { originalOperationalPaymentId: "op-exp-ref" },
        new Date("2026-12-06T23:59:59+08:00")
      );
      expect(asOfDec06?.remainingCents).toBe(70000n); // only Dec 05 refund applied
    });

    it("appendLegacyProxyBalances excludes reversed/voided operational payments and nets payer refunds", async () => {
      const tx = {
        interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
        registeredOperationalPayment: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "op-rev",
              accountId: "acc-b",
              expenseExecutionId: "exp-1",
              spotExecutionId: null,
              originalDebtorCompanyId: "co-a",
              actualPayerCompanyId: "co-b",
              projectId: "proj-1",
              amountCents: 50000n,
              expenseExecution: { status: "reversed", reversedAt: new Date("2026-12-02T00:00:00Z"), refunds: [] },
              spotExecution: null
            },
            {
              id: "op-void",
              accountId: "acc-b",
              expenseExecutionId: null,
              spotExecutionId: "spot-1",
              originalDebtorCompanyId: "co-a",
              actualPayerCompanyId: "co-b",
              projectId: "proj-1",
              amountCents: 60000n,
              expenseExecution: null,
              spotExecution: { voidedAt: new Date("2026-12-02T00:00:00Z"), refunds: [] }
            },
            {
              id: "op-active-refunded",
              accountId: "acc-b",
              expenseExecutionId: "exp-2",
              spotExecutionId: null,
              originalDebtorCompanyId: "co-a",
              actualPayerCompanyId: "co-b",
              projectId: "proj-1",
              amountCents: 100000n,
              expenseExecution: {
                status: "confirmed",
                reversedAt: null,
                refunds: [{ amountCents: 40000n, accountId: "acc-b", receivedAt: new Date("2026-12-04T00:00:00Z") }]
              },
              spotExecution: null
            }
          ])
        },
        registeredFundAccount: {
          findMany: jest.fn().mockResolvedValue([{ id: "acc-b", companyEntityId: "co-b" }])
        },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([
            { id: "co-a", name: "甲公司" },
            { id: "co-b", name: "乙公司" }
          ])
        },
        companyTransfer: { findMany: jest.fn().mockResolvedValue([]) },
        companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockResolvedValue([{ delta: 0n }])
      };

      const balances = await appendLegacyProxyBalances(
        tx as never,
        [],
        new Date("2026-12-31T23:59:59+08:00"),
        { projectIds: ["proj-1"] }
      );
      expect(balances.find((b) => b.companyId === "co-a")?.legacyPayableCents).toBe("60000");
      expect(balances.find((b) => b.companyId === "co-b")?.legacyReceivableCents).toBe("60000");
    });

    it("CompanyTransferReadService.list includes backdated V2 executions in asOf filter", async () => {
      const capturedTransferWhere: unknown[] = [];
      const db = {
        $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_director" }]),
        companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
        registeredCompanyTransferExecution: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce([{ transferId: "tr-v2-backdated" }])
            .mockResolvedValueOnce([
              {
                id: "exec-1",
                transferId: "tr-v2-backdated",
                amountCents: 20000n,
                paidOn: "2026-12-05",
                status: "confirmed",
                voucherFileId: "f-1",
                executedByUserId: "u-1",
                executedAsDirectorProxy: false,
                directorProxyReason: null,
                sourceRegistrationId: "reg-1",
                destinationRegistrationId: "reg-2",
                reversedAt: null,
                reversedByUserId: null,
                reversalReason: null,
                createdAt: new Date("2026-12-20T00:00:00Z")
              }
            ])
        },
        companyTransfer: {
          findMany: jest.fn().mockImplementation(async ({ where }) => {
            capturedTransferWhere.push(where);
            return [];
          })
        },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([]) },
        projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
        companyEntity: { findMany: jest.fn().mockResolvedValue([]) },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
        fundMovementRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
        interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
        registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const visibility = {
        visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["proj-1"]),
        effectiveRoleKeysByProjectInTransaction: jest.fn().mockResolvedValue(new Map([["proj-1", ["finance_director"]]]))
      };
      const reader = new CompanyTransferReadService(
        { $transaction: (fn: (tx: typeof db) => unknown) => fn(db) } as never,
        visibility as never
      );
      await reader.list("u-dir", { asOf: "2026-12-10" });

      expect(db.registeredCompanyTransferExecution.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: "confirmed", paidOn: { lte: "2026-12-10" } },
          select: { transferId: true }
        })
      );
      const serialized = JSON.stringify(capturedTransferWhere[0]);
      expect(serialized).toContain("tr-v2-backdated");
    });
  });

  describe("company-transfer.balance.ts V2 project cash & short-closed proxy reservation", () => {
    it("companyTransferProjectCash queries both V1 CompanyTransferEvent and V2 RegisteredCompanyTransferExecution", async () => {
      const sqlCalls: string[] = [];
      const tx = {
        $queryRaw: jest.fn().mockImplementation(async (sql: Prisma.Sql) => {
          sqlCalls.push(sql.strings.join("?"));
          return [{ amount: -150000n }];
        })
      };
      const cash = await companyTransferProjectCash(tx as never, "proj-1");
      expect(cash).toBe(-150000n);
      expect(sqlCalls[0]).toContain("CompanyTransferEvent");
      expect(sqlCalls[0]).toContain("RegisteredCompanyTransferExecution");
      expect(sqlCalls[0]).toContain(`exec."status" = 'confirmed'`);
    });

    it("companyTransferReservedProxy subtracts voidedRemainingAmountCents", async () => {
      const sqlCalls: string[] = [];
      const tx = {
        $queryRaw: jest.fn().mockImplementation(async (sql: Prisma.Sql) => {
          sqlCalls.push(sql.strings.join("?"));
          return [{ amount: 30000n }];
        })
      };
      const reserved = await companyTransferReservedProxy(tx as never, "proxy-1");
      expect(reserved).toBe(30000n);
      expect(sqlCalls[0]).toContain("voidedRemainingAmountCents");
    });
  });

  describe("V2 reverse() and repayment execute() original-debt guards", () => {
    it("V2 reverse() blocks reversing an original loan execution when downstream repayment transfer exists", async () => {
      const tx = {
        $queryRaw: jest.fn().mockImplementation(async (sql: Prisma.Sql) => {
          const text = sql.strings.join("?");
          if (text.includes("UserPosition")) return [{ key: "finance_director" }];
          if (text.includes("jg_company_transfer_correction_delta")) return [{ delta: 0n }];
          return [{ id: "acc-1" }];
        }),
        $executeRaw: jest.fn().mockResolvedValue(0),
        registeredCompanyTransferExecution: {
          findUnique: jest.fn().mockImplementation(async ({ where }) => {
            if (where.reversalIdempotencyKey) return null;
            return {
              id: "exec-loan-1",
              transferId: "loan-1",
              status: "confirmed",
              amountCents: 100000n,
              sourceAccountId: "acc-a",
              destinationAccountId: "acc-b",
              transfer: {
                id: "loan-1",
                code: "HZ-LOAN-1",
                kind: "loan",
                sourceCompanyId: "co-a",
                destinationCompanyId: "co-b",
                repaymentDebtorCompanyId: null,
                sourceProjectId: null,
                destinationProjectId: null,
                closedShortAt: null,
                voidedRemainingAmountCents: 0n
              },
              allocations: [],
              sourceRegistration: { id: "reg-a", version: 2 },
              destinationRegistration: { id: "reg-b", version: 2 }
            };
          }),
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: "exec-loan-1",
            transferId: "loan-1",
            status: "confirmed",
            amountCents: 100000n,
            sourceAccountId: "acc-a",
            destinationAccountId: "acc-b",
            transfer: {
              id: "loan-1",
              code: "HZ-LOAN-1",
              kind: "loan",
              sourceCompanyId: "co-a",
              destinationCompanyId: "co-b",
              repaymentDebtorCompanyId: null,
              sourceProjectId: null,
              destinationProjectId: null,
              closedShortAt: null,
              voidedRemainingAmountCents: 0n
            },
            allocations: [],
            sourceRegistration: { id: "reg-a", version: 2 },
            destinationRegistration: { id: "reg-b", version: 2 }
          }),
          findMany: jest.fn().mockResolvedValue([])
        },
        companyTransfer: {
          findMany: jest.fn().mockResolvedValue([
            { id: "rep-1", amountCents: 40000n, voidedRemainingAmountCents: 0n }
          ])
        },
        companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
        fundAccountBalanceRegistration: { findFirst: jest.fn() }
      };

      const prisma = {
        $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_director" }]),
        registeredCompanyTransferExecution: { findUnique: jest.fn().mockResolvedValue(null) },
        $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
      };
      const service = new CompanyTransferRegisteredExecutionService(
        prisma as never,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
        { record: jest.fn() } as never,
        { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never
      );

      await expect(
        service.reverse("u-dir", "loan-1", "exec-loan-1", {
          reason: "误录冲销",
          confirmationPassword: "ok",
          idempotencyKey: "rev-loan-blocked-1"
        })
      ).rejects.toThrow(ConflictException);
      expect(tx.fundAccountBalanceRegistration.findFirst).not.toHaveBeenCalled();
    });

    it("V2 repayment execute() blocks when original loan has been reversed and has zero remaining balance", async () => {
      const tx = {
        $queryRaw: jest.fn().mockImplementation(async (sql: Prisma.Sql) => {
          const text = sql.strings.join("?");
          if (text.includes("UserPosition")) return [{ key: "finance_staff" }];
          if (text.includes("jg_company_transfer_correction_delta")) return [{ delta: 0n }];
          return [{ id: "acc-1" }];
        }),
        $executeRaw: jest.fn().mockResolvedValue(0),
        companyTransfer: {
          findUnique: jest.fn().mockImplementation(async ({ where }) => {
            if (where.id === "rep-v2") {
              return {
                id: "rep-v2",
                code: "HZ-REP-1",
                kind: "repayment",
                protocolVersion: 2,
                status: "approved",
                sourceCompanyId: "co-b",
                destinationCompanyId: "co-a",
                repaymentDebtorCompanyId: "co-b",
                sourceProjectId: null,
                destinationProjectId: null,
                amountCents: 50000n,
                voidedRemainingAmountCents: 0n,
                originalTransferId: "loan-1",
                originalProxyId: null,
                originalFundMovementRelationshipId: null,
                originalInterEntityRelationshipId: null,
                originalOperationalPaymentId: null,
                reason: "归还借款",
                frozenParties: { source: { name: "乙公司" }, destination: { name: "甲公司" } }
              };
            }
            return {
              id: "loan-1",
              kind: "loan",
              status: "approved"
            };
          }),
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: "rep-v2",
            code: "HZ-REP-1",
            kind: "repayment",
            protocolVersion: 2,
            status: "approved",
            sourceCompanyId: "co-b",
            destinationCompanyId: "co-a",
            repaymentDebtorCompanyId: "co-b",
            sourceProjectId: null,
            destinationProjectId: null,
            amountCents: 50000n,
            voidedRemainingAmountCents: 0n,
            originalTransferId: "loan-1",
            originalProxyId: null,
            originalFundMovementRelationshipId: null,
            originalInterEntityRelationshipId: null,
            originalOperationalPaymentId: null,
            reason: "归还借款",
            frozenParties: { source: { name: "乙公司" }, destination: { name: "甲公司" } }
          }),
          findMany: jest.fn().mockResolvedValue([])
        },
        companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
        registeredCompanyTransferExecution: {
          findUnique: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([]) // original loan execution already reversed -> 0 confirmed
        },
        registeredFundAccount: {
          findFirst: jest.fn().mockImplementation(async ({ where }) =>
            where.companyEntityId === "co-b"
              ? { id: "acc-b", kind: "company", companyEntityId: "co-b", company: { id: "co-b", name: "乙公司", isActive: true } }
              : { id: "acc-a", kind: "company", companyEntityId: "co-a", company: { id: "co-a", name: "甲公司", isActive: true } }
          )
        },
        fundAccountBalanceRegistration: {
          findFirst: jest.fn().mockImplementation(async ({ where, select }) => {
            if (where.status === "pending_review") return null;
            if (select?.version) return { version: 2 };
            return {
              id: where.accountId === "acc-b" ? "reg-b" : "reg-a",
              accountId: where.accountId,
              version: 2,
              status: "confirmed",
              balanceYuan: new Prisma.Decimal("5000.0000"),
              asOfDate: "2026-12-01",
              coveredExecutionIds: [],
              sources: []
            };
          })
        }
      };

      const prisma = {
        $queryRaw: jest.fn().mockResolvedValue([{ key: "finance_staff" }]),
        registeredCompanyTransferExecution: { findUnique: jest.fn().mockResolvedValue(null) },
        $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx))
      };
      const service = new CompanyTransferRegisteredExecutionService(
        prisma as never,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
        { record: jest.fn() } as never,
        { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never
      );

      await expect(
        service.execute("u-cashier", "rep-v2", {
          paidOn: "2026-12-10",
          amountCents: "50000",
          expectedSourceRegistrationId: "reg-b",
          expectedDestinationRegistrationId: "reg-a",
          sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "50000" }],
          voucherFileId: "file-1",
          confirmationPassword: "ok",
          idempotencyKey: "exec-rep-blocked-1"
        })
      ).rejects.toThrow(ConflictException);
    });
  });

  describe("summarizeCompanyTransfers third-party repayment deduction", () => {
    it("deducts onBehalfPayableCents and onBehalfReceivableCents when third-party debt is subsequently repaid", () => {
      const rows = [
        {
          id: "loan-b-to-a",
          kind: "loan",
          sourceCompanyId: "co-b",
          destinationCompanyId: "co-a",
          sourceProjectId: "proj-1",
          destinationProjectId: "proj-1",
          originalTransferId: null,
          repaymentDebtorCompanyId: null,
          frozenParties: { source: { name: "乙公司" }, destination: { name: "甲公司" } }
        },
        {
          id: "rep-c-for-a-to-b",
          kind: "repayment",
          sourceCompanyId: "co-c",
          destinationCompanyId: "co-b",
          sourceProjectId: "proj-1",
          destinationProjectId: "proj-1",
          originalTransferId: "loan-b-to-a",
          repaymentDebtorCompanyId: "co-a",
          frozenParties: { source: { name: "丙公司" }, destination: { name: "乙公司" }, debtor: { name: "甲公司" } }
        },
        {
          id: "rep-a-to-c",
          kind: "repayment",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-c",
          sourceProjectId: "proj-1",
          destinationProjectId: "proj-1",
          originalTransferId: "rep-c-for-a-to-b",
          repaymentDebtorCompanyId: "co-a",
          frozenParties: { source: { name: "甲公司" }, destination: { name: "丙公司" } }
        }
      ];
      const execs = [
        { transferId: "loan-b-to-a", status: "confirmed", amountCents: 100000n },
        { transferId: "rep-c-for-a-to-b", status: "confirmed", amountCents: 100000n },
        { transferId: "rep-a-to-c", status: "confirmed", amountCents: 60000n }
      ];

      const summary = summarizeCompanyTransfers(rows, [], { includeOwn: true }, execs);
      const a = summary.find((row) => row.companyId === "co-a");
      const b = summary.find((row) => row.companyId === "co-b");
      const c = summary.find((row) => row.companyId === "co-c");
      expect(a).toMatchObject({ payableCents: "40000", onBehalfPayableCents: "40000" });
      expect(b).toMatchObject({ receivableCents: "0", payableCents: "0" });
      expect(c).toMatchObject({ receivableCents: "40000", onBehalfReceivableCents: "40000" });
    });
  });
});
