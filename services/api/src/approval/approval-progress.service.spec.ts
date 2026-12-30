import { ForbiddenException } from '@nestjs/common';
import type { ApprovalActionLog } from '@prisma/client';
import { ApprovalProgressService } from './approval-progress.service';
import { ApprovalTransitionNotificationService } from './approval-transition-notification.service';
import type { PrismaService } from '../database/prisma.service';
import type { FrozenApprovalNode } from './approval-review-identity';
import type { ApprovalSmsService } from './approval-sms.service';

const nodes = [
  { name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], candidateUserIdsByRole: { comprehensive_director: ['first'] } },
  { name: '项目经理', mode: 'any', roleKeys: ['project_manager'], candidateUserIdsByRole: { project_manager: ['later'] } }
];

function fixture(files?: unknown) {
  const users = [
    { id: 'owner', name: '张志娟', isActive: true, phone: '13800000001' },
    { id: 'first', name: '综合主管', isActive: true, phone: '13800000002' },
    { id: 'later', name: '项目经理', isActive: true, phone: '13800000003' },
    { id: 'stranger', name: '无关人员', isActive: true, phone: '13800000004' }
  ];
  const instance = { id: 'flow', businessType: 'expense_claim', businessId: 'claim', flowType: 'expense_claim.approve', status: 'in_progress', currentNodeIndex: 0, frozenNodes: nodes as FrozenApprovalNode[], applicantUserId: 'owner', createdAt: new Date(), updatedAt: new Date() };
  const logs: ApprovalActionLog[] = [];
  const db = {
    approvalInstance: { findUnique: jest.fn(async () => instance), findMany: jest.fn(async () => [instance]) },
    approvalActionLog: { findMany: jest.fn(async () => logs), create: jest.fn(async ({ data }) => { const log = { id: data.id ?? `event-${logs.length}`, createdAt: new Date(), ...data } as ApprovalActionLog; logs.push(log); return log; }) },
    $queryRaw: jest.fn(async () => []),
    user: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => users.find(u => u.id === where.id)), findMany: jest.fn(async () => users) },
    expenseClaim: { findUnique: jest.fn(async () => ({ projectId: 'project', code: 'BX-001', applicantUserId: 'owner', handledByUserId: 'owner' })) },
    project: { findUnique: jest.fn(async () => ({ name: '测试项目', isActive: true })) },
    userPosition: { findMany: jest.fn(async () => [{ userId: 'first', positionId: 'p1', projectId: null }, { userId: 'later', positionId: 'p2', projectId: 'project' }]) },
    position: { findMany: jest.fn(async () => [{ id: 'p1', key: 'comprehensive_director' }, { id: 'p2', key: 'project_manager' }]) },
    projectMember: { findMany: jest.fn(async () => []) },
    approvalDelegation: { findMany: jest.fn(async (): Promise<Array<{fromUserId: string; toUserId: string; actionKey?: string | null; resourceType?: string | null; resourceId?: string | null}>> => []) }
  };
  let insideTransaction = false;
  const client = Object.assign(db, { $transaction: async (run: (tx: typeof db) => Promise<unknown>) => {
    insideTransaction = true;
    try { return await run(db); } finally { insideTransaction = false; }
  } });
  const receipt = {status:"accepted",message:"短信已提交发送"};
  const sms = {available:()=>true,send:jest.fn(async()=>receipt),sendDutyIntent:jest.fn(async()=>receipt)};
  const pilot = { isEnabled: jest.fn(() => true) };
  return { users, insideTransaction: () => insideTransaction, service: new ApprovalProgressService(client as unknown as PrismaService, sms as unknown as ApprovalSmsService, undefined, pilot as never, files as never), db, instance, sms, logs, pilot };
}

describe('审批中心四视图可见性', () => {
  it('管理查看人可读取非本人参与的进度，但标记仅查看且无办理权', async () => {
    const files = { canViewApprovalFlow: jest.fn(async () => true) };
    const { service } = fixture(files);
    await expect(service.detail('flow', 'stranger')).rejects.toThrow('审批流程不存在或无权查看');
    const viewed = await service.detail('flow', 'stranger', true);
    expect(viewed.viewerOnly).toBe(true);
    expect(viewed.canHandle).toBe(false);
    expect(files.canViewApprovalFlow).toHaveBeenCalledWith('expense_claim', 'claim', 'stranger');
  });

  it('流程相关人保留办理权，我方可查看列表排除本人已参与的流程', async () => {
    const files = { canViewApprovalFlow: jest.fn(async () => true) };
    const { service } = fixture(files);
    const own = await service.detail('flow', 'first');
    expect(own.viewerOnly).toBe(false);
    expect(own.canHandle).toBe(true);

    const viewable = await service.list('stranger', undefined, undefined, undefined, 'viewable');
    expect(viewable.items.map(item => item.id)).toEqual(['flow']);
    expect(viewable.items[0].viewerOnly).toBe(true);
    const participant = await service.list('first', undefined, undefined, undefined, 'viewable');
    expect(participant.items).toEqual([]);
  });

  it('并联轮按职责展示已签人与未签留空，并给出并联完成数', async () => {
    const { service, instance, logs } = fixture();
    instance.frozenNodes = [
      { name: '合同部主管', mode: 'any', roleKeys: ['contract_director'], protocolVersion: 1, executionMode: 'parallel',
        approvedRoleKeys: ['contract_director'], candidateUserIdsByRole: { contract_director: ['first'] } },
      { name: '项目经理', mode: 'any', roleKeys: ['project_manager'], protocolVersion: 1, executionMode: 'parallel',
        approvedRoleKeys: [], candidateUserIdsByRole: { project_manager: ['later'] } }
    ] as never;
    logs.push({ id: 'approve-1', approvalInstanceId: 'flow', actorUserId: 'first', action: 'approve',
      approvedRoleKey: 'contract_director', createdAt: new Date(), metadata: { approverName: '主管甲' } } as unknown as ApprovalActionLog);
    const progress = await service.detail('flow', 'first');
    expect(progress.parallelCompletion).toEqual({ completed: 1, total: 2 });
    expect(progress.nodes[0].signatures).toEqual([expect.objectContaining({ name: '主管甲', role: 'contract_director' })]);
    expect(progress.nodes[1].signatures).toEqual([]);
  });

  it('费用报销代办进度返回实际报销人 applicantName 与经办人 handlerName', async () => {
    const files = { canViewApprovalFlow: jest.fn(async () => true) };
    const { service, db } = fixture(files);
    db.expenseClaim.findUnique.mockResolvedValue({
      projectId: 'project',
      code: 'BX-20261215-006',
      applicantUserId: 'ding',
      handledByUserId: 'owner',
      applicantNameSnapshot: '丁文锦',
      handledByNameSnapshot: '路雪娟'
    } as never);
    const detail = await service.detail('flow', 'first');
    expect(detail).toMatchObject({
      applicantName: '丁文锦',
      handlerName: '路雪娟',
      applicant: { id: 'owner', name: '张志娟' }
    });
  });
});

it('标记旧合同待办按创建来源校验自审，来源无法核实时关闭办理', async () => {
  const { service, instance, db } = fixture();
  Object.assign(db, {
    contractVersion: { findUnique: jest.fn().mockResolvedValue({ contractId: 'contract', status: 'in_approval', numericProtocolVersion: 1 }) },
    contract: { findUnique: jest.fn().mockResolvedValue({ projectId: 'project', code: 'HT-LEGACY' }) }
  });
  const marker = { protocolVersion: 1, executionMode: 'parallel', legacyContractCutover: true,
    approvedRoleKeys: [], originatorUserIds: ['later'] };
  Object.assign(instance, {
    businessType: 'contract_version', businessId: 'version', flowType: 'contract.approve',
    frozenNodes: [
      { ...marker, name: '项目经理', mode: 'any', roleKeys: ['project_manager'], candidateUserIdsByRole: { project_manager: ['later'] },
        roleScopesByRole: { project_manager: 'project' } },
      { ...marker, name: '董事长/总经理', mode: 'any', roleKeys: ['chairman', 'general_manager'],
        roleScopesByRole: { chairman: 'global', general_manager: 'global' },
        candidateUserIdsByRole: { chairman: ['first'], general_manager: [] } }
    ]
  });
  db.position.findMany.mockResolvedValue([{ id: 'p1', key: 'chairman' }, { id: 'p2', key: 'project_manager' }]);
  const progress = await service.detail('flow', 'later');
  expect(progress.canHandle).toBe(true);
  expect(progress.pendingRecipients.map(actor => actor.id)).toEqual(['first', 'later']);
  Object.assign(instance.frozenNodes[1], { originatorUserIds: ['owner'] });
  const missing = await service.detail('flow', 'first');
  expect(missing.canHandle).toBe(false);
  expect(missing.pendingRecipients).toEqual([]);
  expect(missing.canRemind).toBe(false);
});

describe('统一审批进度', () => {
  it('尚未轮到的后续串联节点审批人可查看全流程并催办当前节点，纯查看人与无关人不可催办', async () => {
    const files = { canViewApprovalFlow: jest.fn(async () => true) };
    const { service, sms } = fixture(files);
    // Plan A: 活跃串联流程中的后续节点审批人 (`later`, 节点1) 可见 upcoming_me 并可催办当前节点 0 (`first`)
    const laterView = await service.detail('flow', 'later');
    expect(laterView.nodes.map(n => n.name)).toEqual(['综合部主管', '项目经理']);
    expect(laterView.pendingRecipients.map(u => u.name)).toEqual(['综合主管']);
    expect(laterView.myQueueStage).toBe('upcoming_me');
    expect(laterView.myUpcomingNodeIndex).toBe(1);
    expect(laterView.myUpcomingNodeName).toBe('项目经理');
    expect(laterView.nodesAheadCount).toBe(1);
    expect(laterView.totalNodeCount).toBe(2);
    expect(laterView.canHandle).toBe(false);
    expect(laterView.canRemind).toBe(true);
    expect(laterView.remindableRecipients.map(u => u.id)).toEqual(['first']);
    expect(JSON.stringify(laterView)).not.toContain('13800000002');

    // 纯查看人 (allowViewer=true) 仍禁止催办
    const viewerView = await service.detail('flow', 'stranger', true);
    expect(viewerView.viewerOnly).toBe(true);
    expect(viewerView.myQueueStage).toBe('viewer');
    expect(viewerView.canRemind).toBe(false);
    expect(viewerView.reminderUnavailableReason).toContain('仅申请人、业务经办人、本流程后续节点审批人或公司管理层');
    await expect(service.remind('flow', 'stranger', requestId, viewerView.reminderToken)).rejects.toThrow(ForbiddenException);

    // 后续节点审批人 later 发起催办只通知当前节点 first，并触发共享冷却（含催办人姓名）
    const reminded = await service.remind('flow', 'later', requestId, laterView.reminderToken);
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(sms.send).toHaveBeenCalledWith('13800000002', '费用审批', '综合部主管', 'BX-001');
    expect(reminded.canRemind).toBe(false);
    expect(reminded.reminderUnavailableReason).toBe('项目经理刚刚已催办，请稍后再试');

    const ownerView = await service.detail('flow', 'owner');
    expect(ownerView.myQueueStage).toBe('initiated_by_me');
    expect(ownerView.canRemind).toBe(false);
    expect(ownerView.reminderUnavailableReason).toBe('项目经理刚刚已催办，请稍后再试');
    expect(JSON.stringify(ownerView)).not.toContain('13800000002');
  });
});

describe('合同履约三职责与委托', () => {
  it('履约确认轮次可读，委托人及其被委托人同时是当前待办人，办结后待办关闭', async () => {
    const { service, db, instance, logs } = fixture();
    instance.businessType = 'contract_work_completion';
    instance.businessId = 'completion';
    instance.flowType = 'contract.work_completion.approve';
    instance.frozenNodes = [{ name: '合同部主管', mode: 'any', roleKeys: ['contract_director'], approvedRoleKeys: [],
      protocolVersion: 1, executionMode: 'parallel', candidateUserIdsByRole: { contract_director: ['first'] } }] as never;
    Object.assign(db, {
      contractWorkCompletion: { findUnique: jest.fn(async () => ({ contractVersionId: 'version' })) },
      contractVersion: { findUnique: jest.fn(async () => ({ contractId: 'contract' })) },
      contract: { findUnique: jest.fn(async () => ({ projectId: 'project', code: 'HT-09' })) }
    });
    db.position.findMany.mockResolvedValue([{ id: 'p1', key: 'comprehensive_director' }, { id: 'p2', key: 'project_manager' },
      { id: 'p3', key: 'contract_director' }]);
    db.userPosition.findMany.mockResolvedValue([{ userId: 'first', positionId: 'p1', projectId: null },
      { userId: 'first', positionId: 'p3', projectId: null }, { userId: 'later', positionId: 'p2', projectId: 'project' }]);
    db.approvalDelegation.findMany.mockResolvedValue([{ fromUserId: 'first', toUserId: 'stranger', actionKey: null,
      resourceType: null, resourceId: null }]);

    const delegate = await service.detail('flow', 'stranger');
    expect(delegate.title).toBe('履约确认审批');
    expect(delegate.businessCode).toBe('HT-09');
    expect(delegate.nodes[0].pending.map(user => user.id)).toEqual(['first', 'stranger']);
    expect(delegate.pendingRecipients.map(user => user.id)).toEqual(['first', 'stranger']);

    const direct = await service.detail('flow', 'first');
    expect(direct.pendingRecipients.map(user => user.id)).toEqual(['first', 'stranger']);

    // 被委托人代委托人办理：只记一条同意，实办人为被委托人，委托人仍可查看本轮结果。
    instance.frozenNodes = [{ ...instance.frozenNodes[0], approvedRoleKeys: ['contract_director'] }] as never;
    logs.push({ id: 'approve-by-delegate', approvalInstanceId: 'flow', actorUserId: 'stranger', action: 'approve',
      approvedRoleKey: 'contract_director', representedUserId: 'first', createdAt: new Date() } as ApprovalActionLog);
    const closed = await service.detail('flow', 'stranger');
    expect(closed.pendingRecipients).toEqual([]);
    expect(closed.nodes[0].status).toBe('已通过');
    expect(closed.nodes[0].participants[0]).toMatchObject({
      id: 'first',
      isDelegated: true,
      delegatedByUserId: 'first',
      actedByUserId: 'stranger',
      delegationNote: expect.stringContaining('受托代办')
    });
    expect(closed.nodes[0].signatures?.[0]).toMatchObject({
      id: 'approve-by-delegate',
      isDelegated: true,
      delegatedByUserId: 'first',
      delegationNote: expect.stringContaining('受托代办')
    });
    expect(closed.history.find(h => h.id === 'approve-by-delegate')).toMatchObject({
      isDelegated: true,
      delegatedByUserId: 'first',
      delegationNote: expect.stringContaining('受托代办')
    });
    expect((await service.detail('flow', 'first')).nodes[0].status).toBe('已通过');
  });

  it('presents submit/resubmit labels and delegation create/revoke audit entries in history', async () => {
    const { service, db, logs } = fixture();
    logs.push(
      { id: 'log-submit', approvalInstanceId: 'flow', actorUserId: 'owner', action: 'submit', comment: null,
        approvedRoleKey: null, representedUserId: null, signatureFileIdSnapshot: null, signatureSha256Snapshot: null,
        signatureVersionIdSnapshot: null, metadata: null, createdAt: new Date('2026-12-10T01:00:00Z') } as ApprovalActionLog,
      { id: 'log-resubmit', approvalInstanceId: 'flow', actorUserId: 'owner', action: 'resubmit', comment: '已补充材料',
        approvedRoleKey: null, representedUserId: null, signatureFileIdSnapshot: null, signatureSha256Snapshot: null,
        signatureVersionIdSnapshot: null, metadata: null, createdAt: new Date('2026-12-10T03:00:00Z') } as ApprovalActionLog
    );
    Object.assign(db, {
      auditLog: {
        findMany: jest.fn(async () => [
          { id: 'aud-del-1', actorUserId: 'first', action: 'approval.delegation.create', businessType: 'approval_delegation',
            businessId: 'del-1', metadata: { toUserId: 'stranger', resourceId: 'flow:0', dutyLabel: '综合部主管' },
            createdAt: new Date('2026-12-10T02:00:00Z') },
          { id: 'aud-del-2', actorUserId: 'first', action: 'approval.delegation.revoke', businessType: 'approval_delegation',
            businessId: 'del-1', metadata: { toUserId: 'stranger', resourceId: 'flow:0', dutyLabel: '综合部主管' },
            createdAt: new Date('2026-12-10T04:00:00Z') }
        ])
      }
    });
    const detail = await service.detail('flow', 'owner');
    expect(detail.history.map(item => item.action)).toEqual([
      '发起申请',
      '创建审批委托',
      '重新提交',
      '撤销审批委托'
    ]);
    expect(detail.history[1].comment).toContain('委托给');
    expect(detail.history[3].comment).toContain('撤销对');
  });
});

const requestId = '11111111-1111-4111-8111-111111111111';
async function sendReminder(service: ApprovalProgressService, actorId: string, key = requestId) {
  const snapshot = await service.detail('flow', actorId);
  return service.remind('flow', actorId, key, snapshot.reminderToken);
}

describe('短信催办', () => {
  it('向当前待办人发送并持久化结果，重复请求不重复发送', async () => {
    const { service, sms } = fixture();
    // 收紧催办权后由申请人 owner 发起催办，ordinary approver (`later`) 不可催办。
    await sendReminder(service, 'owner', requestId);
    const replay = await sendReminder(service, 'owner', requestId);
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(sms.send).toHaveBeenCalledWith('13800000002', '费用审批', '综合部主管', 'BX-001');
    expect(replay.reminders[0].results).toEqual([{ userId: 'first', status: 'accepted', message: '短信已提交发送' }]);
  });

  it('禁止普通待审人、历史审批人与仅只读查看人催办，放行经办人与公司级管理层', async () => {
    const files = { canViewApprovalFlow: jest.fn(async () => true) };
    const { service, db, instance, sms, logs } = fixture(files);
    db.expenseClaim.findUnique.mockResolvedValue({
      projectId: 'project', code: 'BX-002', applicantUserId: 'owner', handledByUserId: 'handler-1'
    } as never);
    // 让 first 仅有项目内普通财务角色（非全局管理层）以验证历史/当前普通审批人被拒
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'finance_director' },
      { id: 'p2', key: 'project_manager' },
      { id: 'p3', key: 'chairman' },
      { id: 'p4', key: 'general_manager' },
      { id: 'p5', key: 'comprehensive_director' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: 'project' },
      { userId: 'later', positionId: 'p2', projectId: 'project' }
    ]);
    instance.frozenNodes = [
      { name: '财务审核', mode: 'any', roleKeys: ['finance_director'], candidateUserIdsByRole: { finance_director: ['first'] } },
      { name: '项目经理', mode: 'any', roleKeys: ['project_manager'], candidateUserIdsByRole: { project_manager: ['later'] } }
    ];

    // 1. 当前待审普通人 first 禁止催办
    const firstDetail = await service.detail('flow', 'first');
    expect(firstDetail.canHandle).toBe(true);
    expect(firstDetail.canRemind).toBe(false);
    await expect(service.remind('flow', 'first', requestId, firstDetail.reminderToken)).rejects.toThrow(ForbiddenException);

    // 2. 节点推进后，历史审批人 first 与当前待审人 later 均禁止催办
    instance.currentNodeIndex = 1;
    logs.push({
      id: 'hist-1', approvalInstanceId: 'flow', actorUserId: 'first', action: 'approve',
      approvedRoleKey: 'finance_director', createdAt: new Date(), comment: null,
      signatureFileIdSnapshot: null, signatureSha256Snapshot: null, signatureVersionIdSnapshot: null,
      representedUserId: null, metadata: null
    });
    const histDetail = await service.detail('flow', 'first');
    await expect(service.remind('flow', 'first', requestId, histDetail.reminderToken)).rejects.toThrow(ForbiddenException);
    const laterDetail = await service.detail('flow', 'later');
    await expect(service.remind('flow', 'later', requestId, laterDetail.reminderToken)).rejects.toThrow(ForbiddenException);

    // 3. 仅只读查看人 stranger（allowViewer=true）禁止催办
    const viewerDetail = await service.detail('flow', 'stranger', true);
    expect(viewerDetail.viewerOnly).toBe(true);
    expect(viewerDetail.canRemind).toBe(false);
    await expect(service.remind('flow', 'stranger', requestId, viewerDetail.reminderToken)).rejects.toThrow(ForbiddenException);
    expect(sms.send).not.toHaveBeenCalled();

    // 4. 业务经办人 handledByUserId（即使非申请人）及全局 chairman / general_manager / comprehensive_director 允许催办
    db.user.findMany.mockResolvedValue([
      { id: 'owner', name: '申请人', isActive: true, phone: '13800000001' },
      { id: 'first', name: '财务', isActive: true, phone: '13800000002' },
      { id: 'later', name: '项目经理', isActive: true, phone: '13800000003' },
      { id: 'stranger', name: '只读', isActive: true, phone: '13800000004' },
      { id: 'handler-1', name: '经办人', isActive: true, phone: '13800000005' },
      { id: 'chair-1', name: '董事长', isActive: true, phone: '13800000006' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: 'project' },
      { userId: 'later', positionId: 'p2', projectId: 'project' },
      { userId: 'chair-1', positionId: 'p3', projectId: null }
    ]);
    const handlerDetail = await service.detail('flow', 'handler-1');
    expect(handlerDetail.canRemind).toBe(true);
    await expect(service.remind('flow', 'chair-1', requestId, handlerDetail.reminderToken)).resolves.toMatchObject({ id: 'flow' });
    expect(sms.send).toHaveBeenCalledTimes(1);
  });
});

it("retains historical settlement progress but retires live serial approval reminders", async () => {
  const { service, db, sms, instance } = fixture();
  Object.assign(instance, { businessType: "settlement", flowType: "settlement.approve", status: "in_progress" });
  Object.assign(db, { settlement: { findUnique: jest.fn().mockResolvedValue({ projectId: "project", code: "JS-001" }) } });

  const detail = await service.detail("flow", "owner");
  expect(detail).toMatchObject({ businessCode: "JS-001", canHandle: false, canRemind: false, pendingRecipients: [] });
  await expect(service.remind("flow", "owner", requestId, detail.reminderToken)).rejects.toMatchObject({ status: 410 });
  await expect(service.remind("flow", "stranger", requestId, detail.reminderToken)).rejects.toMatchObject({ status: 404 });
  expect(db.approvalActionLog.create).not.toHaveBeenCalled();
  expect(sms.send).not.toHaveBeenCalled();
  expect(sms.sendDutyIntent).not.toHaveBeenCalled();
});

it("费用催办富短信只发当前选定岗位，保持原键和登录后直达",async()=>{
  const {service,sms,db,insideTransaction}=fixture();
  const current={id:"claim",projectId:"project",code:"BX-001",applicantUserId:"owner",handledByUserId:"owner",
    applicantNameSnapshot:"原费用申请人",companyEntityNameSnapshot:"合成公司",claimType:"reimbursement",reason:"合成差旅费",requestedAmountCents:1245n};
  db.expenseClaim.findUnique.mockResolvedValue(current);
  Object.assign(db,{expenseClaimLine:{findMany:async()=>[{expenseCategory:"车费",amountCents:1245n}]}});
  sms.sendDutyIntent.mockImplementation(async()=>{
    expect(insideTransaction()).toBe(false);
    return {status:"accepted",message:"短信已提交发送"};
  });
  const prior=process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
  process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED="true";
  try {
    // 收紧催办权后由申请人 owner 发起催办；ordinary approver (`later`) 不可催办。
    await sendReminder(service,"owner",requestId);
    await sendReminder(service,"owner",requestId);
  } finally {
    if (prior===undefined) delete process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
    else process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED=prior;
  }
  expect(sms.send).not.toHaveBeenCalled();
  expect(sms.sendDutyIntent).toHaveBeenCalledTimes(1);
  expect(sms.sendDutyIntent).toHaveBeenCalledWith("13800000002",expect.objectContaining({
    scopeName:"测试项目",initiatorName:"原费用申请人",subject:"合成差旅费",amountText:"12.45 元",
    details:["车费 12.45 元"],targetPath:"/费用与报销/claim",
  }));
});

it.each([
  ["contract_version","合同审批","/合同管理/HT-001","25.00 元"],
  ["payment_request","付款审批","/付款管理/payment","7.50 元"],
])("%s 沿已授权审批源派发相应富摘要",async(businessType,businessLabel,targetPath,amountText)=>{
  const {service,sms,db,instance}=fixture();
  instance.businessType=businessType;
  instance.businessId=businessType==="contract_version" ? "version" : "payment";
  Object.assign(db,{
    contractVersion:{findUnique:async()=>({contractId:"contract",amountCents:2500n,amountLimitType:"capped",companyEntityNameSnapshot:"申请方"})},
    contract:{findUnique:async()=>({projectId:"project",code:"HT-001",name:"合成合同",counterparty:"合同对方"})},
    paymentRequest:{findUnique:async()=>({id:"payment",projectId:"project",code:"FK-001",contractId:"contract",contractVersionId:"version",
      settlementId:null,paymentMatter:"合成付款",requestedAmountCents:750n,paidAmountCents:100n})},
  });
  const prior=process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
  process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED="true";
  try { await sendReminder(service,"owner",requestId); }
  finally {
    if (prior===undefined) delete process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
    else process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED=prior;
  }
  expect(sms.send).not.toHaveBeenCalled();
  expect(sms.sendDutyIntent).toHaveBeenCalledWith("13800000002",expect.objectContaining({
    businessLabel,targetPath,amountText,participants:["申请方","合同对方"],scopeName:"测试项目",
  }));
});

it.each([
  {businessType:"spot_procurement_version",flowType:"spot_procurement.approve",businessId:"version",
    targetPath:"/零星采购/procurement",amountText:"待确定",participants:["采购人"]},
  {businessType:"spot_procurement_payment",flowType:"spot_procurement.payment.approve",businessId:"payment",
    targetPath:"/零星材料付款/payment",amountText:"25.01 元",participants:["供货商","合成收款方"]},
])("$businessType 从当前业务单据构造富催办并保留原键", async ({businessType,flowType,businessId,targetPath,amountText,participants}) => {
  const {service,sms,db,instance,insideTransaction}=fixture();
  Object.assign(instance,{businessType,flowType,businessId,status:"approval_pending"});
  const status="approval_pending";
  Object.assign(db,{
    contract:{findUnique:async()=>({projectId:"project",name:"合成合同",companyEntityName:"合成公司",counterparty:"合同对方"})},
    spotProcurementVersion:{findUnique:async()=>({procurementId:"procurement",status,reason:"补充材料",purchaserNameSnapshot:"采购人",estimatedTotalAmount:null})},
    spotProcurement:{findUnique:async()=>({id:"procurement",projectId:"project",currentVersionId:"version",status,code:"LX-001"})},
    spotProcurementPayment:{findUnique:async()=>({projectId:"project",status,code:"LXF-001",submittedAt:new Date(),approvalAmountCents:2501n,
      merchantNameSnapshot:"供货商",payeeNameSnapshot:"合成收款方",payeeBankAccountSnapshot:"不能写入短信"})}
  });
  sms.sendDutyIntent.mockImplementation(async()=>{
    expect(insideTransaction()).toBe(false);
    return {status:"accepted",message:"短信已提交发送"};
  });
  const prior=process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
  process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED="true";
  try {
    // 收紧催办权后由申请人 owner 发起催办；ordinary approver (`later`) 不可催办。
    await sendReminder(service,"owner",requestId);
    await sendReminder(service,"owner",requestId);
  } finally {
    if (prior===undefined) delete process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
    else process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED=prior;
  }
  expect(sms.send).not.toHaveBeenCalled();
  expect(sms.sendDutyIntent).toHaveBeenCalledTimes(1);
  expect(sms.sendDutyIntent).toHaveBeenCalledWith("13800000002",expect.objectContaining({
    targetPath,amountText,participants,scopeName:"测试项目"
  }));
  expect(JSON.stringify(sms.sendDutyIntent.mock.calls)).not.toContain("不能写入短信");
});

it("公司互转催办使用冻结双方、原审批轮和已授权单据直达", async () => {
  const {service,sms,db,instance}=fixture();
  Object.assign(instance,{businessType:"company_transfer",flowType:"company_transfer.approve",businessId:"transfer-001"});
  db.position.findMany.mockResolvedValue([{id:"p1",key:"chairman"}]);
  instance.frozenNodes=[{name:"领导终审",mode:"any",roleKeys:["chairman"],candidateUserIdsByRole:{chairman:["first"]}}];
  const findUnique=jest.fn(async()=>({status:"submitted",approvalInstanceId:"flow",applicantUserId:"owner",
    sourceProjectId:"project",destinationProjectId:null,code:"HZ-001",amountCents:1200n,
    frozenParties:{source:{name:"转出公司",bankAccount:"保密账号"},destination:{name:"转入公司"}}}));
  Object.assign(db,{companyTransfer:{findUnique}});
  const prior=process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
  process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED="true";
  try {
    await sendReminder(service,"owner",requestId);
    await sendReminder(service,"owner",requestId);
  } finally {
    if (prior===undefined) delete process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED;
    else process.env.APPROVAL_SMS_RICH_TEMPLATE_ENABLED=prior;
  }
  expect(sms.send).not.toHaveBeenCalled();
  expect(sms.sendDutyIntent).toHaveBeenCalledTimes(1);
  expect(sms.sendDutyIntent).toHaveBeenCalledWith("13800000002",expect.objectContaining({
    targetPath:"/公司互转台账?transferId=transfer-001",amountText:"12.00 元",participants:["转出公司","转入公司"],scopeName:"项目资金"
  }));
  expect(JSON.stringify(sms.sendDutyIntent.mock.calls)).not.toContain("保密账号");
});

describe('参与范围与节点变化', () => {
  it('无关人员不能查看或催办，拒绝时无短信或日志写入', async () => {
    const { service, sms, logs } = fixture();
    await expect(service.detail('flow', 'stranger')).rejects.toThrow('无权查看');
    await expect(service.remind('flow', 'stranger', requestId, '0'.repeat(64))).rejects.toThrow('无权查看');
    expect(logs).toHaveLength(0);
    expect(sms.send).not.toHaveBeenCalled();
  });
  it('已经审批的人仍能查看后续进度，审批结束后可以回看但不能催办', async () => {
    const { service, instance, logs } = fixture();
    instance.currentNodeIndex = 1;
    expect((await service.detail('flow', 'first')).pendingRecipients.map(p => p.id)).toEqual(['later']);
    instance.status = 'approved';
    logs.push({ id: 'approve-node-1', approvalInstanceId: 'flow', actorUserId: 'first', action: 'approve',
      approvedRoleKey: 'comprehensive_director', createdAt: new Date() } as ApprovalActionLog);
    logs.push({ id: 'approve-node-2', approvalInstanceId: 'flow', actorUserId: 'later', action: 'approve',
      approvedRoleKey: 'project_manager', createdAt: new Date() } as ApprovalActionLog);
    const detail = await service.detail('flow', 'first');
    expect(detail.nodes.map(n => n.status)).toEqual(['已通过', '已通过']);
    expect(detail.canRemind).toBe(false);
    await expect(sendReminder(service, 'first', requestId)).rejects.toThrow('流程已结束');
  });
  it('只发送选中的待办人，先保留请求再调用供应商，超时同键不重发', async () => {
    const { service, instance, sms, logs, insideTransaction } = fixture();
    instance.frozenNodes = [{ name: '联合会签', mode: 'all', roleKeys: ['comprehensive_director', 'project_manager'], candidateUserIdsByRole: { comprehensive_director: ['first'], project_manager: ['later'] } }];
    const detail = await service.detail('flow', 'owner');
    await expect(service.remind('flow', 'owner', requestId, detail.reminderToken, ['stranger'])).rejects.toThrow('待审批人');
    expect(logs).toEqual([]);
    let dispatch: { insideTransaction: boolean; reservation?: ApprovalActionLog } | undefined;
    sms.send.mockImplementation(async () => {
      dispatch = { insideTransaction: insideTransaction(), reservation: logs[0] };
      throw new Error('simulated timeout');
    });
    const result = await service.remind('flow', 'owner', requestId, detail.reminderToken, ['later']);
    expect(dispatch).toMatchObject({ insideTransaction: false, reservation: { id: requestId, metadata: { recipientIds: ['later'] } } });
    expect(result.reminders[0].results).toMatchObject([{ userId: 'later', status: 'unknown' }]);
    await service.remind('flow', 'owner', requestId, detail.reminderToken, ['later']);
    expect(sms.send.mock.calls).toEqual([['13800000003', '费用审批', '联合会签', 'BX-001']]);
  });
  it('会签只催未签岗位的人，不给已经签过的人发送', async () => {
    const { service, instance, sms } = fixture();
    instance.frozenNodes = [{ name: '联合会签', mode: 'all', roleKeys: ['comprehensive_director', 'project_manager'], approvedRoleKeys: ['comprehensive_director'], candidateUserIdsByRole: { comprehensive_director: ['first'], project_manager: ['later'] } }];
    await sendReminder(service, 'first', requestId);
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect(sms.send).toHaveBeenCalledWith('13800000003', '费用审批', '联合会签', 'BX-001');
  });
  it('发送失败保留失败记录，不能显示成功；不同请求也受共同冷却限制', async () => {
    const { service, sms } = fixture();
    sms.send.mockResolvedValue({ status: 'failed', message: '短信发送失败' });
    // 收紧催办权后由申请人 owner 发起催办；first 具备全局 comprehensive_director，验证不同催办人共享 5 分钟冷却。
    const result = await sendReminder(service, 'owner', requestId);
    expect(result.reminders[0].results[0].status).toBe('failed');
    await expect(sendReminder(service, 'first', '22222222-2222-4222-8222-222222222222')).rejects.toThrow('刚刚已催办');
    expect(sms.send).toHaveBeenCalledTimes(1);
  });
  it('发送结果不确定时重放请求不重发', async () => {
    const { service, sms } = fixture();
    sms.send.mockResolvedValue({ status: 'unknown', message: '发送结果待确认' });
    await sendReminder(service, 'owner', requestId);
    expect((await sendReminder(service, 'owner', requestId)).reminders[0].results[0].status).toBe('unknown');
    expect(sms.send).toHaveBeenCalledTimes(1);
  });
  it('账号停用后不再发送短信，停用账号也不能查看', async () => {
    const { service, users } = fixture();
    users.find(u => u.id === 'first')!.isActive = false;
    expect((await service.detail('flow', 'later')).pendingRecipients).toEqual([]);
    await expect(service.detail('flow', 'first')).rejects.toThrow('无权查看');
  });
  it('预约后节点推进，本次取消发送，不能催下一节点', async () => {
    const { service, db, instance, sms } = fixture();
    db.$queryRaw.mockImplementationOnce(async () => []).mockImplementationOnce(async () => { instance.currentNodeIndex = 1; return []; });
    const result = await sendReminder(service, 'owner', requestId);
    expect(result.reminders[0].results[0].status).toBe('cancelled');
    expect(sms.send).not.toHaveBeenCalled();
  });
  it('未接通短信时自动降级为站内催办并写入审计留痕、10分钟限流及留言长度校验', async () => {
    const { service, db, sms, logs } = fixture();
    const auditLogs: Array<Record<string, unknown>> = [];
    Object.assign(db, {
      auditLog: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          auditLogs.push(data);
          return { id: `audit-${auditLogs.length}`, ...data };
        }),
        findMany: jest.fn(async () => [])
      }
    });
    sms.available = () => false;

    const detail = await service.detail('flow', 'owner');
    expect(detail).toMatchObject({
      canRemind: true,
      canInAppRemind: true,
      remindChannel: 'in_app',
      reminderUnavailableReason: null,
      smsReminderUnavailableReason: '短信服务尚未启用'
    });

    // 超过 100 字留言拦 400
    await expect(
      service.remind('flow', 'owner', requestId, detail.reminderToken, undefined, '催'.repeat(101))
    ).rejects.toThrow('催办留言不能超过100个字');

    const sent = await service.remind('flow', 'owner', requestId, detail.reminderToken, undefined, '请优先处理');
    expect(sent).toMatchObject({
      channel: 'in_app',
      remindedCount: 1,
      message: '已发送站内催办提醒'
    });
    expect(sms.send).not.toHaveBeenCalled();
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      actorUserId: 'owner',
      action: 'approval.remind.in_app',
      metadata: expect.objectContaining({
        channel: 'in_app',
        remindedCount: 1,
        note: '请优先处理'
      })
    });
    expect(sent.history.some(item => item.action === '发送站内催办' && item.comment === '请优先处理')).toBe(true);
    expect(sent.reminders[0]).toMatchObject({ channel: 'in_app', note: '请优先处理', pending: false });

    // 同 requestId 幂等重放不重复写审计
    const replay = await service.remind('flow', 'owner', requestId, detail.reminderToken, undefined, '请优先处理');
    expect(replay).toMatchObject({ channel: 'in_app', remindedCount: 1, message: '已发送站内催办提醒' });
    expect(auditLogs).toHaveLength(1);

    // 10 分钟内重复催办同一节点拦截
    const secondId = '22222222-2222-4222-8222-222222222222';
    expect(await service.detail('flow', 'owner')).toMatchObject({ canInAppRemind: false });
    await expect(sendReminder(service, 'owner', secondId)).rejects.toThrow('刚刚已催办');
    expect(logs.filter(l => l.action === 'remind' && (l.metadata as Record<string, unknown>)?.kind === 'in_app_request')).toHaveLength(1);
  });
});

it('费用流程不支持全局委托时，不向没有审批权的受托人泄露或发送', async () => {
  const { service, db } = fixture();
  db.approvalDelegation.findMany.mockResolvedValue([{ fromUserId: 'first', toUserId: 'stranger' }]);
  await expect(service.detail('flow', 'stranger')).rejects.toThrow('无权查看');
  expect((await service.detail('flow', 'later')).pendingRecipients.map(p => p.id)).toEqual(['first']);
});

it.each(['contract_version', 'settlement', 'payment_request', 'expense_claim', 'spot_procurement_version', 'spot_procurement_payment'])('%s 使用同一参与人查看与催办规则', async businessType => {
  const { service, db, instance } = fixture();
  instance.businessType = businessType;
  const business = { findUnique: jest.fn(async () => ({ projectId: 'project', code: 'LOCAL-001' })) };
  Object.assign(db, {
    contractVersion: { findUnique: jest.fn(async () => ({ contractId: 'contract' })) }, contract: business,
    settlement: business, paymentRequest: business, projectExpenseRequest: business,
    spotProcurementVersion: { findUnique: jest.fn(async () => ({ procurementId: 'procurement' })) }, spotProcurement: business, spotProcurementPayment: business,
    projectFinancingQuota: business, projectSettlementExceptionQuota: business
  });
  const result = await service.detail('flow', 'later');
  expect(result.nodes).toHaveLength(2);
  // Plan A: 串联后续节点审批人 later（节点1）在当前为节点0时具备催办当前节点能力且 myQueueStage = upcoming_me
  expect(result.myQueueStage).toBe('upcoming_me');
  expect(result.myUpcomingNodeIndex).toBe(1);
  expect(result.nodesAheadCount).toBe(1);
  expect(result.canRemind).toBe(true);
  expect((await service.detail('flow', 'owner')).canRemind).toBe(true);
  await expect(service.detail('flow', 'stranger')).rejects.toThrow('无权查看');
});

describe('催办遵守各业务自审限制', () => {
  it('付款申请人具备当前直接审批岗位时按现行自审规则接收催办', async () => {
    const { service, db, instance } = fixture();
    instance.businessType = 'payment_request';
    instance.applicantUserId = 'first';
    Object.assign(db, { paymentRequest: { findUnique: async () => ({ projectId: 'project', code: 'FK-001' }) } });
    expect((await service.detail('flow', 'first')).pendingRecipients.map(p => p.id)).toEqual(['first']);
  });
  it('费用保留原直接自审规则，但不能通过转交自审', async () => {
    const { service, instance } = fixture();
    instance.applicantUserId = 'first';
    expect((await service.detail('flow', 'first')).pendingRecipients.map(p => p.id)).toEqual(['first']);
    instance.frozenNodes = [{ name: '项目经理', mode: 'any', roleKeys: ['project_manager'], candidateUserIdsByRole: { project_manager: ['later'] }, assignments: [{ fromUserId: 'later', toUserId: 'first', fromRoleKey: 'project_manager' }] }];
    expect((await service.detail('flow', 'first')).pendingRecipients.map(p => p.id)).not.toContain('first');
  });
});

describe('委托与历史处理人员的可见性边界', () => {
  it.each(['contract_version', 'settlement', 'payment_request'])('%s 冻结节点的有效全局受托人能查看并收到当前节点催办', async businessType => {
    const { service, db, instance, sms } = fixture();
    instance.businessType = businessType;
    instance.frozenNodes = [{ ...nodes[0], roleScopesByRole: { comprehensive_director: 'global' } }];
    const business = { findUnique: async () => ({ projectId: 'project', code: 'LOCAL-001' }) };
    Object.assign(db, { contractVersion: { findUnique: async () => ({ contractId: 'contract' }) }, contract: business, settlement: business, paymentRequest: business });
    db.approvalDelegation.findMany.mockResolvedValue([{ fromUserId: 'first', toUserId: 'stranger' }]);
    const delegateView = await service.detail('flow', 'stranger');
    expect(delegateView.pendingRecipients.map(p => p.id)).toEqual(['first', 'stranger']);
    // 受托人 stranger 仅具备代办权但无催办权；由申请人 owner 发起催办并向受托人发送短信。
    await expect(service.remind('flow', 'stranger', requestId, delegateView.reminderToken)).rejects.toThrow(ForbiddenException);
    await sendReminder(service, 'owner', requestId);
    expect(sms.send).toHaveBeenCalledTimes(2);
    expect(sms.send).toHaveBeenCalledWith('13800000004', expect.any(String), '综合部主管', 'LOCAL-001');
  });

  it('委托人的岗位作用域不匹配冻结节点时，受托人不能查看或收到催办', async () => {
    const { service, db, instance } = fixture();
    instance.businessType = 'payment_request';
    instance.frozenNodes = [{ ...nodes[0], roleScopesByRole: { comprehensive_director: 'project' } }];
    Object.assign(db, { paymentRequest: { findUnique: async () => ({ projectId: 'project', code: 'FK-1' }) } });
    db.approvalDelegation.findMany.mockResolvedValue([{ fromUserId: 'first', toUserId: 'stranger' }]);
    await expect(service.detail('flow', 'stranger')).rejects.toThrow('无权查看');
    expect((await service.detail('flow', 'owner')).pendingRecipients).toEqual([]);
  });

  it('无关岗位人员的委托不能借同岗位名称进入冻结人员名单', async () => {
    const { service, db, instance } = fixture();
    instance.businessType = 'payment_request';
    Object.assign(db, { paymentRequest: { findUnique: async () => ({ projectId: 'project', code: 'FK-1' }) } });
    db.userPosition.findMany.mockResolvedValue([{ userId: 'first', positionId: 'p1', projectId: null }, { userId: 'owner', positionId: 'p1', projectId: null }, { userId: 'later', positionId: 'p2', projectId: 'project' }]);
    db.approvalDelegation.findMany.mockResolvedValue([{ fromUserId: 'owner', toUserId: 'stranger' }]);
    await expect(service.detail('flow', 'stranger')).rejects.toThrow('无权查看');
    expect((await service.detail('flow', 'owner')).pendingRecipients.map(p => p.id)).toEqual(['first']);
  });

  it.each([['reject_previous', '退回上一节点'], ['return_to_applicant', '退回申请人']])('实际执行 %s 的历史处理人在岗位变动后仍可查看完整记录', async (action, label) => {
    const { service, logs } = fixture();
    logs.push({ id: 'historical', approvalInstanceId: 'flow', actorUserId: 'stranger', action, comment: '需补充依据', metadata: null, createdAt: new Date() } as ApprovalActionLog);
    const result = await service.detail('flow', 'stranger');
    expect(result.history[0]).toEqual(expect.objectContaining({ action: label, comment: '需补充依据' }));
    expect(result.pendingRecipients.map(p => p.id)).toEqual(['first']);
  });

  it('不把冻结名单外的伪造转交来源当作查看或催办授权', async () => {
    const { service, instance } = fixture();
    instance.frozenNodes = [{ ...nodes[0], assignments: [{ kind: 'transfer', fromUserId: 'owner', toUserId: 'stranger', fromRoleKey: 'comprehensive_director' }] }];
    await expect(service.detail('flow', 'stranger')).rejects.toThrow('无权查看');
    const result = await service.detail('flow', 'owner');
    expect(result.nodes[0].participants.map(p => p.id)).toEqual(['first']);
    expect(result.pendingRecipients.map(p => p.id)).toEqual(['first']);
  });

  it('有效冻结转交的双方保持可见，不要求受转人占有原岗位', async () => {
    const { service, instance } = fixture();
    instance.frozenNodes = [{ ...nodes[0], assignments: [{ kind: 'transfer', fromUserId: 'first', toUserId: 'stranger', fromRoleKey: 'comprehensive_director' }] }];
    const result = await service.detail('flow', 'stranger');
    expect(result.nodes[0].participants.map(p => p.id)).toEqual(['first', 'stranger']);
    expect(result.pendingRecipients.map(p => p.id)).toEqual(['first', 'stranger']);
  });
});


describe('催办确认坐标与请求重放', () => {
  it('确认页面后节点推进时不向未经确认的新节点发送', async () => {
    const { service, instance, sms, logs } = fixture();
    const snapshot = await service.detail('flow', 'owner');
    instance.currentNodeIndex = 1;
    await expect(service.remind('flow', 'owner', requestId, snapshot.reminderToken)).rejects.toThrow('审批进度或待审批人已变化');
    expect(sms.send).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });
  it('同一节点的接收人发生变化时要求重新确认', async () => {
    const { service, instance, sms, logs } = fixture();
    const snapshot = await service.detail('flow', 'owner');
    instance.frozenNodes = [{ ...nodes[0], assignments: [{ kind: 'transfer', fromUserId: 'first', toUserId: 'stranger', fromRoleKey: 'comprehensive_director' }] }];
    await expect(service.remind('flow', 'owner', requestId, snapshot.reminderToken)).rejects.toThrow('审批进度或待审批人已变化');
    expect(sms.send).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });
  it('实例更新即使节点与人员未变也使旧确认失效', async () => {
    const { service, instance, sms, logs } = fixture();
    const snapshot = await service.detail('flow', 'owner');
    instance.updatedAt = new Date(instance.updatedAt.getTime() + 1);
    await expect(service.remind('flow', 'owner', requestId, snapshot.reminderToken)).rejects.toThrow('审批进度或待审批人已变化');
    expect(sms.send).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });
  it('已持久化的同键请求即使确认坐标过期仍只回读不重发', async () => {
    const { service, instance, sms } = fixture();
    const snapshot = await service.detail('flow', 'owner');
    await service.remind('flow', 'owner', requestId, snapshot.reminderToken);
    instance.currentNodeIndex = 1;
    const replay = await service.remind('flow', 'owner', requestId, snapshot.reminderToken);
    expect(replay.pendingRecipients.map(p => p.id)).toEqual(['later']);
    expect(sms.send).toHaveBeenCalledTimes(1);
  });
});

it('历史有效转审接收人在后续被替换且未执行审批时仍可回看流程', async () => {
  const { service, logs } = fixture();
  logs.push({ id: 'historical-transfer', approvalInstanceId: 'flow', actorUserId: 'first', representedUserId: 'first', action: 'transfer', comment: null, approvedRoleKey: 'comprehensive_director', signatureFileIdSnapshot: null, signatureSha256Snapshot: null, signatureVersionIdSnapshot: null, metadata: { kind: 'transfer', fromUserId: 'first', toUserId: 'stranger', fromRoleKey: 'comprehensive_director' }, createdAt: new Date() } as ApprovalActionLog);
  const result = await service.detail('flow', 'stranger');
  expect(result.history[0].action).toBe('转审');
  expect(result.pendingRecipients.map(p => p.id)).toEqual(['first']);
});


describe('零采试点关闭后的催办边界', () => {
  it.each(['spot_procurement_version', 'spot_procurement_payment'])('%s 项目未启用时仍可回看，但禁止发短信及写催办记录', async businessType => {
    const { service, db, instance, sms, logs, pilot } = fixture();
    instance.businessType = businessType;
    const business = { findUnique: async () => ({ projectId: 'project', code: 'LOCAL-001' }) };
    Object.assign(db, {
      spotProcurementVersion: { findUnique: async () => ({ procurementId: 'procurement' }) },
      spotProcurement: business, spotProcurementPayment: business
    });
    const enabled = await service.detail('flow', 'owner');
    expect(enabled.pendingRecipients.map(person => person.id)).toEqual(['first']);
    pilot.isEnabled.mockReturnValue(false);
    const disabled = await service.detail('flow', 'owner');
    expect(disabled.nodes).toHaveLength(2);
    expect(disabled.pendingRecipients).toEqual([]);
    expect(disabled.canRemind).toBe(false);
    expect(disabled.reminderUnavailableReason).toContain('尚未启用');
    expect(pilot.isEnabled).toHaveBeenCalledWith('project');
    await expect(service.remind('flow', 'owner', requestId, enabled.reminderToken)).rejects.toThrow('审批进度或待审批人已变化');
    await expect(service.remind('flow', 'owner', requestId, disabled.reminderToken)).rejects.toThrow('尚未启用');
    expect(logs).toEqual([]);
    expect(sms.send).not.toHaveBeenCalled();
  });
});

describe('latest-main approval identity compatibility',()=>{
  it('general procurement permits direct-role applicant review but ignores unsupported assignment metadata',async()=>{
    const f=fixture();f.instance.businessType='general_procurement';f.instance.applicantUserId='first';
    Object.assign(f.db,{generalProcurement:{findUnique:jest.fn(async()=>({projectId:'project',code:'CG-001',status:'approval_pending',approvalInstanceId:'flow'}))}});
    f.instance.frozenNodes=[{...nodes[0],assignments:[{fromUserId:'first',toUserId:'stranger',fromRoleKey:'comprehensive_director'}]}];
    expect((await f.service.detail('flow','first')).pendingRecipients.map(p=>p.id)).toEqual(['first']);
    await expect(f.service.detail('flow','stranger')).rejects.toThrow('无权查看');
  });
  it('company transfer uses global roles and excludes the applicant even when frozen as a candidate',async()=>{
    const f=fixture();f.instance.businessType='company_transfer';f.instance.applicantUserId='first';
    Object.assign(f.db,{companyTransfer:{findUnique:jest.fn(async()=>({code:'HZ-001',status:'submitted',approvalInstanceId:'flow'}))}});
    f.db.position.findMany.mockResolvedValue([{id:'p1',key:'chairman'},{id:'p2',key:'general_manager'}]);
    f.instance.frozenNodes=[{name:'决策审批',mode:'any',roleKeys:['chairman','general_manager'],candidateUserIdsByRole:{chairman:['first'],general_manager:['later']},roleScopesByRole:{chairman:'global',general_manager:'global'}} as FrozenApprovalNode];
    expect((await f.service.detail('flow','first')).pendingRecipients).toEqual([]);
  });
});

describe('formal evidence projects to its authoritative independent source',()=>{
  it('maps completed receipt evidence to the actual receipt and delegates participant authorization',async()=>{
    const f=fixture();f.instance.flowType='formal_approval_evidence';f.instance.businessType='spot_procurement_receipt';f.instance.businessId='review-id';
    Object.assign(f.db,{spotProcurementReceiptReview:{findUnique:jest.fn(async()=>({receiptId:'receipt-id'}))}});
    const independent={supports:jest.fn(()=>true),detail:jest.fn(async()=>({id:'independent:receipt_review:receipt-id'})),remind:jest.fn()};
    const service=new ApprovalProgressService(f.db as unknown as PrismaService,f.sms as unknown as ApprovalSmsService,independent as never);
    expect(await service.detail('flow','later')).toEqual({id:'independent:receipt_review:receipt-id'});
    expect(independent.detail).toHaveBeenCalledWith('independent:receipt_review:receipt-id','later');
    await service.remind('independent:receipt_review:receipt-id','owner',requestId,'tok',['later'],'请优先复核');
    expect(independent.remind).toHaveBeenCalledWith('independent:receipt_review:receipt-id','owner',requestId,'tok',['later'],'请优先复核');
  });
  it('excludes formal evidence from regular lists to prevent duplicate flows',async()=>{
    const f=fixture();f.db.approvalInstance.findMany.mockResolvedValue([]);
    await f.service.list('owner');
    expect(f.db.approvalInstance.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{flowType:{not:'formal_approval_evidence'}}}));
  });
});

describe('spot procurement effective role scope',()=>{
  it.each(['spot_procurement_version','spot_procurement_payment'])('%s does not inherit an invalid global project-manager role',async businessType=>{
    const f=fixture();f.instance.businessType=businessType;
    Object.assign(f.db,{spotProcurementVersion:{findUnique:jest.fn(async()=>({procurementId:'procurement'}))},spotProcurement:{findUnique:jest.fn(async()=>({projectId:'project',code:'LC-001'}))},spotProcurementPayment:{findUnique:jest.fn(async()=>({projectId:'project',code:'LCFK-001'}))}});
    f.db.position.findMany.mockResolvedValue([{id:'p1',key:'project_manager'},{id:'p2',key:'project_manager'}]);
    f.instance.frozenNodes=[{name:'项目经理',mode:'any',roleKeys:['project_manager']}];
    const progress=await f.service.detail('flow','owner');
    expect(progress.pendingRecipients.map(p=>p.id)).toEqual(['later']);
    await expect(f.service.detail('flow','first')).rejects.toThrow('无权查看');
  });
});


it('300秒（5分钟）由待办职责共享，其他并联职责可独立催办', async () => {
  const { service, instance, logs, sms } = fixture();
  instance.frozenNodes = [
    { name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], protocolVersion: 1, executionMode: 'parallel' },
    { name: '项目经理', mode: 'any', roleKeys: ['project_manager'], protocolVersion: 1, executionMode: 'parallel' }
  ];
  const first = await service.detail('flow', 'owner');
  const receipt = await service.remind('flow', 'owner', requestId, first.reminderToken, ['first']);
  expect(receipt.remindableRecipients.map(user => user.id)).toEqual(['later']);
  expect(Date.parse(receipt.nextRemindAt!) - logs[0].createdAt.getTime()).toBe(300_000);
  const otherKey = '22222222-2222-4222-8222-222222222222';
  // 收紧催办权后由全局管理层 first 验证跨催办人冷却共享与独立职责催办；普通审批人 later 不可催办。
  await expect(service.remind('flow', 'later', otherKey, receipt.reminderToken, ['later'])).rejects.toThrow(ForbiddenException);
  await expect(service.remind('flow', 'first', otherKey, receipt.reminderToken, ['first'])).rejects.toThrow('刚刚已催办');
  await service.remind('flow', 'first', otherKey, receipt.reminderToken, ['later']);
  expect(sms.send.mock.calls).toEqual([
    ['13800000002', '费用审批', '综合部主管', 'BX-001'],
    ['13800000003', '费用审批', '项目经理', 'BX-001']
  ]);
});

it('纯报销按每组职责催办，已失去的兼岗职责不再出现在待办人中', async () => {
  const { service, instance, db, sms } = fixture();
  db.expenseClaim.findUnique.mockResolvedValue({
    projectId: 'project', code: 'BX-001', applicantUserId: 'owner', handledByUserId: 'owner',
    claimType: 'reimbursement', generalProcurementId: null, actualPurchaseBatchId: null, status: 'approval_pending', approvalInstanceId: 'flow'
  } as never);
  instance.frozenNodes = [
    { name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], protocolVersion: 1, executionMode: 'parallel',
      candidateUserIdsByRole: { comprehensive_director: ['first'] } },
    { name: '项目经理', mode: 'any', roleKeys: ['project_manager'], protocolVersion: 1, executionMode: 'parallel',
      roleScopesByRole: { project_manager: 'project' }, candidateUserIdsByRole: { project_manager: ['first', 'later'] } }
  ];
  const commonAssignments = [{ userId: 'first', positionId: 'p1', projectId: null }, { userId: 'later', positionId: 'p2', projectId: 'project' }];
  db.userPosition.findMany.mockResolvedValue([...commonAssignments, { userId: 'first', positionId: 'p2', projectId: 'project' }]);
  const before = await service.detail('flow', 'owner');
  expect(before.nodes.map(node => node.pending.map(user => user.id))).toEqual([['first'], ['first', 'later']]);
  db.userPosition.findMany.mockResolvedValue([...commonAssignments, { userId: 'first', positionId: 'p2', projectId: null }]);
  const progress = await service.detail('flow', 'owner');
  expect(progress.pendingRecipients).toEqual(before.pendingRecipients);
  expect(progress.nodes.map(node => node.pending.map(user => user.id))).toEqual([['first'], ['later']]);
  await expect(service.remind('flow', 'owner', requestId, before.reminderToken, ['first'])).rejects.toThrow('待审批人已变化');
  expect(sms.send).not.toHaveBeenCalled();
  await service.remind('flow', 'owner', requestId, progress.reminderToken, ['first']);
  expect(sms.send.mock.calls).toEqual([['13800000002', '费用审批', '综合部主管', 'BX-001']]);
});

it('并联报销缺岗补齐后才给新职责人办理权，轮次失效后关闭办理及催办', async () => {
  const { service, instance, db } = fixture();
  const claim = {
    projectId: 'project', code: 'BX-001', applicantUserId: 'owner', handledByUserId: 'owner',
    claimType: 'reimbursement', generalProcurementId: null, actualPurchaseBatchId: null,
    status: 'approval_pending', approvalInstanceId: 'flow'
  };
  db.expenseClaim.findUnique.mockResolvedValue(claim as never);
  instance.frozenNodes = [
    { name: '项目经理', mode: 'any', roleKeys: ['project_manager'], protocolVersion: 1, executionMode: 'parallel',
      candidatePolicy: 'current_role_scope', roleScopesByRole: { project_manager: 'project' }, candidateUserIdsByRole: { project_manager: [] } } as FrozenApprovalNode
  ];
  db.userPosition.findMany.mockResolvedValue([]);
  expect((await service.detail('flow', 'owner')).nodes[0]).toMatchObject({ status: '待配置', pending: [] });
  await expect(service.detail('flow', 'later')).rejects.toThrow('无权查看');

  db.userPosition.findMany.mockResolvedValue([{ userId: 'later', positionId: 'p2', projectId: 'project' }]);
  const active = await service.detail('flow', 'later');
  expect(active.canHandle).toBe(true);
  expect(active.nodes[0].pending.map(user => user.id)).toEqual(['later']);
  claim.approvalInstanceId = 'new-round';
  expect(await service.detail('flow', 'owner')).toMatchObject({ canHandle: false, canRemind: false, pendingRecipients: [] });
  await expect(service.detail('flow', 'later')).rejects.toThrow('无权查看');
});

it('并联轮所有职责同时展示待办，缺岗补齐后只唤醒未办职责', async () => {
  const { service, instance } = fixture();
  instance.frozenNodes = [
    { name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], protocolVersion: 1, executionMode: 'parallel' },
    { name: '项目经理', mode: 'any', roleKeys: ['project_manager'], protocolVersion: 1, executionMode: 'parallel' }
  ] as FrozenApprovalNode[];
  const progress = await service.detail('flow', 'owner');
  expect(progress.pendingRecipients.map(user => user.id)).toEqual(['first', 'later']);
  expect(progress.nodes.map(node => node.status)).toEqual(['处理中', '处理中']);
});


it('已办职责保留当时办理人，调岗只改变未办职责', async () => {
  const { service, instance, db, logs, users } = fixture();
  users[1].name = '后来修改的姓名';
  instance.frozenNodes = [
    { name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], approvedRoleKeys: ['comprehensive_director'], protocolVersion: 1, executionMode: 'parallel' },
    { name: '项目经理', mode: 'any', roleKeys: ['project_manager'], protocolVersion: 1, executionMode: 'parallel' }
  ] as FrozenApprovalNode[];
  logs.push({id: 'approved-first', approvalInstanceId: 'flow', actorUserId: 'first', action: 'approve', approvedRoleKey: 'comprehensive_director', createdAt: new Date(), comment: null, signatureFileIdSnapshot: 'sig', signatureSha256Snapshot: 'a'.repeat(64), signatureVersionIdSnapshot: 'sigv', representedUserId: 'first', metadata: { approverName: '综合主管' }});
  db.userPosition.findMany.mockResolvedValue([{ userId: 'stranger', positionId: 'p1', projectId: null }, { userId: 'later', positionId: 'p2', projectId: 'project' }]);
  const progress = await service.detail('flow', 'owner');
  expect(progress.nodes[0].participants).toEqual([{id: 'first', name: '综合主管'}]);
  expect(progress.pendingRecipients.map(user => user.id)).toEqual(['later']);
});

it('列表与催办扫描一次加载用户和岗位目录，避免逐条重复全表查询', async () => {
  const { service, instance, db } = fixture();
  const instances = [
    { ...instance, id: 'flow-1', businessId: 'p1' },
    { ...instance, id: 'flow-2', businessId: 'p2' },
    { ...instance, id: 'flow-3', businessId: 'p3' }
  ];
  db.approvalInstance.findMany.mockResolvedValue(instances);

  const page = await service.list('owner');
  expect(page.items.map(item => item.id)).toEqual(['flow-1', 'flow-2', 'flow-3']);
  expect(db.user.findMany).toHaveBeenCalledTimes(1);
  expect(db.position.findMany).toHaveBeenCalledTimes(1);
  expect(db.project.findUnique).toHaveBeenCalledTimes(1);
  expect(db.approvalInstance.findUnique).not.toHaveBeenCalled();

  db.user.findMany.mockClear();
  db.position.findMany.mockClear();
  db.project.findUnique.mockClear();

  const overdue = await service.listActiveOverdueCandidates(
    db as never,
    0,
    new Date(Date.now() + 60_000)
  );
  expect(overdue).toHaveLength(3);
  expect(db.user.findMany).toHaveBeenCalledTimes(1);
  expect(db.position.findMany).toHaveBeenCalledTimes(1);
  expect(db.project.findUnique).toHaveBeenCalledTimes(1);
});

it('超期候选 dutyKey 初审保持原口径，发生 return_to_previous / reject_previous 后追加 :rN 避免与旧纪元冲突', async () => {
  const { service, db, logs } = fixture();
  const baseTime = new Date('2026-12-01T00:00:00.000Z');
  const now = new Date('2026-12-03T00:00:00.000Z');
  logs.push({
    id: 'log-submit',
    approvalInstanceId: 'flow',
    actorUserId: 'owner',
    action: 'submit',
    approvedRoleKey: null,
    createdAt: baseTime,
    comment: null,
    signatureFileIdSnapshot: null,
    signatureSha256Snapshot: null,
    signatureVersionIdSnapshot: null,
    representedUserId: null,
    metadata: {}
  } as unknown as ApprovalActionLog);

  const epoch0 = await service.listActiveOverdueCandidates(db as never, 0, now);
  expect(epoch0).toHaveLength(1);
  expect(epoch0[0].dutyKey).toBe('approval:flow:node:0');
  expect(epoch0[0].enteredAt).toEqual(baseTime);

  const returnTime1 = new Date('2026-12-01T12:00:00.000Z');
  logs.push({
    id: 'log-return-1',
    approvalInstanceId: 'flow',
    actorUserId: 'later',
    action: 'return_to_previous',
    approvedRoleKey: 'project_manager',
    createdAt: returnTime1,
    comment: '请补齐说明',
    signatureFileIdSnapshot: null,
    signatureSha256Snapshot: null,
    signatureVersionIdSnapshot: null,
    representedUserId: 'later',
    metadata: {}
  } as unknown as ApprovalActionLog);

  const epoch1 = await service.listActiveOverdueCandidates(db as never, 0, now);
  expect(epoch1).toHaveLength(1);
  expect(epoch1[0].dutyKey).toBe('approval:flow:node:0:r1');
  expect(epoch1[0].enteredAt).toEqual(returnTime1);

  const returnTime2 = new Date('2026-12-02T00:00:00.000Z');
  logs.push({
    id: 'log-return-2',
    approvalInstanceId: 'flow',
    actorUserId: 'later',
    action: 'reject_previous',
    approvedRoleKey: 'project_manager',
    createdAt: returnTime2,
    comment: '再次退回',
    signatureFileIdSnapshot: null,
    signatureSha256Snapshot: null,
    signatureVersionIdSnapshot: null,
    representedUserId: 'later',
    metadata: {}
  } as unknown as ApprovalActionLog);

  const epoch2 = await service.listActiveOverdueCandidates(db as never, 0, now);
  expect(epoch2).toHaveLength(1);
  expect(epoch2[0].dutyKey).toBe('approval:flow:node:0:r2');
  expect(epoch2[0].enteredAt).toEqual(returnTime2);
});

describe('驳回/退回节点与未审批候选人展示口径', () => {
  it('并联费用退回后，驳回节点标为已驳回并带操作人与驳回意见，已通过保留时间，未审批保留原候选人', async () => {
    const { service, instance, db, logs, users } = fixture();
    users.push(
      { id: 'finance', name: '桂丽', phone: '13800000010', isActive: true },
      { id: 'chairman', name: '杨济旭', phone: '13800000011', isActive: true }
    );
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'comprehensive_director' },
      { id: 'p2', key: 'project_manager' },
      { id: 'p3', key: 'finance_director' },
      { id: 'p4', key: 'chairman' }
    ]);
    db.expenseClaim.findUnique.mockResolvedValue({
      projectId: 'project', code: 'BX-20261208-002', applicantUserId: 'owner', handledByUserId: 'owner',
      claimType: 'reimbursement', generalProcurementId: null, actualPurchaseBatchId: null,
      status: 'draft', approvalInstanceId: null
    } as never);
    instance.status = 'returned';
    instance.currentNodeIndex = 2;
    instance.frozenNodes = [
      {
        name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], protocolVersion: 1,
        executionMode: 'parallel', candidatePolicy: 'current_role_scope',
        approvedRoleKeys: ['comprehensive_director'], candidateUserIds: ['first']
      },
      {
        name: '项目经理', mode: 'any', roleKeys: ['project_manager'], protocolVersion: 1,
        executionMode: 'parallel', candidatePolicy: 'current_role_scope',
        approvedRoleKeys: ['project_manager'], candidateUserIds: ['later']
      },
      {
        name: '财务主管', mode: 'any', roleKeys: ['finance_director'], protocolVersion: 1,
        executionMode: 'parallel', candidatePolicy: 'current_role_scope',
        candidateUserIds: ['finance']
      },
      {
        name: '董事长/总经理', mode: 'any', roleKeys: ['chairman', 'general_manager'], protocolVersion: 1,
        executionMode: 'parallel', candidatePolicy: 'current_role_scope',
        candidateUserIds: ['chairman']
      }
    ] as unknown as FrozenApprovalNode[];
    logs.push(
      {
        id: 'log-1', approvalInstanceId: 'flow', actorUserId: 'first', action: 'approve',
        approvedRoleKey: 'comprehensive_director', createdAt: new Date('2026-12-08T06:25:36.000Z'),
        comment: null, signatureFileIdSnapshot: 'sig-1', signatureSha256Snapshot: 'a'.repeat(64),
        signatureVersionIdSnapshot: 'sv-1', representedUserId: 'first', metadata: { approverName: '杨颖' }
      },
      {
        id: 'log-2', approvalInstanceId: 'flow', actorUserId: 'later', action: 'approve',
        approvedRoleKey: 'project_manager', createdAt: new Date('2026-12-08T06:43:55.000Z'),
        comment: null, signatureFileIdSnapshot: 'sig-2', signatureSha256Snapshot: 'b'.repeat(64),
        signatureVersionIdSnapshot: 'sv-2', representedUserId: 'later', metadata: { approverName: '马利江' }
      },
      {
        id: 'log-3', approvalInstanceId: 'flow', actorUserId: 'finance', action: 'return_to_applicant',
        approvedRoleKey: 'finance_director', createdAt: new Date('2026-12-08T07:56:21.000Z'),
        comment: '发票和报销金额不匹配，重新填，', signatureFileIdSnapshot: null, signatureSha256Snapshot: null,
        signatureVersionIdSnapshot: null, representedUserId: 'finance', metadata: null
      }
    );

    const progress = await service.detail('flow', 'owner');
    expect(progress.rejection).toEqual({
      nodeName: '财务主管',
      actor: { id: 'finance', name: '桂丽' },
      action: 'return_to_applicant',
      comment: '发票和报销金额不匹配，重新填，',
      actedAt: '2026-12-08T07:56:21.000Z',
      canResubmit: true
    });
    expect(progress.nodes[0]).toMatchObject({
      name: '综合部主管', status: '已通过',
      signatures: [{ id: 'log-1', name: '杨颖', signedAt: '2026-12-08T06:25:36.000Z' }]
    });
    expect(progress.nodes[1]).toMatchObject({
      name: '项目经理', status: '已通过',
      signatures: [{ id: 'log-2', name: '马利江', signedAt: '2026-12-08T06:43:55.000Z' }]
    });
    expect(progress.currentHandlerSubtitle).toBe('财务主管已退回申请人修改');
    expect(progress.nodes.every((node) => node.legacyRoster === false)).toBe(true);
    expect(progress.nodes[2]).toMatchObject({
      name: '财务主管', status: '已退回',
      participants: [{ id: 'finance', name: '桂丽' }],
      rejection: {
        id: 'log-3', actor: { id: 'finance', name: '桂丽' },
        action: 'return_to_applicant', comment: '发票和报销金额不匹配，重新填，'
      }
    });
    expect(progress.nodes[3]).toMatchObject({
      name: '董事长/总经理', status: '未审批',
      participants: [{ id: 'chairman', name: '杨济旭' }],
      rejection: null
    });
  });

  it('活跃重提轮次绝不泄漏上一轮的同意签字或驳回信息', async () => {
    const { service, instance, logs } = fixture();
    instance.status = 'in_progress';
    instance.currentNodeIndex = 0;
    logs.push(
      {
        id: 'old-approve', approvalInstanceId: 'flow', actorUserId: 'first', action: 'approve',
        approvedRoleKey: 'comprehensive_director', createdAt: new Date('2026-12-08T06:00:00.000Z'),
        comment: null, signatureFileIdSnapshot: 's', signatureSha256Snapshot: 'a'.repeat(64),
        signatureVersionIdSnapshot: 'sv', representedUserId: 'first', metadata: null
      },
      {
        id: 'old-reject', approvalInstanceId: 'flow', actorUserId: 'later', action: 'reject',
        approvedRoleKey: 'project_manager', createdAt: new Date('2026-12-08T06:10:00.000Z'),
        comment: '旧轮驳回意见', signatureFileIdSnapshot: null, signatureSha256Snapshot: null,
        signatureVersionIdSnapshot: null, representedUserId: 'later', metadata: null
      },
      {
        id: 'resubmit', approvalInstanceId: 'flow', actorUserId: 'owner', action: 'resubmit',
        approvedRoleKey: null, createdAt: new Date('2026-12-08T06:20:00.000Z'),
        comment: null, signatureFileIdSnapshot: null, signatureSha256Snapshot: null,
        signatureVersionIdSnapshot: null, representedUserId: null, metadata: null
      }
    );

    const progress = await service.detail('flow', 'owner');
    expect(progress.rejection).toBeNull();
    expect(progress.nodes[0].signatures).toEqual([]);
    expect(progress.nodes[1].rejection).toBeNull();
  });

  it('表外/对上合同并联审批正确展示并联进度、乱序已签节点与待审岗位短信清单', async () => {
    const { service, db, instance, logs } = fixture();
    (db as unknown as Record<string, unknown>).externalContractApplication = {
      findUnique: jest.fn().mockResolvedValue({
        projectId: 'project',
        applicationCode: 'BW-2026-099',
        status: 'in_approval',
        approvalInstanceId: 'flow',
        applicantUserId: 'owner'
      })
    };
    (db.approvalInstance as unknown as Record<string, unknown>).findFirst = jest.fn().mockResolvedValue({ id: 'flow' });
    instance.businessType = 'external_contract_application';
    instance.businessId = 'ext-app-99';
    instance.flowType = 'external_contract_outside';
    instance.status = 'in_progress';
    instance.currentNodeIndex = 0;
    instance.frozenNodes = [
      {
        name: '合同部主管', mode: 'any', roleKeys: ['contract_director'],
        protocolVersion: 1, executionMode: 'parallel',
        approvedRoleKeys: [],
        candidateUserIds: ['first'],
        candidateUserIdsByRole: { contract_director: ['first'] },
        roleScopesByRole: { contract_director: 'global' }
      },
      {
        name: '董事长/总经理', mode: 'any', roleKeys: ['chairman', 'general_manager'],
        protocolVersion: 1, executionMode: 'parallel',
        approvedRoleKeys: ['chairman'],
        candidateUserIds: ['later'],
        candidateUserIdsByRole: { chairman: ['later'] },
        roleScopesByRole: { chairman: 'global', general_manager: 'global' }
      }
    ] as unknown as FrozenApprovalNode[];
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', projectId: null, positionId: 'p1' },
      { userId: 'later', projectId: null, positionId: 'p2' }
    ]);
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'contract_director' },
      { id: 'p2', key: 'chairman' }
    ]);
    logs.push({
      id: 'ext-approve-1', approvalInstanceId: 'flow', actorUserId: 'later', action: 'approve',
      approvedRoleKey: 'chairman', createdAt: new Date('2026-12-14T02:00:00.000Z'),
      comment: '同意', signatureFileIdSnapshot: 'sig-1', signatureSha256Snapshot: 'a'.repeat(64),
      signatureVersionIdSnapshot: 'sv-1', representedUserId: 'later', metadata: { approverName: '后审' }
    });

    const progress = await service.detail('flow', 'owner');
    expect(progress.businessCode).toBe('BW-2026-099');
    expect(progress.currentNodeName).toBe('多人审批');
    expect(progress.parallelCompletion).toEqual({ completed: 1, total: 2 });
    expect(progress.nodes[0]).toMatchObject({
      name: '合同部主管', status: '处理中', pending: [{ id: 'first', name: '综合主管' }]
    });
    expect(progress.nodes[1]).toMatchObject({
      name: '董事长/总经理', status: '已通过',
      signatures: [{ id: 'ext-approve-1', name: '后审', role: 'chairman' }],
      pending: []
    });

    // transitionSmsDuties only emits active uncompleted parallel duties (node 0)
    const duties = await service.transitionSmsDuties(db as never, 'flow', false);
    expect(duties).toEqual([
      { duty: 0, recipients: [expect.objectContaining({ id: 'first' })] }
    ]);
  });

  it('支持 fund_account_balance_registration 与 registered_principal_return 两类审批进度', async () => {
    const { service, db, instance } = fixture();
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'finance_director' },
      { id: 'p2', key: 'finance_accountant' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', projectId: null, positionId: 'p1' },
      { userId: 'later', projectId: null, positionId: 'p2' }
    ]);
    instance.status = 'approval_pending';
    instance.currentNodeIndex = 0;
    instance.frozenNodes = [
      { name: '财务主管复核', mode: 'any', roleKeys: ['finance_director'], approvedRoleKeys: [], protocolVersion: 1, executionMode: 'parallel', roleScopesByRole: { finance_director: 'global' } }
    ] as unknown as FrozenApprovalNode[];

    // 1. fund_account_balance_registration
    (db as unknown as Record<string, unknown>).fundAccountBalanceRegistration = {
      findUnique: jest.fn().mockResolvedValue({
        accountId: 'acc-1', status: 'pending_review', kind: 'correction',
        approvalInstanceId: 'flow', createdByUserId: 'owner', evidenceReference: 'YE-2026-001'
      })
    };
    instance.businessType = 'fund_account_balance_registration';
    instance.businessId = 'reg-1';
    const fundBalance = await service.detail('flow', 'owner');
    expect(fundBalance).toMatchObject({
      title: '资金余额核对更正复核',
      businessCode: 'YE-2026-001',
      pendingRecipients: [{ id: 'first', name: '综合主管' }]
    });
    // 全局会计非参与人可通过 viewable 查看只读进度
    const fundViewer = await service.detail('flow', 'later', true);
    expect(fundViewer).toMatchObject({ viewerOnly: true, canHandle: false });

    // 2. registered_principal_return
    (db as unknown as Record<string, unknown>).registeredPrincipalReturnApplication = {
      findUnique: jest.fn().mockResolvedValue({
        projectId: 'project', contributorName: '张三', status: 'pending',
        approvalInstanceId: 'flow', createdByUserId: 'owner'
      })
    };
    instance.businessType = 'registered_principal_return';
    instance.businessId = 'ret-1';
    const principalReturn = await service.detail('flow', 'owner');
    expect(principalReturn).toMatchObject({
      title: '垫资本金归还审批',
      businessCode: '垫资本金归还 · 张三',
      pendingRecipients: [{ id: 'first', name: '综合主管' }]
    });
  });

  it('list() 按 updatedAt DESC 合并排序审批实例与独立审核，超过30条实例也不饥饿且翻页无重复无遗漏', async () => {
    const { db, sms, instance } = fixture();
    // 构造 35 条 ApprovalInstance，时间戳从 01 到 35 分钟
    const baseMs = Date.parse('2026-12-10T00:00:00.000Z');
    const allInstances = Array.from({ length: 35 }, (_, idx) => ({
      ...instance,
      id: `inst-${String(idx + 1).padStart(2, '0')}`,
      businessId: `claim-${idx + 1}`,
      createdAt: new Date(baseMs + (idx + 1) * 60_000),
      updatedAt: new Date(baseMs + (idx + 1) * 60_000)
    }));
    // 模拟真实 Prisma orderBy updatedAt DESC, id DESC + OR keyset 过滤
    db.approvalInstance.findMany.mockImplementation(async (args?: { where?: { OR?: Array<{ updatedAt: { lt?: Date } | Date; id?: { lt?: string } }> }; take?: number }) => {
      let rows = [...allInstances].sort((a, b) => {
        const diff = b.updatedAt.getTime() - a.updatedAt.getTime();
        return diff !== 0 ? diff : (b.id > a.id ? 1 : b.id < a.id ? -1 : 0);
      });
      const or = args?.where?.OR;
      if (or?.length === 2) {
        const ltDate = (or[0].updatedAt as { lt: Date }).lt.getTime();
        const eqId = or[1].id!.lt!;
        rows = rows.filter(r => r.updatedAt.getTime() < ltDate || (r.updatedAt.getTime() === ltDate && r.id < eqId));
      }
      return rows.slice(0, args?.take ?? 100);
    });

    // 构造 3 条独立审核：1 条最新（40分）、1 条与第20条同毫秒测试 tie-break、1 条最旧（0分）
    const makeIndItem = (id: string, ts: number, viewerOnly = false) => ({
      id,
      businessType: 'contract_seal',
      businessId: id.split(':')[2],
      title: '用章审批',
      businessCode: id,
      projectName: '示例项目',
      applicant: { id: 'owner', name: '申请人' },
      status: 'in_progress',
      createdAt: new Date(ts).toISOString(),
      updatedAt: new Date(ts).toISOString(),
      currentNodeIndex: 0,
      currentNodeName: '用章审批',
      rejection: null,
      nodes: [],
      pendingRecipients: [],
      parallelCompletion: undefined,
      viewerOnly,
      canHandle: false,
      remindableRecipients: [],
      canRemind: false,
      reminderUnavailableReason: null,
      nextRemindAt: null,
      reminderToken: '0'.repeat(64),
      history: [],
      reminders: []
    });
    const allIndependent = [
      makeIndItem('independent:contract_seal:ind-newest', baseMs + 40 * 60_000),
      makeIndItem('independent:contract_seal:ind-tie', baseMs + 20 * 60_000),
      makeIndItem('independent:contract_seal:ind-oldest', baseMs)
    ];
    const independentMock = {
      supports: jest.fn((kind: string) => kind === 'contract_seal'),
      list: jest.fn(),
      listForMerge: jest.fn(async (_actorId: string, opts: { after?: { updatedAt: string; id: string }; limit?: number; viewableOnly?: boolean }) => {
        let rows = allIndependent.filter(item => !opts.viewableOnly || item.viewerOnly);
        if (opts.after) {
          const afterMs = Date.parse(opts.after.updatedAt);
          rows = rows.filter(item => {
            const ms = Date.parse(item.updatedAt);
            return ms < afterMs || (ms === afterMs && item.id < opts.after!.id);
          });
        }
        rows.sort((a, b) => {
          const d = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
          return d !== 0 ? d : (b.id > a.id ? 1 : b.id < a.id ? -1 : 0);
        });
        const need = (opts.limit ?? 30) + 1;
        return { items: rows.slice(0, need), hasMore: rows.length > need };
      })
    };

    const service = new ApprovalProgressService(db as never, sms as never, independentMock as never);
    const page1 = await service.list('owner');
    expect(db.approvalInstance.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }]
    }));
    expect(page1.items).toHaveLength(30);
    // 最新的独立审核排在第一位，绝不被 35 条 ApprovalInstance 饥饿！
    expect(page1.items[0].id).toBe('independent:contract_seal:ind-newest');
    expect(page1.items.map(item => item.id)).toContain('independent:contract_seal:ind-tie');
    expect(page1.nextCursor).toMatch(/^progress-cursor:/);

    const page2 = await service.list('owner', page1.nextCursor!);
    expect(page2.items).toHaveLength(8);
    expect(page2.items.at(-1)?.id).toBe('independent:contract_seal:ind-oldest');
    expect(page2.nextCursor).toBeNull();

    // 校验总计 38 条：无重复、无遗漏、严格按 updatedAt DESC, id DESC 排序
    const combined = [...page1.items, ...page2.items];
    expect(combined).toHaveLength(38);
    expect(new Set(combined.map(item => item.id)).size).toBe(38);
    for (let i = 1; i < combined.length; i++) {
      const prev = combined[i - 1];
      const curr = combined[i];
      const diff = Date.parse(prev.updatedAt) - Date.parse(curr.updatedAt);
      expect(diff > 0 || (diff === 0 && prev.id > curr.id)).toBe(true);
    }
  });

  it('list(..., view="viewable") 同时合并返回可查看的 ApprovalInstance 与独立审核记录', async () => {
    const { db, sms, instance } = fixture();
    const files = { canViewApprovalFlow: jest.fn(async () => true) };
    instance.updatedAt = new Date('2026-12-10T01:00:00.000Z');
    const indViewable = {
      id: 'independent:contract_seal:v-1',
      businessType: 'contract_seal',
      businessId: 'v-1',
      title: '用章审批',
      businessCode: 'HT-VIEW',
      projectName: '示例项目',
      applicant: { id: 'owner', name: '申请人' },
      status: 'in_progress',
      createdAt: '2026-12-10T02:00:00.000Z',
      updatedAt: '2026-12-10T02:00:00.000Z',
      currentNodeIndex: 0,
      currentNodeName: '用章审批',
      rejection: null,
      nodes: [],
      pendingRecipients: [],
      parallelCompletion: undefined,
      viewerOnly: true,
      canHandle: false,
      remindableRecipients: [],
      canRemind: false,
      reminderUnavailableReason: null,
      nextRemindAt: null,
      reminderToken: '0'.repeat(64),
      history: [],
      reminders: []
    };
    const independentMock = {
      supports: jest.fn(() => false),
      list: jest.fn(),
      listForMerge: jest.fn(async () => ({ items: [indViewable], hasMore: false }))
    };
    const service = new ApprovalProgressService(db as never, sms as never, independentMock as never, undefined, files as never);
    const result = await service.list('stranger', undefined, undefined, undefined, 'viewable');
    expect(independentMock.listForMerge).toHaveBeenCalledWith('stranger', expect.objectContaining({ viewableOnly: true }));
    expect(result.items.map(item => item.id)).toEqual(['independent:contract_seal:v-1', 'flow']);
    expect(result.items.every(item => item.viewerOnly)).toBe(true);
  });

  it('GET /approval-progress 为主审批流输出 targetPath、businessTypeLabel、summary、金额、收款人、经办人/申请人与 resultLabel', async () => {
    const { db, sms, instance } = fixture();
    const submittedAt = new Date('2026-12-08T04:00:00.000Z');
    instance.businessType = 'payment_request';
    instance.businessId = 'pay-req-1';
    instance.status = 'approved';
    instance.createdAt = submittedAt;
    (db as Record<string, unknown>).paymentRequest = {
      findUnique: jest.fn(async () => ({
        id: 'pay-req-1',
        projectId: 'project-1',
        contractId: 'contract-1',
        code: 'FK-2026-088',
        paymentMatter: '幕墙工程中期进度款',
        amountCalculationExplanation: null,
        requestedAmountCents: 250000n,
        createdAt: submittedAt
      }))
    };
    (db as Record<string, unknown>).contract = {
      findUnique: jest.fn(async () => ({
        id: 'contract-1',
        name: '幕墙专业分包合同',
        counterparty: '丁幕墙工程有限公司'
      }))
    };
    const service = new ApprovalProgressService(db as never, sms as never);
    const detail = await service.detail('flow', 'owner');
    expect(detail).toMatchObject({
      targetPath: '/付款管理/pay-req-1',
      businessTypeLabel: '付款审批',
      summary: '幕墙专业分包合同 · 幕墙工程中期进度款',
      amountCents: '250000',
      amountText: '¥2,500.00',
      payeeName: '丁幕墙工程有限公司',
      applicantName: '张志娟',
      handlerName: '张志娟',
      submittedAt: submittedAt.toISOString(),
      resultLabel: '已通过'
    });

    // 费用报销代填场景：区分 applicantName（实际报销人）与 handlerName（经办人）
    instance.businessType = 'expense_claim';
    instance.businessId = 'claim-proxy-1';
    instance.status = 'rejected';
    (db as Record<string, unknown>).expenseClaim = {
      findUnique: jest.fn(async () => ({
        id: 'claim-proxy-1',
        projectId: 'project-1',
        code: 'FY-2026-099',
        reason: '项目部临时采购安全帽',
        requestedAmountCents: 18500n,
        applicantUserId: 'real-applicant',
        applicantNameSnapshot: '真实报销人甲',
        handledByUserId: 'owner',
        handledByNameSnapshot: '代填经办人乙',
        payeeNameSnapshot: '安全防护用品店',
        submittedAt,
        createdAt: submittedAt,
        status: 'rejected',
        approvalInstanceId: 'flow',
        claimType: 'reimbursement',
        generalProcurementId: null,
        linkedProcurementKind: null,
        actualPurchaseBatchId: null
      }))
    };
    const expenseDetail = await service.detail('flow', 'owner');
    expect(expenseDetail).toMatchObject({
      targetPath: '/费用与报销/claim-proxy-1',
      businessTypeLabel: '费用报销',
      summary: '项目部临时采购安全帽',
      amountCents: '18500',
      amountText: '¥185.00',
      payeeName: '安全防护用品店',
      applicantName: '真实报销人甲',
      handlerName: '代填经办人乙',
      submittedAt: submittedAt.toISOString(),
      resultLabel: '已驳回'
    });

    // 项目资金计划：审批流金额必须合并我方与施工企业总额（不丢弃 affiliateTotalCents）
    instance.businessType = 'project_fund_plan';
    instance.businessId = 'plan-both-1';
    instance.status = 'in_progress';
    (db as Record<string, unknown>).paymentPlan = {
      findUnique: jest.fn(async () => ({
        projectId: 'project-1',
        code: 'ZJJH-2026-01',
        status: 'in_approval',
        currentApprovalInstanceId: 'flow',
        title: '双板块资金计划',
        periodStartDate: '2026-12-01',
        periodEndDate: '2026-12-07',
        ourCompanyTotalCents: 120_000n,
        affiliateTotalCents: 80_000n,
        itemCount: 3,
        createdByUserId: 'owner',
        submittedByUserId: 'owner',
        submittedAt,
        createdAt: submittedAt
      }))
    };
    const planDetail = await service.detail('flow', 'owner');
    expect(planDetail).toMatchObject({
      amountCents: '200000',
      amountText: '¥2,000.00'
    });
  });

  it('resolves payment_request businessCode to UUID and maps PaymentPlan child payments to project_fund_plan in list()', async () => {
    const now = new Date('2026-12-24T08:00:00.000Z');
    const directInstance = {
      id: 'inst-pay-1',
      businessType: 'payment_request',
      businessId: 'pay-uuid-1',
      flowType: 'payment.approve',
      status: 'in_progress',
      currentNodeIndex: 0,
      applicantUserId: 'owner',
      frozenNodes: [{ name: '项目经理', mode: 'any', roleKeys: ['project_manager'], approvedRoleKeys: [] }],
      createdAt: now,
      updatedAt: now
    };
    const planInstance = {
      id: 'inst-plan-1',
      businessType: 'project_fund_plan',
      businessId: 'plan-uuid-1',
      flowType: 'payment_plan.approve',
      status: 'in_progress',
      currentNodeIndex: 0,
      applicantUserId: 'owner',
      frozenNodes: [{ name: '项目经理', mode: 'any', roleKeys: ['project_manager'], approvedRoleKeys: [] }],
      createdAt: now,
      updatedAt: now
    };
    const db = {
      approvalInstance: {
        findMany: jest.fn(async (args?: { where?: { businessType?: string; businessId?: string } }) => {
          if (args?.where?.businessType === 'payment_request' && args?.where?.businessId === 'pay-uuid-1') {
            return [directInstance];
          }
          if (args?.where?.businessType === 'project_fund_plan' && args?.where?.businessId === 'plan-uuid-1') {
            return [planInstance];
          }
          return [];
        }),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          where.id === 'inst-pay-1' ? directInstance : where.id === 'inst-plan-1' ? planInstance : null
        )
      },
      paymentRequest: {
        findFirst: jest.fn(async ({ where }: { where: { OR: Array<{ id?: string; code?: string }> } }) => {
          const val = where.OR[0]?.id ?? where.OR[1]?.code;
          if (val === 'FK-2026-4471' || val === 'pay-uuid-1') {
            return { id: 'pay-uuid-1', paymentPlanId: null };
          }
          if (val === 'FK-2026-PLAN-1' || val === 'pay-plan-child-1') {
            return { id: 'pay-plan-child-1', paymentPlanId: 'plan-uuid-1' };
          }
          return null;
        }),
        findUnique: jest.fn(async () => ({
          projectId: 'proj-1',
          contractId: null,
          affiliateContractFactId: 'aff-fact-1',
          code: 'FK-2026-4471',
          status: 'approval_pending',
          paymentMatter: '表外劳务付款',
          amountCalculationExplanation: null,
          requestedAmountCents: 120000n,
          createdAt: now
        }))
      },
      projectAffiliateContractFact: {
        findUnique: jest.fn(async () => ({
          externalContractReference: 'BW-HT-001',
          counterpartyName: '表外分包商乙'
        }))
      },
      paymentPlan: {
        findUnique: jest.fn(async () => ({
          projectId: 'proj-1',
          code: 'ZJJH-2026-001',
          status: 'in_approval',
          currentApprovalInstanceId: 'inst-plan-1',
          title: '12月资金计划',
          periodStartDate: now,
          periodEndDate: now,
          ourCompanyTotalCents: 500000n,
          affiliateTotalCents: 0n,
          itemCount: 3,
          createdByUserId: 'owner',
          submittedByUserId: 'owner',
          submittedAt: now,
          createdAt: now
        }))
      },
      project: { findUnique: jest.fn(async () => ({ name: '一号项目', isActive: true })) },
      user: { findMany: jest.fn(async () => [{ id: 'owner', name: '申请人甲', phone: '13800000001', isActive: true }]) },
      position: { findMany: jest.fn(async () => [{ id: 'pos-pm', key: 'project_manager' }]) },
      userPosition: { findMany: jest.fn(async () => []) },
      projectMember: { findMany: jest.fn(async () => []) },
      approvalActionLog: { findMany: jest.fn(async () => []) },
      approvalDelegation: { findMany: jest.fn(async () => []) }
    };
    const sms = { available: () => false };
    const service = new ApprovalProgressService(db as never, sms as never);

    // 1. Lookup by business code FK-2026-4471 resolves to UUID and loads affiliate payeeName
    const byCode = await service.list('owner', undefined, 'payment_request', 'FK-2026-4471');
    expect(byCode.items).toHaveLength(1);
    expect(byCode.items[0]).toMatchObject({
      id: 'inst-pay-1',
      businessType: 'payment_request',
      businessId: 'pay-uuid-1',
      payeeName: '表外分包商乙',
      summary: 'BW-HT-001 · 表外劳务付款'
    });

    // 2. Lookup for a PaymentPlan child payment redirects to parent project_fund_plan ApprovalInstance
    const byPlanChild = await service.list('owner', undefined, 'payment_request', 'FK-2026-PLAN-1');
    expect(byPlanChild.items).toHaveLength(1);
    expect(byPlanChild.items[0]).toMatchObject({
      id: 'inst-plan-1',
      businessType: 'project_fund_plan',
      businessId: 'plan-uuid-1'
    });
  });

  it('returns bilateral payerName and payeeName pairs across payment, contract, settlement, expense claim, temporary advance, company transfer, and spot payment', async () => {
    const now = new Date('2026-12-26T09:00:00.000Z');
    const instance = {
      id: 'inst-bilateral',
      businessType: 'payment_request',
      businessId: 'pay-inside-1',
      flowType: 'payment.approve',
      status: 'in_progress',
      currentNodeIndex: 0,
      applicantUserId: 'owner',
      frozenNodes: [{ name: '项目经理', mode: 'any', roleKeys: ['project_manager'], approvedRoleKeys: [] }],
      createdAt: now,
      updatedAt: now
    };
    const db: Record<string, unknown> = {
      approvalInstance: { findUnique: jest.fn(async () => instance) },
      project: { findUnique: jest.fn(async () => ({ name: '双向主体项目', isActive: true })) },
      user: { findMany: jest.fn(async () => [{ id: 'owner', name: '经办人甲', phone: '13800000001', isActive: true }]) },
      position: { findMany: jest.fn(async () => [{ id: 'pos-pm', key: 'project_manager' }]) },
      userPosition: { findMany: jest.fn(async () => []) },
      projectMember: { findMany: jest.fn(async () => []) },
      approvalActionLog: { findMany: jest.fn(async () => []) },
      approvalDelegation: { findMany: jest.fn(async () => []) },
      paymentRequest: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
          if (where.id === 'pay-inside-1') {
            return {
              projectId: 'proj-1',
              contractId: 'contract-1',
              affiliateContractFactId: null,
              code: 'FK-IN-01',
              status: 'approval_pending',
              paymentMatter: '幕墙二期进度款',
              amountCalculationExplanation: null,
              requestedAmountCents: 320000n,
              createdAt: now
            };
          }
          if (where.id === 'pay-aff-1') {
            return {
              projectId: 'proj-1',
              contractId: null,
              affiliateContractFactId: 'aff-fact-1',
              code: 'FK-AFF-01',
              status: 'approval_pending',
              paymentMatter: '表外劳务款',
              amountCalculationExplanation: null,
              requestedAmountCents: 180000n,
              createdAt: now
            };
          }
          return {
            projectId: 'proj-1',
            contractId: null,
            affiliateContractFactId: 'aff-fact-fallback',
            code: 'FK-AFF-02',
            status: 'approval_pending',
            paymentMatter: '表外兜底款',
            amountCalculationExplanation: null,
            requestedAmountCents: 90000n,
            createdAt: now
          };
        })
      },
      contract: {
        findUnique: jest.fn(async () => ({
          projectId: 'proj-1',
          code: 'HT-2026-001',
          temporaryCode: null,
          name: '主体钢结构分包合同',
          companyEntityName: '云南建工总承包有限公司',
          counterparty: '西南钢结构工程有限公司',
          voidedAt: null,
          ownerUserId: 'owner'
        }))
      },
      contractVersion: {
        findUnique: jest.fn(async () => ({
          contractId: 'contract-1',
          status: 'in_approval',
          amountCents: 1500000n,
          numericProtocolVersion: 2,
          documentContentRevision: 1,
          documentContentFingerprint: 'fp-1',
          signingSubjectType: 'our_company',
          companyEntityNameSnapshot: '云南建工总承包有限公司',
          affiliateNameSnapshot: null
        }))
      },
      settlement: {
        findUnique: jest.fn(async () => ({
          projectId: 'proj-1',
          contractId: 'contract-1',
          code: 'JS-2026-001',
          periodLabel: '2026年12月结算',
          amountCents: 450000n,
          preparedByUserId: 'owner',
          createdAt: now
        }))
      },
      projectAffiliateContractFact: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          where.id === 'aff-fact-1'
            ? {
                externalContractReference: 'BW-2026-01',
                counterpartyName: '表外分包商乙',
                affiliateNameSnapshot: '合作施工企业甲',
                affiliateAssignmentId: 'assign-1'
              }
            : {
                externalContractReference: 'BW-2026-02',
                counterpartyName: '表外分包商丙',
                affiliateNameSnapshot: null,
                affiliateAssignmentId: 'assign-fallback'
              }
        )
      },
      expenseClaim: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
          if (where.id === 'exp-company-1') {
            return {
              projectId: 'proj-1',
              code: 'FY-CO-01',
              reason: '办公设备采购',
              requestedAmountCents: 66000n,
              applicantUserId: 'owner',
              applicantNameSnapshot: '报销人甲',
              handledByUserId: 'owner',
              handledByNameSnapshot: '经办人甲',
              paymentSubject: 'company',
              paymentSubjectNameSnapshot: '云南建工一分公司',
              loanFundingChannel: null,
              companyEntityNameSnapshot: '云南建工总承包有限公司',
              payeeNameSnapshot: '科技设备商行',
              submittedAt: now,
              createdAt: now,
              status: 'approval_pending',
              approvalInstanceId: 'inst-bilateral',
              claimType: 'incidental_expense',
              generalProcurementId: null,
              linkedProcurementKind: null,
              actualPurchaseBatchId: null
            };
          }
          return {
            projectId: 'proj-1',
            code: 'FY-CASH-01',
            reason: '工地应急差旅费',
            requestedAmountCents: 12000n,
            applicantUserId: 'owner',
            applicantNameSnapshot: '报销员工张三',
            handledByUserId: 'owner',
            handledByNameSnapshot: '经办人甲',
            paymentSubject: 'public_cash',
            paymentSubjectNameSnapshot: null,
            loanFundingChannel: null,
            companyEntityNameSnapshot: null,
            payeeNameSnapshot: null,
            submittedAt: now,
            createdAt: now,
            status: 'approval_pending',
            approvalInstanceId: 'inst-bilateral',
            claimType: 'reimbursement',
            generalProcurementId: null,
            linkedProcurementKind: null,
            actualPurchaseBatchId: null
          };
        })
      },
      temporaryContractAdvance: {
        findUnique: jest.fn(async () => ({
          projectId: 'proj-1',
          code: 'ZFK-2026-01',
          status: 'approval_pending',
          applicantUserId: 'owner',
          payerCompanyNameSnapshot: '云南建工总承包有限公司',
          payeeNameSnapshot: '急付劳务分包队',
          expectedContractSummary: '基础土方合同',
          urgencyReason: '节前应急',
          requestedAmountCents: 200000n,
          createdAt: now
        }))
      },
      companyTransfer: {
        findUnique: jest.fn(async () => ({
          code: 'HZ-2026-01',
          status: 'submitted',
          approvalInstanceId: 'inst-bilateral',
          applicantUserId: 'owner',
          reason: '项目资金调拨',
          amountCents: 500000n,
          frozenParties: {
            sourceCompany: { name: '付款母公司A' },
            destinationCompany: { name: '收款子公司B' }
          },
          createdAt: now
        }))
      },
      spotProcurementPayment: {
        findUnique: jest.fn(async () => ({
          projectId: 'proj-1',
          code: 'LCFK-2026-01',
          status: 'approval_pending',
          handlerUserId: 'owner',
          createdByUserId: 'owner',
          settlementAmountCents: 88000n,
          supplierBalanceAmountCents: 0n,
          payerCompanyNameSnapshot: null,
          payerAccountKind: 'public_cash',
          originalDebtorCompanyName: '原承担公司',
          payeeNameSnapshot: '五金建材门市部',
          merchantNameSnapshot: null,
          paymentNote: '现场辅材结款',
          submittedAt: now,
          createdAt: now
        }))
      }
    };
    const sms = { available: () => false };
    const service = new ApprovalProgressService(db as never, sms as never);

    // 1. Inside contract payment_request
    expect(await service.detail('inst-bilateral', 'owner')).toMatchObject({
      payerName: '云南建工总承包有限公司',
      payeeName: '西南钢结构工程有限公司'
    });

    // 2. Affiliate payment_request (snapshot present, zero extra queries)
    instance.businessId = 'pay-aff-1';
    expect(await service.detail('inst-bilateral', 'owner')).toMatchObject({
      payerName: '合作施工企业甲',
      payeeName: '表外分包商乙'
    });

    // 3. Affiliate payment_request without projectAffiliateAssignment mock safely returns null payerName
    instance.businessId = 'pay-aff-fallback';
    expect(await service.detail('inst-bilateral', 'owner')).toMatchObject({
      payerName: null,
      payeeName: '表外分包商丙'
    });

    // 4. Contract version & settlement
    instance.businessType = 'contract_version';
    instance.businessId = 'ver-1';
    expect(await service.detail('inst-bilateral', 'owner')).toMatchObject({
      payerName: '云南建工总承包有限公司',
      payeeName: '西南钢结构工程有限公司'
    });
    instance.businessType = 'settlement';
    instance.businessId = 'set-1';
    expect(await service.detail('inst-bilateral', 'owner')).toMatchObject({
      payerName: '云南建工总承包有限公司',
      payeeName: '西南钢结构工程有限公司'
    });

    // 5. Expense claim (company subject + public_cash with payee fallback to applicantName)
    instance.businessType = 'expense_claim';
    instance.businessId = 'exp-company-1';
    expect(await service.detail('inst-bilateral', 'owner')).toMatchObject({
      payerName: '云南建工一分公司',
      payeeName: '科技设备商行'
    });
    instance.businessId = 'exp-cash-1';
    expect(await service.detail('inst-bilateral', 'owner')).toMatchObject({
      payerName: '公共现金',
      payeeName: '报销员工张三'
    });

    // 6. Temporary contract advance
    instance.businessType = 'temporary_contract_advance';
    instance.businessId = 'tca-1';
    expect(await service.detail('inst-bilateral', 'owner')).toMatchObject({
      payerName: '云南建工总承包有限公司',
      payeeName: '急付劳务分包队'
    });

    // 7. Company transfer
    instance.businessType = 'company_transfer';
    instance.businessId = 'ct-1';
    expect(await service.detail('inst-bilateral', 'owner')).toMatchObject({
      payerName: '付款母公司A',
      payeeName: '收款子公司B'
    });

    // 8. Spot procurement payment (public_cash)
    instance.businessType = 'spot_procurement_payment';
    instance.businessId = 'sp-pay-1';
    expect(await service.detail('inst-bilateral', 'owner')).toMatchObject({
      payerName: '公共现金',
      payeeName: '五金建材门市部'
    });
  });

  it('enriches 3-second summary metadata (summaryTags, purchaserName, businessTypeLabel, summary, projectName) across all document types', async () => {
    const now = new Date('2026-12-27T04:00:00.000Z');
    const instance = {
      id: 'inst-summary-1',
      businessType: 'contract_version',
      businessId: 'ver-orig',
      flowType: 'contract.approve',
      status: 'in_progress',
      currentNodeIndex: 0,
      applicantUserId: 'owner',
      frozenNodes: [{ name: '项目经理', mode: 'any', roleKeys: ['project_manager'], approvedRoleKeys: [] }],
      createdAt: now,
      updatedAt: now
    };
    const db: Record<string, unknown> = {
      approvalInstance: { findUnique: jest.fn(async () => instance) },
      project: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ name: where.id === 'proj-1' ? '昆明一标段' : '其他项目', isActive: true })) },
      user: { findMany: jest.fn(async () => [{ id: 'owner', name: '经办人甲', phone: '13800000001', isActive: true }]) },
      position: { findMany: jest.fn(async () => [{ id: 'pos-pm', key: 'project_manager' }]) },
      userPosition: { findMany: jest.fn(async () => []) },
      projectMember: { findMany: jest.fn(async () => []) },
      approvalActionLog: { findMany: jest.fn(async () => []) },
      approvalDelegation: { findMany: jest.fn(async () => []) },
      contractVersion: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
          if (where.id === 'ver-orig') {
            return {
              contractId: 'c-mat',
              status: 'in_approval',
              amountCents: 500000n,
              numericProtocolVersion: 2,
              documentContentRevision: 1,
              documentContentFingerprint: 'fp-1',
              signingSubjectType: 'our_company',
              settlementMode: 'settlement_required',
              companyEntityNameSnapshot: '云南建工总公司',
              affiliateNameSnapshot: null,
              changeType: 'original',
              changeDirection: null,
              changeReason: null,
              invoiceType: 'vat_special',
              defaultTaxRatePercent: '13.000000'
            };
          }
          if (where.id === 'ver-change') {
            return {
              contractId: 'c-mat',
              status: 'in_approval',
              amountCents: 650000n,
              numericProtocolVersion: 2,
              documentContentRevision: 2,
              documentContentFingerprint: 'fp-2',
              signingSubjectType: 'our_company',
              settlementMode: 'settlement_required',
              companyEntityNameSnapshot: '云南建工总公司',
              affiliateNameSnapshot: null,
              changeType: 'change',
              changeDirection: 'increase',
              changeReason: '增补地下室钢筋用量',
              invoiceType: 'vat_special',
              defaultTaxRatePercent: '13'
            };
          }
          return {
            contractId: 'c-aff-equip',
            status: 'effective',
            signingSubjectType: 'affiliate',
            settlementMode: 'settlement_required',
            companyEntityNameSnapshot: null,
            affiliateNameSnapshot: '中建表外施工企业'
          };
        })
      },
      contract: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          where.id === 'c-aff-equip'
            ? {
                projectId: 'proj-1',
                code: 'HT-EQ-01',
                temporaryCode: null,
                name: '塔吊租赁表外合同',
                contractTypeKey: 'equipment_rental',
                companyEntityName: '内部核算主体',
                counterparty: '起重机械租赁公司',
                voidedAt: null,
                ownerUserId: 'owner'
              }
            : {
                projectId: 'proj-1',
                code: 'HT-MAT-01',
                temporaryCode: null,
                name: '主楼钢筋采购合同',
                contractTypeKey: 'material_purchase',
                companyEntityName: '云南建工总公司',
                counterparty: '西南钢材贸易公司',
                voidedAt: null,
                ownerUserId: 'owner'
              }
        )
      },
      externalContractApplication: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          projectId: 'proj-1',
          applicationCode: where.id === 'ext-out' ? 'BW-001' : 'DS-001',
          applicationType: where.id === 'ext-out' ? 'outside' : 'upward',
          contractTypeKey: where.id === 'ext-out' ? 'labor_subcontract' : 'professional_subcontract',
          contractName: where.id === 'ext-out' ? '主体劳务分包协议' : '二标段幕墙总包合同',
          summary: where.id === 'ext-out' ? '地下室至主体封顶木工班组' : '外立面石材及玻璃幕墙',
          taxRateBps: 900,
          affiliateNameSnapshot: '中铁表外总包单位',
          companyEntityNameSnapshot: '云南建工总公司',
          counterpartyName: '华南分包公司',
          amountCents: 900000n,
          status: 'in_approval',
          approvalInstanceId: 'inst-summary-1',
          applicantUserId: 'owner',
          createdAt: now
        }))
      },
      settlement: {
        findUnique: jest.fn(async () => ({
          projectId: 'proj-1',
          contractId: 'c-aff-equip',
          contractVersionId: 'ver-aff-equip',
          code: 'JS-EQ-01',
          periodLabel: '2026年12月租赁结算',
          amountCents: 120000n,
          preparedByUserId: 'owner',
          createdAt: now
        }))
      },
      contractWorkCompletion: {
        findUnique: jest.fn(async () => ({
          contractVersionId: 'ver-aff-equip',
          status: 'approval_pending',
          createdByUserId: 'owner',
          work: '表外租赁月度履约确认',
          amountYuan: '68000.00',
          createdAt: now
        }))
      },
      paymentRequest: {
        findUnique: jest.fn(async () => ({
          projectId: 'proj-1',
          contractId: 'c-mat',
          contractVersionId: 'ver-orig',
          settlementId: null,
          affiliateContractFactId: null,
          sourceType: 'contract_advance',
          paymentSubjectType: 'our_company',
          code: 'FK-ADV-01',
          status: 'approval_pending',
          paymentMatter: '首期备料预付款',
          amountCalculationExplanation: null,
          requestedAmountCents: 200000n,
          createdAt: now
        }))
      },
      spotProcurementVersion: {
        findUnique: jest.fn(async () => ({
          procurementId: 'sp-1',
          status: 'approval_pending',
          handlerUserId: 'owner',
          reason: '路面抢修补料',
          note: null,
          totalAmountCents: 86000n,
          estimatedTotalAmount: null,
          supplierNameSnapshot: '昆明建材门市',
          applicationNameSnapshot: '现场申请人赵六',
          purchaserNameSnapshot: '采购员老李',
          submittedAt: now,
          createdAt: now
        }))
      },
      spotProcurement: {
        findUnique: jest.fn(async () => ({
          projectId: 'proj-1',
          code: 'LXCG-2026-08',
          status: 'approval_pending',
          applicantUserId: 'owner',
          handlerUserId: 'owner',
          supplierNameSnapshot: '昆明建材门市'
        }))
      },
      spotProcurementLine: {
        findMany: jest.fn(async () => [
          { id: 'spl-1', materialName: '沥青', invoiceMode: 'invoice', invoiceType: 'vat_special', vatRateLabelSnapshot: '13%' },
          { id: 'spl-2', materialName: '碎石', invoiceMode: 'invoice', invoiceType: 'vat_special', vatRateLabelSnapshot: '13%' }
        ])
      },
      spotProcurementPayment: {
        findUnique: jest.fn(async () => ({
          projectId: 'proj-1',
          procurementVersionId: 'sp-ver-1',
          code: 'LXFK-2026-08',
          status: 'approval_pending',
          handlerUserId: 'owner',
          createdByUserId: 'owner',
          settlementAmountCents: 86000n,
          supplierBalanceAmountCents: 0n,
          payerCompanyNameSnapshot: '云南建工总公司',
          payerAccountKind: 'company',
          originalDebtorCompanyName: null,
          payeeNameSnapshot: '昆明建材门市',
          merchantNameSnapshot: null,
          paymentNote: '现场加急结款',
          submittedAt: now,
          createdAt: now
        }))
      },
      spotProcurementPaymentLine: {
        findMany: jest.fn(async () => [
          { procurementLineId: 'spl-1', expectedInvoiceCondition: 'vat_special', vatRateLabelSnapshot: '13%' },
          { procurementLineId: 'spl-2', expectedInvoiceCondition: 'no_invoice', vatRateLabelSnapshot: null }
        ])
      },
      expenseClaim: {
        findUnique: jest.fn(async () => ({
          projectId: null,
          code: 'BX-HQ-01',
          reason: '赴北京投标差旅报销',
          requestedAmountCents: 35000n,
          applicantUserId: 'owner',
          applicantNameSnapshot: '出差人张三',
          handledByUserId: 'owner',
          handledByNameSnapshot: '出差人张三',
          paymentSubject: 'company',
          paymentSubjectNameSnapshot: '云南建工总公司',
          loanFundingChannel: null,
          companyEntityNameSnapshot: '云南建工总公司',
          payeeNameSnapshot: null,
          submittedAt: now,
          createdAt: now,
          status: 'approval_pending',
          approvalInstanceId: 'inst-summary-1',
          claimType: 'reimbursement',
          generalProcurementId: null,
          linkedProcurementKind: null,
          actualPurchaseBatchId: null
        }))
      },
      expenseClaimLine: {
        findMany: jest.fn(async () => [
          { evidenceType: 'invoice', receiptCount: 2, expenseCategory: '差旅费' },
          { evidenceType: 'invoice', receiptCount: 1, expenseCategory: '交通费' }
        ])
      },
      generalProcurement: {
        findUnique: jest.fn(async () => ({
          projectId: null,
          code: 'ZHCG-2026-02',
          status: 'approval_pending',
          approvalInstanceId: 'inst-summary-1',
          requestProtocolVersion: 1,
          scope: 'company_daily',
          companyNameSnapshot: '云南建工总公司',
          category: 'office_supplies',
          applicantUserId: 'owner',
          applicantNameSnapshot: '行政王芳',
          reason: '总部月度办公补货',
          requestedAmountCents: 15000n,
          estimatedAmount: null,
          lines: [
            { id: '1', name: 'A4打印纸' },
            { id: '2', name: '黑色签字笔' },
            { id: '3', name: '文件夹' }
          ],
          createdAt: now
        }))
      },
      companyTransfer: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          code: where.id === 'ct-repay' ? 'HZ-RP-01' : 'HZ-OWN-01',
          status: 'submitted',
          approvalInstanceId: 'inst-summary-1',
          applicantUserId: 'owner',
          reason: where.id === 'ct-repay' ? '归还总公司代付材料款' : '集团内部资金调度',
          amountCents: 500000n,
          sourceProjectId: where.id === 'ct-repay' ? 'proj-1' : null,
          destinationProjectId: null,
          requiresParallelRepaymentApproval: where.id === 'ct-repay',
          frozenParties: {
            sourceCompany: { name: '调出公司A' },
            destinationCompany: { name: '调入公司B' }
          },
          createdAt: now
        }))
      },
      temporaryContractAdvance: {
        findUnique: jest.fn(async () => ({
          projectId: 'proj-1',
          code: 'ZFK-2026-08',
          status: 'approval_pending',
          applicantUserId: 'owner',
          payerCompanyNameSnapshot: '云南建工总公司',
          payeeNameSnapshot: '临时施工队',
          expectedContractSummary: '临建硬化合同',
          urgencyReason: '雨季抢工',
          requestedAmountCents: 100000n,
          createdAt: now
        }))
      }
    };
    const service = new ApprovalProgressService(db as never, { available: () => false } as never);

    // Contract original & major change increase
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      summary: '主楼钢筋采购合同',
      summaryTags: ['表内', '材料采购', '新签', '专票 13%']
    });
    instance.businessId = 'ver-change';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      summary: '【变更·调增】主楼钢筋采购合同 · 增补地下室钢筋用量',
      summaryTags: ['表内', '材料采购', '重大变更·调增', '专票 13%']
    });

    // External contract outside & upward
    instance.businessType = 'external_contract_application';
    instance.businessId = 'ext-out';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      businessTypeLabel: '表外合同审批',
      summary: '主体劳务分包协议 · 地下室至主体封顶木工班组',
      summaryTags: ['表外', '劳务分包', '税率 9%']
    });
    instance.businessId = 'ext-up';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      businessTypeLabel: '对上合同审批',
      summary: '二标段幕墙总包合同 · 外立面石材及玻璃幕墙',
      summaryTags: ['对上', '专业分包', '税率 9%']
    });

    // Affiliate settlement prefers affiliateNameSnapshot & exposes tags
    instance.businessType = 'settlement';
    instance.businessId = 'set-aff-1';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      payerName: '中建表外施工企业',
      summaryTags: ['表外', '设备租赁']
    });

    // R1 Audit Item 11: contract_work_completion on affiliate contract prefers affiliateNameSnapshot
    instance.businessType = 'contract_work_completion';
    instance.businessId = 'cwc-aff-1';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      payerName: '中建表外施工企业',
      summary: '表外租赁月度履约确认'
    });

    // Payment request advance
    instance.businessType = 'payment_request';
    instance.businessId = 'pay-adv-1';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      summaryTags: ['合同预付', '表内', '材料采购']
    });

    // Spot procurement application
    instance.businessType = 'spot_procurement_version';
    instance.businessId = 'sp-ver-1';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      purchaserName: '采购员老李',
      applicantName: '现场申请人赵六',
      summaryTags: ['专票 13%']
    });

    // Spot procurement payment with material list + purchaser + mixed invoices
    instance.businessType = 'spot_procurement_payment';
    instance.businessId = 'sp-pay-1';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      purchaserName: '采购员老李',
      applicantName: '现场申请人赵六',
      summary: '沥青、碎石 · 现场加急结款',
      summaryTags: ['混合票据']
    });

    // Expense claim (company daily + 3 invoice receipts + preserves '费用报销')
    instance.businessType = 'expense_claim';
    instance.businessId = 'bx-hq-1';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      businessTypeLabel: '费用报销',
      summaryTags: ['公司日常', '有发票（3张）', '差旅费']
    });

    // General procurement with category + item summary
    instance.businessType = 'general_procurement';
    instance.businessId = 'gp-1';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      summary: '总部月度办公补货 · A4打印纸、黑色签字笔等3项',
      summaryTags: ['办公用品', '公司日常']
    });

    // Company transfer (project-scoped repayment + own-fund internal transfer)
    instance.businessType = 'company_transfer';
    instance.businessId = 'ct-repay';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      projectName: '昆明一标段',
      businessTypeLabel: '代付归还审批',
      summaryTags: ['代付归还']
    });
    instance.businessId = 'ct-own';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      businessTypeLabel: '公司互转审批',
      summaryTags: ['内部互转', '公司自有资金']
    });

    // Temporary contract advance
    instance.businessType = 'temporary_contract_advance';
    instance.businessId = 'tca-1';
    expect(await service.detail('inst-summary-1', 'owner')).toMatchObject({
      summaryTags: ['待补合同暂付']
    });
  });
});

describe('PR2 Plan A: 下游即将到我、后续节点催办、V2 节点解析与 all_active/ended 视图', () => {
  it('阻止本人催办自己（含公司级管理层），且拒绝纯财务会计查看人与 super_admin 催办', async () => {
    const files = { canViewApprovalFlow: jest.fn(async () => true) };
    const { service, db } = fixture(files);
    db.user.findMany.mockResolvedValue([
      { id: 'owner', name: '申请人', isActive: true, phone: '13800000001' },
      { id: 'first', name: '综合主管', isActive: true, phone: '13800000002' },
      { id: 'later', name: '项目经理', isActive: true, phone: '13800000003' },
      { id: 'acct', name: '会计小赵', isActive: true, phone: '13800000004' },
      { id: 'admin', name: '系统超管', isActive: true, phone: '13800000005' }
    ]);
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'comprehensive_director' },
      { id: 'p2', key: 'project_manager' },
      { id: 'p3', key: 'finance_accountant' },
      { id: 'p4', key: 'super_admin' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: null },
      { userId: 'later', positionId: 'p2', projectId: 'project' },
      { userId: 'acct', positionId: 'p3', projectId: null },
      { userId: 'admin', positionId: 'p4', projectId: null }
    ]);

    // 1. 当前节点唯一待审人 first（即使持有全局 comprehensive_director 领导岗）也不能催办自己
    const selfView = await service.detail('flow', 'first');
    expect(selfView.myQueueStage).toBe('pending_me');
    expect(selfView.myUpcomingNodeIndex).toBeNull();
    expect(selfView.remindableRecipients).toEqual([]);
    expect(selfView.canRemind).toBe(false);
    expect(selfView.reminderUnavailableReason).toBe('当前待审批人仅为您本人，无需催办');
    await expect(service.remind('flow', 'first', requestId, selfView.reminderToken, ['first'])).rejects.toThrow('当前待审批人仅为您本人');

    // 2. 纯会计查看人（不在审批链）可只读查看，但不可催办
    const acctView = await service.detail('flow', 'acct', true);
    expect(acctView.viewerOnly).toBe(true);
    expect(acctView.myQueueStage).toBe('viewer');
    expect(acctView.canRemind).toBe(false);
    await expect(service.remind('flow', 'acct', requestId, acctView.reminderToken)).rejects.toThrow(ForbiddenException);

    // 3. super_admin 即使传入 allowViewer=true 也绝无催办权
    const adminView = await service.detail('flow', 'admin', true);
    expect(adminView.canRemind).toBe(false);
    await expect(service.remind('flow', 'admin', requestId, adminView.reminderToken)).rejects.toThrow(ForbiddenException);
  });

  it('general_procurement V2 正确解析未来串联节点候选人，且不将纯查看人（会计）写入 participants', async () => {
    const { service, db, instance } = fixture();
    instance.businessType = 'general_procurement';
    instance.businessId = 'gp-v2-1';
    instance.status = 'in_progress';
    instance.currentNodeIndex = 0;
    instance.frozenNodes = [
      { protocolVersion: 1, executionMode: 'serial', name: '项目经理审批', mode: 'any', roleKeys: ['project_manager'], approvedRoleKeys: [] },
      { protocolVersion: 1, executionMode: 'serial', name: '综合部主管审批', mode: 'any', roleKeys: ['comprehensive_director'], approvedRoleKeys: [] }
    ] as unknown as FrozenApprovalNode[];
    const allUsers = [
      { id: 'owner', name: '申请人', isActive: true, phone: '13800000001' },
      { id: 'pm-1', name: '张项目经理', isActive: true, phone: '13800000002' },
      { id: 'comp-1', name: '周综合主管', isActive: true, phone: '13800000003' },
      { id: 'acct-1', name: '钱会计', isActive: true, phone: '13800000004' }
    ];
    db.user.findMany.mockResolvedValue(allUsers);
    (db.user as Record<string, unknown>).findUnique = jest.fn(async ({ where }: { where: { id: string } }) =>
      allUsers.find(u => u.id === where.id) ?? null
    );
    db.position.findMany.mockResolvedValue([
      { id: 'p-pm', key: 'project_manager' },
      { id: 'p-comp', key: 'comprehensive_director' },
      { id: 'p-acct', key: 'finance_accountant' }
    ]);
    const assignments = [
      { userId: 'pm-1', positionId: 'p-pm', projectId: 'project' },
      { userId: 'comp-1', positionId: 'p-comp', projectId: null },
      { userId: 'acct-1', positionId: 'p-acct', projectId: null }
    ];
    db.userPosition.findMany.mockImplementation(async (args?: { where?: { userId?: string; projectId?: string | null } }) => {
      let rows = assignments;
      if (args?.where?.userId) rows = rows.filter(r => r.userId === args.where!.userId);
      if (args?.where && 'projectId' in args.where && args.where.projectId === null) {
        rows = rows.filter(r => r.projectId === null);
      }
      return rows;
    });
    Object.assign(db, {
      generalProcurement: {
        findUnique: jest.fn(async () => ({
          projectId: 'project',
          code: 'ZHCG-V2-001',
          status: 'approval_pending',
          approvalInstanceId: 'flow',
          requestProtocolVersion: 2,
          scope: 'project',
          companyNameSnapshot: '甲公司',
          category: 'office',
          applicantUserId: 'owner',
          applicantNameSnapshot: '申请人',
          reason: '办公电脑采购',
          requestedAmountCents: 500000n,
          estimatedAmount: null,
          lines: [],
          createdAt: new Date('2026-12-20T00:00:00Z')
        }))
      }
    });

    // 节点 1（综合部主管）可直接在参与范围读取，nodes[1].participants 非空，且标记为 upcoming_me
    const compView = await service.detail('flow', 'comp-1', false);
    expect(compView.viewerOnly).toBe(false);
    expect(compView.nodes[1].participants.map(p => p.id)).toEqual(['comp-1']);
    expect(compView.myQueueStage).toBe('upcoming_me');
    expect(compView.myUpcomingNodeIndex).toBe(1);
    expect(compView.myUpcomingNodeName).toBe('综合部主管审批');
    expect(compView.nodesAheadCount).toBe(1);
    expect(compView.totalNodeCount).toBe(2);
    expect(compView.canRemind).toBe(true);

    // 会计（纯查看人）不再被混入 participants：allowViewer=false 拒绝，allowViewer=true 仅只读且不能催办
    await expect(service.detail('flow', 'acct-1', false)).rejects.toThrow('无权查看');
    const acctView = await service.detail('flow', 'acct-1', true);
    expect(acctView.viewerOnly).toBe(true);
    expect(acctView.myQueueStage).toBe('viewer');
    expect(acctView.canRemind).toBe(false);
  });

  it('contract_version V2 冻结候选人陈旧或为空时，后续节点按当前在任岗位解析新任主管', async () => {
    const { service, db, instance } = fixture();
    const fp = 'a'.repeat(64);
    instance.businessType = 'contract_version';
    instance.businessId = 'cv-v2-1';
    instance.flowType = 'contract.approve';
    instance.status = 'in_progress';
    instance.currentNodeIndex = 0;
    instance.frozenNodes = [
      {
        protocolVersion: 1,
        executionMode: 'serial',
        name: '项目经理审批',
        mode: 'any',
        roleKeys: ['project_manager'],
        roleScopesByRole: { project_manager: 'project' },
        candidateUserIdsByRole: { project_manager: ['pm-1'] },
        originatorUserIds: ['owner'],
        approvedRoleKeys: [],
        submissionSnapshot: {
          submissionProtocolVersion: 2,
          contractVersionId: 'cv-v2-1',
          applicantUserId: 'owner',
          documentContentRevision: 1,
          documentContentFingerprint: fp
        }
      },
      {
        protocolVersion: 1,
        executionMode: 'serial',
        name: '合同部主管审批',
        mode: 'any',
        roleKeys: ['contract_director'],
        roleScopesByRole: { contract_director: 'global' },
        candidateUserIdsByRole: { contract_director: ['stale-director'] },
        originatorUserIds: ['owner'],
        approvedRoleKeys: []
      }
    ] as unknown as FrozenApprovalNode[];

    db.user.findMany.mockResolvedValue([
      { id: 'owner', name: '经办人', isActive: true, phone: '13800000001' },
      { id: 'pm-1', name: '项目经理', isActive: true, phone: '13800000002' },
      { id: 'stale-director', name: '离任合同主管', isActive: false, phone: '13800000003' },
      { id: 'new-director', name: '新任合同主管', isActive: true, phone: '13800000004' }
    ]);
    db.position.findMany.mockResolvedValue([
      { id: 'p-pm', key: 'project_manager' },
      { id: 'p-cd', key: 'contract_director' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'pm-1', positionId: 'p-pm', projectId: 'project' },
      { userId: 'new-director', positionId: 'p-cd', projectId: null }
    ]);
    db.approvalInstance.findMany.mockResolvedValue([{ id: 'flow' }] as never);
    (db.$queryRaw as jest.Mock).mockImplementation(async (sql: { strings?: string[] }) => {
      const text = (sql?.strings ?? []).join(' ');
      if (text.includes('FROM "User"')) return [{ id: 'pm-1', isActive: true }];
      if (text.includes('FROM "ProjectMember"')) return [{ userId: 'pm-1', roleKey: 'project_manager' }];
      if (text.includes('FROM "UserPosition"')) return [{ userId: 'pm-1', roleKey: 'project_manager' }];
      return [];
    });
    Object.assign(db, {
      contractVersion: {
        findUnique: jest.fn(async () => ({
          contractId: 'c-1',
          status: 'in_approval',
          amountCents: 100000n,
          numericProtocolVersion: 2,
          documentContentRevision: 1,
          documentContentFingerprint: fp,
          signingSubjectType: 'our_company',
          companyEntityNameSnapshot: '甲公司',
          affiliateNameSnapshot: null,
          changeType: null,
          changeDirection: null,
          changeReason: null,
          invoiceType: null,
          defaultTaxRatePercent: null,
          settlementMode: null
        }))
      },
      contract: {
        findUnique: jest.fn(async () => ({
          projectId: 'project',
          code: 'HT-V2-001',
          temporaryCode: null,
          name: '钢材采购合同',
          counterparty: '乙公司',
          companyEntityName: '甲公司',
          contractTypeKey: 'material_purchase',
          voidedAt: null,
          ownerUserId: 'owner'
        }))
      }
    });

    const newDirectorView = await service.detail('flow', 'new-director', false);
    expect(newDirectorView.viewerOnly).toBe(false);
    expect(newDirectorView.nodes[1].participants.map(p => p.id)).toEqual(['new-director']);
    expect(newDirectorView.myQueueStage).toBe('upcoming_me');
    expect(newDirectorView.myUpcomingNodeIndex).toBe(1);
    expect(newDirectorView.myUpcomingNodeName).toBe('合同部主管审批');
    expect(newDirectorView.nodesAheadCount).toBe(1);
    expect(newDirectorView.canRemind).toBe(true);
  });

  it('view=all_active 合并参与与可查看在途并支持 stage 筛选；view=ended 按 outcome 过滤已通过与已驳回/已撤回', async () => {
    const files = { canViewApprovalFlow: jest.fn(async () => true) };
    const { db, sms } = fixture(files);
    const baseTime = new Date('2026-12-25T10:00:00.000Z');
    const instances = [
      {
        id: 'active-upcoming',
        businessType: 'expense_claim',
        businessId: 'claim-1',
        flowType: 'expense_claim',
        status: 'in_progress',
        currentNodeIndex: 0,
        applicantUserId: 'owner',
        frozenNodes: [
          { name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], candidateUserIdsByRole: { comprehensive_director: ['first'] } },
          { name: '项目经理', mode: 'any', roleKeys: ['project_manager'], candidateUserIdsByRole: { project_manager: ['later'] } }
        ],
        createdAt: baseTime,
        updatedAt: new Date(baseTime.getTime() + 4000)
      },
      {
        id: 'active-viewer-only',
        businessType: 'expense_claim',
        businessId: 'claim-2',
        flowType: 'expense_claim',
        status: 'in_progress',
        currentNodeIndex: 0,
        applicantUserId: 'owner',
        frozenNodes: [
          { name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], candidateUserIdsByRole: { comprehensive_director: ['first'] } }
        ],
        createdAt: baseTime,
        updatedAt: new Date(baseTime.getTime() + 3000)
      },
      {
        id: 'ended-approved',
        businessType: 'expense_claim',
        businessId: 'claim-3',
        flowType: 'expense_claim',
        status: 'approved',
        currentNodeIndex: 1,
        applicantUserId: 'owner',
        frozenNodes: [
          { name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], candidateUserIdsByRole: { comprehensive_director: ['first'] } }
        ],
        createdAt: baseTime,
        updatedAt: new Date(baseTime.getTime() + 2000)
      },
      {
        id: 'ended-rejected',
        businessType: 'expense_claim',
        businessId: 'claim-4',
        flowType: 'expense_claim',
        status: 'rejected',
        currentNodeIndex: 0,
        applicantUserId: 'owner',
        frozenNodes: [
          { name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], candidateUserIdsByRole: { comprehensive_director: ['first'] } }
        ],
        createdAt: baseTime,
        updatedAt: new Date(baseTime.getTime() + 1000)
      }
    ];
    db.approvalInstance.findMany.mockImplementation(async (args?: { where?: { status?: unknown } }) => {
      const statusFilter = args?.where?.status;
      if (typeof statusFilter === 'string') {
        return instances.filter(i => i.status === statusFilter) as never;
      }
      if (statusFilter && typeof statusFilter === 'object') {
        const rec = statusFilter as { in?: string[]; notIn?: string[] };
        if (rec.in) return instances.filter(i => rec.in!.includes(i.status)) as never;
        if (rec.notIn) return instances.filter(i => !rec.notIn!.includes(i.status)) as never;
      }
      return instances as never;
    });
    (db.approvalInstance.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) =>
      (instances.find(i => i.id === where.id) ?? null) as never
    );

    const svc = new ApprovalProgressService(db as never, sms as never, undefined, undefined, files as never);

    // 1. view=all_active 返回参与在途 + 可查看在途（无 !participant 排除），不含已办结
    const allActive = await svc.list('later', undefined, undefined, undefined, 'all_active');
    expect(allActive.items.map(i => i.id)).toEqual(['active-upcoming', 'active-viewer-only']);
    expect(allActive.items[0].myQueueStage).toBe('upcoming_me');
    expect(allActive.items[1].myQueueStage).toBe('viewer');

    // 2. view=all_active + stage 筛选
    const onlyUpcoming = await svc.list('later', undefined, undefined, undefined, 'all_active', { stage: 'upcoming_me' });
    expect(onlyUpcoming.items.map(i => i.id)).toEqual(['active-upcoming']);
    const onlyViewer = await svc.list('later', undefined, undefined, undefined, 'all_active', { stage: 'viewer_only' });
    expect(onlyViewer.items.map(i => i.id)).toEqual(['active-viewer-only']);

    // 3. view=ended 按 outcome 区分
    const endedAll = await svc.list('later', undefined, undefined, undefined, 'ended', { outcome: 'all' });
    expect(endedAll.items.map(i => i.id)).toEqual(['ended-approved', 'ended-rejected']);
    const endedApproved = await svc.list('later', undefined, undefined, undefined, 'ended', { outcome: 'approved' });
    expect(endedApproved.items.map(i => i.id)).toEqual(['ended-approved']);
    const endedRejected = await svc.list('later', undefined, undefined, undefined, 'ended', { outcome: 'rejected_or_withdrawn' });
    expect(endedRejected.items.map(i => i.id)).toEqual(['ended-rejected']);

    // 4. 原 view=viewable 100% 保持只返回 viewerOnly=true
    const legacyViewable = await svc.list('later', undefined, undefined, undefined, 'viewable');
    expect(legacyViewable.items.every(i => i.viewerOnly)).toBe(true);
    expect(legacyViewable.items.map(i => i.id)).not.toContain('active-upcoming');
  });

  it('transitionSmsDuties 兼容 external_contract_application 的 returned 状态并输出退回申请人短信职责', async () => {
    const { service, db, instance, logs } = fixture();
    (db.approvalInstance as unknown as Record<string, unknown>).findFirst = jest.fn().mockResolvedValue({ id: 'flow' });
    instance.businessType = 'external_contract_application';
    instance.flowType = 'external_contract_outside';
    instance.businessId = 'ext-app-returned-1';
    instance.status = 'returned';
    instance.currentNodeIndex = 0;
    instance.frozenNodes = [
      {
        name: '合同部主管',
        mode: 'any',
        roleKeys: ['contract_director'],
        approvedRoleKeys: [],
        protocolVersion: 1,
        executionMode: 'serial',
        candidateUserIdsByRole: { contract_director: ['first'] }
      }
    ] as unknown as FrozenApprovalNode[];
    (db as unknown as Record<string, unknown>).externalContractApplication = {
      findUnique: jest.fn().mockResolvedValue({
        id: 'ext-app-returned-1',
        code: 'BW-2026-RET-01',
        projectId: 'project',
        status: 'returned_for_revision',
        approvalInstanceId: 'flow',
        applicantUserId: 'owner',
        contractName: '测试表外合同',
        createdAt: new Date('2026-12-28T01:00:00.000Z')
      })
    };
    logs.push({
      id: 'ext-ret-1',
      approvalInstanceId: 'flow',
      actorUserId: 'first',
      action: 'return_to_applicant',
      approvedRoleKey: 'contract_director',
      createdAt: new Date('2026-12-28T02:00:00.000Z'),
      comment: '请补充合同附件',
      signatureFileIdSnapshot: null,
      signatureSha256Snapshot: null,
      signatureVersionIdSnapshot: null,
      representedUserId: 'first',
      metadata: {}
    });

    const returnedDuties = await service.transitionSmsDuties(db as never, 'flow', true);
    expect(returnedDuties).toEqual([
      { duty: 'correction', recipients: [expect.objectContaining({ id: 'owner', phone: '13800000001' })] }
    ]);

    // Also accepts canonical returned_to_applicant and terminal rejected
    instance.status = 'returned_to_applicant';
    await expect(service.transitionSmsDuties(db as never, 'flow', true)).resolves.toEqual([
      { duty: 'correction', recipients: [expect.objectContaining({ id: 'owner' })] }
    ]);

    instance.status = 'rejected';
    (db as unknown as { externalContractApplication: { findUnique: jest.Mock } }).externalContractApplication.findUnique
      .mockResolvedValueOnce({
        id: 'ext-app-returned-1',
        code: 'BW-2026-RET-01',
        projectId: 'project',
        status: 'rejected',
        approvalInstanceId: 'flow',
        applicantUserId: 'owner',
        contractName: '测试表外合同',
        createdAt: new Date('2026-12-28T01:00:00.000Z')
      });
    // Without a reject action log, correction duty must not emit
    await expect(service.transitionSmsDuties(db as never, 'flow', true)).resolves.toEqual([]);
  });

  it('transitionSmsDuties 支持 project_fund_plan 的串联待办、退回上一节点、驳回与撤回/停用自动取消', async () => {
    const { service, db, instance, logs } = fixture();
    (db.approvalInstance as unknown as Record<string, unknown>).findFirst = jest.fn().mockResolvedValue({ id: 'flow' });
    instance.businessType = 'project_fund_plan';
    instance.flowType = 'payment_plan.approve';
    instance.businessId = 'plan-sms-1';
    instance.status = 'in_progress';
    instance.currentNodeIndex = 0;
    instance.frozenNodes = [
      {
        name: '综合部主管',
        mode: 'any',
        roleKeys: ['comprehensive_director'],
        approvedRoleKeys: [],
        protocolVersion: 1,
        executionMode: 'serial',
        candidateUserIds: ['first'],
        candidateUserIdsByRole: { comprehensive_director: ['first'] }
      },
      {
        name: '财务主管',
        mode: 'any',
        roleKeys: ['finance_director'],
        approvedRoleKeys: [],
        protocolVersion: 1,
        executionMode: 'serial',
        candidateUserIds: ['later'],
        candidateUserIdsByRole: { finance_director: ['later'] }
      }
    ] as unknown as FrozenApprovalNode[];
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'comprehensive_director' },
      { id: 'p2', key: 'finance_director' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', projectId: null, positionId: 'p1' },
      { userId: 'later', projectId: null, positionId: 'p2' }
    ]);
    let planState = {
      projectId: 'project',
      code: 'ZJJH-20261228-001',
      status: 'in_approval',
      currentApprovalInstanceId: 'flow',
      title: '第 52 周资金计划',
      periodStartDate: '2026-12-28',
      periodEndDate: '2027-01-03',
      ourCompanyTotalCents: 100000n,
      affiliateTotalCents: 0n,
      itemCount: 1,
      createdByUserId: 'owner',
      submittedByUserId: 'owner',
      submittedAt: new Date('2026-12-28T01:00:00.000Z'),
      createdAt: new Date('2026-12-28T01:00:00.000Z')
    };
    (db as unknown as Record<string, unknown>).paymentPlan = {
      findUnique: jest.fn(async () => planState)
    };

    // 1. Active node 0 duty
    await expect(service.transitionSmsDuties(db as never, 'flow', false)).resolves.toEqual([
      { duty: 0, recipients: [expect.objectContaining({ id: 'first' })] }
    ]);

    // 2. Advance to node 1 -> only node 1 recipient
    instance.currentNodeIndex = 1;
    await expect(service.transitionSmsDuties(db as never, 'flow', false)).resolves.toEqual([
      { duty: 1, recipients: [expect.objectContaining({ id: 'later' })] }
    ]);

    // 3. Withdrawn -> empty (cancels stale queued intents)
    instance.status = 'withdrawn';
    planState = { ...planState, status: 'draft' };
    await expect(service.transitionSmsDuties(db as never, 'flow', false)).resolves.toEqual([]);

    // 4. Rejected -> correction duty emitted to applicant
    instance.status = 'rejected';
    planState = { ...planState, status: 'rejected' };
    logs.push({
      id: 'plan-rej-1',
      approvalInstanceId: 'flow',
      actorUserId: 'later',
      action: 'reject',
      approvedRoleKey: 'finance_director',
      createdAt: new Date('2026-12-28T03:00:00.000Z'),
      comment: '金额需核对',
      signatureFileIdSnapshot: null,
      signatureSha256Snapshot: null,
      signatureVersionIdSnapshot: null,
      representedUserId: 'later',
      metadata: {}
    });
    await expect(service.transitionSmsDuties(db as never, 'flow', true)).resolves.toEqual([
      { duty: 'correction', recipients: [expect.objectContaining({ id: 'owner', phone: '13800000001' })] }
    ]);

    // 5. Inactive project suppresses duties
    db.project.findUnique.mockResolvedValueOnce({ name: '测试项目', isActive: false });
    await expect(service.transitionSmsDuties(db as never, 'flow', true)).resolves.toEqual([]);
  });

  it('ApprovalTransitionNotificationService 将 project_fund_plan 接入 Outbox/Digest（含 lockRound、manualRemindMatch、return_to_previous 纪元与撤回自动取消）', async () => {
    const { service, db, instance, logs } = fixture();
    (db.approvalInstance as unknown as Record<string, unknown>).findFirst = jest.fn().mockResolvedValue({ id: 'flow' });
    instance.businessType = 'project_fund_plan';
    instance.flowType = 'payment_plan.approve';
    instance.businessId = 'plan-outbox-e2e';
    instance.status = 'in_progress';
    instance.currentNodeIndex = 0;
    instance.frozenNodes = [
      {
        name: '综合部主管',
        mode: 'any',
        roleKeys: ['comprehensive_director'],
        approvedRoleKeys: [],
        protocolVersion: 1,
        executionMode: 'serial',
        candidateUserIds: ['first'],
        candidateUserIdsByRole: { comprehensive_director: ['first'] }
      },
      {
        name: '财务主管',
        mode: 'any',
        roleKeys: ['finance_director'],
        approvedRoleKeys: [],
        protocolVersion: 1,
        executionMode: 'serial',
        candidateUserIds: ['later'],
        candidateUserIdsByRole: { finance_director: ['later'] }
      }
    ] as unknown as FrozenApprovalNode[];
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'comprehensive_director' },
      { id: 'p2', key: 'finance_director' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', projectId: null, positionId: 'p1' },
      { userId: 'later', projectId: null, positionId: 'p2' }
    ]);
    let planStatus = 'in_approval';
    (db as unknown as Record<string, unknown>).paymentPlan = {
      findUnique: jest.fn(async () => ({
        projectId: 'project',
        code: 'ZJJH-E2E-001',
        status: planStatus,
        currentApprovalInstanceId: 'flow',
        title: '周度资金计划',
        periodStartDate: '2026-12-28',
        periodEndDate: '2027-01-03',
        ourCompanyTotalCents: 100000n,
        affiliateTotalCents: 0n,
        itemCount: 1,
        createdByUserId: 'owner',
        submittedByUserId: 'owner',
        submittedAt: new Date('2026-12-28T01:00:00.000Z'),
        createdAt: new Date('2026-12-28T01:00:00.000Z')
      }))
    };

    const auditRows: Array<Record<string, unknown>> = [];
    const rawSqlCalls: string[] = [];
    (db.approvalActionLog as unknown as Record<string, unknown>).count = jest.fn(async () =>
      logs.filter((l) => l.action === 'return_to_previous' || l.action === 'reject_previous').length
    );
    (db as unknown as Record<string, unknown>).auditLog = {
      createMany: jest.fn(async ({ data, skipDuplicates }: { data: Array<Record<string, unknown>>; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const item of data) {
          if (skipDuplicates && auditRows.some((r) => r.id === item.id)) continue;
          auditRows.push({ createdAt: new Date('2026-12-28T01:00:00.000Z'), ...item });
          count += 1;
        }
        return { count };
      }),
      findFirst: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        auditRows.find((r) => where.id.in.includes(String(r.id))) ?? null
      )
    };
    (db.$queryRaw as jest.Mock).mockImplementation(async (sqlObj: unknown) => {
      const text = Array.isArray((sqlObj as { strings?: string[] })?.strings)
        ? (sqlObj as { strings: string[] }).strings.join(' ')
        : '';
      rawSqlCalls.push(text);
      if (text.includes('FROM "AuditLog" queued')) {
        return auditRows.filter(
          (q) =>
            q.businessType === 'approval_transition_duty_notification' &&
            q.action === 'queued' &&
            !auditRows.some(
              (o) =>
                o.businessType === 'approval_transition_duty_notification' &&
                (o.metadata as Record<string, unknown> | null)?.intentId === q.id
            )
        );
      }
      return [];
    });
    (db as unknown as Record<string, unknown>).$transaction = jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(db));

    const sms = {
      available: jest.fn().mockReturnValue(true),
      send: jest.fn().mockResolvedValue({ status: 'accepted' }),
      sendForRoute: jest.fn().mockResolvedValue({ status: 'accepted' })
    } as unknown as ApprovalSmsService;
    const transitionService = new ApprovalTransitionNotificationService(db as never, sms, service);

    // 1. Initial submit queues node 0 intent
    expect(await transitionService.queue(db as never, 'flow', 'owner', false)).toBe(true);
    expect(auditRows.filter((r) => r.action === 'queued')).toHaveLength(1);

    // 2. Digest collector locks PaymentPlan before ApprovalInstance and exposes approval_instance manualRemindMatch + payment domain
    const candidates = await (
      transitionService as unknown as {
        collectDigestCandidates: () => Promise<Array<{ recipientId: string; domain: string; manualRemindMatch?: unknown }>>;
      }
    ).collectDigestCandidates();
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      recipientId: 'first',
      domain: 'payment',
      manualRemindMatch: { kind: 'approval_instance', approvalInstanceId: 'flow', nodeIndex: 0 }
    });
    const planLockIdx = rawSqlCalls.findIndex((q) => q.includes('FROM "PaymentPlan"') && q.includes('FOR UPDATE'));
    const roundLockIdx = rawSqlCalls.findIndex((q) => q.includes('FROM "ApprovalInstance"') && q.includes('FOR UPDATE'));
    expect(planLockIdx).toBeGreaterThanOrEqual(0);
    expect(roundLockIdx).toBeGreaterThan(planLockIdx);

    // 3. After return_to_previous back to node 0, returnEpoch increments so a brand-new dedup key is queued
    logs.push({
      id: 'ret-prev-1',
      approvalInstanceId: 'flow',
      actorUserId: 'later',
      action: 'return_to_previous',
      approvedRoleKey: 'finance_director',
      createdAt: new Date('2026-12-28T02:00:00.000Z'),
      comment: '退回核对',
      signatureFileIdSnapshot: null,
      signatureSha256Snapshot: null,
      signatureVersionIdSnapshot: null,
      representedUserId: 'later',
      metadata: { nodeIndex: 1, returnToNodeIndex: 0 }
    });
    expect(await transitionService.queue(db as never, 'flow', 'later', false)).toBe(true);
    expect(auditRows.filter((r) => r.action === 'queued')).toHaveLength(2);

    // 4. Withdrawing plan cancels all queued intents during digest scan (0 candidates emitted)
    instance.status = 'withdrawn';
    planStatus = 'draft';
    const afterWithdraw = await (
      transitionService as unknown as {
        collectDigestCandidates: () => Promise<unknown[]>;
      }
    ).collectDigestCandidates();
    expect(afterWithdraw).toEqual([]);
    expect(auditRows.filter((r) => r.action === 'cancelled')).toHaveLength(2);
  });
});

describe('Pre-Production Hardening Track 2 regressions (P0-2, P1-6, P1-7, P1-10b, P2-3)', () => {
  it('P0-2: enforces global-only 7-role D11 confidentiality for fund_account_balance_registration, registered_principal_return, outbound_loan, and outbound_loan_write_off (rejecting project-scoped finance roles)', async () => {
    const { service, db, instance, users } = fixture();
    users.push(
      { id: 'proj-fd', name: '项目财务主管', isActive: true, phone: '13800000011' },
      { id: 'global-fa', name: '全局会计', isActive: true, phone: '13800000012' }
    );
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'comprehensive_director' },
      { id: 'p2', key: 'finance_director' },
      { id: 'p3', key: 'finance_accountant' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: null },
      { userId: 'proj-fd', positionId: 'p2', projectId: 'project' },
      { userId: 'global-fa', positionId: 'p3', projectId: null }
    ]);
    Object.assign(db, {
      fundAccountBalanceRegistration: {
        findUnique: jest.fn(async () => ({
          accountId: 'acc-1',
          status: 'pending_review',
          kind: 'reconciliation',
          approvalInstanceId: 'flow',
          createdByUserId: 'owner',
          evidenceReference: 'YE-001',
          reason: '核对',
          balanceYuan: { toString: () => '1000.00' },
          createdAt: new Date('2026-12-20T00:00:00.000Z')
        }))
      },
      registeredPrincipalReturnApplication: {
        findUnique: jest.fn(async () => ({
          projectId: 'project',
          contributorName: '出资人甲',
          status: 'pending',
          approvalInstanceId: 'flow',
          createdByUserId: 'owner',
          requestedYuan: { toString: () => '5000.00' },
          reason: '归还本金',
          createdAt: new Date('2026-12-20T00:00:00.000Z')
        }))
      },
      outboundLoan: {
        findUnique: jest.fn(async () => ({
          projectId: 'project',
          code: 'CJ-001',
          borrowerNameSnapshot: '外部借款人',
          accountNameSnapshot: '公司户',
          fundingChannel: 'company',
          preferredFundingChannel: 'company',
          externalChannelLabel: null,
          reason: '临时拆借',
          amountYuan: { toString: () => '20000.00' },
          status: 'approval_pending',
          approvalInstanceId: 'flow',
          createdByUserId: 'owner',
          createdAt: new Date('2026-12-20T00:00:00.000Z')
        }))
      },
      outboundLoanWriteOff: {
        findUnique: jest.fn(async () => ({
          projectId: 'project',
          code: 'HX-001',
          borrowerNameSnapshot: '外部借款人',
          fundingChannel: 'public_cash',
          sourceCompanyEntity: null,
          reason: '坏账核销',
          amountYuan: { toString: () => '1000.00' },
          status: 'approval_pending',
          approvalInstanceId: 'flow',
          requestedByUserId: 'owner',
          createdAt: new Date('2026-12-20T00:00:00.000Z')
        }))
      }
    });

    for (const businessType of [
      'fund_account_balance_registration',
      'registered_principal_return',
      'outbound_loan',
      'outbound_loan_write_off'
    ] as const) {
      instance.businessType = businessType;
      instance.frozenNodes = [
        { name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], candidateUserIdsByRole: { comprehensive_director: ['first'] } }
      ] as FrozenApprovalNode[];
      await expect(service.detail('flow', 'proj-fd', true)).rejects.toThrow('审批流程不存在或无权查看');
      const allowed = await service.detail('flow', 'global-fa', true);
      expect(allowed.viewerOnly).toBe(true);
    }
  });

  it('P1-6: aligns serial return_to_previous rollback with node_skipped and returnToNodeIndex/targetNodeIndex so signatures and approved_by_me stay accurate', async () => {
    const { service, instance, logs, users, db } = fixture();
    users.push({ id: 'chair', name: '董事长', isActive: true, phone: '13800000099' });
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'project_manager' },
      { id: 'p2', key: 'finance_director' },
      { id: 'p3', key: 'chairman' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: 'project' },
      { userId: 'later', positionId: 'p2', projectId: null },
      { userId: 'chair', positionId: 'p3', projectId: null }
    ]);
    instance.currentNodeIndex = 0;
    instance.frozenNodes = [
      { protocolVersion: 1, executionMode: 'serial', name: '项目经理审批', mode: 'any', roleKeys: ['project_manager'], candidateUserIdsByRole: { project_manager: ['first'] }, approvedRoleKeys: [] },
      { protocolVersion: 1, executionMode: 'serial', name: '财务主管审批', mode: 'any', roleKeys: ['finance_director'], candidateUserIdsByRole: { finance_director: ['later'] }, approvedRoleKeys: [] },
      { protocolVersion: 1, executionMode: 'serial', name: '董事长终审', mode: 'any', roleKeys: ['chairman'], candidateUserIdsByRole: { chairman: ['chair'] }, approvedRoleKeys: [] }
    ] as FrozenApprovalNode[];
    logs.push(
      { id: 'a0', approvalInstanceId: 'flow', actorUserId: 'first', action: 'approve', approvedRoleKey: 'project_manager', createdAt: new Date('2026-12-20T01:00:00Z'), metadata: { approverName: '综合主管', nodeIndex: 0 } } as unknown as ApprovalActionLog,
      { id: 's1', approvalInstanceId: 'flow', actorUserId: 'first', action: 'node_skipped', approvedRoleKey: null, createdAt: new Date('2026-12-20T01:00:01Z'), metadata: { nodeIndex: 1 } } as unknown as ApprovalActionLog,
      { id: 'r0', approvalInstanceId: 'flow', actorUserId: 'chair', action: 'return_to_previous', approvedRoleKey: 'chairman', createdAt: new Date('2026-12-20T02:00:00Z'), comment: '需重核', metadata: { nodeIndex: 2, returnToNodeIndex: 0 } } as unknown as ApprovalActionLog
    );

    const detailForNode0 = await service.detail('flow', 'first');
    expect(detailForNode0.nodes[0].signatures).toEqual([]);
    expect(detailForNode0.nodes[0].status).toBe('处理中');
    expect(detailForNode0.myQueueStage).toBe('pending_me');

    // Now node 0 approves, node 1 skipped, node 2 stays active (no rollback) -> node 0 keeps signature & approved_by_me
    logs.pop();
    instance.currentNodeIndex = 2;
    const afterSkip = await service.detail('flow', 'first');
    expect(afterSkip.nodes[0].signatures).toHaveLength(1);
    expect(afterSkip.myQueueStage).toBe('approved_by_me');
  });

  it('P1-7: classifies voided approved unpaid temporary_contract_advance as voided ("已作废") under rejected_or_withdrawn and excludes it from approved archive', async () => {
    const { service, db, instance } = fixture();
    instance.businessType = 'temporary_contract_advance';
    instance.businessId = 'adv-void-1';
    instance.status = 'approved';
    instance.currentNodeIndex = 2;
    let advanceStatus = 'abandoned';
    Object.assign(db, {
      temporaryContractAdvance: {
        findUnique: jest.fn(async () => ({
          projectId: 'project',
          code: 'ZFK-VOID-001',
          status: advanceStatus,
          applicantUserId: 'owner',
          payerCompanyNameSnapshot: '建工公司',
          payeeNameSnapshot: '钢材商',
          expectedContractSummary: '主体钢材',
          urgencyReason: '急付',
          requestedAmountCents: 100_000n,
          createdAt: new Date('2026-12-20T00:00:00Z')
        }))
      }
    });

    const detail = await service.detail('flow', 'owner');
    expect(detail.status).toBe('voided');
    expect(detail.resultLabel).toBe('已作废');

    const approvedEnded = await service.list('owner', undefined, undefined, undefined, 'ended', { outcome: 'approved' });
    expect(approvedEnded.items).toEqual([]);

    const rejectedEnded = await service.list('owner', undefined, undefined, undefined, 'ended', { outcome: 'rejected_or_withdrawn' });
    expect(rejectedEnded.items).toHaveLength(1);
    expect(rejectedEnded.items[0]).toMatchObject({
      businessType: 'temporary_contract_advance',
      businessId: 'adv-void-1',
      status: 'voided',
      resultLabel: '已作废'
    });

    // Non-voided approved advance stays in approved archive
    advanceStatus = 'approved_pending_payment';
    const normalApproved = await service.list('owner', undefined, undefined, undefined, 'ended', { outcome: 'approved' });
    expect(normalApproved.items).toHaveLength(1);
    expect(normalApproved.items[0]).toMatchObject({ status: 'approved', resultLabel: '已通过' });
  });

  it('P1-10b: prevents global remind leaders from viewing draft spot_procurement_version or returned general_procurement', async () => {
    const { service, db, instance, users } = fixture();
    users.push({ id: 'chair', name: '董事长', isActive: true, phone: '13800000088' });
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'comprehensive_director' },
      { id: 'p-chair', key: 'chairman' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: null },
      { userId: 'chair', positionId: 'p-chair', projectId: null }
    ]);

    // 1. spot_procurement_version with versionStatus === "draft"
    instance.businessType = 'spot_procurement_version';
    instance.businessId = 'spv-draft-1';
    Object.assign(db, {
      spotProcurementVersion: {
        findUnique: jest.fn(async () => ({
          procurementId: 'sp-1',
          status: 'draft',
          handlerUserId: 'owner',
          reason: '草稿采购',
          note: null,
          totalAmountCents: 1000n,
          estimatedTotalAmount: null,
          supplierNameSnapshot: '供应商',
          applicationNameSnapshot: '张志娟',
          purchaserNameSnapshot: null,
          submittedAt: null,
          createdAt: new Date('2026-12-20T00:00:00Z')
        }))
      },
      spotProcurement: {
        findUnique: jest.fn(async () => ({
          projectId: 'project',
          code: 'LC-001',
          status: 'in_progress',
          applicantUserId: 'owner',
          handlerUserId: 'owner',
          supplierNameSnapshot: '供应商'
        }))
      }
    });
    await expect(service.detail('flow', 'chair', true)).rejects.toThrow('审批流程不存在或无权查看');
    await expect(service.detail('flow', 'owner', true)).resolves.toMatchObject({ businessId: 'spv-draft-1' });

    // 2. general_procurement with status === "returned"
    instance.businessType = 'general_procurement';
    instance.businessId = 'gp-ret-1';
    Object.assign(db, {
      generalProcurement: {
        findUnique: jest.fn(async () => ({
          projectId: 'project',
          code: 'CG-001',
          scope: 'project',
          category: 'office',
          requestProtocolVersion: 2,
          reason: '退回修改草稿',
          requestedAmountCents: 5000n,
          estimatedAmount: null,
          status: 'returned',
          approvalInstanceId: 'flow',
          applicantUserId: 'owner',
          applicantNameSnapshot: '张志娟',
          companyNameSnapshot: '建工公司',
          lines: [],
          createdAt: new Date('2026-12-20T00:00:00Z')
        }))
      }
    });
    await expect(service.detail('flow', 'chair', true)).rejects.toThrow('审批流程不存在或无权查看');
    await expect(service.detail('flow', 'owner', true)).resolves.toMatchObject({ businessId: 'gp-ret-1' });
  });

  it('P2-3: preserves pagination nextCursor on empty page when inst is empty and ind exhausts SCAN_LIMIT with scanWatermark', async () => {
    const { db, sms, pilot } = fixture();
    db.approvalInstance.findMany.mockResolvedValue([]);
    const wm = { updatedAt: '2026-12-19T00:00:00.000Z', id: 'independent:contract_seal:hidden-199' };
    const indStub = {
      supports: jest.fn(() => false),
      listForMerge: jest.fn()
        .mockResolvedValueOnce({ items: [], hasMore: true, scanWatermark: wm })
        .mockResolvedValueOnce({
          items: [{ id: 'independent:contract_seal:visible-201', updatedAt: '2026-12-18T00:00:00.000Z', status: 'approved' }],
          hasMore: false,
          scanWatermark: null
        })
    };
    const service = new ApprovalProgressService(
      db as unknown as PrismaService,
      sms as unknown as ApprovalSmsService,
      indStub as never,
      pilot as never
    );

    const page1 = await service.list('owner', undefined, undefined, undefined, 'ended', { outcome: 'approved' });
    expect(page1.items).toEqual([]);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await service.list('owner', page1.nextCursor!, undefined, undefined, 'ended', { outcome: 'approved' });
    expect(page2.items.map((item) => item.id)).toEqual(['independent:contract_seal:visible-201']);
    expect(page2.nextCursor).toBeNull();
  });

  it('P0-2 (audit follow-up): never falls through to files.canViewApprovalFlow for D11 confidential types and enforces project_manager D11 boundary', async () => {
    const files = { canViewApprovalFlow: jest.fn(async () => true) };
    const { service, db, instance, users } = fixture(files);
    users.push(
      { id: 'proj-fd', name: '项目级财务主管', isActive: true, phone: '13800000011' },
      { id: 'proj-cd', name: '项目级综合主管', isActive: true, phone: '13800000012' },
      { id: 'proj-pm', name: '项目经理', isActive: true, phone: '13800000013' },
      { id: 'other-pm', name: '他项目经理', isActive: true, phone: '13800000014' },
      { id: 'global-fa', name: '公司会计', isActive: true, phone: '13800000015' }
    );
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'comprehensive_director' },
      { id: 'p2', key: 'finance_director' },
      { id: 'p3', key: 'finance_accountant' },
      { id: 'p4', key: 'project_manager' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: null },
      { userId: 'proj-fd', positionId: 'p2', projectId: 'project' },
      { userId: 'proj-cd', positionId: 'p1', projectId: 'project' },
      { userId: 'proj-pm', positionId: 'p4', projectId: 'project' },
      { userId: 'other-pm', positionId: 'p4', projectId: 'other-project' },
      { userId: 'global-fa', positionId: 'p3', projectId: null }
    ]);
    let outboundLoanEntryMode: 'approval' | 'backfill' = 'approval';
    Object.assign(db, {
      fundAccountBalanceRegistration: {
        findUnique: jest.fn(async () => ({
          accountId: 'acc-1',
          status: 'pending_review',
          kind: 'reconciliation',
          approvalInstanceId: 'flow',
          createdByUserId: 'owner',
          evidenceReference: 'YE-001',
          reason: '核对',
          balanceYuan: { toString: () => '1000.00' },
          createdAt: new Date('2026-12-20T00:00:00.000Z')
        }))
      },
      registeredPrincipalReturnApplication: {
        findUnique: jest.fn(async () => ({
          projectId: 'project',
          contributorName: '出资人甲',
          status: 'pending',
          approvalInstanceId: 'flow',
          createdByUserId: 'owner',
          requestedYuan: { toString: () => '5000.00' },
          reason: '归还本金',
          createdAt: new Date('2026-12-20T00:00:00.000Z')
        }))
      },
      outboundLoan: {
        findUnique: jest.fn(async () => ({
          projectId: 'project',
          code: 'CJ-001',
          entryMode: outboundLoanEntryMode,
          borrowerNameSnapshot: '外部借款人',
          accountNameSnapshot: '公司户',
          fundingChannel: 'company',
          preferredFundingChannel: 'company',
          externalChannelLabel: null,
          reason: '临时拆借',
          amountYuan: { toString: () => '20000.00' },
          status: 'approval_pending',
          approvalInstanceId: 'flow',
          createdByUserId: 'owner',
          createdAt: new Date('2026-12-20T00:00:00.000Z')
        }))
      },
      outboundLoanWriteOff: {
        findUnique: jest.fn(async () => ({
          projectId: 'project',
          code: 'HX-001',
          borrowerNameSnapshot: '外部借款人',
          fundingChannel: 'public_cash',
          sourceCompanyEntity: null,
          reason: '坏账核销',
          amountYuan: { toString: () => '1000.00' },
          status: 'approval_pending',
          approvalInstanceId: 'flow',
          requestedByUserId: 'owner',
          createdAt: new Date('2026-12-20T00:00:00.000Z')
        }))
      }
    });
    instance.frozenNodes = [
      { name: '综合部主管', mode: 'any', roleKeys: ['comprehensive_director'], candidateUserIdsByRole: { comprehensive_director: ['first'] } }
    ] as FrozenApprovalNode[];

    for (const businessType of [
      'fund_account_balance_registration',
      'registered_principal_return',
      'outbound_loan',
      'outbound_loan_write_off'
    ] as const) {
      instance.businessType = businessType;
      // Even when files.canViewApprovalFlow returns true, project-scoped finance/comprehensive MUST be denied AND canViewApprovalFlow must NOT be called
      await expect(service.detail('flow', 'proj-fd', true)).rejects.toThrow('审批流程不存在或无权查看');
      await expect(service.detail('flow', 'proj-cd', true)).rejects.toThrow('审批流程不存在或无权查看');
      await expect(service.detail('flow', 'other-pm', true)).rejects.toThrow('审批流程不存在或无权查看');
      expect(files.canViewApprovalFlow).not.toHaveBeenCalled();

      // Global D11 role remains allowed
      const globalAllowed = await service.detail('flow', 'global-fa', true);
      expect(globalAllowed.viewerOnly).toBe(true);
    }

    // D11 project_manager boundary: allowed for own project's outbound_loan (approval) & outbound_loan_write_off,
    // DENIED for backfill outbound_loan, fund_account_balance_registration, and registered_principal_return.
    instance.businessType = 'outbound_loan';
    outboundLoanEntryMode = 'approval';
    expect((await service.detail('flow', 'proj-pm', true)).viewerOnly).toBe(true);

    outboundLoanEntryMode = 'backfill';
    await expect(service.detail('flow', 'proj-pm', true)).rejects.toThrow('审批流程不存在或无权查看');

    instance.businessType = 'outbound_loan_write_off';
    expect((await service.detail('flow', 'proj-pm', true)).viewerOnly).toBe(true);

    instance.businessType = 'fund_account_balance_registration';
    await expect(service.detail('flow', 'proj-pm', true)).rejects.toThrow('审批流程不存在或无权查看');

    instance.businessType = 'registered_principal_return';
    await expect(service.detail('flow', 'proj-pm', true)).rejects.toThrow('审批流程不存在或无权查看');

    expect(files.canViewApprovalFlow).not.toHaveBeenCalled();
  });

  it('P0-3: strips revoked and expired delegate assignments so ex-delegates immediately lose pending status and flow access', async () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 86_400_000);
    const { service, db, instance } = fixture();
    instance.businessType = 'payment_request';
    instance.businessId = 'pay-p03-1';
    instance.flowType = 'payment.approve';
    instance.status = 'in_progress';
    instance.currentNodeIndex = 0;
    instance.frozenNodes = [
      {
        name: '董事长/总经理',
        mode: 'any',
        roleKeys: ['general_manager'],
        approvedRoleKeys: [],
        candidateUserIdsByRole: { general_manager: ['gm-1'] },
        assignments: [
          {
            kind: 'delegate',
            fromUserId: 'gm-1',
            fromRoleKey: 'general_manager',
            toUserId: 'revoked-delegate',
            delegationId: 'del-rev-p03',
            startsAt: past.toISOString(),
            endsAt: future.toISOString()
          },
          {
            kind: 'delegate',
            fromUserId: 'gm-1',
            fromRoleKey: 'general_manager',
            toUserId: 'expired-delegate',
            delegationId: 'del-exp-p03',
            startsAt: new Date(Date.now() - 86_400_000 * 2).toISOString(),
            endsAt: past.toISOString()
          },
          {
            kind: 'delegate',
            fromUserId: 'gm-1',
            fromRoleKey: 'general_manager',
            toUserId: 'active-delegate',
            delegationId: 'del-active-p03',
            startsAt: past.toISOString(),
            endsAt: future.toISOString()
          }
        ]
      }
    ] as unknown as FrozenApprovalNode[];

    db.user.findMany.mockResolvedValue([
      { id: 'owner', name: '申请人', isActive: true, phone: '13800000001' },
      { id: 'gm-1', name: '总经理', isActive: true, phone: '13800000002' },
      { id: 'revoked-delegate', name: '被撤销受托人', isActive: true, phone: '13800000003' },
      { id: 'expired-delegate', name: '已过期受托人', isActive: true, phone: '13800000004' },
      { id: 'active-delegate', name: '有效受托人', isActive: true, phone: '13800000005' }
    ]);
    db.position.findMany.mockResolvedValue([{ id: 'p-gm', key: 'general_manager' }]);
    db.userPosition.findMany.mockResolvedValue([{ userId: 'gm-1', positionId: 'p-gm', projectId: null }]);
    db.approvalDelegation.findMany.mockImplementation(async (args?: { where?: { enabled?: boolean } }) => {
      if (args?.where?.enabled === true) return [];
      return [
        {
          id: 'del-rev-p03',
          fromUserId: 'gm-1',
          toUserId: 'revoked-delegate',
          enabled: false,
          startsAt: past,
          endsAt: future,
          resourceType: 'payment_request',
          resourceId: 'pay-p03-1'
        },
        {
          id: 'del-exp-p03',
          fromUserId: 'gm-1',
          toUserId: 'expired-delegate',
          enabled: true,
          startsAt: new Date(Date.now() - 86_400_000 * 2),
          endsAt: past,
          resourceType: 'payment_request',
          resourceId: 'pay-p03-1'
        },
        {
          id: 'del-active-p03',
          fromUserId: 'gm-1',
          toUserId: 'active-delegate',
          enabled: true,
          startsAt: past,
          endsAt: future,
          resourceType: 'payment_request',
          resourceId: 'pay-p03-1'
        }
      ];
    });
    Object.assign(db, {
      paymentRequest: {
        findUnique: jest.fn(async () => ({
          id: 'pay-p03-1',
          projectId: 'project',
          contractId: null,
          contractVersionId: null,
          settlementId: null,
          affiliateContractFactId: null,
          sourceType: 'contract_advance',
          paymentSubjectType: 'our_company',
          code: 'FK-P03-01',
          status: 'approval_pending',
          paymentMatter: '测试委托验活',
          amountCalculationExplanation: null,
          requestedAmountCents: 10000n,
          createdAt: past
        }))
      }
    });

    const ownerView = await service.detail('flow', 'owner');
    expect(ownerView.nodes[0].participants.map(u => u.id)).toEqual(['gm-1', 'active-delegate']);
    expect(ownerView.nodes[0].participants.map(u => u.id)).not.toContain('revoked-delegate');
    expect(ownerView.nodes[0].participants.map(u => u.id)).not.toContain('expired-delegate');
    expect(ownerView.remindableRecipients.map(u => u.id)).toEqual(['gm-1', 'active-delegate']);

    await expect(service.detail('flow', 'revoked-delegate')).rejects.toThrow('无权查看');
    await expect(service.detail('flow', 'expired-delegate')).rejects.toThrow('无权查看');
    const activeView = await service.detail('flow', 'active-delegate');
    expect(activeView.myQueueStage).toBe('pending_me');
  });

  it('displays skipped nodes as 已跳过, excludes them from nodesAheadCount, and labels node_skipped logs as 已跳过', async () => {
    const { service, instance, logs, users, db } = fixture();
    users.push({ id: 'chair', name: '董事长', isActive: true, phone: '13800000099' });
    db.position.findMany.mockResolvedValue([
      { id: 'p1', key: 'project_manager' },
      { id: 'p2', key: 'engineering_director' },
      { id: 'p3', key: 'contract_director' },
      { id: 'p4', key: 'chairman' }
    ]);
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: 'project' },
      { userId: 'later', positionId: 'p3', projectId: null },
      { userId: 'chair', positionId: 'p4', projectId: null }
    ]);
    instance.currentNodeIndex = 0;
    instance.frozenNodes = [
      { protocolVersion: 1, executionMode: 'serial', name: '项目经理', mode: 'any', roleKeys: ['project_manager'], candidateUserIdsByRole: { project_manager: ['first'] }, approvedRoleKeys: [] },
      { protocolVersion: 1, executionMode: 'serial', name: '项目技术总工', mode: 'any', roleKeys: ['engineering_director'], candidateUserIdsByRole: { engineering_director: [] }, approvedRoleKeys: [], skipped: true, skipReason: 'project_engineering_director_unconfigured' },
      { protocolVersion: 1, executionMode: 'serial', name: '合同部主管', mode: 'any', roleKeys: ['contract_director'], candidateUserIdsByRole: { contract_director: ['later'] }, approvedRoleKeys: [] },
      { protocolVersion: 1, executionMode: 'serial', name: '董事长/总经理', mode: 'any', roleKeys: ['chairman'], candidateUserIdsByRole: { chairman: ['chair'] }, approvedRoleKeys: [] }
    ] as FrozenApprovalNode[];

    // While node 0 is pending and node 1 is skipped, node 2 (later) should see nodesAheadCount = 1 (not 2)
    const upcomingView = await service.detail('flow', 'later');
    expect(upcomingView.nodes[1].status).toBe('已跳过');
    expect(upcomingView.nodes[1].participants).toEqual([]);
    expect(upcomingView.myQueueStage).toBe('upcoming_me');
    expect(upcomingView.nodesAheadCount).toBe(1);

    // After node 0 approves and node 1 is skipped, history action label is 已跳过
    instance.currentNodeIndex = 2;
    logs.push(
      { id: 'a0', approvalInstanceId: 'flow', actorUserId: 'first', action: 'approve', approvedRoleKey: 'project_manager', createdAt: new Date('2026-12-30T01:00:00Z'), metadata: { approverName: '项目经理', nodeIndex: 0 } } as unknown as ApprovalActionLog,
      { id: 's1', approvalInstanceId: 'flow', actorUserId: 'first', action: 'node_skipped', approvedRoleKey: null, createdAt: new Date('2026-12-30T01:00:01Z'), comment: '该项目暂未配置启用中的项目技术总工，已自动跳过本环节', metadata: { nodeIndex: 1 } } as unknown as ApprovalActionLog
    );
    const activeAtNode2 = await service.detail('flow', 'later');
    expect(activeAtNode2.nodes[0].status).toBe('已通过');
    expect(activeAtNode2.nodes[1].status).toBe('已跳过');
    expect(activeAtNode2.nodes[2].status).toBe('处理中');
    expect(activeAtNode2.history.find((h) => h.id === 's1')?.action).toBe('已跳过');

    // Verifier #13 regression: even if an engineering_director is later assigned to the project
    // or candidateUserIds was non-empty on the skipped node, skipped node must NOT populate
    // participants/pending or grant participant (viewerOnly=false) access.
    users.push({ id: 'new-eng', name: '新配项目技术总工', isActive: true, phone: '13800000088' });
    db.userPosition.findMany.mockResolvedValue([
      { userId: 'first', positionId: 'p1', projectId: 'project' },
      { userId: 'new-eng', positionId: 'p2', projectId: 'project' },
      { userId: 'later', positionId: 'p3', projectId: null },
      { userId: 'chair', positionId: 'p4', projectId: null }
    ]);
    (instance.frozenNodes as FrozenApprovalNode[])[1] = {
      ...(instance.frozenNodes as FrozenApprovalNode[])[1]!,
      candidateUserIds: ['new-eng'],
      candidateUserIdsByRole: { engineering_director: ['new-eng'] }
    };
    const afterAssignView = await service.detail('flow', 'later');
    expect(afterAssignView.nodes[1].status).toBe('已跳过');
    expect(afterAssignView.nodes[1].participants).toEqual([]);
    expect(afterAssignView.nodes[1].pending).toEqual([]);
    await expect(service.detail('flow', 'new-eng')).rejects.toThrow('无权查看');
  });

  it('P1-G: filters ended approvals server-side beyond the first 30 rows by keyword, projectId, applicant, date range, and docType alias', async () => {
    const { service, db } = fixture();
    const baseTime = Date.parse('2026-12-30T10:00:00.000Z');
    const allRows = Array.from({ length: 35 }, (_, idx) => {
      const updatedAt = new Date(baseTime - idx * 60_000);
      return {
        id: `ended-${String(idx).padStart(2, '0')}`,
        businessType: 'payment_request',
        businessId: `pay-${idx}`,
        flowType: 'payment.approve',
        status: 'approved',
        currentNodeIndex: 0,
        applicantUserId: idx === 33 ? 'special-owner' : 'owner',
        createdAt: new Date(updatedAt.getTime() - 10_000),
        updatedAt,
        frozenNodes: [{ name: '项目经理', mode: 'any', roleKeys: ['project_manager'], approvedRoleKeys: ['project_manager'] }]
      };
    });
    db.user.findMany.mockResolvedValue([
      { id: 'owner', name: '普通提交人', isActive: true, phone: '13800000001' },
      { id: 'special-owner', name: '目标提交人', isActive: true, phone: '13800000002' }
    ]);
    db.position.findMany.mockResolvedValue([{ id: 'p-chair', key: 'chairman' }]);
    db.userPosition.findMany.mockResolvedValue([{ userId: 'owner', positionId: 'p-chair', projectId: null }]);
    (db.project.findUnique as jest.Mock).mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      name: where.id === 'proj-target' ? '目标重点项目' : '普通项目',
      isActive: true
    }));
    db.approvalInstance.findMany.mockResolvedValue(allRows);
    Object.assign(db, {
      paymentRequest: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          projectId: where.id === 'pay-33' ? 'proj-target' : 'project',
          contractId: null,
          contractVersionId: null,
          settlementId: null,
          affiliateContractFactId: null,
          sourceType: 'contract_advance',
          paymentSubjectType: 'our_company',
          code: where.id === 'pay-33' ? 'FK-TARGET-033' : `FK-NORM-${where.id}`,
          status: 'approved_pending_payment',
          paymentMatter: where.id === 'pay-33' ? '深层历史审批目标款项' : '常规付款',
          amountCalculationExplanation: null,
          requestedAmountCents: 10000n,
          createdAt: new Date('2026-12-20T00:00:00.000Z')
        }))
      }
    });

    // Item #33 (beyond page 1's 30 rows) is found directly on page 1 when filtered server-side
    const filtered = await service.list('owner', undefined, 'payment_request', undefined, 'ended', {
      outcome: 'approved',
      keyword: 'FK-TARGET-033',
      projectId: 'proj-target',
      applicant: '目标提交人',
      dateFrom: '2026-12-30',
      dateTo: '2026-12-30'
    });
    expect(filtered.items.map((item) => item.id)).toEqual(['ended-33']);

    // Invalid date range rejects cleanly with BadRequestException
    await expect(
      service.list('owner', undefined, undefined, undefined, 'ended', {
        outcome: 'approved',
        dateFrom: '2026-12-31',
        dateTo: '2026-12-01'
      })
    ).rejects.toThrow('开始日期不能晚于结束日期');

    // Independent docType aliases (no_invoice_confirmation -> no_invoice, contract_company_correction -> takeover_correction)
    // route to independent.listForMerge with filters instead of falling through to empty ApprovalInstance queries
    const independentMock = {
      supports: jest.fn((kind: string) => kind === 'no_invoice' || kind === 'takeover_correction'),
      listForMerge: jest.fn().mockResolvedValue({ items: [], hasMore: false, scanWatermark: null })
    };
    const serviceWithIndependent = new ApprovalProgressService(
      db as never,
      { send: jest.fn() } as never,
      independentMock as never
    );
    await serviceWithIndependent.list('owner', undefined, 'no_invoice_confirmation', undefined, 'ended', {
      outcome: 'approved',
      keyword: '无票'
    });
    expect(independentMock.listForMerge).toHaveBeenCalledWith(
      'owner',
      expect.objectContaining({
        kind: 'no_invoice',
        statusScope: 'ended',
        outcome: 'approved',
        filters: expect.objectContaining({ keyword: '无票' })
      })
    );

    independentMock.listForMerge.mockClear();
    await serviceWithIndependent.list('owner', undefined, 'contract_company_correction', undefined, 'ended', {
      outcome: 'approved',
      keyword: '主体更正'
    });
    expect(independentMock.listForMerge).toHaveBeenCalledWith(
      'owner',
      expect.objectContaining({
        kind: 'takeover_correction',
        statusScope: 'ended',
        outcome: 'approved',
        filters: expect.objectContaining({ keyword: '主体更正' })
      })
    );
  });
});
