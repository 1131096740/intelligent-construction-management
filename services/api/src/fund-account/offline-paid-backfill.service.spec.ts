import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { CreateOfflinePaidBackfillDto, ResubmitOfflinePaidBackfillDto } from "./offline-paid-backfill.dto";
import {
  OfflinePaidBackfillService,
  resolveOfflineBackfillLoanOffsetState
} from "./offline-paid-backfill.service";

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
      sqlCallLog: [] as Array<{ op: "$executeRaw" | "$queryRaw"; sql: string; values: unknown[] }>,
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
      expenseClaims: [] as Array<Record<string, unknown>>,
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
        state.sqlCallLog.push({ op: "$queryRaw", sql: sqlText, values: [...sqlObj.values] });
        if (sqlText.includes("EmployeeProjectLoanAccount")) {
          if (sqlText.includes("borrowerKey") && sqlText.includes("scopeKey")) {
            const [borrowerKey, scopeKey] = sqlObj.values;
            return state.loanAccounts.filter(
              a => a.borrowerKey === borrowerKey && a.scopeKey === scopeKey
            );
          }
          if (sqlText.includes("scopeKey")) {
            const [userId, scopeKey] = sqlObj.values;
            return state.loanAccounts.filter(a => a.userId === userId && a.scopeKey === scopeKey);
          }
          const [id] = sqlObj.values;
          return state.loanAccounts.filter(a => a.id === id);
        }
        return [{ id: "locked" }];
      }),
      $executeRaw: jest.fn(async (sqlObj?: { strings?: readonly string[]; values?: unknown[] }) => {
        if (sqlObj?.strings) {
          state.sqlCallLog.push({
            op: "$executeRaw",
            sql: sqlObj.strings.join(" "),
            values: [...(sqlObj.values ?? [])]
          });
        }
        return 0;
      }),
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
        findFirst: jest.fn(async ({ where }: { where: { accountId: string; status?: string; kind?: string; version?: { gt?: number } } }) =>
          state.registrations
            .filter(r =>
              r.accountId === where.accountId &&
              (!where.status || r.status === where.status) &&
              (!where.kind || r.kind === where.kind) &&
              (where.version?.gt === undefined || Number(r.version) > where.version.gt)
            )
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
        findMany: jest.fn(async ({ where }: { where?: { borrowerKind?: string } } = {}) =>
          where?.borrowerKind
            ? state.loanAccounts.filter(a => a.borrowerKind === where.borrowerKind)
            : state.loanAccounts
        ),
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
      expenseClaim: {
        findMany: jest.fn(async () => state.expenseClaims)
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

  it("DTO 校验支持非系统内借款人姓名/电话，拦截纯空白与超长字段（含重提 DTO）", async () => {
    const baseValid = {
      businessType: "employee_loan",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-05",
      paidAmountCents: "100000",
      loanBorrowerUserId: null,
      loanBorrowerName: "王外部",
      loanBorrowerPhone: "13800138000",
      loanOffsetStatus: "none",
      summary: "非系统内人员暂支",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-dto-1",
      idempotencyKey: "idem-dto-1"
    };

    expect(await validate(plainToInstance(CreateOfflinePaidBackfillDto, baseValid))).toHaveLength(0);
    expect(
      await validate(plainToInstance(CreateOfflinePaidBackfillDto, { ...baseValid, loanBorrowerPhone: null }))
    ).toHaveLength(0);
    expect(
      await validate(plainToInstance(ResubmitOfflinePaidBackfillDto, { ...baseValid, expectedRevision: 1 }))
    ).toHaveLength(0);

    const blankNameErrors = await validate(
      plainToInstance(CreateOfflinePaidBackfillDto, { ...baseValid, loanBorrowerName: "   \u3000  " })
    );
    expect(blankNameErrors.some(e => e.property === "loanBorrowerName")).toBe(true);

    const blankPhoneErrors = await validate(
      plainToInstance(CreateOfflinePaidBackfillDto, { ...baseValid, loanBorrowerPhone: "  " })
    );
    expect(blankPhoneErrors.some(e => e.property === "loanBorrowerPhone")).toBe(true);

    const overlongNameErrors = await validate(
      plainToInstance(CreateOfflinePaidBackfillDto, { ...baseValid, loanBorrowerName: "张".repeat(201) })
    );
    expect(overlongNameErrors.some(e => e.property === "loanBorrowerName")).toBe(true);

    const overlongPhoneErrors = await validate(
      plainToInstance(CreateOfflinePaidBackfillDto, { ...baseValid, loanBorrowerPhone: "1".repeat(51) })
    );
    expect(overlongPhoneErrors.some(e => e.property === "loanBorrowerPhone")).toBe(true);
  });

  it("非系统内人员暂支补录：支持未冲抵/部分冲抵/全额冲抵，共享 external:<name> 挂账账户并在列表与详情透出快照字段", async () => {
    const { service, state } = createHarness();

    // 1. 公共现金保管人直接生效：未冲抵 + 无电话，姓名含首尾及全角空格 -> 规范化为 external:王 外部
    const first = await service.create("u-keeper", {
      businessType: "employee_loan",
      scopeKey: "public_cash",
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-09",
      paidAmountCents: "200000",
      projectId: "proj-1",
      loanBorrowerUserId: null,
      loanBorrowerName: "  王\u3000外部  ",
      loanBorrowerPhone: null,
      loanOffsetStatus: "none",
      summary: "外部施工队长暂支备用金",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-ext-1",
      expectedRegistrationId: "reg-cash-1",
      sourceAllocations: [{ sourceBatchId: "src-cash-daily", amountCents: "200000" }],
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "idem-ext-none-1"
    });

    expect(first.status).toBe("confirmed");
    expect(first.payeeName).toBe("王\u3000外部");
    expect(first.loanBorrowerUserId).toBeNull();
    expect(first.loanBorrowerName).toBe("王\u3000外部");
    expect(first.loanBorrowerPhone).toBeNull();
    expect(first.remainingLoanAmountCents).toBe("200000");

    expect(state.loanAccounts).toHaveLength(1);
    expect(state.loanAccounts[0]).toMatchObject({
      userId: null,
      borrowerKind: "external_person",
      borrowerKey: "external:王 外部",
      borrowerNameSnapshot: "王\u3000外部",
      borrowerPhoneSnapshot: null,
      scopeKey: "project:proj-1",
      fundedAmountCents: 200000n,
      balanceAmountCents: 200000n
    });
    expect(state.loanEntries).toHaveLength(1);

    // 验证首次建户前先按确定性键获取事务级咨询锁，避免并发首个挂账触发 P2002 唯一冲突，且顺序在 RegisteredFundAccount 锁之后、EmployeeProjectLoanAccount FOR UPDATE 之前
    const fundLockIdx = state.sqlCallLog.findIndex(
      c => c.op === "$queryRaw" && c.sql.includes("RegisteredFundAccount")
    );
    const advisoryLockIdx = state.sqlCallLog.findIndex(
      c =>
        c.op === "$executeRaw" &&
        c.sql.includes("pg_advisory_xact_lock") &&
        c.values[0] === "employee-loan-account:external:王 外部:project:proj-1"
    );
    const loanSelectIdx = state.sqlCallLog.findIndex(
      c => c.op === "$queryRaw" && c.sql.includes("EmployeeProjectLoanAccount") && c.sql.includes("borrowerKey")
    );
    expect(fundLockIdx).toBeGreaterThanOrEqual(0);
    expect(advisoryLockIdx).toBeGreaterThan(fundLockIdx);
    expect(loanSelectIdx).toBeGreaterThan(advisoryLockIdx);

    // 2. 第二笔同人（普通空格）部分冲抵 + 带电话 -> 复用同一 EmployeeProjectLoanAccount 并补齐 phone 快照
    const second = await service.create("u-keeper", {
      businessType: "employee_loan",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-01",
      paidAmountCents: "300000",
      projectId: "proj-1",
      loanBorrowerName: "王 外部",
      loanBorrowerPhone: " 13800138000 ",
      loanOffsetStatus: "partial",
      loanOffsetAmountCents: "100000",
      loanRepaidAmountCents: "50000",
      invoiceFileId: "file-ext-inv-1",
      summary: "历史外部备用金（部分冲抵）",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-ext-2",
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "idem-ext-partial-1"
    });

    expect(second.status).toBe("confirmed");
    expect(second.payeeName).toBe("王 外部");
    expect(second.loanBorrowerUserId).toBeNull();
    expect(second.loanBorrowerName).toBe("王 外部");
    expect(second.loanBorrowerPhone).toBe("13800138000");
    expect(second.remainingLoanAmountCents).toBe("150000");
    expect(state.loanAccounts).toHaveLength(1);
    expect(state.loanAccounts[0]).toMatchObject({
      borrowerKey: "external:王 外部",
      borrowerPhoneSnapshot: "13800138000",
      fundedAmountCents: 350000n,
      balanceAmountCents: 350000n
    });

    // 3. 全额冲抵结清：不新增挂账分录，账户余额不变
    const third = await service.create("u-keeper", {
      businessType: "employee_loan",
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-02",
      paidAmountCents: "80000",
      projectId: "proj-1",
      loanBorrowerName: "王 外部",
      loanBorrowerPhone: "13800138000",
      loanOffsetStatus: "full",
      invoiceFileId: "file-ext-inv-2",
      summary: "历史外部备用金（已全额发票冲抵）",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-ext-3",
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "idem-ext-full-1"
    });

    expect(third.status).toBe("confirmed");
    expect(third.remainingLoanAmountCents).toBe("0");
    expect(third.loanEntryId).toBeNull();
    expect(state.loanAccounts[0].balanceAmountCents).toBe(350000n);
    expect(state.loanEntries).toHaveLength(2);

    // 4. 列表接口透出 loanBorrowerUserId / loanBorrowerName / loanBorrowerPhone 且支持手机号关键字检索
    const listed = await service.list("u-fd", { keyword: "13800138000" });
    expect(listed.items).toHaveLength(2);
    expect(listed.items[0]).toMatchObject({
      loanBorrowerUserId: null,
      loanBorrowerName: "王 外部",
      loanBorrowerPhone: "13800138000"
    });
  });

  it("严格校验借款人 XOR、非暂支业务禁填借款人、停用员工及外部借款人幂等指纹隔离", async () => {
    const { service, state } = createHarness();
    state.users.push({ id: "u-inactive", name: "离职张", isActive: false });

    const baseLoan = {
      businessType: "employee_loan" as const,
      scopeKey: "public_cash",
      openingTreatment: "included_in_opening" as const,
      paidOn: "2026-12-05",
      paidAmountCents: "100000",
      loanOffsetStatus: "none" as const,
      summary: "XOR 校验测试",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-xor-1",
      confirmationPassword: "ValidPwd!1"
    };

    // 同时传系统员工与外部姓名 -> 拒绝
    await expect(
      service.create("u-keeper", {
        ...baseLoan,
        loanBorrowerUserId: "u-emp",
        loanBorrowerName: "王外部",
        idempotencyKey: "idem-xor-both"
      })
    ).rejects.toThrow(BadRequestException);

    // 两者均未传 -> 拒绝
    await expect(
      service.create("u-keeper", {
        ...baseLoan,
        idempotencyKey: "idem-xor-neither"
      })
    ).rejects.toThrow(BadRequestException);

    // 系统员工同时传外部电话 -> 拒绝
    await expect(
      service.create("u-keeper", {
        ...baseLoan,
        loanBorrowerUserId: "u-emp",
        loanBorrowerPhone: "13900139000",
        idempotencyKey: "idem-xor-sys-phone"
      })
    ).rejects.toThrow(BadRequestException);

    // 停用系统员工 -> 拒绝
    await expect(
      service.create("u-keeper", {
        ...baseLoan,
        loanBorrowerUserId: "u-inactive",
        idempotencyKey: "idem-xor-inactive"
      })
    ).rejects.toThrow(BadRequestException);

    // 纯空白外部姓名/电话 -> 拒绝
    await expect(
      service.create("u-keeper", {
        ...baseLoan,
        loanBorrowerName: "   ",
        idempotencyKey: "idem-xor-blank-name"
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.create("u-keeper", {
        ...baseLoan,
        loanBorrowerName: "王外部",
        loanBorrowerPhone: "   ",
        idempotencyKey: "idem-xor-blank-phone"
      })
    ).rejects.toThrow(BadRequestException);

    // 非 employee_loan 业务传入任一借款人字段 -> 拒绝
    for (const extra of [
      { loanBorrowerUserId: "u-emp" },
      { loanBorrowerName: "王外部" },
      { loanBorrowerPhone: "13800138000" }
    ]) {
      await expect(
        service.create("u-keeper", {
          businessType: "incidental_expense",
          scopeKey: "public_cash",
          openingTreatment: "included_in_opening",
          paidOn: "2026-12-05",
          paidAmountCents: "50000",
          payeeName: "物业",
          ...extra,
          summary: "非暂支误传借款人",
          combinedApprovalAndPaymentProof: true,
          approvalProofFileId: "file-xor-nonloan",
          confirmationPassword: "ValidPwd!1",
          idempotencyKey: `idem-nonloan-${Object.keys(extra)[0]}`
        })
      ).rejects.toThrow(BadRequestException);
    }

    // 幂等指纹包含外部借款人姓名/电话：相同载荷重放成功，改姓名或电话则报 ConflictException
    const created = await service.create("u-keeper", {
      ...baseLoan,
      loanBorrowerName: "李外部",
      loanBorrowerPhone: "13811112222",
      idempotencyKey: "idem-ext-fp-1"
    });
    const replayed = await service.create("u-keeper", {
      ...baseLoan,
      loanBorrowerName: "李外部",
      loanBorrowerPhone: "13811112222",
      idempotencyKey: "idem-ext-fp-1"
    });
    expect(replayed.id).toBe(created.id);

    await expect(
      service.create("u-keeper", {
        ...baseLoan,
        loanBorrowerName: "李外部",
        loanBorrowerPhone: "13999998888",
        idempotencyKey: "idem-ext-fp-1"
      })
    ).rejects.toThrow(ConflictException);
  });

  it("非系统内人员暂支补录完整流转：公司账户待复核 -> 退回 -> 修改重提 -> 复核确认挂账 -> 预留拦截与冲销回补", async () => {
    const { service, state } = createHarness();

    // 出纳在公司账户提交非系统内人员暂支（进入 pending_review，不提前挂账）
    const pending = await service.create("u-cashier", {
      businessType: "employee_loan",
      scopeKey: "company:co-1",
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-09",
      paidAmountCents: "400000",
      projectId: null,
      loanBorrowerName: "陈师傅",
      loanBorrowerPhone: "13600001111",
      loanOffsetStatus: "none",
      summary: "公司账户直付外部班组备用金",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-co-ext-1",
      sourceAllocations: [{ sourceBatchId: "src-co-daily", amountCents: "400000" }],
      idempotencyKey: "idem-co-ext-1"
    });
    expect(pending.status).toBe("pending_review");
    expect(pending.loanBorrowerUserId).toBeNull();
    expect(pending.loanBorrowerName).toBe("陈师傅");
    expect(pending.loanBorrowerPhone).toBe("13600001111");
    expect(state.loanAccounts).toHaveLength(0);

    // 财务主管退回 -> 出纳修改外部借款人姓名与电话后重提
    const returned = await service.returnRecord("u-fd", pending.id, {
      expectedRevision: 1,
      returnReason: "核对借款人姓名应为全名",
      idempotencyKey: "ret-co-ext-1"
    });
    expect(returned.status).toBe("returned");

    const resubmitted = await service.resubmit("u-cashier", pending.id, {
      expectedRevision: 1,
      businessType: "employee_loan",
      scopeKey: "company:co-1",
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-09",
      paidAmountCents: "400000",
      projectId: null,
      loanBorrowerName: "陈建军",
      loanBorrowerPhone: "13600002222",
      loanOffsetStatus: "none",
      summary: "公司账户直付外部班组备用金（修正全名）",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-co-ext-1",
      sourceAllocations: [{ sourceBatchId: "src-co-daily", amountCents: "400000" }],
      idempotencyKey: "resub-co-ext-1"
    });
    expect(resubmitted.status).toBe("pending_review");
    expect(resubmitted.revision).toBe(2);
    expect(resubmitted.payeeName).toBe("陈建军");
    expect(resubmitted.loanBorrowerName).toBe("陈建军");
    expect(resubmitted.loanBorrowerPhone).toBe("13600002222");

    // 财务主管复核确认 -> 扣减公司余额并挂账至 external:陈建军 / general
    const confirmed = await service.confirm("u-fd", pending.id, {
      expectedRevision: 2,
      reviewNote: "核对借条与网银回单无误",
      expectedRegistrationId: "reg-co-1",
      idempotencyKey: "conf-co-ext-1"
    });
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.loanEntryId).toBeTruthy();
    expect(state.loanAccounts).toHaveLength(1);
    expect(state.loanAccounts[0]).toMatchObject({
      userId: null,
      borrowerKind: "external_person",
      borrowerKey: "external:陈建军",
      borrowerNameSnapshot: "陈建军",
      borrowerPhoneSnapshot: "13600002222",
      scopeKey: "general",
      fundedAmountCents: 400000n,
      balanceAmountCents: 400000n
    });

    const afterConfirmCoReg = state.registrations.filter(r => r.accountId === "acc-co-1").at(-1)!;
    expect((afterConfirmCoReg.balanceYuan as Prisma.Decimal).toFixed(4)).toBe("46000.0000");

    // 模拟报销预留 1000 元 -> 冲销拦截（记录事务前注册版本数以便模拟真实数据库事务回滚）
    const regCountBeforeBlocked = state.registrations.length;
    const batchCountBeforeBlocked = state.sourceBatches.length;
    state.loanAccounts[0].reservedOffsetAmountCents = 100000n;
    await expect(
      service.reverse("u-fd", pending.id, {
        reason: "尝试冲销已预留外部暂支",
        confirmationPassword: "ValidPwd!1",
        idempotencyKey: "rev-co-ext-blocked"
      })
    ).rejects.toThrow(ConflictException);
    state.registrations.length = regCountBeforeBlocked;
    state.sourceBatches.length = batchCountBeforeBlocked;

    // 释放预留 -> 冲销成功（loanBorrowerUserId === null 依然精准冲回暂支账户与公司余额）
    state.loanAccounts[0].reservedOffsetAmountCents = 0n;
    const reversed = await service.reverse("u-fd", pending.id, {
      reason: "重复补录作废冲销",
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "rev-co-ext-ok"
    });
    expect(reversed.status).toBe("reversed");
    expect(reversed.reversalLoanEntryId).toBeTruthy();
    expect(state.loanAccounts[0]).toMatchObject({
      fundedAmountCents: 0n,
      balanceAmountCents: 0n
    });
    const latestCoReg = state.registrations.filter(r => r.accountId === "acc-co-1").at(-1)!;
    expect((latestCoReg.balanceYuan as Prisma.Decimal).toFixed(4)).toBe("50000.0000");
  });

  it("options() 聚合 externalLoanBorrowers：汇总可见作用域余额，严格过滤不可见项目零泄露（姓名/电话/余额均不透出）", async () => {
    const { service, state } = createHarness();
    state.loanAccounts.push(
      {
        id: "la-sys",
        userId: "u-emp",
        borrowerKind: "system_user",
        borrowerKey: "user:u-emp",
        borrowerNameSnapshot: "赵工",
        borrowerPhoneSnapshot: null,
        projectId: "proj-1",
        companyEntityId: null,
        scopeKey: "project:proj-1",
        balanceAmountCents: 999900n,
        reservedOffsetAmountCents: 0n
      },
      {
        id: "la-ext-1-hidden",
        userId: null,
        borrowerKind: "external_person",
        borrowerKey: "external:王外部",
        borrowerNameSnapshot: "王外部",
        borrowerPhoneSnapshot: "13999990000",
        projectId: "proj-inactive",
        companyEntityId: null,
        scopeKey: "project:proj-inactive",
        balanceAmountCents: 500000n,
        reservedOffsetAmountCents: 0n
      },
      {
        id: "la-ext-1-p1",
        userId: null,
        borrowerKind: "external_person",
        borrowerKey: "external:王外部",
        borrowerNameSnapshot: "王外部",
        borrowerPhoneSnapshot: null,
        projectId: "proj-1",
        companyEntityId: null,
        scopeKey: "project:proj-1",
        balanceAmountCents: 200000n,
        reservedOffsetAmountCents: 50000n
      },
      {
        id: "la-ext-1-gen",
        userId: null,
        borrowerKind: "external_person",
        borrowerKey: "external:王外部",
        borrowerNameSnapshot: "王外部",
        borrowerPhoneSnapshot: "13800138000",
        projectId: null,
        companyEntityId: null,
        scopeKey: "general",
        balanceAmountCents: 100000n,
        reservedOffsetAmountCents: 120000n
      },
      {
        id: "la-ext-2-hidden-only",
        userId: null,
        borrowerKind: "external_person",
        borrowerKey: "external:林隐藏",
        borrowerNameSnapshot: "林隐藏",
        borrowerPhoneSnapshot: "13700001111",
        projectId: "proj-inactive",
        companyEntityId: null,
        scopeKey: "project:proj-inactive",
        balanceAmountCents: 400000n,
        reservedOffsetAmountCents: 0n
      }
    );

    state.expenseClaims.push(
      {
        claimType: "loan",
        applicantUserId: null,
        status: "approved",
        projectId: "proj-1",
        applicantNameSnapshot: "周待放款",
        applicantPhoneSnapshot: "13511112222"
      },
      {
        claimType: "loan",
        applicantUserId: null,
        status: "approved",
        projectId: "proj-inactive",
        applicantNameSnapshot: "吴机密借款人",
        applicantPhoneSnapshot: "13400009999"
      },
      {
        claimType: "loan",
        applicantUserId: null,
        status: "voided",
        projectId: null,
        applicantNameSnapshot: "已作废借款人",
        applicantPhoneSnapshot: null
      }
    );

    state.backfills.push(
      {
        id: "bf-ext-pending",
        businessType: "employee_loan",
        loanBorrowerUserId: null,
        projectId: null,
        loanBorrowerNameSnapshot: "孙待复核",
        loanBorrowerPhoneSnapshot: "13622223333",
        status: "pending_review"
      },
      {
        id: "bf-ext-hidden-proj",
        businessType: "employee_loan",
        loanBorrowerUserId: null,
        projectId: "proj-inactive",
        loanBorrowerNameSnapshot: "郑隐藏补录人",
        loanBorrowerPhoneSnapshot: "13388887777",
        status: "pending_review"
      },
      {
        id: "bf-ext-reversed",
        businessType: "employee_loan",
        loanBorrowerUserId: null,
        projectId: "proj-1",
        loanBorrowerNameSnapshot: "已冲销借款人",
        loanBorrowerPhoneSnapshot: null,
        status: "reversed"
      }
    );

    const opts = await service.options("u-fd");
    // 不可见项目（proj-inactive）的借款人、电话及余额完全不泄露
    expect(opts.externalLoanBorrowers).toEqual([
      {
        borrowerKey: "external:王外部",
        name: "王外部",
        phone: "13800138000",
        totalBalanceAmountCents: "300000",
        scopes: [
          {
            scopeKey: "general",
            projectId: null,
            companyEntityId: null,
            balanceAmountCents: "100000",
            reservedOffsetAmountCents: "120000",
            availableOffsetAmountCents: "0"
          },
          {
            scopeKey: "project:proj-1",
            projectId: "proj-1",
            companyEntityId: null,
            balanceAmountCents: "200000",
            reservedOffsetAmountCents: "50000",
            availableOffsetAmountCents: "150000"
          }
        ]
      },
      {
        borrowerKey: "external:孙待复核",
        name: "孙待复核",
        phone: "13622223333",
        totalBalanceAmountCents: "0",
        scopes: []
      },
      {
        borrowerKey: "external:周待放款",
        name: "周待放款",
        phone: "13511112222",
        totalBalanceAmountCents: "0",
        scopes: []
      }
    ]);
    const serialized = JSON.stringify(opts.externalLoanBorrowers);
    expect(serialized).not.toContain("林隐藏");
    expect(serialized).not.toContain("吴机密借款人");
    expect(serialized).not.toContain("郑隐藏补录人");
    expect(serialized).not.toContain("13999990000");
  });

  it("冲销核对后扣余额（post_opening_deduct）线下已付补录时，若之后存在已确认的余额核对更正（correction）则强制拦截", async () => {
    const { service, state } = createHarness();
    const created = await service.create("u-keeper", {
      businessType: "expense_reimbursement",
      scopeKey: "public_cash",
      openingTreatment: "post_opening_deduct",
      paidOn: "2026-12-08",
      paidAmountCents: "20000",
      projectId: "proj-1",
      expenseCategory: "差旅与交通燃油",
      payeeName: "李师傅",
      summary: "现场加油费补录",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-combined-1",
      expectedRegistrationId: "reg-cash-1",
      sourceAllocations: [{ sourceBatchId: "src-cash-daily", amountCents: "20000" }],
      confirmationPassword: "ValidPwd!1",
      idempotencyKey: "11111111-1111-4111-8111-111111119901"
    });
    expect(created.status).toBe("confirmed");

    // Insert a subsequent confirmed balance correction registration (version > origin payment registration)
    const latestVersion = Math.max(...state.registrations.map(r => Number(r.version)));
    state.registrations.push({
      id: "reg-cash-correction-after",
      accountId: "acc-cash",
      version: latestVersion + 1,
      kind: "correction",
      status: "confirmed",
      asOfDate: "2026-12-10",
      balanceYuan: new Prisma.Decimal("5000.0000"),
      coveredExecutionIds: [],
      sources: []
    });

    await expect(
      service.reverse("u-keeper", created.id, {
        reason: "尝试跨核对更正冲销",
        confirmationPassword: "ValidPwd!1",
        expectedRegistrationId: "reg-cash-correction-after",
        idempotencyKey: "11111111-1111-4111-8111-111111119902"
      })
    ).rejects.toThrow("余额核对更正");
  });
});

describe("resolveOfflineBackfillLoanOffsetState", () => {
  it("returns null status and zero amounts for non-employee_loan types", () => {
    expect(
      resolveOfflineBackfillLoanOffsetState({
        businessType: "expense_reimbursement",
        openingTreatment: "included_in_opening",
        paidAmountCents: 100000n,
        loanOffsetStatus: "full",
        loanOffsetAmountCents: "100000",
        loanRepaidAmountCents: "0",
        invoiceFileId: null
      })
    ).toEqual({
      loanOffsetStatus: null,
      loanOffsetAmountCents: 0n,
      loanRepaidAmountCents: 0n,
      remainingLoanAmountCents: 0n
    });
  });

  it("resolves none (default), full, and valid partial states matching DB check invariants", () => {
    expect(
      resolveOfflineBackfillLoanOffsetState({
        businessType: "employee_loan",
        openingTreatment: "post_opening_deduct",
        paidAmountCents: 500000n
      })
    ).toEqual({
      loanOffsetStatus: "none",
      loanOffsetAmountCents: 0n,
      loanRepaidAmountCents: 0n,
      remainingLoanAmountCents: 500000n
    });

    expect(
      resolveOfflineBackfillLoanOffsetState({
        businessType: "employee_loan",
        openingTreatment: "included_in_opening",
        paidAmountCents: 500000n,
        loanOffsetStatus: "full",
        invoiceFileId: "file-inv-1"
      })
    ).toEqual({
      loanOffsetStatus: "full",
      loanOffsetAmountCents: 500000n,
      loanRepaidAmountCents: 0n,
      remainingLoanAmountCents: 0n
    });

    expect(
      resolveOfflineBackfillLoanOffsetState({
        businessType: "employee_loan",
        openingTreatment: "included_in_opening",
        paidAmountCents: 500000n,
        loanOffsetStatus: "partial",
        loanOffsetAmountCents: "200000",
        loanRepaidAmountCents: "100000",
        invoiceFileId: "file-inv-2"
      })
    ).toEqual({
      loanOffsetStatus: "partial",
      loanOffsetAmountCents: 200000n,
      loanRepaidAmountCents: 100000n,
      remainingLoanAmountCents: 200000n
    });

    expect(
      resolveOfflineBackfillLoanOffsetState({
        businessType: "employee_loan",
        openingTreatment: "included_in_opening",
        paidAmountCents: 500000n,
        loanOffsetStatus: "partial",
        loanOffsetAmountCents: "0",
        loanRepaidAmountCents: "150000",
        invoiceFileId: null
      })
    ).toEqual({
      loanOffsetStatus: "partial",
      loanOffsetAmountCents: 0n,
      loanRepaidAmountCents: 150000n,
      remainingLoanAmountCents: 350000n
    });
  });

  it("rejects missing invoice, post_opening_deduct repaid>0, zero partial, overflow, and invalid status", () => {
    expect(() =>
      resolveOfflineBackfillLoanOffsetState({
        businessType: "employee_loan",
        openingTreatment: "included_in_opening",
        paidAmountCents: 500000n,
        loanOffsetStatus: "full",
        invoiceFileId: null
      })
    ).toThrow(new BadRequestException("员工暂支已全部发票冲抵结清时，请上传发票/冲抵凭据"));

    expect(() =>
      resolveOfflineBackfillLoanOffsetState({
        businessType: "employee_loan",
        openingTreatment: "post_opening_deduct",
        paidAmountCents: 500000n,
        loanOffsetStatus: "partial",
        loanOffsetAmountCents: "0",
        loanRepaidAmountCents: "10000"
      })
    ).toThrow(BadRequestException);

    expect(() =>
      resolveOfflineBackfillLoanOffsetState({
        businessType: "employee_loan",
        openingTreatment: "included_in_opening",
        paidAmountCents: 500000n,
        loanOffsetStatus: "partial",
        loanOffsetAmountCents: "0",
        loanRepaidAmountCents: "0"
      })
    ).toThrow(new BadRequestException("部分冲抵时，已发票冲抵金额与已退回金额不能同时为 0"));

    expect(() =>
      resolveOfflineBackfillLoanOffsetState({
        businessType: "employee_loan",
        openingTreatment: "included_in_opening",
        paidAmountCents: 500000n,
        loanOffsetStatus: "partial",
        loanOffsetAmountCents: "300000",
        loanRepaidAmountCents: "300000",
        invoiceFileId: "file-inv-3"
      })
    ).toThrow(new BadRequestException("已冲抵金额与已退回金额合计不能超过原暂支金额"));

    expect(() =>
      resolveOfflineBackfillLoanOffsetState({
        businessType: "employee_loan",
        openingTreatment: "included_in_opening",
        paidAmountCents: 500000n,
        loanOffsetStatus: "partial",
        loanOffsetAmountCents: "100000",
        loanRepaidAmountCents: "0",
        invoiceFileId: null
      })
    ).toThrow(new BadRequestException("填写了已发票冲抵金额，请上传对应发票/冲抵凭据"));

    expect(() =>
      resolveOfflineBackfillLoanOffsetState({
        businessType: "employee_loan",
        openingTreatment: "included_in_opening",
        paidAmountCents: 500000n,
        loanOffsetStatus: "unknown" as unknown as "none"
      })
    ).toThrow(new BadRequestException("无效的员工暂支冲抵状态"));
  });

  it("Wave 4A Item 2: unconditionally blocks included_in_opening when paidOn > asOfDate (even with zero bank fee) across create, updateDraft, resubmit, and confirm", async () => {
    const account = {
      id: "acc-comp-1",
      scopeKey: "company:c1",
      kind: "company",
      companyEntityId: "c1",
      company: { id: "c1", name: "测试公司", isActive: true }
    };
    const currentReg = {
      id: "reg-confirmed-1",
      accountId: "acc-comp-1",
      status: "confirmed",
      version: 1,
      asOfDate: "2026-12-10",
      balanceYuan: new Prisma.Decimal("50000.0000")
    };
    const existingRecord = {
      id: "rec-post-opening-hole",
      code: "BL-20261215-001",
      status: "draft",
      revision: 1,
      createdByUserId: "u-cashier",
      accountId: "acc-comp-1",
      scopeKey: "company:c1",
      accountKind: "company",
      companyEntityId: "c1",
      openingTreatment: "included_in_opening",
      paidOn: "2026-12-15",
      paidAmountCents: 100000n,
      businessType: "expense_reimbursement",
      projectId: null,
      payeeName: "张三",
      loanBorrowerUserId: null,
      loanBorrowerNameSnapshot: null,
      loanBorrowerPhoneSnapshot: null,
      remainingLoanAmountCents: 0n,
      loanOffsetAmountCents: 0n,
      plannedSourceAllocations: null
    };

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      offlinePaidBackfillRecord: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      registeredFundAccount: {
        findUnique: jest.fn().mockResolvedValue(account)
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockResolvedValue(currentReg)
      }
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx))
    };
    const service = new OfflinePaidBackfillService(
      prisma as never,
      { confirmPassword: jest.fn() } as never,
      { record: jest.fn() } as never
    );
    jest
      .spyOn(
        (service as unknown as { roles: { resolveActiveRoleScopesInTransaction: unknown } }).roles,
        "resolveActiveRoleScopesInTransaction" as never
      )
      .mockResolvedValue(["finance_staff", "finance_director"] as never);

    const postOpeningNoFeePayload = {
      businessType: "expense_reimbursement" as const,
      scopeKey: "company:c1",
      openingTreatment: "included_in_opening" as const,
      paidOn: "2026-12-15",
      paidAmountCents: "100000",
      payeeName: "张三",
      summary: "核对日后线下已付无手续费",
      combinedApprovalAndPaymentProof: true,
      approvalProofFileId: "file-proof-1",
      idempotencyKey: "idem-wave4a-2-create"
    };

    // 1. create must reject even without bankFeeCents
    await expect(service.create("u-cashier", postOpeningNoFeePayload)).rejects.toThrow(
      /晚于该账户最近余额核对日期.*不能选择「已含在当前核对余额内（不动余额）」/
    );

    // 2. updateDraft must reject even without bankFeeCents
    tx.offlinePaidBackfillRecord.findUnique.mockResolvedValueOnce({ ...existingRecord, status: "draft" });
    await expect(
      service.updateDraft("u-cashier", existingRecord.id, {
        ...postOpeningNoFeePayload,
        expectedRevision: 1
      })
    ).rejects.toThrow(/晚于该账户最近余额核对日期.*不能选择「已含在当前核对余额内（不动余额）」/);

    // 3. resubmit must reject even without bankFeeCents
    tx.offlinePaidBackfillRecord.findUnique.mockResolvedValueOnce({ ...existingRecord, status: "returned" });
    await expect(
      service.resubmit("u-cashier", existingRecord.id, {
        ...postOpeningNoFeePayload,
        expectedRevision: 1
      })
    ).rejects.toThrow(/晚于该账户最近余额核对日期.*不能选择「已含在当前核对余额内（不动余额）」/);

    // 4. confirm must reject if a legacy pending_review record violates paidOn > asOfDate with included_in_opening
    tx.offlinePaidBackfillRecord.findUnique.mockResolvedValueOnce({
      ...existingRecord,
      status: "pending_review",
      createdByUserId: "u-other-cashier"
    });
    (tx as Record<string, unknown>).user = {
      findUnique: jest.fn().mockResolvedValue({ name: "财务主管" })
    };
    await expect(
      service.confirm("u-director", existingRecord.id, {
        expectedRevision: 1,
        reviewNote: "复核",
        idempotencyKey: "idem-wave4a-2-confirm"
      })
    ).rejects.toThrow(/晚于该账户最近余额核对日期.*不能按「已含在当前核对余额内（不动余额）」复核确认/);
  });
});
