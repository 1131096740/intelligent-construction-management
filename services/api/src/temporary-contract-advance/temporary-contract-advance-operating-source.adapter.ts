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
          account: { select: { kind: true, companyEntityId: true } },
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
          account: { select: { kind: true, companyEntityId: true } },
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
      const creditorAllocations = this.readCreditorAllocationsFromSnapshot(
        source,
        company.id,
        amountCents
      );
      const primaryCreditor: OperatingSubjectReference = {
        kind: "participating_company",
        id: creditorAllocations[0]!.companyEntityId
      };
      const receivableImpacts: AppendOperatingFactInput["impacts"] = creditorAllocations.map(
        (alloc) => {
          const single = creditorAllocations.length === 1;
          return {
            idempotencyKey: single
              ? `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable`
              : `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable:${alloc.companyEntityId}`,
            sourceImpactKey: single ? "receivable" : `receivable:${alloc.companyEntityId}`,
            impactKind: "receivable_decrease",
            amountCents: alloc.amountCents,
            direction: "decrease",
            subjectRole: "creditor",
            subject: {
              kind: "participating_company",
              id: alloc.companyEntityId
            },
            description: "补签合同生效并转挂为合同预付款，冲销待补合同暂付往来"
          };
        }
      );
      const input: AppendOperatingFactInput = {
        ...commonBase,
        factKind: "fund_movement",
        direction: "neutral",
        subjects: {
          debtor: company,
          actualPayer: primaryCreditor,
          payee: counterparty,
          creditor: primaryCreditor
        },
        impacts: [
          ...receivableImpacts,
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
      const isPublicCash =
        source.fundingChannel === "public_cash" || source.payeeKind === "public_cash";
      const creditorCompanyId =
        typeof source.creditorCompanyEntityId === "string" &&
        source.creditorCompanyEntityId.trim()
          ? source.creditorCompanyEntityId.trim()
          : company.id;
      const creditorCompany: OperatingSubjectReference = {
        kind: "participating_company",
        id: creditorCompanyId
      };
      const payeeSubject: OperatingSubjectReference = isPublicCash
        ? { kind: "public_cash", id: "public_cash" }
        : company;
      const input: AppendOperatingFactInput = {
        ...commonBase,
        factKind: "fund_movement",
        direction: "inflow",
        subjects: {
          actualPayer: creditorCompany,
          payee: payeeSubject,
          creditor: creditorCompany
        },
        impacts: [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:funds`,
            sourceImpactKey: "funds",
            impactKind: isPublicCash
              ? "public_cash_funds_increase"
              : "company_project_funds_increase",
            amountCents,
            direction: "increase",
            subjectRole: "payee",
            subject: payeeSubject,
            description: isPublicCash
              ? "待补合同暂付款对方退款回流公共现金"
              : "待补合同暂付款对方退款回流项目资金"
          },
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable`,
            sourceImpactKey: "receivable",
            impactKind: "receivable_decrease",
            amountCents,
            direction: "decrease",
            subjectRole: "creditor",
            subject: creditorCompany,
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
      const creditorAllocations = this.readCreditorAllocationsFromSnapshot(
        source,
        company.id,
        amountCents
      );
      const primaryCreditor: OperatingSubjectReference = {
        kind: "participating_company",
        id: creditorAllocations[0]!.companyEntityId
      };
      const receivableImpacts: AppendOperatingFactInput["impacts"] = creditorAllocations.map(
        (alloc) => {
          const single = creditorAllocations.length === 1;
          return {
            idempotencyKey: single
              ? `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable`
              : `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable:${alloc.companyEntityId}`,
            sourceImpactKey: single ? "receivable" : `receivable:${alloc.companyEntityId}`,
            impactKind: "receivable_decrease",
            amountCents: alloc.amountCents,
            direction: "decrease",
            subjectRole: "creditor",
            subject: {
              kind: "participating_company",
              id: alloc.companyEntityId
            },
            description: "待补合同暂付款转无合同费用冲销暂付往来"
          };
        }
      );
      const input: AppendOperatingFactInput = {
        ...commonBase,
        factKind: "expense",
        direction: "neutral",
        subjects: {
          costBearingCompany: company,
          creditor: primaryCreditor,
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
          ...receivableImpacts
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

  private readCreditorAllocationsFromSnapshot(
    source: Record<string, unknown>,
    fallbackCompanyId: string,
    totalAmountCents: bigint
  ): Array<{ companyEntityId: string; amountCents: bigint }> {
    const rawList = source.creditorAllocations;
    if (Array.isArray(rawList) && rawList.length > 0) {
      const parsed: Array<{ companyEntityId: string; amountCents: bigint }> = [];
      let sum = 0n;
      for (const entry of rawList) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        const companyEntityId =
          typeof rec.companyEntityId === "string" ? rec.companyEntityId.trim() : "";
        const rawAmount = rec.amountCents;
        const amountCents =
          typeof rawAmount === "string" && /^\d+$/.test(rawAmount) ? BigInt(rawAmount) : 0n;
        if (companyEntityId && amountCents > 0n) {
          parsed.push({ companyEntityId, amountCents });
          sum += amountCents;
        }
      }
      if (parsed.length > 0 && sum === totalAmountCents) {
        return parsed;
      }
    }
    const singleCreditor =
      typeof source.creditorCompanyEntityId === "string" &&
      source.creditorCompanyEntityId.trim()
        ? source.creditorCompanyEntityId.trim()
        : fallbackCompanyId;
    return [{ companyEntityId: singleCreditor, amountCents: totalAmountCents }];
  }

  private async resolveCreditorAllocations(
    tx: OperatingLedgerTransaction,
    params: {
      advanceId: string;
      targetKind: "contract_bind" | "expense_conversion";
      targetId: string;
      targetAmountCents: bigint;
      fallbackCompanyEntityId: string;
    }
  ): Promise<Array<{ companyEntityId: string; amountCents: bigint }>> {
    const client = tx as TemporaryAdvancePrismaTx;
    if (typeof client.temporaryContractAdvanceExecution?.findMany !== "function") {
      return [
        {
          companyEntityId: params.fallbackCompanyEntityId,
          amountCents: params.targetAmountCents
        }
      ];
    }
    const executions = await client.temporaryContractAdvanceExecution.findMany({
      where: { temporaryAdvanceId: params.advanceId },
      select: {
        id: true,
        amountCents: true,
        companyEntityIdSnapshot: true,
        paidAt: true,
        createdAt: true
      },
      orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
    });
    if (!executions.length) {
      return [
        {
          companyEntityId: params.fallbackCompanyEntityId,
          amountCents: params.targetAmountCents
        }
      ];
    }
    const distinctCompanies = [
      ...new Set(
        executions
          .map((item) => item.companyEntityIdSnapshot?.trim())
          .filter((id): id is string => Boolean(id))
      )
    ];
    if (distinctCompanies.length === 1) {
      return [
        {
          companyEntityId: distinctCompanies[0]!,
          amountCents: params.targetAmountCents
        }
      ];
    }

    const [refunds, contractConversions, expenseConversions] = await Promise.all([
      typeof client.temporaryContractAdvanceRefund?.findMany === "function"
        ? client.temporaryContractAdvanceRefund.findMany({
            where: { temporaryAdvanceId: params.advanceId },
            select: {
              id: true,
              executionId: true,
              amountCents: true,
              receivedAt: true,
              createdAt: true
            },
            orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([]),
      typeof client.temporaryContractAdvanceContractConversion?.findMany === "function"
        ? client.temporaryContractAdvanceContractConversion.findMany({
            where: { temporaryAdvanceId: params.advanceId },
            select: { id: true, amountCents: true, convertedAt: true },
            orderBy: [{ convertedAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([]),
      typeof client.temporaryContractAdvanceExpenseConversion?.findMany === "function"
        ? client.temporaryContractAdvanceExpenseConversion.findMany({
            where: {
              temporaryAdvanceId: params.advanceId,
              status: "approved",
              approvedAt: { not: null }
            },
            select: { id: true, amountCents: true, approvedAt: true },
            orderBy: [{ approvedAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([])
    ]);

    type TimelineEvent =
      | {
          kind: "execution";
          rank: 0;
          at: number;
          id: string;
          companyEntityId: string;
          amountCents: bigint;
        }
      | {
          kind: "refund";
          rank: 1;
          at: number;
          id: string;
          executionId: string;
          amountCents: bigint;
        }
      | {
          kind: "contract_bind";
          rank: 2;
          at: number;
          id: string;
          amountCents: bigint;
        }
      | {
          kind: "expense_conversion";
          rank: 3;
          at: number;
          id: string;
          amountCents: bigint;
        };

    const events: TimelineEvent[] = [
      ...executions.map((item) => ({
        kind: "execution" as const,
        rank: 0 as const,
        at: item.paidAt.getTime(),
        id: item.id,
        companyEntityId: item.companyEntityIdSnapshot || params.fallbackCompanyEntityId,
        amountCents: item.amountCents
      })),
      ...refunds.map((item) => ({
        kind: "refund" as const,
        rank: 1 as const,
        at: item.receivedAt.getTime(),
        id: item.id,
        executionId: item.executionId,
        amountCents: item.amountCents
      })),
      ...contractConversions.map((item) => ({
        kind: "contract_bind" as const,
        rank: 2 as const,
        at: item.convertedAt.getTime(),
        id: item.id,
        amountCents: item.amountCents
      })),
      ...expenseConversions.map((item) => ({
        kind: "expense_conversion" as const,
        rank: 3 as const,
        at: (item.approvedAt ?? new Date(0)).getTime(),
        id: item.id,
        amountCents: item.amountCents
      }))
    ];
    events.sort((a, b) => a.at - b.at || a.rank - b.rank || a.id.localeCompare(b.id));

    const buckets: Array<{ executionId: string; companyEntityId: string; remaining: bigint }> = [];
    const execCompanyById = new Map(
      executions.map((item) => [
        item.id,
        item.companyEntityIdSnapshot || params.fallbackCompanyEntityId
      ])
    );

    const consumeFifo = (
      needed: bigint
    ): Array<{ companyEntityId: string; amountCents: bigint }> => {
      let left = needed;
      const byCompany = new Map<string, bigint>();
      const order: string[] = [];
      for (const bucket of buckets) {
        if (left <= 0n) break;
        if (bucket.remaining <= 0n) continue;
        const take = bucket.remaining < left ? bucket.remaining : left;
        bucket.remaining -= take;
        left -= take;
        if (!byCompany.has(bucket.companyEntityId)) {
          order.push(bucket.companyEntityId);
        }
        byCompany.set(
          bucket.companyEntityId,
          (byCompany.get(bucket.companyEntityId) ?? 0n) + take
        );
      }
      if (left > 0n) {
        const fb = params.fallbackCompanyEntityId;
        if (!byCompany.has(fb)) order.push(fb);
        byCompany.set(fb, (byCompany.get(fb) ?? 0n) + left);
      }
      return order
        .map((companyEntityId) => ({
          companyEntityId,
          amountCents: byCompany.get(companyEntityId) ?? 0n
        }))
        .filter((item) => item.amountCents > 0n);
    };

    for (const event of events) {
      if (event.kind === "execution") {
        buckets.push({
          executionId: event.id,
          companyEntityId: event.companyEntityId,
          remaining: event.amountCents
        });
        continue;
      }
      if (event.kind === "refund") {
        let left = event.amountCents;
        const exactBucket = buckets.find((b) => b.executionId === event.executionId);
        if (exactBucket && exactBucket.remaining > 0n) {
          const take = exactBucket.remaining < left ? exactBucket.remaining : left;
          exactBucket.remaining -= take;
          left -= take;
        }
        if (left > 0n) {
          const targetCompany = execCompanyById.get(event.executionId);
          for (const b of buckets) {
            if (left <= 0n) break;
            if (b.remaining <= 0n) continue;
            if (targetCompany && b.companyEntityId !== targetCompany) continue;
            const take = b.remaining < left ? b.remaining : left;
            b.remaining -= take;
            left -= take;
          }
        }
        continue;
      }
      const allocated = consumeFifo(event.amountCents);
      if (event.kind === params.targetKind && event.id === params.targetId) {
        return allocated;
      }
    }

    return [
      {
        companyEntityId: params.fallbackCompanyEntityId,
        amountCents: params.targetAmountCents
      }
    ];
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
    const [affiliate, creditorAllocations] = await Promise.all([
      readAffiliateSnapshot(tx, {
        projectId: row.advance.projectId,
        occurredAt: row.convertedAt
      }),
      this.resolveCreditorAllocations(tx, {
        advanceId: row.advance.id,
        targetKind: "contract_bind",
        targetId: row.id,
        targetAmountCents: row.amountCents,
        fallbackCompanyEntityId: row.advance.payerCompanyEntityId
      })
    ]);
    const isSingleSameCompany =
      creditorAllocations.length === 1 &&
      creditorAllocations[0]!.companyEntityId === row.advance.payerCompanyEntityId;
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
        ...(!isSingleSameCompany && creditorAllocations.length === 1
          ? { creditorCompanyEntityId: creditorAllocations[0]!.companyEntityId }
          : {}),
        ...(creditorAllocations.length > 1
          ? {
              creditorCompanyEntityId: creditorAllocations[0]!.companyEntityId,
              creditorAllocations: creditorAllocations.map((alloc) => ({
                companyEntityId: alloc.companyEntityId,
                amountCents: alloc.amountCents.toString()
              }))
            }
          : {}),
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
      account?: { kind?: string; companyEntityId: string | null } | null;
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
    const isPublicCash = row.account?.kind === "public_cash";
    const creditorCompanyEntityId =
      row.execution?.companyEntityIdSnapshot ?? row.advance.payerCompanyEntityId;
    const companyEntityId = isPublicCash
      ? creditorCompanyEntityId
      : (row.account?.companyEntityId ?? creditorCompanyEntityId);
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
        ...(isPublicCash ? { fundingChannel: "public_cash" } : {}),
        ...(creditorCompanyEntityId !== companyEntityId
          ? { creditorCompanyEntityId }
          : {}),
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
    const [affiliate, creditorAllocations] = await Promise.all([
      readAffiliateSnapshot(tx, {
        projectId: row.advance.projectId,
        occurredAt: approvedAt
      }),
      this.resolveCreditorAllocations(tx, {
        advanceId: row.advance.id,
        targetKind: "expense_conversion",
        targetId: row.id,
        targetAmountCents: row.amountCents,
        fallbackCompanyEntityId: row.advance.payerCompanyEntityId
      })
    ]);
    const isSingleSameCompany =
      creditorAllocations.length === 1 &&
      creditorAllocations[0]!.companyEntityId === row.advance.payerCompanyEntityId;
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
        ...(!isSingleSameCompany && creditorAllocations.length === 1
          ? { creditorCompanyEntityId: creditorAllocations[0]!.companyEntityId }
          : {}),
        ...(creditorAllocations.length > 1
          ? {
              creditorCompanyEntityId: creditorAllocations[0]!.companyEntityId,
              creditorAllocations: creditorAllocations.map((alloc) => ({
                companyEntityId: alloc.companyEntityId,
                amountCents: alloc.amountCents.toString()
              }))
            }
          : {}),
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
