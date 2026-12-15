import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ledgerPage = readFileSync(new URL("./SignedSettlementLedgerPage.vue", import.meta.url), "utf8");
const fullPanel = readFileSync(new URL("./components/FullSettlementLedgerPanel.vue", import.meta.url), "utf8");
const recoveryPanel = readFileSync(new URL("./components/SettlementRecoveryLedgerPanel.vue", import.meta.url), "utf8");
const workbenchPage = readFileSync(new URL("./SettlementListPage.vue", import.meta.url), "utf8");

describe("full-scope settlement ledger & workbench structure", () => {
  it("mounts FullSettlementLedgerPanel on /结算台账 for full-view roles and shows clear restriction notice for summary-only roles", () => {
    expect(ledgerPage).toContain("<FullSettlementLedgerPanel");
    expect(ledgerPage).toContain("CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS");
    expect(ledgerPage).toContain("CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS");
    expect(ledgerPage).toContain("canReadFullSettlementLedger");
    expect(ledgerPage).toContain("当前岗位无权读取项目级结算金额台账");
    expect(ledgerPage).toContain("<JgBusinessRecordLink");
  });

  it("renders 4 independent relationship subtotal cards without cross-relationship grand total and supports all settlement sources", () => {
    expect(fullPanel).toContain("section: \"settlements\"");
    expect(fullPanel).toContain("表内下游结算（我方 ↔ 下游）");
    expect(fullPanel).toContain("表外下游结算（施工企业 ↔ 下游）");
    expect(fullPanel).toContain("对上应收结算（施工企业 ↔ 我方）");
    expect(fullPanel).toContain("业主收入结算（业主 ↔ 施工企业）");
    expect(fullPanel).toContain("历史接管期初");
    expect(fullPanel).toContain("已签结算登记");
    expect(fullPanel).toContain("表外/对上/业主补录");
    expect(fullPanel).toContain("旧系统结算");
    expect(fullPanel).toContain("全口径结算台账.xlsx");
    expect(fullPanel).toContain("<JgLedgerTable");
    expect(fullPanel).toContain("useTablePreferences");
    expect(fullPanel).toContain('key: "initiatorName"');
    expect(fullPanel).toContain('key: "createdAt"');
    expect(fullPanel).toContain("@sort-change");
    expect(fullPanel).not.toContain("ellipsis: true");
    expect(fullPanel).toContain("<JgBusinessRecordLink");
    expect(fullPanel).not.toContain("grandTotal");
  });

  it("renders relatedPaymentId in SettlementRecoveryLedgerPanel as a direct JgBusinessRecordLink without ellipsis truncation", () => {
    expect(recoveryPanel).toContain("<JgBusinessRecordLink");
    expect(recoveryPanel).toContain("/付款管理/${encodeURIComponent(normalized)}");
    expect(recoveryPanel).not.toContain("ellipsis: true");
  });

  it("rationalizes /结算工作台 header title and keeps 已签结算登记 permanently accessible", () => {
    expect(workbenchPage).toContain('title="结算工作台"');
    expect(workbenchPage).not.toContain('title="历史结算记录"');
    expect(workbenchPage).not.toContain("返回结算工作台");
    expect(workbenchPage).toContain('label="已签结算登记"');
    expect(workbenchPage).toContain("查看结算台账");
  });
});
