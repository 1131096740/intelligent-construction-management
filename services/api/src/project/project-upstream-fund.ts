import { requiredPastChinaDate } from "@jiangkong/shared-domain";
import { requireContractBankEvent } from "../contract-ledger/contract-bank-event";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { acquireFileBusinessBindingTransactionLock } from "../file/file-business-binding";
import { dbMoneyToBigInt, moneyCentsToApi } from "../money/decimal-money";
import {
  PROJECT_AFFILIATE_DEDUCTION_CATEGORIES,
  PROJECT_UPSTREAM_FUND_BASIS_TYPES,
  PROJECT_UPSTREAM_FUND_ENTRY_KINDS,
  PROJECT_UPSTREAM_FUND_FACT_TYPES,
  type ProjectAffiliateDeductionCategory,
  type ProjectUpstreamFundBasisType,
  type ProjectUpstreamFundEntryKind,
  type ProjectUpstreamFundFactType
} from "./dto/record-project-upstream-fund-fact.dto";
import {
  lockSettlementLedger,
  measureSettlementEffectiveAmountCoverage,
  settlementCoverageToApi
} from "./project-affiliate-business.service";
import { loadActorRoleKeys, type ProjectDependencies } from "./project-common";
import {
  locateUpwardRemittanceSettlement,
  lockUpwardRemittanceSettlement,
  readSignedContractSettlementByIdSafely,
  resolveUpwardRemittanceContract,
  signedContractSettlementAmountYuanToCents
} from "./upward-remittance-lineage";

const UPSTREAM_FUND_FACT_LABELS: Record<ProjectUpstreamFundFactType, string> = {
  owner_payment_to_affiliate: "业主向施工企业付款",
  affiliate_remittance_to_company: "施工企业向我方拨款",
  owner_payment_to_company: "业主向我方总包公司直接付款",
  affiliate_deduction: "施工企业扣款",
  unreconciled_receipt_difference: "待核对到账差额"
};

export type RemittanceLineage = {
  companyEntityId: string | undefined;
  affiliateCompanyContractId: string | undefined;
  affiliateSettlementFactId: string | undefined;
  invoiceRecordId: string | undefined;
};

export async function lockUpstreamRemittanceBankEvent(
  tx: Prisma.TransactionClient,
  fact: Pick<import("@prisma/client").ProjectUpstreamFundFact, "projectId" | "bankObservationReference" |
    "companyEntityId" | "amountCents" | "occurredAt" | "effectDirection">
) {
  await acquireFileBusinessBindingTransactionLock(tx);
  return requireContractBankEvent(tx, {
    projectId: fact.projectId,
    reference: fact.bankObservationReference ?? undefined,
    companyId: fact.companyEntityId!,
    amountCents: fact.amountCents,
    occurredAt: fact.occurredAt,
    direction: fact.effectDirection === "decrease" ? "outflow" : "inflow"
  });
}

export async function validateRemittanceLineage(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    companyEntityId: string;
    affiliateCompanyContractId: string;
    affiliateSettlementFactId?: string;
    invoiceRecordId?: string;
    counterpartyName: string;
    affiliate: {
      assignmentId: string;
      businessPartyVersionId: string;
      name: string;
    };
  }
): Promise<{
  payableAmountCents: bigint | null;
  settlementLedgerId: string | null;
}> {
  const settlementReference = input.affiliateSettlementFactId
    ? await locateUpwardRemittanceSettlement(
        tx,
        input.projectId,
        input.affiliateSettlementFactId
      )
    : null;
  if (input.affiliateSettlementFactId) {
    if (!settlementReference) {
      throw new BadRequestException("施工企业向我方公司拨款必须关联已确认且有效的施工企业结算");
    }
    await lockUpwardRemittanceSettlement(
      tx,
      input.projectId,
      settlementReference,
      lockSettlementLedger
    );
  }

  const [companyContract, invoice] = await Promise.all([
    resolveUpwardRemittanceContract(
      tx,
      input.projectId,
      input.affiliateCompanyContractId
    ),
    input.invoiceRecordId
      ? tx.invoiceRecord.findFirst({
          where: {
            id: input.invoiceRecordId,
            projectId: input.projectId,
            status: "active",
            invalidatedAt: null
          },
          select: {
            sellerName: true,
            buyerName: true
          }
        })
      : Promise.resolve(null)
  ]);

  if (
    !companyContract ||
    companyContract.companyEntityId !== input.companyEntityId ||
    companyContract.affiliateAssignmentId !== input.affiliate.assignmentId ||
    companyContract.affiliateBusinessPartyVersionId !==
      input.affiliate.businessPartyVersionId ||
    companyContract.companyEntityNameSnapshot !== input.counterpartyName
  ) {
    throw new BadRequestException("施工企业向我方公司拨款的我方合同链路不匹配");
  }

  let payableAmountCents: bigint | null = null;
  let settlementLedgerId: string | null = null;
  if (settlementReference) {
    let netAmountCents = 0n;
    if (settlementReference.source === "affiliate_settlement_fact") {
      const [settlementFact, ledgerFacts] = await Promise.all([
        tx.projectAffiliateSettlementFact.findFirst({
          where: {
            id: input.affiliateSettlementFactId,
            projectId: input.projectId,
            status: "confirmed"
          },
          select: {
            id: true,
            ledgerId: true,
            counterpartyName: true,
            affiliateCompanyContractId: true,
            affiliateAssignmentId: true,
            affiliateBusinessPartyVersionId: true
          }
        }),
        tx.projectAffiliateSettlementFact.findMany({
          where: {
            projectId: input.projectId,
            ledgerId: settlementReference.ledgerId,
            status: "confirmed"
          },
          select: { effectDirection: true, amountCents: true }
        })
      ]);
      netAmountCents = ledgerFacts.reduce(
        (total, ledgerFact) => total + affiliateSettlementFactSignedAmount(ledgerFact),
        0n
      );
      if (
        !settlementFact ||
        companyContract.source !== "affiliate_company_contract" ||
        settlementFact.affiliateCompanyContractId !== input.affiliateCompanyContractId ||
        settlementFact.affiliateAssignmentId !== input.affiliate.assignmentId ||
        settlementFact.affiliateBusinessPartyVersionId !==
          input.affiliate.businessPartyVersionId ||
        settlementFact.counterpartyName !== input.counterpartyName ||
        netAmountCents <= 0n
      ) {
        throw new BadRequestException("施工企业向我方公司拨款必须关联已确认且有效的施工企业结算");
      }
    } else if (settlementReference.source === "contract_settlement") {
      const settlement =
        typeof tx.settlement?.findFirst === "function"
          ? await tx.settlement.findFirst({
              where: {
                id: settlementReference.id,
                projectId: input.projectId,
                status: { in: ["effective", "partially_paid", "paid"] }
              },
              select: {
                id: true,
                contractId: true,
                status: true,
                amountCents: true
              }
            })
          : null;
      netAmountCents = settlement
        ? dbMoneyToBigInt(settlement.amountCents, "施工企业结算金额")
        : 0n;
      if (
        !settlement ||
        companyContract.source !== "contract" ||
        settlement.contractId !== input.affiliateCompanyContractId ||
        netAmountCents <= 0n
      ) {
        throw new BadRequestException("施工企业向我方公司拨款必须关联已确认且有效的施工企业结算");
      }
    } else {
      const signed = await readSignedContractSettlementByIdSafely(
        tx,
        input.projectId,
        settlementReference.id
      );
      const parsedCents = signed
        ? signedContractSettlementAmountYuanToCents(signed.amountYuan)
        : null;
      netAmountCents = parsedCents ?? 0n;
      if (
        !signed ||
        signed.contractId !== input.affiliateCompanyContractId ||
        (signed.contractKind === "downstream" && companyContract.source !== "contract") ||
        netAmountCents <= 0n
      ) {
        throw new BadRequestException("施工企业向我方公司拨款必须关联已确认且有效的施工企业结算");
      }
    }
    payableAmountCents = netAmountCents;
    settlementLedgerId = settlementReference.ledgerId;
  }

  if (
    input.invoiceRecordId &&
    (!invoice ||
      invoice.sellerName !== companyContract.companyEntityNameSnapshot ||
      invoice.buyerName !== input.affiliate.name)
  ) {
    throw new BadRequestException("施工企业向我方公司拨款必须关联我方开具给施工企业的有效发票");
  }
  return {
    payableAmountCents,
    settlementLedgerId
  };
}

export function parseUpstreamFundDate(value: unknown, cashDate = false): Date {
  if (cashDate) {
    try { return requiredPastChinaDate(value as string, "上游资金发生日期"); }
    catch (error) { throw new BadRequestException(error instanceof Error ? error.message : "上游资金发生日期格式不正确，请核对实际日期"); }
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new BadRequestException("请填写上游资金发生日期");
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException("上游资金发生日期不正确，请重新选择");
  }
  return parsed;
}

export function normalizeUpstreamFundFactType(value: unknown): ProjectUpstreamFundFactType {
  if (
    typeof value !== "string" ||
    !(PROJECT_UPSTREAM_FUND_FACT_TYPES as readonly string[]).includes(value)
  ) {
    throw new BadRequestException("上游资金事实类型不正确");
  }
  return value as ProjectUpstreamFundFactType;
}

export function normalizeUpstreamFundBasisType(value: unknown): ProjectUpstreamFundBasisType {
  if (
    typeof value !== "string" ||
    !(PROJECT_UPSTREAM_FUND_BASIS_TYPES as readonly string[]).includes(value)
  ) {
    throw new BadRequestException("上游资金依据类型不正确");
  }
  return value as ProjectUpstreamFundBasisType;
}

export function normalizeUpstreamFundEntryKind(value: unknown): ProjectUpstreamFundEntryKind {
  if (
    typeof value !== "string" ||
    !(PROJECT_UPSTREAM_FUND_ENTRY_KINDS as readonly string[]).includes(value)
  ) {
    throw new BadRequestException("上游资金追加类型不正确");
  }
  return value as ProjectUpstreamFundEntryKind;
}

export function normalizeDeductionCategory(
  factType: ProjectUpstreamFundFactType,
  value: unknown
): ProjectAffiliateDeductionCategory | null {
  if (factType !== "affiliate_deduction") {
    if (value !== undefined && value !== null && value !== "") {
      throw new BadRequestException("非施工企业扣款事实不能填写扣款类型");
    }
    return null;
  }
  if (
    typeof value !== "string" ||
    !(PROJECT_AFFILIATE_DEDUCTION_CATEGORIES as readonly string[]).includes(value)
  ) {
    throw new BadRequestException("请选择施工企业扣款类型");
  }
  return value as ProjectAffiliateDeductionCategory;
}

export function normalizeUpstreamFundEffectDirection(
  entryKind: ProjectUpstreamFundEntryKind,
  value: unknown
): "increase" | "decrease" {
  if (entryKind === "original" || entryKind === "reclassification") {
    if (value !== undefined && value !== "increase") {
      throw new BadRequestException("原始或重分类事实只能追加正向金额");
    }
    return "increase";
  }
  if (value !== "increase" && value !== "decrease") {
    throw new BadRequestException("更正或反向必须明确增加或减少方向");
  }
  if (entryKind === "reversal" && value !== "decrease") {
    throw new BadRequestException("反向记录只能减少原事实金额");
  }
  return value;
}

export function assertUpstreamFundAdjustment(
  target: {
    factType: string;
    entryKind: string;
    status: string;
    amountCents: bigint;
  },
  existingAdjustments: Array<{
    entryKind: string;
    effectDirection: string;
    amountCents: bigint;
  }>,
  requested: {
    factType: ProjectUpstreamFundFactType;
    entryKind: ProjectUpstreamFundEntryKind;
    effectDirection: "increase" | "decrease";
    amountCents: bigint;
  }
) {
  if (
    target.entryKind !== "original" &&
    !(
      (target.factType === "affiliate_remittance_to_company" ||
        target.factType === "owner_payment_to_company") &&
      target.entryKind === "correction" &&
      requested.entryKind === "reversal"
    )
  ) {
    throw new BadRequestException("更正、反向或重分类必须直接引用原始资金事实");
  }
  if (
    target.status !== "confirmed" &&
    !(
      target.factType === "unreconciled_receipt_difference" &&
      target.status === "pending_reconciliation"
    )
  ) {
    throw new BadRequestException("只能对已确认资金事实或待核对到账差额追加处理");
  }
  if (requested.entryKind === "reclassification") {
    if (
      target.factType !== "unreconciled_receipt_difference" ||
      requested.factType !== "affiliate_deduction" ||
      requested.effectDirection !== "increase"
    ) {
    throw new BadRequestException("只有待核对到账差额可以重分类为施工企业扣款");
    }
    const alreadyClassified = existingAdjustments
      .filter((adjustment) => adjustment.entryKind === "reclassification")
      .reduce(
        (total, adjustment) =>
          total + dbMoneyToBigInt(adjustment.amountCents, "已登记重分类金额"),
        0n
      );
    if (
      alreadyClassified + requested.amountCents >
      dbMoneyToBigInt(target.amountCents, "待核对到账差额")
    ) {
      throw new BadRequestException("重分类金额不能超过原待核对到账差额");
    }
    return;
  }
  if (target.factType !== requested.factType) {
    throw new BadRequestException("更正或反向记录必须与原资金事实类型一致");
  }
  if (
    requested.entryKind === "reversal" &&
    requested.amountCents !== dbMoneyToBigInt(target.amountCents, "原资金事实金额")
  ) {
    throw new BadRequestException("反向记录必须精确冲销被引用资金事实的金额");
  }
  if (
    existingAdjustments.some((adjustment) => adjustment.entryKind === "reversal")
  ) {
    throw new BadRequestException("原资金事实已经反向，不能继续追加更正");
  }
  if (requested.entryKind === "reversal" && existingAdjustments.length > 0) {
    throw new BadRequestException("已有更正的资金事实不能直接反向，请追加差额更正");
  }
  if (requested.effectDirection === "decrease") {
    const remainingAmount = existingAdjustments.reduce(
      (total, adjustment) =>
        total +
        (adjustment.effectDirection === "decrease"
          ? -dbMoneyToBigInt(adjustment.amountCents, "已有减少更正金额")
          : dbMoneyToBigInt(adjustment.amountCents, "已有增加更正金额")),
      dbMoneyToBigInt(target.amountCents, "原资金事实金额")
    );
    if (requested.amountCents > remainingAmount) {
      throw new BadRequestException("累计减少金额不能超过原资金事实的当前净额");
    }
  }
}

export function upstreamFundRequestFingerprint(value: Record<string, unknown>) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function upstreamFundFactSignedAmount(fact: {
  effectDirection: string;
  amountCents: bigint;
}) {
  const amountCents = dbMoneyToBigInt(fact.amountCents, "上游资金事实金额");
  return fact.effectDirection === "decrease" ? -amountCents : amountCents;
}

function affiliateSettlementFactSignedAmount(fact: {
  effectDirection: string;
  amountCents: bigint;
}) {
  const amountCents = dbMoneyToBigInt(fact.amountCents, "施工企业结算金额");
  return fact.effectDirection === "decrease" ? -amountCents : amountCents;
}

export function toUpstreamFundFactReadModel(
  fact: {
    id: string;
    projectId: string;
    factType: string;
    entryKind: string;
    adjustsFactId: string | null;
    effectDirection: string;
    occurredAt: Date;
    amountCents: bigint;
    counterpartyName: string;
    basisType: string;
    deductionCategory: string | null;
    upstreamSettlementId: string | null;
    companyEntityId?: string | null;
    affiliateCompanyContractId?: string | null;
    affiliateSettlementFactId?: string | null;
    invoiceRecordId?: string | null;
    affiliateAssignmentId: string;
    affiliateBusinessPartyVersionId: string;
    affiliateNameSnapshot: string;
    description: string | null;
    evidenceFileId: string | null;
    evidenceReference?: string | null;
    fundOpeningTreatment?: string | null;
    fundAnchorAsOfDate?: string | null;
    fundAccountId?: string | null;
    fundRegistrationId?: string | null;
    fundSourceBatchId?: string | null;
    fundBalanceSkippedReason?: string | null;
    documentVersion: number;
    fileContentSha256Snapshot: string | null;
    idempotencyKey: string;
    recordedByUserId: string;
    recordedByRoleKey: string;
    status: string;
    confirmedByUserId: string | null;
    confirmedAt: Date | null;
    confirmationActionId: string | null;
    confirmationSignatureVersionId: string | null;
    confirmationSignatureFileId: string | null;
    confirmationSignatureSha256: string | null;
    createdAt: Date;
  },
  derived?: {
    payableAmountCents: bigint | null;
    actualPaymentAmountCents?: bigint | null;
  }
) {
  const signedAmountCents = upstreamFundFactSignedAmount(fact);
  const cashEffectCents =
    fact.status === "confirmed" &&
    (fact.factType === "affiliate_remittance_to_company" ||
      fact.factType === "owner_payment_to_company")
      ? signedAmountCents
      : 0n;
  const payableAmountCents = derived?.payableAmountCents ?? null;
  const actualPaymentAmountCents =
    payableAmountCents === null
      ? null
      : derived?.actualPaymentAmountCents ??
        (fact.status === "confirmed" ? signedAmountCents : 0n);
  const companyUnpaidAmountCents =
    payableAmountCents === null || actualPaymentAmountCents === null
      ? null
      : payableAmountCents - actualPaymentAmountCents;
  const companyDifferenceAmountCents =
    payableAmountCents === null || actualPaymentAmountCents === null
      ? null
      : actualPaymentAmountCents - payableAmountCents;
  return {
    id: fact.id,
    projectId: fact.projectId,
    factType: fact.factType,
    factTypeLabel:
      UPSTREAM_FUND_FACT_LABELS[fact.factType as ProjectUpstreamFundFactType] ??
      fact.factType,
    entryKind: fact.entryKind,
    adjustsFactId: fact.adjustsFactId,
    effectDirection: fact.effectDirection,
    occurredAt: fact.occurredAt.toISOString(),
    amountCents: moneyCentsToApi(fact.amountCents),
    signedAmountCents: moneyCentsToApi(signedAmountCents),
    cashEffectCents: moneyCentsToApi(cashEffectCents),
    counterpartyName: fact.counterpartyName,
    basisType: fact.basisType,
    deductionCategory: fact.deductionCategory,
    upstreamSettlementId: fact.upstreamSettlementId,
    companyEntityId: fact.companyEntityId ?? null,
    affiliateCompanyContractId: fact.affiliateCompanyContractId ?? null,
    affiliateSettlementFactId: fact.affiliateSettlementFactId ?? null,
    invoiceRecordId: fact.invoiceRecordId ?? null,
    payableAmountCents:
      payableAmountCents === null ? null : moneyCentsToApi(payableAmountCents),
    actualPaymentAmountCents:
      actualPaymentAmountCents === null
        ? null
        : moneyCentsToApi(actualPaymentAmountCents),
    companyUnpaidAmountCents:
      companyUnpaidAmountCents === null
        ? null
        : moneyCentsToApi(companyUnpaidAmountCents),
    companyDifferenceAmountCents:
      companyDifferenceAmountCents === null
        ? null
        : moneyCentsToApi(companyDifferenceAmountCents),
    affiliateAssignmentId: fact.affiliateAssignmentId,
    affiliateBusinessPartyVersionId: fact.affiliateBusinessPartyVersionId,
    affiliateNameSnapshot: fact.affiliateNameSnapshot,
    description: fact.description,
    evidenceFileId: fact.evidenceFileId,
    evidenceReference: fact.evidenceReference ?? null,
    fundOpeningTreatment: fact.fundOpeningTreatment ?? null,
    fundAnchorAsOfDate: fact.fundAnchorAsOfDate ?? null,
    fundAccountId: fact.fundAccountId ?? null,
    fundRegistrationId: fact.fundRegistrationId ?? null,
    fundSourceBatchId: fact.fundSourceBatchId ?? null,
    fundBalanceSkippedReason: fact.fundBalanceSkippedReason ?? null,
    documentVersion: fact.documentVersion,
    fileContentSha256Snapshot: fact.fileContentSha256Snapshot,
    recordedByUserId: fact.recordedByUserId,
    recordedByRoleKey: fact.recordedByRoleKey,
    status: fact.status,
    confirmedByUserId: fact.confirmedByUserId,
    confirmedAt: fact.confirmedAt?.toISOString() ?? null,
    confirmationActionId: fact.confirmationActionId,
    confirmationSignatureVersionId: fact.confirmationSignatureVersionId,
    confirmationSignatureFileId: fact.confirmationSignatureFileId,
    confirmationSignatureSha256: fact.confirmationSignatureSha256,
    createdAt: fact.createdAt.toISOString()
  };
}

export async function upstreamSettlementCoverage(
  client: Prisma.TransactionClient | PrismaService,
  projectId: string,
  fact: {
    factType: string;
    affiliateSettlementFactId: string | null;
  }
) {
  if (
    fact.factType !== "affiliate_remittance_to_company" ||
    !fact.affiliateSettlementFactId
  ) {
    return null;
  }
  const settlement = await locateUpwardRemittanceSettlement(
    client,
    projectId,
    fact.affiliateSettlementFactId
  );
  if (!settlement) return null;
  return settlementCoverageToApi(
    await measureSettlementEffectiveAmountCoverage(
      client as Prisma.TransactionClient,
      projectId,
      settlement.ledgerId
    )
  );
}

export async function getUpstreamFundFactConfirmationCapability(
  deps: Pick<ProjectDependencies, "prisma">,
  projectId: string,
  factId: string,
  actorUserId: string
) {
  const fact = await deps.prisma.projectUpstreamFundFact.findFirst({
    where: { id: factId, projectId },
    select: { id: true, factType: true, entryKind: true, basisType: true, status: true }
  });
  if (!fact) throw new NotFoundException("上游资金事实不存在");
  if (
    fact.factType === "unreconciled_receipt_difference" ||
    (fact.entryKind !== "original" && fact.entryKind !== "reclassification") ||
    fact.status !== "pending_confirm"
  ) {
    return { projectId, fundFactId: fact.id, availableActions: [] };
  }
  const roleKeys = await loadActorRoleKeys(
    deps.prisma,
    actorUserId,
    projectId
  );
  const canConfirm =
    fact.factType === "affiliate_remittance_to_company" ||
    fact.factType === "owner_payment_to_company"
      ? roleKeys.includes("finance_director")
      : fact.basisType === "oral"
        ? roleKeys.includes("finance_director")
        : roleKeys.includes("finance_accountant") || roleKeys.includes("finance_director");
  return {
    projectId,
    fundFactId: fact.id,
    availableActions: canConfirm ? ["confirm_upstream_fund_fact"] : []
  };
}
