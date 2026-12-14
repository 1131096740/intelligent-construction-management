import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  extractDraftAttachmentMeta,
  formatBackfillOpeningTreatmentLabel,
  formatDraftAmountText,
  formatReceiptOpeningTreatmentLabel,
  readDraftBoolean,
  readDraftString
} from "./fund-form-draft.helpers";

const read = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("资金表单统一草稿箱辅助工具", () => {
  it("按槽位还原附件元数据，并安全格式化金额与口径文案", () => {
    const attachments = [
      {
        id: "att-1",
        slotKey: "evidence",
        fileId: "file-1",
        originalName: "回单.pdf",
        sizeBytes: 2048,
        mimeType: "application/pdf",
        createdAt: "2026-12-11T08:00:00Z"
      },
      {
        id: "att-2",
        slotKey: "invoice",
        fileId: "file-2",
        originalName: "发票.png",
        sizeBytes: 1024,
        mimeType: "image/png",
        createdAt: "2026-12-11T08:01:00Z"
      }
    ];

    expect(extractDraftAttachmentMeta(attachments, "evidence")).toEqual({
      id: "file-1",
      originalName: "回单.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048
    });
    expect(extractDraftAttachmentMeta(attachments, "approval")).toBeNull();
    expect(formatDraftAmountText("50000.5")).toBe("¥50,000.50");
    expect(formatDraftAmountText("abc")).toBeNull();
    expect(formatDraftAmountText("")).toBeNull();
    expect(readDraftString({ a: "hello", b: 123 }, "a")).toBe("hello");
    expect(readDraftString({ a: "hello", b: 123 }, "b", "fallback")).toBe("fallback");
    expect(readDraftBoolean({ flag: false }, "flag", true)).toBe(false);
    expect(readDraftBoolean({ flag: "yes" }, "flag", true)).toBe(true);
    expect(formatReceiptOpeningTreatmentLabel("included_in_opening")).toContain("已含当前核对余额");
    expect(formatBackfillOpeningTreatmentLabel("post_opening_deduct")).toContain("扣减当前余额");
  });
});

describe("4 个资金表单接入全站统一服务端草稿箱结构与防错守卫", () => {
  const formSpecs = [
    {
      file: "./FundCashReturnFormPage.vue",
      formKey: "fund_cash_return",
      slots: ["evidence"],
      recheckAnchor: "savedAnchorAsOfDate"
    },
    {
      file: "./FundAdvanceFormPage.vue",
      formKey: "fund_advance",
      slots: ["evidence"],
      recheckAnchor: "savedHistoricalRepaymentStatus"
    },
    {
      file: "./NonOperatingIncomeFormPage.vue",
      formKey: "non_operating_income",
      slots: ["evidence"],
      recheckAnchor: "savedAnchorAsOfDate"
    },
    {
      file: "./OfflinePaidBackfillCreatePage.vue",
      formKey: "offline_paid_backfill",
      slots: ["approval", "payment", "invoice", "repayment"],
      recheckAnchor: "savedSourceBalances"
    }
  ] as const;

  it("4 个资金表单全部按规范接入 useServerFormDraft、JgFormDraftBar、仅新建启用、提交消单、打开即复检且零抽屉", () => {
    for (const spec of formSpecs) {
      const source = read(spec.file);
      expect(source, spec.file).toContain("useServerFormDraft");
      expect(source, spec.file).toContain(`formKey: "${spec.formKey}"`);
      expect(source, spec.file).toContain("computed(() => !isResubmit.value)");
      expect(source, spec.file).toContain("JgFormDraftBar");
      expect(source, spec.file).toContain("formDraft.consumeDraft()");
      expect(source, spec.file).toContain("draftRecheckWarnings");
      expect(source, spec.file).toContain(spec.recheckAnchor);
      expect(source, spec.file).toContain("保存草稿");
      expect(source, spec.file).toContain("存稿并录下一笔");
      expect(source, spec.file).toContain("formDraft.saveDraftAndStartNext(");
      expect(source, spec.file).not.toMatch(/<t-drawer\b/i);
      expect(source, spec.file).not.toMatch(/<Drawer\b/);

      for (const slot of spec.slots) {
        expect(source, `${spec.file} slot ${slot}`).toContain(`slotKey: "${slot}"`);
        expect(source, `${spec.file} restore slot ${slot}`).toContain(
          `extractDraftAttachmentMeta(draft.attachments, "${slot}")`
        );
      }

      // 确保 getSnapshot 载荷中绝不序列化 confirmationPassword
      const getSnapshotStart = source.indexOf("getSnapshot:");
      const applyDraftStart = source.indexOf("applyDraft:");
      expect(getSnapshotStart, spec.file).toBeGreaterThan(-1);
      expect(applyDraftStart, spec.file).toBeGreaterThan(getSnapshotStart);
      const getSnapshotBlock = source.slice(getSnapshotStart, applyDraftStart);
      expect(getSnapshotBlock, `${spec.file} getSnapshot must not contain password`).not.toMatch(
        /password/i
      );
    }
  });

  it("资金账户页及三类收款面板均明确标出「含历史收款补录」并挂载 JgFormDraftListPanel 快捷恢复入口", () => {
    const accountsPage = read("./FundAccountsPage.vue");
    const advanceTrigger = read("./FundAccountAdvanceReceipt.vue");
    const cashReturnsPanel = read("./FundProjectCashReturns.vue");
    const advancePanel = read("./FundAdvanceReceiptsPanel.vue");
    const nonOpPanel = read("./NonOperatingIncomesPanel.vue");

    expect(accountsPage).toContain("含历史收款补录");
    expect(accountsPage).toContain("JgFormDraftListPanel");
    expect(accountsPage).toContain('form-key="offline_paid_backfill"');

    expect(advanceTrigger).toContain("登记项目垫资（含历史收款补录）");

    expect(cashReturnsPanel).toContain("登记项目现金回流（含历史收款补录）");
    expect(cashReturnsPanel).toContain("JgFormDraftListPanel");
    expect(cashReturnsPanel).toContain('form-key="fund_cash_return"');

    expect(advancePanel).toContain("登记项目垫资（含历史收款补录）");
    expect(advancePanel).toContain("JgFormDraftListPanel");
    expect(advancePanel).toContain('form-key="fund_advance"');

    expect(nonOpPanel).toContain("登记营业外收入（含历史收款补录）");
    expect(nonOpPanel).toContain("JgFormDraftListPanel");
    expect(nonOpPanel).toContain('form-key="non_operating_income"');
  });
});
