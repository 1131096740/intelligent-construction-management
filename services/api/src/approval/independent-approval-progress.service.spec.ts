import { ForbiddenException } from '@nestjs/common';
import { IndependentApprovalProgressService } from './independent-approval-progress.service';
import { SOURCES, type IndependentReviewSubject } from './independent-approval-progress.sources';
import type { PrismaService } from '../database/prisma.service';
import type { ApprovalSmsService } from './approval-sms.service';
import type { AuditLog } from '@prisma/client';

jest.mock('./independent-approval-progress.sources', () => ({
  SOURCES: [{ kind: 'seal_test', title: '用章审批', listIds: jest.fn(), load: jest.fn() }],
  INDEPENDENT_REVIEW_LOCK_TABLES: ['ContractVersion']
}));
const source = SOURCES[0] as jest.Mocked<(typeof SOURCES)[number]>;
const id = 'independent:seal_test:business-1';
const requestId = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';
function fixture() {
  source.kind = 'seal_test';
  const users = ['owner', 'first', 'later', 'stranger', 'foreign', 'technical', 'global-manager'].map((id, index) => ({ id, name: `人员${index}`, isActive: true, phone: `1380000000${index}` }));
  const subject: IndependentReviewSubject = {
    id: 'business-1', kind: 'seal_test', title: '用章审批', businessCode: 'HT-LOCAL', projectId: 'project-1', applicantUserId: 'owner', participantIds: [], createdAt: new Date('2026-10-01'), updatedAt: new Date('2026-10-01'), status: 'in_progress', currentNodeIndex: 0,
    nodes: [{ name: '综合部主管', roleKeys: ['comprehensive_director'], scope: 'global', status: '处理中' }, { name: '项目经理', roleKeys: ['project_manager'], scope: 'project', status: '未开始' }], history: [], lockTargets: [{ table: 'ContractVersion', id: 'business-1' }]
  };
  const logs: AuditLog[] = [];
  const project = { name: '本地项目', isActive: true };
  const db = {
    user: { findMany: jest.fn(async () => users),findUnique:jest.fn(async ({where}:{where:{id:string}})=>users.find(user=>user.id===where.id)) },
    settlement:{findUnique:jest.fn(async()=>({id:"business-1",code:"JS-TEST",projectId:"project-1",contractId:"c-1",status:"pending_archive_confirm",
      governanceVersion:1,preparedByUserId:"owner",amountCents:12345n}))},
    contract:{findUnique:jest.fn(async()=>({name:"合成合同",companyEntityName:"合成甲方",counterparty:"合成乙方",projectId:"project-1",code:"HT-TEST"}))},
    position: { findMany: jest.fn(async () => [{ id: 'p1', key: 'comprehensive_director' }, { id: 'p2', key: 'project_manager' }, { id: 'p3', key: 'super_admin' }]) },
    userPosition: { findMany: jest.fn(async () => [{ userId: 'first', positionId: 'p1', projectId: null }, { userId: 'later', positionId: 'p2', projectId: 'project-1' }, { userId: 'foreign', positionId: 'p2', projectId: 'project-2' }, { userId: 'technical', positionId: 'p3', projectId: null }, { userId: 'global-manager', positionId: 'p2', projectId: null }]) },
    projectMember: { findMany: jest.fn(async (): Promise<Array<{ userId: string; projectId: string; positionKey: string }>> => []) },
    project: { findUnique: jest.fn(async () => project) },
    auditLog: {
      findMany: jest.fn(async ({ where }: { where: { businessId?: string; action?: string | { in?: string[] }; metadata?: { path?: string[]; array_contains?: string[] } } }) => {
        if (where.businessId) return logs.filter(log => log.businessId === where.businessId);
        const actions = typeof where.action === 'string' ? [where.action] : where.action?.in ?? [];
        const needle = where.metadata?.array_contains?.[0];
        return logs.filter(log =>
          actions.includes(log.action) &&
          (!needle || (log.metadata as { recipientIds?: string[] })?.recipientIds?.includes(needle))
        );
      }),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => logs.find(log => log.id === where.id) ?? null),
      create: jest.fn(async ({ data }: { data: Partial<AuditLog> }) => { const log = { id: data.id ?? `log-${logs.length}`, createdAt: new Date(), ...data } as AuditLog; logs.push(log); return log; })
    },
    $queryRaw: jest.fn(async () => [{ id: subject.id }])
  };
  let insideTransaction = false;
  const client = Object.assign(db, { $transaction: async (run: (tx: typeof db) => Promise<unknown>) => {
    insideTransaction = true;
    try { return await run(db); } finally { insideTransaction = false; }
  } });
  const outcome = {status:"accepted",message:"短信已提交发送"};
  const sms = {available:jest.fn(()=>true),send:jest.fn(async()=>outcome),sendDutyIntent:jest.fn(async()=>outcome)};
  source.load.mockReset().mockImplementation(async (_db, key) => key === subject.id ? subject : null);
  source.listIds.mockReset().mockImplementation(async (_db, cursor) => cursor ? [] : [subject.id]);
  return { subject, users, db, sms, logs, project, insideTransaction: () => insideTransaction, service: new IndependentApprovalProgressService(client as unknown as PrismaService, sms as unknown as ApprovalSmsService) };
}
async function send(service: IndependentApprovalProgressService, actor = 'owner', key = requestId) {
  const detail = await service.detail(id, actor);
  return service.remind(id, actor, key, detail.reminderToken);
}

it("独立结算归档手动催办使用当前领取职责和业务摘要，重复请求不再发",async()=>{
  const {service,subject,sms,insideTransaction} = fixture();
  source.kind="settlement_archive";
  subject.kind="settlement_archive";
  subject.title="结算归档确认";
  subject.businessCode="JS-TEST";
  const id="independent:settlement_archive:business-1";
  const view=await service.detail(id,"owner");
  const before=process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
  process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED="true";
  sms.sendDutyIntent.mockImplementation(async()=>{
    expect(insideTransaction()).toBe(false);
    return {status:"accepted",message:"短信已提交发送"};
  });
  try {
    await service.remind(id,"owner",requestId,view.reminderToken,["first"]);
    await service.remind(id,"owner",requestId,view.reminderToken,["first"]);
  } finally {
    if (before===undefined) delete process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
    else process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED=before;
  }
  expect(sms.send).not.toHaveBeenCalled();
  expect(sms.sendDutyIntent).toHaveBeenCalledTimes(1);
  expect(sms.sendDutyIntent).toHaveBeenCalledWith("13800000001",expect.objectContaining({
    businessLabel:"结算归档确认",dutyName:"综合部主管",scopeName:"本地项目",initiatorName:"人员0",
    subject:"合成合同结算",participants:["合成甲方","合成乙方"],amountText:"123.45 元",targetPath:"/结算管理/JS-TEST",
  }));
});

it.each(["contract_seal","contract_archive"])("独立 %s 只通知当前获准岗位并沿原合同追溯",async kind=>{
  const {service,subject,sms,db}=fixture();
  source.kind=kind;
  subject.kind=kind;
  Object.assign(db,{contractVersion:{findUnique:async()=>({contractId:"contract-1",amountCents:50n,amountLimitType:"capped"})}});
  const id=`independent:${kind}:business-1`;
  const view=await service.detail(id,"owner");
  const prior=process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
  process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED="true";
  try { await service.remind(id,"owner",requestId,view.reminderToken,["first"]); }
  finally {
    if (prior===undefined) delete process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
    else process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED=prior;
  }
  expect(sms.send).not.toHaveBeenCalled();
  expect(sms.sendDutyIntent).toHaveBeenCalledTimes(1);
  expect(sms.sendDutyIntent).toHaveBeenCalledWith("13800000001",expect.objectContaining({
    targetPath:"/合同管理/HT-TEST",amountText:"0.50 元",
  }));
});

it("银行核验催办引用授权的单条审批中心详情，失去职责后拒绝与原键不重发",async()=>{
  const {service,subject,sms,db,insideTransaction}=fixture();
  source.kind="contract_bank_verification";
  subject.kind="contract_bank_verification";
  subject.title="银行流水核验";
  subject.businessCode="银行流水核验";
  Object.assign(db,{contractBankVerificationRequest:{findUnique:async()=>({
    projectId:"project-1",status:"pending_confirm",direction:"outflow",companyName:"合成公司",amountCents:1001n,
  })}});
  const id="independent:contract_bank_verification:business-1";
  const initial=await service.detail(id,"owner");
  const before=process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
  process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED="true";
  sms.sendDutyIntent.mockImplementation(async()=>{
    expect(insideTransaction()).toBe(false);
    return {status:"accepted",message:"短信已提交发送"};
  });
  try {
    await service.remind(id,"owner",requestId,initial.reminderToken,["first"]);
    await service.remind(id,"owner",requestId,initial.reminderToken,["first"]);
    expect(sms.sendDutyIntent).toHaveBeenCalledTimes(1);
    expect(sms.sendDutyIntent).toHaveBeenCalledWith("13800000001",expect.objectContaining({
      subject:"银行出款核验",amountText:"10.01 元",participants:["合成公司"],
      targetPath:"/审批中心?review=independent%3Acontract_bank_verification%3Abusiness-1",
    }));
    db.userPosition.findMany.mockResolvedValue([]);
    await expect(service.detail(id,"first")).rejects.toThrow("无权查看");
    expect(sms.send).not.toHaveBeenCalled();
  } finally {
    if (before===undefined) delete process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
    else process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED=before;
  }
});

describe('独立审核进度权限', () => {
  it('发起人及后续项目审批人可看全流程，后续串联节点审批人可催办当前节点，纯查看人不可催办', async () => {
    const { service } = fixture();
    // Plan A: later 为节点 1 后续项目经理审批人，可见 upcoming_me 并具备催办当前节点能力
    const detail = await service.detail(id, 'later');
    expect(detail.nodes.map(node => node.name)).toEqual(['综合部主管', '项目经理']);
    expect(detail.pendingRecipients.map(person => person.id)).toEqual(['first']);
    expect(detail.myQueueStage).toBe('upcoming_me');
    expect(detail.myUpcomingNodeIndex).toBe(1);
    expect(detail.myUpcomingNodeName).toBe('项目经理');
    expect(detail.nodesAheadCount).toBe(1);
    expect(detail.totalNodeCount).toBe(2);
    expect(detail.canHandle).toBe(false);
    expect(detail.canRemind).toBe(true);
    expect(detail.remindableRecipients.map(person => person.id)).toEqual(['first']);
    expect((await service.detail(id, 'owner')).canRemind).toBe(true);
    // 当前唯一待审人 first 不可催办自己
    const selfDetail = await service.detail(id, 'first');
    expect(selfDetail.canHandle).toBe(true);
    expect(selfDetail.myQueueStage).toBe('pending_me');
    expect(selfDetail.remindableRecipients).toEqual([]);
    expect(selfDetail.canRemind).toBe(false);
    expect(JSON.stringify(detail)).not.toContain('1380000000');
    expect(detail.businessId).toBe('business-1');
  });
  it.each(['stranger', 'foreign', 'technical', 'global-manager'])('%s 不凭无关身份、其他项目或技术管理员身份读取', async actor => {
    const { service, sms, logs } = fixture();
    await expect(service.detail(id, actor)).rejects.toThrow('无权查看');
    await expect(service.remind(id, actor, requestId, '0'.repeat(64))).rejects.toThrow('无权查看');
    expect(sms.send).not.toHaveBeenCalled(); expect(logs).toEqual([]);
  });
  it.each(['project_manager', 'budget_staff'] as const)('项目专属岗位%s被错误存为全局时不能跨项目获得查阅或短信资格', async role => {
    const { service, subject, db, sms, logs } = fixture();
    db.position.findMany.mockResolvedValue([{ id: 'p2', key: role }]);
    subject.nodes = [{ name: '项目审核', roleKeys: [role], scope: 'global_or_project', status: '处理中' }];
    expect((await service.detail(id, 'later')).pendingRecipients.map(p => p.id)).toEqual(['later']);
    await expect(service.detail(id, 'global-manager')).rejects.toThrow('无权查看');
    await expect(service.detail(id, 'foreign')).rejects.toThrow('无权查看');
    await expect(service.remind(id, 'global-manager', requestId, '0'.repeat(64))).rejects.toThrow('无权查看');
    expect(sms.send).not.toHaveBeenCalled(); expect(logs).toEqual([]);
  });
  it('有效全局财务岗位继续继承到项目，技术管理员不因此成为业务审批人', async () => {
    const { service, subject, db } = fixture();
    db.position.findMany.mockResolvedValue([{ id: 'p1', key: 'finance_staff' }, { id: 'p2', key: 'finance_staff' }, { id: 'p3', key: 'super_admin' }]);
    subject.nodes = [{ name: '财务审核', roleKeys: ['finance_staff', 'super_admin'], scope: 'global_or_project', status: '处理中' }];
    expect((await service.detail(id, 'owner')).pendingRecipients.map(p => p.id)).toEqual(['first', 'later', 'global-manager']);
    await expect(service.detail(id, 'technical')).rejects.toThrow('无权查看');
    await expect(service.detail(id, 'foreign')).rejects.toThrow('无权查看');
  });
  it('技术模板仅在源明确指定技术岗位时允许技术管理员', async () => {
    const { service, subject } = fixture();
    subject.nodes = [{ name: '技术模板发布', roleKeys: ['super_admin'], scope: 'global', status: '处理中' }];
    expect((await service.detail(id, 'technical')).pendingRecipients.map(p => p.id)).toEqual(['technical']);
  });
  it('指定审核人仍须具有源要求的有效岗位，空指定名单失败关闭', async () => {
    const { service, subject } = fixture();
    subject.nodes = [{ ...subject.nodes[0], selectedUserIds: ['stranger'] }];
    expect((await service.detail(id, 'stranger')).pendingRecipients).toEqual([]);
    subject.nodes[0].selectedUserIds = [];
    await expect(service.detail(id, 'stranger')).rejects.toThrow('无权查看');
    expect((await service.detail(id, 'owner')).pendingRecipients).toEqual([]);
  });
  it('无岗位要求的明确审核人与排除人员规则生效', async () => {
    const { service, subject } = fixture();
    subject.nodes = [{ name: '指定人员确认', roleKeys: [], selectedUserIds: ['first', 'stranger'], excludeUserIds: ['first'], scope: 'global', status: '处理中' }];
    expect((await service.detail(id, 'owner')).pendingRecipients.map(p => p.id)).toEqual(['stranger']);
  });
  it('历史实际处理人与显式参与人可回看已结束流程，不能再催办', async () => {
    const { service, subject } = fixture();
    subject.status = 'approved'; subject.currentNodeIndex = 2;
    subject.history = [{ actorUserId: 'stranger', action: '确认', comment: '同意', createdAt: new Date() }];
    const detail = await service.detail(id, 'stranger');
    expect(detail.history[0].action).toBe('确认'); expect(detail.pendingRecipients).toEqual([]); expect(detail.canRemind).toBe(false);
    subject.history = []; subject.participantIds = ['foreign'];
    await expect(service.detail(id, 'foreign')).resolves.toEqual(expect.objectContaining({ status: 'approved' }));
  });
  it('停用用户不能查看、接收人停用后不再发送', async () => {
    const { service, users } = fixture();
    users.find(user => user.id === 'first')!.isActive = false;
    await expect(service.detail(id, 'first')).rejects.toThrow('无权查看');
    expect((await service.detail(id, 'owner')).pendingRecipients).toEqual([]);
  });
  it('不存在和草稿源不暴露，未知类型及非法ID拒绝', async () => {
    const { service } = fixture(); source.load.mockResolvedValue(null);
    expect(service.supports('seal_test')).toBe(true); expect(service.supports('unknown')).toBe(false);
    expect(service.isIndependentId(id)).toBe(true);
    await expect(service.detail(id, 'owner')).rejects.toThrow('无权查看');
    await expect(service.detail('independent:unknown:x', 'owner')).rejects.toThrow('无权查看');
    expect((await service.list('owner', undefined, 'seal_test', 'business-1')).items).toEqual([]);
  });
});

describe('独立审核短信事务与幂等', () => {
  it('先持久化申请再发送，结果回读；相同请求不重发并共享5分钟冷却', async () => {
    const { service, sms, logs, insideTransaction } = fixture();
    let dispatch: { insideTransaction: boolean; reserved: boolean } | undefined;
    sms.send.mockImplementation(async () => {
      dispatch = { insideTransaction: insideTransaction(), reserved: logs.some(log => log.id === requestId) };
      return { status: 'accepted', message: '短信已提交发送' };
    });
    // Plan A: 后续节点审批人 later 允许发起催办，先持久化再发短信，并与其他人共享 5 分钟冷却（提示含催办人姓名）
    const sent = await send(service, 'later');
    expect(dispatch).toEqual({ insideTransaction: false, reserved: true });
    expect(sent.reminders[0].results[0].status).toBe('accepted');
    expect(Date.parse(sent.nextRemindAt!) - logs[0].createdAt.getTime()).toBe(300_000);
    await service.remind(id, 'later', requestId, '0'.repeat(64));
    await expect(send(service, 'owner', secondId)).rejects.toThrow('人员2刚刚已催办，请稍后再试');
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(sms.send).toHaveBeenCalledWith('13800000001', '用章审批', '综合部主管', 'HT-LOCAL');
  });
  it('允许业务经办人 handlerUserIds 与非节点的公司级管理层催办，拒绝普通/历史审批人', async () => {
    const { service, subject, db, sms } = fixture();
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'contract_director' },
      { id: 'p2', key: 'project_manager' },
      { id: 'p4', key: 'chairman' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: 'project-1' },
      { userId: 'later', positionId: 'p2', projectId: 'project-1' },
      { userId: 'global-manager', positionId: 'p4', projectId: null }
    ]);
    subject.nodes = [
      { name: '项目合同主管', roleKeys: ['contract_director'], scope: 'project', status: '处理中' }
    ];
    subject.handlerUserIds = ['foreign'];
    // 普通待审人 first 不可催办
    const firstDetail = await service.detail(id, 'first');
    expect(firstDetail.canRemind).toBe(false);
    await expect(service.remind(id, 'first', requestId, firstDetail.reminderToken)).rejects.toThrow(ForbiddenException);
    // 非节点的公司级董事长 global-manager 可直接催办
    await expect(service.remind(id, 'global-manager', requestId, firstDetail.reminderToken)).resolves.toMatchObject({ id });
    expect(sms.send).toHaveBeenCalledTimes(1);
    // 业务经办人 handlerUserIds 允许查看并催办（受 5 分钟冷却限制提示刚刚已催办而非 ForbiddenException）
    subject.participantIds = ['foreign'];
    const handlerDetail = await service.detail(id, 'foreign');
    expect(handlerDetail.reminderUnavailableReason).toBe('人员6刚刚已催办，请稍后再试');
    await expect(service.remind(id, 'foreign', secondId, handlerDetail.reminderToken)).rejects.toThrow('刚刚已催办');
  });
  it('未知催办只提示被选的当前办理人，撤岗、办结和轮次变化立即清除', async () => {
    const { service, sms, db, subject } = fixture();
    sms.send.mockRejectedValue(new Error('合成超时'));
    const result = await send(service);
    expect(result.reminders[0].results[0].status).toBe('unknown');
    const read = (actor: string) => service.recentPendingReminders(actor, new Date());
    expect(await read('first')).toEqual([expect.objectContaining({
      id, reminderId: requestId, businessId: subject.id, currentNodeName: '综合部主管'
    })]);
    expect(await read('later')).toEqual([]);
    expect(await read('owner')).toEqual([]);
    expect(db.auditLog.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        action: { in: ['approval_progress.sms_request', 'approval_progress.in_app_request'] },
        metadata: { path: ['recipientIds'], array_contains: ['first'] }
      }),
      take: 60, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
    }));
    subject.updatedAt = new Date(subject.updatedAt.getTime() + 1);
    expect(await read('first')).toEqual([]);
    subject.updatedAt = new Date('2026-10-01');
    const assignments = await db.userPosition.findMany();
    db.userPosition.findMany.mockResolvedValue(assignments.filter(row => row.userId !== 'first'));
    expect(await read('first')).toEqual([]);
    db.userPosition.findMany.mockResolvedValue(assignments);
    subject.status = 'approved';
    expect(await read('first')).toEqual([]);
    expect(sms.send).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'unknown'])('供应商%s留痕，同键重试不会自动重发', async status => {
    const { service, sms } = fixture(); sms.send.mockResolvedValue({ status, message: '发送结果待核查' });
    expect((await send(service)).reminders[0].results[0].status).toBe(status);
    await send(service); expect(sms.send).toHaveBeenCalledTimes(1);
  });
  it('确认后节点、人员变化时拒绝新请求且零写入', async () => {
    const { service, subject, sms, logs } = fixture();
    const snapshot = await service.detail(id, 'owner');
    subject.currentNodeIndex = 1; subject.nodes[0].status = '已通过'; subject.nodes[1].status = '处理中';
    await expect(service.remind(id, 'owner', requestId, snapshot.reminderToken)).rejects.toThrow('已变化');
    expect(sms.send).not.toHaveBeenCalled(); expect(logs).toEqual([]);
  });
  it('持久化后实际发送前节点变化时取消本次接收人', async () => {
    const { service, db, subject, sms } = fixture();
    db.$queryRaw.mockImplementationOnce(async () => [{ id: subject.id }]).mockImplementationOnce(async () => { subject.currentNodeIndex = 1; subject.nodes[0].status = '已通过'; subject.nodes[1].status = '处理中'; return [{ id: subject.id }]; });
    const result = await send(service);
    expect(result.reminders[0].results[0].status).toBe('cancelled'); expect(sms.send).not.toHaveBeenCalled();
  });
  it('请求标识不能跨审核对象或跨操作者复用', async () => {
    const { service, logs, sms } = fixture();
    logs.push({ id: requestId, actorUserId: 'owner', action: 'approval_progress.sms_request', businessType: 'approval_progress_reminder', businessId: 'independent:seal_test:other', createdAt: new Date() } as AuditLog);
    await expect(send(service)).rejects.toThrow('已被使用'); expect(sms.send).not.toHaveBeenCalled();
    logs[0].businessId = id; logs[0].actorUserId = 'later';
    await expect(send(service)).rejects.toThrow('已被使用');
  });
  it('锁表不来自用户输入，未列入可信清单时拒绝执行', async () => {
    const { service, subject, db, sms } = fixture();
    subject.lockTargets = [{ table: 'User; DROP TABLE User', id: 'business-1' }];
    await expect(send(service)).rejects.toThrow('锁定');
    expect(db.$queryRaw).not.toHaveBeenCalled(); expect(sms.send).not.toHaveBeenCalled();
  });
  it('未启用短信时走站内催办并保留留言、10分钟冷却与幂等重放', async () => {
    const { service, sms, logs } = fixture();
    sms.available.mockReturnValue(false);
    const detail = await service.detail(id, 'owner');
    expect(detail).toMatchObject({
      canRemind: true,
      canInAppRemind: true,
      remindChannel: 'in_app',
      reminderUnavailableReason: null,
      smsReminderUnavailableReason: '短信服务尚未启用'
    });
    await expect(
      service.remind(id, 'owner', requestId, detail.reminderToken, ['first'], '催'.repeat(101))
    ).rejects.toThrow('催办留言不能超过100个字');
    const sent = await service.remind(id, 'owner', requestId, detail.reminderToken, ['first'], '节点紧张请优先审核');
    expect(sent).toMatchObject({
      channel: 'in_app',
      remindedCount: 1,
      message: '已发送站内催办提醒'
    });
    expect(sms.send).not.toHaveBeenCalled();
    expect(sent.history.some(entry => entry.action === '发送站内催办' && entry.comment === '节点紧张请优先审核')).toBe(true);
    expect(sent.reminders[0]).toMatchObject({ channel: 'in_app', note: '节点紧张请优先审核', pending: false });
    expect(Date.parse(sent.nextRemindAt!) - logs[0].createdAt.getTime()).toBe(600_000);

    // 幂等重放不重复写入
    const countAfterFirst = logs.length;
    const replay = await service.remind(id, 'owner', requestId, detail.reminderToken, ['first'], '节点紧张请优先审核');
    expect(replay).toMatchObject({ channel: 'in_app', remindedCount: 1, message: '已发送站内催办提醒' });
    expect(logs).toHaveLength(countAfterFirst);

    // recentPendingReminders 返回站内渠道、催办人姓名与留言
    const notices = await service.recentPendingReminders('first', new Date());
    expect(notices).toEqual([expect.objectContaining({
      id, reminderId: requestId, channel: 'in_app', actorName: '人员0', note: '节点紧张请优先审核'
    })]);

    // 10 分钟内重复催办拦截
    await expect(service.remind(id, 'owner', secondId, detail.reminderToken, ['first'])).rejects.toThrow('刚刚已催办');
  });
});

it('无权记录再多也只扫描限定批次，游标可继续读取而不跳过有权记录', async () => {
  const { service, subject } = fixture();
  const keys = Array.from({ length: 205 }, (_, index) => `item-${String(index).padStart(4, '0')}`);
  source.listIds.mockImplementation(async (_db, cursor, take = 100) => keys.slice(cursor ? keys.indexOf(cursor) + 1 : 0, (cursor ? keys.indexOf(cursor) + 1 : 0) + take));
  source.load.mockImplementation(async (_db, key) => ({ ...subject, id: key, applicantUserId: key === keys[204] ? 'stranger' : 'owner' }));
  const first = await service.list('stranger');
  expect(first.items).toEqual([]); expect(first.nextCursor).toMatch(/^independent-cursor:/);
  expect(source.load).toHaveBeenCalledTimes(200);
  const second = await service.list('stranger', first.nextCursor!);
  expect(second.items.map(item => item.businessId)).toEqual([keys[204]]); expect(second.nextCursor).toBeNull();
});


it('双部门并行显示状态时仅催办本审核对象的当前节点', async () => {
  const { service, subject } = fixture();
  subject.nodes[1].status = '处理中';
  const detail = await service.detail(id, 'owner');
  expect(detail.pendingRecipients.map(person => person.id)).toEqual(['first']);
  expect(detail.currentNodeName).toBe('综合部主管');
  expect(detail.nodes[1].status).toBe('处理中');
  expect(detail.nodes[1].pending).toEqual([]);
});

it('零采试点未启用时仍可看进度但不能发送催办', async () => {
  const { service, subject, sms, logs } = fixture();
  source.kind = 'receipt_review'; subject.kind = 'receipt_review';
  Object.assign(service, { pilot: { isEnabled: () => false } });
  const receiptId = 'independent:receipt_review:business-1';
  const detail = await service.detail(receiptId, 'owner');
  expect(detail.nodes).toHaveLength(2);
  expect(detail.canRemind).toBe(false);
  expect(detail.pendingRecipients).toEqual([]);
  await expect(service.remind(receiptId, 'owner', requestId, detail.reminderToken)).rejects.toThrow('未启用');
  expect(sms.send).not.toHaveBeenCalled(); expect(logs).toEqual([]);
});


describe('依赖活跃项目的审核资格', () => {
  it('项目停用撤销动态岗位查阅与短信资格，历史处理人仍可回看', async () => {
    const { service, subject, project, sms, logs } = fixture();
    Object.assign(subject, { requiresActiveProject: true });
    const active = await service.detail(id, 'owner');
    expect(active.canRemind).toBe(true);
    project.isActive = false;
    subject.history = [{ actorUserId: 'stranger', action: '退回', comment: null, createdAt: new Date() }];
    await expect(service.detail(id, 'first')).rejects.toThrow('无权查看');
    await expect(service.detail(id, 'later')).rejects.toThrow('无权查看');
    const historical = await service.detail(id, 'stranger');
    expect(historical.nodes).toHaveLength(2);
    expect(historical.pendingRecipients).toEqual([]);
    expect(historical.canRemind).toBe(false);
    expect(historical.reminderUnavailableReason).toContain('项目已停用');
    await expect(service.remind(id, 'owner', requestId, active.reminderToken)).rejects.toThrow('已变化');
    await expect(service.remind(id, 'owner', requestId, historical.reminderToken)).rejects.toThrow('项目已停用');
    expect(sms.send).not.toHaveBeenCalled(); expect(logs).toEqual([]);
  });
  it('停用项目中的冻结人员和明确参与人保留历史查阅，但不恢复接收短信', async () => {
    const { service, subject, project } = fixture();
    Object.assign(subject, { requiresActiveProject: true }); project.isActive = false;
    subject.nodes[0].selectedUserIds = ['first']; subject.participantIds = ['foreign'];
    expect((await service.detail(id, 'first')).pendingRecipients).toEqual([]);
    expect((await service.detail(id, 'foreign')).pendingRecipients).toEqual([]);
  });
  it('未声明活跃项目约束的既有来源保持原审核规则', async () => {
    const { service, project } = fixture(); project.isActive = false;
    expect((await service.detail(id, 'owner')).canRemind).toBe(true);
    expect((await service.detail(id, 'later')).canRemind).toBe(true);
  });
});


it('公司自有资金没有项目，不因活跃项目约束误阻断公司级审核', async () => {
  const { service, subject } = fixture(); subject.projectId = null;
  Object.assign(subject, { requiresActiveProject: true });
  expect((await service.detail(id, 'owner')).canRemind).toBe(true);
});

it('未开通账号的入职申请使用业务名称展示，不伪造用户授权', async () => {
  const { service, subject } = fixture(); subject.applicantUserId = '';
  Object.assign(subject, { applicantName: '待入职人员' });
  expect((await service.detail(id, 'first')).applicant).toEqual({ id: '', name: '待入职人员' });
  await expect(service.detail(id, '待入职人员')).rejects.toThrow('无权查看');
});

describe('独立审核 view=viewable 与合并排序列表', () => {
  it('viewable 模式允许非参与的项目可见人/全局业务查看人只读，排除参与人与无关/技术账号', async () => {
    const { service, subject, db } = fixture();
    // 调整岗位：first 为综合部主管（节点参与人），later 为项目工程人员（非节点参与人但属于 project-1），
    // global-manager 为全局财务主管（非参与人），foreign 属于 project-2，technical 为 super_admin，stranger 无岗位。
    subject.nodes = [{ name: '综合部主管', roleKeys: ['comprehensive_director'], scope: 'global', status: '处理中' }];
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'comprehensive_director' },
      { id: 'p2', key: 'engineering_foreman' },
      { id: 'p3', key: 'super_admin' },
      { id: 'p4', key: 'finance_director' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: null },
      { userId: 'later', positionId: 'p2', projectId: 'project-1' },
      { userId: 'foreign', positionId: 'p2', projectId: 'project-2' },
      { userId: 'technical', positionId: 'p3', projectId: null },
      { userId: 'global-manager', positionId: 'p4', projectId: null }
    ]);

    // 项目成员非参与人 -> viewable 可见且 viewerOnly=true, canHandle=false
    const projectViewer = await service.listForMerge('later', { viewableOnly: true });
    expect(projectViewer.items).toHaveLength(1);
    expect(projectViewer.items[0]).toMatchObject({ id, viewerOnly: true, canHandle: false });

    // 全局业务主管非参与人 -> viewable 可见
    const globalViewer = await service.listForMerge('global-manager', { viewableOnly: true });
    expect(globalViewer.items).toHaveLength(1);
    expect(globalViewer.items[0]).toMatchObject({ id, viewerOnly: true, canHandle: false });

    // 节点参与人 first 与发起人 owner -> 不进入 viewable 列表
    expect((await service.listForMerge('first', { viewableOnly: true })).items).toEqual([]);
    expect((await service.listForMerge('owner', { viewableOnly: true })).items).toEqual([]);

    // 无关人、外项目成员、技术管理员 super_admin -> 均拒绝
    expect((await service.listForMerge('stranger', { viewableOnly: true })).items).toEqual([]);
    expect((await service.listForMerge('foreign', { viewableOnly: true })).items).toEqual([]);
    expect((await service.listForMerge('technical', { viewableOnly: true })).items).toEqual([]);
    await expect(service.detail(id, 'technical', false, true)).rejects.toThrow('无权查看');
    await expect(service.detail(id, 'foreign', false, true)).rejects.toThrow('无权查看');

    // 员工入职审核限制 viewable 仅对公司管理层/综合部主管开放，项目工程人员不可看
    source.kind = 'employee_registration';
    subject.kind = 'employee_registration';
    subject.projectId = null;
    expect((await service.listForMerge('later', { viewableOnly: true })).items).toEqual([]);
    expect((await service.listForMerge('global-manager', { viewableOnly: true })).items).toEqual([]);
  });

  it('listForMerge 按 updatedAt DESC, id DESC 排序并严格按 keyset 过滤无重复无遗漏', async () => {
    const { service, subject } = fixture();
    const subjects = new Map<string, IndependentReviewSubject>([
      ['b-old', { ...subject, id: 'b-old', updatedAt: new Date('2026-10-01T00:00:00Z') }],
      ['b-mid-a', { ...subject, id: 'b-mid-a', updatedAt: new Date('2026-10-02T00:00:00Z') }],
      ['b-mid-b', { ...subject, id: 'b-mid-b', updatedAt: new Date('2026-10-02T00:00:00Z') }],
      ['b-new', { ...subject, id: 'b-new', updatedAt: new Date('2026-10-03T00:00:00Z') }]
    ]);
    source.listIds.mockResolvedValue([...subjects.keys()]);
    source.load.mockImplementation(async (_db, key) => subjects.get(key) ?? null);

    const first = await service.listForMerge('owner', { limit: 2 });
    expect(first.items.slice(0, 2).map(item => item.businessId)).toEqual(['b-new', 'b-mid-b']);
    const after = { updatedAt: first.items[1].updatedAt, id: first.items[1].id };
    const second = await service.listForMerge('owner', { after, limit: 2 });
    expect(second.items.map(item => item.businessId)).toEqual(['b-mid-a', 'b-old']);
  });

  it('独立审批流记录返回 targetPath、businessTypeLabel、summary、amountText、payeeName、handlerName、applicantName、submittedAt 与 resultLabel', async () => {
    const { service, subject } = fixture();
    const submittedAt = new Date('2026-12-05T06:00:00.000Z');
    source.kind = 'contract_archive';
    subject.kind = 'contract_archive';
    subject.title = '合同归档确认';
    subject.summary = '主楼装饰装修分包合同';
    subject.payerName = '云南建工总承包有限公司';
    subject.payeeName = '戊装饰工程有限公司';
    subject.amountCents = 980000n;
    subject.targetPath = '/合同管理/contract-archive-1';
    subject.handlerUserIds = ['owner'];
    subject.submittedAt = submittedAt;
    subject.status = 'approved';

    const listed = await service.list('owner');
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      businessType: 'contract_archive',
      businessTypeLabel: '合同归档确认',
      summary: '主楼装饰装修分包合同',
      targetPath: '/合同管理/contract-archive-1',
      amountCents: '980000',
      amountText: '¥9,800.00',
      payerName: '云南建工总承包有限公司',
      payeeName: '戊装饰工程有限公司',
      applicantName: '人员0',
      handlerName: '人员0',
      submittedAt: submittedAt.toISOString(),
      resultLabel: '已通过'
    });
  });

  it('真实独立审批源适配器对称提取 payerName 与 payeeName', async () => {
    const actual = jest.requireActual('./independent-approval-progress.sources') as typeof import('./independent-approval-progress.sources');
    const now = new Date('2026-12-26T08:00:00.000Z');
    const archiveSource = actual.SOURCES.find(item => item.kind === 'contract_archive')!;
    const debtCorrectionSource = actual.SOURCES.find(item => item.kind === 'company_transfer_original_debt_correction')!;
    const mockDb = {
      contractVersion: {
        findUnique: jest.fn(async () => ({
          id: 'ver-1',
          contractId: 'c-1',
          status: 'pending_archive_confirm',
          contractGovernanceVersion: 0,
          signingSubjectType: 'our_company',
          companyEntityNameSnapshot: '甲建工集团',
          createdAt: now,
          updatedAt: now
        }))
      },
      contract: {
        findUnique: jest.fn(async () => ({
          id: 'c-1',
          projectId: 'proj-1',
          code: 'HT-01',
          name: '钢结构合同',
          companyEntityName: '甲建工集团',
          counterparty: '乙钢构公司',
          ownerUserId: 'owner'
        }))
      },
      approvalInstance: { findMany: jest.fn(async () => [{ applicantUserId: 'owner' }]) },
      contractArchiveFile: { findMany: jest.fn(async () => [{ status: 'pending_confirm', uploadedByUserId: 'staff-1' }]) },
      contractV2ArchiveReview: { findMany: jest.fn(async () => []) },
      auditLog: { findMany: jest.fn(async () => []) },
      companyTransferOriginalDebtCorrection: {
        findUnique: jest.fn(async () => ({
          id: 'corr-1',
          status: 'pending',
          outgoingEventId: 'ev-1',
          requestedByUserId: 'owner',
          requestedAt: now,
          createdAt: now
        }))
      },
      companyTransferEvent: {
        findUnique: jest.fn(async () => ({ id: 'ev-1', transferId: 'tr-1' }))
      },
      companyTransfer: {
        findUnique: jest.fn(async () => ({
          id: 'tr-1',
          code: 'HZ-01',
          sourceProjectId: 'proj-1',
          frozenParties: {
            source: { name: '转出公司甲' },
            destination: { name: '转入公司乙' }
          }
        }))
      }
    };

    const archiveSubject = await archiveSource.load(mockDb as never, 'ver-1');
    expect(archiveSubject).toMatchObject({
      payerName: '甲建工集团',
      payeeName: '乙钢构公司'
    });

    const corrSubject = await debtCorrectionSource.load(mockDb as never, 'corr-1');
    expect(corrSubject).toMatchObject({
      payerName: '转出公司甲',
      payeeName: '转入公司乙'
    });
  });

  it('listForMerge 支持 statusScope=active (all_active) 与 statusScope=ended (approved/rejected_or_withdrawn)', async () => {
    const { service, subject, db } = fixture();
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'comprehensive_director' },
      { id: 'p2', key: 'project_manager' },
      { id: 'p3', key: 'super_admin' },
      { id: 'p4', key: 'finance_director' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: null },
      { userId: 'later', positionId: 'p2', projectId: 'project-1' },
      { userId: 'global-manager', positionId: 'p4', projectId: null }
    ]);
    const activeSubject = { ...subject, id: 'b-active', status: 'in_progress' as const, updatedAt: new Date('2026-12-26T10:00:00Z') };
    const approvedSubject = { ...subject, id: 'b-approved', status: 'approved' as const, currentNodeIndex: 2, updatedAt: new Date('2026-12-25T10:00:00Z') };
    const rejectedSubject = { ...subject, id: 'b-rejected', status: 'rejected' as const, updatedAt: new Date('2026-12-24T10:00:00Z') };
    const byId = new Map<string, typeof subject>([
      ['b-active', activeSubject],
      ['b-approved', approvedSubject],
      ['b-rejected', rejectedSubject]
    ]);
    source.listIds.mockResolvedValue(['b-active', 'b-approved', 'b-rejected']);
    source.load.mockImplementation(async (_db: unknown, rawId: string) => byId.get(rawId) ?? null);

    const activeRes = await service.listForMerge('global-manager', {
      allowViewer: true,
      statusScope: 'active'
    });
    expect(activeRes.items.map(i => i.businessId)).toEqual(['b-active']);
    expect(activeRes.items[0].myQueueStage).toBe('viewer');

    const endedApproved = await service.listForMerge('global-manager', {
      allowViewer: true,
      statusScope: 'ended',
      outcome: 'approved'
    });
    expect(endedApproved.items.map(i => i.businessId)).toEqual(['b-approved']);

    const endedRejected = await service.listForMerge('global-manager', {
      allowViewer: true,
      statusScope: 'ended',
      outcome: 'rejected_or_withdrawn'
    });
    expect(endedRejected.items.map(i => i.businessId)).toEqual(['b-rejected']);

    const endedAll = await service.listForMerge('global-manager', {
      allowViewer: true,
      statusScope: 'ended',
      outcome: 'all'
    });
    expect(endedAll.items.map(i => i.businessId)).toEqual(['b-approved', 'b-rejected']);
  });

  it('PR 3 收紧 viewable/all_active：对外出借严格 7 岗 D11，敏感财务严格 10 岗，并保留发起人/当前/过往/后续节点审批人访问', async () => {
    const { service, subject, db } = fixture();
    const extraUsers = [
      'owner', 'first', 'later', 'past-rev', 'stranger', 'technical',
      'chair', 'gm', 'dgm', 'fd', 'fa', 'fs', 'comp-dir',
      'comp-staff', 'contract-dir', 'pm-p1', 'pm-p2', 'eng-tech', 'mat-dir', 'budget-dir'
    ].map((uid, idx) => ({ id: uid, name: `用户${idx}`, isActive: true, phone: `139000000${String(idx).padStart(2, '0')}` }));
    db.user.findMany.mockResolvedValue(extraUsers);
    db.position.findMany.mockResolvedValue([
      { id: 'pos-chair', key: 'chairman' },
      { id: 'pos-gm', key: 'general_manager' },
      { id: 'pos-dgm', key: 'deputy_general_manager' },
      { id: 'pos-fd', key: 'finance_director' },
      { id: 'pos-fa', key: 'finance_accountant' },
      { id: 'pos-fs', key: 'finance_staff' },
      { id: 'pos-comp-dir', key: 'comprehensive_director' },
      { id: 'pos-comp-staff', key: 'comprehensive_staff' },
      { id: 'pos-contract-dir', key: 'contract_director' },
      { id: 'pos-pm', key: 'project_manager' },
      { id: 'pos-eng-tech', key: 'engineering_foreman' },
      { id: 'pos-mat-dir', key: 'material_director' },
      { id: 'pos-budget-dir', key: 'budget_director' },
      { id: 'pos-sa', key: 'super_admin' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'chair', positionId: 'pos-chair', projectId: null },
      { userId: 'gm', positionId: 'pos-gm', projectId: null },
      { userId: 'dgm', positionId: 'pos-dgm', projectId: null },
      { userId: 'fd', positionId: 'pos-fd', projectId: null },
      { userId: 'fa', positionId: 'pos-fa', projectId: null },
      { userId: 'fs', positionId: 'pos-fs', projectId: null },
      { userId: 'comp-dir', positionId: 'pos-comp-dir', projectId: null },
      { userId: 'comp-staff', positionId: 'pos-comp-staff', projectId: null },
      { userId: 'contract-dir', positionId: 'pos-contract-dir', projectId: null },
      { userId: 'pm-p1', positionId: 'pos-pm', projectId: 'project-1' },
      { userId: 'pm-p2', positionId: 'pos-pm', projectId: 'project-2' },
      { userId: 'eng-tech', positionId: 'pos-eng-tech', projectId: 'project-1' },
      { userId: 'mat-dir', positionId: 'pos-mat-dir', projectId: null },
      { userId: 'budget-dir', positionId: 'pos-budget-dir', projectId: null },
      { userId: 'technical', positionId: 'pos-sa', projectId: null },
      { userId: 'first', positionId: 'pos-fd', projectId: null }
    ]);

    // 1. Outbound Loan independent reviews: strictly 7 global D11 roles for non-participants
    for (const loanKind of ['outbound_loan_backfill', 'outbound_loan_repayment', 'loan_bilateral_offset']) {
      source.kind = loanKind;
      subject.kind = loanKind;
      subject.projectId = 'project-1';
      subject.applicantUserId = 'owner';
      subject.nodes = [{ name: '财务主管复核', roleKeys: ['finance_director'], scope: 'global', status: '处理中' }];
      subject.history = [{ actorUserId: 'past-rev', action: '退回修改', comment: null, createdAt: new Date('2026-10-01') }];

      // 7 D11 roles (excluding fd who is participant) -> viewable allowed
      for (const allowedViewer of ['chair', 'gm', 'dgm', 'fa', 'fs', 'comp-dir']) {
        const res = await service.listForMerge(allowedViewer, { viewableOnly: true });
        expect(res.items).toHaveLength(1);
        expect(res.items[0].viewerOnly).toBe(true);
      }
      // Non-7-role users (even contract_director, comprehensive_staff, same-project project_manager, super_admin) -> DENIED
      for (const deniedViewer of ['contract-dir', 'comp-staff', 'pm-p1', 'eng-tech', 'mat-dir', 'budget-dir', 'technical', 'stranger']) {
        const res = await service.listForMerge(deniedViewer, { allowViewer: true, statusScope: 'active' });
        expect(res.items).toEqual([]);
      }
      // Initiator, active reviewer, and past reviewer remain participants (viewerOnly=false)
      for (const participant of ['owner', 'first', 'past-rev']) {
        const detail = await service.detail(`independent:${loanKind}:business-1`, participant, false, true);
        expect(detail.viewerOnly).toBe(false);
      }
    }

    // 2. Sensitive financial independent reviews: strictly 10-role boundary (with project_manager scoped to project-1)
    source.kind = 'payment_execution_correction';
    subject.kind = 'payment_execution_correction';
    subject.projectId = 'project-1';
    subject.nodes = [
      { name: '财务主管确认', roleKeys: ['finance_director'], scope: 'global', status: '处理中' },
      { name: '预算复核', roleKeys: ['budget_director'], scope: 'global', status: '未开始' }
    ];
    subject.history = [];

    for (const allowedViewer of ['chair', 'gm', 'dgm', 'fa', 'fs', 'comp-dir', 'comp-staff', 'contract-dir', 'pm-p1']) {
      const res = await service.listForMerge(allowedViewer, { viewableOnly: true });
      expect(res.items).toHaveLength(1);
      expect(res.items[0].viewerOnly).toBe(true);
    }
    // Non-10-role and cross-project pm-p2 and super_admin -> DENIED
    for (const deniedViewer of ['pm-p2', 'eng-tech', 'mat-dir', 'technical', 'stranger']) {
      const res = await service.listForMerge(deniedViewer, { allowViewer: true, statusScope: 'active' });
      expect(res.items).toEqual([]);
    }
    // Active downstream node reviewer (budget-dir on node 1) remains a participant (viewerOnly=false, upcoming_me)
    const downstreamDetail = await service.detail('independent:payment_execution_correction:business-1', 'budget-dir', false, true);
    expect(downstreamDetail.viewerOnly).toBe(false);
    expect(downstreamDetail.myQueueStage).toBe('upcoming_me');
  });

  it('P1-2 & P2-3: projects projectId (or null) in DTO and returns advancing scanWatermark when listForMerge hits SCAN_LIMIT with 0 matches', async () => {
    const { service, subject } = fixture();
    // P1-2: project-scoped independent review exposes projectId
    const withProject = await service.detail(id, 'owner');
    expect(withProject.projectId).toBe('project-1');

    // Company-level independent review exposes projectId: null
    subject.projectId = null;
    const withoutProject = await service.detail(id, 'owner');
    expect(withoutProject.projectId).toBeNull();

    // P2-3: when a strictly updatedAt-ordered source hits SCAN_LIMIT=200 with 0 visible matches,
    // listForMerge emits a valid advancing scanWatermark so pagination is NOT prematurely truncated.
    const totalHidden = 200;
    const baseMs = Date.parse('2026-12-20T12:00:00.000Z');
    const allIds = [
      ...Array.from({ length: totalHidden }, (_, idx) => `hidden-${String(idx).padStart(3, '0')}`),
      'visible-201'
    ];
    const tsForId = (rawId: string) => {
      if (rawId === 'visible-201') return new Date(baseMs - (totalHidden + 1) * 60_000);
      const n = Number(rawId.slice('hidden-'.length));
      return new Date(baseMs - n * 60_000);
    };
    source.supportsUpdatedAtPushdown = true;
    source.listRecentIds = jest.fn(async (_db, take = 40, before?: { updatedAt: Date; id?: string }) => {
      const filtered = allIds.filter((rawId) => {
        if (!before) return true;
        const t = tsForId(rawId).getTime();
        const bt = before.updatedAt.getTime();
        return t < bt || (t === bt && (!before.id || rawId < before.id));
      });
      return filtered.slice(0, take);
    });
    source.load.mockImplementation(async (_db, rawId) => ({
      ...subject,
      id: rawId,
      projectId: 'project-1',
      applicantUserId: rawId === 'visible-201' ? 'owner' : 'foreign',
      status: 'approved',
      updatedAt: tsForId(rawId),
      createdAt: tsForId(rawId),
      nodes: [{ name: '综合部主管', roleKeys: ['comprehensive_director'], scope: 'global', status: '已通过' }]
    }));

    const page1 = await service.listForMerge('owner', { statusScope: 'ended', outcome: 'approved' });
    expect(page1.items).toEqual([]);
    expect(page1.hasMore).toBe(true);
    expect(page1.scanWatermark).toEqual({
      updatedAt: tsForId('hidden-199').toISOString(),
      id: 'independent:seal_test:hidden-199'
    });

    const page2 = await service.listForMerge('owner', {
      after: page1.scanWatermark!,
      statusScope: 'ended',
      outcome: 'approved'
    });
    expect(page2.items.map((item) => item.businessId)).toEqual(['visible-201']);
    expect(page2.items[0]?.projectId).toBe('project-1');
    expect(page2.scanWatermark).toBeNull();

    delete source.listRecentIds;
    delete source.supportsUpdatedAtPushdown;
  });
});
