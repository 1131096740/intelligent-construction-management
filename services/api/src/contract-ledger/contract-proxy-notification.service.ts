import { ledgerDutySmsStatus, retryLedgerDutySms, retryLedgerDutySmsMessage } from "./independent-ledger-duty-sms";
import { Injectable } from "@nestjs/common";
import type { AuditLog, ContractProxyExecution, Prisma } from "@prisma/client";
import { auditDutyNoticeId, collectAuditDutyDigestCandidates, dispatchAuditDutyNotices, type AuditDutySmsMessage } from "../approval/audit-duty-notification-delivery";
import type { DutyBatchDispatchResult, DutyDigestCandidate } from "../approval/duty-notification-outbox-dispatcher";
import { approvalIndependentDutyTarget } from "../approval/approval-duty-sms-intent";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { DutyNotificationPollingBase } from "../approval/duty-notification-polling.base";
import { loadEffectiveProjectApprovalAssignments } from "../approval/project-approval-assignments";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import type { OperationalWriteModule } from "../operational-write-freeze/operational-write-freeze.registry";
import { formatMoneyCentsAsPlainYuan } from "../money/decimal-money";
import { lockEconomicProject } from "./contract-economic-coverage";
import { canConfirmProxyPending } from "./contract-proxy-access";
import { payerKey, type ProxySubject } from "./contract-proxy-source";

const kind="contract_proxy_confirmation_duty_notification";
type ProxyDuty=Pick<ContractProxyExecution,"id"|"projectId"|"status"|"recordedByUserId">;
function frozenParty(value:Prisma.JsonValue|undefined):ProxySubject|null {
  if(!value || typeof value!=="object" || Array.isArray(value))return null;
  const {kind,id,name}=value;
  if((kind!=="participating_company" && kind!=="construction_enterprise" && kind!=="downstream_counterparty") ||
    typeof id!=="string" || !id || typeof name!=="string" || !name.trim())return null;
  return {kind,id,name};
}

@Injectable()
export class ContractProxyNotificationService extends DutyNotificationPollingBase {
  constructor(
    prisma: PrismaService,
    sms: ApprovalSmsService,
    private readonly visibility: ProjectVisibilityService = new ProjectVisibilityService(prisma)
  ) {
    super(prisma, sms);
  }

  protected override get dutyNoticeKinds(): readonly string[] {
    return [kind];
  }

  protected override get writeFreezeModules(): readonly OperationalWriteModule[] {
    return ["finance"];
  }

  protected runPollingTick(): Promise<void> {
    return this.afterCommit();
  }

  protected override dispatchOutboxBatch(_kind: string, intentIds: readonly string[]): Promise<DutyBatchDispatchResult> {
    if (this.isWriteFrozen()) return Promise.resolve({ deferredIntentIds: [...intentIds] });
    const access = this.noticeAccess();
    return dispatchAuditDutyNotices(
      this.prisma,
      this.sms,
      kind,
      access.lockDuty,
      (tx, intent) => retryLedgerDutySmsMessage(access, tx, intent),
      undefined,
      intentIds
    );
  }

  protected override collectDigestCandidates(): Promise<readonly DutyDigestCandidate[]> {
    if (this.isWriteFrozen()) return Promise.resolve([]);
    const access = this.noticeAccess();
    return collectAuditDutyDigestCandidates(
      this.prisma,
      kind,
      access.lockDuty,
      (tx, intent) => retryLedgerDutySmsMessage(access, tx, intent),
      undefined,
      (intent) => intent.businessId
        ? { kind: "independent_review", independentId: `independent:contract_proxy_execution:${intent.businessId}` }
        : undefined
    );
  }

  async queue(tx:Prisma.TransactionClient,row:ProxyDuty) {
    if(row.status!=="pending_confirm")return;
    const candidates=await loadEffectiveProjectApprovalAssignments(tx,row.projectId,["finance_director"]);
    const ids=new Set(candidates.filter(candidate=>candidate.projectId===row.projectId&&candidate.userIsActive&&candidate.roleKey==="finance_director").map(candidate=>candidate.userId));
    const recipients=[];
    for(const id of ids)if(await canConfirmProxyPending(tx,this.visibility,id,row))recipients.push(id);
    if(recipients.length)await tx.auditLog.createMany({skipDuplicates:true,data:recipients.map(recipientId=>({
      id:auditDutyNoticeId(kind,row.id,recipientId),actorUserId:row.recordedByUserId,action:"queued",businessType:kind,
      businessId:row.id,metadata:{recipientId,projectId:row.projectId}
    }))});
  }

  private noticeAccess() {
    return {
      prisma: this.prisma, sms: this.sms, kind,
      lockDuty: async (tx: Prisma.TransactionClient, id: string) => {
        const location = await tx.contractProxyExecution.findUnique({ where: { id }, select: { projectId: true } });
        if (location) await lockEconomicProject(tx, location.projectId);
      },
      currentMessage: (tx: Prisma.TransactionClient, attempt: AuditLog) => this.currentMessage(tx, attempt),
      originalId: (attempt: AuditLog, recipientId: string) => auditDutyNoticeId(kind, attempt.businessId ?? "", recipientId)
    };
  }

  status(id: string, actorId: string) {
    return ledgerDutySmsStatus(this.noticeAccess(), id, actorId);
  }

  retry(id: string, actorId: string, attemptId: string) {
    return retryLedgerDutySms(this.noticeAccess(), () => this.afterCommit(), id, actorId, attemptId);
  }

  afterCommit() {
    return this.runAfterCommit("代付资金确认通知暂未完成，保留记录以供核对", async () => {
      const access = this.noticeAccess();
      await dispatchAuditDutyNotices(this.prisma, this.sms, kind, access.lockDuty,
        (tx, intent) => retryLedgerDutySmsMessage(access, tx, intent));
    });
  }

  private async currentMessage(tx:Prisma.TransactionClient,attempt:AuditLog):Promise<AuditDutySmsMessage|null> {
    const {recipientId,projectId}=(attempt.metadata??{}) as Prisma.JsonObject;
    if(!attempt.businessId || typeof recipientId!=="string" || typeof projectId!=="string")return null;
    const row=await tx.contractProxyExecution.findUnique({where:{id:attempt.businessId},select:{
      id:true,status:true,projectId:true,recordedByUserId:true,entryKind:true,amountCents:true,actualPayerKey:true,frozenSource:true
    }});
    if(!row || row.projectId!==projectId || !await canConfirmProxyPending(tx,this.visibility,recipientId,row))return null;
    const source=row.frozenSource;
    if(!source || typeof source!=="object" || Array.isArray(source))return null;
    const debtor=frozenParty(source.debtor),payee=frozenParty(source.payee),actual=frozenParty(source.actualPayer);
    if(!debtor || !payee || !actual)return null;
    const flow=row.entryKind==="payment"?{label:"核对实际代付",actor:actual,receiver:payee}
      :row.entryKind==="refund"?{label:"核对代付款退款",actor:payee,receiver:actual}
      :row.entryKind==="repayment"?{label:"核对代付款归还",actor:debtor,receiver:actual}:null;
    if(!flow || payerKey(flow.actor)!==row.actualPayerKey)return null;
    const [project,recipient,author]=await Promise.all([
      tx.project.findUnique({where:{id:row.projectId},select:{name:true}}),
      tx.user.findUnique({where:{id:recipientId},select:{phone:true,isActive:true}}),
      tx.user.findUnique({where:{id:row.recordedByUserId},select:{name:true}})
    ]);
    if(!recipient?.isActive)return null;
    return {phone:recipient.phone??"",intent:{
      businessLabel:"代付资金确认",dutyName:flow.label,businessCode:typeof source.reference==="string"&&source.reference.trim()?source.reference:"代付资金确认",
      scopeName:project?.name??"所属项目",initiatorName:author?.name??"登记人待核对",subject:flow.label,
      participants:[`出款方：${flow.actor.name}`,`收款方：${flow.receiver.name}`],
      amountText:`${formatMoneyCentsAsPlainYuan(row.amountCents)} 元`,
      targetPath:approvalIndependentDutyTarget("contract_proxy_execution",row.id)
    }};
  }
}
