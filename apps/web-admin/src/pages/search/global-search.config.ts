import {
  ARCHIVE_READ_ROLE_KEYS,
  hasNavigationEntryAccess,
  type ContractRelationshipLedgerRow,
  type RoleKey
} from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import type { BusinessSummaryTone } from "../../components/business-status-summary.config";
import type {
  ArchiveListReadModel,
  ContractLedgerListReadModel,
  PaymentLedgerListReadModel,
  SettlementLedgerListReadModel
} from "../../api/core-flow-read.api";
import type { ExpenseClaimLedgerRow } from "../../api/expense-claim.api";
import type { ProcurementListItem } from "../../api/general-procurement.api";
import type { SpotProcurementListItemReadModel } from "../../api/spot-procurement.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import {
  resolveArchiveBusinessRecordRoute,
  stringifyRouteLocation
} from "../../lib/business-record-route";
import { formatBeijingDateTime } from "../../lib/date-display";
import { centsTextToYuanText } from "../../lib/money";
import {
  buildSearchablePinyinIndex,
  matchesSearchTermsWithPinyin
} from "./global-search-pinyin";

export type GlobalSearchType =
  | "合同"
  | "结算"
  | "付款"
  | "费用报销"
  | "零星采购"
  | "综合采购"
  | "资料";

export type GlobalSearchArchiveRow = ArchiveListReadModel["rows"][number] & {
  contractId?: string;
  createdAt?: string;
  targetPath?: string | null;
};

export interface GlobalSearchSources {
  relationships?: ContractRelationshipLedgerRow[];
  contracts: ContractLedgerListReadModel["rows"];
  settlements: SettlementLedgerListReadModel["rows"];
  payments: PaymentLedgerListReadModel["rows"];
  expenseClaims?: ExpenseClaimLedgerRow[];
  spotProcurements?: SpotProcurementListItemReadModel[];
  generalProcurements?: ProcurementListItem[];
  archives: GlobalSearchArchiveRow[];
}

export function resolveAllowedGlobalSearchSections(
  roleKeys: readonly RoleKey[] | undefined,
  globalRoleKeys: readonly RoleKey[] = []
): GlobalSearchType[] {
  const allowed: GlobalSearchType[] = [];
  if (hasNavigationEntryAccess("ledger_contract", roleKeys, globalRoleKeys)) {
    allowed.push("合同");
  }
  if (hasNavigationEntryAccess("ledger_settlement", roleKeys, globalRoleKeys)) {
    allowed.push("结算");
  }
  if (hasNavigationEntryAccess("ledger_payment", roleKeys, globalRoleKeys)) {
    allowed.push("付款");
  }
  if (hasNavigationEntryAccess("expense_claim_workbench", roleKeys, globalRoleKeys)) {
    allowed.push("费用报销");
  }
  if (hasNavigationEntryAccess("spot_procurement_workbench", roleKeys, globalRoleKeys)) {
    allowed.push("零星采购");
  }
  if (hasNavigationEntryAccess("general_procurement_request", roleKeys, globalRoleKeys)) {
    allowed.push("综合采购");
  }
  const combinedRoles = [...(roleKeys ?? []), ...globalRoleKeys];
  if (combinedRoles.some((role) => (ARCHIVE_READ_ROLE_KEYS as readonly string[]).includes(role))) {
    allowed.push("资料");
  }
  return allowed;
}

function formatSearchMoney(yuan: string | null | undefined, cents: string | null | undefined): string {
  const cleanYuan = cleanSearchPart(yuan);
  if (cleanYuan) return `¥${cleanYuan}`;
  const cleanCents = cleanSearchPart(cents);
  if (!cleanCents) return "";
  try {
    return `¥${centsTextToYuanText(cleanCents)}`;
  } catch {
    return "";
  }
}

function resolveSearchYuanValue(
  yuan: string | null | undefined,
  cents: string | null | undefined
): string | null {
  const cleanYuan = cleanSearchPart(yuan);
  if (cleanYuan) return cleanYuan;
  const cleanCents = cleanSearchPart(cents);
  if (!cleanCents) return null;
  try {
    return centsTextToYuanText(cleanCents);
  } catch {
    return null;
  }
}

function resolveSearchStatusTone(
  status: string | null | undefined,
  explicitTone?: string | null
): BusinessSummaryTone {
  if (
    explicitTone === "default" ||
    explicitTone === "primary" ||
    explicitTone === "warning" ||
    explicitTone === "danger" ||
    explicitTone === "success"
  ) {
    return explicitTone;
  }
  const text = cleanSearchPart(status);
  if (!text) return "default";
  if (/退回|驳回|作废|逾期|超期|红警|拒绝|失败|冲销/u.test(text)) return "danger";
  if (/已生效|已确认|已完成|已通过|已付清|已实付|已归档|有效/u.test(text)) return "success";
  if (/待|未付|部分|暂缓|核对/u.test(text)) return "warning";
  if (/审批中|办理中|进行中|会签|流转/u.test(text)) return "primary";
  return "default";
}

export interface GlobalSearchItem {
  id: string;
  type: GlobalSearchType;
  title: string;
  subtitle: string;
  summary?: string;
  payerName?: string;
  payeeName?: string;
  payerLabel?: string;
  payeeLabel?: string;
  allowSingleSide?: boolean;
  amountValue?: string | null;
  project: string;
  status: string;
  statusTone?: BusinessSummaryTone;
  updatedAt: string;
  targetPath: string;
  keywords: string;
}

export const GLOBAL_SEARCH_DEFAULT_SORT: PersonalTableSort = {
  key: "updatedAt",
  direction: "desc"
};

export const GLOBAL_SEARCH_COLUMN_DEFINITIONS: readonly JgLedgerColumnDefinition<GlobalSearchItem>[] = [
  {
    key: "type",
    label: "类型",
    defaultWidth: 88,
    minWidth: 76,
    cellRole: "short",
    sortable: true
  },
  {
    key: "title",
    label: "业务编号/文件",
    required: true,
    defaultWidth: 196,
    minWidth: 160,
    cellRole: "code",
    sortable: true
  },
  {
    key: "subtitle",
    label: "说明",
    defaultWidth: 320,
    minWidth: 220,
    cellRole: "summary"
  },
  {
    key: "project",
    label: "项目",
    defaultWidth: 200,
    minWidth: 148,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "status",
    label: "当前状态",
    defaultWidth: 132,
    minWidth: 112,
    cellRole: "short",
    sortable: true
  },
  {
    key: "updatedAt",
    label: "更新时间",
    defaultWidth: 168,
    minWidth: 148,
    cellRole: "time",
    sortable: true
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 100,
    minWidth: 88,
    cellRole: "actions",
    resizable: false
  }
];

export const globalSearchColumns: PrimaryTableCol<GlobalSearchItem>[] =
  GLOBAL_SEARCH_COLUMN_DEFINITIONS.map((column): PrimaryTableCol<GlobalSearchItem> => ({
    colKey: column.key,
    title: column.label,
    width: column.defaultWidth,
    minWidth: column.minWidth,
    fixed: column.fixed,
    ellipsis: false,
    ...(column.sortable ? { sorter: column.sortable } : {})
  }));

function cleanSearchPart(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = String(value).trim();
  return text && text !== "undefined" && text !== "null" ? text : "";
}

function joinSearchParts(parts: Array<string | number | null | undefined>): string {
  return parts.map(cleanSearchPart).filter(Boolean).join(" · ");
}

function joinSearchKeywords(parts: Array<string | number | null | undefined>): string {
  return parts.map(cleanSearchPart).filter(Boolean).join(" ");
}

export function buildGlobalSearchItems(input: GlobalSearchSources): GlobalSearchItem[] {
  return [
    ...(input.relationships ?? [])
      .filter((row) => !row.detailPath.startsWith("/合同管理/") && !row.detailPath.startsWith("/结算管理/") && !row.detailPath.startsWith("/付款管理/"))
      .map((row): GlobalSearchItem => ({
        id: `relationship:${row.section}:${row.id}`,
        type: row.section === "contracts" ? "合同" : row.section === "settlements" ? "结算" : "付款",
        title: row.reference,
        subtitle: joinSearchParts([row.relationshipLabel, row.signingParty, row.counterparty]),
        summary: joinSearchParts([row.relationshipLabel, row.name, row.accountingEffect]) || undefined,
        payerName: cleanSearchPart(row.signingParty) || undefined,
        payeeName: cleanSearchPart(row.counterparty) || undefined,
        payerLabel: row.section === "payments" ? "付款方" : "甲方",
        payeeLabel: row.section === "payments" ? "收款方" : "乙方",
        amountValue: resolveSearchYuanValue(row.amountYuan, row.amountCents),
        project: row.projectName,
        status: row.statusLabel,
        statusTone: resolveSearchStatusTone(row.statusLabel),
        updatedAt: row.occurredAt,
        targetPath: row.detailPath,
        keywords: joinSearchKeywords([row.relationshipLabel, row.name, row.accountingEffect])
      })),
    ...input.contracts.map((row): GlobalSearchItem => {
      const directVersion = (row.originalSignedNumberState === "available" || row.originalSignedNumberState === "unavailable") &&
        row.contractId && row.contractVersionId
        ? `${encodeURIComponent(row.contractId)}?versionId=${encodeURIComponent(row.contractVersionId)}`
        : null;
      return {
        id: `contract:${directVersion ?? row.id}`,
        type: "合同",
        title: row.contractNo,
        subtitle: joinSearchParts([
          row.contractRelationshipLabel ?? "待确认分类",
          row.name,
          row.counterparty,
          cleanSearchPart(row.amount) || "—"
        ]),
        summary: joinSearchParts([row.contractRelationshipLabel ?? "待确认分类", row.name]) || undefined,
        payerName: cleanSearchPart(row.signingParty) || undefined,
        payeeName: cleanSearchPart(row.counterparty) || undefined,
        payerLabel: "甲方",
        payeeLabel: "乙方",
        amountValue: resolveSearchYuanValue(row.amountYuan ?? row.amount, undefined),
        project: row.project,
        status: row.currentNode,
        statusTone: resolveSearchStatusTone(row.currentNode, row.nodeTone),
        updatedAt: row.updatedAt,
        targetPath: `/合同管理/${directVersion ?? encodeURIComponent(row.id)}`,
        keywords: joinSearchKeywords([
          row.contractNo,
          row.name,
          row.signingParty,
          row.counterparty,
          row.project,
          row.amount,
          row.currentNode,
          row.pendingOwner,
          row.nextAction
        ])
      };
    }),
    ...input.settlements.map((row): GlobalSearchItem => {
      const settlementRow = row as typeof row & { signingParty?: string | null };
      return {
        id: `settlement:${row.id}`,
        type: "结算",
        title: row.settlementNo,
        subtitle: joinSearchParts([
          row.contractRelationshipLabel ?? "待确认分类",
          row.contractNo,
          row.period,
          cleanSearchPart(row.amount) || "—"
        ]),
        summary: joinSearchParts([
          row.contractRelationshipLabel ?? "待确认分类",
          row.contractName || row.contractNo,
          row.period
        ]) || undefined,
        payerName: cleanSearchPart(settlementRow.signingParty) || undefined,
        payeeName: cleanSearchPart(row.counterparty) || undefined,
        payerLabel: "甲方",
        payeeLabel: "乙方",
        amountValue: resolveSearchYuanValue(row.amount, undefined),
        project: row.project,
        status: row.currentNode,
        statusTone: resolveSearchStatusTone(row.currentNode, row.nodeTone),
        updatedAt: row.updatedAt,
        targetPath: `/结算管理/${encodeURIComponent(row.id)}`,
        keywords: joinSearchKeywords([
          row.settlementNo,
          row.contractNo,
          row.contractName,
          settlementRow.signingParty,
          row.counterparty,
          row.project,
          row.period,
          row.amount,
          row.currentNode,
          row.pendingOwner,
          row.nextAction
        ])
      };
    }),
    ...input.payments.map((row): GlobalSearchItem => {
      const paymentRow = row as typeof row & {
        signingParty?: string | null;
        counterparty?: string | null;
      };
      const requestedAmount = cleanSearchPart(row.requestedAmount);
      return {
        id: `payment:${row.id}`,
        type: "付款",
        title: row.paymentNo,
        subtitle: joinSearchParts([
          row.contractRelationshipLabel ?? "待确认分类",
          row.settlementNo,
          requestedAmount ? `申请 ${requestedAmount}` : "",
          row.paymentStatus
        ]),
        summary: joinSearchParts([
          row.contractRelationshipLabel ?? "待确认分类",
          row.paymentMatter || row.contractName || row.settlementNo,
          row.paymentStatus
        ]) || undefined,
        payerName:
          cleanSearchPart(paymentRow.signingParty) ||
          cleanSearchPart(row.plannedPayerAccountNameSnapshot) ||
          cleanSearchPart(row.plannedFundAccountLabel) ||
          undefined,
        payeeName: cleanSearchPart(paymentRow.counterparty) || undefined,
        payerLabel: "付款方",
        payeeLabel: "收款方",
        amountValue: resolveSearchYuanValue(row.requestedAmount, undefined),
        project: row.project,
        status: row.approvalStatus,
        statusTone: resolveSearchStatusTone(row.approvalStatus, row.approvalTone),
        updatedAt: row.updatedAt,
        targetPath: `/付款管理/${encodeURIComponent(row.id)}`,
        keywords: joinSearchKeywords([
          row.paymentNo,
          row.settlementNo,
          row.contractName,
          row.paymentMatter,
          paymentRow.signingParty,
          paymentRow.counterparty,
          row.project,
          row.requestedAmount,
          row.approvalStatus,
          row.paymentStatus,
          row.pendingOwner,
          row.nextAction
        ])
      };
    }),
    ...(input.expenseClaims ?? []).map((row): GlobalSearchItem => {
      const amount = formatSearchMoney(row.requestedAmountYuan, row.requestedAmountCents);
      const statusText = cleanSearchPart(row.statusLabel) || cleanSearchPart(row.status) || "—";
      return {
        id: `expense:${row.id}`,
        type: "费用报销",
        title: row.code,
        subtitle: joinSearchParts([
          row.claimTypeLabel || "费用报销",
          row.categoryLabel,
          row.reason,
          row.payeeName,
          amount
        ]),
        summary: joinSearchParts([row.claimTypeLabel || "费用报销", row.categoryLabel, row.reason]) || undefined,
        payerName: cleanSearchPart(row.companyName) || undefined,
        payeeName: cleanSearchPart(row.payeeName) || cleanSearchPart(row.applicantName) || undefined,
        payerLabel: "归属公司",
        payeeLabel: "收款方",
        amountValue: resolveSearchYuanValue(row.requestedAmountYuan, row.requestedAmountCents),
        project: cleanSearchPart(row.projectName) || cleanSearchPart(row.companyName) || "公司日常",
        status: statusText,
        statusTone: resolveSearchStatusTone(statusText),
        updatedAt: row.updatedAt,
        targetPath: `/费用与报销/${encodeURIComponent(row.id)}`,
        keywords: joinSearchKeywords([
          row.code,
          row.claimTypeLabel,
          row.categoryLabel,
          row.reason,
          row.projectName,
          row.companyName,
          row.applicantName,
          row.handledByName,
          row.payeeName,
          amount,
          row.statusLabel,
          row.currentNodeName,
          row.pendingApproverNames,
          ...(row.currentHandlerNames ?? [])
        ])
      };
    }),
    ...(input.spotProcurements ?? []).map((row): GlobalSearchItem => {
      const est = cleanSearchPart(row.estimatedTotalAmount);
      const statusText = cleanSearchPart(row.statusLabel) || cleanSearchPart(row.status) || "—";
      return {
        id: `spot:${row.id}`,
        type: "零星采购",
        title: row.code,
        subtitle: joinSearchParts([
          row.receiptWorkbench?.materialSummary,
          row.reason,
          row.supplierName,
          est ? `预计 ${est}` : ""
        ]),
        summary: joinSearchParts([row.receiptWorkbench?.materialSummary, row.reason]) || undefined,
        payeeName: cleanSearchPart(row.supplierName) || undefined,
        payeeLabel: "供应商",
        allowSingleSide: true,
        amountValue: resolveSearchYuanValue(row.estimatedTotalAmount, undefined),
        project: cleanSearchPart(row.project?.name) || "—",
        status: statusText,
        statusTone: resolveSearchStatusTone(statusText),
        updatedAt: row.updatedAt,
        targetPath: `/零星采购/${encodeURIComponent(row.id)}`,
        keywords: joinSearchKeywords([
          row.code,
          row.project?.name,
          row.project?.code,
          row.receiptWorkbench?.materialSummary,
          row.reason,
          row.supplierName,
          row.applicationName,
          row.applicant?.name,
          row.handler?.name,
          est,
          row.statusLabel,
          row.approval?.currentNodeName,
          ...(row.currentHandlerNames ?? [])
        ])
      };
    }),
    ...(input.generalProcurements ?? []).map((row): GlobalSearchItem => {
      const est = cleanSearchPart(row.estimatedAmount);
      const amount = formatSearchMoney(undefined, row.requestedAmountCents);
      const statusText = cleanSearchPart(row.statusLabel) || cleanSearchPart(row.status) || "—";
      return {
        id: `general:${row.id}`,
        type: "综合采购",
        title: row.code,
        subtitle: joinSearchParts([
          row.categoryLabel,
          row.reason,
          row.supplierName,
          est ? `预计 ${est}` : amount
        ]),
        summary: joinSearchParts([row.categoryLabel, row.reason]) || undefined,
        payerName: cleanSearchPart(row.companyName) || undefined,
        payeeName: cleanSearchPart(row.supplierName) || undefined,
        payerLabel: "归属公司",
        payeeLabel: "供应商",
        allowSingleSide: !cleanSearchPart(row.supplierName),
        amountValue: resolveSearchYuanValue(row.estimatedAmount, row.requestedAmountCents),
        project: cleanSearchPart(row.projectName) || cleanSearchPart(row.companyName) || "公司日常",
        status: statusText,
        statusTone: resolveSearchStatusTone(statusText),
        updatedAt: row.updatedAt,
        targetPath: `/综合采购申请/${encodeURIComponent(row.id)}`,
        keywords: joinSearchKeywords([
          row.code,
          row.projectName,
          row.companyName,
          row.categoryLabel,
          row.reason,
          row.applicantName,
          row.supplierName,
          est,
          amount,
          row.statusLabel,
          row.currentNodeName,
          row.pendingApproverNames,
          ...(row.currentHandlerNames ?? [])
        ])
      };
    }),
    ...input.archives.map((row): GlobalSearchItem => {
      const resolvedArchiveRoute = resolveArchiveBusinessRecordRoute({
        targetPath: row.targetPath,
        documentType: row.documentType,
        businessRef: row.businessRef,
        contractId: row.contractId
      });
      const targetPath = resolvedArchiveRoute
        ? stringifyRouteLocation(resolvedArchiveRoute)
        : "/资料库";
      return {
        id: `archive:${row.id}`,
        type: "资料",
        title: row.documentNo,
        subtitle: joinSearchParts([
          row.contractRelationshipLabel ?? "待确认分类",
          row.documentType,
          row.businessRef,
          row.fileSource
        ]),
        summary: joinSearchParts([
          row.contractRelationshipLabel ?? "待确认分类",
          row.documentType,
          row.fileSource,
          cleanSearchPart(row.uploadDepartment) ? `上传部门：${cleanSearchPart(row.uploadDepartment)}` : ""
        ]) || undefined,
        amountValue: null,
        project: row.project,
        status: row.archiveStatus,
        statusTone: resolveSearchStatusTone(row.archiveStatus, row.statusTone),
        updatedAt: row.createdAt || row.lastAction,
        targetPath,
        keywords: joinSearchKeywords([
          row.documentNo,
          row.documentType,
          row.businessRef,
          row.project,
          row.fileSource,
          row.archiveStatus,
          row.uploadDepartment,
          row.confirmedBy
        ])
      };
    })
  ];
}

export function resolveNextGlobalSearchSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null,
  defaultSort: PersonalTableSort = GLOBAL_SEARCH_DEFAULT_SORT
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

export function sortGlobalSearchItems(
  items: readonly GlobalSearchItem[],
  sort: PersonalTableSort | null
): GlobalSearchItem[] {
  const effectiveSort = sort ?? GLOBAL_SEARCH_DEFAULT_SORT;
  const factor = effectiveSort.direction === "asc" ? 1 : -1;
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      let diff = 0;
      if (effectiveSort.key === "updatedAt") {
        const leftMs = parseSortableTimeMs(left.item.updatedAt);
        const rightMs = parseSortableTimeMs(right.item.updatedAt);
        if (leftMs === null && rightMs === null) {
          diff = left.item.updatedAt.localeCompare(right.item.updatedAt, "zh-Hans-CN", { numeric: true }) * factor;
        } else if (leftMs === null) {
          diff = 1;
        } else if (rightMs === null) {
          diff = -1;
        } else {
          diff = (leftMs - rightMs) * factor;
        }
      } else {
        const leftText = readSearchSortText(left.item, effectiveSort.key);
        const rightText = readSearchSortText(right.item, effectiveSort.key);
        diff = leftText.localeCompare(rightText, "zh-Hans-CN", { numeric: true }) * factor;
      }
      return diff !== 0 ? diff : left.index - right.index;
    })
    .map(({ item }) => item);
}

export function formatGlobalSearchDateTime(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed === "-" || trimmed === "—") return "—";
  if (/^\d{4}-\d{2}-\d{2}T/u.test(trimmed)) {
    return formatBeijingDateTime(trimmed);
  }
  return trimmed;
}

function parseSortableTimeMs(value: string | null | undefined): number | null {
  if (!value || !value.trim()) return null;
  const trimmed = value.trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/u.test(trimmed)
    ? `${trimmed.replace(" ", "T")}${trimmed.length === 16 ? ":00" : ""}+08:00`
    : trimmed;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function readSearchSortText(item: GlobalSearchItem, key: string): string {
  if (key === "type") return item.type;
  if (key === "title") return item.title;
  if (key === "project") return item.project;
  if (key === "status") return item.status;
  return "";
}

export function filterGlobalSearchItems(items: GlobalSearchItem[], query: string): GlobalSearchItem[] {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!terms.length) {
    return items;
  }
  return items.filter((item) => {
    const haystack = [
      item.type,
      item.title,
      item.subtitle,
      item.project,
      item.status,
      item.updatedAt,
      item.keywords
    ].join(" ");
    const index = buildSearchablePinyinIndex(haystack);
    return matchesSearchTermsWithPinyin(index, terms);
  });
}
