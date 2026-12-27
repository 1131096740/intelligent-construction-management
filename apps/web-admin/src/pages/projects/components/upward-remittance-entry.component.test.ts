import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as Vue from "vue";
import { createRenderer, defineComponent, h, nextTick, ref } from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import ts from "typescript";
import { formatCentsDisplay } from "../../../lib/money";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreFlowApiError } from "../../../api/core-flow-http.helpers";
import type { UpwardRemittanceCompanyContext } from "../../../api/fund-account.api";
import type { FundReceiptOpeningTreatment } from "../../../api/fund-account-advance.api";
import { useFundAccountOpeningTreatment } from "../../../lib/use-fund-account-opening-treatment";

const srcRoot = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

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
      const anchorIdx = parent.children.indexOf(anchor);
      if (anchorIdx !== -1) {
        parent.children.splice(anchorIdx, 0, child);
        return;
      }
    }
    parent.children.push(child);
  },
  remove: (child) => {
    if (!child) return;
    if (child.parent) {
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

function registerTDesignStubs(app: ReturnType<typeof testRenderer.createApp>) {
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
        "theme",
        "variant",
        "size",
        "message",
        "options",
        "disabled",
        "confirmBtn",
        "data",
        "columns",
        "loading",
        "placeholder",
        "type",
        "to"
      ],
      emits: ["update:modelValue", "click", "close", "confirm", "change"],
      setup(props, { slots, emit }) {
        return () =>
          h(
            name,
            {
              ...props,
              onClick: () => emit("click"),
              onClose: () => emit("close"),
              onConfirm: () => emit("confirm"),
              "onUpdate:modelValue": (value: unknown) => emit("update:modelValue", value)
            },
            [
              props.title ? h("span", {}, String(props.title)) : null,
              props.message ? h("span", {}, String(props.message)) : null,
              props.label ? h("span", {}, String(props.label)) : null,
              props.header ? h("span", {}, String(props.header)) : null,
              ...(name === "TTable" && Array.isArray(props.data)
                ? (props.data as Array<Record<string, unknown>>).map((row) =>
                    h("tr", { "data-row-id": row.id }, [
                      h("td", {}, String(row.counterpartyName ?? "")),
                      slots.source?.({ row }),
                      slots.occurredAt?.({ row }),
                      slots.amount?.({ row }),
                      slots.overpaid?.({ row }),
                      slots.actions?.({ row })
                    ])
                  )
                : []),
              slots.label?.(),
              name === "TDialog" && props.visible === false ? null : slots.default?.(),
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
    "TInput",
    "TPagination",
    "TRadio",
    "TRadioButton",
    "TRadioGroup",
    "TSelect",
    "TTable",
    "TTag",
    "TTextarea"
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
  const script = compileScript(descriptor, { id: path.basename(relativePath), inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {} as { default: Vue.Component };
  new Function("require", "exports", compiled)(resolver, exports);
  return exports.default;
}

function makeLinkagePanelSfc(): Vue.Component {
  return compileSfc("pages/projects/components/UpwardRemittanceFundLinkagePanel.vue", (name) => {
    if (name === "vue") return Vue;
    if (name === "../../../components/JgBusinessRecordLink.vue") {
      return {
        default: defineComponent({
          name: "JgBusinessRecordLink",
          props: ["to", "label", "appearance", "size", "newTab"],
          setup(props) {
            return () => h("JgBusinessRecordLink", { to: props.to, label: props.label }, props.label);
          }
        })
      };
    }
    throw new Error(`Unexpected dependency in UpwardRemittanceFundLinkagePanel: ${name}`);
  });
}

function makeContext(overrides: Partial<UpwardRemittanceCompanyContext> = {}): UpwardRemittanceCompanyContext {
  return {
    companyEntityId: "co-1",
    companyName: "我方一公司",
    companyActive: true,
    accountId: "acc-1",
    scopeKey: "company:co-1",
    hasOpening: true,
    currentRegistrationId: "reg-1",
    asOfDate: "2026-08-10",
    balanceKnown: true,
    balanceYuan: "50000.0000",
    pendingReview: false,
    occurredOn: "2026-08-15",
    canRegisterPostOpening: true,
    canRegisterHistorical: false,
    allowedTreatments: ["post_opening_add"],
    recommendedTreatment: "post_opening_add",
    blockedReason: null,
    ...overrides
  };
}

describe("upward remittance Phase A frontend components and composable", () => {
  const storageMap = new Map<string, string>();
  beforeEach(() => {
    storageMap.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, value);
      },
      removeItem: (key: string) => {
        storageMap.delete(key);
      },
      clear: () => {
        storageMap.clear();
      }
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("useUpwardRemittanceFundLinkage enforces 3-state opening rules and does not mislabel fetch errors as missing opening", async () => {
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
      }) => {
        companyContext: Vue.Ref<UpwardRemittanceCompanyContext | null>;
        loading: Vue.Ref<boolean>;
        loadError: Vue.Ref<string>;
        canSubmit: Vue.Ref<boolean>;
        blockingReason: Vue.Ref<string>;
        openingPolicy: ReturnType<typeof useFundAccountOpeningTreatment>;
      };
    };

    const companyEntityId = ref("co-1");
    const occurredAt = ref("2026-08-15");
    const openingTreatment = ref<FundReceiptOpeningTreatment>("post_opening_add");
    const active = ref(true);
    const canFetchContext = ref(true);

    // 1. Missing opening
    fetchMock.mockResolvedValueOnce(
      makeContext({
        hasOpening: false,
        asOfDate: null,
        balanceKnown: false,
        balanceYuan: null,
        canRegisterPostOpening: false,
        canRegisterHistorical: false,
        allowedTreatments: [],
        recommendedTreatment: null,
        blockedReason: "收款公司尚未在「资金账户 → 各公司资金」登记期初"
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
            canFetchContext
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

    expect(vm.linkage.companyContext.value?.hasOpening).toBe(false);
    expect(vm.linkage.canSubmit.value).toBe(false);
    expect(vm.linkage.blockingReason.value).toContain("登记期初");

    // 2. Network error must not report missing opening
    fetchMock.mockRejectedValueOnce(new Error("网络连接超时"));
    occurredAt.value = "2026-08-16";
    await flush();
    expect(vm.linkage.loadError.value).toContain("网络连接超时");
    expect(vm.linkage.companyContext.value).toBeNull();
    expect(vm.linkage.canSubmit.value).toBe(false);
    expect(vm.linkage.blockingReason.value).toBe("网络连接超时");

    // 3. Balance unknown + after asOfDate -> post_opening_add disabled & blocked
    fetchMock.mockResolvedValueOnce(
      makeContext({
        hasOpening: true,
        asOfDate: "2026-08-10",
        balanceKnown: false,
        balanceYuan: null,
        canRegisterPostOpening: false,
        canRegisterHistorical: false,
        allowedTreatments: [],
        recommendedTreatment: null
      })
    );
    occurredAt.value = "2026-08-17";
    await flush();
    expect(vm.linkage.loadError.value).toBe("");
    expect(vm.linkage.openingPolicy.postOpeningDisabled.value).toBe(true);
    expect(vm.linkage.canSubmit.value).toBe(false);

    // 4. Balance unknown + before asOfDate as finance_director -> included_in_opening allowed
    fetchMock.mockResolvedValueOnce(
      makeContext({
        hasOpening: true,
        asOfDate: "2026-08-10",
        balanceKnown: false,
        balanceYuan: null,
        occurredOn: "2026-08-05",
        canRegisterPostOpening: false,
        canRegisterHistorical: true,
        allowedTreatments: ["included_in_opening"],
        recommendedTreatment: "included_in_opening"
      })
    );
    occurredAt.value = "2026-08-05";
    await flush();
    expect(openingTreatment.value).toBe("included_in_opening");
    expect(vm.linkage.canSubmit.value).toBe(true);
    expect(vm.linkage.blockingReason.value).toBe("");

    // 5. Same day reminder as finance_director
    fetchMock.mockResolvedValueOnce(
      makeContext({
        hasOpening: true,
        asOfDate: "2026-08-10",
        balanceKnown: true,
        balanceYuan: "50000.0000",
        occurredOn: "2026-08-10",
        canRegisterPostOpening: true,
        canRegisterHistorical: true,
        allowedTreatments: ["post_opening_add", "included_in_opening"],
        recommendedTreatment: "post_opening_add"
      })
    );
    occurredAt.value = "2026-08-10";
    await flush();
    expect(vm.linkage.openingPolicy.sameDayReminder.value).toContain("2026-08-10");
    expect(vm.linkage.canSubmit.value).toBe(true);

    app.unmount();
  });

  it("UpwardRemittanceFundLinkagePanel shows quick link when opening missing or balance unknown", async () => {
    const Panel = makeLinkagePanelSfc();
    const root = makeNode("root");
    const app = testRenderer.createApp(
      defineComponent({
        setup() {
          return () =>
            h(Panel, {
              companyEntityId: "co-1",
              loading: false,
              loadError: "",
              context: makeContext({
                hasOpening: false,
                asOfDate: null,
                balanceKnown: false,
                balanceYuan: null,
                allowedTreatments: [],
                blockedReason: "尚未登记期初"
              }),
              openingTreatment: "post_opening_add",
              openingTreatmentOptions: [],
              postOpeningDisabledReason: null,
              includedInOpeningDisabledReason: null,
              sameDayReminder: null,
              datePolicyError: null,
              evidenceReference: "",
              confirmationPassword: "",
              showPassword: true
            });
        }
      })
    );
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const links = findNodes(root, (node) => node.tag === "JgBusinessRecordLink");
    expect(links).toHaveLength(1);
    expect(links[0]?.props.to).toEqual({
      path: "/资金账户",
      query: { tab: "company", account: "company:co-1" }
    });
    expect(collectText(root)).toContain("登记期初");
    expect(collectText(root)).toContain("实际到账核对文字依据");
    app.unmount();
  });

  it("ConstructionEnterprisePaymentDialog enforces role scopes, one-step confirmation, optional attachment, and zero localStorage password writes", async () => {
    const recordUpstreamMock = vi.fn().mockResolvedValue({
      id: "fact-1",
      settlementCoverage: { overpaidCents: "0" }
    });
    const uploadRemittanceMock = vi.fn();
    const contextMock = vi.fn().mockResolvedValue(makeContext());
    const LinkagePanel = makeLinkagePanelSfc();

    function buildDialog(roleKeys: string[]) {
      return compileSfc("pages/projects/components/ConstructionEnterprisePaymentDialog.vue", (name) => {
        if (name === "vue") return Vue;
        if (name === "../../../auth/auth.store") {
          return {
            useAuthStore: () => ({
              user: { id: "user-1", roleKeys, globalRoleKeys: roleKeys }
            })
          };
        }
        if (name === "../../../components/DurableFilePicker.vue") {
          return { default: defineComponent({ render: () => h("DurableFilePicker") }) };
        }
        if (name === "../../../components/JgBusinessRecordLink.vue") {
          return {
            default: defineComponent({
              props: ["to", "label"],
              setup(props) {
                return () => h("JgBusinessRecordLink", { to: props.to, label: props.label });
              }
            })
          };
        }
        if (name === "./UpwardRemittanceFundLinkagePanel.vue") {
          return { default: LinkagePanel };
        }
        if (name === "./useUpwardRemittanceFundLinkage") {
          return compileTsModule("pages/projects/components/useUpwardRemittanceFundLinkage.ts", (sub) => {
            if (sub === "vue") return Vue;
            if (sub === "../../../api/error-message") return { formatUnknownApiError: (e: unknown, f: string) => (e instanceof Error ? e.message : f) };
            if (sub === "../../../api/fund-account.api") return { fetchUpwardRemittanceCompanyContext: contextMock };
            if (sub === "../../../lib/use-fund-account-opening-treatment") return { useFundAccountOpeningTreatment };
            throw new Error(sub);
          });
        }
        if (name === "../../../api/core-flow-http.helpers") return { CoreFlowApiError };
        if (name === "../../../api/error-message") return { formatUnknownApiError: (e: unknown, f: string) => (e instanceof Error ? e.message : f) };
        if (name === "../../../lib/money") {
          return {
            centsTextToInputYuanText: (v: string) => (Number(v) / 100).toFixed(2),
            centsTextToYuanText: (v: string) => (Number(v) / 100).toFixed(2),
            formatCentsDisplay,
            yuanTextToCentsText: (v: string) => String(Math.round(Number(v) * 100))
          };
        }
        if (name === "../../../lib/date-display") return { todayBeijingDate: () => "2026-08-15" };
        if (name === "../../../api/core-flow-read.api") {
          return {
            fetchProjectAffiliateBusinessFacts: vi.fn().mockResolvedValue({ contracts: [], settlements: [] }),
            fetchProjectAffiliateRecordCapability: vi.fn().mockResolvedValue({ availableActions: ["record_affiliate_payment_fact"] }),
            fetchProjectUpstreamFundRecordCapability: vi.fn().mockResolvedValue({ availableActions: ["record_upstream_fund_fact"] }),
            fetchProjectUpstreamFundReferenceOptions: vi.fn().mockResolvedValue({
              projectId: "proj-1",
              affiliateCompanyContracts: [
                {
                  id: "contract-1",
                  contractReference: "DS-001",
                  contractName: "对上总包合同",
                  companyEntityId: "co-1",
                  companyEntityNameSnapshot: "我方一公司"
                }
              ],
              affiliateSettlements: [
                {
                  id: "settle-latest",
                  ledgerId: "ledger-latest",
                  affiliateCompanyContractId: "contract-1",
                  periodLabel: "2026-08（第2期累计）",
                  counterpartyName: "我方一公司",
                  effectDirection: "increase",
                  amountCents: "250000"
                },
                {
                  id: "settle-older",
                  ledgerId: "ledger-older",
                  affiliateCompanyContractId: "contract-1",
                  periodLabel: "2026-07（第1期累计）",
                  counterpartyName: "我方一公司",
                  effectDirection: "increase",
                  amountCents: "100000"
                }
              ],
              invoices: [
                {
                  id: "inv-1",
                  invoiceCode: "001",
                  invoiceNumber: "8888",
                  externalIdentifier: null,
                  issueDate: "2026-08-12",
                  sellerName: "我方一公司",
                  buyerName: "施工企业甲",
                  totalAmountCents: "100000"
                }
              ],
              upstreamSettlements: [],
              affiliatePaymentRequests: []
            }),
            recordProjectAffiliatePaymentFact: vi.fn(),
            recordProjectUpstreamFundFact: recordUpstreamMock,
            uploadProjectAffiliatePaymentPrivateFile: vi.fn(),
            uploadProjectUpstreamFundPrivateFile: uploadRemittanceMock
          };
        }
        if (name === "../../../components/JgBusinessHelp.vue") {
          return { default: defineComponent({ setup: () => () => h("span") }) };
        }
        if (name === "../../../components/JgStatusTag.vue") {
          return {
            default: defineComponent({
              props: ["label", "theme", "variant", "size"],
              setup(props, { slots }) {
                return () => h("span", props.label ?? slots.default?.());
              }
            })
          };
        }
        if (name === "../../../components/JgMoneyInput.vue") {
          return {
            default: defineComponent({
              inheritAttrs: false,
              setup(_, { attrs }) {
                return () => h("TInput", attrs);
              }
            })
          };
        }
        if (name === "../../../composables/useCompactViewport") {
          return { useCompactViewport: () => ref(false) };
        }
        throw new Error(`Unexpected dependency in ConstructionEnterprisePaymentDialog: ${name}`);
      });
    }

    // 1. comprehensive_director -> restricted to downstream only
    const CompDialog = buildDialog(["comprehensive_director"]);
    const compRoot = makeNode("root");
    const compApp = testRenderer.createApp(CompDialog, { modelValue: true, projectId: "proj-1" });
    registerTDesignStubs(compApp);
    compApp.mount(compRoot);
    await flush();
    expect(findNodes(compRoot, (n) => n.tag === "TRadioButton" && n.props.value === "downstream")).toHaveLength(1);
    expect(findNodes(compRoot, (n) => n.tag === "TRadioButton" && n.props.value === "remittance")).toHaveLength(0);
    compApp.unmount();

    // 2. finance_accountant -> read-only hides write actions & confirm button
    const AccDialog = buildDialog(["finance_accountant"]);
    const accRoot = makeNode("root");
    const accApp = testRenderer.createApp(AccDialog, { modelValue: true, projectId: "proj-1" });
    registerTDesignStubs(accApp);
    accApp.mount(accRoot);
    await flush();
    const accDialogNode = findNodes(accRoot, (n) => n.tag === "TDialog")[0];
    expect(accDialogNode?.props.confirmBtn).toBeNull();
    expect(collectText(accRoot)).toContain("会计只读查账视图");
    accApp.unmount();

    // 3. finance_staff -> remittance only, optional attachment, required evidenceReference + password, no localStorage
    const StaffDialog = buildDialog(["finance_staff"]);
    const staffRoot = makeNode("root");
    const staffApp = testRenderer.createApp(StaffDialog, { modelValue: true, projectId: "proj-1" });
    registerTDesignStubs(staffApp);
    const staffVm = staffApp.mount(staffRoot) as unknown as Record<string, unknown>;
    await flush();

    expect(findNodes(staffRoot, (n) => n.tag === "TRadioButton" && n.props.value === "downstream")).toHaveLength(0);
    expect(findNodes(staffRoot, (n) => n.tag === "TRadioButton" && n.props.value === "remittance")).toHaveLength(1);
    expect(findNodes(staffRoot, (n) => n.tag === "TRadio" && n.props.value === "oral")).toHaveLength(0);
    const staffDialogNode = findNodes(staffRoot, (n) => n.tag === "TDialog")[0];
    expect((staffDialogNode?.props.confirmBtn as { content: string }).content).toBe("核实到账并一步确认");

    // Default view must NOT mount CompanyBankEventSelect and hides optional invoice/description behind toggle
    expect(findNodes(staffRoot, (n) => n.tag === "CompanyBankEventSelect")).toHaveLength(0);
    expect(findNodes(staffRoot, (n) => n.tag === "TSelect")).toHaveLength(1);
    expect(collectText(staffRoot)).toContain("选择我方合同后自动识别最新累计结算");
    expect(collectText(staffRoot)).not.toContain("请先在「发票管理」录入");

    // Required validations: missing contract -> blocked
    (staffDialogNode?.props.onConfirm as () => void)();
    await flush();
    expect(recordUpstreamMock).not.toHaveBeenCalled();
    expect(collectText(staffRoot)).toContain("请选择我方合同");

    // Select contract -> automatically binds latest cumulative settlement (index 0, not older index 1)
    const contractSelect = findNodes(staffRoot, (n) => n.tag === "TSelect")[0]!;
    (contractSelect.props["onUpdate:modelValue"] as (v: string) => void)("contract-1");
    await flush();
    expect(contextMock).toHaveBeenCalledWith("co-1", "2026-08-15");
    expect(collectText(staffRoot)).toContain("最新累计结算：2026-08（第2期累计） · ¥2,500.00");
    expect(collectText(staffRoot)).not.toContain("2026-07（第1期累计）");

    // Required validations: missing amount -> blocked
    (staffDialogNode?.props.onConfirm as () => void)();
    await flush();
    expect(recordUpstreamMock).not.toHaveBeenCalled();
    expect(collectText(staffRoot)).toContain("请填写到账金额");

    const amountInput = findNodes(staffRoot, (n) => n.tag === "TInput" && n.props.placeholder === "请输入实际到账金额")[0]!;
    (amountInput.props["onUpdate:modelValue"] as (v: string) => void)("500.00");
    await flush();

    // Required validations: missing evidenceReference -> blocked
    (staffDialogNode?.props.onConfirm as () => void)();
    await flush();
    expect(recordUpstreamMock).not.toHaveBeenCalled();
    expect(collectText(staffRoot)).toContain("请填写实际到账核对文字依据");

    const evidenceTextarea = findNodes(staffRoot, (n) => n.tag === "TTextarea")[0]!;
    (evidenceTextarea.props["onUpdate:modelValue"] as (v: string) => void)("建行回单 R-001");
    await flush();

    // Required validations: missing password -> blocked
    (staffDialogNode?.props.onConfirm as () => void)();
    await flush();
    expect(recordUpstreamMock).not.toHaveBeenCalled();
    expect(collectText(staffRoot)).toContain("请输入当前登录密码以一步确认到账");

    const passwordInput = findNodes(staffRoot, (n) => n.tag === "TInput" && n.props.type === "password")[0]!;
    (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("secret-cashier-pw");

    // Expand optional section -> select invoice & description -> submit includes invoiceRecordId & latest settlement
    const toggleBtn = findNodes(staffRoot, (n) => n.tag === "TButton" && collectText(n).includes("展开更多选填项"))[0]!;
    (toggleBtn.props.onClick as () => void)();
    await flush();
    const expandedSelects = findNodes(staffRoot, (n) => n.tag === "TSelect");
    expect(expandedSelects).toHaveLength(2);
    (expandedSelects[1]!.props["onUpdate:modelValue"] as (v: string) => void)("inv-1");
    const descInput = findNodes(staffRoot, (n) => n.tag === "TInput" && String(n.props.placeholder ?? "").includes("补充说明"))[0]!;
    (descInput.props["onUpdate:modelValue"] as (v: string) => void)("含对应发票备注");
    await flush();

    // Confirm submit
    (staffDialogNode?.props.onConfirm as () => void)();
    await flush();

    expect(uploadRemittanceMock).not.toHaveBeenCalled();
    expect(recordUpstreamMock).toHaveBeenCalledWith(
      "proj-1",
      expect.objectContaining({
        confirmedReceipt: true,
        confirmationPassword: "secret-cashier-pw",
        factType: "affiliate_remittance_to_company",
        basisType: "written",
        occurredAt: "2026-08-15",
        amountCents: "50000",
        companyEntityId: "co-1",
        affiliateCompanyContractId: "contract-1",
        affiliateSettlementFactId: "settle-latest",
        invoiceRecordId: "inv-1",
        evidenceReference: "建行回单 R-001",
        fundOpeningTreatment: "post_opening_add",
        description: "含对应发票备注"
      })
    );
    const firstPayload = recordUpstreamMock.mock.calls[0]![1] as Record<string, unknown>;
    expect("bankObservationReference" in firstPayload).toBe(false);
    expect([...storageMap.values()].join(" ")).not.toContain("secret-cashier-pw");
    expect(collectText(staffRoot)).toContain("收款公司账户余额与项目资金池已同步增加");

    // 4. 409 FUND_ACCOUNT_OPENING_REQUIRED displays setup shortcut
    recordUpstreamMock.mockRejectedValueOnce(
      new CoreFlowApiError("收款公司尚未登记期初", 409, "FUND_ACCOUNT_OPENING_REQUIRED")
    );
    (amountInput.props["onUpdate:modelValue"] as (v: string) => void)("600.00");
    (evidenceTextarea.props["onUpdate:modelValue"] as (v: string) => void)("建行回单 R-002");
    (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("secret-cashier-pw");
    await flush();
    (staffDialogNode?.props.onConfirm as () => void)();
    await flush();
    expect(findNodes(staffRoot, (n) => n.tag === "JgBusinessRecordLink").length).toBeGreaterThanOrEqual(1);
    expect(staffVm).toBeDefined();
    staffApp.unmount();
  });

  it("ConstructionEnterprisePaymentDialog auto-binds latest settlement, allows submission with zero settlement and zero invoice, and clears stale optional invoice on contract switch", async () => {
    const recordUpstreamMock = vi.fn().mockResolvedValue({
      id: "fact-takeover-1",
      settlementCoverage: { overpaidCents: "0" }
    });
    const contextMock = vi.fn().mockImplementation((companyId: string) =>
      Promise.resolve(
        makeContext({
          companyEntityId: companyId,
          companyName: companyId === "co-2" ? "我方二公司" : "我方一公司"
        })
      )
    );
    const LinkagePanel = makeLinkagePanelSfc();

    const Dialog = compileSfc("pages/projects/components/ConstructionEnterprisePaymentDialog.vue", (name) => {
      if (name === "vue") return Vue;
      if (name === "../../../auth/auth.store") {
        return {
          useAuthStore: () => ({
            user: { id: "user-1", roleKeys: ["finance_staff"], globalRoleKeys: ["finance_staff"] }
          })
        };
      }
      if (name === "../../../components/DurableFilePicker.vue") {
        return { default: defineComponent({ render: () => h("DurableFilePicker") }) };
      }
      if (name === "../../../components/JgBusinessRecordLink.vue") {
        return { default: defineComponent({ props: ["to", "label"], render: () => h("JgBusinessRecordLink") }) };
      }
      if (name === "./UpwardRemittanceFundLinkagePanel.vue") return { default: LinkagePanel };
      if (name === "./useUpwardRemittanceFundLinkage") {
        return compileTsModule("pages/projects/components/useUpwardRemittanceFundLinkage.ts", (sub) => {
          if (sub === "vue") return Vue;
          if (sub === "../../../api/error-message") return { formatUnknownApiError: (e: unknown, f: string) => (e instanceof Error ? e.message : f) };
          if (sub === "../../../api/fund-account.api") return { fetchUpwardRemittanceCompanyContext: contextMock };
          if (sub === "../../../lib/use-fund-account-opening-treatment") return { useFundAccountOpeningTreatment };
          throw new Error(sub);
        });
      }
      if (name === "../../../api/core-flow-http.helpers") return { CoreFlowApiError };
      if (name === "../../../api/error-message") return { formatUnknownApiError: (e: unknown, f: string) => (e instanceof Error ? e.message : f) };
      if (name === "../../../lib/money") {
        return {
          centsTextToInputYuanText: (v: string) => (Number(v) / 100).toFixed(2),
          centsTextToYuanText: (v: string) => (Number(v) / 100).toFixed(2),
          formatCentsDisplay,
          yuanTextToCentsText: (v: string) => String(Math.round(Number(v) * 100))
        };
      }
      if (name === "../../../lib/date-display") return { todayBeijingDate: () => "2026-08-15" };
      if (name === "../../../api/core-flow-read.api") {
        return {
          fetchProjectAffiliateBusinessFacts: vi.fn().mockResolvedValue({ contracts: [], settlements: [] }),
          fetchProjectAffiliateRecordCapability: vi.fn().mockResolvedValue({ availableActions: [] }),
          fetchProjectUpstreamFundRecordCapability: vi.fn().mockResolvedValue({ availableActions: ["record_upstream_fund_fact"] }),
          fetchProjectUpstreamFundReferenceOptions: vi.fn().mockResolvedValue({
            projectId: "proj-1",
            affiliateCompanyContracts: [
              {
                id: "contract-takeover-sand",
                contractReference: "HT-SAND-01",
                contractName: "砂石供应合同",
                companyEntityId: "co-1",
                companyEntityNameSnapshot: "我方一公司"
              },
              {
                id: "contract-no-settlement",
                contractReference: "HT-CEMENT-02",
                contractName: "HT-CEMENT-02",
                companyEntityId: "co-2",
                companyEntityNameSnapshot: "我方二公司"
              }
            ],
            affiliateSettlements: [
              {
                id: "settle-opening-latest",
                ledgerId: "ledger-opening-latest",
                affiliateCompanyContractId: "contract-takeover-sand",
                periodLabel: "2026-08累计结算",
                counterpartyName: "我方一公司",
                effectDirection: "increase",
                amountCents: "30000000"
              },
              {
                id: "settle-opening-old",
                ledgerId: "ledger-opening-old",
                affiliateCompanyContractId: "contract-takeover-sand",
                periodLabel: "历史接管期初已结",
                counterpartyName: "我方一公司",
                effectDirection: "increase",
                amountCents: "15000000"
              }
            ],
            invoices: [
              {
                id: "inv-sand-1",
                invoiceCode: "01100",
                invoiceNumber: "668899",
                externalIdentifier: null,
                issueDate: "2026-08-10",
                sellerName: "我方一公司",
                buyerName: "施工企业甲",
                totalAmountCents: "15000000"
              }
            ],
            upstreamSettlements: [],
            affiliatePaymentRequests: []
          }),
          recordProjectAffiliatePaymentFact: vi.fn(),
          recordProjectUpstreamFundFact: recordUpstreamMock,
          uploadProjectAffiliatePaymentPrivateFile: vi.fn(),
          uploadProjectUpstreamFundPrivateFile: vi.fn()
        };
      }
      if (name === "../../../components/JgBusinessHelp.vue") {
        return { default: defineComponent({ setup: () => () => h("span") }) };
      }
      if (name === "../../../components/JgMoneyInput.vue") {
        return {
          default: defineComponent({
            inheritAttrs: false,
            setup(_, { attrs }) {
              return () => h("TInput", attrs);
            }
          })
        };
      }
      throw new Error(`Unexpected dependency in ConstructionEnterprisePaymentDialog: ${name}`);
    });

    const root = makeNode("root");
    const app = testRenderer.createApp(Dialog, { modelValue: true, projectId: "proj-1" });
    registerTDesignStubs(app);
    app.mount(root);
    await flush();

    const dialogNode = findNodes(root, (n) => n.tag === "TDialog")[0]!;
    const initialSelects = findNodes(root, (n) => n.tag === "TSelect");
    expect(initialSelects).toHaveLength(1);
    const contractSelect = initialSelects[0]!;
    const contractOptions = contractSelect.props.options as Array<{ label: string; value: string }>;
    expect(contractOptions).toEqual([
      { label: "我方一公司 · HT-SAND-01 · 砂石供应合同", value: "contract-takeover-sand" },
      { label: "我方二公司 · HT-CEMENT-02", value: "contract-no-settlement" }
    ]);
    expect(findNodes(root, (n) => n.tag === "CompanyBankEventSelect")).toHaveLength(0);
    expect(collectText(root)).not.toContain("发票管理");

    // 1. Select takeover contract -> auto-binds latest settlement, optional invoice stays collapsed
    (contractSelect.props["onUpdate:modelValue"] as (v: string) => void)("contract-takeover-sand");
    await flush();
    expect(collectText(root)).toContain("最新累计结算：2026-08累计结算 · ¥300,000.00");

    // Expand optional section and select an invoice, then switch to co-2 contract (no settlements, no invoices)
    const toggleBtn = findNodes(root, (n) => n.tag === "TButton" && collectText(n).includes("展开更多选填项"))[0]!;
    (toggleBtn.props.onClick as () => void)();
    await flush();
    const invoiceSelect = findNodes(root, (n) => n.tag === "TSelect")[1]!;
    expect(invoiceSelect.props.options).toEqual([
      { label: "01100/668899 · ¥150,000.00", value: "inv-sand-1" }
    ]);
    (invoiceSelect.props["onUpdate:modelValue"] as (v: string) => void)("inv-sand-1");
    await flush();

    // 2. Switch to contract with NO settlements and NO invoices -> clears stale invoice, shows prepay notice, no invoice-management alert
    (contractSelect.props["onUpdate:modelValue"] as (v: string) => void)("contract-no-settlement");
    await flush();
    expect(collectText(root)).toContain("暂无已生效结算（按预收/无结算工程款直接入账）");
    expect(collectText(root)).not.toContain("当前未查到该公司开具给施工企业的有效发票，请先在「发票管理」录入");
    expect(findNodes(root, (n) => n.tag === "TSelect")[1]!.props.modelValue).toBe("");

    // Submit with ZERO settlement and ZERO invoice -> succeeds cleanly and omits affiliateSettlementFactId & invoiceRecordId
    const amountInput = findNodes(root, (n) => n.tag === "TInput" && n.props.placeholder === "请输入实际到账金额")[0]!;
    (amountInput.props["onUpdate:modelValue"] as (v: string) => void)("1000.00");
    const evidenceTextarea = findNodes(root, (n) => n.tag === "TTextarea")[0]!;
    (evidenceTextarea.props["onUpdate:modelValue"] as (v: string) => void)("工行回单 T-100");
    const passwordInput = findNodes(root, (n) => n.tag === "TInput" && n.props.type === "password")[0]!;
    (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("cashier-pw");
    await flush();
    (dialogNode.props.onConfirm as () => void)();
    await flush();

    expect(recordUpstreamMock).toHaveBeenCalledTimes(1);
    const prepayPayload = recordUpstreamMock.mock.calls[0]![1] as Record<string, unknown>;
    expect(prepayPayload).toEqual(
      expect.objectContaining({
        confirmedReceipt: true,
        confirmationPassword: "cashier-pw",
        factType: "affiliate_remittance_to_company",
        companyEntityId: "co-2",
        affiliateCompanyContractId: "contract-no-settlement",
        amountCents: "100000",
        evidenceReference: "工行回单 T-100",
        fundOpeningTreatment: "post_opening_add"
      })
    );
    expect("affiliateSettlementFactId" in prepayPayload).toBe(false);
    expect("invoiceRecordId" in prepayPayload).toBe(false);
    expect("bankObservationReference" in prepayPayload).toBe(false);

    // 3. Switch back to takeover contract -> auto-binds latest settlement without needing manual settlement selection or invoice
    recordUpstreamMock.mockClear();
    (contractSelect.props["onUpdate:modelValue"] as (v: string) => void)("contract-takeover-sand");
    await flush();
    expect(collectText(root)).toContain("最新累计结算：2026-08累计结算 · ¥300,000.00");
    (evidenceTextarea.props["onUpdate:modelValue"] as (v: string) => void)("工行回单 T-101");
    (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("cashier-pw");
    await flush();
    (dialogNode.props.onConfirm as () => void)();
    await flush();

    expect(recordUpstreamMock).toHaveBeenCalledTimes(1);
    const settledPayload = recordUpstreamMock.mock.calls[0]![1] as Record<string, unknown>;
    expect(settledPayload).toEqual(
      expect.objectContaining({
        companyEntityId: "co-1",
        affiliateCompanyContractId: "contract-takeover-sand",
        affiliateSettlementFactId: "settle-opening-latest",
        amountCents: "100000",
        evidenceReference: "工行回单 T-101"
      })
    );
    expect("invoiceRecordId" in settledPayload).toBe(false);
    app.unmount();
  });

  it("ProjectUpstreamAndExpenseTab hides write form for accountant and renders upward remittance linkage panel + treatment tags", async () => {
    const LinkagePanel = makeLinkagePanelSfc();
    const Tab = compileSfc("pages/projects/components/ProjectUpstreamAndExpenseTab.vue", (name) => {
      if (name === "vue") return Vue;
      if (name === "./UpwardRemittanceFundLinkagePanel.vue") return { default: LinkagePanel };
      if (name === "../../../components/BusinessEntryForm.vue") return { default: defineComponent({ render: () => h("BusinessEntryForm") }) };
      if (name === "../../../components/CompanyBankEventSelect.vue") return { default: defineComponent({ render: () => h("CompanyBankEventSelect") }) };
      if (name === "../../../components/DurableFilePicker.vue") return { default: defineComponent({ render: () => h("DurableFilePicker") }) };
      if (name === "../../../components/JgBusinessRecordLink.vue") return { default: defineComponent({ render: () => h("JgBusinessRecordLink") }) };
      if (name === "../../../components/JgFilterBar.vue") return { default: defineComponent({ render: () => h("JgFilterBar") }) };
      if (name === "../../../components/JgLedgerTable.vue") {
        return {
          default: defineComponent({
            props: ["data", "preferences", "loading", "empty"],
            setup(props, { slots }) {
              return () =>
                h(
                  "t-table",
                  { data: props.data },
                  (Array.isArray(props.data) ? props.data : []).map((row) =>
                    h("tr", {}, slots.factTypeLabel ? slots.factTypeLabel({ row }) : undefined)
                  )
                );
            }
          })
        };
      }
      if (name === "../../../components/JgMobileRecordCard.vue") {
        return {
          default: defineComponent({
            name: "JgMobileRecordCard",
            props: ["title", "code", "subtitle", "statusLabel", "statusTone", "amount", "amountLabel", "facts"],
            setup(props, { slots }) {
              return () =>
                h("div", { class: "jg-mobile-record-card-stub" }, [
                  h("strong", {}, props.title ?? ""),
                  slots.tags?.(),
                  slots.actions?.()
                ]);
            }
          })
        };
      }
      if (name === "../../../composables/useCompactViewport") {
        return { useCompactViewport: () => Vue.ref(false) };
      }
      if (name === "../../../components/jg-ledger-table.config") {
        return {
          JgLedgerSummaryCell: defineComponent({
            props: ["text"],
            render() {
              return h("span", {}, this.text ?? "");
            }
          })
        };
      }
      if (name === "../../../app/use-table-preferences") {
        return {
          useTablePreferences: (opts: { defaultSort?: unknown }) => ({
            storageKey: Vue.computed(() => "test-key"),
            sort: Vue.ref(opts.defaultSort ?? null),
            resolvedColumns: Vue.computed(() => []),
            columnSettingsOptions: Vue.computed(() => []),
            visibleColumnKeys: Vue.ref([]),
            columnOrder: Vue.ref([]),
            columnWidths: Vue.ref({}),
            tDesignSort: Vue.computed(() => undefined),
            density: Vue.ref("standard"),
            setSort: () => undefined,
            onSortChange: () => undefined,
            onColumnResize: () => undefined,
            resetPreferences: () => undefined
          })
        };
      }
      if (name === "../project-ledger-table.helpers") {
        return {
          parseSortableBigInt: () => 0n,
          parseSortableTimestamp: () => 0,
          resolveNextProjectTableSort: (_n: unknown, _p: unknown, d: unknown) => d
        };
      }
      if (name === "../../../components/file-upload-policy.config") return { PRIVATE_FILE_UPLOAD_MAX_BYTES: 1024 };
      if (name === "../project-expense.config") {
        return {
          expensePaymentMethodLabel: (v: string) => v,
          expenseSubtypeLabel: (v: string) => v,
          expenseTypeLabel: (v: string) => v,
          expenseTypeOptions: [],
          projectExpenseApprovalDetailPath: () => "/detail"
        };
      }
      if (name === "../project-operating-metrics") {
        return {
          formatOperatingCents: (v: string) => v,
          formatOperatingDate: (v: string) => v,
          formatOperatingDateTime: (v: string) => v,
          upstreamFundStatusLabel: (v: string) => v
        };
      }
      throw new Error(`Unexpected dependency in ProjectUpstreamAndExpenseTab: ${name}`);
    });

    const baseProps = {
      projectId: "proj-1",
      ownerId: "user-1",
      canRecordUpstreamFunds: true,
      canReadProjectExpenseLedger: false,
      canCreateProjectExpense: false,
      receiptSubmitting: false,
      pendingReceiptAttempt: false,
      directUpstreamReceipt: true,
      receiptEntryDefinition: { key: "project_upstream_fund_fact", entityType: "project_upstream_fund_fact", name: "施工企业资金事实", description: "", version: 1, fields: [], rules: [] },
      receiptEntryDefinitionError: "",
      receiptEntryPayload: { sceneKey: "project_upstream_fund_fact", target: { entityType: "project_upstream_fund_fact", entityId: "proj-1" }, values: {} },
      receiptEntryErrors: [],
      receiptEntryOptionsByField: {},
      receiptForm: {
        factType: "affiliate_remittance_to_company",
        bankObservationReference: "",
        basisType: "written",
        occurredAt: "2026-08-15",
        amountYuan: "500",
        counterpartyName: "我方一公司",
        upstreamSettlementId: "",
        companyEntityId: "co-1",
        affiliateCompanyContractId: "c1",
        affiliateSettlementFactId: "s1",
        invoiceRecordId: "i1",
        deductionCategory: "management_fee",
        evidenceReference: "建行回单",
        fundOpeningTreatment: "post_opening_add",
        description: "",
        voucherFile: null
      },
      receiptVoucherFiles: [],
      upwardRemittanceContext: makeContext(),
      participatingCompanyError: "",
      upstreamFundReferenceOptionsError: "",
      upstreamFundFactsError: "",
      receiptMessage: "",
      receiptMessageTone: "success",
      upstreamFundRows: [
        {
          id: "f1",
          factType: "affiliate_remittance_to_company",
          factTypeLabel: "施工企业向我方拨款",
          fundOpeningTreatment: "post_opening_add",
          status: "confirmed"
        }
      ],
      upstreamFundFactsNextCursor: null,
      upstreamFundFactsLoadingMore: false,
      upstreamFundConfirmationBusy: false,
      canConfirmUpstreamFundFact: () => false,
      expenseMessage: "",
      expenseMessageTone: "success",
      expenseLedgerView: "formal_ledger",
      expenseLedgerLoading: false,
      formalViewCount: 0,
      endedViewCount: 0,
      projectExpenseSummaryItems: [],
      projectExpenseRows: [],
      projectExpensePagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
      selectedExpenseRow: null,
      expenseActionForm: { purchaseExecutedAt: "", purchaseExecutionNote: "", purchaseExecutionPassword: "" },
      expenseActionBusy: "",
      expenseActionMessage: "",
      expenseActionMessageTone: "success",
      canRecordPurchaseExecution: () => false,
      expenseStatusLabel: (v: string) => v
    };

    // Accountant readonly view
    const accRoot = makeNode("root");
    const accApp = testRenderer.createApp(Tab, {
      ...baseProps,
      canWriteUpstreamFunds: false,
      isAccountantReadonly: true
    });
    registerTDesignStubs(accApp);
    accApp.mount(accRoot);
    await flush();
    expect(collectText(accRoot)).toContain("会计只读查账视图");
    expect(findNodes(accRoot, (n) => n.tag === "TButton" && collectText(n).includes("核实到账并一步确认"))).toHaveLength(0);
    accApp.unmount();

    // Cashier / finance_director write view
    const writeRoot = makeNode("root");
    const writeApp = testRenderer.createApp(Tab, {
      ...baseProps,
      canWriteUpstreamFunds: true,
      isAccountantReadonly: false
    });
    registerTDesignStubs(writeApp);
    writeApp.mount(writeRoot);
    await flush();
    expect(collectText(writeRoot)).toContain("核实到账并一步确认");
    expect(collectText(writeRoot)).toContain("回单附件（选填）");
    expect(findNodes(writeRoot, (n) => n.tag === "section" && n.props["aria-label"] === "收款公司资金账户联动校验")).toHaveLength(1);
    // Default view must NOT mount CompanyBankEventSelect (prevents permission red alert on tab open)
    expect(findNodes(writeRoot, (n) => n.tag === "CompanyBankEventSelect")).toHaveLength(0);
    const bankToggleBtn = findNodes(
      writeRoot,
      (n) => n.tag === "TButton" && collectText(n).includes("展开关联已核验银行流水")
    )[0]!;
    (bankToggleBtn.props.onClick as () => void)();
    await flush();
    expect(findNodes(writeRoot, (n) => n.tag === "CompanyBankEventSelect")).toHaveLength(1);
    writeApp.unmount();
  });

  it("ConstructionEnterprisePaidDrawer handles OPS-09 remittance linkage notice, cross-correction warning & director checkbox", async () => {
    const requestMock = vi.fn().mockResolvedValue({
      sourceType: "affiliate_remittance_to_company",
      originalFactId: "remit-1",
      reversalFactId: "rev-1",
      replacementFactId: "rep-1",
      correctionMode: "reversal_and_re_register",
      status: "pending_confirm",
      availableAction: "confirm_construction_payment_correction",
      crossedCorrection: true,
      crossCorrectionWarning: "该收款公司账户在原入账之后已发生过已确认的「余额核对更正」",
      targetOpeningTreatment: "post_opening_add"
    });
    const confirmMock = vi.fn().mockResolvedValue({
      sourceType: "affiliate_remittance_to_company",
      originalFactId: "remit-1",
      reversalFactId: "rev-1",
      replacementFactId: "rep-1",
      correctionMode: "reversal_and_re_register",
      status: "pending_confirm",
      availableAction: "confirm_construction_payment_correction"
    });

    function buildDrawer(
      roleKeys: string[],
      options: {
        contextMock?: ReturnType<typeof vi.fn>;
        factOverrides?: Record<string, unknown>;
        paidOccurredAt?: string;
      } = {}
    ) {
      const contextMock =
        options.contextMock ??
        vi.fn().mockResolvedValue(makeContext({ canRegisterHistorical: true }));
      return compileSfc("pages/projects/components/ConstructionEnterprisePaidDrawer.vue", (name) => {
        if (name === "vue") return Vue;
        if (name === "../../../auth/auth.store") {
          return {
            useAuthStore: () => ({
              user: { id: "u-dir", roleKeys, globalRoleKeys: roleKeys }
            })
          };
        }
        if (name === "../../../api/core-flow-http.helpers") return { CoreFlowApiError };
        if (name === "../../../api/fund-account.api") {
          return {
            fetchUpwardRemittanceCompanyContext: contextMock
          };
        }
        if (name === "../../../api/error-message") return { formatUnknownApiError: (e: unknown, f: string) => (e instanceof Error ? e.message : f) };
        if (name === "../../../components/JgSlideDrawer.vue") {
          return {
            default: defineComponent({
              props: ["visible", "title"],
              setup(_p, { slots }) {
                return () => h("div", { class: "drawer" }, slots.default?.());
              }
            })
          };
        }
        if (name === "../../../lib/money") {
          return {
            centsTextToInputYuanText: (v: string) => (Number(v) / 100).toFixed(2),
            centsTextToYuanText: (v: string) => (Number(v) / 100).toFixed(2),
            formatCentsDisplay,
            yuanTextToCentsText: (v: string) => String(Math.round(Number(v) * 100))
          };
        }
        if (name === "../../../lib/date-display") return { formatBeijingDate: (v: string) => v.slice(0, 10) };
        if (name === "../../../api/core-flow-read.api") {
          return {
            fetchConstructionEnterprisePaid: vi.fn().mockResolvedValue({
              projectId: "proj-1",
              items: [
                {
                  id: "remit-1",
                  sourceType: "project_upstream_fund_fact",
                  kind: "affiliate_remittance_to_company",
                  counterpartyName: "我方一公司",
                  occurredAt: options.paidOccurredAt ?? "2026-08-15T00:00:00.000Z",
                  amountCents: "50000",
                  direction: "increase",
                  settlementLedgerId: "ledger-1",
                  paymentKind: null,
                  overpaidCents: "0"
                },
                {
                  id: "down-1",
                  sourceType: "project_affiliate_payment_fact",
                  kind: "downstream_payment",
                  counterpartyName: "供应商A",
                  occurredAt: "2026-08-16T00:00:00.000Z",
                  amountCents: "30000",
                  direction: "increase",
                  settlementLedgerId: "ledger-1",
                  paymentKind: "normal",
                  overpaidCents: "0"
                }
              ],
              summary: { paidCents: "80000", downstreamCents: "30000", remittanceCents: "50000", overpaidCents: "0" },
              nextCursor: null
            }),
            fetchConstructionPaymentCorrectionCapability: vi.fn().mockResolvedValue({
              projectId: "proj-1",
              availableActions: roleKeys.includes("finance_director")
                ? ["request_construction_payment_correction", "confirm_construction_payment_correction"]
                : ["request_construction_payment_correction"]
            }),
            fetchProjectUpstreamFundFacts: vi.fn().mockResolvedValue({
              items: [
                {
                  id: "remit-1",
                  companyEntityId: "co-1",
                  affiliateCompanyContractId: "contract-1",
                  affiliateSettlementFactId: "settle-1",
                  invoiceRecordId: "inv-1",
                  evidenceReference: "建行原回单 R-001",
                  fundOpeningTreatment: "post_opening_add",
                  fundAnchorAsOfDate: "2026-08-10",
                  ...(options.factOverrides ?? {})
                }
              ]
            }),
            fetchProjectUpstreamFundReferenceOptions: vi.fn().mockResolvedValue({
              projectId: "proj-1",
              affiliateCompanyContracts: [
                { id: "contract-1", contractReference: "HT-1", contractName: "砂石供应合同", companyEntityId: "co-1", companyEntityNameSnapshot: "我方一公司" },
                { id: "contract-2", contractReference: "HT-2", contractName: "HT-2", companyEntityId: "co-2", companyEntityNameSnapshot: "我方二公司" },
                { id: "contract-3", contractReference: "HT-3", contractName: "无结算预收合同", companyEntityId: "co-2", companyEntityNameSnapshot: "我方二公司" }
              ],
              affiliateSettlements: [
                { id: "settle-1", affiliateCompanyContractId: "contract-1", periodLabel: "2026-08", amountCents: "100000" },
                { id: "settle-2-latest", affiliateCompanyContractId: "contract-2", periodLabel: "2026-09累计", amountCents: "350000" },
                { id: "settle-2-old", affiliateCompanyContractId: "contract-2", periodLabel: "历史接管期初已结", amountCents: "200000" }
              ],
              invoices: [{ id: "inv-1", invoiceCode: "001", invoiceNumber: "888", sellerName: "我方一公司", totalAmountCents: "100000" }],
              upstreamSettlements: []
            }),
            requestConstructionPaymentCorrection: requestMock,
            confirmConstructionPaymentCorrection: confirmMock
          };
        }
        if (name === "../../../components/JgBusinessHelp.vue") {
          return { default: defineComponent({ setup: () => () => h("span") }) };
        }
        if (name === "../../../components/JgStatusTag.vue") {
          return {
            default: defineComponent({
              props: ["label", "theme", "variant", "size"],
              setup(props, { slots }) {
                return () => h("span", props.label ?? slots.default?.());
              }
            })
          };
        }
        if (name === "../../../components/JgMoneyInput.vue") {
          return {
            default: defineComponent({
              inheritAttrs: false,
              setup(_, { attrs }) {
                return () => h("TInput", attrs);
              }
            })
          };
        }
        if (name === "../../../composables/useCompactViewport") {
          return { useCompactViewport: () => ref(false) };
        }
        throw new Error(`Unexpected dependency in ConstructionEnterprisePaidDrawer: ${name}`);
      });
    }

    // 1. finance_accountant -> read-only hides all 更正 buttons
    const AccDrawer = buildDrawer(["finance_accountant"]);
    const accRoot = makeNode("root");
    const accApp = testRenderer.createApp(AccDrawer, { modelValue: true, projectId: "proj-1", canConfirm: false });
    registerTDesignStubs(accApp);
    accApp.mount(accRoot);
    await flush();
    expect(collectText(accRoot)).toContain("会计只读查账视图");
    expect(findNodes(accRoot, (n) => n.tag === "TButton" && collectText(n).includes("更正"))).toHaveLength(0);
    accApp.unmount();

    // 2. finance_staff -> can correct remittance only, not downstream
    const StaffDrawer = buildDrawer(["finance_staff"]);
    const staffRoot = makeNode("root");
    const staffApp = testRenderer.createApp(StaffDrawer, { modelValue: true, projectId: "proj-1", canConfirm: false });
    registerTDesignStubs(staffApp);
    staffApp.mount(staffRoot);
    await flush();
    const staffButtons = findNodes(staffRoot, (n) => n.tag === "TButton" && collectText(n).includes("更正"));
    expect(staffButtons).toHaveLength(1);
    staffApp.unmount();

    // 3. finance_director -> full cross-correction warning + explicit checkbox + self-password confirmation
    const DirDrawer = buildDrawer(["finance_director"]);
    const dirRoot = makeNode("root");
    const dirApp = testRenderer.createApp(DirDrawer, { modelValue: true, projectId: "proj-1", canConfirm: true });
    registerTDesignStubs(dirApp);
    dirApp.mount(dirRoot);
    await flush();

    const dirCorrectionButtons = findNodes(dirRoot, (n) => n.tag === "TButton" && collectText(n).includes("更正"));
    expect(dirCorrectionButtons).toHaveLength(2);
    // Click 更正 on the first row (remit-1, affiliate_remittance_to_company)
    (dirCorrectionButtons[0]!.props.onClick as () => void)();
    await flush();

    expect(collectText(dirRoot)).toContain("对上收款资金联动影响说明");
    expect(collectText(dirRoot)).toContain("同公司仅修改金额时");

    const correctionDialog = findNodes(dirRoot, (n) => n.tag === "TDialog")[0]!;
    const requestInputs = findNodes(correctionDialog, (n) => n.tag === "TInput");
    // [0] amountYuan, [1] evidenceReference, [2] correctionReason
    (requestInputs[0]!.props["onUpdate:modelValue"] as (v: string) => void)("450.00");
    (requestInputs[2]!.props["onUpdate:modelValue"] as (v: string) => void)("银行实际扣手续费后少到 50 元");
    await flush();
    (correctionDialog.props.onConfirm as () => void)();
    await flush();

    expect(requestMock).toHaveBeenCalledWith(
      "proj-1",
      expect.objectContaining({
        sourceType: "affiliate_remittance_to_company",
        originalFactId: "remit-1",
        amountCents: "45000",
        evidenceReference: "建行原回单 R-001"
      })
    );
    expect(collectText(dirRoot)).toContain("跨「余额核对更正」预警");
    expect(collectText(dirRoot)).toContain("已核实当前余额无需回退，仅更正业务台账");

    const confirmInputs = findNodes(correctionDialog, (n) => n.tag === "TInput");
    const passwordInput = confirmInputs.find((n) => n.props.type === "password")!;
    // Attempt confirm without checking checkbox -> blocked locally without API call
    (passwordInput.props["onUpdate:modelValue"] as (v: string) => void)("director-password");
    await flush();
    (correctionDialog.props.onConfirm as () => void)();
    await flush();
    expect(confirmMock).not.toHaveBeenCalled();
    expect(collectText(dirRoot)).toContain("已核实当前余额无需回退，仅更正业务台账");

    // Check checkbox + reason + password -> confirms cleanly & clears password
    const skipCheckbox = findNodes(correctionDialog, (n) => n.tag === "TCheckbox")[0]!;
    (skipCheckbox.props["onUpdate:modelValue"] as (v: boolean) => void)(true);
    const skipReasonInput = findNodes(correctionDialog, (n) =>
      n.tag === "TInput" && String(n.props.placeholder ?? "").includes("2026-08-20")
    )[0]!;
    (skipReasonInput.props["onUpdate:modelValue"] as (v: string) => void)("已核对银行最新余额无需自动回退");
    const selfReviewInput = findNodes(correctionDialog, (n) =>
      n.tag === "TInput" &&
      n.parent?.tag === "label" &&
      collectText(n.parent).includes("自审原因")
    )[0]!;
    (selfReviewInput.props["onUpdate:modelValue"] as (v: string) => void)("财务主管核实确认");
    await flush();
    (correctionDialog.props.onConfirm as () => void)();
    await flush();

    expect(confirmMock).toHaveBeenCalledWith(
      "proj-1",
      "affiliate_remittance_to_company",
      "remit-1",
      expect.objectContaining({
        confirmationPassword: "director-password",
        selfReviewReason: "财务主管核实确认",
        skipFundBalanceOnCrossCorrection: true,
        fundBalanceSkippedReason: "已核对银行最新余额无需自动回退"
      })
    );
    expect(correctionDialog.props.visible).toBe(false);
    expect([...storageMap.values()].join(" ")).not.toContain("director-password");
    dirApp.unmount();

    // 4. comprehensive_director changing occurredAt before asOfDate must NOT send stale fundOpeningTreatment
    requestMock.mockClear();
    const compCtxMock = vi.fn();
    const CompDrawer = buildDrawer(["comprehensive_director"], { contextMock: compCtxMock });
    const compRoot = makeNode("root");
    const compApp = testRenderer.createApp(CompDrawer, { modelValue: true, projectId: "proj-1", canConfirm: false });
    registerTDesignStubs(compApp);
    compApp.mount(compRoot);
    await flush();

    const compButtons = findNodes(compRoot, (n) => n.tag === "TButton" && collectText(n).includes("更正"));
    expect(compButtons).toHaveLength(2);
    (compButtons[0]!.props.onClick as () => void)();
    await flush();

    const compDialog = findNodes(compRoot, (n) => n.tag === "TDialog")[0]!;
    const compDatePicker = findNodes(compDialog, (n) => n.tag === "TDatePicker")[0]!;
    (compDatePicker.props["onUpdate:modelValue"] as (v: string) => void)("2026-08-05");
    const compReasonInput = findNodes(compDialog, (n) => n.tag === "TInput")[2]!;
    (compReasonInput.props["onUpdate:modelValue"] as (v: string) => void)("调整到核对基准日之前");
    await flush();
    (compDialog.props.onConfirm as () => void)();
    await flush();

    expect(compCtxMock).not.toHaveBeenCalled();
    expect(requestMock).toHaveBeenCalledTimes(1);
    const compSubmittedPayload = requestMock.mock.calls[0]![1] as Record<string, unknown>;
    expect(compSubmittedPayload.occurredAt).toBe("2026-08-05");
    expect("fundOpeningTreatment" in compSubmittedPayload).toBe(false);
    compApp.unmount();

    // 5. finance_staff opening same-day included_in_opening remittance normalizes away from disabled option
    requestMock.mockClear();
    const staffSameDayCtx = vi.fn().mockResolvedValue(
      makeContext({
        asOfDate: "2026-08-10",
        occurredOn: "2026-08-10",
        canRegisterHistorical: false,
        canRegisterPostOpening: true,
        allowedTreatments: ["post_opening_add"],
        recommendedTreatment: "post_opening_add"
      })
    );
    const SameDayStaffDrawer = buildDrawer(["finance_staff"], {
      contextMock: staffSameDayCtx,
      paidOccurredAt: "2026-08-10T00:00:00.000Z",
      factOverrides: {
        occurredAt: "2026-08-10T00:00:00.000Z",
        fundOpeningTreatment: "included_in_opening"
      }
    });
    const sameDayRoot = makeNode("root");
    const sameDayApp = testRenderer.createApp(SameDayStaffDrawer, { modelValue: true, projectId: "proj-1", canConfirm: false });
    registerTDesignStubs(sameDayApp);
    sameDayApp.mount(sameDayRoot);
    await flush();

    const sameDayButtons = findNodes(sameDayRoot, (n) => n.tag === "TButton" && collectText(n).includes("更正"));
    expect(sameDayButtons).toHaveLength(1);
    (sameDayButtons[0]!.props.onClick as () => void)();
    await flush();

    const sameDayDialog = findNodes(sameDayRoot, (n) => n.tag === "TDialog")[0]!;
    const sameDayReasonInput = findNodes(sameDayDialog, (n) => n.tag === "TInput")[2]!;
    (sameDayReasonInput.props["onUpdate:modelValue"] as (v: string) => void)("同日改为核对后实收");
    await flush();
    (sameDayDialog.props.onConfirm as () => void)();
    await flush();

    expect(staffSameDayCtx).toHaveBeenCalledWith("co-1", "2026-08-10");
    expect(requestMock).toHaveBeenCalledWith(
      "proj-1",
      expect.objectContaining({
        occurredAt: "2026-08-10",
        fundOpeningTreatment: "post_opening_add"
      })
    );
    sameDayApp.unmount();

    // 6. Switching contract in correction drawer auto-binds latest settlement, removes empty-invoice alert, and allows zero-settlement + zero-invoice submission
    requestMock.mockClear();
    const SwitchDrawer = buildDrawer(["finance_director"]);
    const switchRoot = makeNode("root");
    const switchApp = testRenderer.createApp(SwitchDrawer, { modelValue: true, projectId: "proj-1", canConfirm: true });
    registerTDesignStubs(switchApp);
    switchApp.mount(switchRoot);
    await flush();

    const switchButtons = findNodes(switchRoot, (n) => n.tag === "TButton" && collectText(n).includes("更正"));
    (switchButtons[0]!.props.onClick as () => void)();
    await flush();

    const switchDialog = findNodes(switchRoot, (n) => n.tag === "TDialog")[0]!;
    const switchSelects = findNodes(switchDialog, (n) => n.tag === "TSelect");
    // Only 2 selects now: contract & optional invoice (settlement is readonly auto-bound)
    expect(switchSelects).toHaveLength(2);
    expect(switchSelects[0]!.props.options).toEqual([
      { label: "我方一公司 · HT-1 · 砂石供应合同", value: "contract-1" },
      { label: "我方二公司 · HT-2", value: "contract-2" },
      { label: "我方二公司 · HT-3 · 无结算预收合同", value: "contract-3" }
    ]);
    expect(collectText(switchDialog)).toContain("最新累计结算：2026-08 · ¥1,000.00");
    expect(collectText(switchDialog)).not.toContain("发票管理");

    // Switch to contract-2 (co-2, 2 settlements, no invoices) -> auto-binds latest settlement & clears stale invoice, submits without invoice
    (switchSelects[0]!.props["onUpdate:modelValue"] as (v: string) => void)("contract-2");
    await flush();
    const afterDrawerSwitchSelects = findNodes(switchDialog, (n) => n.tag === "TSelect");
    expect(afterDrawerSwitchSelects[1]!.props.modelValue).toBe("");
    expect(collectText(switchDialog)).toContain("最新累计结算：2026-09累计 · ¥3,500.00");
    expect(collectText(switchDialog)).not.toContain("请先在「发票管理」录入");

    const switchReasonInput = findNodes(switchDialog, (n) => n.tag === "TInput")[2]!;
    (switchReasonInput.props["onUpdate:modelValue"] as (v: string) => void)("切换至二公司合同");
    await flush();
    (switchDialog.props.onConfirm as () => void)();
    await flush();
    expect(requestMock).toHaveBeenCalledTimes(1);
    const switchPayload = requestMock.mock.calls[0]![1] as Record<string, unknown>;
    expect(switchPayload).toEqual(
      expect.objectContaining({
        affiliateCompanyContractId: "contract-2",
        affiliateSettlementFactId: "settle-2-latest",
        invoiceRecordId: null
      })
    );
    switchApp.unmount();

    // 7. Switching to contract-3 (no settlements, no invoices) explicitly clears affiliateSettlementFactId & invoiceRecordId with null
    requestMock.mockClear();
    const PrepayDrawer = buildDrawer(["finance_director"]);
    const prepayRoot = makeNode("root");
    const prepayApp = testRenderer.createApp(PrepayDrawer, { modelValue: true, projectId: "proj-1", canConfirm: true });
    registerTDesignStubs(prepayApp);
    prepayApp.mount(prepayRoot);
    await flush();

    const prepayButtons = findNodes(prepayRoot, (n) => n.tag === "TButton" && collectText(n).includes("更正"));
    (prepayButtons[0]!.props.onClick as () => void)();
    await flush();

    const prepayDialog = findNodes(prepayRoot, (n) => n.tag === "TDialog")[0]!;
    const prepaySelects = findNodes(prepayDialog, (n) => n.tag === "TSelect");
    (prepaySelects[0]!.props["onUpdate:modelValue"] as (v: string) => void)("contract-3");
    await flush();
    expect(collectText(prepayDialog)).toContain("暂无已生效结算（按预收/无结算工程款直接入账）");

    const prepayReasonInput = findNodes(prepayDialog, (n) => n.tag === "TInput")[2]!;
    (prepayReasonInput.props["onUpdate:modelValue"] as (v: string) => void)("切换至无结算预收合同");
    await flush();
    (prepayDialog.props.onConfirm as () => void)();
    await flush();
    expect(requestMock).toHaveBeenCalledTimes(1);
    const prepayDrawerPayload = requestMock.mock.calls[0]![1] as Record<string, unknown>;
    expect(prepayDrawerPayload).toEqual(
      expect.objectContaining({
        affiliateCompanyContractId: "contract-3",
        affiliateSettlementFactId: null,
        invoiceRecordId: null
      })
    );
    prepayApp.unmount();

    // 8. Staying on same contract-1 and explicitly clearing optional invoice sends invoiceRecordId: null while keeping latest settlement
    requestMock.mockClear();
    const ClearInvoiceDrawer = buildDrawer(["finance_director"]);
    const clearInvRoot = makeNode("root");
    const clearInvApp = testRenderer.createApp(ClearInvoiceDrawer, { modelValue: true, projectId: "proj-1", canConfirm: true });
    registerTDesignStubs(clearInvApp);
    clearInvApp.mount(clearInvRoot);
    await flush();

    const clearInvButtons = findNodes(clearInvRoot, (n) => n.tag === "TButton" && collectText(n).includes("更正"));
    (clearInvButtons[0]!.props.onClick as () => void)();
    await flush();

    const clearInvDialog = findNodes(clearInvRoot, (n) => n.tag === "TDialog")[0]!;
    const clearInvSelects = findNodes(clearInvDialog, (n) => n.tag === "TSelect");
    // Simulate TSelect clearable emitting undefined / empty string
    (clearInvSelects[1]!.props["onUpdate:modelValue"] as (v: unknown) => void)(undefined);
    const clearInvReasonInput = findNodes(clearInvDialog, (n) => n.tag === "TInput")[2]!;
    (clearInvReasonInput.props["onUpdate:modelValue"] as (v: string) => void)("原发票误挂需解除关联");
    await flush();
    (clearInvDialog.props.onConfirm as () => void)();
    await flush();
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock.mock.calls[0]![1]).toEqual(
      expect.objectContaining({
        affiliateCompanyContractId: "contract-1",
        affiliateSettlementFactId: "settle-1",
        invoiceRecordId: null
      })
    );
    clearInvApp.unmount();
  });

  it("ProjectOperatingOverviewPage enforces accountant readonly, auto-binds latest settlement, allows optional settlement/invoice, and removes invoice-management alert", () => {
    const overviewSource = fs.readFileSync(
      path.join(srcRoot, "pages/projects/ProjectOperatingOverviewPage.vue"),
      "utf8"
    );
    expect(overviewSource).toContain("useUpwardRemittanceFundLinkage");
    expect(overviewSource).toContain("canRecordUpwardRemittance");
    expect(overviewSource).toContain("isAccountantReadonly");
    expect(overviewSource).toContain("canWriteUpstreamFunds");
    expect(overviewSource).toContain("canRecordConstructionDeductions");
    expect(overviewSource).toContain('actorRoleSet.value.has("finance_staff")');
    expect(overviewSource).toContain('option.value === "affiliate_remittance_to_company"');
    expect(overviewSource).toContain("evidenceReference");
    expect(overviewSource).toContain("fundOpeningTreatment");
    expect(overviewSource).toContain("formatAffiliateCompanyContractLabel");
    expect(overviewSource).toContain("affiliateSettlementSelectOptions.value[0]?.value ?? \"\"");
    expect(overviewSource).not.toContain("upwardRemittanceInvoiceMissing");
    expect(overviewSource).not.toContain("请先在「发票管理」录入后再登记到账");
    expect(overviewSource).not.toContain("requiredText(\n              form.affiliateSettlementFactId");
    expect(overviewSource).not.toContain("requiredText(form.invoiceRecordId");
    expect(overviewSource).not.toMatch(/localStorage\.setItem\([^)]*Password/i);

    // Ensure submitReceipt calls loadOverview() BEFORE finishReceiptSubmission(...) in both paths so receiptMessage is preserved
    const retryFinishMatches = overviewSource.match(
      /await loadOverview\(\);\s*\n\s*finishReceiptSubmission\(/gu
    );
    expect(retryFinishMatches).toHaveLength(2);
  });
});
