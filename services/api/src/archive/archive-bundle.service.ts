import { ARCHIVE_READ_ROLE_KEYS, ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES } from "@jiangkong/shared-domain";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { FileObject, Prisma } from "@prisma/client";
import type { Readable } from "node:stream";
import { watermarkApprovalPdf } from "../approval/approval-pdf-watermark";
import { buildDynamicPdfWatermarkLines } from "../common/pdf-watermark";
import { AuditService } from "../audit/audit.service";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { zipExportConcurrencyGate } from "../common/concurrency-gate";
import { readRichBodyDocument, recordValue } from "../contract-html-document/contract-html-document.types";
import { QUALIFICATION_FILES_KEY, simpleFileIds } from "../contract-html-document/contract-simple-workbench.types";
import { ContractReadService } from "../contract/contract-read.service";
import { PrismaService } from "../database/prisma.service";
import { contractCounterpartyScanObjectPrefix, contractQualificationObjectPrefix, contractRichBodyObjectPrefix } from "../file/contract-rich-body-file";
import { FileService } from "../file/file.service";
import { collectReadableToBuffer, StreamingZipWriter } from "../file/streaming-zip";
import { paymentExecutionVoucherFileId } from "../payment/payment-execution-voucher";
import { SpotProcurementAccessService } from "../spot-procurement/spot-procurement-access.service";
import { SPOT_PROCUREMENT_RECEIPT_PDF_TEMPLATE_KEY } from "../spot-procurement/spot-procurement.constants";
import { SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY } from "../spot-procurement/spot-procurement-form-renderer";

const MAX_FILES = 200;
const MAX_BYTES = 150 * 1024 * 1024;
const contractSelect = { id: true, projectId: true, code: true, temporaryCode: true, name: true } satisfies Prisma.ContractSelect;
type ContractSummary = Prisma.ContractGetPayload<{ select: typeof contractSelect }>;
type FileFacts = Partial<Pick<FileObject, "mimeType" | "sizeBytes" | "contentSha256">> & { objectPrefix?: string };
type BundleFile = {
  fileId: string | null;
  facts?: FileFacts;
  authorize?: () => Promise<void>;
  approvalCopy?: boolean;
};
type Folder = { path: string; files: BundleFile[] };

function safeName(value: string) {
  const cleaned = value.normalize("NFC")
    .replace(/[\uD800-\uDFFF\p{Cc}\p{Cf}<>:"/\\|?*]/gu, "_")
    .replace(/\.{2,}/gu, "_").trim().replace(/^[. ]+|[. ]+$/gu, "");
  const extension = /\.[a-z0-9]{1,8}$/iu.exec(cleaned)?.[0] ?? "";
  const base = extension ? cleaned.slice(0, -extension.length) : cleaned;
  const bounded = Array.from(base).slice(0, 60).join("").replace(/[. ]+$/gu, "") || "资料";
  const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(bounded);
  return `${reserved ? "_" : ""}${bounded}${extension}`;
}

function uniqueName(name: string, used: Set<string>) {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  let candidate = name;
  for (let copy = 2; used.has(candidate.toLowerCase()); copy++) candidate = `${base} (${copy})${extension}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

function matchesFacts(file: FileObject, facts?: FileFacts) {
  return !facts || (
    (facts.contentSha256 === undefined || facts.contentSha256 === file.contentSha256) &&
    (facts.mimeType === undefined || facts.mimeType === file.mimeType) &&
    (facts.sizeBytes === undefined || facts.sizeBytes === file.sizeBytes) &&
    (facts.objectPrefix === undefined || file.objectKey.startsWith(facts.objectPrefix))
  );
}

@Injectable()
export class ArchiveBundleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly files: FileService,
    private readonly audit: AuditService,
    private readonly contracts: ContractReadService,
    private readonly spotAccess: SpotProcurementAccessService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  private async getContractForBundle(contractId: string) {
    const contract = await this.prisma.contract.findUnique({ where: { id: contractId }, select: contractSelect });
    if (!contract) throw new NotFoundException("未找到该合同");
    return contract;
  }

  async getDownloadCapability(scope: "contract" | "project", id: string, actorUserId: string) {
    const projectId = scope === "contract" ? (await this.getContractForBundle(id)).projectId : id;
    await this.assertAccess(projectId, actorUserId);
    return { canDownload: true };
  }

  async downloadContract(contractId: string, actorUserId: string) {
    const streamed = await this.streamContract(contractId, actorUserId);
    const buffer = await collectReadableToBuffer(streamed.stream);
    return { buffer, fileName: streamed.fileName };
  }

  async streamContract(
    contractId: string,
    actorUserId: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<{ stream: Readable; fileName: string }> {
    const contract = await this.getContractForBundle(contractId);
    const actor = await this.assertAccess(contract.projectId, actorUserId);
    const folders = await this.contractFolders(contract, actorUserId);
    folders.push({
      path: "05-关联结算与付款凭证",
      files: [
        ...await this.settlementFiles(contract.projectId, contract.id),
        ...await this.paymentFiles(contract.projectId, contract.id)
      ]
    });
    return this.buildStream("contract", contract, actor, folders, { contract }, options);
  }

  async downloadProject(projectId: string, actorUserId: string) {
    const streamed = await this.streamProject(projectId, actorUserId);
    const buffer = await collectReadableToBuffer(streamed.stream);
    return { buffer, fileName: streamed.fileName };
  }

  async streamProject(
    projectId: string,
    actorUserId: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<{ stream: Readable; fileName: string }> {
    const actor = await this.assertAccess(projectId, actorUserId);
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, code: true, name: true }
    });
    if (!project) throw new NotFoundException("未找到该项目");
    const contracts = await this.prisma.contract.findMany({
      where: { projectId }, select: contractSelect, orderBy: { id: "asc" }
    });
    const folders: Folder[] = [{ path: "01-合同档案", files: [] }];
    const contractNames = new Set<string>();
    for (const contract of contracts) {
      const childFolders = await this.contractFolders(contract, actorUserId, {
        skipEmptyDraft: true
      });
      if (childFolders.length === 0) continue;
      const number = contract.code || contract.temporaryCode;
      const folder = uniqueName(safeName(number ? `${number}-${contract.name}` : contract.name), contractNames);
      for (const child of childFolders) {
        folders.push({ ...child, path: `01-合同档案/${folder}/${child.path}` });
      }
    }
    const [settlements, payments, expenses, procurements] = await Promise.all([
      this.settlementFiles(projectId),
      this.paymentFiles(projectId),
      this.expenseFiles(projectId, actorUserId),
      this.procurementFiles(projectId, actorUserId)
    ]);
    folders.push(
      { path: "02-结算资料", files: settlements },
      { path: "03-付款凭证", files: payments },
      { path: "04-费用报销", files: expenses },
      { path: "05-发票与零星采购", files: procurements }
    );
    return this.buildStream("project", project, actor, folders, { project }, options);
  }

  private async assertAccess(projectId: string, actorUserId: string) {
    const actor = await this.prisma.user.findUnique({
      where: { id: actorUserId }, select: { isActive: true, name: true, phone: true }
    });
    if (actor?.isActive !== true) throw new ForbiddenException("当前账号已停用或不存在");
    if (!(await this.visibility.visibleProjectIds(actorUserId)).includes(projectId)) {
      throw new ForbiddenException("当前账号无权下载该项目的归档资料");
    }
    const { globalRoleKeys, projectRoleKeys } = await this.visibility.effectiveRoleScopes(actorUserId, projectId);
    if (!ARCHIVE_READ_ROLE_KEYS.some((role) =>
      globalRoleKeys.includes(role) || projectRoleKeys.includes(role)
    )) throw new ForbiddenException("当前账号缺少该项目的档案下载岗位权限");
    return { id: actorUserId, name: actor.name, phone: actor.phone ?? null };
  }

  private async contractFolders(
    contract: ContractSummary,
    actorUserId: string,
    options: { skipEmptyDraft?: boolean } = {}
  ): Promise<Folder[]> {
    const body: BundleFile[] = [];
    const scans: BundleFile[] = [];
    const signed: BundleFile[] = [];
    const qualifications: BundleFile[] = [];
    const versions = await this.prisma.contractVersion.findMany({
      where: { contractId: contract.id, status: { notIn: ["draft", "deleting"] }, abandonedAt: null },
      select: { id: true, draftData: true, readinessSnapshot: true },
      orderBy: { versionNo: "desc" }
    });
    const ids = versions.map(({ id }) => id);
    if (!ids.length) {
      if (options.skipEmptyDraft) return [];
      return [
        { path: "01-合同正文", files: body },
        { path: "02-乙方盖章回传件", files: scans },
        { path: "03-双方盖章归档件", files: signed },
        { path: "04-合同审批单", files: [] as BundleFile[] }
      ];
    }
    const folders = [
      { path: "01-合同正文", files: body },
      { path: "02-乙方盖章回传件", files: scans },
      { path: "03-双方盖章归档件", files: signed },
      { path: "04-合同审批单", files: [] as BundleFile[] }
    ];
    const [formalFiles, archives, approvals] = await Promise.all([
      this.prisma.contractFormalFile.findMany({
        where: {
          contractVersionId: { in: ids },
          status: "active",
          invalidatedAt: null,
          OR: [
            { purpose: "counterparty_signed" },
            {
              purpose: "signed_change_appendix",
              confirmedAt: { not: null },
              confirmedByUserId: { not: null }
            }
          ]
        },
        orderBy: [{ confirmedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          purpose: true,
          fileId: true,
          contentSha256: true,
          status: true,
          invalidatedAt: true,
          confirmedAt: true,
          confirmedByUserId: true,
          createdAt: true
        }
      }),
      this.prisma.contractArchiveFile.findMany({
        where: { contractVersionId: { in: ids }, status: "confirmed" },
        select: { id: true, fileId: true, contractVersionId: true, archiveProtocolVersion: true }
      }),
      this.approvalFiles("contract_version", ids, actorUserId)
    ]);
    const counterpartyScans = formalFiles.filter((row) => row.purpose !== "signed_change_appendix");
    const confirmedSignedChangeAppendices = formalFiles
      .filter((row) =>
        row.purpose === "signed_change_appendix" &&
        (row.status === undefined || row.status === "active") &&
        (row.invalidatedAt === undefined || row.invalidatedAt === null) &&
        row.confirmedAt != null &&
        Boolean(row.confirmedByUserId)
      )
      .sort((a, b) => {
        const confirmedDiff = (a.confirmedAt?.getTime() ?? 0) - (b.confirmedAt?.getTime() ?? 0);
        if (confirmedDiff !== 0) return confirmedDiff;
        const createdDiff = (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0);
        if (createdDiff !== 0) return createdDiff;
        return (a.id ?? a.fileId).localeCompare(b.id ?? b.fileId);
      });
    scans.push(...counterpartyScans.map(({ fileId, contentSha256 }) => ({ fileId, facts: { contentSha256 } })));
    const archiveById = new Map(archives.filter((row) => row.archiveProtocolVersion === 2).map((row) => [row.id, row]));
    signed.push(...archives.filter((row) => row.archiveProtocolVersion !== 2).map(({ fileId }) => ({ fileId })));
    const evidence = await this.prisma.contractArchiveEvidenceFile.findMany({
      where: { archiveFileId: { in: [...archiveById.keys()] } },
      orderBy: [{ archiveFileId: "asc" }, { displayOrder: "asc" }],
      select: { archiveFileId: true, contractVersionId: true, fileId: true, mimeType: true, sizeBytes: true, contentSha256: true }
    });
    const parentsWithEvidence = new Set<string>();
    for (const row of evidence) {
      const parent = archiveById.get(row.archiveFileId);
      if (parent?.contractVersionId !== row.contractVersionId || parent.fileId !== null) {
        signed.push({ fileId: null });
        continue;
      }
      parentsWithEvidence.add(row.archiveFileId);
      signed.push({ fileId: row.fileId, facts: { mimeType: row.mimeType, sizeBytes: row.sizeBytes, contentSha256: row.contentSha256 } });
    }
    for (const id of archiveById.keys()) {
      if (!parentsWithEvidence.has(id)) signed.push({ fileId: null });
    }
    signed.push(
      ...confirmedSignedChangeAppendices.map(({ fileId, contentSha256 }) => ({
        fileId,
        facts: { contentSha256, mimeType: "application/pdf" }
      }))
    );

    for (const version of versions) {
      const { id } = version;
      const snapshot = recordValue(version.readinessSnapshot);
      const frozen = snapshot.bodySource === "rich_html_pdf";
      const draft = recordValue(frozen ? snapshot.draftData : version.draftData);
      const rich = readRichBodyDocument(draft);
      const authorize = () => this.contracts.assertCanReadVersionFile(this.prisma, id, actorUserId);
      const frozenQualifications = Array.isArray(snapshot.qualificationFiles) ? snapshot.qualificationFiles.map(recordValue) : [];
      for (const fileId of simpleFileIds(draft[QUALIFICATION_FILES_KEY])) {
        const ref = frozenQualifications.find(item => item.fileId === fileId);
        if (frozen && (!ref || typeof ref.contentSha256 !== "string" ||
            typeof ref.mimeType !== "string" || typeof ref.sizeBytes !== "number")) {
          qualifications.push({ fileId: null });
          continue;
        }
        qualifications.push({ fileId, authorize, facts: {
          objectPrefix: contractQualificationObjectPrefix(id),
          ...(ref ? { contentSha256: ref.contentSha256 as string, mimeType: ref.mimeType as string, sizeBytes: ref.sizeBytes as number } : {})
        } });
      }
      if (rich?.pdfFileId && rich.pdfSha256) {
        body.push({
          fileId: rich.pdfFileId, authorize,
          facts: { mimeType: "application/pdf", contentSha256: rich.pdfSha256, sizeBytes: rich.pdfSizeBytes ?? undefined, objectPrefix: contractRichBodyObjectPrefix(id) }
        });
      }
      if (frozen && Array.isArray(snapshot.counterpartySignedFiles)) {
        for (const item of snapshot.counterpartySignedFiles) {
          const scan = recordValue(item);
          if (typeof scan.fileId !== "string" || typeof scan.contentSha256 !== "string" ||
              typeof scan.mimeType !== "string" || typeof scan.sizeBytes !== "number") {
            scans.push({ fileId: null });
            continue;
          }
          scans.push({
            fileId: scan.fileId, authorize,
            facts: { contentSha256: scan.contentSha256, mimeType: scan.mimeType, sizeBytes: scan.sizeBytes, objectPrefix: contractCounterpartyScanObjectPrefix(id) }
          });
        }
      }
      const generated = await this.prisma.contractGeneratedDocument.findFirst({
        where: {
          contractVersionId: id, status: { in: [...ASYNC_DOCUMENT_JOB_SUCCESS_DB_VALUES] }, purpose: { not: "draft" },
          OR: [{ docxFileId: { not: null } }, { pdfFileId: { not: null } }]
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { docxFileId: true, pdfFileId: true }
      });
      if (generated?.pdfFileId) body.push({ fileId: generated.pdfFileId, authorize, facts: { mimeType: "application/pdf" } });
      if (generated?.docxFileId) body.push({ fileId: generated.docxFileId, authorize, facts: { mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } });
    }
    folders[3].files = approvals;
    if (qualifications.length) folders.push({ path: "04-资质与参考附件", files: qualifications });
    return folders;
  }

  private async approvalFiles(businessType: string, ids: string[], actorUserId: string): Promise<BundleFile[]> {
    if (!ids.length) return [];
    const rounds = await this.prisma.approvalInstance.findMany({
      where: { businessType, businessId: { in: ids } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      distinct: ["businessId"],
      select: { id: true, businessId: true, status: true }
    });
    const approved = new Map(rounds.filter((row) => row.status === "approved").map((row) => [row.businessId, row.id]));
    const spotApproval = businessType === "spot_procurement_version" || businessType === "spot_procurement_payment";
    const pdfs = await this.prisma.pdfDocument.findMany({
      where: {
        businessType,
        businessId: { in: [...approved.keys()] },
        templateKey: { in: spotApproval ? ["approval_form", SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY] : ["approval_form"] },
        approvalInstanceId: { in: [...approved.values()] }
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { businessId: true, fileId: true, approvalInstanceId: true }
    });
    const current = new Map<string, string>();
    for (const pdf of pdfs) {
      if (pdf.approvalInstanceId === approved.get(pdf.businessId) && !current.has(pdf.businessId)) {
        current.set(pdf.businessId, pdf.fileId);
      }
    }
    return [...approved.keys()].map((businessId) => ({
      fileId: current.get(businessId) ?? null, facts: { mimeType: "application/pdf" }, approvalCopy: true,
      authorize: async () => {
        if (spotApproval) {
          if (await this.spotAccess.resolveBusinessDownloadAccess(businessType, businessId, actorUserId) !== "allowed") {
            throw new ForbiddenException("当前账号无权下载该零星采购审批单");
          }
        } else {
          await this.files.assertCanDownloadApprovalFormByBusiness(businessType, businessId, actorUserId);
        }
      }
    }));
  }

  private async settlementFiles(projectId: string, contractId?: string): Promise<BundleFile[]> {
    const [settlements, signed] = await Promise.all([
      this.prisma.settlement.findMany({
        where: { projectId, contractId }, select: { id: true, governanceVersion: true }
      }),
      this.prisma.signedContractSettlementAttachment.findMany({
        where: { settlement: { projectId, state: "confirmed", ...(contractId ? { contractId, contractKind: "downstream" } : {}) } },
        select: { fileId: true, sha256: true }
      })
    ]);
    const legacyIds = settlements.filter((row) => row.governanceVersion !== 1).map((row) => row.id);
    const [legacy, generated, governed] = await Promise.all([
      this.prisma.settlementArchiveFile.findMany({
        where: { settlementId: { in: legacyIds }, status: "confirmed" },
        select: { fileId: true }
      }),
      this.prisma.archiveRecord.findMany({
        where: { businessType: "settlement", businessId: { in: legacyIds } },
        select: { fileId: true }
      }),
      this.prisma.settlementSignedDocument.findMany({
        where: {
          settlementId: { in: settlements.filter((row) => row.governanceVersion === 1).map((row) => row.id) },
          purpose: "final_internal_signed_copy", status: "active", generationStatus: "completed", confirmedAt: { not: null }
        },
        select: { fileId: true, contentSha256: true }
      })
    ]);
    return [
      ...legacy,
      ...generated,
      ...governed.map(({ fileId, contentSha256 }) => ({ fileId, facts: { contentSha256 } })),
      ...signed.map(({ fileId, sha256 }) => ({ fileId, facts: { contentSha256: sha256 } }))
    ];
  }

  private async paymentFiles(projectId: string, contractId?: string): Promise<BundleFile[]> {
    const payments = await this.prisma.paymentRequest.findMany({
      where: { projectId, contractId }, select: { id: true }
    });
    const executions = await this.prisma.paymentExecution.findMany({
      where: { paymentRequestId: { in: payments.map(({ id }) => id) } },
      select: { id: true, voucherFileId: true }
    });
    const vouchers: BundleFile[] = [];
    for (const execution of executions) {
      vouchers.push({ fileId: await paymentExecutionVoucherFileId(this.prisma, execution) });
    }
    return vouchers;
  }

  private async expenseFiles(projectId: string, actorUserId: string): Promise<BundleFile[]> {
    const [claims, legacy] = await Promise.all([
      this.prisma.expenseClaim.findMany({
        where: { projectId, claimType: "reimbursement", approvedAt: { not: null }, voidedAt: null },
        select: { id: true, status: true }
      }),
      this.prisma.projectExpenseRequest.findMany({
        where: { projectId, voidedAt: null }, select: { id: true }
      })
    ]);
    const ids = claims.map(({ id }) => id);
    const paidIds = claims
      .filter((claim) => claim.status === undefined || claim.status === "paid")
      .map(({ id }) => id);
    const legacyIds = legacy.map(({ id }) => id);
    const [records, attachments, vouchers, legacyVouchers, approvals] = await Promise.all([
      this.prisma.archiveRecord.findMany({
        where: { OR: [{ businessType: "expense_claim", businessId: { in: paidIds } }, { businessType: "project_expense_request", businessId: { in: legacyIds } }] },
        select: { fileId: true }
      }),
      this.prisma.expenseClaimAttachment.findMany({
        where: { expenseClaimId: { in: ids }, removedAt: null, frozenAt: { not: null } }, select: { fileId: true }
      }),
      this.prisma.expenseClaimPaymentExecution.findMany({
        where: { expenseClaimId: { in: ids }, status: "confirmed" },
        select: {
          status: true,
          voucherFileId: true,
          paymentBatch: { select: { voucherFileId: true } }
        }
      }),
      this.prisma.projectExpenseExecution.findMany({
        where: { projectId, projectExpenseRequestId: { in: legacyIds } }, select: { voucherFileId: true }
      }),
      this.approvalFiles("expense_claim", ids, actorUserId)
    ]);
    const voucherFiles: BundleFile[] = [];
    const seenVoucherIds = new Set<string>();
    for (const row of vouchers) {
      if (row.status && row.status !== "confirmed") continue;
      const fileId = row.voucherFileId ?? row.paymentBatch?.voucherFileId ?? null;
      if (fileId && !seenVoucherIds.has(fileId)) {
        seenVoucherIds.add(fileId);
        voucherFiles.push({ fileId });
      }
    }
    return [...records, ...attachments, ...voucherFiles,
      ...legacyVouchers.map((row) => ({ fileId: row.voucherFileId })), ...approvals];
  }

  private async procurementFiles(projectId: string, actorUserId: string): Promise<BundleFile[]> {
    const [invoices, procurements, payments] = await Promise.all([
      this.prisma.invoiceRecord.findMany({ where: { projectId, status: "active", invalidatedAt: null }, select: { fileId: true } }),
      this.prisma.spotProcurement.findMany({ where: { projectId }, select: { id: true } }),
      this.prisma.spotProcurementPayment.findMany({ where: { projectId, approvedAt: { not: null } }, select: { id: true, procurementId: true } })
    ]);
    const procurementIds = procurements.map(({ id }) => id);
    const procurementIdSet = new Set(procurementIds);
    const paymentIds = payments.filter((row) => procurementIdSet.has(row.procurementId)).map(({ id }) => id);
    const [versions, paymentInvoices, executions, receipts] = await Promise.all([
      this.prisma.spotProcurementVersion.findMany({
        where: { procurementId: { in: procurementIds }, approvedAt: { not: null } }, select: { id: true }
      }),
      this.prisma.spotProcurementPaymentInvoice.findMany({
        where: { paymentId: { in: paymentIds }, status: "active" }, select: { fileId: true }
      }),
      this.prisma.spotProcurementPaymentExecution.findMany({
        where: { paymentId: { in: paymentIds }, voidedAt: null }, select: { id: true, voucherFileId: true }
      }),
      this.prisma.spotProcurementReceipt.findMany({
        where: { projectId, procurementId: { in: procurementIds }, invalidatedAt: null }, select: { id: true }
      })
    ]);
    const versionIds = versions.map(({ id }) => id);
    const [attachments, vouchers, approvals, paymentApprovals, receiptPdfs] = await Promise.all([
      this.prisma.spotProcurementAttachment.findMany({
        where: { versionId: { in: versionIds } }, select: { fileId: true }
      }),
      this.prisma.spotProcurementPaymentExecutionVoucher.findMany({
        where: { paymentExecutionId: { in: executions.map(({ id }) => id) } }, select: { fileId: true }
      }),
      this.approvalFiles("spot_procurement_version", versionIds, actorUserId),
      this.approvalFiles("spot_procurement_payment", paymentIds, actorUserId),
      this.prisma.pdfDocument.findMany({
        where: {
          businessType: "spot_procurement_receipt",
          businessId: { in: receipts.map(({ id }) => id) },
          templateKey: SPOT_PROCUREMENT_RECEIPT_PDF_TEMPLATE_KEY
        },
        select: { fileId: true }
      })
    ]);
    return [...invoices, ...paymentInvoices, ...attachments, ...vouchers,
      ...executions.flatMap(({ voucherFileId }) => voucherFileId ? [{ fileId: voucherFileId }] : []),
      ...approvals, ...paymentApprovals, ...receiptPdfs];
  }

  private async loadFileObjectsBatch(fileIds: readonly string[]): Promise<Map<string, FileObject>> {
    const uniqueIds = [...new Set(fileIds)];
    const byId = new Map<string, FileObject>();
    if (!uniqueIds.length) return byId;
    if (typeof this.prisma.fileObject?.findMany === "function") {
      const rows = await this.prisma.fileObject.findMany({ where: { id: { in: uniqueIds } } });
      for (const row of rows) byId.set(row.id, row);
      return byId;
    }
    for (const id of uniqueIds) {
      const row = await this.prisma.fileObject.findUnique({ where: { id } });
      if (row) byId.set(id, row);
    }
    return byId;
  }

  private async openBundleEntryPayload(
    file: FileObject,
    ref: BundleFile,
    actor: { id: string; name: string; phone?: string | null },
    exportedAt: string,
    signal?: AbortSignal
  ): Promise<{ kind: "buffer"; buffer: Buffer } | { kind: "stream"; stream: Readable } | null> {
    if (ref.approvalCopy || typeof this.files.openFileReadStream !== "function") {
      const result = await this.files.getFileBuffer(file.id).catch(() => null);
      if (
        !result ||
        result.file.storageStatus !== "active" ||
        !matchesFacts(result.file, ref.facts) ||
        result.buffer.length !== file.sizeBytes ||
        result.buffer.length === 0
      ) {
        return null;
      }
      if (ref.approvalCopy) {
        const watermarked = await watermarkApprovalPdf(
          result.buffer,
          buildDynamicPdfWatermarkLines(
            { name: actor.name, phone: actor.phone },
            { at: new Date(exportedAt) }
          )
        ).catch(() => null);
        return watermarked ? { kind: "buffer", buffer: watermarked } : null;
      }
      return { kind: "buffer", buffer: result.buffer };
    }

    if (file.sizeBytes <= 0) return null;
    const opened = await this.files.openFileReadStream(file.id, { signal }).catch(() => null);
    if (!opened || opened.file.storageStatus !== "active" || !matchesFacts(opened.file, ref.facts)) {
      opened?.stream.destroy();
      return null;
    }
    return { kind: "stream", stream: opened.stream };
  }

  private async buildStream(
    businessType: "contract" | "project",
    business: { id: string; code: string | null; temporaryCode?: string | null; name: string },
    actor: { id: string; name: string; phone?: string | null },
    folders: Folder[],
    summary: { contract: ContractSummary } | { project: { id: string; name: string; code: string } },
    options: { signal?: AbortSignal } = {}
  ): Promise<{ stream: Readable; fileName: string }> {
    const exportedAt = new Date().toISOString();
    const skipped: Array<{ folder: string; item?: number; fileName?: string; reason: string }> = [];

    // 1. Batch fetch all referenced FileObject metadata in ONE DB query (eliminating up to 200 N+1 queries).
    const allReferencedIds: string[] = [];
    for (const folder of folders) {
      for (const ref of folder.files) {
        if (ref.fileId) allReferencedIds.push(ref.fileId);
      }
    }
    const fileById = await this.loadFileObjectsBatch(allReferencedIds);

    // 2. Preflight authorize, deduplicate, and enforce MAX_FILES / MAX_BYTES BEFORE fetching any COS bytes.
    interface AuthorizedCandidate {
      folderPath: string;
      item: number;
      file: FileObject;
      ref: BundleFile;
      fileName: string;
      entryPath: string;
    }
    const candidates: AuthorizedCandidate[] = [];
    const customAuthCache = new Map<() => Promise<void>, Promise<void>>();
    const defaultAuthCache = new Map<string, Promise<void>>();
    let estimatedTotalBytes = 0;

    for (const { path, files } of folders) {
      if (!files.length) skipped.push({ folder: path, reason: "未找到可归档资料" });
      const names = new Set<string>();
      const includedIds = new Set<string>();
      for (const [index, ref] of files.entries()) {
        const item = index + 1;
        const { fileId } = ref;
        if (fileId && includedIds.has(fileId)) continue;
        const file = fileId ? (fileById.get(fileId) ?? null) : null;
        if (!fileId || file?.storageStatus !== "active" || !matchesFacts(file, ref.facts)) {
          skipped.push({ folder: path, item, reason: "资料文件缺失、已停用或与归档记录不一致" });
          continue;
        }
        try {
          if (ref.authorize) {
            let authPromise = customAuthCache.get(ref.authorize);
            if (!authPromise) {
              authPromise = ref.authorize();
              customAuthCache.set(ref.authorize, authPromise);
            }
            await authPromise;
          } else {
            let authPromise = defaultAuthCache.get(fileId);
            if (!authPromise) {
              authPromise = this.files.assertCanDownloadFileById(fileId, actor.id);
              defaultAuthCache.set(fileId, authPromise);
            }
            await authPromise;
          }
        } catch (error) {
          if (!(error instanceof ForbiddenException || error instanceof NotFoundException ||
              error instanceof BadRequestException || error instanceof ConflictException)) throw error;
          skipped.push({ folder: path, item, reason: "当前账号无法下载该资料或资料尚未满足下载条件" });
          continue;
        }
        if (candidates.length >= MAX_FILES) {
          throw new BadRequestException("档案超过 200 份文件，请缩小范围后下载");
        }
        if (estimatedTotalBytes + file.sizeBytes > MAX_BYTES) {
          throw new BadRequestException("档案超过 150 MB，请缩小范围后下载");
        }
        const fileName = safeName(file.originalName);
        const entryPath = `${path}/${uniqueName(fileName, names)}`;
        includedIds.add(fileId);
        estimatedTotalBytes += file.sizeBytes;
        candidates.push({ folderPath: path, item, file, ref, fileName, entryPath });
      }
    }

    if (!candidates.length) {
      throw new BadRequestException("当前暂无可打包下载的归档资料");
    }

    // 3. Acquire global ZIP concurrency gate (max=2) before opening COS streams.
    const releaseGate = await zipExportConcurrencyGate.acquire({ signal: options.signal });
    const abortController = new AbortController();
    const externalSignal = options.signal;
    const onExternalAbort = () => abortController.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        releaseGate();
        throw new Error("档案打包下载已取消");
      }
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    // 4. Preflight-open the first readable candidate before returning HTTP 200 headers so an
    //    entirely unreadable export still throws HTTP 400 cleanly without recording an audit log.
    let firstReadableIndex = -1;
    let firstPayload: { kind: "buffer"; buffer: Buffer } | { kind: "stream"; stream: Readable } | null = null;
    try {
      for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i];
        const payload = await this.openBundleEntryPayload(
          candidate.file,
          candidate.ref,
          actor,
          exportedAt,
          abortController.signal
        );
        if (!payload) {
          skipped.push({
            folder: candidate.folderPath,
            item: candidate.item,
            fileName: candidate.fileName,
            reason: candidate.ref.approvalCopy
              ? "审批单暂时无法生成带下载水印的副本"
              : "资料文件暂时无法读取或文件大小不一致"
          });
          continue;
        }
        firstReadableIndex = i;
        firstPayload = payload;
        break;
      }

      if (firstReadableIndex < 0 || !firstPayload) {
        throw new BadRequestException("当前暂无可打包下载的归档资料");
      }

      // Record download audit BEFORE streaming any archive bytes so an early client
      // disconnect cannot retrieve sensitive files without leaving an audit trail.
      const authorizedCount = candidates.length - firstReadableIndex;
      const estimatedTotalBytes = candidates
        .slice(firstReadableIndex)
        .reduce(
          (sum, item, idx) =>
            sum +
            (idx === 0 && firstPayload!.kind === "buffer"
              ? firstPayload!.buffer.length
              : item.file.sizeBytes),
          0
        );
      await this.audit.record(this.prisma, {
        actorUserId: actor.id,
        action: "archive.bundle.download",
        businessType,
        businessId: business.id,
        metadata: { fileCount: authorizedCount, totalBytes: estimatedTotalBytes }
      });
      if (this.downloadAnomalyMonitor) {
        void this.downloadAnomalyMonitor
          .recordDownloadAndInspect({
            actorUserId: actor.id,
            actorName: actor.name,
            fileCount: authorizedCount,
            totalBytes: estimatedTotalBytes,
            source: "archive_bundle",
            targetLabel: `${businessType === "project" ? "项目" : "合同"}档案 ${business.code || business.temporaryCode || business.name}`
          })
          .catch(() => undefined);
      }
    } catch (error) {
      if (firstPayload?.kind === "stream") firstPayload.stream.destroy();
      externalSignal?.removeEventListener("abort", onExternalAbort);
      releaseGate();
      throw error;
    }

    // 5. Stream entries directly into STORE ZIP without accumulating the whole bundle in RAM.
    const project = businessType === "project";
    const fileName = `${project ? "项目" : "合同"}档案-${safeName(business.code || business.temporaryCode || business.name)}.zip`;
    const writer = new StreamingZipWriter();
    writer.output.once("close", () => {
      if (!writer.output.writableEnded) {
        abortController.abort();
      }
    });

    const included: Array<{ path: string; sizeBytes: number }> = [];
    let totalBytes = 0;

    void (async () => {
      let firstPayloadConsumed = false;
      let nextPromise: Promise<{ kind: "buffer"; buffer: Buffer } | { kind: "stream"; stream: Readable } | null> | null =
        null;
      try {
        for (const { path } of folders) {
          await writer.addDirectory(path, { signal: abortController.signal });
        }

        const writeCandidate = async (
          candidate: AuthorizedCandidate,
          payload: { kind: "buffer"; buffer: Buffer } | { kind: "stream"; stream: Readable }
        ) => {
          if (payload.kind === "buffer") {
            if (totalBytes + payload.buffer.length > MAX_BYTES) {
              throw new BadRequestException("档案超过 150 MB，请缩小范围后下载");
            }
            await writer.addBufferEntry(candidate.entryPath, payload.buffer, {
              compress: false,
              signal: abortController.signal
            });
            included.push({ path: candidate.entryPath, sizeBytes: payload.buffer.length });
            totalBytes += payload.buffer.length;
            return;
          }

          if (totalBytes + candidate.file.sizeBytes > MAX_BYTES) {
            payload.stream.destroy();
            throw new BadRequestException("档案超过 150 MB，请缩小范围后下载");
          }
          const result = await writer.addStreamEntry(candidate.entryPath, payload.stream, {
            compress: false,
            expectedSizeBytes: candidate.file.sizeBytes,
            signal: abortController.signal
          });
          included.push({ path: candidate.entryPath, sizeBytes: result.bytesWritten });
          totalBytes += result.bytesWritten;
        };

        firstPayloadConsumed = true;
        await writeCandidate(candidates[firstReadableIndex], firstPayload);

        // Prefetch up to 1 next candidate concurrently (bounded concurrency = 2 total active streams)
        // while writing strictly in deterministic order.
        let nextIndex = firstReadableIndex + 1;
        nextPromise =
          nextIndex < candidates.length
            ? this.openBundleEntryPayload(
                candidates[nextIndex].file,
                candidates[nextIndex].ref,
                actor,
                exportedAt,
                abortController.signal
              )
            : null;

        while (nextIndex < candidates.length) {
          const current = candidates[nextIndex];
          const currentPromise = nextPromise!;
          const lookaheadIndex = nextIndex + 1;
          nextPromise =
            lookaheadIndex < candidates.length && !abortController.signal.aborted
              ? this.openBundleEntryPayload(
                  candidates[lookaheadIndex].file,
                  candidates[lookaheadIndex].ref,
                  actor,
                  exportedAt,
                  abortController.signal
                )
              : null;

          const payload = await currentPromise;
          if (!payload) {
            skipped.push({
              folder: current.folderPath,
              item: current.item,
              fileName: current.fileName,
              reason: current.ref.approvalCopy
                ? "审批单暂时无法生成带下载水印的副本"
                : "资料文件暂时无法读取或文件大小不一致"
            });
          } else {
            await writeCandidate(current, payload);
          }
          nextIndex = lookaheadIndex;
        }

        const manifestText = JSON.stringify({ ...summary, exportedAt, included, skipped }, null, 2);
        const manifestBuffer = Buffer.from(manifestText, "utf8");
        if (totalBytes + manifestBuffer.length > MAX_BYTES) {
          throw new BadRequestException("档案超过 150 MB，请缩小范围后下载");
        }
        await writer.addBufferEntry(project ? "项目档案清单.json" : "档案清单.json", manifestBuffer, {
          compress: false,
          signal: abortController.signal
        });
        await writer.finalize(abortController.signal);
      } catch (error) {
        abortController.abort();
        if (!firstPayloadConsumed && firstPayload.kind === "stream") {
          firstPayload.stream.destroy();
        }
        if (nextPromise) {
          void nextPromise
            .then((prefetched) => {
              if (prefetched?.kind === "stream") {
                prefetched.stream.destroy();
              }
            })
            .catch(() => undefined);
        }
        writer.abort(error instanceof Error ? error : new Error(String(error)));
      } finally {
        externalSignal?.removeEventListener("abort", onExternalAbort);
        releaseGate();
      }
    })();

    return { stream: writer.output, fileName };
  }
}
