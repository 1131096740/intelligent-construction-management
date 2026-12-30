import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeBusinessStatusSummaryItems } from "../../components/business-status-summary.config";
import {
  buildContractDetailHeader,
  buildContractFlowSummary,
  buildContractFundTimeline,
  canRequestContractChangeEligibility,
  contractActionLabel,
  contractDetailTabs,
  contractPaymentLedgerColumns,
  contractPaymentTermColumns,
  contractSettlementLedgerColumns,
  contractSettlementBlockMessage,
  detailEvidenceKinds,
  contractOverviewBaseInfo,
  formatContractDetailYuan,
  matchesContractIdentity,
  normalizeAndFilterContractChainLinks,
  resolveContractDetailTypeBadges,
  resolveContractHeaderNextStep,
  richContractTypeLabels,
  simpleContractSummary,
  type DetailMetaItem
} from "./contract-detail.config";

const sampleContractDetailMeta: DetailMetaItem[] = [
  { label: "当前状态", value: "待用章", tone: "warning" },
  { label: "当前版本", value: "原合同 v1" },
  { label: "责任部门", value: "合同部" },
  { label: "当前待办人", value: "王工" },
  { label: "下一步动作", value: "办理用章", tone: "warning" }
];

const sampleContractBaseInfo: DetailMetaItem[] = [
  { label: "项目", value: "一标段主体工程" },
  { label: "相对方", value: "材料供应商" },
  { label: "合同金额", value: "¥1,200,000.00" },
  { label: "签订日期", value: "2026-06-18" },
  { label: "合同类型", value: "材料采购" },
  { label: "创建人", value: "项目经理 张工" }
];

describe("contract detail page configuration", () => {
  it("uses approved signing action labels and all three evidence kinds", () => {
    expect(contractActionLabel("approve_seal", "用章通过")).toBe("同意用章");
    expect(contractActionLabel("approve_seal", "确认用章通过", false)).toBe("确认用章通过");
    expect(contractActionLabel("complete_seal", "完成用章")).toBe("确认已完成我方签署与盖章");
    expect(contractActionLabel("upload_final_contract", "上传归档件")).toBe("上传双方最终版");
    expect(contractActionLabel("return_final_contract", "退回")).toBe("退回补正");
    expect(contractActionLabel("confirm_final_contract", "确认")).toBe("确认归档");
    expect(contractActionLabel("download_approval_form", "下载")).toBe("审批单下载");
    expect(detailEvidenceKinds).toEqual([
      "counterparty_signed_approval",
      "mutually_signed_final",
      "approval_form"
    ]);
  });

  it("does not request contract change eligibility for read-only finance or administration roles", () => {
    expect(canRequestContractChangeEligibility(["contract_staff"])).toBe(true);
    expect(canRequestContractChangeEligibility(["contract_director"])).toBe(true);
    expect(canRequestContractChangeEligibility(["finance_staff"])).toBe(false);
    expect(canRequestContractChangeEligibility(["finance_director"])).toBe(false);
    expect(canRequestContractChangeEligibility(["comprehensive_director"])).toBe(false);
  });

  it("uses the standard detail structure without native sensitive controls", () => {
    const source = readFileSync(new URL("./ContractDetailPage.vue", import.meta.url), "utf8");
    const overviewSection = readFileSync(
      new URL("./components/ContractDetailOverviewSection.vue", import.meta.url),
      "utf8"
    );
    expect(source).toContain("<JgDetailHeader");
    expect(source).not.toContain("<JgTaskCard");
    expect(source).not.toContain("<BusinessEntryGrid");
    expect(source).not.toContain("当前不可办理原因");
    expect(source).not.toContain("结算前置说明");
    expect(source).toContain("<JgDetailTabs");
    expect(source).toContain("<ApprovalProgressPanel");
    expect(source).toContain('business-type="contract_seal"');
    expect(source).toContain('business-type="contract_archive"');
    expect(source).not.toContain("<ApprovalTimeline");
    expect(source).toContain("<JgAttachmentPanel");
    expect(source).toContain("<ContractDetailOverviewSection");
    expect(overviewSection).toContain('aria-label="合同文件预览"');
    expect(overviewSection).not.toContain("<input");
    expect(source).toContain("<BusinessFeedback");
    expect(source).toContain("<SensitiveActionDialog");
    expect(source).toContain("<JgFileUploader");
    expect(source).not.toContain("<input");
    expect(source).not.toContain("confirmSensitiveAction");
    expect(source).not.toContain("promptSensitiveActionReason");
    expect(source).toContain("upload_final_contract");
    expect(source).toContain("complete_seal");
    expect(source).toContain("return_final_contract");
    expect(source).toContain("confirm_final_contract");
    expect(source).toContain("formalFilePreview");
    expect(source).toContain('accessMode: "preview"');
    expect(source).toContain("ownerContractRisk");
    expect(source).toContain("ownerContractRiskConfirmed");
    expect(source).toContain("<t-checkbox");
    expect(source).toContain("canInitiateContractPayment");
    expect(source).toContain("openPaymentWorkbench");
    expect(source).toContain('path: "/付款工作台"');
    expect(source).toContain("发起付款");
  });

  it("organizes contract facts by task instead of an infinite card stack", () => {
    expect(contractDetailTabs.map((tab) => tab.label)).toEqual([
      "概览",
      "流程办理",
      "版本与条款",
      "凭证资料",
      "结算与付款",
      "关联与审计"
    ]);
  });

  it("builds a de-duplicated standard contract header", () => {
    expect(buildContractDetailHeader(
      "HT-2026-001",
      "HT-2026-001 · 钢材采购合同",
      sampleContractDetailMeta,
      sampleContractBaseInfo
    )).toEqual({
      businessCode: "HT-2026-001",
      title: "钢材采购合同",
      status: "待用章",
      statusTone: "warning",
      owner: "王工 · 合同部",
      currentNode: "待用章",
      nextStep: "办理用章",
      amount: "¥1,200,000.00"
    });
    expect(contractOverviewBaseInfo(sampleContractBaseInfo).map((item) => item.label)).not.toContain("合同金额");
  });

  it("does not fall back to hardcoded sample contract data when backend detail is absent", () => {
    const configSource = readFileSync(new URL("./contract-detail.config.ts", import.meta.url), "utf8");
    const detailPageSource = readFileSync(new URL("./ContractDetailPage.vue", import.meta.url), "utf8");
    expect(configSource).not.toContain("HT-2026-001 · 钢材采购合同");
    expect(configSource).not.toContain("¥1,200,000.00");
    expect(configSource).not.toContain("王工");
    expect(detailPageSource).toContain("contractDetail.value?.meta ?? []");
    expect(detailPageSource).toContain("contractDetail.value?.baseInfo ?? []");
    expect(detailPageSource).toContain("contractDetail.value?.paymentTermStages ?? []");
  });

  it("builds a compact flow summary from existing contract detail fields", () => {
    expect(buildContractFlowSummary(sampleContractDetailMeta, sampleContractBaseInfo)).toEqual([
      { label: "当前状态", value: "待用章", tone: "warning" },
      { label: "当前版本", value: "原合同 v1" },
      { label: "合同金额", value: "¥1,200,000.00" },
      { label: "当前待办人", value: "王工" },
      { label: "下一步动作", value: "办理用章", tone: "warning" }
    ]);
  });

  it("stays compatible with the shared business status summary component", () => {
    expect(normalizeBusinessStatusSummaryItems(buildContractFlowSummary([], []))).toEqual([
      { label: "当前状态", value: "-", tone: "default" },
      { label: "当前版本", value: "-", tone: "default" },
      { label: "合同金额", value: "-", tone: "default" },
      { label: "当前待办人", value: "-", tone: "default" },
      { label: "下一步动作", value: "-", tone: "default" }
    ]);
  });

  it("uses a dash when flow summary source fields are missing", () => {
    expect(buildContractFlowSummary([], [])[2]).toEqual({
      label: "合同金额",
      value: "-",
      tone: undefined
    });
  });

  it("shows multi-stage payment term traceability columns", () => {
    expect(contractPaymentTermColumns.map((column) => column.title)).toEqual([
      "版本",
      "状态",
      "适用合同版本",
      "计算依据",
      "比例",
      "账期",
      "触发事件",
      "操作"
    ]);
  });

  it("states that non-effective contracts block settlement creation", () => {
    expect(contractSettlementBlockMessage).toBe(
      "合同尚未生效，暂不可发起结算；结算未生效前不可创建付款申请。"
    );
  });

  it("shows contract settlement and payment ledger columns", () => {
    expect(contractSettlementLedgerColumns.map((column) => column.title)).toEqual([
      "结算编号",
      "期次",
      "更新时间",
      "结算方式",
      "本期结算金额",
      "期前累计结算",
      "期后累计结算",
      "审批状态",
      "归档状态",
      "操作"
    ]);
    expect(contractPaymentLedgerColumns.map((column) => column.title)).toEqual([
      "付款申请单号",
      "关联结算",
      "申请金额",
      "已批金额",
      "已实付金额",
      "最近付款日期",
      "审批状态",
      "付款状态",
      "凭证状态",
      "操作"
    ]);
  });

  it("builds a reverse chronological fund timeline from settlement and payment rows", () => {
    expect(
      buildContractFundTimeline(
        [
          {
            id: "settlement-1",
            settlementNo: "JS-001",
            period: "2026-06",
            settlementDate: "2026-06-30",
            settlementMethod: "过程结算",
            currentAmount: "¥100.00",
            cumulativeBeforeAmount: "¥0.00",
            cumulativeAfterAmount: "¥100.00",
            approvalStatus: "已通过",
            archiveStatus: "已生效"
          }
        ],
        [
          {
            id: "payment-1",
            paymentNo: "FK-001",
            settlementNo: "JS-001",
            requestedAmount: "¥80.00",
            approvedAmount: "¥80.00",
            paidAmount: "¥50.00",
            paymentDate: "2026-07-02",
            approvalStatus: "已批待付",
            paymentStatus: "部分付款",
            voucherStatus: "已上传"
          }
        ]
      ).map((item) => ({
        id: item.id,
        title: item.title,
        amount: item.amount,
        tone: item.tone
      }))
    ).toEqual([
      { id: "payment:payment-1", title: "付款 FK-001", amount: "¥50.00", tone: "warning" },
      { id: "settlement:settlement-1", title: "结算 JS-001", amount: "¥100.00", tone: "success" }
    ]);
  });

  it("includes professional_subcontract label in richContractTypeLabels", () => {
    expect(richContractTypeLabels.professional_subcontract).toBe("专业分包合同");
  });

  it("matches contract capability by either display code or immutable UUID (P0-11)", () => {
    const capability = { id: "HT-2026-001", contractId: "8b68e094-1111-4222-8333-444455556666" };
    expect(matchesContractIdentity(capability, "HT-2026-001")).toBe(true);
    expect(matchesContractIdentity(capability, "8b68e094-1111-4222-8333-444455556666")).toBe(true);
    expect(matchesContractIdentity(capability, "HT-2026-999")).toBe(false);
    expect(matchesContractIdentity(capability, "")).toBe(false);
    expect(matchesContractIdentity({ id: "HT-2026-001" }, "8b68e094-1111-4222-8333-444455556666")).toBe(false);

    const detailPageSource = readFileSync(new URL("./ContractDetailPage.vue", import.meta.url), "utf8");
    expect(detailPageSource).toContain(':business-id="contractDetail.contractId || contractDetail.id"');
    expect(detailPageSource).toContain(':contract-id="contractDetail.contractId || contractDetail.id"');
    expect(detailPageSource).toContain("() => contractDetail.value?.contractId || contractDetail.value?.id");
    expect(
      detailPageSource.match(/contractId:\s*contractDetail\.value\.contractId\s*\|\|\s*contractDetail\.value\.id/g)
    ).toHaveLength(2);
    expect(detailPageSource).not.toContain("contractId: contractDetail.value.id");
    expect(detailPageSource).not.toContain("capability.id !== routeId");
    expect(detailPageSource).not.toContain("capability.id !== currentRouteContractId");
    expect(detailPageSource).not.toContain("capability.id === contractId");
  });

  it("canonicalizes contract chain links to Chinese routes and filters links by user roles", () => {
    const rawLinks = [
      { label: "关联合同台账", to: "/contracts" },
      { label: "关联结算", to: "/settlements" },
      { label: "归档资料", to: "/archives" },
      { label: "审计日志", to: "/audit" }
    ];

    // contract_staff has contract_workbench, settlement_workbench, archives; NO audit_logs
    expect(
      normalizeAndFilterContractChainLinks(rawLinks, ["contract_staff"], ["contract_staff"]).map((l) => l.to)
    ).toEqual(["/合同工作台", "/结算工作台", "/资料库"]);

    // chairman has all four
    expect(
      normalizeAndFilterContractChainLinks(rawLinks, ["chairman"], ["chairman"]).map((l) => l.to)
    ).toEqual(["/合同工作台", "/结算工作台", "/资料库", "/审计日志"]);

    // project_manager has contract_workbench, settlement_workbench, archives (project-scoped); NO audit_logs
    expect(
      normalizeAndFilterContractChainLinks(rawLinks, ["project_manager"], []).map((l) => l.to)
    ).toEqual(["/合同工作台", "/结算工作台", "/资料库"]);

    // specific settlement detail link stays visible and canonicalized
    expect(
      normalizeAndFilterContractChainLinks([{ label: "关联结算", to: "/settlements/JS-2026-018" }], ["employee"], [])
    ).toEqual([{ label: "关联结算", to: "/结算管理/JS-2026-018" }]);
  });

  it("reconciles contradictory nextStep vs settlementBlockMessage and enforces archive/supplement UI guards", () => {
    expect(
      resolveContractHeaderNextStep("可发起结算", "合同类型未明确或不支持结算，请先核对合同类型")
    ).toBe("请先核对合同类型");
    expect(
      resolveContractHeaderNextStep("可发起结算", "合同已生效，可发起结算")
    ).toBe("可发起结算");

    const detailPage = readFileSync(new URL("./ContractDetailPage.vue", import.meta.url), "utf8");
    const signedChanges = readFileSync(new URL("./SignedContractChanges.vue", import.meta.url), "utf8");
    const archiveSection = readFileSync(new URL("./ContractSignedArchiveSection.vue", import.meta.url), "utf8");
    const dualReview = readFileSync(new URL("./ContractSignedArchiveDualReviewSection.vue", import.meta.url), "utf8");
    const workbench = readFileSync(new URL("./ContractWorkbenchPage.vue", import.meta.url), "utf8");
    const listPage = readFileSync(new URL("./ContractListPage.vue", import.meta.url), "utf8");

    expect(detailPage).toContain("isContractFundsSummaryRestricted");
    expect(detailPage).toContain("archiveBundleDisabledReason");
    expect(detailPage).not.toContain('openRouteInNewTab(router, { path: "/合同工作台/新建"');
    expect(signedChanges).toContain("formatYuanDisplay");
    expect(signedChanges).toContain("<template #footer>");
    expect(archiveSection).toContain("<JgFileUploader");
    expect(archiveSection).not.toContain("<t-popconfirm");
    expect(dualReview).toContain("<JgFileUploader");
    expect(dualReview).not.toContain("<t-popconfirm");
    expect(workbench).toContain("isUnavailableEditTarget");
    expect(listPage).toContain("formatContractRowAmount");
    expect(listPage).toContain("resolveContractRowRelationshipLabel");
    expect(listPage).toContain('return "待确认分类";');
    expect(listPage).not.toContain('return "表内（我方签约）";');
  });

  it("formats contract amounts via pure string/BigInt money helpers and delegates 4-decimal uppercase to rmb-uppercase", () => {
    expect(formatContractDetailYuan(1200000)).toBe("¥1,200,000.00");
    expect(formatContractDetailYuan(12500.005)).toBe("¥12,500.0050");
    expect(formatContractDetailYuan(-1250.5)).toBe("-¥1,250.50");
    expect(formatContractDetailYuan("90071992547409.9345")).toBe("¥90,071,992,547,409.9345");

    const summary = simpleContractSummary(
      {
        contractTypeKey: "material_purchase",
        contractRelationship: "in_ledger",
        contractName: "钢材采购合同",
        contractNo: "HT-2026-088",
        amountNature: "fixed",
        amountYuan: 10050.06,
        advanceLimitYuan: null,
        taxRatePercent: "13",
        invoiceType: "增值税专用发票",
        pricingMode: "tax_inclusive",
        signDate: "2026-06-01",
        startDate: "2026-06-02",
        endDate: "2026-12-31",
        deliveryLocation: "昆明工地",
        qualityRequirement: "国标一等品",
        settlementMethod: "按实结算",
        paymentTermsText: "货到验收付款",
        extraClausesText: "",
        partyA: { name: "甲方公司" },
        partyB: { name: "乙方公司" }
      } as never,
      [
        { label: "合同金额", value: "¥12500.0050" },
        { label: "原版本合同金额", value: "¥10050.0600" }
      ]
    );
    expect(summary.terms.find((item) => item.label === "合同金额")?.value).toBe("¥12,500.0050");
    expect(summary.terms.find((item) => item.label === "原合同金额")?.value).toBe("¥10,050.0600");
    expect(summary.terms.find((item) => item.label === "金额大写")?.value).toBe("人民币壹万贰仟伍佰元零伍厘");

    const configSource = readFileSync(new URL("./contract-detail.config.ts", import.meta.url), "utf8");
    expect(configSource).not.toContain("Intl.NumberFormat");
    expect(configSource).not.toContain("uppercaseFromYuan4Units");
    expect(configSource).toContain("formatRmbUppercaseFromTenThousandths");

    const overviewSource = readFileSync(
      new URL("./components/ContractDetailOverviewSection.vue", import.meta.url),
      "utf8"
    );
    expect(overviewSource).toContain("jg-readable-prose");
    expect(overviewSource).toContain("alignedBillColumns");
    expect(overviewSource).toContain('column.source.type === "number" ? ("right" as const) : ("left" as const)');
  });

  it("PR4 Stream A: simplifies V1 contract archive UX (1-click auto-upload, 1 checkbox, gallery confirm, no popconfirm on remove, watermark-safe z-index)", () => {
    const detailPage = readFileSync(new URL("./ContractDetailPage.vue", import.meta.url), "utf8");
    expect(detailPage).not.toContain("submitContractArchiveUpload");
    expect(detailPage).not.toMatch(/>\s*提交归档件\s*<\/t-button>/u);
    expect(detailPage).toContain("finalUploadConfirmedAll");
    expect(detailPage).toContain("finalArchiveConfirmedAll");
    expect(detailPage).not.toContain("<t-checkbox-group");
    expect(detailPage).toContain(':items="confirmArchiveGalleryItems"');
    expect(detailPage).toContain('v-if="contractArchiveRecordOptions.length > 1"');

    const extCreate = readFileSync(new URL("./ExternalContractCreatePage.vue", import.meta.url), "utf8");
    expect(extCreate).toContain("<JgFileUploader");
    expect(extCreate).not.toContain("<t-popconfirm");

    const extDetail = readFileSync(new URL("./ExternalContractDetailPage.vue", import.meta.url), "utf8");
    expect(extDetail).toContain("<JgFileUploader");
    expect(extDetail).not.toContain('"上传并立即归档生效"');
    expect(extDetail).toContain('"确认归档并生效"');

    const simpleAttachments = readFileSync(
      new URL("./workbench/SimpleContractAttachments.vue", import.meta.url),
      "utf8"
    );
    expect(simpleAttachments).not.toContain("<t-popconfirm");
    expect(simpleAttachments).toContain("registerPasteUploader");
    expect(simpleAttachments).toContain(':z-index="2550"');
  });

  it("Handfeel B: renames free-text settlement field to 合同约定结算条款, adds 系统结算口径, and echoes dual badges in detail & archive dialogs", () => {
    const makeForm = (
      contractTypeKey: "other" | "general_direct_payment" | "material_purchase",
      contractRelationship: "in_ledger" | "upward" | "affiliate" = "in_ledger"
    ) =>
      ({
        contractTypeKey,
        contractRelationship,
        contractName: "测试合同",
        contractNo: "HT-2026-HB",
        amountNature: "fixed",
        amountYuan: 50000,
        advanceLimitYuan: null,
        taxRatePercent: "6",
        invoiceType: "增值税专用发票",
        pricingMode: "tax_inclusive",
        signDate: "2026-12-30",
        startDate: "2026-12-30",
        endDate: "2027-06-30",
        deliveryLocation: "昆明项目现场",
        qualityRequirement: "合格",
        settlementMethod: "验收合格后一次性结算",
        paymentTermsText: "结算后 15 日内付款",
        extraClausesText: "",
        partyA: { name: "甲方公司" },
        partyB: { name: "乙方公司" }
      }) as never;

    const otherSummary = simpleContractSummary(makeForm("other", "in_ledger"));
    const sysIdx = otherSummary.terms.findIndex((t) => t.label === "系统结算口径");
    const clauseIdx = otherSummary.terms.findIndex((t) => t.label === "合同约定结算条款");
    expect(sysIdx).toBeGreaterThan(-1);
    expect(clauseIdx).toBe(sysIdx + 1);
    expect(otherSummary.terms[sysIdx]).toEqual({
      label: "系统结算口径",
      value: "需先结算后付款",
      badgeTone: "primary"
    });
    expect(otherSummary.terms[clauseIdx]).toEqual({
      label: "合同约定结算条款",
      value: "验收合格后一次性结算"
    });
    expect(otherSummary.terms.some((t) => t.label === "结算方式")).toBe(false);

    const directSummary = simpleContractSummary(makeForm("general_direct_payment", "in_ledger"));
    expect(directSummary.terms.find((t) => t.label === "系统结算口径")).toEqual({
      label: "系统结算口径",
      value: "免结算·按合同直付",
      badgeTone: "warning"
    });

    const upwardSummary = simpleContractSummary(makeForm("other", "upward"));
    expect(upwardSummary.terms.find((t) => t.label === "系统结算口径")).toEqual({
      label: "系统结算口径",
      value: "对上结算",
      badgeTone: "default"
    });

    expect(
      resolveContractDetailTypeBadges({
        simpleForm: { contractTypeKey: "general_direct_payment", contractRelationship: "in_ledger" }
      })
    ).toMatchObject({
      categoryLabel: "其他合同",
      settlementBadge: { label: "免结算·按合同直付", tone: "warning" }
    });
    expect(
      resolveContractDetailTypeBadges({
        simpleForm: { contractTypeKey: "other", contractRelationship: "in_ledger" }
      })
    ).toMatchObject({
      categoryLabel: "其他合同",
      settlementBadge: { label: "需先结算后付款", tone: "primary" }
    });
    expect(
      resolveContractDetailTypeBadges({
        baseInfo: [{ label: "合同类型", value: "直接付款合同" }],
        meta: [{ label: "合同分类", value: "表内（我方签约）" }]
      })
    ).toMatchObject({
      categoryLabel: "其他合同",
      settlementBadge: { label: "免结算·按合同直付", tone: "warning" }
    });
    expect(
      resolveContractDetailTypeBadges({
        contractTypeKey: "other",
        settlementMode: "direct_payment",
        simpleForm: { contractTypeKey: "other", contractRelationship: "in_ledger" }
      })
    ).toMatchObject({
      categoryLabel: "其他合同",
      settlementBadge: { label: "免结算·按合同直付", tone: "warning" }
    });
    expect(
      resolveContractDetailTypeBadges({
        contractTypeKey: "general_direct_payment",
        settlementMode: "direct_payment",
        simpleForm: { contractTypeKey: "other", contractRelationship: "in_ledger" }
      })
    ).toMatchObject({
      categoryLabel: "其他合同",
      settlementBadge: { label: "免结算·按合同直付", tone: "warning" }
    });
    const legacyDirectSummary = simpleContractSummary(makeForm("other", "in_ledger"), undefined, {
      contractTypeKey: "other",
      settlementMode: "direct_payment"
    });
    expect(legacyDirectSummary.terms.find((t) => t.label === "系统结算口径")).toEqual({
      label: "系统结算口径",
      value: "免结算·按合同直付",
      badgeTone: "warning"
    });
    expect(resolveContractDetailTypeBadges({ baseInfo: [], meta: [] })).toBeNull();

    const overviewSource = readFileSync(
      new URL("./components/ContractDetailOverviewSection.vue", import.meta.url),
      "utf8"
    );
    expect(overviewSource).toContain('return ["质量要求", "合同约定结算条款", "付款条款"].includes(label);');
    expect(overviewSource).toContain("<JgStatusTag");

    const detailPage = readFileSync(new URL("./ContractDetailPage.vue", import.meta.url), "utf8");
    expect(detailPage).toContain("contractTypeBadges?.categoryLabel");
    expect(detailPage).toContain("contractTypeBadges?.settlementBadge");
    expect(detailPage).toContain(':contract-category-label="contractTypeBadges?.categoryLabel"');
    expect(detailPage).toContain(':settlement-badge="contractTypeBadges?.settlementBadge ?? null"');
    expect(detailPage).toContain("<EffectiveContractTypeCorrection");
    expect(detailPage).toContain("visibleDirectPaymentCostReminder");
    expect(detailPage).toContain("直接付款合同已实付，尚未完全确认项目成本");
    expect(detailPage).toContain("前往履约登记与确认");

    const archiveSection = readFileSync(new URL("./ContractSignedArchiveSection.vue", import.meta.url), "utf8");
    expect(archiveSection).toContain("contractCategoryLabel?: string;");
    expect(archiveSection).toContain('data-testid="archive-contract-mode-strip"');
    expect(archiveSection).toContain("<JgStatusTag");

    const dualReview = readFileSync(new URL("./ContractSignedArchiveDualReviewSection.vue", import.meta.url), "utf8");
    expect(dualReview).toContain('data-testid="dual-archive-submit-mode-strip"');
    expect(dualReview).toContain('data-testid="dual-archive-confirm-mode-strip"');
    expect(dualReview).toContain("<JgStatusTag");

    const extDetail = readFileSync(new URL("./ExternalContractDetailPage.vue", import.meta.url), "utf8");
    expect(extDetail).toContain("resolveContractTypeDisplayBadges");
    expect(extDetail).toContain('data-testid="ext-detail-contract-type-badges"');
    expect(extDetail).toContain('data-testid="ext-archive-upload-mode-strip"');
    expect(extDetail).toContain('data-testid="ext-archive-confirm-mode-strip"');
  });
});
