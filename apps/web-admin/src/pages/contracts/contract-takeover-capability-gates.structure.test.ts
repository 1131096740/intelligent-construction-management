import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(
  new URL("./ContractTakeoverPage.vue", import.meta.url),
  "utf8"
);
const api = readFileSync(
  new URL("../../api/core-flow-read.api.ts", import.meta.url),
  "utf8"
);
const simpleApi = readFileSync(
  new URL("../../api/simple-contract-takeover.api.ts", import.meta.url),
  "utf8"
);
const taxPanel = readFileSync(
  new URL("./components/ContractTaxFactReviewPanel.vue", import.meta.url),
  "utf8"
);

describe("historical takeover capability gates", () => {
  it("guards creation, editing, submission, and contract-director review actions on the two-step page", () => {
    expect(page).toContain('canPerform("contract.create", auth.user?.roleKeys ?? [])');
    expect(page).toContain('v-if="canCreate"');
    expect(page).toContain('v-if="editable"');
    expect(page).toContain('v-else-if="canReview"');
    expect(page).toContain("canSubmitReview");
    expect(simpleApi).toContain("/contract-takeovers/simple");
  });

  it("keeps legacy project capability helpers in core-flow-read.api without exposing legacy whole confirmation", () => {
    expect(api).toContain("fetchContractTakeoverProjectCapability");
    expect(api).toContain("/contract-takeovers/capability");
    expect(api).not.toContain("export function confirmContractTakeover(");
    expect(api).not.toContain("/contract-takeovers/${takeoverId}/confirmation");
    expect(page).not.toContain("confirmContractTakeoverWithCapability");
    expect(page).not.toContain('"confirm_takeover"');
  });

  it.each([
    ["create_tax_fact_revision", "createContractTaxFactRevisionWithCapability"],
    ["update_tax_fact_revision", "updateContractTaxFactRevisionWithCapability"],
    [
      "submit_tax_fact_finance_review",
      "submitContractTaxFactRevisionForFinanceReviewWithCapability"
    ],
    ["review_tax_fact_by_finance", "reviewContractTaxFactRevisionByFinanceWithCapability"],
    ["confirm_tax_fact_by_contract", "confirmContractTaxFactRevisionWithCapability"],
    ["abandon_tax_fact_revision", "abandonContractTaxFactRevisionWithCapability"],
    ["upload_takeover_file", "uploadContractTaxFactEvidenceFileWithCapability"]
  ])("rechecks the fresh %s tax-fact action before mutation", (action, helper) => {
    expect(taxPanel).toContain(`async function ${helper}(`);
    expect(taxPanel).toContain("capability.projectId === projectId");
    expect(taxPanel).toContain(`"${action}"`);
  });
});
