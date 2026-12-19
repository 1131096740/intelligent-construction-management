/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import { createSSRApp, h, defineComponent, type Component, type Ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContractRichTemplateContent, ContractRichTemplateDefinition } from "../../api/contract-workbench.api";
import ContractTemplateReadonlyListPage from "./ContractTemplateReadonlyListPage.vue";

type StudioBindings = {
  load: () => Promise<void>;
  form: Ref<ContractRichTemplateContent>;
  previewUrl: Ref<string>;
  closePreview: () => void;
};

const runtime = vi.hoisted(() => ({
  roles: ["contract_director"],
  list: vi.fn(),
  capability: vi.fn(),
  preview: vi.fn(),
  publish: vi.fn(),
  reset: vi.fn(),
  bindings: undefined as StudioBindings | undefined
}));

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({ user: { globalRoleKeys: runtime.roles } })
}));
vi.mock("../../api/contract-workbench.api", () => ({
  listContractRichTemplates: runtime.list,
  getContractRichTemplateEditCapability: runtime.capability,
  previewContractRichTemplate: runtime.preview,
  publishContractRichTemplate: runtime.publish,
  resetContractRichTemplate: runtime.reset
}));
vi.mock("./ContractRichTemplateStudioPanel.vue", async (importOriginal) => {
  const { default: panel } = await importOriginal<{ default: Component & {
    setup: (props: object, context: object) => StudioBindings;
  } }>();
  return { default: {
    ...panel,
    async setup(props: object, context: object) {
      const bindings = panel.setup(props, context);
      await bindings.load();
      runtime.bindings = bindings;
      return bindings;
    }
  } };
});
vi.mock("../../components/SensitiveActionDialog.vue", () => ({
  default: defineComponent({
    props: { confirmText: String },
    emits: ["confirm"],
    setup(props, { emit }) {
      return () => h("t-confirm-action", { label: props.confirmText, onConfirm: () => emit("confirm") });
    }
  })
}));

const templateKeys = ["material_purchase", "equipment_rental", "labor_subcontract", "generic", "change_supplement"] as const;
const labels = ["材料采购合同", "设备租赁合同", "劳务分包合同", "通用合同", "变更与补充协议"];
const templates: ContractRichTemplateDefinition[] = templateKeys.map((key, index) => ({
  key, builtInTitle: labels[index], customized: true, revision: 2,
  content: { title: labels[index], introduction: "合同开头样稿", clauses: [["条款标题", "条款内容"]], signatureNote: "双方签署" }
}));

async function renderPage() {
  const buttons = new Map<string, { click: () => void; disabled: () => boolean }>();
  const app = createSSRApp(ContractTemplateReadonlyListPage);
  app.component("TSelect", defineComponent({
    props: { options: Array<{ value: string; label: string }> },
    setup(props) { return () => h("select", props.options?.map(option => h("option", { value: option.value }, option.label))); }
  }));
  app.component("TButton", defineComponent({
    props: { disabled: Boolean },
    emits: ["click"],
    setup(props, { slots, emit }) {
      return () => {
        const label = slots.default?.().map(node => String(node.children)).join("").trim() ?? "";
        buttons.set(label, { click: () => emit("click"), disabled: () => props.disabled });
        return h("button", { disabled: props.disabled }, label);
      };
    }
  }));
  app.component("TAlert", defineComponent({
    props: { message: String },
    setup(props) { return () => h("p", props.message); }
  }));
  for (const name of ["TSpace", "TCard", "TTag", "TInput", "TTextarea", "TPopconfirm", "TDialog", "TLoading"]) {
    app.component(name, defineComponent({ setup(_, { slots }) { return () => h("div", slots.default?.()); } }));
  }
  return { html: await renderToString(app), buttons };
}

describe("contract template library", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    runtime.roles = ["contract_director"];
    runtime.list.mockResolvedValue(templates);
    runtime.capability.mockResolvedValue({ canEdit: true });
  });

  it.each(["contract_director", "super_admin"])("opens one inline studio with all five templates for %s", async role => {
    runtime.roles = [role];
    const { html, buttons } = await renderPage();
    expect(runtime.list).toHaveBeenCalledOnce();
    expect(html.match(/aria-label="合同正文模板工作室"/g)).toHaveLength(1);
    templateKeys.forEach((key, index) => expect(html).toContain(`value="${key}">${labels[index]}</option>`));
    for (const field of ["模板标题", "合同开头", "条款内容", "签署说明", "多维清单和补充条款"]) expect(html).toContain(field);
    expect(html).not.toMatch(/版式模板|已发布业务模板|前往新建合同/);
    expect(buttons.has("保存并发布")).toBe(true);
    expect(buttons.get("重置为默认模板")?.disabled()).toBe(false);
    expect(buttons.get("实时预览样稿 A4 PDF")?.disabled()).toBe(false);
  });

  it("previews the current edits as a PDF before publishing", async () => {
    const { buttons } = await renderPage();
    const pdf = new Blob(["%PDF-test"], { type: "application/pdf" });
    runtime.preview.mockResolvedValue(pdf);
    const studio = runtime.bindings!;
    studio.form.value.title = "本地新标题";
    buttons.get("实时预览样稿 A4 PDF")!.click();
    await vi.waitFor(() => expect(studio.previewUrl.value).toMatch(/^blob:/));
    expect(runtime.preview).toHaveBeenCalledWith("material_purchase", expect.objectContaining({ title: "本地新标题" }));
    expect(runtime.publish).not.toHaveBeenCalled();
    studio.closePreview();

    const studioSource = readFileSync(new URL("./ContractRichTemplateStudioPanel.vue", import.meta.url), "utf8");
    expect(studioSource).toContain("<ContinuousPdfPreview");
    expect(studioSource).toContain(':allow-download="true"');
    expect(studioSource).not.toContain("<iframe");
  });

  it("shows a permissions notice without loading the studio for other roles", async () => {
    runtime.roles = ["contract_staff"];
    const { html } = await renderPage();
    expect(html).toContain("请联系合同部主管维护合同正文模板");
    expect(html).not.toContain("合同正文模板工作室");
    expect(runtime.list).not.toHaveBeenCalled();
  });
});
