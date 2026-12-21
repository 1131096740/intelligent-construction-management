import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveAuditBusinessRoute } from "../../lib/business-record-route";
import {
  AUDIT_LEDGER_DEFAULT_SORT,
  auditFilterFields,
  auditLedgerColumns,
  auditRequiredActions,
  auditSummaryItems,
  emptyAuditLogClientFilters,
  emptyFileDownloadAuditFilters,
  fileDownloadAuditColumns,
  filterAuditLogRows,
  filterFileDownloadAuditRows,
  normalizeAuditActionCategoryQuery,
  readRouteProjectFilter,
  resolveNextAuditTableSort,
  sortAuditLogRows,
  sortFileDownloadAuditRows,
  type AuditLogRow,
  type FileDownloadAuditRow
} from "./audit-log.config";

describe("audit log page configuration", () => {
  it("uses actor, action, business type, date range, and keyword filters", () => {
    expect(auditFilterFields.map((field) => field.label)).toEqual([
      "操作人",
      "动作类型",
      "业务类型",
      "时间范围",
      "关键词"
    ]);
  });

  it("summarizes the major security and business audit groups", () => {
    expect(auditSummaryItems.map((item) => item.label)).toEqual([
      "全部日志",
      "登录日志",
      "审批动作",
      "文件操作",
      "权限/安全"
    ]);
  });

  it("shows plain-Chinese summary in the first screen alongside time, action, actor, business object, risk, and trace action", () => {
    expect(auditLedgerColumns.map((column) => column.title)).toEqual([
      "操作时间（北京时间）",
      "操作摘要",
      "动作类型",
      "操作人",
      "业务对象",
      "结果/风险",
      "业务类型",
      "IP地址",
      "操作"
    ]);
  });

  it("states the required audit coverage for phase 1 sensitive actions", () => {
    expect(auditRequiredActions).toEqual([
      "登录、审批动作必须写入审计日志",
      "合同/结算归档上传与确认必须写入审计日志",
      "付款执行、付款凭证上传必须写入审计日志",
      "敏感文件下载、权限变更、单据作废必须写入审计日志"
    ]);
  });

  it("shows file download audit columns with reason and safe audit notes", () => {
    expect(fileDownloadAuditColumns.map((column) => column.title)).toEqual([
      "操作时间（北京时间）",
      "操作人",
      "动作",
      "文件名",
      "下载原因",
      "业务对象",
      "IP地址",
      "审计说明"
    ]);
  });

  it("filters file download audits by actor, file, reason, and keyword", () => {
    const rows: FileDownloadAuditRow[] = [
      downloadRow({
        id: "audit-1",
        actor: "张三",
        fileName: "合同归档.pdf",
        downloadReason: "合同归档复核",
        businessTarget: "file-1"
      }),
      downloadRow({
        id: "audit-2",
        actor: "李四",
        fileName: "付款凭证.png",
        downloadReason: "付款入账",
        businessTarget: "file-2"
      }),
      downloadRow({
        id: "audit-3",
        action: "审批单下载",
        actionKind: "other",
        fileName: "合同审批单.pdf",
        downloadReason: "领导复核",
        businessTarget: "approval-1"
      })
    ];

    expect(
      filterFileDownloadAuditRows(rows, {
        ...emptyFileDownloadAuditFilters(),
        actor: "张",
        fileName: "合同",
        downloadReason: "复核",
        keyword: "file-1"
      }).map((row) => row.id)
    ).toEqual(["audit-1"]);
    expect(
      filterFileDownloadAuditRows(rows, {
        ...emptyFileDownloadAuditFilters(),
        keyword: "审批单下载"
      }).map((row) => row.id)
    ).toEqual(["audit-3"]);
  });

  it("formats audit timestamps in Beijing time while preserving raw UTC ISO strings for legal traceability", () => {
    const pageSource = readFileSync(new URL("./AuditLogPage.vue", import.meta.url), "utf8");
    expect(pageSource).toContain("splitBeijingDateTime");
    expect(pageSource).toContain("北京时间 (UTC+8)");
    expect(pageSource).toContain("原始 UTC");
    expect(pageSource).not.toContain("<dt>原始 UTC</dt><dd");
  });

  it("filters recent audit logs on the client by action, business type, and keyword", () => {
    const rows: AuditLogRow[] = [
      {
        id: "r1",
        occurredAt: "2026-12-06T08:00:00.000Z",
        actor: "冯会计",
        action: "登录",
        actionTone: "primary",
        businessType: "会话",
        businessTarget: "13900000001",
        ipAddress: "10.0.0.1",
        resultRisk: "正常",
        riskTone: "success",
        trace: "密码登录成功"
      },
      {
        id: "r2",
        occurredAt: "2026-12-06T09:00:00.000Z",
        actor: "张总监",
        action: "审批通过",
        actionTone: "success",
        businessType: "付款申请",
        businessTarget: "FK-2026-001",
        ipAddress: "10.0.0.2",
        resultRisk: "敏感",
        riskTone: "warning",
        trace: "批准付款申请"
      }
    ];
    expect(
      filterAuditLogRows(rows, {
        ...emptyAuditLogClientFilters(),
        action: "审批通过",
        businessType: "付款申请",
        keyword: "FK-2026-001"
      }).map((row) => row.id)
    ).toEqual(["r2"]);
  });

  it("renders copyable IP via JgCopyText, concise browser/device tags, and plain-Chinese summaries in AuditLogPage", () => {
    const pageSource = readFileSync(new URL("./AuditLogPage.vue", import.meta.url), "utf8");
    expect(pageSource).toContain("JgCopyText");
    expect(pageSource).toContain("row.deviceLabel");
    expect(pageSource).toContain("row.summary || row.trace");

    const rows: AuditLogRow[] = [
      {
        id: "r-device",
        occurredAt: "2026-12-10T09:00:00.000Z",
        actor: "张经理",
        action: "档案打包下载",
        actionTone: "warning",
        businessType: "项目档案",
        businessTarget: "XM-001",
        ipAddress: "118.122.45.9",
        deviceLabel: "微信内置浏览器 / iOS",
        resultRisk: "需复核",
        riskTone: "warning",
        summary: "张经理 打包下载项目档案（共 12 份，约 4.5 MB）",
        trace: "审计详情已留存"
      }
    ];
    expect(
      filterAuditLogRows(rows, {
        ...emptyAuditLogClientFilters(),
        keyword: "微信内置浏览器"
      })
    ).toHaveLength(1);
    expect(
      filterAuditLogRows(rows, {
        ...emptyAuditLogClientFilters(),
        keyword: "4.5 MB"
      })
    ).toHaveLength(1);
  });

  it("relies strictly on resolveAuditBusinessRoute in AuditLogPage without unconditional businessTypeKey/businessId dead-link fallbacks", () => {
    const pageSource = readFileSync(new URL("./AuditLogPage.vue", import.meta.url), "utf8");
    expect(pageSource).toContain(':to="resolveAuditBusinessRoute(row)"');
    expect(pageSource).not.toContain(':business-type="row.businessTypeKey"');
    expect(pageSource).not.toContain(':record-id="row.businessId"');
  });

  it("renders date range filters, widens ipAddress columns, uses JgLedgerTable for both tabs, and supports smooth occurredAt sorting & targetPath routing", () => {
    const recentIpCol = auditLedgerColumns.find((col) => col.colKey === "ipAddress");
    const downloadIpCol = fileDownloadAuditColumns.find((col) => col.colKey === "ipAddress");
    expect(Number(recentIpCol?.width)).toBeGreaterThanOrEqual(200);
    expect(Number(downloadIpCol?.width)).toBeGreaterThanOrEqual(200);

    const recentRows: AuditLogRow[] = [
      {
        id: "r-early",
        occurredAt: "2026-12-01T08:00:00.000Z",
        actor: "冯会计",
        action: "登录",
        actionTone: "primary",
        businessType: "会话",
        businessTarget: "13900000001",
        ipAddress: "10.0.0.1",
        resultRisk: "正常",
        riskTone: "success",
        trace: "密码登录成功"
      },
      {
        id: "r-late",
        occurredAt: "2026-12-10T09:00:00.000Z",
        actor: "张总监",
        action: "审批通过",
        actionTone: "success",
        businessType: "费用申请",
        businessTarget: "BX-2026-009",
        targetPath: "/费用与报销/claim-9",
        ipAddress: "10.0.0.2",
        resultRisk: "敏感",
        riskTone: "warning",
        trace: "批准费用报销"
      }
    ];

    expect(
      filterAuditLogRows(recentRows, {
        ...emptyAuditLogClientFilters(),
        dateFrom: "2026-12-05",
        dateTo: "2026-12-12"
      }).map((r) => r.id)
    ).toEqual(["r-late"]);

    expect(
      filterAuditLogRows(recentRows, {
        ...emptyAuditLogClientFilters(),
        actor: "冯会计"
      }).map((r) => r.id)
    ).toEqual(["r-early"]);

    const downloadRows: FileDownloadAuditRow[] = [
      downloadRow({ id: "dl-early", occurredAt: "2026-12-01T08:00:00.000Z" }),
      downloadRow({ id: "dl-late", occurredAt: "2026-12-10T08:00:00.000Z" })
    ];
    expect(
      filterFileDownloadAuditRows(downloadRows, {
        ...emptyFileDownloadAuditFilters(),
        dateFrom: "2026-12-05",
        dateTo: "2026-12-12"
      }).map((r) => r.id)
    ).toEqual(["dl-late"]);

    expect(AUDIT_LEDGER_DEFAULT_SORT).toEqual({ key: "occurredAt", direction: "desc" });
    expect(resolveNextAuditTableSort(null, { key: "occurredAt", direction: "desc" })).toEqual({
      key: "occurredAt",
      direction: "asc"
    });
    expect(resolveNextAuditTableSort(null, { key: "occurredAt", direction: "asc" })).toEqual({
      key: "occurredAt",
      direction: "desc"
    });
    expect(sortAuditLogRows(recentRows, null).map((r) => r.id)).toEqual(["r-late", "r-early"]);
    expect(
      sortAuditLogRows(recentRows, { key: "occurredAt", direction: "asc" }).map((r) => r.id)
    ).toEqual(["r-early", "r-late"]);
    expect(sortFileDownloadAuditRows(downloadRows, null).map((r) => r.id)).toEqual([
      "dl-late",
      "dl-early"
    ]);
    expect(
      sortFileDownloadAuditRows(downloadRows, { key: "occurredAt", direction: "asc" }).map((r) => r.id)
    ).toEqual(["dl-early", "dl-late"]);

    expect(resolveAuditBusinessRoute(recentRows[1]!)).toBe("/费用与报销/claim-9");
    expect(
      resolveAuditBusinessRoute({
        ...recentRows[1]!,
        businessTarget: "相关业务"
      })
    ).toBe("/费用与报销工作台");

    const pageSource = readFileSync(new URL("./AuditLogPage.vue", import.meta.url), "utf8");
    expect(pageSource).toContain("<JgLedgerTable");
    expect(pageSource).toContain('pageId: "audit-recent-ledger"');
    expect(pageSource).toContain('pageId: "audit-download-ledger"');
    expect(pageSource).toContain("<t-date-picker");
    expect(pageSource).toContain("recentFilters.dateFrom");
    expect(pageSource).toContain("recentFilters.dateTo");
    expect(pageSource).toContain("fileDownloadFilters.dateFrom");
    expect(pageSource).toContain("fileDownloadFilters.dateTo");
    expect(pageSource).toContain("<t-pagination");
    expect(pageSource).toContain("readRouteProjectFilter");
    expect(pageSource).toContain("summaryOnly: true");
  });

  it("reads projectId and legacy project query parameters and normalizes actionCategory", () => {
    expect(readRouteProjectFilter({ projectId: "proj-uuid-1", project: "旧参数" })).toBe("proj-uuid-1");
    expect(readRouteProjectFilter({ project: "生态河道治理工程" })).toBe("生态河道治理工程");
    expect(readRouteProjectFilter({})).toBe("");
    expect(normalizeAuditActionCategoryQuery("approval")).toBe("approval");
    expect(normalizeAuditActionCategoryQuery("unknown")).toBe("all");
  });

  it("restores action/businessType exact filters, searchable actor input, symmetric reset, double-request prevention, race guards, and URL keyword clearing", () => {
    const pageSource = readFileSync(new URL("./AuditLogPage.vue", import.meta.url), "utf8");
    expect(pageSource).toContain('v-model="recentFilters.actor"');
    expect(pageSource).toContain("<t-auto-complete");
    expect(pageSource).toContain('v-model="recentFilters.action"');
    expect(pageSource).toContain('v-model="recentFilters.businessType"');
    expect(pageSource).toContain("recentActionOptions");
    expect(pageSource).toContain("recentBusinessTypeOptions");
    expect(pageSource).toContain("recentPageResetByFilter");
    expect(pageSource).toContain("downloadPageResetByFilter");
    expect(pageSource).toContain("auditLogsRequestSeq");
    expect(pageSource).toContain("fileDownloadRequestSeq");
    expect(pageSource).toContain("reloadBothTabsAfterFilterReset");
    expect(pageSource).toContain("nextKeyword !== fileDownloadFilters.keyword");
    expect(pageSource).not.toContain("if (nextKeyword) {");
  });
});

function downloadRow(overrides: Partial<FileDownloadAuditRow>): FileDownloadAuditRow {
  return {
    id: "audit-row",
    occurredAt: "2026-07-08T08:00:00.000Z",
    actor: "操作人",
    action: "实际下载",
    actionKind: "download",
    fileName: "文件.pdf",
    businessType: "file_object",
    businessTarget: "file-row",
    downloadReason: "业务复核",
    ipAddress: "127.0.0.1",
    auditNote: "已按权限记录，未返回文件链接或访问凭证",
    ...overrides
  };
}
