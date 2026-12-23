import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  updateContractLegacyDebtOffsetDraft,
  withdrawContractLegacyDebtOffset
} from "../../api/contract-legacy-debt-offset.api";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("../../api/api-fetch", () => ({ apiFetch }));

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("D11 ContractLegacyDebtOffset Wave 3 撤回与草稿闭环", () => {
  beforeEach(() => apiFetch.mockReset());

  it("API 客户端支持撤回与编辑草稿接口", async () => {
    apiFetch.mockResolvedValueOnce(Response.json({ id: "ld-1", status: "draft" }));
    await withdrawContractLegacyDebtOffset("ld-1", { reason: "修改老项目名称" });
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/contract-legacy-debt-offsets/ld-1/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ reason: "修改老项目名称" })
      })
    );

    const draftInput = {
      expectedRevision: 1,
      projectId: "proj-1",
      sourceKind: "inside_contract" as const,
      contractId: "ct-1",
      legacyProjectName: "老项目修订",
      amountYuan: "15000.00",
      occurredOn: "2026-12-10",
      evidenceReference: "三方协议修订"
    };
    apiFetch.mockResolvedValueOnce(Response.json({ id: "ld-1", status: "draft" }));
    await updateContractLegacyDebtOffsetDraft("ld-1", draftInput);
    expect(apiFetch).toHaveBeenLastCalledWith(
      "/contract-legacy-debt-offsets/ld-1/draft",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify(draftInput)
      })
    );
  });

  it("详情页与列表页补齐草稿状态标签、ApprovalWithdrawDialog 撤回弹窗、工作项广播及草稿操作闭环", () => {
    const detailPage = read("./ContractLegacyDebtOffsetDetailPage.vue");
    const listPage = read("./ContractLegacyDebtOffsetListPage.vue");
    expect(detailPage).toContain("ApprovalWithdrawDialog");
    expect(detailPage).toContain("broadcastWorkItemsMutated");
    expect(detailPage).toContain('draft: "草稿"');
    expect(detailPage).toContain("canWithdraw");
    expect(detailPage).toContain("编辑草稿");
    expect(detailPage).toContain("重新提交");
    expect(detailPage).toContain("withdrawContractLegacyDebtOffsetWithCapability");
    expect(listPage).toContain('{ label: "草稿", value: "draft" }');
    expect(listPage).toContain('draft: "草稿"');
  });

  it("表单页在实体草稿编辑模式支持保存草稿与重新提交，同时保持新建模式 UserFormDraft 隔离", () => {
    const formPage = read("./ContractLegacyDebtOffsetFormPage.vue");
    expect(formPage).toContain("updateContractLegacyDebtOffsetDraftWithCapability");
    expect(formPage).toContain("isDraftEdit");
    expect(formPage).toContain("saveEntityDraft");
    expect(formPage).toContain("legacy-offset-save-draft-btn");
    expect(formPage).toContain("useServerFormDraft");
    expect(formPage).toContain("JgFormDraftBar");
  });
});
