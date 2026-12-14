import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { OfflinePaidBackfillService } from "./offline-paid-backfill.service";

const dec = (v: string) => new Prisma.Decimal(v);

describe("OfflinePaidBackfillService", () => {
  function createHarness() {
    const state = {
      rolesByUser: new Map<string, string[]>([
        ["u-keeper", ["comprehensive_director"]],
        ["u-cashier", ["finance_staff"]],
        ["u-fd", ["finance_director"]],
        ["u-emp", ["employee"]]
      ]),
      users: [
        { id: "u-keeper", name: "杨颖", isActive: true },
        { id: "u-cashier", name: "梁出纳", isActive: true },
        { id: "u-fd", name: "王主管", isActive: true },
        { id: "u-emp", name: "赵工", isActive: true }
      ],
      projects: [{ id: "proj-1", code: "P001", name: "一号标段", isActive: true }],
      companies: [{ id: "co-1", name: "甲公司", isActive: true }],
      accounts: [
        {
          id: "acc-cash",
          scopeKey: "public_cash",
          kind: "public_cash",
          companyEntityId: null,
          writeRevision: 1,
          company: null,
          publicCashCustody: { currentCustodianId: "u-keeper" }
        },
        {
          id: "acc-co-1",
          scopeKey: "company:co-1",
          kind: "company",
          companyEntityId: "co-1",
          writeRevision: 1,
          company: { id: "co-1", name: "甲公司", isActive: true },
          publicCashCustody: null
        }
      ],
      registrations: [
        {
          id: "reg-cash-1",
          accountId: "acc-cash",
          version: 1,
          kind: "opening",
          status: "confirmed",
          previousRegistrationId: null,
          balanceYuan: dec("10738.2600"),
          coveredExecutionIds: [],
          asOfDate: "2026-12-08",
          sources: [
            {
              id: "src-cash-daily",
              registrationId: "reg-cash-1",
              lineNo: 1,
              previousSourceBatchId: null,
              sourceStatus: "known",
              sourceName: "杨颖个卡",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: dec("10738.2600")
            }
          ]
        },
        {
          id: "reg-co-1",
          accountId: "acc-co-1",
          version: 1,
          kind: "opening",
          status: "confirmed",
          previousRegistrationId: null,
          balanceYuan: dec("50000.0000"),
          coveredExecutionIds: [],
          asOfDate: "2026-12-08",
          sources: [
            {
              id: "src-co-daily",
              registrationId: "reg-co-1",
              lineNo: 1,
              previousSourceBatchId: null,
              sourceStatus: "known",
              sourceName: "基本户期初",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: dec("50000.0000")
            }
          ]
        }
      ] as Array<Record<string, unknown>>,
      sourceBatches: [] as Array<Record<string, unknown>>,
      backfills: [] as Array<Record<string, unknown>>,
      allocations: [] as Array<Record<string, unknown>>,
      loanAccounts: [] as Array<Record<string, unknown>>,
      loanEntries: [] as Array<Record<string, unknown>>,
      audits: [] as Array<Record<string, unknown>>
    };

    for (const reg of state.registrations) {
      for (const s of reg.sources as Array<Record<string, unknown>>) {
        state.sourceBatches.push(s);
      }
    }

    const tx = {
      $queryRaw: jest.fn(async (sqlObj: { strings: readonly string[]; values: unknown[] }) => {
        const sqlText = sqlObj.strings.join(" ");
        if (sqlText.includes("EmployeeProjectLoanAccount")) {
          if (sqlText.includes("scopeKey")) {
            const [userId, scopeKey] = sqlObj.values;
            return state.loanAccounts.filter(a => a.userId === userId && a.scopeKey === scopeKey);
          }
          const [id] = sqlObj.values;
          return state.loanAccounts.filter(a => a.id === id);
        }
        return [{ id: "locked" }];
      }),
      $executeRaw: jest.fn(async () => 0),
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => state.users.find(u => u.id === where.id) ?? null),
        findMany: jest.fn(async () => state.users)
      },
      project: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => state.projects.find(p => p.id === where.id) ?? null),
        findMany: jest.fn(async () => state.projects)
      },
      registeredFundAccount: {
        findUnique: jest.fn(async ({ where }: { where: { scopeKey?: string; id?: string } }) =>
          state.accounts.find(a => (where.scopeKey ? a.scopeKey === where.scopeKey : a.id === where.id)) ?? null),
        findMany: jest.fn(async () =>
          state.accounts.map(a => ({
            ...a,
            registrations: state.registrations
              .filter(r => r.accountId === a.id)
              .sort((x, y) => Number(y.version) - Number(x.version))
          }))
        ),
        update: jest.fn(async () => ({}))
      },
      publicCashCustody: {
        findUnique: jest.fn(async ({ where }: { where: { accountId: string } }) =>
          where.accountId === "acc-cash" ? { currentCustodianId: "u-keeper" } : null)
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn(async ({ where }: { where: { accountId: string; status?: string } }) =>
          state.registrations
            .filter(r => r.accountId === where.accountId && (!where.status || r.status === where.status))
            .sort((a, b) => Number(b.version) - Number(a.version))[0] ?? null
        ),
        findMany: jest.fn(async ({ where }: { where: { accountId: string } }) =>
          state.registrations
            .filter(r => r.accountId === where.accountId)
            .sort((a, b) => Number(b.version) - Number(a.version))
        ),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: `reg-${state.registrations.length + 1}`, sources: [], ...data };
          state.registrations.push(row);
          return row;
        })
      },
      fundAccountSourceBatch: {
        findMany: jest.fn(async ({ where }: { where?: { registrationId?: { in?: string[] }; id?: { in?: string[] } } }) => {
          if (where?.registrationId?.in) {
            return state.sourceBatches.filter(b => where.registrationId!.in!.includes(String(b.registrationId)));
          }
          if (where?.id?.in) {
            return state.sourceBatches.filter(b => where.id!.in!.includes(String(b.id)));
          }
          return state.sourceBatches;
        }),
        createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
          const created = data.map((item, idx) => ({ id: `src-${state.sourceBatches.length + idx + 1}`, ...item }));
          state.sourceBatches.push(...created);
          const reg = state.registrations.find(r => r.id === data[0]?.registrationId);
          if (reg) reg.sources = created;
          return { count: created.length };
        })
      },
      registeredFundPaymentAllocation: { findMany: jest.fn(async () => []) },
      registeredFundTransferLine: { findMany: jest.fn(async () => []) },
      fileObject: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map(id => ({ id, originalName: `${id}.pdf`, mimeType: "application/pdf", sizeBytes: 1024n }))
        )
      },
      offlinePaidBackfillRecord: {
        findFirst: jest.fn(async ({ where }: { where: { code?: { startsWith: string } } }) => {
          const prefix = where.code?.startsWith ?? "";
          return state.backfills
            .filter(r => String(r.code).startsWith(prefix))
            .sort((a, b) => String(b.code).localeCompare(String(a.code)))[0] ?? null;
        }),
        findUnique: jest.fn(async ({ where }: { where: { id?: string; idempotencyKey?: string } }) => {
          const found = state.backfills.find(r => (where.id ? r.id === where.id : r.idempotencyKey === where.idempotencyKey));
          if (!found) return null;
          return { ...found, allocations: state.allocations.filter(a => a.recordId === found.id) };
        }),
        findMany: jest.fn(async () => state.backfills),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { createdAt: new Date(), updatedAt: new Date(), ...data };
          state.backfills.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const idx = state.backfills.findIndex(r => r.id === where.id);
          state.backfills[idx] = { ...state.backfills[idx], ...data, updatedAt: new Date() };
          return state.backfills[idx];
        })
      },
      offlinePaidBackfillAllocation: {
        createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
          state.allocations.push(...data);
          return { count: data.length };
        })
      },
      employeeProjectLoanAccount: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: `loan-acc-${state.loanAccounts.length + 1}`,
            fundedAmountCents: 0n,
            offsetAmountCents: 0n,
            repaidAmountCents: 0n,
            reservedOffsetAmountCents: 0n,
            balanceAmountCents: 0n,
            ...data
          };
          state.loanAccounts.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const idx = state.loanAccounts.findIndex(a => a.id === where.id);
          state.loanAccounts[idx] = { ...state.loanAccounts[idx], ...data };
          return state.loanAccounts[idx];
        })
      },
      employeeProjectLoanEntry: {
        findFirst: jest.fn(async ({ where }: { where: { loanAccountId: string } }) =>
          state.loanEntries
            .filter(e => e.loanAccountId === where.loanAccountId)
            .sort((a, b) => Number(b.sequenceNo) - Number(a.sequenceNo))[0] ?? null
        ),
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          state.loanEntries.find(e => e.id === where.id) ?? null
        ),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { id: `loan-entry-${state.loanEntries.length + 1}`, ...data };
          state.loanEntries.push(row);
          return row;
        })
      }
    };

    const prisma = {
      $transaction: async <T>(fn: (client: unknown) => Promise<T>) => fn(tx)
    };
    const auth = {
      confirmPassword: jest.fn(async (_uid: string, pwd: string) => {
        if (pwd !== "ValidPwd!1") throw new BadRequestException("密码错误");
      })
    };
    const audit = {
      record: jest.fn(async (_tx: unknown, payload: Record<string, unknown>) => {
        state.audits.push(payload);
      })
    };

    const reviewNotifications = {
      queuePendingReview: jest.fn().mockResolvedValue(true),
      queueReturned: jest.fn().mockResolvedValue(true),
      afterCommit: jest.fn().mockResolvedValue(undefined)
    };

    const service = new OfflinePaidBackfillService(
      prisma as never,
      auth as never,
      audit as never,
      undefined,
      reviewNotifications as never
    );
    // Replace internal role resolver with deterministic map
    (service as unknown as { roles: { resolveActiveRoleScopesInTransaction: (_tx: unknown, uid: string) => Promise<string[]> } }).roles = {
      resolveActiveRoleScopesInTransaction: async (_tx, uid) => state.rolesByUser.get(uid) ?? []
    };

    return { service, state, auth, reviewNotifications };
  }

  it("公共现金保管人（综合部主管）录入期初当天（2026-12-08）线下已付报销单：密码确认直接生效扣减余额，并支持合并单据与冲销回补", async () => {
    const { service, state } = createHarness();

    const created = await service.create("u-keeper", {
      businessType: "expense_reimbursement",
      scopeKey: "public_cash",
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-08", // 恰好等于期初核对日（Q19）
      paidAmountCents: "50000", // ¥500.00
      projectId: "proj-1",
      expenseCategory: "差旅与交通燃油",
      payeeName: "张三",
      summary: "过渡期线下已签批差旅报销",
      reason: "12月8日白天已付现金，未含在12月7日期初内",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-combined-1",
      expectedRegistrationId: "reg-cash-1",
      sourceAllocations: [{ sourceBatchId: "src-cash-daily", amountCents: "50000" }],
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "idem-keeper-1"
    });

    expect(created.status).toBe("confirmed");
    expect(created.paymentRegistrationId).toBeTruthy();
    const latestCashReg = state.registrations.filter(r => r.accountId === "acc-cash").at(-1)!;
    expect((latestCashReg.balanceYuan as Prisma.Decimal).toFixed(4)).toBe("10238.2600");

    // 冲销作废：精准回补余额与原来源池
    const reversed = await service.reverse("u-keeper", created.id, {
      reason: "金额录错需作废重录",
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "rev-keeper-1"
    });
    expect(reversed.status).toBe("reversed");
    expect(reversed.reversalRegistrationId).toBeTruthy();
    const afterRev = state.registrations.filter(r => r.accountId === "acc-cash").at(-1)!;
    expect((afterRev.balanceYuan as Prisma.Decimal).toFixed(4)).toBe("10738.2600");
  });

  it("出纳仅可录入「已含期初不扣余额」的历史公共现金单据（走财务主管复核）；期初后扣减公共现金被严格拦截", async () => {
    const { service, state } = createHarness();

    // 拦截：出纳试图扣减公共现金实时余额 -> 403
    await expect(service.create("u-cashier", {
      businessType: "incidental_expense",
      scopeKey: "public_cash",
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-09",
      paidAmountCents: "10000",
      payeeName: "物业处",
      summary: "尝试扣公共现金",
      reason: "测试越权",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-1",
      sourceAllocations: [{ sourceBatchId: "src-cash-daily", amountCents: "10000" }],
      idempotencyKey: "idem-forbid-1"
    })).rejects.toThrow(ForbiddenException);

    // 允许：出纳录入期初前历史公共现金单据 -> pending_review -> 财务主管复核生效（绝不扣余额）
    const submitted = await service.create("u-cashier", {
      businessType: "expense_reimbursement",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-01",
      paidAmountCents: "80000",
      projectId: "proj-1",
      payeeName: "老李",
      summary: "12月1日历史工地现金支出",
      reason: "已在期初余额中扣除，仅归档记成本",
      combinedApprovalAndPaymentProof: false,
      approvalProofFileId: "file-approve-1",
      paymentVoucherFileId: "file-pay-1",
      idempotencyKey: "idem-cashier-hist-1"
    });
    expect(submitted.status).toBe("pending_review");
    expect(submitted.paymentRegistrationId).toBeNull();

    // 财务主管退回 -> 出纳修改重提 -> 财务主管复核确认
    const returned = await service.returnRecord("u-fd", submitted.id, {
      expectedRevision: 1,
      returnReason: "请补充线下单号",
      idempotencyKey: "ret-1"
    });
    expect(returned.status).toBe("returned");

    const resubmitted = await service.resubmit("u-cashier", submitted.id, {
      expectedRevision: 1,
      businessType: "expense_reimbursement",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-01",
      paidAmountCents: "80000",
      projectId: "proj-1",
      payeeName: "老李",
      summary: "12月1日历史工地现金支出",
      reason: "已在期初余额中扣除，仅归档记成本",
      offlineDocumentNo: "PZ-2026-088",
      combinedApprovalAndPaymentProof: false,
      approvalProofFileId: "file-approve-1",
      paymentVoucherFileId: "file-pay-1",
      idempotencyKey: "idem-cashier-hist-1"
    });
    expect(resubmitted.status).toBe("pending_review");
    expect(resubmitted.revision).toBe(2);

    const confirmed = await service.confirm("u-fd", submitted.id, {
      expectedRevision: 2,
      reviewNote: "原始凭据齐全，确认归档",
      idempotencyKey: "conf-1"
    });
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.paymentRegistrationId).toBeNull();
    // 公共现金余额毫发无损
    expect(state.registrations.filter(r => r.accountId === "acc-cash")).toHaveLength(1);
  });

  it("员工暂支备用金支持部分冲抵（仅剩余挂账员工暂支账户），期初后扣余额禁止直接抵扣退回现金，冲销时若已被报销预留则拦截保护", async () => {
    const { service, state } = createHarness();

    // 期初后扣减当前余额时，不允许直接填写已退回现金金额（防止实盘余额与现金流水偏少）
    await expect(service.create("u-keeper", {
      businessType: "employee_loan",
      scopeKey: "public_cash",
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-09",
      paidAmountCents: "500000",
      projectId: "proj-1",
      loanBorrowerUserId: "u-emp",
      loanOffsetStatus: "partial",
      loanOffsetAmountCents: "300000",
      loanRepaidAmountCents: "50000",
      invoiceFileId: "file-inv-1",
      summary: "工地临时备用金（期初后错误直接抵退回现金）",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-loan-proof-bad",
      expectedRegistrationId: "reg-cash-1",
      sourceAllocations: [{ sourceBatchId: "src-cash-daily", amountCents: "500000" }],
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "idem-loan-repaid-blocked"
    })).rejects.toThrow(BadRequestException);

    // 借 5000 元，已拿 3000 元发票冲抵，剩余 2000 元挂账；reason 留空时自动沿用 summary
    const created = await service.create("u-keeper", {
      businessType: "employee_loan",
      scopeKey: "public_cash",
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-09",
      paidAmountCents: "500000",
      projectId: "proj-1",
      loanBorrowerUserId: "u-emp",
      loanOffsetStatus: "partial",
      loanOffsetAmountCents: "300000",
      loanRepaidAmountCents: "0",
      invoiceFileId: "file-inv-1",
      summary: "工地临时备用金（部分发票冲抵）",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-loan-proof-1",
      expectedRegistrationId: "reg-cash-1",
      sourceAllocations: [{ sourceBatchId: "src-cash-daily", amountCents: "500000" }],
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "idem-loan-partial-1"
    });

    expect(created.reason).toBe("工地临时备用金（部分发票冲抵）");
    expect(created.remainingLoanAmountCents).toBe("200000");
    expect(state.loanAccounts).toHaveLength(1);
    expect(state.loanAccounts[0].balanceAmountCents).toBe(200000n);
    expect(state.loanEntries).toHaveLength(1);

    // 模拟员工后续报销已预留了这笔 2000 元中的 500 元 -> 此时禁止直接冲销
    state.loanAccounts[0].reservedOffsetAmountCents = 50000n;
    await expect(service.reverse("u-fd", created.id, {
      reason: "尝试强行冲销",
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "rev-blocked-1"
    })).rejects.toThrow(ConflictException);

    // 释放预留后允许财务主管冲销：同时回补现金余额与冲回员工暂支余额
    state.loanAccounts[0].reservedOffsetAmountCents = 0n;
    const reversed = await service.reverse("u-fd", created.id, {
      reason: "核对重复补录，正式冲销",
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "rev-ok-1"
    });
    expect(reversed.status).toBe("reversed");
    expect(state.loanAccounts[0].balanceAmountCents).toBe(0n);

    // 已含在当前核对余额内的历史暂支允许同时填写已发票冲抵与已退回现金
    const histLoan = await service.create("u-keeper", {
      businessType: "employee_loan",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-01",
      paidAmountCents: "500000",
      projectId: "proj-1",
      loanBorrowerUserId: "u-emp",
      loanOffsetStatus: "partial",
      loanOffsetAmountCents: "300000",
      loanRepaidAmountCents: "50000",
      invoiceFileId: "file-inv-2",
      summary: "历史备用金（部分发票冲抵+已退现金）",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-loan-proof-hist",
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "idem-loan-hist-repaid"
    });
    expect(histLoan.remainingLoanAmountCents).toBe("150000");
    expect(state.loanAccounts[0].balanceAmountCents).toBe(150000n);
  });

  it("被退回的补录单若原制单人已失去出纳/财务主管岗位则禁止修改重提", async () => {
    const { service, state } = createHarness();
    const submitted = await service.create("u-cashier", {
      businessType: "incidental_expense",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-05",
      paidAmountCents: "50000",
      payeeName: "快递",
      summary: "历史快递费",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-role-1",
      idempotencyKey: "idem-role-1"
    });
    await service.returnRecord("u-fd", submitted.id, {
      expectedRevision: 1,
      returnReason: "补充凭据",
      idempotencyKey: "ret-role-1"
    });
    // 模拟原制单人调岗失去出纳权限
    state.rolesByUser.set("u-cashier", ["employee"]);
    await expect(service.resubmit("u-cashier", submitted.id, {
      expectedRevision: 1,
      businessType: "incidental_expense",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-05",
      paidAmountCents: "50000",
      payeeName: "快递",
      summary: "历史快递费重提",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-role-1",
      idempotencyKey: "resub-role-1"
    })).rejects.toThrow(ForbiddenException);
  });

  it("期初之前日期禁止选择「期初后扣减当前余额」防呆校验", async () => {
    const { service } = createHarness();
    await expect(service.create("u-keeper", {
      businessType: "expense_reimbursement",
      scopeKey: "public_cash",
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-07", // 早于期初核对日 2026-12-08
      paidAmountCents: "10000",
      payeeName: "张三",
      summary: "期初前单据误选扣余额",
      reason: "防呆测试",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-old-1",
      sourceAllocations: [{ sourceBatchId: "src-cash-daily", amountCents: "10000" }],
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "idem-date-guard-1"
    })).rejects.toThrow(BadRequestException);
  });

  it("当同日补录编号达到 999 时可正确递增到 1000 与 1001 不发生字典序碰撞", async () => {
    const { service, state } = createHarness();
    state.backfills.push(
      { id: "bf-seed-001", code: "BL-20261205-001", paidOn: "2026-12-05" },
      { id: "bf-seed-999", code: "BL-20261205-999", paidOn: "2026-12-05" },
      { id: "bf-other-day", code: "BL-20261204-2000", paidOn: "2026-12-04" }
    );
    const created1000 = await service.create("u-cashier", {
      businessType: "incidental_expense",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-05",
      paidAmountCents: "50000",
      payeeName: "快递",
      summary: "第1000笔",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-role-1",
      idempotencyKey: "idem-seq-1000"
    });
    expect(created1000.code).toBe("BL-20261205-1000");

    const created1001 = await service.create("u-cashier", {
      businessType: "incidental_expense",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-05",
      paidAmountCents: "50000",
      payeeName: "快递",
      summary: "第1001笔",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-role-2",
      idempotencyKey: "idem-seq-1001"
    });
    expect(created1001.code).toBe("BL-20261205-1001");
  });

  it("pending_review 补录与重提触发待复核短信，退回触发退回短信，直生效不触发待复核短信", async () => {
    const { service, reviewNotifications } = createHarness();

    // Direct confirm by custodian -> no pending review SMS
    await service.create("u-keeper", {
      businessType: "incidental_expense",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-05",
      paidAmountCents: "30000",
      payeeName: "物业",
      summary: "直生效测试",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-direct-1",
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "idem-sms-direct"
    });
    expect(reviewNotifications.queuePendingReview).not.toHaveBeenCalled();

    // Pending review create by cashier -> queuePendingReview + afterCommit
    const pending = await service.create("u-cashier", {
      businessType: "incidental_expense",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-05",
      paidAmountCents: "50000",
      payeeName: "快递",
      summary: "待复核补录短信测试",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-sms-1",
      idempotencyKey: "idem-sms-pending"
    });
    expect(pending.status).toBe("pending_review");
    expect(reviewNotifications.queuePendingReview).toHaveBeenCalledWith(expect.anything(), {
      reviewKind: "offline_paid_backfill",
      businessId: pending.id,
      revision: 1,
      actorUserId: "u-cashier"
    });
    expect(reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

    // Return -> queueReturned + afterCommit
    reviewNotifications.afterCommit.mockClear();
    await service.returnRecord("u-fd", pending.id, {
      expectedRevision: 1,
      returnReason: "附件模糊",
      idempotencyKey: "idem-sms-return"
    });
    expect(reviewNotifications.queueReturned).toHaveBeenCalledWith(expect.anything(), {
      reviewKind: "offline_paid_backfill",
      businessId: pending.id,
      revision: 1,
      recipientUserId: "u-cashier",
      actorUserId: "u-fd"
    });
    expect(reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);

    // Resubmit -> queuePendingReview(revision 2) + afterCommit
    reviewNotifications.queuePendingReview.mockClear();
    reviewNotifications.afterCommit.mockClear();
    await service.resubmit("u-cashier", pending.id, {
      expectedRevision: 1,
      businessType: "incidental_expense",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-05",
      paidAmountCents: "50000",
      payeeName: "快递",
      summary: "重提补录短信测试",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-sms-1",
      idempotencyKey: "idem-sms-resub"
    });
    expect(reviewNotifications.queuePendingReview).toHaveBeenCalledWith(expect.anything(), {
      reviewKind: "offline_paid_backfill",
      businessId: pending.id,
      revision: 2,
      actorUserId: "u-cashier"
    });
    expect(reviewNotifications.afterCommit).toHaveBeenCalledTimes(1);
  });
});
