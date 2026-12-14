import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { FundAccountAdvanceService } from "./fund-account-advance.service";
import { FundPrincipalReturnService } from "./fund-principal-return.service";
import { PrincipalRepaymentBackfillService } from "./principal-repayment-backfill.service";

const D = (v: string) => new Prisma.Decimal(v);

describe("PrincipalRepaymentBackfillService & Rolling Ledger Integration", () => {
  const makeRoleLookup = (roleKeys: string[]) => ({
    user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
    userPosition: {
      findMany: jest.fn(async () =>
        roleKeys.map((roleKey, idx) => ({ positionId: `pos-${idx}-${roleKey}` }))
      )
    },
    position: {
      findMany: jest.fn(async () =>
        roleKeys.map((roleKey, idx) => ({ id: `pos-${idx}-${roleKey}`, key: roleKey }))
      )
    }
  });

  describe("PrincipalRepaymentBackfillService unit behavior", () => {
    it("computes contributorPreview before/after rolling impact and rejects malformed keys", async () => {
      const tx = {
        ...makeRoleLookup(["finance_accountant"]),
        registeredFundAdvanceReceipt: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "adv-1",
              code: "DZJK-20261201-001",
              openingTreatment: "included_in_opening",
              contributorKind: "person",
              contributorKey: "person:张三",
              contributorId: "rand-1",
              contributorNameSnapshot: "张三",
              projectId: "proj-1",
              amountYuan: D("1000.0000"),
              historicalRepaidYuan: D("0.0000"),
              receivedOn: "2026-12-01",
              createdAt: new Date("2026-12-01T00:00:00Z"),
              project: { id: "proj-1", name: "一标段" },
              account: { kind: "public_cash", scopeKey: "public_cash", company: null }
            },
            {
              id: "adv-2",
              code: "DZJK-20261205-001",
              openingTreatment: "included_in_opening",
              contributorKind: "person",
              contributorKey: "person:张三",
              contributorId: "rand-2",
              contributorNameSnapshot: "张三",
              projectId: "proj-2",
              amountYuan: D("500.0000"),
              historicalRepaidYuan: D("0.0000"),
              receivedOn: "2026-12-05",
              createdAt: new Date("2026-12-05T00:00:00Z"),
              project: { id: "proj-2", name: "二标段" },
              account: { kind: "public_cash", scopeKey: "public_cash", company: null }
            }
          ])
        },
        registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
        principalRepaymentBackfillRecord: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "bf-old",
              code: "HKBL-20261203-001",
              status: "confirmed",
              revision: 1,
              contributorKey: "person:张三",
              contributorKind: "person",
              contributorId: null,
              contributorNameSnapshot: "张三",
              amountYuan: D("300.0000"),
              paidOn: "2026-12-03",
              paymentChannel: "external_channel",
              openingTreatment: "included_in_opening",
              accountNameSnapshot: null,
              externalChannelLabel: "老板网银",
              thirdPartyPayeeEnabled: false,
              actualPayeeName: null,
              thirdPartyPayeeBasis: null,
              createdAt: new Date("2026-12-03T00:00:00Z"),
              confirmedAt: new Date("2026-12-03T01:00:00Z")
            }
          ])
        },
        registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
      };
      const service = new PrincipalRepaymentBackfillService(
        prisma as never,
        {} as never,
        {} as never
      );

      await expect(
        service.contributorPreview("u-acc", { contributorKey: "unknown:张三" })
      ).rejects.toThrow(BadRequestException);

      const previewRes = await service.contributorPreview("u-acc", {
        contributorKey: "person:张三",
        amountYuan: "1400"
      });
      expect(previewRes.ledger.summary).toMatchObject({
        contributorKey: "person:张三",
        totalPrincipalYuan: "1500.0000",
        totalBackfillRepaidYuan: "300.0000",
        netRemainingPrincipalYuan: "1200.0000"
      });
      expect(previewRes.preview).toMatchObject({
        proposedAmountYuan: "1400.0000",
        newlyAllocatedYuan: "1200.0000",
        newlyExcessYuan: "200.0000"
      });
      expect(previewRes.preview?.after.netRemainingPrincipalYuan).toBe("0.0000");
      expect(previewRes.preview?.after.excessRepaidYuan).toBe("200.0000");
    });

    it("enforces finance_director only confirm/return and forbids accountant mutations", async () => {
      const txStaff = {
        ...makeRoleLookup(["finance_staff"]),
        principalRepaymentBackfillRecord: {
          findUnique: jest.fn().mockResolvedValue({ id: "bf-1", contributorKey: "person:张三", accountId: null }),
          findMany: jest.fn().mockResolvedValue([])
        },
        $queryRaw: jest.fn().mockResolvedValue([])
      };
      const prismaStaff = {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(txStaff))
      };
      const staffService = new PrincipalRepaymentBackfillService(
        prismaStaff as never,
        {} as never,
        {} as never
      );
      await expect(
        staffService.confirm("u-staff", "bf-1", {
          expectedRevision: 1,
          reviewNote: "批准"
        })
      ).rejects.toThrow(ForbiddenException);
      await expect(
        staffService.returnRecord("u-staff", "bf-1", {
          expectedRevision: 1,
          returnReason: "退回"
        })
      ).rejects.toThrow(ForbiddenException);

      const txAcc = {
        ...makeRoleLookup(["finance_accountant"])
      };
      const accService = new PrincipalRepaymentBackfillService(
        { $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(txAcc)) } as never,
        {} as never,
        {} as never
      );
      await expect(accService.options("u-acc")).rejects.toThrow(ForbiddenException);
    });

    it("rejects resubmit openingTreatment change & allows keeping existing evidenceFileId without self-collision", async () => {
      const baseExisting = {
        id: "bf-ret-1",
        code: "HKBL-20261209-001",
        status: "returned",
        revision: 1,
        contributorKey: "person:李四",
        contributorKind: "person",
        contributorId: null,
        contributorNameSnapshot: "李四",
        amountYuan: D("500.0000"),
        paidOn: "2026-12-04",
        paymentChannel: "company",
        openingTreatment: "included_in_opening",
        anchorAsOfDate: "2026-12-07",
        accountId: "acc-co",
        scopeKey: "company:co-1",
        accountNameSnapshot: "甲公司",
        companyEntityId: "co-1",
        externalChannelLabel: null,
        thirdPartyPayeeEnabled: false,
        actualPayeeName: null,
        thirdPartyPayeeBasis: null,
        evidenceReference: "回单",
        evidenceFileId: "file-keep-1",
        createdByUserId: "u-staff"
      };

      const tx = {
        ...makeRoleLookup(["finance_staff"]),
        principalRepaymentBackfillRecord: {
          findUnique: jest.fn().mockResolvedValue(baseExisting),
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            ...baseExisting,
            revision: 2,
            status: "pending_review",
            account: {
              id: "acc-co",
              scopeKey: "company:co-1",
              kind: "company",
              companyEntityId: "co-1",
              company: { name: "甲公司" },
              publicCashCustody: null
            },
            companyEntity: { id: "co-1", name: "甲公司" },
            evidenceFile: {
              id: "file-keep-1",
              originalName: "receipt.png",
              mimeType: "image/png",
              sizeBytes: 120
            },
            registration: null,
            reversalRegistration: null,
            sourceAllocations: [],
            createdBy: { id: "u-staff", name: "出纳" },
            confirmedBy: null,
            returnedBy: null,
            cancelledBy: null,
            reversedBy: null,
            createdAt: new Date("2026-12-09T00:00:00Z"),
            confirmedAt: null,
            returnedAt: null,
            cancelledAt: null,
            reversedAt: null
          }),
          update: jest.fn().mockResolvedValue({}),
          findMany: jest.fn().mockResolvedValue([]),
          findFirst: jest.fn().mockResolvedValue(null)
        },
        registeredFundAccount: {
          findUnique: jest.fn().mockResolvedValue({
            id: "acc-co",
            scopeKey: "company:co-1",
            kind: "company",
            companyEntityId: "co-1",
            company: { id: "co-1", isActive: true, name: "甲公司" },
            publicCashCustody: null
          }),
          findMany: jest.fn().mockResolvedValue([])
        },
        fundAccountBalanceRegistration: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "reg-1",
              version: 1,
              kind: "opening",
              status: "confirmed",
              asOfDate: "2026-12-07",
              balanceYuan: D("5000.0000"),
              sources: []
            }
          ])
        },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({
            id: "file-keep-1",
            storageStatus: "active",
            purgeReceiptId: null,
            supersedesFileObjectId: null
          })
        },
        projectCashReturnRegistration: { findFirst: jest.fn().mockResolvedValue(null) },
        registeredFundAdvanceReceipt: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
        nonOperatingIncomeRegistration: { findFirst: jest.fn().mockResolvedValue(null) },
        offlinePaidBackfillRecord: { findFirst: jest.fn().mockResolvedValue(null) },
        registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockResolvedValue([]),
        $executeRaw: jest.fn().mockResolvedValue(1)
      };

      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
      };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const service = new PrincipalRepaymentBackfillService(
        prisma as never,
        {} as never,
        audit as never
      );

      // Trying to switch openingTreatment on resubmit is rejected cleanly
      await expect(
        service.resubmit("u-staff", "bf-ret-1", {
          expectedRevision: 1,
          contributorKind: "person",
          contributorName: "李四",
          amountYuan: "500.00",
          paidOn: "2026-12-08",
          paymentChannel: "company",
          openingTreatment: "post_opening_deduct",
          scopeKey: "company:co-1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "b-1", amountYuan: "500.00" }],
          thirdPartyPayeeEnabled: false,
          evidenceReference: "回单改口径",
          evidenceFileId: "file-keep-1"
        })
      ).rejects.toThrow(BadRequestException);

      // Resubmit keeping existing evidenceFileId succeeds without self-collision
      const ok = await service.resubmit("u-staff", "bf-ret-1", {
        expectedRevision: 1,
        contributorKind: "person",
        contributorName: "李四",
        amountYuan: "450.00",
        paidOn: "2026-12-05",
        paymentChannel: "company",
        openingTreatment: "included_in_opening",
        scopeKey: "company:co-1",
        thirdPartyPayeeEnabled: false,
        evidenceReference: "修改金额重提",
        evidenceFileId: "file-keep-1"
      });
      expect(ok.status).toBe("pending_review");
      expect(ok.revision).toBe(2);
      expect(tx.principalRepaymentBackfillRecord.update).toHaveBeenCalled();
    });
  });

  describe("FundAccountAdvanceService rolling ledger updates", () => {
    it("rejects unknown contributor on included_in_opening advance and rejects legacy historicalRepaid fields", async () => {
      const tx = { ...makeRoleLookup(["finance_director"]) };
      const service = new FundAccountAdvanceService(
        { $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx)) } as never,
        {} as never,
        {} as never
      );

      await expect(
        Promise.resolve().then(() =>
          service.register("u-fd", {
            scopeKey: "company:co-1",
            openingTreatment: "included_in_opening",
            idempotencyKey: "k-unknown",
            contributorKind: "unknown",
            amountYuan: "500.00",
            receivedOn: "2026-12-01",
            evidenceReference: "历史垫资"
          })
        )
      ).rejects.toThrow(BadRequestException);

      await expect(
        Promise.resolve().then(() =>
          service.register("u-fd", {
            scopeKey: "company:co-1",
            openingTreatment: "included_in_opening",
            idempotencyKey: "k-legacy-repaid",
            contributorKind: "person",
            contributorName: "张三",
            amountYuan: "500.00",
            receivedOn: "2026-12-01",
            evidenceReference: "旧已还传参禁入",
            historicalRepaymentStatus: "partial",
            historicalRepaidYuan: "100.00"
          } as never)
        )
      ).rejects.toThrow(BadRequestException);
    });

    it("returns deduplicated person/other existingContributors suggestions in contributorOptions", async () => {
      const tx = {
        ...makeRoleLookup(["finance_staff"]),
        companyEntity: { findMany: jest.fn().mockResolvedValue([]) },
        businessParty: { findMany: jest.fn().mockResolvedValue([]) },
        project: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]) },
        registeredFundAdvanceReceipt: {
          findMany: jest.fn().mockResolvedValue([
            {
              contributorKind: "person",
              contributorKey: "person:张 小龙",
              contributorNameSnapshot: "张  小龙"
            },
            {
              contributorKind: "person",
              contributorKey: "person:张 小龙",
              contributorNameSnapshot: "张\u3000小龙"
            }
          ])
        },
        principalRepaymentBackfillRecord: {
          findMany: jest.fn().mockResolvedValue([
            {
              contributorKind: "other",
              contributorKey: "other:云南合作商",
              contributorNameSnapshot: "云南合作商"
            }
          ])
        }
      };

      const service = new FundAccountAdvanceService(
        { $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx)) } as never,
        {} as never,
        {} as never
      );
      const options = await service.contributorOptions("u-staff");
      expect(options.existingContributors).toEqual([
        {
          contributorKind: "other",
          contributorKey: "other:云南合作商",
          contributorName: "云南合作商"
        },
        {
          contributorKind: "person",
          contributorKey: "person:张 小龙",
          contributorName: "张 小龙"
        }
      ]);
    });
  });

  describe("FundPrincipalReturnService rolling apply guard", () => {
    it("blocks apply() when contributor backfill offset leaves insufficient remaining principal", async () => {
      const tx = {
        ...makeRoleLookup(["comprehensive_director"]),
        registeredFundAdvanceReceipt: {
          findUnique: jest.fn().mockResolvedValue({
            id: "adv-1",
            code: "DZJK-20261201-001",
            status: "confirmed",
            reversedAt: null,
            historicalRepaymentStatus: "unrepaid",
            historicalRepaidYuan: D("0.0000"),
            openingTreatment: "included_in_opening",
            contributorKind: "person",
            contributorKey: "person:张三",
            contributorId: "bp-1",
            contributorNameSnapshot: "张三",
            projectId: "proj-1",
            amountYuan: D("1000.0000"),
            companyOwned: null
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "adv-1",
              code: "DZJK-20261201-001",
              openingTreatment: "included_in_opening",
              contributorKind: "person",
              contributorKey: "person:张三",
              contributorId: "bp-1",
              contributorNameSnapshot: "张三",
              projectId: "proj-1",
              amountYuan: D("1000.0000"),
              historicalRepaidYuan: D("0.0000"),
              receivedOn: "2026-12-01",
              createdAt: new Date("2026-12-01T00:00:00Z"),
              project: { id: "proj-1", name: "一标段" },
              account: { kind: "public_cash", scopeKey: "public_cash", company: null }
            }
          ])
        },
        registeredPaymentProjectAdvance: { findMany: jest.fn().mockResolvedValue([]) },
        principalRepaymentBackfillRecord: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "bf-1",
              code: "HKBL-20261202-001",
              status: "confirmed",
              revision: 1,
              contributorKey: "person:张三",
              contributorKind: "person",
              contributorId: null,
              contributorNameSnapshot: "张三",
              amountYuan: D("700.0000"),
              paidOn: "2026-12-02",
              paymentChannel: "external_channel",
              openingTreatment: "included_in_opening",
              accountNameSnapshot: null,
              externalChannelLabel: "体外还款",
              thirdPartyPayeeEnabled: false,
              actualPayeeName: null,
              thirdPartyPayeeBasis: null,
              createdAt: new Date("2026-12-02T00:00:00Z"),
              confirmedAt: new Date("2026-12-02T00:00:00Z")
            }
          ])
        },
        registeredPrincipalReturnApplication: { findMany: jest.fn().mockResolvedValue([]) },
        registeredPrincipalReturnCommand: { findUnique: jest.fn().mockResolvedValue(null) },
        $executeRaw: jest.fn().mockResolvedValue(1),
        $queryRaw: jest.fn().mockResolvedValue([{ id: "adv-1" }])
      };

      const service = new FundPrincipalReturnService(
        { $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx)) } as never,
        {} as never,
        {} as never
      );

      // Total effective 1000 - backfill 700 = 300 available; asking 400 must fail!
      await expect(
        service.apply("u-cd", {
          idempotencyKey: "pr-apply-cap-1",
          sourceKind: "advance_receipt",
          sourceId: "adv-1",
          amountYuan: "400.00",
          reason: "超出滚动扣减余款"
        })
      ).rejects.toThrow(ConflictException);
    });
  });
});
