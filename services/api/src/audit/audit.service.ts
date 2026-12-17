import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { formatUserAgentLabel, getCurrentRequestContext, normalizeUserAgent } from "../common/request-id";
import { PrismaService } from "../database/prisma.service";
import {
  DRAFT_DELETION_ACTION_LABELS,
  exportRowCountFromMetadata,
  FILE_DOWNLOAD_AUDIT_ACTION_LABELS,
  formatAuditPlainChineseSummary,
  formatBytesReadable,
  jsonObject,
  numberFromMetadata,
  resolveAuditActionLabel,
  resolveAuditBusinessTypeLabel,
  stringFromMetadata
} from "./audit-format";

type AuditLogClient = Pick<Prisma.TransactionClient, "auditLog">;

export interface RecordAuditLogInput {
  actorUserId?: string | null;
  action: string;
  businessType?: string | null;
  businessId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Prisma.InputJsonValue;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma?: PrismaService) {}

  record(client: AuditLogClient, input: RecordAuditLogInput) {
    const context = getCurrentRequestContext();
    const resolvedIp = input.ipAddress ?? context?.ipAddress;
    const resolvedUserAgent = normalizeUserAgent(input.userAgent ?? context?.userAgent);
    return client.auditLog.create({
      data: {
        actorUserId: input.actorUserId ?? null,
        action: input.action,
        businessType: input.businessType ?? null,
        businessId: input.businessId ?? null,
        ...(resolvedIp ? { ipAddress: resolvedIp } : {}),
        ...(resolvedUserAgent ? { userAgent: resolvedUserAgent } : {}),
        metadata: input.metadata
      }
    });
  }

  async listRecent(rawLimit?: string | number) {
    if (!this.prisma) {
      throw new Error("Prisma service is required to list audit logs");
    }
    const take = this.limit(rawLimit);
    const logs = await this.prisma.auditLog.findMany({
      take,
      orderBy: { createdAt: "desc" }
    });
    const actorIds = [...new Set(logs.map((log) => log.actorUserId).filter(Boolean))] as string[];
    const users = actorIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: actorIds } } })
      : [];
    const userById = new Map(users.map((user) => [user.id, user]));
    const rows = logs.map((log) => {
      const actor = log.actorUserId ? userById.get(log.actorUserId) : null;
      const actorName = actor?.name ?? "系统";
      const actionLabel = resolveAuditActionLabel(log.action);
      const businessTypeLabel = resolveAuditBusinessTypeLabel(log.businessType);
      const businessTarget = this.businessTarget(log);
      const ipAddress = log.ipAddress ?? "-";
      const deviceLabel = formatUserAgentLabel(log.userAgent);
      const metadata = jsonObject(log.metadata);
      const summary = formatAuditPlainChineseSummary({
        actor: actorName,
        action: log.action,
        actionLabel,
        businessTypeLabel,
        businessTarget,
        ipAddress,
        deviceLabel,
        metadata
      });
      const targetPath = this.resolveAuditTargetPath(log, metadata, businessTarget);
      return {
        id: log.id,
        occurredAt: log.createdAt.toISOString(),
        actor: actorName,
        action: actionLabel,
        actionTone: this.actionTone(log.action),
        businessType: businessTypeLabel,
        businessTypeKey: log.businessType ?? undefined,
        businessId: log.businessId ?? undefined,
        businessTarget,
        targetPath,
        ipAddress,
        deviceLabel,
        resultRisk: this.resultRisk(log.action),
        riskTone: this.riskTone(log.action),
        summary,
        trace: this.trace(log)
      };
    });

    return {
      rows,
      summary: {
        total: rows.length,
        login: logs.filter((log) => log.action.startsWith("auth.")).length,
        approval: logs.filter((log) => log.action.includes(".approval.")).length,
        file: logs.filter((log) => /file|archive|pdf|voucher|download|export/.test(log.action)).length,
        security: logs.filter((log) => /permission|delegation|password|void|reject|security|denied|freeze/.test(log.action)).length
      }
    };
  }

  async listFileDownloads(rawLimit?: string | number) {
    if (!this.prisma) {
      throw new Error("Prisma service is required to list file download audit logs");
    }
    const take = this.limit(rawLimit);
    const logs = await this.prisma.auditLog.findMany({
      take,
      orderBy: { createdAt: "desc" },
      where: {
        OR: [
          { action: { in: Object.keys(FILE_DOWNLOAD_AUDIT_ACTION_LABELS) } },
          { action: { endsWith: ".export" } }
        ]
      }
    });
    const actorIds = [...new Set(logs.map((log) => log.actorUserId).filter(Boolean))] as string[];
    const fileIds = [
      ...new Set(
        logs.flatMap((log) => {
          const ids: string[] = [];
          if ((log.businessType === "file" || log.businessType === "file_object") && log.businessId) {
            ids.push(log.businessId);
          }
          const metadataFileId = stringFromMetadata(jsonObject(log.metadata), "fileId");
          if (metadataFileId) {
            ids.push(metadataFileId);
          }
          return ids;
        })
      )
    ];
    const [users, files] = await Promise.all([
      actorIds.length ? this.prisma.user.findMany({ where: { id: { in: actorIds } } }) : [],
      fileIds.length
        ? this.prisma.fileObject.findMany({
            where: { id: { in: fileIds } },
            select: { id: true, originalName: true }
          })
        : []
    ]);
    const userById = new Map(users.map((user) => [user.id, user]));
    const fileById = new Map(files.map((file) => [file.id, file]));
    const rows = logs.map((log) => {
      const actor = log.actorUserId ? userById.get(log.actorUserId) : null;
      const actorName = actor?.name ?? "系统";
      const metadata = jsonObject(log.metadata);
      const metadataFileId = stringFromMetadata(metadata, "fileId");
      const file =
        ((log.businessType === "file" || log.businessType === "file_object") && log.businessId
          ? fileById.get(log.businessId)
          : undefined) ??
        (metadataFileId ? fileById.get(metadataFileId) : undefined) ??
        null;
      const isExportOrBundle =
        log.action === "archive.bundle.download" ||
        log.action === "file.download.package" ||
        log.action === "file.package.download" ||
        log.action === "approval.form.batch_download" ||
        log.action.endsWith(".export");
      const isPdfOrAttachmentRead = this.isPdfOrAttachmentReadAction(log.action);
      const downloadReason =
        stringFromMetadata(metadata, "downloadReason") ||
        (log.action === "file.preview" ||
        log.action === "file.preview.ticket" ||
        log.action === "approval.form.preview"
          ? "在线预览"
          : isExportOrBundle
            ? this.exportOrBundleReason(log.action, metadata)
            : isPdfOrAttachmentRead
              ? this.pdfOrAttachmentReadReason(log.action)
              : "未记录原因");
      const metadataFileName =
        stringFromMetadata(metadata, "originalName") ??
        (!isExportOrBundle ? stringFromMetadata(metadata, "fileName") : undefined);
      const actionLabel = this.fileDownloadActionLabel(log.action);
      const businessTypeLabel = resolveAuditBusinessTypeLabel(log.businessType);
      const ipAddress = log.ipAddress ?? "-";
      const deviceLabel = formatUserAgentLabel(log.userAgent);
      const fileName =
        file?.originalName ??
        metadataFileName ??
        (isExportOrBundle
          ? this.exportOrBundleDisplayName(log.action, metadata)
          : isPdfOrAttachmentRead
            ? this.pdfOrAttachmentDisplayName(log.action)
            : "受控文件");
      const businessTarget = this.businessTarget(log);
      const summary = formatAuditPlainChineseSummary({
        actor: actorName,
        action: log.action,
        actionLabel,
        businessTypeLabel,
        businessTarget,
        ipAddress,
        deviceLabel,
        metadata
      });
      const targetPath = this.resolveAuditTargetPath(log, metadata, businessTarget);
      return {
        id: log.id,
        occurredAt: log.createdAt.toISOString(),
        actor: actorName,
        action: actionLabel,
        actionKind: this.fileDownloadActionKind(log.action),
        fileName,
        businessType: businessTypeLabel,
        businessTypeKey: log.businessType ?? undefined,
        businessId: log.businessId ?? undefined,
        businessTarget,
        targetPath,
        downloadReason,
        ipAddress,
        deviceLabel,
        summary,
        auditNote: "已按权限记录，未返回文件链接或访问凭证"
      };
    });

    return {
      rows,
      summary: {
        total: rows.length,
        ticket: logs.filter(
          (log) => log.action === "file.download.ticket" || log.action === "file.preview.ticket"
        ).length,
        downloaded: logs.filter((log) => this.isFileDownloadReadAction(log.action)).length,
        missingReason: rows.filter((row) => row.downloadReason === "未记录原因").length
      }
    };
  }

  private limit(rawLimit?: string | number) {
    const parsed = typeof rawLimit === "number" ? rawLimit : Number(rawLimit ?? 100);
    if (!Number.isFinite(parsed)) return 100;
    return Math.min(Math.max(Math.trunc(parsed), 1), 200);
  }

  private fileDownloadActionLabel(action: string) {
    const explicit =
      FILE_DOWNLOAD_AUDIT_ACTION_LABELS[action as keyof typeof FILE_DOWNLOAD_AUDIT_ACTION_LABELS];
    if (explicit) return explicit;
    if (action.endsWith(".export")) return "导出业务台账";
    return "敏感文件下载";
  }

  private isPdfOrAttachmentReadAction(action: string): boolean {
    return (
      action === "contract.rich_body.pdf.read" ||
      action === "contract.rich_body.counterparty_scan.read" ||
      action === "contract.counterparty_statement.pdf" ||
      action === "contract_takeover.simple.file.read" ||
      action === "contract.simple.file.read" ||
      action === "settlement.attachment_template.download" ||
      action === "settlement.import.template.download" ||
      action === "settlement.import.errors.download" ||
      action === "settlement.import.result.download"
    );
  }

  private isFileDownloadReadAction(action: string): boolean {
    return (
      action === "file.download" ||
      action === "file.preview" ||
      action === "approval.form.preview" ||
      action === "archive.bundle.download" ||
      action === "file.download.package" ||
      action === "file.package.download" ||
      action === "approval.form.batch_download" ||
      this.isPdfOrAttachmentReadAction(action) ||
      action.endsWith(".export")
    );
  }

  private fileDownloadActionKind(action: string): "ticket" | "download" | "other" {
    if (action === "file.download.ticket" || action === "file.preview.ticket") return "ticket";
    if (this.isFileDownloadReadAction(action)) {
      return "download";
    }
    return "other";
  }

  private pdfOrAttachmentDisplayName(action: string): string {
    if (action === "contract.rich_body.pdf.read") return "合同正文 PDF";
    if (action === "contract.rich_body.counterparty_scan.read") return "乙方盖章回传件";
    if (action === "contract.counterparty_statement.pdf") return "工程款对账单 PDF";
    if (action === "contract_takeover.simple.file.read") return "历史合同扫描件";
    if (action === "settlement.attachment_template.download") return "结算附件模板";
    if (action === "settlement.import.template.download") return "本期结算导入模板.xlsx";
    if (action === "settlement.import.errors.download") return "结算导入错误.xlsx";
    if (action === "settlement.import.result.download") return "结算导入结果.xlsx";
    return "合同附件";
  }

  private pdfOrAttachmentReadReason(action: string): string {
    if (action === "contract.rich_body.pdf.read") return "查阅合同正文 PDF";
    if (action === "contract.rich_body.counterparty_scan.read") return "查看乙方盖章回传件";
    if (action === "contract.counterparty_statement.pdf") return "导出工程款对账单 PDF";
    if (action === "contract_takeover.simple.file.read") return "查看历史合同扫描件";
    if (action === "settlement.attachment_template.download") return "下载结算附件模板";
    if (action === "settlement.import.template.download") return "下载结算导入模板";
    if (action === "settlement.import.errors.download") return "下载结算导入错误明细";
    if (action === "settlement.import.result.download") return "下载结算导入结果";
    return "查看合同附件";
  }

  private exportOrBundleDisplayName(action: string, metadata: Record<string, unknown>): string {
    if (action === "archive.bundle.download") {
      const fileCount = numberFromMetadata(metadata, "fileCount");
      return fileCount !== undefined ? `电子档案打包（${fileCount} 份）` : "电子档案打包 (ZIP)";
    }
    if (action === "file.download.package" || action === "file.package.download") {
      const fileCount = numberFromMetadata(metadata, "fileCount");
      return fileCount !== undefined ? `多文件打包（${fileCount} 份）` : "多文件打包 (ZIP)";
    }
    if (action === "approval.form.batch_download") {
      const count = numberFromMetadata(metadata, "count");
      return count !== undefined ? `审批单合并导出（${count} 份）` : "审批单合并导出 (PDF)";
    }
    const label = this.fileDownloadActionLabel(action);
    const exportedRows = exportRowCountFromMetadata(metadata);
    return exportedRows !== undefined ? `${label}（${exportedRows} 行）` : label;
  }

  private exportOrBundleReason(action: string, metadata: Record<string, unknown>): string {
    if (action === "archive.bundle.download" || action === "file.download.package" || action === "file.package.download") {
      const sizeText = formatBytesReadable(numberFromMetadata(metadata, "totalBytes"));
      return sizeText ? `按权限打包下载（约 ${sizeText}）` : "按权限打包下载";
    }
    if (action === "approval.form.batch_download") {
      return "财务装订或批量核对";
    }
    const exportedRows = exportRowCountFromMetadata(metadata);
    return exportedRows !== undefined ? `台账导出（${exportedRows} 行）` : "台账导出";
  }

  private resolveAuditTargetPath(
    log: { action: string; businessType: string | null; businessId: string | null },
    metadata: Record<string, unknown>,
    businessTarget: string
  ): string | null {
    if (DRAFT_DELETION_ACTION_LABELS[log.action]) {
      return null;
    }
    if (!businessTarget || businessTarget === "—" || businessTarget === "相关业务" || businessTarget === "已删除草稿") {
      return null;
    }
    const businessType = typeof log.businessType === "string" ? log.businessType.trim() : "";
    const businessId = typeof log.businessId === "string" ? log.businessId.trim() : "";
    if (!businessType || !businessId) {
      return null;
    }
    switch (businessType) {
      case "contract":
        return `/合同管理/${encodeURIComponent(businessId)}`;
      case "contract_version": {
        const contractId = stringFromMetadata(metadata, "contractId");
        return contractId
          ? `/合同管理/${encodeURIComponent(contractId)}?versionId=${encodeURIComponent(businessId)}`
          : `/合同管理/${encodeURIComponent(businessTarget)}`;
      }
      case "contract_takeover":
        return `/历史合同接管?takeoverId=${encodeURIComponent(businessId)}`;
      case "settlement":
        return `/结算管理/${encodeURIComponent(businessId)}`;
      case "payment":
      case "payment_request":
        return `/付款管理/${encodeURIComponent(businessId)}`;
      case "expense_claim":
        return `/费用与报销/${encodeURIComponent(businessId)}`;
      case "offline_paid_backfill":
        return `/线下已付补录/${encodeURIComponent(businessId)}`;
      case "spot_procurement":
        return `/零星采购/${encodeURIComponent(businessId)}`;
      case "spot_procurement_payment":
        return `/零星材料付款/${encodeURIComponent(businessId)}`;
      case "general_procurement":
        return `/综合采购申请/${encodeURIComponent(businessId)}`;
      case "temporary_contract_advance":
        return `/待补合同暂付款/${encodeURIComponent(businessId)}`;
      case "project_expense":
      case "project_expense_request": {
        const projectId = stringFromMetadata(metadata, "projectId");
        return projectId
          ? `/项目支出/${encodeURIComponent(projectId)}/${encodeURIComponent(businessId)}`
          : null;
      }
      case "fund_account_balance":
      case "fund_balance_review":
      case "fund_account_balance_registration":
        return `/资金余额复核/${encodeURIComponent(businessId)}`;
      case "fund_principal_return":
      case "principal_return":
        return `/垫资本金归还/${encodeURIComponent(businessId)}`;
      case "fund_account_advance":
      case "registered_fund_advance":
        return `/资金账户/垫资借款/${encodeURIComponent(businessId)}`;
      case "non_operating_income":
        return `/资金账户/营业外收入/${encodeURIComponent(businessId)}`;
      case "company_pool_receipt":
        return `/资金账户/统筹资金入账/${encodeURIComponent(businessId)}`;
      case "contract_legacy_debt_offset":
        return `/合同管理/老项目旧欠抵扣/${encodeURIComponent(businessId)}`;
      case "project_cash_return":
        return `/资金账户/项目现金回流/${encodeURIComponent(businessId)}`;
      case "company_transfer":
      case "company_transfer_event":
        return `/公司互转台账?recordId=${encodeURIComponent(businessId)}`;
      case "fund_movement":
        return `/资金移动工作台?recordId=${encodeURIComponent(businessId)}`;
      case "fund_execution":
      case "fund_execution_case": {
        const caseKey = stringFromMetadata(metadata, "caseKey") ?? businessId;
        return `/资金执行案件?recordId=${encodeURIComponent(caseKey)}`;
      }
      case "clearing":
      case "clearing_case":
        return `/清分工作台?recordId=${encodeURIComponent(businessId)}`;
      case "project_fund_dispute":
        return `/一般争议资金?recordId=${encodeURIComponent(businessId)}`;
      case "project_fund_dispute_entry": {
        const disputeId = stringFromMetadata(metadata, "disputeId");
        return disputeId ? `/一般争议资金?recordId=${encodeURIComponent(disputeId)}` : null;
      }
      case "necessary_expense_reserve":
        return `/必要费用准备?recordId=${encodeURIComponent(businessId)}`;
      case "history_expense":
      case "history_expense_batch":
        return `/历史费用核实入账?recordId=${encodeURIComponent(businessId)}`;
      case "business_party":
        return `/合作单位档案/${encodeURIComponent(businessId)}`;
      case "project":
        return `/项目经营?projectId=${encodeURIComponent(businessId)}`;
      default:
        return null;
    }
  }

  private businessTarget(log: { action: string; businessId: string | null; metadata: unknown }) {
    const metadata = jsonObject(log.metadata);
    if (DRAFT_DELETION_ACTION_LABELS[log.action]) {
      return stringFromMetadata(metadata, "code") ?? stringFromMetadata(metadata, "batchNo") ?? "已删除草稿";
    }
    const explicitCode =
      stringFromMetadata(metadata, "businessCode") ??
      stringFromMetadata(metadata, "code") ??
      stringFromMetadata(metadata, "contractCode");
    if (explicitCode) return explicitCode;
    return log.businessId ? "相关业务" : "—";
  }

  private actionTone(action: string) {
    if (action === "security.mass_download_alert" || action === "file.access.denied") return "danger";
    if (action.startsWith("auth.")) return "primary";
    if (action.includes(".approval.")) return "success";
    if (/file|archive|pdf|voucher|download|export/.test(action)) return "warning";
    if (/permission|password|delegation|freeze/.test(action)) return "danger";
    return "default";
  }

  private riskTone(action: string) {
    if (action === "security.mass_download_alert" || action === "file.access.denied") return "danger";
    return /reject|withdraw|void|download|export|permission|password|freeze/.test(action) ? "warning" : "success";
  }

  private resultRisk(action: string) {
    if (action === "security.mass_download_alert") return "高风险预警";
    if (action === "file.access.denied") return "已拦截";
    return this.riskTone(action) === "warning" ? "需复核" : "已记录";
  }

  private trace(log: { businessType: string | null; businessId: string | null; metadata: unknown }) {
    return log.businessType || log.businessId || log.metadata ? "审计详情已留存" : "—";
  }
}
