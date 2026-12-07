import { BadRequestException } from "@nestjs/common";
import { approvalDate as formatDate } from "../approval/approval-date";
import {
  buildSpotMaterialSummaryTable,
  renderApprovalFormV3Pdf,
  type ApprovalPdfInfoField,
  type ApprovalPdfSignatureRow
} from "../approval/approval-pdf-html-renderer";
import { approvalPdfRoleLabel } from "../approval/approval-pdf-labels";
import { formatChineseUppercaseMoney } from "../contract-document/contract-docx-renderer";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";

export const SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY =
  "spot_procurement_approval_original_v1";

export type ApprovalSignature = {
  name: string | null;
  signedAt: Date | null;
  signature: Buffer | null;
};

export interface SpotApprovalRow {
  name: string;
  position: string;
  signedAt: string;
  comment: string;
  relationship: string;
  signature: Buffer | null;
}

export type SpotProcurementApplicationFormInput = {
  approvalPending?: boolean;
  frozenDutySlots?: Array<{ position: string; approval: SpotApprovalRow | null }>;
  approvals: SpotApprovalRow[];
  kind: "application";
  projectName: string;
  procurementCode: string;
  applicationDepartment: string;
  applicationName: string;
  purchaserDepartment: string;
  purchaserName: string;
  requestedArrivalAt: Date | null;
  reason: string;
  lines: Array<{
    materialName: string;
    specification: string | null;
    unit: string | null;
    quantity: string;
    note: string | null;
  }>;
  signatures: {
    materialDirector: ApprovalSignature;
    projectManager: ApprovalSignature;
  };
  watermark?: string[];
};

export type SpotProcurementPaymentFormInput = {
  approvals: SpotApprovalRow[];
  kind: "payment";
  projectName: string;
  procurementCode?: string | null;
  paymentCode: string;
  submittedAt: Date;
  payerCompanyName: string;
  payeeName?: string | null;
  reason: string;
  amountCents: bigint;
  supplierBalanceAmountCents?: bigint | null;
  companyPaymentAmountCents?: bigint | null;
  paymentTypeLabel: string;
  paymentMethodLabel: string;
  primaryPaymentChannel: string;
  handlerName: string;
  businessDirectorLabel?: string;
  finalApproverLabel?: string;
  signatures: {
    comprehensiveDirector: ApprovalSignature;
    projectManager: ApprovalSignature;
    financeDirector: ApprovalSignature;
    deputyGeneralManager?: ApprovalSignature;
    finalApprover: ApprovalSignature;
  };
  watermark?: string[];
};

export type SpotProcurementApprovalFormInput =
  | SpotProcurementApplicationFormInput
  | SpotProcurementPaymentFormInput;

/**
 * 零星材料采购申请单 & 零星材料付款审批单均采用 V3.1 正式凭证级 A5 横向单页版式：
 * - 采购申请单超过 5 项材料自动汇总（兜底 A），严格 1 页 A5；
 * - 付款审批单首行完整展示付款方与收款方，并附金额大写与供应商余额抵扣（如有）。
 */
export async function renderSpotProcurementApprovalForm(
  input: SpotProcurementApprovalFormInput
): Promise<Buffer> {
  const preview = input.kind === "application" && input.approvalPending === true;
  if (
    (!preview && !input.approvals.length) ||
    input.approvals.some((row) => !row.name || !row.position || !row.signedAt || !row.signature)
  ) {
    throw new BadRequestException("实际签批记录及签名不完整，不能生成正式审批单");
  }

  if (input.kind === "application") {
    const frozenSlots = input.frozenDutySlots;
    const approvals: ApprovalPdfSignatureRow[] = frozenSlots
      ? frozenSlots.map((slot) =>
          slot.approval
            ? {
                role: approvalPdfRoleLabel(slot.position),
                name: slot.approval.name,
                signedAt: slot.approval.signedAt,
                comment: slot.approval.comment,
                relationship: slot.approval.relationship,
                signature: slot.approval.signature,
                pending: false
              }
            : {
                role: approvalPdfRoleLabel(slot.position),
                name: "",
                signedAt: "",
                comment: "",
                relationship: "",
                signature: null,
                pending: true
              }
        )
      : input.approvals.map((row) => ({
          role: approvalPdfRoleLabel(row.position),
          name: row.name,
          signedAt: row.signedAt,
          comment: row.comment,
          relationship: row.relationship,
          signature: row.signature,
          pending: false
        }));

    return renderApprovalFormV3Pdf({
      paper: "A5_LANDSCAPE",
      title: "零星材料采购申请单",
      code: input.procurementCode,
      codeLabel: "采购单号",
      metaItems: [],
      incomplete: preview,
      infoFields: [
        { label: "所属项目", value: input.projectName, emphasis: "strong" },
        {
          label: "要求到货日期",
          value: input.requestedArrivalAt ? formatDate(input.requestedArrivalAt) : "待确定"
        },
        { label: "申请人 / 部门", value: `${input.applicationName}（${input.applicationDepartment}）` },
        { label: "采购人 / 部门", value: `${input.purchaserName}（${input.purchaserDepartment}）` },
        { label: "采购原因", value: input.reason || "—", spanFull: true }
      ],
      summaryTable: buildSpotMaterialSummaryTable(input.lines),
      approvals,
      watermarkLines: input.watermark
    });
  }

  const infoFields: ApprovalPdfInfoField[] = [
    { label: "所属项目", value: input.projectName },
    {
      label: "关联采购 / 经办",
      value: input.procurementCode
        ? `${input.procurementCode}（经办：${input.handlerName}）`
        : input.handlerName
    },
    { label: "付款类型 / 方式", value: `${input.paymentTypeLabel} · ${input.paymentMethodLabel}` },
    { label: "收款渠道", value: input.primaryPaymentChannel || "—" },
    { label: "申请付款金额", value: `¥ ${formatMoneyCentsAsYuan(input.amountCents)}`, emphasis: "money" },
    { label: "金额大写", value: formatChineseUppercaseMoney(input.amountCents), emphasis: "strong" }
  ];

  if (input.supplierBalanceAmountCents && input.supplierBalanceAmountCents > 0n) {
    infoFields.push(
      { label: "余额抵扣", value: `¥ ${formatMoneyCentsAsYuan(input.supplierBalanceAmountCents)}` },
      {
        label: "公司实际应付",
        value: `¥ ${formatMoneyCentsAsYuan(input.companyPaymentAmountCents ?? input.amountCents - input.supplierBalanceAmountCents)}`,
        emphasis: "strong"
      }
    );
  }

  infoFields.push({ label: "付款说明", value: input.reason || "—", spanFull: true });

  const approvals: ApprovalPdfSignatureRow[] = input.approvals.map((row) => ({
    role: approvalPdfRoleLabel(row.position),
    name: row.name,
    signedAt: row.signedAt,
    comment: row.comment,
    relationship: row.relationship,
    signature: row.signature,
    pending: false
  }));

  return renderApprovalFormV3Pdf({
    paper: "A5_LANDSCAPE",
    title: "零星材料付款审批单",
    code: input.paymentCode,
    codeLabel: "单据编号",
    metaItems: [{ label: "申请日期", value: formatDate(input.submittedAt) }],
    incomplete: false,
    primaryParties: {
      leftLabel: "付款方",
      leftValue: input.payerCompanyName || "待明确付款主体",
      rightLabel: "收款方",
      rightValue: input.payeeName?.trim() || input.primaryPaymentChannel || "—"
    },
    infoFields,
    approvals,
    watermarkLines: input.watermark
  });
}
