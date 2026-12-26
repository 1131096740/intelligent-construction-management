import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const paymentDetailSource = readFileSync(
  new URL("./SpotProcurementPaymentDetailPage.vue", import.meta.url),
  "utf8"
);
const procurementDetailSource = readFileSync(
  new URL("./SpotProcurementDetailPage.vue", import.meta.url),
  "utf8"
);
const workbenchSource = readFileSync(
  new URL("./SpotProcurementWorkbenchPage.vue", import.meta.url),
  "utf8"
);

function extractSummarizePaymentLinesCents() {
  const match = paymentDetailSource.match(
    /function summarizePaymentLinesCents\([\s\S]*?\n\}/u
  );
  if (!match) {
    throw new Error("Could not locate summarizePaymentLinesCents in SpotProcurementPaymentDetailPage.vue");
  }
  const fnSource = match[0]
    .replace(
      /:\s*ReadonlyArray<[^>]+>/u,
      ""
    )
    .replace(
      /:\s*string \| null \| undefined/u,
      ""
    )
    .replace(
      /:\s*\{[^}]+\}/u,
      ""
    );
  return new Function(
    "money",
    "CENTS_INT_TEXT_PATTERN",
    `${fnSource}; return summarizePaymentLinesCents;`
  )(
    (value: string) => {
      const neg = value.startsWith("-");
      const digits = (neg ? value.slice(1) : value).padStart(3, "0");
      const yuan = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
      return `${neg ? "-" : ""}¥${yuan}.${digits.slice(-2)}`;
    },
    /^-?\d+$/u
  ) as (
    lines: ReadonlyArray<{ amountCents?: string | null }>,
    approvalAmountCents: string | null | undefined
  ) => { label: string; value: string; approvalHint: string };
}

describe("SpotProcurementPaymentDetailPage summary and focus fixes", () => {
  it("sums line cents with BigInt without floating-point errors and highlights mismatch against approvalAmountCents", () => {
    const summarize = extractSummarizePaymentLinesCents();

    const matched = summarize(
      [{ amountCents: "10" }, { amountCents: "20" }],
      "30"
    );
    expect(`${matched.label}${matched.value}${matched.approvalHint}`).toBe("金额合计：¥0.30");

    const hugeExact = summarize(
      [
        { amountCents: "9007199254740993" },
        { amountCents: "100" }
      ],
      "9007199254741093"
    );
    expect(`${hugeExact.label}${hugeExact.value}${hugeExact.approvalHint}`).toBe("金额合计：¥90,071,992,547,410.93");

    const mismatched = summarize(
      [{ amountCents: "10000" }, { amountCents: "5050" }],
      "20000"
    );
    expect(`${mismatched.label}${mismatched.value}${mismatched.approvalHint}`).toBe(
      "明细合计 ¥150.50（审批金额 ¥200.00）"
    );

    const partial = summarize(
      [{ amountCents: "10000" }, { amountCents: null }],
      "20000"
    );
    expect(`${partial.label}${partial.value}${partial.approvalHint}`).toBe(
      "已核价 1/2 项小计 ¥100.00（审批金额 ¥200.00）"
    );

    const unpriced = summarize([{ amountCents: null }], "20000");
    expect(`${unpriced.label}${unpriced.value}${unpriced.approvalHint}`).toBe(
      "明细合计：待确定（审批金额 ¥200.00）"
    );

    const zeroAmount = summarize([{ amountCents: "0" }], "0");
    expect(`${zeroAmount.label}${zeroAmount.value}${zeroAmount.approvalHint}`).toBe("金额合计：¥0.00");
  });

  it("removes hardcoded approvalAmountCents table footer summaries and passes preventScroll on focus restores", () => {
    expect(paymentDetailSource).not.toContain("金额合计：{{ money(payment.approvalAmountCents) }}");
    expect(paymentDetailSource).toContain("actualLinesSummary.label");
    expect(paymentDetailSource).toContain("materialsSummary.label");
    expect(paymentDetailSource).toContain("payerTriggerElement.focus({ preventScroll: true })");
    expect(paymentDetailSource).toContain("if (trigger.isConnected) trigger.focus({ preventScroll: true });");
    expect(paymentDetailSource).toContain("if (trigger?.isConnected) trigger.focus({ preventScroll: true });");
  });
});

describe("SpotProcurementDetailPage partial pricing summary label", () => {
  it("labels partial priced lines clearly as 已核价 M/N 项小计 across all summary slots", () => {
    expect(procurementDetailSource).toContain("已核价 ${pricedCount}/${lines.length} 项小计");
    expect(procurementDetailSource).not.toContain("预计金额合计：<strong>{{ spotLinesEstimatedSummary.totalDisplay }}</strong>");
    expect(procurementDetailSource).not.toContain("预计金额合计：{{ spotLinesEstimatedSummary.totalDisplay }}");
  });

  it("right-aligns numeric and money columns in SpotProcurementDetailPage and SpotProcurementPaymentDetailPage bare t-tables", () => {
    expect(procurementDetailSource).toContain('{ colKey: "quantity", title: "数量", width: 120, align: "right" as const }');
    expect(procurementDetailSource).toContain('{ colKey: "estimatedUnitPrice", title: "预计单价（元）", width: 140, align: "right" as const }');
    expect(procurementDetailSource).toContain('{ colKey: "estimatedAmount", title: "预计金额（元）", width: 140, align: "right" as const }');

    expect(paymentDetailSource).toContain('{ colKey: "unitPrice", title: "含税/无票单价", width: 120, align: "right" as const }');
    expect(paymentDetailSource).toContain('{ colKey: "amountCents", title: "金额", width: 118, align: "right" as const }');
    expect(paymentDetailSource).toContain("{ colKey: 'unitPrice', title: '实际单价（元）', width: 120, align: 'right' }");
    expect(paymentDetailSource).toContain("{ colKey: 'amountCents', title: '金额', width: 120, align: 'right' }");
    expect(paymentDetailSource).toContain("{colKey:'amountCents',title:'实付金额',width:130,align:'right'}");
  });
});

describe("SpotProcurementWorkbenchPage estimatedTotalAmount precision", () => {
  it("accepts up to 4 decimals and up to 20 integer digits matching backend normalizeBusinessAmount", () => {
    expect(workbenchSource).toContain("/^(?:0|[1-9]\\d*)(?:\\.\\d{1,4})?$/u");
    expect(workbenchSource).toContain("integerDigits <= 20");
    expect(workbenchSource).toContain("最多四位小数");
  });
});
