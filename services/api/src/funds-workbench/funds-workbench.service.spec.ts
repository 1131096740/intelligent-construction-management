import { BadRequestException, PayloadTooLargeException } from "@nestjs/common";
import { FundsWorkbenchService } from "./funds-workbench.service";

describe("FundsWorkbenchService", () => {
  const me = { getFundsPendingBusinessIdsInTransaction: jest.fn() };
  const operatingProjection = { readFundsCompatibilitySnapshot: jest.fn() };
  const prisma = {
    $queryRaw: jest.fn(),
    userPosition: { findMany: jest.fn() },
    position: { findMany: jest.fn() },
    projectMember: { findMany: jest.fn() },
    project: { findMany: jest.fn() },
    paymentRequest: { findMany: jest.fn() },
    spotProcurementPayment: { findMany: jest.fn() },
    spotProcurementDiscrepancy: { findMany: jest.fn() },
    spotProcurementPaymentExecution: { findMany: jest.fn() },
    spotProcurementPaymentExecutionVoucher: { findMany: jest.fn() },
    fileObject: { findMany: jest.fn() },
    expenseClaim: { findMany: jest.fn() }
  };
  const service = new FundsWorkbenchService(
    me as never,
    operatingProjection as never
  );

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$queryRaw.mockResolvedValue([]);
    prisma.userPosition.findMany.mockImplementation(async ({ where }: { where: { projectId: unknown } }) =>
      where.projectId === null ? [{ positionId: "pos-global-finance" }] : []
    );
    prisma.position.findMany.mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]);
    prisma.projectMember.findMany.mockResolvedValue([]);
    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: [],
      spotPaymentIds: []
    });
    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [
          { sourceReferenceId: "spot-1", confirmedProjectOutflowCents: "1000" },
          { sourceReferenceId: "loan-1", confirmedProjectOutflowCents: "3000" },
          { sourceReferenceId: "spot-paid", confirmedProjectOutflowCents: "5000" }
        ],
        additional: await readAdditional(prisma, ["project-1"], {
          readAt: new Date("2026-09-12T00:00:00.000Z")
        })
      })
    );
  });

  it("projects only visible contract and spot payments while retaining non-project expense funds", async () => {
    prisma.project.findMany.mockResolvedValue([{ id: "project-1", code: "JG-001", name: "科技园" }]);
    prisma.paymentRequest.findMany.mockResolvedValue([
        { id: "payment-1", code: "FK-001", projectId: "project-1", settlementId: "settlement-1", sourceType: "settlement", status: "approved_pending_payment", requestedAmountCents: 10000n, paidAmountCents: 0n, updatedAt: new Date("2026-07-23T10:00:00.000Z") }
      ]);
    prisma.spotProcurementPayment.findMany.mockResolvedValue([
        { id: "spot-1", code: "LS-001", projectId: "project-1", procurementId: "procurement-1", procurementVersionId: "version-1", status: "partially_paid", createdAt: new Date("2026-07-23T09:00:00.000Z"), companyPaymentAmountCents: 5000n, paidAmountCents: 1000n, paymentNote: "水泥", payeeNameSnapshot: "供应商", payerCompanyNameSnapshot: "建工", updatedAt: new Date("2026-07-23T11:00:00.000Z") }
      ]);
    prisma.expenseClaim.findMany.mockResolvedValue([
        { id: "expense-1", code: "BX-001", claimType: "reimbursement", status: "approved_pending_payment", projectId: null, reason: "差旅", companyEntityNameSnapshot: "建工", paymentSubjectNameSnapshot: "集团资金公司", payeeNameSnapshot: "张三", requestedAmountCents: 12000n, companyPayableAmountCents: 8000n, fundedAmountCents: 0n, updatedAt: new Date("2026-07-23T12:00:00.000Z") },
        { id: "loan-1", code: "JK-001", claimType: "loan", status: "disbursed", projectId: "project-1", reason: "现场周转", companyEntityNameSnapshot: "建工", paymentSubjectNameSnapshot: null, payeeNameSnapshot: "李四", requestedAmountCents: 3000n, companyPayableAmountCents: 0n, fundedAmountCents: 3000n, updatedAt: new Date("2026-07-23T13:00:00.000Z") },
        { id: "draft-1", code: "BX-DRAFT", claimType: "reimbursement", status: "draft", projectId: "project-1", reason: "草稿", companyEntityNameSnapshot: "建工", paymentSubjectNameSnapshot: null, payeeNameSnapshot: null, requestedAmountCents: 100n, companyPayableAmountCents: 100n, fundedAmountCents: 0n, updatedAt: new Date("2026-07-23T14:00:00.000Z") }
      ]);
    prisma.spotProcurementDiscrepancy.findMany.mockResolvedValue([]);
    prisma.spotProcurementPaymentExecution.findMany.mockResolvedValue([]);

    const result = await service.list("finance-1", { view: "all" });

    expect(operatingProjection.readFundsCompatibilitySnapshot).toHaveBeenCalledWith(
      "finance-1",
      {},
      expect.any(Function)
    );
    expect(result.items).toEqual([
      expect.objectContaining({ code: "JK-001", source: "loan_disbursement", statusLabel: "已完成", remainingAmountCents: "0", project: { id: "project-1", code: "JG-001", name: "科技园" } }),
      expect.objectContaining({ code: "BX-001", source: "expense_reimbursement", requestedAmountCents: "8000", payeeName: "张三", payerName: "集团资金公司", project: null }),
      expect.objectContaining({ code: "FK-001", source: "contract_payment", sourceDocument: "合同结算付款" }),
      expect.objectContaining({ code: "LS-001", source: "spot_procurement_payment", statusLabel: "部分支付", remainingAmountCents: "4000" })
    ]);
    expect(result.items.map((item) => item.code)).not.toContain("BX-DRAFT");
    expect(result.viewCounts).toMatchObject({ all: 4, pending_funds: 3, completed: 1 });
    expect(prisma.paymentRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ projectId: { in: ["project-1"] } })
    }));
    expect(prisma.expenseClaim.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ OR: [{ projectId: { in: ["project-1"] } }, { projectId: null }] })
    }));
  });

  it("filters pending funds by source and rejects unknown query values", async () => {
    prisma.expenseClaim.findMany.mockResolvedValue([
        { id: "expense-1", code: "BX-001", claimType: "reimbursement", status: "approved_pending_payment", projectId: null, reason: "差旅", companyEntityNameSnapshot: "建工", paymentSubjectNameSnapshot: null, payeeNameSnapshot: "张三", requestedAmountCents: 12000n, companyPayableAmountCents: 8000n, fundedAmountCents: 0n, updatedAt: new Date("2026-07-23T12:00:00.000Z") },
        { id: "loan-1", code: "JK-001", claimType: "loan", status: "disbursed", projectId: null, reason: "现场周转", companyEntityNameSnapshot: "建工", paymentSubjectNameSnapshot: null, payeeNameSnapshot: "李四", requestedAmountCents: 3000n, companyPayableAmountCents: 0n, fundedAmountCents: 3000n, updatedAt: new Date("2026-07-23T13:00:00.000Z") }
      ]);

    await expect(service.list("finance-1", { view: "pending_funds", source: "expense_reimbursement" })).resolves.toMatchObject({
      items: [expect.objectContaining({ code: "BX-001" })]
    });
    await expect(service.list("finance-1", { view: "unknown" })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.list("finance-1", { source: "unknown" })).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    ["paid", "已付款", "reimbursement"],
    ["settled", "已结清", "reimbursement"],
    ["disbursed", "已放款", "loan"],
    ["offset_completed", "借款冲销完成", "loan"]
  ])("retains non-project funds and Chinese %s labels when project money is incomplete", async (status, statusLabel, claimType) => {
    for (const model of [prisma.project, prisma.paymentRequest, prisma.spotProcurementPayment,
      prisma.spotProcurementDiscrepancy, prisma.spotProcurementPaymentExecution,
      prisma.spotProcurementPaymentExecutionVoucher, prisma.fileObject]) {
      model.findMany.mockResolvedValue([]);
    }
    prisma.project.findMany.mockResolvedValue([{ id: "project-1", code: "JG-001", name: "科技园" }]);
    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actor, _input, readAdditional) => ({
        integrity: { moneyComplete: false }, sourceReferenceTotals: [],
        additional: await readAdditional(prisma, ["project-1"], {
          readAt: new Date("2026-09-12T00:00:00.000Z"), moneyComplete: false
        })
      })
    );
    const claim = { claimType: "reimbursement", status: "paid", projectId: null,
      reason: "差旅", companyEntityNameSnapshot: "建工", paymentSubjectNameSnapshot: null,
      payeeNameSnapshot: "张三", requestedAmountCents: 8000n, companyPayableAmountCents: 8000n,
      fundedAmountCents: 8000n, updatedAt: new Date("2026-07-23T12:00:00.000Z") };
    prisma.expenseClaim.findMany.mockResolvedValue([
      { ...claim, id: "expense-done", code: "BX-DONE" },
      { ...claim, id: "loan-done", code: "JK-DONE", claimType: "loan", status: "disbursed" },
      { ...claim, id: "expense-part", code: "BX-PART", status: "partially_paid", fundedAmountCents: 3000n },
      { ...claim, id: "project-done", code: "BX-PROJECT", projectId: "project-1", status, claimType }
    ]);
    const result = await service.list("finance-1", { view: "all" });
    expect(result.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "expense-done", paidAmountCents: "8000", remainingAmountCents: "0", statusLabel: "已完成", project: null }),
      expect.objectContaining({ id: "loan-done", paidAmountCents: "8000", remainingAmountCents: "0", statusLabel: "已完成" }),
      expect.objectContaining({ id: "expense-part", paidAmountCents: "3000", remainingAmountCents: "5000", statusLabel: "部分支付" }),
      expect.objectContaining({ id: "project-done", status, statusLabel, paidAmountCents: null, remainingAmountCents: null, project: { id: "project-1", code: "JG-001", name: "科技园" } })
    ]));
    expect(result.viewCounts).toMatchObject({ all: 4, completed: 2, partial_payment: 1 });
    const countSql = prisma.$queryRaw.mock.calls.map(([query]) =>
      (query as { strings: readonly string[] }).strings.join(" ")
    ).find((sql) => sql.includes("normalized AS"));
    expect(countSql).toContain('CASE WHEN claim."projectId" IS NULL AND claim."claimType" IN (\'reimbursement\', \'incidental_expense\', \'loan\')');
    expect(countSql).toContain('COALESCE(exp_ref."refundedCents", 0)');
    expect(countSql).not.toContain("jsonb_to_recordset");
    expect(countSql).toContain("WHERE FALSE");
    const completed = await service.list("finance-1", { view: "completed" });
    expect(completed.items.map((item) => item.id).sort()).toEqual(["expense-done", "loan-done"]);
  });

  it("uses source-filtered database counts independently from the selected view", async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{
      all: 9n,
      pending_action: 1n,
      in_progress: 2n,
      pending_funds: 3n,
      partial_payment: 1n,
      pending_refund: 1n,
      pending_evidence: 1n,
      completed: 2n,
      contract_payment: 9n,
      spot_procurement_payment: 8n,
      expense_reimbursement: 7n,
      incidental_expense: 6n,
      loan_disbursement: 5n
    }]);
    prisma.paymentRequest.findMany.mockResolvedValue([{
      id: "payment-1",
      code: "FK-001",
      projectId: "project-1",
      settlementId: null,
      sourceType: "settlement",
      status: "approval_pending",
      requestedAmountCents: 5000n,
      updatedAt: new Date("2026-09-12T01:00:00.000Z")
    }]);
    prisma.project.findMany.mockResolvedValue([]);

    await expect(service.list("finance-1", {
      view: "in_progress",
      source: "contract_payment"
    })).resolves.toMatchObject({
      viewCounts: {
        all: 9,
        pending_action: 1,
        in_progress: 2,
        pending_funds: 3,
        partial_payment: 1,
        pending_refund: 1,
        pending_evidence: 1,
        completed: 2
      },
      sourceCounts: {
        contract_payment: 9,
        spot_procurement_payment: 8,
        expense_reimbursement: 7,
        incidental_expense: 6,
        loan_disbursement: 5
      }
    });
  });

  it("fails closed when database-wide formal source counts exceed the shared budget", async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{
      all: 10_001n,
      pending_action: 0n,
      in_progress: 0n,
      pending_funds: 0n,
      partial_payment: 0n,
      pending_refund: 0n,
      pending_evidence: 0n,
      completed: 0n,
      contract_payment: 10_001n,
      spot_procurement_payment: 0n,
      expense_reimbursement: 0n,
      incidental_expense: 0n,
      loan_disbursement: 0n
    }]);

    await expect(service.list("finance-1", {
      view: "all",
      source: "spot_procurement_payment"
    })).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(prisma.paymentRequest.findMany).not.toHaveBeenCalled();
    expect(prisma.expenseClaim.findMany).not.toHaveBeenCalled();
  });

  it("lists project-scoped incidental expense actual payments as a separate funds source", async () => {
    prisma.project.findMany.mockResolvedValue([{ id: "project-1", code: "JG-001", name: "科技园" }]);
    prisma.expenseClaim.findMany.mockResolvedValue([
        {
          id: "incidental-1",
          code: "LXFY-001",
          claimType: "incidental_expense",
          status: "approved_pending_payment",
          projectId: "project-1",
          reason: "临时机械台班",
          companyEntityNameSnapshot: "建工",
          paymentSubjectNameSnapshot: "项目公司",
          payeeNameSnapshot: "机械服务商",
          requestedAmountCents: 12000n,
          companyPayableAmountCents: 12000n,
          fundedAmountCents: 0n,
          updatedAt: new Date("2026-08-15T01:00:00.000Z")
        }
      ]);

    await expect(
      service.list("finance-1", {
        view: "pending_funds",
        source: "incidental_expense"
      })
    ).resolves.toMatchObject({
      items: [
        expect.objectContaining({
          code: "LXFY-001",
          source: "incidental_expense",
          sourceDocument: "零星费用实际付款",
          project: { id: "project-1", code: "JG-001", name: "科技园" },
          remainingAmountCents: "12000"
        })
      ],
      sourceCounts: { incidental_expense: 1 }
    });
  });

  it("projects partial payment from source facts without treating it as completed", async () => {
    prisma.paymentRequest.findMany.mockResolvedValue([]);
    prisma.spotProcurementPayment.findMany.mockResolvedValue([
        { id: "spot-1", code: "LS-001", projectId: "project-1", procurementId: "procurement-1", procurementVersionId: "version-1", status: "partially_paid", createdAt: new Date("2026-07-23T09:00:00.000Z"), companyPaymentAmountCents: 5000n, paidAmountCents: 1000n, paymentNote: "水泥", payeeNameSnapshot: "供应商", payerCompanyNameSnapshot: "建工", updatedAt: new Date("2026-07-23T11:00:00.000Z") }
      ]);
    prisma.expenseClaim.findMany.mockResolvedValue([]);
    prisma.project.findMany.mockResolvedValue([]);
    prisma.spotProcurementDiscrepancy.findMany.mockResolvedValue([]);
    prisma.spotProcurementPaymentExecution.findMany.mockResolvedValue([]);

    await expect(service.list("finance-1", { view: "partial_payment" })).resolves.toMatchObject({
      items: [expect.objectContaining({ code: "LS-001", statusLabel: "部分支付", remainingAmountCents: "4000" })],
      viewCounts: expect.objectContaining({ partial_payment: 1, completed: 0 })
    });
  });

  it("projects only the refund owner into pending refund and excludes it from completed", async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ id: "spot-paid" }]);
    prisma.spotProcurementPayment.findMany.mockResolvedValue([
        { id: "spot-paid", code: "LS-PAID", projectId: "project-1", procurementId: "procurement-1", procurementVersionId: "version-1", status: "paid", createdAt: new Date("2026-07-23T09:00:00.000Z"), companyPaymentAmountCents: 5000n, paidAmountCents: 5000n, paymentNote: "水泥", payeeNameSnapshot: "供应商", payerCompanyNameSnapshot: "建工", updatedAt: new Date("2026-07-23T11:00:00.000Z") },
        { id: "spot-voided", code: "LS-VOID", projectId: "project-1", procurementId: "procurement-1", procurementVersionId: "version-1", status: "voided", createdAt: new Date("2026-07-23T10:00:00.000Z"), companyPaymentAmountCents: 5000n, paidAmountCents: 0n, paymentNote: "水泥", payeeNameSnapshot: "供应商", payerCompanyNameSnapshot: "建工", updatedAt: new Date("2026-07-23T12:00:00.000Z") }
      ]);
    prisma.project.findMany.mockResolvedValue([]);
    prisma.spotProcurementDiscrepancy.findMany.mockResolvedValue([
      { procurementId: "procurement-1", procurementVersionId: "version-1" }
    ]);
    prisma.spotProcurementPaymentExecution.findMany.mockResolvedValue([]);

    await expect(service.list("finance-1", { view: "pending_refund" })).resolves.toMatchObject({
      items: [expect.objectContaining({ id: "spot-paid", statusLabel: "待退款处理" })],
      viewCounts: expect.objectContaining({ pending_refund: 1, completed: 0 })
    });
    expect(prisma.spotProcurementPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: ["spot-paid"] } }) })
    );
    expect(prisma.spotProcurementDiscrepancy.findMany).not.toHaveBeenCalled();
  });

  it("projects actual spot payments with no active voucher into pending evidence", async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "spot-paid" }]);
    prisma.paymentRequest.findMany.mockResolvedValue([]);
    prisma.spotProcurementPayment.findMany.mockResolvedValue([
        { id: "spot-paid", code: "LS-PAID", projectId: "project-1", procurementId: "procurement-1", procurementVersionId: "version-1", status: "paid", createdAt: new Date("2026-07-23T09:00:00.000Z"), companyPaymentAmountCents: 5000n, paidAmountCents: 5000n, paymentNote: "水泥", payeeNameSnapshot: "供应商", payerCompanyNameSnapshot: "建工", updatedAt: new Date("2026-07-23T11:00:00.000Z") }
      ]);
    prisma.project.findMany.mockResolvedValue([]);
    prisma.spotProcurementDiscrepancy.findMany.mockResolvedValue([]);
    prisma.spotProcurementPaymentExecution.findMany.mockResolvedValue([
      { id: "execution-1", paymentId: "spot-paid", voucherFileId: null }
    ]);
    prisma.spotProcurementPaymentExecutionVoucher.findMany.mockResolvedValue([]);

    await expect(service.list("finance-1", { view: "pending_evidence" })).resolves.toMatchObject({
      items: [expect.objectContaining({ id: "spot-paid", statusLabel: "待补凭证" })],
      viewCounts: expect.objectContaining({ pending_evidence: 1, completed: 0 })
    });
    expect(prisma.spotProcurementPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: ["spot-paid"] } }) })
    );
    expect(prisma.spotProcurementPaymentExecution.findMany).not.toHaveBeenCalled();
  });

  it("uses the canonical work-item projection for my pending contract and spot actions", async () => {
    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: ["payment-1"],
      spotPaymentIds: ["spot-1"]
    });
    prisma.paymentRequest.findMany.mockResolvedValue([
        { id: "payment-1", code: "FK-001", projectId: "project-1", settlementId: null, sourceType: "settlement", status: "approval_pending", requestedAmountCents: 5000n, paidAmountCents: 0n, updatedAt: new Date("2026-07-23T10:00:00.000Z") }
      ]);
    prisma.spotProcurementPayment.findMany.mockResolvedValue([
        { id: "spot-1", code: "LS-001", projectId: "project-1", procurementId: "procurement-1", procurementVersionId: "version-1", status: "approved_pending_payment", createdAt: new Date("2026-07-23T09:00:00.000Z"), companyPaymentAmountCents: 5000n, paidAmountCents: 0n, paymentNote: "水泥", payeeNameSnapshot: "供应商", payerCompanyNameSnapshot: "建工", updatedAt: new Date("2026-07-23T11:00:00.000Z") }
      ]);
    prisma.project.findMany.mockResolvedValue([]);
    prisma.spotProcurementDiscrepancy.findMany.mockResolvedValue([]);
    prisma.spotProcurementPaymentExecution.findMany.mockResolvedValue([]);

    await expect(service.list("finance-1", { view: "pending_action" })).resolves.toMatchObject({
      items: [
        expect.objectContaining({ id: "payment-1", pendingMyAction: true }),
        expect.objectContaining({ id: "spot-1", pendingMyAction: true })
      ],
      viewCounts: expect.objectContaining({ pending_action: 2 })
    });
    expect(me.getFundsPendingBusinessIdsInTransaction).toHaveBeenCalledWith(
      prisma,
      "finance-1",
      ["project-1"],
      new Date("2026-09-12T00:00:00.000Z"),
      expect.objectContaining({
        remaining: expect.any(Function),
        consume: expect.any(Function)
      })
    );
  });

  it("chunks every visible-project query without treating the batch size as a business cap", async () => {
    const visibleProjectIds = Array.from({ length: 1_001 }, (_, index) => `project-${index}`);
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const localProjection = {
      readFundsCompatibilitySnapshot: jest.fn(async (_actor, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, visibleProjectIds, {
          readAt: new Date("2026-09-12T00:00:00.000Z")
        })
      }))
    };
    const localService = new FundsWorkbenchService(
      { getFundsPendingBusinessIdsInTransaction: jest.fn().mockResolvedValue({ contractPaymentIds: [], spotPaymentIds: [] }) } as never,
      localProjection as never
    );

    await expect(localService.list("finance-1", {})).resolves.toMatchObject({ items: [] });
    for (const reader of [tx.paymentRequest.findMany, tx.spotProcurementPayment.findMany]) {
      expect(reader).toHaveBeenCalledTimes(3);
      for (const [query] of reader.mock.calls) {
        const ids = query.where.id?.in ?? query.where.projectId?.in;
        expect(ids.length).toBeLessThanOrEqual(500);
      }
    }
    expect(tx.project.findMany).not.toHaveBeenCalled();
    expect(tx.expenseClaim.findMany).toHaveBeenCalledTimes(3);
    expect(tx.expenseClaim.findMany.mock.calls[0]?.[0].where.OR)
      .toContainEqual({ projectId: null });
    expect(tx.expenseClaim.findMany.mock.calls[1]?.[0].where.OR)
      .not.toContainEqual({ projectId: null });
  });

  it("does not charge an excluded funds source against the selected source budget", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn() },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue(Array.from(
          { length: 10_001 },
          (_, index) => ({ id: `unrelated-payment-${index}` })
        ))
      },
      spotProcurementPayment: { findMany: jest.fn() },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([{
        id: "loan-1",
        code: "JK-001",
        claimType: "loan",
        status: "approved_pending_disbursement",
        projectId: null,
        reason: "现场周转",
        companyEntityNameSnapshot: "建工",
        paymentSubjectNameSnapshot: null,
        payeeNameSnapshot: "李四",
        requestedAmountCents: 3000n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 0n,
        updatedAt: new Date("2026-09-12T01:00:00.000Z")
      }]) },
      spotProcurementDiscrepancy: { findMany: jest.fn() },
      spotProcurementPaymentExecution: { findMany: jest.fn() },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn() },
      fileObject: { findMany: jest.fn() }
    };
    const localProjection = {
      readFundsCompatibilitySnapshot: jest.fn(async (_actor, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: new Date("2026-09-12T00:00:00.000Z")
        })
      }))
    };
    const localService = new FundsWorkbenchService(
      { getFundsPendingBusinessIdsInTransaction: jest.fn().mockResolvedValue({ contractPaymentIds: [], spotPaymentIds: [] }) } as never,
      localProjection as never
    );

    await expect(localService.list("finance-1", { source: "loan_disbursement" }))
      .resolves.toMatchObject({
        items: [expect.objectContaining({ id: "loan-1", source: "loan_disbursement" })]
      });
    expect(tx.paymentRequest.findMany).not.toHaveBeenCalled();
    expect(tx.spotProcurementPayment.findMany).not.toHaveBeenCalled();
    expect(tx.expenseClaim.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ claimType: { in: ["loan"] } })
    }));
  });

  it("pushes a recoverable view status predicate before the row budget", async () => {
    const payment = {
      id: "payment-paid",
      code: "FK-PAID",
      projectId: "project-1",
      settlementId: "settlement-1",
      sourceType: "settlement",
      status: "paid",
      requestedAmountCents: 5000n,
      updatedAt: new Date("2026-09-12T01:00:00.000Z")
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JG-001", name: "科技园" }]) },
      paymentRequest: {
        findMany: jest.fn().mockImplementation(async ({ where }) =>
          where.status?.in || Array.isArray(where.OR) ? [payment] : Array.from(
            { length: 10_001 },
            (_, index) => ({ id: `unfiltered-payment-${index}` })
          ))
      },
      spotProcurementPayment: { findMany: jest.fn() },
      expenseClaim: { findMany: jest.fn() },
      spotProcurementDiscrepancy: { findMany: jest.fn() },
      spotProcurementPaymentExecution: { findMany: jest.fn() },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn() },
      fileObject: { findMany: jest.fn() }
    };
    const localProjection = {
      readFundsCompatibilitySnapshot: jest.fn(async (_actor, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [{
          sourceReferenceId: payment.id,
          confirmedProjectOutflowCents: "5000"
        }],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: new Date("2026-09-12T00:00:00.000Z")
        })
      }))
    };
    const localService = new FundsWorkbenchService(
      { getFundsPendingBusinessIdsInTransaction: jest.fn().mockResolvedValue({ contractPaymentIds: [], spotPaymentIds: [] }) } as never,
      localProjection as never
    );

    await expect(localService.list("finance-1", {
      view: "completed",
      source: "contract_payment"
    })).resolves.toMatchObject({
      items: [expect.objectContaining({ id: payment.id, statusLabel: "已完成" })]
    });
    expect(tx.paymentRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: expect.arrayContaining([
          expect.objectContaining({
            status: { in: ["paid", "settled", "disbursed", "offset_completed"] },
            remainingWithdrawnCents: null
          }),
          expect.objectContaining({
            status: { in: ["approved_pending_payment", "partially_paid", "paid"] },
            remainingWithdrawnCents: { not: null }
          })
        ])
      })
    }));
  });

  it("fails closed before accumulating a funds source beyond the hard row budget", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue(Array.from(
          { length: 10_001 },
          (_, index) => ({ id: `payment-${index}` })
        ))
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const localProjection = {
      readFundsCompatibilitySnapshot: jest.fn(async (_actor, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: new Date("2026-09-12T00:00:00.000Z")
        })
      }))
    };
    const localService = new FundsWorkbenchService(
      { getFundsPendingBusinessIdsInTransaction: jest.fn().mockResolvedValue({ contractPaymentIds: [], spotPaymentIds: [] }) } as never,
      localProjection as never
    );

    await expect(localService.list("finance-1", {}))
      .rejects.toBeInstanceOf(PayloadTooLargeException);
  });

  it("passes non-zero projected outflows via typed unnest arrays instead of JSON serialization (#558)", async () => {
    for (const model of [
      prisma.project,
      prisma.paymentRequest,
      prisma.spotProcurementPayment,
      prisma.spotProcurementDiscrepancy,
      prisma.spotProcurementPaymentExecution,
      prisma.spotProcurementPaymentExecutionVoucher,
      prisma.fileObject,
      prisma.expenseClaim
    ]) {
      model.findMany.mockResolvedValue([]);
    }
    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => {
        const totals = [
          { sourceReferenceId: "pay-zero", confirmedProjectOutflowCents: "0" },
          { sourceReferenceId: "pay-1", confirmedProjectOutflowCents: "1500" },
          { sourceReferenceId: "pay-2", confirmedProjectOutflowCents: "2500" }
        ];
        return {
          integrity: { moneyComplete: true },
          sourceReferenceTotals: totals,
          additional: await readAdditional(prisma, ["project-1"], {
            readAt: new Date("2026-09-12T00:00:00.000Z"),
            moneyComplete: true,
            sourceReferenceTotals: totals
          })
        };
      }
    );

    await service.list("finance-1", { view: "all" });

    const countCall = prisma.$queryRaw.mock.calls.find(([query]) =>
      (query as { strings: readonly string[] }).strings.join(" ").includes("normalized AS")
    )?.[0] as { strings: readonly string[]; values: unknown[] };
    expect(countCall).toBeDefined();
    const sql = countCall.strings.join(" ");
    expect(sql).toContain("unnest(");
    expect(sql).not.toContain("jsonb_to_recordset");
    expect(countCall.values).toContainEqual(["pay-1", "pay-2"]);
    expect(countCall.values).toContainEqual([1500n, 2500n]);
  });

  it("includes public-cash pending expense claims in pending_action and exposes direct execution capability and custody setup notice", async () => {
    for (const model of [
      prisma.project,
      prisma.paymentRequest,
      prisma.spotProcurementPayment,
      prisma.spotProcurementDiscrepancy,
      prisma.spotProcurementPaymentExecution,
      prisma.spotProcurementPaymentExecutionVoucher,
      prisma.fileObject
    ]) {
      model.findMany.mockResolvedValue([]);
    }
    prisma.project.findMany.mockResolvedValue([{ id: "project-1", code: "JGXM-002", name: "一标段" }]);
    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: [],
      spotPaymentIds: [],
      expenseClaimIds: ["bx-cash-1"],
      executionCapabilities: {
        isPublicCashCustodian: true,
        needsPublicCashCustodianSetup: false,
        hasGlobalFinanceStaff: false,
        financeStaffProjectIds: [],
        executableContractPaymentProjectIds: []
      }
    });
    prisma.expenseClaim.findMany.mockResolvedValue([
      {
        id: "bx-cash-1",
        code: "BX-20261208-004",
        claimType: "reimbursement",
        loanFundingChannel: null,
        paymentSubject: "public_cash",
        status: "approved_pending_payment",
        projectId: "project-1",
        reason: "一标零星材料",
        companyEntityNameSnapshot: null,
        paymentSubjectNameSnapshot: "公共现金",
        payeeNameSnapshot: "杨帅",
        applicantNameSnapshot: "杨帅",
        requestedAmountCents: 548100n,
        companyPayableAmountCents: 548100n,
        fundedAmountCents: 0n,
        updatedAt: new Date("2026-12-08T07:45:44.000Z")
      }
    ]);

    const result = await service.list("custodian-1", { view: "pending_action" });
    expect(result.publicCashCustodySetupRequired).toBe(false);
    expect(result.items).toEqual([
      expect.objectContaining({
        id: "bx-cash-1",
        code: "BX-20261208-004",
        payerName: "公共现金",
        pendingMyAction: true,
        canRecordPayment: true
      })
    ]);

    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: [],
      spotPaymentIds: [],
      expenseClaimIds: [],
      executionCapabilities: {
        isPublicCashCustodian: false,
        needsPublicCashCustodianSetup: true,
        hasGlobalFinanceStaff: false,
        financeStaffProjectIds: [],
        executableContractPaymentProjectIds: []
      }
    });
    const setupNeeded = await service.list("custodian-1", { view: "pending_funds" });
    expect(setupNeeded.publicCashCustodySetupRequired).toBe(true);
    expect(setupNeeded.items[0]?.canRecordPayment).toBe(false);
  });

  it("blocks single-project finance_staff from reading null-project headquarters expenses and non-authorized projects (P1-8)", async () => {
    for (const model of [
      prisma.project,
      prisma.paymentRequest,
      prisma.spotProcurementPayment,
      prisma.spotProcurementDiscrepancy,
      prisma.spotProcurementPaymentExecution,
      prisma.spotProcurementPaymentExecutionVoucher,
      prisma.fileObject,
      prisma.expenseClaim
    ]) {
      model.findMany.mockResolvedValue([]);
    }
    prisma.userPosition.findMany.mockResolvedValue([]);
    prisma.position.findMany.mockResolvedValue([]);
    prisma.projectMember.findMany.mockResolvedValue([
      { projectId: "project-1", positionKey: "finance_staff" },
      { projectId: "project-2", positionKey: "employee" }
    ]);
    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(prisma, ["project-1", "project-2"], {
          readAt: new Date("2026-09-12T00:00:00.000Z"),
          moneyComplete: true,
          sourceReferenceTotals: []
        })
      })
    );

    await service.list("project-cashier-1", { view: "all" });

    expect(me.getFundsPendingBusinessIdsInTransaction).toHaveBeenCalledWith(
      prisma,
      "project-cashier-1",
      ["project-1"],
      expect.any(Date),
      expect.any(Object)
    );
    expect(prisma.paymentRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ projectId: { in: ["project-1"] } })
    }));
    expect(prisma.spotProcurementPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ projectId: { in: ["project-1"] } })
    }));
    expect(prisma.expenseClaim.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: [{ projectId: { in: ["project-1"] } }]
      })
    }));
    expect(prisma.expenseClaim.findMany.mock.calls[0]?.[0].where.OR).not.toContainEqual({
      projectId: null
    });

    const countCall = prisma.$queryRaw.mock.calls.find(([query]) =>
      (query as { strings: readonly string[] }).strings.join(" ").includes("normalized AS")
    )?.[0] as { strings: readonly string[]; values: unknown[] };
    expect(countCall).toBeDefined();
    const sql = countCall.strings.join(" ");
    expect(sql).not.toContain('(claim."projectId" IS NULL OR');
    expect(countCall.values).not.toContain("project-2");
  });

  it("returns empty without querying null-project expenses when actor has no funds role on visible projects", async () => {
    for (const model of [
      prisma.project,
      prisma.paymentRequest,
      prisma.spotProcurementPayment,
      prisma.spotProcurementDiscrepancy,
      prisma.spotProcurementPaymentExecution,
      prisma.spotProcurementPaymentExecutionVoucher,
      prisma.fileObject,
      prisma.expenseClaim
    ]) {
      model.findMany.mockResolvedValue([]);
    }
    prisma.userPosition.findMany.mockResolvedValue([]);
    prisma.position.findMany.mockResolvedValue([]);
    prisma.projectMember.findMany.mockResolvedValue([
      { projectId: "project-1", positionKey: "employee" }
    ]);

    const result = await service.list("emp-1", { view: "all" });
    expect(result.items).toEqual([]);
    expect(prisma.expenseClaim.findMany).not.toHaveBeenCalled();
    expect(prisma.paymentRequest.findMany).not.toHaveBeenCalled();
  });

  it("resolves expense payeeName via payeeNameSnapshot -> payeeAccountNameSnapshot -> applicantNameSnapshot for reimbursement, incidental_expense, and loan", async () => {
    for (const model of [
      prisma.paymentRequest,
      prisma.spotProcurementPayment,
      prisma.spotProcurementDiscrepancy,
      prisma.spotProcurementPaymentExecution,
      prisma.spotProcurementPaymentExecutionVoucher,
      prisma.fileObject
    ]) {
      model.findMany.mockResolvedValue([]);
    }
    prisma.project.findMany.mockResolvedValue([{ id: "project-1", code: "JG-001", name: "科技园" }]);
    prisma.expenseClaim.findMany.mockResolvedValue([
      {
        id: "exp-bx-006",
        code: "BX-20261215-006",
        claimType: "reimbursement",
        status: "approved_pending_payment",
        projectId: "project-1",
        reason: "只填收款户名报销",
        companyEntityNameSnapshot: "云南建工",
        paymentSubjectNameSnapshot: "云南建工",
        applicantUserId: "u-ding",
        applicantNameSnapshot: "丁文锦",
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: "丁文锦",
        requestedAmountCents: 185000n,
        companyPayableAmountCents: 185000n,
        fundedAmountCents: 0n,
        updatedAt: new Date("2026-12-15T04:00:00.000Z")
      },
      {
        id: "exp-inc-001",
        code: "LXFY-20261215-001",
        claimType: "incidental_expense",
        status: "approved_pending_payment",
        projectId: "project-1",
        reason: "零星费用收款户名回退",
        companyEntityNameSnapshot: "云南建工",
        paymentSubjectNameSnapshot: "云南建工",
        applicantUserId: "u-ding",
        applicantNameSnapshot: "丁文锦",
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: "昆明机械商行",
        requestedAmountCents: 50000n,
        companyPayableAmountCents: 50000n,
        fundedAmountCents: 0n,
        updatedAt: new Date("2026-12-15T03:00:00.000Z")
      },
      {
        id: "exp-loan-001",
        code: "JK-20261215-001",
        claimType: "loan",
        loanFundingChannel: "company",
        status: "approved_pending_disbursement",
        projectId: "project-1",
        reason: "暂支收款户名回退",
        companyEntityNameSnapshot: "云南建工",
        paymentSubjectNameSnapshot: null,
        applicantUserId: "u-ding",
        applicantNameSnapshot: "丁文锦",
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: "丁文锦户名",
        requestedAmountCents: 80000n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 0n,
        updatedAt: new Date("2026-12-15T02:00:00.000Z")
      },
      {
        id: "exp-cash-001",
        code: "BX-20261215-007",
        claimType: "reimbursement",
        status: "approved_pending_payment",
        projectId: "project-1",
        reason: "无收款对象和户名回退报销人",
        companyEntityNameSnapshot: "云南建工",
        paymentSubjectNameSnapshot: "云南建工",
        applicantUserId: null,
        applicantNameSnapshot: "周师傅",
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: null,
        requestedAmountCents: 32000n,
        companyPayableAmountCents: 32000n,
        fundedAmountCents: 0n,
        updatedAt: new Date("2026-12-15T01:00:00.000Z")
      }
    ]);

    const result = await service.list("finance-1", { view: "all" });
    expect(result.items).toEqual([
      expect.objectContaining({ code: "BX-20261215-006", payeeName: "丁文锦", effectivePayeeName: "丁文锦" }),
      expect.objectContaining({ code: "LXFY-20261215-001", payeeName: "昆明机械商行", effectivePayeeName: "昆明机械商行" }),
      expect.objectContaining({ code: "JK-20261215-001", payeeName: "丁文锦户名" }),
      expect.objectContaining({ code: "BX-20261215-007", payeeName: "周师傅", effectivePayeeName: "周师傅" })
    ]);
  });

  it("P0-7: resolves real payerName and payeeName for contract_payment rows across inside, affiliate, and affiliate fact payments", async () => {
    for (const model of [
      prisma.spotProcurementPayment,
      prisma.spotProcurementDiscrepancy,
      prisma.spotProcurementPaymentExecution,
      prisma.spotProcurementPaymentExecutionVoucher,
      prisma.fileObject,
      prisma.expenseClaim
    ]) {
      model.findMany.mockResolvedValue([]);
    }
    const enrichedPrisma = {
      ...prisma,
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-inside", companyEntityName: "四川建工有限公司", counterparty: "成都钢材公司" },
          { id: "c-aff", companyEntityName: null, counterparty: "成都土建劳务公司" }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-inside",
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "四川建工第一分公司",
            affiliateNameSnapshot: null
          },
          {
            id: "cv-aff",
            signingSubjectType: "affiliate",
            companyEntityNameSnapshot: null,
            affiliateNameSnapshot: "中铁总包施工企业"
          }
        ])
      },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "aff-fact-1",
            affiliateNameSnapshot: "云南建投施工企业",
            counterpartyName: "昆明混凝土供应商"
          }
        ])
      }
    };
    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(enrichedPrisma, ["project-1"], {
          readAt: new Date("2026-12-15T00:00:00.000Z")
        })
      })
    );
    prisma.project.findMany.mockResolvedValue([{ id: "project-1", code: "JG-001", name: "科技园" }]);
    prisma.paymentRequest.findMany.mockResolvedValue([
      {
        id: "pay-1",
        code: "FK-IN-001",
        projectId: "project-1",
        settlementId: "set-1",
        contractId: "c-inside",
        contractVersionId: "cv-inside",
        affiliateContractFactId: null,
        paymentMatter: "第一期钢筋进度款",
        sourceType: "settlement",
        status: "approved_pending_payment",
        requestedAmountCents: 100_000n,
        updatedAt: new Date("2026-12-15T03:00:00.000Z")
      },
      {
        id: "pay-2",
        code: "FK-AFF-001",
        projectId: "project-1",
        settlementId: null,
        contractId: "c-aff",
        contractVersionId: "cv-aff",
        affiliateContractFactId: null,
        paymentMatter: "表外合同进度款",
        sourceType: "affiliate_direct_payment",
        status: "approved_pending_payment",
        requestedAmountCents: 200_000n,
        updatedAt: new Date("2026-12-15T02:00:00.000Z")
      },
      {
        id: "pay-3",
        code: "FK-FACT-001",
        projectId: "project-1",
        settlementId: null,
        contractId: null,
        contractVersionId: null,
        affiliateContractFactId: "aff-fact-1",
        paymentMatter: "独立表外事实直接付款",
        sourceType: "affiliate_direct_payment",
        status: "approved_pending_payment",
        requestedAmountCents: 150_000n,
        updatedAt: new Date("2026-12-15T01:00:00.000Z")
      }
    ]);

    const result = await service.list("finance-1", { view: "all", source: "contract_payment" });
    expect(result.items).toEqual([
      expect.objectContaining({
        code: "FK-IN-001",
        payerName: "四川建工第一分公司",
        payeeName: "成都钢材公司",
        reason: "第一期钢筋进度款"
      }),
      expect.objectContaining({
        code: "FK-AFF-001",
        payerName: "中铁总包施工企业",
        payeeName: "成都土建劳务公司",
        sourceDocument: "表外合同直接付款",
        reason: "表外合同进度款"
      }),
      expect.objectContaining({
        code: "FK-FACT-001",
        payerName: "云南建投施工企业",
        payeeName: "昆明混凝土供应商",
        sourceDocument: "表外合同直接付款",
        reason: "独立表外事实直接付款"
      })
    ]);
  });

  it("enriches contract sourceDocument codes, reason fallback, handler/applicant names, createdAt, and supports sort parameter", async () => {
    const richPrisma = {
      ...prisma,
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-1",
            code: "HT-2026-001",
            temporaryCode: null,
            name: "主体钢筋供应合同",
            ownerUserId: "u-contract-owner",
            companyEntityName: "四川建工总部",
            counterparty: "成都钢材公司"
          }
        ])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "s-1", code: "JS-2026-001" }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "sp-1", code: "LX-2026-001" }
        ])
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          { businessId: "pay-1", applicantUserId: "u-applicant" }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-1",
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "四川建工一公司",
            affiliateNameSnapshot: null
          }
        ])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-contract-owner", name: "合同经办甲" },
          { id: "u-applicant", name: "付款申请乙" },
          { id: "u-spot-handler", name: "物资经办丙" },
          { id: "u-spot-creator", name: "物资制单丁" },
          { id: "u-expense-handler", name: "代填经办戊" }
        ])
      }
    };
    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(richPrisma, ["project-1"], {
          readAt: new Date("2026-12-15T00:00:00.000Z")
        })
      })
    );
    prisma.project.findMany.mockResolvedValue([{ id: "project-1", code: "JG-001", name: "示范项目" }]);
    prisma.paymentRequest.findMany.mockResolvedValue([
      {
        id: "pay-1",
        code: "FK-2026-001",
        projectId: "project-1",
        settlementId: "s-1",
        contractId: "c-1",
        contractVersionId: "cv-1",
        affiliateContractFactId: null,
        paymentMatter: null,
        sourceType: "settlement",
        status: "approved_pending_payment",
        requestedAmountCents: 300_000n,
        createdAt: new Date("2026-12-15T01:00:00.000Z"),
        updatedAt: new Date("2026-12-15T05:00:00.000Z")
      }
    ]);
    prisma.spotProcurementPayment.findMany.mockResolvedValue([
      {
        id: "spot-1",
        code: "LS-2026-001",
        projectId: "project-1",
        procurementId: "sp-1",
        procurementVersionId: "spv-1",
        status: "approved_pending_payment",
        handlerUserId: "u-spot-handler",
        createdByUserId: "u-spot-creator",
        companyPaymentAmountCents: 100_000n,
        paymentNote: "临采水泥款",
        payeeNameSnapshot: "成都水泥厂",
        payerCompanyNameSnapshot: "四川建工一公司",
        createdAt: new Date("2026-12-15T03:00:00.000Z"),
        updatedAt: new Date("2026-12-15T04:00:00.000Z")
      }
    ]);
    prisma.expenseClaim.findMany.mockResolvedValue([
      {
        id: "exp-1",
        code: "BX-2026-001",
        claimType: "reimbursement",
        status: "approved_pending_payment",
        projectId: "project-1",
        reason: "差旅报销",
        handledByUserId: "u-expense-handler",
        applicantUserId: "u-expense-applicant",
        applicantNameSnapshot: "实际报销人己",
        companyEntityNameSnapshot: "四川建工一公司",
        paymentSubjectNameSnapshot: "四川建工一公司",
        payeeNameSnapshot: "实际报销人己",
        requestedAmountCents: 200_000n,
        companyPayableAmountCents: 200_000n,
        fundedAmountCents: 0n,
        createdAt: new Date("2026-12-15T02:00:00.000Z"),
        updatedAt: new Date("2026-12-15T06:00:00.000Z")
      }
    ]);
    prisma.spotProcurementDiscrepancy.findMany.mockResolvedValue([]);
    prisma.spotProcurementPaymentExecution.findMany.mockResolvedValue([]);

    const defaultResult = await service.list("finance-1", { view: "all" });
    expect(defaultResult.items.map((item) => item.code)).toEqual([
      "LS-2026-001",
      "BX-2026-001",
      "FK-2026-001"
    ]);
    expect(defaultResult.items[2]).toMatchObject({
      code: "FK-2026-001",
      reason: "主体钢筋供应合同",
      sourceDocument: "合同结算付款（JS-2026-001 / HT-2026-001）",
      payeeName: "成都钢材公司",
      payerName: "四川建工一公司",
      handlerName: "合同经办甲",
      applicantName: "付款申请乙",
      createdAt: "2026-12-15T01:00:00.000Z"
    });
    expect(defaultResult.items[0]).toMatchObject({
      code: "LS-2026-001",
      sourceDocument: "零星材料付款（LX-2026-001）",
      handlerName: "物资经办丙",
      applicantName: "物资制单丁",
      createdAt: "2026-12-15T03:00:00.000Z"
    });
    expect(defaultResult.items[1]).toMatchObject({
      code: "BX-2026-001",
      handlerName: "代填经办戊",
      applicantName: "实际报销人己",
      createdAt: "2026-12-15T02:00:00.000Z"
    });

    const byAmountDesc = await service.list("finance-1", { view: "all", sort: "amount:desc" });
    expect(byAmountDesc.items.map((item) => item.code)).toEqual([
      "FK-2026-001",
      "BX-2026-001",
      "LS-2026-001"
    ]);

    const byUpdatedDesc = await service.list("finance-1", { view: "all", sort: "updatedAt:desc" });
    expect(byUpdatedDesc.items.map((item) => item.code)).toEqual([
      "BX-2026-001",
      "FK-2026-001",
      "LS-2026-001"
    ]);

    await expect(service.list("finance-1", { sort: "bad:desc" })).rejects.toBeInstanceOf(BadRequestException);
  });

  it("populates currentHandlerNames, currentHandlerMode, and currentHandlerSubtitle across approval, cashier, public-cash, refund, and evidence rows", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      userPosition: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where?: { projectId?: unknown; positionId?: { in?: string[] } } }) => {
          if (where?.projectId === null) {
            return [{ positionId: "pos-finance" }];
          }
          const ids = where?.positionId?.in ?? [];
          const results: Array<{ userId: string; positionId: string; projectId: string | null }> = [];
          if (ids.includes("pos-gm")) results.push({ userId: "u-gm", positionId: "pos-gm", projectId: null });
          if (ids.includes("pos-chair")) results.push({ userId: "u-chair", positionId: "pos-chair", projectId: null });
          if (ids.includes("pos-finance")) results.push({ userId: "u-cashier", positionId: "pos-finance", projectId: null });
          if (ids.includes("pos-comp")) results.push({ userId: "u-comp", positionId: "pos-comp", projectId: null });
          return results;
        })
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-finance", key: "finance_staff" },
          { id: "pos-comp", key: "comprehensive_director" },
          { id: "pos-gm", key: "general_manager" },
          { id: "pos-chair", key: "chairman" }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JG-001", name: "科技园" }]) },
      contract: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-gm", name: "张总", isActive: true },
          { id: "u-chair", name: "王董", isActive: true },
          { id: "u-cashier", name: "陈出纳", isActive: true },
          { id: "u-comp", name: "周综合", isActive: true },
          { id: "u-handler", name: "李经办", isActive: true }
        ])
      },
      approvalInstance: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where?: { businessType?: string; flowType?: unknown } }) => {
          if (where?.businessType === "payment_request" && where?.flowType) {
            return [{
              id: "ai-pay-1",
              businessId: "pay-approval",
              status: "in_progress",
              currentNodeIndex: 0,
              frozenNodes: [{ roleKeys: ["chairman", "general_manager"], mode: "any" }]
            }];
          }
          return [];
        })
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pay-approval", code: "FK-APP", projectId: "project-1", settlementId: null, sourceType: "settlement", status: "approval_pending", requestedAmountCents: 10000n, createdAt: new Date("2026-07-23T10:00:00.000Z"), updatedAt: new Date("2026-07-23T10:00:00.000Z") },
          { id: "pay-cashier", code: "FK-CASH", projectId: "project-1", settlementId: null, sourceType: "settlement", status: "approved_pending_payment", requestedAmountCents: 10000n, createdAt: new Date("2026-07-23T09:00:00.000Z"), updatedAt: new Date("2026-07-23T09:00:00.000Z") }
        ])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spot-ev", code: "LS-EV", projectId: "project-1", procurementId: "p-1", procurementVersionId: "v-1", status: "paid", handlerUserId: "u-handler", createdAt: new Date("2026-07-23T08:00:00.000Z"), companyPaymentAmountCents: 5000n, paidAmountCents: 5000n, paymentNote: "砂石", payeeNameSnapshot: "供应商", payerCompanyNameSnapshot: "建工", payerAccountKind: "company", updatedAt: new Date("2026-07-23T08:00:00.000Z") }
        ])
      },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([{ id: "exec-1", paymentId: "spot-ev", voucherFileId: null }])
      },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          { id: "loan-cash", code: "JK-CASH", claimType: "loan", loanFundingChannel: "public_cash", status: "approved_pending_disbursement", projectId: null, reason: "备用金", companyEntityNameSnapshot: null, paymentSubjectNameSnapshot: null, payeeNameSnapshot: "赵五", requestedAmountCents: 3000n, companyPayableAmountCents: 0n, fundedAmountCents: 0n, createdAt: new Date("2026-07-23T07:00:00.000Z"), updatedAt: new Date("2026-07-23T07:00:00.000Z") }
        ])
      }
    };
    operatingProjection.readFundsCompatibilitySnapshot.mockImplementationOnce(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [{ sourceReferenceId: "spot-ev", confirmedProjectOutflowCents: "5000" }],
        additional: await readAdditional(tx, ["project-1"], { readAt: new Date("2026-09-12T00:00:00.000Z") })
      })
    );

    const result = await service.list("u-gm", { view: "all" });
    const byCode = new Map(result.items.map((item) => [item.code, item]));

    expect(byCode.get("FK-APP")).toMatchObject({
      currentHandlerNames: ["张总", "王董"],
      currentHandlerMode: "any",
      currentHandlerSubtitle: "董事长或总经理任一人审批"
    });
    expect(byCode.get("FK-CASH")).toMatchObject({
      currentHandlerNames: ["陈出纳"],
      currentHandlerMode: "single",
      currentHandlerSubtitle: "待出纳付款"
    });
    expect(byCode.get("JK-CASH")).toMatchObject({
      currentHandlerNames: ["周综合"],
      currentHandlerMode: "single",
      currentHandlerSubtitle: "待公共现金保管人放款"
    });
    expect(byCode.get("LS-EV")).toMatchObject({
      statusLabel: "待补凭证",
      currentHandlerNames: ["陈出纳"],
      currentHandlerMode: "single",
      currentHandlerSubtitle: "待补凭证"
    });
  });

  it("maps parent paymentPlanId/code/title and plannedFundAccountLabel for plan-bound contract payments", async () => {
    const me = {
      getFundsPendingBusinessIdsInTransaction: jest.fn().mockResolvedValue({
        contractPaymentIds: ["pay-from-plan"],
        spotPaymentIds: [],
        expenseClaimIds: [],
        executionCapabilities: {
          isPublicCashCustodian: false,
          needsPublicCashCustodianSetup: false,
          hasGlobalFinanceStaff: true,
          financeStaffProjectIds: ["project-1"],
          executableContractPaymentProjectIds: ["project-1"]
        }
      })
    };
    const operatingProjection = {
      readFundsCompatibilitySnapshot: jest.fn()
    };
    const service = new FundsWorkbenchService(me as never, operatingProjection as never);

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "XM-001", name: "示范项目" }])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-1",
            code: "HT-001",
            temporaryCode: null,
            name: "钢筋采购合同",
            ownerUserId: "u-owner",
            companyEntityName: "四川建工有限公司",
            counterparty: "成都钢铁"
          }
        ])
      },
      contractVersion: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentPlan: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "plan-1",
            code: "ZJJH-202612-001",
            title: "示范项目本周资金计划",
            createdByUserId: "u-plan-creator",
            submittedByUserId: "u-plan-creator"
          }
        ])
      },
      paymentPlanItem: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentRequestId: "pay-from-plan",
            plannedPayerAccountScopeKey: "company:co-1",
            plannedPayerAccountNameSnapshot: "四川建工有限公司"
          }
        ])
      },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-finance-staff", key: "finance_staff" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          {
            userId: "u-cashier",
            positionId: "pos-finance-staff",
            projectId: null,
            position: { key: "finance_staff" },
            user: { id: "u-cashier", name: "陈出纳", isActive: true }
          }
        ])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-plan-creator", name: "林计划" },
          { id: "u-owner", name: "李经办" }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-from-plan",
            code: "FK-PLAN-001",
            projectId: "project-1",
            settlementId: null,
            contractId: "contract-1",
            contractVersionId: null,
            affiliateContractFactId: null,
            paymentPlanId: "plan-1",
            paymentMatter: "计划表打包付款",
            sourceType: "signed_settlement",
            status: "approved_pending_payment",
            requestedAmountCents: 120_000n,
            createdAt: new Date("2026-12-18T08:00:00.000Z"),
            updatedAt: new Date("2026-12-18T08:30:00.000Z")
          }
        ])
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) }
    };

    operatingProjection.readFundsCompatibilitySnapshot.mockImplementationOnce(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["project-1"], { readAt: new Date("2026-12-18T09:00:00.000Z") })
      })
    );

    const result = await service.list("u-cashier", { view: "all" });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: "pay-from-plan",
      code: "FK-PLAN-001",
      paymentPlanId: "plan-1",
      paymentPlanCode: "ZJJH-202612-001",
      paymentPlanTitle: "示范项目本周资金计划",
      plannedFundAccountLabel: "四川建工有限公司",
      plannedPayerAccountNameSnapshot: "四川建工有限公司",
      applicantName: "林计划",
      canRecordPayment: true
    });
  });

  it("uses PaymentExecution net paid and payment.paidAmountCents when operating projection lacks contract outflows, and routes completed and missing-voucher executions accurately", async () => {
    const tx = {
      ...prisma,
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JGXM-001", name: "测试项目" }]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-fk0393",
            code: "FK-2026-0393",
            projectId: "project-1",
            settlementId: null,
            sourceType: "signed_settlement",
            status: "paid",
            requestedAmountCents: 1_000_000n,
            paidAmountCents: 1_000_000n,
            updatedAt: new Date("2026-12-20T01:00:00.000Z")
          },
          {
            id: "pay-fk006",
            code: "FK-2026-006",
            projectId: "project-1",
            settlementId: null,
            sourceType: "settlement",
            status: "partially_paid",
            requestedAmountCents: 25_600_000n,
            paidAmountCents: 12_800_000n,
            updatedAt: new Date("2026-12-20T02:00:00.000Z")
          },
          {
            id: "pay-done-with-voucher",
            code: "FK-2026-DONE",
            projectId: "project-1",
            settlementId: null,
            sourceType: "settlement",
            status: "paid",
            requestedAmountCents: 500_000n,
            paidAmountCents: 500_000n,
            updatedAt: new Date("2026-12-20T03:00:00.000Z")
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exec-393-1", paymentRequestId: "pay-fk0393", amountCents: 600_000n, paidAt: new Date("2026-12-20T00:00:00.000Z"), voucherFileId: null },
          { id: "exec-393-2", paymentRequestId: "pay-fk0393", amountCents: 500_000n, paidAt: new Date("2026-12-20T00:30:00.000Z"), voucherFileId: null },
          { id: "exec-done-1", paymentRequestId: "pay-done-with-voucher", amountCents: 500_000n, paidAt: new Date("2026-12-20T02:30:00.000Z"), voucherFileId: null }
        ])
      },
      registeredPaymentVoucher: {
        findMany: jest.fn().mockResolvedValue([
          { executionId: "exec-done-1", fileId: "file-voucher-active" }
        ])
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "exec-393-2", amountCents: 100_000n }
        ])
      },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([{ id: "file-voucher-active" }]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: new Date("2026-12-20T04:00:00.000Z"),
          moneyComplete: true,
          sourceReferenceTotals: []
        })
      })
    );
    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: [],
      spotPaymentIds: [],
      executionCapabilities: {
        isPublicCashCustodian: false,
        needsPublicCashCustodianSetup: false,
        hasGlobalFinanceStaff: true,
        financeStaffProjectIds: ["project-1"],
        executableContractPaymentProjectIds: ["project-1"]
      }
    });

    const all = await service.list("finance-1", { view: "all" });
    expect(all.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "FK-2026-0393",
        paidAmountCents: "1000000",
        remainingAmountCents: "0",
        pendingEvidence: true,
        statusLabel: "待补凭证",
        canRecordPayment: false
      }),
      expect.objectContaining({
        code: "FK-2026-006",
        paidAmountCents: "12800000",
        remainingAmountCents: "12800000",
        pendingEvidence: false,
        statusLabel: "部分支付",
        canRecordPayment: true
      }),
      expect.objectContaining({
        code: "FK-2026-DONE",
        paidAmountCents: "500000",
        remainingAmountCents: "0",
        pendingEvidence: false,
        statusLabel: "已完成",
        canRecordPayment: false
      })
    ]));
    expect(all.viewCounts).toMatchObject({
      all: 3,
      pending_evidence: 1,
      completed: 1,
      partial_payment: 1
    });

    const evidence = await service.list("finance-1", { view: "pending_evidence" });
    expect(evidence.items.map((item) => item.code)).toEqual(["FK-2026-0393"]);

    const completed = await service.list("finance-1", { view: "completed" });
    expect(completed.items.map((item) => item.code)).toEqual(["FK-2026-DONE"]);

    const countSql = tx.$queryRaw.mock.calls.map(([query]) =>
      (query as { strings: readonly string[] }).strings.join(" ")
    ).find((sql) => sql.includes("contract_evidence_payments"));
    expect(countSql).toContain("contract_exec_net");
    expect(countSql).toContain('payment."paidAmountCents" > 0');
    expect(countSql).toContain('RegisteredPaymentVoucher');
  });

  it("keeps partially paid contract payments missing vouchers in pending_funds, partial_payment, and pending_action while keeping fully paid missing-voucher payments only in pending_evidence", async () => {
    const tx = {
      ...prisma,
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JGXM-001", name: "测试项目" }]) },
      paymentRequest: {
        findMany: jest.fn().mockImplementation(async (args: { where: { status?: string | { in?: string[] }; id?: { in?: string[] } } }) => {
          const allRows = [
            {
              id: "pay-partial-no-voucher",
              code: "FK-PARTIAL-NV",
              projectId: "project-1",
              settlementId: null,
              sourceType: "settlement",
              status: "partially_paid",
              requestedAmountCents: 1_000_000n,
              paidAmountCents: 400_000n,
              updatedAt: new Date("2026-12-21T01:00:00.000Z")
            },
            {
              id: "pay-paid-no-voucher",
              code: "FK-PAID-NV",
              projectId: "project-1",
              settlementId: null,
              sourceType: "settlement",
              status: "paid",
              requestedAmountCents: 800_000n,
              paidAmountCents: 800_000n,
              updatedAt: new Date("2026-12-21T02:00:00.000Z")
            },
            {
              id: "pay-partial-zero-remaining-nv",
              code: "FK-PARTIAL-ZERO-NV",
              projectId: "project-1",
              settlementId: null,
              sourceType: "settlement",
              status: "partially_paid",
              requestedAmountCents: 500_000n,
              paidAmountCents: 500_000n,
              updatedAt: new Date("2026-12-21T03:00:00.000Z")
            }
          ];
          return allRows.filter((row) => {
            if (args.where.id?.in && !args.where.id.in.includes(row.id)) return false;
            if (typeof args.where.status === "string" && row.status !== args.where.status) return false;
            if (args.where.status && typeof args.where.status === "object" && args.where.status.in && !args.where.status.in.includes(row.status)) {
              return false;
            }
            return true;
          });
        })
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exec-partial-1", paymentRequestId: "pay-partial-no-voucher", amountCents: 400_000n, paidAt: new Date("2026-12-21T00:10:00.000Z"), voucherFileId: null },
          { id: "exec-paid-1", paymentRequestId: "pay-paid-no-voucher", amountCents: 800_000n, paidAt: new Date("2026-12-21T00:20:00.000Z"), voucherFileId: null },
          { id: "exec-partial-zero-1", paymentRequestId: "pay-partial-zero-remaining-nv", amountCents: 500_000n, paidAt: new Date("2026-12-21T00:30:00.000Z"), voucherFileId: null }
        ])
      },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: new Date("2026-12-21T04:00:00.000Z"),
          moneyComplete: true,
          sourceReferenceTotals: []
        })
      })
    );
    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: ["pay-partial-no-voucher", "pay-paid-no-voucher", "pay-partial-zero-remaining-nv"],
      spotPaymentIds: [],
      executionCapabilities: {
        isPublicCashCustodian: false,
        needsPublicCashCustodianSetup: false,
        hasGlobalFinanceStaff: true,
        financeStaffProjectIds: ["project-1"],
        executableContractPaymentProjectIds: ["project-1"]
      }
    });

    const all = await service.list("finance-1", { view: "all" });
    expect(all.viewCounts).toMatchObject({
      all: 3,
      pending_action: 1,
      pending_funds: 1,
      partial_payment: 1,
      pending_evidence: 3,
      completed: 0
    });
    expect(all.items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: "FK-PARTIAL-NV",
        remainingAmountCents: "600000",
        pendingEvidence: true,
        canRecordPayment: true,
        statusLabel: "部分支付（待补凭证）",
        currentHandlerSubtitle: "待出纳继续付款（待补凭证）"
      }),
      expect.objectContaining({
        code: "FK-PAID-NV",
        remainingAmountCents: "0",
        pendingEvidence: true,
        canRecordPayment: false,
        statusLabel: "待补凭证",
        currentHandlerSubtitle: "待补凭证"
      }),
      expect.objectContaining({
        code: "FK-PARTIAL-ZERO-NV",
        remainingAmountCents: "0",
        pendingEvidence: true,
        canRecordPayment: false,
        statusLabel: "待补凭证",
        currentHandlerSubtitle: "待补凭证"
      })
    ]));

    const pendingFunds = await service.list("finance-1", { view: "pending_funds" });
    expect(pendingFunds.items.map((item) => item.code)).toEqual(["FK-PARTIAL-NV"]);

    const partialPayment = await service.list("finance-1", { view: "partial_payment" });
    expect(partialPayment.items.map((item) => item.code)).toEqual(["FK-PARTIAL-NV"]);

    const pendingAction = await service.list("finance-1", { view: "pending_action" });
    expect(pendingAction.items.map((item) => item.code)).toEqual(["FK-PARTIAL-NV"]);

    const pendingEvidence = await service.list("finance-1", { view: "pending_evidence" });
    expect(pendingEvidence.items.map((item) => item.code)).toEqual([
      "FK-PARTIAL-ZERO-NV",
      "FK-PAID-NV",
      "FK-PARTIAL-NV"
    ]);

    const completed = await service.list("finance-1", { view: "completed" });
    expect(completed.items).toEqual([]);

    const countSql = tx.$queryRaw.mock.calls
      .map(([query]) => (query as { strings: readonly string[] }).strings.join(" "))
      .find((sql) => sql.includes("contract_evidence_payments"))!;
    expect(countSql).toContain("source = 'contract_payment'");
    expect(countSql).toContain("status = 'partially_paid'");
    expect(countSql).toContain("remaining IS DISTINCT FROM 0");
    // Ensure pending_action, pending_funds, and partial_payment all apply the PAY-13 exception,
    // while completed still strictly requires NOT "pendingEvidence".
    expect(countSql.match(/remaining IS DISTINCT FROM 0/g)?.length).toBeGreaterThanOrEqual(4);
    expect(countSql).toMatch(/NOT "pendingRefund" AND NOT "pendingEvidence"\s+AND remaining = 0/);
  });

  it("queries contract execution vouchers, refunds, and corrections serially so FundsQueryBudget never races", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const callOrder: string[] = [];
    const takes: Record<string, number> = {};

    const track = async <T>(name: string, take: number, result: T): Promise<T> => {
      callOrder.push(name);
      takes[name] = take;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight -= 1;
      return result;
    };

    const tx = {
      ...prisma,
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JGXM-001", name: "测试项目" }]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-1",
            code: "FK-SERIAL-1",
            projectId: "project-1",
            settlementId: null,
            sourceType: "settlement",
            status: "partially_paid",
            requestedAmountCents: 1_000_000n,
            paidAmountCents: 400_000n,
            updatedAt: new Date("2026-12-21T01:00:00.000Z")
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockImplementation((args: { take: number }) =>
          track("executions", args.take, [
            { id: "exec-1", paymentRequestId: "pay-1", amountCents: 300_000n, paidAt: new Date("2026-12-21T00:10:00.000Z"), voucherFileId: null },
            { id: "exec-2", paymentRequestId: "pay-1", amountCents: 200_000n, paidAt: new Date("2026-12-21T00:20:00.000Z"), voucherFileId: null }
          ])
        )
      },
      registeredPaymentVoucher: {
        findMany: jest.fn().mockImplementation((args: { take: number }) =>
          track("vouchers", args.take, [
            { executionId: "exec-1", fileId: "file-1" }
          ])
        )
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockImplementation((args: { take: number }) =>
          track("refunds", args.take, [
            { paymentExecutionId: "exec-1", amountCents: 50_000n },
            { paymentExecutionId: "exec-2", amountCents: 20_000n }
          ])
        )
      },
      paymentExecutionCorrection: {
        findMany: jest.fn().mockImplementation((args: { take: number }) =>
          track("corrections", args.take, [
            {
              paymentExecutionId: "exec-1",
              originalAmountCents: 300_000n,
              correctedAmountCents: 280_000n,
              amountDeltaCents: -20_000n,
              originalPaidAt: new Date("2026-12-21T00:10:00.000Z"),
              correctedPaidAt: new Date("2026-12-21T00:10:00.000Z")
            }
          ])
        )
      },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([{ id: "file-1" }]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: new Date("2026-12-21T04:00:00.000Z"),
          moneyComplete: true,
          sourceReferenceTotals: []
        })
      })
    );
    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: [],
      spotPaymentIds: []
    });

    await service.list("finance-1", { view: "all" });

    expect(maxInFlight).toBe(1);
    expect(callOrder).toEqual(["executions", "vouchers", "refunds", "corrections"]);
    // Remaining budget shrinks monotonically after each query consumes its returned row count.
    expect(takes.vouchers).toBe(takes.executions - 2);
    expect(takes.refunds).toBe(takes.vouchers - 1);
    expect(takes.corrections).toBe(takes.refunds - 2);
  });

  it("enriches contract, spot payment, and expense rows with summaryTags, purchaserName, materialSummary, and invoiceSummary using serial queryBudget batches", async () => {
    const now = new Date("2026-12-27T04:00:00.000Z");
    let inFlight = 0;
    let maxInFlight = 0;
    const wrapSerial = <T>(rows: T[]) =>
      jest.fn(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return rows;
      });
    const tx = {
      ...prisma,
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JG-001", name: "一标段" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-1",
            code: "HT-2026-01",
            temporaryCode: null,
            name: "主楼钢筋采购合同",
            contractTypeKey: "material_purchase",
            ownerUserId: "u-owner",
            companyEntityName: "建工总公司",
            counterparty: "钢材供应商"
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv-1",
            signingSubjectType: "our_company",
            settlementMode: "settlement_required",
            companyEntityNameSnapshot: "建工总公司",
            affiliateNameSnapshot: null
          }
        ])
      },
      settlement: { findMany: jest.fn().mockResolvedValue([{ id: "set-1", code: "JS-01" }]) },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([{ id: "sp-1", code: "LXCG-01" }]) },
      spotProcurementVersion: {
        findMany: wrapSerial([
          { id: "sp-ver-1", purchaserNameSnapshot: "采购员老李", applicationNameSnapshot: "申请人赵六" }
        ])
      },
      spotProcurementLine: {
        findMany: wrapSerial([
          { id: "spl-1", versionId: "sp-ver-1", materialName: "沥青" },
          { id: "spl-2", versionId: "sp-ver-1", materialName: "碎石" },
          { id: "spl-3", versionId: "sp-ver-1", materialName: "模板" }
        ])
      },
      spotProcurementPaymentLine: {
        findMany: wrapSerial([
          { paymentId: "spot-1", procurementLineId: "spl-1", expectedInvoiceCondition: "vat_special", vatRateLabelSnapshot: "13%" },
          { paymentId: "spot-1", procurementLineId: "spl-2", expectedInvoiceCondition: "vat_special", vatRateLabelSnapshot: "13%" },
          { paymentId: "spot-1", procurementLineId: "spl-3", expectedInvoiceCondition: "vat_special", vatRateLabelSnapshot: "13%" }
        ])
      },
      expenseClaimLine: {
        findMany: wrapSerial([
          { expenseClaimId: "exp-hq", evidenceType: "invoice", receiptCount: 2, expenseCategory: "差旅费" },
          { expenseClaimId: "exp-hq", evidenceType: "invoice", receiptCount: 1, expenseCategory: "交通费" },
          { expenseClaimId: "exp-inc", evidenceType: "invoice", receiptCount: 1, expenseCategory: "现场清理" },
          { expenseClaimId: "exp-inc", evidenceType: "none", receiptCount: 0, expenseCategory: "杂费" }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-1",
            code: "FK-01",
            projectId: "project-1",
            settlementId: "set-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            affiliateContractFactId: null,
            paymentPlanId: null,
            paymentMatter: "钢筋一期结算款",
            sourceType: "settlement",
            paymentSubjectType: "our_company",
            status: "approved_pending_payment",
            requestedAmountCents: 100_000n,
            paidAmountCents: 0n,
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-1",
            code: "LXFK-01",
            projectId: "project-1",
            procurementId: "sp-1",
            procurementVersionId: "sp-ver-1",
            status: "approved_pending_payment",
            createdAt: now,
            updatedAt: now,
            handlerUserId: null,
            createdByUserId: null,
            companyPaymentAmountCents: 45_000n,
            paymentNote: null,
            payeeNameSnapshot: "路桥建材商行",
            payerCompanyNameSnapshot: "建工总公司",
            payerAccountKind: "company"
          }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exp-hq",
            code: "BX-HQ-01",
            claimType: "reimbursement",
            loanFundingChannel: null,
            paymentSubject: "company",
            status: "approved_pending_payment",
            projectId: null,
            reason: "北京投标差旅",
            companyEntityId: "co-1",
            applicantUserId: "u-1",
            handledByUserId: "u-1",
            companyEntityNameSnapshot: "建工总公司",
            paymentSubjectNameSnapshot: "建工总公司",
            payeeNameSnapshot: "张三",
            applicantNameSnapshot: "张三",
            requestedAmountCents: 18_000n,
            companyPayableAmountCents: 18_000n,
            fundedAmountCents: 0n,
            createdAt: now,
            updatedAt: now
          },
          {
            id: "exp-inc",
            code: "LXFY-01",
            claimType: "incidental_expense",
            loanFundingChannel: null,
            paymentSubject: "company",
            status: "approved_pending_payment",
            projectId: "project-1",
            reason: "现场渣土清运",
            companyEntityId: "co-1",
            applicantUserId: "u-1",
            handledByUserId: "u-1",
            companyEntityNameSnapshot: "建工总公司",
            paymentSubjectNameSnapshot: "建工总公司",
            payeeNameSnapshot: "清运队",
            applicantNameSnapshot: "经办人",
            requestedAmountCents: 12_000n,
            companyPayableAmountCents: 12_000n,
            fundedAmountCents: 0n,
            createdAt: now,
            updatedAt: now
          },
          {
            id: "exp-loan",
            code: "JK-HQ-01",
            claimType: "loan",
            loanFundingChannel: "company",
            paymentSubject: null,
            status: "approved_pending_disbursement",
            projectId: null,
            reason: "备用金借款",
            companyEntityId: "co-1",
            applicantUserId: "u-1",
            handledByUserId: "u-1",
            companyEntityNameSnapshot: "建工总公司",
            paymentSubjectNameSnapshot: null,
            payeeNameSnapshot: "李四",
            applicantNameSnapshot: "李四",
            requestedAmountCents: 30_000n,
            companyPayableAmountCents: 0n,
            fundedAmountCents: 0n,
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) }
    };

    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: now,
          moneyComplete: true,
          sourceReferenceTotals: []
        })
      })
    );

    const result = await service.list("finance-1", { view: "all" });
    expect(maxInFlight).toBe(1);
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "FK-01",
          summaryTags: ["表内", "材料采购", "结算付款"]
        }),
        expect.objectContaining({
          code: "LXFK-01",
          reason: "零星材料采购付款",
          purchaserName: "采购员老李",
          materialSummary: "沥青、碎石等3项",
          invoiceSummary: "专票 13%",
          summaryTags: ["专票 13%", "沥青、碎石等3项"]
        }),
        expect.objectContaining({
          code: "BX-HQ-01",
          invoiceSummary: "有发票（3张）",
          summaryTags: ["公司日常", "有发票（3张）", "差旅费"]
        }),
        expect.objectContaining({
          code: "LXFY-01",
          invoiceSummary: "含无票明细",
          summaryTags: ["含无票明细", "现场清理"]
        }),
        expect.objectContaining({
          code: "JK-HQ-01",
          summaryTags: ["公司日常"]
        })
      ])
    );
  });

  it("excludes contract PaymentRequests with remainingWithdrawnCents != null from pending/partial queues, counts, and canRecordPayment (including when moneyComplete is false or missing voucher)", async () => {
    const now = new Date("2026-12-28T04:00:00.000Z");
    const allPayments = [
      {
        id: "pay-withdrawn-partial",
        code: "FK-WD-PART",
        projectId: "project-1",
        settlementId: null,
        sourceType: "settlement",
        status: "partially_paid",
        requestedAmountCents: 100_000n,
        approvedAmountCents: 100_000n,
        paidAmountCents: 40_000n,
        remainingWithdrawnCents: 60_000n,
        createdAt: now,
        updatedAt: now
      },
      {
        id: "pay-withdrawn-unpaid",
        code: "FK-WD-UNPAID",
        projectId: "project-1",
        settlementId: null,
        sourceType: "settlement",
        status: "approved_pending_payment",
        requestedAmountCents: 50_000n,
        approvedAmountCents: 50_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: 50_000n,
        createdAt: now,
        updatedAt: now
      },
      {
        id: "pay-withdrawn-missing-voucher",
        code: "FK-WD-NV",
        projectId: "project-1",
        settlementId: null,
        sourceType: "settlement",
        status: "partially_paid",
        requestedAmountCents: 80_000n,
        approvedAmountCents: 80_000n,
        paidAmountCents: 30_000n,
        remainingWithdrawnCents: 50_000n,
        createdAt: now,
        updatedAt: now
      },
      {
        id: "pay-active-partial",
        code: "FK-ACTIVE-PART",
        projectId: "project-1",
        settlementId: null,
        sourceType: "settlement",
        status: "partially_paid",
        requestedAmountCents: 90_000n,
        approvedAmountCents: 90_000n,
        paidAmountCents: 20_000n,
        remainingWithdrawnCents: null,
        createdAt: now,
        updatedAt: now
      }
    ];
    const tx = {
      ...prisma,
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JG-001", name: "示范项目" }]) },
      paymentRequest: {
        findMany: jest.fn().mockImplementation(async (args: { where: { status?: string | { in?: string[] }; id?: { in?: string[] }; remainingWithdrawnCents?: null } }) =>
          allPayments.filter((row) => {
            if (args.where.remainingWithdrawnCents === null && row.remainingWithdrawnCents != null) return false;
            if (args.where.id?.in && !args.where.id.in.includes(row.id)) return false;
            if (typeof args.where.status === "string" && row.status !== args.where.status) return false;
            if (args.where.status && typeof args.where.status === "object" && args.where.status.in && !args.where.status.in.includes(row.status)) {
              return false;
            }
            return true;
          })
        )
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exec-wd-part", paymentRequestId: "pay-withdrawn-partial", amountCents: 40_000n, paidAt: now, voucherFileId: "file-active" },
          { id: "exec-wd-nv", paymentRequestId: "pay-withdrawn-missing-voucher", amountCents: 30_000n, paidAt: now, voucherFileId: null },
          { id: "exec-active", paymentRequestId: "pay-active-partial", amountCents: 20_000n, paidAt: now, voucherFileId: "file-active" }
        ])
      },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([{ id: "file-active" }]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    let moneyComplete = true;
    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: now,
          moneyComplete,
          sourceReferenceTotals: []
        })
      })
    );
    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: [
        "pay-withdrawn-partial",
        "pay-withdrawn-unpaid",
        "pay-withdrawn-missing-voucher",
        "pay-active-partial"
      ],
      spotPaymentIds: [],
      executionCapabilities: {
        isPublicCashCustodian: false,
        needsPublicCashCustodianSetup: false,
        hasGlobalFinanceStaff: true,
        financeStaffProjectIds: ["project-1"],
        executableContractPaymentProjectIds: ["project-1"]
      }
    });

    const all = await service.list("finance-1", { view: "all", source: "contract_payment" });
    expect(tx.paymentRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({
        approvedAmountCents: true,
        remainingWithdrawnCents: true
      })
    }));
    const byCode = new Map(all.items.map((item) => [item.code, item]));
    expect(byCode.get("FK-WD-PART")).toMatchObject({
      requestedAmountCents: "100000",
      paidAmountCents: "40000",
      remainingAmountCents: "0",
      canRecordPayment: false,
      pendingMyAction: false,
      statusLabel: "余款已撤回"
    });
    expect(byCode.get("FK-WD-PART")?.currentHandlerSubtitle).toBeUndefined();
    expect(byCode.get("FK-WD-UNPAID")).toMatchObject({
      requestedAmountCents: "50000",
      paidAmountCents: "0",
      remainingAmountCents: "0",
      canRecordPayment: false,
      pendingMyAction: false,
      statusLabel: "余款已撤回"
    });
    expect(byCode.get("FK-WD-NV")).toMatchObject({
      remainingAmountCents: "0",
      canRecordPayment: false,
      pendingEvidence: true,
      pendingMyAction: false,
      statusLabel: "待补凭证",
      currentHandlerSubtitle: "待补凭证"
    });
    expect(byCode.get("FK-ACTIVE-PART")).toMatchObject({
      remainingAmountCents: "70000",
      canRecordPayment: true,
      pendingMyAction: true,
      statusLabel: "部分支付"
    });
    expect(all.viewCounts).toMatchObject({
      all: 4,
      pending_action: 1,
      pending_funds: 1,
      partial_payment: 1,
      pending_evidence: 1,
      completed: 2
    });

    const pendingFunds = await service.list("finance-1", { view: "pending_funds", source: "contract_payment" });
    expect(pendingFunds.items.map((item) => item.code)).toEqual(["FK-ACTIVE-PART"]);
    expect(tx.paymentRequest.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ remainingWithdrawnCents: null })
    }));

    const partialPayment = await service.list("finance-1", { view: "partial_payment", source: "contract_payment" });
    expect(partialPayment.items.map((item) => item.code)).toEqual(["FK-ACTIVE-PART"]);
    expect(tx.paymentRequest.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ remainingWithdrawnCents: null })
    }));

    const pendingAction = await service.list("finance-1", { view: "pending_action", source: "contract_payment" });
    expect(pendingAction.items.map((item) => item.code)).toEqual(["FK-ACTIVE-PART"]);

    const pendingEvidence = await service.list("finance-1", { view: "pending_evidence", source: "contract_payment" });
    expect(pendingEvidence.items.map((item) => item.code)).toEqual(["FK-WD-NV"]);

    // Verify moneyComplete=false still forces withdrawn remainder to remaining=0 and excludes it from pending queues.
    moneyComplete = false;
    const incompleteAll = await service.list("finance-1", { view: "all", source: "contract_payment" });
    const incompleteByCode = new Map(incompleteAll.items.map((item) => [item.code, item]));
    expect(incompleteByCode.get("FK-WD-UNPAID")).toMatchObject({
      paidAmountCents: null,
      remainingAmountCents: "0",
      canRecordPayment: false,
      statusLabel: "余款已撤回"
    });
    expect(incompleteAll.viewCounts).toMatchObject({
      all: 4,
      pending_funds: 1,
      partial_payment: 1
    });

    const countSql = tx.$queryRaw.mock.calls
      .map(([query]) => (query as { strings: readonly string[] }).strings.join(" "))
      .find((sql) => sql.includes("normalized AS"))!;
    expect(countSql).toContain('WHEN payment."remainingWithdrawnCents" IS NOT NULL THEN 0::bigint');
    expect(countSql).toContain('COALESCE(payment."approvedAmountCents", payment."requestedAmountCents")');
    expect(countSql).toContain('payment."remainingWithdrawnCents" IS NULL');
    expect(countSql).toContain('NOT "remainderWithdrawn"');
    expect(countSql).toMatch(/NOT "remainderWithdrawn"\s+AND remaining IS DISTINCT FROM 0\s+AND status IN \('partially_paid', 'partially_disbursed'\)/);
  });

  it("uses approvedAmountCents ?? requestedAmountCents as the contract payment effective payable target across remaining, canRecordPayment, and completed view", async () => {
    const now = new Date("2026-12-28T05:00:00.000Z");
    const tx = {
      ...prisma,
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JG-001", name: "示范项目" }]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-reduced-open",
            code: "FK-REDUCED-OPEN",
            projectId: "project-1",
            settlementId: null,
            sourceType: "settlement",
            status: "partially_paid",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 75_000n,
            paidAmountCents: 30_000n,
            remainingWithdrawnCents: null,
            createdAt: now,
            updatedAt: now
          },
          {
            id: "pay-reduced-paid",
            code: "FK-REDUCED-PAID",
            projectId: "project-1",
            settlementId: null,
            sourceType: "settlement",
            status: "paid",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 75_000n,
            paidAmountCents: 75_000n,
            remainingWithdrawnCents: null,
            createdAt: now,
            updatedAt: now
          },
          {
            id: "pay-reduced-partial-full",
            code: "FK-REDUCED-ZERO",
            projectId: "project-1",
            settlementId: null,
            sourceType: "settlement",
            status: "partially_paid",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 60_000n,
            paidAmountCents: 60_000n,
            remainingWithdrawnCents: null,
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exec-open", paymentRequestId: "pay-reduced-open", amountCents: 30_000n, paidAt: now, voucherFileId: "file-active" },
          { id: "exec-paid", paymentRequestId: "pay-reduced-paid", amountCents: 75_000n, paidAt: now, voucherFileId: "file-active" },
          { id: "exec-zero", paymentRequestId: "pay-reduced-partial-full", amountCents: 60_000n, paidAt: now, voucherFileId: "file-active" }
        ])
      },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([{ id: "file-active" }]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: now,
          moneyComplete: true,
          sourceReferenceTotals: []
        })
      })
    );
    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: [],
      spotPaymentIds: [],
      executionCapabilities: {
        isPublicCashCustodian: false,
        needsPublicCashCustodianSetup: false,
        hasGlobalFinanceStaff: true,
        financeStaffProjectIds: ["project-1"],
        executableContractPaymentProjectIds: ["project-1"]
      }
    });

    const all = await service.list("finance-1", { view: "all", source: "contract_payment" });
    const byCode = new Map(all.items.map((item) => [item.code, item]));
    expect(byCode.get("FK-REDUCED-OPEN")).toMatchObject({
      requestedAmountCents: "75000",
      paidAmountCents: "30000",
      remainingAmountCents: "45000",
      canRecordPayment: true,
      statusLabel: "部分支付"
    });
    expect(byCode.get("FK-REDUCED-PAID")).toMatchObject({
      requestedAmountCents: "75000",
      paidAmountCents: "75000",
      remainingAmountCents: "0",
      canRecordPayment: false,
      statusLabel: "已完成"
    });
    expect(byCode.get("FK-REDUCED-ZERO")).toMatchObject({
      requestedAmountCents: "60000",
      paidAmountCents: "60000",
      remainingAmountCents: "0",
      canRecordPayment: false
    });
    expect(all.viewCounts).toMatchObject({
      all: 3,
      pending_funds: 1,
      partial_payment: 1,
      completed: 1
    });

    const completed = await service.list("finance-1", { view: "completed", source: "contract_payment" });
    expect(completed.items.map((item) => item.code)).toEqual(["FK-REDUCED-PAID"]);
  });

  it("reduces SpotProcurementPayment remaining by canceledCompanyPaymentAmountCents and excludes fully canceled or zero-remaining rows from pending/partial queues and canRecordPayment", async () => {
    const now = new Date("2026-12-28T06:00:00.000Z");
    const spotRows = [
      {
        id: "spot-part-cancel",
        code: "LS-PART-CANCEL",
        projectId: "project-1",
        procurementId: "proc-1",
        procurementVersionId: "ver-1",
        status: "partially_paid",
        createdAt: now,
        updatedAt: now,
        companyPaymentAmountCents: 50_000n,
        canceledCompanyPaymentAmountCents: 20_000n,
        invalidatedAt: null,
        paymentNote: "部分取消仍待付",
        payeeNameSnapshot: "供应商甲",
        payerCompanyNameSnapshot: "建工",
        payerAccountKind: "company"
      },
      {
        id: "spot-cancel-settled",
        code: "LS-CANCEL-PAID-UP",
        projectId: "project-1",
        procurementId: "proc-2",
        procurementVersionId: "ver-2",
        status: "partially_paid",
        createdAt: now,
        updatedAt: now,
        companyPaymentAmountCents: 50_000n,
        canceledCompanyPaymentAmountCents: 20_000n,
        invalidatedAt: null,
        paymentNote: "部分取消后已付清公司款",
        payeeNameSnapshot: "供应商乙",
        payerCompanyNameSnapshot: "建工",
        payerAccountKind: "company"
      },
      {
        id: "spot-full-cancel",
        code: "LS-FULL-CANCEL",
        projectId: "project-1",
        procurementId: "proc-3",
        procurementVersionId: "ver-3",
        status: "approved_pending_payment",
        createdAt: now,
        updatedAt: now,
        companyPaymentAmountCents: 40_000n,
        canceledCompanyPaymentAmountCents: 40_000n,
        invalidatedAt: null,
        paymentNote: "全部取消公司付款",
        payeeNameSnapshot: "供应商丙",
        payerCompanyNameSnapshot: "建工",
        payerAccountKind: "company"
      },
      {
        id: "spot-cancel-completed",
        code: "LS-CANCEL-DONE",
        projectId: "project-1",
        procurementId: "proc-4",
        procurementVersionId: "ver-4",
        status: "paid",
        createdAt: now,
        updatedAt: now,
        companyPaymentAmountCents: 50_000n,
        canceledCompanyPaymentAmountCents: 20_000n,
        invalidatedAt: null,
        paymentNote: "部分取消且已付清",
        payeeNameSnapshot: "供应商丁",
        payerCompanyNameSnapshot: "建工",
        payerAccountKind: "company"
      }
    ];
    const tx = {
      ...prisma,
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JG-001", name: "示范项目" }]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue(spotRows) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    let moneyComplete = true;
    const totals = [
      { sourceReferenceId: "spot-part-cancel", confirmedProjectOutflowCents: "10000" },
      { sourceReferenceId: "spot-cancel-settled", confirmedProjectOutflowCents: "30000" },
      { sourceReferenceId: "spot-cancel-completed", confirmedProjectOutflowCents: "30000" }
    ];
    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete },
        sourceReferenceTotals: moneyComplete ? totals : [],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: now,
          moneyComplete,
          sourceReferenceTotals: moneyComplete ? totals : []
        })
      })
    );
    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: [],
      spotPaymentIds: ["spot-part-cancel", "spot-cancel-settled", "spot-full-cancel"],
      executionCapabilities: {
        isPublicCashCustodian: false,
        needsPublicCashCustodianSetup: false,
        hasGlobalFinanceStaff: true,
        financeStaffProjectIds: ["project-1"],
        executableContractPaymentProjectIds: ["project-1"]
      }
    });

    const all = await service.list("finance-1", { view: "all", source: "spot_procurement_payment" });
    expect(tx.spotProcurementPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ invalidatedAt: null }),
      select: expect.objectContaining({
        canceledCompanyPaymentAmountCents: true,
        invalidatedAt: true
      })
    }));
    const byCode = new Map(all.items.map((item) => [item.code, item]));
    expect(byCode.get("LS-PART-CANCEL")).toMatchObject({
      requestedAmountCents: "30000",
      paidAmountCents: "10000",
      remainingAmountCents: "20000",
      canRecordPayment: true,
      pendingMyAction: true
    });
    expect(byCode.get("LS-CANCEL-PAID-UP")).toMatchObject({
      requestedAmountCents: "30000",
      paidAmountCents: "30000",
      remainingAmountCents: "0",
      canRecordPayment: false,
      pendingMyAction: false
    });
    expect(byCode.get("LS-FULL-CANCEL")).toMatchObject({
      requestedAmountCents: "0",
      paidAmountCents: "0",
      remainingAmountCents: "0",
      canRecordPayment: false,
      pendingMyAction: false
    });
    expect(byCode.get("LS-CANCEL-DONE")).toMatchObject({
      requestedAmountCents: "30000",
      paidAmountCents: "30000",
      remainingAmountCents: "0",
      canRecordPayment: false,
      statusLabel: "已完成"
    });
    expect(all.viewCounts).toMatchObject({
      all: 4,
      pending_action: 1,
      pending_funds: 1,
      partial_payment: 1,
      completed: 1
    });

    const pendingFunds = await service.list("finance-1", { view: "pending_funds", source: "spot_procurement_payment" });
    expect(pendingFunds.items.map((item) => item.code)).toEqual(["LS-PART-CANCEL"]);

    const partialPayment = await service.list("finance-1", { view: "partial_payment", source: "spot_procurement_payment" });
    expect(partialPayment.items.map((item) => item.code)).toEqual(["LS-PART-CANCEL"]);

    const pendingAction = await service.list("finance-1", { view: "pending_action", source: "spot_procurement_payment" });
    expect(pendingAction.items.map((item) => item.code)).toEqual(["LS-PART-CANCEL"]);

    const completed = await service.list("finance-1", { view: "completed", source: "spot_procurement_payment" });
    expect(completed.items.map((item) => item.code)).toEqual(["LS-CANCEL-DONE"]);

    // Even with moneyComplete=false, a 100%-canceled spot payment must remain excluded with remaining="0" and canRecordPayment=false.
    moneyComplete = false;
    const incomplete = await service.list("finance-1", { view: "all", source: "spot_procurement_payment" });
    const incompleteFullCancel = incomplete.items.find((item) => item.code === "LS-FULL-CANCEL");
    expect(incompleteFullCancel).toMatchObject({
      requestedAmountCents: "0",
      paidAmountCents: null,
      remainingAmountCents: "0",
      canRecordPayment: false
    });

    const countSql = tx.$queryRaw.mock.calls
      .map(([query]) => (query as { strings: readonly string[] }).strings.join(" "))
      .find((sql) => sql.includes("normalized AS"))!;
    expect(countSql).toContain('GREATEST(payment."companyPaymentAmountCents" - COALESCE(payment."canceledCompanyPaymentAmountCents", 0), 0)');
  });

  it("completely excludes invalidated SpotProcurementPayment rows across Prisma queries, TS projection, and all raw SQL views", async () => {
    const now = new Date("2026-12-28T07:00:00.000Z");
    const tx = {
      ...prisma,
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JG-001", name: "示范项目" }]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-invalidated",
            code: "LS-INVALID",
            projectId: "project-1",
            procurementId: "proc-1",
            procurementVersionId: "ver-1",
            status: "approved_pending_payment",
            createdAt: now,
            updatedAt: now,
            companyPaymentAmountCents: 60_000n,
            canceledCompanyPaymentAmountCents: 0n,
            invalidatedAt: new Date("2026-12-27T12:00:00.000Z"),
            paymentNote: "已软失效零采付款",
            payeeNameSnapshot: "供应商甲",
            payerCompanyNameSnapshot: "建工",
            payerAccountKind: "company"
          },
          {
            id: "spot-valid",
            code: "LS-VALID",
            projectId: "project-1",
            procurementId: "proc-2",
            procurementVersionId: "ver-2",
            status: "approved_pending_payment",
            createdAt: now,
            updatedAt: now,
            companyPaymentAmountCents: 30_000n,
            canceledCompanyPaymentAmountCents: 0n,
            invalidatedAt: null,
            paymentNote: "有效零采付款",
            payeeNameSnapshot: "供应商乙",
            payerCompanyNameSnapshot: "建工",
            payerAccountKind: "company"
          }
        ])
      },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: now,
          moneyComplete: true,
          sourceReferenceTotals: []
        })
      })
    );
    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: [],
      spotPaymentIds: ["spot-invalidated", "spot-valid"],
      executionCapabilities: {
        isPublicCashCustodian: false,
        needsPublicCashCustodianSetup: false,
        hasGlobalFinanceStaff: true,
        financeStaffProjectIds: ["project-1"],
        executableContractPaymentProjectIds: ["project-1"]
      }
    });

    const all = await service.list("finance-1", { view: "all", source: "spot_procurement_payment" });
    expect(all.items.map((item) => item.code)).toEqual(["LS-VALID"]);
    expect(all.viewCounts).toMatchObject({ all: 1, pending_funds: 1, pending_action: 1 });
    expect(all.sourceCounts).toMatchObject({ spot_procurement_payment: 1 });
    expect(tx.spotProcurementPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ invalidatedAt: null })
    }));

    // Trigger narrow SQL queries for pending_refund and pending_evidence to inspect their SQL filters too.
    await service.list("finance-1", { view: "pending_refund", source: "spot_procurement_payment" });
    await service.list("finance-1", { view: "pending_evidence", source: "spot_procurement_payment" });

    const rawSqlQueries = tx.$queryRaw.mock.calls.map(([query]) =>
      (query as { strings: readonly string[] }).strings.join(" ")
    );
    const countSql = rawSqlQueries.find((sql) => sql.includes("normalized AS"))!;
    // All 3 SpotProcurementPayment references inside countFundsViewsInTransaction (ranked_refund_payments, evidence_payments, normalized) filter invalidatedAt IS NULL.
    expect(countSql.match(/FROM "SpotProcurementPayment" AS payment[\s\S]*?payment\."invalidatedAt" IS NULL/g)?.length).toBeGreaterThanOrEqual(1);
    const spotFromCount = (countSql.match(/FROM "SpotProcurementPayment" AS payment/g) ?? []).length;
    const spotJoinCount = (countSql.match(/JOIN "SpotProcurementPayment" AS payment/g) ?? []).length;
    const spotInvalidatedCount = (countSql.match(/payment\."invalidatedAt" IS NULL/g) ?? []).length;
    expect(spotFromCount).toBe(3);
    expect(spotInvalidatedCount).toBe(spotFromCount + spotJoinCount);

    const narrowQueries = rawSqlQueries.filter(
      (sql) => !sql.includes("normalized AS") && sql.includes('FROM "SpotProcurementPayment" AS payment')
    );
    expect(narrowQueries.length).toBeGreaterThanOrEqual(2);
    for (const narrowSql of narrowQueries) {
      expect(narrowSql).toContain('payment."invalidatedAt" IS NULL');
    }
  });

  it("B2: keeps JS completed view and viewCounts symmetric with SQL by placing closed-short/voided contract payments into completed so all === sum of disjoint tabs", async () => {
    const now = new Date("2026-12-28T08:00:00.000Z");
    const tx = {
      ...prisma,
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-global-finance" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-global-finance", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "project-1", code: "JG-001", name: "示范项目" }]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-wd-synthetic-paid",
            code: "FK-WD-PAID",
            projectId: "project-1",
            settlementId: null,
            sourceType: "settlement",
            status: "partially_paid",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            paidAmountCents: 60_000n,
            remainingWithdrawnCents: 40_000n,
            remainingVoidedAt: now,
            remainingVoidReason: "按实短结作废余款",
            createdAt: now,
            updatedAt: now
          },
          {
            id: "pay-void-zero",
            code: "FK-VOID-ZERO",
            projectId: "project-1",
            settlementId: null,
            sourceType: "settlement",
            status: "approved_pending_payment",
            requestedAmountCents: 50_000n,
            approvedAmountCents: 50_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: 50_000n,
            remainingVoidedAt: now,
            remainingVoidReason: "整单作废",
            createdAt: now,
            updatedAt: now
          },
          {
            id: "pay-normal-paid",
            code: "FK-NORMAL-PAID",
            projectId: "project-1",
            settlementId: null,
            sourceType: "settlement",
            status: "paid",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            paidAmountCents: 100_000n,
            remainingWithdrawnCents: null,
            remainingVoidedAt: null,
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exec-wd-paid", paymentRequestId: "pay-wd-synthetic-paid", amountCents: 60_000n, paidAt: now, voucherFileId: "file-active" },
          { id: "exec-normal-paid", paymentRequestId: "pay-normal-paid", amountCents: 100_000n, paidAt: now, voucherFileId: "file-active" }
        ])
      },
      registeredPaymentVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionCorrection: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([{ id: "file-active" }]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };

    operatingProjection.readFundsCompatibilitySnapshot.mockImplementation(
      async (_actorUserId, _input, readAdditional) => ({
        integrity: { moneyComplete: true },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["project-1"], {
          readAt: now,
          moneyComplete: true,
          sourceReferenceTotals: []
        })
      })
    );
    me.getFundsPendingBusinessIdsInTransaction.mockResolvedValue({
      contractPaymentIds: [],
      spotPaymentIds: [],
      executionCapabilities: {
        isPublicCashCustodian: false,
        needsPublicCashCustodianSetup: false,
        hasGlobalFinanceStaff: true,
        financeStaffProjectIds: ["project-1"],
        executableContractPaymentProjectIds: ["project-1"]
      }
    });

    const all = await service.list("finance-1", { view: "all", source: "contract_payment" });
    expect(all.viewCounts).toMatchObject({ all: 3, completed: 3, pending_funds: 0, partial_payment: 0 });
    expect(all.items.find((item) => item.code === "FK-WD-PAID")).toMatchObject({
      remainingAmountCents: "0",
      statusLabel: "已作废未付余款",
      canRecordPayment: false
    });
    expect(all.items.find((item) => item.code === "FK-VOID-ZERO")).toMatchObject({
      remainingAmountCents: "0",
      statusLabel: "已整单作废",
      canRecordPayment: false
    });

    const completed = await service.list("finance-1", { view: "completed", source: "contract_payment" });
    expect(completed.items.map((item) => item.code).sort()).toEqual([
      "FK-NORMAL-PAID",
      "FK-VOID-ZERO",
      "FK-WD-PAID"
    ]);
  });

  it("B3: retains loan-offset reimbursements whose remaining cash payable was voided to 0 (offset_completed) in all & completed views (JS + SQL)", async () => {
    const now = new Date("2026-12-29T08:00:00.000Z");
    prisma.project.findMany.mockResolvedValue([{ id: "project-1", code: "JG-001", name: "科技园" }]);
    prisma.paymentRequest.findMany.mockResolvedValue([]);
    prisma.spotProcurementPayment.findMany.mockResolvedValue([]);
    prisma.spotProcurementDiscrepancy.findMany.mockResolvedValue([]);
    prisma.spotProcurementPaymentExecution.findMany.mockResolvedValue([]);
    prisma.expenseClaim.findMany.mockResolvedValue([
      {
        id: "bx-offset-void-1",
        code: "BX-OFFSET-VOID-001",
        claimType: "reimbursement",
        loanFundingChannel: null,
        paymentSubject: "company",
        status: "offset_completed",
        projectId: null,
        reason: "报销1000冲借款400作废未付600",
        companyEntityNameSnapshot: "建工主体",
        paymentSubjectNameSnapshot: "建工主体",
        payeeNameSnapshot: "赵报销",
        requestedAmountCents: 100_000n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 60_000n,
        closedShortReason: "未付600元差额作废",
        createdAt: now,
        updatedAt: now
      }
    ]);

    const completed = await service.list("finance-1", { view: "completed" });
    expect(completed.viewCounts.all).toBe(1);
    expect(completed.viewCounts.completed).toBe(1);
    expect(completed.items).toEqual([
      expect.objectContaining({
        id: "bx-offset-void-1",
        code: "BX-OFFSET-VOID-001",
        status: "offset_completed",
        remainingAmountCents: "0",
        voidedRemainingAmountCents: "60000"
      })
    ]);

    const countSql = prisma.$queryRaw.mock.calls
      .map(([query]) => (query as { strings?: readonly string[] })?.strings?.join(" ") ?? "")
      .find((sql) => sql.includes('FROM "ExpenseClaim" AS claim'));
    expect(countSql).toContain("claim.status = 'offset_completed'");
    expect(countSql).toContain('claim."voidedRemainingAmountCents"');
  });

  it("includes short-closed loans in completed view with 0 remaining and populates voidedRemainingAmountCents/closedShortReason", async () => {
    const now = new Date("2026-12-29T08:00:00.000Z");
    prisma.project.findMany.mockResolvedValue([{ id: "project-1", code: "JG-001", name: "科技园" }]);
    prisma.paymentRequest.findMany.mockResolvedValue([]);
    prisma.spotProcurementPayment.findMany.mockResolvedValue([]);
    prisma.spotProcurementDiscrepancy.findMany.mockResolvedValue([]);
    prisma.spotProcurementPaymentExecution.findMany.mockResolvedValue([]);
    prisma.expenseClaim.findMany.mockResolvedValue([
      {
        id: "loan-short-1",
        code: "JK-SHORT-001",
        claimType: "loan",
        loanFundingChannel: "public_cash",
        paymentSubject: null,
        status: "disbursed",
        projectId: "project-1",
        reason: "现场临时周转",
        companyEntityNameSnapshot: null,
        paymentSubjectNameSnapshot: null,
        payeeNameSnapshot: "王经办",
        requestedAmountCents: 100_000n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 40_000n,
        voidedRemainingAmountCents: 60_000n,
        closedShortReason: "实际仅需 400 元，余款作废",
        createdAt: now,
        updatedAt: now
      },
      {
        id: "bx-short-1",
        code: "BX-SHORT-001",
        claimType: "reimbursement",
        loanFundingChannel: null,
        paymentSubject: "company",
        status: "paid",
        projectId: null,
        reason: "差旅按实结清",
        companyEntityNameSnapshot: "建工主体",
        paymentSubjectNameSnapshot: "建工主体",
        payeeNameSnapshot: "李报销",
        requestedAmountCents: 80_000n,
        companyPayableAmountCents: 50_000n,
        fundedAmountCents: 50_000n,
        voidedRemainingAmountCents: 30_000n,
        closedShortReason: "余款不再补付",
        createdAt: now,
        updatedAt: now
      }
    ]);

    const completed = await service.list("finance-1", { view: "completed" });
    expect(completed.viewCounts.completed).toBe(2);
    expect(completed.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "loan-short-1",
          code: "JK-SHORT-001",
          source: "loan_disbursement",
          requestedAmountCents: "40000",
          paidAmountCents: "40000",
          remainingAmountCents: "0",
          statusLabel: "已完成",
          voidedRemainingAmountCents: "60000",
          closedShortReason: "实际仅需 400 元，余款作废"
        }),
        expect.objectContaining({
          id: "bx-short-1",
          code: "BX-SHORT-001",
          requestedAmountCents: "50000",
          paidAmountCents: "50000",
          remainingAmountCents: "0",
          statusLabel: "已完成",
          voidedRemainingAmountCents: "30000",
          closedShortReason: "余款不再补付"
        })
      ])
    );
  });

  it("derives comprehensive_director canSetPaymentPriority from structured funding channels (including public-cash loans)", async () => {
    const now = new Date("2026-12-29T08:00:00.000Z");
    prisma.userPosition.findMany.mockImplementation(async ({ where }: { where: { projectId: unknown } }) =>
      where.projectId === null ? [{ positionId: "pos-comprehensive" }] : []
    );
    prisma.position.findMany.mockResolvedValue([{ id: "pos-comprehensive", key: "comprehensive_director" }]);
    prisma.project.findMany.mockResolvedValue([{ id: "project-1", code: "JG-001", name: "科技园" }]);
    prisma.paymentRequest.findMany.mockResolvedValue([
      {
        id: "pay-comp-1",
        code: "FK-COMP-001",
        projectId: "project-1",
        settlementId: "s-1",
        sourceType: "settlement",
        paymentSubjectType: "our_company",
        status: "approved_pending_payment",
        requestedAmountCents: 10000n,
        approvedAmountCents: 10000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null,
        createdAt: now,
        updatedAt: now
      }
    ]);
    prisma.spotProcurementPayment.findMany.mockResolvedValue([
      {
        id: "spot-cash-1",
        code: "LS-CASH-001",
        projectId: "project-1",
        procurementId: "p-1",
        procurementVersionId: "v-1",
        status: "approved_pending_payment",
        createdAt: now,
        companyPaymentAmountCents: 5000n,
        canceledCompanyPaymentAmountCents: 0n,
        paymentNote: "现金采购",
        payeeNameSnapshot: "五金店",
        payerCompanyNameSnapshot: "综合部零用现金",
        payerAccountKind: "public_cash",
        updatedAt: now
      },
      {
        id: "spot-pending-1",
        code: "LS-PEND-001",
        projectId: "project-1",
        procurementId: "p-2",
        procurementVersionId: "v-2",
        status: "approved_pending_payment",
        createdAt: now,
        companyPaymentAmountCents: 5000n,
        canceledCompanyPaymentAmountCents: 0n,
        paymentNote: "待定渠道",
        payeeNameSnapshot: "建材店",
        payerCompanyNameSnapshot: null,
        payerAccountKind: null,
        updatedAt: now
      }
    ]);
    prisma.spotProcurementDiscrepancy.findMany.mockResolvedValue([]);
    prisma.spotProcurementPaymentExecution.findMany.mockResolvedValue([]);
    prisma.expenseClaim.findMany.mockResolvedValue([
      {
        id: "loan-cash-1",
        code: "JK-CASH-001",
        claimType: "loan",
        loanFundingChannel: "public_cash",
        paymentSubject: null,
        status: "approved_pending_disbursement",
        projectId: "project-1",
        reason: "公共现金借款",
        companyEntityNameSnapshot: null,
        paymentSubjectNameSnapshot: null,
        payeeNameSnapshot: "张工",
        requestedAmountCents: 20000n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 0n,
        createdAt: now,
        updatedAt: now
      },
      {
        id: "loan-comp-1",
        code: "JK-COMP-001",
        claimType: "loan",
        loanFundingChannel: "company",
        paymentSubject: null,
        status: "approved_pending_disbursement",
        projectId: "project-1",
        reason: "公司户借款",
        companyEntityNameSnapshot: "建工总公司",
        paymentSubjectNameSnapshot: null,
        payeeNameSnapshot: "李工",
        requestedAmountCents: 20000n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 0n,
        createdAt: now,
        updatedAt: now
      },
      {
        id: "bx-cash-1",
        code: "BX-CASH-001",
        claimType: "reimbursement",
        loanFundingChannel: null,
        paymentSubject: "public_cash",
        status: "approved_pending_payment",
        projectId: null,
        reason: "公共现金报销",
        companyEntityNameSnapshot: null,
        paymentSubjectNameSnapshot: "公共现金（综合部零用）",
        payeeNameSnapshot: "赵员工",
        requestedAmountCents: 6000n,
        companyPayableAmountCents: 6000n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 0n,
        createdAt: now,
        updatedAt: now
      },
      {
        id: "bx-undecided-1",
        code: "BX-UND-001",
        claimType: "reimbursement",
        loanFundingChannel: null,
        paymentSubject: "undecided",
        status: "approved_pending_payment",
        projectId: null,
        reason: "未指定主体报销",
        companyEntityNameSnapshot: "建工总公司",
        paymentSubjectNameSnapshot: null,
        payeeNameSnapshot: "钱员工",
        requestedAmountCents: 6000n,
        companyPayableAmountCents: 6000n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 0n,
        createdAt: now,
        updatedAt: now
      }
    ]);

    const result = await service.list("comprehensive-1", { view: "pending_funds" });
    const byId = new Map(result.items.map((row) => [row.id, row]));

    expect(byId.get("loan-cash-1")?.canSetPaymentPriority).toBe(true);
    expect(byId.get("bx-cash-1")?.canSetPaymentPriority).toBe(true);
    expect(byId.get("spot-cash-1")?.canSetPaymentPriority).toBe(true);

    expect(byId.get("loan-comp-1")?.canSetPaymentPriority).toBe(false);
    expect(byId.get("bx-undecided-1")?.canSetPaymentPriority).toBe(false);
    expect(byId.get("spot-pending-1")?.canSetPaymentPriority).toBe(false);
    expect(byId.get("pay-comp-1")?.canSetPaymentPriority).toBe(false);
  });

  it("P1-2: aligns ExpenseClaim SQL fast-path remaining=0 when requested<=0 under moneyComplete=false", async () => {
    const capturedSqls: string[] = [];
    const now = new Date("2026-12-30T00:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn(async (sqlObj: { strings?: readonly string[]; sql?: string }) => {
        const text = Array.isArray(sqlObj?.strings) ? sqlObj.strings.join("?") : String(sqlObj?.sql ?? "");
        capturedSqls.push(text);
        if (text.includes('AS "all"')) {
          return [{
            all: 2n, pending_action: 0n, in_progress: 0n, pending_funds: 0n, partial_payment: 0n,
            pending_refund: 0n, pending_evidence: 0n, completed: 1n,
            contract_payment: 0n, spot_procurement_payment: 0n,
            expense_reimbursement: 1n, incidental_expense: 0n, loan_disbursement: 1n
          }];
        }
        return [];
      }),
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", code: "XM-01", name: "项目一" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPayment: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecutionVoucher: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bx-offset-void",
            code: "BX-OFFSET-01",
            claimType: "reimbursement",
            loanFundingChannel: null,
            paymentSubject: "company_bank",
            status: "offset_completed",
            projectId: "p-1",
            reason: "冲销结清余款作废",
            companyEntityNameSnapshot: "甲公司",
            paymentSubjectNameSnapshot: "甲公司",
            payeeNameSnapshot: "张三",
            requestedAmountCents: 10000n,
            companyPayableAmountCents: 0n,
            fundedAmountCents: 0n,
            voidedRemainingAmountCents: 5000n,
            createdAt: now,
            updatedAt: now
          },
          {
            id: "loan-full-void",
            code: "ZZ-VOID-01",
            claimType: "loan",
            loanFundingChannel: "company_bank",
            paymentSubject: "company_bank",
            status: "approved_pending_disbursement",
            projectId: "p-1",
            reason: "整单作废借款",
            companyEntityNameSnapshot: "甲公司",
            paymentSubjectNameSnapshot: "甲公司",
            payeeNameSnapshot: "李四",
            requestedAmountCents: 8000n,
            companyPayableAmountCents: 0n,
            fundedAmountCents: 0n,
            voidedRemainingAmountCents: 8000n,
            createdAt: now,
            updatedAt: now
          }
        ])
      }
    };
    const localMe = {
      getFundsPendingBusinessIdsInTransaction: jest.fn().mockResolvedValue({
        contractPaymentIds: [],
        spotPaymentIds: []
      })
    };
    const localProjection = {
      readFundsCompatibilitySnapshot: jest.fn(async (_uid, _input, readAdditional) => ({
        integrity: { moneyComplete: false },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["p-1"], { readAt: now })
      }))
    };
    const localService = new FundsWorkbenchService(localMe as never, localProjection as never);

    const completedRes = await localService.list("u-fd", { view: "completed" });
    expect(completedRes.items.map((row) => row.id)).toEqual(["bx-offset-void"]);
    expect(completedRes.items[0]?.remainingAmountCents).toBe("0");

    const pendingRes = await localService.list("u-fd", { view: "pending_funds" });
    expect(pendingRes.items).toHaveLength(0);

    const countSql = capturedSqls.find((sql) => sql.includes('FROM "ExpenseClaim" AS claim'));
    expect(countSql).toBeDefined();
    expect(countSql).toContain(
      `WHEN (CASE WHEN claim."claimType" = 'loan' THEN claim."requestedAmountCents" - COALESCE(claim."voidedRemainingAmountCents", 0) ELSE claim."companyPayableAmountCents" END) <= 0`
    );
    expect(countSql).toContain("THEN 0::bigint");
  });

  it("P1-C #6/#7: computes paid/remaining for non-project incidental_expense, deducts refunds on non-project claims, and uses direct net executions for included_in_opening project expenses & spot procurements", async () => {
    const now = new Date("2026-12-30T08:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn(async (query: { strings: readonly string[] }) => {
        const text = query.strings.join(" ");
        if (text.includes('AS "all"')) {
          return [{
            all: 4n, pending_action: 0n, in_progress: 0n, pending_funds: 0n, partial_payment: 2n,
            pending_refund: 0n, pending_evidence: 0n, completed: 2n,
            contract_payment: 0n, spot_procurement_payment: 1n,
            expense_reimbursement: 1n, incidental_expense: 2n, loan_disbursement: 0n
          }];
        }
        if (text.includes('FROM "ExpenseClaimPaymentExecution"')) {
          // Project-scoped incidental_expense paid via included_in_opening (50,000 gross - 0 refund = 50,000)
          return [{ claimId: "inc-proj-open", paidCents: 50_000n }];
        }
        if (text.includes('FROM "PaymentExecutionRefund" AS ref') && text.includes('expense_claim_payment_execution')) {
          // Non-project reimbursement refunded 3,000
          return [{ claimId: "bx-nonproj-ref", refundedCents: 3_000n }];
        }
        if (text.includes('FROM "SpotProcurementPaymentExecution"')) {
          // Project-scoped spot procurement paid via included_in_opening (120,000 net)
          return [{ paymentId: "spot-proj-open", paidCents: 120_000n }];
        }
        return [];
      }),
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", code: "XM-01", name: "示范项目" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-fd" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-exec-1",
            paymentId: "spot-proj-open",
            amountCents: 120_000n,
            status: "confirmed",
            reversedAt: null
          }
        ])
      },
      spotProcurementPaymentExecutionVoucher: {
        findMany: jest.fn().mockResolvedValue([
          { paymentExecutionId: "spot-exec-1", fileId: "voucher-spot-1" }
        ])
      },
      expenseClaimPaymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          { id: "exp-exec-nonproj", expenseClaimId: "bx-nonproj-ref", amountCents: 10_000n },
          { id: "exp-exec-proj-open", expenseClaimId: "inc-proj-open", amountCents: 50_000n }
        ])
      },
      paymentExecutionRefund: {
        findMany: jest.fn().mockResolvedValue([
          { expenseClaimPaymentExecutionId: "exp-exec-nonproj", amountCents: 3_000n }
        ])
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "voucher-spot-1", storageStatus: "active", storageKey: "k/v1" }
        ])
      },
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "spot-proj-open",
            code: "LC-OPEN-01",
            projectId: "p-1",
            status: "paid",
            paymentSubject: "company_bank",
            companyEntityNameSnapshot: "甲公司",
            paymentSubjectNameSnapshot: "甲公司",
            supplierName: "五金供应商",
            purpose: "期初已含零星采购",
            amountCents: 120_000n,
            createdAt: now,
            updatedAt: now
          }
        ])
      },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          // Real prod hit: non-project incidental_expense LXFY-20261214-002 (63,122.78 / paid 63,122.76 -> remaining 0.02)
          {
            id: "lxfy-nonproj-part",
            code: "LXFY-20261214-002",
            claimType: "incidental_expense",
            loanFundingChannel: null,
            paymentSubject: "company_bank",
            status: "partially_paid",
            projectId: null,
            reason: "公司日常零星费用",
            companyEntityNameSnapshot: "甲公司",
            paymentSubjectNameSnapshot: "甲公司",
            payeeNameSnapshot: "供应商A",
            requestedAmountCents: 6_312_278n,
            companyPayableAmountCents: 6_312_278n,
            fundedAmountCents: 6_312_276n,
            voidedRemainingAmountCents: 0n,
            createdAt: now,
            updatedAt: now
          },
          // Non-project reimbursement with refund (10,000 funded - 3,000 refunded = 7,000 paid, 3,000 remaining)
          {
            id: "bx-nonproj-ref",
            code: "BX-NONPROJ-REF",
            claimType: "reimbursement",
            loanFundingChannel: null,
            paymentSubject: "company_bank",
            status: "partially_paid",
            projectId: null,
            reason: "公司日常报销含退款",
            companyEntityNameSnapshot: "甲公司",
            paymentSubjectNameSnapshot: "甲公司",
            payeeNameSnapshot: "员工B",
            requestedAmountCents: 10_000n,
            companyPayableAmountCents: 10_000n,
            fundedAmountCents: 10_000n,
            voidedRemainingAmountCents: 0n,
            createdAt: now,
            updatedAt: now
          },
          // Project-scoped incidental_expense paid via included_in_opening even with moneyComplete=false & empty sourceReferenceTotals
          {
            id: "inc-proj-open",
            code: "LXFY-PROJ-OPEN",
            claimType: "incidental_expense",
            loanFundingChannel: null,
            paymentSubject: "company_bank",
            status: "paid",
            projectId: "p-1",
            reason: "挂项目期初已含零星费用",
            companyEntityNameSnapshot: "甲公司",
            paymentSubjectNameSnapshot: "甲公司",
            payeeNameSnapshot: "供应商C",
            requestedAmountCents: 50_000n,
            companyPayableAmountCents: 50_000n,
            fundedAmountCents: 50_000n,
            voidedRemainingAmountCents: 0n,
            createdAt: now,
            updatedAt: now
          }
        ])
      }
    };
    const localMe = {
      getFundsPendingBusinessIdsInTransaction: jest.fn().mockResolvedValue({
        contractPaymentIds: [],
        spotPaymentIds: []
      })
    };
    const localProjection = {
      readFundsCompatibilitySnapshot: jest.fn(async (_uid, _input, readAdditional) => ({
        integrity: { moneyComplete: false },
        sourceReferenceTotals: [],
        additional: await readAdditional(tx, ["p-1"], { readAt: now, moneyComplete: false })
      }))
    };
    const localService = new FundsWorkbenchService(localMe as never, localProjection as never);

    const allRes = await localService.list("u-fd", { view: "all" });
    const byId = new Map(allRes.items.map((item) => [item.id, item]));
    expect(byId.get("lxfy-nonproj-part")).toMatchObject({
      paidAmountCents: "6312276",
      remainingAmountCents: "2",
      statusLabel: "部分支付"
    });
    expect(byId.get("bx-nonproj-ref")).toMatchObject({
      paidAmountCents: "7000",
      remainingAmountCents: "3000",
      statusLabel: "部分支付"
    });
    expect(byId.get("inc-proj-open")).toMatchObject({
      paidAmountCents: "50000",
      remainingAmountCents: "0",
      statusLabel: "已完成"
    });
    expect(byId.get("spot-proj-open")).toMatchObject({
      paidAmountCents: "120000",
      remainingAmountCents: "0",
      statusLabel: "已完成"
    });
  });
});
