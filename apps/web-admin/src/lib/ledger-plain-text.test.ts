import { RETIRED_ROLE_KEYS, RETIRED_ROLE_LABELS, ROLE_KEYS, ROLE_LABELS } from "@jiangkong/shared-domain";
import { describe, expect, it } from "vitest";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  LEDGER_ROLE_LABELS,
  formatLedgerRoleLabel,
  formatLedgerStatusToken,
  sanitizeLedgerDisplayText,
  sanitizeLedgerNameList
} from "./ledger-plain-text";

describe("ledger-plain-text", () => {
  it("exports unified pending handler column title and covers every domain RoleKey in Chinese", () => {
    expect(LEDGER_PENDING_HANDLER_COLUMN_TITLE).toBe("当前待办人");
    for (const roleKey of ROLE_KEYS) {
      const label = LEDGER_ROLE_LABELS[roleKey];
      expect(label, `missing Chinese label for ${roleKey}`).toBeTruthy();
      expect(label).not.toMatch(/[a-z_]/u);
      expect(formatLedgerRoleLabel(roleKey)).toBe(label);
    }
    expect(LEDGER_ROLE_LABELS).toEqual(ROLE_LABELS);
    expect(LEDGER_ROLE_LABELS.engineering_director).toBe("项目技术总工");
    expect(LEDGER_ROLE_LABELS.engineering_department_director).toBe("工程技术部主管");
    expect(LEDGER_ROLE_LABELS.engineering_department_member).toBe("工程技术部成员");
    expect(LEDGER_ROLE_LABELS.engineering_foreman).toBe("施工员");
    for (const retiredRole of RETIRED_ROLE_KEYS) {
      expect(retiredRole in LEDGER_ROLE_LABELS).toBe(false);
      expect(formatLedgerRoleLabel(retiredRole)).toBe(RETIRED_ROLE_LABELS[retiredRole]);
    }
    expect(LEDGER_ROLE_LABELS.engineering_director).not.toBe(
      LEDGER_ROLE_LABELS.engineering_department_director
    );
  });

  it("replaces raw English role keys in single and compound strings", () => {
    expect(sanitizeLedgerDisplayText("general_manager / chairman")).toBe("总经理 / 董事长");
    expect(sanitizeLedgerDisplayText("待 finance_director 审批")).toBe("待 财务主管 审批");
    expect(
      sanitizeLedgerDisplayText("engineering_department_director、comprehensive_director")
    ).toBe("工程技术部主管、综合部主管");
    expect(sanitizeLedgerDisplayText("engineering_director / engineering_department_member")).toBe(
      "项目技术总工 / 工程技术部成员"
    );
    expect(sanitizeLedgerDisplayText("engineering_foreman / engineering_director")).toBe(
      "施工员 / 项目技术总工"
    );
    for (const retiredRole of RETIRED_ROLE_KEYS) {
      expect(sanitizeLedgerDisplayText(`engineering_foreman / ${retiredRole}`)).toBe(
        `施工员 / ${RETIRED_ROLE_LABELS[retiredRole]}`
      );
    }
    expect(sanitizeLedgerDisplayText("budget_staff / material_staff / finance_accountant")).toBe(
      "预算员 / 物资员 / 会计"
    );
    expect(sanitizeLedgerDisplayText("super_admin")).toBe("系统管理员");
  });

  it("maps stray English workflow and status tokens to plain Chinese", () => {
    expect(sanitizeLedgerDisplayText("approval_pending")).toBe("审批中");
    expect(sanitizeLedgerDisplayText("in_progress")).toBe("办理中");
    expect(sanitizeLedgerDisplayText("pending_review")).toBe("待审核");
    expect(sanitizeLedgerDisplayText("direct_v2")).toBe("直接录入");
    expect(sanitizeLedgerDisplayText("状态：approved_pending_payment")).toBe("状态：已审批待付款");
    expect(formatLedgerStatusToken("draft")).toBe("草稿");
    expect(formatLedgerStatusToken("rejected")).toBe("已驳回");
    expect(formatLedgerStatusToken("paid")).toBe("已付款");
    expect(formatLedgerStatusToken("approval_rejected")).toBe("审批驳回");
    expect(formatLedgerStatusToken("pending_archive_confirm")).toBe("待归档确认");
    expect(formatLedgerStatusToken("archive_pending")).toBe("待归档确认");
    expect(formatLedgerStatusToken("approved_pending_archive")).toBe("已批待归档");
    expect(formatLedgerStatusToken("pending_generation")).toBe("签批文件生成中");
    expect(formatLedgerStatusToken("payment_blocked")).toBe("付款已阻塞");
    expect(formatLedgerStatusToken("approved_pending_disbursement")).toBe("已批待放款");
    expect(formatLedgerStatusToken("partially_disbursed")).toBe("部分已放款");
    expect(formatLedgerStatusToken("offset_completed")).toBe("已冲账结清");
    expect(formatLedgerStatusToken("abandoned")).toBe("已放弃");
    expect(formatLedgerStatusToken("superseded")).toBe("已被新版替代");
    expect(formatLedgerStatusToken("revoked")).toBe("已撤销");
    expect(formatLedgerStatusToken("stopped")).toBe("已停止");
    expect(formatLedgerStatusToken("discarded")).toBe("已丢弃");
    expect(formatLedgerStatusToken("returned_for_revision")).toBe("退回待修改");
    expect(formatLedgerStatusToken("withdrawn_for_revision")).toBe("已撤回待修改");
    expect(formatLedgerStatusToken("pending_finance_review")).toBe("待财务复核");
    expect(formatLedgerStatusToken("pending_contract_confirmation")).toBe("待主管确认");
    expect(formatLedgerStatusToken("pending_reconciliation")).toBe("待对账核实");
    expect(formatLedgerStatusToken("scheduled_active")).toBe("生效中");
    expect(formatLedgerStatusToken("scheduled_inactive")).toBe("未生效");
    expect(formatLedgerStatusToken("vat_special")).toBe("增值税专用发票");
    expect(formatLedgerStatusToken("vat_general")).toBe("增值税普通发票");
    expect(formatLedgerStatusToken("payment.execution.record", "处理中")).toBe("处理中");
    expect(formatLedgerStatusToken("unknown_raw_status", "处理中")).toBe("处理中");
    expect(formatLedgerStatusToken("UNKNOWN_RAW_STATUS", "处理中")).toBe("处理中");
    expect(formatLedgerStatusToken("pendingReviewV2", "处理中")).toBe("处理中");
    expect(formatLedgerStatusToken("UnknownRawStatus", "处理中")).toBe("处理中");
    expect(formatLedgerStatusToken("Q235B", "处理中")).toBe("Q235B");
    expect(formatLedgerStatusToken("M12X50", "处理中")).toBe("M12X50");
    expect(formatLedgerStatusToken("unknown_raw_status")).toBe("—");
    expect(formatLedgerStatusToken(null)).toBe("—");
  });

  it("normalizes technical jargon into plain Chinese", () => {
    expect(sanitizeLedgerDisplayText("董事长/总经理或签")).toBe("董事长/总经理任一人审批");
    expect(sanitizeLedgerDisplayText("董事长或总经理或签审批")).toBe("董事长或总经理任一人审批");
    expect(sanitizeLedgerDisplayText("并联审批（并联完成 2/5）")).toBe("多人审批（已批 2/5）");
    expect(sanitizeLedgerDisplayText("当前节点：finance_director")).toBe("当前待办人：财务主管");
    expect(sanitizeLedgerDisplayText("查看待办工作项与事实确认记录")).toBe(
      "查看待办事项与信息确认记录"
    );
  });

  it("preserves business codes, currency symbols, numbers, filenames, and user-entered text", () => {
    expect(sanitizeLedgerDisplayText("BX-20261215-007")).toBe("BX-20261215-007");
    expect(sanitizeLedgerDisplayText("CJ20261216-001")).toBe("CJ20261216-001");
    expect(sanitizeLedgerDisplayText("HT-2026-0012 / ¥12,345.67")).toBe(
      "HT-2026-0012 / ¥12,345.67"
    );
    expect(sanitizeLedgerDisplayText("采购钢筋 15.5 吨（含税 ¥68,200.00）")).toBe(
      "采购钢筋 15.5 吨（含税 ¥68,200.00）"
    );
    expect(sanitizeLedgerDisplayText("ABC Draft Report 2026")).toBe("ABC Draft Report 2026");
    expect(sanitizeLedgerDisplayText("employee.pdf")).toBe("employee.pdf");
    expect(sanitizeLedgerDisplayText("", "—")).toBe("—");
    expect(sanitizeLedgerDisplayText(undefined, "—")).toBe("—");
  });

  it("sanitizes and deduplicates pending handler name lists", () => {
    expect(
      sanitizeLedgerNameList([" 张伟 ", "李娜", "张伟", "", "—", null, "chairman"])
    ).toEqual(["张伟", "李娜", "董事长"]);
    expect(sanitizeLedgerNameList(null)).toEqual([]);
  });
});
