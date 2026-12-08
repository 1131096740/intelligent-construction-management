import { describe, expect, it } from "vitest";
import type { FundAccount } from "../api/fund-account.api";
import {
  eligibleOperationalFundingSources,
  operationalFundingSourceLabel
} from "./registered-operational-funding";

function makeAccount(overrides: Partial<FundAccount>): FundAccount {
  return {
    scopeKey: "company:co-a",
    name: "云南署舜建筑有限公司",
    kind: "company",
    active: true,
    companyEntityId: "co-a",
    balanceYuan: "4132.7800",
    currentRegistrationId: "reg-1",
    asOfDate: "2026-12-07",
    custodianLabel: "财务",
    sources: [],
    projectBalances: [],
    history: [],
    canRegisterOpening: false,
    canRegisterBalance: false,
    canRequestCorrection: false,
    canReview: false,
    ...overrides
  };
}

describe("registered-operational-funding", () => {
  it("allows same-company pending and company_daily pool sources while blocking other-project sources", () => {
    const account = makeAccount({
      sources: [
        { id: "src-pending", amountYuan: "4132.7800", sourceStatus: "pending", sourceName: null, projectStatus: "pending", projectId: null },
        { id: "src-daily", amountYuan: "500.0000", sourceStatus: "known", sourceName: "公司自有资金", projectStatus: "company_daily", projectId: null },
        { id: "src-same-project", amountYuan: "800.0000", sourceStatus: "known", sourceName: "甲方进度款", projectStatus: "project", projectId: "proj-1" },
        { id: "src-other-project", amountYuan: "900.0000", sourceStatus: "known", sourceName: "二标段专款", projectStatus: "project", projectId: "proj-2" },
        { id: "src-zero", amountYuan: "0.0000", sourceStatus: "pending", sourceName: null, projectStatus: "pending", projectId: null },
        { id: "src-unallocated", amountYuan: "100.0000", sourceStatus: "pending", sourceName: null, projectStatus: "pending", projectId: null, pendingAllocation: true }
      ]
    });

    const eligible = eligibleOperationalFundingSources(account, {
      projectId: "proj-1",
      originalDebtorCompanyId: "co-a"
    });

    expect(eligible.map(source => source.id)).toEqual([
      "src-pending",
      "src-daily",
      "src-same-project"
    ]);
  });

  it("keeps cross-company proxy payments strictly limited to same-project known sources or proven company-owned principal", () => {
    const proxyAccount = makeAccount({
      scopeKey: "company:co-b",
      name: "云南雄程商贸有限公司",
      companyEntityId: "co-b",
      sources: [
        { id: "src-pending", amountYuan: "1000.0000", sourceStatus: "pending", sourceName: null, projectStatus: "pending", projectId: null },
        { id: "src-daily", amountYuan: "1000.0000", sourceStatus: "known", sourceName: "乙公司日常", projectStatus: "company_daily", projectId: null },
        { id: "src-owned", amountYuan: "1000.0000", sourceStatus: "known", sourceName: "乙公司自有本金", projectStatus: "pending", projectId: null, isCompanyOwnedUnadvanced: true },
        { id: "src-same-project", amountYuan: "500.0000", sourceStatus: "known", sourceName: "乙公司一标段回款", projectStatus: "project", projectId: "proj-1" },
        { id: "src-same-project-unknown", amountYuan: "500.0000", sourceStatus: "pending", sourceName: null, projectStatus: "project", projectId: "proj-1" }
      ]
    });

    const eligible = eligibleOperationalFundingSources(proxyAccount, {
      projectId: "proj-1",
      originalDebtorCompanyId: "co-a"
    });

    expect(eligible.map(source => source.id)).toEqual([
      "src-owned",
      "src-same-project"
    ]);
  });

  it("formats readable labels for basic-account pool and company-daily sources", () => {
    expect(operationalFundingSourceLabel({
      sourceName: null,
      sourceStatus: "pending",
      projectStatus: "pending"
    })).toBe("基本户滚存/待核对余额");

    expect(operationalFundingSourceLabel({
      sourceName: "公司自有资金",
      sourceStatus: "known",
      projectStatus: "company_daily"
    })).toBe("公司自有资金（公司日常）");

    expect(operationalFundingSourceLabel({
      sourceName: "基本户期初滚存",
      sourceStatus: "known",
      projectStatus: "pending"
    })).toBe("基本户期初滚存（基本户滚存）");
  });
});
