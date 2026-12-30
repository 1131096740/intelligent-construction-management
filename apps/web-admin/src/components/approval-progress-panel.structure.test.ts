import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, compileStyle, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as sharedDomain from "@jiangkong/shared-domain";
import * as errorMessage from "../api/error-message";
import * as dateDisplay from "../lib/date-display";
import * as dutySmsStatus from "../lib/duty-sms-status";
import type { DutySmsStatus } from "../api/duty-sms.api";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function readSrc(relativePath: string): string {
  return fs.readFileSync(path.join(srcRoot, relativePath), "utf8");
}

type TestNode = { tag: string; text: string; props: Record<string, unknown>; children: TestNode[]; parent: TestNode | null };
const makeNode = (tag: string, text = ""): TestNode => ({ tag, text, props: {}, children: [], parent: null });
const testRenderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent) => { child.parent = parent; parent.children.push(child); },
  remove: (child) => { if (child.parent) child.parent.children = child.parent.children.filter((item) => item !== child); },
  setText: (target, text) => { target.text = text; },
  setElementText: (target, text) => { target.text = text; },
  parentNode: (target) => target.parent,
  nextSibling: () => null,
  patchProp: (target, key, _old, value) => { target.props[key] = value; }
});

function compileDutySmsPanel(api: {
  fetchDutySms: (...args: unknown[]) => Promise<DutySmsStatus | null>;
  retryDutySms: (...args: unknown[]) => Promise<DutySmsStatus>;
}): Vue.Component {
  const source = readSrc("components/DutySmsStatusPanel.vue");
  const { descriptor } = parse(source, { filename: "DutySmsStatusPanel.vue" });
  const script = compileScript(descriptor, { id: "DutySmsStatusPanel.vue", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "../api/duty-sms.api") return api;
    if (name === "../api/error-message") return errorMessage;
    if (name === "../lib/duty-sms-status") return dutySmsStatus;
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

function collectText(node: TestNode): string {
  return [node.text, ...node.children.map(collectText)].filter(Boolean).join(" ");
}

function findNodes(node: TestNode, predicate: (item: TestNode) => boolean): TestNode[] {
  const hits = predicate(node) ? [node] : [];
  for (const child of node.children) hits.push(...findNodes(child, predicate));
  return hits;
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

describe("Issue #504：侧栏截断、审批单 PDF 按钮与并签待办短信卡片防重叠回归守卫", () => {
  it("SiteFilingFooter 编译后的 scoped CSS 不得污染裸 .admin-shell 选择器", () => {
    const source = readSrc("components/SiteFilingFooter.vue");
    const { descriptor } = parse(source, { filename: "SiteFilingFooter.vue" });
    const scopedBlock = descriptor.styles.find((block) => block.scoped);
    expect(scopedBlock).toBeDefined();

    const compiled = compileStyle({
      source: scopedBlock!.content,
      filename: "SiteFilingFooter.vue",
      id: "data-v-site-filing-test",
      scoped: true
    });
    expect(compiled.errors).toEqual([]);
    expect(compiled.code).toContain(".admin-shell .site-filing-footer");
    expect(compiled.code).toContain(".admin-shell .site-filing-links");
    expect(compiled.code).toContain(".admin-shell .site-filing-icon");
    // 禁止被截断成直接作用于 .admin-shell 的全局规则（会锁定外壳 height: 16px 导致侧栏滚动裁切）
    expect(compiled.code).not.toMatch(/(?:^|\}|\s)\.admin-shell\s*\{/);
  });

  it("body 使用 overflow-x: clip 避免干扰侧栏与顶栏的 sticky 吸顶", () => {
    const responsive = readSrc("app/responsive-layout.css");
    expect(responsive).toMatch(/body\s*\{[^}]*overflow-x:\s*clip;/s);
    expect(responsive).not.toMatch(/body\s*\{[^}]*overflow-x:\s*hidden;/s);
  });

  it("ApprovalDocumentDownload 使用蓝框白底按钮并附带下载图标，且在 ApprovalProgressPanel 顶部与短信催办并排展示", () => {
    const download = readSrc("components/approval/ApprovalDocumentDownload.vue");
    expect(download).toContain('theme="primary"');
    expect(download).toContain('variant="outline"');
    expect(download).toContain('name="download"');

    const panel = readSrc("components/ApprovalProgressPanel.vue");
    const headerMatch = panel.match(/<header class="approval-progress__flow-head">([\s\S]*?)<\/header>/);
    expect(headerMatch).not.toBeNull();
    expect(headerMatch![1]).toContain("approval-progress__flow-actions");
    expect(headerMatch![1]).toContain("<ApprovalDocumentDownload");
    expect(headerMatch![1]).toContain("短信催办");
    // 不再保留流程图底部通栏拉伸容器
    expect(panel).not.toContain("approval-progress__document");
  });

  it("并签审批卡片中状态标签禁止换行，待办短信面板仅异常时展示且独占整行不与待审批重叠", () => {
    const panel = readSrc("components/ApprovalProgressPanel.vue");
    expect(panel).toMatch(/\.approval-progress__node-status\s*\{[^}]*white-space:\s*nowrap;/s);
    expect(panel).toMatch(
      /\.approval-progress__nodes--parallel\s*>\s*li\s*>\s*small,\s*\.approval-progress__nodes--parallel\s*>\s*li\s*>\s*:deep\(\.duty-sms-status\)\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/s
    );
    expect(panel).toMatch(
      /\.approval-progress__map--row\s+\.approval-progress__nodes--parallel\s*>\s*li\s*\{[^}]*align-content:\s*start;/s
    );
    expect(panel).toContain("only-on-error");
    // 方案 B：不再渲染误导性的「此历史节点未保存人员名单」旧技术提示文案
    expect(panel).not.toContain("此历史节点未保存人员名单");
    expect(panel).not.toContain("以上为当前岗位人员；实际处理人以处理记录为准");
    // 退回节点具备独立警示边框与状态胶囊样式（与已驳回并存、不退化为灰态）
    expect(panel).toMatch(/li\[data-status="已退回"\]\s*\{[^}]*border-color:\s*var\(--jg-color-warning\);/s);
    expect(panel).toMatch(/\[data-status="已退回"\]\s+\.approval-progress__node-status\s*\{[^}]*color:/s);
    expect(panel).toMatch(/li\[data-status="已退回"\]\s+\.approval-progress__node-status\s*\{[^}]*background:\s*var\(--jg-color-bg-warning-soft\);/s);
    // 已跳过节点使用柔和中性虚线边框与次要灰态胶囊，不误判为待配置或驳回
    expect(panel).toMatch(/li\[data-status="已跳过"\]\s*\{[^}]*border-style:\s*dashed;[^}]*background:\s*var\(--jg-color-bg-muted\);/s);
    expect(panel).toMatch(/li\[data-status="已跳过"\]\s+\.approval-progress__node-status/);

    const smsPanel = readSrc("components/DutySmsStatusPanel.vue");
    expect(smsPanel).toContain("onlyOnError?: boolean");
    expect(smsPanel).toContain('status === "failed" || status === "unknown"');
  });

  it("DutySmsStatusPanel 开启 onlyOnError 时正常状态不显示，发送失败时展示并在重发成功后保留反馈", async () => {
    const fetchDutySms = vi.fn<(...args: unknown[]) => Promise<DutySmsStatus | null>>();
    const retryDutySms = vi.fn<(...args: unknown[]) => Promise<DutySmsStatus>>();
    const Panel = compileDutySmsPanel({ fetchDutySms, retryDutySms });
    const ButtonStub = defineComponent({
      name: "TButton",
      props: { disabled: Boolean, loading: Boolean },
      emits: ["click"],
      setup(_props, { slots, emit }) {
        return () => h("button", { onClick: () => emit("click") }, slots.default?.());
      }
    });

    // 1. 正常已受理（accepted）不渲染
    fetchDutySms.mockResolvedValueOnce({ attemptId: "a1", status: "accepted", canRetry: false });
    const acceptedRoot = makeNode("root");
    const acceptedApp = testRenderer.createApp(Panel, {
      domain: "expense-claim-approvals",
      businessId: "claim-1",
      expectedApprovalInstanceId: "inst-1",
      dutyKey: "4",
      label: "董事长/总经理待办短信",
      onlyOnError: true
    });
    acceptedApp.component("TButton", ButtonStub);
    acceptedApp.mount(acceptedRoot);
    await flush();
    expect(findNodes(acceptedRoot, (item) => item.tag === "section")).toHaveLength(0);
    acceptedApp.unmount();

    // 1b. 等待工作日定时汇总（deliveryMode: "digest" / status: "scheduled"）在 onlyOnError 模式下静默不弹出异常条
    fetchDutySms.mockResolvedValueOnce({
      attemptId: "d1",
      status: "queued",
      deliveryMode: "digest",
      nextDigestAt: "2026-12-07T01:30:00.000Z",
      canRetry: false
    });
    const digestSilentRoot = makeNode("root");
    const digestSilentApp = testRenderer.createApp(Panel, {
      domain: "expense-claim-approvals",
      businessId: "claim-1",
      expectedApprovalInstanceId: "inst-1",
      dutyKey: "4",
      label: "董事长/总经理待办短信",
      onlyOnError: true
    });
    digestSilentApp.component("TButton", ButtonStub);
    digestSilentApp.mount(digestSilentRoot);
    await flush();
    expect(findNodes(digestSilentRoot, (item) => item.tag === "section")).toHaveLength(0);
    digestSilentApp.unmount();

    // 1c. 非 onlyOnError 模式下展示清晰定时汇总文案，不显示「等待发送」且不暴露重试按钮
    fetchDutySms.mockResolvedValueOnce({
      attemptId: "d2",
      status: "queued",
      deliveryMode: "digest",
      nextDigestAt: "2026-12-07T01:30:00.000Z",
      canRetry: false
    });
    const digestVisibleRoot = makeNode("root");
    const digestVisibleApp = testRenderer.createApp(Panel, {
      domain: "payments",
      businessId: "pay-1",
      label: "付款审批待办短信"
    });
    digestVisibleApp.component("TButton", ButtonStub);
    digestVisibleApp.mount(digestVisibleRoot);
    await flush();
    expect(findNodes(digestVisibleRoot, (item) => item.tag === "section")).toHaveLength(1);
    const digestText = collectText(digestVisibleRoot);
    expect(digestText).toContain("已加入工作日 09:30 / 14:30 定时汇总提醒，急件可点短信催办");
    expect(digestText).toContain("12月7日 09:30");
    expect(digestText).not.toContain("等待发送");
    expect(findNodes(digestVisibleRoot, (item) => item.tag === "button" && collectText(item).includes("重新发送"))).toHaveLength(0);
    digestVisibleApp.unmount();

    // 2. 实时退回/待办发送失败（failed）渲染，点击重新发送变为 accepted 后继续保留结果反馈
    fetchDutySms.mockResolvedValueOnce({ attemptId: "a2", status: "failed", deliveryMode: "immediate", canRetry: true });
    retryDutySms.mockResolvedValueOnce({ attemptId: "a3", status: "accepted", canRetry: false });
    const failedRoot = makeNode("root");
    const failedApp = testRenderer.createApp(Panel, {
      domain: "expense-claim-approvals",
      businessId: "claim-1",
      expectedApprovalInstanceId: "inst-1",
      dutyKey: "4",
      label: "董事长/总经理待办短信",
      onlyOnError: true
    });
    failedApp.component("TButton", ButtonStub);
    failedApp.mount(failedRoot);
    await flush();
    expect(findNodes(failedRoot, (item) => item.tag === "section")).toHaveLength(1);
    expect(collectText(failedRoot)).toContain("发送失败");

    const retryButton = findNodes(failedRoot, (item) => item.tag === "button" && collectText(item).includes("重新发送"))[0];
    expect(retryButton).toBeDefined();
    (retryButton.props.onClick as () => void)();
    await flush();
    expect(retryDutySms).toHaveBeenCalledTimes(1);
    expect(findNodes(failedRoot, (item) => item.tag === "section")).toHaveLength(1);
    expect(collectText(failedRoot)).toContain("短信已发出，待对方接收确认");

    // 3. 手动刷新短信状态失败时保留原状态并给出友好提示，不静默隐藏面板
    fetchDutySms.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const refreshButton = findNodes(
      failedRoot,
      (item) => item.tag === "button" && collectText(item).includes("刷新短信状态")
    )[0];
    expect(refreshButton).toBeDefined();
    (refreshButton.props.onClick as () => void)();
    await flush();
    expect(findNodes(failedRoot, (item) => item.tag === "section")).toHaveLength(1);
    expect(collectText(failedRoot)).toContain("短信已发出，待对方接收确认");
    expect(collectText(failedRoot)).toContain("网络连接失败，请检查网络后重试。");
    failedApp.unmount();
  });

  it("手动短信催办：单人与多人均默认全选并展示职责，取消勾选后仅发送给保留对象；无短信时可复制提醒并展示反馈", async () => {
    const source = readSrc("components/ApprovalProgressPanel.vue");
    const { descriptor } = parse(source, { filename: "ApprovalProgressPanel.vue" });
    const script = compileScript(descriptor, { id: "ApprovalProgressPanel.vue", inlineTemplate: true });
    const compiled = ts.transpileModule(script.content, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    }).outputText;

    const singleFlow = {
      id: "inst-single",
      businessType: "payment",
      businessId: "pay-1",
      title: "付款审批",
      businessCode: "FK-001",
      projectName: "演示项目",
      applicant: { id: "u-init", name: "发起人" },
      status: "in_progress",
      createdAt: "2026-12-09T01:00:00Z",
      currentNodeIndex: 0,
      currentNodeName: "财务主管",
      nodes: [
        { name: "财务主管", mode: "或签", status: "处理中", participants: [{ id: "u-dir", name: "财务主管张" }], pending: [{ id: "u-dir", name: "财务主管张" }], legacyRoster: false }
      ],
      pendingRecipients: [{ id: "u-dir", name: "财务主管张" }],
      remindableRecipients: [{ id: "u-dir", name: "财务主管张" }],
      reminderToken: "a".repeat(64),
      canRemind: true,
      reminderUnavailableReason: null,
      nextRemindAt: null,
      history: [],
      reminders: [],
      viewerOnly: false,
      canHandle: false
    };

    const multiFlow = {
      ...singleFlow,
      id: "inst-multi",
      businessCode: "FK-002",
      currentNodeName: "董事长/总经理审批",
      nodes: [
        {
          name: "董事长/总经理审批",
          mode: "或签",
          status: "处理中",
          participants: [
            { id: "u-chair", name: "王董事长" },
            { id: "u-gm", name: "李总经理" }
          ],
          pending: [
            { id: "u-chair", name: "王董事长" },
            { id: "u-gm", name: "李总经理" }
          ],
          legacyRoster: false
        }
      ],
      pendingRecipients: [
        { id: "u-chair", name: "王董事长" },
        { id: "u-gm", name: "李总经理" }
      ],
      remindableRecipients: [
        { id: "u-chair", name: "王董事长" },
        { id: "u-gm", name: "李总经理" }
      ],
      reminderToken: "b".repeat(64)
    };

    const fetchApprovalProgress = vi.fn().mockImplementation(async (id: string) =>
      id === "inst-single" ? singleFlow : multiFlow
    );
    const remindApprovalBySms = vi.fn().mockImplementation(async (id: string) =>
      id === "inst-single" ? singleFlow : multiFlow
    );

    const exports = {} as { default: Vue.Component };
    new Function("require", "exports", compiled)((name: string) => {
      if (name === "vue") return Vue;
      if (name === "@jiangkong/shared-domain") return { ...sharedDomain, chinaDateTimeInput: () => "2026-12-09 09:00" };
      if (name === "../api/approval-progress.api") {
        return {
          ApprovalProgressApiError: class extends Error { status = 400; },
          fetchApprovalProgress,
          listApprovalProgress: vi.fn(),
          remindApprovalBySms
        };
      }
      if (name === "../auth/auth.store") return { useAuthStore: () => ({ user: { id: "u-init" } }) };
      if (name === "../lib/date-display") return dateDisplay;
      if (name === "@jiangkong/shared-domain") return sharedDomain;
      if (name === "./DutySmsStatusPanel.vue") return { default: defineComponent({ render: () => null }) };
      if (name === "./approval/ApprovalDocumentDownload.vue") return { default: defineComponent({ render: () => null }) };
      if (name === "./JgActionButton.vue") {
        return {
          default: defineComponent({
            name: "JgActionButton",
            props: ["disabled", "disabledReason", "loading", "theme", "variant"],
            emits: ["click"],
            setup(props, { slots, emit }) {
              return () =>
                h(
                  "JgActionButton",
                  {
                    disabled: props.disabled,
                    disabledReason: props.disabledReason,
                    loading: props.loading,
                    onClick: () => emit("click")
                  },
                  slots.default?.()
                );
            }
          })
        };
      }
      throw new Error(`Unexpected dependency: ${name}`);
    }, exports);

    const Panel = exports.default;
    const Stub = (name: string) => defineComponent({
      name,
      props: ["confirmBtn", "value", "options", "disabled", "loading", "theme", "variant", "placement", "message", "placeholder", "maxlength", "autosize"],
      emits: ["confirm", "change", "click"],
      setup(props, { slots, emit }) {
        return () => h(name, {
          ...props,
          onConfirm: () => emit("confirm"),
          onChange: (val: unknown) => emit("change", val),
          onClick: () => emit("click")
        }, [name === "TAlert" && props.message ? String(props.message) : null, slots.content?.(), slots.default?.()]);
      }
    });

    const mountPanel = async (instanceId: string) => {
      const root = makeNode("root");
      const app = testRenderer.createApp(Panel, { instanceId });
      for (const name of ["TButton", "TAlert", "TPopconfirm", "TCheckboxGroup", "TTag", "TTextarea"]) app.component(name, Stub(name));
      app.mount(root);
      await flush();
      return { root, app };
    };

    // 1. 单人待办：默认自动选中，直接可发送，且明确提示立即发送催办短信与 5 分钟冷却期
    const single = await mountPanel("inst-single");
    const singlePop = findNodes(single.root, (item) => item.tag === "TPopconfirm")[0];
    expect((singlePop.props.confirmBtn as { content: string; disabled: boolean })).toEqual({
      content: "立即发送短信",
      disabled: false
    });
    expect(collectText(singlePop)).toContain("将立即向财务主管张发送催办短信？");
    expect(collectText(singlePop)).toContain("短信催办冷却期为 5 分钟");
    single.app.unmount();

    // 2. 多人待办：默认不勾选（防误群发）、确认按钮禁用；勾选 1 人后仅发送给该人
    const multi = await mountPanel("inst-multi");
    const multiPop = findNodes(multi.root, (item) => item.tag === "TPopconfirm")[0];
    expect((multiPop.props.confirmBtn as { disabled: boolean }).disabled).toBe(true);
    expect(collectText(multiPop)).toContain("默认不勾选，避免误群发");

    const checkboxGroup = findNodes(multi.root, (item) => item.tag === "TCheckboxGroup")[0];
    expect(checkboxGroup.props.value).toEqual([]);
    expect(checkboxGroup.props.options).toEqual([
      { label: "王董事长（董事长/总经理审批）", value: "u-chair" },
      { label: "李总经理（董事长/总经理审批）", value: "u-gm" }
    ]);

    (checkboxGroup.props.onChange as (v: string[]) => void)(["u-chair"]);
    await flush();

    const updatedPop = findNodes(multi.root, (item) => item.tag === "TPopconfirm")[0];
    expect((updatedPop.props.confirmBtn as { disabled: boolean }).disabled).toBe(false);
    expect(collectText(updatedPop)).toContain("将立即向王董事长（董事长/总经理审批）发送催办短信？");

    (updatedPop.props.onConfirm as () => void)();
    await flush();

    expect(remindApprovalBySms).toHaveBeenCalledTimes(1);
    expect(remindApprovalBySms.mock.calls[0][0]).toBe("inst-multi");
    expect(remindApprovalBySms.mock.calls[0][2]).toBe("b".repeat(64));
    expect(remindApprovalBySms.mock.calls[0][3]).toEqual(["u-chair"]);
    expect(collectText(multi.root)).toContain("已发送催办短信给王董事长");
    multi.app.unmount();

    // 2a. 站内催办模式：明确 10 分钟冷却文案，且催办记录展示「催办记录」、渠道标签与留言
    fetchApprovalProgress.mockResolvedValueOnce({
      ...singleFlow,
      id: "inst-in-app",
      canRemind: true,
      canInAppRemind: true,
      remindChannel: "in_app",
      reminders: [
        {
          id: "rem-1",
          actor: { id: "u-init", name: "发起人" },
          createdAt: "2026-12-09T02:00:00Z",
          channel: "in_app",
          note: "请优先审批此单",
          recipients: [{ id: "u-dir", name: "财务主管张" }],
          results: [{ userId: "u-dir", status: "sent", message: "已发送站内催办提醒" }],
          pending: false
        }
      ]
    });
    const inApp = await mountPanel("inst-in-app");
    const inAppText = collectText(inApp.root);
    expect(inAppText).toContain("站内催办冷却期为 10 分钟");
    expect(inAppText).toContain("催办记录");
    expect(inAppText).not.toContain("短信催办记录");
    expect(inAppText).toContain("站内");
    expect(inAppText).toContain("留言：请优先审批此单");
    inApp.app.unmount();

    // 2b. 未启用短信服务时按钮保持可点击，支持附带留言并展示清晰反馈（不假装后端已发短信）
    fetchApprovalProgress.mockResolvedValueOnce({
      ...singleFlow,
      id: "inst-no-sms",
      canRemind: false,
      reminderUnavailableReason: "短信服务尚未启用"
    });
    const noSms = await mountPanel("inst-no-sms");
    const noSmsBtn = findNodes(noSms.root, (item) => item.tag === "JgActionButton")[0];
    expect(noSmsBtn?.props.disabled).toBe(false);
    expect(collectText(noSmsBtn)).toContain("催办提醒");
    const noteBox = findNodes(noSms.root, (item) => item.tag === "TTextarea")[0];
    expect(noteBox).toBeDefined();
    (noteBox.props.onChange as (v: string) => void)("项目急需推进");
    await flush();
    const noSmsPop = findNodes(noSms.root, (item) => item.tag === "TPopconfirm")[0];
    expect((noSmsPop.props.confirmBtn as { content: string; disabled: boolean }).content).toBe("复制催办提醒");
    (noSmsPop.props.onConfirm as () => void)();
    await flush();
    expect(collectText(noSms.root)).toContain("项目急需推进");
    noSms.app.unmount();

    // 3. 冷却中：显示原因、下次可催办时间及剩余秒数提示
    const cooldownTarget = new Date(Date.now() + 45_000).toISOString();
    fetchApprovalProgress.mockResolvedValueOnce({
      ...singleFlow,
      id: "inst-cooldown",
      canRemind: false,
      reminderUnavailableReason: "刚刚已催办，请稍后再试",
      nextRemindAt: cooldownTarget
    });
    const cooldown = await mountPanel("inst-cooldown");
    const cooldownText = collectText(cooldown.root);
    expect(cooldownText).toContain("刚刚已催办，请稍后再试");
    expect(cooldownText).toContain("下次可催办：");
    expect(cooldownText).toMatch(/约 \d+ 秒后/);
    const remindBtn = findNodes(cooldown.root, (item) => item.tag === "JgActionButton")[0];
    expect(remindBtn?.props.disabled).toBe(true);
    expect(String(remindBtn?.props.disabledReason ?? "")).toContain("刚刚已催办，请稍后再试");
    cooldown.app.unmount();
  });

  it("所有审批流（串行、单节点、并签、历史多轮）默认渲染为统一可视化流程图，且非付款流不硬编码「提交付款申请」", async () => {
    const source = readSrc("components/ApprovalProgressPanel.vue");
    const { descriptor } = parse(source, { filename: "ApprovalProgressPanel.vue" });
    const script = compileScript(descriptor, { id: "ApprovalProgressPanel.vue", inlineTemplate: true });
    const compiled = ts.transpileModule(script.content, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    }).outputText;

    const fetchApprovalProgress = vi.fn();
    const fetchRelatedApprovals = vi.fn();
    const remindApprovalBySms = vi.fn();

    const exports = {} as { default: Vue.Component };
    new Function("require", "exports", compiled)((name: string) => {
      if (name === "vue") return Vue;
      if (name === "../api/approval-progress.api") {
        return {
          ApprovalProgressApiError: class extends Error { status = 400; },
          fetchApprovalProgress,
          fetchRelatedApprovals,
          remindApprovalBySms
        };
      }
      if (name === "../auth/auth.store") return { useAuthStore: () => ({ user: { id: "u-init" } }) };
      if (name === "../lib/date-display") return dateDisplay;
      if (name === "@jiangkong/shared-domain") return sharedDomain;
      if (name === "./DutySmsStatusPanel.vue") return { default: defineComponent({ render: () => null }) };
      if (name === "./approval/ApprovalDocumentDownload.vue") return { default: defineComponent({ render: () => null }) };
      if (name === "./JgActionButton.vue") {
        return {
          default: defineComponent({
            name: "JgActionButton",
            props: ["disabled", "disabledReason", "loading", "theme", "variant"],
            setup(_props, { slots }) {
              return () => h("JgActionButton", {}, slots.default?.());
            }
          })
        };
      }
      throw new Error(`Unexpected dependency: ${name}`);
    }, exports);

    const Panel = exports.default;
    const Stub = (name: string) => defineComponent({
      name,
      props: ["confirmBtn", "value", "options", "disabled", "loading", "theme", "variant", "placement", "message"],
      setup(props, { slots }) {
        return () => h(name, props, [name === "TAlert" && props.message ? String(props.message) : null, slots.content?.(), slots.default?.()]);
      }
    });

    const mountWithProps = async (props: Record<string, unknown>) => {
      const root = makeNode("root");
      const app = testRenderer.createApp(Panel, props);
      for (const name of ["TButton", "TAlert", "TPopconfirm", "TCheckboxGroup", "TTag", "TTextarea"]) app.component(name, Stub(name));
      app.mount(root);
      await flush();
      return { root, app };
    };

    const baseFlow = {
      businessId: "biz-1",
      title: "表外合同审批",
      businessCode: "BW-2026-001",
      projectName: "星海项目",
      applicant: { id: "u-init", name: "林经办" },
      status: "in_progress",
      createdAt: "2026-12-10T01:00:00Z",
      currentNodeIndex: 1,
      currentNodeName: "财务主管审核",
      pendingRecipients: [{ id: "u-fin", name: "桂主管" }],
      remindableRecipients: [{ id: "u-fin", name: "桂主管" }],
      reminderToken: "c".repeat(64),
      canRemind: false,
      reminderUnavailableReason: null,
      nextRemindAt: null,
      history: [],
      reminders: [],
      viewerOnly: false,
      canHandle: false
    };

    // 1. 串行非付款流 + 历史退回轮次（未传 presentation 属性）
    fetchRelatedApprovals.mockResolvedValueOnce({
      items: [
        {
          ...baseFlow,
          id: "round-old",
          businessType: "external_contract_application",
          status: "returned_to_applicant",
          createdAt: "2026-12-09T01:00:00Z",
          currentNodeIndex: 0,
          currentNodeName: "流程已结束",
          pendingRecipients: [],
          nodes: [
            {
              name: "合同部主管审核",
              mode: "或签",
              status: "已驳回",
              participants: [{ id: "u-cd", name: "陈主管" }],
              pending: [],
              legacyRoster: false,
              rejection: {
                id: "rej-1",
                actor: { id: "u-cd", name: "陈主管" },
                role: "contract_director",
                action: "return_to_applicant",
                comment: "补充附件",
                actedAt: "2026-12-09T02:00:00Z"
              }
            }
          ]
        },
        {
          ...baseFlow,
          id: "round-new",
          businessType: "external_contract_application",
          nodes: [
            {
              name: "合同部主管审核",
              mode: "或签",
              status: "已通过",
              participants: [{ id: "u-cd", name: "陈主管" }],
              pending: [],
              legacyRoster: false,
              signatures: [{ id: "u-cd", name: "陈主管", role: "contract_director", signedAt: "2026-12-10T01:30:00Z" }]
            },
            {
              name: "财务主管审核",
              mode: "或签",
              status: "处理中",
              participants: [{ id: "u-fin", name: "桂主管" }],
              pending: [{ id: "u-fin", name: "桂主管" }],
              legacyRoster: false
            }
          ]
        }
      ],
      nextCursor: null
    });

    const serial = await mountWithProps({ businessType: "external_contract_application", businessId: "biz-1" });
    // 只展示当前最新一轮，隐藏历史退回轮次折叠与历史卡片
    const lists = findNodes(serial.root, (item) => item.tag === "ol");
    expect(lists).toHaveLength(1);
    for (const list of lists) {
      expect(String(list.props.class ?? "")).toContain("approval-progress__nodes--diagram");
      expect(list.props["aria-label"]).toBe("审批流程图");
    }
    const serialText = collectText(serial.root);
    expect(serialText).not.toContain("查看历史退回轮次");
    expect(serialText).toContain("提交申请");
    expect(serialText).not.toContain("提交付款申请");
    expect(serialText).toContain("当前办理");
    expect(serialText).not.toContain("1. 合同部主管审核");
    const activeNodes = findNodes(serial.root, (item) => item.tag === "li" && item.props["aria-current"] === "step");
    expect(activeNodes).toHaveLength(1);
    expect(collectText(activeNodes[0])).toContain("财务主管审核");
    serial.app.unmount();

    // 1b. 委托字段在节点参与者与审批记录中展示「受托代办 · 代 XXX 审批」徽章且保留原岗位，并格式化唯一精简「审批记录」
    fetchApprovalProgress.mockResolvedValueOnce({
      ...baseFlow,
      id: "inst-delegated",
      businessType: "payment_request",
      nodes: [
        {
          name: "财务主管审核",
          mode: "或签",
          status: "处理中",
          participants: [{ id: "u-sub", name: "周代办", delegatedByName: "桂主管" }],
          pending: [{ id: "u-sub", name: "周代办", delegatedByName: "桂主管" }],
          legacyRoster: false
        }
      ],
      history: [
        {
          id: "h-del-1",
          actor: { id: "u-sub", name: "周代办" },
          delegatorName: "桂主管",
          action: "同意",
          comment: "已复核",
          createdAt: "2026-12-10T02:00:00Z"
        },
        {
          id: "h-prev-2",
          actor: { id: "u-fin", name: "桂主管" },
          action: "return_to_previous",
          comment: "单价待核对",
          createdAt: "2026-12-10T02:05:00Z"
        },
        {
          id: "h-noise-3",
          actor: { id: "u-init", name: "林经办" },
          action: "remind",
          comment: "请尽快审批",
          createdAt: "2026-12-10T02:06:00Z"
        }
      ]
    });
    const delegated = await mountWithProps({ instanceId: "inst-delegated" });
    const delegatedText = collectText(delegated.root);
    expect(delegatedText).toContain("财务主管审核");
    expect(delegatedText).toContain("周代办");
    expect(delegatedText).toContain("受托代办 · 代 桂主管 审批");
    expect(delegatedText).toContain("审批记录");
    expect(delegatedText).toContain("2026-12-10 10:00:00");
    expect(delegatedText).toContain("审批通过");
    expect(delegatedText).toContain("退回上一节点");
    expect(delegatedText).not.toContain("请尽快审批");
    const recordComments = findNodes(
      delegated.root,
      (item) => item.tag === "p" && String(item.props.class ?? "").includes("approval-progress__record-comment")
    );
    expect(recordComments).toHaveLength(2);
    expect(String(recordComments[0]?.props.class ?? "")).toContain("jg-readable-prose");
    expect(String(recordComments[1]?.props.class ?? "")).toContain("approval-progress__record-comment--rejected");
    expect(source).toContain("approval-progress__record-head");
    expect(source).toContain("approval-progress__record-actor");
    expect(source).toContain("approval-progress__record-time");
    expect(source).not.toContain("padding: 20px 24px;");
    expect(source).not.toContain("font-size: 15px;");
    expect(source).not.toContain("font-weight: 600;");
    delegated.app.unmount();

    // 2. 付款单（payment_request）串行流展示「提交付款申请」，且兼容传入 presentation="diagram"
    fetchApprovalProgress.mockResolvedValueOnce({
      ...baseFlow,
      id: "inst-pay",
      businessType: "payment_request",
      nodes: [
        {
          name: "董事长/总经理审批",
          mode: "或签",
          status: "处理中",
          participants: [{ id: "u-gm", name: "李总" }],
          pending: [{ id: "u-gm", name: "李总" }],
          legacyRoster: false
        }
      ]
    });
    const payment = await mountWithProps({ instanceId: "inst-pay", presentation: "diagram" });
    const payText = collectText(payment.root);
    expect(payText).toContain("提交付款申请");
    expect(payText).toContain("董事长/总经理审批");
    payment.app.unmount();

    // 3. 并签流（parallelCompletion）保留并签进度条与「待审批」状态胶囊
    fetchApprovalProgress.mockResolvedValueOnce({
      ...baseFlow,
      id: "inst-parallel",
      businessType: "external_contract_application",
      parallelCompletion: { completed: 1, total: 2 },
      nodes: [
        {
          name: "合同部主管审核",
          mode: "或签",
          status: "已通过",
          participants: [{ id: "u-cd", name: "陈主管" }],
          pending: [],
          legacyRoster: false,
          signatures: [{ id: "u-cd", name: "陈主管", role: "contract_director", signedAt: "2026-12-10T01:30:00Z" }]
        },
        {
          name: "董事长/总经理审批",
          mode: "或签",
          status: "处理中",
          participants: [{ id: "u-gm", name: "李总" }],
          pending: [{ id: "u-gm", name: "李总" }],
          legacyRoster: false
        }
      ]
    });
    const parallel = await mountWithProps({ instanceId: "inst-parallel" });
    const parallelList = findNodes(parallel.root, (item) => item.tag === "ol")[0];
    expect(String(parallelList.props.class ?? "")).toContain("approval-progress__nodes--diagram");
    expect(String(parallelList.props.class ?? "")).toContain("approval-progress__nodes--parallel");
    const parallelText = collectText(parallel.root);
    expect(parallelText).toContain("并签审批");
    expect(parallelText).toContain("1 / 2 已通过");
    expect(parallelText).toContain("待审批");
    expect(parallelText).toContain("等待 1 项职责");
    // UTC 01:30 -> Asia/Shanghai 09:30 (not raw UTC 01:30)
    expect(parallelText).toContain("09:30");
    expect(parallelText).not.toContain("01:30");
    parallel.app.unmount();

    // 4. 代办场景（flow.applicantName 非空且与 flow.applicant.name 不同）：在并签与串行发起节点同时展示实际报销人与代办经办人
    fetchApprovalProgress.mockResolvedValueOnce({
      ...baseFlow,
      id: "inst-expense-proxy-parallel",
      businessType: "expense_claim",
      title: "费用报销审批",
      businessCode: "BX-20261215-006",
      applicant: { id: "u-lu", name: "路雪娟" },
      applicantName: "丁文锦",
      handlerName: "路雪娟",
      parallelCompletion: { completed: 1, total: 2 },
      nodes: [
        {
          name: "财务主管审批",
          mode: "或签",
          status: "已通过",
          participants: [{ id: "u-fin", name: "桂主管" }],
          pending: [],
          legacyRoster: false,
          signatures: [{ id: "u-fin", name: "桂主管", role: "finance_director", signedAt: "2026-12-10T01:30:00Z" }]
        }
      ]
    });
    const proxyParallel = await mountWithProps({ instanceId: "inst-expense-proxy-parallel" });
    expect(collectText(proxyParallel.root)).toContain("丁文锦（路雪娟代办）");
    proxyParallel.app.unmount();

    fetchApprovalProgress.mockResolvedValueOnce({
      ...baseFlow,
      id: "inst-expense-proxy-serial",
      businessType: "expense_claim",
      title: "费用报销审批",
      businessCode: "BX-20261215-007",
      applicant: { id: "u-lu", name: "路雪娟" },
      applicantName: "丁文锦",
      nodes: [
        {
          name: "财务主管审批",
          mode: "或签",
          status: "处理中",
          participants: [{ id: "u-fin", name: "桂主管" }],
          pending: [{ id: "u-fin", name: "桂主管" }],
          legacyRoster: false
        }
      ]
    });
    const proxySerial = await mountWithProps({ instanceId: "inst-expense-proxy-serial" });
    expect(collectText(proxySerial.root)).toContain("丁文锦（路雪娟代办）发起");
    expect(collectText(proxySerial.root)).toContain("丁文锦（路雪娟代办）");
    proxySerial.app.unmount();

    // 本人提交（applicantName === applicant.name）不重复显示「代办」
    fetchApprovalProgress.mockResolvedValueOnce({
      ...baseFlow,
      id: "inst-expense-self",
      businessType: "expense_claim",
      title: "费用报销审批",
      businessCode: "BX-20261215-008",
      applicant: { id: "u-ding", name: "丁文锦" },
      applicantName: "丁文锦",
      handlerName: "丁文锦",
      parallelCompletion: { completed: 0, total: 1 },
      nodes: [
        {
          name: "财务主管审批",
          mode: "或签",
          status: "处理中",
          participants: [{ id: "u-fin", name: "桂主管" }],
          pending: [{ id: "u-fin", name: "桂主管" }],
          legacyRoster: false
        }
      ]
    });
    const selfParallel = await mountWithProps({ instanceId: "inst-expense-self" });
    expect(collectText(selfParallel.root)).toContain("丁文锦");
    expect(collectText(selfParallel.root)).not.toContain("代办");
    selfParallel.app.unmount();

    // 5. fallbackToViewable：默认开启（无需显式传参），非参与者查询为空时自动回退只读 viewable 视图
    fetchRelatedApprovals
      .mockResolvedValueOnce({ items: [], nextCursor: null })
      .mockResolvedValueOnce({
        items: [
          {
            ...baseFlow,
            id: "inst-viewer-only",
            businessType: "settlement",
            businessId: "s-1",
            viewerOnly: true,
            nodes: [
              {
                name: "合同部主管审核",
                mode: "或签",
                status: "处理中",
                participants: [{ id: "u-cd", name: "陈主管" }],
                pending: [{ id: "u-cd", name: "陈主管" }],
                legacyRoster: false
              }
            ]
          }
        ],
        nextCursor: null
      });
    const viewerFallback = await mountWithProps({
      businessType: "settlement",
      businessId: "s-1"
    });
    expect(fetchRelatedApprovals).toHaveBeenCalledWith(
      expect.objectContaining({ businessType: "settlement", businessId: "s-1", view: "participant" })
    );
    expect(fetchRelatedApprovals).toHaveBeenCalledWith(
      expect.objectContaining({ businessType: "settlement", businessId: "s-1", view: "viewable" })
    );
    expect(collectText(viewerFallback.root)).toContain("你当前只有查看权");
    expect(collectText(viewerFallback.root)).toContain("合同部主管审核");
    viewerFallback.app.unmount();

    // 6. instanceId 分支 404 降级：当 participant 视图返回 404 且默认 fallbackToViewable=true 时，自动重试 viewable 视图
    const notFoundErr = Object.assign(new Error("审批流程不存在或无权查看"), { status: 404 });
    fetchApprovalProgress
      .mockRejectedValueOnce(notFoundErr)
      .mockResolvedValueOnce({
        ...baseFlow,
        id: "inst-plan-viewable",
        businessType: "project_fund_plan",
        businessId: "plan-1",
        viewerOnly: true,
        nodes: [
          {
            name: "财务主管审批",
            mode: "或签",
            status: "处理中",
            participants: [{ id: "u-fin", name: "桂主管" }],
            pending: [{ id: "u-fin", name: "桂主管" }],
            legacyRoster: false
          }
        ]
      });
    const instanceFallback = await mountWithProps({ instanceId: "inst-plan-viewable" });
    expect(fetchApprovalProgress).toHaveBeenCalledWith("inst-plan-viewable", "participant");
    expect(fetchApprovalProgress).toHaveBeenCalledWith("inst-plan-viewable", "viewable");
    const fallbackText = collectText(instanceFallback.root);
    expect(fallbackText).toContain("你当前只有查看权");
    expect(fallbackText).toContain("财务主管审批");
    expect(fallbackText).not.toContain("审批流程不存在或无权查看");
    instanceFallback.app.unmount();

    // 7. instanceId 分支 403 降级：participant 视图返回 403 时同样自动降级 viewable 视图
    const forbiddenErr = Object.assign(new Error("无权以参与者身份查看"), { status: 403 });
    fetchApprovalProgress
      .mockRejectedValueOnce(forbiddenErr)
      .mockResolvedValueOnce({
        ...baseFlow,
        id: "inst-plan-403-viewable",
        businessType: "project_fund_plan",
        businessId: "plan-2",
        viewerOnly: true,
        nodes: [
          {
            name: "财务主管审批",
            mode: "或签",
            status: "处理中",
            participants: [{ id: "u-fin", name: "桂主管" }],
            pending: [{ id: "u-fin", name: "桂主管" }],
            legacyRoster: false
          }
        ]
      });
    const instanceForbiddenFallback = await mountWithProps({ instanceId: "inst-plan-403-viewable" });
    expect(fetchApprovalProgress).toHaveBeenCalledWith("inst-plan-403-viewable", "participant");
    expect(fetchApprovalProgress).toHaveBeenCalledWith("inst-plan-403-viewable", "viewable");
    expect(collectText(instanceForbiddenFallback.root)).toContain("你当前只有查看权");
    instanceForbiddenFallback.app.unmount();

    // 8. instanceId 分支 500 错误绝不吞掉，不降级 viewable 且直接展示错误告警
    fetchApprovalProgress.mockClear();
    const serverErr = Object.assign(new Error("审批服务内部异常"), { status: 500 });
    fetchApprovalProgress.mockRejectedValueOnce(serverErr);
    const instanceServerErr = await mountWithProps({ instanceId: "inst-plan-500" });
    expect(fetchApprovalProgress).toHaveBeenCalledTimes(1);
    expect(fetchApprovalProgress).toHaveBeenCalledWith("inst-plan-500", "participant");
    const errorAlerts = findNodes(instanceServerErr.root, (item) => item.tag === "TAlert" && item.props.theme === "error");
    expect(errorAlerts).toHaveLength(1);
    expect(collectText(errorAlerts[0])).toContain("审批服务内部异常");
    instanceServerErr.app.unmount();

    // 9. 即使后端节点返回 legacyRoster=true，前端也不展示误导性旧技术文案
    fetchApprovalProgress.mockResolvedValueOnce({
      ...baseFlow,
      id: "inst-legacy-roster",
      nodes: [
        {
          name: "财务主管审批",
          mode: "或签",
          status: "处理中",
          participants: [{ id: "u-fin", name: "桂主管" }],
          pending: [{ id: "u-fin", name: "桂主管" }],
          legacyRoster: true
        }
      ]
    });
    const legacyRosterMount = await mountWithProps({ instanceId: "inst-legacy-roster" });
    const legacyText = collectText(legacyRosterMount.root);
    expect(legacyText).toContain("财务主管审批");
    expect(legacyText).toContain("桂主管");
    expect(legacyText).not.toContain("此历史节点未保存人员名单");
    expect(legacyText).not.toContain("以上为当前岗位人员");
    legacyRosterMount.app.unmount();

    // 10. 已结束串行流程不显示「当前：」前缀，未知英文审批动作兜底「流程处理」，非法时间不显示 Invalid Date
    fetchApprovalProgress.mockResolvedValueOnce({
      ...baseFlow,
      id: "inst-finished-serial",
      status: "approved",
      currentNodeName: "审批已通过",
      createdAt: "not-a-valid-date",
      pendingRecipients: [],
      history: [
        {
          id: "h-transfer",
          action: "transfer_approval",
          actor: { id: "u-1", name: "张经理" },
          comment: "转交复核",
          createdAt: "invalid-date"
        },
        {
          id: "h-unknown",
          action: "CUSTOM_SYSTEM_STEP",
          actor: { id: "u-2", name: "李主管" },
          comment: null,
          createdAt: "2026-12-20T08:00:00.000Z"
        }
      ],
      nodes: [
        {
          name: "财务主管审批",
          mode: "或签",
          status: "已通过",
          participants: [{ id: "u-fin", name: "桂主管" }],
          pending: [],
          signatures: [{ id: "u-fin", name: "桂主管", signedAt: "bad-time" }],
          legacyRoster: false
        }
      ]
    });
    const finishedMount = await mountWithProps({ instanceId: "inst-finished-serial" });
    const finishedText = collectText(finishedMount.root);
    expect(finishedText).toContain("审批已通过");
    expect(finishedText).not.toContain("当前：审批已通过");
    expect(finishedText).toContain("转办审批");
    expect(finishedText).toContain("流程处理");
    expect(finishedText).not.toContain("CUSTOM_SYSTEM_STEP");
    expect(finishedText).not.toContain("Invalid Date");
    finishedMount.app.unmount();

    // 11. 节点时间显示跨日与跨年日期（不再只显示 HH:mm 丢失日期信息）
    const nowRef = new Date("2026-12-26T04:00:00.000Z"); // Beijing 2026-12-26 12:00
    expect(dateDisplay.formatBeijingNodeTimestamp("2026-12-25T16:15:00.000Z", { now: nowRef })).toBe("今天 00:15");
    expect(dateDisplay.formatBeijingNodeTimestamp("2026-12-26T01:30:00.000Z", { now: nowRef })).toBe("今天 09:30");
    expect(dateDisplay.formatBeijingNodeTimestamp("2026-12-20T01:30:00.000Z", { now: nowRef })).toBe("12-20 09:30");
    expect(dateDisplay.formatBeijingNodeTimestamp("2025-12-31T15:45:00.000Z", { now: nowRef })).toBe("2025-12-31 23:45");
    expect(dateDisplay.formatBeijingNodeTimestamp("2025-12-31T16:10:00.000Z", { now: nowRef })).toBe("01-01 00:10");
    expect(dateDisplay.formatBeijingNodeTimestamp("invalid-time", { now: nowRef })).toBe("—");

    vi.useFakeTimers();
    try {
      vi.setSystemTime(nowRef);
      fetchApprovalProgress.mockResolvedValueOnce({
        ...baseFlow,
        id: "inst-cross-day-year",
        createdAt: "2025-12-31T02:15:00.000Z", // Beijing 2025-12-31 10:15 (cross-year)
        nodes: [
          {
            name: "合同部主管审核",
            mode: "或签",
            status: "已通过",
            participants: [{ id: "u-cd", name: "陈主管" }],
            pending: [],
            legacyRoster: false,
            signatures: [{ id: "u-cd", name: "陈主管", role: "contract_director", signedAt: "2026-12-23T01:45:00.000Z" }] // Beijing 12-23 09:45 (cross-day)
          },
          {
            name: "财务主管审核",
            mode: "或签",
            status: "已通过",
            participants: [{ id: "u-fin", name: "桂主管" }],
            pending: [],
            legacyRoster: false,
            signatures: [{ id: "u-fin", name: "桂主管", role: "finance_director", signedAt: "2026-12-26T00:05:00.000Z" }] // Beijing 今天 08:05 (same-day)
          }
        ]
      });
      const datedMount = await mountWithProps({ instanceId: "inst-cross-day-year" });
      const datedText = collectText(datedMount.root);
      expect(datedText).toContain("2025-12-31 10:15");
      expect(datedText).toContain("12-23 09:45");
      expect(datedText).toContain("今天 08:05");
      datedMount.app.unmount();
    } finally {
      vi.useRealTimers();
    }

    // 12. 短信催办日志（action === "催办"）不泄漏到精简审批记录区
    fetchApprovalProgress.mockResolvedValueOnce({
      ...baseFlow,
      id: "inst-filter-remind-action",
      history: [
        {
          id: "h-approve-1",
          action: "同意",
          actor: { id: "u-pm", name: "王经理" },
          comment: "同意推进",
          createdAt: "2026-12-26T00:05:00.000Z"
        },
        {
          id: "h-remind-1",
          action: "催办",
          actor: { id: "u-applicant", name: "张经办" },
          comment: "请尽快审批",
          createdAt: "2026-12-26T00:10:00.000Z"
        }
      ]
    });
    const remindFilteredMount = await mountWithProps({ instanceId: "inst-filter-remind-action" });
    const coreLogItems = findNodes(remindFilteredMount.root, (item) =>
      String(item.props.class ?? "").includes("approval-progress__record-item")
    );
    expect(coreLogItems).toHaveLength(1);
    expect(collectText(coreLogItems[0])).toContain("王经理");
    expect(collectText(coreLogItems[0])).not.toContain("张经办");
    remindFilteredMount.app.unmount();

    // 13. 即将到我（myQueueStage === "upcoming_me"）：顶部展示排队提醒横幅，并在未来节点卡加虚线品牌框与「将由你审批」徽章
    expect(source).toContain("border-style: dashed;");
    expect(source).toContain("approval-progress__node--upcoming-me");
    expect(source).toContain("approval-progress__upcoming-badge");
    fetchApprovalProgress.mockResolvedValueOnce({
      ...baseFlow,
      id: "inst-upcoming-me",
      currentNodeIndex: 0,
      currentNodeName: "项目经理审批",
      totalNodeCount: 3,
      myQueueStage: "upcoming_me",
      myUpcomingNodeIndex: 2,
      myUpcomingNodeName: "董事长/总经理审批",
      nodesAheadCount: 2,
      canRemind: true,
      remindChannel: "in_app",
      pendingRecipients: [{ id: "u-pm", name: "王项目经理" }],
      remindableRecipients: [{ id: "u-pm", name: "王项目经理" }],
      nodes: [
        {
          name: "项目经理审批",
          mode: "或签",
          status: "处理中",
          participants: [{ id: "u-pm", name: "王项目经理" }],
          pending: [{ id: "u-pm", name: "王项目经理" }],
          legacyRoster: false
        },
        {
          name: "财务主管审批",
          mode: "或签",
          status: "未审批",
          participants: [{ id: "u-fin", name: "桂主管" }],
          pending: [],
          legacyRoster: false
        },
        {
          name: "董事长/总经理审批",
          mode: "或签",
          status: "未审批",
          participants: [{ id: "u-init", name: "王董" }],
          pending: [],
          legacyRoster: false
        }
      ]
    });
    const upcomingMount = await mountWithProps({ instanceId: "inst-upcoming-me" });
    const upcomingBanner = findNodes(
      upcomingMount.root,
      (item) => item.props["data-testid"] === "approval-progress-upcoming-banner"
    );
    expect(upcomingBanner).toHaveLength(1);
    const upcomingBannerText = collectText(upcomingBanner[0]!);
    expect(upcomingBannerText).toContain("第 1/3 棒");
    expect(upcomingBannerText).toContain("王项目经理");
    expect(upcomingBannerText).toContain("前方还差 2 棒轮到你审批（董事长/总经理审批）");
    expect(upcomingBannerText).toContain("轮到前暂不可审批");
    expect(upcomingBannerText).toContain("催办");

    const highlightedNodes = findNodes(
      upcomingMount.root,
      (item) => item.tag === "li" && item.props["data-upcoming-me"] === "true"
    );
    expect(highlightedNodes).toHaveLength(1);
    expect(String(highlightedNodes[0]!.props.class ?? "")).toContain("approval-progress__node--upcoming-me");
    expect(collectText(highlightedNodes[0]!)).toContain("董事长/总经理审批");
    expect(collectText(highlightedNodes[0]!)).toContain("将由你审批");
    upcomingMount.app.unmount();

    // 14. viewerOnly + canRemind=true（如高管查看在途单）：展示催办按钮，确认催办前以 view="viewable" 刷新能力
    fetchApprovalProgress.mockClear();
    remindApprovalBySms.mockClear();
    const viewerRemindableFlow = {
      ...baseFlow,
      id: "inst-exec-viewer",
      viewerOnly: true,
      canRemind: true,
      remindChannel: "in_app" as const,
      pendingRecipients: [{ id: "u-fin", name: "桂主管" }],
      remindableRecipients: [{ id: "u-fin", name: "桂主管" }],
      nodes: [
        {
          name: "财务主管审核",
          mode: "或签",
          status: "处理中",
          participants: [{ id: "u-fin", name: "桂主管" }],
          pending: [{ id: "u-fin", name: "桂主管" }],
          legacyRoster: false
        }
      ]
    };
    fetchApprovalProgress.mockResolvedValue(viewerRemindableFlow);
    remindApprovalBySms.mockResolvedValueOnce({
      ...viewerRemindableFlow,
      canRemind: false,
      reminderUnavailableReason: "张总刚刚已催办，请稍后再试"
    });
    const execViewerRoot = makeNode("root");
    const execViewerApp = testRenderer.createApp(Panel, { instanceId: "inst-exec-viewer", viewer: true });
    const InteractiveStub = (name: string) => defineComponent({
      name,
      props: ["confirmBtn", "value", "options", "disabled", "loading", "theme", "variant", "placement", "message", "visible"],
      emits: ["confirm", "change", "click", "visible-change"],
      setup(props, { slots, emit }) {
        return () => h(name, {
          ...props,
          onConfirm: () => emit("confirm"),
          onChange: (val: unknown) => emit("change", val),
          onClick: () => emit("click")
        }, [name === "TAlert" && props.message ? String(props.message) : null, slots.content?.(), slots.default?.()]);
      }
    });
    for (const name of ["TButton", "TAlert", "TPopconfirm", "TCheckboxGroup", "TTag", "TTextarea"]) {
      execViewerApp.component(name, InteractiveStub(name));
    }
    execViewerApp.mount(execViewerRoot);
    await flush();
    expect(collectText(execViewerRoot)).toContain("你当前仅有查看与催办权限，无法办理审批。");
    const execPop = findNodes(execViewerRoot, (item) => item.tag === "TPopconfirm")[0];
    expect(execPop).toBeDefined();
    expect((execPop.props.confirmBtn as { disabled: boolean }).disabled).toBe(false);
    (execPop.props.onConfirm as () => void)();
    await flush();
    expect(fetchApprovalProgress).toHaveBeenCalledWith("inst-exec-viewer", "viewable");
    expect(remindApprovalBySms).toHaveBeenCalledTimes(1);
    execViewerApp.unmount();

    // 15. viewerOnly + canRemind=false（纯查看者如会计）：绝不展示催办按钮
    fetchApprovalProgress.mockResolvedValueOnce({
      ...viewerRemindableFlow,
      id: "inst-pure-viewer",
      viewerOnly: true,
      canRemind: false
    });
    const pureViewer = await mountWithProps({ instanceId: "inst-pure-viewer", viewer: true });
    expect(findNodes(pureViewer.root, (item) => item.tag === "TPopconfirm")).toHaveLength(0);
    expect(collectText(pureViewer.root)).toContain("你当前只有查看权。");
    pureViewer.app.unmount();

    // 16. P2-3：历史并签系统待办短信发送日志不进入精简「审批记录」，仅保留真实人工审批决策
    fetchApprovalProgress.mockResolvedValueOnce({
      ...baseFlow,
      id: "inst-filter-system-sms-logs",
      history: [
        {
          id: "h-submit",
          action: "发起申请",
          actor: { id: "u-init", name: "林经办" },
          comment: "提交零采申请",
          createdAt: "2026-12-26T00:00:00.000Z"
        },
        {
          id: "h-sms-accepted",
          action: "已提交审批通知",
          actor: { id: "system", name: "系统" },
          comment: "财务主管审批 · 桂主管",
          createdAt: "2026-12-26T00:01:00.000Z"
        },
        {
          id: "h-sms-failed",
          action: "审批通知发送失败",
          actor: { id: "system", name: "系统" },
          comment: "合同主管审批 · 陈主管",
          createdAt: "2026-12-26T00:02:00.000Z"
        },
        {
          id: "h-sms-unknown",
          action: "审批通知结果待核对",
          actor: { id: "system", name: "系统" },
          comment: "董事长审批 · 王董",
          createdAt: "2026-12-26T00:03:00.000Z"
        },
        {
          id: "h-sms-cancelled",
          action: "审批通知已取消",
          actor: { id: "system", name: "系统" },
          comment: "副总经理审批 · 李副总",
          createdAt: "2026-12-26T00:04:00.000Z"
        },
        {
          id: "h-sms-generic",
          action: "审批通知",
          actor: { id: "system", name: "系统" },
          comment: "默认通知记录",
          createdAt: "2026-12-26T00:04:30.000Z"
        },
        {
          id: "h-approve",
          action: "同意",
          actor: { id: "u-fin", name: "桂主管" },
          comment: "核对无误，同意",
          createdAt: "2026-12-26T00:05:00.000Z"
        }
      ]
    });
    const systemLogsFiltered = await mountWithProps({ instanceId: "inst-filter-system-sms-logs" });
    const filteredRecordItems = findNodes(systemLogsFiltered.root, (item) =>
      String(item.props.class ?? "").includes("approval-progress__record-item")
    );
    expect(filteredRecordItems).toHaveLength(2);
    const filteredRecordsText = filteredRecordItems.map(collectText).join(" | ");
    expect(filteredRecordsText).toContain("林经办");
    expect(filteredRecordsText).toContain("桂主管");
    expect(filteredRecordsText).toContain("核对无误，同意");
    expect(filteredRecordsText).not.toContain("已提交审批通知");
    expect(filteredRecordsText).not.toContain("审批通知发送失败");
    expect(filteredRecordsText).not.toContain("审批通知结果待核对");
    expect(filteredRecordsText).not.toContain("审批通知已取消");
    expect(filteredRecordsText).not.toContain("默认通知记录");
    systemLogsFiltered.app.unmount();
  });
});
