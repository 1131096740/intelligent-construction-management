import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import {
  chinaDateOnly,
  requiredPastChinaDate,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import { acquireFileBusinessBindingTransactionLock } from "../file/file-business-binding";
import { FileService } from "../file/file.service";
import {
  uploadMultipartPrivateFile,
  type DiskOrMemoryUploadedFile
} from "../file/uploaded-file";
import {
  evaluatePostOpeningReceiptReversal,
  findDescendantSourceBatchIds,
  hasSubsequentConfirmedCorrection,
  POST_OPENING_CORRECTION_BLOCKED_MESSAGE
} from "../fund-account/fund-source-batch-occupancy";
import { BankFeeService } from "../fund-account/bank-fee.service";
import {
  mapBankFeeAllocationsAcrossBatchLineage,
  parseOptionalAttachedBankFeeCents
} from "../fund-account/bank-fee-validation";
import { parseMoneyCentsInput } from "../money/decimal-money";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import {
  assertPaymentExecutionAuthority,
  paymentExecutionAuditMetadata,
  resolveCompanyExecutionCapability
} from "../payment/payment-execution-authority";
import {
  afterVoidRemainingCommitted,
  assertVoidRemainingAuthority,
  finalizeVoidRemainingSideEffects,
  validateVoidRemainingInputs
} from "../payment/payment-remaining-void.helper";
import {
  availableRegisteredBalance,
  RegisteredBalanceDecimal
} from "../payment/registered-payment-funding";
import { lockActiveProjectForUpdate } from "../master-data/master-data-lifecycle";
import { assertPersistedProjectOwnCashNonNegative } from "../project/project-own-cash-coverage";
import { companyTransferRoles } from "./company-transfer.access";
import {
  lockCompanyTransfers,
  registeredExecutionTotals,
  resolveOriginalTransferDebtSides,
  transferTotals
} from "./company-transfer.domain";
import { readLegacyTransferDebt, transferRepaymentUsage } from "./company-transfer-legacy";
import type {
  ExecuteRegisteredCompanyTransferDto,
  ReverseRegisteredCompanyTransferExecutionDto,
  VoidCompanyTransferRemainingDto
} from "./dto/company-transfer.dto";

type Tx = Prisma.TransactionClient;

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function centsToDecimal(cents: bigint): Prisma.Decimal {
  return new RegisteredBalanceDecimal(cents.toString()).div(100);
}

export function decimalToCents(value: Prisma.Decimal): bigint {
  return BigInt(new RegisteredBalanceDecimal(value.toString()).mul(100).floor().toFixed(0));
}

function sourceScopeGroupKey(projectStatus: string, projectId: string | null): string {
  if (projectStatus === "project") return `project:${projectId ?? ""}`;
  return projectStatus;
}

function sourceScopeGroupLabel(
  projectStatus: string,
  projectName: string | null
): string {
  if (projectStatus === "project") return projectName?.trim() || "项目专款";
  if (projectStatus === "company_daily") return "公司日常";
  return "公司统筹 / 待归属";
}

export interface CompanyTransferAvailableSourceItem {
  id: string;
  lineNo: number;
  sourceStatus: string;
  sourceName: string | null;
  projectStatus: string;
  projectId: string | null;
  projectName: string | null;
  amountYuan: string;
  amountCents: string;
  availableCents: string;
}

function buildAvailableSourceGroups(
  sources: readonly CompanyTransferAvailableSourceItem[],
  preferredProjectId?: string | null
) {
  const byKey = new Map<
    string,
    {
      groupKey: string;
      projectStatus: "project" | "pending" | "company_daily";
      projectId: string | null;
      projectName: string | null;
      label: string;
      availableCentsBig: bigint;
      minLineNo: number;
      batches: CompanyTransferAvailableSourceItem[];
    }
  >();

  for (const batch of sources) {
    const status = (
      batch.projectStatus === "project" || batch.projectStatus === "company_daily"
        ? batch.projectStatus
        : "pending"
    ) as "project" | "pending" | "company_daily";
    const normalizedProjectId = status === "project" ? (batch.projectId ?? null) : null;
    const key = sourceScopeGroupKey(status, normalizedProjectId);
    const cents = BigInt(batch.availableCents);
    const existing = byKey.get(key);
    if (existing) {
      existing.availableCentsBig += cents;
      existing.minLineNo = Math.min(existing.minLineNo, batch.lineNo);
      existing.batches.push(batch);
    } else {
      byKey.set(key, {
        groupKey: key,
        projectStatus: status,
        projectId: normalizedProjectId,
        projectName: status === "project" ? batch.projectName : null,
        label: sourceScopeGroupLabel(status, batch.projectName),
        availableCentsBig: cents,
        minLineNo: batch.lineNo,
        batches: [batch]
      });
    }
  }

  const orderRank = (g: { projectStatus: string; projectId: string | null }) => {
    if (preferredProjectId && g.projectStatus === "project" && g.projectId === preferredProjectId) {
      return 0;
    }
    if (g.projectStatus === "project") return 1;
    if (g.projectStatus === "pending") return 2;
    return 3;
  };

  return [...byKey.values()]
    .sort((a, b) => {
      const rankDiff = orderRank(a) - orderRank(b);
      if (rankDiff !== 0) return rankDiff;
      return a.minLineNo - b.minLineNo || a.groupKey.localeCompare(b.groupKey);
    })
    .map((group) => ({
      groupKey: group.groupKey,
      projectStatus: group.projectStatus,
      projectId: group.projectId,
      projectName: group.projectName,
      label: group.label,
      availableYuan: centsToDecimal(group.availableCentsBig).toFixed(4),
      availableCents: group.availableCentsBig.toString(),
      batchCount: group.batches.length,
      batches: group.batches
    }));
}

@Injectable()
export class CompanyTransferRegisteredExecutionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly replay: OperatingSourceReplayService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly bankFees?: BankFeeService
  ) {}

  async getContext(actorId: string, transferId: string) {
    return this.prisma.$transaction(async (tx) => {
      const globalRoles = (await companyTransferRoles(tx, actorId)) as RoleKey[];
      const capability = resolveCompanyExecutionCapability(globalRoles);
      if (!capability.canExecute || !capability.executionMode) {
        throw new ForbiddenException("只有公司出纳或财务主管可以读取公司间互转实付账户信息");
      }

      const transfer = await tx.companyTransfer.findUnique({
        where: { id: transferId },
        include: {
          registeredExecutions: {
            select: { id: true, status: true, amountCents: true }
          }
        }
      });
      if (!transfer) throw new NotFoundException("公司互转申请不存在");
      if (transfer.protocolVersion !== 2) {
        throw new ConflictException("历史旧版公司互转不适用新版资金账户联动实付");
      }

      const { confirmed } = registeredExecutionTotals(transfer.registeredExecutions);
      const effectiveApprovedCents = transfer.amountCents - (transfer.voidedRemainingAmountCents ?? 0n);
      const remainingCents = effectiveApprovedCents > confirmed ? effectiveApprovedCents - confirmed : 0n;

      const parties = (transfer.frozenParties ?? {}) as {
        source?: { name?: string };
        destination?: { name?: string };
      };
      const [source, destination] = await Promise.all([
        this.readAccountSnapshot(tx, transfer.sourceCompanyId, parties.source?.name, transfer.sourceProjectId),
        this.readAccountSnapshot(tx, transfer.destinationCompanyId, parties.destination?.name, transfer.destinationProjectId)
      ]);

      const minPaidOn =
        source.asOfDate && destination.asOfDate
          ? source.asOfDate >= destination.asOfDate
            ? source.asOfDate
            : destination.asOfDate
          : (source.asOfDate ?? destination.asOfDate ?? null);

      const executeMode = capability.executionMode;
      return {
        transferId: transfer.id,
        code: transfer.code,
        kind: transfer.kind,
        protocolVersion: transfer.protocolVersion,
        status: transfer.status,
        amountCents: transfer.amountCents.toString(),
        executedCents: confirmed.toString(),
        remainingCents: remainingCents.toString(),
        executeMode,
        requiresDirectorProxyReason: capability.requiresDirectorProxyReason,
        minPaidOn,
        source,
        destination
      };
    });
  }

  async uploadVoucherFile(
    actorId: string,
    transferId: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey?: string
  ) {
    if (!file) throw new BadRequestException("请选择要上传的银行回单文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");

    await this.prisma.$transaction(async (tx) => {
      const globalRoles = (await companyTransferRoles(tx, actorId)) as RoleKey[];
      if (!resolveCompanyExecutionCapability(globalRoles).canExecute) {
        throw new ForbiddenException("只有公司出纳或财务主管可以上传公司间互转银行回单");
      }
      const transfer = await tx.companyTransfer.findUnique({
        where: { id: transferId },
        select: { id: true, protocolVersion: true, status: true }
      });
      if (!transfer) throw new NotFoundException("公司互转申请不存在");
      if (transfer.protocolVersion !== 2) {
        throw new ConflictException("历史旧版公司互转不支持新版银行回单直传");
      }
      if (transfer.status !== "approved") {
        throw new ConflictException("公司互转审批全部通过后才能上传实付回单");
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async execute(
    actorId: string,
    transferId: string,
    input: ExecuteRegisteredCompanyTransferDto
  ) {
    if (!input || !input.idempotencyKey?.trim() || !input.voucherFileId?.trim()) {
      throw new BadRequestException("请完整填写实付日期、金额、来源批次并上传银行回单");
    }
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(input.paidOn)) {
      throw new BadRequestException("实际转账日期格式须为 YYYY-MM-DD");
    }
    requiredPastChinaDate(input.paidOn, "实际转账日期");

    const amountCents = parseMoneyCentsInput(input.amountCents, "本次实付金额", "本次实付金额必须大于 0，请填写有效金额（元）");
    if (amountCents <= 0n) {
      throw new BadRequestException("本次实付金额必须大于零");
    }

    const hasManualSourceAllocations = Array.isArray(input.sourceAllocations) && input.sourceAllocations.length > 0;
    const hasProjectAllocations = Array.isArray(input.projectAllocations) && input.projectAllocations.length > 0;
    if (hasManualSourceAllocations && hasProjectAllocations) {
      throw new BadRequestException("不能同时提交按项目分摊和按明细批次分摊，请只选择一种方式");
    }
    if (!hasManualSourceAllocations && !hasProjectAllocations) {
      throw new BadRequestException("请至少选择一个转出资金来源项目或批次");
    }

    let sortedManualAllocations: Array<{ sourceBatchId: string; amountCents: bigint }> = [];
    let sortedProjectAllocations: Array<{
      groupKey: string;
      projectStatus: "project" | "pending" | "company_daily";
      projectId: string | null;
      amountCents: bigint;
    }> = [];

    if (hasManualSourceAllocations) {
      const allocations = input.sourceAllocations!.map((line) => {
        const batchId = typeof line?.sourceBatchId === "string" ? line.sourceBatchId.trim() : "";
        if (!batchId) throw new BadRequestException("资金来源批次标识无效");
        const cents = parseMoneyCentsInput(line.amountCents, "来源分摊金额", "来源分摊金额必须大于 0，请填写有效金额（元）");
        if (cents <= 0n) throw new BadRequestException("每条资金来源分摊金额必须大于零");
        return { sourceBatchId: batchId, amountCents: cents };
      });
      if (new Set(allocations.map((item) => item.sourceBatchId)).size !== allocations.length) {
        throw new BadRequestException("同一资金来源批次不能重复选择");
      }
      const allocSum = allocations.reduce((sum, item) => sum + item.amountCents, 0n);
      if (allocSum !== amountCents) {
        throw new BadRequestException("各资金来源分摊金额合计必须等于本次实付金额");
      }
      sortedManualAllocations = [...allocations].sort((a, b) =>
        a.sourceBatchId.localeCompare(b.sourceBatchId)
      );
    } else {
      const projAllocs = input.projectAllocations!.map((line) => {
        const status = line?.projectStatus;
        if (status !== "project" && status !== "pending" && status !== "company_daily") {
          throw new BadRequestException("资金归属类别无效");
        }
        const projectId = status === "project" ? (line.projectId?.trim() || null) : null;
        if (status === "project" && !projectId) {
          throw new BadRequestException("按项目分摊时必须指定归属项目");
        }
        const cents = parseMoneyCentsInput(line.amountCents, "项目来源分摊金额", "项目来源分摊金额必须大于 0，请填写有效金额（元）");
        if (cents <= 0n) throw new BadRequestException("每项资金来源分摊金额必须大于零");
        return {
          groupKey: sourceScopeGroupKey(status, projectId),
          projectStatus: status,
          projectId,
          amountCents: cents
        };
      });
      if (new Set(projAllocs.map((item) => item.groupKey)).size !== projAllocs.length) {
        throw new BadRequestException("同一资金归属项目不能重复选择");
      }
      const allocSum = projAllocs.reduce((sum, item) => sum + item.amountCents, 0n);
      if (allocSum !== amountCents) {
        throw new BadRequestException("各项目资金来源分摊金额合计必须等于本次实付金额");
      }
      sortedProjectAllocations = [...projAllocs].sort((a, b) =>
        a.groupKey.localeCompare(b.groupKey)
      );
    }

    const idempotencyKey = input.idempotencyKey.trim();
    const voucherFileId = input.voucherFileId.trim();
    const rawProxyReason = typeof input.directorProxyReason === "string" ? input.directorProxyReason.trim() : undefined;
    const voidRemainingAfterPayment = input.voidRemainingAfterPayment === true;
    const voidRemainingReason = typeof input.voidRemainingReason === "string" ? input.voidRemainingReason.trim() : "";
    if (voidRemainingAfterPayment && (voidRemainingReason.length < 2 || voidRemainingReason.length > 500)) {
      throw new BadRequestException("勾选作废剩余待转额度时，请填写作废原因（2-500字）");
    }
    const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);
    if (bankFeeCents === 0n && input.feeSourceAllocations?.length) {
      throw new BadRequestException("未填写随单银行手续费时无需指定手续费资金来源分摊");
    }

    const fingerprint = hash({
      action: "registered_execution",
      actorId,
      transferId,
      paidOn: input.paidOn,
      amountCents: amountCents.toString(),
      expectedSourceRegistrationId: input.expectedSourceRegistrationId,
      expectedDestinationRegistrationId: input.expectedDestinationRegistrationId,
      ...(hasManualSourceAllocations
        ? {
            sourceAllocations: sortedManualAllocations.map((item) => ({
              sourceBatchId: item.sourceBatchId,
              amountCents: item.amountCents.toString()
            }))
          }
        : {
            projectAllocations: sortedProjectAllocations.map((item) => ({
              groupKey: item.groupKey,
              amountCents: item.amountCents.toString()
            }))
          }),
      voucherFileId,
      directorProxyReason: rawProxyReason || null,
      ...(voidRemainingAfterPayment ? { voidRemainingAfterPayment: true, voidRemainingReason } : {}),
      ...(bankFeeCents > 0n
        ? {
            bankFeeCents: bankFeeCents.toString(),
            ...(input.feeSourceAllocations?.length
              ? {
                  feeSourceAllocations: [...input.feeSourceAllocations]
                    .map((line) => ({
                      sourceBatchId: line.sourceBatchId.trim(),
                      ...(line.amountYuan !== undefined ? { amountYuan: line.amountYuan.trim() } : {}),
                      ...(line.amountCents !== undefined ? { amountCents: line.amountCents.trim() } : {})
                    }))
                    .sort((a, b) => a.sourceBatchId.localeCompare(b.sourceBatchId))
                }
              : {})
          }
        : {})
    });

    // Pre-check authority & idempotency before password verification
    const preRoles = (await companyTransferRoles(this.prisma, actorId)) as RoleKey[];
    const authorityPre = await assertPaymentExecutionAuthority(
      this.prisma as unknown as Tx,
      {
        actorUserId: actorId,
        accountKind: "company",
        directorProxyReason: input.directorProxyReason,
        globalRoles: preRoles
      }
    );
    const priorPre = await this.prisma.registeredCompanyTransferExecution.findUnique({
      where: { idempotencyKey }
    });
    if (priorPre) {
      if (priorPre.executedByUserId !== actorId || priorPre.requestFingerprint !== fingerprint) {
        throw new ConflictException("操作凭据已用于另一笔公司互转实付，请核对原记录");
      }
      return this.formatExecutionResponse(priorPre);
    }

    const preparedPassword = await this.preparePassword(actorId, input.confirmationPassword);

    const execResult = await withSerializableRetry(
      this.prisma,
      async (tx) => {
        await this.assertPasswordInTx(tx, actorId, preparedPassword);

        const globalRoles = (await companyTransferRoles(tx, actorId)) as RoleKey[];
        const authority = await assertPaymentExecutionAuthority(tx, {
          actorUserId: actorId,
          accountKind: "company",
          directorProxyReason: input.directorProxyReason,
          globalRoles
        });
        if (authority.mode !== authorityPre.mode) {
          throw new ConflictException("当前操作岗位已变化，请刷新页面后重试");
        }

        const transferInitial = await tx.companyTransfer.findUnique({
          where: { id: transferId }
        });
        if (!transferInitial) throw new NotFoundException("公司互转申请不存在");

        await this.lockProjectsAndTransfers(tx, [
          transferInitial.sourceProjectId,
          transferInitial.destinationProjectId
        ]);

        const prior = await tx.registeredCompanyTransferExecution.findUnique({
          where: { idempotencyKey }
        });
        if (prior) {
          if (prior.executedByUserId !== actorId || prior.requestFingerprint !== fingerprint) {
            throw new ConflictException("操作凭据已用于另一笔公司互转实付，请核对原记录");
          }
          return { response: this.formatExecutionResponse(prior), didVoidRemaining: false };
        }

        const transfer = await tx.companyTransfer.findUniqueOrThrow({
          where: { id: transferId }
        });
        if (transfer.protocolVersion !== 2) {
          throw new ConflictException("历史旧版公司互转不适用新版资金账户联动实付");
        }
        if (transfer.status !== "approved") {
          throw new ConflictException("公司互转须在财务主管与董事长/总经理全部审批通过后才能登记实付");
        }

        const [sourceAccount, destinationAccount] = await Promise.all([
          tx.registeredFundAccount.findFirst({
            where: { kind: "company", companyEntityId: transfer.sourceCompanyId },
            include: { company: { select: { id: true, name: true, isActive: true } } }
          }),
          tx.registeredFundAccount.findFirst({
            where: { kind: "company", companyEntityId: transfer.destinationCompanyId },
            include: { company: { select: { id: true, name: true, isActive: true } } }
          })
        ]);
        if (!sourceAccount || !destinationAccount) {
          throw new ConflictException("转出或转入公司尚未建立资金账户期初余额登记，请先在资金账户完成核对");
        }
        if (sourceAccount.id === destinationAccount.id) {
          throw new BadRequestException("转出与转入资金账户不能相同");
        }

        await this.lockFundAccountsOrdered(tx, sourceAccount.id, destinationAccount.id);

        const [sourcePending, destinationPending] = await Promise.all([
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: sourceAccount.id, status: "pending_review" },
            select: { id: true }
          }),
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: destinationAccount.id, status: "pending_review" },
            select: { id: true }
          })
        ]);
        if (sourcePending || destinationPending) {
          throw new ConflictException("转出或转入资金账户存在待复核的余额核对更正，请先完成复核后再登记互转实付");
        }

        const [sourceCurrent, destinationCurrent, sourceLatest, destinationLatest] = await Promise.all([
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: sourceAccount.id, status: "confirmed" },
            orderBy: { version: "desc" },
            include: { sources: { orderBy: { lineNo: "asc" } } }
          }),
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: destinationAccount.id, status: "confirmed" },
            orderBy: { version: "desc" },
            include: { sources: { orderBy: { lineNo: "asc" } } }
          }),
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: sourceAccount.id },
            orderBy: { version: "desc" },
            select: { version: true }
          }),
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: destinationAccount.id },
            orderBy: { version: "desc" },
            select: { version: true }
          })
        ]);
        if (!sourceCurrent || sourceCurrent.balanceYuan === null || !sourceLatest) {
          throw new ConflictException("转出公司资金账户余额尚未核对，不能办理实付");
        }
        if (!destinationCurrent || destinationCurrent.balanceYuan === null || !destinationLatest) {
          throw new ConflictException("转入公司资金账户余额尚未核对，不能办理实付");
        }
        if (sourceCurrent.id !== input.expectedSourceRegistrationId) {
          throw new ConflictException("转出公司资金账户余额版本已变化，请刷新后重新选择来源批次");
        }
        if (destinationCurrent.id !== input.expectedDestinationRegistrationId) {
          throw new ConflictException("转入公司资金账户余额版本已变化，请刷新后重试");
        }
        if (input.paidOn < sourceCurrent.asOfDate || input.paidOn < destinationCurrent.asOfDate) {
          const minDate =
            sourceCurrent.asOfDate >= destinationCurrent.asOfDate
              ? sourceCurrent.asOfDate
              : destinationCurrent.asOfDate;
          throw new ConflictException(`实际转账日期不能早于双方资金账户最近核对基准日（${minDate}）`);
        }

        // Check approved capacity
        const existingExecutions = await tx.registeredCompanyTransferExecution.findMany({
          where: { transferId: transfer.id, status: "confirmed" },
          select: { amountCents: true }
        });
        const confirmedAlready = existingExecutions.reduce((sum, item) => sum + item.amountCents, 0n);
        const effectiveApprovedCents = transfer.amountCents - (transfer.voidedRemainingAmountCents ?? 0n);
        if (confirmedAlready + amountCents > effectiveApprovedCents) {
          throw new ConflictException("本次实付金额超过该公司互转单剩余批准额度");
        }

        // Re-verify original debt is still active and has sufficient remaining repayable balance
        if (transfer.kind === "repayment") {
          await this.assertOriginalDebtRepayableInTransaction(tx, transfer, amountCents, input.paidOn);
        }

        // Check available balance & source batch occupancy
        const amountYuan = centsToDecimal(amountCents);
        const availableSource = await availableRegisteredBalance(tx, sourceCurrent);
        if (
          !availableSource.balanceYuan ||
          availableSource.balanceYuan.lt(amountYuan) ||
          availableSource.heldTransferAllocations.some((hold) => hold.candidateSourceIds.length !== 1)
        ) {
          throw new ConflictException("转出公司资金账户当前可用余额不足或存在未明确归属的在途转款");
        }

        const blockedSourceIds = new Set(
          availableSource.pendingAllocations.flatMap((p) => p.candidateSourceIds)
        );
        const allocationByBatchId = new Map<string, bigint>();
        let sortedAllocations: Array<{ sourceBatchId: string; amountCents: bigint }>;

        if (hasManualSourceAllocations) {
          for (const line of sortedManualAllocations) {
            const availBatch = availableSource.sources.find((b) => b.id === line.sourceBatchId);
            const lineYuan = centsToDecimal(line.amountCents);
            if (
              !availBatch ||
              availBatch.amountYuan.lt(lineYuan) ||
              blockedSourceIds.has(line.sourceBatchId)
            ) {
              throw new ConflictException("所选转出资金来源批次可用余额不足或存在待核对占用");
            }
            allocationByBatchId.set(line.sourceBatchId, line.amountCents);
          }
          sortedAllocations = sortedManualAllocations;
        } else {
          // Deterministic FIFO split across underlying batches in each selected project/scope group
          const expanded: Array<{ sourceBatchId: string; amountCents: bigint }> = [];
          for (const projLine of sortedProjectAllocations) {
            const matchingBatches = availableSource.sources
              .filter(
                (b) =>
                  !blockedSourceIds.has(b.id) &&
                  b.amountYuan.gt(0) &&
                  b.projectStatus === projLine.projectStatus &&
                  (b.projectStatus === "project" ? b.projectId === projLine.projectId : true)
              )
              .sort((a, b) => a.lineNo - b.lineNo || a.id.localeCompare(b.id));
            let remaining = projLine.amountCents;
            for (const batch of matchingBatches) {
              if (remaining <= 0n) break;
              const usableCents = decimalToCents(batch.amountYuan);
              if (usableCents <= 0n) continue;
              const take = remaining < usableCents ? remaining : usableCents;
              expanded.push({ sourceBatchId: batch.id, amountCents: take });
              allocationByBatchId.set(batch.id, (allocationByBatchId.get(batch.id) ?? 0n) + take);
              remaining -= take;
            }
            if (remaining > 0n) {
              throw new ConflictException("所选项目资金来源合并可用余额不足或存在待核对占用");
            }
          }
          sortedAllocations = expanded.sort((a, b) =>
            a.sourceBatchId.localeCompare(b.sourceBatchId)
          );
        }

        // Verify bank receipt file binding
        await acquireFileBusinessBindingTransactionLock(tx);
        const voucherFile = await tx.fileObject.findUnique({
          where: { id: voucherFileId }
        });
        if (
          !voucherFile ||
          voucherFile.uploadedByUserId !== actorId ||
          voucherFile.storageStatus !== "active" ||
          !voucherFile.contentSha256 ||
          voucherFile.purgeReceiptId !== null ||
          voucherFile.supersedesFileObjectId !== null
        ) {
          throw new BadRequestException("请上传本人持有的有效银行回单文件");
        }
        const alreadyBoundVoucher = await tx.registeredCompanyTransferExecution.findFirst({
          where: { voucherFileId },
          select: { id: true }
        });
        if (alreadyBoundVoucher) {
          throw new ConflictException("该银行回单文件已绑定其他公司互转实付，不能重复使用");
        }

        const executionId = randomUUID();
        const now = new Date();
        const sourceCompanyName =
          sourceAccount.company?.name ??
          (transfer.frozenParties as { source?: { name?: string } })?.source?.name ??
          "转出公司";
        const destinationCompanyName =
          destinationAccount.company?.name ??
          (transfer.frozenParties as { destination?: { name?: string } })?.destination?.name ??
          "转入公司";

        const nextSourceBalance = new RegisteredBalanceDecimal(
          sourceCurrent.balanceYuan.toFixed(4)
        ).minus(amountYuan);
        const nextDestBalance = new RegisteredBalanceDecimal(
          destinationCurrent.balanceYuan.toFixed(4)
        ).plus(amountYuan);
        if (nextSourceBalance.lt(0)) {
          throw new ConflictException("扣减后转出账户余额不能小于零");
        }

        const sourceReg = await tx.fundAccountBalanceRegistration.create({
          data: {
            accountId: sourceAccount.id,
            previousRegistrationId: sourceCurrent.id,
            version: sourceLatest.version + 1,
            kind: "company_transfer_out",
            status: "confirmed",
            balanceYuan: nextSourceBalance,
            coveredExecutionIds: sourceCurrent.coveredExecutionIds,
            asOfDate: sourceCurrent.asOfDate,
            evidenceReference: transfer.code,
            reconciliationNote: `公司间互转转出至 ${destinationCompanyName}（${transfer.code}）`,
            reason: transfer.reason,
            idempotencyKey: `company-transfer-out:${executionId}`,
            payloadFingerprint: hash({ kind: "company_transfer_out", executionId, transferId: transfer.id }),
            createdByUserId: actorId,
            confirmedByUserId: actorId,
            confirmedAt: now
          }
        });

        const sourceBatchIdMap = new Map<string, string>();
        await tx.fundAccountSourceBatch.createMany({
          data: sourceCurrent.sources.map((batch) => {
            const nextBatchId = randomUUID();
            sourceBatchIdMap.set(batch.id, nextBatchId);
            const deductCents = allocationByBatchId.get(batch.id) ?? 0n;
            const nextAmount = new RegisteredBalanceDecimal(batch.amountYuan.toFixed(4)).minus(
              centsToDecimal(deductCents)
            );
            return {
              id: nextBatchId,
              registrationId: sourceReg.id,
              lineNo: batch.lineNo,
              amountYuan: nextAmount,
              sourceStatus: batch.sourceStatus,
              sourceName: batch.sourceName,
              projectStatus: batch.projectStatus,
              projectId: batch.projectId,
              previousSourceBatchId: batch.id
            };
          })
        });

        const destReg = await tx.fundAccountBalanceRegistration.create({
          data: {
            accountId: destinationAccount.id,
            previousRegistrationId: destinationCurrent.id,
            version: destinationLatest.version + 1,
            kind: "company_transfer_in",
            status: "confirmed",
            balanceYuan: nextDestBalance,
            coveredExecutionIds: destinationCurrent.coveredExecutionIds,
            asOfDate: destinationCurrent.asOfDate,
            evidenceReference: transfer.code,
            reconciliationNote: `公司间互转转入自 ${sourceCompanyName}（${transfer.code}）`,
            reason: transfer.reason,
            idempotencyKey: `company-transfer-in:${executionId}`,
            payloadFingerprint: hash({ kind: "company_transfer_in", executionId, transferId: transfer.id }),
            createdByUserId: actorId,
            confirmedByUserId: actorId,
            confirmedAt: now
          }
        });

        if (destinationCurrent.sources.length > 0) {
          await tx.fundAccountSourceBatch.createMany({
            data: destinationCurrent.sources.map((batch) => ({
              registrationId: destReg.id,
              lineNo: batch.lineNo,
              amountYuan: batch.amountYuan,
              sourceStatus: batch.sourceStatus,
              sourceName: batch.sourceName,
              projectStatus: batch.projectStatus,
              projectId: batch.projectId,
              previousSourceBatchId: batch.id
            }))
          });
        }

        const sourceBatchById = new Map(sourceCurrent.sources.map((b) => [b.id, b]));
        const maxDestLineNo = destinationCurrent.sources.reduce(
          (max, b) => (b.lineNo > max ? b.lineNo : max),
          0
        );
        const allocationRows: Array<{
          executionId: string;
          sourceBatchId: string;
          receivedSourceBatchId: string;
          amountCents: bigint;
        }> = [];
        const newReceivedBatches: Prisma.FundAccountSourceBatchCreateManyInput[] = [];

        // Merge same-project/same-scope allocations into a single destination source batch per execution
        const mergeGroups = new Map<
          string,
          Array<{ line: { sourceBatchId: string; amountCents: bigint }; srcBatch: (typeof sourceCurrent.sources)[number] }>
        >();
        for (const line of sortedAllocations) {
          const srcBatch = sourceBatchById.get(line.sourceBatchId)!;
          const mergeKey =
            transfer.kind === "storage"
              ? sourceScopeGroupKey(srcBatch.projectStatus, srcBatch.projectId)
              : "target";
          const bucket = mergeGroups.get(mergeKey);
          if (bucket) bucket.push({ line, srcBatch });
          else mergeGroups.set(mergeKey, [{ line, srcBatch }]);
        }

        let receivedIndex = 0;
        for (const groupItems of mergeGroups.values()) {
          receivedIndex += 1;
          const receivedBatchId = randomUUID();
          const groupTotalCents = groupItems.reduce((sum, item) => sum + item.line.amountCents, 0n);
          const groupYuan = centsToDecimal(groupTotalCents);
          if (transfer.kind === "storage") {
            const firstSrc = groupItems[0].srcBatch;
            if (groupItems.length === 1) {
              newReceivedBatches.push({
                id: receivedBatchId,
                registrationId: destReg.id,
                lineNo: maxDestLineNo + receivedIndex,
                amountYuan: groupYuan,
                sourceStatus: firstSrc.sourceStatus,
                sourceName: firstSrc.sourceName,
                projectStatus: firstSrc.projectStatus,
                projectId: firstSrc.projectId,
                previousSourceBatchId: null
              });
            } else {
              const allKnown = groupItems.every((item) => item.srcBatch.sourceStatus === "known");
              const mergedName = `公司互转转入（来自：${sourceCompanyName} · ${transfer.code} · 合并${groupItems.length}笔）`;
              newReceivedBatches.push({
                id: receivedBatchId,
                registrationId: destReg.id,
                lineNo: maxDestLineNo + receivedIndex,
                amountYuan: groupYuan,
                sourceStatus: allKnown ? "known" : "pending",
                sourceName: allKnown
                  ? (mergedName.length <= 120 ? mergedName : mergedName.slice(0, 120))
                  : null,
                projectStatus: firstSrc.projectStatus,
                projectId: firstSrc.projectId,
                previousSourceBatchId: null
              });
            }
          } else {
            const labelPrefix = transfer.kind === "loan" ? "公司互转借款" : "公司互转归还";
            const sourceName = `${labelPrefix}（来源：${sourceCompanyName}）`;
            newReceivedBatches.push({
              id: receivedBatchId,
              registrationId: destReg.id,
              lineNo: maxDestLineNo + receivedIndex,
              amountYuan: groupYuan,
              sourceStatus: "known",
              sourceName: sourceName.length <= 120 ? sourceName : sourceName.slice(0, 120),
              projectStatus: transfer.destinationProjectId ? "project" : "pending",
              projectId: transfer.destinationProjectId,
              previousSourceBatchId: null
            });
          }
          for (const item of groupItems) {
            allocationRows.push({
              executionId,
              sourceBatchId: item.line.sourceBatchId,
              receivedSourceBatchId: receivedBatchId,
              amountCents: item.line.amountCents
            });
          }
        }

        await tx.fundAccountSourceBatch.createMany({ data: newReceivedBatches });

        const execution = await tx.registeredCompanyTransferExecution.create({
          data: {
            id: executionId,
            transferId: transfer.id,
            sourceAccountId: sourceAccount.id,
            destinationAccountId: destinationAccount.id,
            sourcePreviousRegistrationId: sourceCurrent.id,
            sourceRegistrationId: sourceReg.id,
            destinationPreviousRegistrationId: destinationCurrent.id,
            destinationRegistrationId: destReg.id,
            amountCents,
            paidOn: input.paidOn,
            voucherFileId: voucherFile.id,
            voucherSha256: voucherFile.contentSha256,
            executedByUserId: actorId,
            executedAsDirectorProxy: authority.mode === "director_proxy",
            directorProxyReason: authority.directorProxyReason,
            status: "confirmed",
            idempotencyKey,
            requestFingerprint: fingerprint
          }
        });

        await tx.registeredCompanyTransferExecutionAllocation.createMany({
          data: allocationRows
        });

        let attachedBankFee: { id: string; code: string; amountCents: bigint; registrationId: string | null } | null = null;
        if (bankFeeCents > 0n) {
          if (!this.bankFees) {
            throw new ServiceUnavailableException("银行手续费记账服务暂不可用，请稍后重试");
          }
          const feeRecord = await this.bankFees.recordAttachedInTransaction(tx, {
            actorId,
            accountId: sourceAccount.id,
            expectedRegistrationId: sourceReg.id,
            sourceBusinessType: "company_transfer",
            sourceBusinessId: execution.id,
            sourceBusinessCodeSnapshot: transfer.code,
            bankFeeCents,
            openingTreatment: "post_opening_deduct",
            occurredOn: input.paidOn,
            feeSourceAllocations: mapBankFeeAllocationsAcrossBatchLineage(
              input.feeSourceAllocations,
              sourceBatchIdMap
            ),
            preferredSourceBatchIds: sortedAllocations.map(
              (line) => sourceBatchIdMap.get(line.sourceBatchId) ?? line.sourceBatchId
            ),
            idempotencyKey: `company-transfer-bank-fee:${idempotencyKey}`
          });
          if (feeRecord) {
            attachedBankFee = {
              id: feeRecord.id,
              code: feeRecord.code,
              amountCents: feeRecord.amountCents,
              registrationId: feeRecord.registrationId
            };
          }
        }

        // Project to Operating Ledger when project scope is involved
        if (transfer.sourceProjectId) {
          await assertPersistedProjectOwnCashNonNegative(tx, transfer.sourceProjectId);
          await this.replay.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId: transfer.sourceProjectId,
              sourceType: "company_transfer_event",
              sourceBusinessId: `v2:${execution.id}:out`
            },
            actorId
          );
        }
        if (transfer.destinationProjectId) {
          if (transfer.destinationProjectId !== transfer.sourceProjectId) {
            await assertPersistedProjectOwnCashNonNegative(
              tx,
              transfer.destinationProjectId
            );
          }
          await this.replay.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId: transfer.destinationProjectId,
              sourceType: "company_transfer_event",
              sourceBusinessId: `v2:${execution.id}:in`
            },
            actorId
          );
        }
        if (transfer.originalFundMovementRelationshipId) {
          const root = await tx.fundMovementRelationshipEntry.findUniqueOrThrow({
            where: { id: transfer.originalFundMovementRelationshipId }
          });
          const legs = await tx.fundMovementLeg.findMany({
            where: { movementId: root.movementId }
          });
          for (const leg of legs) {
            await this.replay.appendConfirmedSourceIfEnabledInTransaction(
              tx,
              {
                projectId: leg.projectId,
                sourceType: "company_transfer_event",
                sourceBusinessId: `v2:${execution.id}:relationship:${leg.id}`
              },
              actorId
            );
          }
        }

        const remainingAfterThis = effectiveApprovedCents - (confirmedAlready + amountCents);
        const didVoidRemaining =
          voidRemainingAfterPayment &&
          remainingAfterThis > 0n &&
          (transfer.voidedRemainingAmountCents ?? 0n) === 0n;
        if (didVoidRemaining) {
          await tx.companyTransfer.update({
            where: { id: transfer.id },
            data: {
              voidedRemainingAmountCents: remainingAfterThis,
              closedShortAt: now,
              closedShortByUserId: actorId,
              closedShortReason: voidRemainingReason
            }
          });
          await finalizeVoidRemainingSideEffects(tx, {
            audit: this.audit,
            actorUserId: actorId,
            domainAction: "company_transfer.remaining_voided",
            businessType: "company_transfer",
            businessId: transfer.id,
            code: transfer.code,
            projectId: transfer.sourceProjectId ?? transfer.destinationProjectId ?? null,
            originalApprovedCents: transfer.amountCents,
            paidCents: confirmedAlready + amountCents,
            voidedRemainingCents: remainingAfterThis,
            reason: voidRemainingReason,
            applicantUserId: transfer.applicantUserId,
            extraMetadata: {
              triggeredByExecutionId: execution.id,
              mode: "short_close_on_payment"
            }
          });
        }

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "company_transfer.registered_execution",
          businessType: "company_transfer",
          businessId: transfer.id,
          metadata: {
            executionId: execution.id,
            code: transfer.code,
            amountCents: amountCents.toString(),
            paidOn: input.paidOn,
            sourceAccountId: sourceAccount.id,
            destinationAccountId: destinationAccount.id,
            sourceRegistrationId: sourceReg.id,
            destinationRegistrationId: destReg.id,
            voucherFileId: voucherFile.id,
            executedAsDirectorProxy: authority.mode === "director_proxy",
            ...(didVoidRemaining
              ? { voidedRemainingAmountCents: remainingAfterThis.toString(), closedShortReason: voidRemainingReason }
              : {}),
            ...(attachedBankFee ? { attachedBankFee: { id: attachedBankFee.id, code: attachedBankFee.code, amountCents: attachedBankFee.amountCents.toString(), registrationId: attachedBankFee.registrationId } } : {}),
            ...paymentExecutionAuditMetadata(authority)
          }
        });

        return {
          response: this.formatExecutionResponse(execution),
          didVoidRemaining
        };
      },
      { timeout: 30_000, conflictMessage: "公司互转实付遇到并发变化，请刷新后重试" }
    );
    if (execResult.didVoidRemaining) {
      afterVoidRemainingCommitted();
    }
    return execResult.response;
  }

  async voidRemaining(
    actorId: string,
    transferId: string,
    input: VoidCompanyTransferRemainingDto
  ) {
    const { reason, confirmationPassword } = validateVoidRemainingInputs(input);

    const preRoles = (await companyTransferRoles(this.prisma, actorId)) as RoleKey[];
    await assertVoidRemainingAuthority(this.prisma as unknown as Tx, {
      actorUserId: actorId,
      channel: "company",
      globalRoles: preRoles
    });

    const preparedPassword = await this.preparePassword(actorId, confirmationPassword);

    const result = await withSerializableRetry(
      this.prisma,
      async (tx) => {
        await this.assertPasswordInTx(tx, actorId, preparedPassword);

        const globalRoles = (await companyTransferRoles(tx, actorId)) as RoleKey[];
        await assertVoidRemainingAuthority(tx, {
          actorUserId: actorId,
          channel: "company",
          globalRoles
        });

        const initial = await tx.companyTransfer.findUnique({
          where: { id: transferId }
        });
        if (!initial) throw new NotFoundException("公司互转申请不存在");

        await this.lockProjectsAndTransfers(tx, [
          initial.sourceProjectId,
          initial.destinationProjectId
        ]);

        const transfer = await tx.companyTransfer.findUniqueOrThrow({
          where: { id: transferId }
        });
        if (transfer.protocolVersion !== 2) {
          throw new ConflictException("历史旧版公司互转不支持作废剩余待转额度");
        }
        if (transfer.status !== "approved") {
          throw new ConflictException("仅已审批待转出的公司互转单可以作废未付余额");
        }
        if ((transfer.voidedRemainingAmountCents ?? 0n) > 0n || transfer.closedShortAt != null) {
          throw new ConflictException("该公司互转单已作废过剩余未付额度，无需重复操作");
        }

        const confirmedExecs = await tx.registeredCompanyTransferExecution.findMany({
          where: { transferId: transfer.id, status: "confirmed" },
          select: { amountCents: true }
        });
        const confirmedCents = confirmedExecs.reduce((sum, item) => sum + item.amountCents, 0n);
        const remainingCents = transfer.amountCents - confirmedCents;
        if (remainingCents <= 0n) {
          throw new ConflictException("该公司互转单已全部转出，无剩余额度可作废");
        }

        const now = new Date();
        const isZeroPaid = confirmedCents === 0n;
        const nextStatus = isZeroPaid ? "abandoned" : "approved";

        await tx.companyTransfer.update({
          where: { id: transfer.id },
          data: {
            status: nextStatus,
            voidedRemainingAmountCents: remainingCents,
            closedShortAt: now,
            closedShortByUserId: actorId,
            closedShortReason: reason
          }
        });

        await finalizeVoidRemainingSideEffects(tx, {
          audit: this.audit,
          actorUserId: actorId,
          domainAction: "company_transfer.remaining_voided",
          businessType: "company_transfer",
          businessId: transfer.id,
          code: transfer.code,
          projectId: transfer.sourceProjectId ?? transfer.destinationProjectId ?? null,
          originalApprovedCents: transfer.amountCents,
          paidCents: confirmedCents,
          voidedRemainingCents: remainingCents,
          reason,
          applicantUserId: transfer.applicantUserId,
          extraMetadata: {
            mode: isZeroPaid ? "full_unpaid_void" : "short_close_standalone"
          }
        });

        return {
          transferId: transfer.id,
          code: transfer.code,
          status: nextStatus,
          amountCents: transfer.amountCents.toString(),
          executedCents: confirmedCents.toString(),
          voidedRemainingAmountCents: remainingCents.toString(),
          closedShortAt: now.toISOString(),
          closedShortReason: reason
        };
      },
      { timeout: 30_000, conflictMessage: "公司互转作废剩余遇到并发变化，请刷新后重试" }
    );

    afterVoidRemainingCommitted();
    return result;
  }

  async reverse(
    actorId: string,
    transferId: string,
    executionId: string,
    input: ReverseRegisteredCompanyTransferExecutionDto
  ) {
    const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
    const idempotencyKey = typeof input?.idempotencyKey === "string" ? input.idempotencyKey.trim() : "";
    if (reason.length < 2 || reason.length > 500) {
      throw new BadRequestException("请填写冲销原因（2-500字）");
    }
    if (!idempotencyKey) {
      throw new BadRequestException("缺少冲销幂等凭据");
    }

    const fingerprint = hash({
      action: "registered_execution_reversal",
      actorId,
      transferId,
      executionId,
      reason
    });

    // Pre-check role & idempotency before password verification
    const preRoles = (await companyTransferRoles(this.prisma, actorId)) as RoleKey[];
    if (!preRoles.includes("finance_director")) {
      throw new ForbiddenException("仅财务主管有权冲销已确认的公司间互转实付");
    }
    const priorPre = await this.prisma.registeredCompanyTransferExecution.findUnique({
      where: { reversalIdempotencyKey: idempotencyKey }
    });
    if (priorPre) {
      if (
        priorPre.id !== executionId ||
        priorPre.transferId !== transferId ||
        priorPre.reversedByUserId !== actorId ||
        priorPre.reversalRequestFingerprint !== fingerprint
      ) {
        throw new ConflictException("该冲销凭据已用于另一笔记录，请核对原记录");
      }
      return this.formatExecutionResponse(priorPre);
    }

    const preparedPassword = await this.preparePassword(actorId, input.confirmationPassword);

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        await this.assertPasswordInTx(tx, actorId, preparedPassword);

        const globalRoles = (await companyTransferRoles(tx, actorId)) as RoleKey[];
        if (!globalRoles.includes("finance_director")) {
          throw new ForbiddenException("仅财务主管有权冲销已确认的公司间互转实付");
        }

        const existingExec = await tx.registeredCompanyTransferExecution.findUnique({
          where: { id: executionId },
          include: {
            transfer: true,
            allocations: true,
            sourceRegistration: { select: { id: true, version: true } },
            destinationRegistration: { select: { id: true, version: true } }
          }
        });
        if (!existingExec || existingExec.transferId !== transferId) {
          throw new NotFoundException("公司互转实付记录不存在");
        }

        await this.lockProjectsAndTransfers(tx, [
          existingExec.transfer.sourceProjectId,
          existingExec.transfer.destinationProjectId
        ]);
        await this.lockFundAccountsOrdered(
          tx,
          existingExec.sourceAccountId,
          existingExec.destinationAccountId
        );

        const replayByKey = await tx.registeredCompanyTransferExecution.findUnique({
          where: { reversalIdempotencyKey: idempotencyKey }
        });
        if (replayByKey) {
          if (
            replayByKey.id !== executionId ||
            replayByKey.transferId !== transferId ||
            replayByKey.reversedByUserId !== actorId ||
            replayByKey.reversalRequestFingerprint !== fingerprint
          ) {
            throw new ConflictException("该冲销凭据已用于另一笔记录，请核对原记录");
          }
          return this.formatExecutionResponse(replayByKey);
        }

        const exec = await tx.registeredCompanyTransferExecution.findUniqueOrThrow({
          where: { id: executionId },
          include: {
            transfer: true,
            allocations: true,
            sourceRegistration: { select: { id: true, version: true } },
            destinationRegistration: { select: { id: true, version: true } }
          }
        });
        if (exec.status !== "confirmed") {
          throw new ConflictException("该笔公司互转实付已冲销，不能重复冲销");
        }
        if (exec.transfer.closedShortAt != null || (exec.transfer.voidedRemainingAmountCents ?? 0n) > 0n) {
          throw new ConflictException("该公司互转单已按实结清并作废剩余额度，禁止再冲销实付记录");
        }

        // Guard original loan / on-behalf debt reversal against downstream repayment transfers
        const createsRepayableDebt =
          exec.transfer.kind === "loan" ||
          (exec.transfer.kind === "repayment" &&
            Boolean(exec.transfer.repaymentDebtorCompanyId) &&
            exec.transfer.repaymentDebtorCompanyId !== exec.transfer.sourceCompanyId);
        if (createsRepayableDebt && typeof tx.companyTransfer?.findMany === "function") {
          await this.assertOriginalTransferReversibleInTransaction(tx, exec.transferId, exec.id);
        }

        const [sourcePending, destPending, srcCrossedCorr, dstCrossedCorr] = await Promise.all([
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: exec.sourceAccountId, status: "pending_review" },
            select: { id: true }
          }),
          tx.fundAccountBalanceRegistration.findFirst({
            where: { accountId: exec.destinationAccountId, status: "pending_review" },
            select: { id: true }
          }),
          hasSubsequentConfirmedCorrection(tx, exec.sourceAccountId, exec.sourceRegistration.version),
          hasSubsequentConfirmedCorrection(
            tx,
            exec.destinationAccountId,
            exec.destinationRegistration.version
          )
        ]);
        if (sourcePending || destPending) {
          throw new ConflictException("转出或转入资金账户存在待复核余额更正，暂不可冲销");
        }
        if (srcCrossedCorr || dstCrossedCorr) {
          throw new ConflictException(POST_OPENING_CORRECTION_BLOCKED_MESSAGE);
        }

        const [sourceCurrent, destCurrent, sourceLatest, destLatest, srcLineage, dstLineage] =
          await Promise.all([
            tx.fundAccountBalanceRegistration.findFirst({
              where: { accountId: exec.sourceAccountId, status: "confirmed" },
              orderBy: { version: "desc" },
              include: { sources: { orderBy: { lineNo: "asc" } } }
            }),
            tx.fundAccountBalanceRegistration.findFirst({
              where: { accountId: exec.destinationAccountId, status: "confirmed" },
              orderBy: { version: "desc" },
              include: { sources: { orderBy: { lineNo: "asc" } } }
            }),
            tx.fundAccountBalanceRegistration.findFirst({
              where: { accountId: exec.sourceAccountId },
              orderBy: { version: "desc" },
              select: { version: true }
            }),
            tx.fundAccountBalanceRegistration.findFirst({
              where: { accountId: exec.destinationAccountId },
              orderBy: { version: "desc" },
              select: { version: true }
            }),
            tx.fundAccountSourceBatch.findMany({
              where: { registration: { accountId: exec.sourceAccountId } },
              select: { id: true, previousSourceBatchId: true }
            }),
            tx.fundAccountSourceBatch.findMany({
              where: { registration: { accountId: exec.destinationAccountId } },
              select: { id: true, previousSourceBatchId: true }
            })
          ]);
        if (!sourceCurrent || sourceCurrent.balanceYuan === null || !sourceLatest) {
          throw new ConflictException("转出资金账户余额未核对，暂不可冲销");
        }
        if (!destCurrent || destCurrent.balanceYuan === null || !destLatest) {
          throw new ConflictException("转入资金账户余额未核对，暂不可冲销");
        }

        const availDest = await availableRegisteredBalance(tx, destCurrent);
        const amountYuan = centsToDecimal(exec.amountCents);
        if (!availDest.balanceYuan || availDest.balanceYuan.lt(amountYuan)) {
          throw new ConflictException("转入公司资金账户当前剩余可用余额不足，无法冲销该笔互转");
        }

        const destDebitByBatchId = new Map<string, Prisma.Decimal>();
        const srcCreditByBatchId = new Map<string, Prisma.Decimal>();
        const receivedTotalByBatchId = new Map<string, bigint>();

        for (const alloc of exec.allocations) {
          receivedTotalByBatchId.set(
            alloc.receivedSourceBatchId,
            (receivedTotalByBatchId.get(alloc.receivedSourceBatchId) ?? 0n) + alloc.amountCents
          );
          const allocYuan = centsToDecimal(alloc.amountCents);
          const srcDescendants = findDescendantSourceBatchIds(
            alloc.sourceBatchId,
            sourceCurrent.sources.map((s) => s.id),
            srcLineage
          );
          if (srcDescendants.length !== 1) {
            throw new ConflictException("转出公司原资金来源批次谱系已变化，无法自动冲销恢复");
          }
          srcCreditByBatchId.set(
            srcDescendants[0],
            (srcCreditByBatchId.get(srcDescendants[0]) ?? new RegisteredBalanceDecimal(0)).plus(
              allocYuan
            )
          );
        }

        for (const [receivedBatchId, totalCents] of receivedTotalByBatchId.entries()) {
          const groupYuan = centsToDecimal(totalCents);
          const evalResult = evaluatePostOpeningReceiptReversal({
            currentConfirmed: destCurrent,
            available: availDest,
            pendingReview: false,
            lineageBatches: dstLineage,
            originRegistrationVersion: exec.destinationRegistration.version,
            maxConfirmedCorrectionVersion: null,
            sourceBatchId: receivedBatchId,
            expectedDebitYuan: groupYuan,
            receiptLabel: "公司互转转入"
          });
          if (!evalResult.reversible) {
            throw new ConflictException(evalResult.blockedReason);
          }
          destDebitByBatchId.set(
            evalResult.targetBatchId,
            (destDebitByBatchId.get(evalResult.targetBatchId) ?? new RegisteredBalanceDecimal(0)).plus(
              groupYuan
            )
          );
        }

        const reversedAt = new Date();
        const nextSourceBalance = new RegisteredBalanceDecimal(
          sourceCurrent.balanceYuan.toFixed(4)
        ).plus(amountYuan);
        const nextDestBalance = new RegisteredBalanceDecimal(
          destCurrent.balanceYuan.toFixed(4)
        ).minus(amountYuan);
        if (nextDestBalance.lt(0)) {
          throw new ConflictException("冲销后转入公司账户余额不能小于零");
        }

        const srcRevReg = await tx.fundAccountBalanceRegistration.create({
          data: {
            accountId: exec.sourceAccountId,
            previousRegistrationId: sourceCurrent.id,
            version: sourceLatest.version + 1,
            kind: "company_transfer_out_reversal",
            status: "confirmed",
            balanceYuan: nextSourceBalance,
            coveredExecutionIds: sourceCurrent.coveredExecutionIds,
            asOfDate: sourceCurrent.asOfDate,
            evidenceReference: exec.transfer.code,
            reconciliationNote: `公司间互转转出冲销（${exec.transfer.code}）`,
            reason,
            idempotencyKey: `company-transfer-out-rev:${exec.id}`,
            payloadFingerprint: hash({ kind: "company_transfer_out_reversal", executionId: exec.id }),
            createdByUserId: actorId,
            confirmedByUserId: actorId,
            confirmedAt: reversedAt
          }
        });

        await tx.fundAccountSourceBatch.createMany({
          data: sourceCurrent.sources.map((batch) => ({
            registrationId: srcRevReg.id,
            lineNo: batch.lineNo,
            amountYuan: new RegisteredBalanceDecimal(batch.amountYuan.toFixed(4)).plus(
              srcCreditByBatchId.get(batch.id) ?? 0
            ),
            sourceStatus: batch.sourceStatus,
            sourceName: batch.sourceName,
            projectStatus: batch.projectStatus,
            projectId: batch.projectId,
            previousSourceBatchId: batch.id
          }))
        });

        const dstRevReg = await tx.fundAccountBalanceRegistration.create({
          data: {
            accountId: exec.destinationAccountId,
            previousRegistrationId: destCurrent.id,
            version: destLatest.version + 1,
            kind: "company_transfer_in_reversal",
            status: "confirmed",
            balanceYuan: nextDestBalance,
            coveredExecutionIds: destCurrent.coveredExecutionIds,
            asOfDate: destCurrent.asOfDate,
            evidenceReference: exec.transfer.code,
            reconciliationNote: `公司间互转转入冲销（${exec.transfer.code}）`,
            reason,
            idempotencyKey: `company-transfer-in-rev:${exec.id}`,
            payloadFingerprint: hash({ kind: "company_transfer_in_reversal", executionId: exec.id }),
            createdByUserId: actorId,
            confirmedByUserId: actorId,
            confirmedAt: reversedAt
          }
        });

        await tx.fundAccountSourceBatch.createMany({
          data: destCurrent.sources.map((batch) => ({
            registrationId: dstRevReg.id,
            lineNo: batch.lineNo,
            amountYuan: new RegisteredBalanceDecimal(batch.amountYuan.toFixed(4)).minus(
              destDebitByBatchId.get(batch.id) ?? 0
            ),
            sourceStatus: batch.sourceStatus,
            sourceName: batch.sourceName,
            projectStatus: batch.projectStatus,
            projectId: batch.projectId,
            previousSourceBatchId: batch.id
          }))
        });

        const updated = await tx.registeredCompanyTransferExecution.update({
          where: { id: exec.id },
          data: {
            status: "reversed",
            reversedAt,
            reversedByUserId: actorId,
            reversalReason: reason,
            reversalIdempotencyKey: idempotencyKey,
            reversalRequestFingerprint: fingerprint,
            sourceReversalRegistrationId: srcRevReg.id,
            destinationReversalRegistrationId: dstRevReg.id
          }
        });

        // Project reversals to Operating Ledger when project scope is involved
        if (exec.transfer.sourceProjectId) {
          await assertPersistedProjectOwnCashNonNegative(
            tx,
            exec.transfer.sourceProjectId
          );
          await this.replay.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId: exec.transfer.sourceProjectId,
              sourceType: "company_transfer_event",
              sourceBusinessId: `v2:${exec.id}:out_reversal`
            },
            actorId
          );
        }
        if (exec.transfer.destinationProjectId) {
          if (exec.transfer.destinationProjectId !== exec.transfer.sourceProjectId) {
            await assertPersistedProjectOwnCashNonNegative(
              tx,
              exec.transfer.destinationProjectId
            );
          }
          await this.replay.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId: exec.transfer.destinationProjectId,
              sourceType: "company_transfer_event",
              sourceBusinessId: `v2:${exec.id}:in_reversal`
            },
            actorId
          );
        }
        if (exec.transfer.originalFundMovementRelationshipId) {
          const root = await tx.fundMovementRelationshipEntry.findUniqueOrThrow({
            where: { id: exec.transfer.originalFundMovementRelationshipId }
          });
          const legs = await tx.fundMovementLeg.findMany({
            where: { movementId: root.movementId }
          });
          for (const leg of legs) {
            await this.replay.appendConfirmedSourceIfEnabledInTransaction(
              tx,
              {
                projectId: leg.projectId,
                sourceType: "company_transfer_event",
                sourceBusinessId: `v2:${exec.id}:relationship_reversal:${leg.id}`
              },
              actorId
            );
          }
        }

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "company_transfer.registered_execution_reversal",
          businessType: "company_transfer",
          businessId: exec.transferId,
          metadata: {
            executionId: exec.id,
            code: exec.transfer.code,
            amountCents: exec.amountCents.toString(),
            reason,
            sourceReversalRegistrationId: srcRevReg.id,
            destinationReversalRegistrationId: dstRevReg.id
          }
        });

        return this.formatExecutionResponse(updated);
      },
      { timeout: 30_000, conflictMessage: "公司互转冲销遇到并发变化，请刷新后重试" }
    );
  }

  private async assertOriginalDebtRepayableInTransaction(
    tx: Tx,
    transfer: {
      id: string;
      originalTransferId: string | null;
      originalProxyId: string | null;
      originalFundMovementRelationshipId: string | null;
      originalInterEntityRelationshipId: string | null;
      originalOperationalPaymentId: string | null;
      sourceCompanyId: string;
      destinationCompanyId: string;
      repaymentDebtorCompanyId: string | null;
      sourceProjectId: string | null;
      destinationProjectId: string | null;
    },
    amountCents: bigint,
    paidOn?: string
  ): Promise<void> {
    if (transfer.originalTransferId) {
      if (typeof tx.companyTransfer?.findUnique !== "function") return;
      const original = await tx.companyTransfer.findUnique({
        where: { id: transfer.originalTransferId }
      });
      const debtor = transfer.repaymentDebtorCompanyId ?? transfer.sourceCompanyId;
      const sides =
        original && original.id !== transfer.id
          ? resolveOriginalTransferDebtSides(original)
          : null;
      if (!original || !sides) {
        throw new ConflictException("原公司借款或第三方代还记录已失效或未生效，不能继续登记归还实付");
      }
      if (
        original.sourceCompanyId !== undefined &&
        (sides.creditorCompanyId !== transfer.destinationCompanyId ||
          sides.debtorCompanyId !== debtor ||
          sides.creditorProjectId !== transfer.destinationProjectId ||
          sides.debtorProjectId !== transfer.sourceProjectId)
      ) {
        throw new ConflictException("原公司借款或第三方代还主体与归还方向不一致，不能继续登记归还实付");
      }
      const v1Events =
        typeof tx.companyTransferEvent?.findMany === "function"
          ? await tx.companyTransferEvent.findMany({
              where: { transferId: original.id },
              select: { kind: true, amountCents: true, occurredAt: true, returnedIncomingEventId: true }
            })
          : [];
      const v2ConfirmedExecs =
        typeof tx.registeredCompanyTransferExecution?.findMany === "function"
          ? await tx.registeredCompanyTransferExecution.findMany({
              where: { transferId: original.id, status: "confirmed" },
              select: { amountCents: true, paidOn: true }
            })
          : [];
      const origReceived =
        transferTotals(v1Events).netReceived +
        v2ConfirmedExecs.reduce((sum, item) => sum + item.amountCents, 0n);
      const usage =
        typeof tx.companyTransfer?.findMany === "function"
          ? await transferRepaymentUsage(tx, { originalTransferId: original.id })
          : { received: 0n, reserved: 0n };
      if (origReceived <= 0n || usage.received + amountCents > origReceived) {
        throw new ConflictException(
          sides.isThirdPartyRepayment
            ? "原第三方代还已被冲销或剩余可归还余额不足，请核对原代还记录后再办理归还实付"
            : "原公司借款已被冲销或剩余可归还余额不足，请核对原借款记录后再办理归还实付"
        );
      }
      if (paidOn) {
        const datedV1Events = v1Events.filter(
          (ev) => !ev.occurredAt || chinaDateOnly(ev.occurredAt) <= paidOn
        );
        const datedV2Execs = v2ConfirmedExecs.filter(
          (ev) => !ev.paidOn || ev.paidOn <= paidOn
        );
        const origReceivedOnPaidOn =
          transferTotals(datedV1Events).netReceived +
          datedV2Execs.reduce((sum, item) => sum + item.amountCents, 0n);
        if (origReceivedOnPaidOn <= 0n) {
          throw new ConflictException(
            sides.isThirdPartyRepayment
              ? "归还日期早于原第三方代还到账/实付日期，不能登记归还实付"
              : "归还日期早于原公司借款到账/实付日期，不能登记归还实付"
          );
        }
        const paidOnCutoff = new Date(`${paidOn}T23:59:59.999+08:00`);
        const datedUsage =
          typeof tx.companyTransfer?.findMany === "function"
            ? await transferRepaymentUsage(tx, { originalTransferId: original.id }, paidOnCutoff)
            : { received: 0n, reserved: 0n };
        if (datedUsage.received + amountCents > origReceivedOnPaidOn) {
          throw new ConflictException(
            sides.isThirdPartyRepayment
              ? "截至本次归还日期，原第三方代还已生效可归还余额不足，不能倒签登记归还实付"
              : "截至本次归还日期，原公司借款已生效可归还余额不足，不能倒签登记归还实付"
          );
        }
      }
      return;
    }

    if (transfer.originalProxyId) {
      if (typeof tx.contractProxyExecution?.findUnique !== "function") return;
      const proxy = await tx.contractProxyExecution.findUnique({
        where: { id: transfer.originalProxyId }
      });
      if (!proxy || proxy.status !== "confirmed" || proxy.entryKind !== "payment") {
        throw new ConflictException("原合同代付记录已失效，不能继续登记归还实付");
      }
      const adjustments =
        typeof tx.contractProxyExecution?.aggregate === "function"
          ? (
              await tx.contractProxyExecution.aggregate({
                where: { originalId: proxy.id, status: { in: ["pending_confirm", "confirmed"] } },
                _sum: { amountCents: true }
              })
            )._sum.amountCents ?? 0n
          : 0n;
      const usage =
        typeof tx.companyTransfer?.findMany === "function"
          ? await transferRepaymentUsage(tx, { originalProxyId: proxy.id })
          : { received: 0n, reserved: 0n };
      const cap = proxy.amountCents - adjustments;
      if (cap <= 0n || usage.received + amountCents > cap) {
        throw new ConflictException("原合同代付剩余可归还余额不足，请核对原记录后再办理归还实付");
      }
      return;
    }

    if (
      transfer.originalFundMovementRelationshipId ||
      transfer.originalInterEntityRelationshipId ||
      transfer.originalOperationalPaymentId
    ) {
      let debt: Awaited<ReturnType<typeof readLegacyTransferDebt>>;
      try {
        debt = await readLegacyTransferDebt(tx, transfer);
      } catch (error) {
        if (error instanceof BadRequestException) {
          throw new ConflictException(error.message);
        }
        throw error;
      }
      if (!debt || debt.remainingCents <= 0n) {
        throw new ConflictException("原公司间往来或业务代付已冲销、退款或无剩余可归还余额");
      }
      const usage =
        typeof tx.companyTransfer?.findMany === "function"
          ? await transferRepaymentUsage(tx, transfer)
          : { received: 0n, reserved: 0n };
      if (usage.received + amountCents > debt.remainingCents) {
        throw new ConflictException(
          "原公司间往来或业务代付剩余可归还余额不足（可能已发生退款或冲销），请核对后再办理归还实付"
        );
      }
    }
  }

  private async assertOriginalTransferReversibleInTransaction(
    tx: Tx,
    transferId: string,
    reversingExecutionId: string
  ): Promise<void> {
    const v1Events =
      typeof tx.companyTransferEvent?.findMany === "function"
        ? await tx.companyTransferEvent.findMany({
            where: { transferId },
            select: { kind: true, amountCents: true, returnedIncomingEventId: true }
          })
        : [];
    const otherV2Execs = await tx.registeredCompanyTransferExecution.findMany({
      where: {
        transferId,
        status: "confirmed",
        id: { not: reversingExecutionId }
      },
      select: { amountCents: true }
    });
    const remainingExecutedAfterReversal =
      transferTotals(v1Events).netReceived +
      otherV2Execs.reduce((sum, item) => sum + item.amountCents, 0n);

    const usage = await transferRepaymentUsage(tx, { originalTransferId: transferId });
    const requiredFloor =
      usage.reserved > usage.received ? usage.reserved : usage.received;
    if (remainingExecutedAfterReversal < requiredFloor) {
      throw new ConflictException(
        "该笔公司借款或第三方代还已存在在途或已执行的关联归还单，冲销后原债实收额将低于归还占用/已还金额，请先撤回、作废或冲销对应归还单后再操作"
      );
    }
  }

  private async readAccountSnapshot(
    tx: Tx,
    companyId: string,
    fallbackCompanyName?: string,
    preferredProjectId?: string | null
  ) {
    const account = await tx.registeredFundAccount.findFirst({
      where: { kind: "company", companyEntityId: companyId },
      include: {
        company: { select: { id: true, name: true } }
      }
    });
    if (!account) {
      const company = await tx.companyEntity.findUnique({
        where: { id: companyId },
        select: { name: true }
      });
      return {
        accountId: "",
        scopeKey: "",
        companyId,
        companyName: company?.name ?? fallbackCompanyName ?? "未开户公司",
        currentRegistrationId: null,
        asOfDate: null,
        balanceYuan: null,
        hasPendingReview: false,
        availableSources: [],
        availableSourceGroups: []
      };
    }

    const [latestConfirmed, pendingReview] = await Promise.all([
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      }),
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId: account.id, status: "pending_review" },
        select: { id: true }
      })
    ]);

    if (!latestConfirmed) {
      return {
        accountId: account.id,
        scopeKey: account.scopeKey,
        companyId,
        companyName: account.company?.name ?? fallbackCompanyName ?? account.scopeKey,
        currentRegistrationId: null,
        asOfDate: null,
        balanceYuan: null,
        hasPendingReview: Boolean(pendingReview),
        availableSources: [],
        availableSourceGroups: []
      };
    }

    const available = await availableRegisteredBalance(tx, latestConfirmed);
    const projectIds = [
      ...new Set(
        available.sources
          .map((s) => s.projectId)
          .filter((pid): pid is string => Boolean(pid))
      )
    ];
    const projects = projectIds.length
      ? await tx.project.findMany({
          where: { id: { in: projectIds } },
          select: { id: true, name: true }
        })
      : [];
    const projectNameById = new Map(projects.map((p) => [p.id, p.name]));

    const blockedIds = new Set(
      available.pendingAllocations.flatMap((p) => p.candidateSourceIds)
    );
    const availableSources = available.sources
      .filter((s) => s.amountYuan.gt(0) && !blockedIds.has(s.id))
      .map((s) => {
        const centsText = decimalToCents(s.amountYuan).toString();
        return {
          id: s.id,
          lineNo: s.lineNo,
          sourceStatus: s.sourceStatus,
          sourceName: s.sourceName,
          projectStatus: s.projectStatus,
          projectId: s.projectId,
          projectName: s.projectId ? (projectNameById.get(s.projectId) ?? "原登记项目") : null,
          amountYuan: s.amountYuan.toFixed(4),
          amountCents: centsText,
          availableCents: centsText
        };
      });

    return {
      accountId: account.id,
      scopeKey: account.scopeKey,
      companyId,
      companyName: account.company?.name ?? fallbackCompanyName ?? account.scopeKey,
      currentRegistrationId: latestConfirmed.id,
      asOfDate: latestConfirmed.asOfDate,
      balanceYuan: available.balanceYuan?.toFixed(4) ?? null,
      hasPendingReview: Boolean(pendingReview),
      availableSources,
      availableSourceGroups: buildAvailableSourceGroups(availableSources, preferredProjectId)
    };
  }

  private async lockProjectsAndTransfers(tx: Tx, projects: Array<string | null>) {
    for (const p of [...new Set(projects.filter((p): p is string => Boolean(p)))].sort()) {
      await lockActiveProjectForUpdate(tx, p);
    }
    await lockCompanyTransfers(tx);
  }

  private async lockFundAccountsOrdered(tx: Tx, firstId: string, secondId: string) {
    const accounts = await tx.$queryRaw<Array<{ id: string }>>(
      Prisma.sql`SELECT "id" FROM "RegisteredFundAccount" WHERE "id" IN (${firstId}, ${secondId}) ORDER BY "id" ASC FOR UPDATE`
    );
    if (accounts.length !== 2) {
      throw new ConflictException("转出或转入资金账户状态已变化，请刷新后核对");
    }
    for (const { id } of accounts) {
      await tx.registeredFundAccount.update({
        where: { id },
        data: { writeRevision: { increment: 1 } }
      });
    }
  }

  private async preparePassword(actorId: string, password: string) {
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, pwd: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Tx, userId: string, hash: string) => Promise<unknown>;
    };
    if (
      typeof authLike.preparePasswordConfirmation === "function" &&
      typeof authLike.assertConfirmedPasswordInTransaction === "function"
    ) {
      return authLike.preparePasswordConfirmation(actorId, password);
    }
    await this.auth.confirmPassword(actorId, password);
    return null;
  }

  private async assertPasswordInTx(
    tx: Tx,
    actorId: string,
    prepared: { passwordHash: string } | null
  ) {
    if (!prepared) return;
    const authLike = this.auth as unknown as {
      assertConfirmedPasswordInTransaction?: (tx: Tx, userId: string, hash: string) => Promise<unknown>;
    };
    await authLike.assertConfirmedPasswordInTransaction!(tx, actorId, prepared.passwordHash);
  }

  private formatExecutionResponse(row: {
    id: string;
    transferId: string;
    status: string;
    amountCents: bigint;
    paidOn: string;
    voucherFileId: string;
    executedByUserId: string;
    executedAsDirectorProxy: boolean;
    directorProxyReason: string | null;
    sourceRegistrationId: string;
    destinationRegistrationId: string;
    reversedAt: Date | null;
    reversedByUserId: string | null;
    reversalReason: string | null;
    sourceReversalRegistrationId: string | null;
    destinationReversalRegistrationId: string | null;
    createdAt: Date;
  }) {
    return {
      id: row.id,
      transferId: row.transferId,
      status: row.status,
      amountCents: row.amountCents.toString(),
      paidOn: row.paidOn,
      voucherFileId: row.voucherFileId,
      executedByUserId: row.executedByUserId,
      executedAsDirectorProxy: row.executedAsDirectorProxy,
      directorProxyReason: row.directorProxyReason,
      sourceRegistrationId: row.sourceRegistrationId,
      destinationRegistrationId: row.destinationRegistrationId,
      reversedAt: row.reversedAt?.toISOString() ?? null,
      reversedByUserId: row.reversedByUserId,
      reversalReason: row.reversalReason,
      sourceReversalRegistrationId: row.sourceReversalRegistrationId,
      destinationReversalRegistrationId: row.destinationReversalRegistrationId,
      createdAt: row.createdAt.toISOString()
    };
  }
}
