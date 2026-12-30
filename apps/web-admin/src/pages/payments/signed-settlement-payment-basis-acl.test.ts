/* eslint-disable vue/one-component-per-file */
import { readFileSync } from "node:fs";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as sharedDomain from "@jiangkong/shared-domain";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import { useAuthStore } from "../../auth/auth.store";
import * as errorMessage from "../../api/error-message";
import type { InlineFileGalleryItem } from "../../lib/inline-file-gallery";

type TestNode = {
  tag: string;
  text: string;
  props: Record<string, unknown>;
  children: TestNode[];
  parent: TestNode | null;
};

const makeNode = (tag: string, text = ""): TestNode => ({
  tag,
  text,
  props: {},
  children: [],
  parent: null
});

const renderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent) => {
    child.parent = parent;
    parent.children.push(child);
  },
  remove: (child) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
  },
  parentNode: (target) => target.parent,
  nextSibling: () => null,
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function walk(root: TestNode): TestNode[] {
  return [root, ...root.children.flatMap(walk)];
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function compileBasisPanel(deps: {
  fetchSignedSettlementPaymentBasis: ReturnType<typeof vi.fn>;
  galleryItemsSpy: (items: InlineFileGalleryItem[]) => void;
}): Vue.Component {
  const source = readFileSync(new URL("./SignedSettlementPaymentBasisPanel.vue", import.meta.url), "utf8");
  const { descriptor } = parse(source, { filename: "SignedSettlementPaymentBasisPanel.vue" });
  const script = compileScript(descriptor, { id: "signed-settlement-basis-acl-test", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;

  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "@jiangkong/shared-domain") return sharedDomain;
    if (name === "../../auth/auth.store") return { useAuthStore };
    if (name === "../../api/signed-contract-settlement.api") {
      return {
        fetchSignedSettlementPaymentBasis: deps.fetchSignedSettlementPaymentBasis,
        readSignedSettlementAttachment: vi.fn()
      };
    }
    if (name === "../../api/core-flow-read.api") {
      return { downloadPrivateFileByTicket: vi.fn(), saveBlob: vi.fn() };
    }
    if (name === "../../api/error-message") return errorMessage;
    if (name === "../../components/JgInlineFileGallery.vue") {
      return {
        __esModule: true,
        default: defineComponent({
          name: "JgInlineFileGallery",
          props: { items: { type: Array, default: () => [] } },
          setup(props) {
            return () => {
              deps.galleryItemsSpy(props.items as InlineFileGalleryItem[]);
              return h("gallery-stub", { items: props.items });
            };
          }
        })
      };
    }
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

describe("SignedSettlementPaymentBasisPanel contract attachment ACL scoping", () => {
  let dispose = () => {};

  beforeEach(() => {
    setActiveStoreRegistry(createStoreRegistry());
  });

  afterEach(() => {
    dispose();
  });

  async function renderAndLoad(
    roleKeys: sharedDomain.RoleKey[],
    contractTypeKey: string,
    basisOverrides: Record<string, unknown> = {}
  ) {
    useAuthStore().$patch({
      user: {
        id: "u-test",
        name: "测试审批人",
        phone: "13800000000",
        mustChangePassword: false,
        roleKeys,
        globalRoleKeys: roleKeys
      }
    });

    const fetchMock = vi.fn().mockResolvedValue({
      latestConfirmed: null,
      confirmedHistory: [],
      contractAttachmentIds: ["file-contract-1"],
      canReadSignedAttachments: false,
      confirmedYuan: "100.00",
      paymentAgreementText: null,
      downstreamCapacity: null,
      ...basisOverrides
    });

    let latestItems: InlineFileGalleryItem[] = [];
    const Panel = compileBasisPanel({
      fetchSignedSettlementPaymentBasis: fetchMock,
      galleryItemsSpy: (items) => {
        latestItems = items;
      }
    });

    const root = makeNode("root");
    const app = renderer.createApp(Panel, {
      projectId: "proj-1",
      contractId: "contract-1",
      contractTypeKey
    });
    app.component(
      "t-card",
      defineComponent({
        render() {
          return h("div", [this.$slots.actions?.(), this.$slots.default?.()]);
        }
      })
    );
    app.component(
      "t-button",
      defineComponent({
        emits: ["click"],
        render() {
          return h("button", { onClick: () => this.$emit("click") }, this.$slots.default?.());
        }
      })
    );
    app.component("t-alert", defineComponent({ render: () => h("div") }));

    app.mount(root);
    dispose = () => app.unmount();
    await flush();

    const loadBtn = walk(root).find((node) => node.tag === "button")!;
    (loadBtn.props.onClick as () => void)();
    await flush();

    return latestItems;
  }

  it("allows material_director on material_purchase/equipment_rental but blocks labor_subcontract", async () => {
    const materialItems = await renderAndLoad(["material_director"], "material_purchase");
    expect(materialItems[0]?.canDownload).toBe(true);
    dispose();

    const equipmentItems = await renderAndLoad(["material_director"], "equipment_rental");
    expect(equipmentItems[0]?.canDownload).toBe(true);
    dispose();

    const laborItems = await renderAndLoad(["material_director"], "labor_subcontract");
    expect(laborItems[0]?.canDownload).toBe(false);
  });

  it("allows engineering_director on labor/professional subcontracts but blocks material_purchase", async () => {
    const laborItems = await renderAndLoad(["engineering_director"], "labor_subcontract");
    expect(laborItems[0]?.canDownload).toBe(true);
    dispose();

    const profItems = await renderAndLoad(["engineering_director"], "professional_subcontract");
    expect(profItems[0]?.canDownload).toBe(true);
    dispose();

    const materialItems = await renderAndLoad(["engineering_director"], "material_purchase");
    expect(materialItems[0]?.canDownload).toBe(false);
  });

  it("always denies employee unless server explicitly supplies canReadContractAttachments: true", async () => {
    const deniedItems = await renderAndLoad(["employee"], "material_purchase");
    expect(deniedItems[0]?.canDownload).toBe(false);
    dispose();

    const serverAllowedItems = await renderAndLoad(["employee"], "material_purchase", {
      canReadContractAttachments: true
    });
    expect(serverAllowedItems[0]?.canDownload).toBe(true);
    dispose();

    const serverDeniedItems = await renderAndLoad(["material_director"], "material_purchase", {
      canReadContractAttachments: false
    });
    expect(serverDeniedItems[0]?.canDownload).toBe(false);
  });
});
