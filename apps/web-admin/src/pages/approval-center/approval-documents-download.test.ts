import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  batchMergeApprovalDocuments,
  downloadRetainedApprovalDocument,
  previewApprovalDocument,
  type ApprovalDocumentItem
} from "../../api/approval-forms.api";
import { downloadApprovalForm } from "../../api/core-flow-read.api";
import {
  approvalProgressToArchiveRow,
  buildVisibleApprovalDocTypeOptions,
  extractEndedRecordComment,
  filterApprovalArchiveEndedRows
} from "./approval-documents.config";
import type { ApprovalProgress } from "../../api/approval-progress.api";

const runtime = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../../api/api-fetch", () => ({ apiFetch: runtime.fetch }));

const item: ApprovalDocumentItem = {
  id: "round-1", businessType: "settlement", businessId: "s1", title: "结算单",
  code: "JS-01", approvedAt: "2026-12-04T00:00:00Z", available: true, unavailableReason: null
};

describe("retained approval PDF delivery", () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it("reads the exact round as PDF without opening a download", async () => {
    runtime.fetch.mockResolvedValue(new Response("%PDF-1.7", { headers: { "Content-Type": "application/pdf" } }));
    const signal = new AbortController().signal;
    expect(await (await previewApprovalDocument(item, signal)).text()).toBe("%PDF-1.7");
    expect(runtime.fetch).toHaveBeenCalledWith(
      "/approval-forms/settlement/s1/preview?expectedApprovalInstanceId=round-1", { signal, cache: "no-store" }
    );
  });

  it("downloads the exact round without a confirmation payload", async () => {
    runtime.fetch.mockResolvedValue(new Response("%PDF-1.7", {
      headers: { "Content-Disposition": "attachment; filename*=UTF-8''JS-01.pdf" }
    }));
    const result = await downloadRetainedApprovalDocument(item);
    expect(runtime.fetch).toHaveBeenCalledWith(
      "/approval-forms/settlement/s1/retained-download?expectedApprovalInstanceId=round-1",
      { method: "POST", cache: "no-store" }
    );
    expect(result.fileName).toBe("JS-01.pdf");
    expect(await result.blob.text()).toBe("%PDF-1.7");
  });

  it("does not save a response denied by the server", async () => {
    runtime.fetch.mockResolvedValue(new Response(null, { status: 403 }));
    await expect(downloadRetainedApprovalDocument(item)).rejects.toThrow(
      "当前账号暂无该项目或当前审批环节的处理权限。"
    );
  });

  it("previews business approval document inline without requiring a password or triggering save", async () => {
    runtime.fetch.mockResolvedValue(new Response("%PDF-1.7", { headers: { "Content-Type": "application/pdf" } }));
    const signal = new AbortController().signal;
    const { blob } = await downloadApprovalForm(
      "payment_request",
      "pay-1",
      { disposition: "inline", expectedApprovalInstanceId: "round-2" },
      { save: false, signal }
    );
    expect(await blob.text()).toBe("%PDF-1.7");
    expect(runtime.fetch).toHaveBeenCalledWith(
      "/approval-forms/payment_request/pay-1/download",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ disposition: "inline", expectedApprovalInstanceId: "round-2" }),
        signal,
        cache: "no-store"
      })
    );
  });

  it("batch-merges selected retained approval documents into one printable PDF", async () => {
    runtime.fetch.mockResolvedValue(new Response("%PDF-1.7-merged", {
      headers: { "Content-Disposition": "attachment; filename*=UTF-8''batch-2.pdf" }
    }));
    const result = await batchMergeApprovalDocuments([
      { businessType: "expense_claim", businessId: "ec-1", expectedApprovalInstanceId: "inst-1" },
      { businessType: "payment_request", businessId: "pay-1", expectedApprovalInstanceId: "inst-2" }
    ]);
    expect(runtime.fetch).toHaveBeenCalledWith(
      "/approval-forms/batch-merge",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store"
      })
    );
    expect(result.fileName).toBe("batch-2.pdf");
    expect(await result.blob.text()).toBe("%PDF-1.7-merged");
  });

  it("lazy-loads ApprovalDocumentPreview and avoids N-way capability fanout on batch merge", () => {
    const pageSource = readFileSync(
      fileURLToPath(new URL("./ApprovalDocumentsPage.vue", import.meta.url)),
      "utf8"
    );
    expect(pageSource).toContain('defineAsyncComponent(() => import("./ApprovalDocumentPreview.vue"))');
    expect(pageSource).not.toContain('import ApprovalDocumentPreview from "./ApprovalDocumentPreview.vue"');
    expect(pageSource).not.toContain("rest.map(");
  });

  it("exposes direct original-document navigation, applicant/handler columns, and prevents multiline button clipping", () => {
    const pageSource = readFileSync(
      fileURLToPath(new URL("./ApprovalDocumentsPage.vue", import.meta.url)),
      "utf8"
    );
    const notionBillSource = readFileSync(
      fileURLToPath(new URL("../contracts/workbench/NotionBillTable.vue", import.meta.url)),
      "utf8"
    );
    const layoutCssSource = readFileSync(
      fileURLToPath(new URL("../../app/business-layout.css", import.meta.url)),
      "utf8"
    );
    expect(pageSource).toContain("查看原单");
    expect(pageSource).toContain("row.targetPath");
    expect(pageSource).toContain("提交人 / 经办人");
    expect(pageSource).toContain("全部提交人");
    expect(pageSource).toContain("height: auto;");
    expect(pageSource).not.toContain(".document-table :deep(td) { height: 56px; }");
    expect(notionBillSource).toMatch(/\.cell-button\s*\{[^}]*height:\s*auto/);
    expect(layoutCssSource).toMatch(/\.t-button\s*\{\s*height:\s*auto;/);
  });

  it("integrates JgLedgerTable + useTablePreferences without project or code ellipsis truncation", () => {
    const pageSource = readFileSync(
      fileURLToPath(new URL("./ApprovalDocumentsPage.vue", import.meta.url)),
      "utf8"
    );
    expect(pageSource).toContain("<JgLedgerTable");
    expect(pageSource).toContain("useTablePreferences");
    expect(pageSource).toContain('pageId: "approval-documents"');
    expect(pageSource).not.toContain("ellipsis: true");
    expect(pageSource).not.toContain("document-code-ellipsis");
    expect(pageSource).toContain("sortable: true");
  });

  it("filters document type dropdown by role access and provides descriptive empty state with date range aria-label", () => {
    const empTypes = buildVisibleApprovalDocTypeOptions(["employee"], ["employee"]);
    expect(empTypes.map((o) => o.value)).toEqual([
      "expense_claim",
      "general_procurement",
      "spot_procurement_version",
      "spot_procurement_payment",
      "spot_procurement_receipt"
    ]);
    expect(empTypes.some((o) => o.value === "contract_version" || o.value === "settlement")).toBe(false);

    const chairTypes = buildVisibleApprovalDocTypeOptions(["chairman"], ["chairman"]);
    expect(chairTypes).toHaveLength(32);
    expect(chairTypes.map((o) => o.value)).toEqual(
      expect.arrayContaining([
        "contract_version",
        "contract_work_completion",
        "external_contract_application",
        "contract_seal",
        "settlement",
        "project_settlement_exception_quota",
        "payment_request",
        "project_fund_plan",
        "temporary_contract_advance",
        "temporary_contract_advance_expense_conversion",
        "expense_claim",
        "general_procurement",
        "spot_procurement_version",
        "spot_procurement_payment",
        "spot_procurement_receipt",
        "company_transfer",
        "outbound_loan",
        "outbound_loan_write_off",
        "registered_principal_return",
        "fund_account_balance_registration",
        "employee_registration"
      ])
    );

    const pageSource = readFileSync(
      fileURLToPath(new URL("./ApprovalDocumentsPage.vue", import.meta.url)),
      "utf8"
    );
    expect(pageSource).toContain("buildVisibleApprovalDocTypeOptions");
    expect(pageSource).toContain('aria-label="按审批完成日期筛选"');
    expect(pageSource).toContain("会自动归集至此供预览、打印和下载 PDF");
    expect(pageSource).toContain('title="审批归档"');
    expect(pageSource).toContain("已审批通过");
    expect(pageSource).toContain("已驳回 / 已撤回");
    expect(pageSource).toContain("全部已办结（含独立复核）");
    expect(pageSource).toContain('view: "ended"');
    expect(pageSource).toContain("<ApprovalProgressPanel");
    expect(pageSource).not.toContain("<t-drawer");
    expect(pageSource).not.toMatch(/<t-tag(?=\s|\/?>)/u);
  });

  it("extracts rejection/return/withdraw comments and filters ended archive rows cleanly", () => {
    const baseEnded: ApprovalProgress = {
      id: "end-1",
      businessType: "contract_takeover",
      businessId: "tk-1",
      title: "历史合同接管复核",
      businessTypeLabel: "合同接管复核",
      summary: "一期土建合同历史接管",
      businessCode: "JG-2026-001",
      projectId: "p-1",
      projectName: "滇中示范项目",
      applicant: { id: "u-1", name: "张经办" },
      applicantName: "张经办",
      handlerName: "张经办",
      status: "rejected",
      resultLabel: "已驳回",
      createdAt: "2026-12-10T02:00:00.000Z",
      updatedAt: "2026-12-12T04:00:00.000Z",
      currentNodeIndex: 0,
      currentNodeName: "流程已结束",
      nodes: [],
      pendingRecipients: [],
      reminderToken: "tok",
      canRemind: false,
      reminderUnavailableReason: null,
      nextRemindAt: null,
      viewerOnly: false,
      canHandle: false,
      rejection: {
        nodeName: "财务复核",
        actor: { id: "u-fin", name: "桂主管" },
        action: "reject",
        comment: "缺少历史付款银行回单",
        actedAt: "2026-12-12T04:00:00.000Z",
        canResubmit: true
      },
      history: [],
      reminders: []
    };

    expect(extractEndedRecordComment(baseEnded)).toEqual({
      comment: "缺少历史付款银行回单",
      actorName: "桂主管"
    });

    const withdrawnFromHistory: ApprovalProgress = {
      ...baseEnded,
      id: "end-2",
      status: "withdrawn",
      resultLabel: "已撤回",
      projectId: "p-2",
      projectName: "二号项目",
      rejection: null,
      history: [
        {
          id: "h-w",
          actor: { id: "u-1", name: "张经办" },
          action: "withdraw",
          comment: "金额录入有误需修改",
          createdAt: "2026-12-15T06:00:00.000Z"
        }
      ],
      updatedAt: "2026-12-15T06:00:00.000Z"
    };
    expect(extractEndedRecordComment(withdrawnFromHistory)).toEqual({
      comment: "金额录入有误需修改",
      actorName: "张经办"
    });

    const rows = [
      approvalProgressToArchiveRow(baseEnded),
      approvalProgressToArchiveRow(withdrawnFromHistory)
    ];
    expect(
      filterApprovalArchiveEndedRows(rows, {
        keyword: "银行回单",
        docType: "",
        projectId: "",
        applicant: "",
        dateFrom: "",
        dateTo: ""
      }).map((r) => r.id)
    ).toEqual(["end-1"]);
    expect(
      filterApprovalArchiveEndedRows(rows, {
        keyword: "",
        docType: "",
        projectId: "p-2",
        applicant: "张经办",
        dateFrom: "2026-12-14",
        dateTo: "2026-12-16"
      }).map((r) => r.id)
    ).toEqual(["end-2"]);
  });
});
