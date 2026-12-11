import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("第一批：公共现金作为拟付款主体与项目成本归属 Web 交互守卫", () => {
  it("新建费用报销/零星费用页提供公共现金、待付款时确定，项目支出默认归属本项目", () => {
    const createPage = read("./ExpenseClaimCreatePage.vue");

    expect(createPage).toContain("公共现金（现金账户）");
    expect(createPage).toContain("待付款时确定");
    expect(createPage).toContain("成本归属：归属本项目");
    expect(createPage).toContain("paymentSubjectKind:");
    expect(createPage).not.toContain('label="成本承担公司"');
  });

  it("费用详情与调整付款主体页支持切换公共现金/待定，并支持事后将原单一公司成本归属修正为归属本项目", () => {
    const detailPage = read("./ExpenseClaimDetailPage.vue");
    const paymentSubjectView = read("./components/ExpenseClaimPaymentSubjectView.vue");

    expect(detailPage).toContain("公共现金（现金账户）");
    expect(detailPage).toContain("待付款时确定");
    expect(detailPage).toContain("<ExpenseClaimPaymentSubjectView");
    expect(paymentSubjectView).toContain("同步将成本归属调整为「归属本项目」");
    expect(detailPage).toContain('costBearingScope: "project"');
    expect(detailPage).toContain("<dt>成本归属</dt>");
    expect(detailPage).toContain("<dt>拟付款主体</dt>");
  });

  it("综合采购申请与直连付款入口均支持公共现金、待定与项目成本归属，不再依赖实际采购批次面板", () => {
    const draftDrawer = read("../general-procurement/components/ProcurementDraftDrawer.vue");
    const detailPage = read("../general-procurement/GeneralProcurementDetailPage.vue");

    expect(draftDrawer).toContain("成本归属：归属本项目");
    expect(detailPage).toContain("公共现金（现金账户）");
    expect(detailPage).toContain("待付款时确定");
    expect(detailPage).toContain("openPayment");
    expect(detailPage).not.toContain("ActualPurchaseBatchPanel");
  });

  it("零星材料付款维护付款主体与实付执行支持公共现金保管人与待定付款主体", () => {
    const spotPaymentPage = read("../spot-procurement/SpotProcurementPaymentDetailPage.vue");

    expect(spotPaymentPage).toContain("公共现金（现金账户）");
    expect(spotPaymentPage).toContain("待付款时确定");
    expect(spotPaymentPage).toContain("canRecordPublicCashPayment");
    expect(spotPaymentPage).toContain("payerAccountKind");
  });
});
