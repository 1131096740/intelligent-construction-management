import type { ContractRelationshipLedgerRow } from "@jiangkong/shared-domain";
import type { PrimaryTableCol } from "tdesign-vue-next";
import type {
  ArchiveListReadModel,
  ContractLedgerListReadModel,
  PaymentLedgerListReadModel,
  SettlementLedgerListReadModel
} from "../../api/core-flow-read.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import {
  resolveArchiveBusinessRecordRoute,
  stringifyRouteLocation
} from "../../lib/business-record-route";
import { formatBeijingDateTime } from "../../lib/date-display";

export type GlobalSearchType = "合同" | "结算" | "付款" | "资料";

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
  archives: GlobalSearchArchiveRow[];
}

export interface GlobalSearchItem {
  id: string;
  type: GlobalSearchType;
  title: string;
  subtitle: string;
  project: string;
  status: string;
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
        project: row.projectName,
        status: row.statusLabel,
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
        project: row.project,
        status: row.currentNode,
        updatedAt: row.updatedAt,
        targetPath: `/合同管理/${directVersion ?? encodeURIComponent(row.id)}`,
        keywords: joinSearchKeywords([
          row.contractNo,
          row.name,
          row.counterparty,
          row.project,
          row.amount,
          row.currentNode,
          row.pendingOwner,
          row.nextAction
        ])
      };
    }),
    ...input.settlements.map((row): GlobalSearchItem => ({
      id: `settlement:${row.id}`,
      type: "结算",
      title: row.settlementNo,
      subtitle: joinSearchParts([
        row.contractRelationshipLabel ?? "待确认分类",
        row.contractNo,
        row.period,
        cleanSearchPart(row.amount) || "—"
      ]),
      project: row.project,
      status: row.currentNode,
      updatedAt: row.updatedAt,
      targetPath: `/结算管理/${encodeURIComponent(row.id)}`,
      keywords: joinSearchKeywords([
        row.settlementNo,
        row.contractNo,
        row.project,
        row.period,
        row.amount,
        row.currentNode,
        row.pendingOwner,
        row.nextAction
      ])
    })),
    ...input.payments.map((row): GlobalSearchItem => {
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
        project: row.project,
        status: row.approvalStatus,
        updatedAt: row.updatedAt,
        targetPath: `/付款管理/${encodeURIComponent(row.id)}`,
        keywords: joinSearchKeywords([
          row.paymentNo,
          row.settlementNo,
          row.project,
          row.requestedAmount,
          row.approvalStatus,
          row.paymentStatus,
          row.pendingOwner,
          row.nextAction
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
        project: row.project,
        status: row.archiveStatus,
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
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}
