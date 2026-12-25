import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PDFDocument as PdfLibDocument } from "pdf-lib";
import { AuditService } from "../audit/audit.service";
import { approvalDate } from "../approval/approval-date";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { dbMoneyToBigInt, formatMoneyCentsAsYuan } from "../money/decimal-money";
import {
  DEFAULT_CJK_FONT_STACK,
  OFFLINE_PDF_CSP_META,
  escapeHtml,
  getOptionalInlineFontFaceCss,
  renderOfflineHtmlToPdf
} from "../pdf/html-to-pdf";
import { SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY } from "./spot-procurement-form-renderer";

const A4_PORTRAIT_WIDTH_PT = 595.28;
const A4_PORTRAIT_HEIGHT_PT = 841.89;
const LEGACY_APPROVAL_FORM_TEMPLATE_KEY = "approval_form";

type ArchiveFile = {
  fileId: string;
  fileRole: string;
  sortOrder: number;
};

type ArchiveSnapshot = {
  trigger: string;
  paymentCode: string;
  projectName: string;
  handlerName?: string | null;
  merchantName: string | null;
  payeeName: string | null;
  merchantPayeeMismatchNote: string | null;
  payerCompanyName: string | null;
  payerAccountKind?: string | null;
  approvalAmountCents: string;
  paidAmountCents: string;
  refundAmountCents: string;
  netPaidAmountCents: string;
  remainingAmountCents: string;
  paymentStatus: string;
  generatedAt: string;
};

/**
 * 付款归档包是追加型事实：每次业务触发均新增一个版本，历史版本及其文件
 * 永不替换。归档包的主文件为 A4 明细页，关联文件按 A5 原件、明细、依据、
 * 实付凭证、发票的固定顺序保存。
 */
@Injectable()
export class SpotProcurementPaymentArchiveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FileService,
    private readonly audit: AuditService
  ) {}

  async tryCreateVersion(
    paymentId: string,
    actorUserId: string,
    trigger: string
  ): Promise<void> {
    try {
      await this.createVersion(paymentId, actorUserId, trigger);
    } catch (error) {
      await this.audit
        .record(this.prisma, {
          actorUserId,
          action: "spot_procurement.payment_archive.generate_failed",
          businessType: "spot_procurement_payment",
          businessId: paymentId,
          metadata: {
            trigger,
            retryable: true,
            errorType: safeErrorType(error),
            errorSummary: "付款凭证包生成失败，可稍后重试"
          }
        })
        .catch(() => undefined);
    }
  }

  async createVersion(paymentId: string, actorUserId: string, trigger: string) {
    const source = await this.prisma.$transaction(async (tx) =>
      this.loadSource(tx, paymentId, trigger)
    );
    const detailBuffer = await renderPaymentArchiveDetail(source.detail);
    const detailFile = await this.files.uploadPrivateFile({
      buffer: detailBuffer,
      originalName: `项目零星付款明细附页-${source.payment.code}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: detailBuffer.length,
      uploadedByUserId: actorUserId
    });
    let packageFile: { id: string };
    try {
      const original = await this.files.getFileBuffer(source.approvalOriginalFileId);
      const packageBuffer = await mergeArchivePdf(
        original.buffer,
        detailBuffer
      );
      packageFile = await this.files.uploadPrivateFile({
        buffer: packageBuffer,
        originalName: `项目零星付款凭证包-${source.payment.code}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: packageBuffer.length,
        uploadedByUserId: actorUserId
      });
    } catch (error) {
      await this.quarantineUnlinkedDetailFile(detailFile.id, actorUserId);
      throw error;
    }

    let linked = false;
    try {
      const archive = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "SpotProcurementPayment"
          WHERE "id" = ${paymentId}
          FOR UPDATE
        `);
        const latest = await tx.spotProcurementPaymentArchive.findFirst({
          where: { paymentId },
          orderBy: [{ versionNo: "desc" }, { id: "desc" }],
          select: { versionNo: true }
        });
        const archive = await tx.spotProcurementPaymentArchive.create({
          data: {
            paymentId,
            versionNo: (latest?.versionNo ?? 0) + 1,
            archiveTrigger: trigger,
            status: "generated",
            generatedPackageFileId: packageFile.id,
            snapshot: source.snapshot as unknown as Prisma.InputJsonValue,
            createdByUserId: actorUserId
          }
        });
        const archiveFiles = [
          source.files[0],
          {
            fileId: detailFile.id,
            fileRole: "payment_detail_pdf",
            sortOrder: 1
          },
          ...source.files.slice(1),
          {
            fileId: packageFile.id,
            fileRole: "payment_archive_package_pdf",
            sortOrder: 1
          }
        ].map((file, index) => ({
          ...file,
          archiveId: archive.id,
          sortOrder: index + 1
        }));
        await tx.spotProcurementPaymentArchiveFile.createMany({ data: archiveFiles });
        await this.audit.record(tx, {
          actorUserId,
          action: "spot_procurement.payment_archive.create",
          businessType: "spot_procurement_payment_archive",
          businessId: archive.id,
          metadata: {
            paymentId,
            versionNo: archive.versionNo,
            trigger,
            detailFileId: detailFile.id,
            packageFileId: packageFile.id
          }
        });
        return archive;
      });
      linked = true;
      return archive;
    } finally {
      if (!linked) {
        await this.quarantineUnlinkedDetailFile(detailFile.id, actorUserId);
        await this.quarantineUnlinkedDetailFile(packageFile.id, actorUserId);
      }
    }
  }

  private async quarantineUnlinkedDetailFile(
    fileId: string,
    actorUserId: string
  ): Promise<void> {
    await this.prisma
      .$transaction(async (tx) => {
        const binding = await tx.spotProcurementPaymentArchiveFile.findFirst({
          where: { fileId },
          select: { id: true }
        });
        if (binding) return;
        const updated = await tx.fileObject.updateMany({
          where: {
            id: fileId,
            uploadedByUserId: actorUserId,
            storageStatus: "active"
          },
          data: { storageStatus: "quarantined" }
        });
        if (updated.count === 1) {
          await this.audit.record(tx, {
            actorUserId,
            action: "spot_procurement.payment_archive.orphan_file",
            businessType: "spot_procurement_payment_archive",
            businessId: fileId,
            metadata: { fileId, reason: "archive_association_failed" }
          });
        }
      })
      .catch(() => undefined);
  }

  private async loadSource(
    tx: Prisma.TransactionClient,
    paymentId: string,
    trigger: string
  ) {
    const payment = await tx.spotProcurementPayment.findUnique({
      where: { id: paymentId }
    });
    if (!payment || !payment.factsFrozenAt) {
      throw new Error("付款审批尚未完成，不能生成付款归档版本");
    }
    const [project, procurement, version, originalApproval, paymentLines, channels, methods,
      attachments, executions, invoices, discrepancy] = await Promise.all([
      tx.project.findUnique({ where: { id: payment.projectId } }),
      tx.spotProcurement.findUnique({ where: { id: payment.procurementId } }),
      tx.spotProcurementVersion.findUnique({ where: { id: payment.procurementVersionId } }),
      tx.pdfDocument.findFirst({
        where: {
          businessType: "spot_procurement_payment",
          businessId: payment.id,
          templateKey: {
            in: [
              SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY,
              LEGACY_APPROVAL_FORM_TEMPLATE_KEY
            ]
          }
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      }),
      tx.spotProcurementPaymentLine.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
      }),
      tx.spotProcurementPaymentChannel.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
      }),
      tx.spotProcurementPaymentMethodOption.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
      }),
      tx.spotProcurementPaymentAttachment.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      }),
      tx.spotProcurementPaymentExecution.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ paidAt: "asc" }, { id: "asc" }]
      }),
      tx.spotProcurementPaymentInvoice.findMany({
        where: { paymentId: payment.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      }),
      tx.spotProcurementDiscrepancy.findFirst({
        where: {
          procurementId: payment.procurementId,
          procurementVersionId: payment.procurementVersionId,
          invalidatedAt: null
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      })
    ]);
    if (!project || !procurement || !version || !originalApproval) {
      throw new Error("付款归档缺少项目、采购版本或 A5 审批原件");
    }
    const materialIds = paymentLines.map((line) => line.procurementLineId);
    const handlerUserId = payment.handlerUserId || payment.createdByUserId;
    const userClient = tx as unknown as {
      user?: {
        findUnique?: (args: {
          where: { id: string };
          select: { name: true };
        }) => Promise<{ name: string } | null>;
      };
    };
    const [materials, vouchers, refund, handlerUser] = await Promise.all([
      materialIds.length
        ? tx.spotProcurementLine.findMany({ where: { id: { in: materialIds } } })
        : Promise.resolve([]),
      executions.length
        ? tx.spotProcurementPaymentExecutionVoucher.findMany({
            where: { paymentExecutionId: { in: executions.map((execution) => execution.id) } },
            orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([]),
      discrepancy
        ? tx.spotProcurementRefund.findUnique({ where: { discrepancyId: discrepancy.id } })
        : Promise.resolve(null),
      handlerUserId && typeof userClient.user?.findUnique === "function"
        ? userClient.user.findUnique({ where: { id: handlerUserId }, select: { name: true } })
        : Promise.resolve(null)
    ]);
    const materialById = new Map(materials.map((material) => [material.id, material]));
    const paidAmountCents = executions
      .filter((execution) => !execution.voidedAt)
      .reduce(
        (total, execution) => total + dbMoneyToBigInt(execution.amountCents, "实际付款"),
        0n
      );
    const refundAmountCents = refund?.amountCents ?? 0n;
    const approvalAmountCents = dbMoneyToBigInt(payment.approvalAmountCents, "审批金额");
    const resolvedPayerCompanyName =
      payment.payerCompanyNameSnapshot?.trim() ||
      (payment.payerAccountKind === "public_cash"
        ? "公共现金"
        : payment.payerAccountKind === "pending"
          ? "待付款时确定"
          : null);
    const snapshot: ArchiveSnapshot = {
      trigger,
      paymentCode: payment.code,
      projectName: project.name,
      handlerName: handlerUser?.name ?? null,
      merchantName: payment.merchantNameSnapshot,
      payeeName: payment.payeeNameSnapshot,
      merchantPayeeMismatchNote: payment.merchantPayeeMismatchNote,
      payerCompanyName: resolvedPayerCompanyName,
      payerAccountKind: payment.payerAccountKind ?? null,
      approvalAmountCents: approvalAmountCents.toString(),
      paidAmountCents: paidAmountCents.toString(),
      refundAmountCents: refundAmountCents.toString(),
      netPaidAmountCents: (paidAmountCents - refundAmountCents).toString(),
      remainingAmountCents: (approvalAmountCents - paidAmountCents).toString(),
      paymentStatus: payment.status,
      generatedAt: new Date().toISOString()
    };
    const files: ArchiveFile[] = [
      { fileId: originalApproval.fileId, fileRole: "payment_approval_original_pdf", sortOrder: 1 },
      ...attachments.map((attachment, index) => ({
        fileId: attachment.fileId,
        fileRole: `payment_supporting_attachment:${attachment.category}`,
        sortOrder: index + 1
      })),
      ...executions.flatMap((execution, executionIndex) => {
        const bound = vouchers
          .filter((voucher) => voucher.paymentExecutionId === execution.id)
          .map((voucher, voucherIndex) => ({
            fileId: voucher.fileId,
            fileRole: execution.voidedAt
              ? `voided_execution_voucher:${executionIndex + 1}`
              : `payment_execution_voucher:${executionIndex + 1}`,
            sortOrder: voucherIndex + 1
          }));
        return execution.voucherFileId
          ? [
              ...bound,
              {
                fileId: execution.voucherFileId,
                fileRole: `legacy_payment_execution_voucher:${executionIndex + 1}`,
                sortOrder: bound.length + 1
              }
            ]
          : bound;
      }),
      ...invoices.map((invoice, index) => ({
        fileId: invoice.fileId,
        fileRole:
          invoice.status === "active"
            ? "payment_invoice"
            : "invalidated_payment_invoice",
        sortOrder: index + 1
      })),
      ...(refund ? [{ fileId: refund.voucherFileId, fileRole: "refund_voucher", sortOrder: 1 }] : [])
    ];
    return {
      payment,
      approvalOriginalFileId: originalApproval.fileId,
      snapshot,
      files,
      detail: {
        snapshot,
        version,
        paymentLines: paymentLines.map((line) => ({
          materialName: materialById.get(line.procurementLineId)?.materialName ?? "材料待补充",
          specification: materialById.get(line.procurementLineId)?.specification ?? null,
          unit: materialById.get(line.procurementLineId)?.unit ?? "—",
          quantity: line.paymentQuantity.toString(),
          unitPrice: line.unitPrice.toString(),
          amountCents: dbMoneyToBigInt(line.amountCents, "付款明细金额"),
          expectedInvoiceCondition: expectedInvoiceConditionLabel(line.expectedInvoiceCondition),
          vatRateLabel: line.vatRateLabelSnapshot
        })),
        channels: channels.map((channel) => ({
          type: channel.channelType,
          accountName: channel.accountNameSnapshot,
          accountNumber: channel.accountNumberSnapshot,
          bankName: channel.bankNameSnapshot,
          note: channel.channelNote,
          primary: channel.isPrimary
        })),
        attachmentDirectory: attachments.map(
          (attachment, index) => `${index + 1}. ${attachmentCategoryLabel(attachment.category)}`
        ),
        methods: methods.map((method) => method.paymentMethod),
        executions: executions.map((execution) => ({
          amountCents: dbMoneyToBigInt(execution.amountCents, "实际付款"),
          paidAt: execution.paidAt,
          method: execution.paymentMethod,
          voidedAt: execution.voidedAt
        })),
        refund: refund
          ? {
              amountCents: dbMoneyToBigInt(refund.amountCents, "退款金额"),
              receivedAt: refund.receivedAt,
              method: refund.refundMethod
            }
          : null
      }
    };
  }
}

async function mergeArchivePdf(
  approvalOriginalBuffer: Buffer,
  detailBuffer: Buffer
): Promise<Buffer> {
  const packagePdf = await PdfLibDocument.create();
  for (const buffer of [approvalOriginalBuffer, detailBuffer]) {
    const source = await PdfLibDocument.load(buffer);
    const pages = await packagePdf.copyPages(source, source.getPageIndices());
    pages.forEach((page) => packagePdf.addPage(page));
  }
  return Buffer.from(await packagePdf.save());
}

async function renderPaymentArchiveDetail(input: {
  snapshot: ArchiveSnapshot;
  version: { reason: string };
  paymentLines: Array<{
    materialName: string;
    specification: string | null;
    unit: string;
    quantity: string;
    unitPrice: string;
    amountCents: bigint;
    expectedInvoiceCondition: string;
    vatRateLabel: string | null;
  }>;
  channels: Array<{
    type: string;
    accountName: string | null;
    accountNumber: string | null;
    bankName: string | null;
    note: string | null;
    primary: boolean;
  }>;
  attachmentDirectory: string[];
  methods: string[];
  executions: Array<{
    amountCents: bigint;
    paidAt: Date;
    method: string;
    voidedAt: Date | null;
  }>;
  refund: { amountCents: bigint; receivedAt: Date; method: string } | null;
}): Promise<Buffer> {
  const fontFaceCss = await getOptionalInlineFontFaceCss();
  const contentWidth = A4_PORTRAIT_WIDTH_PT - 76;
  const resolvedPayerDisplay =
    input.snapshot.payerCompanyName?.trim() ||
    (input.snapshot.payerAccountKind === "public_cash"
      ? "公共现金"
      : input.snapshot.payerAccountKind === "pending"
        ? "待付款时确定"
        : "未确认");
  const rows: Array<[string, string]> = [
    ["项目名称", input.snapshot.projectName],
    ["付款申请编号", input.snapshot.paymentCode],
    ...(input.snapshot.handlerName?.trim() ? [["经办人", input.snapshot.handlerName.trim()] as [string, string]] : []),
    ["实际商户", input.snapshot.merchantName ?? "未填写"],
    ["收款对象", input.snapshot.payeeName ?? "未填写"],
    ["商户/收款对象差异说明", input.snapshot.merchantPayeeMismatchNote ?? "无"],
    ["付款主体", resolvedPayerDisplay],
    ["付款事由", input.version.reason],
    ["审批金额", yuan(input.snapshot.approvalAmountCents)],
    ["累计实付", yuan(input.snapshot.paidAmountCents)],
    ["退款金额", yuan(input.snapshot.refundAmountCents)],
    ["净付金额", yuan(input.snapshot.netPaidAmountCents)],
    ["剩余金额", yuan(input.snapshot.remainingAmountCents)],
    ["当前状态", paymentStatusLabel(input.snapshot.paymentStatus)],
    ["拟付款方式", input.methods.map(paymentMethodLabel).join("、") || "未填写"],
    ["更新触发", archiveTriggerLabel(input.snapshot.trigger)]
  ];

  const pairRowsHtml = rows
    .map(
      ([label, value]) => `
        <tr>
          <td class="pair-label">${escapeHtml(label)}</td>
          <td class="pair-value">${escapeHtml(value)}</td>
        </tr>
      `
    )
    .join("");

  const materialBaseWidths = [36, 148, 74, 64, 70];
  const materialColWidths = [
    ...materialBaseWidths,
    Math.max(contentWidth - materialBaseWidths.reduce((sum, w) => sum + w, 0), 92)
  ];
  const materialColgroup = materialColWidths.map((w) => `<col style="width:${w}pt;" />`).join("");
  const materialHeaders = ["序号", "材料", "数量", "单价", "金额", "预计票据"];
  const materialHeaderHtml = materialHeaders
    .map(
      (label, index) =>
        `<th class="${index === 1 || index === 5 ? "align-left" : "align-center"}">${escapeHtml(label)}</th>`
    )
    .join("");
  const materialRowsHtml = input.paymentLines
    .map((line, index) => {
      const material = [line.materialName, line.specification].filter(Boolean).join(" ");
      const cells = [
        String(index + 1),
        material,
        `${line.quantity} ${line.unit}`,
        line.unitPrice,
        formatMoneyCentsAsYuan(line.amountCents),
        [expectedInvoiceConditionLabel(line.expectedInvoiceCondition), line.vatRateLabel]
          .filter(Boolean)
          .join("；")
      ];
      return `<tr>${cells
        .map(
          (value, cellIdx) =>
            `<td class="${cellIdx === 1 || cellIdx === 5 ? "align-left" : "align-center"}">${escapeHtml(value)}</td>`
        )
        .join("")}</tr>`;
    })
    .join("");

  const channelRowsHtml = input.channels
    .map((channel, index) => {
      const value = [
        `${index + 1}. ${paymentMethodLabel(channel.type)}${channel.primary ? "（主渠道）" : ""}`,
        channel.accountName ? `户名：${channel.accountName}` : null,
        channel.accountNumber ? `账号：${channel.accountNumber}` : null,
        channel.bankName ? `开户行：${channel.bankName}` : null,
        channel.note ? `备注：${channel.note}` : null
      ]
        .filter(Boolean)
        .join("；");
      return `<tr><td class="text-row-cell">${escapeHtml(value)}</td></tr>`;
    })
    .join("");

  const attachmentRowsHtml = input.attachmentDirectory.length
    ? input.attachmentDirectory
        .map((entry) => `<tr><td class="text-row-cell">${escapeHtml(entry)}</td></tr>`)
        .join("")
    : `<tr><td class="text-row-cell">无（附件为可选资料）</td></tr>`;

  const executionRows = input.executions.map(
    (execution, index) =>
      `${index + 1}. ${formatDate(execution.paidAt)} ${paymentMethodLabel(execution.method)} ${yuan(execution.amountCents)}${execution.voidedAt ? "（已作废）" : ""}`
  );
  if (input.refund) {
    executionRows.push(
      `退款：${formatDate(input.refund.receivedAt)} ${paymentMethodLabel(input.refund.method)} ${yuan(input.refund.amountCents)}`
    );
  }
  const executionRowsHtml = executionRows
    .map((text) => `<tr><td class="text-row-cell">${escapeHtml(text)}</td></tr>`)
    .join("");

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  ${OFFLINE_PDF_CSP_META}
  <title>项目零星付款明细附页 - ${escapeHtml(input.snapshot.paymentCode)}</title>
  <style>
    ${fontFaceCss}
    @page {
      size: ${A4_PORTRAIT_WIDTH_PT}pt ${A4_PORTRAIT_HEIGHT_PT}pt;
      margin: 34pt 38pt 38pt 38pt;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #111111;
      font-family: ${DEFAULT_CJK_FONT_STACK};
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .doc-title {
      margin: 0 0 10pt 0;
      font-size: 18pt;
      font-weight: 400;
      line-height: 1.3;
      text-align: center;
      color: #111111;
    }
    .section-heading {
      margin: 10pt 0 5pt 0;
      font-size: 11pt;
      font-weight: 400;
      line-height: 1.35;
      color: #111111;
      break-after: avoid;
      page-break-after: avoid;
    }
    .grid-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
    }
    .grid-table thead {
      display: table-header-group;
    }
    .grid-table tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .grid-table th,
    .grid-table td {
      border: 0.75pt solid #111111;
      vertical-align: top;
      color: #111111;
      font-weight: 400;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .pair-label {
      padding: 5pt 5pt;
      font-size: 9pt;
      line-height: 1.35;
      text-align: center;
      height: 23pt;
    }
    .pair-value {
      padding: 5pt 5pt;
      font-size: 9pt;
      line-height: 1.35;
      text-align: left;
      height: 23pt;
    }
    .material-table th,
    .material-table td {
      padding: 5pt 3pt;
      font-size: 8pt;
      line-height: 1.35;
      height: 28pt;
    }
    .align-left { text-align: left; }
    .align-center { text-align: center; }
    .text-row-cell {
      padding: 5pt 5pt;
      font-size: 9pt;
      line-height: 1.35;
      text-align: left;
      height: 22pt;
    }
    .doc-footer {
      margin-top: 12pt;
      font-size: 8pt;
      line-height: 1.4;
      color: #555555;
    }
  </style>
</head>
<body>
  <h1 class="doc-title">项目零星付款明细附页</h1>
  <table class="grid-table">
    <colgroup>
      <col style="width:100pt;" />
      <col style="width:${contentWidth - 100}pt;" />
    </colgroup>
    <tbody>${pairRowsHtml}</tbody>
  </table>

  <h2 class="section-heading">付款材料明细</h2>
  <table class="grid-table material-table">
    <colgroup>${materialColgroup}</colgroup>
    <thead><tr>${materialHeaderHtml}</tr></thead>
    <tbody>${materialRowsHtml}</tbody>
  </table>

  <h2 class="section-heading">收款渠道</h2>
  ${channelRowsHtml ? `<table class="grid-table"><tbody>${channelRowsHtml}</tbody></table>` : ""}

  <h2 class="section-heading">付款依据附件目录</h2>
  <table class="grid-table"><tbody>${attachmentRowsHtml}</tbody></table>

  <h2 class="section-heading">实际付款与退款</h2>
  ${executionRowsHtml ? `<table class="grid-table"><tbody>${executionRowsHtml}</tbody></table>` : ""}

  <div class="doc-footer">本附页为付款凭证包明细；A5 审批原件及附件、付款凭证、发票以关联文件形式永久保存。</div>
</body>
</html>`;

  return renderOfflineHtmlToPdf(html, {
    pageSize: { width: A4_PORTRAIT_WIDTH_PT, height: A4_PORTRAIT_HEIGHT_PT },
    unavailableMessage: "付款明细附页 PDF 渲染服务暂未就绪，请联系管理员",
    timeoutMessage: "付款明细附页 PDF 生成超时，请稍后重试",
    failureMessage: "付款明细附页 PDF 生成失败，请稍后重试"
  });
}

function yuan(value: string | bigint) {
  return `${formatMoneyCentsAsYuan(typeof value === "bigint" ? value : BigInt(value))} 元`;
}

function formatDate(value: Date) {
  return approvalDate(value);
}

function paymentStatusLabel(value: string) {
  const labels: Record<string, string> = {
    draft: "付款草稿",
    approval_pending: "付款审批中",
    approved: "审批已通过",
    approved_pending_payment: "已批待付",
    partially_paid: "部分已付",
    paid: "公司付款已付",
    settled: "已结清",
    returned: "已退回",
    rejected: "已驳回",
    withdrawn: "已撤回",
    voided: "已作废",
    invalidated: "已失效"
  };
  return labels[value] ?? "处理中";
}

function archiveTriggerLabel(value: string) {
  const labels: Record<string, string> = {
    "payment.approval.completed": "审批通过自动生成",
    "payment.approve": "审批通过自动生成",
    "payment.execution.record": "登记实付后自动更新",
    "payment.invoice.append": "补传发票后自动更新",
    "payment.invoice.invalidate": "发票作废后自动更新",
    "procurement.abnormal_termination.confirmed": "采购异常终止后自动更新",
    "expense_claim.approval.auto_close": "关联报销完成后自动更新",
    "receipt.review.approved": "收货复核通过生成"
  };
  return labels[value] ?? (/[\u4e00-\u9fff]/u.test(value) ? value : "业务变更自动更新");
}

function paymentMethodLabel(value: string) {
  const labels: Record<string, string> = {
    cash: "现金",
    public_cash: "公共现金",
    pending: "待付款时确定",
    wechat: "微信",
    alipay: "支付宝",
    bank_transfer: "网银转账",
    other: "其他"
  };
  return labels[value] ?? "其他方式";
}

function attachmentCategoryLabel(value: string) {
  const labels: Record<string, string> = {
    merchant_quote: "商家报价单",
    merchant_receipt: "商家收据",
    merchant_invoice: "商家发票",
    material_list: "材料清单",
    reference_photo: "参考照片",
    other: "其他依据"
  };
  return labels[value] ?? (/[\u4e00-\u9fff]/u.test(value) ? value : "其他依据");
}

function expectedInvoiceConditionLabel(value: string) {
  const labels: Record<string, string> = {
    no_invoice: "无票",
    vat_general: "增值税普通发票",
    vat_special: "增值税专用发票",
    expected: "预计开票",
    not_required: "无需开票"
  };
  return labels[value] ?? (/[\u4e00-\u9fff]/u.test(value) ? value : "待确认");
}

function safeErrorType(error: unknown) {
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? name : "UnknownError";
}
