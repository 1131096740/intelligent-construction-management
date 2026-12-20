import type { TableSort } from "tdesign-vue-next";
import type { EmployeeApplication } from "../../api/employee-onboarding.api";
import type { OrganizationDirectoryUser } from "../../api/organization.api";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import type {
  FlatOrganizationDepartment,
  PermissionIntegrityIssueRow
} from "./organization.config";

export const ORGANIZATION_USER_COLUMNS: JgLedgerColumnDefinition<OrganizationDirectoryUser>[] = [
  {
    key: "name",
    label: "姓名",
    required: true,
    fixed: "left",
    defaultWidth: 120,
    minWidth: 104,
    cellRole: "short",
    sortable: true
  },
  {
    key: "phone",
    label: "电话",
    defaultWidth: 126,
    minWidth: 116,
    cellRole: "code",
    sortable: true
  },
  {
    key: "departmentName",
    label: "部门",
    defaultWidth: 120,
    minWidth: 104,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "status",
    label: "状态",
    defaultWidth: 96,
    minWidth: 84,
    cellRole: "short",
    sortable: true
  },
  {
    key: "mustChangePassword",
    label: "首次改密",
    defaultVisible: false,
    defaultWidth: 108,
    minWidth: 96,
    cellRole: "short",
    sortable: true
  },
  {
    key: "globalPositions",
    label: "全局岗位",
    defaultWidth: 176,
    minWidth: 148,
    cellRole: "full-name"
  },
  {
    key: "rosterProjects",
    label: "项目归属",
    defaultWidth: 160,
    minWidth: 136,
    cellRole: "full-name"
  },
  {
    key: "projectPositions",
    label: "项目岗位",
    defaultWidth: 168,
    minWidth: 144,
    cellRole: "full-name"
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 136,
    minWidth: 120,
    cellRole: "actions",
    resizable: false
  }
];

export const ORGANIZATION_DEPARTMENT_COLUMNS: JgLedgerColumnDefinition<FlatOrganizationDepartment>[] = [
  {
    key: "name",
    label: "部门",
    required: true,
    fixed: "left",
    defaultWidth: 200,
    minWidth: 160,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "parentName",
    label: "上级",
    defaultWidth: 140,
    minWidth: 112,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "isActive",
    label: "状态",
    defaultWidth: 88,
    minWidth: 80,
    cellRole: "short",
    sortable: true
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 104,
    minWidth: 92,
    cellRole: "actions",
    resizable: false
  }
];

export const ORGANIZATION_INTEGRITY_COLUMNS: JgLedgerColumnDefinition<PermissionIntegrityIssueRow>[] = [
  {
    key: "severity",
    label: "严重级别",
    defaultWidth: 100,
    minWidth: 92,
    cellRole: "short",
    sortable: true
  },
  {
    key: "issue",
    label: "问题",
    required: true,
    defaultWidth: 260,
    minWidth: 220,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "sourceLabel",
    label: "来源",
    defaultWidth: 132,
    minWidth: 116,
    cellRole: "short",
    sortable: true
  },
  {
    key: "userId",
    label: "人员",
    defaultWidth: 150,
    minWidth: 132,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "projectId",
    label: "项目",
    defaultWidth: 150,
    minWidth: 132,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "roleKey",
    label: "岗位",
    defaultWidth: 150,
    minWidth: 132,
    cellRole: "full-name",
    sortable: true
  },
  {
    key: "assignmentIds",
    label: "相关记录",
    defaultWidth: 220,
    minWidth: 180,
    cellRole: "code"
  }
];

export const DEFAULT_EMPLOYEE_APPLICATION_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const EMPLOYEE_APPLICATION_COLUMNS: JgLedgerColumnDefinition<EmployeeApplication>[] = [
  {
    key: "name",
    label: "姓名",
    required: true,
    fixed: "left",
    defaultWidth: 120,
    minWidth: 104,
    cellRole: "short",
    sortable: true
  },
  {
    key: "phone",
    label: "手机号",
    defaultWidth: 140,
    minWidth: 128,
    cellRole: "code",
    sortable: true
  },
  {
    key: "status",
    label: "进度",
    defaultWidth: 136,
    minWidth: 112,
    cellRole: "short",
    sortable: true
  },
  {
    key: "phoneVerified",
    label: "身份核验",
    defaultWidth: 164,
    minWidth: 140,
    cellRole: "short",
    sortable: true
  },
  {
    key: "createdAt",
    label: "提交时间",
    defaultWidth: 168,
    minWidth: 156,
    cellRole: "time",
    sortable: true
  },
  {
    key: "operation",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 230,
    minWidth: 200,
    cellRole: "actions",
    resizable: false
  }
];

export function parseOrgTableSortContext(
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

export function resolveNextEmployeeApplicationSort(
  incomingSort: PersonalTableSort | null,
  previousSort: PersonalTableSort | null
): PersonalTableSort {
  if (incomingSort) {
    return { ...incomingSort };
  }
  const prev = previousSort ?? DEFAULT_EMPLOYEE_APPLICATION_SORT;
  if (prev.key === DEFAULT_EMPLOYEE_APPLICATION_SORT.key && prev.direction === "desc") {
    return { key: DEFAULT_EMPLOYEE_APPLICATION_SORT.key, direction: "asc" };
  }
  return { ...DEFAULT_EMPLOYEE_APPLICATION_SORT };
}

function toTimestamp(value?: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function sortOrganizationUsers(
  rows: readonly OrganizationDirectoryUser[],
  sort: PersonalTableSort | null
): OrganizationDirectoryUser[] {
  if (!sort) return [...rows];
  const factor = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (sort.key === "phone") {
      diff = a.phone.localeCompare(b.phone, "zh-CN");
    } else if (sort.key === "departmentName") {
      diff = a.departmentName.localeCompare(b.departmentName, "zh-CN");
    } else if (sort.key === "status") {
      diff = (a.status === "active" ? 1 : 0) - (b.status === "active" ? 1 : 0);
    } else if (sort.key === "mustChangePassword") {
      diff = (a.mustChangePassword ? 1 : 0) - (b.mustChangePassword ? 1 : 0);
    } else {
      diff = a.name.localeCompare(b.name, "zh-CN");
    }
    if (diff !== 0) return diff * factor;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

export function sortOrganizationDepartments(
  rows: readonly FlatOrganizationDepartment[],
  sort: PersonalTableSort | null
): FlatOrganizationDepartment[] {
  if (!sort) return [...rows];
  const factor = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (sort.key === "parentName") {
      diff = a.parentName.localeCompare(b.parentName, "zh-CN");
    } else if (sort.key === "isActive") {
      diff = (a.isActive ? 1 : 0) - (b.isActive ? 1 : 0);
    } else {
      diff = a.path.localeCompare(b.path, "zh-CN");
    }
    if (diff !== 0) return diff * factor;
    return a.path.localeCompare(b.path, "zh-CN");
  });
}

export function sortPermissionIntegrityRows(
  rows: readonly PermissionIntegrityIssueRow[],
  sort: PersonalTableSort | null
): PermissionIntegrityIssueRow[] {
  if (!sort) return [...rows];
  const factor = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (sort.key === "severity") {
      diff = (a.severityTone === "danger" ? 1 : 0) - (b.severityTone === "danger" ? 1 : 0);
    } else if (sort.key === "sourceLabel") {
      diff = a.sourceLabel.localeCompare(b.sourceLabel, "zh-CN");
    } else if (sort.key === "userId") {
      diff = a.userId.localeCompare(b.userId, "zh-CN");
    } else if (sort.key === "projectId") {
      diff = a.projectId.localeCompare(b.projectId, "zh-CN");
    } else if (sort.key === "roleKey") {
      diff = a.roleKey.localeCompare(b.roleKey, "zh-CN");
    } else {
      diff = a.issueLabel.localeCompare(b.issueLabel, "zh-CN");
    }
    if (diff !== 0) return diff * factor;
    return a.key.localeCompare(b.key, "zh-CN");
  });
}

export function sortEmployeeApplications(
  rows: readonly EmployeeApplication[],
  sort: PersonalTableSort | null
): EmployeeApplication[] {
  const effective = sort ?? DEFAULT_EMPLOYEE_APPLICATION_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "name") {
      diff = a.name.localeCompare(b.name, "zh-CN");
    } else if (effective.key === "phone") {
      diff = a.phone.localeCompare(b.phone, "zh-CN");
    } else if (effective.key === "status") {
      diff = a.status.localeCompare(b.status, "zh-CN");
    } else if (effective.key === "phoneVerified") {
      diff = (a.phoneVerified ? 1 : 0) - (b.phoneVerified ? 1 : 0);
    } else {
      diff = toTimestamp(a.createdAt) - toTimestamp(b.createdAt);
    }
    if (diff !== 0) return diff * factor;
    return toTimestamp(b.createdAt) - toTimestamp(a.createdAt);
  });
}
