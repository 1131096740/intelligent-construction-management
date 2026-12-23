import type { TableSort } from "tdesign-vue-next";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import type {
  NecessaryExpenseReserveCapabilities,
  NecessaryExpenseReserveEntryReadModel,
  NecessaryExpenseReserveReadModel,
  NecessaryExpenseReserveSortParam
} from "../../api/necessary-expense-reserve.api";
import type { ProjectOperatingProfileReadModel } from "../../api/project-operating-profile.api";
import { necessaryExpenseReserveActions } from "./necessary-expense-reserve.state";

export interface NecessaryExpenseReserveTableRow
  extends Omit<
    NecessaryExpenseReserveEntryReadModel,
    "preparedByName" | "projectName" | "custodianCompanyName" | "reasonSummary" | "createdAt" | "updatedAt"
  > {
  businessCode: string;
  title: string;
  reasonKind: string;
  basisSummary: string;
  projectName: string;
  preparedByName: string;
  custodianCompanyName: string;
  reasonSummary: string;
  createdAt: string | null;
  updatedAt: string | null;
  actions: ReturnType<typeof necessaryExpenseReserveActions>;
}

export const DEFAULT_NECESSARY_EXPENSE_RESERVE_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const NECESSARY_EXPENSE_RESERVE_COLUMNS: readonly JgLedgerColumnDefinition<NecessaryExpenseReserveTableRow>[] = [
  {
    key: "businessCode",
    label: "业务编号",
    required: true,
    fixed: "left",
    defaultWidth: 164,
    minWidth: 140,
    cellRole: "code"
  },
  {
    key: "projectName",
    label: "所属项目",
    defaultWidth: 210,
    minWidth: 150,
    cellRole: "full-name"
  },
  {
    key: "title",
    label: "必要准备事项",
    defaultWidth: 220,
    minWidth: 160,
    cellRole: "full-name"
  },
  {
    key: "custodianCompanyName",
    label: "资金持有主体",
    defaultWidth: 210,
    minWidth: 150,
    cellRole: "full-name"
  },
  {
    key: "reasonSummary",
    label: "准备原因/依据摘要",
    defaultWidth: 260,
    minWidth: 180,
    cellRole: "summary"
  },
  {
    key: "entryKind",
    label: "变化类型",
    defaultWidth: 112,
    minWidth: 96,
    cellRole: "short"
  },
  {
    key: "amountCents",
    label: "金额（元）",
    defaultWidth: 144,
    minWidth: 120,
    cellRole: "money",
    sortable: true
  },
  {
    key: "occurredAt",
    label: "业务发生日",
    defaultWidth: 124,
    minWidth: 112,
    cellRole: "time"
  },
  {
    key: "preparedByName",
    label: "经办人",
    defaultWidth: 108,
    minWidth: 88,
    cellRole: "short"
  },
  {
    key: "status",
    label: "状态",
    defaultWidth: 136,
    minWidth: 112,
    cellRole: "short"
  },
  {
    key: "createdAt",
    label: "提交时间",
    defaultWidth: 164,
    minWidth: 140,
    cellRole: "time",
    sortable: true
  },
  {
    key: "updatedAt",
    label: "更新时间",
    defaultVisible: false,
    defaultWidth: 164,
    minWidth: 140,
    cellRole: "time",
    sortable: true
  },
  {
    key: "actions",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 232,
    minWidth: 112,
    cellRole: "actions",
    resizable: false
  }
];

function trimText(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

export function resolveReserveCustodianCompanyName(
  reserve: Pick<NecessaryExpenseReserveReadModel, "fundHolderKind" | "fundHolderId" | "custodianCompanyName">,
  profile: ProjectOperatingProfileReadModel | null | undefined,
  entryCustodianName?: string | null
): string {
  const explicit = trimText(entryCustodianName) || trimText(reserve.custodianCompanyName);
  if (explicit) return explicit;
  if (reserve.fundHolderKind === "construction_enterprise") {
    const holder = profile?.constructionEnterprise;
    return holder?.businessPartyVersionId === reserve.fundHolderId
      ? holder.name
      : "施工企业（原档案）";
  }
  return (
    profile?.participatingCompanies.find(
      (company) => company.companyEntityId === reserve.fundHolderId
    )?.companyName ?? "参与公司（原档案）"
  );
}

export function resolveReserveReasonSummary(
  reserve: Pick<NecessaryExpenseReserveReadModel, "basisSummary" | "reasonSummary">,
  entry: Pick<NecessaryExpenseReserveEntryReadModel, "reason" | "reasonSummary">
): string {
  const explicit = trimText(entry.reasonSummary) || trimText(reserve.reasonSummary);
  if (explicit) return explicit;
  const entryReason = trimText(entry.reason);
  const basisSummary = trimText(reserve.basisSummary);
  if (entryReason && basisSummary && entryReason !== basisSummary) {
    return `${entryReason}（依据：${basisSummary}）`;
  }
  return entryReason || basisSummary;
}

export function buildNecessaryExpenseReserveRows(
  reserves: readonly NecessaryExpenseReserveReadModel[],
  capabilities: NecessaryExpenseReserveCapabilities,
  context: {
    projectName?: string | null;
    profile?: ProjectOperatingProfileReadModel | null;
    currentUserId?: string | null;
  } = {}
): NecessaryExpenseReserveTableRow[] {
  const fallbackProjectName = trimText(context.projectName);
  return reserves.flatMap((reserve) =>
    reserve.entries.map((entry) => {
      const projectName =
        trimText(entry.projectName) ||
        trimText(reserve.projectName) ||
        fallbackProjectName ||
        "—";
      // 严禁把 preparedByUserId UUID 裸露到界面，后端未返回姓名时降级为占位符。
      const preparedByName = trimText(entry.preparedByName) || "—";
      const custodianCompanyName = resolveReserveCustodianCompanyName(
        reserve,
        context.profile,
        entry.custodianCompanyName
      );
      const reasonSummary = resolveReserveReasonSummary(reserve, entry);
      const createdAt = trimText(entry.createdAt) || trimText(reserve.createdAt) || null;
      const updatedAt =
        trimText(entry.updatedAt) ||
        trimText(reserve.updatedAt) ||
        trimText(entry.confirmedAt) ||
        createdAt;

      return {
        ...entry,
        businessCode: reserve.businessCode,
        title: reserve.title,
        reasonKind: reserve.reasonKind,
        basisSummary: reserve.basisSummary,
        projectName,
        preparedByName,
        custodianCompanyName,
        reasonSummary,
        createdAt,
        updatedAt,
        actions: necessaryExpenseReserveActions(entry, capabilities, context.currentUserId)
      };
    })
  );
}

function parseTimestamp(value: string | null | undefined, fallbackDate?: string | null): number {
  const candidate = trimText(value) || trimText(fallbackDate);
  if (!candidate) return 0;
  const parsed = Date.parse(candidate);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseCentsBigInt(value: string | null | undefined): bigint {
  if (!value) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

export function resolveNextNecessaryExpenseReserveSort(
  nextSort: TableSort | null | undefined,
  previousSort: PersonalTableSort | null | undefined
): PersonalTableSort {
  const candidate = Array.isArray(nextSort) ? nextSort[0] : nextSort;
  if (!candidate || typeof candidate.sortBy !== "string") {
    // TDesign 表头排序循环为 asc -> desc -> none (undefined)；
    // 默认按 createdAt 倒序时点击「提交时间」表头会触发 none，直接顺滑切到升序避免卡死在倒序。
    if (
      previousSort?.key === DEFAULT_NECESSARY_EXPENSE_RESERVE_SORT.key &&
      previousSort.direction === "desc"
    ) {
      return { key: DEFAULT_NECESSARY_EXPENSE_RESERVE_SORT.key, direction: "asc" };
    }
    return { ...DEFAULT_NECESSARY_EXPENSE_RESERVE_SORT };
  }
  return {
    key: candidate.sortBy,
    direction: candidate.descending ? "desc" : "asc"
  };
}

export function toNecessaryExpenseReserveSortParam(
  sort: PersonalTableSort | null | undefined
): NecessaryExpenseReserveSortParam {
  const effective = sort ?? DEFAULT_NECESSARY_EXPENSE_RESERVE_SORT;
  const dir = effective.direction === "asc" ? "asc" : "desc";
  if (effective.key === "updatedAt") {
    return `updatedAt:${dir}`;
  }
  if (effective.key === "amountCents") {
    return `amountCents:${dir}`;
  }
  return `createdAt:${dir}`;
}

export function sortNecessaryExpenseReserveRows(
  rows: readonly NecessaryExpenseReserveTableRow[],
  sort: PersonalTableSort | null | undefined
): NecessaryExpenseReserveTableRow[] {
  const effective = sort ?? DEFAULT_NECESSARY_EXPENSE_RESERVE_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;

  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountCents") {
      const amountA = parseCentsBigInt(a.amountCents);
      const amountB = parseCentsBigInt(b.amountCents);
      diff = amountA === amountB ? 0 : amountA > amountB ? 1 : -1;
    } else if (effective.key === "updatedAt") {
      diff =
        parseTimestamp(a.updatedAt, a.occurredAt) -
        parseTimestamp(b.updatedAt, b.occurredAt);
    } else {
      diff =
        parseTimestamp(a.createdAt, a.occurredAt) -
        parseTimestamp(b.createdAt, b.occurredAt);
    }

    if (diff !== 0) {
      return diff * factor;
    }
    const createdDiff =
      parseTimestamp(b.createdAt, b.occurredAt) -
      parseTimestamp(a.createdAt, a.occurredAt);
    if (createdDiff !== 0) return createdDiff;
    if (b.sequenceNo !== a.sequenceNo) return b.sequenceNo - a.sequenceNo;
    return b.id.localeCompare(a.id);
  });
}
