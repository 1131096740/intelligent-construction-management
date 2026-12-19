import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(
  new URL("./SignedContractSettlementPage.vue", import.meta.url),
  "utf8"
);

describe("SignedContractSettlementPage UX polish", () => {
  it("guides users clearly before a project or contract is selected", () => {
    expect(page).toContain("请先在上方选择「项目」与「合同」");
    expect(page).toContain("请先在上方选择「合同」");
    expect(page).toContain("请选择关联合同以开启「保存草稿 / 提交主管复核」操作按钮");
  });

  it("blocks zero, negative, and sub-cent settlement amounts on the client", () => {
    expect(page).toContain("本期结算金额必须大于 0");
    expect(page).toContain("本期结算金额不能为 0 元");
    expect(page).toContain("本期结算金额不足 1 分（0.01 元）");
    expect(page).toContain("if (units < 100n)");
    expect(page).toContain(':disabled="!contractKey || Boolean(amountValidationError)"');
  });

  it("provides collapsible category/deduction/retention calculation and lightweight invoice slot card", () => {
    expect(page).toContain("结算分类与扣款/质保金辅助核算（选填）");
    expect(page).toContain("进度结算");
    expect(page).toContain("完工结算");
    expect(page).toContain("扣款金额（元，选填）");
    expect(page).toContain("质保金扣留（元，选填）");
    expect(page).toContain("<JgInvoiceSlotCard");
  });

  it("avoids duplicate reject reason errors and stale info alerts alongside errors", () => {
    expect(page).toContain(
      "reviewDialogDecision === 'confirm' && Boolean(selected?.selfReview) && !reason.trim()"
    );
    expect(page).toContain("rejectDialogReasonError");
    expect(page).toMatch(/catch \(failure\) \{\s*notice\.value = "";/u);
    expect(page).toContain("formatYuanDisplay(amount.value.trim() || row.amountYuan || \"0.00\")");
  });
});
