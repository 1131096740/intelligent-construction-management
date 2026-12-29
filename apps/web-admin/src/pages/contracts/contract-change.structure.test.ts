import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const detail = readFileSync(new URL("./ContractDetailPage.vue", import.meta.url), "utf8");
const formalLedger = readFileSync(new URL("./components/FullContractLedgerPanel.vue", import.meta.url), "utf8");
const signedChanges = readFileSync(new URL("./SignedContractChanges.vue", import.meta.url), "utf8");

describe("contract change Web closure", () => {
  it("opens one signed supplement workflow from the formal ledger and effective contract", () => {
    expect(formalLedger).toContain(':route-context="{ signedChange: true }"');
    expect(detail).toContain('<SignedContractChanges');
    expect(detail).toContain(':version-id="contractDetail.contractVersionId"');
    expect(detail).not.toContain("createContractChangeDraftWithCapability");
    expect(signedChanges).toContain("补充/变更");
    expect(signedChanges).toContain("提交合同部主管复核");
  });

  it("uses server capabilities separately for submitting and reviewing the current supplement", () => {
    expect(signedChanges).toContain("fetchSignedContractChanges(versionId)");
    expect(signedChanges).toContain("details?.canSubmit");
    expect(signedChanges).toContain("detail.value?.canReview");
    expect(signedChanges).toContain("reviewSignedContractChange(row.baseVersionId, row.id,");
  });

  it("renders backend route/history and fails closed around change policy", () => {
    expect(detail).toContain("contractChangeVersions");
    expect(detail).toContain("approvalRouteLabel(version.approvalRoute)");
  });

  it("shows structured archive replacement facts only for the current pending effect", () => {
    expect(detail).toContain("normalizedChangeVersions.value[0]");
    expect(detail).toContain("action.key === \"confirm_archive\" && action.enabled");
    expect(detail).toContain("version?.archiveEffect?.status === \"pending\"");
    expect(detail).toContain("合同变更归档生效确认");
    expect(detail).toContain("历史结算和付款继续引用原合同版本，不会被改写");
    expect(detail).toContain("archiveEffectText(version)");
  });

  it("shows original, changed and current values without converting four decimal input to cents", () => {
    expect(signedChanges).toContain("原合同金额");
    expect(signedChanges).toContain("当前合同金额");
    expect(signedChanges).toContain("变更后金额");
    expect(signedChanges).toContain("normalizeBusinessAmount(delta.value.trim(), { allowNegative: true })");
    expect(signedChanges).toContain("signedChangeBalanceWarning(detail.value, delta.value)");
    expect(signedChanges).toContain("balanceWarning.message");
    expect(signedChanges).toContain("submitSignedContractChange(details.baseVersionId, {");
    expect(signedChanges).toContain("...(paymentAgreementText ? { paymentAgreementText } : {})");
  });
});
