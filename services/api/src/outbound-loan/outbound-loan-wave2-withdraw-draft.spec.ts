import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { OutboundLoanService } from "./outbound-loan.service";
import { OutboundLoanWriteOffService } from "./outbound-loan-write-off.service";

function makeSerialDuties(approvedFirst = false) {
  return [
    {
      name: "综合部主管审批",
      protocolVersion: 1,
      executionMode: "serial",
      mode: "any",
      roleKeys: ["comprehensive_director"],
      approvedRoleKeys: approvedFirst ? ["comprehensive_director"] : [],
      roleScopesByRole: { comprehensive_director: "global" }
    },
    {
      name: "财务主管审批",
      protocolVersion: 1,
      executionMode: "serial",
      mode: "any",
      roleKeys: ["finance_director"],
      approvedRoleKeys: [],
      roleScopesByRole: { finance_director: "global" }
    },
    {
      name: "董事长或总经理任一人审批",
      protocolVersion: 1,
      executionMode: "serial",
      mode: "any",
      roleKeys: ["general_manager", "chairman"],
      approvedRoleKeys: [],
      roleScopesByRole: { general_manager: "global", chairman: "global" }
    }
  ];
}

function makeLoanRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "loan-1",
    code: "CJ20261223-001",
    entryMode: "approval",
    status: "approval_pending",
    revision: 1,
    counterpartyKey: "person:张三",
    borrowerKind: "person",
    borrowerNameSnapshot: "张三",
    borrowerBusinessPartyId: null,
    borrowerUserId: null,
    projectId: null,
    projectNameSnapshot: null,
    borrowerBusinessParty: null,
    borrowerUser: null,
    project: null,
    account: null,
    companyEntity: null,
    amountYuan: new Prisma.Decimal("10000.0000"),
    disbursedYuan: new Prisma.Decimal("0.0000"),
    expectedRepayOn: "2027-06-30",
    preferredFundingChannel: "company",
    reason: "临时资金周转",
    interestNote: null,
    note: null,
    evidenceFileId: null,
    evidenceFile: null,
    approvalInstanceId: "round-1",
    approvalInstance: {
      id: "round-1",
      status: "in_progress",
      flowType: "outbound_loan.approve",
      businessType: "outbound_loan",
      businessId: "loan-1",
      currentNodeIndex: 0,
      frozenNodes: makeSerialDuties(false),
      applicantUserId: "applicant-1"
    },
    approvedAt: null,
    rejectedAt: null,
    withdrawnAt: null,
    disbursedOn: null,
    fundingChannel: null,
    openingTreatment: null,
    anchorAsOfDate: null,
    accountId: null,
    scopeKey: null,
    accountNameSnapshot: null,
    companyEntityId: null,
    externalChannelLabel: null,
    evidenceReference: null,
    custodianUserId: null,
    registrationId: null,
    registration: null,
    confirmedAt: null,
    confirmedByUserId: null,
    confirmedBy: null,
    reviewNote: null,
    returnedAt: null,
    returnedByUserId: null,
    returnedBy: null,
    returnReason: null,
    cancelledAt: null,
    cancelledByUserId: null,
    cancelledBy: null,
    cancelReason: null,
    reversedAt: null,
    reversedByUserId: null,
    reversedBy: null,
    reversalReason: null,
    reversalRegistrationId: null,
    reversalRegistration: null,
    reversalIdempotencyKey: null,
    createdByUserId: "applicant-1",
    createdBy: { id: "applicant-1", name: "申请人" },
    idempotencyKey: "idem-loan-1",
    payloadFingerprint: "fp-1",
    createdAt: new Date("2026-12-23T01:00:00Z"),
    updatedAt: new Date("2026-12-23T01:00:00Z"),
    backfillAllocations: [],
    disbursements: [],
    ...overrides
  };
}

function createLoanHarness(initialLoan: ReturnType<typeof makeLoanRow>) {
  let loan = { ...initialLoan };
  const rounds = new Map<string, Record<string, unknown>>();
  if (loan.approvalInstance) {
    rounds.set(loan.approvalInstance.id, { ...loan.approvalInstance });
  }
  const actionLogs: Array<Record<string, unknown>> = [];
  const auditLogs: Array<Record<string, unknown>> = [];

  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        isActive: true,
        name: where.id === "applicant-1" ? "申请人" : "其他用户"
      }))
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId?: string; projectId?: unknown } }) => {
        if (where?.projectId && typeof where.projectId === "object") return [];
        if (where?.userId === "outsider-1" || where?.userId === "other-user") {
          return [{ positionId: "pos-emp" }];
        }
        return [{ positionId: "pos-fd" }];
      })
    },
    position: {
      findFirst: jest.fn().mockResolvedValue({ id: "pos-pm" }),
      findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] }; key?: string } }) => {
        if (where?.key === "project_manager") return [{ id: "pos-pm", key: "project_manager" }];
        const ids = where?.id?.in ?? [];
        const all = [
          { id: "pos-fd", key: "finance_director" },
          { id: "pos-emp", key: "employee" },
          { id: "pos-pm", key: "project_manager" }
        ];
        return ids.length ? all.filter((p) => ids.includes(p.id)) : all;
      })
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    project: {
      findFirst: jest.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: where.id === "proj-2" ? "二号项目" : "一号项目",
        isActive: true
      }))
    },
    companyEntity: {
      findFirst: jest.fn().mockResolvedValue(null)
    },
    outboundLoan: {
      findUnique: jest.fn(async () => ({
        ...loan,
        approvalInstance: loan.approvalInstanceId ? (rounds.get(loan.approvalInstanceId) ?? null) : null
      })),
      findUniqueOrThrow: jest.fn(async () => ({
        ...loan,
        approvalInstance: loan.approvalInstanceId ? (rounds.get(loan.approvalInstanceId) ?? null) : null
      })),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        loan = {
          ...loan,
          ...data,
          ...(typeof data.amountYuan === "string"
            ? { amountYuan: new Prisma.Decimal(data.amountYuan) }
            : {})
        };
        return loan;
      }),
      findMany: jest.fn().mockResolvedValue([])
    },
    outboundLoanDisbursement: {
      findMany: jest.fn().mockResolvedValue([])
    },
    outboundLoanRepayment: {
      findMany: jest.fn().mockResolvedValue([])
    },
    paymentExecutionOutboundLoanOffset: {
      findMany: jest.fn().mockResolvedValue([])
    },
    loanBilateralOffsetRecord: {
      findMany: jest.fn().mockResolvedValue([])
    },
    outboundLoanWriteOff: {
      findMany: jest.fn().mockResolvedValue([])
    },
    bankFeeRegistration: {
      findMany: jest.fn().mockResolvedValue([])
    },
    registeredFundAccount: {
      findMany: jest.fn().mockResolvedValue([])
    },
    approvalDelegation: {
      findMany: jest.fn().mockResolvedValue([])
    },
    approvalInstance: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => rounds.get(where.id) ?? null),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
        const found = rounds.get(where.id);
        if (!found) throw new Error(`missing round ${where.id}`);
        return found;
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        rounds.set(String(data.id), { ...data });
        return data;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const next = { ...(rounds.get(where.id) ?? {}), ...data };
        rounds.set(where.id, next);
        return next;
      })
    },
    approvalActionLog: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        actionLogs.push(data);
        return { id: `log-${actionLogs.length}`, ...data };
      }),
      findFirst: jest.fn(async ({ where }: { where: { approvalInstanceId: string; action: string } }) => {
        return (
          actionLogs.find(
            (l) => l.approvalInstanceId === where.approvalInstanceId && l.action === where.action
          ) ?? null
        );
      }),
      findMany: jest.fn(async ({ where }: { where: { approvalInstanceId: string; action?: string } }) => {
        return actionLogs.filter(
          (l) =>
            l.approvalInstanceId === where.approvalInstanceId &&
            (!where.action || l.action === where.action)
        );
      })
    }
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
  };
  const auth = { confirmPassword: jest.fn() };
  const audit = {
    record: jest.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      auditLogs.push(entry);
    })
  };

  const service = new OutboundLoanService(prisma as never, auth as never, audit as never);
  return {
    service,
    getLoan: () => loan,
    rounds,
    actionLogs,
    auditLogs,
    tx
  };
}

describe("Wave 2: OutboundLoan withdraw -> draft -> edit/resubmit/abandon", () => {
  it("withdraws before first approval into draft (clears approvalInstanceId, optional reason, no password)", async () => {
    const h = createLoanHarness(makeLoanRow());
    const result = await h.service.actApproval("applicant-1", "loan-1", {
      action: "withdraw",
      expectedRevision: 1
    });

    expect(result.status).toBe("draft");
    expect(result.statusLabel).toBe("草稿");
    expect(result.approvalInstanceId).toBeNull();
    expect(result.canEditDraft).toBe(true);
    expect(result.canResubmitApproval).toBe(true);
    expect(result.canAbandonDraft).toBe(true);
    expect(h.rounds.get("round-1")?.status).toBe("withdrawn");
    expect(h.actionLogs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          approvalInstanceId: "round-1",
          action: "withdraw",
          comment: "申请人主动撤回"
        })
      ])
    );
  });

  it("blocks withdrawal with 409 once any approver has approved", async () => {
    const approvedLoan = makeLoanRow({
      approvalInstance: {
        id: "round-1",
        status: "in_progress",
        flowType: "outbound_loan.approve",
        businessType: "outbound_loan",
        businessId: "loan-1",
        currentNodeIndex: 1,
        frozenNodes: makeSerialDuties(true),
        applicantUserId: "applicant-1"
      }
    });
    const h = createLoanHarness(approvedLoan);

    await expect(
      h.service.actApproval("applicant-1", "loan-1", {
        action: "withdraw",
        expectedRevision: 1
      })
    ).rejects.toThrow(ConflictException);
  });

  it("edits all business fields in draft, resubmits with a new ApprovalInstance, and allows withdrawing again before first approval", async () => {
    const h = createLoanHarness(makeLoanRow());
    await h.service.actApproval("applicant-1", "loan-1", {
      action: "withdraw",
      expectedRevision: 1
    });

    const saved = await h.service.saveDraft("applicant-1", "loan-1", {
      expectedRevision: 1,
      borrowerKind: "person",
      borrowerName: "李四",
      projectId: "proj-2",
      amountYuan: "25000.50",
      expectedRepayOn: "2027-09-01",
      preferredFundingChannel: "public_cash",
      reason: "变更后的借款事由",
      interestNote: "年化 6%",
      note: "草稿备注"
    });

    expect(saved.status).toBe("draft");
    expect(saved.revision).toBe(2);
    expect(saved.borrowerNameSnapshot).toBe("李四");
    expect(saved.projectId).toBe("proj-2");
    expect(saved.amountYuan).toBe("25000.5000");
    expect(saved.preferredFundingChannel).toBe("public_cash");
    expect(saved.reason).toBe("变更后的借款事由");
    expect(saved.approvalInstanceId).toBeNull();

    // Non-applicant cannot edit draft
    await expect(
      h.service.saveDraft("other-user", "loan-1", {
        expectedRevision: 2,
        borrowerKind: "person",
        borrowerName: "李四",
        amountYuan: "25000.50",
        preferredFundingChannel: "public_cash",
        reason: "越权修改"
      })
    ).rejects.toThrow(ForbiddenException);

    // Resubmit starts a brand-new ApprovalInstance
    const resubmitted = await h.service.resubmitApprovalLoan("applicant-1", "loan-1", {
      expectedRevision: 2,
      borrowerKind: "person",
      borrowerName: "李四",
      projectId: "proj-2",
      amountYuan: "30000.00",
      expectedRepayOn: "2027-10-01",
      preferredFundingChannel: "company",
      reason: "重提原因"
    });

    expect(resubmitted.status).toBe("approval_pending");
    expect(resubmitted.revision).toBe(3);
    expect(resubmitted.approvalInstanceId).toBeTruthy();
    expect(resubmitted.approvalInstanceId).not.toBe("round-1");
    expect(resubmitted.canWithdraw).toBe(true);

    // Withdraw again before first approval on the new round
    const withdrawnAgain = await h.service.actApproval("applicant-1", "loan-1", {
      action: "withdraw",
      expectedRevision: 3,
      reason: "再次撤回修改"
    });
    expect(withdrawnAgain.status).toBe("draft");
    expect(withdrawnAgain.approvalInstanceId).toBeNull();
  });

  it("abandons a draft into abandoned and preserves legacy withdrawn resubmission compatibility", async () => {
    const h = createLoanHarness(makeLoanRow({ status: "draft", approvalInstanceId: null, approvalInstance: null }));

    await expect(
      h.service.abandonDraft("other-user", "loan-1", { expectedRevision: 1 })
    ).rejects.toThrow(ForbiddenException);

    const abandoned = await h.service.abandonDraft("applicant-1", "loan-1", {
      expectedRevision: 1,
      reason: "取消借款"
    });
    expect(abandoned.status).toBe("abandoned");
    expect(abandoned.statusLabel).toBe("已放弃");
    expect(abandoned.canEditDraft).toBe(false);
    expect(abandoned.canAbandonDraft).toBe(false);
    expect(abandoned.canResubmitApproval).toBe(false);

    // Legacy withdrawn record can still be read & resubmitted
    const legacyHarness = createLoanHarness(
      makeLoanRow({
        status: "withdrawn",
        withdrawnAt: new Date("2026-12-20T00:00:00Z"),
        approvalInstance: {
          id: "round-legacy",
          status: "withdrawn",
          flowType: "outbound_loan.approve",
          businessType: "outbound_loan",
          businessId: "loan-1",
          currentNodeIndex: 0,
          frozenNodes: makeSerialDuties(false),
          applicantUserId: "applicant-1"
        },
        approvalInstanceId: "round-legacy"
      })
    );
    const legacyResubmitted = await legacyHarness.service.resubmitApprovalLoan("applicant-1", "loan-1", {
      expectedRevision: 1,
      borrowerKind: "person",
      borrowerName: "张三",
      amountYuan: "10000.00",
      preferredFundingChannel: "company",
      reason: "历史撤回单重提"
    });
    expect(legacyResubmitted.status).toBe("approval_pending");
    expect(legacyResubmitted.approvalInstanceId).not.toBe("round-legacy");
  });
});

describe("Wave 2: OutboundLoanWriteOff withdraw -> draft -> edit/resubmit/abandon", () => {
  function createWriteOffHarness(initialStatus = "approval_pending", approvedFirst = false) {
    let writeOff = {
      id: "wo-1",
      code: "DWJHX-20261223-001",
      outboundLoanId: "loan-bf-1",
      originKind: "backfill_loan",
      outboundLoanDisbursementId: null,
      counterpartyKey: "person:王五",
      borrowerKind: "person",
      borrowerNameSnapshot: "王五",
      projectId: null,
      projectNameSnapshot: null,
      fundingChannel: "company",
      sourceCompanyEntityId: "co-1",
      amountYuan: new Prisma.Decimal("5000.0000"),
      reason: "借款人失联坏账核销",
      note: null,
      evidenceFileId: null,
      evidenceFile: null,
      status: initialStatus,
      approvalInstanceId: "wo-round-1",
      operatingFactId: null,
      operatingImpactEntryId: null,
      requestedByUserId: "fin-1",
      requestedBy: { id: "fin-1", name: "财务主管" },
      approvedByUserId: null,
      approvedBy: null,
      approvedAt: null,
      rejectedAt: null,
      withdrawnAt: null,
      idempotencyKey: "wo-idem-1",
      payloadFingerprint: "wo-fp-1",
      createdAt: new Date("2026-12-23T01:00:00Z"),
      updatedAt: new Date("2026-12-23T01:00:00Z"),
      outboundLoan: {
        id: "loan-bf-1",
        code: "CJBL-001",
        entryMode: "backfill",
        borrowerKind: "person",
        borrowerNameSnapshot: "王五",
        counterpartyKey: "person:王五",
        projectId: null,
        projectNameSnapshot: null,
        amountYuan: new Prisma.Decimal("10000.0000"),
        disbursedOn: "2026-10-01"
      },
      outboundLoanDisbursement: null,
      project: null,
      sourceCompanyEntity: { id: "co-1", name: "主公司" }
    };

    const rounds = new Map<string, Record<string, unknown>>([
      [
        "wo-round-1",
        {
          id: "wo-round-1",
          status: initialStatus === "approval_pending" ? "in_progress" : "withdrawn",
          businessType: "outbound_loan_write_off",
          flowType: "outbound_loan_write_off.approve",
          businessId: "wo-1",
          applicantUserId: "fin-1",
          currentNodeIndex: approvedFirst ? 1 : 0,
          frozenNodes: makeSerialDuties(approvedFirst)
        }
      ]
    ]);
    const actionLogs: Array<Record<string, unknown>> = approvedFirst
      ? [{ id: "log-app-1", approvalInstanceId: "wo-round-1", action: "approve", actorUserId: "approver-1" }]
      : [];

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          isActive: true
        }))
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where?: { userId?: string; projectId?: unknown } }) => {
          if (where?.projectId && typeof where.projectId === "object") return [];
          return [{ positionId: "pos-fd" }];
        })
      },
      position: {
        findFirst: jest.fn().mockResolvedValue({ id: "pos-pm" }),
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] }; key?: string } }) => {
          if (where?.key === "project_manager") return [{ id: "pos-pm", key: "project_manager" }];
          const ids = where?.id?.in ?? [];
          const all = [
            { id: "pos-fd", key: "finance_director" },
            { id: "pos-pm", key: "project_manager" }
          ];
          return ids.length ? all.filter((p) => ids.includes(p.id)) : all;
        })
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoan: {
        findUnique: jest.fn(async () => ({
          id: "loan-bf-1",
          entryMode: "backfill",
          counterpartyKey: "person:王五"
        })),
        findUniqueOrThrow: jest.fn(async () => ({
          id: "loan-bf-1",
          code: "CJBL-001",
          entryMode: "backfill",
          status: "confirmed",
          reversedAt: null,
          fundingChannel: "company",
          companyEntityId: "co-1",
          counterpartyKey: "person:王五",
          borrowerKind: "person",
          borrowerNameSnapshot: "王五",
          projectId: null,
          projectNameSnapshot: null,
          project: null,
          amountYuan: new Prisma.Decimal("10000.0000"),
          disbursedOn: "2026-10-01"
        })),
        findMany: jest.fn(async () => [
          {
            id: "loan-bf-1",
            code: "CJBL-001",
            entryMode: "backfill",
            status: "confirmed",
            reversedAt: null,
            fundingChannel: "company",
            companyEntityId: "co-1",
            companyEntity: { id: "co-1", name: "主公司" },
            counterpartyKey: "person:王五",
            borrowerKind: "person",
            borrowerNameSnapshot: "王五",
            borrowerBusinessPartyId: null,
            borrowerUserId: null,
            projectId: null,
            projectNameSnapshot: null,
            amountYuan: new Prisma.Decimal("10000.0000"),
            disbursedOn: "2026-10-01",
            expectedRepayOn: null,
            createdAt: new Date("2026-10-01T00:00:00Z")
          }
        ])
      },
      outboundLoanDisbursement: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
      loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
      outboundLoanWriteOff: {
        findUnique: jest.fn(async () => ({ ...writeOff })),
        findUniqueOrThrow: jest.fn(async () => ({ ...writeOff })),
        findMany: jest.fn(async ({ where }: { where?: { status?: { in?: string[] }; id?: { not?: string } } }) => {
          const allowedStatuses = where?.status?.in ?? [];
          if (where?.id?.not === writeOff.id) return [];
          return allowedStatuses.includes(writeOff.status) ? [writeOff] : [];
        }),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          writeOff = {
            ...writeOff,
            ...data,
            ...(typeof data.amountYuan === "string"
              ? { amountYuan: new Prisma.Decimal(data.amountYuan) }
              : {})
          };
          return { ...writeOff };
        })
      },
      approvalInstance: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => rounds.get(where.id) ?? null),
        findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => {
          const found = rounds.get(where.id);
          if (!found) throw new Error(`missing round ${where.id}`);
          return found;
        }),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          rounds.set(String(data.id), { ...data });
          return data;
        }),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const next = { ...(rounds.get(where.id) ?? {}), ...data };
          rounds.set(where.id, next);
          return next;
        })
      },
      approvalActionLog: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          actionLogs.push({ id: `wo-log-${actionLogs.length + 1}`, createdAt: new Date(), ...data });
          return actionLogs[actionLogs.length - 1];
        }),
        findFirst: jest.fn(async ({ where }: { where: { approvalInstanceId: string; action: string } }) => {
          return (
            actionLogs.find(
              (l) => l.approvalInstanceId === where.approvalInstanceId && l.action === where.action
            ) ?? null
          );
        }),
        findMany: jest.fn(async ({ where }: { where: { approvalInstanceId: string } }) => {
          return actionLogs.filter((l) => l.approvalInstanceId === where.approvalInstanceId);
        })
      }
    };

    const prisma = {
      $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
    };
    const service = new OutboundLoanWriteOffService(
      prisma as never,
      { confirmPassword: jest.fn() } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never
    );
    return { service, getWriteOff: () => writeOff, rounds };
  }

  it("withdraws into draft (releasing write-off capacity), supports draft edit, resubmit with cap re-check, re-withdraw, and abandon", async () => {
    const h = createWriteOffHarness("approval_pending", false);

    // 1. Withdraw before first approval -> draft
    const withdrawn = await h.service.actApproval("fin-1", "wo-1", { action: "withdraw" });
    expect(withdrawn.status).toBe("draft");
    expect(withdrawn.statusLabel).toBe("草稿");
    expect(withdrawn.approvalInstanceId).toBeNull();
    expect(withdrawn.canEditDraft).toBe(true);
    expect(withdrawn.canResubmit).toBe(true);
    expect(withdrawn.canAbandon).toBe(true);
    expect(h.rounds.get("wo-round-1")?.status).toBe("withdrawn");

    // 2. Non-initiator cannot edit/abandon
    await expect(
      h.service.updateDraft("other-fin", "wo-1", { amountYuan: "4000.00", reason: "越权" })
    ).rejects.toThrow(ForbiddenException);

    // 3. Edit draft
    const edited = await h.service.updateDraft("fin-1", "wo-1", {
      amountYuan: "6000.00",
      reason: "核对后调整坏账核销金额",
      note: "附法院终本裁定"
    });
    expect(edited.status).toBe("draft");
    expect(edited.amountYuan).toBe("6000.0000");
    expect(edited.reason).toBe("核对后调整坏账核销金额");
    expect(edited.note).toBe("附法院终本裁定");

    // 4. Resubmit exceeding available balance (10,000) is rejected with 409
    await expect(
      h.service.resubmit("fin-1", "wo-1", {
        amountYuan: "15000.00",
        reason: "超额核销"
      })
    ).rejects.toThrow(ConflictException);

    // 5. Resubmit within cap opens a brand-new ApprovalInstance
    const resubmitted = await h.service.resubmit("fin-1", "wo-1", {
      amountYuan: "6500.00",
      reason: "最终确认核销"
    });
    expect(resubmitted.status).toBe("approval_pending");
    expect(resubmitted.approvalInstanceId).toBeTruthy();
    expect(resubmitted.approvalInstanceId).not.toBe("wo-round-1");
    expect(resubmitted.canWithdraw).toBe(true);

    // 6. Can withdraw again before first approval, then abandon
    const withdrawn2 = await h.service.actApproval("fin-1", "wo-1", { action: "withdraw" });
    expect(withdrawn2.status).toBe("draft");

    const abandoned = await h.service.abandon("fin-1", "wo-1", { reason: "已追回款项" });
    expect(abandoned.status).toBe("abandoned");
    expect(abandoned.statusLabel).toBe("已放弃");
    expect(abandoned.canEditDraft).toBe(false);
    expect(abandoned.canAbandon).toBe(false);
  });

  it("blocks withdrawal with 409 after first approval and keeps legacy withdrawn records readable", async () => {
    const approvedH = createWriteOffHarness("approval_pending", true);
    await expect(
      approvedH.service.actApproval("fin-1", "wo-1", { action: "withdraw" })
    ).rejects.toThrow(ConflictException);

    const legacyH = createWriteOffHarness("withdrawn", false);
    const detail = await legacyH.service.detail("fin-1", "wo-1");
    expect(detail.status).toBe("withdrawn");
    expect(detail.statusLabel).toBe("已撤回");
    expect(detail.canEditDraft).toBe(false);
    expect(detail.canWithdraw).toBe(false);
  });
});
