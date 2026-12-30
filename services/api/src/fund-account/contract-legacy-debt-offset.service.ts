import {
  canReadDraftRecord,
  filterVisibleDraftRecords,
  withDraftOwnerOnlyWhere
} from "../common/draft-visibility";
import {
  CLEARED_SIX_STATE_RETURN_FIELDS,
  canSixStateReviewTransition,
  initialSixStateReviewStatus,
  sixStateReviewStateAfterAction
} from "../common/six-state-review-lifecycle";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import {
  businessAmountFromLegacyCents,
  chinaDateOnly,
  requiredPastChinaDate,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import {
  COMPANY_ROLE_RESOLUTION_ERROR,
  CompanyRoleResolverService
} from "../auth/company-role-resolver.service";
import { isBridgedChangeSupplementCarrier } from "../contract/contract-supplement-convergence";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { PrismaService } from "../database/prisma.service";
import {
  isSerializationConflictError,
  runReadOnlyTransaction
} from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import {
  uploadMultipartPrivateFile,
  type DiskOrMemoryUploadedFile
} from "../file/uploaded-file";
import { parseMoneyCentsInput } from "../money/decimal-money";
import { bumpProjectLedgerWatermarks } from "../operating-projection/projection-snapshot-cache";
import {
  type CancelContractLegacyDebtOffsetDto,
  type ConfirmContractLegacyDebtOffsetDto,
  type ContractLegacyDebtOffsetSourceKind,
  type ContractLegacyDebtOffsetStatus,
  type ContractLegacyDebtOffsetSummaryQueryDto,
  type CreateContractLegacyDebtOffsetDto,
  type ListContractLegacyDebtOffsetsQueryDto,
  type ResubmitContractLegacyDebtOffsetDto,
  type ReturnContractLegacyDebtOffsetDto,
  type ReverseContractLegacyDebtOffsetDto,
  type UpdateContractLegacyDebtOffsetDraftDto,
  type WithdrawContractLegacyDebtOffsetDto
} from "./contract-legacy-debt-offset.dto";
import { nextDailySequentialCode } from "./fund-account-code";
import {
  FUND_RECEIPT_STATUS_LABELS,
  assertFundVoucherFileBindable
} from "./fund-receipt-opening-policy";
import { FundReceiptReviewNotificationService } from "./fund-receipt-review-notification.service";

const OFFSET_STATUS_LABELS: Readonly<Record<string, string>> = {
  ...FUND_RECEIPT_STATUS_LABELS,
  draft: "草稿"
};

type Tx = Prisma.TransactionClient;

const EFFECTIVE_SETTLEMENT_STATUSES = ["effective", "partially_paid", "paid"];

export const LEGACY_DEBT_OFFSET_SUBMIT_ROLES: readonly RoleKey[] = [
  "comprehensive_director",
  "comprehensive_staff",
  "contract_director",
  "contract_staff",
  "finance_staff",
  "finance_director"
];

export const LEGACY_DEBT_OFFSET_READ_ROLES: readonly RoleKey[] = [
  ...LEGACY_DEBT_OFFSET_SUBMIT_ROLES,
  "finance_accountant",
  "chairman",
  "general_manager",
  "deputy_general_manager"
];

export const LEGACY_DEBT_OFFSET_SOURCE_KIND_LABELS: Readonly<
  Record<ContractLegacyDebtOffsetSourceKind, string>
> = {
  inside_contract: "表内合同",
  outside_contract: "表外合同"
};

const OFFSET_DETAIL_INCLUDE = {
  project: { select: { id: true, code: true, name: true } },
  evidenceFile: {
    select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
  },
  createdBy: { select: { id: true, name: true } },
  confirmedBy: { select: { id: true, name: true } },
  returnedBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  reversedBy: { select: { id: true, name: true } }
} as const;

type OffsetRowWithRelations = Prisma.ContractLegacyDebtOffsetGetPayload<{
  include: typeof OFFSET_DETAIL_INCLUDE;
}>;

function parseYuanToCents(raw: string, fieldLabel: string): bigint {
  const text = raw?.trim();
  if (!text) throw new BadRequestException(`请填写${fieldLabel}`);
  if (!/^\d+(?:\.\d{1,2})?$/u.test(text)) {
    throw new BadRequestException(`${fieldLabel}请填写正数金额，最多保留两位小数`);
  }
  const [integerPart, fracPart = ""] = text.split(".");
  const cents = BigInt(integerPart) * 100n + BigInt(fracPart.padEnd(2, "0"));
  if (cents <= 0n) {
    throw new BadRequestException(`${fieldLabel}必须大于 0`);
  }
  return parseMoneyCentsInput(
    cents.toString(),
    fieldLabel,
    `${fieldLabel}格式不正确`
  );
}

function centsToYuanText(cents: bigint): string {
  return businessAmountFromLegacyCents(cents) ?? "0.0000";
}

function signedDecimalYuanToCents(
  value: Prisma.Decimal | string | number | null | undefined
): bigint {
  if (value === null || value === undefined) return 0n;
  const raw =
    typeof value === "object" && "toFixed" in value
      ? value.toFixed(4)
      : String(value).trim();
  if (!raw) return 0n;
  const negative = raw.startsWith("-");
  const unsigned = negative ? raw.slice(1) : raw;
  const [intPart = "0", fracPart = ""] = unsigned.split(".");
  const padded = fracPart.padEnd(4, "0").slice(0, 4);
  const tenThousandths = BigInt(intPart) * 10_000n + BigInt(padded);
  // Round half-up to cents
  const cents = (tenThousandths + 50n) / 100n;
  return negative ? -cents : cents;
}

function formatCentsReadable(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const intPart = abs / 100n;
  const fracPart = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}¥${intPart.toString()}.${fracPart}`;
}

export interface ContractSettlementCostPosition {
  confirmedSettledCents: bigint;
  confirmedOffsetCents: bigint;
  pendingOffsetCents: bigint;
  cashReturnOffsetCents: bigint;
  remainingOffsettableCents: bigint;
}

@Injectable()
export class ContractLegacyDebtOffsetService {
  private readonly roles: CompanyRoleResolverService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    @Optional() private readonly files?: FileService,
    @Optional()
    private readonly reviewNotifications?: FundReceiptReviewNotificationService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
  }

  async options(actorId: string, projectId?: string) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.requireSubmitRole(tx, actorId);
      const isFinanceDirector = roles.includes("finance_director");
      const projects = await tx.project.findMany({
        where: { isActive: true },
        select: { id: true, code: true, name: true },
        orderBy: { name: "asc" }
      });

      const normalizedProjectId = projectId?.trim() || null;
      if (!normalizedProjectId) {
        return {
          projects,
          project: null,
          insideContracts: [],
          outsideContracts: [],
          companies: [],
          directConfirmRequiresPassword: isFinanceDirector,
          canCreate: true
        };
      }

      const project = await tx.project.findFirst({
        where: { id: normalizedProjectId, isActive: true },
        select: { id: true, code: true, name: true }
      });
      if (!project) {
        throw new BadRequestException("所选项目不可用，请重新选择");
      }

      const [contracts, outsideFacts, participating, activeCompanies] =
        await Promise.all([
          tx.contract.findMany({
            where: { projectId: project.id, voidedAt: null },
            select: {
              id: true,
              code: true,
              temporaryCode: true,
              name: true,
              counterparty: true,
              contractTypeKey: true,
              companyEntityId: true,
              companyEntityName: true
            },
            orderBy: { createdAt: "desc" },
            take: 200
          }),
          tx.projectAffiliateContractFact.findMany({
            where: {
              projectId: project.id,
              status: "confirmed",
              entryKind: "original",
              voidedAt: null
            },
            select: {
              id: true,
              ledgerId: true,
              externalContractReference: true,
              counterpartyName: true,
              affiliateNameSnapshot: true
            },
            orderBy: { createdAt: "desc" },
            take: 200
          }),
          tx.projectParticipatingCompany.findMany({
            where: { projectId: project.id, endedAt: null },
            select: { companyEntityId: true, companyNameSnapshot: true },
            orderBy: { effectiveFrom: "asc" }
          }),
          tx.companyEntity.findMany({
            where: { isActive: true },
            select: { id: true, name: true },
            orderBy: { name: "asc" }
          })
        ]);

      const contractIds = contracts.map((c) => c.id);
      const effectiveVersions = contractIds.length
        ? await tx.contractVersion.findMany({
            where: { contractId: { in: contractIds }, status: "effective" },
            select: {
              contractId: true,
              versionNo: true,
              status: true,
              signingSubjectType: true,
              draftData: true,
              companyEntityIdSnapshot: true,
              companyEntityNameSnapshot: true,
              affiliateNameSnapshot: true
            },
            orderBy: [{ contractId: "asc" }, { versionNo: "desc" }]
          })
        : [];
      const effectiveVersionByContractId = new Map<
        string,
        (typeof effectiveVersions)[number]
      >();
      for (const version of effectiveVersions) {
        if (!effectiveVersionByContractId.has(version.contractId)) {
          effectiveVersionByContractId.set(version.contractId, version);
        }
      }

      const isExcludedContract = (
        contract: { contractTypeKey?: string | null },
        effectiveVersion: {
          draftData?: Prisma.JsonValue | null;
          status?: string | null;
        }
      ): boolean =>
        isHistoricalUpwardDraft(
          (effectiveVersion.draftData ?? null) as Prisma.JsonValue
        ) ||
        isBridgedChangeSupplementCarrier(contract, {
          draftData: effectiveVersion.draftData,
          status: effectiveVersion.status ?? "effective"
        });

      const insideRaw = contracts.flatMap((contract) => {
        const effectiveVersion = effectiveVersionByContractId.get(contract.id);
        if (
          !effectiveVersion ||
          effectiveVersion.signingSubjectType !== "our_company" ||
          isExcludedContract(contract, effectiveVersion)
        ) {
          return [];
        }
        return [
          {
            id: contract.id,
            code: contract.code ?? contract.temporaryCode ?? "",
            name: contract.name,
            counterparty: contract.counterparty,
            companyEntityId:
              contract.companyEntityId ??
              effectiveVersion.companyEntityIdSnapshot ??
              null,
            companyEntityName:
              contract.companyEntityName ??
              effectiveVersion.companyEntityNameSnapshot ??
              null
          }
        ];
      });

      const historicalOutsideRaw = contracts.flatMap((contract) => {
        const effectiveVersion = effectiveVersionByContractId.get(contract.id);
        if (
          !effectiveVersion ||
          effectiveVersion.signingSubjectType !== "affiliate" ||
          isExcludedContract(contract, effectiveVersion)
        ) {
          return [];
        }
        return [
          {
            selectionKey: `contract:${contract.id}`,
            recordType: "contract" as const,
            id: contract.id,
            code: contract.code ?? contract.temporaryCode ?? "",
            name: contract.name,
            counterparty: contract.counterparty,
            affiliateName: effectiveVersion.affiliateNameSnapshot ?? ""
          }
        ];
      });

      const insideContracts = await Promise.all(
        insideRaw.map(async (item) => {
          const pos = await this.computeContractCostPosition(tx, {
            contractId: item.id,
            affiliateContractFactId: null
          });
          return {
            ...item,
            settledCostYuan: centsToYuanText(pos.confirmedSettledCents),
            occupiedOffsetYuan: centsToYuanText(
              pos.confirmedOffsetCents +
                pos.pendingOffsetCents +
                pos.cashReturnOffsetCents
            ),
            remainingOffsettableYuan: centsToYuanText(
              pos.remainingOffsettableCents
            )
          };
        })
      );

      const outsideFactItems = await Promise.all(
        outsideFacts.map(async (fact) => {
          const pos = await this.computeContractCostPosition(tx, {
            contractId: null,
            affiliateContractFactId: fact.id
          });
          return {
            selectionKey: `affiliate_fact:${fact.id}`,
            recordType: "affiliate_fact" as const,
            id: fact.id,
            code: fact.externalContractReference,
            name: fact.externalContractReference,
            counterparty: fact.counterpartyName,
            affiliateName: fact.affiliateNameSnapshot,
            settledCostYuan: centsToYuanText(pos.confirmedSettledCents),
            occupiedOffsetYuan: centsToYuanText(
              pos.confirmedOffsetCents +
                pos.pendingOffsetCents +
                pos.cashReturnOffsetCents
            ),
            remainingOffsettableYuan: centsToYuanText(
              pos.remainingOffsettableCents
            )
          };
        })
      );

      const historicalOutsideItems = await Promise.all(
        historicalOutsideRaw.map(async (item) => {
          const pos = await this.computeContractCostPosition(tx, {
            contractId: item.id,
            affiliateContractFactId: null
          });
          return {
            ...item,
            settledCostYuan: centsToYuanText(pos.confirmedSettledCents),
            occupiedOffsetYuan: centsToYuanText(
              pos.confirmedOffsetCents +
                pos.pendingOffsetCents +
                pos.cashReturnOffsetCents
            ),
            remainingOffsettableYuan: centsToYuanText(
              pos.remainingOffsettableCents
            )
          };
        })
      );

      const companyMap = new Map<string, { id: string; name: string }>();
      for (const item of participating) {
        companyMap.set(item.companyEntityId, {
          id: item.companyEntityId,
          name: item.companyNameSnapshot
        });
      }
      for (const company of activeCompanies) {
        if (!companyMap.has(company.id)) {
          companyMap.set(company.id, company);
        }
      }

      return {
        projects,
        project,
        insideContracts,
        outsideContracts: [...outsideFactItems, ...historicalOutsideItems],
        companies: [...companyMap.values()],
        directConfirmRequiresPassword: isFinanceDirector,
        canCreate: true
      };
    });
  }

  async list(actorId: string, query: ListContractLegacyDebtOffsetsQueryDto) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.resolveOptionalReadRoles(tx, actorId);
      if (!roles) {
        return {
          items: [],
          summary: {
            confirmedCount: 0,
            pendingCount: 0,
            totalConfirmedAmountCents: "0",
            totalConfirmedAmountYuan: "0.0000",
            totalPendingAmountCents: "0",
            totalPendingAmountYuan: "0.0000",
            bySupplier: [],
            byLegacyProject: []
          },
          canCreate: false,
          isFinanceDirector: false
        };
      }
      const includeReversed = query.includeReversed !== "false";
      const statusWhere = query.status
        ? !includeReversed && query.status === "reversed"
          ? { in: [] as string[] }
          : query.status
        : includeReversed
          ? undefined
          : { not: "reversed" };

      const supplierFilter = query.supplierName?.trim();
      const legacyProjectFilter = query.legacyProjectName?.trim();

      const rawRows = await tx.contractLegacyDebtOffset.findMany({
        where: withDraftOwnerOnlyWhere(
          {
            ...(query.projectId?.trim() ? { projectId: query.projectId.trim() } : {}),
            ...(query.contractId?.trim() ? { contractId: query.contractId.trim() } : {}),
            ...(query.affiliateContractFactId?.trim()
              ? { affiliateContractFactId: query.affiliateContractFactId.trim() }
              : {}),
            ...(supplierFilter
              ? { supplierName: { contains: supplierFilter, mode: "insensitive" } }
              : {}),
            ...(legacyProjectFilter
              ? {
                  legacyProjectName: {
                    contains: legacyProjectFilter,
                    mode: "insensitive"
                  }
                }
              : {}),
            ...(statusWhere !== undefined ? { status: statusWhere } : {})
          },
          actorId,
          { ownerFields: ["createdByUserId"] }
        ) as Prisma.ContractLegacyDebtOffsetWhereInput,
        include: OFFSET_DETAIL_INCLUDE,
        orderBy: [{ occurredOn: "desc" }, { createdAt: "desc" }],
        take: 300
      });
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId: actorId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.createdByUserId]
      });

      const items = rows.map((row) => this.formatRowView(row, actorId, roles));

      let totalConfirmedCents = 0n;
      let totalPendingCents = 0n;
      let confirmedCount = 0;
      let pendingCount = 0;
      const bySupplierMap = new Map<
        string,
        { supplierName: string; count: number; totalCents: bigint }
      >();
      const byLegacyProjectMap = new Map<
        string,
        { legacyProjectName: string; count: number; totalCents: bigint }
      >();

      for (const row of rows) {
        if (row.status === "pending_review") {
          pendingCount += 1;
          totalPendingCents += row.amountCents;
        }
        if (row.status === "confirmed") {
          confirmedCount += 1;
          totalConfirmedCents += row.amountCents;
          const supplierEntry = bySupplierMap.get(row.supplierName) ?? {
            supplierName: row.supplierName,
            count: 0,
            totalCents: 0n
          };
          supplierEntry.count += 1;
          supplierEntry.totalCents += row.amountCents;
          bySupplierMap.set(row.supplierName, supplierEntry);

          const legacyEntry = byLegacyProjectMap.get(row.legacyProjectName) ?? {
            legacyProjectName: row.legacyProjectName,
            count: 0,
            totalCents: 0n
          };
          legacyEntry.count += 1;
          legacyEntry.totalCents += row.amountCents;
          byLegacyProjectMap.set(row.legacyProjectName, legacyEntry);
        }
      }

      const bySupplier = [...bySupplierMap.values()]
        .sort((a, b) => (b.totalCents > a.totalCents ? 1 : b.totalCents < a.totalCents ? -1 : 0))
        .map((entry) => ({
          supplierName: entry.supplierName,
          count: entry.count,
          totalAmountCents: entry.totalCents.toString(),
          totalAmountYuan: centsToYuanText(entry.totalCents)
        }));

      const byLegacyProject = [...byLegacyProjectMap.values()]
        .sort((a, b) => (b.totalCents > a.totalCents ? 1 : b.totalCents < a.totalCents ? -1 : 0))
        .map((entry) => ({
          legacyProjectName: entry.legacyProjectName,
          count: entry.count,
          totalAmountCents: entry.totalCents.toString(),
          totalAmountYuan: centsToYuanText(entry.totalCents)
        }));

      return {
        items,
        summary: {
          confirmedCount,
          pendingCount,
          totalConfirmedAmountCents: totalConfirmedCents.toString(),
          totalConfirmedAmountYuan: centsToYuanText(totalConfirmedCents),
          totalPendingAmountCents: totalPendingCents.toString(),
          totalPendingAmountYuan: centsToYuanText(totalPendingCents),
          bySupplier,
          byLegacyProject
        },
        canCreate: roles.some((r) => LEGACY_DEBT_OFFSET_SUBMIT_ROLES.includes(r)),
        isFinanceDirector: roles.includes("finance_director")
      };
    });
  }

  async contractSummary(
    actorId: string,
    query: ContractLegacyDebtOffsetSummaryQueryDto
  ) {
    const contractId = query.contractId?.trim() || null;
    const affiliateContractFactId = query.affiliateContractFactId?.trim() || null;
    if (!contractId && !affiliateContractFactId) {
      throw new BadRequestException("请提供有效的合同编号");
    }
    if (contractId && affiliateContractFactId) {
      throw new BadRequestException("表内合同与表外合同台账编号不能同时传递");
    }

    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.requireReadRole(tx, actorId);
      const [position, rawRows] = await Promise.all([
        this.computeContractCostPosition(tx, {
          contractId,
          affiliateContractFactId
        }),
        tx.contractLegacyDebtOffset.findMany({
          where: withDraftOwnerOnlyWhere(
            contractId ? { contractId } : { affiliateContractFactId },
            actorId,
            { ownerFields: ["createdByUserId"] }
          ) as Prisma.ContractLegacyDebtOffsetWhereInput,
          include: OFFSET_DETAIL_INCLUDE,
          orderBy: [{ occurredOn: "desc" }, { createdAt: "desc" }],
          take: 100
        })
      ]);
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId: actorId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.createdByUserId]
      });

      const realProjectCostCents =
        position.confirmedSettledCents - position.confirmedOffsetCents;
      const confirmedCount = rows.filter((r) => r.status === "confirmed").length;
      const pendingCount = rows.filter((r) => r.status === "pending_review").length;

      return {
        contractId,
        affiliateContractFactId,
        paperSettledCents: position.confirmedSettledCents.toString(),
        paperSettledYuan: centsToYuanText(position.confirmedSettledCents),
        confirmedOffsetCents: position.confirmedOffsetCents.toString(),
        confirmedOffsetYuan: centsToYuanText(position.confirmedOffsetCents),
        pendingOffsetCents: position.pendingOffsetCents.toString(),
        pendingOffsetYuan: centsToYuanText(position.pendingOffsetCents),
        cashReturnOffsetCents: position.cashReturnOffsetCents.toString(),
        cashReturnOffsetYuan: centsToYuanText(position.cashReturnOffsetCents),
        realProjectCostCents: realProjectCostCents.toString(),
        realProjectCostYuan: centsToYuanText(realProjectCostCents),
        remainingOffsettableCents: position.remainingOffsettableCents.toString(),
        remainingOffsettableYuan: centsToYuanText(position.remainingOffsettableCents),
        confirmedCount,
        pendingCount,
        canCreate: roles.some((r) => LEGACY_DEBT_OFFSET_SUBMIT_ROLES.includes(r)),
        items: rows.map((row) => this.formatRowView(row, actorId, roles))
      };
    });
  }

  async detail(actorId: string, recordId: string) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的老项目旧欠抵扣核销编号");
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.requireReadRole(tx, actorId);
      const row = await tx.contractLegacyDebtOffset.findUnique({
        where: { id },
        include: OFFSET_DETAIL_INCLUDE
      });
      if (!row) throw new NotFoundException("老项目旧欠抵扣核销记录不存在");
      if (
        !canReadDraftRecord({
          status: row.status,
          actorUserId: actorId,
          ownerUserIds: [row.createdByUserId]
        })
      ) {
        throw new ForbiddenException("当前账号无权查看他人老项目旧欠抵扣草稿");
      }
      const position = await this.computeContractCostPosition(tx, {
        contractId: row.contractId,
        affiliateContractFactId: row.affiliateContractFactId
      });
      return {
        ...this.formatRowView(row, actorId, roles),
        contractCostPosition: {
          paperSettledYuan: centsToYuanText(position.confirmedSettledCents),
          confirmedOffsetYuan: centsToYuanText(position.confirmedOffsetCents),
          pendingOffsetYuan: centsToYuanText(position.pendingOffsetCents),
          cashReturnOffsetYuan: centsToYuanText(position.cashReturnOffsetCents),
          remainingOffsettableYuan: centsToYuanText(position.remainingOffsettableCents)
        }
      };
    });
  }

  async uploadEvidenceFile(
    actorId: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey?: string
  ) {
    if (!file) throw new BadRequestException("请选择要上传的老项目旧欠抵扣佐证文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");
    await runReadOnlyTransaction(this.prisma, async (tx) => {
      await this.requireSubmitRole(tx, actorId);
    });
    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async create(actorId: string, input: CreateContractLegacyDebtOffsetDto) {
    const normalized = this.normalizeCreateInput(input);
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          ...normalized,
          amountCents: normalized.amountCents.toString()
        })
      )
      .digest("hex");

    let noticeQueued = false;
    const run = (onlyReplay: boolean) =>
      this.prisma.$transaction(
        async (tx) => {
          noticeQueued = false;
          const roles = await this.requireSubmitRole(tx, actorId);

          const replay = await tx.contractLegacyDebtOffset.findUnique({
            where: { idempotencyKey: normalized.idempotencyKey },
            include: OFFSET_DETAIL_INCLUDE
          });
          if (replay) {
            if (
              replay.createdByUserId !== actorId ||
              replay.payloadFingerprint !== fingerprint
            ) {
              throw new ConflictException(
                "同一提交凭据不能用于不同的老项目旧欠抵扣核销单"
              );
            }
            return this.formatRowView(replay, actorId, roles);
          }
          if (onlyReplay) {
            throw new ConflictException(
              "老项目旧欠抵扣核销状态已变化，请保留原提交凭据核对"
            );
          }

          const isFinanceDirector = roles.includes("finance_director");
          if (isFinanceDirector) {
            if (!input.confirmationPassword?.trim()) {
              throw new BadRequestException(
                "财务主管本人提交老项目旧欠抵扣核销将直接生效，必须输入本人登录密码二次确认"
              );
            }
            await this.auth.confirmPassword(
              actorId,
              input.confirmationPassword,
              tx
            );
          }

          const project = await tx.project.findFirst({
            where: { id: normalized.projectId, isActive: true },
            select: { id: true, code: true, name: true }
          });
          if (!project) {
            throw new BadRequestException("所选新项目不可用，请重新选择");
          }

          const resolved = await this.resolveContractLink(
            tx,
            project.id,
            normalized
          );

          await this.lockTargetContract(tx, {
            contractId: resolved.contractId,
            affiliateContractFactId: resolved.affiliateContractFactId
          });
          await this.assertNonNegativeCostGuard(tx, {
            contractId: resolved.contractId,
            affiliateContractFactId: resolved.affiliateContractFactId,
            candidateAmountCents: normalized.amountCents
          });

          if (normalized.evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: normalized.evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "老项目旧欠抵扣核销"
            });
          }

          const code = await this.nextCode(tx, normalized.occurredOn);
          const now = new Date();
          const status = initialSixStateReviewStatus({
            directConfirm: isFinanceDirector
          });

          const record = await tx.contractLegacyDebtOffset.create({
            data: {
              id: randomUUID(),
              code,
              status,
              revision: 1,
              projectId: project.id,
              sourceKind: normalized.sourceKind,
              contractId: resolved.contractId,
              affiliateContractFactId: resolved.affiliateContractFactId,
              linkedCompanyEntityId: resolved.linkedCompanyEntityId,
              linkedCompanyNameSnapshot: resolved.linkedCompanyNameSnapshot,
              contractCodeSnapshot: resolved.contractCodeSnapshot,
              contractNameSnapshot: resolved.contractNameSnapshot,
              supplierName: resolved.supplierName,
              legacyProjectName: normalized.legacyProjectName,
              amountCents: normalized.amountCents,
              occurredOn: normalized.occurredOn,
              evidenceReference: normalized.evidenceReference,
              evidenceFileId: normalized.evidenceFileId,
              note: normalized.note,
              createdByUserId: actorId,
              confirmedAt: isFinanceDirector ? now : null,
              confirmedByUserId: isFinanceDirector ? actorId : null,
              reviewNote: isFinanceDirector
                ? "财务主管经本人登录密码二次确认直接核销生效"
                : null,
              idempotencyKey: normalized.idempotencyKey,
              payloadFingerprint: fingerprint
            },
            include: OFFSET_DETAIL_INCLUDE
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: isFinanceDirector
              ? "contract_legacy_debt_offset.create_direct_confirm"
              : "contract_legacy_debt_offset.submit",
            businessType: "contract_legacy_debt_offset",
            businessId: record.id,
            metadata: {
              code: record.code,
              status: record.status,
              projectId: record.projectId,
              sourceKind: record.sourceKind,
              contractId: record.contractId,
              affiliateContractFactId: record.affiliateContractFactId,
              linkedCompanyEntityId: record.linkedCompanyEntityId,
              supplierName: record.supplierName,
              legacyProjectName: record.legacyProjectName,
              amountCents: record.amountCents.toString(),
              occurredOn: record.occurredOn,
              evidenceFileId: record.evidenceFileId,
              directConfirm: isFinanceDirector
            }
          });

          if (record.status === "confirmed" && record.confirmedAt) {
            await bumpProjectLedgerWatermarks(tx, [record.projectId]);
          }

          if (record.status === "pending_review" && this.reviewNotifications) {
            noticeQueued = await this.reviewNotifications.queuePendingReview(
              tx,
              {
                reviewKind: "contract_legacy_debt_offset",
                businessId: record.id,
                revision: record.revision,
                actorUserId: actorId
              }
            );
          }

          return this.formatRowView(record, actorId, roles);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      );

    try {
      const result = await run(false);
      if (noticeQueued) void this.reviewNotifications?.afterCommit();
      return result;
    } catch (error) {
      if (
        (error instanceof Prisma.PrismaClientKnownRequestError &&
          ["P2002", "P2034"].includes(error.code)) ||
        isSerializationConflictError(error)
      ) {
        const result = await run(true);
        if (noticeQueued) void this.reviewNotifications?.afterCommit();
        return result;
      }
      throw error;
    }
  }

  async confirm(
    actorId: string,
    recordId: string,
    input: ConfirmContractLegacyDebtOffsetDto
  ) {
    const id = recordId.trim();
    const reviewNote = input.reviewNote?.trim() ?? "";
    if (!id || !reviewNote) {
      throw new BadRequestException("请填写财务主管复核意见");
    }

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException(
            "只有财务主管可以复核确认老项目旧欠抵扣核销单"
          );
        }
        await this.lockOffsetRecord(tx, id);
        const existing = await tx.contractLegacyDebtOffset.findUnique({
          where: { id }
        });
        if (!existing) {
          throw new NotFoundException("老项目旧欠抵扣核销记录不存在");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "confirm",
          "只有待财务主管复核状态的核销记录可以复核确认"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再复核");
        }

        await this.lockTargetContract(tx, {
          contractId: existing.contractId,
          affiliateContractFactId: existing.affiliateContractFactId
        });
        await this.assertNonNegativeCostGuard(tx, {
          contractId: existing.contractId,
          affiliateContractFactId: existing.affiliateContractFactId,
          candidateAmountCents: existing.amountCents,
          excludeOffsetId: existing.id
        });

        const now = new Date();
        const updated = await tx.contractLegacyDebtOffset.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            confirmedAt: now,
            confirmedByUserId: actorId,
            reviewNote
          },
          include: OFFSET_DETAIL_INCLUDE
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "contract_legacy_debt_offset.confirm",
          businessType: "contract_legacy_debt_offset",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            reviewNote,
            amountCents: existing.amountCents.toString()
          }
        });

        await bumpProjectLedgerWatermarks(tx, [existing.projectId]);

        return this.formatRowView(updated, actorId, roles);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  }

  async returnRecord(
    actorId: string,
    recordId: string,
    input: ReturnContractLegacyDebtOffsetDto
  ) {
    const id = recordId.trim();
    const returnReason = input.returnReason?.trim() ?? "";
    if (!id || !returnReason) {
      throw new BadRequestException("请填写退回原因");
    }

    let noticeQueued = false;
    const result = await this.prisma.$transaction(
      async (tx) => {
        noticeQueued = false;
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException(
            "只有财务主管可以退回待复核的老项目旧欠抵扣核销单"
          );
        }
        await this.lockOffsetRecord(tx, id);
        const existing = await tx.contractLegacyDebtOffset.findUnique({
          where: { id }
        });
        if (!existing) {
          throw new NotFoundException("老项目旧欠抵扣核销记录不存在");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "return",
          "只有待财务主管复核状态的核销记录可以退回"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再处理");
        }

        const updated = await tx.contractLegacyDebtOffset.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            returnedAt: new Date(),
            returnedByUserId: actorId,
            returnReason
          },
          include: OFFSET_DETAIL_INCLUDE
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "contract_legacy_debt_offset.return",
          businessType: "contract_legacy_debt_offset",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            returnReason
          }
        });

        if (this.reviewNotifications) {
          noticeQueued = await this.reviewNotifications.queueReturned(tx, {
            reviewKind: "contract_legacy_debt_offset",
            businessId: existing.id,
            revision: existing.revision,
            recipientUserId: existing.createdByUserId,
            actorUserId: actorId
          });
        }

        return this.formatRowView(updated, actorId, roles);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async withdraw(
    actorId: string,
    recordId: string,
    input: WithdrawContractLegacyDebtOffsetDto = {}
  ) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的核销单编号");

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        await this.lockOffsetRecord(tx, id);
        const existing = await tx.contractLegacyDebtOffset.findUnique({
          where: { id }
        });
        if (!existing) {
          throw new NotFoundException("老项目旧欠抵扣核销记录不存在");
        }
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException(
            "仅原提交人可以撤回待复核的老项目旧欠抵扣核销单"
          );
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "withdraw",
          "只有待财务主管复核状态的核销记录允许撤回"
        );

        const reason = input.reason?.trim() || input.note?.trim() || null;

        const updated = await tx.contractLegacyDebtOffset.update({
          where: { id: existing.id },
          data: {
            status: nextStatus
          },
          include: OFFSET_DETAIL_INCLUDE
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "contract_legacy_debt_offset.withdraw",
          businessType: "contract_legacy_debt_offset",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            reason
          }
        });

        return this.formatRowView(updated, actorId, roles);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  }

  async updateDraft(
    actorId: string,
    recordId: string,
    input: UpdateContractLegacyDebtOffsetDraftDto
  ) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的核销单编号");
    const normalized = this.normalizeCommonFields(input);

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.requireSubmitRole(tx, actorId);
        await this.lockOffsetRecord(tx, id);
        const existing = await tx.contractLegacyDebtOffset.findUnique({
          where: { id }
        });
        if (!existing) {
          throw new NotFoundException("老项目旧欠抵扣核销记录不存在");
        }
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原提交人可以编辑老项目旧欠抵扣草稿");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "edit_draft",
          "只有草稿状态的核销单允许编辑保存草稿"
        );
        if (
          input.expectedRevision !== undefined &&
          existing.revision !== input.expectedRevision
        ) {
          throw new ConflictException("单据版本已变化，请刷新后重试");
        }

        const project = await tx.project.findFirst({
          where: { id: normalized.projectId, isActive: true },
          select: { id: true, code: true, name: true }
        });
        if (!project) {
          throw new BadRequestException("所选新项目不可用，请重新选择");
        }

        const resolved = await this.resolveContractLink(
          tx,
          project.id,
          normalized
        );

        await this.lockTargetContract(tx, {
          contractId: resolved.contractId,
          affiliateContractFactId: resolved.affiliateContractFactId
        });
        await this.assertNonNegativeCostGuard(tx, {
          contractId: resolved.contractId,
          affiliateContractFactId: resolved.affiliateContractFactId,
          candidateAmountCents: normalized.amountCents,
          excludeOffsetId: existing.id
        });

        if (normalized.evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: normalized.evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "老项目旧欠抵扣核销",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: {
              table: "ContractLegacyDebtOffset",
              id: existing.id
            }
          });
        }

        const fingerprint = createHash("sha256")
          .update(
            JSON.stringify({
              ...normalized,
              amountCents: normalized.amountCents.toString(),
              revision: existing.revision
            })
          )
          .digest("hex");

        const updated = await tx.contractLegacyDebtOffset.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            projectId: project.id,
            sourceKind: normalized.sourceKind,
            contractId: resolved.contractId,
            affiliateContractFactId: resolved.affiliateContractFactId,
            linkedCompanyEntityId: resolved.linkedCompanyEntityId,
            linkedCompanyNameSnapshot: resolved.linkedCompanyNameSnapshot,
            contractCodeSnapshot: resolved.contractCodeSnapshot,
            contractNameSnapshot: resolved.contractNameSnapshot,
            supplierName: resolved.supplierName,
            legacyProjectName: normalized.legacyProjectName,
            amountCents: normalized.amountCents,
            occurredOn: normalized.occurredOn,
            evidenceReference: normalized.evidenceReference,
            evidenceFileId: normalized.evidenceFileId,
            note: normalized.note,
            payloadFingerprint: fingerprint
          },
          include: OFFSET_DETAIL_INCLUDE
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "contract_legacy_debt_offset.update_draft",
          businessType: "contract_legacy_debt_offset",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            amountCents: normalized.amountCents.toString(),
            legacyProjectName: normalized.legacyProjectName
          }
        });

        return this.formatRowView(updated, actorId, roles);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  }

  async resubmit(
    actorId: string,
    recordId: string,
    input: ResubmitContractLegacyDebtOffsetDto
  ) {
    const id = recordId.trim();
    if (!id) throw new BadRequestException("请提供有效的核销单编号");
    const normalized = this.normalizeCommonFields(input);

    let noticeQueued = false;
    const result = await this.prisma.$transaction(
      async (tx) => {
        noticeQueued = false;
        const roles = await this.requireSubmitRole(tx, actorId);
        await this.lockOffsetRecord(tx, id);
        const existing = await tx.contractLegacyDebtOffset.findUnique({
          where: { id }
        });
        if (!existing) {
          throw new NotFoundException("老项目旧欠抵扣核销记录不存在");
        }
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原提交人可以修改重提核销单");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "resubmit",
          "只有草稿或已退回状态的核销单允许修改重提"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后重试");
        }

        const project = await tx.project.findFirst({
          where: { id: normalized.projectId, isActive: true },
          select: { id: true, code: true, name: true }
        });
        if (!project) {
          throw new BadRequestException("所选新项目不可用，请重新选择");
        }

        const resolved = await this.resolveContractLink(
          tx,
          project.id,
          normalized
        );

        await this.lockTargetContract(tx, {
          contractId: resolved.contractId,
          affiliateContractFactId: resolved.affiliateContractFactId
        });
        await this.assertNonNegativeCostGuard(tx, {
          contractId: resolved.contractId,
          affiliateContractFactId: resolved.affiliateContractFactId,
          candidateAmountCents: normalized.amountCents,
          excludeOffsetId: existing.id
        });

        if (normalized.evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: normalized.evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "老项目旧欠抵扣核销",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: {
              table: "ContractLegacyDebtOffset",
              id: existing.id
            }
          });
        }

        const nextRevision = existing.revision + 1;
        const fingerprint = createHash("sha256")
          .update(
            JSON.stringify({
              ...normalized,
              amountCents: normalized.amountCents.toString(),
              revision: nextRevision
            })
          )
          .digest("hex");

        const updated = await tx.contractLegacyDebtOffset.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            revision: nextRevision,
            projectId: project.id,
            sourceKind: normalized.sourceKind,
            contractId: resolved.contractId,
            affiliateContractFactId: resolved.affiliateContractFactId,
            linkedCompanyEntityId: resolved.linkedCompanyEntityId,
            linkedCompanyNameSnapshot: resolved.linkedCompanyNameSnapshot,
            contractCodeSnapshot: resolved.contractCodeSnapshot,
            contractNameSnapshot: resolved.contractNameSnapshot,
            supplierName: resolved.supplierName,
            legacyProjectName: normalized.legacyProjectName,
            amountCents: normalized.amountCents,
            occurredOn: normalized.occurredOn,
            evidenceReference: normalized.evidenceReference,
            evidenceFileId: normalized.evidenceFileId,
            note: normalized.note,
            ...CLEARED_SIX_STATE_RETURN_FIELDS,
            payloadFingerprint: fingerprint
          },
          include: OFFSET_DETAIL_INCLUDE
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "contract_legacy_debt_offset.resubmit",
          businessType: "contract_legacy_debt_offset",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: nextRevision,
            amountCents: normalized.amountCents.toString(),
            legacyProjectName: normalized.legacyProjectName
          }
        });

        if (this.reviewNotifications) {
          noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
            reviewKind: "contract_legacy_debt_offset",
            businessId: existing.id,
            revision: nextRevision,
            actorUserId: actorId
          });
        }

        return this.formatRowView(updated, actorId, roles);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async cancel(
    actorId: string,
    recordId: string,
    input: CancelContractLegacyDebtOffsetDto = {}
  ) {
    const id = recordId.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的核销单编号");
    }
    const cancelReason =
      input.cancelReason?.trim() ||
      input.reason?.trim() ||
      input.note?.trim() ||
      "发起人放弃核销草稿";

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.requireSubmitRole(tx, actorId);
        await this.lockOffsetRecord(tx, id);
        const existing = await tx.contractLegacyDebtOffset.findUnique({
          where: { id }
        });
        if (!existing) {
          throw new NotFoundException("老项目旧欠抵扣核销记录不存在");
        }
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原提交人可以作废放弃核销单");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "cancel",
          "只有草稿或已退回状态的核销单允许作废放弃"
        );
        if (
          input.expectedRevision !== undefined &&
          existing.revision !== input.expectedRevision
        ) {
          throw new ConflictException("单据版本已变化，请刷新后再操作");
        }

        const updated = await tx.contractLegacyDebtOffset.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            cancelledAt: new Date(),
            cancelledByUserId: actorId,
            cancelReason
          },
          include: OFFSET_DETAIL_INCLUDE
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "contract_legacy_debt_offset.cancel",
          businessType: "contract_legacy_debt_offset",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            cancelReason
          }
        });

        return this.formatRowView(updated, actorId, roles);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  }

  async reverse(
    actorId: string,
    recordId: string,
    input: ReverseContractLegacyDebtOffsetDto
  ) {
    const id = recordId.trim();
    const reversalReason = input.reversalReason?.trim() ?? "";
    const reversalIdempotencyKey = input.idempotencyKey?.trim() ?? "";
    if (!id || !reversalReason || !reversalIdempotencyKey) {
      throw new BadRequestException("请填写完整的冲销原因和提交凭据");
    }
    if (!input.confirmationPassword?.trim()) {
      throw new BadRequestException("冲销作废必须输入财务主管本人登录密码二次确认");
    }

    return this.prisma.$transaction(
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException(
            "老项目旧欠抵扣核销仅允许财务主管本人登录密码冲销作废"
          );
        }

        await this.lockOffsetRecord(tx, id);
        const existing = await tx.contractLegacyDebtOffset.findUnique({
          where: { id },
          include: OFFSET_DETAIL_INCLUDE
        });
        if (!existing) {
          throw new NotFoundException("老项目旧欠抵扣核销记录不存在");
        }
        if (
          existing.status === "reversed" &&
          existing.reversalIdempotencyKey === reversalIdempotencyKey &&
          existing.reversedByUserId === actorId
        ) {
          return this.formatRowView(existing, actorId, roles);
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "reverse",
          (status) =>
            status === "reversed"
              ? "该笔核销记录已冲销，无需重复操作"
              : "仅已生效核销记录支持冲销作废"
        );

        await this.auth.confirmPassword(actorId, input.confirmationPassword, tx);

        const now = new Date();
        const updated = await tx.contractLegacyDebtOffset.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            reversedAt: now,
            reversedByUserId: actorId,
            reversalReason,
            reversalIdempotencyKey
          },
          include: OFFSET_DETAIL_INCLUDE
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "contract_legacy_debt_offset.reverse",
          businessType: "contract_legacy_debt_offset",
          businessId: existing.id,
          metadata: {
            code: existing.code,
            projectId: existing.projectId,
            contractId: existing.contractId,
            affiliateContractFactId: existing.affiliateContractFactId,
            amountCents: existing.amountCents.toString(),
            reversalReason
          }
        });

        await bumpProjectLedgerWatermarks(tx, [existing.projectId]);

        return this.formatRowView(updated, actorId, roles);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  }

  private async lockOffsetRecord(tx: Tx, id: string) {
    if (typeof tx.$queryRaw !== "function") return;
    await tx.$queryRaw`SELECT "id" FROM public."ContractLegacyDebtOffset" WHERE "id" = ${id} FOR UPDATE`;
  }

  private async lockTargetContract(
    tx: Tx,
    target: { contractId: string | null; affiliateContractFactId: string | null }
  ) {
    if (typeof tx.$queryRaw !== "function") return;
    if (target.contractId) {
      await tx.$queryRaw`SELECT "id" FROM public."Contract" WHERE "id" = ${target.contractId} FOR UPDATE`;
    } else if (target.affiliateContractFactId) {
      await tx.$queryRaw`SELECT "id" FROM public."ProjectAffiliateContractFact" WHERE "id" = ${target.affiliateContractFactId} FOR UPDATE`;
    }
  }

  /**
   * Computes cumulative effective confirmed settlement cost and already-occupied
   * cost reductions (both ContractLegacyDebtOffset and ProjectCashReturnRegistration
   * with reduceOriginalCost=true) for a single target contract.
   */
  async computeContractCostPosition(
    tx: Tx,
    target: {
      contractId: string | null;
      affiliateContractFactId: string | null;
      excludeOffsetId?: string;
    }
  ): Promise<ContractSettlementCostPosition> {
    let confirmedSettledCents = 0n;
    const txOptional = tx as unknown as {
      settlement?: Prisma.TransactionClient["settlement"];
      signedContractSettlement?: Prisma.TransactionClient["signedContractSettlement"];
      contractTakeover?: Prisma.TransactionClient["contractTakeover"];
      projectAffiliateContractFact?: Prisma.TransactionClient["projectAffiliateContractFact"];
      projectAffiliateSettlementFact?: Prisma.TransactionClient["projectAffiliateSettlementFact"];
      contractLegacyDebtOffset?: Prisma.TransactionClient["contractLegacyDebtOffset"];
      projectCashReturnRegistration?: Prisma.TransactionClient["projectCashReturnRegistration"];
    };

    if (target.contractId) {
      const [settlements, signedSettlements, takeovers] = await Promise.all([
        typeof txOptional.settlement?.findMany === "function"
          ? txOptional.settlement.findMany({
              where: {
                contractId: target.contractId,
                status: { in: EFFECTIVE_SETTLEMENT_STATUSES },
                sourceType: { not: "historical_takeover" },
                sourceTakeoverId: null
              },
              select: {
                code: true,
                periodLabel: true,
                sourceType: true,
                sourceTakeoverId: true,
                amountCents: true
              }
            })
          : Promise.resolve([]),
        typeof txOptional.signedContractSettlement?.findMany === "function"
          ? txOptional.signedContractSettlement.findMany({
              where: {
                contractId: target.contractId,
                state: "confirmed"
              },
              select: { number: true, amountYuan: true }
            })
          : Promise.resolve([]),
        typeof txOptional.contractTakeover?.findMany === "function"
          ? txOptional.contractTakeover.findMany({
              where: {
                contractId: target.contractId,
                abandonedAt: null,
                activatedAt: { not: null }
              },
              select: { historicalSettledCents: true }
            })
          : Promise.resolve([])
      ]);

      const normalizeSettlementKey = (value: string | null | undefined): string | null => {
        if (typeof value !== "string") return null;
        const normalized = value.normalize("NFKC").replace(/\s+/gu, "").toUpperCase();
        return normalized.length > 0 ? normalized : null;
      };
      const seenSignedKeys = new Set<string>();
      for (const row of signedSettlements) {
        const key = normalizeSettlementKey(row.number);
        if (key) seenSignedKeys.add(key);
        confirmedSettledCents += signedDecimalYuanToCents(row.amountYuan);
      }
      for (const row of settlements) {
        if (row.sourceType === "historical_takeover" || row.sourceTakeoverId != null) {
          continue;
        }
        const codeKey = normalizeSettlementKey(row.code);
        const periodKey = normalizeSettlementKey(row.periodLabel);
        if (
          (codeKey && seenSignedKeys.has(codeKey)) ||
          (periodKey && seenSignedKeys.has(periodKey))
        ) {
          continue;
        }
        confirmedSettledCents += row.amountCents;
      }
      for (const row of takeovers) {
        confirmedSettledCents += row.historicalSettledCents;
      }
    } else if (target.affiliateContractFactId) {
      const fact =
        typeof txOptional.projectAffiliateContractFact?.findUnique === "function"
          ? await txOptional.projectAffiliateContractFact.findUnique({
              where: { id: target.affiliateContractFactId },
              select: { id: true, ledgerId: true, status: true, voidedAt: true }
            })
          : null;
      if (fact && fact.status === "confirmed" && !fact.voidedAt) {
        const [affiliateSettlements, outsideSignedSettlements] = await Promise.all([
          typeof txOptional.projectAffiliateSettlementFact?.findMany === "function"
            ? txOptional.projectAffiliateSettlementFact.findMany({
                where: {
                  contractLedgerId: fact.ledgerId,
                  status: "confirmed"
                },
                select: { amountCents: true, effectDirection: true, periodLabel: true }
              })
            : Promise.resolve([]),
          typeof txOptional.signedContractSettlement?.findMany === "function"
            ? txOptional.signedContractSettlement.findMany({
                where: {
                  contractKind: "outside_fact",
                  contractId: fact.ledgerId,
                  state: "confirmed"
                },
                select: { id: true, number: true, amountYuan: true }
              })
            : Promise.resolve([])
        ]);

        const normalizePeriodKey = (value: string | null | undefined): string | null => {
          if (typeof value !== "string") return null;
          const normalized = value.normalize("NFKC").replace(/\s+/gu, "").toUpperCase();
          return normalized.length > 0 ? normalized : null;
        };
        const legacyNetByPeriod = new Map<string, bigint>();
        for (const s of affiliateSettlements) {
          const delta = s.effectDirection === "decrease" ? -s.amountCents : s.amountCents;
          confirmedSettledCents += delta;
          const key = normalizePeriodKey((s as { periodLabel?: string | null }).periodLabel);
          if (key) {
            legacyNetByPeriod.set(key, (legacyNetByPeriod.get(key) ?? 0n) + delta);
          }
        }
        const seenLegacyPeriods = new Set<string>();
        for (const [key, net] of legacyNetByPeriod.entries()) {
          if (net !== 0n) seenLegacyPeriods.add(key);
        }
        const seenSignedIds = new Set<string>();
        for (const ss of outsideSignedSettlements) {
          const rowId = (ss as { id?: string }).id;
          if (rowId && seenSignedIds.has(rowId)) continue;
          if (rowId) seenSignedIds.add(rowId);
          const numberKey = normalizePeriodKey(ss.number);
          if (numberKey && seenLegacyPeriods.has(numberKey)) continue;
          confirmedSettledCents += signedDecimalYuanToCents(ss.amountYuan);
        }
      }
    }

    const contractWhere = target.contractId
      ? { contractId: target.contractId }
      : { affiliateContractFactId: target.affiliateContractFactId };

    const [offsets, cashReturns] = await Promise.all([
      typeof txOptional.contractLegacyDebtOffset?.findMany === "function"
        ? txOptional.contractLegacyDebtOffset.findMany({
            where: {
              ...contractWhere,
              status: { in: ["confirmed", "pending_review"] },
              ...(target.excludeOffsetId
                ? { id: { not: target.excludeOffsetId } }
                : {})
            },
            select: { status: true, amountCents: true }
          })
        : Promise.resolve([]),
      typeof txOptional.projectCashReturnRegistration?.findMany === "function"
        ? txOptional.projectCashReturnRegistration.findMany({
            where: {
              ...contractWhere,
              status: { in: ["confirmed", "pending_review"] },
              reduceOriginalCost: true
            },
            select: { grossReturnedAmountCents: true }
          })
        : Promise.resolve([])
    ]);

    let confirmedOffsetCents = 0n;
    let pendingOffsetCents = 0n;
    for (const row of offsets) {
      if (row.status === "confirmed") confirmedOffsetCents += row.amountCents;
      else if (row.status === "pending_review")
        pendingOffsetCents += row.amountCents;
    }

    let cashReturnOffsetCents = 0n;
    for (const row of cashReturns) {
      cashReturnOffsetCents += row.grossReturnedAmountCents;
    }

    const totalOccupied =
      confirmedOffsetCents + pendingOffsetCents + cashReturnOffsetCents;
    const remainingOffsettableCents =
      confirmedSettledCents > totalOccupied
        ? confirmedSettledCents - totalOccupied
        : 0n;

    return {
      confirmedSettledCents,
      confirmedOffsetCents,
      pendingOffsetCents,
      cashReturnOffsetCents,
      remainingOffsettableCents
    };
  }

  private async assertNonNegativeCostGuard(
    tx: Tx,
    params: {
      contractId: string | null;
      affiliateContractFactId: string | null;
      candidateAmountCents: bigint;
      excludeOffsetId?: string;
    }
  ): Promise<void> {
    const pos = await this.computeContractCostPosition(tx, {
      contractId: params.contractId,
      affiliateContractFactId: params.affiliateContractFactId,
      excludeOffsetId: params.excludeOffsetId
    });

    if (pos.confirmedSettledCents <= 0n) {
      throw new ConflictException({
        statusCode: 409,
        code: "LEGACY_DEBT_OFFSET_NO_SETTLED_COST",
        message:
          "该合同当前无已确认生效结算成本，无法登记老项目旧欠抵扣核销（防止产生负成本）"
      });
    }

    const totalOccupied =
      pos.confirmedOffsetCents +
      pos.pendingOffsetCents +
      pos.cashReturnOffsetCents;

    if (totalOccupied + params.candidateAmountCents > pos.confirmedSettledCents) {
      throw new ConflictException({
        statusCode: 409,
        code: "LEGACY_DEBT_OFFSET_EXCEEDS_SETTLED_COST",
        message: `防负成本拦截：本次抵扣金额（${formatCentsReadable(params.candidateAmountCents)}）加上本合同已确认/在途抵扣及现金回流冲减成本合计（${formatCentsReadable(totalOccupied)}），超过本合同累计已确认结算成本（${formatCentsReadable(pos.confirmedSettledCents)}），当前剩余可抵扣上限为 ${formatCentsReadable(pos.remainingOffsettableCents)}`
      });
    }
  }

  private normalizeCommonFields(input: {
    projectId: string;
    sourceKind: ContractLegacyDebtOffsetSourceKind;
    contractId?: string | null;
    affiliateContractFactId?: string | null;
    linkedCompanyEntityId?: string | null;
    supplierName?: string | null;
    legacyProjectName: string;
    amountYuan: string;
    occurredOn: string;
    evidenceReference: string;
    evidenceFileId?: string | null;
    note?: string | null;
  }) {
    const projectId = input.projectId?.trim();
    const legacyProjectName = input.legacyProjectName?.trim();
    const evidenceReference = input.evidenceReference?.trim();
    if (!projectId) throw new BadRequestException("请选择所属新项目");
    if (!legacyProjectName) {
      throw new BadRequestException("请填写所抵系统外老项目名称");
    }
    if (!evidenceReference) {
      throw new BadRequestException("请填写老项目旧欠抵扣核对依据说明");
    }
    try {
      requiredPastChinaDate(input.occurredOn, "核销发生日期");
    } catch {
      throw new BadRequestException(
        "核销发生日期请填写真实且不晚于北京时间今天的日期"
      );
    }

    const amountCents = parseYuanToCents(input.amountYuan, "抵扣核销金额");
    const contractId = input.contractId?.trim() || null;
    const affiliateContractFactId = input.affiliateContractFactId?.trim() || null;
    const linkedCompanyEntityId = input.linkedCompanyEntityId?.trim() || null;
    const supplierName = input.supplierName?.trim() || null;
    const evidenceFileId = input.evidenceFileId?.trim() || null;
    const note = input.note?.trim() || null;

    if (input.sourceKind === "inside_contract") {
      if (!contractId) {
        throw new BadRequestException("表内合同抵扣必须选择一份已生效表内合同");
      }
      if (affiliateContractFactId) {
        throw new BadRequestException("表内合同不能关联表外合同台账记录");
      }
    } else if (input.sourceKind === "outside_contract") {
      if (linkedCompanyEntityId) {
        throw new BadRequestException("表外合同不能关联我方主体公司");
      }
      if (
        (contractId && affiliateContractFactId) ||
        (!contractId && !affiliateContractFactId)
      ) {
        throw new BadRequestException("表外合同必须选择且仅选择一份表外合同记录");
      }
    }

    return {
      projectId,
      sourceKind: input.sourceKind,
      contractId,
      affiliateContractFactId,
      linkedCompanyEntityId,
      supplierName,
      legacyProjectName,
      amountCents,
      occurredOn: input.occurredOn,
      evidenceReference,
      evidenceFileId,
      note
    };
  }

  private normalizeCreateInput(input: CreateContractLegacyDebtOffsetDto) {
    const idempotencyKey = input.idempotencyKey?.trim();
    if (!idempotencyKey) {
      throw new BadRequestException("请保留原提交凭据后重试");
    }
    return {
      idempotencyKey,
      ...this.normalizeCommonFields(input)
    };
  }

  private async resolveContractLink(
    tx: Tx,
    projectId: string,
    normalized: ReturnType<ContractLegacyDebtOffsetService["normalizeCommonFields"]>
  ) {
    let contractId: string | null = null;
    let affiliateContractFactId: string | null = null;
    let linkedCompanyEntityId: string | null = null;
    let linkedCompanyNameSnapshot: string | null = null;
    let contractCodeSnapshot: string | null = null;
    let contractNameSnapshot: string | null = null;
    let supplierName: string | null = normalized.supplierName;

    if (normalized.sourceKind === "inside_contract") {
      const contract = await tx.contract.findFirst({
        where: { id: normalized.contractId!, projectId, voidedAt: null },
        select: {
          id: true,
          code: true,
          temporaryCode: true,
          name: true,
          counterparty: true,
          contractTypeKey: true,
          companyEntityId: true,
          companyEntityName: true
        }
      });
      if (!contract) {
        throw new BadRequestException("所选表内合同不存在、已作废或不属于本项目");
      }
      const effectiveVersion = await tx.contractVersion.findFirst({
        where: { contractId: contract.id, status: "effective" },
        orderBy: { versionNo: "desc" },
        select: {
          status: true,
          signingSubjectType: true,
          draftData: true,
          companyEntityIdSnapshot: true
        }
      });
      if (
        !effectiveVersion ||
        effectiveVersion.signingSubjectType !== "our_company" ||
        isHistoricalUpwardDraft(
          (effectiveVersion.draftData ?? null) as Prisma.JsonValue
        ) ||
        isBridgedChangeSupplementCarrier(contract, {
          draftData: effectiveVersion.draftData,
          status: effectiveVersion.status ?? "effective"
        })
      ) {
        throw new BadRequestException(
          "表内合同仅允许关联已生效的我方主体下游合同（不支持未生效草稿、对上合同、桥接补充协议载体或表外合同）"
        );
      }

      const resolvedContractCompanyId =
        contract.companyEntityId ??
        effectiveVersion.companyEntityIdSnapshot ??
        null;
      contractId = contract.id;
      contractCodeSnapshot = contract.code ?? contract.temporaryCode ?? null;
      contractNameSnapshot = contract.name;
      if (!supplierName) supplierName = contract.counterparty;

      if (
        normalized.linkedCompanyEntityId &&
        resolvedContractCompanyId &&
        normalized.linkedCompanyEntityId !== resolvedContractCompanyId
      ) {
        throw new BadRequestException("所选关联公司与关联合同的签约主体不一致");
      }
      linkedCompanyEntityId =
        normalized.linkedCompanyEntityId ?? resolvedContractCompanyId;

      if (linkedCompanyEntityId) {
        const company = await tx.companyEntity.findUnique({
          where: { id: linkedCompanyEntityId },
          select: { id: true, name: true, isActive: true }
        });
        if (!company || !company.isActive) {
          throw new BadRequestException("所选关联我方公司不可用，请重新选择");
        }
        linkedCompanyEntityId = company.id;
        linkedCompanyNameSnapshot = company.name;
      }
    } else {
      if (normalized.affiliateContractFactId) {
        const fact = await tx.projectAffiliateContractFact.findFirst({
          where: {
            id: normalized.affiliateContractFactId,
            projectId,
            status: "confirmed",
            voidedAt: null
          },
          select: {
            id: true,
            externalContractReference: true,
            counterpartyName: true
          }
        });
        if (!fact) {
          throw new BadRequestException("所选表外合同不存在、未确认或不属于本项目");
        }
        affiliateContractFactId = fact.id;
        contractCodeSnapshot = fact.externalContractReference;
        contractNameSnapshot = fact.externalContractReference;
        if (!supplierName) supplierName = fact.counterpartyName;
      } else if (normalized.contractId) {
        const contract = await tx.contract.findFirst({
          where: { id: normalized.contractId, projectId, voidedAt: null },
          select: {
            id: true,
            code: true,
            temporaryCode: true,
            name: true,
            counterparty: true,
            contractTypeKey: true
          }
        });
        if (!contract) {
          throw new BadRequestException("所选表外合同不存在、已作废或不属于本项目");
        }
        const effectiveVersion = await tx.contractVersion.findFirst({
          where: { contractId: contract.id, status: "effective" },
          orderBy: { versionNo: "desc" },
          select: {
            status: true,
            signingSubjectType: true,
            draftData: true
          }
        });
        if (
          !effectiveVersion ||
          effectiveVersion.signingSubjectType !== "affiliate" ||
          isHistoricalUpwardDraft(
            (effectiveVersion.draftData ?? null) as Prisma.JsonValue
          ) ||
          isBridgedChangeSupplementCarrier(contract, {
            draftData: effectiveVersion.draftData,
            status: effectiveVersion.status ?? "effective"
          })
        ) {
          throw new BadRequestException(
            "表外合同仅允许关联已生效的表外下游合同记录"
          );
        }
        contractId = contract.id;
        contractCodeSnapshot = contract.code ?? contract.temporaryCode ?? null;
        contractNameSnapshot = contract.name;
        if (!supplierName) supplierName = contract.counterparty;
      }
    }

    const finalSupplierName = supplierName?.trim();
    if (!finalSupplierName) {
      throw new BadRequestException("请填写供应商/班组名称");
    }

    return {
      contractId,
      affiliateContractFactId,
      linkedCompanyEntityId,
      linkedCompanyNameSnapshot,
      contractCodeSnapshot,
      contractNameSnapshot,
      supplierName: finalSupplierName
    };
  }

  private formatRowView(
    row: OffsetRowWithRelations,
    actorId: string,
    roles: readonly RoleKey[]
  ) {
    const status = row.status as ContractLegacyDebtOffsetStatus;
    const sourceKind = row.sourceKind as ContractLegacyDebtOffsetSourceKind;
    const isFinanceDirector = roles.includes("finance_director");

    return {
      id: row.id,
      code: row.code,
      status,
      statusLabel: OFFSET_STATUS_LABELS[status] ?? status,
      revision: row.revision,
      project: row.project,
      sourceKind,
      sourceKindLabel:
        LEGACY_DEBT_OFFSET_SOURCE_KIND_LABELS[sourceKind] ?? sourceKind,
      contractId: row.contractId,
      affiliateContractFactId: row.affiliateContractFactId,
      contractCodeSnapshot: row.contractCodeSnapshot,
      contractNameSnapshot: row.contractNameSnapshot,
      linkedCompanyEntityId: row.linkedCompanyEntityId,
      linkedCompanyNameSnapshot: row.linkedCompanyNameSnapshot,
      supplierName: row.supplierName,
      legacyProjectName: row.legacyProjectName,
      amountCents: row.amountCents.toString(),
      amountYuan: centsToYuanText(row.amountCents),
      occurredOn: row.occurredOn,
      evidenceReference: row.evidenceReference,
      evidenceFile: row.evidenceFile,
      note: row.note,
      createdByUserId: row.createdByUserId,
      createdByName: row.createdBy.name,
      createdAt: row.createdAt.toISOString(),
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      confirmedByName: row.confirmedBy?.name ?? null,
      reviewNote: row.reviewNote,
      returnedAt: row.returnedAt?.toISOString() ?? null,
      returnedByName: row.returnedBy?.name ?? null,
      returnReason: row.returnReason,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      cancelledByName: row.cancelledBy?.name ?? null,
      cancelReason: row.cancelReason,
      reversedAt: row.reversedAt?.toISOString() ?? null,
      reversedByName: row.reversedBy?.name ?? null,
      reversalReason: row.reversalReason,
      canConfirm: canSixStateReviewTransition(status, "confirm") && isFinanceDirector,
      canReturn: canSixStateReviewTransition(status, "return") && isFinanceDirector,
      canWithdraw: canSixStateReviewTransition(status, "withdraw") && row.createdByUserId === actorId,
      canEditDraft: canSixStateReviewTransition(status, "edit_draft") && row.createdByUserId === actorId,
      canResubmit: canSixStateReviewTransition(status, "resubmit") && row.createdByUserId === actorId,
      canCancel: canSixStateReviewTransition(status, "cancel") && row.createdByUserId === actorId,
      canReverse: canSixStateReviewTransition(status, "reverse") && isFinanceDirector
    };
  }

  private async nextCode(tx: Tx, occurredOn: string): Promise<string> {
    const dayTag =
      occurredOn.replaceAll("-", "") || chinaDateOnly().replaceAll("-", "");
    const prefix = `LD-${dayTag}-`;
    return nextDailySequentialCode(tx.contractLegacyDebtOffset, prefix);
  }

  private activeRoles(tx: Tx, actorId: string) {
    return this.roles
      .resolveActiveRoleScopesInTransaction(tx, actorId)
      .catch(() => {
        throw new ForbiddenException("当前账号缺少有效公司级岗位");
      });
  }

  private async requireSubmitRole(tx: Tx, actorId: string) {
    const roles = await this.activeRoles(tx, actorId);
    if (!roles.some((r) => LEGACY_DEBT_OFFSET_SUBMIT_ROLES.includes(r))) {
      throw new ForbiddenException(
        "老项目旧欠抵扣核销仅限综合部、合同部、出纳或财务主管办理"
      );
    }
    return roles;
  }

  private async resolveOptionalReadRoles(
    tx: Tx,
    actorId: string
  ): Promise<RoleKey[] | null> {
    let roles: RoleKey[];
    try {
      roles = await this.roles.resolveActiveRoleScopesInTransaction(tx, actorId);
    } catch (error) {
      if (error instanceof ForbiddenException) {
        return null;
      }
      if (
        error instanceof Error &&
        error.message === COMPANY_ROLE_RESOLUTION_ERROR
      ) {
        // CompanyRoleResolverService collapses both "no global positions" and DB
        // failures into COMPANY_ROLE_RESOLUTION_ERROR. Re-read directly without
        // catching DB errors so real faults propagate loudly.
        const user = await tx.user.findUnique({
          where: { id: actorId },
          select: { isActive: true }
        });
        if (!user?.isActive) {
          throw new ForbiddenException("当前账号缺少有效公司级岗位");
        }
        const globalAssignments = await tx.userPosition.findMany({
          where: { userId: actorId, projectId: null },
          select: { positionId: true }
        });
        if (globalAssignments.length === 0) {
          return null;
        }
      }
      throw error;
    }
    return roles.some((r) => LEGACY_DEBT_OFFSET_READ_ROLES.includes(r))
      ? roles
      : null;
  }

  private async requireReadRole(tx: Tx, actorId: string) {
    const roles = await this.activeRoles(tx, actorId);
    if (!roles.some((r) => LEGACY_DEBT_OFFSET_READ_ROLES.includes(r))) {
      throw new ForbiddenException("当前岗位无权查看老项目旧欠抵扣核销台账");
    }
    return roles;
  }
}
