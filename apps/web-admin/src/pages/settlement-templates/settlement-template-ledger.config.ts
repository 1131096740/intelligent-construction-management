import type { TableSort } from "tdesign-vue-next";
import type {
  SettlementTemplateReadModel,
  SettlementTemplateVersionReadModel
} from "../../api/settlement-template.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import { settlementTemplateStatusLabel } from "./settlement-template.state";

export const DEFAULT_SETTLEMENT_TEMPLATE_SORT: PersonalTableSort = {
  key: "updatedAt",
  direction: "desc"
};

export const SETTLEMENT_TEMPLATE_LIST_COLUMNS: JgLedgerColumnDefinition<SettlementTemplateReadModel>[] = [
  {
    key: "templateName",
    label: "模板",
    required: true,
    fixed: "left",
    defaultWidth: 240,
    minWidth: 180,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "latestVersion",
    label: "最新版本",
    defaultWidth: 112,
    minWidth: 96,
    cellRole: "short",
    sortable: true
  },
  {
    key: "status",
    label: "状态",
    defaultWidth: 112,
    minWidth: 96,
    cellRole: "short",
    sortable: true
  },
  {
    key: "compatibility",
    label: "兼容范围",
    defaultWidth: 320,
    minWidth: 240,
    cellRole: "summary"
  },
  {
    key: "updatedAt",
    label: "更新时间",
    defaultWidth: 180,
    minWidth: 164,
    cellRole: "time",
    sortable: true
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 112,
    minWidth: 96,
    cellRole: "actions",
    resizable: false
  }
];

export const DEFAULT_SETTLEMENT_VERSION_SORT: PersonalTableSort = {
  key: "versionNo",
  direction: "desc"
};

export const SETTLEMENT_TEMPLATE_READONLY_COLUMNS: JgLedgerColumnDefinition<SettlementTemplateVersionReadModel>[] = [
  {
    key: "versionNo",
    label: "版本",
    required: true,
    fixed: "left",
    defaultWidth: 100,
    minWidth: 88,
    cellRole: "short",
    sortable: true
  },
  {
    key: "status",
    label: "状态",
    defaultWidth: 104,
    minWidth: 92,
    cellRole: "short"
  },
  {
    key: "compatibility",
    label: "兼容范围",
    defaultWidth: 320,
    minWidth: 240,
    cellRole: "summary"
  },
  {
    key: "inspection",
    label: "检查结果",
    defaultWidth: 176,
    minWidth: 150,
    cellRole: "short"
  },
  {
    key: "preview",
    label: "样张预览",
    defaultWidth: 180,
    minWidth: 160,
    cellRole: "short"
  },
  {
    key: "publishedAt",
    label: "发布时间",
    defaultWidth: 180,
    minWidth: 164,
    cellRole: "time",
    sortable: true
  }
];

export function parseSettlementTemplateSortContext(
  context?: TableSort | { sortBy?: string; descending?: boolean } | null
): PersonalTableSort | null {
  if (!context) return null;
  const entry = Array.isArray(context) ? context[0] : context;
  if (!entry || typeof entry.sortBy !== "string" || !entry.sortBy.trim()) {
    return null;
  }
  return {
    key: entry.sortBy,
    direction: entry.descending ? "desc" : "asc"
  };
}

export function resolveNextSettlementTemplateSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null,
  defaultSort: PersonalTableSort
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? defaultSort;
  if (prev.key === defaultSort.key && prev.direction === "desc") {
    return { key: defaultSort.key, direction: "asc" };
  }
  return { ...defaultSort };
}

export function settlementTemplateCompatibilitySummary(
  version: SettlementTemplateVersionReadModel | null
): string {
  if (!version) return "尚未配置";
  const types = version.compatibleContractTypeKeys.length
    ? `${version.compatibleContractTypeKeys.length} 项`
    : "全部";
  const roles = version.compatibleAmountRoles.length
    ? `${version.compatibleAmountRoles.length} 项`
    : "全部";
  const pricing = version.compatiblePricingModes.length
    ? `${version.compatiblePricingModes.length} 项`
    : "全部";
  return `合同类型 ${types} · 金额角色 ${roles} · 计价模式 ${pricing}`;
}

export function filterSettlementTemplates(
  rows: readonly SettlementTemplateReadModel[],
  keyword: string
): SettlementTemplateReadModel[] {
  const normalized = keyword.trim().toLocaleLowerCase("zh-CN");
  if (!normalized) return [...rows];
  return rows.filter((row) => {
    const latest = row.versions[0] ?? null;
    const searchable = [
      row.name,
      row.code,
      latest ? `v${latest.versionNo}` : "尚无版本",
      latest ? settlementTemplateStatusLabel(latest.status) : "",
      settlementTemplateCompatibilitySummary(latest)
    ]
      .join(" ")
      .toLocaleLowerCase("zh-CN");
    return searchable.includes(normalized);
  });
}

function toTimestamp(value?: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function sortSettlementTemplates(
  rows: readonly SettlementTemplateReadModel[],
  sort: PersonalTableSort | null
): SettlementTemplateReadModel[] {
  const effective = sort ?? DEFAULT_SETTLEMENT_TEMPLATE_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    const latestA = a.versions[0] ?? null;
    const latestB = b.versions[0] ?? null;
    if (effective.key === "templateName") {
      diff = a.name.localeCompare(b.name, "zh-CN");
    } else if (effective.key === "latestVersion") {
      diff = (latestA?.versionNo ?? -1) - (latestB?.versionNo ?? -1);
    } else if (effective.key === "status") {
      const labelA = latestA ? settlementTemplateStatusLabel(latestA.status) : "";
      const labelB = latestB ? settlementTemplateStatusLabel(latestB.status) : "";
      diff = labelA.localeCompare(labelB, "zh-CN");
    } else {
      diff = toTimestamp(a.updatedAt) - toTimestamp(b.updatedAt);
    }
    if (diff !== 0) return diff * factor;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

export function filterSettlementTemplateVersions(
  versions: readonly SettlementTemplateVersionReadModel[],
  keyword: string
): SettlementTemplateVersionReadModel[] {
  const normalized = keyword.trim().toLocaleLowerCase("zh-CN");
  if (!normalized) return [...versions];
  return versions.filter((version) => {
    const searchable = [
      `v${version.versionNo}`,
      settlementTemplateCompatibilitySummary(version),
      version.inspectionReport ? "已留存检查结果" : "未留存检查结果",
      version.hasPreviewXlsx && version.hasPreviewPdf ? "xlsx/pdf 均已留存" : "样张不完整"
    ]
      .join(" ")
      .toLocaleLowerCase("zh-CN");
    return searchable.includes(normalized);
  });
}

export function sortSettlementTemplateVersions(
  versions: readonly SettlementTemplateVersionReadModel[],
  sort: PersonalTableSort | null
): SettlementTemplateVersionReadModel[] {
  const effective = sort ?? DEFAULT_SETTLEMENT_VERSION_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...versions].sort((a, b) => {
    const diff =
      effective.key === "publishedAt"
        ? toTimestamp(a.publishedAt) - toTimestamp(b.publishedAt)
        : a.versionNo - b.versionNo;
    if (diff !== 0) return diff * factor;
    return b.versionNo - a.versionNo;
  });
}
