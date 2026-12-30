import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveArchiveBusinessRecordRoute } from "../../lib/business-record-route";
import {
  ARCHIVE_DEFAULT_DOCUMENT_TYPES,
  ARCHIVE_DEFAULT_STATUSES,
  ARCHIVE_LEDGER_COLUMN_DEFINITIONS,
  ARCHIVE_LEDGER_DEFAULT_SORT,
  archiveFileCanPreview,
  archiveFilterFields,
  archiveLedgerColumns,
  archivePackageConfirmMessage,
  archivePackageMaxBytes,
  archivePackageMaxFiles,
  archivePackageSelectionMessage,
  archivePackageSuccessMessage,
  archiveRules,
  archiveSummaryItems,
  archiveDownloadActionDisabledReason,
  buildArchiveSelectOptions,
  emptyArchiveLedgerFilters,
  filterArchiveLedgerRows,
  formatArchiveDateTime,
  formatArchiveDocumentNo,
  formatArchiveLastAction,
  isInternalArchiveIdentifier,
  resolveEffectiveArchiveDownloadAccess,
  resolveNextArchiveTableSort,
  sortArchiveLedgerRows,
  type ArchiveLedgerRow
} from "./archive-list.config";

describe("archive ledger page configuration", () => {
  it("searches by project, contract, counterparty, type, status, date, and keyword", () => {
    expect(archiveFilterFields.map((field) => field.label)).toEqual([
      "项目",
      "合同",
      "单位名称",
      "资料类型",
      "归档状态",
      "开始日期",
      "结束日期",
      "关键词"
    ]);
  });

  it("separates contract archives, settlement archives, and payment vouchers", () => {
    expect(archiveSummaryItems.map((item) => item.label)).toEqual([
      "全部资料",
      "合同归档件",
      "结算归档件",
      "付款凭证",
      "待确认"
    ]);
  });

  it("supports multi-select, removes all ellipsis truncation, widens uploadDepartment, and adds standalone createdAt column", () => {
    expect(archiveLedgerColumns[0]).toMatchObject({ colKey: "row-select", type: "multiple", width: 52, align: "center" });
    expect(archiveLedgerColumns.map((column) => column.title).filter(Boolean)).toEqual([
      "资料编号",
      "合同分类",
      "合同",
      "单位名称",
      "资料类型",
      "关联业务",
      "项目",
      "文件来源",
      "归档状态",
      "上传部门",
      "上传人",
      "确认/入账人",
      "上传/归档时间",
      "最近操作",
      "操作"
    ]);
    for (const column of archiveLedgerColumns) {
      expect(column.ellipsis).not.toBe(true);
    }
    for (const key of ["documentNo", "contractName", "counterpartyName", "project", "fileSource"]) {
      const def = ARCHIVE_LEDGER_COLUMN_DEFINITIONS.find((col) => col.key === key);
      expect(def).toBeDefined();
      expect(def?.ellipsis).not.toBe(true);
    }
    const uploadDeptCol = ARCHIVE_LEDGER_COLUMN_DEFINITIONS.find((col) => col.key === "uploadDepartment");
    expect(uploadDeptCol?.defaultWidth).toBeGreaterThanOrEqual(120);
    expect(uploadDeptCol?.defaultVisible).toBe(false);

    const defaultVisibleKeys = ARCHIVE_LEDGER_COLUMN_DEFINITIONS.filter(
      (col) => col.required || col.defaultVisible !== false
    ).map((col) => col.key);
    expect(defaultVisibleKeys).toContain("documentNo");
    expect(defaultVisibleKeys).toContain("createdAt");
    expect(defaultVisibleKeys).toContain("operation");
    expect(defaultVisibleKeys.length).toBeLessThan(ARCHIVE_LEDGER_COLUMN_DEFINITIONS.length);
  });

  it("supports smooth createdAt DESC -> ASC -> DESC sorting and backend targetPath penetration", () => {
    expect(ARCHIVE_LEDGER_DEFAULT_SORT).toEqual({ key: "createdAt", direction: "desc" });
    expect(resolveNextArchiveTableSort(null, { key: "createdAt", direction: "desc" })).toEqual({
      key: "createdAt",
      direction: "asc"
    });
    expect(resolveNextArchiveTableSort(null, { key: "createdAt", direction: "asc" })).toEqual({
      key: "createdAt",
      direction: "desc"
    });
    expect(
      resolveNextArchiveTableSort({ key: "project", direction: "asc" }, { key: "createdAt", direction: "desc" })
    ).toEqual({ key: "project", direction: "asc" });

    const rows = [
      archiveRow({ id: "older", createdAt: "2026-07-01T01:00:00.000Z" }),
      archiveRow({ id: "newer", createdAt: "2026-08-01T01:00:00.000Z" }),
      archiveRow({ id: "missing", createdAt: undefined })
    ];
    expect(sortArchiveLedgerRows(rows, null).map((r) => r.id)).toEqual(["newer", "older", "missing"]);
    expect(sortArchiveLedgerRows(rows, { key: "createdAt", direction: "asc" }).map((r) => r.id)).toEqual([
      "older",
      "newer",
      "missing"
    ]);
    expect(formatArchiveDateTime("2026-07-08T01:00:00.000Z")).toContain("2026-07-08");
    expect(formatArchiveDateTime("")).toBe("—");

    expect(
      resolveArchiveBusinessRecordRoute(
        archiveRow({
          documentType: "零星采购发票",
          businessRef: "LXCG-009",
          targetPath: "/零星采购/sp-9"
        })
      )
    ).toBe("/零星采购/sp-9");

    const pageSource = readFileSync(new URL("./ArchiveListPage.vue", import.meta.url), "utf8");
    expect(pageSource).toContain("<JgLedgerTable");
    expect(pageSource).toContain('pageId: "archive-ledger"');
    expect(pageSource).toContain("schemaVersion: 2");
    expect(pageSource).toContain("@sort-change=\"handleArchiveSortChange\"");
    expect(pageSource).not.toContain("ellipsis: true");
  });

  it("states file privacy, per-file package authorization, and audit rules", () => {
    expect(archiveRules).toEqual([
      "各类归档资料按相应业务流程办理，关联原单不重复上传",
      "付款凭证由出纳/财务上传并关联实际付款记录",
      "敏感文件必须经后台权限校验后生成短时效下载链接",
      "打包下载逐份校验权限，并写入审计日志"
    ]);
  });

  it("explains why archive files cannot be downloaded", () => {
    expect(archiveDownloadActionDisabledReason(archiveRow({ canDownload: true }))).toBe("");
    expect(
      archiveDownloadActionDisabledReason(
        archiveRow({ canDownload: false, disabledReason: "归档确认后开放下载" })
      )
    ).toBe("归档确认后开放下载");
    expect(archiveDownloadActionDisabledReason(archiveRow({ canDownload: false }))).toBe(
      "当前资料暂不可下载"
    );
  });

  it("offers inline preview for PDF and safe image files while keeping non-previewable files download-only", () => {
    expect(archiveFileCanPreview(archiveRow({ mimeType: "application/pdf" }))).toBe(true);
    expect(archiveFileCanPreview(archiveRow({ mimeType: "image/png", fileSource: "照片.pdf" }))).toBe(true);
    expect(archiveFileCanPreview(archiveRow({ mimeType: "image/png", fileSource: "付款凭证.png" }))).toBe(true);
    expect(archiveFileCanPreview(archiveRow({ mimeType: "image/jpeg", fileSource: "发票.jpg" }))).toBe(true);
    expect(archiveFileCanPreview(archiveRow({ mimeType: "application/zip", fileSource: "资料.zip" }))).toBe(false);
    expect(archiveFileCanPreview(archiveRow({ mimeType: "image/svg+xml", fileSource: "icon.svg" }))).toBe(false);
  });

  it("scrubs raw UUIDs and internal seed file IDs from archive display columns", () => {
    expect(isInternalArchiveIdentifier("1f8e8cc2-d616-4ceb-ae21-d9c6e28d8907")).toBe(true);
    expect(isInternalArchiveIdentifier("seed-file-payment-voucher-fk-2026-006")).toBe(true);
    expect(isInternalArchiveIdentifier("HT-2026-002")).toBe(false);

    expect(formatArchiveDocumentNo({
      documentNo: "1f8e8cc2-d616-4ceb-ae21-d9c6e28d8907",
      businessRef: "FK-2026-006"
    })).toBe("FK-2026-006");
    expect(formatArchiveDocumentNo({
      documentNo: "seed-file-payment-voucher-fk-2026-006",
      businessRef: "1f8e8cc2-d616-4ceb-ae21-d9c6e28d8907",
      contractNo: "HT-2026-002"
    })).toBe("HT-2026-002");
    expect(formatArchiveDocumentNo({
      documentNo: "seed-file-payment-voucher-fk-2026-006",
      businessRef: "1f8e8cc2-d616-4ceb-ae21-d9c6e28d8907"
    })).toBe("内部归档件");
    expect(formatArchiveDocumentNo({ documentNo: "HT-2026-002", businessRef: "FK-2026-006" })).toBe("HT-2026-002");

    expect(formatArchiveLastAction("2026/12/20 01:44:42")).toContain("更新于 2026-12-20");
    expect(formatArchiveLastAction("已归档确认")).toBe("已归档确认");
    expect(formatArchiveLastAction("")).toBe("—");
  });

  it("applies the package count and total size limits per selection", () => {
    expect(archivePackageSelectionMessage([])).toBe("请选择要打包下载的资料");
    expect(
      archivePackageSelectionMessage([
        archiveRow({ id: "pending", canDownload: false, fileSizeBytes: 1 })
      ])
    ).toBe("所选资料中有暂不可下载项，请取消选择后重试");
    expect(
      archivePackageSelectionMessage(
        Array.from({ length: archivePackageMaxFiles + 1 }, () =>
          archiveRow({ canDownload: true, fileSizeBytes: 1 })
        )
      )
    ).toBe(`单次最多打包 ${archivePackageMaxFiles} 份资料，请减少选择后重试`);
    expect(
      archivePackageSelectionMessage([
        archiveRow({ canDownload: true, fileSizeBytes: archivePackageMaxBytes }),
        archiveRow({ id: "extra", canDownload: true, fileSizeBytes: 1 })
      ])
    ).toBe("打包资料总量超过 200MB，请分批下载");
    expect(
      archivePackageSelectionMessage([
        archiveRow({ canDownload: true, fileSizeBytes: archivePackageMaxBytes })
      ])
    ).toBe("");
  });

  it("explains package authorization and audit without a password or reason form", () => {
    expect(archivePackageConfirmMessage(3)).toBe(
      "确认打包下载所选 3 份资料？系统将逐份校验当前单据可见权限、生成短时效下载包，并记录打包审计。"
    );
    expect(archivePackageSuccessMessage(3)).toBe("已打包下载 3 份资料，后台已记录打包审计。");
  });

  it("filters archive rows by project, contract, counterparty, type, date, and governance status", () => {
    const rows: ArchiveLedgerRow[] = [
      archiveRow({
        id: "pending-contract",
        project: "一号项目",
        documentType: "合同归档件",
        archiveStatus: "待确认",
        canDownload: false,
        disabledReason: "归档确认后开放下载",
        businessRef: "HT-001 / v1",
        contractNo: "HT-001",
        contractName: "钢材采购合同",
        counterpartyName: "四川钢材供应商",
        createdAt: "2026-07-01T01:00:00.000Z"
      }),
      archiveRow({
        id: "voucher",
        project: "二号项目",
        documentType: "付款凭证",
        archiveStatus: "已上传",
        canDownload: true,
        disabledReason: null,
        businessRef: "FK-001",
        contractNo: "HT-002",
        contractName: "幕墙分包合同",
        counterpartyName: "幕墙分包单位",
        createdAt: "2026-08-01T01:00:00.000Z"
      })
    ];

    expect(
      filterArchiveLedgerRows(rows, {
        ...emptyArchiveLedgerFilters(),
        project: "一号",
        contract: "HT-001",
        counterparty: "钢材",
        documentType: "合同",
        archiveStatus: "待",
        dateFrom: "2026-07-01",
        dateTo: "2026-07-31",
        keyword: "HT-001"
      }).map((row) => row.id)
    ).toEqual(["pending-contract"]);

    expect(
      filterArchiveLedgerRows(rows, {
        ...emptyArchiveLedgerFilters(),
        keyword: "幕墙"
      }).map((row) => row.id)
    ).toEqual(["voucher"]);

    expect(
      filterArchiveLedgerRows(rows, {
        ...emptyArchiveLedgerFilters(),
        dateFrom: "2026-07-15"
      }).map((row) => row.id)
    ).toEqual(["voucher"]);
  });

  it("keeps full project, type and status options available even after filtering narrows rows", () => {
    const projectOptions = buildArchiveSelectOptions(
      ["一号项目", "二号项目"],
      ["一号项目"],
      "一号项目"
    );
    expect(projectOptions.map((item) => item.value)).toEqual(["一号项目", "二号项目"]);

    const typeOptions = buildArchiveSelectOptions(
      ARCHIVE_DEFAULT_DOCUMENT_TYPES,
      ["零星材料付款发票"],
      "合同归档件"
    );
    expect(typeOptions.map((item) => item.value)).toContain("结算归档件");
    expect(typeOptions.map((item) => item.value)).toContain("零星材料付款发票");
    expect(ARCHIVE_DEFAULT_DOCUMENT_TYPES).not.toContain("零星采购申请审批单");
    expect(ARCHIVE_DEFAULT_DOCUMENT_TYPES).not.toContain("零星材料付款审批单");

    const statusOptions = buildArchiveSelectOptions(
      ARCHIVE_DEFAULT_STATUSES,
      ["已确认"],
      "已确认"
    );
    expect(statusOptions.map((item) => item.value)).toContain("待确认");
    expect(statusOptions.map((item) => item.value)).toContain("已入库");
    expect(statusOptions.map((item) => item.value)).toContain("已复核归档");
    expect(statusOptions.map((item) => item.value)).not.toContain("审批已完成");
    expect(statusOptions.map((item) => item.value)).toContain("有效发票");
    expect(statusOptions.map((item) => item.value)).not.toContain("已入账");
  });

  it("aligns payment voucher download/preview roles with backend (allowing contract_director/finance/management/project_manager, blocking non-privileged roles), gates audit log link, and aligns desktop checkboxes to top", () => {
    const paymentVoucher = archiveRow({
      id: "voucher-fk-2026-006",
      documentType: "付款凭证",
      businessRef: "FK-2026-006",
      targetPath: "/付款管理/pay-6",
      canDownload: true,
      disabledReason: null
    });
    const contractArchive = archiveRow({
      id: "contract-ht-2026-002",
      documentType: "合同归档件",
      businessRef: "HT-2026-002",
      targetPath: "/合同管理/c-2",
      canDownload: true,
      disabledReason: null
    });

    for (const allowedRole of [
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "comprehensive_director",
      "comprehensive_staff",
      "contract_director",
      "project_manager"
    ] as const) {
      expect(resolveEffectiveArchiveDownloadAccess(paymentVoucher, [allowedRole]).canDownload).toBe(true);
    }

    for (const applicantOrApproverRole of [
      "engineering_foreman",
      "material_staff",
      "budget_staff",
      "contract_staff",
      "employee"
    ] as const) {
      // 后端已按业务参与者/冻结审批人给出权威 canDownload=true，前端不再用静态 10 岗名单覆写阻断
      const allowedByBackend = resolveEffectiveArchiveDownloadAccess(paymentVoucher, [applicantOrApproverRole]);
      expect(allowedByBackend).toEqual({ canDownload: true, disabledReason: null });
    }

    const backendDeniedPaymentVoucher = archiveRow({
      id: "voucher-fk-2026-002",
      documentType: "付款凭证",
      businessRef: "FK-2026-002",
      targetPath: "/付款管理/p-2",
      canDownload: false,
      disabledReason: "当前账号无权下载该付款凭证"
    });
    expect(
      resolveEffectiveArchiveDownloadAccess(backendDeniedPaymentVoucher, ["finance_director"])
    ).toEqual({
      canDownload: false,
      disabledReason: "当前账号无权下载该付款凭证"
    });
    expect(
      resolveEffectiveArchiveDownloadAccess(
        { ...backendDeniedPaymentVoucher, disabledReason: null },
        ["employee"]
      )
    ).toEqual({
      canDownload: false,
      disabledReason: "当前资料暂不可下载"
    });

    expect(resolveEffectiveArchiveDownloadAccess(contractArchive, ["contract_director"]).canDownload).toBe(true);

    const pageSource = readFileSync(new URL("./ArchiveListPage.vue", import.meta.url), "utf8");
    expect(pageSource).toContain('v-if="canViewAuditLogs"');
    expect(pageSource).toContain('navigationEntryRoleKeys("audit_logs")');
    expect(pageSource).toContain("resolveEffectiveArchiveDownloadAccess");
    expect(pageSource).toMatch(/td\.t-table__cell--selectable[\s\S]*?vertical-align:\s*top;/u);
  });
});

function archiveRow(overrides: Partial<ArchiveLedgerRow>): ArchiveLedgerRow {
  return {
    id: "archive",
    documentNo: "ZL-001",
    fileId: "file-1",
    mimeType: "application/pdf",
    documentType: "合同归档件",
    businessRef: "HT-001",
    project: "项目",
    contractNo: "HT-001",
    contractName: "合同",
    counterpartyName: "单位",
    fileSource: "归档.pdf",
    fileSizeBytes: 1024,
    canDownload: true,
    disabledReason: null,
    archiveStatus: "已确认",
    statusTone: "success",
    uploadDepartment: "合同部",
    confirmedBy: "合同主管",
    lastAction: "2026-07-08",
    createdAt: "2026-07-08T01:00:00.000Z",
    ...overrides
  };
}
