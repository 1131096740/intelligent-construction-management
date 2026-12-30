import { BadRequestException } from "@nestjs/common";

export interface ApprovalProgressSearchFilters {
  keyword?: unknown;
  projectId?: unknown;
  applicant?: unknown;
  dateFrom?: unknown;
  dateTo?: unknown;
}

export interface NormalizedApprovalProgressSearchFilters {
  keyword?: string;
  projectId?: string;
  applicant?: string;
  dateFrom?: string;
  dateTo?: string;
}

function normalizeOptionalFilterText(value: unknown, errorMessage: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new BadRequestException(errorMessage);
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeOptionalFilterDate(value: unknown, fieldLabel: string): string | undefined {
  const trimmed = normalizeOptionalFilterText(value, `${fieldLabel}格式不正确`);
  if (!trimmed) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    throw new BadRequestException(`${fieldLabel}格式不正确，请使用 YYYY-MM-DD`);
  }
  const [yearText, monthText, dayText] = trimmed.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() + 1 !== month ||
    parsed.getUTCDate() !== day
  ) {
    throw new BadRequestException(`${fieldLabel}不是有效日期`);
  }
  return trimmed;
}

export function normalizeApprovalProgressSearchFilters(
  raw?: ApprovalProgressSearchFilters
): NormalizedApprovalProgressSearchFilters {
  if (!raw) return {};
  const keyword = normalizeOptionalFilterText(raw.keyword, "关键词参数格式不正确");
  const projectId = normalizeOptionalFilterText(raw.projectId, "项目参数格式不正确");
  const applicant = normalizeOptionalFilterText(raw.applicant, "提交人参数格式不正确");
  const dateFrom = normalizeOptionalFilterDate(raw.dateFrom, "开始日期");
  const dateTo = normalizeOptionalFilterDate(raw.dateTo, "结束日期");
  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new BadRequestException("开始日期不能晚于结束日期");
  }
  return {
    ...(keyword ? { keyword } : {}),
    ...(projectId ? { projectId } : {}),
    ...(applicant ? { applicant } : {}),
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {})
  };
}

export function hasApprovalProgressSearchFilters(
  filters?: NormalizedApprovalProgressSearchFilters
): boolean {
  if (!filters) return false;
  return Boolean(
    filters.keyword ||
      filters.projectId ||
      filters.applicant ||
      filters.dateFrom ||
      filters.dateTo
  );
}

const shanghaiDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

function shanghaiDateKey(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = shanghaiDateFormatter.formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return year && month && day ? `${year}-${month}-${day}` : null;
}

export interface FilterableApprovalProgressItem {
  businessType?: string | null;
  businessTypeLabel?: string | null;
  businessCode?: string | null;
  title?: string | null;
  summary?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  payerName?: string | null;
  payeeName?: string | null;
  handlerName?: string | null;
  applicantName?: string | null;
  purchaserName?: string | null;
  applicant?: { id?: string | null; name?: string | null } | null;
  resultLabel?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  rejection?: {
    comment?: string | null;
    actedAt?: string | null;
    actor?: { name?: string | null } | null;
  } | null;
  history?: ReadonlyArray<{
    comment?: string | null;
    actor?: { name?: string | null } | null;
  }>;
}

export function matchesApprovalProgressSearchFilters(
  item: FilterableApprovalProgressItem,
  filters?: NormalizedApprovalProgressSearchFilters
): boolean {
  if (!filters || !hasApprovalProgressSearchFilters(filters)) return true;

  if (filters.projectId && item.projectId !== filters.projectId) {
    return false;
  }

  if (filters.applicant) {
    const target = filters.applicant;
    const targetLower = target.toLocaleLowerCase();
    const matchesId = item.applicant?.id === target;
    const personNames = [
      item.applicantName,
      item.applicant?.name,
      item.handlerName,
      item.purchaserName
    ];
    const matchesName = personNames.some(
      (name) => typeof name === "string" && name.toLocaleLowerCase().includes(targetLower)
    );
    if (!matchesId && !matchesName) return false;
  }

  if (filters.dateFrom || filters.dateTo) {
    const endedTimestamp = item.rejection?.actedAt || item.updatedAt || item.createdAt;
    const dateKey = shanghaiDateKey(endedTimestamp);
    if (!dateKey) return false;
    if (filters.dateFrom && dateKey < filters.dateFrom) return false;
    if (filters.dateTo && dateKey > filters.dateTo) return false;
  }

  if (filters.keyword) {
    const keywordLower = filters.keyword.toLocaleLowerCase();
    const parts: Array<string | null | undefined> = [
      item.title,
      item.summary,
      item.businessCode,
      item.businessType,
      item.businessTypeLabel,
      item.projectName,
      item.payerName,
      item.payeeName,
      item.handlerName,
      item.applicantName,
      item.applicant?.name,
      item.purchaserName,
      item.resultLabel,
      item.rejection?.comment,
      item.rejection?.actor?.name
    ];
    if (Array.isArray(item.history)) {
      for (const entry of item.history) {
        if (entry.comment) parts.push(entry.comment);
        if (entry.actor?.name) parts.push(entry.actor.name);
      }
    }
    const matched = parts.some(
      (part) => typeof part === "string" && part.length > 0 && part.toLocaleLowerCase().includes(keywordLower)
    );
    if (!matched) return false;
  }

  return true;
}
