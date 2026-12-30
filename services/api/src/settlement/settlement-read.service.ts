import {
  sensitiveBusinessReadAllowed,
  sensitiveBusinessReadAllowedBatch
} from "../auth/sensitive-business-read";
import { downstreamContractRelationship, CONTRACT_RELATIONSHIP_LABELS } from "@jiangkong/shared-domain";
import { contractClassifications } from "../contract-ledger/contract-classification-read";
import {
  allocatedProxyAmount,
  loadContractProxyExecutionsForSourceRefs
} from "../contract-ledger/contract-proxy-capacity";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS,
  SETTLEMENT_IN_APPROVAL_DB_VALUES,
  SETTLEMENT_PENDING_ARCHIVE_DB_VALUES,
  SETTLEMENT_STATUSES,
  contractInvoiceTypeLabel,
  contractTaxModeLabel,
  isSettlementInApprovalStatus,
  isSettlementPendingArchiveStatus,
  normalizeSettlementStatus,
  type ContractInvoiceType,
  type BusinessEntryFrozenSnapshot,
  type BusinessEntrySceneDefinition,
  type ContractTaxMode,
  type CoreFlowTone,
  type DetailActionReadModel,
  type RoleKey,
  type SettlementPaymentEligibilityReadModel,
  type SettlementPaymentPayableState,
  type SettlementSignatureGenerationStateReadModel,
  type SettlementStatus,
  type SettlementWorkbenchLedgerPage,
  type SettlementWorkbenchView,
  type SettlementDetailReadModel
} from "@jiangkong/shared-domain";
import { loadActiveApprovalSummaries } from "../approval/active-approval-summary";
import { resolveRoleHolderNamesBatch } from "../approval/pending-handler-display";
import { ApprovalFormService } from "../approval/approval-form.service";
import { AuditService } from "../audit/audit.service";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import {
  detailAction,
  disabledActionReasons,
  primaryActionKey
} from "../core-flow/detail-actions";
import { approvalTimelineForBusiness } from "../core-flow/approval-timeline-read";
import {
  buildLedgerWorkbook,
  shanghaiDateStamp
} from "../core-flow/ledger-excel";
import { watermarkExportedExcelBuffer } from "../common/export-watermark";
import { PrismaService } from "../database/prisma.service";
import { MeService } from "../me/me.service";
import {
  dbMoneyToBigInt,
  deriveTaxExclusiveUnitPrice,
  formatMoneyCentsAsYuan,
  moneyCentsToApi,
  sumDbMoneyToBigInt
} from "../money/decimal-money";
import { calculateSettlementPaymentCapacityBigInt } from "../payment/settlement-payment-capacity";
import { SettlementService } from "./settlement.service";
import { loadSettlementDraftLifecycles } from "./settlement-draft-lifecycle";

export const SETTLEMENT_WORKBENCH_STATUS_FILTERS = [
  ...SETTLEMENT_STATUSES,
  "rejected",
  "abandoned"
] as const;

export type SettlementWorkbenchStatusFilter =
  (typeof SETTLEMENT_WORKBENCH_STATUS_FILTERS)[number];

export const SETTLEMENT_WORKBENCH_ARCHIVE_STATUS_FILTERS = [
  "not_started",
  "pending_archive",
  "archived"
] as const;

export type SettlementWorkbenchArchiveStatusFilter =
  (typeof SETTLEMENT_WORKBENCH_ARCHIVE_STATUS_FILTERS)[number];

export type SettlementWorkbenchSortField =
  | "createdAt"
  | "updatedAt"
  | "settlementAmount"
  | "code";

export interface SettlementWorkbenchQueryInput {
  keyword?: unknown;
  projectId?: unknown;
  status?: unknown;
  archiveStatus?: unknown;
  sort?: unknown;
}

export interface NormalizedSettlementWorkbenchQuery {
  keyword?: string;
  projectId?: string;
  status?: SettlementWorkbenchStatusFilter;
  archiveStatus?: SettlementWorkbenchArchiveStatusFilter;
  sortField?: SettlementWorkbenchSortField;
  sortDirection?: "asc" | "desc";
}

const SETTLEMENT_WORKBENCH_STATUS_SET = new Set<string>(SETTLEMENT_WORKBENCH_STATUS_FILTERS);
const SETTLEMENT_WORKBENCH_ARCHIVE_STATUS_SET = new Set<string>(
  SETTLEMENT_WORKBENCH_ARCHIVE_STATUS_FILTERS
);
const SETTLEMENT_PENDING_ARCHIVE_STATUSES = new Set<string>([
  "pending_generation",
  "approved_pending_archive",
  ...SETTLEMENT_PENDING_ARCHIVE_DB_VALUES
]);
const SETTLEMENT_ARCHIVED_STATUSES = new Set<string>([
  "effective",
  "partially_paid",
  "paid"
]);
const INACTIVE_PAYMENT_REQUEST_STATUSES = new Set<string>([
  "draft",
  "rejected",
  "approval_rejected",
  "withdrawn",
  "voided",
  "abandoned"
]);

function normalizeOptionalQueryString(value: unknown, errorMessage: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new BadRequestException(errorMessage);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeSettlementWorkbenchQuery(
  raw?: SettlementWorkbenchQueryInput
): NormalizedSettlementWorkbenchQuery {
  if (!raw) return {};
  const keyword = normalizeOptionalQueryString(raw.keyword, "关键词参数格式不正确");
  const projectId = normalizeOptionalQueryString(raw.projectId, "项目参数格式不正确");
  const status = normalizeOptionalQueryString(raw.status, "不支持的结算状态筛选值");
  if (status && !SETTLEMENT_WORKBENCH_STATUS_SET.has(status)) {
    throw new BadRequestException("不支持的结算状态筛选值");
  }
  const archiveStatus = normalizeOptionalQueryString(
    raw.archiveStatus,
    "不支持的归档状态筛选值"
  );
  if (archiveStatus && !SETTLEMENT_WORKBENCH_ARCHIVE_STATUS_SET.has(archiveStatus)) {
    throw new BadRequestException("不支持的归档状态筛选值");
  }
  const sortRaw = normalizeOptionalQueryString(raw.sort, "排序参数格式不正确");
  let sortField: SettlementWorkbenchSortField | undefined;
  let sortDirection: "asc" | "desc" | undefined;
  if (sortRaw) {
    const [rawField, rawDirection] = sortRaw.split(":");
    const fieldAliases: Record<string, SettlementWorkbenchSortField> = {
      createdAt: "createdAt",
      updatedAt: "updatedAt",
      settlementAmount: "settlementAmount",
      amount: "settlementAmount",
      code: "code",
      settlementNo: "code"
    };
    const mappedField = rawField ? fieldAliases[rawField] : undefined;
    if (mappedField) {
      sortField = mappedField;
      sortDirection = rawDirection === "asc" ? "asc" : "desc";
    }
  }
  return {
    ...(keyword ? { keyword } : {}),
    ...(projectId ? { projectId } : {}),
    ...(status ? { status: status as SettlementWorkbenchStatusFilter } : {}),
    ...(archiveStatus
      ? { archiveStatus: archiveStatus as SettlementWorkbenchArchiveStatusFilter }
      : {}),
    ...(sortField ? { sortField, sortDirection } : {})
  };
}

export function settlementWorkbenchArchiveStatus(
  status: string
): SettlementWorkbenchArchiveStatusFilter {
  if (SETTLEMENT_ARCHIVED_STATUSES.has(status)) return "archived";
  if (SETTLEMENT_PENDING_ARCHIVE_STATUSES.has(status)) return "pending_archive";
  return "not_started";
}

interface SettlementLineStore {
  settlementLine?: {
    findMany(args: {
      where: { settlementId: string };
      orderBy: { sortOrder: "asc" };
    }): Promise<
      Array<{
        id: string;
        sourceType: string;
        name: string;
        unit: string | null;
        quantity: { toString(): string } | string | number | null;
        unitPriceCents: bigint | null;
        unitPriceSnapshot?: { toString(): string } | string | number | null;
        taxRatePercentSnapshot?: { toString(): string } | string | number | null;
        calculationMode?: string;
        pricingModeSnapshot?: string | null;
        amountCents: bigint;
        taxExclusiveAmountCents?: bigint | null;
        taxAmountCents?: bigint | null;
        reason: string | null;
        overageReason?: string | null;
        remark: string | null;
      }>
    >;
  };
}

@Injectable()
export class SettlementReadService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly projectVisibility?: ProjectVisibilityService,
    @Optional()
    private readonly audit?: AuditService,
    @Optional()
    private readonly me?: MeService,
    @Optional()
    private readonly approvalForms?: ApprovalFormService,
    @Optional()
    private readonly settlementDocuments?: SettlementService,
    @Optional()
    private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  private async settlementLinesForSettlement(
    settlementId: string
  ): Promise<SettlementDetailReadModel["settlementLines"]> {
    const client = this.prisma as unknown as SettlementLineStore;
    if (!client.settlementLine) {
      return [];
    }

    const lines = await client.settlementLine.findMany({
      where: { settlementId },
      orderBy: { sortOrder: "asc" }
    });

    return lines.map((line) => {
      const nonContractSource = line.sourceType !== "contract_bill_row";
      const visaChange = line.sourceType === "visa_change";
      const unitPriceSnapshot = decimalText(line.unitPriceSnapshot);
      const taxRatePercent = decimalText(line.taxRatePercentSnapshot);
      const unitPrices = nonContractSource
        ? { inclusive: null, exclusive: null }
        : this.taxUnitPrices(
            unitPriceSnapshot,
            taxRatePercent,
            line.pricingModeSnapshot
          );
      const legacyUnitPrice =
        unitPriceSnapshot === null
          ? line.unitPriceCents === null
            ? "-"
            : this.formatMoney(line.unitPriceCents)
          : this.formatUnitPriceSnapshot(unitPriceSnapshot, line.pricingModeSnapshot);

      return {
        id: line.id,
        sourceType: visaChange
          ? "visa_change"
          : nonContractSource
            ? "manual_adjustment"
            : "contract_bill_row",
        sourceLabel: visaChange ? "签证/变更项" : nonContractSource ? "手工调整项" : "合同清单项",
        name: line.name,
        unit: line.unit ?? "-",
        quantity: this.formatQuantity(line.quantity),
        unitPrice: nonContractSource ? "-" : legacyUnitPrice,
        taxInclusiveUnitPrice: this.formatUnitPriceValue(unitPrices.inclusive),
        taxExclusiveUnitPrice: this.formatUnitPriceValue(unitPrices.exclusive),
        taxRate: taxRatePercent === null || nonContractSource ? "-" : `${taxRatePercent}%`,
        calculationMode:
          line.calculationMode === "normal_auto" ||
          line.calculationMode === "manual_amount" ||
          line.calculationMode === "visa_change" ||
          line.calculationMode === "manual_adjustment"
            ? line.calculationMode
            : "legacy",
        amount: this.formatMoney(line.amountCents),
        amountCents: moneyCentsToApi(line.amountCents),
        taxInclusiveAmount: this.formatMoney(line.amountCents),
        taxExclusiveAmount:
          nonContractSource || line.taxExclusiveAmountCents == null
            ? "-"
            : this.formatMoney(line.taxExclusiveAmountCents),
        taxAmount:
          nonContractSource || line.taxAmountCents == null
            ? "-"
            : this.formatMoney(line.taxAmountCents),
        taxBreakdownNote: nonContractSource
          ? visaChange
            ? "签证/变更项，不适用合同清单税额拆分"
            : "人工调整，不适用合同单价税额拆分"
          : "-",
        reason: line.reason ?? "-",
        overageReason: line.overageReason ?? "-",
        remark: line.remark ?? "-"
      };
    });
  }

  private taxUnitPrices(
    unitPrice: string | null,
    taxRatePercent: string | null,
    pricingMode: string | null | undefined
  ): { inclusive: string | null; exclusive: string | null } {
    if (unitPrice === null) return { inclusive: null, exclusive: null };
    if (pricingMode === "tax_exclusive") {
      if (taxRatePercent === null) return { inclusive: null, exclusive: unitPrice };
      const inclusive = new Prisma.Decimal(unitPrice)
        .mul(new Prisma.Decimal(taxRatePercent).div(100).add(1))
        .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
        .toFixed(2);
      return { inclusive, exclusive: unitPrice };
    }
    if (taxRatePercent === null) return { inclusive: unitPrice, exclusive: null };
    return {
      inclusive: unitPrice,
      exclusive: deriveTaxExclusiveUnitPrice({
        taxInclusiveUnitPrice: unitPrice,
        taxRatePercent
      })
    };
  }

  private formatUnitPriceValue(value: string | null): string {
    return value === null ? "-" : `¥${formatDecimalYuan(value)}`;
  }

  private formatUnitPriceSnapshot(value: string, pricingMode: string | null | undefined) {
    const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
    if (!match) return value;
    const integer = (match[1] ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const rawFraction = match[2] ?? "";
    const fraction = rawFraction.padEnd(2, "0").replace(/0+$/, (zeros) =>
      rawFraction.length <= 2 ? zeros : ""
    );
    const normalizedFraction = fraction.length < 2 ? fraction.padEnd(2, "0") : fraction;
    const pricingLabel =
      pricingMode === "tax_inclusive"
        ? "含税"
        : pricingMode === "tax_exclusive"
          ? "不含税"
          : "计价口径未标记";
    return `¥${integer}.${normalizedFraction}（${pricingLabel}）`;
  }

  private async settlementArchiveFilesForSettlement(
    settlement: { id: string; governanceVersion?: number | null }
  ): Promise<SettlementDetailReadModel["archiveFiles"]> {
    const client = this.prisma as unknown as {
      settlementArchiveFile?: {
        findMany(args: {
          where: { settlementId: string };
          orderBy: { createdAt: "desc" };
        }): Promise<
          Array<{
            id: string;
            fileId: string;
            uploadedByUserId: string;
            confirmedByUserId: string | null;
            confirmedAt: Date | null;
            status: string;
            createdAt: Date;
          }>
        >;
      };
      fileObject?: {
        findMany(args: { where: { id: { in: string[] } } }): Promise<
          Array<{
            id: string;
            originalName: string;
            mimeType: string;
            sizeBytes: number;
            storageStatus?: string;
          }>
        >;
      };
      user?: {
        findMany(args: { where: { id: { in: string[] } } }): Promise<
          Array<{ id: string; name: string }>
        >;
      };
      settlementDraft?: {
        findFirst(args: { where: { submittedSettlementId: string }; select: { id: true } }): Promise<{
          id: string;
        } | null>;
      };
      settlementSignedDocument?: {
        findMany(args: {
          where: {
            OR: Array<
              | { settlementId: string; purpose: string; status: string }
              | { settlementDraftId: string; purpose: string; status: string }
            >;
          };
          orderBy: Array<{ createdAt: "asc" } | { id: "asc" }>;
        }): Promise<
          Array<{
            id: string;
            purpose: string;
            fileId: string;
            status: string;
            generationStatus: string;
            uploadedByUserId: string | null;
            generatedByUserId: string | null;
            confirmedByUserId: string | null;
            confirmedAt: Date | null;
            createdAt: Date;
          }>
        >;
      };
    };

    if (settlement.governanceVersion === 1) {
      if (!client.settlementDraft || !client.settlementSignedDocument || !client.fileObject) {
        return [];
      }
      const draft = await client.settlementDraft.findFirst({
        where: { submittedSettlementId: settlement.id },
        select: { id: true }
      });
      const parentFilters: Array<
        | { settlementId: string; purpose: string; status: string }
        | { settlementDraftId: string; purpose: string; status: string }
      > = [
        {
          settlementId: settlement.id,
          purpose: "final_internal_signed_copy",
          status: "active"
        }
      ];
      if (draft) {
        parentFilters.unshift({
          settlementDraftId: draft.id,
          purpose: "counterparty_signed_original",
          status: "active"
        });
      }
      const documents = await client.settlementSignedDocument.findMany({
        where: { OR: parentFilters },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      });
      const fileIds = [...new Set(documents.map((document) => document.fileId))];
      const actorIds = [
        ...new Set(
          documents
            .flatMap((document) => [
              document.uploadedByUserId,
              document.generatedByUserId,
              document.confirmedByUserId
            ])
            .filter((id): id is string => Boolean(id))
        )
      ];
      const [files, users] = await Promise.all([
        fileIds.length
          ? client.fileObject.findMany({ where: { id: { in: fileIds } } })
          : Promise.resolve([]),
        client.user && actorIds.length
          ? client.user.findMany({ where: { id: { in: actorIds } } })
          : Promise.resolve([])
      ]);
      const fileById = new Map(files.map((file) => [file.id, file]));
      const userById = new Map(users.map((user) => [user.id, user]));
      return documents.flatMap((document) => {
        const file = fileById.get(document.fileId);
        if (!file) return [];
        const purposeKey = document.purpose as
          | "counterparty_signed_original"
          | "final_internal_signed_copy";
        const generationStatus = document.generationStatus as
          | "not_applicable"
          | "pending"
          | "generating"
          | "completed"
          | "failed";
        const storageAvailable =
          file.storageStatus === undefined || file.storageStatus === "active";
        const generationComplete = ["not_applicable", "completed"].includes(
          document.generationStatus
        );
        const canDownload =
          document.status === "active" && storageAvailable && generationComplete;
        const actorId = document.uploadedByUserId ?? document.generatedByUserId;
        return [{
          recordId: document.id,
          fileId: file.id,
          fileName: file.originalName,
          purpose:
            purposeKey === "counterparty_signed_original"
              ? "乙方签章原件"
              : "我方审批签名合成件",
          purposeKey,
          generationStatus,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          status: document.status,
          statusLabel: canDownload
            ? "证据已冻结"
            : storageAvailable
              ? "文件生成中"
              : "文件暂不可用",
          uploadedByName: actorId
            ? userById.get(actorId)?.name ?? "经办人未读取"
            : "系统生成",
          uploadedAt: document.createdAt.toISOString(),
          confirmedByName: document.confirmedByUserId
            ? userById.get(document.confirmedByUserId)?.name ?? "确认人未读取"
            : null,
          confirmedAt: document.confirmedAt?.toISOString() ?? null,
          canDownload,
          disabledReason: canDownload
            ? null
            : storageAvailable
              ? "文件完成生成后开放下载"
              : "文件当前不可用，请联系管理员处理",
          downloadability: canDownload
            ? "available"
            : storageAvailable
              ? "pending_generation"
              : "unavailable"
        }];
      });
    }

    if (!client.settlementArchiveFile || !client.fileObject) {
      return [];
    }

    const archiveFiles = await client.settlementArchiveFile.findMany({
      where: { settlementId: settlement.id },
      orderBy: { createdAt: "desc" }
    });
    const fileIds = Array.from(new Set(archiveFiles.map((file) => file.fileId)));
    if (!fileIds.length) {
      return [];
    }

    const userIds = Array.from(
      new Set(
        archiveFiles
          .flatMap((file) => [file.uploadedByUserId, file.confirmedByUserId])
          .filter((id): id is string => Boolean(id))
      )
    );
    const [files, users] = await Promise.all([
      client.fileObject.findMany({ where: { id: { in: fileIds } } }),
      client.user && userIds.length
        ? client.user.findMany({ where: { id: { in: userIds } } })
        : Promise.resolve([])
    ]);
    const fileById = new Map(files.map((file) => [file.id, file]));
    const userById = new Map(users.map((user) => [user.id, user]));

    return archiveFiles.flatMap((archiveFile) => {
      const file = fileById.get(archiveFile.fileId);
      if (!file) {
        return [];
      }
      const canDownload =
        (archiveFile.status === "confirmed" || Boolean(archiveFile.confirmedAt)) &&
        (file.storageStatus === undefined || file.storageStatus === "active");

      return [
        {
          recordId: archiveFile.id,
          fileId: file.id,
          fileName: file.originalName,
          purpose: "结算签章归档件",
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          status: archiveFile.status,
          statusLabel: this.archiveFileStatusLabel(archiveFile.status),
          uploadedByName: userById.get(archiveFile.uploadedByUserId)?.name ?? "上传人未读取",
          uploadedAt: archiveFile.createdAt.toISOString(),
          confirmedByName: archiveFile.confirmedByUserId
            ? userById.get(archiveFile.confirmedByUserId)?.name ?? "确认人未读取"
            : null,
          confirmedAt: archiveFile.confirmedAt?.toISOString() ?? null,
          canDownload,
          disabledReason: canDownload ? null : "归档确认后开放下载"
        }
      ];
    });
  }

  private async paymentActivityForSettlement(settlementId: string): Promise<{
    requestedAmountCents: bigint;
    paidAmountCents: bigint;
    activeRequestCount: number;
    activeRequests: Array<{
      id: string;
      status: string;
      paymentTermsStageId?: string | null;
      requestedAmountCents: bigint;
      approvedAmountCents?: bigint | null;
      paidAmountCents: bigint;
      remainingWithdrawnCents?: bigint | null;
    }>;
  }> {
    const client = this.prisma as unknown as {
      paymentRequest?: {
        findMany(args: {
          where: { settlementId: string };
          select: {
            id: true;
            status: true;
            paymentTermsStageId: true;
            requestedAmountCents: true;
            approvedAmountCents: true;
            paidAmountCents: true;
            remainingWithdrawnCents: true;
          };
        }): Promise<
          Array<{
            id: string;
            status: string;
            paymentTermsStageId?: string | null;
            requestedAmountCents: bigint;
            approvedAmountCents?: bigint | null;
            paidAmountCents: bigint;
            remainingWithdrawnCents?: bigint | null;
          }>
        >;
      };
      paymentExecution?: {
        findMany(args: {
          where: { paymentRequestId: { in: string[] } };
          select: { id: true; paymentRequestId: true; amountCents: true };
        }): Promise<Array<{ id?: string; paymentRequestId?: string | null; amountCents: bigint }>>;
      };
      paymentExecutionRefund?: {
        findMany(args: {
          where: { paymentExecutionId: { in: string[] }; executionType: string };
          select: { paymentExecutionId: true; amountCents: true };
        }): Promise<Array<{ paymentExecutionId: string | null; amountCents: bigint }>>;
      };
      paymentExecutionCorrection?: {
        findMany(args: {
          where: { paymentExecutionId: { in: string[] }; status: string };
          select: { paymentExecutionId: true; amountDeltaCents: true };
        }): Promise<Array<{ paymentExecutionId: string; amountDeltaCents: bigint }>>;
      };
    };

    const proxyPaidAmountCents = (
      await this.proxyPaidBySettlementIds(client, [settlementId])
    ).get(settlementId) ?? 0n;

    if (!client.paymentRequest?.findMany) {
      return {
        requestedAmountCents: proxyPaidAmountCents,
        paidAmountCents: proxyPaidAmountCents,
        activeRequestCount: 0,
        activeRequests: []
      };
    }

    const requests = await client.paymentRequest.findMany({
      where: { settlementId },
      select: {
        id: true,
        status: true,
        paymentTermsStageId: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true,
        remainingWithdrawnCents: true
      }
    });
    const activeRequests = requests.filter(
      (request) => !INACTIVE_PAYMENT_REQUEST_STATUSES.has(request.status)
    );
    if (!activeRequests.length) {
      return {
        requestedAmountCents: proxyPaidAmountCents,
        paidAmountCents: proxyPaidAmountCents,
        activeRequestCount: 0,
        activeRequests: []
      };
    }

    const { actualPaidAmountCents, netPaidByRequestId } = await this.resolveNetPaidForRequests(
      client,
      activeRequests
    );
    const capacityRequests = activeRequests.map((request) => ({
      status: request.status,
      requestedAmountCents: dbMoneyToBigInt(request.requestedAmountCents, "付款申请金额"),
      approvedAmountCents:
        request.approvedAmountCents != null
          ? dbMoneyToBigInt(request.approvedAmountCents, "批准金额")
          : null,
      paidAmountCents:
        netPaidByRequestId.get(request.id) ??
        dbMoneyToBigInt(request.paidAmountCents ?? 0n, "付款实付金额"),
      remainingWithdrawnCents:
        request.remainingWithdrawnCents != null
          ? dbMoneyToBigInt(request.remainingWithdrawnCents, "撤回余款金额")
          : null
    }));
    const capacity = calculateSettlementPaymentCapacityBigInt({
      payableAmountCents: 0n,
      actualPaidAmountCents,
      proxyPaidAmountCents,
      paymentRequests: capacityRequests
    });
    return {
      requestedAmountCents: capacity.occupiedCents,
      paidAmountCents: actualPaidAmountCents + proxyPaidAmountCents,
      activeRequestCount: activeRequests.length,
      activeRequests
    };
  }

  private async proxyPaidBySettlementIds(
    client: unknown,
    settlementIds: readonly string[]
  ): Promise<Map<string, bigint>> {
    const result = new Map<string, bigint>();
    const uniqueIds = [...new Set(settlementIds.filter(Boolean))];
    if (!uniqueIds.length) return result;
    const tx = client as {
      projectProxyPayment?: {
        findMany?: (args: {
          where: { voidedAt: null; settlementId: { in: string[] } };
          select: { settlementId: true; amountCents: true };
        }) => Promise<Array<{ settlementId: string | null; amountCents: bigint }>>;
      };
    };
    const sourceRefs = uniqueIds.map((id) => `settlement:${id}`);
    const [projectProxies, contractProxies] = await Promise.all([
      typeof tx.projectProxyPayment?.findMany === "function"
        ? tx.projectProxyPayment.findMany({
            where: { voidedAt: null, settlementId: { in: uniqueIds } },
            select: { settlementId: true, amountCents: true }
          })
        : Promise.resolve([]),
      loadContractProxyExecutionsForSourceRefs(
        client as Prisma.TransactionClient,
        sourceRefs,
        { includePending: false, unlinkedOnly: true }
      )
    ]);
    for (const row of projectProxies) {
      if (!row.settlementId) continue;
      result.set(
        row.settlementId,
        (result.get(row.settlementId) ?? 0n) + dbMoneyToBigInt(row.amountCents, "项目代付金额")
      );
    }
    if (contractProxies.length) {
      for (const sid of uniqueIds) {
        const ref = `settlement:${sid}`;
        let net = 0n;
        for (const row of contractProxies) {
          const allocated = allocatedProxyAmount(row, ref);
          if (allocated <= 0n) continue;
          net += row.entryKind === "refund" ? -allocated : allocated;
        }
        if (net !== 0n) {
          const next = (result.get(sid) ?? 0n) + net;
          result.set(sid, next > 0n ? next : 0n);
        }
      }
    }
    return result;
  }

  private async resolveNetPaidForRequests(
    client: {
      paymentExecution?: {
        findMany(args: {
          where: { paymentRequestId: { in: string[] } };
          select: { id: true; paymentRequestId: true; amountCents: true };
        }): Promise<Array<{ id?: string; paymentRequestId?: string | null; amountCents: bigint }>>;
      };
      paymentExecutionRefund?: {
        findMany(args: {
          where: { paymentExecutionId: { in: string[] }; executionType: string };
          select: { paymentExecutionId: true; amountCents: true };
        }): Promise<Array<{ paymentExecutionId: string | null; amountCents: bigint }>>;
      };
      paymentExecutionCorrection?: {
        findMany(args: {
          where: { paymentExecutionId: { in: string[] }; status: string };
          select: { paymentExecutionId: true; amountDeltaCents: true };
        }): Promise<Array<{ paymentExecutionId: string; amountDeltaCents: bigint }>>;
      };
    },
    activeRequests: ReadonlyArray<{ id?: string; paidAmountCents?: bigint | null }>
  ): Promise<{
    actualPaidAmountCents: bigint;
    netPaidByRequestId: Map<string, bigint>;
  }> {
    const netPaidByRequestId = new Map<string, bigint>();
    const requestIds = activeRequests
      .map((request) => request.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);

    if (!client.paymentExecution?.findMany || !requestIds.length) {
      let totalPaid = 0n;
      for (const request of activeRequests) {
        const paid = dbMoneyToBigInt(request.paidAmountCents ?? 0n, "付款实付金额");
        const clamped = paid > 0n ? paid : 0n;
        totalPaid += clamped;
        if (request.id) {
          netPaidByRequestId.set(request.id, clamped);
        }
      }
      return { actualPaidAmountCents: totalPaid, netPaidByRequestId };
    }

    const executions = await client.paymentExecution.findMany({
      where: { paymentRequestId: { in: requestIds } },
      select: { id: true, paymentRequestId: true, amountCents: true }
    });
    const executionIds = executions
      .map((execution) => execution.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    const [refunds, corrections] = await Promise.all([
      executionIds.length && typeof client.paymentExecutionRefund?.findMany === "function"
        ? client.paymentExecutionRefund.findMany({
            where: { paymentExecutionId: { in: executionIds }, executionType: "payment_execution" },
            select: { paymentExecutionId: true, amountCents: true }
          })
        : Promise.resolve([]),
      executionIds.length && typeof client.paymentExecutionCorrection?.findMany === "function"
        ? client.paymentExecutionCorrection.findMany({
            where: { paymentExecutionId: { in: executionIds }, status: "confirmed" },
            select: { paymentExecutionId: true, amountDeltaCents: true }
          })
        : Promise.resolve([])
    ]);
    const refundByExecutionId = new Map<string, bigint>();
    for (const refund of refunds) {
      if (!refund.paymentExecutionId) continue;
      refundByExecutionId.set(
        refund.paymentExecutionId,
        (refundByExecutionId.get(refund.paymentExecutionId) ?? 0n) +
          dbMoneyToBigInt(refund.amountCents, "付款退款金额")
      );
    }
    const correctionDeltaByExecutionId = new Map<string, bigint>();
    for (const correction of corrections) {
      correctionDeltaByExecutionId.set(
        correction.paymentExecutionId,
        (correctionDeltaByExecutionId.get(correction.paymentExecutionId) ?? 0n) +
          dbMoneyToBigInt(correction.amountDeltaCents, "付款更正差额")
      );
    }

    const hasExplicitRequestAttribution =
      executions.length > 0 && executions.every((execution) => typeof execution.paymentRequestId === "string" && execution.paymentRequestId.length > 0);

    if (executions.length > 0 && !hasExplicitRequestAttribution) {
      // 兼容单结算精简单测桩（未返回 execution.paymentRequestId）：直接按实付净额归集。
      const netExecutionAmounts = executions.map((execution) => {
        const raw = dbMoneyToBigInt(execution.amountCents, "付款实付金额");
        const delta = execution.id ? (correctionDeltaByExecutionId.get(execution.id) ?? 0n) : 0n;
        const refund = execution.id ? (refundByExecutionId.get(execution.id) ?? 0n) : 0n;
        const net = raw + delta - refund;
        return net > 0n ? net : 0n;
      });
      const totalExecutionPaid = sumDbMoneyToBigInt(netExecutionAmounts, "付款实付金额");
      if (activeRequests.length === 1 && activeRequests[0]?.id) {
        netPaidByRequestId.set(activeRequests[0].id, totalExecutionPaid);
      } else {
        for (const request of activeRequests) {
          if (request.id) {
            const paid = dbMoneyToBigInt(request.paidAmountCents ?? 0n, "付款实付金额");
            netPaidByRequestId.set(request.id, paid > 0n ? paid : 0n);
          }
        }
      }
      return { actualPaidAmountCents: totalExecutionPaid, netPaidByRequestId };
    }

    const requestIdsWithExecutions = new Set<string>();
    for (const execution of executions) {
      const requestId = execution.paymentRequestId;
      if (!requestId) continue;
      requestIdsWithExecutions.add(requestId);
      const raw = dbMoneyToBigInt(execution.amountCents, "付款实付金额");
      const delta = execution.id ? (correctionDeltaByExecutionId.get(execution.id) ?? 0n) : 0n;
      const refund = execution.id ? (refundByExecutionId.get(execution.id) ?? 0n) : 0n;
      const net = raw + delta - refund;
      const clamped = net > 0n ? net : 0n;
      netPaidByRequestId.set(requestId, (netPaidByRequestId.get(requestId) ?? 0n) + clamped);
    }

    let totalPaid = 0n;
    for (const request of activeRequests) {
      if (request.id && requestIdsWithExecutions.has(request.id)) {
        totalPaid += netPaidByRequestId.get(request.id) ?? 0n;
      } else {
        const fallbackPaid = dbMoneyToBigInt(request.paidAmountCents ?? 0n, "付款实付金额");
        const clamped = fallbackPaid > 0n ? fallbackPaid : 0n;
        totalPaid += clamped;
        if (request.id) {
          netPaidByRequestId.set(request.id, clamped);
        }
      }
    }
    return { actualPaidAmountCents: totalPaid, netPaidByRequestId };
  }

  private async requestedAmountBySettlementIds(
    settlementIds: readonly string[]
  ): Promise<Map<string, bigint>> {
    const result = new Map<string, bigint>();
    if (!settlementIds.length) return result;
    const client = this.prisma as unknown as {
      paymentRequest?: {
        findMany(args: {
          where: { settlementId: { in: string[] } };
          select: {
            id: true;
            settlementId: true;
            status: true;
            requestedAmountCents: true;
            approvedAmountCents: true;
            paidAmountCents: true;
            remainingWithdrawnCents: true;
          };
        }): Promise<
          Array<{
            id?: string;
            settlementId?: string | null;
            status: string;
            requestedAmountCents: bigint;
            approvedAmountCents?: bigint | null;
            paidAmountCents?: bigint | null;
            remainingWithdrawnCents?: bigint | null;
          }>
        >;
      };
      paymentExecution?: {
        findMany(args: {
          where: { paymentRequestId: { in: string[] } };
          select: { id: true; paymentRequestId: true; amountCents: true };
        }): Promise<Array<{ id?: string; paymentRequestId?: string | null; amountCents: bigint }>>;
      };
      paymentExecutionRefund?: {
        findMany(args: {
          where: { paymentExecutionId: { in: string[] }; executionType: string };
          select: { paymentExecutionId: true; amountCents: true };
        }): Promise<Array<{ paymentExecutionId: string | null; amountCents: bigint }>>;
      };
      paymentExecutionCorrection?: {
        findMany(args: {
          where: { paymentExecutionId: { in: string[] }; status: string };
          select: { paymentExecutionId: true; amountDeltaCents: true };
        }): Promise<Array<{ paymentExecutionId: string; amountDeltaCents: bigint }>>;
      };
    };
    const proxyBySettlementId = await this.proxyPaidBySettlementIds(client, settlementIds);
    if (typeof client.paymentRequest?.findMany !== "function") {
      for (const [sid, proxyPaid] of proxyBySettlementId) {
        if (proxyPaid > 0n) result.set(sid, proxyPaid);
      }
      return result;
    }
    const rows = await client.paymentRequest.findMany({
      where: { settlementId: { in: [...settlementIds] } },
      select: {
        id: true,
        settlementId: true,
        status: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true,
        remainingWithdrawnCents: true
      }
    });
    const activeRows = rows.filter(
      (row) => Boolean(row?.settlementId) && !INACTIVE_PAYMENT_REQUEST_STATUSES.has(row.status)
    );
    if (!activeRows.length) {
      for (const [sid, proxyPaid] of proxyBySettlementId) {
        if (proxyPaid > 0n) result.set(sid, proxyPaid);
      }
      return result;
    }

    const { netPaidByRequestId } = await this.resolveNetPaidForRequests(client, activeRows);
    const bySettlement = new Map<string, typeof activeRows>();
    for (const row of activeRows) {
      const sid = row.settlementId!;
      const list = bySettlement.get(sid);
      if (list) list.push(row);
      else bySettlement.set(sid, [row]);
    }
    for (const [sid, proxyPaid] of proxyBySettlementId) {
      if (!bySettlement.has(sid) && proxyPaid > 0n) {
        result.set(sid, proxyPaid);
      }
    }
    for (const [sid, group] of bySettlement) {
      let actualPaidAmountCents = 0n;
      const capacityRequests = group.map((row) => {
        const netPaid =
          row.id && netPaidByRequestId.has(row.id)
            ? netPaidByRequestId.get(row.id)!
            : dbMoneyToBigInt(row.paidAmountCents ?? 0n, "付款实付金额");
        const clampedPaid = netPaid > 0n ? netPaid : 0n;
        actualPaidAmountCents += clampedPaid;
        return {
          status: row.status,
          requestedAmountCents: dbMoneyToBigInt(row.requestedAmountCents, "付款申请金额"),
          approvedAmountCents:
            row.approvedAmountCents != null
              ? dbMoneyToBigInt(row.approvedAmountCents, "批准金额")
              : null,
          paidAmountCents: clampedPaid,
          remainingWithdrawnCents:
            row.remainingWithdrawnCents != null
              ? dbMoneyToBigInt(row.remainingWithdrawnCents, "撤回余款金额")
              : null
        };
      });
      const capacity = calculateSettlementPaymentCapacityBigInt({
        payableAmountCents: 0n,
        actualPaidAmountCents,
        proxyPaidAmountCents: proxyBySettlementId.get(sid) ?? 0n,
        paymentRequests: capacityRequests
      });
      result.set(sid, capacity.occupiedCents);
    }
    return result;
  }

  private payableBalanceState(
    settlement: { status: string; payableAmountCents?: bigint | null },
    requestedAmountCents?: bigint
  ): "available" | "exhausted" | "non_payable_negative" | "non_payable_zero" {
    if (!["effective", "partially_paid"].includes(settlement.status)) {
      return "available";
    }
    if (settlement.payableAmountCents == null) {
      return "available";
    }
    const payable = dbMoneyToBigInt(settlement.payableAmountCents, "本期可付金额");
    if (payable < 0n) {
      return "non_payable_negative";
    }
    if (payable === 0n) {
      return "non_payable_zero";
    }
    const requested = requestedAmountCents ?? 0n;
    return payable - requested > 0n ? "available" : "exhausted";
  }

  async listRecent(
    rawLimit?: string | number,
    visibleProjectIds?: string[],
    internalOptions?: { unbounded?: boolean; actorUserId?: string }
  ) {
    const take = internalOptions?.unbounded ? undefined : this.limit(rawLimit);
    const allSettlements = await this.prisma.settlement.findMany({
      ...(visibleProjectIds ? { where: { projectId: { in: visibleProjectIds } } } : {}),
      ...(take === undefined ? {} : { take }),
      orderBy: { createdAt: "desc" }
    });
    const settlements = await this.filterReadableSettlements(allSettlements, internalOptions?.actorUserId);
    const contractIds = [...new Set(settlements.map((settlement) => settlement.contractId))];
    const termsIds = [...new Set(settlements.map((settlement) => settlement.paymentTermsVersionId))];
    const projectIds = [...new Set(settlements.map((settlement) => settlement.projectId))];
    const preparerIds = [
      ...new Set(
        settlements
          .map((settlement) => settlement.preparedByUserId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const contractVersionIds = [
      ...new Set(
        settlements
          .map((settlement) => settlement.contractVersionId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const [contracts, contractVersions, terms, projects, preparers, requestedBySettlementId] = await Promise.all([
      contractIds.length
        ? this.prisma.contract.findMany({ where: { id: { in: contractIds } } })
        : Promise.resolve([]),
      contractVersionIds.length && typeof this.prisma.contractVersion?.findMany === "function"
        ? this.prisma.contractVersion.findMany({
            where: { id: { in: contractVersionIds } },
            select: {
              id: true,
              signingSubjectType: true,
              companyEntityNameSnapshot: true,
              affiliateNameSnapshot: true
            }
          })
        : Promise.resolve([]),
      termsIds.length
        ? this.prisma.paymentTermsVersion.findMany({ where: { id: { in: termsIds } } })
        : Promise.resolve([]),
      projectIds.length
        ? this.prisma.project.findMany({ where: { id: { in: projectIds } } })
        : Promise.resolve([]),
      preparerIds.length && typeof this.prisma.user?.findMany === "function"
        ? this.prisma.user.findMany({ where: { id: { in: preparerIds } }, select: { id: true, name: true } })
        : Promise.resolve([]),
      this.requestedAmountBySettlementIds(settlements.map((s) => s.id))
    ]);
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    const versionById = new Map(contractVersions.map((version) => [version.id, version]));
    const classificationByVersion = await contractClassifications(this.prisma, settlements.map((s) => s.contractVersionId));
    const termsById = new Map(terms.map((term) => [term.id, term]));
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const userNameById = new Map(preparers.map((user) => [user.id, user.name]));

    const rows = settlements.map((settlement) => {
      const contract = contractById.get(settlement.contractId);
      const termsVersion = termsById.get(settlement.paymentTermsVersionId);
      const payableState = this.payableBalanceState(
        settlement,
        requestedBySettlementId.get(settlement.id)
      );
      return this.settlementLedgerRow(
        settlement,
        contract,
        termsVersion,
        projectById.get(settlement.projectId),
        {
          contractRelationshipLabel: classificationByVersion.get(settlement.contractVersionId) ?? "待确认分类",
          settlementId: settlement.id,
          projectId: settlement.projectId,
          status: settlement.status
        },
        settlement.preparedByUserId ? userNameById.get(settlement.preparedByUserId) ?? null : null,
        payableState,
        versionById.get(settlement.contractVersionId)
      );
    });
    await this.attachPendingHandlersToRows(rows, internalOptions?.actorUserId);

    return {
      rows,
      summary: {
        total: rows.length,
        inApproval: settlements.filter((settlement) => isSettlementInApprovalStatus(settlement.status)).length,
        pendingArchive: settlements.filter((settlement) =>
          [
            "approved_pending_archive",
            "pending_generation",
            "archive_pending",
            "pending_archive_confirm"
          ].includes(settlement.status)
        ).length,
        effective: settlements.filter((settlement) =>
          ["effective", "partially_paid", "paid"].includes(settlement.status)
        ).length,
        payable: settlements.filter((settlement) =>
          ["effective", "partially_paid"].includes(settlement.status)
        ).length
      }
    };
  }

  async workbenchLedger(
    view: SettlementWorkbenchView,
    rawPage: string | number | undefined,
    rawPageSize: string | number | undefined,
    visibleProjectIds: string[],
    actorUserId: string,
    rawFilters?: SettlementWorkbenchQueryInput,
    internalOptions?: { unpaged?: boolean }
  ): Promise<SettlementWorkbenchLedgerPage<Record<string, unknown>>> {
    const filters = normalizeSettlementWorkbenchQuery(rawFilters);
    const page = this.page(rawPage);
    const pageSize = this.pageSize(rawPageSize);
    const [allSettlements, drafts, projects, pendingWorkItems] = await Promise.all([
      this.prisma.settlement.findMany({
        where: { projectId: { in: visibleProjectIds } },
        orderBy: { createdAt: "desc" }
      }),
      this.prisma.settlementDraft.findMany({
        where: { projectId: { in: visibleProjectIds }, ownerUserId: actorUserId },
        orderBy: { createdAt: "desc" }
      }),
      visibleProjectIds.length
        ? this.prisma.project.findMany({ where: { id: { in: visibleProjectIds } } })
        : Promise.resolve([]),
      this.me?.getSettlementPendingWorkItems(actorUserId) ?? Promise.resolve([])
    ]);
    const settlements = await this.filterReadableSettlements(allSettlements, actorUserId);
    const contractIds = [...new Set([
      ...settlements.map((item) => item.contractId),
      ...drafts.map((item) => item.contractId)
    ])];
    const termsIds = [...new Set(settlements.map((item) => item.paymentTermsVersionId))];
    const preparerIds = [
      ...new Set([
        ...settlements.map((item) => item.preparedByUserId),
        ...drafts.map((item) => item.ownerUserId)
      ].filter((id): id is string => typeof id === "string" && id.length > 0))
    ];
    const contractVersionIds = [
      ...new Set(
        settlements
          .map((item) => item.contractVersionId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    ];
    const [contracts, contractVersions, terms, draftLifecycles, preparers] = await Promise.all([
      contractIds.length ? this.prisma.contract.findMany({ where: { id: { in: contractIds } } }) : [],
      contractVersionIds.length && typeof this.prisma.contractVersion?.findMany === "function"
        ? this.prisma.contractVersion.findMany({
            where: { id: { in: contractVersionIds } },
            select: {
              id: true,
              signingSubjectType: true,
              companyEntityNameSnapshot: true,
              affiliateNameSnapshot: true
            }
          })
        : Promise.resolve([]),
      termsIds.length ? this.prisma.paymentTermsVersion.findMany({ where: { id: { in: termsIds } } }) : [],
      loadSettlementDraftLifecycles(this.prisma, drafts),
      preparerIds.length && typeof this.prisma.user?.findMany === "function"
        ? this.prisma.user.findMany({ where: { id: { in: preparerIds } }, select: { id: true, name: true } })
        : Promise.resolve([])
    ]);
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    const versionById = new Map(contractVersions.map((version) => [version.id, version]));
    const classificationByVersion = await contractClassifications(this.prisma, settlements.map((s) => s.contractVersionId));
    const termsById = new Map(terms.map((term) => [term.id, term]));
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const userNameById = new Map(preparers.map((user) => [user.id, user.name]));
    const pendingSettlementIds = new Set(
      pendingWorkItems
        .map((item) => item.businessId)
        .filter((businessId): businessId is string => Boolean(businessId))
    );
    const selectedSettlements = settlements.filter((settlement) =>
      this.matchesWorkbenchView(view, settlement, pendingSettlementIds)
    );
    const visibleDrafts = drafts.filter((draft) =>
      draftLifecycles.get(draft.id)?.lifecycleKind !== "formal_record"
    );
    const selectedDrafts = visibleDrafts.filter((draft) =>
      (view === "my_drafts" && draft.status === "draft") || view === "all"
    );
    const sortMetaByRow = new WeakMap<
      Record<string, unknown>,
      { createdAtMs: number; updatedAtMs: number; amountCents: bigint | null; code: string }
    >();
    const requestedBySettlementId = await this.requestedAmountBySettlementIds(
      settlements.map((s) => s.id)
    );
    const buildFormalRow = (settlement: (typeof settlements)[number]) => {
      const payableState = this.payableBalanceState(
        settlement,
        requestedBySettlementId.get(settlement.id)
      );
      const row = this.settlementLedgerRow(
        settlement,
        contractById.get(settlement.contractId),
        termsById.get(settlement.paymentTermsVersionId),
        projectById.get(settlement.projectId),
        {
          contractRelationshipLabel: classificationByVersion.get(settlement.contractVersionId) ?? "待确认分类",
          settlementId: settlement.id,
          projectId: settlement.projectId,
          status: settlement.status,
          lifecycleKind: "formal_record",
          lifecycleUpdatedAt: settlement.updatedAt.toISOString()
        },
        settlement.preparedByUserId ? userNameById.get(settlement.preparedByUserId) ?? null : null,
        payableState,
        versionById.get(settlement.contractVersionId)
      );
      sortMetaByRow.set(row, {
        createdAtMs: (settlement.createdAt ?? settlement.updatedAt).getTime(),
        updatedAtMs: settlement.updatedAt.getTime(),
        amountCents: dbMoneyToBigInt(settlement.amountCents, "结算金额"),
        code: settlement.code
      });
      return row;
    };
    const buildDraftRow = (draft: (typeof visibleDrafts)[number]) => {
      const contract = contractById.get(draft.contractId);
      const row: Record<string, unknown> = {
        id: draft.id,
        projectId: draft.projectId,
        status: draft.status,
        settlementNo: draft.code,
        contractNo: contract?.code ??
          contract?.temporaryCode ?? draft.contractId,
        contractName: contract?.name ?? "-",
        signingParty: contract?.companyEntityName?.trim() || "-",
        counterparty: contract?.counterparty ?? "-",
        initiatorName: userNameById.get(draft.ownerUserId) ?? "本人",
        project: projectById.get(draft.projectId)?.name ?? draft.projectId,
        period: draft.periodLabel,
        amount: "-",
        paymentTermsVersion: "-",
        currentNode: draft.status === "abandoned" ? "已放弃" : "填写结算草稿",
        nodeTone: draft.status === "abandoned" ? "default" : "warning",
        ownerDepartment: "合同部",
        pendingOwner: "本人",
        stalledFor: this.stalledFor(draft.updatedAt),
        returnReason: draft.abandonReason ?? "-",
        nextAction: "查看历史",
        createdAt: (draft.createdAt ?? draft.updatedAt).toISOString(),
        updatedAt: this.date(draft.updatedAt),
        lifecycleKind:
          draftLifecycles.get(draft.id)?.lifecycleKind ?? "pristine_draft",
        revision: draft.revision,
        lifecycleUpdatedAt: draft.updatedAt.toISOString(),
        abandonedAt: draft.abandonedAt?.toISOString() ?? null,
        abandonReason: draft.abandonReason ?? null,
        copyAvailable: false
      };
      sortMetaByRow.set(row, {
        createdAtMs: (draft.createdAt ?? draft.updatedAt).getTime(),
        updatedAtMs: draft.updatedAt.getTime(),
        amountCents: null,
        code: draft.code
      });
      return row;
    };
    const formalRowById = new Map<string, Record<string, unknown>>();
    const allFormalRows = settlements.map((settlement) => {
      const row = buildFormalRow(settlement);
      formalRowById.set(settlement.id, row);
      return row;
    });
    const draftRowById = new Map<string, Record<string, unknown>>();
    const allDraftRows = visibleDrafts.map((draft) => {
      const row = buildDraftRow(draft);
      draftRowById.set(draft.id, row);
      return row;
    });
    const formalRows = selectedSettlements
      .map((settlement) => formalRowById.get(settlement.id))
      .filter((row): row is Record<string, unknown> => Boolean(row));
    const draftRows = selectedDrafts
      .map((draft) => draftRowById.get(draft.id))
      .filter((row): row is Record<string, unknown> => Boolean(row));
    const sortField = filters.sortField ?? "createdAt";
    const sortDirection = filters.sortField ? (filters.sortDirection ?? "desc") : "desc";
    const factor = sortDirection === "asc" ? 1 : -1;
    const sortedRows = [...formalRows, ...draftRows].sort((a, b) => {
      const ma = sortMetaByRow.get(a);
      const mb = sortMetaByRow.get(b);
      if (sortField === "updatedAt") {
        return ((ma?.updatedAtMs ?? 0) - (mb?.updatedAtMs ?? 0)) * factor ||
          (mb?.createdAtMs ?? 0) - (ma?.createdAtMs ?? 0);
      }
      if (sortField === "settlementAmount") {
        const av = ma?.amountCents ?? null;
        const bv = mb?.amountCents ?? null;
        if (av === null && bv === null) return (mb?.createdAtMs ?? 0) - (ma?.createdAtMs ?? 0);
        if (av === null) return 1;
        if (bv === null) return -1;
        return (av > bv ? 1 : av < bv ? -1 : 0) * factor ||
          (mb?.createdAtMs ?? 0) - (ma?.createdAtMs ?? 0);
      }
      if (sortField === "code") {
        return (ma?.code ?? "").localeCompare(mb?.code ?? "", "zh-CN") * factor ||
          (mb?.createdAtMs ?? 0) - (ma?.createdAtMs ?? 0);
      }
      return ((ma?.createdAtMs ?? 0) - (mb?.createdAtMs ?? 0)) * factor ||
        (mb?.updatedAtMs ?? 0) - (ma?.updatedAtMs ?? 0);
    });
    const rows = this.filterWorkbenchRows(sortedRows, filters);
    const count = (targetView: SettlementWorkbenchView) =>
      settlements.filter((settlement) =>
        this.matchesWorkbenchView(targetView, settlement, pendingSettlementIds)
      ).length + visibleDrafts.filter((draft) =>
        (targetView === "my_drafts" && draft.status === "draft") || targetView === "all"
      ).length;
    const filteredFormalIdSet = new Set(
      this.filterWorkbenchRows(allFormalRows, filters)
        .map((row) => (typeof row.settlementId === "string" ? row.settlementId : null))
        .filter((id): id is string => Boolean(id))
    );
    const filteredDraftIdSet = new Set(
      this.filterWorkbenchRows(allDraftRows, filters)
        .map((row) => (typeof row.id === "string" ? row.id : null))
        .filter((id): id is string => Boolean(id))
    );
    const filteredCount = (targetView: SettlementWorkbenchView) =>
      settlements.filter((settlement) =>
        filteredFormalIdSet.has(settlement.id) &&
        this.matchesWorkbenchView(targetView, settlement, pendingSettlementIds)
      ).length + visibleDrafts.filter((draft) =>
        filteredDraftIdSet.has(draft.id) &&
        ((targetView === "my_drafts" && draft.status === "draft") || targetView === "all")
      ).length;
    const isUnpaged = internalOptions?.unpaged === true;
    const pageRows = isUnpaged ? rows : rows.slice((page - 1) * pageSize, page * pageSize);
    await this.attachPendingHandlersToRows(pageRows, actorUserId);
    const summary = {
      pending_action: count("pending_action"),
      my_drafts: count("my_drafts"),
      in_approval: count("in_approval"),
      pending_archive: count("pending_archive"),
      effective: count("effective"),
      all: count("all")
    };
    const filteredSummary = {
      pending_action: filteredCount("pending_action"),
      my_drafts: filteredCount("my_drafts"),
      in_approval: filteredCount("in_approval"),
      pending_archive: filteredCount("pending_archive"),
      effective: filteredCount("effective"),
      all: filteredCount("all")
    };
    return {
      rows: pageRows,
      meta: isUnpaged
        ? { page: 1, pageSize: rows.length, total: rows.length, totalPages: rows.length ? 1 : 0 }
        : { page, pageSize, total: rows.length, totalPages: Math.ceil(rows.length / pageSize) },
      summary,
      filteredSummary
    };
  }

  private async attachPendingHandlersToRows(
    rows: Array<Record<string, unknown>>,
    actorUserId?: string
  ): Promise<void> {
    if (!rows.length) return;
    const pendingApprovalIds: string[] = [];
    const projectIdBySettlementId = new Map<string, string | null>();
    const roleRequests: Array<{
      key: string;
      roleKeys: readonly RoleKey[];
      projectId?: string | null;
      scope?: "global" | "project" | "any";
    }> = [];

    for (const row of rows) {
      const settlementId =
        typeof row.settlementId === "string" ? row.settlementId : null;
      const status = typeof row.status === "string" ? row.status : "";
      const projectId = typeof row.projectId === "string" ? row.projectId : null;
      if (settlementId && isSettlementInApprovalStatus(status)) {
        pendingApprovalIds.push(settlementId);
        projectIdBySettlementId.set(settlementId, projectId);
      } else if (settlementId) {
        if (status === "pending_archive_confirm" || status === "archive_pending") {
          roleRequests.push({
            key: settlementId,
            roleKeys: ["contract_director"],
            projectId,
            scope: "any"
          });
        } else if (status === "approved_pending_archive") {
          roleRequests.push({
            key: settlementId,
            roleKeys: ["contract_staff", "contract_director"],
            projectId,
            scope: "any"
          });
        }
      }
    }

    const [activeApprovals, roleHolders] = await Promise.all([
      loadActiveApprovalSummaries(this.prisma, "settlement", pendingApprovalIds, {
        projectIdByBusinessId: projectIdBySettlementId,
        prioritizeUserId: actorUserId
      }),
      resolveRoleHolderNamesBatch(this.prisma, roleRequests)
    ]);

    for (const row of rows) {
      const settlementId =
        typeof row.settlementId === "string" ? row.settlementId : null;
      const status = typeof row.status === "string" ? row.status : "";
      const initiatorName =
        typeof row.initiatorName === "string" &&
        row.initiatorName.trim() &&
        row.initiatorName !== "-" &&
        row.initiatorName !== "本人"
          ? row.initiatorName.trim()
          : null;

      if (settlementId && isSettlementInApprovalStatus(status)) {
        const approval = activeApprovals.get(settlementId);
        if (approval) {
          row.currentHandlerNames = approval.currentHandlerNames;
          row.currentHandlerMode = approval.currentHandlerMode;
          row.currentHandlerSubtitle = approval.currentHandlerSubtitle;
          if (approval.myApprovalTurnState !== undefined) {
            row.myApprovalTurnState = approval.myApprovalTurnState;
            row.nodesAheadCount = approval.nodesAheadCount ?? null;
            row.myUpcomingNodeName = approval.myUpcomingNodeName ?? null;
          }
        }
      } else if (status === "draft") {
        row.currentHandlerNames = initiatorName ? [initiatorName] : [];
        row.currentHandlerMode = "single";
        row.currentHandlerSubtitle = "草稿待提交";
      } else if (status === "returned" || status === "withdrawn") {
        row.currentHandlerNames = initiatorName ? [initiatorName] : [];
        row.currentHandlerMode = "single";
        row.currentHandlerSubtitle = status === "withdrawn" ? "已撤回待修改" : "已退回待修改";
      } else if (status === "rejected" || status === "approval_rejected") {
        row.currentHandlerNames = [];
        row.currentHandlerMode = "single";
        row.currentHandlerSubtitle = "审批已驳回（已结束）";
      } else if (status === "voided" || status === "abandoned") {
        row.currentHandlerNames = [];
        row.currentHandlerMode = "single";
        row.currentHandlerSubtitle = status === "voided" ? "已作废" : "已放弃";
      } else if (
        settlementId &&
        (status === "pending_archive_confirm" || status === "archive_pending")
      ) {
        const holders = roleHolders.get(settlementId) ?? [];
        row.currentHandlerNames = holders;
        row.currentHandlerMode = holders.length > 1 ? "any" : "single";
        row.currentHandlerSubtitle = "待合同部主管确认归档";
      } else if (settlementId && status === "approved_pending_archive") {
        const holders = roleHolders.get(settlementId) ?? [];
        row.currentHandlerNames = holders;
        row.currentHandlerMode = holders.length > 1 ? "any" : "single";
        row.currentHandlerSubtitle = "待上传结算签认件";
      }
    }
  }

  private filterWorkbenchRows(
    rows: Array<Record<string, unknown>>,
    filters: NormalizedSettlementWorkbenchQuery
  ): Array<Record<string, unknown>> {
    if (!filters.projectId && !filters.status && !filters.archiveStatus && !filters.keyword) {
      return rows;
    }
    const normalizedFilterStatus = filters.status
      ? normalizeSettlementStatus(filters.status)
      : undefined;
    const normalizedKeyword = filters.keyword?.toLocaleLowerCase();
    return rows.filter((row) => {
      if (filters.projectId && row.projectId !== filters.projectId) {
        return false;
      }
      const rowStatus = typeof row.status === "string" ? row.status : "";
      if (
        normalizedFilterStatus &&
        normalizeSettlementStatus(rowStatus) !== normalizedFilterStatus
      ) {
        return false;
      }
      if (
        filters.archiveStatus &&
        settlementWorkbenchArchiveStatus(rowStatus) !== filters.archiveStatus
      ) {
        return false;
      }
      if (normalizedKeyword) {
        const haystack = [
          row.settlementNo,
          row.contractNo,
          row.contractName,
          row.signingParty,
          row.counterparty,
          row.initiatorName,
          row.project,
          row.period,
          row.currentNode,
          row.pendingOwner,
          row.nextAction,
          row.returnReason,
          row.contractRelationshipLabel
        ]
          .filter((part): part is string => typeof part === "string" && part.length > 0)
          .join(" ")
          .toLocaleLowerCase();
        if (!haystack.includes(normalizedKeyword)) {
          return false;
        }
      }
      return true;
    });
  }

  private async filterExportableProjectIds(
    visibleProjectIds: string[],
    actorUserId: string
  ): Promise<string[]> {
    if (!visibleProjectIds.length) return [];
    const visibility =
      this.projectVisibility ??
      (typeof this.prisma?.userPosition?.findMany === "function" &&
      typeof this.prisma?.projectMember?.findMany === "function"
        ? new ProjectVisibilityService(this.prisma)
        : undefined);
    if (!visibility || typeof visibility.effectiveRoleKeysByProject !== "function") {
      return visibleProjectIds;
    }
    const rolesByProject = await visibility.effectiveRoleKeysByProject(
      actorUserId,
      visibleProjectIds
    );
    const allowed = visibleProjectIds.filter((projectId) =>
      (rolesByProject.get(projectId) ?? []).some((role) =>
        (CONTRACT_SETTLEMENT_LEDGER_EXPORT_ROLE_KEYS as readonly string[]).includes(role)
      )
    );
    if (!allowed.length) {
      throw new ForbiddenException("当前账号缺少导出所选项目结算台账的岗位权限");
    }
    return allowed;
  }

  async exportLedger(
    visibleProjectIds: string[],
    actorUserId: string,
    rawFilters?: SettlementWorkbenchQueryInput & { view?: SettlementWorkbenchView }
  ) {
    const exportableProjectIds = await this.filterExportableProjectIds(
      visibleProjectIds,
      actorUserId
    );
    const hasExplicitView = rawFilters?.view !== undefined;
    const targetView = rawFilters?.view ?? "effective";
    const page = await this.workbenchLedger(
      targetView,
      1,
      10_000,
      exportableProjectIds,
      actorUserId,
      rawFilters,
      { unpaged: true }
    );
    const sourceRows: ReadonlyArray<Record<string, unknown>> = hasExplicitView
      ? page.rows
      : page.rows.filter((row) => {
          const label =
            typeof row.contractRelationshipLabel === "string"
              ? row.contractRelationshipLabel
              : "";
          return !label.includes("对上");
        });
    const rows = sourceRows.map((row) => ({
      settlementNo: row.settlementNo,
      contractNo: row.contractNo,
      contractRelationshipLabel:
        typeof row.contractRelationshipLabel === "string" && row.contractRelationshipLabel
          ? row.contractRelationshipLabel
          : "待确认分类",
      project: row.project,
      period: row.period,
      amount: row.amount,
      paymentTermsVersion: row.paymentTermsVersion,
      currentNode: row.currentNode,
      pendingOwner: row.pendingOwner,
      stalledFor: row.stalledFor,
      returnReason: row.returnReason,
      nextAction: row.nextAction,
      updatedAt: row.updatedAt
    }));
    const rawBuffer = await buildLedgerWorkbook({
      sheetName: "结算台账",
      columns: [
        { header: "结算编号", key: "settlementNo", width: 20 },
        { header: "合同编号", key: "contractNo", width: 20 },
        { header: "合同分类", key: "contractRelationshipLabel", width: 24 },
        { header: "项目", key: "project", width: 24 },
        { header: "结算期间", key: "period", width: 14 },
        { header: "结算金额", key: "amount", width: 18, kind: "number", numFmt: "#,##0.00", total: "sum" },
        { header: "付款条款版本", key: "paymentTermsVersion", width: 16 },
        { header: "当前节点", key: "currentNode", width: 18 },
        { header: "当前责任人", key: "pendingOwner", width: 18 },
        { header: "停留时间", key: "stalledFor", width: 14 },
        { header: "退回原因", key: "returnReason", width: 28 },
        { header: "下一步", key: "nextAction", width: 22 },
        { header: "更新时间", key: "updatedAt", width: 22 }
      ],
      rows
    });
    const buffer = await watermarkExportedExcelBuffer(this.prisma, actorUserId, rawBuffer);

    if (!this.audit) {
      throw new Error("结算台账导出审计服务暂不可用，请稍后重试");
    }
    await this.audit.record(this.prisma, {
      actorUserId,
      action: "settlement.ledger.export",
      businessType: "settlement_ledger",
      metadata: {
        exportedRows: rows.length,
        visibleProjectCount: exportableProjectIds.length,
        scope: "all_visible_records"
      }
    });
    await this.downloadAnomalyMonitor
      ?.recordDownloadAndInspect({
        actorUserId,
        fileCount: 1,
        totalBytes: buffer.length,
        source: "ledger_export",
        targetLabel: `结算台账（${rows.length} 行）`
      })
      .catch(() => undefined);

    return {
      buffer,
      fileName: `结算台账-${shanghaiDateStamp()}.xlsx`
    };
  }

  async getDetail(
    settlementId: string,
    visibleProjectIds?: string[],
    actorUserId?: string
  ): Promise<SettlementDetailReadModel> {
    if (process.env.SKIP_DATABASE_CONNECT === "true") {
      return this.sampleDetail(settlementId);
    }

    const settlement = await this.prisma.settlement.findFirst({
      where: {
        OR: [{ id: settlementId }, { code: settlementId }],
        ...(visibleProjectIds ? { projectId: { in: visibleProjectIds } } : {})
      }
    });

    if (!settlement) {
      throw new NotFoundException("未找到该结算单，请刷新结算台账后重试");
    }

    if (actorUserId && !(await sensitiveBusinessReadAllowed(this.prisma, "settlement", settlement.id, actorUserId,
      await this.actorRoleKeys(actorUserId, settlement.projectId), settlement.preparedByUserId))) {
      throw new NotFoundException("未找到该结算单，请刷新结算台账后重试");
    }

    const [
      contract,
      contractVersion,
      terms,
      paymentRequest,
      archiveFiles,
      approvalTimeline,
      paymentActivity,
      settlementLines,
      generationClaim,
      historicalAdvanceDeductionCents,
      projectRow,
      preparerUser
    ] = await Promise.all([
      this.prisma.contract.findUnique({ where: { id: settlement.contractId } }),
      this.prisma.contractVersion.findUnique({ where: { id: settlement.contractVersionId } }),
      this.prisma.paymentTermsVersion.findUnique({
        where: { id: settlement.paymentTermsVersionId }
      }),
      this.prisma.paymentRequest.findFirst({
        where: { settlementId: settlement.id },
        orderBy: { createdAt: "desc" }
      }),
      this.settlementArchiveFilesForSettlement(settlement),
      approvalTimelineForBusiness(this.prisma, "settlement", settlement.id),
      this.paymentActivityForSettlement(settlement.id),
      this.settlementLinesForSettlement(settlement.id),
      settlement.governanceVersion === 1
        ? this.prisma.settlementSignedDocumentGenerationClaim?.findUnique?.({
            where: { settlementId: settlement.id }
          }) ?? Promise.resolve(null)
        : Promise.resolve(null),
      this.historicalAdvanceDeductionCents(settlement.id),
      typeof this.prisma.project?.findUnique === "function"
        ? this.prisma.project.findUnique({
            where: { id: settlement.projectId },
            select: { name: true }
          })
        : Promise.resolve(null),
      settlement.preparedByUserId && typeof this.prisma.user?.findUnique === "function"
        ? this.prisma.user.findUnique({
            where: { id: settlement.preparedByUserId },
            select: { name: true }
          })
        : Promise.resolve(null)
    ]);

    if (!contract) {
      throw new NotFoundException("未找到结算关联合同，请刷新结算台账后重试");
    }

    if (!contractVersion) {
      throw new NotFoundException("未找到结算关联合同版本，请刷新结算台账后重试");
    }

    if (!terms) {
      throw new NotFoundException("未找到结算绑定的付款条款版本，请刷新结算台账后重试");
    }

    const stages = await this.prisma.paymentTermsStage.findMany({
      where: { paymentTermsVersionId: terms.id },
      orderBy: { createdAt: "asc" }
    });
    const generationFailed = this.signedDocumentGenerationNeedsRetry(generationClaim);
    const status = this.statusView(settlement.status, generationFailed);
    const roleKeys = await this.actorRoleKeys(actorUserId, settlement.projectId);
    const approvalPending = isSettlementInApprovalStatus(settlement.status);
    const approvalDocument = actorUserId && this.approvalForms
      ? approvalPending
        ? { available: await this.settlementDocuments?.canDownloadPendingApprovalPdf(settlement.id, actorUserId) ?? false, incomplete: true }
        : await this.approvalForms.downloadAvailability("settlement", settlement.id, actorUserId)
      : undefined;
    const payableAmountCents = settlement.payableAmountCents ?? null;
    const payableState = this.payableBalanceState(
      settlement,
      paymentActivity.requestedAmountCents
    );
    const hasRemainingPayable = payableState === "available";
    const payableAmountBigInt =
      payableAmountCents !== null ? dbMoneyToBigInt(payableAmountCents, "本期可付金额") : null;
    const retentionWithheldCents =
      payableAmountBigInt !== null &&
      payableAmountBigInt >= 0n &&
      dbMoneyToBigInt(settlement.amountCents, "结算金额") > payableAmountBigInt
        ? dbMoneyToBigInt(settlement.amountCents, "结算金额") - payableAmountBigInt
        : 0n;
    const availableActions = this.settlementActions(
      settlement.status,
      roleKeys,
      archiveFiles,
      settlement.governanceVersion,
      generationFailed,
      approvalDocument,
      hasRemainingPayable
    );
    const taxFactSummary = await this.taxFactSummary(
      settlement,
      contractVersion,
      settlementLines
    );
    const settlementLineAttachments = settlementLines.length
      ? await this.prisma.settlementLineAttachment.findMany({
          where: { settlementLineId: { in: settlementLines.map((line) => line.id) } },
          select: { id: true }
        })
      : [];
    const entrySnapshots = await this.prisma.businessEntrySubmissionSnapshot.findMany({
      where: {
        projectId: settlement.projectId,
        OR: [
          { sceneKey: "settlement_basic", entityType: "settlement", entityId: settlement.id },
          { sceneKey: "settlement_line", entityType: "settlement_line", entityId: { in: settlementLines.map((line) => line.id) } },
          {
            sceneKey: "settlement_line_attachment_purpose",
            entityType: "settlement_line_attachment",
            entityId: { in: settlementLineAttachments.map((attachment) => attachment.id) }
          }
        ]
      },
      orderBy: [{ frozenAt: "asc" }, { id: "asc" }]
    });
    const businessEntryHistory: BusinessEntryFrozenSnapshot[] = entrySnapshots.map((snapshot) => ({
      sceneKey: snapshot.sceneKey,
      target: { projectId: settlement.projectId, entityType: snapshot.entityType, entityId: snapshot.entityId },
      revision: snapshot.revision, definitionVersion: snapshot.definitionVersion,
      definition: snapshot.definitionSnapshot as unknown as BusinessEntrySceneDefinition,
      values: snapshot.valuesSnapshot as unknown as Record<string, unknown>, frozenAt: snapshot.frozenAt.toISOString()
    }));

    const isOpeningSettlement = settlement.code.startsWith("HT-OPEN-");
    const resolvedContractCode = contract.code ?? contract.temporaryCode ?? null;
    const displaySettlementCode = isOpeningSettlement
      ? (resolvedContractCode ? `${resolvedContractCode} · 历史期初结算` : "历史期初结算")
      : settlement.code;
    const timelineSubmitter = approvalTimeline.find((entry) =>
      ["submit", "resubmit"].includes(entry.action)
    );
    const applicantName =
      (typeof preparerUser?.name === "string" && preparerUser.name.trim()
        ? preparerUser.name.trim()
        : null) ??
      (timelineSubmitter?.actorName?.trim() || null);
    const isFinalSettlement = Boolean(settlement.isFinal);
    const NOT_CURRENT_APPROVER_REASON = "当前用户不是当前审批节点处理人";
    const filteredDisabledReasons = disabledActionReasons(availableActions).filter(
      (reason) => !reason.includes(NOT_CURRENT_APPROVER_REASON)
    );

    const paymentEligibility = this.buildPaymentEligibility(
      settlement.status,
      payableState,
      retentionWithheldCents
    );
    const archiveProgressVisible =
      settlement.status === "approved_pending_archive" ||
      isSettlementPendingArchiveStatus(settlement.status) ||
      availableActions.some((action) => action.key === "confirm_archive" && action.enabled);
    const draftExcelAvailable =
      isSettlementInApprovalStatus(settlement.status) ||
      settlement.status === "approval_rejected";
    const signatureGenerationState = this.signatureGenerationState(
      settlement.status,
      generationFailed,
      archiveFiles,
      availableActions
    );

    return {
      id: settlement.code,
      businessEntryHistory,
      settlementId: settlement.id,
      status: normalizeSettlementStatus(settlement.status) as SettlementStatus,
      governanceVersion: settlement.governanceVersion ?? 0,
      paymentEligibility,
      archiveProgressVisible,
      draftExcelAvailable,
      signatureGenerationState,
      projectName: projectRow?.name ?? null,
      contractCode: resolvedContractCode,
      contractName: contract.name ?? null,
      counterpartyName: contract.counterparty ?? null,
      applicantName,
      isFinalSettlement,
      title: isOpeningSettlement
        ? `${displaySettlementCode}（${contract.name}）`
        : `${settlement.code} · ${settlement.periodLabel}结算单`,
      meta: [
        { label: "当前状态", value: status.label, tone: status.tone },
        { label: "关联合同版本", value: `合同 v${contractVersion.versionNo}` },
        { label: "合同分类", value: CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(contractVersion)] },
        { label: "付款条款版本", value: `v${terms.versionNo} 随合同生效` },
        { label: "结算期间", value: settlement.periodLabel },
        ...(applicantName ? [{ label: "经办人", value: applicantName }] : []),
        {
          label: "下一步动作",
          value: this.nextActionLabel(settlement.status, generationFailed, payableState),
          tone: status.tone
        }
      ],
      baseInfo: [
        { label: "结算编号", value: displaySettlementCode },
        ...(projectRow?.name ? [{ label: "所属项目", value: projectRow.name }] : []),
        { label: "关联合同", value: `${resolvedContractCode ?? contract.id} · ${contract.name}` },
        ...(contract.counterparty ? [{ label: "相对方", value: contract.counterparty }] : []),
        { label: "结算性质", value: this.settlementSourceLabel(settlement.sourceType) },
        { label: "是否最终结算", value: isFinalSettlement ? "是" : "否" },
        { label: "结算金额", value: this.formatMoney(settlement.amountCents) },
        { label: "创建人", value: applicantName ?? "未记录" }
      ],
      taxFactSummary,
      effectivenessSteps: this.effectivenessSteps(settlement.status, generationFailed),
      archiveResponsibilities:
        settlement.governanceVersion === 1
          ? [
              "乙方签章原件作为对方签署证据保留",
              "我方审批通过后由系统生成冻结签名合成件",
              "合同部主管确认合成件后结算生效",
              "财务只读取业务证据文件"
            ]
          : [
              "结算审批不经过董事长/总经理",
              "结算归档件由合同部成员上传",
              "归档由合同部主管确认",
              "财务只读取业务归档件"
            ],
      paymentRules: stages.map((stage) => ({
        id: stage.id,
        stage: stage.name,
        ratio: this.ratioLabel(stage.ratioBps),
        accountPeriod: `${stage.dueDays}天`,
        invoiceRequirement: stage.requiresInvoice ? "需提供发票" : "不要求发票",
        triggerCondition: this.paymentRuleTriggerLabel(stage.triggerEvent),
        paymentRequestStatus: this.stagePaymentRequestStatus(
          stage,
          settlement.status,
          paymentActivity.activeRequests,
          paymentRequest
        )
      })),
      settlementLines,
      payableCalculation: this.payableCalculation(
        settlement,
        paymentActivity,
        historicalAdvanceDeductionCents
      ),
      paymentBlockMessage: this.paymentBlockMessage(
        settlement.status,
        payableState,
        retentionWithheldCents
      ),
      archiveFiles,
      approvalTimeline,
      availableActions,
      availableActionKeys: availableActions
        .filter((action) => action.enabled)
        .map((action) => action.key),
      withdrawApprovalContext: null,
      lifecycleUpdatedAt: settlement.updatedAt.toISOString(),
      primaryAction: primaryActionKey(availableActions),
      disabledReasons: isSettlementInApprovalStatus(settlement.status)
        ? ["旧结算审批已停止办理，历史记录可查"]
        : filteredDisabledReasons,
      chainLinks: [
        { label: "关联合同", to: `/contracts/${contract.code}?versionId=${encodeURIComponent(settlement.contractVersionId)}&sourceDocument=1` },
        { label: "付款申请", to: paymentRequest ? `/payments/${paymentRequest.code}` : "/payments" },
        { label: "归档资料", to: "/archives" },
        { label: "审计日志", to: "/audit" }
      ]
    };
  }

  private sampleDetail(settlementId: string): SettlementDetailReadModel {
    return {
      id: settlementId,
      settlementId: "settlement-sample",
      status: "pending_archive_confirm",
      governanceVersion: 0,
      paymentEligibility: {
        canCreatePayment: false,
        blocked: true,
        blockCode: "not_effective",
        payableState: "available",
        hasRetentionWithheld: true
      },
      archiveProgressVisible: true,
      draftExcelAvailable: false,
      signatureGenerationState: "waiting",
      title: "JS-2026-018 · 5月材料结算单",
      meta: [
        { label: "当前状态", value: "待归档确认", tone: "primary" },
        { label: "关联合同版本", value: "合同 v1" },
        { label: "付款条款版本", value: "v1 随合同生效" },
        { label: "结算期间", value: "2026-05" },
        { label: "责任部门", value: "合同部" },
        { label: "下一步动作", value: "主管确认归档", tone: "primary" }
      ],
      baseInfo: [
        { label: "结算编号", value: settlementId },
        { label: "关联合同", value: "HT-2026-001 · 钢材采购合同" },
        { label: "结算性质", value: "月度结算" },
        { label: "是否最终结算", value: "否" },
        { label: "结算金额", value: "¥320,000.00" },
        { label: "创建人", value: "项目经理 张工" }
      ],
      taxFactSummary: [
        { label: "发票类型", value: "增值税专用发票" },
        { label: "税率模式", value: "单一税率" },
        { label: "默认税率", value: "13%" },
        { label: "税务信息版本", value: "1" }
      ],
      effectivenessSteps: [
        { label: "结算审批", status: "已通过", tone: "success" },
        { label: "签字盖章归档上传", status: "已上传", tone: "success" },
        { label: "合同部主管确认", status: "待处理", tone: "primary" },
        { label: "结算生效", status: "阻塞", tone: "danger" }
      ],
      archiveResponsibilities: [
        "结算审批不经过董事长/总经理",
        "结算归档件由合同部成员上传",
        "归档由合同部主管确认",
        "财务只读取业务归档件"
      ],
      paymentRules: [
        {
          id: "current-settlement-payment",
          stage: "当期结算款",
          ratio: "80%",
          accountPeriod: "30天",
          invoiceRequirement: "需提供发票",
          triggerCondition: "结算归档确认生效",
          paymentRequestStatus: "未开放"
        },
        {
          id: "retention-payment",
          stage: "质保金",
          ratio: "20%",
          accountPeriod: "365天",
          invoiceRequirement: "不要求发票",
          triggerCondition: "质保期满",
          paymentRequestStatus: "未开放"
        }
      ],
      settlementLines: [
        {
          id: "sample-line-1",
          sourceType: "contract_bill_row",
          sourceLabel: "合同清单项",
          name: "钢筋材料",
          unit: "吨",
          quantity: "10",
          unitPrice: "¥3,200.00",
          taxInclusiveUnitPrice: "¥3,200.00",
          taxExclusiveUnitPrice: "¥2,831.86",
          taxRate: "13%",
          calculationMode: "normal_auto",
          amount: "¥320,000.00",
          amountCents: "32000000",
          taxInclusiveAmount: "¥320,000.00",
          taxExclusiveAmount: "¥283,185.84",
          taxAmount: "¥36,814.16",
          taxBreakdownNote: "-",
          reason: "-",
          overageReason: "-",
          remark: "-"
        }
      ],
      payableCalculation: {
        items: [
          { label: "本期结算金额", value: "¥320,000.00" },
          { label: "本期可付金额", value: "¥256,000.00", tone: "success" },
          { label: "已申请付款", value: "¥0.00", tone: "default" },
          { label: "已实付金额", value: "¥0.00" },
          { label: "剩余可申请", value: "¥256,000.00", tone: "primary" }
        ],
        note: "剩余可申请按本结算可付金额扣减未作废/未驳回/未撤回的付款申请，最终以后端创建付款校验为准。"
      },
      paymentBlockMessage:
        "结算尚未生效，暂不可创建付款申请；付款比例和账期按绑定的付款条款版本执行。",
      archiveFiles: [],
      approvalTimeline: [],
      availableActions: [],
      availableActionKeys: [],
      withdrawApprovalContext: null,
      lifecycleUpdatedAt: new Date(0).toISOString(),
      primaryAction: null,
      disabledReasons: [],
      chainLinks: [
        { label: "关联合同", to: "/contracts/HT-2026-001" },
        { label: "付款申请", to: "/payments/FK-2026-006" },
        { label: "归档资料", to: "/archives" },
        { label: "审计日志", to: "/audit" }
      ]
    };
  }

  private async taxFactSummary(
    settlement: {
      contractVersionId: string;
      invoiceTypeSnapshot?: string | null;
      taxFactRevisionSnapshot?: number | null;
    },
    contractVersion: {
      invoiceType?: string | null;
      taxMode?: string | null;
      defaultTaxRatePercent?: { toString(): string } | string | number | null;
      taxFactRevision?: number | null;
    },
    lines: SettlementDetailReadModel["settlementLines"]
  ): Promise<SettlementDetailReadModel["taxFactSummary"]> {
    const snapshotRevision = settlement.taxFactRevisionSnapshot ?? null;
    const revisionClient = (this.prisma as unknown as {
      contractTaxFactRevision?: {
        findFirst(args: {
          where: {
            contractVersionId: string;
            revisionNo: number;
            status: string;
          };
        }): Promise<{
          invoiceType: string | null;
          taxMode: string | null;
          defaultTaxRatePercent: { toString(): string } | string | number | null;
        } | null>;
      };
    }).contractTaxFactRevision;
    const frozenRevision =
      snapshotRevision !== null && revisionClient
        ? await revisionClient.findFirst({
            where: {
              contractVersionId: settlement.contractVersionId,
              revisionNo: snapshotRevision,
              status: "confirmed"
            }
          })
        : null;
    const currentFactsStillMatch =
      snapshotRevision !== null &&
      snapshotRevision === (contractVersion.taxFactRevision ?? null);
    const lineRates = Array.from(
      new Set(
        lines
          .map((line) => line.taxRate.replace(/%$/u, ""))
          .filter((rate) => rate !== "-")
      )
    );
    const invoiceType =
      settlement.invoiceTypeSnapshot ??
      frozenRevision?.invoiceType ??
      (currentFactsStillMatch ? contractVersion.invoiceType ?? null : null);
    const taxMode =
      frozenRevision?.taxMode ??
      (currentFactsStillMatch ? contractVersion.taxMode ?? null : null) ??
      (lineRates.length > 1 ? "multiple_rate" : lineRates.length === 1 ? "single_rate" : null);
    const defaultTaxRate =
      decimalText(frozenRevision?.defaultTaxRatePercent) ??
      (currentFactsStillMatch
        ? decimalText(contractVersion.defaultTaxRatePercent)
        : null) ??
      (lineRates.length === 1 ? lineRates[0] : null);

    return [
      { label: "发票类型", value: invoiceTypeLabel(invoiceType) },
      { label: "税率模式", value: taxModeLabel(taxMode) },
      { label: "默认税率", value: defaultTaxRate === null ? "—" : `${defaultTaxRate}%` },
      {
        label: "税务信息版本",
        value: snapshotRevision === null ? "历史结算未保存" : String(snapshotRevision)
      }
    ];
  }

  private payableCalculation(
    settlement: { amountCents: bigint; payableAmountCents?: bigint | null },
    paymentActivity: { requestedAmountCents: bigint; paidAmountCents: bigint; activeRequestCount: number },
    historicalAdvanceDeductionCents = 0n
  ): SettlementDetailReadModel["payableCalculation"] {
    const payableAmountCents = settlement.payableAmountCents ?? 0n;
    const remainingBalance = payableAmountCents - paymentActivity.requestedAmountCents;
    const remainingRequestableCents = remainingBalance > 0n ? remainingBalance : 0n;

    const historicalAdvanceItems =
      historicalAdvanceDeductionCents > 0n
        ? [
            {
              label: "本期期初应付",
              value: this.formatMoney(
                payableAmountCents +
                  historicalAdvanceDeductionCents
              )
            },
            {
              label: "历史预付款抵扣",
              value: this.formatMoney(
                historicalAdvanceDeductionCents
              ),
              tone: "warning" as const
            },
            {
              label: "抵扣后可申请金额",
              value: this.formatMoney(payableAmountCents),
              tone: "success" as const
            }
          ]
        : [
            {
              label: "本期可付金额",
              value: this.formatMoney(payableAmountCents),
              tone: "success" as const
            }
          ];

    return {
      items: [
        { label: "本期结算金额", value: this.formatMoney(settlement.amountCents) },
        ...historicalAdvanceItems,
        {
          label: "已申请付款",
          value: this.formatMoney(paymentActivity.requestedAmountCents),
          tone: paymentActivity.activeRequestCount > 0 ? "warning" : "default"
        },
        { label: "已实付金额", value: this.formatMoney(paymentActivity.paidAmountCents) },
        { label: "剩余可申请", value: this.formatMoney(remainingRequestableCents), tone: "primary" }
      ],
      note:
        historicalAdvanceDeductionCents > 0n
          ? "抵扣后可申请金额已扣除历史预付款；剩余可申请再扣减未作废/未驳回/未撤回的付款申请，最终以后端创建付款校验为准。"
          : "剩余可申请按本结算可付金额扣减未作废/未驳回/未撤回的付款申请，最终以后端创建付款校验为准。"
    };
  }

  private async historicalAdvanceDeductionCents(
    settlementId: string
  ): Promise<bigint> {
    const client = (this.prisma as unknown as {
      contractTakeoverBalanceEntry?: {
        findMany(args: unknown): Promise<
          Array<{
            id?: string;
            amountCents: bigint;
            reversesEntryId?: string | null;
          }>
        >;
      };
    }).contractTakeoverBalanceEntry;
    if (!client?.findMany) return 0n;
    const deductions = await client.findMany({
      where: {
        settlementId,
        entryKind: "deduction"
      },
      select: {
        id: true,
        amountCents: true
      }
    });
    if (deductions.length === 0) return 0n;
    const deductionIds = deductions
      .map((entry) => entry.id)
      .filter((id): id is string => Boolean(id));
    const reversals =
      deductionIds.length > 0
        ? await client.findMany({
            where: {
              reversesEntryId: { in: deductionIds },
              entryKind: "reversal"
            },
            select: {
              amountCents: true,
              reversesEntryId: true
            }
          })
        : [];
    const deducted = deductions.reduce(
      (total, entry) =>
        total +
        dbMoneyToBigInt(
          entry.amountCents,
          "历史预付款抵扣金额"
        ),
      0n
    );
    const reversed = reversals.reduce(
      (total, entry) =>
        total +
        dbMoneyToBigInt(
          entry.amountCents,
          "历史预付款反向金额"
        ),
      0n
    );
    return deducted > reversed ? deducted - reversed : 0n;
  }

  private async filterReadableSettlements<T extends { id: string; projectId: string; preparedByUserId?: string | null }>(rows: T[], actorUserId?: string): Promise<T[]> {
    if (!actorUserId || !rows.length) return rows;
    const roleKeysByProject = await this.actorRoleKeysByProject(
      actorUserId,
      rows.map((row) => row.projectId)
    );
    const allowedIds = await sensitiveBusinessReadAllowedBatch(
      this.prisma,
      "settlement",
      actorUserId,
      rows.map((row) => ({
        businessId: row.id,
        roleKeys: roleKeysByProject.get(row.projectId) ?? [],
        preparedByUserId: row.preparedByUserId
      }))
    );
    return rows.filter((row) => allowedIds.has(row.id));
  }

  private async actorRoleKeysByProject(
    actorUserId: string | undefined,
    rawProjectIds: readonly string[]
  ): Promise<Map<string, RoleKey[]>> {
    const projectIds = Array.from(new Set(rawProjectIds.filter(Boolean)));
    if (!actorUserId || !this.projectVisibility || !projectIds.length) {
      return new Map();
    }
    if (typeof this.projectVisibility.effectiveRoleKeysByProject === "function") {
      return this.projectVisibility.effectiveRoleKeysByProject(actorUserId, projectIds);
    }
    const entries = await Promise.all(
      projectIds.map(async (projectId) => [
        projectId,
        await this.projectVisibility!.effectiveRoleKeys(actorUserId, projectId)
      ] as const)
    );
    return new Map(entries);
  }

  private async actorRoleKeys(actorUserId: string | undefined, projectId: string): Promise<RoleKey[]> {
    if (!actorUserId || !this.projectVisibility) {
      return [];
    }

    return this.projectVisibility.effectiveRoleKeys(actorUserId, projectId);
  }

  private settlementActions(
    status: string,
    roleKeys: RoleKey[],
    archiveFiles: SettlementDetailReadModel["archiveFiles"],
    governanceVersion?: number | null,
    generationFailed = false,
    approvalDocument?: { available: boolean; incomplete?: boolean },
    hasRemainingPayable = true
  ): DetailActionReadModel[] {
    const workflowActions = [
      detailAction({
        key: "download_approval_form",
        label: approvalDocument?.incomplete ? "下载审批单 PDF（审批中）" : "下载审批单 PDF",
        kind: "normal",
        roleKeys,
        enabled: approvalDocument?.available ?? ["pending_generation", "approved_pending_archive", "archive_pending", "pending_archive_confirm", "effective", "partially_paid", "paid"].includes(status),
        disabledReason: approvalDocument ? "当前审批单尚不可下载" : "仅最终审批通过后可下载正式结算单"
      }),
      ...(governanceVersion === 1
        ? []
        : [
            detailAction({
              key: "generate_pdf_archive",
              label: "生成 PDF 归档",
              kind: "normal",
              roleKeys,
              requiredAction: "settlement.archive.upload",
              enabled: ["approved_pending_archive", "pending_archive_confirm", "effective", "partially_paid", "paid"].includes(status)
            })
          ]),
      ...(roleKeys.includes("finance_staff")
        ? [
            detailAction({
              key: "record_recovery",
              label: "登记结算退款或抵扣",
              kind: "normal",
              roleKeys,
              skipRoleCheck: true,
              enabled: status === "effective"
            }),
            detailAction({
              key: "reverse_recovery",
              label: "反向更正结算回收登记",
              kind: "normal",
              roleKeys,
              skipRoleCheck: true,
              enabled: status === "effective"
            })
          ]
        : [])
    ];

    if (status === "pending_generation" && governanceVersion === 1) {
      return [
        ...(generationFailed
          ? [
              detailAction({
                key: "retry_signed_document_generation",
                label: "重试生成结算签名合成件",
                kind: "primary",
                roleKeys,
                requiredAction: "settlement.archive.confirm",
                enabled: true
              })
            ]
          : []),
        ...workflowActions
      ];
    }

    if (status === "approved_pending_archive" && governanceVersion !== 1) {
      return [
        detailAction({
          key: "upload_archive",
          label: "上传结算归档件",
          kind: "primary",
          roleKeys,
          requiredAction: "settlement.archive.upload",
          enabled: true,
          requiresFile: true
        }),
        ...workflowActions
      ];
    }

    if (status === "pending_archive_confirm") {
      return [
        detailAction({
          key: "confirm_archive",
          label: "确认结算归档",
          kind: "primary",
          roleKeys,
          requiredAction: "settlement.archive.confirm",
          enabled: true,
          requiresPassword: true
        }),
        ...workflowActions
      ];
    }

    if (["effective", "partially_paid", "paid"].includes(status)) {
      return [
        ...((status === "effective" || status === "partially_paid") && hasRemainingPayable
          ? [
              detailAction({
                key: "create_payment",
                label: "发起付款申请",
                kind: "primary",
                roleKeys,
                requiredAction: "payment.create",
                enabled: true
              })
            ]
          : []),
        detailAction({
          key: "download_archive",
          label: "下载结算归档件",
          kind: "normal",
          roleKeys,
          enabled: archiveFiles.some((file) => file.canDownload),
          disabledReason: "暂无可下载归档件",
          requiresPassword: true
        }),
        ...workflowActions
      ];
    }

    return workflowActions;
  }

  private statusView(
    status: string,
    generationFailed = false
  ): { label: string; tone: CoreFlowTone } {
    if (status === "pending_generation" && generationFailed) {
      return { label: "最终结算文件生成失败", tone: "danger" };
    }
    const views: Record<string, { label: string; tone: CoreFlowTone }> = {
      draft: { label: "草稿", tone: "default" },
      in_approval: { label: "审批中", tone: "primary" },
      approval_pending: { label: "审批中", tone: "primary" },
      approval_rejected: { label: "审批已驳回", tone: "danger" },
      withdrawn: { label: "已撤回", tone: "danger" },
      approved_pending_archive: { label: "待归档上传", tone: "primary" },
      pending_generation: { label: "系统生成最终结算文件中", tone: "primary" },
      archive_pending: { label: "待归档确认", tone: "primary" },
      pending_archive_confirm: { label: "待归档确认", tone: "primary" },
      effective: { label: "已生效", tone: "success" },
      partially_paid: { label: "部分已付款", tone: "warning" },
      paid: { label: "已付款", tone: "success" },
      rejected: { label: "审批已驳回", tone: "danger" },
      voided: { label: "已作废", tone: "danger" },
      abandoned: { label: "已放弃", tone: "danger" }
    };

    return views[status] ?? { label: "结算状态未读取", tone: "default" };
  }

  private signedDocumentGenerationNeedsRetry(
    claim: {
      status?: string | null;
      claimedAt?: Date | null;
      uploadedFileId?: string | null;
      safeFailureCode?: string | null;
    } | null | undefined
  ): boolean {
    if (!claim) return true;
    if (claim.safeFailureCode) return true;
    if (claim.uploadedFileId && claim.status !== "completed") return true;
    return claim.status === "pending" &&
      claim.claimedAt instanceof Date &&
      Date.now() - claim.claimedAt.getTime() > 5 * 60 * 1000;
  }

  private archiveFileStatusLabel(status: string): string {
    const labels: Record<string, string> = {
      confirmed: "已确认",
      pending_confirm: "待确认",
      active: "已生效",
      voided: "已作废",
      rejected: "已退回",
      superseded: "已替代"
    };
    return labels[status] ?? "状态待确认";
  }

  private nextActionLabel(
    status: string,
    generationFailed = false,
    hasRemainingPayable: boolean | "available" | "exhausted" | "non_payable_negative" | "non_payable_zero" = true
  ): string {
    if (status === "pending_generation" && generationFailed) {
      return "审批结果不受影响，请合同部主管重试生成";
    }
    const payableState =
      typeof hasRemainingPayable === "boolean"
        ? (hasRemainingPayable ? "available" : "exhausted")
        : hasRemainingPayable;
    if (status === "effective" || status === "partially_paid") {
      if (payableState === "non_payable_negative") {
        return "无需付款申请（负数/追回款结算，请按回收或抵扣办理）";
      }
      if (payableState === "non_payable_zero") {
        return "无需付款申请（本期应付金额为 ¥0.00）";
      }
      if (payableState === "exhausted") {
        return "本期可付已全部申请（待财务付款）";
      }
    }
    const labels: Record<string, string> = {
      in_approval: "查看历史审批",
      approval_pending: "查看历史审批",
      approval_rejected: "查看历史驳回记录",
      withdrawn: "申请人已撤回",
      approved_pending_archive: "上传签章归档件",
      pending_generation: "系统正在生成最终结算文件",
      archive_pending: "主管确认归档",
      pending_archive_confirm: "主管确认归档",
      effective: "可创建付款申请",
      partially_paid: "可继续创建付款申请",
      paid: "已付清",
      rejected: "查看历史驳回记录",
      voided: "无",
      abandoned: "无"
    };

    return labels[status] ?? "待处理";
  }

  private currentOwnerLabel(status: string): string {
    const labels: Record<string, string> = {
      in_approval: "—",
      approval_pending: "—",
      approval_rejected: "—",
      withdrawn: "项目经理",
      approved_pending_archive: "合同部成员",
      pending_generation: "系统处理",
      archive_pending: "合同部主管",
      pending_archive_confirm: "合同部主管",
      effective: "系统归档",
      rejected: "—",
      voided: "系统归档",
      abandoned: "—"
    };

    return labels[status] ?? "合同部";
  }

  private returnReason(status: string): string {
    return ["approval_rejected", "rejected"].includes(status) ? "审批已驳回，查看审批历史" : "-";
  }

  private stalledFor(value: Date): string {
    const days = Math.max(0, Math.floor((Date.now() - value.getTime()) / 86_400_000));
    return days === 0 ? "今天" : `${days}天`;
  }

  private effectivenessSteps(
    status: string,
    generationFailed = false
  ): SettlementDetailReadModel["effectivenessSteps"] {
    if (["effective", "partially_paid", "paid"].includes(status)) {
      return [
        { label: "结算审批", status: "已通过", tone: "success" },
        { label: "签字盖章归档上传", status: "已上传", tone: "success" },
        { label: "合同部主管确认", status: "已确认", tone: "success" },
        { label: "结算生效", status: status === "paid" ? "已付清" : status === "partially_paid" ? "部分已付款" : "已生效", tone: "success" }
      ];
    }

    if (status === "pending_generation") {
      return [
        { label: "结算审批", status: "已通过", tone: "success" },
        {
          label: "最终签名合成件",
          status: generationFailed ? "生成失败，待合同部主管重试" : "系统生成中",
          tone: generationFailed ? "danger" : "primary"
        },
        { label: "合同部主管确认", status: "未开始", tone: "default" },
        { label: "结算生效", status: "阻塞", tone: "danger" }
      ];
    }

    if (isSettlementPendingArchiveStatus(status)) {
      return [
        { label: "结算审批", status: "已通过", tone: "success" },
        { label: "签字盖章归档上传", status: "已上传", tone: "success" },
        { label: "合同部主管确认", status: "待处理", tone: "primary" },
        { label: "结算生效", status: "阻塞", tone: "danger" }
      ];
    }

    if (status === "approval_rejected" || status === "withdrawn") {
      return [
        {
          label: "结算审批",
          status: status === "withdrawn" ? "已撤回" : "已退回",
          tone: "danger"
        },
        { label: "签字盖章归档上传", status: "未开始", tone: "default" },
        { label: "合同部主管确认", status: "未开始", tone: "default" },
        { label: "结算生效", status: "阻塞", tone: "danger" }
      ];
    }

    return [
      isSettlementInApprovalStatus(status)
        ? { label: "历史审批", status: "已停止办理", tone: "default" }
        : { label: "结算审批", status: "处理中", tone: "primary" },
      { label: "签字盖章归档上传", status: "未开始", tone: "default" },
      { label: "合同部主管确认", status: "未开始", tone: "default" },
      { label: "结算生效", status: "阻塞", tone: "danger" }
    ];
  }

  private stagePaymentRequestStatus(
    stage: {
      id: string;
      name: string;
      stageType?: string | null;
      triggerAnchor?: string | null;
      triggerEvent?: string | null;
    },
    settlementStatus: string,
    activeRequests: ReadonlyArray<{
      status: string;
      paymentTermsStageId?: string | null;
    }>,
    fallbackPaymentRequest?: { status?: string | null; paymentTermsStageId?: string | null } | null
  ): string {
    const isRetentionStage =
      stage.stageType === "retention" ||
      stage.triggerAnchor === "final_settlement_effective" ||
      stage.triggerEvent === "warranty_expired" ||
      stage.name.includes("质保金");
    const exactStageRequest = activeRequests.find(
      (request) => request.paymentTermsStageId === stage.id
    );
    if (exactStageRequest) {
      return this.paymentRequestStatusLabel(exactStageRequest.status);
    }
    if (fallbackPaymentRequest?.paymentTermsStageId === stage.id && fallbackPaymentRequest.status) {
      return this.paymentRequestStatusLabel(fallbackPaymentRequest.status);
    }
    if (isRetentionStage) {
      return ["effective", "partially_paid", "paid"].includes(settlementStatus)
        ? "未申请（未到期）"
        : "未开放";
    }
    const genericRequest =
      activeRequests.find((request) => !request.paymentTermsStageId) ??
      (fallbackPaymentRequest && !fallbackPaymentRequest.paymentTermsStageId ? fallbackPaymentRequest : null);
    if (genericRequest?.status) {
      return this.paymentRequestStatusLabel(genericRequest.status);
    }
    return this.defaultPaymentRequestStatus(settlementStatus);
  }

  private defaultPaymentRequestStatus(status: string): string {
    if (status === "paid") return "已付清";
    return status === "effective" || status === "partially_paid" ? "可创建" : "未开放";
  }

  private paymentRequestStatusLabel(status: string): string {
    const labels: Record<string, string> = {
      draft: "草稿",
      approval_pending: "审批中",
      in_approval: "审批中",
      approved_pending_payment: "已批待付",
      partially_paid: "部分已付",
      paid: "已付清",
      rejected: "已退回",
      approval_rejected: "已退回",
      returned_for_revision: "退回待修改",
      withdrawn: "已撤回",
      withdrawn_for_revision: "已撤回",
      payment_blocked: "付款受阻",
      abandoned: "已作废",
      voided: "已作废"
    };
    return labels[status] ?? "处理中";
  }

  private paymentRuleTriggerLabel(triggerEvent: string): string {
    const labels: Record<string, string> = {
      settlement_effective: "结算归档确认生效",
      contract_effective: "合同归档确认生效",
      delivery_accepted: "验收合格",
      warranty_expired: "质保期满"
    };
    const trimmed = triggerEvent.trim();
    if (!trimmed) return "按合同约定节点执行";
    if (labels[trimmed]) return labels[trimmed];
    return /[\u4e00-\u9fff]/u.test(trimmed) ? trimmed : "按合同约定节点执行";
  }

  private buildPaymentEligibility(
    status: string,
    payableState: SettlementPaymentPayableState,
    retentionWithheldCents = 0n
  ): SettlementPaymentEligibilityReadModel {
    const hasRetentionWithheld = retentionWithheldCents > 0n;
    if (status === "effective" || status === "partially_paid") {
      if (payableState === "non_payable_negative") {
        return {
          canCreatePayment: false,
          blocked: true,
          blockCode: "non_payable_negative",
          payableState,
          hasRetentionWithheld
        };
      }
      if (payableState === "non_payable_zero") {
        return {
          canCreatePayment: false,
          blocked: true,
          blockCode: hasRetentionWithheld
            ? "non_payable_zero_retention_withheld"
            : "non_payable_zero",
          payableState,
          hasRetentionWithheld
        };
      }
      if (payableState === "exhausted") {
        return {
          canCreatePayment: false,
          blocked: true,
          blockCode: hasRetentionWithheld
            ? "remaining_exhausted_retention_pending"
            : "remaining_exhausted",
          payableState,
          hasRetentionWithheld
        };
      }
      return {
        canCreatePayment: true,
        blocked: false,
        blockCode: "none",
        payableState,
        hasRetentionWithheld
      };
    }
    if (status === "paid") {
      return {
        canCreatePayment: false,
        blocked: false,
        blockCode: "fully_paid",
        payableState,
        hasRetentionWithheld
      };
    }
    return {
      canCreatePayment: false,
      blocked: true,
      blockCode: "not_effective",
      payableState,
      hasRetentionWithheld
    };
  }

  private signatureGenerationState(
    status: string,
    generationFailed: boolean,
    archiveFiles: SettlementDetailReadModel["archiveFiles"],
    availableActions: DetailActionReadModel[]
  ): SettlementSignatureGenerationStateReadModel {
    const finalFile = archiveFiles.find(
      (file) => file.purposeKey === "final_internal_signed_copy"
    );
    if (finalFile?.generationStatus === "completed" && finalFile.canDownload) {
      return "completed";
    }
    if (
      (status === "pending_generation" && generationFailed) ||
      availableActions.some((action) => action.key === "retry_signed_document_generation") ||
      finalFile?.generationStatus === "failed"
    ) {
      return "failed";
    }
    if (
      status === "pending_generation" ||
      finalFile?.downloadability === "pending_generation" ||
      ["pending", "generating"].includes(finalFile?.generationStatus ?? "")
    ) {
      return "generating";
    }
    return finalFile?.canDownload ? "completed" : "waiting";
  }

  private paymentBlockMessage(
    status: string,
    hasRemainingPayable: boolean | "available" | "exhausted" | "non_payable_negative" | "non_payable_zero" = true,
    retentionWithheldCents = 0n
  ): string {
    const payableState =
      typeof hasRemainingPayable === "boolean"
        ? (hasRemainingPayable ? "available" : "exhausted")
        : hasRemainingPayable;
    if (status === "effective" || status === "partially_paid") {
      if (payableState === "non_payable_negative") {
        return "本结算为负数/追回款结算，无正向可付金额，暂不可发起付款申请；请按结算退款或抵扣流程办理。";
      }
      if (payableState === "non_payable_zero") {
        return retentionWithheldCents > 0n
          ? "本期结算金额已全额扣留为质保金，本期可付金额为 ¥0.00，待质保期满后按约定办理。"
          : "本期可付金额为 ¥0.00，无正向可付余额，暂不可发起付款申请。";
      }
      if (payableState === "exhausted") {
        return retentionWithheldCents > 0n
          ? "本期可付金额已全部发起付款申请，当前剩余可申请余额为 ¥0.00（未到期质保金待质保期满后按约定办理）。"
          : "本期可付金额已全部发起付款申请，当前剩余可申请余额为 ¥0.00。";
      }
    }
    if (status === "effective") {
      return "结算已生效，可按绑定付款条款版本创建付款申请；付款比例和账期必须追溯当前版本。";
    }
    if (status === "partially_paid") {
      return "结算已生效且已部分付款，可按剩余可付余额继续创建付款申请；付款比例和账期必须追溯当前版本。";
    }
    if (status === "paid") {
      return "结算已生效且已完成全部付款。";
    }

    return "结算尚未生效，暂不可创建付款申请；付款比例和账期按绑定的付款条款版本执行。";
  }

  private settlementSourceLabel(sourceType?: string | null): string {
    return sourceType === "historical_takeover" ? "历史接管期初结算" : "月度结算";
  }

  private ratioLabel(ratioBps: number | null): string {
    if (ratioBps === null) {
      return "-";
    }

    return `${ratioBps / 100}%`;
  }

  private formatMoney(amountCents: bigint): string {
    return `¥${formatMoneyCentsAsYuan(dbMoneyToBigInt(amountCents, "结算金额"))}`;
  }

  private formatQuantity(value: { toString(): string } | string | number | null): string {
    if (value === null) return "-";
    return value
      .toString()
      .replace(/(\.\d*?)0+$/, "$1")
      .replace(/\.$/, "");
  }

  private settlementLedgerRow(
    settlement: {
      id: string; code: string; contractId: string; projectId: string; periodLabel: string;
      status: string; amountCents: bigint; paymentTermsVersionId: string;
      createdAt?: Date; updatedAt: Date;
    },
    contract?: {
      code: string | null;
      temporaryCode: string | null;
      name?: string | null;
      counterparty?: string | null;
      companyEntityName?: string | null;
    } | null,
    termsVersion?: { versionNo: number } | null,
    project?: { name: string } | null,
    lifecycle: Record<string, unknown> = {},
    initiatorName?: string | null,
    hasRemainingPayable: boolean | "available" | "exhausted" | "non_payable_negative" | "non_payable_zero" = true,
    contractVersion?: {
      signingSubjectType?: string | null;
      companyEntityNameSnapshot?: string | null;
      affiliateNameSnapshot?: string | null;
    } | null
  ) {
    const status = this.statusView(settlement.status);
    const nextAction = this.nextActionLabel(settlement.status, false, hasRemainingPayable);
    const pendingOwner = this.currentOwnerLabel(settlement.status);
    const signingParty =
      contractVersion?.signingSubjectType === "affiliate" ||
      contractVersion?.signingSubjectType === "upward"
        ? (contractVersion.affiliateNameSnapshot?.trim() ||
            contract?.companyEntityName?.trim() ||
            contractVersion.companyEntityNameSnapshot?.trim() ||
            "-")
        : (contractVersion?.companyEntityNameSnapshot?.trim() ||
            contract?.companyEntityName?.trim() ||
            "-");
    return {
      id: settlement.code,
      settlementNo: settlement.code,
      contractNo: contract?.code ?? contract?.temporaryCode ?? settlement.contractId,
      contractName: contract?.name ?? "-",
      signingParty,
      counterparty: contract?.counterparty ?? "-",
      initiatorName: initiatorName ?? "-",
      project: project?.name ?? settlement.projectId,
      period: settlement.periodLabel,
      amount: this.formatMoney(settlement.amountCents),
      paymentTermsVersion: termsVersion ? `v${termsVersion.versionNo}` : "-",
      currentNode: nextAction,
      nodeTone: status.tone,
      ownerDepartment: pendingOwner,
      pendingOwner,
      stalledFor: this.stalledFor(settlement.updatedAt),
      returnReason: this.returnReason(settlement.status),
      nextAction,
      createdAt: (settlement.createdAt ?? settlement.updatedAt).toISOString(),
      updatedAt: this.date(settlement.updatedAt),
      ...lifecycle
    };
  }

  private matchesWorkbenchView(
    view: SettlementWorkbenchView,
    settlement: { id: string; status: string },
    pendingSettlementIds: ReadonlySet<string>
  ) {
    if (view === "all") return true;
    if (view === "pending_action") {
      return pendingSettlementIds.has(settlement.id);
    }
    if (view === "my_drafts") return false;
    if (view === "in_approval") {
      return (SETTLEMENT_IN_APPROVAL_DB_VALUES as readonly string[]).includes(settlement.status);
    }
    if (view === "pending_archive") {
      return SETTLEMENT_PENDING_ARCHIVE_STATUSES.has(settlement.status);
    }
    return ["effective", "partially_paid", "paid"].includes(settlement.status);
  }

  private page(raw?: string | number) {
    const parsed = typeof raw === "number" ? raw : Number(raw ?? 1);
    return Number.isFinite(parsed) ? Math.max(1, Math.trunc(parsed)) : 1;
  }

  private pageSize(raw?: string | number) {
    const parsed = typeof raw === "number" ? raw : Number(raw ?? 20);
    return Number.isFinite(parsed) ? Math.min(100, Math.max(1, Math.trunc(parsed))) : 20;
  }

  private limit(rawLimit?: string | number) {
    const parsed = typeof rawLimit === "number" ? rawLimit : Number(rawLimit ?? 100);
    if (!Number.isFinite(parsed)) return 100;
    return Math.min(Math.max(Math.trunc(parsed), 1), 200);
  }

  private date(value: Date) {
    return value.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
  }
}

function decimalText(
  value: { toString(): string } | string | number | null | undefined
): string | null {
  if (value === null || value === undefined) return null;
  return String(typeof value === "object" ? value.toString() : value)
    .replace(/(\.\d*?)0+$/u, "$1")
    .replace(/\.$/u, "");
}

function formatDecimalYuan(value: string): string {
  const [integer = "0", fraction = ""] = value.split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  const normalizedFraction = fraction.padEnd(2, "0").replace(/0+$/u, "");
  return `${grouped}.${normalizedFraction.padEnd(2, "0")}`;
}

function invoiceTypeLabel(value: string | null): string {
  return value === "vat_general" || value === "vat_special"
    ? contractInvoiceTypeLabel(value as ContractInvoiceType)
    : "—";
}

function taxModeLabel(value: string | null): string {
  return value === "single_rate" || value === "multiple_rate"
    ? contractTaxModeLabel(value as ContractTaxMode)
    : "—";
}
