import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as errorMessage from "../api/error-message";
import type { MultiDutySmsNotice } from "../api/multi-duty-sms.api";
import * as dutySmsStatus from "./duty-sms-status";
import {
  APPROVAL_SUBMIT_SMS_DIGEST_HINT,
  canRetryDutySms,
  DUTY_SMS_DIGEST_SCHEDULED_TEXT,
  formatDutySmsNextDigestAt,
  formatDutySmsStatusText,
  isDutySmsAbnormal,
  isDutySmsDigestScheduled
} from "./duty-sms-status";

const srcRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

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

function compileMultiDutySmsPanel(api: {
  fetchMultiDutySms: (...args: unknown[]) => Promise<{ notices: MultiDutySmsNotice[]; configured?: boolean }>;
  retryMultiDutySms: (...args: unknown[]) => Promise<MultiDutySmsNotice>;
}): Vue.Component {
  const source = fs.readFileSync(path.join(srcRoot, "components/MultiDutySmsStatusPanel.vue"), "utf8");
  const { descriptor } = parse(source, { filename: "MultiDutySmsStatusPanel.vue" });
  const script = compileScript(descriptor, { id: "MultiDutySmsStatusPanel.vue", inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)((name: string) => {
    if (name === "vue") return Vue;
    if (name === "../api/multi-duty-sms.api") return api;
    if (name === "../api/error-message") return errorMessage;
    if (name === "../lib/duty-sms-status") return dutySmsStatus;
    throw new Error(`Unexpected dependency: ${name}`);
  }, exports);
  return exports.default;
}

describe("Issue #716：待办短信定时汇总状态工具与 MultiDutySmsStatusPanel 适配", () => {
  it("准确区分定时汇总状态、即时排队与真实失败，并按北京时间格式化下次汇总时间", () => {
    expect(APPROVAL_SUBMIT_SMS_DIGEST_HINT).toBe(
      "系统将在工作日 09:30 / 14:30 汇总短信提醒审批人；如紧急请点击【短信催办】"
    );

    const digestQueued = {
      status: "queued" as const,
      deliveryMode: "digest" as const,
      nextDigestAt: "2026-12-07T01:30:00.000Z",
      canRetry: false
    };
    expect(isDutySmsDigestScheduled(digestQueued)).toBe(true);
    expect(isDutySmsAbnormal(digestQueued)).toBe(false);
    expect(canRetryDutySms(digestQueued)).toBe(false);
    expect(formatDutySmsNextDigestAt("2026-12-07T01:30:00.000Z")).toBe("12月7日 09:30");
    expect(formatDutySmsNextDigestAt("2026-12-07T06:30:00.000Z")).toBe("12月7日 14:30");
    expect(formatDutySmsStatusText(digestQueued)).toBe(
      `${DUTY_SMS_DIGEST_SCHEDULED_TEXT}（下一次汇总：12月7日 09:30）`
    );

    const scheduledStatus = { status: "scheduled" as const, canRetry: true };
    expect(isDutySmsDigestScheduled(scheduledStatus)).toBe(true);
    expect(isDutySmsAbnormal(scheduledStatus)).toBe(false);
    expect(canRetryDutySms(scheduledStatus)).toBe(false);
    expect(formatDutySmsStatusText(scheduledStatus)).toBe(DUTY_SMS_DIGEST_SCHEDULED_TEXT);

    const immediateQueued = { status: "queued" as const, deliveryMode: "immediate" as const, canRetry: false };
    expect(isDutySmsDigestScheduled(immediateQueued)).toBe(false);
    expect(isDutySmsAbnormal(immediateQueued)).toBe(false);
    expect(formatDutySmsStatusText(immediateQueued)).toBe("等待发送");

    const immediateFailed = { status: "failed" as const, deliveryMode: "immediate" as const, canRetry: true };
    expect(isDutySmsDigestScheduled(immediateFailed)).toBe(false);
    expect(isDutySmsAbnormal(immediateFailed)).toBe(true);
    expect(canRetryDutySms(immediateFailed)).toBe(true);
    expect(formatDutySmsStatusText(immediateFailed)).toBe("发送失败");

    const failedNoRetry = { status: "failed" as const, canRetry: false };
    expect(canRetryDutySms(failedNoRetry)).toBe(false);
  });

  it("MultiDutySmsStatusPanel 对定时汇总展示清晰中文且无重试按钮，对实时退回失败保留重新发送", async () => {
    const fetchMultiDutySms = vi.fn();
    const retryMultiDutySms = vi.fn();
    const Panel = compileMultiDutySmsPanel({ fetchMultiDutySms, retryMultiDutySms });
    const ButtonStub = defineComponent({
      name: "TButton",
      props: { disabled: Boolean, loading: Boolean },
      emits: ["click"],
      setup(_props, { slots, emit }) {
        return () => h("button", { onClick: () => emit("click") }, slots.default?.());
      }
    });

    fetchMultiDutySms.mockResolvedValueOnce({
      configured: true,
      notices: [
        {
          attemptId: "digest-1",
          dutyName: "财务复核",
          status: "queued",
          deliveryMode: "digest",
          nextDigestAt: "2026-12-07T06:30:00.000Z",
          canRetry: false
        },
        {
          attemptId: "reject-fail-1",
          dutyName: "退回修改通知",
          status: "failed",
          deliveryMode: "immediate",
          canRetry: true
        }
      ]
    });

    const root = makeNode("root");
    const app = testRenderer.createApp(Panel, { domain: "contracts", businessId: "v-1" });
    app.component("TButton", ButtonStub);
    app.mount(root);
    await flush();

    const items = findNodes(root, (item) => item.tag === "li");
    expect(items).toHaveLength(2);

    const digestText = collectText(items[0]);
    expect(digestText).toContain("财务复核");
    expect(digestText).toContain("已加入工作日 09:30 / 14:30 定时汇总提醒，急件可点短信催办");
    expect(digestText).toContain("12月7日 14:30");
    expect(digestText).not.toContain("等待发送");
    expect(findNodes(items[0], (item) => item.tag === "button" && collectText(item).includes("重新发送"))).toHaveLength(0);

    const failedText = collectText(items[1]);
    expect(failedText).toContain("退回修改通知");
    expect(failedText).toContain("发送失败");
    const retryButtons = findNodes(items[1], (item) => item.tag === "button" && collectText(item).includes("重新发送"));
    expect(retryButtons).toHaveLength(1);

    retryMultiDutySms.mockResolvedValueOnce({
      attemptId: "reject-retry-1",
      dutyName: "退回修改通知",
      status: "accepted",
      deliveryMode: "immediate",
      canRetry: false
    });
    (retryButtons[0].props.onClick as () => void)();
    await flush();
    expect(retryMultiDutySms).toHaveBeenCalledWith("contracts", "v-1", "reject-fail-1");
    expect(collectText(root)).toContain("短信已发出，待对方接收确认");
    app.unmount();

    // onlyOnError 模式下，仅含定时汇总记录时完全静默不渲染
    fetchMultiDutySms.mockResolvedValueOnce({
      configured: true,
      notices: [
        {
          attemptId: "digest-only",
          dutyName: "合同部主管审批",
          status: "queued",
          deliveryMode: "digest",
          nextDigestAt: "2026-12-07T01:30:00.000Z",
          canRetry: false
        }
      ]
    });
    const silentRoot = makeNode("root");
    const silentApp = testRenderer.createApp(Panel, { domain: "contracts", businessId: "v-2", onlyOnError: true });
    silentApp.component("TButton", ButtonStub);
    silentApp.mount(silentRoot);
    await flush();
    expect(findNodes(silentRoot, (item) => item.tag === "section")).toHaveLength(0);
    silentApp.unmount();
  });

  it("提交审批表单与非审批待办边界：不新增紧急立即发短信勾选框，提示文案清晰引导定时汇总与手动催办", () => {
    const simpleSubmitStep = fs.readFileSync(
      path.join(srcRoot, "pages/contracts/workbench/SimpleContractStep3Submit.vue"),
      "utf8"
    );
    expect(simpleSubmitStep).toContain("工作日 09:30 / 14:30 汇总短信提醒审批人");
    expect(simpleSubmitStep).toContain("【短信催办】");
    expect(simpleSubmitStep).not.toContain("紧急立即发短信");

    const simpleWorkbench = fs.readFileSync(
      path.join(srcRoot, "pages/contracts/workbench/use-simple-contract-workbench.ts"),
      "utf8"
    );
    expect(simpleWorkbench).toContain("APPROVAL_SUBMIT_SMS_DIGEST_HINT");
    expect(simpleWorkbench).not.toContain("系统将向审批人发送短信提醒");
  });
});
