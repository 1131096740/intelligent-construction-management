import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("D10 PrincipalRepaymentBackfill Wave 3 撤回与草稿闭环", () => {
  it("详情页集成 ApprovalWithdrawDialog、广播工作项同步，并补齐草稿状态标签与编辑/重提/放弃闭环", () => {
    const detailPage = read("./PrincipalRepaymentBackfillDetailPage.vue");
    expect(detailPage).toContain("ApprovalWithdrawDialog");
    expect(detailPage).toContain("broadcastWorkItemsMutated");
    expect(detailPage).toContain('draft: "草稿"');
    expect(detailPage).toContain("canWithdraw");
    expect(detailPage).toContain("编辑草稿");
    expect(detailPage).toContain("重新提交");
    expect(detailPage).toContain("withdrawPrincipalBackfillWithCapability");
    expect(detailPage).toContain("principal-backfill-withdraw-btn");
    expect(detailPage).toContain("principal-backfill-edit-draft-btn");
  });

  it("表单页在实体草稿编辑模式支持保存草稿与重新提交，同时保持新建模式 UserFormDraft 隔离", () => {
    const formPage = read("./PrincipalRepaymentBackfillFormPage.vue");
    expect(formPage).toContain("updatePrincipalBackfillDraftWithCapability");
    expect(formPage).toContain("isDraftEdit");
    expect(formPage).toContain("saveEntityDraft");
    expect(formPage).toContain("principal-backfill-save-draft-btn");
    expect(formPage).toContain("useServerFormDraft");
    expect(formPage).toContain("JgFormDraftBar");
  });
});
