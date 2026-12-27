/* eslint-disable vue/one-component-per-file */
import { createSSRApp, defineComponent, h, type Component } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { ExpenseClaimDetailReadModel } from "../../../api/expense-claim.api";
import ExpenseClaimLinesCards from "./ExpenseClaimLinesCards.vue";
import ExpenseClaimNonLoanFundsCard from "./ExpenseClaimNonLoanFundsCard.vue";

async function renderExpenseComponent(component: Component, props: Record<string, unknown>) {
  const app = createSSRApp({
    render: () => h(component, props)
  });
  app.component("TTable", defineComponent({
    props: {
      columns: Array<{ colKey: string; title: string }>,
      data: Array<Record<string, unknown>>
    },
    setup(tableProps, { slots }) {
      return () => h("table", [
        h("tbody", tableProps.data?.map((row) =>
          h("tr", tableProps.columns?.map((column) =>
            h("td", slots[column.colKey]?.({ row }) ?? String(row[column.colKey] ?? ""))
          ))
        ))
      ]);
    }
  }));
  app.component("TCard", defineComponent({
    setup(_, { slots }) {
      return () => h("article", slots.default?.());
    }
  }));
  app.component("TEmpty", defineComponent({
    props: { description: String },
    setup(emptyProps) {
      return () => h("div", emptyProps.description);
    }
  }));
  app.component("TDescriptions", defineComponent({
    setup(_, { slots }) {
      return () => h("dl", slots.default?.());
    }
  }));
  app.component("TDescriptionsItem", defineComponent({
    props: { label: String },
    setup(itemProps, { slots }) {
      return () => h("div", [h("dt", itemProps.label), h("dd", slots.default?.())]);
    }
  }));
  app.component("RouterLink", defineComponent({
    props: { to: [String, Object] },
    setup(_, { slots }) {
      return () => h("a", slots.default?.());
    }
  }));
  app.component("TLink", defineComponent({
    props: { href: String, target: String, rel: String },
    setup(linkProps, { slots }) {
      return () => h("a", { href: linkProps.href, target: linkProps.target, rel: linkProps.rel }, slots.default?.());
    }
  }));
  return renderToString(app);
}

describe("expense claim extracted read-only cards", () => {
  const sampleLine = {
    id: "line-1",
    sortOrder: 1,
    expenseCategory: "差旅交通",
    occurredOn: "2026-12-08",
    purpose: "工地往返高铁票",
    quantity: "2",
    receiptCount: 2,
    amountCents: "35600",
    amountYuan: "356.00",
    evidenceType: "invoice",
    noEvidenceReason: null,
    remark: "含往返票据"
  } as unknown as ExpenseClaimDetailReadModel["lines"][number];

  it("renders desktop table and mobile cards in compact and detailed modes", async () => {
    const detailedHtml = await renderExpenseComponent(ExpenseClaimLinesCards, {
      lines: [sampleLine],
      mobileAriaLabel: "费用明细",
      detailedMobile: true
    });
    expect(detailedHtml).toContain("差旅交通");
    expect(detailedHtml).toContain("工地往返高铁票");
    expect(detailedHtml).toContain("发票");
    expect(detailedHtml).toContain("含往返票据");
    expect(detailedHtml).toContain("数量");

    const emptyHtml = await renderExpenseComponent(ExpenseClaimLinesCards, {
      lines: [],
      detailedMobile: true
    });
    expect(emptyHtml).toContain("暂无费用明细");
  });

  it("renders non-loan funds descriptions and company inter-transfer link", async () => {
    const detail = {
      claimType: "reimbursement",
      projectId: "proj-1",
      loanOffsetAmountCents: "10000",
      companyPayableAmountCents: "25600",
      fundedAmountCents: "25600",
      paymentMethod: "银行转账",
      finalPaymentPdf: { createdAt: "2026-12-08T08:00:00.000Z" },
      paymentExecutions: [
        {
          id: "exec-1",
          paidAt: "2026-12-08T06:00:00.000Z",
          paymentMethod: "银行转账",
          amountCents: "25600",
          registeredFunding: {
            actualPayerName: "建工一分公司",
            relationshipEntryId: "rel-1"
          }
        }
      ]
    } as unknown as ExpenseClaimDetailReadModel;

    const html = await renderExpenseComponent(ExpenseClaimNonLoanFundsCard, { detail });
    expect(html).toContain("公司补付明细");
    expect(html).toContain("公司应付总额");
    expect(html).toContain("剩余待付");
    expect(html).not.toContain("公司待付");
    expect(html).toContain("¥0.00");
    expect(html).toContain("¥100.00");
    expect(html).toContain("¥256.00");
    expect(html).toContain("建工一分公司");
    expect(html).toContain("查看公司代付归还");
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("已生成");
  });

  it("Wave 4A Item 8: computes net paid and non-negative remaining payable after refunds and re-payment", async () => {
    // Paid ¥1,000 then refunded ¥300 -> net paid ¥700, remaining ¥300
    const refundedHtml = await renderExpenseComponent(ExpenseClaimNonLoanFundsCard, {
      detail: {
        claimType: "reimbursement",
        projectId: "proj-1",
        loanOffsetAmountCents: "0",
        companyPayableAmountCents: "100000",
        fundedAmountCents: "100000",
        paymentCapacity: {
          payableCents: "100000",
          fundedAmountCents: "100000",
          refundedCents: "30000",
          netPaidCents: "70000",
          remainingPayableCents: "30000",
          overpaidCents: "0",
          status: "partially_paid",
          costConfirmed: true
        },
        paymentMethod: "银行转账",
        finalPaymentPdf: null,
        paymentExecutions: []
      } as unknown as ExpenseClaimDetailReadModel
    });
    expect(refundedHtml).toContain("公司应付总额");
    expect(refundedHtml).toContain("¥1,000.00");
    expect(refundedHtml).toContain("累计退款");
    expect(refundedHtml).toContain("¥300.00");
    expect(refundedHtml).toContain("¥700.00");
    expect(refundedHtml).toContain("剩余待付");
    expect(refundedHtml).not.toContain("-¥");

    // Re-paid ¥300 after ¥300 refund (gross funded = ¥1,300, refunded = ¥300, net paid = ¥1,000) -> remaining MUST be ¥0.00 (never -¥300.00!)
    const repaidHtml = await renderExpenseComponent(ExpenseClaimNonLoanFundsCard, {
      detail: {
        claimType: "reimbursement",
        projectId: "proj-1",
        loanOffsetAmountCents: "0",
        companyPayableAmountCents: "100000",
        fundedAmountCents: "130000",
        refundedAmountCents: "30000",
        paymentMethod: "银行转账",
        finalPaymentPdf: null,
        paymentExecutions: []
      } as unknown as ExpenseClaimDetailReadModel
    });
    expect(repaidHtml).toContain("¥1,000.00");
    expect(repaidHtml).toContain("¥0.00");
    expect(repaidHtml).not.toContain("-¥");
  });
});
