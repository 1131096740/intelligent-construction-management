/* eslint-disable vue/one-component-per-file */
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Editors } from "@revolist/vue3-datagrid";
import {
  JG_BUSINESS_SEARCH_SELECT_EDITOR,
  type JgBusinessGridRow
} from "./jg-business-grid.config";

const harness = vi.hoisted(() => ({
  editors: {} as Editors,
  emitEdit: undefined as ((detail: unknown) => void) | undefined
}));

vi.mock("@revolist/vue3-datagrid", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    default: defineComponent({
      name: "RevoGridStub",
      props: { editors: { type: Object, default: () => ({}) } },
      emits: ["afteredit", "afterfocus"],
      setup(props, { emit }) {
        harness.editors = props.editors as Editors;
        harness.emitEdit = (detail) => emit("afteredit", { detail });
        return () => h("div");
      }
    }),
    TextEditor: class {},
    VGridVueEditor: vi.fn(() => "business-select-editor")
  };
});

import JgBusinessGrid from "./JgBusinessGrid.vue";

beforeEach(() => {
  harness.editors = {};
  harness.emitEdit = undefined;
});

describe("JgBusinessGrid editor registry", () => {
  it("registers the opt-in business selector without changing ordinary text edits", async () => {
    const source = [{ name: "原值" }];
    const updates: JgBusinessGridRow[][] = [];
    await renderToString(createSSRApp(JgBusinessGrid, {
      source,
      columns: [{ prop: "name", name: "名称" }],
      "onUpdate:source": (value: JgBusinessGridRow[]) => updates.push(value)
    }));

    expect(harness.editors[JG_BUSINESS_SEARCH_SELECT_EDITOR]).toBe("business-select-editor");
    harness.emitEdit?.({ rowIndex: 0, prop: "name", val: "新值" });
    expect(updates).toEqual([[{ name: "新值" }]]);
    expect(source).toEqual([{ name: "原值" }]);
  });

  it("keeps expanding paste opt-in and enables it only for procurement lines", () => {
    const gridSource = readFileSync(new URL("./JgBusinessGrid.vue", import.meta.url), "utf8");
    const procurementSource = readFileSync(
      new URL("../pages/spot-procurement/components/ProcurementLineEditor.vue", import.meta.url),
      "utf8"
    );
    expect(gridSource).toContain("expandPasteRows: false");
    expect(gridSource).toContain('@paste.capture="onPaste"');
    expect(gridSource).not.toContain('addEventListener("paste"');
    expect(procurementSource).toContain("expand-paste-rows");
    expect(procurementSource).toContain('@update:source="replace"');
    expect(procurementSource).toContain('emit("update:modelValue", value.map');
    for (const field of ["materialName", "specification", "unit", "quantity", "note"]) {
      expect(procurementSource).toContain(`prop: "${field}"`);
      expect(procurementSource).toContain(`${field}: row.${field} ?? ""`);
    }
  });

  it("enables column resizing and hides third-party RevoGrid attribution", () => {
    const gridSource = readFileSync(new URL("./JgBusinessGrid.vue", import.meta.url), "utf8");
    expect(gridSource).toContain(':resize="true"');
    expect(gridSource).toContain(':hide-attribution="true"');
    expect(gridSource).toContain(":deep(revogr-attribution)");
    expect(gridSource).toContain('a[href*="rv-grid.com"]');
  });

  it("syncs live edits, commits synchronously on focusout, and wires commitActiveEdit across business forms", () => {
    const gridSource = readFileSync(new URL("./JgBusinessGrid.vue", import.meta.url), "utf8");
    expect(gridSource).toContain('@focusout.capture="onFocusOut"');
    expect(gridSource).toContain('"live-edit"');
    expect(gridSource).toContain("data-jg-edit-row");
    expect(gridSource).toContain("data-jg-edit-prop");
    expect(gridSource).toContain("commitActiveEdit");

    const entryGrid = readFileSync(new URL("./BusinessEntryGrid.vue", import.meta.url), "utf8");
    expect(entryGrid).toContain('@live-edit="emit(\'live-edit\', $event)"');
    expect(entryGrid).toContain("defineExpose({ commitActiveEdit })");

    const expenseCreate = readFileSync(
      new URL("../pages/expense-claims/ExpenseClaimCreatePage.vue", import.meta.url),
      "utf8"
    );
    expect(expenseCreate).toContain("lineEditorRef.value?.commitActiveEdit?.()");
    expect(expenseCreate).toContain("applyJgBusinessGridLiveEdit");

    const expenseDraft = readFileSync(
      new URL("../pages/expense-claims/components/ExpenseClaimDraftEditView.vue", import.meta.url),
      "utf8"
    );
    expect(expenseDraft).toContain("申请合计金额（由明细自动汇总）");
    expect(expenseDraft).toContain("defineExpose({ commitActiveEdit })");

    const expenseDetail = readFileSync(
      new URL("../pages/expense-claims/ExpenseClaimDetailPage.vue", import.meta.url),
      "utf8"
    );
    expect(expenseDetail).toContain("draftEditViewRef.value?.commitActiveEdit?.()");

    const projectClose = readFileSync(
      new URL("../pages/projects/components/ProjectCloseProfitPanel.vue", import.meta.url),
      "utf8"
    );
    expect(projectClose).toContain("distributionGridRef.value?.commitActiveEdit?.()");
    expect(projectClose).toContain('@live-edit="distributionLiveEdit = $event"');
  });
});
