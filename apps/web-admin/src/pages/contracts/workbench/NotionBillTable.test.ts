import { createRenderer, defineComponent, h, nextTick, reactive, ssrContextKey, type Ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotionBillColumn, NotionBillDocument, NotionBillRow } from "../../../api/simple-contract-workbench.api";
import NotionBillTable from "./NotionBillTable.vue";
import { emptyNotionBill, exportBillCsv, importBillCsv, newBillRow, priceBill } from "./notion-bill.utils";

interface BillEditor {
  grid: Ref<HTMLElement | undefined>;
  editing: Ref<{ row: number; column: number } | undefined>;
  entry: Ref<string>;
  newTag: Ref<string>;
  selection: Set<string>;
  allSelected: Ref<boolean>;
  columnEditor: Ref<{ name: string; type: NotionBillColumn["type"]; options: string }>;
  addRow: (focus?: boolean) => Promise<void>;
  editCell: (row: number, column: number) => void;
  onDesktopTextInput: (rowIndex: number, columnIndex: number, rawValue: string) => void;
  commitEdit: (row: number, column: number) => void;
  navigate: (event: KeyboardEvent, row: number, column: number) => Promise<void>;
  resetAmount: (row: NotionBillRow) => void;
  duplicateRows: () => void;
  deleteRows: () => void;
  selectAll: (checked: boolean) => void;
  selectRow: (id: string, checked: boolean) => void;
  editColumn: (visible: boolean, column?: NotionBillColumn) => void;
  saveColumn: () => void;
  deleteColumn: (id: string) => void;
  toggleTag: (row: NotionBillRow, column: NotionBillColumn, tag: string) => void;
  createTag: (row: NotionBillRow, column: NotionBillColumn) => void;
  paste: (event: ClipboardEvent) => void;
  fileDragOver: Ref<boolean>;
  fileImportError: Ref<string>;
  onFileDragEnter: (event: DragEvent) => void;
  onFileDragOver: (event: DragEvent) => void;
  onFileDragLeave: (event: DragEvent) => void;
  onFileDrop: (event: DragEvent) => void;
  startDrag: (event: DragEvent, id: string) => void;
  finishDrag: () => void;
  mobileTextDrafts: Ref<Record<string, string>>;
  mobileTextValue: (row: NotionBillRow, column: NotionBillColumn) => string;
  onMobileTextInput: (row: NotionBillRow, column: NotionBillColumn, rawValue: string) => void;
  commitMobileTextCell: (row: NotionBillRow, column: NotionBillColumn) => void;
}
let stop: (() => void) | undefined;
afterEach(() => stop?.());

const renderer = createRenderer({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  insert: () => {}, remove: () => {}, setText: () => {}, setElementText: () => {},
  parentNode: () => null, nextSibling: () => null, patchProp: () => {}
});

async function mount(defaultTaxRate?: string) {
  const props = reactive({ modelValue: emptyNotionBill(), defaultTaxRate });
  const emit = vi.fn((event: string, bill: NotionBillDocument) => {
    if (event === "update:modelValue") props.modelValue = bill;
  });
  let state!: BillEditor;
  const app = renderer.createApp(defineComponent({
    setup() {
      const setup = NotionBillTable.setup as unknown as (props: object, context: { emit: typeof emit; expose: () => void }) => BillEditor;
      state = setup(props, { emit, expose: () => {} });
      return () => h("div");
    }
  }));
  app.provide(ssrContextKey, { modules: new Set<string>() });
  app.mount({});
  stop = () => app.unmount();
  const cell = (row: number, column: number, value: string) => {
    state.editCell(row, column);
    state.entry.value = value;
    state.commitEdit(row, column);
  };
  return { state, props, emit, cell };
}

const key = (value: string, shiftKey = false) => ({ key: value, shiftKey, preventDefault: vi.fn() }) as unknown as KeyboardEvent;

describe("NotionBillTable", () => {
  it("edits inline, moves using Tab and Shift+Tab, and adds a row when Enter reaches the last row", async () => {
    const grid = await mount();
    const { state } = grid;
    await state.addRow(true);
    expect(state.editing.value).toEqual({ row: 0, column: 0 });
    state.entry.value = "钢材";
    await state.navigate(key("Tab"), 0, 0);
    state.entry.value = "A12";
    await state.navigate(key("Tab", true), 0, 1);
    expect(state.entry.value).toBe("钢材");
    state.commitEdit(0, 0);
    grid.cell(0, 3, "3");
    state.editCell(0, 6);
    state.entry.value = "3.336";
    await state.navigate(key("Enter"), 0, 6);
    expect(grid.props.modelValue.rows[0].cells).toMatchObject({ name: "钢材", spec: "A12", quantity: 3, unitPriceInclTax: 3.336, amountInclTax: 10.01 });
    expect(state.editing.value).toEqual({ row: 1, column: 6 });
  });

  it.each([
    [6, "incl", "113", "unitPriceInclTax", 10366.97, 933.03, 11300],
    [5, "excl", "100", "unitPriceExclTax", 10000, 900, 10900]
  ] as const)("prefills tax and preserves the edited unit price mode (%s)", async (column, priceInputMode, price, priceKey, net, tax, gross) => {
    const { state, props, cell } = await mount("13");
    await state.addRow();
    expect(props.modelValue.rows[0].cells.taxRate).toBe(13);
    cell(0, 3, "100");
    cell(0, column, price);
    expect(props.modelValue.rows[0].cells).toMatchObject({
      unitPriceExclTax: 100, unitPriceInclTax: 113, amountExclTax: 10000, taxAmount: 1300, amountInclTax: 11300
    });
    cell(0, 4, "9%");
    expect(props.modelValue.rows[0]).toMatchObject({ priceInputMode, cells: {
      taxRate: 9, [priceKey]: Number(price), amountExclTax: net, taxAmount: tax, amountInclTax: gross
    } });
    expect(props.modelValue).toMatchObject({ totalAmountExclTaxYuan: net, totalTaxAmountYuan: tax, totalAmountInclTaxYuan: gross, totalAmountYuan: gross });
    expect(net + tax).toBe(gross);
  });

  it("keeps a manual amount across quantity edits and restores exact automatic pricing", async () => {
    const { state, props, cell } = await mount();
    await state.addRow();
    cell(0, 3, "2");
    cell(0, 6, "3");
    cell(0, 9, "5");
    cell(0, 3, "4");
    expect(props.modelValue.rows[0]).toMatchObject({ amountManual: true, cells: { amountInclTax: 5 } });
    state.resetAmount(props.modelValue.rows[0]);
    expect(props.modelValue.totalAmountYuan).toBe(12);
  });

  it("pastes a multi-row Excel range and batches only selected rows", async () => {
    const { state, props } = await mount();
    state.paste({
      target: { closest: () => null }, clipboardData: { getData: () => "水泥\tP42\t袋\t2\t0\t\t3\r\n钢材\tA12\t吨\t3\t0\t\t4\r\n" },
      preventDefault: vi.fn()
    } as unknown as ClipboardEvent);
    expect(props.modelValue.totalAmountYuan).toBe(18);
    state.selectRow(props.modelValue.rows[1].id, true);
    expect(state.allSelected.value).toBe(false);
    state.duplicateRows();
    expect(props.modelValue.rows.map(row => row.cells.name)).toEqual(["水泥", "钢材", "钢材"]);
    expect(new Set(props.modelValue.rows.map(row => row.id)).size).toBe(3);
    state.selectRow(props.modelValue.rows[0].id, true);
    state.deleteRows();
    expect(props.modelValue.rows.map(row => row.cells.name)).toEqual(["钢材", "钢材"]);
    state.selectAll(true);
    expect(state.allSelected.value).toBe(true);
    state.selectAll(false);
    expect(state.selection.size).toBe(0);
  });

  it("adds, renames and deletes multi-select columns and keeps user-created tags", async () => {
    const { state, props } = await mount();
    props.modelValue.rows.push(newBillRow());
    state.editColumn(true);
    Object.assign(state.columnEditor.value, { name: "类别", type: "multi_select", options: "钢材，辅材\n钢材" });
    state.saveColumn();
    const column = props.modelValue.columns.at(-1)!;
    expect(column).toMatchObject({ name: "类别", type: "multi_select", options: ["钢材", "辅材"] });
    state.toggleTag(props.modelValue.rows[0], column, "辅材");
    state.newTag.value = "紧急";
    state.createTag(props.modelValue.rows[0], column);
    expect(props.modelValue.rows[0].cells[column.id]).toEqual(["辅材", "紧急"]);
    state.toggleTag(props.modelValue.rows[0], column, "辅材");
    state.editColumn(true, props.modelValue.columns.at(-1));
    state.columnEditor.value.name = "材料分类";
    state.saveColumn();
    expect(props.modelValue.columns.at(-1)?.name).toBe("材料分类");
    expect(props.modelValue.rows[0].cells[column.id]).toEqual(["紧急"]);
    state.deleteColumn(column.id);
    expect(props.modelValue.columns).toHaveLength(11);
    expect(props.modelValue.rows[0].cells[column.id]).toBeUndefined();
    await nextTick();
  });

  it("round-trips quoted XLSX fallback CSV data and retains manual amounts", async () => {
    const imported = importBillCsv('\uFEFF项目名称,数量,单价,金额,自定义\r\n"钢材,\n辅材",2,0.105,0.20,"备注 ""原件"""');
    expect(imported.rows[0]).toMatchObject({ amountManual: true, cells: { name: "钢材,\n辅材", amountInclTax: 0.2 } });
    expect(priceBill(imported).totalAmountYuan).toBe(0.2);
    const exported = await exportBillCsv(imported).text();
    expect(exported).toContain('"钢材,\n辅材"');
    expect(importBillCsv(exported).rows[0].cells.name).toBe("钢材,\n辅材");
  });

  it("commits trailing-zero mobile decimals immediately and clears stale drafts on non-intermediate edits", async () => {
    const { state, props } = await mount();
    await state.addRow();
    const row = props.modelValue.rows[0];
    const qtyColumn = props.modelValue.columns.find((col) => col.systemKey === "quantity")!;
    const key = `${row.id}:${qtyColumn.id}`;

    state.onMobileTextInput(props.modelValue.rows[0], qtyColumn, "10.");
    expect(state.mobileTextValue(props.modelValue.rows[0], qtyColumn)).toBe("10.");
    expect(props.modelValue.rows[0].cells.quantity).toBeUndefined();

    state.onMobileTextInput(props.modelValue.rows[0], qtyColumn, "10.0");
    expect(state.mobileTextValue(props.modelValue.rows[0], qtyColumn)).toBe("10.0");
    expect(props.modelValue.rows[0].cells.quantity).toBe(10);

    state.onMobileTextInput(props.modelValue.rows[0], qtyColumn, "10.50");
    expect(state.mobileTextValue(props.modelValue.rows[0], qtyColumn)).toBe("10.50");
    expect(props.modelValue.rows[0].cells.quantity).toBe(10.5);

    state.onMobileTextInput(props.modelValue.rows[0], qtyColumn, "0.00");
    expect(state.mobileTextValue(props.modelValue.rows[0], qtyColumn)).toBe("0.00");
    expect(props.modelValue.rows[0].cells.quantity).toBe(0);

    state.onMobileTextInput(props.modelValue.rows[0], qtyColumn, "12.5");
    expect(Object.hasOwn(state.mobileTextDrafts.value, key)).toBe(false);
    expect(props.modelValue.rows[0].cells.quantity).toBe(12.5);

    // 外部更新后，不应被旧草稿遮蔽
    const nextRows = props.modelValue.rows.map((item, idx) =>
      idx === 0 ? { ...item, cells: { ...item.cells, [qtyColumn.id]: 99 } } : item
    );
    props.modelValue = { ...props.modelValue, rows: nextRows };
    expect(state.mobileTextValue(props.modelValue.rows[0], qtyColumn)).toBe("99");
  });

  it("updates desktop numeric bill totals live while typing, preserves incomplete decimals, and rolls back on Escape", async () => {
    const { state, props, cell } = await mount("13");
    await state.addRow();
    cell(0, 3, "2");
    state.editCell(0, 6);
    state.onDesktopTextInput(0, 6, "50");
    expect(props.modelValue.totalAmountInclTaxYuan).toBe(100);
    expect(state.editing.value).toEqual({ row: 0, column: 6 });

    state.onDesktopTextInput(0, 6, "50.");
    expect(state.entry.value).toBe("50.");
    expect(props.modelValue.totalAmountInclTaxYuan).toBe(100);

    state.onDesktopTextInput(0, 6, "50.5");
    expect(props.modelValue.totalAmountInclTaxYuan).toBe(101);

    await state.navigate(key("Escape"), 0, 6);
    expect(state.editing.value).toBeUndefined();
    expect(props.modelValue.rows[0].cells.unitPriceInclTax).toBeUndefined();
    expect(props.modelValue.totalAmountInclTaxYuan).toBe(0);
  });

  it("imports dropped .xlsx/.csv files, rejects unsupported extensions, and ignores row reorder drags", async () => {
    const { state, props, emit } = await mount();
    await state.addRow();

    const xlsxFile = new File(["xlsx"], "合同清单.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
    const dragEvent = (files: File[], types: string[] = ["Files"]) =>
      ({
        preventDefault: vi.fn(),
        dataTransfer: { types, files, dropEffect: "none", setData: vi.fn(), effectAllowed: "all" }
      }) as unknown as DragEvent;

    state.onFileDragEnter(dragEvent([xlsxFile]));
    expect(state.fileDragOver.value).toBe(true);
    state.onFileDrop(dragEvent([xlsxFile]));
    expect(state.fileDragOver.value).toBe(false);
    expect(state.fileImportError.value).toBe("");
    expect(emit).toHaveBeenCalledWith("import", xlsxFile);

    const badPdf = new File(["pdf"], "报价单.pdf", { type: "application/pdf" });
    state.onFileDrop(dragEvent([badPdf]));
    expect(state.fileImportError.value).toContain(".xlsx 或 .csv");
    expect(emit).not.toHaveBeenCalledWith("import", badPdf);

    // Row drag-reorder must not trigger spreadsheet file drop
    state.startDrag(dragEvent([], ["text/plain"]), props.modelValue.rows[0].id);
    state.onFileDrop(dragEvent([xlsxFile]));
    expect(emit.mock.calls.filter((call) => call[0] === "import")).toHaveLength(1);
    state.finishDrag();
  });
});
