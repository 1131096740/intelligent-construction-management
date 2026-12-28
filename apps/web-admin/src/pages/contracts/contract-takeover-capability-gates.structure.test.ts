import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(
  new URL("./ContractTakeoverPage.vue", import.meta.url),
  "utf8"
);
const api = readFileSync(
  new URL("../../api/contract-takeover.api.ts", import.meta.url),
  "utf8"
);
const coreApi = readFileSync(
  new URL("../../api/core-flow-read.api.ts", import.meta.url),
  "utf8"
);
const simpleApi = readFileSync(
  new URL("../../api/simple-contract-takeover.api.ts", import.meta.url),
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

  it("retains only updateSimpleTakeoverHistoricalInvoiced in contract-takeover.api (re-exported by core-flow-read.api) without exposing retired takeover wrappers", () => {
    expect(api).toContain("updateSimpleTakeoverHistoricalInvoiced");
    expect(api).not.toContain("fetchContractTakeoverProjectCapability");
    expect(coreApi).toContain('export * from "./contract-takeover.api"');
    expect(api).not.toContain("export function confirmContractTakeover(");
    expect(api).not.toContain("/contract-takeovers/${takeoverId}/confirmation");
    expect(coreApi).not.toContain("export function confirmContractTakeover(");
    expect(page).not.toContain("confirmContractTakeoverWithCapability");
    expect(page).not.toContain('"confirm_takeover"');
  });
});
