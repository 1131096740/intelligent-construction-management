import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  isThirdPartyRepaymentTransfer,
  resolveOriginalTransferDebtSides
} from "./company-transfer.domain";
import { repaymentOwnershipDate } from "./company-transfer-ownership";
import { CompanyTransferReadService } from "./company-transfer-read.service";
import { CompanyTransferRegisteredExecutionService } from "./company-transfer-registered-execution.service";
import { CompanyTransferService } from "./company-transfer.service";
import { summarizeCompanyTransfers } from "./company-transfer-summary";

describe("Audit 3C: third-party on-behalf repayment write-side closure", () => {
  describe("domain helpers (isThirdPartyRepaymentTransfer & resolveOriginalTransferDebtSides)", () => {
    it("resolves ordinary loan and third-party repayment debt directions and rejects invalid kinds/statuses", () => {
      expect(
        resolveOriginalTransferDebtSides({
          kind: "loan",
          status: "approved",
          sourceCompanyId: "co-b",
          destinationCompanyId: "co-a",
          repaymentDebtorCompanyId: null,
          sourceProjectId: "proj-b",
          destinationProjectId: "proj-a"
        })
      ).toEqual({
        isThirdPartyRepayment: false,
        creditorCompanyId: "co-b",
        debtorCompanyId: "co-a",
        creditorProjectId: "proj-b",
        debtorProjectId: "proj-a"
      });

      const thirdParty = {
        kind: "repayment",
        status: "approved",
        sourceCompanyId: "co-c",
        destinationCompanyId: "co-b",
        repaymentDebtorCompanyId: "co-a",
        sourceProjectId: "proj-a",
        destinationProjectId: "proj-b"
      };
      expect(isThirdPartyRepaymentTransfer(thirdParty)).toBe(true);
      expect(resolveOriginalTransferDebtSides(thirdParty)).toEqual({
        isThirdPartyRepayment: true,
        creditorCompanyId: "co-c",
        debtorCompanyId: "co-a",
        creditorProjectId: "proj-a",
        debtorProjectId: "proj-a"
      });

      // Ordinary (same-company) repayment does not create a new internal debt
      expect(
        resolveOriginalTransferDebtSides({
          ...thirdParty,
          repaymentDebtorCompanyId: "co-c"
        })
      ).toBeNull();
      // Non-approved / voided / abandoned third-party repayment cannot be repaid
      expect(resolveOriginalTransferDebtSides({ ...thirdParty, status: "abandoned" })).toBeNull();
      expect(resolveOriginalTransferDebtSides({ ...thirdParty, status: "submitted" })).toBeNull();
      expect(resolveOriginalTransferDebtSides({ ...thirdParty, kind: "storage" })).toBeNull();
    });
  });

  describe("CompanyTransferReadService.list originalLoans projection", () => {
    function buildReadDb(input: {
      transfers: Array<Record<string, unknown>>;
      v1Events?: Array<Record<string, unknown>>;
      v2Execs?: Array<Record<string, unknown>>;
    }) {
      const transfers = input.transfers;
      const v1Events = input.v1Events ?? [];
      const v2Execs = input.v2Execs ?? [];
      const tx = {
        $queryRaw: jest.fn().mockImplementation(async (sql: TemplateStringsArray | Prisma.Sql) => {
          const text = Array.isArray(sql) ? sql.join("?") : (sql as Prisma.Sql).strings.join("?");
          if (text.includes("jg_company_transfer_correction_delta")) return [{ delta: 0n }];
          return [{ key: "finance_director" }];
        }),
        companyTransfer: {
          findMany: jest.fn().mockImplementation(async ({ where }: { where?: Record<string, unknown> }) => {
            if (where && "originalTransferId" in where) {
              const targetId = where.originalTransferId as string;
              return transfers.filter(
                (row) =>
                  row.originalTransferId === targetId &&
                  ["submitted", "approved"].includes(String(row.status))
              );
            }
            return transfers;
          })
        },
        companyTransferEvent: {
          findMany: jest.fn().mockImplementation(async ({ where }: { where?: { transferId?: { in?: string[] } } }) => {
            const ids = where?.transferId?.in;
            if (!ids) return v1Events;
            return v1Events.filter((ev) => ids.includes(String(ev.transferId)));
          }),
          aggregate: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
            const matched = v1Events.filter((ev) => {
              if (where.transferId && ev.transferId !== where.transferId) return false;
              if (where.kind && ev.kind !== where.kind) return false;
              if (
                where.returnedIncomingEventId &&
                typeof where.returnedIncomingEventId === "object" &&
                (where.returnedIncomingEventId as { not?: null }).not === null &&
                !ev.returnedIncomingEventId
              ) {
                return false;
              }
              return true;
            });
            return {
              _sum: {
                amountCents: matched.reduce((sum, ev) => sum + (ev.amountCents as bigint), 0n)
              }
            };
          })
        },
        registeredCompanyTransferExecution: {
          findMany: jest.fn().mockImplementation(async ({ where }: { where?: Record<string, unknown> }) => {
            const ids = (where?.transferId as { in?: string[] } | undefined)?.in;
            const status = where?.status as string | undefined;
            return v2Execs.filter((ex) => {
              if (ids && !ids.includes(String(ex.transferId))) return false;
              if (status && ex.status !== status) return false;
              return true;
            });
          })
        },
        approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        companyTransferOriginalDebtCorrection: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findMany: jest.fn().mockResolvedValue([]) },
        project: {
          findMany: jest.fn().mockResolvedValue([
            { id: "proj-a", name: "甲项目" },
            { id: "proj-b", name: "乙项目" }
          ])
        },
        projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([]) },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([
            { id: "co-a", name: "甲公司" },
            { id: "co-b", name: "乙公司" },
            { id: "co-c", name: "丙公司" }
          ])
        },
        contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
        fundMovementRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
        interEntityRelationshipEntry: { findMany: jest.fn().mockResolvedValue([]) },
        registeredOperationalPayment: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const visibility = {
        visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["proj-a", "proj-b"]),
        effectiveRoleKeysByProjectInTransaction: jest
          .fn()
          .mockResolvedValue(new Map([["proj-a", ["finance_director"]], ["proj-b", ["finance_director"]]]))
      };
      return new CompanyTransferReadService(
        { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } as never,
        visibility as never
      );
    }

    it("exposes confirmed third-party repayment with remaining balance in originalLoans projected as C -> A on sourceProjectId, while keeping ledger rows untouched", async () => {
      const transfers = [
        {
          id: "tp-active",
          code: "HZ-TP-001",
          kind: "repayment",
          protocolVersion: 2,
          status: "approved",
          sourceCompanyId: "co-c",
          destinationCompanyId: "co-b",
          repaymentDebtorCompanyId: "co-a",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-b",
          amountCents: 100000n,
          voidedRemainingAmountCents: 0n,
          originalTransferId: "loan-ba",
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: null,
          frozenParties: {
            source: { name: "丙公司" },
            destination: { name: "乙公司" },
            debtor: { name: "甲公司" }
          },
          applicantUserId: "u-1",
          approvalInstanceId: null,
          approvedByUserId: "u-gm",
          approvedAt: new Date("2026-12-01T00:00:00Z"),
          createdAt: new Date("2026-12-01T00:00:00Z"),
          reason: "丙代甲还乙",
          requiresParallelRepaymentApproval: false
        },
        {
          id: "rep-ac-1",
          code: "HZ-REP-002",
          kind: "repayment",
          protocolVersion: 2,
          status: "approved",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-c",
          repaymentDebtorCompanyId: "co-a",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          amountCents: 40000n,
          voidedRemainingAmountCents: 0n,
          originalTransferId: "tp-active",
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: null,
          frozenParties: {
            source: { name: "甲公司" },
            destination: { name: "丙公司" }
          },
          applicantUserId: "u-1",
          approvalInstanceId: null,
          approvedByUserId: "u-gm",
          approvedAt: new Date("2026-12-05T00:00:00Z"),
          createdAt: new Date("2026-12-05T00:00:00Z"),
          reason: "甲归还丙代还款",
          requiresParallelRepaymentApproval: false
        },
        {
          id: "rep-ac-pending",
          code: "HZ-REP-003",
          kind: "repayment",
          protocolVersion: 2,
          status: "submitted",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-c",
          repaymentDebtorCompanyId: "co-a",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          amountCents: 25000n,
          voidedRemainingAmountCents: 0n,
          originalTransferId: "tp-active",
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: null,
          frozenParties: {
            source: { name: "甲公司" },
            destination: { name: "丙公司" }
          },
          applicantUserId: "u-1",
          approvalInstanceId: null,
          approvedByUserId: null,
          approvedAt: null,
          createdAt: new Date("2026-12-06T00:00:00Z"),
          reason: "甲在途归还丙",
          requiresParallelRepaymentApproval: false
        },
        {
          id: "tp-reversed",
          code: "HZ-TP-REV",
          kind: "repayment",
          protocolVersion: 2,
          status: "approved",
          sourceCompanyId: "co-c",
          destinationCompanyId: "co-b",
          repaymentDebtorCompanyId: "co-a",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          amountCents: 50000n,
          voidedRemainingAmountCents: 0n,
          originalTransferId: "loan-ba",
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: null,
          frozenParties: {
            source: { name: "丙公司" },
            destination: { name: "乙公司" },
            debtor: { name: "甲公司" }
          },
          applicantUserId: "u-1",
          approvalInstanceId: null,
          approvedByUserId: "u-gm",
          approvedAt: new Date("2026-12-01T00:00:00Z"),
          createdAt: new Date("2026-12-01T00:00:00Z"),
          reason: "已冲销代还单",
          requiresParallelRepaymentApproval: false
        },
        {
          id: "tp-settled-return-full",
          code: "HZ-TP-V1-REF",
          kind: "repayment",
          protocolVersion: 1,
          status: "approved",
          sourceCompanyId: "co-c",
          destinationCompanyId: "co-b",
          repaymentDebtorCompanyId: "co-a",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          amountCents: 30000n,
          voidedRemainingAmountCents: 0n,
          originalTransferId: "loan-ba",
          originalProxyId: null,
          originalFundMovementRelationshipId: null,
          originalInterEntityRelationshipId: null,
          originalOperationalPaymentId: null,
          frozenParties: {
            source: { name: "丙公司" },
            destination: { name: "乙公司" },
            debtor: { name: "甲公司" }
          },
          applicantUserId: "u-1",
          approvalInstanceId: null,
          approvedByUserId: "u-gm",
          approvedAt: new Date("2026-12-01T00:00:00Z"),
          createdAt: new Date("2026-12-01T00:00:00Z"),
          reason: "V1 全额退回代还单",
          requiresParallelRepaymentApproval: false
        }
      ];

      const v2Execs = [
        {
          id: "exec-tp-1",
          transferId: "tp-active",
          amountCents: 100000n,
          paidOn: "2026-12-02",
          status: "confirmed",
          voucherFileId: "f-1",
          executedByUserId: "u-c",
          executedAsDirectorProxy: false,
          directorProxyReason: null,
          sourceRegistrationId: "r-1",
          destinationRegistrationId: "r-2",
          reversedAt: null,
          reversedByUserId: null,
          reversalReason: null,
          createdAt: new Date("2026-12-02T00:00:00Z")
        },
        {
          id: "exec-rep-1",
          transferId: "rep-ac-1",
          amountCents: 40000n,
          paidOn: "2026-12-06",
          status: "confirmed",
          voucherFileId: "f-2",
          executedByUserId: "u-c",
          executedAsDirectorProxy: false,
          directorProxyReason: null,
          sourceRegistrationId: "r-3",
          destinationRegistrationId: "r-4",
          reversedAt: null,
          reversedByUserId: null,
          reversalReason: null,
          createdAt: new Date("2026-12-06T00:00:00Z")
        },
        {
          id: "exec-tp-rev",
          transferId: "tp-reversed",
          amountCents: 50000n,
          paidOn: "2026-12-02",
          status: "reversed",
          voucherFileId: "f-3",
          executedByUserId: "u-c",
          executedAsDirectorProxy: false,
          directorProxyReason: null,
          sourceRegistrationId: "r-5",
          destinationRegistrationId: "r-6",
          reversedAt: new Date("2026-12-03T00:00:00Z"),
          reversedByUserId: "u-dir",
          reversalReason: "误录冲销",
          createdAt: new Date("2026-12-02T00:00:00Z")
        }
      ];

      const v1Events = [
        {
          id: "ev-out",
          transferId: "tp-settled-return-full",
          kind: "outgoing",
          amountCents: 30000n,
          occurredAt: new Date("2026-12-02T00:00:00Z"),
          outgoingEventId: null,
          returnedIncomingEventId: null,
          recordedByUserId: "u-c"
        },
        {
          id: "ev-in",
          transferId: "tp-settled-return-full",
          kind: "incoming",
          amountCents: 30000n,
          occurredAt: new Date("2026-12-02T00:00:00Z"),
          outgoingEventId: "ev-out",
          returnedIncomingEventId: null,
          recordedByUserId: "u-dir"
        },
        {
          id: "ev-ret",
          transferId: "tp-settled-return-full",
          kind: "returned",
          amountCents: 30000n,
          occurredAt: new Date("2026-12-03T00:00:00Z"),
          outgoingEventId: "ev-out",
          returnedIncomingEventId: "ev-in",
          recordedByUserId: "u-dir"
        }
      ];

      const reader = buildReadDb({ transfers, v1Events, v2Execs });
      const view = await reader.list("u-dir", { asOf: "2026-12-30" });

      // Ledger row keeps real C -> B (debtor A, proj-a -> proj-b)
      const ledgerRow = view.rows.find((r) => r.id === "tp-active");
      expect(ledgerRow).toMatchObject({
        sourceCompanyId: "co-c",
        destinationCompanyId: "co-b",
        repaymentDebtorCompanyId: "co-a",
        sourceProjectId: "proj-a",
        destinationProjectId: "proj-b",
        onBehalfRepayment: true
      });

      // originalLoans exposes only tp-active (projected as C -> A on proj-a)
      expect(view.originalLoans.map((r) => r.id)).toEqual(["tp-active"]);
      expect(view.originalLoans[0]).toMatchObject({
        id: "tp-active",
        kind: "repayment",
        onBehalfRepayment: true,
        sourceCompanyId: "co-c",
        sourceCompany: "丙公司",
        destinationCompanyId: "co-a",
        destinationCompany: "甲公司",
        sourceProjectId: "proj-a",
        destinationProjectId: "proj-a",
        remainingCents: "60000", // 100000 - 40000 confirmed
        availableCents: "35000" // 100000 - 40000 - 25000 submitted
      });

      // Filtering by old creditor B or B's project does NOT leak A -> C debt into originalLoans
      const byOldCreditor = await reader.list("u-dir", { asOf: "2026-12-30", companyId: "co-b" });
      expect(byOldCreditor.originalLoans).toEqual([]);
      const byOldProject = await reader.list("u-dir", { asOf: "2026-12-30", projectId: "proj-b" });
      expect(byOldProject.originalLoans).toEqual([]);
    });
  });

  describe("CompanyTransferService.create original() validation for third-party repayments", () => {
    function buildCreateService(input: {
      originalRow: Record<string, unknown> | null;
      originalV1Events?: Array<{ kind: string; amountCents: bigint; returnedIncomingEventId?: string | null }>;
      originalV2Execs?: Array<{ amountCents: bigint }>;
      existingRepayments?: Array<{ id: string; amountCents: bigint; voidedRemainingAmountCents: bigint }>;
    }) {
      const createdTransfers: Array<Record<string, unknown>> = [];
      const tx = {
        $queryRaw: jest.fn().mockImplementation(async (sql: TemplateStringsArray | Prisma.Sql) => {
          const text = Array.isArray(sql) ? sql.join("?") : (sql as Prisma.Sql).strings.join("?");
          if (text.includes("Position")) {
            return [
              { id: "u-fd", key: "finance_director" },
              { id: "u-gm", key: "general_manager" }
            ];
          }
          if (text.includes("jg_company_transfer_correction_delta")) return [{ delta: 0n }];
          return [{ id: "proj-a", isActive: true }];
        }),
        $executeRaw: jest.fn().mockResolvedValue(0),
        companyEntity: {
          findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => ({
            id: where.id,
            name:
              where.id === "co-a"
                ? "甲公司"
                : where.id === "co-b"
                  ? "乙公司"
                  : where.id === "co-c"
                    ? "丙公司"
                    : "丁公司",
            isActive: true,
            unifiedSocialCreditCode: `91530000${where.id}`
          }))
        },
        project: {
          findUnique: jest.fn().mockResolvedValue({ id: "proj-a", isActive: true })
        },
        projectParticipatingCompany: {
          findFirst: jest.fn().mockResolvedValue({ id: "ppc-1" })
        },
        companyTransfer: {
          findUnique: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
            if (where.idempotencyKey) return null;
            if (where.id === input.originalRow?.id) return input.originalRow;
            return null;
          }),
          findMany: jest.fn().mockResolvedValue(input.existingRepayments ?? []),
          create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
            createdTransfers.push(data);
            return { ...data, status: "submitted" };
          })
        },
        companyTransferEvent: {
          findMany: jest.fn().mockResolvedValue(input.originalV1Events ?? []),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } })
        },
        registeredCompanyTransferExecution: {
          findMany: jest.fn().mockResolvedValue(input.originalV2Execs ?? [])
        },
        approvalInstance: {
          create: jest.fn().mockResolvedValue({ id: "app-1", status: "in_progress", frozenNodes: [] })
        }
      };
      const service = new CompanyTransferService(
        { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } as never,
        {
          visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["proj-a"]),
          effectiveRoleKeysByProjectInTransaction: jest
            .fn()
            .mockResolvedValue(new Map([["proj-a", ["finance_director"]]]))
        } as never,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
        { record: jest.fn().mockResolvedValue(undefined) } as never,
        { appendConfirmedSourceIfEnabledInTransaction: jest.fn() } as never
      );
      return { service, createdTransfers };
    }

    const baseThirdParty = {
      id: "tp-1",
      kind: "repayment",
      status: "approved",
      sourceCompanyId: "co-c",
      destinationCompanyId: "co-b",
      repaymentDebtorCompanyId: "co-a",
      sourceProjectId: "proj-a",
      destinationProjectId: "proj-b"
    };

    it("allows A -> C repayment and second-hop D -> C (for A) repayment within remaining balance", async () => {
      const { service, createdTransfers } = buildCreateService({
        originalRow: baseThirdParty,
        originalV2Execs: [{ amountCents: 100000n }],
        existingRepayments: [{ id: "rep-prev", amountCents: 30000n, voidedRemainingAmountCents: 0n }]
      });

      const direct = await service.create("u-fd", {
        kind: "repayment",
        sourceCompanyId: "co-a",
        destinationCompanyId: "co-c",
        repaymentDebtorCompanyId: "co-a",
        sourceProjectId: "proj-a",
        destinationProjectId: "proj-a",
        amountCents: "70000",
        originalTransferId: "tp-1",
        reason: "甲归还丙代还本金",
        confirmationPassword: "ok",
        idempotencyKey: "k-direct-1"
      });
      expect(direct.status).toBe("submitted");
      expect(createdTransfers[0]).toMatchObject({
        originalTransferId: "tp-1",
        sourceCompanyId: "co-a",
        destinationCompanyId: "co-c",
        repaymentDebtorCompanyId: "co-a"
      });

      const secondHop = await service.create("u-fd", {
        kind: "repayment",
        sourceCompanyId: "co-d",
        destinationCompanyId: "co-c",
        repaymentDebtorCompanyId: "co-a",
        sourceProjectId: "proj-a",
        destinationProjectId: "proj-a",
        amountCents: "50000",
        originalTransferId: "tp-1",
        reason: "丁代甲归还丙代还本金",
        confirmationPassword: "ok",
        idempotencyKey: "k-hop-1"
      });
      expect(secondHop.status).toBe("submitted");
    });

    it("rejects over-repayment, V1 settled_return over-repayment, wrong creditor/debtor/project, ordinary repayment, voided original, and self-repayment", async () => {
      // Over-repayment (100000 - 30000 = 70000 < 70001)
      const over = buildCreateService({
        originalRow: baseThirdParty,
        originalV2Execs: [{ amountCents: 100000n }],
        existingRepayments: [{ id: "rep-prev", amountCents: 30000n, voidedRemainingAmountCents: 0n }]
      });
      await expect(
        over.service.create("u-fd", {
          kind: "repayment",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-c",
          repaymentDebtorCompanyId: "co-a",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          amountCents: "70001",
          originalTransferId: "tp-1",
          reason: "超额归还",
          confirmationPassword: "ok",
          idempotencyKey: "k-over-1"
        })
      ).rejects.toThrow(ConflictException);

      // V1 settled_return netted out: 80000 incoming - 50000 settled_return = 30000 available < 30001
      const v1Netted = buildCreateService({
        originalRow: baseThirdParty,
        originalV1Events: [
          { kind: "incoming", amountCents: 80000n },
          { kind: "returned", amountCents: 50000n, returnedIncomingEventId: "ev-in-1" }
        ]
      });
      await expect(
        v1Netted.service.create("u-fd", {
          kind: "repayment",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-c",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          amountCents: "30001",
          originalTransferId: "tp-1",
          reason: "忽略到账退款超额",
          confirmationPassword: "ok",
          idempotencyKey: "k-net-1"
        })
      ).rejects.toThrow(ConflictException);

      // Wrong creditor (paying B instead of C)
      await expect(
        over.service.create("u-fd", {
          kind: "repayment",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-b",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          amountCents: "10000",
          originalTransferId: "tp-1",
          reason: "错债权方",
          confirmationPassword: "ok",
          idempotencyKey: "k-cred-1"
        })
      ).rejects.toThrow(BadRequestException);

      // Wrong project (using R1.destinationProjectId = proj-b instead of R1.sourceProjectId = proj-a)
      await expect(
        over.service.create("u-fd", {
          kind: "repayment",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-c",
          sourceProjectId: "proj-b",
          destinationProjectId: "proj-a",
          amountCents: "10000",
          originalTransferId: "tp-1",
          reason: "错项目归属",
          confirmationPassword: "ok",
          idempotencyKey: "k-proj-1"
        })
      ).rejects.toThrow(BadRequestException);

      // Self-repayment (C -> C)
      await expect(
        over.service.create("u-fd", {
          kind: "repayment",
          sourceCompanyId: "co-c",
          destinationCompanyId: "co-c",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          amountCents: "10000",
          originalTransferId: "tp-1",
          reason: "自还自",
          confirmationPassword: "ok",
          idempotencyKey: "k-self-1"
        })
      ).rejects.toThrow(BadRequestException);

      // Ordinary (same-company) repayment as originalTransferId
      const nonThirdParty = buildCreateService({
        originalRow: { ...baseThirdParty, repaymentDebtorCompanyId: "co-c" },
        originalV2Execs: [{ amountCents: 100000n }]
      });
      await expect(
        nonThirdParty.service.create("u-fd", {
          kind: "repayment",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-c",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          amountCents: "10000",
          originalTransferId: "tp-1",
          reason: "普通归还不可二次归还",
          confirmationPassword: "ok",
          idempotencyKey: "k-ord-1"
        })
      ).rejects.toThrow(BadRequestException);

      // Voided / abandoned third-party repayment
      const voided = buildCreateService({
        originalRow: { ...baseThirdParty, status: "abandoned" },
        originalV2Execs: []
      });
      await expect(
        voided.service.create("u-fd", {
          kind: "repayment",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-c",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          amountCents: "10000",
          originalTransferId: "tp-1",
          reason: "已作废代还单",
          confirmationPassword: "ok",
          idempotencyKey: "k-void-1"
        })
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("repaymentOwnershipDate for third-party repayment originals", () => {
    it("resolves V2 third-party repayment ownership date and blocks backdated execution", async () => {
      const original = {
        id: "tp-1",
        kind: "repayment",
        status: "approved",
        sourceCompanyId: "co-c",
        destinationCompanyId: "co-b",
        repaymentDebtorCompanyId: "co-a",
        sourceProjectId: "proj-a",
        destinationProjectId: "proj-b"
      };
      const repay = {
        id: "rep-ac",
        kind: "repayment",
        status: "approved",
        sourceCompanyId: "co-a",
        destinationCompanyId: "co-c",
        repaymentDebtorCompanyId: "co-a",
        sourceProjectId: "proj-a",
        destinationProjectId: "proj-a",
        originalTransferId: "tp-1"
      };
      const makeTx = (repPaidOn: string) => ({
        registeredCompanyTransferExecution: {
          findUnique: jest.fn().mockResolvedValue({
            id: "exec-rep",
            transferId: "rep-ac",
            status: "confirmed",
            paidOn: repPaidOn
          }),
          findFirst: jest.fn().mockImplementation(async ({ where }: { where: { paidOn: { lte: string } } }) =>
            "2026-12-05" <= where.paidOn.lte ? { paidOn: "2026-12-05" } : null
          )
        },
        companyTransfer: {
          findUniqueOrThrow: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
            where.id === "rep-ac" ? repay : original
          )
        },
        companyTransferEvent: {
          findMany: jest.fn().mockResolvedValue([])
        }
      });

      const okOut = await repaymentOwnershipDate(makeTx("2026-12-10") as never, {
        projectId: "proj-a",
        sourceBusinessId: "v2:exec-rep:out"
      });
      const okIn = await repaymentOwnershipDate(makeTx("2026-12-10") as never, {
        projectId: "proj-a",
        sourceBusinessId: "v2:exec-rep:in"
      });
      expect(okOut).toEqual(new Date("2026-12-05T00:00:00.000Z"));
      expect(okIn).toEqual(new Date("2026-12-05T00:00:00.000Z"));

      // Backdated before R1 paidOn -> blocked
      await expect(
        repaymentOwnershipDate(makeTx("2026-12-04") as never, {
          projectId: "proj-a",
          sourceBusinessId: "v2:exec-rep:out"
        })
      ).rejects.toThrow("缺少原债有效归属依据");
    });

    it("ignores fully settled_return V1 incoming events on third-party repayment originals", async () => {
      const original = {
        id: "tp-v1",
        kind: "repayment",
        status: "approved",
        sourceCompanyId: "co-c",
        destinationCompanyId: "co-b",
        repaymentDebtorCompanyId: "co-a",
        sourceProjectId: "proj-a",
        destinationProjectId: "proj-a"
      };
      const repay = {
        id: "rep-ac",
        kind: "repayment",
        status: "approved",
        sourceCompanyId: "co-a",
        destinationCompanyId: "co-c",
        repaymentDebtorCompanyId: "co-a",
        sourceProjectId: "proj-a",
        destinationProjectId: "proj-a",
        originalTransferId: "tp-v1"
      };
      const tx = {
        registeredCompanyTransferExecution: {
          findUnique: jest.fn().mockResolvedValue({
            id: "exec-rep",
            transferId: "rep-ac",
            status: "confirmed",
            paidOn: "2026-12-10"
          }),
          findFirst: jest.fn().mockResolvedValue(null)
        },
        companyTransfer: {
          findUniqueOrThrow: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
            where.id === "rep-ac" ? repay : original
          )
        },
        companyTransferEvent: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "inc-1",
              kind: "incoming",
              amountCents: 80000n,
              occurredAt: new Date("2026-12-05T04:00:00.000Z"),
              returnedIncomingEventId: null
            },
            {
              id: "ret-1",
              kind: "returned",
              amountCents: 80000n,
              occurredAt: new Date("2026-12-06T04:00:00.000Z"),
              returnedIncomingEventId: "inc-1"
            }
          ])
        }
      };

      await expect(
        repaymentOwnershipDate(tx as never, {
          projectId: "proj-a",
          sourceBusinessId: "v2:exec-rep:out"
        })
      ).rejects.toThrow("缺少原债有效归属依据");
    });
  });

  describe("CompanyTransferRegisteredExecutionService V2 execute() & reverse() guards for third-party repayments", () => {
    it("blocks V2 repayment execute() when paidOn precedes original third-party repayment paidOn (even with projectId=null)", async () => {
      const tx = {
        $queryRaw: jest.fn().mockImplementation(async (sql: Prisma.Sql) => {
          const text = sql.strings.join("?");
          if (text.includes("UserPosition")) return [{ key: "finance_staff" }];
          if (text.includes("jg_company_transfer_correction_delta")) return [{ delta: 0n }];
          return [{ id: "acc-1" }, { id: "acc-2" }];
        }),
        $executeRaw: jest.fn().mockResolvedValue(0),
        companyTransfer: {
          findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => {
            if (where.id === "rep-ac") {
              return {
                id: "rep-ac",
                code: "HZ-REP-AC",
                kind: "repayment",
                protocolVersion: 2,
                status: "approved",
                sourceCompanyId: "co-a",
                destinationCompanyId: "co-c",
                repaymentDebtorCompanyId: "co-a",
                sourceProjectId: null,
                destinationProjectId: null,
                amountCents: 50000n,
                voidedRemainingAmountCents: 0n,
                originalTransferId: "tp-1",
                originalProxyId: null,
                originalFundMovementRelationshipId: null,
                originalInterEntityRelationshipId: null,
                originalOperationalPaymentId: null,
                reason: "归还第三方代还",
                frozenParties: { source: { name: "甲公司" }, destination: { name: "丙公司" } }
              };
            }
            return {
              id: "tp-1",
              kind: "repayment",
              status: "approved",
              sourceCompanyId: "co-c",
              destinationCompanyId: "co-b",
              repaymentDebtorCompanyId: "co-a",
              sourceProjectId: null,
              destinationProjectId: null
            };
          }),
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: "rep-ac",
            code: "HZ-REP-AC",
            kind: "repayment",
            protocolVersion: 2,
            status: "approved",
            sourceCompanyId: "co-a",
            destinationCompanyId: "co-c",
            repaymentDebtorCompanyId: "co-a",
            sourceProjectId: null,
            destinationProjectId: null,
            amountCents: 50000n,
            voidedRemainingAmountCents: 0n,
            originalTransferId: "tp-1",
            originalProxyId: null,
            originalFundMovementRelationshipId: null,
            originalInterEntityRelationshipId: null,
            originalOperationalPaymentId: null,
            reason: "归还第三方代还",
            frozenParties: { source: { name: "甲公司" }, destination: { name: "丙公司" } }
          }),
          findMany: jest.fn().mockResolvedValue([])
        },
        companyTransferEvent: { findMany: jest.fn().mockResolvedValue([]) },
        registeredCompanyTransferExecution: {
          findUnique: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockImplementation(async ({ where }: { where: { transferId?: string } }) =>
            where.transferId === "tp-1" ? [{ amountCents: 100000n, paidOn: "2026-12-10" }] : []
          )
        },
        registeredFundAccount: {
          findFirst: jest.fn().mockImplementation(async ({ where }: { where: { companyEntityId: string } }) =>
            where.companyEntityId === "co-a"
              ? { id: "acc-a", kind: "company", companyEntityId: "co-a", company: { id: "co-a", name: "甲公司", isActive: true } }
              : { id: "acc-c", kind: "company", companyEntityId: "co-c", company: { id: "co-c", name: "丙公司", isActive: true } }
          ),
          update: jest.fn().mockResolvedValue({})
        },
        fundAccountBalanceRegistration: {
          findFirst: jest.fn().mockImplementation(async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
            if (where.status === "pending_review") return null;
            if (select?.version) return { version: 2 };
            return {
              id: where.accountId === "acc-a" ? "reg-a" : "reg-c",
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
        service.execute("u-cashier", "rep-ac", {
          paidOn: "2026-12-08", // Earlier than tp-1 paidOn 2026-12-10
          amountCents: "50000",
          expectedSourceRegistrationId: "reg-a",
          expectedDestinationRegistrationId: "reg-c",
          sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "50000" }],
          voucherFileId: "file-1",
          confirmationPassword: "ok",
          idempotencyKey: "k-backdate-1"
        })
      ).rejects.toThrow(ConflictException);
    });

    it("blocks V2 reverse() on a third-party repayment when downstream A -> C repayment exists", async () => {
      const tpExec = {
        id: "exec-tp-1",
        transferId: "tp-1",
        status: "confirmed",
        amountCents: 100000n,
        sourceAccountId: "acc-c",
        destinationAccountId: "acc-b",
        transfer: {
          id: "tp-1",
          code: "HZ-TP-1",
          kind: "repayment",
          sourceCompanyId: "co-c",
          destinationCompanyId: "co-b",
          repaymentDebtorCompanyId: "co-a",
          sourceProjectId: null,
          destinationProjectId: null,
          closedShortAt: null,
          voidedRemainingAmountCents: 0n
        },
        allocations: [],
        sourceRegistration: { id: "reg-c", version: 2 },
        destinationRegistration: { id: "reg-b", version: 2 }
      };
      const tx = {
        $queryRaw: jest.fn().mockImplementation(async (sql: Prisma.Sql) => {
          const text = sql.strings.join("?");
          if (text.includes("UserPosition")) return [{ key: "finance_director" }];
          if (text.includes("jg_company_transfer_correction_delta")) return [{ delta: 0n }];
          return [{ id: "acc-b" }, { id: "acc-c" }];
        }),
        $executeRaw: jest.fn().mockResolvedValue(0),
        registeredFundAccount: { update: jest.fn().mockResolvedValue({}) },
        registeredCompanyTransferExecution: {
          findUnique: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
            where.reversalIdempotencyKey ? null : tpExec
          ),
          findUniqueOrThrow: jest.fn().mockResolvedValue(tpExec),
          findMany: jest.fn().mockResolvedValue([])
        },
        companyTransfer: {
          findMany: jest.fn().mockResolvedValue([
            { id: "rep-ac", amountCents: 40000n, voidedRemainingAmountCents: 0n }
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
        service.reverse("u-dir", "tp-1", "exec-tp-1", {
          reason: "尝试冲销已被归还的代还单",
          confirmationPassword: "ok",
          idempotencyKey: "k-rev-tp-1"
        })
      ).rejects.toThrow(ConflictException);
      expect(tx.fundAccountBalanceRegistration.findFirst).not.toHaveBeenCalled();
    });
  });

  describe("multi-hop balance conservation parity with summarizeCompanyTransfers", () => {
    it("zeroes all inter-company receivables/payables after B->A loan -> C repays B for A -> A repays C (partial) -> D repays C for A -> A repays D", () => {
      const rows = [
        {
          id: "loan-ba",
          kind: "loan",
          sourceCompanyId: "co-b",
          destinationCompanyId: "co-a",
          sourceProjectId: "proj-b",
          destinationProjectId: "proj-a",
          originalTransferId: null,
          repaymentDebtorCompanyId: null,
          frozenParties: { source: { name: "乙公司" }, destination: { name: "甲公司" } }
        },
        {
          id: "tp-c-for-a",
          kind: "repayment",
          sourceCompanyId: "co-c",
          destinationCompanyId: "co-b",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-b",
          originalTransferId: "loan-ba",
          repaymentDebtorCompanyId: "co-a",
          frozenParties: { source: { name: "丙公司" }, destination: { name: "乙公司" }, debtor: { name: "甲公司" } }
        },
        {
          id: "rep-a-to-c",
          kind: "repayment",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-c",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          originalTransferId: "tp-c-for-a",
          repaymentDebtorCompanyId: "co-a",
          frozenParties: { source: { name: "甲公司" }, destination: { name: "丙公司" } }
        },
        {
          id: "tp-d-for-a",
          kind: "repayment",
          sourceCompanyId: "co-d",
          destinationCompanyId: "co-c",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          originalTransferId: "tp-c-for-a",
          repaymentDebtorCompanyId: "co-a",
          frozenParties: { source: { name: "丁公司" }, destination: { name: "丙公司" }, debtor: { name: "甲公司" } }
        },
        {
          id: "rep-a-to-d",
          kind: "repayment",
          sourceCompanyId: "co-a",
          destinationCompanyId: "co-d",
          sourceProjectId: "proj-a",
          destinationProjectId: "proj-a",
          originalTransferId: "tp-d-for-a",
          repaymentDebtorCompanyId: "co-a",
          frozenParties: { source: { name: "甲公司" }, destination: { name: "丁公司" } }
        }
      ];
      const execs = [
        { transferId: "loan-ba", status: "confirmed", amountCents: 100000n },
        { transferId: "tp-c-for-a", status: "confirmed", amountCents: 100000n },
        { transferId: "rep-a-to-c", status: "confirmed", amountCents: 60000n },
        { transferId: "tp-d-for-a", status: "confirmed", amountCents: 40000n },
        { transferId: "rep-a-to-d", status: "confirmed", amountCents: 40000n }
      ];
      const summary = summarizeCompanyTransfers(rows, [], { includeOwn: true }, execs);
      for (const row of summary) {
        expect(row.receivableCents).toBe("0");
        expect(row.payableCents).toBe("0");
        expect(row.onBehalfReceivableCents).toBeUndefined();
        expect(row.onBehalfPayableCents).toBeUndefined();
      }
    });
  });
});
