import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { ApprovalFreezeService } from "../approval/approval-freeze.service";

const FUTURE_SIGN_DATE = chinaDateOnly(new Date(Date.now() + 15 * 86_400_000));
const FUTURE_SIGN_DATE_NEXT = chinaDateOnly(new Date(Date.now() + 20 * 86_400_000));
import { isParallelApprovalRound, isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import {
  buildParallelTemporaryAdvanceNodes,
  isExecutiveTemporaryAdvanceNode,
  TEMPORARY_ADVANCE_APPROVAL_NODES,
  TEMPORARY_ADVANCE_EXPENSE_CONVERSION_NODES,
  TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
  TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE
} from "./temporary-contract-advance.domain";
import { TemporaryContractAdvanceService } from "./temporary-contract-advance.service";

interface InMemoryAdvanceRow {
  id: string;
  code: string;
  projectId: string;
  status: string;
  payerCompanyEntityId: string;
  payerCompanyEntityVersionId: string;
  payerCompanyNameSnapshot: string;
  payerCompanyCreditCodeSnapshot: string;
  payeeBusinessPartyId: string | null;
  payeeBusinessPartyVersionId: string | null;
  payeeNameSnapshot: string;
  payeeNormalizedName: string;
  payeeCreditCodeSnapshot: string | null;
  payeeBankName: string | null;
  payeeBankAccount: string | null;
  expectedContractSummary: string;
  urgencyReason: string;
  expectedSignDate: Date;
  requestedAmountCents: bigint;
  approvedAmountCents: bigint | null;
  paidAmountCents: bigint;
  convertedAmountCents: bigint;
  refundedAmountCents: bigint;
  expenseConvertedAmountCents: bigint;
  applicantUserId: string;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
}

interface InMemoryConversionRow {
  id: string;
  code: string;
  temporaryAdvanceId: string;
  idempotencyKey: string;
  amountCents: bigint;
  costCategoryCode: string;
  reason: string;
  status: string;
  requestedByUserId: string;
  approvedByUserId: string | null;
  approvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface InMemoryApprovalRow {
  id: string;
  businessType: string;
  businessId: string;
  flowType: string;
  applicantUserId: string;
  status: string;
  currentNodeIndex: number;
  frozenNodes: unknown;
  createdAt: Date;
  updatedAt: Date;
}

interface InMemoryLogRow {
  id: string;
  approvalInstanceId: string;
  actorUserId: string;
  approvedRoleKey: string | null;
  representedUserId: string | null;
  action: string;
  comment: string | null;
  signatureFileIdSnapshot: string | null;
  signatureSha256Snapshot: string | null;
  signatureVersionIdSnapshot: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}

type RoleScope = { globalRoleKeys: string[]; projectRoleKeys: string[] };

function createInMemoryHarness(roleScopesByUser: Record<string, RoleScope>) {
  let clockMs = Date.parse("2026-12-14T01:00:00.000Z");
  const nextDate = () => {
    clockMs += 1_000;
    return new Date(clockMs);
  };

  const advances = new Map<string, InMemoryAdvanceRow>();
  const conversions = new Map<string, InMemoryConversionRow>();
  const approvals = new Map<string, InMemoryApprovalRow>();
  const logs: InMemoryLogRow[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const operatingAppends: Array<Record<string, unknown>> = [];
  let seq = 0;

  const makeTx = () => {
    const tx: Record<string, unknown> = {
      $queryRaw: jest.fn(async (sqlObj: { strings?: readonly string[]; values?: unknown[] }) => {
        const sqlText = Array.isArray(sqlObj?.strings) ? sqlObj.strings.join(" ") : String(sqlObj);
        const values = Array.isArray(sqlObj?.values) ? sqlObj.values : [];
        if (sqlText.includes('FROM "Project"')) {
          return [{ id: String(values[0] ?? "proj-1"), isActive: true }];
        }
        if (sqlText.includes('FROM "ProjectMember"')) {
          return [
            { projectId: "proj-1", userId: "u-pm", roleKey: "project_manager", userIsActive: true }
          ];
        }
        if (sqlText.includes('FROM "UserPosition"')) {
          return [
            { userId: "u-contract", roleKey: "contract_director" },
            { userId: "u-finance", roleKey: "finance_director" },
            { userId: "u-chair", roleKey: "chairman" }
          ];
        }
        if (sqlText.includes('FROM "User"')) {
          const uid = String(values[0] ?? "u-unknown");
          return [{ id: uid, isActive: true, name: uid }];
        }
        if (sqlText.includes('FROM "HandwrittenSignatureVersion"')) {
          const uid = String(values[0] ?? "u-unknown");
          return [{ id: `sig-ver-${uid}`, fileId: `sig-file-${uid}`, contentSha256: "a".repeat(64) }];
        }
        if (sqlText.includes('FROM "FileObject"')) {
          const fid = String(values[0] ?? "sig-file");
          return [{ id: fid, contentSha256: "a".repeat(64), storageStatus: "active" }];
        }
        if (sqlText.includes('FROM "TemporaryContractAdvance"')) {
          const adv = advances.get(String(values[0]));
          return adv ? [{ id: adv.id }] : [];
        }
        if (sqlText.includes('FROM "TemporaryContractAdvanceExpenseConversion"')) {
          const conv = conversions.get(String(values[0]));
          return conv && conv.temporaryAdvanceId === String(values[1]) ? [conv] : [];
        }
        if (sqlText.includes('FROM "ApprovalInstance"')) {
          const app = approvals.get(String(values[0]));
          if (!app) return [];
          if (app.businessType !== String(values[1]) || app.businessId !== String(values[2])) {
            return [];
          }
          return [app];
        }
        return [];
      }),
      projectParticipatingCompany: {
        findFirst: jest.fn().mockResolvedValue({
          projectId: "proj-1",
          companyEntityId: "comp-1",
          companyEntityVersionId: "comp-v1",
          companyNameSnapshot: "测试建工公司",
          companyCreditCodeSnapshot: "91520100TEST0001"
        })
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { userId: "u-pm", positionKey: "project_manager" }
        ])
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "proj-1", code: "P001", name: "示范项目" })
      },
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          name: where.id
        })),
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map((id) => ({ id, name: id }))
        )
      },
      handwrittenSignatureVersion: {
        findFirst: jest.fn(async ({ where }: { where: { userId: string } }) => ({
          id: `sig-ver-${where.userId}`,
          fileId: `sig-file-${where.userId}`,
          contentSha256: "a".repeat(64)
        }))
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([])
      },
      temporaryContractAdvanceAttachment: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([{ fileId: "file-1" }]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      temporaryContractAdvance: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => advances.get(where.id) ?? null),
        findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
          const row = advances.get(where.id);
          if (!row) throw new Error(`Missing advance ${where.id}`);
          return row;
        }),
        findFirst: jest.fn(async ({ where }: { where: { OR?: Array<{ id?: string; code?: string }> } }) => {
          const target = where.OR?.[0]?.id ?? where.OR?.[1]?.code;
          const row = target ? advances.get(target) : undefined;
          if (!row) return null;
          return {
            ...row,
            attachments: [],
            executions: [],
            contractConversions: [],
            refunds: [],
            expenseConversions: [...conversions.values()].filter((c) => c.temporaryAdvanceId === row.id)
          };
        }),
        create: jest.fn(async ({ data }: { data: Partial<InMemoryAdvanceRow> }) => {
          const now = nextDate();
          const row: InMemoryAdvanceRow = {
            id: `adv-${++seq}`,
            code: data.code ?? `ZFK-${seq}`,
            projectId: data.projectId ?? "proj-1",
            status: data.status ?? "approval_pending",
            payerCompanyEntityId: data.payerCompanyEntityId ?? "comp-1",
            payerCompanyEntityVersionId: data.payerCompanyEntityVersionId ?? "comp-v1",
            payerCompanyNameSnapshot: data.payerCompanyNameSnapshot ?? "测试建工公司",
            payerCompanyCreditCodeSnapshot: data.payerCompanyCreditCodeSnapshot ?? "91520100TEST0001",
            payeeBusinessPartyId: data.payeeBusinessPartyId ?? null,
            payeeBusinessPartyVersionId: data.payeeBusinessPartyVersionId ?? null,
            payeeNameSnapshot: data.payeeNameSnapshot ?? "测试供应商",
            payeeNormalizedName: data.payeeNormalizedName ?? "测试供应商",
            payeeCreditCodeSnapshot: data.payeeCreditCodeSnapshot ?? null,
            payeeBankName: data.payeeBankName ?? null,
            payeeBankAccount: data.payeeBankAccount ?? null,
            expectedContractSummary: data.expectedContractSummary ?? "钢材急付",
            urgencyReason: data.urgencyReason ?? "抢工急付",
            expectedSignDate: data.expectedSignDate ?? new Date(`${FUTURE_SIGN_DATE}T00:00:00.000Z`),
            requestedAmountCents: data.requestedAmountCents ?? 15_000_000n,
            approvedAmountCents: data.approvedAmountCents ?? null,
            paidAmountCents: 0n,
            convertedAmountCents: 0n,
            refundedAmountCents: 0n,
            expenseConvertedAmountCents: 0n,
            applicantUserId: data.applicantUserId ?? "u-applicant",
            createdAt: now,
            updatedAt: now,
            closedAt: null
          };
          advances.set(row.id, row);
          return row;
        }),
        update: jest.fn(
          async ({ where, data }: { where: { id: string }; data: Partial<InMemoryAdvanceRow> }) => {
            const existing = advances.get(where.id)!;
            const updated: InMemoryAdvanceRow = {
              ...existing,
              ...data,
              updatedAt: nextDate()
            };
            advances.set(where.id, updated);
            return updated;
          }
        )
      },
      temporaryContractAdvanceExpenseConversion: {
        findUnique: jest.fn(async ({ where }: { where: { idempotencyKey?: string } }) =>
          [...conversions.values()].find((c) => c.idempotencyKey === where.idempotencyKey) ?? null
        ),
        findFirst: jest.fn(async ({ where }: { where: { id: string; temporaryAdvanceId: string } }) => {
          const row = conversions.get(where.id);
          return row && row.temporaryAdvanceId === where.temporaryAdvanceId ? row : null;
        }),
        findMany: jest.fn(
          async ({ where }: { where: { temporaryAdvanceId: string; status?: string } }) =>
            [...conversions.values()].filter(
              (c) =>
                c.temporaryAdvanceId === where.temporaryAdvanceId &&
                (!where.status || c.status === where.status)
            )
        ),
        create: jest.fn(async ({ data }: { data: Partial<InMemoryConversionRow> }) => {
          const now = nextDate();
          const row: InMemoryConversionRow = {
            id: `conv-${++seq}`,
            code: data.code ?? `ZFY-${seq}`,
            temporaryAdvanceId: data.temporaryAdvanceId!,
            idempotencyKey: data.idempotencyKey!,
            amountCents: data.amountCents!,
            costCategoryCode: data.costCategoryCode!,
            reason: data.reason!,
            status: data.status ?? "approval_pending",
            requestedByUserId: data.requestedByUserId!,
            approvedByUserId: null,
            approvedAt: null,
            createdAt: now,
            updatedAt: now
          };
          conversions.set(row.id, row);
          return row;
        }),
        update: jest.fn(
          async ({ where, data }: { where: { id: string }; data: Partial<InMemoryConversionRow> }) => {
            const existing = conversions.get(where.id)!;
            const updated: InMemoryConversionRow = {
              ...existing,
              ...data,
              updatedAt: nextDate()
            };
            conversions.set(where.id, updated);
            return updated;
          }
        )
      },
      approvalInstance: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => approvals.get(where.id) ?? null),
        findFirst: jest.fn(
          async ({ where }: { where: { businessType: string; businessId: string; status?: string } }) => {
            const matches = [...approvals.values()]
              .filter(
                (a) =>
                  a.businessType === where.businessType &&
                  a.businessId === where.businessId &&
                  (!where.status || a.status === where.status)
              )
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
            return matches[0] ?? null;
          }
        ),
        findMany: jest.fn(
          async ({ where }: { where: { businessType: string; businessId: { in: string[] } } }) =>
            [...approvals.values()]
              .filter(
                (a) =>
                  a.businessType === where.businessType &&
                  where.businessId.in.includes(a.businessId)
              )
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        ),
        create: jest.fn(async ({ data }: { data: Partial<InMemoryApprovalRow> }) => {
          const now = nextDate();
          const row: InMemoryApprovalRow = {
            id: `app-${++seq}`,
            businessType: data.businessType!,
            businessId: data.businessId!,
            flowType: data.flowType!,
            applicantUserId: data.applicantUserId!,
            status: data.status ?? "in_progress",
            currentNodeIndex: data.currentNodeIndex ?? 0,
            frozenNodes: data.frozenNodes,
            createdAt: now,
            updatedAt: now
          };
          approvals.set(row.id, row);
          return row;
        }),
        update: jest.fn(
          async ({ where, data }: { where: { id: string }; data: Partial<InMemoryApprovalRow> }) => {
            const existing = approvals.get(where.id)!;
            const updated: InMemoryApprovalRow = {
              ...existing,
              ...data,
              updatedAt: nextDate()
            };
            approvals.set(where.id, updated);
            return updated;
          }
        )
      },
      approvalActionLog: {
        findMany: jest.fn(
          async ({ where }: { where: { approvalInstanceId: { in: string[] } } }) =>
            logs.filter((l) => where.approvalInstanceId.in.includes(l.approvalInstanceId))
        ),
        create: jest.fn(async ({ data }: { data: Partial<InMemoryLogRow> }) => {
          const row: InMemoryLogRow = {
            id: `log-${++seq}`,
            approvalInstanceId: data.approvalInstanceId!,
            actorUserId: data.actorUserId!,
            approvedRoleKey: data.approvedRoleKey ?? null,
            representedUserId: data.representedUserId ?? null,
            action: data.action!,
            comment: data.comment ?? null,
            signatureFileIdSnapshot: data.signatureFileIdSnapshot ?? null,
            signatureSha256Snapshot: data.signatureSha256Snapshot ?? null,
            signatureVersionIdSnapshot: data.signatureVersionIdSnapshot ?? null,
            metadata: (data.metadata as Record<string, unknown> | null) ?? null,
            createdAt: nextDate()
          };
          logs.push(row);
          return row;
        })
      },
      $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
    };
    return tx;
  };

  const prisma = makeTx();
  const audit = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      audits.push(entry);
    })
  };
  const numbering = {
    allocateDaily: jest.fn(async (_tx: unknown, prefix: string) => `${prefix}-20261214-000${++seq}`)
  };
  const projectVisibility = {
    visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
    effectiveRoleScopes: jest.fn(async (userId: string) => roleScopesByUser[userId] ?? { globalRoleKeys: [], projectRoleKeys: [] }),
    effectiveRoleScopesInTransaction: jest.fn(async (_tx: unknown, userId: string) => roleScopesByUser[userId] ?? { globalRoleKeys: [], projectRoleKeys: [] })
  };
  const operatingSources = {
    appendConfirmedSourceIfEnabledInTransaction: jest.fn(
      async (_tx: unknown, payload: Record<string, unknown>) => {
        operatingAppends.push(payload);
      }
    )
  };
  const auth = {
    confirmPassword: jest.fn().mockResolvedValue(undefined),
    preparePasswordConfirmation: jest.fn().mockResolvedValue({ userId: "ok" }),
    assertConfirmedPasswordInTransaction: jest.fn().mockResolvedValue(undefined)
  };

  const notifications = {
    queueDuty: jest.fn().mockResolvedValue(true),
    queueRejection: jest.fn().mockResolvedValue(true),
    afterCommit: jest.fn().mockResolvedValue(undefined)
  };

  const service = new TemporaryContractAdvanceService(
    prisma as never,
    audit as never,
    new ApprovalFreezeService(),
    numbering as never,
    projectVisibility as never,
    operatingSources as never,
    auth as never,
    undefined,
    notifications as never
  );

  return {
    service,
    advances,
    conversions,
    approvals,
    logs,
    audits,
    operatingAppends,
    auth,
    notifications,
    nextDate
  };
}

describe("TemporaryContractAdvance parallel approval & legacy serial compatibility", () => {
  const defaultRoles: Record<string, RoleScope> = {
    "u-applicant": { globalRoleKeys: [], projectRoleKeys: ["contract_staff"] },
    "u-pm": { globalRoleKeys: [], projectRoleKeys: ["project_manager"] },
    "u-contract": { globalRoleKeys: ["contract_director"], projectRoleKeys: [] },
    "u-finance": { globalRoleKeys: ["finance_director"], projectRoleKeys: [] },
    "u-chair": { globalRoleKeys: ["chairman"], projectRoleKeys: [] },
    "u-dual": { globalRoleKeys: ["contract_director", "finance_director"], projectRoleKeys: [] },
    "u-dual-exec": { globalRoleKeys: ["finance_director", "chairman"], projectRoleKeys: [] }
  };

  it("freezes parallel nodes with protocolVersion=1 & executionMode='parallel' and identifies executive node accurately", () => {
    const frozen = buildParallelTemporaryAdvanceNodes(TEMPORARY_ADVANCE_APPROVAL_NODES);
    expect(isParallelApprovalRound(frozen)).toBe(true);
    expect(frozen.map((n) => n.approvedRoleKeys)).toEqual([[], [], [], []]);
    expect(frozen.map((n) => isExecutiveTemporaryAdvanceNode(n))).toEqual([false, false, false, true]);

    const expFrozen = buildParallelTemporaryAdvanceNodes(TEMPORARY_ADVANCE_EXPENSE_CONVERSION_NODES);
    expect(isParallelApprovalRound(expFrozen)).toBe(true);
    expect(expFrozen.map((n) => isExecutiveTemporaryAdvanceNode(n))).toEqual([false, true]);
  });

  it("creates 4-duty parallel round, allows out-of-order approvals, binds approvedAmountCents ONLY to executive, and carries adjusted amount to final completion", async () => {
    const h = createInMemoryHarness(defaultRoles);
    const created = await h.service.create("u-applicant", {
      projectId: "proj-1",
      payerCompanyEntityId: "comp-1",
      payeeName: "贵州恒兴建材",
      expectedContractSummary: "抢工钢材采购",
      urgencyReason: "钢厂锁价急付",
      expectedSignDate: FUTURE_SIGN_DATE,
      requestedAmountCents: "15000000",
      attachmentFileIds: ["file-1"]
    });

    const initialApproval = h.approvals.get(created.approvalInstanceId)!;
    expect(isSerialApprovalRound(initialApproval.frozenNodes)).toBe(true);
    // Simulate legacy in-flight parallel round to verify 100% backward compatibility
    initialApproval.frozenNodes = buildParallelTemporaryAdvanceNodes(TEMPORARY_ADVANCE_APPROVAL_NODES);
    expect(isParallelApprovalRound(initialApproval.frozenNodes)).toBe(true);

    // Detail read model for chairman shows isParallel=true & canAdjustApprovedAmount=true
    const chairDetail = await h.service.detail(created.id, "u-chair");
    expect(chairDetail.approval?.isParallel).toBe(true);
    expect(chairDetail.approval?.canApprove).toBe(true);
    expect(chairDetail.approval?.pendingDuties).toEqual([
      {
        nodeIndex: 3,
        name: "董事长/总经理",
        roleKeys: ["chairman", "general_manager"],
        canAdjustApprovedAmount: true,
        requiresSelfReviewConfirmation: false
      }
    ]);

    // Detail read model for PM shows canAdjustApprovedAmount=false
    const pmDetail = await h.service.detail(created.id, "u-pm");
    expect(pmDetail.approval?.pendingDuties?.[0]?.canAdjustApprovedAmount).toBe(false);

    // Non-executive (PM) attempting to adjust approvedAmountCents MUST be rejected
    await expect(
      h.service.reviewApproval(created.id, "u-pm", {
        decision: "approve",
        expectedUpdatedAt: pmDetail.item.updatedAt,
        expectedApprovalInstanceId: pmDetail.approval!.instanceId,
        expectedNodeIndex: 0,
        expectedApprovalUpdatedAt: pmDetail.approval!.updatedAt,
        approvedAmountCents: "12000000"
      })
    ).rejects.toThrow("只有董事长/总经理审批岗位可以调整批准金额");

    // Executive attempting to raise above requestedAmountCents MUST be rejected
    await expect(
      h.service.reviewApproval(created.id, "u-chair", {
        decision: "approve",
        expectedUpdatedAt: chairDetail.item.updatedAt,
        expectedApprovalInstanceId: chairDetail.approval!.instanceId,
        expectedNodeIndex: 3,
        expectedApprovalUpdatedAt: chairDetail.approval!.updatedAt,
        approvedAmountCents: "16000000"
      })
    ).rejects.toThrow("批准金额不能高于申请金额");

    // Step 1 (out-of-order): Chairman approves FIRST with reduced amount ¥120,000
    const step1 = await h.service.reviewApproval(created.id, "u-chair", {
      decision: "approve",
      expectedUpdatedAt: chairDetail.item.updatedAt,
      expectedApprovalInstanceId: chairDetail.approval!.instanceId,
      expectedNodeIndex: 3,
      expectedApprovalUpdatedAt: chairDetail.approval!.updatedAt,
      approvedAmountCents: "12000000",
      comment: "董事长先审并核减至 12 万元"
    });
    expect(step1.status).toBe("approval_pending");
    expect(step1.approvedAmountCents).toBe("12000000");

    // Verify chairman's duty is now marked approved while others remain current
    const afterChair = await h.service.detail(created.id, "u-finance");
    expect(afterChair.approval?.nodes.map((n) => n.status)).toEqual([
      "current",
      "current",
      "current",
      "approved"
    ]);
    expect(afterChair.item.approvedAmountCents).toBe("12000000");

    // Re-approving already completed chairman duty fails with ConflictException
    await expect(
      h.service.reviewApproval(created.id, "u-chair", {
        decision: "approve",
        expectedUpdatedAt: afterChair.item.updatedAt,
        expectedApprovalInstanceId: afterChair.approval!.instanceId,
        expectedNodeIndex: 3,
        expectedApprovalUpdatedAt: afterChair.approval!.updatedAt
      })
    ).rejects.toBeInstanceOf(ConflictException);

    // Step 2: Finance director approves (omitting expectedNodeIndex -> auto-resolves single duty)
    const step2 = await h.service.reviewApproval(created.id, "u-finance", {
      decision: "approve",
      expectedUpdatedAt: afterChair.item.updatedAt,
      expectedApprovalInstanceId: afterChair.approval!.instanceId,
      expectedApprovalUpdatedAt: afterChair.approval!.updatedAt
    });
    expect(step2.status).toBe("approval_pending");
    expect(step2.approvedAmountCents).toBe("12000000");

    // Step 3: Contract director approves
    const afterFin = await h.service.detail(created.id, "u-contract");
    const step3 = await h.service.reviewApproval(created.id, "u-contract", {
      decision: "approve",
      expectedUpdatedAt: afterFin.item.updatedAt,
      expectedApprovalInstanceId: afterFin.approval!.instanceId,
      expectedNodeIndex: 1,
      expectedApprovalUpdatedAt: afterFin.approval!.updatedAt
    });
    expect(step3.status).toBe("approval_pending");

    // Step 4: Project manager approves LAST -> transitions to approved_pending_payment preserving ¥120,000!
    const afterContract = await h.service.detail(created.id, "u-pm");
    const step4 = await h.service.reviewApproval(created.id, "u-pm", {
      decision: "approve",
      expectedUpdatedAt: afterContract.item.updatedAt,
      expectedApprovalInstanceId: afterContract.approval!.instanceId,
      expectedNodeIndex: 0,
      expectedApprovalUpdatedAt: afterContract.approval!.updatedAt
    });
    expect(step4.status).toBe("approved_pending_payment");
    expect(step4.approvedAmountCents).toBe("12000000");

    const finalApproval = h.approvals.get(created.approvalInstanceId)!;
    expect(finalApproval.status).toBe("approved");
    expect(finalApproval.currentNodeIndex).toBe(4);
  });

  it("enforces multi-duty disambiguation when an actor holds 2+ active duties and allows explicit expectedNodeIndex", async () => {
    const h = createInMemoryHarness(defaultRoles);
    const created = await h.service.create("u-applicant", {
      projectId: "proj-1",
      payerCompanyEntityId: "comp-1",
      payeeName: "贵州恒兴建材",
      expectedContractSummary: "钢材急付",
      urgencyReason: "抢工急付",
      expectedSignDate: FUTURE_SIGN_DATE,
      requestedAmountCents: "10000000",
      attachmentFileIds: ["file-1"]
    });

    const dualApproval = h.approvals.get(created.approvalInstanceId)!;
    dualApproval.frozenNodes = buildParallelTemporaryAdvanceNodes(TEMPORARY_ADVANCE_APPROVAL_NODES);
    const dualDetail = await h.service.detail(created.id, "u-dual");
    expect(dualDetail.approval?.pendingDuties?.map((d) => d.nodeIndex)).toEqual([1, 2]);
    expect(dualDetail.approval?.currentNodeName).toBe("合同部主管、财务主管");

    // Omitting expectedNodeIndex throws exact disambiguation message
    await expect(
      h.service.reviewApproval(created.id, "u-dual", {
        decision: "approve",
        expectedUpdatedAt: dualDetail.item.updatedAt,
        expectedApprovalInstanceId: dualDetail.approval!.instanceId,
        expectedApprovalUpdatedAt: dualDetail.approval!.updatedAt
      })
    ).rejects.toThrow(new BadRequestException("您同时兼任多个待审岗位，请先选择要办理的审批岗位"));

    // Selecting node 2 (finance_director) succeeds
    await h.service.reviewApproval(created.id, "u-dual", {
      decision: "approve",
      expectedUpdatedAt: dualDetail.item.updatedAt,
      expectedApprovalInstanceId: dualDetail.approval!.instanceId,
      expectedNodeIndex: 2,
      expectedApprovalUpdatedAt: dualDetail.approval!.updatedAt
    });

    // Now only 1 active duty (node 1, contract_director) remains -> omitting expectedNodeIndex succeeds!
    const afterFirst = await h.service.detail(created.id, "u-dual");
    expect(afterFirst.approval?.pendingDuties?.map((d) => d.nodeIndex)).toEqual([1]);
    await h.service.reviewApproval(created.id, "u-dual", {
      decision: "approve",
      expectedUpdatedAt: afterFirst.item.updatedAt,
      expectedApprovalInstanceId: afterFirst.approval!.instanceId,
      expectedApprovalUpdatedAt: afterFirst.approval!.updatedAt
    });

    const afterSecond = await h.service.detail(created.id, "u-dual");
    expect(afterSecond.approval?.pendingDuties).toEqual([]);
    expect(afterSecond.approval?.canApprove).toBe(false);
  });

  it("terminates parallel round immediately on return_to_applicant/reject, clears partial executive amount, and creates a fresh parallel round on reviseAndSubmit", async () => {
    const h = createInMemoryHarness(defaultRoles);
    const created = await h.service.create("u-applicant", {
      projectId: "proj-1",
      payerCompanyEntityId: "comp-1",
      payeeName: "贵州恒兴建材",
      expectedContractSummary: "钢材急付",
      urgencyReason: "抢工急付",
      expectedSignDate: FUTURE_SIGN_DATE,
      requestedAmountCents: "15000000",
      attachmentFileIds: ["file-1"]
    });

    // Simulate in-flight legacy parallel round before return & resubmit
    const returnApproval = h.approvals.get(created.approvalInstanceId)!;
    returnApproval.frozenNodes = buildParallelTemporaryAdvanceNodes(TEMPORARY_ADVANCE_APPROVAL_NODES);

    // Chairman approves first with reduced amount ¥110,000
    const d1 = await h.service.detail(created.id, "u-chair");
    await h.service.reviewApproval(created.id, "u-chair", {
      decision: "approve",
      expectedUpdatedAt: d1.item.updatedAt,
      expectedApprovalInstanceId: d1.approval!.instanceId,
      expectedNodeIndex: 3,
      expectedApprovalUpdatedAt: d1.approval!.updatedAt,
      approvedAmountCents: "11000000"
    });

    // Finance director returns to applicant -> terminates immediately and clears approvedAmountCents!
    const d2 = await h.service.detail(created.id, "u-finance");
    const returned = await h.service.reviewApproval(created.id, "u-finance", {
      decision: "return_to_applicant",
      expectedUpdatedAt: d2.item.updatedAt,
      expectedApprovalInstanceId: d2.approval!.instanceId,
      expectedNodeIndex: 2,
      expectedApprovalUpdatedAt: d2.approval!.updatedAt,
      comment: "请补充报价附件"
    });
    expect(returned.status).toBe("returned_for_revision");
    expect(returned.approvedAmountCents).toBeNull();

    const afterReturn = await h.service.detail(created.id, "u-applicant");
    expect(afterReturn.approval?.status).toBe("returned");
    expect(afterReturn.approval?.nodes.map((n) => n.status)).toEqual([
      "pending",
      "pending",
      "rejected",
      "approved"
    ]);
    const returnLog = h.logs.find((l) => l.action === "return_to_applicant")!;
    expect(returnLog.approvedRoleKey).toBe("finance_director");
    expect(returnLog.metadata?.nodeIndex).toBe(2);

    // Revise & resubmit creates a fresh serial round
    const resubmitted = await h.service.reviseAndSubmit(created.id, "u-applicant", {
      expectedUpdatedAt: afterReturn.item.updatedAt,
      expectedContractSummary: "修订后钢材急付",
      urgencyReason: "补充附件重提",
      expectedSignDate: FUTURE_SIGN_DATE_NEXT,
      requestedAmountCents: "14000000"
    });
    const newApp = h.approvals.get(resubmitted.approvalInstanceId)!;
    expect(isSerialApprovalRound(newApp.frozenNodes)).toBe(true);
    expect(newApp.status).toBe("in_progress");
  });

  it("preserves 100% backward compatibility for in-flight legacy serial temporary_contract_advance rounds", async () => {
    const h = createInMemoryHarness(defaultRoles);
    const now = h.nextDate();
    const advId = "adv-legacy-1";
    const appId = "app-legacy-1";
    h.advances.set(advId, {
      id: advId,
      code: "ZFK-LEGACY-001",
      projectId: "proj-1",
      status: "approval_pending",
      payerCompanyEntityId: "comp-1",
      payerCompanyEntityVersionId: "comp-v1",
      payerCompanyNameSnapshot: "测试建工公司",
      payerCompanyCreditCodeSnapshot: "91520100TEST0001",
      payeeBusinessPartyId: null,
      payeeBusinessPartyVersionId: null,
      payeeNameSnapshot: "历史供应商",
      payeeNormalizedName: "历史供应商",
      payeeCreditCodeSnapshot: null,
      payeeBankName: null,
      payeeBankAccount: null,
      expectedContractSummary: "历史在途急付",
      urgencyReason: "历史原因",
      expectedSignDate: new Date(`${FUTURE_SIGN_DATE}T00:00:00.000Z`),
      requestedAmountCents: 10_000_000n,
      approvedAmountCents: null,
      paidAmountCents: 0n,
      convertedAmountCents: 0n,
      refundedAmountCents: 0n,
      expenseConvertedAmountCents: 0n,
      applicantUserId: "u-applicant",
      createdAt: now,
      updatedAt: now,
      closedAt: null
    });
    // Legacy serial frozenNodes (NO protocolVersion / executionMode)
    h.approvals.set(appId, {
      id: appId,
      businessType: TEMPORARY_CONTRACT_ADVANCE_BUSINESS_TYPE,
      businessId: advId,
      flowType: "temporary_contract_advance.approve",
      applicantUserId: "u-applicant",
      status: "in_progress",
      currentNodeIndex: 0,
      frozenNodes: [
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
        { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
        { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
      ],
      createdAt: now,
      updatedAt: now
    });

    const pmDetail = await h.service.detail(advId, "u-pm");
    expect(pmDetail.approval?.isParallel).toBe(false);
    expect(pmDetail.approval?.canApprove).toBe(true);
    expect(pmDetail.approval?.pendingDuties).toEqual([
      {
        nodeIndex: 0,
        name: "项目经理",
        roleKeys: ["project_manager"],
        canAdjustApprovedAmount: false,
        requiresSelfReviewConfirmation: false
      }
    ]);

    // Chairman CANNOT jump ahead in legacy serial round
    const chairDetail = await h.service.detail(advId, "u-chair");
    expect(chairDetail.approval?.canApprove).toBe(false);
    await expect(
      h.service.reviewApproval(advId, "u-chair", {
        decision: "approve",
        expectedUpdatedAt: chairDetail.item.updatedAt,
        expectedApprovalInstanceId: appId,
        expectedNodeIndex: 3,
        expectedApprovalUpdatedAt: chairDetail.approval!.updatedAt
      })
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      h.service.reviewApproval(advId, "u-chair", {
        decision: "approve",
        expectedUpdatedAt: chairDetail.item.updatedAt,
        expectedApprovalInstanceId: appId,
        expectedNodeIndex: 0,
        expectedApprovalUpdatedAt: chairDetail.approval!.updatedAt
      })
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Step through 0 -> 1 -> 2 -> 3 serially, reducing amount on final node
    const steps: Array<[string, number, string?]> = [
      ["u-pm", 0],
      ["u-contract", 1],
      ["u-finance", 2],
      ["u-chair", 3, "9000000"]
    ];
    for (const [actorId, idx, amt] of steps) {
      const d = await h.service.detail(advId, actorId);
      const res = await h.service.reviewApproval(advId, actorId, {
        decision: "approve",
        expectedUpdatedAt: d.item.updatedAt,
        expectedApprovalInstanceId: appId,
        expectedNodeIndex: idx,
        expectedApprovalUpdatedAt: d.approval!.updatedAt,
        ...(amt ? { approvedAmountCents: amt } : {})
      });
      if (idx < 3) {
        expect(res.status).toBe("approval_pending");
        expect(h.approvals.get(appId)!.currentNodeIndex).toBe(idx + 1);
      } else {
        expect(res.status).toBe("approved_pending_payment");
        expect(res.approvedAmountCents).toBe("9000000");
      }
    }
  });

  it("upgrades expense conversion (2 duties) to parallel approval with out-of-order completion, multi-duty disambiguation, and reject termination", async () => {
    const h = createInMemoryHarness(defaultRoles);
    const now = h.nextDate();
    const advId = "adv-paid-1";
    h.advances.set(advId, {
      id: advId,
      code: "ZFK-PAID-001",
      projectId: "proj-1",
      status: "paid_open",
      payerCompanyEntityId: "comp-1",
      payerCompanyEntityVersionId: "comp-v1",
      payerCompanyNameSnapshot: "测试建工公司",
      payerCompanyCreditCodeSnapshot: "91520100TEST0001",
      payeeBusinessPartyId: null,
      payeeBusinessPartyVersionId: null,
      payeeNameSnapshot: "机械租赁商",
      payeeNormalizedName: "机械租赁商",
      payeeCreditCodeSnapshot: null,
      payeeBankName: null,
      payeeBankAccount: null,
      expectedContractSummary: "临时吊车台班",
      urgencyReason: "应急吊装",
      expectedSignDate: new Date(`${FUTURE_SIGN_DATE}T00:00:00.000Z`),
      requestedAmountCents: 2_000_000n,
      approvedAmountCents: 2_000_000n,
      paidAmountCents: 2_000_000n,
      convertedAmountCents: 0n,
      refundedAmountCents: 0n,
      expenseConvertedAmountCents: 0n,
      applicantUserId: "u-applicant",
      createdAt: now,
      updatedAt: now,
      closedAt: null
    });

    const req = await h.service.requestExpenseConversion(advId, "u-pm", {
      expectedUpdatedAt: now.toISOString(),
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      amountCents: "2000000",
      costCategoryCode: "temporary_machinery_shift",
      reason: "不再补签合同，转无合同台班费用"
    });
    const expApp = h.approvals.get(req.approvalInstanceId!)!;
    expect(isSerialApprovalRound(expApp.frozenNodes)).toBe(true);
    expApp.frozenNodes = buildParallelTemporaryAdvanceNodes(TEMPORARY_ADVANCE_EXPENSE_CONVERSION_NODES);
    expect(isParallelApprovalRound(expApp.frozenNodes)).toBe(true);

    // Dual-role actor (finance_director + chairman) gets 2 pendingDuties and must disambiguate
    const dualDetail = await h.service.detail(advId, "u-dual-exec");
    const convView = dualDetail.expenseConversions[0]!;
    expect(convView.approval?.isParallel).toBe(true);
    expect(convView.approval?.pendingDuties?.map((d) => d.nodeIndex)).toEqual([0, 1]);
    await expect(
      h.service.reviewExpenseConversion(advId, req.id, "u-dual-exec", {
        decision: "approve",
        expectedConversionUpdatedAt: convView.updatedAt,
        expectedApprovalInstanceId: convView.approval!.instanceId,
        expectedApprovalUpdatedAt: convView.approval!.updatedAt
      })
    ).rejects.toThrow("您同时兼任多个待审岗位，请先选择要办理的审批岗位");

    // Out-of-order: Chairman (node 1) approves FIRST -> stays approval_pending, NO operating cost booked yet
    const chairDetail = await h.service.detail(advId, "u-chair");
    const conv1 = chairDetail.expenseConversions[0]!;
    const step1 = await h.service.reviewExpenseConversion(advId, req.id, "u-chair", {
      decision: "approve",
      expectedConversionUpdatedAt: conv1.updatedAt,
      expectedApprovalInstanceId: conv1.approval!.instanceId,
      expectedNodeIndex: 1,
      expectedApprovalUpdatedAt: conv1.approval!.updatedAt,
      comment: "董事长先同意转费用"
    });
    expect(step1.status).toBe("approval_pending");
    expect(step1.advanceStatus).toBe("paid_open");
    expect(h.operatingAppends).toHaveLength(0);

    // Finance director (node 0) approves LAST -> approves conversion, books cost ONCE, closes advance!
    const finDetail = await h.service.detail(advId, "u-finance");
    const conv2 = finDetail.expenseConversions[0]!;
    expect(conv2.approval?.nodes.map((n) => n.status)).toEqual(["current", "approved"]);
    const step2 = await h.service.reviewExpenseConversion(advId, req.id, "u-finance", {
      decision: "approve",
      expectedConversionUpdatedAt: conv2.updatedAt,
      expectedApprovalInstanceId: conv2.approval!.instanceId,
      expectedNodeIndex: 0,
      expectedApprovalUpdatedAt: conv2.approval!.updatedAt,
      comment: "财务核实分类无误"
    });
    expect(step2.status).toBe("approved");
    expect(step2.advanceStatus).toBe("closed");
    expect(h.operatingAppends).toHaveLength(1);
    expect(h.advances.get(advId)!.expenseConvertedAmountCents).toBe(2_000_000n);
  });

  it("supports immediate reject termination and legacy serial compatibility for expense conversion rounds", async () => {
    const h = createInMemoryHarness(defaultRoles);
    const now = h.nextDate();
    const advId = "adv-paid-2";
    h.advances.set(advId, {
      id: advId,
      code: "ZFK-PAID-002",
      projectId: "proj-1",
      status: "paid_open",
      payerCompanyEntityId: "comp-1",
      payerCompanyEntityVersionId: "comp-v1",
      payerCompanyNameSnapshot: "测试建工公司",
      payerCompanyCreditCodeSnapshot: "91520100TEST0001",
      payeeBusinessPartyId: null,
      payeeBusinessPartyVersionId: null,
      payeeNameSnapshot: "机械租赁商",
      payeeNormalizedName: "机械租赁商",
      payeeCreditCodeSnapshot: null,
      payeeBankName: null,
      payeeBankAccount: null,
      expectedContractSummary: "临时台班",
      urgencyReason: "应急",
      expectedSignDate: new Date(`${FUTURE_SIGN_DATE}T00:00:00.000Z`),
      requestedAmountCents: 2_000_000n,
      approvedAmountCents: 2_000_000n,
      paidAmountCents: 2_000_000n,
      convertedAmountCents: 0n,
      refundedAmountCents: 0n,
      expenseConvertedAmountCents: 0n,
      applicantUserId: "u-applicant",
      createdAt: now,
      updatedAt: now,
      closedAt: null
    });

    // 1) Parallel conversion rejected by chairman immediately
    const req = await h.service.requestExpenseConversion(advId, "u-pm", {
      expectedUpdatedAt: now.toISOString(),
      idempotencyKey: "22222222-2222-4222-8222-222222222222",
      amountCents: "1000000",
      costCategoryCode: "sporadic_labor",
      reason: "申请转零星用工费用"
    });
    h.approvals.get(req.approvalInstanceId!)!.frozenNodes = buildParallelTemporaryAdvanceNodes(
      TEMPORARY_ADVANCE_EXPENSE_CONVERSION_NODES
    );
    const dBeforeReject = await h.service.detail(advId, "u-chair");
    const convParallel = dBeforeReject.expenseConversions[0]!;
    const rejected = await h.service.reviewExpenseConversion(advId, req.id, "u-chair", {
      decision: "reject",
      expectedConversionUpdatedAt: convParallel.updatedAt,
      expectedApprovalInstanceId: convParallel.approval!.instanceId,
      expectedNodeIndex: 1,
      expectedApprovalUpdatedAt: convParallel.approval!.updatedAt,
      comment: "仍应补签合同"
    });
    expect(rejected.status).toBe("rejected");
    const rejectLog = h.logs.find((l) => l.action === "reject")!;
    expect(rejectLog.approvedRoleKey).toBe("chairman");
    expect(rejectLog.metadata?.nodeIndex).toBe(1);

    // 2) Legacy serial in-flight expense conversion
    const legacyConvId = "conv-legacy-1";
    const legacyAppId = "app-conv-legacy-1";
    const t2 = h.nextDate();
    h.conversions.set(legacyConvId, {
      id: legacyConvId,
      code: "ZFY-LEGACY-001",
      temporaryAdvanceId: advId,
      idempotencyKey: "33333333-3333-4333-8333-333333333333",
      amountCents: 2_000_000n,
      costCategoryCode: "temporary_service",
      reason: "历史在途转费用",
      status: "approval_pending",
      requestedByUserId: "u-pm",
      approvedByUserId: null,
      approvedAt: null,
      createdAt: t2,
      updatedAt: t2
    });
    h.approvals.set(legacyAppId, {
      id: legacyAppId,
      businessType: TEMPORARY_CONTRACT_ADVANCE_EXPENSE_BUSINESS_TYPE,
      businessId: legacyConvId,
      flowType: "temporary_contract_advance_expense_conversion.approve",
      applicantUserId: "u-pm",
      status: "in_progress",
      currentNodeIndex: 0,
      frozenNodes: [
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
        { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
      ],
      createdAt: t2,
      updatedAt: t2
    });

    // Chairman cannot skip finance_director in legacy serial conversion
    const chairView = await h.service.detail(advId, "u-chair");
    const legacyViewChair = chairView.expenseConversions.find((c) => c.id === legacyConvId)!;
    expect(legacyViewChair.approval?.isParallel).toBe(false);
    expect(legacyViewChair.approval?.canApprove).toBe(false);
    await expect(
      h.service.reviewExpenseConversion(advId, legacyConvId, "u-chair", {
        decision: "approve",
        expectedConversionUpdatedAt: legacyViewChair.updatedAt,
        expectedApprovalInstanceId: legacyAppId,
        expectedNodeIndex: 1,
        expectedApprovalUpdatedAt: legacyViewChair.approval!.updatedAt
      })
    ).rejects.toBeInstanceOf(ConflictException);

    // Finance director (0) -> Chairman (1) completes legacy serial conversion
    const finView = await h.service.detail(advId, "u-finance");
    const legacyViewFin = finView.expenseConversions.find((c) => c.id === legacyConvId)!;
    const s1 = await h.service.reviewExpenseConversion(advId, legacyConvId, "u-finance", {
      decision: "approve",
      expectedConversionUpdatedAt: legacyViewFin.updatedAt,
      expectedApprovalInstanceId: legacyAppId,
      expectedNodeIndex: 0,
      expectedApprovalUpdatedAt: legacyViewFin.approval!.updatedAt
    });
    expect(s1.status).toBe("approval_pending");
    expect(h.approvals.get(legacyAppId)!.currentNodeIndex).toBe(1);

    const chairView2 = await h.service.detail(advId, "u-chair");
    const legacyViewChair2 = chairView2.expenseConversions.find((c) => c.id === legacyConvId)!;
    const s2 = await h.service.reviewExpenseConversion(advId, legacyConvId, "u-chair", {
      decision: "approve",
      expectedConversionUpdatedAt: legacyViewChair2.updatedAt,
      expectedApprovalInstanceId: legacyAppId,
      expectedNodeIndex: 1,
      expectedApprovalUpdatedAt: legacyViewChair2.approval!.updatedAt
    });
    expect(s2.status).toBe("approved");
    expect(s2.advanceStatus).toBe("closed");
  });

  it("wires duty and rejection SMS notifications across create, return, reviseAndSubmit, requestExpenseConversion, and reviewExpenseConversion", async () => {
    const h = createInMemoryHarness(defaultRoles);

    // 1. Create -> queueDuty + afterCommit
    const created = await h.service.create("u-applicant", {
      projectId: "proj-1",
      payerCompanyEntityId: "co-1",
      payeeName: "某材料商",
      expectedContractSummary: "待补签材料合同",
      urgencyReason: "紧急进场",
      expectedSignDate: FUTURE_SIGN_DATE,
      requestedAmountCents: "1000000",
      attachmentFileIds: ["f-1"]
    });
    expect(h.notifications.queueDuty).toHaveBeenCalledWith(expect.anything(), {
      roundId: created.approvalInstanceId,
      actorUserId: "u-applicant"
    });
    expect(h.notifications.afterCommit).toHaveBeenCalledTimes(1);

    // 2. Partial parallel approve (stays in_progress) -> queueDuty + afterCommit
    h.notifications.queueDuty.mockClear();
    h.notifications.afterCommit.mockClear();
    const pmView = await h.service.detail(created.id, "u-pm");
    await h.service.reviewApproval(created.id, "u-pm", {
      decision: "approve",
      expectedUpdatedAt: pmView.item.updatedAt,
      expectedApprovalInstanceId: created.approvalInstanceId,
      expectedNodeIndex: 0,
      expectedApprovalUpdatedAt: pmView.approval!.updatedAt
    });
    expect(h.notifications.queueDuty).toHaveBeenCalledWith(expect.anything(), {
      roundId: created.approvalInstanceId,
      actorUserId: "u-pm"
    });
    expect(h.notifications.afterCommit).toHaveBeenCalledTimes(1);

    // 3. Return to applicant from active node 1 (contract_director) -> queueRejection + afterCommit
    h.notifications.queueRejection.mockClear();
    h.notifications.afterCommit.mockClear();
    const contractView = await h.service.detail(created.id, "u-contract");
    await h.service.reviewApproval(created.id, "u-contract", {
      decision: "return_to_applicant",
      comment: "请补充说明",
      expectedUpdatedAt: contractView.item.updatedAt,
      expectedApprovalInstanceId: created.approvalInstanceId,
      expectedNodeIndex: 1,
      expectedApprovalUpdatedAt: contractView.approval!.updatedAt
    });
    expect(h.notifications.queueRejection).toHaveBeenCalledWith(expect.anything(), {
      roundId: created.approvalInstanceId,
      actorUserId: "u-contract"
    });
    expect(h.notifications.afterCommit).toHaveBeenCalledTimes(1);

    // 4. Revise and resubmit -> queueDuty + afterCommit
    h.notifications.queueDuty.mockClear();
    h.notifications.afterCommit.mockClear();
    const returnedView = await h.service.detail(created.id, "u-applicant");
    const resubmitted = await h.service.reviseAndSubmit(created.id, "u-applicant", {
      expectedContractSummary: "更新后合同摘要",
      urgencyReason: "补充紧急说明",
      expectedSignDate: FUTURE_SIGN_DATE,
      requestedAmountCents: "1000000",
      expectedUpdatedAt: returnedView.item.updatedAt
    });
    expect(h.notifications.queueDuty).toHaveBeenCalledWith(expect.anything(), {
      roundId: resubmitted.approvalInstanceId,
      actorUserId: "u-applicant"
    });
    expect(h.notifications.afterCommit).toHaveBeenCalledTimes(1);

    // 5. Request expense conversion -> queueDuty + afterCommit, then reject -> queueRejection + afterCommit
    const row = h.advances.get(created.id)!;
    row.status = "paid_open";
    row.approvedAmountCents = 1_000_000n;
    row.paidAmountCents = 1_000_000n;
    row.updatedAt = h.nextDate();

    h.notifications.queueDuty.mockClear();
    h.notifications.afterCommit.mockClear();
    const conv = await h.service.requestExpenseConversion(created.id, "u-pm", {
      idempotencyKey: "44444444-4444-4444-8444-444444444444",
      amountCents: "500000",
      costCategoryCode: "temporary_service",
      reason: "转为无合同费用",
      expectedUpdatedAt: row.updatedAt.toISOString()
    });
    expect(h.notifications.queueDuty).toHaveBeenCalledWith(expect.anything(), {
      roundId: conv.approvalInstanceId,
      actorUserId: "u-pm"
    });
    expect(h.notifications.afterCommit).toHaveBeenCalledTimes(1);

    h.notifications.queueRejection.mockClear();
    h.notifications.afterCommit.mockClear();
    const convDetail = await h.service.detail(created.id, "u-finance");
    const convView = convDetail.expenseConversions.find((c) => c.id === conv.id)!;
    await h.service.reviewExpenseConversion(created.id, conv.id, "u-finance", {
      decision: "reject",
      comment: "暂不转费用",
      expectedConversionUpdatedAt: convView.updatedAt,
      expectedApprovalInstanceId: conv.approvalInstanceId!,
      expectedNodeIndex: 0,
      expectedApprovalUpdatedAt: convView.approval!.updatedAt
    });
    expect(h.notifications.queueRejection).toHaveBeenCalledWith(expect.anything(), {
      roundId: conv.approvalInstanceId,
      actorUserId: "u-finance"
    });
    expect(h.notifications.afterCommit).toHaveBeenCalledTimes(1);
  });

  it("supports return_to_previous on serial rounds (blocks at node 0 and on parallel rounds, rolls back K->K-1 cleanly)", async () => {
    const h = createInMemoryHarness(defaultRoles);
    const created = await h.service.create("u-applicant", {
      projectId: "proj-1",
      payerCompanyEntityId: "comp-1",
      payeeName: "贵州恒兴建材",
      expectedContractSummary: "抢工钢材",
      urgencyReason: "锁价急付",
      expectedSignDate: FUTURE_SIGN_DATE,
      requestedAmountCents: "15000000",
      attachmentFileIds: ["file-1"]
    });

    // Node 0 attempting return_to_previous is rejected with 400
    const pmView = await h.service.detail(created.id, "u-pm");
    await expect(
      h.service.reviewApproval(created.id, "u-pm", {
        decision: "return_to_previous",
        comment: "第 1 棒不能退回上一节点",
        expectedUpdatedAt: pmView.item.updatedAt,
        expectedApprovalInstanceId: created.approvalInstanceId,
        expectedNodeIndex: 0,
        expectedApprovalUpdatedAt: pmView.approval!.updatedAt
      })
    ).rejects.toThrow("当前已经是第一个审批节点，不能退回上一节点");

    // Node 0 approves -> advances to node 1 (contract_director)
    await h.service.reviewApproval(created.id, "u-pm", {
      decision: "approve",
      expectedUpdatedAt: pmView.item.updatedAt,
      expectedApprovalInstanceId: created.approvalInstanceId,
      expectedNodeIndex: 0,
      expectedApprovalUpdatedAt: pmView.approval!.updatedAt
    });
    expect(h.approvals.get(created.approvalInstanceId)!.currentNodeIndex).toBe(1);

    // Node 1 invokes return_to_previous -> rolls back to node 0, clears node 0 approval, stays in_progress
    const contractView = await h.service.detail(created.id, "u-contract");
    const rolledBack = await h.service.reviewApproval(created.id, "u-contract", {
      decision: "return_to_previous",
      comment: "请项目经理补充现场情况",
      expectedUpdatedAt: contractView.item.updatedAt,
      expectedApprovalInstanceId: created.approvalInstanceId,
      expectedNodeIndex: 1,
      expectedApprovalUpdatedAt: contractView.approval!.updatedAt
    });
    expect(rolledBack.status).toBe("approval_pending");
    const round = h.approvals.get(created.approvalInstanceId)!;
    expect(round.status).toBe("in_progress");
    expect(round.currentNodeIndex).toBe(0);
    expect((round.frozenNodes as Array<{ approvedRoleKeys: string[] }>)[0].approvedRoleKeys).toEqual([]);
    const approveLog = h.logs.find(l => l.action === "approve" && l.actorUserId === "u-pm");
    const returnLog = h.logs.find(l => l.action === "return_to_previous" && l.actorUserId === "u-contract");
    expect(approveLog?.signatureVersionIdSnapshot).toBeTruthy();
    expect(returnLog).toBeDefined();
    expect(returnLog?.signatureFileIdSnapshot).toBeNull();
    expect(returnLog?.signatureSha256Snapshot).toBeNull();
    expect(returnLog?.signatureVersionIdSnapshot).toBeNull();
    expect(h.notifications.queueDuty).toHaveBeenLastCalledWith(expect.anything(), {
      roundId: created.approvalInstanceId,
      actorUserId: "u-contract"
    });
  });
});
