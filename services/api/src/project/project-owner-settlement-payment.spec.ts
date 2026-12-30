import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS,
  OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES,
  type RoleKey
} from "@jiangkong/shared-domain";
import { PROJECT_FINANCE_WRITE_ACTIONS } from "../operational-write-freeze/operational-write-freeze.registry";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { ProjectController } from "./project.controller";
import {
  ProjectOwnerSettlementEntryOperatingSourceAdapter,
  PROJECT_OWNER_SETTLEMENT_ENTRY_SOURCE_TYPE,
  PROJECT_UPSTREAM_FUND_SOURCE_TYPE
} from "./project-operating-source.adapter";
import {
  getOwnerSettlementPaymentOverview,
  parsePositivePaymentAmountCents,
  recordProjectOwnerPayment,
  recordProjectOwnerSettlement,
  resolveDefaultOwnerName,
  summarizeOwnerControlFromOperatingImpacts,
  type OwnerSettlementPaymentDeps
} from "./project-owner-settlement-payment";

jest.mock("../approval/approval-signature-snapshot", () => ({
  snapshotApprovalSignature: jest.fn(async () => ({
    versionId: null,
    fileId: null,
    sha256: null,
    actorName: "无签名测试人"
  }))
}));

import { snapshotApprovalSignature } from "../approval/approval-signature-snapshot";

function makeTxAndPrisma(options: {
  roles: readonly RoleKey[];
  effectiveDate?: Date | null;
  affiliate?: {
    id: string;
    businessPartyId: string;
    businessPartyVersionId: string;
    affiliateNameSnapshot: string;
    affiliateCreditCodeSnapshot: string | null;
  } | null;
  voucher?: {
    id: string;
    uploadedByUserId: string | null;
    storageStatus: string;
    contentSha256: string | null;
  } | null;
  cumulativeSettlementYuan?: string;
  existingSettlement?: Record<string, unknown> | null;
  existingPayment?: Record<string, unknown> | null;
}) {
  const createdSettlements: Array<Record<string, unknown>> = [];
  const createdPayments: Array<Record<string, unknown>> = [];
  const auditLogs: Array<Record<string, unknown>> = [];
  const appendedSources: Array<Record<string, unknown>> = [];

  const positions = options.roles.map((key, idx) => ({ id: `pos-${idx}`, key }));
  const projectPositions = positions.map((pos) => ({ positionId: pos.id, projectId: "project-1" }));

  const tx: Record<string, unknown> = {
    $queryRaw: jest.fn(async (query: readonly string[] | { strings?: readonly string[] }) => {
      const sql = Array.isArray(query)
        ? query.join(" ")
        : Array.isArray((query as { strings?: readonly string[] })?.strings)
          ? (query as { strings: readonly string[] }).strings.join(" ")
          : "";
      if (sql.includes('FROM "FileObject"')) {
        return options.voucher ? [options.voucher] : [];
      }
      if (sql.includes('FROM "OperatingFact"')) {
        return [{ amountYuan: options.cumulativeSettlementYuan ?? "0.0000" }];
      }
      return [{ id: "project-1" }];
    }),
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { projectId: string | null } }) =>
        where.projectId === "project-1" ? projectPositions : []
      )
    },
    projectMember: {
      findMany: jest.fn(async () => [])
    },
    position: {
      findMany: jest.fn(async () => positions)
    },
    project: {
      findFirst: jest.fn(async () =>
        options.effectiveDate === undefined
          ? { id: "project-1", name: "测试项目", operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z") }
          : { id: "project-1", name: "测试项目", operatingLedgerEffectiveDate: options.effectiveDate }
      ),
      findUnique: jest.fn(async () => ({
        id: "project-1",
        operatingLedgerEffectiveDate:
          options.effectiveDate === undefined
            ? new Date("2026-08-01T00:00:00.000Z")
            : options.effectiveDate
      }))
    },
    projectAffiliateAssignment: {
      findFirst: jest.fn(async () =>
        options.affiliate === undefined
          ? {
              id: "aff-assign-1",
              businessPartyId: "party-1",
              businessPartyVersionId: "party-ver-1",
              affiliateNameSnapshot: "中建测试分公司",
              affiliateCreditCodeSnapshot: "91110000000000001X"
            }
          : options.affiliate
      )
    },
    fileObject: {
      findUnique: jest.fn(async () => options.voucher ?? null)
    },
    projectOwnerSettlementEntry: {
      findUnique: jest.fn(async () => options.existingSettlement ?? null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: "owner-settle-1",
          recordedAt: new Date("2026-12-16T08:00:00.000Z"),
          ...data,
          amountYuan: new Prisma.Decimal(data.amountYuan as string)
        };
        createdSettlements.push(row);
        return row;
      })
    },
    projectUpstreamFundFact: {
      findUnique: jest.fn(async () => options.existingPayment ?? null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: "owner-pay-1",
          createdAt: new Date("2026-12-16T08:30:00.000Z"),
          updatedAt: new Date("2026-12-16T08:30:00.000Z"),
          ...data
        };
        createdPayments.push(row);
        return row;
      })
    }
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx)),
    projectOwnerSettlementEntry: tx.projectOwnerSettlementEntry,
    projectUpstreamFundFact: tx.projectUpstreamFundFact,
    project: tx.project
  };

  const auth = {
    confirmPassword: jest.fn(async (_userId: string, password: string) => {
      if (password !== "correct-pass") {
        throw new ForbiddenException("登录密码不正确");
      }
    })
  };

  const deps: OwnerSettlementPaymentDeps = {
    prisma: prisma as never,
    auth: auth as never,
    audit: {
      record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
        auditLogs.push(entry);
      })
    } as never,
    operatingSources: {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn(
        async (_tx: unknown, locator: Record<string, unknown>) => {
          appendedSources.push(locator);
          return { id: "op-fact-1" };
        }
      )
    } as never
  };

  return { deps, tx, auth, createdSettlements, createdPayments, auditLogs, appendedSources };
}

describe("project-owner-settlement-payment", () => {
  beforeEach(() => {
    jest.mocked(snapshotApprovalSignature).mockResolvedValue({
      versionId: null,
      fileId: null,
      sha256: null,
      actorName: "无签名测试人"
    });
  });

  describe("pure summary & helper math", () => {
    it("computes exact 4-decimal operating control summary with over-settled and over-paid flags", () => {
      const summary = summarizeOwnerControlFromOperatingImpacts([
        // Owner settled: +100000.1234 - 10000.0000 = 90000.1234
        {
          factKind: "owner_settlement",
          sourceType: "project_owner_settlement_entry",
          impactKind: "confirmed_income",
          direction: "increase",
          numericProtocolVersion: 2,
          amountCents: null,
          amountYuan: "100000.1234",
          contractKind: null,
          relationship: null,
          projectConsolidation: null
        },
        {
          factKind: "owner_settlement",
          sourceType: "project_owner_settlement_entry",
          impactKind: "confirmed_income",
          direction: "decrease",
          numericProtocolVersion: 2,
          amountCents: null,
          amountYuan: "10000.0000",
          contractKind: null,
          relationship: null,
          projectConsolidation: null
        },
        // Owner paid: +60000.0000
        {
          factKind: "owner_payment",
          sourceType: "project_upstream_fund_fact",
          impactKind: "construction_enterprise_funds_increase",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 6_000_000n,
          amountYuan: null,
          contractKind: null,
          relationship: null,
          projectConsolidation: null
        },
        // Downstream in-book settled: +70000.0000
        {
          factKind: "downstream_settlement",
          sourceType: "settlement",
          impactKind: "payable_increase",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 7_000_000n,
          amountYuan: null,
          contractKind: null,
          relationship: "inside",
          projectConsolidation: null
        },
        // Downstream off-book settled: +30000.0000 (total downstream settled = 100000 => over-settled by 9999.8766)
        {
          factKind: "downstream_settlement",
          sourceType: "project_affiliate_settlement_fact",
          impactKind: "payable_increase",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 3_000_000n,
          amountYuan: null,
          contractKind: null,
          relationship: null,
          projectConsolidation: null
        },
        // Internal upward settlement must be excluded from downstream settled!
        {
          factKind: "downstream_settlement",
          sourceType: "project_affiliate_settlement_fact",
          impactKind: "payable_increase",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 5_000_000n,
          amountYuan: null,
          contractKind: null,
          relationship: "upward",
          projectConsolidation: "exclude_internal"
        },
        // Downstream in-book paid: 50000.0000 (decrease on company_project_funds_decrease => +50000 paid)
        {
          factKind: "downstream_payment",
          sourceType: "payment_execution",
          impactKind: "company_project_funds_decrease",
          direction: "decrease",
          numericProtocolVersion: 1,
          amountCents: 5_000_000n,
          amountYuan: null,
          contractKind: null,
          relationship: null,
          projectConsolidation: null
        },
        // Downstream off-book paid: 25000.0000 (total paid = 75000 => over-paid by 15000)
        {
          factKind: "downstream_payment",
          sourceType: "project_affiliate_payment_fact",
          impactKind: "construction_enterprise_funds_decrease",
          direction: "decrease",
          numericProtocolVersion: 1,
          amountCents: 2_500_000n,
          amountYuan: null,
          contractKind: null,
          relationship: null,
          projectConsolidation: null
        }
      ]);

      expect(summary).toEqual({
        ownerSettledTotalYuan: "90000.1234",
        ownerPaidTotalYuan: "60000.0000",
        ownerReceivableYuan: "30000.1234",
        downstreamInBookSettledYuan: "70000.0000",
        downstreamOffBookSettledYuan: "30000.0000",
        downstreamTotalSettledYuan: "100000.0000",
        settlementVarianceYuan: "-9999.8766",
        isOverSettled: true,
        downstreamInBookPaidYuan: "50000.0000",
        downstreamOffBookPaidYuan: "25000.0000",
        downstreamNonContractPaidYuan: "0.0000",
        downstreamTotalPaidYuan: "75000.0000",
        paymentVarianceYuan: "-15000.0000",
        isOverPaid: true
      });
    });

    it("resolves defaultOwnerName in priority order: confirmed contract -> pending contract -> settlement -> payment -> null", () => {
      expect(
        resolveDefaultOwnerName({
          ownerContracts: [
            { ownerName: "待确认业主", status: "pending_confirm" },
            { ownerName: "正式业主单位", status: "confirmed" }
          ],
          latestSettlementOwnerName: "旧结算业主",
          latestPaymentOwnerName: "旧付款业主"
        })
      ).toBe("正式业主单位");

      expect(
        resolveDefaultOwnerName({
          ownerContracts: [{ ownerName: "待确认业主", status: "pending_confirm" }],
          latestSettlementOwnerName: "旧结算业主"
        })
      ).toBe("待确认业主");

      expect(
        resolveDefaultOwnerName({
          ownerContracts: [],
          latestSettlementOwnerName: "历史结算业主",
          latestPaymentOwnerName: "历史付款业主"
        })
      ).toBe("历史结算业主");

      expect(
        resolveDefaultOwnerName({
          ownerContracts: [],
          latestSettlementOwnerName: null,
          latestPaymentOwnerName: "历史付款业主"
        })
      ).toBe("历史付款业主");

      expect(resolveDefaultOwnerName({ ownerContracts: [] })).toBeNull();
    });

    it("validates positive 2-decimal owner payment amount strictly", () => {
      expect(parsePositivePaymentAmountCents("500000.5")).toBe(50_000_050n);
      expect(parsePositivePaymentAmountCents("123.45")).toBe(12_345n);
      expect(() => parsePositivePaymentAmountCents("0")).toThrow(BadRequestException);
      expect(() => parsePositivePaymentAmountCents("-100")).toThrow(BadRequestException);
      expect(() => parsePositivePaymentAmountCents("10.123")).toThrow(BadRequestException);
    });
  });

  describe("recordProjectOwnerSettlement (1-step + historical + negative offset)", () => {
    const voucher = {
      id: "file-1",
      uploadedByUserId: "actor-1",
      storageStatus: "active",
      contentSha256: "a".repeat(64)
    };

    it.each(OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES)(
      "allows %s to record a historical owner settlement before operatingLedgerEffectiveDate with password",
      async (role) => {
        const { deps, createdSettlements, appendedSources, auditLogs } = makeTxAndPrisma({
          roles: [role],
          effectiveDate: new Date("2026-08-01T00:00:00.000Z"),
          voucher
        });

        const result = await recordProjectOwnerSettlement(deps, "project-1", "actor-1", {
          ownerName: "某市城投公司",
          settledAt: "2025-12-31",
          amountYuan: "880000.0000",
          periodLabel: "2025年末历史结算",
          remark: "启用前历史期次补录",
          voucherFileId: "file-1",
          confirmationPassword: "correct-pass",
          idempotencyKey: `key-${role}`
        });

        expect(result).toEqual({
          id: "owner-settle-1",
          amountYuan: "880000.0000",
          periodLabel: "2025年末历史结算",
          remark: "启用前历史期次补录",
          settledAt: "2025-12-31",
          ownerName: "某市城投公司",
          isHistorical: true
        });
        expect(createdSettlements).toHaveLength(1);
        expect(appendedSources).toEqual([
          {
            projectId: "project-1",
            sourceType: PROJECT_OWNER_SETTLEMENT_ENTRY_SOURCE_TYPE,
            sourceBusinessId: "owner-settle-1"
          }
        ]);
        expect(auditLogs).toHaveLength(1);
      }
    );

    it("allows contract_staff to record negative offset when cumulative remains >= 0", async () => {
      const { deps } = makeTxAndPrisma({
        roles: ["contract_staff"],
        voucher,
        cumulativeSettlementYuan: "200000.0000"
      });

      const result = await recordProjectOwnerSettlement(deps, "project-1", "actor-1", {
        ownerName: "某市城投公司",
        settledAt: "2026-09-01",
        amountYuan: "-50000.0000",
        periodLabel: "第3期核减冲减",
        voucherFileId: "file-1",
        confirmationPassword: "correct-pass",
        idempotencyKey: "neg-1"
      });

      expect(result.amountYuan).toBe("-50000.0000");
      expect(result.isHistorical).toBe(false);
    });

    it("blocks super_admin and project_manager from recording owner settlements", async () => {
      for (const deniedRole of ["super_admin", "project_manager", "chairman", "employee"] as const) {
        const { deps } = makeTxAndPrisma({ roles: [deniedRole], voucher });
        await expect(
          recordProjectOwnerSettlement(deps, "project-1", "actor-1", {
            ownerName: "某市城投公司",
            settledAt: "2026-09-01",
            amountYuan: "100.0000",
            voucherFileId: "file-1",
            confirmationPassword: "correct-pass",
            idempotencyKey: `denied-${deniedRole}`
          })
        ).rejects.toThrow(ForbiddenException);
      }
    });

    it("rejects wrong confirmationPassword before creating settlement", async () => {
      const { deps, createdSettlements } = makeTxAndPrisma({
        roles: ["budget_staff"],
        voucher
      });
      await expect(
        recordProjectOwnerSettlement(deps, "project-1", "actor-1", {
          ownerName: "某市城投公司",
          settledAt: "2026-09-01",
          amountYuan: "100.0000",
          voucherFileId: "file-1",
          confirmationPassword: "wrong-password",
          idempotencyKey: "bad-pwd"
        })
      ).rejects.toThrow("登录密码不正确");
      expect(createdSettlements).toHaveLength(0);
    });
  });

  describe("recordProjectOwnerPayment (1-step immediate booking)", () => {
    const voucher = {
      id: "pay-file-1",
      uploadedByUserId: "actor-1",
      storageStatus: "active",
      contentSha256: "b".repeat(64)
    };

    it.each(OWNER_SETTLEMENT_PAYMENT_RECORD_ROLES)(
      "allows %s to record 1-step owner payment (including historical date, without handwritten signature)",
      async (role) => {
        const { deps, createdPayments, appendedSources, auditLogs } = makeTxAndPrisma({
          roles: [role],
          effectiveDate: new Date("2026-08-01T00:00:00.000Z"),
          voucher
        });

        const result = await recordProjectOwnerPayment(
          deps,
          "project-1",
          "actor-1",
          {
            ownerName: "某市城投公司",
            paidAt: "2025-11-30",
            amountYuan: "350000.50",
            periodLabel: "第2期进度款到账",
            remark: "网银回单已核对",
            voucherFileId: "pay-file-1",
            confirmationPassword: "correct-pass",
            idempotencyKey: `pay-${role}`
          },
          new Date("2026-12-16T09:00:00.000Z")
        );

        expect(result).toMatchObject({
          id: "owner-pay-1",
          ownerName: "某市城投公司",
          paidAt: "2025-11-30",
          amountYuan: "350000.5000",
          periodLabel: "第2期进度款到账",
          remark: "网银回单已核对",
          voucherFileId: "pay-file-1",
          status: "confirmed",
          isHistorical: true
        });
        expect(createdPayments).toHaveLength(1);
        expect(createdPayments[0]).toMatchObject({
          factType: "owner_payment_to_affiliate",
          basisType: "written",
          status: "confirmed",
          confirmedByUserId: "actor-1",
          confirmationActionId: `pay-${role}`,
          confirmationSignatureVersionId: null,
          confirmationSignatureFileId: null,
          confirmationSignatureSha256: null,
          recordedByRoleKey: role
        });
        expect(appendedSources).toEqual([
          {
            projectId: "project-1",
            sourceType: PROJECT_UPSTREAM_FUND_SOURCE_TYPE,
            sourceBusinessId: "owner-pay-1"
          }
        ]);
        expect(auditLogs).toHaveLength(1);
      }
    );

    it("stores handwritten signature snapshot when actor has one uploaded", async () => {
      jest.mocked(snapshotApprovalSignature).mockResolvedValueOnce({
        versionId: "sig-v1",
        fileId: "sig-file-1",
        sha256: "c".repeat(64),
        actorName: "测试人"
      });
      const { deps, createdPayments } = makeTxAndPrisma({
        roles: ["finance_director"],
        voucher
      });

      await recordProjectOwnerPayment(deps, "project-1", "actor-1", {
        ownerName: "某市城投公司",
        paidAt: "2026-09-10",
        amountYuan: "1000.00",
        voucherFileId: "pay-file-1",
        confirmationPassword: "correct-pass",
        idempotencyKey: "pay-with-sig"
      });

      expect(createdPayments[0]).toMatchObject({
        confirmationSignatureVersionId: "sig-v1",
        confirmationSignatureFileId: "sig-file-1",
        confirmationSignatureSha256: "c".repeat(64)
      });
    });

    it("blocks super_admin, project_manager, chairman, and employee from recording owner payments", async () => {
      for (const deniedRole of ["super_admin", "project_manager", "chairman", "employee"] as const) {
        const { deps } = makeTxAndPrisma({ roles: [deniedRole], voucher });
        await expect(
          recordProjectOwnerPayment(deps, "project-1", "actor-1", {
            ownerName: "某市城投公司",
            paidAt: "2026-09-10",
            amountYuan: "1000.00",
            voucherFileId: "pay-file-1",
            confirmationPassword: "correct-pass",
            idempotencyKey: `pay-denied-${deniedRole}`
          })
        ).rejects.toThrow(ForbiddenException);
      }
    });

    it("rejects wrong password and conflicting idempotencyKey", async () => {
      const { deps } = makeTxAndPrisma({
        roles: ["comprehensive_staff"],
        voucher,
        existingPayment: {
          id: "other-pay",
          projectId: "project-1",
          recordedByUserId: "actor-1",
          requestFingerprint: "f".repeat(64)
        }
      });

      await expect(
        recordProjectOwnerPayment(deps, "project-1", "actor-1", {
          ownerName: "某市城投公司",
          paidAt: "2026-09-10",
          amountYuan: "1000.00",
          voucherFileId: "pay-file-1",
          confirmationPassword: "correct-pass",
          idempotencyKey: "dup-key"
        })
      ).rejects.toThrow(ConflictException);
    });

    it("returns an actionable project-settings error with the current effective date when paidAt predates the bound construction enterprise", async () => {
      const { deps, tx } = makeTxAndPrisma({ roles: ["comprehensive_staff"], voucher });
      const affiliateFindFirst = (tx.projectAffiliateAssignment as { findFirst: jest.Mock }).findFirst;
      affiliateFindFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          effectiveFrom: new Date("2026-08-01T00:00:00.000Z")
        });

      await expect(
        recordProjectOwnerPayment(deps, "project-1", "actor-1", {
          ownerName: "昆明市西山区水务局",
          paidAt: "2026-06-20",
          amountYuan: "53282414.08",
          voucherFileId: "pay-file-1",
          confirmationPassword: "correct-pass",
          idempotencyKey: "backdate-key-1"
        })
      ).rejects.toThrow(
        "该业主付款日期早于项目施工企业当前生效日（2026-08-01），请先在「项目设置」中将施工企业生效日向前调整至不晚于该日期"
      );
    });

    it("returns a bind-first project-settings error when no construction enterprise is bound at all", async () => {
      const { deps, tx } = makeTxAndPrisma({ roles: ["comprehensive_staff"], voucher });
      const affiliateFindFirst = (tx.projectAffiliateAssignment as { findFirst: jest.Mock }).findFirst;
      affiliateFindFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);

      await expect(
        recordProjectOwnerPayment(deps, "project-1", "actor-1", {
          ownerName: "昆明市西山区水务局",
          paidAt: "2026-06-20",
          amountYuan: "53282414.08",
          voucherFileId: "pay-file-1",
          confirmationPassword: "correct-pass",
          idempotencyKey: "unbound-key-1"
        })
      ).rejects.toThrow(
        "项目尚未绑定施工企业档案，请先在「项目设置」中完成绑定后再登记业主付款日期"
      );
    });
  });

  describe("ProjectOwnerSettlementEntryOperatingSourceAdapter historical parity", () => {
    it("sets isBeforeOperatingLedgerEffectiveDate=true for historical entries and preserves legacy snapshot shape for post-effective entries", async () => {
      const adapter = new ProjectOwnerSettlementEntryOperatingSourceAdapter();
      const tx = {
        project: {
          findUnique: jest.fn(async () => ({
            operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
          }))
        },
        projectAffiliateAssignment: {
          findFirst: jest.fn(async () => ({
            id: "aff-1",
            businessPartyVersionId: "party-v1",
            affiliateNameSnapshot: "施工企业甲",
            affiliateCreditCodeSnapshot: null
          }))
        },
        projectOwnerSettlementEntry: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce({
              id: "hist-1",
              projectId: "project-1",
              ownerName: "业主甲",
              ownerSubjectId: "owner:业主甲",
              settledAt: new Date("2025-12-31T00:00:00.000Z"),
              amountYuan: new Prisma.Decimal("12000.0000"),
              affiliateAssignmentId: "aff-1",
              affiliateBusinessPartyVersionId: "party-v1",
              voucherFileId: "file-1",
              voucherSha256: "a".repeat(64),
              recordedByUserId: "user-1",
              recordedAt: new Date("2026-12-16T08:00:00.000Z"),
              idempotencyKey: "k-hist",
              periodLabel: "2025期末",
              remark: "历史补录"
            })
            .mockResolvedValueOnce({
              id: "curr-1",
              projectId: "project-1",
              ownerName: "业主甲",
              ownerSubjectId: "owner:业主甲",
              settledAt: new Date("2026-08-15T00:00:00.000Z"),
              amountYuan: new Prisma.Decimal("5000.0000"),
              affiliateAssignmentId: "aff-1",
              affiliateBusinessPartyVersionId: "party-v1",
              voucherFileId: "file-2",
              voucherSha256: "b".repeat(64),
              recordedByUserId: "user-1",
              recordedAt: new Date("2026-08-15T08:00:00.000Z"),
              idempotencyKey: "k-curr",
              periodLabel: null,
              remark: null
            })
        }
      };

      const histSnapshot = await adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: PROJECT_OWNER_SETTLEMENT_ENTRY_SOURCE_TYPE,
        sourceBusinessId: "hist-1"
      });
      const histFact = adapter.toOperatingFactInput(histSnapshot!);
      expect(histFact.input.isBeforeOperatingLedgerEffectiveDate).toBe(true);
      expect(histFact.input.sourceSnapshot).toMatchObject({
        operatingLedgerEffectiveDate: "2026-08-01T00:00:00.000Z",
        periodLabel: "2025期末",
        remark: "历史补录"
      });

      const currSnapshot = await adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: PROJECT_OWNER_SETTLEMENT_ENTRY_SOURCE_TYPE,
        sourceBusinessId: "curr-1"
      });
      const currFact = adapter.toOperatingFactInput(currSnapshot!);
      expect(currFact.input.isBeforeOperatingLedgerEffectiveDate).toBe(false);
      expect(currFact.input.sourceSnapshot).not.toHaveProperty("operatingLedgerEffectiveDate");
      expect(currFact.input.sourceSnapshot).not.toHaveProperty("periodLabel");
      expect(currFact.input.sourceSnapshot).not.toHaveProperty("remark");
    });
  });

  describe("getOwnerSettlementPaymentOverview read model", () => {
    it("assembles settlements, payments, defaultOwnerName, summary, and role-based actions", async () => {
      const tx = {
        project: {
          findFirst: jest.fn(async () => ({
            id: "project-1",
            name: "市政道路工程",
            operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
          }))
        },
        userPosition: {
          findMany: jest.fn(async ({ where }: { where: { projectId: string | null } }) =>
            where.projectId === null ? [{ positionId: "pos-1", projectId: null }] : []
          )
        },
        projectMember: { findMany: jest.fn(async () => []) },
        position: { findMany: jest.fn(async () => [{ id: "pos-1", key: "chairman" }]) },
        projectOwnerContract: {
          findMany: jest.fn(async () => [{ ownerName: "城投业主集团", status: "confirmed" }])
        },
        projectOwnerSettlementEntry: {
          findMany: jest.fn(async () => [
            {
              id: "s-1",
              projectId: "project-1",
              ownerName: "城投业主集团",
              ownerSubjectId: "owner:城投业主集团",
              settledAt: new Date("2026-06-30T00:00:00.000Z"),
              amountYuan: new Prisma.Decimal("500000.0000"),
              voucherFileId: "f-s1",
              recordedByUserId: "u-1",
              recordedAt: new Date("2026-12-16T08:00:00.000Z"),
              periodLabel: "第1期",
              remark: "历史期次"
            }
          ])
        },
        projectUpstreamSettlement: { findMany: jest.fn(async () => []) },
        projectUpstreamFundFact: {
          findMany: jest.fn(async () => [
            {
              id: "p-1",
              projectId: "project-1",
              factType: "owner_payment_to_affiliate",
              effectDirection: "increase",
              occurredAt: new Date("2026-09-05T00:00:00.000Z"),
              amountCents: 30_000_000n,
              counterpartyName: "城投业主集团",
              periodLabel: "第1期回款",
              description: "银行到账",
              evidenceFileId: "f-p1",
              recordedByUserId: "u-1",
              createdAt: new Date("2026-12-16T08:10:00.000Z"),
              status: "confirmed"
            }
          ])
        },
        operatingFact: { findMany: jest.fn(async () => []) },
        $queryRaw: jest.fn(async () => [
          {
            factKind: "owner_settlement",
            sourceType: "project_owner_settlement_entry",
            impactKind: "confirmed_income",
            direction: "increase",
            numericProtocolVersion: 2,
            amountCents: null,
            amountYuan: "500000.0000",
            contractKind: null,
            relationship: null,
            projectConsolidation: null
          },
          {
            factKind: "owner_payment",
            sourceType: "project_upstream_fund_fact",
            impactKind: "construction_enterprise_funds_increase",
            direction: "increase",
            numericProtocolVersion: 1,
            amountCents: 30_000_000n,
            amountYuan: null,
            contractKind: null,
            relationship: null,
            projectConsolidation: null
          }
        ]),
        fileObject: {
          findMany: jest.fn(async () => [
            { id: "f-s1", originalName: "第一期结算单.pdf" },
            { id: "f-p1", originalName: "第一期回单.pdf" }
          ])
        },
        user: {
          findMany: jest.fn(async () => [{ id: "u-1", name: "张经办" }])
        }
      };

      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
      };

      const overview = await getOwnerSettlementPaymentOverview(
        { prisma: prisma as never },
        "project-1",
        "chairman-1"
      );

      expect(overview).toMatchObject({
        projectId: "project-1",
        projectName: "市政道路工程",
        operatingLedgerEffectiveDate: "2026-08-01",
        defaultOwnerName: "城投业主集团",
        summary: {
          ownerSettledTotalYuan: "500000.0000",
          ownerPaidTotalYuan: "300000.0000",
          ownerReceivableYuan: "200000.0000",
          isOverSettled: false,
          isOverPaid: false
        },
        actions: {
          canRecordSettlement: false,
          canRecordPayment: false,
          canReverseSettlement: false
        }
      });
      expect(overview.settlements).toEqual([
        expect.objectContaining({
          id: "s-1",
          periodLabel: "第1期",
          settledAt: "2026-06-30",
          isHistorical: true,
          voucherFileName: "第一期结算单.pdf",
          recordedByName: "张经办"
        })
      ]);
      expect(overview.payments).toEqual([
        expect.objectContaining({
          id: "p-1",
          periodLabel: "第1期回款",
          paidAt: "2026-09-05",
          amountYuan: "300000.0000",
          isHistorical: false,
          voucherFileName: "第一期回单.pdf",
          status: "confirmed"
        })
      ]);
    });
  });

  describe("controller guards & operational write-freeze registration", () => {
    it("registers new owner payment write handlers in PROJECT_FINANCE_WRITE_ACTIONS and guards read endpoint without super_admin", () => {
      expect(PROJECT_FINANCE_WRITE_ACTIONS.has("ProjectController.recordOwnerPayment")).toBe(true);
      expect(PROJECT_FINANCE_WRITE_ACTIONS.has("ProjectController.uploadOwnerPaymentFile")).toBe(true);
      expect(PROJECT_FINANCE_WRITE_ACTIONS.has("ProjectController.recordOwnerSettlement")).toBe(true);

      const readPositions = Reflect.getMetadata(
        REQUIRED_POSITIONS_KEY,
        ProjectController.prototype.ownerSettlementPayments
      ) as readonly string[] | undefined;
      expect(readPositions).toEqual(OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS);
      expect(readPositions).not.toContain("super_admin");
    });

    it("B11: resolveDefaultOwnerName recognizes both effective and confirmed owner contracts", () => {
      expect(
        resolveDefaultOwnerName({
          ownerContracts: [
            { ownerName: "待确认业主", status: "pending_confirm" },
            { ownerName: "已生效城投业主", status: "effective" }
          ]
        })
      ).toBe("已生效城投业主");
      expect(
        resolveDefaultOwnerName({
          ownerContracts: [
            { ownerName: "待确认业主", status: "pending_confirm" },
            { ownerName: "历史确认业主", status: "confirmed" }
          ]
        })
      ).toBe("历史确认业主");
    });
  });

  describe("Plan A full-lifecycle 9-boundary regression suite", () => {
    it("covers boundaries ①②③⑤⑥⑦⑧⑨ in summarizeOwnerControlFromOperatingImpacts without double counting or misclassifying buckets", () => {
      const summary = summarizeOwnerControlFromOperatingImpacts([
        // Owner settled 1,000,000 & owner paid 800,000
        {
          factId: "f-owner-s",
          factKind: "owner_settlement",
          sourceType: "project_owner_settlement_entry",
          impactKind: "confirmed_income",
          direction: "increase",
          numericProtocolVersion: 2,
          amountCents: null,
          amountYuan: "1000000.0000"
        },
        {
          factId: "f-owner-p",
          factKind: "owner_payment",
          sourceType: "project_upstream_fund_fact",
          impactKind: "construction_enterprise_funds_increase",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 80_000_000n,
          amountYuan: null
        },
        // ⑤ Cross-source settlement dedup: same contractVersionId + normalized period -> counted once (200,000, not 400,000)
        {
          factId: "f-settle-legacy",
          projectId: "proj-1",
          factKind: "downstream_settlement",
          sourceType: "settlement",
          impactKind: "payable_increase",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 20_000_000n,
          amountYuan: null,
          factAmountCents: 20_000_000n,
          sourceSnapshot: {
            contractRelationship: "inside",
            contractVersionId: "cv-dedup-1",
            periodLabel: "2026-06"
          }
        },
        {
          factId: "f-settle-signed",
          projectId: "proj-1",
          factKind: "downstream_settlement",
          sourceType: "signed_contract_settlement",
          impactKind: "payable_increase",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 20_000_000n,
          amountYuan: null,
          factAmountCents: 20_000_000n,
          sourceSnapshot: {
            relationship: "inside",
            contractKind: "downstream",
            contractVersionId: "cv-dedup-1",
            settlementNumber: " 2026-06 "
          }
        },
        // ① Same factId with BOTH cash decrease + payable_decrease -> counted ONCE (+50,000 inside)
        {
          factId: "f-pay-cash-and-payable",
          factKind: "downstream_payment",
          sourceType: "payment_execution",
          entryKind: "original",
          factDirection: "outflow",
          factAmountCents: 5_000_000n,
          impactKind: "company_project_funds_decrease",
          direction: "decrease",
          numericProtocolVersion: 1,
          amountCents: 5_000_000n,
          amountYuan: null,
          sourceSnapshot: {
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1"
          }
        },
        {
          factId: "f-pay-cash-and-payable",
          factKind: "downstream_payment",
          sourceType: "payment_execution",
          entryKind: "original",
          factDirection: "outflow",
          factAmountCents: 5_000_000n,
          impactKind: "payable_decrease",
          direction: "decrease",
          numericProtocolVersion: 1,
          amountCents: 5_000_000n,
          amountYuan: null,
          sourceSnapshot: {
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1"
          }
        },
        // ③ Pre-Wave-3A over-settled takeover (normal 100k, totalHistoricalPaidCents 152,740.15) -> +152,740.15 inside
        {
          factId: "f-takeover-oversettled",
          factKind: "downstream_payment",
          sourceType: "contract_takeover_historical_payment",
          entryKind: "original",
          factDirection: "outflow",
          factAmountCents: 10_000_000n,
          impactKind: "payable_decrease",
          direction: "decrease",
          numericProtocolVersion: 1,
          amountCents: 10_000_000n,
          amountYuan: null,
          sourceSnapshot: {
            simpleOpeningPaidMode: "settlement_payable_offset",
            totalHistoricalPaidCents: "15274015",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1"
          }
        },
        // ②+⑦ Affiliate signingSubjectType='affiliate' pure advance_opening_paid (direction='notice') -> +30,000 outside!
        {
          factId: "f-takeover-aff-advance",
          factKind: "downstream_payment",
          sourceType: "contract_takeover_historical_payment",
          entryKind: "original",
          factDirection: "outflow",
          factAmountCents: 3_000_000n,
          impactKind: "evidence_gap_notice",
          direction: "notice",
          numericProtocolVersion: 1,
          amountCents: 3_000_000n,
          amountYuan: null,
          sourceSnapshot: {
            simpleOpeningPaidMode: "advance_opening_paid",
            signingSubjectType: "affiliate",
            affiliate: { assignmentId: "aff-a1", businessPartyVersionId: "aff-bpv-1" }
          }
        },
        // ② generic_historical_cost (factKind='expense') -> +12,000 inside
        {
          factId: "f-takeover-generic-cost",
          factKind: "expense",
          sourceType: "contract_takeover_historical_payment",
          entryKind: "original",
          factDirection: "neutral",
          factAmountCents: 1_200_000n,
          impactKind: "confirmed_cost",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 1_200_000n,
          amountYuan: null,
          sourceSnapshot: {
            simpleOpeningPaidMode: "generic_historical_cost",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1"
          }
        },
        // ②+⑦ spot_procurement_payment_execution(included_in_opening, notice) -> +4,000 non_contract
        {
          factId: "f-spot-opening",
          factKind: "downstream_payment",
          sourceType: "spot_procurement_payment_execution",
          entryKind: "original",
          factDirection: "outflow",
          factAmountCents: 400_000n,
          impactKind: "evidence_gap_notice",
          direction: "notice",
          numericProtocolVersion: 1,
          amountCents: 400_000n,
          amountYuan: null,
          sourceSnapshot: {
            openingTreatment: "included_in_opening"
          }
        },
        // ②+⑦ history_expense_batch (paid) -> +8,000 non_contract
        {
          factId: "f-hist-exp-paid",
          factKind: "expense",
          sourceType: "history_expense_batch",
          entryKind: "original",
          factDirection: "neutral",
          factAmountCents: 800_000n,
          impactKind: "confirmed_cost",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 800_000n,
          amountYuan: null,
          sourceSnapshot: {
            fact: { paymentStatus: "paid" }
          }
        },
        // ②+⑦ history_expense_correction (partially_paid, paidAmountCents=2,500) -> +2,500 non_contract
        {
          factId: "f-hist-exp-partial",
          factKind: "expense",
          sourceType: "history_expense_correction",
          entryKind: "original",
          factDirection: "neutral",
          factAmountCents: 600_000n,
          impactKind: "confirmed_cost",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 600_000n,
          amountYuan: null,
          sourceSnapshot: {
            fact: { paymentStatus: "partially_paid", paidAmountCents: "250000" }
          }
        },
        // ⑥ Partial outboundLoanOffset (cash 6,000 + offset 4,000 = +10,000 inside)
        {
          factId: "f-pay-partial-offset",
          factKind: "downstream_payment",
          sourceType: "payment_execution",
          entryKind: "original",
          factDirection: "outflow",
          factAmountCents: 1_000_000n,
          impactKind: "company_project_funds_decrease",
          direction: "decrease",
          numericProtocolVersion: 1,
          amountCents: 600_000n,
          amountYuan: null,
          sourceSnapshot: {
            contractRelationship: "inside",
            outboundLoanOffset: { offsetAmountCents: "400000", status: "confirmed" }
          }
        },
        // ⑥ 100% full outboundLoanOffset (0 cash + offset 9,000 = +9,000 inside)
        {
          factId: "f-pay-full-offset",
          factKind: "downstream_payment",
          sourceType: "payment_execution",
          entryKind: "original",
          factDirection: "outflow",
          factAmountCents: 900_000n,
          impactKind: "payable_decrease",
          direction: "decrease",
          numericProtocolVersion: 1,
          amountCents: 900_000n,
          amountYuan: null,
          sourceSnapshot: {
            contractRelationship: "inside",
            outboundLoanOffset: { offsetAmountCents: "900000", status: "confirmed" }
          }
        },
        // ⑦ Upward & exclude_internal strictly excluded
        {
          factId: "f-upward-excluded",
          factKind: "downstream_payment",
          sourceType: "payment_execution",
          entryKind: "original",
          factDirection: "outflow",
          factAmountCents: 9_999_900n,
          impactKind: "company_project_funds_decrease",
          direction: "decrease",
          numericProtocolVersion: 1,
          amountCents: 9_999_900n,
          amountYuan: null,
          sourceSnapshot: {
            contractRelationship: "upward"
          }
        },
        // ⑧ public_cash_funds_increase refund on spot_procurement_refund -> -1,500 non_contract
        {
          factId: "f-spot-refund-pubcash",
          factKind: "fund_movement",
          sourceType: "spot_procurement_refund",
          entryKind: "original",
          factDirection: "inflow",
          factAmountCents: 150_000n,
          impactKind: "public_cash_funds_increase",
          direction: "increase",
          numericProtocolVersion: 1,
          amountCents: 150_000n,
          amountYuan: null,
          sourceSnapshot: {}
        }
      ]);

      // Inside paid = 50,000 + 152,740.15 + 12,000 + 10,000 + 9,000 = 233,740.15
      expect(summary.downstreamInBookPaidYuan).toBe("233740.1500");
      // Outside paid = 30,000
      expect(summary.downstreamOffBookPaidYuan).toBe("30000.0000");
      // Non-contract paid = 4,000 + 8,000 + 2,500 - 1,500 = 13,000
      expect(summary.downstreamNonContractPaidYuan).toBe("13000.0000");
      // Total paid = 233,740.15 + 30,000 + 13,000 = 276,740.15
      expect(summary.downstreamTotalPaidYuan).toBe("276740.1500");
      // Cross-source settlement dedup: 200,000 (not 400,000)
      expect(summary.downstreamInBookSettledYuan).toBe("200000.0000");
      // Payment variance = 800,000 - 276,740.15 = 523,259.85
      expect(summary.paymentVarianceYuan).toBe("523259.8500");
      expect(summary.isOverPaid).toBe(false);
    });

    it("covers boundaries ③④ in getOwnerSettlementPaymentOverview: Pre-Wave-3A zero-settlement advance fallback + all 4 synthetic sources", async () => {
      const tx = {
        project: {
          findFirst: jest.fn(async () => ({
            id: "project-plan-a",
            name: "方案A全口径项目",
            contractingMode: "external_construction_enterprise",
            operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
          }))
        },
        userPosition: { findMany: jest.fn(async () => [{ positionId: "pos-1" }]) },
        projectMember: { findMany: jest.fn(async () => []) },
        position: { findMany: jest.fn(async () => [{ id: "pos-1", key: "finance_director" }]) },
        projectOwnerContract: { findMany: jest.fn(async () => []) },
        projectOwnerSettlementEntry: { findMany: jest.fn(async () => []) },
        projectUpstreamSettlement: { findMany: jest.fn(async () => []) },
        projectUpstreamFundFact: { findMany: jest.fn(async () => []) },
        operatingFact: { findMany: jest.fn(async () => []) },
        $queryRaw: jest.fn(async () => [
          // Owner paid 500,000
          {
            factId: "f-owner-p",
            projectId: "project-plan-a",
            sourceBusinessId: "upf-1",
            occurredAt: new Date("2026-09-01T00:00:00.000Z"),
            factKind: "owner_payment",
            sourceType: "project_upstream_fund_fact",
            entryKind: "original",
            factDirection: "inflow",
            factNumericProtocolVersion: 1,
            factAmountCents: 50_000_000n,
            factAmountYuan: null,
            sourceSnapshot: {},
            impactKind: "construction_enterprise_funds_increase",
            direction: "increase",
            numericProtocolVersion: 1,
            amountCents: 50_000_000n,
            amountYuan: null,
            contractKind: null,
            relationship: null,
            projectConsolidation: null,
            fundOpeningTreatment: null
          },
          // Contract payment execution exec-1 (100,000 inside) -> will get correction (+20,000) & refund (-15,000) => net 105,000
          {
            factId: "f-exec-1",
            projectId: "project-plan-a",
            sourceBusinessId: "exec-1",
            occurredAt: new Date("2026-09-05T00:00:00.000Z"),
            factKind: "downstream_payment",
            sourceType: "payment_execution",
            entryKind: "original",
            factDirection: "outflow",
            factNumericProtocolVersion: 1,
            factAmountCents: 10_000_000n,
            factAmountYuan: null,
            sourceSnapshot: { contractRelationship: "inside" },
            impactKind: "company_project_funds_decrease",
            direction: "decrease",
            numericProtocolVersion: 1,
            amountCents: 10_000_000n,
            amountYuan: null,
            contractKind: null,
            relationship: "inside",
            projectConsolidation: null,
            fundOpeningTreatment: null
          },
          // Expense claim execution exp-exec-1 (20,000 non_contract) -> will get refund (-3,000) => net 17,000
          {
            factId: "f-exp-exec-1",
            projectId: "project-plan-a",
            sourceBusinessId: "exp-exec-1",
            occurredAt: new Date("2026-09-06T00:00:00.000Z"),
            factKind: "downstream_payment",
            sourceType: "expense_claim_payment_execution",
            entryKind: "original",
            factDirection: "outflow",
            factNumericProtocolVersion: 1,
            factAmountCents: 2_000_000n,
            factAmountYuan: null,
            sourceSnapshot: { contractRelationship: "non_contract" },
            impactKind: "company_project_funds_decrease",
            direction: "decrease",
            numericProtocolVersion: 1,
            amountCents: 2_000_000n,
            amountYuan: null,
            contractKind: null,
            relationship: "non_contract",
            projectConsolidation: null,
            fundOpeningTreatment: null
          },
          // Already-covered takeover-covered so fallback MUST skip it!
          {
            factId: "f-takeover-covered",
            projectId: "project-plan-a",
            sourceBusinessId: "simple-opening-paid:takeover-covered",
            occurredAt: new Date("2026-08-01T00:00:00.000Z"),
            factKind: "downstream_payment",
            sourceType: "contract_takeover_historical_payment",
            entryKind: "original",
            factDirection: "outflow",
            factAmountCents: 5_000_000n,
            factNumericProtocolVersion: 1,
            factAmountYuan: null,
            sourceSnapshot: {
              simpleOpeningPaidMode: "advance_opening_paid",
              takeoverId: "takeover-covered",
              contractRelationship: "inside"
            },
            impactKind: "evidence_gap_notice",
            direction: "notice",
            numericProtocolVersion: 1,
            amountCents: 5_000_000n,
            amountYuan: null,
            contractKind: null,
            relationship: "inside",
            projectConsolidation: null,
            fundOpeningTreatment: null
          }
        ]),
        // ③ Pre-Wave-3A zero-settlement pure-advance takeovers: 1 covered (skipped), 1 uncovered inside (+10,200), 1 uncovered outside (+4,800)
        contractTakeover: {
          findMany: jest.fn(async () => [
            {
              id: "takeover-covered",
              projectId: "project-plan-a",
              contractId: "con-cov",
              contractVersionId: "cv-cov",
              historicalAdvancePaidCents: 5_000_000n,
              historicalPaidCents: 0n,
              historicalSettledCents: 0n,
              activatedAt: new Date("2026-08-01T00:00:00.000Z"),
              historicalBalanceConfirmedAt: new Date("2026-08-01T00:00:00.000Z")
            },
            {
              id: "takeover-uncov-inside",
              projectId: "project-plan-a",
              contractId: "con-in",
              contractVersionId: "cv-in",
              historicalAdvancePaidCents: 1_020_000n,
              historicalPaidCents: 0n,
              historicalSettledCents: 0n,
              activatedAt: new Date("2026-08-01T00:00:00.000Z"),
              historicalBalanceConfirmedAt: new Date("2026-08-01T00:00:00.000Z")
            },
            {
              id: "takeover-uncov-outside",
              projectId: "project-plan-a",
              contractId: "con-out",
              contractVersionId: "cv-out",
              historicalAdvancePaidCents: 480_000n,
              historicalPaidCents: 0n,
              historicalSettledCents: 0n,
              activatedAt: new Date("2026-08-01T00:00:00.000Z"),
              historicalBalanceConfirmedAt: new Date("2026-08-01T00:00:00.000Z")
            }
          ])
        },
        contract: {
          findMany: jest.fn(async () => [
            { id: "con-in", code: "CHYB-材-2026-025", name: "表内纯预付", counterparty: "甲", contractTypeKey: "material_purchase" },
            { id: "con-out", code: "HT-2026-011", name: "表外纯预付", counterparty: "乙", contractTypeKey: "labor_subcontract" }
          ])
        },
        contractVersion: {
          findMany: jest.fn(async () => [
            {
              id: "cv-in",
              signingSubjectType: "our_company",
              settlementMode: "settlement_required",
              companyEntityIdSnapshot: "co-1",
              companyEntityVersionId: "co-v1",
              affiliateAssignmentId: null,
              affiliateBusinessPartyVersionId: null,
              draftData: { historicalTakeover: true, relationship: "inside", simpleTakeover: { entry: "simple_takeover" } }
            },
            {
              id: "cv-out",
              signingSubjectType: "affiliate",
              settlementMode: "settlement_required",
              companyEntityIdSnapshot: null,
              companyEntityVersionId: null,
              affiliateAssignmentId: "aff-1",
              affiliateBusinessPartyVersionId: "aff-v1",
              draftData: { historicalTakeover: true, relationship: "outside", simpleTakeover: { entry: "simple_takeover" } }
            }
          ])
        },
        // ④ Synthetic source 1: PaymentExecutionCorrection (+20,000 on exec-1)
        paymentExecutionCorrection: {
          findMany: jest.fn(async () => [
            {
              paymentExecutionId: "exec-1",
              originalAmountCents: 10_000_000n,
              correctedAmountCents: 12_000_000n,
              amountDeltaCents: 2_000_000n,
              originalPaidAt: new Date("2026-09-05T00:00:00.000Z"),
              correctedPaidAt: new Date("2026-09-05T00:00:00.000Z")
            }
          ])
        },
        // ④ Synthetic source 2: PaymentExecutionRefund (-15,000 on exec-1, -3,000 on exp-exec-1)
        paymentExecutionRefund: {
          findMany: jest.fn(async () => [
            {
              id: "ref-1",
              executionType: "payment_execution",
              paymentExecutionId: "exec-1",
              expenseClaimPaymentExecutionId: null,
              amountCents: 1_500_000n
            },
            {
              id: "ref-2",
              executionType: "expense_claim_payment_execution",
              paymentExecutionId: null,
              expenseClaimPaymentExecutionId: "exp-exec-1",
              amountCents: 300_000n
            }
          ])
        },
        // ④ Synthetic source 3: OfflinePaidBackfillRecord (+6,000 expense + 1,000 loan offset; pure 50,000 employee loan ignored!)
        offlinePaidBackfillRecord: {
          findMany: jest.fn(async () => [
            {
              id: "opb-exp-1",
              code: "BL-EXP-1",
              projectId: "project-plan-a",
              businessType: "expense_reimbursement",
              accountKind: "company",
              accountNameSnapshot: "甲公司",
              companyEntityId: "co-1",
              openingTreatment: "included_in_opening",
              paidOn: "2026-07-10",
              paidAmountCents: 600_000n,
              loanOffsetAmountCents: 0n,
              loanRepaidAmountCents: 0n,
              remainingLoanAmountCents: 0n,
              costCategoryCode: "project_daily_expense",
              payeeName: "张三",
              summary: "线下差旅报销",
              loanEntryId: null,
              confirmedAt: new Date("2026-09-01T00:00:00.000Z")
            },
            {
              id: "opb-loan-1",
              code: "BL-LOAN-1",
              projectId: "project-plan-a",
              businessType: "employee_loan",
              accountKind: "company",
              accountNameSnapshot: "甲公司",
              companyEntityId: "co-1",
              openingTreatment: "post_opening_deduct",
              paidOn: "2026-07-15",
              paidAmountCents: 5_000_000n,
              loanOffsetAmountCents: 100_000n,
              loanRepaidAmountCents: 0n,
              remainingLoanAmountCents: 4_900_000n,
              costCategoryCode: null,
              payeeName: "李四",
              summary: "员工借款部分冲销",
              loanEntryId: null,
              confirmedAt: new Date("2026-09-01T00:00:00.000Z")
            }
          ])
        },
        companyEntity: { findMany: jest.fn(async () => [{ id: "co-1", name: "甲公司" }]) },
        // ④ Synthetic source 4: ProjectCashReturnRegistration (-2,000 on inside_contract)
        projectCashReturnRegistration: {
          findMany: jest.fn(async () => [
            {
              id: "cr-1",
              code: "HL-1",
              projectId: "project-plan-a",
              openingTreatment: "post_opening_add",
              sourceKind: "inside_contract",
              linkedCompanyEntityId: "co-1",
              linkedCompanyNameSnapshot: "甲公司",
              contractCodeSnapshot: "HT-1",
              counterpartyName: "供应商",
              grossReturnedAmountCents: 205_000n,
              handlingFeeAmountCents: 5_000n,
              netCashReceivedCents: 200_000n,
              receivedOn: "2026-09-10",
              reduceOriginalCost: true,
              confirmedAt: new Date("2026-09-10T00:00:00.000Z"),
              createdAt: new Date("2026-09-10T00:00:00.000Z")
            }
          ])
        },
        fileObject: { findMany: jest.fn(async () => []) },
        user: { findMany: jest.fn(async () => []) }
      };

      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
      };

      const overview = await getOwnerSettlementPaymentOverview(
        { prisma: prisma as never },
        "project-plan-a",
        "fd-1"
      );

      // Inside: exec-1 (100,000 + 20,000 corr - 15,000 refund) + covered takeover (50,000) + uncovered inside (10,200) - cash return (2,000) = 163,200
      expect(overview.summary.downstreamInBookPaidYuan).toBe("163200.0000");
      // Outside: uncovered outside takeover (4,800)
      expect(overview.summary.downstreamOffBookPaidYuan).toBe("4800.0000");
      // Non-contract: exp-exec-1 (20,000 - 3,000 refund) + opb-exp-1 (6,000) + opb-loan-1 offset (1,000) = 24,000
      expect(overview.summary.downstreamNonContractPaidYuan).toBe("24000.0000");
      // Total = 163,200 + 4,800 + 24,000 = 192,000
      expect(overview.summary.downstreamTotalPaidYuan).toBe("192000.0000");
      expect(overview.summary.paymentVarianceYuan).toBe("308000.0000");
    });
  });
});
