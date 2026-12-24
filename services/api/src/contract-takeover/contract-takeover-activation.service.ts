import { assertEconomicContractReady } from "../contract-ledger/contract-economic-coverage";
import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";
import { isSettlementRequiredContract } from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { freezeHistoricalUpwardAuthority, isHistoricalUpwardDraft } from "./historical-upward-authority";
import {
  freezeHistoricalDownstreamSettlementAuthority,
  historicalDownstreamRelationship,
  historicalSettlementPartySelections
} from "./historical-settlement-authority";
import { sourceJson } from "../operating-ledger/formal-operating-source.helpers";
import { assertTakeoverHandoverReady } from "./contract-takeover-handover";
import { dbMoneyToBigInt } from "../money/decimal-money";
import {
  OperatingSourceReplayService,
  missingOperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";
import {
  CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE
} from "./contract-takeover-operating-source.adapter";
import {
  allocateHistoricalTakeoverPayments,
  type HistoricalTakeoverExcessTreatment
} from "../payment/settlement-payment-capacity";

const SETTLEMENT_CONTRACT_TYPE_KEYS = new Set([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_settlement"
]);

interface PreparedTakeover {
  id: string;
  projectId: string;
  contractId: string;
  contractVersionId: string;
  paymentTermsVersionId: string;
  takeoverLevel: string;
}

interface PreparedContractFacts {
  signedAt: Date;
  historicalSettledCents: bigint;
  zeroSettlementDeclared: boolean;
  contractFactsSnapshot?: Prisma.JsonValue;
}

interface PreparedFinanceFacts {
  zeroPaymentDeclared: boolean;
  excessTreatment: string | null;
}

interface PreparedHistoricalPayment {
  id: string;
  amountCents: bigint;
  status: string;
}

interface PreparedHistoricalPaymentVoucher {
  historicalPaymentId: string;
}

interface PreparedContract {
  counterparty: string;
  contractTypeKey: string | null;
  companyEntityId: string | null;
  companyEntityIsActive: boolean | null;
  companyEntityDataStatus: string | null;
  companyEntityVersionId: string | null;
  companyEntityVersionName: string | null;
  companyEntityCreditCode: string | null;
  companyEntityRegisteredAddress: string | null;
}

interface PreparedContractVersion {
  draftData: Prisma.JsonValue;
  amountCents: bigint;
  amountLimitType: string;
  settlementMode?: string | null;
}

interface PreparedContractTakeoverActivation {
  takeover: PreparedTakeover;
  contractFacts: PreparedContractFacts;
  financeFacts: PreparedFinanceFacts | null;
  payments: PreparedHistoricalPayment[];
  vouchers: PreparedHistoricalPaymentVoucher[];
  contract: PreparedContract;
  contractVersion: PreparedContractVersion;
}

export interface ContractTakeoverActivationResult {
  activated: true;
  activationStatus: "activated";
  activatedAt: string;
  activationIdempotencyKey: string;
  historicalInitialSettlementId: string | null;
}

@Injectable()
export class ContractTakeoverActivationService {
  constructor(
    private readonly audit: AuditService,
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort =
      missingOperatingSourceReplayService()
  ) {}

  async executePreparedActivation(
    tx: Prisma.TransactionClient,
    prepared: PreparedContractTakeoverActivation,
    actorUserId: string,
    idempotencyKey: string
  ): Promise<ContractTakeoverActivationResult> {
    const {
      takeover,
      contractFacts,
      financeFacts,
      payments,
      vouchers,
      contract
    } = prepared;
    if (!financeFacts) {
      throw new ConflictException("财务侧资料尚未保存，不能激活");
    }
    // A/B 为历史兼容等级；无等级/C 级必须先登记合同、财务和复核负责人，
    // 分工登记只决定今后由谁办理，不改变任何历史事实。
    await assertTakeoverHandoverReady(tx, takeover, "激活正式经营账");
    const takeoverId = takeover.id;
    if (payments.some((payment) => payment.status !== "draft")) {
      throw new ConflictException(
        "历史实付明细状态异常，暂不能重复或部分激活"
      );
    }
    if (financeFacts.zeroPaymentDeclared !== (payments.length === 0)) {
      throw new ConflictException(
        "财务零实付声明与历史实付明细不一致"
      );
    }
    const voucherPaymentIds = new Set(
      vouchers.map((voucher) => voucher.historicalPaymentId)
    );
    if (
      payments.some((payment) => !voucherPaymentIds.has(payment.id))
    ) {
      throw new ConflictException(
        "每笔历史实付都必须保留至少一份付款凭证"
      );
    }

    const isSettlementContract =
      prepared.contractVersion.settlementMode !== undefined &&
      prepared.contractVersion.settlementMode !== null
        ? isSettlementRequiredContract(
            contract.contractTypeKey,
            prepared.contractVersion.settlementMode
          )
        : SETTLEMENT_CONTRACT_TYPE_KEYS.has(contract.contractTypeKey ?? "");
    const historicalSettledCents = dbMoneyToBigInt(
      contractFacts.historicalSettledCents,
      "历史累计结算金额"
    );
    if (
      historicalSettledCents === 0n &&
      !contractFacts.zeroSettlementDeclared
    ) {
      throw new ConflictException(
        "历史累计结算为零时必须保留零结算声明"
      );
    }
    if (isSettlementContract && historicalSettledCents > 0n) {
      const settlementEvidenceCount =
        await tx.contractTakeoverSettlementEvidence.count({
          where: { takeoverId }
        });
      if (settlementEvidenceCount === 0) {
        throw new ConflictException(
          "历史累计结算金额大于零时必须保留结算依据"
        );
      }
    }

    await assertEconomicContractReady(tx, takeover.projectId, `contract:${takeover.contractId}`, historicalSettledCents, undefined, takeover.contractVersionId);
    const draftData = prepared.contractVersion.draftData;
    const upwardDraft = takeover.takeoverLevel === "NONE" && isHistoricalUpwardDraft(draftData) ? draftData : null;
    const downstreamRelationship = takeover.takeoverLevel === "NONE" ? historicalDownstreamRelationship(draftData) : null;
    let historicalSettlementAuthority: Awaited<ReturnType<typeof freezeHistoricalDownstreamSettlementAuthority>> | undefined;
    if (downstreamRelationship) {
      const { counterparty, counterpartyVersionId, signingPartyVersionId } = historicalSettlementPartySelections(contractFacts.contractFactsSnapshot);
      if (counterpartyVersionId && counterparty !== contract.counterparty) {
        throw new BadRequestException("合同侧相对方与原合同资料不一致，请先核对合同信息");
      }
      historicalSettlementAuthority = await freezeHistoricalDownstreamSettlementAuthority(tx, {
        projectId: takeover.projectId, signedAt: contractFacts.signedAt, relationship: downstreamRelationship,
        companyEntityId: contract.companyEntityId, counterparty: contract.counterparty,
        counterpartyVersionId, signingPartyVersionId
      });
    }
    let historicalUpwardAuthority: Awaited<ReturnType<typeof freezeHistoricalUpwardAuthority>> | undefined;
    if (upwardDraft) {
      const project = await tx.project.findUnique({
        where: { id: takeover.projectId }, select: { operatingLedgerEffectiveDate: true }
      });
      if (project?.operatingLedgerEffectiveDate) {
        historicalUpwardAuthority = await freezeHistoricalUpwardAuthority(tx, {
          projectId: takeover.projectId, signedAt: contractFacts.signedAt,
          companyEntityId: contract.companyEntityId, counterparty: contract.counterparty
        });
      }
    }
    const capacityCents = isSettlementContract ? historicalSettledCents : 0n;
    const requestedExcessTreatment =
      financeFacts.excessTreatment === "historical_advance" ||
      financeFacts.excessTreatment === "abnormal_overpay"
        ? financeFacts.excessTreatment
        : undefined;
    const excessTreatment: HistoricalTakeoverExcessTreatment | undefined =
      !isSettlementContract
        ? requestedExcessTreatment ?? "historical_advance"
        : requestedExcessTreatment;
    const allocation = allocateHistoricalTakeoverPayments({
      payments: payments.map((payment) => ({
        id: payment.id,
        amountCents: payment.amountCents
      })),
      capacityCents,
      excessTreatment
    });
    if (allocation.excessAllocatedCents > 0n) {
      const excessEvidenceCount =
        await tx.contractTakeoverExcessEvidence.count({
          where: { takeoverId }
        });
      if (excessEvidenceCount === 0) {
        throw new ConflictException(
          "历史实付存在超额款项时必须保留认定依据"
        );
      }
    }

    if (historicalSettlementAuthority?.status === "verified" && historicalSettlementAuthority.relationship === "inside") {
      const { counterpartyVersionId } = historicalSettlementAuthority;
      const selection = { contractVersionId: takeover.contractVersionId, roleKey: "party_b" };
      const originals = await tx.contractPartySnapshot.findMany({
        where: selection, select: { businessPartyVersionId: true }, take: 2
      });
      if (originals.length > 1 || (originals[0] && originals[0].businessPartyVersionId !== counterpartyVersionId)) {
        throw new ConflictException("原合同相对方版本与已保存的签约快照不一致");
      }
      if (!originals.length) {
        const original = await tx.businessPartyVersion.findUniqueOrThrow({
          where: { id: counterpartyVersionId }, select: { snapshot: true }
        });
        await tx.contractPartySnapshot.create({
          data: { ...selection, displayOrder: 0, businessPartyVersionId: counterpartyVersionId,
            snapshot: original.snapshot as Prisma.InputJsonValue }
        });
      }
    }

    const activatedAt = new Date();
    let historicalInitialSettlementId: string | null = null;
    if (isSettlementContract && historicalSettledCents > 0n) {
      const settlement = await tx.settlement.create({
        data: {
          projectId: takeover.projectId,
          contractId: takeover.contractId,
          contractVersionId: takeover.contractVersionId,
          paymentTermsVersionId: takeover.paymentTermsVersionId,
          code: `HT-OPEN-${takeover.id}`,
          periodLabel: "历史期初",
          status: "effective",
          amountCents: historicalSettledCents,
          payableAmountCents: historicalSettledCents,
          paidAmountCents: allocation.normalAllocatedCents,
          sourceType: "historical_takeover",
          sourceTakeoverId: takeover.id,
          isFinal: false
        },
        select: { id: true }
      });
      historicalInitialSettlementId = settlement.id;
    }

    const paymentIds = payments.map((payment) => payment.id);
    if (paymentIds.length > 0) {
      await tx.contractTakeoverHistoricalPaymentAllocation.deleteMany({
        where: { historicalPaymentId: { in: paymentIds } }
      });
      const allocationRows = allocation.payments.flatMap((payment) =>
        payment.allocations.map((row) => ({
          historicalPaymentId: payment.historicalPaymentId,
          allocationType: row.allocationType,
          amountCents: row.amountCents,
          allocationOrder: row.allocationOrder
        }))
      );
      if (allocationRows.length > 0) {
        await tx.contractTakeoverHistoricalPaymentAllocation.createMany({
          data: allocationRows
        });
      }
      const activatedPayments =
        await tx.contractTakeoverHistoricalPayment.updateMany({
          where: { takeoverId, status: "draft" },
          data: { status: "activated", activatedAt }
        });
      if (activatedPayments.count !== payments.length) {
        throw new ConflictException(
          "历史实付明细并发变化，激活已中止"
        );
      }
    }

    const contractVersionUpdated = await tx.contractVersion.updateMany({
      where: { id: takeover.contractVersionId },
      data: {
        status: "effective",
        effectiveAt: activatedAt,
        settlementMode: isSettlementContract ? "settlement_required" : "direct_payment",
        settlementModeSource: "backfill",
        settlementModeConfirmedByUserId: actorUserId,
        settlementModeConfirmedAt: activatedAt,
        ...(historicalUpwardAuthority ? { draftData: sourceJson({ ...upwardDraft, historicalUpwardAuthority }) } : {}),
        ...(historicalSettlementAuthority
          ? { draftData: sourceJson({ ...(draftData as Prisma.JsonObject), historicalSettlementAuthority }) } : {}),
        ...(contract.companyEntityId &&
        contract.companyEntityIsActive === true &&
        contract.companyEntityDataStatus === "complete" &&
        contract.companyEntityVersionId &&
        contract.companyEntityVersionName &&
        contract.companyEntityCreditCode
          ? {
              companyEntityIdSnapshot: contract.companyEntityId,
              companyEntityVersionId: contract.companyEntityVersionId,
              companyEntityNameSnapshot: contract.companyEntityVersionName,
              companyEntityCreditCodeSnapshot: contract.companyEntityCreditCode,
              companyEntityRegisteredAddressSnapshot:
                contract.companyEntityRegisteredAddress
            }
          : {})
      }
    });
    const paymentTermsUpdated =
      await tx.paymentTermsVersion.updateMany({
        where: { id: takeover.paymentTermsVersionId },
        data: { status: "effective" }
      });
    if (
      contractVersionUpdated.count !== 1 ||
      paymentTermsUpdated.count !== 1
    ) {
      throw new ConflictException(
        "合同版本状态并发变化，历史接管激活已中止"
      );
    }

    if (allocation.excessAllocatedCents > 0n && excessTreatment && !upwardDraft) {
      const balanceAccount =
        await tx.contractTakeoverBalanceAccount.create({
          data: {
            takeoverId,
            balanceType: excessTreatment,
            openingCents: allocation.excessAllocatedCents,
            balanceCents: allocation.excessAllocatedCents
          },
          select: { id: true }
        });
      await tx.contractTakeoverBalanceEntry.create({
        data: {
          accountId: balanceAccount.id,
          entryKind: "opening",
          amountCents: allocation.excessAllocatedCents,
          settlementId: historicalInitialSettlementId,
          idempotencyKey: `${idempotencyKey}:opening:${excessTreatment}`,
          createdByUserId: actorUserId
        }
      });
    }

    const historicalAdvancePaidCents =
      excessTreatment === "historical_advance" && !upwardDraft
        ? allocation.excessAllocatedCents
        : 0n;
    // NONE 级完整接管的 historicalPaidCents 包含逐笔划分的预付款（与 historicalAdvancePaymentBasis 一致）；
    // A/B/C 级接管与简易接管统一将 historicalPaidCents 与 historicalAdvancePaidCents 分列，避免读端双计预付款。
    const historicalPaidCents =
      takeover.takeoverLevel === "NONE"
        ? allocation.totalPaidCents
        : allocation.totalPaidCents - historicalAdvancePaidCents;

    const activated = await tx.contractTakeover.updateMany({
      where: { id: takeoverId, activatedAt: null },
      data: {
        takeoverStatus: "confirmed",
        confirmedByUserId: actorUserId,
        confirmedAt: activatedAt,
        historicalPaidCents,
        historicalAdvancePaidCents,
        historicalBalanceConfirmedByUserId: actorUserId,
        historicalBalanceConfirmedAt: activatedAt,
        activationIdempotencyKey: idempotencyKey,
        activatedAt,
        activatedByUserId: actorUserId,
        historicalInitialSettlementId
      }
    });
    if (activated.count !== 1) {
      throw new ConflictException(
        "历史接管激活状态并发变化，请刷新后重试"
      );
    }

    await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(tx, {
      projectId: takeover.projectId, sourceType: "contract_version", sourceBusinessId: takeover.contractVersionId
    }, actorUserId);
    if (historicalInitialSettlementId) {
      await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
        tx,
        {
          projectId: takeover.projectId,
          sourceType: "settlement",
          sourceBusinessId: historicalInitialSettlementId
        },
        actorUserId
      );
    }
    for (const payment of payments) {
      await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
        tx,
        {
          projectId: takeover.projectId,
          sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
          sourceBusinessId: payment.id
        },
        actorUserId
      );
    }

    await this.audit.record(tx, {
      actorUserId,
      action: "contract_takeover.activate",
      businessType: "contract_takeover",
      businessId: takeoverId,
      metadata: {
        idempotencyKey,
        historicalInitialSettlementId,
        historicalPaymentCount: payments.length,
        totalPaidCents: allocation.totalPaidCents.toString(),
        normalAllocatedCents:
          allocation.normalAllocatedCents.toString(),
        excessAllocatedCents:
          allocation.excessAllocatedCents.toString(),
        excessTreatment: excessTreatment ?? null,
        voucherBindingsPreserved: vouchers.length
      }
    });

    return {
      activated: true,
      activationStatus: "activated",
      activatedAt: activatedAt.toISOString(),
      activationIdempotencyKey: idempotencyKey,
      historicalInitialSettlementId
    };
  }
}
