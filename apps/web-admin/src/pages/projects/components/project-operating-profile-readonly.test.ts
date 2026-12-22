import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as sharedDomain from "@jiangkong/shared-domain";
import { formatBeijingDate } from "../../../lib/date-display";
import * as ledgerPlainText from "../../../lib/ledger-plain-text";
import { fetchBusinessEntryDefinition, validateBusinessEntryDraft } from "../../../api/business-entry.api";
import * as errorMessageModule from "../../../api/error-message";
import {
  addProjectParticipatingCompany,
  adjustProjectConstructionEnterpriseEffectiveDate,
  assignProjectConstructionEnterprise,
  assignProjectSelfOperatedGeneralContractor,
  deactivateProjectParticipatingCompany,
  fetchProjectConstructionEnterpriseOptions,
  fetchProjectOperatingProfile,
  fetchProjectParticipatingCompanyOptions,
  removeProjectParticipatingCompany,
  resolveProjectContractingMode,
  updateProjectOperatingProfile,
  validateProjectParticipatingCompanyDeactivation
} from "../../../api/project-operating-profile.api";

const businessEntryApi = {
  fetchBusinessEntryDefinition,
  validateBusinessEntryDraft
};

const profileApi = {
  addProjectParticipatingCompany,
  adjustProjectConstructionEnterpriseEffectiveDate,
  assignProjectConstructionEnterprise,
  assignProjectSelfOperatedGeneralContractor,
  deactivateProjectParticipatingCompany,
  fetchProjectConstructionEnterpriseOptions,
  fetchProjectOperatingProfile,
  fetchProjectParticipatingCompanyOptions,
  removeProjectParticipatingCompany,
  resolveProjectContractingMode,
  updateProjectOperatingProfile,
  validateProjectParticipatingCompanyDeactivation
};

function compileClientProfilePanel(): Vue.Component {
  const filename = fileURLToPath(new URL("./ProjectOperatingProfilePanel.vue", import.meta.url));
  const { descriptor } = parse(readFileSync(filename, "utf8"), { filename });
  const client = compileScript(descriptor, { id: filename, inlineTemplate: true });
  const compiled = ts.transpileModule(client.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  const deps: Record<string, unknown> = {
    vue: Vue,
    "@jiangkong/shared-domain": sharedDomain,
    "../../../components/BusinessEntryForm.vue": { default: defineComponent({ setup: () => () => h("div") }) },
    "../../../components/JgBusinessHelp.vue": { default: defineComponent({ setup: () => () => h("span") }) },
    "../../../api/business-entry.api": businessEntryApi,
    "../../../api/error-message": errorMessageModule,
    "../../../api/project-operating-profile.api": profileApi,
    "../../../composables/useCompactViewport": { useMobileViewport: () => Vue.ref(false) },
    "../../../lib/date-display": { formatBeijingDate },
    "../../../lib/ledger-plain-text": ledgerPlainText
  };
  new Function("require", "exports", compiled)((name: string) => {
    if (Object.hasOwn(deps, name)) return deps[name];
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

const ProjectOperatingProfilePanel = compileClientProfilePanel();

interface StubNode {
  tag: string;
  props: Record<string, unknown>;
  text: string;
  children: StubNode[];
  parent: StubNode | null;
}

function mk(tag: string, text = ""): StubNode {
  return { tag, props: {}, text, children: [], parent: null };
}

const renderer = createRenderer<StubNode, StubNode>({
  createElement: mk,
  createText: (t) => mk("text", t),
  createComment: (t) => mk("comment", t),
  insert(el, parent, anchor) {
    el.parent = parent;
    const idx = anchor ? parent.children.indexOf(anchor) : -1;
    if (idx >= 0) parent.children.splice(idx, 0, el);
    else parent.children.push(el);
  },
  remove(el) { if (el.parent) el.parent.children = el.parent.children.filter((c) => c !== el); },
  setText(n, t) { n.text = t; },
  setElementText(n, t) { n.text = t; },
  parentNode: (n) => n.parent,
  nextSibling: (n) => {
    if (!n.parent) return null;
    const idx = n.parent.children.indexOf(n);
    return idx >= 0 ? n.parent.children[idx + 1] ?? null : null;
  },
  patchProp(el, key, _prev, next) { el.props[key] = next; }
});

function walk(n: StubNode): StubNode[] {
  return [n, ...n.children.flatMap(walk)];
}

function collectText(n: StubNode): string {
  return walk(n)
    .map((x) => `${x.tag === "comment" ? "" : x.text} ${String(x.props.message ?? "")} ${String(x.props.label ?? "")}`)
    .join(" ");
}

describe("ProjectOperatingProfilePanel read-only state (P0-17)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders read-only profile details and permission hint when canManage is false", async () => {
    vi.spyOn(profileApi, "fetchProjectOperatingProfile").mockResolvedValue({
      projectId: "proj-1",
      contractingMode: "self_operated",
      operatingLedgerEffectiveDate: null,
      takeoverCompletedDate: "2026-12-01",
      takeoverStatus: "operating_with_takeover",
      canManage: false,
      canManageMasterData: false,
      constructionEnterprise: null,
      generalContractorCompany: null,
      participatingCompanies: []
    });

    const passthrough = (tag = "div") =>
      defineComponent({
        props: { label: { type: String, default: "" }, message: { type: String, default: "" }, title: { type: String, default: "" } },
        setup(props, { slots }) {
          return () => h(tag, { label: props.label, message: props.message, title: props.title }, [slots.default?.()]);
        }
      });

    const root = mk("root");
    const app = renderer.createApp(ProjectOperatingProfilePanel, { projectId: "proj-1" });
    for (const name of ["t-space", "t-alert", "t-card", "t-form", "t-form-item", "t-button", "t-descriptions", "t-descriptions-item", "t-radio-group", "t-radio-button", "t-table", "t-tag", "t-link", "t-popconfirm", "t-dialog", "t-date-picker", "t-textarea"]) {
      app.component(name, passthrough());
    }
    app.mount(root);
    await nextTick();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    const text = collectText(root);
    expect(text).toContain("未启用（待财务主管开启）");
    expect(text).toContain("2026-12-01");
    expect(text).toContain("正式使用、历史接管中");
    expect(text).toContain("我方公司自营总包");
    expect(text).toContain("当前账号仅具备只读查看权限");
    app.unmount();
  });
});
