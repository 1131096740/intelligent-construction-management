import { BadRequestException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  occurredBeforeEffectiveDate,
  frozenAffiliateFromJson,
  readAffiliateSnapshot,
  readOperatingLedgerEffectiveDate,
  requiredJsonDate,
  requiredJsonMoney,
  requiredJsonRecord,
  requiredJsonText,
  sourceJson,
  stableNamedSubjectId
} from "../operating-ledger/formal-operating-source.helpers";
import type {
  OperatingSourceAdapter,
  OperatingSourceFactInput,
  OperatingSourceLocator,
  OperatingSourceSnapshot
} from "../operating-ledger/operating-source-adapter";

export const SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE =
  "spot_procurement_payment_approval";
export const SPOT_PROCUREMENT_PAYMENT_EXECUTION_SOURCE_TYPE =
  "spot_procurement_payment_execution";
export const SPOT_PROCUREMENT_REFUND_SOURCE_TYPE = "spot_procurement_refund";
export const SPOT_PROCUREMENT_INVOICE_RECORD_SOURCE_TYPE =
  "spot_procurement_invoice_record";

interface SpotProjectContractingContext {
  contractingMode: string;
  generalContractorCompanyEntityId: string | null;
}

async function readSpotProjectContractingContext(
  tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
  projectId: string
): Promise<SpotProjectContractingContext> {
  const project =
    typeof tx.project?.findUnique === "function"
      ? await tx.project.findUnique({
          where: { id: projectId },
          select: {
            contractingMode: true,
            generalContractorCompanyEntityId: true
          }
        })
      : null;
  if (
    project?.contractingMode === "self_operated" &&
    !project.generalContractorCompanyEntityId
  ) {
    throw new BadRequestException("自营总包项目缺少总包公司配置，请刷新后重试");
  }
  return {
    contractingMode: project?.contractingMode ?? "external_construction_enterprise",
    generalContractorCompanyEntityId: project?.generalContractorCompanyEntityId ?? null
  };
}

function selfOperatedSnapshotFields(
  projectContext: SpotProjectContractingContext
): Record<string, string> {
  if (projectContext.contractingMode !== "self_operated") {
    return {};
  }
  return {
    contractingMode: "self_operated",
    generalContractorCompanyEntityId: projectContext.generalContractorCompanyEntityId!
  };
}

export interface SpotPaymentVoidRemainingOperatingSnapshotParams {
  payment: {
    id: string;
    projectId: string;
    procurementId: string;
    code: string;
  };
  originalFact: {
    id: string;
    operatingLedgerEffectiveDateSnapshot: Date;
    affiliateAssignmentId: string;
    affiliateBusinessPartyVersionId: string;
    affiliateNameSnapshot: string;
    affiliateCreditCodeSnapshot?: string | null;
    costBearingCompanySubjectKind: "participating_company" | "construction_enterprise";
    costBearingCompanySubjectId: string;
  };
  voidedCents: bigint;
  actorUserId: string;
  reason: string;
  confirmedAt: Date;
}

export function buildSpotPaymentVoidRemainingOperatingSnapshot(
  params: SpotPaymentVoidRemainingOperatingSnapshotParams
): OperatingSourceSnapshot {
  const { payment, originalFact, voidedCents, actorUserId, reason, confirmedAt } = params;
  const correctionBusinessId = `${payment.id}:void_remaining`;
  return {
    projectId: payment.projectId,
    sourceType: SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE,
    sourceBusinessId: correctionBusinessId,
    sourceBusinessCode: `零采付款/${payment.code}/作废余款`,
    sourceVersion: 2,
    status: "confirmed",
    sourceSnapshot: sourceJson({
      formalStatus: "confirmed",
      correctionKind: "void_remaining",
      paymentId: payment.id,
      paymentCode: payment.code,
      procurementId: payment.procurementId,
      originalOperatingFactId: originalFact.id,
      voidedRemainingAmountCents: voidedCents.toString(),
      reason,
      confirmedAt: confirmedAt.toISOString(),
      confirmedByUserId: actorUserId,
      operatingLedgerEffectiveDate:
        originalFact.operatingLedgerEffectiveDateSnapshot.toISOString(),
      costBearingCompanyKind: originalFact.costBearingCompanySubjectKind,
      costBearingCompanyId: originalFact.costBearingCompanySubjectId,
      affiliate: {
        assignmentId: originalFact.affiliateAssignmentId,
        businessPartyVersionId: originalFact.affiliateBusinessPartyVersionId,
        name: originalFact.affiliateNameSnapshot,
        ...(originalFact.affiliateCreditCodeSnapshot
          ? { creditCode: originalFact.affiliateCreditCodeSnapshot }
          : {})
      }
    })
  };
}

export class SpotProcurementPaymentApprovalOperatingSourceAdapter
  implements OperatingSourceAdapter
{
  readonly sourceType = SPOT_PROCUREMENT_PAYMENT_APPROVAL_SOURCE_TYPE;

  async readProjectSnapshots(
    tx: Parameters<OperatingSourceAdapter["readProjectSnapshots"]>[0],
    projectId: string
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const payments = await tx.spotProcurementPayment.findMany({
      where: {
        projectId,
        draftOrigin: "direct_v2",
        actualPurchaseBatchId: null,
        approvedAt: { not: null },
        approvalAmountCents: { gt: 0 },
        OR: [
          { status: { in: ["approved_pending_payment", "partially_paid", "paid", "settled"] } },
          {
            status: "voided",
            OR: [
              { canceledCompanyPaymentAmountCents: { gt: 0n } },
              { closedShortAt: { not: null } }
            ]
          }
        ]
      },
      select: {
        id: true,
        projectId: true,
        procurementId: true,
        procurementVersionId: true,
        code: true,
        merchantNameSnapshot: true,
        approvalAmountCents: true,
        canceledCompanyPaymentAmountCents: true,
        closedShortAt: true,
        closedShortByUserId: true,
        closedShortReason: true,
        approvedAt: true,
        handlerUserId: true
      },
      orderBy: [{ approvedAt: "asc" }, { id: "asc" }]
    });
    const snapshots: OperatingSourceSnapshot[] = [];
    for (const payment of payments) {
      snapshots.push(await this.snapshot(tx, payment));
      const correction = await this.voidRemainingSnapshot(tx, payment);
      if (correction) snapshots.push(correction);
    }
    return snapshots;
  }

  async readSourceSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    locator: OperatingSourceLocator
  ): Promise<OperatingSourceSnapshot | null> {
    const isVoidRemaining = locator.sourceBusinessId.endsWith(":void_remaining");
    const paymentId = isVoidRemaining
      ? locator.sourceBusinessId.slice(0, -":void_remaining".length)
      : locator.sourceBusinessId;
    const payment = await tx.spotProcurementPayment.findFirst({
      where: {
        id: paymentId,
        projectId: locator.projectId,
        draftOrigin: "direct_v2",
        actualPurchaseBatchId: null,
        approvedAt: { not: null },
        approvalAmountCents: { gt: 0 },
        OR: [
          { status: { in: ["approved_pending_payment", "partially_paid", "paid", "settled"] } },
          {
            status: "voided",
            OR: [
              { canceledCompanyPaymentAmountCents: { gt: 0n } },
              { closedShortAt: { not: null } }
            ]
          }
        ]
      },
      select: {
        id: true,
        projectId: true,
        procurementId: true,
        procurementVersionId: true,
        code: true,
        merchantNameSnapshot: true,
        approvalAmountCents: true,
        canceledCompanyPaymentAmountCents: true,
        closedShortAt: true,
        closedShortByUserId: true,
        closedShortReason: true,
        approvedAt: true,
        handlerUserId: true
      }
    });
    if (!payment) return null;
    if (isVoidRemaining) {
      return this.voidRemainingSnapshot(tx, payment);
    }
    return this.snapshot(tx, payment);
  }

  toOperatingFactInput(
    snapshot: OperatingSourceSnapshot
  ): OperatingSourceFactInput {
    const source = requiredJsonRecord(snapshot.sourceSnapshot, "零星材料付款审批正式来源");
    if (source.correctionKind === "void_remaining") {
      return this.toVoidRemainingCorrectionFactInput(snapshot, source);
    }
    const affiliate = frozenAffiliateFromJson(source, "零星材料付款审批");
    const occurredAt = requiredJsonDate(source, "approvedAt", "零星材料付款审批");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "零星材料付款审批");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "零星材料付款审批"
    );
    const amountCents = requiredJsonMoney(
      source,
      "approvalAmountCents",
      "零星材料付款审批"
    );
    if (amountCents <= 0n) {
      throw new BadRequestException("零星材料付款审批金额必须大于 0");
    }
    const isSelfOperated = source.contractingMode === "self_operated";
    const costBearingCompany = isSelfOperated
      ? {
          kind: "participating_company" as const,
          id: requiredJsonText(
            source,
            "generalContractorCompanyEntityId",
            "零星材料付款审批"
          )
        }
      : {
          kind: "construction_enterprise" as const,
          id: affiliate.businessPartyVersionId
        };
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
          "零星材料付款审批"
        ),
        factKind: "expense",
        operatingLevel: "project",
        evidenceLevel: "A",
        amountCents,
        currencyCode: "CNY",
        direction: "outflow",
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
        sourceSnapshot: snapshot.sourceSnapshot,
        basisSnapshot: sourceJson({
          authority: "spot_procurement_payment_approval",
          paymentId: requiredJsonText(source, "paymentId", "零星材料付款审批"),
          procurementId: requiredJsonText(source, "procurementId", "零星材料付款审批")
        }),
        subjects: { costBearingCompany },
        impacts: [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:confirmed_cost`,
            sourceImpactKey: "confirmed_cost",
            impactKind: "confirmed_cost",
            amountCents,
            direction: "increase",
            subjectRole: "cost_bearing_company",
            subject: costBearingCompany,
            costCategoryCode: "material",
            description: "零星材料付款审批确认材料成本"
          }
        ]
      }
    };
  }

  private async snapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    payment: {
      id: string;
      projectId: string;
      procurementId: string;
      procurementVersionId: string;
      code: string;
      merchantNameSnapshot: string | null;
      approvalAmountCents: bigint;
      approvedAt: Date | null;
      handlerUserId: string;
    }
  ): Promise<OperatingSourceSnapshot> {
    if (!payment.approvedAt || payment.approvalAmountCents <= 0n) {
      throw new BadRequestException("零星材料付款审批事实不完整");
    }
    const procurement = await tx.spotProcurement.findFirst({
      where: {
        id: payment.procurementId,
        projectId: payment.projectId,
        voidedAt: null
      },
      select: { id: true, code: true }
    });
    if (!procurement) {
      throw new BadRequestException("零星材料付款关联采购不存在或已失效");
    }
    const approval = await tx.approvalInstance.findFirst({
      where: {
        businessType: "spot_procurement_payment",
        businessId: payment.id,
        status: "approved"
      },
      select: { id: true },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
    });
    const lastApproveLog = approval
      ? await tx.approvalActionLog.findFirst({
          where: { approvalInstanceId: approval.id, action: "approve" },
          select: { actorUserId: true, createdAt: true },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        })
      : null;
    const confirmedByUserId = lastApproveLog?.actorUserId ?? payment.handlerUserId;
    const confirmedAt = lastApproveLog?.createdAt ?? payment.approvedAt;
    const [effectiveDate, affiliate, projectContext] = await Promise.all([
      readOperatingLedgerEffectiveDate(tx, payment.projectId),
      readAffiliateSnapshot(tx, {
        projectId: payment.projectId,
        occurredAt: payment.approvedAt
      }),
      readSpotProjectContractingContext(tx, payment.projectId)
    ]);
    return {
      projectId: payment.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: payment.id,
      sourceBusinessCode: `零采付款/${payment.code}`,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        paymentId: payment.id,
        paymentCode: payment.code,
        procurementId: procurement.id,
        procurementCode: procurement.code,
        procurementVersionId: payment.procurementVersionId,
        merchantName: payment.merchantNameSnapshot ?? null,
        approvalAmountCents: payment.approvalAmountCents.toString(),
        approvedAt: payment.approvedAt.toISOString(),
        confirmedAt: confirmedAt.toISOString(),
        confirmedByUserId,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        ...selfOperatedSnapshotFields(projectContext),
        affiliate
      })
    };
  }

  private async voidRemainingSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    payment: {
      id: string;
      projectId: string;
      procurementId: string;
      code: string;
      canceledCompanyPaymentAmountCents?: bigint | null;
      closedShortAt?: Date | null;
      closedShortByUserId?: string | null;
      closedShortReason?: string | null;
    }
  ): Promise<OperatingSourceSnapshot | null> {
    const voidedCents = payment.canceledCompanyPaymentAmountCents ?? 0n;
    if (
      voidedCents <= 0n ||
      !payment.closedShortAt ||
      !payment.closedShortByUserId ||
      typeof tx.operatingFact?.findUnique !== "function"
    ) {
      return null;
    }
    const original = await tx.operatingFact.findUnique({
      where: {
        sourceType_sourceBusinessId: {
          sourceType: this.sourceType,
          sourceBusinessId: payment.id
        }
      },
      select: {
        id: true,
        operatingLedgerEffectiveDateSnapshot: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true,
        affiliateNameSnapshot: true,
        affiliateCreditCodeSnapshot: true,
        costBearingCompanySubjectKind: true,
        costBearingCompanySubjectId: true
      }
    });
    if (
      !original ||
      !original.affiliateAssignmentId ||
      !original.affiliateBusinessPartyVersionId ||
      !original.affiliateNameSnapshot ||
      (original.costBearingCompanySubjectKind !== "participating_company" &&
        original.costBearingCompanySubjectKind !== "construction_enterprise") ||
      !original.costBearingCompanySubjectId
    ) {
      return null;
    }
    return buildSpotPaymentVoidRemainingOperatingSnapshot({
      payment: {
        id: payment.id,
        projectId: payment.projectId,
        procurementId: payment.procurementId,
        code: payment.code
      },
      originalFact: {
        id: original.id,
        operatingLedgerEffectiveDateSnapshot: original.operatingLedgerEffectiveDateSnapshot,
        affiliateAssignmentId: original.affiliateAssignmentId,
        affiliateBusinessPartyVersionId: original.affiliateBusinessPartyVersionId,
        affiliateNameSnapshot: original.affiliateNameSnapshot,
        affiliateCreditCodeSnapshot: original.affiliateCreditCodeSnapshot,
        costBearingCompanySubjectKind: original.costBearingCompanySubjectKind,
        costBearingCompanySubjectId: original.costBearingCompanySubjectId
      },
      voidedCents,
      actorUserId: payment.closedShortByUserId,
      reason: payment.closedShortReason?.trim() ?? "",
      confirmedAt: payment.closedShortAt
    });
  }

  private toVoidRemainingCorrectionFactInput(
    snapshot: OperatingSourceSnapshot,
    source: Record<string, Prisma.InputJsonValue>
  ): OperatingSourceFactInput {
    const affiliate = frozenAffiliateFromJson(source, "零星材料付款作废余款更正");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "零星材料付款作废余款更正");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "零星材料付款作废余款更正"
    );
    const voidedCents = requiredJsonMoney(
      source,
      "voidedRemainingAmountCents",
      "零星材料付款作废余款更正"
    );
    if (voidedCents <= 0n) {
      throw new BadRequestException("零星材料付款作废余款更正金额必须大于 0");
    }
    const costBearingCompanyKind = requiredJsonText(
      source,
      "costBearingCompanyKind",
      "零星材料付款作废余款更正"
    );
    if (
      costBearingCompanyKind !== "participating_company" &&
      costBearingCompanyKind !== "construction_enterprise"
    ) {
      throw new BadRequestException("零星材料付款作废余款更正成本承担主体类型不正确");
    }
    const costBearingCompany = {
      kind: costBearingCompanyKind,
      id: requiredJsonText(source, "costBearingCompanyId", "零星材料付款作废余款更正")
    } as const;
    return {
      entryKind: "correction",
      input: {
        projectId: snapshot.projectId,
        sourceType: snapshot.sourceType,
        sourceBusinessId: snapshot.sourceBusinessId,
        sourceBusinessCode: snapshot.sourceBusinessCode,
        sourceVersion: snapshot.sourceVersion,
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}`,
        adjustsFactId: requiredJsonText(
          source,
          "originalOperatingFactId",
          "零星材料付款作废余款更正"
        ),
        occurredAt: confirmedAt,
        confirmedAt,
        confirmedByUserId: requiredJsonText(
          source,
          "confirmedByUserId",
          "零星材料付款作废余款更正"
        ),
        factKind: "expense",
        operatingLevel: "project",
        evidenceLevel: "A",
        amountCents: voidedCents,
        currencyCode: "CNY",
        direction: "inflow",
        isBeforeOperatingLedgerEffectiveDate: occurredBeforeEffectiveDate(
          confirmedAt,
          effectiveDate
        ),
        affiliateAssignmentId: affiliate.assignmentId,
        affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
        affiliateNameSnapshot: affiliate.name,
        ...(affiliate.creditCode
          ? { affiliateCreditCodeSnapshot: affiliate.creditCode }
          : {}),
        sourceSnapshot: snapshot.sourceSnapshot,
        basisSnapshot: sourceJson({
          authority: "spot_procurement_payment_void_remaining",
          paymentId: requiredJsonText(source, "paymentId", "零星材料付款作废余款更正"),
          procurementId: requiredJsonText(
            source,
            "procurementId",
            "零星材料付款作废余款更正"
          ),
          voidedRemainingAmountCents: voidedCents.toString()
        }),
        subjects: { costBearingCompany },
        impacts: [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:confirmed_cost`,
            sourceImpactKey: "confirmed_cost",
            impactKind: "confirmed_cost",
            amountCents: voidedCents,
            direction: "decrease",
            subjectRole: "cost_bearing_company",
            subject: costBearingCompany,
            costCategoryCode: "material",
            description: "零星材料付款作废未付余额调减材料成本"
          }
        ]
      }
    };
  }
}

export class SpotProcurementPaymentExecutionOperatingSourceAdapter
  implements OperatingSourceAdapter
{
  readonly sourceType = SPOT_PROCUREMENT_PAYMENT_EXECUTION_SOURCE_TYPE;

  async readProjectSnapshots(
    tx: Parameters<OperatingSourceAdapter["readProjectSnapshots"]>[0],
    projectId: string
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const payments = await tx.spotProcurementPayment.findMany({
      where: {
        projectId,
        invalidatedAt: null,
        payeeNameSnapshot: { not: null }
      },
      select: {
        id: true,
        projectId: true,
        procurementId: true,
        procurementVersionId: true,
        code: true,
        paymentType: true,
        payerAccountKind: true,
        payerCompanyEntityId: true,
        payeePartyId: true,
        payeeUserId: true,
        payeeNameSnapshot: true
      }
    });
    if (!payments.length) return [];
    const executions = await tx.spotProcurementPaymentExecution.findMany({
      where: { paymentId: { in: payments.map((payment) => payment.id) }, voidedAt: null },
      select: {
        id: true,
        paymentId: true,
        amountCents: true,
        paidAt: true,
        executedByUserId: true,
        voucherFileId: true,
        createdAt: true,
        registeredOperationalPayment: {
          select: { id: true, actualPayerCompanyId: true, originalDebtorCompanyId: true, openingTreatment: true }
        }
      },
      orderBy: [{ paidAt: "asc" }, { id: "asc" }]
    });
    const paymentById = new Map(payments.map((payment) => [payment.id, payment]));
    return Promise.all(
      executions.map(async (execution) => {
        const payment = paymentById.get(execution.paymentId);
        if (!payment) {
          throw new BadRequestException("零采实际付款缺少付款申请坐标");
        }
        return this.snapshot(tx, execution, payment);
      })
    );
  }

  async readSourceSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    locator: OperatingSourceLocator
  ): Promise<OperatingSourceSnapshot | null> {
    const execution = await tx.spotProcurementPaymentExecution.findUnique({
      where: { id: locator.sourceBusinessId },
      select: {
        id: true,
        paymentId: true,
        amountCents: true,
        paidAt: true,
        executedByUserId: true,
        voucherFileId: true,
        voidedAt: true,
        createdAt: true,
        registeredOperationalPayment: {
          select: { id: true, actualPayerCompanyId: true, originalDebtorCompanyId: true, openingTreatment: true }
        }
      }
    });
    if (!execution || execution.voidedAt) {
      return null;
    }
    const payment = await tx.spotProcurementPayment.findFirst({
      where: {
        id: execution.paymentId,
        projectId: locator.projectId,
        invalidatedAt: null,
        payeeNameSnapshot: { not: null }
      },
      select: {
        id: true,
        projectId: true,
        procurementId: true,
        procurementVersionId: true,
        code: true,
        paymentType: true,
        payerAccountKind: true,
        payerCompanyEntityId: true,
        payeePartyId: true,
        payeeUserId: true,
        payeeNameSnapshot: true
      }
    });
    return payment ? this.snapshot(tx, execution, payment) : null;
  }

  toOperatingFactInput(
    snapshot: OperatingSourceSnapshot
  ): OperatingSourceFactInput {
    const source = requiredJsonRecord(snapshot.sourceSnapshot, "零采实际付款正式来源");
    const affiliate = frozenAffiliateFromJson(source, "零采实际付款");
    const occurredAt = requiredJsonDate(source, "paidAt", "零采实际付款");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "零采实际付款");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "零采实际付款"
    );
    const amountCents = requiredJsonMoney(source, "amountCents", "零采实际付款");
    if (amountCents <= 0n) {
      throw new BadRequestException("零采实际付款金额必须大于 0");
    }
    const isSelfOperated = source.contractingMode === "self_operated";
    const isPublicCash = source.actualPayerKind === "public_cash";
    const hasExplicitCompanyPayer =
      typeof source.payerCompanyEntityId === "string" &&
      source.payerCompanyEntityId.trim().length > 0;
    const isCompanyPayer =
      !isPublicCash &&
      (Boolean(source.paymentType) || hasExplicitCompanyPayer || isSelfOperated);
    const actualPayer = isPublicCash
      ? {
          kind: "public_cash" as const,
          id: "public_cash"
        }
      : isCompanyPayer
        ? {
            kind: "participating_company" as const,
            id: hasExplicitCompanyPayer
              ? requiredJsonText(
                  source,
                  "payerCompanyEntityId",
                  "零采实际付款"
                )
              : requiredJsonText(
                  source,
                  "generalContractorCompanyEntityId",
                  "零采实际付款"
                )
          }
        : {
            kind: "construction_enterprise" as const,
            id: affiliate.businessPartyVersionId
          };
    const payee = source.payeeUserId
      ? {
          kind: "employee" as const,
          id: requiredJsonText(source, "payeeUserId", "零采实际付款")
        }
      : {
          kind: "downstream_counterparty" as const,
          id: requiredJsonText(source, "payeeId", "零采实际付款")
        };
    const isIncludedInOpening = source.openingTreatment === "included_in_opening";
    const impacts: OperatingSourceFactInput["input"]["impacts"] = isIncludedInOpening
      ? [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:opening_paid`,
            sourceImpactKey: "opening_paid_notice",
            impactKind: "evidence_gap_notice",
            amountCents,
            direction: "notice",
            subjectRole: "payee",
            subject: payee,
            description:
              "零星采购期初已付实付（已含资金期初，不扣减当前余额，零采不另设应付故不产生应付核减）",
            impactSnapshot: sourceJson({ openingTreatment: "included_in_opening" })
          }
        ]
      : [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:funds`,
            sourceImpactKey: isPublicCash
              ? "public_cash_funds_decrease"
              : isCompanyPayer
                ? "company_project_funds_decrease"
                : "construction_enterprise_funds_decrease",
            impactKind: isPublicCash
              ? "public_cash_funds_decrease"
              : isCompanyPayer
                ? "company_project_funds_decrease"
                : "construction_enterprise_funds_decrease",
            amountCents,
            direction: "decrease",
            subjectRole: "actual_payer",
            subject: actualPayer,
            description: isPublicCash
              ? "零星采购实际付款减少公共现金"
              : isCompanyPayer
                ? "零星采购实际付款减少我方公司项目资金"
                : "零星采购实际付款减少施工企业项目资金"
          }
        ];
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
          "executedByUserId",
          "零采实际付款"
        ),
        factKind: "downstream_payment",
        operatingLevel: isCompanyPayer
          ? "participating_company"
          : "project",
        evidenceLevel: "A",
        amountCents,
        currencyCode: "CNY",
        direction: "outflow",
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
        sourceSnapshot: snapshot.sourceSnapshot,
        basisSnapshot: sourceJson({
          authority: "spot_procurement_payment_execution",
          paymentId: requiredJsonText(source, "paymentId", "零采实际付款"),
          voucherFileIds: source.voucherFileIds
        }),
        subjects: { actualPayer, payee, ...(typeof source.originalDebtorCompanyId === "string" ? {
          debtor: { kind: "participating_company" as const, id: source.originalDebtorCompanyId },
        } : {}) },
        impacts
      }
    };
  }

  private async snapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    execution: {
      id: string;
      paymentId: string;
      amountCents: bigint;
      paidAt: Date;
      executedByUserId: string;
      voucherFileId: string | null;
      createdAt: Date;
      registeredOperationalPayment?: {
        id: string;
        actualPayerCompanyId: string | null;
        originalDebtorCompanyId: string | null;
        openingTreatment?: string;
      } | null;
    },
    payment: {
      id: string;
      projectId: string;
      procurementId: string;
      procurementVersionId: string;
      code: string;
      paymentType: string | null;
      payerAccountKind?: string | null;
      payerCompanyEntityId: string | null;
      payeePartyId: string | null;
      payeeUserId: string | null;
      payeeNameSnapshot: string | null;
    }
  ): Promise<OperatingSourceSnapshot> {
    const isRegisteredPublicCash = Boolean(
      execution.registeredOperationalPayment && execution.registeredOperationalPayment.actualPayerCompanyId === null
    );
    const resolvedPayerCompanyId = execution.registeredOperationalPayment
      ? execution.registeredOperationalPayment.actualPayerCompanyId
      : payment.payerCompanyEntityId;
    if (
      !payment.payeeNameSnapshot ||
      (!isRegisteredPublicCash && payment.paymentType && !resolvedPayerCompanyId)
    ) {
      throw new BadRequestException("零采实际付款缺少已冻结的主体或收款对象");
    }
    const procurement = await tx.spotProcurement.findFirst({
      where: {
        id: payment.procurementId,
        projectId: payment.projectId,
        currentVersionId: payment.procurementVersionId,
        voidedAt: null
      },
      select: { id: true, code: true }
    });
    if (!procurement) {
      throw new BadRequestException("零采实际付款关联的当前采购不存在或已失效");
    }
    const vouchers = await tx.spotProcurementPaymentExecutionVoucher.findMany({
      where: { paymentExecutionId: execution.id },
      select: { fileId: true },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
    });
    const voucherFileIds = vouchers.map((voucher) => voucher.fileId);
    if (!voucherFileIds.length && execution.voucherFileId) {
      voucherFileIds.push(execution.voucherFileId);
    }
    if (!voucherFileIds.length) {
      throw new BadRequestException("零采实际付款缺少已冻结的付款凭证");
    }
    const [effectiveDate, affiliate, projectContext] = await Promise.all([
      readOperatingLedgerEffectiveDate(tx, payment.projectId),
      readAffiliateSnapshot(tx, {
        projectId: payment.projectId,
        occurredAt: execution.paidAt
      }),
      readSpotProjectContractingContext(tx, payment.projectId)
    ]);
    const payeeId = payment.payeePartyId
      ? payment.payeePartyId
      : stableNamedSubjectId("downstream", payment.payeeNameSnapshot);
    return {
      projectId: payment.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: execution.id,
      sourceBusinessCode: `零采付款/${procurement.code}/${payment.code}`,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        paymentId: payment.id,
        paymentCode: payment.code,
        procurementId: procurement.id,
        procurementCode: procurement.code,
        paymentType: payment.paymentType,
        ...(isRegisteredPublicCash ? { actualPayerKind: "public_cash" } : {}),
        payerCompanyEntityId: resolvedPayerCompanyId,
        ...(execution.registeredOperationalPayment ? {
          registeredOperationalPaymentId: execution.registeredOperationalPayment.id,
          originalDebtorCompanyId: execution.registeredOperationalPayment.originalDebtorCompanyId,
          ...(execution.registeredOperationalPayment.openingTreatment === "included_in_opening"
            ? { openingTreatment: "included_in_opening" }
            : {}),
        } : {}),
        payeeId,
        payeeUserId: payment.payeeUserId,
        payeeNameSnapshot: payment.payeeNameSnapshot,
        amountCents: execution.amountCents.toString(),
        paidAt: execution.paidAt.toISOString(),
        confirmedAt: execution.createdAt.toISOString(),
        executedByUserId: execution.executedByUserId,
        voucherFileIds,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        ...selfOperatedSnapshotFields(projectContext),
        affiliate
      })
    };
  }
}

export class SpotProcurementRefundOperatingSourceAdapter
  implements OperatingSourceAdapter
{
  readonly sourceType = SPOT_PROCUREMENT_REFUND_SOURCE_TYPE;

  async readProjectSnapshots(
    tx: Parameters<OperatingSourceAdapter["readProjectSnapshots"]>[0],
    projectId: string
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const procurements = await tx.spotProcurement.findMany({
      where: { projectId, voidedAt: null },
      select: { id: true, projectId: true, code: true }
    });
    if (!procurements.length) return [];
    const refunds = await tx.spotProcurementRefund.findMany({
      where: { procurementId: { in: procurements.map((procurement) => procurement.id) } },
      select: {
        id: true,
        discrepancyId: true,
        procurementId: true,
        paymentId: true,
        amountCents: true,
        receivedAt: true,
        refundMethod: true,
        voucherFileId: true,
        recordedByUserId: true,
        createdAt: true
      },
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }]
    });
    const procurementById = new Map(
      procurements.map((procurement) => [procurement.id, procurement])
    );
    return Promise.all(
      refunds.map(async (refund) => {
        const procurement = procurementById.get(refund.procurementId);
        if (!procurement) {
          throw new BadRequestException("零采退款缺少采购坐标");
        }
        return this.snapshot(tx, refund, procurement);
      })
    );
  }

  async readSourceSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    locator: OperatingSourceLocator
  ): Promise<OperatingSourceSnapshot | null> {
    const refund = await tx.spotProcurementRefund.findUnique({
      where: { id: locator.sourceBusinessId },
      select: {
        id: true,
        discrepancyId: true,
        procurementId: true,
        paymentId: true,
        amountCents: true,
        receivedAt: true,
        refundMethod: true,
        voucherFileId: true,
        recordedByUserId: true,
        createdAt: true
      }
    });
    if (!refund) return null;
    const procurement = await tx.spotProcurement.findFirst({
      where: { id: refund.procurementId, projectId: locator.projectId, voidedAt: null },
      select: { id: true, projectId: true, code: true }
    });
    return procurement ? this.snapshot(tx, refund, procurement) : null;
  }

  toOperatingFactInput(
    snapshot: OperatingSourceSnapshot
  ): OperatingSourceFactInput {
    const source = requiredJsonRecord(snapshot.sourceSnapshot, "零采退款正式来源");
    const affiliate = frozenAffiliateFromJson(source, "零采退款");
    const occurredAt = requiredJsonDate(source, "receivedAt", "零采退款");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "零采退款");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "零采退款"
    );
    const amountCents = requiredJsonMoney(source, "amountCents", "零采退款");
    if (amountCents <= 0n) {
      throw new BadRequestException("零采退款金额必须大于 0");
    }
    const isSelfOperated = source.contractingMode === "self_operated";
    const isPublicCash =
      source.actualPayerKind === "public_cash" ||
      source.payerAccountKind === "public_cash";
    const hasExplicitCompanyPayer =
      typeof source.payerCompanyEntityId === "string" &&
      source.payerCompanyEntityId.trim().length > 0;
    const isCompanyPayer =
      !isPublicCash &&
      (Boolean(source.paymentType) || hasExplicitCompanyPayer || isSelfOperated);
    const actualPayer = source.refundCounterpartyUserId
      ? {
          kind: "employee" as const,
          id: requiredJsonText(source, "refundCounterpartyUserId", "零采退款")
        }
      : {
          kind: "downstream_counterparty" as const,
          id: requiredJsonText(source, "refundCounterpartyId", "零采退款")
        };
    const payee = isPublicCash
      ? {
          kind: "public_cash" as const,
          id: "public_cash"
        }
      : isCompanyPayer
        ? {
            kind: "participating_company" as const,
            id: hasExplicitCompanyPayer
              ? requiredJsonText(source, "payerCompanyEntityId", "零采退款")
              : requiredJsonText(
                  source,
                  "generalContractorCompanyEntityId",
                  "零采退款"
                )
          }
        : {
            kind: "construction_enterprise" as const,
            id: affiliate.businessPartyVersionId
          };
    const impactKind = isPublicCash
      ? ("public_cash_funds_increase" as const)
      : isCompanyPayer
        ? ("company_project_funds_increase" as const)
        : ("construction_enterprise_funds_increase" as const);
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
          "recordedByUserId",
          "零采退款"
        ),
        factKind: "fund_movement",
        operatingLevel: isCompanyPayer ? "participating_company" : "project",
        evidenceLevel: "A",
        amountCents,
        currencyCode: "CNY",
        direction: "inflow",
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
        sourceSnapshot: snapshot.sourceSnapshot,
        basisSnapshot: sourceJson({
          authority: "spot_procurement_refund",
          originalPaymentId: requiredJsonText(source, "paymentId", "零采退款"),
          originalReceiptReviewId: requiredJsonText(
            source,
            "receiptReviewId",
            "零采退款"
          ),
          voucherFileId: requiredJsonText(source, "voucherFileId", "零采退款")
        }),
        subjects: { actualPayer, payee },
        impacts: [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:funds`,
            sourceImpactKey: impactKind,
            impactKind,
            amountCents,
            direction: "increase",
            subjectRole: "payee",
            subject: payee,
            description: isPublicCash
              ? "零星采购公共现金退款冲减公共现金项目资金流出"
              : isCompanyPayer
                ? "零星采购退款冲减我方公司项目资金流出"
                : "零星采购退款冲减施工企业项目资金流出"
          }
        ]
      }
    };
  }

  private async snapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    refund: {
      id: string;
      discrepancyId: string;
      procurementId: string;
      paymentId: string | null;
      amountCents: bigint;
      receivedAt: Date;
      refundMethod: string;
      voucherFileId: string;
      recordedByUserId: string;
      createdAt: Date;
    },
    procurement: { id: string; projectId: string; code: string }
  ): Promise<OperatingSourceSnapshot> {
    if (!refund.paymentId) {
      throw new BadRequestException("零采退款缺少原付款申请，不能登记经营账");
    }
    const [discrepancy, payment] = await Promise.all([
      tx.spotProcurementDiscrepancy.findUnique({
        where: { id: refund.discrepancyId },
        select: { id: true, procurementId: true, receiptReviewId: true }
      }),
      tx.spotProcurementPayment.findFirst({
        where: {
          id: refund.paymentId,
          projectId: procurement.projectId,
          procurementId: procurement.id,
          invalidatedAt: null,
          payeeNameSnapshot: { not: null }
        },
        select: {
          id: true,
          paymentType: true,
          payerAccountKind: true,
        payerCompanyEntityId: true,
          payeePartyId: true,
          payeeUserId: true,
          payeeNameSnapshot: true
        }
      })
    ]);
    if (!discrepancy || discrepancy.procurementId !== procurement.id) {
      throw new BadRequestException("零采退款关联的差异事实不一致");
    }
    if (!payment || !payment.payeeNameSnapshot) {
      throw new BadRequestException("零采退款关联的原付款主体或收款对象不完整");
    }
    const execFunding =
      typeof tx.spotProcurementPaymentExecution?.findFirst === "function"
        ? await tx.spotProcurementPaymentExecution.findFirst({
            where: { paymentId: payment.id, voidedAt: null },
            orderBy: [{ paidAt: "desc" }, { id: "desc" }],
            select: {
              registeredOperationalPayment: {
                select: { actualPayerCompanyId: true }
              }
            }
          })
        : null;
    const isPublicCash =
      payment.payerAccountKind === "public_cash" ||
      Boolean(
        execFunding?.registeredOperationalPayment &&
          execFunding.registeredOperationalPayment.actualPayerCompanyId === null
      );
    const resolvedPayerCompanyId = isPublicCash
      ? null
      : (execFunding?.registeredOperationalPayment?.actualPayerCompanyId ??
        payment.payerCompanyEntityId);
    if (!isPublicCash && payment.paymentType && !resolvedPayerCompanyId) {
      throw new BadRequestException("零采退款关联的原付款主体或收款对象不完整");
    }
    const [effectiveDate, affiliate, projectContext] = await Promise.all([
      readOperatingLedgerEffectiveDate(tx, procurement.projectId),
      readAffiliateSnapshot(tx, {
        projectId: procurement.projectId,
        occurredAt: refund.receivedAt
      }),
      readSpotProjectContractingContext(tx, procurement.projectId)
    ]);
    const refundCounterpartyId = payment.payeePartyId
      ? payment.payeePartyId
      : stableNamedSubjectId("downstream", payment.payeeNameSnapshot);
    return {
      projectId: procurement.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: refund.id,
      sourceBusinessCode: `零采退款/${procurement.code}/${refund.id}`,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        receiptReviewId: discrepancy.receiptReviewId,
        paymentId: payment.id,
        procurementId: procurement.id,
        procurementCode: procurement.code,
        amountCents: refund.amountCents.toString(),
        receivedAt: refund.receivedAt.toISOString(),
        confirmedAt: refund.createdAt.toISOString(),
        recordedByUserId: refund.recordedByUserId,
        refundMethod: refund.refundMethod,
        voucherFileId: refund.voucherFileId,
        ...(isPublicCash ? { actualPayerKind: "public_cash" } : {}),
        ...(payment.payerAccountKind ? { payerAccountKind: payment.payerAccountKind } : {}),
        payerCompanyEntityId: resolvedPayerCompanyId,
        paymentType: payment.paymentType,
        refundCounterpartyId,
        refundCounterpartyUserId: payment.payeeUserId,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        ...selfOperatedSnapshotFields(projectContext),
        affiliate
      })
    };
  }
}

export class SpotProcurementInvoiceOperatingSourceAdapter
  implements OperatingSourceAdapter
{
  readonly sourceType = SPOT_PROCUREMENT_INVOICE_RECORD_SOURCE_TYPE;

  async readProjectSnapshots(
    tx: Parameters<OperatingSourceAdapter["readProjectSnapshots"]>[0],
    projectId: string
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const invoices = await tx.invoiceRecord.findMany({
      where: {
        projectId,
        status: "active",
        sourceProcurementId: { not: null }
      },
      select: {
        id: true,
        projectId: true,
        invoiceCode: true,
        invoiceNumber: true,
        externalIdentifier: true,
        issueDate: true,
        sellerName: true,
        buyerName: true,
        totalAmountCents: true,
        fileId: true,
        uploadedByUserId: true,
        sourceProcurementId: true,
        createdAt: true
      },
      orderBy: [{ issueDate: "asc" }, { id: "asc" }]
    });
    return Promise.all(invoices.map((invoice) => this.snapshot(tx, invoice)));
  }

  async readSourceSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    locator: OperatingSourceLocator
  ): Promise<OperatingSourceSnapshot | null> {
    const invoice = await tx.invoiceRecord.findFirst({
      where: {
        id: locator.sourceBusinessId,
        projectId: locator.projectId,
        status: "active",
        sourceProcurementId: { not: null }
      },
      select: {
        id: true,
        projectId: true,
        invoiceCode: true,
        invoiceNumber: true,
        externalIdentifier: true,
        issueDate: true,
        sellerName: true,
        buyerName: true,
        totalAmountCents: true,
        fileId: true,
        uploadedByUserId: true,
        sourceProcurementId: true,
        createdAt: true
      }
    });
    return invoice ? this.snapshot(tx, invoice) : null;
  }

  toOperatingFactInput(
    snapshot: OperatingSourceSnapshot
  ): OperatingSourceFactInput {
    const source = requiredJsonRecord(snapshot.sourceSnapshot, "零采发票正式来源");
    const affiliate = frozenAffiliateFromJson(source, "零采发票");
    const occurredAt = requiredJsonDate(source, "issueDate", "零采发票");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "零采发票");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "零采发票"
    );
    const amountCents = requiredJsonMoney(source, "totalAmountCents", "零采发票");
    if (amountCents <= 0n) {
      throw new BadRequestException("零采发票金额必须大于 0");
    }
    const payee = {
      kind: "downstream_counterparty" as const,
      id: requiredJsonText(source, "payeeId", "零采发票")
    };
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
          "uploadedByUserId",
          "零采发票"
        ),
        factKind: "invoice",
        operatingLevel: "project",
        evidenceLevel: "A",
        amountCents,
        currencyCode: "CNY",
        direction: "neutral",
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
        sourceSnapshot: snapshot.sourceSnapshot,
        basisSnapshot: sourceJson({
          authority: "spot_procurement_invoice_record",
          invoiceIdentity: requiredJsonText(source, "invoiceIdentity", "零采发票"),
          fileId: requiredJsonText(source, "fileId", "零采发票")
        }),
        subjects: { payee },
        impacts: [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:reference`,
            sourceImpactKey: "invoice_reference",
            impactKind: "invoice_reference",
            amountCents,
            direction: "notice",
            subjectRole: "payee",
            subject: payee,
            description: "零星采购发票登记依据，不自动确认收入或成本"
          }
        ]
      }
    };
  }

  private async snapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    invoice: {
      id: string;
      projectId: string | null;
      invoiceCode: string | null;
      invoiceNumber: string | null;
      externalIdentifier: string | null;
      issueDate: Date;
      sellerName: string;
      buyerName: string;
      totalAmountCents: bigint;
      fileId: string;
      uploadedByUserId: string;
      sourceProcurementId: string | null;
      createdAt: Date;
    }
  ): Promise<OperatingSourceSnapshot> {
    if (!invoice.projectId) {
      throw new BadRequestException("全局清算发票不能作为零采经营账来源");
    }
    if (!invoice.sourceProcurementId) {
      throw new BadRequestException("零采发票缺少关联采购，不能登记经营账");
    }
    const procurement = await tx.spotProcurement.findFirst({
      where: {
        id: invoice.sourceProcurementId,
        projectId: invoice.projectId,
        voidedAt: null
      },
      select: { id: true, code: true }
    });
    if (!procurement) {
      throw new BadRequestException("零采发票关联的采购不存在或已失效");
    }
    const [effectiveDate, affiliate] = await Promise.all([
      readOperatingLedgerEffectiveDate(tx, invoice.projectId),
      readAffiliateSnapshot(tx, {
        projectId: invoice.projectId,
        occurredAt: invoice.issueDate
      })
    ]);
    const invoiceIdentity =
      [invoice.invoiceCode, invoice.invoiceNumber].filter(Boolean).join("/") ||
      invoice.externalIdentifier;
    if (!invoiceIdentity) {
      throw new BadRequestException("零采发票缺少可识别票据编号");
    }
    const payeeId = stableNamedSubjectId("downstream", invoice.sellerName);
    return {
      projectId: invoice.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: invoice.id,
      sourceBusinessCode: `零采发票/${procurement.code}/${invoiceIdentity}`,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        invoiceRecordId: invoice.id,
        procurementId: procurement.id,
        procurementCode: procurement.code,
        invoiceIdentity,
        sellerName: invoice.sellerName,
        buyerName: invoice.buyerName,
        payeeId,
        totalAmountCents: invoice.totalAmountCents.toString(),
        issueDate: invoice.issueDate.toISOString(),
        confirmedAt: invoice.createdAt.toISOString(),
        uploadedByUserId: invoice.uploadedByUserId,
        fileId: invoice.fileId,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }
}
