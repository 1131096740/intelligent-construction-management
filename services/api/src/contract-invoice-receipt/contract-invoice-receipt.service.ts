import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { Prisma, type Contract, type ContractVersion } from "@prisma/client";
import { open, rm } from "node:fs/promises";
import {
  CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
  CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS,
  type RoleKey
} from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { isActiveSuperAdmin } from "../auth/super-admin-check";
import { recordValue } from "../contract-html-document/contract-html-document.types";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { PrismaService } from "../database/prisma.service";
import { isContractCounterpartyScan } from "../file/contract-rich-body-file";
import { assertCanBindPrivateFileInTransaction } from "../file/file-business-binding";
import { FileService } from "../file/file.service";
import {
  normalizeUploadedOriginalName,
  type DiskOrMemoryUploadedFile
} from "../file/uploaded-file";
import { parseSignedMoneyCentsInput } from "../money/decimal-money";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import {
  formatUtcDateOnly,
  loadLegacyContractInvoicesByContractIds,
  parseStrictDateOnlyUtc,
  summarizeCompanyEntityInvoiceReceipts,
  summarizeContractInvoiceReceiptsByContractIds,
  type CompanyEntityInvoiceReceiptSummary,
  type ContractInvoiceReceiptSummary
} from "./contract-invoice-receipt.summary";
import type {
  ContractInvoiceReceiptEntryKind,
  ContractInvoiceReceiptType,
  CreateContractInvoiceReceiptDto,
  VoidContractInvoiceReceiptDto
} from "./dto/contract-invoice-receipt.dto";

export {
  loadLegacyContractInvoicesByContractIds,
  summarizeCompanyEntityInvoiceReceipts,
  summarizeContractInvoiceReceiptsByContractIds,
  type CompanyEntityInvoiceReceiptSummary,
  type ContractInvoiceReceiptSummary
};

export const CONTRACT_INVOICE_RECEIPT_READ_ROLE_KEYS: readonly RoleKey[] = Array.from(
  new Set<RoleKey>([
    ...CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS,
    ...CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS
  ])
);

const WRITE_ROLE_KEYS = new Set<string>(["finance_accountant", "finance_director"]);
const VOID_ROLE_KEYS = new Set<string>(["finance_director"]);
const FULL_VIEW_GLOBAL_SET = new Set<string>(CONTRACT_FULL_VIEW_GLOBAL_ROLE_KEYS);
const FULL_VIEW_PROJECT_SET = new Set<string>(CONTRACT_FULL_VIEW_PROJECT_ROLE_KEYS);

type Tx = Prisma.TransactionClient;

export interface ContractInvoiceReceiptWarning {
  code: "EXCEEDS_EFFECTIVE_CONTRACT_AMOUNT" | "DUPLICATE_INVOICE_NUMBER";
  message: string;
}

export interface ContractInvoiceReceiptAttachmentView {
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface ContractInvoiceReceiptReversalRefView {
  id: string;
  invoiceNumber: string | null;
  invoiceDate: string;
  amountCents: string;
}

export interface ContractInvoiceReceiptItemView {
  id: string;
  projectId: string;
  contractId: string;
  companyEntityId: string | null;
  entryKind: ContractInvoiceReceiptEntryKind;
  invoiceType: ContractInvoiceReceiptType;
  invoiceNumber: string | null;
  invoiceDate: string;
  amountCents: string;
  taxRateBps: number | null;
  taxAmountCents: string | null;
  sellerName: string | null;
  note: string | null;
  attachmentFileId: string | null;
  attachment: ContractInvoiceReceiptAttachmentView | null;
  reversesReceiptId: string | null;
  reversesReceipt: ContractInvoiceReceiptReversalRefView | null;
  reversedAmountCents: string;
  remainingReversibleCents: string;
  activeRedOffsetCount: number;
  status: "active" | "voided";
  canVoid: boolean;
  voidBlockedReason: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  voidedAt: string | null;
  voidedByUserId: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}

export interface ContractLegacyInvoiceItemView {
  id: string;
  issueDate: string;
  invoiceNumber: string | null;
  invoiceType: string;
  isRedInvoice: boolean;
  amountCents: string;
}

export interface ContractInvoiceReceiptLedgerView {
  contractId: string;
  projectId: string;
  isUpwardContract: boolean;
  isEligibleForReceipt: boolean;
  ineligibleReason: string | null;
  confirmedTakeoverId: string | null;
  effectiveContractAmountCents: string | null;
  historicalInvoicedCents: string;
  activeReceiptsNetCents: string;
  legacyInvoiceRecordCents: string;
  totalInvoicedCents: string;
  canCreate: boolean;
  canVoid: boolean;
  canEditHistoricalInvoiced: boolean;
  items: ContractInvoiceReceiptItemView[];
  legacyInvoices: ContractLegacyInvoiceItemView[];
}

export interface CreateContractInvoiceReceiptResult {
  receipt: ContractInvoiceReceiptItemView;
  warnings: ContractInvoiceReceiptWarning[];
  summary: {
    historicalInvoicedCents: string;
    activeReceiptsNetCents: string;
    legacyInvoiceRecordCents: string;
    totalInvoicedCents: string;
  };
}

export interface VoidContractInvoiceReceiptResult {
  receipt: ContractInvoiceReceiptItemView;
  summary: {
    historicalInvoicedCents: string;
    activeReceiptsNetCents: string;
    legacyInvoiceRecordCents: string;
    totalInvoicedCents: string;
  };
}

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function trimOrNull(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isUpwardContractVersion(
  version: Pick<ContractVersion, "signingSubjectType" | "draftData">
): boolean {
  if (version.signingSubjectType === "upward") return true;
  if (isHistoricalUpwardDraft(version.draftData)) return true;
  const draft = recordValue(version.draftData);
  if (draft.relationship === "upward") return true;
  const simpleForm = recordValue(draft.simpleForm);
  if (simpleForm.contractRelationship === "upward") return true;
  return false;
}

function resolveSnapshotCompanyEntityId(
  contract: Pick<Contract, "companyEntityId">,
  version: Pick<ContractVersion, "signingSubjectType" | "companyEntityIdSnapshot">
): string | null {
  if (version.signingSubjectType === "affiliate") {
    return null;
  }
  return trimOrNull(version.companyEntityIdSnapshot) ?? trimOrNull(contract.companyEntityId);
}

function isUncappedContractVersion(
  version: Pick<ContractVersion, "amountLimitType" | "draftData"> & {
    numericProtocolVersion?: number | null;
    amountYuan?: Prisma.Decimal | string | number | null;
  }
): boolean {
  if (version.amountLimitType === "unlimited" || version.amountLimitType === "uncapped") {
    return true;
  }
  if (
    version.numericProtocolVersion === 2 &&
    (version.amountYuan === null || version.amountYuan === undefined)
  ) {
    return true;
  }
  const draft = recordValue(version.draftData);
  const simpleForm = recordValue(draft.simpleForm);
  return simpleForm.amountNature === "uncapped";
}

function decimalYuanToCents(value: Prisma.Decimal | string | number | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  const dec = value instanceof Prisma.Decimal ? value : new Prisma.Decimal(String(value));
  return BigInt(dec.mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toFixed(0));
}

@Injectable()
export class ContractInvoiceReceiptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly audit: AuditService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly freeze?: OperationalWriteFreezeService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService
  ) {}

  private async acquireContractInvoiceLock(tx: Tx, contractId: string): Promise<void> {
    if (typeof tx.$queryRaw !== "function") return;
    await tx.$queryRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`contract-invoice:${contractId}`}, 0))::text AS "lockResult"`
    );
  }

  private async loadActorRoleContext(
    tx: Tx,
    projectId: string,
    actorUserId: string
  ): Promise<{
    visible: boolean;
    globalRoleKeys: RoleKey[];
    projectRoleKeys: RoleKey[];
    effectiveRoles: RoleKey[];
    isSuperAdminOnly: boolean;
  }> {
    const [visibleProjectIds, scopes, isSuperAdmin] = await Promise.all([
      this.visibility.visibleProjectIdsInTransaction(tx, actorUserId),
      this.visibility.effectiveRoleScopesInTransaction(tx, actorUserId, projectId),
      isActiveSuperAdmin(tx, actorUserId)
    ]);
    const effectiveRoles = Array.from(
      new Set<RoleKey>([...scopes.globalRoleKeys, ...scopes.projectRoleKeys])
    );
    const nonAdminRoles = effectiveRoles.filter((role) => role !== "super_admin");
    return {
      visible: visibleProjectIds.includes(projectId),
      globalRoleKeys: scopes.globalRoleKeys,
      projectRoleKeys: scopes.projectRoleKeys,
      effectiveRoles,
      isSuperAdminOnly: isSuperAdmin && nonAdminRoles.length === 0
    };
  }

  private hasFullViewPermission(ctx: {
    visible: boolean;
    globalRoleKeys: RoleKey[];
    projectRoleKeys: RoleKey[];
  }): boolean {
    if (!ctx.visible) return false;
    return (
      ctx.globalRoleKeys.some((role) => FULL_VIEW_GLOBAL_SET.has(role)) ||
      ctx.projectRoleKeys.some((role) => FULL_VIEW_PROJECT_SET.has(role))
    );
  }

  private hasWritePermission(ctx: {
    visible: boolean;
    effectiveRoles: RoleKey[];
    isSuperAdminOnly: boolean;
  }): boolean {
    if (!ctx.visible || ctx.isSuperAdminOnly) return false;
    return ctx.effectiveRoles.some((role) => WRITE_ROLE_KEYS.has(role));
  }

  private hasVoidPermission(ctx: {
    visible: boolean;
    effectiveRoles: RoleKey[];
    isSuperAdminOnly: boolean;
  }): boolean {
    if (!ctx.visible || ctx.isSuperAdminOnly) return false;
    return ctx.effectiveRoles.some((role) => VOID_ROLE_KEYS.has(role));
  }

  private async loadContractAndEffectiveVersion(
    tx: Tx,
    contractId: string
  ): Promise<{ contract: Contract; effectiveVersion: ContractVersion | null }> {
    const contract = await tx.contract.findUnique({ where: { id: contractId } });
    if (!contract) {
      throw new NotFoundException("未找到该合同");
    }
    const effectiveVersion = await tx.contractVersion.findFirst({
      where: { contractId: contract.id, status: "effective" },
      orderBy: [{ versionNo: "desc" }]
    });
    return { contract, effectiveVersion };
  }

  private async computeEffectiveContractAmountCents(
    tx: Tx,
    contractId: string,
    effectiveVersion: ContractVersion | null
  ): Promise<bigint | null> {
    if (!effectiveVersion || isUncappedContractVersion(effectiveVersion)) {
      return null;
    }
    let total =
      effectiveVersion.numericProtocolVersion === 2
        ? decimalYuanToCents(effectiveVersion.amountYuan)
        : BigInt(effectiveVersion.amountCents);
    if (typeof tx.contractSignedChange?.findMany === "function") {
      const signedChanges = await tx.contractSignedChange.findMany({
        where: { contractId, baseVersionId: effectiveVersion.id, status: "approved" },
        orderBy: [{ sequenceNo: "asc" }],
        select: { effectiveAmountYuan: true, amountDeltaYuan: true }
      });
      for (const change of signedChanges) {
        if (change.effectiveAmountYuan !== null && change.effectiveAmountYuan !== undefined) {
          total = decimalYuanToCents(change.effectiveAmountYuan);
        } else {
          total += decimalYuanToCents(change.amountDeltaYuan);
        }
      }
    }
    return total;
  }

  async listByContract(
    contractId: string,
    actorUserId: string
  ): Promise<ContractInvoiceReceiptLedgerView> {
    return this.prisma.$transaction(async (tx) => {
      const { contract, effectiveVersion } = await this.loadContractAndEffectiveVersion(
        tx,
        contractId
      );
      const roleCtx = await this.loadActorRoleContext(tx, contract.projectId, actorUserId);
      if (!this.hasFullViewPermission(roleCtx)) {
        throw new ForbiddenException("当前账号无权查看该合同的收票记录");
      }

      const isUpward = effectiveVersion ? isUpwardContractVersion(effectiveVersion) : false;
      let ineligibleReason: string | null = null;
      if (contract.voidedAt) {
        ineligibleReason = "合同已作废，不可登记收票";
      } else if (!effectiveVersion) {
        ineligibleReason = "合同尚未生效，暂不可登记收票";
      } else if (isUpward) {
        ineligibleReason = "对上合同不支持收票登记";
      }
      const isEligibleForReceipt = ineligibleReason === null;

      const [summaryMap, rows, legacyMap, effectiveContractAmountCents] = await Promise.all([
        summarizeContractInvoiceReceiptsByContractIds(tx, [contract.id]),
        tx.contractInvoiceReceipt.findMany({
          where: { contractId: contract.id },
          orderBy: [{ invoiceDate: "desc" }, { createdAt: "desc" }, { id: "desc" }]
        }),
        loadLegacyContractInvoicesByContractIds(tx, [contract.id]),
        this.computeEffectiveContractAmountCents(tx, contract.id, effectiveVersion)
      ]);

      const summary = summaryMap.get(contract.id)!;
      const legacyRows = legacyMap.get(contract.id) ?? [];

      const userIds = Array.from(
        new Set(
          rows
            .flatMap((row) => [row.createdByUserId, row.voidedByUserId])
            .filter((id): id is string => Boolean(id))
        )
      );
      const fileIds = Array.from(
        new Set(
          rows
            .map((row) => row.attachmentFileId)
            .filter((id): id is string => Boolean(id))
        )
      );

      const [users, files] = await Promise.all([
        userIds.length
          ? tx.user.findMany({
              where: { id: { in: userIds } },
              select: { id: true, name: true }
            })
          : Promise.resolve([]),
        fileIds.length
          ? tx.fileObject.findMany({
              where: { id: { in: fileIds } },
              select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
            })
          : Promise.resolve([])
      ]);

      const userNameById = new Map(users.map((u) => [u.id, u.name]));
      const fileById = new Map(files.map((f) => [f.id, f]));
      const rowById = new Map(rows.map((r) => [r.id, r]));

      const activeRedAbsByTargetId = new Map<string, bigint>();
      const activeRedCountByTargetId = new Map<string, number>();
      for (const row of rows) {
        if (row.status === "active" && row.entryKind === "red_offset" && row.reversesReceiptId) {
          activeRedAbsByTargetId.set(
            row.reversesReceiptId,
            (activeRedAbsByTargetId.get(row.reversesReceiptId) ?? 0n) + absBigInt(row.amountCents)
          );
          activeRedCountByTargetId.set(
            row.reversesReceiptId,
            (activeRedCountByTargetId.get(row.reversesReceiptId) ?? 0) + 1
          );
        }
      }

      const canCreate = isEligibleForReceipt && this.hasWritePermission(roleCtx);
      const canVoidRole = isEligibleForReceipt && this.hasVoidPermission(roleCtx);
      const canEditHistoricalInvoiced =
        !isUpward &&
        !contract.voidedAt &&
        summary.confirmedTakeoverId !== null &&
        this.hasWritePermission(roleCtx);

      const items: ContractInvoiceReceiptItemView[] = rows.map((row) => {
        const activeRedCount = activeRedCountByTargetId.get(row.id) ?? 0;
        const reversedAbs = activeRedAbsByTargetId.get(row.id) ?? 0n;
        const remainingReversible =
          row.status === "active" && row.entryKind === "receipt"
            ? row.amountCents > reversedAbs
              ? row.amountCents - reversedAbs
              : 0n
            : 0n;

        let voidBlockedReason: string | null = null;
        if (row.status !== "active") {
          voidBlockedReason = "该记录已作废";
        } else if (activeRedCount > 0) {
          voidBlockedReason = "存在关联的有效红冲记录，请先作废红冲单";
        } else if (summary.totalInvoicedCents - row.amountCents < 0n) {
          voidBlockedReason = "作废后合同累计净收票金额将小于 0，请先作废相关红冲记录";
        }

        const fileObj = row.attachmentFileId ? fileById.get(row.attachmentFileId) : undefined;
        const target = row.reversesReceiptId ? rowById.get(row.reversesReceiptId) : undefined;

        return {
          id: row.id,
          projectId: row.projectId,
          contractId: row.contractId,
          companyEntityId: row.companyEntityId,
          entryKind: row.entryKind as ContractInvoiceReceiptEntryKind,
          invoiceType: row.invoiceType as ContractInvoiceReceiptType,
          invoiceNumber: row.invoiceNumber,
          invoiceDate: formatUtcDateOnly(row.invoiceDate),
          amountCents: row.amountCents.toString(),
          taxRateBps: row.taxRateBps,
          taxAmountCents: row.taxAmountCents !== null ? row.taxAmountCents.toString() : null,
          sellerName: row.sellerName,
          note: row.note,
          attachmentFileId: row.attachmentFileId,
          attachment: fileObj
            ? {
                fileId: fileObj.id,
                originalName: fileObj.originalName,
                mimeType: fileObj.mimeType,
                sizeBytes: fileObj.sizeBytes
              }
            : null,
          reversesReceiptId: row.reversesReceiptId,
          reversesReceipt: target
            ? {
                id: target.id,
                invoiceNumber: target.invoiceNumber,
                invoiceDate: formatUtcDateOnly(target.invoiceDate),
                amountCents: target.amountCents.toString()
              }
            : null,
          reversedAmountCents: reversedAbs.toString(),
          remainingReversibleCents: remainingReversible.toString(),
          activeRedOffsetCount: activeRedCount,
          status: row.status as "active" | "voided",
          canVoid: canVoidRole && voidBlockedReason === null,
          voidBlockedReason: canVoidRole ? voidBlockedReason : null,
          createdByUserId: row.createdByUserId,
          createdByName: userNameById.get(row.createdByUserId) ?? "",
          createdAt: row.createdAt.toISOString(),
          voidedAt: row.voidedAt ? row.voidedAt.toISOString() : null,
          voidedByUserId: row.voidedByUserId,
          voidedByName: row.voidedByUserId ? (userNameById.get(row.voidedByUserId) ?? "") : null,
          voidReason: row.voidReason
        };
      });

      const legacyInvoices: ContractLegacyInvoiceItemView[] = legacyRows.map((row) => ({
        id: row.id,
        issueDate: formatUtcDateOnly(row.issueDate),
        invoiceNumber:
          trimOrNull(row.invoiceNumber) ??
          trimOrNull(row.externalIdentifier) ??
          trimOrNull(row.invoiceCode),
        invoiceType: row.invoiceType,
        isRedInvoice: row.isRedInvoice,
        amountCents: row.signedAmountCents.toString()
      }));

      return {
        contractId: contract.id,
        projectId: contract.projectId,
        isUpwardContract: isUpward,
        isEligibleForReceipt,
        ineligibleReason,
        confirmedTakeoverId: summary.confirmedTakeoverId,
        effectiveContractAmountCents:
          effectiveContractAmountCents !== null ? effectiveContractAmountCents.toString() : null,
        historicalInvoicedCents: summary.historicalInvoicedCents.toString(),
        activeReceiptsNetCents: summary.activeReceiptsNetCents.toString(),
        legacyInvoiceRecordCents: summary.legacyInvoiceRecordCents.toString(),
        totalInvoicedCents: summary.totalInvoicedCents.toString(),
        canCreate,
        canVoid: canVoidRole,
        canEditHistoricalInvoiced,
        items,
        legacyInvoices
      };
    });
  }

  async create(
    contractId: string,
    actorUserId: string,
    dto: CreateContractInvoiceReceiptDto
  ): Promise<CreateContractInvoiceReceiptResult> {
    const entryKind: ContractInvoiceReceiptEntryKind = dto.entryKind ?? "receipt";
    const invoiceType: ContractInvoiceReceiptType = dto.invoiceType ?? "vat_special";
    const invoiceDate = parseStrictDateOnlyUtc(dto.invoiceDate ?? "");
    if (!invoiceDate) {
      throw new BadRequestException("开票日期格式无效，请使用 YYYY-MM-DD");
    }
    const amountCents = parseSignedMoneyCentsInput(
      dto.amountCents,
      "含税金额",
      "含税金额格式不正确"
    );
    const note = trimOrNull(dto.note);
    const invoiceNumber = trimOrNull(dto.invoiceNumber);
    const sellerName = trimOrNull(dto.sellerName);
    const reversesReceiptId = trimOrNull(dto.reversesReceiptId);
    const attachmentFileId = trimOrNull(dto.attachmentFileId);

    if (entryKind === "receipt") {
      if (amountCents <= 0n) {
        throw new BadRequestException("正向收票登记金额必须大于 0");
      }
      if (reversesReceiptId) {
        throw new BadRequestException("正向收票登记不可指定被红冲原单");
      }
    } else {
      if (amountCents >= 0n) {
        throw new BadRequestException("红冲收票金额必须小于 0");
      }
      if (!note) {
        throw new BadRequestException("登记红冲收票时必须填写红冲原因说明");
      }
    }

    let taxRateBps: number | null = null;
    if (dto.taxRateBps !== undefined && dto.taxRateBps !== null) {
      if (!Number.isInteger(dto.taxRateBps) || dto.taxRateBps < 0 || dto.taxRateBps > 10000) {
        throw new BadRequestException("税率（基点）必须为 0 至 10000 之间的整数");
      }
      taxRateBps = dto.taxRateBps;
    }

    let taxAmountCents: bigint | null = null;
    if (dto.taxAmountCents !== undefined && dto.taxAmountCents !== null && dto.taxAmountCents !== "") {
      taxAmountCents = parseSignedMoneyCentsInput(
        dto.taxAmountCents,
        "税额",
        "税额格式不正确"
      );
      if (absBigInt(taxAmountCents) > absBigInt(amountCents)) {
        throw new BadRequestException("税额绝对值不能超过含税金额绝对值");
      }
      if (entryKind === "receipt" && taxAmountCents < 0n) {
        throw new BadRequestException("正向收票的税额不能为负数");
      }
      if (entryKind === "red_offset" && taxAmountCents > 0n) {
        throw new BadRequestException("红冲收票的税额不能为正数");
      }
    }

    return this.prisma.$transaction(async (tx) => {
      await this.acquireContractInvoiceLock(tx, contractId);

      const { contract, effectiveVersion } = await this.loadContractAndEffectiveVersion(
        tx,
        contractId
      );
      const roleCtx = await this.loadActorRoleContext(tx, contract.projectId, actorUserId);
      if (!this.hasWritePermission(roleCtx)) {
        throw new ForbiddenException("仅会计或财务主管可登记或红冲合同收票");
      }

      if (contract.voidedAt) {
        throw new BadRequestException("已作废合同不可登记收票");
      }
      if (!effectiveVersion) {
        throw new BadRequestException("仅已生效的合同可登记收票");
      }
      if (isUpwardContractVersion(effectiveVersion)) {
        throw new BadRequestException("对上合同不支持收票登记");
      }

      let targetReceipt: {
        id: string;
        invoiceNumber: string | null;
        invoiceDate: Date;
        amountCents: bigint;
      } | null = null;

      if (entryKind === "red_offset" && reversesReceiptId) {
        const target = await tx.contractInvoiceReceipt.findUnique({
          where: { id: reversesReceiptId }
        });
        if (
          !target ||
          target.contractId !== contract.id ||
          target.status !== "active" ||
          target.entryKind !== "receipt" ||
          target.amountCents <= 0n
        ) {
          throw new BadRequestException("指定的被红冲原收票单不存在、非同合同有效正向收票或已作废");
        }
        const existingRedOffsets = await tx.contractInvoiceReceipt.findMany({
          where: {
            contractId: contract.id,
            reversesReceiptId: target.id,
            status: "active",
            entryKind: "red_offset"
          },
          select: { amountCents: true }
        });
        const existingRedAbs = existingRedOffsets.reduce(
          (sum, row) => sum + absBigInt(row.amountCents),
          0n
        );
        if (existingRedAbs + absBigInt(amountCents) > target.amountCents) {
          throw new BadRequestException("关联红冲累计金额不能超过原收票单金额");
        }
        targetReceipt = {
          id: target.id,
          invoiceNumber: target.invoiceNumber,
          invoiceDate: target.invoiceDate,
          amountCents: target.amountCents
        };
      }

      const [summaryMap, effectiveContractAmountCents] = await Promise.all([
        summarizeContractInvoiceReceiptsByContractIds(tx, [contract.id]),
        this.computeEffectiveContractAmountCents(tx, contract.id, effectiveVersion)
      ]);
      const currentSummary = summaryMap.get(contract.id)!;
      const newTotalInvoicedCents = currentSummary.totalInvoicedCents + amountCents;
      const newActiveReceiptsNetCents = currentSummary.activeReceiptsNetCents + amountCents;

      if (entryKind === "red_offset" && newTotalInvoicedCents < 0n) {
        throw new BadRequestException("红冲后合同累计净收票金额不能小于 0");
      }

      let boundFile: ContractInvoiceReceiptAttachmentView | null = null;
      if (attachmentFileId) {
        await assertCanBindPrivateFileInTransaction(tx, {
          fileId: attachmentFileId,
          actorUserId
        });
        const fileObj = await tx.fileObject.findUnique({
          where: { id: attachmentFileId },
          select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
        });
        if (fileObj) {
          boundFile = {
            fileId: fileObj.id,
            originalName: fileObj.originalName,
            mimeType: fileObj.mimeType,
            sizeBytes: fileObj.sizeBytes
          };
        }
      }

      const warnings: ContractInvoiceReceiptWarning[] = [];
      if (
        entryKind === "receipt" &&
        effectiveContractAmountCents !== null &&
        effectiveContractAmountCents > 0n &&
        newTotalInvoicedCents > effectiveContractAmountCents
      ) {
        warnings.push({
          code: "EXCEEDS_EFFECTIVE_CONTRACT_AMOUNT",
          message: "本次登记后合同累计已收票金额已超过合同有效金额，请核对发票归属。"
        });
      }

      if (invoiceNumber) {
        const duplicate = await tx.contractInvoiceReceipt.findFirst({
          where: {
            contractId: contract.id,
            status: "active",
            invoiceNumber: { equals: invoiceNumber, mode: "insensitive" }
          },
          select: { id: true }
        });
        if (duplicate) {
          warnings.push({
            code: "DUPLICATE_INVOICE_NUMBER",
            message: `该合同下已存在相同发票号码（${invoiceNumber}）的有效收票记录，请注意核对是否重复登记。`
          });
        }
      }

      const companyEntityId = resolveSnapshotCompanyEntityId(contract, effectiveVersion);
      const created = await tx.contractInvoiceReceipt.create({
        data: {
          projectId: contract.projectId,
          contractId: contract.id,
          companyEntityId,
          entryKind,
          invoiceType,
          invoiceNumber,
          invoiceDate,
          amountCents,
          taxRateBps,
          taxAmountCents,
          sellerName,
          note,
          attachmentFileId,
          reversesReceiptId,
          status: "active",
          createdByUserId: actorUserId
        }
      });

      const actorUser = await tx.user.findUnique({
        where: { id: actorUserId },
        select: { name: true }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "contract.invoice_receipt.created",
        businessType: "contract_invoice_receipt",
        businessId: created.id,
        metadata: {
          projectId: contract.projectId,
          contractId: contract.id,
          contractCode: contract.code ?? contract.temporaryCode,
          companyEntityId,
          entryKind,
          invoiceType,
          invoiceNumber,
          invoiceDate: formatUtcDateOnly(created.invoiceDate),
          amountCents: created.amountCents.toString(),
          taxRateBps: created.taxRateBps,
          taxAmountCents: created.taxAmountCents !== null ? created.taxAmountCents.toString() : null,
          reversesReceiptId: created.reversesReceiptId,
          attachmentFileId: created.attachmentFileId,
          warnings: warnings.map((w) => w.code)
        }
      });

      const canVoidRole = this.hasVoidPermission(roleCtx);
      const canVoidCreated =
        canVoidRole && newTotalInvoicedCents - created.amountCents >= 0n;

      return {
        receipt: {
          id: created.id,
          projectId: created.projectId,
          contractId: created.contractId,
          companyEntityId: created.companyEntityId,
          entryKind: created.entryKind as ContractInvoiceReceiptEntryKind,
          invoiceType: created.invoiceType as ContractInvoiceReceiptType,
          invoiceNumber: created.invoiceNumber,
          invoiceDate: formatUtcDateOnly(created.invoiceDate),
          amountCents: created.amountCents.toString(),
          taxRateBps: created.taxRateBps,
          taxAmountCents:
            created.taxAmountCents !== null ? created.taxAmountCents.toString() : null,
          sellerName: created.sellerName,
          note: created.note,
          attachmentFileId: created.attachmentFileId,
          attachment: boundFile,
          reversesReceiptId: created.reversesReceiptId,
          reversesReceipt: targetReceipt
            ? {
                id: targetReceipt.id,
                invoiceNumber: targetReceipt.invoiceNumber,
                invoiceDate: formatUtcDateOnly(targetReceipt.invoiceDate),
                amountCents: targetReceipt.amountCents.toString()
              }
            : null,
          reversedAmountCents: "0",
          remainingReversibleCents:
            created.entryKind === "receipt" ? created.amountCents.toString() : "0",
          activeRedOffsetCount: 0,
          status: "active",
          canVoid: canVoidCreated,
          voidBlockedReason:
            canVoidRole && !canVoidCreated
              ? "作废后合同累计净收票金额将小于 0，请先作废相关红冲记录"
              : null,
          createdByUserId: created.createdByUserId,
          createdByName: actorUser?.name ?? "",
          createdAt: created.createdAt.toISOString(),
          voidedAt: null,
          voidedByUserId: null,
          voidedByName: null,
          voidReason: null
        },
        warnings,
        summary: {
          historicalInvoicedCents: currentSummary.historicalInvoicedCents.toString(),
          activeReceiptsNetCents: newActiveReceiptsNetCents.toString(),
          legacyInvoiceRecordCents: currentSummary.legacyInvoiceRecordCents.toString(),
          totalInvoicedCents: newTotalInvoicedCents.toString()
        }
      };
    });
  }

  async voidReceipt(
    contractId: string,
    receiptId: string,
    actorUserId: string,
    dto: VoidContractInvoiceReceiptDto
  ): Promise<VoidContractInvoiceReceiptResult> {
    const voidReason = trimOrNull(dto.voidReason);
    if (!voidReason) {
      throw new BadRequestException("请填写作废原因");
    }

    return this.prisma.$transaction(async (tx) => {
      await this.acquireContractInvoiceLock(tx, contractId);

      const { contract } = await this.loadContractAndEffectiveVersion(tx, contractId);
      const roleCtx = await this.loadActorRoleContext(tx, contract.projectId, actorUserId);
      if (!this.hasVoidPermission(roleCtx)) {
        throw new ForbiddenException("仅财务主管可作废合同收票记录");
      }

      const existing = await tx.contractInvoiceReceipt.findUnique({
        where: { id: receiptId }
      });
      if (!existing || existing.contractId !== contract.id) {
        throw new NotFoundException("未找到该合同收票记录");
      }
      if (existing.status !== "active") {
        throw new ConflictException("该收票记录已作废，不可重复操作");
      }

      const activeRedRefCount = await tx.contractInvoiceReceipt.count({
        where: {
          contractId: contract.id,
          reversesReceiptId: existing.id,
          status: "active"
        }
      });
      if (activeRedRefCount > 0) {
        throw new ConflictException("存在引用该收票单的有效红冲记录，请先作废关联红冲单");
      }

      const summaryMap = await summarizeContractInvoiceReceiptsByContractIds(tx, [contract.id]);
      const currentSummary = summaryMap.get(contract.id)!;
      const newTotalInvoicedCents = currentSummary.totalInvoicedCents - existing.amountCents;
      const newActiveReceiptsNetCents = currentSummary.activeReceiptsNetCents - existing.amountCents;

      if (newTotalInvoicedCents < 0n) {
        throw new ConflictException("作废该收票单后合同累计净收票金额将小于 0，请先作废相关红冲记录");
      }

      const now = new Date();
      // 仅更新 status/voidedAt/voidedByUserId/voidReason/updatedAt，严格满足 DB 不可变触发器
      const updated = await tx.contractInvoiceReceipt.update({
        where: { id: existing.id },
        data: {
          status: "voided",
          voidedAt: now,
          voidedByUserId: actorUserId,
          voidReason,
          updatedAt: now
        }
      });

      const [creator, voider] = await Promise.all([
        tx.user.findUnique({ where: { id: updated.createdByUserId }, select: { name: true } }),
        tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } })
      ]);

      await this.audit.record(tx, {
        actorUserId,
        action: "contract.invoice_receipt.voided",
        businessType: "contract_invoice_receipt",
        businessId: updated.id,
        metadata: {
          projectId: updated.projectId,
          contractId: updated.contractId,
          contractCode: contract.code ?? contract.temporaryCode,
          entryKind: updated.entryKind,
          amountCents: updated.amountCents.toString(),
          invoiceNumber: updated.invoiceNumber,
          voidReason
        }
      });

      return {
        receipt: {
          id: updated.id,
          projectId: updated.projectId,
          contractId: updated.contractId,
          companyEntityId: updated.companyEntityId,
          entryKind: updated.entryKind as ContractInvoiceReceiptEntryKind,
          invoiceType: updated.invoiceType as ContractInvoiceReceiptType,
          invoiceNumber: updated.invoiceNumber,
          invoiceDate: formatUtcDateOnly(updated.invoiceDate),
          amountCents: updated.amountCents.toString(),
          taxRateBps: updated.taxRateBps,
          taxAmountCents:
            updated.taxAmountCents !== null ? updated.taxAmountCents.toString() : null,
          sellerName: updated.sellerName,
          note: updated.note,
          attachmentFileId: updated.attachmentFileId,
          attachment: null,
          reversesReceiptId: updated.reversesReceiptId,
          reversesReceipt: null,
          reversedAmountCents: "0",
          remainingReversibleCents: "0",
          activeRedOffsetCount: 0,
          status: "voided",
          canVoid: false,
          voidBlockedReason: "该记录已作废",
          createdByUserId: updated.createdByUserId,
          createdByName: creator?.name ?? "",
          createdAt: updated.createdAt.toISOString(),
          voidedAt: updated.voidedAt ? updated.voidedAt.toISOString() : now.toISOString(),
          voidedByUserId: updated.voidedByUserId,
          voidedByName: voider?.name ?? "",
          voidReason: updated.voidReason
        },
        summary: {
          historicalInvoicedCents: currentSummary.historicalInvoicedCents.toString(),
          activeReceiptsNetCents: newActiveReceiptsNetCents.toString(),
          legacyInvoiceRecordCents: currentSummary.legacyInvoiceRecordCents.toString(),
          totalInvoicedCents: newTotalInvoicedCents.toString()
        }
      };
    });
  }

  async uploadAttachment(
    contractId: string,
    actorUserId: string,
    upload: DiskOrMemoryUploadedFile | undefined
  ) {
    const invalidFileError = () =>
      new BadRequestException("请上传有效的 PDF、JPG、PNG 或 WebP 发票附件");
    if (!upload || !this.files) throw invalidFileError();

    const cleanupTempUpload = async () => {
      if (upload.path) {
        await rm(upload.path, { force: true }).catch(() => undefined);
      }
    };

    const assertCanUpload = async () => {
      await this.prisma.$transaction(async (tx) => {
        const { contract, effectiveVersion } = await this.loadContractAndEffectiveVersion(
          tx,
          contractId
        );
        const roleCtx = await this.loadActorRoleContext(tx, contract.projectId, actorUserId);
        if (!this.hasWritePermission(roleCtx)) {
          throw new ForbiddenException("仅会计或财务主管可上传收票附件");
        }
        if (contract.voidedAt || !effectiveVersion || isUpwardContractVersion(effectiveVersion)) {
          throw new BadRequestException("当前合同状态不支持上传收票附件");
        }
      });
    };

    if (upload.path) {
      let validFile = false;
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await open(upload.path, "r");
        const stat = await handle.stat();
        const header = Buffer.alloc(512);
        const { bytesRead } = await handle.read(header, 0, 512, 0);
        validFile =
          stat.isFile() &&
          stat.size === upload.size &&
          isContractCounterpartyScan(upload.mimetype, header.subarray(0, bytesRead));
      } catch {
        validFile = false;
      } finally {
        await handle?.close().catch(() => undefined);
      }
      if (!validFile) {
        await cleanupTempUpload();
        throw invalidFileError();
      }
      try {
        this.freeze?.assertCanWrite("files");
        await assertCanUpload();
      } catch (error) {
        await cleanupTempUpload();
        throw error;
      }
      const uploaded = await this.files.uploadPrivateFileFromTempFile({
        originalName: normalizeUploadedOriginalName(upload.originalname),
        mimeType: upload.mimetype,
        sizeBytes: upload.size,
        uploadedByUserId: actorUserId,
        tempFilePath: upload.path
      });
      return {
        fileId: uploaded.id,
        originalName: uploaded.originalName,
        mimeType: uploaded.mimeType,
        sizeBytes: uploaded.sizeBytes,
        createdAt: uploaded.createdAt.toISOString()
      };
    }

    if (
      !upload.buffer ||
      upload.size !== upload.buffer.length ||
      !isContractCounterpartyScan(upload.mimetype, upload.buffer)
    ) {
      throw invalidFileError();
    }
    this.freeze?.assertCanWrite("files");
    await assertCanUpload();
    const uploaded = await this.files.uploadPrivateFile({
      originalName: normalizeUploadedOriginalName(upload.originalname),
      mimeType: upload.mimetype,
      sizeBytes: upload.size,
      uploadedByUserId: actorUserId,
      buffer: upload.buffer
    });
    return {
      fileId: uploaded.id,
      originalName: uploaded.originalName,
      mimeType: uploaded.mimeType,
      sizeBytes: uploaded.sizeBytes,
      createdAt: uploaded.createdAt.toISOString()
    };
  }

  async readAttachment(contractId: string, receiptId: string, actorUserId: string) {
    if (!this.files) {
      throw new NotFoundException("附件服务暂不可用");
    }
    const result = await this.prisma.$transaction(async (tx) => {
      const { contract } = await this.loadContractAndEffectiveVersion(tx, contractId);
      const roleCtx = await this.loadActorRoleContext(tx, contract.projectId, actorUserId);
      if (!this.hasFullViewPermission(roleCtx)) {
        throw new ForbiddenException("当前账号无权查看该合同的收票附件");
      }
      const receipt = await tx.contractInvoiceReceipt.findUnique({
        where: { id: receiptId }
      });
      if (!receipt || receipt.contractId !== contract.id || !receipt.attachmentFileId) {
        throw new NotFoundException("未找到该收票记录的附件");
      }
      const fileObj = await tx.fileObject.findUnique({
        where: { id: receipt.attachmentFileId }
      });
      if (!fileObj) {
        throw new NotFoundException("收票附件不存在或已清理");
      }
      const { buffer } = await this.files!.getFileBuffer(fileObj.id, tx);
      await this.audit.record(tx, {
        actorUserId,
        action: "contract.invoice_receipt.attachment.read",
        businessType: "contract_invoice_receipt",
        businessId: receipt.id,
        metadata: {
          projectId: receipt.projectId,
          contractId: receipt.contractId,
          fileId: fileObj.id,
          originalName: fileObj.originalName,
          sizeBytes: fileObj.sizeBytes
        }
      });
      return {
        buffer,
        fileName: fileObj.originalName,
        mimeType: fileObj.mimeType,
        sizeBytes: fileObj.sizeBytes
      };
    });
    if (this.downloadAnomalyMonitor) {
      void this.downloadAnomalyMonitor
        .recordDownloadAndInspect({
          actorUserId,
          fileCount: 1,
          totalBytes: result.sizeBytes ?? result.buffer.length,
          source: "file_download",
          targetLabel: result.fileName
        })
        .catch(() => undefined);
    }
    return result;
  }
}
