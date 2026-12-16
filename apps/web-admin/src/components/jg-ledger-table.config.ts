import {
  computed,
  defineComponent,
  h,
  inject,
  ref,
  type ComputedRef,
  type InjectionKey,
  type PropType,
  type Ref
} from "vue";
import type {
  AffixProps,
  PrimaryTableCol,
  PrimaryTableProps,
  TableRowData,
  TableSort
} from "tdesign-vue-next";
import type {
  PersonalTableDensity,
  PersonalTableSort
} from "../app/personal-table-preferences";

export type JgLedgerCellRole =
  | "short"
  | "full-name"
  | "summary"
  | "money"
  | "code"
  | "time"
  | "actions";

export type JgLedgerTableWidthMode = "auto" | "standard" | "wide" | "workspace-wide";

export type JgLedgerTableScrollMode = "natural" | "viewport";

export interface JgLedgerColumnSettingOption {
  key: string;
  label: string;
  required?: boolean;
  defaultWidth?: number;
  fixed?: "left" | "right";
}

export const JG_LEDGER_TABLE_DENSITY_KEY: InjectionKey<ComputedRef<PersonalTableDensity>> = Symbol(
  "jg-ledger-table-density"
);

export const JG_LEDGER_DENSITY_OPTIONS: ReadonlyArray<{
  value: PersonalTableDensity;
  label: string;
}> = [
  { value: "standard", label: "标准" },
  { value: "expanded", label: "全部展开" }
];

export const JG_LEDGER_CELL_ROLE_CLASS_MAP: Readonly<Record<JgLedgerCellRole, string>> = {
  short: "jg-col-role--short",
  "full-name": "jg-col-role--full-name",
  summary: "jg-col-role--summary",
  money: "jg-col-role--money",
  code: "jg-col-role--code",
  time: "jg-col-role--time",
  actions: "jg-col-role--actions"
};

export function resolveLedgerCellRoleClass(role?: JgLedgerCellRole): string | undefined {
  return role ? JG_LEDGER_CELL_ROLE_CLASS_MAP[role] : undefined;
}

/**
 * 在完整 `columnOrder` 中交换相邻的两个可见列位置，
 * 避免隐藏列夹在中间导致用户点一次「上移 / 下移」界面毫无反应。
 */
export function moveVisibleColumnInOrder(
  columnOrder: readonly string[],
  visibleKeys: readonly string[],
  key: string,
  direction: -1 | 1
): string[] {
  const order = [...columnOrder];
  const visibleSet = new Set(visibleKeys);
  const orderedVisibleKeys = order.filter((item) => visibleSet.has(item));
  const visibleIndex = orderedVisibleKeys.indexOf(key);
  const neighborKey = orderedVisibleKeys[visibleIndex + direction];
  if (visibleIndex < 0 || !neighborKey) {
    return order;
  }
  const indexA = order.indexOf(key);
  const indexB = order.indexOf(neighborKey);
  if (indexA < 0 || indexB < 0) {
    return order;
  }
  [order[indexA], order[indexB]] = [order[indexB], order[indexA]];
  return order;
}

export const JG_LEDGER_SUMMARY_TOGGLE_THRESHOLD = 48;

export function shouldShowSummaryToggle(
  text: string,
  threshold = JG_LEDGER_SUMMARY_TOGGLE_THRESHOLD
): boolean {
  const normalized = text.trim();
  if (!normalized) return false;
  if (normalized.length > threshold) return true;
  return normalized.split(/\r?\n/u).length > 3;
}

/**
 * 可复用的事由 / 摘要单元格渲染器：
 * - 在表格「标准」模式下按 3 行自然折行展示，悬停原生 title 查看完整全文，超长时可点击「展开全文 / 收起」；
 * - 在表格「全部展开」模式下自动取消行数限制，100% 展示完整内容（无需手工传 expanded）。
 */
export const JgLedgerSummaryCell = defineComponent({
  name: "JgLedgerSummaryCell",
  props: {
    text: {
      type: String as PropType<string | null | undefined>,
      default: ""
    },
    emptyText: {
      type: String,
      default: "—"
    },
    expanded: {
      type: Boolean as PropType<boolean | undefined>,
      default: undefined
    },
    expandable: {
      type: Boolean,
      default: true
    },
    toggleThreshold: {
      type: Number,
      default: JG_LEDGER_SUMMARY_TOGGLE_THRESHOLD
    }
  },
  setup(props) {
    const injectedDensity = inject(JG_LEDGER_TABLE_DENSITY_KEY, null);
    const localExpanded = ref(false);

    const normalizedText = computed(() => (typeof props.text === "string" ? props.text.trim() : ""));
    const displayText = computed(() => normalizedText.value || props.emptyText);
    const isGloballyExpanded = computed(() => {
      if (props.expanded !== undefined) return props.expanded;
      return injectedDensity?.value === "expanded";
    });
    const isExpanded = computed(() => isGloballyExpanded.value || localExpanded.value);
    const showToggle = computed(
      () =>
        props.expandable &&
        !isGloballyExpanded.value &&
        shouldShowSummaryToggle(normalizedText.value, props.toggleThreshold)
    );

    function toggleLocal(event: Event) {
      event.stopPropagation();
      localExpanded.value = !localExpanded.value;
    }

    function handleKeydown(event: KeyboardEvent) {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      localExpanded.value = !localExpanded.value;
    }

    return () =>
      h("div", { class: "jg-ledger-summary-cell" }, [
        h(
          "div",
          {
            class: ["jg-cell-summary", { "jg-cell-summary--expanded": isExpanded.value }],
            title: normalizedText.value || undefined
          },
          displayText.value
        ),
        showToggle.value
          ? h(
              "span",
              {
                role: "button",
                tabindex: 0,
                class: "jg-ledger-summary-cell__toggle",
                "aria-expanded": localExpanded.value ? "true" : "false",
                onClick: toggleLocal,
                onKeydown: handleKeydown
              },
              localExpanded.value ? "收起" : "展开全文"
            )
          : null
      ]);
  }
});

export interface JgLedgerTablePreferencesBinding<
  TRow extends TableRowData = TableRowData
> {
  resolvedColumns: ComputedRef<PrimaryTableCol<TRow>[]>;
  columnSettingsOptions: ComputedRef<JgLedgerColumnSettingOption[]>;
  visibleColumnKeys: Ref<string[]>;
  columnOrder: Ref<string[]>;
  columnWidths: Ref<Record<string, number>>;
  density: Ref<PersonalTableDensity>;
  sort: Ref<PersonalTableSort | null>;
  tDesignSort: ComputedRef<TableSort | undefined>;
  setVisibleColumnKeys: (keys: string[]) => void;
  setColumnOrder: (order: string[]) => void;
  setColumnWidths: (widths: Record<string, number>) => void;
  setDensity: (density: PersonalTableDensity) => void;
  onColumnResize: (context: { columnsWidth: Record<string, number> }) => void;
  onSortChange: (sort: TableSort | PersonalTableSort | null | undefined) => void;
  resetPreferences: () => void;
}

export interface JgLedgerTableProps<TRow extends TableRowData = TableRowData> {
  data: TRow[];
  rowKey?: string;
  /** 直接接入 useTablePreferences() 返回对象（推荐） */
  preferences?: JgLedgerTablePreferencesBinding<TRow>;
  /** 未传 preferences 时，可直接传 TDesign 列定义 */
  columns?: PrimaryTableCol<TRow>[];
  /** 未传 preferences 时的受控列设置项 */
  columnSettings?: JgLedgerColumnSettingOption[];
  visibleColumnKeys?: string[];
  columnOrder?: string[];
  columnWidths?: Record<string, number>;
  /** 未传 preferences 时的受控排序 */
  sort?: TableSort;
  /** 未传 preferences 时的受控行高展开模式 */
  density?: PersonalTableDensity;
  loading?: boolean;
  loadingProps?: PrimaryTableProps<TRow>["loadingProps"];
  size?: "small" | "medium" | "large";
  hover?: boolean;
  stripe?: boolean;
  bordered?: boolean;
  tableLayout?: "fixed" | "auto";
  tableContentWidth?: PrimaryTableProps<TRow>["tableContentWidth"];
  resizable?: boolean;
  horizontalScrollAffixedBottom?: boolean | Partial<AffixProps>;
  headerAffixedTop?: boolean | Partial<AffixProps>;
  footerAffixedBottom?: PrimaryTableProps<TRow>["footerAffixedBottom"];
  footData?: PrimaryTableProps<TableRowData>["footData"];
  tableWidthMode?: JgLedgerTableWidthMode;
  /** 滚动模式：natural 为自然高度单容器横向滚动；viewport 为独立全页台账视口内单容器纵横统一滚动 + 原生 sticky 表头 */
  scrollMode?: JgLedgerTableScrollMode;
  hideMobileSwipeHint?: boolean;
  showToolbar?: boolean;
  showDensityToggle?: boolean;
  showColumnSettings?: boolean;
  columnSettingsLabel?: string;
  resetPreferencesLabel?: string;
  empty?: PrimaryTableProps<TRow>["empty"];
  selectedRowKeys?: Array<string | number>;
  expandedRowKeys?: PrimaryTableProps<TRow>["expandedRowKeys"];
  expandIcon?: PrimaryTableProps<TRow>["expandIcon"];
  expandOnRowClick?: PrimaryTableProps<TRow>["expandOnRowClick"];
  cellEmptyContent?: PrimaryTableProps<TRow>["cellEmptyContent"];
  emptyCellText?: string;
  maxHeight?: string | number;
  height?: string | number;
  rowClassName?: PrimaryTableProps<TRow>["rowClassName"];
  rowAttributes?: PrimaryTableProps<TRow>["rowAttributes"];
  pagination?: PrimaryTableProps<TRow>["pagination"];
  disableDataPage?: boolean;
  scroll?: PrimaryTableProps<TRow>["scroll"];
  activeRowType?: PrimaryTableProps<TRow>["activeRowType"];
  selectOnRowClick?: boolean;
  ariaLabel?: string;
}
