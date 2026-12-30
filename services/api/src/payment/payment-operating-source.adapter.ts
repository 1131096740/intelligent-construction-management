import { PAYMENT_TEXT_AGREEMENT_BASIS } from "./payment-text-agreement";
import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { registeredPaymentInstalled } from "../database/registered-payment-catalog";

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

export const PAYMENT_EXECUTION_SOURCE_TYPE = "payment_execution";

export class PaymentExecutionOperatingSourceAdapter
  implements OperatingSourceAdapter
{
  readonly sourceType = PAYMENT_EXECUTION_SOURCE_TYPE;

  async readProjectSnapshots(
    tx: Parameters<OperatingSourceAdapter["readProjectSnapshots"]>[0],
    projectId: string
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const requests = await tx.paymentRequest.findMany({
      where: { projectId },
      select: { id: true }
    });
    if (!requests.length) return [];
    const rows = await tx.paymentExecution.findMany({
      where: { paymentRequestId: { in: requests.map((request) => request.id) } },
      include: {
        payerAttestation: {
          select: {
            holderCompanyEntityId: true,
            holderNameSnapshot: true,
            holderCreditCodeSnapshot: true,
            verificationEvidenceContentSha256: true
          }
        }
      },
      orderBy: [{ paidAt: "asc" }, { id: "asc" }]
    });
    if (!rows.length) return [];
    const readRegisteredFunding = await registeredPaymentInstalled(tx);
    return Promise.all(rows.map((row) => this.snapshot(tx, row, readRegisteredFunding)));
  }

  async readSourceSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    locator: OperatingSourceLocator
  ): Promise<OperatingSourceSnapshot | null> {
    const row = await tx.paymentExecution.findUnique({
      where: { id: locator.sourceBusinessId }
    });
    if (!row) return null;
    const request = await tx.paymentRequest.findUnique({
      where: { id: row.paymentRequestId }
    });
    if (!request || request.projectId !== locator.projectId) return null;
    const installed = await registeredPaymentInstalled(tx);
    const funding = installed
      ? await tx.registeredPaymentFunding.findUnique({ where: { executionId: row.id } })
      : null;
    const payerAttestation = funding ? null : await tx.paymentExecutionPayerAttestation.findUnique({
      where: { paymentExecutionId: row.id },
      select: {
        holderCompanyEntityId: true,
        holderNameSnapshot: true,
        holderCreditCodeSnapshot: true,
        verificationEvidenceContentSha256: true
      }
    });
    if (!request || !request.contractId || !request.contractVersionId) {
      throw new BadRequestException("付款执行缺少付款申请或合同绑定");
    }
    return this.snapshot(
      tx,
      { ...row, payerAttestation },
      installed,
      { ...request, contractId: request.contractId, contractVersionId: request.contractVersionId },
      funding
    );
  }

  toOperatingFactInput(snapshot: OperatingSourceSnapshot): OperatingSourceFactInput {
    const source = requiredJsonRecord(snapshot.sourceSnapshot, "付款执行正式来源");
    const affiliate = frozenAffiliateFromJson(source, "付款执行");
    const occurredAt = requiredJsonDate(source, "paidAt", "付款执行");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "付款执行");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "付款执行"
    );
    const amountCents = requiredJsonMoney(source, "amountCents", "付款执行");
    if (amountCents <= 0n) throw new BadRequestException("付款执行金额必须大于 0");

    const approvedPayer = payerSubject(
      requiredJsonText(source, "approvedPayerType", "付款执行"),
      requiredJsonText(source, "approvedPayerId", "付款执行")
    );
    const debtor = payerSubject(
      requiredJsonText(source, "debtorType", "付款执行"),
      requiredJsonText(source, "debtorId", "付款执行")
    );
    const actualPayer = payerSubject(
      requiredJsonText(source, "actualPayerType", "付款执行"),
      requiredJsonText(source, "actualPayerId", "付款执行")
    );
    const payee = {
      kind: "downstream_counterparty" as const,
      id: requiredJsonText(source, "payeeVersionId", "付款执行")
    };
    const payableBySource = payableAllocations(source);
    const impacts: AppendOperatingFactInput["impacts"] = [...payableBySource].map(
      ([sourceId, allocatedCents]) => ({
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:payable:${sourceId}`,
        sourceImpactKey: `payable:${sourceId}`,
        impactKind: "payable_decrease",
        amountCents: allocatedCents,
        direction: "decrease",
        subjectRole: "payee",
        subject: payee,
        description: "实际付款清偿下游应付"
      })
    );
    const registeredFunding = source.registeredFunding ? requiredJsonRecord(source.registeredFunding,"登记资金来源") : null;
    const outboundLoanOffset = source.outboundLoanOffset
      ? requiredJsonRecord(source.outboundLoanOffset, "对外出借抵扣")
      : null;
    const cashPaidCents = outboundLoanOffset
      ? requiredJsonMoney(outboundLoanOffset, "cashPaidCents", "对外出借抵扣")
      : amountCents;
    if (cashPaidCents > 0n && registeredFunding?.openingTreatment !== "included") impacts.push({
      idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:funds`,
      sourceImpactKey:
        actualPayer.kind === "public_cash" ? "public_cash_funds_decrease" : actualPayer.kind === "construction_enterprise"
          ? "construction_enterprise_funds_decrease"
          : "company_project_funds_decrease",
      impactKind:
        actualPayer.kind === "public_cash" ? "public_cash_funds_decrease" : actualPayer.kind === "construction_enterprise"
          ? "construction_enterprise_funds_decrease"
          : "company_project_funds_decrease",
      amountCents: cashPaidCents,
      direction: "decrease",
      subjectRole: "actual_payer",
      subject: actualPayer,
      description: "实际付款减少付款主体项目资金"
    });
    if (cashPaidCents > 0n && actualPayer.kind !== "public_cash" && !sameSubject(debtor, actualPayer)) {
      impacts.push({
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:proxy`,
        sourceImpactKey: "inter_subject_proxy_payment",
        impactKind: "inter_subject_balance_increase",
        amountCents: cashPaidCents,
        direction: "increase",
        subjectRole: "actual_payer",
        subject: actualPayer,
        description: "实际付款主体代原债务主体付款形成主体间往来",
        impactSnapshot: sourceJson({ debtor, approvedPayer, actualPayer })
      });
    }
    const isZeroCashFullOffset = outboundLoanOffset !== null && cashPaidCents === 0n;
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
        "付款执行"
      ),
      factKind: "downstream_payment",
      operatingLevel: cashPaidCents === 0n || actualPayer.kind === "public_cash" || sameSubject(debtor, actualPayer)
        ? "project"
        : "inter_subject",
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
        authority: registeredFunding
          ? "registered_payment_execution"
          : isZeroCashFullOffset
            ? "outbound_loan_full_offset"
            : "payment_execution_with_voucher",
        financeRecordRole: "financial_evidence_only",
        voucherFileId:
          registeredFunding || isZeroCashFullOffset
            ? source.voucherFileId ?? null
            : requiredJsonText(source, "voucherFileId", "付款执行"),
        voucherPending: registeredFunding ? source.voucherFileId === null : false
      }),
      subjects: {
        debtor,
        approvedPayer,
        actualPayer,
        payee
      },
        impacts
      }
    };
  }

  private async snapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    row: PaymentExecutionRow,
    readRegisteredFunding: boolean,
    loadedRequest?: PaymentRequestRow,
    loadedFunding?: Prisma.RegisteredPaymentFundingGetPayload<Record<string, never>> | null
  ): Promise<OperatingSourceSnapshot> {
    const request =
      loadedRequest ??
      (await tx.paymentRequest.findUnique({ where: { id: row.paymentRequestId } }));
    if (!request || !request.contractId || !request.contractVersionId) {
      throw new BadRequestException("付款执行缺少付款申请或合同绑定");
    }
    const [version, counterparty, allocations, executionTotal, effectiveDate] =
      await Promise.all([
        tx.contractVersion.findUnique({
          where: { id: request.contractVersionId },
          select: {
            signingSubjectType: true,
            companyEntityIdSnapshot: true,
            companyEntityVersionId: true,
            affiliateAssignmentId: true,
            affiliateBusinessPartyVersionId: true
          }
        }),
        tx.contractPartySnapshot.findFirst({
          where: {
            contractVersionId: request.contractVersionId,
            roleKey: "party_b"
          },
          select: { id: true, businessPartyVersionId: true, snapshot: true },
          orderBy: { displayOrder: "asc" }
        }),
        tx.paymentExecutionAllocation.findMany({
          where: { paymentExecutionId: row.id },
          select: {
            allocationType: true,
            sourceRowId: true,
            settlementId: true,
            amountCents: true,
            allocationOrder: true
          },
          orderBy: [{ allocationType: "asc" }, { allocationOrder: "asc" }]
        }),
        tx.paymentExecution.aggregate({
          where: { paymentRequestId: request.id },
          _sum: { amountCents: true }
        }),
        readOperatingLedgerEffectiveDate(tx, request.projectId)
      ]);
    if (!version) {
      throw new BadRequestException("付款执行缺少合同主体快照，请先核对合同签约主体");
    }
    if (!counterparty) {
      throw new BadRequestException("付款执行缺少下游相对方快照，请先关联或完善客商档案");
    }
    const counterpartySnapshotRecord =
      counterparty.snapshot && typeof counterparty.snapshot === "object" && !Array.isArray(counterparty.snapshot)
        ? (counterparty.snapshot as Record<string, unknown>)
        : {};
    const counterpartySnapshotName =
      typeof counterpartySnapshotRecord.name === "string" ? counterpartySnapshotRecord.name.trim() : "";
    const resolvedPayeeVersionId =
      counterparty.businessPartyVersionId?.trim() ||
      (typeof counterparty.id === "string" && counterparty.id.trim() && counterpartySnapshotName
        ? `contract_party_snapshot:${counterparty.id.trim()}`
        : "");
    if (!resolvedPayeeVersionId) {
      throw new BadRequestException("付款执行缺少下游相对方快照，请先关联或完善客商档案");
    }
    const usesManualCounterpartySnapshot = !counterparty.businessPartyVersionId?.trim();
    const textAgreement = request.contractDueBasis === PAYMENT_TEXT_AGREEMENT_BASIS;
    const approvedAmountCents = request.approvedAmountCents ?? request.requestedAmountCents;
    let executionTotalCents = executionTotal._sum.amountCents ?? 0n;
    const refundClient = (tx as unknown as {
      paymentExecutionRefund?: {
        aggregate?: Prisma.TransactionClient["paymentExecutionRefund"]["aggregate"];
      };
    }).paymentExecutionRefund;
    const correctionClient = (tx as unknown as {
      paymentExecutionCorrection?: {
        aggregate?: Prisma.TransactionClient["paymentExecutionCorrection"]["aggregate"];
      };
    }).paymentExecutionCorrection;
    // 全类型付款（含 contract_advance / 旧 settlement / 结构化 contract_due / text_agreement / signed_settlement）
    // 均按扣减退款与已确认金额更正后的净实付校验批复上限，避免退款或调减更正后再补付抛 400 或破坏重放。
    const [refunds, corrections] = await Promise.all([
      typeof refundClient?.aggregate === "function"
        ? refundClient.aggregate({
            where: { paymentRequestId: request.id, executionType: "payment_execution" },
            _sum: { amountCents: true }
          })
        : Promise.resolve({ _sum: { amountCents: null } }),
      typeof correctionClient?.aggregate === "function"
        ? correctionClient.aggregate({
            where: { paymentRequestId: request.id, status: "confirmed" },
            _sum: { amountDeltaCents: true }
          })
        : Promise.resolve({ _sum: { amountDeltaCents: null } })
    ]);
    executionTotalCents += (corrections._sum.amountDeltaCents ?? 0n) - (refunds._sum.amountCents ?? 0n);
    if (executionTotalCents > approvedAmountCents || executionTotalCents < 0n ||
        (textAgreement && request.approvedAmountCents === null)) {
      throw new BadRequestException("付款执行累计金额超过付款申请批复金额");
    }
    const affiliate = await readAffiliateSnapshot(tx, {
      projectId: request.projectId,
      occurredAt: row.paidAt,
      assignmentId: version.affiliateAssignmentId,
      businessPartyVersionId: version.affiliateBusinessPartyVersionId
    });
    const debtor = approvedPayerIdentity(version, { paymentSubjectType: version.signingSubjectType });
    const approvedPayer = approvedPayerIdentity(version, request);
    const registeredFunding = loadedFunding !== undefined ? loadedFunding : readRegisteredFunding
      ? await tx.registeredPaymentFunding.findUnique({where:{executionId:row.id}})
      : null;
    const offsetClient = (tx as unknown as {
      paymentExecutionOutboundLoanOffset?: {
        findUnique(args: {
          where: { paymentExecutionId: string };
          select: {
            id: true;
            counterpartyKey: true;
            cashPaidCents: true;
            offsetAmountCents: true;
          };
        }): Promise<{
          id: string;
          counterpartyKey: string;
          cashPaidCents: bigint;
          offsetAmountCents: bigint;
          status?: string;
        } | null>;
      };
    }).paymentExecutionOutboundLoanOffset;
    const outboundLoanOffset =
      typeof offsetClient?.findUnique === "function"
        ? await offsetClient.findUnique({
            where: { paymentExecutionId: row.id },
            select: {
              id: true,
              counterpartyKey: true,
              cashPaidCents: true,
              offsetAmountCents: true
            }
          })
        : null;
    const actualPayer = registeredFunding
      ? {type:registeredFunding.actualPayerKind === "public_cash" ? "public_cash" : "our_company", id:registeredFunding.actualPayerId}
      : actualPayerIdentity(row, affiliate.businessPartyVersionId, row.payerAttestation);
    const dueAllocations = allocations.filter(
      (allocation) => allocation.allocationType === "contract_due_payment"
    );
    if (dueAllocations.reduce((sum, allocation) => sum + allocation.amountCents, 0n) > row.amountCents) {
      throw new BadRequestException("付款执行应付核销金额不能超过本次实付金额");
    }
    if (
      request.sourceType === "contract_due" &&
      !request.settlementId &&
      dueAllocations.reduce((sum, allocation) => sum + allocation.amountCents, 0n) !==
        row.amountCents
    ) {
      throw new BadRequestException("合同到期付款必须完整关联本次应付核销来源");
    }
    if (textAgreement && (dueAllocations.length !== 1 || dueAllocations[0].settlementId !== null ||
        dueAllocations[0].sourceRowId !== `payment-request:${request.id}`)) {
      throw new BadRequestException("实付分摊缺少本次合同付款申请批准依据");
    }
    const payable = dueAllocations.map((allocation) => ({
      sourceId: allocation.settlementId ?? allocation.sourceRowId,
      amountCents: allocation.amountCents.toString()
    }));
    if (payable.length === 0) {
      // 旧结算与已签结算都以“最近确认一期”作为应付冲减依据；一次实付
      // 未拆分多来源时完整核销该依据，但绝不再生成成本影响。
      const settlementSourceId = request.signedSettlementId ?? request.settlementId;
      if (settlementSourceId) {
        payable.push({ sourceId: settlementSourceId, amountCents: row.amountCents.toString() });
      }
    }
    return {
      projectId: request.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: row.id,
      sourceBusinessCode: `${request.code}/实付/${row.id}`,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        paymentRequestId: request.id,
        paymentRequestCode: request.code,
        paymentSourceType: request.sourceType,
        contractId: request.contractId,
        contractVersionId: request.contractVersionId,
        signingSubjectType: version.signingSubjectType,
        companyEntityVersionId: version.companyEntityVersionId,
        companyEntityIdSnapshot: version.companyEntityIdSnapshot,
        settlementId: request.settlementId,
        signedSettlementId: request.signedSettlementId,
        approvedAmountCents: approvedAmountCents.toString(),
        amountCents: row.amountCents.toString(),
        paidAt: row.paidAt.toISOString(),
        confirmedAt: row.createdAt.toISOString(),
        executedByUserId: row.executedByUserId,
        voucherFileId: row.voucherFileId,
        debtorType: debtor.type,
        debtorId: debtor.id,
        approvedPayerType: approvedPayer.type,
        approvedPayerId: approvedPayer.id,
        ...(registeredFunding ? { registeredFunding: { accountId: registeredFunding.accountId, balanceRegistrationId: registeredFunding.balanceRegistrationId, openingTreatment: registeredFunding.openingTreatment, actualPayerSnapshot: registeredFunding.actualPayerSnapshot } } : {}),
        // P0-7：OperatingFact 记录原始实付确认时刻的不可变事实。后续 PaymentExecutionCorrection
        // 冲销对外出借抵扣时会将 PaymentExecutionOutboundLoanOffset.status 原地改为 "reversed"，
        // 但 cashPaidCents / offsetAmountCents 不可变；此处固定写入原始确认态 "confirmed"，
        // 既与存量事实快照完全兼容，又杜绝 Layer 5 重放因可变 status 漂移。
        ...(outboundLoanOffset ? { outboundLoanOffset: { id: outboundLoanOffset.id, counterpartyKey: outboundLoanOffset.counterpartyKey, cashPaidCents: outboundLoanOffset.cashPaidCents.toString(), offsetAmountCents: outboundLoanOffset.offsetAmountCents.toString(), status: "confirmed" } } : {}),
        actualPayerType: actualPayer.type,
        actualPayerId: actualPayer.id,
        payeeVersionId: resolvedPayeeVersionId,
        ...(usesManualCounterpartySnapshot
          ? {
              counterpartySnapshotId: counterparty.id,
              counterpartyIdentityMode: "contract_party_snapshot"
            }
          : {}),
        payableAllocations: payable,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }
}

interface PaymentExecutionRow {
  id: string;
  paymentRequestId: string;
  settlementId: string | null;
  paymentSubjectType: string;
  companyEntityIdSnapshot: string;
  amountCents: bigint;
  paidAt: Date;
  executedByUserId: string;
  voucherFileId: string | null;
  payerAttestationFingerprint?: string | null;
  payerAttestation?: {
    holderCompanyEntityId: string;
    holderNameSnapshot: string;
    holderCreditCodeSnapshot: string;
    verificationEvidenceContentSha256: string;
  } | null;
  createdAt: Date;
}

interface PaymentRequestRow {
  id: string;
  projectId: string;
  settlementId: string | null;
  signedSettlementId?: string | null;
  contractDueBasis?: string | null;
  sourceType: string;
  contractId: string;
  contractVersionId: string;
  code: string;
  requestedAmountCents: bigint;
  approvedAmountCents: bigint | null;
  paymentSubjectType: string;
}

function approvedPayerIdentity(
  version: {
    signingSubjectType: string;
    companyEntityIdSnapshot: string | null;
    companyEntityVersionId: string | null;
    affiliateBusinessPartyVersionId: string | null;
  },
  request: Pick<PaymentRequestRow, "paymentSubjectType">
): { type: "affiliate" | "our_company"; id: string } {
  if (request.paymentSubjectType === "affiliate") {
    if (!version.affiliateBusinessPartyVersionId) {
      throw new BadRequestException("付款申请缺少施工企业付款主体快照");
    }
    return { type: "affiliate", id: version.affiliateBusinessPartyVersionId };
  }
  if (request.paymentSubjectType !== "our_company") {
    throw new BadRequestException("付款申请的批准付款主体类型不明确，请先核对");
  }
  if (!version.companyEntityIdSnapshot || !version.companyEntityVersionId) {
    throw new BadRequestException("付款申请缺少我方公司付款主体快照");
  }
  return { type: "our_company", id: version.companyEntityIdSnapshot };
}

function actualPayerIdentity(
  row: Pick<
    PaymentExecutionRow,
    "paymentSubjectType" | "companyEntityIdSnapshot" | "payerAttestationFingerprint"
  >,
  affiliateVersionId: string,
  payerAttestation?: PaymentExecutionRow["payerAttestation"]
): { type: "affiliate" | "our_company"; id: string } {
  if (payerAttestation) {
    if (
      !payerAttestation.holderCompanyEntityId.trim() ||
      !payerAttestation.holderNameSnapshot.trim() ||
      !payerAttestation.holderCreditCodeSnapshot.trim() ||
      !/^[0-9a-f]{64}$/u.test(payerAttestation.verificationEvidenceContentSha256)
    ) {
      throw new BadRequestException("付款执行银行法定持有人核验快照不完整");
    }
    if (!row.payerAttestationFingerprint) {
      throw new BadRequestException("付款执行缺少银行法定持有人核验指纹");
    }
    return { type: "our_company", id: payerAttestation.holderCompanyEntityId };
  }
  if (row.payerAttestationFingerprint) {
    throw new BadRequestException("付款执行银行法定持有人核验事实缺失");
  }
  return row.paymentSubjectType === "affiliate"
    ? { type: "affiliate", id: affiliateVersionId }
    : { type: "our_company", id: row.companyEntityIdSnapshot };
}

function payerSubject(
  type: string,
  id: string
): OperatingSubjectReference {
  if (type === "public_cash" && id === "public_cash") return { kind: "public_cash", id };
  if (type === "affiliate") return { kind: "construction_enterprise", id };
  if (type === "our_company") return { kind: "participating_company", id };
  throw new BadRequestException("付款主体类型不正确");
}

function payableAllocations(
  source: Record<string, Prisma.InputJsonValue>
): ReadonlyMap<string, bigint> {
  const value = source.payableAllocations;
  if (!Array.isArray(value)) {
    throw new BadRequestException("付款执行快照缺少应付核销明细");
  }
  const result = new Map<string, bigint>();
  for (const entry of value) {
    const allocation = requiredJsonRecord(entry, "付款执行应付核销");
    const sourceId = requiredJsonText(allocation, "sourceId", "付款执行应付核销");
    const amountCents = requiredJsonMoney(
      allocation,
      "amountCents",
      "付款执行应付核销"
    );
    if (amountCents <= 0n) {
      throw new BadRequestException("付款执行应付核销金额必须大于 0");
    }
    result.set(sourceId, (result.get(sourceId) ?? 0n) + amountCents);
  }
  return result;
}

function sameSubject(
  left: OperatingSubjectReference,
  right: OperatingSubjectReference
): boolean {
  return left.kind === right.kind && left.id === right.id;
}
