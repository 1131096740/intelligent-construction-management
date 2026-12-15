import {
  computed,
  ref,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref
} from "vue";
import type { PrimaryTableCol, SortInfo, TableRowData, TableSort } from "tdesign-vue-next";
import {
  mergeAddedDefaultColumns,
  normalizeColumnOrder,
  normalizeColumnWidths,
  normalizeTableDensity,
  normalizeTableSort,
  normalizeVisibleColumnKeys,
  PERSONAL_TABLE_MAX_COLUMN_WIDTH,
  PERSONAL_TABLE_MIN_COLUMN_WIDTH,
  readPersonalTablePreferences,
  writePersonalTablePreferences,
  type PersonalTableDensity,
  type PersonalTableSort
} from "./personal-table-preferences";
import {
  JgLedgerSummaryCell,
  resolveLedgerCellRoleClass,
  type JgLedgerCellRole,
  type JgLedgerColumnSettingOption,
  type JgLedgerTablePreferencesBinding
} from "../components/jg-ledger-table.config";

export interface JgLedgerColumnDefinition<TRow extends TableRowData = TableRowData> {
  /** 列唯一标识，同时作为 TDesign `colKey` */
  key: string;
  /** 列标题，默认作为 TDesign `title` */
  label: string;
  /** 首次无本地缓存时是否默认显示（默认 true） */
  defaultVisible?: boolean;
  /** 必要列：不可隐藏，始终显示 */
  required?: boolean;
  /** 默认列宽（px），同时作为列设置输入框 placeholder 回显 */
  defaultWidth?: number;
  /** 最小列宽（px，不低于 60） */
  minWidth?: number;
  /** 固定列位置；左/右固定列在 `resolvedColumns` 中始终固定在对应端 */
  fixed?: "left" | "right";
  /** 是否开启排序（true 使用受控排序，或传前端比较函数） */
  sortable?: boolean | ((a: TRow, b: TRow) => number);
  /** 排序方向限制 */
  sortType?: PrimaryTableCol<TRow>["sortType"];
  /** 单元格内容排版角色：决定防断字、自然折行或事由 3 行限高策略 */
  cellRole?: JgLedgerCellRole;
  /** 对齐方式（money 列默认 right） */
  align?: "left" | "right" | "center";
  /** 是否允许拖拽列宽（默认 true） */
  resizable?: boolean;
  /** 附加单元格样式类 */
  className?: string | string[];
  /** 显式覆盖省略号行为（默认 false，完整展示不截断） */
  ellipsis?: PrimaryTableCol<TRow>["ellipsis"];
  /** 表头省略配置 */
  ellipsisTitle?: PrimaryTableCol<TRow>["ellipsisTitle"];
  /** 自定义单元格渲染函数或插槽名 */
  cell?: PrimaryTableCol<TRow>["cell"];
  /** 自定义单元格/表头渲染函数 */
  render?: PrimaryTableCol<TRow>["render"];
  /** 自定义表头渲染函数或文案 */
  title?: PrimaryTableCol<TRow>["title"];
  /** 表尾渲染 */
  foot?: PrimaryTableCol<TRow>["foot"];
  /** 列跨度 */
  colspan?: number;
}

export interface UseTablePreferencesOptions<TRow extends TableRowData = TableRowData> {
  /** 页面/台账标识（用于构造 localStorage key） */
  pageId: string;
  /** 列结构版本号（变更默认列或结构时递增，默认 1） */
  schemaVersion?: number | string;
  /** 当前用户 ID（支持 ref / getter / 静态值，按人隔离偏好） */
  userId?: MaybeRefOrGetter<string | null | undefined>;
  /** 可选：显式指定完整 localStorage key（用于平滑兼容历史 key） */
  storageKey?: MaybeRefOrGetter<string | undefined>;
  /** 列定义数组（支持 ref / getter / 静态数组） */
  columns: MaybeRefOrGetter<readonly JgLedgerColumnDefinition<TRow>[]>;
  /** 无缓存时的默认排序 */
  defaultSort?: PersonalTableSort | null;
  /** 无缓存时的默认行高模式（默认 "standard"） */
  defaultDensity?: PersonalTableDensity;
  /** 版本迭代新增的默认可见列（兼容无 knownColumnKeys 的旧缓存） */
  newlyAddedDefaultKeys?: readonly string[];
  /** 可选自定义存储对象（默认使用 window.localStorage） */
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
}

export interface UseTablePreferencesReturn<TRow extends TableRowData = TableRowData>
  extends JgLedgerTablePreferencesBinding<TRow> {
  storageKey: ComputedRef<string>;
  visibleColumnKeys: Ref<string[]>;
  columnOrder: Ref<string[]>;
  columnWidths: Ref<Record<string, number>>;
  sort: Ref<PersonalTableSort | null>;
  density: Ref<PersonalTableDensity>;
  query: Ref<string>;
  hasCustomPreferences: ComputedRef<boolean>;
  setSort: (nextSort: PersonalTableSort | null) => void;
  setQuery: (nextQuery: string) => void;
  toggleDensity: () => void;
}

export function buildPersonalTableStorageKey(options: {
  pageId: string;
  schemaVersion?: number | string;
  userId?: string | null;
}): string {
  const version = options.schemaVersion ?? 1;
  const versionText = String(version).trim();
  const versionSegment = versionText.startsWith("v") ? versionText : `v${versionText}`;
  const userSegment =
    typeof options.userId === "string" && options.userId.trim()
      ? options.userId.trim()
      : "anonymous";
  return `jiangkong:web-admin:table:${options.pageId}:${versionSegment}:${userSegment}`;
}

function resolveDefaultStorage(
  explicitStorage?: Pick<Storage, "getItem" | "setItem"> | null
): Pick<Storage, "getItem" | "setItem"> | null {
  if (explicitStorage !== undefined) return explicitStorage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function ensureRequiredKeys(
  keys: readonly string[],
  columns: readonly Pick<JgLedgerColumnDefinition, "key" | "required" | "defaultVisible">[]
): string[] {
  const allowed = new Set(columns.map((col) => col.key));
  const result = new Set<string>();
  for (const key of keys) {
    if (allowed.has(key)) {
      result.add(key);
    }
  }
  for (const col of columns) {
    if (col.required) {
      result.add(col.key);
    }
  }
  if (result.size === 0) {
    for (const col of columns) {
      if (col.defaultVisible !== false) {
        result.add(col.key);
      }
    }
  }
  if (result.size === 0) {
    for (const col of columns) {
      result.add(col.key);
    }
  }
  return Array.from(result);
}

function getDefaultVisibleColumnKeys(
  columns: readonly Pick<JgLedgerColumnDefinition, "key" | "required" | "defaultVisible">[]
): string[] {
  const defaults = columns
    .filter((col) => col.required || col.defaultVisible !== false)
    .map((col) => col.key);
  return defaults.length > 0 ? defaults : columns.map((col) => col.key);
}

function mergeUnknownDefaultVisibleColumns(
  storage: Pick<Storage, "getItem"> | null,
  storageKey: string,
  visibleKeys: string[],
  columns: readonly Pick<JgLedgerColumnDefinition, "key" | "required" | "defaultVisible">[]
): string[] {
  if (!storage) return visibleKeys;
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return visibleKeys;
    const parsed = JSON.parse(raw) as { knownColumnKeys?: unknown };
    if (!Array.isArray(parsed.knownColumnKeys)) {
      return visibleKeys;
    }
    const known = new Set(
      parsed.knownColumnKeys.filter((item): item is string => typeof item === "string")
    );
    const merged = [...visibleKeys];
    for (const col of columns) {
      if (col.defaultVisible === false && !col.required) continue;
      if (!known.has(col.key) && !merged.includes(col.key)) {
        merged.push(col.key);
      }
    }
    return merged;
  } catch {
    return visibleKeys;
  }
}

function readNestedCellValue(row: TableRowData, key: string): string {
  if (!row || typeof row !== "object") return "";
  if (key in row) {
    const direct = row[key];
    return direct === null || direct === undefined ? "" : String(direct);
  }
  if (!key.includes(".")) return "";
  let current: unknown = row;
  for (const segment of key.split(".")) {
    if (!current || typeof current !== "object") return "";
    current = (current as Record<string, unknown>)[segment];
  }
  return current === null || current === undefined ? "" : String(current);
}

function mergeClassNames(
  base: string | string[] | undefined,
  extra: string | undefined
): string | string[] | undefined {
  const list: string[] = [];
  if (typeof base === "string" && base.trim()) {
    list.push(base.trim());
  } else if (Array.isArray(base)) {
    for (const item of base) {
      if (typeof item === "string" && item.trim()) list.push(item.trim());
    }
  }
  if (extra && !list.includes(extra)) {
    list.push(extra);
  }
  if (list.length === 0) return undefined;
  return list.length === 1 ? list[0] : list;
}

function parseIncomingSort(
  value: TableSort | PersonalTableSort | null | undefined,
  allKeys: string[]
): PersonalTableSort | null {
  if (!value) return null;
  const candidate = Array.isArray(value) ? value[0] : value;
  if (!candidate || typeof candidate !== "object") return null;

  if ("sortBy" in candidate && typeof candidate.sortBy === "string") {
    if (!allKeys.includes(candidate.sortBy)) return null;
    return {
      key: candidate.sortBy,
      direction: candidate.descending ? "desc" : "asc"
    };
  }
  return normalizeTableSort(candidate, allKeys);
}

export function useTablePreferences<TRow extends TableRowData = TableRowData>(
  options: UseTablePreferencesOptions<TRow>
): UseTablePreferencesReturn<TRow> {
  const storage = resolveDefaultStorage(options.storage);
  const defaultDensity = normalizeTableDensity(options.defaultDensity);
  const columnDefs = computed(() => [...toValue(options.columns)]);
  const allColumnKeys = computed(() => columnDefs.value.map((col) => col.key));
  const defaultVisibleKeys = computed(() => getDefaultVisibleColumnKeys(columnDefs.value));
  const defaultSortNormalized = computed(() =>
    normalizeTableSort(options.defaultSort ?? null, allColumnKeys.value)
  );

  const storageKey = computed(() => {
    const explicit = options.storageKey ? toValue(options.storageKey) : undefined;
    if (typeof explicit === "string" && explicit.trim()) {
      return explicit.trim();
    }
    return buildPersonalTableStorageKey({
      pageId: options.pageId,
      schemaVersion: options.schemaVersion,
      userId: options.userId ? toValue(options.userId) : undefined
    });
  });

  const query = ref("");
  const visibleColumnKeys = ref<string[]>([]);
  const columnOrder = ref<string[]>([]);
  const columnWidths = ref<Record<string, number>>({});
  const sort = ref<PersonalTableSort | null>(null);
  const density = ref<PersonalTableDensity>(defaultDensity);

  let isHydrating = false;

  function hydrate() {
    isHydrating = true;
    try {
      const cols = columnDefs.value;
      const keys = allColumnKeys.value;
      const key = storageKey.value;
      let raw: string | null = null;
      if (storage) {
        try {
          raw = storage.getItem(key);
        } catch {
          raw = null;
        }
      }

      if (!raw) {
        query.value = "";
        visibleColumnKeys.value = [...defaultVisibleKeys.value];
        columnOrder.value = [...keys];
        columnWidths.value = {};
        sort.value = defaultSortNormalized.value ? { ...defaultSortNormalized.value } : null;
        density.value = defaultDensity;
        return;
      }

      const loaded = readPersonalTablePreferences(storage, key, keys);
      let nextVisible = loaded.visibleColumnKeys;
      if (options.newlyAddedDefaultKeys?.length) {
        nextVisible = mergeAddedDefaultColumns(
          storage,
          key,
          nextVisible,
          keys,
          options.newlyAddedDefaultKeys
        );
      }
      nextVisible = mergeUnknownDefaultVisibleColumns(storage, key, nextVisible, cols);
      nextVisible = ensureRequiredKeys(nextVisible, cols);

      query.value = loaded.query;
      visibleColumnKeys.value = nextVisible;
      columnOrder.value = normalizeColumnOrder(loaded.columnOrder, keys);
      columnWidths.value = normalizeColumnWidths(loaded.columnWidths, keys);
      sort.value = loaded.sort ?? (defaultSortNormalized.value ? { ...defaultSortNormalized.value } : null);
      density.value = loaded.density;
    } finally {
      isHydrating = false;
    }
  }

  function persist() {
    if (isHydrating || !storage) return;
    writePersonalTablePreferences(storage, storageKey.value, {
      query: query.value,
      visibleColumnKeys: visibleColumnKeys.value,
      columnOrder: columnOrder.value,
      columnWidths: columnWidths.value,
      sort: sort.value,
      density: density.value,
      knownColumnKeys: allColumnKeys.value
    });
  }

  hydrate();

  watch(
    storageKey,
    () => {
      hydrate();
    },
    { flush: "sync" }
  );

  watch(
    allColumnKeys,
    (nextKeys, prevKeys) => {
      if (
        prevKeys &&
        nextKeys.length === prevKeys.length &&
        nextKeys.every((key, idx) => key === prevKeys[idx])
      ) {
        return;
      }
      const cols = columnDefs.value;
      const prevSet = new Set(prevKeys ?? []);
      const addedDefaults = cols
        .filter((col) => !prevSet.has(col.key) && (col.required || col.defaultVisible !== false))
        .map((col) => col.key);
      isHydrating = true;
      try {
        visibleColumnKeys.value = ensureRequiredKeys(
          [...visibleColumnKeys.value, ...addedDefaults],
          cols
        );
        columnOrder.value = normalizeColumnOrder(columnOrder.value, nextKeys);
        columnWidths.value = normalizeColumnWidths(columnWidths.value, nextKeys);
        sort.value = normalizeTableSort(sort.value, nextKeys);
      } finally {
        isHydrating = false;
      }
    },
    { flush: "sync" }
  );

  watch(
    [query, visibleColumnKeys, columnOrder, columnWidths, sort, density],
    () => {
      persist();
    },
    { deep: true, flush: "sync" }
  );

  function setVisibleColumnKeys(keys: string[]) {
    visibleColumnKeys.value = ensureRequiredKeys(
      normalizeVisibleColumnKeys(keys, allColumnKeys.value),
      columnDefs.value
    );
  }

  function setColumnOrder(order: string[]) {
    columnOrder.value = normalizeColumnOrder(order, allColumnKeys.value);
  }

  function setColumnWidths(widths: Record<string, number>) {
    columnWidths.value = normalizeColumnWidths(widths, allColumnKeys.value);
  }

  function setSort(nextSort: PersonalTableSort | null) {
    sort.value = normalizeTableSort(nextSort, allColumnKeys.value);
  }

  function setDensity(nextDensity: PersonalTableDensity) {
    density.value = normalizeTableDensity(nextDensity);
  }

  function toggleDensity() {
    density.value = density.value === "expanded" ? "standard" : "expanded";
  }

  function setQuery(nextQuery: string) {
    query.value = typeof nextQuery === "string" ? nextQuery : "";
  }

  function resetPreferences() {
    isHydrating = true;
    try {
      visibleColumnKeys.value = [...defaultVisibleKeys.value];
      columnOrder.value = [...allColumnKeys.value];
      columnWidths.value = {};
      sort.value = defaultSortNormalized.value ? { ...defaultSortNormalized.value } : null;
      density.value = defaultDensity;
    } finally {
      isHydrating = false;
    }
    persist();
  }

  function onColumnResize(context: { columnsWidth: Record<string, number> }) {
    const rawMap = context?.columnsWidth;
    if (!rawMap || typeof rawMap !== "object") return;

    const colByKey = new Map(columnDefs.value.map((col) => [col.key, col]));
    const nextWidths: Record<string, number> = { ...columnWidths.value };
    let changed = false;

    for (const [key, rawWidth] of Object.entries(rawMap)) {
      const col = colByKey.get(key);
      if (!col || typeof rawWidth !== "number" || !Number.isFinite(rawWidth)) continue;
      const minW = Math.max(
        PERSONAL_TABLE_MIN_COLUMN_WIDTH,
        typeof col.minWidth === "number" && Number.isFinite(col.minWidth)
          ? Math.round(col.minWidth)
          : PERSONAL_TABLE_MIN_COLUMN_WIDTH
      );
      const clamped = Math.min(
        PERSONAL_TABLE_MAX_COLUMN_WIDTH,
        Math.max(minW, Math.round(rawWidth))
      );
      if (nextWidths[key] !== clamped) {
        nextWidths[key] = clamped;
        changed = true;
      }
    }

    if (changed) {
      columnWidths.value = nextWidths;
    }
  }

  function onSortChange(sortValue: TableSort | PersonalTableSort | null | undefined) {
    sort.value = parseIncomingSort(sortValue, allColumnKeys.value);
  }

  const tDesignSort = computed<SortInfo | undefined>(() => {
    if (!sort.value) return undefined;
    return {
      sortBy: sort.value.key,
      descending: sort.value.direction === "desc"
    };
  });

  const columnSettingsOptions = computed<JgLedgerColumnSettingOption[]>(() =>
    columnDefs.value.map((col) => ({
      key: col.key,
      label: col.label,
      required: col.required,
      defaultWidth: col.defaultWidth,
      fixed: col.fixed
    }))
  );

  const hasCustomPreferences = computed(() => {
    const defaultVisible = defaultVisibleKeys.value;
    if (
      visibleColumnKeys.value.length !== defaultVisible.length ||
      visibleColumnKeys.value.some((key, idx) => key !== defaultVisible[idx])
    ) {
      return true;
    }
    const defaultOrder = allColumnKeys.value;
    if (
      columnOrder.value.length !== defaultOrder.length ||
      columnOrder.value.some((key, idx) => key !== defaultOrder[idx])
    ) {
      return true;
    }
    if (Object.keys(columnWidths.value).length > 0) {
      return true;
    }
    if (density.value !== defaultDensity) {
      return true;
    }
    const defaultSort = defaultSortNormalized.value;
    if (
      (sort.value?.key ?? null) !== (defaultSort?.key ?? null) ||
      (sort.value?.direction ?? null) !== (defaultSort?.direction ?? null)
    ) {
      return true;
    }
    return false;
  });

  const resolvedColumns = computed<PrimaryTableCol<TRow>[]>(() => {
    const cols = columnDefs.value;
    const visibleSet = new Set(visibleColumnKeys.value);
    const orderIndex = new Map<string, number>();
    columnOrder.value.forEach((key, idx) => {
      orderIndex.set(key, idx);
    });

    const visibleDefs = cols
      .map((col, defIndex) => ({ col, defIndex }))
      .filter(({ col }) => Boolean(col.required) || visibleSet.has(col.key))
      .sort((a, b) => {
        const idxA = orderIndex.get(a.col.key) ?? Number.MAX_SAFE_INTEGER;
        const idxB = orderIndex.get(b.col.key) ?? Number.MAX_SAFE_INTEGER;
        if (idxA !== idxB) return idxA - idxB;
        return a.defIndex - b.defIndex;
      })
      .map(({ col }) => col);

    // 固定列分区：无论用户如何调序，left 固定列始终位于最左侧，right 固定列始终位于最右侧
    const leftFixed = visibleDefs.filter((col) => col.fixed === "left");
    const scrollable = visibleDefs.filter((col) => !col.fixed);
    const rightFixed = visibleDefs.filter((col) => col.fixed === "right");
    const orderedDefs = [...leftFixed, ...scrollable, ...rightFixed];

    return orderedDefs.map((col) => {
      const customWidth = columnWidths.value[col.key];
      const effectiveWidth = customWidth ?? col.defaultWidth;
      const minW = Math.max(
        PERSONAL_TABLE_MIN_COLUMN_WIDTH,
        typeof col.minWidth === "number" && Number.isFinite(col.minWidth)
          ? Math.round(col.minWidth)
          : PERSONAL_TABLE_MIN_COLUMN_WIDTH
      );
      const roleClass = resolveLedgerCellRoleClass(col.cellRole);
      const className = mergeClassNames(col.className, roleClass);

      const resolved: PrimaryTableCol<TRow> = {
        colKey: col.key,
        title: col.title ?? col.label,
        ellipsis: col.ellipsis ?? false,
        resizable: col.resizable ?? true,
        resize: {
          minWidth: minW,
          maxWidth: PERSONAL_TABLE_MAX_COLUMN_WIDTH
        }
      };

      if (effectiveWidth !== undefined) {
        resolved.width = effectiveWidth;
      }
      if (col.minWidth !== undefined) {
        resolved.minWidth = minW;
      }
      if (col.fixed) {
        resolved.fixed = col.fixed;
      }
      if (col.align) {
        resolved.align = col.align;
      } else if (col.cellRole === "money") {
        resolved.align = "right";
      }
      if (col.sortable) {
        resolved.sorter = col.sortable;
      }
      if (col.sortType) {
        resolved.sortType = col.sortType;
      }
      if (className) {
        resolved.className = className;
      }
      if (col.ellipsisTitle !== undefined) {
        resolved.ellipsisTitle = col.ellipsisTitle;
      }
      if (col.cell !== undefined) {
        resolved.cell = col.cell;
      }
      if (col.render !== undefined) {
        resolved.render = col.render;
      } else if (col.cellRole === "summary" && col.cell === undefined) {
        // 未声明自定义 #slot 或 cell 时，自动以 3 行可展开摘要组件渲染；
        // 若业务页提供了同名插槽（如 #summary），TDesign 会优先使用插槽。
        resolved.render = (h, params) => {
          if (params.type === "title") {
            if (typeof col.title === "function") {
              return col.title(h, {
                col: params.col as unknown as PrimaryTableCol<TableRowData>,
                colIndex: params.colIndex
              });
            }
            return col.title ?? col.label;
          }
          return h(JgLedgerSummaryCell, {
            text: readNestedCellValue(params.row, col.key)
          });
        };
      }
      if (col.foot !== undefined) {
        resolved.foot = col.foot;
      }
      if (col.colspan !== undefined) {
        resolved.colspan = col.colspan;
      }

      return resolved;
    });
  });

  return {
    storageKey,
    columnSettingsOptions,
    visibleColumnKeys,
    columnOrder,
    columnWidths,
    sort,
    tDesignSort,
    density,
    query,
    hasCustomPreferences,
    resolvedColumns,
    setVisibleColumnKeys,
    setColumnOrder,
    setColumnWidths,
    setSort,
    setDensity,
    toggleDensity,
    setQuery,
    resetPreferences,
    onColumnResize,
    onSortChange
  };
}
