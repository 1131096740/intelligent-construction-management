import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional, ServiceUnavailableException } from "@nestjs/common";
import { businessAmountFromLegacyCents, normalizeBusinessAmount } from "@jiangkong/shared-domain";
import { Prisma, type ContractSignedChange, type ContractVersion } from "@prisma/client";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { AuthService } from "../auth/auth.service";
import { isActiveSuperAdmin } from "../auth/super-admin-check";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import { fundBalanceWitnessBinding, signFundBalanceWitness } from "../fund-account/fund-balance-witness-signing";
import { assessContractBalance, formatContractBalanceYuan, readContractBalancePosition } from "./contract-balance-warning";
import { resolveGovernedFinalArchiveAccess } from "./contract-final-archive-access";
import { ContractFormalFileService } from "./contract-formal-file.service";
import { CONTRACT_SIGNED_CHANGE_SOURCE_TYPE } from "../operating-ledger/contract-signed-change-operating-source.adapter";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import { ContractSignedChangeNotificationService } from "./contract-signed-change-notification.service";
import { acquireFileBusinessBindingTransactionLock, hasNonReceiptBusinessFileBinding } from "../file/file-business-binding";
import { filterVisibleDraftRecords } from "../common/draft-visibility";
import type {
  AbandonSignedContractChangeDto,
  ReviewSignedContractChangeDto,
  SubmitSignedContractChangeDto,
  UpdateSignedContractChangeDraftDto,
  WithdrawSignedContractChangeDto
} from "./dto/signed-contract-change.dto";

type SignedChangeListRow = Pick<ContractSignedChange,
  "id" | "baseVersionId" | "sequenceNo" | "status" | "summary" | "paymentAgreementText" |
  "amountDeltaYuan" | "precedingAmountYuan" | "effectiveAmountYuan" | "reviewReason" |
  "reviewedAt" | "createdAt" | "submittedByUserId"
> & { appendixFileId: string };

@Injectable()
export class ContractSignedChangeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly formalFiles: ContractFormalFileService,
    private readonly auth: AuthService,
    @Optional() private readonly operatingSources?: OperatingSourceReplayService,
    @Optional() private readonly notifications?: ContractSignedChangeNotificationService
  ) {}

  list(versionId: string, actorUserId: string) {
    return this.prisma.$transaction(async tx => {
      const { contract, access } = await this.loadScope(tx, versionId, actorUserId);
      if (!access.canCollaborateUpload && !access.canConfirm) throw new ForbiddenException("当前账号不能办理该合同的补充协议");
      const version = await tx.contractVersion.findFirst({
        where: { contractId: contract.id, status: "effective" },
        orderBy: { versionNo: "desc" }
      });
      if (!version) throw new ConflictException("合同尚无生效版本，不能办理补充协议");
      const changes = await tx.$queryRaw<SignedChangeListRow[]>`
        SELECT * FROM public.jg_list_contract_signed_changes_v1(${version.id}::text, ${contract.projectId}::text, ${contract.id}::text)
      `;
      const originalAmountYuan = this.baseAmount(version);
      const latest = changes.find(row => row.baseVersionId === version.id && row.status === "approved");
      const latestAgreement = changes.find(row => row.status === "approved" && row.paymentAgreementText !== null);
      const effectiveAmountYuan = latest ? latest.effectiveAmountYuan?.toFixed(4) ?? null : originalAmountYuan;
      const balance = await readContractBalancePosition(tx, contract.id);
      const balanceAssessment = assessContractBalance(effectiveAmountYuan, balance);
      const visibleChanges = filterVisibleDraftRecords(changes, {
        actorUserId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.submittedByUserId]
      });
      const appendixFileIds = [...new Set(
        visibleChanges
          .map((row) => row.appendixFileId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )];
      const appendixFiles =
        appendixFileIds.length > 0 && typeof tx.fileObject?.findMany === "function"
          ? await tx.fileObject.findMany({
              where: { id: { in: appendixFileIds } },
              select: { id: true, originalName: true, mimeType: true }
            })
          : [];
      const appendixFileById = new Map(appendixFiles.map((file) => [file.id, file]));
      return {
        baseVersionId: version.id,
        originalAmountYuan,
        effectiveAmountYuan,
        currentPaymentAgreementText: latestAgreement?.paymentAgreementText ?? null,
        totalEffectiveSettlementYuan: formatContractBalanceYuan(balance.totalEffectiveSettlementCents),
        cumulativePaidYuan: formatContractBalanceYuan(balance.cumulativePaidCents),
        belowSettled: balanceAssessment.belowSettled,
        belowPaid: balanceAssessment.belowPaid,
        canSubmit: access.canCollaborateUpload,
        canReview: access.canConfirm,
        canDownloadOriginals: access.canCollaborateUpload || access.canConfirm,
        changes: visibleChanges.map(row => {
          const appendixFile = appendixFileById.get(row.appendixFileId);
          return {
            ...this.readRow(row),
            appendixFileId: row.appendixFileId,
            appendixFileName: appendixFile?.originalName ?? null,
            appendixMimeType: appendixFile?.mimeType ?? "application/pdf",
            requiresSelfReview: row.submittedByUserId === actorUserId,
            canWithdraw: row.status === "pending_review" && row.submittedByUserId === actorUserId && access.canCollaborateUpload,
            canEditDraft: row.status === "draft" && row.submittedByUserId === actorUserId && access.canCollaborateUpload,
            canResubmit: row.status === "draft" && row.submittedByUserId === actorUserId && access.canCollaborateUpload,
            canAbandon: row.status === "draft" && row.submittedByUserId === actorUserId && access.canCollaborateUpload
          };
        })
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async submit(versionId: string, actorUserId: string, input: SubmitSignedContractChangeDto) {
    const summary = input.summary.trim();
    if (!summary) throw new BadRequestException("请填写补充协议的变更说明");
    const amountDeltaYuan = this.amount(input.amountDeltaYuan);
    const paymentAgreementText = input.paymentAgreementText?.trim() || null;
    const rawFileId = input.fileId.trim();
    const signingKey = this.signingKey();
    await this.prisma.$transaction(async tx => {
      const { access } = await this.loadScope(tx, versionId, actorUserId);
      if (!access.canCollaborateUpload) throw new ForbiddenException("只有有权经办的合同员或合同部主管可以提交补充协议");
    });
    // Prepare/wrap appendix file outside SERIALIZABLE transaction to avoid COS I/O holding locks
    // or leaking orphan PDF copies across 40001 retries.
    const prepared = await this.prepareAppendixOutsideTx(rawFileId, actorUserId);
    const createdCopyFileId = prepared.createdCopyFileId;
    const fileId = prepared.fileId;
    const pdf = prepared;
    try {
      const { row, noticeQueued } = await withSerializableRetry(this.prisma, async tx => {
        const { contract, version, access } = await this.loadScope(tx, versionId, actorUserId);
        if (!access.canCollaborateUpload) throw new ForbiddenException("只有有权经办的合同员或合同部主管可以提交补充协议");
        const binding = await fundBalanceWitnessBinding(tx);
        const proof = signFundBalanceWitness(signingKey, [
          "contract_signed_change_submit_v1", binding.database, binding.role, binding.xid, binding.backend, binding.expires,
          contract.projectId, contract.id, version.id, actorUserId, fileId, pdf.sha256,
          String(pdf.fileSnapshot.sizeBytes), String(pdf.pageCount), summary, paymentAgreementText, amountDeltaYuan
        ]);
        try {
          const [change] = await tx.$queryRaw<ContractSignedChange[]>`
            SELECT * FROM public.jg_submit_contract_signed_change_v1(
              ${contract.projectId}::text,${contract.id}::text,${version.id}::text,${actorUserId}::text,
              ${fileId}::text,${pdf.sha256}::text,${pdf.fileSnapshot.sizeBytes}::integer,${pdf.pageCount}::integer,
              ${summary}::text,${paymentAgreementText}::text,${amountDeltaYuan}::text,${binding.expires}::text,${proof}::text
            )
          `;
          // The prompt never blocks registration; record the comparison snapshot
          // so a deliberately below-balance supplement remains auditable.
          const effectiveAmountYuan = change.effectiveAmountYuan?.toFixed(4) ?? null;
          const balance = await readContractBalancePosition(tx, contract.id);
          const balanceAssessment = assessContractBalance(effectiveAmountYuan, balance);
          if (balanceAssessment.belowSettled || balanceAssessment.belowPaid) {
            await tx.auditLog.create({
              data: {
                actorUserId,
                action: "contract.signed_change.balance_check",
                businessType: "contract_version",
                businessId: version.id,
                metadata: {
                  changeId: change.id,
                  contractId: contract.id,
                  effectiveAmountYuan,
                  totalEffectiveSettlementYuan: formatContractBalanceYuan(balance.totalEffectiveSettlementCents),
                  cumulativePaidYuan: formatContractBalanceYuan(balance.cumulativePaidCents),
                  belowSettled: balanceAssessment.belowSettled,
                  belowPaid: balanceAssessment.belowPaid
                }
              }
            });
          }
          let queued = false;
          if (change.status === "pending_review" && this.notifications) {
            queued = await this.notifications.queueDuty(tx, {
              changeId: change.id,
              contractId: contract.id,
              projectId: contract.projectId,
              baseVersionId: version.id,
              sequenceNo: change.sequenceNo,
              actorUserId
            });
          }
          return { row: this.readRow(change), noticeQueued: queued };
        } catch (error) {
          if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2010") throw error;
          if (error.meta?.code === "23505") throw new ConflictException("合同已有待复核补充协议或原件已被占用，请刷新后查看");
          if (error.meta?.code === "23514") throw new ConflictException("合同版本或原件已变化，或变更金额超出范围，请核对后重试");
          if (error.meta?.code === "42501") throw new ForbiddenException("当前提交资格无法确认，请核对经办权限");
          throw error;
        }
      }, { timeout: 15_000 });
      if (noticeQueued) void this.notifications?.afterCommit();
      return row;
    } catch (error) {
      if (createdCopyFileId) {
        await this.formalFiles.discardUnusedAppendixCopy?.(createdCopyFileId, actorUserId);
      }
      throw error;
    }
  }

  async review(versionId: string, changeId: string, actorUserId: string, input: ReviewSignedContractChangeDto) {
    const reason = input.reason?.trim() ?? null;
    if (input.decision === "reject" && !reason) throw new BadRequestException("驳回补充协议时请填写原因");
    const { row, noticeQueued } = await withSerializableRetry(this.prisma, async tx => {
      const { contract, version, access } = await this.loadScope(tx, versionId, actorUserId);
      if (!access.canConfirm) throw new ForbiddenException("只有当前合同部主管可以复核补充协议");
      const signingKey = this.signingKey();
      try {
        const [change] = await tx.$queryRaw<Array<{
          status: string; submittedByUserId: string; appendixFileId: string; contentSha256: string; pageCount: number;
        }>>`
          SELECT * FROM public.jg_read_contract_signed_change_review_v1(
            ${contract.projectId}::text,${contract.id}::text,${version.id}::text,${changeId}::text
          )
        `;
        if (!change) throw new NotFoundException("未找到该合同的补充协议");
        if (change.status !== "pending_review") throw new ConflictException("该补充协议已复核，请刷新后查看");
        const selfReview = await confirmApprovalSelfReview({
          applicantUserId: change.submittedByUserId,
          actorUserId,
          actorRoleKeys: ["contract_director"],
          approvedRoleKey: "contract_director",
          selfReviewReason: input.selfReviewReason,
          confirmationPassword: input.confirmationPassword,
          confirmPassword: password => this.auth.confirmPassword(actorUserId, password, tx)
        });
        const pdf = input.decision === "approve"
          ? await this.formalFiles.inspectLinkedStoredPdf(change.appendixFileId, change.contentSha256, change.pageCount)
          : null;
        const reviewReason = input.decision === "reject" ? reason : null;
        const selfReason = selfReview.isSelfReview ? selfReview.metadata.selfReviewReason : null;
        const fileId = pdf ? change.appendixFileId : null;
        const fileSize = pdf?.fileSnapshot.sizeBytes ?? null;
        const binding = await fundBalanceWitnessBinding(tx);
        const proof = signFundBalanceWitness(signingKey, [
          "contract_signed_change_review_v1", binding.database, binding.role, binding.xid, binding.backend, binding.expires,
          contract.projectId, contract.id, version.id, changeId, actorUserId, input.decision, reviewReason, selfReason,
          fileId, pdf?.sha256 ?? null, fileSize === null ? null : String(fileSize), pdf ? String(pdf.pageCount) : null
        ]);
        const [result] = await tx.$queryRaw<ContractSignedChange[]>`
          SELECT * FROM public.jg_review_contract_signed_change_v1(
            ${contract.projectId}::text,${contract.id}::text,${version.id}::text,${changeId}::text,${actorUserId}::text,
            ${input.decision}::text,${reviewReason}::text,${selfReason}::text,${fileId}::text,${pdf?.sha256 ?? null}::text,
            ${fileSize}::integer,${pdf?.pageCount ?? null}::integer,${binding.expires}::text,${proof}::text
          )
        `;
        if (input.decision === "approve" && result?.status === "approved" && !result.amountDeltaYuan.equals(0)) {
          await this.operatingSources?.appendConfirmedSourceIfEnabledInTransaction(
            tx,
            {
              projectId: contract.projectId,
              sourceType: CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
              sourceBusinessId: result.id
            },
            actorUserId
          );
        }
        let queued = false;
        if (input.decision === "reject" && result?.status === "rejected" && this.notifications) {
          queued = await this.notifications.queueRejection(tx, {
            changeId: result.id,
            contractId: contract.id,
            projectId: contract.projectId,
            baseVersionId: version.id,
            sequenceNo: result.sequenceNo,
            recipientUserId: change.submittedByUserId,
            actorUserId,
            eventKey: `reject:${result.reviewedAt instanceof Date ? result.reviewedAt.toISOString() : new Date().toISOString()}`
          });
        }
        return { row: this.readRow(result), noticeQueued: queued };
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2010") throw error;
        if (error.meta?.code === "23514") throw new ConflictException("补充协议状态、合同版本或原件已变化，请刷新后重试");
        if (error.meta?.code === "42501") throw new ForbiddenException("当前复核资格无法确认，请核对主管权限");
        throw error;
      }
    }, { timeout: 15_000 });
    if (noticeQueued) void this.notifications?.afterCommit();
    return row;
  }

  async withdraw(versionId: string, changeId: string, actorUserId: string, input?: WithdrawSignedContractChangeDto) {
    const reason = input?.reason?.trim() || null;
    return withSerializableRetry(this.prisma, async tx => {
      const { contract, version, access } = await this.loadScope(tx, versionId, actorUserId);
      if (!access.canCollaborateUpload) throw new ForbiddenException("只有有权经办的合同员或合同部主管可以撤回补充协议");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Contract" WHERE "id" = ${contract.id} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractSignedChange" WHERE "id" = ${changeId} FOR UPDATE`);
      const row = await tx.contractSignedChange.findUnique({ where: { id: changeId } });
      if (!row || row.contractId !== contract.id || row.baseVersionId !== version.id) {
        throw new NotFoundException("未找到该合同的补充协议");
      }
      if (row.submittedByUserId !== actorUserId) {
        throw new ForbiddenException("仅原提交人可以撤回待复核的补充协议");
      }
      if (row.status !== "pending_review") {
        throw new ConflictException("该补充协议已被复核或状态已变化，无法撤回");
      }
      const updated = await tx.contractSignedChange.update({
        where: { id: changeId },
        data: { status: "draft", reviewReason: reason }
      });
      await tx.auditLog.create({
        data: {
          actorUserId,
          action: "contract.signed_change.withdraw",
          businessType: "contract_version",
          businessId: version.id,
          metadata: { changeId, contractId: contract.id, reason }
        }
      });
      return this.readRow(updated);
    }, { timeout: 15_000 });
  }

  async updateDraft(versionId: string, changeId: string, actorUserId: string, input: UpdateSignedContractChangeDraftDto) {
    const trimmedFileId = input.fileId?.trim();
    const prepared = await this.prepareDraftAppendixOutsideTx(versionId, changeId, actorUserId, trimmedFileId);
    let consumedCopy = false;
    try {
      const result = await withSerializableRetry(this.prisma, async tx => {
        const { contract, version, access } = await this.loadScope(tx, versionId, actorUserId);
        if (!access.canCollaborateUpload) throw new ForbiddenException("只有有权经办的合同员或合同部主管可以编辑补充协议草稿");
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Contract" WHERE "id" = ${contract.id} FOR UPDATE`);
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractSignedChange" WHERE "id" = ${changeId} FOR UPDATE`);
        const row = await tx.contractSignedChange.findUnique({ where: { id: changeId } });
        if (!row || row.contractId !== contract.id || row.baseVersionId !== version.id) {
          throw new NotFoundException("未找到该合同的补充协议草稿");
        }
        if (row.submittedByUserId !== actorUserId) {
          throw new ForbiddenException("仅原提交人可以编辑该补充协议草稿");
        }
        if (row.status !== "draft") {
          throw new ConflictException("仅草稿状态的补充协议可编辑");
        }
        const nextSummary = input.summary !== undefined ? input.summary.trim() : row.summary;
        if (!nextSummary) throw new BadRequestException("请填写补充协议的变更说明");
        const nextDeltaText = input.amountDeltaYuan !== undefined ? this.amount(input.amountDeltaYuan) : row.amountDeltaYuan.toFixed(4);
        const nextAgreement = input.paymentAgreementText !== undefined
          ? (input.paymentAgreementText?.trim() || null)
          : row.paymentAgreementText;
        const { precedingAmountYuan, effectiveAmountYuan } = await this.computeChangeAmounts(tx, contract.id, version, nextDeltaText);
        const resolved = await this.resolveDraftAppendix(tx, version, row.appendixFormalFileId, actorUserId, trimmedFileId, prepared);
        const nextAppendixFormalFileId = resolved.formalFileId;
        const updated = await tx.contractSignedChange.update({
          where: { id: changeId },
          data: {
            summary: nextSummary,
            paymentAgreementText: nextAgreement,
            amountDeltaYuan: new Prisma.Decimal(nextDeltaText),
            precedingAmountYuan,
            effectiveAmountYuan,
            ...(nextAppendixFormalFileId !== row.appendixFormalFileId ? { appendixFormalFileId: nextAppendixFormalFileId } : {})
          }
        });
        await tx.auditLog.create({
          data: {
            actorUserId,
            action: "contract.signed_change.update_draft",
            businessType: "contract_version",
            businessId: version.id,
            metadata: {
              changeId,
              contractId: contract.id,
              amountDeltaYuan: nextDeltaText,
              appendixFormalFileId: nextAppendixFormalFileId
            }
          }
        });
        return { row: this.readRow(updated), usedPrepared: resolved.usedPrepared };
      }, { timeout: 15_000 });
      consumedCopy = result.usedPrepared;
      return result.row;
    } finally {
      if (prepared?.createdCopyFileId && !consumedCopy) {
        await this.formalFiles.discardUnusedAppendixCopy?.(prepared.createdCopyFileId, actorUserId);
      }
    }
  }

  async resubmitDraft(versionId: string, changeId: string, actorUserId: string, input?: UpdateSignedContractChangeDraftDto) {
    const trimmedFileId = input?.fileId?.trim();
    const prepared = await this.prepareDraftAppendixOutsideTx(versionId, changeId, actorUserId, trimmedFileId);
    let consumedCopy = false;
    try {
      const { row, noticeQueued, usedPrepared } = await withSerializableRetry(this.prisma, async tx => {
        const { contract, version, access } = await this.loadScope(tx, versionId, actorUserId);
        if (!access.canCollaborateUpload) throw new ForbiddenException("只有有权经办的合同员或合同部主管可以重新提交补充协议");
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Contract" WHERE "id" = ${contract.id} FOR UPDATE`);
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractVersion" WHERE "id" = ${version.id} FOR UPDATE`);
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractSignedChange" WHERE "id" = ${changeId} FOR UPDATE`);
        const latestVersion = await tx.contractVersion.findFirst({
          where: { contractId: contract.id, status: "effective" },
          orderBy: { versionNo: "desc" }
        });
        if (!latestVersion || latestVersion.id !== version.id) {
          throw new ConflictException("当前生效合同版本已变化，请刷新后核对");
        }
        const existing = await tx.contractSignedChange.findUnique({ where: { id: changeId } });
        if (!existing || existing.contractId !== contract.id || existing.baseVersionId !== version.id) {
          throw new NotFoundException("未找到该合同的补充协议草稿");
        }
        if (existing.submittedByUserId !== actorUserId) {
          throw new ForbiddenException("仅原提交人可以重新提交该补充协议草稿");
        }
        if (existing.status !== "draft") {
          throw new ConflictException("仅草稿状态的补充协议可重新提交");
        }
        const pendingOther = await tx.contractSignedChange.findFirst({
          where: { contractId: contract.id, status: "pending_review" }
        });
        if (pendingOther) {
          throw new ConflictException("合同已有待复核补充协议，请刷新后查看");
        }
        const nextSummary = input?.summary !== undefined ? input.summary.trim() : existing.summary;
        if (!nextSummary) throw new BadRequestException("请填写补充协议的变更说明");
        const nextDeltaText = input?.amountDeltaYuan !== undefined ? this.amount(input.amountDeltaYuan) : existing.amountDeltaYuan.toFixed(4);
        const nextAgreement = input?.paymentAgreementText !== undefined
          ? (input.paymentAgreementText?.trim() || null)
          : existing.paymentAgreementText;
        const { precedingAmountYuan, effectiveAmountYuan } = await this.computeChangeAmounts(tx, contract.id, version, nextDeltaText);
        const resolved = await this.resolveDraftAppendix(tx, version, existing.appendixFormalFileId, actorUserId, trimmedFileId, prepared);
        const nextAppendixFormalFileId = resolved.formalFileId;
        const updated = await tx.contractSignedChange.update({
          where: { id: changeId },
          data: {
            status: "pending_review",
            reviewReason: null,
            summary: nextSummary,
            paymentAgreementText: nextAgreement,
            amountDeltaYuan: new Prisma.Decimal(nextDeltaText),
            precedingAmountYuan,
            effectiveAmountYuan,
            ...(nextAppendixFormalFileId !== existing.appendixFormalFileId ? { appendixFormalFileId: nextAppendixFormalFileId } : {})
          }
        });
        const effectiveStr = updated.effectiveAmountYuan?.toFixed(4) ?? null;
        const balance = await readContractBalancePosition(tx, contract.id);
        const balanceAssessment = assessContractBalance(effectiveStr, balance);
        if (balanceAssessment.belowSettled || balanceAssessment.belowPaid) {
          await tx.auditLog.create({
            data: {
              actorUserId,
              action: "contract.signed_change.balance_check",
              businessType: "contract_version",
              businessId: version.id,
              metadata: {
                changeId: updated.id,
                contractId: contract.id,
                effectiveAmountYuan: effectiveStr,
                totalEffectiveSettlementYuan: formatContractBalanceYuan(balance.totalEffectiveSettlementCents),
                cumulativePaidYuan: formatContractBalanceYuan(balance.cumulativePaidCents),
                belowSettled: balanceAssessment.belowSettled,
                belowPaid: balanceAssessment.belowPaid
              }
            }
          });
        }
        const resubmitLog = await tx.auditLog.create({
          data: {
            actorUserId,
            action: "contract.signed_change.resubmit",
            businessType: "contract_version",
            businessId: version.id,
            metadata: {
              changeId: updated.id,
              contractId: contract.id,
              amountDeltaYuan: nextDeltaText,
              appendixFormalFileId: nextAppendixFormalFileId
            }
          }
        });
        let queued = false;
        if (this.notifications) {
          queued = await this.notifications.queueDuty(tx, {
            changeId: updated.id,
            contractId: contract.id,
            projectId: contract.projectId,
            baseVersionId: version.id,
            sequenceNo: updated.sequenceNo,
            actorUserId,
            eventKey: `resubmit:${resubmitLog?.id ?? new Date().toISOString()}`
          });
        }
        return { row: this.readRow(updated), noticeQueued: queued, usedPrepared: resolved.usedPrepared };
      }, { timeout: 15_000 });
      consumedCopy = usedPrepared;
      if (noticeQueued) void this.notifications?.afterCommit();
      return row;
    } finally {
      if (prepared?.createdCopyFileId && !consumedCopy) {
        await this.formalFiles.discardUnusedAppendixCopy?.(prepared.createdCopyFileId, actorUserId);
      }
    }
  }

  async abandonDraft(versionId: string, changeId: string, actorUserId: string, input?: AbandonSignedContractChangeDto) {
    const reason = input?.reason?.trim() || null;
    return withSerializableRetry(this.prisma, async tx => {
      const { contract, version, access } = await this.loadScope(tx, versionId, actorUserId);
      if (!access.canCollaborateUpload) throw new ForbiddenException("只有有权经办的合同员或合同部主管可以放弃补充协议草稿");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Contract" WHERE "id" = ${contract.id} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "ContractSignedChange" WHERE "id" = ${changeId} FOR UPDATE`);
      const row = await tx.contractSignedChange.findUnique({ where: { id: changeId } });
      if (!row || row.contractId !== contract.id || row.baseVersionId !== version.id) {
        throw new NotFoundException("未找到该合同的补充协议草稿");
      }
      if (row.submittedByUserId !== actorUserId) {
        throw new ForbiddenException("仅原提交人可以放弃该补充协议草稿");
      }
      if (row.status !== "draft") {
        throw new ConflictException("仅草稿状态的补充协议可放弃");
      }
      const updated = await tx.contractSignedChange.update({
        where: { id: changeId },
        data: { status: "abandoned", reviewReason: reason }
      });
      await tx.auditLog.create({
        data: {
          actorUserId,
          action: "contract.signed_change.abandon_draft",
          businessType: "contract_version",
          businessId: version.id,
          metadata: { changeId, contractId: contract.id, reason }
        }
      });
      return this.readRow(updated);
    }, { timeout: 15_000 });
  }

  private async computeChangeAmounts(
    tx: Prisma.TransactionClient,
    contractId: string,
    version: ContractVersion,
    deltaText: string
  ): Promise<{ precedingAmountYuan: Prisma.Decimal | null; effectiveAmountYuan: Prisma.Decimal | null }> {
    const latestApproved = await tx.contractSignedChange.findFirst({
      where: { contractId, baseVersionId: version.id, status: "approved" },
      orderBy: { sequenceNo: "desc" }
    });
    const baseText = this.baseAmount(version);
    const precedingAmountYuan = latestApproved
      ? latestApproved.effectiveAmountYuan
      : baseText !== null
        ? new Prisma.Decimal(baseText)
        : null;
    if (precedingAmountYuan === null) {
      return { precedingAmountYuan: null, effectiveAmountYuan: null };
    }
    const effectiveAmountYuan = precedingAmountYuan.plus(new Prisma.Decimal(deltaText));
    if (effectiveAmountYuan.lt(0) || effectiveAmountYuan.gte(new Prisma.Decimal("100000000000000000000"))) {
      throw new ConflictException("变更后的合同金额超出可保存范围，请核对后重试");
    }
    return { precedingAmountYuan, effectiveAmountYuan };
  }

  private async prepareAppendixOutsideTx(rawFileId: string, actorUserId: string) {
    return typeof this.formalFiles.prepareOwnedSignedChangeAppendix === "function"
      ? await this.formalFiles.prepareOwnedSignedChangeAppendix(rawFileId, actorUserId)
      : { ...(await this.formalFiles.inspectOwnedStoredPdf(rawFileId, actorUserId)), fileId: rawFileId, createdCopyFileId: null };
  }

  private async prepareDraftAppendixOutsideTx(
    versionId: string,
    changeId: string,
    actorUserId: string,
    trimmedFileId?: string
  ) {
    if (!trimmedFileId) return null;
    const needsPrepare = await this.prisma.$transaction(async tx => {
      const { contract, version, access } = await this.loadScope(tx, versionId, actorUserId);
      if (!access.canCollaborateUpload) {
        throw new ForbiddenException("只有有权经办的合同员或合同部主管可以编辑补充协议草稿");
      }
      const row = await tx.contractSignedChange.findUnique({ where: { id: changeId } });
      if (!row || row.contractId !== contract.id || row.baseVersionId !== version.id) {
        throw new NotFoundException("未找到该合同的补充协议草稿");
      }
      if (row.submittedByUserId !== actorUserId) {
        throw new ForbiddenException("仅原提交人可以编辑该补充协议草稿");
      }
      if (row.status !== "draft") {
        throw new ConflictException("仅草稿状态的补充协议可编辑");
      }
      const currentAppendix = await tx.contractFormalFile.findUnique({ where: { id: row.appendixFormalFileId } });
      return !(currentAppendix && currentAppendix.fileId === trimmedFileId);
    });
    if (!needsPrepare) return null;
    return this.prepareAppendixOutsideTx(trimmedFileId, actorUserId);
  }

  private async resolveDraftAppendix(
    tx: Prisma.TransactionClient,
    version: ContractVersion,
    currentAppendixFormalFileId: string,
    actorUserId: string,
    nextFileId?: string,
    preparedOutside?: Awaited<ReturnType<ContractSignedChangeService["prepareAppendixOutsideTx"]>> | null
  ): Promise<{ formalFileId: string; usedPrepared: boolean }> {
    const trimmedFileId = nextFileId?.trim();
    if (!trimmedFileId) return { formalFileId: currentAppendixFormalFileId, usedPrepared: false };
    const currentAppendix = await tx.contractFormalFile.findUnique({ where: { id: currentAppendixFormalFileId } });
    if (currentAppendix && currentAppendix.fileId === trimmedFileId) {
      return { formalFileId: currentAppendixFormalFileId, usedPrepared: false };
    }
    const prepared = preparedOutside ?? await this.prepareAppendixOutsideTx(trimmedFileId, actorUserId);
    const resolvedFileId = prepared.fileId;
    await acquireFileBusinessBindingTransactionLock(tx);
    if (await hasNonReceiptBusinessFileBinding(tx, [resolvedFileId])) {
      throw new ConflictException("补充协议原件已绑定其他业务，请重新上传原件");
    }
    const created = await tx.contractFormalFile.create({
      data: {
        contractVersionId: version.id,
        purpose: "signed_change_appendix",
        fileId: resolvedFileId,
        contentSha256: prepared.sha256,
        pageCount: prepared.pageCount,
        sourceRevision: version.draftRevision,
        status: "active",
        uploadedByUserId: actorUserId,
        declaredByUserId: actorUserId,
        declaredAt: new Date(),
        declarationSnapshot: { includesMutualSignatures: true, baseVersionId: version.id }
      }
    });
    return { formalFileId: created.id, usedPrepared: true };
  }

  private async loadScope(tx: Prisma.TransactionClient, versionId: string, actorUserId: string) {
    const version = await tx.contractVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new NotFoundException("未找到合同版本");
    const contract = await tx.contract.findUnique({ where: { id: version.contractId } });
    if (!contract || contract.voidedAt) throw new NotFoundException("未找到有效合同");
    const project = await tx.project.findUnique({ where: { id: contract.projectId }, select: { isActive: true } });
    if (!project?.isActive) throw new ForbiddenException("合同所属项目已停用，不能办理补充协议");
    if (await isActiveSuperAdmin(tx, actorUserId)) {
      throw new ForbiddenException("技术管理员不能办理或复核补充协议");
    }
    const access = await resolveGovernedFinalArchiveAccess(tx, {
      actorUserId, projectId: contract.projectId, handlerUserId: actorUserId
    });
    return { contract, version, access };
  }

  private signingKey() {
    const key = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    if (!key || !/^[a-f0-9]{64}$/u.test(key) ||
      key === process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY || key === process.env.FUND_BALANCE_NOTICE_WITNESS_KEY) {
      throw new ServiceUnavailableException("补充协议办理授权未配置");
    }
    return key;
  }

  private baseAmount(version: ContractVersion) {
    if (version.pricingNature === "framework" && version.amountLimitType === "unlimited") return null;
    return version.numericProtocolVersion === 2
      ? version.amountYuan?.toFixed(4) ?? null
      : businessAmountFromLegacyCents(version.amountCents);
  }

  private amount(input: string) {
    try {
      const result = normalizeBusinessAmount(input, { allowNegative: true });
      if (result !== null) return result;
    } catch {
      throw new BadRequestException("请输入可保存的变更金额，最多保留四位小数");
    }
    throw new BadRequestException("请填写变更金额");
  }

  private readRow(change: Omit<SignedChangeListRow, "appendixFileId">) {
    return {
      id: change.id,
      baseVersionId: change.baseVersionId,
      sequenceNo: change.sequenceNo,
      status: change.status,
      summary: change.summary,
      paymentAgreementText: change.paymentAgreementText,
      amountDeltaYuan: change.amountDeltaYuan.toFixed(4),
      precedingAmountYuan: change.precedingAmountYuan?.toFixed(4) ?? null,
      effectiveAmountYuan: change.effectiveAmountYuan?.toFixed(4) ?? null,
      reviewReason: change.reviewReason,
      reviewedAt: change.reviewedAt?.toISOString() ?? null,
      createdAt: change.createdAt.toISOString()
    };
  }
}
