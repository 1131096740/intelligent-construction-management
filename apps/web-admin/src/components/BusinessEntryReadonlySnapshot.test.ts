import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { BusinessEntryFrozenSnapshot } from "@jiangkong/shared-domain";
import BusinessEntryReadonlySnapshot from "./BusinessEntryReadonlySnapshot.vue";

describe("BusinessEntryReadonlySnapshot", () => {
  it("renders plain-Chinese non-editable snapshot wording instead of misleading '冻结' copy", async () => {
    const submittedRecord: BusinessEntryFrozenSnapshot = {
      sceneKey: "demo.entry",
      target: { entityType: "demo", entityId: "demo-1" },
      revision: 1,
      definitionVersion: 1,
      definition: {
        key: "demo.entry",
        entityType: "demo",
        name: "演示业务单",
        description: "",
        version: 1,
        rules: [],
        fields: [
          {
            key: "subject",
            label: "事项说明",
            type: "text",
            description: "",
            example: "",
            scope: "header",
            unit: "",
            precision: 0,
            required: true,
            permissions: { view: [], edit: [] },
            display: { formHint: "", gridColumn: "事项说明", mobilePriority: 1, readonlyText: "" },
            excel: { column: "事项说明", paste: "single", errorLocation: "cell" },
            bulk: { enabled: false, strategy: "append" }
          }
        ]
      },
      values: { subject: "项目日常核对" },
      frozenAt: "2026-12-28T01:00:00.000Z"
    };

    const app = createSSRApp({
      render: () => h(BusinessEntryReadonlySnapshot, { submittedRecord, snapshotStageLabel: "提交" })
    });
    app.component("TAlert", (props: { title?: string }) => h("div", { class: "t-alert-stub" }, props.title));
    app.component("TCard", (_props, { slots }) => h("article", slots.default?.()));

    const html = await renderToString(app);
    expect(html).toContain("以下内容来自提交时留存的业务快照（不可改）");
    expect(html).not.toContain("冻结");
    expect(html).toContain("项目日常核对");
  });
});
