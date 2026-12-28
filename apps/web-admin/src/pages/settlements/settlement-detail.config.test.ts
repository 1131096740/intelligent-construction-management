import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildSettlementFlowSummary,
  buildSettlementDetailHeader,
  formatSettlementPaymentRequestStatus,
  formatSettlementTriggerCondition,
  isSettlementDraftExcelAvailable,
  isSettlementNonPayable,
  isSettlementRemainingRequestableExhausted,
  sanitizeSettlementCodeDisplay,
  SETTLEMENT_NON_PAYABLE_NEGATIVE_MESSAGE,
  SETTLEMENT_NON_PAYABLE_ZERO_MESSAGE,
  SETTLEMENT_REMAINING_EXHAUSTED_MESSAGE,
  SETTLEMENT_REMAINING_EXHAUSTED_NO_RETENTION_MESSAGE,
  settlementNoPayableMessage,
  settlementAttachmentTemplates,
  settlementPaymentBlockMessage,
  settlementPaymentRuleColumns,
  settlementLineColumns,
  settlementDetailTabs,
  settlementOverviewBaseInfo,
  type SettlementDetailMetaItem
} from "./settlement-detail.config";

const sampleSettlementDetailTitle = "JS-2026-018 · 5月材料结算单";

const sampleSettlementDetailMeta: SettlementDetailMetaItem[] = [
  { label: "当前状态", value: "待归档确认", tone: "primary" },
  { label: "关联合同版本", value: "合同 v1" },
  { label: "结算期间", value: "2026-05" },
  { label: "责任部门", value: "合同部" },
  { label: "下一步动作", value: "主管确认归档", tone: "primary" }
];

const sampleSettlementBaseInfo: SettlementDetailMetaItem[] = [
  { label: "结算编号", value: "JS-2026-018" },
  { label: "关联合同", value: "HT-2026-001 · 钢材采购合同" },
  { label: "结算性质", value: "月度结算" },
  { label: "是否最终结算", value: "否" },
  { label: "结算金额", value: "¥320,000.00" },
  { label: "创建人", value: "项目经理 张工" }
];

describe("settlement detail page configuration", () => {
  it("uses the shared detail shell, TDesign upload and sensitive dialog", () => {
    const source = readFileSync(new URL("./SettlementDetailPage.vue", import.meta.url), "utf8");
    expect(source).toContain("<JgDetailHeader");
    expect(source).toContain("<t-tabs");
    expect(source).toContain("<t-upload");
    expect(source).toContain("<JgAttachmentPanel");
    expect(source).toContain("<SensitiveActionDialog");
    expect(source).not.toContain("<input");
    expect(source).not.toContain("confirmSensitiveAction");
    expect(source).not.toContain("promptSensitiveActionReason");
  });

  it("removes frozen entry history snapshots, fake action panels, and boilerplate responsibility lists while wiring UUID risk summary and archive progress", () => {
    const source = readFileSync(new URL("./SettlementDetailPage.vue", import.meta.url), "utf8");
    expect(source).not.toContain("<BusinessEntryGrid");
    expect(source).not.toContain("<BusinessActionPanel");
    expect(source).not.toContain("查看提交时原始填单留痕");
    expect(source).not.toContain("归档办理说明");
    expect(source).toContain('business-type="settlement_archive"');
    expect(source).toContain(':business-id="settlementDetail.settlementId || settlementDetail.id"');
    expect(
      sanitizeSettlementCodeDisplay(
        "HT-OPEN-3448efa2-6867-4e61-82a7-9092fe57bbdc",
        "HT-2026-001"
      )
    ).toBe("HT-2026-001 · 历史期初结算");
    expect(
      buildSettlementDetailHeader(
        "route-code",
        "HT-OPEN-3448efa2-6867-4e61-82a7-9092fe57bbdc · 结算单",
        sampleSettlementDetailMeta,
        sampleSettlementBaseInfo,
        {
          applicantName: "张项目经理",
          currentHandlerNames: ["陈主管"],
          currentNodeName: "合同部主管归档确认",
          contractCode: "HT-2026-001"
        }
      )
    ).toMatchObject({
      owner: "张项目经理",
      currentNode: "陈主管（合同部主管归档确认）"
    });
  });

  it("keeps frozen framework overage reasons in the historical lines", () => {
    expect(settlementLineColumns.some((column) => column.colKey === "overageReason")).toBe(true);
  });

  it("removes retired signature-evidence and recovery panels from SettlementDetailPage while retaining ApprovalProgressPanel and password-protected archive confirmation", () => {
    const source = readFileSync(new URL("./SettlementDetailPage.vue", import.meta.url), "utf8");
    expect(source).not.toContain("<SettlementSignatureEvidencePanel");
    expect(source).not.toContain("<SettlementRecoveryLedgerPanel");
    expect(source).toContain("<ApprovalProgressPanel");
    expect(source).toContain("requirePassword: true");
  });

  it("does not export hardcoded prototype mock settlement records", () => {
    const configSource = readFileSync(new URL("./settlement-detail.config.ts", import.meta.url), "utf8");
    expect(configSource).not.toContain("JS-2026-018");
    expect(configSource).not.toContain("HT-2026-001 · 钢材采购合同");
    expect(configSource).not.toContain("¥320,000.00");
  });

  it("builds a compact flow summary from existing settlement detail fields", () => {
    expect(buildSettlementFlowSummary(sampleSettlementDetailMeta, sampleSettlementBaseInfo)).toEqual([
      { label: "当前状态", value: "待归档确认", tone: "primary" },
      { label: "关联合同版本", value: "合同 v1" },
      { label: "结算金额", value: "¥320,000.00" },
      { label: "责任部门", value: "合同部" },
      { label: "下一步动作", value: "主管确认归档", tone: "primary" }
    ]);
  });

  it("builds the standard detail header without repeating code and amount", () => {
    expect(buildSettlementDetailHeader(
      "route-code",
      sampleSettlementDetailTitle,
      sampleSettlementDetailMeta,
      sampleSettlementBaseInfo
    )).toEqual({
      businessCode: "JS-2026-018",
      title: "5月材料结算单",
      status: "待归档确认",
      statusTone: "primary",
      owner: "合同部",
      currentNode: "待归档确认",
      nextStep: "主管确认归档",
      amount: "¥320,000.00"
    });
    expect(settlementOverviewBaseInfo(sampleSettlementBaseInfo).map((item) => item.label)).not.toContain("结算金额");
  });

  it("organizes settlement detail into two clean business tabs", () => {
    expect(settlementDetailTabs.map((tab) => tab.label)).toEqual([
      "结算详情与归档",
      "关联付款与业务单据"
    ]);
  });

  it("uses a dash when settlement flow summary source fields are missing", () => {
    expect(buildSettlementFlowSummary([], [])[2]).toEqual({
      label: "结算金额",
      value: "-",
      tone: undefined
    });
  });

  it("exposes the four offline settlement attachment templates", () => {
    expect(settlementAttachmentTemplates.map((item) => item.label)).toEqual([
      "收方单",
      "签工单",
      "零星机械签认单",
      "台班记录表"
    ]);
  });

  it("shows payment execution rule columns for ratio and account period", () => {
    expect(settlementPaymentRuleColumns.map((column) => column.title)).toEqual([
      "规则阶段",
      "付款比例",
      "付款账期",
      "发票要求",
      "触发条件",
      "付款申请状态"
    ]);
  });

  it("shows the frozen inclusive, exclusive and tax amount columns", () => {
    expect(settlementLineColumns.map((column) => column.title)).toEqual([
      "来源",
      "结算内容",
      "单位",
      "本期工程量",
      "含税单价",
      "不含税单价",
      "税率",
      "含税金额",
      "不含税金额",
      "税额",
      "依据/原因",
      "框架超量说明",
      "备注"
    ]);
    expect(
      settlementLineColumns
        .filter((column) =>
          ["含税单价", "不含税单价", "税率", "含税金额", "不含税金额", "税额"].includes(
            String(column.title)
          )
        )
        .every((column) => column.align === "right")
    ).toBe(true);
  });

  it("renders the frozen tax fact summary once in the overview", () => {
    const source = readFileSync(new URL("./SettlementDetailPage.vue", import.meta.url), "utf8");
    expect(source).toContain("开票与税率信息");
    expect(source).toContain("settlementTaxFactSummaryView");
    expect(source.match(/开票与税率信息/gu)).toHaveLength(1);
  });

  it("blocks payment request creation before settlement effectiveness", () => {
    expect(settlementPaymentBlockMessage).toBe(
      "结算尚未生效，暂不可创建付款申请；付款比例和账期按关联合同的付款约定执行。"
    );
  });

  it("clears stale settlement facts and ignores stale responses when the route id changes", () => {
    const source = readFileSync(new URL("./SettlementDetailPage.vue", import.meta.url), "utf8");
    expect(source).toContain("() => route.params.settlementId");
    expect(source).toContain("clearSettlementDetailTransientState()");
    expect(source).toContain("settlementDetail.value = null");
    expect(source).toContain("activeTab.value = \"overview\"");
    expect(source).toContain("settlementId !== routeSettlementId()");
    expect(source).toContain("void reloadSettlementDetail()");
  });

  it("maps payment rule enums to Chinese, separates empty states, clears tab feedback, and enables read-only progress fallback", () => {
    expect(formatSettlementPaymentRequestStatus("partially_paid")).toBe("部分已付");
    expect(formatSettlementPaymentRequestStatus("approved_pending_payment")).toBe("已审批待付款");
    expect(formatSettlementPaymentRequestStatus("未开放")).toBe("未开放");
    expect(formatSettlementPaymentRequestStatus("unknown_payment_state")).toBe("状态待核对");

    expect(formatSettlementTriggerCondition("settlement_effective")).toBe("结算归档确认生效");
    expect(formatSettlementTriggerCondition("质保期满")).toBe("质保期满");
    expect(formatSettlementTriggerCondition("unknown_trigger_key")).toBe("按合同付款约定执行");

    const source = readFileSync(new URL("./SettlementDetailPage.vue", import.meta.url), "utf8");
    expect(source).toMatch(/<JgAttachmentPanel\s+v-if="settlementArchiveFilesView\.length"[\s\S]*?<JgResultState\s+v-else/u);
    expect(source).not.toContain("<ApprovalTimeline");
    expect(source).toMatch(/watch\(activeTab,\s*\(\)\s*=>\s*\{\s*archiveActionMessage\.value\s*=\s*"";\s*\}\)/u);
    expect(source).toContain(':business-id="settlementDetail.settlementId || settlementDetail.id"');
    expect(source).toContain(':fallback-to-viewable="true"');
  });

  it("aligns draft Excel download visibility with backend approval_pending/in_approval/approval_rejected and avoids retention wording for negative or zero payable settlements", () => {
    expect(isSettlementDraftExcelAvailable("approval_pending")).toBe(true);
    expect(isSettlementDraftExcelAvailable("in_approval")).toBe(true);
    expect(isSettlementDraftExcelAvailable("approval_rejected")).toBe(true);
    expect(isSettlementDraftExcelAvailable({ draftExcelAvailable: true, status: "draft" })).toBe(true);
    expect(isSettlementDraftExcelAvailable({ draftExcelAvailable: false, status: "approval_pending" })).toBe(false);
    expect(isSettlementDraftExcelAvailable({ status: "approval_pending" })).toBe(true);
    expect(isSettlementDraftExcelAvailable("draft")).toBe(false);
    expect(isSettlementDraftExcelAvailable("withdrawn")).toBe(false);
    expect(isSettlementDraftExcelAvailable("effective")).toBe(false);
    expect(isSettlementDraftExcelAvailable("partially_paid")).toBe(false);
    expect(isSettlementDraftExcelAvailable("paid")).toBe(false);
    expect(isSettlementDraftExcelAvailable("审批中")).toBe(false);
    expect(isSettlementDraftExcelAvailable("审批退回")).toBe(false);

    expect(
      settlementNoPayableMessage([], {
        canCreatePayment: false,
        blocked: true,
        blockCode: "non_payable_negative",
        payableState: "non_payable_negative",
        hasRetentionWithheld: false
      })
    ).toBe(SETTLEMENT_NON_PAYABLE_NEGATIVE_MESSAGE);
    expect(
      settlementNoPayableMessage([], {
        canCreatePayment: false,
        blocked: true,
        blockCode: "non_payable_zero_retention_withheld",
        payableState: "non_payable_zero",
        hasRetentionWithheld: true
      })
    ).toBe(SETTLEMENT_NON_PAYABLE_ZERO_MESSAGE);
    expect(
      settlementNoPayableMessage([], {
        canCreatePayment: false,
        blocked: true,
        blockCode: "remaining_exhausted_retention_pending",
        payableState: "exhausted",
        hasRetentionWithheld: true
      })
    ).toBe(SETTLEMENT_REMAINING_EXHAUSTED_MESSAGE);
    expect(
      settlementNoPayableMessage([], {
        canCreatePayment: false,
        blocked: true,
        blockCode: "remaining_exhausted",
        payableState: "exhausted",
        hasRetentionWithheld: false
      })
    ).toBe(SETTLEMENT_REMAINING_EXHAUSTED_NO_RETENTION_MESSAGE);

    const positiveExhaustedWithRetention = [
      { label: "本期结算金额", value: "¥300,000.00" },
      { label: "本期可付金额", value: "¥256,000.00" },
      { label: "剩余可申请", value: "¥0.00" }
    ];
    expect(isSettlementNonPayable(positiveExhaustedWithRetention)).toBeNull();
    expect(isSettlementRemainingRequestableExhausted(positiveExhaustedWithRetention)).toBe(true);
    expect(settlementNoPayableMessage(positiveExhaustedWithRetention)).toBe(
      SETTLEMENT_REMAINING_EXHAUSTED_MESSAGE
    );

    const positiveExhaustedNoRetention = [
      { label: "本期结算金额", value: "¥256,000.00" },
      { label: "本期可付金额", value: "¥256,000.00" },
      { label: "剩余可申请", value: "¥0.00" }
    ];
    expect(isSettlementRemainingRequestableExhausted(positiveExhaustedNoRetention)).toBe(true);
    expect(settlementNoPayableMessage(positiveExhaustedNoRetention)).toBe(
      SETTLEMENT_REMAINING_EXHAUSTED_NO_RETENTION_MESSAGE
    );
    expect(settlementNoPayableMessage(positiveExhaustedNoRetention)).not.toContain("质保金");

    const negativeRecovery = [
      { label: "本期结算金额", value: "¥-50,000.00" },
      { label: "本期可付金额", value: "¥-50,000.00" },
      { label: "剩余可申请", value: "¥0.00" }
    ];
    expect(isSettlementNonPayable(negativeRecovery)).toBe("negative");
    expect(isSettlementRemainingRequestableExhausted(negativeRecovery)).toBe(false);
    expect(settlementNoPayableMessage(negativeRecovery)).toBe(SETTLEMENT_NON_PAYABLE_NEGATIVE_MESSAGE);
    expect(settlementNoPayableMessage(negativeRecovery)).not.toContain("全额申请");
    expect(settlementNoPayableMessage(negativeRecovery)).not.toContain("质保金");

    const zeroPayable = [
      { label: "本期结算金额", value: "¥0.00" },
      { label: "本期可付金额", value: "¥0.00" },
      { label: "剩余可申请", value: "¥0.00" }
    ];
    expect(isSettlementNonPayable(zeroPayable)).toBe("zero");
    expect(isSettlementRemainingRequestableExhausted(zeroPayable)).toBe(false);
    expect(settlementNoPayableMessage(zeroPayable)).toBe(SETTLEMENT_NON_PAYABLE_ZERO_MESSAGE);
    expect(settlementNoPayableMessage(zeroPayable)).not.toContain("全额申请");
    expect(settlementNoPayableMessage(zeroPayable)).not.toContain("质保金");

    expect(
      isSettlementRemainingRequestableExhausted([
        { label: "剩余可申请", value: "¥100.00" }
      ])
    ).toBe(false);

    const source = readFileSync(new URL("./SettlementDetailPage.vue", import.meta.url), "utf8");
    expect(source).toContain('v-if="canDownloadSettlementDraftExcel"');
    expect(source).toContain("settlementNonPayableState");
    expect(source).toContain("settlementRemainingRequestableExhausted");
    expect(source).toContain("settlementNoPayableMessage");
    expect(source).toContain(':error-code="sensitiveAction.errorCode"');
    expect(source).not.toContain("/创建付款申请/");
    expect(source).not.toContain("/全额|质保金");
    expect(source).not.toContain("/尚未|不可|暂不可");
    expect(source).not.toContain('status.includes("待归档")');
    expect(source).not.toContain("系统生成最终");
    expect(source).not.toContain("signatureGenerationState !== undefined");
    expect(source).not.toContain("governanceVersion >= 2");
  });

  it("uses plain-Chinese archive retention wording instead of misleading '冻结' copy on historical settlement draft surface", () => {
    const historicalSource = readFileSync(
      new URL("./HistoricalSettlementDraftPage.vue", import.meta.url),
      "utf8"
    );

    expect(historicalSource).toContain('label: "归档结算单"');
    expect(historicalSource).not.toContain('label: "冻结结算单"');
  });
});
