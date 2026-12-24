import { ForbiddenException } from "@nestjs/common";
import { ContractDiffService } from "./contract-diff.service";

describe("ContractDiffService", () => {
  it("computes structured commercial & financial diffs and milestone diffs across V1 -> V2 versions", async () => {
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          projectId: "proj-1",
          ownerUserId: "user-owner",
          contractTypeKey: "material_purchase",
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
            firstSubmittedAt: new Date("2026-10-01T00:00:00Z"),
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
            firstSubmittedAt: new Date("2026-12-01T00:00:00Z"),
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
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["contract_director"], projectRoleKeys: [] })
    };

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
          ownerUserId: "user-owner",
          contractTypeKey: "material_purchase",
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
            firstSubmittedAt: new Date("2026-10-01T00:00:00Z"),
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
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["chairman"], projectRoleKeys: [] })
    };

    const service = new ContractDiffService(prisma as never, visibility as never);
    const diff = await service.getContractDiff("user-1", "c-2");

    expect(diff.hasDiff).toBe(true);
    expect(diff.sourceKind).toBe("signed_change");
    expect(diff.amountDeltaPercent).toBe(10);
    expect(diff.signedChangeDiffs).toHaveLength(1);
    expect(diff.fieldDiffs.find((f) => f.key === "paymentTerms")?.changed).toBe(true);

    // Negative signed-change delta must format as "-¥100.00" (not "¥-100.00")
    prisma.contractSignedChange.findMany.mockResolvedValueOnce([
      {
        id: "sc-neg-1",
        sequenceNo: 2,
        status: "approved",
        summary: "线下补充核减 100 元",
        paymentAgreementText: "月结 75%",
        amountDeltaYuan: { toString: () => "-100.00" },
        precedingAmountYuan: { toString: () => "550000.00" },
        effectiveAmountYuan: { toString: () => "549900.00" },
        baseVersionId: "v-1",
        createdAt: new Date("2026-11-16T00:00:00Z")
      }
    ]);
    const negDiff = await service.getContractDiff("user-1", "c-2");
    const amountField = negDiff.fieldDiffs.find((f) => f.key === "amount");
    expect(amountField?.deltaText).toMatch(/^-¥100\.00/);
    expect(amountField?.deltaText).not.toContain("¥-");
  });

  it("rejects unauthorized project access and ordinary project members without full contract read RBAC", async () => {
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-secret",
          projectId: "proj-1",
          ownerUserId: "user-owner",
          contractTypeKey: "subcontract_labor",
          code: "HT-999",
          name: "保密合同",
          counterparty: "保密单位"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "v-1", versionNo: 1, status: "effective", firstSubmittedAt: new Date("2026-10-01T00:00:00Z") }
        ])
      },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-other"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: [], projectRoleKeys: ["employee"] })
    };
    const service = new ContractDiffService(prisma as never, visibility as never);

    // Cross-project denied
    await expect(service.getContractDiff("user-1", "c-secret")).rejects.toThrow(ForbiddenException);

    // Same-project ordinary employee denied
    visibility.visibleProjectIds.mockResolvedValue(["proj-1"]);
    await expect(service.getContractDiff("user-emp", "c-secret")).rejects.toThrow(ForbiddenException);

    // super_admin is isolated from business contract diffs
    visibility.effectiveRoleScopes.mockResolvedValue({ globalRoleKeys: ["super_admin"], projectRoleKeys: [] });
    await expect(service.getContractDiff("user-sa", "c-secret")).rejects.toThrow(ForbiddenException);
  });

  it("excludes other users' private unsubmitted draft versions from contract diffs and rejects direct draft targeting", async () => {
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-draft",
          projectId: "proj-1",
          ownerUserId: "user-owner",
          contractTypeKey: "material_purchase",
          code: "HT-2026-088",
          name: "钢筋合同",
          counterparty: "钢厂"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-1",
            versionNo: 1,
            changeType: "initial",
            status: "effective",
            firstSubmittedAt: new Date("2026-10-01T00:00:00Z"),
            amountCents: 100000000n,
            amountLimitType: "capped",
            baseVersionId: null,
            supersedesVersionId: null,
            changeReason: null,
            pricingNature: "fixed_total",
            taxMode: "single_rate",
            defaultTaxRatePercent: null,
            invoiceType: null,
            paymentAgreementText: "月结 80%",
            draftData: {},
            createdAt: new Date("2026-10-01T00:00:00Z")
          },
          {
            id: "v-2-private-draft",
            versionNo: 2,
            changeType: "supplemental",
            status: "draft",
            firstSubmittedAt: null,
            amountCents: 250000000n,
            amountLimitType: "capped",
            baseVersionId: "v-1",
            supersedesVersionId: "v-1",
            changeReason: "未提交的内部测算草稿",
            pricingNature: "fixed_total",
            taxMode: "single_rate",
            defaultTaxRatePercent: null,
            invoiceType: null,
            paymentAgreementText: "保密测算条款",
            draftData: {},
            createdAt: new Date("2026-12-05T00:00:00Z")
          }
        ])
      },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["finance_director"], projectRoleKeys: [] })
    };
    const service = new ContractDiffService(prisma as never, visibility as never);

    // Finance director cannot see unsubmitted private V2 draft in auto diff
    const diff = await service.getContractDiff("u-fin", "c-draft");
    expect(diff.hasDiff).toBe(false);
    expect(JSON.stringify(diff)).not.toContain("保密测算条款");
    expect(JSON.stringify(diff)).not.toContain("250000000");

    // Explicit query targeting the private draft throws 403
    await expect(
      service.getContractDiff("u-fin", "c-draft", { targetVersionId: "v-2-private-draft" })
    ).rejects.toThrow(ForbiddenException);
  });

  it("excludes rejected and voided signed supplemental changes so they cannot override main contract diffs", async () => {
    const baseVersion = {
      id: "v-1",
      versionNo: 1,
      changeType: "initial",
      status: "effective",
      firstSubmittedAt: new Date("2026-10-01T00:00:00Z"),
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
    };
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-sc",
          projectId: "proj-1",
          ownerUserId: "user-owner",
          contractTypeKey: "material_purchase",
          code: "HT-2026-099",
          name: "防水合同",
          counterparty: "防水公司"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([baseVersion])
      },
      contractSignedChange: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sc-rejected",
            sequenceNo: 1,
            status: "rejected",
            summary: "已驳回增项",
            paymentAgreementText: "不应生效条款",
            amountDeltaYuan: { toString: () => "100000.00" },
            precedingAmountYuan: { toString: () => "500000.00" },
            effectiveAmountYuan: { toString: () => "600000.00" },
            baseVersionId: "v-1",
            createdAt: new Date("2026-11-10T00:00:00Z")
          },
          {
            id: "sc-voided",
            sequenceNo: 2,
            status: "voided",
            summary: "已作废增项",
            paymentAgreementText: "已作废条款",
            amountDeltaYuan: { toString: () => "200000.00" },
            precedingAmountYuan: { toString: () => "500000.00" },
            effectiveAmountYuan: { toString: () => "700000.00" },
            baseVersionId: "v-1",
            createdAt: new Date("2026-11-12T00:00:00Z")
          }
        ])
      }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["chairman"], projectRoleKeys: [] })
    };
    const service = new ContractDiffService(prisma as never, visibility as never);

    const onlyInactive = await service.getContractDiff("user-1", "c-sc");
    expect(prisma.contractSignedChange.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { contractId: "c-sc", status: { notIn: ["rejected", "voided"] } }
      })
    );
    expect(onlyInactive.hasDiff).toBe(false);
    expect(onlyInactive.sourceKind).toBe("none");
    expect(onlyInactive.signedChangeDiffs).toEqual([]);

    prisma.contractSignedChange.findMany.mockResolvedValueOnce([
      {
        id: "sc-ok",
        sequenceNo: 1,
        status: "approved",
        summary: "生效增项 5 万",
        paymentAgreementText: "月结 75%",
        amountDeltaYuan: { toString: () => "50000.00" },
        precedingAmountYuan: { toString: () => "500000.00" },
        effectiveAmountYuan: { toString: () => "550000.00" },
        baseVersionId: "v-1",
        createdAt: new Date("2026-11-10T00:00:00Z")
      },
      {
        id: "sc-later-rejected",
        sequenceNo: 2,
        status: "rejected",
        summary: "后期被驳回 99 万",
        paymentAgreementText: "错误条款",
        amountDeltaYuan: { toString: () => "990000.00" },
        precedingAmountYuan: { toString: () => "550000.00" },
        effectiveAmountYuan: { toString: () => "1540000.00" },
        baseVersionId: "v-1",
        createdAt: new Date("2026-11-15T00:00:00Z")
      },
      {
        id: "sc-later-voided",
        sequenceNo: 3,
        status: "voided",
        summary: "后期被作废 88 万",
        paymentAgreementText: "作废条款",
        amountDeltaYuan: { toString: () => "880000.00" },
        precedingAmountYuan: { toString: () => "550000.00" },
        effectiveAmountYuan: { toString: () => "1430000.00" },
        baseVersionId: "v-1",
        createdAt: new Date("2026-11-18T00:00:00Z")
      }
    ]);
    const mixed = await service.getContractDiff("user-1", "c-sc");
    expect(mixed.hasDiff).toBe(true);
    expect(mixed.sourceKind).toBe("signed_change");
    expect(mixed.signedChangeDiffs).toHaveLength(1);
    expect(mixed.signedChangeDiffs[0].id).toBe("sc-ok");
    expect(mixed.changeReason).toBe("生效增项 5 万");
    expect(mixed.fieldDiffs.find((f) => f.key === "amount")?.after).toBe("¥550000.00");
  });

  it("translates framework, provisional_total, uncapped, multiple_rate, and invoiceType enums to Chinese", async () => {
    const prisma = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-enum",
          projectId: "proj-1",
          ownerUserId: "user-owner",
          contractTypeKey: "material_purchase",
          code: "HT-2026-100",
          name: "框架采购合同",
          counterparty: "钢厂"
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-1",
            versionNo: 1,
            changeType: "initial",
            status: "superseded",
            firstSubmittedAt: new Date("2026-10-01T00:00:00Z"),
            amountCents: 0n,
            amountLimitType: "uncapped",
            baseVersionId: null,
            supersedesVersionId: null,
            changeReason: null,
            pricingNature: "framework",
            taxMode: "multiple_rate",
            defaultTaxRatePercent: null,
            invoiceType: "vat_special",
            paymentAgreementText: "按实结算",
            draftData: {},
            createdAt: new Date("2026-10-01T00:00:00Z")
          },
          {
            id: "v-2",
            versionNo: 2,
            changeType: "supplemental",
            status: "in_approval",
            firstSubmittedAt: new Date("2026-12-01T00:00:00Z"),
            amountCents: 10000000n,
            amountLimitType: "capped",
            baseVersionId: "v-1",
            supersedesVersionId: "v-1",
            changeReason: "调整计价口径",
            pricingNature: "provisional_total",
            taxMode: "unknown_tax_mode",
            defaultTaxRatePercent: { toString: () => "9" },
            invoiceType: "vat_general",
            paymentAgreementText: "按暂定总价执行",
            draftData: {},
            createdAt: new Date("2026-12-01T00:00:00Z")
          }
        ])
      },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["contract_director"], projectRoleKeys: [] })
    };

    const diff = await new ContractDiffService(prisma as never, visibility as never).getContractDiff("user-1", "c-enum");
    const pricing = diff.fieldDiffs.find((f) => f.key === "pricing");
    const tax = diff.fieldDiffs.find((f) => f.key === "tax");
    expect(pricing?.before).toBe("框架合同 · 无固定总价（按实结算）");
    expect(pricing?.after).toBe("暂定总价 · 有固定总价上限");
    expect(tax?.before).toBe("多税率 · 未填税率 · 增值税专用发票");
    expect(tax?.after).toBe("其他税率模式 · 9% · 增值税普通发票");
  });
});
