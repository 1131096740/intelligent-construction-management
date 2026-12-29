import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(
  new URL("./ContractTakeoverPage.vue", import.meta.url),
  "utf8"
);
const simpleApi = readFileSync(
  new URL("../../api/simple-contract-takeover.api.ts", import.meta.url),
  "utf8"
);

describe("ContractTakeoverPage tax facts loop closure", () => {
  it("surfaces frozen tax facts and read-only revision history on confirmed takeovers without 409 dead-ends", () => {
    expect(page).toContain('title="历史合同税务资料与修订留痕"');
    expect(page).toContain("loadTakeoverTaxFacts(");
    expect(page).toContain("fetchSimpleTakeoverTaxFactRevisions(");
    expect(simpleApi).toContain("/contract-takeovers/simple/${enc(takeoverId)}/tax-fact-revisions");
    expect(page).toContain("当前发票类型");
    expect(page).toContain("计税方式 / 税率");
    expect(page).toContain("重新读取");
    expect(page).toContain("如需调整已归档历史合同的发票类型或税率，请前往合同详情页发起变更或补充协议。");
    expect(page).not.toContain("409");
    expect(page).toContain("打开合同详情");
  });

  it("does not invoke retired legacy contract-tax-facts write wrappers directly", () => {
    expect(page).not.toContain("contract-tax-facts.api");
    expect(page).not.toContain("createContractTaxFactRevision");
    expect(page).not.toContain("confirmContractTaxFactRevision");
  });
});
