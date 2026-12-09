import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { additionalApprovalFacts } from "../approval/approval-business-facts";
import { ExpenseClaimService } from "../expense-claim/expense-claim.service";
import { prepareProcurementPayment } from "./general-procurement-payment";
import { generalRequestCanRead } from "./general-procurement-request-access";
import { GeneralProcurementRequestService } from "./general-procurement-request.service";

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
      ["综合部主管", "parallel"],
      ["财务主管", "parallel"],
      ["副总经理", "parallel"],
      ["董事长/总经理", "parallel"]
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
      ["综合部主管", "parallel"],
      ["项目经理", "parallel"],
      ["财务主管", "parallel"],
      ["董事长/总经理", "parallel"]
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
});
