import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function read(relativePath: string) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

describe("business read-only page boundaries", () => {
  it("does not load or expose contract and settlement draft workspaces to ledger-only roles", () => {
    const contracts = read("./contracts/ContractListPage.vue");
    const settlements = read("./settlements/SettlementListPage.vue");

    expect(contracts).toContain('v-if="canManageContracts"');
    expect(contracts).toContain(
      '!canManageContracts.value && requested === "my_drafts"'
    );
    expect(contracts).not.toContain("loadMyDrafts");
    expect(settlements).toContain("if (canManageSettlements.value)");
    expect(settlements).toContain(
      '!canManageSettlements.value && requested === "my_drafts"'
    );
    expect(settlements).not.toContain("loadSettlementDrafts");
  });

  it("keeps historical takeover writes behind their original business permissions", () => {
    const source = read("./contracts/ContractTakeoverPage.vue");

    expect(source).toContain('canPerform("contract.create", auth.user?.roleKeys ?? [])');
    expect(source).toContain('v-if="canCreate"');
    expect(source).toContain('v-if="editable"');
    expect(source).toContain('v-else-if="canReview"');
    expect(source).toContain("canSubmitReview");
  });
});
