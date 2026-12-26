import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createStoreRegistry, setActiveStoreRegistry } from "../stores/reactive-store";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it } from "vitest";
import type { ActiveSessionItem } from "../api/auth-sessions.api";
import type { CounterpartyStatementReadModel } from "../api/counterparty-statement.api";
import type { SystemHealthOverviewReadModel } from "../api/system-health.api";
import JgIdleLockDialog from "./JgIdleLockDialog.vue";
import JgSystemHealthCard from "./JgSystemHealthCard.vue";
import { canGenerateCounterpartyStatementEligibility } from "../pages/contracts/contract-detail.config";
import ContractCounterpartyStatementDialog from "../pages/contracts/components/ContractCounterpartyStatementDialog.vue";
import JgActiveSessionsPanel from "../pages/settings/components/JgActiveSessionsPanel.vue";
import { readonlyConfigGroups } from "../pages/settings/system-governance-readonly.config";

const stubs = {
  TCard: defineComponent({
    props: { title: { type: String, default: "" } },
    setup(props, { slots }) {
      return () => h("section", { class: "t-card-stub" }, [h("header", [props.title, slots.actions?.()]), slots.default?.()]);
    }
  }),
  TTag: defineComponent({
    props: { theme: { type: String, default: "default" } },
    setup(props, { slots }) {
      return () => h("span", { class: `t-tag-stub t-tag--${props.theme}` }, slots.default?.());
    }
  }),
  TAlert: defineComponent({
    props: { theme: { type: String, default: "info" }, title: { type: String, default: "" }, message: { type: String, default: "" } },
    setup(props, { slots }) {
      return () => h("div", { class: `t-alert-stub t-alert--${props.theme}` }, [props.title, props.message, slots.operation?.()]);
    }
  }),
  TButton: defineComponent({
    setup(_, { slots }) {
      return () => h("span", { class: "t-button-stub" }, slots.default?.());
    }
  }),
  TInput: defineComponent({
    props: { modelValue: { type: String, default: "" }, placeholder: { type: String, default: "" } },
    setup(props) {
      return () => h("span", { class: "t-input-stub", "data-placeholder": props.placeholder });
    }
  }),
  TDatePicker: defineComponent({
    props: { modelValue: { type: String, default: "" } },
    setup(props) {
      return () => h("span", { class: "t-date-picker-stub" }, props.modelValue);
    }
  }),
  TSkeleton: defineComponent({
    setup() {
      return () => h("div", { class: "t-skeleton-stub" });
    }
  }),
  TDialog: defineComponent({
    props: { visible: { type: Boolean, default: false }, header: { type: String, default: "" } },
    setup(props, { slots }) {
      return () =>
        props.visible
          ? h("div", { class: "t-dialog-stub" }, [h("h2", props.header), slots.default?.()])
          : null;
    }
  }),
  TTable: defineComponent({
    props: {
      data: { type: Array, default: () => [] },
      columns: { type: Array, default: () => [] }
    },
    setup(props, { slots }) {
      return () =>
        h(
          "div",
          { class: "t-table-stub" },
          (props.data as Array<Record<string, unknown>>).map((row, idx) =>
            h(
              "div",
              { class: "t-table-row", key: idx },
              (props.columns as Array<{ colKey: string }>).map((col) =>
                slots[col.colKey]
                  ? slots[col.colKey]!({ row })
                  : h("span", String(row[col.colKey] ?? ""))
              )
            )
          )
        );
    }
  })
};

function mountForSsr(component: object, props: Record<string, unknown>) {
  const app = createSSRApp({
    render: () => h(component, props)
  });
  app.use(createStoreRegistry());
  for (const [name, stub] of Object.entries(stubs)) {
    app.component(name, stub);
  }
  return renderToString(app);
}

beforeEach(() => {
  setActiveStoreRegistry(createStoreRegistry());
});

describe("M4 Governance & Statement UI components", () => {
  it("renders JgSystemHealthCard with health indicators, write freeze warning, and clean Chinese labels", async () => {
    const sample: SystemHealthOverviewReadModel = {
      checkedAt: "2026-12-10T10:00:00.000Z",
      overallStatus: "healthy",
      api: {
        status: "ok",
        uptimeSeconds: 7200,
        startedAt: "2026-12-10T08:00:00.000Z",
        nodeVersion: "v20.18.0",
        memory: { rssMb: 182.4, heapUsedMb: 96.2, heapTotalMb: 128.0 },
        backgroundWorkersEnabled: true
      },
      database: {
        status: "ok",
        latencyMs: 3,
        appliedMigrationCount: 386,
        latestMigrationName: "20261210170000_baseline"
      },
      outbox: { status: "ok", pendingCount: 0, failedCount: 0 },
      backupAndDrill: {
        status: "ok",
        lastBackupAt: "2026-12-10T03:00:00.000Z",
        lastBackupStatus: "ok",
        lastBackupSizeBytes: 1024000,
        lastRestoreDrillAt: "2026-12-01T04:00:00.000Z",
        lastRestoreDrillStatus: "passed",
        lastRestoreDrillSummary: "月度 COS 恢复演练通过",
        certDaysRemaining: 75,
        diskUsedPercent: 34,
        summary: "月度 COS 恢复演练通过"
      },
      security: { status: "ok", windowDays: 7, massDownloadAlertCount: 0, failedLoginCount: 1 },
      writeFreeze: { active: false, modules: [] },
      indicators: [
        {
          key: "database",
          label: "数据库连接与基线",
          status: "ok",
          statusLabel: "连接正常",
          value: "延迟 3 ms",
          detail: "已应用 386 项结构升级"
        }
      ]
    };

    const html = await mountForSsr(JgSystemHealthCard, { preloaded: sample });
    expect(html).toContain("系统运行健康体检");
    expect(html).toContain("全项正常");
    expect(html).toContain("数据库连接与基线");
    expect(html).toContain("延迟 3 ms");
    expect(html).toContain("已应用 386 项结构升级");
  });

  it("renders JgActiveSessionsPanel with current device tag and 1-click remote logout button", async () => {
    const sessions: ActiveSessionItem[] = [
      {
        id: "sess-1",
        deviceLabel: "Chrome / macOS",
        ipAddress: "118.112.1.2",
        loginAt: "2026-12-10T01:00:00.000Z",
        lastActiveAt: "2026-12-10T09:00:00.000Z",
        expiresAt: "2026-12-17T09:00:00.000Z",
        isCurrent: true
      },
      {
        id: "sess-2",
        deviceLabel: "Safari / iOS",
        ipAddress: "183.221.3.4",
        loginAt: "2026-12-09T05:00:00.000Z",
        lastActiveAt: "2026-12-09T12:00:00.000Z",
        expiresAt: "2026-12-16T12:00:00.000Z",
        isCurrent: false
      }
    ];

    const html = await mountForSsr(JgActiveSessionsPanel, { preloaded: sessions });
    expect(html).toContain("登录设备与在线会话");
    expect(html).toContain("Chrome / macOS");
    expect(html).toContain("当前设备");
    expect(html).toContain("118.112.1.2");
    expect(html).toContain("Safari / iOS");
    expect(html).toContain("183.221.3.4");
  });

  it("renders JgIdleLockDialog with masked phone, unlock action, and safe logout action", async () => {
    const html = await mountForSsr(JgIdleLockDialog, {
      visible: true,
      userName: "张财务",
      userPhone: "13800138888"
    });
    expect(html).toContain("屏幕已自动锁定");
    expect(html).toContain("张财务");
    expect(html).toContain("138****8888");
    expect(html).toContain("解锁继续工作");
    expect(html).toContain("安全退出登录");
  });

  it("renders ContractCounterpartyStatementDialog with official paper layout, invoice breakdown, presets, and dual-seal confirmation", async () => {
    const statement: CounterpartyStatementReadModel = {
      statementNo: "DZD-HT-2026-018-20261210",
      asOfDate: "2026-12-10",
      generatedAt: "2026-12-10T10:00:00.000Z",
      projectId: "proj-1",
      projectName: "成都高新示范项目",
      projectCode: "JGXM-001",
      contractId: "contract-1",
      contractCode: "HT-2026-018",
      contractName: "钢筋采购合同",
      contractRelationship: "downstream",
      partyA: "四川建工建设有限公司",
      partyB: "四川华兴建材有限公司",
      hasRetentionWithheld: false,
      summary: {
        baseContractAmountCents: "10000000",
        baseContractAmountYuan: "100000.00",
        baseContractAmountDisplay: "100,000.00",
        supplementalTotalDeltaCents: "2500000",
        supplementalTotalDeltaYuan: "25000.00",
        supplementalTotalDeltaDisplay: "+25,000.00",
        effectiveContractAmountCents: "12500000",
        effectiveContractAmountYuan: "125000.00",
        effectiveContractAmountDisplay: "125,000.00",
        cumulativeEffectiveSettlementCents: "10000000",
        cumulativeEffectiveSettlementYuan: "100000.00",
        cumulativeEffectiveSettlementDisplay: "100,000.00",
        cumulativePayableCents: "10000000",
        cumulativePayableYuan: "100000.00",
        cumulativePayableDisplay: "100,000.00",
        retentionWithheldCents: "0",
        retentionWithheldYuan: "0.00",
        retentionWithheldDisplay: "0.00",
        cumulativePaidCents: "6500000",
        cumulativePaidYuan: "65000.00",
        cumulativePaidDisplay: "65,000.00",
        refundedCents: "0",
        refundedYuan: "0.00",
        refundedDisplay: "0.00",
        receivedInvoiceCents: "5000000",
        receivedInvoiceYuan: "50000.00",
        receivedInvoiceDisplay: "50,000.00",
        missingInvoiceCents: "1500000",
        missingInvoiceYuan: "15000.00",
        missingInvoiceDisplay: "15,000.00",
        unbilledSettledCents: "5000000",
        unbilledSettledYuan: "50000.00",
        unbilledSettledDisplay: "50,000.00",
        payableUnpaidCents: "3500000",
        payableUnpaidYuan: "35000.00",
        payableUnpaidDisplay: "35,000.00",
        payableUnpaidUppercase: "叁万伍仟元整",
        isOverpaid: false,
        remainingContractAmountCents: "6000000",
        remainingContractAmountYuan: "60000.00",
        remainingContractAmountDisplay: "60,000.00"
      },
      supplementalAgreements: [
        {
          sequenceNo: 1,
          summary: "增加钢筋加工补充协议",
          amountDeltaCents: "2500000",
          amountDeltaYuan: "25000.00",
          amountDeltaDisplay: "+25,000.00",
          confirmedAt: "2026-06-15"
        }
      ],
      settlements: [
        {
          id: "set-1",
          code: "JS-2026-001",
          periodLabel: "第一期进度结算",
          source: "system",
          effectiveDate: "2026-08-01",
          amountCents: "10000000",
          amountYuan: "100000.00",
          amountDisplay: "100,000.00"
        }
      ],
      payments: [
        {
          id: "exec-1",
          paidDate: "2026-09-15",
          payerCompanyName: "四川建工建设有限公司",
          paymentMethodSummary: "银行转账",
          amountCents: "6500000",
          amountYuan: "65000.00",
          amountDisplay: "65,000.00",
          source: "payment_execution"
        }
      ],
      invoices: [
        {
          id: "inv-1",
          issueDate: "2026-09-18",
          invoiceNumber: "26512000000011223344",
          invoiceTypeLabel: "增值税专用发票",
          taxRateDisplay: "13%",
          amountCents: "5000000",
          amountYuan: "50000.00",
          amountDisplay: "50,000.00"
        }
      ],
      basisNote: "本对账单按截至 2026-12-10 双方已生效单据与实际资金往来汇总编制。"
    };

    const html = await mountForSsr(ContractCounterpartyStatementDialog, {
      visible: true,
      contractKey: "contract-1",
      preloaded: statement
    });
    expect(html).toContain("工程款对账单");
    expect(html).not.toContain("工 程 款 对 账 单");
    expect(html).toContain("jg-date-text");
    expect(html).toContain("jg-statement-seal-date__blank");
    expect(html).not.toContain("____年__月__日");
    expect(html).toContain("DZD-HT-2026-018-20261210");
    expect(html).toContain("叁万伍仟元整");
    expect(html).toContain("导出正式 PDF");
    expect(html).toContain("附已收发票明细");
    expect(html).toContain("上月末");
    expect(html).toContain("上年末");
    expect(html).toContain("26512000000011223344");
    expect(html).toContain("对账口径与双方确认声明");
    expect(html).toContain("甲方核对确认（盖章）");
    expect(html).toContain("乙方核对确认（盖章）");
    expect(html).not.toContain("已上传凭证");
    expect(html).not.toContain("待补凭证");

    const dialogSource = readFileSync(
      fileURLToPath(new URL("../pages/contracts/components/ContractCounterpartyStatementDialog.vue", import.meta.url)),
      "utf8"
    );
    expect(dialogSource).toContain("letter-spacing: 0.35em;");
    expect(dialogSource).toContain('"Noto Serif CJK SC", "Source Han Serif SC"');
    expect(dialogSource).toContain("<JgDateText");
    expect(dialogSource).toMatch(/\.jg-statement-seal-footer\s*\{[^}]*flex-wrap:\s*wrap;/);
    expect(dialogSource).toMatch(/\.jg-statement-summary-cell dd\s*\{\s*align-items:\s*flex-start;/);
  });

  it("removes retired 小程序登录 wording from system governance readonly config", () => {
    const serialized = JSON.stringify(readonlyConfigGroups);
    expect(serialized).not.toContain("小程序登录");
    expect(serialized).toContain("移动端访问");
  });

  it("mounts JgActiveSessionsPanel strictly once in SettingsPage and enforces 44px mobile tap targets", () => {
    const settingsSource = readFileSync(
      fileURLToPath(new URL("../pages/settings/SettingsPage.vue", import.meta.url)),
      "utf8"
    );
    const panelMounts = settingsSource.match(/<JgActiveSessionsPanel\b/g) ?? [];
    expect(panelMounts).toHaveLength(1);

    const panelSource = readFileSync(
      fileURLToPath(new URL("../pages/settings/components/JgActiveSessionsPanel.vue", import.meta.url)),
      "utf8"
    );
    expect(panelSource).toContain("jg-session-revoke-others-btn");
    expect(panelSource).toMatch(/\.jg-session-action-btn,\s*\.jg-session-revoke-others-btn\s*\{\s*min-height:\s*44px;/);
  });

  it("gates idle lock bypasses (Cmd/Ctrl+K, inert shell, 401 redirect, user-switch reset) and statement role visibility", () => {
    const layoutSource = readFileSync(
      fileURLToPath(new URL("../app/AdminLayout.vue", import.meta.url)),
      "utf8"
    );
    expect(layoutSource).toContain(':disabled="screenLocked"');
    expect(layoutSource).toContain(':inert="navigationOpen || screenLocked ? true : undefined"');
    expect(layoutSource).toContain('v-else-if="!screenLocked && auth.isAuthenticated"');
    expect(layoutSource).toContain(':mode="lockDialogMode"');
    expect(layoutSource).toContain("if (previousUserId && !explicitLogoutInFlight && route.path !== \"/login\")");
    expect(layoutSource).toContain("if (previousUserId && previousUserId !== userId)");

    const paletteSource = readFileSync(
      fileURLToPath(new URL("./JgCommandPalette.vue", import.meta.url)),
      "utf8"
    );
    expect(paletteSource).toContain("disabled?: boolean;");
    expect(paletteSource).toContain("if (props.disabled)");
    expect(paletteSource).toContain("props.visible && !props.disabled");
    expect(paletteSource).toContain(':visible="isPaletteOpen"');

    const idleDialogSource = readFileSync(
      fileURLToPath(new URL("./JgIdleLockDialog.vue", import.meta.url)),
      "utf8"
    );
    expect(idleDialogSource).toContain("error instanceof AuthRequestError && error.status === 401");
    expect(idleDialogSource).toContain('emit("logout")');

    // Counterparty statement button role gate mirrors backend RBAC
    for (const allowed of [
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "finance_director",
      "finance_accountant",
      "finance_staff",
      "comprehensive_director",
      "project_manager"
    ] as const) {
      expect(canGenerateCounterpartyStatementEligibility([allowed])).toBe(true);
    }
    for (const denied of [
      "contract_staff",
      "contract_director",
      "super_admin",
      "employee",
      "budget_staff"
    ] as const) {
      expect(canGenerateCounterpartyStatementEligibility([denied])).toBe(false);
    }
  });
});
