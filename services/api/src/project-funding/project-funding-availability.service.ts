import {companyTransferProjectCash} from "../company-transfer/company-transfer.balance";
import { proxyRepaymentCompanyCash } from "../contract-ledger/contract-proxy-capacity";
import {
  BadRequestException,
  ConflictException,
  Injectable
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import {
  dbMoneyToBigInt,
  formatMoneyCentsAsYuan,
  sumDbMoneyToBigInt
} from "../money/decimal-money";
import {
  assertProjectFinancingQuotaApprovalLifecycle,
  indexProjectFinancingQuotaApprovalInstances
} from "../project/project-financing-quota-approval";

export type ProjectFundingExecutionType =
  | "contract_proxy_execution"
  | "payment_execution"
  | "fund_movement"
  | "project_expense_execution"
  | "spot_procurement_payment_execution"
  | "expense_claim_payment_execution"
  | "employee_loan_disbursement"
  | "fund_execution"
  | "temporary_contract_advance_execution";

type FundingSourceType = "project_cash" | "financing_quota";

export interface AllocateProjectFundingInput {
  projectId: string;
  executionType: ProjectFundingExecutionType;
  executionId: string;
  businessType: string;
  businessId: string;
  amountCents: bigint;
  occurredAt: Date;
  actorUserId: string;
  executionAllocationLineId?: string;
  expectedAllocations?: readonly Readonly<{
    id: string;
    sourceType: FundingSourceType;
    sourceId: string | null;
    amountCents: bigint;
  }>[];
}

export interface ReverseProjectFundingInput {
  projectId: string;
  executionType: ProjectFundingExecutionType;
  executionId: string;
  amountCents?: bigint;
  occurredAt?: Date;
  reversalKey: string;
  reason: string;
  actorUserId: string;
}

export interface ReverseSharedProjectFundingInput {
  id: string;
  projectId: string;
  executionId: string;
  businessType: string;
  businessId: string;
  executionAllocationLineId: string;
  originalAllocationId: string;
  amountCents: bigint;
  occurredAt: Date;
  reversalKey: string;
  reason: string;
  actorUserId: string;
}

export interface FundingAllocationFact {
  id: string;
  sourceType: FundingSourceType;
  sourceId: string | null;
  amountCents: bigint;
}

export type FundingAllocationPlan = Omit<FundingAllocationFact, "id">;

interface FundingAllocationResult {
  kind: "allocated" | "replayed";
  projectCashAmountCents: bigint;
  financingQuotaAmountCents: bigint;
  allocations: FundingAllocationFact[];
}

export interface FundingAllocationRow {
  id: string;
  projectId: string;
  executionType: string;
  executionId: string;
  businessType: string;
  businessId: string;
  sourceType: string;
  sourceKey: string;
  sourceId: string | null;
  direction: string;
  amountCents: bigint;
  occurredAt: Date;
  createdByUserId: string;
  reversalOfAllocationId: string | null;
  reversalKey: string;
  reason: string | null;
  executionAllocationLineId?: string | null;
}

export interface ProjectFundingAllocationSummary {
  debitBySource: ReadonlyMap<string, bigint>;
  creditBySource: ReadonlyMap<string, bigint>;
  netUsedBySource: ReadonlyMap<string, bigint>;
}

export interface ProjectFundingLedgerCoverage {
  projectCashSourceAmountCents: bigint;
  allocationSummary: ProjectFundingAllocationSummary;
}

@Injectable()
export class ProjectFundingAvailabilityService {
  async previewExecutionAllocation(
    tx: Prisma.TransactionClient,
    input: Readonly<{ projectId: string; amountCents: bigint }>
  ): Promise<readonly FundingAllocationPlan[]> {
    if (input.amountCents <= 0n) {
      throw new BadRequestException("项目资金分配金额必须大于 0");
    }
    const [coverage, quotas] = await Promise.all([
      this.assertPersistedProjectFundingLedgerCoverage(tx, input.projectId),
      tx.$queryRaw<Array<{ id: string; amountCents: bigint }>>(Prisma.sql`
        SELECT "id", "amountCents"
        FROM "ProjectFinancingQuota"
        WHERE "projectId" = ${input.projectId}
          AND "status" = 'approved'
          AND ("validUntil" IS NULL OR "validUntil" >= CURRENT_TIMESTAMP)
        ORDER BY "validUntil" ASC NULLS LAST, "id" ASC
      `)
    ]);
    return this.planAllocation(
      input.amountCents,
      coverage.projectCashSourceAmountCents,
      coverage.allocationSummary.netUsedBySource,
      quotas
    );
  }

  async lockFundingContext(
    tx: Prisma.TransactionClient,
    projectId: string
  ): Promise<void> {
    await this.lockActiveProject(tx, projectId);
    await this.lockAvailableQuotas(tx, projectId);
  }

  async assertPersistedProjectFundingLedgerCoverage(
    tx: Prisma.TransactionClient,
    projectId: string
  ): Promise<ProjectFundingLedgerCoverage> {
    const receiptWhere = {
      projectId,
      voidedAt: null,
      sourceType: { in: ["general_contractor_payment", "other"] }
    };
    const remittanceWhere = {
      projectId,
      factType: { in: ["affiliate_remittance_to_company", "owner_payment_to_company"] },
      status: "confirmed"
    };
    const receiptDelegate = tx.projectReceipt as unknown as {
      aggregate?: (args: {
        where: typeof receiptWhere;
        _sum: { amountCents: true };
        _min: { amountCents: true };
      }) => Promise<{ _sum: { amountCents: bigint | null }; _min: { amountCents: bigint | null } }>;
      findMany: typeof tx.projectReceipt.findMany;
    };
    const remittanceDelegate = tx.projectUpstreamFundFact as unknown as {
      groupBy?: (args: {
        by: ["effectDirection"];
        where: typeof remittanceWhere;
        _sum: { amountCents: true };
        _min: { amountCents: true };
      }) => Promise<
        Array<{
          effectDirection: string;
          _sum: { amountCents: bigint | null };
          _min: { amountCents: bigint | null };
        }>
      >;
      findMany: typeof tx.projectUpstreamFundFact.findMany;
    };

    const [receipts, affiliateRemittances, quotas, allocations] = await Promise.all([
      typeof receiptDelegate?.aggregate === "function"
        ? receiptDelegate
            .aggregate({
              where: receiptWhere,
              _sum: { amountCents: true },
              _min: { amountCents: true }
            })
            .then((agg) => {
              if (agg._min.amountCents !== null && agg._min.amountCents < 0n) {
                throw new ConflictException("项目自有资金到账金额无效");
              }
              return agg._sum.amountCents !== null
                ? [{ amountCents: agg._sum.amountCents }]
                : [];
            })
        : receiptDelegate.findMany({
            where: receiptWhere,
            select: { amountCents: true }
          }),
      typeof remittanceDelegate?.groupBy === "function"
        ? remittanceDelegate
            .groupBy({
              by: ["effectDirection"],
              where: remittanceWhere,
              _sum: { amountCents: true },
              _min: { amountCents: true }
            })
            .then((groups) =>
              groups.map((group) => {
                if (group._min.amountCents !== null && group._min.amountCents < 0n) {
                  throw new ConflictException("项目上游收款入账金额无效");
                }
                return {
                  effectDirection: group.effectDirection,
                  amountCents: group._sum.amountCents ?? 0n
                };
              })
            )
        : remittanceDelegate.findMany({
            where: remittanceWhere,
            select: { amountCents: true, effectDirection: true }
          }),
      tx.projectFinancingQuota.findMany({
        where: { projectId },
        select: {
          id: true,
          amountCents: true,
          status: true,
          requestedByUserId: true,
          approvedByUserId: true,
          approvedAt: true
        }
      }),
      tx.projectFundingAllocation.findMany({
        where: { projectId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }]
      })
    ]);
    const quotaIds = quotas.map((quota) => quota.id);
    const approvalInstances = quotaIds.length
      ? await tx.approvalInstance.findMany({
          where: {
            businessType: "project_financing_quota",
            flowType: "project_financing_quota.approve",
            businessId: { in: quotaIds }
          },
          orderBy: [{ createdAt: "desc" }, { id: "asc" }]
        })
      : [];
    const approvalByQuotaId = indexProjectFinancingQuotaApprovalInstances(
      approvalInstances
    );
    for (const quota of quotas) {
      assertProjectFinancingQuotaApprovalLifecycle(
        quota,
        approvalByQuotaId.get(quota.id)
      );
    }
    const proxyRepayments = await proxyRepaymentCompanyCash(tx, projectId);
    return this.assertFundingLedgerCoverage({
      receipts: [...receipts, { amountCents: proxyRepayments + await companyTransferProjectCash(tx,projectId) }],
      affiliateRemittances,
      quotas,
      allocations
    });
  }

  assertFundingLedgerCoverage(input: {
    receipts: ReadonlyArray<{ amountCents: bigint }>;
    affiliateRemittances: ReadonlyArray<{
      amountCents: bigint;
      effectDirection: string;
    }>;
    quotas: ReadonlyArray<{ id: string; amountCents: bigint; status: string }>;
    allocations: readonly FundingAllocationRow[];
  }): ProjectFundingLedgerCoverage {
    const projectCashSourceAmountCents =
      sumDbMoneyToBigInt(
        input.receipts.map((receipt) => receipt.amountCents),
        "项目自有资金到账"
      ) +
      input.affiliateRemittances.reduce(
        (total, fact) => {
          if (
            fact.effectDirection !== "increase" &&
            fact.effectDirection !== "decrease"
          ) {
            throw new ConflictException("项目上游收款入账方向无效");
          }
          return total +
            (fact.effectDirection === "decrease" ? -1n : 1n) *
              dbMoneyToBigInt(fact.amountCents, "项目上游收款入账");
        },
        0n
      );
    if (projectCashSourceAmountCents < 0n) {
      throw new ConflictException("项目自有资金到账净额不能为负，请先核对资金事实");
    }
    const allocationSummary = this.summarizeAllocations(input.allocations);
    if (
      (allocationSummary.netUsedBySource.get("project_cash") ?? 0n) >
      projectCashSourceAmountCents
    ) {
      throw new ConflictException("项目自有资金占用超过当前确认资金来源");
    }
    const quotaBySource = new Map(input.quotas.map((quota) => {
      const amountCents = dbMoneyToBigInt(quota.amountCents, "项目垫资额度");
      if (amountCents <= 0n) {
        throw new ConflictException("项目垫资额度金额必须大于 0");
      }
      return [this.financingSourceKey(quota.id), {
        amountCents,
        status: quota.status
      }] as const;
    }));
    for (const [sourceKey, netUsedAmountCents] of allocationSummary.netUsedBySource) {
      if (sourceKey === "project_cash") continue;
      const quota = quotaBySource.get(sourceKey);
      if (!quota) {
        throw new ConflictException("项目垫资额度资金账本引用了不存在的额度");
      }
      if (quota.status !== "approved" && quota.status !== "terminated") {
        throw new ConflictException("项目垫资额度资金账本引用了未批准额度");
      }
      if (netUsedAmountCents > quota.amountCents) {
        throw new ConflictException("项目垫资额度占用超过批准金额");
      }
    }
    return { projectCashSourceAmountCents, allocationSummary };
  }

  async allocateExecution(
    tx: Prisma.TransactionClient,
    input: AllocateProjectFundingInput
  ): Promise<FundingAllocationResult> {
    this.assertAllocationInput(input);
    const existing = await tx.projectFundingAllocation.findMany({
      where: {
        executionType: input.executionType,
        executionId: input.executionId,
        ...(input.executionAllocationLineId
          ? { executionAllocationLineId: input.executionAllocationLineId }
          : {})
      },
      orderBy: [{ direction: "asc" }, { sourceKey: "asc" }]
    });
    if (existing.length) {
      return this.replayResult(existing, input);
    }

    await this.lockActiveProject(tx, input.projectId);
    const quotas = await this.lockAvailableQuotas(tx, input.projectId);
    const {
      projectCashSourceAmountCents: projectCashReceipts,
      allocationSummary: { netUsedBySource }
    } = await this.assertPersistedProjectFundingLedgerCoverage(tx, input.projectId);
    const allocations = this.planAllocation(
      input.amountCents,
      projectCashReceipts,
      netUsedBySource,
      quotas,
      (availableCents) =>
        `项目可用资金不足，当前最多可实际支付 ${availableCents} 分`
    );

    const expected = input.expectedAllocations;
    if (
      expected &&
      (expected.length !== allocations.length ||
        expected.some((row, index) => {
          const planned = allocations[index];
          return !planned ||
            row.sourceType !== planned.sourceType ||
            row.sourceId !== planned.sourceId ||
            row.amountCents !== planned.amountCents;
        }))
    ) {
      throw new ConflictException("项目资金来源已变化，请刷新后重新提交");
    }

    const materializedAllocations: FundingAllocationFact[] = allocations.map(
      (allocation, index) => ({
        id: expected?.[index]?.id ?? randomUUID(),
        ...allocation
      })
    );
    await tx.projectFundingAllocation.createMany({
      data: materializedAllocations.map((allocation) => ({
        id: allocation.id,
        projectId: input.projectId,
        executionType: input.executionType,
        executionId: input.executionId,
        businessType: input.businessType,
        businessId: input.businessId,
        sourceType: allocation.sourceType,
        sourceKey: allocation.sourceId
          ? this.financingSourceKey(allocation.sourceId)
          : "project_cash",
        sourceId: allocation.sourceId,
        direction: "debit",
        amountCents: allocation.amountCents,
        occurredAt: input.occurredAt,
        createdByUserId: input.actorUserId,
        executionAllocationLineId: input.executionAllocationLineId,
        reversalKey: "original"
      }))
    });

    return this.result("allocated", materializedAllocations);
  }

  async reverseExecution(
    tx: Prisma.TransactionClient,
    input: ReverseProjectFundingInput
  ): Promise<FundingAllocationResult> {
    const reversalKey = input.reversalKey.trim();
    const reason = input.reason.trim();
    if (!reversalKey || reversalKey === "original" || !reason) {
      throw new BadRequestException("资金更正编号和原因不能为空");
    }
    if (input.amountCents !== undefined && input.amountCents <= 0n) {
      throw new BadRequestException("资金更正金额必须大于 0");
    }
    await this.lockActiveProject(tx, input.projectId);
    const allocations = await tx.projectFundingAllocation.findMany({
      where: {
        executionType: input.executionType,
        executionId: input.executionId
      },
      orderBy: [{ direction: "asc" }, { sourceKey: "asc" }]
    });
    const debits = allocations.filter(
      (row) => row.direction === "debit" && row.reversalKey === "original"
    );
    if (!debits.length || debits.some((row) => row.projectId !== input.projectId)) {
      throw new BadRequestException("未找到可更正的原始项目资金分配");
    }
    const existingCredits = allocations.filter(
      (row) => row.direction === "credit" && row.reversalKey === reversalKey
    );
    if (existingCredits.length) {
      const existingAmountCents = existingCredits.reduce(
        (total, row) =>
          total + dbMoneyToBigInt(row.amountCents, "项目资金反向分配金额"),
        0n
      );
      if (
        existingCredits.some((row) => row.projectId !== input.projectId) ||
        (input.amountCents !== undefined &&
          existingAmountCents !== input.amountCents)
      ) {
        throw new ConflictException("资金更正编号已用于其他金额或项目");
      }
      return this.result("replayed", this.facts(existingCredits));
    }

    const creditedByDebitId = new Map<string, bigint>();
    for (const credit of allocations) {
      if (credit.direction !== "credit" || !credit.reversalOfAllocationId) {
        continue;
      }
      creditedByDebitId.set(
        credit.reversalOfAllocationId,
        (creditedByDebitId.get(credit.reversalOfAllocationId) ?? 0n) +
          dbMoneyToBigInt(credit.amountCents, "项目资金反向分配金额")
      );
    }
    const debitAvailability = debits.map((debit) => ({
        debit,
        availableCents:
          dbMoneyToBigInt(debit.amountCents, "项目资金原始分配金额") -
          (creditedByDebitId.get(debit.id) ?? 0n)
      }));
    if (debitAvailability.some(({ availableCents }) => availableCents < 0n)) {
      throw new ConflictException("项目资金反向分配累计已超过原执行");
    }
    const availableDebits = debitAvailability
      .filter(({ availableCents }) => availableCents > 0n)
      .sort((left, right) => {
        const leftCash = left.debit.sourceType === "project_cash" ? 1 : 0;
        const rightCash = right.debit.sourceType === "project_cash" ? 1 : 0;
        return (
          leftCash - rightCash ||
          right.debit.sourceKey.localeCompare(left.debit.sourceKey)
        );
      });
    const availableTotalCents = availableDebits.reduce(
      (total, row) => total + row.availableCents,
      0n
    );
    const targetAmountCents = input.amountCents ?? availableTotalCents;
    if (targetAmountCents > availableTotalCents || targetAmountCents === 0n) {
      throw new BadRequestException(
        `资金更正金额超过原执行尚可冲销金额 ¥${formatMoneyCentsAsYuan(availableTotalCents)}，请核对后重新填写`
      );
    }
    let remainingCents = targetAmountCents;
    const plannedCredits: Array<{
      debit: FundingAllocationRow;
      amountCents: bigint;
    }> = [];
    for (const row of availableDebits) {
      if (remainingCents === 0n) break;
      const amountCents =
        row.availableCents >= remainingCents
          ? remainingCents
          : row.availableCents;
      plannedCredits.push({ debit: row.debit, amountCents });
      remainingCents -= amountCents;
    }

    const materializedCredits = plannedCredits.map(({ debit, amountCents }) => ({
      id: randomUUID(),
      debit,
      amountCents
    }));
    await tx.projectFundingAllocation.createMany({
      data: materializedCredits.map(({ id, debit, amountCents }) => ({
        id,
        projectId: debit.projectId,
        executionType: debit.executionType,
        executionId: debit.executionId,
        businessType: debit.businessType,
        businessId: debit.businessId,
        sourceType: debit.sourceType,
        sourceKey: debit.sourceKey,
        sourceId: debit.sourceId,
        direction: "credit",
        amountCents,
        occurredAt: input.occurredAt ?? new Date(),
        createdByUserId: input.actorUserId,
        reversalOfAllocationId: debit.id,
        reversalKey,
        reason
      }))
    });
    return this.result(
      "allocated",
      materializedCredits.map(({ id, debit, amountCents }) => ({
        id,
        sourceType: debit.sourceType as FundingSourceType,
        sourceId: debit.sourceId,
        amountCents
      }))
    );
  }

  async reverseSharedExecutionAllocation(
    tx: Prisma.TransactionClient,
    input: ReverseSharedProjectFundingInput
  ): Promise<FundingAllocationFact> {
    if (input.amountCents <= 0n) {
      throw new BadRequestException("项目资金反向分配金额必须大于 0");
    }
    await this.lockActiveProject(tx, input.projectId);
    const originals = await tx.$queryRaw<FundingAllocationRow[]>(Prisma.sql`
      SELECT *
      FROM "ProjectFundingAllocation"
      WHERE "id" = ${input.originalAllocationId}
        AND "direction" = 'debit'
        AND "executionAllocationLineId" IS NOT NULL
      FOR UPDATE
    `);
    const original = originals[0];
    if (
      !original ||
      original.projectId !== input.projectId ||
      original.businessType !== input.businessType ||
      original.businessId !== input.businessId
    ) {
      throw new ConflictException("原项目资金分配与反向执行不一致");
    }
    const alreadyReversed = await tx.projectFundingAllocation.aggregate({
      where: { reversalOfAllocationId: original.id },
      _sum: { amountCents: true }
    });
    if ((alreadyReversed._sum.amountCents ?? 0n) + input.amountCents > original.amountCents) {
      throw new ConflictException("项目资金反向分配累计超过原始占用");
    }
    await tx.projectFundingAllocation.create({
      data: {
        id: input.id,
        projectId: input.projectId,
        executionType: "fund_execution",
        executionId: input.executionId,
        businessType: input.businessType,
        businessId: input.businessId,
        sourceType: original.sourceType,
        sourceKey: original.sourceKey,
        sourceId: original.sourceId,
        direction: "credit",
        amountCents: input.amountCents,
        occurredAt: input.occurredAt,
        createdByUserId: input.actorUserId,
        executionAllocationLineId: input.executionAllocationLineId,
        reversalOfAllocationId: original.id,
        reversalKey: input.reversalKey,
        reason: input.reason
      }
    });
    return {
      id: input.id,
      sourceType: original.sourceType as FundingSourceType,
      sourceId: original.sourceId,
      amountCents: input.amountCents
    };
  }

  summarizeAllocations(
    rows: readonly FundingAllocationRow[]
  ): ProjectFundingAllocationSummary {
    const debitBySource = new Map<string, bigint>();
    const creditBySource = new Map<string, bigint>();
    const debitById = new Map<string, FundingAllocationRow>();
    for (const row of rows) {
      const amountCents = dbMoneyToBigInt(row.amountCents, "项目资金分配金额");
      if (amountCents <= 0n || (row.direction !== "debit" && row.direction !== "credit")) {
        throw new ConflictException("项目资金分配账本存在无效金额或方向");
      }
      if (
        (row.sourceType === "project_cash" &&
          (row.sourceKey !== "project_cash" || row.sourceId !== null)) ||
        (row.sourceType === "financing_quota" &&
          (!row.sourceId || row.sourceKey !== this.financingSourceKey(row.sourceId))) ||
        (row.sourceType !== "project_cash" && row.sourceType !== "financing_quota")
      ) {
        throw new ConflictException("项目资金分配账本存在无效资金来源");
      }
      if (row.direction === "debit") {
        if (row.reversalOfAllocationId !== null || row.reversalKey !== "original") {
          throw new ConflictException("项目资金分配账本存在无效原始占用");
        }
        debitById.set(row.id, row);
      }
      const target = row.direction === "debit" ? debitBySource : creditBySource;
      target.set(row.sourceKey, (target.get(row.sourceKey) ?? 0n) + amountCents);
    }
    const creditedByDebitId = new Map<string, bigint>();
    for (const credit of rows.filter((row) => row.direction === "credit")) {
      if (!credit.reversalOfAllocationId || credit.reversalKey === "original") {
        throw new ConflictException("项目资金分配账本存在无效冲销记录");
      }
      const debit = debitById.get(credit.reversalOfAllocationId);
      if (!debit) {
        throw new ConflictException("项目资金分配账本冲销金额超过原始占用");
      }
      if (
        credit.projectId !== debit.projectId ||
        (!credit.executionAllocationLineId &&
          (credit.executionType !== debit.executionType ||
            credit.executionId !== debit.executionId)) ||
        credit.businessType !== debit.businessType ||
        credit.businessId !== debit.businessId ||
        credit.sourceType !== debit.sourceType ||
        credit.sourceKey !== debit.sourceKey ||
        credit.sourceId !== debit.sourceId
      ) {
        throw new ConflictException("项目资金分配账本冲销记录与原始占用不一致");
      }
      const credited =
        (creditedByDebitId.get(debit.id) ?? 0n) +
        dbMoneyToBigInt(credit.amountCents, "项目资金分配金额");
      if (credited > dbMoneyToBigInt(debit.amountCents, "项目资金分配金额")) {
        throw new ConflictException("项目资金分配账本冲销金额超过原始占用");
      }
      creditedByDebitId.set(debit.id, credited);
    }
    const sourceKeys = new Set([...debitBySource.keys(), ...creditBySource.keys()]);
    const netUsedBySource = new Map<string, bigint>();
    for (const sourceKey of sourceKeys) {
      const netUsed =
        (debitBySource.get(sourceKey) ?? 0n) -
        (creditBySource.get(sourceKey) ?? 0n);
      if (netUsed < 0n) {
        throw new ConflictException("项目资金分配账本冲销金额超过原始占用");
      }
      netUsedBySource.set(sourceKey, netUsed);
    }
    return { debitBySource, creditBySource, netUsedBySource };
  }

  private async lockActiveProject(
    tx: Prisma.TransactionClient,
    projectId: string
  ) {
    const projects = await tx.$queryRaw<
      Array<{ id: string; isActive: boolean }>
    >(Prisma.sql`
      SELECT "id", "isActive"
      FROM "Project"
      WHERE "id" = ${projectId}
      FOR UPDATE
    `);
    if (!projects[0]?.isActive) {
      throw new BadRequestException("项目不存在或已停用，不能登记实际付款");
    }
  }

  private lockAvailableQuotas(
    tx: Prisma.TransactionClient,
    projectId: string
  ) {
    return tx.$queryRaw<Array<{ id: string; amountCents: bigint }>>(Prisma.sql`
      SELECT "id", "amountCents"
      FROM "ProjectFinancingQuota"
      WHERE "projectId" = ${projectId}
        AND "status" = 'approved'
        AND ("validUntil" IS NULL OR "validUntil" >= CURRENT_TIMESTAMP)
      ORDER BY "validUntil" ASC NULLS LAST, "id" ASC
      FOR UPDATE
    `);
  }

  private replayResult(
    rows: FundingAllocationRow[],
    input: AllocateProjectFundingInput
  ): FundingAllocationResult {
    const debits = rows.filter(
      (row) => row.direction === "debit" && row.reversalKey === "original"
    );
    const total = debits.reduce(
      (sum, row) => sum + dbMoneyToBigInt(row.amountCents, "项目资金分配金额"),
      0n
    );
    if (
      !debits.length ||
      total !== input.amountCents ||
      debits.some((row) =>
        row.projectId !== input.projectId ||
        row.businessType !== input.businessType ||
        row.businessId !== input.businessId ||
        (input.executionAllocationLineId !== undefined &&
          row.executionAllocationLineId !== input.executionAllocationLineId)
      )
    ) {
      throw new ConflictException("同一实付编号已绑定不同的项目资金事实");
    }
    return this.result("replayed", this.facts(debits));
  }

  private facts(rows: FundingAllocationRow[]): FundingAllocationFact[] {
    return rows.map((row) => ({
      id: row.id,
      sourceType: row.sourceType as FundingSourceType,
      sourceId: row.sourceId,
      amountCents: row.amountCents
    }));
  }

  private result(
    kind: "allocated" | "replayed",
    allocations: FundingAllocationFact[]
  ): FundingAllocationResult {
    return {
      kind,
      projectCashAmountCents: allocations
        .filter((row) => row.sourceType === "project_cash")
        .reduce((sum, row) => sum + row.amountCents, 0n),
      financingQuotaAmountCents: allocations
        .filter((row) => row.sourceType === "financing_quota")
        .reduce((sum, row) => sum + row.amountCents, 0n),
      allocations
    };
  }

  private planAllocation(
    amountCents: bigint,
    projectCashSourceAmountCents: bigint,
    netUsedBySource: ReadonlyMap<string, bigint>,
    quotas: readonly Readonly<{ id: string; amountCents: bigint }>[],
    insufficientMessage: (availableCents: bigint) => string = () =>
      "项目可用资金不足，不能完成本次正式分配"
  ): readonly FundingAllocationPlan[] {
    let remaining = amountCents;
    const allocations: FundingAllocationPlan[] = [];
    const projectCashAvailable =
      projectCashSourceAmountCents - (netUsedBySource.get("project_cash") ?? 0n);
    let availableQuotaCents = 0n;
    if (projectCashAvailable > 0n) {
      const amount = projectCashAvailable >= remaining ? remaining : projectCashAvailable;
      allocations.push({ sourceType: "project_cash", sourceId: null, amountCents: amount });
      remaining -= amount;
    }
    for (const quota of quotas) {
      if (remaining === 0n) break;
      const sourceKey = this.financingSourceKey(quota.id);
      const available =
        dbMoneyToBigInt(quota.amountCents, "项目垫资额度") -
        (netUsedBySource.get(sourceKey) ?? 0n);
      if (available < 0n) {
        throw new ConflictException("项目垫资额度占用超过批准金额");
      }
      availableQuotaCents += available;
      if (available === 0n) continue;
      const amount = available >= remaining ? remaining : available;
      allocations.push({
        sourceType: "financing_quota",
        sourceId: quota.id,
        amountCents: amount
      });
      remaining -= amount;
    }
    if (remaining > 0n) {
      throw new BadRequestException(
        insufficientMessage(projectCashAvailable + availableQuotaCents)
      );
    }
    return allocations;
  }

  private assertAllocationInput(input: AllocateProjectFundingInput) {
    if (
      !input.projectId.trim() ||
      !input.executionId.trim() ||
      !input.businessType.trim() ||
      !input.businessId.trim() ||
      !input.actorUserId.trim() ||
      input.amountCents <= 0n ||
      Number.isNaN(input.occurredAt.getTime())
    ) {
      throw new BadRequestException("项目资金分配参数不完整");
    }
  }

  private financingSourceKey(quotaId: string) {
    return `financing_quota:${quotaId}`;
  }

}
