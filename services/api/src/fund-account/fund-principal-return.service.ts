import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional, ServiceUnavailableException } from "@nestjs/common";
import { filterVisibleDraftRecords, withDraftOwnerOnlyWhere } from "../common/draft-visibility";
import {
  buildPaymentAdvanceContributorKey,
  findRollingPrincipalOrigin,
  normalizeBusinessAmount,
  parseContributorKey,
  requiredPastChinaDate,
  sumBusinessAmounts,
  tryBuildContributorKey,
  type PrincipalContributorKind,
  type RollingPrincipalOriginAllocation,
  type RoleKey
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { activeScopedApprovalDelegatorIds } from "../approval/active-approval-delegations";
import { resolveApprovalReviewIdentity, type FrozenApprovalNode } from "../approval/approval-review-identity";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { snapshotApprovalSignature, withApprovalIdentity } from "../approval/approval-signature-snapshot";
import { activeApprovalNodeIndexes, isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  findApprovalInstanceIdsWithApprovals
} from "../approval/approval-withdrawal-guard";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { PrismaService } from "../database/prisma.service";
import { withSerializableRetry } from "../database/serializable-transaction";
import { availableRegisteredBalance, RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import { isPostgresSerializationFailure } from "../project/project-operating-constraint";
import {
  acquireContributorLock,
  readOriginContributorKey
} from "./contributor-rolling-ledger";
import {
  loadInboundRollingDataWithBilateralOffsets,
  loadSingleInboundRollingSnapshotWithBilateralOffsets
} from "../outbound-loan/inbound-bilateral-rolling-ledger";
import { currentFundCompanyRoles } from "./fund-account-duty";
import { ActPrincipalReturnDto, ApplyPrincipalReturnDto, PayPrincipalReturnDto, ReversePrincipalReturnPaymentDto } from "./fund-principal-return.dto";
import { findDescendantSourceBatchIds, hasSubsequentConfirmedCorrection } from "./fund-source-batch-occupancy";
import { FundPrincipalReturnNotificationService } from "./fund-principal-return-notification.service";
import { BankFeeService } from "./bank-fee.service";
import {
  assertAttachedBankFeeAccountEligible,
  mapBankFeeAllocationsAcrossBatchLineage,
  parseOptionalAttachedBankFeeCents
} from "./bank-fee-validation";
import { principalReturnAmounts, principalReturnDuties, type PrincipalReturnStatus } from "./fund-principal-return-state";
import {
  assertPaymentExecutionAuthority,
  paymentExecutionAuditMetadata,
  resolveCompanyExecutionCapability
} from "../payment/payment-execution-authority";
import {
  afterVoidRemainingCommitted,
  assertVoidRemainingAuthority,
  finalizeVoidRemainingSideEffects,
  validateVoidRemainingInputs,
  type VoidRemainingChannel
} from "../payment/payment-remaining-void.helper";

type Tx = Prisma.TransactionClient;
type OriginKind = ApplyPrincipalReturnDto["sourceKind"];
export const PRINCIPAL_RETURN_BUSINESS_TYPE = "registered_principal_return";
export const PRINCIPAL_RETURN_REVIEW_ACTION = "fund_account.principal_return.review";
const PAY_ROLES: RoleKey[] = ["finance_staff", "finance_director", "comprehensive_director"];
const GLOBAL_READ_ROLES: RoleKey[] = [...PAY_ROLES, "finance_accountant", "general_manager", "deputy_general_manager", "chairman"];
const rejected = (message: string) => new ConflictException({ code:"REGISTERED_PRINCIPAL_RETURN_REJECTED", message });
const normalize = (value: string, allowZero = false) => {
  try {
    const result = normalizeBusinessAmount(value);
    if (result && (allowZero || result !== "0.0000")) return result;
  } catch { /* invalid input is translated at the command boundary */ }
  throw new BadRequestException("请填写有效金额，最多保留4位小数");
};
const text = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) throw new BadRequestException("请填写办理原因或核对依据");
  return trimmed;
};
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

@Injectable()
export class FundPrincipalReturnService {
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService, private readonly audit: AuditService,
    @Optional() private readonly notices?: FundPrincipalReturnNotificationService,
    @Optional() private readonly bankFees?: BankFeeService) {}

  async apply(actor: string, input: ApplyPrincipalReturnDto) {
    const amountYuan = normalize(input.amountYuan);
    const reason = text(input.reason);
    return this.command(actor, "apply", input.idempotencyKey, [input.sourceKind,input.sourceId,amountYuan,reason], async tx => {
      if (!(await currentFundCompanyRoles(tx, actor)).includes("comprehensive_director")) {
        throw new ForbiddenException("仅综合部主管可发起本金归还");
      }
      const contributorKey = await readOriginContributorKey(tx, input.sourceKind, input.sourceId);
      if (!contributorKey) throw rejected("垫资本金来源未核实或缺少明确出资方，不可办理归还");
      // Lock order: RegisteredPrincipalContributorLock -> RegisteredPrincipalReturnSource -> RegisteredFundAdvanceReceipt
      await acquireContributorLock(tx, contributorKey);
      await this.lockOrigin(tx, input.sourceKind, input.sourceId);
      if (input.sourceKind === "advance_receipt") {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM public."RegisteredFundAdvanceReceipt" WHERE id = ${input.sourceId} FOR UPDATE`);
      }
      const origin = await this.origin(tx, input.sourceKind, input.sourceId);
      if (!origin) throw rejected("垫资本金来源未核实或已不可办理");
      const [applications, rollingSnapshot] = await Promise.all([
        tx.registeredPrincipalReturnApplication.findMany({where:{sourceKind:input.sourceKind,sourceId:input.sourceId}}),
        loadSingleInboundRollingSnapshotWithBilateralOffsets(tx, contributorKey)
      ]);
      const balance = this.amounts(origin.principalYuan, applications);
      const rollingOrigin = findRollingPrincipalOrigin(rollingSnapshot.ledger, input.sourceKind, input.sourceId);
      if (
        new RegisteredBalanceDecimal(balance.availableYuan).lt(amountYuan) ||
        (rollingOrigin && new RegisteredBalanceDecimal(rollingOrigin.availableForFormalApplyYuan).lt(amountYuan)) ||
        new RegisteredBalanceDecimal(rollingSnapshot.ledger.summary.totalAvailableForFormalApplyYuan).lt(amountYuan)
      ) {
        throw rejected("归还申请超过扣减已归还本金补录及双向互抵后尚可申请的待还本金余额");
      }
      const id = randomUUID();
      const approvalInstanceId = randomUUID();
      const duties = JSON.stringify(principalReturnDuties(origin.projectId));
      await tx.$queryRaw(Prisma.sql`SELECT public."jg_open_principal_return_approval"(
        ${approvalInstanceId},${id},${actor},${duties}::jsonb)`);
      const application = await tx.registeredPrincipalReturnApplication.create({data:{
        id,sourceKind:input.sourceKind,sourceId:input.sourceId,projectId:origin.projectId,contributorName:origin.contributorName,
        requestedYuan:amountYuan,reason,status:"pending",approvalInstanceId,createdByUserId:actor,
      }});
      await this.notices?.queueReview(tx, application, actor);
      return {application};
    });
  }

  async act(actor: string, id: string, input: ActPrincipalReturnDto) {
    const isDraftEdit = input.action === "save_draft" || input.action === "edit_draft";
    const isDraftAction = isDraftEdit || input.action === "resubmit" || input.action === "abandon";
    const reason = input.action === "withdraw"
      ? (input.reason?.trim() || "申请人主动撤回")
      : input.action === "abandon"
        ? (input.reason?.trim() || "申请人主动放弃草稿")
        : (isDraftEdit || input.action === "resubmit")
          ? (input.reason !== undefined ? text(input.reason) : null)
          : text(input.reason ?? "");
    const reducedYuan = input.action === "reduce" && input.reducedYuan !== undefined ? normalize(input.reducedYuan,true) : null;
    const draftAmountYuan = (isDraftEdit || input.action === "resubmit") && input.amountYuan !== undefined
      ? normalize(input.amountYuan)
      : null;
    const commandPayload = isDraftAction
      ? [id, input.expectedRevision, input.nodeIndex, reason, reducedYuan, input.sourceKind ?? null, input.sourceId ?? null, draftAmountYuan]
      : [id, input.expectedRevision, input.nodeIndex, reason, reducedYuan];
    return this.command(actor,input.action,input.idempotencyKey,commandPayload,async tx => {
      await this.assertActionAccess(tx, actor, id, input);
      if (isDraftEdit) {
        const row = await this.lockApplication(tx, id, input.expectedRevision);
        if (row.status !== "draft") throw rejected("仅草稿状态的归还申请支持编辑");
        const nextSourceKind = input.sourceKind ?? (row.sourceKind as OriginKind);
        const nextSourceId = input.sourceId ?? row.sourceId;
        const nextAmountYuan = draftAmountYuan ?? row.requestedYuan.toFixed(4);
        const nextReason = reason ?? row.reason;
        let nextProjectId = row.projectId;
        let nextContributorName = row.contributorName;
        if (nextSourceKind !== row.sourceKind || nextSourceId !== row.sourceId) {
          await this.lockOrigin(tx, nextSourceKind, nextSourceId);
          const origin = await this.origin(tx, nextSourceKind, nextSourceId);
          if (!origin) throw rejected("垫资本金来源未核实或已不可办理");
          nextProjectId = origin.projectId;
          nextContributorName = origin.contributorName;
        }
        const application = await tx.registeredPrincipalReturnApplication.update({
          where: { id },
          data: {
            sourceKind: nextSourceKind,
            sourceId: nextSourceId,
            projectId: nextProjectId,
            contributorName: nextContributorName,
            requestedYuan: nextAmountYuan,
            reason: nextReason,
            status: "draft",
            revision: { increment: 1 }
          }
        });
        return { application, auditMetadata: { sourceKind: nextSourceKind, sourceId: nextSourceId, amountYuan: nextAmountYuan } };
      }
      if (input.action === "resubmit") {
        const before = await tx.registeredPrincipalReturnApplication.findUnique({ where: { id } });
        if (!before) throw new NotFoundException("找不到本金归还申请");
        const nextSourceKind = input.sourceKind ?? (before.sourceKind as OriginKind);
        const nextSourceId = input.sourceId ?? before.sourceId;
        const contributorKey = await readOriginContributorKey(tx, nextSourceKind, nextSourceId);
        if (!contributorKey) throw rejected("垫资本金来源未核实或缺少明确出资方，不可办理归还");
        // Canonical lock order: RegisteredPrincipalContributorLock -> RegisteredPrincipalReturnSource -> RegisteredFundAdvanceReceipt -> Application
        await acquireContributorLock(tx, contributorKey);
        const row = await this.lockApplication(tx, id, input.expectedRevision);
        if (nextSourceKind !== row.sourceKind || nextSourceId !== row.sourceId) {
          await this.lockOrigin(tx, nextSourceKind, nextSourceId);
        }
        if (nextSourceKind === "advance_receipt") {
          await tx.$queryRaw(Prisma.sql`SELECT id FROM public."RegisteredFundAdvanceReceipt" WHERE id = ${nextSourceId} FOR UPDATE`);
        }
        if (row.status !== "draft") throw rejected("仅草稿状态的归还申请支持重新提交审批");
        const nextAmountYuan = draftAmountYuan ?? row.requestedYuan.toFixed(4);
        const nextReason = reason ?? row.reason;
        const origin = await this.origin(tx, nextSourceKind, nextSourceId);
        if (!origin) throw rejected("垫资本金来源未核实或已不可办理");
        const [applications, rollingSnapshot] = await Promise.all([
          tx.registeredPrincipalReturnApplication.findMany({ where: { sourceKind: nextSourceKind, sourceId: nextSourceId } }),
          loadSingleInboundRollingSnapshotWithBilateralOffsets(tx, contributorKey)
        ]);
        const balance = this.amounts(origin.principalYuan, applications);
        const rollingOrigin = findRollingPrincipalOrigin(rollingSnapshot.ledger, nextSourceKind, nextSourceId);
        if (
          new RegisteredBalanceDecimal(balance.availableYuan).lt(nextAmountYuan) ||
          (rollingOrigin && new RegisteredBalanceDecimal(rollingOrigin.availableForFormalApplyYuan).lt(nextAmountYuan)) ||
          new RegisteredBalanceDecimal(rollingSnapshot.ledger.summary.totalAvailableForFormalApplyYuan).lt(nextAmountYuan)
        ) {
          throw rejected("归还申请超过扣减已归还本金补录及双向互抵后尚可申请的待还本金余额");
        }
        const newApprovalInstanceId = randomUUID();
        const duties = principalReturnDuties(origin.projectId);
        await tx.approvalInstance.create({
          data: {
            id: newApprovalInstanceId,
            businessType: PRINCIPAL_RETURN_BUSINESS_TYPE,
            flowType: PRINCIPAL_RETURN_BUSINESS_TYPE,
            businessId: row.id,
            status: "in_progress",
            currentNodeIndex: 0,
            applicantUserId: actor,
            frozenNodes: duties as unknown as Prisma.InputJsonValue
          }
        });
        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: newApprovalInstanceId,
            actorUserId: actor,
            action: "resubmit",
            comment: nextReason
          }
        });
        const application = await tx.registeredPrincipalReturnApplication.update({
          where: { id },
          data: {
            sourceKind: nextSourceKind,
            sourceId: nextSourceId,
            projectId: origin.projectId,
            contributorName: origin.contributorName,
            requestedYuan: nextAmountYuan,
            reason: nextReason,
            status: "pending",
            approvalInstanceId: newApprovalInstanceId,
            revision: { increment: 1 }
          }
        });
        await this.notices?.queueReview(tx, application, actor);
        return {
          application,
          auditMetadata: {
            approvalInstanceId: newApprovalInstanceId,
            sourceKind: nextSourceKind,
            sourceId: nextSourceId,
            amountYuan: nextAmountYuan
          }
        };
      }
      if (input.action === "abandon") {
        const row = await this.lockApplication(tx, id, input.expectedRevision);
        if (row.status !== "draft") throw rejected("仅草稿状态的归还申请支持放弃");
        const application = await tx.registeredPrincipalReturnApplication.update({
          where: { id },
          data: {
            status: "abandoned",
            revision: { increment: 1 }
          }
        });
        return { application, auditMetadata: { reason } };
      }
      const row = await this.lockApplication(tx,id,input.expectedRevision);
      const round = await tx.approvalInstance.findUniqueOrThrow({where:{id:row.approvalInstanceId}});
      let status = row.status as PrincipalReturnStatus;
      let approvedYuan = row.approvedYuan;
      let closedShortData: { closedShortAt: Date; closedShortByUserId: string; closedShortReason: string } | undefined;
      if (input.action === "reduce") {
        const roles = await currentFundCompanyRoles(tx, actor);
        const isClosingRemaining =
          Boolean(reducedYuan) && new RegisteredBalanceDecimal(reducedYuan!).eq(row.paidYuan);
        if (isClosingRemaining) {
          const channel = await this.originVoidChannel(tx, row.sourceKind, row.sourceId);
          await assertVoidRemainingAuthority(tx, {
            actorUserId: actor,
            channel,
            globalRoles: roles
          });
          validateVoidRemainingInputs({
            reason,
            confirmationPassword: input.confirmationPassword
          });
        } else {
          if (!roles.includes("finance_director")) {
            throw new ForbiddenException("仅财务主管可部分核减未归还本金");
          }
          if (!input.confirmationPassword) throw new BadRequestException("请输入本人密码");
        }
        await this.auth.confirmPassword(actor, input.confirmationPassword!, tx);
        if (!reducedYuan || !approvedYuan || !["approved", "partially_paid"].includes(status) ||
            approvedYuan.lte(reducedYuan) || row.paidYuan.gt(reducedYuan)) throw rejected("只能核减尚未实付部分");
        const previousApprovedYuan = approvedYuan;
        approvedYuan = new RegisteredBalanceDecimal(reducedYuan);
        if (approvedYuan.eq(row.paidYuan)) {
          status = row.paidYuan.eq(0) ? "withdrawn" : "paid";
          const now = new Date();
          closedShortData = {
            closedShortAt: now,
            closedShortByUserId: actor,
            closedShortReason: reason!
          };
          const voidedYuan = previousApprovedYuan.minus(approvedYuan);
          await finalizeVoidRemainingSideEffects(tx, {
            audit: this.audit,
            actorUserId: actor,
            domainAction: "fund_account.principal_return.remaining_voided",
            businessType: "registered_principal_return",
            businessId: row.id,
            code: row.id.slice(0, 8).toUpperCase(),
            projectId: row.projectId,
            originalApprovedCents: BigInt(previousApprovedYuan.mul(100).toFixed(0)),
            paidCents: BigInt(row.paidYuan.mul(100).toFixed(0)),
            voidedRemainingCents: BigInt(voidedYuan.mul(100).toFixed(0)),
            reason: reason!,
            applicantUserId: row.createdByUserId,
            extraMetadata: {
              mode: row.paidYuan.eq(0) ? "full_unpaid_void" : "short_close_standalone",
              previousApprovedYuan: previousApprovedYuan.toFixed(4),
              reducedYuan: approvedYuan.toFixed(4)
            }
          });
        }
      } else {
        if (status !== "pending" || !["in_progress", "approval_pending"].includes(round.status) || round.businessId !== row.id ||
            round.businessType !== PRINCIPAL_RETURN_BUSINESS_TYPE ||
            (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes))) throw rejected("当前审批轮已结束");
        const parallel = isParallelApprovalRound(round.frozenNodes);
        const nodes = structuredClone(round.frozenNodes) as Array<Record<string, unknown>>;
        let nextNodeIndex = round.currentNodeIndex;
        let notifyNextReview = false;
        if (input.action === "withdraw") {
          if (row.createdByUserId !== actor || !(await currentFundCompanyRoles(tx,actor)).includes("comprehensive_director")) {
            throw new ForbiddenException("仅本轮有效申请人可撤回");
          }
          await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, round);
          status = "draft";
          await tx.approvalActionLog.create({data:{approvalInstanceId:round.id,actorUserId:actor,action:"withdraw",comment:reason!}});
        } else {
          const isReturnToPrevious = input.action === "return_to_previous" || input.action === "reject_previous";
          const targetIndex = parallel ? input.nodeIndex : (input.nodeIndex ?? round.currentNodeIndex);
          if (targetIndex === undefined || !activeApprovalNodeIndexes(nodes,round.currentNodeIndex).includes(targetIndex)) {
            throw rejected("该职责已办理或不属于当前审批");
          }
          if (isReturnToPrevious) {
            if (parallel) throw new BadRequestException("并联审批只能退回原申请人修改");
            if (targetIndex === 0) throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
          }
          const node = nodes[targetIndex];
          const review = await resolvePrincipalReturnReviewIdentity(tx,actor,row.projectId,round.id,targetIndex,node as FrozenApprovalNode);
          if (!review) throw new ForbiddenException("当前账号无权办理此审批职责");
          const self = await confirmApprovalSelfReview({
            applicantUserId:row.createdByUserId,actorUserId:actor,actorRoleKeys:review.roles,
            approvedRoleKey:review.identity.approvedRoleKey,representedUserId:review.identity.representedUserId,
            viaAssignment:review.identity.viaAssignment,selfReviewReason:reason!,confirmationPassword:input.confirmationPassword,
            confirmPassword:password=>this.auth.confirmPassword(actor,password,tx),
          });
          const signature = input.action === "approve" ? await snapshotApprovalSignature(tx,actor,{required:true}) : null;
          const actionName = isReturnToPrevious ? "return_to_previous" : input.action;
          await tx.approvalActionLog.create({data:await withApprovalIdentity(tx,{
            approvalInstanceId:round.id,actorUserId:actor,action:actionName,comment:reason!,
            representedUserId:review.identity.representedUserId,approvedRoleKey:review.identity.approvedRoleKey,
            ...(signature ? {signatureFileIdSnapshot:signature.fileId,signatureSha256Snapshot:signature.sha256,signatureVersionIdSnapshot:signature.versionId} : {}),
            metadata:{nodeIndex:targetIndex,...(isReturnToPrevious ? {returnToNodeIndex:targetIndex - 1} : {}),...self.metadata},
          },signature)});
          if (isReturnToPrevious) {
            const prevIndex = targetIndex - 1;
            nodes[prevIndex] = { ...nodes[prevIndex], approvedRoleKeys: [] };
            nodes[targetIndex] = { ...nodes[targetIndex], approvedRoleKeys: [] };
            nextNodeIndex = prevIndex;
            notifyNextReview = true;
          } else if (input.action === "reject") {
            status = "rejected";
          } else {
            node.approvedRoleKeys = [review.identity.approvedRoleKey];
            if (parallel) {
              if (!activeApprovalNodeIndexes(nodes,round.currentNodeIndex).length) {
                status = "approved";
                approvedYuan = row.requestedYuan;
              }
            } else {
              if (targetIndex + 1 >= nodes.length) {
                status = "approved";
                approvedYuan = row.requestedYuan;
                nextNodeIndex = nodes.length;
              } else {
                nextNodeIndex = targetIndex + 1;
                notifyNextReview = true;
              }
            }
          }
        }
        const nextRoundStatus = input.action === "withdraw"
          ? "withdrawn"
          : status === "pending"
            ? round.status
            : status;
        await tx.approvalInstance.update({where:{id:round.id},data:{
          status:nextRoundStatus,
          currentNodeIndex: nextNodeIndex,
          frozenNodes:nodes as Prisma.InputJsonValue,
        }});
        if (notifyNextReview) {
          const application = await tx.registeredPrincipalReturnApplication.update({where:{id},data:{
            status,approvedYuan,revision:{increment:1},
          }});
          await this.notices?.queueReview(tx, application, actor);
          return {application};
        }
      }
      const application = await tx.registeredPrincipalReturnApplication.update({where:{id},data:{
        status,approvedYuan,...(closedShortData ?? {}),revision:{increment:1},
      }});
      if (row.status === "pending" && status === "approved") await this.notices?.queuePayment(tx, application, actor);
      return {application};
    });
  }

  private async assertActionAccess(tx: Tx, actor: string, id: string, input: ActPrincipalReturnDto) {
    const denied = () => new ForbiddenException("当前账号无权办理此归还申请");
    const row = await tx.registeredPrincipalReturnApplication.findUnique({ where: { id }, select: {
      createdByUserId: true, projectId: true, approvalInstanceId: true, paidYuan: true, sourceKind: true, sourceId: true
    } });
    if (!row) throw denied();
    if (input.action === "abandon") {
      if (row.createdByUserId !== actor) throw denied();
      return;
    }
    if (
      input.action === "reduce" ||
      input.action === "withdraw" ||
      input.action === "save_draft" ||
      input.action === "edit_draft" ||
      input.action === "resubmit"
    ) {
      const roles = await currentFundCompanyRoles(tx, actor);
      if (input.action === "reduce") {
        const normalizedReduced =
          input.reducedYuan !== undefined ? normalize(input.reducedYuan, true) : null;
        const isClosingRemaining =
          Boolean(normalizedReduced) &&
          new RegisteredBalanceDecimal(normalizedReduced!).eq(row.paidYuan);
        if (isClosingRemaining) {
          const channel = await this.originVoidChannel(tx, row.sourceKind, row.sourceId);
          await assertVoidRemainingAuthority(tx, {
            actorUserId: actor,
            channel,
            globalRoles: roles
          });
          return;
        }
        if (!roles.includes("finance_director")) throw denied();
        return;
      }
      if (row.createdByUserId !== actor || !roles.includes("comprehensive_director")) throw denied();
      return;
    }
    const round = await tx.approvalInstance.findUnique({ where: { id: row.approvalInstanceId }, select: {
      id: true, businessId: true, businessType: true, flowType: true, currentNodeIndex: true, frozenNodes: true, status: true
    } });
    if (!round || round.businessId !== id || round.businessType !== PRINCIPAL_RETURN_BUSINESS_TYPE ||
        round.flowType !== PRINCIPAL_RETURN_BUSINESS_TYPE ||
        (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes))) throw denied();
    const targetNodeIndex = isParallelApprovalRound(round.frozenNodes)
      ? input.nodeIndex
      : (input.nodeIndex ?? round.currentNodeIndex);
    if (targetNodeIndex === undefined) throw denied();
    const node = (round.frozenNodes as unknown[])[targetNodeIndex];
    if (!node) throw denied();
    const active = ["in_progress", "approval_pending"].includes(round.status) &&
      activeApprovalNodeIndexes(round.frozenNodes,round.currentNodeIndex).includes(targetNodeIndex);
    // A direct holder can receive stale-state guidance. Delegation authorizes only a still-active duty.
    const review = await resolvePrincipalReturnReviewIdentity(tx, actor, row.projectId, round.id, targetNodeIndex,
      { ...(node as FrozenApprovalNode), approvedRoleKeys: [] }, !active);
    if (!review) throw denied();
  }

  async pay(actor: string, id: string, input: PayPrincipalReturnDto) {
    const amountYuan = normalize(input.amountYuan);
    const evidence = text(input.evidenceReference);
    try { requiredPastChinaDate(input.paidOn,"实际归还日期"); }
    catch { throw new BadRequestException("请选择真实的实际归还日期"); }
    const lines = input.sourceAllocations.map(line=>({...line,amountYuan:normalize(line.amountYuan)}))
      .sort((a,b)=>a.sourceBatchId.localeCompare(b.sourceBatchId));
    if (new Set(lines.map(line=>line.sourceBatchId)).size !== lines.length ||
        sumBusinessAmounts(lines.map(line=>line.amountYuan)) !== amountYuan) throw new BadRequestException("资金来源必须逐笔明确且合计等于实付归还");
    const trimmedProxyReason = input.directorProxyReason?.trim() || undefined;
    const voidRemainingAfterPayment = input.voidRemainingAfterPayment === true;
    const voidRemainingReason = input.voidRemainingReason?.trim() || "";
    if (voidRemainingAfterPayment && (voidRemainingReason.length < 2 || voidRemainingReason.length > 500)) {
      throw new BadRequestException("勾选作废剩余待付本金时，请填写作废原因（2-500字）");
    }
    const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);
    assertAttachedBankFeeAccountEligible(input.scopeKey, bankFeeCents, input.feeSourceAllocations);
    const feeFingerprintPart = bankFeeCents > 0n
      ? [{
          bankFeeCents: bankFeeCents.toString(),
          ...(input.feeSourceAllocations?.length
            ? {
                feeSourceAllocations: [...input.feeSourceAllocations]
                  .map(line => ({
                    sourceBatchId: line.sourceBatchId.trim(),
                    ...(line.amountYuan !== undefined ? { amountYuan: line.amountYuan.trim() } : {}),
                    ...(line.amountCents !== undefined ? { amountCents: line.amountCents.trim() } : {})
                  }))
                  .sort((a, b) => a.sourceBatchId.localeCompare(b.sourceBatchId))
              }
            : {})
        }]
      : [];
    return this.command(actor,"pay",input.idempotencyKey,[id,input.expectedRevision,input.scopeKey,input.expectedRegistrationId,input.paidOn,amountYuan,lines,evidence,...(trimmedProxyReason ? [trimmedProxyReason] : []),...(voidRemainingAfterPayment ? [{ voidRemainingAfterPayment: true, voidRemainingReason }] : []),...feeFingerprintPart],async tx => {
      const roles = await currentFundCompanyRoles(tx,actor);
      if (!roles.some(role=>PAY_ROLES.includes(role))) throw new ForbiddenException("仅财务或综合部主管可登记实际归还");
      await this.auth.confirmPassword(actor,input.confirmationPassword,tx);
      const row = await this.lockApplication(tx,id,input.expectedRevision);
      const paidYuan = new RegisteredBalanceDecimal(row.paidYuan.toFixed(4)).plus(amountYuan);
      if (!row.approvedYuan || !["approved","partially_paid"].includes(row.status) ||
        paidYuan.gt(row.approvedYuan)) throw rejected("本次归还超过已批准且尚未实付的本金");
      const didVoidRemaining = voidRemainingAfterPayment && paidYuan.lt(row.approvedYuan);
      if (didVoidRemaining) {
        const originChannel = await this.originVoidChannel(tx, row.sourceKind, row.sourceId);
        await assertVoidRemainingAuthority(tx, {
          actorUserId: actor,
          channel: originChannel,
          globalRoles: roles
        });
      }
      const account = await tx.registeredFundAccount.findUnique({where:{scopeKey:input.scopeKey},include:{company:true}});
      if (!account || (account.kind === "company" && !account.company?.isActive)) throw rejected("实际付款账户未启用");
      if (bankFeeCents > 0n && account.kind !== "company") throw new BadRequestException("公共现金账户不支持登记银行手续费");
      await tx.$queryRaw(Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${account.id} FOR UPDATE`);
      const authority = await assertPaymentExecutionAuthority(tx, {
        actorUserId: actor,
        accountKind: account.kind === "public_cash" ? "public_cash" : "company",
        accountId: account.id,
        directorProxyReason: input.directorProxyReason,
        globalRoles: roles
      });
      const current = await tx.fundAccountBalanceRegistration.findFirst({
        where:{accountId:account.id,status:"confirmed"},orderBy:{version:"desc"},include:{sources:true},
      });
      if (!current || current.id !== input.expectedRegistrationId) throw rejected("资金核对版本已变化，请刷新后重新选择来源");
      if (current.asOfDate && input.paidOn < current.asOfDate) {
        throw rejected(`实际归还日期（${input.paidOn}）不能早于该账户最近余额核对日期（${current.asOfDate}），该日期前的资金变动已包含在当前核对余额内，不可重复扣减当前余额`);
      }
      const available = await availableRegisteredBalance(tx,current);
      if (available.balanceYuan === null || available.balanceYuan.lt(amountYuan) ||
          available.heldTransferAllocations.some(hold=>hold.candidateSourceIds.length !== 1)) throw rejected("实际付款账户余额不足或待核对");
      for (const line of lines) {
        const source = available.sources.find(candidate=>candidate.id === line.sourceBatchId);
        if (!source || source.amountYuan.lt(line.amountYuan) ||
            available.pendingAllocations.some(pending=>pending.candidateSourceIds.includes(line.sourceBatchId))) {
          throw rejected("所选资金来源余额不足或待核对");
        }
      }
      await tx.registeredFundAccount.update({where:{id:account.id},data:{writeRevision:{increment:1}}});
      const paymentId = randomUUID();
      const latest = await tx.fundAccountBalanceRegistration.findFirstOrThrow({where:{accountId:account.id},orderBy:{version:"desc"}});
      const registration = await tx.fundAccountBalanceRegistration.create({data:{
        kind:"principal_return",status:"confirmed",accountId:account.id,previousRegistrationId:current.id,version:latest.version+1,
        balanceYuan:new RegisteredBalanceDecimal(current.balanceYuan!.toFixed(4)).minus(amountYuan),
        coveredExecutionIds:current.coveredExecutionIds,asOfDate:current.asOfDate,evidenceReference:evidence,
        reconciliationNote:"实际本金归还",reason:"本金归还资金扣减",idempotencyKey:`principal-return:${paymentId}`,
        payloadFingerprint:fingerprint([paymentId,account.id,amountYuan]),createdByUserId:actor,confirmedByUserId:actor,confirmedAt:new Date(),
      }});
      const debits = new Map(lines.map(line=>[line.sourceBatchId,line.amountYuan]));
      const sourceBatchIdMap = new Map<string, string>();
      await tx.fundAccountSourceBatch.createMany({data:current.sources.map(source=>{
        const nextBatchId = randomUUID();
        sourceBatchIdMap.set(source.id, nextBatchId);
        return {
          id: nextBatchId,
          registrationId:registration.id,lineNo:source.lineNo,previousSourceBatchId:source.id,sourceStatus:source.sourceStatus,
          sourceName:source.sourceName,projectStatus:source.projectStatus,projectId:source.projectId,
          amountYuan:new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).minus(debits.get(source.id) ?? "0"),
        };
      })});
      const payment = await tx.registeredPrincipalReturnPayment.create({data:{
        id:paymentId,registrationId:registration.id,applicationId:id,accountId:account.id,scopeKey:account.scopeKey,previousRegistrationId:current.id,amountYuan,
        paidOn:input.paidOn,evidenceReference:evidence,paidByUserId:actor,allocations:{create:lines},
      }});
      const nextApprovedYuan = didVoidRemaining ? paidYuan : row.approvedYuan;
      const nextAppStatus: PrincipalReturnStatus =
        didVoidRemaining || paidYuan.eq(row.approvedYuan) ? "paid" : "partially_paid";
      const closedShortAt = didVoidRemaining ? new Date() : undefined;
      const application = await tx.registeredPrincipalReturnApplication.update({where:{id},data:{
        paidYuan,
        ...(didVoidRemaining
          ? {
              approvedYuan: nextApprovedYuan,
              closedShortAt,
              closedShortByUserId: actor,
              closedShortReason: voidRemainingReason
            }
          : {}),
        status: nextAppStatus,
        revision:{increment:1},
      }});
      if (didVoidRemaining) {
        const voidedYuan = new RegisteredBalanceDecimal(row.approvedYuan.toFixed(4)).minus(paidYuan);
        await finalizeVoidRemainingSideEffects(tx, {
          audit: this.audit,
          actorUserId: actor,
          domainAction: "fund_account.principal_return.remaining_voided",
          businessType: "registered_principal_return",
          businessId: row.id,
          code: row.id.slice(0, 8).toUpperCase(),
          projectId: row.projectId,
          originalApprovedCents: BigInt(row.approvedYuan.mul(100).toFixed(0)),
          paidCents: BigInt(paidYuan.mul(100).toFixed(0)),
          voidedRemainingCents: BigInt(voidedYuan.mul(100).toFixed(0)),
          reason: voidRemainingReason,
          applicantUserId: row.createdByUserId,
          extraMetadata: {
            triggeredByPaymentId: payment.id,
            mode: "short_close_on_payment"
          }
        });
      }
      let attachedBankFee: { id: string; code: string; amountCents: bigint; registrationId: string | null } | null = null;
      if (bankFeeCents > 0n) {
        if (!this.bankFees) {
          throw new ServiceUnavailableException("银行手续费记账服务暂不可用，请稍后重试");
        }
        const feeRecord = await this.bankFees.recordAttachedInTransaction(tx, {
          actorId: actor,
          accountId: account.id,
          expectedRegistrationId: registration.id,
          sourceBusinessType: "principal_return_payment",
          sourceBusinessId: payment.id,
          sourceBusinessCodeSnapshot: null,
          bankFeeCents,
          openingTreatment: "post_opening_deduct",
          occurredOn: input.paidOn,
          feeSourceAllocations: mapBankFeeAllocationsAcrossBatchLineage(
            input.feeSourceAllocations,
            sourceBatchIdMap
          ),
          preferredSourceBatchIds: lines.map(line => sourceBatchIdMap.get(line.sourceBatchId) ?? line.sourceBatchId),
          idempotencyKey: `principal-return-bank-fee:${input.idempotencyKey}`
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
      return {application,paymentId:payment.id,auditMetadata:{...paymentExecutionAuditMetadata(authority), ...(attachedBankFee ? { attachedBankFee: { id: attachedBankFee.id, code: attachedBankFee.code, amountCents: attachedBankFee.amountCents.toString(), registrationId: attachedBankFee.registrationId } } : {})}};
    });
  }

  async reversePayment(actor: string, id: string, paymentId: string, input: ReversePrincipalReturnPaymentDto) {
    const reason = text(input.reason);
    const expectedRegistrationId = input.expectedRegistrationId?.trim() || null;
    return this.command(
      actor,
      "reverse_payment",
      input.idempotencyKey,
      [id, paymentId, input.expectedRevision, expectedRegistrationId, reason],
      async (tx) => {
        const roles = await currentFundCompanyRoles(tx, actor);
        if (!roles.includes("finance_director") && !roles.includes("comprehensive_director")) {
          throw new ForbiddenException("仅财务主管或在任综合部主管可冲销本金归还实付记录");
        }
        await this.auth.confirmPassword(actor, input.confirmationPassword, tx);
        const row = await this.lockApplication(tx, id, input.expectedRevision);
        if ((row as { closedShortAt?: Date | null }).closedShortAt != null) {
          throw rejected("该本金归还申请已按实结清并作废剩余额度，禁止再冲销实付记录");
        }
        const payment = await tx.registeredPrincipalReturnPayment.findFirst({
          where: { id: paymentId, applicationId: id },
          include: { allocations: true, registration: true }
        });
        if (!payment) {
          throw new NotFoundException("找不到待冲销的本金归还实付记录");
        }
        if (payment.status !== "confirmed") {
          throw rejected("该笔本金归还实付记录已冲销，无需重复操作");
        }
        const account = await tx.registeredFundAccount.findUnique({
          where: { id: payment.accountId },
          include: { company: true, publicCashCustody: true }
        });
        if (!account) {
          throw rejected("原付款资金账户不存在，无法办理冲销");
        }
        await tx.$queryRaw(Prisma.sql`SELECT id FROM public."RegisteredFundAccount" WHERE id = ${account.id} FOR UPDATE`);

        const isFinanceDirector = roles.includes("finance_director");
        const isActivePublicCashCustodian =
          roles.includes("comprehensive_director") &&
          account.publicCashCustody?.currentCustodianId === actor;
        if (account.kind === "public_cash") {
          if (!isFinanceDirector && !isActivePublicCashCustodian) {
            throw new ForbiddenException("公共现金本金归还冲销仅限在任综合部主管或财务主管办理");
          }
        } else if (!isFinanceDirector) {
          throw new ForbiddenException("对公账户本金归还冲销仅限财务主管办理");
        }

        const pendingReview = await tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: account.id, status: "pending_review" },
          select: { id: true }
        });
        if (pendingReview) {
          throw rejected("该资金账户存在待复核的余额核对更正，暂不可冲销本金归还实付");
        }

        const current = await tx.fundAccountBalanceRegistration.findFirst({
          where: { accountId: account.id, status: "confirmed" },
          orderBy: { version: "desc" },
          include: { sources: true }
        });
        if (!current || current.balanceYuan === null) {
          throw rejected("资金账户余额未核对，暂不可冲销本金归还实付");
        }
        if (expectedRegistrationId && current.id !== expectedRegistrationId) {
          throw rejected("资金账户余额核对版本已变化，请刷新后重试");
        }

        const originReg = payment.registration ?? await tx.fundAccountBalanceRegistration.findUnique({
          where: { id: payment.registrationId },
          select: { id: true, version: true }
        });
        if (!originReg) {
          throw rejected("原归还实付缺少资金登记记录，无法自动冲销");
        }
        if (await hasSubsequentConfirmedCorrection(tx, account.id, originReg.version)) {
          throw rejected("该笔本金归还实付之后账户已完成新的余额核对更正，为避免破坏最新核对余额，禁止直接冲销，请通过余额核对更正处理");
        }

        if (!payment.allocations.length) {
          throw rejected("该笔本金归还实付缺少资金来源扣减明细，无法自动冲销回补");
        }

        const [originRegSources, lineageBatches] = await Promise.all([
          tx.fundAccountSourceBatch.findMany({
            where: { registrationId: payment.registrationId },
            select: { id: true, previousSourceBatchId: true }
          }),
          tx.fundAccountSourceBatch.findMany({
            where: {
              registration: {
                accountId: account.id,
                status: "confirmed",
                version: { gte: originReg.version }
              }
            },
            select: { id: true, previousSourceBatchId: true }
          })
        ]);

        const originChildByPrev = new Map<string, string>();
        for (const batch of originRegSources) {
          if (batch.previousSourceBatchId) {
            originChildByPrev.set(batch.previousSourceBatchId, batch.id);
          }
        }
        const currentSourceIds = current.sources.map((s) => s.id);
        const restoreByBatchId = new Map<string, Prisma.Decimal>();
        let restoreSum = new RegisteredBalanceDecimal(0);

        for (const alloc of payment.allocations) {
          const originChildId = originChildByPrev.get(alloc.sourceBatchId);
          if (!originChildId) {
            throw rejected("原归还实付扣减的来源批次记录不完整，无法自动冲销回补");
          }
          const descendants = findDescendantSourceBatchIds(originChildId, currentSourceIds, lineageBatches);
          if (descendants.length !== 1) {
            throw rejected("原归还实付扣减的来源批次已拆分或已核对调整，无法自动冲销回补");
          }
          const targetId = descendants[0]!;
          const amount = new RegisteredBalanceDecimal(alloc.amountYuan.toFixed(4));
          restoreByBatchId.set(
            targetId,
            (restoreByBatchId.get(targetId) ?? new RegisteredBalanceDecimal(0)).plus(amount)
          );
          restoreSum = restoreSum.plus(amount);
        }

        const paymentAmount = new RegisteredBalanceDecimal(payment.amountYuan.toFixed(4));
        if (!restoreSum.eq(paymentAmount)) {
          throw rejected("冲销回补来源合计与原实付金额不一致，无法办理冲销");
        }

        const nextPaidYuan = new RegisteredBalanceDecimal(row.paidYuan.toFixed(4)).minus(paymentAmount);
        if (nextPaidYuan.lt(0) || !row.approvedYuan || !["partially_paid", "paid"].includes(row.status)) {
          throw rejected("当前归还申请状态不支持冲销该笔实付");
        }
        const nextStatus: PrincipalReturnStatus = nextPaidYuan.eq(0) ? "approved" : "partially_paid";

        await tx.registeredFundAccount.update({
          where: { id: account.id },
          data: { writeRevision: { increment: 1 } }
        });
        const latest = await tx.fundAccountBalanceRegistration.findFirstOrThrow({
          where: { accountId: account.id },
          orderBy: { version: "desc" }
        });
        const now = new Date();
        const reversalRegistration = await tx.fundAccountBalanceRegistration.create({
          data: {
            kind: "principal_return_reversal",
            status: "confirmed",
            accountId: account.id,
            previousRegistrationId: current.id,
            version: latest.version + 1,
            balanceYuan: new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).plus(paymentAmount),
            coveredExecutionIds: current.coveredExecutionIds,
            asOfDate: current.asOfDate,
            evidenceReference: payment.evidenceReference,
            reconciliationNote: "本金归还实付冲销回补",
            reason: `本金归还实付冲销回补：${reason}`,
            idempotencyKey: `principal-return-reversal:${input.idempotencyKey}`,
            payloadFingerprint: fingerprint([payment.id, account.id, paymentAmount.toFixed(4), reason]),
            createdByUserId: actor,
            confirmedByUserId: actor,
            confirmedAt: now
          }
        });
        await tx.fundAccountSourceBatch.createMany({
          data: current.sources.map((source) => ({
            id: randomUUID(),
            registrationId: reversalRegistration.id,
            lineNo: source.lineNo,
            previousSourceBatchId: source.id,
            sourceStatus: source.sourceStatus,
            sourceName: source.sourceName,
            projectStatus: source.projectStatus,
            projectId: source.projectId,
            amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).plus(
              restoreByBatchId.get(source.id) ?? 0
            )
          }))
        });

        await tx.registeredPrincipalReturnPayment.update({
          where: { id: payment.id },
          data: {
            status: "reversed",
            reversedAt: now,
            reversedByUserId: actor,
            reversalReason: reason,
            reversalRegistrationId: reversalRegistration.id,
            reversalIdempotencyKey: input.idempotencyKey
          }
        });

        const application = await tx.registeredPrincipalReturnApplication.update({
          where: { id },
          data: {
            paidYuan: nextPaidYuan,
            status: nextStatus,
            revision: { increment: 1 }
          }
        });

        return {
          application,
          paymentId: payment.id,
          auditMetadata: {
            reversedPaymentId: payment.id,
            reversalRegistrationId: reversalRegistration.id,
            scopeKey: account.scopeKey,
            amountYuan: paymentAmount.toFixed(4),
            reason,
            previousStatus: row.status,
            nextStatus
          }
        };
      }
    );
  }

  async list(actor: string) {
    return this.prisma.$transaction(async tx => {
      const globalRoles = await currentFundCompanyRoles(tx,actor);
      const global = globalRoles.some(role=>GLOBAL_READ_ROLES.includes(role));
      const current = await tx.user.findUnique({where:{id:actor},select:{isActive:true}});
      if (!current?.isActive) throw new ForbiddenException("当前账号不可查看垫资本金归还");
      const managementPositions = await tx.position.findMany({where:{key:"project_manager"},select:{id:true}});
      const positions = await tx.userPosition.findMany({where:{userId:actor,projectId:{not:null},positionId:{in:managementPositions.map(position=>position.id)}},select:{projectId:true}});
      const projectIds = positions.flatMap(row=>row.projectId ? [row.projectId] : []);
      const delegated = global ? [] : await this.delegatedApplications(tx,actor,projectIds);
      if (!global && !projectIds.length) {
        if (!delegated.length) throw new ForbiddenException("当前账号不可查看垫资本金归还");
        return {items:delegated,payableScopeKeys:[]};
      }
      const scoped = global ? {} : {projectId:{in:projectIds}};
      const [receipts,advances,advanceAdjustments,proxies,applications,payableScopeSplit,rollingData] = await Promise.all([
        tx.registeredFundAdvanceReceipt.findMany({
          where: {
            ...scoped,
            status: "confirmed",
            reversedAt: null,
            historicalRepaymentStatus: { not: "full" },
            companyOwned: null,
            contributorKind: { not: "unknown" },
            contributorId: { not: null },
            contributorNameSnapshot: { not: null }
          },
          include: { account: { select: { kind: true } } }
        }),
        tx.registeredPaymentProjectAdvance.findMany({where:scoped,include:{account:{select:{kind:true}},execution:{select:{registeredFunding:{select:{actualPayerSnapshot:true}}}}}}),
        typeof (tx as unknown as {
          registeredPaymentProjectAdvanceAdjustment?: {
            findMany?: (args: Record<string, unknown>) => Promise<Array<{ executionId: string; amountCents: bigint }>>;
          };
        }).registeredPaymentProjectAdvanceAdjustment?.findMany === "function"
          ? (tx as unknown as {
              registeredPaymentProjectAdvanceAdjustment: {
                findMany: (args: Record<string, unknown>) => Promise<Array<{ executionId: string; amountCents: bigint }>>;
              };
            }).registeredPaymentProjectAdvanceAdjustment.findMany({
              where: scoped,
              select: { executionId: true, amountCents: true }
            })
          : Promise.resolve([]),
        tx.interEntityRelationshipEntry.findMany({
          where: {
            ...scoped,
            direction: "increase",
            status: "confirmed",
            adjustsEntryId: null,
            OR: [
              { entryKind: "proxy_payment", sourceType: "registered_payment_execution" },
              { entryKind: "outbound_loan_offset", sourceType: "outbound_loan_offset" }
            ]
          },
          include: {
            adjustments: {
              where: { status: "confirmed", direction: "decrease" },
              select: { amountCents: true }
            }
          }
        }),
        tx.registeredPrincipalReturnApplication.findMany({
          where: withDraftOwnerOnlyWhere(
            scoped as Record<string, unknown>,
            actor,
            { ownerFields: ["createdByUserId"] }
          ) as Prisma.RegisteredPrincipalReturnApplicationWhereInput,
          include: { payments: { include: { allocations: true, registration: { select: { version: true } } } } },
          orderBy: { createdAt: "desc" }
        }).then((rows) =>
          filterVisibleDraftRecords(rows, {
            actorUserId: actor,
            getStatus: (row) => row.status,
            getOwnerUserIds: (row) => [row.createdByUserId]
          })
        ),
        principalReturnPayableScopeSplit(tx,actor,globalRoles),
        loadInboundRollingDataWithBilateralOffsets(tx)
      ]);
      const advanceAdjustmentCentsByExecutionId = new Map<string, bigint>();
      for (const adj of advanceAdjustments) {
        advanceAdjustmentCentsByExecutionId.set(
          adj.executionId,
          (advanceAdjustmentCentsByExecutionId.get(adj.executionId) ?? 0n) + adj.amountCents
        );
      }
      const originVoidChannelByKey = new Map<string, VoidRemainingChannel>();
      for (const receipt of receipts) {
        const accountKind = (receipt as { account?: { kind?: string } | null }).account?.kind;
        originVoidChannelByKey.set(
          `advance_receipt\u0000${receipt.id}`,
          accountKind === "public_cash" ? "public_cash" : "company"
        );
      }
      for (const advance of advances) {
        const accountKind = (advance as { account?: { kind?: string } | null }).account?.kind;
        originVoidChannelByKey.set(
          `payment_advance\u0000${advance.executionId}`,
          accountKind === "public_cash" ? "public_cash" : "company"
        );
      }
      const { payableScopeKeys, primaryDutyScopeKeys, directorProxyScopeKeys } = payableScopeSplit;
      const companyCapability = resolveCompanyExecutionCapability(globalRoles);
      const origins = [
        ...receipts.flatMap(row => {
          const remainingPrincipal = new RegisteredBalanceDecimal(row.amountYuan.toFixed(4)).minus(
            row.historicalRepaidYuan.toFixed(4)
          );
          if (remainingPrincipal.lte(0)) return [];
          const contributorKey =
            (row as { contributorKey?: string | null }).contributorKey ??
            tryBuildContributorKey({
              contributorKind: row.contributorKind as PrincipalContributorKind,
              contributorId: row.contributorId,
              contributorName: row.contributorNameSnapshot
            });
          return [{
            sourceKind: "advance_receipt",
            sourceId: row.id,
            principalYuan: remainingPrincipal.toFixed(4),
            originalAmountYuan: row.amountYuan.toFixed(4),
            historicalRepaidYuan: row.historicalRepaidYuan.toFixed(4),
            openingTreatment: row.openingTreatment,
            code: row.code,
            projectId: row.projectId,
            contributorKey,
            contributorName: row.contributorNameSnapshot!
          }];
        }),
        ...advances.flatMap(row=>{
          const adjustedCents = advanceAdjustmentCentsByExecutionId.get(row.executionId) ?? 0n;
          const netCents = row.amountCents > adjustedCents ? row.amountCents - adjustedCents : 0n;
          if (netCents <= 0n) return [];
          const contributorName = this.companySnapshotName(row.execution.registeredFunding?.actualPayerSnapshot);
          return contributorName ? [{sourceKind:"payment_advance",sourceId:row.executionId,
            principalYuan:new RegisteredBalanceDecimal(netCents.toString()).div(100).toFixed(4),
            projectId:row.projectId,contributorKey:buildPaymentAdvanceContributorKey(row.creditorCompanyId),contributorName}] : [];
        }),
        ...proxies.flatMap(row => {
          const decreasedCents = (row.adjustments ?? []).reduce((sum, adj) => sum + adj.amountCents, 0n);
          const netCents = row.amountCents > decreasedCents ? row.amountCents - decreasedCents : 0n;
          if (netCents <= 0n) return [];
          return [{
            sourceKind: "proxy_payment",
            sourceId: row.id,
            principalYuan: new RegisteredBalanceDecimal(netCents.toString()).div(100).toFixed(4),
            projectId: row.projectId,
            contributorKey: null as string | null,
            contributorName: this.companySnapshotName(row.creditorSnapshot) ?? "原被代付公司"
          }];
        }),
      ];
      const originProjectIds = [...new Set(origins.flatMap(row=>row.projectId ? [row.projectId] : []))];
      const applicationRoundIds = [...new Set(applications.map(row=>row.approvalInstanceId))];
      const allocationBatchIds = [...new Set(applications.flatMap(app=>app.payments.flatMap(pay=>pay.allocations.map(line=>line.sourceBatchId))))];
      const paymentAccountIds = [...new Set(applications.flatMap(app=>app.payments.map(pay=>pay.accountId).filter(Boolean)))];
      const [projects, rounds, batches, paymentAccountRegs, publicCashCustody] = await Promise.all([
        originProjectIds.length ? tx.project.findMany({where:{id:{in:originProjectIds}},select:{id:true,name:true}}) : Promise.resolve([]),
        applicationRoundIds.length ? tx.approvalInstance.findMany({where:{id:{in:applicationRoundIds},status:{in:["in_progress","approval_pending"]}}}) : Promise.resolve([]),
        allocationBatchIds.length ? tx.fundAccountSourceBatch.findMany({where:{id:{in:allocationBatchIds}}}) : Promise.resolve([]),
        paymentAccountIds.length && typeof (tx as { fundAccountBalanceRegistration?: { findMany?: unknown } }).fundAccountBalanceRegistration?.findMany === "function"
          ? tx.fundAccountBalanceRegistration.findMany({
              where: { accountId: { in: paymentAccountIds }, status: { in: ["confirmed", "pending_review"] } },
              select: { id: true, accountId: true, version: true, kind: true, status: true }
            })
          : Promise.resolve([]),
        paymentAccountIds.length && globalRoles.includes("comprehensive_director") && typeof (tx as { publicCashCustody?: { findFirst?: unknown } }).publicCashCustody?.findFirst === "function"
          ? tx.publicCashCustody.findFirst({ select: { currentCustodianId: true } })
          : Promise.resolve(null)
      ]);
      const latestConfirmedRegByAccountId = new Map<string, { id: string; version: number }>();
      const maxCorrectionVersionByAccountId = new Map<string, number>();
      const pendingReviewAccountIds = new Set<string>();
      for (const reg of paymentAccountRegs) {
        if (reg.status === "pending_review") {
          pendingReviewAccountIds.add(reg.accountId);
          continue;
        }
        if (reg.status === "confirmed") {
          const prev = latestConfirmedRegByAccountId.get(reg.accountId);
          if (!prev || reg.version > prev.version) {
            latestConfirmedRegByAccountId.set(reg.accountId, { id: reg.id, version: reg.version });
          }
          if (reg.kind === "correction") {
            const prevMax = maxCorrectionVersionByAccountId.get(reg.accountId) ?? 0;
            if (reg.version > prevMax) {
              maxCorrectionVersionByAccountId.set(reg.accountId, reg.version);
            }
          }
        }
      }
      const actorIsFinanceDirector = globalRoles.includes("finance_director");
      const actorIsPublicCashCustodian = Boolean(
        globalRoles.includes("comprehensive_director") &&
        publicCashCustody?.currentCustodianId === actor
      );
      const projectNameById = new Map(projects.map(project => [project.id, project.name]));
      const roundById = new Map(rounds.map(round => [round.id, round]));
      const batchNameById = new Map(batches.map(batch => [batch.id, batch.sourceName]));
      const applicationsByOrigin = new Map<string, typeof applications>();
      for (const app of applications) {
        const key = `${app.sourceKind}\u0000${app.sourceId}`;
        const list = applicationsByOrigin.get(key);
        if (list) list.push(app);
        else applicationsByOrigin.set(key, [app]);
      }
      const rolledOriginByKey = new Map<string, RollingPrincipalOriginAllocation>();
      for (const ledger of rollingData.ledgersByContributorKey.values()) {
        for (const rolled of ledger.origins) {
          rolledOriginByKey.set(`${rolled.sourceKind}\u0000${rolled.sourceId}`, rolled);
        }
      }
      const contributorSummaries = [...rollingData.ledgersByContributorKey.values()]
        .flatMap((ledger) => {
          const visibleOrigins = global
            ? ledger.origins
            : ledger.origins.filter((o) => o.projectId && projectIds.includes(o.projectId));
          if (!global && visibleOrigins.length === 0) return [];
          const meta = rollingData.contributorMetaByKey.get(ledger.contributorKey);
          const parsed = parseContributorKey(ledger.contributorKey);
          const fallbackName =
            parsed.contributorKind === "person" || parsed.contributorKind === "other"
              ? parsed.value
              : ledger.contributorKey;
          const fallbackId =
            parsed.contributorKind === "company" || parsed.contributorKind === "construction_enterprise"
              ? parsed.value
              : null;
          const bilateralSummary = rollingData.bilateralSummaryByContributorKey.get(ledger.contributorKey);
          const bilateralConfirmedYuan = bilateralSummary?.totalConfirmedYuan ?? "0.0000";
          const pureBackfillRepaidYuan = RegisteredBalanceDecimal.max(
            new RegisteredBalanceDecimal(0),
            new RegisteredBalanceDecimal(ledger.summary.totalBackfillRepaidYuan).minus(
              bilateralConfirmedYuan
            )
          ).toFixed(4);
          return [
            {
              contributorKind: meta?.contributorKind ?? parsed.contributorKind,
              contributorName: meta?.contributorName ?? fallbackName,
              contributorId: meta?.contributorId ?? fallbackId,
              ...ledger.summary,
              totalBackfillRepaidYuan: pureBackfillRepaidYuan,
              totalBilateralOffsetYuan: bilateralConfirmedYuan,
              confirmedBilateralOffsetCount: bilateralSummary?.confirmedCount ?? 0,
              origins: visibleOrigins,
              backfills: global
                ? rollingData.backfillRows.filter((b) => b.contributorKey === ledger.contributorKey)
                : []
            }
          ];
        })
        .sort((a, b) => a.contributorName.localeCompare(b.contributorName, "zh"));

      const approvedRoundIds = await findApprovalInstanceIdsWithApprovals(tx, [...roundById.values()]);
      const items = [...delegated,...await Promise.all(origins.map(async origin=>{
          const rows = applicationsByOrigin.get(`${origin.sourceKind}\u0000${origin.sourceId}`) ?? [];
          const balance = this.amounts(origin.principalYuan,rows);
          const rolled = rolledOriginByKey.get(`${origin.sourceKind}\u0000${origin.sourceId}`);
          const availableYuan = rolled ? rolled.availableForFormalApplyYuan : balance.availableYuan;
          const backfillAllocatedYuan = rolled?.backfillAllocatedYuan ?? "0.0000";
          const remainingPrincipalYuan =
            rolled?.remainingPrincipalYuan ??
            new RegisteredBalanceDecimal(origin.principalYuan).minus(balance.paidYuan).toFixed(4);
          return {...origin,...balance,availableYuan,backfillAllocatedYuan,remainingPrincipalYuan,
            availableForFormalApplyYuan:availableYuan,
            projectName:(origin.projectId ? projectNameById.get(origin.projectId) : undefined) ?? null,
            canApply:origin.sourceKind !== "proxy_payment" && globalRoles.includes("comprehensive_director") && new RegisteredBalanceDecimal(availableYuan).gt(0),
            applications:await Promise.all(rows.map(async row=>{
              const round = roundById.get(row.approvalInstanceId);
              const approved = ["approved","partially_paid"].includes(row.status);
              const approvalDuties: Array<{nodeIndex:number;roleKeys:RoleKey[];requiresSelfPassword:boolean}> = [];
              if (round && (isParallelApprovalRound(round.frozenNodes) || isSerialApprovalRound(round.frozenNodes))) {
                const nodes = round.frozenNodes as unknown[];
                for (const index of activeApprovalNodeIndexes(nodes,round.currentNodeIndex)) {
                  const review = await resolvePrincipalReturnReviewIdentity(tx,actor,row.projectId,round.id,index,nodes[index] as FrozenApprovalNode);
                  if (review && (row.createdByUserId !== actor ||
                      (!review.identity.viaAssignment && review.identity.representedUserId === actor))) {
                    approvalDuties.push({nodeIndex:index,roleKeys:[review.identity.approvedRoleKey],requiresSelfPassword:row.createdByUserId === actor});
                  }
                }
              }
              const isDraftOrAbandoned = row.status === "draft" || row.status === "abandoned";
              const originChannel =
                originVoidChannelByKey.get(`${origin.sourceKind}\u0000${origin.sourceId}`) ?? "company";
              const canVoidOriginChannel =
                originChannel === "public_cash"
                  ? globalRoles.includes("comprehensive_director") || globalRoles.includes("finance_director")
                  : globalRoles.includes("finance_staff") || globalRoles.includes("finance_director");
              const closedShortAt = (row as { closedShortAt?: Date | null }).closedShortAt ?? null;
              const closedShortByUserId =
                (row as { closedShortByUserId?: string | null }).closedShortByUserId ?? null;
              const closedShortReason =
                (row as { closedShortReason?: string | null }).closedShortReason ?? null;
              const isClosedShort = closedShortAt != null;
              return {id:row.id,status:row.status,requestedYuan:row.requestedYuan.toFixed(4),approvedYuan:row.approvedYuan?.toFixed(4) ?? null,
                paidYuan:row.paidYuan.toFixed(4),reason:row.reason,revision:row.revision,approvalInstanceId:isDraftOrAbandoned ? null : row.approvalInstanceId,approvalDuties,
                closedShortAt: closedShortAt ? closedShortAt.toISOString() : null,
                closedShortByUserId,
                closedShortReason,
                canApprove:approvalDuties.length>0,canWithdraw:row.status === "pending" && row.createdByUserId === actor && globalRoles.includes("comprehensive_director") && Boolean(round && ["in_progress", "approval_pending"].includes(round.status)) && !approvedRoundIds.has(row.approvalInstanceId),
                canEditDraft:row.status === "draft" && row.createdByUserId === actor && globalRoles.includes("comprehensive_director"),
                canResubmit:row.status === "draft" && row.createdByUserId === actor && globalRoles.includes("comprehensive_director"),
                canAbandon:row.status === "draft" && row.createdByUserId === actor,
                canReduce:approved && globalRoles.includes("finance_director"),
                canVoidRemaining:approved && canVoidOriginChannel,
                canPay:approved && payableScopeKeys.length>0,
                requiresDirectorProxyReason:approved && primaryDutyScopeKeys.length === 0 && directorProxyScopeKeys.length > 0,
                payments:row.payments.map(pay=>{
                  const payStatus = (pay as { status?: string }).status ?? "confirmed";
                  const payReversedAt = (pay as { reversedAt?: Date | null }).reversedAt ?? null;
                  const payReversalReason = (pay as { reversalReason?: string | null }).reversalReason ?? null;
                  const hasRoleAuthority =
                    pay.scopeKey === "public_cash"
                      ? actorIsFinanceDirector || actorIsPublicCashCustodian
                      : actorIsFinanceDirector;
                  const payRegVersion = (pay as { registration?: { version?: number } | null }).registration?.version ?? null;
                  const maxCorr = maxCorrectionVersionByAccountId.get(pay.accountId) ?? null;
                  const hasPendingReview = pendingReviewAccountIds.has(pay.accountId);
                  let reverseBlockedReason: string | null = null;
                  if (payStatus === "confirmed" && hasRoleAuthority) {
                    if (isClosedShort) {
                      reverseBlockedReason = "该本金归还申请已按实结清并作废剩余额度，禁止再冲销实付记录";
                    } else if (hasPendingReview) {
                      reverseBlockedReason = "该资金账户存在待复核的余额核对更正，暂不可冲销";
                    } else if (payRegVersion !== null && maxCorr !== null && maxCorr > payRegVersion) {
                      reverseBlockedReason = "该笔实付之后账户已完成新的余额核对更正，禁止直接冲销";
                    }
                  }
                  const canReverse = payStatus === "confirmed" && hasRoleAuthority && !reverseBlockedReason;
                  return {
                    id:pay.id,amountYuan:pay.amountYuan.toFixed(4),paidOn:pay.paidOn,scopeKey:pay.scopeKey,evidenceReference:pay.evidenceReference,
                    status: payStatus as "confirmed" | "reversed",
                    reversedAt: payReversedAt ? payReversedAt.toISOString() : null,
                    reversalReason: payReversalReason,
                    canReverse,
                    reverseBlockedReason,
                    currentAccountRegistrationId: latestConfirmedRegByAccountId.get(pay.accountId)?.id ?? null,
                    sourceAllocations:pay.allocations.map(line=>({sourceBatchId:line.sourceBatchId,
                      sourceLabel:batchNameById.get(line.sourceBatchId) ?? "原资金来源待核对",amountYuan:line.amountYuan.toFixed(4)})),
                  };
                }),
              };
            })),
          };
        }))];
      const canReversePayment = items.some((source) =>
        source.applications.some((application) =>
          application.payments.some((payment) => Boolean((payment as { canReverse?: boolean }).canReverse))
        )
      );
      return {
        payableScopeKeys,
        primaryDutyScopeKeys,
        directorProxyScopeKeys,
        directorProxyPayableScopeKeys: directorProxyScopeKeys,
        executionMode: companyCapability.executionMode ?? (primaryDutyScopeKeys.includes("public_cash") ? "public_cash_custodian" : null),
        requiresDirectorProxyReason: companyCapability.requiresDirectorProxyReason,
        canReversePayment,
        contributorSummaries,
        items,
      };
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }

  private async delegatedApplications(tx: Tx, actor: string, directProjectIds: string[]) {
    const now = new Date();
    const mandates = await tx.approvalDelegation.findMany({
      where:{toUserId:actor,enabled:true,startsAt:{lte:now},endsAt:{gt:now},
        actionKey:PRINCIPAL_RETURN_REVIEW_ACTION,resourceType:PRINCIPAL_RETURN_BUSINESS_TYPE},
      select:{resourceId:true},
    });
    const dutyIds = new Set(mandates.flatMap(row=>row.resourceId ? [row.resourceId] : []));
    if (!dutyIds.size) return [];
    const rounds = await tx.approvalInstance.findMany({where:{id:{in:[...dutyIds].map(id=>id.split(":")[0])},
      businessType:PRINCIPAL_RETURN_BUSINESS_TYPE,flowType:PRINCIPAL_RETURN_BUSINESS_TYPE,status:{in:["in_progress","approval_pending"]}}});
    if (!rounds.length) return [];
    const applications = await tx.registeredPrincipalReturnApplication.findMany({where:{
      approvalInstanceId:{in:rounds.map(round=>round.id)},status:"pending",
    }});
    const roundById = new Map(rounds.map(candidate => [candidate.id, candidate]));
    const delegatedProjectIds = [...new Set(applications.flatMap(row => row.projectId ? [row.projectId] : []))];
    const delegatedProjects = delegatedProjectIds.length
      ? await tx.project.findMany({ where: { id: { in: delegatedProjectIds } }, select: { id: true, name: true } })
      : [];
    const delegatedProjectNameById = new Map(delegatedProjects.map(project => [project.id, project.name]));
    return (await Promise.all(applications.map(async row=>{
      if (row.createdByUserId === actor || (row.projectId && directProjectIds.includes(row.projectId))) return null;
      const round = roundById.get(row.approvalInstanceId);
      if (!round || round.businessId !== row.id || (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes))) return null;
      const nodes = round.frozenNodes as unknown[];
      const approvalDuties: Array<{nodeIndex:number;roleKeys:RoleKey[];requiresSelfPassword:boolean}> = [];
      for (const index of activeApprovalNodeIndexes(nodes,round.currentNodeIndex)) {
        if (!dutyIds.has(`${round.id}:${index}`)) continue;
        const review = await resolvePrincipalReturnReviewIdentity(tx,actor,row.projectId,round.id,index,nodes[index] as FrozenApprovalNode);
        if (review && review.identity.representedUserId !== actor) {
          approvalDuties.push({nodeIndex:index,roleKeys:[review.identity.approvedRoleKey],requiresSelfPassword:false});
        }
      }
      if (!approvalDuties.length) return null;
      return {
        delegatedOnly:true,sourceKind:row.sourceKind,sourceId:row.id,contributorName:row.contributorName,projectId:null,
        projectName:(row.projectId ? delegatedProjectNameById.get(row.projectId) : undefined) ?? null,principalYuan:null,paidYuan:null,reservedYuan:null,availableYuan:null,canApply:false,
        applications:[{id:row.id,status:row.status,revision:row.revision,approvalInstanceId:round.id,
          requestedYuan:row.requestedYuan.toFixed(4),approvedYuan:null,paidYuan:row.paidYuan.toFixed(4),approvalDuties,
          canApprove:true,canWithdraw:false,canReduce:false,canPay:false,payments:[]}],
      };
    }))).filter(item=>item !== null);
  }

  async result(actor: string, idempotencyKey: string) {
    return this.prisma.$transaction(async tx=>{
      const user = await tx.user.findUnique({where:{id:actor},select:{isActive:true}});
      if (!user?.isActive) throw new ForbiddenException("当前账号不可查询归还结果");
      const prior = await tx.registeredPrincipalReturnCommand.findUnique({where:{idempotencyKey}});
      if (!prior || prior.actorUserId !== actor) return {status:"unconfirmed",idempotencyKey};
      return this.receipt(prior);
    });
  }

  private async command(actor: string, action: string, idempotencyKey: string, payload: unknown,
      work: (tx: Tx)=>Promise<{application:{id:string;revision:number};paymentId?:string;auditMetadata?:Record<string, unknown>}>) {
    const hash = fingerprint([actor,action,payload]);
    const found = async (tx: Tx) => {
      const prior = await tx.registeredPrincipalReturnCommand.findUnique({where:{idempotencyKey}});
      if (prior && (prior.actorUserId !== actor || prior.payloadFingerprint !== hash)) {
        throw new ConflictException("原请求已关联不同归还内容，请先核对原结果");
      }
      return prior;
    };
    try {
      await withSerializableRetry(this.prisma, async tx=>{
        const user = await tx.user.findUnique({where:{id:actor},select:{isActive:true}});
        if (!user?.isActive) throw new ForbiddenException("当前账号不可办理本金归还");
        if (await found(tx)) return;
        const {application,paymentId,auditMetadata} = await work(tx);
        await tx.registeredPrincipalReturnCommand.create({data:{
          idempotencyKey,applicationId:application.id,applicationRevision:application.revision,actorUserId:actor,paymentId,
          action,payloadFingerprint:hash,
        }});
        await this.audit.record(tx,{actorUserId:actor,businessType:PRINCIPAL_RETURN_BUSINESS_TYPE,businessId:application.id,action:`fund_account.principal_return.${action}`,
          metadata:{idempotencyKey,applicationRevision:application.revision,...(paymentId ? {paymentId} : {}),...(auditMetadata ?? {})}});
        await tx.$executeRaw(Prisma.sql`SET CONSTRAINTS public."RegisteredPrincipalReturnApplication_principal",
          public."RegisteredPrincipalReturnPayment_conservation", public."FundAccountBalanceRegistration_principal_return" IMMEDIATE`);
        if (action === "apply") {
          await tx.$executeRaw(Prisma.sql`SET CONSTRAINTS public."RegisteredPrincipalReturnApproval_binding" IMMEDIATE`);
        }
        if (action === "reverse_payment") {
          await tx.$executeRaw(Prisma.sql`SET CONSTRAINTS public."FundAccountBalanceRegistration_principal_return_reversal",
            public."RegisteredPrincipalReturnPayment_reversal_check" IMMEDIATE`);
        }
        if (paymentId) {
          await tx.$executeRaw(Prisma.sql`SET CONSTRAINTS public."FundAccountBalanceRegistration_conserve",
            public."FundAccountSourceBatch_conserve", public."FundAccountBalanceRegistration_payment_capacity",
            public."FundAccountBalanceRegistration_transfer_capacity" IMMEDIATE`);
        }
      },{label:`fund_principal_return.${action}`,rethrowRawOnExhausted:true});
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") &&
          !isPostgresSerializationFailure(error)) throw error;
    }
    const row = await this.prisma.$transaction(found,{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
    if (!row) throw new ConflictException({code:"REGISTERED_PRINCIPAL_RETURN_UNCONFIRMED",message:"归还结果暂未确认，请用原请求查询"});
    if (action === "apply" || action === "resubmit" || action === "approve") void this.notices?.afterCommit();
    if (action === "reduce" || action === "pay") afterVoidRemainingCommitted();
    return this.receipt(row);
  }

  private receipt(row: {idempotencyKey:string;applicationId:string;paymentId:string|null}) {
    return {status:"recorded",idempotencyKey:row.idempotencyKey,applicationId:row.applicationId,...(row.paymentId ? {paymentId:row.paymentId} : {})};
  }

  private async originVoidChannel(
    tx: Tx,
    sourceKind: string,
    sourceId: string
  ): Promise<VoidRemainingChannel> {
    if (sourceKind === "advance_receipt") {
      if (typeof tx.registeredFundAdvanceReceipt?.findUnique === "function") {
        const receipt = await tx.registeredFundAdvanceReceipt.findUnique({
          where: { id: sourceId },
          select: { account: { select: { kind: true } } }
        });
        return receipt?.account?.kind === "public_cash" ? "public_cash" : "company";
      }
      return "company";
    }
    if (sourceKind === "payment_advance") {
      if (typeof tx.registeredPaymentProjectAdvance?.findUnique === "function") {
        const advance = await tx.registeredPaymentProjectAdvance.findUnique({
          where: { executionId: sourceId },
          select: { account: { select: { kind: true } } }
        });
        return advance?.account?.kind === "public_cash" ? "public_cash" : "company";
      }
      return "company";
    }
    return "company";
  }

  private async lockOrigin(tx: Tx, kind: string, sourceId: string) {
    await tx.$executeRaw(Prisma.sql`INSERT INTO public."RegisteredPrincipalReturnSource" ("kind","sourceId","writeRevision")
      VALUES (${kind},${sourceId},1) ON CONFLICT ("kind","sourceId") DO UPDATE
      SET "writeRevision" = "RegisteredPrincipalReturnSource"."writeRevision" + 1`);
  }

  private async lockApplication(tx: Tx, id: string, expectedRevision: number) {
    const before = await tx.registeredPrincipalReturnApplication.findUnique({where:{id}});
    if (!before) throw new NotFoundException("找不到本金归还申请");
    await this.lockOrigin(tx,before.sourceKind,before.sourceId);
    const locked = await tx.$queryRaw<Array<{id:string}>>(Prisma.sql`SELECT id FROM public."RegisteredPrincipalReturnApplication" WHERE id = ${id} FOR UPDATE`);
    if (!locked.length || before.revision !== expectedRevision) throw rejected("归还申请已变化，请刷新后核对");
    return before;
  }

  private async origin(tx: Tx, kind: OriginKind, sourceId: string) {
    if (kind === "advance_receipt") {
      const row = await tx.registeredFundAdvanceReceipt.findUnique({where:{id:sourceId},include:{companyOwned:true}});
      if (
        !row ||
        row.companyOwned ||
        row.status !== "confirmed" ||
        row.reversedAt !== null ||
        row.historicalRepaymentStatus === "full" ||
        !row.contributorId ||
        !row.contributorNameSnapshot ||
        row.contributorKind === "unknown"
      ) return null;
      const netPrincipal = new RegisteredBalanceDecimal(row.amountYuan.toFixed(4)).minus(
        row.historicalRepaidYuan.toFixed(4)
      );
      if (netPrincipal.lte(0)) return null;
      return {principalYuan:netPrincipal.toFixed(4),projectId:row.projectId,contributorName:row.contributorNameSnapshot};
    }
    const row = await tx.registeredPaymentProjectAdvance.findUnique({where:{executionId:sourceId},include:{execution:{select:{registeredFunding:{select:{actualPayerSnapshot:true}}}}}});
    if (!row) return null;
    const adjClient = (tx as unknown as {
      registeredPaymentProjectAdvanceAdjustment?: {
        aggregate?: (args: Record<string, unknown>) => Promise<{ _sum?: { amountCents?: bigint | null } }>;
      };
    }).registeredPaymentProjectAdvanceAdjustment;
    const adjustedCents =
      typeof adjClient?.aggregate === "function"
        ? (await adjClient.aggregate({ where: { executionId: sourceId }, _sum: { amountCents: true } }))._sum?.amountCents ?? 0n
        : 0n;
    const netCents = row.amountCents > adjustedCents ? row.amountCents - adjustedCents : 0n;
    if (netCents <= 0n) return null;
    const contributorName = this.companySnapshotName(row.execution.registeredFunding?.actualPayerSnapshot);
    return contributorName ? {principalYuan:new RegisteredBalanceDecimal(netCents.toString()).div(100).toFixed(4),
      projectId:row.projectId,contributorName} : null;
  }

  private amounts(principalYuan: string, rows: Array<{status:string;requestedYuan:Prisma.Decimal;approvedYuan:Prisma.Decimal|null;paidYuan:Prisma.Decimal}>) {
    return principalReturnAmounts(principalYuan,rows.map(row=>({status:row.status as PrincipalReturnStatus,
      requestedYuan:row.requestedYuan.toFixed(4),approvedYuan:row.approvedYuan?.toFixed(4) ?? null,paidYuan:row.paidYuan.toFixed(4)})));
  }

  private companySnapshotName(snapshot: Prisma.JsonValue | undefined) {
    return snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) && typeof snapshot.name === "string" && snapshot.name.trim() ? snapshot.name : null;
  }

}

export async function resolvePrincipalReturnReviewIdentity(
  tx: Tx, actor: string, projectId: string|null, roundId: string, index: number, node: FrozenApprovalNode, directHolderOnly = false,
) {
  const actorRow = await tx.user.findUnique({where:{id:actor},select:{isActive:true}});
  if (!actorRow?.isActive) return null;
  const resolver = new CompanyRoleResolverService(tx as never);
  const scope = async (userId: string) => {
    const globalRoleKeys = await currentFundCompanyRoles(tx,userId);
    let projectRoleKeys: RoleKey[] = [];
    if (projectId) {
      try { projectRoleKeys = await resolver.resolveActiveRoleScopesInTransaction(tx,userId,projectId); }
      catch { /* no eligible project assignment */ }
    }
    return {globalRoleKeys,projectRoleKeys};
  };
  const actorRoleScopes = await scope(actor);
  const eligibleRoles = (roleScopes: typeof actorRoleScopes) => [...new Set([
    ...roleScopes.globalRoleKeys.filter(role=>role !== "project_manager"),
    ...roleScopes.projectRoleKeys.filter(role=>role === "project_manager"),
  ])];
  const roles = eligibleRoles(actorRoleScopes);
  if (roles.length === 1 && roles[0] === "super_admin") return null;
  const ids = directHolderOnly ? [] : await activeScopedApprovalDelegatorIds(tx,actor,{actionKey:PRINCIPAL_RETURN_REVIEW_ACTION,resourceType:PRINCIPAL_RETURN_BUSINESS_TYPE,resourceId:`${roundId}:${index}`});
  const activeDelegators = await Promise.all(ids.map(async userId=>{
    const roleScopes = await scope(userId);
    return {userId,roleKeys:eligibleRoles(roleScopes),roleScopes};
  }));
  const identity = resolveApprovalReviewIdentity({node,actorUserId:actor,actorRoleKeys:roles,actorRoleScopes,activeDelegators});
  return identity ? {identity,roles} : null;
}

export async function principalReturnPayableScopeSplit(tx: Tx, actorId: string, knownGlobalRoles?: readonly RoleKey[]) {
  const roles = knownGlobalRoles ?? await currentFundCompanyRoles(tx,actorId);
  if (!roles.some(role=>PAY_ROLES.includes(role))) {
    return { primaryDutyScopeKeys: [] as string[], directorProxyScopeKeys: [] as string[], payableScopeKeys: [] as string[] };
  }
  const hasFinanceStaff = roles.includes("finance_staff");
  const hasFinanceDirector = roles.includes("finance_director");
  const hasComprehensiveDirector = roles.includes("comprehensive_director");
  const accounts = await tx.registeredFundAccount.findMany({
    where:{OR:[{kind:"public_cash"},{kind:"company",company:{isActive:true}}]},
    include:{publicCashCustody:true,registrations:{where:{status:"confirmed"},orderBy:{version:"desc"},take:1,include:{sources:true}}},
  });
  const primaryDutyScopeKeys: string[] = [];
  const directorProxyScopeKeys: string[] = [];
  for (const account of accounts) {
    let bucket: "primary" | "proxy" | null = null;
    if (account.kind === "public_cash") {
      if (hasComprehensiveDirector && account.publicCashCustody?.currentCustodianId === actorId) {
        bucket = "primary";
      }
    } else if (hasFinanceStaff) {
      bucket = "primary";
    } else if (hasFinanceDirector) {
      bucket = "proxy";
    }
    if (!bucket) continue;
    const current = account.registrations[0];
    if (!current || current.balanceYuan === null) continue;
    const available = await availableRegisteredBalance(tx,current);
    if (available.balanceYuan?.gt(0) && !available.heldTransferAllocations.some(hold=>hold.candidateSourceIds.length !== 1) &&
        available.sources.some(source=>source.amountYuan.gt(0) &&
          !available.pendingAllocations.some(row=>row.candidateSourceIds.includes(source.id)))) {
      if (bucket === "primary") primaryDutyScopeKeys.push(account.scopeKey);
      else directorProxyScopeKeys.push(account.scopeKey);
    }
  }
  return {
    primaryDutyScopeKeys,
    directorProxyScopeKeys,
    payableScopeKeys: [...primaryDutyScopeKeys, ...directorProxyScopeKeys],
  };
}

export async function principalReturnPrimaryDutyScopeKeys(tx: Tx, actorId: string, knownGlobalRoles?: readonly RoleKey[]) {
  const split = await principalReturnPayableScopeSplit(tx, actorId, knownGlobalRoles);
  return split.primaryDutyScopeKeys;
}

export async function principalReturnPayableScopeKeys(tx: Tx, actorId: string, knownGlobalRoles?: readonly RoleKey[]) {
  const split = await principalReturnPayableScopeSplit(tx, actorId, knownGlobalRoles);
  return split.payableScopeKeys;
}
