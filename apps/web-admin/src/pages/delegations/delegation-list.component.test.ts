/* eslint-disable vue/one-component-per-file */
import * as Vue from "vue";
import {createRenderer, defineComponent, h, nextTick} from "vue";
import {parse, compileScript} from "vue/compiler-sfc";
import {readFileSync} from "node:fs";
import ts from "typescript";
import { createStoreRegistry, setActiveStoreRegistry } from "../../stores/reactive-store";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import { listApprovalDelegations, fetchApprovalDelegationDutyOptions, fetchApprovalDelegationDutyCapability, fetchApprovalDelegationRevokeCapability, fetchApprovalDelegationUserOptions, createApprovalDelegation, revokeApprovalDelegation } from "../../api/core-flow-read.api";
const api = { listApprovalDelegations, fetchApprovalDelegationDutyOptions, fetchApprovalDelegationDutyCapability, fetchApprovalDelegationRevokeCapability, fetchApprovalDelegationUserOptions, createApprovalDelegation, revokeApprovalDelegation };
import {useAuthStore} from "../../auth/auth.store";
import * as config from "./delegation-list.config";
import * as dateDisplay from "../../lib/date-display";
import * as mobileShellHeaderLib from "../../lib/mobile-shell-header";
import * as errors from "../../api/error-message";
import * as sharedDomain from "@jiangkong/shared-domain";
import * as sensitiveDialogConfig from "../../components/sensitive-action-dialog.config";
import * as imeModule from "../../lib/ime";
import * as tablePrefsModule from "../../app/use-table-preferences";
import * as jgLedgerConfig from "../../components/jg-ledger-table.config";
type Node = { tag: string; text: string; props: Record<string, unknown>; children: Node[]; parent: Node | null };
const node = (tag: string, text = ""): Node => ({ tag, text, props: {}, children: [], parent: null });
const renderer = createRenderer<Node, Node>({
  createElement: node, createText: text => node("text", text), createComment: text => node("comment", text),
  insert: (child, parent) => { child.parent = parent; parent.children.push(child); },
  remove: child => { if (child.parent) child.parent.children = child.parent.children.filter(value => value !== child); },
  setText: (target, text) => { target.text = text; }, setElementText: (target, text) => { target.text = text; },
  parentNode: target => target.parent, nextSibling: () => null,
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

const compactMode = Vue.ref(false);
const page = compile("./DelegationListPage.vue", {
  "../../api/core-flow-read.api": api,
  "../../api/error-message": errors,
  "../../lib/date-display": dateDisplay,
  "../../lib/unsaved-changes-guard": {
    useUnsavedChangesGuard: () => ({
      requestClose: async () => true,
      markSubmitted: () => undefined,
      resetSubmitted: () => undefined,
      allowNextNavigation: () => undefined
    })
  },
  "../../auth/auth.store": { useAuthStore },
  "../../app/use-table-preferences": tablePrefsModule,
  "../../composables/useCompactViewport": { useCompactContainer: () => compactMode },
  "../../components/JgPageHeader.vue": {
    default: compile("../../components/JgPageHeader.vue", {
      "vue-router": { routerKey: Symbol("router") },
      "../lib/mobile-shell-header": mobileShellHeaderLib,
      "./JgBusinessHelp.vue": { default: defineComponent({ props: ["term", "text", "title", "label", "placement"], setup: () => () => null }) }
    })
  },
  "../../components/JgMobileRecordCard.vue": {
    default: defineComponent({
      inheritAttrs: false,
      props: ["title", "code", "subtitle", "statusLabel", "statusTone", "parties", "facts", "footerMeta"],
      setup(props, { slots }) {
        return () =>
          h("mobile-record-card", { title: props.title, code: props.code }, [
            h("span", props.title ?? ""),
            props.subtitle ? h("span", props.subtitle) : null,
            props.code ? h("span", props.code) : null,
            props.statusLabel ? h("span", props.statusLabel) : null,
            props.parties
              ? h(
                  "party-pair",
                  `${props.parties.payerLabel ?? "委托人"}：${props.parties.payerName ?? ""} → ${props.parties.payeeLabel ?? "受托人"}：${props.parties.payeeName ?? ""}`
                )
              : null,
            ...(Array.isArray(props.facts)
              ? props.facts.map((fact: { label: string; value?: string }) => h("span", `${fact.label}：${fact.value ?? ""}`))
              : []),
            ...(slots.tags?.() ?? []),
            ...(slots.actions?.() ?? [])
          ]);
      }
    })
  },
  "../../components/JgPartyPair.vue": {
    default: defineComponent({
      props: ["payerName", "payeeName", "payerLabel", "payeeLabel", "layout"],
      setup(props) {
        return () =>
          h(
            "party-pair",
            `${props.payerLabel ?? "付款方"}：${props.payerName ?? ""} → ${props.payeeLabel ?? "收款方"}：${props.payeeName ?? ""}`
          );
      }
    })
  },
  "../../components/JgStatusTag.vue": {
    default: defineComponent({
      props: ["label", "tone", "dot", "variant"],
      setup(props) {
        return () => h("tag", { theme: props.tone }, props.label);
      }
    })
  },
  "../../components/JgActionButton.vue": { default: compile("../../components/JgActionButton.vue", {}) },
  "../../components/JgBusinessRecordLink.vue": { default: defineComponent({ props: ["to", "label"], setup: (p) => () => h("a", { href: p.to, target: "_blank", rel: "noopener noreferrer" }, p.label) }) },
  "../../components/JgLedgerTable.vue": {
    default: defineComponent({
      inheritAttrs: false,
      props: ["data", "preferences"],
      setup(props, { attrs, slots }) {
        return () => {
          const cols = Vue.unref(props.preferences?.resolvedColumns) ?? [];
          const rows = (props.data as Array<Record<string, unknown>>) ?? [];
          return h("ledger-table", { ...attrs, data: rows, columns: cols }, [
            ...(slots["toolbar-left"]?.({ density: "standard" }) ?? []),
            ...rows.map((row, idx) =>
              h(
                "ledger-row",
                { key: idx },
                cols.map((col: { colKey: string }) =>
                  slots[col.colKey]
                    ? slots[col.colKey]!({ row })
                    : h("span", String(row[col.colKey] ?? ""))
                )
              )
            )
          ]);
        };
      }
    })
  },
  "../../components/jg-ledger-table.config": jgLedgerConfig,
  "../../components/SensitiveActionDialog.vue": {
    default: compile("../../components/SensitiveActionDialog.vue", {
      "@jiangkong/shared-domain": sharedDomain,
      "./sensitive-action-dialog.config": sensitiveDialogConfig,
      "../lib/ime": imeModule
    })
  },
  "./delegation-list.config": config
});
const cleanup: Array<() => void> = [];
function mount() {
 const root=node("root");const app=renderer.createApp(page);
 for(const [name,tag] of [["TDialog","dialog"],["TInput","input"],["TTextarea","textarea"],["TDatePicker","date"],["TSelect","select"],["TButton","button"],["TAlert","alert"],["TEmpty","empty"],["TTag","tag"],["TTooltip","tooltip"],["TTabs","tabs"],["TTabPanel","tab-panel"]]) app.component(name,defineComponent({inheritAttrs:false,setup:(_p,{attrs,slots})=>()=>attrs.visible===false&&name!=="TTooltip"?null:h(tag,attrs,[...(slots.default?.() ?? []),...(slots.footer?.() ?? [])])}));
 app.mount(root);cleanup.push(()=>app.unmount());return root;
}
function all(root:Node):Node[]{return [root,...root.children.flatMap(all)];}
function text(root:Node):string{return all(root).map(value=>value.text+String(value.props.message??"")+String(value.props.header??"")).join("");}
async function flush(){await nextTick();await new Promise(resolve=>setTimeout(resolve,0));await nextTick();}
beforeEach(()=>{compactMode.value=false;setActiveStoreRegistry(createStoreRegistry());useAuthStore().$patch({accessToken:"synthetic-access",refreshToken:"synthetic-refresh",user:{id:"manager",name:"项目经理",phone:"13800000001",roleKeys:["project_manager"],globalRoleKeys:[],mustChangePassword:false}});});
afterEach(()=>{cleanup.splice(0).forEach(fn=>fn());vi.unstubAllGlobals();});
it("从委托台账选择具体职责、受托人及期限后只提交该范围",async()=>{
 const posted: unknown[]=[];
 vi.stubGlobal("fetch",async(url:string,init?:RequestInit)=>{
  let value:unknown=[];
  if(url.includes("capability"))value={canDelegate:true,canRevoke:true,resourceId:"round-1:1",actionKey:"spot_procurement.approve",resourceType:"spot_procurement_approval_duty"};
  else if(url.includes("duty-options"))value=[{value:"round-1:1",label:"一号项目 · LXCG-001 · 项目经理",actionKey:"spot_procurement.approve",resourceType:"spot_procurement_approval_duty"}];
  else if(url.includes("user-options"))value=[{id:"delegate",name:"临时接收人"}];
  else if(init?.method==="POST"){posted.push(JSON.parse(String(init.body)));value={id:"delegation-1"};}
  return new Response(JSON.stringify(value),{status:200});
 });
 const root=mount();await flush();
 const open=all(root).find(n=>n.tag==="button"&&text(n).includes("新建临时委托"));expect(open).toBeDefined();
 (open!.props.onClick as ()=>void)();await flush();
 const select=(placeholder:string,value:string)=>{const control=all(root).find(n=>n.tag==="select"&&n.props.placeholder===placeholder)!;(control.props["onUpdate:modelValue"] as (v:string)=>void)(value); (control.props.onChange as ((v:string)=>void)|undefined)?.(value);};
 select("选择待审批职责","round-1:1");await flush();expect(all(root).find(n=>n.tag==="select"&&n.props.placeholder==="选择受托人")!.props.options).toEqual([{value:"delegate",label:"临时接收人"}]);select("选择受托人","delegate");
 for(const [i,date]of all(root).filter(n=>n.tag==="date").entries())(date.props["onUpdate:modelValue"] as (v:string)=>void)(i?"2099-01-02 10:00":"2099-01-01 10:00");
 await nextTick();(all(root).find(n=>n.tag==="button"&&text(n).includes("确认委托"))!.props.onClick as ()=>void)();await flush();
 expect(posted).toEqual([{toUserId:"delegate",startsAt:"2099-01-01T02:00:00.000Z",endsAt:"2099-01-02T02:00:00.000Z",actionKey:"spot_procurement.approve",resourceType:"spot_procurement_approval_duty",resourceId:"round-1:1"}]);
 expect(text(root)).toContain("委托已保存");
});

it("委托记录撤销须经二次确认，未确认不提交DELETE，确认后只提交一次撤销",async()=>{
 let revoked=false;const deletes:string[]=[];
 vi.stubGlobal("fetch",async(url:string,init?:RequestInit)=>{
  if(init?.method==="DELETE"){deletes.push(url);revoked=true;return new Response("{}",{status:200});}
  const value=url.includes("capability")?{canDelegate:true,canRevoke:true}:url.includes("duty-options")||url.includes("user-options")?[]:[{id:"delegation-1",fromUserId:"manager",toUserId:"delegate",fromUserName:"项目经理",toUserName:"临时接收人",enabled:!revoked,startsAt:"2026-11-01T00:00:00Z",endsAt:"2099-01-01T00:00:00Z",resourceType:"spot_procurement_approval_duty",scopeLabel:"项目一 · LXCG-1 · 项目经理"}];
  return new Response(JSON.stringify(value),{status:200});
 });
 const root=mount();await flush();
 const buttons=all(root).filter(n=>n.tag==="button"&&text(n).includes("撤销委托"));expect(buttons).toHaveLength(1);
 (buttons[0]!.props.onClick as()=>void)();await flush();
 expect(deletes).toHaveLength(0);
 expect(text(root)).toContain("确认撤销临时委托");
 expect(text(root)).toContain("临时接收人");
 expect(text(root)).toContain("撤销原因");
 const reasonInput=all(root).find(n=>n.tag==="textarea");
 expect(reasonInput).toBeDefined();
 const confirmBtn=all(root).find(n=>n.tag==="button"&&text(n).includes("确认撤销委托"))!;
 (confirmBtn.props.onClick as()=>void)();await flush();
 expect(deletes).toHaveLength(0);
 (reasonInput!.props["onUpdate:modelValue"] as(v:string)=>void)("项目人员已调整");
 await nextTick();
 (confirmBtn.props.onClick as()=>void)();await flush();
 expect(deletes).toHaveLength(1);
 expect(all(root).filter(n=>n.tag==="button"&&text(n).includes("撤销委托"))).toHaveLength(0);
});
it("服务端已撤回撤销能力时保留记录并禁止DELETE",async()=>{
 const deletes:string[]=[];
 vi.stubGlobal("fetch",async(url:string,init?:RequestInit)=>{
  if(init?.method==="DELETE")deletes.push(url);
  const value=url.includes("capability")?{canRevoke:false}:url.includes("duty-options")||url.includes("user-options")?[]:[{id:"delegation-1",fromUserId:"manager",toUserId:"delegate",enabled:true,startsAt:"2026-11-01T00:00:00Z",endsAt:"2099-01-01T00:00:00Z"}];
  return new Response(JSON.stringify(value),{status:200});
 });
 const root=mount();await flush();const button=all(root).find(n=>n.tag==="button"&&text(n).includes("撤销委托"))!;
 (button.props.onClick as()=>void)();await flush();
 const confirmBtn=all(root).find(n=>n.tag==="button"&&text(n).includes("确认撤销委托"))!;
 const reasonInput=all(root).find(n=>n.tag==="textarea")!;
 (reasonInput.props["onUpdate:modelValue"] as(v:string)=>void)("测试无权限");
 await nextTick();
 (confirmBtn.props.onClick as()=>void)();await flush();
 expect(deletes).toEqual([]);expect(text(root)).toContain("当前无权撤销该委托");
});

it("从实际资金职责选项提交精确资金委托而不误提交为零星申请",async()=>{
 const posted: unknown[]=[];
 vi.stubGlobal("fetch",async(url:string,init?:RequestInit)=>{
  let value:unknown=[];
  if(url.includes("capability"))value={canDelegate:true,canRevoke:true,resourceId:"fund-round-1:0",actionKey:"fund_account.balance.review",resourceType:"fund_account_balance_review_duty"};
  else if(url.includes("duty-options"))value=[{value:"fund-round-1:0",label:"甲公司 · 余额核对更正 · 财务主管复核",actionKey:"fund_account.balance.review",resourceType:"fund_account_balance_review_duty"}];
  else if(url.includes("user-options"))value=[{id:"delegate",name:"临时接收人"}];
  else if(init?.method==="POST"){posted.push(JSON.parse(String(init.body)));value={id:"delegation-1"};}
  return new Response(JSON.stringify(value),{status:200});
 });
 const root=mount();await flush();
 const open=all(root).find(n=>n.tag==="button"&&text(n).includes("新建临时委托"));expect(open).toBeDefined();
 (open!.props.onClick as ()=>void)();await flush();
 const select=(placeholder:string,value:string)=>{const control=all(root).find(n=>n.tag==="select"&&n.props.placeholder===placeholder)!;(control.props["onUpdate:modelValue"] as (v:string)=>void)(value); (control.props.onChange as ((v:string)=>void)|undefined)?.(value);};
 select("选择待审批职责","fund-round-1:0");await flush();expect(all(root).find(n=>n.tag==="select"&&n.props.placeholder==="选择受托人")!.props.options).toEqual([{value:"delegate",label:"临时接收人"}]);select("选择受托人","delegate");
 for(const [i,date]of all(root).filter(n=>n.tag==="date").entries())(date.props["onUpdate:modelValue"] as (v:string)=>void)(i?"2099-01-02 10:00":"2099-01-01 10:00");
 await nextTick();(all(root).find(n=>n.tag==="button"&&text(n).includes("确认委托"))!.props.onClick as ()=>void)();await flush();
 expect(posted).toEqual([{toUserId:"delegate",startsAt:"2099-01-01T02:00:00.000Z",endsAt:"2099-01-02T02:00:00.000Z",actionKey:"fund_account.balance.review",resourceType:"fund_account_balance_review_duty",resourceId:"fund-round-1:0"}]);
 expect(text(root)).toContain("委托已保存");
});

it.each(["missing", "unknown", "changed"])("资金委托对%s职责选项失败关闭，等待权限回执时不偷换目标", async kind => {
 const posted:unknown[]=[];let resolveCapability:((value:Response)=>void)|undefined;
 vi.stubGlobal("fetch",async(url:string,init?:RequestInit)=>{
  if(init?.method==="POST"){posted.push(JSON.parse(String(init.body)));return new Response("{}",{status:200});}
  if(url.includes("duty-options"))return new Response(JSON.stringify(kind==="missing"?[{value:"other-duty-1",label:"其他审批职责",actionKey:"fund_account.balance.review",resourceType:"fund_account_balance_review_duty"}]:[{value:"fund-round-1:0",label:"甲公司余额核对",actionKey:kind==="unknown"?"unknown.action":"fund_account.balance.review",resourceType:"fund_account_balance_review_duty"}]),{status:200});
  if(url.includes("user-options"))return new Response(JSON.stringify([{id:"delegate",name:"临时接收人"},{id:"another",name:"另一同事"}]),{status:200});
  if(url.includes("duty-capability")&&kind==="changed")return new Promise<Response>(resolve=>{resolveCapability=resolve;});
  return new Response("[]",{status:200});
 });
 const root=mount();await flush();(all(root).find(n=>n.tag==="button"&&text(n).includes("新建临时委托"))!.props.onClick as()=>void)();await flush();
 const select=(placeholder:string,value:string)=>{const control=all(root).find(n=>n.tag==="select"&&n.props.placeholder===placeholder)!;(control.props["onUpdate:modelValue"] as(v:string)=>void)(value);(control.props.onChange as((v:string)=>void)|undefined)?.(value);};
 select("选择待审批职责","fund-round-1:0");await flush();select("选择受托人","delegate");
 for(const [i,date]of all(root).filter(n=>n.tag==="date").entries())(date.props["onUpdate:modelValue"] as(v:string)=>void)(i?"2099-01-02 10:00":"2099-01-01 10:00");
 await nextTick();(all(root).find(n=>n.tag==="button"&&text(n).includes("确认委托"))!.props.onClick as()=>void)();await flush();
 if(kind==="changed"){expect(resolveCapability).toBeDefined();select("选择受托人","another");resolveCapability!(new Response(JSON.stringify({canDelegate:true,resourceId:"fund-round-1:0",actionKey:"fund_account.balance.review",resourceType:"fund_account_balance_review_duty"}),{status:200}));await flush();}
 expect(posted).toEqual([]);expect(text(root)).toMatch(/重选|变化/);
});


it("无待审批职责时新建临时委托按钮展示明确的中文禁用原因提示", async () => {
  vi.stubGlobal("fetch", async () => Response.json([]));
  const root = mount();
  await flush();
  const tooltip = all(root).find((n) => n.tag === "tooltip" && n.props.content === "当前没有可委托的待审批职责");
  expect(tooltip).toBeDefined();
  const btn = all(tooltip!).find((n) => n.tag === "button" && text(n).includes("新建临时委托"));
  expect(btn?.props.disabled).toBe(true);
  expect(text(root)).toContain("当前暂无可委托的待审批职责");
});

it("放行后端已支持的垫资本金归还审批职责临时委托提交", async () => {
  const posted: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    let value: unknown = [];
    if (url.includes("capability")) {
      value = {
        canDelegate: true,
        resourceId: "pr-round-1:0",
        actionKey: "fund_account.principal_return.review",
        resourceType: "registered_principal_return"
      };
    } else if (url.includes("duty-options")) {
      value = [{
        value: "pr-round-1:0",
        label: "张三 · 垫资本金归还审批",
        actionKey: "fund_account.principal_return.review",
        resourceType: "registered_principal_return"
      }];
    } else if (url.includes("user-options")) {
      value = [{ id: "delegate", name: "临时接收人" }];
    } else if (init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      value = { id: "delegation-pr-1" };
    }
    return new Response(JSON.stringify(value), { status: 200 });
  });
  const root = mount();
  await flush();
  (all(root).find((n) => n.tag === "button" && text(n).includes("新建临时委托"))!.props.onClick as () => void)();
  await flush();
  const select = (placeholder: string, value: string) => {
    const control = all(root).find((n) => n.tag === "select" && n.props.placeholder === placeholder)!;
    (control.props["onUpdate:modelValue"] as (v: string) => void)(value);
    (control.props.onChange as ((v: string) => void) | undefined)?.(value);
  };
  select("选择待审批职责", "pr-round-1:0");
  await flush();
  select("选择受托人", "delegate");
  for (const [i, date] of all(root).filter((n) => n.tag === "date").entries()) {
    (date.props["onUpdate:modelValue"] as (v: string) => void)(i ? "2099-01-02 10:00" : "2099-01-01 10:00");
  }
  await nextTick();
  (all(root).find((n) => n.tag === "button" && text(n).includes("确认委托"))!.props.onClick as () => void)();
  await flush();
  expect(posted).toEqual([{
    toUserId: "delegate",
    startsAt: "2099-01-01T02:00:00.000Z",
    endsAt: "2099-01-02T02:00:00.000Z",
    actionKey: "fund_account.principal_return.review",
    resourceType: "registered_principal_return",
    resourceId: "pr-round-1:0"
  }]);
  expect(text(root)).toContain("委托已保存");
});

it("桌面端渲染 JgLedgerTable 并放行本金归还与各类站内原单链接，同时拦截不安全外链", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("duty-options")) return Response.json([]);
    return Response.json([
      {
        id: "d-principal",
        fromUserId: "manager",
        fromUserName: "项目经理",
        toUserId: "delegate",
        toUserName: "李经理",
        enabled: true,
        startsAt: "2026-11-01T00:00:00Z",
        endsAt: "2099-01-01T00:00:00Z",
        createdAt: "2026-11-02T00:00:00Z",
        businessCode: "BJGH-2026-001",
        projectName: "锦绣花园项目",
        summary: "本金归还审批委托",
        reviewPath: "/垫资本金归还/pr-001"
      },
      {
        id: "d-spot",
        fromUserId: "manager",
        fromUserName: "项目经理",
        toUserId: "delegate2",
        toUserName: "王主管",
        enabled: true,
        startsAt: "2026-11-01T00:00:00Z",
        endsAt: "2099-01-01T00:00:00Z",
        createdAt: "2026-11-03T00:00:00Z",
        businessCode: "LXCG-2026-009",
        projectName: "星光大厦项目",
        summary: "零星采购申请审批",
        targetPath: "/零星采购/sp-009"
      },
      {
        id: "d-unsafe",
        fromUserId: "manager",
        fromUserName: "项目经理",
        toUserId: "delegate3",
        toUserName: "赵同事",
        enabled: true,
        startsAt: "2026-11-01T00:00:00Z",
        endsAt: "2099-01-01T00:00:00Z",
        createdAt: "2026-11-01T00:00:00Z",
        businessCode: "UNSAFE-01",
        reviewPath: "//evil.example/phish"
      }
    ]);
  });
  const root = mount();
  await flush();
  const table = all(root).find((n) => n.tag === "ledger-table");
  expect(table).toBeDefined();
  const links = all(root).filter((n) => n.tag === "a").map((n) => n.props.href);
  expect(links).toContain("/垫资本金归还/pr-001");
  expect(links).toContain("/零星采购/sp-009");
  expect(links).not.toContain("//evil.example/phish");
  expect(text(root)).toContain("锦绣花园项目");
  expect(text(root)).toContain("本金归还审批委托");
  expect(text(root)).toContain("查看本金归还");
  // 每条记录仅在合并的「委托双方」列渲染 1 次 JgPartyPair，不在「委托范围」列重复渲染
  expect(all(root).filter((n) => n.tag === "party-pair")).toHaveLength(3);
  expect(text(root)).toContain("委托人：项目经理 → 受托人：李经理");
});

it("委托台账读取失败时不显示底层异常", async () => {
  vi.stubGlobal("fetch", async () => Response.json([]));
  const load = vi.spyOn(api, "listApprovalDelegations")
    .mockRejectedValue(new Error("Prisma P2025: SELECT ApprovalDelegation"));
  try {
    const root = mount();
    await flush();
    expect(text(root)).toContain("加载委托失败");
    expect(text(root)).not.toContain("Prisma");
    expect(text(root)).not.toContain("ApprovalDelegation");
  } finally {
    load.mockRestore();
  }
});

it("手机端使用 JgMobileRecordCard 清晰渲染委托人→受托人（JgPartyPair）、范围/项目、有效期与状态", async () => {
  compactMode.value = true;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("duty-options")) return Response.json([]);
    return Response.json([
      {
        id: "d-mobile-1",
        fromUserId: "manager",
        fromUserName: "张项目经理",
        toUserId: "delegate",
        toUserName: "李副经理",
        enabled: true,
        startsAt: "2026-11-01T00:00:00Z",
        endsAt: "2099-01-01T00:00:00Z",
        createdAt: "2026-11-02T00:00:00Z",
        businessCode: "LXCG-2026-018",
        projectName: "锦绣花园项目",
        summary: "零星材料采购审批临时委托",
        scopeLabel: "锦绣花园项目 · 零星采购审批",
        targetPath: "/零星采购/sp-018"
      }
    ]);
  });
  const root = mount();
  await flush();

  const cards = all(root).filter((n) => n.tag === "mobile-record-card");
  expect(cards).toHaveLength(1);
  const fullText = text(cards[0]!);
  expect(fullText).toContain("委托人：张项目经理 → 受托人：李副经理");
  expect(fullText).toContain("锦绣花园项目");
  expect(fullText).toContain("零星材料采购审批临时委托");
  expect(fullText).toContain("生效中");
  expect(fullText).toContain("生效时间");
  expect(fullText).toContain("失效时间");
  expect(all(root).filter((n) => n.tag === "ledger-table")).toHaveLength(0);
});
