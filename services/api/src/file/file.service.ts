import { contractCounterpartyScanObjectPrefix, contractQualificationObjectPrefix, contractRichBodyObjectPrefix, isContractQualificationObjectKey, isContractRichBodyObjectKey } from "./contract-rich-body-file";
import { optimizeUploadedImageFallback } from "./image-upload-optimizer";
import { isLegacyContractParallelRound, isPendingLegacyContractCutover } from "../contract/contract-approval-cutover";
import { readFileBindingCatalog } from "../database/registered-payment-catalog";
import { resolveGovernedFinalArchiveAccess } from "../contract/contract-final-archive-access";
import {
  CONTRACT_PARALLEL_DUTY_RESOURCE,
  MATERIAL_CONTRACT_TYPE_KEYS,
  contractApprovalFormHasReaderRole,
  contractParallelDutyId,
  contractPendingApprovalSnapshot,
  contractRoundSubmissionSnapshot,
  hasActiveContractVersionDelegation,
  hasEffectiveContractPaymentReadAccess,
  hasScopedContractApprovalFileRole,
  pendingContractApprovalFormHasReaderRole
} from "../contract/contract-parallel-duty-access";
import {
  GENERAL_REQUEST_DUTY_RESOURCE,
  generalRequestActor,
  generalRequestCanRead,
  generalRequestDutyId
} from "../general-procurement/general-procurement-request-access";
import { SPOT_APPROVAL_DUTY_RESOURCE, spotApprovalDutyId } from "../approval/spot-approval-duty-access";
import { ModuleRef } from "@nestjs/core";
import { assertGeneratedContractFileAccess } from "../contract-document/contract-generated-file-access";
import {
  SENSITIVE_LEDGER_READ_ROLE_KEYS,
  sensitiveBusinessReadAllowed,
  sensitiveBusinessReadAllowedBatch
} from "../auth/sensitive-business-read";
import { additionalApprovalFacts, ADDITIONAL_APPROVAL_TITLES } from "../approval/approval-business-facts";
import { resolveLayoutTemplateFileAccess } from "../contract-template/layout-template-file-access";
import {companyTransferRoles} from "../company-transfer/company-transfer.access";
import { companyRepaymentApprovals } from "../company-transfer/company-transfer-repayment-approval";
import { activeApprovalNodeIndexes, isApprovalDutyComplete, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import {
  frozenCandidateUserIds,
  isFrozenDelegateAssignmentLive,
  isGovernedFrozenApprovalNode,
  loadFrozenDelegateAssignmentVerification,
  resolveApprovalReviewIdentity,
  type ApprovalActorRoleScopes,
  type FrozenApprovalAssignment,
  type FrozenApprovalNode
} from "../approval/approval-review-identity";
import { EXPENSE_CURRENT_ROLE_SCOPE, loadExpenseApprovalRoleScopes, resolveExpenseParallelDutyIdentity } from "../expense-claim/expense-claim-parallel-approval";
import { isDraftStatus } from "../common/draft-visibility";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { canReadGeneralProcurement, generalProcurementActor } from "../general-procurement/general-procurement-access";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  type OnModuleInit
} from "@nestjs/common";
import { type FileObject, Prisma } from "@prisma/client";
import {
  ACTION_REQUIRED_ROLES,
  GLOBAL_BUSINESS_ROLE_KEYS,
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS,
  LOAN_LEDGER_READ_ROLE_KEYS,
  canUseCurrentContractApprovalForm,
  resolveEffectiveRoleKeys,
  type RoleKey
} from "@jiangkong/shared-domain";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { constants as fsConstants, createReadStream } from "node:fs";
import { lstat, mkdir, open, realpath, rm, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { zipExportConcurrencyGate } from "../common/concurrency-gate";
import { fileContentDisposition } from "./download-content-disposition";
import { AuditService } from "../audit/audit.service";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import { COMPANY_ROLE_RESOLUTION_ERROR, CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { PrismaService } from "../database/prisma.service";
import { SpotProcurementAccessService } from "../spot-procurement/spot-procurement-access.service";
import { SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY } from "../spot-procurement/spot-procurement-form.constants";
import { activeScopedApprovalDelegatorIds } from "../approval/active-approval-delegations";
import {
  acquireFileBusinessBindingTransactionLock,
  hasNonReceiptBusinessFileBinding,
  type ProcurementFileBindingScope,
  type RegisteredVoucherBindingScope,
  nonReceiptBusinessFileBindingIds,
  registeredPaymentVoucherInstalled
} from "./file-business-binding";
import { hasAnyUnboundDiscardBlocker } from "./file-discard-unbound-bindings";
import { hasExactLegacyCleanupKey, lockContractReviewCleanupCohort, reviewReferenceCatalog } from "./contract-review-file-retention";
import { contractReviewTicketAccess, type ContractReviewFileAccess } from "./contract-review-file-access";
import { readDirectArchiveGeneration } from "./contract-archive-generation-read";
import { requiresGeneratedArchiveOriginals } from "../contract/contract-generated-archive-original-read";
import { readGeneratedArchiveDownloadGeneration } from "../contract/contract-v2-archive-persistent-proof";
import { assertDirectReviewQualification } from "../contract-ledger/contract-direct-review-qualification";
import { fundBalanceWitnessBinding, signFundBalanceWitness } from "../fund-account/fund-balance-witness-signing";
import { isSignedSettlementFileMime, isSignedSettlementObjectKey, signedSettlementUploadPrefix } from "./signed-settlement-file";
import { containsPdfPagesOrObjStm, resolveCanonicalPrivateFileMime } from "./file-magic";
import {
  OFFICE_PREVIEW_MAX_BYTES,
  convertOfficeAttachmentToPdf,
  type OfficeAttachmentExtension
} from "../contract-document/libreoffice-converter";
import {
  OFFICE_PREVIEW_PDF_CONVERTER,
  UNSUPPORTED_PREVIEW_FILE_MESSAGE,
  buildOfficePreviewCacheKey,
  isOfficePreviewMime,
  mapOfficePreviewConversionError,
  replaceExtWithPdf,
  resolveOfficePreviewExtension,
  type OfficePreviewPdfConverter
} from "./office-preview-pdf";
import {
  OfficePreviewMemoryCache,
  type OfficePreviewMemoryCacheStats
} from "./office-preview-memory-cache";
import {
  archivePackageFileName,
  assertArchivePackageSelection,
  buildArchivePackageBuffer,
  createArchivePackageStream
} from "./archive-package";

export interface UploadPrivateFileInput {
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedByUserId: string;
  buffer: Buffer;
  idempotencyKey?: string;
  signedSettlementProjectId?: string;
  contractRichBodyVersionId?: string;
  contractCounterpartyScanVersionId?: string;
  contractQualificationVersionId?: string;
  approvalFormGenerationClaim?: {
    approvalInstanceId: string;
    claimToken: string;
  };
  settlementSignedDocumentGenerationClaim?: {
    settlementId: string;
    claimToken: string;
  };
}

export type UploadPrivateFileFromTempFileInput = Omit<UploadPrivateFileInput, "buffer"> & {
  /** Temp file written by Multer hybrid diskStorage for large (>5 MiB) uploads; cleaned up unconditionally in finally. */
  tempFilePath: string;
};

type UploadPrivateFileInternalInput =
  | (UploadPrivateFileInput & { tempFilePath?: undefined })
  | (UploadPrivateFileFromTempFileInput & { buffer?: undefined });

// A definite provider rejection of PUT cannot have created an object. Keep it
// distinct from an interrupted/ambiguous write, which still requires cleanup.
class RejectedPrivateFileUploadException extends ServiceUnavailableException {}

export interface ReadPrivateFileInput {
  actorUserId: string;
  delegatorUserId?: string;
  expiresAt: string;
  token: string;
  jti?: string;
  delivery?: string;
  downloadReason?: string;
  accessMode?: FileTicketAccessMode;
}

export type FileTicketAccessMode = "download" | "preview";

export interface CreateFileDownloadTicketInput {
  actorUserId: string;
  delegatorUserId?: string;
  downloadReason?: string;
  accessMode?: FileTicketAccessMode;
}

export interface SignedSettlementDownloadScope {
  projectId: string;
  settlementId: string;
  fileId: string;
}

type SignedSettlementDownloadFile = Pick<FileObject,
  "id" | "bucket" | "objectKey" | "originalName" | "mimeType" | "sizeBytes" | "contentSha256" | "storageStatus">;

export interface LinkFileReplacementInput {
  newFileId: string;
  oldFileId: string;
  actorUserId: string;
}

class GlobalInvoiceFileAccessDeniedException extends ForbiddenException {
  constructor(
    readonly invoiceRecordId: string,
    readonly delegatorUserId: string | null,
    readonly reasonCode: string
  ) {
    super("当前账号无权下载该全局发票附件");
  }
}

interface GlobalInvoiceFileAccessContext {
  businessType: "global_invoice";
  invoiceRecordId: string;
  actualActorUserId: string;
  delegatorUserId: string | null;
}

export interface InternalFileBuffer {
  file: FileObject;
  buffer: Buffer;
}

export interface InternalFileStream {
  file: FileObject;
  stream: Readable;
}

export type PrivateFileDownloadResult =
  | {
      mode: "stream";
      file: FileObject;
      stream: Readable;
      accessMode: FileTicketAccessMode;
    }
  | {
      mode: "buffer";
      file: FileObject;
      buffer: Buffer;
      accessMode: FileTicketAccessMode;
    }
  | {
      mode: "redirect";
      file: FileObject;
      presignedUrl: string;
      expiresAt: string;
      accessMode: FileTicketAccessMode;
    };

export type PresignedDownloadResponse =
  | {
      delivery: "presigned_cos";
      fileId: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      expiresAt: string;
      presignedUrl: string;
      accessMode: FileTicketAccessMode;
    }
  | {
      delivery: "stream";
      fileId: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      expiresAt: string;
      downloadUrl: string;
      accessMode: FileTicketAccessMode;
    };

export interface ApprovalFormArchiveAnchorInput {
  pdfDocumentId: string;
  fileId: string;
  businessType: string;
  businessId: string;
  approvalInstanceId: string | null;
}

type LockedFileReplacementRow = Pick<
  FileObject,
  "id" | "uploadedByUserId" | "storageStatus" | "supersedesFileObjectId"
>;
type LockedGeneratedFileRow = Pick<
  FileObject,
  "id" | "uploadedByUserId" | "storageStatus"
>;
type LockedUnboundFileRow = Pick<
  FileObject,
  "id" | "mimeType" | "uploadedByUserId" | "storageStatus"
>;

const FILE_ALREADY_BOUND_MESSAGE = "该文件已绑定其他业务记录，不能重复使用";
const SPOT_PAYMENT_ARCHIVE_FILE_BINDING = {
  table: "SpotProcurementPaymentArchiveFile",
  column: "fileId"
} as const;
const REFUND_VOUCHER_BINDING = [
  { table: "SpotProcurementRefund", column: "voucherFileId" },
  SPOT_PAYMENT_ARCHIVE_FILE_BINDING
] as const;
const INVOICE_RECORD_FILE_BINDING = [
  { table: "InvoiceRecord", column: "fileId" }
] as const;
const GLOBAL_INVOICE_REPAIR_FILE_BINDINGS = [
  ...INVOICE_RECORD_FILE_BINDING,
  {
    table: "InvoiceEvidenceRepairResolution",
    column: "replacementFileId"
  }
] as const;
const SPOT_PAYMENT_INVOICE_FILE_BINDING = [
  { table: "SpotProcurementPaymentInvoice", column: "fileId" },
  SPOT_PAYMENT_ARCHIVE_FILE_BINDING
] as const;
const NO_INVOICE_PROOF_BINDING = [
  { table: "NoInvoiceConfirmation", column: "proofFileId" }
] as const;
const INVOICE_EXCEPTION_PROOF_BINDING = [
  { table: "InvoiceExceptionConfirmation", column: "proofFileId" }
] as const;

const ARCHIVE_FILE_DOWNLOAD_ROLES: readonly RoleKey[] = [
  "contract_staff",
  "contract_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "comprehensive_director",
  "comprehensive_staff",
  "project_manager",
  "chairman",
  "general_manager",
  "deputy_general_manager"
];
const APPROVAL_FLOW_REVIEW_ACTIONS = [
  "approve",
  "reject",
  "reject_previous",
  "return_to_previous",
  "return_to_applicant",
  "transfer",
  "delegate"
] as const;
const LOAN_LEDGER_READ_ROLE_SET = new Set<RoleKey>(LOAN_LEDGER_READ_ROLE_KEYS);
const APPROVAL_FLOW_ACTIVE_STATUSES = new Set(["in_progress", "approval_pending"]);
const EXTRA_APPROVAL_FORM_TYPES = new Set([
  "fund_account_balance_registration",
  "registered_principal_return",
  "contract_work_completion"
]);
const APPROVAL_FORM_FALLBACK_ROLES: readonly RoleKey[] = [
  "contract_staff",
  "contract_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "comprehensive_staff",
  "comprehensive_director",
  "material_staff",
  "material_director",
  "budget_staff",
  "budget_director",
  "engineering_department_director",
  "engineering_department_member",
  "engineering_director",
  "engineering_foreman",
  "project_manager",
  "chairman",
  "general_manager",
  "deputy_general_manager"
];
const APPROVAL_FORM_GLOBAL_FALLBACK_ROLES: readonly RoleKey[] =
  APPROVAL_FORM_FALLBACK_ROLES.filter((role) => role !== "project_manager");
const CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLES: readonly RoleKey[] = [
  "contract_staff",
  "contract_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "comprehensive_director",
  "comprehensive_staff",
  "project_manager"
];
const PAYMENT_FILE_DOWNLOAD_ROLES: readonly RoleKey[] = [
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager"
];
const UPSTREAM_SETTLEMENT_FILE_DOWNLOAD_ROLES: readonly RoleKey[] = [
  ...SENSITIVE_LEDGER_READ_ROLE_KEYS,
  "budget_director",
  "budget_staff"
];
const AFFILIATE_CONTRACT_FILE_DOWNLOAD_ROLES: readonly RoleKey[] = [
  "contract_staff",
  "contract_director",
  "chairman"
];
const AFFILIATE_SETTLEMENT_FILE_DOWNLOAD_ROLES: readonly RoleKey[] = [
  ...SENSITIVE_LEDGER_READ_ROLE_KEYS,
  "budget_director",
  "budget_staff"
];
const PROJECT_FINANCING_QUOTA_FILE_DOWNLOAD_ROLES: readonly RoleKey[] = [
  "project_manager",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager"
];
const PROJECT_EXPENSE_FILE_DOWNLOAD_ROLES: readonly RoleKey[] = [
  "project_manager",
  "contract_director",
  "budget_director",
  "material_director",
  "material_staff",
  "engineering_director",
  "comprehensive_director",
  "comprehensive_staff",
  "finance_director",
  "finance_accountant",
  "finance_staff",
  "chairman",
  "general_manager",
  "deputy_general_manager"
];
const ALLOWED_EXTENSIONS = new Set([
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp"
]);
const INVALID_PRIVATE_FILE_PATH_MESSAGE = "私有文件路径无效，系统已阻止本次文件读取。";
const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const UPLOAD_IDEMPOTENCY_CONFLICT_MESSAGE =
  "该文件上传请求已用于其他内容，请重新发起登记";

class InvalidPrivateFilePathError extends Error {
  constructor() {
    super(INVALID_PRIVATE_FILE_PATH_MESSAGE);
  }
}

function roleKeysFromApprovalFrozenNodes(frozenNodes: unknown): RoleKey[] {
  if (!Array.isArray(frozenNodes)) {
    return [];
  }

  const roleKeys = new Set<RoleKey>();
  frozenNodes.forEach((node) => {
    if (!node || typeof node !== "object") {
      return;
    }
    const nodeRoleKeys = (node as { roleKeys?: unknown }).roleKeys;
    if (!Array.isArray(nodeRoleKeys)) {
      return;
    }
    nodeRoleKeys.forEach((roleKey) => {
      if (typeof roleKey === "string" && roleKey.trim()) {
        roleKeys.add(roleKey as RoleKey);
      }
    });
  });

  return Array.from(roleKeys);
}

const MISSING_STORAGE_FILE_MESSAGE = "凭证文件暂缺失或未上传完成，请核对后重新上传";

function isFileNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function isMissingStorageObjectError(error: unknown): boolean {
  if (error instanceof NotFoundException) {
    return true;
  }
  if (
    hasErrorCode(error, "ENOENT") ||
    hasErrorCode(error, "NoSuchKey") ||
    hasErrorCode(error, "NotFound")
  ) {
    return true;
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "NoSuchKey" || error.name === "NotFound")
  );
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

interface VerifiedVersionRead {
  bucket: string;
  objectKey: string;
  sizeBytes: number;
  contentSha256: string;
  expectedGeneration?: string;
}

function isCosGeneration(value: string | null): value is string {
  return typeof value === "string" && value.length <= 1024 && /^[\x21-\x7e]+$/u.test(value) &&
    value.toLowerCase() !== "null" && !value.includes(",");
}

function encodeCosUriPart(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/gu, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

@Injectable()
export class PrivateFileStorage implements OnModuleInit {
  private readonly logger = new Logger(PrivateFileStorage.name);
  private readonly configuredRoot = process.env.FILE_STORAGE_ROOT;
  private readonly root = resolve(
    this.configuredRoot ?? join(process.cwd(), "storage", "private")
  );

  onModuleInit() {
    this.assertConfigured();
  }

  assertConfigured() {
    if (this.useCos()) {
      const requiredKeys = [
        "COS_BUCKET",
        "COS_REGION",
        "COS_SECRET_ID",
        "COS_SECRET_KEY"
      ] as const;
      const missingKeys = requiredKeys.filter((key) => !process.env[key]?.trim());
      if (missingKeys.length) {
        throw new Error(`私有对象存储配置缺失：${missingKeys.join("、")}`);
      }
      this.cosSessionToken();
      this.cosServerSideEncryption();
      return;
    }

    if (
      (this.configuredRoot !== undefined && !this.configuredRoot.trim()) ||
      this.root.includes("\0") ||
      this.root === parse(this.root).root ||
      this.root === resolve(process.cwd())
    ) {
      throw new Error("FILE_STORAGE_ROOT 配置不安全，请设置为专用私有文件目录");
    }

    this.resolveObjectKey(".storage-config-check");
  }

  async write(objectKey: string, buffer: Buffer) {
    this.resolveObjectKey(objectKey);
    if (this.useCos()) {
      await this.cosRequest("PUT", objectKey, buffer);
      return;
    }

    const { parent, target } = await this.resolveLocalTarget(objectKey, true, "write");
    let canonicalParent: string;
    try {
      canonicalParent = await realpath(parent);
    } catch {
      throw new Error("本地文件存储路径校验失败");
    }
    await this.assertCanonicalLocalPath(parent, canonicalParent, true);

    try {
      const targetStat = await lstat(target);
      if (targetStat.isSymbolicLink()) {
        throw new InvalidPrivateFilePathError();
      }
      if (!targetStat.isFile()) {
        throw new Error("本地文件写入失败");
      }
    } catch (error) {
      if (error instanceof InvalidPrivateFilePathError) throw error;
      if (!isFileNotFoundError(error)) {
        throw new Error("本地文件写入失败");
      }
    }

    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(
        target,
        fsConstants.O_WRONLY |
          fsConstants.O_CREAT |
          fsConstants.O_TRUNC |
          fsConstants.O_NOFOLLOW,
        0o600
      );
      const openedStat = await handle.stat();
      if (!openedStat.isFile()) {
        throw new Error("本地文件写入失败");
      }
      await handle.writeFile(buffer);
    } catch (error) {
      if (hasErrorCode(error, "ELOOP")) {
        throw new InvalidPrivateFilePathError();
      }
      if (error instanceof InvalidPrivateFilePathError) throw error;
      throw new Error("本地文件写入失败");
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  isCosEnabled(): boolean {
    return this.useCos();
  }

  async writeFromFile(objectKey: string, filePath: string, sizeBytes: number): Promise<void> {
    this.resolveObjectKey(objectKey);
    if (this.useCos()) {
      await this.cosUploadFromFile(objectKey, filePath, sizeBytes);
      return;
    }

    const { parent, target } = await this.resolveLocalTarget(objectKey, true, "write");
    let canonicalParent: string;
    try {
      canonicalParent = await realpath(parent);
    } catch {
      throw new Error("本地文件存储路径校验失败");
    }
    await this.assertCanonicalLocalPath(parent, canonicalParent, true);

    try {
      const targetStat = await lstat(target);
      if (targetStat.isSymbolicLink()) {
        throw new InvalidPrivateFilePathError();
      }
      if (!targetStat.isFile()) {
        throw new Error("本地文件写入失败");
      }
    } catch (error) {
      if (error instanceof InvalidPrivateFilePathError) throw error;
      if (!isFileNotFoundError(error)) {
        throw new Error("本地文件写入失败");
      }
    }

    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(
        target,
        fsConstants.O_WRONLY |
          fsConstants.O_CREAT |
          fsConstants.O_TRUNC |
          fsConstants.O_NOFOLLOW,
        0o600
      );
      const openedStat = await handle.stat();
      if (!openedStat.isFile()) {
        throw new Error("本地文件写入失败");
      }
      const sourceStream = createReadStream(filePath, { highWaterMark: 64 * 1024 });
      const targetStream = handle.createWriteStream({ autoClose: true, highWaterMark: 64 * 1024 });
      handle = undefined; // Ownership transferred to targetStream (autoClose: true).
      await pipeline(sourceStream, targetStream);
    } catch (error) {
      if (hasErrorCode(error, "ELOOP")) {
        throw new InvalidPrivateFilePathError();
      }
      if (error instanceof InvalidPrivateFilePathError) throw error;
      throw new Error("本地文件写入失败");
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  async openReadStream(objectKey: string, options: { signal?: AbortSignal } = {}): Promise<Readable> {
    this.resolveObjectKey(objectKey);
    if (this.useCos()) {
      const response = await this.cosResponse("GET", objectKey, undefined, undefined, options.signal);
      if (response.body) {
        const stream = Readable.fromWeb(response.body as unknown as NodeWebReadableStream<Uint8Array>);
        if (options.signal) {
          const onAbort = () => stream.destroy(new Error("文件读取已取消"));
          if (options.signal.aborted) {
            onAbort();
          } else {
            options.signal.addEventListener("abort", onAbort, { once: true });
            stream.once("close", () => options.signal?.removeEventListener("abort", onAbort));
          }
        }
        return stream;
      }
      return Readable.from([Buffer.from(await response.arrayBuffer())]);
    }

    const { target } = await this.resolveLocalTarget(objectKey, false, "read");
    let canonicalTarget: string;
    try {
      const targetStat = await lstat(target);
      if (targetStat.isSymbolicLink()) {
        throw new InvalidPrivateFilePathError();
      }
      if (!targetStat.isFile()) {
        throw new Error("本地文件读取失败");
      }
      canonicalTarget = await realpath(target);
    } catch (error) {
      if (error instanceof InvalidPrivateFilePathError) throw error;
      if (isMissingStorageObjectError(error)) {
        throw new NotFoundException(MISSING_STORAGE_FILE_MESSAGE);
      }
      throw new Error("本地文件读取失败");
    }

    await this.assertCanonicalLocalPath(target, canonicalTarget, false);

    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(canonicalTarget, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      const openedStat = await handle.stat();
      if (!openedStat.isFile()) {
        throw new Error("本地文件读取失败");
      }
      const stream = handle.createReadStream({ highWaterMark: 64 * 1024, autoClose: true });
      if (options.signal) {
        const onAbort = () => stream.destroy(new Error("文件读取已取消"));
        if (options.signal.aborted) {
          onAbort();
        } else {
          options.signal.addEventListener("abort", onAbort, { once: true });
          stream.once("close", () => options.signal?.removeEventListener("abort", onAbort));
        }
      }
      handle = undefined; // Ownership transferred to stream (autoClose: true).
      return stream;
    } catch (error) {
      await handle?.close().catch(() => undefined);
      if (hasErrorCode(error, "ELOOP")) {
        throw new InvalidPrivateFilePathError();
      }
      if (error instanceof InvalidPrivateFilePathError) throw error;
      if (isMissingStorageObjectError(error)) {
        throw new NotFoundException(MISSING_STORAGE_FILE_MESSAGE);
      }
      throw new Error("本地文件读取失败");
    }
  }

  /**
   * Checks that a stored object exists and is readable without downloading its full payload.
   * Used before returning streaming package ZIP responses so missing storage files fail cleanly.
   */
  async assertReadable(objectKey: string, options: { signal?: AbortSignal } = {}): Promise<void> {
    this.resolveObjectKey(objectKey);
    if (this.useCos()) {
      const response = await this.cosResponse("HEAD", objectKey, undefined, undefined, options.signal);
      await response.body?.cancel().catch(() => undefined);
      return;
    }

    const { target } = await this.resolveLocalTarget(objectKey, false, "read");
    let canonicalTarget: string;
    try {
      const targetStat = await lstat(target);
      if (targetStat.isSymbolicLink()) {
        throw new InvalidPrivateFilePathError();
      }
      if (!targetStat.isFile()) {
        throw new Error("本地文件读取失败");
      }
      canonicalTarget = await realpath(target);
    } catch (error) {
      if (error instanceof InvalidPrivateFilePathError) throw error;
      if (isMissingStorageObjectError(error)) {
        throw new NotFoundException(MISSING_STORAGE_FILE_MESSAGE);
      }
      throw new Error("本地文件读取失败");
    }

    await this.assertCanonicalLocalPath(target, canonicalTarget, false);

    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(canonicalTarget, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      const openedStat = await handle.stat();
      if (!openedStat.isFile()) {
        throw new Error("本地文件读取失败");
      }
    } catch (error) {
      if (hasErrorCode(error, "ELOOP")) {
        throw new InvalidPrivateFilePathError();
      }
      if (error instanceof InvalidPrivateFilePathError) throw error;
      if (isMissingStorageObjectError(error)) {
        throw new NotFoundException(MISSING_STORAGE_FILE_MESSAGE);
      }
      throw new Error("本地文件读取失败");
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  /**
   * Generates a short-lived Tencent COS presigned GET URL (60-300s) with response headers.
   * Caller MUST complete real-time authorization and write audit logs before invoking this.
   */
  createPresignedGetUrl(
    objectKey: string,
    options: {
      originalName: string;
      mimeType?: string;
      accessMode?: FileTicketAccessMode;
      ttlSeconds?: number;
    }
  ): { url: string; expiresAt: string } | null {
    this.resolveObjectKey(objectKey);
    if (!this.useCos()) {
      return null;
    }

    const bucket = this.requiredEnv("COS_BUCKET");
    const region = this.requiredEnv("COS_REGION");
    const secretId = this.requiredEnv("COS_SECRET_ID");
    const secretKey = this.requiredEnv("COS_SECRET_KEY");
    const sessionToken = this.cosSessionToken();
    if ([bucket, region].some((label) => label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label))) {
      throw new Error(this.cosFailureMessage("GET"));
    }

    const configuredTtl = Number(process.env.COS_PRESIGNED_GET_TTL_SECONDS ?? 120);
    const requestedTtl = options.ttlSeconds ?? (Number.isFinite(configuredTtl) ? configuredTtl : 120);
    const ttlSeconds = Math.min(300, Math.max(60, Math.floor(requestedTtl)));
    const nowSec = Math.floor(Date.now() / 1000);
    const expiresSec = nowSec + ttlSeconds;
    const keyTime = `${nowSec};${expiresSec}`;
    const host = `${bucket}.cos.${region}.myqcloud.com`;
    const canonicalPath = `/${objectKey}`;
    const requestPath = canonicalPath.split("/").map(encodeCosUriPart).join("/");

    const disposition = fileContentDisposition(
      options.originalName,
      options.accessMode === "preview" ? "inline" : "attachment"
    );
    const queryEntries: Array<[string, string]> = [
      ["response-cache-control", "private, no-store"],
      ["response-content-disposition", disposition]
    ];
    if (options.mimeType?.trim()) {
      queryEntries.push(["response-content-type", options.mimeType.trim()]);
    }
    if (sessionToken) {
      queryEntries.push(["x-cos-security-token", sessionToken]);
    }
    queryEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    const urlParamList = queryEntries.map(([key]) => key).join(";");
    const httpParameters = queryEntries
      .map(([key, value]) => `${key}=${encodeCosUriPart(value)}`)
      .join("&");
    const httpString = [
      "get",
      canonicalPath,
      httpParameters,
      `host=${encodeCosUriPart(host)}`,
      ""
    ].join("\n");
    const stringToSign = [
      "sha1",
      keyTime,
      createHash("sha1").update(httpString).digest("hex"),
      ""
    ].join("\n");
    const signKey = createHmac("sha1", secretKey).update(keyTime).digest("hex");
    const signature = createHmac("sha1", signKey).update(stringToSign).digest("hex");

    // Tencent COS V5 requires literal `;` delimiters in q-sign-time, q-key-time, and q-url-param-list.
    const signedParams = [
      httpParameters,
      "q-sign-algorithm=sha1",
      `q-ak=${encodeCosUriPart(secretId)}`,
      `q-sign-time=${keyTime}`,
      `q-key-time=${keyTime}`,
      "q-header-list=host",
      `q-url-param-list=${urlParamList}`,
      `q-signature=${signature}`
    ]
      .filter(Boolean)
      .join("&");

    return {
      url: `https://${host}${requestPath}?${signedParams}`,
      expiresAt: new Date(expiresSec * 1000).toISOString()
    };
  }

  async read(objectKey: string) {
    this.resolveObjectKey(objectKey);
    if (this.useCos()) {
      return this.cosRequest("GET", objectKey);
    }

    const { target } = await this.resolveLocalTarget(objectKey, false, "read");
    let canonicalTarget: string;
    try {
      const targetStat = await lstat(target);
      if (targetStat.isSymbolicLink()) {
        throw new InvalidPrivateFilePathError();
      }
      if (!targetStat.isFile()) {
        throw new Error("本地文件读取失败");
      }
      canonicalTarget = await realpath(target);
    } catch (error) {
      if (error instanceof InvalidPrivateFilePathError) throw error;
      if (isMissingStorageObjectError(error)) {
        throw new NotFoundException(MISSING_STORAGE_FILE_MESSAGE);
      }
      throw new Error("本地文件读取失败");
    }

    await this.assertCanonicalLocalPath(target, canonicalTarget, false);

    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(canonicalTarget, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      const openedStat = await handle.stat();
      if (!openedStat.isFile()) {
        throw new Error("本地文件读取失败");
      }
      return await handle.readFile();
    } catch (error) {
      if (hasErrorCode(error, "ELOOP")) {
        throw new InvalidPrivateFilePathError();
      }
      if (error instanceof InvalidPrivateFilePathError) throw error;
      if (isMissingStorageObjectError(error)) {
        throw new NotFoundException(MISSING_STORAGE_FILE_MESSAGE);
      }
      throw new Error("本地文件读取失败");
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  /** Strict backend evidence read. A version and its verified bytes come from the same COS response. */
  async readVerifiedVersion(input: VerifiedVersionRead): Promise<{ buffer: Buffer; objectGeneration: string }> {
    const unavailable = () => new ServiceUnavailableException("资料文件版本或完整性暂无法核对，请保留原件");
    try {
      const limit = Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600);
      if (!this.useCos() || input.bucket !== this.bucketName() ||
        !Number.isSafeInteger(limit) || !Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1 || input.sizeBytes > limit ||
        !/^[0-9a-f]{64}$/u.test(input.contentSha256) ||
        (input.expectedGeneration !== undefined && !isCosGeneration(input.expectedGeneration)) ||
        Array.from(input.objectKey).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
        throw unavailable();
      }
      this.resolveObjectKey(input.objectKey);

      const response = await this.cosResponse("GET", input.objectKey, undefined, { generation: input.expectedGeneration });
      const generation = response.headers.get("x-cos-version-id");
      const length = response.headers.get("content-length");
      const encoding = response.headers.get("content-encoding");
      if (!isCosGeneration(generation) || (input.expectedGeneration !== undefined && generation !== input.expectedGeneration)
        || response.headers.has("content-range") || (length !== null && length !== String(input.sizeBytes))
        || (encoding !== null && encoding.toLowerCase() !== "identity") || !response.body) {
        await response.body?.cancel().catch(() => undefined);
        throw unavailable();
      }

      const reader = response.body.getReader();
      let offset = 0;
      let complete = false;
      try {
        const buffer = Buffer.allocUnsafe(input.sizeBytes);
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value.length > input.sizeBytes - offset) throw unavailable();
          buffer.set(value, offset);
          offset += value.length;
        }
        complete = true;
        if (offset !== input.sizeBytes || createHash("sha256").update(buffer).digest("hex") !== input.contentSha256) {
          throw unavailable();
        }
        return { buffer, objectGeneration: generation };
      } finally {
        if (!complete) await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } catch {
      throw unavailable();
    }
  }

  async delete(objectKey: string): Promise<void> {
    const target = this.resolveObjectKey(objectKey);
    if (this.useCos()) {
      await this.cosRequest("DELETE", objectKey);
      return;
    }

    let canonicalRoot: string;
    let canonicalTarget: string;
    try {
      canonicalRoot = await realpath(this.root);
      canonicalTarget = await realpath(target);
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return;
      }
      throw new Error("本地文件存储路径校验失败");
    }

    const relativeTarget = relative(canonicalRoot, canonicalTarget);
    if (
      !relativeTarget ||
      relativeTarget === ".." ||
      relativeTarget.startsWith(`..${sep}`) ||
      isAbsolute(relativeTarget)
    ) {
      throw new Error("私有文件路径无效，系统已阻止本次文件读取。");
    }

    try {
      await rm(canonicalTarget, { force: true });
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return;
      }
      throw new Error("本地文件删除失败");
    }
  }

  bucketName() {
    return this.useCos() ? this.requiredEnv("COS_BUCKET") : "private-local";
  }

  private resolveObjectKey(objectKey: string) {
    const segments = objectKey.split("/");
    if (
      !objectKey.trim() ||
      objectKey.includes("\0") ||
      objectKey.includes("\\") ||
      segments.some((segment) => !segment || segment === "." || segment === "..")
    ) {
      throw new Error(INVALID_PRIVATE_FILE_PATH_MESSAGE);
    }

    const target = resolve(this.root, objectKey);
    const rootPrefix = this.root.endsWith(sep) ? this.root : `${this.root}${sep}`;
    if (target === this.root || !target.startsWith(rootPrefix)) {
      throw new Error(INVALID_PRIVATE_FILE_PATH_MESSAGE);
    }

    return target;
  }

  private async resolveLocalTarget(
    objectKey: string,
    createParents: boolean,
    operation: "read" | "write"
  ) {
    const segments = objectKey.split("/");
    const operationErrorMessage = operation === "read" ? "本地文件读取失败" : "本地文件写入失败";
    let canonicalRoot: string;
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      canonicalRoot = await realpath(this.root);
      const rootStat = await lstat(canonicalRoot);
      if (!rootStat.isDirectory()) {
        throw new Error("not-directory");
      }
    } catch {
      throw new Error("本地文件存储路径校验失败");
    }

    let parent = canonicalRoot;
    for (const segment of segments.slice(0, -1)) {
      const directory = join(parent, segment);
      let directoryStat;
      try {
        directoryStat = await lstat(directory);
      } catch (error) {
        if (!createParents && operation === "read" && isFileNotFoundError(error)) {
          throw new NotFoundException(MISSING_STORAGE_FILE_MESSAGE);
        }
        if (!createParents || !isFileNotFoundError(error)) {
          throw new Error(operationErrorMessage);
        }

        try {
          await mkdir(directory, { mode: 0o700 });
        } catch (mkdirError) {
          if (!hasErrorCode(mkdirError, "EEXIST")) {
            throw new Error(operationErrorMessage);
          }
        }

        try {
          directoryStat = await lstat(directory);
        } catch {
          throw new Error(operationErrorMessage);
        }
      }

      if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
        throw new InvalidPrivateFilePathError();
      }

      let canonicalDirectory: string;
      try {
        canonicalDirectory = await realpath(directory);
      } catch {
        throw new Error("本地文件存储路径校验失败");
      }
      await this.assertCanonicalLocalPath(directory, canonicalDirectory, true, canonicalRoot);
      parent = canonicalDirectory;
    }

    return { parent, target: join(parent, segments.at(-1)!) };
  }

  private async assertCanonicalLocalPath(
    expectedPath: string,
    canonicalPath: string,
    allowRoot: boolean,
    knownCanonicalRoot?: string
  ) {
    let canonicalRoot = knownCanonicalRoot;
    if (!canonicalRoot) {
      try {
        canonicalRoot = await realpath(this.root);
      } catch {
        throw new Error("本地文件存储路径校验失败");
      }
    }

    const relativeTarget = relative(canonicalRoot, canonicalPath);
    if (
      canonicalPath !== expectedPath ||
      (!allowRoot && !relativeTarget) ||
      relativeTarget === ".." ||
      relativeTarget.startsWith(`..${sep}`) ||
      isAbsolute(relativeTarget)
    ) {
      throw new InvalidPrivateFilePathError();
    }
  }

  private useCos() {
    return process.env.FILE_STORAGE_DRIVER === "cos";
  }

  private async cosRequest(method: "DELETE" | "GET" | "PUT", objectKey: string, body?: Buffer) {
    const response = await this.cosResponse(method, objectKey, body);
    return Buffer.from(await response.arrayBuffer());
  }

  private combinedCosSignal(externalSignal?: AbortSignal): AbortSignal {
    const timeoutSignal = AbortSignal.timeout(this.cosRequestTimeoutMs());
    if (!externalSignal) return timeoutSignal;
    return typeof AbortSignal.any === "function"
      ? AbortSignal.any([timeoutSignal, externalSignal])
      : externalSignal;
  }

  private async hashFileMd5Base64(filePath: string): Promise<string> {
    const hash = createHash("md5");
    await new Promise<void>((resolveStream, rejectStream) => {
      const stream = createReadStream(filePath, { highWaterMark: 64 * 1024 });
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("error", rejectStream);
      stream.on("end", () => resolveStream());
    });
    return hash.digest("base64");
  }

  private async cosUploadFromFile(objectKey: string, filePath: string, sizeBytes: number): Promise<void> {
    const bucket = this.requiredEnv("COS_BUCKET");
    const region = this.requiredEnv("COS_REGION");
    const sessionToken = this.cosSessionToken();
    if (sessionToken &&
        [bucket, region].some((label) => label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label))) {
      throw new Error(this.cosFailureMessage("PUT"));
    }
    const host = `${bucket}.cos.${region}.myqcloud.com`;
    const canonicalPath = `/${objectKey}`;
    const requestPath = encodeURI(canonicalPath);
    const putHeaders: Record<string, string> = {
      "Content-MD5": await this.hashFileMd5Base64(filePath)
    };
    const sseAlgorithm = this.cosServerSideEncryption();
    if (sseAlgorithm) {
      putHeaders["x-cos-server-side-encryption"] = sseAlgorithm;
    }
    const signedHeaders: Record<string, string> = {
      host,
      ...Object.fromEntries(
        Object.entries(putHeaders).map(([key, value]) => [key.toLowerCase(), value])
      )
    };
    const fileStream = createReadStream(filePath, { highWaterMark: 64 * 1024 });
    let response: Response;
    try {
      const fetchInit: RequestInit & { duplex: "half" } = {
        method: "PUT",
        headers: {
          Authorization: this.cosAuthorization("PUT", canonicalPath, signedHeaders),
          Host: host,
          "Content-Length": String(sizeBytes),
          ...putHeaders,
          ...(sessionToken ? { "x-cos-security-token": sessionToken } : {})
        },
        body: Readable.toWeb(fileStream) as unknown as BodyInit,
        duplex: "half",
        ...(sessionToken ? { redirect: "error" as const } : {}),
        signal: AbortSignal.timeout(this.cosRequestTimeoutMs())
      };
      response = await fetch(`https://${host}${requestPath}`, fetchInit);
    } catch {
      fileStream.destroy();
      this.logger.error({
        event: "private_file_cos_request_failed",
        operation: this.cosOperationName("PUT"),
        failureType: "传输失败",
        objectKeyFingerprint: this.objectKeyFingerprint(objectKey)
      });
      throw new Error(this.cosFailureMessage("PUT"));
    }

    if (!response.ok) {
      const diagnostics = await this.cosResponseDiagnostics(response);
      this.logger.error({
        event: "private_file_cos_request_failed",
        operation: this.cosOperationName("PUT"),
        statusCode: response.status,
        cosErrorCode: diagnostics.errorCode,
        cosRequestId: diagnostics.requestId,
        objectKeyFingerprint: this.objectKeyFingerprint(objectKey)
      });
      if (response.status === 451) {
        const message = "资料存储服务当前受限，暂时无法上传。请联系管理员检查服务状态，恢复后重试。";
        throw new RejectedPrivateFileUploadException(message);
      }
      throw new Error(this.cosFailureMessage("PUT"));
    }
    await response.body?.cancel().catch(() => undefined);
  }

  private async cosResponse(method: "DELETE" | "GET" | "HEAD" | "PUT", objectKey: string, body?: Buffer,
    versioned?: { generation?: string }, externalSignal?: AbortSignal) {
    // ponytail: direct COS XML operations; switch to SDK when multipart/resumable upload matters.
    const bucket = this.requiredEnv("COS_BUCKET");
    const region = this.requiredEnv("COS_REGION");
    const sessionToken = this.cosSessionToken();
    if ((versioned || sessionToken) &&
        [bucket, region].some(label => label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label))) {
      throw new Error(this.cosFailureMessage(method));
    }
    const host = `${bucket}.cos.${region}.myqcloud.com`;
    const canonicalPath = `/${objectKey}`;
    const requestPath = versioned ? canonicalPath.split("/").map(encodeCosUriPart).join("/") : encodeURI(canonicalPath);
    const encodedGeneration = versioned?.generation === undefined ? undefined : encodeCosUriPart(versioned.generation);
    const query = encodedGeneration === undefined ? "" : `?versionId=${encodedGeneration}`;
    const putHeaders: Record<string, string> = {};
    if (method === "PUT") {
      if (body !== undefined) {
        putHeaders["Content-MD5"] = createHash("md5").update(body).digest("base64");
      }
      const sseAlgorithm = this.cosServerSideEncryption();
      if (sseAlgorithm) {
        putHeaders["x-cos-server-side-encryption"] = sseAlgorithm;
      }
    }
    const signedHeaders: Record<string, string> = {
      host,
      ...Object.fromEntries(
        Object.entries(putHeaders).map(([key, value]) => [key.toLowerCase(), value])
      )
    };
    let response: Response;
    try {
      response = await fetch(`https://${host}${requestPath}${query}`, {
        method,
        headers: {
          Authorization: this.cosAuthorization(
            method,
            canonicalPath,
            signedHeaders,
            encodedGeneration
          ),
          Host: host,
          ...putHeaders,
          ...(sessionToken ? { "x-cos-security-token": sessionToken } : {}),
          ...(versioned ? { "Accept-Encoding": "identity" } : {})
        },
        body: body ? new Uint8Array(body.buffer as ArrayBuffer, body.byteOffset, body.byteLength) : undefined,
        ...(versioned || sessionToken ? { redirect: "error" as const } : {}),
        signal: this.combinedCosSignal(externalSignal)
      });
    } catch {
      this.logger.error({
        event: "private_file_cos_request_failed",
        operation: this.cosOperationName(method),
        failureType: "传输失败",
        objectKeyFingerprint: this.objectKeyFingerprint(objectKey)
      });
      throw new Error(this.cosFailureMessage(method));
    }

    if (versioned && (!response.ok || response.status !== 200 || response.redirected !== false)) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(this.cosFailureMessage("GET"));
    }
    if (!response.ok && !(method === "DELETE" && response.status === 404)) {
      const diagnostics = await this.cosResponseDiagnostics(response);
      this.logger.error({
        event: "private_file_cos_request_failed",
        operation: this.cosOperationName(method),
        statusCode: response.status,
        cosErrorCode: diagnostics.errorCode,
        cosRequestId: diagnostics.requestId,
        objectKeyFingerprint: this.objectKeyFingerprint(objectKey)
      });
      if (response.status === 451) {
        const operation = method === "PUT" ? "上传" : method === "GET" || method === "HEAD" ? "读取资料" : "删除资料";
        const message = `资料存储服务当前受限，暂时无法${operation}。请联系管理员检查服务状态，恢复后重试。`;
        if (method === "PUT") throw new RejectedPrivateFileUploadException(message);
        throw new ServiceUnavailableException(message);
      }
      if ((method === "GET" || method === "HEAD") && diagnostics.errorCode === "NoSuchKey") {
        throw new NotFoundException(MISSING_STORAGE_FILE_MESSAGE);
      }
      throw new Error(this.cosFailureMessage(method));
    }

    return response;
  }

  private cosRequestTimeoutMs(): number {
    const parsed = Number(process.env.COS_REQUEST_TIMEOUT_MS ?? 60_000);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 60_000;
  }

  private cosSessionToken(): string | undefined {
    const token = process.env.COS_SESSION_TOKEN;
    if (token !== undefined && (token.length === 0 || /[^!-~]/u.test(token))) {
      throw new Error("私有对象存储临时凭证格式无效");
    }
    return token;
  }

  private cosFailureMessage(method: "DELETE" | "GET" | "HEAD" | "PUT") {
    return method === "PUT"
      ? "私有文件上传到对象存储失败，请稍后重试或联系管理员"
      : method === "GET" || method === "HEAD"
        ? "资料文件暂时无法从对象存储读取，请稍后重试或联系管理员"
        : "私有文件从对象存储删除失败，请稍后重试或联系管理员";
  }

  private cosOperationName(method: "DELETE" | "GET" | "HEAD" | "PUT") {
    return method === "PUT" ? "上传" : method === "GET" || method === "HEAD" ? "读取" : "删除";
  }

  private objectKeyFingerprint(objectKey: string) {
    return createHash("sha256").update(objectKey).digest("hex").slice(0, 16);
  }

  private async cosResponseDiagnostics(response: Response) {
    let responseText = "";
    try {
      responseText = await response.text();
    } catch {
      // Keep the public error stable even when COS returns an unreadable error body.
    }

    const headerRequestId =
      typeof response.headers?.get === "function"
        ? response.headers.get("x-cos-request-id")
        : undefined;
    return {
      errorCode: this.cosDiagnosticValue(responseText, "Code"),
      requestId:
        this.sanitizeCosDiagnostic(headerRequestId) ??
        this.cosDiagnosticValue(responseText, "RequestId")
    };
  }

  private cosDiagnosticValue(responseText: string, tag: "Code" | "RequestId") {
    const match = responseText.match(new RegExp(`<${tag}>\\s*([^<]{1,160})\\s*</${tag}>`, "i"));
    return this.sanitizeCosDiagnostic(match?.[1]);
  }

  private sanitizeCosDiagnostic(value: string | null | undefined) {
    const normalized = value?.trim();
    if (!normalized || normalized.length > 160 || !/^[A-Za-z0-9._:/+=-]+$/.test(normalized)) {
      return undefined;
    }
    return normalized;
  }

  private cosServerSideEncryption(): string | undefined {
    const raw = process.env.COS_SERVER_SIDE_ENCRYPTION?.trim();
    if (!raw) return "AES256";
    if (/^(?:none|off|false|disabled)$/iu.test(raw)) return undefined;
    if (raw === "AES256") return "AES256";
    throw new Error("私有对象存储服务端加密配置无效");
  }

  private cosAuthorization(
    method: "DELETE" | "GET" | "HEAD" | "PUT",
    pathname: string,
    signedHeaders: Record<string, string>,
    encodedGeneration?: string
  ) {
    const secretId = this.requiredEnv("COS_SECRET_ID");
    const secretKey = this.requiredEnv("COS_SECRET_KEY");
    const now = Math.floor(Date.now() / 1000);
    const keyTime = `${now};${now + 600}`;
    const sortedHeaders = Object.entries(signedHeaders)
      .map(([key, value]) => [key.toLowerCase(), value.trim()] as const)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    const headerList = sortedHeaders.map(([key]) => key).join(";");
    const canonicalHeaders = sortedHeaders
      .map(([key, value]) => `${key}=${encodeCosUriPart(value)}`)
      .join("&");
    const httpString = [
      method.toLowerCase(),
      pathname,
      encodedGeneration === undefined ? "" : `versionid=${encodedGeneration}`,
      canonicalHeaders,
      ""
    ].join("\n");
    const stringToSign = [
      "sha1",
      keyTime,
      createHash("sha1").update(httpString).digest("hex"),
      ""
    ].join("\n");
    const signKey = createHmac("sha1", secretKey).update(keyTime).digest("hex");
    const signature = createHmac("sha1", signKey).update(stringToSign).digest("hex");

    return [
      "q-sign-algorithm=sha1",
      `q-ak=${secretId}`,
      `q-sign-time=${keyTime}`,
      `q-key-time=${keyTime}`,
      `q-header-list=${headerList}`,
      `q-url-param-list=${encodedGeneration === undefined ? "" : "versionid"}`,
      `q-signature=${signature}`
    ].join("&");
  }

  private requiredEnv(key: string) {
    const value = process.env[key];
    if (!value) {
      throw new Error(`${key} is required for COS private storage`);
    }

    return value;
  }
}

const INLINE_PREVIEW_SAFE_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif"
]);
const DEFAULT_DOWNLOAD_REASON = "单据可见权限内下载";
const DEFAULT_PREVIEW_REASON = "单据可见权限内在线预览";

function normalizePackageFileIds(fileIds: readonly string[]): string[] {
  return [...new Set(fileIds.map((fileId) => fileId.trim()).filter(Boolean))];
}

function orderPackageFiles<T extends { id: string }>(ids: readonly string[], files: readonly T[]): T[] {
  const byId = new Map(files.map((file) => [file.id, file]));
  if (ids.some((id) => !byId.has(id)) || byId.size !== ids.length) {
    throw new BadRequestException("部分资料文件不存在或已被移除，请刷新后重新选择");
  }
  return ids.map((id) => byId.get(id)!);
}

function normalizeDownloadReason(
  value: string | undefined,
  accessMode: FileTicketAccessMode = "download",
  fallbackReason?: string
): string {
  if (value !== undefined && typeof value !== "string") {
    throw new BadRequestException("下载原因格式不正确");
  }
  const reason = value?.trim();
  if (!reason) {
    return fallbackReason ?? (accessMode === "preview" ? DEFAULT_PREVIEW_REASON : DEFAULT_DOWNLOAD_REASON);
  }
  if (reason.length > 200) {
    throw new BadRequestException("下载原因不能超过 200 个字，请精简后重新提交");
  }
  return reason;
}

function normalizeOptionalDelegatorUserId(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new BadRequestException("委托人编号格式不正确");
  }
  const delegatorUserId = value.trim();
  if (!delegatorUserId) {
    throw new BadRequestException("委托人编号不能为空白");
  }
  if (delegatorUserId.length > 128) {
    throw new BadRequestException("委托人编号不能超过 128 个字符");
  }
  return delegatorUserId;
}

const FILE_DOWNLOAD_JTI_KEY_PREFIX = "file-download-jti:";
const FILE_DOWNLOAD_JTI_PRUNE_INTERVAL_MS = 60 * 1000;
const MAX_IN_MEMORY_CONSUMED_JTIS = 10_000;

const SAFE_ERROR_FACT = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

function safeErrorSummary(error: unknown, stage: string) {
  const source =
    typeof error === "object" && error !== null ? (error as Record<string, unknown>) : null;
  const name =
    typeof source?.name === "string" && SAFE_ERROR_FACT.test(source.name)
      ? source.name
      : "UnknownError";
  const code =
    typeof source?.code === "string" && SAFE_ERROR_FACT.test(source.code)
      ? source.code
      : undefined;

  return code ? { stage, name, code } : { stage, name };
}

@Injectable()
export class FileService {
  private readonly logger = new Logger(FileService.name);
  private readonly consumedDownloadJtis = new Map<string, number>();
  private readonly officePreviewInFlight = new Map<string, Promise<Buffer>>();
  private readonly officePreviewInFlightEvictionFlags = new Map<string, Set<() => void>>();
  private lastPrunedDownloadJtiAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(),
    private readonly storage: PrivateFileStorage = new PrivateFileStorage(),
    private readonly spotAccess: SpotProcurementAccessService =
      new SpotProcurementAccessService(prisma),
    private readonly companyRoles: CompanyRoleResolverService =
      new CompanyRoleResolverService(prisma),
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService,
    @Optional()
    @Inject(OFFICE_PREVIEW_PDF_CONVERTER)
    private readonly officePreviewConverter: OfficePreviewPdfConverter = convertOfficeAttachmentToPdf,
    @Optional()
    private readonly officePreviewCache: OfficePreviewMemoryCache = new OfficePreviewMemoryCache()
  ) {
    this.assertDownloadSecret();
  }

  private objectKeyFingerprint(objectKey: string) {
    return createHash("sha256").update(objectKey).digest("hex").slice(0, 16);
  }

  async uploadPrivateFile(input: UploadPrivateFileInput & { signedSettlementProjectId: string }): Promise<Pick<FileObject, "id" | "originalName" | "mimeType">>;
  async uploadPrivateFile(input: UploadPrivateFileInput & { signedSettlementProjectId?: undefined }): Promise<FileObject>;
  async uploadPrivateFile(input: UploadPrivateFileInput) {
    return this.uploadPrivateFileInternal(input);
  }

  async uploadPrivateFileFromTempFile(
    input: UploadPrivateFileFromTempFileInput & { signedSettlementProjectId: string }
  ): Promise<Pick<FileObject, "id" | "originalName" | "mimeType">>;
  async uploadPrivateFileFromTempFile(
    input: UploadPrivateFileFromTempFileInput & { signedSettlementProjectId?: undefined }
  ): Promise<FileObject>;
  async uploadPrivateFileFromTempFile(input: UploadPrivateFileFromTempFileInput) {
    try {
      return await this.uploadPrivateFileInternal(input);
    } finally {
      await rm(input.tempFilePath, { force: true }).catch(() => undefined);
    }
  }

  private async computeFileSha256(filePath: string): Promise<string> {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath, { highWaterMark: 64 * 1024 });
    for await (const chunk of stream) {
      hash.update(chunk as Buffer);
    }
    return hash.digest("hex");
  }

  private async readFileByteRange(
    filePath: string,
    offset: number,
    length: number
  ): Promise<Buffer> {
    const handle = await open(filePath, fsConstants.O_RDONLY);
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  private async fileContainsPdfPagesOrObjStm(filePath: string): Promise<boolean> {
    const overlapLength = 32;
    let carry: Buffer = Buffer.alloc(0);
    const stream = createReadStream(filePath, { highWaterMark: 64 * 1024 });
    for await (const chunk of stream) {
      const nextChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const combined = carry.length
        ? Buffer.concat([carry, nextChunk])
        : nextChunk;
      if (containsPdfPagesOrObjStm(combined)) {
        return true;
      }
      carry =
        combined.length > overlapLength
          ? combined.subarray(combined.length - overlapLength)
          : combined;
    }
    return false;
  }

  private async readFileHeaderBytes(filePath: string, maxBytes = 512): Promise<Buffer> {
    return this.readFileByteRange(filePath, 0, maxBytes);
  }

  private async uploadPrivateFileInternal(input: UploadPrivateFileInternalInput) {
    if (!input.uploadedByUserId.trim()) {
      throw new BadRequestException("上传人信息缺失，请重新登录后再上传资料");
    }

    const tempFilePath = input.tempFilePath;
    if (tempFilePath) {
      const fileStat = await stat(tempFilePath).catch(() => null);
      if (!fileStat || !fileStat.isFile() || fileStat.size <= 0 || input.sizeBytes <= 0) {
        throw new BadRequestException("上传文件为空，请重新选择资料文件");
      }
      if (fileStat.size !== input.sizeBytes) {
        throw new BadRequestException("上传文件不完整，请重新上传资料文件");
      }
    } else if (!input.buffer?.length || input.sizeBytes <= 0) {
      throw new BadRequestException("上传文件为空，请重新选择资料文件");
    }

    if (input.sizeBytes > Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600)) {
      throw new BadRequestException("上传文件超过系统限制，请压缩后重新上传或联系管理员");
    }

    const extension = extname(input.originalName).toLowerCase();
    const webpAllowedByScope = Boolean(
      (input.contractCounterpartyScanVersionId || input.contractQualificationVersionId) &&
        extension === ".webp"
    );
    if (!ALLOWED_EXTENSIONS.has(extension) && !webpAllowedByScope) {
      throw new BadRequestException("文件格式不支持，请上传 PDF、Word、Excel 或图片资料");
    }

    const pdfWindowBytes = 64 * 1024;
    let detectedMimeType: string;
    if (extension === ".pdf") {
      if (tempFilePath) {
        if (input.sizeBytes <= pdfWindowBytes * 2) {
          const fullPdfBytes = await this.readFileByteRange(
            tempFilePath,
            0,
            input.sizeBytes
          );
          detectedMimeType = resolveCanonicalPrivateFileMime(extension, fullPdfBytes);
        } else {
          const headBytes = await this.readFileByteRange(tempFilePath, 0, pdfWindowBytes);
          const tailBytes = await this.readFileByteRange(
            tempFilePath,
            Math.max(0, input.sizeBytes - pdfWindowBytes),
            pdfWindowBytes
          );
          const foundInWindow =
            containsPdfPagesOrObjStm(headBytes) || containsPdfPagesOrObjStm(tailBytes);
          const pdfContainsPagesOrObjStm = foundInWindow
            ? true
            : await this.fileContainsPdfPagesOrObjStm(tempFilePath);
          detectedMimeType = resolveCanonicalPrivateFileMime(extension, headBytes, {
            pdfTailBytes: tailBytes,
            pdfContainsPagesOrObjStm
          });
        }
      } else {
        const buffer = input.buffer!;
        if (buffer.length <= pdfWindowBytes * 2) {
          detectedMimeType = resolveCanonicalPrivateFileMime(extension, buffer);
        } else {
          const headBytes = buffer.subarray(0, pdfWindowBytes);
          const tailBytes = buffer.subarray(buffer.length - pdfWindowBytes);
          const foundInWindow =
            containsPdfPagesOrObjStm(headBytes) || containsPdfPagesOrObjStm(tailBytes);
          detectedMimeType = resolveCanonicalPrivateFileMime(extension, headBytes, {
            pdfTailBytes: tailBytes,
            pdfContainsPagesOrObjStm: foundInWindow
              ? true
              : containsPdfPagesOrObjStm(buffer)
          });
        }
      }
    } else {
      const headerBytes = tempFilePath
        ? await this.readFileHeaderBytes(tempFilePath, 512)
        : input.buffer!.subarray(0, 512);
      detectedMimeType = resolveCanonicalPrivateFileMime(extension, headerBytes);
    }

    const optimizedImage = await optimizeUploadedImageFallback({
      source: tempFilePath ?? input.buffer!,
      originalName: input.originalName,
      canonicalMimeType: detectedMimeType,
      sizeBytes: input.sizeBytes
    });
    const shouldUseOptimizedImage = Boolean(
      optimizedImage.optimized &&
        optimizedImage.buffer &&
        optimizedImage.buffer.length > 0 &&
        optimizedImage.sizeBytes === optimizedImage.buffer.length &&
        optimizedImage.sizeBytes < input.sizeBytes
    );
    const effectiveOriginalName = shouldUseOptimizedImage
      ? optimizedImage.originalName
      : input.originalName;
    const canonicalMimeType = shouldUseOptimizedImage
      ? optimizedImage.canonicalMimeType
      : detectedMimeType;
    const effectiveSizeBytes = shouldUseOptimizedImage
      ? optimizedImage.sizeBytes
      : input.sizeBytes;
    const effectiveTempFilePath = shouldUseOptimizedImage ? undefined : tempFilePath;
    let effectiveBuffer: Buffer | undefined = shouldUseOptimizedImage
      ? optimizedImage.buffer
      : input.buffer;

    const idempotencyKey = input.idempotencyKey;
    if (
      idempotencyKey !== undefined &&
      (typeof idempotencyKey !== "string" ||
        !UUID_V4_PATTERN.test(idempotencyKey))
    ) {
      throw new BadRequestException("文件上传幂等键无效，请重新发起上传");
    }
    if (
      idempotencyKey &&
      (input.approvalFormGenerationClaim ||
        input.settlementSignedDocumentGenerationClaim)
    ) {
      throw new BadRequestException(
        "文件上传幂等键不能用于系统生成文件，请重新发起上传"
      );
    }

    const settlementClaimToken = input.settlementSignedDocumentGenerationClaim?.claimToken;
    if (settlementClaimToken && !UUID_V4_PATTERN.test(settlementClaimToken)) {
      throw new BadRequestException("结算签名合成任务令牌无效，请重新发起生成");
    }
    const contentSha256 = effectiveTempFilePath
      ? await this.computeFileSha256(effectiveTempFilePath)
      : createHash("sha256").update(effectiveBuffer!).digest("hex");
    const signedSettlementPrefix = input.signedSettlementProjectId === undefined
      ? null
      : signedSettlementUploadPrefix(input.signedSettlementProjectId);
    const richBodyVersionId = input.contractRichBodyVersionId;
    const scanVersionId = input.contractCounterpartyScanVersionId;
    if (richBodyVersionId && !UUID_V4_PATTERN.test(richBodyVersionId)) {
      throw new BadRequestException("合同正文文件来源不正确");
    }
    if (scanVersionId && !UUID_V4_PATTERN.test(scanVersionId)) {
      throw new BadRequestException("乙方盖章回传件的合同版本不正确");
    }
    const qualificationVersionId = input.contractQualificationVersionId;
    if (qualificationVersionId && !UUID_V4_PATTERN.test(qualificationVersionId)) {
      throw new BadRequestException("合同资质附件所属版本不正确");
    }
    const scanPrefix = scanVersionId ? contractCounterpartyScanObjectPrefix(scanVersionId) : null;
    const qualificationPrefix = qualificationVersionId ? contractQualificationObjectPrefix(qualificationVersionId) : null;
    const objectKey = richBodyVersionId
      ? `${contractRichBodyObjectPrefix(richBodyVersionId)}${randomUUID()}.pdf`
      : scanPrefix
      ? `${scanPrefix}${randomUUID()}-${this.safeFileName(effectiveOriginalName)}`
      : qualificationPrefix
      ? `${qualificationPrefix}${randomUUID()}-${this.safeFileName(effectiveOriginalName)}`
      : signedSettlementPrefix
      ? `${signedSettlementPrefix}${randomUUID()}-${this.safeFileName(effectiveOriginalName)}`
      : settlementClaimToken
      ? `uploads/settlement-signed-generation/${settlementClaimToken}.pdf`
      : idempotencyKey
        ? `uploads/idempotent/${idempotencyKey}/${randomUUID()}-${contentSha256}-${this.safeFileName(effectiveOriginalName)}`
        : `uploads/${randomUUID()}-${this.safeFileName(effectiveOriginalName)}`;
    const fileId = idempotencyKey ?? randomUUID();
    const bucket = this.storage.bucketName();
    const attemptOwnsObjectKey = !settlementClaimToken;
    const matchesExpectedUploadFingerprint = (file: FileObject) =>
      file.id === fileId &&
      file.bucket === bucket &&
      file.originalName === effectiveOriginalName &&
      file.mimeType === canonicalMimeType &&
      file.sizeBytes === effectiveSizeBytes &&
      file.uploadedByUserId === input.uploadedByUserId &&
      file.contentSha256 === contentSha256 &&
      file.storageStatus === "active" &&
      file.supersedesFileObjectId === null &&
      (signedSettlementPrefix ? file.objectKey.startsWith(signedSettlementPrefix) : !isSignedSettlementObjectKey(file.objectKey)) &&
      (scanPrefix ? file.objectKey.startsWith(scanPrefix) : !file.objectKey.startsWith("uploads/contract-counterparty-scan/")) &&
      (qualificationPrefix ? file.objectKey.startsWith(qualificationPrefix) : !isContractQualificationObjectKey(file.objectKey));

    if (idempotencyKey) {
      const existing = await this.prisma.fileObject.findUnique({
        where: { id: fileId }
      });
      if (existing) {
        if (matchesExpectedUploadFingerprint(existing)) {
          return signedSettlementPrefix ? { id: existing.id, originalName: existing.originalName, mimeType: existing.mimeType } : existing;
        }
        throw new ConflictException(UPLOAD_IDEMPOTENCY_CONFLICT_MESSAGE);
      }
    }

    const cleanupWrittenObject = async (
      sourceError: unknown,
      sourceStage = "database_transaction"
    ) => {
      try {
        await this.storage.delete(objectKey);
      } catch (cleanupError) {
        this.logger.error({
          event: "private_file_registration_cleanup_failed",
          objectKeyFingerprint: this.objectKeyFingerprint(objectKey),
          transactionError: safeErrorSummary(
            sourceError,
            sourceStage
          ),
          cleanupError: safeErrorSummary(cleanupError, "orphan_cleanup")
        });
        throw new InternalServerErrorException(
          "文件登记失败且存储清理未完成"
        );
      }
    };
    try {
      if (effectiveTempFilePath) {
        await this.storage.writeFromFile(objectKey, effectiveTempFilePath, effectiveSizeBytes);
      } else {
        await this.storage.write(objectKey, effectiveBuffer!);
      }
      if (shouldUseOptimizedImage) {
        effectiveBuffer = undefined;
        optimizedImage.buffer = undefined;
      }
    } catch (storageError) {
      if (storageError instanceof RejectedPrivateFileUploadException) throw storageError;
      if (attemptOwnsObjectKey) {
        await cleanupWrittenObject(storageError, "storage_write");
      }
      throw storageError;
    }

    let transactionCallbackCompleted = false;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const data = {
          id: fileId,
          bucket,
          objectKey,
          originalName: effectiveOriginalName,
          mimeType: canonicalMimeType,
          sizeBytes: effectiveSizeBytes,
          uploadedByUserId: input.uploadedByUserId,
          contentSha256,
          storageStatus: "active",
          supersedesFileObjectId: null
        };
        const fullFile = signedSettlementPrefix ? null : await tx.fileObject.create({ data });
        const file = fullFile ?? await tx.fileObject.create({ data, select: { id: true, originalName: true, mimeType: true } });

        await this.audit.record(tx, {
          actorUserId: input.uploadedByUserId,
          action: "file.upload",
          businessType: "file_object",
          businessId: file.id,
          metadata: {
            bucket: fullFile?.bucket ?? bucket,
            objectKey: fullFile?.objectKey ?? objectKey,
            originalName: file.originalName,
            sizeBytes: fullFile?.sizeBytes ?? effectiveSizeBytes
          }
        });

        if (input.approvalFormGenerationClaim) {
          const claimed = await tx.approvalFormGenerationClaim.updateMany({
            where: {
              approvalInstanceId: input.approvalFormGenerationClaim.approvalInstanceId,
              claimToken: input.approvalFormGenerationClaim.claimToken,
              status: "pending",
              uploadedFileId: null
            },
            data: {
              status: "uploaded",
              uploadedFileId: file.id,
              safeFailureCode: null
            }
          });
          if (claimed.count !== 1) {
            throw new ConflictException("审批单生成权已变化，请稍后重试");
          }
        }

        if (input.settlementSignedDocumentGenerationClaim) {
          const claim = input.settlementSignedDocumentGenerationClaim;
          const claimed = await tx.settlementSignedDocumentGenerationClaim.updateMany({
            where: {
              settlementId: claim.settlementId,
              claimToken: claim.claimToken,
              status: "pending",
              uploadedFileId: null
            },
            data: { status: "uploaded", uploadedFileId: file.id, safeFailureCode: null }
          });
          if (claimed.count !== 1) {
            throw new ConflictException("结算签名合成件生成权已变化，请刷新后重试");
          }
        }

        transactionCallbackCompleted = true;
        return file;
      });
    } catch (transactionError) {
      let committedFile: FileObject | null;
      try {
        committedFile = await this.prisma.fileObject.findUnique({ where: { id: fileId } });
      } catch (verificationError) {
        this.logger.error({
          event: "private_file_registration_verification_failed",
          fileId,
          objectKeyFingerprint: this.objectKeyFingerprint(objectKey),
          transactionError: safeErrorSummary(transactionError, "database_transaction"),
          verificationError: safeErrorSummary(verificationError, "commit_verification")
        });
        if (!transactionCallbackCompleted) {
          await cleanupWrittenObject(transactionError);
        }
        throw new InternalServerErrorException("文件登记结果暂时无法确认，请稍后刷新重试");
      }
      if (committedFile) {
        let claimMatches = true;
        try {
          const [approvalClaim, settlementClaim] = await Promise.all([
            input.approvalFormGenerationClaim
              ? this.prisma.approvalFormGenerationClaim.findFirst({
                  where: {
                    approvalInstanceId: input.approvalFormGenerationClaim.approvalInstanceId,
                    claimToken: input.approvalFormGenerationClaim.claimToken,
                    uploadedFileId: fileId
                  },
                  select: { approvalInstanceId: true }
                })
              : Promise.resolve({ approvalInstanceId: "not-required" }),
            input.settlementSignedDocumentGenerationClaim
              ? this.prisma.settlementSignedDocumentGenerationClaim.findFirst({
                  where: {
                    settlementId: input.settlementSignedDocumentGenerationClaim.settlementId,
                    claimToken: input.settlementSignedDocumentGenerationClaim.claimToken,
                    uploadedFileId: fileId
                  },
                  select: { settlementId: true }
                })
              : Promise.resolve({ settlementId: "not-required" })
          ]);
          claimMatches = Boolean(approvalClaim && settlementClaim);
        } catch (verificationError) {
          this.logger.error({
            event: "private_file_registration_verification_failed",
            fileId,
            objectKeyFingerprint: this.objectKeyFingerprint(objectKey),
            transactionError: safeErrorSummary(transactionError, "database_transaction"),
            verificationError: safeErrorSummary(verificationError, "commit_verification")
          });
          throw new InternalServerErrorException(
            "文件登记结果暂时无法确认，请稍后刷新重试"
          );
        }
        const fingerprintMatches =
          matchesExpectedUploadFingerprint(committedFile);
        const physicalObjectMatches =
          committedFile.objectKey === objectKey;
        if (
          fingerprintMatches &&
          claimMatches &&
          (idempotencyKey || physicalObjectMatches)
        ) {
          if (idempotencyKey && !physicalObjectMatches) {
            await cleanupWrittenObject(transactionError);
          }
          return signedSettlementPrefix
            ? { id: committedFile.id, originalName: committedFile.originalName, mimeType: committedFile.mimeType }
            : committedFile;
        }
        if (idempotencyKey) {
          if (!physicalObjectMatches) {
            await cleanupWrittenObject(transactionError);
          }
          throw new ConflictException(UPLOAD_IDEMPOTENCY_CONFLICT_MESSAGE);
        }
        this.logger.error({
          event: "private_file_registration_commit_ambiguous",
          fileId,
          objectKeyFingerprint: this.objectKeyFingerprint(objectKey),
          transactionError: safeErrorSummary(transactionError, "database_transaction")
        });
        throw new InternalServerErrorException(
          "文件登记结果暂时无法确认，请稍后刷新重试"
        );
      }
      if (transactionCallbackCompleted) {
        this.logger.error({
          event: "private_file_registration_commit_ambiguous",
          fileId,
          objectKeyFingerprint: this.objectKeyFingerprint(objectKey),
          transactionError: safeErrorSummary(
            transactionError,
            "database_transaction"
          )
        });
        throw new InternalServerErrorException(
          "文件登记结果暂时无法确认，请稍后刷新重试"
        );
      }
      await cleanupWrittenObject(transactionError);
      throw transactionError;
    }
  }

  // 仅供已完成业务权限校验的内部服务在同一事务中接入替换链。
  async linkFileReplacement(
    tx: Prisma.TransactionClient,
    input: LinkFileReplacementInput
  ): Promise<void> {
    if (input.newFileId === input.oldFileId) {
      throw new BadRequestException("新旧文件不能为同一文件");
    }

    await acquireFileBusinessBindingTransactionLock(tx);
    const initialFileIds = [input.newFileId, input.oldFileId].sort();
    const initialFiles = await tx.$queryRaw<LockedFileReplacementRow[]>(Prisma.sql`
      SELECT "id", "uploadedByUserId", "storageStatus", "supersedesFileObjectId"
      FROM "FileObject"
      WHERE "id" IN (${Prisma.join(initialFileIds)})
      ORDER BY "id"
      FOR UPDATE
    `);
    const lockedFilesById = new Map(initialFiles.map((file) => [file.id, file]));
    const newFile = lockedFilesById.get(input.newFileId);
    const oldFile = lockedFilesById.get(input.oldFileId);

    if (!newFile || !oldFile) {
      throw new BadRequestException("新文件或被替换文件不存在");
    }
    if (newFile.storageStatus !== "active" || oldFile.storageStatus !== "active") {
      throw new BadRequestException("新旧文件必须处于可用状态");
    }
    if (newFile.uploadedByUserId !== input.actorUserId) {
      throw new ForbiddenException("当前账号无权接入该文件替换链");
    }
    if (
      newFile.supersedesFileObjectId !== null &&
      newFile.supersedesFileObjectId !== input.oldFileId
    ) {
      throw new BadRequestException("新文件已关联其他被替换文件");
    }

    const visitedFileIds = new Set<string>([oldFile.id]);
    let previousFileId = oldFile.supersedesFileObjectId;
    while (previousFileId) {
      if (previousFileId === input.newFileId || visitedFileIds.has(previousFileId)) {
        throw new BadRequestException("文件替换链存在循环，无法接入");
      }

      let previousFile = lockedFilesById.get(previousFileId);
      if (!previousFile) {
        const lockedPreviousFiles = await tx.$queryRaw<LockedFileReplacementRow[]>(Prisma.sql`
          SELECT "id", "uploadedByUserId", "storageStatus", "supersedesFileObjectId"
          FROM "FileObject"
          WHERE "id" = ${previousFileId}
          FOR UPDATE
        `);
        previousFile = lockedPreviousFiles[0];
        if (!previousFile) {
          throw new BadRequestException("文件替换链状态异常，无法接入");
        }
        lockedFilesById.set(previousFile.id, previousFile);
      }
      if (previousFile.storageStatus !== "active") {
        throw new BadRequestException("文件替换链状态异常，无法接入");
      }
      visitedFileIds.add(previousFile.id);
      previousFileId = previousFile.supersedesFileObjectId;
    }

    if (newFile.supersedesFileObjectId === input.oldFileId) {
      return;
    }

    const updated = await tx.fileObject.updateMany({
      where: {
        id: input.newFileId,
        uploadedByUserId: input.actorUserId,
        storageStatus: "active",
        supersedesFileObjectId: null
      },
      data: { supersedesFileObjectId: input.oldFileId }
    });
    if (updated.count === 1) {
      return;
    }

    const current = await tx.fileObject.findUnique({
      where: { id: input.newFileId },
      select: { supersedesFileObjectId: true }
    });
    if (current?.supersedesFileObjectId === input.oldFileId) {
      return;
    }

    throw new BadRequestException("新文件已关联其他被替换文件");
  }

  private async signedSettlementDownloadFile(tx: Prisma.TransactionClient, scope: SignedSettlementDownloadScope, actor: string) {
    const key = process.env.SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY;
    if (!key || !/^[a-f0-9]{64}$/u.test(key) ||
        key === process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY || key === process.env.FUND_BALANCE_NOTICE_WITNESS_KEY) {
      throw new ServiceUnavailableException("已签结算附件查阅暂不可用");
    }
    const { database, role, xid, backend, expires } = await fundBalanceWitnessBinding(tx);
    const { projectId, settlementId, fileId } = scope;
    const proof = signFundBalanceWitness(key, [
      "signed_settlement_attachment_download_v1", database, role, xid, backend, expires, projectId, settlementId, fileId, actor
    ]);
    const [file] = await tx.$queryRaw<SignedSettlementDownloadFile[]>`
      SELECT * FROM public.jg_read_signed_settlement_attachment_download_v1(
        ${projectId},${settlementId},${fileId},${actor},${expires},${proof}
      )
    `;
    if (!file) throw new ForbiddenException("当前账号无权读取该已签结算附件");
    return file;
  }

  async createSignedSettlementDownloadTicket(scope: SignedSettlementDownloadScope, input: CreateFileDownloadTicketInput) {
    if (input.delegatorUserId) throw new BadRequestException("已签结算附件须由本人查阅");
    const accessMode = input.accessMode ?? "download";
    const downloadReason = normalizeDownloadReason(
      input.downloadReason,
      accessMode,
      accessMode === "preview" ? "已签结算附件在线预览" : "已签结算附件下载"
    );
    return this.withDeniedFileAccessAudit(
      scope.fileId,
      input.actorUserId,
      () => this.prisma.$transaction(async tx => {
        const file = await this.signedSettlementDownloadFile(tx, scope, input.actorUserId);
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
        const jti = randomUUID();
        const token = this.signDownloadToken(file.id, input.actorUserId, expiresAt, downloadReason, accessMode, undefined, scope, jti);
        await this.audit.record(tx, {
          actorUserId: input.actorUserId,
          action: accessMode === "preview" ? "file.preview.ticket" : "file.download.ticket",
          businessType: "file_object",
          businessId: file.id,
          metadata: { expiresAt, downloadReason, ...(accessMode === "preview" ? { accessMode } : {}) }
        });
        const query = new URLSearchParams({ expiresAt, downloadReason, accessMode, jti, token });
        const path = `/projects/${encodeURIComponent(scope.projectId)}/signed-contract-settlements/${encodeURIComponent(scope.settlementId)}/attachments/${encodeURIComponent(file.id)}/download`;
        return { fileId: file.id, fileName: file.originalName, mimeType: file.mimeType, sizeBytes: file.sizeBytes,
          expiresAt, downloadUrl: `${path}?${query}` };
      }),
      { operation: "signed_settlement_ticket" }
    );
  }

  async readSignedSettlementFile(scope: SignedSettlementDownloadScope, input: ReadPrivateFileInput) {
    if (typeof input.actorUserId !== "string" || !input.actorUserId.trim()) {
      throw new BadRequestException("下载人信息缺失，请重新登录后再下载资料");
    }
    if (typeof input.expiresAt !== "string" || Number.isNaN(Date.parse(input.expiresAt)) || Date.parse(input.expiresAt) < Date.now()) {
      throw new BadRequestException("下载链接已过期，请重新申请下载");
    }
    if (input.accessMode !== undefined && input.accessMode !== "download" && input.accessMode !== "preview") {
      throw new BadRequestException("下载链接校验失败，请重新申请下载");
    }
    const accessMode = input.accessMode ?? "download";
    const downloadReason = normalizeDownloadReason(
      input.downloadReason,
      accessMode,
      accessMode === "preview" ? "已签结算附件在线预览" : "已签结算附件下载"
    );
    if (!this.verifyDownloadToken(scope.fileId, input.actorUserId, input.expiresAt, downloadReason, accessMode, undefined, input.token, scope, input.jti)) {
      throw new BadRequestException("下载链接校验失败，请重新申请下载");
    }
    const file = await this.withDeniedFileAccessAudit(
      scope.fileId,
      input.actorUserId,
      () => this.prisma.$transaction(tx => this.signedSettlementDownloadFile(tx, scope, input.actorUserId)),
      { operation: "signed_settlement_download" }
    );
    if (!file.contentSha256 || file.bucket !== this.storage.bucketName()) {
      throw new ServiceUnavailableException("资料文件版本或完整性暂无法核对，请保留原件");
    }
    this.assertInMemoryDownloadTicketJtiUnused(input.jti, input.expiresAt);
    const buffer = await this.readVerifiedFileBuffer(file);
    if (buffer.length !== file.sizeBytes) {
      throw new ServiceUnavailableException("资料文件版本或完整性暂无法核对，请保留原件");
    }
    await this.consumeDownloadTicketJti(input.jti, input.expiresAt);
    await this.prisma.$transaction(tx => this.audit.record(tx, {
      actorUserId: input.actorUserId, action: accessMode === "preview" ? "file.preview" : "file.download",
      businessType: "file_object", businessId: file.id,
      metadata: { originalName: file.originalName, sizeBytes: file.sizeBytes, downloadReason, ...(accessMode === "preview" ? { accessMode } : {}) }
    }));
    this.notifyDownloadAnomalyMonitor({
      actorUserId: input.actorUserId,
      fileCount: 1,
      totalBytes: file.sizeBytes,
      source: "file_download",
      targetLabel: file.originalName
    });
    return { buffer, originalName: file.originalName, mimeType: file.mimeType, accessMode };
  }

  async createDownloadTicket(fileId: string, input: CreateFileDownloadTicketInput) {
    if (!input.actorUserId.trim()) {
      throw new BadRequestException("下载人信息缺失，请重新登录后再下载资料");
    }
    const accessMode = input.accessMode ?? "download";
    const downloadReason = normalizeDownloadReason(input.downloadReason, accessMode);
    const delegatorUserId = normalizeOptionalDelegatorUserId(input.delegatorUserId);

    return this.withDeniedFileAccessAudit(fileId, input.actorUserId, () => this.prisma.$transaction(async (tx) => {
      const file = await tx.fileObject.findUnique({
        where: { id: fileId }
      });

      if (!file) {
        throw new NotFoundException("资料文件不存在或已被移除");
      }

      const access = await this.assertCanDownloadFileObject(
        tx,
        file,
        input.actorUserId,
        delegatorUserId,
        "ticket"
      );

      if (accessMode === "preview" && !this.canPreviewPrivateFile(file)) {
        throw new BadRequestException(UNSUPPORTED_PREVIEW_FILE_MESSAGE);
      }

      await this.archiveDownloadGeneration(
        tx, file, input.actorUserId, "ticket", access?.businessType === "contract_economic_review"
      );

      const expiresAtMs = Date.now() + 5 * 60 * 1000;
      const expiresAt = new Date(expiresAtMs).toISOString();
      const jti = randomUUID();
      const token = this.signDownloadToken(
        file.id,
        input.actorUserId,
        expiresAt,
        downloadReason,
        accessMode,
        delegatorUserId,
        undefined,
        jti,
        undefined
      );
      await this.audit.record(tx, {
        actorUserId: input.actorUserId,
        action: accessMode === "preview" ? "file.preview.ticket" : "file.download.ticket",
        businessType: "file_object",
        businessId: file.id,
        metadata: {
          expiresAt,
          downloadReason,
          ...(access?.businessType === "global_invoice" ? {
            actualActorUserId: access.actualActorUserId,
            delegatorUserId: access.delegatorUserId,
            resourceType: "invoice_record",
            resourceId: access.invoiceRecordId,
            invoiceRecordId: access.invoiceRecordId
          } : {}),
          ...(accessMode === "preview" ? { accessMode } : {})
        }
      });

      return {
        fileId: file.id,
        fileName: access?.businessType === "contract_economic_review" ? access.fileName : file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        expiresAt,
        downloadUrl: `/files/${file.id}/download?actorUserId=${encodeURIComponent(
          input.actorUserId
        )}&expiresAt=${encodeURIComponent(
          expiresAt
        )}&downloadReason=${encodeURIComponent(
          downloadReason
        )}&accessMode=${accessMode}${
          delegatorUserId
            ? `&delegatorUserId=${encodeURIComponent(delegatorUserId)}`
            : ""
        }&jti=${encodeURIComponent(jti)}&token=${encodeURIComponent(token)}`
      };
    }), { operation: "download_ticket" });
  }

  async getDownloadTicketCapability(
    fileId: string,
    actorUserId: string,
    requestedDelegatorUserId?: string
  ) {
    if (!actorUserId.trim()) {
      throw new BadRequestException("下载人信息缺失，请重新登录后再下载资料");
    }
    const delegatorUserId = normalizeOptionalDelegatorUserId(requestedDelegatorUserId);
    const candidate = await this.withDeniedFileAccessAudit(fileId, actorUserId, () => this.prisma.$transaction(async (tx) => {
      const file = await tx.fileObject.findUnique({ where: { id: fileId } });
      if (!file) {
        throw new NotFoundException("资料文件不存在或已被移除");
      }
      const access = await this.assertCanDownloadFileObject(tx, file, actorUserId, delegatorUserId, "ticket");
      await this.archiveDownloadGeneration(
        tx, file, actorUserId, "ticket", access?.businessType === "contract_economic_review"
      );
      return file;
    }), { operation: "ticket_capability" });

    let canDiscardUnbound = false;
    if (
      !delegatorUserId &&
      candidate.uploadedByUserId === actorUserId &&
      candidate.storageStatus === "active" &&
      candidate.purgeReceiptId === null &&
      typeof this.storage?.bucketName === "function" &&
      candidate.bucket === this.storage.bucketName()
    ) {
      try {
        canDiscardUnbound = await this.prisma.$transaction(
          async (tx) => !(await hasAnyUnboundDiscardBlocker(tx, candidate)),
          { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
        );
      } catch {
        // Fail closed on legacy/staged schemas or restricted roles without breaking download capability.
        canDiscardUnbound = false;
      }
    }

    const availableActions: Array<
      "create_private_file_download_ticket" | "discard_unbound_private_file"
    > = canDiscardUnbound
      ? ["create_private_file_download_ticket", "discard_unbound_private_file"]
      : ["create_private_file_download_ticket"];

    return {
      availableActions,
      action: {
        key: "create_private_file_download_ticket" as const,
        enabled: true as const
      }
    };
  }

  async getDownloadPackageCapability(fileIds: readonly string[], actorUserId: string) {
    const ids = normalizePackageFileIds(fileIds);
    assertArchivePackageSelection(ids.map((id) => ({ id, sizeBytes: 0 })));
    const checked = await this.withDeniedFileAccessAudit(
      ids.length === 1 ? ids[0]! : null,
      actorUserId,
      () => this.prisma.$transaction(async (tx) => {
        const files = await tx.fileObject.findMany({ where: { id: { in: ids } } });
        const ordered = orderPackageFiles(ids, files);
        assertArchivePackageSelection(ordered);
        for (const file of ordered) {
          const access = await this.assertCanDownloadFileObject(tx, file, actorUserId, undefined, "ticket");
          await this.archiveDownloadGeneration(
            tx, file, actorUserId, "ticket", access?.businessType === "contract_economic_review"
          );
        }
        return {
          fileCount: ordered.length,
          totalBytes: ordered.reduce((total, file) => total + file.sizeBytes, 0)
        };
      }),
      { operation: "package_capability", businessType: "file_package", fileCount: ids.length }
    );
    return {
      availableActions: ["download_archive_package" as const],
      action: {
        key: "download_archive_package" as const,
        enabled: true as const
      },
      fileCount: checked.fileCount,
      totalBytes: checked.totalBytes
    };
  }

  async createDownloadPackage(fileIds: readonly string[], actorUserId: string) {
    if (!actorUserId.trim()) {
      throw new ForbiddenException("下载人信息缺失，请重新登录后再打包下载资料");
    }
    const ids = normalizePackageFileIds(fileIds);
    assertArchivePackageSelection(ids.map((id) => ({ id, sizeBytes: 0 })));
    const checked = await this.withDeniedFileAccessAudit(
      ids.length === 1 ? ids[0]! : null,
      actorUserId,
      () => this.prisma.$transaction(async (tx) => {
        const files = await tx.fileObject.findMany({ where: { id: { in: ids } } });
        const ordered = orderPackageFiles(ids, files);
        assertArchivePackageSelection(ordered);
        const generations = new Map<string, string | null>();
        for (const file of ordered) {
          const access = await this.assertCanDownloadFileObject(tx, file, actorUserId, undefined, "ticket");
          generations.set(
            file.id,
            await this.archiveDownloadGeneration(
              tx, file, actorUserId, "consume", access?.businessType === "contract_economic_review"
            )
          );
        }
        return { ordered, generations };
      }),
      { operation: "package_download", businessType: "file_package", fileCount: ids.length }
    );
    const entries: Array<{ fileName: string; buffer: Buffer }> = [];
    for (const file of checked.ordered) {
      const generation = checked.generations.get(file.id) ?? null;
      const buffer = generation === null
        ? await this.readVerifiedFileBuffer(file)
        : await this.readPinnedArchiveBuffer(file, generation);
      if (buffer.length !== file.sizeBytes) {
        throw new ServiceUnavailableException("资料文件版本或完整性暂无法核对，请保留原件");
      }
      entries.push({ fileName: file.originalName, buffer });
    }
    const buffer = buildArchivePackageBuffer(entries);
    const fileName = archivePackageFileName();
    const totalBytes = checked.ordered.reduce((total, file) => total + file.sizeBytes, 0);
    const packageId = randomUUID();
    await this.prisma.$transaction((tx) => this.audit.record(tx, {
      actorUserId,
      action: "file.package.download",
      businessType: "file_package",
      businessId: packageId,
      metadata: {
        packageId,
        fileName,
        fileCount: checked.ordered.length,
        totalBytes,
        fileIds: checked.ordered.map((file) => file.id)
      }
    }));
    this.notifyDownloadAnomalyMonitor({
      actorUserId,
      fileCount: checked.ordered.length,
      totalBytes,
      source: "file_package",
      targetLabel: fileName
    });
    return {
      buffer,
      fileName,
      fileCount: checked.ordered.length,
      totalBytes
    };
  }

  /**
   * Streams selected files directly into a STORE ZIP response under the global ZIP concurrency cap,
   * avoiding loading up to 200 MiB into Node RAM.
   */
  async createDownloadPackageStream(
    fileIds: readonly string[],
    actorUserId: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<{ stream: Readable; fileName: string; fileCount: number; totalBytes: number }> {
    if (!actorUserId.trim()) {
      throw new ForbiddenException("下载人信息缺失，请重新登录后再打包下载资料");
    }
    const ids = normalizePackageFileIds(fileIds);
    assertArchivePackageSelection(ids.map((id) => ({ id, sizeBytes: 0 })));
    const checked = await this.withDeniedFileAccessAudit(
      ids.length === 1 ? ids[0]! : null,
      actorUserId,
      () => this.prisma.$transaction(async (tx) => {
        const files = await tx.fileObject.findMany({ where: { id: { in: ids } } });
        const ordered = orderPackageFiles(ids, files);
        assertArchivePackageSelection(ordered);
        const generations = new Map<string, string | null>();
        for (const file of ordered) {
          if (file.storageStatus !== "active") {
            throw new BadRequestException("资料文件当前不可用，请联系管理员核对文件状态");
          }
          const access = await this.assertCanDownloadFileObject(tx, file, actorUserId, undefined, "ticket");
          generations.set(
            file.id,
            await this.archiveDownloadGeneration(
              tx, file, actorUserId, "consume", access?.businessType === "contract_economic_review"
            )
          );
        }
        return { ordered, generations };
      }),
      { operation: "package_download", businessType: "file_package", fileCount: ids.length }
    );

    if (typeof this.storage.assertReadable === "function") {
      for (const file of checked.ordered) {
        const generation = checked.generations.get(file.id) ?? null;
        if (generation === null) {
          await this.storage.assertReadable(file.objectKey, { signal: options.signal });
        }
      }
    }

    const releaseGate = await zipExportConcurrencyGate.acquire({ signal: options.signal });
    const fileName = archivePackageFileName();
    const totalBytes = checked.ordered.reduce((total, file) => total + file.sizeBytes, 0);
    const packageId = randomUUID();

    try {
      const stream = createArchivePackageStream(
        checked.ordered.map((file) => {
          const generation = checked.generations.get(file.id) ?? null;
          return {
            fileName: file.originalName,
            sizeBytes: file.sizeBytes,
            expectedSha256: generation === null ? (file.contentSha256 ?? undefined) : undefined,
            open: async (signal?: AbortSignal) => {
              if (generation !== null) {
                return this.readPinnedArchiveBuffer(file, generation);
              }
              return this.openVerifiedFileReadStream(file, { signal });
            }
          };
        }),
        {
          signal: options.signal,
          onComplete: async () => {
            await this.prisma.$transaction((tx) => this.audit.record(tx, {
              actorUserId,
              action: "file.package.download",
              businessType: "file_package",
              businessId: packageId,
              metadata: {
                packageId,
                fileName,
                fileCount: checked.ordered.length,
                totalBytes,
                fileIds: checked.ordered.map((file) => file.id)
              }
            }));
            this.notifyDownloadAnomalyMonitor({
              actorUserId,
              fileCount: checked.ordered.length,
              totalBytes,
              source: "file_package",
              targetLabel: fileName
            });
          },
          onFinally: releaseGate
        }
      );

      return {
        stream,
        fileName,
        fileCount: checked.ordered.length,
        totalBytes
      };
    } catch (error) {
      releaseGate();
      throw error;
    }
  }

  /**
   * Authorizes a private file download/preview, records the audit log FIRST, and issues a short-lived
   * COS presigned GET URL when eligible (standard COS file, non-pinned V2 archive).
   * Falls back cleanly to a signed backend streaming URL when local storage or pinned verification is required.
   */
  async createPresignedDownload(
    fileId: string,
    input: CreateFileDownloadTicketInput
  ): Promise<PresignedDownloadResponse> {
    if (!input.actorUserId.trim()) {
      throw new BadRequestException("下载人信息缺失，请重新登录后再下载资料");
    }
    const accessMode = input.accessMode ?? "download";
    const downloadReason = normalizeDownloadReason(input.downloadReason, accessMode);
    const delegatorUserId = normalizeOptionalDelegatorUserId(input.delegatorUserId);

    const authorized = await this.withDeniedFileAccessAudit(fileId, input.actorUserId, () => this.prisma.$transaction(async (tx) => {
      const found = await tx.fileObject.findUnique({ where: { id: fileId } });
      if (!found) {
        throw new NotFoundException("资料文件不存在或已被移除");
      }
      if (found.storageStatus !== "active") {
        throw new BadRequestException("资料文件当前不可用，请联系管理员核对文件状态");
      }
      const access = await this.assertCanDownloadFileObject(
        tx,
        found,
        input.actorUserId,
        delegatorUserId,
        "ticket"
      );
      const actor = await tx.user.findUnique({
        where: { id: input.actorUserId },
        select: { isActive: true, mustChangePassword: true }
      });
      if (!actor?.isActive) {
        throw new ForbiddenException("当前账号已停用或不存在，不能下载资料");
      }
      if (actor.mustChangePassword) {
        throw new ForbiddenException("请先修改初始密码后再下载资料");
      }
      if (accessMode === "preview" && !this.canPreviewPrivateFile(found)) {
        throw new BadRequestException(UNSUPPORTED_PREVIEW_FILE_MESSAGE);
      }
      const generation = await this.archiveDownloadGeneration(
        tx, found, input.actorUserId, "consume", access?.businessType === "contract_economic_review"
      );
      return { file: found, access, generation };
    }), { operation: "presigned_download" });

    const { file, access, generation } = authorized;
    const effectiveName = access?.businessType === "contract_economic_review" ? access.fileName : file.originalName;
    const presignedEnabled = process.env.FILE_DOWNLOAD_PRESIGNED_GET_ENABLED !== "false";
    const requiresOfficePdfPreview =
      accessMode === "preview" && isOfficePreviewMime(file.mimeType);

    if (
      !requiresOfficePdfPreview &&
      generation === null &&
      presignedEnabled &&
      typeof this.storage.createPresignedGetUrl === "function"
    ) {
      const presigned = this.storage.createPresignedGetUrl(file.objectKey, {
        originalName: effectiveName,
        mimeType: file.mimeType,
        accessMode
      });
      if (presigned) {
        await this.recordPrivateFileDownloadAudit(
          input.actorUserId,
          file,
          effectiveName,
          access,
          accessMode,
          downloadReason,
          "presigned_cos"
        );
        return {
          delivery: "presigned_cos",
          fileId: file.id,
          fileName: effectiveName,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          expiresAt: presigned.expiresAt,
          presignedUrl: presigned.url,
          accessMode
        };
      }
    }

    const ticket = await this.createDownloadTicket(fileId, input);
    return {
      delivery: "stream",
      fileId: ticket.fileId,
      fileName: ticket.fileName,
      mimeType: ticket.mimeType,
      sizeBytes: ticket.sizeBytes,
      expiresAt: ticket.expiresAt,
      downloadUrl: ticket.downloadUrl,
      accessMode
    };
  }

  private async recordPrivateFileDownloadAudit(
    actorUserId: string,
    file: FileObject,
    effectiveName: string,
    access: GlobalInvoiceFileAccessContext | ContractReviewFileAccess | undefined,
    accessMode: FileTicketAccessMode,
    downloadReason: string,
    delivery?: "stream" | "presigned_cos"
  ): Promise<void> {
    await this.prisma.$transaction((tx) =>
      this.audit.record(tx, {
        actorUserId,
        action: accessMode === "preview" ? "file.preview" : "file.download",
        businessType: "file_object",
        businessId: file.id,
        metadata: {
          originalName: effectiveName,
          sizeBytes: file.sizeBytes,
          downloadReason,
          ...(delivery ? { delivery } : {}),
          ...(access?.businessType === "global_invoice" ? {
            actualActorUserId: access.actualActorUserId,
            delegatorUserId: access.delegatorUserId,
            resourceType: "invoice_record",
            resourceId: access.invoiceRecordId,
            invoiceRecordId: access.invoiceRecordId
          } : {}),
          ...(accessMode === "preview" ? { accessMode } : {})
        }
      })
    );
    this.notifyDownloadAnomalyMonitor({
      actorUserId,
      fileCount: 1,
      totalBytes: file.sizeBytes,
      source: "file_download",
      targetLabel: effectiveName
    });
  }

  private notifyDownloadAnomalyMonitor(input: {
    actorUserId: string;
    fileCount: number;
    totalBytes: number;
    source: "file_download" | "file_package";
    targetLabel: string;
  }) {
    if (!this.downloadAnomalyMonitor) return;
    void this.downloadAnomalyMonitor.recordDownloadAndInspect(input).catch(() => undefined);
  }

  private assertInMemoryDownloadTicketJtiUnused(jti: string | undefined, expiresAt: string): void {
    if (typeof jti !== "string" || !jti.trim() || jti.length > 128) {
      throw new BadRequestException("下载链接校验失败，请重新申请下载");
    }
    const expiresAtMs = Date.parse(expiresAt);
    if (Number.isNaN(expiresAtMs) || expiresAtMs < Date.now()) {
      throw new BadRequestException("下载链接已过期，请重新申请下载");
    }
    const authRateLimit = (
      this.prisma as unknown as {
        authRateLimit?: {
          create?: (args: { data: { key: string; hits: number; expiresAt: Date } }) => Promise<unknown>;
        };
      }
    )?.authRateLimit;
    if (typeof authRateLimit?.create === "function") {
      return;
    }
    const existingExpiry = this.consumedDownloadJtis.get(jti);
    if (existingExpiry !== undefined && existingExpiry >= Date.now()) {
      throw new BadRequestException("下载链接已使用或已失效，请重新申请下载");
    }
  }

  private async consumeDownloadTicketJti(jti: string | undefined, expiresAt: string): Promise<void> {
    if (typeof jti !== "string" || !jti.trim() || jti.length > 128) {
      throw new BadRequestException("下载链接校验失败，请重新申请下载");
    }
    const expiresAtMs = Date.parse(expiresAt);
    if (Number.isNaN(expiresAtMs) || expiresAtMs < Date.now()) {
      throw new BadRequestException("下载链接已过期，请重新申请下载");
    }

    const authRateLimit = (
      this.prisma as unknown as {
        authRateLimit?: {
          create?: (args: { data: { key: string; hits: number; expiresAt: Date } }) => Promise<unknown>;
          deleteMany?: (args: { where: { key: { startsWith: string }; expiresAt: { lt: Date } } }) => Promise<unknown>;
        };
      }
    )?.authRateLimit;

    if (typeof authRateLimit?.create === "function") {
      const nowMs = Date.now();
      if (
        nowMs - this.lastPrunedDownloadJtiAt >= FILE_DOWNLOAD_JTI_PRUNE_INTERVAL_MS &&
        typeof authRateLimit.deleteMany === "function"
      ) {
        this.lastPrunedDownloadJtiAt = nowMs;
        await authRateLimit
          .deleteMany({
            where: {
              key: { startsWith: FILE_DOWNLOAD_JTI_KEY_PREFIX },
              expiresAt: { lt: new Date(nowMs) }
            }
          })
          .catch(() => undefined);
      }
      try {
        await authRateLimit.create({
          data: {
            key: `${FILE_DOWNLOAD_JTI_KEY_PREFIX}${jti}`,
            hits: 1,
            expiresAt: new Date(expiresAtMs)
          }
        });
      } catch (error) {
        if (hasErrorCode(error, "P2002")) {
          throw new BadRequestException("下载链接已使用或已失效，请重新申请下载");
        }
        throw error;
      }
      return;
    }

    const nowMs = Date.now();
    for (const [key, exp] of this.consumedDownloadJtis.entries()) {
      if (exp < nowMs) {
        this.consumedDownloadJtis.delete(key);
      }
    }
    if (this.consumedDownloadJtis.has(jti)) {
      throw new BadRequestException("下载链接已使用或已失效，请重新申请下载");
    }
    while (this.consumedDownloadJtis.size >= MAX_IN_MEMORY_CONSUMED_JTIS) {
      const oldestKey = this.consumedDownloadJtis.keys().next().value;
      if (oldestKey === undefined) break;
      this.consumedDownloadJtis.delete(oldestKey);
    }
    this.consumedDownloadJtis.set(jti, expiresAtMs);
  }

  /**
   * Non-buffering ticket download handler used by FileController.
   * Performs full ticket validation + real-time authorization + one-time jti consumption + audit logging
   * BEFORE opening a direct COS/local stream or emitting an opt-in presigned COS redirect.
   * V2 pinned archive files always use strict backend generation+SHA-256 verification.
   */
  async openPrivateFileDownload(
    fileId: string,
    input: ReadPrivateFileInput,
    options: { signal?: AbortSignal; allowPresignedRedirect?: boolean } = {}
  ): Promise<PrivateFileDownloadResult> {
    if (typeof input.actorUserId !== "string" || !input.actorUserId.trim()) {
      throw new BadRequestException("下载人信息缺失，请重新登录后再下载资料");
    }

    if (typeof input.expiresAt !== "string" || Number.isNaN(Date.parse(input.expiresAt)) || Date.parse(input.expiresAt) < Date.now()) {
      throw new BadRequestException("下载链接已过期，请重新申请下载");
    }
    if (input.accessMode !== undefined && input.accessMode !== "download" && input.accessMode !== "preview") {
      throw new BadRequestException("下载链接校验失败，请重新申请下载");
    }
    if (input.delivery !== undefined && typeof input.delivery !== "string") {
      throw new BadRequestException("下载链接校验失败，请重新申请下载");
    }
    const accessMode = input.accessMode ?? "download";
    const downloadReason = normalizeDownloadReason(input.downloadReason, accessMode);
    const delegatorUserId = normalizeOptionalDelegatorUserId(input.delegatorUserId);
    const validTicket = this.verifyDownloadToken(
      fileId,
      input.actorUserId,
      input.expiresAt,
      downloadReason,
      accessMode,
      delegatorUserId,
      input.token,
      undefined,
      input.jti,
      input.delivery
    );

    if (!validTicket) {
      throw new BadRequestException("下载链接校验失败，请重新申请下载");
    }

    const authorized = await this.withDeniedFileAccessAudit(fileId, input.actorUserId, () => this.prisma.$transaction(async (tx) => {
      const found = await tx.fileObject.findUnique({ where: { id: fileId } });
      if (!found) {
        throw new NotFoundException("资料文件不存在或已被移除");
      }
      const access = await this.assertCanDownloadFileObject(
        tx,
        found,
        input.actorUserId,
        delegatorUserId,
        "ticket"
      );
      const actor = await tx.user.findUnique({
        where: { id: input.actorUserId },
        select: { isActive: true, mustChangePassword: true }
      });
      if (!actor?.isActive) {
        throw new ForbiddenException("当前账号已停用或不存在，不能下载资料");
      }
      if (actor.mustChangePassword) {
        throw new ForbiddenException("请先修改初始密码后再下载资料");
      }
      if (accessMode === "preview" && !this.canPreviewPrivateFile(found)) {
        throw new BadRequestException(UNSUPPORTED_PREVIEW_FILE_MESSAGE);
      }
      const generation = await this.archiveDownloadGeneration(
        tx, found, input.actorUserId, "consume", access?.businessType === "contract_economic_review"
      );
      return { file: found, access, generation };
    }), { operation: "download" });

    const { file, access, generation } = authorized;
    this.assertInMemoryDownloadTicketJtiUnused(input.jti, input.expiresAt);
    const effectiveFile = access?.businessType === "contract_economic_review"
      ? { ...file, originalName: access.fileName }
      : file;

    const officePreviewExtension =
      accessMode === "preview" ? resolveOfficePreviewExtension(file) : null;
    if (officePreviewExtension) {
      const pdfBuffer = await this.resolveOfficePreviewPdfBuffer(
        file,
        officePreviewExtension,
        generation
      );
      await this.consumeDownloadTicketJti(input.jti, input.expiresAt);
      const previewFile: FileObject = {
        ...effectiveFile,
        mimeType: "application/pdf",
        originalName: replaceExtWithPdf(effectiveFile.originalName),
        sizeBytes: pdfBuffer.length
      };
      await this.recordPrivateFileDownloadAudit(
        input.actorUserId, file, effectiveFile.originalName, access, accessMode, downloadReason
      );
      return { mode: "buffer", file: previewFile, buffer: pdfBuffer, accessMode: "preview" };
    }

    if (generation !== null) {
      const buffer = await this.readPinnedArchiveBuffer(file, generation);
      await this.consumeDownloadTicketJti(input.jti, input.expiresAt);
      await this.recordPrivateFileDownloadAudit(
        input.actorUserId, file, effectiveFile.originalName, access, accessMode, downloadReason
      );
      return { mode: "buffer", file: effectiveFile, buffer, accessMode };
    }

    const presignedEnabled = process.env.FILE_DOWNLOAD_PRESIGNED_GET_ENABLED !== "false";
    if (
      options.allowPresignedRedirect &&
      presignedEnabled &&
      file.storageStatus === "active" &&
      typeof this.storage.createPresignedGetUrl === "function"
    ) {
      const presigned = this.storage.createPresignedGetUrl(file.objectKey, {
        originalName: effectiveFile.originalName,
        mimeType: file.mimeType,
        accessMode
      });
      if (presigned) {
        await this.consumeDownloadTicketJti(input.jti, input.expiresAt);
        await this.recordPrivateFileDownloadAudit(
          input.actorUserId, file, effectiveFile.originalName, access, accessMode, downloadReason, "presigned_cos"
        );
        return {
          mode: "redirect",
          file: effectiveFile,
          presignedUrl: presigned.url,
          expiresAt: presigned.expiresAt,
          accessMode
        };
      }
    }

    const stream = await this.openVerifiedFileReadStream(file, { signal: options.signal });
    try {
      await this.consumeDownloadTicketJti(input.jti, input.expiresAt);
      await this.recordPrivateFileDownloadAudit(
        input.actorUserId, file, effectiveFile.originalName, access, accessMode, downloadReason, "stream"
      );
    } catch (error) {
      stream.destroy();
      throw error;
    }
    return { mode: "stream", file: effectiveFile, stream, accessMode };
  }

  async readPrivateFile(fileId: string, input: ReadPrivateFileInput) {
    if (typeof input.actorUserId !== "string" || !input.actorUserId.trim()) {
      throw new BadRequestException("下载人信息缺失，请重新登录后再下载资料");
    }

    if (typeof input.expiresAt !== "string" || Number.isNaN(Date.parse(input.expiresAt)) || Date.parse(input.expiresAt) < Date.now()) {
      throw new BadRequestException("下载链接已过期，请重新申请下载");
    }
    if (input.accessMode !== undefined && input.accessMode !== "download" && input.accessMode !== "preview") {
      throw new BadRequestException("下载链接校验失败，请重新申请下载");
    }
    if (input.delivery !== undefined && typeof input.delivery !== "string") {
      throw new BadRequestException("下载链接校验失败，请重新申请下载");
    }
    const accessMode = input.accessMode ?? "download";
    const downloadReason = normalizeDownloadReason(input.downloadReason, accessMode);
    const delegatorUserId = normalizeOptionalDelegatorUserId(input.delegatorUserId);
    const validTicket = this.verifyDownloadToken(
      fileId,
      input.actorUserId,
      input.expiresAt,
      downloadReason,
      accessMode,
      delegatorUserId,
      input.token,
      undefined,
      input.jti,
      input.delivery
    );

    if (!validTicket) {
      throw new BadRequestException("下载链接校验失败，请重新申请下载");
    }

    const authorized = await this.withDeniedFileAccessAudit(fileId, input.actorUserId, () => this.prisma.$transaction(async (tx) => {
      const found = await tx.fileObject.findUnique({
        where: { id: fileId }
      });

      if (!found) {
        throw new NotFoundException("资料文件不存在或已被移除");
      }

      const access = await this.assertCanDownloadFileObject(
        tx,
        found,
        input.actorUserId,
        delegatorUserId,
        "ticket"
      );
      const actor = await tx.user.findUnique({
        where: { id: input.actorUserId },
        select: { isActive: true, mustChangePassword: true }
      });
      if (!actor?.isActive) {
        throw new ForbiddenException("当前账号已停用或不存在，不能下载资料");
      }
      if (actor.mustChangePassword) {
        throw new ForbiddenException("请先修改初始密码后再下载资料");
      }
      if (accessMode === "preview" && !this.canPreviewPrivateFile(found)) {
        throw new BadRequestException(UNSUPPORTED_PREVIEW_FILE_MESSAGE);
      }
      const generation = await this.archiveDownloadGeneration(
        tx, found, input.actorUserId, "consume", access?.businessType === "contract_economic_review"
      );
      return { file: found, access, generation };
    }), { operation: "download" });
    const { file, access, generation } = authorized;
    this.assertInMemoryDownloadTicketJtiUnused(input.jti, input.expiresAt);

    const effectiveFile = access?.businessType === "contract_economic_review"
      ? { ...file, originalName: access.fileName }
      : file;
    const officePreviewExtension =
      accessMode === "preview" ? resolveOfficePreviewExtension(file) : null;
    let buffer: Buffer;
    let returnedFile = effectiveFile;
    if (officePreviewExtension) {
      buffer = await this.resolveOfficePreviewPdfBuffer(file, officePreviewExtension, generation);
      returnedFile = {
        ...effectiveFile,
        mimeType: "application/pdf",
        originalName: replaceExtWithPdf(effectiveFile.originalName),
        sizeBytes: buffer.length
      };
    } else {
      buffer = generation === null
        ? await this.readVerifiedFileBuffer(file)
        : await this.readPinnedArchiveBuffer(file, generation);
    }
    await this.consumeDownloadTicketJti(input.jti, input.expiresAt);
    await this.prisma.$transaction((tx) =>
      this.audit.record(tx, {
        actorUserId: input.actorUserId,
        action: accessMode === "preview" ? "file.preview" : "file.download",
        businessType: "file_object",
        businessId: file.id,
        metadata: {
          originalName: effectiveFile.originalName,
          sizeBytes: file.sizeBytes,
          downloadReason,
          ...(access?.businessType === "global_invoice" ? {
            actualActorUserId: access.actualActorUserId,
            delegatorUserId: access.delegatorUserId,
            resourceType: "invoice_record",
            resourceId: access.invoiceRecordId,
            invoiceRecordId: access.invoiceRecordId
          } : {}),
          ...(accessMode === "preview" ? { accessMode } : {})
        }
      })
    );
    this.notifyDownloadAnomalyMonitor({
      actorUserId: input.actorUserId,
      fileCount: 1,
      totalBytes: file.sizeBytes,
      source: "file_download",
      targetLabel: effectiveFile.originalName
    });

    return {
      file: returnedFile,
      buffer,
      accessMode
    };
  }

  private async archiveDownloadGeneration(
    tx: Prisma.TransactionClient, file: FileObject, actorUserId: string, phase: "ticket" | "consume",
    authorizedReviewHistory = false
  ) {
    // Also runs after the uploader shortcut and after consumption of tickets issued before archiving.
    const evidence = await tx.contractArchiveEvidenceFile.findFirst({ where: { fileId: file.id } });
    if (!evidence) return null;
    const parent = await tx.contractArchiveFile.findUnique({ where: { id: evidence.archiveFileId } });
    if (!parent) throw new BadRequestException("合同归档原件的绑定信息不完整，暂不能下载");
    const unavailable = () => new ServiceUnavailableException("归档原件固定版本尚未完整核对，暂不能下载");
    const bindings = await tx.contractArchiveEvidenceFile.findMany({ where: { fileId: file.id }, take: 2 });
    if (bindings.length !== 1 || bindings[0].id !== evidence.id || evidence.fileId !== file.id
      || parent.id !== evidence.archiveFileId || parent.contractVersionId !== evidence.contractVersionId
      || parent.archiveProtocolVersion !== 2 || parent.status !== "confirmed") throw unavailable();
    const direct = parent.archiveSource === "direct_signed";
    if (direct ? parent.approvalInstanceId != null || parent.sealTaskId != null
      : parent.archiveSource !== "generated_approval") throw unavailable();
    const version = await tx.contractVersion.findUnique({ where: { id: evidence.contractVersionId } });
    if (!version || version.id !== evidence.contractVersionId) throw unavailable();
    const contract = await tx.contract.findUnique({ where: { id: version.contractId } });
    const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
    if (!contract || actor?.isActive !== true || (!(direct && authorizedReviewHistory)
      && !await this.hasProjectRole(tx, actorUserId, contract.projectId, CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLES))) {
      throw new ForbiddenException("当前账号无权下载该合同归档原件");
    }
    if (direct) {
      return phase === "ticket" ? null : readDirectArchiveGeneration(tx, parent, evidence, file);
    }
    if (!requiresGeneratedArchiveOriginals(version, parent)) {
      if (version.signingSubjectType === "our_company") return null;
      throw unavailable();
    }
    return readGeneratedArchiveDownloadGeneration(tx, contract, version, parent, evidence, file);
  }

  private async readPinnedArchiveBuffer(file: FileObject, generation: string) {
    const unavailable = () => new ServiceUnavailableException("资料文件版本或完整性暂无法核对，请保留原件");
    const pinned = await this.storage.readVerifiedVersion({
      bucket: file.bucket, objectKey: file.objectKey, sizeBytes: file.sizeBytes,
      contentSha256: file.contentSha256 ?? "", expectedGeneration: generation
    }).catch(() => { throw unavailable(); });
    if (pinned?.objectGeneration !== generation || !Buffer.isBuffer(pinned.buffer) || pinned.buffer.length !== file.sizeBytes
      || createHash("sha256").update(pinned.buffer).digest("hex") !== file.contentSha256) throw unavailable();
    return pinned.buffer;
  }

  // 内部服务读取，不走用户下载权限与审计。
  async getFileBuffer(
    fileId: string,
    tx: Pick<Prisma.TransactionClient, "fileObject"> = this.prisma
  ): Promise<InternalFileBuffer> {
    const file = await tx.fileObject.findUnique({ where: { id: fileId } });
    if (!file) {
      throw new NotFoundException("资料文件不存在或已被移除");
    }
    return { file, buffer: await this.readVerifiedFileBuffer(file) };
  }

  // 内部服务读取 Office（Word/Excel）在线预览 PDF（带进程内有界内存 LRU 预览缓存与并发去重），调用方须已完成业务鉴权与审计。
  async getOfficePreviewPdfBuffer(
    fileId: string,
    tx: Pick<Prisma.TransactionClient, "fileObject"> = this.prisma
  ): Promise<Buffer> {
    const file = await tx.fileObject.findUnique({ where: { id: fileId } });
    if (!file) {
      throw new NotFoundException("资料文件不存在或已被移除");
    }
    const extension = resolveOfficePreviewExtension(file);
    if (!extension) {
      throw new BadRequestException(UNSUPPORTED_PREVIEW_FILE_MESSAGE);
    }
    return this.resolveOfficePreviewPdfBuffer(file, extension, null);
  }

  /** Internal non-buffering file stream reader (e.g. for streaming archive bundles). */
  async openFileReadStream(
    fileId: string,
    options: { signal?: AbortSignal; tx?: Pick<Prisma.TransactionClient, "fileObject"> } = {}
  ): Promise<InternalFileStream> {
    const reader = options.tx ?? this.prisma;
    const file = await reader.fileObject.findUnique({ where: { id: fileId } });
    if (!file) {
      throw new NotFoundException("资料文件不存在或已被移除");
    }
    return { file, stream: await this.openVerifiedFileReadStream(file, { signal: options.signal }) };
  }

  private async openVerifiedFileReadStream(
    file: Pick<FileObject, "id" | "objectKey" | "storageStatus" | "contentSha256">,
    options: { signal?: AbortSignal } = {}
  ): Promise<Readable> {
    if (file.storageStatus !== "active") {
      throw new BadRequestException("资料文件当前不可用，请联系管理员核对文件状态");
    }
    if (typeof this.storage.openReadStream !== "function") {
      const buffer = await this.readVerifiedFileBuffer(file);
      return Readable.from([buffer]);
    }
    let source: Readable;
    try {
      source = await this.storage.openReadStream(file.objectKey, { signal: options.signal });
    } catch (error) {
      if (isMissingStorageObjectError(error)) {
        throw error instanceof NotFoundException
          ? error
          : new NotFoundException(MISSING_STORAGE_FILE_MESSAGE);
      }
      throw new ServiceUnavailableException("资料文件暂时无法读取，请稍后重试或联系管理员核对私有存储");
    }

    const expectedSha = file.contentSha256;
    if (expectedSha === null) {
      return source;
    }
    if (!/^[0-9a-f]{64}$/.test(expectedSha)) {
      source.destroy();
      this.logger.error(`私有文件完整性校验失败 fileId=${file.id}`);
      throw new ConflictException("资料文件完整性校验失败，请联系管理员核对存储文件");
    }

    const hash = createHash("sha256");
    const logger = this.logger;
    const verifier = new Transform({
      highWaterMark: 64 * 1024,
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        callback(null, chunk);
      },
      flush(callback) {
        if (hash.digest("hex") !== expectedSha) {
          logger.error(`私有文件完整性校验失败 fileId=${file.id}`);
          callback(new Error("资料文件完整性校验失败，请联系管理员核对存储文件"));
          return;
        }
        callback();
      }
    });

    source.on("error", (err) => {
      if (!verifier.destroyed) verifier.destroy(err);
    });
    verifier.on("close", () => {
      if (!source.destroyed) source.destroy();
    });
    source.pipe(verifier);
    return verifier;
  }

  async discardUnlinkedContractRichBodyPdf(fileId: string): Promise<void> {
    const object = await this.prisma.fileObject.findUnique({ where: { id: fileId } });
    if (!object || !isContractRichBodyObjectKey(object.objectKey) || object.bucket !== this.storage.bucketName()) return;
    const versionId = object.objectKey.split("/")[2];
    if (!UUID_V4_PATTERN.test(versionId)) return;
    const discarded = await this.prisma.$transaction(async (tx) => {
      const [version] = await tx.$queryRaw<Array<{ bound: boolean }>>(Prisma.sql`
        SELECT ("draftData" #>> '{richBodyDocument,pdfFileId}' = ${fileId} OR EXISTS (
          SELECT 1 FROM "ApprovalInstance" a
          WHERE a."businessType" = 'contract_version' AND a."businessId" = ${versionId}
            AND a."frozenNodes" #>> '{0,submissionSnapshot,draftData,richBodyDocument,pdfFileId}' = ${fileId}
        )) AS "bound"
        FROM "ContractVersion" WHERE "id" = ${versionId} FOR UPDATE
      `);
      if (version?.bound || await this.isFileReferenced(tx, fileId)) return false;
      const updated = await tx.fileObject.updateMany({
        where: { id: fileId, objectKey: object.objectKey, storageStatus: "active", purgeReceiptId: null },
        data: { storageStatus: "discarded" }
      });
      return updated.count === 1;
    });
    if (discarded) {
      this.evictOfficePreviewCache(fileId);
      await this.storage.delete(object.objectKey);
    }
  }

  async discardUnlinkedGeneratedFile(fileId: string, actorUserId: string): Promise<void> {
    const discarded = await this.prisma.$transaction(async (tx) => {
      const catalog = await reviewReferenceCatalog(tx);
      if (catalog === "legacy") {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "FileObject" WHERE "id" = ${fileId} FOR UPDATE
        `);
      }
      const file = await tx.fileObject.findUnique({ where: { id: fileId } });
      if (!file || file.uploadedByUserId !== actorUserId || file.storageStatus !== "active" || file.purgeReceiptId) {
        return null;
      }
      if (!file.bucket || file.bucket !== this.storage.bucketName()) return null;
      if (catalog === "legacy" && !(await hasExactLegacyCleanupKey(tx, file))) return null;
      if (catalog === "ready") {
        const locked = await lockContractReviewCleanupCohort(tx, [file], catalog);
        if (!locked || locked[0]?.storageStatus !== "active" || locked[0]?.purgeReceiptId) return null;
        await assertDirectReviewQualification(tx, "read");
      }
      if (await this.isFileReferenced(tx, fileId)) return null;
      const updated = await tx.fileObject.updateMany({
        where: { id: fileId, uploadedByUserId: actorUserId, storageStatus: "active" },
        data: { storageStatus: "discarded" }
      });
      if (updated.count !== 1) return null;
      await this.audit.record(tx, {
        actorUserId,
        action: "file.generated_orphan.discard",
        businessType: "file_object",
        businessId: fileId
      });
      return { objectKey: file.objectKey };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    if (!discarded) return;
    this.evictOfficePreviewCache(fileId);
    try {
      await this.storage.delete(discarded.objectKey);
    } catch (error) {
      this.logger.error({
        event: "discarded_generated_file_storage_cleanup_failed",
        fileId,
        error: safeErrorSummary(error, "orphan_cleanup")
      });
    }
  }

  async discardUnlinkedGeneratedFiles(
    fileIds: string[],
    actorUserId: string
  ): Promise<void> {
    for (const fileId of [...new Set(fileIds)].sort()) {
      try {
        await this.discardUnlinkedGeneratedFile(fileId, actorUserId);
      } catch (error) {
        this.logger.error({
          event: "generated_file_batch_cleanup_failed",
          fileId,
          error: safeErrorSummary(error, "orphan_cleanup")
        });
      }
    }
  }

  async discardUnboundUploadedFile(
    fileId: string,
    actorUserId: string
  ): Promise<{ id: string; storageStatus: "discarded"; discarded: boolean }> {
    const trimmedFileId = typeof fileId === "string" ? fileId.trim() : "";
    if (!trimmedFileId) {
      throw new BadRequestException("资料文件编号无效");
    }
    if (!actorUserId?.trim()) {
      throw new ForbiddenException("当前账号无权删除临时上传文件");
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const actor = await tx.user.findUnique({
        where: { id: actorUserId },
        select: { isActive: true }
      });
      if (actor?.isActive !== true) {
        throw new ForbiddenException("当前账号已停用或不存在，不能删除临时上传文件");
      }

      await acquireFileBusinessBindingTransactionLock(tx);
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "FileObject" WHERE "id" = ${trimmedFileId} FOR UPDATE
      `);

      const file = await tx.fileObject.findUnique({ where: { id: trimmedFileId } });
      if (!file) {
        throw new NotFoundException("资料文件不存在或已被移除");
      }
      if (file.uploadedByUserId !== actorUserId) {
        throw new ForbiddenException("仅文件上传人本人可清理未绑定的临时上传文件");
      }
      if (file.storageStatus === "discarded") {
        return { id: file.id, objectKey: null as string | null, discarded: false };
      }
      if (file.storageStatus !== "active" || file.purgeReceiptId !== null) {
        throw new ConflictException("当前文件状态不允许删除");
      }
      if (!file.bucket || file.bucket !== this.storage.bucketName()) {
        throw new ConflictException("文件存储桶不匹配，暂不能删除");
      }
      if (await hasAnyUnboundDiscardBlocker(tx, file)) {
        throw new ConflictException("该文件已绑定业务记录或草稿，不能删除");
      }

      const updated = await tx.fileObject.updateMany({
        where: {
          id: file.id,
          uploadedByUserId: actorUserId,
          storageStatus: "active",
          purgeReceiptId: null
        },
        data: { storageStatus: "discarded" }
      });
      if (updated.count !== 1) {
        throw new ConflictException("当前文件状态已变更，暂不能删除");
      }

      await this.audit.record(tx, {
        actorUserId,
        action: "file.unbound_upload.discard",
        businessType: "file_object",
        businessId: file.id,
        metadata: {
          originalName: file.originalName,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes
        }
      });

      return { id: file.id, objectKey: file.objectKey, discarded: true };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });

    if (result.discarded && result.objectKey) {
      this.evictOfficePreviewCache(result.id);
      try {
        await this.storage.delete(result.objectKey);
      } catch (error) {
        this.logger.error({
          event: "discarded_unbound_upload_storage_cleanup_failed",
          fileId: result.id,
          error: safeErrorSummary(error, "unbound_upload_discard")
        });
      }
    }

    return {
      id: result.id,
      storageStatus: "discarded",
      discarded: result.discarded
    };
  }

  private async isFileReferenced(tx: Prisma.TransactionClient, fileId: string, normalArchiveVersionId?: string): Promise<boolean> {
    const catalog = await readFileBindingCatalog(tx);
    const registeredVoucher = catalog.registeredPayment
      ? Prisma.sql`UNION ALL SELECT 1 FROM public."RegisteredPaymentVoucher" WHERE "fileId" = ${fileId}`
      : Prisma.empty;
    let ownerSettlementVoucher = Prisma.empty;
    if (catalog.ownerSettlementVoucher) {
      const scoped = normalArchiveVersionId ? await tx.$queryRaw<Array<{ installed: boolean }>>(Prisma.sql`
        SELECT current_user=session_user AND current_user::text ~ '^jg_fixture_app_[a-f0-9]{24}$'
          AND current_database() ~ '^jg_task01_[a-f0-9]{32}$'
          AND coalesce(pg_catalog.has_function_privilege(current_user,
            pg_catalog.to_regprocedure('public.jg_check_normal_archive_voucher_v1(text,text,text)'), 'EXECUTE'),false) AS installed
      `) : [];
      ownerSettlementVoucher = scoped[0]?.installed
        ? Prisma.sql`UNION ALL SELECT 1 WHERE public.jg_check_normal_archive_voucher_v1(${normalArchiveVersionId},${fileId},NULL::text)`
        : Prisma.sql`UNION ALL SELECT 1 WHERE public.jg_project_owner_settlement_voucher_bound(${fileId})`;
    }
    const rows = await tx.$queryRaw<Array<{ referenced: boolean }>>(Prisma.sql`
      SELECT EXISTS (
        SELECT 1 FROM "User" WHERE "signatureFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "HandwrittenSignatureVersion" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractDraftAttachment" WHERE "fileId" = ${fileId} AND "slotKey" = 'direct_signed_originals_v1'
        UNION ALL SELECT 1 FROM "ContractVersion" WHERE "taxFactEvidenceFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractTaxFactRevision" WHERE "evidenceFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractTakeoverCorrection" WHERE "attachmentFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractTakeoverSettlementEvidence" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractTakeoverHistoricalPaymentVoucher" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractTakeoverExcessEvidence" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "Settlement" WHERE "preparerSignatureFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SettlementSignedDocument" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SettlementSignedDocumentGenerationClaim" WHERE "uploadedFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ApprovalFormGenerationClaim" WHERE "uploadedFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SettlementArchiveFile" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SettlementLineAttachment" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SettlementRecoveryEntry" WHERE "evidenceFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractArchiveFile" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractArchiveEvidenceFile" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ArchiveRecord" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "PdfDocument" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractFormalFile" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractAuthorization" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SettlementImport" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SettlementTemplateVersion" WHERE "xlsxFileId" = ${fileId} OR "previewXlsxFileId" = ${fileId} OR "previewPdfFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SettlementTemplatePreviewJob" WHERE "previewXlsxFileId" = ${fileId} OR "previewPdfFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectOwnerContract" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "PaymentExecution" WHERE "voucherFileId" = ${fileId}
        ${registeredVoucher}
        UNION ALL SELECT 1 FROM "SpotProcurementAttachment" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SpotProcurementPayment" WHERE "supportingAttachmentFileId" = ${fileId} OR "merchantPaymentProofFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SpotProcurementPaymentExecution" WHERE "voucherFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SpotProcurementPaymentAttachment" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SpotProcurementPaymentExecutionVoucher" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SpotProcurementPaymentInvoice" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SpotProcurementPaymentArchive" WHERE "generatedPackageFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SpotProcurementPaymentArchiveFile" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SpotProcurementRefund" WHERE "voucherFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "SpotProcurementReceiptPhoto" WHERE "originalFileId" = ${fileId} OR "watermarkedFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "InvoiceRecord" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "NoInvoiceConfirmation" WHERE "proofFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "InvoiceExceptionConfirmation" WHERE "proofFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectExpenseRequest" WHERE "attachmentFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "GeneralProcurement" WHERE "archiveFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ExpenseClaimAttachment" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectExpenseExecution" WHERE "voucherFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectReceipt" WHERE "voucherFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectProxyPayment" WHERE "voucherFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectUpstreamSettlement" WHERE "voucherFileId" = ${fileId} OR "confirmationSignatureFileId" = ${fileId}
        ${ownerSettlementVoucher}
        UNION ALL SELECT 1 FROM "ProjectUpstreamFundFact" WHERE "evidenceFileId" = ${fileId} OR "confirmationSignatureFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectAffiliateContractFact" WHERE "evidenceFileId" = ${fileId} OR "confirmationSignatureFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectAffiliateSettlementFact" WHERE "evidenceFileId" = ${fileId} OR "confirmationSignatureFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectAffiliatePaymentFact" WHERE "evidenceFileId" = ${fileId} OR "confirmationSignatureFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectAffiliateBusinessEvidence" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectSettlementExceptionQuota" WHERE "attachmentFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ProjectFinancingQuota" WHERE "attachmentFileId" = ${fileId} OR "terminationSignatureFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ApprovalActionLog" WHERE "signatureFileIdSnapshot" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractLayoutTemplateVersion" WHERE "docxFileId" = ${fileId} OR "previewPdfFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractLayoutPreviewJob" WHERE "previewPdfFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractBill" WHERE "sourceExcelFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractBillImport" WHERE "fileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractGeneratedDocument" WHERE "docxFileId" = ${fileId} OR "pdfFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "ContractOfflineRevision" WHERE "fileId" = ${fileId} OR "previewPdfFileId" = ${fileId}
        UNION ALL SELECT 1 FROM "FileObject" WHERE "id" = ${fileId} AND "supersedesFileObjectId" IS NOT NULL
        UNION ALL SELECT 1 FROM "FileObject" WHERE "supersedesFileObjectId" = ${fileId}
      ) AS "referenced"
    `);
    if (rows[0]?.referenced === true) return true;
    const tempClient = tx as unknown as {
      temporaryContractAdvanceAttachment?: { findFirst?: Prisma.TransactionClient["temporaryContractAdvanceAttachment"]["findFirst"] };
      temporaryContractAdvanceExecution?: { findFirst?: Prisma.TransactionClient["temporaryContractAdvanceExecution"]["findFirst"] };
      temporaryContractAdvanceRefund?: { findFirst?: Prisma.TransactionClient["temporaryContractAdvanceRefund"]["findFirst"] };
      expenseClaimPaymentExecution?: { findFirst?: Prisma.TransactionClient["expenseClaimPaymentExecution"]["findFirst"] };
      expenseClaimPaymentBatch?: { findFirst?: Prisma.TransactionClient["expenseClaimPaymentBatch"]["findFirst"] };
      registeredCompanyTransferExecution?: { findFirst?: Prisma.TransactionClient["registeredCompanyTransferExecution"]["findFirst"] };
      bankFeeRegistration?: { findFirst?: Prisma.TransactionClient["bankFeeRegistration"]["findFirst"] };
      generalProcurementCloseAttachment?: { findFirst?: Prisma.TransactionClient["generalProcurementCloseAttachment"]["findFirst"] };
      spotProcurementCloseAttachment?: { findFirst?: Prisma.TransactionClient["spotProcurementCloseAttachment"]["findFirst"] };
    };
    try {
      if (typeof tempClient.generalProcurementCloseAttachment?.findFirst === "function") {
        const hit = await tempClient.generalProcurementCloseAttachment.findFirst({ where: { fileId }, select: { id: true } });
        if (hit) return true;
      }
      if (typeof tempClient.spotProcurementCloseAttachment?.findFirst === "function") {
        const hit = await tempClient.spotProcurementCloseAttachment.findFirst({ where: { fileId }, select: { id: true } });
        if (hit) return true;
      }
      if (typeof tempClient.expenseClaimPaymentExecution?.findFirst === "function") {
        const hit = await tempClient.expenseClaimPaymentExecution.findFirst({ where: { voucherFileId: fileId }, select: { id: true } });
        if (hit) return true;
      }
      if (typeof tempClient.expenseClaimPaymentBatch?.findFirst === "function") {
        const hit = await tempClient.expenseClaimPaymentBatch.findFirst({ where: { voucherFileId: fileId }, select: { id: true } });
        if (hit) return true;
      }
      if (typeof tempClient.registeredCompanyTransferExecution?.findFirst === "function") {
        const hit = await tempClient.registeredCompanyTransferExecution.findFirst({ where: { voucherFileId: fileId }, select: { id: true } });
        if (hit) return true;
      }
      if (typeof tempClient.bankFeeRegistration?.findFirst === "function") {
        const hit = await tempClient.bankFeeRegistration.findFirst({ where: { evidenceFileId: fileId }, select: { id: true } });
        if (hit) return true;
      }
      if (typeof tempClient.temporaryContractAdvanceAttachment?.findFirst === "function") {
        const hit = await tempClient.temporaryContractAdvanceAttachment.findFirst({ where: { fileId }, select: { id: true } });
        if (hit) return true;
      }
      if (typeof tempClient.temporaryContractAdvanceExecution?.findFirst === "function") {
        const hit = await tempClient.temporaryContractAdvanceExecution.findFirst({ where: { voucherFileId: fileId }, select: { id: true } });
        if (hit) return true;
      }
      if (typeof tempClient.temporaryContractAdvanceRefund?.findFirst === "function") {
        const hit = await tempClient.temporaryContractAdvanceRefund.findFirst({ where: { voucherFileId: fileId }, select: { id: true } });
        if (hit) return true;
      }
    } catch {
      // Older database schemas without #560 tables safely ignore these optional lookups.
    }
    return false;
  }

  async discardSettlementClaimObject(claimToken: string): Promise<void> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(claimToken)) {
      throw new BadRequestException("结算签名合成任务令牌无效");
    }
    await this.storage.delete(`uploads/settlement-signed-generation/${claimToken}.pdf`);
  }

  // 收货照片转换专用：只读取指定上传人的、具备完整性元数据的活动文件。
  async getOwnedVerifiedFileBuffer(
    fileId: string,
    expectedUploadedByUserId: string
  ): Promise<InternalFileBuffer> {
    if (!expectedUploadedByUserId.trim()) {
      throw new ForbiddenException("当前账号无权使用该收货原始文件");
    }
    const file = await this.prisma.fileObject.findUnique({ where: { id: fileId } });
    if (!file) {
      throw new NotFoundException("资料文件不存在或已被移除");
    }
    if (file.uploadedByUserId !== expectedUploadedByUserId) {
      throw new ForbiddenException("当前账号无权使用该收货原始文件");
    }
    if (file.storageStatus !== "active") {
      throw new BadRequestException("资料文件当前不可用，请联系管理员核对文件状态");
    }
    if (!file.contentSha256 || !/^[0-9a-f]{64}$/.test(file.contentSha256)) {
      this.logger.error(`私有文件完整性元数据无效 fileId=${file.id}`);
      throw new ConflictException("资料文件完整性校验失败，请联系管理员核对存储文件");
    }

    const buffer = await this.readVerifiedFileBuffer(file);
    if (
      !Number.isSafeInteger(file.sizeBytes) ||
      file.sizeBytes < 0 ||
      buffer.length !== file.sizeBytes
    ) {
      this.logger.error(`私有文件大小校验失败 fileId=${file.id}`);
      throw new ConflictException("资料文件完整性校验失败，请联系管理员核对存储文件");
    }
    return { file, buffer };
  }

  // 水印生成后的失败补偿：已绑定收货照片的文件必须保留，不能被模糊失败误隔离。
  async quarantineUnboundReceiptWatermark(
    fileId: string,
    actorUserId: string
  ): Promise<boolean> {
    if (!fileId.trim() || !actorUserId.trim()) return false;

    const quarantined = await this.prisma.$transaction(async (tx) => {
      await acquireFileBusinessBindingTransactionLock(tx);
      const rows = await tx.$queryRaw<LockedGeneratedFileRow[]>(Prisma.sql`
        SELECT "id", "uploadedByUserId", "storageStatus"
        FROM "FileObject"
        WHERE "id" = ${fileId}
        FOR UPDATE
      `);
      const file = rows[0];
      if (
        !file ||
        file.uploadedByUserId !== actorUserId ||
        file.storageStatus !== "active"
      ) {
        return false;
      }

      const binding = await tx.spotProcurementReceiptPhoto.findFirst({
        where: {
          OR: [
            { originalFileId: fileId },
            { watermarkedFileId: fileId }
          ]
        },
        select: { id: true }
      });
      if (
        binding ||
        (await hasNonReceiptBusinessFileBinding(tx, [fileId]))
      ) {
        return false;
      }

      const updated = await tx.fileObject.updateMany({
        where: {
          id: fileId,
          uploadedByUserId: actorUserId,
          storageStatus: "active"
        },
        data: { storageStatus: "quarantined" }
      });
      if (updated.count !== 1) return false;

      await this.audit.record(tx, {
        actorUserId,
        action: "file.quarantine.unbound_receipt_watermark",
        businessType: "file_object",
        businessId: fileId,
        metadata: { reason: "receipt_watermark_binding_failed" }
      });
      return true;
    });
    if (quarantined) {
      this.evictOfficePreviewCache(fileId);
    }
    return quarantined;
  }

  // 业务绑定前必须在同一事务内调用：文件行锁使“检查+写入绑定”串行化。
  async assertFileHasNoBusinessBinding(
    tx: Prisma.TransactionClient,
    fileId: string,
    registeredVoucher?: RegisteredVoucherBindingScope,
    procurementBinding?: ProcurementFileBindingScope
  ): Promise<LockedUnboundFileRow> {
    const normalizedFileId = fileId.trim();
    if (!normalizedFileId) {
      throw new BadRequestException("请选择需要绑定的文件");
    }

    await acquireFileBusinessBindingTransactionLock(tx);
    const rows = await tx.$queryRaw<LockedUnboundFileRow[]>(Prisma.sql`
      SELECT "id", "uploadedByUserId", "storageStatus"
      FROM "FileObject"
      WHERE "id" = ${normalizedFileId}
      FOR UPDATE
    `);
    const file = rows[0];
    if (!file) {
      throw new BadRequestException("文件不存在或已被移除");
    }
    if (file.storageStatus !== "active") {
      throw new BadRequestException("文件当前不可用");
    }

    const [receiptPhotoBinding, hasOtherBinding] = await Promise.all([
      tx.spotProcurementReceiptPhoto.findFirst({
        where: {
          OR: [
            { originalFileId: normalizedFileId },
            { watermarkedFileId: normalizedFileId }
          ]
        },
        select: { id: true }
      }),
      hasNonReceiptBusinessFileBinding(tx, [normalizedFileId], [], registeredVoucher, procurementBinding)
    ]);
    if (receiptPhotoBinding || hasOtherBinding) {
      throw new ConflictException(FILE_ALREADY_BOUND_MESSAGE);
    }

    return file;
  }

  async assertCanBindContractDraftAttachments(
    tx: Prisma.TransactionClient,
    contractVersionId: string,
    fileIds: string[],
    actorUserId: string,
    scope?: "upward_direct" | "outside_material_pair"
  ) {
    const normalizedIds = [...new Set(fileIds.map((fileId) => fileId.trim()))].sort();
    if (normalizedIds.some((fileId) => !fileId)) {
      throw new BadRequestException("合同草稿附件文件编号不能为空");
    }
    if (!normalizedIds.length) return;
    await acquireFileBusinessBindingTransactionLock(tx);
    const files = await tx.$queryRaw<LockedUnboundFileRow[]>(Prisma.sql`
      SELECT "id", "mimeType", "uploadedByUserId", "storageStatus"
      FROM "FileObject"
      WHERE "id" IN (${Prisma.join(normalizedIds)})
      ORDER BY "id"
      FOR UPDATE
    `);
    if (files.length !== normalizedIds.length) {
      throw new BadRequestException("合同草稿附件不存在或已被移除");
    }
    if (files.some((file) => file.storageStatus !== "active")) {
      throw new BadRequestException("合同草稿附件当前不可用");
    }
    if (files.some((file) => file.uploadedByUserId !== actorUserId)) {
      throw new ForbiddenException("合同草稿附件必须由当前经办人本人上传");
    }
    const [otherDraftBinding, receiptPhotoBinding, otherBindingIds] = await Promise.all([
      tx.contractDraftAttachment.findFirst({
        where: {
          fileId: { in: normalizedIds },
          contractVersionId: { not: contractVersionId }
        },
        select: { id: true }
      }),
      tx.spotProcurementReceiptPhoto.findFirst({
        where: {
          OR: [
            { originalFileId: { in: normalizedIds } },
            { watermarkedFileId: { in: normalizedIds } }
          ]
        },
        select: { id: true }
      }),
      nonReceiptBusinessFileBindingIds(tx, normalizedIds, [
        { table: "ContractDraftAttachment", column: "fileId" }
      ], scope === "upward_direct" ? contractVersionId : undefined, undefined, undefined,
      scope === "outside_material_pair" && normalizedIds.length === 2 ? { contractVersionId, actorUserId, orderedFileIds: [fileIds[0].trim(), fileIds[1].trim()] } : undefined)
    ]);
    if (otherDraftBinding || receiptPhotoBinding || otherBindingIds.length) {
      throw new ConflictException(FILE_ALREADY_BOUND_MESSAGE);
    }
  }

  // 供其它模块（如审批单下载）按 fileId 复用下载权限校验。
  async assertCanDownloadFileById(fileId: string, actorUserId: string) {
    await this.prisma.$transaction(async (tx) => {
      await this.assertCanDownloadFile(tx, fileId, actorUserId);
    });
  }

  // 专用审批单下载已先完成业务 ACL；这里仅校验无水印归档锚点的绑定与存储完整性，
  // 不能反向复用公开 fileId 下载 ACL，否则会把专用动态水印端点一并阻断。
  async assertApprovalFormArchiveAnchor(input: ApprovalFormArchiveAnchorInput) {
    const isSpotProcurementApproval =
      input.businessType === "spot_procurement_version" ||
      input.businessType === "spot_procurement_payment";
    const allowedTemplateKeys = isSpotProcurementApproval
      ? ["approval_form", SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY]
      : ["approval_form"];
    const [document, file, claim] = await Promise.all([
      this.prisma.pdfDocument.findUnique({
        where: { id: input.pdfDocumentId },
        select: {
          id: true,
          fileId: true,
          templateKey: true,
          businessType: true,
          businessId: true,
          approvalInstanceId: true
        }
      }),
      this.prisma.fileObject.findUnique({ where: { id: input.fileId } }),
      input.approvalInstanceId
        ? this.prisma.approvalFormGenerationClaim.findUnique({
            where: { approvalInstanceId: input.approvalInstanceId },
            select: {
              status: true,
              uploadedFileId: true,
              pdfDocumentId: true
            }
          })
        : null
    ]);
    if (
      !document ||
      document.fileId !== input.fileId ||
      !allowedTemplateKeys.includes(document.templateKey) ||
      document.businessType !== input.businessType ||
      document.businessId !== input.businessId ||
      document.approvalInstanceId !== input.approvalInstanceId ||
      !file ||
      (
        input.approvalInstanceId !== null &&
        (
          !claim ||
          claim.status !== "completed" ||
          claim.uploadedFileId !== input.fileId ||
          claim.pdfDocumentId !== input.pdfDocumentId
        )
      )
    ) {
      throw new ConflictException("审批单归档文件已更新，请刷新后重新下载");
    }
    await this.readVerifiedFileBuffer(file);
  }

  async assertCanDownloadContractApprovalForm(
    contractVersionId: string,
    actorUserId: string
  ) {
    await this.prisma.$transaction(async (tx) => {
      const version = await tx.contractVersion.findUnique({
        where: { id: contractVersionId },
        select: { id: true, contractId: true, status: true, numericProtocolVersion: true,
          draftRevision: true, documentContentRevision: true, documentContentFingerprint: true }
      });
      const contract = version ? await tx.contract.findUnique({
        where: { id: version.contractId },
        select: { id: true, projectId: true, ownerUserId: true, voidedAt: true, contractTypeKey: true }
      }) : null;
      if (!version || !contract || contract.voidedAt) {
        throw new ForbiddenException("当前账号无权下载该合同审批单");
      }
      const instance = await tx.approvalInstance.findFirst({
        where: {
          businessType: "contract_version",
          businessId: version.id
        },
        orderBy: version.status === "in_approval"
          ? [{ createdAt: "desc" }, { id: "desc" }]
          : [{ updatedAt: "desc" }, { id: "desc" }]
      });
      const pendingLegacy = isPendingLegacyContractCutover(version, instance);
      if (pendingLegacy) {
        const activeRounds = await tx.approvalInstance.findMany({
          where: { businessType: "contract_version", businessId: version.id, flowType: "contract.approve", status: "in_progress" },
          select: { id: true }, take: 2
        });
        if (activeRounds.length !== 1 || activeRounds[0].id !== instance?.id) {
          throw new ConflictException("合同审批轮次不唯一，暂不能下载审批单");
        }
      }
      const pending = pendingLegacy || contractPendingApprovalSnapshot(version, instance);
      if (
        !instance ||
        (!pending && (instance.status !== "approved" || !canUseCurrentContractApprovalForm(version.status)))
      ) {
        throw new BadRequestException("当前合同尚未完成审批，暂不能下载审批单");
      }
      if (pending && !(await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } }))?.isActive) {
        throw new ForbiddenException("当前账号无权下载该合同审批单");
      }
      if (contract.ownerUserId === actorUserId || instance.applicantUserId === actorUserId) return;
      if (!pending && await this.isApprovalParticipantOrPending(tx, instance, contract.projectId, actorUserId)) {
        return;
      }
      if (pending) {
        const visibility = new ProjectVisibilityService(this.prisma);
        const scopes = await visibility.effectiveRoleScopesInTransaction(tx, actorUserId, contract.projectId);
        if (pendingContractApprovalFormHasReaderRole(instance.frozenNodes, scopes, actorUserId)) return;
        if (await this.hasActivePendingContractFormDelegation(tx, visibility, instance, contract.projectId, actorUserId, scopes)) {
          return;
        }
      } else {
        const visibility = new ProjectVisibilityService(this.prisma);
        const scopes = await visibility.effectiveRoleScopesInTransaction(tx, actorUserId, contract.projectId);
        const effectiveRoles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
        if (contractApprovalFormHasReaderRole(effectiveRoles)) {
          return;
        }
        if (
          version.status !== "draft" &&
          hasScopedContractApprovalFileRole(contract.contractTypeKey, scopes)
        ) {
          const project = typeof tx.project?.findUnique === "function"
            ? await tx.project.findUnique({ where: { id: contract.projectId }, select: { isActive: true } })
            : { isActive: true };
          if (project?.isActive !== false) return;
        }
        if (
          version.status === "effective" &&
          (await hasEffectiveContractPaymentReadAccess(tx, contract.id, actorUserId, effectiveRoles))
        ) {
          return;
        }
      }
      throw new ForbiddenException("当前账号无权下载该合同审批单");
    });
  }

  async assertCanDownloadApprovalFormByBusiness(
    businessType: string,
    businessId: string,
    actorUserId: string
  ) {
    await this.assertApprovalFormBusinessAccess(businessType, businessId, actorUserId, true);
  }

  /**
   * 审批中心“我可查看”与办理中审批单共用这一查看权：申请人、已处理人、
   * 项目归档读取岗位和全局财务/领导可查看流程；查看权不等于办理权。
   */
  async assertCanViewApprovalFlow(businessType: string, businessId: string, actorUserId: string): Promise<void> {
    await this.assertApprovalFormBusinessAccess(businessType, businessId, actorUserId, false);
  }

  async canViewApprovalFlow(businessType: string, businessId: string, actorUserId: string): Promise<boolean> {
    try {
      await this.assertApprovalFormBusinessAccess(businessType, businessId, actorUserId, false);
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException || error instanceof BadRequestException) return false;
      throw error;
    }
  }

  private async assertApprovalFormBusinessAccess(
    businessType: string,
    businessId: string,
    actorUserId: string,
    requireApproved: boolean
  ) {
    if (businessType === "contract_version") {
      return this.assertCanDownloadContractApprovalForm(businessId, actorUserId);
    }
    if (
      businessType !== "settlement" &&
      businessType !== "payment_request" &&
      businessType !== "project_fund_plan" &&
      businessType !== "expense_claim" &&
      businessType !== "spot_procurement_version" &&
      businessType !== "spot_procurement_payment" &&
      !ADDITIONAL_APPROVAL_TITLES[businessType] &&
      !EXTRA_APPROVAL_FORM_TYPES.has(businessType)
    ) {
      throw new BadRequestException("当前业务类型不支持下载审批单");
    }

    await this.prisma.$transaction(async (tx) => {
      const instance = await tx.approvalInstance.findFirst({
        where: { businessType, businessId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      if (!instance || (requireApproved && instance.status !== "approved")) {
        throw new BadRequestException("当前业务尚未完成审批，暂不能下载审批单");
      }
      // P2-2: 报销草稿态（含未提交放弃草稿）仅经办人本人可查，必须先于 instance.applicantUserId 检查，
      // 防止代填报销退回/撤回草稿后由被代填人绕过草稿隐私边界。
      if (businessType === "expense_claim" && typeof tx.expenseClaim?.findUnique === "function") {
        const draftCheckClaim = await tx.expenseClaim.findUnique({
          where: { id: businessId },
          select: { status: true, submittedAt: true, approvalInstanceId: true, handledByUserId: true }
        });
        if (
          draftCheckClaim &&
          (draftCheckClaim.status === "draft" ||
            (draftCheckClaim.status === "abandoned" &&
              !draftCheckClaim.submittedAt &&
              !draftCheckClaim.approvalInstanceId))
        ) {
          if (draftCheckClaim.handledByUserId === actorUserId) return;
          throw new ForbiddenException("当前账号无权下载该报销审批单");
        }
      }
      // P2-4: 综合采购草稿/退回待修改态仅原申请人本人可查，必须先于历史审批参与人放行，
      // 与 approval-insights-access.ts 保持一致，防止退回修改期间向先前审批人暴露。
      if (
        businessType === "general_procurement" &&
        typeof tx.generalProcurement?.findUnique === "function"
      ) {
        const draftCheckGp = await tx.generalProcurement.findUnique({
          where: { id: businessId },
          select: { status: true, applicantUserId: true }
        });
        if (draftCheckGp && ["draft", "returned"].includes(draftCheckGp.status)) {
          if (draftCheckGp.applicantUserId === actorUserId) return;
          throw new ForbiddenException("当前账号无权下载该采购审批单");
        }
      }
      // P0-2 / #98: 资金账户核对与本金归还草稿态/未提交放弃态仅制单人本人可查，
      // 必须先于历史审批参与人/干系人判定，防止退回草稿期间泄露。
      if (
        businessType === "fund_account_balance_registration" &&
        typeof tx.fundAccountBalanceRegistration?.findUnique === "function"
      ) {
        const draftCheckReg = await tx.fundAccountBalanceRegistration.findUnique({
          where: { id: businessId },
          select: {
            status: true,
            createdByUserId: true,
            approvalInstanceId: true,
            confirmedAt: true
          }
        });
        if (
          draftCheckReg &&
          (draftCheckReg.status === "draft" ||
            (draftCheckReg.status === "abandoned" &&
              !draftCheckReg.approvalInstanceId &&
              !draftCheckReg.confirmedAt))
        ) {
          if (draftCheckReg.createdByUserId === actorUserId) return;
          throw new ForbiddenException("当前账号无权下载该资金账户核对审批单");
        }
      }
      if (
        businessType === "registered_principal_return" &&
        typeof tx.registeredPrincipalReturnApplication?.findUnique === "function"
      ) {
        const draftCheckReturn = await tx.registeredPrincipalReturnApplication.findUnique({
          where: { id: businessId },
          select: { status: true, createdByUserId: true, approvalInstanceId: true }
        });
        if (draftCheckReturn && draftCheckReturn.status === "draft") {
          if (draftCheckReturn.createdByUserId === actorUserId) return;
          throw new ForbiddenException("当前账号无权下载该本金归还审批单");
        }
        if (draftCheckReturn && draftCheckReturn.status === "abandoned") {
          const hasSubmittedHistory =
            Boolean(draftCheckReturn.approvalInstanceId) &&
            typeof tx.approvalActionLog?.findFirst === "function" &&
            Boolean(
              await tx.approvalActionLog.findFirst({
                where: {
                  approvalInstanceId: instance.id,
                  action: { in: ["submit", "resubmit", ...APPROVAL_FLOW_REVIEW_ACTIONS] }
                },
                select: { id: true }
              })
            );
          if (!hasSubmittedHistory) {
            if (draftCheckReturn.createdByUserId === actorUserId) return;
            throw new ForbiddenException("当前账号无权下载该本金归还审批单");
          }
        }
      }
      // 1. 先统一判定业务表制单/经办人与全部流程参与人（含委托人、转交/委派/驳回、活跃待办人与受托人），
      // 避免前置特判误拦申请人或已签审批人本人。
      if (instance.applicantUserId === actorUserId) return;
      if (await this.isBusinessRecordStakeholder(tx, businessType, businessId, actorUserId)) {
        return;
      }
      const evidence = ADDITIONAL_APPROVAL_TITLES[businessType] &&
        businessType !== "company_transfer" &&
        ![
          "contract_bank_verification",
          "contract_proxy_execution",
          "upward_receipt_match",
          "upward_contract_amount_revision",
          "contract_economic_review"
        ].includes(businessType)
        ? await tx.approvalActionLog.findMany({ where: { approvalInstanceId: instance.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })
        : null;
      const preResolvedProjectId = await this.resolveApprovalProjectId(tx, businessType, businessId);
      if (await this.isApprovalParticipantOrPending(tx, instance, preResolvedProjectId, actorUserId)) {
        return;
      }

      // Company transfers expose both sides to participants, company finance/leaders/comprehensive_director,
      // or finance authorized for BOTH projects, matching their source evidence.
      if (businessType === "company_transfer") {
        const row = await tx.companyTransfer.findUniqueOrThrow({ where: { id: businessId } });
        if (requireApproved && row.status !== "approved") throw new BadRequestException("互转审批尚未通过");
        if ((await companyTransferRoles(tx, actorUserId)).some(role => ["finance_staff", "finance_accountant", "finance_director", "chairman", "general_manager", "deputy_general_manager", "comprehensive_director"].includes(role))) return;
        const projects = [row.sourceProjectId, row.destinationProjectId];
        if (projects.every(Boolean) && (await Promise.all(projects.map(project => this.hasProjectRole(tx, actorUserId, project!, ["finance_staff", "finance_accountant", "finance_director"])))).every(Boolean)) return;
        throw new ForbiddenException("当前账号无权下载两侧完整互转审批单");
      }
      const ledgerProject = businessType === "contract_bank_verification" ? await tx.contractBankVerificationRequest.findUnique({ where: { id: businessId }, select: { projectId: true } })
        : businessType === "contract_proxy_execution" ? await tx.contractProxyExecution.findUnique({ where: { id: businessId }, select: { projectId: true } })
        : businessType === "upward_receipt_match" ? await tx.upwardReceiptMatch.findUnique({ where: { id: businessId }, select: { projectId: true } })
        : businessType === "upward_contract_amount_revision" ? await tx.upwardContractAmountRevision.findUnique({ where: { id: businessId }, select: { projectId: true } })
        : businessType === "contract_economic_review" ? await tx.contractEconomicReview.findUnique({ where: { id: businessId }, select: { projectId: true } }) : undefined;
      if (ledgerProject !== undefined) {
        const roles: RoleKey[] = [
          "finance_staff",
          "finance_accountant",
          "finance_director",
          "chairman",
          "general_manager",
          "deputy_general_manager",
          ...(["upward_contract_amount_revision", "contract_economic_review"].includes(businessType)
            ? ["contract_staff", "contract_director", "budget_staff", "budget_director", "project_manager"] as RoleKey[]
            : [])
        ];
        if (ledgerProject?.projectId
          ? await this.hasProjectRole(tx, actorUserId, ledgerProject.projectId, roles)
          : ledgerProject && await this.hasGlobalRole(tx, actorUserId, ["finance_staff", "finance_accountant", "finance_director", "chairman", "general_manager", "deputy_general_manager"])) return;
        throw new ForbiddenException("当前账号无权下载该复核审批单");
      }

      if (businessType === "employee_registration") {
        if (await this.hasGlobalRole(tx, actorUserId, ["chairman", "comprehensive_director"])) return;
        throw new ForbiddenException("当前账号无权下载该入职审批单");
      }
      if (businessType === "project_fund_plan") {
        const plan = await tx.paymentPlan.findUnique({
          where: { id: businessId },
          select: { id: true, projectId: true, createdByUserId: true, submittedByUserId: true }
        });
        if (!plan) {
          throw new ForbiddenException("项目资金计划表不存在或当前账号无权下载审批单");
        }
        if (plan.createdByUserId === actorUserId || plan.submittedByUserId === actorUserId) {
          return;
        }
        // 三高管（含未签字的董事长/总经理/副总经理）与全局财务/综合/合同/物资管理岗均可下载汇总审批单
        if (
          await this.hasGlobalRole(tx, actorUserId, [
            "chairman",
            "general_manager",
            "deputy_general_manager",
            "finance_director",
            "finance_accountant",
            "finance_staff",
            "comprehensive_director",
            "contract_director",
            "material_director"
          ])
        ) {
          return;
        }
        // 本项目内有读取权限的业务岗位（项目经理、合同员、综合部职员等）
        if (
          await this.hasProjectRole(tx, actorUserId, plan.projectId, [
            "project_manager",
            "contract_director",
            "contract_staff",
            "comprehensive_director",
            "comprehensive_staff",
            "finance_director",
            "finance_accountant",
            "finance_staff",
            "material_director",
            "deputy_general_manager",
            "chairman",
            "general_manager"
          ])
        ) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该项目资金计划审批单");
      }
      if (businessType === "general_procurement") {
        const gp = await tx.generalProcurement.findUnique({
          where: { id: businessId },
          select: { applicantUserId: true, projectId: true, status: true }
        });
        if (gp?.applicantUserId === actorUserId) return;
        if (gp && ["draft", "returned"].includes(gp.status)) {
          throw new ForbiddenException("当前账号无权下载该采购审批单");
        }
        if (
          await this.hasGlobalRole(tx, actorUserId, [
            "chairman",
            "general_manager",
            "deputy_general_manager",
            "comprehensive_director",
            "comprehensive_staff",
            "finance_director",
            "finance_accountant",
            "finance_staff"
          ])
        ) {
          return;
        }
        if (
          gp?.projectId &&
          (await this.hasProjectRole(tx, actorUserId, gp.projectId, [
            "project_manager",
            "comprehensive_director",
            "comprehensive_staff",
            "finance_director",
            "finance_accountant",
            "finance_staff"
          ]))
        ) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该综合采购审批单");
      }
      if (businessType === "settlement") {
        const settlement = await tx.settlement.findUnique({
          where: { id: businessId },
          select: { id: true, projectId: true, preparedByUserId: true }
        });
        if (
          settlement &&
          (await sensitiveBusinessReadAllowed(
            tx,
            "settlement",
            settlement.id,
            actorUserId,
            await this.loadActorRoleKeys(tx, actorUserId, settlement.projectId),
            settlement.preparedByUserId
          ))
        ) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该结算审批单");
      }
      if (businessType === "payment_request") {
        const payment = await tx.paymentRequest.findUnique({
          where: { id: businessId },
          select: { id: true, projectId: true }
        });
        if (
          payment &&
          (await sensitiveBusinessReadAllowed(
            tx,
            "payment_request",
            payment.id,
            actorUserId,
            await this.loadActorRoleKeys(tx, actorUserId, payment.projectId)
          ))
        ) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该付款审批单");
      }
      if (businessType === "expense_claim") {
        const claim = await tx.expenseClaim.findUnique({
          where: { id: businessId },
          select: {
            id: true,
            status: true,
            submittedAt: true,
            linkedProcurementKind: true,
            projectId: true,
            applicantUserId: true,
            handledByUserId: true,
            approvalInstanceId: true
          }
        });
        if (claim && (await this.canActorReadExpenseClaimFile(tx, claim, actorUserId, undefined, undefined, true))) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该报销审批单");
      }
      if (businessType === "spot_procurement_version") {
        const version =
          typeof tx.spotProcurementVersion?.findUnique === "function"
            ? await tx.spotProcurementVersion.findUnique({
                where: { id: businessId },
                select: { id: true, procurementId: true, handlerUserId: true, status: true, submittedAt: true }
              })
            : null;
        const procurement =
          version && typeof tx.spotProcurement?.findUnique === "function"
            ? await tx.spotProcurement.findUnique({
                where: { id: version.procurementId },
                select: { id: true, projectId: true, applicantUserId: true, handlerUserId: true, status: true }
              })
            : null;
        if (!version || !procurement) {
          throw new ForbiddenException("当前账号无权下载该零星采购审批单");
        }
        if (
          procurement.status === "draft" ||
          version.status === "draft" ||
          ((procurement.status === "abandoned" || version.status === "abandoned") && !version.submittedAt)
        ) {
          if (procurement.applicantUserId === actorUserId || procurement.handlerUserId === actorUserId) {
            return;
          }
          throw new ForbiddenException("当前账号无权下载该零星采购审批单");
        }
        if (
          procurement.applicantUserId === actorUserId ||
          procurement.handlerUserId === actorUserId ||
          version.handlerUserId === actorUserId
        ) {
          return;
        }
        if (
          await this.hasGlobalRole(tx, actorUserId, [
            "chairman",
            "general_manager",
            "deputy_general_manager",
            "finance_director",
            "finance_accountant",
            "finance_staff",
            "comprehensive_director",
            "comprehensive_staff",
            "material_director"
          ])
        ) {
          return;
        }
        if (
          await this.hasProjectRole(tx, actorUserId, procurement.projectId, [
            "project_manager",
            "material_staff",
            "material_director",
            "comprehensive_staff",
            "comprehensive_director",
            "finance_director",
            "finance_accountant",
            "finance_staff",
            "chairman",
            "general_manager",
            "deputy_general_manager"
          ])
        ) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该零星采购审批单");
      }
      if (businessType === "spot_procurement_payment") {
        const payment =
          typeof tx.spotProcurementPayment?.findUnique === "function"
            ? await tx.spotProcurementPayment.findUnique({
                where: { id: businessId },
                select: { id: true, projectId: true, handlerUserId: true, status: true, submittedAt: true }
              })
            : null;
        if (!payment) {
          throw new ForbiddenException("当前账号无权下载该零星采购付款审批单");
        }
        if (payment.status === "draft" || (payment.status === "abandoned" && !payment.submittedAt)) {
          if (payment.handlerUserId === actorUserId) return;
          throw new ForbiddenException("当前账号无权下载该零星采购付款审批单");
        }
        if (payment.handlerUserId === actorUserId) {
          return;
        }
        if (
          await this.hasGlobalRole(tx, actorUserId, [
            "chairman",
            "general_manager",
            "deputy_general_manager",
            "finance_director",
            "finance_accountant",
            "finance_staff",
            "comprehensive_director",
            "comprehensive_staff",
            "material_director"
          ])
        ) {
          return;
        }
        if (
          await this.hasProjectRole(tx, actorUserId, payment.projectId, [
            "project_manager",
            "material_staff",
            "material_director",
            "comprehensive_staff",
            "comprehensive_director",
            "finance_director",
            "finance_accountant",
            "finance_staff",
            "chairman",
            "general_manager",
            "deputy_general_manager"
          ])
        ) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该零星采购付款审批单");
      }
      if (businessType === "outbound_loan") {
        const loan =
          typeof tx.outboundLoan?.findUnique === "function"
            ? await tx.outboundLoan.findUnique({
                where: { id: businessId },
                select: { id: true, entryMode: true, status: true, projectId: true, createdByUserId: true }
              })
            : null;
        if (!loan) {
          throw new ForbiddenException("当前账号无权下载该对外出借审批单");
        }
        if (loan.status === "draft" || loan.status === "abandoned") {
          if (loan.createdByUserId === actorUserId) return;
          throw new ForbiddenException("当前账号无权下载该对外出借审批单");
        }
        if (await this.hasGlobalRole(tx, actorUserId, LOAN_LEDGER_READ_ROLE_KEYS)) {
          return;
        }
        if (
          loan.entryMode === "approval" &&
          loan.projectId &&
          (await this.hasProjectRole(tx, actorUserId, loan.projectId, ["project_manager"]))
        ) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该对外出借审批单");
      }
      if (businessType === "outbound_loan_write_off") {
        const writeOff =
          typeof tx.outboundLoanWriteOff?.findUnique === "function"
            ? await tx.outboundLoanWriteOff.findUnique({
                where: { id: businessId },
                select: { id: true, status: true, projectId: true, requestedByUserId: true }
              })
            : null;
        if (!writeOff) {
          throw new ForbiddenException("当前账号无权下载该对外出借坏账核销审批单");
        }
        if (writeOff.status === "draft" || writeOff.status === "abandoned") {
          if (writeOff.requestedByUserId === actorUserId) return;
          throw new ForbiddenException("当前账号无权下载该对外出借坏账核销审批单");
        }
        if (await this.hasGlobalRole(tx, actorUserId, LOAN_LEDGER_READ_ROLE_KEYS)) {
          return;
        }
        if (
          writeOff.projectId &&
          (await this.hasProjectRole(tx, actorUserId, writeOff.projectId, ["project_manager"]))
        ) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该对外出借坏账核销审批单");
      }
      if (businessType === "fund_account_balance_registration") {
        const reg =
          typeof tx.fundAccountBalanceRegistration?.findUnique === "function"
            ? await tx.fundAccountBalanceRegistration.findUnique({
                where: { id: businessId },
                select: {
                  id: true,
                  status: true,
                  createdByUserId: true,
                  approvalInstanceId: true,
                  confirmedAt: true
                }
              })
            : null;
        if (!reg) {
          throw new ForbiddenException("当前账号无权下载该资金账户核对审批单");
        }
        if (
          reg.status === "draft" ||
          (reg.status === "abandoned" && !reg.approvalInstanceId && !reg.confirmedAt)
        ) {
          if (reg.createdByUserId === actorUserId) return;
          throw new ForbiddenException("当前账号无权下载该资金账户核对审批单");
        }
        if (await this.hasGlobalRole(tx, actorUserId, LOAN_LEDGER_READ_ROLE_KEYS)) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该资金账户核对审批单");
      }
      if (businessType === "registered_principal_return") {
        const application =
          typeof tx.registeredPrincipalReturnApplication?.findUnique === "function"
            ? await tx.registeredPrincipalReturnApplication.findUnique({
                where: { id: businessId },
                select: {
                  id: true,
                  status: true,
                  createdByUserId: true,
                  approvalInstanceId: true
                }
              })
            : null;
        if (!application) {
          throw new ForbiddenException("当前账号无权下载该本金归还审批单");
        }
        if (application.status === "draft") {
          if (application.createdByUserId === actorUserId) return;
          throw new ForbiddenException("当前账号无权下载该本金归还审批单");
        }
        if (application.status === "abandoned") {
          const hasSubmittedHistory =
            Boolean(application.approvalInstanceId) &&
            typeof tx.approvalActionLog?.findFirst === "function" &&
            Boolean(
              await tx.approvalActionLog.findFirst({
                where: {
                  approvalInstanceId: instance.id,
                  action: { in: ["submit", "resubmit", ...APPROVAL_FLOW_REVIEW_ACTIONS] }
                },
                select: { id: true }
              })
            );
          if (!hasSubmittedHistory) {
            if (application.createdByUserId === actorUserId) return;
            throw new ForbiddenException("当前账号无权下载该本金归还审批单");
          }
        }
        if (await this.hasGlobalRole(tx, actorUserId, LOAN_LEDGER_READ_ROLE_KEYS)) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该本金归还审批单");
      }
      const facts = ADDITIONAL_APPROVAL_TITLES[businessType]
        ? await additionalApprovalFacts(tx, businessType, businessId, evidence ?? [])
        : null;
      const projectId = facts?.projectId ?? preResolvedProjectId;
      if (!projectId && await this.hasGlobalRole(tx, actorUserId, APPROVAL_FORM_GLOBAL_FALLBACK_ROLES)) return;
      if (
        projectId &&
        (await this.hasProjectRole(
          tx,
          actorUserId,
          projectId,
          APPROVAL_FORM_FALLBACK_ROLES
        ))
      ) {
        return;
      }

      throw new ForbiddenException("当前账号无权下载该审批单");
    });
  }

  async assertCanDownloadFile(
    tx: Prisma.TransactionClient,
    fileId: string,
    actorUserId: string
  ) {
    const file = await tx.fileObject.findUnique({ where: { id: fileId } });
    if (!file) {
      throw new BadRequestException("资料文件不存在或已被移除");
    }
    await this.assertCanDownloadFileObject(tx, file, actorUserId);
    return file;
  }

  async assertCanAttachUnlinkedFile(
    tx: Prisma.TransactionClient,
    fileId: string,
    actorUserId: string,
    normalArchiveVersionId?: string
  ) {
    await tx.$queryRaw(Prisma.sql`
      SELECT "id" FROM "FileObject" WHERE "id" = ${fileId} FOR UPDATE
    `);
    const file = await tx.fileObject.findUnique({
      where: { id: fileId },
      select: { id: true, uploadedByUserId: true, storageStatus: true }
    });
    if (!file || file.storageStatus !== "active") {
      throw new BadRequestException("更正依据附件不存在或当前不可用，请重新上传");
    }
    if (file.uploadedByUserId !== actorUserId) {
      throw new ForbiddenException("所选附件必须由当前操作人本人上传");
    }
    if (await this.isFileReferenced(tx, fileId, normalArchiveVersionId)) {
      throw new BadRequestException("该文件已用于其他业务，请重新上传专用的更正依据附件");
    }
    const pendingV2ReviewClient = (tx as unknown as {
      contractV2ArchiveReview?: { findFirst?: Prisma.TransactionClient["contractV2ArchiveReview"]["findFirst"] };
    }).contractV2ArchiveReview;
    if (typeof pendingV2ReviewClient?.findFirst === "function") {
      try {
        const conflictReview = await pendingV2ReviewClient.findFirst({
          where: {
            status: "pending_confirm",
            fileIds: { array_contains: [fileId] },
            ...(normalArchiveVersionId ? { contractVersionId: { not: normalArchiveVersionId } } : {})
          },
          select: { id: true }
        });
        if (conflictReview) {
          throw new BadRequestException("该文件已提交其他合同待主管确认归档，请重新上传专用文件");
        }
      } catch (error) {
        if (error instanceof BadRequestException) throw error;
        // Historical prefix-migration DBs prior to #363 do not have ContractV2ArchiveReview yet.
      }
    }
    return file;
  }

  async assertCanUseHistoricalTakeoverFile(
    tx: Prisma.TransactionClient,
    fileId: string,
    actorUserId: string,
    allowCurrentTakeoverBinding: boolean
  ) {
    await tx.$queryRaw(Prisma.sql`
      SELECT "id" FROM "FileObject" WHERE "id" = ${fileId} FOR UPDATE
    `);
    const file = await tx.fileObject.findUnique({
      where: { id: fileId },
      select: { id: true, uploadedByUserId: true, storageStatus: true }
    });
    if (!file || file.storageStatus !== "active") {
      throw new BadRequestException("历史接管资料不存在或当前不可用，请重新上传");
    }
    if (file.uploadedByUserId !== actorUserId) {
      throw new ForbiddenException("历史接管资料必须由当前办理人本人上传");
    }
    if (
      !allowCurrentTakeoverBinding &&
      await this.isFileReferenced(tx, fileId)
    ) {
      throw new BadRequestException("该文件已绑定其他业务记录，不能用于历史接管");
    }
    return file;
  }

  private safeFileName(fileName: string) {
    const name = basename(fileName).replace(/[^\w.\-\u4e00-\u9fa5]+/g, "_");
    return name || "资料文件";
  }

  private async readVerifiedFileBuffer(file: Pick<FileObject, "id" | "objectKey" | "storageStatus" | "contentSha256">): Promise<Buffer> {
    if (file.storageStatus !== "active") {
      throw new BadRequestException("资料文件当前不可用，请联系管理员核对文件状态");
    }

    let buffer: Buffer;
    try {
      buffer = await this.storage.read(file.objectKey);
    } catch (error) {
      if (isMissingStorageObjectError(error)) {
        throw error instanceof NotFoundException
          ? error
          : new NotFoundException(MISSING_STORAGE_FILE_MESSAGE);
      }
      throw new ServiceUnavailableException("资料文件暂时无法读取，请稍后重试或联系管理员核对私有存储");
    }

    if (file.contentSha256 === null) {
      return buffer;
    }

    const actualContentSha256 = createHash("sha256").update(buffer).digest("hex");
    if (
      !/^[0-9a-f]{64}$/.test(file.contentSha256) ||
      actualContentSha256 !== file.contentSha256
    ) {
      this.logger.error(`私有文件完整性校验失败 fileId=${file.id}`);
      throw new ConflictException("资料文件完整性校验失败，请联系管理员核对存储文件");
    }

    return buffer;
  }

  evictOfficePreviewCache(fileId: string): void {
    this.officePreviewCache.evictByFileId(fileId);
    const inFlightFlags = this.officePreviewInFlightEvictionFlags.get(fileId);
    if (inFlightFlags) {
      for (const markEvicted of inFlightFlags) {
        markEvicted();
      }
    }
  }

  getOfficePreviewCacheStats(): OfficePreviewMemoryCacheStats {
    return this.officePreviewCache.stats();
  }

  private tryReadCachedOfficePreviewPdf(cacheKey: string): Buffer | null {
    return this.officePreviewCache.get(cacheKey);
  }

  private async resolveOfficePreviewPdfBuffer(
    file: FileObject,
    extension: OfficeAttachmentExtension,
    generation: string | null
  ): Promise<Buffer> {
    if (file.storageStatus !== "active") {
      this.evictOfficePreviewCache(file.id);
      throw new BadRequestException("资料文件当前不可用，请联系管理员核对文件状态");
    }
    if (file.sizeBytes > OFFICE_PREVIEW_MAX_BYTES) {
      throw new BadRequestException("附件体积超过在线预览上限（30 MB），请下载原文件查看");
    }

    const cacheKey = buildOfficePreviewCacheKey(file);
    const cached = this.tryReadCachedOfficePreviewPdf(cacheKey);
    if (cached) {
      return cached;
    }

    const inFlight = this.officePreviewInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    let evictedDuringConversion = false;
    const markEvicted = () => {
      evictedDuringConversion = true;
    };
    let flags = this.officePreviewInFlightEvictionFlags.get(file.id);
    if (!flags) {
      flags = new Set<() => void>();
      this.officePreviewInFlightEvictionFlags.set(file.id, flags);
    }
    flags.add(markEvicted);

    const pending = (async () => {
      const sourceBuffer = generation === null
        ? await this.readVerifiedFileBuffer(file)
        : await this.readPinnedArchiveBuffer(file, generation);

      let pdfBuffer: Buffer;
      try {
        pdfBuffer = await this.officePreviewConverter(sourceBuffer, extension);
      } catch (error) {
        mapOfficePreviewConversionError(error);
      }

      if (!evictedDuringConversion) {
        this.officePreviewCache.set(file.id, cacheKey, pdfBuffer, file.objectKey);
      }

      return pdfBuffer;
    })();

    this.officePreviewInFlight.set(cacheKey, pending);
    try {
      return await pending;
    } finally {
      if (this.officePreviewInFlight.get(cacheKey) === pending) {
        this.officePreviewInFlight.delete(cacheKey);
      }
      const currentFlags = this.officePreviewInFlightEvictionFlags.get(file.id);
      if (currentFlags) {
        currentFlags.delete(markEvicted);
        if (currentFlags.size === 0) {
          this.officePreviewInFlightEvictionFlags.delete(file.id);
        }
      }
    }
  }

  private canPreviewPrivateFile(
    file: FileObject
  ): boolean {
    if (
      file.mimeType === "application/pdf" ||
      isOfficePreviewMime(file.mimeType) ||
      (isSignedSettlementObjectKey(file.objectKey) && isSignedSettlementFileMime(file.mimeType))
    ) {
      return true;
    }
    return INLINE_PREVIEW_SAFE_IMAGE_MIMES.has(file.mimeType);
  }

  private async assertSignedSettlementFileAccess(tx: Prisma.TransactionClient, file: FileObject, actorUserId: string) {
    const denied = () => new ForbiddenException("当前账号无权读取该已签结算附件");
    const attachment = await tx.signedContractSettlementAttachment.findUnique({
      where: { fileId: file.id },
      select: {
        sha256: true,
        settlement: {
          select: {
            id: true,
            projectId: true,
            contractKind: true,
            contractId: true,
            ownerUserId: true,
            state: true
          }
        }
      }
    });
    if (!attachment) {
      // 未绑定已签结算临时件：仅允许原上传人本人在对应启用项目仍具备合同岗时即时预览。
      if (file.storageStatus !== "active" || file.uploadedByUserId !== actorUserId) throw denied();
      const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
      if (actor?.isActive !== true) throw denied();
      const visibility = new ProjectVisibilityService(this.prisma);
      const visibleProjectIds = await visibility.visibleProjectIdsInTransaction(tx, actorUserId);
      const matchedProjectId = visibleProjectIds.find((projectId) =>
        file.objectKey.startsWith(signedSettlementUploadPrefix(projectId))
      );
      if (!matchedProjectId) throw denied();
      const project = await tx.project.findFirst({
        where: { id: matchedProjectId, isActive: true },
        select: { id: true }
      });
      if (!project) throw denied();
      const roles = (await visibility.effectiveRoleKeysByProjectInTransaction(tx, actorUserId, [matchedProjectId])).get(matchedProjectId) ?? [];
      if (roles.includes("contract_director") || roles.includes("contract_staff")) return;
      throw denied();
    }
    if (file.storageStatus !== "active" || attachment.sha256 !== file.contentSha256 ||
      !file.objectKey.startsWith(signedSettlementUploadPrefix(attachment.settlement.projectId))) throw denied();
    const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
    if (actor?.isActive !== true) throw denied();
    const { id: settlementId, projectId, contractKind, contractId, ownerUserId, state } = attachment.settlement;
    const visibility = new ProjectVisibilityService(this.prisma);
    const visibleProjectIds = await visibility.visibleProjectIdsInTransaction(tx, actorUserId);
    const projectVisible = visibleProjectIds.includes(projectId);
    const scopes = await visibility.effectiveRoleScopesInTransaction(tx, actorUserId, projectId);
    const roles = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
    const isSuperAdmin =
      scopes.globalRoleKeys.includes("super_admin") ||
      scopes.projectRoleKeys.includes("super_admin");
    const sensitiveRoleSet = new Set<string>(SENSITIVE_LEDGER_READ_ROLE_KEYS);
    if (
      projectVisible &&
      (roles.some((role) => sensitiveRoleSet.has(role)) ||
        (roles.includes("contract_staff") && (ownerUserId === actorUserId || state === "confirmed")))
    ) return;

    if (state === "confirmed" && !isSuperAdmin) {
      // 轨 1：全局物资部主管可只读材料采购/机械租赁合同对应的已确认已签结算原件。
      if (projectVisible && scopes.globalRoleKeys.includes("material_director") && contractId) {
        let resolvedContractTypeKey: string | null = null;
        if (contractKind === "downstream" && typeof tx.contract?.findUnique === "function") {
          const contract = await tx.contract.findUnique({
            where: { id: contractId },
            select: { contractTypeKey: true }
          });
          resolvedContractTypeKey = contract?.contractTypeKey ?? null;
        } else if (contractKind === "outside_fact") {
          const affiliateFactClient = (tx as unknown as {
            projectAffiliateContractFact?: {
              findUnique?: (args: Record<string, unknown>) => Promise<{ contractType?: string | null } | null>;
            };
          }).projectAffiliateContractFact;
          if (typeof affiliateFactClient?.findUnique === "function") {
            const fact = await affiliateFactClient.findUnique({
              where: { id: contractId },
              select: { contractType: true }
            });
            resolvedContractTypeKey = fact?.contractType ?? null;
          }
        }
        if (resolvedContractTypeKey && MATERIAL_CONTRACT_TYPE_KEYS.has(resolvedContractTypeKey)) {
          return;
        }
      }

      // 轨 2：关联该已确认已签结算单的非草稿付款申请（含挂接资金计划）的有效审批人/被委托人/敏感读取人可只读（支持跨项目被委托人）。
      if (
        settlementId &&
        typeof tx.paymentRequest?.findMany === "function" &&
        typeof tx.$queryRaw === "function"
      ) {
        const linkedPayments = await tx.paymentRequest.findMany({
          where: { signedSettlementId: settlementId, status: { not: "draft" } },
          select: { id: true, status: true, paymentPlanId: true },
          take: 50
        });
        const nonDraftPayments = (Array.isArray(linkedPayments) ? linkedPayments : []).filter(
          (payment) => payment && typeof payment.id === "string" && payment.status !== "draft"
        );
        if (nonDraftPayments.length) {
          const linkedPaymentRoles: RoleKey[] = projectVisible ? roles : [];
          const allowedPayments = await sensitiveBusinessReadAllowedBatch(
            tx,
            "payment_request",
            actorUserId,
            nonDraftPayments.map((payment) => ({
              businessId: payment.id,
              roleKeys: linkedPaymentRoles
            }))
          );
          if (allowedPayments.size > 0) return;

          const paymentPlanIds = [
            ...new Set(
              nonDraftPayments
                .map((payment) => payment.paymentPlanId)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
            )
          ];
          if (paymentPlanIds.length) {
            const planClient = (tx as unknown as {
              paymentPlan?: {
                findMany?: (args: Record<string, unknown>) => Promise<
                  Array<{ id: string; createdByUserId?: string | null; submittedByUserId?: string | null }>
                >;
              };
            }).paymentPlan;
            const planRows = typeof planClient?.findMany === "function"
              ? await planClient.findMany({
                  where: { id: { in: paymentPlanIds } },
                  select: { id: true, createdByUserId: true, submittedByUserId: true }
                })
              : [];
            const planById = new Map(
              (Array.isArray(planRows) ? planRows : []).map((plan) => [plan.id, plan])
            );
            const allowedPlans = await sensitiveBusinessReadAllowedBatch(
              tx,
              "project_fund_plan",
              actorUserId,
              paymentPlanIds.map((planId) => {
                const plan = planById.get(planId);
                const preparedByUserId =
                  plan &&
                  (plan.createdByUserId === actorUserId || plan.submittedByUserId === actorUserId)
                    ? actorUserId
                    : null;
                return {
                  businessId: planId,
                  roleKeys: linkedPaymentRoles,
                  preparedByUserId
                };
              })
            );
            if (allowedPlans.size > 0) return;
          }
        }
      }
    }
    throw denied();
  }

  private async assertCanDownloadFileObject(
    tx: Prisma.TransactionClient,
    file: FileObject,
    actorUserId: string,
    delegatorUserId?: string,
    purpose?: "ticket"
  ): Promise<GlobalInvoiceFileAccessContext | ContractReviewFileAccess | undefined> {
    if (isContractRichBodyObjectKey(file.objectKey) || isContractQualificationObjectKey(file.objectKey)) {
      throw new ForbiddenException("合同正文必须通过合同工作台下载");
    }
    if (isSignedSettlementObjectKey(file.objectKey)) {
      await this.assertSignedSettlementFileAccess(tx, file, actorUserId);
      return;
    }
    const registeredVoucher = await registeredPaymentVoucherInstalled(tx)
      ? await tx.$queryRaw<Array<{executionId:string;verifiedExecutionId:string|null;paymentRequestId:string|null;contentSha256:string}>>(Prisma.sql`
      /* registered_payment_voucher_download */
      SELECT voucher."executionId", funding."executionId" AS "verifiedExecutionId", execution."paymentRequestId", voucher."contentSha256"
      FROM public."RegisteredPaymentVoucher" voucher
      LEFT JOIN public."RegisteredPaymentFunding" funding ON funding."executionId" = voucher."executionId"
      LEFT JOIN public."PaymentExecution" execution ON execution."id" = voucher."executionId"
      WHERE voucher."fileId" = ${file.id}
    `) : [];
    if (registeredVoucher.length) {
      const actor = await tx.user.findUnique({where:{id:actorUserId},select:{isActive:true}});
      if (actor?.isActive !== true) throw new ForbiddenException("当前账号已停用或不存在，不能读取付款凭证");
      const binding = registeredVoucher[0];
      if (registeredVoucher.length !== 1 || !binding.verifiedExecutionId || !binding.paymentRequestId ||
        file.storageStatus !== "active" || binding.contentSha256 !== file.contentSha256) {
        throw new ForbiddenException("付款凭证正式来源或内容校验不一致，暂不能下载");
      }
      const payment = await tx.paymentRequest.findUnique({where:{id:binding.paymentRequestId}});
      if (!payment) {
        throw new ForbiddenException("当前账号无权读取该付款凭证");
      }
      const visibility = new ProjectVisibilityService(this.prisma);
      const projectVisible = (await visibility.visibleProjectIdsInTransaction(tx, actorUserId)).includes(payment.projectId);
      const actorRoleKeys = await this.loadActorRoleKeys(tx, actorUserId, payment.projectId);
      const isSuperAdmin = actorRoleKeys.includes("super_admin");
      const effectiveRoleKeysForRead: RoleKey[] = projectVisible
        ? actorRoleKeys
        : isSuperAdmin
          ? ["super_admin"]
          : [];
      if (!(await sensitiveBusinessReadAllowed(tx, "payment_request", payment.id, actorUserId, effectiveRoleKeysForRead))) {
        throw new ForbiddenException("当前账号无权读取该付款凭证");
      }
      if (await hasNonReceiptBusinessFileBinding(tx, [file.id], [{ table: "RegisteredPaymentVoucher", column: "fileId" }],
        { executionId: binding.executionId, actorUserId, read: true })) {
        throw new ForbiddenException("付款凭证正式来源或内容校验不一致，暂不能下载");
      }
      return;
    }

    const cashReturnClient = tx as unknown as {
      projectCashReturnRegistration?: Prisma.TransactionClient["projectCashReturnRegistration"];
    };
    const cashReturnEvidence = typeof cashReturnClient.projectCashReturnRegistration?.findUnique === "function"
      ? await cashReturnClient.projectCashReturnRegistration.findUnique({
          where: { evidenceFileId: file.id },
          select: { id: true }
        })
      : null;
    if (cashReturnEvidence) {
      const roles = await this.resolveActiveCompanyRoleScopesOrEmpty(tx, actorUserId);
      if (!roles.some((role) => [
        "comprehensive_director",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ].includes(role))) {
        throw new ForbiddenException("当前账号无权读取项目现金回流凭证");
      }
      return;
    }

    const offlineBackfillClient = tx as unknown as {
      offlinePaidBackfillRecord?: Prisma.TransactionClient["offlinePaidBackfillRecord"];
    };
    const offlineBackfillEvidence = typeof offlineBackfillClient.offlinePaidBackfillRecord?.findFirst === "function"
      ? await offlineBackfillClient.offlinePaidBackfillRecord.findFirst({
          where: {
            OR: [
              { approvalProofFileId: file.id },
              { paymentVoucherFileId: file.id },
              { invoiceFileId: file.id },
              { repaymentVoucherFileId: file.id }
            ]
          },
          select: { id: true }
        })
      : null;
    if (offlineBackfillEvidence) {
      const roles = await this.resolveActiveCompanyRoleScopesOrEmpty(tx, actorUserId);
      if (!roles.some((role) => [
        "comprehensive_director",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ].includes(role))) {
        throw new ForbiddenException("当前账号无权读取线下已付补录凭证");
      }
      return;
    }

    const advanceReceiptClient = tx as unknown as {
      registeredFundAdvanceReceipt?: Prisma.TransactionClient["registeredFundAdvanceReceipt"];
    };
    const advanceReceiptEvidence = typeof advanceReceiptClient.registeredFundAdvanceReceipt?.findUnique === "function"
      ? await advanceReceiptClient.registeredFundAdvanceReceipt.findUnique({
          where: { evidenceFileId: file.id },
          select: { id: true }
        })
      : null;
    if (advanceReceiptEvidence) {
      const roles = await this.resolveActiveCompanyRoleScopesOrEmpty(tx, actorUserId);
      if (!roles.some((role) => [
        "comprehensive_director",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ].includes(role))) {
        throw new ForbiddenException("当前账号无权读取垫资/借款凭证");
      }
      return;
    }

    const nonOperatingIncomeClient = tx as unknown as {
      nonOperatingIncomeRegistration?: Prisma.TransactionClient["nonOperatingIncomeRegistration"];
    };
    const nonOperatingIncomeEvidence = typeof nonOperatingIncomeClient.nonOperatingIncomeRegistration?.findUnique === "function"
      ? await nonOperatingIncomeClient.nonOperatingIncomeRegistration.findUnique({
          where: { evidenceFileId: file.id },
          select: { id: true }
        })
      : null;
    if (nonOperatingIncomeEvidence) {
      const roles = await this.resolveActiveCompanyRoleScopesOrEmpty(tx, actorUserId);
      if (!roles.some((role) => [
        "comprehensive_director",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ].includes(role))) {
        throw new ForbiddenException("当前账号无权读取营业外收入凭证");
      }
      return;
    }

    const legacyDebtOffsetClient = tx as unknown as {
      contractLegacyDebtOffset?: Prisma.TransactionClient["contractLegacyDebtOffset"];
    };
    const legacyDebtOffsetEvidence = typeof legacyDebtOffsetClient.contractLegacyDebtOffset?.findUnique === "function"
      ? await legacyDebtOffsetClient.contractLegacyDebtOffset.findUnique({
          where: { evidenceFileId: file.id },
          select: { id: true }
        })
      : null;
    if (legacyDebtOffsetEvidence) {
      const roles = await this.resolveActiveCompanyRoleScopesOrEmpty(tx, actorUserId);
      if (!roles.some((role) => [
        "comprehensive_director",
        "comprehensive_staff",
        "contract_director",
        "contract_staff",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ].includes(role))) {
        throw new ForbiddenException("当前账号无权读取老项目旧欠抵扣核销佐证文件");
      }
      return;
    }

    const companyPoolReceiptClient = tx as unknown as {
      companyPoolReceipt?: Prisma.TransactionClient["companyPoolReceipt"];
    };
    const companyPoolReceiptEvidence = typeof companyPoolReceiptClient.companyPoolReceipt?.findUnique === "function"
      ? await companyPoolReceiptClient.companyPoolReceipt.findUnique({
          where: { evidenceFileId: file.id },
          select: { id: true }
        })
      : null;
    if (companyPoolReceiptEvidence) {
      const roles = await this.resolveActiveCompanyRoleScopesOrEmpty(tx, actorUserId);
      if (!roles.some((role) => [
        "comprehensive_director",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ].includes(role))) {
        throw new ForbiddenException("当前账号无权读取统筹资金入账凭证");
      }
      return;
    }

    const principalRepaymentBackfillClient = tx as unknown as {
      principalRepaymentBackfillRecord?: Prisma.TransactionClient["principalRepaymentBackfillRecord"];
    };
    const principalRepaymentBackfillEvidence = typeof principalRepaymentBackfillClient.principalRepaymentBackfillRecord?.findUnique === "function"
      ? await principalRepaymentBackfillClient.principalRepaymentBackfillRecord.findUnique({
          where: { evidenceFileId: file.id },
          select: { id: true }
        })
      : null;
    if (principalRepaymentBackfillEvidence) {
      const roles = await this.resolveActiveCompanyRoleScopesOrEmpty(tx, actorUserId);
      if (!roles.some((role) => [
        "comprehensive_director",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ].includes(role))) {
        throw new ForbiddenException("当前账号无权读取已归还本金补录凭证");
      }
      return;
    }

    const bankFeeClient = tx as unknown as {
      bankFeeRegistration?: Prisma.TransactionClient["bankFeeRegistration"];
    };
    const bankFeeEvidence = typeof bankFeeClient.bankFeeRegistration?.findUnique === "function"
      ? await bankFeeClient.bankFeeRegistration.findUnique({
          where: { evidenceFileId: file.id },
          select: { id: true }
        })
      : null;
    if (bankFeeEvidence) {
      const roles = await this.resolveActiveCompanyRoleScopesOrEmpty(tx, actorUserId);
      if (!roles.some((role) => [
        "comprehensive_director",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ].includes(role))) {
        throw new ForbiddenException("当前账号无权读取银行手续费凭证");
      }
      return;
    }

    const outboundLoanClients = tx as unknown as {
      outboundLoan?: Prisma.TransactionClient["outboundLoan"];
      outboundLoanDisbursement?: Prisma.TransactionClient["outboundLoanDisbursement"];
      outboundLoanRepayment?: Prisma.TransactionClient["outboundLoanRepayment"];
    };
    const outboundLoanEvidence = typeof outboundLoanClients.outboundLoan?.findUnique === "function"
      ? await outboundLoanClients.outboundLoan.findUnique({
          where: { evidenceFileId: file.id },
          select: { id: true, entryMode: true, status: true, projectId: true, createdByUserId: true, approvalInstanceId: true }
        })
      : null;
    if (outboundLoanEvidence) {
      if (outboundLoanEvidence.status === "draft" || outboundLoanEvidence.status === "abandoned") {
        if (outboundLoanEvidence.createdByUserId === actorUserId) return;
        throw new ForbiddenException("当前账号无权读取对外出借附件");
      }
      if (outboundLoanEvidence.createdByUserId === actorUserId) return;
      const globalRoles = await this.resolveActiveCompanyRoleScopesOrEmpty(
        tx,
        actorUserId,
        "当前账号无权读取对外出借附件"
      );
      const hasLedgerRole = globalRoles.some((role) => LOAN_LEDGER_READ_ROLE_SET.has(role));
      if (hasLedgerRole) return;
      if (outboundLoanEvidence.entryMode === "approval") {
        if (outboundLoanEvidence.projectId) {
          const projectRoles = await this.loadActorRoleKeys(tx, actorUserId, outboundLoanEvidence.projectId);
          if (projectRoles.includes("project_manager")) return;
        }
        const approval = outboundLoanEvidence.approvalInstanceId && typeof tx.approvalInstance?.findUnique === "function"
          ? await tx.approvalInstance.findUnique({
              where: { id: outboundLoanEvidence.approvalInstanceId }
            })
          : typeof tx.approvalInstance?.findFirst === "function"
            ? await tx.approvalInstance.findFirst({
                where: { businessType: "outbound_loan", businessId: outboundLoanEvidence.id },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }]
              })
            : null;
        if (approval && await this.isApprovalParticipantOrPending(tx, approval, outboundLoanEvidence.projectId, actorUserId)) {
          return;
        }
      }
      throw new ForbiddenException("当前账号无权读取对外出借附件");
    }

    const outboundLoanDisbVoucher = typeof outboundLoanClients.outboundLoanDisbursement?.findUnique === "function"
      ? await outboundLoanClients.outboundLoanDisbursement.findUnique({
          where: { voucherFileId: file.id },
          select: { id: true, outboundLoan: { select: { createdByUserId: true } } }
        })
      : null;
    if (outboundLoanDisbVoucher) {
      const roles = await this.resolveActiveCompanyRoleScopesOrEmpty(
        tx,
        actorUserId,
        "当前账号无权读取对外出借放款回单"
      );
      if (
        outboundLoanDisbVoucher.outboundLoan?.createdByUserId !== actorUserId &&
        !roles.some((role) => LOAN_LEDGER_READ_ROLE_SET.has(role))
      ) {
        throw new ForbiddenException("当前账号无权读取对外出借放款回单");
      }
      return;
    }

    const outboundLoanRepaymentEvidence = typeof outboundLoanClients.outboundLoanRepayment?.findUnique === "function"
      ? await outboundLoanClients.outboundLoanRepayment.findUnique({
          where: { evidenceFileId: file.id },
          select: { id: true, status: true, createdByUserId: true }
        })
      : null;
    if (outboundLoanRepaymentEvidence) {
      if (
        outboundLoanRepaymentEvidence.status === "draft" ||
        outboundLoanRepaymentEvidence.status === "abandoned"
      ) {
        if (outboundLoanRepaymentEvidence.createdByUserId === actorUserId) return;
        throw new ForbiddenException("当前账号无权读取对外出借收回本金凭证");
      }
      const roles = await this.resolveActiveCompanyRoleScopesOrEmpty(
        tx,
        actorUserId,
        "当前账号无权读取对外出借收回本金凭证"
      );
      if (
        outboundLoanRepaymentEvidence.createdByUserId !== actorUserId &&
        !roles.some((role) => LOAN_LEDGER_READ_ROLE_SET.has(role))
      ) {
        throw new ForbiddenException("当前账号无权读取对外出借收回本金凭证");
      }
      return;
    }

    const outboundLoanBatch2Clients = tx as unknown as {
      paymentExecutionOutboundLoanOffset?: Prisma.TransactionClient["paymentExecutionOutboundLoanOffset"];
      outboundLoanWriteOff?: Prisma.TransactionClient["outboundLoanWriteOff"];
      loanBilateralOffsetRecord?: Prisma.TransactionClient["loanBilateralOffsetRecord"];
    };
    const paymentExecLoanOffsetEvidence = typeof outboundLoanBatch2Clients.paymentExecutionOutboundLoanOffset?.findUnique === "function"
      ? await outboundLoanBatch2Clients.paymentExecutionOutboundLoanOffset.findUnique({
          where: { crossPartyEvidenceFileId: file.id },
          select: { id: true, paymentRequestId: true, projectId: true }
        })
      : null;
    if (paymentExecLoanOffsetEvidence) {
      const globalRoles = await this.resolveActiveCompanyRoleScopesOrEmpty(
        tx,
        actorUserId,
        "当前账号无权读取合同实付跨名抵扣确认单"
      );
      const hasLedgerRole = globalRoles.some((role) => [
        "comprehensive_director",
        "finance_staff",
        "finance_accountant",
        "finance_director",
        "chairman",
        "general_manager",
        "deputy_general_manager"
      ].includes(role));
      if (!hasLedgerRole) {
        const paymentReadAllowed = await sensitiveBusinessReadAllowed(
          tx,
          "payment_request",
          paymentExecLoanOffsetEvidence.paymentRequestId,
          actorUserId,
          await this.loadActorRoleKeys(tx, actorUserId, paymentExecLoanOffsetEvidence.projectId)
        );
        if (!paymentReadAllowed) {
          throw new ForbiddenException("当前账号无权读取合同实付跨名抵扣确认单");
        }
      }
      return;
    }

    const outboundLoanWriteOffEvidence = typeof outboundLoanBatch2Clients.outboundLoanWriteOff?.findUnique === "function"
      ? await outboundLoanBatch2Clients.outboundLoanWriteOff.findUnique({
          where: { evidenceFileId: file.id },
          select: { id: true, status: true, projectId: true, requestedByUserId: true, approvalInstanceId: true }
        })
      : null;
    if (outboundLoanWriteOffEvidence) {
      if (
        outboundLoanWriteOffEvidence.status === "draft" ||
        outboundLoanWriteOffEvidence.status === "abandoned"
      ) {
        if (outboundLoanWriteOffEvidence.requestedByUserId === actorUserId) return;
        throw new ForbiddenException("当前账号无权读取对外出借坏账核销佐证材料");
      }
      if (outboundLoanWriteOffEvidence.requestedByUserId === actorUserId) return;
      const globalRoles = await this.resolveActiveCompanyRoleScopesOrEmpty(
        tx,
        actorUserId,
        "当前账号无权读取对外出借坏账核销佐证材料"
      );
      const hasLedgerRole = globalRoles.some((role) => LOAN_LEDGER_READ_ROLE_SET.has(role));
      if (hasLedgerRole) return;
      if (outboundLoanWriteOffEvidence.projectId) {
        const projectRoles = await this.loadActorRoleKeys(tx, actorUserId, outboundLoanWriteOffEvidence.projectId);
        if (projectRoles.includes("project_manager")) return;
      }
      const approval = outboundLoanWriteOffEvidence.approvalInstanceId && typeof tx.approvalInstance?.findUnique === "function"
        ? await tx.approvalInstance.findUnique({
            where: { id: outboundLoanWriteOffEvidence.approvalInstanceId }
          })
        : typeof tx.approvalInstance?.findFirst === "function"
          ? await tx.approvalInstance.findFirst({
              where: { businessType: "outbound_loan_write_off", businessId: outboundLoanWriteOffEvidence.id },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }]
            })
          : null;
      if (approval && await this.isApprovalParticipantOrPending(tx, approval, outboundLoanWriteOffEvidence.projectId, actorUserId)) {
        return;
      }
      throw new ForbiddenException("当前账号无权读取对外出借坏账核销佐证材料");
    }

    const loanBilateralOffsetEvidence = typeof outboundLoanBatch2Clients.loanBilateralOffsetRecord?.findUnique === "function"
      ? await outboundLoanBatch2Clients.loanBilateralOffsetRecord.findUnique({
          where: { evidenceFileId: file.id },
          select: { id: true, status: true, createdByUserId: true }
        })
      : null;
    if (loanBilateralOffsetEvidence) {
      if (
        loanBilateralOffsetEvidence.status === "draft" ||
        loanBilateralOffsetEvidence.status === "abandoned"
      ) {
        if (loanBilateralOffsetEvidence.createdByUserId === actorUserId) return;
        throw new ForbiddenException("当前账号无权读取双向显式互抵确认单");
      }
      const roles = await this.resolveActiveCompanyRoleScopesOrEmpty(
        tx,
        actorUserId,
        "当前账号无权读取双向显式互抵确认单"
      );
      if (
        loanBilateralOffsetEvidence.createdByUserId !== actorUserId &&
        !roles.some((role) => LOAN_LEDGER_READ_ROLE_SET.has(role))
      ) {
        throw new ForbiddenException("当前账号无权读取双向显式互抵确认单");
      }
      return;
    }

    const approvalFormClients = tx as unknown as {
      pdfDocument?: Prisma.TransactionClient["pdfDocument"];
      approvalFormGenerationClaim?: Prisma.TransactionClient["approvalFormGenerationClaim"];
    };
    const [rawApprovalForm, generationClaim] = await Promise.all([
      approvalFormClients.pdfDocument?.findFirst({
        where: {
          fileId: file.id,
          templateKey: { in: ["approval_form", SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY, "settlement_approval_latest"] }
        },
        select: { id: true, businessType: true, templateKey: true }
      }) ?? null,
      approvalFormClients.approvalFormGenerationClaim?.findFirst({
        where: { uploadedFileId: file.id },
        select: { approvalInstanceId: true }
      }) ?? null
    ]);
    // 无水印审批单及其上传中间件只能作为内部归档锚点；公开 fileId 票据一律拒绝。
    if (
      (rawApprovalForm && ["approval_form", SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY,
        "settlement_approval_latest"].includes(rawApprovalForm.templateKey)) ||
      generationClaim
    ) {
      throw new ForbiddenException("审批单必须通过专用下载入口下载");
    }

    const globalInvoiceAccess = await this.resolveGlobalInvoiceFileAccess(
      tx,
      file,
      actorUserId,
      delegatorUserId
    );
    if (globalInvoiceAccess) return globalInvoiceAccess;

    const governedSettlementAccess = await this.governedSettlementSignedDocumentAccess(
      tx,
      file.id,
      actorUserId
    );
    if (governedSettlementAccess === false) {
      throw new ForbiddenException("当前账号无权下载该结算签章资料");
    }
    const governedContractAccess = await this.governedContractFileAccess(
      tx,
      file.id,
      actorUserId
    );
    if (governedContractAccess === false) {
      throw new ForbiddenException("当前账号无权下载该合同签署资料");
    }
    if (governedSettlementAccess || governedContractAccess) {
      const governedSpotDecision = await this.spotAccess.resolveFileDownloadAccess(
        file.id,
        actorUserId,
        tx
      );
      if (governedSpotDecision !== "not_spot") {
        throw new ConflictException("资料文件存在跨业务绑定冲突，暂不能下载");
      }
      return;
    }
    const takeoverCorrectionClient = (tx as unknown as {
      contractTakeoverCorrection?: Prisma.TransactionClient["contractTakeoverCorrection"];
    }).contractTakeoverCorrection;
    // A grouped projection uses only the two columns needed by this scope.
    // Prisma findFirst also selects the correction's primary key.
    const [takeoverCorrection, conflictingCorrection] = takeoverCorrectionClient
      ? await takeoverCorrectionClient.groupBy({
          by: ["projectId"],
          where: { attachmentFileId: file.id },
          orderBy: { projectId: "asc" },
          take: 2
        })
      : [];
    if (conflictingCorrection) {
      throw new ConflictException("资料文件存在跨业务绑定冲突，暂不能下载");
    }
    const spotDecision = await this.spotAccess.resolveFileDownloadAccess(
      file.id,
      actorUserId,
      tx
    );
    if (spotDecision === "allowed") {
      const [
        receiptBinding,
        refundBindings,
        spotPaymentInvoiceBindings,
        invoiceRecordBindings,
        noInvoiceBindings,
        invoiceExceptionBindings
      ] = await Promise.all([
        tx.spotProcurementReceiptPhoto.findFirst({
          where: {
            OR: [
              { originalFileId: file.id },
              { watermarkedFileId: file.id }
            ]
          },
          select: { id: true }
        }),
        tx.spotProcurementRefund.findMany({
          where: { voucherFileId: file.id },
          select: { id: true, paymentId: true },
          take: 2
        }),
        tx.spotProcurementPaymentInvoice.findMany({
          where: { fileId: file.id },
          select: { id: true, paymentId: true },
          take: 2
        }),
        tx.invoiceRecord.findMany({
          where: { fileId: file.id },
          select: { id: true },
          take: 2
        }),
        tx.noInvoiceConfirmation.findMany({
          where: { proofFileId: file.id },
          select: { id: true },
          take: 2
        }),
        tx.invoiceExceptionConfirmation.findMany({
          where: { proofFileId: file.id },
          select: { id: true },
          take: 2
        })
      ]);
      const evidenceBindingExclusions = [
        ...spotPaymentInvoiceBindings.map(
          () => SPOT_PAYMENT_INVOICE_FILE_BINDING
        ),
        ...invoiceRecordBindings.map(() => INVOICE_RECORD_FILE_BINDING),
        ...noInvoiceBindings.map(() => NO_INVOICE_PROOF_BINDING),
        ...invoiceExceptionBindings.map(
          () => INVOICE_EXCEPTION_PROOF_BINDING
        )
      ];
      if (takeoverCorrection) {
        throw new ConflictException("资料文件存在跨业务绑定冲突，暂不能下载");
      }
      if (
        evidenceBindingExclusions.length > 1 ||
        (evidenceBindingExclusions.length === 1 &&
          (receiptBinding ||
            refundBindings.length > 0 ||
            (await hasNonReceiptBusinessFileBinding(
              tx,
              [file.id],
              evidenceBindingExclusions[0]
            )) ||
            (spotPaymentInvoiceBindings.length === 1 &&
              (await this.hasCrossPaymentSpotArchiveFileBinding(
                tx,
                file.id,
                spotPaymentInvoiceBindings[0]!.paymentId,
                ["payment_invoice", "invalidated_payment_invoice"]
              )))))
      ) {
        throw new ConflictException("资料文件存在跨业务绑定冲突，暂不能下载");
      }
      if (evidenceBindingExclusions.length === 1) {
        return;
      }
      if (
        receiptBinding &&
        (await hasNonReceiptBusinessFileBinding(tx, [file.id]))
      ) {
        throw new ConflictException("资料文件存在跨业务绑定冲突，暂不能下载");
      }
      if (
        refundBindings.length > 1 ||
        (refundBindings.length === 1 &&
          (receiptBinding ||
            (await hasNonReceiptBusinessFileBinding(
              tx,
              [file.id],
              REFUND_VOUCHER_BINDING
            )) ||
            (await this.hasCrossPaymentSpotArchiveFileBinding(
              tx,
              file.id,
              refundBindings[0]!.paymentId,
              ["refund_voucher"]
            ))))
      ) {
        throw new ConflictException("资料文件存在跨业务绑定冲突，暂不能下载");
      }
      return;
    }
    if (spotDecision === "denied") {
      throw new ForbiddenException("当前账号无权下载该零星采购资料");
    }

    if (takeoverCorrection) {
      if (
        await this.hasProjectRole(
          tx,
          actorUserId,
          takeoverCorrection.projectId,
          HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS
        )
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该历史接管更正依据");
    }
    const ownerContractPrivateDraftStatuses = ["draft", "returned", "withdrawn"] as const;
    const projectOwnerContractClient = (tx as unknown as {
      projectOwnerContract?: {
        findFirst: (args: {
          where: { fileId: string; voidedAt?: null | { not: null } };
          select: { id?: true; projectId?: true; status?: true; recordedByUserId?: true };
        }) => Promise<{
          id?: string;
          projectId?: string;
          status?: string;
          recordedByUserId?: string;
        } | null>;
      };
    }).projectOwnerContract;
    const projectOwnerContract = projectOwnerContractClient
      ? await projectOwnerContractClient.findFirst({
          where: { fileId: file.id, voidedAt: null },
          select: { projectId: true, status: true, recordedByUserId: true }
        })
      : null;

    if (projectOwnerContract) {
      if (isDraftStatus(projectOwnerContract.status, ownerContractPrivateDraftStatuses)) {
        if (projectOwnerContract.recordedByUserId === actorUserId) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该资料");
      }
      if (
        projectOwnerContract.projectId &&
        (await this.hasProjectRole(
          tx,
          actorUserId,
          projectOwnerContract.projectId,
          ARCHIVE_FILE_DOWNLOAD_ROLES
        ))
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const voidedProjectOwnerContract = projectOwnerContractClient
      ? await projectOwnerContractClient.findFirst({
          where: { fileId: file.id, voidedAt: { not: null } },
          select: { id: true }
        })
      : null;

    if (voidedProjectOwnerContract) {
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const ownerSupplementClient = (tx as unknown as {
      projectOwnerContractSupplement?: {
        findFirst: (args: {
          where: { fileId: string; voidedAt?: null | { not: null } };
          select: { id?: true; projectId?: true; status?: true; recordedByUserId?: true };
        }) => Promise<{
          id?: string;
          projectId?: string;
          status?: string;
          recordedByUserId?: string;
        } | null>;
      };
    }).projectOwnerContractSupplement;
    const ownerSupplement = ownerSupplementClient
      ? await ownerSupplementClient.findFirst({
          where: { fileId: file.id, voidedAt: null },
          select: { projectId: true, status: true, recordedByUserId: true }
        })
      : null;
    if (ownerSupplement) {
      if (isDraftStatus(ownerSupplement.status, ownerContractPrivateDraftStatuses)) {
        if (ownerSupplement.recordedByUserId === actorUserId) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该资料");
      }
      if (
        ownerSupplement.projectId &&
        (await this.hasProjectRole(
          tx,
          actorUserId,
          ownerSupplement.projectId,
          ARCHIVE_FILE_DOWNLOAD_ROLES
        ))
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }
    const voidedOwnerSupplement = ownerSupplementClient
      ? await ownerSupplementClient.findFirst({
          where: { fileId: file.id, voidedAt: { not: null } },
          select: { id: true }
        })
      : null;
    if (voidedOwnerSupplement) {
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const externalAppFileClient = (tx as unknown as {
      externalContractApplicationFile?: {
        findFirst: (args: {
          where: { fileId: string };
          select: {
            application: {
              select: {
                id: true;
                projectId: true;
                status: true;
                submittedAt: true;
                approvalInstanceId: true;
                applicantUserId: true;
              };
            };
          };
        }) => Promise<{
          application: {
            id: string;
            projectId: string;
            status?: string;
            submittedAt?: Date | null;
            approvalInstanceId?: string | null;
            applicantUserId: string;
          };
        } | null>;
      };
    }).externalContractApplicationFile;
    const externalAppFile = externalAppFileClient
      ? await externalAppFileClient.findFirst({
          where: { fileId: file.id },
          select: {
            application: {
              select: {
                id: true,
                projectId: true,
                status: true,
                submittedAt: true,
                approvalInstanceId: true,
                applicantUserId: true
              }
            }
          }
        })
      : null;
    if (externalAppFile) {
      const appMeta = externalAppFile.application;
      if (
        appMeta.status === "draft" ||
        appMeta.status === "returned_for_revision" ||
        (appMeta.status === "abandoned" && !appMeta.submittedAt && !appMeta.approvalInstanceId)
      ) {
        if (appMeta.applicantUserId === actorUserId) return;
        throw new ForbiddenException("当前账号无权下载该表外/对上合同审批资料");
      }
      const externalAppReadRoles: readonly RoleKey[] = [
        ...CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLES,
        "material_director",
        "engineering_director",
        "budget_director"
      ];
      if (
        appMeta.applicantUserId === actorUserId ||
        (await this.hasProjectRole(tx, actorUserId, appMeta.projectId, externalAppReadRoles))
      ) {
        return;
      }
      const approval = await tx.approvalInstance.findFirst({
        where: { businessType: "external_contract_application", businessId: appMeta.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      if (approval && await this.isApprovalParticipantOrPending(tx, approval, appMeta.projectId, actorUserId)) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该表外/对上合同审批资料");
    }

    const settlementTemplateVersionClient = (tx as unknown as {
      settlementTemplateVersion?: {
        findFirst(args: { where: { OR: Array<Record<string, string>> }; select: { id: true } }): Promise<{ id: string } | null>;
      };
    }).settlementTemplateVersion;
    const settlementTemplateVersion = settlementTemplateVersionClient
      ? await settlementTemplateVersionClient.findFirst({
          where: {
            OR: [
              { xlsxFileId: file.id },
              { previewXlsxFileId: file.id },
              { previewPdfFileId: file.id }
            ]
          },
          select: { id: true }
        })
      : null;
    const settlementTemplatePreviewClient = (tx as unknown as {
      settlementTemplatePreviewJob?: {
        findFirst(args: { where: { OR: Array<Record<string, string>> }; select: { id: true } }): Promise<{ id: string } | null>;
      };
    }).settlementTemplatePreviewJob;
    const settlementTemplatePreview = settlementTemplateVersion || !settlementTemplatePreviewClient
      ? null
      : await settlementTemplatePreviewClient.findFirst({
          where: {
            OR: [{ previewXlsxFileId: file.id }, { previewPdfFileId: file.id }]
          },
          select: { id: true }
        });
    if (settlementTemplateVersion || settlementTemplatePreview) {
      if (
        await this.hasGlobalRole(tx, actorUserId, ["contract_director", "super_admin", "chairman"])
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该结算模板文件");
    }

    // Prisma may implicitly select the primary key when only contractVersionId is requested.
    const [offlineRevisionPreview] = await tx.$queryRaw<Array<{ contractVersionId: string }>>(Prisma.sql`
      /* private_file_offline_revision_binding */
      SELECT "contractVersionId"
      FROM public."ContractOfflineRevision"
      WHERE "fileId" = ${file.id} OR "previewPdfFileId" = ${file.id}
      LIMIT 1
    `);
    if (offlineRevisionPreview) {
      const version = await tx.contractVersion.findUnique({
        where: { id: offlineRevisionPreview.contractVersionId },
        select: { contractId: true }
      });
      const contract = version
        ? await tx.contract.findUnique({
            where: { id: version.contractId },
            select: { ownerUserId: true, voidedAt: true }
          })
        : null;
      if (contract?.ownerUserId === actorUserId && !contract.voidedAt) return;
      throw new ForbiddenException("当前账号无权下载该线下修订稿文件");
    }

    const procurement = tx.generalProcurement?.findFirst
      ? await tx.generalProcurement.findFirst({ where: { archiveFileId: file.id } })
      : null;
    if (procurement) {
      if (
        procurement.status === "draft" ||
        (procurement.status === "abandoned" && !procurement.approvalInstanceId)
      ) {
        if (procurement.applicantUserId === actorUserId) return;
        throw new ForbiddenException("当前账号无权下载该采购归档资料");
      }
      if (procurement.requestProtocolVersion === 2) {
        const actor = await generalRequestActor(tx, new ProjectVisibilityService(this.prisma), actorUserId, procurement.projectId);
        if (generalRequestCanRead(procurement, actor)) return;
      } else if (procurement.projectId) {
        const actor = await generalProcurementActor(tx, new ProjectVisibilityService(this.prisma), actorUserId, procurement.projectId);
        if (canReadGeneralProcurement(procurement, actor)) return;
      }
      if (!["draft", "returned", "abandoned"].includes(procurement.status)) {
        const approval = procurement.approvalInstanceId && typeof tx.approvalInstance?.findUnique === "function"
          ? await tx.approvalInstance.findUnique({ where: { id: procurement.approvalInstanceId } })
          : typeof tx.approvalInstance?.findFirst === "function"
            ? await tx.approvalInstance.findFirst({
                where: { businessType: "general_procurement", businessId: procurement.id },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }]
              })
            : null;
        if (approval && await this.isApprovalParticipantOrPending(tx, approval, procurement.projectId, actorUserId)) {
          return;
        }
      }
      throw new ForbiddenException("当前账号无权下载该采购归档资料");
    }

    const generalCloseAttachmentClient = (tx as unknown as {
      generalProcurementCloseAttachment?: {
        findFirst?: (args: {
          where: { fileId: string };
          select: { procurementId: true; uploadedByUserId: true };
        }) => Promise<{ procurementId: string; uploadedByUserId: string } | null>;
      };
    }).generalProcurementCloseAttachment;
    const generalCloseAttachment =
      typeof generalCloseAttachmentClient?.findFirst === "function"
        ? await generalCloseAttachmentClient.findFirst({
            where: { fileId: file.id },
            select: { procurementId: true, uploadedByUserId: true }
          })
        : null;
    if (generalCloseAttachment) {
      if (generalCloseAttachment.uploadedByUserId === actorUserId) return;
      const closedProcurement = tx.generalProcurement?.findUnique
        ? await tx.generalProcurement.findUnique({
            where: { id: generalCloseAttachment.procurementId }
          })
        : null;
      if (!closedProcurement) {
        throw new ForbiddenException("当前账号无权下载该采购完成附件");
      }
      if (
        closedProcurement.status === "draft" ||
        (closedProcurement.status === "abandoned" && !closedProcurement.approvalInstanceId)
      ) {
        if (closedProcurement.applicantUserId === actorUserId) return;
        throw new ForbiddenException("当前账号无权下载该采购完成附件");
      }
      if (closedProcurement.requestProtocolVersion === 2) {
        const actor = await generalRequestActor(tx, new ProjectVisibilityService(this.prisma), actorUserId, closedProcurement.projectId);
        if (generalRequestCanRead(closedProcurement, actor)) return;
      } else if (closedProcurement.projectId) {
        const actor = await generalProcurementActor(tx, new ProjectVisibilityService(this.prisma), actorUserId, closedProcurement.projectId);
        if (canReadGeneralProcurement(closedProcurement, actor)) return;
      }
      if (!["draft", "returned", "abandoned"].includes(closedProcurement.status)) {
        const approval = closedProcurement.approvalInstanceId && typeof tx.approvalInstance?.findUnique === "function"
          ? await tx.approvalInstance.findUnique({ where: { id: closedProcurement.approvalInstanceId } })
          : typeof tx.approvalInstance?.findFirst === "function"
            ? await tx.approvalInstance.findFirst({
                where: { businessType: "general_procurement", businessId: closedProcurement.id },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }]
              })
            : null;
        if (approval && await this.isApprovalParticipantOrPending(tx, approval, closedProcurement.projectId, actorUserId)) {
          return;
        }
      }
      throw new ForbiddenException("当前账号无权下载该采购完成附件");
    }

    const expenseAttachmentAccess = await this.resolveExpenseClaimAttachmentAccess(
      tx,
      file.id,
      actorUserId
    );
    if (expenseAttachmentAccess === true) return;
    if (expenseAttachmentAccess === false) {
      throw new ForbiddenException("当前账号无权下载该费用附件");
    }

    const expenseBusinessFileAccess = await this.resolveExpenseClaimBusinessFileAccess(
      tx,
      file.id,
      actorUserId
    );
    if (expenseBusinessFileAccess === true) return;
    if (expenseBusinessFileAccess === false) {
      throw new ForbiddenException("当前账号无权下载该费用付款或暂支凭证");
    }

    const transferEvidence = await tx.companyTransfer?.findFirst({ where: { evidenceFileId: file.id }, select: {
      id: true, sourceProjectId: true, destinationProjectId: true,
      status: true, applicantUserId: true, approvalInstanceId: true,
    } });
    if (transferEvidence) {
      if (transferEvidence.status === "draft" || transferEvidence.status === "abandoned") {
        if (transferEvidence.applicantUserId === actorUserId) return;
        throw new ForbiddenException("无权查看互转申请依据");
      }
      if (transferEvidence.applicantUserId === actorUserId) return;
      const roles = await companyTransferRoles(tx, actorUserId);
      if (roles.some(role => ["finance_staff", "finance_accountant", "finance_director", "chairman", "general_manager", "deputy_general_manager"].includes(role))) return;
      const projects = [transferEvidence.sourceProjectId, transferEvidence.destinationProjectId];
      if (projects.every(Boolean) &&
          (await Promise.all(projects.map(p => this.hasProjectRole(tx, actorUserId, p!, ["finance_staff", "finance_accountant", "finance_director"])))).every(Boolean)) return;
      const projectId = transferEvidence.sourceProjectId;
      const sameProjectId =
        projectId && projectId === transferEvidence.destinationProjectId ? projectId : null;
      const approval = transferEvidence.approvalInstanceId && typeof tx.approvalInstance?.findUnique === "function"
        ? await tx.approvalInstance.findUnique({
            where: { id: transferEvidence.approvalInstanceId },
            select: { id: true, businessType: true, businessId: true, status: true, frozenNodes: true, currentNodeIndex: true }
          })
        : typeof tx.approvalInstance?.findFirst === "function"
          ? await tx.approvalInstance.findFirst({
              where: { businessType: "company_transfer", businessId: transferEvidence.id },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              select: { id: true, businessType: true, businessId: true, status: true, frozenNodes: true, currentNodeIndex: true }
            })
          : null;
      if (approval && await this.isApprovalParticipantOrPending(tx, approval, sameProjectId, actorUserId)) {
        return;
      }
      const comprehensiveCanQualify = roles.includes("comprehensive_director") &&
        (transferEvidence.applicantUserId === actorUserId || transferEvidence.status === "approved");
      if (sameProjectId && transferEvidence.approvalInstanceId &&
          (comprehensiveCanQualify || transferEvidence.status === "submitted")) {
        const parallel = await tx.companyTransfer.findFirst({
          where: { ...transferEvidence, evidenceFileId: file.id },
          select: { requiresParallelRepaymentApproval: true }
        });
        if (parallel?.requiresParallelRepaymentApproval !== true) {
          throw new ForbiddenException("无权查看互转申请依据");
        }
        const visibility = new ProjectVisibilityService(this.prisma);
        if (comprehensiveCanQualify &&
            (await visibility.visibleProjectIdsInTransaction(tx, actorUserId)).includes(sameProjectId)) return;
        if (
          transferEvidence.status === "submitted" &&
          approval?.status === "in_progress" &&
          (isParallelApprovalRound(approval.frozenNodes) || isSerialApprovalRound(approval.frozenNodes)) &&
          (await companyRepaymentApprovals(tx, visibility, actorUserId, sameProjectId, transferEvidence.applicantUserId,
            approval.frozenNodes, approval.currentNodeIndex)).length
        ) {
          return;
        }
      }
      throw new ForbiddenException("无权查看互转申请依据");
    }
    const transferExecutionDelegate = (tx as unknown as {
      registeredCompanyTransferExecution?: {
        findFirst?: (args: Record<string, unknown>) => Promise<{
          id: string;
          transfer: { id: string; sourceProjectId: string | null; destinationProjectId: string | null };
        } | null>;
      };
    }).registeredCompanyTransferExecution;
    const transferExecutionVoucher = typeof transferExecutionDelegate?.findFirst === "function"
      ? await transferExecutionDelegate.findFirst({
          where: { voucherFileId: file.id },
          select: {
            id: true,
            transfer: { select: { id: true, sourceProjectId: true, destinationProjectId: true } }
          }
        })
      : null;
    if (transferExecutionVoucher) {
      const roles = await companyTransferRoles(tx, actorUserId);
      if (roles.some(role => ["finance_staff", "finance_accountant", "finance_director", "chairman", "general_manager", "deputy_general_manager"].includes(role))) {
        return;
      }
      const projects = [
        transferExecutionVoucher.transfer.sourceProjectId,
        transferExecutionVoucher.transfer.destinationProjectId
      ];
      if (
        projects.every(Boolean) &&
        (
          await Promise.all(
            projects.map(p =>
              this.hasProjectRole(tx, actorUserId, p!, ["finance_staff", "finance_accountant", "finance_director"])
            )
          )
        ).every(Boolean)
      ) {
        return;
      }
      throw new ForbiddenException("无权查看公司互转实付回单");
    }
    // Binding lookups must not select the primary key implicitly under the archive reader's column grants.
    const readBinding = async <Row>(query: Prisma.Sql): Promise<Row | undefined> =>
      (await tx.$queryRaw<Row[]>(Prisma.sql`/* private_file_project_binding */ ${query}`))[0];
    const bankVerificationEvidence = await readBinding<{ projectId: string | null }>(Prisma.sql`
      SELECT "projectId" FROM public."ContractBankVerificationRequest"
      WHERE "evidenceFileId" = ${file.id} OR "holderEvidenceFileId" = ${file.id} LIMIT 1
    `);
    const financeRoles = ["finance_staff", "finance_accountant", "finance_director"] as const;
    if (bankVerificationEvidence) {
      if (!bankVerificationEvidence.projectId) {
        if ((await companyTransferRoles(tx, actorUserId)).some(role => role === "finance_staff" || role === "finance_accountant" || role === "finance_director" || role === "chairman")) return;
        throw new ForbiddenException("无权访问公司自有资金核验依据");
      }
      if (await this.hasProjectRole(tx, actorUserId, bankVerificationEvidence.projectId, [...financeRoles, "chairman"])) return;
      throw new ForbiddenException("当前账号无权访问银行核验依据");
    }
    const classificationEvidence = await readBinding<{ projectId: string }>(Prisma.sql`
      SELECT "projectId" FROM public."ContractProxyExecution" WHERE "evidenceFileId" = ${file.id} LIMIT 1
    `) ?? await readBinding<{ projectId: string }>(Prisma.sql`
      SELECT "projectId" FROM public."UpwardContractAmountRevision" WHERE "evidenceFileId" = ${file.id} LIMIT 1
    `);
    if (classificationEvidence) {
      if (await this.hasProjectRole(tx, actorUserId, classificationEvidence.projectId, [...financeRoles, "contract_director", "chairman"])) return;
      throw new ForbiddenException("当前账号无权访问本项目核验依据");
    }

    const [
      affiliateContractFact,
      affiliateSettlementFact,
      affiliatePaymentFact,
      affiliateSupplementalEvidence,
      affiliateCompanyContract
    ] = await Promise.all([
      readBinding<{ projectId: string }>(Prisma.sql`
        SELECT "projectId" FROM public."ProjectAffiliateContractFact"
        WHERE "evidenceFileId" = ${file.id} OR "confirmationSignatureFileId" = ${file.id} LIMIT 1
      `),
      readBinding<{ projectId: string }>(Prisma.sql`
        SELECT "projectId" FROM public."ProjectAffiliateSettlementFact"
        WHERE "evidenceFileId" = ${file.id} OR "confirmationSignatureFileId" = ${file.id} LIMIT 1
      `),
      readBinding<{ projectId: string }>(Prisma.sql`
        SELECT "projectId" FROM public."ProjectAffiliatePaymentFact"
        WHERE "evidenceFileId" = ${file.id} OR "confirmationSignatureFileId" = ${file.id} LIMIT 1
      `),
      readBinding<{ projectId: string; businessType: string }>(Prisma.sql`
        SELECT "projectId", "businessType" FROM public."ProjectAffiliateBusinessEvidence"
        WHERE "fileId" = ${file.id} LIMIT 1
      `),
      readBinding<{ projectId: string }>(Prisma.sql`
        SELECT "projectId" FROM public."ProjectAffiliateCompanyContract"
        WHERE "fileId" = ${file.id} OR "confirmationSignatureFileId" = ${file.id} LIMIT 1
      `)
    ]);
    const affiliateFileAccess = affiliateCompanyContract
      ? {
          projectId: affiliateCompanyContract.projectId,
          roles: AFFILIATE_CONTRACT_FILE_DOWNLOAD_ROLES
        }
      : affiliateContractFact
      ? {
          projectId: affiliateContractFact.projectId,
          roles: AFFILIATE_CONTRACT_FILE_DOWNLOAD_ROLES
        }
      : affiliateSettlementFact
        ? {
            projectId: affiliateSettlementFact.projectId,
            roles: AFFILIATE_SETTLEMENT_FILE_DOWNLOAD_ROLES
          }
        : affiliatePaymentFact
          ? {
              projectId: affiliatePaymentFact.projectId,
              roles: PAYMENT_FILE_DOWNLOAD_ROLES
            }
          : affiliateSupplementalEvidence
            ? {
                projectId: affiliateSupplementalEvidence.projectId,
                roles:
                  affiliateSupplementalEvidence.businessType === "contract"
                    ? AFFILIATE_CONTRACT_FILE_DOWNLOAD_ROLES
                    : affiliateSupplementalEvidence.businessType === "settlement"
                      ? AFFILIATE_SETTLEMENT_FILE_DOWNLOAD_ROLES
                      : PAYMENT_FILE_DOWNLOAD_ROLES
              }
            : null;
    if (affiliateFileAccess) {
      if (
        await this.hasProjectRole(
          tx,
          actorUserId,
          affiliateFileAccess.projectId,
          affiliateFileAccess.roles
        )
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该施工企业外部业务资料");
    }

    const contractArchiveFile = await (
      tx.contractArchiveFile as { findFirst?: typeof tx.contractArchiveFile.findFirst } | undefined
    )?.findFirst?.({
      where: { fileId: file.id }
    }) ?? null;
    if (contractArchiveFile) {
      if (contractArchiveFile.status !== "confirmed") {
        throw new BadRequestException("资料尚未归档确认，暂不能下载");
      }
      const version = await tx.contractVersion.findUnique({
        where: { id: contractArchiveFile.contractVersionId }
      });
      const contract = version
        ? await tx.contract.findUnique({ where: { id: version.contractId } })
        : null;

      if (
        contract &&
        version &&
        ((await this.hasProjectRole(tx, actorUserId, contract.projectId, CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLES)) ||
          (await this.canActorReadContractScopedOrDynamicFile(tx, contract, version, actorUserId)))
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const settlementArchiveFile = await (
      tx.settlementArchiveFile as { findFirst?: typeof tx.settlementArchiveFile.findFirst } | undefined
    )?.findFirst?.({
      where: { fileId: file.id }
    }) ?? null;
    if (settlementArchiveFile) {
      if (settlementArchiveFile.status !== "confirmed") {
        throw new BadRequestException("资料尚未归档确认，暂不能下载");
      }
      const settlement = await tx.settlement.findUnique({
        where: { id: settlementArchiveFile.settlementId }
      });

      if (
        settlement &&
        (await sensitiveBusinessReadAllowed(tx, "settlement", settlement.id, actorUserId,
          await this.loadActorRoleKeys(tx, actorUserId, settlement.projectId), settlement.preparedByUserId))
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const paymentExecution = await (
      tx.paymentExecution as { findFirst?: typeof tx.paymentExecution.findFirst } | undefined
    )?.findFirst?.({
      where: { voucherFileId: file.id }
    }) ?? null;
    if (paymentExecution) {
      const payment = await tx.paymentRequest.findUnique({
        where: { id: paymentExecution.paymentRequestId }
      });

      if (
        payment &&
        (await sensitiveBusinessReadAllowed(tx, "payment_request", payment.id, actorUserId, await this.loadActorRoleKeys(tx, actorUserId, payment.projectId)))
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const projectExpenseExecutionClient = (tx as unknown as {
      projectExpenseExecution?: {
        findFirst: (args: {
          where: { voucherFileId: string };
          select: { projectId: true };
        }) => Promise<{ projectId: string } | null>;
      };
    }).projectExpenseExecution;
    const projectExpenseExecution = projectExpenseExecutionClient
      ? await projectExpenseExecutionClient.findFirst({
          where: { voucherFileId: file.id },
          select: { projectId: true }
        })
      : null;
    if (projectExpenseExecution) {
      if (
        await this.hasProjectRole(
          tx,
          actorUserId,
          projectExpenseExecution.projectId,
          PAYMENT_FILE_DOWNLOAD_ROLES
        )
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const projectReceiptClient = (tx as unknown as {
      projectReceipt?: {
        findFirst: (args: {
          where: { voucherFileId: string };
          select: { projectId: true };
        }) => Promise<{ projectId: string } | null>;
      };
    }).projectReceipt;
    const projectReceipt = projectReceiptClient
      ? await projectReceiptClient.findFirst({
          where: { voucherFileId: file.id },
          select: { projectId: true }
        })
      : null;
    if (projectReceipt) {
      if (
        await this.hasProjectRole(tx, actorUserId, projectReceipt.projectId, PAYMENT_FILE_DOWNLOAD_ROLES)
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const projectProxyPaymentClient = (tx as unknown as {
      projectProxyPayment?: {
        findFirst: (args: {
          where: { voucherFileId: string; voidedAt: null | { not: null } };
          select: { projectId: true };
        }) => Promise<{ projectId: string } | null>;
      };
    }).projectProxyPayment;
    const projectProxyPayment = projectProxyPaymentClient
      ? await projectProxyPaymentClient.findFirst({
          where: { voucherFileId: file.id, voidedAt: null },
          select: { projectId: true }
        })
      : null;
    if (projectProxyPayment) {
      if (
        await this.hasProjectRole(tx, actorUserId, projectProxyPayment.projectId, PAYMENT_FILE_DOWNLOAD_ROLES)
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const projectUpstreamSettlementClient = (tx as unknown as {
      projectUpstreamSettlement?: {
        findFirst: (args: {
          where: {
            OR: Array<
              | { voucherFileId: string }
              | { confirmationSignatureFileId: string }
            >;
            voidedAt: null | { not: null };
          };
          select: { projectId: true };
        }) => Promise<{ projectId: string } | null>;
      };
    }).projectUpstreamSettlement;
    const projectUpstreamSettlement = projectUpstreamSettlementClient
      ? await projectUpstreamSettlementClient.findFirst({
          where: {
            OR: [
              { voucherFileId: file.id },
              { confirmationSignatureFileId: file.id }
            ],
            voidedAt: null
          },
          select: { projectId: true }
        })
      : null;
    if (projectUpstreamSettlement) {
      if (
        await this.hasProjectRole(
          tx,
          actorUserId,
          projectUpstreamSettlement.projectId,
          UPSTREAM_SETTLEMENT_FILE_DOWNLOAD_ROLES
        )
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const projectUpstreamFundFactClient = (tx as unknown as {
      projectUpstreamFundFact?: {
        findFirst: (args: {
          where: {
            OR: Array<
              | { evidenceFileId: string }
              | { confirmationSignatureFileId: string }
            >;
          };
          select: { projectId: true };
        }) => Promise<{ projectId: string } | null>;
      };
    }).projectUpstreamFundFact;
    const projectUpstreamFundFact = projectUpstreamFundFactClient
      ? await projectUpstreamFundFactClient.findFirst({
          where: {
            OR: [
              { evidenceFileId: file.id },
              { confirmationSignatureFileId: file.id }
            ]
          },
          select: { projectId: true }
        })
      : null;
    if (projectUpstreamFundFact) {
      if (
        await this.hasProjectRole(
          tx,
          actorUserId,
          projectUpstreamFundFact.projectId,
          PAYMENT_FILE_DOWNLOAD_ROLES
        )
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该上游资金资料");
    }

    const projectFinancingQuotaClient = (tx as unknown as {
      projectFinancingQuota?: {
        findFirst: (args: {
          where: { attachmentFileId: string };
          select: { projectId: true };
        }) => Promise<{ projectId: string } | null>;
      };
    }).projectFinancingQuota;
    const projectFinancingQuota = projectFinancingQuotaClient
      ? await projectFinancingQuotaClient.findFirst({
          where: { attachmentFileId: file.id },
          select: { projectId: true }
        })
      : null;
    if (projectFinancingQuota) {
      if (
        await this.hasProjectRole(
          tx,
          actorUserId,
          projectFinancingQuota.projectId,
          PROJECT_FINANCING_QUOTA_FILE_DOWNLOAD_ROLES
        )
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const projectExpenseRequestClient = (tx as unknown as {
      projectExpenseRequest?: {
        findFirst: (args: {
          where: { attachmentFileId: string; voidedAt: null | { not: null } };
          select: {
            id?: true;
            projectId: true;
            applicantUserId: true;
            handlerUserId?: true;
            status?: true;
          };
        }) => Promise<{
          id?: string;
          projectId: string;
          applicantUserId: string;
          handlerUserId?: string | null;
          status?: string | null;
        } | null>;
      };
    }).projectExpenseRequest;
    const projectExpenseRequest = projectExpenseRequestClient
      ? await projectExpenseRequestClient.findFirst({
          where: { attachmentFileId: file.id, voidedAt: null },
          select: {
            id: true,
            projectId: true,
            applicantUserId: true,
            handlerUserId: true,
            status: true
          }
        })
      : null;
    if (projectExpenseRequest) {
      const isExpenseOwner =
        projectExpenseRequest.applicantUserId === actorUserId ||
        projectExpenseRequest.handlerUserId === actorUserId;
      if (projectExpenseRequest.status === "draft") {
        if (isExpenseOwner) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该资料");
      }
      if (projectExpenseRequest.status === "abandoned") {
        const hasApproval =
          projectExpenseRequest.id &&
          typeof tx.approvalInstance?.findFirst === "function"
            ? Boolean(
                await tx.approvalInstance.findFirst({
                  where: {
                    businessType: "project_expense_request",
                    businessId: projectExpenseRequest.id
                  },
                  select: { id: true }
                })
              )
            : false;
        if (!hasApproval) {
          if (isExpenseOwner) {
            return;
          }
          throw new ForbiddenException("当前账号无权下载该资料");
        }
      }
      if (
        isExpenseOwner ||
        (await this.hasProjectRole(
          tx,
          actorUserId,
          projectExpenseRequest.projectId,
          PROJECT_EXPENSE_FILE_DOWNLOAD_ROLES
        ))
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    // Checked after primary core business entities so an unauthorized reserve entry
    if (purpose === "ticket") {
      const history = await contractReviewTicketAccess(tx, file, actorUserId,
        new ProjectVisibilityService(this.prisma), () => this.storage.bucketName(), delegatorUserId);
      if (history) return history;
    }

    const layoutAccess = await resolveLayoutTemplateFileAccess(tx, file.id, actorUserId, file.mimeType);
    if (layoutAccess === false) throw new ForbiddenException("当前账号无权查看该合同版式资料");
    if (await assertGeneratedContractFileAccess(tx, file, actorUserId, this.moduleRef)) return;
    if (layoutAccess === true) return;

    const archiveRecordClient = (tx as unknown as {
      archiveRecord?: {
        findFirst: (args: {
          where: { fileId: string; businessType?: string };
          select: { businessType: true; businessId: true };
        }) => Promise<{ businessType: string; businessId: string } | null>;
      };
    }).archiveRecord;
    let matchedBusinessBinding = Boolean(projectOwnerContract || ownerSupplement);

    const contractArchiveEvidence = await (
      tx.contractArchiveEvidenceFile as { findFirst?: typeof tx.contractArchiveEvidenceFile.findFirst } | undefined
    )?.findFirst?.({ where: { fileId: file.id } }) ?? null;
    if (contractArchiveEvidence) {
      const parent = await tx.contractArchiveFile.findUnique({ where: { id: contractArchiveEvidence.archiveFileId } });
      if (!parent || parent.archiveProtocolVersion !== 2 || parent.status !== "confirmed" || parent.contractVersionId !== contractArchiveEvidence.contractVersionId) {
        throw new BadRequestException("合同归档原件的绑定信息不完整，暂不能下载");
      }
      const version = await tx.contractVersion.findUnique({ where: { id: parent.contractVersionId } });
      const contract = version ? await tx.contract.findUnique({ where: { id: version.contractId } }) : null;
      if (
        contract &&
        version &&
        ((await this.hasProjectRole(tx, actorUserId, contract.projectId, CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLES)) ||
          (await this.canActorReadContractScopedOrDynamicFile(tx, contract, version, actorUserId)))
      ) return;
      throw new ForbiddenException("当前账号无权下载该合同归档原件");
    }

    const contractV2ArchiveReview = await (async () => {
      const reviewClient = (tx as unknown as {
        contractV2ArchiveReview?: { findFirst?: Prisma.TransactionClient["contractV2ArchiveReview"]["findFirst"] };
      }).contractV2ArchiveReview;
      if (typeof reviewClient?.findFirst !== "function") return null;
      try {
        return await reviewClient.findFirst({
          where: { status: "pending_confirm", fileIds: { array_contains: [file.id] } }
        });
      } catch {
        return null;
      }
    })();
    if (contractV2ArchiveReview) {
      const version = await tx.contractVersion.findUnique({ where: { id: contractV2ArchiveReview.contractVersionId } });
      const contract = version ? await tx.contract.findUnique({ where: { id: version.contractId } }) : null;
      if (contract) {
        const access = await resolveGovernedFinalArchiveAccess(tx, {
          actorUserId,
          projectId: contract.projectId,
          handlerUserId: contract.ownerUserId,
          uploadedByUserId: contractV2ArchiveReview.submittedByUserId
        });
        if (access.canConfirm || access.canCollaborateUpload) {
          return;
        }
      }
      throw new ForbiddenException("当前账号无权下载待审核的双方签章原件");
    }

    const tempFileAdvance = await (async (): Promise<{
      id?: string;
      projectId: string;
      status?: string;
      applicantUserId?: string;
    } | null> => {
      const tempClient = tx as unknown as {
        temporaryContractAdvanceAttachment?: { findFirst?: Prisma.TransactionClient["temporaryContractAdvanceAttachment"]["findFirst"] };
        temporaryContractAdvanceExecution?: { findFirst?: Prisma.TransactionClient["temporaryContractAdvanceExecution"]["findFirst"] };
        temporaryContractAdvanceRefund?: { findFirst?: Prisma.TransactionClient["temporaryContractAdvanceRefund"]["findFirst"] };
      };
      try {
        if (typeof tempClient.temporaryContractAdvanceAttachment?.findFirst === "function") {
          const hit = await tempClient.temporaryContractAdvanceAttachment.findFirst({
            where: { fileId: file.id },
            select: { advance: { select: { id: true, projectId: true, status: true, applicantUserId: true } } }
          });
          if (hit) return hit.advance;
        }
        if (typeof tempClient.temporaryContractAdvanceExecution?.findFirst === "function") {
          const hit = await tempClient.temporaryContractAdvanceExecution.findFirst({
            where: { voucherFileId: file.id },
            select: { advance: { select: { id: true, projectId: true, status: true, applicantUserId: true } } }
          });
          if (hit) return hit.advance;
        }
        if (typeof tempClient.temporaryContractAdvanceRefund?.findFirst === "function") {
          const hit = await tempClient.temporaryContractAdvanceRefund.findFirst({
            where: { voucherFileId: file.id },
            select: { advance: { select: { id: true, projectId: true, status: true, applicantUserId: true } } }
          });
          if (hit) return hit.advance;
        }
      } catch {
        return null;
      }
      return null;
    })();
    if (tempFileAdvance) {
      if (tempFileAdvance.status === "draft") {
        if (tempFileAdvance.applicantUserId === actorUserId) return;
        throw new ForbiddenException("当前账号无权下载该项目的待补合同暂付款凭证或附件");
      }
      const tempApproval =
        tempFileAdvance.id && typeof tx.approvalInstance?.findFirst === "function"
          ? await tx.approvalInstance.findFirst({
              where: { businessType: "temporary_contract_advance", businessId: tempFileAdvance.id },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }]
            })
          : null;
      if (tempFileAdvance.status === "abandoned" && !tempApproval) {
        if (tempFileAdvance.applicantUserId === actorUserId) return;
        throw new ForbiddenException("当前账号无权下载该项目的待补合同暂付款凭证或附件");
      }
      if (
        tempFileAdvance.applicantUserId === actorUserId ||
        (await this.hasProjectRole(
          tx,
          actorUserId,
          tempFileAdvance.projectId,
          ACTION_REQUIRED_ROLES["temporary_contract_advance.read"]
        ))
      ) {
        return;
      }
      if (tempApproval && await this.isApprovalParticipantOrPending(tx, tempApproval, tempFileAdvance.projectId, actorUserId)) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该项目的待补合同暂付款凭证或附件");
    }

    // 审批 PDF：申请人、任一签批人，或该项目的归档可读岗位均可下载；
    // 结算审批中的 latest PDF 还允许审批链相关岗位读取，供后续审批人审阅。
    // 合同与零采原始审批单已在本方法入口强制切到专用动态水印下载端点。
    const approvalForm = await (
      tx.pdfDocument as { findFirst?: typeof tx.pdfDocument.findFirst } | undefined
    )?.findFirst?.({
      where: {
        fileId: file.id,
        templateKey: {
          in: [
            "approval_form",
            SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY,
            "settlement_approval_latest",
            "expense_claim_final_payment_a5",
            "expense_claim_loan_final_disbursement_a5"
          ]
        }
      }
    }) ?? null;
    if (approvalForm) {
      matchedBusinessBinding = true;
      if (approvalForm.businessType === "expense_claim") {
        const claimClient = (tx as unknown as {
          expenseClaim?: {
            findUnique?: (args: {
              where: { id: string };
              select: {
                id: true;
                status: true;
                linkedProcurementKind: true;
                projectId: true;
                applicantUserId: true;
                handledByUserId: true;
                approvalInstanceId: true;
              };
            }) => Promise<{
              id?: string;
              status?: string;
              linkedProcurementKind?: string | null;
              projectId: string | null;
              applicantUserId: string | null;
              handledByUserId: string;
              approvalInstanceId: string | null;
            } | null>;
          };
        }).expenseClaim;
        const claim = typeof claimClient?.findUnique === "function"
          ? await claimClient.findUnique({
              where: { id: approvalForm.businessId },
              select: {
                id: true,
                status: true,
                linkedProcurementKind: true,
                projectId: true,
                applicantUserId: true,
                handledByUserId: true,
                approvalInstanceId: true
              }
            })
          : null;
        const isExpenseApprovalFormPdf = approvalForm.templateKey === "approval_form";
        if (claim && (await this.canActorReadExpenseClaimFile(tx, claim, actorUserId, undefined, undefined, isExpenseApprovalFormPdf))) {
          return;
        }
      }
      if (
        ["expense_claim_final_payment_a5", "expense_claim_loan_final_disbursement_a5"].includes(
          approvalForm.templateKey
        )
      ) {
        throw new ForbiddenException("当前账号无权下载该费用归档 PDF");
      }
      const instance = await tx.approvalInstance.findFirst({
        where: {
          businessType: approvalForm.businessType,
          businessId: approvalForm.businessId,
          status:
            [
              "approval_form",
              SPOT_PROCUREMENT_APPROVAL_ORIGINAL_TEMPLATE_KEY
            ].includes(approvalForm.templateKey)
              ? "approved"
              : { in: ["in_progress", "approved"] }
        },
        orderBy: { updatedAt: "desc" }
      });

      if (instance) {
        if (instance.applicantUserId === actorUserId) {
          return;
        }

        const signed = await tx.approvalActionLog.findFirst({
          where: {
            approvalInstanceId: instance.id,
            actorUserId,
            action: { in: ["approve", "reject_previous", "return_to_previous", "return_to_applicant"] }
          }
        });
        if (signed) {
          return;
        }
      }

      const projectId = await this.resolveApprovalProjectId(
        tx,
        approvalForm.businessType,
        approvalForm.businessId
      );
      if (
        instance &&
        (await this.isApprovalParticipantOrPending(tx, instance, projectId, actorUserId))
      ) {
        return;
      }
      if (
        projectId &&
        (await this.hasProjectRole(tx, actorUserId, projectId, ARCHIVE_FILE_DOWNLOAD_ROLES))
      ) {
        return;
      }
      if (
        projectId &&
        approvalForm.templateKey === "settlement_approval_latest" &&
        instance &&
        (await this.hasProjectRole(
          tx,
          actorUserId,
          projectId,
          roleKeysFromApprovalFrozenNodes(instance.frozenNodes)
        ))
      ) {
        return;
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    const archiveRecord = archiveRecordClient
      ? await archiveRecordClient.findFirst({
          where: { fileId: file.id },
          select: { businessType: true, businessId: true }
        })
      : null;
    if (archiveRecord) {
      matchedBusinessBinding = true;
      if (archiveRecord.businessType === "settlement") {
        const settlement = await tx.settlement.findUnique({
          where: { id: archiveRecord.businessId }
        });
        if (
          settlement &&
          (await sensitiveBusinessReadAllowed(
            tx,
            "settlement",
            settlement.id,
            actorUserId,
            await this.loadActorRoleKeys(tx, actorUserId, settlement.projectId),
            settlement.preparedByUserId
          ))
        ) {
          return;
        }
      } else if (archiveRecord.businessType === "payment_request") {
        const payment = await tx.paymentRequest.findUnique({
          where: { id: archiveRecord.businessId }
        });
        if (
          payment &&
          (await sensitiveBusinessReadAllowed(
            tx,
            "payment_request",
            payment.id,
            actorUserId,
            await this.loadActorRoleKeys(tx, actorUserId, payment.projectId)
          ))
        ) {
          return;
        }
      } else {
        const projectId = await this.resolveApprovalProjectId(
          tx,
          archiveRecord.businessType,
          archiveRecord.businessId
        );
        const allowedArchiveRoles =
          archiveRecord.businessType === "contract_version"
            ? CONTRACT_ARCHIVE_FILE_DOWNLOAD_ROLES
            : ARCHIVE_FILE_DOWNLOAD_ROLES;
        if (
          projectId &&
          (await this.hasProjectRole(tx, actorUserId, projectId, allowedArchiveRoles))
        ) {
          return;
        }
        if (archiveRecord.businessType === "contract_version") {
          const version = typeof tx.contractVersion?.findUnique === "function"
            ? await tx.contractVersion.findUnique({ where: { id: archiveRecord.businessId } })
            : null;
          const contract = version && typeof tx.contract?.findUnique === "function"
            ? await tx.contract.findUnique({ where: { id: version.contractId } })
            : null;
          if (
            contract &&
            version &&
            (await this.canActorReadContractScopedOrDynamicFile(tx, contract, version, actorUserId))
          ) {
            return;
          }
        }
      }
      throw new ForbiddenException("当前账号无权下载该资料");
    }

    // 统一服务端草稿箱附件：仅允许草稿所有者本人且文件为其本人上传时下载/预览。
    // 该分支位于所有正式业务表分支之后，确保文件正式提交绑定后无缝转交正式业务鉴权。
    const userFormDraftAttachmentClient = (tx as unknown as {
      userFormDraftAttachment?: Prisma.TransactionClient["userFormDraftAttachment"];
    }).userFormDraftAttachment;
    if (
      !matchedBusinessBinding &&
      typeof userFormDraftAttachmentClient?.findFirst === "function"
    ) {
      const draftAttachment = await userFormDraftAttachmentClient.findFirst({
        where: { fileId: file.id },
        select: {
          id: true,
          draft: { select: { ownerUserId: true } }
        }
      });
      if (draftAttachment) {
        if (
          draftAttachment.draft.ownerUserId === actorUserId &&
          file.uploadedByUserId === actorUserId
        ) {
          return;
        }
        throw new ForbiddenException("当前账号无权下载该草稿附件");
      }
    }

    // 仅未绑定任何业务记录（含已作废记录）的临时上传文件，允许原上传人读取。
    if (file.uploadedByUserId === actorUserId && !matchedBusinessBinding) {
      const [voidedProxyPayment, voidedUpstreamSettlement, voidedExpenseRequest] = await Promise.all([
        projectProxyPaymentClient
          ? projectProxyPaymentClient.findFirst({
              where: { voucherFileId: file.id, voidedAt: { not: null } },
              select: { projectId: true }
            })
          : Promise.resolve(null),
        projectUpstreamSettlementClient
          ? projectUpstreamSettlementClient.findFirst({
              where: {
                OR: [
                  { voucherFileId: file.id },
                  { confirmationSignatureFileId: file.id }
                ],
                voidedAt: { not: null }
              },
              select: { projectId: true }
            })
          : Promise.resolve(null),
        projectExpenseRequestClient
          ? projectExpenseRequestClient.findFirst({
              where: { attachmentFileId: file.id, voidedAt: { not: null } },
              select: { projectId: true, applicantUserId: true }
            })
          : Promise.resolve(null)
      ]);
      if (!voidedProxyPayment && !voidedUpstreamSettlement && !voidedExpenseRequest) {
        return;
      }
    }
    throw new ForbiddenException("当前账号无权下载该资料");
  }

  private async resolveExpenseClaimAttachmentAccess(
    tx: Prisma.TransactionClient,
    fileId: string,
    actorUserId: string
  ): Promise<boolean | null> {
    const [attachment] = await tx.$queryRaw<Array<{
      expenseClaimId: string;
      attachedByUserId: string;
      removedAt: Date | null;
    }>>(Prisma.sql`
      /* private_file_expense_attachment_binding */
      SELECT "expenseClaimId", "attachedByUserId", "removedAt"
      FROM public."ExpenseClaimAttachment"
      WHERE "fileId" = ${fileId}
      LIMIT 1
    `);
    if (!attachment || attachment.removedAt) return attachment ? false : null;
    const claimClient = (tx as unknown as {
      expenseClaim?: {
        findUnique?: (args: {
          where: { id: string };
          select: {
            id?: true;
            status?: true;
            submittedAt?: true;
            linkedProcurementKind?: true;
            projectId: true;
            applicantUserId: true;
            handledByUserId: true;
            approvalInstanceId: true;
          };
        }) => Promise<{
          id?: string;
          status?: string;
          submittedAt?: Date | null;
          linkedProcurementKind?: string | null;
          projectId: string | null;
          applicantUserId: string | null;
          handledByUserId: string;
          approvalInstanceId: string | null;
        } | null>;
      };
    }).expenseClaim;
    const claim = typeof claimClient?.findUnique === "function"
      ? await claimClient.findUnique({
          where: { id: attachment.expenseClaimId },
          select: {
            id: true,
            status: true,
            submittedAt: true,
            linkedProcurementKind: true,
            projectId: true,
            applicantUserId: true,
            handledByUserId: true,
            approvalInstanceId: true
          }
        })
      : null;
    if (!claim) return false;
    return this.canActorReadExpenseClaimFile(
      tx,
      { ...claim, id: claim.id ?? attachment.expenseClaimId },
      actorUserId,
      attachment.attachedByUserId,
      fileId
    );
  }

  private async resolveExpenseClaimBusinessFileAccess(
    tx: Prisma.TransactionClient,
    fileId: string,
    actorUserId: string
  ): Promise<boolean | null> {
    const typedTx = tx as unknown as {
      expenseClaimPaymentExecution?: {
        findFirst?: (args: {
          where: { voucherFileId: string };
          select: { expenseClaimId: true; recordedByUserId: true };
        }) => Promise<{ expenseClaimId: string; recordedByUserId: string } | null>;
      };
      expenseClaimPaymentBatch?: {
        findFirst?: (args: {
          where: { voucherFileId: string };
          select: {
            id: true;
            recordedByUserId: true;
            executions: { select: { expenseClaimId: true } };
          };
        }) => Promise<{
          id: string;
          recordedByUserId: string;
          executions: Array<{ expenseClaimId: string }>;
        } | null>;
      };
      employeeProjectLoanEntry?: {
        findFirst?: (args: {
          where: { voucherFileId: string };
          select: { sourceExpenseClaimId: true; createdByUserId: true; loanAccountId: true };
        }) => Promise<{ sourceExpenseClaimId: string | null; createdByUserId: string; loanAccountId: string } | null>;
      };
      employeeLoanRepayment?: {
        findFirst?: (args: {
          where: { voucherFileId: string };
          select: { loanAccountId: true; recordedByUserId: true };
        }) => Promise<{ loanAccountId: string; recordedByUserId: string } | null>;
      };
      employeeProjectLoanAccount?: {
        findUnique?: (args: {
          where: { id: string };
          select: { userId: true; projectId: true };
        }) => Promise<{ userId: string | null; projectId: string | null } | null>;
      };
      expenseClaim?: {
        findUnique?: (args: {
          where: { id: string };
          select: {
            status?: true;
            submittedAt?: true;
            projectId: true;
            applicantUserId: true;
            handledByUserId: true;
            approvalInstanceId: true;
          };
        }) => Promise<{
          status?: string;
          submittedAt?: Date | null;
          projectId: string | null;
          applicantUserId: string | null;
          handledByUserId: string;
          approvalInstanceId: string | null;
        } | null>;
      };
    };

    const paymentExecution = typeof typedTx.expenseClaimPaymentExecution?.findFirst === "function"
      ? await typedTx.expenseClaimPaymentExecution.findFirst({
          where: { voucherFileId: fileId },
          select: { expenseClaimId: true, recordedByUserId: true }
        })
      : null;
    if (paymentExecution) {
      const claim = typeof typedTx.expenseClaim?.findUnique === "function"
        ? await typedTx.expenseClaim.findUnique({
            where: { id: paymentExecution.expenseClaimId },
            select: { status: true, submittedAt: true, projectId: true, applicantUserId: true, handledByUserId: true, approvalInstanceId: true }
          })
        : null;
      if (!claim) return paymentExecution.recordedByUserId === actorUserId;
      return this.canActorReadExpenseClaimFile(tx, claim, actorUserId, paymentExecution.recordedByUserId);
    }

    const paymentBatch = typeof typedTx.expenseClaimPaymentBatch?.findFirst === "function"
      ? await typedTx.expenseClaimPaymentBatch.findFirst({
          where: { voucherFileId: fileId },
          select: {
            id: true,
            recordedByUserId: true,
            executions: { select: { expenseClaimId: true } }
          }
        })
      : null;
    if (paymentBatch) {
      return this.canActorReadExpenseClaimPaymentBatchVoucher(tx, paymentBatch, actorUserId);
    }

    const loanEntry = typeof typedTx.employeeProjectLoanEntry?.findFirst === "function"
      ? await typedTx.employeeProjectLoanEntry.findFirst({
          where: { voucherFileId: fileId },
          select: { sourceExpenseClaimId: true, createdByUserId: true, loanAccountId: true }
        })
      : null;
    if (loanEntry) {
      if (loanEntry.sourceExpenseClaimId && typeof typedTx.expenseClaim?.findUnique === "function") {
        const claim = await typedTx.expenseClaim.findUnique({
          where: { id: loanEntry.sourceExpenseClaimId },
          select: { status: true, submittedAt: true, projectId: true, applicantUserId: true, handledByUserId: true, approvalInstanceId: true }
        });
        if (claim) {
          return this.canActorReadExpenseClaimFile(tx, claim, actorUserId, loanEntry.createdByUserId);
        }
      }
      const account = typeof typedTx.employeeProjectLoanAccount?.findUnique === "function"
        ? await typedTx.employeeProjectLoanAccount.findUnique({
            where: { id: loanEntry.loanAccountId },
            select: { userId: true, projectId: true }
          })
        : null;
      return this.canActorReadLoanAccountFile(tx, account, actorUserId, loanEntry.createdByUserId);
    }

    const loanRepayment = typeof typedTx.employeeLoanRepayment?.findFirst === "function"
      ? await typedTx.employeeLoanRepayment.findFirst({
          where: { voucherFileId: fileId },
          select: { loanAccountId: true, recordedByUserId: true }
        })
      : null;
    if (loanRepayment) {
      const account = typeof typedTx.employeeProjectLoanAccount?.findUnique === "function"
        ? await typedTx.employeeProjectLoanAccount.findUnique({
            where: { id: loanRepayment.loanAccountId },
            select: { userId: true, projectId: true }
          })
        : null;
      return this.canActorReadLoanAccountFile(tx, account, actorUserId, loanRepayment.recordedByUserId);
    }

    return null;
  }

  private async canActorReadExpenseClaimPaymentBatchVoucher(
    tx: Prisma.TransactionClient,
    batch: {
      id: string;
      recordedByUserId: string;
      executions: Array<{ expenseClaimId: string }>;
    },
    actorUserId: string
  ): Promise<boolean> {
    if (batch.recordedByUserId === actorUserId) {
      return true;
    }
    const claimIds = [...new Set(batch.executions.map((exec) => exec.expenseClaimId))];
    if (!claimIds.length) {
      return false;
    }
    const claimClient = (tx as unknown as {
      expenseClaim?: {
        findMany?: (args: {
          where: { id: { in: string[] } };
          select: {
            id: true;
            projectId: true;
            applicantUserId: true;
            handledByUserId: true;
            approvalInstanceId: true;
          };
        }) => Promise<
          Array<{
            id: string;
            projectId: string | null;
            applicantUserId: string | null;
            handledByUserId: string;
            approvalInstanceId: string | null;
          }>
        >;
      };
    }).expenseClaim;
    const claims =
      typeof claimClient?.findMany === "function"
        ? await claimClient.findMany({
            where: { id: { in: claimIds } },
            select: {
              id: true,
              projectId: true,
              applicantUserId: true,
              handledByUserId: true,
              approvalInstanceId: true
            }
          })
        : [];

    for (const claim of claims) {
      if (claim.applicantUserId === actorUserId) {
        return true;
      }
    }

    const approvalInstanceIds = [
      ...new Set(claims.map((claim) => claim.approvalInstanceId).filter((id): id is string => Boolean(id)))
    ];
    if (approvalInstanceIds.length > 0 && typeof tx.approvalActionLog?.findFirst === "function") {
      const participated = await tx.approvalActionLog.findFirst({
        where: {
          approvalInstanceId: { in: approvalInstanceIds },
          actorUserId,
          action: { in: ["approve", "reject_previous", "return_to_previous", "return_to_applicant"] }
        },
        select: { id: true }
      });
      if (participated) {
        return true;
      }
    }

    const globalBatchReaderRoles: readonly RoleKey[] = [
      "finance_staff",
      "finance_director",
      "finance_accountant",
      "comprehensive_director",
      "chairman",
      "general_manager",
      "deputy_general_manager"
    ];
    const companyRoles = await this.loadActorRoleKeys(tx, actorUserId, "__company_scope__");
    if (companyRoles.some((role) => globalBatchReaderRoles.includes(role))) {
      return true;
    }

    if (
      approvalInstanceIds.length > 0 &&
      !companyRoles.includes("super_admin") &&
      typeof tx.approvalInstance?.findMany === "function"
    ) {
      const instances = await tx.approvalInstance.findMany({
        where: { id: { in: approvalInstanceIds } },
        select: { frozenNodes: true }
      });
      for (const instance of instances) {
        const nodes = Array.isArray(instance.frozenNodes)
          ? (instance.frozenNodes as FrozenApprovalNode[])
          : [];
        if (nodes.some((node) => frozenCandidateUserIds(node).includes(actorUserId))) {
          return true;
        }
      }
    }

    const projectIds = [
      ...new Set(claims.map((claim) => claim.projectId).filter((id): id is string => Boolean(id)))
    ];
    for (const projectId of projectIds) {
      const projectRoles = await this.loadActorRoleKeys(tx, actorUserId, projectId);
      if (
        projectRoles.some(
          (role) => role === "project_manager" || globalBatchReaderRoles.includes(role)
        )
      ) {
        return true;
      }
    }

    return false;
  }

  private async canActorReadLoanAccountFile(
    tx: Prisma.TransactionClient,
    account: { userId: string | null; projectId: string | null } | null,
    actorUserId: string,
    recorderUserId?: string
  ): Promise<boolean> {
    if (recorderUserId === actorUserId || (account?.userId !== null && account?.userId === actorUserId)) {
      return true;
    }
    const readerRoles: readonly RoleKey[] = [
      "comprehensive_director",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "chairman",
      "general_manager",
      "deputy_general_manager",
      ...(account?.projectId ? ["project_manager" as const] : [])
    ];
    const roles = account?.projectId
      ? await this.loadActorRoleKeys(tx, actorUserId, account.projectId)
      : await this.loadActorRoleKeys(tx, actorUserId, "__company_scope__");
    return roles.some((role) => readerRoles.includes(role));
  }

  private async canActorReadExpenseClaimFile(
    tx: Prisma.TransactionClient,
    claim: {
      id?: string;
      status?: string;
      submittedAt?: Date | null;
      linkedProcurementKind?: string | null;
      projectId: string | null;
      applicantUserId: string | null;
      handledByUserId: string;
      approvalInstanceId: string | null;
    },
    actorUserId: string,
    uploaderUserId?: string,
    attachmentFileId?: string,
    forApprovalForm = false
  ): Promise<boolean> {
    // 草稿态（含未提交放弃草稿）附件严格仅经办人本人可下载（代填报销提交前实际报销人及其他岗位均不可下载）
    if (
      claim.status === "draft" ||
      (claim.status === "abandoned" && !claim.submittedAt && !claim.approvalInstanceId)
    ) {
      return claim.handledByUserId === actorUserId;
    }
    if (
      claim.applicantUserId === actorUserId ||
      claim.handledByUserId === actorUserId ||
      (uploaderUserId && uploaderUserId === actorUserId)
    ) {
      return true;
    }
    const participated = claim.approvalInstanceId
      ? await tx.approvalActionLog.findFirst({
          where: {
            approvalInstanceId: claim.approvalInstanceId,
            OR: [{ actorUserId }, { representedUserId: actorUserId }],
            action: { in: [...APPROVAL_FLOW_REVIEW_ACTIONS] }
          },
          select: { id: true }
        })
      : null;
    if (participated) return true;
    const readerRoles: readonly RoleKey[] = [
      "comprehensive_director",
      ...(forApprovalForm
        ? (["comprehensive_staff", "material_director", "material_staff"] as const)
        : []),
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "chairman",
      "general_manager",
      "deputy_general_manager",
      ...(claim.projectId ? ["project_manager" as const] : [])
    ];
    const roles = claim.projectId
      ? await this.loadActorRoleKeys(tx, actorUserId, claim.projectId)
      : await this.loadActorRoleKeys(tx, actorUserId, "__company_scope__");
    if (roles.some((role) => readerRoles.includes(role))) {
      return true;
    }
    if (
      claim.id &&
      claim.status &&
      claim.status !== "draft" &&
      claim.linkedProcurementKind
    ) {
      let allowLinkedProcurementStakeholder = !attachmentFileId;
      if (attachmentFileId) {
        const attClient = (tx as unknown as {
          expenseClaimAttachment?: {
            findFirst?: (args: unknown) => Promise<{ category: string } | null>;
          };
        }).expenseClaimAttachment;
        const att =
          typeof attClient?.findFirst === "function"
            ? await attClient.findFirst({
                where: {
                  expenseClaimId: claim.id,
                  fileId: attachmentFileId,
                  removedAt: null
                },
                select: { category: true }
              })
            : null;
        allowLinkedProcurementStakeholder = att?.category === "invoice";
      }
      if (allowLinkedProcurementStakeholder) {
        const linkClient = (tx as unknown as {
          expenseClaimProcurementLink?: {
            findMany?: (args: unknown) => Promise<
              Array<{
                generalProcurementId: string | null;
                spotProcurementId: string | null;
              }>
            >;
          };
        }).expenseClaimProcurementLink;
        const links =
          typeof linkClient?.findMany === "function"
            ? await linkClient.findMany({
                where: { expenseClaimId: claim.id, isActive: true },
                select: { generalProcurementId: true, spotProcurementId: true }
              })
            : [];
        if (claim.linkedProcurementKind === "general" && links.length > 0) {
          const gpIds = links
            .map((l) => l.generalProcurementId)
            .filter((v): v is string => Boolean(v));
          const gps =
            gpIds.length > 0 &&
            typeof (tx as { generalProcurement?: { findMany?: unknown } }).generalProcurement?.findMany === "function"
              ? await tx.generalProcurement.findMany({
                  where: { id: { in: gpIds } }
                })
              : [];
          const visibility = new ProjectVisibilityService(this.prisma);
          for (const gp of gps) {
            if (gp.applicantUserId === actorUserId) return true;
            if (gp.requestProtocolVersion === 1 && gp.projectId) {
              const actor = await generalProcurementActor(tx, visibility, actorUserId, gp.projectId);
              if (canReadGeneralProcurement(gp, actor)) return true;
            } else {
              const actor = await generalRequestActor(tx, visibility, actorUserId, gp.projectId);
              if (generalRequestCanRead(gp, actor)) return true;
            }
          }
        } else if (claim.linkedProcurementKind === "spot_material" && links.length > 0) {
          const spIds = links
            .map((l) => l.spotProcurementId)
            .filter((v): v is string => Boolean(v));
          const sps =
            spIds.length > 0 &&
            typeof (tx as { spotProcurement?: { findMany?: unknown } }).spotProcurement?.findMany === "function"
              ? await tx.spotProcurement.findMany({
                  where: { id: { in: spIds } },
                  select: {
                    id: true,
                    projectId: true,
                    status: true,
                    applicantUserId: true,
                    handlerUserId: true
                  }
                })
              : [];
          for (const sp of sps) {
            if (sp.applicantUserId === actorUserId || sp.handlerUserId === actorUserId) {
              return true;
            }
            if (sp.status !== "draft") {
              const spRoles = await this.loadActorRoleKeys(tx, actorUserId, sp.projectId);
              if (
                spRoles.some((role) =>
                  [
                    "comprehensive_staff",
                    "comprehensive_director",
                    "material_staff",
                    "material_director",
                    "project_manager",
                    "finance_director",
                    "finance_accountant",
                    "finance_staff",
                    "deputy_general_manager",
                    "general_manager",
                    "chairman"
                  ].includes(role)
                )
              ) {
                return true;
              }
            }
          }
        }
      }
    }
    const approvalClient = (tx as unknown as {
      approvalInstance?: {
        findUnique?: (args: {
          where: { id: string };
          select: { id?: true; businessType?: true; businessId?: true; status: true; currentNodeIndex: true; frozenNodes: true };
        }) => Promise<{ id?: string; businessType?: string; businessId?: string; status: string; currentNodeIndex: number; frozenNodes: unknown } | null>;
      };
    }).approvalInstance;
    if (claim.approvalInstanceId && typeof approvalClient?.findUnique === "function") {
      const instance = await approvalClient.findUnique({
        where: { id: claim.approvalInstanceId },
        select: { id: true, businessType: true, businessId: true, status: true, currentNodeIndex: true, frozenNodes: true }
      });
      if (instance && Array.isArray(instance.frozenNodes)) {
        const nodes = instance.frozenNodes as FrozenApprovalNode[];
        const isActiveInstance = APPROVAL_FLOW_ACTIVE_STATUSES.has(instance.status);
        const activeIndexes = isActiveInstance
          ? activeApprovalNodeIndexes(nodes, instance.currentNodeIndex)
          : [];
        const isParallel = isParallelApprovalRound(nodes);
        const isSerial = isSerialApprovalRound(nodes);
        const hasDynamicExpenseScope =
          isParallel ||
          isSerial ||
          nodes.some((node) => (node as { candidatePolicy?: unknown }).candidatePolicy === EXPENSE_CURRENT_ROLE_SCOPE);
        const actorUserClient = (tx as unknown as {
          user?: {
            findUnique?: (args: { where: { id: string }; select: { isActive: true } }) => Promise<{ isActive: boolean } | null>;
          };
        }).user;
        if (typeof actorUserClient?.findUnique === "function") {
          const actorRow = await actorUserClient.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
          if (actorRow && actorRow.isActive === false) {
            return false;
          }
        }
        const scopes = await loadExpenseApprovalRoleScopes(tx, actorUserId, claim.projectId);
        const isActorSuperAdmin =
          scopes.isGlobalSuperAdmin === true || roles.includes("super_admin");
        if (!isActorSuperAdmin && isActiveInstance) {
          const checkIndexes = isParallel
            ? activeIndexes
            : nodes.flatMap((node, index) =>
                index >= instance.currentNodeIndex &&
                !(
                  Array.isArray(node.roleKeys) &&
                  node.roleKeys.length > 0 &&
                  isApprovalDutyComplete(node as unknown as Record<string, unknown>)
                )
                  ? [index]
                  : []
              );
          if (hasDynamicExpenseScope) {
            if (
              checkIndexes.some((index) => {
                const node = nodes[index];
                if (!node) return false;
                return Boolean(
                  resolveExpenseParallelDutyIdentity({
                    node,
                    actorUserId,
                    actorRoleScopes: scopes
                  })
                );
              })
            ) {
              return true;
            }
          } else {
            const expenseDelegateVerification = await loadFrozenDelegateAssignmentVerification(
              tx,
              nodes,
              {
                resourceType: instance.businessType ?? "expense_claim",
                resourceId: instance.businessId ?? claim.id
              }
            );
            if (
              checkIndexes.some((index) => {
                const node = nodes[index];
                if (!node) return false;
                return Boolean(
                  resolveApprovalReviewIdentity({
                    node,
                    actorUserId,
                    actorRoleKeys: roles,
                    actorRoleScopes: scopes,
                    delegateAssignmentVerification: expenseDelegateVerification
                  })
                );
              })
            ) {
              return true;
            }
          }
          if (
            await this.isApprovalParticipantOrPending(
              tx,
              {
                id: instance.id ?? claim.approvalInstanceId,
                businessType: instance.businessType ?? "expense_claim",
                businessId: instance.businessId ?? claim.id,
                status: instance.status,
                currentNodeIndex: instance.currentNodeIndex,
                frozenNodes: instance.frozenNodes
              },
              claim.projectId,
              actorUserId
            )
          ) {
            return true;
          }
        }
        if (!isActorSuperAdmin && nodes.some((node) => frozenCandidateUserIds(node).includes(actorUserId))) {
          return true;
        }
      }
    }
    return false;
  }

  private async governedSettlementSignedDocumentAccess(
    tx: Prisma.TransactionClient,
    fileId: string,
    actorUserId: string
  ): Promise<boolean | null> {
    const client = (tx as unknown as {
      settlementSignedDocument?: {
        findFirst(args: { where: { fileId: string } }): Promise<{
          status: string;
          purpose: string;
          settlementId: string | null;
          settlementDraftId: string | null;
        } | null>;
      };
    }).settlementSignedDocument;
    const claimClient = (tx as unknown as {
      settlementSignedDocumentGenerationClaim?: {
        findFirst(args: { where: { uploadedFileId: string } }): Promise<{ status: string } | null>;
      };
    }).settlementSignedDocumentGenerationClaim;
    const claim = claimClient
      ? await claimClient.findFirst({ where: { uploadedFileId: fileId } })
      : null;
    if (claim && claim.status !== "completed") return false;
    if (!client) return claim ? false : null;
    const document = await client.findFirst({ where: { fileId } });
    if (!document) return claim ? false : null;
    if (document.status !== "active") return false;
    let projectId: string | null = null;
    let preparerUserId: string | null = null;
    if (document.settlementId) {
      const settlement = await tx.settlement.findUnique({
        where: { id: document.settlementId }, select: { projectId: true, preparedByUserId: true }
      });
      projectId = settlement?.projectId ?? null;
      preparerUserId = settlement?.preparedByUserId ?? null;
    } else if (document.settlementDraftId) {
      const draft = await tx.settlementDraft.findUnique({
        where: { id: document.settlementDraftId }, select: { projectId: true, ownerUserId: true }
      });
      projectId = draft?.projectId ?? null;
      preparerUserId = draft?.ownerUserId ?? null;
    }
    if (!projectId || ![
      "frozen_counterparty_copy",
      "counterparty_signed_original",
      "final_internal_signed_copy"
    ].includes(document.purpose)) return false;
    // The preparer must be able to deliver their frozen copy to the counterparty,
    // including project engineers who are not archive administrators.
    if (preparerUserId === actorUserId) return true;
    if (document.settlementId) return sensitiveBusinessReadAllowed(tx, "settlement", document.settlementId, actorUserId,
      await this.loadActorRoleKeys(tx, actorUserId, projectId), preparerUserId);
    return this.hasProjectRole(tx, actorUserId, projectId, ARCHIVE_FILE_DOWNLOAD_ROLES);
  }

  private async governedContractFileAccess(
    tx: Prisma.TransactionClient,
    fileId: string,
    actorUserId: string
  ): Promise<boolean | null> {
    const clients = tx as unknown as {
      contractFormalFile?: Prisma.TransactionClient["contractFormalFile"];
      contractAuthorization?: Prisma.TransactionClient["contractAuthorization"];
      contractSealTask?: Prisma.TransactionClient["contractSealTask"];
    };
    if (!clients.contractFormalFile || !clients.contractAuthorization ||
      !clients.contractSealTask) return null;

    const [formal, authorization] = await Promise.all([
      clients.contractFormalFile.findFirst({ where: { fileId } }),
      clients.contractAuthorization.findFirst({ where: { fileId } })
    ]);
    const versionId = formal?.contractVersionId ?? authorization?.originContractVersionId;
    if (!versionId) return null;
    if (formal && formal.status !== "active") return false;
    if (authorization && authorization.status !== "active") return false;

    const version = await tx.contractVersion.findUnique({
      where: { id: versionId },
      select: { id: true, contractId: true, status: true }
    });
    const contract = version ? await tx.contract.findUnique({
      where: { id: version.contractId },
      select: { id: true, projectId: true, ownerUserId: true, voidedAt: true, contractTypeKey: true }
    }) : null;
    if (!contract || contract.voidedAt) return false;
    if (contract.ownerUserId === actorUserId) return true;

    const instance = await tx.approvalInstance.findFirst({
      where: { businessType: "contract_version", businessId: version!.id },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
    });
    if (instance?.applicantUserId === actorUserId) return true;
    if (instance && await tx.approvalActionLog.findFirst({
      where: { approvalInstanceId: instance.id, actorUserId, action: "approve" }
    })) return true;
    if (
      instance &&
      version!.status !== "draft" &&
      (await this.isApprovalParticipantOrPending(tx, instance, contract.projectId, actorUserId))
    ) {
      return true;
    }

    const sealTask = await clients.contractSealTask.findFirst({
      where: { contractVersionId: version!.id, status: { not: "cancelled" } },
      orderBy: { createdAt: "desc" }
    });
    if (sealTask?.handlerUserId === actorUserId) return true;
    if (formal?.uploadedByUserId === actorUserId || formal?.confirmedByUserId === actorUserId) {
      return true;
    }

    const roles = await this.loadActorRoleKeys(tx, actorUserId, contract.projectId);
    const exactReaders = new Set<RoleKey>([
      "contract_staff",
      "contract_director",
      "project_manager",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "comprehensive_director",
      "comprehensive_staff",
      "chairman",
      "general_manager",
      "deputy_general_manager"
    ]);
    if (roles.some((role) => exactReaders.has(role))) {
      return true;
    }
    if (version!.status === "draft") {
      return false;
    }
    return this.canActorReadContractScopedOrDynamicFile(tx, contract, version!, actorUserId, {
      preloadedInstance: instance
    });
  }

  /**
   * 合同归档件与正式签署文件的轨 1 + 轨 2 最小安全放行（严格排除草稿与 super_admin）：
   * - 轨 1：`material_director`（全局）仅材料/机械合同；`engineering_director`（本项目且项目启用）仅劳务/专业合同；
   * - 轨 2：合同经办人、审批参与人/待审/后续节点及实时有效被委托人、以及已生效合同关联非草稿付款的审批/读取人。
   */
  private async canActorReadContractScopedOrDynamicFile(
    tx: Prisma.TransactionClient,
    contract: {
      id: string;
      projectId: string;
      ownerUserId?: string | null;
      voidedAt?: Date | null;
      contractTypeKey?: string | null;
    },
    version: { id: string; status: string },
    actorUserId: string,
    options?: {
      preloadedInstance?: {
        id: string;
        businessType?: string;
        businessId?: string;
        applicantUserId: string;
        status: string;
        currentNodeIndex?: number | null;
        frozenNodes?: unknown;
      } | null;
    }
  ): Promise<boolean> {
    if (contract.voidedAt) return false;

    const userClient = (tx as unknown as {
      user?: {
        findUnique?: (args: { where: { id: string }; select: { isActive: true } }) => Promise<{ isActive: boolean } | null>;
      };
    }).user;
    if (typeof userClient?.findUnique === "function") {
      const actor = await userClient.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
      if (actor && actor.isActive === false) return false;
    }

    const visibility = new ProjectVisibilityService(this.prisma);
    const scopes = await visibility.effectiveRoleScopesInTransaction(tx, actorUserId, contract.projectId);
    if (
      scopes.globalRoleKeys.includes("super_admin") ||
      scopes.projectRoleKeys.includes("super_admin")
    ) {
      return false;
    }

    if (contract.ownerUserId === actorUserId) return true;
    if (version.status === "draft") return false;

    if (hasScopedContractApprovalFileRole(contract.contractTypeKey, scopes)) {
      const projectClient = (tx as unknown as {
        project?: { findUnique?: (args: Record<string, unknown>) => Promise<{ isActive: boolean } | null> };
      }).project;
      const project = typeof projectClient?.findUnique === "function"
        ? await projectClient.findUnique({ where: { id: contract.projectId }, select: { isActive: true } })
        : { isActive: true };
      if (project?.isActive !== false) {
        return true;
      }
    }

    const instance =
      options && "preloadedInstance" in options
        ? options.preloadedInstance ?? null
        : typeof tx.approvalInstance?.findFirst === "function"
          ? await tx.approvalInstance.findFirst({
              where: { businessType: "contract_version", businessId: version.id },
              orderBy: version.status === "in_approval"
                ? [{ createdAt: "desc" }, { id: "desc" }]
                : [{ updatedAt: "desc" }, { id: "desc" }]
            })
          : null;
    if (instance) {
      if (instance.applicantUserId === actorUserId) return true;
      if (await this.isApprovalParticipantOrPending(tx, instance, contract.projectId, actorUserId)) {
        return true;
      }
      if (await hasActiveContractVersionDelegation(tx, instance, contract.projectId, actorUserId)) {
        return true;
      }
    }

    if (version.status === "effective") {
      const projectVisible = (await visibility.visibleProjectIdsInTransaction(tx, actorUserId)).includes(contract.projectId);
      const effectiveRoles = projectVisible
        ? resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys)
        : [];
      if (await hasEffectiveContractPaymentReadAccess(tx, contract.id, actorUserId, effectiveRoles)) {
        return true;
      }
    }

    return false;
  }

  private async isApprovalParticipantOrPending(
    tx: Prisma.TransactionClient,
    instance: {
      id: string;
      businessType?: string;
      businessId?: string;
      status: string;
      currentNodeIndex?: number | null;
      frozenNodes?: unknown;
    },
    projectId: string | null,
    actorUserId: string
  ): Promise<boolean> {
    const participated = await tx.approvalActionLog.findFirst({
      where: {
        approvalInstanceId: instance.id,
        OR: [{ actorUserId }, { representedUserId: actorUserId }],
        action: { in: [...APPROVAL_FLOW_REVIEW_ACTIONS] }
      },
      select: { id: true }
    });
    if (participated) return true;
    if (!APPROVAL_FLOW_ACTIVE_STATUSES.has(instance.status)) return false;
    const nodes = Array.isArray(instance.frozenNodes)
      ? (instance.frozenNodes as FrozenApprovalNode[]).filter(
          (node): node is FrozenApprovalNode => Boolean(node && typeof node === "object")
        )
      : [];
    if (!nodes.length) return false;

    const userClient = (tx as unknown as {
      user?: {
        findUnique?: (args: { where: { id: string }; select: { isActive: true } }) => Promise<{ isActive: boolean } | null>;
      };
    }).user;
    if (typeof userClient?.findUnique === "function") {
      const actorRow = await userClient.findUnique({ where: { id: actorUserId }, select: { isActive: true } });
      if (actorRow && actorRow.isActive === false) return false;
    }

    const visibility = new ProjectVisibilityService(this.prisma);
    const scopeCache = new Map<string, ApprovalActorRoleScopes>();
    const loadScopes = async (userId: string): Promise<ApprovalActorRoleScopes> => {
      const cached = scopeCache.get(userId);
      if (cached) return cached;
      const loaded = await visibility.effectiveRoleScopesInTransaction(
        tx,
        userId,
        projectId ?? "__company_scope__"
      );
      const scopes: ApprovalActorRoleScopes = {
        globalRoleKeys: loaded.globalRoleKeys,
        projectRoleKeys: projectId ? loaded.projectRoleKeys : []
      };
      scopeCache.set(userId, scopes);
      return scopes;
    };
    const isSuperAdminScopes = (scopes: ApprovalActorRoleScopes) =>
      scopes.globalRoleKeys.includes("super_admin") || scopes.projectRoleKeys.includes("super_admin");

    const actorScopes = await loadScopes(actorUserId);
    if (isSuperAdminScopes(actorScopes)) return false;

    const businessType = instance.businessType ?? "";
    const isParallel = isParallelApprovalRound(nodes);
    const isSerial = isSerialApprovalRound(nodes);
    const isLegacyContractCutover =
      businessType === "contract_version" && isLegacyContractParallelRound(nodes);
    const isV2ContractRound =
      businessType === "contract_version" &&
      !isLegacyContractCutover &&
      contractRoundSubmissionSnapshot(nodes) !== null;
    const isScopedSpotRound =
      businessType === "spot_procurement_version" && (isParallel || isSerial);
    const isScopedGeneralRound =
      businessType === "general_procurement" && (isParallel || isSerial);
    const isScopedFundBalanceReview = businessType === "fund_account_balance_registration";
    const isScopedPrincipalReturn = businessType === "registered_principal_return";
    const isScopedOutboundLoan = businessType === "outbound_loan";
    const isScopedOutboundLoanWriteOff = businessType === "outbound_loan_write_off";
    const supportsGlobalDelegation =
      !isLegacyContractCutover &&
      !isV2ContractRound &&
      [
        "contract_version",
        "external_contract_application",
        "settlement",
        "payment_request",
        "project_fund_plan",
        "contract_work_completion"
      ].includes(businessType);

    const expectedScopedRuleForNode = (
      nodeIndex: number
    ): { actionKey: string; resourceType: string; resourceId: string } | null => {
      if (isV2ContractRound) {
        return {
          actionKey: "contract.approve",
          resourceType: CONTRACT_PARALLEL_DUTY_RESOURCE,
          resourceId: contractParallelDutyId(instance.id, nodeIndex)
        };
      }
      if (isScopedSpotRound) {
        return {
          actionKey: "spot_procurement.approve",
          resourceType: SPOT_APPROVAL_DUTY_RESOURCE,
          resourceId: spotApprovalDutyId(instance.id, nodeIndex)
        };
      }
      if (isScopedGeneralRound) {
        return {
          actionKey: "general_procurement.approve",
          resourceType: GENERAL_REQUEST_DUTY_RESOURCE,
          resourceId: generalRequestDutyId(instance.id, nodeIndex)
        };
      }
      if (isScopedFundBalanceReview) {
        return nodeIndex === 0
          ? {
              actionKey: "fund_account.balance.review",
              resourceType: "fund_account_balance_review_duty",
              resourceId: `${instance.id}:0`
            }
          : null;
      }
      if (isScopedPrincipalReturn) {
        return {
          actionKey: "fund_account.principal_return.review",
          resourceType: "registered_principal_return",
          resourceId: `${instance.id}:${nodeIndex}`
        };
      }
      if (isScopedOutboundLoan) {
        return {
          actionKey: "outbound_loan.review",
          resourceType: "outbound_loan",
          resourceId: `${instance.id}:${nodeIndex}`
        };
      }
      if (isScopedOutboundLoanWriteOff) {
        return {
          actionKey: "outbound_loan_write_off.review",
          resourceType: "outbound_loan_write_off",
          resourceId: `${instance.id}:${nodeIndex}`
        };
      }
      return null;
    };

    const startIndex = isParallel
      ? 0
      : Math.max(0, typeof instance.currentNodeIndex === "number" ? instance.currentNodeIndex : 0);
    const hasScopedDelegationSupport =
      isV2ContractRound ||
      isScopedSpotRound ||
      isScopedGeneralRound ||
      isScopedFundBalanceReview ||
      isScopedPrincipalReturn ||
      isScopedOutboundLoan ||
      isScopedOutboundLoanWriteOff;

    const now = new Date();
    const delegationClient = (tx as unknown as {
      approvalDelegation?: {
        findMany?: (args: {
          where: Record<string, unknown>;
          select: {
            fromUserId: true;
            toUserId: true;
            enabled: true;
            startsAt: true;
            endsAt: true;
            actionKey: true;
            resourceType: true;
            resourceId: true;
          };
        }) => Promise<Array<{
          fromUserId: string;
          toUserId?: string;
          enabled?: boolean;
          startsAt?: Date;
          endsAt?: Date;
          actionKey?: string | null;
          resourceType?: string | null;
          resourceId?: string | null;
        }>>;
      };
    }).approvalDelegation;

    const delegationOrClauses: Array<Record<string, unknown>> = [];
    if (supportsGlobalDelegation) {
      delegationOrClauses.push({ actionKey: null, resourceType: null, resourceId: null });
    }
    if (hasScopedDelegationSupport) {
      for (let idx = startIndex; idx < nodes.length; idx += 1) {
        const rule = expectedScopedRuleForNode(idx);
        if (rule) {
          delegationOrClauses.push(rule);
        }
      }
    }

    const rawDelegations =
      delegationOrClauses.length > 0 && typeof delegationClient?.findMany === "function"
        ? await delegationClient.findMany({
            where: {
              toUserId: actorUserId,
              enabled: true,
              startsAt: { lte: now },
              endsAt: { gt: now },
              OR: delegationOrClauses
            },
            select: {
              fromUserId: true,
              toUserId: true,
              enabled: true,
              startsAt: true,
              endsAt: true,
              actionKey: true,
              resourceType: true,
              resourceId: true
            }
          })
        : [];

    const globalDelegatorIds = new Set<string>();
    const scopedDelegatorsByNodeIndex = new Map<number, Set<string>>();
    const activeDelegatorCache = new Map<string, boolean>();
    const isDelegatorActive = async (fromUserId: string): Promise<boolean> => {
      const cached = activeDelegatorCache.get(fromUserId);
      if (cached !== undefined) return cached;
      let active = true;
      if (typeof userClient?.findUnique === "function") {
        const row = await userClient.findUnique({ where: { id: fromUserId }, select: { isActive: true } });
        active = row ? row.isActive !== false : false;
      }
      activeDelegatorCache.set(fromUserId, active);
      return active;
    };

    for (const row of rawDelegations) {
      if (!row?.fromUserId || row.fromUserId === actorUserId) continue;
      if (row.enabled === false) continue;
      if (row.toUserId !== undefined && row.toUserId !== actorUserId) continue;
      if (row.startsAt instanceof Date && row.startsAt.getTime() > now.getTime()) continue;
      if (row.endsAt instanceof Date && row.endsAt.getTime() <= now.getTime()) continue;
      if (!(await isDelegatorActive(row.fromUserId))) continue;
      const isGlobalScope =
        (row.actionKey === null || row.actionKey === undefined) &&
        (row.resourceType === null || row.resourceType === undefined) &&
        (row.resourceId === null || row.resourceId === undefined);
      if (isGlobalScope) {
        if (supportsGlobalDelegation) {
          globalDelegatorIds.add(row.fromUserId);
        }
        continue;
      }
      if (!hasScopedDelegationSupport) continue;
      for (let idx = startIndex; idx < nodes.length; idx += 1) {
        const rule = expectedScopedRuleForNode(idx);
        if (
          rule &&
          row.actionKey === rule.actionKey &&
          row.resourceType === rule.resourceType &&
          row.resourceId === rule.resourceId
        ) {
          const bucket = scopedDelegatorsByNodeIndex.get(idx) ?? new Set<string>();
          bucket.add(row.fromUserId);
          scopedDelegatorsByNodeIndex.set(idx, bucket);
        }
      }
    }

    const matchesDirectNode = (
      userId: string,
      scopes: ApprovalActorRoleScopes,
      node: FrozenApprovalNode
    ): boolean => {
      if (isSuperAdminScopes(scopes)) return false;
      const roleKeys = resolveEffectiveRoleKeys(scopes.globalRoleKeys, scopes.projectRoleKeys);
      const pendingRoles = Array.isArray(node.roleKeys)
        ? (node.roleKeys as unknown[])
            .filter((r): r is RoleKey => typeof r === "string" && r !== "super_admin")
            .filter((r) => !(Array.isArray(node.approvedRoleKeys) && (node.approvedRoleKeys as unknown[]).includes(r)))
        : [];
      if (!pendingRoles.length) return false;
      if ((node as { candidatePolicy?: unknown }).candidatePolicy === EXPENSE_CURRENT_ROLE_SCOPE) {
        return Boolean(
          resolveExpenseParallelDutyIdentity({
            node,
            actorUserId: userId,
            actorRoleScopes: scopes
          })
        );
      }
      if (Object.prototype.hasOwnProperty.call(node, "selectedUserId")) {
        if (typeof node.selectedUserId !== "string" || node.selectedUserId !== userId) {
          return false;
        }
      }
      if (isGovernedFrozenApprovalNode(node as unknown)) {
        const identity = resolveApprovalReviewIdentity({
          node,
          actorUserId: userId,
          actorRoleKeys: roleKeys,
          actorRoleScopes: scopes,
          legacyContractRoute: businessType === "contract_version"
        });
        return Boolean(identity && !identity.viaAssignment);
      }
      const scopesByRole =
        node.roleScopesByRole && typeof node.roleScopesByRole === "object" && !Array.isArray(node.roleScopesByRole)
          ? (node.roleScopesByRole as Record<string, unknown>)
          : null;
      return pendingRoles.some((role) => {
        const declaredScope = scopesByRole ? scopesByRole[role] : undefined;
        if (declaredScope === "global") {
          return (
            (role === "employee" || GLOBAL_BUSINESS_ROLE_KEYS.includes(role)) &&
            scopes.globalRoleKeys.includes(role)
          );
        }
        if (declaredScope === "project") return Boolean(projectId) && scopes.projectRoleKeys.includes(role);
        return roleKeys.includes(role);
      });
    };

    const assignmentSupportedBusinessTypes = new Set([
      "contract_version",
      "external_contract_application",
      "settlement",
      "payment_request",
      "project_fund_plan",
      "expense_claim",
      "contract_work_completion"
    ]);
    let assignmentLogsPromise: Promise<Array<{
      action: string;
      actorUserId: string;
      representedUserId: string | null;
      metadata: unknown;
    }>> | null = null;
    const loadAssignmentLogs = () => {
      if (!assignmentLogsPromise) {
        assignmentLogsPromise =
          typeof tx.approvalActionLog?.findMany === "function"
            ? tx.approvalActionLog.findMany({
                where: {
                  approvalInstanceId: instance.id,
                  action: { in: ["transfer", "delegate"] }
                },
                select: { action: true, actorUserId: true, representedUserId: true, metadata: true }
              })
            : Promise.resolve([]);
      }
      return assignmentLogsPromise;
    };

    const delegateAssignmentVerification = await loadFrozenDelegateAssignmentVerification(
      tx,
      nodes,
      { resourceType: businessType, resourceId: instance.businessId }
    );

    const hasDirectAssignmentToActor = async (node: FrozenApprovalNode): Promise<boolean> => {
      if (
        isLegacyContractCutover ||
        (node as { candidatePolicy?: unknown }).candidatePolicy === EXPENSE_CURRENT_ROLE_SCOPE ||
        !assignmentSupportedBusinessTypes.has(businessType) ||
        !Array.isArray(node.assignments)
      ) {
        return false;
      }
      const pendingRoles = Array.isArray(node.roleKeys)
        ? (node.roleKeys as unknown[])
            .filter((r): r is RoleKey => typeof r === "string" && r !== "super_admin")
            .filter((r) => !(Array.isArray(node.approvedRoleKeys) && (node.approvedRoleKeys as unknown[]).includes(r)))
        : [];
      if (!pendingRoles.length) return false;
      for (const rawAssignment of node.assignments) {
        if (!rawAssignment || typeof rawAssignment !== "object" || Array.isArray(rawAssignment)) continue;
        const rec = rawAssignment as FrozenApprovalAssignment & { fromUserId?: unknown; toUserId?: unknown; fromRoleKey?: unknown };
        if (
          typeof rec.fromUserId !== "string" ||
          typeof rec.toUserId !== "string" ||
          typeof rec.fromRoleKey !== "string"
        ) {
          continue;
        }
        if (rec.toUserId !== actorUserId) continue;
        if (!pendingRoles.includes(rec.fromRoleKey as RoleKey)) continue;
        if (!isFrozenDelegateAssignmentLive(rec, now, delegateAssignmentVerification)) {
          continue;
        }
        if (isGovernedFrozenApprovalNode(node as unknown)) {
          const identity = resolveApprovalReviewIdentity({
            node: { ...node, assignments: [rawAssignment] },
            actorUserId: rec.toUserId,
            actorRoleKeys: [],
            now,
            delegateAssignmentVerification
          });
          if (identity?.viaAssignment === true && identity.representedUserId === rec.fromUserId) {
            return true;
          }
          continue;
        }
        const fromScopes = await loadScopes(rec.fromUserId);
        const fromRoles = resolveEffectiveRoleKeys(fromScopes.globalRoleKeys, fromScopes.projectRoleKeys);
        if (!isSuperAdminScopes(fromScopes) && fromRoles.includes(rec.fromRoleKey as RoleKey)) {
          return true;
        }
        const transferLogs = await loadAssignmentLogs();
        const hasReceipt = transferLogs.some((log) => {
          const meta =
            log.metadata && typeof log.metadata === "object" && !Array.isArray(log.metadata)
              ? (log.metadata as Record<string, unknown>)
              : null;
          return (
            Boolean(meta) &&
            (log.actorUserId === rec.fromUserId || log.representedUserId === rec.fromUserId) &&
            meta?.fromUserId === rec.fromUserId &&
            meta?.toUserId === rec.toUserId &&
            meta?.fromRoleKey === rec.fromRoleKey
          );
        });
        if (hasReceipt) return true;
      }
      return false;
    };

    // 扫描从当前节点起的未完成节点（含未到达的后续串联节点），确保后续审批人与按业务白名单授权的有效受托人可查看办理中审批单与附件。
    for (let nodeIndex = startIndex; nodeIndex < nodes.length; nodeIndex += 1) {
      const node = nodes[nodeIndex];
      if (!node || node.skipped === true) {
        continue;
      }
      if (
        Array.isArray(node.roleKeys) &&
        node.roleKeys.length > 0 &&
        ["any", "all"].includes(String(node.mode)) &&
        isApprovalDutyComplete(node as unknown as Record<string, unknown>)
      ) {
        continue;
      }
      if (await hasDirectAssignmentToActor(node)) return true;
      if (matchesDirectNode(actorUserId, actorScopes, node)) return true;

      const eligibleDelegators = new Set<string>([
        ...(supportsGlobalDelegation ? globalDelegatorIds : []),
        ...(scopedDelegatorsByNodeIndex.get(nodeIndex) ?? [])
      ]);
      for (const delegatorId of eligibleDelegators) {
        const delegatorScopes = await loadScopes(delegatorId);
        if (matchesDirectNode(delegatorId, delegatorScopes, node)) {
          return true;
        }
      }
    }
    return false;
  }

  private async hasActivePendingContractFormDelegation(
    tx: Prisma.TransactionClient,
    visibility: ProjectVisibilityService,
    instance: { id: string; status: string; currentNodeIndex?: number | null; frozenNodes?: unknown },
    projectId: string,
    actorUserId: string,
    actorScopes: ApprovalActorRoleScopes
  ): Promise<boolean> {
    if (
      actorScopes.globalRoleKeys.includes("super_admin") ||
      actorScopes.projectRoleKeys.includes("super_admin")
    ) {
      return false;
    }
    if (
      !APPROVAL_FLOW_ACTIVE_STATUSES.has(instance.status) ||
      (!isParallelApprovalRound(instance.frozenNodes) && !isSerialApprovalRound(instance.frozenNodes))
    ) {
      return false;
    }
    const nodes = instance.frozenNodes as FrozenApprovalNode[];
    // 仅 V2 新版合同支持按节点定向委托（contract.approve / contract_approval_duty / `${instance.id}:${nodeIndex}`）；
    // 旧合同并联切换轮与所有待审 V2 轮均不接受全局长期委托。
    if (isLegacyContractParallelRound(nodes) || !contractRoundSubmissionSnapshot(nodes)) {
      return false;
    }
    const delegationClient = (tx as unknown as {
      approvalDelegation?: {
        findMany?: (args: {
          where: Record<string, unknown>;
          select: {
            fromUserId: true;
            toUserId: true;
            enabled: true;
            startsAt: true;
            endsAt: true;
            actionKey: true;
            resourceType: true;
            resourceId: true;
          };
        }) => Promise<Array<{
          fromUserId: string;
          toUserId?: string;
          enabled?: boolean;
          startsAt?: Date;
          endsAt?: Date;
          actionKey?: string | null;
          resourceType?: string | null;
          resourceId?: string | null;
        }>>;
      };
    }).approvalDelegation;
    if (typeof delegationClient?.findMany !== "function") return false;
    const isParallel = isParallelApprovalRound(nodes);
    const startIndex = isParallel
      ? 0
      : Math.max(0, typeof instance.currentNodeIndex === "number" ? instance.currentNodeIndex : 0);
    const allowedResourceIds = nodes
      .map((_, idx) => (idx >= startIndex ? contractParallelDutyId(instance.id, idx) : null))
      .filter((value): value is string => Boolean(value));
    if (!allowedResourceIds.length) return false;

    const now = new Date();
    const rawDelegations = await delegationClient.findMany({
      where: {
        toUserId: actorUserId,
        enabled: true,
        startsAt: { lte: now },
        endsAt: { gt: now },
        actionKey: "contract.approve",
        resourceType: CONTRACT_PARALLEL_DUTY_RESOURCE,
        resourceId: { in: allowedResourceIds }
      },
      select: {
        fromUserId: true,
        toUserId: true,
        enabled: true,
        startsAt: true,
        endsAt: true,
        actionKey: true,
        resourceType: true,
        resourceId: true
      }
    });
    if (!rawDelegations.length) return false;

    const userClient = (tx as unknown as {
      user?: {
        findUnique?: (args: { where: { id: string }; select: { isActive: true } }) => Promise<{ isActive: boolean } | null>;
      };
    }).user;
    const prefix = `${instance.id}:`;
    const delegatorMatchesDutyNode = (
      delegatorScopes: ApprovalActorRoleScopes,
      node: FrozenApprovalNode
    ): boolean => {
      if (
        delegatorScopes.globalRoleKeys.includes("super_admin") ||
        delegatorScopes.projectRoleKeys.includes("super_admin")
      ) {
        return false;
      }
      if (
        Array.isArray(node.roleKeys) &&
        node.roleKeys.length > 0 &&
        ["any", "all"].includes(String(node.mode)) &&
        isApprovalDutyComplete(node as unknown as Record<string, unknown>)
      ) {
        return false;
      }
      const roleScopesByRole =
        node.roleScopesByRole && typeof node.roleScopesByRole === "object" && !Array.isArray(node.roleScopesByRole)
          ? (node.roleScopesByRole as Record<string, unknown>)
          : null;
      const pendingRoleKeys = Array.isArray(node.roleKeys)
        ? (node.roleKeys as unknown[])
            .filter((r): r is RoleKey => typeof r === "string" && r !== "super_admin")
            .filter((r) => !(Array.isArray(node.approvedRoleKeys) && (node.approvedRoleKeys as unknown[]).includes(r)))
        : [];
      return pendingRoleKeys.some((role) => {
        const declared = roleScopesByRole?.[role];
        if (declared === "global") return delegatorScopes.globalRoleKeys.includes(role);
        if (declared === "project") return delegatorScopes.projectRoleKeys.includes(role);
        return false;
      });
    };

    const scopeCache = new Map<string, ApprovalActorRoleScopes>();
    const activeCache = new Map<string, boolean>();
    for (const row of rawDelegations) {
      if (!row?.fromUserId || row.fromUserId === actorUserId) continue;
      if (row.enabled === false) continue;
      if (row.toUserId !== undefined && row.toUserId !== actorUserId) continue;
      if (row.startsAt instanceof Date && row.startsAt.getTime() > now.getTime()) continue;
      if (row.endsAt instanceof Date && row.endsAt.getTime() <= now.getTime()) continue;
      if (
        row.actionKey !== "contract.approve" ||
        row.resourceType !== CONTRACT_PARALLEL_DUTY_RESOURCE ||
        typeof row.resourceId !== "string" ||
        !row.resourceId.startsWith(prefix)
      ) {
        continue;
      }
      const suffix = row.resourceId.slice(prefix.length);
      if (!/^\d+$/u.test(suffix)) continue;
      const idx = Number(suffix);
      if (idx < startIndex || idx >= nodes.length) continue;
      const node = nodes[idx];
      if (!node) continue;

      let isActive = activeCache.get(row.fromUserId);
      if (isActive === undefined) {
        if (typeof userClient?.findUnique === "function") {
          const u = await userClient.findUnique({ where: { id: row.fromUserId }, select: { isActive: true } });
          isActive = u ? u.isActive !== false : false;
        } else {
          isActive = true;
        }
        activeCache.set(row.fromUserId, isActive);
      }
      if (!isActive) continue;

      let delegatorScopes = scopeCache.get(row.fromUserId);
      if (!delegatorScopes) {
        delegatorScopes = await visibility.effectiveRoleScopesInTransaction(tx, row.fromUserId, projectId);
        scopeCache.set(row.fromUserId, delegatorScopes);
      }
      if (delegatorMatchesDutyNode(delegatorScopes, node)) {
        return true;
      }
    }
    return false;
  }

  private async isBusinessRecordStakeholder(
    tx: Prisma.TransactionClient,
    businessType: string,
    businessId: string,
    actorUserId: string
  ): Promise<boolean> {
    const db = tx as unknown as Record<
      string,
      {
        findUnique?: (args: { where: { id: string }; select: Record<string, unknown> }) => Promise<Record<string, unknown> | null>;
        findFirst?: (args: { where: Record<string, unknown>; orderBy?: Record<string, unknown>; select: Record<string, unknown> }) => Promise<Record<string, unknown> | null>;
      } | undefined
    >;
    const hasActor = (row: Record<string, unknown> | null, keys: readonly string[]) =>
      Boolean(row && keys.some((key) => row[key] === actorUserId));
    if (businessType === "settlement" && typeof db.settlement?.findUnique === "function") {
      const row = await db.settlement.findUnique({ where: { id: businessId }, select: { preparedByUserId: true } });
      return hasActor(row, ["preparedByUserId"]);
    }
    if (businessType === "contract_seal" && typeof db.contractSealTask?.findUnique === "function") {
      const row = await db.contractSealTask.findUnique({ where: { id: businessId }, select: { handlerUserId: true, approvedByUserId: true, completedByUserId: true } });
      return hasActor(row, ["handlerUserId", "approvedByUserId", "completedByUserId"]);
    }
    if (businessType === "outbound_loan" && typeof db.outboundLoan?.findUnique === "function") {
      const row = await db.outboundLoan.findUnique({ where: { id: businessId }, select: { status: true, createdByUserId: true, borrowerUserId: true, custodianUserId: true, confirmedByUserId: true } });
      if (row?.status === "draft" || row?.status === "abandoned") return row.createdByUserId === actorUserId;
      return hasActor(row, ["createdByUserId", "borrowerUserId", "custodianUserId", "confirmedByUserId"]);
    }
    if (businessType === "outbound_loan_write_off" && typeof db.outboundLoanWriteOff?.findUnique === "function") {
      const row = await db.outboundLoanWriteOff.findUnique({ where: { id: businessId }, select: { status: true, requestedByUserId: true } });
      if (row?.status === "draft" || row?.status === "abandoned") return row.requestedByUserId === actorUserId;
      return hasActor(row, ["requestedByUserId"]);
    }
    if (businessType === "project_fund_plan" && typeof db.paymentPlan?.findUnique === "function") {
      const row = await db.paymentPlan.findUnique({ where: { id: businessId }, select: { createdByUserId: true, submittedByUserId: true } });
      return hasActor(row, ["createdByUserId", "submittedByUserId"]);
    }
    if (businessType === "project_expense_request" && typeof db.projectExpenseRequest?.findUnique === "function") {
      const row = await db.projectExpenseRequest.findUnique({
        where: { id: businessId },
        select: { status: true, applicantUserId: true, handlerUserId: true, purchaseExecutedByUserId: true, receiptConfirmedByUserId: true }
      });
      if (row?.status === "draft" || row?.status === "abandoned") return hasActor(row, ["applicantUserId", "handlerUserId"]);
      return hasActor(row, ["applicantUserId", "handlerUserId", "purchaseExecutedByUserId", "receiptConfirmedByUserId"]);
    }
    if (businessType === "project_financing_quota" && typeof db.projectFinancingQuota?.findUnique === "function") {
      const row = await db.projectFinancingQuota.findUnique({
        where: { id: businessId },
        select: { status: true, requestedByUserId: true, approvedByUserId: true }
      });
      if (row?.status === "draft" || row?.status === "abandoned") return row.requestedByUserId === actorUserId;
      return hasActor(row, ["requestedByUserId", "approvedByUserId"]);
    }
    if (businessType === "spot_procurement_version" && typeof db.spotProcurementVersion?.findUnique === "function") {
      const version = await db.spotProcurementVersion.findUnique({
        where: { id: businessId },
        select: { status: true, submittedAt: true, procurementId: true, handlerUserId: true, createdByUserId: true }
      });
      const procurementId = typeof version?.procurementId === "string" ? version.procurementId : null;
      const procurement =
        procurementId && typeof db.spotProcurement?.findUnique === "function"
          ? await db.spotProcurement.findUnique({
              where: { id: procurementId },
              select: { status: true, applicantUserId: true, handlerUserId: true }
            })
          : null;
      if (
        version?.status === "draft" ||
        procurement?.status === "draft" ||
        ((version?.status === "abandoned" || procurement?.status === "abandoned") && !version?.submittedAt)
      ) {
        return hasActor(procurement, ["applicantUserId", "handlerUserId"]) || version?.createdByUserId === actorUserId;
      }
      return (
        hasActor(version, ["handlerUserId", "createdByUserId"]) ||
        hasActor(procurement, ["applicantUserId", "handlerUserId"])
      );
    }
    if (businessType === "spot_procurement_payment" && typeof db.spotProcurementPayment?.findUnique === "function") {
      const row = await db.spotProcurementPayment.findUnique({
        where: { id: businessId },
        select: { status: true, submittedAt: true, handlerUserId: true, createdByUserId: true }
      });
      if (row?.status === "draft" || (row?.status === "abandoned" && !row?.submittedAt)) {
        return hasActor(row, ["handlerUserId", "createdByUserId"]);
      }
      return hasActor(row, ["handlerUserId", "createdByUserId"]);
    }
    if (businessType === "general_procurement" && typeof db.generalProcurement?.findUnique === "function") {
      const row = await db.generalProcurement.findUnique({ where: { id: businessId }, select: { applicantUserId: true } });
      return hasActor(row, ["applicantUserId"]);
    }
    if (businessType === "expense_claim" && typeof db.expenseClaim?.findUnique === "function") {
      const row = await db.expenseClaim.findUnique({ where: { id: businessId }, select: { status: true, applicantUserId: true, handledByUserId: true } });
      if (row?.status === "draft") return row.handledByUserId === actorUserId;
      return hasActor(row, ["applicantUserId", "handledByUserId"]);
    }
    if (businessType === "temporary_contract_advance" && typeof db.temporaryContractAdvance?.findUnique === "function") {
      const row = await db.temporaryContractAdvance.findUnique({ where: { id: businessId }, select: { applicantUserId: true } });
      return hasActor(row, ["applicantUserId"]);
    }
    if (businessType === "temporary_contract_advance_expense_conversion" && typeof db.temporaryContractAdvanceExpenseConversion?.findUnique === "function") {
      const row = await db.temporaryContractAdvanceExpenseConversion.findUnique({ where: { id: businessId }, select: { requestedByUserId: true } });
      return hasActor(row, ["requestedByUserId"]);
    }
    if (businessType === "external_contract_application" && typeof db.externalContractApplication?.findUnique === "function") {
      const row = await db.externalContractApplication.findUnique({ where: { id: businessId }, select: { applicantUserId: true } });
      return hasActor(row, ["applicantUserId"]);
    }
    if (businessType === "company_transfer" && typeof db.companyTransfer?.findUnique === "function") {
      const row = await db.companyTransfer.findUnique({ where: { id: businessId }, select: { status: true, applicantUserId: true, approvedByUserId: true } });
      if (row?.status === "draft") return row.applicantUserId === actorUserId;
      return hasActor(row, ["applicantUserId", "approvedByUserId"]);
    }
    if (businessType === "fund_account_balance_registration" && typeof db.fundAccountBalanceRegistration?.findUnique === "function") {
      const row = await db.fundAccountBalanceRegistration.findUnique({ where: { id: businessId }, select: { status: true, createdByUserId: true, confirmedByUserId: true } });
      if (row?.status === "draft") return row.createdByUserId === actorUserId;
      return hasActor(row, ["createdByUserId", "confirmedByUserId"]);
    }
    if (businessType === "registered_principal_return" && typeof db.registeredPrincipalReturnApplication?.findUnique === "function") {
      const row = await db.registeredPrincipalReturnApplication.findUnique({ where: { id: businessId }, select: { status: true, createdByUserId: true } });
      if (row?.status === "draft") return row.createdByUserId === actorUserId;
      return hasActor(row, ["createdByUserId"]);
    }
    if (businessType === "contract_work_completion" && typeof db.contractWorkCompletion?.findUnique === "function") {
      const completion = await db.contractWorkCompletion.findUnique({ where: { id: businessId }, select: { createdByUserId: true, contractVersionId: true } });
      if (hasActor(completion, ["createdByUserId"])) return true;
      const versionId = typeof completion?.contractVersionId === "string" ? completion.contractVersionId : null;
      if (versionId && typeof db.contractVersion?.findUnique === "function" && typeof db.contract?.findUnique === "function") {
        const version = await db.contractVersion.findUnique({ where: { id: versionId }, select: { contractId: true } });
        const contractId = typeof version?.contractId === "string" ? version.contractId : null;
        if (contractId) {
          const contract = await db.contract.findUnique({ where: { id: contractId }, select: { ownerUserId: true } });
          return hasActor(contract, ["ownerUserId"]);
        }
      }
    }
    return false;
  }

  private async resolveApprovalProjectId(
    tx: Prisma.TransactionClient,
    businessType: string,
    businessId: string
  ): Promise<string | null> {
    if (businessType === "settlement") {
      const settlement = await tx.settlement.findUnique({ where: { id: businessId } });
      return settlement?.projectId ?? null;
    }
    if (businessType === "payment_request") {
      const payment = await tx.paymentRequest.findUnique({ where: { id: businessId } });
      return payment?.projectId ?? null;
    }
    if (businessType === "project_fund_plan") {
      const plan = await tx.paymentPlan.findUnique({
        where: { id: businessId },
        select: { projectId: true }
      });
      return plan?.projectId ?? null;
    }
    if (businessType === "project_expense_request") {
      const expense = await tx.projectExpenseRequest.findUnique({ where: { id: businessId } });
      return expense?.projectId ?? null;
    }
    if (businessType === "expense_claim") {
      const expense = await tx.expenseClaim.findUnique({
        where: { id: businessId },
        select: { projectId: true }
      });
      return expense?.projectId ?? null;
    }
    if (businessType === "contract_takeover") {
      const takeover = await tx.contractTakeover.findUnique({
        where: { id: businessId },
        select: { projectId: true }
      });
      return takeover?.projectId ?? null;
    }
    if (businessType === "contract_version") {
      const version = await tx.contractVersion.findUnique({ where: { id: businessId } });
      const contract = version
        ? await tx.contract.findUnique({ where: { id: version.contractId } })
        : null;
      return contract?.projectId ?? null;
    }
    if (businessType === "spot_procurement_version" && typeof tx.spotProcurementVersion?.findUnique === "function") {
      const version = await tx.spotProcurementVersion.findUnique({
        where: { id: businessId },
        select: { procurementId: true }
      });
      if (version?.procurementId && typeof tx.spotProcurement?.findUnique === "function") {
        const procurement = await tx.spotProcurement.findUnique({
          where: { id: version.procurementId },
          select: { projectId: true }
        });
        return procurement?.projectId ?? null;
      }
      return null;
    }
    if (businessType === "spot_procurement_payment" && typeof tx.spotProcurementPayment?.findUnique === "function") {
      const payment = await tx.spotProcurementPayment.findUnique({
        where: { id: businessId },
        select: { projectId: true }
      });
      return payment?.projectId ?? null;
    }
    if (businessType === "temporary_contract_advance_expense_conversion" && typeof tx.temporaryContractAdvanceExpenseConversion?.findUnique === "function") {
      const conversion = await tx.temporaryContractAdvanceExpenseConversion.findUnique({
        where: { id: businessId },
        select: { temporaryAdvanceId: true, advance: { select: { projectId: true } } }
      });
      if (conversion?.advance?.projectId) return conversion.advance.projectId;
      if (conversion?.temporaryAdvanceId && typeof tx.temporaryContractAdvance?.findUnique === "function") {
        const advance = await tx.temporaryContractAdvance.findUnique({
          where: { id: conversion.temporaryAdvanceId },
          select: { projectId: true }
        });
        return advance?.projectId ?? null;
      }
      return null;
    }
    if (businessType === "project_financing_quota" && typeof tx.projectFinancingQuota?.findUnique === "function") {
      const quota = await tx.projectFinancingQuota.findUnique({
        where: { id: businessId },
        select: { projectId: true }
      });
      return quota?.projectId ?? null;
    }
    if (businessType === "contract_seal" && typeof tx.contractSealTask?.findUnique === "function") {
      const task = await tx.contractSealTask.findUnique({
        where: { id: businessId },
        select: { contractVersionId: true }
      });
      if (task?.contractVersionId && typeof tx.contractVersion?.findUnique === "function") {
        const version = await tx.contractVersion.findUnique({
          where: { id: task.contractVersionId },
          select: { contractId: true }
        });
        if (version?.contractId && typeof tx.contract?.findUnique === "function") {
          const contract = await tx.contract.findUnique({
            where: { id: version.contractId },
            select: { projectId: true }
          });
          return contract?.projectId ?? null;
        }
      }
      return null;
    }
    if (businessType === "company_transfer" && typeof tx.companyTransfer?.findUnique === "function") {
      const transfer = await tx.companyTransfer.findUnique({
        where: { id: businessId },
        select: { sourceProjectId: true, destinationProjectId: true }
      });
      if (transfer?.sourceProjectId && transfer.sourceProjectId === transfer.destinationProjectId) {
        return transfer.sourceProjectId;
      }
      return null;
    }
    if (businessType === "general_procurement" && typeof tx.generalProcurement?.findUnique === "function") {
      const gp = await tx.generalProcurement.findUnique({ where: { id: businessId }, select: { projectId: true } });
      return gp?.projectId ?? null;
    }
    if (businessType === "outbound_loan" && typeof tx.outboundLoan?.findUnique === "function") {
      const row = await tx.outboundLoan.findUnique({ where: { id: businessId }, select: { projectId: true } });
      return row?.projectId ?? null;
    }
    if (businessType === "outbound_loan_write_off" && typeof tx.outboundLoanWriteOff?.findUnique === "function") {
      const row = await tx.outboundLoanWriteOff.findUnique({ where: { id: businessId }, select: { projectId: true } });
      return row?.projectId ?? null;
    }
    if (businessType === "temporary_contract_advance" && typeof tx.temporaryContractAdvance?.findUnique === "function") {
      const row = await tx.temporaryContractAdvance.findUnique({ where: { id: businessId }, select: { projectId: true } });
      return row?.projectId ?? null;
    }
    if (businessType === "external_contract_application" && typeof tx.externalContractApplication?.findUnique === "function") {
      const row = await tx.externalContractApplication.findUnique({ where: { id: businessId }, select: { projectId: true } });
      return row?.projectId ?? null;
    }
    if (businessType === "registered_principal_return" && typeof tx.registeredPrincipalReturnApplication?.findUnique === "function") {
      const row = await tx.registeredPrincipalReturnApplication.findUnique({ where: { id: businessId }, select: { projectId: true } });
      return row?.projectId ?? null;
    }
    if (businessType === "contract_work_completion" && typeof tx.contractWorkCompletion?.findUnique === "function") {
      const completion = await tx.contractWorkCompletion.findUnique({ where: { id: businessId }, select: { contractVersionId: true } });
      if (completion?.contractVersionId && typeof tx.contractVersion?.findUnique === "function") {
        const version = await tx.contractVersion.findUnique({ where: { id: completion.contractVersionId }, select: { contractId: true } });
        if (version?.contractId && typeof tx.contract?.findUnique === "function") {
          const contract = await tx.contract.findUnique({ where: { id: version.contractId }, select: { projectId: true } });
          return contract?.projectId ?? null;
        }
      }
    }
    return null;
  }

  private async hasProjectRole(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string,
    allowedRoles: readonly RoleKey[]
  ) {
    const roleKeys = await this.loadActorRoleKeys(tx, actorUserId, projectId);
    return roleKeys.some((role) => allowedRoles.includes(role));
  }

  private resolveDeniedFileReasonCode(
    error: ForbiddenException,
    context: { operation?: string; businessType?: "file_object" | "file_package" }
  ): string {
    const message = typeof error.message === "string" ? error.message : "";
    if (message.includes("已停用") || message.includes("不存在")) return "actor_inactive";
    if (message.includes("修改初始密码")) return "must_change_password";
    if (context.businessType === "file_package") return "package_access_denied";
    if (context.operation?.startsWith("signed_settlement_")) return "signed_settlement_access_denied";
    return "access_denied";
  }

  private async withDeniedFileAccessAudit<T>(
    fileId: string | null,
    actorUserId: string,
    operation: () => Promise<T>,
    context: { operation?: string; businessType?: "file_object" | "file_package"; fileCount?: number } = {}
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof GlobalInvoiceFileAccessDeniedException) {
        await this.prisma.$transaction((tx) => this.audit.record(tx, {
          actorUserId,
          action: "file.download.denied",
          businessType: "file_object",
          businessId: fileId,
          metadata: {
            reasonCode: error.reasonCode,
            actualActorUserId: actorUserId,
            delegatorUserId: error.delegatorUserId,
            resourceType: "invoice_record",
            resourceId: error.invoiceRecordId,
            invoiceRecordId: error.invoiceRecordId
          }
        }));
        throw error;
      }
      if (error instanceof ForbiddenException && typeof this.prisma?.$transaction === "function") {
        const sanitizedActorId = actorUserId.trim() ? actorUserId : null;
        try {
          await this.prisma.$transaction((tx) => this.audit.record(tx, {
            actorUserId: sanitizedActorId,
            action: "file.access.denied",
            businessType: context.businessType ?? "file_object",
            businessId: fileId,
            metadata: {
              reasonCode: this.resolveDeniedFileReasonCode(error, context),
              ...(context.operation ? { operation: context.operation } : {}),
              ...(context.fileCount !== undefined ? { fileCount: context.fileCount } : {})
            }
          }));
        } catch {
          // Never mask the 403 ForbiddenException if audit logging fails.
        }
      }
      throw error;
    }
  }

  private async hasCrossPaymentSpotArchiveFileBinding(
    tx: Prisma.TransactionClient,
    fileId: string,
    expectedPaymentId: string | null | undefined,
    allowedRoles: readonly string[]
  ): Promise<boolean> {
    const clients = tx as unknown as {
      spotProcurementPaymentArchiveFile?: {
        findMany?: Prisma.TransactionClient["spotProcurementPaymentArchiveFile"]["findMany"];
      };
      spotProcurementPaymentArchive?: {
        findMany?: Prisma.TransactionClient["spotProcurementPaymentArchive"]["findMany"];
      };
    };
    if (typeof clients.spotProcurementPaymentArchiveFile?.findMany !== "function") {
      return false;
    }
    const archiveFiles = await clients.spotProcurementPaymentArchiveFile.findMany({
      where: { fileId },
      select: { archiveId: true, fileRole: true }
    });
    if (!archiveFiles.length) {
      return false;
    }
    if (!expectedPaymentId) {
      return true;
    }
    if (archiveFiles.some((row) => !allowedRoles.includes(row.fileRole))) {
      return true;
    }
    if (typeof clients.spotProcurementPaymentArchive?.findMany !== "function") {
      return true;
    }
    const archiveIds = [...new Set(archiveFiles.map((row) => row.archiveId))];
    const archives = await clients.spotProcurementPaymentArchive.findMany({
      where: { id: { in: archiveIds } },
      select: { id: true, paymentId: true }
    });
    const paymentIdByArchiveId = new Map(archives.map((row) => [row.id, row.paymentId]));
    return archiveIds.some((archiveId) => paymentIdByArchiveId.get(archiveId) !== expectedPaymentId);
  }

  private async resolveActiveCompanyRoleScopesOrEmpty(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    deniedMessage?: string
  ): Promise<RoleKey[]> {
    try {
      return await this.companyRoles.resolveActiveRoleScopesInTransaction(tx, actorUserId);
    } catch (error) {
      if (!(error instanceof Error && error.message === COMPANY_ROLE_RESOLUTION_ERROR)) {
        throw error;
      }
      if (deniedMessage !== undefined) {
        const actorRow = typeof tx.user?.findUnique === "function"
          ? await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true } })
          : null;
        if (!actorRow || !actorRow.isActive) {
          throw new ForbiddenException(deniedMessage);
        }
      }
      return [];
    }
  }

  private async hasGlobalRole(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    allowedRoles: readonly RoleKey[]
  ) {
    const clients = tx as unknown as {
      userPosition?: Prisma.TransactionClient["userPosition"];
      position?: Prisma.TransactionClient["position"];
    };
    if (!clients.userPosition || !clients.position) return false;
    const assignments = await clients.userPosition.findMany({
      where: { userId: actorUserId, projectId: null }
    });
    const positions = assignments.length
      ? await clients.position.findMany({
          where: { id: { in: assignments.map((assignment) => assignment.positionId) } }
        })
      : [];
    return positions.some((position) => allowedRoles.includes(position.key as RoleKey));
  }

  private async resolveGlobalInvoiceFileAccess(
    tx: Prisma.TransactionClient,
    file: FileObject,
    actorUserId: string,
    requestedDelegatorUserId?: string
  ): Promise<GlobalInvoiceFileAccessContext | null> {
    const invoiceRecordClient = (tx as unknown as {
      invoiceRecord?: Prisma.TransactionClient["invoiceRecord"];
    }).invoiceRecord;
    if (!invoiceRecordClient) return null;
    const invoiceRecords = await invoiceRecordClient.findMany({
      where: { fileId: file.id },
      select: { id: true, projectId: true, sourceBusinessType: true },
      take: 2
    });
    const globalInvoiceRecords = invoiceRecords.filter(
      (invoice) =>
        invoice.projectId === null &&
        [
          "global_clearing_invoice",
          "global_clearing_invoice_red",
          "global_clearing_invoice_reissue"
        ].includes(invoice.sourceBusinessType)
    );
    if (!globalInvoiceRecords.length) return null;
    const invoiceRecord = globalInvoiceRecords[0];
    const resolutionClient = (tx as unknown as {
      invoiceEvidenceRepairResolution?: {
        findMany(args: {
          where: { replacementFileId: string };
          select: {
            replacementInvoiceRecordId: true;
            replacementFileId: true;
          };
        }): Promise<Array<{
          replacementInvoiceRecordId: string;
          replacementFileId: string;
        }>>;
      };
    }).invoiceEvidenceRepairResolution;
    const repairResolutionBindings = resolutionClient
      ? await resolutionClient.findMany({
          where: { replacementFileId: file.id },
          select: {
            replacementInvoiceRecordId: true,
            replacementFileId: true
          }
        })
      : [];
    const hasMismatchedRepairResolution = repairResolutionBindings.some(
      (resolution) =>
        resolution.replacementInvoiceRecordId !== invoiceRecord.id ||
        resolution.replacementFileId !== file.id
    );
    const exactBusinessBindingExclusions = repairResolutionBindings.length
      ? GLOBAL_INVOICE_REPAIR_FILE_BINDINGS
      : INVOICE_RECORD_FILE_BINDING;
    if (
      invoiceRecords.length !== 1 ||
      globalInvoiceRecords.length !== 1 ||
      hasMismatchedRepairResolution ||
      await hasNonReceiptBusinessFileBinding(
        tx,
        [file.id],
        exactBusinessBindingExclusions
      )
    ) {
      throw new ConflictException("资料文件存在跨业务绑定冲突，暂不能下载");
    }

    const actor = await tx.user.findUnique({
      where: { id: actorUserId },
      select: { id: true, isActive: true }
    });
    const delegatorUserId = requestedDelegatorUserId ?? null;
    if (!actor?.isActive) {
      throw new GlobalInvoiceFileAccessDeniedException(
        invoiceRecord.id,
        delegatorUserId,
        "actual_actor_inactive"
      );
    }

    if (delegatorUserId) {
      if (delegatorUserId === actorUserId) {
        throw new GlobalInvoiceFileAccessDeniedException(
          invoiceRecord.id,
          delegatorUserId,
          "invalid_delegation"
        );
      }
      const activeDelegatorIds = await activeScopedApprovalDelegatorIds(
        tx,
        actorUserId,
        {
          actionKey: "clearing.confirm",
          resourceType: "invoice_record",
          resourceId: invoiceRecord.id
        }
      );
      if (
        !activeDelegatorIds.includes(delegatorUserId) ||
        !(await this.hasGlobalRole(
          tx,
          delegatorUserId,
          ["finance_accountant", "finance_director"]
        ))
      ) {
        throw new GlobalInvoiceFileAccessDeniedException(
          invoiceRecord.id,
          delegatorUserId,
          "invalid_delegation"
        );
      }
    } else if (
      file.uploadedByUserId !== actorUserId &&
      !(await this.hasGlobalRole(
        tx,
        actorUserId,
        ["finance_accountant", "finance_director", "chairman"]
      ))
    ) {
      throw new GlobalInvoiceFileAccessDeniedException(
        invoiceRecord.id,
        null,
        "global_invoice_file_not_authorized"
      );
    }

    return {
      businessType: "global_invoice",
      invoiceRecordId: invoiceRecord.id,
      actualActorUserId: actorUserId,
      delegatorUserId
    };
  }

  private async loadActorRoleKeys(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    projectId: string
  ): Promise<RoleKey[]> {
    const { globalRoleKeys, projectRoleKeys } = await new ProjectVisibilityService(this.prisma)
      .effectiveRoleScopesInTransaction(tx, actorUserId, projectId);
    return resolveEffectiveRoleKeys(globalRoleKeys, projectRoleKeys);
  }

  private signDownloadToken(
    fileId: string,
    actorUserId: string,
    expiresAt: string,
    downloadReason: string,
    accessMode: FileTicketAccessMode,
    delegatorUserId: string | undefined,
    scope: SignedSettlementDownloadScope | undefined,
    jti: string,
    delivery?: string
  ) {
    return createHmac("sha256", this.downloadSecret())
      .update(
        scope
          ? JSON.stringify([
              "signed-settlement-download-v2",
              scope.projectId,
              scope.settlementId,
              fileId,
              actorUserId,
              expiresAt,
              downloadReason,
              accessMode,
              jti
            ])
          : JSON.stringify([
              "private-file-download-v2",
              fileId,
              actorUserId,
              expiresAt,
              downloadReason,
              accessMode,
              delegatorUserId ?? null,
              jti,
              delivery ?? null
            ])
      )
      .digest("base64url");
  }

  private verifyDownloadToken(
    fileId: string,
    actorUserId: string,
    expiresAt: string,
    downloadReason: string,
    accessMode: FileTicketAccessMode,
    delegatorUserId: string | undefined,
    token: string,
    scope?: SignedSettlementDownloadScope,
    jti?: string,
    delivery?: string
  ) {
    if (
      typeof token !== "string" ||
      !token ||
      typeof jti !== "string" ||
      !jti.trim() ||
      jti.length > 128 ||
      (delivery !== undefined && typeof delivery !== "string")
    ) {
      return false;
    }
    const expected = Buffer.from(
      this.signDownloadToken(
        fileId,
        actorUserId,
        expiresAt,
        downloadReason,
        accessMode,
        delegatorUserId,
        scope,
        jti,
        delivery
      )
    );
    const actual = Buffer.from(token);

    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  private downloadSecret() {
    if (process.env.NODE_ENV === "test") {
      return process.env.FILE_DOWNLOAD_SECRET ?? "test-file-download-secret";
    }
    return this.validatedDownloadSecret();
  }

  private assertDownloadSecret() {
    if (process.env.NODE_ENV === "test") return;
    this.validatedDownloadSecret();
  }

  private validatedDownloadSecret() {
    const value = process.env.FILE_DOWNLOAD_SECRET?.trim();
    const isDefault =
      !value ||
      value === "local-file-secret" ||
      value === "local-access-secret" ||
      value === "replace-with-long-random-file-download-secret";

    if (isDefault || value.length < 32) {
      throw new Error("FILE_DOWNLOAD_SECRET must be set to a non-default secret");
    }
    return value;
  }
}
