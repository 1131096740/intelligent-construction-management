import { paymentExecutionVoucherFileId } from "../payment/payment-execution-voucher";
import { sensitiveBusinessReadAllowedBatch } from "../auth/sensitive-business-read";
import {
  ARCHIVE_READ_ROLE_KEYS,
  CONTRACT_RELATIONSHIP_LABELS,
  downstreamContractRelationship,
  type RoleKey
} from "@jiangkong/shared-domain";
import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import { SPOT_PROCUREMENT_RECEIPT_PDF_TEMPLATE_KEY } from "../spot-procurement/spot-procurement.constants";
import { SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY } from "../spot-procurement/spot-procurement-form-renderer";
import {
  isCurrentFormalReceiptPdfFact,
  RECEIPT_PDF_REFRESH_ACTION
} from "../spot-procurement/spot-procurement-receipt-pdf-facts";

type ArchiveTone = "default" | "primary" | "warning" | "success";
type ArchiveDomain = "contract_chain" | "non_contract";

/**
 * 后端档案资料库生效读权岗位（暂在 API 层补充综合部与项目经理；待 shared-domain
 * `ARCHIVE_READ_ROLE_KEYS` 同步对齐后可直接复用）。
 * 注意：`project_manager` 仅在项目任职范围内生效，不具备全局读权。
 */
export const EFFECTIVE_ARCHIVE_READ_ROLE_KEYS: readonly RoleKey[] = [
  ...new Set<RoleKey>([
    ...ARCHIVE_READ_ROLE_KEYS,
    "comprehensive_director",
    "comprehensive_staff",
    "project_manager"
  ])
];

const FULL_ARCHIVE_GLOBAL_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director",
  "comprehensive_staff"
]);

const FULL_ARCHIVE_PROJECT_ROLES = new Set<RoleKey>([
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "comprehensive_director",
  "comprehensive_staff",
  "project_manager"
]);

const CONTRACT_ARCHIVE_ROLES = new Set<RoleKey>([
  "contract_director",
  "contract_staff"
]);

const CONTRACT_CHAIN_ARCHIVE_BUSINESS_TYPES = new Set([
  "contract_version",
  "settlement",
  "payment_request",
  "contract_takeover"
]);

export interface ArchiveListFilters {
  project?: string;
  contract?: string;
  counterparty?: string;
  keyword?: string;
  documentType?: string;
  archiveStatus?: string;
  dateFrom?: string;
  dateTo?: string;
}

function normalizedFilter(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? "";
}

function hasArchiveFilters(filters: ArchiveListFilters): boolean {
  return Boolean(
    normalizedFilter(filters.project) ||
    normalizedFilter(filters.contract) ||
    normalizedFilter(filters.counterparty) ||
    normalizedFilter(filters.keyword) ||
    normalizedFilter(filters.documentType) ||
    normalizedFilter(filters.archiveStatus) ||
    normalizedFilter(filters.dateFrom) ||
    normalizedFilter(filters.dateTo)
  );
}

function shanghaiDayStart(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null;
  const parsed = Date.parse(`${value}T00:00:00+08:00`);
  return Number.isNaN(parsed) ? null : parsed;
}

function shanghaiDayEnd(value: string): number | null {
  const start = shanghaiDayStart(value);
  return start === null ? null : start + 24 * 60 * 60 * 1000 - 1;
}

@Injectable()
export class ArchiveService {
  constructor(private readonly prisma: PrismaService) {}

  async listRecent(
    rawLimit?: string | number,
    visibleProjectIds?: string[],
    filters: ArchiveListFilters = {},
    actorUserId?: string
  ) {
    const take = this.limit(rawLimit);
    const scanTake = hasArchiveFilters(filters) ? Math.max(take, 200) : take;
    const projectAccess = actorUserId
      ? await this.resolveArchiveProjectAccess(actorUserId, visibleProjectIds)
      : null;
    const effectiveProjectIds = projectAccess
      ? projectAccess.contractArchiveProjectIds
      : visibleProjectIds;
    if (projectAccess && effectiveProjectIds && effectiveProjectIds.length === 0) {
      return {
        rows: [],
        summary: {
          total: 0,
          contractArchives: 0,
          settlementArchives: 0,
          paymentFiles: 0,
          pending: 0
        }
      };
    }
    const visibleProjectSet = effectiveProjectIds ? new Set(effectiveProjectIds) : null;
    const fullArchiveProjectSet = projectAccess
      ? new Set(projectAccess.fullArchiveProjectIds)
      : null;
    const visibleTakeoverIds = await this.findVisibleContractTakeoverIds(effectiveProjectIds);
    const archiveRecordWhere = effectiveProjectIds
      ? {
          OR: [
            { businessType: { not: "contract_takeover" } },
            ...(visibleTakeoverIds.length
              ? [{ businessType: "contract_takeover", businessId: { in: visibleTakeoverIds } }]
              : [])
          ]
        }
      : undefined;
    const emptySpotResult = {
      pdfDocuments: [],
      paymentExecutions: [],
      paymentInvoices: [],
      invoiceRecords: [],
      noInvoiceConfirmations: [],
      invoiceExceptionConfirmations: [],
      versions: [],
      procurements: [],
      payments: [],
      receipts: []
    };
    const [contractArchives, signedChangeAppendices, settlementArchives, rawPaymentVouchers, archiveRecords, spotArchives] =
      await Promise.all([
        this.prisma.contractArchiveFile.findMany({ take: scanTake, orderBy: { createdAt: "desc" } }),
        this.findSignedChangeAppendices(scanTake),
        this.prisma.settlementArchiveFile.findMany({ take: scanTake, orderBy: { createdAt: "desc" } }),
        this.prisma.paymentExecution.findMany({ take: scanTake, orderBy: { createdAt: "desc" } }),
        this.prisma.archiveRecord.findMany({
          take: scanTake,
          orderBy: { createdAt: "desc" },
          ...(archiveRecordWhere ? { where: archiveRecordWhere } : {})
        }),
        projectAccess && projectAccess.fullArchiveProjectIds.length === 0
          ? Promise.resolve(emptySpotResult)
          : this.findSpotArchives(
              scanTake,
              projectAccess ? projectAccess.fullArchiveProjectIds : effectiveProjectIds
            )
      ]);
    const paymentVouchers = await Promise.all(rawPaymentVouchers.map(async row=>({...row,voucherFileId:await paymentExecutionVoucherFileId(this.prisma,row)})));
    const governedSettlementEvidence = await this.findGovernedSettlementEvidence(
      effectiveProjectIds,
      take
    );
    const governedEvidenceFileIds = new Set(
      governedSettlementEvidence.map((row) => row.fileId)
    );

    const newParentIds = contractArchives.filter(row => row.archiveProtocolVersion === 2).map(row => row.id);
    const evidence = newParentIds.length ? await this.prisma.contractArchiveEvidenceFile.findMany({ where: { archiveFileId: { in: newParentIds } }, orderBy: [{ archiveFileId: "asc" }, { displayOrder: "asc" }] }) : [];
    const contractArchiveRefs: Array<{ parent: typeof contractArchives[number]; fileId: string; evidence?: typeof evidence[number] }> = [];
    for (const parent of contractArchives) {
      if (parent.archiveProtocolVersion === 2) {
        const children = evidence.filter(child => child.archiveFileId === parent.id).sort((a, b) => a.displayOrder - b.displayOrder);
        if (parent.fileId !== null || !children.length || children.some((child, index) => child.contractVersionId !== parent.contractVersionId || child.displayOrder !== index)) throw new BadRequestException("合同归档原件清单不完整，请核对资料");
        for (const child of children) contractArchiveRefs.push({ parent, evidence: child, fileId: child.fileId });
      } else {
        if (!parent.fileId) throw new BadRequestException("原合同归档记录缺少文件，请核对资料");
        contractArchiveRefs.push({ parent, fileId: parent.fileId });
      }
    }

    const contractVersionIds = [
      ...contractArchives.map((row) => row.contractVersionId),
      ...signedChangeAppendices.map((row) => row.contractVersionId),
      ...archiveRecords
        .filter((row) => row.businessType === "contract_version")
        .map((row) => row.businessId)
    ];
    const settlementIds = [
      ...settlementArchives.map((row) => row.settlementId),
      ...archiveRecords.filter((row) => row.businessType === "settlement").map((row) => row.businessId)
    ];
    const paymentIds = [
      ...paymentVouchers.map((row) => row.paymentRequestId),
      ...archiveRecords
        .filter((row) => row.businessType === "payment_request")
        .map((row) => row.businessId)
    ];
    const expenseIds = archiveRecords
      .filter((row) => row.businessType === "project_expense_request")
      .map((row) => row.businessId);
    const takeoverIds = archiveRecords
      .filter((row) => row.businessType === "contract_takeover")
      .map((row) => row.businessId);
    const fileIds = [
      ...contractArchiveRefs.map((ref) => ref.fileId),
      ...signedChangeAppendices.map((row) => row.fileId),
      ...settlementArchives.map((row) => row.fileId),
      ...paymentVouchers.map((row) => row.voucherFileId),
      ...archiveRecords.map((row) => row.fileId),
      ...spotArchives.pdfDocuments.map((row) => row.fileId),
      ...spotArchives.paymentExecutions.map((row) => row.voucherFileId),
      ...spotArchives.paymentInvoices.map((row) => row.fileId),
      ...spotArchives.invoiceRecords.map((row) => row.fileId),
      ...spotArchives.noInvoiceConfirmations.map((row) => row.proofFileId),
      ...spotArchives.invoiceExceptionConfirmations.map(
        (row) => row.proofFileId
      )
    ].filter((fileId): fileId is string => Boolean(fileId));
    const userIds = [
      ...contractArchives.flatMap((row) => [row.uploadedByUserId, row.confirmedByUserId]),
      ...signedChangeAppendices.flatMap((row) => [row.uploadedByUserId, row.confirmedByUserId]),
      ...settlementArchives.flatMap((row) => [row.uploadedByUserId, row.confirmedByUserId]),
      ...paymentVouchers.map((row) => row.executedByUserId),
      ...spotArchives.paymentExecutions.map((row) => row.executedByUserId),
      ...spotArchives.paymentInvoices.map((row) => row.uploadedByUserId),
      ...spotArchives.invoiceRecords.map((row) => row.uploadedByUserId),
      ...spotArchives.noInvoiceConfirmations.flatMap((row) => [
        row.submittedByUserId,
        row.reviewedByUserId
      ]),
      ...spotArchives.invoiceExceptionConfirmations.flatMap((row) => [
        row.submittedByUserId,
        row.reviewedByUserId
      ])
    ].filter(Boolean) as string[];

    const [contractVersions, settlements, payments, expenses, takeovers, files, users] = await Promise.all([
      this.findContractVersions(contractVersionIds),
      this.findSettlements(settlementIds),
      this.findPayments(paymentIds),
      this.findProjectExpenses(expenseIds),
      this.findContractTakeovers(takeoverIds),
      this.findFiles(fileIds),
      this.findUsers(userIds)
    ]);
    const contracts = await this.findContracts([
      ...contractVersions.map((row) => row.contractId),
      ...takeovers.map((row) => row.contractId)
    ]);
    const projects = await this.findProjects([
      ...contracts.map((row) => row.projectId),
      ...settlements.map((row) => row.projectId),
      ...payments.map((row) => row.projectId),
      ...expenses.map((row) => row.projectId),
      ...takeovers.map((row) => row.projectId),
      ...spotArchives.procurements.map((row) => row.projectId),
      ...spotArchives.payments.map((row) => row.projectId)
    ]);

    const detailVersions=await this.findContractVersions([
      ...settlements.map(s=>s.contractVersionId),
      ...payments.map(p=>p.contractVersionId).filter((id): id is string => typeof id === "string" && id.length > 0)
    ]);
    const versionById = new Map([...contractVersions,...detailVersions].map((row) => [row.id, row]));
    const contractById = new Map(contracts.map((row) => [row.id, row]));
    const settlementById = new Map(settlements.map((row) => [row.id, row]));
    const paymentById = new Map(payments.map((row) => [row.id, row]));
    const expenseById = new Map(expenses.map((row) => [row.id, row]));
    const takeoverById = new Map(takeovers.map((row) => [row.id, row]));
    const projectById = new Map(projects.map((row) => [row.id, row]));
    const fileById = new Map(files.map((row) => [row.id, row]));
    const extraUploaderIds = [
      ...new Set(
        files
          .map((file) => file.uploadedByUserId)
          .filter((id): id is string => typeof id === "string" && id.length > 0 && !users.some((u) => u.id === id))
      )
    ];
    const extraUploaders = extraUploaderIds.length ? await this.findUsers(extraUploaderIds) : [];
    const userById = new Map([...users, ...extraUploaders].map((row) => [row.id, row]));
    const spotVersionById = new Map(spotArchives.versions.map((row) => [row.id, row]));
    const spotProcurementById = new Map(
      spotArchives.procurements.map((row) => [row.id, row])
    );
    const spotPaymentById = new Map(spotArchives.payments.map((row) => [row.id, row]));
    const spotReceiptById = new Map(
      spotArchives.receipts.map((row) => [row.id, row])
    );

    const paymentIdsToCheck = [
      ...paymentVouchers
        .map((row) => paymentById.get(row.paymentRequestId))
        .filter((payment): payment is NonNullable<typeof payment> => Boolean(payment)),
      ...archiveRecords
        .filter((row) => row.businessType === "payment_request")
        .map((row) => paymentById.get(row.businessId))
        .filter((payment): payment is NonNullable<typeof payment> => Boolean(payment))
    ];
    const settlementItemsToCheck = [
      ...settlementArchives
        .map((row) => settlementById.get(row.settlementId))
        .filter((settlement): settlement is NonNullable<typeof settlement> => Boolean(settlement)),
      ...archiveRecords
        .filter((row) => row.businessType === "settlement")
        .map((row) => settlementById.get(row.businessId))
        .filter((settlement): settlement is NonNullable<typeof settlement> => Boolean(settlement)),
      ...governedSettlementEvidence.map((row) => ({
        id: row.settlementId,
        projectId: row.projectId,
        preparedByUserId: row.preparedByUserId
      }))
    ];
    const [readablePaymentVoucherIds, readableSettlementIds] =
      actorUserId && projectAccess
        ? await Promise.all([
            sensitiveBusinessReadAllowedBatch(
              this.prisma,
              "payment_request",
              actorUserId,
              paymentIdsToCheck.map((payment) => ({
                businessId: payment.id,
                roleKeys: [
                  ...projectAccess.globalRoleKeys,
                  ...(projectAccess.projectRolesByProject.get(payment.projectId) ?? [])
                ]
              }))
            ),
            sensitiveBusinessReadAllowedBatch(
              this.prisma,
              "settlement",
              actorUserId,
              settlementItemsToCheck.map((settlement) => ({
                businessId: settlement.id,
                preparedByUserId: settlement.preparedByUserId,
                roleKeys: [
                  ...projectAccess.globalRoleKeys,
                  ...(projectAccess.projectRolesByProject.get(settlement.projectId) ?? [])
                ]
              }))
            )
          ])
        : [null, null];

    const rows = [
      ...contractArchiveRefs.map(({ parent: row, fileId, evidence: child }) => {
        const file = fileById.get(fileId);
        if (child && (!file || file.mimeType !== child.mimeType || file.sizeBytes !== child.sizeBytes || file.contentSha256 !== child.contentSha256)) throw new BadRequestException("归档原件身份与冻结资料不一致，请核对原件");
        const version = versionById.get(row.contractVersionId);
        const contract = version ? contractById.get(version.contractId) : null;
        const canDownload = row.status === "confirmed" || Boolean(row.confirmedAt);
        return {
          projectId: contract?.projectId,
          contractId: contract?.id,
          contractNo: contract?.code ?? contract?.temporaryCode ?? "",
          contractName: contract?.name ?? "",
          counterpartyName: contract?.counterparty ?? "",
          id: child ? `contract-evidence-${child.id}` : `contract-${row.id}`,
          ...(child ? { archiveRecordId: row.id, archiveProtocolVersion: 2 as const, evidenceId: child.id, displayOrder: child.displayOrder } : {}),
          contractRelationshipLabel:CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(version??{})],
          documentNo: child ? this.contractArchiveNumber(row.authoritySnapshot, contract?.code) : row.id,
          fileId,
          fileSizeBytes: file?.sizeBytes ?? 0,
          documentType: "合同归档件",
          businessRef: this.contractRef(contract, version),
          targetPath: contract?.id ? `/合同管理/${encodeURIComponent(contract.id)}` : null,
          project: this.projectName(projectById, contract?.projectId),
          fileSource: this.fileName(fileById, fileId),
          archiveStatus: this.statusLabel(row.status),
          statusTone: this.statusTone(row.status),
          uploadDepartment: "合同部",
          uploadedByName: userById.get(row.uploadedByUserId)?.name ?? "—",
          confirmedBy: row.confirmedByUserId ? userById.get(row.confirmedByUserId)?.name ?? "确认人未读取" : "-",
          lastAction: this.date(row.confirmedAt ?? row.createdAt),
          canDownload,
          disabledReason: canDownload ? null : "归档确认后开放下载",
          createdAt: row.createdAt
        };
      }),
      ...signedChangeAppendices.flatMap((row) => {
        const version = versionById.get(row.contractVersionId);
        const contract = version ? contractById.get(version.contractId) : null;
        if (contract && "voidedAt" in contract && contract.voidedAt) return [];
        const file = fileById.get(row.fileId);
        const storageAvailable =
          Boolean(file) && (file!.storageStatus === undefined || file!.storageStatus === "active");
        return [{
          projectId: contract?.projectId,
          contractId: contract?.id,
          contractNo: contract?.code ?? contract?.temporaryCode ?? "",
          contractName: contract?.name ?? "",
          counterpartyName: contract?.counterparty ?? "",
          id: `contract-signed-change-${row.id}`,
          contractRelationshipLabel: CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(version ?? {})],
          documentNo: row.id,
          fileId: row.fileId,
          fileSizeBytes: file?.sizeBytes ?? 0,
          documentType: "合同补充协议原件",
          businessRef: this.contractRef(contract, version),
          targetPath: contract?.id ? `/合同管理/${encodeURIComponent(contract.id)}?signedChange=1` : null,
          project: this.projectName(projectById, contract?.projectId),
          fileSource: this.fileName(fileById, row.fileId),
          archiveStatus: storageAvailable ? "已复核归档" : "文件暂不可用",
          statusTone: (storageAvailable ? "success" : "warning") as ArchiveTone,
          uploadDepartment: "合同部",
          uploadedByName: userById.get(row.uploadedByUserId)?.name ?? "—",
          confirmedBy: row.confirmedByUserId
            ? userById.get(row.confirmedByUserId)?.name ?? "确认人未读取"
            : "-",
          lastAction: this.date(row.confirmedAt ?? row.createdAt),
          canDownload: storageAvailable,
          disabledReason: storageAvailable ? null : "文件当前不可用，请联系管理员处理",
          createdAt: row.confirmedAt ?? row.createdAt
        }];
      }),
      ...settlementArchives.flatMap((row) => {
        const settlement = settlementById.get(row.settlementId);
        if (settlement?.governanceVersion === 1) return [];
        const confirmed = row.status === "confirmed" || Boolean(row.confirmedAt);
        const allowedToDownloadSettlement =
          !readableSettlementIds ||
          (settlement ? readableSettlementIds.has(settlement.id) : false);
        const canDownload = confirmed && allowedToDownloadSettlement;
        const settlementContract = settlement
          ? contractById.get(versionById.get(settlement.contractVersionId)?.contractId ?? "")
          : null;
        return [{
          projectId: settlement?.projectId,
          contractId: settlementContract?.id,
          contractNo: settlementContract?.code ?? settlementContract?.temporaryCode ?? "",
          contractName: settlementContract?.name ?? "",
          counterpartyName: settlementContract?.counterparty ?? "",
          id: `settlement-${row.id}`,
          contractRelationshipLabel:CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(versionById.get(settlement?.contractVersionId??"")??{})],
          documentNo: row.id,
          fileId: row.fileId,
          fileSizeBytes: fileById.get(row.fileId)?.sizeBytes ?? 0,
          documentType: "结算归档件",
          businessRef: settlement ? `${settlement.code} / ${settlement.periodLabel}` : row.settlementId,
          targetPath: `/结算管理/${encodeURIComponent(row.settlementId)}`,
          project: this.projectName(projectById, settlement?.projectId),
          fileSource: this.fileName(fileById, row.fileId),
          archiveStatus: this.statusLabel(row.status),
          statusTone: this.statusTone(row.status),
          uploadDepartment: "合同部",
          uploadedByName: userById.get(row.uploadedByUserId)?.name ?? "—",
          confirmedBy: row.confirmedByUserId ? userById.get(row.confirmedByUserId)?.name ?? "确认人未读取" : "-",
          lastAction: this.date(row.confirmedAt ?? row.createdAt),
          canDownload,
          disabledReason: !confirmed
            ? "归档确认后开放下载"
            : !allowedToDownloadSettlement
              ? "当前岗位仅可查看记录，暂不支持下载该结算归档件"
              : null,
          createdAt: row.createdAt
        }];
      }),
      ...governedSettlementEvidence.map((row) => {
        const allowedToDownloadEvidence =
          !readableSettlementIds || readableSettlementIds.has(row.settlementId);
        const canDownload = row.canDownload && allowedToDownloadEvidence;
        return {
          ...row,
          canDownload,
          disabledReason: !row.canDownload
            ? row.disabledReason
            : !allowedToDownloadEvidence
              ? "当前岗位仅可查看记录，暂不支持下载该结算归档件"
              : null
        };
      }),
      ...paymentVouchers.map((row) => {
        const payment = paymentById.get(row.paymentRequestId);
        const paymentContract = payment?.contractVersionId
          ? contractById.get(versionById.get(payment.contractVersionId)?.contractId ?? "")
          : null;
        const voucherFile = row.voucherFileId ? fileById.get(row.voucherFileId) : null;
        const storageAvailable =
          Boolean(row.voucherFileId) &&
          (!voucherFile || voucherFile.storageStatus === undefined || voucherFile.storageStatus === "active");
        const allowedToDownloadVoucher =
          !readablePaymentVoucherIds ||
          (payment ? readablePaymentVoucherIds.has(payment.id) : false);
        const canDownload = storageAvailable && allowedToDownloadVoucher;
        return {
          projectId: payment?.projectId,
          contractId: paymentContract?.id,
          contractNo: paymentContract?.code ?? paymentContract?.temporaryCode ?? "",
          contractName: paymentContract?.name ?? "",
          counterpartyName: paymentContract?.counterparty ?? "",
          id: `voucher-${row.id}`,
          contractRelationshipLabel:CONTRACT_RELATIONSHIP_LABELS[downstreamContractRelationship(versionById.get(payment?.contractVersionId??"")??{})],
          documentNo: row.voucherFileId ?? "凭证待补充",
          fileId: row.voucherFileId,
          fileSizeBytes: row.voucherFileId ? fileById.get(row.voucherFileId)?.sizeBytes ?? 0 : 0,
          documentType: "付款凭证",
          businessRef: payment?.code ?? row.paymentRequestId,
          targetPath: `/付款管理/${encodeURIComponent(row.paymentRequestId)}`,
          project: this.projectName(projectById, payment?.projectId),
          fileSource: row.voucherFileId ? this.fileName(fileById, row.voucherFileId) : "实付已登记，凭证待补充",
          archiveStatus: row.voucherFileId ? "已上传" : "待补充",
          statusTone: (row.voucherFileId ? "success" : "warning") as ArchiveTone,
          uploadDepartment: "财务部",
          uploadedByName: userById.get(row.executedByUserId)?.name ?? "—",
          confirmedBy: userById.get(row.executedByUserId)?.name ?? "经办人未读取",
          lastAction: this.date(row.createdAt),
          canDownload,
          disabledReason: !row.voucherFileId
            ? "实付已登记，凭证待补充"
            : !storageAvailable
              ? "凭证文件不可用"
              : !allowedToDownloadVoucher
                ? "当前岗位仅可查看记录，暂不支持下载该付款凭证"
                : null,
          createdAt: row.createdAt
        };
      }),
      ...archiveRecords
        .filter(
          (row) =>
            row.businessType !== "settlement" ||
            !governedEvidenceFileIds.has(row.fileId)
        )
        .map((row) => {
        const ref = this.businessRef(row.businessType, row.businessId, {
          versionById,
          contractById,
          settlementById,
          paymentById,
          expenseById,
          takeoverById
        });
        const recordTakeover =
          row.businessType === "contract_takeover" ? takeoverById.get(row.businessId) : undefined;
        const recordContractVersionId =
          row.businessType === "contract_version"
            ? row.businessId
            : row.businessType === "settlement"
              ? settlementById.get(row.businessId)?.contractVersionId
              : row.businessType === "payment_request"
                ? paymentById.get(row.businessId)?.contractVersionId
                : undefined;
        const recordContract = recordTakeover
          ? contractById.get(recordTakeover.contractId)
          : recordContractVersionId
            ? contractById.get(versionById.get(recordContractVersionId)?.contractId ?? "")
            : undefined;
        const archiveProjectId = this.archiveProjectId(row.businessType, row.businessId, {
          versionById,
          contractById,
          settlementById,
          paymentById,
          expenseById,
          takeoverById
        });
        const archiveTargetPath = this.resolveArchiveRecordTargetPath(
          row.businessType,
          row.businessId,
          archiveProjectId,
          recordContract?.id
        );
        const isPaymentArchiveRecord = row.businessType === "payment_request";
        const isSettlementArchiveRecord = row.businessType === "settlement";
        const allowedToDownloadPayment =
          !isPaymentArchiveRecord ||
          !readablePaymentVoucherIds ||
          readablePaymentVoucherIds.has(row.businessId);
        const allowedToDownloadSettlement =
          !isSettlementArchiveRecord ||
          !readableSettlementIds ||
          readableSettlementIds.has(row.businessId);
        const canDownload = allowedToDownloadPayment && allowedToDownloadSettlement;
        return {
          archiveDomain: (CONTRACT_CHAIN_ARCHIVE_BUSINESS_TYPES.has(row.businessType)
            ? "contract_chain"
            : "non_contract") as ArchiveDomain,
          projectId: archiveProjectId,
          contractId: recordContract?.id,
          contractNo: recordContract?.code ?? recordContract?.temporaryCode ?? "",
          contractName: recordContract?.name ?? "",
          counterpartyName: recordContract?.counterparty ?? "",
          id: `archive-${row.id}`,
          documentNo: row.id,
          fileId: row.fileId,
          fileSizeBytes: fileById.get(row.fileId)?.sizeBytes ?? 0,
          documentType: this.archiveType(row.businessType, expenseById.get(row.businessId)),
          businessRef: ref,
          targetPath: archiveTargetPath,
          project: this.archiveProject(row.businessType, row.businessId, {
            versionById,
            contractById,
            settlementById,
            paymentById,
            expenseById,
            takeoverById,
            projectById
          }),
          fileSource: this.fileName(fileById, row.fileId),
          archiveStatus: "已入库",
          statusTone: "success" as ArchiveTone,
          uploadDepartment: this.departmentLabel(row.departmentScope),
          confirmedBy: "-",
          lastAction: this.date(row.createdAt),
          canDownload,
          disabledReason: canDownload
            ? null
            : !allowedToDownloadSettlement
              ? "当前岗位仅可查看记录，暂不支持下载该结算档案"
              : "当前岗位仅可查看记录，暂不支持下载该付款档案",
          createdAt: row.createdAt
        };
      }),
      ...spotArchives.pdfDocuments.flatMap((row) => {
        if (row.businessType === "spot_procurement_receipt") {
          const receipt = spotReceiptById.get(row.businessId);
          const procurement = receipt
            ? spotProcurementById.get(receipt.procurementId)
            : undefined;
          if (!receipt || !procurement) return [];
          return [
            {
              projectId: receipt.projectId,
              id: `spot-pdf-${row.id}`,
              documentNo: row.id,
              fileId: row.fileId,
              fileSizeBytes: fileById.get(row.fileId)?.sizeBytes ?? 0,
              documentType: "项目零星材料历史收货单",
              businessRef: procurement.code,
              targetPath: `/零星采购/${encodeURIComponent(procurement.id)}`,
              project: this.projectName(projectById, receipt.projectId),
              fileSource: this.fileName(fileById, row.fileId),
              archiveStatus:
                receipt.status === "locked"
                  ? "采购已办结"
                  : "收货复核已通过",
              statusTone: "success" as ArchiveTone,
              uploadDepartment: "物资部",
              confirmedBy: "-",
              lastAction: this.date(row.createdAt),
              canDownload: true,
              disabledReason: null,
              createdAt: row.createdAt
            }
          ];
        }
        if (row.businessType === "spot_procurement_version") {
          const version = spotVersionById.get(row.businessId);
          const procurement = version
            ? spotProcurementById.get(version.procurementId)
            : undefined;
          if (!version || !procurement) return [];
          return [
            {
              projectId: procurement.projectId,
              id: `spot-pdf-${row.id}`,
              documentNo: row.id,
              fileId: row.fileId,
              fileSizeBytes: fileById.get(row.fileId)?.sizeBytes ?? 0,
              documentType: "零星采购申请审批单",
              businessRef: procurement.code,
              targetPath: `/零星采购/${encodeURIComponent(procurement.id)}`,
              project: this.projectName(projectById, procurement.projectId),
              fileSource: this.fileName(fileById, row.fileId),
              archiveStatus: this.spotApprovedArchiveStatus(version.status),
              statusTone: "success" as ArchiveTone,
              uploadDepartment: "物资部",
              confirmedBy: "-",
              lastAction: this.date(row.createdAt),
              canDownload: true,
              disabledReason: null,
              createdAt: row.createdAt
            }
          ];
        }
        const payment = spotPaymentById.get(row.businessId);
        if (!payment) return [];
        return [
          {
            projectId: payment.projectId,
            id: `spot-pdf-${row.id}`,
            documentNo: row.id,
            fileId: row.fileId,
            fileSizeBytes: fileById.get(row.fileId)?.sizeBytes ?? 0,
            documentType: "零星材料付款审批单",
            businessRef: payment.code,
            targetPath: `/零星材料付款/${encodeURIComponent(payment.id)}`,
            project: this.projectName(projectById, payment.projectId),
            fileSource: this.fileName(fileById, row.fileId),
            archiveStatus: this.spotApprovedArchiveStatus(payment.status),
            statusTone: "success" as ArchiveTone,
            uploadDepartment: "财务部",
            confirmedBy: "-",
            lastAction: this.date(row.createdAt),
            canDownload: true,
            disabledReason: null,
            createdAt: row.createdAt
          }
        ];
      }),
      ...spotArchives.paymentExecutions.flatMap((row) => {
        const payment = spotPaymentById.get(row.paymentId);
        if (!payment || !row.voucherFileId) return [];
        return [
          {
            projectId: payment.projectId,
            id: `spot-voucher-${row.id}`,
            documentNo: row.voucherFileId,
            fileId: row.voucherFileId,
            fileSizeBytes: fileById.get(row.voucherFileId)?.sizeBytes ?? 0,
            documentType: "零星材料付款凭证",
            businessRef: payment.code,
            targetPath: `/零星材料付款/${encodeURIComponent(payment.id)}`,
            project: this.projectName(projectById, payment.projectId),
            fileSource: this.fileName(fileById, row.voucherFileId),
            archiveStatus: "已上传",
            statusTone: "success" as ArchiveTone,
            uploadDepartment: "财务部",
            confirmedBy: userById.get(row.executedByUserId)?.name ?? "经办人未读取",
            lastAction: this.date(row.createdAt),
            canDownload: true,
            disabledReason: null,
            createdAt: row.createdAt
          }
        ];
      }),
      ...spotArchives.paymentInvoices.flatMap((row) => {
        const payment = spotPaymentById.get(row.paymentId);
        if (!payment) return [];
        return [
          {
            projectId: payment.projectId,
            id: `spot-payment-invoice-${row.id}`,
            documentNo: row.id,
            fileId: row.fileId,
            fileSizeBytes: fileById.get(row.fileId)?.sizeBytes ?? 0,
            documentType: "零星材料付款发票",
            businessRef: payment.code,
            targetPath: `/零星材料付款/${encodeURIComponent(payment.id)}`,
            project: this.projectName(projectById, payment.projectId),
            fileSource: this.fileName(fileById, row.fileId),
            archiveStatus: "已上传",
            statusTone: "success" as ArchiveTone,
            uploadDepartment: "经办/财务",
            confirmedBy:
              userById.get(row.uploadedByUserId)?.name ?? "上传人未读取",
            lastAction: this.date(row.createdAt),
            canDownload: true,
            disabledReason: null,
            createdAt: row.createdAt
          }
        ];
      }),
      ...spotArchives.invoiceRecords.flatMap((row) => {
        const procurement = row.sourceProcurementId
          ? spotProcurementById.get(row.sourceProcurementId)
          : undefined;
        if (!procurement) return [];
        return [
          {
            projectId: row.projectId,
            id: `spot-invoice-${row.id}`,
            documentNo: row.id,
            fileId: row.fileId,
            fileSizeBytes: fileById.get(row.fileId)?.sizeBytes ?? 0,
            documentType: "零星采购发票",
            businessRef: procurement.code,
            targetPath: `/零星采购/${encodeURIComponent(procurement.id)}`,
            project: this.projectName(projectById, row.projectId),
            fileSource: this.fileName(fileById, row.fileId),
            archiveStatus: "有效发票",
            statusTone: "success" as ArchiveTone,
            uploadDepartment: "财务部",
            confirmedBy:
              userById.get(row.uploadedByUserId)?.name ?? "上传人未读取",
            lastAction: this.date(row.createdAt),
            canDownload: true,
            disabledReason: null,
            createdAt: row.createdAt
          }
        ];
      }),
      ...spotArchives.noInvoiceConfirmations.flatMap((row) => {
        const procurement = spotProcurementById.get(row.procurementId);
        if (!procurement) return [];
        return [
          {
            projectId: row.projectId,
            id: `spot-no-invoice-${row.id}`,
            documentNo: row.id,
            fileId: row.proofFileId,
            fileSizeBytes: fileById.get(row.proofFileId)?.sizeBytes ?? 0,
            documentType: "零星采购无票替代证明",
            businessRef: procurement.code,
            targetPath: `/零星采购/${encodeURIComponent(procurement.id)}`,
            project: this.projectName(projectById, row.projectId),
            fileSource: this.fileName(fileById, row.proofFileId),
            archiveStatus: "无票已确认",
            statusTone: "success" as ArchiveTone,
            uploadDepartment: "财务部",
            confirmedBy: row.reviewedByUserId
              ? userById.get(row.reviewedByUserId)?.name ?? "确认人未读取"
              : "确认人未读取",
            lastAction: this.date(row.reviewedAt ?? row.createdAt),
            canDownload: true,
            disabledReason: null,
            createdAt: row.reviewedAt ?? row.createdAt
          }
        ];
      }),
      ...spotArchives.invoiceExceptionConfirmations.flatMap((row) => {
        const procurement = spotProcurementById.get(row.procurementId);
        if (!procurement) return [];
        return [
          {
            projectId: row.projectId,
            id: `spot-invoice-exception-${row.id}`,
            documentNo: row.id,
            fileId: row.proofFileId,
            fileSizeBytes: fileById.get(row.proofFileId)?.sizeBytes ?? 0,
            documentType: "零星采购票据异常证明",
            businessRef: procurement.code,
            targetPath: `/零星采购/${encodeURIComponent(procurement.id)}`,
            project: this.projectName(projectById, row.projectId),
            fileSource: this.fileName(fileById, row.proofFileId),
            archiveStatus: "票据异常已确认",
            statusTone: "success" as ArchiveTone,
            uploadDepartment: "财务部",
            confirmedBy: row.reviewedByUserId
              ? userById.get(row.reviewedByUserId)?.name ?? "确认人未读取"
              : "确认人未读取",
            lastAction: this.date(row.reviewedAt ?? row.createdAt),
            canDownload: true,
            disabledReason: null,
            createdAt: row.reviewedAt ?? row.createdAt
          }
        ];
      })
    ];
    const spotProcurementByCode = new Map(
      spotArchives.procurements.map((procurement) => [procurement.code, procurement])
    );
    type AssembledArchiveRow = (typeof rows)[number];
    const rowContractNo = (row: AssembledArchiveRow) =>
      "contractNo" in row && typeof row.contractNo === "string" ? row.contractNo : "";
    const rowContractName = (row: AssembledArchiveRow) =>
      "contractName" in row && typeof row.contractName === "string" ? row.contractName : "";
    const rowCounterpartyName = (row: AssembledArchiveRow) =>
      "counterpartyName" in row && typeof row.counterpartyName === "string"
        ? row.counterpartyName
        : spotProcurementByCode.get(row.businessRef)?.supplierNameSnapshot ?? "";
    const rowUploadedByName = (row: AssembledArchiveRow) => {
      if ("uploadedByName" in row && typeof row.uploadedByName === "string" && row.uploadedByName.trim()) {
        return row.uploadedByName;
      }
      const fileUploaderId = row.fileId ? fileById.get(row.fileId)?.uploadedByUserId : undefined;
      if (fileUploaderId) {
        return userById.get(fileUploaderId)?.name ?? "—";
      }
      return "—";
    };
    const filterText = {
      project: normalizedFilter(filters.project),
      contract: normalizedFilter(filters.contract),
      counterparty: normalizedFilter(filters.counterparty),
      keyword: normalizedFilter(filters.keyword),
      documentType: normalizedFilter(filters.documentType),
      archiveStatus: normalizedFilter(filters.archiveStatus)
    };
    const dateFrom = filters.dateFrom ? shanghaiDayStart(filters.dateFrom) : null;
    const dateTo = filters.dateTo ? shanghaiDayEnd(filters.dateTo) : null;
    const matchesFilters = (row: AssembledArchiveRow) => {
      const contractText = `${rowContractNo(row)} ${rowContractName(row)}`.toLowerCase();
      const counterparty = rowCounterpartyName(row).toLowerCase();
      const uploader = rowUploadedByName(row).toLowerCase();
      const keywordMatches =
        !filterText.keyword ||
        [
          row.documentNo,
          row.businessRef,
          row.project,
          row.fileSource,
          row.documentType,
          contractText,
          counterparty,
          uploader
        ].some((value) => value.toLowerCase().includes(filterText.keyword));
      const created = row.createdAt.getTime();
      return (
        (!filterText.project || row.project.toLowerCase().includes(filterText.project)) &&
        (!filterText.contract || contractText.includes(filterText.contract)) &&
        (!filterText.counterparty || counterparty.includes(filterText.counterparty)) &&
        (!filterText.documentType || row.documentType.toLowerCase().includes(filterText.documentType)) &&
        (!filterText.archiveStatus || row.archiveStatus.toLowerCase().includes(filterText.archiveStatus)) &&
        (dateFrom === null || created >= dateFrom) &&
        (dateTo === null || created <= dateTo) &&
        keywordMatches
      );
    };
    const rowArchiveDomain = (row: AssembledArchiveRow): ArchiveDomain => {
      if ("archiveDomain" in row && row.archiveDomain) {
        return row.archiveDomain;
      }
      return row.id.startsWith("spot-") ? "non_contract" : "contract_chain";
    };
    const searchRows = rows
      .filter((row) => {
        if (!visibleProjectSet) {
          if (projectAccess) {
            return rowArchiveDomain(row) === "contract_chain"
              ? projectAccess.hasGlobalContractArchiveRole
              : projectAccess.hasGlobalFullArchiveRole;
          }
          return true;
        }
        if (!row.projectId || !visibleProjectSet.has(row.projectId)) {
          return false;
        }
        if (fullArchiveProjectSet && rowArchiveDomain(row) === "non_contract") {
          return fullArchiveProjectSet.has(row.projectId);
        }
        return true;
      })
      .filter(matchesFilters)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, take)
      .map((row) => ({
        id: row.id,
        ...("contractId" in row && typeof row.contractId === "string" ? { contractId: row.contractId } : {}),
        contractNo: rowContractNo(row),
        contractName: rowContractName(row),
        counterpartyName: rowCounterpartyName(row),
        ...("evidenceId" in row && typeof row.evidenceId === "string" && "archiveRecordId" in row && typeof row.archiveRecordId === "string" && "archiveProtocolVersion" in row && row.archiveProtocolVersion === 2 && "displayOrder" in row && typeof row.displayOrder === "number"
          ? { archiveRecordId: row.archiveRecordId, archiveProtocolVersion: row.archiveProtocolVersion, evidenceId: row.evidenceId, displayOrder: row.displayOrder } : {}),
        contractRelationshipLabel:"contractRelationshipLabel" in row?row.contractRelationshipLabel:row.documentType.includes("合同")||row.documentType.includes("结算")||row.documentType.includes("付款")?"待确认分类":"无合同业务",
        documentNo: row.documentNo,
        fileId: row.fileId,
        mimeType: row.fileId ? fileById.get(row.fileId)?.mimeType ?? "" : "",
        documentType: row.documentType,
        businessRef: row.businessRef,
        targetPath: "targetPath" in row && typeof row.targetPath === "string" ? row.targetPath : null,
        project: row.project,
        fileSource: row.fileSource,
        fileSizeBytes: row.fileSizeBytes,
        createdAt: row.createdAt.toISOString(),
        canDownload: row.canDownload,
        disabledReason: row.disabledReason,
        archiveStatus: row.archiveStatus,
        statusTone: row.statusTone,
        uploadDepartment: row.uploadDepartment,
        uploadedByName: rowUploadedByName(row),
        confirmedBy: row.confirmedBy,
        lastAction: row.lastAction
      }));

    return {
      rows: searchRows,
      summary: {
        total: searchRows.length,
        contractArchives: searchRows.filter((row) => row.documentType.includes("合同")).length,
        settlementArchives: searchRows.filter((row) => row.documentType.includes("结算")).length,
        paymentFiles: searchRows.filter((row) => row.documentType.includes("付款")).length,
        pending: searchRows.filter((row) => row.archiveStatus.includes("待")).length
      }
    };
  }

  private async findSignedChangeAppendices(take: number) {
    const client = (this.prisma as unknown as {
      contractFormalFile?: {
        findMany?: (args: {
          where: {
            purpose: "signed_change_appendix";
            status: "active";
            invalidatedAt: null;
            confirmedAt: { not: null };
            confirmedByUserId: { not: null };
          };
          take: number;
          orderBy: Array<{ confirmedAt: "desc" } | { id: "desc" }>;
          select: {
            id: true;
            contractVersionId: true;
            purpose: true;
            fileId: true;
            status: true;
            invalidatedAt: true;
            uploadedByUserId: true;
            confirmedByUserId: true;
            confirmedAt: true;
            createdAt: true;
          };
        }) => Promise<Array<{
          id: string;
          contractVersionId: string;
          purpose?: string;
          fileId: string;
          status?: string;
          invalidatedAt?: Date | null;
          uploadedByUserId: string;
          confirmedByUserId: string | null;
          confirmedAt: Date | null;
          createdAt: Date;
        }>>;
      };
    }).contractFormalFile;
    if (typeof client?.findMany !== "function") {
      return [];
    }
    const rows = await client.findMany({
      where: {
        purpose: "signed_change_appendix",
        status: "active",
        invalidatedAt: null,
        confirmedAt: { not: null },
        confirmedByUserId: { not: null }
      },
      take,
      orderBy: [{ confirmedAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        contractVersionId: true,
        purpose: true,
        fileId: true,
        status: true,
        invalidatedAt: true,
        uploadedByUserId: true,
        confirmedByUserId: true,
        confirmedAt: true,
        createdAt: true
      }
    });
    return (rows ?? []).filter(
      (row) =>
        (row.purpose === undefined || row.purpose === "signed_change_appendix") &&
        (row.status === undefined || row.status === "active") &&
        (row.invalidatedAt === undefined || row.invalidatedAt === null) &&
        row.confirmedAt != null &&
        Boolean(row.confirmedByUserId)
    );
  }

  private async findGovernedSettlementEvidence(
    visibleProjectIds?: string[],
    take = 100
  ) {
    const client = this.prisma as unknown as {
      settlement?: {
        findMany(args: {
          where: {
            governanceVersion: number;
            projectId?: { in: string[] };
          };
          orderBy: { updatedAt: "desc" };
          take: number;
          select: {
            id: true;
            projectId: true;
            code: true;
            periodLabel: true;
            contractId: true;
            preparedByUserId?: true;
          };
        }): Promise<
          Array<{
            id: string;
            projectId: string;
            code: string;
            periodLabel: string;
            contractId: string;
            preparedByUserId?: string | null;
          }>
        >;
      };
      settlementDraft?: {
        findMany(args: {
          where: { submittedSettlementId: { in: string[] } };
          select: { id: true; submittedSettlementId: true };
        }): Promise<Array<{ id: string; submittedSettlementId: string | null }>>;
      };
      settlementSignedDocument?: {
        findMany(args: {
          where: {
            OR: Array<
              | { settlementId: { in: string[] }; purpose: string; status: string }
              | { settlementDraftId: { in: string[] }; purpose: string; status: string }
            >;
          };
          orderBy: Array<{ createdAt: "desc" } | { id: "desc" }>;
        }): Promise<
          Array<{
            id: string;
            settlementId: string | null;
            settlementDraftId: string | null;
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
      fileObject?: {
        findMany(args: { where: { id: { in: string[] } } }): Promise<
          Array<{
            id: string;
            originalName: string;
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
      project?: {
        findMany(args: { where: { id: { in: string[] } } }): Promise<
          Array<{ id: string; name: string }>
        >;
      };
    };
    if (
      !client.settlement ||
      !client.settlementDraft ||
      !client.settlementSignedDocument ||
      !client.fileObject
    ) {
      return [];
    }

    // Project scope is applied before draft, evidence, file, or user records are read.
    const settlements = await client.settlement.findMany({
      where: {
        governanceVersion: 1,
        ...(visibleProjectIds ? { projectId: { in: visibleProjectIds } } : {})
      },
      orderBy: { updatedAt: "desc" },
      take,
      select: { id: true, projectId: true, contractId: true, code: true, periodLabel: true, preparedByUserId: true }
    });
    if (!settlements.length) return [];
    const settlementIds = settlements.map((settlement) => settlement.id);
    const drafts = await client.settlementDraft.findMany({
      where: { submittedSettlementId: { in: settlementIds } },
      select: { id: true, submittedSettlementId: true }
    });
    const draftIds = drafts.map((draft) => draft.id);
    const documents = await client.settlementSignedDocument.findMany({
      where: {
        OR: [
          {
            settlementId: { in: settlementIds },
            purpose: "final_internal_signed_copy",
            status: "active"
          },
          ...(draftIds.length
            ? [{
                settlementDraftId: { in: draftIds },
                purpose: "counterparty_signed_original",
                status: "active"
              }]
            : [])
        ]
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }]
    });
    if (!documents.length) return [];

    const files = await client.fileObject.findMany({
      where: { id: { in: [...new Set(documents.map((document) => document.fileId))] } }
    });
    const userIds = [
      ...new Set(
        documents
          .flatMap((document) => [document.confirmedByUserId, document.uploadedByUserId, document.generatedByUserId])
          .filter((id): id is string => Boolean(id))
      )
    ];
    const projectIds = [...new Set(settlements.map((settlement) => settlement.projectId))];
    const [users, projects] = await Promise.all([
      client.user && userIds.length
        ? client.user.findMany({ where: { id: { in: userIds } } })
        : Promise.resolve([]),
      client.project && projectIds.length
        ? client.project.findMany({ where: { id: { in: projectIds } } })
        : Promise.resolve([])
    ]);
    const settlementById = new Map(settlements.map((settlement) => [settlement.id, settlement]));
    const settlementIdByDraftId = new Map(
      drafts.flatMap((draft) =>
        draft.submittedSettlementId ? [[draft.id, draft.submittedSettlementId] as const] : []
      )
    );
    const fileById = new Map(files.map((file) => [file.id, file]));
    const userById = new Map(users.map((user) => [user.id, user]));
    const projectById = new Map(projects.map((project) => [project.id, project]));

    return documents.flatMap((document) => {
      const settlementId =
        document.settlementId ??
        (document.settlementDraftId
          ? settlementIdByDraftId.get(document.settlementDraftId)
          : undefined);
      const settlement = settlementId ? settlementById.get(settlementId) : undefined;
      const file = fileById.get(document.fileId);
      if (!settlement || !file) return [];
      const storageAvailable =
        file.storageStatus === undefined || file.storageStatus === "active";
      const generationComplete = ["not_applicable", "completed"].includes(
        document.generationStatus
      );
      const canDownload =
        document.status === "active" && storageAvailable && generationComplete;
      const original = document.purpose === "counterparty_signed_original";
      return [{
        settlementId: settlement.id,
        preparedByUserId: settlement.preparedByUserId ?? null,
        projectId: settlement.projectId,
        contractId: settlement.contractId,
        id: `settlement-evidence-${document.id}`,
        documentNo: document.id,
        fileId: document.fileId,
        fileSizeBytes: file.sizeBytes,
        documentType: original ? "结算乙方签章原件" : "结算我方签名合成件",
        businessRef: `${settlement.code} / ${settlement.periodLabel}`,
        targetPath: `/结算管理/${encodeURIComponent(settlement.id)}`,
        project: projectById.get(settlement.projectId)?.name ?? settlement.projectId,
        fileSource: file.originalName,
        archiveStatus: canDownload
          ? "证据已冻结"
          : storageAvailable
            ? "文件生成中"
            : "文件暂不可用",
        statusTone: canDownload ? "success" as ArchiveTone : "primary" as ArchiveTone,
        uploadDepartment: original ? "合同部" : "系统生成",
        uploadedByName: original
          ? (document.uploadedByUserId ? userById.get(document.uploadedByUserId)?.name ?? "—" : "—")
          : (document.generatedByUserId ? userById.get(document.generatedByUserId)?.name ?? "系统生成" : "系统生成"),
        confirmedBy: document.confirmedByUserId
          ? userById.get(document.confirmedByUserId)?.name ?? "确认人未读取"
          : "-",
        lastAction: this.date(document.confirmedAt ?? document.createdAt),
        canDownload,
        disabledReason: canDownload
          ? null
          : storageAvailable
            ? "文件完成生成后开放下载"
            : "文件当前不可用，请联系管理员处理",
        createdAt: document.createdAt
      }];
    });
  }

  private async findSpotArchives(take: number, visibleProjectIds?: string[]) {
    if (visibleProjectIds && visibleProjectIds.length === 0) {
      return {
        procurements: [],
        versions: [],
        payments: [],
        receipts: [],
        pdfDocuments: [],
        paymentExecutions: [],
        paymentInvoices: [],
        invoiceRecords: [],
        noInvoiceConfirmations: [],
        invoiceExceptionConfirmations: []
      };
    }

    // 资料库最终只返回 take 条。先按真实归档文件/付款凭证时间抓取有界候选，
    // 再反查业务与已通过审批，既避免全表扫描，也不会因旧采购后来补生 PDF 而漏出候选。
    const candidateTake = Math.min(Math.max(take * 4, take), 800);
    const [
      pdfCandidates,
      executionCandidates,
      paymentInvoiceCandidates,
      invoiceCandidates,
      noInvoiceCandidates,
      invoiceExceptionCandidates
    ] = await Promise.all([
      this.prisma.pdfDocument.findMany({
        where: {
          OR: [
            {
              templateKey: {
                in: [
                  SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY,
                  "approval_form"
                ]
              },
              businessType: {
                in: [
                  "spot_procurement_version",
                  "spot_procurement_payment"
                ]
              }
            },
            {
              templateKey:
                SPOT_PROCUREMENT_RECEIPT_PDF_TEMPLATE_KEY,
              businessType: "spot_procurement_receipt"
            }
          ]
        },
        orderBy: { createdAt: "desc" },
        take: candidateTake
      }),
      this.prisma.spotProcurementPaymentExecution.findMany({
        where: { voidedAt: null },
        orderBy: { createdAt: "desc" },
        take: candidateTake
      }),
      this.prisma.spotProcurementPaymentInvoice.findMany({
        where: { status: "active" },
        orderBy: { createdAt: "desc" },
        take: candidateTake,
        select: {
          id: true,
          paymentId: true,
          fileId: true,
          uploadedByUserId: true,
          createdAt: true
        }
      }),
      this.prisma.invoiceRecord.findMany({
        where: {
          status: "active",
          sourceBusinessType: "spot_procurement",
          sourceProcurementId: { not: null },
          ...(visibleProjectIds
            ? { projectId: { in: visibleProjectIds } }
            : {})
        },
        orderBy: { createdAt: "desc" },
        take: candidateTake,
        select: {
          id: true,
          projectId: true,
          fileId: true,
          sourceProcurementId: true,
          uploadedByUserId: true,
          createdAt: true
        }
      }),
      this.prisma.noInvoiceConfirmation.findMany({
        where: {
          status: "confirmed",
          ...(visibleProjectIds
            ? { projectId: { in: visibleProjectIds } }
            : {})
        },
        orderBy: { createdAt: "desc" },
        take: candidateTake,
        select: {
          id: true,
          projectId: true,
          procurementId: true,
          proofFileId: true,
          submittedByUserId: true,
          reviewedByUserId: true,
          reviewedAt: true,
          createdAt: true
        }
      }),
      this.prisma.invoiceExceptionConfirmation.findMany({
        where: {
          status: "confirmed",
          ...(visibleProjectIds
            ? { projectId: { in: visibleProjectIds } }
            : {})
        },
        orderBy: { createdAt: "desc" },
        take: candidateTake,
        select: {
          id: true,
          projectId: true,
          procurementId: true,
          proofFileId: true,
          submittedByUserId: true,
          reviewedByUserId: true,
          reviewedAt: true,
          createdAt: true
        }
      })
    ]);
    const invoiceRecordIds = invoiceCandidates.map((row) => row.id);
    const invoiceLines = invoiceRecordIds.length
      ? await this.prisma.invoiceLine.findMany({
          where: { invoiceRecordId: { in: invoiceRecordIds } },
          select: {
            id: true,
            projectId: true,
            invoiceRecordId: true
          }
        })
      : [];
    const invoiceLineIds = invoiceLines.map((row) => row.id);
    const activeInvoiceAllocations = invoiceLineIds.length
      ? await this.prisma.invoiceAllocation.findMany({
          where: {
            invoiceLineId: { in: invoiceLineIds },
            invalidatedAt: null,
            ...(visibleProjectIds
              ? { projectId: { in: visibleProjectIds } }
              : {})
          },
          select: {
            invoiceLineId: true,
            projectId: true,
            procurementId: true
          }
        })
      : [];
    const invoiceCandidateById = new Map(
      invoiceCandidates.map((row) => [row.id, row])
    );
    const invoiceLineById = new Map(invoiceLines.map((row) => [row.id, row]));
    const invoiceRecordIdsWithActiveAllocation = new Set(
      activeInvoiceAllocations.flatMap((allocation) => {
        const line = invoiceLineById.get(allocation.invoiceLineId);
        const invoice = line
          ? invoiceCandidateById.get(line.invoiceRecordId)
          : undefined;
        return line &&
          invoice &&
          line.projectId === invoice.projectId &&
          allocation.projectId === invoice.projectId &&
          allocation.procurementId === invoice.sourceProcurementId
          ? [invoice.id]
          : [];
      })
    );
    const allocatedInvoiceCandidates = invoiceCandidates.filter((row) =>
      invoiceRecordIdsWithActiveAllocation.has(row.id)
    );
    const versionIds = [
      ...new Set(
        pdfCandidates
          .filter((row) => row.businessType === "spot_procurement_version")
          .map((row) => row.businessId)
      )
    ];
    const paymentIds = [
      ...new Set([
        ...pdfCandidates
          .filter((row) => row.businessType === "spot_procurement_payment")
          .map((row) => row.businessId),
        ...executionCandidates.map((row) => row.paymentId),
        ...paymentInvoiceCandidates.map((row) => row.paymentId)
      ])
    ];
    const receiptIds = [
      ...new Set(
        pdfCandidates
          .filter(
            (row) =>
              row.businessType ===
              "spot_procurement_receipt"
          )
          .map((row) => row.businessId)
      )
    ];
    const [versions, payments, receipts] = await Promise.all([
      versionIds.length
        ? this.prisma.spotProcurementVersion.findMany({
            where: { id: { in: versionIds } },
            select: { id: true, procurementId: true, status: true }
          })
        : Promise.resolve([]),
      paymentIds.length
        ? this.prisma.spotProcurementPayment.findMany({
            where: {
              id: { in: paymentIds },
              ...(visibleProjectIds
                ? { projectId: { in: visibleProjectIds } }
                : {})
            },
            select: {
              id: true,
              projectId: true,
              procurementId: true,
              code: true,
              status: true
            }
          })
        : Promise.resolve([]),
      receiptIds.length
        ? this.prisma.spotProcurementReceipt.findMany({
            where: {
              id: { in: receiptIds },
              ...(visibleProjectIds
                ? { projectId: { in: visibleProjectIds } }
                : {})
            },
            select: {
              id: true,
              projectId: true,
              procurementId: true,
              status: true,
              currentRevisionNo: true
            }
          })
        : Promise.resolve([])
    ]);
    const procurementIds = [
      ...new Set([
        ...versions.map((row) => row.procurementId),
        ...payments.map((row) => row.procurementId),
        ...receipts.map((row) => row.procurementId),
        ...allocatedInvoiceCandidates.flatMap((row) =>
          row.sourceProcurementId ? [row.sourceProcurementId] : []
        ),
        ...noInvoiceCandidates.map((row) => row.procurementId),
        ...invoiceExceptionCandidates.map((row) => row.procurementId)
      ])
    ];
    const procurements = procurementIds.length
      ? await this.prisma.spotProcurement.findMany({
          where: {
            id: { in: procurementIds },
            ...(visibleProjectIds
              ? { projectId: { in: visibleProjectIds } }
              : {})
          },
          select: {
            id: true,
            projectId: true,
            code: true,
            supplierNameSnapshot: true
          }
        })
      : [];
    const visibleProcurementIds = new Set(procurements.map((row) => row.id));
    const procurementById = new Map(procurements.map((row) => [row.id, row]));
    const visibleVersions = versions.filter((row) =>
      visibleProcurementIds.has(row.procurementId)
    );
    const invoiceRecords = allocatedInvoiceCandidates.filter((row) => {
      const procurement = row.sourceProcurementId
        ? procurementById.get(row.sourceProcurementId)
        : undefined;
      return procurement?.projectId === row.projectId;
    });
    const noInvoiceConfirmations = noInvoiceCandidates.filter(
      (row) => procurementById.get(row.procurementId)?.projectId === row.projectId
    );
    const invoiceExceptionConfirmations = invoiceExceptionCandidates.filter(
      (row) => procurementById.get(row.procurementId)?.projectId === row.projectId
    );
    const visibleVersionIds = visibleVersions.map((row) => row.id);
    const visiblePaymentIds = payments.map((row) => row.id);
    const paymentById = new Map(payments.map((row) => [row.id, row]));
    const paymentInvoices = paymentInvoiceCandidates.filter((row) => {
      const payment = paymentById.get(row.paymentId);
      const procurement = payment
        ? procurementById.get(payment.procurementId)
        : undefined;
      return Boolean(payment && procurement && procurement.projectId === payment.projectId);
    });
    const approvedInstances = visibleVersionIds.length || visiblePaymentIds.length
      ? await this.prisma.approvalInstance.findMany({
          where: {
            status: "approved",
            OR: [
              {
                businessType: "spot_procurement_version",
                businessId: { in: visibleVersionIds }
              },
              {
                businessType: "spot_procurement_payment",
                businessId: { in: visiblePaymentIds }
              }
            ]
          },
          orderBy: { updatedAt: "desc" },
          take: candidateTake * 2,
          select: { businessType: true, businessId: true }
        })
      : [];
    const approvedVersionIds = approvedInstances
      .filter((row) => row.businessType === "spot_procurement_version")
      .map((row) => row.businessId);
    const approvedPaymentIds = approvedInstances
      .filter((row) => row.businessType === "spot_procurement_payment")
      .map((row) => row.businessId);
    const approvedBusinessKeys = new Set(
      approvedInstances.map((row) => `${row.businessType}:${row.businessId}`)
    );
    const approvedVersionIdSet = new Set(approvedVersionIds);
    const approvedPaymentIdSet = new Set(approvedPaymentIds);
    const receiptById = new Map(
      receipts.map((row) => [row.id, row])
    );
    const visibleReceiptIds = receipts.map((row) => row.id);
    const [latestReceiptReviews, latestReceiptRefreshes] =
      visibleReceiptIds.length
        ? await Promise.all([
            this.prisma.spotProcurementReceiptReview.findMany({
              where: {
                receiptId: { in: visibleReceiptIds }
              },
              distinct: ["receiptId"],
              orderBy: [
                { receiptId: "asc" },
                { sequenceNo: "desc" },
                { id: "desc" }
              ],
              select: {
                id: true,
                receiptId: true,
                receiptRevisionNo: true,
                decision: true
              }
            }),
            this.prisma.auditLog.findMany({
              where: {
                action: RECEIPT_PDF_REFRESH_ACTION,
                businessType: "spot_procurement_receipt",
                businessId: { in: visibleReceiptIds }
              },
              distinct: ["businessId"],
              orderBy: [
                { businessId: "asc" },
                { createdAt: "desc" },
                { id: "desc" }
              ],
              select: {
                businessId: true,
                metadata: true
              }
            })
          ])
        : [[], []];
    const latestReceiptReviewById = new Map(
      latestReceiptReviews.map((row) => [
        row.receiptId,
        row
      ])
    );
    const latestReceiptRefreshById = new Map(
      latestReceiptRefreshes.flatMap((row) =>
        row.businessId ? [[row.businessId, row]] : []
      )
    );
    const seenPdfBusinesses = new Set<string>();
    const currentPdfDocuments = pdfCandidates.filter((row) => {
      const key = `${row.businessType}:${row.businessId}`;
      if (
        row.businessType === "spot_procurement_receipt"
      ) {
        const receipt = receiptById.get(row.businessId);
        if (
          row.templateKey !==
            SPOT_PROCUREMENT_RECEIPT_PDF_TEMPLATE_KEY ||
          !receipt ||
          !isCurrentFormalReceiptPdfFact({
            binding: row,
            receipt,
            latestReview:
              latestReceiptReviewById.get(row.businessId),
            refreshMetadata:
              latestReceiptRefreshById.get(row.businessId)
                ?.metadata
          })
        ) {
          return false;
        }
      } else if (
        ![
          SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY,
          "approval_form"
        ].includes(row.templateKey) ||
        !approvedBusinessKeys.has(key)
      ) {
        return false;
      }
      if (
        row.businessType === "spot_procurement_version" &&
        !approvedVersionIdSet.has(row.businessId)
      ) {
        return false;
      }
      if (
        row.businessType === "spot_procurement_payment" &&
        !approvedPaymentIdSet.has(row.businessId)
      ) {
        return false;
      }
      if (seenPdfBusinesses.has(key)) return false;
      seenPdfBusinesses.add(key);
      return true;
    }).slice(0, take);
    const paymentExecutions = executionCandidates
      .filter((row) => approvedPaymentIdSet.has(row.paymentId) && row.voidedAt === null)
      .slice(0, take);

    return {
      procurements,
      versions: visibleVersions,
      payments,
      receipts,
      pdfDocuments: currentPdfDocuments,
      paymentExecutions,
      paymentInvoices: paymentInvoices.slice(0, take),
      invoiceRecords: invoiceRecords.slice(0, take),
      noInvoiceConfirmations: noInvoiceConfirmations.slice(0, take),
      invoiceExceptionConfirmations:
        invoiceExceptionConfirmations.slice(0, take)
    };
  }

  private limit(rawLimit?: string | number) {
    const parsed = typeof rawLimit === "number" ? rawLimit : Number(rawLimit ?? 100);
    if (!Number.isFinite(parsed)) return 100;
    return Math.min(Math.max(Math.trunc(parsed), 1), 200);
  }

  private findContractVersions(ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    return uniqueIds.length
      ? this.prisma.contractVersion.findMany({ where: { id: { in: uniqueIds } } })
      : Promise.resolve([]);
  }

  private findContracts(ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    return uniqueIds.length
      ? this.prisma.contract.findMany({ where: { id: { in: uniqueIds } } })
      : Promise.resolve([]);
  }

  private findSettlements(ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    return uniqueIds.length
      ? this.prisma.settlement.findMany({ where: { id: { in: uniqueIds } } })
      : Promise.resolve([]);
  }

  private findPayments(ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    return uniqueIds.length
      ? this.prisma.paymentRequest.findMany({ where: { id: { in: uniqueIds } } })
      : Promise.resolve([]);
  }

  private findProjectExpenses(ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    return uniqueIds.length
      ? this.prisma.projectExpenseRequest.findMany({ where: { id: { in: uniqueIds } } })
      : Promise.resolve([]);
  }

  private findContractTakeovers(ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    const contractTakeover = (this.prisma as unknown as {
      contractTakeover?: {
        findMany: (args: {
          where: { id: { in: string[] } };
          select: { id: true; projectId: true; contractId: true };
        }) => Promise<Array<{ id: string; projectId: string; contractId: string }>>;
      };
    }).contractTakeover;
    return uniqueIds.length && contractTakeover
      ? contractTakeover.findMany({
          where: { id: { in: uniqueIds } },
          select: { id: true, projectId: true, contractId: true }
        })
      : Promise.resolve([]);
  }

  private async findVisibleContractTakeoverIds(visibleProjectIds?: string[]) {
    if (!visibleProjectIds?.length) {
      return [];
    }
    const contractTakeover = (this.prisma as unknown as {
      contractTakeover?: {
        findMany: (args: {
          where: { projectId: { in: string[] } };
          select: { id: true };
        }) => Promise<Array<{ id: string }>>;
      };
    }).contractTakeover;
    if (!contractTakeover) {
      return [];
    }

    const rows = await contractTakeover.findMany({
      where: { projectId: { in: visibleProjectIds } },
      select: { id: true }
    });
    return rows.map((row) => row.id);
  }

  private contractArchiveNumber(authority: unknown, currentCode: string | null | undefined): string {
    const record = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
    const code = record(record(record(authority).sourceBasis).sourceLocator).formalCode;
    return typeof code === "string" && code.trim() ? code : currentCode || "合同归档资料";
  }

  private findFiles(ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    return uniqueIds.length
      ? this.prisma.fileObject.findMany({ where: { id: { in: uniqueIds } } })
      : Promise.resolve([]);
  }

  private findUsers(ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    return uniqueIds.length
      ? this.prisma.user.findMany({ where: { id: { in: uniqueIds } } })
      : Promise.resolve([]);
  }

  private findProjects(ids: string[]) {
    const uniqueIds = [...new Set(ids)];
    return uniqueIds.length
      ? this.prisma.project.findMany({ where: { id: { in: uniqueIds } } })
      : Promise.resolve([]);
  }

  private contractRef(
    contract: { code: string | null; temporaryCode: string | null; name: string } | null | undefined,
    version: { versionNo: number } | null | undefined
  ) {
    if (!contract) return "-";
    return `${contract.code ?? contract.temporaryCode ?? contract.name} / v${version?.versionNo ?? "-"}`;
  }

  private projectName(projectById: Map<string, { name: string }>, projectId?: string | null) {
    return projectId ? projectById.get(projectId)?.name ?? projectId : "-";
  }

  private fileName(fileById: Map<string, { originalName: string }>, fileId: string) {
    return fileById.get(fileId)?.originalName ?? fileId;
  }

  private statusLabel(status: string) {
    if (status === "confirmed") return "已确认";
    if (status === "pending_confirm") return "待确认";
    return "归档状态未读取";
  }

  private statusTone(status: string): ArchiveTone {
    if (status === "confirmed") return "success";
    if (status === "pending_confirm") return "warning";
    return "default";
  }

  private spotApprovedArchiveStatus(status: string) {
    if (status === "invalidated") return "审批已完成（后续已失效）";
    if (status === "voided") return "审批已完成（后续已作废）";
    if (
      status === "approved" ||
      status === "approved_pending_payment" ||
      status === "partially_paid" ||
      status === "paid" ||
      status === "settled"
    ) {
      return "审批已完成";
    }
    return "审批已完成（业务状态已变更）";
  }

  private date(value: Date) {
    return value.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
  }

  private resolveArchiveRecordTargetPath(
    businessType: string,
    businessId: string,
    projectId: string | undefined,
    contractId: string | undefined
  ): string | null {
    if (!businessId) return null;
    switch (businessType) {
      case "contract":
        return `/合同管理/${encodeURIComponent(businessId)}`;
      case "contract_version":
        return contractId
          ? `/合同管理/${encodeURIComponent(contractId)}?versionId=${encodeURIComponent(businessId)}`
          : null;
      case "contract_takeover":
        return `/历史合同接管?takeoverId=${encodeURIComponent(businessId)}`;
      case "settlement":
        return `/结算管理/${encodeURIComponent(businessId)}`;
      case "payment_request":
        return `/付款管理/${encodeURIComponent(businessId)}`;
      case "expense_claim":
        return `/费用与报销/${encodeURIComponent(businessId)}`;
      case "project_expense":
      case "project_expense_request":
        return projectId
          ? `/项目支出/${encodeURIComponent(projectId)}/${encodeURIComponent(businessId)}`
          : null;
      case "general_procurement":
        return `/综合采购申请/${encodeURIComponent(businessId)}`;
      case "spot_procurement":
        return `/零星采购/${encodeURIComponent(businessId)}`;
      case "spot_procurement_payment":
        return `/零星材料付款/${encodeURIComponent(businessId)}`;
      case "temporary_contract_advance":
        return `/待补合同暂付款/${encodeURIComponent(businessId)}`;
      default:
        return contractId ? `/合同管理/${encodeURIComponent(contractId)}` : null;
    }
  }

  private archiveType(businessType: string, expense?: { expenseType: string } | null) {
    if (businessType === "contract_version") return "合同PDF留档";
    if (businessType === "settlement") return "结算PDF留档";
    if (businessType === "payment_request") return "付款PDF留档";
    if (businessType === "project_expense_request") {
      if (expense?.expenseType === "reimbursement") return "报销PDF留档";
      if (expense?.expenseType === "spot_purchase") return "零星采购PDF留档";
      return "项目支出PDF留档";
    }
    if (businessType === "contract_takeover") return "历史接管资料";
    return "PDF留档";
  }

  private departmentLabel(scope: string) {
    if (scope === "contract") return "合同部";
    if (scope === "finance") return "财务部";
    return "部门未读取";
  }

  private businessRef(
    businessType: string,
    businessId: string,
    maps: {
      versionById: Map<string, { id: string; contractId: string; versionNo: number }>;
      contractById: Map<string, { code: string | null; temporaryCode: string | null; name: string }>;
      settlementById: Map<string, { code: string; periodLabel: string }>;
      paymentById: Map<string, { code: string }>;
      expenseById: Map<string, { code: string }>;
      takeoverById: Map<string, { id: string; contractId: string }>;
    }
  ) {
    if (businessType === "contract_version") {
      const version = maps.versionById.get(businessId);
      return this.contractRef(version ? maps.contractById.get(version.contractId) : null, version);
    }
    if (businessType === "settlement") {
      const settlement = maps.settlementById.get(businessId);
      return settlement ? `${settlement.code} / ${settlement.periodLabel}` : businessId;
    }
    if (businessType === "payment_request") {
      return maps.paymentById.get(businessId)?.code ?? businessId;
    }
    if (businessType === "project_expense_request") {
      return maps.expenseById.get(businessId)?.code ?? businessId;
    }
    if (businessType === "contract_takeover") {
      const takeover = maps.takeoverById.get(businessId);
      const contract = takeover ? maps.contractById.get(takeover.contractId) : null;
      return `${contract?.code ?? contract?.temporaryCode ?? contract?.name ?? businessId} / 历史接管`;
    }
    return businessId;
  }

  private archiveProject(
    businessType: string,
    businessId: string,
    maps: {
      versionById: Map<string, { id: string; contractId: string }>;
      contractById: Map<string, { projectId: string }>;
      settlementById: Map<string, { projectId: string }>;
      paymentById: Map<string, { projectId: string }>;
      expenseById: Map<string, { projectId: string }>;
      takeoverById: Map<string, { projectId: string }>;
      projectById: Map<string, { name: string }>;
    }
  ) {
    if (businessType === "contract_version") {
      const version = maps.versionById.get(businessId);
      return this.projectName(
        maps.projectById,
        version ? maps.contractById.get(version.contractId)?.projectId : null
      );
    }
    if (businessType === "settlement") {
      return this.projectName(maps.projectById, maps.settlementById.get(businessId)?.projectId);
    }
    if (businessType === "payment_request") {
      return this.projectName(maps.projectById, maps.paymentById.get(businessId)?.projectId);
    }
    if (businessType === "project_expense_request") {
      return this.projectName(maps.projectById, maps.expenseById.get(businessId)?.projectId);
    }
    if (businessType === "contract_takeover") {
      return this.projectName(maps.projectById, maps.takeoverById.get(businessId)?.projectId);
    }
    return "-";
  }

  private archiveProjectId(
    type: string,
    id: string,
    maps: {
      versionById: Map<string, { id: string; contractId: string }>;
      contractById: Map<string, { id: string; projectId: string }>;
      settlementById: Map<string, { id: string; projectId: string }>;
      paymentById: Map<string, { id: string; projectId: string }>;
      expenseById: Map<string, { id: string; projectId: string }>;
      takeoverById: Map<string, { id: string; projectId: string }>;
    }
  ) {
    if (type === "contract_version") {
      const version = maps.versionById.get(id);
      const contract = version ? maps.contractById.get(version.contractId) : null;
      return contract?.projectId;
    }
    if (type === "settlement") {
      return maps.settlementById.get(id)?.projectId;
    }
    if (type === "payment_request") {
      return maps.paymentById.get(id)?.projectId;
    }
    if (type === "project_expense_request") {
      return maps.expenseById.get(id)?.projectId;
    }
    if (type === "contract_takeover") {
      return maps.takeoverById.get(id)?.projectId;
    }
    return undefined;
  }

  private async resolveArchiveProjectAccess(
    actorUserId: string,
    visibleProjectIds?: string[]
  ): Promise<{
    hasGlobalFullArchiveRole: boolean;
    hasGlobalContractArchiveRole: boolean;
    contractArchiveProjectIds: string[];
    fullArchiveProjectIds: string[];
    globalRoleKeys: RoleKey[];
    projectRolesByProject: Map<string, Set<RoleKey>>;
  }> {
    const empty = {
      hasGlobalFullArchiveRole: false,
      hasGlobalContractArchiveRole: false,
      contractArchiveProjectIds: [],
      fullArchiveProjectIds: [],
      globalRoleKeys: [] as RoleKey[],
      projectRolesByProject: new Map<string, Set<RoleKey>>()
    };
    const user = await this.prisma.user?.findUnique({
      where: { id: actorUserId },
      select: { isActive: true }
    });
    if (user?.isActive !== true) {
      return empty;
    }

    const projectList = visibleProjectIds ?? [];
    const [globalPositions, projectPositions, projectMembers] = await Promise.all([
      this.prisma.userPosition?.findMany({
        where: { userId: actorUserId, projectId: null },
        select: { positionId: true }
      }) ?? Promise.resolve([]),
      projectList.length > 0
        ? (this.prisma.userPosition?.findMany({
            where: { userId: actorUserId, projectId: { in: projectList } },
            select: { positionId: true, projectId: true }
          }) ?? Promise.resolve([]))
        : Promise.resolve([]),
      projectList.length > 0
        ? (this.prisma.projectMember?.findMany({
            where: { userId: actorUserId, projectId: { in: projectList } },
            select: { projectId: true, positionKey: true }
          }) ?? Promise.resolve([]))
        : Promise.resolve([])
    ]);

    const positionIds = [
      ...new Set([...globalPositions, ...projectPositions].map((row) => row.positionId))
    ];
    const positions = positionIds.length > 0
      ? ((await this.prisma.position?.findMany({
          where: { id: { in: positionIds } },
          select: { id: true, key: true }
        })) ?? [])
      : [];
    const positionKeyById = new Map(positions.map((row) => [row.id, row.key as RoleKey]));

    const globalRoleKeys = globalPositions
      .map((row) => positionKeyById.get(row.positionId))
      .filter((key): key is RoleKey => Boolean(key));
    const hasGlobalFullArchiveRole = globalRoleKeys.some((role) =>
      FULL_ARCHIVE_GLOBAL_ROLES.has(role)
    );
    const hasGlobalContractArchiveRole =
      hasGlobalFullArchiveRole ||
      globalRoleKeys.some((role) => CONTRACT_ARCHIVE_ROLES.has(role));

    if (hasGlobalFullArchiveRole) {
      return {
        hasGlobalFullArchiveRole: true,
        hasGlobalContractArchiveRole: true,
        contractArchiveProjectIds: [...projectList],
        fullArchiveProjectIds: [...projectList],
        globalRoleKeys,
        projectRolesByProject: new Map<string, Set<RoleKey>>()
      };
    }

    const projectRolesByProject = new Map<string, Set<RoleKey>>();
    for (const row of projectPositions) {
      const key = positionKeyById.get(row.positionId);
      if (row.projectId && key) {
        const set = projectRolesByProject.get(row.projectId) ?? new Set<RoleKey>();
        set.add(key);
        projectRolesByProject.set(row.projectId, set);
      }
    }
    for (const member of projectMembers) {
      const set = projectRolesByProject.get(member.projectId) ?? new Set<RoleKey>();
      set.add(member.positionKey as RoleKey);
      projectRolesByProject.set(member.projectId, set);
    }

    const contractArchiveProjectIds: string[] = [];
    const fullArchiveProjectIds: string[] = [];
    for (const projectId of projectList) {
      const roles = projectRolesByProject.get(projectId);
      const canFull = roles
        ? [...roles].some((role) => FULL_ARCHIVE_PROJECT_ROLES.has(role))
        : false;
      const canContract =
        canFull ||
        hasGlobalContractArchiveRole ||
        (roles ? [...roles].some((role) => CONTRACT_ARCHIVE_ROLES.has(role)) : false);
      if (canFull) {
        fullArchiveProjectIds.push(projectId);
      }
      if (canContract) {
        contractArchiveProjectIds.push(projectId);
      }
    }

    return {
      hasGlobalFullArchiveRole: false,
      hasGlobalContractArchiveRole,
      contractArchiveProjectIds,
      fullArchiveProjectIds,
      globalRoleKeys,
      projectRolesByProject
    };
  }
}
