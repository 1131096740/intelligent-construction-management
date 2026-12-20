import type { TableSort } from "tdesign-vue-next";
import type { TemporaryContractAdvanceListItemReadModel } from "@jiangkong/shared-domain";
import type { PersonalTableSort } from "../../app/personal-table-preferences";
import type { JgLedgerColumnDefinition } from "../../app/use-table-preferences";
import type {
  TemporaryContractAdvanceListItemWithHandlers,
  TemporaryContractAdvanceSortParam
} from "../../api/temporary-contract-advance.api";
import { LEDGER_PENDING_HANDLER_COLUMN_TITLE } from "../../lib/ledger-plain-text";

export const DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

export const TEMPORARY_CONTRACT_ADVANCE_COLUMNS: readonly JgLedgerColumnDefinition<TemporaryContractAdvanceListItemWithHandlers>[] = [
  {
    key: "code",
    label: "暂付单号",
    required: true,
    fixed: "left",
    defaultWidth: 148,
    minWidth: 136,
    cellRole: "code"
  },
  {
    key: "projectName",
    label: "所属项目",
    defaultWidth: 148,
    minWidth: 132,
    cellRole: "full-name"
  },
  {
    key: "payeeNameSnapshot",
    label: "收款方",
    defaultWidth: 144,
    minWidth: 128,
    cellRole: "full-name"
  },
  {
    key: "expectedSignDate",
    label: "预计补签日",
    defaultWidth: 128,
    minWidth: 112,
    cellRole: "time"
  },
  {
    key: "approvedOrRequested",
    label: "申请/批准金额",
    defaultWidth: 136,
    minWidth: 120,
    align: "right",
    cellRole: "money",
    sortable: true
  },
  {
    key: "openBalanceCents",
    label: "未核销余额",
    defaultWidth: 128,
    minWidth: 110,
    align: "right",
    cellRole: "money"
  },
  {
    key: "statusLabel",
    label: "状态",
    defaultWidth: 120,
    minWidth: 104,
    cellRole: "short"
  },
  {
    key: "payerCompanyNameSnapshot",
    label: "我方付款主体",
    defaultVisible: false,
    defaultWidth: 196,
    minWidth: 150,
    cellRole: "full-name"
  },
  {
    key: "expectedContractSummary",
    label: "拟签合同事项",
    defaultVisible: false,
    defaultWidth: 220,
    minWidth: 160,
    cellRole: "summary"
  },
  {
    key: "urgencyReason",
    label: "急付原因",
    defaultVisible: false,
    defaultWidth: 220,
    minWidth: 160,
    cellRole: "summary"
  },
  {
    key: "paidAmountCents",
    label: "已实付",
    defaultVisible: false,
    defaultWidth: 132,
    minWidth: 110,
    align: "right",
    cellRole: "money"
  },
  {
    key: "currentHandler",
    label: LEDGER_PENDING_HANDLER_COLUMN_TITLE,
    defaultVisible: false,
    defaultWidth: 156,
    minWidth: 124,
    cellRole: "full-name"
  },
  {
    key: "applicantName",
    label: "经办人",
    defaultVisible: false,
    defaultWidth: 108,
    minWidth: 88,
    cellRole: "short"
  },
  {
    key: "createdAt",
    label: "提交时间",
    defaultVisible: false,
    defaultWidth: 156,
    minWidth: 140,
    cellRole: "time",
    sortable: true
  },
  {
    key: "updatedAt",
    label: "更新时间",
    defaultVisible: false,
    defaultWidth: 156,
    minWidth: 140,
    cellRole: "time",
    sortable: true
  },
  {
    key: "actions",
    label: "操作",
    required: true,
    fixed: "right",
    defaultWidth: 96,
    minWidth: 88,
    cellRole: "actions",
    resizable: false
  }
];

function parseIsoTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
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

export function resolveNextTemporaryContractAdvanceSort(
  nextSort: TableSort | null | undefined,
  previousSort: PersonalTableSort | null | undefined
): PersonalTableSort {
  const candidate = Array.isArray(nextSort) ? nextSort[0] : nextSort;
  if (!candidate || typeof candidate.sortBy !== "string") {
    // TDesign 表头排序循环为 asc -> desc -> none (undefined)；
    // 默认按 createdAt 倒序时点击「提交时间」表头会触发 none，直接顺滑切到升序避免卡死在倒序。
    if (
      previousSort?.key === DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT.key &&
      previousSort.direction === "desc"
    ) {
      return { key: DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT.key, direction: "asc" };
    }
    return { ...DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT };
  }
  return {
    key: candidate.sortBy,
    direction: candidate.descending ? "desc" : "asc"
  };
}

export function toTemporaryContractAdvanceSortParam(
  sort: PersonalTableSort | null | undefined
): TemporaryContractAdvanceSortParam {
  const effective = sort ?? DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT;
  const dir = effective.direction === "asc" ? "asc" : "desc";
  if (effective.key === "updatedAt") {
    return `updatedAt:${dir}`;
  }
  if (effective.key === "approvedOrRequested") {
    return `requestedAmount:${dir}`;
  }
  return `createdAt:${dir}`;
}

export function sortTemporaryContractAdvanceRows<
  T extends TemporaryContractAdvanceListItemReadModel
>(
  rows: readonly T[],
  sort: PersonalTableSort | null | undefined
): T[] {
  const effective = sort ?? DEFAULT_TEMPORARY_CONTRACT_ADVANCE_SORT;
  const factor = effective.direction === "asc" ? 1 : -1;

  return [...rows].sort((a, b) => {
    let diff = 0;
    if (effective.key === "approvedOrRequested") {
      const amountA = parseCentsBigInt(a.approvedAmountCents ?? a.requestedAmountCents);
      const amountB = parseCentsBigInt(b.approvedAmountCents ?? b.requestedAmountCents);
      diff = amountA === amountB ? 0 : amountA > amountB ? 1 : -1;
    } else if (effective.key === "updatedAt") {
      diff = parseIsoTimestamp(a.updatedAt) - parseIsoTimestamp(b.updatedAt);
    } else {
      diff = parseIsoTimestamp(a.createdAt) - parseIsoTimestamp(b.createdAt);
    }

    if (diff !== 0) {
      return diff * factor;
    }
    const createdDiff = parseIsoTimestamp(b.createdAt) - parseIsoTimestamp(a.createdAt);
    if (createdDiff !== 0) return createdDiff;
    return b.id.localeCompare(a.id);
  });
}
