import { readFileSync } from "node:fs";
import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ProjectOperatingOverviewPage from "./ProjectOperatingOverviewPage.vue";

const runtime = vi.hoisted(() => ({
  fetchProjects: vi.fn(),
  fetchProjectOperatingOverview: vi.fn(),
  fetchProjectParticipatingCompanies: vi.fn(),
  fetchProjectUpstreamFundReferenceOptions: vi.fn(),
  fetchProjectUpstreamFundFacts: vi.fn(),
  fetchCostAttributions: vi.fn(),
  fetchProjectUpstreamFundRecordCapability: vi.fn(),
  fetchProjectUpstreamFundConfirmationCapability: vi.fn(),
  fetchProjectCreateCapability: vi.fn(),
  fetchProjectUpdateCapability: vi.fn(),
  fetchBusinessEntryDefinition: vi.fn(),
  routerReplace: vi.fn(),
  routerPush: vi.fn(),
  route: {
    path: "/项目经营",
    hash: "",
    query: {} as Record<string, string>
  },
  authUser: {
    id: "user-1",
    roleKeys: ["contract_director"],
    globalRoleKeys: [],
    projectMemberships: [{ projectId: "project-2", roleKeys: ["contract_director"] }]
  }
}));

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    onMounted: () => undefined,
    onBeforeUnmount: () => undefined,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  return {
    ...original,
    useRoute: () => runtime.route,
    useRouter: () => ({
      replace: runtime.routerReplace,
      push: runtime.routerPush
    })
  };
});

vi.mock("../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: runtime.authUser
  })
}));

vi.mock("../../lib/page-title", () => ({
  usePageTitle: () => undefined,
  buildRecordPageTitle: ({ fallback }: { fallback: string }) => fallback
}));

vi.mock("../../lib/unsaved-changes-guard", () => ({
  useUnsavedChangesGuard: () => ({
    requestClose: vi.fn().mockResolvedValue(true),
    markSubmitted: vi.fn(),
    resetSubmitted: vi.fn()
  })
}));

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchProjects: runtime.fetchProjects,
    fetchProjectOperatingOverview: runtime.fetchProjectOperatingOverview,
    fetchProjectParticipatingCompanies: runtime.fetchProjectParticipatingCompanies,
    fetchProjectUpstreamFundReferenceOptions: runtime.fetchProjectUpstreamFundReferenceOptions,
    fetchProjectUpstreamFundFacts: runtime.fetchProjectUpstreamFundFacts,
    fetchCostAttributions: runtime.fetchCostAttributions,
    fetchProjectUpstreamFundRecordCapability: runtime.fetchProjectUpstreamFundRecordCapability,
    fetchProjectUpstreamFundConfirmationCapability: runtime.fetchProjectUpstreamFundConfirmationCapability,
    fetchProjectCreateCapability: runtime.fetchProjectCreateCapability,
    fetchProjectUpdateCapability: runtime.fetchProjectUpdateCapability
  };
});

vi.mock("../../api/business-entry.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/business-entry.api")>();
  return {
    ...original,
    fetchBusinessEntryDefinition: runtime.fetchBusinessEntryDefinition
  };
});

runtime.route = reactive(runtime.route);

function setupOverviewPage() {
  const scope = effectScope();
  const state = scope.run(() => {
    const setup = ProjectOperatingOverviewPage.setup as (
      props: Record<string, never>,
      ctx: { expose: () => void; attrs: Record<string, never>; slots: Record<string, never>; emit: () => void }
    ) => Record<string, unknown>;
    return setup({}, { expose: () => undefined, attrs: {}, slots: {}, emit: () => undefined });
  }) as Record<string, { value: unknown } | ((...args: unknown[]) => unknown)>;
  return { scope, state };
}

describe("ProjectOperatingOverviewPage ?tab=affiliate-business deep-link", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(runtime.route.query)) {
      delete runtime.route.query[key];
    }
    runtime.fetchProjects.mockResolvedValue([
      { id: "project-1", code: "PRJ-01", name: "一期项目" },
      { id: "project-2", code: "PRJ-02", name: "二期项目" }
    ]);
    runtime.fetchProjectOperatingOverview.mockResolvedValue(null);
    runtime.fetchProjectParticipatingCompanies.mockResolvedValue([]);
    runtime.fetchProjectUpstreamFundReferenceOptions.mockResolvedValue(null);
    runtime.fetchProjectUpstreamFundFacts.mockResolvedValue({ facts: [], nextCursor: null });
    runtime.fetchCostAttributions.mockResolvedValue(null);
    runtime.fetchProjectUpstreamFundRecordCapability.mockResolvedValue({ availableActions: [] });
    runtime.fetchProjectUpstreamFundConfirmationCapability.mockResolvedValue({ availableActions: [] });
    runtime.fetchProjectCreateCapability.mockResolvedValue({ availableActions: [] });
    runtime.fetchProjectUpdateCapability.mockResolvedValue({ availableActions: [] });
    runtime.fetchBusinessEntryDefinition.mockResolvedValue(null);
  });

  it("selects projectId, activates affiliate-business tab, and populates visitedTabs immediately on initial deep-link", async () => {
    runtime.route.query.projectId = "project-2";
    runtime.route.query.tab = "affiliate-business";

    const { scope, state } = setupOverviewPage();

    try {
      const activeTab = state.activeTab as { value: string };
      const visitedTabs = state.visitedTabs as { value: Set<string> };
      const selectedProjectId = state.selectedProjectId as { value: string };
      const loadProjects = state.loadProjects as () => Promise<void>;

      // Before async load finishes, initial tab & visitedTabs already honor ?tab=affiliate-business.
      expect(activeTab.value).toBe("affiliate-business");
      expect(visitedTabs.value.has("affiliate-business")).toBe(true);

      await loadProjects();
      await nextTick();

      expect(selectedProjectId.value).toBe("project-2");
      expect(activeTab.value).toBe("affiliate-business");
      expect(visitedTabs.value.has("affiliate-business")).toBe(true);
    } finally {
      scope.stop();
    }
  });

  it("switches to affiliate-business and adds it to visitedTabs when route query changes while already on the page", async () => {
    runtime.route.query.projectId = "project-1";

    const { scope, state } = setupOverviewPage();

    try {
      const activeTab = state.activeTab as { value: string };
      const visitedTabs = state.visitedTabs as { value: Set<string> };
      const selectedProjectId = state.selectedProjectId as { value: string };
      const loadProjects = state.loadProjects as () => Promise<void>;

      await loadProjects();
      expect(selectedProjectId.value).toBe("project-1");
      expect(activeTab.value).toBe("overview");

      runtime.route.query.projectId = "project-2";
      runtime.route.query.tab = "affiliate-business";
      await nextTick();
      await vi.waitFor(() => {
        expect(selectedProjectId.value).toBe("project-2");
      });

      expect(activeTab.value).toBe("affiliate-business");
      expect(visitedTabs.value.has("affiliate-business")).toBe(true);
    } finally {
      scope.stop();
    }
  });

  it("keeps <t-tabs> and <AffiliateBusinessLedgerPanel> mountable as soon as selectedProjectId and affiliate-business tab are active", () => {
    const source = readFileSync(
      new URL("./ProjectOperatingOverviewPage.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain("(activeTab === 'affiliate-business' || activeTab === 'relationship-ledger') && Boolean(selectedProjectId)");
    expect(source).toContain('value="affiliate-business"');
    expect(source).toContain("visitedTabs.has('affiliate-business')");
    expect(source).toContain("<AffiliateBusinessLedgerPanel");
  });

  it("moves ContractRelationshipLedger into its own tab and wires clickable KPI drill-downs with canonical ?projectId=", async () => {
    runtime.route.query.project = "project-2";
    runtime.route.query.ledgerSection = "inside";

    const { scope, state } = setupOverviewPage();
    try {
      const activeTab = state.activeTab as { value: string };
      const visitedTabs = state.visitedTabs as { value: Set<string> };
      const selectedProjectId = state.selectedProjectId as { value: string };
      const loadProjects = state.loadProjects as () => Promise<void>;

      expect(activeTab.value).toBe("relationship-ledger");
      expect(visitedTabs.value.has("relationship-ledger")).toBe(true);

      await loadProjects();
      await nextTick();
      expect(selectedProjectId.value).toBe("project-2");
    } finally {
      scope.stop();
    }

    const source = readFileSync(
      new URL("./ProjectOperatingOverviewPage.vue", import.meta.url),
      "utf8"
    );
    const tabsCloseIndex = source.indexOf("</t-tabs>");
    const relationshipLedgerIndex = source.indexOf("<ContractRelationshipLedger");
    expect(relationshipLedgerIndex).toBeGreaterThan(-1);
    expect(tabsCloseIndex).toBeGreaterThan(relationshipLedgerIndex);
    expect(source).toContain('value="relationship-ledger"');
    expect(source).toContain('label="签约关系对账"');
    expect(source).toContain("visitedTabs.has('relationship-ledger')");
    const metricStripSource = readFileSync(
      new URL("../../components/JgMetricStrip.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain("<JgMetricStrip");
    expect(source).toContain(':items="cockpitHeroKpis"');
    expect(metricStripSource).toContain("jg-metric-strip__cell--interactive");
    expect(metricStripSource).toContain("<RouterLink");
    expect(source).toContain("path: '/结算台账', query: { projectId: selectedProjectId }");
    expect(source).not.toContain("path: '/结算工作台', query: { project: selectedProjectId }");
  });

  it("routes ?quickAction=outside to affiliate-business and maps upward_settlement to subTab='settlement' without losing subTab", async () => {
    runtime.route.query.projectId = "project-2";
    runtime.route.query.tab = "contracts";
    runtime.route.query.quickAction = "outside";

    const { scope, state } = setupOverviewPage();
    try {
      const activeTab = state.activeTab as { value: string };
      const visitedTabs = state.visitedTabs as { value: Set<string> };
      const loadProjects = state.loadProjects as () => Promise<void>;
      const openAffiliateBusinessTab = state.openAffiliateBusinessTab as (
        target: "outside" | "upward" | "upward_settlement"
      ) => void;

      expect(activeTab.value).toBe("affiliate-business");
      await loadProjects();
      await nextTick();
      expect(activeTab.value).toBe("affiliate-business");
      expect(visitedTabs.value.has("affiliate-business")).toBe(true);

      // Switching from relationship-ledger via upward_settlement writes canonical subTab='settlement' in one replace without quickAction
      activeTab.value = "relationship-ledger";
      await nextTick();
      runtime.routerReplace.mockClear();

      openAffiliateBusinessTab("upward_settlement");
      await nextTick();
      expect(activeTab.value).toBe("affiliate-business");
      expect(runtime.routerReplace).toHaveBeenCalledTimes(1);
      expect(runtime.routerReplace).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({
            projectId: "project-2",
            tab: "affiliate-business",
            subTab: "settlement"
          })
        })
      );
      expect(
        (runtime.routerReplace.mock.calls[0]?.[0] as { query: Record<string, unknown> }).query
          .quickAction
      ).toBeUndefined();

      // Calling openAffiliateBusinessTab('outside') resets subTab back to 'contract'
      runtime.routerReplace.mockClear();
      openAffiliateBusinessTab("outside");
      await nextTick();
      expect(runtime.routerReplace).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({
            tab: "affiliate-business",
            subTab: "contract"
          })
        })
      );
    } finally {
      scope.stop();
    }
  });
});
