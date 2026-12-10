import { getCurrentScope, onScopeDispose, watch, type Ref } from "vue";
import type { LocationQuery, LocationQueryRaw, RouteLocationNormalizedLoaded, Router } from "vue-router";
import { readSingleRouteQuery } from "./new-tab-navigation";

export interface UrlStringFieldConfig {
  type: "string";
  state: Ref<string>;
  queryKey?: string;
  defaultValue?: string;
  debounceMs?: number;
}

export interface UrlEnumFieldConfig<T extends string = string> {
  type: "enum";
  state: Ref<T>;
  allowed: readonly T[];
  defaultValue: T;
  queryKey?: string;
  debounceMs?: number;
  /** 可选自定义解析器（用于兼容历史旧值映射与权限回退） */
  parse?: (raw: string) => T;
  /** 为 true 时即使为默认值也保留在 URL 中 */
  keepDefault?: boolean;
}

export interface UrlPageFieldConfig {
  type: "page";
  state: Ref<number>;
  queryKey?: string;
  defaultValue?: number;
  debounceMs?: number;
}

export type UrlQueryFieldConfig =
  | UrlStringFieldConfig
  | UrlEnumFieldConfig<string>
  | UrlPageFieldConfig;

export type UrlQuerySyncSchema = Record<string, UrlQueryFieldConfig>;

export interface UseUrlQuerySyncOptions {
  route: Pick<RouteLocationNormalizedLoaded, "path" | "query" | "hash">;
  router: Pick<Router, "replace">;
  fields: UrlQuerySyncSchema;
  /** 当外部路由 query 发生变化（如前进/后退）同步完 state 后的可选回调 */
  onExternalSync?: () => void;
}

function resolveQueryKey(name: string, config: UrlQueryFieldConfig): string {
  return config.queryKey ?? name;
}

export function parseFieldFromQuery(
  query: LocationQuery | Record<string, unknown>,
  name: string,
  config: UrlQueryFieldConfig
): string | number {
  const key = resolveQueryKey(name, config);
  const raw = readSingleRouteQuery(query, key);

  if (config.type === "string") {
    return raw || (config.defaultValue ?? "");
  }
  if (config.type === "enum") {
    if (config.parse) {
      const normalized = config.parse(raw);
      return config.allowed.includes(normalized) ? normalized : config.defaultValue;
    }
    return config.allowed.includes(raw) ? raw : config.defaultValue;
  }
  const defaultPage = config.defaultValue ?? 1;
  if (!raw) return defaultPage;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : defaultPage;
}

export function serializeFieldToQueryValue(config: UrlQueryFieldConfig): string | undefined {
  if (config.type === "string") {
    const trimmed = config.state.value.trim();
    const defaultVal = (config.defaultValue ?? "").trim();
    return trimmed && trimmed !== defaultVal ? trimmed : undefined;
  }
  if (config.type === "enum") {
    const current = config.state.value;
    if (!config.allowed.includes(current)) {
      return undefined;
    }
    if (!config.keepDefault && current === config.defaultValue) {
      return undefined;
    }
    return current;
  }
  const defaultPage = config.defaultValue ?? 1;
  const current = config.state.value;
  return Number.isSafeInteger(current) && current > defaultPage ? String(current) : undefined;
}

/**
 * 基于当前 route.query 构建下一次 router.replace 的 query 对象：
 * - 完整保留所有不受管的 query 键（例如 `?recordId=`、`?projectId=`、`?editId=`）；
 * - 默认值与空值自动省略，保持 URL 简洁。
 */
export function buildSyncedRouteQuery(
  currentQuery: LocationQuery | Record<string, unknown>,
  fields: UrlQuerySyncSchema
): LocationQueryRaw {
  const nextQuery: LocationQueryRaw = {};
  for (const [key, value] of Object.entries(currentQuery)) {
    if (value !== undefined) {
      nextQuery[key] = value as LocationQueryRaw[string];
    }
  }

  for (const [name, config] of Object.entries(fields)) {
    const key = resolveQueryKey(name, config);
    const serialized = serializeFieldToQueryValue(config);
    if (serialized === undefined) {
      delete nextQuery[key];
    } else {
      nextQuery[key] = serialized;
    }
  }

  return nextQuery;
}

function normalizeQueryEntry(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((item) => (item === null || item === undefined ? "" : String(item))).join("\u0000");
  }
  return value === null || value === undefined ? "" : String(value);
}

export function isSameRouteQuery(
  left: LocationQuery | LocationQueryRaw | Record<string, unknown>,
  right: LocationQuery | LocationQueryRaw | Record<string, unknown>
): boolean {
  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined).sort();
  const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i];
    if (key !== rightKeys[i]) return false;
    if (normalizeQueryEntry(left[key]) !== normalizeQueryEntry(right[key])) return false;
  }
  return true;
}

/**
 * 将台账搜索关键词、状态筛选、页签与页码与 URL Query 双向同步（仅使用 router.replace，保留其他参数）。
 */
export function useUrlQuerySync(options: UseUrlQuerySyncOptions) {
  const { route, router, fields, onExternalSync } = options;
  let syncingFromRoute = false;
  let disposed = false;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let microtaskScheduled = false;
  const pendingSelfQueries: LocationQueryRaw[] = [];
  const pendingDebouncedFields = new Set<string>();

  function cancelPendingWrites() {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    microtaskScheduled = false;
    pendingDebouncedFields.clear();
  }

  function applyFromRoute(
    query: LocationQuery,
    opts: { onlyPresentKeys?: boolean; preservePendingDebounced?: boolean } = {}
  ) {
    const { onlyPresentKeys = false, preservePendingDebounced = false } = opts;
    let changed = false;
    syncingFromRoute = true;
    try {
      for (const [name, config] of Object.entries(fields)) {
        const key = resolveQueryKey(name, config);
        if (onlyPresentKeys && !Object.prototype.hasOwnProperty.call(query, key)) {
          continue;
        }
        if (preservePendingDebounced && pendingDebouncedFields.has(name)) {
          continue;
        }
        const parsed = parseFieldFromQuery(query, name, config);
        if (config.type === "page") {
          if (config.state.value !== parsed) {
            config.state.value = parsed as number;
            changed = true;
          }
        } else if (config.type === "string") {
          if (config.state.value.trim() !== parsed) {
            config.state.value = parsed as string;
            changed = true;
          }
        } else if (config.state.value !== parsed) {
          config.state.value = parsed as string;
          changed = true;
        }
      }
    } finally {
      syncingFromRoute = false;
    }
    return changed;
  }

  function flushToRoute() {
    if (disposed) return false;
    cancelPendingWrites();
    if (syncingFromRoute) return false;
    const nextQuery = buildSyncedRouteQuery(route.query, fields);
    if (isSameRouteQuery(route.query, nextQuery)) return false;
    pendingSelfQueries.push(nextQuery);
    if (pendingSelfQueries.length > 8) {
      pendingSelfQueries.shift();
    }
    void Promise.resolve(
      router.replace({
        path: route.path,
        query: nextQuery,
        hash: route.hash
      })
    ).catch(() => {
      const idx = pendingSelfQueries.indexOf(nextQuery);
      if (idx !== -1) pendingSelfQueries.splice(idx, 1);
    });
    return true;
  }

  function scheduleWrite(fieldName: string, debounceMs: number) {
    if (disposed || syncingFromRoute) return;
    if (debounceMs <= 0) {
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      pendingDebouncedFields.delete(fieldName);
      if (microtaskScheduled) return;
      microtaskScheduled = true;
      queueMicrotask(() => {
        if (!microtaskScheduled) return;
        microtaskScheduled = false;
        flushToRoute();
      });
      return;
    }
    pendingDebouncedFields.add(fieldName);
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      flushToRoute();
    }, debounceMs);
  }

  // Hydrate initial values synchronously from query keys explicitly present in current URL
  applyFromRoute(route.query, { onlyPresentKeys: true });

  // Watch each managed field ref synchronously so syncingFromRoute suppresses echo deterministically
  for (const [name, config] of Object.entries(fields)) {
    const defaultDebounce = config.type === "string" ? 250 : 0;
    const delay = config.debounceMs ?? defaultDebounce;
    watch(
      () => config.state.value,
      () => {
        if (syncingFromRoute) return;
        scheduleWrite(name, delay);
      },
      { flush: "sync" }
    );
  }

  // Watch external URL query updates (e.g. browser back/forward) while ignoring our own router.replace echo
  watch(
    () => route.query,
    (nextQuery) => {
      const matchedIdx = pendingSelfQueries.findIndex((candidate) =>
        isSameRouteQuery(nextQuery, candidate)
      );
      if (matchedIdx !== -1) {
        pendingSelfQueries.splice(0, matchedIdx + 1);
        return;
      }
      pendingSelfQueries.length = 0;
      cancelPendingWrites();
      const changed = applyFromRoute(nextQuery);
      if (changed) {
        onExternalSync?.();
      }
    }
  );

  const cleanup = () => {
    disposed = true;
    pendingSelfQueries.length = 0;
    cancelPendingWrites();
  };
  if (getCurrentScope()) {
    onScopeDispose(cleanup);
  }

  return {
    flush: flushToRoute,
    hydrateFromRoute: () => applyFromRoute(route.query)
  };
}
