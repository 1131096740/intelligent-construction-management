import { BadRequestException } from "@nestjs/common";
import { resolveExpensePayeeName } from "@jiangkong/shared-domain";
import { approvalDate as formatDate, approvalDateTime } from "../approval/approval-date";
import {
  buildExpenseDetailSummaryTable,
  renderApprovalFormV3Pdf,
  type ApprovalPdfInfoField,
  type ApprovalPdfSignatureRow
} from "../approval/approval-pdf-html-renderer";
import {
  approvalPdfIncidentalCategoryLabel,
  approvalPdfPaymentMethodLabel,
  approvalPdfRoleLabel
} from "../approval/approval-pdf-labels";
import {
  formatChineseUppercaseBusinessAmount,
  formatChineseUppercaseMoney
} from "../contract-document/contract-docx-renderer";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";

export type ExpenseClaimApprovalFormInput = {
  claimType: "reimbursement" | "loan" | "incidental_expense";
  incidentalExpenseCategory?: string | null;
  generalProcurementId?: string | null;
  generalProcurementCode?: string | null;
  linkedProcurementKind?: string | null;
  linkedProcurementCodes?: string[];
  code: string;
  companyName: string;
  loanFundingChannel?: string | null;
  projectName: string;
  applicantName: string;
  handlerName: string;
  submittedAt: Date | null;
  reason: string;
  requestedAmountCents: bigint;
  requestedAmountYuan?: string | null;
  loanOffsetAmountCents: bigint;
  companyPayableAmountCents: bigint;
  paymentMethod: string | null;
  payeeName: string | null;
  payeeAccountName?: string | null;
  payeeBankName?: string | null;
  payeeBankAccount?: string | null;
  loanExpectedClearanceAt: Date | null;
  lines: Array<{
    sortOrder: number;
    expenseCategory: string;
    occurredOn: Date;
    purpose: string;
    quantity?: string | null;
    receiptCount: number;
    amountCents: bigint;
    amountYuan?: string | null;
  }>;
  approvals: ExpenseApprovalRow[];
  incomplete?: boolean;
  watermark?: string[];
};

type ExpenseApprovalRow =
  | {
      name: string;
      position: string;
      comment: string;
      signedAt: Date;
      signature: Buffer | null;
    }
  | { position: string; pending: true };

/**
 * 费用类审批单统一采用 V3.1 正式凭证级 A5 横向单页版式：
 * - 费用报销单 / 借款申请单 / 零星费用支付申请单 / 综合采购付款申请单；
 * - 付款方与收款方置顶成对展示，付款方式与分类全部走中文词典；
 * - 报销明细超过 5 条时自动按费用类别汇总（兜底 A），严格锁定 1 页 A5。
 */
export async function renderExpenseClaimApprovalForm(
  input: ExpenseClaimApprovalFormInput
): Promise<Buffer> {
  const incomplete = input.incomplete === true;
  if (
    !input.approvals.length ||
    input.approvals.some((approval) =>
      "pending" in approval ? !incomplete : !approval.signature || !approval.name.trim()
    )
  ) {
    throw new BadRequestException("实际签批记录或手写签名不完整，不能生成正式审批单");
  }

  const title = input.claimType === "reimbursement"
    ? "费用报销单"
    : input.generalProcurementId
      ? "综合采购付款申请单"
      : input.claimType === "incidental_expense"
        ? "零星费用支付申请单"
        : "借款申请单";

  const paymentMethodCn = input.paymentMethod
    ? approvalPdfPaymentMethodLabel(input.paymentMethod)
    : "";
  const resolvedPayeeName =
    resolveExpensePayeeName({
      payeeNameSnapshot: input.payeeName,
      payeeAccountNameSnapshot: input.payeeAccountName,
      applicantNameSnapshot: input.applicantName
    }) ?? "";
  const payeeDisplay =
    resolvedPayeeName && paymentMethodCn
      ? `${resolvedPayeeName}（${paymentMethodCn}）`
      : resolvedPayeeName || paymentMethodCn;

  const amountDisplay = `¥ ${input.requestedAmountYuan ?? formatMoneyCentsAsYuan(input.requestedAmountCents)}`;
  const uppercaseAmount =
    input.requestedAmountYuan == null
      ? formatChineseUppercaseMoney(input.requestedAmountCents)
      : formatChineseUppercaseBusinessAmount(input.requestedAmountYuan);

  const trimmedApplicant = input.applicantName.trim();
  const trimmedHandler = input.handlerName?.trim() || trimmedApplicant;
  const isProxyHandler = Boolean(
    trimmedHandler && trimmedApplicant && trimmedHandler !== trimmedApplicant
  );
  const handlerMetaDisplay = trimmedHandler
    ? isProxyHandler
      ? `${trimmedHandler}（代办）`
      : trimmedHandler
    : "";
  const applicantFieldLabel =
    input.claimType === "reimbursement"
      ? "报销人"
      : input.claimType === "loan"
        ? "借款人"
        : "申请人";

  const infoFields: ApprovalPdfInfoField[] = [];
  const isBankTransfer =
    input.paymentMethod === "bank_transfer" || paymentMethodCn === "银行转账";
  const bankName = input.payeeBankName?.trim() || "";
  const bankAccount = input.payeeBankAccount?.trim() || "";
  if (isBankTransfer && (bankName || bankAccount)) {
    if (bankName && bankAccount) {
      infoFields.push(
        { label: "开户银行", value: bankName },
        { label: "收款账号", value: bankAccount }
      );
    } else if (bankName) {
      infoFields.push({ label: "开户银行", value: bankName, spanFull: true });
    } else {
      infoFields.push({ label: "收款账号", value: bankAccount, spanFull: true });
    }
  }

  infoFields.push(
    { label: "所属项目", value: input.projectName || "非项目（公司日常）" },
    { label: applicantFieldLabel, value: trimmedApplicant || "—" }
  );

  if (input.linkedProcurementCodes?.length) {
    const label =
      input.linkedProcurementKind === "spot_material"
        ? "关联零星材料采购"
        : "关联综合采购";
    const summary =
      input.linkedProcurementCodes.length === 1
        ? input.linkedProcurementCodes[0]
        : `${input.linkedProcurementCodes[0]} 等共 ${input.linkedProcurementCodes.length} 单（${input.linkedProcurementCodes.join("、")}）`;
    infoFields.push({ label, value: summary });
  } else if (input.generalProcurementCode) {
    infoFields.push({ label: "关联综合采购", value: input.generalProcurementCode });
  }
  if (input.claimType === "incidental_expense") {
    const categoryLabel = approvalPdfIncidentalCategoryLabel(input.incidentalExpenseCategory);
    if (categoryLabel) {
      infoFields.push({ label: "费用分类", value: categoryLabel });
    }
  }
  if (input.claimType === "loan") {
    const channelLabel =
      input.loanFundingChannel === "public_cash"
        ? "现金（综合部主管放款）"
        : input.loanFundingChannel === "company"
          ? "公司（财务/出纳放款）"
          : "未指定";
    infoFields.push(
      { label: "放款渠道", value: channelLabel },
      {
        label: "预计清账日期",
        value: input.loanExpectedClearanceAt ? formatDate(input.loanExpectedClearanceAt) : "未指定"
      }
    );
  }

  infoFields.push({
    label: input.claimType === "reimbursement" ? "报销事由" : "申请事由",
    value: input.reason || "—",
    spanFull: true
  });

  // 非报销单据无明细表，直接展示醒目金额与大写行；报销单在明细表底部紧跟合计金额行。
  if (input.claimType !== "reimbursement") {
    infoFields.push(
      { label: "申请金额", value: amountDisplay, emphasis: "money" },
      { label: "金额大写", value: uppercaseAmount, emphasis: "strong" }
    );
    if (input.claimType !== "loan" && input.loanOffsetAmountCents > 0n) {
      infoFields.push(
        { label: "冲抵借款", value: `¥ ${formatMoneyCentsAsYuan(input.loanOffsetAmountCents)}` },
        { label: "公司实付", value: `¥ ${formatMoneyCentsAsYuan(input.companyPayableAmountCents)}`, emphasis: "strong" }
      );
    }
  }

  const summaryTable =
    input.claimType === "reimbursement"
      ? buildExpenseDetailSummaryTable(
          input.lines,
          formatDate,
          formatMoneyCentsAsYuan,
          {
            uppercase: uppercaseAmount,
            offsetText: `冲借 ¥ ${formatMoneyCentsAsYuan(input.loanOffsetAmountCents)}`,
            payableText: `实付 ¥ ${formatMoneyCentsAsYuan(input.companyPayableAmountCents)}`,
            totalText: amountDisplay
          }
        )
      : undefined;

  const approvals: ApprovalPdfSignatureRow[] = input.approvals.map((row) =>
    "pending" in row
      ? {
          role: approvalPdfRoleLabel(row.position),
          name: "",
          signedAt: "",
          comment: "",
          relationship: "",
          signature: null,
          pending: true
        }
      : {
          role: approvalPdfRoleLabel(row.position),
          name: row.name,
          signedAt: approvalDateTime(row.signedAt),
          comment: row.comment,
          relationship: "",
          signature: row.signature,
          pending: false
        }
  );

  const metaItems: Array<{ label: string; value: string }> = [
    ...(input.submittedAt ? [{ label: "申请日期", value: formatDate(input.submittedAt) }] : []),
    ...(handlerMetaDisplay ? [{ label: "经办人", value: handlerMetaDisplay }] : [])
  ];

  return renderApprovalFormV3Pdf({
    paper: "A5_LANDSCAPE",
    title,
    code: input.code,
    codeLabel: "单据编号",
    metaItems,
    incomplete,
    primaryParties: {
      leftLabel: "付款方",
      leftValue:
        input.companyName ||
        (input.claimType === "loan"
          ? input.loanFundingChannel === "public_cash"
            ? "公共现金（综合部主管）"
            : "公司账户（财务放款）"
          : "待明确付款主体"),
      rightLabel: "收款方",
      rightValue: payeeDisplay || "—"
    },
    infoFields,
    summaryTable,
    approvals,
    watermarkLines: input.watermark
  });
}
