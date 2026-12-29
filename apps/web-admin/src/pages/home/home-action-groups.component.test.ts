import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { WorkItemsReadModel } from "../../api/core-flow-read.api";
import HomeHandlingFocusStrip from "./HomeHandlingFocusStrip.vue";
import {
  buildHomeActionGroupChips,
  toHomeActionGroups,
  toHomeWorkItemRows,
  toWorkItemQueues
} from "./home.config";

function registerStubs(app: ReturnType<typeof createSSRApp>) {
  app.component(
    "TButton",
    defineComponent({
      props: ["theme", "variant", "size"],
      setup(_, { slots, attrs }) {
        return () => h("button", { type: "button", ...attrs }, slots.default?.());
      }
    })
  );
  app.component(
    "TLink",
    defineComponent({
      props: ["href"],
      setup(props, { slots, attrs }) {
        return () => h("a", { href: String(props.href ?? ""), ...attrs }, slots.default?.());
      }
    })
  );
  app.component(
    "TTag",
    defineComponent({
      setup(_, { slots, attrs }) {
        return () => h("span", attrs, slots.default?.());
      }
    })
  );
}

describe("HomeHandlingFocusStrip SSR rendering & supplement action-group projections", () => {
  const contractUploadItem = {
    id: "contract-v2-archive:v-004",
    type: "archive" as const,
    actionGroup: "supplement" as const,
    businessType: "contract_version",
    title: "草海西片区配套工程合同",
    projectName: "草海西片区项目",
    businessCode: "CHYB-2026-其-004",
    amountText: "¥500,000.00",
    currentNode: "上传双方签章原件",
    stayedText: "1 天",
    nextAction: "上传双方签章PDF后提交合同部主管确认",
    targetPath: "/合同管理/CHYB-2026-其-004",
    tone: "primary" as const
  };

  const takeoverItem = {
    id: "takeover:tk-1",
    type: "contract_takeover" as const,
    actionGroup: "supplement" as const,
    businessType: "contract_takeover",
    title: "老项目历史合同",
    projectName: "老项目",
    businessCode: "LS-001",
    amountText: "¥120,000.00",
    currentNode: "待补充资料",
    stayedText: "2 天",
    nextAction: "继续补录",
    targetPath: "/历史合同接管?takeoverId=tk-1",
    tone: "warning" as const
  };

  it("projects mixed supplement group as home-filter mode (never /历史合同接管) and builds quick filter chips", () => {
    const workItems: WorkItemsReadModel = {
      generatedAt: "2026-12-29T08:00:00.000Z",
      visibleProjectCount: 2,
      queues: { pending: [contractUploadItem, takeoverItem], blocked: [], started: [], drafts: [] },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [] },
      groups: [
        {
          key: "supplement",
          title: "待补资料",
          description: "缺资料、缺上传或待补录的事项。",
          count: 2,
          targetPath: "/历史合同接管",
          items: [contractUploadItem, takeoverItem]
        }
      ]
    };

    const groups = toHomeActionGroups(workItems);
    expect(groups[0]).toMatchObject({
      key: "supplement",
      actionMode: "filter",
      targetPath: "",
      signedUploadCount: 1
    });
    expect(groups[0]?.items[0]?.businessTypeLabel).toBe("合同待传双签件");

    const pendingRows = toHomeWorkItemRows(toWorkItemQueues(workItems)).filter(
      (row) => row.queueId === "pending"
    );
    expect(buildHomeActionGroupChips(workItems, pendingRows)).toEqual([
      { key: "", label: "全部", count: 2 },
      { key: "supplement", label: "待补资料", count: 2 }
    ]);
  });

  it("resolves single contract upload supplement group directly to contract detail path", () => {
    const workItems: WorkItemsReadModel = {
      generatedAt: "2026-12-29T08:00:00.000Z",
      visibleProjectCount: 1,
      queues: { pending: [contractUploadItem], blocked: [], started: [], drafts: [] },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [] },
      groups: [
        {
          key: "supplement",
          title: "待补资料",
          description: "缺资料、缺上传或待补录的事项。",
          count: 1,
          targetPath: "/历史合同接管",
          items: [contractUploadItem]
        }
      ]
    };

    expect(toHomeActionGroups(workItems)[0]).toMatchObject({
      key: "supplement",
      actionMode: "route",
      targetPath: "/合同管理/CHYB-2026-其-004",
      signedUploadCount: 1
    });
  });

  it("renders HomeHandlingFocusStrip with direct upload CTA and signed-upload filter chip", async () => {
    const app = createSSRApp(HomeHandlingFocusStrip, {
      handlingCount: 1,
      signedUploadCount: 1,
      singleSignedUploadTargetPath: "/合同管理/CHYB-2026-其-004",
      isMobile: false,
      activeStatusFilter: "",
      activeGroupFilter: "",
      chips: []
    });
    registerStubs(app);
    const html = await renderToString(app);

    expect(html).toContain("待我办理 1 项");
    expect(html).toContain("待上传双签件 1 份");
    expect(html).toContain("去上传双签件");
    expect(html).toContain("仅看待上传双签件（1）");
    expect(html).toContain('href="/合同管理/CHYB-2026-其-004"');
  });
});
