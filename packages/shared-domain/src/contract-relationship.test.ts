import { describe, expect, it } from "vitest";
import { downstreamContractRelationship, operatingContractRelationship } from "./contract-relationship";
describe("签约关系独立于付款主体", () => {
  it("不将缺少主体快照的旧默认值当作表内证据", () => {
    expect(downstreamContractRelationship({ signingSubjectType: "our_company" })).toBe("unclassified");
  });
  it("使用具体公司/施工企业的冻结身份", () => {
    expect(downstreamContractRelationship({ signingSubjectType: "our_company", companyEntityVersionId: "c1" })).toBe("inside");
    expect(downstreamContractRelationship({ signingSubjectType: "affiliate", affiliateAssignmentId: "a1", affiliateBusinessPartyVersionId: "a2" })).toBe("outside");
    expect(downstreamContractRelationship({
      signingSubjectType: "upward", companyEntityVersionId: "c1", affiliateAssignmentId: "a1", affiliateBusinessPartyVersionId: "a2"
    })).toBe("upward");
    expect(downstreamContractRelationship({ signingSubjectType: "upward", companyEntityVersionId: "c1" })).toBe("unclassified");
    expect(downstreamContractRelationship({
      signingSubjectType: "our_company",
      companyEntityIdSnapshot: "comp-1",
      companyEntityVersionId: "c1",
      draftData: {
        historicalTakeover: true,
        relationship: "upward",
        simpleTakeover: { entry: "simple_takeover" },
        historicalUpwardAuthority: { companyEntityId: "comp-1", companyEntityVersionId: "c1" }
      }
    })).toBe("upward");
    expect(downstreamContractRelationship({
      signingSubjectType: "our_company",
      draftData: {
        historicalTakeover: true,
        relationship: "upward",
        historicalUpwardAuthority: { companyEntityId: "comp-1", companyEntityVersionId: "c1" }
      }
    })).toBe("upward");
    expect(downstreamContractRelationship({
      signingSubjectType: "our_company",
      draftData: { historicalTakeover: true, relationship: "upward" }
    })).toBe("unclassified");
    expect(downstreamContractRelationship({
      signingSubjectType: "our_company",
      companyEntityVersionId: "c1",
      draftData: { historicalTakeover: true, relationship: "inside" }
    })).toBe("inside");
    expect(downstreamContractRelationship({
      signingSubjectType: "our_company",
      companyEntityVersionId: "c1",
      draftData: { historicalTakeover: true },
      takeoverRootDraftData: {
        historicalTakeover: true,
        relationship: "upward",
        historicalUpwardAuthority: { companyEntityId: "comp-1", companyEntityVersionId: "c1" }
      }
    })).toBe("upward");
    expect(downstreamContractRelationship(
      {
        signingSubjectType: "our_company",
        companyEntityVersionId: "c1",
        draftData: { historicalTakeover: true }
      },
      {
        historicalTakeover: true,
        relationship: "upward"
      }
    )).toBe("upward");
    expect(downstreamContractRelationship(
      {
        signingSubjectType: "our_company",
        draftData: { historicalTakeover: true }
      },
      {
        historicalTakeover: true,
        relationship: "upward",
        historicalUpwardAuthority: { companyEntityId: "comp-1", companyEntityVersionId: "c1" }
      }
    )).toBe("upward");
    expect(downstreamContractRelationship(
      {
        signingSubjectType: "our_company",
        draftData: { historicalTakeover: true }
      },
      {
        historicalTakeover: true,
        relationship: "upward"
      }
    )).toBe("unclassified");
  });
  it("施工企业代付表内合同不改变分类", () => {
    expect(operatingContractRelationship("payment_execution", { signingSubjectType: "our_company", companyEntityVersionId: "c1", actualPayerType: "affiliate" })).toBe("inside");
  });
  it("对上与业主关系明确区分", () => {
    expect(operatingContractRelationship("project_affiliate_settlement_fact", { affiliateCompanyContractId: "up" })).toBe("upward");
    expect(operatingContractRelationship("project_upstream_fund_fact", { factType: "affiliate_remittance_to_company" })).toBe("upward");
    expect(operatingContractRelationship("project_upstream_settlement", {})).toBe("owner");
    expect(operatingContractRelationship("project_upstream_fund_fact", { factType: "owner_payment_to_affiliate" })).toBe("owner");
    expect(operatingContractRelationship("project_upstream_fund_fact", { factType: "owner_payment_to_company" })).toBe("owner");
    expect(operatingContractRelationship("project_upstream_fund_fact", { factType: "owner_payment_to_company", companyEntityId: "co-gc-1" })).toBe("owner");
  });
  it("付款缺少签约快照时不按实际付款人推测", () => {
    expect(operatingContractRelationship("payment_execution", { actualPayerType: "our_company" })).toBe("unclassified");
  });
  it("冲减继承原始合同分类，空施工企业对象和未知来源不能冒充已核对", () => {
    expect(operatingContractRelationship("settlement", { authority: "contract_takeover_append_only_correction", originalSnapshot: { sourceType: "settlement", sourceSnapshot: { signingSubjectType: "our_company", companyEntityVersionId: "c1" } } })).toBe("inside");
    expect(operatingContractRelationship("settlement", { signingSubjectType: "affiliate", affiliate: {} })).toBe("unclassified");
    expect(operatingContractRelationship("unknown_source", {})).toBe("unclassified");
  expect(operatingContractRelationship("signed_contract_settlement", { relationship: "upward" })).toBe("upward");
  expect(operatingContractRelationship("signed_contract_settlement", { relationship: "outside" })).toBe("outside");
  expect(operatingContractRelationship("signed_contract_settlement", { relationship: "inside" })).toBe("inside");
  });

  it("将历史费用批次与历史费用更正归入非合同业务而非待确认分类", () => {
    expect(operatingContractRelationship("history_expense_batch", {})).toBe("non_contract");
    expect(operatingContractRelationship("history_expense_correction", {})).toBe("non_contract");
    expect(
      operatingContractRelationship("history_expense_batch", {
        fact: { paymentStatus: "paid", paidAmountCents: "30000" }
      })
    ).toBe("non_contract");
  });

});
