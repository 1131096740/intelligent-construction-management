import {
  companyRepaymentCorrectionDelta,
  originalSourceKey,
  readLegacyTransferDebt,
  transferRepaymentUsage
} from "./company-transfer-legacy";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional, ServiceUnavailableException } from "@nestjs/common";
import { Prisma, type CompanyTransfer } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { AuthService } from "../auth/auth.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { AuditService } from "../audit/audit.service";
import { FileService } from "../file/file.service";
import { uploadMultipartPrivateFile, type DiskOrMemoryUploadedFile } from "../file/uploaded-file";
import { ledgerApprovalFacts } from "../approval/ledger-approval-facts";
import { snapshotApprovalSignature, withApprovalIdentity } from "../approval/approval-signature-snapshot";
import { resolveApprovalReviewIdentity } from "../approval/approval-review-identity";
import { chinaDateOnly, type RoleKey } from "@jiangkong/shared-domain";
import { acquireFileBusinessBindingTransactionLock } from "../file/file-business-binding";
import { lockActiveProjectForUpdate } from "../master-data/master-data-lifecycle";
import { assertPersistedProjectOwnCashNonNegative } from "../project/project-own-cash-coverage";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import { companyTransferCashAccess, companyTransferRoles } from "./company-transfer.access";
import {
  TRANSFER_APPROVAL_NODES,
  companyTransferV2Approvals,
  companyTransferV2Duties,
  isThirdPartyRepaymentTransfer,
  lockCompanyTransfers,
  optionalAccountIdentity,
  resolveOriginalTransferDebtSides,
  transferScope,
  transferTotals
} from "./company-transfer.domain";
import { companyRepaymentApprovals, companyRepaymentDuties, isProjectProxyRepayment } from "./company-transfer-repayment-approval";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { assertCanWithdrawApprovalInstanceBeforeFirstApproval } from "../approval/approval-withdrawal-guard";
import { CompanyTransferNotificationService } from "./company-transfer-notification.service";
import { IndependentRejectionNotificationService } from "../approval/independent-rejection-notification.service";
export interface CreateCompanyTransfer { kind: "storage" | "loan" | "repayment"; sourceCompanyId: string; destinationCompanyId: string; repaymentDebtorCompanyId?: string | null; sourceProjectId?: string | null; destinationProjectId?: string | null; sourceAccount?: string | null; destinationAccount?: string | null; accountRemark?: string | null; amountCents: string; originalTransferId?: string; originalProxyId?: string; originalFundMovementRelationshipId?: string; originalInterEntityRelationshipId?: string; originalOperationalPaymentId?: string; reason: string; evidenceFileId?: string | null; confirmationPassword: string; idempotencyKey: string }
const hash = (s: unknown) => createHash("sha256").update(JSON.stringify(s)).digest("hex");
@Injectable()
export class CompanyTransferService {
  constructor(private readonly prisma: PrismaService, private readonly visibility: ProjectVisibilityService, private readonly auth: AuthService, private readonly audit: AuditService, private readonly replay: OperatingSourceReplayService,
    @Optional() private readonly notifications?: CompanyTransferNotificationService,
    @Optional() private readonly rejectionNotifications?: IndependentRejectionNotificationService,
    @Optional() private readonly files?: FileService) { }

  async uploadEvidenceFile(
    actor: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey?: string
  ) {
    if (!file) throw new BadRequestException("请选择要上传的互转申请依据文件");
    if (!this.files) throw new ServiceUnavailableException("文件服务暂不可用，请稍后重试");

    await this.prisma.$transaction(async (tx) => {
      const globalRoles = await companyTransferRoles(tx, actor);
      if (globalRoles.some((role) => role === "finance_staff" || role === "finance_director")) {
        return;
      }
      const visibleProjectIds = await this.visibility.visibleProjectIdsInTransaction(tx, actor);
      if (globalRoles.includes("comprehensive_director") && visibleProjectIds.length > 0) {
        return;
      }
      if (visibleProjectIds.length > 0) {
        const scopes = await this.visibility.effectiveRoleKeysByProjectInTransaction(
          tx,
          actor,
          visibleProjectIds
        );
        const hasProjectFinance = visibleProjectIds.some((projectId) =>
          (scopes.get(projectId) ?? []).some(
            (role) => role === "finance_staff" || role === "finance_director"
          )
        );
        if (hasProjectFinance) {
          return;
        }
      }
      throw new ForbiddenException("当前账号无权上传公司互转申请依据");
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actor,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }
  private async access(tx: Prisma.TransactionClient, actor: string, projects: Array<string | null>, write = false) {
    const roles = await companyTransferRoles(tx, actor);
    if (write) {
      if (!await companyTransferCashAccess(tx,this.visibility,actor,projects,roles)) throw new ForbiddenException("公司互转须由所属资金范围的财务办理");
      return roles;
    }
    if (roles.some(r => ["finance_staff", "finance_director", "chairman", "general_manager", "deputy_general_manager"].includes(r))) return roles;
    if (projects.some(p => !p)) throw new ForbiddenException("无权查看或办理公司自有资金互转");
    const visible = await this.visibility.visibleProjectIdsInTransaction(tx, actor); if (projects.some(p => !visible.includes(p!))) throw new ForbiddenException("无权访问本次互转项目");
    const byProject = await this.visibility.effectiveRoleKeysByProjectInTransaction(tx, actor, projects as string[]);
    if (projects.some(p => !(byProject.get(p!) ?? []).some(r => ["finance_staff", "finance_director", "project_manager"].includes(r)))) throw new ForbiddenException("公司互转须由财务办理，项目负责人可查询所属项目"); return roles;
  }
  private async lock(tx: Prisma.TransactionClient, projects: Array<string | null>) { for (const p of [...new Set(projects.filter((p): p is string => !!p))].sort()) await lockActiveProjectForUpdate(tx, p); await lockCompanyTransfers(tx); }
  private async company(tx: Prisma.TransactionClient, id: string, projectId: string | null, date = new Date(), existingDebt = false, requireParticipant = true) {
    const c = await tx.companyEntity.findUnique({ where: { id } }); if (!c || (!existingDebt && !c.isActive) || !c.unifiedSocialCreditCode) throw new BadRequestException("请选择有完整法人档案的启用公司");
    if (projectId && requireParticipant && !existingDebt && !await tx.projectParticipatingCompany.findFirst({ where: { projectId, companyEntityId: id, effectiveFrom: { lte: date }, OR: [{ endedAt: null }, { endedAt: { gt: date } }] } })) throw new BadRequestException("公司在资金发生日不属于该项目的有效参与公司"); return { id: c.id, name: c.name, creditCode: c.unifiedSocialCreditCode };
  }
  private async original(tx: Prisma.TransactionClient, input: Pick<CompanyTransfer, "kind" | "originalTransferId" | "originalProxyId" | "originalFundMovementRelationshipId" | "originalInterEntityRelationshipId" | "originalOperationalPaymentId" | "sourceCompanyId" | "destinationCompanyId" | "repaymentDebtorCompanyId" | "sourceProjectId" | "destinationProjectId">, excludeId?: string, at?: Date) {
    const debtor = input.repaymentDebtorCompanyId ?? input.sourceCompanyId;
    if (input.kind !== "repayment") { if (input.originalTransferId || input.originalProxyId || input.originalFundMovementRelationshipId || input.originalInterEntityRelationshipId || input.originalOperationalPaymentId) throw new BadRequestException("仅归还可以关联原往来"); return; }
    if ([input.originalTransferId, input.originalProxyId, input.originalFundMovementRelationshipId, input.originalInterEntityRelationshipId, input.originalOperationalPaymentId].filter(Boolean).length !== 1) throw new BadRequestException("归还必须选择一笔原借款或公司间代付");
    let limit = 0n;
    if (input.originalTransferId) {
      const r = await tx.companyTransfer.findUnique({ where: { id: input.originalTransferId } });
      const sides = r && (!excludeId || r.id !== excludeId) ? resolveOriginalTransferDebtSides(r) : null;
      if (
        !r ||
        !sides ||
        sides.creditorCompanyId !== input.destinationCompanyId ||
        sides.debtorCompanyId !== debtor ||
        sides.creditorProjectId !== input.destinationProjectId ||
        sides.debtorProjectId !== input.sourceProjectId
      ) {
        throw new BadRequestException(
          r && isThirdPartyRepaymentTransfer(r)
            ? "归还双方和资金归属须对应原第三方代还形成的新往来"
            : "归还双方和资金归属必须与原借款相反"
        );
      }
      const v1NetReceived = transferTotals(await tx.companyTransferEvent.findMany({ where: { transferId: r.id, ...(at ? { occurredAt: { lte: at } } : {}) } })).netReceived;
      const v2ExecDelegate = (tx as unknown as { registeredCompanyTransferExecution?: { findMany?: (args: Record<string, unknown>) => Promise<Array<{ amountCents: bigint }>> } }).registeredCompanyTransferExecution;
      const v2Received = v2ExecDelegate?.findMany
        ? (await v2ExecDelegate.findMany({
            where: {
              transferId: r.id,
              status: "confirmed",
              ...(at ? { paidOn: { lte: chinaDateOnly(at) } } : {})
            },
            select: { amountCents: true }
          })).reduce((sum, item) => sum + item.amountCents, 0n)
        : 0n;
      const rawLimit = v1NetReceived + v2Received;
      limit = rawLimit > 0n ? rawLimit : 0n;
    }
    else if (input.originalProxyId) {
const r = await tx.contractProxyExecution.findUnique({ where: { id: input.originalProxyId! } }); const s = r?.frozenSource as { debtor?: { kind: string; id: string }; actualPayer?: { kind: string; id: string } } | undefined;
      if (!r || r.status !== "confirmed" || r.entryKind !== "payment" || s?.debtor?.kind !== "participating_company" || s.actualPayer?.kind !== "participating_company" || s.debtor.id !== debtor || s.actualPayer.id !== input.destinationCompanyId || r.projectId !== input.sourceProjectId || r.projectId !== input.destinationProjectId) throw new BadRequestException("请关联同项目、相反双方的已确认公司间代付");
      if (at && r.occurredAt > at) throw new BadRequestException("归还出款日期不能早于原代付");
      const old = await tx.contractProxyExecution.aggregate({ where: { originalId: r.id, status: { in: ["pending_confirm", "confirmed"] }, ...(at ? { occurredAt: { lte: at } } : {}) }, _sum: { amountCents: true } }); limit = r.amountCents - (old._sum.amountCents ?? 0n);
    }
    else { const legacy = await readLegacyTransferDebt(tx, input, at); if (!legacy || legacy.sourceCompanyId !== debtor || legacy.destinationCompanyId !== input.destinationCompanyId || legacy.sourceProjectId !== input.sourceProjectId || legacy.destinationProjectId !== input.destinationProjectId) throw new BadRequestException("归还双方和资金归属须对应原往来"); if (at && legacy.occurredAt > at) throw new BadRequestException("归还日期不能早于原往来确认"); limit = legacy.remainingCents; }
    const requests = await tx.companyTransfer.findMany({ where: { id: { not: excludeId ?? "" }, originalTransferId: input.originalTransferId, originalProxyId: input.originalProxyId, originalFundMovementRelationshipId: input.originalFundMovementRelationshipId, originalInterEntityRelationshipId: input.originalInterEntityRelationshipId, originalOperationalPaymentId: input.originalOperationalPaymentId, status: { in: ["submitted", "approved"] } } });
    for (const r of requests) {
      if (at) {
        const totals = transferTotals(await tx.companyTransferEvent.findMany({ where: { transferId: r.id, occurredAt: { lte: at } } }));
        const v2ExecDelegate = (tx as unknown as { registeredCompanyTransferExecution?: { findMany?: (args: Record<string, unknown>) => Promise<Array<{ amountCents: bigint }>> } }).registeredCompanyTransferExecution;
        const v2Paid = v2ExecDelegate?.findMany
          ? (await v2ExecDelegate.findMany({
              where: { transferId: r.id, status: "confirmed", paidOn: { lte: chinaDateOnly(at) } },
              select: { amountCents: true }
            })).reduce((sum, item) => sum + item.amountCents, 0n)
          : 0n;
        limit -= (totals.sent - totals.returned) + v2Paid;
      }
      else { const returned = await tx.companyTransferEvent.aggregate({ where: { transferId: r.id, kind: "returned" }, _sum: { amountCents: true } }); limit -= (r.amountCents - (r.voidedRemainingAmountCents ?? 0n)) - (returned._sum.amountCents ?? 0n); }
    }
    return limit - await companyRepaymentCorrectionDelta(tx, input, at, false, excludeId);
  }
  async create(actor: string, input: CreateCompanyTransfer) {
    if (!input || ![input.sourceCompanyId, input.destinationCompanyId, input.reason, input.idempotencyKey].every(v => typeof v === "string" && v.trim()) || input.reason.length > 2000 || !/^\d{1,16}$/u.test(input.amountCents) || BigInt(input.amountCents) <= 0n) throw new BadRequestException("请完整填写互转金额、用途和双方公司");
    if (input.sourceCompanyId === input.destinationCompanyId) throw new BadRequestException("公司互转须选择两家不同公司");
    const accountRemark = typeof input.accountRemark === "string" && input.accountRemark.trim() ? input.accountRemark.trim() : null;
    if (accountRemark && accountRemark.length > 500) throw new BadRequestException("银行账号备注最多五百字");
    const evidenceFileId = typeof input.evidenceFileId === "string" && input.evidenceFileId.trim() ? input.evidenceFileId.trim() : null;
    const repaymentDebtorCompanyId = input.kind === "repayment" ? (input.repaymentDebtorCompanyId ?? input.sourceCompanyId) : null;
    if (input.kind !== "repayment" && input.repaymentDebtorCompanyId) throw new BadRequestException("仅归还已有往来可指定代还债务人");
    if (repaymentDebtorCompanyId === input.destinationCompanyId) throw new BadRequestException("代还债务人不能与原债权公司相同");
    const thirdPartyRepayment = !!repaymentDebtorCompanyId && repaymentDebtorCompanyId !== input.sourceCompanyId;
    const sourceProjectId = input.sourceProjectId || null, destinationProjectId = input.destinationProjectId || null; transferScope(input.kind, sourceProjectId, destinationProjectId);
    const source = optionalAccountIdentity(input.sourceAccount), destination = optionalAccountIdentity(input.destinationAccount), amount = BigInt(input.amountCents);
    const fingerprint = hash({ ...input, protocolVersion: 2, accountRemark, evidenceFileId, sourceAccount: source.hash, destinationAccount: destination.hash, confirmationPassword: undefined, actor });
    const hasPreCheckPrisma = typeof (this.prisma as unknown as { companyTransfer?: { findUnique?: unknown } })?.companyTransfer?.findUnique === "function"
      && typeof (this.prisma as unknown as { $queryRaw?: unknown }).$queryRaw === "function";
    if (hasPreCheckPrisma) {
      await this.access(this.prisma, actor, [sourceProjectId, destinationProjectId], true);
      const prior = await this.prisma.companyTransfer.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (prior) {
        if (prior.requestFingerprint !== fingerprint) throw new ConflictException("操作凭据已用于另一申请");
        return { id: prior.id, code: prior.code, status: prior.status };
      }
    }
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, password: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    const preparedPassword = typeof authLike.preparePasswordConfirmation === "function" && typeof authLike.assertConfirmedPasswordInTransaction === "function"
      ? await authLike.preparePasswordConfirmation(actor, input.confirmationPassword)
      : (await this.auth.confirmPassword(actor, input.confirmationPassword), null);
    const result = await this.prisma.$transaction(async tx => {
      if (preparedPassword) await authLike.assertConfirmedPasswordInTransaction!(tx, actor, preparedPassword.passwordHash);
      const lineage = { kind: input.kind, sourceCompanyId: input.sourceCompanyId, destinationCompanyId: input.destinationCompanyId, repaymentDebtorCompanyId, sourceProjectId, destinationProjectId, originalTransferId: input.originalTransferId ?? null, originalProxyId: input.originalProxyId ?? null, originalFundMovementRelationshipId: input.originalFundMovementRelationshipId ?? null, originalInterEntityRelationshipId: input.originalInterEntityRelationshipId ?? null, originalOperationalPaymentId: input.originalOperationalPaymentId ?? null };
      await this.access(tx, actor, [sourceProjectId, destinationProjectId], true);
      await this.lock(tx, [sourceProjectId, destinationProjectId]);
      const prior = await tx.companyTransfer.findUnique({ where: { idempotencyKey: input.idempotencyKey } }); if (prior) { if (prior.requestFingerprint !== fingerprint) throw new ConflictException("操作凭据已用于另一申请"); return { id: prior.id, code: prior.code, status: prior.status }; }
      const sourceParty = await this.company(tx, input.sourceCompanyId, sourceProjectId, new Date(), input.kind === "repayment" && !thirdPartyRepayment, !thirdPartyRepayment);
      const parties = { source: sourceParty, destination: await this.company(tx, input.destinationCompanyId, destinationProjectId, new Date(), input.kind === "repayment"),
        ...(thirdPartyRepayment ? { debtor: await this.company(tx, repaymentDebtorCompanyId!, sourceProjectId, new Date(), true) } : {}) };
      const remaining = await this.original(tx, lineage); if (remaining !== undefined && amount > remaining) throw new ConflictException("归还超过原往来尚未清偿及未被申请占用的金额");
      let evidence: { id: string; contentSha256: string } | null = null;
      if (evidenceFileId) {
        await acquireFileBusinessBindingTransactionLock(tx);
        const found = await tx.fileObject.findUnique({ where: { id: evidenceFileId } });
        if (!found || found.uploadedByUserId !== actor || found.storageStatus !== "active" || !found.contentSha256) {
          throw new BadRequestException("请上传本人持有的有效互转申请依据");
        }
        evidence = { id: found.id, contentSha256: found.contentSha256 };
      }
      const id = randomUUID(), code = `HZ-${chinaDateOnly(new Date()).replaceAll("-", "")}-${id.slice(0, 8).toUpperCase()}`;
      const duties = companyTransferV2Duties();
      const approvers = await tx.$queryRaw<Array<{ id: string; key: string }>>`SELECT u."id", p."key" FROM "User" u JOIN "UserPosition" up ON up."userId"=u."id" JOIN "Position" p ON p."id"=up."positionId" WHERE u."isActive"=TRUE AND up."projectId" IS NULL AND p."key" IN ('finance_director','chairman','general_manager')`;
      if (!approvers.some(a => a.key === "finance_director")) {
        throw new ConflictException("尚无启用的财务主管可审批，请先配置财务主管岗位");
      }
      if (!approvers.some(a => a.key === "chairman" || a.key === "general_manager")) {
        throw new ConflictException("尚无启用的董事长或总经理可审批，请先配置审批岗位");
      }
      const approval = await tx.approvalInstance.create({ data: { flowType: "company_transfer.approve", businessType: "company_transfer", businessId: id, status: "in_progress", currentNodeIndex: 0, frozenNodes: duties as Prisma.InputJsonValue, applicantUserId: actor } });
      const row = await tx.companyTransfer.create({ data: { id, code, protocolVersion: 2, accountRemark, ...lineage, requiresParallelRepaymentApproval: false, sourceAccountHash: source.hash, sourceAccountLast4: source.last4, destinationAccountHash: destination.hash, destinationAccountLast4: destination.last4, amountCents: amount, reason: input.reason.trim(), evidenceFileId: evidence?.id ?? null, evidenceSha256: evidence?.contentSha256 ?? null, frozenParties: parties, approvalInstanceId: approval.id, applicantUserId: actor, idempotencyKey: input.idempotencyKey, requestFingerprint: fingerprint } });
      await this.audit.record(tx, { actorUserId: actor, action: "company_transfer.submit", businessType: "company_transfer", businessId: id, metadata: { code, kind: input.kind, protocolVersion: 2, ...(thirdPartyRepayment ? { repaymentDebtorCompanyId } : {}) } });
      await this.notifications?.queueParallelReview(tx, row, approval);
      return { id, code, status: row.status };
    }, { timeout: 30000 });
    void this.notifications?.afterCommit();
    return result;
  }
  async updateDraft(actor: string, id: string, input: {
    kind: "storage" | "loan" | "repayment";
    sourceCompanyId: string;
    destinationCompanyId: string;
    repaymentDebtorCompanyId?: string | null;
    sourceProjectId?: string | null;
    destinationProjectId?: string | null;
    sourceAccount?: string | null;
    destinationAccount?: string | null;
    accountRemark?: string | null;
    amountCents: string;
    originalTransferId?: string | null;
    originalProxyId?: string | null;
    originalFundMovementRelationshipId?: string | null;
    originalInterEntityRelationshipId?: string | null;
    originalOperationalPaymentId?: string | null;
    reason: string;
    evidenceFileId?: string | null;
  }) {
    if (!input || ![input.sourceCompanyId, input.destinationCompanyId, input.reason].every(v => typeof v === "string" && v.trim()) || input.reason.length > 2000 || !/^\d{1,16}$/u.test(input.amountCents) || BigInt(input.amountCents) <= 0n) {
      throw new BadRequestException("请完整填写互转金额、用途和双方公司");
    }
    if (input.sourceCompanyId === input.destinationCompanyId) throw new BadRequestException("公司互转须选择两家不同公司");
    const accountRemark = typeof input.accountRemark === "string" && input.accountRemark.trim() ? input.accountRemark.trim() : null;
    if (accountRemark && accountRemark.length > 500) throw new BadRequestException("银行账号备注最多五百字");
    const repaymentDebtorCompanyId = input.kind === "repayment" ? (input.repaymentDebtorCompanyId ?? input.sourceCompanyId) : null;
    if (input.kind !== "repayment" && input.repaymentDebtorCompanyId) throw new BadRequestException("仅归还可以指定代还债务人");
    if (repaymentDebtorCompanyId === input.destinationCompanyId) throw new BadRequestException("代还债务人不能与原债权公司相同");
    const thirdPartyRepayment = !!repaymentDebtorCompanyId && repaymentDebtorCompanyId !== input.sourceCompanyId;
    const sourceProjectId = input.sourceProjectId || null;
    const destinationProjectId = input.destinationProjectId || null;
    transferScope(input.kind, sourceProjectId, destinationProjectId);
    const amount = BigInt(input.amountCents);

    return this.prisma.$transaction(async tx => {
      const initial = await tx.companyTransfer.findUnique({ where: { id } });
      if (!initial) throw new NotFoundException("互转申请不存在");
      if (initial.applicantUserId !== actor) throw new ForbiddenException("仅原申请人可以编辑互转草稿");
      if (initial.status !== "draft") throw new ConflictException("仅草稿状态的互转申请支持编辑");

      await this.access(tx, actor, [initial.sourceProjectId, initial.destinationProjectId, sourceProjectId, destinationProjectId], true);
      await this.lock(tx, [initial.sourceProjectId, initial.destinationProjectId, sourceProjectId, destinationProjectId]);

      const row = await tx.companyTransfer.findUniqueOrThrow({ where: { id } });
      if (row.applicantUserId !== actor) throw new ForbiddenException("仅原申请人可以编辑互转草稿");
      if (row.status !== "draft") throw new ConflictException("仅草稿状态的互转申请支持编辑");

      const source = input.sourceAccount !== undefined
        ? optionalAccountIdentity(input.sourceAccount)
        : { hash: row.sourceAccountHash, last4: row.sourceAccountLast4 };
      const destination = input.destinationAccount !== undefined
        ? optionalAccountIdentity(input.destinationAccount)
        : { hash: row.destinationAccountHash, last4: row.destinationAccountLast4 };

      const lineage = {
        kind: input.kind,
        sourceCompanyId: input.sourceCompanyId,
        destinationCompanyId: input.destinationCompanyId,
        repaymentDebtorCompanyId,
        sourceProjectId,
        destinationProjectId,
        originalTransferId: input.kind === "repayment" ? (input.originalTransferId || null) : null,
        originalProxyId: input.kind === "repayment" ? (input.originalProxyId || null) : null,
        originalFundMovementRelationshipId: input.kind === "repayment" ? (input.originalFundMovementRelationshipId || null) : null,
        originalInterEntityRelationshipId: input.kind === "repayment" ? (input.originalInterEntityRelationshipId || null) : null,
        originalOperationalPaymentId: input.kind === "repayment" ? (input.originalOperationalPaymentId || null) : null
      };

      const sourceParty = await this.company(tx, input.sourceCompanyId, sourceProjectId, new Date(), input.kind === "repayment" && !thirdPartyRepayment, !thirdPartyRepayment);
      const parties = {
        source: sourceParty,
        destination: await this.company(tx, input.destinationCompanyId, destinationProjectId, new Date(), input.kind === "repayment"),
        ...(thirdPartyRepayment ? { debtor: await this.company(tx, repaymentDebtorCompanyId!, sourceProjectId, new Date(), true) } : {})
      };
      const remaining = await this.original(tx, lineage, row.id);
      if (remaining !== undefined && amount > remaining) {
        throw new ConflictException("归还超过原往来尚未清偿及未被申请占用的金额");
      }

      let evidenceFileId = row.evidenceFileId;
      let evidenceSha256 = row.evidenceSha256;
      if (input.evidenceFileId !== undefined) {
        const trimmedEvidence = typeof input.evidenceFileId === "string" && input.evidenceFileId.trim() ? input.evidenceFileId.trim() : null;
        if (!trimmedEvidence) {
          evidenceFileId = null;
          evidenceSha256 = null;
        } else if (trimmedEvidence !== row.evidenceFileId) {
          await acquireFileBusinessBindingTransactionLock(tx);
          const found = await tx.fileObject.findUnique({ where: { id: trimmedEvidence } });
          if (!found || found.uploadedByUserId !== actor || found.storageStatus !== "active" || !found.contentSha256) {
            throw new BadRequestException("请上传本人持有的有效互转申请依据");
          }
          evidenceFileId = found.id;
          evidenceSha256 = found.contentSha256;
        }
      }

      let requiresParallelRepaymentApproval = false;
      if ((row.protocolVersion ?? 1) === 1) {
        let movementEntryKind: string | undefined;
        if (lineage.originalFundMovementRelationshipId && typeof tx.fundMovementRelationshipEntry?.findUnique === "function") {
          const movement = await tx.fundMovementRelationshipEntry.findUnique({
            where: { id: lineage.originalFundMovementRelationshipId },
            select: { entryKind: true }
          });
          movementEntryKind = movement?.entryKind;
        }
        requiresParallelRepaymentApproval = isProjectProxyRepayment(lineage, movementEntryKind);
      }

      const fingerprint = hash({
        draftOf: row.id,
        protocolVersion: row.protocolVersion ?? 2,
        ...lineage,
        accountRemark,
        amountCents: input.amountCents,
        reason: input.reason.trim(),
        evidenceFileId,
        sourceAccount: source.hash,
        destinationAccount: destination.hash,
        actor
      });

      await tx.companyTransfer.update({
        where: { id: row.id },
        data: {
          ...lineage,
          accountRemark,
          requiresParallelRepaymentApproval,
          sourceAccountHash: source.hash,
          sourceAccountLast4: source.last4,
          destinationAccountHash: destination.hash,
          destinationAccountLast4: destination.last4,
          amountCents: amount,
          reason: input.reason.trim(),
          evidenceFileId,
          evidenceSha256,
          frozenParties: parties,
          status: "draft",
          approvalInstanceId: null,
          requestFingerprint: fingerprint
        }
      });

      await this.audit.record(tx, {
        actorUserId: actor,
        action: "company_transfer.draft.save",
        businessType: "company_transfer",
        businessId: row.id,
        metadata: { code: row.code, kind: input.kind, amountCents: input.amountCents }
      });

      return { id: row.id, code: row.code, status: "draft" };
    }, { timeout: 30000 });
  }

  async resubmit(actor: string, id: string, input: {
    kind?: "storage" | "loan" | "repayment";
    sourceCompanyId?: string;
    destinationCompanyId?: string;
    repaymentDebtorCompanyId?: string | null;
    sourceProjectId?: string | null;
    destinationProjectId?: string | null;
    sourceAccount?: string | null;
    destinationAccount?: string | null;
    accountRemark?: string | null;
    amountCents?: string;
    originalTransferId?: string | null;
    originalProxyId?: string | null;
    originalFundMovementRelationshipId?: string | null;
    originalInterEntityRelationshipId?: string | null;
    originalOperationalPaymentId?: string | null;
    reason?: string;
    evidenceFileId?: string | null;
  } = {}) {
    const result = await this.prisma.$transaction(async tx => {
      const initial = await tx.companyTransfer.findUnique({ where: { id } });
      if (!initial) throw new NotFoundException("互转申请不存在");
      if (initial.applicantUserId !== actor) throw new ForbiddenException("仅原申请人可以重新提交互转草稿");
      if (initial.status !== "draft") throw new ConflictException("仅草稿状态的互转申请支持重新提交审批");

      const kind = input.kind ?? (initial.kind as "storage" | "loan" | "repayment");
      const sourceCompanyId = input.sourceCompanyId ?? initial.sourceCompanyId;
      const destinationCompanyId = input.destinationCompanyId ?? initial.destinationCompanyId;
      const reasonText = input.reason !== undefined ? input.reason : initial.reason;
      const amountCentsText = input.amountCents !== undefined ? input.amountCents : initial.amountCents.toString();
      if (![sourceCompanyId, destinationCompanyId, reasonText].every(v => typeof v === "string" && v.trim()) || reasonText.length > 2000 || !/^\d{1,16}$/u.test(amountCentsText) || BigInt(amountCentsText) <= 0n) {
        throw new BadRequestException("请完整填写互转金额、用途和双方公司");
      }
      if (sourceCompanyId === destinationCompanyId) throw new BadRequestException("公司互转须选择两家不同公司");
      const accountRemark = input.accountRemark !== undefined
        ? (typeof input.accountRemark === "string" && input.accountRemark.trim() ? input.accountRemark.trim() : null)
        : initial.accountRemark;
      if (accountRemark && accountRemark.length > 500) throw new BadRequestException("银行账号备注最多五百字");
      const repaymentDebtorCompanyId = kind === "repayment"
        ? (input.repaymentDebtorCompanyId !== undefined ? (input.repaymentDebtorCompanyId || sourceCompanyId) : (initial.repaymentDebtorCompanyId ?? sourceCompanyId))
        : null;
      if (kind !== "repayment" && input.repaymentDebtorCompanyId) throw new BadRequestException("仅归还可以指定代还债务人");
      if (repaymentDebtorCompanyId === destinationCompanyId) throw new BadRequestException("代还债务人不能与原债权公司相同");
      const thirdPartyRepayment = !!repaymentDebtorCompanyId && repaymentDebtorCompanyId !== sourceCompanyId;
      const sourceProjectId = input.sourceProjectId !== undefined ? (input.sourceProjectId || null) : initial.sourceProjectId;
      const destinationProjectId = input.destinationProjectId !== undefined ? (input.destinationProjectId || null) : initial.destinationProjectId;
      transferScope(kind, sourceProjectId, destinationProjectId);
      const amount = BigInt(amountCentsText);

      await this.access(tx, actor, [initial.sourceProjectId, initial.destinationProjectId, sourceProjectId, destinationProjectId], true);
      await this.lock(tx, [initial.sourceProjectId, initial.destinationProjectId, sourceProjectId, destinationProjectId]);

      const row = await tx.companyTransfer.findUniqueOrThrow({ where: { id } });
      if (row.applicantUserId !== actor) throw new ForbiddenException("仅原申请人可以重新提交互转草稿");
      if (row.status !== "draft") throw new ConflictException("仅草稿状态的互转申请支持重新提交审批");

      const source = input.sourceAccount !== undefined
        ? optionalAccountIdentity(input.sourceAccount)
        : { hash: row.sourceAccountHash, last4: row.sourceAccountLast4 };
      const destination = input.destinationAccount !== undefined
        ? optionalAccountIdentity(input.destinationAccount)
        : { hash: row.destinationAccountHash, last4: row.destinationAccountLast4 };

      const hasExplicitOriginOverride =
        input.originalTransferId !== undefined ||
        input.originalProxyId !== undefined ||
        input.originalFundMovementRelationshipId !== undefined ||
        input.originalInterEntityRelationshipId !== undefined ||
        input.originalOperationalPaymentId !== undefined;
      const lineage = {
        kind,
        sourceCompanyId,
        destinationCompanyId,
        repaymentDebtorCompanyId,
        sourceProjectId,
        destinationProjectId,
        originalTransferId: kind !== "repayment" ? null : (hasExplicitOriginOverride ? (input.originalTransferId || null) : row.originalTransferId),
        originalProxyId: kind !== "repayment" ? null : (hasExplicitOriginOverride ? (input.originalProxyId || null) : row.originalProxyId),
        originalFundMovementRelationshipId: kind !== "repayment" ? null : (hasExplicitOriginOverride ? (input.originalFundMovementRelationshipId || null) : row.originalFundMovementRelationshipId),
        originalInterEntityRelationshipId: kind !== "repayment" ? null : (hasExplicitOriginOverride ? (input.originalInterEntityRelationshipId || null) : row.originalInterEntityRelationshipId),
        originalOperationalPaymentId: kind !== "repayment" ? null : (hasExplicitOriginOverride ? (input.originalOperationalPaymentId || null) : row.originalOperationalPaymentId)
      };

      const sourceParty = await this.company(tx, sourceCompanyId, sourceProjectId, new Date(), kind === "repayment" && !thirdPartyRepayment, !thirdPartyRepayment);
      const parties = {
        source: sourceParty,
        destination: await this.company(tx, destinationCompanyId, destinationProjectId, new Date(), kind === "repayment"),
        ...(thirdPartyRepayment ? { debtor: await this.company(tx, repaymentDebtorCompanyId!, sourceProjectId, new Date(), true) } : {})
      };
      const remaining = await this.original(tx, lineage, row.id);
      if (remaining !== undefined && amount > remaining) {
        throw new ConflictException("归还超过原往来尚未清偿及未被申请占用的金额");
      }

      let evidenceFileId = row.evidenceFileId;
      let evidenceSha256 = row.evidenceSha256;
      if (input.evidenceFileId !== undefined) {
        const trimmedEvidence = typeof input.evidenceFileId === "string" && input.evidenceFileId.trim() ? input.evidenceFileId.trim() : null;
        if (!trimmedEvidence) {
          evidenceFileId = null;
          evidenceSha256 = null;
        } else {
          await acquireFileBusinessBindingTransactionLock(tx);
          const found = await tx.fileObject.findUnique({ where: { id: trimmedEvidence } });
          if (!found || found.uploadedByUserId !== actor || found.storageStatus !== "active" || !found.contentSha256) {
            throw new BadRequestException("请上传本人持有的有效互转申请依据");
          }
          evidenceFileId = found.id;
          evidenceSha256 = found.contentSha256;
        }
      } else if (evidenceFileId) {
        const found = await tx.fileObject.findUnique({ where: { id: evidenceFileId } });
        if (!found || found.storageStatus !== "active" || found.contentSha256 !== evidenceSha256) {
          throw new ConflictException("原互转申请依据附件已失效，请重新上传后再提交");
        }
      }

      const isV2 = (row.protocolVersion ?? 1) === 2;
      let requiresParallelRepaymentApproval = false;
      let frozenNodes: unknown;
      if (isV2) {
        const approvers = await tx.$queryRaw<Array<{ id: string; key: string }>>`SELECT u."id", p."key" FROM "User" u JOIN "UserPosition" up ON up."userId"=u."id" JOIN "Position" p ON p."id"=up."positionId" WHERE u."isActive"=TRUE AND up."projectId" IS NULL AND p."key" IN ('finance_director','chairman','general_manager')`;
        if (!approvers.some(a => a.key === "finance_director")) {
          throw new ConflictException("尚无启用的财务主管可审批，请先配置财务主管岗位");
        }
        if (!approvers.some(a => a.key === "chairman" || a.key === "general_manager")) {
          throw new ConflictException("尚无启用的董事长或总经理可审批，请先配置审批岗位");
        }
        frozenNodes = companyTransferV2Duties();
      } else {
        let movementEntryKind: string | undefined;
        if (lineage.originalFundMovementRelationshipId && typeof tx.fundMovementRelationshipEntry?.findUnique === "function") {
          const movement = await tx.fundMovementRelationshipEntry.findUnique({
            where: { id: lineage.originalFundMovementRelationshipId },
            select: { entryKind: true }
          });
          movementEntryKind = movement?.entryKind;
        }
        requiresParallelRepaymentApproval = isProjectProxyRepayment(lineage, movementEntryKind);
        frozenNodes = requiresParallelRepaymentApproval ? companyRepaymentDuties() : TRANSFER_APPROVAL_NODES;
      }

      const approval = await tx.approvalInstance.create({
        data: {
          flowType: "company_transfer.approve",
          businessType: "company_transfer",
          businessId: row.id,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: frozenNodes as Prisma.InputJsonValue,
          applicantUserId: actor
        }
      });

      await tx.approvalActionLog.create({
        data: {
          approvalInstanceId: approval.id,
          actorUserId: actor,
          action: "resubmit",
          comment: reasonText.trim()
        }
      });

      const fingerprint = hash({
        resubmitOf: row.id,
        approvalInstanceId: approval.id,
        protocolVersion: row.protocolVersion ?? 2,
        ...lineage,
        accountRemark,
        amountCents: amountCentsText,
        reason: reasonText.trim(),
        evidenceFileId,
        sourceAccount: source.hash,
        destinationAccount: destination.hash,
        actor
      });

      const updated = await tx.companyTransfer.update({
        where: { id: row.id },
        data: {
          ...lineage,
          accountRemark,
          requiresParallelRepaymentApproval,
          sourceAccountHash: source.hash,
          sourceAccountLast4: source.last4,
          destinationAccountHash: destination.hash,
          destinationAccountLast4: destination.last4,
          amountCents: amount,
          reason: reasonText.trim(),
          evidenceFileId,
          evidenceSha256,
          frozenParties: parties,
          status: "submitted",
          approvalInstanceId: approval.id,
          approvedByUserId: null,
          approvedAt: null,
          requestFingerprint: fingerprint
        }
      });

      await this.audit.record(tx, {
        actorUserId: actor,
        action: "company_transfer.resubmit",
        businessType: "company_transfer",
        businessId: row.id,
        metadata: {
          code: row.code,
          kind,
          protocolVersion: row.protocolVersion ?? 2,
          approvalInstanceId: approval.id
        }
      });

      await this.notifications?.queueParallelReview(tx, updated, approval);
      return { id: row.id, code: row.code, status: "submitted", approvalInstanceId: approval.id };
    }, { timeout: 30000 });
    void this.notifications?.afterCommit();
    return result;
  }

  async abandon(actor: string, id: string, input: { reason?: string } = {}) {
    const reason = typeof input?.reason === "string" && input.reason.trim() ? input.reason.trim() : "申请人主动放弃草稿";
    return this.prisma.$transaction(async tx => {
      const initial = await tx.companyTransfer.findUnique({ where: { id } });
      if (!initial) throw new NotFoundException("互转申请不存在");
      if (initial.applicantUserId !== actor) throw new ForbiddenException("仅原申请人可以放弃互转草稿");
      if (initial.status !== "draft") throw new ConflictException("仅草稿状态的互转申请支持放弃");

      await this.lock(tx, [initial.sourceProjectId, initial.destinationProjectId]);
      const row = await tx.companyTransfer.findUniqueOrThrow({ where: { id } });
      if (row.applicantUserId !== actor) throw new ForbiddenException("仅原申请人可以放弃互转草稿");
      if (row.status !== "draft") throw new ConflictException("仅草稿状态的互转申请支持放弃");

      await tx.companyTransfer.update({
        where: { id: row.id },
        data: {
          status: "abandoned",
          approvalInstanceId: null
        }
      });

      await this.audit.record(tx, {
        actorUserId: actor,
        action: "company_transfer.abandon",
        businessType: "company_transfer",
        businessId: row.id,
        metadata: { code: row.code, reason }
      });

      return { id: row.id, code: row.code, status: "abandoned" };
    });
  }

  async decide(actor: string, id: string, input: { action: "approve" | "reject" | "withdraw" | "return_to_previous" | "reject_previous"; comment?: string; confirmationPassword?: string; nodeIndex?: number; selfReviewReason?: string }) {
    if (!input || !["approve", "reject", "withdraw", "return_to_previous", "reject_previous"].includes(input.action)) throw new BadRequestException("审批动作不正确");
    const isReturnToPrevious = input.action === "return_to_previous" || input.action === "reject_previous";
    if (input.action !== "approve" && input.action !== "withdraw" && !input.comment?.trim()) throw new BadRequestException("请说明退回原因");
    const hasPreCheckPrisma = typeof (this.prisma as unknown as { companyTransfer?: { findUnique?: unknown } })?.companyTransfer?.findUnique === "function"
      && typeof (this.prisma as unknown as { $queryRaw?: unknown }).$queryRaw === "function";
    if (hasPreCheckPrisma) {
      const initial = await this.prisma.companyTransfer.findUnique({ where: { id } });
      if (!initial) throw new NotFoundException("互转申请不存在");
      const isV2 = (initial.protocolVersion ?? 1) === 2;
      if (!isV2 && !initial.requiresParallelRepaymentApproval) await this.access(this.prisma, actor, [initial.sourceProjectId, initial.destinationProjectId]);
      const approval = await this.prisma.approvalInstance.findUnique({ where: { id: initial.approvalInstanceId! } });
      if (!approval) throw new NotFoundException("互转审批实例不存在");
      const nodes = approval.frozenNodes;
      const parallel = (isV2 || initial.requiresParallelRepaymentApproval) && isParallelApprovalRound(nodes);
      const managedRound = (isV2 || initial.requiresParallelRepaymentApproval) && (parallel || isSerialApprovalRound(nodes));
      if ((isV2 || initial.requiresParallelRepaymentApproval) && !managedRound) throw new ConflictException("互转审批职责配置已变化，请核对");
      if (isReturnToPrevious && parallel) throw new BadRequestException("并联审批只能退回原申请人修改");
      const roles = await companyTransferRoles(this.prisma, actor);
      if (managedRound && !isV2 && !roles.some(role => ["finance_director", "chairman", "general_manager"].includes(role)) &&
          !(await this.visibility.visibleProjectIdsInTransaction(this.prisma, actor)).includes(initial.sourceProjectId!)) {
        throw new ForbiddenException("无权办理本次互转");
      }
      if (initial.status === "approved" && input.action === "approve" && initial.approvedByUserId === actor) return { id, status: initial.status };
      if (initial.status !== "submitted" || approval.status !== "in_progress") throw new ConflictException("审批已结束，请刷新核对");
      const parallelDuties = managedRound
        ? (isV2
          ? await companyTransferV2Approvals(this.prisma, actor, initial.applicantUserId, nodes as Record<string, unknown>[], approval.currentNodeIndex)
          : await companyRepaymentApprovals(this.prisma, this.visibility, actor, initial.sourceProjectId!, initial.applicantUserId, nodes as Record<string, unknown>[], approval.currentNodeIndex))
        : [];
      const matchedDuty = managedRound
        ? (input.nodeIndex !== undefined
          ? parallelDuties.find(duty => duty.nodeIndex === input.nodeIndex)
          : (isV2 && parallelDuties.length === 1 ? parallelDuties[0] : undefined))
        : undefined;
      const identity = managedRound
        ? matchedDuty?.identity
        : resolveApprovalReviewIdentity({ node: (nodes as Prisma.JsonArray)[0] as object, actorUserId: actor, actorRoleKeys: roles as RoleKey[] });
      if (input.action === "withdraw") {
        if (initial.applicantUserId !== actor || (!isV2 && managedRound && !roles.includes("comprehensive_director"))) throw new ForbiddenException("仅申请人可撤回未审批申请");
        await assertCanWithdrawApprovalInstanceBeforeFirstApproval(this.prisma, approval);
      } else if ((!managedRound && initial.applicantUserId === actor) || !identity) {
        throw new ForbiddenException(managedRound ? "当前账号无权办理这项待审批职责" : "须由独立的董事长或总经理终审");
      }
    }
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, password: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    const needsDecisionPassword = input.action !== "withdraw";
    if (needsDecisionPassword && !input.confirmationPassword) {
      throw new BadRequestException("请输入当前登录密码");
    }
    const preparedPassword = needsDecisionPassword
      ? (typeof authLike.preparePasswordConfirmation === "function" && typeof authLike.assertConfirmedPasswordInTransaction === "function"
          ? await authLike.preparePasswordConfirmation(actor, input.confirmationPassword!)
          : (await this.auth.confirmPassword(actor, input.confirmationPassword!), null))
      : null;
    let queuedNextNotice = false;
    const result = await this.prisma.$transaction(async tx => {
      if (preparedPassword) await authLike.assertConfirmedPasswordInTransaction!(tx, actor, preparedPassword.passwordHash);
      const initial = await tx.companyTransfer.findUnique({ where: { id } }); if (!initial) throw new NotFoundException("互转申请不存在"); const isV2Init = (initial.protocolVersion ?? 1) === 2; if (!isV2Init && !initial.requiresParallelRepaymentApproval) await this.access(tx, actor, [initial.sourceProjectId, initial.destinationProjectId]); await this.lock(tx, [initial.sourceProjectId, initial.destinationProjectId]);
      const row = await tx.companyTransfer.findUniqueOrThrow({ where: { id } }), approval = await tx.approvalInstance.findUniqueOrThrow({ where: { id: row.approvalInstanceId! } });
      const isV2 = (row.protocolVersion ?? 1) === 2;
      const rawNodes = approval.frozenNodes;
      const parallel = (isV2 || row.requiresParallelRepaymentApproval) && isParallelApprovalRound(rawNodes);
      const managedRound = (isV2 || row.requiresParallelRepaymentApproval) && (parallel || isSerialApprovalRound(rawNodes));
      if ((isV2 || row.requiresParallelRepaymentApproval) && !managedRound) throw new ConflictException("互转审批职责配置已变化，请核对");
      const nodes = (Array.isArray(rawNodes) ? rawNodes : []) as Array<Record<string, unknown>>;
      const roles = await companyTransferRoles(tx, actor);
      if (managedRound && !isV2 && !roles.some(role => ["finance_director", "chairman", "general_manager"].includes(role)) &&
          !(await this.visibility.visibleProjectIdsInTransaction(tx, actor)).includes(row.sourceProjectId!)) {
        throw new ForbiddenException("无权办理本次互转");
      }
      if (row.status === "approved" && input.action === "approve" && row.approvedByUserId === actor) return { id, status: row.status };
      if (row.status !== "submitted" || approval.status !== "in_progress") throw new ConflictException("审批已结束，请刷新核对");
      const parallelDuties = managedRound
        ? (isV2
          ? await companyTransferV2Approvals(tx, actor, row.applicantUserId, nodes, approval.currentNodeIndex)
          : await companyRepaymentApprovals(tx, this.visibility, actor, row.sourceProjectId!, row.applicantUserId, nodes, approval.currentNodeIndex))
        : [];
      const matchedDuty = managedRound
        ? (input.nodeIndex !== undefined
          ? parallelDuties.find(duty => duty.nodeIndex === input.nodeIndex)
          : (isV2 && parallelDuties.length === 1 ? parallelDuties[0] : undefined))
        : undefined;
      const resolvedNodeIndex = matchedDuty?.nodeIndex ?? input.nodeIndex ?? approval.currentNodeIndex;
      const identity = managedRound
        ? matchedDuty?.identity
        : resolveApprovalReviewIdentity({ node: (nodes as Prisma.JsonArray)[0] as object, actorUserId: actor, actorRoleKeys: roles as RoleKey[] });
      if (input.action === "withdraw") {
        if (row.applicantUserId !== actor || (!isV2 && managedRound && !roles.includes("comprehensive_director"))) throw new ForbiddenException("仅申请人可撤回未审批申请");
        await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, approval);
      }
      else if ((!managedRound && row.applicantUserId === actor) || !identity) throw new ForbiddenException(managedRound ? "当前账号无权办理这项待审批职责" : "须由独立的董事长或总经理终审");
      if (isReturnToPrevious) {
        if (parallel) throw new BadRequestException("并联审批只能退回原申请人修改");
        if (resolvedNodeIndex === 0) throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
      }
      if (input.action !== "approve" && input.action !== "withdraw" && !input.comment?.trim()) throw new BadRequestException("请说明退回原因");
      if (input.action === "approve" && row.evidenceFileId) {
        const evidence = await tx.fileObject.findUnique({ where: { id: row.evidenceFileId } });
        if (evidence?.storageStatus !== "active" || evidence.contentSha256 !== row.evidenceSha256) throw new ConflictException("申请依据已变化，请退回重新申请");
      }
      const self = managedRound && identity && input.action !== "withdraw" ? await confirmApprovalSelfReview({
        applicantUserId: row.applicantUserId, actorUserId: actor, actorRoleKeys: [identity.approvedRoleKey],
        approvedRoleKey: identity.approvedRoleKey, representedUserId: identity.representedUserId,
        viaAssignment: identity.viaAssignment, selfReviewReason: input.selfReviewReason ?? input.comment,
        confirmationPassword: input.confirmationPassword, confirmPassword: password => this.auth.confirmPassword(actor, password, tx),
      }) : null;
      const confirmedAt = new Date();
      const signature =
        input.action === "approve"
          ? await snapshotApprovalSignature(tx, actor, { required: true })
          : null;
      const action = isReturnToPrevious ? "return_to_previous" : input.action === "reject" ? "return_to_applicant" : input.action;
      const withdrawComment = input.action === "withdraw"
        ? (input.comment?.trim() || "申请人主动撤回")
        : input.comment;
      const metadata = {
        ...(managedRound && input.action !== "withdraw" ? { nodeIndex: resolvedNodeIndex, ...(isReturnToPrevious ? { returnToNodeIndex: resolvedNodeIndex - 1 } : {}), ...self?.metadata } : {}),
        ...(input.action === "approve" ? { form: {
          ...await ledgerApprovalFacts(tx, "company_transfer", id),
          applicantName: (await tx.user.findUniqueOrThrow({ where: { id: row.applicantUserId }, select: { name: true } })).name,
        } } : {}),
      };
      await tx.approvalActionLog.create({ data: await withApprovalIdentity(tx, {
        approvalInstanceId: approval.id, action, actorUserId: actor, createdAt: confirmedAt,
        approvedRoleKey: identity?.approvedRoleKey, representedUserId: identity?.representedUserId, comment: withdrawComment,
        signatureFileIdSnapshot: signature?.fileId ?? null, signatureSha256Snapshot: signature?.sha256 ?? null,
        signatureVersionIdSnapshot: signature?.versionId ?? null, metadata,
      }, signature) });
      let status: "submitted" | "approved" | "rejected" | "draft" = isReturnToPrevious ? "submitted" : input.action === "approve" ? "approved" : input.action === "reject" ? "rejected" : "draft";
      let leader = input.action === "approve" ? { actorUserId: actor, createdAt: confirmedAt } : null;
      let nextNodeIndex = approval.currentNodeIndex;
      if (isReturnToPrevious) {
        const prevIdx = resolvedNodeIndex - 1;
        nodes[prevIdx] = { ...nodes[prevIdx], approvedRoleKeys: [] };
        nodes[resolvedNodeIndex] = { ...nodes[resolvedNodeIndex], approvedRoleKeys: [] };
        nextNodeIndex = prevIdx;
      } else if (managedRound && input.action === "approve") {
        nodes[resolvedNodeIndex] = { ...nodes[resolvedNodeIndex], approvedRoleKeys: [identity!.approvedRoleKey] };
        const remaining = parallel
          ? activeApprovalNodeIndexes(nodes, approval.currentNodeIndex)
          : resolvedNodeIndex + 1 < nodes.length ? [resolvedNodeIndex + 1] : [];
        if (remaining.length) {
          status = "submitted";
          leader = null;
          nextNodeIndex = parallel ? 0 : remaining[0];
        } else {
          nextNodeIndex = nodes.length;
          leader = await tx.approvalActionLog.findFirstOrThrow({
            where: { approvalInstanceId: approval.id, action: "approve", approvedRoleKey: { in: ["chairman", "general_manager"] }, signatureVersionIdSnapshot: { not: null } },
            select: { actorUserId: true, createdAt: true },
          });
        }
      } else if (!managedRound) {
        nextNodeIndex = input.action === "approve" ? 1 : 0;
      }
      const updatedApproval = await tx.approvalInstance.update({ where: { id: approval.id }, data: {
        status: status === "submitted" ? "in_progress" : input.action === "reject" ? "returned_to_applicant" : input.action === "withdraw" ? "withdrawn" : status,
        currentNodeIndex: nextNodeIndex,
        ...(managedRound ? { frozenNodes: nodes as Prisma.InputJsonValue } : {}),
      } });
      if (status !== "submitted") await tx.companyTransfer.update({ where: { id }, data: {
        status,
        ...(status === "draft" ? { approvalInstanceId: null } : {}),
        ...(leader ? { approvedByUserId: leader.actorUserId, approvedAt: confirmedAt } : {}),
      } });
      await this.audit.record(tx, { actorUserId: actor, action: `company_transfer.${action}`, businessType: "company_transfer", businessId: id, metadata: { status, approvalInstanceId: approval.id } });
      if (status === "submitted" && managedRound && !parallel) {
        await this.notifications?.queueParallelReview(tx, row, updatedApproval);
        queuedNextNotice = true;
      }
      if (status === "approved") await this.notifications?.queueCashDuty(tx,{...row,status,approvedAt:confirmedAt}, isV2 ? "registered_execution" : "outgoing", actor);
      if (status === "rejected") {
        await this.rejectionNotifications?.queueRejection(tx, {
          domain: "fund_ledger",
          reviewKind: "company_transfer",
          businessId: id,
          recipientUserId: row.applicantUserId,
          actorUserId: actor,
          eventKey: approval.id
        });
      }
      return { id, status };
    });
    if (result.status==="approved" || queuedNextNotice) void this.notifications?.afterCommit();
    if (result.status==="rejected") void this.rejectionNotifications?.afterCommit();
    return result;
  }
  async execute(actor: string, id: string, input: { kind: "outgoing" | "incoming" | "returned" | "settled_return"; outgoingEventId?: string; incomingEventId?: string; reason?: string; observationId: string; idempotencyKey: string; confirmationPassword: string }) {
    if (!input || !["outgoing", "incoming", "returned", "settled_return"].includes(input.kind) || !input.observationId || !input.idempotencyKey) throw new BadRequestException("请选择实际银行流水及收付动作");
    const settledReturn = input.kind === "settled_return";
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (settledReturn && (typeof input.observationId !== "string" || typeof input.idempotencyKey !== "string" ||
      typeof input.incomingEventId !== "string" || !input.incomingEventId ||
      input.outgoingEventId !== undefined || !reason || reason.length > 2000)) {
      throw new BadRequestException("请选择原代还到账并填写退款或银行退回原因");
    }
    const fingerprintPre = hash({ ...input, confirmationPassword: undefined, id, actor });
    const hasPreCheckPrisma = typeof (this.prisma as unknown as { companyTransfer?: { findUnique?: unknown } })?.companyTransfer?.findUnique === "function"
      && typeof (this.prisma as unknown as { $queryRaw?: unknown }).$queryRaw === "function";
    if (hasPreCheckPrisma) {
      const initial = await this.prisma.companyTransfer.findUnique({ where: { id } });
      if (!initial) throw new NotFoundException("互转申请不存在");
      if ((initial.protocolVersion ?? 1) !== 1) throw new ConflictException("新版公司互转请通过出纳一步登记实际转账办理");
      const canRegisterProxyOutgoing = input.kind === "outgoing" && initial.requiresParallelRepaymentApproval &&
        (await companyTransferRoles(this.prisma, actor)).includes("comprehensive_director") &&
        (await this.visibility.visibleProjectIdsInTransaction(this.prisma, actor)).includes(initial.sourceProjectId!);
      if (!canRegisterProxyOutgoing) await this.access(this.prisma, actor, [initial.sourceProjectId, initial.destinationProjectId], true);
      const prior = await this.prisma.companyTransferEvent.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (prior) {
        if (prior.requestFingerprint !== fingerprintPre) throw new ConflictException("操作凭据已用于其他收付");
        return { id: prior.id };
      }
      if (initial.status !== "approved") throw new ConflictException(initial.requiresParallelRepaymentApproval ? "全部职责审批通过后才能登记实际归还" : "领导审批通过后才能登记实际互转");
    }
    const authLike = this.auth as unknown as {
      preparePasswordConfirmation?: (userId: string, password: string) => Promise<{ passwordHash: string }>;
      assertConfirmedPasswordInTransaction?: (tx: Prisma.TransactionClient, userId: string, hash: string) => Promise<unknown>;
    };
    const preparedPassword = typeof authLike.preparePasswordConfirmation === "function" && typeof authLike.assertConfirmedPasswordInTransaction === "function"
      ? await authLike.preparePasswordConfirmation(actor, input.confirmationPassword)
      : (await this.auth.confirmPassword(actor, input.confirmationPassword), null);
    const result = await this.prisma.$transaction(async tx => {
      if (preparedPassword) await authLike.assertConfirmedPasswordInTransaction!(tx, actor, preparedPassword.passwordHash);
      const initial = await tx.companyTransfer.findUnique({ where: { id } }); if (!initial) throw new NotFoundException("互转申请不存在"); const canRegisterProxyOutgoing = input.kind === "outgoing" && initial.requiresParallelRepaymentApproval &&
        (await companyTransferRoles(tx, actor)).includes("comprehensive_director") &&
        (await this.visibility.visibleProjectIdsInTransaction(tx, actor)).includes(initial.sourceProjectId!);
      if (!canRegisterProxyOutgoing) await this.access(tx, actor, [initial.sourceProjectId, initial.destinationProjectId], true); await this.lock(tx, [initial.sourceProjectId, initial.destinationProjectId]);
      const row = await tx.companyTransfer.findUniqueOrThrow({ where: { id } }), fingerprint = hash({ ...input, confirmationPassword: undefined, id, actor });
      if ((row.protocolVersion ?? 1) !== 1) throw new ConflictException("新版公司互转请通过出纳一步登记实际转账办理");
      const prior = await tx.companyTransferEvent.findUnique({ where: { idempotencyKey: input.idempotencyKey } }); if (prior) { if (prior.requestFingerprint !== fingerprint) throw new ConflictException("操作凭据已用于其他收付"); return { id: prior.id }; }
      if (row.status !== "approved") throw new ConflictException(row.requiresParallelRepaymentApproval ? "全部职责审批通过后才能登记实际归还" : "领导审批通过后才能登记实际互转");
      const project = input.kind === "incoming" ? row.destinationProjectId : row.sourceProjectId, companyId = input.kind === "incoming" ? row.destinationCompanyId : row.sourceCompanyId;
      const observation = await tx.verifiedBankTransactionObservation.findUnique({ where: { id: input.observationId } }); if (!observation) throw new BadRequestException("银行流水不存在");
      const thirdPartyPayer = input.kind === "outgoing" && row.kind === "repayment" && !!row.repaymentDebtorCompanyId && row.repaymentDebtorCompanyId !== row.sourceCompanyId;
      await this.company(tx, companyId, project, observation.occurredAt, row.kind === "repayment" && !thirdPartyPayer, !thirdPartyPayer);
      const proof = await tx.contractBankVerificationRequest.findFirst({ where: { observationId: observation.id } });
      if (!proof || settledReturn && observation.holderCompanyEntityId !== companyId || proof.status !== "confirmed" || proof.companyEntityId !== companyId || proof.projectId !== project || proof.accountHash !== (input.kind === "incoming" ? row.destinationAccountHash : row.sourceAccountHash) || observation.direction !== (input.kind === "outgoing" ? "outflow" : "inflow")) throw new BadRequestException("流水开户公司、资金归属、银行账号或方向与批准申请不一致");
      const events = await tx.companyTransferEvent.findMany({ where: { transferId: id } });
      const receipt = settledReturn ? events.find(e => e.kind === "incoming" && e.id === input.incomingEventId) : undefined;
      if (settledReturn) {
        if (!receipt || row.kind !== "repayment" || !row.repaymentDebtorCompanyId ||
          row.repaymentDebtorCompanyId === row.sourceCompanyId) {
          throw new BadRequestException("请选择该笔第三家公司代还的已到账记录");
        }
        if (await tx.paymentExecutionRefund.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true } })) {
          throw new ConflictException("操作凭据已用于其他退款");
        }
        const returned = events.filter(e => e.returnedIncomingEventId === receipt.id).reduce((n, e) => n + e.amountCents, 0n);
        if (observation.occurredAt < receipt.occurredAt || chinaDateOnly(observation.occurredAt) > chinaDateOnly() ||
          returned + observation.amountCents > receipt.amountCents) {
          throw new ConflictException("退款或银行退回超过原到账剩余额度，或发生日期不符");
        }
        if (typeof tx.companyTransfer?.findMany === "function") {
          const downstreamUsage = await transferRepaymentUsage(tx, { originalTransferId: row.id });
          const requiredFloor = downstreamUsage.reserved > downstreamUsage.received ? downstreamUsage.reserved : downstreamUsage.received;
          const netAfterReturn = transferTotals(events).netReceived - observation.amountCents;
          if (netAfterReturn < requiredFloor) {
            throw new ConflictException("该笔第三方代还已存在关联归还单，退款后净代还余额将低于已关联或已归还金额，请先处理对应归还单");
          }
        }
      }
      if (input.kind === "outgoing") {
        if (row.kind === "repayment") {
          const [scope] = row.originalTransferId ? await tx.$queryRaw<Array<{ isolated: boolean }>>`
            SELECT current_database() ~ '^jg_task01_[0-9a-f]{32}$'
              AND session_user ~ '^finance_runtime_[0-9a-f]{32}$' AS isolated
          ` : [];
          const checkpoints = scope?.isolated
            ? await tx.$queryRaw<Array<{ checkpoint: Date }>>`
                SELECT checkpoint FROM public.jg_company_transfer_ordinary_payout_checkpoints(${row.id}, ${observation.id}, ${actor})
              `
            : await tx.$queryRaw<Array<{ checkpoint: Date }>>`
                SELECT checkpoint FROM public.jg_company_transfer_original_checkpoints(${originalSourceKey(row)}, ${observation.occurredAt}::timestamp)
              `;
          for (const { checkpoint } of checkpoints) {
            const available = await this.original(tx, row, undefined, checkpoint);
            if (available !== undefined && observation.amountCents > available) {
              throw new ConflictException("归还出款超过发生日或后续已登记日期的原往来额度");
            }
          }
        }
        if (input.outgoingEventId || transferTotals(events).sent + observation.amountCents > row.amountCents) {
          throw new ConflictException("出款超过批准额度或错误关联原出款");
        }
      }
      else {
        const original = events.find(e => e.id === (receipt?.outgoingEventId ?? input.outgoingEventId) && e.kind === "outgoing");
        if (!original || original.recordedByUserId === actor) throw new ForbiddenException("请选择原出款，并由另一位财务独立核对");
        const reconciled = events.filter(e => e.outgoingEventId === original.id && !e.returnedIncomingEventId)
          .reduce((n, e) => n + e.amountCents, 0n);
        if (!settledReturn && (observation.occurredAt < original.occurredAt || reconciled + observation.amountCents > original.amountCents)) {
          throw new ConflictException("到账或退回超过原出款剩余额度，或发生日期早于出款");
        }
      }
      const claimed = [await tx.bankTransactionClaim.count({ where: { observationId: observation.id } }), await tx.contractBankEventClaim.count({ where: { observationId: observation.id } }), await tx.contractProxyBankClaim.count({ where: { observationId: observation.id } }), await tx.companyTransferBankClaim.count({ where: { observationId: observation.id } })]; if (claimed.some(Boolean)) throw new ConflictException("银行流水已认领，不能重复登记");
      const secret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET; if (!secret) throw new ForbiddenException("互转写入密钥未配置");
      const payload = JSON.stringify({ transferId: id, kind: settledReturn ? "returned" : input.kind, outgoingEventId: receipt?.outgoingEventId ?? input.outgoingEventId ?? null, returnedIncomingEventId: receipt?.id ?? null, observationId: observation.id, amountCents: observation.amountCents.toString(), occurredAt: observation.occurredAt, recordedByUserId: actor, idempotencyKey: input.idempotencyKey, requestFingerprint: fingerprint });
      const [event] = await tx.$queryRaw<Array<{id: string; amountCents: bigint}>>`SELECT * FROM public.append_company_transfer_event(${payload}::jsonb, ${secret})`;
      await tx.companyTransferBankClaim.create({ data: { observationId: observation.id, eventId: event.id } });
      const correction = receipt?.outgoingEventId ? await tx.companyTransferOriginalDebtCorrection.findFirst({
        where: { outgoingEventId: receipt.outgoingEventId, status: "confirmed" }, select: { id: true },
      }) : null;
      const refund = receipt ? await tx.paymentExecutionRefund.create({ data: {
        idempotencyKey: input.idempotencyKey,
        executionType: "company_transfer_repayment",
        companyTransferIncomingEventId: receipt.id,
        companyTransferReturnEventId: event.id,
        companyTransferDebtCorrectionId: correction?.id,
        projectId: project,
        amountCents: event.amountCents,
        receivedAt: new Date(chinaDateOnly(observation.occurredAt)),
        reason,
        evidenceReference: observation.id,
        recordedByUserId: actor,
        payloadFingerprint: fingerprint,
      } }) : null;
      if (project) { await assertPersistedProjectOwnCashNonNegative(tx, project); await this.replay.appendConfirmedSourceIfEnabledInTransaction(tx, { projectId: project, sourceType: "company_transfer_event", sourceBusinessId: event.id }, actor); }
      if (refund && row.destinationProjectId) {
        if (row.destinationProjectId !== project) await assertPersistedProjectOwnCashNonNegative(tx, row.destinationProjectId);
        await this.replay.appendConfirmedSourceIfEnabledInTransaction(tx, {
          projectId: row.destinationProjectId, sourceType: "company_transfer_event",
          sourceBusinessId: `${event.id}:refund_destination`,
        }, actor);
      }
      if ((input.kind === "incoming" || refund) && row.originalFundMovementRelationshipId) { const root = await tx.fundMovementRelationshipEntry.findUniqueOrThrow({ where: { id: row.originalFundMovementRelationshipId } }); for (const leg of await tx.fundMovementLeg.findMany({ where: { movementId: root.movementId } })) { await this.replay.appendConfirmedSourceIfEnabledInTransaction(tx, { projectId: leg.projectId, sourceType: "company_transfer_event", sourceBusinessId: `${event.id}:relationship:${leg.id}` }, actor); } }
      await this.audit.record(tx, { actorUserId: actor, action: `company_transfer.${input.kind}`, businessType: "company_transfer", businessId: id, metadata: { eventId: event.id, amountCents: event.amountCents.toString(), ...(refund && { refundId: refund.id, incomingEventId: receipt?.id, observationId: observation.id }) } });
      if (input.kind==="outgoing") await this.notifications?.queueCashDuty(tx,row,event.id,actor);
      return { id: event.id };
    }, { timeout: 30000 });
    if (input.kind==="outgoing") void this.notifications?.afterCommit();
    return result;
  }
}
