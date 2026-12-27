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
  sumBusinessAmounts,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { isBridgedChangeSupplementCarrier } from "../contract/contract-supplement-convergence";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { PrismaService } from "../database/prisma.service";
import { isSerializationConflictError, runReadOnlyTransaction } from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import { FundReceiptReviewNotificationService } from "./fund-receipt-review-notification.service";
import { uploadMultipartPrivateFile, type DiskOrMemoryUploadedFile } from "../file/uploaded-file";
import { parseMoneyCentsInput } from "../money/decimal-money";
import { availableRegisteredBalance, RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import { invalidateProjectCloseForProjectCashReturn } from "../project-close-profit/project-close-impact-invalidation";
import {
  type CancelProjectCashReturnDto,
  type ConfirmProjectCashReturnDto,
  type ListProjectCashReturnsQueryDto,
  type ProjectCashReturnAttributionScope,
  type ProjectCashReturnSourceKind,
  type ProjectCashReturnStatus,
  type RegisterProjectCashReturnDto,
  type ResubmitProjectCashReturnDto,
  type ReturnProjectCashReturnDto,
  type ReverseProjectCashReturnDto,
  type UpdateProjectCashReturnDraftDto,
  type WithdrawProjectCashReturnDto
} from "./fund-account-cash-return.dto";
import {
  FUND_RECEIPT_OPENING_TREATMENT_LABELS,
  FUND_RECEIPT_READ_ROLES,
  FUND_RECEIPT_STATUS_LABELS,
  FUND_RECEIPT_WRITE_ROLES,
  allowedOpeningTreatmentsForActor,
  assertFundVoucherFileBindable,
  assertReceiptReversalAuthority,
  canActorReverseReceipt,
  isActivePublicCashCustodian,
  resolveReceiptCreateGovernance,
  validateReceiptOpeningDatePolicy,
  type FundReceiptOpeningTreatment,
  type FundReceiptStatus
} from "./fund-receipt-opening-policy";
import {
  POST_OPENING_CORRECTION_BLOCKED_MESSAGE,
  evaluatePostOpeningReceiptReversal,
  hasSubsequentConfirmedCorrection
} from "./fund-source-batch-occupancy";
import { assertPublicCashCustodian } from "./public-cash-custodian";
import { nextDailySequentialCode } from "./fund-account-code";

type Tx = Prisma.TransactionClient;

const EFFECTIVE_SETTLEMENT_STATUSES = ["effective", "partially_paid", "paid"];

export const PROJECT_CASH_RETURN_SOURCE_KIND_LABELS: Readonly<Record<ProjectCashReturnSourceKind, string>> = {
  inside_contract: "表内合同",
  outside_contract: "表外合同",
  other: "其他"
};

export const PROJECT_CASH_RETURN_ATTRIBUTION_SCOPE_LABELS: Readonly<Record<ProjectCashReturnAttributionScope, string>> = {
  project: "归属具体项目",
  company_pool: "多项目混池（公司统筹）"
};

const PROJECT_CASH_RETURN_STATUS_LABELS: Readonly<Record<ProjectCashReturnStatus, string>> = {
  ...FUND_RECEIPT_STATUS_LABELS,
  draft: "草稿"
};

function rejectedCashReturnWithoutWrite(message: string) {
  return new ConflictException({
    statusCode: 409,
    code: "PROJECT_CASH_RETURN_REJECTED_NO_WRITE",
    message
  });
}

function parseYuanToCents(raw: string, fieldLabel: string, allowZero = false): bigint {
  const text = raw?.trim();
  if (!text) throw new BadRequestException(`请填写${fieldLabel}`);
  if (!/^\d+(?:\.\d{1,2})?$/u.test(text)) {
    throw new BadRequestException(`${fieldLabel}请填写非负金额，最多保留两位小数`);
  }
  const [integerPart, fracPart = ""] = text.split(".");
  const cents = BigInt(integerPart) * 100n + BigInt(fracPart.padEnd(2, "0"));
  if (!allowZero && cents <= 0n) {
    throw new BadRequestException(`${fieldLabel}必须大于 0`);
  }
  return parseMoneyCentsInput(cents.toString(), fieldLabel, `${fieldLabel}格式不正确`);
}

function centsToYuanDecimal(cents: bigint): Prisma.Decimal {
  return new RegisteredBalanceDecimal(cents.toString()).div(100);
}

function centsToYuanText(cents: bigint): string {
  return businessAmountFromLegacyCents(cents) ?? "0.0000";
}

function buildSourceBatchLabel(
  attributionScope: ProjectCashReturnAttributionScope,
  sourceKind: ProjectCashReturnSourceKind,
  counterpartyName: string | null
): string {
  const prefix =
    attributionScope === "company_pool"
      ? "多项目混池现金回流·公司统筹"
      : `项目现金回流·${PROJECT_CASH_RETURN_SOURCE_KIND_LABELS[sourceKind]}`;
  if (!counterpartyName) return prefix;
  const trimmed = counterpartyName.trim();
  if (!trimmed) return prefix;
  const combined = `${prefix}·${trimmed}`;
  return combined.length <= 120 ? combined : combined.slice(0, 120);
}

type CashReturnRowWithRelations = Prisma.ProjectCashReturnRegistrationGetPayload<{
  include: {
    project: { select: { id: true; code: true; name: true } };
    evidenceFile: { select: { id: true; originalName: true; mimeType: true; sizeBytes: true } };
    registration: { select: { id: true; version: true; balanceYuan: true } };
    createdBy: { select: { id: true; name: true } };
    confirmedBy: { select: { id: true; name: true } };
    returnedBy: { select: { id: true; name: true } };
    cancelledBy: { select: { id: true; name: true } };
    reversedBy: { select: { id: true; name: true } };
  };
}>;

const CASH_RETURN_DETAIL_INCLUDE = {
  project: { select: { id: true, code: true, name: true } },
  evidenceFile: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
  registration: { select: { id: true, version: true, balanceYuan: true } },
  createdBy: { select: { id: true, name: true } },
  confirmedBy: { select: { id: true, name: true } },
  returnedBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  reversedBy: { select: { id: true, name: true } }
} as const;

@Injectable()
export class FundAccountCashReturnService {
  private readonly roles: CompanyRoleResolverService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly reviewNotifications?: FundReceiptReviewNotificationService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
  }

  async options(actorId: string, projectId?: string) {
    const normalizedProjectId = projectId?.trim() || null;
    return runReadOnlyTransaction(this.prisma, async tx => {
      const roles = await this.requireWriteRole(tx, actorId);
      const project = normalizedProjectId
        ? await tx.project.findFirst({
            where: { id: normalizedProjectId, isActive: true },
            select: { id: true, code: true, name: true }
          })
        : null;
      if (normalizedProjectId && !project) {
        throw new BadRequestException("所选项目不可用，请重新选择");
      }

      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        include: {
          publicCashCustody: { select: { currentCustodianId: true } },
          registrations: { orderBy: { version: "desc" }, take: 10 }
        }
      });
      const isCustodian = isActivePublicCashCustodian(
        roles,
        account?.publicCashCustody?.currentCustodianId,
        actorId
      );
      const needsCustodianSetup = Boolean(
        roles.includes("comprehensive_director") &&
        account &&
        !account.publicCashCustody?.currentCustodianId
      );
      const latestConfirmed = account?.registrations.find(row => row.status === "confirmed") ?? null;
      const pendingReview = Boolean(account?.registrations.some(row => row.status === "pending_review"));
      const hasAccountOpening = Boolean(account && latestConfirmed);

      const treatmentFlags = hasAccountOpening
        ? allowedOpeningTreatmentsForActor({
            accountKind: "public_cash",
            roles,
            isCustodian,
            currentBalanceKnown: latestConfirmed?.balanceYuan != null,
            hasPendingCorrection: pendingReview
          })
        : {
            allowedOpeningTreatments: [] as FundReceiptOpeningTreatment[],
            canRegisterPostOpening: false,
            canRegisterHistorical: false,
            directConfirmForHistorical: false,
            requiresPasswordForHistorical: false
          };

      if (!project) {
        const canRegister = treatmentFlags.canRegisterPostOpening || treatmentFlags.canRegisterHistorical;
        return {
          canRegister,
          project: null,
          publicCash: {
            accountId: account?.id ?? null,
            currentRegistrationId: latestConfirmed?.id ?? null,
            asOfDate: latestConfirmed?.asOfDate ?? null,
            balanceYuan: latestConfirmed?.balanceYuan?.toFixed(4) ?? null,
            pendingReview,
            isCustodian,
            needsCustodianSetup,
            canRegister,
            ...treatmentFlags
          },
          insideContracts: [],
          outsideContracts: [],
          companies: []
        };
      }

      const [contracts, outsideFacts, participating, activeCompanies] = await Promise.all([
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
          where: { projectId: project.id, status: "confirmed", entryKind: "original" },
          select: {
            id: true,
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

      const contractIds = contracts.map(contract => contract.id);
      const effectiveVersions = contractIds.length
        ? await tx.contractVersion.findMany({
            where: { contractId: { in: contractIds }, status: "effective" },
            select: {
              contractId: true,
              versionNo: true,
              status: true,
              signingSubjectType: true,
              settlementMode: true,
              draftData: true,
              companyEntityIdSnapshot: true,
              companyEntityNameSnapshot: true,
              affiliateNameSnapshot: true
            },
            orderBy: [{ contractId: "asc" }, { versionNo: "desc" }]
          })
        : [];
      const effectiveVersionByContractId = new Map<string, (typeof effectiveVersions)[number]>();
      for (const version of effectiveVersions) {
        if (!effectiveVersionByContractId.has(version.contractId)) {
          effectiveVersionByContractId.set(version.contractId, version);
        }
      }

      const effectiveContractIds = [...effectiveVersionByContractId.keys()];
      const txOptional = tx as unknown as {
        settlement?: Prisma.TransactionClient["settlement"];
        signedContractSettlement?: Prisma.TransactionClient["signedContractSettlement"];
        contractTakeover?: Prisma.TransactionClient["contractTakeover"];
      };
      const [effectiveSettlements, confirmedSignedSettlements, activeTakeovers] = effectiveContractIds.length
        ? await Promise.all([
            typeof txOptional.settlement?.findMany === "function"
              ? txOptional.settlement.findMany({
                  where: {
                    contractId: { in: effectiveContractIds },
                    status: { in: EFFECTIVE_SETTLEMENT_STATUSES }
                  },
                  select: { contractId: true }
                })
              : Promise.resolve([]),
            typeof txOptional.signedContractSettlement?.findMany === "function"
              ? txOptional.signedContractSettlement.findMany({
                  where: {
                    contractId: { in: effectiveContractIds },
                    state: "confirmed"
                  },
                  select: { contractId: true }
                })
              : Promise.resolve([]),
            typeof txOptional.contractTakeover?.findMany === "function"
              ? txOptional.contractTakeover.findMany({
                  where: {
                    contractId: { in: effectiveContractIds },
                    abandonedAt: null,
                    activatedAt: { not: null }
                  },
                  select: {
                    contractId: true,
                    historicalSettledCents: true,
                    historicalAdvancePaidCents: true,
                    historicalPaidCents: true
                  }
                })
              : Promise.resolve([])
          ])
        : [[], [], []];

      const settledContractIds = new Set<string>([
        ...effectiveSettlements.map(row => row.contractId),
        ...confirmedSignedSettlements.map(row => row.contractId)
      ]);
      const takeoverByContractId = new Map(
        activeTakeovers.map(row => [row.contractId, row])
      );

      const settlementFlagsFor = (contractId: string, settlementMode: string | null) => {
        const takeover = takeoverByContractId.get(contractId);
        const hasConfirmedSettlement =
          settledContractIds.has(contractId) ||
          Boolean(takeover && takeover.historicalSettledCents > 0n);
        const unsettledHistoricalAdvanceWarning = Boolean(
          takeover &&
          !hasConfirmedSettlement &&
          takeover.historicalSettledCents === 0n &&
          (takeover.historicalAdvancePaidCents > 0n ||
            (settlementMode === "settlement_required" && takeover.historicalPaidCents > 0n))
        );
        return { hasConfirmedSettlement, unsettledHistoricalAdvanceWarning };
      };

      const isExcludedContract = (
        contract: { contractTypeKey?: string | null },
        effectiveVersion: { draftData?: Prisma.JsonValue | null; status?: string | null }
      ): boolean =>
        isHistoricalUpwardDraft((effectiveVersion.draftData ?? null) as Prisma.JsonValue) ||
        isBridgedChangeSupplementCarrier(contract, {
          draftData: effectiveVersion.draftData,
          status: effectiveVersion.status ?? "effective"
        });

      // #665 fix: insideContracts strictly restricted to effective our_company downstream contracts
      // (excludes Option A historical upward contracts, bridged change-supplement carriers, affiliate contracts, and drafts),
      // falling back to ContractVersion.companyEntityIdSnapshot when Contract.companyEntityId is null.
      const insideContracts = contracts.flatMap(contract => {
        const effectiveVersion = effectiveVersionByContractId.get(contract.id);
        if (
          !effectiveVersion ||
          effectiveVersion.signingSubjectType !== "our_company" ||
          isExcludedContract(contract, effectiveVersion)
        ) {
          return [];
        }
        const companyEntityId = contract.companyEntityId ?? effectiveVersion.companyEntityIdSnapshot ?? null;
        const companyEntityName = contract.companyEntityName ?? effectiveVersion.companyEntityNameSnapshot ?? null;
        const flags = settlementFlagsFor(contract.id, effectiveVersion.settlementMode);
        return [{
          id: contract.id,
          code: contract.code ?? contract.temporaryCode ?? "",
          name: contract.name,
          counterparty: contract.counterparty,
          companyEntityId,
          companyEntityName,
          ...flags
        }];
      });

      // #665 fix: outsideContracts merges confirmed ProjectAffiliateContractFact AND effective Contract(signingSubjectType='affiliate')
      // while excluding Option A historical upward contracts and bridged change-supplement carriers.
      const affiliateContracts = contracts.flatMap(contract => {
        const effectiveVersion = effectiveVersionByContractId.get(contract.id);
        if (
          !effectiveVersion ||
          effectiveVersion.signingSubjectType !== "affiliate" ||
          isExcludedContract(contract, effectiveVersion)
        ) {
          return [];
        }
        const flags = settlementFlagsFor(contract.id, effectiveVersion.settlementMode);
        return [{
          id: contract.id,
          linkType: "affiliate_contract" as const,
          affiliateContractFactId: null as string | null,
          contractId: contract.id as string | null,
          code: contract.code ?? contract.temporaryCode ?? "",
          name: contract.name,
          counterpartyName: contract.counterparty,
          affiliateName: effectiveVersion.affiliateNameSnapshot ?? contract.companyEntityName ?? "",
          ...flags
        }];
      });

      const outsideContracts = [
        ...outsideFacts.map(fact => ({
          id: fact.id,
          linkType: "affiliate_fact" as const,
          affiliateContractFactId: fact.id as string | null,
          contractId: null as string | null,
          code: fact.externalContractReference,
          name: fact.externalContractReference,
          counterpartyName: fact.counterpartyName,
          affiliateName: fact.affiliateNameSnapshot,
          hasConfirmedSettlement: true,
          unsettledHistoricalAdvanceWarning: false
        })),
        ...affiliateContracts
      ];

      const participatingMap = new Map<string, string>();
      for (const row of participating) {
        participatingMap.set(row.companyEntityId, row.companyNameSnapshot);
      }
      const companies = participatingMap.size > 0
        ? [...participatingMap.entries()].map(([id, name]) => ({ id, name }))
        : activeCompanies;

      const canRegister = treatmentFlags.canRegisterPostOpening || treatmentFlags.canRegisterHistorical;
      return {
        canRegister,
        project,
        publicCash: {
          accountId: account?.id ?? null,
          currentRegistrationId: latestConfirmed?.id ?? null,
          asOfDate: latestConfirmed?.asOfDate ?? null,
          balanceYuan: latestConfirmed?.balanceYuan?.toFixed(4) ?? null,
          pendingReview,
          isCustodian,
          needsCustodianSetup,
          canRegister,
          ...treatmentFlags
        },
        insideContracts,
        outsideContracts,
        companies
      };
    });
  }

  async list(actorId: string, query: ListProjectCashReturnsQueryDto) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some(role => FUND_RECEIPT_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前岗位无权查看项目现金回流记录");
      }

      const context = await this.loadPublicCashContext(tx, actorId, roles);
      const includeReversed = query.includeReversed !== "false";
      const statusWhere = query.status
        ? (!includeReversed && query.status === "reversed"
            ? { in: [] as string[] }
            : query.status)
        : (includeReversed ? undefined : { not: "reversed" });
      const projectFilter = query.projectId?.trim();
      const projectWhere =
        projectFilter === "company_pool"
          ? { attributionScope: "company_pool" }
          : projectFilter
            ? { projectId: projectFilter }
            : {};
      const rawRows = await tx.projectCashReturnRegistration.findMany({
        where: withDraftOwnerOnlyWhere(
          {
            ...projectWhere,
            ...(query.attributionScope ? { attributionScope: query.attributionScope } : {}),
            ...(statusWhere !== undefined ? { status: statusWhere } : {}),
            ...(query.openingTreatment ? { openingTreatment: query.openingTreatment } : {})
          },
          actorId,
          { ownerFields: ["createdByUserId"] }
        ) as Prisma.ProjectCashReturnRegistrationWhereInput,
        include: CASH_RETURN_DETAIL_INCLUDE,
        orderBy: [{ receivedOn: "desc" }, { createdAt: "desc" }],
        take: 200
      });
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId: actorId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.createdByUserId]
      });

      const treatmentFlags = context.currentConfirmed
        ? allowedOpeningTreatmentsForActor({
            accountKind: "public_cash",
            roles,
            isCustodian: context.isCustodian,
            currentBalanceKnown: context.currentConfirmed.balanceYuan != null,
            hasPendingCorrection: context.pendingReview
          })
        : {
            allowedOpeningTreatments: [] as FundReceiptOpeningTreatment[],
            canRegisterPostOpening: false,
            canRegisterHistorical: false,
            directConfirmForHistorical: false,
            requiresPasswordForHistorical: false
          };

      return {
        publicCash: {
          accountId: context.account?.id ?? null,
          currentRegistrationId: context.currentConfirmed?.id ?? null,
          asOfDate: context.currentConfirmed?.asOfDate ?? null,
          balanceYuan: context.available?.balanceYuan?.toFixed(4) ?? null,
          pendingReview: context.pendingReview,
          isCustodian: context.isCustodian,
          needsCustodianSetup: context.needsCustodianSetup,
          canRegister: treatmentFlags.canRegisterPostOpening || treatmentFlags.canRegisterHistorical,
          ...treatmentFlags
        },
        items: rows.map(row => this.formatRowView(row, actorId, roles, context))
      };
    });
  }

  async detail(actorId: string, cashReturnId: string) {
    const id = cashReturnId.trim();
    if (!id) throw new BadRequestException("请提供有效的项目现金回流记录编号");
    return runReadOnlyTransaction(this.prisma, async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some(role => FUND_RECEIPT_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前岗位无权查看项目现金回流记录");
      }
      const row = await tx.projectCashReturnRegistration.findUnique({
        where: { id },
        include: CASH_RETURN_DETAIL_INCLUDE
      });
      if (!row) throw new NotFoundException("项目现金回流记录不存在");
      if (
        !canReadDraftRecord({
          status: row.status,
          actorUserId: actorId,
          ownerUserIds: [row.createdByUserId]
        })
      ) {
        throw new ForbiddenException("当前账号无权查看他人项目现金回流草稿");
      }
      const context = await this.loadPublicCashContext(tx, actorId, roles);
      return this.formatRowView(row, actorId, roles, context);
    });
  }

  async uploadEvidenceFile(actorId: string, file: DiskOrMemoryUploadedFile | undefined, idempotencyKey?: string) {
    if (!file) throw new BadRequestException("请选择要上传的现金回流凭证文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");
    await runReadOnlyTransaction(this.prisma, async tx => {
      const roles = await this.requireWriteRole(tx, actorId);
      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        include: { publicCashCustody: { select: { currentCustodianId: true } } }
      });
      if (!account) throw rejectedCashReturnWithoutWrite("公共现金账户尚未核对登记，不能上传回流凭证");
      const isCustodian = isActivePublicCashCustodian(
        roles,
        account.publicCashCustody?.currentCustodianId,
        actorId
      );
      const isFinanceOperator = roles.includes("finance_staff") || roles.includes("finance_director");
      if (!isCustodian && !isFinanceOperator) {
        throw new ForbiddenException("仅当前公共现金保管人（综合部主管）、出纳或财务主管可以上传现金回流凭证");
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async register(actorId: string, input: RegisterProjectCashReturnDto) {
    const normalized = this.normalizeRegisterInput(input);
    const fingerprint = createHash("sha256").update(JSON.stringify({
      ...normalized,
      grossReturnedAmountCents: normalized.grossReturnedAmountCents.toString(),
      netCashReceivedCents: normalized.netCashReceivedCents.toString(),
      handlingFeeAmountCents: normalized.handlingFeeAmountCents.toString()
    })).digest("hex");

    let noticeQueued = false;
    const run = (onlyReplay: boolean) => this.prisma.$transaction(async tx => {
      noticeQueued = false;
      const roles = await this.requireWriteRole(tx, actorId);
      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        include: { publicCashCustody: { select: { currentCustodianId: true } } }
      });

      const replay = await tx.projectCashReturnRegistration.findUnique({
        where: { idempotencyKey: normalized.idempotencyKey },
        include: { registration: { select: { balanceYuan: true } } }
      });
      if (replay) {
        if (replay.createdByUserId !== actorId || replay.accountId !== account?.id || replay.payloadFingerprint !== fingerprint) {
          throw new ConflictException("同一提交凭据不能用于不同的项目现金回流登记");
        }
        return this.mutationView(replay, replay.registration?.balanceYuan ?? null);
      }
      if (onlyReplay) throw new ConflictException("现金回流登记状态已变化，请保留原提交凭据核对");
      if (!account) {
        throw rejectedCashReturnWithoutWrite("公共现金账户尚未登记期初，请先完成期初核对后再办理现金回流");
      }

      const isCustodian = isActivePublicCashCustodian(
        roles,
        account.publicCashCustody?.currentCustodianId,
        actorId
      );
      const governance = resolveReceiptCreateGovernance({
        accountKind: "public_cash",
        openingTreatment: normalized.openingTreatment,
        roles,
        isCustodian,
        receiptLabel: "项目现金回流"
      });

      const current = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: true }
      });
      if (!current) {
        throw rejectedCashReturnWithoutWrite("公共现金账户尚未完成期初核对登记，暂不可办理现金回流");
      }

      validateReceiptOpeningDatePolicy({
        receivedOn: normalized.receivedOn,
        openingTreatment: normalized.openingTreatment,
        anchorAsOfDate: current.asOfDate,
        currentBalanceKnown: current.balanceYuan !== null,
        receiptLabel: "项目现金回流",
        onBalanceUnknownError: rejectedCashReturnWithoutWrite
      });

      if (governance.requiresPassword) {
        if (!input.confirmationPassword?.trim()) {
          throw new BadRequestException("直接生效历史项目现金回流补录必须输入本人当前密码二次确认");
        }
        await this.auth.confirmPassword(actorId, input.confirmationPassword, tx);
      }

      const project =
        normalized.attributionScope === "project"
          ? await tx.project.findFirst({
              where: { id: normalized.projectId!, isActive: true },
              select: { id: true, code: true, name: true }
            })
          : null;
      if (normalized.attributionScope === "project" && !project) {
        throw new BadRequestException("所选所属项目不可用，请重新选择");
      }

      const resolvedLink =
        normalized.attributionScope === "project" && project
          ? await this.resolveSourceLink(tx, project.id, normalized)
          : {
              contractId: null,
              affiliateContractFactId: null,
              linkedCompanyEntityId: null,
              linkedCompanyNameSnapshot: null,
              contractCodeSnapshot: null,
              contractNameSnapshot: null,
              counterpartyName: normalized.counterpartyName
            };

      if (normalized.evidenceFileId) {
        await assertFundVoucherFileBindable({
          tx,
          files: this.files,
          fileId: normalized.evidenceFileId,
          actorUserId: actorId,
          receiptLabel: "项目现金回流"
        });
      }

      const code = await this.nextCode(tx, normalized.receivedOn);
      const now = new Date();
      let anchorAsOfDate = current.asOfDate;
      let registrationId: string | null = null;
      let sourceBatchId: string | null = null;
      let registeredBalanceYuan: Prisma.Decimal | null = null;

      if (normalized.openingTreatment === "post_opening_add") {
        if (!normalized.expectedRegistrationId) {
          throw new BadRequestException("核对后实收现金回流必须核对最新余额登记版本");
        }
        await tx.registeredFundAccount.update({
          where: { id: account.id },
          data: { writeRevision: { increment: 1 } }
        });
        await assertPublicCashCustodian(tx, account.id, actorId);

        const lockedCurrent = await tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: account.id, status: "confirmed" },
          orderBy: { version: "desc" },
          include: { sources: true }
        });
        const latest = await tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: account.id },
          orderBy: { version: "desc" },
          select: { version: true, status: true }
        });
        if (latest?.status === "pending_review") {
          throw rejectedCashReturnWithoutWrite("请先完成公共现金账户的余额更正复核");
        }
        if (!lockedCurrent || lockedCurrent.balanceYuan === null) {
          throw rejectedCashReturnWithoutWrite("公共现金账户余额待核对，请先登记或确认余额后再办理现金回流");
        }
        if (lockedCurrent.id !== normalized.expectedRegistrationId) {
          throw rejectedCashReturnWithoutWrite("公共现金登记版本已变化，请刷新后重新核对");
        }

        validateReceiptOpeningDatePolicy({
          receivedOn: normalized.receivedOn,
          openingTreatment: "post_opening_add",
          anchorAsOfDate: lockedCurrent.asOfDate,
          currentBalanceKnown: true,
          receiptLabel: "项目现金回流",
          onBalanceUnknownError: rejectedCashReturnWithoutWrite
        });

        const netCashYuanText = centsToYuanText(normalized.netCashReceivedCents);
        let nextBalanceYuan: string;
        try {
          nextBalanceYuan = sumBusinessAmounts([lockedCurrent.balanceYuan.toFixed(4), netCashYuanText])!;
        } catch {
          throw rejectedCashReturnWithoutWrite("到账后登记余额超过可保存范围，请先核对账户");
        }

        const sourceName = buildSourceBatchLabel(
          normalized.attributionScope,
          normalized.sourceKind,
          resolvedLink.counterpartyName
        );
        const registration = await tx.fundAccountBalanceRegistration.create({
          data: {
            accountId: account.id,
            previousRegistrationId: lockedCurrent.id,
            version: latest!.version + 1,
            kind: "cash_return_receipt",
            status: "confirmed",
            balanceYuan: nextBalanceYuan,
            coveredExecutionIds: lockedCurrent.coveredExecutionIds,
            asOfDate: lockedCurrent.asOfDate,
            evidenceReference: normalized.evidenceReference,
            reconciliationNote:
              normalized.attributionScope === "company_pool"
                ? `多项目混池现金回流登记（${code}，公司统筹池）`
                : `项目现金回流登记（${code}，${PROJECT_CASH_RETURN_SOURCE_KIND_LABELS[normalized.sourceKind]}）`,
            reason:
              normalized.attributionScope === "company_pool"
                ? `多项目混池现金回流到账（${code}）`
                : `项目现金回流到账（${code}）`,
            idempotencyKey: `cash-return:${normalized.idempotencyKey}`,
            payloadFingerprint: fingerprint,
            createdByUserId: actorId,
            confirmedByUserId: actorId,
            confirmedAt: now
          }
        });

        const nextLineNo = Math.max(0, ...lockedCurrent.sources.map(source => source.lineNo)) + 1;
        const newSourceBatch = await tx.fundAccountSourceBatch.create({
          data: {
            registrationId: registration.id,
            lineNo: nextLineNo,
            amountYuan: netCashYuanText,
            sourceStatus: "known",
            sourceName,
            projectStatus: normalized.attributionScope === "company_pool" ? "pending" : "project",
            projectId: project?.id ?? null,
            previousSourceBatchId: null
          }
        });
        if (lockedCurrent.sources.length) {
          await tx.fundAccountSourceBatch.createMany({
            data: lockedCurrent.sources.map(source => ({
              registrationId: registration.id,
              lineNo: source.lineNo,
              previousSourceBatchId: source.id,
              amountYuan: source.amountYuan,
              sourceStatus: source.sourceStatus,
              sourceName: source.sourceName,
              projectStatus: source.projectStatus,
              projectId: source.projectId
            }))
          });
        }
        anchorAsOfDate = lockedCurrent.asOfDate;
        registrationId = registration.id;
        sourceBatchId = newSourceBatch.id;
        registeredBalanceYuan = registration.balanceYuan;
      }

      const status = initialSixStateReviewStatus({
        directConfirm: governance.directConfirm
      });
      const reviewNote =
        normalized.openingTreatment === "included_in_opening" && governance.directConfirm
          ? governance.actorTrack === "custodian"
            ? "公共现金在任保管人经密码二次确认直接生效历史项目现金回流"
            : "财务主管经密码二次确认直接生效历史项目现金回流"
          : null;

      const record = await tx.projectCashReturnRegistration.create({
        data: {
          id: randomUUID(),
          code,
          status,
          openingTreatment: normalized.openingTreatment,
          anchorAsOfDate,
          revision: 1,
          attributionScope: normalized.attributionScope,
          projectId: project?.id ?? null,
          accountId: account.id,
          registrationId,
          sourceBatchId,
          sourceKind: normalized.sourceKind,
          contractId: resolvedLink.contractId,
          affiliateContractFactId: resolvedLink.affiliateContractFactId,
          linkedCompanyEntityId: resolvedLink.linkedCompanyEntityId,
          linkedCompanyNameSnapshot: resolvedLink.linkedCompanyNameSnapshot,
          contractCodeSnapshot: resolvedLink.contractCodeSnapshot,
          contractNameSnapshot: resolvedLink.contractNameSnapshot,
          counterpartyName: resolvedLink.counterpartyName,
          grossReturnedAmountCents: normalized.grossReturnedAmountCents,
          handlingFeeAmountCents: normalized.handlingFeeAmountCents,
          netCashReceivedCents: normalized.netCashReceivedCents,
          receivedOn: normalized.receivedOn,
          reduceOriginalCost: normalized.reduceOriginalCost,
          evidenceReference: normalized.evidenceReference,
          evidenceFileId: normalized.evidenceFileId,
          note: normalized.note,
          custodianUserId: isCustodian ? actorId : null,
          createdByUserId: actorId,
          confirmedAt: governance.directConfirm ? now : null,
          confirmedByUserId: governance.directConfirm ? actorId : null,
          reviewNote,
          idempotencyKey: normalized.idempotencyKey,
          payloadFingerprint: fingerprint
        }
      });

      const auditAction =
        normalized.openingTreatment === "post_opening_add"
          ? "fund_account.project_cash_return.register"
          : governance.directConfirm
            ? "fund_account.project_cash_return.create_direct_confirm"
            : "fund_account.project_cash_return.submit";

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: auditAction,
        businessType: "project_cash_return",
        businessId: record.id,
        metadata: {
          code: record.code,
          status: record.status,
          openingTreatment: record.openingTreatment,
          anchorAsOfDate: record.anchorAsOfDate,
          projectId: record.projectId,
          accountId: account.id,
          sourceKind: record.sourceKind,
          contractId: record.contractId,
          affiliateContractFactId: record.affiliateContractFactId,
          linkedCompanyEntityId: record.linkedCompanyEntityId,
          grossReturnedAmountCents: record.grossReturnedAmountCents.toString(),
          handlingFeeAmountCents: record.handlingFeeAmountCents.toString(),
          netCashReceivedCents: record.netCashReceivedCents.toString(),
          receivedOn: record.receivedOn,
          reduceOriginalCost: record.reduceOriginalCost,
          evidenceFileId: record.evidenceFileId,
          directConfirm: governance.directConfirm
        }
      });

      if (registrationId) {
        await tx.$executeRaw`
          SET CONSTRAINTS public."FundAccountBalanceRegistration_cash_return_receipt",
            public."ProjectCashReturnRegistration_receipt_check" IMMEDIATE
        `;
      }

      if (record.status === "confirmed" && record.confirmedAt && record.projectId) {
        await invalidateProjectCloseForProjectCashReturn(tx, {
          id: record.id,
          projectId: record.projectId,
          openingTreatment: record.openingTreatment,
          grossReturnedAmountCents: record.grossReturnedAmountCents,
          handlingFeeAmountCents: record.handlingFeeAmountCents,
          netCashReceivedCents: record.netCashReceivedCents,
          reduceOriginalCost: record.reduceOriginalCost,
          event: "confirmed",
          observedAt: record.confirmedAt,
          actorUserId: actorId
        });
      }

      if (record.status === "pending_review" && this.reviewNotifications) {
        noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
          reviewKind: "project_cash_return",
          businessId: record.id,
          revision: record.revision,
          actorUserId: actorId
        });
      }

      return this.mutationView(record, registeredBalanceYuan);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    try {
      const result = await run(false);
      if (noticeQueued) void this.reviewNotifications?.afterCommit();
      return result;
    } catch (error) {
      if (
        (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) ||
        isSerializationConflictError(error)
      ) {
        const result = await run(true);
        if (noticeQueued) void this.reviewNotifications?.afterCommit();
        return result;
      }
      throw error;
    }
  }

  async confirm(actorId: string, cashReturnId: string, input: ConfirmProjectCashReturnDto) {
    const id = cashReturnId.trim();
    const reviewNote = input.reviewNote?.trim() ?? "";
    if (!id || !reviewNote) {
      throw new BadRequestException("请填写财务主管复核意见");
    }
    return this.prisma.$transaction(async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.includes("finance_director")) {
        throw new ForbiddenException("只有财务主管可以复核确认待审的历史项目现金回流单据");
      }
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.projectCashReturnRegistration.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException("项目现金回流记录不存在");
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "confirm",
        "只有待财务主管复核状态的现金回流记录可以复核确认"
      );
      if (existing.revision !== input.expectedRevision) {
        throw new ConflictException("单据版本已变化，请刷新后再复核");
      }

      const now = new Date();
      await tx.projectCashReturnRegistration.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          confirmedAt: now,
          confirmedByUserId: actorId,
          reviewNote
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.project_cash_return.confirm",
        businessType: "project_cash_return",
        businessId: existing.id,
        metadata: { code: existing.code, revision: existing.revision, reviewNote }
      });

      if (existing.projectId) {
        await invalidateProjectCloseForProjectCashReturn(tx, {
          id: existing.id,
          projectId: existing.projectId,
          openingTreatment: existing.openingTreatment,
          grossReturnedAmountCents: existing.grossReturnedAmountCents,
          handlingFeeAmountCents: existing.handlingFeeAmountCents,
          netCashReceivedCents: existing.netCashReceivedCents,
          reduceOriginalCost: existing.reduceOriginalCost,
          event: "confirmed",
          observedAt: now,
          actorUserId: actorId
        });
      }

      const updated = await tx.projectCashReturnRegistration.findUniqueOrThrow({
        where: { id: existing.id },
        include: CASH_RETURN_DETAIL_INCLUDE
      });
      const context = await this.loadPublicCashContext(tx, actorId, roles);
      return this.formatRowView(updated, actorId, roles, context);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async returnRecord(actorId: string, cashReturnId: string, input: ReturnProjectCashReturnDto) {
    const id = cashReturnId.trim();
    const returnReason = input.returnReason?.trim() ?? "";
    if (!id || !returnReason) {
      throw new BadRequestException("请填写退回原因");
    }
    let noticeQueued = false;
    const result = await this.prisma.$transaction(async tx => {
      noticeQueued = false;
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.includes("finance_director")) {
        throw new ForbiddenException("只有财务主管可以退回待复核的历史项目现金回流单据");
      }
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.projectCashReturnRegistration.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException("项目现金回流记录不存在");
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "return",
        "只有待财务主管复核状态的现金回流记录可以退回"
      );
      if (existing.revision !== input.expectedRevision) {
        throw new ConflictException("单据版本已变化，请刷新后再处理");
      }

      await tx.projectCashReturnRegistration.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          returnedAt: new Date(),
          returnedByUserId: actorId,
          returnReason
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.project_cash_return.return",
        businessType: "project_cash_return",
        businessId: existing.id,
        metadata: { code: existing.code, revision: existing.revision, returnReason }
      });

      if (this.reviewNotifications) {
        noticeQueued = await this.reviewNotifications.queueReturned(tx, {
          reviewKind: "project_cash_return",
          businessId: existing.id,
          revision: existing.revision,
          recipientUserId: existing.createdByUserId,
          actorUserId: actorId
        });
      }

      const updated = await tx.projectCashReturnRegistration.findUniqueOrThrow({
        where: { id: existing.id },
        include: CASH_RETURN_DETAIL_INCLUDE
      });
      const context = await this.loadPublicCashContext(tx, actorId, roles);
      return this.formatRowView(updated, actorId, roles, context);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async withdraw(
    actorId: string,
    cashReturnId: string,
    input?: WithdrawProjectCashReturnDto
  ) {
    const id = cashReturnId.trim();
    if (!id) throw new BadRequestException("请提供有效的项目现金回流记录编号");
    const withdrawReason = input?.reason?.trim() || input?.note?.trim() || null;

    return this.prisma.$transaction(async tx => {
      const roles = await this.requireWriteRole(tx, actorId);
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.projectCashReturnRegistration.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException("项目现金回流记录不存在");
      if (existing.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原提交人可以撤回待复核的项目现金回流记录");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "withdraw",
        "只有待财务主管复核状态的现金回流记录可以撤回"
      );
      if (
        input?.expectedRevision !== undefined &&
        existing.revision !== input.expectedRevision
      ) {
        throw new ConflictException("单据版本已变化，请刷新后再处理");
      }

      await tx.projectCashReturnRegistration.update({
        where: { id: existing.id },
        data: { status: nextStatus }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.project_cash_return.withdraw",
        businessType: "project_cash_return",
        businessId: existing.id,
        metadata: {
          code: existing.code,
          revision: existing.revision,
          reason: withdrawReason
        }
      });

      const updated = await tx.projectCashReturnRegistration.findUniqueOrThrow({
        where: { id: existing.id },
        include: CASH_RETURN_DETAIL_INCLUDE
      });
      const context = await this.loadPublicCashContext(tx, actorId, roles);
      return this.formatRowView(updated, actorId, roles, context);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async updateDraft(
    actorId: string,
    cashReturnId: string,
    input: UpdateProjectCashReturnDraftDto
  ) {
    const id = cashReturnId.trim();
    if (!id) throw new BadRequestException("请提供有效的项目现金回流记录编号");
    const normalized = this.normalizeDraftInput(input);

    return this.prisma.$transaction(async tx => {
      const roles = await this.requireWriteRole(tx, actorId);
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.projectCashReturnRegistration.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException("项目现金回流记录不存在");
      if (existing.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原制单人可以编辑草稿态的现金回流记录");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "edit_draft",
        "只有草稿状态的现金回流记录允许保存草稿修改"
      );
      if (
        input.expectedRevision !== undefined &&
        existing.revision !== input.expectedRevision
      ) {
        throw new ConflictException("单据版本已变化，请刷新后重试");
      }

      const publicCashContext = await this.loadPublicCashContext(tx, actorId, roles);
      resolveReceiptCreateGovernance({
        accountKind: "public_cash",
        openingTreatment: "included_in_opening",
        roles,
        isCustodian: publicCashContext.isCustodian,
        receiptLabel: "项目现金回流"
      });

      const current = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: existing.accountId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      if (!current) {
        throw rejectedCashReturnWithoutWrite("公共现金账户尚未完成期初登记");
      }

      validateReceiptOpeningDatePolicy({
        receivedOn: normalized.receivedOn,
        openingTreatment: normalized.openingTreatment,
        anchorAsOfDate: current.asOfDate,
        currentBalanceKnown: current.balanceYuan !== null,
        isResubmit: true,
        receiptLabel: "项目现金回流"
      });

      const project =
        normalized.attributionScope === "project"
          ? await tx.project.findFirst({
              where: { id: normalized.projectId!, isActive: true },
              select: { id: true, code: true, name: true }
            })
          : null;
      if (normalized.attributionScope === "project" && !project) {
        throw new BadRequestException("所选所属项目不可用，请重新选择");
      }

      const resolvedLink =
        normalized.attributionScope === "project" && project
          ? await this.resolveSourceLink(tx, project.id, normalized)
          : {
              contractId: null,
              affiliateContractFactId: null,
              linkedCompanyEntityId: null,
              linkedCompanyNameSnapshot: null,
              contractCodeSnapshot: null,
              contractNameSnapshot: null,
              counterpartyName: normalized.counterpartyName
            };

      if (normalized.evidenceFileId) {
        await assertFundVoucherFileBindable({
          tx,
          files: this.files,
          fileId: normalized.evidenceFileId,
          actorUserId: actorId,
          receiptLabel: "项目现金回流",
          keepExistingFileId: existing.evidenceFileId,
          excludeSelf: { table: "ProjectCashReturnRegistration", id: existing.id }
        });
      }

      const fingerprint = createHash("sha256").update(JSON.stringify({
        draftOf: existing.id,
        revision: existing.revision,
        ...normalized,
        grossReturnedAmountCents: normalized.grossReturnedAmountCents.toString(),
        netCashReceivedCents: normalized.netCashReceivedCents.toString(),
        handlingFeeAmountCents: normalized.handlingFeeAmountCents.toString()
      })).digest("hex");

      await tx.projectCashReturnRegistration.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          openingTreatment: "included_in_opening",
          anchorAsOfDate: current.asOfDate,
          revision: existing.revision,
          attributionScope: normalized.attributionScope,
          projectId: project?.id ?? null,
          sourceKind: normalized.sourceKind,
          contractId: resolvedLink.contractId,
          affiliateContractFactId: resolvedLink.affiliateContractFactId,
          linkedCompanyEntityId: resolvedLink.linkedCompanyEntityId,
          linkedCompanyNameSnapshot: resolvedLink.linkedCompanyNameSnapshot,
          contractCodeSnapshot: resolvedLink.contractCodeSnapshot,
          contractNameSnapshot: resolvedLink.contractNameSnapshot,
          counterpartyName: resolvedLink.counterpartyName,
          grossReturnedAmountCents: normalized.grossReturnedAmountCents,
          handlingFeeAmountCents: normalized.handlingFeeAmountCents,
          netCashReceivedCents: normalized.netCashReceivedCents,
          receivedOn: normalized.receivedOn,
          reduceOriginalCost: normalized.reduceOriginalCost,
          evidenceReference: normalized.evidenceReference,
          evidenceFileId: normalized.evidenceFileId,
          note: normalized.note,
          payloadFingerprint: fingerprint
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.project_cash_return.update_draft",
        businessType: "project_cash_return",
        businessId: existing.id,
        metadata: { code: existing.code, revision: existing.revision }
      });

      const updated = await tx.projectCashReturnRegistration.findUniqueOrThrow({
        where: { id: existing.id },
        include: CASH_RETURN_DETAIL_INCLUDE
      });
      const context = await this.loadPublicCashContext(tx, actorId, roles);
      return this.formatRowView(updated, actorId, roles, context);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async resubmit(actorId: string, cashReturnId: string, input: ResubmitProjectCashReturnDto) {
    const id = cashReturnId.trim();
    if (!id) throw new BadRequestException("请提供有效的项目现金回流记录编号");
    const normalized = this.normalizeResubmitInput(input);

    let noticeQueued = false;
    const result = await this.prisma.$transaction(async tx => {
      noticeQueued = false;
      const roles = await this.requireWriteRole(tx, actorId);
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.projectCashReturnRegistration.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException("项目现金回流记录不存在");
      if (existing.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原制单人可以修改重提现金回流记录");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "resubmit",
        "只有草稿或已退回状态的现金回流记录允许修改重提"
      );
      if (existing.revision !== input.expectedRevision) {
        throw new ConflictException("单据版本已变化，请刷新后重试");
      }

      const publicCashContext = await this.loadPublicCashContext(tx, actorId, roles);
      resolveReceiptCreateGovernance({
        accountKind: "public_cash",
        openingTreatment: "included_in_opening",
        roles,
        isCustodian: publicCashContext.isCustodian,
        receiptLabel: "项目现金回流"
      });

      const current = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: existing.accountId, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      if (!current) {
        throw rejectedCashReturnWithoutWrite("公共现金账户尚未完成期初登记");
      }

      validateReceiptOpeningDatePolicy({
        receivedOn: normalized.receivedOn,
        openingTreatment: normalized.openingTreatment,
        anchorAsOfDate: current.asOfDate,
        currentBalanceKnown: current.balanceYuan !== null,
        isResubmit: true,
        receiptLabel: "项目现金回流"
      });

      const project =
        normalized.attributionScope === "project"
          ? await tx.project.findFirst({
              where: { id: normalized.projectId!, isActive: true },
              select: { id: true, code: true, name: true }
            })
          : null;
      if (normalized.attributionScope === "project" && !project) {
        throw new BadRequestException("所选所属项目不可用，请重新选择");
      }

      const resolvedLink =
        normalized.attributionScope === "project" && project
          ? await this.resolveSourceLink(tx, project.id, normalized)
          : {
              contractId: null,
              affiliateContractFactId: null,
              linkedCompanyEntityId: null,
              linkedCompanyNameSnapshot: null,
              contractCodeSnapshot: null,
              contractNameSnapshot: null,
              counterpartyName: normalized.counterpartyName
            };

      if (normalized.evidenceFileId) {
        await assertFundVoucherFileBindable({
          tx,
          files: this.files,
          fileId: normalized.evidenceFileId,
          actorUserId: actorId,
          receiptLabel: "项目现金回流",
          keepExistingFileId: existing.evidenceFileId,
          excludeSelf: { table: "ProjectCashReturnRegistration", id: existing.id }
        });
      }

      const nextRevision = existing.revision + 1;
      const fingerprint = createHash("sha256").update(JSON.stringify({
        resubmitOf: existing.id,
        revision: nextRevision,
        ...normalized,
        grossReturnedAmountCents: normalized.grossReturnedAmountCents.toString(),
        netCashReceivedCents: normalized.netCashReceivedCents.toString(),
        handlingFeeAmountCents: normalized.handlingFeeAmountCents.toString()
      })).digest("hex");

      await tx.projectCashReturnRegistration.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          openingTreatment: "included_in_opening",
          anchorAsOfDate: current.asOfDate,
          revision: nextRevision,
          attributionScope: normalized.attributionScope,
          projectId: project?.id ?? null,
          sourceKind: normalized.sourceKind,
          contractId: resolvedLink.contractId,
          affiliateContractFactId: resolvedLink.affiliateContractFactId,
          linkedCompanyEntityId: resolvedLink.linkedCompanyEntityId,
          linkedCompanyNameSnapshot: resolvedLink.linkedCompanyNameSnapshot,
          contractCodeSnapshot: resolvedLink.contractCodeSnapshot,
          contractNameSnapshot: resolvedLink.contractNameSnapshot,
          counterpartyName: resolvedLink.counterpartyName,
          grossReturnedAmountCents: normalized.grossReturnedAmountCents,
          handlingFeeAmountCents: normalized.handlingFeeAmountCents,
          netCashReceivedCents: normalized.netCashReceivedCents,
          receivedOn: normalized.receivedOn,
          reduceOriginalCost: normalized.reduceOriginalCost,
          evidenceReference: normalized.evidenceReference,
          evidenceFileId: normalized.evidenceFileId,
          note: normalized.note,
          ...CLEARED_SIX_STATE_RETURN_FIELDS,
          payloadFingerprint: fingerprint
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.project_cash_return.resubmit",
        businessType: "project_cash_return",
        businessId: existing.id,
        metadata: { code: existing.code, revision: nextRevision, previousStatus: existing.status }
      });

      if (this.reviewNotifications) {
        noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
          reviewKind: "project_cash_return",
          businessId: existing.id,
          revision: nextRevision,
          actorUserId: actorId
        });
      }

      const updated = await tx.projectCashReturnRegistration.findUniqueOrThrow({
        where: { id: existing.id },
        include: CASH_RETURN_DETAIL_INCLUDE
      });
      const context = await this.loadPublicCashContext(tx, actorId, roles);
      return this.formatRowView(updated, actorId, roles, context);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async cancel(actorId: string, cashReturnId: string, input?: CancelProjectCashReturnDto) {
    const id = cashReturnId.trim();
    if (!id) {
      throw new BadRequestException("请提供有效的项目现金回流记录编号");
    }
    const rawCancelReason = input?.cancelReason?.trim() || input?.reason?.trim() || "";
    return this.prisma.$transaction(async tx => {
      const roles = await this.requireWriteRole(tx, actorId);
      await this.lockRecordForUpdate(tx, id);
      const existing = await tx.projectCashReturnRegistration.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException("项目现金回流记录不存在");
      if (existing.createdByUserId !== actorId) {
        throw new ForbiddenException("仅原制单人可以作废放弃现金回流记录");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "cancel",
        "只有草稿或已退回状态的现金回流记录可以作废放弃"
      );
      if (
        input?.expectedRevision !== undefined &&
        existing.revision !== input.expectedRevision
      ) {
        throw new ConflictException("单据版本已变化，请刷新后再处理");
      }

      const cancelReason =
        rawCancelReason ||
        (existing.status === "draft" ? "发起人放弃草稿" : "发起人作废放弃");

      await tx.projectCashReturnRegistration.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          cancelledAt: new Date(),
          cancelledByUserId: actorId,
          cancelReason
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.project_cash_return.cancel",
        businessType: "project_cash_return",
        businessId: existing.id,
        metadata: {
          code: existing.code,
          revision: existing.revision,
          previousStatus: existing.status,
          cancelReason
        }
      });

      const updated = await tx.projectCashReturnRegistration.findUniqueOrThrow({
        where: { id: existing.id },
        include: CASH_RETURN_DETAIL_INCLUDE
      });
      const context = await this.loadPublicCashContext(tx, actorId, roles);
      return this.formatRowView(updated, actorId, roles, context);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  async reverse(actorId: string, cashReturnId: string, input: ReverseProjectCashReturnDto) {
    const id = cashReturnId.trim();
    const reason = input.reason?.trim() ?? "";
    const expectedRegistrationId = input.expectedRegistrationId?.trim() || null;
    const idempotencyKey = input.idempotencyKey?.trim() ?? "";
    const confirmationPassword = input.confirmationPassword?.trim() ?? "";
    if (!id || !reason || !idempotencyKey) {
      throw new BadRequestException("请填写冲销原因并保留原提交凭据");
    }
    if (!confirmationPassword) {
      throw new BadRequestException("冲销作废必须输入本人当前密码二次确认");
    }

    const fingerprint = createHash("sha256").update(JSON.stringify({
      id,
      reason,
      expectedRegistrationId,
      idempotencyKey
    })).digest("hex");

    const run = (onlyReplay: boolean) => this.prisma.$transaction(async tx => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.includes("comprehensive_director") && !roles.includes("finance_director")) {
        throw new ForbiddenException("公共现金项目现金回流仅允许当前在任保管人（综合部主管）或财务主管冲销作废");
      }

      const replay = await tx.projectCashReturnRegistration.findUnique({
        where: { reversalIdempotencyKey: idempotencyKey },
        include: { reversalRegistration: { select: { balanceYuan: true } } }
      });
      if (replay) {
        if (replay.id !== id || replay.reversedByUserId !== actorId || replay.reversalReason !== reason) {
          throw new ConflictException("同一冲销凭据不能用于不同的冲销操作");
        }
        return {
          id: replay.id,
          code: replay.code,
          status: "reversed" as const,
          openingTreatment: replay.openingTreatment as FundReceiptOpeningTreatment,
          reversedAt: replay.reversedAt!.toISOString(),
          reversalRegistrationId: replay.reversalRegistrationId,
          registeredBalanceYuan: replay.reversalRegistration?.balanceYuan?.toFixed(4) ?? null
        };
      }
      if (onlyReplay) throw new ConflictException("冲销状态已变化，请刷新核对");

      const existing = await tx.projectCashReturnRegistration.findUnique({
        where: { id },
        include: { registration: { select: { id: true, version: true } } }
      });
      if (!existing) throw new NotFoundException("项目现金回流记录不存在");
      if (existing.status !== "reversed" && existing.reversedAt !== null) {
        throw new ConflictException("该笔项目现金回流记录已冲销，请勿重复操作");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "reverse",
        (status) =>
          status === "reversed"
            ? "该笔项目现金回流记录已冲销，请勿重复操作"
            : "只有已生效的项目现金回流记录可以执行冲销作废"
      );

      const account = await tx.registeredFundAccount.findUnique({
        where: { id: existing.accountId },
        include: { publicCashCustody: { select: { currentCustodianId: true } } }
      });
      if (!account || account.kind !== "public_cash") {
        throw new ConflictException("公共现金账户异常，请刷新后核对");
      }

      const isCustodian = isActivePublicCashCustodian(
        roles,
        account.publicCashCustody?.currentCustodianId,
        actorId
      );
      assertReceiptReversalAuthority({
        accountKind: "public_cash",
        roles,
        isCustodian,
        receiptLabel: "项目现金回流"
      });

      await this.auth.confirmPassword(actorId, confirmationPassword, tx);

      const reversedAt = new Date();
      let reversalRegistrationId: string | null = null;
      let registeredBalanceYuan: string | null = null;

      if (existing.openingTreatment === "post_opening_add") {
        if (!expectedRegistrationId) {
          throw new BadRequestException("冲销核对后实收现金回流必须核对最新余额登记版本");
        }
        await tx.registeredFundAccount.update({
          where: { id: account.id },
          data: { writeRevision: { increment: 1 } }
        });

        const current = await tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: account.id, status: "confirmed" },
          orderBy: { version: "desc" },
          include: { sources: true }
        });
        const latest = await tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: account.id },
          orderBy: { version: "desc" },
          select: { version: true, status: true }
        });
        if (latest?.status === "pending_review") {
          throw rejectedCashReturnWithoutWrite("请先完成公共现金账户的余额更正复核");
        }
        if (!current || current.balanceYuan === null) {
          throw rejectedCashReturnWithoutWrite("公共现金账户余额待核对，暂不可冲销");
        }
        if (current.id !== expectedRegistrationId) {
          throw rejectedCashReturnWithoutWrite("公共现金登记版本已变化，请刷新后重新确认冲销");
        }

        const originVersion = existing.registration?.version ?? null;
        if (originVersion !== null && await hasSubsequentConfirmedCorrection(tx, account.id, originVersion)) {
          throw rejectedCashReturnWithoutWrite(POST_OPENING_CORRECTION_BLOCKED_MESSAGE);
        }

        const [available, allBatches] = await Promise.all([
          availableRegisteredBalance(tx, current),
          tx.fundAccountSourceBatch.findMany({
            where: { registration: { accountId: account.id } },
            select: { id: true, previousSourceBatchId: true }
          })
        ]);
        const debitYuan = centsToYuanDecimal(existing.netCashReceivedCents);
        const evaluation = evaluatePostOpeningReceiptReversal({
          currentConfirmed: current,
          available,
          pendingReview: false,
          lineageBatches: allBatches,
          originRegistrationVersion: originVersion,
          maxConfirmedCorrectionVersion: null,
          sourceBatchId: existing.sourceBatchId,
          expectedDebitYuan: debitYuan,
          receiptLabel: "项目现金回流"
        });
        if (!evaluation.reversible) {
          throw rejectedCashReturnWithoutWrite(evaluation.blockedReason);
        }

        const nextBalanceYuan = new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).minus(debitYuan);
        if (nextBalanceYuan.lt(0)) {
          throw rejectedCashReturnWithoutWrite("冲销后公共现金余额不能为负，请先核对资金流水");
        }

        const reversalRegistration = await tx.fundAccountBalanceRegistration.create({
          data: {
            accountId: account.id,
            previousRegistrationId: current.id,
            version: latest!.version + 1,
            kind: "cash_return_reversal",
            status: "confirmed",
            balanceYuan: nextBalanceYuan,
            coveredExecutionIds: current.coveredExecutionIds,
            asOfDate: current.asOfDate,
            evidenceReference: `冲销 ${existing.code}：${reason}`,
            reconciliationNote: `冲销项目现金回流登记（${existing.code}）`,
            reason: `项目现金回流冲销（${existing.code}）：${reason}`,
            idempotencyKey: `cash-return-rev:${idempotencyKey}`,
            payloadFingerprint: fingerprint,
            createdByUserId: actorId,
            confirmedByUserId: actorId,
            confirmedAt: reversedAt
          }
        });

        await tx.fundAccountSourceBatch.createMany({
          data: current.sources.map(source => ({
            registrationId: reversalRegistration.id,
            lineNo: source.lineNo,
            previousSourceBatchId: source.id,
            sourceStatus: source.sourceStatus,
            sourceName: source.sourceName,
            projectStatus: source.projectStatus,
            projectId: source.projectId,
            amountYuan: source.id === evaluation.targetBatchId
              ? new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).minus(debitYuan)
              : source.amountYuan
          }))
        });

        reversalRegistrationId = reversalRegistration.id;
        registeredBalanceYuan = reversalRegistration.balanceYuan!.toFixed(4);
      }

      const updated = await tx.projectCashReturnRegistration.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          reversedAt,
          reversedByUserId: actorId,
          reversalReason: reason,
          reversalRegistrationId,
          reversalIdempotencyKey: idempotencyKey
        }
      });

      await this.audit.record(tx, {
        actorUserId: actorId,
        action: "fund_account.project_cash_return.reverse",
        businessType: "project_cash_return",
        businessId: updated.id,
        metadata: {
          code: updated.code,
          openingTreatment: updated.openingTreatment,
          projectId: updated.projectId,
          accountId: account.id,
          netCashReceivedCents: updated.netCashReceivedCents.toString(),
          grossReturnedAmountCents: updated.grossReturnedAmountCents.toString(),
          handlingFeeAmountCents: updated.handlingFeeAmountCents.toString(),
          reversalReason: reason,
          reversalRegistrationId
        }
      });

      if (reversalRegistrationId) {
        await tx.$executeRaw`
          SET CONSTRAINTS public."FundAccountBalanceRegistration_cash_return_reversal",
            public."ProjectCashReturnRegistration_reversal_check" IMMEDIATE
        `;
      }

      if (updated.projectId) {
        await invalidateProjectCloseForProjectCashReturn(tx, {
          id: updated.id,
          projectId: updated.projectId,
          openingTreatment: updated.openingTreatment,
          grossReturnedAmountCents: updated.grossReturnedAmountCents,
          handlingFeeAmountCents: updated.handlingFeeAmountCents,
          netCashReceivedCents: updated.netCashReceivedCents,
          reduceOriginalCost: updated.reduceOriginalCost,
          event: "reversed",
          observedAt: reversedAt,
          actorUserId: actorId
        });
      }

      return {
        id: updated.id,
        code: updated.code,
        status: "reversed" as const,
        openingTreatment: updated.openingTreatment as FundReceiptOpeningTreatment,
        reversedAt: reversedAt.toISOString(),
        reversalRegistrationId,
        registeredBalanceYuan
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    try {
      return await run(false);
    } catch (error) {
      if (
        (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) ||
        isSerializationConflictError(error)
      ) {
        return run(true);
      }
      throw error;
    }
  }

  private async loadPublicCashContext(tx: Tx, actorId: string, roles: readonly RoleKey[]) {
    const account = await tx.registeredFundAccount.findUnique({
      where: { scopeKey: "public_cash" },
      include: {
        publicCashCustody: { select: { currentCustodianId: true } },
        registrations: {
          where: { status: "confirmed" },
          orderBy: { version: "desc" },
          take: 1,
          include: { sources: true }
        }
      }
    });
    const isCustodian = isActivePublicCashCustodian(
      roles,
      account?.publicCashCustody?.currentCustodianId,
      actorId
    );
    const needsCustodianSetup = Boolean(
      roles.includes("comprehensive_director") &&
      account &&
      !account.publicCashCustody?.currentCustodianId
    );
    const currentConfirmed = account?.registrations[0] ?? null;
    const [pendingReviewCount, latestCorrection, lineageBatches] = account
      ? await Promise.all([
          tx.fundAccountBalanceRegistration.count({
            where: { accountId: account.id, status: "pending_review" }
          }),
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: account.id, status: "confirmed", kind: "correction" },
            orderBy: { version: "desc" },
            select: { version: true }
          }),
          tx.fundAccountSourceBatch.findMany({
            where: { registration: { accountId: account.id } },
            select: { id: true, previousSourceBatchId: true }
          })
        ])
      : [0, null, []];
    const available = currentConfirmed ? await availableRegisteredBalance(tx, currentConfirmed) : null;
    return {
      account,
      isCustodian,
      needsCustodianSetup,
      currentConfirmed,
      pendingReview: pendingReviewCount > 0,
      maxConfirmedCorrectionVersion: latestCorrection?.version ?? null,
      available,
      lineageBatches
    };
  }

  private formatRowView(
    row: CashReturnRowWithRelations,
    actorId: string,
    roles: readonly RoleKey[],
    context: Awaited<ReturnType<FundAccountCashReturnService["loadPublicCashContext"]>>
  ) {
    const status = row.status as ProjectCashReturnStatus;
    const openingTreatment = row.openingTreatment as FundReceiptOpeningTreatment;
    const isFinanceDirector = roles.includes("finance_director");
    const isCreator = row.createdByUserId === actorId;
    const hasReverseRole = canActorReverseReceipt({
      accountKind: "public_cash",
      roles,
      isCustodian: context.isCustodian
    });

    let reversible = false;
    let reverseBlockedReason: string | null = null;
    if (status === "reversed") {
      reverseBlockedReason = "该笔记录已冲销";
    } else if (status !== "confirmed") {
      reverseBlockedReason = "仅已生效记录支持冲销作废";
    } else if (!hasReverseRole) {
      reverseBlockedReason = "公共现金项目现金回流仅允许当前在任公共现金保管人（综合部主管）或财务主管冲销作废";
    } else if (openingTreatment === "included_in_opening") {
      reversible = true;
    } else {
      const evaluation = evaluatePostOpeningReceiptReversal({
        currentConfirmed: context.currentConfirmed,
        available: context.available,
        pendingReview: context.pendingReview,
        lineageBatches: context.lineageBatches,
        originRegistrationVersion: row.registration?.version ?? null,
        maxConfirmedCorrectionVersion: context.maxConfirmedCorrectionVersion,
        sourceBatchId: row.sourceBatchId,
        expectedDebitYuan: centsToYuanDecimal(row.netCashReceivedCents),
        receiptLabel: "项目现金回流"
      });
      reversible = evaluation.reversible;
      reverseBlockedReason = evaluation.blockedReason;
    }

    const canConfirm = canSixStateReviewTransition(status, "confirm") && isFinanceDirector;
    const canReturn = canSixStateReviewTransition(status, "return") && isFinanceDirector;
    const canWithdraw = canSixStateReviewTransition(status, "withdraw") && isCreator;
    const canEditDraft = canSixStateReviewTransition(status, "edit_draft") && isCreator;
    const canResubmit = canSixStateReviewTransition(status, "resubmit") && isCreator;
    const canCancel = canSixStateReviewTransition(status, "cancel") && isCreator;
    const canReverse = canSixStateReviewTransition(status, "reverse") && hasReverseRole;

    return {
      id: row.id,
      code: row.code,
      status,
      statusLabel: PROJECT_CASH_RETURN_STATUS_LABELS[status] ?? status,
      openingTreatment,
      openingTreatmentLabel: FUND_RECEIPT_OPENING_TREATMENT_LABELS[openingTreatment] ?? openingTreatment,
      anchorAsOfDate: row.anchorAsOfDate,
      revision: row.revision,
      registrationId: row.registrationId,
      currentAccountRegistrationId: context.currentConfirmed?.id ?? null,
      sourceBatchId: row.sourceBatchId,
      attributionScope: (row.attributionScope ?? (row.projectId ? "project" : "company_pool")) as ProjectCashReturnAttributionScope,
      attributionScopeLabel:
        PROJECT_CASH_RETURN_ATTRIBUTION_SCOPE_LABELS[
          (row.attributionScope ?? (row.projectId ? "project" : "company_pool")) as ProjectCashReturnAttributionScope
        ] ?? "归属具体项目",
      handlingFeeScopeLabel:
        (row.attributionScope ?? (row.projectId ? "project" : "company_pool")) === "company_pool"
          ? "公司日常资金费用（不挂单一项目经营成本）"
          : "项目承担成本",
      project: row.project,
      sourceKind: row.sourceKind as ProjectCashReturnSourceKind,
      sourceKindLabel: PROJECT_CASH_RETURN_SOURCE_KIND_LABELS[row.sourceKind as ProjectCashReturnSourceKind] ?? row.sourceKind,
      contractId: row.contractId,
      affiliateContractFactId: row.affiliateContractFactId,
      contractCodeSnapshot: row.contractCodeSnapshot,
      contractNameSnapshot: row.contractNameSnapshot,
      linkedCompanyEntityId: row.linkedCompanyEntityId,
      linkedCompanyNameSnapshot: row.linkedCompanyNameSnapshot,
      counterpartyName: row.counterpartyName,
      grossReturnedAmountCents: row.grossReturnedAmountCents.toString(),
      grossReturnedAmountYuan: centsToYuanText(row.grossReturnedAmountCents),
      handlingFeeAmountCents: row.handlingFeeAmountCents.toString(),
      handlingFeeAmountYuan: centsToYuanText(row.handlingFeeAmountCents),
      netCashReceivedCents: row.netCashReceivedCents.toString(),
      netCashReceivedYuan: centsToYuanText(row.netCashReceivedCents),
      receivedOn: row.receivedOn,
      reduceOriginalCost: row.reduceOriginalCost,
      evidenceReference: row.evidenceReference,
      evidenceFile: row.evidenceFile,
      note: row.note,
      summary: row.note?.trim() || row.evidenceReference?.trim() || row.contractNameSnapshot?.trim() || null,
      createdByUserId: row.createdByUserId,
      createdByName: row.createdBy.name,
      handlerName: row.createdBy.name ?? null,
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
      canConfirm,
      canReturn,
      canWithdraw,
      canEditDraft,
      canResubmit,
      canCancel,
      canReverse,
      reversible,
      reverseBlockedReason
    };
  }

  private normalizeCommonFields(input: {
    attributionScope?: ProjectCashReturnAttributionScope;
    projectId?: string | null;
    sourceKind: ProjectCashReturnSourceKind;
    contractId?: string | null;
    affiliateContractFactId?: string | null;
    linkedCompanyEntityId?: string | null;
    counterpartyName?: string | null;
    grossReturnedAmountYuan: string;
    netCashReceivedYuan: string;
    handlingFeeYuan: string;
    receivedOn: string;
    reduceOriginalCost?: boolean;
    evidenceReference: string;
    evidenceFileId?: string | null;
    note?: string | null;
  }) {
    const attributionScope: ProjectCashReturnAttributionScope =
      input.attributionScope ?? "project";
    const projectId = input.projectId?.trim() || null;
    const evidenceReference = input.evidenceReference?.trim();
    if (attributionScope === "project" && !projectId) {
      throw new BadRequestException("请选择所属项目");
    }
    if (attributionScope === "company_pool" && projectId) {
      throw new BadRequestException("多项目混池（公司统筹）模式不能绑定单一项目");
    }
    if (!evidenceReference) {
      throw new BadRequestException("请填写实际到账核对文字依据");
    }
    try {
      requiredPastChinaDate(input.receivedOn, "实际到账日期");
    } catch {
      throw new BadRequestException("实际到账日期请填写真实且不晚于北京时间今天的日期");
    }

    const grossReturnedAmountCents = parseYuanToCents(input.grossReturnedAmountYuan, "回流对应金额", false);
    const netCashReceivedCents = parseYuanToCents(input.netCashReceivedYuan, "实收现金金额", false);
    const handlingFeeAmountCents = parseYuanToCents(input.handlingFeeYuan, "手续费", true);
    if (grossReturnedAmountCents !== netCashReceivedCents + handlingFeeAmountCents) {
      throw new BadRequestException("金额不平衡：回流对应金额必须等于实收现金加上手续费");
    }

    const contractId = input.contractId?.trim() || null;
    const affiliateContractFactId = input.affiliateContractFactId?.trim() || null;
    const linkedCompanyEntityId = input.linkedCompanyEntityId?.trim() || null;
    const counterpartyName = input.counterpartyName?.trim() || null;
    const evidenceFileId = input.evidenceFileId?.trim() || null;
    const note = input.note?.trim() || null;

    if (attributionScope === "company_pool") {
      if (input.sourceKind !== "other") {
        throw new BadRequestException("多项目混池（公司统筹）模式来源类型仅支持「其他」");
      }
      if (input.reduceOriginalCost === true) {
        throw new BadRequestException("多项目混池（公司统筹）模式不支持冲减单一合同成本");
      }
      if (contractId || affiliateContractFactId || linkedCompanyEntityId) {
        throw new BadRequestException("多项目混池（公司统筹）模式无需关联合同或我方主体公司");
      }
    }

    if (input.sourceKind === "inside_contract" && affiliateContractFactId) {
      throw new BadRequestException("表内合同不能关联表外合同台账记录");
    }
    if (input.sourceKind === "outside_contract") {
      if (linkedCompanyEntityId) {
        throw new BadRequestException("表外合同不能关联我方主体公司");
      }
      if (contractId && affiliateContractFactId) {
        throw new BadRequestException("表外合同请仅选择一份关联表外合同记录");
      }
    }
    if (input.sourceKind === "other" && (contractId || affiliateContractFactId || linkedCompanyEntityId)) {
      throw new BadRequestException("其他来源无需关联合同或我方主体公司");
    }

    return {
      attributionScope,
      projectId,
      sourceKind: input.sourceKind,
      contractId,
      affiliateContractFactId,
      linkedCompanyEntityId,
      counterpartyName,
      grossReturnedAmountCents,
      netCashReceivedCents,
      handlingFeeAmountCents,
      receivedOn: input.receivedOn,
      reduceOriginalCost:
        attributionScope === "company_pool"
          ? false
          : (input.reduceOriginalCost ?? true),
      evidenceReference,
      evidenceFileId,
      note
    };
  }

  private normalizeRegisterInput(input: RegisterProjectCashReturnDto) {
    const expectedRegistrationId = input.expectedRegistrationId?.trim() || null;
    const idempotencyKey = input.idempotencyKey?.trim();
    const openingTreatment: FundReceiptOpeningTreatment = input.openingTreatment ?? "post_opening_add";
    if (!idempotencyKey) {
      throw new BadRequestException("请保留原提交凭据后重试");
    }
    if (openingTreatment === "post_opening_add" && !expectedRegistrationId) {
      throw new BadRequestException("请核对公共现金账户最新余额版本");
    }
    return {
      expectedRegistrationId,
      openingTreatment,
      idempotencyKey,
      ...this.normalizeCommonFields(input)
    };
  }

  private normalizeResubmitInput(input: ResubmitProjectCashReturnDto) {
    return {
      openingTreatment: (input.openingTreatment ?? "included_in_opening") as FundReceiptOpeningTreatment,
      ...this.normalizeCommonFields(input)
    };
  }

  private normalizeDraftInput(input: UpdateProjectCashReturnDraftDto) {
    return {
      openingTreatment: (input.openingTreatment ?? "included_in_opening") as FundReceiptOpeningTreatment,
      ...this.normalizeCommonFields(input)
    };
  }

  private async lockRecordForUpdate(tx: Tx, id: string): Promise<void> {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM public."ProjectCashReturnRegistration" WHERE id = ${id} FOR UPDATE
      `);
    }
  }

  private async resolveSourceLink(
    tx: Tx,
    projectId: string,
    normalized: ReturnType<FundAccountCashReturnService["normalizeCommonFields"]>
  ) {
    let contractId: string | null = null;
    let affiliateContractFactId: string | null = null;
    let linkedCompanyEntityId: string | null = null;
    let linkedCompanyNameSnapshot: string | null = null;
    let contractCodeSnapshot: string | null = null;
    let contractNameSnapshot: string | null = null;
    let counterpartyName: string | null = normalized.counterpartyName;

    if (normalized.sourceKind === "inside_contract") {
      if (normalized.contractId) {
        const contract = await tx.contract.findFirst({
          where: { id: normalized.contractId, projectId, voidedAt: null },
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
        if (!contract) throw new BadRequestException("所选表内合同不存在、已作废或不属于本项目");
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
          isHistoricalUpwardDraft((effectiveVersion.draftData ?? null) as Prisma.JsonValue) ||
          isBridgedChangeSupplementCarrier(contract, {
            draftData: effectiveVersion.draftData,
            status: effectiveVersion.status ?? "effective"
          })
        ) {
          throw new BadRequestException("表内合同仅允许关联已生效的我方主体下游合同（不支持未生效草稿、对上合同、桥接补充协议载体或表外合同）");
        }
        const resolvedContractCompanyId =
          contract.companyEntityId ?? effectiveVersion.companyEntityIdSnapshot ?? null;
        contractId = contract.id;
        contractCodeSnapshot = contract.code ?? contract.temporaryCode ?? null;
        contractNameSnapshot = contract.name;
        if (!counterpartyName) counterpartyName = contract.counterparty;
        if (
          normalized.linkedCompanyEntityId &&
          resolvedContractCompanyId &&
          normalized.linkedCompanyEntityId !== resolvedContractCompanyId
        ) {
          throw new BadRequestException("所选关联公司与关联合同的签约主体不一致");
        }
        linkedCompanyEntityId = normalized.linkedCompanyEntityId ?? resolvedContractCompanyId;
      } else {
        linkedCompanyEntityId = normalized.linkedCompanyEntityId;
      }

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
    } else if (normalized.sourceKind === "outside_contract") {
      if (normalized.affiliateContractFactId) {
        const fact = await tx.projectAffiliateContractFact.findFirst({
          where: { id: normalized.affiliateContractFactId, projectId, status: "confirmed" },
          select: { id: true, externalContractReference: true, counterpartyName: true }
        });
        if (!fact) throw new BadRequestException("所选表外合同不存在、未确认或不属于本项目");
        affiliateContractFactId = fact.id;
        contractCodeSnapshot = fact.externalContractReference;
        contractNameSnapshot = fact.externalContractReference;
        if (!counterpartyName) counterpartyName = fact.counterpartyName;
      } else if (normalized.contractId) {
        // #665 historical outside contract stored in Contract + ContractVersion(signingSubjectType='affiliate').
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
        if (!contract) throw new BadRequestException("所选表外合同不存在、已作废或不属于本项目");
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
          isHistoricalUpwardDraft((effectiveVersion.draftData ?? null) as Prisma.JsonValue) ||
          isBridgedChangeSupplementCarrier(contract, {
            draftData: effectiveVersion.draftData,
            status: effectiveVersion.status ?? "effective"
          })
        ) {
          throw new BadRequestException("表外合同仅允许关联已生效的表外下游合同记录（不支持对上合同或桥接补充协议载体）");
        }
        contractId = contract.id;
        contractCodeSnapshot = contract.code ?? contract.temporaryCode ?? null;
        contractNameSnapshot = contract.name;
        if (!counterpartyName) counterpartyName = contract.counterparty;
      }
    }

    return {
      contractId,
      affiliateContractFactId,
      linkedCompanyEntityId,
      linkedCompanyNameSnapshot,
      contractCodeSnapshot,
      contractNameSnapshot,
      counterpartyName
    };
  }

  private async nextCode(tx: Tx, receivedOn: string): Promise<string> {
    const dayTag = receivedOn.replaceAll("-", "") || chinaDateOnly().replaceAll("-", "");
    const prefix = `XJHL-${dayTag}-`;
    return nextDailySequentialCode(tx.projectCashReturnRegistration, prefix);
  }

  private mutationView(
    record: {
      id: string;
      code: string;
      status: string;
      openingTreatment: string;
      anchorAsOfDate: string;
      revision: number;
      registrationId: string | null;
      sourceBatchId: string | null;
      grossReturnedAmountCents: bigint;
      handlingFeeAmountCents: bigint;
      netCashReceivedCents: bigint;
      idempotencyKey: string;
    },
    balanceYuan: Prisma.Decimal | null
  ) {
    return {
      id: record.id,
      code: record.code,
      status: record.status as FundReceiptStatus,
      openingTreatment: record.openingTreatment as FundReceiptOpeningTreatment,
      anchorAsOfDate: record.anchorAsOfDate,
      revision: record.revision,
      idempotencyKey: record.idempotencyKey,
      registrationId: record.registrationId,
      sourceBatchId: record.sourceBatchId,
      grossReturnedAmountYuan: centsToYuanText(record.grossReturnedAmountCents),
      handlingFeeAmountYuan: centsToYuanText(record.handlingFeeAmountCents),
      netCashReceivedYuan: centsToYuanText(record.netCashReceivedCents),
      registeredBalanceYuan: balanceYuan ? balanceYuan.toFixed(4) : null
    };
  }

  private activeRoles(tx: Tx, actorId: string) {
    return this.roles.resolveActiveRoleScopesInTransaction(tx, actorId).catch(() => {
      throw new ForbiddenException("当前账号缺少有效公司级岗位");
    });
  }

  private async requireWriteRole(tx: Tx, actorId: string) {
    const roles = await this.activeRoles(tx, actorId);
    if (!roles.some(role => FUND_RECEIPT_WRITE_ROLES.includes(role))) {
      throw new ForbiddenException("项目现金回流登记仅限公共现金保管人（综合部主管）、出纳或财务主管办理");
    }
    return roles;
  }
}
