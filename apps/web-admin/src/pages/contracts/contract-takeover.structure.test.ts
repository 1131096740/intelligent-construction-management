import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contractTypeOptions } from "./workbench/use-simple-contract-workbench";

const page = readFileSync(new URL("./ContractTakeoverPage.vue", import.meta.url), "utf8");
const api = readFileSync(new URL("../../api/simple-contract-takeover.api.ts", import.meta.url), "utf8");

describe("historical takeover two-step workbench structure", () => {
  it("reuses the streamlined contract form, bill table, and signed scan uploader", () => {
    expect(page).toContain("<SimpleContractStep1Form");
    expect(page).toContain('mode="takeover"');
    expect(page).toContain("<SimpleContractAttachments");
    expect(page).toContain("已签合同扫描件");
    expect(page).toContain("接管前历史已结算金额");
    expect(page).toContain("接管前历史已付金额");
  });

  it("supports deep-link takeover opening, finance verification, and director archive workflow", () => {
    expect(page).toContain("useRoute");
    expect(page).toContain("route.query.takeoverId");
    expect(page).toContain("录入历史合同信息与已签扫描件");
    expect(page).toContain("财务核对期初与主管归档");
    expect(page).toContain("推送财务核对");
    expect(page).toContain("确认期初金额并转合同部主管");
    expect(page).toContain("退回修改");
    expect(page).toContain("复核通过并归档入账");
    expect(page).toContain("submitSimpleTakeoverReview");
    expect(page).toContain("confirmSimpleTakeoverFinance");
    expect(page).toContain("rejectSimpleTakeoverFinance");
    expect(page).toContain("rejectSimpleTakeoverReview");
    expect(page).toContain("approveSimpleTakeoverReview");
    expect(page).toContain("require-password");
    expect(page).toContain("requiresFinanceSelfReview");
    expect(page).toContain("requiresReviewSelfReview");
    expect(api).toContain("confirmationPassword");
    expect(api).toContain("selfReviewReason");
  });

  it("targets the streamlined takeover API routes with scan upload, finance review, and Excel bill import/export", () => {
    expect(api).toContain("/contract-takeovers/simple");
    expect(api).toContain("/bill/import-xlsx");
    expect(api).toContain("/bill/export-xlsx");
    expect(api).toContain("/submit-review");
    expect(api).toContain("/finance-confirm");
    expect(api).toContain("/finance-reject");
    expect(api).toContain("/reject-review");
    expect(api).toContain("/approve-review");
  });

  it("wires reactive route/bill/partyA linkages, unlocked contract type, decoupled export, and scan validation", () => {
    expect(page).toContain(':contract-type-locked="false"');
    expect(page).toContain(':bill-export-disabled="false"');
    expect(page).toContain(':party-a-options="partyAOptions"');
    expect(page).toContain("watch(() => route.query.takeoverId");
    expect(page).toContain("watch(notionBill");
    expect(page).toContain("fetchProjectOperatingProfile");
    expect(page).toContain("Math.round((form.value.amountYuan ?? 0) * 100) > 0");
    expect(page).toContain("ALLOWED_SCAN_PATTERN");
    expect(page).not.toContain('operationAllowed = latest.readiness.canSaveDraft;\n  if (!operationAllowed) throw new Error("当前历史合同不可从工作台导出清单');
  });

  it("exposes unified 6 contract types for takeover, allows opening settlement on other, and locks settled=0 only on direct-payment", () => {
    const mainOptions = contractTypeOptions.filter(option => option.value !== "change_supplement");
    expect(mainOptions).toContainEqual({
      label: "专业分包",
      value: "professional_subcontract"
    });
    expect(mainOptions).toContainEqual({
      label: "其他合同",
      value: "other"
    });
    expect(mainOptions).toContainEqual({
      label: "直接付款合同",
      value: "general_direct_payment"
    });
    expect(page).toContain("const isDirectPaymentContractType = computed(() => isDirectPaymentContract(form.value.contractTypeKey));");
    expect(page).toContain("（直接付款合同不适用）");
    expect(page).not.toContain('["generic", "generic_contract", "other"].includes(form.value.contractTypeKey as string)');
  });

  it("supports deleting pristine drafts, abandoning returned takeovers, and browsing the ended view", () => {
    expect(api).toContain("/abandonment");
    expect(api).toContain("export async function abandonSimpleTakeover(");
    expect(page).toContain("abandonTakeoverWithCapability");
    expect(page).toContain('{ label: "已结束", value: "ended" }');
    expect(page).toContain("放弃历史合同接管申请（移出主台账）");
  });

  it("supports upward historical contract takeover with project-parties lookup, historical received wording, and isolation notice (#626)", () => {
    expect(api).toContain("/contract-takeovers/simple/project-parties");
    expect(api).toContain("export async function fetchSimpleTakeoverProjectParties(");
    expect(page).toContain("fetchSimpleTakeoverProjectParties");
    expect(page).toContain("接管前历史已收金额（元，施工企业已付我方）");
    expect(page).toContain("不计入项目下游成本、不写入下游合作单位档案、严禁对外发起付款");
    const step1 = readFileSync(new URL("./workbench/SimpleContractStep1Form.vue", import.meta.url), "utf8");
    expect(step1).toContain('{ label: "对上合同（施工企业 ↔ 我方）", value: "upward" }');
    expect(step1).toContain("usePartyBSelect");
  });

  it("supports uncapped contracts across takeover and step-1 workbench via unified 4-option 计价方式 (#627)", () => {
    const step1 = readFileSync(new URL("./workbench/SimpleContractStep1Form.vue", import.meta.url), "utf8");
    expect(step1).toContain("CONTRACT_PRICING_MODE_OPTIONS");
    expect(step1).toContain("计价方式");
    expect(step1).not.toContain("金额性质");
    expect(step1).toContain("预付款固定上限（元，选填）");
    expect(step1).not.toContain("开口合同（不设上限）");
    expect(page).toContain('row.amountNature === \'uncapped\' || row.amountYuan === null');
    expect(page).toContain('form.value.amountNature === "uncapped"');
  });

  it("uses JgLedgerTable + useTablePreferences with clickable contractNo link, createdAt sorting, and no ellipsis", () => {
    expect(page).toContain("<JgLedgerTable");
    expect(page).toContain("useTablePreferences");
    expect(page).toContain('pageId: "contract-takeover-ledger"');
    expect(page).toContain('key: "createdAt", label: "创建时间"');
    expect(page).toContain(":to=\"takeoverCodeRoute(row)\"");
    expect(page).not.toContain("ellipsis: true");
  });

  it("implements the 4-step serial takeover workflow (contract -> cashier -> finance director -> contract director) with bottom flowchart", () => {
    expect(api).toContain("pending_cashier");
    expect(api).toContain("pending_finance_review");
    expect(api).toContain("/cashier-submit");
    expect(api).toContain("/cashier-reject");
    expect(api).toContain("submitSimpleTakeoverCashier");
    expect(api).toContain("rejectSimpleTakeoverCashier");
    expect(api).toContain("returnTarget");

    expect(page).toContain("canCashierFill");
    expect(page).toContain("提交后由出纳填写");
    expect(page).toContain("<JgMoneyInput");
    expect(page).toContain('unit="yuan"');
    expect(page).toContain("提交财务主管复核");
    expect(page).toContain("退回合同员");
    expect(page).toContain("退回出纳重新核填期初已付/已收");
    expect(page).toContain("财务主管定向退回");
    expect(page).toContain("合同部主管定向退回");
    expect(page).toContain("<ApprovalProgressPanel");
    expect(page).toContain('business-type="takeover_review"');
    // 桌面端表格与移动端卡片操作按钮保持 4 步状态文案一致（含出纳与合同主管入口）
    const actionLabelOccurrences = page.match(/row\.canCashierFill \? "去填期初已付" : row\.canFinanceReview \? "去财务复核" : \(row\.canContractReview \|\| row\.canReview\) \? "去复核归档"/g) ?? [];
    expect(actionLabelOccurrences).toHaveLength(2);
  });

  it("removes duplicate top status select and exposes full status filters through quickViewTabs (PR 6B)", () => {
    expect(page).not.toContain('aria-label="按接管状态筛选"');
    expect(page).toContain('{ label: "草稿", value: "draft" }');
    expect(page).toContain('{ label: "待出纳填期初", value: "pending_cashier" }');
    expect(page).toContain('{ label: "待财务复核", value: "pending_finance_review" }');
    expect(page).toContain('{ label: "待主管复核", value: "pending_review" }');
    expect(page).toContain('{ label: "已归档生效", value: "confirmed" }');
  });

  it("Handfeel B: uses JgContractTypeSettlementPicker on step 1 and dual badges across list, mobile cards, and step 2 review", () => {
    const step1 = readFileSync(new URL("./workbench/SimpleContractStep1Form.vue", import.meta.url), "utf8");
    expect(step1).toContain("<JgContractTypeSettlementPicker");
    expect(step1).toContain('class="field-group field-group--full"');
    expect(step1).toContain("合同约定结算条款（文本）");
    expect(step1).toContain('v-if="!isDirectPayment"');

    expect(page).toContain("resolveContractTypeDisplayBadges");
    expect(page).toContain("<JgStatusTag");
    expect(page).toContain('data-testid="takeover-checklist-contract-type"');
    expect(page).toContain('data-testid="takeover-summary-contract-type"');
    expect(page).toContain("合同类型与结算口径");
    expect(page).toContain('contractTypeKey: ""');
    expect(page).toContain(':contract-type-reset-key="contractTypeResetKey"');
    expect(page).toContain("if (!hasContractType.value)");
    expect(page).toContain('if (effectiveRelationship === "upward" && isDirectPaymentContract(form.value.contractTypeKey))');
  });
});
