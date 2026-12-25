import type { RoleKey } from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import { formatBeijingDateTime } from "../../lib/date-display";
import { isPdfFile, isSafeInlineImage } from "../../lib/inline-file-gallery";

export type ArchiveTone = "default" | "primary" | "warning" | "success";

export interface ArchiveFilterField {
  key: keyof ArchiveLedgerFilters;
  label: string;
  placeholder: string;
  type: "select" | "keyword" | "date";
}

export interface ArchiveSummaryItem {
  label: string;
  value: string;
  tone: ArchiveTone;
}

export interface ArchiveLedgerRow {
  contractRelationshipLabel?: string;
  id: string;
  documentNo: string;
  fileId: string;
  mimeType?: string;
  documentType: string;
  businessRef: string;
  project: string;
  contractId?: string;
  contractNo?: string;
  contractName?: string;
  counterpartyName?: string;
  fileSource: string;
  fileSizeBytes: number;
  canDownload: boolean;
  disabledReason: string | null;
  archiveStatus: string;
  statusTone: ArchiveTone;
  uploadDepartment: string;
  uploadedByName?: string;
  confirmedBy: string;
  lastAction: string;
  createdAt?: string;
  targetPath?: string | null;
}

export interface ArchiveLedgerFilters {
  project: string;
  contract: string;
  counterparty: string;
  documentType: string;
  archiveStatus: string;
  dateFrom: string;
  dateTo: string;
  keyword: string;
}

export const archiveFilterFields: ArchiveFilterField[] = [
  { key: "project", label: "项目", placeholder: "全部项目", type: "select" },
  { key: "contract", label: "合同", placeholder: "合同编号或名称", type: "keyword" },
  { key: "counterparty", label: "单位名称", placeholder: "相对方名称", type: "keyword" },
  { key: "documentType", label: "资料类型", placeholder: "全部类型", type: "select" },
  { key: "archiveStatus", label: "归档状态", placeholder: "全部状态", type: "select" },
  { key: "dateFrom", label: "开始日期", placeholder: "2026-01-01", type: "date" },
  { key: "dateTo", label: "结束日期", placeholder: "2026-12-31", type: "date" },
  { key: "keyword", label: "关键词", placeholder: "业务编号/文件名称/上传人", type: "keyword" }
];

export const archiveSummaryItems: ArchiveSummaryItem[] = [
  { label: "全部资料", value: "0", tone: "default" },
  { label: "合同归档件", value: "0", tone: "primary" },
  { label: "结算归档件", value: "0", tone: "primary" },
  { label: "付款凭证", value: "0", tone: "success" },
  { label: "待确认", value: "0", tone: "warning" }
];

export const ARCHIVE_LEDGER_DEFAULT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const ARCHIVE_ROW_SELECT_COLUMN: PrimaryTableCol<ArchiveLedgerRow> = {
  colKey: "row-select",
  type: "multiple",
  width: 52,
  align: "center",
  fixed: "left",
  resizable: false
};

export const ARCHIVE_LEDGER_COLUMN_DEFINITIONS: readonly JgLedgerColumnDefinition<ArchiveLedgerRow>[] = [
  {
    key: "documentNo",
    label: "资料编号",
    required: true,
    defaultWidth: 168,
    minWidth: 148,
    cellRole: "code",
    sortable: true
  },
  {
    key: "contractRelationshipLabel",
    label: "合同分类",
    defaultVisible: false,
    defaultWidth: 124,
    minWidth: 108,
    cellRole: "short"
  },
  {
    key: "contractName",
    label: "合同",
    defaultWidth: 220,
    minWidth: 168,
    cellRole: "full-name"
  },
  {
    key: "counterpartyName",
    label: "单位名称",
    defaultWidth: 200,
    minWidth: 160,
    cellRole: "full-name"
  },
  {
    key: "documentType",
    label: "资料类型",
    defaultWidth: 132,
    minWidth: 112,
    cellRole: "short",
    sortable: true
  },
  {
    key: "businessRef",
    label: "关联业务",
    defaultWidth: 180,
    minWidth: 152,
    cellRole: "code"
  },
  {
    key: "project",
    label: "项目",
    defaultWidth: 220,
    minWidth: 168,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "fileSource",
    label: "文件来源",
    defaultWidth: 240,
    minWidth: 180,
    cellRole: "full-name"
  },
  {
    key: "archiveStatus",
    label: "归档状态",
    defaultWidth: 104,
    minWidth: 96,
    cellRole: "short"
  },
  {
    key: "uploadDepartment",
    label: "上传部门",
    defaultVisible: false,
    defaultWidth: 128,
    minWidth: 112,
    cellRole: "short"
  },
  {
    key: "uploadedByName",
    label: "上传人",
    defaultVisible: false,
    defaultWidth: 112,
    minWidth: 96,
    cellRole: "short"
  },
  {
    key: "confirmedBy",
    label: "确认/入账人",
    defaultVisible: false,
    defaultWidth: 120,
    minWidth: 104,
    cellRole: "short"
  },
  {
    key: "createdAt",
    label: "上传/归档时间",
    defaultWidth: 168,
    minWidth: 152,
    cellRole: "time",
    sortable: true
  },
  {
    key: "lastAction",
    label: "最近操作",
    defaultVisible: false,
    defaultWidth: 200,
    minWidth: 160,
    cellRole: "full-name"
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 236,
    minWidth: 196,
    cellRole: "actions",
    resizable: false
  }
];

export const archiveLedgerColumns: PrimaryTableCol<ArchiveLedgerRow>[] = [
  ARCHIVE_ROW_SELECT_COLUMN,
  ...ARCHIVE_LEDGER_COLUMN_DEFINITIONS.map((column): PrimaryTableCol<ArchiveLedgerRow> => ({
    colKey: column.key,
    title: column.label,
    width: column.defaultWidth,
    minWidth: column.minWidth,
    fixed: column.fixed,
    ellipsis: false,
    ...(column.sortable ? { sorter: column.sortable } : {})
  }))
];

export function resolveNextArchiveTableSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null,
  defaultSort: PersonalTableSort = ARCHIVE_LEDGER_DEFAULT_SORT
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? defaultSort;
  if (
    prev.key === defaultSort.key &&
    prev.direction === "desc" &&
    defaultSort.direction === "desc"
  ) {
    return { key: defaultSort.key, direction: "asc" };
  }
  return { ...defaultSort };
}

export function sortArchiveLedgerRows(
  rows: readonly ArchiveLedgerRow[],
  sort: PersonalTableSort | null
): ArchiveLedgerRow[] {
  const effectiveSort = sort ?? ARCHIVE_LEDGER_DEFAULT_SORT;
  const factor = effectiveSort.direction === "asc" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      let diff = 0;
      if (effectiveSort.key === "createdAt") {
        const leftMs = parseTimestampMs(left.row.createdAt);
        const rightMs = parseTimestampMs(right.row.createdAt);
        if (leftMs === null && rightMs === null) diff = 0;
        else if (leftMs === null) diff = 1;
        else if (rightMs === null) diff = -1;
        else diff = (leftMs - rightMs) * factor;
      } else {
        const leftText = readArchiveSortText(left.row, effectiveSort.key);
        const rightText = readArchiveSortText(right.row, effectiveSort.key);
        diff = leftText.localeCompare(rightText, "zh-Hans-CN", { numeric: true }) * factor;
      }
      return diff !== 0 ? diff : left.index - right.index;
    })
    .map(({ row }) => row);
}

export function formatArchiveDateTime(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed === "-" || trimmed === "—") return "—";
  return formatBeijingDateTime(trimmed);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTERNAL_FILE_ID_PATTERN = /^(?:seed-file-|file-|tmp-|blob-)/i;

export function isInternalArchiveIdentifier(value: string | null | undefined): boolean {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return false;
  return UUID_PATTERN.test(trimmed) || INTERNAL_FILE_ID_PATTERN.test(trimmed);
}

/** 屏蔽资料编号列中裸露的 UUID 与内部文件 ID，优先展示业务单号或友好归档标识。 */
export function formatArchiveDocumentNo(
  row: Pick<ArchiveLedgerRow, "documentNo" | "businessRef" | "contractNo">
): string {
  const docNo = (row.documentNo ?? "").trim();
  if (docNo && !isInternalArchiveIdentifier(docNo)) return docNo;
  const businessRef = (row.businessRef ?? "").trim();
  if (businessRef && !isInternalArchiveIdentifier(businessRef)) return businessRef;
  const contractNo = (row.contractNo ?? "").trim();
  if (contractNo && !isInternalArchiveIdentifier(contractNo)) return contractNo;
  return "内部归档件";
}

/** 将资料库“最近操作”里的裸时间戳格式化为北京时区可读时间。 */
export function formatArchiveLastAction(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed === "-" || trimmed === "—") return "—";
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)?$/.test(trimmed)) {
    const normalized = trimmed.replaceAll("/", "-");
    const formatted = formatBeijingDateTime(normalized);
    if (formatted !== "—") return `更新于 ${formatted}`;
  }
  return trimmed;
}

function parseTimestampMs(value: string | null | undefined): number | null {
  if (!value || !value.trim()) return null;
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function readArchiveSortText(row: ArchiveLedgerRow, key: string): string {
  if (key === "documentNo") return row.documentNo ?? "";
  if (key === "documentType") return row.documentType ?? "";
  if (key === "project") return row.project ?? "";
  return "";
}

export const archiveRules = [
  "各类归档资料按相应业务流程办理，关联原单不重复上传",
  "付款凭证由出纳/财务上传并关联实际付款记录",
  "敏感文件必须经后台权限校验后生成短时效下载链接",
  "打包下载逐份校验权限，并写入审计日志"
];

export const archivePackageMaxFiles = 50;
export const archivePackageMaxBytes = 200 * 1024 * 1024;

export const ARCHIVE_DEFAULT_DOCUMENT_TYPES = [
  "合同归档件",
  "结算归档件",
  "付款凭证",
  "历史接管资料",
  "零星材料付款凭证",
  "零星采购发票"
] as const;

export const ARCHIVE_DEFAULT_STATUSES = [
  "待确认",
  "已确认",
  "已上传",
  "已入库",
  "已复核归档",
  "审批已完成",
  "有效发票",
  "证据已冻结",
  "无票已确认",
  "票据异常已确认",
  "收货复核已通过",
  "采购已完成"
] as const;

export function buildArchiveSelectOptions(
  baseValues: readonly string[],
  seenValues: Iterable<string>,
  selectedValue: string
): Array<{ label: string; value: string }> {
  const ordered = new Set<string>();
  const trimmedSelected = selectedValue.trim();
  if (trimmedSelected) ordered.add(trimmedSelected);
  for (const value of baseValues) {
    const trimmed = value.trim();
    if (trimmed) ordered.add(trimmed);
  }
  for (const value of seenValues) {
    const trimmed = value.trim();
    if (trimmed) ordered.add(trimmed);
  }
  return [...ordered].map((value) => ({ label: value, value }));
}

export function emptyArchiveLedgerFilters(): ArchiveLedgerFilters {
  return {
    project: "",
    contract: "",
    counterparty: "",
    documentType: "",
    archiveStatus: "",
    dateFrom: "",
    dateTo: "",
    keyword: ""
  };
}

export function filterArchiveLedgerRows(
  rows: ArchiveLedgerRow[],
  filters: ArchiveLedgerFilters
): ArchiveLedgerRow[] {
  const keyword = normalize(filters.keyword);
  const contract = normalize(filters.contract);
  const counterparty = normalize(filters.counterparty);
  return rows.filter((row) => {
    const contractText = normalize(`${row.contractNo ?? ""} ${row.contractName ?? ""}`);
    const matchesKeyword =
      !keyword ||
      [
        row.documentNo,
        row.documentType,
        row.businessRef,
        row.project,
        row.fileSource,
        row.archiveStatus,
        row.uploadDepartment,
        row.uploadedByName ?? "",
        row.confirmedBy,
        contractText,
        normalize(row.counterpartyName ?? "")
      ].some((value) => normalize(value).includes(keyword));
    const createdAt = row.createdAt ? Date.parse(row.createdAt) : Number.NaN;

    return (
      includesText(row.project, filters.project) &&
      (!contract || contractText.includes(contract)) &&
      (!counterparty || normalize(row.counterpartyName ?? "").includes(counterparty)) &&
      includesText(row.documentType, filters.documentType) &&
      includesText(row.archiveStatus, filters.archiveStatus) &&
      matchesDateFrom(createdAt, filters.dateFrom) &&
      matchesDateTo(createdAt, filters.dateTo) &&
      matchesKeyword
    );
  });
}

export const ARCHIVE_PAYMENT_DOWNLOAD_ROLE_KEYS = new Set<RoleKey>([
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
]);

export function isPaymentArchiveRow(
  row: Pick<ArchiveLedgerRow, "id" | "documentType" | "targetPath">
): boolean {
  return (
    row.documentType === "付款凭证" ||
    row.documentType === "付款凭证 PDF" ||
    row.documentType === "付款PDF留档" ||
    row.id.startsWith("voucher-") ||
    Boolean(row.targetPath?.startsWith("/付款管理/"))
  );
}

export function resolveEffectiveArchiveDownloadAccess(
  row: Pick<ArchiveLedgerRow, "id" | "documentType" | "targetPath" | "canDownload" | "disabledReason">,
  actorRoleKeys: readonly RoleKey[] | undefined
): { canDownload: boolean; disabledReason: string | null } {
  if (!row.canDownload) {
    return {
      canDownload: false,
      disabledReason: row.disabledReason ?? "当前资料暂不可下载"
    };
  }
  if (isPaymentArchiveRow(row)) {
    const hasPaymentReadRole = (actorRoleKeys ?? []).some((role) =>
      ARCHIVE_PAYMENT_DOWNLOAD_ROLE_KEYS.has(role)
    );
    if (!hasPaymentReadRole) {
      return {
        canDownload: false,
        disabledReason: "当前账号岗位无权预览或下载该付款档案（需财务、合同部主管、综合部主管、项目经理或管理层权限）"
      };
    }
  }
  return {
    canDownload: true,
    disabledReason: null
  };
}

export function archiveDownloadActionDisabledReason(row: Pick<ArchiveLedgerRow, "canDownload" | "disabledReason">): string {
  if (row.canDownload) return "";
  return row.disabledReason ?? "当前资料暂不可下载";
}

export function archiveFileCanPreview(row: Pick<ArchiveLedgerRow, "mimeType" | "fileSource">): boolean {
  return (
    isPdfFile(row.fileSource, row.mimeType) ||
    isSafeInlineImage(row.fileSource, row.mimeType)
  );
}

export function archivePackageSelectionMessage(
  rows: Array<Pick<ArchiveLedgerRow, "canDownload" | "fileSizeBytes">>
): string {
  if (rows.length === 0) return "请选择要打包下载的资料";
  if (rows.some((row) => !row.canDownload)) {
    return "所选资料中有暂不可下载项，请取消选择后重试";
  }
  if (rows.length > archivePackageMaxFiles) {
    return `单次最多打包 ${archivePackageMaxFiles} 份资料，请减少选择后重试`;
  }
  const totalBytes = rows.reduce((total, row) => total + Math.max(0, row.fileSizeBytes), 0);
  if (totalBytes > archivePackageMaxBytes) {
    return "打包资料总量超过 200MB，请分批下载";
  }
  return "";
}

export function archivePackageConfirmMessage(count: number): string {
  return `确认打包下载所选 ${count} 份资料？系统将逐份校验当前单据可见权限、生成短时效下载包，并记录打包审计。`;
}

export function archivePackageSuccessMessage(count: number): string {
  return `已打包下载 ${count} 份资料，后台已记录打包审计。`;
}

function includesText(value: string, query: string) {
  const normalizedQuery = normalize(query);
  return !normalizedQuery || normalize(value).includes(normalizedQuery);
}

function matchesDateFrom(createdAt: number, dateFrom: string) {
  if (!dateFrom.trim()) return true;
  const boundary = Date.parse(`${dateFrom.trim()}T00:00:00+08:00`);
  return Number.isNaN(boundary) || Number.isNaN(createdAt) || createdAt >= boundary;
}

function matchesDateTo(createdAt: number, dateTo: string) {
  if (!dateTo.trim()) return true;
  const boundary = Date.parse(`${dateTo.trim()}T23:59:59.999+08:00`);
  return Number.isNaN(boundary) || Number.isNaN(createdAt) || createdAt <= boundary;
}

function normalize(value: string) {
  return value.trim().toLowerCase();
}
