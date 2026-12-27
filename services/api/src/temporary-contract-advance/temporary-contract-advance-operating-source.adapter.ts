import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrimaryCostCategoryCode } from "@jiangkong/shared-domain";
import {
  frozenAffiliateFromJson,
  occurredBeforeEffectiveDate,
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
  AppendOperatingFactInput,
  OperatingLedgerTransaction,
  OperatingSubjectReference
} from "../operating-ledger/operating-ledger.service";
import type {
  OperatingSourceAdapter,
  OperatingSourceFactInput,
  OperatingSourceLocator,
  OperatingSourceSnapshot
} from "../operating-ledger/operating-source-adapter";
import { TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE } from "./temporary-contract-advance.domain";

const EXPENSE_CATEGORY_TO_PRIMARY_COST_CODE: Readonly<Record<string, PrimaryCostCategoryCode>> = {
  temporary_service: "site_construction_and_measures",
  temporary_machinery_shift: "machinery_and_rental",
  sporadic_labor: "crew_and_labor",
  other_incidental: "other_project_cost"
};

export function temporaryAdvanceExecutionSourceId(executionId: string): string {
  return `exec:${executionId}`;
}

export function temporaryAdvanceContractBindSourceId(conversionId: string): string {
  return `bind:${conversionId}`;
}

export function temporaryAdvanceRefundSourceId(refundId: string): string {
  return `refund:${refundId}`;
}

export function temporaryAdvanceExpenseConversionSourceId(conversionId: string): string {
  return `expense:${conversionId}`;
}

type TemporaryAdvancePrismaTx = OperatingLedgerTransaction & {
  temporaryContractAdvanceExecution?: Prisma.TransactionClient["temporaryContractAdvanceExecution"];
  temporaryContractAdvanceContractConversion?: Prisma.TransactionClient["temporaryContractAdvanceContractConversion"];
  temporaryContractAdvanceRefund?: Prisma.TransactionClient["temporaryContractAdvanceRefund"];
  temporaryContractAdvanceExpenseConversion?: Prisma.TransactionClient["temporaryContractAdvanceExpenseConversion"];
};

export class TemporaryContractAdvanceOperatingSourceAdapter implements OperatingSourceAdapter {
  readonly sourceType = TEMPORARY_CONTRACT_ADVANCE_OPERATING_SOURCE_TYPE;

  async readProjectSnapshots(
    tx: OperatingLedgerTransaction,
    projectId: string
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const client = tx as TemporaryAdvancePrismaTx;
    if (
      !client.temporaryContractAdvanceExecution ||
      !client.temporaryContractAdvanceContractConversion ||
      !client.temporaryContractAdvanceRefund ||
      !client.temporaryContractAdvanceExpenseConversion
    ) {
      return [];
    }
    const effectiveDate = await readOperatingLedgerEffectiveDate(tx, projectId);
    const [executions, conversions, refunds, expenses] = await Promise.all([
      client.temporaryContractAdvanceExecution.findMany({
        where: { advance: { projectId } },
        include: {
          advance: true,
          account: { select: { kind: true, companyEntityId: true } }
        },
        orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
      }),
      client.temporaryContractAdvanceContractConversion.findMany({
        where: { advance: { projectId } },
        include: { advance: true },
        orderBy: [{ convertedAt: "asc" }, { id: "asc" }]
      }),
      client.temporaryContractAdvanceRefund.findMany({
        where: { advance: { projectId } },
        include: {
          advance: true,
          account: { select: { companyEntityId: true } },
          execution: { select: { companyEntityIdSnapshot: true } }
        },
        orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
      }),
      client.temporaryContractAdvanceExpenseConversion.findMany({
        where: { advance: { projectId }, status: "approved", approvedAt: { not: null } },
        include: { advance: true },
        orderBy: [{ approvedAt: "asc" }, { id: "asc" }]
      })
    ]);

    const snapshots: OperatingSourceSnapshot[] = [];
    for (const row of executions) {
      snapshots.push(await this.buildExecutionSnapshot(tx, effectiveDate, row));
    }
    for (const row of conversions) {
      snapshots.push(await this.buildContractBindSnapshot(tx, effectiveDate, row));
    }
    for (const row of refunds) {
      snapshots.push(await this.buildRefundSnapshot(tx, effectiveDate, row));
    }
    for (const row of expenses) {
      snapshots.push(await this.buildExpenseSnapshot(tx, effectiveDate, row));
    }
    return snapshots;
  }

  async readSourceSnapshot(
    tx: OperatingLedgerTransaction,
    locator: OperatingSourceLocator
  ): Promise<OperatingSourceSnapshot | null> {
    if (locator.sourceType !== this.sourceType) {
      return null;
    }
    const client = tx as TemporaryAdvancePrismaTx;
    const effectiveDate = await readOperatingLedgerEffectiveDate(tx, locator.projectId);
    if (locator.sourceBusinessId.startsWith("exec:")) {
      const id = locator.sourceBusinessId.slice(5);
      const row = await client.temporaryContractAdvanceExecution?.findFirst({
        where: { id, advance: { projectId: locator.projectId } },
        include: {
          advance: true,
          account: { select: { kind: true, companyEntityId: true } }
        }
      });
      return row ? this.buildExecutionSnapshot(tx, effectiveDate, row) : null;
    }
    if (locator.sourceBusinessId.startsWith("bind:")) {
      const id = locator.sourceBusinessId.slice(5);
      const row = await client.temporaryContractAdvanceContractConversion?.findFirst({
        where: { id, advance: { projectId: locator.projectId } },
        include: { advance: true }
      });
      return row ? this.buildContractBindSnapshot(tx, effectiveDate, row) : null;
    }
    if (locator.sourceBusinessId.startsWith("refund:")) {
      const id = locator.sourceBusinessId.slice(7);
      const row = await client.temporaryContractAdvanceRefund?.findFirst({
        where: { id, advance: { projectId: locator.projectId } },
        include: {
          advance: true,
          account: { select: { companyEntityId: true } },
          execution: { select: { companyEntityIdSnapshot: true } }
        }
      });
      return row ? this.buildRefundSnapshot(tx, effectiveDate, row) : null;
    }
    if (locator.sourceBusinessId.startsWith("expense:")) {
      const id = locator.sourceBusinessId.slice(8);
      const row = await client.temporaryContractAdvanceExpenseConversion?.findFirst({
        where: {
          id,
          advance: { projectId: locator.projectId },
          status: "approved",
          approvedAt: { not: null }
        },
        include: { advance: true }
      });
      return row ? this.buildExpenseSnapshot(tx, effectiveDate, row) : null;
    }
    return null;
  }

  toOperatingFactInput(snapshot: OperatingSourceSnapshot): OperatingSourceFactInput {
    const source = requiredJsonRecord(snapshot.sourceSnapshot, "待补合同暂付款来源");
    const eventKind = requiredJsonText(source, "eventKind", "待补合同暂付款来源");
    const affiliate = frozenAffiliateFromJson(source, "待补合同暂付款");
    const occurredAt = requiredJsonDate(source, "occurredAt", "待补合同暂付款");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "待补合同暂付款");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "待补合同暂付款"
    );
    const amountCents = requiredJsonMoney(source, "amountCents", "待补合同暂付款");
    if (amountCents <= 0n) {
      throw new BadRequestException("待补合同暂付款经营账金额必须大于 0");
    }
    const company: OperatingSubjectReference = {
      kind: "participating_company",
      id: requiredJsonText(source, "companyEntityId", "待补合同暂付款")
    };
    const counterparty: OperatingSubjectReference = {
      kind: "downstream_counterparty",
      id: requiredJsonText(source, "counterpartySubjectId", "待补合同暂付款")
    };
    const confirmedByUserId = requiredJsonText(source, "confirmedByUserId", "待补合同暂付款");
    const isRetroactive = occurredBeforeEffectiveDate(occurredAt, effectiveDate);
    const commonBase = {
      projectId: snapshot.projectId,
      idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:v${snapshot.sourceVersion}`,
      sourceType: snapshot.sourceType,
      sourceBusinessId: snapshot.sourceBusinessId,
      sourceBusinessCode: snapshot.sourceBusinessCode,
      sourceVersion: snapshot.sourceVersion,
      operatingLevel: "project" as const,
      evidenceLevel: "A" as const,
      currencyCode: "CNY" as const,
      isBeforeOperatingLedgerEffectiveDate: isRetroactive,
      occurredAt,
      confirmedAt,
      confirmedByUserId,
      affiliateAssignmentId: affiliate.assignmentId,
      affiliateBusinessPartyVersionId: affiliate.businessPartyVersionId,
      affiliateNameSnapshot: affiliate.name,
      ...(affiliate.creditCode ? { affiliateCreditCodeSnapshot: affiliate.creditCode } : {}),
      amountCents,
      sourceSnapshot: snapshot.sourceSnapshot,
      basisSnapshot: sourceJson({
        authority: "temporary_contract_advance_event",
        eventKind,
        temporaryAdvanceId: requiredJsonText(source, "temporaryAdvanceId", "待补合同暂付款")
      })
    };

    if (eventKind === "execution") {
      const isPublicCash =
        source.fundingChannel === "public_cash" || source.actualPayerKind === "public_cash";
      const isIncludedInOpening = source.openingTreatment === "included_in_opening";
      const actualPayer: OperatingSubjectReference = isPublicCash
        ? { kind: "public_cash", id: "public_cash" }
        : company;
      const impacts: AppendOperatingFactInput["impacts"] = [];
      if (!isIncludedInOpening) {
        impacts.push({
          idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:funds`,
          sourceImpactKey: "funds",
          impactKind: isPublicCash
            ? "public_cash_funds_decrease"
            : "company_project_funds_decrease",
          amountCents,
          direction: "decrease",
          subjectRole: "actual_payer",
          subject: actualPayer,
          description: isPublicCash
            ? "待补合同暂付款通过公共现金实际支出扣减公共现金"
            : "待补合同暂付款实际支出扣减项目资金"
        });
      }
      impacts.push({
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable`,
        sourceImpactKey: "receivable",
        impactKind: "receivable_increase",
        amountCents,
        direction: "increase",
        subjectRole: "creditor",
        subject: company,
        description: "未签合同急付形成待补合同暂付往来（不确认成本）"
      });
      const input: AppendOperatingFactInput = {
        ...commonBase,
        factKind: "downstream_payment",
        direction: "outflow",
        subjects: {
          actualPayer,
          payee: counterparty,
          creditor: company
        },
        impacts
      };
      return { entryKind: "original", input };
    }

    if (eventKind === "contract_bind") {
      const contractId =
        typeof source.contractId === "string" && source.contractId.trim()
          ? source.contractId.trim()
          : null;
      const contractVersionId =
        typeof source.contractVersionId === "string" && source.contractVersionId.trim()
          ? source.contractVersionId.trim()
          : null;
      const temporaryAdvanceId = requiredJsonText(
        source,
        "temporaryAdvanceId",
        "待补合同暂付款"
      );
      const input: AppendOperatingFactInput = {
        ...commonBase,
        factKind: "fund_movement",
        direction: "neutral",
        subjects: {
          debtor: company,
          actualPayer: company,
          payee: counterparty,
          creditor: company
        },
        impacts: [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable`,
            sourceImpactKey: "receivable",
            impactKind: "receivable_decrease",
            amountCents,
            direction: "decrease",
            subjectRole: "creditor",
            subject: company,
            description: "补签合同生效并转挂为合同预付款，冲销待补合同暂付往来"
          },
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:payable`,
            sourceImpactKey: contractId ? `payable:${contractId}` : "payable",
            impactKind: "payable_decrease",
            amountCents,
            direction: "decrease",
            subjectRole: "payee",
            subject: counterparty,
            description: "补签合同生效并转挂为合同预付款，核减目标合同下游应付",
            impactSnapshot: sourceJson({
              temporaryAdvanceId,
              ...(contractId ? { contractId } : {}),
              ...(contractVersionId ? { contractVersionId } : {})
            })
          }
        ]
      };
      return { entryKind: "original", input };
    }

    if (eventKind === "refund") {
      const input: AppendOperatingFactInput = {
        ...commonBase,
        factKind: "fund_movement",
        direction: "inflow",
        subjects: {
          actualPayer: company,
          payee: company,
          creditor: company
        },
        impacts: [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:funds`,
            sourceImpactKey: "funds",
            impactKind: "company_project_funds_increase",
            amountCents,
            direction: "increase",
            subjectRole: "payee",
            subject: company,
            description: "待补合同暂付款对方退款回流项目资金"
          },
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable`,
            sourceImpactKey: "receivable",
            impactKind: "receivable_decrease",
            amountCents,
            direction: "decrease",
            subjectRole: "creditor",
            subject: company,
            description: "待补合同暂付款对方退款冲销暂付往来"
          }
        ]
      };
      return { entryKind: "original", input };
    }

    if (eventKind === "expense_conversion") {
      const rawCategory = requiredJsonText(source, "costCategoryCode", "待补合同暂付款转费用");
      const primaryCostCategory = EXPENSE_CATEGORY_TO_PRIMARY_COST_CODE[rawCategory];
      if (!primaryCostCategory) {
        throw new BadRequestException("待补合同暂付款转无合同费用分类不受支持");
      }
      const input: AppendOperatingFactInput = {
        ...commonBase,
        factKind: "expense",
        direction: "neutral",
        subjects: {
          costBearingCompany: company,
          creditor: company,
          payee: counterparty
        },
        impacts: [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:confirmed_cost`,
            sourceImpactKey: "confirmed_cost",
            impactKind: "confirmed_cost",
            amountCents,
            direction: "increase",
            subjectRole: "cost_bearing_company",
            subject: company,
            costCategoryCode: primaryCostCategory,
            description: "待补合同暂付款经审批转为无合同项目费用，一次性确认项目成本"
          },
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable`,
            sourceImpactKey: "receivable",
            impactKind: "receivable_decrease",
            amountCents,
            direction: "decrease",
            subjectRole: "creditor",
            subject: company,
            description: "待补合同暂付款转无合同费用冲销暂付往来"
          }
        ]
      };
      return { entryKind: "original", input };
    }

    throw new BadRequestException(`不支持的待补合同暂付款经营事件类型：${eventKind}`);
  }

  private counterpartySubjectId(advance: {
    payeeBusinessPartyVersionId: string | null;
    payeeNameSnapshot: string;
  }): string {
    return (
      advance.payeeBusinessPartyVersionId ??
      stableNamedSubjectId("downstream_counterparty", advance.payeeNameSnapshot)
    );
  }

  private async buildExecutionSnapshot(
    tx: OperatingLedgerTransaction,
    effectiveDate: Date,
    row: {
      id: string;
      amountCents: bigint;
      paidAt: Date;
      voucherFileId: string;
      executedByUserId: string;
      companyEntityIdSnapshot: string;
      openingTreatment?: string | null;
      account?: { kind: string; companyEntityId: string | null } | null;
      createdAt: Date;
      advance: {
        id: string;
        code: string;
        projectId: string;
        payeeBusinessPartyVersionId: string | null;
        payeeNameSnapshot: string;
      };
    }
  ): Promise<OperatingSourceSnapshot> {
    const affiliate = await readAffiliateSnapshot(tx, {
      projectId: row.advance.projectId,
      occurredAt: row.paidAt
    });
    const isPublicCash = row.account?.kind === "public_cash";
    return {
      projectId: row.advance.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: temporaryAdvanceExecutionSourceId(row.id),
      sourceBusinessCode: row.advance.code,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        eventKind: "execution",
        contractRelationship: "non_contract",
        temporaryAdvanceId: row.advance.id,
        executionId: row.id,
        companyEntityId: row.companyEntityIdSnapshot,
        ...(isPublicCash ? { fundingChannel: "public_cash" } : {}),
        ...(row.openingTreatment === "included_in_opening"
          ? { openingTreatment: "included_in_opening" }
          : {}),
        counterpartySubjectId: this.counterpartySubjectId(row.advance),
        payeeNameSnapshot: row.advance.payeeNameSnapshot,
        voucherFileId: row.voucherFileId,
        amountCents: row.amountCents.toString(),
        occurredAt: row.paidAt.toISOString(),
        confirmedAt: row.createdAt.toISOString(),
        confirmedByUserId: row.executedByUserId,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }

  private async buildContractBindSnapshot(
    tx: OperatingLedgerTransaction,
    effectiveDate: Date,
    row: {
      id: string;
      contractId: string;
      contractVersionId: string;
      amountCents: bigint;
      convertedByUserId: string;
      convertedAt: Date;
      advance: {
        id: string;
        code: string;
        projectId: string;
        payerCompanyEntityId: string;
        payeeBusinessPartyVersionId: string | null;
        payeeNameSnapshot: string;
      };
    }
  ): Promise<OperatingSourceSnapshot> {
    const affiliate = await readAffiliateSnapshot(tx, {
      projectId: row.advance.projectId,
      occurredAt: row.convertedAt
    });
    return {
      projectId: row.advance.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: temporaryAdvanceContractBindSourceId(row.id),
      sourceBusinessCode: row.advance.code,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        eventKind: "contract_bind",
        contractRelationship: "inside",
        temporaryAdvanceId: row.advance.id,
        conversionId: row.id,
        contractId: row.contractId,
        contractVersionId: row.contractVersionId,
        companyEntityId: row.advance.payerCompanyEntityId,
        counterpartySubjectId: this.counterpartySubjectId(row.advance),
        payeeNameSnapshot: row.advance.payeeNameSnapshot,
        amountCents: row.amountCents.toString(),
        occurredAt: row.convertedAt.toISOString(),
        confirmedAt: row.convertedAt.toISOString(),
        confirmedByUserId: row.convertedByUserId,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }

  private async buildRefundSnapshot(
    tx: OperatingLedgerTransaction,
    effectiveDate: Date,
    row: {
      id: string;
      executionId: string;
      amountCents: bigint;
      receivedAt: Date;
      voucherFileId: string;
      recordedByUserId: string;
      createdAt: Date;
      account?: { companyEntityId: string | null } | null;
      execution?: { companyEntityIdSnapshot: string } | null;
      advance: {
        id: string;
        code: string;
        projectId: string;
        payerCompanyEntityId: string;
        payeeBusinessPartyVersionId: string | null;
        payeeNameSnapshot: string;
      };
    }
  ): Promise<OperatingSourceSnapshot> {
    const affiliate = await readAffiliateSnapshot(tx, {
      projectId: row.advance.projectId,
      occurredAt: row.receivedAt
    });
    const companyEntityId =
      row.account?.companyEntityId ??
      row.execution?.companyEntityIdSnapshot ??
      row.advance.payerCompanyEntityId;
    return {
      projectId: row.advance.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: temporaryAdvanceRefundSourceId(row.id),
      sourceBusinessCode: row.advance.code,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        eventKind: "refund",
        contractRelationship: "non_contract",
        temporaryAdvanceId: row.advance.id,
        refundId: row.id,
        executionId: row.executionId,
        companyEntityId,
        counterpartySubjectId: this.counterpartySubjectId(row.advance),
        payeeNameSnapshot: row.advance.payeeNameSnapshot,
        voucherFileId: row.voucherFileId,
        amountCents: row.amountCents.toString(),
        occurredAt: row.receivedAt.toISOString(),
        confirmedAt: row.createdAt.toISOString(),
        confirmedByUserId: row.recordedByUserId,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }

  private async buildExpenseSnapshot(
    tx: OperatingLedgerTransaction,
    effectiveDate: Date,
    row: {
      id: string;
      code: string;
      amountCents: bigint;
      costCategoryCode: string;
      requestedByUserId: string;
      approvedByUserId: string | null;
      approvedAt: Date | null;
      advance: {
        id: string;
        code: string;
        projectId: string;
        payerCompanyEntityId: string;
        payeeBusinessPartyVersionId: string | null;
        payeeNameSnapshot: string;
      };
    }
  ): Promise<OperatingSourceSnapshot> {
    const approvedAt = row.approvedAt ?? new Date();
    const affiliate = await readAffiliateSnapshot(tx, {
      projectId: row.advance.projectId,
      occurredAt: approvedAt
    });
    return {
      projectId: row.advance.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: temporaryAdvanceExpenseConversionSourceId(row.id),
      sourceBusinessCode: row.code,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        eventKind: "expense_conversion",
        contractRelationship: "non_contract",
        temporaryAdvanceId: row.advance.id,
        expenseConversionId: row.id,
        costCategoryCode: row.costCategoryCode,
        companyEntityId: row.advance.payerCompanyEntityId,
        counterpartySubjectId: this.counterpartySubjectId(row.advance),
        payeeNameSnapshot: row.advance.payeeNameSnapshot,
        amountCents: row.amountCents.toString(),
        occurredAt: approvedAt.toISOString(),
        confirmedAt: approvedAt.toISOString(),
        confirmedByUserId: row.approvedByUserId ?? row.requestedByUserId,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }
}
