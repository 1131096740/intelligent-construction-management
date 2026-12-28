import { generalRequestEstimateText } from "../general-procurement/general-procurement-request-facts";
import { GENERAL_PROCUREMENT_CATEGORIES } from "@jiangkong/shared-domain";
import type { Prisma } from "@prisma/client";
import { BadRequestException } from "@nestjs/common";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import { approvalEvidenceMetadata } from "./approval-evidence";
import { approvalDate } from "./approval-date";

export const ADDITIONAL_APPROVAL_TITLES: Record<string, string> = {
  company_transfer: "公司互转审批单",
  contract_economic_review: "履约范围复核单",
  contract_bank_verification: "银行流水核验单",
  contract_proxy_execution: "代付及往来确认单",
  upward_contract_amount_revision: "对上合同金额修订单",
  upward_receipt_match: "对上到账核销单",
  general_procurement: "综合采购申请单",
  project_expense_request: "项目费用审批单",
  project_settlement_exception_quota: "结算例外额度审批单",
  project_financing_quota: "融资额度审批单",
  fund_execution_case: "资金执行审批单",
  contract_seal: "用章审批单",
  employee_registration: "员工入职审批单",
  contract_takeover_correction: "历史承接更正审批单",
  contract_company_correction: "历史我方主体更正审批单",
  contract_tax_fact_revision: "历史税务事实审批单",
  contract_takeover_batch: "历史合同导入批次验收单",
  no_invoice_confirmation: "无票确认审批单",
  invoice_exception_confirmation: "发票例外审批单",
  spot_procurement_receipt: "零星材料到货审批单",
  temporary_contract_advance: "待补合同暂付款审批单",
  temporary_contract_advance_expense_conversion: "暂付款转无合同费用审批单",
  external_contract_application: "新签表外/对上合同审批单",
  outbound_loan: "对外出借审批单",
  outbound_loan_write_off: "对外出借坏账核销审批单"
};

export interface ApprovalBusinessFacts {
  title: string;
  code: string;
  projectId: string | null;
  companyName: string;
  applicantName?: string;
  summary: Array<{ label: string; value: string }>;
}

export async function additionalApprovalFacts(
  tx: Prisma.TransactionClient,
  businessType: string,
  businessId: string,
  logs: readonly { metadata?: unknown }[],
  approvalInstanceId?: string
): Promise<ApprovalBusinessFacts | null> {
  if (!ADDITIONAL_APPROVAL_TITLES[businessType]) return null;
  const ledgerSource = businessType === "company_transfer" ? await tx.companyTransfer.findUnique({ where: { id: businessId } })
    : businessType === "contract_economic_review" ? await tx.contractEconomicReview.findUnique({ where: { id: businessId } })
    : businessType === "contract_bank_verification" ? await tx.contractBankVerificationRequest.findUnique({ where: { id: businessId } })
    : businessType === "contract_proxy_execution" ? await tx.contractProxyExecution.findUnique({ where: { id: businessId } })
    : businessType === "upward_contract_amount_revision" ? await tx.upwardContractAmountRevision.findUnique({ where: { id: businessId } })
    : businessType === "upward_receipt_match" ? await tx.upwardReceiptMatch.findUnique({ where: { id: businessId } }) : undefined;
  if (ledgerSource !== undefined && (!ledgerSource || ledgerSource.status !== (businessType === "company_transfer" ? "approved" : "confirmed"))) {
    throw new BadRequestException("原审批或复核已失效，不能下载正式审批单");
  }
  const stored = logs.map(log => approvalEvidenceMetadata(log.metadata).form).filter(Boolean).at(-1);
  if (stored) {
    if (businessType === "contract_seal") {
      const source = await tx.contractSealTask.findUnique({ where: { id: businessId } });
      if (!source || !["in_seal", "completed"].includes(source.status)) {
        throw new BadRequestException("用章审批已失效，不能下载正式审批单");
      }
    } else if (businessType === "spot_procurement_receipt") {
      const source = await tx.spotProcurementReceiptReview.findUnique({ where: { id: businessId } });
      const reversal = await tx.spotProcurementReceiptReview.findFirst({ where: { targetReviewId: businessId, decision: "revoked" } });
      if (!source || source.decision !== "approved" || reversal) throw new BadRequestException("收货审核已失效，不能下载正式审批单");
    } else if (businessType === "no_invoice_confirmation" || businessType === "invoice_exception_confirmation") {
      const source = businessType === "no_invoice_confirmation"
        ? await tx.noInvoiceConfirmation.findUnique({ where: { id: businessId } })
        : await tx.invoiceExceptionConfirmation.findUnique({ where: { id: businessId } });
      if (!source || source.status !== "confirmed") throw new BadRequestException("票据确认已失效，不能下载正式审批单");
    }
    const form = approvalEvidenceMetadata(stored);
    if (typeof form.title !== "string" || typeof form.code !== "string" || typeof form.companyName !== "string" ||
        !(form.projectId === null || typeof form.projectId === "string") || !Array.isArray(form.summary) ||
        form.summary.some(row => !row || typeof row.label !== "string" || typeof row.value !== "string")) {
      throw new BadRequestException("审批单业务快照不完整，不能生成正式文件");
    }
    return form as unknown as ApprovalBusinessFacts;
  }
  if (ledgerSource !== undefined) throw new BadRequestException("该历史审批缺少业务与签名快照，不能补造正式审批单");
  let title = ADDITIONAL_APPROVAL_TITLES[businessType];
  let projectId: string | null = null;
  let companyName = "";
  let code = title;
  let applicantName: string | undefined;
  const summary: ApprovalBusinessFacts["summary"] = [];
  const money = (amount: bigint) => `${formatMoneyCentsAsYuan(amount)} 元`;
  if (businessType === "general_procurement") {
    const row = await tx.generalProcurement.findUniqueOrThrow({ where: { id: businessId } });
    projectId = row.projectId; code = row.code; companyName = row.companyNameSnapshot ?? "待明确承担公司"; applicantName = row.applicantNameSnapshot;
    const categoryLabel =
      GENERAL_PROCUREMENT_CATEGORIES.find((item) => item.key === row.category)?.label ?? "其他物资或服务";
    summary.push(
      { label: "费用类别", value: categoryLabel },
      { label: "采购内容及原因", value: row.reason || "详见采购清单" },
      { label: row.requestProtocolVersion === 2 ? "申请预计金额" : "申请金额", value: row.requestProtocolVersion === 2 ? generalRequestEstimateText(row.estimatedAmount) ?? "待明确" : row.requestedAmountCents == null ? "待明确" : money(row.requestedAmountCents) }
    );
    if (row.requestProtocolVersion === 2 && row.scope === "company_daily") {
      summary.push({ label: "采购范围", value: "公司日常" });
    }
    if (row.requestProtocolVersion === 2 && Array.isArray(row.lines) && row.lines.length) {
      for (const [index, rawLine] of (row.lines as Array<Record<string, unknown>>).entries()) {
        const name = typeof rawLine.name === "string" ? rawLine.name : "未命名项";
        const spec = typeof rawLine.specification === "string" && rawLine.specification ? `（${rawLine.specification}）` : "";
        const qty = rawLine.quantity != null && String(rawLine.quantity) ? `${rawLine.quantity}${typeof rawLine.unit === "string" ? rawLine.unit : ""}` : "";
        const est = rawLine.estimatedAmount != null && String(rawLine.estimatedAmount) ? `预计 ${rawLine.estimatedAmount} 元` : "";
        const parts = [`${name}${spec}`, qty, est].filter(Boolean);
        summary.push({ label: `采购清单第 ${index + 1} 项`, value: parts.join(" · ") });
      }
    }
  } else if (businessType === "project_expense_request") {
    const row = await tx.projectExpenseRequest.findUniqueOrThrow({ where: { id: businessId } });
    projectId = row.projectId; code = row.code;
    summary.push({ label: "申请事由", value: row.reason }, { label: "申请金额", value: money(row.requestedAmountCents) },
      { label: "批准金额", value: money(row.approvedAmountCents ?? row.requestedAmountCents) });
  } else if (businessType === "project_financing_quota" || businessType === "project_settlement_exception_quota") {
    const row = businessType === "project_financing_quota"
      ? await tx.projectFinancingQuota.findUniqueOrThrow({ where: { id: businessId } })
      : await tx.projectSettlementExceptionQuota.findUniqueOrThrow({ where: { id: businessId } });
    projectId = row.projectId;
    summary.push({ label: "申请事由", value: row.reason }, { label: "批准额度", value: money(row.amountCents) },
      { label: "有效期至", value: row.validUntil ? approvalDate(row.validUntil) : "未设置" });
  } else if (businessType === "fund_execution_case") {
    if (!approvalInstanceId) throw new BadRequestException("资金执行审批实例证据缺失");
    const row = await tx.fundExecutionCase.findFirstOrThrow({ where: { caseKey: businessId, approvalInstanceId }, orderBy: { revision: "desc" } });
    const execution = await tx.fundExecution.findUniqueOrThrow({ where: { id: row.fundExecutionId } });
    summary.push({ label: "执行事由", value: row.reason }, { label: "金额", value: money(execution.amountCents) },
      { label: "资金方向", value: execution.direction === "inflow" ? "收入" : "支出" },
      { label: "发生时间", value: approvalDate(execution.occurredAt) });
  } else if (businessType === "temporary_contract_advance") {
    const row = await tx.temporaryContractAdvance.findUniqueOrThrow({ where: { id: businessId } });
    const applicant = await tx.user.findUnique({ where: { id: row.applicantUserId }, select: { name: true } });
    const isVoidedApproved = row.status === "abandoned";
    if (isVoidedApproved) {
      title = `${title}（已作废）`;
    }
    projectId = row.projectId;
    code = row.code;
    companyName = row.payerCompanyNameSnapshot;
    applicantName = applicant?.name;
    summary.push(
      ...(isVoidedApproved
        ? [{ label: "暂付款状态", value: "已作废（已批未付作废）" }]
        : []),
      { label: "付款方", value: row.payerCompanyNameSnapshot },
      { label: "收款方", value: row.payeeNameSnapshot },
      ...(row.payeeBankName?.trim() ? [{ label: "开户银行", value: row.payeeBankName.trim() }] : []),
      ...(row.payeeBankAccount?.trim() ? [{ label: "收款账号", value: row.payeeBankAccount.trim() }] : []),
      { label: "拟签合同事项", value: row.expectedContractSummary },
      { label: "急付原因", value: row.urgencyReason },
      { label: "预计补签日期", value: approvalDate(row.expectedSignDate) },
      { label: "申请金额", value: money(row.requestedAmountCents) },
      { label: "批准金额", value: money(row.approvedAmountCents ?? row.requestedAmountCents) }
    );
  } else if (businessType === "temporary_contract_advance_expense_conversion") {
    const conv = await tx.temporaryContractAdvanceExpenseConversion.findUniqueOrThrow({
      where: { id: businessId },
      include: { advance: true }
    });
    const requester = await tx.user.findUnique({ where: { id: conv.requestedByUserId }, select: { name: true } });
    projectId = conv.advance.projectId;
    code = conv.code;
    companyName = conv.advance.payerCompanyNameSnapshot;
    applicantName = requester?.name;
    summary.push(
      { label: "原暂付单号", value: conv.advance.code },
      { label: "收款方", value: conv.advance.payeeNameSnapshot },
      { label: "转费用原因", value: conv.reason },
      { label: "转费用金额", value: money(conv.amountCents) }
    );
  } else if (businessType === "external_contract_application") {
    const row = await tx.externalContractApplication.findUniqueOrThrow({ where: { id: businessId } });
    const applicant = await tx.user.findUnique({ where: { id: row.applicantUserId }, select: { name: true } });
    projectId = row.projectId;
    code = row.applicationCode;
    companyName = row.applicationType === "upward" ? row.counterpartyName : row.affiliateNameSnapshot;
    applicantName = applicant?.name;
    summary.push(
      {
        label: "合同分类",
        value:
          row.applicationType === "outside"
            ? "表外合同（施工企业与下游签约）"
            : "对上合同（施工企业与我方公司签约）"
      },
      { label: "合同名称", value: row.contractName },
      { label: "纸质合同编号", value: row.paperContractNumber || "待双签归档后补录" },
      { label: "甲方（施工企业）", value: row.affiliateNameSnapshot },
      {
        label: row.applicationType === "upward" ? "乙方（我方公司）" : "乙方（下游合作单位）",
        value: row.counterpartyName
      },
      {
        label: "合同金额",
        value:
          row.amountNature === "uncapped" || row.amountCents === null
            ? "无固定总价"
            : money(row.amountCents)
      },
      { label: "合同摘要", value: row.summary || "详见合同附件" }
    );
    if (projectId) {
      const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true } });
      summary.unshift({ label: "所属项目", value: project.name });
    }
    return {
      title: row.applicationType === "outside" ? "新签表外合同审批单" : "新签对上合同审批单",
      code,
      companyName,
      projectId,
      applicantName,
      summary
    };
  } else if (businessType === "outbound_loan") {
    const row = await tx.outboundLoan.findUniqueOrThrow({ where: { id: businessId } });
    const applicant = await tx.user.findUnique({ where: { id: row.createdByUserId }, select: { name: true } });
    projectId = row.projectId;
    code = row.code;
    companyName = row.preferredFundingChannel === "public_cash" ? "公共现金" : "公司对公户";
    applicantName = applicant?.name;
    summary.push(
      { label: "借款人", value: row.borrowerNameSnapshot },
      { label: "出借金额", value: `${row.amountYuan.toFixed(2)} 元` },
      { label: "借款事由", value: row.reason },
      { label: "预计放款渠道", value: row.preferredFundingChannel === "public_cash" ? "公共现金" : "公司对公户" },
      ...(row.expectedRepayOn ? [{ label: "约定归还日期", value: row.expectedRepayOn }] : [])
    );
  } else if (businessType === "outbound_loan_write_off") {
    const row = await tx.outboundLoanWriteOff.findUniqueOrThrow({
      where: { id: businessId },
      include: {
        outboundLoan: { select: { code: true } },
        sourceCompanyEntity: { select: { name: true } }
      }
    });
    const applicant = await tx.user.findUnique({ where: { id: row.requestedByUserId }, select: { name: true } });
    projectId = row.projectId;
    code = row.code;
    companyName =
      row.fundingChannel === "company"
        ? (row.sourceCompanyEntity?.name ?? "公司对公户")
        : row.fundingChannel === "public_cash"
          ? "公共现金"
          : "外部历史渠道";
    applicantName = applicant?.name;
    summary.push(
      { label: "原出借单号", value: row.outboundLoan.code },
      { label: "借款人", value: row.borrowerNameSnapshot },
      { label: "坏账核销金额", value: `${row.amountYuan.toFixed(2)} 元` },
      { label: "核销原因", value: row.reason },
      {
        label: "损失归属",
        value: row.projectId
          ? row.fundingChannel === "company" && row.sourceCompanyEntityId
            ? `项目经营成本 + ${companyName}分账（坏账损失）`
            : "项目合并成本（坏账损失，不强挂单一公司）"
          : "公司日常坏账损失（不计入项目成本）"
      }
    );
  } else {
    throw new BadRequestException("该历史审批缺少业务与签名快照，不能补造正式审批单");
  }
  if (projectId) {
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true } });
    summary.unshift({ label: "所属项目", value: project.name });
  }
  return { title, code, companyName, projectId, applicantName, summary };
}
