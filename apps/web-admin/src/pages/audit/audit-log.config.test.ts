import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  auditFilterFields,
  auditLedgerColumns,
  auditRequiredActions,
  auditSummaryItems,
  emptyAuditLogClientFilters,
  emptyFileDownloadAuditFilters,
  fileDownloadAuditColumns,
  filterAuditLogRows,
  filterFileDownloadAuditRows,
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

  it("shows actor, action, business relation, network, and trace columns", () => {
    expect(auditLedgerColumns.map((column) => column.title)).toEqual([
      "发生时间（北京时间 UTC+8）",
      "操作人",
      "动作类型",
      "业务类型",
      "业务对象",
      "IP地址",
      "结果/风险",
      "追溯信息",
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
      "发生时间（北京时间 UTC+8）",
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
