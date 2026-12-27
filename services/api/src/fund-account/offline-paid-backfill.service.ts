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
  buildEmployeeLoanBorrowerKey,
  chinaDateOnly,
  normalizeExternalLoanBorrowerName,
  parseEmployeeLoanBorrowerKey,
  PRIMARY_COST_CATEGORY_CODES,
  requiredPastChinaDate,
  tryBuildEmployeeLoanBorrowerKey,
  type BankFeeAllocationAdjustmentInput,
  type BankFeeOpeningTreatment,
  type PrimaryCostCategoryCode,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import { FundReceiptReviewNotificationService } from "./fund-receipt-review-notification.service";
import { uploadMultipartPrivateFile, type DiskOrMemoryUploadedFile } from "../file/uploaded-file";
import { availableRegisteredBalance, RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import {
  type CancelOfflinePaidBackfillDto,
  type ConfirmOfflinePaidBackfillDto,
  type CreateOfflinePaidBackfillDto,
  type ListOfflinePaidBackfillsQueryDto,
  type OfflineBackfillBusinessType,
  type OfflineBackfillLoanOffsetStatus,
  type OfflineBackfillOpeningTreatment,
  type OfflineBackfillSourceAllocationDto,
  type ResubmitOfflinePaidBackfillDto,
  type ReturnOfflinePaidBackfillDto,
  type ReverseOfflinePaidBackfillDto,
  type UpdateOfflinePaidBackfillDraftDto,
  type WithdrawOfflinePaidBackfillDto
} from "./offline-paid-backfill.dto";
import { currentPublicCashCustodian } from "./public-cash-custodian";
import { nextDailySequentialCode } from "./fund-account-code";
import { BankFeeService } from "./bank-fee.service";
import { planAccountSourceAllocations } from "./fund-source-auto-allocation.helper";
import {
  assertAttachedBankFeeAccountEligible,
  mapBankFeeAllocationsAcrossBatchLineage,
  parseOptionalAttachedBankFeeCents
} from "./bank-fee-validation";
import { hasSubsequentConfirmedCorrection } from "./fund-source-batch-occupancy";
import { invalidateProjectCloseForOfflinePaidBackfill } from "../project-close-profit/project-close-impact-invalidation";

export const OFFLINE_BACKFILL_READ_ROLES: readonly RoleKey[] = [
  "comprehensive_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager"
];

export const OFFLINE_BACKFILL_CREATE_ROLES: readonly RoleKey[] = [
  "comprehensive_director",
  "finance_staff",
  "finance_director"
];

export const OFFLINE_BACKFILL_BUSINESS_TYPE_LABELS: Readonly<Record<OfflineBackfillBusinessType, string>> = {
  expense_reimbursement: "费用报销",
  incidental_expense: "无合同日常直接付款",
  spot_procurement_payment: "零星材料采购付款",
  employee_loan: "员工暂支备用金"
};

export const OFFLINE_BACKFILL_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: "草稿",
  pending_review: "待财务主管复核",
  returned: "已退回待修改",
  confirmed: "已生效",
  reversed: "已冲销作废",
  cancelled: "已放弃"
};

export interface OfflineBackfillLoanOffsetState {
  loanOffsetStatus: OfflineBackfillLoanOffsetStatus | null;
  loanOffsetAmountCents: bigint;
  loanRepaidAmountCents: bigint;
  remainingLoanAmountCents: bigint;
}

export function resolveOfflineBackfillLoanOffsetState(params: {
  businessType: OfflineBackfillBusinessType;
  openingTreatment: OfflineBackfillOpeningTreatment;
  paidAmountCents: bigint;
  loanOffsetStatus?: OfflineBackfillLoanOffsetStatus | null;
  loanOffsetAmountCents?: string | null;
  loanRepaidAmountCents?: string | null;
  invoiceFileId?: string | null;
}): OfflineBackfillLoanOffsetState {
  if (params.businessType !== "employee_loan") {
    return {
      loanOffsetStatus: null,
      loanOffsetAmountCents: 0n,
      loanRepaidAmountCents: 0n,
      remainingLoanAmountCents: 0n
    };
  }

  const loanOffsetStatus: OfflineBackfillLoanOffsetStatus = params.loanOffsetStatus ?? "none";
  if (loanOffsetStatus === "none") {
    return {
      loanOffsetStatus,
      loanOffsetAmountCents: 0n,
      loanRepaidAmountCents: 0n,
      remainingLoanAmountCents: params.paidAmountCents
    };
  }
  if (loanOffsetStatus === "full") {
    if (!params.invoiceFileId) {
      throw new BadRequestException("员工暂支已全部发票冲抵结清时，请上传发票/冲抵凭据");
    }
    return {
      loanOffsetStatus,
      loanOffsetAmountCents: params.paidAmountCents,
      loanRepaidAmountCents: 0n,
      remainingLoanAmountCents: 0n
    };
  }
  if (loanOffsetStatus !== "partial") {
    throw new BadRequestException("无效的员工暂支冲抵状态");
  }

  const loanOffsetAmountCents = parseNonNegativeCents(params.loanOffsetAmountCents, "已发票冲抵金额");
  const loanRepaidAmountCents = parseNonNegativeCents(params.loanRepaidAmountCents, "已退回现金金额");
  if (params.openingTreatment === "post_opening_deduct" && loanRepaidAmountCents > 0n) {
    throw new BadRequestException(
      "最近余额核对之后扣减当前余额的员工暂支不可直接抵扣退回现金；请先按原借支金额补录挂账，再通过「暂支余款退回」单独登记现金入账，确保余额与流水一出一进严格一致"
    );
  }
  if (loanOffsetAmountCents === 0n && loanRepaidAmountCents === 0n) {
    throw new BadRequestException("部分冲抵时，已发票冲抵金额与已退回金额不能同时为 0");
  }
  if (loanOffsetAmountCents + loanRepaidAmountCents > params.paidAmountCents) {
    throw new BadRequestException("已冲抵金额与已退回金额合计不能超过原暂支金额");
  }
  const remainingLoanAmountCents = params.paidAmountCents - loanOffsetAmountCents - loanRepaidAmountCents;
  if (loanOffsetAmountCents > 0n && !params.invoiceFileId) {
    throw new BadRequestException("填写了已发票冲抵金额，请上传对应发票/冲抵凭据");
  }

  return {
    loanOffsetStatus,
    loanOffsetAmountCents,
    loanRepaidAmountCents,
    remainingLoanAmountCents
  };
}

export const OFFLINE_BACKFILL_EXPENSE_CATEGORY_PRESETS: ReadonlyArray<{
  label: string;
  costCategoryCode: PrimaryCostCategoryCode;
}> = [
  { label: "零星材料", costCategoryCode: "material" },
  { label: "班组及临时人工", costCategoryCode: "crew_and_labor" },
  { label: "机械维修与租赁", costCategoryCode: "machinery_and_rental" },
  { label: "工地临设及措施费", costCategoryCode: "site_construction_and_measures" },
  { label: "差旅与交通燃油", costCategoryCode: "project_daily_expense" },
  { label: "餐费与业务招待", costCategoryCode: "project_daily_expense" },
  { label: "办公用品与水电物业", costCategoryCode: "project_daily_expense" },
  { label: "其他零星费用", costCategoryCode: "other_project_cost" }
];

const validCostCategorySet = new Set<string>(PRIMARY_COST_CATEGORY_CODES);

export interface ExternalLoanBorrowerScopeBalance {
  scopeKey: string;
  projectId: string | null;
  companyEntityId: string | null;
  balanceAmountCents: string;
  reservedOffsetAmountCents: string;
  availableOffsetAmountCents: string;
}

export interface ExternalLoanBorrowerOption {
  borrowerKey: string;
  name: string;
  phone: string | null;
  totalBalanceAmountCents: string;
  scopes: ExternalLoanBorrowerScopeBalance[];
}

function normalizeOptionalStrictText(
  raw: string | null | undefined,
  label: string,
  maxLength: number
): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new BadRequestException(`${label}不能为空白`);
  }
  if (trimmed.length > maxLength) {
    throw new BadRequestException(`${label}不能超过 ${maxLength} 字`);
  }
  return trimmed;
}

type NormalizedAllocation = { sourceBatchId: string; amountCents: bigint };
type StoredPlannedAllocation = { sourceBatchId: string; amountCents: string };
type StoredPlannedFundingEnvelope = {
  allocations: StoredPlannedAllocation[];
  bankFeeCents: string;
  feeSourceAllocations?: BankFeeAllocationAdjustmentInput[];
};

function encodePlannedBackfillFunding(
  allocations: StoredPlannedAllocation[] | null,
  bankFeeCents: bigint,
  feeSourceAllocations?: readonly BankFeeAllocationAdjustmentInput[]
): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (bankFeeCents <= 0n) {
    return allocations ?? Prisma.JsonNull;
  }
  const normalizedFeeAllocs = feeSourceAllocations?.length
    ? feeSourceAllocations.map((line) => ({
        sourceBatchId: line.sourceBatchId.trim(),
        ...(line.amountYuan !== undefined ? { amountYuan: line.amountYuan } : {}),
        ...(line.amountCents !== undefined ? { amountCents: String(line.amountCents) } : {})
      }))
    : undefined;
  const envelope: StoredPlannedFundingEnvelope = {
    allocations: allocations ?? [],
    bankFeeCents: bankFeeCents.toString(),
    ...(normalizedFeeAllocs ? { feeSourceAllocations: normalizedFeeAllocs } : {})
  };
  return envelope as unknown as Prisma.InputJsonValue;
}

function decodePlannedBackfillFunding(raw: Prisma.JsonValue | null | undefined): {
  allocations: StoredPlannedAllocation[];
  bankFeeCents: bigint;
  feeSourceAllocations: BankFeeAllocationAdjustmentInput[] | undefined;
} {
  if (Array.isArray(raw)) {
    return {
      allocations: raw as StoredPlannedAllocation[],
      bankFeeCents: 0n,
      feeSourceAllocations: undefined
    };
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const allocations = Array.isArray(obj.allocations)
      ? (obj.allocations as StoredPlannedAllocation[])
      : [];
    const bankFeeCents =
      typeof obj.bankFeeCents === "string" && /^\d+$/u.test(obj.bankFeeCents)
        ? BigInt(obj.bankFeeCents)
        : 0n;
    const feeSourceAllocations = Array.isArray(obj.feeSourceAllocations)
      ? (obj.feeSourceAllocations as BankFeeAllocationAdjustmentInput[])
      : undefined;
    return { allocations, bankFeeCents, feeSourceAllocations };
  }
  return { allocations: [], bankFeeCents: 0n, feeSourceAllocations: undefined };
}

function parsePositiveCents(raw: string, label: string): bigint {
  if (!/^\d+$/u.test(raw)) throw new BadRequestException(`${label}格式不正确`);
  const value = BigInt(raw);
  if (value <= 0n) throw new BadRequestException(`${label}必须大于 0`);
  return value;
}

function parseNonNegativeCents(raw: string | null | undefined, label: string): bigint {
  if (raw === null || raw === undefined || raw === "") return 0n;
  if (!/^\d+$/u.test(raw)) throw new BadRequestException(`${label}格式不正确`);
  const value = BigInt(raw);
  if (value < 0n) throw new BadRequestException(`${label}不能为负数`);
  return value;
}

function normalizeAllocations(
  allocations: readonly OfflineBackfillSourceAllocationDto[] | undefined,
  expectedCents: bigint
): NormalizedAllocation[] {
  if (!allocations?.length) {
    throw new BadRequestException("请明确扣减的资金来源池及对应金额");
  }
  const lines = allocations
    .map(item => ({
      sourceBatchId: item.sourceBatchId.trim(),
      amountCents: parsePositiveCents(item.amountCents, "来源分摊金额")
    }))
    .sort((a, b) => a.sourceBatchId.localeCompare(b.sourceBatchId));
  if (new Set(lines.map(item => item.sourceBatchId)).size !== lines.length) {
    throw new BadRequestException("资金来源分摊不能重复选择同一批次");
  }
  const total = lines.reduce((sum, item) => sum + item.amountCents, 0n);
  if (total !== expectedCents) {
    throw new BadRequestException("资金来源分摊合计必须等于实际付款金额");
  }
  return lines;
}

function resolveCostCategoryCode(
  businessType: OfflineBackfillBusinessType,
  rawCostCategoryCode: string | null | undefined,
  expenseCategory: string | null | undefined
): PrimaryCostCategoryCode {
  if (rawCostCategoryCode && validCostCategorySet.has(rawCostCategoryCode)) {
    return rawCostCategoryCode as PrimaryCostCategoryCode;
  }
  if (expenseCategory) {
    const preset = OFFLINE_BACKFILL_EXPENSE_CATEGORY_PRESETS.find(item => item.label === expenseCategory);
    if (preset) return preset.costCategoryCode;
  }
  if (businessType === "spot_procurement_payment") return "material";
  return "project_daily_expense";
}

function isBatchEligibleForProject(
  batch: { projectStatus: string; projectId: string | null }
): boolean {
  return (
    batch.projectStatus === "project" ||
    batch.projectStatus === "pending" ||
    batch.projectStatus === "company_daily"
  );
}

function occurredAtDate(dateOnly: string): Date {
  return new Date(`${dateOnly}T04:00:00.000Z`);
}

function hashPayload(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function formatCentsToYuan(cents: bigint): string {
  return new RegisteredBalanceDecimal(cents.toString()).div(100).toFixed(2);
}

@Injectable()
export class OfflinePaidBackfillService {
  private readonly roles: CompanyRoleResolverService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly reviewNotifications?: FundReceiptReviewNotificationService,
    @Optional() private readonly bankFees?: BankFeeService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
  }

  private async lockBackfillRecord(tx: Prisma.TransactionClient, id: string): Promise<void> {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM public."OfflinePaidBackfillRecord" WHERE id = ${id} FOR UPDATE`
      );
    }
  }

  private async resolveRoles(tx: Prisma.TransactionClient, userId: string): Promise<RoleKey[]> {
    try {
      return await this.roles.resolveActiveRoleScopesInTransaction(tx, userId);
    } catch {
      throw new ForbiddenException("当前账号缺少有效公司级岗位，无法办理线下补录");
    }
  }

  private async generateCode(tx: Prisma.TransactionClient, paidOn: string): Promise<string> {
    const dateStamp = paidOn.replace(/-/gu, "");
    const prefix = `BL-${dateStamp}-`;
    return nextDailySequentialCode(tx.offlinePaidBackfillRecord, prefix);
  }

  private async resolveActivePublicCashCustodianId(
    tx: Prisma.TransactionClient,
    accountId: string
  ): Promise<string | null> {
    return currentPublicCashCustodian(tx, accountId);
  }

  async options(actorUserId: string) {
    return this.prisma.$transaction(async tx => {
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      if (!actorRoles.some(role => OFFLINE_BACKFILL_CREATE_ROLES.includes(role))) {
        throw new ForbiddenException("只有综合部主管、出纳或财务主管可以进入补录页面");
      }

      const isComprehensiveDirector = actorRoles.includes("comprehensive_director");
      const isFinanceStaff = actorRoles.includes("finance_staff");
      const isFinanceDirector = actorRoles.includes("finance_director");

      const txDelegates = tx as unknown as {
        employeeProjectLoanAccount?: {
          findMany?: (args: Record<string, unknown>) => Promise<
            Array<{
              borrowerKind?: string;
              borrowerKey: string;
              borrowerNameSnapshot: string | null;
              borrowerPhoneSnapshot: string | null;
              scopeKey: string;
              projectId: string | null;
              companyEntityId: string | null;
              balanceAmountCents: bigint;
              reservedOffsetAmountCents: bigint;
            }>
          >;
        };
        expenseClaim?: {
          findMany?: (args: Record<string, unknown>) => Promise<
            Array<{
              claimType?: string;
              applicantUserId?: string | null;
              status?: string;
              projectId?: string | null;
              applicantNameSnapshot: string;
              applicantPhoneSnapshot: string | null;
            }>
          >;
        };
        offlinePaidBackfillRecord?: {
          findMany?: (args: Record<string, unknown>) => Promise<
            Array<{
              businessType?: string;
              loanBorrowerUserId?: string | null;
              status?: string;
              projectId?: string | null;
              loanBorrowerNameSnapshot?: string | null;
              loanBorrowerPhoneSnapshot?: string | null;
            }>
          >;
        };
      };

      const [persistedAccounts, projects, users] = await Promise.all([
        tx.registeredFundAccount.findMany({
          include: {
            company: true,
            registrations: {
              include: { sources: true },
              orderBy: { version: "desc" }
            },
            publicCashCustody: { select: { currentCustodianId: true } }
          }
        }),
        tx.project.findMany({
          where: { isActive: true },
          select: { id: true, code: true, name: true },
          orderBy: { name: "asc" }
        }),
        tx.user.findMany({
          where: { isActive: true },
          select: { id: true, name: true },
          orderBy: { name: "asc" }
        })
      ]);

      const visibleProjectIdList = projects.map(project => project.id);
      const visibleProjectIds = new Set(visibleProjectIdList);
      const projectVisibilityWhere =
        visibleProjectIdList.length > 0
          ? { OR: [{ projectId: null }, { projectId: { in: visibleProjectIdList } }] }
          : { projectId: null };

      const [externalLoanAccounts, externalLoanClaims, externalLoanBackfills] =
        await Promise.all([
          typeof txDelegates.employeeProjectLoanAccount?.findMany === "function"
            ? txDelegates.employeeProjectLoanAccount.findMany({
                where: {
                  borrowerKind: "external_person",
                  ...projectVisibilityWhere
                },
                select: {
                  borrowerKind: true,
                  borrowerKey: true,
                  borrowerNameSnapshot: true,
                  borrowerPhoneSnapshot: true,
                  scopeKey: true,
                  projectId: true,
                  companyEntityId: true,
                  balanceAmountCents: true,
                  reservedOffsetAmountCents: true
                },
                orderBy: [{ updatedAt: "desc" }]
              })
            : Promise.resolve([]),
          typeof txDelegates.expenseClaim?.findMany === "function"
            ? txDelegates.expenseClaim.findMany({
                where: {
                  claimType: "loan",
                  applicantUserId: null,
                  status: { notIn: ["voided", "rejected", "withdrawn"] },
                  ...projectVisibilityWhere
                },
                select: {
                  claimType: true,
                  applicantUserId: true,
                  status: true,
                  projectId: true,
                  applicantNameSnapshot: true,
                  applicantPhoneSnapshot: true
                },
                orderBy: [{ updatedAt: "desc" }]
              })
            : Promise.resolve([]),
          typeof txDelegates.offlinePaidBackfillRecord?.findMany === "function"
            ? txDelegates.offlinePaidBackfillRecord.findMany({
                where: {
                  businessType: "employee_loan",
                  loanBorrowerUserId: null,
                  loanBorrowerNameSnapshot: { not: null },
                  status: { not: "reversed" },
                  ...projectVisibilityWhere
                },
                select: {
                  businessType: true,
                  loanBorrowerUserId: true,
                  status: true,
                  projectId: true,
                  loanBorrowerNameSnapshot: true,
                  loanBorrowerPhoneSnapshot: true
                },
                orderBy: [{ updatedAt: "desc" }]
              })
            : Promise.resolve([])
        ]);

      const externalBorrowerMap = new Map<
        string,
        {
          borrowerKey: string;
          name: string;
          phone: string | null;
          totalBalance: bigint;
          scopes: ExternalLoanBorrowerScopeBalance[];
        }
      >();
      const ensureExternalBorrower = (
        borrowerKey: string,
        rawName: string,
        rawPhone: string | null | undefined
      ) => {
        const trimmedName = rawName.trim();
        const trimmedPhone = rawPhone?.trim() || null;
        let entry = externalBorrowerMap.get(borrowerKey);
        if (!entry) {
          entry = {
            borrowerKey,
            name: trimmedName,
            phone: trimmedPhone,
            totalBalance: 0n,
            scopes: []
          };
          externalBorrowerMap.set(borrowerKey, entry);
        } else if (!entry.phone && trimmedPhone) {
          entry.phone = trimmedPhone;
        }
        return entry;
      };

      for (const loanAccount of externalLoanAccounts) {
        if (loanAccount.borrowerKind && loanAccount.borrowerKind !== "external_person") {
          continue;
        }
        if (!loanAccount.borrowerKey?.startsWith("external:")) {
          continue;
        }
        if (loanAccount.projectId !== null && !visibleProjectIds.has(loanAccount.projectId)) {
          continue;
        }
        let parsedName: string | null = null;
        try {
          parsedName = parseEmployeeLoanBorrowerKey(loanAccount.borrowerKey).normalizedName;
        } catch {
          parsedName = null;
        }
        const displayName = loanAccount.borrowerNameSnapshot?.trim() || parsedName || "";
        if (!displayName) continue;
        const entry = ensureExternalBorrower(
          loanAccount.borrowerKey,
          displayName,
          loanAccount.borrowerPhoneSnapshot
        );
        const balance = loanAccount.balanceAmountCents ?? 0n;
        const reserved = loanAccount.reservedOffsetAmountCents ?? 0n;
        const available = balance > reserved ? balance - reserved : 0n;
        entry.totalBalance += balance;
        entry.scopes.push({
          scopeKey: loanAccount.scopeKey,
          projectId: loanAccount.projectId ?? null,
          companyEntityId: loanAccount.companyEntityId ?? null,
          balanceAmountCents: balance.toString(),
          reservedOffsetAmountCents: reserved.toString(),
          availableOffsetAmountCents: available.toString()
        });
      }

      for (const claim of externalLoanClaims) {
        if (
          (claim.claimType && claim.claimType !== "loan") ||
          claim.applicantUserId ||
          (claim.status && ["voided", "rejected", "withdrawn"].includes(claim.status))
        ) {
          continue;
        }
        if (
          claim.projectId !== null &&
          claim.projectId !== undefined &&
          !visibleProjectIds.has(claim.projectId)
        ) {
          continue;
        }
        const keyResult = tryBuildEmployeeLoanBorrowerKey({
          externalName: claim.applicantNameSnapshot
        });
        if (!keyResult || keyResult.borrowerKind !== "external_person") continue;
        ensureExternalBorrower(
          keyResult.borrowerKey,
          claim.applicantNameSnapshot,
          claim.applicantPhoneSnapshot
        );
      }

      for (const backfill of externalLoanBackfills) {
        if (
          (backfill.businessType && backfill.businessType !== "employee_loan") ||
          backfill.loanBorrowerUserId ||
          backfill.status === "reversed"
        ) {
          continue;
        }
        if (
          backfill.projectId !== null &&
          backfill.projectId !== undefined &&
          !visibleProjectIds.has(backfill.projectId)
        ) {
          continue;
        }
        const name = backfill.loanBorrowerNameSnapshot?.trim();
        if (!name) continue;
        const keyResult = tryBuildEmployeeLoanBorrowerKey({ externalName: name });
        if (!keyResult || keyResult.borrowerKind !== "external_person") continue;
        ensureExternalBorrower(
          keyResult.borrowerKey,
          name,
          backfill.loanBorrowerPhoneSnapshot
        );
      }

      const externalLoanBorrowers: ExternalLoanBorrowerOption[] = [
        ...externalBorrowerMap.values()
      ]
        .sort((a, b) => {
          if (b.totalBalance !== a.totalBalance) {
            return b.totalBalance > a.totalBalance ? 1 : -1;
          }
          return a.name.localeCompare(b.name, "zh");
        })
        .map(item => ({
          borrowerKey: item.borrowerKey,
          name: item.name,
          phone: item.phone,
          totalBalanceAmountCents: item.totalBalance.toString(),
          scopes: [...item.scopes].sort((a, b) => a.scopeKey.localeCompare(b.scopeKey))
        }));

      const accounts = [];
      for (const account of persistedAccounts) {
        const current = account.registrations.find(row => row.status === "confirmed");
        if (!current) continue;
        const hasPendingCorrection = account.registrations.some(row => row.status === "pending_review");
        const available = await availableRegisteredBalance(tx, current);

        if (account.kind === "public_cash") {
          const isCustodian = isComprehensiveDirector && account.publicCashCustody?.currentCustodianId === actorUserId;
          const allowedOpeningTreatments: OfflineBackfillOpeningTreatment[] = [];
          if (isCustodian) {
            allowedOpeningTreatments.push("post_opening_deduct", "included_in_opening");
          } else if (isFinanceStaff || isFinanceDirector) {
            allowedOpeningTreatments.push("included_in_opening");
          }
          if (!allowedOpeningTreatments.length) continue;

          accounts.push({
            scopeKey: account.scopeKey,
            name: "公共现金",
            kind: "public_cash" as const,
            asOfDate: current.asOfDate,
            currentRegistrationId: current.id,
            balanceYuan: available.balanceYuan?.toFixed(4) ?? null,
            hasPendingCorrection,
            allowedOpeningTreatments,
            directConfirm: isCustodian,
            requiresPasswordOnSubmit: isCustodian,
            sources: available.sources.map(source => ({
              id: source.id,
              sourceStatus: source.sourceStatus,
              sourceName: source.sourceName,
              projectStatus: source.projectStatus,
              projectId: source.projectId,
              amountYuan: source.amountYuan.toFixed(4)
            }))
          });
        } else if (account.kind === "company" && account.company?.isActive) {
          if (!isFinanceStaff && !isFinanceDirector) continue;
          accounts.push({
            scopeKey: account.scopeKey,
            name: account.company.name,
            kind: "company" as const,
            asOfDate: current.asOfDate,
            currentRegistrationId: current.id,
            balanceYuan: available.balanceYuan?.toFixed(4) ?? null,
            hasPendingCorrection,
            allowedOpeningTreatments: ["post_opening_deduct", "included_in_opening"] as OfflineBackfillOpeningTreatment[],
            directConfirm: false,
            requiresPasswordOnSubmit: false,
            sources: available.sources.map(source => ({
              id: source.id,
              sourceStatus: source.sourceStatus,
              sourceName: source.sourceName,
              projectStatus: source.projectStatus,
              projectId: source.projectId,
              amountYuan: source.amountYuan.toFixed(4)
            }))
          });
        }
      }

      accounts.sort((a, b) => (a.kind === "public_cash" ? -1 : b.kind === "public_cash" ? 1 : a.name.localeCompare(b.name, "zh")));

      return {
        accounts,
        projects,
        employees: users,
        externalLoanBorrowers,
        expenseCategories: OFFLINE_BACKFILL_EXPENSE_CATEGORY_PRESETS,
        canCreate: accounts.length > 0
      };
    });
  }

  async uploadProofFile(actorUserId: string, file: DiskOrMemoryUploadedFile | undefined, idempotencyKey?: string) {
    if (!file) throw new BadRequestException("请选择要上传的凭据文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");
    await this.prisma.$transaction(async tx => {
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      if (!actorRoles.some(role => OFFLINE_BACKFILL_CREATE_ROLES.includes(role))) {
        throw new ForbiddenException("只有综合部主管、出纳或财务主管可以上传补录凭据");
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorUserId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  private async validateNormalizedForm(
    tx: Prisma.TransactionClient,
    input: Omit<CreateOfflinePaidBackfillDto, "idempotencyKey"> & { idempotencyKey?: string }
  ) {
    requiredPastChinaDate(input.paidOn, "实际付款日期");
    const paidAmountCents = parsePositiveCents(input.paidAmountCents, "实际付款金额");
    const summary = input.summary.trim();
    if (!summary) throw new BadRequestException("请填写业务摘要");
    const reason = input.reason?.trim() || summary;

    const approvalProofFileId = input.approvalProofFileId.trim();
    const paymentVoucherFileId = input.combinedApprovalAndPaymentProof ? null : (input.paymentVoucherFileId?.trim() || null);
    if (!approvalProofFileId) throw new BadRequestException("请上传线下已签批依据");
    if (!input.combinedApprovalAndPaymentProof) {
      if (!paymentVoucherFileId) throw new BadRequestException("请上传实际付款凭证，或勾选「签批与付款在同一张单据上」合并上传");
      if (paymentVoucherFileId === approvalProofFileId) {
        throw new BadRequestException("分开上传时签批依据与付款凭证不能为同一份文件；若在同一张单据上请勾选合并上传");
      }
    }

    const invoiceFileId = input.invoiceFileId?.trim() || null;
    const repaymentVoucherFileId = input.repaymentVoucherFileId?.trim() || null;

    let projectId: string | null = input.projectId?.trim() || null;
    let projectNameSnapshot: string | null = null;
    if (projectId) {
      const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true, name: true } });
      if (!project) throw new BadRequestException("所选项目不存在，请刷新后重试");
      projectId = project.id;
      projectNameSnapshot = project.name;
    }

    const rawLoanBorrowerUserId = normalizeOptionalStrictText(input.loanBorrowerUserId, "借款员工标识", 200);
    const rawLoanBorrowerName = normalizeOptionalStrictText(input.loanBorrowerName, "非系统内借款人姓名", 200);
    const rawLoanBorrowerPhone = normalizeOptionalStrictText(input.loanBorrowerPhone, "非系统内借款人联系电话", 50);

    let loanBorrowerUserId: string | null = null;
    let loanBorrowerNameSnapshot: string | null = null;
    let loanBorrowerPhoneSnapshot: string | null = null;
    let payeeName = input.payeeName?.trim() || "";

    if (input.businessType === "employee_loan") {
      if (rawLoanBorrowerUserId && rawLoanBorrowerName) {
        throw new BadRequestException("借款人不能同时填写系统员工与非系统内人员姓名");
      }
      if (!rawLoanBorrowerUserId && !rawLoanBorrowerName) {
        throw new BadRequestException("补录员工暂支备用金请选择借款员工或填写非系统内借款人姓名");
      }
      if (rawLoanBorrowerUserId && rawLoanBorrowerPhone) {
        throw new BadRequestException("选择系统内员工借款时，不需要填写非系统内借款人联系电话");
      }

      if (rawLoanBorrowerUserId) {
        const borrower = await tx.user.findUnique({
          where: { id: rawLoanBorrowerUserId },
          select: { id: true, name: true, isActive: true }
        });
        if (!borrower || borrower.isActive === false) {
          throw new BadRequestException("所选借款员工不存在或已停用");
        }
        loanBorrowerUserId = borrower.id;
        payeeName = borrower.name;
      } else {
        const normalizedExternalName = normalizeExternalLoanBorrowerName(rawLoanBorrowerName);
        if (!normalizedExternalName) {
          throw new BadRequestException("非系统内借款人姓名不能为空白");
        }
        loanBorrowerNameSnapshot = rawLoanBorrowerName;
        loanBorrowerPhoneSnapshot = rawLoanBorrowerPhone;
        payeeName = rawLoanBorrowerName!;
      }
    } else {
      if (rawLoanBorrowerUserId || rawLoanBorrowerName || rawLoanBorrowerPhone) {
        throw new BadRequestException("非暂支备用金业务类型不能填写借款人信息");
      }
      if (!payeeName) throw new BadRequestException("请填写收款方（收款人或供应商名称）");
    }

    const {
      loanOffsetStatus,
      loanOffsetAmountCents,
      loanRepaidAmountCents,
      remainingLoanAmountCents
    } = resolveOfflineBackfillLoanOffsetState({
      businessType: input.businessType,
      openingTreatment: input.openingTreatment,
      paidAmountCents,
      loanOffsetStatus: input.loanOffsetStatus,
      loanOffsetAmountCents: input.loanOffsetAmountCents,
      loanRepaidAmountCents: input.loanRepaidAmountCents,
      invoiceFileId
    });

    const expenseCategory = input.expenseCategory?.trim() || null;
    const costCategoryCode = resolveCostCategoryCode(input.businessType, input.costCategoryCode, expenseCategory);

    return {
      businessType: input.businessType,
      scopeKey: input.scopeKey.trim(),
      openingTreatment: input.openingTreatment,
      paidOn: input.paidOn,
      paidAmountCents,
      projectId,
      projectNameSnapshot,
      expenseCategory,
      costCategoryCode,
      payeeName,
      loanBorrowerUserId,
      loanBorrowerNameSnapshot,
      loanBorrowerPhoneSnapshot,
      loanOffsetStatus,
      loanOffsetAmountCents,
      loanRepaidAmountCents,
      remainingLoanAmountCents,
      summary,
      reason,
      offlineDocumentNo: input.offlineDocumentNo?.trim() || null,
      note: input.note?.trim() || null,
      combinedApprovalAndPaymentProof: input.combinedApprovalAndPaymentProof,
      approvalProofFileId,
      paymentVoucherFileId,
      invoiceFileId,
      repaymentVoucherFileId
    };
  }

  private async debitFundAccountForBackfill(
    tx: Prisma.TransactionClient,
    params: {
      accountId: string;
      accountKind: "public_cash" | "company";
      companyEntityId: string | null;
      code: string;
      paidOn: string;
      paidAmountCents: bigint;
      projectId: string | null;
      expectedRegistrationId: string | null;
      allocations: NormalizedAllocation[] | null;
      actorUserId: string;
      fingerprint: string;
    }
  ): Promise<{ registrationId: string; allocations: NormalizedAllocation[]; sourceBatchIdMap: Map<string, string> }> {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${params.accountId} FOR UPDATE`);
    const registrations = await tx.fundAccountBalanceRegistration.findMany({
      where: { accountId: params.accountId },
      include: { sources: true },
      orderBy: { version: "desc" }
    });
    if (registrations.some(row => row.status === "pending_review")) {
      throw new ConflictException("该资金账户存在待复核的余额核对更正，请先完成复核后再扣减余额");
    }
    const current = registrations.find(row => row.status === "confirmed");
    if (!current || current.balanceYuan === null) {
      throw new ConflictException("所选资金账户尚未核对登记可用余额，请先完成期初登记");
    }
    if (params.expectedRegistrationId && current.id !== params.expectedRegistrationId) {
      throw new ConflictException("该账户登记余额版本已变化，请刷新资金来源后重新确认");
    }
    if (params.paidOn < current.asOfDate) {
      throw new ConflictException(`付款日期（${params.paidOn}）早于该账户最近余额核对日期（${current.asOfDate}），该笔支出应已包含在当前核对余额内，不能重复扣减`);
    }

    const available = await availableRegisteredBalance(tx, current);
    const amountYuan = new RegisteredBalanceDecimal(params.paidAmountCents.toString()).div(100);
    if (
      available.balanceYuan === null ||
      available.balanceYuan.lt(amountYuan) ||
      available.heldTransferAllocations.some(hold => hold.candidateSourceIds.length !== 1)
    ) {
      throw new ConflictException("所选资金账户可用余额不足或存在待核对占用");
    }

    let resolvedAllocations: NormalizedAllocation[];
    if (params.allocations === null) {
      const planned = planAccountSourceAllocations({
        available,
        amountCents: params.paidAmountCents,
        context: {
          accountKind: params.accountKind,
          payerCompanyId: params.companyEntityId,
          isCrossCompanyProxy: false,
          projectId: params.projectId
        }
      });
      resolvedAllocations = planned.allocations.map(line => ({
        sourceBatchId: line.sourceBatchId,
        amountCents: BigInt(line.amountCents!)
      }));
    } else {
      resolvedAllocations = params.allocations;
    }

    const debitByBatch = new Map<string, Prisma.Decimal>();
    for (const line of resolvedAllocations) {
      const source = available.sources.find(item => item.id === line.sourceBatchId);
      const lineYuan = new RegisteredBalanceDecimal(line.amountCents.toString()).div(100);
      if (
        !source ||
        !isBatchEligibleForProject(source) ||
        source.amountYuan.lt(lineYuan) ||
        available.pendingAllocations.some(pending => pending.candidateSourceIds.includes(line.sourceBatchId))
      ) {
        throw new ConflictException("所选资金来源池余额不足或存在待核对分摊");
      }
      debitByBatch.set(line.sourceBatchId, lineYuan);
    }

    await tx.registeredFundAccount.update({
      where: { id: params.accountId },
      data: { writeRevision: { increment: 1 } }
    });
    const latestVersion = registrations[0]?.version ?? current.version;
    const registration = await tx.fundAccountBalanceRegistration.create({
      data: {
        kind: "offline_backfill_payment",
        status: "confirmed",
        accountId: params.accountId,
        previousRegistrationId: current.id,
        version: latestVersion + 1,
        balanceYuan: new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).minus(amountYuan),
        coveredExecutionIds: current.coveredExecutionIds,
        asOfDate: current.asOfDate,
        evidenceReference: params.code,
        reconciliationNote: `线下已批已付单据补录扣减（${params.code}）`,
        reason: `线下补录实付（${params.code}）`,
        idempotencyKey: `offline-backfill-pay:${params.code}`,
        payloadFingerprint: params.fingerprint,
        createdByUserId: params.actorUserId,
        confirmedByUserId: params.actorUserId,
        confirmedAt: new Date()
      }
    });

    const sourceBatchIdMap = new Map<string, string>();
    await tx.fundAccountSourceBatch.createMany({
      data: current.sources.map(source => {
        const nextBatchId = randomUUID();
        sourceBatchIdMap.set(source.id, nextBatchId);
        return {
          id: nextBatchId,
          registrationId: registration.id,
          lineNo: source.lineNo,
          previousSourceBatchId: source.id,
          sourceStatus: source.sourceStatus,
          sourceName: source.sourceName,
          projectStatus: source.projectStatus,
          projectId: source.projectId,
          amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).minus(debitByBatch.get(source.id) ?? 0)
        };
      })
    });

    return { registrationId: registration.id, allocations: resolvedAllocations, sourceBatchIdMap };
  }

  private async postEmployeeLoanDisbursement(
    tx: Prisma.TransactionClient,
    params: {
      recordId: string;
      code: string;
      borrowerUserId: string | null;
      borrowerNameSnapshot: string | null;
      borrowerPhoneSnapshot: string | null;
      payeeName: string;
      projectId: string | null;
      remainingLoanAmountCents: bigint;
      paidOn: string;
      actorUserId: string;
      fundingChannel: "public_cash" | "company" | null;
      fundAccountId: string | null;
      fundRegistrationId: string | null;
    }
  ): Promise<string> {
    const borrowerIdentity = buildEmployeeLoanBorrowerKey({
      userId: params.borrowerUserId,
      externalName: params.borrowerUserId ? null : (params.borrowerNameSnapshot ?? params.payeeName)
    });
    const scopeKey = params.projectId ? `project:${params.projectId}` : "general";
    const resolvedNameSnapshot =
      borrowerIdentity.borrowerKind === "system_user"
        ? (params.payeeName.trim() || null)
        : (params.borrowerNameSnapshot?.trim() || params.payeeName.trim());
    const resolvedPhoneSnapshot =
      borrowerIdentity.borrowerKind === "external_person"
        ? (params.borrowerPhoneSnapshot?.trim() || null)
        : null;

    const loanAccountLockKey = `employee-loan-account:${borrowerIdentity.borrowerKey}:${scopeKey}`;
    if (typeof tx.$executeRaw === "function") {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${loanAccountLockKey}, 0))`
      );
    }

    let accounts = await tx.$queryRaw<
      Array<{
        id: string;
        fundedAmountCents: bigint;
        balanceAmountCents: bigint;
        borrowerPhoneSnapshot?: string | null;
      }>
    >(
      Prisma.sql`SELECT "id", "fundedAmountCents", "balanceAmountCents", "borrowerPhoneSnapshot" FROM "EmployeeProjectLoanAccount" WHERE "borrowerKey" = ${borrowerIdentity.borrowerKey} AND "scopeKey" = ${scopeKey} FOR UPDATE`
    );
    if (!accounts.length) {
      const created = await tx.employeeProjectLoanAccount.create({
        data: {
          userId: borrowerIdentity.borrowerKind === "system_user" ? params.borrowerUserId : null,
          borrowerKind: borrowerIdentity.borrowerKind,
          borrowerKey: borrowerIdentity.borrowerKey,
          borrowerNameSnapshot: resolvedNameSnapshot,
          borrowerPhoneSnapshot: resolvedPhoneSnapshot,
          projectId: params.projectId,
          companyEntityId: null,
          scopeKey
        }
      });
      accounts = await tx.$queryRaw<
        Array<{
          id: string;
          fundedAmountCents: bigint;
          balanceAmountCents: bigint;
          borrowerPhoneSnapshot?: string | null;
        }>
      >(
        Prisma.sql`SELECT "id", "fundedAmountCents", "balanceAmountCents", "borrowerPhoneSnapshot" FROM "EmployeeProjectLoanAccount" WHERE "id" = ${created.id} FOR UPDATE`
      );
    }
    const loanAccount = accounts[0]!;
    const latestEntry = await tx.employeeProjectLoanEntry.findFirst({
      where: { loanAccountId: loanAccount.id },
      orderBy: { sequenceNo: "desc" },
      select: { sequenceNo: true }
    });
    const nextSeq = (latestEntry?.sequenceNo ?? 0n) + 1n;

    const entry = await tx.employeeProjectLoanEntry.create({
      data: {
        loanAccountId: loanAccount.id,
        sequenceNo: nextSeq,
        entryType: "disbursement",
        amountCents: params.remainingLoanAmountCents,
        balanceDeltaCents: params.remainingLoanAmountCents,
        sourceOfflineBackfillId: params.recordId,
        fundingChannel: params.fundRegistrationId ? params.fundingChannel : null,
        fundAccountId: params.fundRegistrationId ? params.fundAccountId : null,
        fundRegistrationId: params.fundRegistrationId,
        occurredAt: occurredAtDate(params.paidOn),
        createdByUserId: params.actorUserId,
        note: `线下已批已付单据补录挂账暂支（${params.code}）`
      }
    });

    await tx.employeeProjectLoanAccount.update({
      where: { id: loanAccount.id },
      data: {
        fundedAmountCents: loanAccount.fundedAmountCents + params.remainingLoanAmountCents,
        balanceAmountCents: loanAccount.balanceAmountCents + params.remainingLoanAmountCents,
        ...(borrowerIdentity.borrowerKind === "external_person" &&
        resolvedPhoneSnapshot &&
        !loanAccount.borrowerPhoneSnapshot
          ? { borrowerPhoneSnapshot: resolvedPhoneSnapshot }
          : {})
      }
    });

    return entry.id;
  }

  async create(actorUserId: string, input: CreateOfflinePaidBackfillDto) {
    let noticeQueued = false;
    const result = await withSerializableRetry(this.prisma, async tx => {
      noticeQueued = false;
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      if (!actorRoles.some(role => OFFLINE_BACKFILL_CREATE_ROLES.includes(role))) {
        throw new ForbiddenException("只有综合部主管、出纳或财务主管可以补录线下已付单据");
      }

      const normalized = await this.validateNormalizedForm(tx, input);
      const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);
      assertAttachedBankFeeAccountEligible(normalized.scopeKey, bankFeeCents, input.feeSourceAllocations);
      if (bankFeeCents > 0n && normalized.openingTreatment === "included_in_opening" && input.feeSourceAllocations?.length) {
        throw new BadRequestException("核对日前已含期初的随单手续费不扣减当前账户余额，不能填写资金来源扣减分摊");
      }
      const {
        loanBorrowerNameSnapshot: normalizedExternalBorrowerName,
        loanBorrowerPhoneSnapshot: normalizedExternalBorrowerPhone,
        ...fingerprintNormalized
      } = normalized;
      const fingerprint = hashPayload({
        actorUserId,
        ...fingerprintNormalized,
        ...(normalizedExternalBorrowerName !== null
          ? { loanBorrowerNameSnapshot: normalizedExternalBorrowerName }
          : {}),
        ...(normalizedExternalBorrowerPhone !== null
          ? { loanBorrowerPhoneSnapshot: normalizedExternalBorrowerPhone }
          : {}),
        paidAmountCents: normalized.paidAmountCents.toString(),
        loanOffsetAmountCents: normalized.loanOffsetAmountCents.toString(),
        loanRepaidAmountCents: normalized.loanRepaidAmountCents.toString(),
        remainingLoanAmountCents: normalized.remainingLoanAmountCents.toString(),
        sourceAllocations: input.sourceAllocations ?? [],
        ...(bankFeeCents > 0n
          ? {
              bankFeeCents: bankFeeCents.toString(),
              ...(input.feeSourceAllocations?.length ? { feeSourceAllocations: input.feeSourceAllocations } : {})
            }
          : {})
      });

      const replay = await tx.offlinePaidBackfillRecord.findUnique({
        where: { idempotencyKey: input.idempotencyKey.trim() }
      });
      if (replay) {
        if (replay.createdByUserId !== actorUserId || replay.payloadFingerprint !== fingerprint) {
          throw new ConflictException("该重试凭据已用于另一笔补录单据，请刷新后核对");
        }
        return this.loadDetailView(tx, replay.id, actorUserId, actorRoles);
      }

      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: normalized.scopeKey },
        include: { company: true }
      });
      if (!account) {
        throw new ConflictException("所选资金账户尚未核对登记，请先在「资金账户」完成期初登记");
      }
      if (account.kind === "company" && !account.company?.isActive) {
        throw new ConflictException("所选公司资金账户已停用，不能新建补录");
      }

      const currentReg = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      if (!currentReg) {
        throw new ConflictException("所选资金账户尚未完成期初余额登记");
      }
      if (normalized.openingTreatment === "post_opening_deduct" && normalized.paidOn < currentReg.asOfDate) {
        throw new BadRequestException(
          `付款日期（${normalized.paidOn}）早于该账户最近余额核对日期（${currentReg.asOfDate}），该笔支出应已包含在当前核对余额内，请选择「已含在当前核对余额内（不重复扣减）」`
        );
      }
      if (normalized.openingTreatment === "included_in_opening" && normalized.paidOn > currentReg.asOfDate) {
        throw new BadRequestException(
          `付款日期（${normalized.paidOn}）晚于该账户最近余额核对日期（${currentReg.asOfDate}），该笔支出尚未包含在当前核对余额内，不能选择「已含在当前核对余额内（不动余额）」，请选择「最近余额核对之后实付（扣减当前账户余额）」`
        );
      }

      const isPublicCash = account.kind === "public_cash";
      const activeCustodianId = isPublicCash ? await this.resolveActivePublicCashCustodianId(tx, account.id) : null;
      const isPublicCashCustodian = isPublicCash && actorRoles.includes("comprehensive_director") && activeCustodianId === actorUserId;
      const isFinanceStaff = actorRoles.includes("finance_staff");
      const isFinanceDirector = actorRoles.includes("finance_director");

      // Dual-track permission checks (Q17, Q23, Q24, Q25)
      if (isPublicCash) {
        if (normalized.openingTreatment === "post_opening_deduct") {
          if (!isPublicCashCustodian) {
            throw new ForbiddenException("最近余额核对之后需扣减公共现金当前余额的补录，仅限当前具名公共现金保管人（综合部主管）发起");
          }
        } else {
          if (!isPublicCashCustodian && !isFinanceStaff && !isFinanceDirector) {
            throw new ForbiddenException("仅当前公共现金保管人（综合部主管）、出纳或财务主管可以补录历史公共现金单据");
          }
        }
      } else {
        if (!isFinanceStaff && !isFinanceDirector) {
          throw new ForbiddenException("公司资金账户的线下已付补录仅限出纳或财务主管发起");
        }
      }

      const directConfirm = isPublicCash && isPublicCashCustodian;
      if (directConfirm) {
        if (!input.confirmationPassword?.trim()) {
          throw new BadRequestException("公共现金保管人直接生效补录必须输入本人当前密码二次确认");
        }
        await this.auth.confirmPassword(actorUserId, input.confirmationPassword, tx);
      }

      if (
        normalized.openingTreatment === "post_opening_deduct" &&
        input.autoAllocateSources === true &&
        (input.sourceAllocations?.length ?? 0) > 0
      ) {
        throw new BadRequestException("开启自动分配资金来源时不能同时手工指定来源分摊");
      }
      const hasManualAllocations =
        normalized.openingTreatment === "post_opening_deduct" &&
        input.autoAllocateSources !== true &&
        (input.sourceAllocations?.length ?? 0) > 0;
      const normalizedAllocations: NormalizedAllocation[] | null =
        normalized.openingTreatment === "post_opening_deduct"
          ? hasManualAllocations
            ? normalizeAllocations(input.sourceAllocations, normalized.paidAmountCents)
            : null
          : [];
      const plannedSourceAllocations: StoredPlannedAllocation[] | null =
        normalized.openingTreatment === "post_opening_deduct"
          ? (normalizedAllocations ?? []).map(item => ({ sourceBatchId: item.sourceBatchId, amountCents: item.amountCents.toString() }))
          : null;

      const actorUser = await tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } });
      const actorName = actorUser?.name ?? "经办人";
      const createdByRoleKey = isPublicCashCustodian
        ? "comprehensive_director"
        : isFinanceDirector
          ? "finance_director"
          : "finance_staff";

      const recordId = randomUUID();
      const code = await this.generateCode(tx, normalized.paidOn);
      const accountNameSnapshot = isPublicCash ? "公共现金" : (account.company?.name ?? "公司资金账户");
      const now = new Date();

      let paymentRegistrationId: string | null = null;
      let directConfirmAllocations: NormalizedAllocation[] = normalizedAllocations ?? [];
      if (directConfirm && normalized.openingTreatment === "post_opening_deduct") {
        const debitResult = await this.debitFundAccountForBackfill(tx, {
          accountId: account.id,
          accountKind: isPublicCash ? "public_cash" : "company",
          companyEntityId: account.companyEntityId,
          code,
          paidOn: normalized.paidOn,
          paidAmountCents: normalized.paidAmountCents,
          projectId: normalized.projectId,
          expectedRegistrationId: input.expectedRegistrationId?.trim() || null,
          allocations: normalizedAllocations,
          actorUserId,
          fingerprint
        });
        paymentRegistrationId = debitResult.registrationId;
        directConfirmAllocations = debitResult.allocations;
      }

      const hasLoanBorrower = Boolean(
        normalized.loanBorrowerUserId || normalized.loanBorrowerNameSnapshot
      );
      const needsLoanEntry = Boolean(
        directConfirm &&
        normalized.businessType === "employee_loan" &&
        normalized.remainingLoanAmountCents > 0n &&
        hasLoanBorrower
      );

      const initialStatus = initialSixStateReviewStatus({
        directConfirm: directConfirm && !needsLoanEntry
      });

      await tx.offlinePaidBackfillRecord.create({
        data: {
          id: recordId,
          code,
          status: initialStatus,
          businessType: normalized.businessType,
          accountId: account.id,
          scopeKey: account.scopeKey,
          accountKind: account.kind,
          accountNameSnapshot,
          companyEntityId: account.companyEntityId,
          openingTreatment: normalized.openingTreatment,
          paidOn: normalized.paidOn,
          paidAmountCents: normalized.paidAmountCents,
          projectId: normalized.projectId,
          projectNameSnapshot: normalized.projectNameSnapshot,
          expenseCategory: normalized.expenseCategory,
          costCategoryCode: normalized.costCategoryCode,
          payeeName: normalized.payeeName,
          loanBorrowerUserId: normalized.loanBorrowerUserId,
          loanBorrowerNameSnapshot: normalized.loanBorrowerNameSnapshot,
          loanBorrowerPhoneSnapshot: normalized.loanBorrowerPhoneSnapshot,
          loanOffsetStatus: normalized.loanOffsetStatus,
          loanOffsetAmountCents: normalized.loanOffsetAmountCents,
          loanRepaidAmountCents: normalized.loanRepaidAmountCents,
          remainingLoanAmountCents: normalized.remainingLoanAmountCents,
          summary: normalized.summary,
          reason: normalized.reason,
          offlineDocumentNo: normalized.offlineDocumentNo,
          note: normalized.note,
          combinedApprovalAndPaymentProof: normalized.combinedApprovalAndPaymentProof,
          approvalProofFileId: normalized.approvalProofFileId,
          paymentVoucherFileId: normalized.paymentVoucherFileId,
          invoiceFileId: normalized.invoiceFileId,
          repaymentVoucherFileId: normalized.repaymentVoucherFileId,
          plannedSourceAllocations: encodePlannedBackfillFunding(
            plannedSourceAllocations,
            bankFeeCents,
            input.feeSourceAllocations
          ),
          paymentRegistrationId: directConfirm && !needsLoanEntry ? paymentRegistrationId : null,
          createdByUserId: actorUserId,
          createdByNameSnapshot: actorName,
          createdByRoleKey,
          submittedAt: now,
          confirmedAt: directConfirm && !needsLoanEntry ? now : null,
          confirmedByUserId: directConfirm && !needsLoanEntry ? actorUserId : null,
          confirmedByNameSnapshot: directConfirm && !needsLoanEntry ? actorName : null,
          reviewNote: directConfirm && !needsLoanEntry ? "公共现金保管人上传双凭据并经密码二次确认直接生效" : null,
          idempotencyKey: input.idempotencyKey.trim(),
          payloadFingerprint: fingerprint,
          revision: 1
        }
      });

      if (needsLoanEntry) {
        const loanEntryId = await this.postEmployeeLoanDisbursement(tx, {
          recordId,
          code,
          borrowerUserId: normalized.loanBorrowerUserId,
          borrowerNameSnapshot: normalized.loanBorrowerNameSnapshot,
          borrowerPhoneSnapshot: normalized.loanBorrowerPhoneSnapshot,
          payeeName: normalized.payeeName,
          projectId: normalized.projectId,
          remainingLoanAmountCents: normalized.remainingLoanAmountCents,
          paidOn: normalized.paidOn,
          actorUserId,
          fundingChannel: paymentRegistrationId ? (isPublicCash ? "public_cash" : "company") : null,
          fundAccountId: paymentRegistrationId ? account.id : null,
          fundRegistrationId: paymentRegistrationId
        });
        await tx.offlinePaidBackfillRecord.update({
          where: { id: recordId },
          data: {
            status: sixStateReviewStateAfterAction(
              initialStatus,
              "confirm",
              "该单据当前状态不可复核确认"
            ),
            paymentRegistrationId,
            loanEntryId,
            confirmedAt: now,
            confirmedByUserId: actorUserId,
            confirmedByNameSnapshot: actorName,
            reviewNote: "公共现金保管人上传双凭据并经密码二次确认直接生效"
          }
        });
      }

      if (directConfirm && paymentRegistrationId) {
        await tx.offlinePaidBackfillAllocation.createMany({
          data: directConfirmAllocations.map(line => ({
            id: randomUUID(),
            recordId,
            sourceBatchId: line.sourceBatchId,
            amountCents: line.amountCents
          }))
        });
        await tx.$executeRaw`
          SET CONSTRAINTS public."FundAccountBalanceRegistration_offline_backfill_payment",
                          public."OfflinePaidBackfillRecord_payment_check" IMMEDIATE
        `;
      }

      if (directConfirm && normalized.projectId) {
        await invalidateProjectCloseForOfflinePaidBackfill(tx, {
          id: recordId,
          projectId: normalized.projectId,
          businessType: normalized.businessType,
          openingTreatment: normalized.openingTreatment,
          accountKind: account.kind,
          companyEntityId: account.companyEntityId ?? null,
          paidAmountCents: normalized.paidAmountCents,
          loanOffsetAmountCents: normalized.loanOffsetAmountCents,
          event: "confirmed",
          observedAt: now,
          actorUserId
        });
      }

      await this.audit.record(tx, {
        actorUserId,
        action: directConfirm ? "offline_paid_backfill.create_direct_confirm" : "offline_paid_backfill.submit",
        businessType: "offline_paid_backfill",
        businessId: recordId,
        metadata: {
          code,
          businessType: normalized.businessType,
          scopeKey: account.scopeKey,
          openingTreatment: normalized.openingTreatment,
          paidOn: normalized.paidOn,
          paidAmountCents: normalized.paidAmountCents.toString(),
          remainingLoanAmountCents: normalized.remainingLoanAmountCents.toString(),
          directConfirm
        }
      });

      if (!directConfirm && this.reviewNotifications) {
        noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
          reviewKind: "offline_paid_backfill",
          businessId: recordId,
          revision: 1,
          actorUserId
        });
      }

      return this.loadDetailView(tx, recordId, actorUserId, actorRoles);
    }, { timeout: 20_000 });
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async withdraw(actorUserId: string, id: string, input: WithdrawOfflinePaidBackfillDto = {}) {
    return withSerializableRetry(this.prisma, async tx => {
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      await this.lockBackfillRecord(tx, id);
      const existing = await tx.offlinePaidBackfillRecord.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException("线下补录单据不存在");
      if (existing.createdByUserId !== actorUserId) {
        throw new ForbiddenException("仅原提交人可以撤回待复核的线下补录单据");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "withdraw",
        "只有待财务主管复核状态的补录单据允许撤回"
      );

      const reason = input.reason?.trim() || input.note?.trim() || null;

      await tx.offlinePaidBackfillRecord.update({
        where: { id: existing.id },
        data: {
          status: nextStatus
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "offline_paid_backfill.withdraw",
        businessType: "offline_paid_backfill",
        businessId: existing.id,
        metadata: {
          code: existing.code,
          revision: existing.revision,
          reason
        }
      });

      return this.loadDetailView(tx, existing.id, actorUserId, actorRoles);
    }, { timeout: 20_000 });
  }

  async updateDraft(actorUserId: string, id: string, input: UpdateOfflinePaidBackfillDraftDto) {
    return withSerializableRetry(this.prisma, async tx => {
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      await this.lockBackfillRecord(tx, id);
      const existing = await tx.offlinePaidBackfillRecord.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException("线下补录单据不存在");
      if (existing.createdByUserId !== actorUserId) {
        throw new ForbiddenException("仅原制单人可以编辑线下补录草稿");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "edit_draft",
        "只有草稿状态的补录单据允许直接保存草稿"
      );
      if (!actorRoles.some(role => OFFLINE_BACKFILL_CREATE_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号已不具备补录岗位权限，无法编辑草稿");
      }
      if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
        throw new ConflictException("单据版本已变化，请刷新后重试");
      }

      const normalized = await this.validateNormalizedForm(tx, input);
      const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);
      assertAttachedBankFeeAccountEligible(normalized.scopeKey, bankFeeCents, input.feeSourceAllocations);
      if (bankFeeCents > 0n && normalized.openingTreatment === "included_in_opening" && input.feeSourceAllocations?.length) {
        throw new BadRequestException("核对日前已含期初的随单手续费不扣减当前账户余额，不能填写资金来源扣减分摊");
      }
      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: normalized.scopeKey },
        include: { company: true }
      });
      if (!account || (account.kind === "company" && !account.company?.isActive)) {
        throw new ConflictException("所选资金账户不可用");
      }
      if (account.kind === "public_cash" && normalized.openingTreatment === "post_opening_deduct") {
        throw new ForbiddenException("待复核流程仅支持历史公共现金或公司账户补录");
      }
      const currentReg = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      if (!currentReg) throw new ConflictException("所选资金账户尚未完成期初登记");
      if (normalized.openingTreatment === "post_opening_deduct" && normalized.paidOn < currentReg.asOfDate) {
        throw new BadRequestException(`付款日期早于该账户最近余额核对日期（${currentReg.asOfDate}），请选择「已含在当前核对余额内（不重复扣减）」`);
      }
      if (normalized.openingTreatment === "included_in_opening" && normalized.paidOn > currentReg.asOfDate) {
        throw new BadRequestException(`付款日期（${normalized.paidOn}）晚于该账户最近余额核对日期（${currentReg.asOfDate}），该笔支出尚未包含在当前核对余额内，不能选择「已含在当前核对余额内（不动余额）」，请选择「最近余额核对之后实付（扣减当前账户余额）」`);
      }

      if (
        normalized.openingTreatment === "post_opening_deduct" &&
        input.autoAllocateSources === true &&
        (input.sourceAllocations?.length ?? 0) > 0
      ) {
        throw new BadRequestException("开启自动分配资金来源时不能同时手工指定来源分摊");
      }
      const hasManualDraftAllocations =
        normalized.openingTreatment === "post_opening_deduct" &&
        input.autoAllocateSources !== true &&
        (input.sourceAllocations?.length ?? 0) > 0;
      const normalizedAllocations = hasManualDraftAllocations
        ? normalizeAllocations(input.sourceAllocations, normalized.paidAmountCents)
        : [];
      const plannedSourceAllocations: StoredPlannedAllocation[] | null =
        normalized.openingTreatment === "post_opening_deduct"
          ? normalizedAllocations.map(item => ({ sourceBatchId: item.sourceBatchId, amountCents: item.amountCents.toString() }))
          : null;

      const {
        loanBorrowerNameSnapshot: normalizedExternalBorrowerName,
        loanBorrowerPhoneSnapshot: normalizedExternalBorrowerPhone,
        ...fingerprintNormalized
      } = normalized;
      const fingerprint = hashPayload({
        actorUserId,
        revision: existing.revision,
        ...fingerprintNormalized,
        ...(normalizedExternalBorrowerName !== null
          ? { loanBorrowerNameSnapshot: normalizedExternalBorrowerName }
          : {}),
        ...(normalizedExternalBorrowerPhone !== null
          ? { loanBorrowerPhoneSnapshot: normalizedExternalBorrowerPhone }
          : {}),
        paidAmountCents: normalized.paidAmountCents.toString(),
        loanOffsetAmountCents: normalized.loanOffsetAmountCents.toString(),
        loanRepaidAmountCents: normalized.loanRepaidAmountCents.toString(),
        remainingLoanAmountCents: normalized.remainingLoanAmountCents.toString(),
        ...(bankFeeCents > 0n
          ? {
              bankFeeCents: bankFeeCents.toString(),
              ...(input.feeSourceAllocations?.length ? { feeSourceAllocations: input.feeSourceAllocations } : {})
            }
          : {})
      });

      if (typeof tx.offlinePaidBackfillAllocation?.deleteMany === "function") {
        await tx.offlinePaidBackfillAllocation.deleteMany({ where: { recordId: existing.id } });
      }
      if (normalizedAllocations.length > 0 && typeof tx.offlinePaidBackfillAllocation?.createMany === "function") {
        await tx.offlinePaidBackfillAllocation.createMany({
          data: normalizedAllocations.map(line => ({
            id: randomUUID(),
            recordId: existing.id,
            sourceBatchId: line.sourceBatchId,
            amountCents: line.amountCents
          }))
        });
      }

      await tx.offlinePaidBackfillRecord.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          businessType: normalized.businessType,
          accountId: account.id,
          scopeKey: account.scopeKey,
          accountKind: account.kind,
          accountNameSnapshot: account.kind === "public_cash" ? "公共现金" : (account.company?.name ?? "公司资金账户"),
          companyEntityId: account.companyEntityId,
          openingTreatment: normalized.openingTreatment,
          paidOn: normalized.paidOn,
          paidAmountCents: normalized.paidAmountCents,
          projectId: normalized.projectId,
          projectNameSnapshot: normalized.projectNameSnapshot,
          expenseCategory: normalized.expenseCategory,
          costCategoryCode: normalized.costCategoryCode,
          payeeName: normalized.payeeName,
          loanBorrowerUserId: normalized.loanBorrowerUserId,
          loanBorrowerNameSnapshot: normalized.loanBorrowerNameSnapshot,
          loanBorrowerPhoneSnapshot: normalized.loanBorrowerPhoneSnapshot,
          loanOffsetStatus: normalized.loanOffsetStatus,
          loanOffsetAmountCents: normalized.loanOffsetAmountCents,
          loanRepaidAmountCents: normalized.loanRepaidAmountCents,
          remainingLoanAmountCents: normalized.remainingLoanAmountCents,
          summary: normalized.summary,
          reason: normalized.reason,
          offlineDocumentNo: normalized.offlineDocumentNo,
          note: normalized.note,
          combinedApprovalAndPaymentProof: normalized.combinedApprovalAndPaymentProof,
          approvalProofFileId: normalized.approvalProofFileId,
          paymentVoucherFileId: normalized.paymentVoucherFileId,
          invoiceFileId: normalized.invoiceFileId,
          repaymentVoucherFileId: normalized.repaymentVoucherFileId,
          plannedSourceAllocations: encodePlannedBackfillFunding(
            plannedSourceAllocations,
            bankFeeCents,
            input.feeSourceAllocations
          ),
          payloadFingerprint: fingerprint
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "offline_paid_backfill.update_draft",
        businessType: "offline_paid_backfill",
        businessId: existing.id,
        metadata: {
          code: existing.code,
          revision: existing.revision,
          paidAmountCents: normalized.paidAmountCents.toString(),
          allocationCount: normalizedAllocations.length
        }
      });

      return this.loadDetailView(tx, existing.id, actorUserId, actorRoles);
    }, { timeout: 20_000 });
  }

  async cancel(actorUserId: string, id: string, input: CancelOfflinePaidBackfillDto = {}) {
    return withSerializableRetry(this.prisma, async tx => {
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      await this.lockBackfillRecord(tx, id);
      const existing = await tx.offlinePaidBackfillRecord.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException("线下补录单据不存在");
      if (existing.createdByUserId !== actorUserId) {
        throw new ForbiddenException("仅原制单人可以放弃该线下补录单据");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "cancel",
        "只有草稿或已退回状态的补录单据允许放弃"
      );
      if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
        throw new ConflictException("单据版本已变化，请刷新后重试");
      }

      const cancelReason =
        input.cancelReason?.trim() ||
        input.reason?.trim() ||
        input.note?.trim() ||
        "发起人放弃补录草稿";

      if (typeof tx.offlinePaidBackfillAllocation?.deleteMany === "function") {
        await tx.offlinePaidBackfillAllocation.deleteMany({ where: { recordId: existing.id } });
      }

      const nextNote = existing.note
        ? `${existing.note}\n[放弃原因] ${cancelReason}`
        : `[放弃原因] ${cancelReason}`;

      await tx.offlinePaidBackfillRecord.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          note: nextNote
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "offline_paid_backfill.cancel",
        businessType: "offline_paid_backfill",
        businessId: existing.id,
        metadata: {
          code: existing.code,
          revision: existing.revision,
          cancelReason
        }
      });

      return this.loadDetailView(tx, existing.id, actorUserId, actorRoles);
    }, { timeout: 20_000 });
  }

  async resubmit(actorUserId: string, id: string, input: ResubmitOfflinePaidBackfillDto) {
    let noticeQueued = false;
    const result = await withSerializableRetry(this.prisma, async tx => {
      noticeQueued = false;
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      await this.lockBackfillRecord(tx, id);
      const existing = await tx.offlinePaidBackfillRecord.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException("线下补录单据不存在");
      if (existing.createdByUserId !== actorUserId) {
        throw new ForbiddenException("仅原制单人可以修改重提补录单据");
      }
      const nextStatus = sixStateReviewStateAfterAction(
        existing.status,
        "resubmit",
        "只有草稿或已退回状态的补录单据允许修改重提"
      );
      if (!actorRoles.includes("finance_staff") && !actorRoles.includes("finance_director")) {
        throw new ForbiddenException("当前账号已不具备出纳或财务主管岗位权限，无法修改重提");
      }
      if (existing.revision !== input.expectedRevision) {
        throw new ConflictException("单据版本已变化，请刷新后重试");
      }

      const normalized = await this.validateNormalizedForm(tx, input);
      const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);
      assertAttachedBankFeeAccountEligible(normalized.scopeKey, bankFeeCents, input.feeSourceAllocations);
      if (bankFeeCents > 0n && normalized.openingTreatment === "included_in_opening" && input.feeSourceAllocations?.length) {
        throw new BadRequestException("核对日前已含期初的随单手续费不扣减当前账户余额，不能填写资金来源扣减分摊");
      }
      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: normalized.scopeKey },
        include: { company: true }
      });
      if (!account || (account.kind === "company" && !account.company?.isActive)) {
        throw new ConflictException("所选资金账户不可用");
      }
      if (account.kind === "public_cash" && normalized.openingTreatment === "post_opening_deduct") {
        throw new ForbiddenException("待复核流程仅支持历史公共现金或公司账户补录");
      }
      const currentReg = await tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "confirmed" },
        orderBy: { version: "desc" }
      });
      if (!currentReg) throw new ConflictException("所选资金账户尚未完成期初登记");
      if (normalized.openingTreatment === "post_opening_deduct" && normalized.paidOn < currentReg.asOfDate) {
        throw new BadRequestException(`付款日期早于该账户最近余额核对日期（${currentReg.asOfDate}），请选择「已含在当前核对余额内（不重复扣减）」`);
      }
      if (normalized.openingTreatment === "included_in_opening" && normalized.paidOn > currentReg.asOfDate) {
        throw new BadRequestException(`付款日期（${normalized.paidOn}）晚于该账户最近余额核对日期（${currentReg.asOfDate}），该笔支出尚未包含在当前核对余额内，不能选择「已含在当前核对余额内（不动余额）」，请选择「最近余额核对之后实付（扣减当前账户余额）」`);
      }

      if (
        normalized.openingTreatment === "post_opening_deduct" &&
        input.autoAllocateSources === true &&
        (input.sourceAllocations?.length ?? 0) > 0
      ) {
        throw new BadRequestException("开启自动分配资金来源时不能同时手工指定来源分摊");
      }
      const hasManualResubmitAllocations =
        normalized.openingTreatment === "post_opening_deduct" &&
        input.autoAllocateSources !== true &&
        (input.sourceAllocations?.length ?? 0) > 0;
      const normalizedAllocations = hasManualResubmitAllocations
        ? normalizeAllocations(input.sourceAllocations, normalized.paidAmountCents)
        : [];
      const plannedSourceAllocations: StoredPlannedAllocation[] | null =
        normalized.openingTreatment === "post_opening_deduct"
          ? normalizedAllocations.map(item => ({ sourceBatchId: item.sourceBatchId, amountCents: item.amountCents.toString() }))
          : null;

      const {
        loanBorrowerNameSnapshot: normalizedExternalBorrowerName,
        loanBorrowerPhoneSnapshot: normalizedExternalBorrowerPhone,
        ...fingerprintNormalized
      } = normalized;
      const fingerprint = hashPayload({
        actorUserId,
        revision: existing.revision + 1,
        ...fingerprintNormalized,
        ...(normalizedExternalBorrowerName !== null
          ? { loanBorrowerNameSnapshot: normalizedExternalBorrowerName }
          : {}),
        ...(normalizedExternalBorrowerPhone !== null
          ? { loanBorrowerPhoneSnapshot: normalizedExternalBorrowerPhone }
          : {}),
        paidAmountCents: normalized.paidAmountCents.toString(),
        loanOffsetAmountCents: normalized.loanOffsetAmountCents.toString(),
        loanRepaidAmountCents: normalized.loanRepaidAmountCents.toString(),
        remainingLoanAmountCents: normalized.remainingLoanAmountCents.toString(),
        ...(bankFeeCents > 0n
          ? {
              bankFeeCents: bankFeeCents.toString(),
              ...(input.feeSourceAllocations?.length ? { feeSourceAllocations: input.feeSourceAllocations } : {})
            }
          : {})
      });

      if (typeof tx.offlinePaidBackfillAllocation?.deleteMany === "function") {
        await tx.offlinePaidBackfillAllocation.deleteMany({ where: { recordId: existing.id } });
      }

      await tx.offlinePaidBackfillRecord.update({
        where: { id: existing.id },
        data: {
          status: nextStatus,
          businessType: normalized.businessType,
          accountId: account.id,
          scopeKey: account.scopeKey,
          accountKind: account.kind,
          accountNameSnapshot: account.kind === "public_cash" ? "公共现金" : (account.company?.name ?? "公司资金账户"),
          companyEntityId: account.companyEntityId,
          openingTreatment: normalized.openingTreatment,
          paidOn: normalized.paidOn,
          paidAmountCents: normalized.paidAmountCents,
          projectId: normalized.projectId,
          projectNameSnapshot: normalized.projectNameSnapshot,
          expenseCategory: normalized.expenseCategory,
          costCategoryCode: normalized.costCategoryCode,
          payeeName: normalized.payeeName,
          loanBorrowerUserId: normalized.loanBorrowerUserId,
          loanBorrowerNameSnapshot: normalized.loanBorrowerNameSnapshot,
          loanBorrowerPhoneSnapshot: normalized.loanBorrowerPhoneSnapshot,
          loanOffsetStatus: normalized.loanOffsetStatus,
          loanOffsetAmountCents: normalized.loanOffsetAmountCents,
          loanRepaidAmountCents: normalized.loanRepaidAmountCents,
          remainingLoanAmountCents: normalized.remainingLoanAmountCents,
          summary: normalized.summary,
          reason: normalized.reason,
          offlineDocumentNo: normalized.offlineDocumentNo,
          note: normalized.note,
          combinedApprovalAndPaymentProof: normalized.combinedApprovalAndPaymentProof,
          approvalProofFileId: normalized.approvalProofFileId,
          paymentVoucherFileId: normalized.paymentVoucherFileId,
          invoiceFileId: normalized.invoiceFileId,
          repaymentVoucherFileId: normalized.repaymentVoucherFileId,
          plannedSourceAllocations: encodePlannedBackfillFunding(
            plannedSourceAllocations,
            bankFeeCents,
            input.feeSourceAllocations
          ),
          submittedAt: new Date(),
          ...CLEARED_SIX_STATE_RETURN_FIELDS,
          returnedByNameSnapshot: null,
          payloadFingerprint: fingerprint,
          revision: existing.revision + 1
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "offline_paid_backfill.resubmit",
        businessType: "offline_paid_backfill",
        businessId: existing.id,
        metadata: { code: existing.code, revision: existing.revision + 1 }
      });

      if (this.reviewNotifications) {
        noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
          reviewKind: "offline_paid_backfill",
          businessId: existing.id,
          revision: existing.revision + 1,
          actorUserId
        });
      }

      return this.loadDetailView(tx, existing.id, actorUserId, actorRoles);
    }, { timeout: 20_000 });
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async confirm(actorUserId: string, id: string, input: ConfirmOfflinePaidBackfillDto) {
    return withSerializableRetry(this.prisma, async tx => {
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      if (!actorRoles.includes("finance_director")) {
        throw new ForbiddenException("只有财务主管可以复核确认待审的线下补录单据");
      }

      await this.lockBackfillRecord(tx, id);
      const record = await tx.offlinePaidBackfillRecord.findUnique({ where: { id } });
      if (!record) throw new NotFoundException("线下补录单据不存在");
      if (record.status === "confirmed") {
        return this.loadDetailView(tx, record.id, actorUserId, actorRoles);
      }
      const nextStatus = sixStateReviewStateAfterAction(
        record.status,
        "confirm",
        "该单据当前状态不可复核确认"
      );
      if (record.revision !== input.expectedRevision) {
        throw new ConflictException("单据版本已变化，请刷新后再复核");
      }

      const reviewNote = input.reviewNote.trim();
      if (!reviewNote) throw new BadRequestException("请填写财务主管复核意见");

      const isSelfReview = record.createdByUserId === actorUserId;
      let selfReviewReason: string | null = null;
      if (isSelfReview) {
        selfReviewReason = input.selfReviewReason?.trim() || null;
        if (!selfReviewReason) throw new BadRequestException("复核本人发起的补录单据须填写自审原因");
        if (!input.confirmationPassword?.trim()) throw new BadRequestException("复核本人发起的补录单据须核验当前密码");
        await this.auth.confirmPassword(actorUserId, input.confirmationPassword, tx);
      }

      const actorUser = await tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } });
      const actorName = actorUser?.name ?? "财务主管";

      const plannedFunding = decodePlannedBackfillFunding(record.plannedSourceAllocations);
      const effectiveBankFeeCents =
        input.bankFeeCents !== undefined
          ? parseOptionalAttachedBankFeeCents(input.bankFeeCents)
          : plannedFunding.bankFeeCents;
      const effectiveFeeSourceAllocations =
        input.feeSourceAllocations !== undefined
          ? input.feeSourceAllocations
          : plannedFunding.feeSourceAllocations;
      assertAttachedBankFeeAccountEligible(
        record.scopeKey,
        effectiveBankFeeCents,
        effectiveFeeSourceAllocations
      );
      if (effectiveBankFeeCents > 0n && record.accountKind !== "company") {
        throw new BadRequestException("公共现金账户不支持登记银行手续费");
      }

      let paymentRegistrationId: string | null = null;
      let effectiveAllocations: NormalizedAllocation[] = [];
      let debitSourceBatchIdMap = new Map<string, string>();
      if (
        record.openingTreatment === "included_in_opening" &&
        typeof tx.fundAccountBalanceRegistration?.findFirst === "function"
      ) {
        const currentReg = await tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: record.accountId, status: "confirmed" },
          orderBy: { version: "desc" }
        });
        if (currentReg && record.paidOn > currentReg.asOfDate) {
          throw new BadRequestException(
            `付款日期（${record.paidOn}）晚于该账户最近余额核对日期（${currentReg.asOfDate}），该笔支出尚未包含在当前核对余额内，不能按「已含在当前核对余额内（不动余额）」复核确认`
          );
        }
      }
      if (record.openingTreatment === "post_opening_deduct") {
        if (input.autoAllocateSources === true && (input.sourceAllocations?.length ?? 0) > 0) {
          throw new BadRequestException("开启自动分配资金来源时不能同时手工指定来源分摊");
        }
        const rawAllocations: OfflineBackfillSourceAllocationDto[] =
          input.autoAllocateSources === true
            ? []
            : input.sourceAllocations?.length
              ? input.sourceAllocations
              : plannedFunding.allocations;
        const normalizedAllocations = rawAllocations.length > 0
          ? normalizeAllocations(rawAllocations, record.paidAmountCents)
          : null;
        const debitResult = await this.debitFundAccountForBackfill(tx, {
          accountId: record.accountId,
          accountKind: record.accountKind === "public_cash" ? "public_cash" : "company",
          companyEntityId: record.companyEntityId,
          code: record.code,
          paidOn: record.paidOn,
          paidAmountCents: record.paidAmountCents,
          projectId: record.projectId,
          expectedRegistrationId: input.expectedRegistrationId?.trim() || null,
          allocations: normalizedAllocations,
          actorUserId,
          fingerprint: hashPayload({ recordId: record.id, confirmKey: input.idempotencyKey })
        });
        paymentRegistrationId = debitResult.registrationId;
        effectiveAllocations = debitResult.allocations;
        debitSourceBatchIdMap = debitResult.sourceBatchIdMap;
      }

      let loanEntryId: string | null = null;
      if (
        record.businessType === "employee_loan" &&
        record.remainingLoanAmountCents > 0n &&
        (record.loanBorrowerUserId || record.loanBorrowerNameSnapshot)
      ) {
        loanEntryId = await this.postEmployeeLoanDisbursement(tx, {
          recordId: record.id,
          code: record.code,
          borrowerUserId: record.loanBorrowerUserId,
          borrowerNameSnapshot: record.loanBorrowerNameSnapshot ?? null,
          borrowerPhoneSnapshot: record.loanBorrowerPhoneSnapshot ?? null,
          payeeName: record.payeeName,
          projectId: record.projectId,
          remainingLoanAmountCents: record.remainingLoanAmountCents,
          paidOn: record.paidOn,
          actorUserId,
          fundingChannel: paymentRegistrationId ? (record.accountKind === "public_cash" ? "public_cash" : "company") : null,
          fundAccountId: paymentRegistrationId ? record.accountId : null,
          fundRegistrationId: paymentRegistrationId
        });
      }

      const confirmedAt = new Date();
      await tx.offlinePaidBackfillRecord.update({
        where: { id: record.id },
        data: {
          status: nextStatus,
          confirmedAt,
          confirmedByUserId: actorUserId,
          confirmedByNameSnapshot: actorName,
          reviewNote,
          selfReviewReason,
          paymentRegistrationId,
          loanEntryId
        }
      });

      if (record.projectId) {
        await invalidateProjectCloseForOfflinePaidBackfill(tx, {
          id: record.id,
          projectId: record.projectId,
          businessType: record.businessType,
          openingTreatment: record.openingTreatment,
          accountKind: record.accountKind,
          companyEntityId: record.companyEntityId ?? null,
          paidAmountCents: record.paidAmountCents,
          loanOffsetAmountCents: record.loanOffsetAmountCents,
          event: "confirmed",
          observedAt: confirmedAt,
          actorUserId
        });
      }

      if (paymentRegistrationId && effectiveAllocations.length) {
        await tx.offlinePaidBackfillAllocation.createMany({
          data: effectiveAllocations.map(line => ({
            id: randomUUID(),
            recordId: record.id,
            sourceBatchId: line.sourceBatchId,
            amountCents: line.amountCents
          }))
        });
        await tx.$executeRaw`
          SET CONSTRAINTS public."FundAccountBalanceRegistration_offline_backfill_payment",
                          public."OfflinePaidBackfillRecord_payment_check" IMMEDIATE
        `;
      }

      let attachedBankFee: { id: string; code: string; amountCents: bigint; registrationId: string | null } | null = null;
      if (effectiveBankFeeCents > 0n) {
        if (!this.bankFees) {
          throw new ServiceUnavailableException("银行手续费记账服务暂不可用，请稍后重试");
        }
        const feeRecord = await this.bankFees.recordAttachedInTransaction(tx, {
          actorId: actorUserId,
          accountId: record.accountId,
          expectedRegistrationId: paymentRegistrationId,
          sourceBusinessType: "offline_paid_backfill",
          sourceBusinessId: record.id,
          sourceBusinessCodeSnapshot: record.code,
          bankFeeCents: effectiveBankFeeCents,
          openingTreatment: record.openingTreatment as BankFeeOpeningTreatment,
          occurredOn: record.paidOn,
          feeSourceAllocations: mapBankFeeAllocationsAcrossBatchLineage(
            effectiveFeeSourceAllocations,
            debitSourceBatchIdMap
          ),
          preferredSourceBatchIds: effectiveAllocations.map(
            (line) => debitSourceBatchIdMap.get(line.sourceBatchId) ?? line.sourceBatchId
          ),
          idempotencyKey: `offline-backfill-bank-fee:${record.id}:${input.idempotencyKey.trim()}`
        });
        if (feeRecord) {
          attachedBankFee = {
            id: feeRecord.id,
            code: feeRecord.code,
            amountCents: feeRecord.amountCents,
            registrationId: feeRecord.registrationId
          };
        }
      }

      await this.audit.record(tx, {
        actorUserId,
        action: "offline_paid_backfill.confirm",
        businessType: "offline_paid_backfill",
        businessId: record.id,
        metadata: {
          code: record.code,
          reviewNote,
          isSelfReview,
          paymentRegistrationId,
          loanEntryId,
          ...(attachedBankFee ? { attachedBankFee: { id: attachedBankFee.id, code: attachedBankFee.code, amountCents: attachedBankFee.amountCents.toString(), registrationId: attachedBankFee.registrationId } } : {})
        }
      });

      return this.loadDetailView(tx, record.id, actorUserId, actorRoles);
    }, { timeout: 20_000 });
  }

  async returnRecord(actorUserId: string, id: string, input: ReturnOfflinePaidBackfillDto) {
    let noticeQueued = false;
    const result = await withSerializableRetry(this.prisma, async tx => {
      noticeQueued = false;
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      if (!actorRoles.includes("finance_director")) {
        throw new ForbiddenException("只有财务主管可以退回待复核的线下补录单据");
      }
      await this.lockBackfillRecord(tx, id);
      const record = await tx.offlinePaidBackfillRecord.findUnique({ where: { id } });
      if (!record) throw new NotFoundException("线下补录单据不存在");
      const nextStatus = sixStateReviewStateAfterAction(
        record.status,
        "return",
        "只有待财务主管复核状态的补录单据可以退回"
      );
      if (record.revision !== input.expectedRevision) {
        throw new ConflictException("单据版本已变化，请刷新后再处理");
      }
      const returnReason = input.returnReason.trim();
      if (!returnReason) throw new BadRequestException("请填写退回原因");

      const actorUser = await tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } });
      await tx.offlinePaidBackfillRecord.update({
        where: { id: record.id },
        data: {
          status: nextStatus,
          returnedAt: new Date(),
          returnedByUserId: actorUserId,
          returnedByNameSnapshot: actorUser?.name ?? "财务主管",
          returnReason
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "offline_paid_backfill.return",
        businessType: "offline_paid_backfill",
        businessId: record.id,
        metadata: { code: record.code, returnReason }
      });

      if (this.reviewNotifications) {
        noticeQueued = await this.reviewNotifications.queueReturned(tx, {
          reviewKind: "offline_paid_backfill",
          businessId: record.id,
          revision: record.revision,
          recipientUserId: record.createdByUserId,
          actorUserId
        });
      }

      return this.loadDetailView(tx, record.id, actorUserId, actorRoles);
    }, { timeout: 20_000 });
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async reverse(actorUserId: string, id: string, input: ReverseOfflinePaidBackfillDto) {
    return withSerializableRetry(this.prisma, async tx => {
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      const record = await tx.offlinePaidBackfillRecord.findUnique({
        where: { id },
        include: { allocations: true }
      });
      if (!record) throw new NotFoundException("线下补录单据不存在");

      const reversalIdempotencyKey = input.idempotencyKey.trim();
      const reason = input.reason.trim();
      if (!reason) throw new BadRequestException("请填写冲销作废原因");

      if (
        record.status === "reversed" &&
        record.reversalIdempotencyKey === reversalIdempotencyKey &&
        record.reversedByUserId === actorUserId
      ) {
        return this.loadDetailView(tx, record.id, actorUserId, actorRoles);
      }
      const nextStatus = sixStateReviewStateAfterAction(
        record.status,
        "reverse",
        (status) =>
          status === "reversed"
            ? "该补录单据已经冲销作废，不能重复操作"
            : "只有已生效的补录单据才能执行冲销作废"
      );

      // Role check (Q20): public_cash -> active custodian comprehensive_director OR finance_director; company -> finance_director
      const isFinanceDirector = actorRoles.includes("finance_director");
      if (record.accountKind === "public_cash") {
        const custodianId = await this.resolveActivePublicCashCustodianId(tx, record.accountId);
        const isCustodian = actorRoles.includes("comprehensive_director") && custodianId === actorUserId;
        if (!isCustodian && !isFinanceDirector) {
          throw new ForbiddenException("公共现金补录单据仅允许当前公共现金保管人（综合部主管）或财务主管冲销作废");
        }
      } else if (!isFinanceDirector) {
        throw new ForbiddenException("公司资金账户补录单据仅允许财务主管冲销作废");
      }

      await this.auth.confirmPassword(actorUserId, input.confirmationPassword, tx);

      let reversalRegistrationId: string | null = null;
      if (record.openingTreatment === "post_opening_deduct") {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${record.accountId} FOR UPDATE`);
        const registrations = await tx.fundAccountBalanceRegistration.findMany({
          where: { accountId: record.accountId },
          include: { sources: true },
          orderBy: { version: "desc" }
        });
        if (registrations.some(row => row.status === "pending_review")) {
          throw new ConflictException("该资金账户存在待复核的余额更正，请先完成复核后再冲销");
        }
        const current = registrations.find(row => row.status === "confirmed");
        if (!current || current.balanceYuan === null) {
          throw new ConflictException("当前资金账户余额状态异常，不能冲销");
        }
        if (input.expectedRegistrationId?.trim() && current.id !== input.expectedRegistrationId.trim()) {
          throw new ConflictException("资金账户余额版本已变化，请刷新后再执行冲销");
        }
        const originRegistration = record.paymentRegistrationId
          ? registrations.find(row => row.id === record.paymentRegistrationId)
          : null;
        const originVersion = originRegistration?.version ?? null;
        if (originVersion !== null && await hasSubsequentConfirmedCorrection(tx, record.accountId, originVersion)) {
          throw new ConflictException(
            "该笔补录付款之后账户已完成新的余额核对更正，为避免与最新核对余额冲突，禁止直接冲销回加余额，请通过余额核对更正处理"
          );
        }

        // Map originally debited source batches to their unique lineage descendants in current.sources
        const allBatches = await tx.fundAccountSourceBatch.findMany({
          where: { registrationId: { in: registrations.map(item => item.id) } }
        });
        const batchById = new Map(allBatches.map(item => [item.id, item]));
        const isDescendant = (candidateId: string, ancestorId: string): boolean => {
          const visited = new Set<string>();
          let cursor: string | null = candidateId;
          while (cursor && !visited.has(cursor)) {
            if (cursor === ancestorId) return true;
            visited.add(cursor);
            cursor = batchById.get(cursor)?.previousSourceBatchId ?? null;
          }
          return false;
        };

        const creditByCurrentBatchId = new Map<string, Prisma.Decimal>();
        const appendedBatches: Array<{
          sourceStatus: string;
          sourceName: string | null;
          projectStatus: string;
          projectId: string | null;
          amountYuan: Prisma.Decimal;
        }> = [];

        for (const alloc of record.allocations) {
          const restoreYuan = new RegisteredBalanceDecimal(alloc.amountCents.toString()).div(100);
          const descendants = current.sources.filter(source => isDescendant(source.id, alloc.sourceBatchId));
          if (descendants.length === 1) {
            const targetId = descendants[0]!.id;
            creditByCurrentBatchId.set(
              targetId,
              (creditByCurrentBatchId.get(targetId) ?? new RegisteredBalanceDecimal(0)).plus(restoreYuan)
            );
          } else {
            const originalBatch = batchById.get(alloc.sourceBatchId);
            appendedBatches.push({
              sourceStatus: originalBatch?.sourceStatus ?? "pending",
              sourceName: originalBatch?.sourceName ?? null,
              projectStatus: originalBatch?.projectStatus ?? (record.projectId ? "project" : "company_daily"),
              projectId: originalBatch?.projectId ?? record.projectId,
              amountYuan: restoreYuan
            });
          }
        }

        const restoreTotalYuan = new RegisteredBalanceDecimal(record.paidAmountCents.toString()).div(100);
        await tx.registeredFundAccount.update({
          where: { id: record.accountId },
          data: { writeRevision: { increment: 1 } }
        });

        const latestVersion = registrations[0]?.version ?? current.version;
        const reversalReg = await tx.fundAccountBalanceRegistration.create({
          data: {
            kind: "offline_backfill_reversal",
            status: "confirmed",
            accountId: record.accountId,
            previousRegistrationId: current.id,
            version: latestVersion + 1,
            balanceYuan: new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).plus(restoreTotalYuan),
            coveredExecutionIds: current.coveredExecutionIds,
            asOfDate: current.asOfDate,
            evidenceReference: `冲销 ${record.code}`,
            reconciliationNote: `冲销作废线下补录单据（${record.code}）：${reason}`,
            reason: `冲销线下补录（${record.code}）：${reason}`,
            idempotencyKey: `offline-backfill-rev:${record.code}`,
            payloadFingerprint: hashPayload({ recordId: record.id, reason, reversalIdempotencyKey }),
            createdByUserId: actorUserId,
            confirmedByUserId: actorUserId,
            confirmedAt: new Date()
          }
        });
        reversalRegistrationId = reversalReg.id;

        const nextLines = current.sources.map(source => ({
          registrationId: reversalReg.id,
          lineNo: source.lineNo,
          previousSourceBatchId: source.id as string | null,
          sourceStatus: source.sourceStatus,
          sourceName: source.sourceName,
          projectStatus: source.projectStatus,
          projectId: source.projectId,
          amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).plus(creditByCurrentBatchId.get(source.id) ?? 0)
        }));
        let maxLineNo = Math.max(0, ...nextLines.map(item => item.lineNo));
        for (const extra of appendedBatches) {
          nextLines.push({
            registrationId: reversalReg.id,
            lineNo: ++maxLineNo,
            previousSourceBatchId: null,
            sourceStatus: extra.sourceStatus,
            sourceName: extra.sourceName,
            projectStatus: extra.projectStatus,
            projectId: extra.projectId,
            amountYuan: extra.amountYuan
          });
        }
        await tx.fundAccountSourceBatch.createMany({ data: nextLines });
      }

      let reversalLoanEntryId: string | null = null;
      if (
        record.loanEntryId &&
        record.remainingLoanAmountCents > 0n &&
        (record.loanBorrowerUserId || record.loanBorrowerNameSnapshot)
      ) {
        const originalLoanEntry = await tx.employeeProjectLoanEntry.findUnique({
          where: { id: record.loanEntryId },
          select: { id: true, loanAccountId: true, amountCents: true }
        });
        if (!originalLoanEntry) {
          throw new ConflictException("原员工暂支挂账分录缺失，不能执行冲销");
        }
        const accounts = await tx.$queryRaw<Array<{
          id: string; fundedAmountCents: bigint; reservedOffsetAmountCents: bigint; balanceAmountCents: bigint;
        }>>(
          Prisma.sql`SELECT "id", "fundedAmountCents", "reservedOffsetAmountCents", "balanceAmountCents" FROM "EmployeeProjectLoanAccount" WHERE "id" = ${originalLoanEntry.loanAccountId} FOR UPDATE`
        );
        const loanAccount = accounts[0];
        if (!loanAccount || loanAccount.balanceAmountCents - loanAccount.reservedOffsetAmountCents < record.remainingLoanAmountCents) {
          throw new ConflictException("该笔补录暂支已有部分或全部被后续报销单冲抵/预留，无法直接冲销，请先核对关联报销单");
        }
        const latestEntry = await tx.employeeProjectLoanEntry.findFirst({
          where: { loanAccountId: loanAccount.id },
          orderBy: { sequenceNo: "desc" },
          select: { sequenceNo: true }
        });
        const revEntry = await tx.employeeProjectLoanEntry.create({
          data: {
            loanAccountId: loanAccount.id,
            sequenceNo: (latestEntry?.sequenceNo ?? 0n) + 1n,
            entryType: "reversal",
            amountCents: record.remainingLoanAmountCents,
            balanceDeltaCents: -record.remainingLoanAmountCents,
            reversalOfEntryId: originalLoanEntry.id,
            fundingChannel: reversalRegistrationId ? (record.accountKind === "public_cash" ? "public_cash" : "company") : null,
            fundAccountId: reversalRegistrationId ? record.accountId : null,
            fundRegistrationId: reversalRegistrationId,
            occurredAt: new Date(),
            createdByUserId: actorUserId,
            note: `冲销线下补录暂支（${record.code}）：${reason}`
          }
        });
        reversalLoanEntryId = revEntry.id;

        await tx.employeeProjectLoanAccount.update({
          where: { id: loanAccount.id },
          data: {
            fundedAmountCents: loanAccount.fundedAmountCents - record.remainingLoanAmountCents,
            balanceAmountCents: loanAccount.balanceAmountCents - record.remainingLoanAmountCents
          }
        });
      }

      const reversedAt = new Date();
      const actorUser = await tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } });
      await tx.offlinePaidBackfillRecord.update({
        where: { id: record.id },
        data: {
          status: nextStatus,
          reversedAt,
          reversedByUserId: actorUserId,
          reversedByNameSnapshot: actorUser?.name ?? "操作人",
          reversalReason: reason,
          reversalRegistrationId,
          reversalLoanEntryId,
          reversalIdempotencyKey
        }
      });

      if (record.projectId) {
        await invalidateProjectCloseForOfflinePaidBackfill(tx, {
          id: record.id,
          projectId: record.projectId,
          businessType: record.businessType,
          openingTreatment: record.openingTreatment,
          accountKind: record.accountKind,
          companyEntityId: record.companyEntityId ?? null,
          paidAmountCents: record.paidAmountCents,
          loanOffsetAmountCents: record.loanOffsetAmountCents,
          event: "reversed",
          observedAt: reversedAt,
          actorUserId
        });
      }

      if (reversalRegistrationId) {
        await tx.$executeRaw`
          SET CONSTRAINTS public."FundAccountBalanceRegistration_offline_backfill_reversal",
                          public."OfflinePaidBackfillRecord_reversal_check" IMMEDIATE
        `;
      }

      let reversedBankFee: {
        id: string;
        code: string;
        status: string;
        reversalRegistrationId: string | null;
      } | null = null;
      if (record.accountKind === "company" && this.bankFees) {
        const feeResult = await this.bankFees.reverseAttachedInTransaction(tx, {
          actorId: actorUserId,
          sourceBusinessType: "offline_paid_backfill",
          sourceBusinessId: record.id,
          expectedRegistrationId: reversalRegistrationId,
          reason: `随线下已付补录单 ${record.code} 整单冲销联动冲销：${reason}`,
          idempotencyKey: `offline-backfill-bank-fee-rev:${record.id}:${reversalIdempotencyKey}`,
          skipIfAlreadyReversed: true
        });
        if (feeResult) {
          reversedBankFee = {
            id: feeResult.id,
            code: feeResult.code,
            status: feeResult.status,
            reversalRegistrationId: feeResult.reversalRegistrationId
          };
        }
      }

      await this.audit.record(tx, {
        actorUserId,
        action: "offline_paid_backfill.reverse",
        businessType: "offline_paid_backfill",
        businessId: record.id,
        metadata: {
          code: record.code,
          reason,
          reversalRegistrationId,
          reversalLoanEntryId,
          ...(reversedBankFee ? { reversedBankFee } : {})
        }
      });

      return this.loadDetailView(tx, record.id, actorUserId, actorRoles);
    }, { timeout: 20_000 });
  }

  async list(actorUserId: string, query: ListOfflinePaidBackfillsQueryDto = {}) {
    return this.prisma.$transaction(async tx => {
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      if (!actorRoles.some(role => OFFLINE_BACKFILL_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前岗位无权查看线下已付补录单据");
      }

      const draftStatuses = ["draft", "returned"] as const;
      const rawRows = await tx.offlinePaidBackfillRecord.findMany({
        where: withDraftOwnerOnlyWhere(
          {
            ...(query.status ? { status: query.status } : {}),
            ...(query.scopeKey ? { scopeKey: query.scopeKey } : {}),
            ...(query.projectId ? { projectId: query.projectId } : {}),
            ...(query.businessType ? { businessType: query.businessType } : {})
          },
          actorUserId,
          { draftStatuses, ownerFields: ["createdByUserId"] }
        ) as Prisma.OfflinePaidBackfillRecordWhereInput,
        orderBy: [{ createdAt: "desc" }]
      });
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.createdByUserId],
        draftStatuses
      });

      const keyword = query.keyword?.trim().toLowerCase() ?? "";
      const filtered = keyword
        ? rows.filter(row =>
            [
              row.code,
              row.summary,
              row.reason,
              row.payeeName,
              row.loanBorrowerNameSnapshot,
              row.loanBorrowerPhoneSnapshot,
              row.projectNameSnapshot,
              row.accountNameSnapshot,
              row.offlineDocumentNo
            ]
              .filter(Boolean)
              .join(" ")
              .toLowerCase()
              .includes(keyword)
          )
        : rows;

      const publicCashAccount = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        select: { id: true, publicCashCustody: { select: { currentCustodianId: true } } }
      });
      const custodianId = publicCashAccount?.publicCashCustody?.currentCustodianId ?? null;
      const isFinanceDirector = actorRoles.includes("finance_director");
      const isPublicCashCustodian = actorRoles.includes("comprehensive_director") && custodianId === actorUserId;

      return {
        items: filtered.map(row => ({
          id: row.id,
          code: row.code,
          status: row.status,
          statusLabel: OFFLINE_BACKFILL_STATUS_LABELS[row.status] ?? row.status,
          businessType: row.businessType,
          businessTypeLabel: OFFLINE_BACKFILL_BUSINESS_TYPE_LABELS[row.businessType as OfflineBackfillBusinessType] ?? row.businessType,
          scopeKey: row.scopeKey,
          accountKind: row.accountKind,
          accountName: row.accountNameSnapshot,
          openingTreatment: row.openingTreatment,
          paidOn: row.paidOn,
          paidAmountCents: row.paidAmountCents.toString(),
          paidAmountYuan: formatCentsToYuan(row.paidAmountCents),
          projectId: row.projectId,
          projectName: row.projectNameSnapshot ?? "公司日常",
          expenseCategory: row.expenseCategory,
          payeeName: row.payeeName,
          loanBorrowerUserId: row.loanBorrowerUserId,
          loanBorrowerName: row.loanBorrowerNameSnapshot ?? null,
          loanBorrowerPhone: row.loanBorrowerPhoneSnapshot ?? null,
          loanOffsetStatus: row.loanOffsetStatus,
          loanOffsetAmountCents: row.loanOffsetAmountCents.toString(),
          loanRepaidAmountCents: row.loanRepaidAmountCents.toString(),
          remainingLoanAmountCents: row.remainingLoanAmountCents.toString(),
          summary: row.summary,
          reason: row.reason,
          offlineDocumentNo: row.offlineDocumentNo,
          createdByUserId: row.createdByUserId,
          createdByName: row.createdByNameSnapshot,
          confirmedByName: row.confirmedByNameSnapshot,
          confirmedAt: row.confirmedAt?.toISOString() ?? null,
          reversedAt: row.reversedAt?.toISOString() ?? null,
          updatedAt: row.updatedAt.toISOString(),
          revision: row.revision,
          canConfirm: canSixStateReviewTransition(row.status, "confirm") && isFinanceDirector,
          canReturn: canSixStateReviewTransition(row.status, "return") && isFinanceDirector,
          canWithdraw: canSixStateReviewTransition(row.status, "withdraw") && row.createdByUserId === actorUserId,
          canEditDraft: canSixStateReviewTransition(row.status, "edit_draft") && row.createdByUserId === actorUserId,
          canResubmit: canSixStateReviewTransition(row.status, "resubmit") && row.createdByUserId === actorUserId,
          canCancel: canSixStateReviewTransition(row.status, "cancel") && row.createdByUserId === actorUserId,
          canReverse: canSixStateReviewTransition(row.status, "reverse") && (row.accountKind === "public_cash" ? (isPublicCashCustodian || isFinanceDirector) : isFinanceDirector)
        })),
        canCreate: actorRoles.some(role => OFFLINE_BACKFILL_CREATE_ROLES.includes(role))
      };
    });
  }

  async getById(actorUserId: string, id: string) {
    return this.prisma.$transaction(async tx => {
      const actorRoles = await this.resolveRoles(tx, actorUserId);
      if (!actorRoles.some(role => OFFLINE_BACKFILL_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前岗位无权查看线下已付补录单据");
      }
      return this.loadDetailView(tx, id, actorUserId, actorRoles, {
        enforceDraftOwnerOnly: true
      });
    });
  }

  private async loadDetailView(
    tx: Prisma.TransactionClient,
    id: string,
    actorUserId: string,
    actorRoles: readonly RoleKey[],
    options?: { enforceDraftOwnerOnly?: boolean }
  ) {
    const row = await tx.offlinePaidBackfillRecord.findUnique({
      where: { id },
      include: { allocations: true }
    });
    if (!row) throw new NotFoundException("线下补录单据不存在");
    if (
      options?.enforceDraftOwnerOnly &&
      !canReadDraftRecord({
        status: row.status,
        actorUserId,
        ownerUserIds: [row.createdByUserId],
        draftStatuses: ["draft", "returned"]
      })
    ) {
      throw new ForbiddenException("当前账号无权查看他人线下补录草稿或退回单据");
    }

    const fileIds = [row.approvalProofFileId, row.paymentVoucherFileId, row.invoiceFileId, row.repaymentVoucherFileId]
      .filter((fid): fid is string => Boolean(fid));
    const files = fileIds.length
      ? await tx.fileObject.findMany({
          where: { id: { in: fileIds } },
          select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
        })
      : [];
    const fileMap = new Map(files.map(item => [item.id, {
      id: item.id,
      originalName: item.originalName,
      mimeType: item.mimeType,
      sizeBytes: Number(item.sizeBytes)
    }]));

    const batchIds = row.allocations.map(item => item.sourceBatchId);
    const batches = batchIds.length
      ? await tx.fundAccountSourceBatch.findMany({
          where: { id: { in: batchIds } },
          select: { id: true, sourceStatus: true, sourceName: true, projectStatus: true, projectId: true }
        })
      : [];
    const projectIds = batches.map(b => b.projectId).filter((pid): pid is string => Boolean(pid));
    const projects = projectIds.length
      ? await tx.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } })
      : [];
    const projectNameMap = new Map(projects.map(p => [p.id, p.name]));
    const batchMap = new Map(batches.map(b => [b.id, b]));

    const custodianId = row.accountKind === "public_cash"
      ? await this.resolveActivePublicCashCustodianId(tx, row.accountId)
      : null;
    const isFinanceDirector = actorRoles.includes("finance_director");
    const isPublicCashCustodian = actorRoles.includes("comprehensive_director") && custodianId === actorUserId;

    const latestConfirmed = await tx.fundAccountBalanceRegistration.findFirst({
      where: { accountId: row.accountId, status: "confirmed" },
      include: { sources: true },
      orderBy: { version: "desc" }
    });
    const available = latestConfirmed ? await availableRegisteredBalance(tx, latestConfirmed) : null;
    const plannedFunding = decodePlannedBackfillFunding(row.plannedSourceAllocations);
    const bankFeeDelegate = (tx as unknown as {
      bankFeeRegistration?: {
        findUnique?: (args: Record<string, unknown>) => Promise<{
          id: string;
          code: string;
          status: string;
          amountCents: bigint;
          openingTreatment: string;
          registrationId: string | null;
          reversalRegistrationId: string | null;
        } | null>;
      };
    }).bankFeeRegistration;
    const attachedBankFeeRow =
      row.accountKind === "company" && typeof bankFeeDelegate?.findUnique === "function"
        ? await bankFeeDelegate.findUnique({
            where: {
              sourceBusinessType_sourceBusinessId: {
                sourceBusinessType: "offline_paid_backfill",
                sourceBusinessId: row.id
              }
            },
            select: {
              id: true,
              code: true,
              status: true,
              amountCents: true,
              openingTreatment: true,
              registrationId: true,
              reversalRegistrationId: true
            }
          })
        : null;

    return {
      id: row.id,
      code: row.code,
      status: row.status,
      statusLabel: OFFLINE_BACKFILL_STATUS_LABELS[row.status] ?? row.status,
      businessType: row.businessType,
      businessTypeLabel: OFFLINE_BACKFILL_BUSINESS_TYPE_LABELS[row.businessType as OfflineBackfillBusinessType] ?? row.businessType,
      scopeKey: row.scopeKey,
      accountKind: row.accountKind,
      accountName: row.accountNameSnapshot,
      companyEntityId: row.companyEntityId,
      openingTreatment: row.openingTreatment,
      paidOn: row.paidOn,
      paidAmountCents: row.paidAmountCents.toString(),
      paidAmountYuan: formatCentsToYuan(row.paidAmountCents),
      projectId: row.projectId,
      projectName: row.projectNameSnapshot ?? "公司日常",
      expenseCategory: row.expenseCategory,
      costCategoryCode: row.costCategoryCode,
      payeeName: row.payeeName,
      loanBorrowerUserId: row.loanBorrowerUserId,
      loanBorrowerName: row.loanBorrowerNameSnapshot ?? null,
      loanBorrowerPhone: row.loanBorrowerPhoneSnapshot ?? null,
      loanOffsetStatus: row.loanOffsetStatus,
      loanOffsetAmountCents: row.loanOffsetAmountCents.toString(),
      loanOffsetAmountYuan: formatCentsToYuan(row.loanOffsetAmountCents),
      loanRepaidAmountCents: row.loanRepaidAmountCents.toString(),
      loanRepaidAmountYuan: formatCentsToYuan(row.loanRepaidAmountCents),
      remainingLoanAmountCents: row.remainingLoanAmountCents.toString(),
      remainingLoanAmountYuan: formatCentsToYuan(row.remainingLoanAmountCents),
      summary: row.summary,
      reason: row.reason,
      offlineDocumentNo: row.offlineDocumentNo,
      note: row.note,
      combinedApprovalAndPaymentProof: row.combinedApprovalAndPaymentProof,
      approvalProofFile: fileMap.get(row.approvalProofFileId) ?? { id: row.approvalProofFileId, originalName: "线下签批依据", mimeType: "application/octet-stream", sizeBytes: 0 },
      paymentVoucherFile: row.paymentVoucherFileId ? (fileMap.get(row.paymentVoucherFileId) ?? { id: row.paymentVoucherFileId, originalName: "实际付款凭证", mimeType: "application/octet-stream", sizeBytes: 0 }) : null,
      invoiceFile: row.invoiceFileId ? (fileMap.get(row.invoiceFileId) ?? { id: row.invoiceFileId, originalName: "发票与冲抵凭据", mimeType: "application/octet-stream", sizeBytes: 0 }) : null,
      repaymentVoucherFile: row.repaymentVoucherFileId ? (fileMap.get(row.repaymentVoucherFileId) ?? { id: row.repaymentVoucherFileId, originalName: "退回凭据", mimeType: "application/octet-stream", sizeBytes: 0 }) : null,
      plannedSourceAllocations: plannedFunding.allocations,
      plannedBankFeeCents: plannedFunding.bankFeeCents > 0n ? plannedFunding.bankFeeCents.toString() : null,
      plannedFeeSourceAllocations: plannedFunding.feeSourceAllocations ?? [],
      attachedBankFee: attachedBankFeeRow
        ? {
            id: attachedBankFeeRow.id,
            code: attachedBankFeeRow.code,
            status: attachedBankFeeRow.status,
            amountCents: attachedBankFeeRow.amountCents.toString(),
            amountYuan: formatCentsToYuan(attachedBankFeeRow.amountCents),
            openingTreatment: attachedBankFeeRow.openingTreatment,
            registrationId: attachedBankFeeRow.registrationId,
            reversalRegistrationId: attachedBankFeeRow.reversalRegistrationId
          }
        : null,
      allocations: row.allocations.map(alloc => {
        const batch = batchMap.get(alloc.sourceBatchId);
        return {
          sourceBatchId: alloc.sourceBatchId,
          amountCents: alloc.amountCents.toString(),
          amountYuan: formatCentsToYuan(alloc.amountCents),
          sourceName: batch?.sourceStatus === "known" ? (batch.sourceName ?? "已核来源") : "出资方待核对",
          projectName: batch?.projectStatus === "project"
            ? (batch.projectId ? projectNameMap.get(batch.projectId) ?? "原登记项目" : "原登记项目")
            : batch?.projectStatus === "company_daily"
              ? "公司日常"
              : "项目归属待核对"
        };
      }),
      currentAccountRegistrationId: latestConfirmed?.id ?? null,
      currentAccountBalanceYuan: available?.balanceYuan?.toFixed(4) ?? null,
      currentAccountSources: available?.sources.map(source => ({
        id: source.id,
        sourceStatus: source.sourceStatus,
        sourceName: source.sourceName,
        projectStatus: source.projectStatus,
        projectId: source.projectId,
        amountYuan: source.amountYuan.toFixed(4)
      })) ?? [],
      paymentRegistrationId: row.paymentRegistrationId ?? null,
      reversalRegistrationId: row.reversalRegistrationId ?? null,
      loanEntryId: row.loanEntryId ?? null,
      reversalLoanEntryId: row.reversalLoanEntryId ?? null,
      createdByUserId: row.createdByUserId,
      createdByName: row.createdByNameSnapshot,
      createdByRoleKey: row.createdByRoleKey,
      submittedAt: row.submittedAt.toISOString(),
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      confirmedByName: row.confirmedByNameSnapshot,
      reviewNote: row.reviewNote,
      selfReviewReason: row.selfReviewReason,
      returnedAt: row.returnedAt?.toISOString() ?? null,
      returnedByName: row.returnedByNameSnapshot,
      returnReason: row.returnReason,
      reversedAt: row.reversedAt?.toISOString() ?? null,
      reversedByName: row.reversedByNameSnapshot,
      reversalReason: row.reversalReason,
      revision: row.revision,
      canConfirm: canSixStateReviewTransition(row.status, "confirm") && isFinanceDirector,
      canReturn: canSixStateReviewTransition(row.status, "return") && isFinanceDirector,
      requiresSelfReview: canSixStateReviewTransition(row.status, "confirm") && isFinanceDirector && row.createdByUserId === actorUserId,
      canWithdraw: canSixStateReviewTransition(row.status, "withdraw") && row.createdByUserId === actorUserId,
      canEditDraft: canSixStateReviewTransition(row.status, "edit_draft") && row.createdByUserId === actorUserId,
      canResubmit: canSixStateReviewTransition(row.status, "resubmit") && row.createdByUserId === actorUserId,
      canCancel: canSixStateReviewTransition(row.status, "cancel") && row.createdByUserId === actorUserId,
      canReverse: canSixStateReviewTransition(row.status, "reverse") && (row.accountKind === "public_cash" ? (isPublicCashCustodian || isFinanceDirector) : isFinanceDirector)
    };
  }
}

void chinaDateOnly;
