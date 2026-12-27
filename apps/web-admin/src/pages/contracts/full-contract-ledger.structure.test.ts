import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const fullLedger = readFileSync(new URL("./components/FullContractLedgerPanel.vue", import.meta.url), "utf8");
const listPage = readFileSync(new URL("./ContractListPage.vue", import.meta.url), "utf8");

describe("full-scope formal contract ledger upgrade (#629)", () => {
  it("mounts FullContractLedgerPanel on /合同台账 for full-view roles while keeping summary fallback safe", () => {
    expect(listPage).toContain("<FullContractLedgerPanel");
    expect(listPage).toContain("showFullFormalLedger");
    expect(listPage).toContain("CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS");
    expect(listPage).toContain("CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS");
  });

  it("displays all 4 independent subtotal cards, category/source filters, unified 无固定总价 wording, and export", () => {
    expect(fullLedger).toContain("表内合同（我方 ↔ 下游）");
    expect(fullLedger).toContain("表外合同（施工企业 ↔ 下游）");
    expect(fullLedger).toContain("对上合同（施工企业 ↔ 我方）");
    expect(fullLedger).toContain("业主主合同（业主 ↔ 施工企业）");
    expect(fullLedger).toContain("内部往来，绝不并入下游总额");
    expect(fullLedger).toContain("下游超额预警基准，不并入下游");
    expect(fullLedger).toContain('"新签送审"');
    expect(fullLedger).toContain('"已签补录"');
    expect(fullLedger).toContain('"历史接管"');
    expect(fullLedger).toContain('"无固定总价"');
    expect(fullLedger).toContain("exportContractRelationshipLedger");
    expect(fullLedger).toContain("全口径合同总台账.xlsx");
    expect(fullLedger).toContain("查看 / 补充协议");
    expect(fullLedger).toContain("/合同工作台/已签补录?type=owner");
  });

  it("uses JgLedgerTable + useTablePreferences with initiatorName, createdAt, header sorting, and no ellipsis", () => {
    expect(fullLedger).toContain("<JgLedgerTable");
    expect(fullLedger).toContain("useTablePreferences");
    expect(fullLedger).toContain('pageId: "full-contract-ledger"');
    expect(fullLedger).toContain('key: "initiatorName", label: "经办人"');
    expect(fullLedger).toContain('key: "createdAt", label: "创建时间"');
    expect(fullLedger).toContain("@sort-change=");
    expect(fullLedger).not.toContain("ellipsis: true");
  });

  it("keeps unknown-price warning and contract direction visible on mobile subtotal cards and restores mobile returnReason/amount in ContractListPage", () => {
    expect(fullLedger).toContain("subtotal-card__note--unknown");
    expect(fullLedger).toContain(".subtotal-card__note:not(.subtotal-card__note--unknown)");
    expect(fullLedger).not.toMatch(/\.subtotal-card__scope,\s*\.subtotal-card__note,\s*\.subtotal-card__tag\s*\{\s*display:\s*none;/u);

    expect(listPage).toContain("mobileContractFacts(row)");
    expect(listPage).toContain('label: row.abandonReason?.trim() ? "放弃原因" : "退回原因"');
    expect(listPage).toContain('!isLedgerView || visibleContractColumnKeys.includes(\'amount\')');
    expect(listPage).toContain("'合同金额'");
  });
});
