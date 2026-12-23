import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  abandonCompanyTransfer,
  resubmitCompanyTransfer,
  saveCompanyTransferDraft
} from "../../api/company-transfer.api";

const apiFetchMock = vi.fn();
vi.mock("../../api/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args)
}));

describe("Wave 2: CompanyTransfer withdraw dialog & draft edit/resubmit/abandon", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it("API helpers call PATCH :id/draft, POST :id/resubmit, and POST :id/abandon", async () => {
    apiFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ id: "ct-1", code: "HZ-1", status: "draft" })
    });

    await saveCompanyTransferDraft("ct-1", {
      kind: "storage",
      sourceCompanyId: "co-1",
      destinationCompanyId: "co-2",
      amountCents: "10000",
      reason: "修改草稿"
    });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/company-transfers/ct-1/draft",
      expect.objectContaining({ method: "PATCH" })
    );

    await resubmitCompanyTransfer("ct-1", { amountCents: "20000", reason: "重新提交" });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/company-transfers/ct-1/resubmit",
      expect.objectContaining({ method: "POST" })
    );

    await abandonCompanyTransfer("ct-1", { reason: "不再办理" });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/company-transfers/ct-1/abandon",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("CompanyTransferPage uses TDesign withdraw confirmation dialog (optional reason, no password) and exposes draft edit/resubmit/abandon", () => {
    const source = readFileSync(resolve(__dirname, "CompanyTransferPage.vue"), "utf8");

    // Withdraw uses TDesign confirmation dialog without password and with optional reason
    expect(source).toContain('header="确认撤回公司互转申请"');
    expect(source).toContain("openWithdrawDialog(r)");
    expect(source).toContain("退回「草稿」状态");
    expect(source).toContain('placeholder="撤回原因（选填）"');

    // Verify withdraw dialog does not contain password input
    const withdrawDialogStart = source.indexOf('header="确认撤回公司互转申请"');
    const withdrawDialogEnd = source.indexOf("</t-dialog>", withdrawDialogStart);
    expect(withdrawDialogStart).toBeGreaterThan(-1);
    const withdrawDialogBlock = source.slice(withdrawDialogStart, withdrawDialogEnd);
    expect(withdrawDialogBlock).not.toContain('type="password"');
    expect(withdrawDialogBlock).not.toContain("密码");

    // Draft edit, resubmit, and abandon controls
    expect(source).toContain("saveCompanyTransferDraft");
    expect(source).toContain("resubmitCompanyTransfer");
    expect(source).toContain("abandonCompanyTransfer");
    expect(source).toContain("编辑草稿 / 重提");
    expect(source).toContain("保存草稿");
    expect(source).toContain("保存并重新提交审批");
    expect(source).toContain('header="确认放弃公司互转草稿"');
    expect(source).toContain('v-if="mode !== \'edit_draft\'" label="当前登录密码"');
  });
});
