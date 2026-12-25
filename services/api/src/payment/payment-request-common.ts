import { PaymentApprovalNotificationService } from "./payment-approval-notification.service";
import {
  BusinessEntryTransactionService
} from "../business-entry-definition/business-entry-transaction.service";
import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { SettlementStatus } from "@jiangkong/shared-domain";
import { ApprovalDelegationService } from "../approval/approval-delegation.service";
import { ApprovalFormService } from "../approval/approval-form.service";
import { RegisteredPaymentNotificationService } from "./registered-payment-notification.service";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import {
  PaymentExecutionSharedAllocationService
} from "../fund-execution/payment-execution-shared-allocation.service";
import {
  ProjectFundingAvailabilityService
} from "../project-funding/project-funding-availability.service";
import { ContractTakeoverBalanceService } from "../contract-takeover/contract-takeover-balance.service";
import { isUpwardContractVersion } from "../contract/contract-subject-guard";
import { type OperatingSourceAppendPort } from "../operating-ledger/operating-source-replay.service";
import {
  dbMoneyToBigInt,
  formatMoneyCentsAsYuan,
  mapBigIntMoneyFieldsToApi,
  parseMoneyCentsInput
} from "../money/decimal-money";
import {
  OperationalWriteFreezeService
} from "../operational-write-freeze/operational-write-freeze.service";
import { PaymentAmountService } from "./payment-amount.service";
import type { BankFeeService } from "../fund-account/bank-fee.service";

export interface PaymentRequestDependencies {
  readonly amount: PaymentAmountService;
  readonly approvalForms: ApprovalFormService | undefined;
  readonly approvalNotifications: PaymentApprovalNotificationService | undefined;
  readonly assertSettlementEffective: (status: SettlementStatus) => void;
  readonly audit: AuditService;
  readonly auth: AuthService | undefined;
  readonly bankFees?: BankFeeService | undefined;
  readonly businessEntry: BusinessEntryTransactionService;
  readonly delegations: ApprovalDelegationService | undefined;
  readonly files: FileService | undefined;
  readonly operatingSources: OperatingSourceAppendPort;
  readonly prisma: PrismaService | undefined;
  readonly projectFunding: ProjectFundingAvailabilityService | undefined;
  readonly registeredNotifications: RegisteredPaymentNotificationService | undefined;
  readonly sharedAllocations: PaymentExecutionSharedAllocationService | undefined;
  readonly takeoverBalances: ContractTakeoverBalanceService | undefined;
  readonly writeFreeze: OperationalWriteFreezeService;
}

const PAYMENT_POST_MONEY_FIELDS = [
  "requestedAmountCents",
  "approvedAmountCents",
  "paidAmountCents",
  "remainingWithdrawnCents",
  "amountCents",
  "fixedAmountCents",
  "sourcePayableAmountCents",
  "payableAmountCents",
  "contractAmountCents"
] as const;

export const SETTLEMENT_PAYMENT_CONTRACT_TYPES = new Set([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_settlement"
]);

export const REMAINDER_WITHDRAWAL_SOURCE_TYPES = new Set([
  "settlement",
  "signed_settlement",
  "contract_advance",
  "contract_due",
  "affiliate_settlement_fact",
  "affiliate_direct_payment"
]);

export function supportsRemainderWithdrawal(payment: {
  sourceType?: string | null;
  paymentSubjectType?: string | null;
}): boolean {
  if (!payment.sourceType) {
    return false;
  }
  if (payment.paymentSubjectType === "our_company") {
    return (
      payment.sourceType === "settlement" ||
      payment.sourceType === "signed_settlement" ||
      payment.sourceType === "contract_advance" ||
      payment.sourceType === "contract_due"
    );
  }
  if (payment.paymentSubjectType === "affiliate") {
    return REMAINDER_WITHDRAWAL_SOURCE_TYPES.has(payment.sourceType);
  }
  return false;
}

export function paymentPostResponseToApi<T>(value: T) {
  return mapBigIntMoneyFieldsToApi(value, PAYMENT_POST_MONEY_FIELDS);
}

export interface PaymentExecutionLockRow {
  companyDirectoryIsActive: boolean | null;
  contractVersionStatus: string | null;
  contractProjectId: string | null;
  companyEntityVersionId: string | null;
  id: string;
  code: string;
  projectId: string;
  contractId: string | null;
  contractTypeKey?: string | null;
  contractVersionId: string | null;
  paymentTermsVersionId?: string | null;
  paymentTermsStageId?: string | null;
  contractDueBasis?: string | null;
  affiliateContractFactId?: string | null;
  affiliateContractLedgerId?: string | null;
  affiliateSettlementFactId?: string | null;
  settlementId: string | null;
  signedSettlementId: string | null;
  sourceType?: string;
  updatedAt: Date;
  paymentSubjectType: string;
  signingSubjectType: string;
  contractVersionDraftData?: unknown;
  companyEntityIdSnapshot: string | null;
  companyEntityNameSnapshot: string | null;
  companyEntityCreditCodeSnapshot: string | null;
  status: string;
  requestedAmountCents: bigint;
  approvedAmountCents: bigint | null;
  paidAmountCents: bigint;
  remainingWithdrawnCents?: bigint | null;
}

export function positiveMoneyCents(value: string, message: string): bigint {
  const cents = parseMoneyCentsInput(value, "金额", message);
  if (cents <= 0n) throw new BadRequestException(message);
  return cents;
}

export function optionalTrimmedText(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function paymentSubjectForSigningSubject(
  requestedSubject: string | undefined,
  signingSubjectType: string | undefined,
  draftData?: unknown,
  takeoverRootDraftData?: unknown
): "our_company" | "affiliate" {
  const expectedSubject = signingSubjectType === "affiliate" ? "affiliate" : "our_company";
  if (
    isUpwardContractVersion(
      { signingSubjectType, draftData },
      takeoverRootDraftData
    )
  ) {
    throw new BadRequestException("对上合同不产生对外付款申请，严禁发起对外付款");
  }
  if (signingSubjectType !== undefined && !["affiliate", "our_company"].includes(signingSubjectType)) {
    throw new BadRequestException("合同签约主体不正确，不能发起付款申请");
  }
  if (requestedSubject !== undefined && requestedSubject !== expectedSubject) {
    throw new BadRequestException("付款主体必须与合同签约主体一致");
  }
  return expectedSubject;
}

export async function lockPaymentRequestForUpdate(
  tx: Prisma.TransactionClient,
  paymentId: string
): Promise<PaymentExecutionLockRow | null> {
  const rows = await tx.$queryRaw<Array<PaymentExecutionLockRow>>(Prisma.sql`
      WITH locked_payment AS (
        SELECT *
        FROM "PaymentRequest"
        WHERE "id" = ${paymentId} OR "code" = ${paymentId}
        LIMIT 1
        FOR UPDATE
      ),
      locked_version AS (
        SELECT v.*
        FROM "ContractVersion" v
        INNER JOIN locked_payment p
          ON v."id" = p."contractVersionId" AND v."contractId" = p."contractId"
        FOR UPDATE OF v
      )
      SELECT
        payment."id",
        payment."code",
        payment."projectId",
        payment."contractId",
        COALESCE(contract."contractTypeKey", affiliate."contractType") AS "contractTypeKey",
        payment."contractVersionId",
        payment."paymentTermsVersionId",
        payment."paymentTermsStageId", payment."contractDueBasis",
        payment."affiliateContractFactId",
        payment."affiliateContractLedgerId",
        payment."affiliateSettlementFactId",
        payment."settlementId", payment."signedSettlementId",
        payment."sourceType",
        payment."updatedAt",
        payment."paymentSubjectType",
        payment."status",
        payment."requestedAmountCents",
        payment."approvedAmountCents",
        payment."paidAmountCents",
        payment."remainingWithdrawnCents",
        COALESCE(version."signingSubjectType", CASE WHEN affiliate."id" IS NOT NULL THEN 'affiliate' ELSE NULL END) AS "signingSubjectType",
        version."draftData" AS "contractVersionDraftData",
        version."companyEntityIdSnapshot",
        version."companyEntityNameSnapshot",
        version."companyEntityCreditCodeSnapshot",
        version."companyEntityVersionId",
        company."isActive" AS "companyDirectoryIsActive",
        COALESCE(version."status", CASE WHEN affiliate."status" = 'confirmed' THEN 'effective' ELSE affiliate."status" END) AS "contractVersionStatus",
        COALESCE(contract."projectId", affiliate."projectId") AS "contractProjectId"
      FROM locked_payment payment
      LEFT JOIN locked_version version
        ON version."id" = payment."contractVersionId" AND version."contractId" = payment."contractId"
      LEFT JOIN "Contract" contract
        ON contract."id" = payment."contractId"
      LEFT JOIN "ProjectAffiliateContractFact" affiliate
        ON affiliate."id" = payment."affiliateContractFactId"
      LEFT JOIN "CompanyEntity" company
        ON company."id" = version."companyEntityIdSnapshot"
      LIMIT 1
    `);
  return rows[0] ?? null;
}

function formatCents(value: bigint) {
  return `${formatMoneyCentsAsYuan(dbMoneyToBigInt(value, "付款金额"))} CNY`;
}

export function formatYuan(value: bigint) {
  return formatCents(value).replace(" CNY", "");
}
