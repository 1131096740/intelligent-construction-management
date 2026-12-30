/* eslint-disable vue/one-component-per-file */
import {
  createSSRApp,
  defineComponent,
  h,
  type PropType
} from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import JgBusinessGridSelectEditor from "./JgBusinessGridSelectEditor.vue";

interface SelectHarness {
  filterable: boolean;
  multiple: boolean;
  modelValue: unknown;
  options: Array<{ label: string; value: string }>;
  update: (value: unknown) => void;
  blur: () => void;
  enter: () => void;
}

describe("JgBusinessGrid searchable select editor", () => {
  it.each(["schema", "bare"] as const)("renders the searchable selector and commits its value (%s column)", async (shape) => {
    const controls: SelectHarness[] = [];
    const save = vi.fn();
    const close = vi.fn();
    const configuration = {
      prop: "companyId",
      businessSelectOptions: [
        { label: "我方一公司", value: "company-internal-1" },
        { label: "我方二公司", value: "company-internal-2" }
      ]
    };
    const app = createSSRApp(JgBusinessGridSelectEditor, {
      rowIndex: 0,
      model: { companyId: "我方一公司" },
      prop: "companyId",
      val: "我方一公司",
      column: shape === "schema" ? { column: configuration } : configuration,
      save,
      close
    });
    app.component("TSelect", defineComponent({
      name: "TSelect",
      props: {
        filterable: { type: Boolean, default: false },
        multiple: { type: Boolean, default: false },
        modelValue: { type: null as unknown as PropType<unknown>, default: undefined },
        options: {
          type: Array as PropType<Array<{ label: string; value: string }>>,
          default: () => []
        }
      },
      emits: ["update:modelValue", "blur", "enter"],
      setup(props, { emit }) {
        controls.push({
          filterable: props.filterable,
          multiple: props.multiple,
          modelValue: props.modelValue,
          options: props.options,
          update: (value) => emit("update:modelValue", value),
          blur: () => emit("blur"),
          enter: () => emit("enter")
        });
        return () => h("select");
      }
    }));
    app.component("TButton", defineComponent({
      name: "TButton",
      setup(_, { slots }) {
        return () => h("button", slots.default?.());
      }
    }));

    await renderToString(app);

    expect(controls).toEqual([expect.objectContaining({
      filterable: true,
      multiple: false,
      modelValue: "company-internal-1",
      options: [
        { label: "我方一公司", value: "company-internal-1" },
        { label: "我方二公司", value: "company-internal-2" }
      ]
    })]);
    controls[0]!.update("company-internal-2");
    expect(save).toHaveBeenCalledWith("company-internal-2");
    expect(close).toHaveBeenCalledWith(true);
  });

  it("keeps multiple select open after picking items and closes on blur or enter", async () => {
    const controls: SelectHarness[] = [];
    const save = vi.fn();
    const close = vi.fn();
    const configuration = {
      prop: "roleKeys",
      businessSelectMultiple: true,
      businessSelectOptions: [
        { label: "施工员", value: "engineering_foreman" },
        { label: "项目技术总工", value: "engineering_director" },
        { label: "项目经理", value: "project_manager" }
      ]
    };
    const app = createSSRApp(JgBusinessGridSelectEditor, {
      rowIndex: 0,
      model: { roleKeys: "" },
      prop: "roleKeys",
      val: "",
      column: { column: configuration },
      save,
      close
    });
    app.component("TSelect", defineComponent({
      name: "TSelect",
      props: {
        filterable: { type: Boolean, default: false },
        multiple: { type: Boolean, default: false },
        modelValue: { type: null as unknown as PropType<unknown>, default: undefined },
        options: {
          type: Array as PropType<Array<{ label: string; value: string }>>,
          default: () => []
        }
      },
      emits: ["update:modelValue", "blur", "enter"],
      setup(props, { emit }) {
        controls.push({
          filterable: props.filterable,
          multiple: props.multiple,
          modelValue: props.modelValue,
          options: props.options,
          update: (value) => emit("update:modelValue", value),
          blur: () => emit("blur"),
          enter: () => emit("enter")
        });
        return () => h("select");
      }
    }));
    app.component("TButton", defineComponent({
      name: "TButton",
      setup(_, { slots }) {
        return () => h("button", slots.default?.());
      }
    }));

    await renderToString(app);

    expect(controls[0]).toEqual(expect.objectContaining({
      filterable: true,
      multiple: true,
      modelValue: []
    }));

    controls[0]!.update(["engineering_foreman"]);
    expect(save).toHaveBeenLastCalledWith(["engineering_foreman"]);
    expect(close).not.toHaveBeenCalled();

    controls[0]!.update(["engineering_foreman", "engineering_director"]);
    expect(save).toHaveBeenLastCalledWith(["engineering_foreman", "engineering_director"]);
    expect(close).not.toHaveBeenCalled();

    controls[0]!.enter();
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith(true);

    // Subsequent blur after enter must not double-close
    controls[0]!.blur();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("closes multiple select on blur when finished selecting", async () => {
    const controls: SelectHarness[] = [];
    const save = vi.fn();
    const close = vi.fn();
    const configuration = {
      prop: "roleKeys",
      businessSelectMultiple: true,
      businessSelectOptions: [
        { label: "施工员", value: "engineering_foreman" },
        { label: "项目技术总工", value: "engineering_director" }
      ]
    };
    const app = createSSRApp(JgBusinessGridSelectEditor, {
      rowIndex: 0,
      model: { roleKeys: "施工员" },
      prop: "roleKeys",
      val: "施工员",
      column: configuration,
      save,
      close
    });
    app.component("TSelect", defineComponent({
      name: "TSelect",
      props: {
        filterable: { type: Boolean, default: false },
        multiple: { type: Boolean, default: false },
        modelValue: { type: null as unknown as PropType<unknown>, default: undefined },
        options: {
          type: Array as PropType<Array<{ label: string; value: string }>>,
          default: () => []
        }
      },
      emits: ["update:modelValue", "blur", "enter"],
      setup(props, { emit }) {
        controls.push({
          filterable: props.filterable,
          multiple: props.multiple,
          modelValue: props.modelValue,
          options: props.options,
          update: (value) => emit("update:modelValue", value),
          blur: () => emit("blur"),
          enter: () => emit("enter")
        });
        return () => h("select");
      }
    }));
    app.component("TButton", defineComponent({
      name: "TButton",
      setup(_, { slots }) {
        return () => h("button", slots.default?.());
      }
    }));

    await renderToString(app);

    controls[0]!.update(["engineering_foreman", "engineering_director"]);
    expect(close).not.toHaveBeenCalled();
    controls[0]!.blur();
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith(true);
  });
});
