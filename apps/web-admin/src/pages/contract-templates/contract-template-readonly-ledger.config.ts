import type { TableSort } from "tdesign-vue-next";
import type {
  ContractTemplateVersionReadModel,
  LayoutTemplateVersionReadModel,
  PublishedStandardClause
} from "../../api/contract-workbench.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";

export interface ContractScenarioReadonlyRow {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  active: boolean;
}

export interface ContractNumberRuleRow {
  id: string;
  name: string;
  pattern: string;
  companyEntityId?: string | null;
  projectId?: string | null;
  contractTypeKey?: string | null;
  isActive?: boolean;
}

export function buildContractScenarioReadonlyColumns<
  TRow extends ContractScenarioReadonlyRow = ContractScenarioReadonlyRow
>(): JgLedgerColumnDefinition<TRow>[] {
  return [
    {
      key: "code",
      label: "场景编码",
      defaultWidth: 180,
      minWidth: 150,
      cellRole: "code",
      sortable: true
    },
    {
      key: "name",
      label: "场景名称",
      required: true,
      fixed: "left",
      defaultWidth: 200,
      minWidth: 160,
      cellRole: "full-name",
      sortable: true
    },
    {
      key: "description",
      label: "说明",
      defaultWidth: 240,
      minWidth: 180,
      cellRole: "summary"
    },
    {
      key: "active",
      label: "状态",
      defaultWidth: 100,
      minWidth: 88,
      cellRole: "short",
      sortable: true
    },
    {
      key: "mappings",
      label: "已发布模板映射",
      defaultWidth: 380,
      minWidth: 260,
      cellRole: "summary"
    }
  ];
}

export const CONTRACT_SCENARIO_READONLY_COLUMNS = buildContractScenarioReadonlyColumns();

export const STANDARD_CLAUSE_READONLY_COLUMNS: JgLedgerColumnDefinition<PublishedStandardClause>[] = [
  {
    key: "code",
    label: "条款编码",
    defaultWidth: 160,
    minWidth: 140,
    cellRole: "code",
    sortable: true
  },
  {
    key: "name",
    label: "条款名称",
    required: true,
    fixed: "left",
    defaultWidth: 200,
    minWidth: 160,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "category",
    label: "分类",
    defaultWidth: 136,
    minWidth: 112,
    cellRole: "short",
    sortable: true
  },
  {
    key: "versionNo",
    label: "发布版本",
    defaultWidth: 112,
    minWidth: 96,
    cellRole: "short",
    sortable: true
  },
  {
    key: "title",
    label: "条款标题",
    defaultWidth: 200,
    minWidth: 160,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "content",
    label: "条款内容",
    defaultWidth: 360,
    minWidth: 260,
    cellRole: "summary"
  }
];

export const CONTRACT_NUMBER_RULE_READONLY_COLUMNS: JgLedgerColumnDefinition<ContractNumberRuleRow>[] = [
  {
    key: "name",
    label: "规则名称",
    required: true,
    fixed: "left",
    defaultWidth: 220,
    minWidth: 180,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "pattern",
    label: "编号格式",
    defaultWidth: 280,
    minWidth: 220,
    cellRole: "code",
    sortable: true
  },
  {
    key: "scope",
    label: "适用范围",
    defaultWidth: 180,
    minWidth: 140,
    cellRole: "short",
    sortable: true
  },
  {
    key: "contractTypeKey",
    label: "合同类型",
    defaultWidth: 160,
    minWidth: 140,
    cellRole: "short",
    sortable: true
  }
];

export const DEFAULT_TEMPLATE_VERSION_SORT: PersonalTableSort = {
  key: "versionNo",
  direction: "desc"
};

export const CONTRACT_TEMPLATE_DETAIL_READONLY_COLUMNS: JgLedgerColumnDefinition<ContractTemplateVersionReadModel>[] = [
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
    key: "schema",
    label: "内容摘要",
    defaultWidth: 300,
    minWidth: 240,
    cellRole: "full-name"
  },
  {
    key: "changeSummary",
    label: "发布说明",
    defaultWidth: 260,
    minWidth: 200,
    cellRole: "summary"
  },
  {
    key: "publishedAt",
    label: "发布时间",
    defaultWidth: 184,
    minWidth: 168,
    cellRole: "time",
    sortable: true
  }
];

export const LAYOUT_TEMPLATE_READONLY_COLUMNS: JgLedgerColumnDefinition<LayoutTemplateVersionReadModel>[] = [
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
    defaultWidth: 108,
    minWidth: 92,
    cellRole: "short",
    sortable: true
  },
  {
    key: "inspection",
    label: "文档检查",
    defaultWidth: 190,
    minWidth: 160,
    cellRole: "short"
  },
  {
    key: "preview",
    label: "样张事实",
    defaultWidth: 180,
    minWidth: 160,
    cellRole: "actions"
  },
  {
    key: "updatedAt",
    label: "更新时间",
    defaultWidth: 184,
    minWidth: 168,
    cellRole: "time",
    sortable: true
  }
];

export function parseReadonlyTemplateSortContext(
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

export function resolveNextTemplateVersionSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? DEFAULT_TEMPLATE_VERSION_SORT;
  if (prev.key === DEFAULT_TEMPLATE_VERSION_SORT.key && prev.direction === "desc") {
    return { key: DEFAULT_TEMPLATE_VERSION_SORT.key, direction: "asc" };
  }
  return { ...DEFAULT_TEMPLATE_VERSION_SORT };
}

function toTimestamp(value?: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function sortContractScenarioRows<T extends ContractScenarioReadonlyRow>(
  rows: readonly T[],
  sort: PersonalTableSort | null
): T[] {
  if (!sort) return [...rows];
  const factor = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (sort.key === "code") {
      diff = a.code.localeCompare(b.code, "zh-CN");
    } else if (sort.key === "active") {
      diff = (a.active ? 1 : 0) - (b.active ? 1 : 0);
    } else {
      diff = a.name.localeCompare(b.name, "zh-CN");
    }
    if (diff !== 0) return diff * factor;
    return a.code.localeCompare(b.code, "zh-CN");
  });
}

export function sortStandardClauseRows(
  rows: readonly PublishedStandardClause[],
  sort: PersonalTableSort | null
): PublishedStandardClause[] {
  if (!sort) return [...rows];
  const factor = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (sort.key === "code") {
      diff = a.code.localeCompare(b.code, "zh-CN");
    } else if (sort.key === "category") {
      diff = a.category.localeCompare(b.category, "zh-CN");
    } else if (sort.key === "versionNo") {
      diff = a.versionNo - b.versionNo;
    } else if (sort.key === "title") {
      diff = a.title.localeCompare(b.title, "zh-CN");
    } else {
      diff = a.name.localeCompare(b.name, "zh-CN");
    }
    if (diff !== 0) return diff * factor;
    return a.code.localeCompare(b.code, "zh-CN");
  });
}

export function sortContractNumberRuleRows(
  rows: readonly ContractNumberRuleRow[],
  sort: PersonalTableSort | null,
  scopeLabelOf: (row: ContractNumberRuleRow) => string,
  typeLabelOf: (row: ContractNumberRuleRow) => string
): ContractNumberRuleRow[] {
  if (!sort) return [...rows];
  const factor = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (sort.key === "pattern") {
      diff = a.pattern.localeCompare(b.pattern, "zh-CN");
    } else if (sort.key === "scope") {
      diff = scopeLabelOf(a).localeCompare(scopeLabelOf(b), "zh-CN");
    } else if (sort.key === "contractTypeKey") {
      diff = typeLabelOf(a).localeCompare(typeLabelOf(b), "zh-CN");
    } else {
      diff = a.name.localeCompare(b.name, "zh-CN");
    }
    if (diff !== 0) return diff * factor;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

export function sortContractTemplateDetailVersions(
  rows: readonly ContractTemplateVersionReadModel[],
  sort: PersonalTableSort | null
): ContractTemplateVersionReadModel[] {
  const effective = sort ?? DEFAULT_TEMPLATE_VERSION_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const diff =
      effective.key === "publishedAt"
        ? toTimestamp(a.publishedAt) - toTimestamp(b.publishedAt)
        : a.versionNo - b.versionNo;
    if (diff !== 0) return diff * factor;
    return b.versionNo - a.versionNo;
  });
}

export function sortLayoutTemplateVersions(
  rows: readonly LayoutTemplateVersionReadModel[],
  sort: PersonalTableSort | null
): LayoutTemplateVersionReadModel[] {
  const effective = sort ?? DEFAULT_TEMPLATE_VERSION_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "status") {
      diff = a.status.localeCompare(b.status, "zh-CN");
    } else if (effective.key === "updatedAt") {
      diff = toTimestamp(a.updatedAt) - toTimestamp(b.updatedAt);
    } else {
      diff = a.versionNo - b.versionNo;
    }
    if (diff !== 0) return diff * factor;
    return b.versionNo - a.versionNo;
  });
}
