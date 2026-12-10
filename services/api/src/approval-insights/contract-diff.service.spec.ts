import { ForbiddenException } from "@nestjs/common";
import { ContractDiffService } from "./contract-diff.service";

describe("ContractDiffService", () => {
  it("computes structured commercial & financial diffs and milestone diffs across V1 -> V2 versions", async () => {
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          projectId: "proj-1",
          code: "HT-2026-018",
          name: "钢筋采购合同",
          counterparty: "云南钢铁有限公司"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-1",
            versionNo: 1,
            changeType: "initial",
            status: "superseded",
            amountCents: 100000000n,
            amountLimitType: "capped",
            baseVersionId: null,
            supersedesVersionId: null,
            changeReason: null,
            pricingNature: "fixed_total",
            taxMode: "single_rate",
            defaultTaxRatePercent: { toString: () => "13" },
            invoiceType: "增值税专用发票",
            paymentAgreementText: "验收合格后付至 80%，质保金 5%",
            draftData: { simpleForm: { partyBBankAccount: "62220001" } },
            createdAt: new Date("2026-10-01T00:00:00Z")
          },
          {
            id: "v-2",
            versionNo: 2,
            changeType: "supplemental",
            status: "in_approval",
            amountCents: 120000000n,
            amountLimitType: "capped",
            baseVersionId: "v-1",
            supersedesVersionId: "v-1",
            changeReason: "增加地下室钢筋工程量",
            pricingNature: "fixed_total",
            taxMode: "single_rate",
            defaultTaxRatePercent: { toString: () => "9" },
            invoiceType: "增值税专用发票",
            paymentAgreementText: "验收合格后付至 85%，质保金 3%",
            draftData: { simpleForm: { partyBBankAccount: "62229999" } },
            createdAt: new Date("2026-12-01T00:00:00Z")
          }
        ])
      },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pt-2", contractVersionId: "v-2", originalText: "" },
          { id: "pt-1", contractVersionId: "v-1", originalText: "" }
        ])
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsVersionId: "pt-1",
            name: "进度款",
            ratioBps: 8000,
            fixedAmountCents: null,
            triggerEvent: "月度验收",
            dueDays: 30,
            requiresInvoice: true,
            originalText: ""
          },
          {
            paymentTermsVersionId: "pt-2",
            name: "进度款",
            ratioBps: 8500,
            fixedAmountCents: null,
            triggerEvent: "月度验收",
            dueDays: 30,
            requiresInvoice: true,
            originalText: ""
          },
          {
            paymentTermsVersionId: "pt-2",
            name: "补充备料款",
            ratioBps: 1000,
            fixedAmountCents: null,
            triggerEvent: "补充协议生效",
            dueDays: 7,
            requiresInvoice: false,
            originalText: ""
          }
        ])
      }
    };
    const visibility = { visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]) };

    const service = new ContractDiffService(prisma as never, visibility as never);
    const diff = await service.getContractDiff("user-1", "c-1");

    expect(diff.hasDiff).toBe(true);
    expect(diff.sourceKind).toBe("version");
    expect(diff.amountDeltaCents).toBe("20000000");
    expect(diff.amountDeltaPercent).toBe(20);
    expect(diff.fieldDiffs.find((f) => f.key === "amount")).toMatchObject({
      changed: true,
      deltaText: "+¥200,000.00 (+20.00%)"
    });
    expect(diff.fieldDiffs.find((f) => f.key === "tax")?.changed).toBe(true);
    expect(diff.fieldDiffs.find((f) => f.key === "bank")?.changed).toBe(true);
    expect(diff.milestoneDiffs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stageName: "进度款", status: "changed" }),
        expect.objectContaining({ stageName: "补充备料款", status: "added" })
      ])
    );
  });

  it("returns signed_change diff when only one version exists with offline signed supplemental changes", async () => {
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-2",
          projectId: "proj-1",
          code: "HT-2026-019",
          name: "混凝土合同",
          counterparty: "商混站"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-1",
            versionNo: 1,
            changeType: "initial",
            status: "effective",
            amountCents: 50000000n,
            amountLimitType: "capped",
            baseVersionId: null,
            supersedesVersionId: null,
            changeReason: null,
            pricingNature: "fixed_total",
            taxMode: "single_rate",
            defaultTaxRatePercent: null,
            invoiceType: null,
            paymentAgreementText: "月结 70%",
            draftData: {},
            createdAt: new Date("2026-10-01T00:00:00Z")
          }
        ])
      },
      contractSignedChange: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sc-1",
            sequenceNo: 1,
            status: "approved",
            summary: "线下补充增项 5 万",
            paymentAgreementText: "月结 75%",
            amountDeltaYuan: { toString: () => "50000.00" },
            precedingAmountYuan: { toString: () => "500000.00" },
            effectiveAmountYuan: { toString: () => "550000.00" },
            baseVersionId: "v-1",
            createdAt: new Date("2026-11-15T00:00:00Z")
          }
        ])
      }
    };
    const visibility = { visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]) };

    const service = new ContractDiffService(prisma as never, visibility as never);
    const diff = await service.getContractDiff("user-1", "c-2");

    expect(diff.hasDiff).toBe(true);
    expect(diff.sourceKind).toBe("signed_change");
    expect(diff.amountDeltaPercent).toBe(10);
    expect(diff.signedChangeDiffs).toHaveLength(1);
    expect(diff.fieldDiffs.find((f) => f.key === "paymentTerms")?.changed).toBe(true);
  });

  it("rejects unauthorized project access with 403 Forbidden", async () => {
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-secret",
          projectId: "proj-secret",
          code: "HT-999",
          name: "保密合同",
          counterparty: "保密单位"
        })
      }
    };
    const visibility = { visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]) };
    const service = new ContractDiffService(prisma as never, visibility as never);

    await expect(service.getContractDiff("user-1", "c-secret")).rejects.toThrow(ForbiddenException);
  });
});
