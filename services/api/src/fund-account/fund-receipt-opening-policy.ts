import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import type { RoleKey } from "@jiangkong/shared-domain";
import type { Prisma } from "@prisma/client";
import type { FileService } from "../file/file.service";

export const FUND_RECEIPT_OPENING_TREATMENTS = [
  "post_opening_add",
  "included_in_opening"
] as const;
export type FundReceiptOpeningTreatment =
  (typeof FUND_RECEIPT_OPENING_TREATMENTS)[number];

export const FUND_RECEIPT_STATUSES = [
  "pending_review",
  "returned",
  "confirmed",
  "reversed",
  "cancelled"
] as const;
export type FundReceiptStatus = (typeof FUND_RECEIPT_STATUSES)[number];

export const FUND_RECEIPT_STATUS_LABELS: Readonly<
  Record<FundReceiptStatus, string>
> = {
  pending_review: "待财务主管复核",
  returned: "已退回待修改",
  confirmed: "已生效",
  reversed: "已冲销",
  cancelled: "已作废放弃"
};

export const FUND_RECEIPT_OPENING_TREATMENT_LABELS: Readonly<
  Record<FundReceiptOpeningTreatment, string>
> = {
  post_opening_add: "核对后实收（增加当前余额）",
  included_in_opening: "已含当前核对余额（不重复加余额）"
};

export const FUND_RECEIPT_READ_ROLES: readonly RoleKey[] = [
  "comprehensive_director",
  "finance_staff",
  "finance_accountant",
  "finance_director",
  "chairman",
  "general_manager",
  "deputy_general_manager"
];

export const FUND_RECEIPT_WRITE_ROLES: readonly RoleKey[] = [
  "comprehensive_director",
  "finance_staff",
  "finance_director"
];

export function isActivePublicCashCustodian(
  roles: readonly RoleKey[],
  currentCustodianId: string | null | undefined,
  actorUserId: string
): boolean {
  return (
    roles.includes("comprehensive_director") &&
    Boolean(currentCustodianId) &&
    currentCustodianId === actorUserId
  );
}

/**
 * Resolves public_cash custodian identity. When `allowUnclaimedLegacyCustody` is true
 * (used strictly for legacy advance-receipt flows where PublicCashCustody has not been
 * initialized yet), an active comprehensive_director is accepted only when no custodian
 * record exists; once a custodian record exists, only the named custodian matches.
 */
export function resolvePublicCashCustodianFlag(
  roles: readonly RoleKey[],
  currentCustodianId: string | null | undefined,
  actorUserId: string,
  allowUnclaimedLegacyCustody = false
): boolean {
  if (!roles.includes("comprehensive_director")) return false;
  if (currentCustodianId) return currentCustodianId === actorUserId;
  return allowUnclaimedLegacyCustody;
}

export function validateReceiptOpeningDatePolicy(params: {
  receivedOn: string;
  openingTreatment: FundReceiptOpeningTreatment;
  anchorAsOfDate: string;
  currentBalanceKnown: boolean;
  isResubmit?: boolean;
  receiptLabel: string;
  onBalanceUnknownError?: (message: string) => Error;
}): void {
  const {
    receivedOn,
    openingTreatment,
    anchorAsOfDate,
    currentBalanceKnown,
    isResubmit = false,
    receiptLabel,
    onBalanceUnknownError
  } = params;

  if (isResubmit) {
    if (openingTreatment !== "included_in_opening") {
      throw new BadRequestException(
        `被退回的${receiptLabel}重提仅支持「已含当前核对余额（不重复加余额）」；若该笔实为核对日后到账，请先对退回单点「作废放弃」再新建实时入账单`
      );
    }
    if (receivedOn > anchorAsOfDate) {
      throw new BadRequestException(
        `到账日期（${receivedOn}）晚于该账户最新核对日期（${anchorAsOfDate}），不能按历史补录重提；若实为核对后到账，请先对退回单点「作废放弃」再新建实时入账单`
      );
    }
    return;
  }

  if (openingTreatment === "post_opening_add") {
    if (!currentBalanceKnown) {
      const message = `账户余额待核对（未知），暂不可办理核对后实收${receiptLabel}；若属于核对基准日及之前的历史单据，请选择「已含当前核对余额（不重复加余额）」`;
      throw onBalanceUnknownError
        ? onBalanceUnknownError(message)
        : new ConflictException(message);
    }
    if (receivedOn < anchorAsOfDate) {
      throw new BadRequestException(
        `到账日期（${receivedOn}）早于该账户最近余额核对日期（${anchorAsOfDate}），该笔${receiptLabel}应已包含在当前核对余额内，请选择「已含当前核对余额（不重复加余额）」`
      );
    }
    return;
  }

  if (receivedOn > anchorAsOfDate) {
    throw new BadRequestException(
      `到账日期（${receivedOn}）晚于该账户最近余额核对日期（${anchorAsOfDate}），该笔${receiptLabel}尚未含在当前核对余额内，请选择「核对后实收（增加当前余额）」`
    );
  }
}

export interface ReceiptCreateGovernanceDecision {
  directConfirm: boolean;
  requiresPassword: boolean;
  actorTrack: "custodian" | "finance_director" | "finance_staff";
}

export function resolveReceiptCreateGovernance(params: {
  accountKind: "public_cash" | "company";
  openingTreatment: FundReceiptOpeningTreatment;
  roles: readonly RoleKey[];
  isCustodian: boolean;
  receiptLabel: string;
}): ReceiptCreateGovernanceDecision {
  const { accountKind, openingTreatment, roles, isCustodian, receiptLabel } = params;
  const isFinanceDirector = roles.includes("finance_director");
  const isFinanceStaff = roles.includes("finance_staff");

  if (openingTreatment === "post_opening_add") {
    if (accountKind === "public_cash") {
      if (!isCustodian) {
        throw new ForbiddenException(
          `核对日后增加公共现金余额的${receiptLabel}，仅限当前具名在任公共现金保管人（综合部主管）办理`
        );
      }
      return { directConfirm: true, requiresPassword: false, actorTrack: "custodian" };
    }
    if (!isFinanceStaff && !isFinanceDirector) {
      throw new ForbiddenException(
        `公司资金账户的核对后实收${receiptLabel}仅限出纳或财务主管办理`
      );
    }
    return {
      directConfirm: true,
      requiresPassword: false,
      actorTrack: isFinanceDirector ? "finance_director" : "finance_staff"
    };
  }

  // included_in_opening (does NOT mutate account balance)
  if (accountKind === "public_cash") {
    if (isCustodian) {
      return { directConfirm: true, requiresPassword: true, actorTrack: "custodian" };
    }
    if (isFinanceDirector) {
      return {
        directConfirm: true,
        requiresPassword: true,
        actorTrack: "finance_director"
      };
    }
    if (isFinanceStaff) {
      return {
        directConfirm: false,
        requiresPassword: false,
        actorTrack: "finance_staff"
      };
    }
    throw new ForbiddenException(
      `公共现金历史${receiptLabel}补录仅限当前在任公共现金保管人（综合部主管）、出纳或财务主管办理`
    );
  }

  if (isFinanceDirector) {
    return {
      directConfirm: true,
      requiresPassword: true,
      actorTrack: "finance_director"
    };
  }
  if (isFinanceStaff) {
    return {
      directConfirm: false,
      requiresPassword: false,
      actorTrack: "finance_staff"
    };
  }
  throw new ForbiddenException(
    `公司资金账户历史${receiptLabel}补录仅限出纳或财务主管办理`
  );
}

export function allowedOpeningTreatmentsForActor(params: {
  accountKind: "public_cash" | "company";
  roles: readonly RoleKey[];
  isCustodian: boolean;
  currentBalanceKnown: boolean;
  hasPendingCorrection: boolean;
}): {
  allowedOpeningTreatments: FundReceiptOpeningTreatment[];
  canRegisterPostOpening: boolean;
  canRegisterHistorical: boolean;
  directConfirmForHistorical: boolean;
  requiresPasswordForHistorical: boolean;
} {
  const {
    accountKind,
    roles,
    isCustodian,
    currentBalanceKnown,
    hasPendingCorrection
  } = params;
  const isFinanceDirector = roles.includes("finance_director");
  const isFinanceStaff = roles.includes("finance_staff");

  const canPostOpeningRole =
    accountKind === "public_cash"
      ? isCustodian
      : isFinanceStaff || isFinanceDirector;
  const canHistoricalRole =
    accountKind === "public_cash"
      ? isCustodian || isFinanceStaff || isFinanceDirector
      : isFinanceStaff || isFinanceDirector;

  const canRegisterPostOpening =
    canPostOpeningRole && currentBalanceKnown && !hasPendingCorrection;
  const canRegisterHistorical = canHistoricalRole;
  const allowedOpeningTreatments: FundReceiptOpeningTreatment[] = [];
  if (canRegisterPostOpening) allowedOpeningTreatments.push("post_opening_add");
  if (canRegisterHistorical) allowedOpeningTreatments.push("included_in_opening");

  const directConfirmForHistorical =
    accountKind === "public_cash"
      ? isCustodian || isFinanceDirector
      : isFinanceDirector;

  return {
    allowedOpeningTreatments,
    canRegisterPostOpening,
    canRegisterHistorical,
    directConfirmForHistorical,
    requiresPasswordForHistorical: directConfirmForHistorical
  };
}

export function assertReceiptReversalAuthority(params: {
  accountKind: "public_cash" | "company";
  roles: readonly RoleKey[];
  isCustodian: boolean;
  receiptLabel: string;
}): void {
  const { accountKind, roles, isCustodian, receiptLabel } = params;
  const isFinanceDirector = roles.includes("finance_director");
  if (accountKind === "public_cash") {
    if (!isCustodian && !isFinanceDirector) {
      throw new ForbiddenException(
        `公共现金${receiptLabel}仅允许当前在任公共现金保管人（综合部主管）或财务主管冲销作废`
      );
    }
    return;
  }
  if (!isFinanceDirector) {
    throw new ForbiddenException(
      `公司资金账户${receiptLabel}仅允许财务主管冲销作废`
    );
  }
}

export function canActorReverseReceipt(params: {
  accountKind: "public_cash" | "company";
  roles: readonly RoleKey[];
  isCustodian: boolean;
}): boolean {
  const isFinanceDirector = params.roles.includes("finance_director");
  return params.accountKind === "public_cash"
    ? params.isCustodian || isFinanceDirector
    : isFinanceDirector;
}

export async function assertFundVoucherFileBindable(params: {
  tx: Prisma.TransactionClient;
  files?: FileService;
  fileId: string;
  actorUserId: string;
  receiptLabel: string;
  keepExistingFileId?: string | null;
  excludeSelf?: {
    table:
      | "ProjectCashReturnRegistration"
      | "RegisteredFundAdvanceReceipt"
      | "NonOperatingIncomeRegistration"
      | "OfflinePaidBackfillRecord"
      | "PrincipalRepaymentBackfillRecord"
      | "BankFeeRegistration"
      | "OutboundLoan"
      | "OutboundLoanDisbursement"
      | "OutboundLoanRepayment"
      | "PaymentExecutionOutboundLoanOffset"
      | "OutboundLoanWriteOff"
      | "LoanBilateralOffsetRecord"
      | "ContractLegacyDebtOffset"
      | "CompanyPoolReceipt";
    id: string;
  };
}): Promise<void> {
  const { tx, files, fileId, actorUserId, receiptLabel, keepExistingFileId, excludeSelf } =
    params;

  // On resubmit, keeping the exact file already bound to this row needs no re-binding check
  // (and would otherwise collide with itself in NON_RECEIPT_FILE_BINDINGS).
  if (keepExistingFileId && fileId === keepExistingFileId) {
    const fileRow = await tx.fileObject.findUnique({
      where: { id: fileId },
      select: { id: true, storageStatus: true }
    });
    if (!fileRow || fileRow.storageStatus !== "active") {
      throw new BadRequestException("所选凭证附件不存在或不可用");
    }
    return;
  }

  if (files) {
    const lockedFile = await files.assertFileHasNoBusinessBinding(tx, fileId);
    if (lockedFile.uploadedByUserId !== actorUserId) {
      throw new ForbiddenException(`${receiptLabel}凭证附件必须由当前登记人本人上传`);
    }
  } else {
    const fileRow = await tx.fileObject.findUnique({
      where: { id: fileId },
      select: { id: true, uploadedByUserId: true, storageStatus: true }
    });
    if (!fileRow || fileRow.storageStatus !== "active") {
      throw new BadRequestException("所选凭证附件不存在或不可用");
    }
    if (fileRow.uploadedByUserId !== actorUserId) {
      throw new ForbiddenException(`${receiptLabel}凭证附件必须由当前登记人本人上传`);
    }
  }

  // Cross-check all dedicated fund voucher tables so synthetic/mock tests also catch cross-table reuse.
  const selfTable = excludeSelf?.table;
  const selfId = excludeSelf?.id;
  const txAny = tx as unknown as {
    projectCashReturnRegistration?: Prisma.TransactionClient["projectCashReturnRegistration"];
    registeredFundAdvanceReceipt?: Prisma.TransactionClient["registeredFundAdvanceReceipt"];
    nonOperatingIncomeRegistration?: Prisma.TransactionClient["nonOperatingIncomeRegistration"];
    offlinePaidBackfillRecord?: Prisma.TransactionClient["offlinePaidBackfillRecord"];
    principalRepaymentBackfillRecord?: Prisma.TransactionClient["principalRepaymentBackfillRecord"];
    bankFeeRegistration?: Prisma.TransactionClient["bankFeeRegistration"];
    outboundLoan?: Prisma.TransactionClient["outboundLoan"];
    outboundLoanDisbursement?: Prisma.TransactionClient["outboundLoanDisbursement"];
    outboundLoanRepayment?: Prisma.TransactionClient["outboundLoanRepayment"];
    paymentExecutionOutboundLoanOffset?: Prisma.TransactionClient["paymentExecutionOutboundLoanOffset"];
    outboundLoanWriteOff?: Prisma.TransactionClient["outboundLoanWriteOff"];
    loanBilateralOffsetRecord?: Prisma.TransactionClient["loanBilateralOffsetRecord"];
    contractLegacyDebtOffset?: Prisma.TransactionClient["contractLegacyDebtOffset"];
    companyPoolReceipt?: Prisma.TransactionClient["companyPoolReceipt"];
  };

  const [
    cashReturnHit,
    advanceHit,
    nonOperatingHit,
    offlineHit,
    principalBackfillHit,
    bankFeeHit,
    outboundLoanHit,
    outboundLoanDisbHit,
    outboundLoanRepayHit,
    paymentExecLoanOffsetHit,
    outboundLoanWriteOffHit,
    loanBilateralOffsetHit,
    legacyDebtOffsetHit,
    companyPoolReceiptHit
  ] = await Promise.all([
    typeof txAny.projectCashReturnRegistration?.findFirst === "function"
      ? txAny.projectCashReturnRegistration.findFirst({
          where: {
            evidenceFileId: fileId,
            ...(selfTable === "ProjectCashReturnRegistration" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.registeredFundAdvanceReceipt?.findFirst === "function"
      ? txAny.registeredFundAdvanceReceipt.findFirst({
          where: {
            evidenceFileId: fileId,
            ...(selfTable === "RegisteredFundAdvanceReceipt" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.nonOperatingIncomeRegistration?.findFirst === "function"
      ? txAny.nonOperatingIncomeRegistration.findFirst({
          where: {
            evidenceFileId: fileId,
            ...(selfTable === "NonOperatingIncomeRegistration" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.offlinePaidBackfillRecord?.findFirst === "function"
      ? txAny.offlinePaidBackfillRecord.findFirst({
          where: {
            ...(selfTable === "OfflinePaidBackfillRecord" && selfId
              ? { id: { not: selfId } }
              : {}),
            OR: [
              { approvalProofFileId: fileId },
              { paymentVoucherFileId: fileId },
              { invoiceFileId: fileId },
              { repaymentVoucherFileId: fileId }
            ]
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.principalRepaymentBackfillRecord?.findFirst === "function"
      ? txAny.principalRepaymentBackfillRecord.findFirst({
          where: {
            evidenceFileId: fileId,
            ...(selfTable === "PrincipalRepaymentBackfillRecord" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.bankFeeRegistration?.findFirst === "function"
      ? txAny.bankFeeRegistration.findFirst({
          where: {
            evidenceFileId: fileId,
            ...(selfTable === "BankFeeRegistration" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.outboundLoan?.findFirst === "function"
      ? txAny.outboundLoan.findFirst({
          where: {
            evidenceFileId: fileId,
            ...(selfTable === "OutboundLoan" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.outboundLoanDisbursement?.findFirst === "function"
      ? txAny.outboundLoanDisbursement.findFirst({
          where: {
            voucherFileId: fileId,
            ...(selfTable === "OutboundLoanDisbursement" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.outboundLoanRepayment?.findFirst === "function"
      ? txAny.outboundLoanRepayment.findFirst({
          where: {
            evidenceFileId: fileId,
            ...(selfTable === "OutboundLoanRepayment" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.paymentExecutionOutboundLoanOffset?.findFirst === "function"
      ? txAny.paymentExecutionOutboundLoanOffset.findFirst({
          where: {
            crossPartyEvidenceFileId: fileId,
            ...(selfTable === "PaymentExecutionOutboundLoanOffset" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.outboundLoanWriteOff?.findFirst === "function"
      ? txAny.outboundLoanWriteOff.findFirst({
          where: {
            evidenceFileId: fileId,
            ...(selfTable === "OutboundLoanWriteOff" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.loanBilateralOffsetRecord?.findFirst === "function"
      ? txAny.loanBilateralOffsetRecord.findFirst({
          where: {
            evidenceFileId: fileId,
            ...(selfTable === "LoanBilateralOffsetRecord" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.contractLegacyDebtOffset?.findFirst === "function"
      ? txAny.contractLegacyDebtOffset.findFirst({
          where: {
            evidenceFileId: fileId,
            ...(selfTable === "ContractLegacyDebtOffset" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null),
    typeof txAny.companyPoolReceipt?.findFirst === "function"
      ? txAny.companyPoolReceipt.findFirst({
          where: {
            evidenceFileId: fileId,
            ...(selfTable === "CompanyPoolReceipt" && selfId
              ? { id: { not: selfId } }
              : {})
          },
          select: { id: true }
        })
      : Promise.resolve(null)
  ]);

  if (
    cashReturnHit ||
    advanceHit ||
    nonOperatingHit ||
    offlineHit ||
    principalBackfillHit ||
    bankFeeHit ||
    outboundLoanHit ||
    outboundLoanDisbHit ||
    outboundLoanRepayHit ||
    paymentExecLoanOffsetHit ||
    outboundLoanWriteOffHit ||
    loanBilateralOffsetHit ||
    legacyDebtOffsetHit ||
    companyPoolReceiptHit
  ) {
    throw new ConflictException("该凭证附件已绑定其他资金凭证记录，不能重复使用");
  }
}
