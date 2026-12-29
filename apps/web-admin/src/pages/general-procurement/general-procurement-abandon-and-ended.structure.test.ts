import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workbench = readFileSync(new URL("./GeneralProcurementWorkbenchPage.vue", import.meta.url), "utf8");
const detail = readFileSync(new URL("./GeneralProcurementDetailPage.vue", import.meta.url), "utf8");
const api = readFileSync(new URL("../../api/general-procurement.api.ts", import.meta.url), "utf8");

describe("general procurement returned abandonment and ended ledger view", () => {
  it("exposes capability-checked abandonment API wrapper and detail dialog", () => {
    expect(api).toContain("export const abandonProcurement =");
    expect(api).toContain('"canAbandon"');
    expect(detail).toContain("async function abandonProcurementWithCapability(");
    expect(detail).toContain("放弃综合采购申请（移出主台账）");
    expect(detail).toContain("v-if=\"detail.canAbandon\"");
  });

  it("exposes ended quick view tab and abandoned status option on workbench", () => {
    expect(workbench).toContain('{ label: "已结束", value: "abandoned" }');
    expect(workbench).toContain('{ label: "已结束（已放弃）", value: "abandoned" }');
    expect(workbench).not.toContain('aria-label="申请状态"');
    expect(workbench).not.toContain("gp-ledger-card__count");
    expect(workbench).not.toContain("gp-table-count");
  });
});
