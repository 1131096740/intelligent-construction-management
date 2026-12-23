import type { TableSort } from "tdesign-vue-next";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import type {
  ProjectFundDisputeCapabilities,
  ProjectFundDisputeEntryReadModel,
  ProjectFundDisputeReadModel
} from "../../api/project-fund-dispute.api";
import type { ProjectOperatingProfileReadModel } from "../../api/project-operating-profile.api";
import { projectFundDisputeActions } from "./project-fund-dispute.state";

export interface ProjectFundDisputeTableRow
  extends Omit<ProjectFundDisputeEntryReadModel, "handlerName" | "createdAt"> {
  businessCode: string;
  counterpartyNameSnapshot: string;
  disputeKind: ProjectFundDisputeReadModel["disputeKind"];
  custodianCompanyName: string;
  handlerName: string;
  createdAt: string | null;
  updatedAt: string | null;
  actions: ReturnType<typeof projectFundDisputeActions>;
}

export const DEFAULT_PROJECT_FUND_DISPUTE_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const PROJECT_FUND_DISPUTE_COLUMNS: readonly JgLedgerColumnDefinition<ProjectFundDisputeTableRow>[] = [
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
    key: "counterpartyNameSnapshot",
    label: "争议相对方",
    defaultWidth: 200,
    minWidth: 150,
    cellRole: "full-name"
  },
  {
    key: "custodianCompanyName",
    label: "资金持有主体",
    defaultWidth: 200,
    minWidth: 150,
    cellRole: "full-name"
  },
  {
    key: "disputeSummary",
    label: "争议摘要",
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
    align: "right",
    cellRole: "money",
    sortable: true
  },
  {
    key: "occurredAt",
    label: "业务发生日",
    defaultWidth: 124,
    minWidth: 112,
    cellRole: "time",
    sortable: true
  },
  {
    key: "handlerName",
    label: "经办人",
    defaultWidth: 108,
    minWidth: 88,
    cellRole: "short"
  },
  {
    key: "status",
    label: "状态",
    defaultWidth: 124,
    minWidth: 104,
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
    key: "actions",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 256,
    minWidth: 124,
    cellRole: "actions",
    resizable: false
  }
];

function trimText(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

export function resolveDisputeCustodianCompanyName(
  dispute: Pick<
    ProjectFundDisputeReadModel,
    "fundHolderKind" | "fundHolderId" | "custodianCompanyName"
  >,
  profile: ProjectOperatingProfileReadModel | null | undefined
): string {
  const explicit = trimText(dispute.custodianCompanyName);
  if (explicit) return explicit;
  if (dispute.fundHolderKind === "construction_enterprise") {
    const holder = profile?.constructionEnterprise;
    return holder?.businessPartyVersionId === dispute.fundHolderId
      ? holder.name
      : "施工企业（原档案）";
  }
  return (
    profile?.participatingCompanies.find(
      (company) => company.companyEntityId === dispute.fundHolderId
    )?.companyName ?? "参与公司（原档案）"
  );
}

export function buildProjectFundDisputeRows(
  disputes: readonly ProjectFundDisputeReadModel[],
  capabilities: ProjectFundDisputeCapabilities,
  profile: ProjectOperatingProfileReadModel | null | undefined,
  currentUserId?: string | null
): ProjectFundDisputeTableRow[] {
  return disputes.flatMap((dispute) =>
    dispute.entries.map((entry) => {
      // 严禁把 preparedByUserId UUID 裸露到界面，缺失姓名时安全降级占位符。
      const handlerName = trimText(entry.handlerName) || trimText(dispute.handlerName) || "—";
      const custodianCompanyName = resolveDisputeCustodianCompanyName(dispute, profile);
      const createdAt = trimText(entry.createdAt) || trimText(dispute.createdAt) || null;
      const updatedAt = trimText(dispute.updatedAt) || trimText(entry.confirmedAt) || createdAt;

      return {
        ...entry,
        businessCode: dispute.businessCode,
        counterpartyNameSnapshot: dispute.counterpartyNameSnapshot,
        disputeKind: dispute.disputeKind,
        custodianCompanyName,
        handlerName,
        createdAt,
        updatedAt,
        actions: projectFundDisputeActions(entry, capabilities, currentUserId)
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

export function resolveNextProjectFundDisputeSort(
  nextSort: TableSort | null | undefined,
  previousSort: PersonalTableSort | null | undefined
): PersonalTableSort {
  const candidate = Array.isArray(nextSort) ? nextSort[0] : nextSort;
  if (!candidate || typeof candidate.sortBy !== "string") {
    // TDesign 表头排序循环为 asc -> desc -> none (undefined)；
    // 默认按 createdAt 倒序时点击「提交时间」表头会触发 none，直接顺滑切到升序避免卡死在倒序。
    if (
      previousSort?.key === DEFAULT_PROJECT_FUND_DISPUTE_SORT.key &&
      previousSort.direction === "desc"
    ) {
      return { key: DEFAULT_PROJECT_FUND_DISPUTE_SORT.key, direction: "asc" };
    }
    return { ...DEFAULT_PROJECT_FUND_DISPUTE_SORT };
  }
  return {
    key: candidate.sortBy,
    direction: candidate.descending ? "desc" : "asc"
  };
}

export function sortProjectFundDisputeRows(
  rows: readonly ProjectFundDisputeTableRow[],
  sort: PersonalTableSort | null | undefined
): ProjectFundDisputeTableRow[] {
  const effective = sort ?? DEFAULT_PROJECT_FUND_DISPUTE_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;

  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "amountCents") {
      const amountA = parseCentsBigInt(a.amountCents);
      const amountB = parseCentsBigInt(b.amountCents);
      diff = amountA === amountB ? 0 : amountA > amountB ? 1 : -1;
    } else if (effective.key === "occurredAt") {
      diff = parseTimestamp(a.occurredAt) - parseTimestamp(b.occurredAt);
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
