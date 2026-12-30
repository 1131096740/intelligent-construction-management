import { isHistoricalUpwardDraft, requireHistoricalUpwardAuthority } from "./historical-upward-authority";
import { BadRequestException } from "@nestjs/common";
import { isSettlementRequiredContract } from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";

import {
  frozenAffiliateFromJson,
  occurredBeforeEffectiveDate,
  readAffiliateSnapshot,
  readOperatingLedgerEffectiveDate,
  requiredJsonDate,
  requiredJsonMoney,
  requiredJsonRecord,
  requiredJsonText,
  sourceJson
} from "../operating-ledger/formal-operating-source.helpers";
import type {
  AppendOperatingFactInput,
  OperatingSubjectReference
} from "../operating-ledger/operating-ledger.service";
import type {
  OperatingSourceAdapter,
  OperatingSourceFactInput,
  OperatingSourceLocator,
  OperatingSourceSnapshot
} from "../operating-ledger/operating-source-adapter";
import {
  buildOperatingCorrectionInput,
  parseContractTakeoverOperatingCorrectionSnapshot,
  readContractTakeoverCorrectionSnapshot,
  readContractTakeoverCorrectionSnapshots
} from "./contract-takeover-operating-correction";

export const CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE =
  "contract_takeover_historical_payment";

export const SIMPLE_TAKEOVER_OPENING_PAID_ID_PREFIX = "simple-opening-paid:";

export const SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE = "simple_opening_paid";

export const SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_ID_PREFIX =
  "simple-opening-paid-correction:";

export function simpleTakeoverOpeningPaidSourceBusinessId(takeoverId: string): string {
  return `${SIMPLE_TAKEOVER_OPENING_PAID_ID_PREFIX}${takeoverId}`;
}

export function simpleTakeoverOpeningPaidCorrectionSourceBusinessId(
  correctionId: string
): string {
  return `${SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_ID_PREFIX}${correctionId}`;
}

const SIMPLE_TAKEOVER_SETTLEMENT_TYPE_KEYS = new Set([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_settlement"
]);

type SimpleOpeningPaidMode =
  | "settlement_payable_offset"
  | "advance_opening_paid"
  | "generic_historical_cost"
  | "upward_receivable_offset";

export class ContractTakeoverHistoricalPaymentOperatingSourceAdapter
  implements OperatingSourceAdapter
{
  readonly sourceType = CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE;

  async readProjectSnapshots(
    tx: Parameters<OperatingSourceAdapter["readProjectSnapshots"]>[0],
    projectId: string
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const takeovers = await tx.contractTakeover.findMany({
      where: {
        projectId,
        takeoverStatus: "confirmed",
        activatedAt: { not: null }
      },
      select: {
        id: true,
        projectId: true,
        takeoverBatchId: true,
        contractId: true,
        contractVersionId: true,
        paymentTermsVersionId: true,
        takeoverLevel: true,
        activatedAt: true,
        activatedByUserId: true,
        confirmedByUserId: true,
        historicalInitialSettlementId: true,
        historicalSettledCents: true,
        historicalPaidCents: true,
        historicalAdvancePaidCents: true,
        historicalBalanceConfirmedAt: true
      }
    });
    if (!takeovers.length) return [];
    const rows = await tx.contractTakeoverHistoricalPayment.findMany({
      where: {
        takeoverId: { in: takeovers.map((takeover) => takeover.id) },
        status: "activated"
      },
      orderBy: [{ paidAt: "asc" }, { id: "asc" }]
    });
    const snapshots = await Promise.all(rows.map((row) => this.snapshot(tx, row)));
    const originalSnapshots = snapshots.filter(
      (snapshot): snapshot is OperatingSourceSnapshot => snapshot !== null
    );
    const detailedPaymentTakeoverIds = new Set(rows.map((row) => row.takeoverId));
    const simpleSnapshots = (
      await Promise.all(
        takeovers
          .filter((takeover) => !detailedPaymentTakeoverIds.has(takeover.id))
          .map((takeover) => this.simpleOpeningPaidSnapshot(tx, takeover))
      )
    ).filter((snapshot): snapshot is OperatingSourceSnapshot => snapshot !== null);
    const correctionSnapshots = await readContractTakeoverCorrectionSnapshots(
      tx,
      projectId,
      this.sourceType,
      ["historical_payment", "historical_advance", "abnormal_overpay"],
      resolveHistoricalPaymentSourceBusinessId
    );
    const simpleCorrectionSnapshots =
      await this.readSimpleOpeningPaidCorrectionSnapshots(tx, projectId);
    return [
      ...originalSnapshots,
      ...simpleSnapshots,
      ...correctionSnapshots,
      ...simpleCorrectionSnapshots
    ];
  }

  async readSourceSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    locator: OperatingSourceLocator
  ): Promise<OperatingSourceSnapshot | null> {
    if (
      locator.sourceBusinessId.startsWith(
        SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_ID_PREFIX
      )
    ) {
      const correctionId = locator.sourceBusinessId.slice(
        SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_ID_PREFIX.length
      );
      if (!correctionId) return null;
      return this.readSimpleOpeningPaidCorrectionSnapshot(
        tx,
        locator.projectId,
        correctionId
      );
    }
    if (locator.sourceBusinessId.startsWith(SIMPLE_TAKEOVER_OPENING_PAID_ID_PREFIX)) {
      const takeoverId = locator.sourceBusinessId.slice(SIMPLE_TAKEOVER_OPENING_PAID_ID_PREFIX.length);
      if (!takeoverId) return null;
      const takeover = await tx.contractTakeover.findFirst({
        where: {
          id: takeoverId,
          projectId: locator.projectId,
          takeoverStatus: "confirmed",
          activatedAt: { not: null }
        },
        select: {
          id: true,
          projectId: true,
          takeoverBatchId: true,
          contractId: true,
          contractVersionId: true,
          paymentTermsVersionId: true,
          takeoverLevel: true,
          activatedAt: true,
          activatedByUserId: true,
          confirmedByUserId: true,
          historicalInitialSettlementId: true,
          historicalSettledCents: true,
          historicalPaidCents: true,
          historicalAdvancePaidCents: true,
          historicalBalanceConfirmedAt: true
        }
      });
      if (!takeover) return null;
      if (typeof tx.contractTakeoverHistoricalPayment?.findFirst === "function") {
        const detailed = await tx.contractTakeoverHistoricalPayment.findFirst({
          where: { takeoverId: takeover.id, status: "activated" },
          select: { id: true }
        });
        if (detailed) return null;
      }
      return this.simpleOpeningPaidSnapshot(tx, takeover);
    }
    const row = await tx.contractTakeoverHistoricalPayment.findUnique({
      where: { id: locator.sourceBusinessId }
    });
    if (row && row.status === "activated") {
      return this.snapshot(tx, row, locator.projectId);
    }
    return readContractTakeoverCorrectionSnapshot(
      tx,
      locator,
      ["historical_payment", "historical_advance", "abnormal_overpay"],
      resolveHistoricalPaymentSourceBusinessId
    );
  }

  toOperatingFactInput(
    snapshot: OperatingSourceSnapshot
  ): OperatingSourceFactInput {
    const correction = parseContractTakeoverOperatingCorrectionSnapshot(
      snapshot.sourceSnapshot
    );
    if (correction) {
      const original = this.toOperatingFactInput(correction.originalSnapshot);
      if (original.entryKind !== "original") {
        throw new BadRequestException("历史更正原经营来源不能是更正事实");
      }
      return {
        entryKind: correction.entryKind,
        input: buildOperatingCorrectionInput(
          original.input,
          correction.originalSnapshot,
          correction.projection,
          correction.entryKind
        )
      };
    }
    const source = requiredJsonRecord(
      snapshot.sourceSnapshot,
      "历史接管实付正式来源"
    );
    if (typeof source.simpleOpeningPaidCorrectionMode === "string") {
      return this.simpleOpeningPaidCorrectionToOperatingFactInput(snapshot, source);
    }
    if (typeof source.simpleOpeningPaidMode === "string") {
      return this.simpleOpeningPaidToOperatingFactInput(snapshot, source);
    }
    const affiliate = frozenAffiliateFromJson(source, "历史接管实付");
    const occurredAt = requiredJsonDate(source, "paidAt", "历史接管实付");
    const confirmedAt = requiredJsonDate(
      source,
      "confirmedAt",
      "历史接管实付"
    );
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "历史接管实付"
    );
    const amountCents = requiredJsonMoney(
      source,
      "amountCents",
      "历史接管实付"
    );
    if (amountCents <= 0n) {
      throw new BadRequestException("历史接管实付金额必须大于 0");
    }

    const approvedPayer = payerSubject(
      requiredJsonText(source, "approvedPayerType", "历史接管实付"),
      requiredJsonText(source, "approvedPayerId", "历史接管实付")
    );
    const actualPayer = payerSubject(
      requiredJsonText(source, "actualPayerType", "历史接管实付"),
      requiredJsonText(source, "actualPayerId", "历史接管实付")
    );
    const sameApprovedPayer = sameSubject(approvedPayer, actualPayer);
    const upward = source.contractRelationship === "upward";
    const payee: OperatingSubjectReference = upward
      ? { kind: "participating_company", id: requiredJsonText(source, "receiptCompanyEntityId", "对上历史实收") }
      : { kind: "downstream_counterparty", id: requiredJsonText(source, "payeeVersionId", "历史接管实付") };
    const allocations = paymentAllocations(source);
    const storedLevel = requiredJsonText(
      source,
      "takeoverLevel",
      "历史接管实付"
    );
    const historicalOpeningPayment = source.contractRelationship === "inside" && source.historicalOpeningPayment === true;
    const evidenceLevel: "A" | "B" | "C" =
      upward || historicalOpeningPayment || storedLevel === "A" ? "A" : storedLevel === "B" ? "B" : "C";
    const impacts: AppendOperatingFactInput["impacts"] = [];
    for (const allocation of allocations) {
      if (allocation.allocationType !== "settlement") continue;
      if (upward) {
        impacts.push({
          idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable:${allocation.sourceId}`,
          sourceImpactKey: `receivable:${allocation.sourceId}`,
          impactKind: "receivable_decrease",
          amountCents: allocation.amountCents,
          direction: "decrease",
          subjectRole: "creditor",
          subject: payee,
          description: "对上历史实收核销期初应收，不重计启用资金",
          impactSnapshot: sourceJson({ relationship: "upward", projectConsolidation: "exclude_internal" })
        });
        continue;
      }
      impacts.push({
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:payable:${allocation.sourceId}`,
        sourceImpactKey: `payable:${allocation.sourceId}`,
        impactKind: "payable_decrease",
        amountCents: allocation.amountCents,
        direction: "decrease",
        subjectRole: "payee",
        subject: payee,
        description: "历史逐笔实付清偿期初结算应付"
      });
      if (!sameApprovedPayer) {
        impacts.push({
          idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:inter_subject_balance:${allocation.sourceId}`,
          sourceImpactKey: `inter_subject_balance:${allocation.sourceId}`,
          impactKind: "inter_subject_balance_increase",
          amountCents: allocation.amountCents,
          direction: "increase",
          subjectRole: "actual_payer",
          subject: actualPayer,
          description: "历史代付清偿原债务并形成主体间往来"
        });
      }
    }

    if (upward && impacts.length === 0) {
      impacts.push({
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:unmatched-receipt`,
        sourceImpactKey: "unmatched_receipt_notice",
        impactKind: "evidence_gap_notice",
        amountCents,
        direction: "notice",
        subjectRole: "payee",
        subject: payee,
        description: "对上历史实收已核实，尚无可核销结算，超收待核对",
        impactSnapshot: sourceJson({ relationship: "upward", unmatchedReceiptCents: amountCents.toString() })
      });
    }
    if (!upward && !historicalOpeningPayment) {
      const fundsImpactKind =
        actualPayer.kind === "construction_enterprise"
          ? "construction_enterprise_funds_decrease"
          : "company_project_funds_decrease";
      impacts.push({
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:funds`,
        sourceImpactKey: fundsImpactKind,
        impactKind: fundsImpactKind,
        amountCents,
        direction: "decrease",
        subjectRole: "actual_payer",
        subject: actualPayer,
        description: "历史逐笔实付减少实际付款主体项目资金"
      });

      const advance = allocations.find(
        (allocation) => allocation.allocationType === "historical_advance"
      );
      if (advance) {
        const advanceImpactKind =
          sameApprovedPayer && actualPayer.kind === "participating_company"
            ? "company_advance_for_project_increase"
            : "inter_subject_balance_increase";
        impacts.push({
          idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:historical_advance`,
          sourceImpactKey: "historical_advance",
          impactKind: advanceImpactKind,
          amountCents: advance.amountCents,
          direction: "increase",
          subjectRole: "actual_payer",
          subject: actualPayer,
          description: "历史实付超出累计结算形成历史预付款余额"
        });
      }
      const abnormalOverpay = allocations.find(
        (allocation) => allocation.allocationType === "abnormal_overpay"
      );
      if (abnormalOverpay) {
        const abnormalImpactKind =
          sameApprovedPayer && actualPayer.kind === "participating_company"
            ? "company_returnable_to_project_increase"
            : "inter_subject_balance_increase";
        impacts.push({
          idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:abnormal_overpay`,
          sourceImpactKey: "abnormal_overpay",
          impactKind: abnormalImpactKind,
          amountCents: abnormalOverpay.amountCents,
          direction: "increase",
          subjectRole: "actual_payer",
          subject: actualPayer,
          description: "历史异常超付形成待返还或主体间往来余额"
        });
      }
    }

    return {
      entryKind: "original",
      input: {
        projectId: snapshot.projectId,
        sourceType: snapshot.sourceType,
        sourceBusinessId: snapshot.sourceBusinessId,
        sourceBusinessCode: snapshot.sourceBusinessCode,
        sourceVersion: snapshot.sourceVersion,
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}`,
        occurredAt,
        confirmedAt,
        confirmedByUserId: requiredJsonText(
          source,
          "confirmedByUserId",
          "历史接管实付"
        ),
        factKind: upward ? "fund_movement" : "downstream_payment",
        operatingLevel: upward ? "participating_company" : sameApprovedPayer ? "project" : "inter_subject",
        evidenceLevel,
        amountCents,
        currencyCode: "CNY",
        direction: upward ? "inflow" : "outflow",
        isBeforeOperatingLedgerEffectiveDate: occurredBeforeEffectiveDate(
          occurredAt,
          effectiveDate
        ),
        affiliateAssignmentId: affiliate.assignmentId,
        affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
        affiliateNameSnapshot: affiliate.name,
        ...(affiliate.creditCode
          ? { affiliateCreditCodeSnapshot: affiliate.creditCode }
          : {}),
        ...(optionalJsonText(source, "takeoverBatchId")
          ? {
              historicalTakeoverBatchId: optionalJsonText(
                source,
                "takeoverBatchId"
              )
            }
          : {}),
        sourceSnapshot: snapshot.sourceSnapshot,
        basisSnapshot: sourceJson({
          authority: upward ? "activated_historical_upward_receipt_with_voucher" : "activated_historical_payment_with_voucher",
          voucherFileIds: requiredJsonTextList(
            source,
            "voucherFileIds",
            "历史接管实付"
          )
        }),
        subjects: {
          debtor: approvedPayer,
          approvedPayer,
          actualPayer,
          payee,
          ...(upward ? { creditor: payee } : {})
        },
        impacts
      }
    };
  }

  private simpleOpeningPaidToOperatingFactInput(
    snapshot: OperatingSourceSnapshot,
    source: Record<string, Prisma.InputJsonValue>
  ): OperatingSourceFactInput {
    const mode = requiredJsonText(
      source,
      "simpleOpeningPaidMode",
      "历史合同期初已付"
    ) as SimpleOpeningPaidMode;
    const affiliate = frozenAffiliateFromJson(source, "历史合同期初已付");
    const occurredAt = requiredJsonDate(source, "paidAt", "历史合同期初已付");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "历史合同期初已付");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "历史合同期初已付"
    );
    const amountCents = requiredJsonMoney(source, "amountCents", "历史合同期初已付");
    if (amountCents <= 0n) {
      throw new BadRequestException("历史合同期初已付金额必须大于 0");
    }
    const confirmedByUserId = requiredJsonText(
      source,
      "confirmedByUserId",
      "历史合同期初已付"
    );
    const approvedPayer = payerSubject(
      requiredJsonText(source, "approvedPayerType", "历史合同期初已付"),
      requiredJsonText(source, "approvedPayerId", "历史合同期初已付")
    );
    const baseCommon = {
      projectId: snapshot.projectId,
      sourceType: snapshot.sourceType,
      sourceBusinessId: snapshot.sourceBusinessId,
      sourceBusinessCode: snapshot.sourceBusinessCode,
      sourceVersion: snapshot.sourceVersion,
      idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}`,
      occurredAt,
      confirmedAt,
      confirmedByUserId,
      evidenceLevel: "A" as const,
      amountCents,
      currencyCode: "CNY" as const,
      isBeforeOperatingLedgerEffectiveDate: occurredBeforeEffectiveDate(
        occurredAt,
        effectiveDate
      ),
      affiliateAssignmentId: affiliate.assignmentId,
      affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
      affiliateNameSnapshot: affiliate.name,
      ...(affiliate.creditCode
        ? { affiliateCreditCodeSnapshot: affiliate.creditCode }
        : {}),
      ...(optionalJsonText(source, "takeoverBatchId")
        ? { historicalTakeoverBatchId: optionalJsonText(source, "takeoverBatchId") }
        : {}),
      sourceSnapshot: snapshot.sourceSnapshot,
      basisSnapshot: sourceJson({
        authority: "simple_takeover_opening_paid_confirmed",
        mode,
        takeoverId: requiredJsonText(source, "takeoverId", "历史合同期初已付"),
        financeConfirmedAt: optionalJsonText(source, "financeConfirmedAt") ?? confirmedAt.toISOString()
      })
    };

    if (mode === "settlement_payable_offset") {
      const settlementId = requiredJsonText(
        source,
        "historicalInitialSettlementId",
        "历史合同期初已付"
      );
      const payee: OperatingSubjectReference = {
        kind: "downstream_counterparty",
        id: requiredJsonText(source, "payeeVersionId", "历史合同期初已付")
      };
      const payableOffsetCents =
        source.normalPaidCents !== undefined && source.normalPaidCents !== null
          ? requiredJsonMoney(source, "normalPaidCents", "历史合同期初正常已付")
          : amountCents;
      if (payableOffsetCents <= 0n || payableOffsetCents > amountCents) {
        throw new BadRequestException("历史合同期初已付正常核销金额不正确");
      }
      return {
        entryKind: "original",
        input: {
          ...baseCommon,
          factKind: "downstream_payment",
          operatingLevel: "project",
          direction: "outflow",
          subjects: {
            debtor: approvedPayer,
            approvedPayer,
            actualPayer: approvedPayer,
            payee
          },
          impacts: [
            {
              idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:payable:${settlementId}`,
              sourceImpactKey: `payable:${settlementId}`,
              impactKind: "payable_decrease",
              amountCents: payableOffsetCents,
              direction: "decrease",
              subjectRole: "payee",
              subject: payee,
              description: "历史合同接管期初已付核销期初应付，不扣减当前项目可用资金"
            }
          ]
        }
      };
    }

    if (mode === "advance_opening_paid") {
      const payee: OperatingSubjectReference = {
        kind: "downstream_counterparty",
        id: requiredJsonText(source, "payeeVersionId", "历史合同期初预付")
      };
      return {
        entryKind: "original",
        input: {
          ...baseCommon,
          factKind: "downstream_payment",
          operatingLevel: "project",
          direction: "outflow",
          subjects: {
            debtor: approvedPayer,
            approvedPayer,
            actualPayer: approvedPayer,
            payee
          },
          impacts: [
            {
              idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:advance_opening_paid`,
              sourceImpactKey: "advance_opening_paid_notice",
              impactKind: "evidence_gap_notice",
              amountCents,
              direction: "notice",
              subjectRole: "payee",
              subject: payee,
              description:
                "历史合同接管超结算期初预付款（无对应期初结算可核销，不扣减当前项目可用资金）",
              impactSnapshot: sourceJson({
                mode: "advance_opening_paid",
                historicalAdvancePaidCents: amountCents.toString()
              })
            }
          ]
        }
      };
    }

    if (mode === "generic_historical_cost") {
      const payee: OperatingSubjectReference = {
        kind: "downstream_counterparty",
        id: requiredJsonText(source, "payeeVersionId", "通用历史合同期初已付")
      };
      return {
        entryKind: "original",
        input: {
          ...baseCommon,
          factKind: "expense",
          operatingLevel: "project",
          direction: "neutral",
          subjects: {
            debtor: approvedPayer,
            costBearingCompany: approvedPayer,
            creditor: payee
          },
          impacts: [
            {
              idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:confirmed_cost`,
              sourceImpactKey: "confirmed_cost",
              impactKind: "confirmed_cost",
              amountCents,
              direction: "increase",
              subjectRole: "debtor",
              subject: approvedPayer,
              costCategoryCode: "other_project_cost",
              description: "通用类历史合同接管期初已付确认历史经营成本，不扣减当前项目可用资金"
            }
          ]
        }
      };
    }

    if (mode === "upward_receivable_offset") {
      const settlementId = requiredJsonText(
        source,
        "historicalInitialSettlementId",
        "对上历史合同期初已收"
      );
      const payee: OperatingSubjectReference = {
        kind: "participating_company",
        id: requiredJsonText(source, "receiptCompanyEntityId", "对上历史合同期初已收")
      };
      return {
        entryKind: "original",
        input: {
          ...baseCommon,
          factKind: "fund_movement",
          operatingLevel: "participating_company",
          direction: "inflow",
          subjects: {
            debtor: approvedPayer,
            approvedPayer,
            actualPayer: approvedPayer,
            payee,
            creditor: payee
          },
          impacts: [
            {
              idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable:${settlementId}`,
              sourceImpactKey: `receivable:${settlementId}`,
              impactKind: "receivable_decrease",
              amountCents,
              direction: "decrease",
              subjectRole: "creditor",
              subject: payee,
              description: "对上历史期初已收核销期初内部应收，不重计当前启用资金",
              impactSnapshot: sourceJson({
                relationship: "upward",
                projectConsolidation: "exclude_internal"
              })
            }
          ]
        }
      };
    }

    throw new BadRequestException("历史合同期初已付入账口径不受支持");
  }

  private simpleOpeningPaidCorrectionToOperatingFactInput(
    snapshot: OperatingSourceSnapshot,
    source: Record<string, Prisma.InputJsonValue>
  ): OperatingSourceFactInput {
    const mode = requiredJsonText(
      source,
      "simpleOpeningPaidCorrectionMode",
      "历史合同期初已付更正"
    ) as SimpleOpeningPaidMode;
    const entryKind =
      source.entryKind === "original" ? ("original" as const) : ("correction" as const);
    const bookingDeltaCents = requiredSignedJsonMoney(
      source,
      "bookingDeltaCents",
      "历史合同期初已付更正差额"
    );
    if (bookingDeltaCents === 0n) {
      throw new BadRequestException("历史合同期初已付更正差额不能为 0");
    }
    const positive = bookingDeltaCents > 0n;
    if (entryKind === "original" && !positive) {
      throw new BadRequestException("首次历史合同期初已付更正入账金额必须大于 0");
    }
    const amountCents = positive ? bookingDeltaCents : -bookingDeltaCents;
    const affiliate = frozenAffiliateFromJson(source, "历史合同期初已付更正");
    const occurredAt = requiredJsonDate(source, "paidAt", "历史合同期初已付更正");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "历史合同期初已付更正");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "历史合同期初已付更正"
    );
    const confirmedByUserId = requiredJsonText(
      source,
      "confirmedByUserId",
      "历史合同期初已付更正"
    );
    const approvedPayer = payerSubject(
      requiredJsonText(source, "approvedPayerType", "历史合同期初已付更正"),
      requiredJsonText(source, "approvedPayerId", "历史合同期初已付更正")
    );
    const adjustsFactId =
      entryKind === "correction"
        ? requiredJsonText(source, "adjustsFactId", "历史合同期初已付更正")
        : undefined;
    const baseCommon = {
      projectId: snapshot.projectId,
      sourceType: snapshot.sourceType,
      sourceBusinessId: snapshot.sourceBusinessId,
      sourceBusinessCode: snapshot.sourceBusinessCode,
      sourceVersion: snapshot.sourceVersion,
      idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}`,
      occurredAt,
      confirmedAt,
      confirmedByUserId,
      evidenceLevel: "A" as const,
      amountCents,
      currencyCode: "CNY" as const,
      isBeforeOperatingLedgerEffectiveDate: occurredBeforeEffectiveDate(
        occurredAt,
        effectiveDate
      ),
      affiliateAssignmentId: affiliate.assignmentId,
      affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
      affiliateNameSnapshot: affiliate.name,
      ...(affiliate.creditCode
        ? { affiliateCreditCodeSnapshot: affiliate.creditCode }
        : {}),
      ...(optionalJsonText(source, "takeoverBatchId")
        ? { historicalTakeoverBatchId: optionalJsonText(source, "takeoverBatchId") }
        : {}),
      sourceSnapshot: snapshot.sourceSnapshot,
      basisSnapshot: sourceJson({
        authority: "simple_takeover_opening_paid_correction_confirmed",
        mode,
        takeoverId: requiredJsonText(source, "takeoverId", "历史合同期初已付更正"),
        correctionId: requiredJsonText(source, "correctionId", "历史合同期初已付更正")
      }),
      ...(adjustsFactId ? { adjustsFactId } : {})
    };

    if (mode === "settlement_payable_offset") {
      const settlementId = requiredJsonText(
        source,
        "historicalInitialSettlementId",
        "历史合同期初已付更正"
      );
      const payee: OperatingSubjectReference = {
        kind: "downstream_counterparty",
        id: requiredJsonText(source, "payeeVersionId", "历史合同期初已付更正")
      };
      const payableDeltaCents =
        source.normalDeltaCents !== undefined && source.normalDeltaCents !== null
          ? requiredSignedJsonMoney(source, "normalDeltaCents", "历史合同期初正常已付更正差额")
          : bookingDeltaCents;
      const payablePositive = payableDeltaCents > 0n;
      const payableAmountCents = payablePositive ? payableDeltaCents : -payableDeltaCents;
      const impacts: AppendOperatingFactInput["impacts"] =
        payableAmountCents > 0n
          ? [
              {
                idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:payable:${settlementId}`,
                sourceImpactKey: `payable:${settlementId}`,
                impactKind: payablePositive ? "payable_decrease" : "payable_increase",
                amountCents: payableAmountCents,
                direction: payablePositive ? "decrease" : "increase",
                subjectRole: "payee",
                subject: payee,
                description: payablePositive
                  ? "历史合同期初已付调增，补充核销期初应付，不扣减当前项目可用资金"
                  : "历史合同期初已付调减，冲回原核销并恢复期初应付，不影响当前项目可用资金"
              }
            ]
          : [
              {
                idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:advance_opening_paid`,
                sourceImpactKey: "advance_opening_paid_notice",
                impactKind: "evidence_gap_notice",
                amountCents,
                direction: "notice",
                subjectRole: "payee",
                subject: payee,
                description: positive
                  ? "历史合同超结算期初预付调增（无期初应付变动，不扣减当前项目可用资金）"
                  : "历史合同超结算期初预付调减（无期初应付变动，不影响当前项目可用资金）",
                impactSnapshot: sourceJson({
                  mode: "advance_opening_paid",
                  advanceDeltaCents: bookingDeltaCents.toString()
                })
              }
            ];
      return {
        entryKind,
        input: {
          ...baseCommon,
          factKind: "downstream_payment",
          operatingLevel: "project",
          direction: positive ? "outflow" : "inflow",
          subjects: {
            debtor: approvedPayer,
            approvedPayer,
            actualPayer: approvedPayer,
            payee
          },
          impacts
        }
      };
    }

    if (mode === "advance_opening_paid") {
      const payee: OperatingSubjectReference = {
        kind: "downstream_counterparty",
        id: requiredJsonText(source, "payeeVersionId", "历史合同期初预付更正")
      };
      return {
        entryKind,
        input: {
          ...baseCommon,
          factKind: "downstream_payment",
          operatingLevel: "project",
          direction: positive ? "outflow" : "inflow",
          subjects: {
            debtor: approvedPayer,
            approvedPayer,
            actualPayer: approvedPayer,
            payee
          },
          impacts: [
            {
              idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:advance_opening_paid`,
              sourceImpactKey: "advance_opening_paid_notice",
              impactKind: "evidence_gap_notice",
              amountCents,
              direction: "notice",
              subjectRole: "payee",
              subject: payee,
              description: positive
                ? "历史合同零结算期初预付调增（不扣减当前项目可用资金）"
                : "历史合同零结算期初预付调减（不影响当前项目可用资金）",
              impactSnapshot: sourceJson({
                mode: "advance_opening_paid",
                advanceDeltaCents: bookingDeltaCents.toString()
              })
            }
          ]
        }
      };
    }

    if (mode === "generic_historical_cost") {
      const payee: OperatingSubjectReference = {
        kind: "downstream_counterparty",
        id: requiredJsonText(source, "payeeVersionId", "通用历史合同期初已付更正")
      };
      return {
        entryKind,
        input: {
          ...baseCommon,
          factKind: "expense",
          operatingLevel: "project",
          direction: "neutral",
          subjects: {
            debtor: approvedPayer,
            costBearingCompany: approvedPayer,
            creditor: payee
          },
          impacts: [
            {
              idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:confirmed_cost`,
              sourceImpactKey: "confirmed_cost",
              impactKind: "confirmed_cost",
              amountCents,
              direction: positive ? "increase" : "decrease",
              subjectRole: "debtor",
              subject: approvedPayer,
              costCategoryCode: "other_project_cost",
              description: positive
                ? "通用类历史合同期初已付调增，补计历史经营成本，不扣减当前项目可用资金"
                : "通用类历史合同期初已付调减，冲减历史经营成本，不影响当前项目可用资金"
            }
          ]
        }
      };
    }

    if (mode === "upward_receivable_offset") {
      const settlementId = requiredJsonText(
        source,
        "historicalInitialSettlementId",
        "对上历史合同期初已收更正"
      );
      const payee: OperatingSubjectReference = {
        kind: "participating_company",
        id: requiredJsonText(source, "receiptCompanyEntityId", "对上历史合同期初已收更正")
      };
      return {
        entryKind,
        input: {
          ...baseCommon,
          factKind: "fund_movement",
          operatingLevel: "participating_company",
          direction: positive ? "inflow" : "outflow",
          subjects: {
            debtor: approvedPayer,
            approvedPayer,
            actualPayer: approvedPayer,
            payee,
            creditor: payee
          },
          impacts: [
            {
              idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable:${settlementId}`,
              sourceImpactKey: `receivable:${settlementId}`,
              impactKind: positive ? "receivable_decrease" : "receivable_increase",
              amountCents,
              direction: positive ? "decrease" : "increase",
              subjectRole: "creditor",
              subject: payee,
              description: positive
                ? "对上历史期初已收调增，补充核销期初内部应收，不重计当前启用资金"
                : "对上历史期初已收调减，恢复期初内部应收，不影响当前启用资金",
              impactSnapshot: sourceJson({
                relationship: "upward",
                projectConsolidation: "exclude_internal"
              })
            }
          ]
        }
      };
    }

    throw new BadRequestException("历史合同期初已付更正入账口径不受支持");
  }

  private async simpleOpeningPaidAppliedDeltas(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    takeoverId: string
  ): Promise<{ normalDeltaCents: bigint; advanceDeltaCents: bigint }> {
    const client = (
      tx as unknown as {
        contractTakeoverCorrection?: typeof tx.contractTakeoverCorrection;
      }
    ).contractTakeoverCorrection;
    if (typeof client?.findMany !== "function") {
      return { normalDeltaCents: 0n, advanceDeltaCents: 0n };
    }
    const corrections = await client.findMany({
      where: {
        takeoverId,
        schemaVersion: 1,
        correctionType: SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
        status: "confirmed"
      },
      select: { deltaSnapshot: true }
    });
    let normalDeltaCents = 0n;
    let advanceDeltaCents = 0n;
    for (const row of corrections) {
      const delta = requiredJsonRecord(
        row.deltaSnapshot ?? {},
        "简易历史期初已付更正差额"
      );
      normalDeltaCents += requiredSignedJsonMoney(
        delta,
        "normalDeltaCents",
        "简易历史期初已付更正正常已付差额"
      );
      advanceDeltaCents += requiredSignedJsonMoney(
        delta,
        "advanceDeltaCents",
        "简易历史期初已付更正预付差额"
      );
    }
    return { normalDeltaCents, advanceDeltaCents };
  }

  private async readSimpleOpeningPaidCorrectionSnapshots(
    tx: Parameters<OperatingSourceAdapter["readProjectSnapshots"]>[0],
    projectId: string
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const client = (
      tx as unknown as {
        contractTakeoverCorrection?: typeof tx.contractTakeoverCorrection;
      }
    ).contractTakeoverCorrection;
    if (typeof client?.findMany !== "function") return [];
    const rows = await client.findMany({
      where: {
        projectId,
        schemaVersion: 1,
        correctionType: SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
        status: "confirmed",
        appliedAt: { not: null },
        appliedByUserId: { not: null }
      },
      orderBy: [{ appliedAt: "asc" }, { id: "asc" }]
    });
    const snapshots = await Promise.all(
      rows.map((row) => this.simpleOpeningPaidCorrectionSnapshot(tx, row))
    );
    return snapshots.filter(
      (snapshot): snapshot is OperatingSourceSnapshot => snapshot !== null
    );
  }

  private async readSimpleOpeningPaidCorrectionSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    projectId: string,
    correctionId: string
  ): Promise<OperatingSourceSnapshot | null> {
    const client = (
      tx as unknown as {
        contractTakeoverCorrection?: typeof tx.contractTakeoverCorrection;
      }
    ).contractTakeoverCorrection;
    if (typeof client?.findUnique !== "function") return null;
    const row = await client.findUnique({ where: { id: correctionId } });
    if (
      !row ||
      row.projectId !== projectId ||
      row.schemaVersion !== 1 ||
      row.correctionType !== SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE ||
      row.status !== "confirmed" ||
      !row.appliedAt ||
      !row.appliedByUserId
    ) {
      return null;
    }
    return this.simpleOpeningPaidCorrectionSnapshot(tx, row);
  }

  private async simpleOpeningPaidCorrectionSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    row: {
      id: string;
      projectId: string;
      takeoverId: string;
      deltaSnapshot: Prisma.JsonValue | null;
      applicationIdempotencyKey: string | null;
      appliedByUserId: string | null;
      appliedAt: Date | null;
    }
  ): Promise<OperatingSourceSnapshot | null> {
    if (!row.appliedAt || !row.appliedByUserId) return null;
    const delta = requiredJsonRecord(
      row.deltaSnapshot ?? {},
      "简易历史期初已付更正差额"
    );
    const bookingDeltaCents = requiredSignedJsonMoney(
      delta,
      "bookingDeltaCents",
      "简易历史期初已付更正经营差额"
    );
    if (bookingDeltaCents === 0n) return null;

    const takeover = await tx.contractTakeover.findFirst({
      where: {
        id: row.takeoverId,
        projectId: row.projectId,
        takeoverStatus: "confirmed",
        activatedAt: { not: null }
      },
      select: {
        id: true,
        projectId: true,
        takeoverBatchId: true,
        contractId: true,
        contractVersionId: true,
        paymentTermsVersionId: true,
        takeoverLevel: true,
        activatedAt: true,
        activatedByUserId: true,
        confirmedByUserId: true,
        historicalInitialSettlementId: true,
        historicalSettledCents: true,
        historicalPaidCents: true,
        historicalAdvancePaidCents: true,
        historicalBalanceConfirmedAt: true
      }
    });
    if (!takeover || !takeover.activatedAt) return null;

    const [contract, version, counterparty, effectiveDate, appliedDeltas] =
      await Promise.all([
        tx.contract.findUnique({
          where: { id: takeover.contractId },
          select: { code: true, name: true, counterparty: true, contractTypeKey: true }
        }),
        tx.contractVersion.findUnique({
          where: { id: takeover.contractVersionId },
          select: {
            signingSubjectType: true,
            settlementMode: true,
            draftData: true,
            companyEntityIdSnapshot: true,
            companyEntityVersionId: true,
            companyEntityNameSnapshot: true,
            affiliateAssignmentId: true,
            affiliateBusinessPartyVersionId: true,
            affiliateNameSnapshot: true
          }
        }),
        tx.contractPartySnapshot.findFirst({
          where: {
            contractVersionId: takeover.contractVersionId,
            roleKey: "party_b"
          },
          select: { businessPartyVersionId: true, snapshot: true },
          orderBy: { displayOrder: "asc" }
        }),
        readOperatingLedgerEffectiveDate(tx, takeover.projectId),
        this.simpleOpeningPaidAppliedDeltas(tx, takeover.id)
      ]);
    if (!contract || !version || !isSimpleTakeoverDraft(version.draftData)) {
      return null;
    }

    const upwardDraft = isHistoricalUpwardDraft(version.draftData)
      ? version.draftData
      : null;
    const isUpward = upwardDraft !== null;
    const isSettlementContract =
      version.settlementMode !== undefined && version.settlementMode !== null
        ? isSettlementRequiredContract(contract.contractTypeKey, version.settlementMode)
        : SIMPLE_TAKEOVER_SETTLEMENT_TYPE_KEYS.has(contract.contractTypeKey ?? "");

    let mode: SimpleOpeningPaidMode;
    if (isUpward) {
      if (!isSettlementContract || !takeover.historicalInitialSettlementId) {
        return null;
      }
      mode = "upward_receivable_offset";
    } else if (isSettlementContract) {
      mode = takeover.historicalInitialSettlementId
        ? "settlement_payable_offset"
        : "advance_opening_paid";
    } else {
      mode = "generic_historical_cost";
    }

    const originalNormalCents =
      BigInt(takeover.historicalPaidCents ?? 0n) - appliedDeltas.normalDeltaCents;
    const originalAdvanceCents =
      BigInt(takeover.historicalAdvancePaidCents ?? 0n) -
      appliedDeltas.advanceDeltaCents;
    const originalBookingCents =
      mode === "generic_historical_cost" ||
      mode === "settlement_payable_offset" ||
      mode === "advance_opening_paid"
        ? originalNormalCents + originalAdvanceCents
        : originalNormalCents;
    const normalDeltaCents =
      delta.normalDeltaCents !== undefined && delta.normalDeltaCents !== null
        ? requiredSignedJsonMoney(delta, "normalDeltaCents", "简易历史期初正常已付更正差额")
        : bookingDeltaCents;

    let entryKind: "original" | "correction" = "correction";
    let rootSourceBusinessId: string | null = null;
    if (originalBookingCents > 0n) {
      rootSourceBusinessId = simpleTakeoverOpeningPaidSourceBusinessId(takeover.id);
    } else {
      const priorCorrections = await tx.contractTakeoverCorrection.findMany({
        where: {
          takeoverId: takeover.id,
          schemaVersion: 1,
          correctionType: SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
          status: "confirmed",
          appliedAt: { not: null },
          appliedByUserId: { not: null }
        },
        select: { id: true, deltaSnapshot: true },
        orderBy: [{ appliedAt: "asc" }, { id: "asc" }]
      });
      const firstBookingCorrection = priorCorrections.find((item) => {
        const itemDelta = requiredJsonRecord(
          item.deltaSnapshot ?? {},
          "简易历史期初已付更正差额"
        );
        return (
          requiredSignedJsonMoney(
            itemDelta,
            "bookingDeltaCents",
            "简易历史期初已付更正经营差额"
          ) !== 0n
        );
      });
      if (!firstBookingCorrection || firstBookingCorrection.id === row.id) {
        entryKind = "original";
      } else {
        rootSourceBusinessId = simpleTakeoverOpeningPaidCorrectionSourceBusinessId(
          firstBookingCorrection.id
        );
      }
    }

    let adjustsFactId: string | null = null;
    if (entryKind === "correction" && rootSourceBusinessId) {
      const rootFact = await tx.operatingFact.findUnique({
        where: {
          sourceType_sourceBusinessId: {
            sourceType: this.sourceType,
            sourceBusinessId: rootSourceBusinessId
          }
        },
        select: { id: true, projectId: true, entryKind: true }
      });
      if (
        !rootFact ||
        rootFact.projectId !== takeover.projectId ||
        rootFact.entryKind !== "original"
      ) {
        throw new BadRequestException("历史期初已付更正对应的原经营事实不存在");
      }
      adjustsFactId = rootFact.id;
    }

    const upwardAuthority = upwardDraft
      ? requireHistoricalUpwardAuthority(upwardDraft)
      : null;
    if (!isUpward && !counterparty?.businessPartyVersionId) {
      throw new BadRequestException("历史接管期初已付更正缺少下游相对方主数据快照");
    }

    const occurredAt = takeover.activatedAt;
    const affiliate = await readAffiliateSnapshot(tx, {
      projectId: takeover.projectId,
      occurredAt,
      assignmentId: upwardAuthority?.affiliate.assignmentId ?? version.affiliateAssignmentId,
      businessPartyVersionId:
        upwardAuthority?.affiliate.businessPartyVersionId ??
        version.affiliateBusinessPartyVersionId
    });
    const approvedPayer = isUpward
      ? {
          type: "affiliate" as const,
          id: affiliate.businessPartyVersionId,
          displayName: affiliate.name
        }
      : approvedPayerIdentity(version);
    const contractRelationship = isUpward
      ? "upward"
      : version.signingSubjectType === "affiliate"
        ? "outside"
        : "inside";
    const businessCodeSuffix =
      mode === "upward_receivable_offset"
        ? "对上历史期初已收"
        : mode === "generic_historical_cost"
          ? "历史期初已付成本"
          : mode === "advance_opening_paid"
            ? "历史期初预付"
            : "历史期初已付";

    return {
      projectId: takeover.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: simpleTakeoverOpeningPaidCorrectionSourceBusinessId(row.id),
      sourceBusinessCode: `${contract.code ?? contract.name}/${businessCodeSuffix}/更正/${row.id.slice(0, 8)}`,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        simpleOpeningPaidCorrectionMode: mode,
        entryKind,
        ...(adjustsFactId ? { adjustsFactId } : {}),
        correctionId: row.id,
        applicationIdempotencyKey: row.applicationIdempotencyKey,
        takeoverId: takeover.id,
        takeoverBatchId: takeover.takeoverBatchId ?? null,
        takeoverLevel: takeover.takeoverLevel ?? "A",
        contractId: takeover.contractId,
        contractVersionId: takeover.contractVersionId,
        contractTypeKey: contract.contractTypeKey,
        signingSubjectType: version.signingSubjectType,
        contractRelationship,
        companyEntityIdSnapshot: version.companyEntityIdSnapshot,
        companyEntityVersionId: version.companyEntityVersionId,
        paymentTermsVersionId: takeover.paymentTermsVersionId ?? null,
        contractCode: contract.code,
        contractName: contract.name,
        counterparty: contract.counterparty,
        bookingDeltaCents: bookingDeltaCents.toString(),
        ...(mode === "settlement_payable_offset" && normalDeltaCents !== bookingDeltaCents
          ? {
              normalDeltaCents: normalDeltaCents.toString(),
              advanceDeltaCents: (bookingDeltaCents - normalDeltaCents).toString()
            }
          : {}),
        paidAt: occurredAt.toISOString(),
        confirmedByUserId: row.appliedByUserId,
        confirmedAt: row.appliedAt.toISOString(),
        approvedPayerType: approvedPayer.type,
        approvedPayerId: approvedPayer.id,
        ...(upwardAuthority
          ? {
              receiptCompanyEntityId: upwardAuthority.companyEntityId,
              receiptCompanyEntityVersionId: upwardAuthority.companyEntityVersionId
            }
          : {
              payeeVersionId: counterparty!.businessPartyVersionId
            }),
        historicalInitialSettlementId: takeover.historicalInitialSettlementId ?? null,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }

  private async simpleOpeningPaidSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    takeover: {
      id: string;
      projectId: string;
      takeoverBatchId?: string | null;
      contractId?: string;
      contractVersionId?: string;
      paymentTermsVersionId?: string;
      takeoverLevel?: string;
      activatedAt?: Date | null;
      activatedByUserId?: string | null;
      confirmedByUserId?: string | null;
      historicalInitialSettlementId?: string | null;
      historicalSettledCents?: bigint;
      historicalPaidCents?: bigint;
      historicalAdvancePaidCents?: bigint;
      historicalBalanceConfirmedAt?: Date | null;
    }
  ): Promise<OperatingSourceSnapshot | null> {
    if (!takeover.activatedAt || !takeover.contractId || !takeover.contractVersionId) {
      return null;
    }
    const appliedDeltas = await this.simpleOpeningPaidAppliedDeltas(tx, takeover.id);
    const normalPaidCents =
      BigInt(takeover.historicalPaidCents ?? 0n) - appliedDeltas.normalDeltaCents;
    const advancePaidCents =
      BigInt(takeover.historicalAdvancePaidCents ?? 0n) -
      appliedDeltas.advanceDeltaCents;
    if (normalPaidCents < 0n || advancePaidCents < 0n) {
      throw new BadRequestException("历史合同期初已付更正累计差额异常");
    }
    const totalPaidCents = normalPaidCents + advancePaidCents;
    if (totalPaidCents <= 0n) {
      return null;
    }
    const confirmedByUserId = takeover.activatedByUserId ?? takeover.confirmedByUserId;
    if (!confirmedByUserId) {
      return null;
    }
    const [contract, version, counterparty, effectiveDate] = await Promise.all([
      tx.contract.findUnique({
        where: { id: takeover.contractId },
        select: { code: true, name: true, counterparty: true, contractTypeKey: true }
      }),
      tx.contractVersion.findUnique({
        where: { id: takeover.contractVersionId },
        select: {
          signingSubjectType: true,
          settlementMode: true,
          draftData: true,
          companyEntityIdSnapshot: true,
          companyEntityVersionId: true,
          companyEntityNameSnapshot: true,
          affiliateAssignmentId: true,
          affiliateBusinessPartyVersionId: true,
          affiliateNameSnapshot: true
        }
      }),
      tx.contractPartySnapshot.findFirst({
        where: {
          contractVersionId: takeover.contractVersionId,
          roleKey: "party_b"
        },
        select: { businessPartyVersionId: true, snapshot: true },
        orderBy: { displayOrder: "asc" }
      }),
      readOperatingLedgerEffectiveDate(tx, takeover.projectId)
    ]);
    if (!contract || !version || !isSimpleTakeoverDraft(version.draftData)) {
      return null;
    }

    const upwardDraft = isHistoricalUpwardDraft(version.draftData)
      ? version.draftData
      : null;
    const isUpward = upwardDraft !== null;
    const isSettlementContract =
      version.settlementMode !== undefined && version.settlementMode !== null
        ? isSettlementRequiredContract(contract.contractTypeKey, version.settlementMode)
        : SIMPLE_TAKEOVER_SETTLEMENT_TYPE_KEYS.has(contract.contractTypeKey ?? "");

    let mode: SimpleOpeningPaidMode;
    let bookingAmountCents: bigint;
    if (isUpward) {
      if (!isSettlementContract || normalPaidCents <= 0n || !takeover.historicalInitialSettlementId) {
        return null;
      }
      mode = "upward_receivable_offset";
      bookingAmountCents = normalPaidCents;
    } else if (isSettlementContract) {
      if (normalPaidCents > 0n && takeover.historicalInitialSettlementId) {
        mode = "settlement_payable_offset";
        bookingAmountCents = totalPaidCents;
      } else if (advancePaidCents > 0n) {
        mode = "advance_opening_paid";
        bookingAmountCents = advancePaidCents;
      } else {
        return null;
      }
    } else {
      mode = "generic_historical_cost";
      bookingAmountCents = totalPaidCents;
    }

    const upwardAuthority = upwardDraft
      ? requireHistoricalUpwardAuthority(upwardDraft)
      : null;
    if (!isUpward && !counterparty?.businessPartyVersionId) {
      throw new BadRequestException("历史接管期初已付缺少下游相对方主数据快照");
    }

    const occurredAt = takeover.activatedAt;
    const affiliate = await readAffiliateSnapshot(tx, {
      projectId: takeover.projectId,
      occurredAt,
      assignmentId: upwardAuthority?.affiliate.assignmentId ?? version.affiliateAssignmentId,
      businessPartyVersionId:
        upwardAuthority?.affiliate.businessPartyVersionId ?? version.affiliateBusinessPartyVersionId
    });
    const approvedPayer = isUpward
      ? { type: "affiliate" as const, id: affiliate.businessPartyVersionId, displayName: affiliate.name }
      : approvedPayerIdentity(version);
    const contractRelationship = isUpward
      ? "upward"
      : version.signingSubjectType === "affiliate"
        ? "outside"
        : "inside";

    const businessCodeSuffix =
      mode === "upward_receivable_offset"
        ? "对上历史期初已收"
        : mode === "generic_historical_cost"
          ? "历史期初已付成本"
          : mode === "advance_opening_paid"
            ? "历史期初预付"
            : "历史期初已付";

    return {
      projectId: takeover.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId(takeover.id),
      sourceBusinessCode: `${contract.code ?? contract.name}/${businessCodeSuffix}`,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        simpleOpeningPaidMode: mode,
        takeoverId: takeover.id,
        takeoverBatchId: takeover.takeoverBatchId ?? null,
        takeoverLevel: takeover.takeoverLevel ?? "A",
        contractId: takeover.contractId,
        contractVersionId: takeover.contractVersionId,
        contractTypeKey: contract.contractTypeKey,
        signingSubjectType: version.signingSubjectType,
        contractRelationship,
        companyEntityIdSnapshot: version.companyEntityIdSnapshot,
        companyEntityVersionId: version.companyEntityVersionId,
        paymentTermsVersionId: takeover.paymentTermsVersionId ?? null,
        contractCode: contract.code,
        contractName: contract.name,
        counterparty: contract.counterparty,
        amountCents: bookingAmountCents.toString(),
        normalPaidCents: normalPaidCents.toString(),
        advancePaidCents: advancePaidCents.toString(),
        totalHistoricalPaidCents: totalPaidCents.toString(),
        historicalAdvancePaidCents: advancePaidCents.toString(),
        paidAt: occurredAt.toISOString(),
        confirmedByUserId,
        confirmedAt: occurredAt.toISOString(),
        financeConfirmedAt: (takeover.historicalBalanceConfirmedAt ?? occurredAt).toISOString(),
        approvedPayerType: approvedPayer.type,
        approvedPayerId: approvedPayer.id,
        ...(upwardAuthority
          ? {
              receiptCompanyEntityId: upwardAuthority.companyEntityId,
              receiptCompanyEntityVersionId: upwardAuthority.companyEntityVersionId
            }
          : {
              payeeVersionId: counterparty!.businessPartyVersionId
            }),
        historicalInitialSettlementId: takeover.historicalInitialSettlementId ?? null,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }

  private async snapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    row: HistoricalPaymentRow,
    projectId?: string
  ): Promise<OperatingSourceSnapshot | null> {
    const takeover = await tx.contractTakeover.findFirst({
      where: {
        id: row.takeoverId,
        ...(projectId ? { projectId } : {}),
        takeoverStatus: "confirmed",
        activatedAt: { not: null }
      },
      select: {
        id: true,
        projectId: true,
        takeoverBatchId: true,
        contractId: true,
        contractVersionId: true,
        paymentTermsVersionId: true,
        takeoverLevel: true,
        activatedAt: true,
        activatedByUserId: true,
        confirmedByUserId: true,
        historicalInitialSettlementId: true
      }
    });
    if (!takeover) {
      return null;
    }
    const [contract, version, counterparty, allocations, vouchers, effectiveDate] =
      await Promise.all([
        tx.contract.findUnique({
          where: { id: takeover.contractId },
          select: { code: true, name: true, counterparty: true }
        }),
        tx.contractVersion.findUnique({
          where: { id: takeover.contractVersionId },
          select: {
            signingSubjectType: true,
            settlementMode: true,
            draftData: true,
            companyEntityIdSnapshot: true,
            companyEntityVersionId: true,
            companyEntityNameSnapshot: true,
            affiliateAssignmentId: true,
            affiliateBusinessPartyVersionId: true,
            affiliateNameSnapshot: true
          }
        }),
        tx.contractPartySnapshot.findFirst({
          where: {
            contractVersionId: takeover.contractVersionId,
            roleKey: "party_b"
          },
          select: { businessPartyVersionId: true, snapshot: true },
          orderBy: { displayOrder: "asc" }
        }),
        tx.contractTakeoverHistoricalPaymentAllocation.findMany({
          where: { historicalPaymentId: row.id },
          select: { allocationType: true, amountCents: true, allocationOrder: true },
          orderBy: { allocationOrder: "asc" }
        }),
        tx.contractTakeoverHistoricalPaymentVoucher.findMany({
          where: { historicalPaymentId: row.id },
          select: { fileId: true },
          orderBy: { displayOrder: "asc" }
        }),
        readOperatingLedgerEffectiveDate(tx, takeover.projectId)
      ]);
    if (
      !contract ||
      !version ||
      !takeover.activatedAt ||
      !(takeover.activatedByUserId ?? takeover.confirmedByUserId)
    ) {
      throw new BadRequestException("历史接管实付缺少合同、主体或激活确认快照");
    }
    const upward = takeover.takeoverLevel === "NONE" && isHistoricalUpwardDraft(version.draftData)
      ? requireHistoricalUpwardAuthority(version.draftData)
      : null;
    if (!upward && !counterparty?.businessPartyVersionId) {
      throw new BadRequestException("历史接管实付缺少合同、主体或激活确认快照");
    }
    const affiliate = await readAffiliateSnapshot(tx, {
      projectId: takeover.projectId,
      occurredAt: row.paidAt,
      assignmentId: upward?.affiliate.assignmentId ?? version.affiliateAssignmentId,
      businessPartyVersionId: upward?.affiliate.businessPartyVersionId ?? version.affiliateBusinessPartyVersionId
    });
    if (!occurredBeforeEffectiveDate(row.paidAt, effectiveDate)) {
      throw new BadRequestException(
        "生效日后的我方付款必须走正式付款流程，不能通过历史接管进入经营账"
      );
    }
    const approvedPayer = upward
      ? { type: "affiliate" as const, id: affiliate.businessPartyVersionId, displayName: affiliate.name }
      : approvedPayerIdentity(version);
    if (upward && (row.payerName?.trim() !== affiliate.name || row.payeeName?.trim() !== upward.companyName)) {
      throw new BadRequestException("对上历史实收的付款方和收款方必须与已核实的施工企业和我方公司一致");
    }
    const actualPayer = upward ? approvedPayer : await actualPayerIdentity(
      tx, takeover.projectId, row.paidAt, row.payerName, approvedPayer
    );
    const draft = version.draftData;
    const authority = draft && typeof draft === "object" && !Array.isArray(draft) &&
      draft.historicalTakeover === true && draft.relationship === "inside" ? draft.historicalSettlementAuthority : null;
    // 已复核的逐笔实付只清偿原期初应付，保留原回单和日期，不再次减少启用资金。
    const historicalOpeningPayment = takeover.takeoverLevel === "NONE" &&
      authority && typeof authority === "object" && !Array.isArray(authority) &&
      authority.status === "verified" && authority.relationship === "inside" &&
      authority.payerKind === "participating_company" && approvedPayer.type === "our_company" &&
      authority.companyEntityId === approvedPayer.id && authority.payerVersionId === version.companyEntityVersionId &&
      actualPayer.type === approvedPayer.type && actualPayer.id === approvedPayer.id &&
      authority.counterpartyKind === "downstream_counterparty" &&
      authority.counterpartyVersionId === counterparty?.businessPartyVersionId && row.payeeName?.trim() === authority.counterparty &&
      vouchers.length > 0 && Boolean(takeover.historicalInitialSettlementId) &&
      allocations.length > 0 && allocations.every((allocation) => allocation.allocationType === "settlement") &&
      allocations.reduce((sum, allocation) => sum + allocation.amountCents, 0n) === row.amountCents;
    return {
      projectId: takeover.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: row.id,
      sourceBusinessCode: `${contract.code ?? contract.name}/历史实付/${row.sequenceNo}`,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        takeoverId: takeover.id,
        takeoverBatchId: takeover.takeoverBatchId,
        takeoverLevel: takeover.takeoverLevel,
        contractId: takeover.contractId,
        contractVersionId: takeover.contractVersionId,
        signingSubjectType: version.signingSubjectType,
        companyEntityIdSnapshot: version.companyEntityIdSnapshot,
        companyEntityVersionId: version.companyEntityVersionId,
        paymentTermsVersionId: takeover.paymentTermsVersionId,
        contractCode: contract.code,
        contractName: contract.name,
        counterparty: contract.counterparty,
        paymentId: row.id,
        rowKey: row.rowKey,
        sequenceNo: row.sequenceNo,
        amountCents: row.amountCents.toString(),
        paidAt: row.paidAt.toISOString(),
        payerName: row.payerName,
        payeeName: row.payeeName,
        bankReference: row.bankReference,
        paymentMethod: row.paymentMethod,
        note: row.note,
        confirmedByUserId: takeover.activatedByUserId ?? takeover.confirmedByUserId,
        confirmedAt: takeover.activatedAt.toISOString(),
        approvedPayerType: approvedPayer.type,
        approvedPayerId: approvedPayer.id,
        actualPayerType: actualPayer.type,
        actualPayerId: actualPayer.id,
        actualPayerEvidence:
          actualPayer.id === approvedPayer.id &&
          actualPayer.type === approvedPayer.type
            ? "payer_name_matches_approved_subject_snapshot"
            : "payer_name_matches_project_subject_snapshot",
        ...(upward ? {
          contractRelationship: "upward",
          receiptCompanyEntityId: upward.companyEntityId,
          receiptCompanyEntityVersionId: upward.companyEntityVersionId,
          unmatchedReceiptCents: allocations
            .filter((allocation) => allocation.allocationType !== "settlement")
            .reduce((sum, allocation) => sum + allocation.amountCents, 0n).toString()
        } : {
          payeeVersionId: counterparty?.businessPartyVersionId,
          ...(historicalOpeningPayment ? { contractRelationship: "inside", historicalOpeningPayment: true } : {})
        }),
        historicalInitialSettlementId: takeover.historicalInitialSettlementId,
        allocationRows: allocations.map((allocation) => ({
          allocationType: allocation.allocationType,
          amountCents: allocation.amountCents.toString(),
          allocationOrder: allocation.allocationOrder,
          sourceId:
            allocation.allocationType === "settlement"
              ? takeover.historicalInitialSettlementId
              : null
        })),
        voucherFileIds: vouchers.map((voucher) => voucher.fileId),
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }
}

interface HistoricalPaymentRow {
  id: string;
  takeoverId: string;
  rowKey: string;
  sequenceNo: number;
  amountCents: bigint;
  paidAt: Date;
  payerName: string | null;
  payeeName: string | null;
  bankReference: string | null;
  paymentMethod: string | null;
  note: string | null;
  status: string;
}

function approvedPayerIdentity(version: {
  signingSubjectType: string;
  companyEntityIdSnapshot: string | null;
  companyEntityVersionId: string | null;
  companyEntityNameSnapshot: string | null;
  affiliateBusinessPartyVersionId: string | null;
  affiliateNameSnapshot: string | null;
}): { type: "affiliate" | "our_company"; id: string; displayName: string } {
  if (version.signingSubjectType === "affiliate") {
    if (!version.affiliateBusinessPartyVersionId || !version.affiliateNameSnapshot?.trim()) {
      throw new BadRequestException("历史接管实付缺少施工企业付款主体快照");
    }
    return {
      type: "affiliate",
      id: version.affiliateBusinessPartyVersionId,
      displayName: version.affiliateNameSnapshot
    };
  }
  const id = version.companyEntityIdSnapshot ?? version.companyEntityVersionId;
  if (
    version.signingSubjectType !== "our_company" ||
    !id ||
    !version.companyEntityNameSnapshot?.trim()
  ) {
    throw new BadRequestException("历史接管实付缺少我方公司付款主体快照");
  }
  return {
    type: "our_company",
    id,
    displayName: version.companyEntityNameSnapshot
  };
}

async function actualPayerIdentity(
  tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
  projectId: string,
  paidAt: Date,
  payerName: string | null,
  approvedPayer: { type: "affiliate" | "our_company"; id: string; displayName: string }
): Promise<{ type: "affiliate" | "our_company"; id: string; displayName: string }> {
  const normalizedName = payerName?.trim();
  if (!normalizedName) {
    throw new BadRequestException(
      "历史接管实付缺少可验证的实际付款主体，不能进入正式经营账"
    );
  }
  const [affiliates, companies] = await Promise.all([
    tx.projectAffiliateAssignment.findMany({
      where: {
        projectId,
        affiliateNameSnapshot: normalizedName,
        effectiveFrom: { lte: paidAt },
        OR: [{ endedAt: null }, { endedAt: { gt: paidAt } }]
      },
      select: {
        businessPartyVersionId: true,
        affiliateNameSnapshot: true
      },
      orderBy: { effectiveFrom: "desc" }
    }),
    tx.projectParticipatingCompany.findMany({
      where: {
        projectId,
        companyNameSnapshot: normalizedName,
        effectiveFrom: { lte: paidAt },
        OR: [{ endedAt: null }, { endedAt: { gt: paidAt } }]
      },
      select: { companyEntityId: true, companyNameSnapshot: true },
      orderBy: { effectiveFrom: "desc" }
    })
  ]);
  const matches = [
    ...affiliates.map((affiliate) => ({
      type: "affiliate" as const,
      id: affiliate.businessPartyVersionId,
      displayName: affiliate.affiliateNameSnapshot
    })),
    ...companies.map((company) => ({
      type: "our_company" as const,
      id: company.companyEntityId,
      displayName: company.companyNameSnapshot
    }))
  ];
  if (matches.length === 0 && normalizedName === approvedPayer.displayName.trim()) {
    return approvedPayer;
  }
  if (matches.length === 1) {
    const match = matches[0];
    if (
      normalizedName !== approvedPayer.displayName.trim() ||
      (match.type === approvedPayer.type && match.id === approvedPayer.id)
    ) {
      return match;
    }
  }
  if (matches.length > 1 || normalizedName === approvedPayer.displayName.trim()) {
    throw new BadRequestException(
      "历史接管实付实际付款主体名称匹配多个冻结主体，不能进入正式经营账"
    );
  }
  throw new BadRequestException(
    "历史接管实付实际付款主体未匹配项目已冻结主体，不能进入正式经营账"
  );
}

async function resolveHistoricalPaymentSourceBusinessId(
  tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
  row: { takeoverId: string; targetHistoricalPaymentId: string | null; correctionScope: string | null }
): Promise<string | null> {
  if (row.targetHistoricalPaymentId) return row.targetHistoricalPaymentId;
  const rows = await tx.$queryRaw<Array<{ historicalPaymentId: string }>>(
    Prisma.sql`
      SELECT allocation."historicalPaymentId"
      FROM "ContractTakeoverHistoricalPaymentAllocation" allocation
      JOIN "ContractTakeoverHistoricalPayment" payment
        ON payment."id" = allocation."historicalPaymentId"
      WHERE payment."takeoverId" = ${row.takeoverId}
        AND payment."status" = 'activated'
        AND allocation."allocationType" = ${row.correctionScope}
      ORDER BY payment."sequenceNo", allocation."allocationOrder"
      LIMIT 2
    `
  );
  if (rows.length > 1) {
    throw new BadRequestException(
      "历史余额更正必须引用唯一的历史实付来源，不能自动选择首笔付款"
    );
  }
  return rows[0]?.historicalPaymentId ?? null;
}

function payerSubject(type: string, id: string): OperatingSubjectReference {
  if (type === "affiliate") return { kind: "construction_enterprise", id };
  if (type === "our_company") return { kind: "participating_company", id };
  throw new BadRequestException("历史接管实付付款主体类型不正确");
}

function paymentAllocations(source: Record<string, Prisma.InputJsonValue>) {
  const value = source.allocationRows;
  if (!Array.isArray(value)) {
    throw new BadRequestException("历史接管实付快照缺少分配明细");
  }
  return value.map((entry) => {
    const allocation = requiredJsonRecord(entry, "历史接管实付分配");
    const allocationType = requiredJsonText(
      allocation,
      "allocationType",
      "历史接管实付分配"
    );
    const amountCents = requiredJsonMoney(
      allocation,
      "amountCents",
      "历史接管实付分配"
    );
    if (amountCents <= 0n) {
      throw new BadRequestException("历史接管实付分配金额必须大于 0");
    }
    const sourceId = optionalJsonText(allocation, "sourceId");
    if (allocationType === "settlement" && !sourceId) {
      throw new BadRequestException("历史接管结算分配缺少期初结算来源");
    }
    return {
      allocationType,
      amountCents,
      sourceId
    };
  });
}

function requiredJsonTextList(
  source: Record<string, Prisma.InputJsonValue>,
  key: string,
  label: string
): string[] {
  const value = source[key];
  if (!Array.isArray(value)) {
    throw new BadRequestException(`${label}快照缺少${key}`);
  }
  if (value.length === 0) {
    throw new BadRequestException(`${label}快照${key}不能为空`);
  }
  return value.map((entry) => {
    if (typeof entry !== "string" || !entry.trim()) {
      throw new BadRequestException(`${label}快照${key}格式不正确`);
    }
    return entry.trim();
  });
}

function optionalJsonText(
  source: Record<string, Prisma.InputJsonValue>,
  key: string
): string | undefined {
  const value = source[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isSimpleTakeoverDraft(draftData: Prisma.JsonValue): boolean {
  if (!draftData || typeof draftData !== "object" || Array.isArray(draftData)) {
    return false;
  }
  const simple = (draftData as Record<string, unknown>).simpleTakeover;
  return Boolean(
    simple &&
    typeof simple === "object" &&
    !Array.isArray(simple) &&
    (simple as Record<string, unknown>).entry === "simple_takeover"
  );
}

function requiredSignedJsonMoney(
  source: Record<string, Prisma.InputJsonValue>,
  key: string,
  label: string
): bigint {
  const value = source[key];
  if (typeof value !== "string" || !/^-?(?:0|[1-9]\d*)$/u.test(value.trim())) {
    throw new BadRequestException(`${label}格式不正确`);
  }
  return BigInt(value.trim());
}

function sameSubject(
  left: OperatingSubjectReference,
  right: OperatingSubjectReference
): boolean {
  return left.kind === right.kind && left.id === right.id;
}
