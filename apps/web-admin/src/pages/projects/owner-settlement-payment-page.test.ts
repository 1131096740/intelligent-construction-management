import { readFileSync } from "node:fs";
import { effectScope, nextTick, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import OwnerSettlementPaymentPage from "./OwnerSettlementPaymentPage.vue";
import type { OwnerSettlementPaymentOverview } from "../../api/owner-ledger.api";

const runtime = vi.hoisted(() => ({
  fetchProjects: vi.fn(),
  fetchOwnerSettlementPayments: vi.fn(),
  fetchProjectOperatingProfile: vi.fn(),
  fetchUpwardRemittanceCompanyContext: vi.fn(),
  uploadProjectOwnerSettlementFile: vi.fn(),
  recordProjectOwnerSettlement: vi.fn(),
  uploadOwnerPaymentVoucher: vi.fn(),
  recordOwnerPaymentEntry: vi.fn(),
  getPrivateFileDownloadTicketCapability: vi.fn(),
  downloadPrivateFileByTicket: vi.fn(),
  openBlobInNewTab: vi.fn(),
  toastSuccess: vi.fn(),
  routerReplace: vi.fn(),
  route: {
    path: "/业主结算与收款",
    hash: "",
    query: {} as Record<string, string>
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
      replace: runtime.routerReplace
    })
  };
});

vi.mock("../../api/core-flow-read.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/core-flow-read.api")>();
  return {
    ...original,
    fetchProjects: runtime.fetchProjects
  };
});

vi.mock("../../api/private-file.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/private-file.api")>();
  return {
    ...original,
    getPrivateFileDownloadTicketCapability: runtime.getPrivateFileDownloadTicketCapability,
    downloadPrivateFileByTicket: runtime.downloadPrivateFileByTicket
  };
});

vi.mock("../../api/owner-ledger.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/owner-ledger.api")>();
  return {
    ...original,
    fetchOwnerSettlementPayments: runtime.fetchOwnerSettlementPayments,
    uploadOwnerPaymentVoucher: runtime.uploadOwnerPaymentVoucher,
    recordOwnerPaymentEntry: runtime.recordOwnerPaymentEntry
  };
});

vi.mock("../../api/project-operating.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/project-operating.api")>();
  return {
    ...original,
    uploadProjectOwnerSettlementFile: runtime.uploadProjectOwnerSettlementFile,
    recordProjectOwnerSettlement: runtime.recordProjectOwnerSettlement
  };
});

vi.mock("../../api/project-operating-profile.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/project-operating-profile.api")>();
  return {
    ...original,
    fetchProjectOperatingProfile: runtime.fetchProjectOperatingProfile
  };
});

vi.mock("../../api/fund-account.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/fund-account.api")>();
  return {
    ...original,
    fetchUpwardRemittanceCompanyContext: runtime.fetchUpwardRemittanceCompanyContext
  };
});

vi.mock("../../lib/new-tab-navigation", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/new-tab-navigation")>();
  return {
    ...original,
    openBlobInNewTab: runtime.openBlobInNewTab
  };
});

vi.mock("../../lib/feedback-toast", () => ({
  toastSuccess: runtime.toastSuccess,
  toastWarning: vi.fn(),
  toastError: vi.fn()
}));

runtime.route = reactive(runtime.route);

function createOverview(
  overrides: Partial<OwnerSettlementPaymentOverview> = {}
): OwnerSettlementPaymentOverview {
  return {
    projectId: "project-1",
    projectName: "昆明示范项目",
    operatingLedgerEffectiveDate: "2026-06-01",
    defaultOwnerName: "昆明市某建设投资有限公司",
    summary: {
      ownerSettledTotalYuan: "1000000.0000",
      ownerPaidTotalYuan: "685000.0000",
      ownerReceivableYuan: "315000.0000",
      downstreamInBookSettledYuan: "600000.0000",
      downstreamOffBookSettledYuan: "250000.0000",
      downstreamTotalSettledYuan: "850000.0000",
      settlementVarianceYuan: "150000.0000",
      isOverSettled: false,
      downstreamInBookPaidYuan: "450000.0000",
      downstreamOffBookPaidYuan: "150000.0000",
      downstreamTotalPaidYuan: "600000.0000",
      paymentVarianceYuan: "85000.0000",
      isOverPaid: false
    },
    settlements: [
      {
        id: "s-1",
        periodLabel: "2025年历史累计结算",
        ownerName: "昆明市某建设投资有限公司",
        settledAt: "2025-12-31",
        amountYuan: "600000.0000",
        remark: "历史期次补录",
        voucherFileId: "file-s-1",
        voucherFileName: "历史结算确认单.pdf",
        recordedByUserId: "u-1",
        recordedByName: "张三",
        recordedAt: "2026-12-16T08:00:00.000Z",
        isHistorical: true,
        sourceType: "owner_settlement_entry"
      }
    ],
    payments: [
      {
        id: "p-1",
        periodLabel: "第1期到账",
        ownerName: "昆明市某建设投资有限公司",
        paidAt: "2026-01-15",
        amountYuan: "685000.0000",
        remark: "银行回单",
        voucherFileId: "file-p-1",
        voucherFileName: "回单.png",
        recordedByUserId: "u-2",
        recordedByName: "李四",
        recordedAt: "2026-12-16T09:00:00.000Z",
        isHistorical: true,
        sourceType: "project_upstream_fund_fact",
        status: "confirmed"
      }
    ],
    actions: {
      canRecordSettlement: true,
      canRecordPayment: true,
      canReverseSettlement: true
    },
    ...overrides
  };
}

function setupPage() {
  const scope = effectScope();
  const exposed: Record<string, unknown> = {};
  scope.run(() => {
    const setup = OwnerSettlementPaymentPage.setup as (
      props: Record<string, never>,
      ctx: {
        expose: (record: Record<string, unknown>) => void;
        attrs: Record<string, never>;
        slots: Record<string, never>;
        emit: () => void;
      }
    ) => unknown;
    setup(
      {},
      {
        expose: (record) => Object.assign(exposed, record),
        attrs: {},
        slots: {},
        emit: () => undefined
      }
    );
  });
  return { scope, state: exposed };
}

describe("OwnerSettlementPaymentPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(runtime.route.query)) {
      delete runtime.route.query[key];
    }
    runtime.fetchProjects.mockResolvedValue([
      { id: "project-1", code: "PRJ-01", name: "昆明示范项目" },
      { id: "project-2", code: "PRJ-02", name: "曲靖二期项目" }
    ]);
    runtime.fetchOwnerSettlementPayments.mockResolvedValue(createOverview());
    runtime.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "project-1",
      contractingMode: "external_construction_enterprise",
      operatingLedgerEffectiveDate: "2026-06-01",
      takeoverCompletedDate: null,
      takeoverStatus: "operating_with_takeover",
      canManage: true,
      canManageMasterData: true,
      constructionEnterprise: {
        assignmentId: "assign-1",
        businessPartyId: "bp-1",
        businessPartyVersionId: "bpv-1",
        name: "外部施工甲",
        creditCode: null,
        effectiveFrom: "2026-01-01",
        lockedAt: null,
        isLocked: true
      },
      generalContractorCompany: null,
      participatingCompanies: []
    });
    runtime.fetchUpwardRemittanceCompanyContext.mockResolvedValue({
      companyEntityId: "co-gc",
      companyName: "云南自营总包有限公司",
      companyActive: true,
      accountId: "acc-gc",
      scopeKey: "company:co-gc",
      hasOpening: true,
      currentRegistrationId: "reg-gc",
      asOfDate: "2026-06-01",
      balanceKnown: true,
      balanceYuan: "500000.0000",
      pendingReview: false,
      occurredOn: "2026-08-01",
      canRegisterPostOpening: true,
      canRegisterHistorical: true,
      allowedTreatments: ["post_opening_add", "included_in_opening"],
      recommendedTreatment: "post_opening_add",
      blockedReason: null
    });
    runtime.uploadProjectOwnerSettlementFile.mockResolvedValue({
      id: "uploaded-s-1",
      fileName: "第5期结算单.pdf"
    });
    runtime.recordProjectOwnerSettlement.mockResolvedValue({
      id: "s-new",
      amountYuan: "-50000.0000",
      periodLabel: "第5期核减",
      remark: "冲减多计工程量",
      settledAt: "2025-12-20",
      ownerName: "昆明市某建设投资有限公司",
      isHistorical: true
    });
    runtime.uploadOwnerPaymentVoucher.mockResolvedValue({
      id: "uploaded-p-1",
      fileName: "银行回单.png"
    });
    runtime.recordOwnerPaymentEntry.mockResolvedValue({
      id: "p-new",
      ownerName: "昆明市某建设投资有限公司",
      paidAt: "2026-02-01",
      amountYuan: "200000.00",
      periodLabel: "第5期进度款到账",
      remark: null,
      voucherFileId: "uploaded-p-1",
      status: "confirmed",
      isHistorical: true,
      recordedAt: "2026-12-16T10:00:00.000Z"
    });
    runtime.getPrivateFileDownloadTicketCapability.mockResolvedValue({
      availableActions: ["create_private_file_download_ticket"],
      action: { key: "create_private_file_download_ticket", enabled: true }
    });
    runtime.downloadPrivateFileByTicket.mockResolvedValue({
      blob: new Blob(["pdf"], { type: "application/pdf" }),
      fileName: "历史结算确认单.pdf",
      mimeType: "application/pdf"
    });
  });

  it("auto-selects project from ?projectId query and renders normal comparison & collection rate cards", async () => {
    runtime.route.query.projectId = "project-2";
    runtime.fetchOwnerSettlementPayments.mockResolvedValueOnce(
      createOverview({ projectId: "project-2", projectName: "曲靖二期项目" })
    );

    const { scope, state } = setupPage();
    try {
      await (state.loadProjects as () => Promise<void>)();

      expect((state.selectedProjectId as { value: string }).value).toBe("project-2");
      expect(runtime.fetchOwnerSettlementPayments).toHaveBeenCalledWith("project-2");

      const settlementCard = (
        state.settlementControlCard as {
          value: {
            ownerTotal: string;
            downstreamTotal: string;
            downstreamBreakdown: string;
            isOver: boolean;
            badgeTheme: string;
            badgeText: string;
          };
        }
      ).value;
      expect(settlementCard.isOver).toBe(false);
      expect(settlementCard.badgeTheme).toBe("success");
      expect(settlementCard.badgeText).toBe("未超结 · 结余 ¥150,000.00");
      expect(settlementCard.downstreamBreakdown).toBe("含表内 ¥600,000.00 + 表外 ¥250,000.00");

      const paymentCard = (
        state.paymentControlCard as {
          value: { isOver: boolean; badgeTheme: string; badgeText: string };
        }
      ).value;
      expect(paymentCard.isOver).toBe(false);
      expect(paymentCard.badgeTheme).toBe("success");
      expect(paymentCard.badgeText).toBe("未超付 · 结余 ¥85,000.00");

      const receivableCard = (
        state.receivableProgressCard as {
          value: {
            isPrepaid: boolean;
            balanceLabel: string;
            balanceValue: string;
            collectionRateText: string;
          };
        }
      ).value;
      expect(receivableCard.isPrepaid).toBe(false);
      expect(receivableCard.balanceLabel).toBe("业主未付余额");
      expect(receivableCard.balanceValue).toBe("¥315,000.00");
      expect(receivableCard.collectionRateText).toBe("已回款 68.5%");
    } finally {
      scope.stop();
    }
  });

  it("renders red over-settled, red over-paid, and owner prepaid states clearly", async () => {
    runtime.fetchOwnerSettlementPayments.mockResolvedValueOnce(
      createOverview({
        summary: {
          ownerSettledTotalYuan: "500000.0000",
          ownerPaidTotalYuan: "620000.0000",
          ownerReceivableYuan: "-120000.0000",
          downstreamInBookSettledYuan: "450000.0000",
          downstreamOffBookSettledYuan: "200000.0000",
          downstreamTotalSettledYuan: "650000.0000",
          settlementVarianceYuan: "-150000.0000",
          isOverSettled: true,
          downstreamInBookPaidYuan: "500000.0000",
          downstreamOffBookPaidYuan: "200000.0000",
          downstreamTotalPaidYuan: "700000.0000",
          paymentVarianceYuan: "-80000.0000",
          isOverPaid: true
        }
      })
    );

    const { scope, state } = setupPage();
    try {
      await (state.loadProjects as () => Promise<void>)();

      const settlementCard = (
        state.settlementControlCard as {
          value: { isOver: boolean; badgeTheme: string; badgeText: string };
        }
      ).value;
      expect(settlementCard.isOver).toBe(true);
      expect(settlementCard.badgeTheme).toBe("danger");
      expect(settlementCard.badgeText).toBe("已超结 ¥150,000.00");

      const paymentCard = (
        state.paymentControlCard as {
          value: { isOver: boolean; badgeTheme: string; badgeText: string };
        }
      ).value;
      expect(paymentCard.isOver).toBe(true);
      expect(paymentCard.badgeTheme).toBe("danger");
      expect(paymentCard.badgeText).toBe("已超付 ¥80,000.00");

      const receivableCard = (
        state.receivableProgressCard as {
          value: {
            isPrepaid: boolean;
            balanceLabel: string;
            balanceValue: string;
            collectionRateText: string;
          };
        }
      ).value;
      expect(receivableCard.isPrepaid).toBe(true);
      expect(receivableCard.balanceLabel).toBe("业主预付/超付");
      expect(receivableCard.balanceValue).toBe("¥120,000.00");
      expect(receivableCard.collectionRateText).toBe("已回款 124.0%");
    } finally {
      scope.stop();
    }
  });

  it("auto-fills defaultOwnerName, shows inline errors on invalid input/password failure, and completes 1-step settlement submit with negative offset", async () => {
    const { scope, state } = setupPage();
    try {
      await (state.loadProjects as () => Promise<void>)();
      (state.openSettlementDialog as () => void)();

      const form = state.settlementForm as {
        ownerName: string;
        periodLabel: string;
        settledAt: string;
        amountYuan: string;
        remark: string;
        confirmationPassword: string;
        file: File | null;
      };
      const errorRef = state.settlementError as { value: string };
      const visibleRef = state.settlementDialogVisible as { value: boolean };
      const successRef = state.successMessage as { value: string };

      expect(visibleRef.value).toBe(true);
      expect(form.ownerName).toBe("昆明市某建设投资有限公司");

      // Inline error when password / file / amount missing
      form.amountYuan = "-50000.00";
      form.settledAt = "2025-12-20";
      form.periodLabel = "第5期核减";
      form.remark = "冲减多计工程量";
      await (state.submitSettlement as () => Promise<void>)();
      expect(errorRef.value).toContain("请上传业主结算凭证");
      expect(visibleRef.value).toBe(true);

      const file = new File(["pdf"], "第5期结算单.pdf", { type: "application/pdf" });
      await (
        state.handleSettlementVoucherDirectUpload as (
          f: File,
          opts: { idempotencyKey: string }
        ) => Promise<unknown>
      )(file, { idempotencyKey: "settlement-idem-1" });

      await (state.submitSettlement as () => Promise<void>)();
      expect(errorRef.value).toContain("请输入本人当前登录密码");

      // Backend password error displays inline inside dialog without closing, and retries reuse uploaded voucher
      form.confirmationPassword = "wrong-password";
      runtime.recordProjectOwnerSettlement.mockRejectedValueOnce(new Error("登录密码不正确"));
      await (state.submitSettlement as () => Promise<void>)();
      expect(errorRef.value).toBe("登录密码不正确");
      expect(visibleRef.value).toBe(true);
      expect(runtime.uploadProjectOwnerSettlementFile).toHaveBeenCalledTimes(1);

      // Correct password succeeds in 1 step and reloads overview
      form.confirmationPassword = "correct-password";
      await (state.submitSettlement as () => Promise<void>)();
      expect(runtime.uploadProjectOwnerSettlementFile).toHaveBeenCalledTimes(1);
      expect(runtime.recordProjectOwnerSettlement).toHaveBeenLastCalledWith(
        "project-1",
        expect.objectContaining({
          ownerName: "昆明市某建设投资有限公司",
          settledAt: "2025-12-20",
          amountYuan: "-50000.0000",
          periodLabel: "第5期核减",
          remark: "冲减多计工程量",
          voucherFileId: "uploaded-s-1",
          confirmationPassword: "correct-password"
        })
      );
      expect(visibleRef.value).toBe(false);
      expect(form.confirmationPassword).toBe("");
      expect(successRef.value).toBe("已登记并计入项目经营账");
      expect(runtime.fetchOwnerSettlementPayments).toHaveBeenLastCalledWith("project-1");
      expect(runtime.fetchOwnerSettlementPayments.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      scope.stop();
    }
  });

  it("auto-fills defaultOwnerName and completes 1-step password-confirmed owner payment submit", async () => {
    const { scope, state } = setupPage();
    try {
      await (state.loadProjects as () => Promise<void>)();
      (state.openPaymentDialog as () => void)();

      const form = state.paymentForm as {
        ownerName: string;
        periodLabel: string;
        paidAt: string;
        amountYuan: string;
        remark: string;
        confirmationPassword: string;
      };
      const errorRef = state.paymentError as { value: string };
      const visibleRef = state.paymentDialogVisible as { value: boolean };
      const activeTab = state.activeTab as { value: string };

      expect(form.ownerName).toBe("昆明市某建设投资有限公司");

      // Rejects future date inline
      form.paidAt = "2099-01-01";
      form.amountYuan = "200000";
      await (state.submitPayment as () => Promise<void>)();
      expect(errorRef.value).toContain("付款日期不能晚于今天");

      // Submit valid historical payment
      form.paidAt = "2026-02-01";
      form.periodLabel = "第5期进度款到账";
      form.amountYuan = "200000";
      const file = new File(["png"], "银行回单.png", { type: "image/png" });
      await (
        state.handlePaymentVoucherDirectUpload as (
          f: File,
          opts: { idempotencyKey: string }
        ) => Promise<unknown>
      )(file, { idempotencyKey: "payment-idem-1" });
      form.confirmationPassword = "correct-password";

      await (state.submitPayment as () => Promise<void>)();

      expect(runtime.uploadOwnerPaymentVoucher).toHaveBeenCalledTimes(1);
      expect(runtime.recordOwnerPaymentEntry).toHaveBeenCalledWith(
        "project-1",
        expect.objectContaining({
          ownerName: "昆明市某建设投资有限公司",
          paidAt: "2026-02-01",
          amountYuan: "200000.00",
          periodLabel: "第5期进度款到账",
          voucherFileId: "uploaded-p-1",
          confirmationPassword: "correct-password"
        })
      );
      expect(visibleRef.value).toBe(false);
      expect(form.confirmationPassword).toBe("");
      expect(activeTab.value).toBe("payments");
      expect((state.successMessage as { value: string }).value).toBe("已登记并计入项目经营账");
      expect(runtime.fetchOwnerSettlementPayments).toHaveBeenLastCalledWith("project-1");
      expect(runtime.fetchOwnerSettlementPayments.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      scope.stop();
    }
  });

  it("syncs projectId query when switching project and supports voucher preview/download", async () => {
    const { scope, state } = setupPage();
    try {
      await (state.loadProjects as () => Promise<void>)();
      await (state.handleProjectChange as (id: string) => Promise<void>)("project-2");
      await nextTick();

      expect(runtime.routerReplace).toHaveBeenCalledWith(
        expect.objectContaining({
          path: "/业主结算与收款",
          query: expect.objectContaining({ projectId: "project-2" })
        })
      );
      expect(runtime.fetchOwnerSettlementPayments).toHaveBeenLastCalledWith("project-2");

      await (state.openVoucherFile as (id: string, mode: "preview" | "download", label: string) => Promise<void>)(
        "file-s-1",
        "preview",
        "业主结算"
      );
      expect(runtime.downloadPrivateFileByTicket).toHaveBeenCalledWith(
        "file-s-1",
        { accessMode: "preview", downloadReason: "业主结算凭证在线预览" },
        "preview-blob"
      );
      expect(runtime.openBlobInNewTab).toHaveBeenCalledTimes(1);
    } finally {
      scope.stop();
    }
  });

  it("complies with UI governance: uses JgLedgerTable, historical badge, TDesign controls, and zero hardcoded colors", () => {
    const source = readFileSync(
      new URL("./OwnerSettlementPaymentPage.vue", import.meta.url),
      "utf8"
    );
    const template = source.match(/<template[^>]*>([\s\S]*)<\/template>/i)?.[1] ?? "";
    const style = source.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] ?? "";

    expect(source).toContain("jg-responsive-ledger");
    expect(template.match(/<JgLedgerTable\b/g)).toHaveLength(2);
    expect(template).toContain("历史期次");
    expect(template).toContain("确认登记并入账");
    expect(template).toContain("本人当前登录密码");
    expect(template).not.toMatch(/<(?:table|button|input|select|textarea|dialog|t-drawer)\b/i);
    expect(style).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(style).not.toMatch(/\brgba?\s*\(/i);
  });

  it("supports self-operated general contractor projects with fund-account 3-state linkage, evidenceReference, and clean in-book breakdown", async () => {
    runtime.fetchProjectOperatingProfile.mockResolvedValue({
      projectId: "project-1",
      contractingMode: "self_operated",
      operatingLedgerEffectiveDate: "2026-06-01",
      takeoverCompletedDate: null,
      takeoverStatus: "operating_with_takeover",
      canManage: true,
      canManageMasterData: true,
      constructionEnterprise: null,
      generalContractorCompany: {
        companyEntityId: "co-gc",
        companyEntityVersionId: "co-gc-v1",
        name: "云南自营总包有限公司",
        creditCode: null,
        effectiveFrom: "2026-01-01",
        lockedAt: null,
        isLocked: true
      },
      participatingCompanies: []
    });

    const { scope, state } = setupPage();
    try {
      await (state.loadProjects as () => Promise<void>)();
      await nextTick();

      expect((state.isSelfOperated as { value: boolean }).value).toBe(true);
      const settlementCard = (
        state.settlementControlCard as { value: { downstreamBreakdown: string } }
      ).value;
      expect(settlementCard.downstreamBreakdown).toBe("表内下游合同合计 ¥600,000.00");
      expect(settlementCard.downstreamBreakdown).not.toContain("表外");

      (state.openPaymentDialog as () => void)();
      await nextTick();
      await vi.waitFor(() => {
        expect(runtime.fetchUpwardRemittanceCompanyContext).toHaveBeenCalledWith(
          "co-gc",
          expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)
        );
      });

      const form = state.paymentForm as {
        ownerName: string;
        paidAt: string;
        amountYuan: string;
        evidenceReference: string;
        fundOpeningTreatment: "post_opening_add" | "included_in_opening";
        confirmationPassword: string;
      };
      const errorRef = state.paymentError as { value: string };

      form.paidAt = "2026-08-01";
      form.amountYuan = "150000.00";
      const file = new File(["png"], "银行回单.png", { type: "image/png" });
      await (
        state.handlePaymentVoucherDirectUpload as (
          f: File,
          opts: { idempotencyKey: string }
        ) => Promise<unknown>
      )(file, { idempotencyKey: "payment-idem-self-1" });
      form.confirmationPassword = "secret-password";
      await nextTick();

      // Missing evidenceReference is blocked inline
      await (state.submitPayment as () => Promise<void>)();
      expect(errorRef.value).toContain("请填写实际到账核对文字依据");
      expect(runtime.recordOwnerPaymentEntry).not.toHaveBeenCalled();

      // Valid submission includes evidenceReference and fundOpeningTreatment
      form.evidenceReference = "工行回单 20260801-001";
      await (state.submitPayment as () => Promise<void>)();

      expect(runtime.recordOwnerPaymentEntry).toHaveBeenCalledWith(
        "project-1",
        expect.objectContaining({
          ownerName: "昆明市某建设投资有限公司",
          paidAt: "2026-08-01",
          amountYuan: "150000.00",
          evidenceReference: "工行回单 20260801-001",
          fundOpeningTreatment: "post_opening_add",
          confirmationPassword: "secret-password"
        })
      );
      expect((state.successMessage as { value: string }).value).toContain(
        "我方总包公司资金账户余额已同步增加"
      );
    } finally {
      scope.stop();
    }
  });

  it("P0-1 Plan A: splits downstream paid into in-book / off-book / non-contract accurately (affiliate vs self-operated) and preserves negative sign in (-1%, 0) collection rate", async () => {
    // 1) Affiliate project with in-book + off-book + non-contract paid AND negative collection rate (-0.5%)
    runtime.fetchOwnerSettlementPayments.mockResolvedValueOnce(
      createOverview({
        summary: {
          ownerSettledTotalYuan: "100000.0000",
          ownerPaidTotalYuan: "-500.0000",
          ownerReceivableYuan: "100500.0000",
          downstreamInBookSettledYuan: "60000.0000",
          downstreamOffBookSettledYuan: "20000.0000",
          downstreamTotalSettledYuan: "80000.0000",
          settlementVarianceYuan: "20000.0000",
          isOverSettled: false,
          downstreamInBookPaidYuan: "45000.0000",
          downstreamOffBookPaidYuan: "15000.0000",
          downstreamNonContractPaidYuan: "5000.0000",
          downstreamTotalPaidYuan: "65000.0000",
          paymentVarianceYuan: "-65500.0000",
          isOverPaid: true
        }
      })
    );
    const affiliatePage = setupPage();
    try {
      await (affiliatePage.state.loadProjects as () => Promise<void>)();
      const paymentCard = (
        affiliatePage.state.paymentControlCard as {
          value: { downstreamTotal: string; downstreamBreakdown: string };
        }
      ).value;
      expect(paymentCard.downstreamTotal).toBe("¥65,000.00");
      expect(paymentCard.downstreamBreakdown).toBe(
        "含表内合同 ¥45,000.00 + 表外合同 ¥15,000.00 + 非合同费用 ¥5,000.00"
      );
      const receivableCard = (
        affiliatePage.state.receivableProgressCard as {
          value: { collectionRateText: string };
        }
      ).value;
      expect(receivableCard.collectionRateText).toBe("已回款 -0.5%");
    } finally {
      affiliatePage.scope.stop();
    }

    // 2) Self-operated project with in-book + non-contract paid (never displays 表外 or misleading 表内下游合同合计) + tiny negative (-0.0001%) -> 0.0%
    runtime.fetchProjectOperatingProfile.mockResolvedValueOnce({
      projectId: "project-1",
      contractingMode: "self_operated",
      operatingLedgerEffectiveDate: "2026-06-01",
      takeoverCompletedDate: null,
      takeoverStatus: "operating_with_takeover",
      canManage: true,
      canManageMasterData: true,
      constructionEnterprise: null,
      generalContractorCompany: {
        companyEntityId: "co-gc",
        companyEntityVersionId: "co-gc-v1",
        name: "云南自营总包有限公司",
        creditCode: null,
        effectiveFrom: "2026-01-01",
        lockedAt: null,
        isLocked: true
      },
      participatingCompanies: []
    });
    runtime.fetchOwnerSettlementPayments.mockResolvedValueOnce(
      createOverview({
        summary: {
          ownerSettledTotalYuan: "1000000.0000",
          ownerPaidTotalYuan: "-1.0000",
          ownerReceivableYuan: "1000001.0000",
          downstreamInBookSettledYuan: "500000.0000",
          downstreamOffBookSettledYuan: "0.0000",
          downstreamTotalSettledYuan: "500000.0000",
          settlementVarianceYuan: "500000.0000",
          isOverSettled: false,
          downstreamInBookPaidYuan: "300000.0000",
          downstreamOffBookPaidYuan: "0.0000",
          downstreamNonContractPaidYuan: "12000.0000",
          downstreamTotalPaidYuan: "312000.0000",
          paymentVarianceYuan: "-312001.0000",
          isOverPaid: true
        }
      })
    );
    const selfOpPage = setupPage();
    try {
      await (selfOpPage.state.loadProjects as () => Promise<void>)();
      await nextTick();
      const paymentCard = (
        selfOpPage.state.paymentControlCard as {
          value: { downstreamBreakdown: string };
        }
      ).value;
      expect(paymentCard.downstreamBreakdown).toBe("含表内合同 ¥300,000.00 + 非合同费用 ¥12,000.00");
      expect(paymentCard.downstreamBreakdown).not.toContain("表外");
      expect(paymentCard.downstreamBreakdown).not.toContain("表内下游合同合计");
      const receivableCard = (
        selfOpPage.state.receivableProgressCard as {
          value: { collectionRateText: string };
        }
      ).value;
      expect(receivableCard.collectionRateText).toBe("已回款 0.0%");
    } finally {
      selfOpPage.scope.stop();
    }
  });
});
