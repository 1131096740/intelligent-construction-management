/* eslint-disable vue/one-component-per-file */
import * as Vue from "vue";
import {createRenderer, defineComponent, h, nextTick} from "vue";
import {parse, compileScript} from "vue/compiler-sfc";
import {readFileSync} from "node:fs";
import ts from "typescript";
import { createStoreRegistry, setActiveStoreRegistry } from "../../../stores/reactive-store";
import type { RouteLocationRaw } from "vue-router";
import {afterEach, expect, it, vi} from "vitest";
import { fetchProjectRoster, fetchProjectCreateCapability, fetchProjectUpdateCapability, validateProjectCreation } from "../../../api/core-flow-read.api";
const api = { fetchProjectRoster, fetchProjectCreateCapability, fetchProjectUpdateCapability, validateProjectCreation };
import {useAuthStore} from "../../../auth/auth.store";
import * as errors from "../../../api/error-message";
import * as ledgerPlainText from "../../../lib/ledger-plain-text";
import { fetchBusinessEntryDefinition, validateBusinessEntryDraft } from "../../../api/business-entry.api";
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
const operatingProfileApi = {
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
import * as sharedDomain from "@jiangkong/shared-domain";
import { formatBeijingDate } from "../../../lib/date-display";
type Node = { tag: string; text: string; props: Record<string, unknown>; children: Node[]; parent: Node | null };
const node = (tag: string, text = ""): Node => ({ tag, text, props: {}, children: [], parent: null });
const renderer = createRenderer<Node, Node>({
  createElement: node,
  createText: text => node("text", text),
  createComment: text => node("comment", text),
  insert: (child, parent, anchor) => {
    if (child.parent) child.parent.children = child.parent.children.filter(value => value !== child);
    child.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index >= 0) parent.children.splice(index, 0, child);
    else parent.children.push(child);
  },
  remove: child => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter(value => value !== child);
      child.parent = null;
    }
  },
  setText: (target, text) => { target.text = text; },
  setElementText: (target, text) => { target.text = text; target.children = []; },
  parentNode: target => target.parent,
  nextSibling: target => {
    if (!target.parent) return null;
    const index = target.parent.children.indexOf(target);
    return index >= 0 ? (target.parent.children[index + 1] ?? null) : null;
  },
  patchProp: (target, key, _old, value) => { target.props[key] = value; }
});
function compile(file: string, dependencies: Record<string, unknown>): Vue.Component {
  // Real client template/lifecycle, same public rendering seam as the PDF tests.
  const { descriptor } = parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const client = compileScript(descriptor, { id: file, inlineTemplate: true });
  const compiled = ts.transpileModule(client.content, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    throw new Error(`Unexpected component dependency: ${name}`);
  }, exports);
  return exports.default;
}

let dispose=()=>{};
afterEach(()=>{dispose();vi.unstubAllGlobals();});
it("项目人员实际显示当前经理与物资员，只跳统一人员岗位入口且不提供调入调出",async()=>{
 setActiveStoreRegistry(createStoreRegistry());useAuthStore().$patch({accessToken:"synthetic-access"});
 vi.stubGlobal("fetch",async()=>new Response(JSON.stringify([{projectId:"p1",userId:"u1",name:"当前经理甲",projectPositionNames:["项目经理"]},{projectId:"p1",userId:"u2",name:"物资员乙",projectPositionNames:["物资员"]},{projectId:"p2",userId:"u3",name:"另一项目人员",projectPositionNames:["合同员"]}]),{status:200}));
 const page=compile("./ProjectPersonnelPanel.vue",{"../../../api/core-flow-read.api":api,"../../../api/error-message":errors});
 const root=node("root");const app=renderer.createApp(page,{projectId:"p1"});
 for(const [name,tag]of [["TCard","card"],["TAlert","alert"]])app.component(name,defineComponent({inheritAttrs:false,setup:(_p,{attrs,slots})=>()=>h(tag,attrs,slots.default?.())}));
 app.component("RouterLink",defineComponent({props:{to:{ type: [String, Object] as Vue.PropType<RouteLocationRaw>, required: true }},setup:(props,{slots})=>()=>h("a",{href:props.to},slots.default?.())}));
 app.mount(root);dispose=()=>app.unmount();await nextTick();await new Promise(resolve=>setTimeout(resolve,0));await nextTick();
 const all=(value:Node):Node[]=>[value,...value.children.flatMap(all)];const text=all(root).map(value=>value.text+String(value.props.message??"")).join("");
 expect(text).toContain("当前经理甲");expect(text).toContain("物资员乙");expect(text).not.toContain("另一项目人员");expect(text).not.toContain("调入人员");expect(text).not.toContain("调出项目");
 expect(all(root).find(value=>value.tag==="a")?.props.href).toEqual({path:"/员工管理",query:{view:"projects",projectId:"p1"}});
});

it("同名预检提示实际显示，仍可保存同名项目；现档选择控件可搜索且保留版本ID", async () => {
 setActiveStoreRegistry(createStoreRegistry());useAuthStore().$patch({accessToken:"synthetic-access"});
 const adapters = await import("../../../lib/business-entry-adapters");
 const unsavedGuardModule = await import("../../../lib/use-unsaved-changes-guard");
 const help = defineComponent({ props: ["label", "text"], render: () => null });
 const moneyInput = defineComponent({ props: ["modelValue", "unit", "disabled", "required", "error", "placeholder", "dataField", "ariaLabelledby"], emits: ["update:modelValue"], render: () => null });
 const control = compile("../../../components/BusinessEntryFieldControl.vue",{"./JgBusinessHelp.vue":{default:help},"./JgMoneyInput.vue":{default:moneyInput}});
 const form = compile("../../../components/BusinessEntryForm.vue",{"./BusinessEntryFieldControl.vue":{default:control},"../lib/business-entry-adapters":adapters,"../lib/use-unsaved-changes-guard":unsavedGuardModule});
 const page = compile("./ProjectCreateForm.vue",{"../../../components/BusinessEntryForm.vue":{default:form},"../../../api/core-flow-read.api":api,"../../../api/error-message":errors});
 const fields=[{key:"code",label:"项目编号"},{key:"name",label:"项目名称"}].map(field=>({...field,type:"text",required:true,display:{formHint:field.label},permissions:{view:["general_manager"],edit:["general_manager"]}}));
 vi.stubGlobal("fetch",async(input: string|URL|Request)=>new Response(JSON.stringify(String(input).endsWith("create-capability")?{availableActions:["create_project"],definition:{key:"project_create",name:"新增项目",entityType:"project",version:1,fields,rules:[]}}:{valid:true,values:{code:"P02",name:"同名项目"},errors:[],warnings:["已有同名项目，请核对项目编号；确认后仍可继续保存"]}),{status:200}));
 const root=node("root");const saved:unknown[]=[];const app=renderer.createApp(page,{saving:false,onSave:(value:unknown)=>saved.push(value)});
 for(const[name,tag]of[["TInput","input"],["TButton","button"]])app.component(name,defineComponent({inheritAttrs:false,setup:(_p,{attrs,slots})=>()=>h(tag,attrs,slots.default?.())}));
 app.mount(root);dispose=()=>app.unmount();const flush=async()=>{await nextTick();await new Promise(resolve=>setTimeout(resolve,0));await nextTick();};await flush();
 const all=(value:Node):Node[]=>[value,...value.children.flatMap(all)];
 for(const [key,value]of[["code","P02"],["name","同名项目"]]){(all(root).find(n=>n.props["data-field"]===key)?.props["onUpdate:modelValue"] as (v:string)=>void)(value);await nextTick();}
 await(all(root).find(n=>n.tag==="button")?.props.onClick as ()=>Promise<void>)();await flush();
 expect(all(root).map(n=>n.text).join("")).toContain("已有同名项目");expect(saved).toEqual([]);
 await(all(root).find(n=>n.tag==="button")?.props.onClick as ()=>Promise<void>)();await flush();
 expect(saved).toEqual([{code:"P02",name:"同名项目",definitionVersion:1}]);
 app.unmount();dispose=()=>{};
 const selectorRoot=node("root");const selectorApp=renderer.createApp(control,{field:{key:"businessPartyVersionId",label:"施工企业",type:"counterparty",display:{formHint:"搜索现有单位"}},modelValue:"party-version-1",options:[{label:"施工企业甲",value:"party-version-1"}]});
 selectorApp.component("TSelect",defineComponent({inheritAttrs:false,setup:(_p,{attrs})=>()=>h("select",attrs)}));
 selectorApp.mount(selectorRoot);dispose=()=>selectorApp.unmount();
 expect(all(selectorRoot).find(n=>n.tag==="select")?.props).toMatchObject({filterable:true,"model-value":"party-version-1",options:[{label:"施工企业甲",value:"party-version-1"}]});
}, 15_000);

it("项目改名先显示同名核对，继续保存前重读当前修改能力，失权时不提交",async()=>{
 setActiveStoreRegistry(createStoreRegistry());useAuthStore().$patch({accessToken:"synthetic-access"});
 const adapters=await import("../../../lib/business-entry-adapters");
 const unsavedGuardModule=await import("../../../lib/use-unsaved-changes-guard");
 const help=defineComponent({props:["label","text"],render:()=>null});
 const moneyInput=defineComponent({props:["modelValue","unit","disabled","required","error","placeholder","dataField","ariaLabelledby"],emits:["update:modelValue"],render:()=>null});
 const control=compile("../../../components/BusinessEntryFieldControl.vue",{"./JgBusinessHelp.vue":{default:help},"./JgMoneyInput.vue":{default:moneyInput}});
 const form=compile("../../../components/BusinessEntryForm.vue",{"./BusinessEntryFieldControl.vue":{default:control},"../lib/business-entry-adapters":adapters,"../lib/use-unsaved-changes-guard":unsavedGuardModule});
 const page=compile("./ProjectRenameForm.vue",{"../../../components/BusinessEntryForm.vue":{default:form},"../../../api/core-flow-read.api":api,"../../../api/business-entry.api":{fetchBusinessEntryDefinition,validateBusinessEntryDraft},"../../../api/error-message":errors});
 let canUpdate=true;
 const definition={key:"project_rename",name:"项目名称",entityType:"project",version:1,fields:[{key:"name",label:"项目名称",type:"text",required:true,display:{formHint:"项目名称"},permissions:{view:["general_manager"],edit:["general_manager"]}}],rules:[]};
 vi.stubGlobal("fetch",async(input:string|URL|Request,options?:RequestInit)=>{
  const url=String(input);let value:unknown;
  if(url.includes("update-capability"))value={projectId:"p1",availableActions:canUpdate?["update_project"]:[]};
  else if(options?.method==="POST")value={valid:true,values:{name:"同名项目"},errors:[],warnings:url.includes("create-validation")?["已有同名项目，请核对项目编号；确认后仍可继续保存"]:[]};
  else value=definition;
  return new Response(JSON.stringify(value),{status:200});
 });
 const root=node("root");const saved:unknown[]=[];const app=renderer.createApp(page,{projectId:"p1",code:"P02",name:"旧项目",saving:false,onSave:(name:unknown)=>saved.push(name)});
 for(const[name,tag]of[["TInput","input"],["TButton","button"],["TSelect","select"],["TTextarea","textarea"],["TDatePicker","date"],["TPopup","popup"]])app.component(name,defineComponent({inheritAttrs:false,setup:(_p,{attrs,slots})=>()=>h(tag,attrs,slots.default?.())}));
 app.mount(root);dispose=()=>app.unmount();const flush=async()=>{await nextTick();await new Promise(resolve=>setTimeout(resolve,0));await nextTick();};await flush();
 const all=(value:Node):Node[]=>[value,...value.children.flatMap(all)];
 (all(root).find(n=>n.props["data-field"]==="name")?.props["onUpdate:modelValue"] as(v:string)=>void)("同名项目");await nextTick();
 const click=async()=>{await(all(root).find(n=>n.tag==="button")?.props.onClick as()=>Promise<void>)();await flush();};
 await click();expect(saved).toEqual([]);expect(all(root).map(n=>n.text).join("")).toContain("已有同名项目");
 canUpdate=false;await click();expect(saved).toEqual([]);expect(all(root).map(n=>n.text).join("")).toContain("不能修改项目名称");
 canUpdate=true;await click();expect(saved).toEqual(["同名项目"]);
});

function createOperatingProfileTestStubs() {
  const simple = (tag: string) =>
    defineComponent({
      inheritAttrs: false,
      setup: (_props, { attrs, slots }) => () => h(tag, attrs, slots.default?.())
    });
  const table = defineComponent({
    props: {
      data: { type: Array as Vue.PropType<Array<Record<string, unknown>>>, default: () => [] },
      columns: { type: Array as Vue.PropType<Array<{ colKey: string }>>, default: () => [] }
    },
    setup: (props, { slots }) => () =>
      h(
        "t-table-stub",
        {},
        props.data.map((row) =>
          h(
            "t-row-stub",
            { "data-row-id": String(row.id ?? "") },
            props.columns.map((column) =>
              h(
                "t-cell-stub",
                { "data-col": column.colKey },
                slots[column.colKey] ? slots[column.colKey]?.({ row }) : String(row[column.colKey] ?? "")
              )
            )
          )
        )
      )
  });
  const formStub = defineComponent({
    props: {
      modelValue: { type: Object as Vue.PropType<sharedDomain.BusinessEntryDraftPayload>, required: true },
      definition: { type: Object as Vue.PropType<sharedDomain.BusinessEntrySceneDefinition>, required: true },
      optionsByField: { type: Object as Vue.PropType<Record<string, unknown>>, default: () => ({}) }
    },
    emits: ["update:modelValue"],
    setup: (props, { emit }) => () =>
      h("entry-form-stub", {
        "data-scene": props.definition.key,
        optionsByField: props.optionsByField,
        modelValue: props.modelValue,
        onUpdateValues: (values: Record<string, unknown>) =>
          emit("update:modelValue", { ...props.modelValue, values })
      })
  });
  return {
    TAlert: simple("t-alert-stub"),
    TButton: simple("t-button-stub"),
    TCard: defineComponent({
      inheritAttrs: false,
      setup: (_props, { attrs, slots }) => () =>
        h("t-card-stub", attrs, [slots.title?.(), slots.default?.()])
    }),
    TDatePicker: simple("t-date-picker-stub"),
    TDescriptions: simple("t-descriptions-stub"),
    TDescriptionsItem: simple("t-descriptions-item-stub"),
    TDialog: simple("t-dialog-stub"),
    TForm: simple("t-form-stub"),
    TFormItem: simple("t-form-item-stub"),
    TLink: simple("t-link-stub"),
    TPopconfirm: simple("t-popconfirm-stub"),
    TRadioButton: simple("t-radio-button-stub"),
    TRadioGroup: simple("t-radio-group-stub"),
    TSpace: simple("t-space-stub"),
    TTag: simple("t-tag-stub"),
    TTable: table,
    TTextarea: simple("t-textarea-stub"),
    BusinessEntryForm: formStub
  };
}

function makeSceneDefinition(key: string): sharedDomain.BusinessEntrySceneDefinition {
  return {
    key,
    name: key,
    description: key,
    entityType: "project",
    version: 1,
    fields: [],
    rules: []
  };
}

function collectNodes(value: Node): Node[] {
  return [value, ...value.children.flatMap(collectNodes)];
}

function collectText(value: Node): string {
  return collectNodes(value)
    .map((item) =>
      [
        item.text,
        typeof item.props.title === "string" ? item.props.title : "",
        typeof item.props.label === "string" ? item.props.label : "",
        typeof item.props.message === "string" ? item.props.message : ""
      ].join("")
    )
    .join("");
}

it("项目设置页在旧 3-scene mock 下默认保持外部施工企业模式并支持绑定与只读锁定展示", async () => {
  setActiveStoreRegistry(createStoreRegistry());
  useAuthStore().$patch({ accessToken: "synthetic-access" });
  const stubs = createOperatingProfileTestStubs();
  const panel = compile("./ProjectOperatingProfilePanel.vue", {
    "@jiangkong/shared-domain": sharedDomain,
    "../../../components/BusinessEntryForm.vue": { default: stubs.BusinessEntryForm },
    "../../../components/JgBusinessHelp.vue": {
      default: defineComponent({
        inheritAttrs: false,
        setup: (_props, { attrs }) => () => h("span", attrs, String(attrs.text ?? ""))
      })
    },
    "../../../api/business-entry.api": { fetchBusinessEntryDefinition, validateBusinessEntryDraft },
    "../../../api/error-message": errors,
    "../../../api/project-operating-profile.api": operatingProfileApi,
    "../../../composables/useCompactViewport": { useMobileViewport: () => Vue.ref(false) },
    "../../../lib/date-display": { formatBeijingDate },
    "../../../lib/ledger-plain-text": ledgerPlainText
  });

  let boundExternal = false;
  const assignCalls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/projects/p-ext/operating-profile")) {
      return new Response(
        JSON.stringify({
          projectId: "p-ext",
          operatingLedgerEffectiveDate: null,
          takeoverCompletedDate: null,
          takeoverStatus: "not_started",
          canManage: true,
          canManageMasterData: true,
          constructionEnterprise: boundExternal
            ? {
                assignmentId: "a-ext-1",
                businessPartyId: "bp-1",
                businessPartyVersionId: "bpv-1",
                name: "外部施工企业甲",
                creditCode: "91310000EXT000001",
                effectiveFrom: "2026-08-01",
                lockedAt: "2026-08-01T00:00:00.000Z",
                isLocked: true
              }
            : null,
          participatingCompanies: [
            {
              id: "part-1",
              companyEntityId: "company-1",
              companyName: "我方参与公司甲",
              companyCreditCode: null,
              effectiveFrom: "2026-08-01",
              endedAt: null,
              changeReason: "参与",
              status: "active"
            }
          ]
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/projects/p-ext/participating-company-options")) {
      return new Response(JSON.stringify([{ id: "company-1", name: "我方参与公司甲", unifiedSocialCreditCode: null }]), { status: 200 });
    }
    if (url.endsWith("/projects/p-ext/construction-enterprise-options")) {
      return new Response(JSON.stringify([{ id: "bpv-1", versionNo: 1, name: "外部施工企业甲", creditCode: "91310000EXT000001" }]), { status: 200 });
    }
    if (url.includes("/business-entry-definitions/project_self_operated_general_contractor")) {
      return new Response(JSON.stringify({ message: "scene not mocked" }), { status: 404 });
    }
    if (url.includes("/business-entry-definitions/project_construction_enterprise/validate")) {
      return new Response(
        JSON.stringify({
          valid: true,
          values: { businessPartyVersionId: "bpv-1", effectiveFrom: "2026-08-01", changeReason: "首次绑定" },
          errors: [],
          warnings: []
        }),
        { status: 200 }
      );
    }
    if (url.includes("/business-entry-definitions/project_operating_profile")) {
      return new Response(JSON.stringify(makeSceneDefinition("project_operating_profile")), { status: 200 });
    }
    if (url.includes("/business-entry-definitions/project_construction_enterprise")) {
      return new Response(JSON.stringify(makeSceneDefinition("project_construction_enterprise")), { status: 200 });
    }
    if (url.includes("/business-entry-definitions/project_participating_company_add")) {
      return new Response(JSON.stringify(makeSceneDefinition("project_participating_company_add")), { status: 200 });
    }
    if (url.endsWith("/projects/p-ext/construction-enterprise") && method === "POST") {
      assignCalls.push({ url, body: JSON.parse(String(init?.body)) });
      boundExternal = true;
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  });

  const root = node("root");
  const app = renderer.createApp(panel, { projectId: "p-ext" });
  for (const [name, component] of Object.entries(stubs)) {
    if (name !== "BusinessEntryForm") app.component(name, component);
  }
  app.mount(root);
  dispose = () => app.unmount();
  const flush = async () => {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  };
  await flush();

  const initialText = collectText(root);
  expect(initialText).toContain("外部施工企业总包");
  expect(initialText).toContain("绑定唯一施工企业");
  expect(initialText).toContain("表内合同：我方公司与下游");
  expect(initialText).not.toContain("项目经营档案操作失败");

  const externalForm = collectNodes(root).find((item) => item.props["data-scene"] === "project_construction_enterprise");
  expect(externalForm).toBeDefined();
  (externalForm?.props.onUpdateValues as (v: Record<string, unknown>) => void)({
    businessPartyVersionId: "bpv-1",
    effectiveFrom: "2026-08-01",
    changeReason: "首次绑定"
  });
  await nextTick();

  const submitForm = collectNodes(root).find(
    (item) =>
      item.tag === "t-form-stub" &&
      collectNodes(item).some((child) => child.props["data-scene"] === "project_construction_enterprise")
  );
  await (submitForm?.props.onSubmit as () => Promise<void>)();
  await flush();

  expect(assignCalls).toEqual([
    {
      url: "/api/projects/p-ext/construction-enterprise",
      body: {
        businessPartyVersionId: "bpv-1",
        effectiveFrom: "2026-08-01T00:00:00.000Z",
        changeReason: "首次绑定"
      }
    }
  ]);

  const boundText = collectText(root);
  expect(boundText).toContain("外部施工企业甲");
  expect(boundText).toContain("91310000EXT000001");
  expect(boundText).toContain("绑定后固定，不提供更换");
  expect(boundText).toContain("停止新增");
  expect(boundText).toContain("删除");
});

it("项目设置页支持切换绑定我方自营总包、锁定只读展示并保护总包参与公司不被停用或删除", async () => {
  setActiveStoreRegistry(createStoreRegistry());
  useAuthStore().$patch({ accessToken: "synthetic-access" });
  const stubs = createOperatingProfileTestStubs();
  const panel = compile("./ProjectOperatingProfilePanel.vue", {
    "@jiangkong/shared-domain": sharedDomain,
    "../../../components/BusinessEntryForm.vue": { default: stubs.BusinessEntryForm },
    "../../../components/JgBusinessHelp.vue": {
      default: defineComponent({
        inheritAttrs: false,
        setup: (_props, { attrs }) => () => h("span", attrs, String(attrs.text ?? ""))
      })
    },
    "../../../api/business-entry.api": { fetchBusinessEntryDefinition, validateBusinessEntryDraft },
    "../../../api/error-message": errors,
    "../../../api/project-operating-profile.api": operatingProfileApi,
    "../../../composables/useCompactViewport": { useMobileViewport: () => Vue.ref(false) },
    "../../../lib/date-display": { formatBeijingDate },
    "../../../lib/ledger-plain-text": ledgerPlainText
  });

  let boundSelfOperated = false;
  const selfOperatedCalls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/projects/p-self/operating-profile")) {
      return new Response(
        JSON.stringify({
          projectId: "p-self",
          contractingMode: boundSelfOperated ? "self_operated" : "unconfigured",
          operatingLedgerEffectiveDate: boundSelfOperated ? "2026-08-01" : null,
          takeoverCompletedDate: null,
          takeoverStatus: "not_started",
          canManage: true,
          canManageMasterData: true,
          constructionEnterprise: null,
          generalContractorCompany: boundSelfOperated
            ? {
                companyEntityId: "company-gc",
                companyEntityVersionId: "company-gc-v1",
                name: "我方自营总包公司",
                creditCode: "91310000SELF00001",
                effectiveFrom: "2026-08-01",
                lockedAt: "2026-08-01T00:00:00.000Z",
                isLocked: true
              }
            : null,
          participatingCompanies: boundSelfOperated
            ? [
                {
                  id: "part-gc",
                  companyEntityId: "company-gc",
                  companyName: "我方自营总包公司",
                  companyCreditCode: "91310000SELF00001",
                  effectiveFrom: "2026-08-01",
                  endedAt: null,
                  changeReason: "我方自营总包绑定",
                  status: "active"
                },
                {
                  id: "part-co",
                  companyEntityId: "company-co",
                  companyName: "我方协作参与公司",
                  companyCreditCode: null,
                  effectiveFrom: "2026-08-02",
                  endedAt: null,
                  changeReason: "共同参与",
                  status: "active"
                }
              ]
            : []
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/projects/p-self/participating-company-options")) {
      return new Response(
        JSON.stringify([
          { id: "company-gc", name: "我方自营总包公司", unifiedSocialCreditCode: "91310000SELF00001" },
          { id: "company-co", name: "我方协作参与公司", unifiedSocialCreditCode: null }
        ]),
        { status: 200 }
      );
    }
    if (url.endsWith("/projects/p-self/construction-enterprise-options")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.includes("/business-entry-definitions/project_self_operated_general_contractor/validate")) {
      return new Response(
        JSON.stringify({
          valid: true,
          values: { companyEntityId: "company-gc", effectiveFrom: "2026-08-01", changeReason: "水务局运维项目自营总包" },
          errors: [],
          warnings: []
        }),
        { status: 200 }
      );
    }
    if (url.includes("/business-entry-definitions/project_self_operated_general_contractor")) {
      return new Response(JSON.stringify(makeSceneDefinition("project_self_operated_general_contractor")), { status: 200 });
    }
    if (url.includes("/business-entry-definitions/project_operating_profile")) {
      return new Response(JSON.stringify(makeSceneDefinition("project_operating_profile")), { status: 200 });
    }
    if (url.includes("/business-entry-definitions/project_construction_enterprise")) {
      return new Response(JSON.stringify(makeSceneDefinition("project_construction_enterprise")), { status: 200 });
    }
    if (url.includes("/business-entry-definitions/project_participating_company_add")) {
      return new Response(JSON.stringify(makeSceneDefinition("project_participating_company_add")), { status: 200 });
    }
    if (url.endsWith("/projects/p-self/self-operated-general-contractor") && method === "POST") {
      selfOperatedCalls.push({ url, body: JSON.parse(String(init?.body)) });
      boundSelfOperated = true;
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  });

  const root = node("root");
  const app = renderer.createApp(panel, { projectId: "p-self" });
  for (const [name, component] of Object.entries(stubs)) {
    if (name !== "BusinessEntryForm") app.component(name, component);
  }
  app.mount(root);
  dispose = () => app.unmount();
  const flush = async () => {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  };
  await flush();

  expect(collectText(root)).toContain("请在下方的承包模式中选择「我方公司自营总包」");

  const radioGroup = collectNodes(root).find((item) => item.tag === "t-radio-group-stub");
  expect(radioGroup).toBeDefined();
  (radioGroup?.props["onUpdate:modelValue"] as (value: string) => void)("self_operated");
  await nextTick();

  const selfFormText = collectText(root);
  expect(selfFormText).toContain("绑定我方公司作为本项目总包后永久锁定");
  expect(selfFormText).toContain("绑定我方自营总包公司");

  const selfEntryForm = collectNodes(root).find(
    (item) => item.props["data-scene"] === "project_self_operated_general_contractor"
  );
  expect(selfEntryForm?.props.optionsByField).toEqual({
    companyEntityId: [
      { label: "我方自营总包公司", value: "company-gc" },
      { label: "我方协作参与公司", value: "company-co" }
    ]
  });

  (selfEntryForm?.props.onUpdateValues as (v: Record<string, unknown>) => void)({
    companyEntityId: "company-gc",
    effectiveFrom: "2026-08-01",
    changeReason: "水务局运维项目自营总包"
  });
  await nextTick();

  const selfSubmitForm = collectNodes(root).find(
    (item) =>
      item.tag === "t-form-stub" &&
      collectNodes(item).some((child) => child.props["data-scene"] === "project_self_operated_general_contractor")
  );
  await (selfSubmitForm?.props.onSubmit as () => Promise<void>)();
  await flush();

  expect(selfOperatedCalls).toEqual([
    {
      url: "/api/projects/p-self/self-operated-general-contractor",
      body: {
        companyEntityId: "company-gc",
        effectiveFrom: "2026-08-01",
        changeReason: "水务局运维项目自营总包"
      }
    }
  ]);

  const lockedText = collectText(root);
  expect(lockedText).toContain("已绑定我方自营总包公司，并同步加入参与公司名单");
  expect(lockedText).toContain("本项目由我方公司直接担任总包，不存在外部施工企业。业主合同与业主收款均直接归属我方总包公司");
  expect(lockedText).toContain("我方公司自营总包");
  expect(lockedText).toContain("我方自营总包公司");
  expect(lockedText).toContain("91310000SELF00001");
  expect(lockedText).toContain("绑定后固定，不可更换或切换模式");
  expect(collectNodes(root).find((item) => item.tag === "t-radio-group-stub")).toBeUndefined();

  const gcRow = collectNodes(root).find((item) => item.tag === "t-row-stub" && item.props["data-row-id"] === "part-gc");
  const coRow = collectNodes(root).find((item) => item.tag === "t-row-stub" && item.props["data-row-id"] === "part-co");
  expect(gcRow).toBeDefined();
  expect(coRow).toBeDefined();

  const gcRowText = collectText(gcRow!);
  expect(gcRowText).toContain("本项目总包");
  expect(gcRowText).toContain("总包主体，不可停止或移出");
  expect(gcRowText).not.toContain("停止新增");
  expect(gcRowText).not.toContain("删除");

  const coRowText = collectText(coRow!);
  expect(coRowText).not.toContain("本项目总包");
  expect(coRowText).toContain("停止新增");
  expect(coRowText).toContain("删除");
});

it("已绑定外部施工企业支持在项目设置中向前调早生效日并拒绝同日或更晚日期", async () => {
  setActiveStoreRegistry(createStoreRegistry());
  useAuthStore().$patch({ accessToken: "synthetic-access" });
  const stubs = createOperatingProfileTestStubs();
  const panel = compile("./ProjectOperatingProfilePanel.vue", {
    "@jiangkong/shared-domain": sharedDomain,
    "../../../components/BusinessEntryForm.vue": { default: stubs.BusinessEntryForm },
    "../../../components/JgBusinessHelp.vue": {
      default: defineComponent({
        inheritAttrs: false,
        setup: (_props, { attrs }) => () => h("span", attrs, String(attrs.text ?? ""))
      })
    },
    "../../../api/business-entry.api": { fetchBusinessEntryDefinition, validateBusinessEntryDraft },
    "../../../api/error-message": errors,
    "../../../api/project-operating-profile.api": operatingProfileApi,
    "../../../composables/useCompactViewport": { useMobileViewport: () => Vue.ref(false) },
    "../../../lib/date-display": { formatBeijingDate },
    "../../../lib/ledger-plain-text": ledgerPlainText
  });

  let effectiveDate = "2026-08-01";
  const adjustCalls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/projects/p-backdate/operating-profile")) {
      return new Response(
        JSON.stringify({
          projectId: "p-backdate",
          contractingMode: "external_construction_enterprise",
          operatingLedgerEffectiveDate: "2026-08-01",
          takeoverCompletedDate: null,
          takeoverStatus: "operating_with_takeover",
          canManage: true,
          canManageMasterData: true,
          constructionEnterprise: {
            assignmentId: "a-ext-1",
            businessPartyId: "bp-1",
            businessPartyVersionId: "bpv-1",
            name: "云南建投示例有限公司",
            creditCode: "91530000EXT000001",
            effectiveFrom: effectiveDate,
            lockedAt: "2026-08-01T00:00:00.000Z",
            isLocked: true
          },
          participatingCompanies: []
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/projects/p-backdate/participating-company-options")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.endsWith("/projects/p-backdate/construction-enterprise-options")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.includes("/business-entry-definitions/")) {
      const match = url.match(/\/business-entry-definitions\/([^/?]+)/);
      return new Response(JSON.stringify(makeSceneDefinition(match?.[1] ?? "unknown")), { status: 200 });
    }
    if (url.endsWith("/projects/p-backdate/construction-enterprise/effective-date") && method === "PATCH") {
      const body = JSON.parse(String(init?.body)) as { effectiveFrom: string; changeReason: string };
      adjustCalls.push({ url, body });
      effectiveDate = body.effectiveFrom;
      return new Response(
        JSON.stringify({
          assignmentId: "a-ext-1",
          businessPartyId: "bp-1",
          businessPartyVersionId: "bpv-1",
          name: "云南建投示例有限公司",
          creditCode: "91530000EXT000001",
          previousEffectiveFrom: "2026-08-01",
          effectiveFrom: body.effectiveFrom
        }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  });

  const root = node("root");
  const app = renderer.createApp(panel, { projectId: "p-backdate" });
  for (const [name, component] of Object.entries(stubs)) {
    if (name !== "BusinessEntryForm") app.component(name, component);
  }
  app.mount(root);
  dispose = () => app.unmount();
  const flush = async () => {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  };
  await flush();

  const adjustLink = collectNodes(root).find(
    (item) => item.tag === "t-link-stub" && collectText(item).includes("提前生效日")
  );
  expect(adjustLink).toBeDefined();
  (adjustLink?.props.onClick as () => void)();
  await nextTick();

  const adjustDialog = collectNodes(root).find(
    (item) => item.tag === "t-dialog-stub" && item.props.header === "提前施工企业生效日"
  );
  expect(adjustDialog).toBeDefined();
  expect(adjustDialog?.props.visible).toBe(true);

  const datePicker = collectNodes(adjustDialog!).find((item) => item.tag === "t-date-picker-stub");
  const reasonTextarea = collectNodes(adjustDialog!).find((item) => item.tag === "t-textarea-stub");
  expect(datePicker).toBeDefined();
  expect(reasonTextarea).toBeDefined();

  // Same day or later should be blocked before calling the API
  (datePicker?.props["onUpdate:modelValue"] as (v: string) => void)("2026-08-01");
  (reasonTextarea?.props["onUpdate:modelValue"] as (v: string) => void)("同日尝试");
  await nextTick();
  await (adjustDialog?.props.onConfirm as () => Promise<void>)();
  await flush();
  expect(adjustCalls).toEqual([]);
  expect(collectText(adjustDialog!)).toContain("新的施工企业生效日必须早于当前生效日（2026-08-01）");

  // Earlier date succeeds and reloads profile
  (datePicker?.props["onUpdate:modelValue"] as (v: string) => void)("2026-06-01");
  (reasonTextarea?.props["onUpdate:modelValue"] as (v: string) => void)("补录 2026-06-20 历史业主付款");
  await nextTick();
  await (adjustDialog?.props.onConfirm as () => Promise<void>)();
  await flush();

  expect(adjustCalls).toEqual([
    {
      url: "/api/projects/p-backdate/construction-enterprise/effective-date",
      body: {
        effectiveFrom: "2026-06-01",
        changeReason: "补录 2026-06-20 历史业主付款"
      }
    }
  ]);
  const updatedText = collectText(root);
  expect(updatedText).toContain("2026-06-01");
  expect(updatedText).toContain("施工企业生效日已向前调整");
});
