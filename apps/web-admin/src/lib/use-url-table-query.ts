import { computed, getCurrentScope, onScopeDispose, watch, type Ref } from "vue";
import type { LocationQuery, LocationQueryRaw, RouteLocationNormalizedLoaded, Router } from "vue-router";
import { todayBeijingDate } from "./date-display";
import { readSingleRouteQuery } from "./new-tab-navigation";
import {
  isSameRouteQuery,
  useUrlQuerySync,
  type UrlQueryFieldConfig,
  type UrlQuerySyncSchema
} from "./url-query-sync";

export type DateRangePresetKey =
  | "this_month"
  | "last_7_days"
  | "last_30_days"
  | "this_quarter"
  | "this_year";

export interface DateRangeValue {
  dateFrom: string;
  dateTo: string;
}

export interface TableQuickPresetOption<TPatch extends Record<string, unknown> = Record<string, unknown>> {
  key: string;
  label: string;
  description?: string;
  patch: TPatch;
}

export interface UseUrlTableQueryOptions {
  route: Pick<RouteLocationNormalizedLoaded, "path" | "query" | "hash">;
  router: Pick<Router, "replace">;
  /** Optional keyword ref (mapped to `keywordQueryKey`, default `q`). */
  keyword?: Ref<string>;
  keywordQueryKey?: string;
  keywordDebounceMs?: number;
  /** Optional canonical `?projectId=` ref (automatically reads & merges legacy `?project=`). */
  projectId?: Ref<string>;
  /** Optional page ref (mapped to `pageQueryKey`, default `page`). */
  page?: Ref<number>;
  pageQueryKey?: string;
  /** Additional synced fields (status, tab/view, dateFrom, dateTo, year, month, mode, etc.). */
  fields?: UrlQuerySyncSchema;
  /** Callback invoked when external route query changes (e.g. browser back/forward). */
  onExternalSync?: () => void;
  /** Optional custom sync runner (defaults to `useUrlQuerySync`). */
  syncFn?: typeof useUrlQuerySync;
  /** Optional legacy project alias normalization hook when `?project=` is present without `?projectId=`. */
  normalizeLegacyProject?: (rawLegacyProject: string) => string;
  /** Strip legacy `?project=` after canonical `?projectId=` has been hydrated (default true when `projectId` is managed). */
  stripLegacyProjectAlias?: boolean;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function parseIsoDateParts(dateText: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(dateText.trim());
  if (!match) {
    return parseIsoDateParts(todayBeijingDate());
  }
  return {
    year: Number.parseInt(match[1], 10),
    month: Number.parseInt(match[2], 10),
    day: Number.parseInt(match[3], 10)
  };
}

function formatUtcDateParts(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function addDaysToIsoDate(dateText: string, deltaDays: number): string {
  const { year, month, day } = parseIsoDateParts(dateText);
  const utc = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatUtcDateParts(utc);
}

/**
 * Pure Beijing-date range helper for common quick filter chips.
 */
export function buildDateRangePreset(
  preset: DateRangePresetKey,
  baseDateText: string = todayBeijingDate()
): DateRangeValue {
  const normalizedBase = /^\d{4}-\d{2}-\d{2}$/u.test(baseDateText.trim())
    ? baseDateText.trim()
    : todayBeijingDate();
  const { year, month } = parseIsoDateParts(normalizedBase);

  if (preset === "this_month") {
    return {
      dateFrom: `${year}-${pad2(month)}-01`,
      dateTo: normalizedBase
    };
  }
  if (preset === "last_7_days") {
    return {
      dateFrom: addDaysToIsoDate(normalizedBase, -6),
      dateTo: normalizedBase
    };
  }
  if (preset === "last_30_days") {
    return {
      dateFrom: addDaysToIsoDate(normalizedBase, -29),
      dateTo: normalizedBase
    };
  }
  if (preset === "this_quarter") {
    const quarterStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
    return {
      dateFrom: `${year}-${pad2(quarterStartMonth)}-01`,
      dateTo: normalizedBase
    };
  }
  return {
    dateFrom: `${year}-01-01`,
    dateTo: normalizedBase
  };
}

/**
 * Reads canonical `?projectId=` first and transparently falls back to legacy `?project=`.
 */
export function resolveCanonicalProjectIdQuery(
  query: LocationQuery | Record<string, unknown>
): string {
  const canonical = readSingleRouteQuery(query, "projectId");
  if (canonical) return canonical;
  return readSingleRouteQuery(query, "project");
}

/**
 * Builds a clean route query object using only canonical `?projectId=` (never emitting `?project=`).
 */
export function buildCanonicalProjectQuery(
  projectId: string | null | undefined,
  extra: LocationQueryRaw = {}
): LocationQueryRaw {
  const nextQuery: LocationQueryRaw = { ...extra };
  delete nextQuery.project;
  const normalizedProjectId = typeof projectId === "string" ? projectId.trim() : "";
  if (normalizedProjectId) {
    nextQuery.projectId = normalizedProjectId;
  } else {
    delete nextQuery.projectId;
  }
  return nextQuery;
}

/**
 * Matches a route query against a single date range preset for active chip highlighting.
 */
export function isDateRangePresetActive(
  preset: DateRangePresetKey,
  dateFrom: string,
  dateTo: string,
  baseDateText: string = todayBeijingDate()
): boolean {
  const range = buildDateRangePreset(preset, baseDateText);
  return dateFrom.trim() === range.dateFrom && dateTo.trim() === range.dateTo;
}

/**
 * Unified URL-backed table query composable built on top of `useUrlQuerySync`:
 * - syncs keyword, canonical `projectId`, tab/view, custom filters, and page via `router.replace`;
 * - automatically merges legacy `?project=` links into `?projectId=`;
 * - exposes `resetFilters` and `applyPreset` for one-click reset and quick filter chips.
 */
export function useUrlTableQuery(options: UseUrlTableQueryOptions) {
  const {
    route,
    router,
    keyword,
    keywordQueryKey = "q",
    keywordDebounceMs = 250,
    projectId,
    page,
    pageQueryKey = "page",
    fields = {},
    onExternalSync,
    syncFn = useUrlQuerySync,
    normalizeLegacyProject,
    stripLegacyProjectAlias = true
  } = options;

  const schema: UrlQuerySyncSchema = { ...fields };
  if (keyword) {
    schema[keywordQueryKey] = {
      type: "string",
      state: keyword,
      queryKey: keywordQueryKey,
      debounceMs: keywordDebounceMs
    };
  }
  if (projectId) {
    schema.projectId = {
      type: "string",
      state: projectId,
      queryKey: "projectId",
      debounceMs: 0
    };
  }
  if (page) {
    schema[pageQueryKey] = {
      type: "page",
      state: page,
      queryKey: pageQueryKey,
      debounceMs: 0
    };
  }

  let disposed = false;

  const hasLegacyProjectAlias = computed(() =>
    Boolean(!readSingleRouteQuery(route.query, "projectId") && readSingleRouteQuery(route.query, "project"))
  );

  const activeProjectIdQuery = computed(() => resolveCanonicalProjectIdQuery(route.query));

  function replaceQuery(nextQuery: LocationQueryRaw) {
    if (disposed || isSameRouteQuery(route.query, nextQuery)) return false;
    void Promise.resolve(
      router.replace({
        path: route.path,
        query: nextQuery,
        hash: route.hash
      })
    ).catch(() => undefined);
    return true;
  }

  function mergeLegacyProjectFromQuery(query: LocationQuery, shouldStrip: boolean): boolean {
    if (!projectId) return false;
    const canonical = readSingleRouteQuery(query, "projectId");
    const legacy = readSingleRouteQuery(query, "project");
    if (canonical || !legacy) return false;

    const normalized = normalizeLegacyProject ? normalizeLegacyProject(legacy) : legacy;
    const changed = projectId.value.trim() !== normalized.trim();
    if (changed) {
      projectId.value = normalized;
    }
    if (shouldStrip) {
      const nextQuery: LocationQueryRaw = { ...query };
      delete nextQuery.project;
      if (normalized.trim()) {
        nextQuery.projectId = normalized.trim();
      } else {
        delete nextQuery.projectId;
      }
      replaceQuery(nextQuery);
    }
    return changed;
  }

  // Hydrate legacy `?project=` before handing schema to `useUrlQuerySync`
  const hadLegacyOnInit = mergeLegacyProjectFromQuery(route.query, stripLegacyProjectAlias);

  const syncHandle = syncFn({
    route,
    router,
    fields: schema,
    onExternalSync: () => {
      if (projectId) {
        mergeLegacyProjectFromQuery(route.query, stripLegacyProjectAlias);
      }
      onExternalSync?.();
    }
  });

  if (hadLegacyOnInit && stripLegacyProjectAlias && projectId?.value.trim()) {
    // Ensure the synced route query also reflects all current fields without legacy `?project=`
    queueMicrotask(() => {
      if (!disposed && readSingleRouteQuery(route.query, "project")) {
        const nextQuery: LocationQueryRaw = { ...route.query };
        delete nextQuery.project;
        if (projectId.value.trim()) {
          nextQuery.projectId = projectId.value.trim();
        }
        replaceQuery(nextQuery);
      }
    });
  }

  if (projectId) {
    watch(
      () => route.query.project,
      (rawLegacy) => {
        if (disposed || !rawLegacy) return;
        const changed = mergeLegacyProjectFromQuery(route.query, stripLegacyProjectAlias);
        if (changed) {
          onExternalSync?.();
        }
      }
    );
  }

  function resetFieldToDefault(config: UrlQueryFieldConfig) {
    if (config.type === "string") {
      config.state.value = config.defaultValue ?? "";
    } else if (config.type === "enum") {
      config.state.value = config.defaultValue;
    } else {
      config.state.value = config.defaultValue ?? 1;
    }
  }

  function resetFilters(
    customReset?: () => void,
    options?: {
      clearKeys?: readonly string[];
      preserveKeys?: readonly string[];
      afterReset?: () => void;
    }
  ) {
    const preserve = new Set(options?.preserveKeys ?? []);
    if (customReset) {
      customReset();
    } else {
      for (const [name, config] of Object.entries(schema)) {
        if (!preserve.has(name)) {
          resetFieldToDefault(config);
        }
      }
    }
    if (page && !preserve.has(pageQueryKey)) {
      page.value = 1;
    }
    const keysToClear = [...(options?.clearKeys ?? []), "project"];
    if (keysToClear.some((key) => Object.prototype.hasOwnProperty.call(route.query, key))) {
      const nextQuery: LocationQueryRaw = { ...route.query };
      for (const key of keysToClear) {
        if (!preserve.has(key)) {
          delete nextQuery[key];
        }
      }
      replaceQuery(nextQuery);
    }
    syncHandle.flush();
    options?.afterReset?.();
  }

  function applyPreset(mutate: () => void, options?: { resetPage?: boolean; afterApply?: () => void }) {
    const { resetPage = true, afterApply } = options ?? {};
    mutate();
    if (resetPage && page) {
      page.value = 1;
    }
    syncHandle.flush();
    afterApply?.();
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true;
    });
  }

  return {
    flush: syncHandle.flush,
    hydrateFromRoute: syncHandle.hydrateFromRoute,
    resetFilters,
    applyPreset,
    activeProjectIdQuery,
    hasLegacyProjectAlias
  };
}
