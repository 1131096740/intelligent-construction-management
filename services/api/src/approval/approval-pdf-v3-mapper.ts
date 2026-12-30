import { formatChineseUppercaseMoney } from "../contract-document/contract-docx-renderer";
import {
  type ApprovalPdfInfoField,
  type ApprovalPdfPrimaryParties,
  type ApprovalPdfSignatureRow,
  type ApprovalPdfSummaryTable,
  type ApprovalPdfV3Document
} from "./approval-pdf-html-renderer";
import { approvalPdfRoleLabel, sanitizeApprovalPdfValue } from "./approval-pdf-labels";

export interface ProjectFundPlanPdfLineItem {
  lineNo: number;
  contractName: string;
  payeeName: string;
  sourceTypeLabel: string;
  plannedPayerAccountName: string | null;
  requestedAmountText: string;
  paymentMatterOrRemark: string;
}

/**
 * 《项目资金计划审批单》PDF 专用只读投影：
 * 严禁包含任何我方账户实时余额、双口径预计剩余/综合净剩余或施工企业账上留存余额字段。
 */
export interface ProjectFundPlanPdfData {
  projectName: string;
  planTitle: string;
  periodLabel: string;
  periodRange: string;
  remark: string | null;
  hideAffiliateSection: boolean;
  accountSubtotals: Array<{
    accountName: string;
    itemCount: number;
    plannedAmountText: string;
  }>;
  ourCompanyTotalText: string;
  ourCompanyTotalCents: bigint;
  ourCompanyItems: ProjectFundPlanPdfLineItem[];
  affiliateTotalText: string;
  affiliateTotalCents: bigint;
  affiliateItems: ProjectFundPlanPdfLineItem[];
}

export interface ApprovalV3RenderSource {
  incompleteRound?: boolean;
  incompleteContract?: boolean;
  businessType: string;
  title: string;
  companyName: string;
  businessCode: string;
  applicantName: string;
  summary: Array<{ label: string; value: string }>;
  nodes: Array<{ name: string; mode: string; roleKeys: string[]; skipped?: boolean }>;
  logs: Array<{
    approvedRoleKey: string | null;
    name: string;
    position: string;
    signedAt: string;
    comment: string;
    relationship: string;
    signature: Buffer | null;
  }>;
  watermark?: string[];
  projectFundPlan?: ProjectFundPlanPdfData;
}

function parseYuanTextToCents(value: string): bigint | null {
  const cleaned = value.replace(/[¥￥,\s元]/gu, "").trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/u.exec(cleaned);
  if (!match) return null;
  const whole = BigInt(match[1]);
  const fraction = BigInt((match[2] ?? "").padEnd(2, "0"));
  return whole * 100n + fraction;
}

function findSummary(summary: readonly { label: string; value: string }[], ...labels: string[]): string | undefined {
  for (const label of labels) {
    const found = summary.find((row) => row.label === label);
    if (found && found.value.trim()) return found.value.trim();
  }
  return undefined;
}

function stripIncompleteSuffix(title: string): string {
  return title.replace(/（审批未完成）$/u, "").trim();
}

function buildApprovals(input: ApprovalV3RenderSource): ApprovalPdfSignatureRow[] {
  type Slot = { duty: string; log: ApprovalV3RenderSource["logs"][number] | undefined };
  const activeNodes = Array.isArray(input.nodes)
    ? input.nodes.filter((node) => node?.skipped !== true)
    : [];
  const slots: Slot[] = input.incompleteContract
    ? activeNodes.map((node) => ({
        duty: node.name,
        log: input.logs.find((log) => node.roleKeys.some((role) => role === log.approvedRoleKey))
      }))
    : input.incompleteRound
      ? activeNodes.flatMap<Slot>((node) => {
          const signed = input.logs.filter((log) =>
            node.roleKeys.some((role) => role === log.approvedRoleKey)
          );
          return signed.length
            ? signed.map((log) => ({ duty: log.position, log }))
            : [{ duty: node.name, log: undefined }];
        })
      : input.logs.map((log) => ({ duty: log.position, log }));

  return slots.map(({ duty, log }) =>
    log
      ? {
          role: approvalPdfRoleLabel(duty),
          name: log.name,
          signedAt: log.signedAt,
          comment: log.comment,
          relationship: log.relationship,
          signature: log.signature,
          pending: false
        }
      : {
          role: approvalPdfRoleLabel(duty),
          name: "",
          signedAt: "",
          comment: "",
          relationship: "",
          signature: null,
          pending: true
        }
  );
}

function buildContractV3Document(input: ApprovalV3RenderSource): ApprovalPdfV3Document {
  const incomplete = Boolean(input.incompleteContract || input.incompleteRound);
  const partyA = findSummary(input.summary, "甲方", "签约主体") ?? (input.companyName || "待核对");
  const partyB = findSummary(input.summary, "乙方", "对方单位") ?? "待核对";
  const versionNo = findSummary(input.summary, "版本号");
  const contractName = findSummary(input.summary, "合同名称");
  const projectName = findSummary(input.summary, "所属项目", "项目名称");
  const contractType = findSummary(input.summary, "合同类型");
  const contractClass = findSummary(input.summary, "合同分类");
  const signingParty = findSummary(input.summary, "签约主体");
  const amountText = findSummary(input.summary, "合同金额", "签约含税金额");
  const amountCents = amountText ? parseYuanTextToCents(amountText) : null;
  const billSummary = findSummary(input.summary, "合同清单");
  const extraClauses = findSummary(input.summary, "特别约定及补充条款");
  const qualificationText = findSummary(input.summary, "资质与参考附件");

  const infoFields: ApprovalPdfInfoField[] = [];
  if (contractName) {
    infoFields.push({ label: "合同名称", value: contractName, spanFull: true, emphasis: "strong" });
  }
  if (projectName) {
    infoFields.push({ label: "所属项目", value: projectName });
  }
  if (contractType || contractClass) {
    const typeDisplay = [contractType, contractClass].filter(Boolean).join(" · ");
    infoFields.push({ label: "合同类型", value: typeDisplay });
  }
  if (signingParty && signingParty !== partyA) {
    infoFields.push({ label: "签约主体", value: signingParty, spanFull: true });
  }
  if (amountText) {
    infoFields.push({
      label: "签约金额",
      value: amountCents !== null ? `¥ ${amountText.replace(/[¥￥元\s]/gu, "")}` : amountText,
      emphasis: "money",
      ...(amountCents === null ? { spanFull: true } : {})
    });
    if (amountCents !== null) {
      infoFields.push({
        label: "金额大写",
        value: formatChineseUppercaseMoney(amountCents),
        emphasis: "strong"
      });
    }
  }
  if (billSummary) {
    infoFields.push({ label: "合同清单", value: billSummary, spanFull: true });
  }
  if (extraClauses) {
    infoFields.push({ label: "特别约定及补充条款", value: extraClauses, spanFull: true });
  }

  // 兜底保留其他可能新增的合同摘要字段，确保一个不丢。
  const consumed = new Set([
    "甲方",
    "乙方",
    "对方单位",
    "版本号",
    "合同名称",
    "所属项目",
    "项目名称",
    "合同类型",
    "合同分类",
    "签约主体",
    "合同金额",
    "签约含税金额",
    "合同清单",
    "特别约定及补充条款",
    "资质与参考附件"
  ]);
  for (const row of input.summary) {
    if (!consumed.has(row.label) && row.value.trim()) {
      infoFields.push({ label: row.label, value: row.value, spanFull: row.value.length > 28 });
    }
  }

  return {
    paper: "A4_PORTRAIT",
    title: stripIncompleteSuffix(input.title),
    code: input.businessCode,
    codeLabel: "合同编号",
    metaItems: [
      ...(versionNo ? [{ label: "合同版本", value: versionNo }] : []),
      { label: "经办人", value: input.applicantName }
    ],
    incomplete,
    primaryParties: {
      leftLabel: "甲方",
      leftValue: partyA,
      rightLabel: "乙方",
      rightValue: partyB
    },
    infoFields,
    approvals: buildApprovals(input),
    ...(qualificationText ? { attachments: [qualificationText] } : {}),
    watermarkLines: input.watermark
  };
}

function buildPaymentV3Document(input: ApprovalV3RenderSource): ApprovalPdfV3Document {
  const incomplete = Boolean(input.incompleteContract || input.incompleteRound);
  const payer = findSummary(input.summary, "付款主体", "付款方") ?? (input.companyName || "待明确付款主体");
  const payee = findSummary(input.summary, "收款方名称", "收款方") ?? "待核对";
  const applyDate = findSummary(input.summary, "申请日期");
  const projectName = findSummary(input.summary, "项目名称", "所属项目");
  const contractName = findSummary(input.summary, "合同名称");
  const contractCode = findSummary(input.summary, "合同编号");
  const contractClass = findSummary(input.summary, "合同分类");
  const originalSigner = findSummary(input.summary, "原签约主体");
  const paymentType = findSummary(input.summary, "付款类型");
  const paymentMethod = findSummary(input.summary, "付款方式");
  const dueDate = findSummary(input.summary, "计划付款日期");
  const bankName = findSummary(input.summary, "开户银行");
  const bankAccount = findSummary(input.summary, "银行账号");
  const requestedText = findSummary(input.summary, "本次付款金额", "本次申请金额");
  const requestedCents = requestedText ? parseYuanTextToCents(requestedText) : null;
  const advanceWarning = findSummary(input.summary, "预付款预警");
  const reason = findSummary(input.summary, "付款事由");
  const submittedTextAgreement = findSummary(input.summary, "提交时付款约定");
  const calcExplanation = findSummary(input.summary, "金额计算说明");
  const frozenStage = findSummary(input.summary, "合同冻结付款阶段");
  const contractAmount = findSummary(input.summary, "合同金额");
  const cumulativeSettled = findSummary(input.summary, "累计生效结算金额");
  const cumulativePaid = findSummary(input.summary, "累计已付款");
  const invoiceReminder = findSummary(input.summary, "发票类型提醒");
  const fee = findSummary(input.summary, "转款手续费");
  const note = findSummary(input.summary, "备注");

  const infoFields: ApprovalPdfInfoField[] = [];
  if (projectName) {
    infoFields.push({ label: "所属项目", value: projectName });
  }
  if (contractName || contractCode) {
    const contractDisplay =
      contractName && contractCode && contractCode !== "—"
        ? `${contractName}（${contractCode}）`
        : contractName || contractCode || "—";
    infoFields.push({ label: "关联合同", value: contractDisplay });
  }
  if (paymentType || contractClass) {
    infoFields.push({
      label: "付款类型",
      value: [paymentType, contractClass].filter((v) => v && v !== "—").join(" · ") || "—"
    });
  }
  const resolvedPaymentMethod = paymentMethod && paymentMethod !== "—" ? paymentMethod : undefined;
  if (resolvedPaymentMethod && dueDate && dueDate !== "—") {
    infoFields.push({ label: "付款方式", value: `${resolvedPaymentMethod}（计划 ${dueDate}）` });
  } else if (resolvedPaymentMethod) {
    infoFields.push({ label: "付款方式", value: resolvedPaymentMethod });
  } else if (dueDate && dueDate !== "—") {
    infoFields.push({ label: "计划付款日期", value: dueDate });
  }
  if (originalSigner && originalSigner !== "—" && originalSigner !== payer) {
    infoFields.push({ label: "原签约主体", value: originalSigner, spanFull: true });
  }
  if (bankName && bankName !== "—") {
    infoFields.push({ label: "收款开户行", value: bankName });
  }
  if (bankAccount && bankAccount !== "—") {
    infoFields.push({ label: "收款账号", value: bankAccount });
  }
  if (frozenStage && frozenStage !== "—") {
    infoFields.push({ label: "合同付款阶段", value: frozenStage, spanFull: true });
  }
  if (requestedText) {
    infoFields.push({
      label: "本次申请金额",
      value: requestedCents !== null ? `¥ ${requestedText.replace(/[¥￥元\s]/gu, "")}` : requestedText,
      emphasis: "money"
    });
    if (requestedCents !== null) {
      infoFields.push({
        label: "金额大写",
        value: formatChineseUppercaseMoney(requestedCents),
        emphasis: "strong"
      });
    }
  }
  if (advanceWarning && advanceWarning !== "—") {
    infoFields.push({
      label: "预付款预警",
      value: advanceWarning,
      spanFull: true,
      emphasis: "strong"
    });
  }
  if (reason && reason !== "—") {
    infoFields.push({ label: "付款事由", value: reason, spanFull: true });
  }
  if (submittedTextAgreement && submittedTextAgreement !== "—") {
    infoFields.push({ label: "提交时付款约定", value: submittedTextAgreement, spanFull: true });
  }
  if (calcExplanation && calcExplanation !== "—") {
    infoFields.push({ label: "金额计算说明", value: calcExplanation, spanFull: true });
  }
  if (fee && fee !== "—") {
    infoFields.push({ label: "转款手续费", value: fee });
  }
  if (invoiceReminder && invoiceReminder !== "—") {
    infoFields.push({ label: "发票提醒", value: invoiceReminder });
  }
  if (note && note !== "—") {
    infoFields.push({ label: "备注", value: note, spanFull: true });
  }

  let summaryTable: ApprovalPdfSummaryTable | undefined;
  if (contractAmount || cumulativeSettled || cumulativePaid) {
    const columns: ApprovalPdfSummaryTable["columns"] = [
      { header: "合同签约总额", align: "right" },
      ...(cumulativeSettled ? [{ header: "累计生效结算", align: "right" as const }] : []),
      { header: "历史累计已付", align: "right" },
      { header: "本次申请付款", align: "right" }
    ];
    const row = [
      contractAmount || "—",
      ...(cumulativeSettled ? [cumulativeSettled] : []),
      cumulativePaid || "—",
      requestedText || "—"
    ];
    summaryTable = {
      sideLabel: "合同履约\n累计参考",
      columns,
      rows: [row]
    };
  }

  return {
    paper: "A4_PORTRAIT",
    title: stripIncompleteSuffix(input.title),
    code: input.businessCode,
    codeLabel: "单据编号",
    metaItems: [
      ...(applyDate && applyDate !== "—" ? [{ label: "申请日期", value: applyDate }] : []),
      { label: "经办人", value: input.applicantName }
    ],
    incomplete,
    primaryParties: {
      leftLabel: "付款方",
      leftValue: payer,
      rightLabel: "收款方",
      rightValue: payee
    },
    infoFields,
    summaryTable,
    approvals: buildApprovals(input),
    watermarkLines: input.watermark
  };
}

const GENERIC_A5_HANDLER_META_TYPES = new Set([
  "outbound_loan",
  "outbound_loan_write_off",
  "contract_seal",
  "temporary_contract_advance",
  "temporary_contract_advance_expense_conversion",
  "company_transfer",
  "contract_proxy_execution",
  "external_contract_application",
  "upward_receipt_match",
  "upward_contract_amount_revision"
]);

function buildGenericA5V3Document(input: ApprovalV3RenderSource): ApprovalPdfV3Document {
  const incomplete = Boolean(input.incompleteContract || input.incompleteRound);
  let primaryParties: ApprovalPdfPrimaryParties | undefined;
  const consumed = new Set<string>();

  const sourceCompany = findSummary(input.summary, "转出公司");
  const destCompany = findSummary(input.summary, "转入公司");
  const payer = findSummary(input.summary, "本次付款人", "付款方", "付款主体");
  const payee = findSummary(input.summary, "本次收款人", "收款方", "收款方名称");

  if (sourceCompany && destCompany) {
    primaryParties = { leftLabel: "转出公司", leftValue: sourceCompany, rightLabel: "转入公司", rightValue: destCompany };
    consumed.add("转出公司");
    consumed.add("转入公司");
  } else if (payer && payee) {
    primaryParties = { leftLabel: "付款方", leftValue: payer, rightLabel: "收款方", rightValue: payee };
    consumed.add("本次付款人");
    consumed.add("本次收款人");
    consumed.add("付款方");
    consumed.add("收款方");
    consumed.add("付款主体");
    consumed.add("收款方名称");
  }

  const infoFields: ApprovalPdfInfoField[] = [];
  if (!primaryParties && input.companyName && !input.summary.some((row) => row.value === input.companyName)) {
    infoFields.push({ label: "所属公司", value: input.companyName, emphasis: "strong" });
  }
  for (const row of input.summary) {
    if (consumed.has(row.label) || !row.value.trim()) continue;
    const isMoney = /金额|额度|总额/u.test(row.label) && parseYuanTextToCents(row.value) !== null;
    const isLong = row.value.length > 26 || /事由|原因|说明|依据|分项|条款/u.test(row.label);
    infoFields.push({
      label: row.label,
      value: sanitizeApprovalPdfValue(row.value),
      ...(isLong ? { spanFull: true } : {}),
      ...(isMoney ? { emphasis: "money" as const } : {})
    });
  }

  const submitterLabel = GENERIC_A5_HANDLER_META_TYPES.has(input.businessType) ? "经办人" : "申请人";

  return {
    paper: "A5_LANDSCAPE",
    title: stripIncompleteSuffix(input.title),
    code: input.businessCode,
    codeLabel: "单据编号",
    metaItems: [{ label: submitterLabel, value: input.applicantName }],
    incomplete,
    primaryParties,
    infoFields,
    approvals: buildApprovals(input),
    watermarkLines: input.watermark
  };
}

function buildProjectFundPlanV3Document(input: ApprovalV3RenderSource): ApprovalPdfV3Document {
  const incomplete = Boolean(input.incompleteContract || input.incompleteRound);
  const data = input.projectFundPlan;

  const infoFields: ApprovalPdfInfoField[] = [];
  if (data) {
    infoFields.push({ label: "所属项目", value: data.projectName, emphasis: "strong" });
    infoFields.push({ label: "计划周期", value: `${data.periodLabel}（${data.periodRange}）` });
    infoFields.push({ label: "计划标题", value: data.planTitle, spanFull: true, emphasis: "strong" });
    infoFields.push({
      label: "我方公司小计",
      value: data.ourCompanyItems.length > 0 ? data.ourCompanyTotalText : "—",
      emphasis: data.ourCompanyItems.length > 0 ? "money" : undefined
    });
    if (!data.hideAffiliateSection) {
      infoFields.push({
        label: "施工企业小计",
        value: data.affiliateItems.length > 0 ? data.affiliateTotalText : "—",
        emphasis: data.affiliateItems.length > 0 ? "money" : undefined
      });
    } else {
      infoFields.push({
        label: "明细总笔数",
        value: `${data.ourCompanyItems.length} 笔`
      });
    }
    if (data.remark) {
      infoFields.push({ label: "计划备注", value: data.remark, spanFull: true });
    }
  } else {
    for (const row of input.summary) {
      if (!row.value.trim()) continue;
      infoFields.push({ label: row.label, value: row.value, spanFull: row.value.length > 26 });
    }
  }

  const summaryTables: ApprovalPdfSummaryTable[] = [];

  if (data && data.accountSubtotals.length > 0) {
    summaryTables.push({
      sectionTitle: "拟出款账户本期计划汇总（不含账户实时余额）",
      columns: [
        { header: "拟出款账户名称", width: "54%", align: "left" },
        { header: "计划笔数", width: "18%", align: "center" },
        { header: "本期计划小计", width: "28%", align: "right" }
      ],
      rows: data.accountSubtotals.map((row) => [
        row.accountName,
        `${row.itemCount} 笔`,
        row.plannedAmountText
      ])
    });
  }

  if (data && data.ourCompanyItems.length > 0) {
    summaryTables.push({
      sectionTitle: "板块一 · 我方公司付款明细（表内合同）",
      columns: [
        { header: "序号", width: "6%", align: "center" },
        { header: "合同名称", width: "22%", align: "left" },
        { header: "收款方", width: "16%", align: "left" },
        { header: "付款来源", width: "12%", align: "center" },
        { header: "拟出款账户", width: "16%", align: "left" },
        { header: "本期拟付金额", width: "14%", align: "right" },
        { header: "付款事由 / 备注", width: "14%", align: "left" }
      ],
      rows: data.ourCompanyItems.map((item) => [
        String(item.lineNo),
        item.contractName,
        item.payeeName,
        item.sourceTypeLabel,
        item.plannedPayerAccountName ?? "—",
        item.requestedAmountText,
        item.paymentMatterOrRemark || "—"
      ]),
      footerRow: {
        label: "板块一小计",
        spanText: `我方公司付款（共 ${data.ourCompanyItems.length} 笔）· 大写：${formatChineseUppercaseMoney(data.ourCompanyTotalCents)}`,
        amountText: data.ourCompanyTotalText
      }
    });
  }

  if (data && !data.hideAffiliateSection && data.affiliateItems.length > 0) {
    summaryTables.push({
      sectionTitle: "板块二 · 施工企业付款明细（表外合同，独立小计不与我方混算）",
      columns: [
        { header: "序号", width: "6%", align: "center" },
        { header: "表外合同", width: "24%", align: "left" },
        { header: "收款方", width: "20%", align: "left" },
        { header: "付款来源", width: "16%", align: "center" },
        { header: "本期拟付金额", width: "16%", align: "right" },
        { header: "付款事由 / 备注", width: "18%", align: "left" }
      ],
      rows: data.affiliateItems.map((item) => [
        String(item.lineNo),
        item.contractName,
        item.payeeName,
        item.sourceTypeLabel,
        item.requestedAmountText,
        item.paymentMatterOrRemark || "—"
      ]),
      footerRow: {
        label: "板块二小计",
        spanText: `施工企业付款（共 ${data.affiliateItems.length} 笔）· 大写：${formatChineseUppercaseMoney(data.affiliateTotalCents)}`,
        amountText: data.affiliateTotalText
      }
    });
  }

  return {
    paper: "A4_PORTRAIT",
    title: stripIncompleteSuffix(input.title),
    code: input.businessCode,
    codeLabel: "计划编号",
    metaItems: [{ label: "编报人", value: input.applicantName }],
    incomplete,
    infoFields,
    ...(summaryTables.length > 0 ? { summaryTables } : {}),
    approvals: buildApprovals(input),
    watermarkLines: input.watermark
  };
}

export function buildV3DocumentFromRenderInput(input: ApprovalV3RenderSource): ApprovalPdfV3Document {
  if (input.businessType === "contract_version") {
    return buildContractV3Document(input);
  }
  if (input.businessType === "payment_request") {
    return buildPaymentV3Document(input);
  }
  if (input.businessType === "project_fund_plan") {
    return buildProjectFundPlanV3Document(input);
  }
  return buildGenericA5V3Document(input);
}
