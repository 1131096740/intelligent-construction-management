import type { TableSort } from "tdesign-vue-next";
import {
  COMPANY_ENTITY_MAINTAINER_ROLES,
  COMPANY_ENTITY_READER_ROLES,
  type CompanyEntityDataStatus,
  type RoleKey
} from "@jiangkong/shared-domain";
import type { CompanyEntityModel } from "../../api/company-entity.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";

export const companyEntityMaintainerRoleKeys = COMPANY_ENTITY_MAINTAINER_ROLES;
export const companyEntityReaderRoleKeys = COMPANY_ENTITY_READER_ROLES;

export const companyEntityWritableFields = [
  "name",
  "unifiedSocialCreditCode",
  "registeredAddress"
] as const;

export function companyEntityCapabilities(globalRoleKeys: readonly RoleKey[]) {
  return {
    canRead: companyEntityReaderRoleKeys.some((role) => globalRoleKeys.includes(role)),
    canMaintain: companyEntityMaintainerRoleKeys.some((role) => globalRoleKeys.includes(role))
  };
}

const ACTION_LABELS: Record<string, string> = {
  create: "新增",
  update: "修改",
  enable: "启用",
  disable: "停用",
  legacy_backfill: "历史资料建档"
};

const ROLE_LABELS: Partial<Record<RoleKey, string>> = {
  comprehensive_director: "综合部主管",
  comprehensive_staff: "综合部综合员",
  contract_staff: "合同部成员",
  contract_director: "合同部主管",
  finance_staff: "出纳",
  finance_accountant: "会计",
  finance_director: "财务主管",
  chairman: "董事长",
  general_manager: "总经理",
  deputy_general_manager: "副总经理"
};

export function companyEntityActionLabel(action: string) {
  return ACTION_LABELS[action] ?? "资料变更";
}

export function companyEntityRoleLabel(roleKey: RoleKey | string | null) {
  return roleKey ? ROLE_LABELS[roleKey as RoleKey] ?? "已留痕公司岗位" : "历史记录";
}

export function companyEntityDataStatusLabel(status: CompanyEntityDataStatus) {
  return status === "complete" ? "资料完整" : "资料待补全";
}

export interface CompanyEntityComparableFacts {
  name: string;
  unifiedSocialCreditCode: string | null;
  registeredAddress: string | null;
  isActive: boolean;
}

export interface CompanyEntityFieldChange {
  label: string;
  before: string;
  after: string;
}

export function companyEntityFieldChanges(
  current: CompanyEntityComparableFacts,
  previous?: CompanyEntityComparableFacts
): CompanyEntityFieldChange[] {
  if (!previous) return [];
  const fields = [
    { label: "公司全称", current: current.name, previous: previous.name },
    {
      label: "统一社会信用代码",
      current: current.unifiedSocialCreditCode || "未填写",
      previous: previous.unifiedSocialCreditCode || "未填写"
    },
    {
      label: "注册地址",
      current: current.registeredAddress || "未填写",
      previous: previous.registeredAddress || "未填写"
    },
    {
      label: "启停状态",
      current: current.isActive ? "启用" : "停用",
      previous: previous.isActive ? "启用" : "停用"
    }
  ];
  return fields
    .filter((field) => field.current !== field.previous)
    .map((field) => ({ label: field.label, before: field.previous, after: field.current }));
}

export interface CompanyEntityRequestToken {
  sequence: number;
  snapshot: string;
}

export function createCompanyEntityRequestGate() {
  let sequence = 0;
  return {
    begin(snapshot: string): CompanyEntityRequestToken {
      sequence += 1;
      return { sequence, snapshot };
    },
    isCurrent(token: CompanyEntityRequestToken, snapshot: string) {
      return token.sequence === sequence && token.snapshot === snapshot;
    },
    invalidate() {
      sequence += 1;
    }
  };
}

export function createCompanyEntitySubmitGuard() {
  let active = false;
  return {
    tryStart() {
      if (active) return false;
      active = true;
      return true;
    },
    finish() {
      active = false;
    }
  };
}

export const DEFAULT_COMPANY_ENTITY_SORT: PersonalTableSort = {
  key: "updatedAt",
  direction: "desc"
};

export const COMPANY_ENTITY_LEDGER_COLUMNS: JgLedgerColumnDefinition<CompanyEntityModel>[] = [
  {
    key: "name",
    label: "公司全称",
    required: true,
    fixed: "left",
    defaultWidth: 210,
    minWidth: 168,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "unifiedSocialCreditCode",
    label: "统一社会信用代码",
    defaultWidth: 192,
    minWidth: 172,
    cellRole: "code"
  },
  {
    key: "registeredAddress",
    label: "注册地址",
    defaultWidth: 200,
    minWidth: 160,
    cellRole: "full-name"
  },
  {
    key: "dataStatus",
    label: "资料状态",
    defaultWidth: 104,
    minWidth: 92,
    cellRole: "short",
    sortable: true
  },
  {
    key: "isActive",
    label: "启停状态",
    defaultWidth: 88,
    minWidth: 80,
    cellRole: "short",
    sortable: true
  },
  {
    key: "createdAt",
    label: "创建时间",
    defaultWidth: 164,
    minWidth: 152,
    cellRole: "time",
    sortable: true
  },
  {
    key: "updatedAt",
    label: "更新时间",
    defaultVisible: false,
    defaultWidth: 164,
    minWidth: 152,
    cellRole: "time",
    sortable: true
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 176,
    minWidth: 156,
    cellRole: "actions",
    resizable: false
  }
];

export function parseCompanyEntitySortContext(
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

export function resolveNextCompanyEntitySort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? DEFAULT_COMPANY_ENTITY_SORT;
  if (prev.key === DEFAULT_COMPANY_ENTITY_SORT.key && prev.direction === "desc") {
    return { key: DEFAULT_COMPANY_ENTITY_SORT.key, direction: "asc" };
  }
  return { ...DEFAULT_COMPANY_ENTITY_SORT };
}

function toTimestamp(value?: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function sortCompanyEntityRows(
  rows: readonly CompanyEntityModel[],
  sort: PersonalTableSort | null
): CompanyEntityModel[] {
  const effective = sort ?? DEFAULT_COMPANY_ENTITY_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "name") {
      diff = a.name.localeCompare(b.name, "zh-CN");
    } else if (effective.key === "dataStatus") {
      diff = (a.dataStatus === "complete" ? 1 : 0) - (b.dataStatus === "complete" ? 1 : 0);
    } else if (effective.key === "isActive") {
      diff = (a.isActive ? 1 : 0) - (b.isActive ? 1 : 0);
    } else if (effective.key === "createdAt") {
      diff = toTimestamp(a.createdAt) - toTimestamp(b.createdAt);
    } else {
      diff = toTimestamp(a.updatedAt) - toTimestamp(b.updatedAt);
    }
    if (diff !== 0) return diff * factor;
    const fallback = toTimestamp(b.updatedAt) - toTimestamp(a.updatedAt);
    if (fallback !== 0) return fallback;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}
