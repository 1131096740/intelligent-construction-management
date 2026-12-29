import { readFileSync } from "node:fs";
import { effectScope, type Ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ContractInvoiceReceiptSection from "./ContractInvoiceReceiptSection.vue";
import type {
  ContractInvoiceReceiptItemView,
  ContractInvoiceReceiptLedgerView
} from "../../../api/contract-invoice-receipt.api";

const mocks = vi.hoisted(() => ({
  fetchReceipts: vi.fn(),
  createReceipt: vi.fn(),
  voidReceipt: vi.fn(),
  uploadFile: vi.fn(),
  updateHistorical: vi.fn(),
  discardUnlinked: vi.fn(),
  msgSuccess: vi.fn(),
  msgError: vi.fn(),
  authUser: { roleKeys: ["finance_accountant"] as string[] }
}));

vi.mock("vue", async (original) => ({
  ...(await original<typeof import("vue")>()),
  useSSRContext: () => ({ modules: new Set<string>() })
}));

vi.mock("tdesign-vue-next", () => ({
  MessagePlugin: {
    success: mocks.msgSuccess,
    error: mocks.msgError
  }
}));

vi.mock("../../../auth/auth.store", () => ({
  useAuthStore: () => ({
    user: mocks.authUser
  })
}));

vi.mock("../../../api/contract-invoice-receipt.api", async (original) => ({
  ...(await original<typeof import("../../../api/contract-invoice-receipt.api")>()),
  fetchContractInvoiceReceipts: mocks.fetchReceipts,
  createContractInvoiceReceipt: mocks.createReceipt,
  voidContractInvoiceReceipt: mocks.voidReceipt,
  uploadContractInvoiceReceiptFile: mocks.uploadFile
}));

vi.mock("../../../api/simple-contract-takeover.api", async (original) => ({
  ...(await original<typeof import("../../../api/simple-contract-takeover.api")>()),
  updateSimpleTakeoverHistoricalInvoiced: mocks.updateHistorical
}));

vi.mock("../../../lib/unlinked-file-cleanup", () => ({
  discardUnlinkedPrivateFileWithCapability: mocks.discardUnlinked
}));

function sampleItem(
  overrides: Partial<ContractInvoiceReceiptItemView> = {}
): ContractInvoiceReceiptItemView {
  return {
    id: "rcpt-1",
    projectId: "proj-1",
    contractId: "ct-1",
    companyEntityId: "comp-1",
    entryKind: "receipt",
    invoiceType: "vat_special",
    invoiceNumber: "INV-001",
    invoiceDate: "2026-12-20",
    amountCents: "50000",
    taxRateBps: 1300,
    taxAmountCents: "5752",
    sellerName: "华东钢材有限公司",
    note: null,
    attachmentFileId: null,
    attachment: null,
    reversesReceiptId: null,
    reversesReceipt: null,
    reversedAmountCents: "0",
    remainingReversibleCents: "50000",
    activeRedOffsetCount: 0,
    status: "active",
    canVoid: true,
    voidBlockedReason: null,
    createdByUserId: "u-1",
    createdByName: "李会计",
    createdAt: "2026-12-20T09:00:00.000Z",
    voidedAt: null,
    voidedByUserId: null,
    voidedByName: null,
    voidReason: null,
    ...overrides
  };
}

function sampleLedger(
  overrides: Partial<ContractInvoiceReceiptLedgerView> = {}
): ContractInvoiceReceiptLedgerView {
  return {
    contractId: "ct-1",
    projectId: "proj-1",
    isUpwardContract: false,
    isEligibleForReceipt: true,
    ineligibleReason: null,
    confirmedTakeoverId: "tk-1",
    effectiveContractAmountCents: "100000",
    historicalInvoicedCents: "30000",
    activeReceiptsNetCents: "50000",
    legacyInvoiceRecordCents: "0",
    totalInvoicedCents: "80000",
    canCreate: true,
    canVoid: false,
    canEditHistoricalInvoiced: true,
    items: [sampleItem()],
    legacyInvoices: [],
    ...overrides
  };
}

interface ExposedSection {
  ledger: Ref<ContractInvoiceReceiptLedgerView | null>;
  canCreateReceipt: Ref<boolean>;
  canVoidReceipt: Ref<boolean>;
  canEditHistoricalInvoiced: Ref<boolean>;
  missingInvoiceCents: Ref<string | null>;
  unbilledSettledCents: Ref<string | null>;
  createDialogVisible: Ref<boolean>;
  createForm: {
    entryKind: "receipt" | "red_offset";
    invoiceType: "vat_special" | "vat_general" | "other_receipt";
    invoiceDate: string;
    amountYuanText: string;
    taxRateBps: number | undefined;
    taxAmountYuanText: string;
    invoiceNumber: string;
    sellerName: string;
    note: string;
    reversesReceiptId: string;
    attachmentFileId: string;
  };
  createError: Ref<string>;
  attachmentFiles: Ref<Array<{ name?: string; raw?: File }>>;
  attachmentUploadKey: Ref<number>;
  handleAttachmentUpload: (file: { raw?: File }) => Promise<{ status: string; response?: { url: string }; error?: string }>;
  handleAttachmentRemove: () => void;
  openCreateDialog: (kind: "receipt" | "red_offset", target?: ContractInvoiceReceiptItemView) => void;
  handleSubmitCreate: () => Promise<void>;
  voidDialogVisible: Ref<boolean>;
  voidReason: Ref<string>;
  voidError: Ref<string>;
  openVoidDialog: (row: ContractInvoiceReceiptItemView) => void;
  handleSubmitVoid: (payload?: { reason?: string; password?: string }) => Promise<void>;
  historicalDialogVisible: Ref<boolean>;
  historicalAmountYuanText: Ref<string>;
  historicalReason: Ref<string>;
  historicalError: Ref<string>;
  openHistoricalDialog: () => void;
  handleSubmitHistorical: () => Promise<void>;
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

function mountSection(
  props: {
    contractId: string;
    paidTotalCents?: string | null;
    settledTotalCents?: string | null;
    counterpartyName?: string | null;
    userRoleKeys?: readonly string[];
  },
  emitted: string[] = []
) {
  let exposed!: ExposedSection;
  const scope = effectScope();
  const setupFn = (
    ContractInvoiceReceiptSection as unknown as {
      setup: (
        p: typeof props,
        ctx: { emit: (ev: string) => void; expose: (obj: ExposedSection) => void }
      ) => unknown;
    }
  ).setup;
  scope.run(() =>
    setupFn(props, {
      emit: (ev: string) => emitted.push(ev),
      expose: (obj: ExposedSection) => {
        exposed = obj;
      }
    })
  );
  return { scope, exposed };
}

describe("ContractInvoiceReceiptSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authUser.roleKeys = ["finance_accountant"];
  });

  it("computes BigInt KPIs (missing invoice & unbilled settled) and gates actions by role", async () => {
    mocks.fetchReceipts.mockResolvedValueOnce(
      sampleLedger({
        totalInvoicedCents: "80001",
        canCreate: true,
        canVoid: false,
        canEditHistoricalInvoiced: true
      })
    );

    const { scope, exposed } = mountSection({
      contractId: "ct-1",
      paidTotalCents: "95000",
      settledTotalCents: "120050",
      userRoleKeys: ["finance_accountant"]
    });
    await flushMicrotasks();

    expect(exposed.missingInvoiceCents.value).toBe("14999");
    expect(exposed.unbilledSettledCents.value).toBe("40049");
    expect(exposed.canCreateReceipt.value).toBe(true);
    expect(exposed.canEditHistoricalInvoiced.value).toBe(true);
    expect(exposed.canVoidReceipt.value).toBe(false);

    scope.stop();
  });

  it("hides write actions for read-only roles even if backend flags are toggled", async () => {
    mocks.fetchReceipts.mockResolvedValueOnce(
      sampleLedger({ canCreate: false, canVoid: false, canEditHistoricalInvoiced: false })
    );

    const { scope, exposed } = mountSection({
      contractId: "ct-1",
      userRoleKeys: ["contract_staff"]
    });
    await flushMicrotasks();

    expect(exposed.canCreateReceipt.value).toBe(false);
    expect(exposed.canVoidReceipt.value).toBe(false);
    expect(exposed.canEditHistoricalInvoiced.value).toBe(false);
    scope.stop();
  });

  it("converts Yuan text to exact integer cents without float drift when creating receipts and red offsets", async () => {
    mocks.fetchReceipts.mockResolvedValue(sampleLedger());
    mocks.createReceipt.mockResolvedValue({
      receipt: sampleItem({ id: "rcpt-new", amountCents: "1999" }),
      warnings: [{ code: "DUPLICATE_INVOICE_NUMBER", message: "重复发票号提示" }],
      summary: {
        historicalInvoicedCents: "30000",
        activeReceiptsNetCents: "51999",
        legacyInvoiceRecordCents: "0",
        totalInvoicedCents: "81999"
      }
    });

    const emitted: string[] = [];
    const { scope, exposed } = mountSection(
      {
        contractId: "ct-1",
        counterpartyName: "华东钢材有限公司",
        userRoleKeys: ["finance_accountant"]
      },
      emitted
    );
    await flushMicrotasks();

    // Positive receipt: 19.99 (classic float hazard 19.99 * 100 = 1998.9999...)
    exposed.openCreateDialog("receipt");
    exposed.createForm.invoiceDate = "2026-12-24";
    exposed.createForm.amountYuanText = "19.99";
    exposed.createForm.taxAmountYuanText = "2.30";
    exposed.createForm.invoiceNumber = "INV-002";
    await exposed.handleSubmitCreate();

    expect(mocks.createReceipt).toHaveBeenCalledWith("ct-1", {
      entryKind: "receipt",
      invoiceType: "vat_special",
      invoiceDate: "2026-12-24",
      amountCents: "1999",
      taxAmountCents: "230",
      invoiceNumber: "INV-002",
      sellerName: "华东钢材有限公司"
    });
    expect(emitted).toContain("changed");

    // Red offset: requires note, sends negative cents
    exposed.openCreateDialog("red_offset", sampleItem());
    exposed.createForm.invoiceDate = "2026-12-24";
    exposed.createForm.amountYuanText = "100.55";
    exposed.createForm.note = "";
    await exposed.handleSubmitCreate();
    expect(exposed.createError.value).toContain("红冲原因");

    exposed.createForm.note = "开错红冲";
    await exposed.handleSubmitCreate();
    expect(mocks.createReceipt).toHaveBeenLastCalledWith("ct-1", {
      entryKind: "red_offset",
      invoiceType: "vat_special",
      invoiceDate: "2026-12-24",
      amountCents: "-10055",
      taxRateBps: 1300,
      sellerName: "华东钢材有限公司",
      note: "开错红冲",
      reversesReceiptId: "rcpt-1"
    });

    scope.stop();
  });

  it("allows finance_director to void with mandatory reason and updates historical opening invoiced amount", async () => {
    mocks.fetchReceipts.mockResolvedValue(
      sampleLedger({ canCreate: true, canVoid: true, canEditHistoricalInvoiced: true })
    );
    mocks.voidReceipt.mockResolvedValue({
      receipt: sampleItem({ status: "voided", voidReason: "重复登记" }),
      summary: {
        historicalInvoicedCents: "30000",
        activeReceiptsNetCents: "0",
        legacyInvoiceRecordCents: "0",
        totalInvoicedCents: "30000"
      }
    });
    mocks.updateHistorical.mockResolvedValue({
      takeoverId: "tk-1",
      contractId: "ct-1",
      projectId: "proj-1",
      beforeHistoricalInvoicedCents: "30000",
      historicalInvoicedCents: "45005",
      historicalInvoicedYuan: 450.05,
      updatedAt: "2026-12-24T10:00:00.000Z"
    });

    const emitted: string[] = [];
    const { scope, exposed } = mountSection(
      {
        contractId: "ct-1",
        userRoleKeys: ["finance_director"]
      },
      emitted
    );
    await flushMicrotasks();

    expect(exposed.canVoidReceipt.value).toBe(true);

    exposed.openVoidDialog(sampleItem());
    await exposed.handleSubmitVoid();
    expect(exposed.voidError.value).toContain("作废原因");

    exposed.voidReason.value = "重复登记";
    await exposed.handleSubmitVoid();
    expect(mocks.voidReceipt).toHaveBeenCalledWith("ct-1", "rcpt-1", {
      voidReason: "重复登记"
    });

    exposed.openHistoricalDialog();
    exposed.historicalAmountYuanText.value = "450.05";
    exposed.historicalReason.value = "补录历史纸票";
    await exposed.handleSubmitHistorical();
    expect(mocks.updateHistorical).toHaveBeenCalledWith("tk-1", {
      historicalInvoicedCents: "45005",
      reason: "补录历史纸票"
    });
    expect(emitted.length).toBeGreaterThanOrEqual(2);

    scope.stop();
  });

  it("right-aligns amount and tax rate/amount columns in receipt table, uses JgMoneyInput for money fields, and routes voiding through SensitiveActionDialog", async () => {
    const source = readFileSync(
      new URL("./ContractInvoiceReceiptSection.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain('{ colKey: "amountCents", title: "含税金额", width: 130, align: "right" as const }');
    expect(source).toContain('{ colKey: "taxInfo", title: "税率 / 税额", width: 130, align: "right" as const }');
    expect(source.match(/<JgMoneyInput\b/gu)?.length).toBe(3);
    expect(source).toContain("<SensitiveActionDialog");
    expect(source).toContain("require-reason");

    mocks.fetchReceipts.mockResolvedValue(
      sampleLedger({ canCreate: true, canVoid: true, canEditHistoricalInvoiced: true })
    );
    mocks.voidReceipt.mockResolvedValue({
      receipt: sampleItem({ status: "voided", voidReason: "重复入账" }),
      summary: {
        historicalInvoicedCents: "30000",
        activeReceiptsNetCents: "0",
        legacyInvoiceRecordCents: "0",
        totalInvoicedCents: "30000"
      }
    });

    const { scope, exposed } = mountSection({
      contractId: "ct-1",
      userRoleKeys: ["finance_director"]
    });
    await flushMicrotasks();

    exposed.openVoidDialog(sampleItem());
    await exposed.handleSubmitVoid({ reason: "重复入账", password: "" });
    expect(mocks.voidReceipt).toHaveBeenCalledWith("ct-1", "rcpt-1", {
      voidReason: "重复入账"
    });
    scope.stop();
  });

  it("resets t-upload file list and remount key when create dialog closes or reopens a second time", async () => {
    mocks.fetchReceipts.mockResolvedValue(sampleLedger());
    mocks.uploadFile
      .mockResolvedValueOnce({ fileId: "inv-file-1", originalName: "第一张发票.pdf" })
      .mockResolvedValueOnce({ fileId: "inv-file-2", originalName: "第二张发票.pdf" });

    const source = readFileSync(
      new URL("./ContractInvoiceReceiptSection.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain(':key="attachmentUploadKey"');
    expect(source).toContain('v-model="attachmentFiles"');
    expect(source).toContain("destroy-on-close");

    const { scope, exposed } = mountSection({
      contractId: "ct-1",
      userRoleKeys: ["finance_accountant"]
    });
    await flushMicrotasks();

    // 1st open & upload
    exposed.openCreateDialog("receipt");
    const firstKey = exposed.attachmentUploadKey.value;
    const file1 = new File(["pdf-1"], "第一张发票.pdf", { type: "application/pdf" });
    exposed.attachmentFiles.value = [{ name: file1.name, raw: file1 }];
    const res1 = await exposed.handleAttachmentUpload({ raw: file1 });
    expect(res1.status).toBe("success");
    expect(exposed.createForm.attachmentFileId).toBe("inv-file-1");

    // Closing dialog resets file list, attachmentFileId, bumps upload key, and silently cleans up uncommitted file
    exposed.createDialogVisible.value = false;
    await flushMicrotasks();
    expect(mocks.discardUnlinked).toHaveBeenCalledWith("inv-file-1");
    expect(exposed.attachmentFiles.value).toEqual([]);
    expect(exposed.createForm.attachmentFileId).toBe("");
    expect(exposed.attachmentUploadKey.value).toBeGreaterThan(firstKey);

    // 2nd open resets again cleanly and allows selecting & uploading a new file
    const keyAfterClose = exposed.attachmentUploadKey.value;
    exposed.openCreateDialog("receipt");
    expect(exposed.attachmentFiles.value).toEqual([]);
    expect(exposed.createForm.attachmentFileId).toBe("");
    expect(exposed.attachmentUploadKey.value).toBeGreaterThan(keyAfterClose);

    const file2 = new File(["pdf-2"], "第二张发票.pdf", { type: "application/pdf" });
    exposed.attachmentFiles.value = [{ name: file2.name, raw: file2 }];
    const res2 = await exposed.handleAttachmentUpload({ raw: file2 });
    expect(res2.status).toBe("success");
    expect(exposed.createForm.attachmentFileId).toBe("inv-file-2");
    scope.stop();
  });
});
