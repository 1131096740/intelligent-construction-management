import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createSSRApp, defineComponent, h } from "vue";
import { createStoreRegistry } from "../../stores/reactive-store";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import OutboundLoanApprovalPanel from "./components/OutboundLoanApprovalPanel.vue";
import {
  abandonOutboundLoanDraft,
  abandonOutboundLoanWriteOff,
  resubmitOutboundLoanWriteOff,
  saveOutboundLoanDraft,
  updateOutboundLoanWriteOffDraft
} from "../../api/outbound-loan.api";

const apiFetchMock = vi.fn();
vi.mock("../../api/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args)
}));

describe("Wave 2: OutboundLoan & OutboundLoanWriteOff withdraw/draft/abandon frontend", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it("OutboundLoanApprovalPanel renders withdraw button and uses optional reason / no password / return-to-draft copy", async () => {
    const Passthrough = defineComponent({
      setup(_, { slots }) {
        return () => h("div", slots.default?.());
      }
    });
    const app = createSSRApp(
      defineComponent({
        render() {
          return h(OutboundLoanApprovalPanel, {
            businessType: "outbound_loan",
            businessId: "loan-1",
            approvalInstanceId: "round-1",
            canApprove: false,
            canWithdraw: true,
            approvalDuties: []
          });
        }
      })
    );
    app.use(createStoreRegistry());
    app.component("ApprovalProgressPanel", Passthrough);
    app.component("ApprovalSelfReviewFields", Passthrough);
    app.component("JgBusinessRecordLink", Passthrough);
    app.component("JgActionButton", Passthrough);
    app.component("t-card", Passthrough);
    app.component("t-button", Passthrough);
    app.component("t-tooltip", Passthrough);
    app.component("t-alert", Passthrough);
    app.component("t-textarea", Passthrough);
    app.component("t-dialog", Passthrough);

    const html = await renderToString(app);
    expect(html).toContain("撤回申请");

    // Verify withdraw dialog template & logic: optional reason, no password, return-to-draft hint
    const panelSource = readFileSync(
      resolve(__dirname, "components/OutboundLoanApprovalPanel.vue"),
      "utf8"
    );
    const dialogStart = panelSource.indexOf('header="确认撤回审批申请"');
    const dialogEnd = panelSource.indexOf("</t-dialog>", dialogStart);
    expect(dialogStart).toBeGreaterThan(-1);
    const dialogBlock = panelSource.slice(dialogStart, dialogEnd);
    expect(dialogBlock).toContain("退回「草稿」状态");
    expect(dialogBlock).toContain('placeholder="撤回原因（选填）"');
    expect(dialogBlock).not.toContain('type="password"');
    expect(dialogBlock).not.toContain("密码");
    expect(panelSource).not.toContain("请填写撤回原因");
  });

  it("outbound-loan API helpers call PATCH :id/draft, POST :id/abandon, and write-off draft/resubmit/abandon endpoints", async () => {
    apiFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ id: "id-1", status: "draft" })
    });

    await saveOutboundLoanDraft("loan-1", {
      expectedRevision: 1,
      borrowerKind: "person",
      borrowerName: "张三",
      amountYuan: "10000.00",
      preferredFundingChannel: "company",
      reason: "草稿更新"
    });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/outbound-loans/loan-1/draft",
      expect.objectContaining({ method: "PATCH" })
    );

    await abandonOutboundLoanDraft("loan-1", { expectedRevision: 2, reason: "取消" });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/outbound-loans/loan-1/abandon",
      expect.objectContaining({ method: "POST" })
    );

    await updateOutboundLoanWriteOffDraft("wo-1", { amountYuan: "3000.00", reason: "更新" });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/outbound-loan-write-offs/wo-1/draft",
      expect.objectContaining({ method: "PATCH" })
    );

    await resubmitOutboundLoanWriteOff("wo-1", { amountYuan: "3000.00", reason: "重提" });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/outbound-loan-write-offs/wo-1/resubmit",
      expect.objectContaining({ method: "POST" })
    );

    await abandonOutboundLoanWriteOff("wo-1", { reason: "已追回" });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/outbound-loan-write-offs/wo-1/abandon",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("OutboundLoanFormPage, OutboundLoanDetailPage, and OutboundLoanWriteOffDetailPage expose draft edit, resubmit, and abandon UI", () => {
    const formSource = readFileSync(resolve(__dirname, "OutboundLoanFormPage.vue"), "utf8");
    expect(formSource).toContain("saveOutboundLoanDraft");
    expect(formSource).toContain("abandonOutboundLoanDraft");
    expect(formSource).toContain("保存草稿");
    expect(formSource).toContain("放弃申请");

    const detailSource = readFileSync(resolve(__dirname, "OutboundLoanDetailPage.vue"), "utf8");
    expect(detailSource).toContain("abandonOutboundLoanDraft");
    expect(detailSource).toContain("编辑草稿 / 重提审批");
    expect(detailSource).toContain("确认放弃对外出借草稿");

    const woDetailSource = readFileSync(resolve(__dirname, "OutboundLoanWriteOffDetailPage.vue"), "utf8");
    expect(woDetailSource).toContain("updateOutboundLoanWriteOffDraft");
    expect(woDetailSource).toContain("resubmitOutboundLoanWriteOff");
    expect(woDetailSource).toContain("abandonOutboundLoanWriteOff");
    expect(woDetailSource).toContain("草稿编辑与重新提交");
    expect(woDetailSource).toContain("保存并重新提交审批");
    expect(woDetailSource).toContain("确认放弃坏账核销草稿");
  });
});
