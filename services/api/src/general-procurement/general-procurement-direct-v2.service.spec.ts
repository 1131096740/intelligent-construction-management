import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { additionalApprovalFacts } from "../approval/approval-business-facts";
import { ExpenseClaimService } from "../expense-claim/expense-claim.service";
import { canReadGeneralProcurement } from "./general-procurement-access";
import { prepareProcurementPayment } from "./general-procurement-payment";
import { generalRequestCanRead } from "./general-procurement-request-access";
import { GeneralProcurementRequestService } from "./general-procurement-request.service";
import { GeneralProcurementService } from "./general-procurement.service";

describe("GeneralProcurement direct V2 payment, advance reimbursement, closure, finance read, and PDF facts", () => {
  it("allows finance_director, finance_accountant, and finance_staff to read V2 general procurement applications", () => {
    for (const role of ["finance_director", "finance_accountant", "finance_staff"] as const) {
      expect(
        generalRequestCanRead(
          { applicantUserId: "applicant-1" },
          { id: "viewer-1", name: "财务", isActive: true, globalRoleKeys: [role], projectRoleKeys: [] }
        )
      ).toBe(true);
    }
    expect(
      generalRequestCanRead(
        { applicantUserId: "applicant-1" },
        { id: "employee-2", name: "普通员工", isActive: true, globalRoleKeys: ["employee"], projectRoleKeys: [] }
      )
    ).toBe(false);
  });

  it("allows comprehensive_director, comprehensive_staff, and original applicant to initiate V2 direct payment for both project and company_daily", async () => {
    const runAttempt = async (opts: {
      scope: "project" | "company_daily";
      actorId: string;
      globalRoles: string[];
      projectId?: string;
    }) => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "gp-v2" }]),
        generalProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "gp-v2",
            requestProtocolVersion: 2,
            status: "approved_pending_procurement",
            scope: opts.scope,
            projectId: opts.scope === "project" ? "project-1" : null,
            companyEntityId: null,
            category: "equipment",
            applicantUserId: "applicant-1"
          })
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: opts.actorId,
            name: "测试用户",
            isActive: true
          })
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue(
            opts.globalRoles.map((_r, idx) => ({ positionId: `p-${idx}`, projectId: null }))
          )
        },
        position: {
          findMany: jest.fn().mockResolvedValue(
            opts.globalRoles.map((r, idx) => ({ id: `p-${idx}`, key: r }))
          )
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        auditLog: { findFirst: jest.fn().mockResolvedValue(null) },
        expenseClaim: { findUnique: jest.fn().mockResolvedValue(null) }
      };

      return prepareProcurementPayment(
        tx as never,
        {} as never,
        opts.actorId,
        {
          generalProcurementId: "gp-v2",
          generalProcurementRequestKey: "11111111-1111-4111-8111-111111111111",
          claimType: "incidental_expense",
          incidentalExpenseCategory: "procurement_equipment",
          projectId: opts.projectId,
          paymentSubjectKind: "public_cash",
          reason: "综合采购直付电脑",
          requestedAmountCents: "480000",
          payeeName: "联想专卖店"
        } as never,
        480_000n
      );
    };

    await expect(
      runAttempt({ scope: "company_daily", actorId: "staff-1", globalRoles: ["comprehensive_staff"] })
    ).resolves.toMatchObject({ existing: null });

    await expect(
      runAttempt({ scope: "company_daily", actorId: "applicant-1", globalRoles: ["employee"] })
    ).resolves.toMatchObject({ existing: null });

    await expect(
      runAttempt({
        scope: "project",
        actorId: "director-1",
        globalRoles: ["comprehensive_director"],
        projectId: "project-1"
      })
    ).resolves.toMatchObject({ existing: null });

    await expect(
      runAttempt({ scope: "company_daily", actorId: "unrelated-1", globalRoles: ["employee"] })
    ).rejects.toThrow(ForbiddenException);
  });

  it("closes an approved V2 general procurement and blocks when linked claims are approval_pending", async () => {
    const buildCloseHarness = (pendingClaims: number, actorRoles: string[], actorId: string) => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "gp-1" }]),
        generalProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "gp-1",
            code: "ZHCG-001",
            requestProtocolVersion: 2,
            status: "approved_pending_procurement",
            revision: 3,
            scope: "company_daily",
            projectId: null,
            applicantUserId: "applicant-1",
            closedAt: null
          }),
          update: jest.fn().mockResolvedValue({
            id: "gp-1",
            status: "closed",
            revision: 4,
            closedAt: new Date("2026-12-09T06:00:00.000Z")
          })
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: actorId, name: "综合员", isActive: true })
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue(
            actorRoles.map((_r, i) => ({ positionId: `pos-${i}` }))
          )
        },
        position: {
          findMany: jest.fn().mockResolvedValue(
            actorRoles.map((r, i) => ({ id: `pos-${i}`, key: r }))
          )
        },
        expenseClaim: { count: jest.fn().mockResolvedValue(pendingClaims) }
      };
      const prisma = { $transaction: jest.fn((fn: (c: typeof tx) => unknown) => fn(tx)) };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const service = new GeneralProcurementRequestService(
        prisma as never,
        {} as never,
        {} as never,
        audit as never,
        {} as never,
        {} as never
      );
      return { service, tx, audit };
    };

    const blocked = buildCloseHarness(1, ["comprehensive_staff"], "staff-1");
    await expect(
      blocked.service.close("gp-1", "staff-1", { revision: 3, reason: "采购完成" })
    ).rejects.toThrow(ConflictException);

    const forbidden = buildCloseHarness(0, ["employee"], "unrelated-1");
    await expect(
      forbidden.service.close("gp-1", "unrelated-1", { revision: 3 })
    ).rejects.toThrow(ForbiddenException);

    const ok = buildCloseHarness(0, ["comprehensive_staff"], "staff-1");
    const closed = await ok.service.close("gp-1", "staff-1", { revision: 3, reason: "全部到齐" });
    expect(closed).toMatchObject({ id: "gp-1", status: "closed", revision: 4 });
    expect(ok.audit.record).toHaveBeenCalledWith(
      ok.tx,
      expect.objectContaining({ action: "general_procurement.close", businessId: "gp-1" })
    );
  });

  it("includes deputy_general_manager in parallel approval nodes for company-daily GP-linked reimbursement while omitting it for spot-procurement reimbursement", async () => {
    const runSubmit = async (claim: Record<string, unknown>, gpRow: unknown, spRow: unknown) => {
      const tx = {
        $queryRaw: jest
          .fn()
          .mockResolvedValue([])
          .mockResolvedValueOnce([{ id: claim.generalProcurementId ?? claim.spotProcurementId }])
          .mockResolvedValueOnce([claim]),
        expenseClaim: {
          findUnique: jest
            .fn()
            .mockResolvedValueOnce({
              generalProcurementId: claim.generalProcurementId ?? null,
              spotProcurementId: claim.spotProcurementId ?? null,
              costBearingCompanySpecified: false,
              costBearingCompanyEntityId: null
            })
            .mockResolvedValueOnce({
              ...claim,
              status: "approval_pending",
              approvalInstanceId: "appr-1",
              loanOffsetAmountCents: 0n,
              companyPayableAmountCents: claim.requestedAmountCents
            }),
          update: jest.fn().mockResolvedValue({ id: claim.id, status: "approval_pending" })
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ isActive: true }),
          findMany: jest.fn().mockResolvedValue([
            { id: "comp-1" },
            { id: "pm-1" },
            { id: "fin-1" },
            { id: "deputy-1" },
            { id: "gm-1" }
          ])
        },
        project: {
          findFirst: jest.fn().mockResolvedValue({ id: "project-1" })
        },
        generalProcurement: { findUnique: jest.fn().mockResolvedValue(gpRow) },
        spotProcurement: { findUnique: jest.fn().mockResolvedValue(spRow) },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "comp-1", positionId: "p-comp", projectId: null },
            { userId: "fin-1", positionId: "p-fin", projectId: null },
            { userId: "deputy-1", positionId: "p-deputy", projectId: null },
            { userId: "gm-1", positionId: "p-gm", projectId: null }
          ])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([
            { id: "p-comp", key: "comprehensive_director" },
            { id: "p-fin", key: "finance_director" },
            { id: "p-deputy", key: "deputy_general_manager" },
            { id: "p-gm", key: "general_manager" }
          ])
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([
            { userId: "pm-1", positionKey: "project_manager" }
          ])
        },
        approvalInstance: {
          create: jest.fn().mockResolvedValue({ id: "appr-1" })
        },
        approvalActionLog: { create: jest.fn().mockResolvedValue({ id: "log-1" }) },
        expenseClaimLine: { findMany: jest.fn().mockResolvedValue([]) },
        expenseClaimAttachment: {
          findMany: jest.fn().mockResolvedValue([]),
          updateMany: jest.fn().mockResolvedValue({ count: 0 })
        },
        expenseClaimEntrySnapshot: { create: jest.fn().mockResolvedValue({ id: "snap-1" }) }
      };
      const prisma = { $transaction: jest.fn((fn: (c: typeof tx) => unknown) => fn(tx)) };
      const visibility = {
        businessProjectIdsInTransaction: jest.fn().mockResolvedValue(["project-1"])
      };
      const service = new ExpenseClaimService(
        prisma as never,
        {} as never,
        { record: jest.fn().mockResolvedValue(undefined) } as never,
        undefined,
        visibility as never
      );
      await service.submit(String(claim.id), String(claim.handledByUserId));
      return tx.approvalInstance.create.mock.calls[0][0].data.frozenNodes as Array<{
        name: string;
        roleKeys: string[];
        executionMode?: string;
      }>;
    };

    const gpNodes = await runSubmit(
      {
        id: "claim-gp-daily",
        claimType: "reimbursement",
        status: "draft",
        projectId: null,
        actualPurchaseBatchId: null,
        generalProcurementId: "gp-daily-1",
        spotProcurementId: null,
        applicantUserId: "emp-1",
        companyEntityId: null,
        requestedAmountCents: 25000n,
        handledByUserId: "emp-1",
        factWitnessUserId: null
      },
      {
        id: "gp-daily-1",
        requestProtocolVersion: 2,
        status: "approved_pending_procurement",
        applicantUserId: "other-applicant",
        projectId: null
      },
      null
    );
    expect(gpNodes.map((n) => [n.name, n.executionMode])).toEqual([
      ["综合部主管", "serial"],
      ["财务主管", "serial"],
      ["副总经理", "serial"],
      ["董事长/总经理", "serial"]
    ]);

    const spNodes = await runSubmit(
      {
        id: "claim-sp-1",
        claimType: "reimbursement",
        status: "draft",
        projectId: "project-1",
        actualPurchaseBatchId: null,
        generalProcurementId: null,
        spotProcurementId: "sp-1",
        applicantUserId: "emp-1",
        companyEntityId: null,
        requestedAmountCents: 18000n,
        handledByUserId: "emp-1",
        factWitnessUserId: null
      },
      null,
      { id: "sp-1", status: "approved_in_progress" }
    );
    expect(spNodes.map((n) => [n.name, n.executionMode])).toEqual([
      ["项目经理", "serial"],
      ["综合部主管", "serial"],
      ["财务主管", "serial"],
      ["董事长/总经理", "serial"]
    ]);
  });

  it("renders V2 general procurement category and purchase lines in formal approval PDF facts", async () => {
    const tx = {
      generalProcurement: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: "gp-v2-pdf",
          code: "ZHCG-20261209-001",
          requestProtocolVersion: 2,
          scope: "company_daily",
          projectId: null,
          companyNameSnapshot: null,
          applicantNameSnapshot: "张综合",
          category: "equipment",
          reason: "新入职工程师配电脑",
          estimatedAmount: new Prisma.Decimal("12000.00"),
          requestedAmountCents: null,
          lines: [
            {
              id: "l-1",
              name: "笔记本电脑",
              specification: "32G/1T",
              unit: "台",
              quantity: "2",
              estimatedAmount: "12000"
            }
          ]
        })
      }
    };
    const facts = await additionalApprovalFacts(tx as never, "general_procurement", "gp-v2-pdf", []);
    expect(facts?.summary).toEqual(
      expect.arrayContaining([
        { label: "费用类别", value: "设备" },
        { label: "采购范围", value: "公司日常" },
        { label: "采购清单第 1 项", value: "笔记本电脑（32G/1T） · 2台 · 预计 12000 元" }
      ])
    );
  });

  it("unlocks V1 archived 0.10 yuan general procurement for single/multiple 80.50+ yuan payments and aligns V2 permission matrix", async () => {
    const runV1Payment = async (opts: {
      status?: string;
      actorId: string;
      globalRoles?: string[];
      projectRoles?: string[];
      projectId?: string;
      category?: string;
      amountCents: bigint;
      requestKey?: string;
      paymentSubjectKind?: "pending" | "public_cash" | "company";
      companyEntityId?: string;
      existingClaim?: Record<string, unknown> | null;
    }) => {
      const globalRoles = opts.globalRoles ?? [];
      const projectRoles = opts.projectRoles ?? [];
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "gp-v1-zhcg" }]),
        generalProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "gp-v1-zhcg",
            code: "ZHCG-20261124-001",
            requestProtocolVersion: 1,
            status: opts.status ?? "archived",
            scope: "project",
            projectId: "project-1",
            companyEntityId: "company-old",
            category: "office_supplies",
            requestedAmountCents: 10n,
            applicantUserId: "applicant-1"
          })
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: opts.actorId,
            name: "经办人",
            isActive: true
          })
        },
        userPosition: {
          findMany: jest.fn().mockImplementation(({ where }: { where: { projectId?: unknown } }) => {
            if (where.projectId === null) {
              return Promise.resolve(globalRoles.map((_r, idx) => ({ positionId: `g-${idx}`, projectId: null })));
            }
            return Promise.resolve(projectRoles.map((_r, idx) => ({ positionId: `p-${idx}`, projectId: "project-1" })));
          })
        },
        position: {
          findMany: jest.fn().mockResolvedValue([
            ...globalRoles.map((r, idx) => ({ id: `g-${idx}`, key: r })),
            ...projectRoles.map((r, idx) => ({ id: `p-${idx}`, key: r }))
          ])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        auditLog: { findFirst: jest.fn().mockResolvedValue(null) },
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue(opts.existingClaim ?? null),
          aggregate: jest.fn()
        }
      };

      const result = await prepareProcurementPayment(
        tx as never,
        {} as never,
        opts.actorId,
        {
          generalProcurementId: "gp-v1-zhcg",
          generalProcurementRequestKey: opts.requestKey ?? "22222222-2222-4222-8222-222222222222",
          claimType: "incidental_expense",
          incidentalExpenseCategory: opts.category ?? "procurement_office_supplies",
          projectId: opts.projectId ?? "project-1",
          paymentSubjectKind: opts.paymentSubjectKind ?? "pending",
          companyEntityId: opts.companyEntityId,
          reason: "电热取暖器采购付款",
          requestedAmountCents: opts.amountCents.toString(),
          payeeName: "电器商城"
        } as never,
        opts.amountCents
      );
      return { result, tx };
    };

    // 0.10 yuan V1 archived procurement allows 80.50 yuan single payment & second 50.00 yuan payment without aggregate cap
    const first = await runV1Payment({
      actorId: "director-1",
      globalRoles: ["comprehensive_director"],
      amountCents: 8050n,
      paymentSubjectKind: "pending"
    });
    expect(first.result).toMatchObject({ existing: null });
    expect(first.tx.expenseClaim.aggregate).not.toHaveBeenCalled();

    const second = await runV1Payment({
      actorId: "staff-1",
      globalRoles: ["comprehensive_staff"],
      amountCents: 5000n,
      requestKey: "33333333-3333-4333-8333-333333333333",
      paymentSubjectKind: "public_cash"
    });
    expect(second.result).toMatchObject({ existing: null });

    // Project comprehensive_director, project comprehensive_staff, and original applicant are all allowed
    await expect(
      runV1Payment({
        actorId: "proj-dir-1",
        projectRoles: ["comprehensive_director"],
        amountCents: 8050n,
        paymentSubjectKind: "company",
        companyEntityId: "company-new"
      })
    ).resolves.toMatchObject({ result: { existing: null } });

    await expect(
      runV1Payment({
        actorId: "proj-staff-1",
        projectRoles: ["comprehensive_staff"],
        amountCents: 8050n
      })
    ).resolves.toMatchObject({ result: { existing: null } });

    await expect(
      runV1Payment({
        actorId: "applicant-1",
        globalRoles: ["employee"],
        amountCents: 8050n
      })
    ).resolves.toMatchObject({ result: { existing: null } });

    // Unrelated employee & general_manager are blocked with 403
    await expect(
      runV1Payment({
        actorId: "unrelated-1",
        globalRoles: ["employee"],
        amountCents: 8050n
      })
    ).rejects.toThrow(ForbiddenException);

    await expect(
      runV1Payment({
        actorId: "gm-1",
        globalRoles: ["general_manager"],
        amountCents: 8050n
      })
    ).rejects.toThrow(ForbiddenException);

    // Status guards: approved_pending_archive must archive first; closed blocks new payments
    await expect(
      runV1Payment({
        status: "approved_pending_archive",
        actorId: "director-1",
        globalRoles: ["comprehensive_director"],
        amountCents: 8050n
      })
    ).rejects.toThrow(ConflictException);

    await expect(
      runV1Payment({
        status: "closed",
        actorId: "director-1",
        globalRoles: ["comprehensive_director"],
        amountCents: 8050n
      })
    ).rejects.toThrow(ConflictException);

    // Project/category mismatch and idempotency fingerprint mismatch still protected
    await expect(
      runV1Payment({
        actorId: "director-1",
        globalRoles: ["comprehensive_director"],
        projectId: "other-project",
        amountCents: 8050n
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      runV1Payment({
        actorId: "director-1",
        globalRoles: ["comprehensive_director"],
        category: "procurement_equipment",
        amountCents: 8050n
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      runV1Payment({
        actorId: "director-1",
        globalRoles: ["comprehensive_director"],
        amountCents: 8050n,
        existingClaim: { id: "claim-old", generalProcurementFingerprint: "different-fp" }
      })
    ).rejects.toThrow(ConflictException);
  });

  it("closes V1 archived general procurement, blocks when payments are approval_pending, and supports idempotent repeat close", async () => {
    const buildV1CloseHarness = (opts: {
      status?: string;
      pendingClaims?: number;
      globalRoles?: string[];
      projectRoles?: string[];
      actorId: string;
    }) => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "gp-v1" }]),
        generalProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "gp-v1",
            code: "ZHCG-20261124-001",
            requestProtocolVersion: 1,
            status: opts.status ?? "archived",
            revision: 6,
            scope: "project",
            projectId: "project-1",
            applicantUserId: "applicant-1",
            closedAt: opts.status === "closed" ? new Date("2026-12-10T05:00:00.000Z") : null
          }),
          update: jest.fn().mockResolvedValue({
            id: "gp-v1",
            status: "closed",
            revision: 7,
            closedAt: new Date("2026-12-10T06:00:00.000Z")
          })
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: opts.actorId, name: "经办人", isActive: true })
        },
        expenseClaim: { count: jest.fn().mockResolvedValue(opts.pendingClaims ?? 0) }
      };
      const visibility = {
        effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
          globalRoleKeys: opts.globalRoles ?? [],
          projectRoleKeys: opts.projectRoles ?? []
        })
      };
      const prisma = { $transaction: jest.fn((fn: (c: typeof tx) => unknown) => fn(tx)) };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const requestService = new GeneralProcurementRequestService(
        prisma as never,
        visibility as never,
        {} as never,
        audit as never,
        {} as never,
        {} as never
      );
      const service = new GeneralProcurementService(
        prisma as never,
        visibility as never,
        {} as never,
        audit as never,
        {} as never,
        {} as never,
        requestService
      );
      return { service, tx, audit };
    };

    // Blocks when linked claims are approval_pending
    const blocked = buildV1CloseHarness({
      pendingClaims: 1,
      globalRoles: ["comprehensive_staff"],
      actorId: "staff-1"
    });
    await expect(blocked.service.close("gp-v1", "staff-1", { revision: 6 })).rejects.toThrow(ConflictException);

    // Blocks unarchived V1
    const unarchived = buildV1CloseHarness({
      status: "approved_pending_archive",
      globalRoles: ["comprehensive_director"],
      actorId: "dir-1"
    });
    await expect(unarchived.service.close("gp-v1", "dir-1", { revision: 6 })).rejects.toThrow(ConflictException);

    // Blocks unrelated role
    const forbidden = buildV1CloseHarness({
      globalRoles: ["finance_director"],
      actorId: "fin-1"
    });
    await expect(forbidden.service.close("gp-v1", "fin-1", { revision: 6 })).rejects.toThrow(ForbiddenException);

    // Project manager, original applicant, and comprehensive roles can close V1 archived -> closed
    const okPm = buildV1CloseHarness({
      projectRoles: ["project_manager"],
      actorId: "pm-1"
    });
    const closed = await okPm.service.close("gp-v1", "pm-1", { revision: 6, reason: "取暖器已购齐并报销完毕" });
    expect(closed).toMatchObject({ id: "gp-v1", status: "closed", revision: 7 });
    expect(okPm.audit.record).toHaveBeenCalledWith(
      okPm.tx,
      expect.objectContaining({ action: "general_procurement.close", businessId: "gp-v1" })
    );

    // Idempotent repeat close returns closed without re-updating
    const repeat = buildV1CloseHarness({
      status: "closed",
      actorId: "applicant-1",
      globalRoles: ["employee"]
    });
    const repeatResult = await repeat.service.close("gp-v1", "applicant-1", { revision: 6 });
    expect(repeatResult).toMatchObject({ id: "gp-v1", status: "closed", revision: 6 });
    expect(repeat.tx.generalProcurement.update).not.toHaveBeenCalled();
  });

  it("keeps V1 archived and closed procurements readable for finance, comprehensive, project_manager, executives, and applicant while hiding from unrelated employees", () => {
    for (const status of ["archived", "closed"] as const) {
      for (const role of [
        "chairman",
        "general_manager",
        "deputy_general_manager",
        "comprehensive_director",
        "comprehensive_staff",
        "finance_director",
        "finance_accountant",
        "finance_staff"
      ] as const) {
        expect(
          canReadGeneralProcurement(
            { applicantUserId: "applicant-1", status },
            { id: "viewer-1", globalRoleKeys: [role], projectRoleKeys: [] }
          )
        ).toBe(true);
      }
      for (const role of [
        "project_manager",
        "comprehensive_director",
        "comprehensive_staff",
        "finance_director",
        "finance_accountant",
        "finance_staff"
      ] as const) {
        expect(
          canReadGeneralProcurement(
            { applicantUserId: "applicant-1", status },
            { id: "viewer-2", globalRoleKeys: [], projectRoleKeys: [role] }
          )
        ).toBe(true);
      }
      expect(
        canReadGeneralProcurement(
          { applicantUserId: "applicant-1", status },
          { id: "applicant-1", globalRoleKeys: ["employee"], projectRoleKeys: [] }
        )
      ).toBe(true);
      expect(
        canReadGeneralProcurement(
          { applicantUserId: "applicant-1", status },
          { id: "stranger-1", globalRoleKeys: ["employee"], projectRoleKeys: [] }
        )
      ).toBe(false);
    }
  });

  it("forbids cancelling employee reimbursement drafts on V1 general procurement and hides canCancel for reimbursement rows", async () => {
    const baseRow = {
      id: "gp-v1-cancel",
      code: "ZHCG-20261124-001",
      requestProtocolVersion: 1,
      scope: "project",
      projectId: "project-1",
      companyEntityId: "company-1",
      companyNameSnapshot: "测试公司",
      applicantUserId: "emp-1",
      applicantNameSnapshot: "张员工",
      category: "construction_tools",
      reason: "旧单测试",
      requestedAmountCents: 10n,
      estimatedAmount: null,
      lines: [],
      status: "archived",
      revision: 6,
      approvalInstanceId: null,
      submissions: [],
      archiveFileId: null,
      archiveNote: "已归档",
      archivedAt: new Date("2026-10-01T00:00:00.000Z"),
      archivedByUserId: "dir-1",
      closedAt: null,
      closedByUserId: null,
      createdAt: new Date("2026-09-30T00:00:00.000Z"),
      updatedAt: new Date("2026-10-01T00:00:00.000Z")
    };
    const reimbursementClaim = {
      id: "claim-reimb-1",
      code: "BX-2026-0001",
      claimType: "reimbursement",
      status: "draft",
      generalProcurementId: "gp-v1-cancel",
      handledByUserId: "emp-1",
      applicantUserId: "emp-1",
      applicantNameSnapshot: "张员工",
      requestedAmountCents: 3250n,
      fundedAmountCents: 0n,
      createdAt: new Date("2026-10-02T00:00:00.000Z")
    };
    const directPaymentClaim = {
      id: "claim-pay-1",
      code: "BX-2026-0002",
      claimType: "incidental_expense",
      status: "draft",
      generalProcurementId: "gp-v1-cancel",
      handledByUserId: "emp-1",
      applicantUserId: "emp-1",
      applicantNameSnapshot: "张员工",
      requestedAmountCents: 8050n,
      fundedAmountCents: 0n,
      createdAt: new Date("2026-10-02T01:00:00.000Z")
    };

    const detailPrisma: Record<string, unknown> = {
      generalProcurement: { findUnique: jest.fn().mockResolvedValue(baseRow) },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "测试项目" }) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([reimbursementClaim, directPaymentClaim]) },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "dir-1", name: "综合主管", isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "emp-1", name: "张员工" }, { id: "dir-1", name: "综合主管" }])
      },
      storedFile: { findUnique: jest.fn().mockResolvedValue(null) }
    };
    detailPrisma.$transaction = jest.fn((fn: (client: typeof detailPrisma) => unknown) => fn(detailPrisma));
    const visibility = {
      effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
        globalRoleKeys: ["comprehensive_director"],
        projectRoleKeys: []
      })
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new GeneralProcurementService(
      detailPrisma as never,
      visibility as never,
      {} as never,
      audit as never,
      {} as never,
      {} as never,
      {} as never
    );

    // 严格草稿隔离：综合部主管看不到他人（emp-1）未提交的关联草稿
    const directorDetail = await service.detail("gp-v1-cancel", "dir-1");
    expect(directorDetail.payments).toEqual([]);
    expect(directorDetail.canCancelPayment).toBe(false);

    // 草稿经办人本人（emp-1）可见自己的关联草稿，且仅直付草稿允许撤销、报销草稿不允许
    (detailPrisma.user as { findUnique: jest.Mock }).findUnique.mockResolvedValue({
      id: "emp-1",
      name: "张员工",
      isActive: true
    });
    visibility.effectiveRoleScopesInTransaction.mockResolvedValue({
      globalRoleKeys: ["comprehensive_staff"],
      projectRoleKeys: []
    });
    const detail = await service.detail("gp-v1-cancel", "emp-1");
    expect(detail.payments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "claim-reimb-1", claimType: "reimbursement", canCancel: false }),
        expect.objectContaining({ id: "claim-pay-1", claimType: "incidental_expense", canCancel: true })
      ])
    );
    expect(detail.canCancelPayment).toBe(true);

    // When only reimbursement draft exists, canCancelPayment is false
    (detailPrisma.expenseClaim as { findMany: jest.Mock }).findMany.mockResolvedValueOnce([reimbursementClaim]);
    const detailReimbOnly = await service.detail("gp-v1-cancel", "emp-1");
    expect(detailReimbOnly.canCancelPayment).toBe(false);

    // Direct call to cancelPayment on a reimbursement draft is rejected with ConflictException
    visibility.effectiveRoleScopesInTransaction.mockResolvedValue({
      globalRoleKeys: ["comprehensive_director"],
      projectRoleKeys: []
    });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "locked" }]),
      generalProcurement: { findUnique: jest.fn().mockResolvedValue(baseRow) },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "dir-1", name: "综合主管", isActive: true }) },
      expenseClaim: {
        findUnique: jest.fn().mockResolvedValue(reimbursementClaim),
        update: jest.fn()
      }
    };
    (detailPrisma.$transaction as jest.Mock).mockImplementation((fn: (client: typeof tx) => unknown) => fn(tx));
    await expect(
      service.cancelPayment("gp-v1-cancel", "claim-reimb-1", "dir-1", "误点撤销")
    ).rejects.toThrow(new ConflictException("员工垫付报销草稿请由垫付人本人在报销单详情页删除"));
    expect(tx.expenseClaim.update).not.toHaveBeenCalled();
  });

  it("ledger list honors updatedAt:asc/desc and createdAt:asc/desc sorting", async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const listPrisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1", projectId: null }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "comprehensive_director" }]) },
      generalProcurement: {
        findMany,
        count: jest.fn().mockResolvedValue(0)
      }
    };
    const service = new GeneralProcurementService(
      listPrisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );

    await service.list("dir-1", { page: 1, pageSize: 20, sort: "updatedAt:asc" } as never);
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        orderBy: [{ updatedAt: "asc" }, { id: "desc" }]
      })
    );

    await service.list("dir-1", { page: 1, pageSize: 20, sort: "updatedAt:desc" } as never);
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }]
      })
    );

    await service.list("dir-1", { page: 1, pageSize: 20, sort: "createdAt:asc" } as never);
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: "asc" }, { id: "desc" }]
      })
    );

    await service.list("dir-1", { page: 1, pageSize: 20, sort: "createdAt:desc" } as never);
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      })
    );
  });

  it("allows V2 general procurement withdrawal without reason before first approval, blocks after approval, and allows again on resubmitted round", async () => {
    const freshNodes = [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
      { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
    ];
    const buildV2WithdrawService = (roundOverrides: {
      id?: string;
      currentNodeIndex?: number;
      frozenNodes?: unknown;
      approveLog?: { id: string; action: string } | null;
    } = {}) => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "gp-v2-w" }]),
        generalProcurement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "gp-v2-w",
            code: "ZHCG-20261223-001",
            requestProtocolVersion: 2,
            status: "approval_pending",
            revision: 2,
            scope: "project",
            projectId: "project-1",
            applicantUserId: "applicant-1",
            approvalInstanceId: roundOverrides.id ?? "round-v2-1"
          }),
          update: jest.fn().mockResolvedValue({
            id: "gp-v2-w",
            status: "returned",
            revision: 3
          })
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "applicant-1", name: "申请人", isActive: true })
        },
        approvalInstance: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: roundOverrides.id ?? "round-v2-1",
            status: "in_progress",
            currentNodeIndex: roundOverrides.currentNodeIndex ?? 0,
            frozenNodes: roundOverrides.frozenNodes ?? freshNodes,
            applicantUserId: "applicant-1"
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalActionLog: {
          findFirst: jest.fn().mockResolvedValue(roundOverrides.approveLog ?? null),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          create: jest.fn().mockResolvedValue({})
        }
      };
      const visibility = {
        effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({
          globalRoleKeys: [],
          projectRoleKeys: ["comprehensive_staff"]
        })
      };
      const prisma = { $transaction: jest.fn((fn: (c: typeof tx) => unknown) => fn(tx)) };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const requestService = new GeneralProcurementRequestService(
        prisma as never,
        visibility as never,
        {} as never,
        audit as never,
        {} as never,
        {} as never
      );
      return { requestService, tx, audit };
    };

    // After first node approved -> blocked
    const approved = buildV2WithdrawService({
      currentNodeIndex: 1,
      frozenNodes: [
        { ...freshNodes[0], approvedRoleKeys: ["project_manager"] },
        freshNodes[1]
      ],
      approveLog: { id: "log-1", action: "approve" }
    });
    await expect(
      approved.requestService.withdraw("gp-v2-w", "applicant-1", { revision: 2 })
    ).rejects.toThrow("已有审批人同意，当前不可自行撤回，请联系后续审批人退回");
    expect(approved.tx.approvalInstance.update).not.toHaveBeenCalled();

    // Fresh round (or fresh resubmitted round-v2-2) with omitted reason -> succeeds
    const fresh = buildV2WithdrawService({ id: "round-v2-2" });
    await expect(
      fresh.requestService.withdraw("gp-v2-w", "applicant-1", { revision: 2 })
    ).resolves.toMatchObject({ id: "gp-v2-w", status: "returned", revision: 3 });
    expect(fresh.tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        approvalInstanceId: "round-v2-2",
        action: "withdraw",
        comment: "申请人主动撤回"
      })
    });
  });
});
