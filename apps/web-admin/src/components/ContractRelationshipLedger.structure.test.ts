import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./ContractRelationshipLedger.vue", import.meta.url), "utf8");
const apiSource = readFileSync(new URL("../api/contract-relationship-ledger.api.ts", import.meta.url), "utf8");
const balancesSource = readFileSync(new URL("./ContractFinancialBalances.vue", import.meta.url), "utf8");

describe("ContractRelationshipLedger unified table upgrade", () => {
  it("uses JgLedgerTable + useTablePreferences with initiatorName, createdAt, header sorting, and no ellipsis", () => {
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain("useTablePreferences");
    expect(source).toContain('pageId: "contract-relationship-ledger"');
    expect(source).toContain('key: "initiatorName", label: "经办人"');
    expect(source).toContain('key: "createdAt", label: "创建时间"');
    expect(source).toContain('key: "name", label: "业务名称"');
    expect(source).toContain("<JgLedgerSummaryCell");
    expect(source).toContain("@sort-change=");
    expect(source).toContain("sort: activeServerSort.value");
    expect(source).toContain(':label="row.reference || \'—\'"');
    expect(source).not.toContain("ellipsis: true");
  });

  it("prioritizes yuan fields in preflight/cards without appending 元 to non-numeric placeholders", () => {
    expect(apiSource).toContain("beforeAmountYuan?:string|null");
    expect(apiSource).toContain("afterAmountYuan?:string|null");
    expect(source).toContain("formatDisplayYuanWithUnit(item.beforeAmountYuan, item.beforeAmountCents)");
    expect(source).toContain("formatDisplayYuanWithUnit(item.afterAmountYuan, item.afterAmountCents)");
    expect(source).toContain("formatDisplayYuanWithUnit(row.amountYuan, row.amountCents)");
    expect(source).not.toContain("amount(item.beforeAmountCents) }} 元");
    expect(source).not.toContain("formatDisplayYuan(row.amountYuan, row.amountCents) }} 元");
  });

  it("ContractFinancialBalances defaults missing internalReceivableCents to null and hides zero legacy balances", () => {
    expect(balancesSource).toContain("checkedAmount(data.operating.internalReceivableCents ?? null, data.operating.internalReceivableYuan)");
    expect(balancesSource).not.toContain("internalReceivableCents === undefined ? '0'");
    expect(balancesSource).toContain('v-if="hasLegacyTransferBalance(b)"');
    expect(balancesSource).toContain("借款应收 {{ amount(b.receivableCents) }} 元");
  });
});
