import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { UpwardRemittanceCompanyContext } from "../../api/fund-account.api";
import type { FundReceiptOpeningTreatment } from "../../api/fund-account-advance.api";
import type { ProjectOwnerContractsListResponse } from "../../api/project-owner-contract.api";
import { useFundAccountOpeningTreatment } from "../../lib/use-fund-account-opening-treatment";
import * as fileUploadPolicyConfig from "../../components/file-upload-policy.config";

const srcRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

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

const testRenderer = createRenderer<TestNode, TestNode>({
  createElement: makeNode,
  createText: (text) => makeNode("text", text),
  createComment: (text) => makeNode("comment", text),
  insert: (child, parent, anchor) => {
    if (child.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
    }
    child.parent = parent;
    if (anchor) {
      const idx = parent.children.indexOf(anchor);
      if (idx !== -1) {
        parent.children.splice(idx, 0, child);
        return;
      }
    }
    parent.children.push(child);
  },
  remove: (child) => {
    if (child?.parent) {
      child.parent.children = child.parent.children.filter((item) => item !== child);
      child.parent = null;
    }
  },
  setText: (target, text) => {
    target.text = text;
  },
  setElementText: (target, text) => {
    target.text = text;
    target.children = [];
  },
  parentNode: (target) => target?.parent ?? null,
  nextSibling: (target) => {
    if (!target?.parent) return null;
    const siblings = target.parent.children;
    const idx = siblings.indexOf(target);
    return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1]! : null;
  },
  patchProp: (target, key, _old, value) => {
    target.props[key] = value;
  }
});

function collectText(node: TestNode): string {
  return [node.text, ...node.children.map(collectText)].filter(Boolean).join(" ");
}

function findNodes(node: TestNode, predicate: (item: TestNode) => boolean): TestNode[] {
  const hits = predicate(node) ? [node] : [];
  for (const child of node.children) {
    hits.push(...findNodes(child, predicate));
  }
  return hits;
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function registerStubs(app: ReturnType<typeof testRenderer.createApp>) {
  const passthrough = (name: string) =>
    defineComponent({
      name,
      props: [
        "modelValue",
        "value",
        "label",
        "visible",
        "header",
        "title",
        "subtitle",
        "theme",
        "variant",
        "size",
        "message",
        "options",
        "disabled",
        "readonly",
        "data",
        "columns",
        "loading",
        "placeholder",
        "type",
        "to"
      ],
      emits: ["update:modelValue", "update:visible", "click", "close", "confirm", "change"],
      setup(props, { slots, emit }) {
        return () =>
          h(
            name,
            {
              ...props,
              onClick: () => emit("click"),
              onClose: () => emit("close"),
              onConfirm: () => emit("confirm"),
              "onUpdate:modelValue": (value: unknown) => emit("update:modelValue", value),
              "onUpdate:visible": (value: unknown) => emit("update:visible", value)
            },
            [
              props.title ? h("span", {}, String(props.title)) : null,
              props.subtitle ? h("span", {}, String(props.subtitle)) : null,
              props.message ? h("span", {}, String(props.message)) : null,
              props.label ? h("span", {}, String(props.label)) : null,
              props.header ? h("span", {}, String(props.header)) : null,
              ...(name === "TTable" && Array.isArray(props.columns)
                ? (props.columns as Array<{ title?: string }>).map((col) =>
                    h("th", {}, String(col.title ?? ""))
                  )
                : []),
              ...(name === "TTable" && Array.isArray(props.data)
                ? (props.data as Array<Record<string, unknown>>).map((row) =>
                    h("tr", { "data-row-id": row.id ?? row.contractKey }, [
                      slots.contractorParty?.({ row }),
                      slots.contract?.({ row }),
                      slots.effectiveAmount?.({ row }),
                      slots.status?.({ row })
                    ])
                  )
                : []),
              name === "JgFullscreenActionPage" && props.visible === false ? null : slots.default?.(),
              slots.footer?.()
            ]
          );
      }
    });

  for (const name of [
    "TAlert",
    "TButton",
    "TCard",
    "TCheckbox",
    "TDatePicker",
    "TDialog",
    "TDropdown",
    "TInput",
    "TLink",
    "TLoading",
    "TPagination",
    "TRadio",
    "TRadioButton",
    "TRadioGroup",
    "TSelect",
    "TSpace",
    "TTable",
    "TTag",
    "TTextarea",
    "TUpload"
  ]) {
    app.component(name, passthrough(name));
  }
}

function compileTsModule(relativePath: string, resolver: (specifier: string) => unknown): unknown {
  const source = fs.readFileSync(path.join(srcRoot, relativePath), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports: Record<string, unknown> = {};
  new Function("require", "exports", compiled)(resolver, exports);
  return exports;
}

function compileSfc(relativePath: string, resolver: (specifier: string) => unknown): Vue.Component {
  const source = fs.readFileSync(path.join(srcRoot, relativePath), "utf8");
  const { descriptor } = parse(source, { filename: path.basename(relativePath) });
  const script = compileScript(descriptor, {
    id: path.basename(relativePath),
    inlineTemplate: true
  });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)(resolver, exports);
  return exports.default;
}

function makeContext(
  overrides: Partial<UpwardRemittanceCompanyContext> = {}
): UpwardRemittanceCompanyContext {
  return {
    companyEntityId: "co-gc",
    companyName: "云南自营总包有限公司",
    companyActive: true,
    accountId: "acc-gc",
    scopeKey: "company:co-gc",
    hasOpening: true,
    currentRegistrationId: "reg-gc",
    asOfDate: "2026-08-10",
    balanceKnown: true,
    balanceYuan: "50000.0000",
    pendingReview: false,
    occurredOn: "2026-08-15",
    canRegisterPostOpening: true,
    canRegisterHistorical: true,
    allowedTreatments: ["post_opening_add", "included_in_opening"],
    recommendedTreatment: "post_opening_add",
    blockedReason: null,
    ...overrides
  };
}

describe("self-operated general contractor project UX components", () => {
  it("useUpwardRemittanceFundLinkage and UpwardRemittanceFundLinkagePanel use owner-direct wording and show projected available balance", async () => {
    const fetchMock = vi.fn();
    const { useUpwardRemittanceFundLinkage } = compileTsModule(
      "pages/projects/components/useUpwardRemittanceFundLinkage.ts",
      (name) => {
        if (name === "vue") return Vue;
        if (name === "../../../api/error-message") {
          return { formatUnknownApiError: (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback) };
        }
        if (name === "../../../api/fund-account.api") {
          return { fetchUpwardRemittanceCompanyContext: fetchMock };
        }
        if (name === "../../../lib/use-fund-account-opening-treatment") {
          return { useFundAccountOpeningTreatment };
        }
        throw new Error(`Unexpected dependency: ${name}`);
      }
    ) as {
      useUpwardRemittanceFundLinkage: (opts: {
        companyEntityId: Vue.Ref<string>;
        occurredAt: Vue.Ref<string>;
        openingTreatment: Vue.Ref<FundReceiptOpeningTreatment>;
        active: Vue.Ref<boolean>;
        canFetchContext: Vue.Ref<boolean>;
        mode: Vue.Ref<"affiliate_remittance" | "owner_direct">;
      }) => {
        companyContext: Vue.Ref<UpwardRemittanceCompanyContext | null>;
        blockingReason: Vue.Ref<string>;
        canSubmit: Vue.Ref<boolean>;
        openingPolicy: ReturnType<typeof useFundAccountOpeningTreatment>;
      };
    };

    const companyEntityId = ref("co-gc");
    const occurredAt = ref("2026-08-05");
    const openingTreatment = ref<FundReceiptOpeningTreatment>("post_opening_add");
    const active = ref(true);
    const canFetchContext = ref(true);
    const mode = ref<"affiliate_remittance" | "owner_direct">("owner_direct");

    // Date before asOfDate -> post_opening_add disabled reason uses 业主直接工程款 (no 施工企业)
    fetchMock.mockResolvedValueOnce(
      makeContext({
        occurredOn: "2026-08-05",
        allowedTreatments: ["included_in_opening"],
        recommendedTreatment: "included_in_opening"
      })
    );

    const Harness = defineComponent({
      setup() {
        return {
          linkage: useUpwardRemittanceFundLinkage({
            companyEntityId,
            occurredAt,
            openingTreatment,
            active,
            canFetchContext,
            mode
          })
        };
      },
      render: () => h("div")
    });
    const root = makeNode("root");
    const app = testRenderer.createApp(Harness);
    const vm = app.mount(root) as unknown as {
      linkage: ReturnType<typeof useUpwardRemittanceFundLinkage>;
    };
    await flush();

    expect(openingTreatment.value).toBe("included_in_opening");
    expect(vm.linkage.openingPolicy.postOpeningDisabledReason.value).toContain("业主直接工程款");
    expect(vm.linkage.openingPolicy.postOpeningDisabledReason.value).not.toContain("施工企业");

    // Missing opening -> uses 我方总包收款公司 wording
    fetchMock.mockResolvedValueOnce(
      makeContext({
        hasOpening: false,
        asOfDate: null,
        balanceKnown: false,
        balanceYuan: null,
        allowedTreatments: [],
        recommendedTreatment: null,
        blockedReason: null
      })
    );
    occurredAt.value = "2026-08-15";
    await flush();
    expect(vm.linkage.blockingReason.value).toContain("我方总包收款公司");
    expect(vm.linkage.blockingReason.value).not.toContain("施工企业转我方");
    app.unmount();

    // Render UpwardRemittanceFundLinkagePanel in owner_direct mode with incomingAmountYuan
    const Panel = compileSfc(
      "pages/projects/components/UpwardRemittanceFundLinkagePanel.vue",
      (name) => {
        if (name === "vue") return Vue;
        if (name === "../../../components/JgBusinessRecordLink.vue") {
          return {
            default: defineComponent({
              props: ["to", "label"],
              setup(props) {
                return () => h("JgBusinessRecordLink", { to: props.to }, props.label);
              }
            })
          };
        }
        throw new Error(`Unexpected dependency: ${name}`);
      }
    );
    const panelRoot = makeNode("root");
    const panelApp = testRenderer.createApp(
      defineComponent({
        render: () =>
          h(Panel, {
            companyEntityId: "co-gc",
            loading: false,
            loadError: "",
            context: makeContext({ balanceYuan: "50000.0000" }),
            openingTreatment: "post_opening_add",
            openingTreatmentOptions: [],
            postOpeningDisabledReason: null,
            includedInOpeningDisabledReason: null,
            sameDayReminder: null,
            datePolicyError: null,
            evidenceReference: "",
            receiptMode: "owner_direct",
            incomingAmountYuan: "12000.50",
            showPassword: false
          })
      })
    );
    registerStubs(panelApp);
    panelApp.mount(panelRoot);
    await flush();

    const text = collectText(panelRoot);
    expect(text).toContain("我方总包收款账户：");
    expect(text).toContain("云南自营总包有限公司");
    expect(text).toContain("入账后预计可用余额：");
    expect(text).toContain("¥62,000.50");
    expect(text).not.toContain("施工企业转我方");
    panelApp.unmount();
  });

  it("OwnerContractPanel enables recording and displays 我方总包公司（乙方） for self-operated projects while keeping external projects unchanged", async () => {
    const fetchOwnerContractsMock = vi.fn<() => Promise<ProjectOwnerContractsListResponse>>();

    const OwnerContractPanel = compileSfc(
      "pages/projects/components/OwnerContractPanel.vue",
      (name) => {
        if (name === "vue") return Vue;
        if (name === "../../../api/project-owner-contract.api") {
          return {
            fetchProjectOwnerContracts: fetchOwnerContractsMock,
            fetchProjectOwnerContractDetail: vi.fn(),
            uploadProjectOwnerContractFile: vi.fn(),
            recordProjectOwnerContract: vi.fn(),
            confirmProjectOwnerContract: vi.fn(),
            returnProjectOwnerContract: vi.fn(),
            withdrawProjectOwnerContract: vi.fn(),
            updateProjectOwnerContractDraft: vi.fn(),
            resubmitProjectOwnerContract: vi.fn(),
            abandonProjectOwnerContract: vi.fn(),
            voidProjectOwnerContract: vi.fn(),
            recordProjectOwnerContractSupplement: vi.fn(),
            confirmProjectOwnerContractSupplement: vi.fn(),
            returnProjectOwnerContractSupplement: vi.fn(),
            withdrawProjectOwnerContractSupplement: vi.fn(),
            updateProjectOwnerContractSupplementDraft: vi.fn(),
            resubmitProjectOwnerContractSupplement: vi.fn(),
            abandonProjectOwnerContractSupplement: vi.fn(),
            voidProjectOwnerContractSupplement: vi.fn()
          };
        }
        if (name === "../../../api/private-file.api") {
          return {
            downloadPrivateFileByTicket: vi.fn(),
            getPrivateFileDownloadTicketCapability: vi.fn()
          };
        }
        if (name === "../../../api/error-message") {
          return { formatUnknownApiError: (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback) };
        }
        if (name === "../../../lib/money") {
          return {
            centsTextToInputYuanText: (v: string) => (Number(v) / 100).toFixed(2),
            centsTextToYuanText: (v: string) => (Number(v) / 100).toFixed(2),
            yuanTextToCentsText: (v: string) => String(Math.round(Number(v) * 100))
          };
        }
        if (name === "../../../lib/date-display") {
          return {
            formatBeijingDate: (v: string) => v.slice(0, 10),
            todayBeijingDate: () => "2026-12-16"
          };
        }
        if (name === "../../../lib/contract-pricing-mode") {
          return {
            CONTRACT_PRICING_MODE_OPTIONS: [{ label: "固定总价", value: "固定总价" }],
            pricingModeToAmountNature: () => "fixed"
          };
        }
        if (name === "../../../lib/use-unsaved-changes-guard") {
          return {
            useUnsavedChangesGuard: () => ({ requestClose: vi.fn().mockResolvedValue(true) })
          };
        }
        if (name === "../../../components/JgFullscreenActionPage.vue") {
          return {
            default: defineComponent({
              props: ["visible", "title", "subtitle"],
              setup(props, { slots }) {
                return () =>
                  props.visible
                    ? h("JgFullscreenActionPage", { title: props.title, subtitle: props.subtitle }, [
                        h("span", {}, String(props.subtitle ?? "")),
                        slots.default?.()
                      ])
                    : null;
              }
            })
          };
        }
        if (name === "../../../components/JgInlineFileGallery.vue") {
          return { default: defineComponent({ render: () => h("JgInlineFileGallery") }) };
        }
        if (name === "../../../components/SensitiveActionDialog.vue") {
          return { default: defineComponent({ render: () => h("SensitiveActionDialog") }) };
        }
        if (name === "../../../components/ApprovalWithdrawDialog.vue") {
          return { default: defineComponent({ render: () => h("ApprovalWithdrawDialog") }) };
        }
        if (name === "../../../components/JgMoneyInput.vue") {
          return {
            default: defineComponent({
              props: ["modelValue", "unit", "placeholder", "disabled"],
              emits: ["update:modelValue"],
              setup(props) {
                return () => h("JgMoneyInput", { modelValue: props.modelValue, unit: props.unit });
              }
            })
          };
        }
        if (name === "../../../components/JgMobileRecordCard.vue") {
          return {
            default: defineComponent({
              props: ["title", "subtitle", "statusLabel", "facts"],
              setup(_, { slots }) {
                return () => h("JgMobileRecordCard", {}, slots.actions?.());
              }
            })
          };
        }
        if (name === "../../../components/JgStatusTag.vue") {
          return {
            default: defineComponent({
              props: ["label", "tone", "size", "dot"],
              setup(props) {
                return () => h("JgStatusTag", { label: props.label }, props.label ?? "");
              }
            })
          };
        }
        if (name === "../../../components/JgFileUploader.vue") {
          return {
            default: defineComponent({
              render: () => h("JgFileUploader")
            })
          };
        }
        if (name === "../../../lib/unlinked-file-cleanup") {
          return { discardUnlinkedPrivateFileWithCapability: async () => null };
        }
        if (name === "../../../lib/deep-link-focus") {
          return { scrollDeepLinkTargetIntoView: () => false };
        }
        if (name === "../../../composables/useCompactViewport") {
          return { useCompactViewport: () => ref(false) };
        }
        if (name === "../../../stores/reactive-store") {
          return { getActiveStoreRegistry: () => null };
        }
        if (name === "../../../components/file-upload-policy.config") {
          return fileUploadPolicyConfig;
        }
        if (name === "../../../auth/auth.store") {
          return { useAuthStore: () => ({ user: null }) };
        }
        throw new Error(`Unexpected dependency in OwnerContractPanel: ${name}`);
      }
    );

    // 1. Self-operated project (constructionEnterprise === null, generalContractorCompany present)
    fetchOwnerContractsMock.mockResolvedValueOnce({
      project: {
        id: "proj-self",
        name: "自营示范项目",
        code: "PRJ-S1",
        isActive: true,
        contractingMode: "self_operated"
      },
      contractingMode: "self_operated",
      constructionEnterprise: null,
      generalContractorCompany: {
        companyEntityId: "co-gc",
        companyEntityVersionId: "co-gc-v1",
        name: "云南自营总包有限公司",
        creditCode: "91530000MA00000001",
        unifiedSocialCreditCode: "91530000MA00000001"
      },
      availableActions: ["record_owner_contract"],
      canSelfConfirm: true,
      summary: {
        totalCount: 1,
        effectiveCount: 1,
        pendingConfirmCount: 0,
        effectiveFixedTotalCents: "500000000",
        hasUncappedEffective: false
      },
      contracts: [
        {
          id: "oc-1",
          projectId: "proj-self",
          ownerName: "昆明建设业主集团",
          contractName: "自营项目总包合同",
          contractCode: "YZ-SELF-001",
          signedAt: "2026-06-01T00:00:00.000Z",
          amountNature: "fixed",
          amountCents: "500000000",
          estimatedAmountCents: null,
          supplementDeltaCents: "0",
          effectiveAmountCents: "500000000",
          taxRateBps: 900,
          pricingMethod: "固定总价",
          paymentTermsSummary: "按月进度支付",
          retentionSummary: "质保金3%",
          affiliateAssignmentId: null,
          affiliateBusinessPartyVersionId: null,
          affiliateNameSnapshot: null,
          affiliateCreditCodeSnapshot: null,
          generalContractorCompanyEntityId: "co-gc",
          generalContractorNameSnapshot: "云南自营总包有限公司",
          contractorPartyKind: "self_operated_company",
          contractorPartyName: "云南自营总包有限公司",
          fileId: "file-1",
          documentVersion: 1,
          fileContentSha256Snapshot: null,
          recordedByUserId: "u-1",
          recordedByName: "合同专员",
          recordedByRoleKey: "contract_staff",
          confirmedByUserId: "u-2",
          confirmedByName: "合同主管",
          confirmedAt: "2026-06-02T00:00:00.000Z",
          selfConfirmed: false,
          selfConfirmReason: null,
          requiresSelfConfirmReason: false,
          status: "effective",
          returnReason: null,
          returnedAt: null,
          withdrawReason: null,
          withdrawnAt: null,
          voidReason: null,
          voidedAt: null,
          availableActions: [],
          supplements: [],
          createdAt: "2026-06-01T00:00:00.000Z",
          updatedAt: "2026-06-02T00:00:00.000Z"
        }
      ]
    });

    const selfRoot = makeNode("root");
    const selfApp = testRenderer.createApp(OwnerContractPanel, { projectId: "proj-self" });
    registerStubs(selfApp);
    selfApp.mount(selfRoot);
    await flush();

    const selfText = collectText(selfRoot);
    expect(selfText).toContain("业主主合同（业主 — 我方总包公司主合同）");
    expect(selfText).toContain("当前我方总包公司");
    expect(selfText).toContain("我方总包公司（乙方）");
    expect(selfText).toContain("云南自营总包有限公司");
    expect(selfText).not.toContain("当前项目尚未配置总包方");

    const recordBtn = findNodes(
      selfRoot,
      (node) => node.tag === "TButton" && collectText(node).includes("登记业主主合同")
    )[0]!;
    expect(recordBtn.props.disabled).toBe(false);

    // Clicking opens fullscreen form with 我方总包公司 auto-filled
    (recordBtn.props.onClick as () => void)();
    await flush();
    const partyBInput = findNodes(
      selfRoot,
      (node) =>
        node.tag === "TInput" &&
        String(node.props.label ?? "").includes("我方总包公司（乙方，系统自动带出）")
    )[0]!;
    expect(partyBInput.props.modelValue).toBe("云南自营总包有限公司");
    selfApp.unmount();

    // 2. External project keeps 施工企业（乙方） unchanged
    fetchOwnerContractsMock.mockResolvedValueOnce({
      project: {
        id: "proj-ext",
        name: "外部施工项目",
        code: "PRJ-E1",
        isActive: true,
        contractingMode: "external_construction_enterprise"
      },
      contractingMode: "external_construction_enterprise",
      constructionEnterprise: {
        assignmentId: "assign-1",
        name: "外部施工总包甲",
        unifiedSocialCreditCode: null
      },
      generalContractorCompany: null,
      availableActions: ["record_owner_contract"],
      canSelfConfirm: false,
      summary: {
        totalCount: 0,
        effectiveCount: 0,
        pendingConfirmCount: 0,
        effectiveFixedTotalCents: "0",
        hasUncappedEffective: false
      },
      contracts: []
    });

    const extRoot = makeNode("root");
    const extApp = testRenderer.createApp(OwnerContractPanel, { projectId: "proj-ext" });
    registerStubs(extApp);
    extApp.mount(extRoot);
    await flush();

    const extText = collectText(extRoot);
    expect(extText).toContain("业主主合同（业主 — 施工企业总包主合同）");
    expect(extText).toContain("当前施工企业");
    expect(extText).toContain("施工企业（乙方）");
    expect(extText).toContain("外部施工总包甲");
    extApp.unmount();
  });

  it("ProjectContractsTabPanel hides outside/upward actions and external contract applications card in self-operated mode", async () => {
    const listAppsMock = vi.fn().mockResolvedValue([]);
    const ContractsTab = compileSfc(
      "pages/projects/components/ProjectContractsTabPanel.vue",
      (name) => {
        if (name === "vue") return Vue;
        if (name === "vue-router") return { useRouter: () => ({ resolve: () => ({ href: "/" }) }) };
        if (name === "@jiangkong/shared-domain") {
          return { HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS: ["contract_director", "chairman"] };
        }
        if (name === "../../../stores/reactive-store") return { getActiveStoreRegistry: () => null };
        if (name === "../../../auth/auth.store") return { useAuthStore: () => ({ user: null }) };
        if (name === "../../../app/use-table-preferences") {
          return {
            useTablePreferences: () => ({
              sort: ref({ key: "createdAt", direction: "desc" }),
              storageKey: ref("k"),
              setSort: vi.fn()
            })
          };
        }
        if (name === "../../../api/external-contract-application.api") {
          return { listExternalContractApplications: listAppsMock };
        }
        if (name === "../../../api/error-message") {
          return { formatUnknownApiError: (e: unknown, f: string) => (e instanceof Error ? e.message : f) };
        }
        if (name === "../../../components/JgBusinessRecordLink.vue") {
          return {
            default: defineComponent({
              props: ["label"],
              setup(props) {
                return () => h("JgBusinessRecordLink", {}, props.label);
              }
            })
          };
        }
        if (name === "../../../components/JgLedgerTable.vue") {
          return { default: defineComponent({ render: () => h("JgLedgerTable") }) };
        }
        if (name === "../../../composables/useCompactViewport") {
          return { useCompactViewport: () => ref(false) };
        }
        if (name === "../../../lib/date-display") return { formatBeijingDateTime: (v: string) => v };
        if (name === "../../../lib/money") return { centsTextToYuanText: (v: string) => v };
        if (name === "../../../lib/new-tab-navigation") return { openRouteInNewTab: vi.fn() };
        if (name === "../../business-readonly-access") return { canManageContractRecords: () => true };
        if (name === "../project-ledger-table.helpers") {
          return {
            compareSortableStrings: () => 0,
            parseSortableBigInt: () => 0n,
            parseSortableTimestamp: () => 0,
            resolveNextProjectTableSort: (s: unknown) => s
          };
        }
        if (
          name === "./AffiliateBusinessLedgerPanel.vue" ||
          name === "./AffiliateCompanyContractPanel.vue" ||
          name === "./OwnerContractPanel.vue"
        ) {
          return { default: defineComponent({ render: () => h("StubPanel") }) };
        }
        throw new Error(`Unexpected dependency in ProjectContractsTabPanel: ${name}`);
      }
    );

    // Self-operated mode
    const selfRoot = makeNode("root");
    const selfApp = testRenderer.createApp(ContractsTab, {
      projectId: "proj-self",
      isSelfOperated: true
    });
    registerStubs(selfApp);
    selfApp.mount(selfRoot);
    await flush();

    const selfText = collectText(selfRoot);
    expect(selfText).toContain("新建表内合同（送审）");
    expect(selfText).not.toContain("表外已签补录");
    expect(selfText).not.toContain("对上已签补录");
    expect(selfText).not.toContain("本项目新签表外与对上合同审批");
    expect(listAppsMock).not.toHaveBeenCalled();
    selfApp.unmount();

    // External mode
    const extRoot = makeNode("root");
    const extApp = testRenderer.createApp(ContractsTab, {
      projectId: "proj-ext",
      isSelfOperated: false
    });
    registerStubs(extApp);
    extApp.mount(extRoot);
    await flush();

    const extText = collectText(extRoot);
    expect(extText).toContain("新建合同（送审）");
    expect(extText).toContain("表外已签补录");
    expect(extText).toContain("对上已签补录");
    expect(extText).toContain("本项目新签表外与对上合同审批");
    expect(listAppsMock).toHaveBeenCalledWith({ projectId: "proj-ext" });
    extApp.unmount();
  });

  it("ContractRelationshipLedger hides outside/upward handling buttons and filters in self-operated mode and recognizes owner_payment_to_company", async () => {
    const ledgerFetchMock = vi.fn().mockResolvedValue({
      asOf: "2026-12-16",
      readAt: "2026-12-16T10:00:00.000Z",
      notice: "台账按已确认业务事实统计",
      totals: [
        {
          relationship: "owner",
          label: "业主主合同与收款",
          knownAmountYuan: "300000.00",
          knownAmountCents: "30000000",
          unknownAmountCount: 0,
          count: 1
        }
      ],
      companies: [{ id: "co-gc", name: "云南自营总包有限公司" }],
      rows: [
        {
          id: "row-1",
          factType: "owner_payment_to_company",
          relationship: "owner",
          relationshipLabel: "业主主合同与收款",
          statusLabel: "已确认",
          projectName: "自营示范项目",
          reference: "业主直接付款",
          name: "业主直接到账",
          signingParty: "云南自营总包有限公司",
          counterparty: "昆明建设业主集团",
          amountCents: "30000000",
          amountYuan: "300000.00",
          amountLabel: "本类金额",
          actualPayer: "昆明建设业主集团",
          accountingEffect: "业主直接付款至我方总包公司，计入项目可用资金，到账不等于确认收入",
          occurredAt: "2026-12-10T00:00:00.000Z",
          createdAt: "2026-12-10T08:00:00.000Z",
          detailPath: "/项目经营?projectId=proj-self&tab=operations"
        }
      ]
    });

    const Ledger = compileSfc("components/ContractRelationshipLedger.vue", (name) => {
      if (name === "vue") return Vue;
      if (name === "vue-router") return { useRoute: () => ({ query: {} }) };
      if (name === "@jiangkong/shared-domain") {
        return {
          CONTRACT_RELATIONSHIP_LABELS: {
            owner: "业主主合同与收款",
            inside: "表内合同（我方与下游）",
            outside: "表外合同（施工企业与下游）",
            upward: "对上合同（施工企业与我方）"
          }
        };
      }
      if (name === "../auth/auth.store") {
        return { useAuthStore: () => ({ user: { id: "u-1", roleKeys: ["finance_director"] } }) };
      }
      if (name === "../app/use-table-preferences") {
        return {
          useTablePreferences: () => ({
            sort: ref({ key: "createdAt", direction: "desc" }),
            storageKey: ref("k"),
            setSort: vi.fn()
          })
        };
      }
      if (name === "../api/contract-relationship-ledger.api") {
        return {
          fetchContractClassificationPreflight: vi.fn(),
          fetchContractRelationshipLedger: ledgerFetchMock,
          exportContractRelationshipLedger: vi.fn()
        };
      }
      if (name === "../api/core-flow-read.api") return { fetchProjects: vi.fn().mockResolvedValue([]) };
      if (name === "../api/error-message") {
        return { formatUnknownApiError: (e: unknown, f: string) => (e instanceof Error ? e.message : f) };
      }
      if (name === "../lib/money") {
        return {
          centsTextToYuanText: (v: string) => v,
          formatYuanDisplay: (v: string) => v
        };
      }
      if (name === "../lib/date-display") {
        return { formatBeijingDate: (v: string) => v, formatBeijingDateTime: (v: string) => v };
      }
      if (name === "../lib/new-tab-navigation") {
        return {
          readSingleRouteQuery: (query: Record<string, unknown>, key: string) =>
            typeof query?.[key] === "string" ? query[key].trim() : ""
        };
      }
      if (name === "./jg-ledger-table.config") {
        return {
          JgLedgerSummaryCell: defineComponent({
            props: ["text"],
            setup(props) {
              return () => h("span", {}, props.text);
            }
          })
        };
      }
      if (
        name.startsWith("./") ||
        name.startsWith("../pages/projects/components/")
      ) {
        return {
          default: defineComponent({
            props: ["label"],
            setup(props, { expose }) {
              expose({ refresh: async () => undefined });
              return () => h("StubChild", {}, props.label ?? "");
            }
          })
        };
      }
      throw new Error(`Unexpected dependency in ContractRelationshipLedger: ${name}`);
    });

    const root = makeNode("root");
    const app = testRenderer.createApp(Ledger, {
      projectId: "proj-self",
      initialSection: "receipts",
      isSelfOperated: true
    });
    registerStubs(app);
    app.mount(root);
    await flush();

    const text = collectText(root);
    expect(text).toContain("表内合同办理");
    expect(text).not.toContain("表外合同、结算及付款办理");
    expect(text).not.toContain("对上合同登记与核对");
    expect(text).not.toContain("对上结算办理");
    expect(text).toContain("业主主合同与收款");
    expect(text).toContain("业主直接付款至我方总包公司");

    const selects = findNodes(root, (n) => n.tag === "TSelect");
    const classOptions = selects[1]?.props.options as Array<{ value: string; label: string }>;
    expect(classOptions.map((o) => o.value)).not.toContain("outside");
    expect(classOptions.map((o) => o.value)).not.toContain("upward");
    expect(classOptions.map((o) => o.value)).toContain("owner");

    const companyOptions = selects[2]?.props.options as Array<{ value: string; label: string }>;
    expect(companyOptions[0]?.label).toBe("全部我方公司");
    app.unmount();
  });
});
