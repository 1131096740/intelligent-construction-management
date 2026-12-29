import { readFileSync } from "node:fs";
import { createSSRApp, effectScope, h, nextTick, reactive, type Slots } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProcurementDetail } from "../../api/general-procurement.api";
import type { JgUploaderFileItem } from "../../components/JgFileUploader.vue";
import type { PaymentSubjectOption } from "./components/GeneralProcurementPaymentDialog.vue";

vi.mock("vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue")>();
  return {
    ...original,
    useSSRContext: () => ({ modules: new Set<string>() })
  };
});

const apiMocks = vi.hoisted(() => ({
  fetchProcurementDetail: vi.fn(),
  createExpenseClaim: vi.fn(),
  fetchExpenseClaimActionCapability: vi.fn(),
  uploadExpenseClaimPreCreateDraftAttachmentFile: vi.fn(),
  attachExpenseClaimAttachment: vi.fn(),
  submitExpenseClaim: vi.fn()
}));

vi.mock("../../api/general-procurement.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/general-procurement.api")>();
  return {
    ...original,
    fetchProcurementDetail: apiMocks.fetchProcurementDetail
  };
});

vi.mock("../../api/expense-claim.api", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../api/expense-claim.api")>();
  return {
    ...original,
    createExpenseClaim: apiMocks.createExpenseClaim,
    fetchExpenseClaimActionCapability: apiMocks.fetchExpenseClaimActionCapability,
    uploadExpenseClaimPreCreateDraftAttachmentFile: apiMocks.uploadExpenseClaimPreCreateDraftAttachmentFile,
    attachExpenseClaimAttachment: apiMocks.attachExpenseClaimAttachment,
    submitExpenseClaim: apiMocks.submitExpenseClaim
  };
});

import GeneralProcurementPaymentDialog from "./components/GeneralProcurementPaymentDialog.vue";

function makeDetail(overrides: Partial<ProcurementDetail> = {}): ProcurementDetail {
  return {
    id: "gp-1",
    code: "ZCG-2026-0001",
    requestProtocolVersion: 1,
    scope: "project",
    projectId: "proj-1",
    projectName: "昆明示范项目",
    companyEntityId: "company-old",
    companyName: "旧主体建筑公司",
    applicantName: "李综合",
    category: "office_supplies",
    categoryLabel: "办公用品",
    reason: "办公耗材采购",
    requestedAmountCents: "10",
    estimatedAmount: null,
    status: "archived",
    statusLabel: "已归档",
    updatedAt: "2026-12-09T02:00:00.000Z",
    revision: 2,
    currentNodeName: null,
    requiresSelfReviewConfirmation: false,
    canRequestPayment: true,
    canAdvanceReimburse: true,
    canClose: true,
    canCancelPayment: false,
    canEdit: false,
    canSubmit: false,
    canReview: false,
    canWithdraw: false,
    canArchive: false,
    archive: null,
    approvals: [],
    submissions: [],
    payments: [],
    paymentSummary: {
      paymentCount: 0,
      totalRequestedAmountCents: "0",
      totalPaidAmountCents: "0",
      reservedAmountCents: "0",
      availableAmountCents: null
    },
    ...overrides
  };
}

const projectSubjectOptions: PaymentSubjectOption[] = [
  { label: "待付款时确定", value: "pending" },
  { label: "公共现金（现金账户）", value: "public_cash" },
  { label: "旧主体建筑公司", value: "company:company-old" }
];

const dailySubjectOptions: PaymentSubjectOption[] = [
  { label: "公共现金（现金账户）", value: "public_cash" },
  { label: "总部公司", value: "company:company-hq" }
];

type DialogExposed = {
  form: {
    amountCents: string;
    paymentSubjectChoice: string;
    payeeName: string;
    paymentMethod: string;
    payeeAccountName: string;
    payeeBankName: string;
    payeeBankAccount: string;
    payeeNote: string;
    reason: string;
  };
  dialogError: { value: string };
  busy: { value: boolean };
  uploadProgress: { value: string };
  attachmentItems: { value: JgUploaderFileItem[] };
  boundAttachmentFileIds: { value: string[] };
  createdDraft: { value: { id: string; code: string } | null };
  hasPendingAttachments: { value: boolean };
  draftRecoveryMessage: { value: string };
  draftRecoveryActionLabel: { value: string };
  isBankTransfer: { value: boolean };
  validatePaymentAttachmentFile: (file: { name: string; size: number }) => string | null;
  handlePreCreateAttachmentUpload: (
    file: File,
    options: { idempotencyKey: string }
  ) => Promise<{ fileId: string; fileName: string; mimeType: string; sizeBytes: number }>;
  savePayment: (submitImmediately?: boolean) => Promise<void>;
  handleClose: () => void;
  openCreatedDraft: () => void;
};

function setupDialog(initial: {
  visible?: boolean;
  detail?: ProcurementDetail;
  paymentSubjectOptions?: PaymentSubjectOption[];
} = {}) {
  const props = reactive({
    visible: initial.visible ?? true,
    detail: initial.detail ?? makeDetail(),
    paymentSubjectOptions: initial.paymentSubjectOptions ?? projectSubjectOptions
  });
  const emitted: Array<{ event: string; args: unknown[] }> = [];
  let exposed!: DialogExposed;
  const scope = effectScope();
  scope.run(() => {
    const setupFn = GeneralProcurementPaymentDialog.setup as unknown as (
      componentProps: typeof props,
      ctx: {
        attrs: Record<string, unknown>;
        slots: Record<string, unknown>;
        emit: (event: string, ...args: unknown[]) => void;
        expose: (value?: Record<string, unknown>) => void;
      }
    ) => unknown;
    setupFn(props, {
      attrs: {},
      slots: {},
      emit: (event: string, ...args: unknown[]) => {
        emitted.push({ event, args });
      },
      expose: (value?: Record<string, unknown>) => {
        exposed = value as unknown as DialogExposed;
      }
    });
  });
  return { props, exposed, emitted, stop: () => scope.stop() };
}

describe("GeneralProcurementPaymentDialog 行为与交互验证", () => {
  beforeEach(() => {
    apiMocks.fetchProcurementDetail.mockReset();
    apiMocks.createExpenseClaim.mockReset();
    apiMocks.fetchExpenseClaimActionCapability.mockReset();
    apiMocks.uploadExpenseClaimPreCreateDraftAttachmentFile.mockReset();
    apiMocks.attachExpenseClaimAttachment.mockReset();
    apiMocks.submitExpenseClaim.mockReset();
  });

  it("所有项目类综合采购（无论 V1 还是 V2）默认选中「待付款时确定」，公司日常类默认选中「公共现金」", () => {
    // V1 项目单虽带旧 companyEntityId，仍必须默认 pending，且金额留空不预填 0.10
    const v1 = setupDialog({
      detail: makeDetail({ requestProtocolVersion: 1, projectId: "proj-1", companyEntityId: "company-old", requestedAmountCents: "10" })
    });
    expect(v1.exposed.form.paymentSubjectChoice).toBe("pending");
    expect(v1.exposed.form.amountCents).toBe("");
    expect(v1.exposed.form.paymentMethod).toBe("bank_transfer");
    v1.stop();

    // V2 项目单默认 pending
    const v2Project = setupDialog({
      detail: makeDetail({ requestProtocolVersion: 2, scope: "project", projectId: "proj-2", companyEntityId: "company-old" })
    });
    expect(v2Project.exposed.form.paymentSubjectChoice).toBe("pending");
    v2Project.stop();

    // 公司日常类默认 public_cash
    const v2Daily = setupDialog({
      detail: makeDetail({ requestProtocolVersion: 2, scope: "company_daily", projectId: null, companyEntityId: "company-hq" }),
      paymentSubjectOptions: dailySubjectOptions
    });
    expect(v2Daily.exposed.form.paymentSubjectChoice).toBe("public_cash");
    v2Daily.stop();
  });

  it("精确逐项校验提示：金额、公司日常禁止待定、收款对象、付款事由与银行转账三栏必填", async () => {
    const { exposed, stop } = setupDialog();

    // 1. 金额为空或 <= 0
    await exposed.savePayment(false);
    expect(exposed.dialogError.value).toBe("请填写大于 0 的本次付款金额");

    exposed.form.amountCents = "0";
    await exposed.savePayment(false);
    expect(exposed.dialogError.value).toBe("请填写大于 0 的本次付款金额");

    // 2. 收款对象为空
    exposed.form.amountCents = "8050";
    await exposed.savePayment(false);
    expect(exposed.dialogError.value).toBe("请填写收款对象");

    // 3. 付款事由为空
    exposed.form.payeeName = "云采办公商行";
    exposed.form.reason = "   ";
    await exposed.savePayment(false);
    expect(exposed.dialogError.value).toBe("请填写付款事由");

    // 4. 银行转账三栏逐项精确校验
    exposed.form.reason = "办公耗材采购";
    await exposed.savePayment(false);
    expect(exposed.dialogError.value).toBe("请填写收款账户名称");

    exposed.form.payeeAccountName = "云采办公商行";
    await exposed.savePayment(false);
    expect(exposed.dialogError.value).toBe("请填写开户银行");

    exposed.form.payeeBankName = "中国建设银行昆明支行";
    await exposed.savePayment(false);
    expect(exposed.dialogError.value).toBe("请填写收款账号");

    expect(apiMocks.createExpenseClaim).not.toHaveBeenCalled();
    stop();

    // 5. 公司日常单不允许选待定主体
    const daily = setupDialog({
      detail: makeDetail({ requestProtocolVersion: 2, scope: "company_daily", projectId: null }),
      paymentSubjectOptions: dailySubjectOptions
    });
    daily.exposed.form.amountCents = "1000";
    daily.exposed.form.paymentSubjectChoice = "pending";
    daily.exposed.form.payeeName = "办公文具店";
    daily.exposed.form.reason = "日常文具";
    await daily.exposed.savePayment(false);
    expect(daily.exposed.dialogError.value).toBe("公司日常综合采购请明确我方付款公司或公共现金");
    expect(apiMocks.createExpenseClaim).not.toHaveBeenCalled();
    daily.stop();
  });

  it("关闭或重开弹窗自动清空错误与已选附件状态", async () => {
    const { props, exposed, stop } = setupDialog();
    await exposed.savePayment(false);
    expect(exposed.dialogError.value).toBe("请填写大于 0 的本次付款金额");

    exposed.attachmentItems.value = [
      {
        id: "tmp-quote",
        fileId: "file-quote-1",
        fileName: "quote.pdf",
        localFile: new File(["pdf"], "quote.pdf", { type: "application/pdf" }),
        uploadState: "uploaded",
        uploadedInSession: true
      }
    ];
    expect(exposed.attachmentItems.value).toHaveLength(1);

    // 关闭清空错误
    props.visible = false;
    await nextTick();
    expect(exposed.dialogError.value).toBe("");

    // 重新打开重置表单和附件列表
    props.visible = true;
    await nextTick();
    expect(exposed.dialogError.value).toBe("");
    expect(exposed.attachmentItems.value).toHaveLength(0);
    expect(exposed.form.paymentSubjectChoice).toBe("pending");
    stop();
  });

  it("收款方式下拉切换：传标准枚举值，非银行转账不传银行三栏也不把备注塞入 payeeAccountName，且保留收款说明于事由", async () => {
    const v1Detail = makeDetail({ requestProtocolVersion: 1, requestedAmountCents: "10" });
    apiMocks.fetchProcurementDetail.mockResolvedValue(v1Detail);
    apiMocks.createExpenseClaim.mockResolvedValue({
      id: "claim-8050",
      code: "BX-2026-8050",
      status: "draft",
      requestedAmountCents: "8050"
    });
    apiMocks.fetchExpenseClaimActionCapability.mockResolvedValue({
      claimId: "claim-8050",
      availableActions: ["submit_expense_claim", "attach_expense_claim_attachment"],
      removableAttachmentIds: []
    });
    apiMocks.submitExpenseClaim.mockResolvedValue({
      id: "claim-8050",
      status: "approval_pending",
      submittedAt: "2026-12-10T06:00:00.000Z"
    });

    const { exposed, emitted, stop } = setupDialog({ detail: v1Detail });
    exposed.form.amountCents = "8050";
    exposed.form.payeeName = "张老板五金店";
    exposed.form.reason = "实付 80.50 元耗材款";
    // 先填银行字段再切到微信收款，验证不会残留上传银行字段，且不会把备注塞入 payeeAccountName
    exposed.form.payeeAccountName = "旧户名";
    exposed.form.payeeBankName = "旧开户行";
    exposed.form.payeeBankAccount = "6222000011112222";
    exposed.form.paymentMethod = "wechat";
    exposed.form.payeeNote = "微信号 zhang_hardware";

    expect(exposed.isBankTransfer.value).toBe(false);

    await exposed.savePayment(true);

    expect(exposed.dialogError.value).toBe("");
    expect(apiMocks.createExpenseClaim).toHaveBeenCalledTimes(1);
    const payload = apiMocks.createExpenseClaim.mock.calls[0]![0];
    expect(payload).toMatchObject({
      claimType: "incidental_expense",
      generalProcurementId: "gp-1",
      projectId: "proj-1",
      paymentSubjectKind: "pending",
      companyEntityId: null,
      requestedAmountCents: "8050",
      reason: "实付 80.50 元耗材款（收款说明：微信号 zhang_hardware）",
      payeeName: "张老板五金店",
      paymentMethod: "wechat"
    });
    expect(payload).not.toHaveProperty("payeeAccountName");
    expect(payload).not.toHaveProperty("payeeBankName");
    expect(payload).not.toHaveProperty("payeeBankAccount");
    expect(apiMocks.uploadExpenseClaimPreCreateDraftAttachmentFile).not.toHaveBeenCalled();
    expect(apiMocks.submitExpenseClaim).toHaveBeenCalledWith("claim-8050");
    expect(emitted).toContainEqual({ event: "completed", args: ["claim-8050"] });
    stop();
  });

  it("支持预创建多附件校验即传，并按「预传附件 → 创建草稿 → 逐个绑定 → 提交审批」顺序执行", async () => {
    const v1Detail = makeDetail();
    apiMocks.fetchProcurementDetail.mockResolvedValue(v1Detail);
    apiMocks.fetchExpenseClaimActionCapability.mockResolvedValue({
      claimId: "claim-att-1",
      availableActions: ["attach_expense_claim_attachment", "submit_expense_claim"],
      removableAttachmentIds: []
    });

    const { exposed, emitted, stop } = setupDialog({ detail: v1Detail });

    // 非法格式和超大文件被拦截
    const badExe = new File(["bin"], "virus.exe", { type: "application/octet-stream" });
    const hugeFile = { name: "huge.pdf", size: 101 * 1024 * 1024 };
    Object.setPrototypeOf(hugeFile, File.prototype);
    expect(exposed.validatePaymentAttachmentFile(badExe)).toContain("文件格式不支持");
    expect(exposed.validatePaymentAttachmentFile(hugeFile as File)).toContain("不超过");

    const callOrder: string[] = [];
    apiMocks.uploadExpenseClaimPreCreateDraftAttachmentFile
      .mockImplementationOnce(async (_file, name) => {
        callOrder.push(`preupload:${name}`);
        return { id: "file-1", originalName: name };
      })
      .mockImplementationOnce(async (_file, name) => {
        callOrder.push(`preupload:${name}`);
        return { id: "file-2", originalName: name };
      });
    apiMocks.createExpenseClaim.mockImplementationOnce(async () => {
      callOrder.push("create");
      return { id: "claim-att-1", code: "BX-2026-0201", status: "draft", requestedAmountCents: "12000" };
    });
    apiMocks.attachExpenseClaimAttachment
      .mockImplementationOnce(async (_id, body) => {
        callOrder.push(`attach:${body.fileId}:${body.category}`);
        return { id: "att-1" };
      })
      .mockImplementationOnce(async (_id, body) => {
        callOrder.push(`attach:${body.fileId}:${body.category}`);
        return { id: "att-2" };
      });
    apiMocks.submitExpenseClaim.mockImplementationOnce(async () => {
      callOrder.push("submit");
      return { id: "claim-att-1", status: "approval_pending", submittedAt: "2026-12-10T06:10:00.000Z" };
    });

    const file1 = new File(["pdf-1"], "送货单.pdf", { type: "application/pdf" });
    const file2 = new File(["png-2"], "收据照片.png", { type: "image/png" });
    const up1 = await exposed.handlePreCreateAttachmentUpload(file1, { idempotencyKey: "k1" });
    const up2 = await exposed.handlePreCreateAttachmentUpload(file2, { idempotencyKey: "k2" });
    exposed.attachmentItems.value = [
      {
        id: "item-1",
        fileId: up1.fileId,
        fileName: up1.fileName,
        localFile: file1,
        uploadState: "uploaded",
        uploadedInSession: true
      },
      {
        id: "item-2",
        fileId: up2.fileId,
        fileName: up2.fileName,
        localFile: file2,
        uploadState: "uploaded",
        uploadedInSession: true
      }
    ];

    // 填写银行转账必填字段并直接提交
    exposed.form.amountCents = "12000";
    exposed.form.payeeName = "云采供应商";
    exposed.form.paymentMethod = "bank_transfer";
    exposed.form.payeeAccountName = "云采供应商账户";
    exposed.form.payeeBankName = "中国银行昆明分行";
    exposed.form.payeeBankAccount = "6216610000123456";
    exposed.form.reason = "办公设备付款";

    await exposed.savePayment(true);

    expect(callOrder).toEqual([
      "preupload:送货单.pdf",
      "preupload:收据照片.png",
      "create",
      "attach:file-1:other",
      "attach:file-2:other",
      "submit"
    ]);
    expect(exposed.dialogError.value).toBe("");
    expect(emitted).toContainEqual({ event: "completed", args: ["claim-att-1"] });
    stop();
  });

  it("任一附件绑定失败时阻断提交审批，弹窗明确提示草稿已创建，且支持不重复建单重试或跳转草稿单", async () => {
    const v1Detail = makeDetail();
    apiMocks.fetchProcurementDetail.mockResolvedValue(v1Detail);
    apiMocks.createExpenseClaim.mockResolvedValue({
      id: "claim-fail-1",
      code: "BX-2026-0209",
      status: "draft",
      requestedAmountCents: "5000"
    });
    apiMocks.fetchExpenseClaimActionCapability.mockResolvedValue({
      claimId: "claim-fail-1",
      availableActions: ["attach_expense_claim_attachment", "submit_expense_claim"],
      removableAttachmentIds: []
    });
    apiMocks.attachExpenseClaimAttachment
      .mockResolvedValueOnce({ id: "att-ok-1" })
      .mockRejectedValueOnce(new Error("存储服务暂时不可用"));

    const { exposed, emitted, stop } = setupDialog({ detail: v1Detail });
    exposed.form.amountCents = "5000";
    exposed.form.payeeName = "现金收款商户";
    exposed.form.paymentMethod = "cash";
    exposed.form.reason = "零星杂物采购";
    exposed.attachmentItems.value = [
      {
        id: "item-ok-1",
        fileId: "file-ok-1",
        fileName: "凭证1.png",
        uploadState: "uploaded",
        uploadedInSession: true
      },
      {
        id: "item-ok-2",
        fileId: "file-ok-2",
        fileName: "凭证2.pdf",
        uploadState: "uploaded",
        uploadedInSession: true
      }
    ];

    await exposed.savePayment(true);

    // 关键断言：绝对不调用 submitExpenseClaim，草稿保留，弹窗报错清晰
    expect(apiMocks.createExpenseClaim).toHaveBeenCalledTimes(1);
    expect(apiMocks.submitExpenseClaim).not.toHaveBeenCalled();
    expect(exposed.createdDraft.value).toEqual({ id: "claim-fail-1", code: "BX-2026-0209" });
    expect(exposed.hasPendingAttachments.value).toBe(true);
    expect(exposed.draftRecoveryActionLabel.value).toBe("前往草稿单补传附件");
    expect(exposed.draftRecoveryMessage.value).toContain("补传失败附件");
    expect(exposed.boundAttachmentFileIds.value).toEqual(["file-ok-1"]);
    expect(exposed.dialogError.value).toContain("BX-2026-0209");
    expect(exposed.dialogError.value).toContain("凭证2.pdf");
    expect(exposed.dialogError.value).toContain("已停止提交审批");
    expect(emitted).toContainEqual({ event: "draft-created", args: ["claim-fail-1"] });
    expect(emitted.some((item) => item.event === "completed")).toBe(false);

    // 附件全部绑定成功后，若仅最终提交审批失败，恢复条文案与按钮动态切换为「前往草稿单继续处理」
    apiMocks.attachExpenseClaimAttachment.mockResolvedValueOnce({ id: "att-ok-2" });
    apiMocks.submitExpenseClaim.mockRejectedValueOnce(new Error("审批节点暂未就绪"));

    await exposed.savePayment(true);
    expect(apiMocks.createExpenseClaim).toHaveBeenCalledTimes(1);
    expect(apiMocks.attachExpenseClaimAttachment).toHaveBeenCalledTimes(3);
    expect(exposed.hasPendingAttachments.value).toBe(false);
    expect(exposed.draftRecoveryActionLabel.value).toBe("前往草稿单继续处理");
    expect(exposed.draftRecoveryMessage.value).toContain("基础信息与附件已保存");
    expect(exposed.dialogError.value).toContain("提交审批失败");

    // 再次重试仅提交审批，不重复建草稿也不重复绑定附件
    apiMocks.submitExpenseClaim.mockResolvedValueOnce({
      id: "claim-fail-1",
      status: "approval_pending",
      submittedAt: "2026-12-10T06:20:00.000Z"
    });

    await exposed.savePayment(true);
    expect(apiMocks.createExpenseClaim).toHaveBeenCalledTimes(1);
    expect(apiMocks.attachExpenseClaimAttachment).toHaveBeenCalledTimes(3);
    expect(apiMocks.submitExpenseClaim).toHaveBeenCalledTimes(2);
    expect(apiMocks.submitExpenseClaim).toHaveBeenLastCalledWith("claim-fail-1");
    expect(emitted).toContainEqual({ event: "completed", args: ["claim-fail-1"] });

    // 验证前往草稿单跳转按钮事件
    exposed.createdDraft.value = { id: "claim-fail-1", code: "BX-2026-0209" };
    exposed.openCreatedDraft();
    expect(emitted).toContainEqual({ event: "open-draft", args: ["claim-fail-1"] });
    stop();
  });

  it("保存为草稿模式（含选填附件）仅创建草稿并绑定附件，不调用 submitExpenseClaim", async () => {
    const v1Detail = makeDetail();
    apiMocks.fetchProcurementDetail.mockResolvedValue(v1Detail);
    apiMocks.createExpenseClaim.mockResolvedValue({
      id: "claim-draft-only",
      code: "BX-2026-0301",
      status: "draft",
      requestedAmountCents: "3500"
    });
    apiMocks.fetchExpenseClaimActionCapability.mockResolvedValue({
      claimId: "claim-draft-only",
      availableActions: ["attach_expense_claim_attachment", "submit_expense_claim"],
      removableAttachmentIds: []
    });
    apiMocks.uploadExpenseClaimPreCreateDraftAttachmentFile.mockResolvedValue({ id: "file-draft-1" });
    apiMocks.attachExpenseClaimAttachment.mockResolvedValue({ id: "att-draft-1" });

    const { exposed, emitted, stop } = setupDialog({ detail: v1Detail });
    exposed.form.amountCents = "3500";
    exposed.form.payeeName = "支付宝商户";
    exposed.form.paymentMethod = "alipay";
    exposed.form.payeeNote = "";
    exposed.form.reason = "临时采购办公用品";
    const receiptFile = new File(["ok"], "receipt.jpg", { type: "image/jpeg" });
    const uploaded = await exposed.handlePreCreateAttachmentUpload(receiptFile, { idempotencyKey: "k-draft-1" });
    exposed.attachmentItems.value = [
      {
        id: "draft-item-1",
        fileId: uploaded.fileId,
        fileName: uploaded.fileName,
        localFile: receiptFile,
        uploadState: "uploaded",
        uploadedInSession: true
      }
    ];

    await exposed.savePayment(false);

    const payload = apiMocks.createExpenseClaim.mock.calls[0]![0];
    expect(payload.paymentMethod).toBe("alipay");
    expect(payload.reason).toBe("临时采购办公用品");
    expect(payload).not.toHaveProperty("payeeAccountName");
    expect(payload).not.toHaveProperty("payeeBankName");
    expect(payload).not.toHaveProperty("payeeBankAccount");
    expect(apiMocks.uploadExpenseClaimPreCreateDraftAttachmentFile).toHaveBeenCalledTimes(1);
    expect(apiMocks.attachExpenseClaimAttachment).toHaveBeenCalledWith("claim-draft-only", {
      fileId: "file-draft-1",
      category: "other"
    });
    expect(apiMocks.submitExpenseClaim).not.toHaveBeenCalled();
    expect(emitted).toContainEqual({ event: "completed", args: ["claim-draft-only"] });
    stop();
  });

  it("弹窗 SSR 渲染包含固定底部操作栏、双列表单及选填附件上传区", async () => {
    const app = createSSRApp(GeneralProcurementPaymentDialog, {
      visible: true,
      detail: makeDetail(),
      paymentSubjectOptions: projectSubjectOptions
    });
    app.component("JgMoneyInput", () => h("span", { "data-money-input": "true" }));
    app.component("TDialog", {
      props: ["header", "visible"],
      setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () =>
          h("section", { "data-dialog": "true" }, [
            h("h3", String(props.header ?? "")),
            h("div", { class: "body" }, slots.default?.()),
            h("footer", slots.footer?.())
          ]);
      }
    });
    for (const name of ["TAlert", "TButton", "TInput", "TSelect", "TTextarea", "TUpload", "TTag", "TPopconfirm"]) {
      app.component(name, {
        props: ["message"],
        setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () => h("div", [props.message ? String(props.message) : null, slots.default?.()]);
        }
      });
    }

    const html = await renderToString(app);
    expect(html).toContain("发起综合采购付款审批");
    expect(html).toContain("本次付款金额（元）");
    expect(html).toContain("拟付款主体");
    expect(html).toContain("收款对象");
    expect(html).toContain("收款方式");
    expect(html).toContain("收款账户名称");
    expect(html).toContain("开户银行");
    expect(html).toContain("收款账号");
    expect(html).toContain("付款依据附件（选填）");
    expect(html).toContain("取消");
    expect(html).toContain("保存为草稿");
    expect(html).toContain("直接提交付款审批");
    expect(html).toContain("采购预估金额");
    expect(html).toContain("已申请金额");
    expect(html).toContain("剩余参考金额");
    expect(html).not.toContain("还可申请");
  });

  it("综合采购付款弹窗展示参考金额摘要，已有有效付款和退回草稿时仅将有效单计入已申请并给出防重提醒", async () => {
    const detailWithExisting = makeDetail({
      requestProtocolVersion: 2,
      estimatedAmount: "1000.00",
      requestedAmountCents: null,
      payments: [
        {
          id: "claim-active",
          code: "BX-2026-0901",
          claimType: "incidental_expense",
          status: "approval_pending",
          requestedAmountCents: "100000",
          fundedAmountCents: "0",
          canOpen: true,
          canCancel: false
        },
        {
          id: "claim-draft",
          code: "BX-2026-0902",
          claimType: "incidental_expense",
          status: "draft",
          requestedAmountCents: "100000",
          fundedAmountCents: "0",
          canOpen: true,
          canCancel: false
        }
      ]
    });

    const app = createSSRApp(GeneralProcurementPaymentDialog, {
      visible: true,
      detail: detailWithExisting,
      paymentSubjectOptions: projectSubjectOptions
    });
    app.component("JgMoneyInput", () => h("span", { "data-money-input": "true" }));
    app.component("TDialog", {
      props: ["header", "visible"],
      setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
        return () =>
          h("section", { "data-dialog": "true" }, [
            h("h3", String(props.header ?? "")),
            h("div", { class: "body" }, slots.default?.()),
            h("footer", slots.footer?.())
          ]);
      }
    });
    for (const name of ["TAlert", "TButton", "TInput", "TSelect", "TTextarea", "TUpload", "TTag", "TPopconfirm"]) {
      app.component(name, {
        props: ["message"],
        setup(props: Record<string, unknown>, { slots }: { slots: Slots }) {
          return () => h("div", [props.message ? String(props.message) : null, slots.default?.()]);
        }
      });
    }

    const html = await renderToString(app);
    expect(html).toContain("采购预估金额");
    expect(html).toContain("¥1,000.00");
    expect(html).toContain("已申请金额（1 笔）");
    expect(html).toContain("剩余参考金额");
    expect(html).toContain("¥0.00（已满额）");
    expect(html).toContain("谨防重复申请");
    expect(html).toContain("1 笔未提交或已退回草稿");
    expect(html).not.toContain("¥2,000.00");
    expect(html).not.toContain("还可申请");
  });

  it("付款弹窗升级为统一 JgFileUploader 预传直删，综合采购新建弹窗支持预计金额失焦正数校验、单行删除与精简 placeholder", () => {
    const paymentDialogSource = readFileSync(
      new URL("./components/GeneralProcurementPaymentDialog.vue", import.meta.url),
      "utf8"
    );
    expect(paymentDialogSource).toContain("<JgFileUploader");
    expect(paymentDialogSource).toContain("uploadExpenseClaimPreCreateDraftAttachmentFile");
    expect(paymentDialogSource).not.toContain("<t-popconfirm");
    expect(paymentDialogSource).not.toContain("uploadExpenseClaimDraftAttachmentFile");

    const draftDrawerSource = readFileSync(
      new URL("./components/ProcurementDraftDrawer.vue", import.meta.url),
      "utf8"
    );
    expect(draftDrawerSource).toContain("validatePositiveEstimate");
    expect(draftDrawerSource).toContain('@blur="handleEstimateBlur"');
    expect(draftDrawerSource).toContain('placeholder="选填，预计金额（元）"');
    expect(draftDrawerSource).not.toContain('placeholder="整单独立预计金额（元，最多四位小数），未定可留空"');

    const requestGridSource = readFileSync(
      new URL("./components/GeneralProcurementRequestGrid.vue", import.meta.url),
      "utf8"
    );
    expect(requestGridSource).toContain("JgBusinessGridRowActionsCell");
    expect(requestGridSource).toContain("remove: removeLine");
  });
});
