import * as ExcelJS from "exceljs";
import { Reflector } from "@nestjs/core";
import { Prisma } from "@prisma/client";
import { PermissionGuard } from "../auth/guards/permission.guard";
import { Test } from "@nestjs/testing";
import { FileService } from "../file/file.service";
import { ExpenseClaimController } from "./expense-claim.controller";
import { createApiValidationPipe } from "../validation/api-validation";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { ExpenseClaimService } from "./expense-claim.service";
import { appendRegisteredOperationalPayment, readRegisteredOperationalPayment } from "../fund-account/registered-operational-payment";

jest.mock("../fund-account/registered-operational-payment", () => ({
  appendRegisteredOperationalPayment: jest.fn(),
  readRegisteredOperationalPayment: jest.fn().mockResolvedValue(null)
}));

function createHarness(options?: { roles?: string[]; claim?: Record<string, unknown>; approvalAssignments?: Array<{ userId: string; positionId: string; role: string }>; auth?: { confirmPassword: jest.Mock }; files?: { assertFileHasNoBusinessBinding: jest.Mock }; approvalForms?: { generateForInstance: jest.Mock }; operatingSources?: { appendConfirmedSourceIfEnabledInTransaction: jest.Mock }; fundingNotifications?: { queue: jest.Mock; afterCommit: jest.Mock } }) {
  const approvalAssignments = options?.approvalAssignments ?? [];
  const tx = {
    companyEntity: { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
    projectParticipatingCompany: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }), findMany: jest.fn(), findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true }) },
    userPosition: { findMany: jest.fn().mockResolvedValue(approvalAssignments.length ? approvalAssignments.map(({ userId, positionId, role }) => ({ userId, positionId, projectId: role === "project_manager" ? "project-1" : null })) : (options?.roles ?? []).map((_, index) => ({ positionId: `position-${index}`, projectId: null }))) },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    projectRosterMember: { findMany: jest.fn().mockResolvedValue([{ projectId: "project-1" }]) },
    position: { findMany: jest.fn().mockResolvedValue(approvalAssignments.length ? approvalAssignments.map(({ positionId, role }) => ({ id: positionId, key: role })) : (options?.roles ?? []).map((key, index) => ({ id: `position-${index}`, key })) ) },
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "user-a", name: "经办人", isActive: true }),
      findMany: jest.fn().mockResolvedValue(approvalAssignments.map(({ userId }) => ({ id: userId })))
    },
    expenseClaim: { create: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), aggregate: jest.fn() },
    generalProcurement: { findUnique: jest.fn() },
    expenseClaimLine: { createMany: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    expenseClaimEntrySnapshot: { create: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    expenseClaimAttachment: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]), update: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    fileObject: { findUnique: jest.fn() },
    employeeProjectLoanAccount: { upsert: jest.fn(), findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
    employeeProjectLoanEntry: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
    employeeLoanRepayment: { create: jest.fn(), update: jest.fn() },
    expenseClaimPaymentExecution: { create: jest.fn(), findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionRefund: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }), findMany: jest.fn().mockResolvedValue([]) },
    expenseLoanOffsetReservation: { findMany: jest.fn().mockResolvedValue([]), aggregate: jest.fn().mockResolvedValue({ _max: { sequenceNo: null } }), createMany: jest.fn(), updateMany: jest.fn() },
    approvalInstance: { create: jest.fn(), update: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
    approvalActionLog: { create: jest.fn() },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $queryRaw: jest.fn().mockResolvedValue(options?.claim ? [options.claim] : [])
  };
  const prisma = { projectParticipatingCompany: tx.projectParticipatingCompany, $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)), companyEntity: tx.companyEntity, expenseClaim: tx.expenseClaim, expenseClaimLine: tx.expenseClaimLine, expenseClaimAttachment: tx.expenseClaimAttachment, expenseClaimPaymentExecution: tx.expenseClaimPaymentExecution, employeeProjectLoanAccount: tx.employeeProjectLoanAccount, employeeProjectLoanEntry: tx.employeeProjectLoanEntry, employeeLoanRepayment: { findMany: jest.fn() }, pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) }, fileObject: { findMany: jest.fn() }, project: tx.project, user: tx.user, userPosition: tx.userPosition, projectMember: tx.projectMember, position: tx.position, approvalInstance: tx.approvalInstance };
  Object.assign(prisma, { expenseClaimEntrySnapshot: tx.expenseClaimEntrySnapshot, projectRosterMember: tx.projectRosterMember, paymentExecutionRefund: tx.paymentExecutionRefund });
  const numbering = { allocateDaily: jest.fn().mockResolvedValue("BX-20260723-001") };
  const audit = { record: jest.fn().mockResolvedValue({}) };
  const visibility = {
    businessProjectIdsInTransaction: jest.fn().mockResolvedValue(["project-1"]),
    visibleProjectIds: jest.fn().mockResolvedValue(["project-1"]),
    visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["project-1"]),
    effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({ globalRoleKeys: ["comprehensive_director"], projectRoleKeys: [] })
  };
  const downloadAnomalyMonitor = {
    recordDownloadAndInspect: jest.fn().mockResolvedValue({
      alerted: false,
      suppressedByCooldown: false,
      windowFileCount: 1,
      windowTotalBytes: 1000,
      channelsNotified: []
    })
  };
  const service = new ExpenseClaimService(prisma as never, numbering as never, audit as never, options?.auth as never, visibility as never, options?.files as never, options?.approvalForms as never, options?.operatingSources as never, undefined, options?.fundingNotifications as never, undefined, downloadAnomalyMonitor as never);
  return { service, tx, prisma, numbering, audit, visibility, downloadAnomalyMonitor };
}

it("exports every filtered expense ledger row visible to the employee", async () => {
  const { service, tx, audit, downloadAnomalyMonitor } = createHarness({ roles: ["employee"] });
  const claim = {
    claimType: "reimbursement",
    status: "approved_pending_payment",
    projectId: "project-1",
    handledByUserId: "actor",
    applicantUserId: "actor",
    applicantNameSnapshot: "合成报销人",
    companyEntityNameSnapshot: "合成报销单位",
    requestedAmountCents: 800n,
    fundedAmountCents: 0n,
    loanOffsetAmountCents: 0n,
    companyPayableAmountCents: 800n,
    updatedAt: new Date("2026-11-25T00:00:00Z")
  };
  const rows = [
    { ...claim, id: "claim-1", code: "BX-001", reason: "=1+2 同批台账" },
    { ...claim, id: "claim-2", code: "BX-002", reason: "同批台账正常报销" },
    { ...claim, id: "claim-other-keyword", code: "BX-003", reason: "其他批次" },
    { ...claim, id: "claim-other-user", code: "BX-004", reason: "同批台账无权查看",
      applicantUserId: "outsider", handledByUserId: "outsider" }
  ];
  tx.expenseClaim.findMany.mockImplementation(async ({ where }: { where: { OR: Array<Record<string, string>> } }) =>
    rows.filter(row => where.OR.some(ownership => Object.entries(ownership).every(([key, value]) =>
      row[key as keyof typeof row] === value))));
  tx.project.findMany.mockResolvedValue([{ id: "project-1", code: "XM-001", name: "一号项目" }]);

  const filters = { keyword: "同批台账", pageSize: "1", columns: "reason" };
  const first = await service.listLedger("actor", { ...filters, page: "1" });
  const second = await service.listLedger("actor", { ...filters, page: "2" });
  expect(first.pagination.total).toBe(2);
  expect(first.rows.map(row => row.code)).toEqual(["BX-001"]);
  expect(second.rows.map(row => row.code)).toEqual(["BX-002"]);

  const exported = await service.exportLedger("actor", { ...filters, page: "1" });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(exported.buffer as unknown as ExcelJS.Buffer);
  const sheet = workbook.getWorksheet("费用与报销台账");
  if (!sheet) throw new Error("缺少费用与报销台账工作表");
  const header = sheet.getRow(1);
  expect([1, 2, 3, 4, 5, 6].map(column => header.getCell(column).value))
    .toEqual(["报销编号", "项目或使用单位", "报销单位", "报销人/借款人", "事由", "申请金额（元）"]);
  expect([2, 3].map(index => sheet.getRow(index).getCell(1).value)).toEqual(["BX-001", "BX-002"]);
  expect([2, 3].map(index => sheet.getRow(index).getCell(5).value))
    .toEqual(["'=1+2 同批台账", "同批台账正常报销"]);
  expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    actorUserId: "actor",
    action: "expense_claim.ledger.export",
    metadata: expect.objectContaining({ exportedRows: 2 })
  }));
  expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
    actorUserId: "actor",
    fileCount: 1,
    totalBytes: exported.buffer.length,
    source: "ledger_export",
    targetLabel: "费用与报销台账（2 行）"
  });
});

async function expectParticipantSerializationBoundary(
  makeHarness: () => ReturnType<typeof createHarness>,
  invoke: (service: ExpenseClaimService) => Promise<unknown>
) {
  const cases: Array<{ error: unknown; mapped: boolean }> = [
    { error: { code: "40001" }, mapped: true },
    { error: { code: "P2034", meta: { sqlstate: "40001" } }, mapped: true },
    { error: { code: "40P01" }, mapped: false },
    { error: { code: "P2034", meta: { sqlstate: "40P01" } }, mapped: false },
    { error: { code: "P2034" }, mapped: false },
    {
      error: { code: "P2010", meta: { database_error: "SQLSTATE 40001" } },
      mapped: false
    },
    { error: { message: "business token 40001" }, mapped: false },
    {
      error: new ConflictException("unrelated conflict", {
        cause: { code: "P2010", meta: { database_error: "SQLSTATE 40001" } }
      }),
      mapped: false
    }
  ];

  for (const { error, mapped } of cases) {
    const { service, prisma } = makeHarness();
    (prisma.$transaction as jest.Mock).mockRejectedValueOnce(error);
    const operation = invoke(service);
    if (mapped) {
      await expect(operation).rejects.toBeInstanceOf(ConflictException);
    } else {
      await expect(operation).rejects.toBe(error);
    }
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  }
}

const actor = { id: "user-a", name: "经办人", phone: "13800000000", isActive: true };

describe("employee loan application through HTTP", () => {
  it("supports creating loan drafts without companyEntityId and requires loanFundingChannel", async () => {
    const files = { assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({ uploadedByUserId: actor.id }) };
    const { service, tx } = createHarness({ files });
    tx.expenseClaimAttachment.create.mockResolvedValue({ id: "attachment-1" });
    tx.user.findUnique.mockResolvedValue(actor);
    tx.companyEntity.findFirst.mockResolvedValue({ id: "company-1", name: "建工公司" });
    tx.expenseClaim.create.mockResolvedValue({ id: "claim-1", status: "draft" });
    const moduleRef = await Test.createTestingModule({
      controllers: [ExpenseClaimController],
      providers: [{ provide: ExpenseClaimService, useValue: service }]
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    app.use((request: { user?: { id: string } }, _response: unknown, next: () => void) => {
      request.user = actor;
      next();
    });
    app.useGlobalPipes(createApiValidationPipe());
    await app.listen(0, "127.0.0.1");

    try {
      const url = `${await app.getUrl()}/expense-claims`;
      const application = {
        companyEntityId: "company-1",
        projectId: "project-1",
        applicantUserId: actor.id,
        reason: "现场服务",
        requestedAmountCents: "1200"
      };
      const create = (body: object) => fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      // Loan without loanFundingChannel is rejected with 400
      const missingChannel = await create({ ...application, claimType: "loan", loanExpectedClearanceOn: "2026-12-01" });
      expect(missingChannel.status).toBe(400);
      expect(tx.expenseClaim.create).not.toHaveBeenCalled();

      // Loan without companyEntityId and without projectId succeeds with public_cash channel
      const createdLoan = await create({
        claimType: "loan",
        loanFundingChannel: "public_cash",
        applicantUserId: actor.id,
        reason: "出差暂支备用金",
        requestedAmountCents: "50000",
        loanExpectedClearanceOn: "2026-12-31"
      });
      expect(createdLoan.status).toBe(201);
      expect(await createdLoan.json()).toMatchObject({
        status: "draft",
        loanFundingChannel: "public_cash",
        requestedAmountCents: "50000"
      });

      const incidental = await create({
        ...application,
        claimType: "incidental_expense",
        incidentalExpenseCategory: "temporary_service",
        payeeName: "服务商"
      });
      expect(incidental.status).toBe(201);
      expect(await incidental.json()).toMatchObject({ status: "draft", requestedAmountCents: "1200" });

      const reimbursement = { companyEntityId: application.companyEntityId, projectId: application.projectId,
        applicantUserId: application.applicantUserId, reason: application.reason };
      const line = { expenseCategory: "餐饮费", occurredOn: "2026-07-23", purpose: "现场餐费", receiptCount: 1, evidenceType: "invoice" };
      const exact = await create({
        ...reimbursement, claimType: "reimbursement", requestedAmountYuan: "0.0100",
        lines: [{ ...line, amountYuan: "0.0050" }, { ...line, amountYuan: "0.0050" }]
      });
      expect(exact.status).toBe(201);
      expect(await exact.json()).toMatchObject({ requestedAmountYuan: "0.0100", requestedAmountCents: "1" });
    } finally {
      await app.close();
    }
  });
});

it("keeps two-step loan repayment confirmation removed while restoring one-step repayment and disbursement capabilities", async () => {
  const attachmentBinding = jest.fn();
  const { service, tx, prisma } = createHarness({ roles: ["finance_staff"], files: { assertFileHasNoBusinessBinding: attachmentBinding } });
  const loanClaim = {
    id: "loan-claim-1", code: "JK-001", claimType: "loan", loanFundingChannel: "company", projectId: "project-1",
    status: "disbursed", companyEntityId: null, companyEntityNameSnapshot: null, applicantUserId: actor.id, handledByUserId: actor.id,
    requestedAmountCents: 1200n, companyPayableAmountCents: 0n, loanOffsetAmountCents: 0n, fundedAmountCents: 1200n
  };
  tx.expenseClaim.findFirst.mockImplementation(async ({ where }) => where.id === "loan-claim-1" ? loanClaim : {
    ...loanClaim, id: "ordinary-expense", claimType: "incidental_expense", status: "approved_pending_payment",
    companyEntityId: "company-1", companyEntityNameSnapshot: "建工公司",
    companyPayableAmountCents: 1200n, fundedAmountCents: 0n
  });
  tx.employeeProjectLoanAccount.findUnique.mockResolvedValue({ id: "account-1", fundedAmountCents: 1200n,
    offsetAmountCents: 0n, repaidAmountCents: 300n, reservedOffsetAmountCents: 0n, balanceAmountCents: 900n });
  tx.employeeProjectLoanEntry.findMany.mockResolvedValue([{ id: "disbursement-1", amountCents: 1200n, voucherFileId: "loan-voucher" }]);
  prisma.employeeLoanRepayment.findMany.mockResolvedValue([{ id: "repayment-1", amountCents: 300n,
    status: "confirmed", voucherFileId: "repayment-voucher", recordedByUserId: actor.id, confirmedByUserId: actor.id }]);
  prisma.pdfDocument.findFirst.mockResolvedValue({ id: "historic-pdf", fileId: "loan-pdf" });
  const files = { uploadPrivateFile: jest.fn().mockResolvedValue({ id: "ordinary-voucher" }) };
  const moduleRef = await Test.createTestingModule({
    controllers: [ExpenseClaimController],
    providers: [{ provide: ExpenseClaimService, useValue: service }, { provide: FileService, useValue: files }]
  }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.use((request: { user?: typeof actor }, _response: unknown, next: () => void) => {
    request.user = actor;
    next();
  });
  app.useGlobalPipes(createApiValidationPipe());
  await app.listen(0, "127.0.0.1");
  try {
    const base = `${await app.getUrl()}/expense-claims`;
    const loanUrl = base + "/loan-claim-1";
    const upload = (url: string) => {
      const body = new FormData();
      body.append("file", new Blob(["synthetic voucher"], { type: "application/pdf" }), "凭证.pdf");
      return fetch(url, { method: "POST", body });
    };
    const confirmationPassword = "test-only-password";
    // Two-step confirmation endpoint remains permanently removed (404)
    const confirmResp = await fetch(loanUrl + "/repayments/repayment-1/confirmation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmationPassword })
    });
    expect(confirmResp.status).toBe(404);

    const detail = await fetch(loanUrl);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      finalPaymentPdf: { fileId: "loan-pdf" },
      loanAccount: { balanceAmountCents: "900", availableToRepayCents: "900" },
      loanDisbursements: [{ amountCents: "1200", voucherFileId: "loan-voucher" }],
      loanRepayments: [{ amountCents: "300", status: "confirmed", voucherFileId: "repayment-voucher" }]
    });
    expect(await (await fetch(loanUrl + "/capability")).json()).toMatchObject({
      availableActions: expect.arrayContaining([
        "record_expense_claim_loan_repayment",
        "generate_expense_claim_loan_final_disbursement_pdf"
      ])
    });
    expect((await upload(loanUrl + "/repayment-voucher-file-uploads")).status).toBe(201);
    const allowed = await upload(base + "/ordinary-expense/payment-voucher-file-uploads");
    expect(allowed.status).toBe(201);
    expect(await allowed.json()).toEqual({ id: "ordinary-voucher" });
  } finally {
    await app.close();
  }
});

describe("ExpenseClaimService", () => {
  it("returns all selectable active company entities but only the actor's visible projects", async () => {
    const { service, tx } = createHarness();
    tx.companyEntity.findMany.mockResolvedValue([{ id: "company-1", name: "建工智管" }]);
    tx.project.findMany.mockResolvedValue([{ id: "project-1", code: "JGXM-001", name: "科技园项目" }]);
    tx.user.findMany.mockResolvedValue([{ id: "user-a", name: "经办人" }, { id: "user-b", name: "申请人" }]);
    await expect(service.createOptions("user-a")).resolves.toEqual(expect.objectContaining({ companyEntities: [{ id: "company-1", name: "建工智管" }], projects: [{ id: "project-1", code: "JGXM-001", name: "科技园项目" }], canProxy: true, applicantUsers: [{ id: "user-a", name: "经办人" }, { id: "user-b", name: "申请人" }], factWitnessUsers: [{ id: "user-a", name: "经办人" }, { id: "user-b", name: "申请人" }], availableActions: ["create_expense_claim"] }));
    expect(tx.project.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {
 id: { in: ["project-1"] }, isActive: true } }));
  });

  it("derives exact claim actions from the authorized server detail", async () => {
    const { service } = createHarness();
    jest.spyOn(service, "getMine").mockResolvedValue({
      id: "claim-1",
      handledByUserId: "handler-1",
      status: "draft",
      approval: null,
      attachmentPermissions: { canAppendEvidence: false },
      paymentSubjectPermissions: { canAdjust: false },
      fundsPermissions: {
        canRecordPayment: false,
        canRecordReimbursementPayment: false,
        canGenerateFinalPaymentPdf: false,
        canGenerateLoanFinalDisbursementPdf: false,
        canRecordLoanDisbursement: false,
        canRecordLoanRepayment: false,
        canConfirmLoanRepayment: false,
        canReverseLoanRepayment: false
      },
      attachments: [
        { id: "attachment-1", removedAt: null },
        { id: "attachment-2", removedAt: new Date() }
      ]
    } as never);

    await expect(
      service.getActionCapability("claim-1", "handler-1")
    ).resolves.toEqual({
      claimId: "claim-1",
      availableActions: [
        "submit_expense_claim",
        "attach_expense_claim_attachment",
        "remove_expense_claim_attachment"
      ],
      removableAttachmentIds: ["attachment-1"]
    });
  });

  it.each([
    [true, false],
    [false, true]
  ])("authorizes payment only for the requested funding scope", async (companyAvailable, cashAvailable) => {
    const { service } = createHarness();
    jest.spyOn(service, "getMine").mockResolvedValue({
      id: "claim-1",
      status: "approved_pending_payment",
      attachmentPermissions: { canAppendEvidence: false },
      paymentSubjectPermissions: { canAdjust: false },
      fundsPermissions: {
        canRecordPayment: companyAvailable,
        canRecordPublicCashPayment: cashAvailable
      }
    } as never);
    const company = await service.getActionCapability("claim-1", "finance-1");
    const publicCash = await service.getActionCapability("claim-1", "finance-1", "public_cash");
    expect(company.availableActions.includes("record_expense_claim_payment")).toBe(companyAvailable);
    expect(publicCash.availableActions.includes("record_expense_claim_payment")).toBe(cashAvailable);
  });

  it("advertises reversal only for confirmed repayments and never two-step confirmation", async () => {
    const { service, tx } = createHarness();
    jest.spyOn(service, "getMine").mockResolvedValue({
      id: "claim-1",
      fundsPermissions: {
        canConfirmLoanRepayment: false,
        canReverseLoanRepayment: true
      },
      loanAccount: { id: "account-1", balanceAmountCents: "500" },
      loanRepayments: [
        { id: "repayment-recorded", status: "recorded", amountCents: "300" },
        { id: "repayment-confirmed", status: "confirmed", amountCents: "200" }
      ]
    } as never);
    tx.employeeProjectLoanEntry.findFirst.mockResolvedValue({
      id: "entry-1",
      entryType: "repayment",
      amountCents: 200n,
      balanceDeltaCents: -200n,
      sourceRepaymentId: "repayment-confirmed"
    });

    await expect(
      service.getRepaymentActionCapability(
        "claim-1",
        "repayment-recorded",
        "finance-director-1"
      )
    ).resolves.toEqual({
      claimId: "claim-1",
      repaymentId: "repayment-recorded",
      availableActions: []
    });
    await expect(
      service.getRepaymentActionCapability(
        "claim-1",
        "repayment-confirmed",
        "finance-director-1"
      )
    ).resolves.toEqual({
      claimId: "claim-1",
      repaymentId: "repayment-confirmed",
      availableActions: ["reverse_expense_claim_loan_repayment"]
    });
  });
  it("reads a new-domain claim detail only for its applicant or handler", async () => {
    const { service, tx } = createHarness();
    tx.expenseClaim.findFirst.mockResolvedValue({ id: "claim-1", code: "BX-1", claimType: "reimbursement", status: "draft", projectId: "project-1", applicantUserId: "user-a", handledByUserId: "user-a", companyEntityNameSnapshot: "建工", applicantNameSnapshot: "申请人", applicantPhoneSnapshot: null, handledByNameSnapshot: "经办人", proxyReason: null, factWitnessNameSnapshot: null, reason: "交通", requestedAmountCents: 1200n, loanOffsetAmountCents: 0n, companyPayableAmountCents: 1200n, fundedAmountCents: 0n, paymentMethod: null, payeeNameSnapshot: null, payeeAccountNameSnapshot: null, payeeBankNameSnapshot: null, payeeBankAccountSnapshot: null, loanExpectedClearanceAt: null, submittedAt: null, approvedAt: null, updatedAt: new Date("2026-07-23") });
    tx.project.findUnique.mockResolvedValue({ id: "project-1", code: "JGXM-001", name: "科技园项目" });
    tx.expenseClaimLine.findMany.mockResolvedValue([{ id: "line-1", sortOrder: 1, expenseCategory: "交通", occurredOn: new Date("2026-07-22"), purpose: "现场", receiptCount: 1, amountCents: 1200n, evidenceType: "receipt_or_other", noEvidenceReason: null, remark: null }]);
    await expect(service.getMine("claim-1", "user-a")).resolves.toEqual(expect.objectContaining({ project: { id: "project-1", code: "JGXM-001", name: "科技园项目" }, requestedAmountCents: "1200", approval: null, lines: [expect.objectContaining({ amountCents: "1200" })] }));
    expect(tx.expenseClaim.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "claim-1" } }));
  });

  it("permits only the frozen current approver to read a pending claim and returns a minimal review projection", async () => {
    const { service, tx } = createHarness({ roles: ["comprehensive_director"] });
    tx.expenseClaim.findFirst.mockResolvedValue({ id: "claim-1", code: "BX-1", claimType: "reimbursement", status: "approval_pending", projectId: null, applicantUserId: "applicant-1", handledByUserId: "applicant-1", companyEntityNameSnapshot: "建工", applicantNameSnapshot: "申请人", applicantPhoneSnapshot: null, handledByNameSnapshot: "申请人", proxyReason: null, factWitnessNameSnapshot: null, reason: "交通", requestedAmountCents: 1200n, loanOffsetAmountCents: 0n, companyPayableAmountCents: 1200n, fundedAmountCents: 0n, paymentMethod: null, payeeNameSnapshot: null, payeeAccountNameSnapshot: null, payeeBankNameSnapshot: null, payeeBankAccountSnapshot: null, loanExpectedClearanceAt: null, submittedAt: new Date(), approvedAt: null, updatedAt: new Date() });
    tx.approvalInstance.findFirst.mockResolvedValue({ currentNodeIndex: 0, applicantUserId: "applicant-1", frozenNodes: [{ name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], candidateUserIds: ["reviewer-1"], candidateUserIdsByRole: { comprehensive_director: ["reviewer-1"] } }] });
    tx.expenseClaimLine.findMany.mockResolvedValue([]);
    await expect(service.getMine("claim-1", "reviewer-1")).resolves.toEqual(expect.objectContaining({ approval: { currentNodeName: "综合部主管", canReview: true, requiresSelfReviewConfirmation: false } }));
  });

  it("lists only the current applicant or handler and serializes all money fields", async () => {
    const { service, tx } = createHarness();
    tx.expenseClaim.findMany.mockResolvedValue([{ id: "claim-1", code: "BX-1", claimType: "reimbursement", status: "draft", projectId: "project-1", companyEntityNameSnapshot: "建工", applicantNameSnapshot: "申请人", handledByNameSnapshot: "经办人", reason: "交通", requestedAmountCents: 1200n, loanOffsetAmountCents: 0n, companyPayableAmountCents: 1200n, fundedAmountCents: 0n, updatedAt: new Date("2026-07-23") }]);
    tx.project.findMany.mockResolvedValue([{ id: "project-1", code: "JGXM-001", name: "科技园项目" }]);
    await expect(service.listMine("user-a", "drafts")).resolves.toEqual([expect.objectContaining({ project: { id: "project-1", code: "JGXM-001", name: "科技园项目" }, requestedAmountCents: "1200", companyPayableAmountCents: "1200" })]);
    expect(tx.expenseClaim.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ OR: [{ handledByUserId: "user-a" }, { applicantUserId: "user-a", status: { not: "draft" } }], status: { in: ["draft"] } }) }));
    expect(tx.project.findMany).toHaveBeenCalledWith({ where: { id: { in: ["project-1"] } }, select: { id: true, code: true, name: true } });
  });
  it("creates a new-domain reimbursement draft with a Beijing daily number and frozen source snapshots", async () => {
    const { service, tx, numbering, audit } = createHarness();
    tx.user.findUnique.mockResolvedValue(actor);
    tx.companyEntity.findFirst.mockResolvedValue({ id: "company-1", name: "建工公司" });
    tx.project.findFirst.mockResolvedValue({ id: "project-1" });
    tx.expenseClaim.create.mockResolvedValue({ id: "claim-1", status: "draft" });

    await expect(
      service.create("user-a", {
        claimType: "reimbursement",
        companyEntityId: "company-1",
        projectId: "project-1",
        applicantUserId: "user-a",
        reason: "现场交通费",
        requestedAmountCents: "1200",
        lines: [{ expenseCategory: "交通", occurredOn: "2026-07-23", purpose: "现场往返", receiptCount: 2, amountCents: "1200", evidenceType: "receipt_or_other" }]
      })
    ).resolves.toEqual({ id: "claim-1", code: "BX-20260723-001", status: "draft", requestedAmountCents: "1200" });

    expect(numbering.allocateDaily).toHaveBeenCalledWith(tx, "BX");
    expect(tx.expenseClaim.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        code: "BX-20260723-001",
        status: "draft",
        applicantUserId: "user-a",
        handledByUserId: "user-a",
        projectId: "project-1",
        factWitnessUserId: null,
        requestedAmountCents: 1200n,
        paymentSubjectCompanyEntityId: "company-1",
        paymentSubjectNameSnapshot: "建工公司"
      })
    });
    expect(tx.expenseClaimLine.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ expenseClaimId: "claim-1", sortOrder: 1, receiptCount: 2, amountCents: 1200n })]
    });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "expense_claim.draft.create" }));
  });

  it.each([null, "bearing-company"])("keeps the original debtor when the bearing decision is %s", async companyId => {
    const { service, tx } = createHarness();
    tx.user.findUnique.mockResolvedValue(actor);
    tx.companyEntity.findFirst.mockResolvedValue({ id: "original-company", name: "原使用单位" });
    tx.projectParticipatingCompany.findFirst.mockResolvedValue({ id: "participation" });
    tx.expenseClaim.create.mockResolvedValue({ id: "claim-bearing", status: "draft" });
    await service.create("user-a", {
      claimType: "incidental_expense", incidentalExpenseCategory: "temporary_service", projectId: "project-1",
      companyEntityId: "original-company", costBearingCompanyEntityId: companyId, applicantUserId: "user-a",
      reason: "独立项目费用", payeeName: "服务方", requestedAmountCents: "800"
    });
    expect(tx.expenseClaim.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      companyEntityId: "original-company", paymentSubjectCompanyEntityId: "original-company",
      costBearingCompanySpecified: true, costBearingCompanyEntityId: companyId
    }) });
    expect(tx.projectParticipatingCompany.findFirst).toHaveBeenCalledTimes(companyId === null ? 0 : 1);
  });

  it("rejects an explicit company outside the expense project", async () => {
    const { service, tx } = createHarness();
    tx.user.findUnique.mockResolvedValue(actor);
    tx.companyEntity.findFirst.mockResolvedValue({ id: "original-company", name: "原使用单位" });
    tx.projectParticipatingCompany.findFirst.mockResolvedValue(null);
    await expect(service.create("user-a", {
      claimType: "incidental_expense", incidentalExpenseCategory: "temporary_service", projectId: "project-1",
      companyEntityId: "original-company", costBearingCompanyEntityId: "outside-company", applicantUserId: "user-a",
      reason: "独立项目费用", payeeName: "服务方", requestedAmountCents: "800"
    })).rejects.toThrow("请选择当前项目有效的成本承担公司");
    expect(tx.expenseClaim.create).not.toHaveBeenCalled();
  });

  it("creates a project-scoped incidental expense without an amount cap or required attachment", async () => {
    const { service, tx, numbering, audit } = createHarness();
    tx.user.findUnique.mockResolvedValue(actor);
    tx.companyEntity.findFirst.mockResolvedValue({ id: "company-1", name: "建工公司" });
    tx.project.findFirst.mockResolvedValue({ id: "project-1" });
    tx.expenseClaim.create.mockResolvedValue({ id: "claim-incidental-1", status: "draft" });

    await expect(
      service.create("user-a", {
        claimType: "incidental_expense",
        incidentalExpenseCategory: "temporary_machinery_shift",
        companyEntityId: "company-1",
        projectId: "project-1",
        applicantUserId: "user-a",
        payeeName: "机械服务商",
        reason: "临时机械台班",
        requestedAmountCents: "999999999999"
      } as never)
    ).resolves.toMatchObject({
      id: "claim-incidental-1",
      status: "draft",
      requestedAmountCents: "999999999999"
    });

    expect(numbering.allocateDaily).toHaveBeenCalledWith(tx, "LXFY");
    expect(tx.expenseClaim.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        claimType: "incidental_expense",
        incidentalExpenseCategory: "temporary_machinery_shift",
        projectId: "project-1",
        requestedAmountCents: 999_999_999_999n
      })
    });
    expect(tx.expenseClaimLine.createMany).not.toHaveBeenCalled();
    expect(tx.expenseClaimAttachment.create).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "incidental_expense.draft.create",
        businessType: "incidental_expense"
      })
    );
  });

  it("requires payee name and rejects material classification for incidental expenses (allowing company-daily scope)", async () => {
    const { service, tx } = createHarness();

    await expect(
      service.create("user-a", {
        claimType: "incidental_expense",
        incidentalExpenseCategory: "temporary_service",
        companyEntityId: "company-1",
        applicantUserId: "user-a",
        reason: "临时服务",
        requestedAmountCents: "1000"
      } as never)
    ).rejects.toThrow("零星费用收款对象必填");

    await expect(
      service.create("user-a", {
        claimType: "incidental_expense",
        incidentalExpenseCategory: "sporadic_material",
        companyEntityId: "company-1",
        projectId: "project-1",
        applicantUserId: "user-a",
        payeeName: "材料供应商",
        reason: "材料费用",
        requestedAmountCents: "1000"
      } as never)
    ).rejects.toThrow("材料费用必须走零星材料或材料采购流程");
    expect(tx.expenseClaim.create).not.toHaveBeenCalled();
  });

  it("requires exact line total and never falls back to the legacy project expense table", async () => {
    const { service, tx } = createHarness();
    await expect(
      service.create("user-a", {
        claimType: "reimbursement",
        companyEntityId: "company-1",
        projectId: "project-1",
        applicantUserId: "user-a",
        reason: "金额不一致",
        requestedAmountCents: "1200",
        lines: [{ expenseCategory: "交通", occurredOn: "2026-07-23", purpose: "现场往返", receiptCount: 1, amountCents: "1199", evidenceType: "invoice" }]
      })
    ).rejects.toThrow(BadRequestException);
    expect(tx.expenseClaim.create).not.toHaveBeenCalled();
    expect((tx as Record<string, unknown>).projectExpenseRequest).toBeUndefined();
  });

  it("allows an authorized finance role to change the pending reimbursement payer only with a reason and audit fact", async () => {
    const claim = {
      id: "claim-1", claimType: "reimbursement", status: "approved_pending_payment", projectId: "project-1",
      paymentSubjectCompanyEntityId: "company-use", paymentSubjectNameSnapshot: "使用单位"
    };
    const { service, tx, audit } = createHarness({ roles: ["finance_staff"], claim });
    tx.companyEntity.findFirst.mockResolvedValue({ id: "company-pay", name: "付款单位" });
    tx.expenseClaim.update.mockResolvedValue({
      id: "claim-1", paymentSubjectCompanyEntityId: "company-pay", paymentSubjectNameSnapshot: "付款单位",
      paymentSubjectAdjustmentReason: "资金由集团统一支付", paymentSubjectAdjustedAt: new Date(),
      paymentSubjectAdjustedByUserId: "finance-1", paymentSubjectAdjustedByRoleKey: "finance_staff"
    });

    await expect(service.adjustPaymentSubject("claim-1", "finance-1", {
      companyEntityId: "company-pay", reason: "资金由集团统一支付"
    })).resolves.toMatchObject({ paymentSubjectNameSnapshot: "付款单位", paymentSubjectAdjustedByRoleKey: "finance_staff" });

    const companyLockIndex = tx.$queryRaw.mock.calls.findIndex(([sql]) => sql.strings.join("").includes('FROM "CompanyEntity"'));
    expect(companyLockIndex).toBeGreaterThanOrEqual(0);
    expect(tx.$queryRaw.mock.invocationCallOrder[companyLockIndex]).toBeLessThan(tx.companyEntity.findFirst.mock.invocationCallOrder[0]);
    expect(tx.companyEntity.findFirst).toHaveBeenCalledWith({
      where: {
 id: "company-pay", isActive: true, dataStatus: "complete" },
      select: { id: true, name: true }
    });
    expect(tx.expenseClaim.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ paymentSubjectCompanyEntityId: "company-pay", paymentSubjectAdjustmentReason: "资金由集团统一支付" })
    }));
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "expense_claim.payment_subject.adjust",
      metadata: expect.objectContaining({ previousCompanyEntityId: "company-use", companyEntityId: "company-pay" })
    }));
  });

  it("does not adjust a reimbursement payer before approval or from an unauthorized role", async () => {
    const { service, tx } = createHarness({
      roles: ["employee"],
      claim: { id: "claim-1", claimType: "reimbursement", status: "approved_pending_payment", projectId: null, paymentSubjectCompanyEntityId: "company-use", paymentSubjectNameSnapshot: "使用单位" }
    });
    await expect(service.adjustPaymentSubject("claim-1", "employee-1", { companyEntityId: "company-pay", reason: "调整" })).rejects.toThrow(ForbiddenException);
    expect(tx.expenseClaim.update).not.toHaveBeenCalled();
  });

  it("maps only explicit 40001 at the payment-subject adjustment transaction boundary without retry", async () => {
    await expectParticipantSerializationBoundary(
      () => createHarness(),
      (service) => service.adjustPaymentSubject("claim-1", "finance-1", {
        companyEntityId: "company-pay",
        reason: "参与公司并发变化"
      })
    );
  });

  it("maps only explicit 40001 at the expense-payment transaction boundary without retry", async () => {
    await expectParticipantSerializationBoundary(
      () => createHarness({
        auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) }
      }),
      (service) => service.recordPayment("claim-1", "finance-1", {
        amountCents: "100",
        paidAt: "2026-07-23",
        paymentMethod: "银行转账",
        voucherFileId: "voucher-1",
        confirmationPassword: "current-password",
        registeredFunding: {
          scopeKey: "company:company-1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "100" }]
        }
      })
    );
  });

  it("maps only explicit 40001 at the approval-review transaction boundary without retry", async () => {
    await expectParticipantSerializationBoundary(
      () => createHarness(),
      (service) => service.review("claim-1", "reviewer-1", { decision: "approve" })
    );
  });

  it("records a reimbursement company payment only within the frozen payable amount and advances the source status", async () => {
    const claim = {
      id: "claim-1", claimType: "reimbursement", status: "approved_pending_payment", projectId: "project-1",
      companyEntityId: "company-1", companyEntityNameSnapshot: "测试公司",
      companyPayableAmountCents: 1200n, fundedAmountCents: 0n
    };
    const registeredFunding = {
      scopeKey: "company:company-1",
      expectedRegistrationId: "reg-1",
      sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "1200" }]
    };
    const registeredReceipt = {
      actualPayerCompanyId: "company-1",
      relationshipEntryId: null
    };
    jest.mocked(appendRegisteredOperationalPayment).mockReset().mockResolvedValue(registeredReceipt as never);
    const files = {
      assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({
        id: "voucher-1",
        uploadedByUserId: "finance-1",
        storageStatus: "active"
      })
    };
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(null)
    };
    const { service, tx, audit } = createHarness({
      roles: ["finance_staff"],
      claim,
      auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) },
      files,
      operatingSources
    });
    tx.expenseClaim.findUnique.mockResolvedValue({ id: "claim-1", projectId: "project-1" });
    tx.fileObject.findUnique.mockResolvedValue({ id: "voucher-1", uploadedByUserId: "finance-1" });
    tx.expenseClaimPaymentExecution.create.mockResolvedValue({ id: "payment-1" });

    await expect(service.recordReimbursementPayment("claim-1", "finance-1", {
      amountCents: "1200", paidAt: "2020-07-24", paymentMethod: "银行转账", voucherFileId: "voucher-1", confirmationPassword: "current-password", registeredFunding
    })).resolves.toMatchObject({ id: "payment-1", status: "paid", paidAmountCents: "1200", registeredFunding: registeredReceipt });

    expect(tx.expenseClaimPaymentExecution.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ expenseClaimId: "claim-1", amountCents: 1200n, voucherFileId: "voucher-1", recordedByUserId: "finance-1" })
    }));
    expect(tx.project.findUnique).toHaveBeenCalledWith({
      where: { id: "project-1" },
      select: { id: true, isActive: true }
    });
    expect(
      tx.$queryRaw.mock.invocationCallOrder[0]
    ).toBeLessThan(tx.project.findUnique.mock.invocationCallOrder[0]);
    expect(
      tx.project.findUnique.mock.invocationCallOrder[0]
    ).toBeLessThan(tx.$queryRaw.mock.invocationCallOrder[1]);
    expect(appendRegisteredOperationalPayment).toHaveBeenCalledWith(tx, {
      sourceType: "expense_claim_payment_execution",
      executionId: "payment-1",
      actorUserId: "finance-1",
      projectId: "project-1",
      originalDebtorCompanyId: "company-1",
      amountCents: 1200n,
      paidAt: new Date("2020-07-24"),
      effectiveRoles: ["finance_staff"],
      funding: registeredFunding
    });
    expect(
      jest.mocked(appendRegisteredOperationalPayment).mock.invocationCallOrder[0]
    ).toBeLessThan(tx.expenseClaim.update.mock.invocationCallOrder[0]);
    expect(files.assertFileHasNoBusinessBinding).toHaveBeenCalledWith(tx, "voucher-1");
    expect(tx.expenseClaim.update).toHaveBeenCalledWith(expect.objectContaining({ data: { fundedAmountCents: 1200n, status: "paid" } }));
    expect(
      operatingSources.appendConfirmedSourceIfEnabledInTransaction
    ).toHaveBeenCalledWith(
      tx,
      {
        projectId: "project-1",
        sourceType: "expense_claim_payment_execution",
        sourceBusinessId: "payment-1"
      },
      "finance-1"
    );
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "expense_claim.reimbursement.payment.record",
      metadata: expect.objectContaining({
        registeredFunding: registeredReceipt
      })
    }));
  });

  it("records an incidental expense payment through the registered fund account transaction", async () => {
    const claim = {
      id: "claim-incidental-1",
      claimType: "incidental_expense",
      status: "approved_pending_payment",
      projectId: "project-1",
      companyEntityId: "company-1",
      companyEntityNameSnapshot: "测试公司",
      companyPayableAmountCents: 500_000n,
      fundedAmountCents: 0n
    };
    const registeredFunding = {
      scopeKey: "company:company-1",
      expectedRegistrationId: "reg-1",
      sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "500000" }]
    };
    const registeredReceipt = {
      actualPayerCompanyId: "company-1",
      relationshipEntryId: null
    };
    jest.mocked(appendRegisteredOperationalPayment).mockReset().mockResolvedValue(registeredReceipt as never);
    const files = {
      assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({
        id: "voucher-incidental-1",
        uploadedByUserId: "finance-1",
        storageStatus: "active"
      })
    };
    const { service, tx, audit } = createHarness({
      roles: ["finance_staff"],
      claim,
      auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) },
      files
    });
    const createReceipt = jest.fn();
    (tx as typeof tx & {
      spotProcurementReceipt: { create: typeof createReceipt };
    }).spotProcurementReceipt = { create: createReceipt };
    tx.expenseClaim.findUnique.mockResolvedValue({
      id: "claim-incidental-1",
      projectId: "project-1"
    });
    tx.fileObject.findUnique.mockResolvedValue({
      id: "voucher-incidental-1",
      uploadedByUserId: "finance-1"
    });
    tx.expenseClaimPaymentExecution.create.mockResolvedValue({
      id: "payment-incidental-1"
    });

    await expect(
      service.recordPayment("claim-incidental-1", "finance-1", {
        amountCents: "500000",
        paidAt: "2020-07-24",
        paymentMethod: "银行转账",
        voucherFileId: "voucher-incidental-1",
        confirmationPassword: "current-password",
        registeredFunding
      })
    ).resolves.toMatchObject({
      id: "payment-incidental-1",
      status: "paid",
      paidAmountCents: "500000",
      registeredFunding: registeredReceipt
    });
    expect(appendRegisteredOperationalPayment).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        sourceType: "expense_claim_payment_execution",
        executionId: "payment-incidental-1",
        projectId: "project-1",
        amountCents: 500_000n,
        funding: registeredFunding
      })
    );
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "incidental_expense.payment.record",
        businessType: "incidental_expense"
      })
    );
    expect(createReceipt).not.toHaveBeenCalled();
  });

  it("rolls back reimbursement state and audit when registered fund account balance is insufficient", async () => {
    const claim = {
      id: "claim-1", claimType: "reimbursement", status: "approved_pending_payment", projectId: "project-1",
      companyEntityId: "company-1", companyEntityNameSnapshot: "测试公司",
      companyPayableAmountCents: 1200n, fundedAmountCents: 0n
    };
    const registeredFunding = {
      scopeKey: "company:company-1",
      expectedRegistrationId: "reg-1",
      sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "1200" }]
    };
    jest.mocked(appendRegisteredOperationalPayment).mockReset().mockRejectedValue(
      new BadRequestException("所选资金账户余额不足")
    );
    const { service, tx, audit } = createHarness({
      roles: ["finance_staff"],
      claim,
      auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) },
      files: { assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({}) }
    });
    tx.expenseClaim.findUnique.mockResolvedValue({ id: "claim-1", projectId: "project-1" });
    tx.fileObject.findUnique.mockResolvedValue({ id: "voucher-1", uploadedByUserId: "finance-1" });
    tx.expenseClaimPaymentExecution.create.mockResolvedValue({ id: "payment-1" });

    await expect(service.recordReimbursementPayment("claim-1", "finance-1", {
      amountCents: "1200", paidAt: "2020-07-24", paymentMethod: "银行转账", voucherFileId: "voucher-1", confirmationPassword: "current-password", registeredFunding
    })).rejects.toThrow("所选资金账户余额不足");

    expect(tx.expenseClaimPaymentExecution.create).toHaveBeenCalled();
    expect(tx.expenseClaim.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("replays the same reimbursement execution and registered funding receipt for an exact voucher retry", async () => {
    const paidAt = new Date("2020-07-24");
    const claim = {
      id: "claim-1", claimType: "reimbursement", status: "paid", projectId: "project-1",
      companyEntityId: "company-1",
      companyPayableAmountCents: 1200n, fundedAmountCents: 1200n
    };
    const registeredFunding = {
      scopeKey: "company:company-1",
      expectedRegistrationId: "reg-1",
      sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "1200" }]
    };
    const registeredReceipt = {
      actualPayerCompanyId: "company-1",
      relationshipEntryId: null
    };
    jest.mocked(readRegisteredOperationalPayment).mockReset().mockResolvedValue(registeredReceipt as never);
    const { service, tx, audit } = createHarness({
      claim,
      auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) }
    });
    tx.expenseClaim.findUnique.mockResolvedValue({ id: "claim-1", projectId: "project-1" });
    tx.expenseClaimPaymentExecution.findUnique.mockResolvedValue({
      id: "payment-1",
      expenseClaimId: "claim-1",
      amountCents: 1200n,
      paidAt,
      paymentMethod: "银行转账",
      voucherFileId: "voucher-1",
      recordedByUserId: "finance-1",
      note: null
    });

    await expect(service.recordReimbursementPayment("claim-1", "finance-1", {
      amountCents: "1200", paidAt: "2020-07-24", paymentMethod: "银行转账", voucherFileId: "voucher-1", confirmationPassword: "current-password", registeredFunding
    })).resolves.toEqual({
      id: "payment-1",
      expenseClaimId: "claim-1",
      paidAmountCents: "1200",
      status: "paid",
      registeredFunding: registeredReceipt
    });
    expect(readRegisteredOperationalPayment).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ executionId: "payment-1", funding: registeredFunding })
    );
    expect(tx.expenseClaimPaymentExecution.create).not.toHaveBeenCalled();
    expect(tx.expenseClaim.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects reimbursement payment without registeredFunding", async () => {
    const { service, tx } = createHarness({
      auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) }
    });

    await expect(service.recordReimbursementPayment("claim-1", "finance-1", {
      amountCents: "1200", paidAt: "2020-07-24", paymentMethod: "银行转账", voucherFileId: "voucher-1", confirmationPassword: "current-password"
    })).rejects.toThrow("报销及零星费用实付必须选择已登记资金账户");
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.expenseClaimPaymentExecution.create).not.toHaveBeenCalled();
  });

  it("binds only the current handler's unbound private file to a draft expense claim", async () => {
    const files = { assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "user-a", storageStatus: "active" }) };
    const { service, tx, audit } = createHarness({
      claim: { id: "claim-1", status: "draft", handledByUserId: "user-a" },
      files
    });
    tx.expenseClaimAttachment.create.mockResolvedValue({ id: "attachment-1", fileId: "file-1", category: "invoice", expenseCategory: "交通", stage: "draft", createdAt: new Date() });

    await expect(service.attachAttachment("claim-1", "user-a", {
      fileId: "file-1", category: "invoice", expenseCategory: "交通"
    })).resolves.toMatchObject({ id: "attachment-1", stage: "draft" });

    expect(files.assertFileHasNoBusinessBinding).toHaveBeenCalledWith(tx, "file-1");
    expect(tx.expenseClaimAttachment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ expenseClaimId: "claim-1", fileId: "file-1", category: "invoice", stage: "draft", attachedByUserId: "user-a" })
    });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "expense_claim.attachment.attach" }));
  });

  it("rejects an expense attachment uploaded by another user before writing a binding", async () => {
    const files = { assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({ id: "file-1", uploadedByUserId: "other-user", storageStatus: "active" }) };
    const { service, tx } = createHarness({ claim: { id: "claim-1", status: "draft", handledByUserId: "user-a" }, files });

    await expect(service.attachAttachment("claim-1", "user-a", { fileId: "file-1", category: "other" })).rejects.toThrow(ForbiddenException);
    expect(tx.expenseClaimAttachment.create).not.toHaveBeenCalled();
  });

  it("lets finance append a new immutable evidence file after submission without replacing frozen attachments", async () => {
    const files = { assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue({ id: "file-new", uploadedByUserId: "finance-1", storageStatus: "active" }) };
    const { service, tx, audit } = createHarness({ roles: ["finance_staff"], files });
    tx.$queryRaw.mockResolvedValueOnce([{ id: "claim-1", status: "approved_pending_payment", projectId: "project-1", handledByUserId: "user-a" }]);
    tx.expenseClaimAttachment.create.mockResolvedValue({ id: "attachment-new", fileId: "file-new", category: "receipt_or_other", expenseCategory: null, stage: "appended", createdAt: new Date() });

    await expect(service.appendAttachment("claim-1", "finance-1", { fileId: "file-new", category: "receipt_or_other" })).resolves.toMatchObject({ id: "attachment-new", stage: "post_submit_append" });

    expect(tx.expenseClaimAttachment.create).toHaveBeenCalledWith({ data: expect.objectContaining({ stage: "appended", attachedByUserId: "finance-1" }) });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "expense_claim.attachment.append" }));
  });

  it("does not let submitted-claim evidence appenders replace a frozen attachment", async () => {
    const files = { assertFileHasNoBusinessBinding: jest.fn() };
    const { service, tx } = createHarness({ roles: ["finance_staff"], files });
    tx.$queryRaw.mockResolvedValueOnce([{ id: "claim-1", status: "rejected", projectId: "project-1", handledByUserId: "user-a" }]);

    await expect(service.appendAttachment("claim-1", "finance-1", { fileId: "file-new", category: "other" })).rejects.toThrow(BadRequestException);
    expect(files.assertFileHasNoBusinessBinding).not.toHaveBeenCalled();
    expect(tx.expenseClaimAttachment.create).not.toHaveBeenCalled();
  });

  it("allows a comprehensive director to record a no-account non-project reimbursement with a frozen witness", async () => {
    const { service, tx, numbering } = createHarness({ roles: ["comprehensive_director"] });
    numbering.allocateDaily.mockResolvedValue("BX-20260723-002");
    tx.user.findUnique
      .mockResolvedValueOnce(actor)
      .mockResolvedValueOnce({ id: "witness-1", name: "事实证明人", isActive: true });
    tx.companyEntity.findFirst.mockResolvedValue({ id: "company-1", name: "建工公司" });
    tx.expenseClaim.create.mockResolvedValue({ id: "claim-2", status: "draft" });

    await service.create("user-a", {
      claimType: "reimbursement",
      companyEntityId: "company-1",
      factWitnessUserId: "witness-1",
      applicantName: "无账号报销人",
      applicantPhone: "13900000000",
      reason: "非项目交通费",
      requestedAmountCents: "800",
      lines: [{ expenseCategory: "交通", occurredOn: "2026-07-23", purpose: "业务外出", receiptCount: 0, amountCents: "800", evidenceType: "none", noEvidenceReason: "遗失凭证" }]
    });

    expect(tx.expenseClaim.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ applicantUserId: null, applicantNameSnapshot: "无账号报销人", factWitnessUserId: "witness-1", proxyReason: "由综合部代办" })
    });
  });

  it("allows non-comprehensive roles to create no-account claims with optional phone and system-user proxy claims with dual audit trail", async () => {
    const { service, tx, numbering } = createHarness();
    numbering.allocateDaily
      .mockResolvedValueOnce("BX-20260723-003")
      .mockResolvedValueOnce("BX-20260723-004");
    tx.user.findUnique
      .mockResolvedValueOnce(actor)
      .mockResolvedValueOnce(actor)
      .mockResolvedValueOnce({ id: "user-b", name: "同事报销人", phone: "13700000000", isActive: true });
    tx.companyEntity.findFirst.mockResolvedValue({ id: "company-1", name: "建工公司" });
    tx.expenseClaim.create
      .mockResolvedValueOnce({ id: "claim-3", status: "draft" })
      .mockResolvedValueOnce({ id: "claim-4", status: "draft" });

    await service.create("user-a", {
      claimType: "reimbursement",
      companyEntityId: "company-1",
      applicantName: "外部手填报销人",
      reason: "非项目无账号报销",
      requestedAmountCents: "800",
      lines: [{ expenseCategory: "交通", occurredOn: "2026-07-23", purpose: "业务外出", receiptCount: 1, amountCents: "800", evidenceType: "invoice" }]
    });

    expect(tx.expenseClaim.create).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        applicantUserId: null,
        applicantNameSnapshot: "外部手填报销人",
        applicantPhoneSnapshot: null,
        handledByUserId: "user-a",
        handledByNameSnapshot: "经办人",
        factWitnessUserId: null,
        proxyReason: "由经办人代办"
      })
    });

    await service.create("user-a", {
      claimType: "reimbursement",
      companyEntityId: "company-1",
      applicantUserId: "user-b",
      reason: "代同事发起报销",
      requestedAmountCents: "600",
      lines: [{ expenseCategory: "办公", occurredOn: "2026-07-23", purpose: "文具", receiptCount: 1, amountCents: "600", evidenceType: "invoice" }]
    });

    expect(tx.expenseClaim.create).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        applicantUserId: "user-b",
        applicantNameSnapshot: "同事报销人",
        applicantPhoneSnapshot: "13700000000",
        handledByUserId: "user-a",
        handledByNameSnapshot: "经办人",
        factWitnessUserId: null,
        proxyReason: "由经办人代办"
      })
    });
  });

  it("retains deputy_general_manager on general procurement payment claims while omitting it from ordinary reimbursements", async () => {
    const procurementClaim = {
      id: "claim-gp-1",
      claimType: "reimbursement",
      status: "draft",
      projectId: "project-1",
      actualPurchaseBatchId: null,
      generalProcurementId: "gp-1",
      applicantUserId: "comp-1",
      companyEntityId: "company-1",
      requestedAmountCents: 1200n,
      handledByUserId: "comp-1",
      factWitnessUserId: null
    };
    const submitHarness = createHarness({
      claim: procurementClaim,
      approvalAssignments: [
        { userId: "comp-1", positionId: "position-comp", role: "comprehensive_director" },
        { userId: "pm-1", positionId: "position-pm", role: "project_manager" },
        { userId: "finance-1", positionId: "position-finance", role: "finance_director" },
        { userId: "deputy-1", positionId: "position-deputy", role: "deputy_general_manager" },
        { userId: "leader-1", positionId: "position-leader", role: "general_manager" }
      ]
    });
    submitHarness.tx.$queryRaw
      .mockResolvedValueOnce([{ id: "gp-1" }])
      .mockResolvedValueOnce([procurementClaim])
      .mockResolvedValueOnce([]);
    submitHarness.tx.approvalInstance.create.mockResolvedValue({ id: "approval-gp" });
    submitHarness.tx.expenseClaim.update.mockResolvedValue({ id: "claim-gp-1", status: "approval_pending" });
    submitHarness.tx.generalProcurement = {
      findUnique: jest.fn().mockResolvedValue({
        id: "gp-1",
        requestProtocolVersion: 2,
        status: "approved_pending_procurement",
        applicantUserId: "comp-1",
        projectId: "project-1"
      })
    };
    submitHarness.tx.expenseClaim.findUnique
      .mockResolvedValueOnce({ generalProcurementId: "gp-1", spotProcurementId: null, costBearingCompanySpecified: false, costBearingCompanyEntityId: null })
      .mockResolvedValueOnce({ ...procurementClaim, status: "approval_pending", approvalInstanceId: "approval-gp", loanOffsetAmountCents: 0n, companyPayableAmountCents: 1200n });

    await submitHarness.service.submit("claim-gp-1", "comp-1");
    const createdNodes = submitHarness.tx.approvalInstance.create.mock.calls[0][0].data.frozenNodes;
    expect(createdNodes.map((n: { roleKeys: string[] }) => n.roleKeys)).toEqual([
      ["project_manager"],
      ["comprehensive_director"],
      ["finance_director"],
      ["deputy_general_manager"],
      ["chairman", "general_manager"]
    ]);
  });

  it("allows a non-comprehensive handler to submit and delete their own proxy claim while offsetting the applicant's loan account", async () => {
    const proxyClaim = {
      id: "claim-proxy",
      claimType: "reimbursement",
      status: "draft",
      projectId: "project-1",
      actualPurchaseBatchId: null,
      applicantUserId: "user-b",
      companyEntityId: "company-1",
      requestedAmountCents: 1000n,
      handledByUserId: "user-a",
      factWitnessUserId: null
    };
    const { service, tx } = createHarness({
      claim: proxyClaim,
      roles: ["employee"],
      approvalAssignments: [
        { userId: "comp-1", positionId: "position-comp", role: "comprehensive_director" },
        { userId: "pm-1", positionId: "position-pm", role: "project_manager" },
        { userId: "finance-1", positionId: "position-finance", role: "finance_director" },
        { userId: "leader-1", positionId: "position-leader", role: "general_manager" }
      ]
    });
    tx.project.findFirst.mockResolvedValue({ id: "project-1" });
    tx.approvalInstance.create.mockResolvedValue({ id: "approval-proxy" });
    tx.expenseClaim.update.mockResolvedValue({ id: "claim-proxy", status: "approval_pending" });
    tx.expenseClaim.findUnique
      .mockResolvedValueOnce({ generalProcurementId: null, costBearingCompanySpecified: false, costBearingCompanyEntityId: null })
      .mockResolvedValueOnce({ ...proxyClaim, generalProcurementId: null, status: "approval_pending", approvalInstanceId: "approval-proxy", loanOffsetAmountCents: 400n, companyPayableAmountCents: 600n });
    tx.$queryRaw
      .mockResolvedValueOnce([proxyClaim])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "loan-acct-b", balanceAmountCents: 400n, reservedOffsetAmountCents: 0n }]);
    tx.employeeProjectLoanEntry.findMany.mockResolvedValue([{ id: "loan-entry-b", amountCents: 400n }]);
    tx.expenseLoanOffsetReservation.findMany.mockResolvedValue([]);
    tx.expenseLoanOffsetReservation.aggregate.mockResolvedValue({ _max: { sequenceNo: 0 } });

    const submitted = await service.submit("claim-proxy", "user-a");
    expect(submitted).toEqual({
      id: "claim-proxy",
      status: "approval_pending",
      approvalInstanceId: "approval-proxy",
      loanOffsetAmountCents: "400",
      companyPayableAmountCents: "600"
    });
    const loanQuerySql = tx.$queryRaw.mock.calls[2][0];
    expect(loanQuerySql.values).toContain("user:user-b");
    expect(loanQuerySql.values).not.toContain("user:user-a");
  });

  it("submits exactly one frozen approval instance from a locked draft", async () => {
    const claim = { id: "claim-1", claimType: "reimbursement", status: "draft", projectId: "project-1", applicantUserId: null, companyEntityId: "company-1", requestedAmountCents: 1000n, handledByUserId: "user-a", factWitnessUserId: null };
    const { service, tx, audit } = createHarness({
      claim,
      approvalAssignments: [
        { userId: "comp-1", positionId: "position-comp", role: "comprehensive_director" },
        { userId: "pm-1", positionId: "position-pm", role: "project_manager" },
        { userId: "finance-1", positionId: "position-finance", role: "finance_director" },
        { userId: "leader-1", positionId: "position-leader", role: "general_manager" }
      ]
    });
    tx.approvalInstance.create.mockResolvedValue({ id: "approval-1" });
    tx.expenseClaim.update.mockResolvedValue({ id: "claim-1", status: "approval_pending" });
    tx.expenseClaim.findUnique.mockResolvedValue({ ...claim, status: "approval_pending", approvalInstanceId: "approval-1", loanOffsetAmountCents: 0n, companyPayableAmountCents: 1000n });

    await expect(service.submit("claim-1", "user-a")).resolves.toEqual({ id: "claim-1", status: "approval_pending", approvalInstanceId: "approval-1", loanOffsetAmountCents: "0", companyPayableAmountCents: "1000" });

    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.approvalInstance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        flowType: "expense_claim.approve",
        businessId: "claim-1",
        currentNodeIndex: 0,
        status: "in_progress",
        frozenNodes: expect.arrayContaining([expect.objectContaining({ candidateUserIds: ["comp-1"], candidateUserIdsByRole: { comprehensive_director: ["comp-1"] } })])
      })
    });
    expect(tx.expenseClaim.update).toHaveBeenCalledWith({
      where: { id: "claim-1" },
      data: expect.objectContaining({ status: "approval_pending", approvalInstanceId: "approval-1" })
    });
    expect(tx.expenseClaimAttachment.updateMany).toHaveBeenCalledWith({
      where: { expenseClaimId: "claim-1", stage: "draft", removedAt: null },
      data: expect.objectContaining({ stage: "approval_frozen" })
    });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "expense_claim.submit" }));
  });

  it("submits an incidental expense with its full amount payable and no attachment requirement", async () => {
    const claim = {
      id: "claim-incidental-1",
      claimType: "incidental_expense",
      status: "draft",
      projectId: "project-1",
      applicantUserId: "user-a",
      companyEntityId: "company-1",
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: null,
      requestedAmountCents: 500_000n,
      handledByUserId: "user-a",
      factWitnessUserId: null
    };
    const { service, tx } = createHarness({
      claim,
      approvalAssignments: [
        { userId: "comp-1", positionId: "position-comp", role: "comprehensive_director" },
        { userId: "pm-1", positionId: "position-pm", role: "project_manager" },
        { userId: "finance-1", positionId: "position-finance", role: "finance_director" },
        { userId: "leader-1", positionId: "position-leader", role: "general_manager" }
      ]
    });
    tx.approvalInstance.create.mockResolvedValue({ id: "approval-incidental-1" });
    tx.expenseClaim.findUnique.mockResolvedValue({ ...claim, status: "approval_pending", approvalInstanceId: "approval-incidental-1", loanOffsetAmountCents: 0n, companyPayableAmountCents: 500000n });
    tx.expenseClaim.update.mockResolvedValue({
      id: "claim-incidental-1",
      status: "approval_pending"
    });

    await expect(
      service.submit("claim-incidental-1", "user-a")
    ).resolves.toMatchObject({
      status: "approval_pending",
      loanOffsetAmountCents: "0",
      companyPayableAmountCents: "500000"
    });
    expect(tx.expenseClaimEntrySnapshot.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ valuesSnapshot: expect.objectContaining({
        companyEntityId: "company-1", costBearingCompanyEntityId: null
      }) })
    });
    expect(tx.expenseClaim.update).toHaveBeenCalledWith({
      where: { id: "claim-incidental-1" },
      data: expect.objectContaining({
        status: "approval_pending",
        companyPayableAmountCents: 500_000n
      })
    });
  });

  it("advances only the frozen current approver and records the frozen role", async () => {
    const claim = { id: "claim-1", claimType: "reimbursement", status: "approval_pending", projectId: "project-1", handledByUserId: "user-a", factWitnessUserId: null, requestedAmountCents: 1200n };
    const instance = {
      id: "approval-1",
      currentNodeIndex: 0,
      applicantUserId: "user-a",
      frozenNodes: [
        { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], candidateUserIds: ["comp-1"], candidateUserIdsByRole: { comprehensive_director: ["comp-1"] } },
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"], candidateUserIds: ["pm-1"], candidateUserIdsByRole: { project_manager: ["pm-1"] } }
      ]
    };
    const { service, tx, audit } = createHarness({ roles: ["comprehensive_director"] });
    tx.$queryRaw
      .mockResolvedValueOnce([claim])
      .mockResolvedValueOnce([instance])
      .mockResolvedValueOnce([{ id: "comp-1", isActive: true, name: "签批人甲" }])
      .mockResolvedValueOnce([{ id: "signature-1", fileId: "file-1", contentSha256: "a".repeat(64) }])
      .mockResolvedValueOnce([{ id: "file-1", contentSha256: "a".repeat(64), storageStatus: "active" }]);
    tx.expenseClaim.update.mockResolvedValue({ id: "claim-1", status: "approval_pending" });

    await expect(service.review("claim-1", "comp-1", { decision: "approve", comment: "同意" })).resolves.toEqual({ id: "claim-1", status: "approval_pending", completed: false });

    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-1" },
      data: expect.objectContaining({ currentNodeIndex: 1, status: "in_progress" })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "approve", approvedRoleKey: "comprehensive_director", representedUserId: "comp-1" })
    });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "expense_claim.approval.approve" }));
  });

  it.each([
    { claimType: "reimbursement", generalProcurementId: null },
    { claimType: "incidental_expense", generalProcurementId: null },
    { claimType: "incidental_expense", generalProcurementId: "procurement-1" }
  ])("lets finance sign $claimType with procurement $generalProcurementId before the first frozen duty", async source => {
    const claim = { id: "claim-1", ...source, status: "approval_pending", projectId: "project-1", approvalInstanceId: "approval-1" };
    const instance = {
      id: "approval-1",
      currentNodeIndex: 0,
      applicantUserId: "applicant",
      frozenNodes: [
        { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], candidateUserIdsByRole: { comprehensive_director: ["comp"] } },
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"], candidateUserIdsByRole: { finance_director: ["finance"] } }
      ].map(node => ({ ...node, protocolVersion: 1, executionMode: "parallel" }))
    };
    const { service, tx } = createHarness({ roles: ["finance_director"] });
    tx.$queryRaw
      .mockResolvedValueOnce([claim])
      .mockResolvedValueOnce([instance])
      .mockResolvedValueOnce([{ id: "finance", isActive: true, name: "财务人员" }])
      .mockResolvedValueOnce([{ id: "signature", fileId: "file", contentSha256: "a".repeat(64) }])
      .mockResolvedValueOnce([{ id: "file", contentSha256: "a".repeat(64), storageStatus: "active" }]);
    tx.expenseClaim.update.mockResolvedValue({ id: claim.id, status: "approval_pending" });
    const review = { decision: "approve" as const, approvalInstanceId: "approval-1", approvalDutyIndex: 1 };

    await expect(service.review(claim.id, "finance", review)).resolves.toEqual({
      id: claim.id, status: "approval_pending", completed: false
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: instance.id },
      data: expect.objectContaining({
        currentNodeIndex: 0,
        frozenNodes: [instance.frozenNodes[0], { ...instance.frozenNodes[1], approvedRoleKeys: ["finance_director"] }]
      })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ approvedRoleKey: "finance_director", signatureVersionIdSnapshot: "signature" })
    });
  });

  it("rejects a same-role user who was not frozen into the current node", async () => {
    const claim = { id: "claim-1", claimType: "loan", status: "approval_pending", projectId: "project-1", handledByUserId: "user-a", factWitnessUserId: null, requestedAmountCents: 1200n };
    const instance = { id: "approval-1", currentNodeIndex: 0, applicantUserId: "user-a", frozenNodes: [{ name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], candidateUserIds: ["comp-1"], candidateUserIdsByRole: { comprehensive_director: ["comp-1"] } }] };
    const { service, tx } = createHarness({ roles: ["comprehensive_director"] });
    tx.$queryRaw.mockResolvedValueOnce([claim]).mockResolvedValueOnce([instance]);

    await expect(service.review("claim-1", "comp-2", { decision: "approve" })).rejects.toThrow(ForbiddenException);
    expect(tx.expenseClaim.update).not.toHaveBeenCalled();
  });

  it.each([
    ["current", { isActive: true, passwordHash: "verified-hash" }, 0],
    ["rotated", { isActive: true, passwordHash: "rotated-hash" }, 0],
    ["inactive", { isActive: false, passwordHash: "verified-hash" }, 0],
    ["advanced", { isActive: true, passwordHash: "verified-hash" }, 1]
  ] as const)("rechecks a %s self-review after confirming the password outside the write transaction", async (state, lockedAccount, lockedNode) => {
    const claim = { id: "claim-1", claimType: "reimbursement", status: "approval_pending", projectId: "project-1", applicantUserId: "leader-1", handledByUserId: "leader-1", factWitnessUserId: null, requestedAmountCents: 1200n, loanOffsetAmountCents: 0n, companyPayableAmountCents: 1200n };
    const instance = { id: "approval-1", currentNodeIndex: 0, applicantUserId: "leader-1", frozenNodes: [{ name: "董事长/总经理", mode: "any", roleKeys: ["general_manager"], candidateUserIds: ["leader-1"], candidateUserIdsByRole: { general_manager: ["leader-1"] } }] };
    instance.frozenNodes.push(instance.frozenNodes[0]!);
    const auth = { confirmPassword: jest.fn() };
    const { service, tx, prisma } = createHarness({ roles: ["general_manager"], auth });
    auth.confirmPassword.mockImplementation(async (_id, _password, persistence) => {
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(await persistence.user.findUnique({ where: { id: "leader-1" } }))
        .toEqual({ isActive: true, passwordHash: "verified-hash" });
      return { ok: true };
    });
    tx.approvalInstance.findFirst.mockResolvedValue(instance);
    tx.expenseClaim.findUnique.mockResolvedValue(claim);
    tx.user.findUnique.mockResolvedValue({ isActive: true, passwordHash: "verified-hash" });
    tx.$queryRaw
      .mockResolvedValueOnce([{ id: "project-1" }])
      .mockResolvedValueOnce([claim])
      .mockResolvedValueOnce([{ ...instance, currentNodeIndex: lockedNode }])
      .mockResolvedValueOnce([lockedAccount])
      .mockResolvedValueOnce([{ id: "leader-1", isActive: true, name: "签批人甲" }])
      .mockResolvedValueOnce([{ id: "signature-1", fileId: "file-1", contentSha256: "a".repeat(64) }])
      .mockResolvedValueOnce([{ id: "file-1", contentSha256: "a".repeat(64), storageStatus: "active" }]);
    tx.expenseClaim.update.mockResolvedValue({ id: "claim-1", status: "approval_pending" });

    const review = service.review("claim-1", "leader-1", { decision: "approve", selfReviewReason: "职责兼任", confirmationPassword: "current-password" });
    if (state !== "current") {
      await expect(review).rejects.toThrow(ConflictException);
      expect(tx.expenseClaim.update).not.toHaveBeenCalled();
      expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
      return;
    }
    await expect(review).resolves.toEqual({ id: "claim-1", status: "approval_pending", completed: false });

    expect(auth.confirmPassword).toHaveBeenCalledWith("leader-1", "current-password", expect.anything());
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ metadata: { selfReview: true, selfReviewReason: "职责兼任", approverName: "签批人甲" }, signatureFileIdSnapshot: "file-1", signatureVersionIdSnapshot: "signature-1" })
    });
  });

  it.each([
    ["reimbursement", "approved_pending_payment"],
    ["incidental_expense", "approved_pending_payment"]
  ])("终审 %s 在原事务登记资金待办，提交后才唤醒派发", async (claimType, status) => {
    const claim = { id: "funding-claim", claimType, status: "approval_pending", projectId: "project-1", applicantUserId: "applicant",
      handledByUserId: "applicant", requestedAmountCents: 100n, loanOffsetAmountCents: 0n, companyPayableAmountCents: 100n };
    const instance = { id: "round", currentNodeIndex: 0, applicantUserId: "applicant", frozenNodes: [{
      name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], candidateUserIds: ["reviewer"],
      candidateUserIdsByRole: { comprehensive_director: ["reviewer"] }
    }] };
    const events: string[] = [];
    const fundingNotifications = { queue: jest.fn(async () => { events.push("queued"); return true; }),
      afterCommit: jest.fn(async () => { events.push("dispatch"); }) };
    const operatingSources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn() };
    const { service, tx, prisma } = createHarness({ roles: ["comprehensive_director"], fundingNotifications, operatingSources });
    prisma.$transaction.mockImplementationOnce(async run => {
      const result = await run(tx);
      events.push("commit");
      return result;
    });
    tx.$queryRaw.mockResolvedValueOnce([claim]).mockResolvedValueOnce([instance])
      .mockResolvedValueOnce([{ id: "reviewer", isActive: true, name: "签批人" }])
      .mockResolvedValueOnce([{ id: "signature", fileId: "file", contentSha256: "a".repeat(64) }])
      .mockResolvedValueOnce([{ id: "file", contentSha256: "a".repeat(64), storageStatus: "active" }]);
    const approved = { ...claim, status };
    tx.expenseClaim.update.mockResolvedValue(approved);
    await expect(service.review(claim.id, "reviewer", { decision: "approve" })).resolves.toMatchObject({ status, completed: true });
    expect(events).toEqual(["queued", "commit", "dispatch"]);
    expect(fundingNotifications.queue).toHaveBeenCalledWith(tx, approved, "reviewer");
  });

  it("allows an authorized candidate to review a loan approval while still rejecting strangers", async () => {
    const { service, tx } = createHarness({ roles: ["comprehensive_director"] });
    const claim = { id: "loan-1", claimType: "loan", loanFundingChannel: "company", status: "approval_pending", applicantUserId: "owner",
      handledByUserId: "owner", projectId: "project-1", requestedAmountCents: 100n, fundedAmountCents: 0n,
      companyPayableAmountCents: 0n, loanOffsetAmountCents: 0n };
    const round = { id: "round-1", currentNodeIndex: 0, applicantUserId: "owner", frozenNodes: [{
      name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], candidateUserIdsByRole: { comprehensive_director: ["reviewer"] }
    }] };
    tx.expenseClaim.findFirst.mockResolvedValue(claim);
    tx.employeeProjectLoanEntry.findMany.mockResolvedValue([]);
    tx.approvalInstance.findFirst.mockResolvedValue(round);
    const detail = await service.getMine(claim.id, "reviewer");
    expect(detail.approval).toMatchObject({ currentNodeName: "综合部主管", canReview: true });
    expect((await service.getActionCapability(claim.id, "reviewer")).availableActions).toContain("review_expense_claim");

    tx.$queryRaw.mockResolvedValueOnce([claim]).mockResolvedValueOnce([round]);
    await expect(service.review(claim.id, "stranger", { decision: "approve" })).rejects.toMatchObject({ status: 403 });
  });

  it("approves an incidental expense into payment instead of loan disbursement", async () => {
    const claim = {
      id: "claim-incidental-1",
      claimType: "incidental_expense",
      status: "approval_pending",
      projectId: "project-1",
      applicantUserId: "user-a",
      handledByUserId: "user-a",
      factWitnessUserId: null,
      requestedAmountCents: 500_000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 500_000n
    };
    const instance = {
      id: "approval-incidental-1",
      currentNodeIndex: 0,
      applicantUserId: "user-a",
      frozenNodes: [
        {
          name: "董事长/总经理",
          mode: "any",
          roleKeys: ["general_manager"],
          candidateUserIds: ["leader-1"],
          candidateUserIdsByRole: { general_manager: ["leader-1"] }
        }
      ]
    };
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(null)
    };
    const { service, tx } = createHarness({
      roles: ["general_manager"],
      operatingSources
    });
    tx.$queryRaw
      .mockResolvedValueOnce([claim])
      .mockResolvedValueOnce([instance])
      .mockResolvedValueOnce([{ id: "leader-1", isActive: true, name: "签批人甲" }])
      .mockResolvedValueOnce([
        {
          id: "signature-1",
          fileId: "file-1",
          contentSha256: "a".repeat(64)
        }
      ])
      .mockResolvedValueOnce([
        {
          id: "file-1",
          contentSha256: "a".repeat(64),
          storageStatus: "active"
        }
      ]);
    tx.expenseClaim.update.mockResolvedValue({
      id: "claim-incidental-1",
      status: "approved_pending_payment"
    });

    await expect(
      service.review("claim-incidental-1", "leader-1", {
        decision: "approve"
      })
    ).resolves.toEqual({
      id: "claim-incidental-1",
      status: "approved_pending_payment",
      completed: true
    });
    expect(tx.expenseClaim.update).toHaveBeenCalledWith({
      where: { id: "claim-incidental-1" },
      data: expect.objectContaining({
        status: "approved_pending_payment"
      })
    });
    expect(
      operatingSources.appendConfirmedSourceIfEnabledInTransaction
    ).toHaveBeenCalledWith(
      tx,
      {
        projectId: "project-1",
        sourceType: "expense_claim_approval",
        sourceBusinessId: "claim-incidental-1"
      },
      "leader-1"
    );
  });

  it("reserves only same-project actual disbursements in FIFO order when a reimbursement is submitted", async () => {
    const claim = { id: "claim-r", claimType: "reimbursement", status: "draft", projectId: "project-1", applicantUserId: "user-a", companyEntityId: "company-1", requestedAmountCents: 7000n, handledByUserId: "user-a", factWitnessUserId: null };
    const { service, tx } = createHarness({
      claim,
      approvalAssignments: [
        { userId: "comp-1", positionId: "position-comp", role: "comprehensive_director" },
        { userId: "pm-1", positionId: "position-pm", role: "project_manager" },
        { userId: "finance-1", positionId: "position-finance", role: "finance_director" },
        { userId: "leader-1", positionId: "position-leader", role: "general_manager" }
      ]
    });
    tx.$queryRaw.mockImplementation(async (query: { sql: string }) => query.sql.includes('"EmployeeProjectLoanAccount"')
      ? [{ id: "account-1", balanceAmountCents: 10000n, reservedOffsetAmountCents: 1000n }]
      : query.sql.includes('"ExpenseClaim"') ? [claim] : []);
    tx.employeeProjectLoanEntry.findMany.mockResolvedValue([{ id: "entry-old", amountCents: 5000n }, { id: "entry-new", amountCents: 6000n }]);
    tx.expenseLoanOffsetReservation.findMany.mockResolvedValue([{ loanEntryId: "entry-old", amountCents: 1000n }]);
    tx.expenseLoanOffsetReservation.aggregate.mockResolvedValue({ _max: { sequenceNo: 3 } });
    tx.approvalInstance.create.mockResolvedValue({ id: "approval-r" });
    tx.expenseClaim.findUnique.mockResolvedValue({ ...claim, status: "approval_pending", approvalInstanceId: "approval-r", loanOffsetAmountCents: 7000n, companyPayableAmountCents: 0n });
    tx.expenseClaim.update.mockResolvedValue({ id: "claim-r", status: "approval_pending" });

    await expect(service.submit("claim-r", "user-a")).resolves.toEqual(expect.objectContaining({ loanOffsetAmountCents: "7000", companyPayableAmountCents: "0" }));
    expect(tx.expenseLoanOffsetReservation.createMany).toHaveBeenCalledWith({ data: [
      expect.objectContaining({ loanEntryId: "entry-old", amountCents: 4000n, sequenceNo: 4 }),
      expect.objectContaining({ loanEntryId: "entry-new", amountCents: 3000n, sequenceNo: 5 })
    ] });
    expect(tx.employeeProjectLoanAccount.update).toHaveBeenCalledWith({ where: { id: "account-1" }, data: { reservedOffsetAmountCents: 8000n } });
  });

  it.each([true, false])("keeps the required rejection reason and historical status distinct: parallel=%s", async parallel => {
    const claim = { id: "claim-r", claimType: "reimbursement", status: "approval_pending", projectId: "project-1",
      approvalInstanceId: "approval-old", handledByUserId: "user-a", fundedAmountCents: 0n };
    const round = { id: "approval-old", applicantUserId: "user-a", currentNodeIndex: 0, frozenNodes: [
      { name: "财务主管", roleKeys: ["finance_director"], mode: "any", candidateUserIds: ["finance-user"],
        candidateUserIdsByRole: { finance_director: ["finance-user"] },
        ...(parallel ? { approvedRoleKeys: [], protocolVersion: 1, executionMode: "parallel",
          candidatePolicy: "current_role_scope", roleScopesByRole: { finance_director: "global" } } : {}) }
    ] };
    const { service, tx } = createHarness({ roles: ["finance_director"] });
    tx.$queryRaw.mockImplementation(async (query: { sql: string }) => query.sql.includes('"ApprovalInstance"') ? [round]
      : query.sql.includes('"User"') ? [{ isActive: true }] : [claim]);
    const coordinates = parallel ? { approvalInstanceId: round.id, approvalDutyIndex: 0 } : {};

    if (parallel) {
      await expect(service.review(claim.id, "finance-user", { decision: "reject", ...coordinates }))
        .rejects.toThrow("驳回费用申请必须填写原因");
      expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    }
    await expect(service.review(claim.id, "finance-user", { decision: "reject", ...(parallel ? { comment: "核对后请修订" } : {}), ...coordinates }))
      .resolves.toEqual({ id: claim.id, status: parallel ? "draft" : "rejected" });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({ where: { id: round.id }, data: { status: parallel ? "returned" : "rejected" } });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      approvalInstanceId: round.id, action: parallel ? "return_to_applicant" : "reject", comment: parallel ? "核对后请修订" : null
    }) });
    expect(tx.approvalActionLog.create.mock.calls[0]?.[0].data).not.toHaveProperty("signatureFileIdSnapshot");
  });

  it("withdraws an unsigned expense round, releases reserved loan amount, and blocks withdrawal once any approver approves", async () => {
    const claim = { id: "claim-r", claimType: "reimbursement", status: "approval_pending", projectId: "project-1",
      approvalInstanceId: "approval-old", handledByUserId: "user-a", applicantUserId: "user-a", fundedAmountCents: 0n, linkedProcurementKind: null };
    const unsignedRound = { id: "approval-old", currentNodeIndex: 0, applicantUserId: "user-a", frozenNodes: [
      { roleKeys: ["project_manager"], mode: "any", approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
      { roleKeys: ["finance_director"], mode: "any", approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
    ] };
    const partiallyApprovedRound = { id: "approval-old", currentNodeIndex: 1, applicantUserId: "user-a", frozenNodes: [
      { roleKeys: ["project_manager"], mode: "any", approvedRoleKeys: ["project_manager"], protocolVersion: 1, executionMode: "parallel" },
      { roleKeys: ["finance_director"], mode: "any", approvedRoleKeys: [], protocolVersion: 1, executionMode: "parallel" }
    ] };
    const { service, tx, audit } = createHarness();
    tx.expenseClaim.findUnique.mockResolvedValue(claim);
    tx.$queryRaw.mockImplementation(async (query: { sql: string }) => query.sql.includes('"ApprovalInstance"') ? [partiallyApprovedRound]
      : query.sql.includes('"EmployeeProjectLoanAccount"') ? [{ id: "loan-1", reservedOffsetAmountCents: 900n }]
      : query.sql.includes('"User"') ? [{ isActive: true }] : [claim]);
    tx.expenseLoanOffsetReservation.findMany.mockResolvedValue([{ id: "reserved-1", loanAccountId: "loan-1", amountCents: 600n }]);

    await expect(service.withdrawApproval(claim.id, "user-foreign", partiallyApprovedRound.id)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.withdrawApproval(claim.id, "user-a", "stale")).rejects.toBeInstanceOf(ConflictException);
    await expect(service.withdrawApproval(claim.id, "user-a", partiallyApprovedRound.id))
      .rejects.toThrow("已有审批人同意，当前不可自行撤回，请联系后续审批人退回");
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();

    tx.$queryRaw.mockImplementation(async (query: { sql: string }) => query.sql.includes('"ApprovalInstance"') ? [unsignedRound]
      : query.sql.includes('"EmployeeProjectLoanAccount"') ? [{ id: "loan-1", reservedOffsetAmountCents: 900n }]
      : query.sql.includes('"User"') ? [{ isActive: true }] : [claim]);
    await expect(service.withdrawApproval(claim.id, "user-a", unsignedRound.id, "金额填错重改")).resolves.toEqual({ id: claim.id, status: "draft" });

    expect(tx.expenseClaim.update).toHaveBeenCalledWith({ where: { id: claim.id }, data: {
      status: "draft", approvalInstanceId: null, loanOffsetAmountCents: 0n, companyPayableAmountCents: 0n
    } });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({ where: { id: unsignedRound.id }, data: { status: "withdrawn" } });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: { approvalInstanceId: unsignedRound.id, action: "withdraw", actorUserId: "user-a", comment: "金额填错重改" }
    });
    expect(tx.expenseLoanOffsetReservation.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["reserved-1"] }, status: "reserved" },
      data: expect.objectContaining({ status: "released" })
    });
    expect(tx.employeeProjectLoanAccount.update).toHaveBeenCalledWith({ where: { id: "loan-1" }, data: { reservedOffsetAmountCents: 300n } });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "expense_claim.approval.withdraw",
      metadata: { approvalInstanceId: unsignedRound.id, releasedAmountCents: "600", reason: "金额填错重改" }
    }));

    tx.expenseClaim.findUnique.mockResolvedValue({ ...claim, status: "approved_pending_payment" });
    await expect(service.withdrawApproval(claim.id, "user-a", unsignedRound.id)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.approvalInstance.update).toHaveBeenCalledTimes(1);
  });

  it("updates the returned draft bearing decision without updating the original company or payment subject", async () => {
    const updatedAt = new Date("2026-11-12T10:00:00Z");
    const claim = { id: "claim-returned", status: "draft", submittedAt: updatedAt, approvalInstanceId: null,
      approvedAt: null, handledByUserId: "user-a", claimType: "incidental_expense", companyEntityId: "company-1",
      projectId: "project-1", requestedAmountCents: 800n, fundedAmountCents: 0n, updatedAt };
    const { service, tx } = createHarness({ claim });
    tx.expenseClaim.findUnique.mockResolvedValue(claim);
    tx.$queryRaw.mockImplementation(async ({ sql }) => sql.includes('"User"') ? [{ isActive: true }] : [claim]);
    tx.expenseClaim.update.mockResolvedValue(claim);
    await service.editReturnedDraft(claim.id, "user-a", {
      expectedUpdatedAt: updatedAt.toISOString(), reason: "核对后尚无承担公司", costBearingCompanyEntityId: null
    });
    const fields = tx.expenseClaim.update.mock.calls[0][0].data;
    expect(fields).toMatchObject({ costBearingCompanySpecified: true, costBearingCompanyEntityId: null });
    expect(fields).not.toHaveProperty("companyEntityId");
    expect(fields).not.toHaveProperty("paymentSubjectCompanyEntityId");
  });

  it("allows a linked V1 general procurement draft revision to exceed original requestedAmountCents and blocks edits once closed", async () => {
    const updatedAt = new Date("2026-11-12T10:00:00Z");
    const claim = { id: "claim-r", status: "draft", claimType: "incidental_expense", projectId: "project-1",
      companyEntityId: null, generalProcurementId: "procurement-1", incidentalExpenseCategory: "procurement_construction_tools",
      generalProcurementRequestKey: "original-request-key", generalProcurementFingerprint: "original-fingerprint",
      approvalInstanceId: null, handledByUserId: "user-a", fundedAmountCents: 0n, submittedAt: updatedAt, updatedAt, requestedAmountCents: 10n };
    const { service, tx } = createHarness();
    tx.expenseClaim.findUnique.mockResolvedValue(claim);
    tx.$queryRaw.mockImplementation(async (query: { sql: string }) => query.sql.includes('"User"') ? [{ isActive: true }] : [claim]);
    tx.generalProcurement.findUnique.mockResolvedValue({ status: "archived", category: "construction_tools", requestProtocolVersion: 1,
      requestedAmountCents: 10n, projectId: claim.projectId, companyEntityId: "company-1" });
    const input = { reason: "按电热取暖器实际金额更正请款", expectedUpdatedAt: updatedAt.toISOString() };
    tx.expenseClaim.update.mockResolvedValue({ id: claim.id, code: "LXFY-1", claimType: "incidental_expense", status: "draft", updatedAt, requestedAmountCents: 8050n });
    await expect(service.editReturnedDraft(claim.id, "user-a", { ...input, requestedAmountCents: "8050" }))
      .resolves.toEqual({ id: claim.id, code: "LXFY-1", claimType: "incidental_expense", status: "draft", updatedAt, requestedAmountCents: "8050" });
    expect(tx.expenseClaim.aggregate).not.toHaveBeenCalled();
    expect(tx.expenseClaim.update).toHaveBeenCalledWith({
      where: { id: claim.id },
      data: expect.objectContaining({ reason: input.reason, requestedAmountCents: 8050n, updatedAt: expect.any(Date) }),
      select: { id: true, code: true, claimType: true, status: true, updatedAt: true, requestedAmountCents: true, requestedAmountYuan: true }
    });

    // Once the V1 procurement is closed, editing the draft is blocked even if amount stays unchanged
    tx.generalProcurement.findUnique.mockResolvedValue({ status: "closed", category: "construction_tools", requestProtocolVersion: 1,
      requestedAmountCents: 10n, projectId: claim.projectId, companyEntityId: "company-1" });
    await expect(service.editReturnedDraft(claim.id, "user-a", { ...input, requestedAmountCents: "8050" }))
      .rejects.toBeInstanceOf(ConflictException);
    await expect(service.editReturnedDraft(claim.id, "user-a", input))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it("posts frozen reservations as immutable offsets at final reimbursement approval without creating company payment", async () => {
    const claim = { id: "claim-r", claimType: "reimbursement", status: "approval_pending", projectId: "project-1", applicantUserId: "user-a", handledByUserId: "user-a", factWitnessUserId: null, requestedAmountCents: 3000n, loanOffsetAmountCents: 3000n, companyPayableAmountCents: 0n };
    const instance = { id: "approval-r", currentNodeIndex: 0, applicantUserId: "user-a", frozenNodes: [{ name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], candidateUserIds: ["comp-1"], candidateUserIdsByRole: { comprehensive_director: ["comp-1"] } }] };
    const approvalForms = { generateForInstance: jest.fn().mockResolvedValue({ id: "pdf-1" }) };
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(null)
    };
    const { service, tx } = createHarness({
      roles: ["comprehensive_director"],
      approvalForms,
      operatingSources
    });
    tx.$queryRaw
      .mockResolvedValueOnce([claim])
      .mockResolvedValueOnce([instance])
      .mockResolvedValueOnce([{ id: "comp-1", isActive: true, name: "签批人甲" }])
      .mockResolvedValueOnce([{ id: "signature-1", fileId: "file-1", contentSha256: "a".repeat(64) }])
      .mockResolvedValueOnce([{ id: "file-1", contentSha256: "a".repeat(64), storageStatus: "active" }])
      .mockResolvedValueOnce([{ id: "account-1", offsetAmountCents: 0n, reservedOffsetAmountCents: 3000n, balanceAmountCents: 3000n }])
      .mockResolvedValueOnce([{ nextSequenceNo: 5n }]);
    tx.expenseLoanOffsetReservation.findMany.mockResolvedValue([{ id: "reserve-1", loanAccountId: "account-1", amountCents: 3000n }]);
    tx.employeeProjectLoanEntry.create.mockResolvedValue({ id: "loan-entry-offset-1" });
    tx.expenseClaim.update.mockResolvedValue({ id: "claim-r", status: "offset_completed" });

    await expect(service.review("claim-r", "comp-1", { decision: "approve" })).resolves.toEqual({ id: "claim-r", status: "offset_completed", completed: true });
    expect(approvalForms.generateForInstance).toHaveBeenCalledWith("approval-r", "comp-1");
    expect(tx.employeeProjectLoanEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({ entryType: "offset", sourceExpenseClaimId: "claim-r", sourceReservationId: "reserve-1", amountCents: 3000n, balanceDeltaCents: -3000n }) });
    expect(
      operatingSources.appendConfirmedSourceIfEnabledInTransaction
    ).toHaveBeenCalledWith(
      tx,
      {
        projectId: "project-1",
        sourceType: "employee_project_loan_entry",
        sourceBusinessId: "loan-entry-offset-1"
      },
      "comp-1"
    );
    expect(tx.employeeProjectLoanAccount.update).toHaveBeenCalledWith({ where: { id: "account-1" }, data: { offsetAmountCents: 3000n, reservedOffsetAmountCents: 0n, balanceAmountCents: 0n } });
    expect(tx.expenseLoanOffsetReservation.updateMany).toHaveBeenCalledWith({ where: { id: { in: ["reserve-1"] }, status: "reserved" }, data: expect.objectContaining({ status: "posted" }) });
  });

});

it.each(["reimbursement", "incidental_expense"])(
  "registers %s public cash on the existing payment HTTP entry",
  async claimType => {
    const keeper = { ...actor, id: "cash-keeper" };
    const voucherFileId = "cash-keeper-voucher";
    const previousId = "00000000-0000-4000-8000-000000000001";
    const sourceBatchId = "00000000-0000-4000-8000-000000000002";
    const costImpactId = "00000000-0000-4000-8000-000000000004";
    const claim = {
      id: "cash-claim", claimType, status: "approved_pending_payment", projectId: "project-1",
      companyEntityId: "claim-debtor", companyEntityNameSnapshot: "合成申请公司",
      companyPayableAmountCents: 800n, fundedAmountCents: 0n
    };
    const appendSource = jest.fn();
    const { service, tx, prisma, audit } = createHarness({
      roles: ["comprehensive_director"], claim,
      auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) },
      files: { assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue(undefined) },
      operatingSources: { appendConfirmedSourceIfEnabledInTransaction: appendSource }
    });
    tx.expenseClaim.findUnique.mockResolvedValue({ id: claim.id, projectId: claim.projectId });
    const source = { id: sourceBatchId, lineNo: 1, sourceStatus: "pending", sourceName: null,
      projectStatus: "pending", projectId: null, amountYuan: new Prisma.Decimal("100") };
    const previous = {
      id: previousId, accountId: "cash-account", asOfDate: "2026-11-01", version: 1,
      balanceYuan: new Prisma.Decimal("100"), sources: [source]
    };
    const createRegistration = jest.fn().mockResolvedValue({ id: "cash-debit" });
    const createSources = jest.fn();
    const readCustody = jest.fn().mockResolvedValue({ currentCustodianId: keeper.id });
    const writeRevision = jest.fn();
    const findAccount = jest.fn().mockResolvedValue({
      id: "cash-account", kind: "public_cash", companyEntityId: null, company: null, writeRevision: 1
    });
    const findRecorded = jest.fn();
    const createPayment = jest.fn(async ({ data }) => {
      findRecorded.mockResolvedValue(data);
      return data;
    });
    const originalCosts = jest.fn().mockResolvedValue([{ id: costImpactId, amountCents: 800n }]);
    const readLinks = jest.fn().mockResolvedValue([]);
    const createLinks = jest.fn();
    const executeRaw = jest.fn();
    Object.assign(tx, {
      operatingImpactEntry: { findMany: originalCosts },
      expensePublicCashCostLink: { groupBy: readLinks, createMany: createLinks },
      registeredFundAccount: { findUnique: findAccount, update: writeRevision },
      publicCashCustody: { findUnique: readCustody },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn().mockResolvedValue(previous), findFirstOrThrow: jest.fn().mockResolvedValue(previous),
        findMany: jest.fn().mockResolvedValue([{ id: previousId }]), create: createRegistration
      },
      registeredFundPaymentAllocation: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundTransferLine: { findMany: jest.fn().mockResolvedValue([]) },
      fundAccountSourceBatch: { findMany: jest.fn().mockResolvedValue([source]), createMany: createSources },
      registeredOperationalPayment: { create: createPayment, findUnique: findRecorded },
      $executeRaw: executeRaw
    });
    tx.fileObject.findUnique.mockResolvedValue({ id: voucherFileId, uploadedByUserId: keeper.id });
    const controlledVoucher = jest.fn(async (query: Prisma.Sql) => {
      const execution = {
        id: "cash-execution", expenseClaimId: query.values[0], recordedByUserId: query.values[1],
        amountCents: query.values[2], paidAt: query.values[3], paymentMethod: query.values[4],
        voucherFileId: query.values[5], note: query.values[6]
      };
      tx.expenseClaimPaymentExecution.findUnique.mockResolvedValue(execution);
      return [{ id: execution.id }];
    });
    tx.$queryRaw.mockImplementation(async (query: Prisma.Sql) =>
      query.sql.includes("jg_record_expense_public_cash_voucher") ? controlledVoucher(query) : [claim]);
    tx.expenseClaim.update.mockImplementation(async ({ data }) => {
      Object.assign(claim, data);
      return claim;
    });
    const productionFunding = jest.requireActual<typeof import("../fund-account/registered-operational-payment")>(
      "../fund-account/registered-operational-payment"
    );
    jest.mocked(appendRegisteredOperationalPayment).mockImplementation(productionFunding.appendRegisteredOperationalPayment);
    jest.mocked(readRegisteredOperationalPayment).mockImplementation(productionFunding.readRegisteredOperationalPayment);

    const testModule = await Test.createTestingModule({
      controllers: [ExpenseClaimController],
      providers: [{ provide: ExpenseClaimService, useValue: service }, { provide: FileService, useValue: {} }]
    }).compile();
    const app = testModule.createNestApplication({ logger: false });
    app.use((request: { user?: typeof actor }, _response: unknown, next: () => void) => {
      request.user = keeper;
      next();
    });
    app.useGlobalGuards(new PermissionGuard(new Reflector(), prisma as never));
    app.useGlobalPipes(createApiValidationPipe());
    const registeredFunding = {
      scopeKey: "public_cash", expectedRegistrationId: previousId,
      sourceAllocations: [{ sourceBatchId, amountCents: "800" }],
      costAllocations: [{ costImpactId, amountCents: "300" }]
    };
    const previousSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    const testSecret = "isolated-expense-cash-write-authority";
    process.env.OPERATING_LEDGER_DB_WRITE_SECRET = testSecret;
    try {
      await app.listen(0, "127.0.0.1");
      const url = `${await app.getUrl()}/expense-claims/cash-claim/payments`;
      const post = (funding = registeredFunding) => fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ amountCents: "800", paidAt: "2026-11-05", paymentMethod: "现金",
          voucherFileId, confirmationPassword: "synthetic-only", registeredFunding: funding })
      });
      expect((await post({ ...registeredFunding, scopeKey: "company:claim-debtor" })).status).toBe(403);
      // The synthetic Prisma fixture does not roll back writes. Check wrong
      // custody directly before testing the real HTTP commit and replay.
      readCustody.mockResolvedValueOnce({ currentCustodianId: "previous-keeper" });
      await expect(productionFunding.appendRegisteredOperationalPayment(tx as never, {
        sourceType: "expense_claim_payment_execution", executionId: "not-posted", actorUserId: keeper.id,
        projectId: claim.projectId, originalDebtorCompanyId: claim.companyEntityId, amountCents: 800n,
        paidAt: new Date("2026-11-05"), funding: registeredFunding
      })).rejects.toThrow(ForbiddenException);
      expect(writeRevision).not.toHaveBeenCalled();
      expect(createPayment).not.toHaveBeenCalled();
      controlledVoucher.mockRejectedValueOnce(Object.assign(new Error("collision"), {
        code: "P2010",
        meta: { code: "P0A24", message: "EXPENSE_PUBLIC_CASH_VOUCHER_COLLISION" }
      }));
      expect((await post()).status).toBe(409);
      expect(writeRevision).not.toHaveBeenCalled();
      expect(createPayment).not.toHaveBeenCalled();

      const receipt = await post();
      expect({ status: receipt.status, body: await receipt.json() }).toMatchObject({
        status: 201,
        body: { id: "cash-execution", paidAmountCents: "800", status: "paid",
          registeredFunding: { actualPayerKind: "public_cash", actualPayerCompanyId: null, relationshipEntryId: null } }
      });
      const replay = await post();
      expect({ status: replay.status, body: await replay.json() }).toMatchObject({
        status: 201, body: { id: "cash-execution", paidAmountCents: "800", status: "paid" }
      });
      expect((await post({ ...registeredFunding, costAllocations: [{ costImpactId, amountCents: "301" }] })).status).toBe(409);
      expect((await post({ ...registeredFunding, expectedRegistrationId: "00000000-0000-4000-8000-000000000003" })).status).toBe(409);
      expect(writeRevision).toHaveBeenCalledTimes(1);
      expect(controlledVoucher).toHaveBeenCalledTimes(2);
      expect(controlledVoucher.mock.calls[1][0].values)
        .toEqual([claim.id, keeper.id, 800n, new Date("2026-11-05"), "现金", voucherFileId, null, previousId, testSecret]);
      expect(tx.expenseClaimPaymentExecution.create).not.toHaveBeenCalled();
      expect(createRegistration.mock.calls[0][0].data.balanceYuan.toFixed(4)).toBe("92.0000");
      expect(createSources.mock.calls[0][0].data).toMatchObject([
        { previousSourceBatchId: sourceBatchId, sourceStatus: "pending", sourceName: null }
      ]);
      expect(createSources.mock.calls[0][0].data[0].amountYuan.toFixed(4)).toBe("92.0000");
      expect(executeRaw.mock.calls.filter(([query]) =>
        String(query).includes('FundAccountBalanceRegistration_transfer_capacity')
      )).toHaveLength(1);
      expect(createPayment).toHaveBeenCalledTimes(1);
      expect(createPayment.mock.calls[0][0].data).toMatchObject({
        actualPayerCompanyId: null, actualPayerName: "公共现金", originalDebtorCompanyId: claim.companyEntityId,
        allocations: { create: [{ sourceBatchId, amountCents: 800n }] }
      });
      expect(originalCosts).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          projectId: claim.projectId, impactKind: "confirmed_cost",
          fact: expect.objectContaining({ sourceBusinessId: claim.id, sourceType: "expense_claim_approval" })
        })
      }));
      expect(createLinks).toHaveBeenCalledTimes(1);
      expect(createLinks).toHaveBeenCalledWith({ data: [{ operationalPaymentId: createPayment.mock.calls[0][0].data.id,
        costImpactId, amountCents: 300n }] });
      expect(appendSource).toHaveBeenCalledTimes(1);
      const payments = audit.record.mock.calls.filter(([, event]) =>
        event.action === "expense_claim.reimbursement.payment.record" || event.action === "incidental_expense.payment.record"
      );
      expect(payments).toHaveLength(1);
    } finally {
      if (previousSecret === undefined) delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
      else process.env.OPERATING_LEDGER_DB_WRITE_SECRET = previousSecret;
      jest.mocked(appendRegisteredOperationalPayment).mockReset();
      jest.mocked(readRegisteredOperationalPayment).mockReset().mockResolvedValue(null);
      await app.close();
    }
  }
);

describe("登记资金报销补付", () => {
  const registeredFunding = { scopeKey: "company:actual", expectedRegistrationId: "registration-1",
    sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "800" }] };
  const body = { amountCents: "800", paidAt: "2020-07-24", paymentMethod: "银行转账",
    voucherFileId: "voucher-1", confirmationPassword: "current-password", registeredFunding };
  const receipt = { actualPayerCompanyId: "actual-company", relationshipEntryId: "debt-1" };
  const first = { id: "execution-1", expenseClaimId: "claim-1", amountCents: 800n, paidAt: new Date(body.paidAt),
    paymentMethod: body.paymentMethod, voucherFileId: body.voucherFileId, recordedByUserId: "finance-1", note: null };

  function setup(existing: boolean, companyName = "原债务公司") {
    jest.mocked(appendRegisteredOperationalPayment).mockReset().mockResolvedValue(receipt);
    jest.mocked(readRegisteredOperationalPayment).mockReset().mockResolvedValue(existing ? receipt : null);
    const { service, tx, audit } = createHarness({
      roles: ["finance_staff"],
      claim: { id: "claim-1", claimType: "reimbursement", status: "partially_paid", projectId: "project-1",
        companyEntityId: "original-debtor", companyEntityNameSnapshot: companyName,
        paymentSubjectCompanyEntityId: "approved-payer", companyPayableAmountCents: 1800n,
        fundedAmountCents: existing ? 800n : 0n },
      auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) }
    });
    tx.expenseClaimPaymentExecution.findUnique.mockResolvedValue(existing ? first : null);
    tx.expenseClaimPaymentExecution.create.mockResolvedValue(first);
    tx.fileObject.findUnique.mockResolvedValue({ id: "voucher-1", uploadedByUserId: "finance-1" });
    return { service, tx, audit };
  }

  it("posts once by the execution and frozen original debtor, without a second project allocation", async () => {
    const { service, tx, audit } = setup(false);
    await expect(service.recordPayment("claim-1", "finance-1", body)).resolves.toEqual({
      id: "execution-1", expenseClaimId: "claim-1", paidAmountCents: "800", status: "partially_paid", registeredFunding: receipt
    });
    expect(appendRegisteredOperationalPayment).toHaveBeenCalledWith(tx, {
      sourceType: "expense_claim_payment_execution", executionId: "execution-1", actorUserId: "finance-1",
      projectId: "project-1", originalDebtorCompanyId: "original-debtor", amountCents: 800n,
      paidAt: new Date(body.paidAt), effectiveRoles: ["finance_staff"], funding: registeredFunding
    });
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it("returns the stored registered funding receipt for the same voucher without writing again", async () => {
    const { service, tx, audit } = setup(true);
    await expect(service.recordPayment("claim-1", "finance-1", body)).resolves.toMatchObject({ id: first.id, registeredFunding: receipt });
    expect(readRegisteredOperationalPayment).toHaveBeenCalledWith(tx, expect.objectContaining({ executionId: first.id, funding: registeredFunding }));
    expect(appendRegisteredOperationalPayment).not.toHaveBeenCalled();
    expect(tx.expenseClaimPaymentExecution.create).not.toHaveBeenCalled();
    expect(tx.expenseClaim.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("does not add registered funding to an already recorded historical execution", async () => {
    const { service, tx } = setup(true);
    jest.mocked(readRegisteredOperationalPayment).mockRejectedValueOnce(new ConflictException("资金凭据与本次提交不同"));
    await expect(service.recordPayment("claim-1", "finance-1", body)).rejects.toThrow("资金凭据与本次提交不同");
    expect(appendRegisteredOperationalPayment).not.toHaveBeenCalled();
    expect(tx.expenseClaim.update).not.toHaveBeenCalled();
  });

  it("does not write or fall back to legacy funding after a registered replay mismatch", async () => {
    const { service, tx, audit } = setup(true);
    jest.mocked(readRegisteredOperationalPayment).mockRejectedValueOnce(new ConflictException("资金凭据与本次提交不同"));
    await expect(service.recordPayment("claim-1", "finance-1", body)).rejects.toThrow("资金凭据与本次提交不同");
    expect(appendRegisteredOperationalPayment).not.toHaveBeenCalled();
    expect(tx.expenseClaim.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("returns the frozen company only for registered rows in authorized payment history", async () => {
    const { service, tx } = createHarness();
    tx.expenseClaim.findFirst.mockResolvedValue({
      id: "claim-1", code: "BX-1", claimType: "reimbursement", status: "partially_paid",
      projectId: "project-1", applicantUserId: "user-a", handledByUserId: "user-a",
      requestedAmountCents: 1800n, loanOffsetAmountCents: 0n, companyPayableAmountCents: 1800n,
      fundedAmountCents: 1000n, paymentSubjectCompanyEntityId: "later-claim-payer",
      companyEntityId: "original-debtor", companyEntityNameSnapshot: "原债务公司"
    });
    tx.expenseClaimLine.findMany.mockResolvedValue([]);
    tx.expenseClaimPaymentExecution.findMany.mockResolvedValue([
      { ...first, registeredOperationalPayment: { id: "debt-1", actualPayerCompanyId: "actual-company",
        actualPayerName: "实付公司", originalDebtorCompanyId: "original-debtor" } },
      { id: "history", amountCents: 200n, registeredOperationalPayment: null }
    ]);
    const result = await service.getMine("claim-1", "user-a");
    expect(result.originalDebtorCompanyId).toBe("original-debtor");
    expect(result.paymentExecutions).toMatchObject([
      { id: first.id, amountCents: "800", registeredFunding: {
        actualPayerCompanyId: "actual-company", actualPayerName: "实付公司",
        originalDebtorCompanyId: "original-debtor", relationshipEntryId: "debt-1"
      } },
      { id: "history", amountCents: "200" }
    ]);
    expect(result.paymentExecutions[1]).not.toHaveProperty("registeredFunding");
  });

  it("rejects unresolved original debt while retaining the existing claim", async () => {
    const { service, tx } = setup(false, "");
    await expect(service.recordPayment("claim-1", "finance-1", body)).rejects.toThrow("归属待核对");
    expect(tx.expenseClaimPaymentExecution.create).not.toHaveBeenCalled();
    expect(appendRegisteredOperationalPayment).not.toHaveBeenCalled();
  });

  it("P0-9: passes effective costBearingCompanyEntityId (null or company B) as originalDebtorCompanyId instead of stale claim.companyEntityId", async () => {
    // 1. After adjustPaymentSubject sets costBearingCompanySpecified=true, costBearingCompanyEntityId=null (project-borne) while companyEntityId stays "co-a"
    jest.mocked(appendRegisteredOperationalPayment).mockReset().mockResolvedValue({
      actualPayerCompanyId: "co-b",
      relationshipEntryId: null
    });
    jest.mocked(readRegisteredOperationalPayment).mockReset().mockResolvedValue(null);
    const projBorne = createHarness({
      roles: ["finance_staff"],
      claim: {
        id: "claim-p09-1",
        claimType: "reimbursement",
        status: "approved_pending_payment",
        projectId: "project-1",
        companyEntityId: "co-a",
        companyEntityNameSnapshot: "甲公司",
        costBearingCompanySpecified: true,
        costBearingCompanyEntityId: null,
        paymentSubjectKind: "company",
        paymentSubjectCompanyEntityId: "co-b",
        companyPayableAmountCents: 800n,
        fundedAmountCents: 0n
      },
      auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) }
    });
    projBorne.tx.expenseClaimPaymentExecution.findUnique.mockResolvedValue(null);
    projBorne.tx.expenseClaimPaymentExecution.create.mockResolvedValue({
      ...first,
      id: "exec-p09-1",
      expenseClaimId: "claim-p09-1"
    });
    projBorne.tx.fileObject.findUnique.mockResolvedValue({ id: "voucher-1", uploadedByUserId: "finance-1" });

    await projBorne.service.recordPayment("claim-p09-1", "finance-1", body);
    expect(appendRegisteredOperationalPayment).toHaveBeenCalledWith(
      projBorne.tx,
      expect.objectContaining({
        executionId: "exec-p09-1",
        projectId: "project-1",
        originalDebtorCompanyId: null
      })
    );

    // 2. After adjustPaymentSubject switches costBearingCompanyEntityId to "co-b" while companyEntityId remains "co-a"
    jest.mocked(appendRegisteredOperationalPayment).mockReset().mockResolvedValue({
      actualPayerCompanyId: "co-b",
      relationshipEntryId: null
    });
    const companyBSwitched = createHarness({
      roles: ["finance_staff"],
      claim: {
        id: "claim-p09-2",
        claimType: "reimbursement",
        status: "approved_pending_payment",
        projectId: "project-1",
        companyEntityId: "co-a",
        companyEntityNameSnapshot: "甲公司",
        costBearingCompanySpecified: true,
        costBearingCompanyEntityId: "co-b",
        paymentSubjectKind: "company",
        paymentSubjectCompanyEntityId: "co-b",
        companyPayableAmountCents: 800n,
        fundedAmountCents: 0n
      },
      auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) }
    });
    companyBSwitched.tx.expenseClaimPaymentExecution.findUnique.mockResolvedValue(null);
    companyBSwitched.tx.expenseClaimPaymentExecution.create.mockResolvedValue({
      ...first,
      id: "exec-p09-2",
      expenseClaimId: "claim-p09-2"
    });
    companyBSwitched.tx.fileObject.findUnique.mockResolvedValue({ id: "voucher-1", uploadedByUserId: "finance-1" });

    await companyBSwitched.service.recordPayment("claim-p09-2", "finance-1", body);
    expect(appendRegisteredOperationalPayment).toHaveBeenCalledWith(
      companyBSwitched.tx,
      expect.objectContaining({
        executionId: "exec-p09-2",
        projectId: "project-1",
        originalDebtorCompanyId: "co-b"
      })
    );

    // 3. getMine exposes effective originalDebtorCompanyId (null for project-borne, co-b when switched) rather than stale companyEntityId
    const detailHarness = createHarness();
    detailHarness.tx.expenseClaim.findFirst.mockResolvedValue({
      id: "claim-p09-detail",
      code: "BX-P09-D1",
      claimType: "reimbursement",
      status: "approved_pending_payment",
      projectId: "project-1",
      applicantUserId: "user-a",
      handledByUserId: "user-a",
      requestedAmountCents: 1800n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 1800n,
      fundedAmountCents: 0n,
      companyEntityId: "co-a",
      companyEntityNameSnapshot: "甲公司",
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: null,
      paymentSubject: "public_cash",
      paymentSubjectCompanyEntityId: null,
      paymentSubjectNameSnapshot: "公共现金"
    });
    detailHarness.tx.expenseClaimLine.findMany.mockResolvedValue([]);
    detailHarness.tx.expenseClaimPaymentExecution.findMany.mockResolvedValue([]);
    const projDetail = await detailHarness.service.getMine("claim-p09-detail", "user-a");
    expect(projDetail.originalDebtorCompanyId).toBeNull();

    detailHarness.tx.expenseClaim.findFirst.mockResolvedValue({
      id: "claim-p09-detail-2",
      code: "BX-P09-D2",
      claimType: "reimbursement",
      status: "approved_pending_payment",
      projectId: "project-1",
      applicantUserId: "user-a",
      handledByUserId: "user-a",
      requestedAmountCents: 1800n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 1800n,
      fundedAmountCents: 0n,
      companyEntityId: "co-a",
      companyEntityNameSnapshot: "甲公司",
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: "co-b",
      paymentSubject: "company",
      paymentSubjectCompanyEntityId: "co-b",
      paymentSubjectNameSnapshot: "乙公司"
    });
    const companyBDetail = await detailHarness.service.getMine("claim-p09-detail-2", "user-a");
    expect(companyBDetail.originalDebtorCompanyId).toBe("co-b");
  });
});

describe("第一批：公共现金作为拟付款主体与项目成本归属", () => {
  const sampleLine = {
    expenseCategory: "现场材料",
    occurredOn: "2026-12-08",
    purpose: "一标零星材料",
    receiptCount: 1,
    amountYuan: "5481.0000",
    evidenceType: "receipt_or_other" as const
  };

  it("allows creating project reimbursement with paymentSubjectKind=public_cash and defaults cost bearing to project", async () => {
    const { service, tx } = createHarness();
    tx.expenseClaim.create.mockResolvedValue({
      id: "claim-cash-1",
      code: "BX-20261208-009",
      status: "draft",
      requestedAmountCents: 548100n,
      requestedAmountYuan: new Prisma.Decimal("5481.0000")
    });

    await service.create("user-a", {
      claimType: "reimbursement",
      projectId: "project-1",
      applicantUserId: "user-a",
      paymentSubjectKind: "public_cash",
      reason: "一标零星材料",
      requestedAmountYuan: "5481.0000",
      lines: [sampleLine]
    });

    expect(tx.expenseClaim.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          companyEntityId: null,
          companyEntityNameSnapshot: null,
          paymentSubject: "public_cash",
          paymentSubjectCompanyEntityId: null,
          paymentSubjectNameSnapshot: "公共现金",
          costBearingCompanySpecified: true,
          costBearingCompanyEntityId: null
        })
      })
    );
  });

  it("allows creating project reimbursement with paymentSubjectKind=pending and rejects pending for company daily", async () => {
    const { service, tx } = createHarness();
    tx.expenseClaim.create.mockResolvedValue({
      id: "claim-pending-1",
      code: "BX-20261208-010",
      status: "draft",
      requestedAmountCents: 548100n,
      requestedAmountYuan: new Prisma.Decimal("5481.0000")
    });

    await service.create("user-a", {
      claimType: "reimbursement",
      projectId: "project-1",
      applicantUserId: "user-a",
      paymentSubjectKind: "pending",
      reason: "待定付款方式",
      requestedAmountYuan: "5481.0000",
      lines: [sampleLine]
    });

    expect(tx.expenseClaim.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          companyEntityId: null,
          paymentSubject: "pending",
          paymentSubjectNameSnapshot: "待付款时确定",
          costBearingCompanySpecified: true,
          costBearingCompanyEntityId: null
        })
      })
    );

    await expect(
      service.create("user-a", {
        claimType: "reimbursement",
        paymentSubjectKind: "pending",
        reason: "公司日常不能待定",
        requestedAmountYuan: "5481.0000",
        lines: [sampleLine]
      })
    ).rejects.toThrow("非项目（公司日常）费用请明确承担主体公司或公共现金");
  });

  it("allows non-project daily reimbursement with paymentSubjectKind=public_cash", async () => {
    const { service, tx } = createHarness();
    tx.expenseClaim.create.mockResolvedValue({
      id: "claim-daily-cash",
      code: "BX-20261208-011",
      status: "draft",
      requestedAmountCents: 548100n,
      requestedAmountYuan: new Prisma.Decimal("5481.0000")
    });

    await service.create("user-a", {
      claimType: "reimbursement",
      applicantUserId: "user-a",
      paymentSubjectKind: "public_cash",
      reason: "公司日常现金采购",
      requestedAmountYuan: "5481.0000",
      lines: [sampleLine]
    });

    expect(tx.expenseClaim.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          projectId: undefined,
          companyEntityId: null,
          paymentSubject: "public_cash",
          paymentSubjectNameSnapshot: "公共现金"
        })
      })
    );
  });

  it("retroactively adjusts an approved unpaid reimbursement to public_cash and project-borne cost (BX-20261208-004)", async () => {
    const { service, tx, audit } = createHarness({
      roles: ["finance_director"],
      claim: {
        id: "bx-004",
        code: "BX-20261208-004",
        claimType: "reimbursement",
        status: "approved_pending_payment",
        projectId: "project-1",
        companyEntityId: "co-xiongcheng",
        companyEntityNameSnapshot: "云南雄程商贸有限公司",
        paymentSubject: "company",
        paymentSubjectCompanyEntityId: "co-xiongcheng",
        paymentSubjectNameSnapshot: "云南雄程商贸有限公司",
        costBearingCompanySpecified: false,
        costBearingCompanyEntityId: null,
        fundedAmountCents: 0n
      }
    });
    tx.expenseClaim.update.mockResolvedValue({
      id: "bx-004",
      paymentSubject: "public_cash",
      paymentSubjectCompanyEntityId: null,
      paymentSubjectNameSnapshot: "公共现金",
      paymentSubjectAdjustmentReason: "实际由项目公共现金支付，成本归属本项目",
      paymentSubjectAdjustedAt: new Date("2026-12-08T10:00:00Z"),
      paymentSubjectAdjustedByUserId: "finance-director-1",
      paymentSubjectAdjustedByRoleKey: "finance_director",
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: null
    });

    const result = await service.adjustPaymentSubject("bx-004", "finance-director-1", {
      paymentSubjectKind: "public_cash",
      costBearingScope: "project",
      reason: "实际由项目公共现金支付，成本归属本项目"
    });

    expect(result).toMatchObject({
      paymentSubject: "public_cash",
      paymentSubjectCompanyEntityId: null,
      paymentSubjectNameSnapshot: "公共现金",
      costBearingCompanySpecified: true,
      costBearingCompanyEntityId: null
    });
    expect(tx.expenseClaim.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "bx-004" },
        data: expect.objectContaining({
          paymentSubject: "public_cash",
          paymentSubjectCompanyEntityId: null,
          paymentSubjectNameSnapshot: "公共现金",
          costBearingCompanySpecified: true,
          costBearingCompanyEntityId: null
        })
      })
    );
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "expense_claim.payment_subject.adjust",
        metadata: expect.objectContaining({
          paymentSubject: "public_cash",
          costBearingScope: "project"
        })
      })
    );
  });

  it("enforces V1 general procurement submit role matrix and blocks closed or unarchived procurements", async () => {
    const runV1Submit = async (opts: {
      claimType: "incidental_expense" | "reimbursement";
      actorId: string;
      claimApplicantId: string;
      gpStatus: string;
      gpApplicantId: string;
      globalRoleKeys: string[];
      projectRoleKeys: string[];
    }) => {
      const claim = {
        id: "claim-v1-submit",
        claimType: opts.claimType,
        status: "draft",
        projectId: "project-1",
        actualPurchaseBatchId: null,
        applicantUserId: opts.claimApplicantId,
        companyEntityId: null,
        requestedAmountCents: 8050n,
        handledByUserId: opts.actorId,
        factWitnessUserId: null
      };
      const harness = createHarness({
        claim,
        approvalAssignments: [
          { userId: "comp-1", positionId: "position-comp", role: "comprehensive_director" },
          { userId: "pm-1", positionId: "position-pm", role: "project_manager" },
          { userId: "finance-1", positionId: "position-finance", role: "finance_director" },
          { userId: "deputy-1", positionId: "position-deputy", role: "deputy_general_manager" },
          { userId: "leader-1", positionId: "position-leader", role: "general_manager" }
        ]
      });
      harness.tx.$queryRaw
        .mockResolvedValueOnce([{ id: "gp-v1-1" }])
        .mockResolvedValueOnce([claim])
        .mockResolvedValueOnce([]);
      harness.visibility.effectiveRoleScopesInTransaction.mockResolvedValue({
        globalRoleKeys: opts.globalRoleKeys,
        projectRoleKeys: opts.projectRoleKeys
      });
      harness.tx.generalProcurement.findUnique.mockResolvedValue({
        id: "gp-v1-1",
        requestProtocolVersion: 1,
        status: opts.gpStatus,
        applicantUserId: opts.gpApplicantId,
        projectId: "project-1"
      });
      harness.tx.expenseClaim.findUnique
        .mockResolvedValueOnce({
          generalProcurementId: "gp-v1-1",
          spotProcurementId: null,
          costBearingCompanySpecified: false,
          costBearingCompanyEntityId: null
        })
        .mockResolvedValueOnce({
          ...claim,
          generalProcurementId: "gp-v1-1",
          status: "approval_pending",
          approvalInstanceId: "approval-v1",
          loanOffsetAmountCents: 0n,
          companyPayableAmountCents: 8050n
        });
      harness.tx.approvalInstance.create.mockResolvedValue({ id: "approval-v1" });
      harness.tx.expenseClaim.update.mockResolvedValue({ id: claim.id, status: "approval_pending" });
      return harness.service.submit(claim.id, opts.actorId);
    };

    // Allowed direct-payment submitters on archived V1 GP: comprehensive_director, comprehensive_staff (global/project), original GP applicant
    await expect(
      runV1Submit({
        claimType: "incidental_expense",
        actorId: "dir-1",
        claimApplicantId: "dir-1",
        gpStatus: "archived",
        gpApplicantId: "orig-1",
        globalRoleKeys: ["comprehensive_director"],
        projectRoleKeys: []
      })
    ).resolves.toMatchObject({ status: "approval_pending" });

    await expect(
      runV1Submit({
        claimType: "incidental_expense",
        actorId: "staff-1",
        claimApplicantId: "staff-1",
        gpStatus: "archived",
        gpApplicantId: "orig-1",
        globalRoleKeys: ["comprehensive_staff"],
        projectRoleKeys: []
      })
    ).resolves.toMatchObject({ status: "approval_pending" });

    await expect(
      runV1Submit({
        claimType: "incidental_expense",
        actorId: "proj-staff-1",
        claimApplicantId: "proj-staff-1",
        gpStatus: "archived",
        gpApplicantId: "orig-1",
        globalRoleKeys: [],
        projectRoleKeys: ["comprehensive_staff"]
      })
    ).resolves.toMatchObject({ status: "approval_pending" });

    await expect(
      runV1Submit({
        claimType: "incidental_expense",
        actorId: "orig-1",
        claimApplicantId: "orig-1",
        gpStatus: "archived",
        gpApplicantId: "orig-1",
        globalRoleKeys: ["employee"],
        projectRoleKeys: []
      })
    ).resolves.toMatchObject({ status: "approval_pending" });

    // Unrelated user blocked from submitting V1 GP direct payment
    await expect(
      runV1Submit({
        claimType: "incidental_expense",
        actorId: "stranger-1",
        claimApplicantId: "stranger-1",
        gpStatus: "archived",
        gpApplicantId: "orig-1",
        globalRoleKeys: ["employee"],
        projectRoleKeys: []
      })
    ).rejects.toThrow(ForbiddenException);

    // Advance reimbursement on archived V1 GP: self allowed, proxy blocked
    await expect(
      runV1Submit({
        claimType: "reimbursement",
        actorId: "emp-advance",
        claimApplicantId: "emp-advance",
        gpStatus: "archived",
        gpApplicantId: "orig-1",
        globalRoleKeys: ["employee"],
        projectRoleKeys: []
      })
    ).resolves.toMatchObject({ status: "approval_pending" });

    await expect(
      runV1Submit({
        claimType: "reimbursement",
        actorId: "staff-1",
        claimApplicantId: "emp-advance",
        gpStatus: "archived",
        gpApplicantId: "orig-1",
        globalRoleKeys: ["comprehensive_staff"],
        projectRoleKeys: []
      })
    ).rejects.toThrow(ForbiddenException);

    // Closed or approved_pending_archive V1 GP blocked from submission
    await expect(
      runV1Submit({
        claimType: "incidental_expense",
        actorId: "dir-1",
        claimApplicantId: "dir-1",
        gpStatus: "closed",
        gpApplicantId: "orig-1",
        globalRoleKeys: ["comprehensive_director"],
        projectRoleKeys: []
      })
    ).rejects.toThrow(ConflictException);

    await expect(
      runV1Submit({
        claimType: "reimbursement",
        actorId: "emp-advance",
        claimApplicantId: "emp-advance",
        gpStatus: "approved_pending_archive",
        gpApplicantId: "orig-1",
        globalRoleKeys: ["employee"],
        projectRoleKeys: []
      })
    ).rejects.toThrow(ConflictException);
  });

  it("lists both V1 archived general procurements and V1 approved_in_progress spot procurements for advance reimbursement", async () => {
    const { service, prisma } = createHarness();
    const gpFindMany = jest.fn().mockResolvedValue([
      {
        id: "gp-v1",
        code: "ZHCG-20261124-001",
        requestProtocolVersion: 1,
        scope: "project",
        projectId: "project-1",
        category: "office_supplies",
        reason: "购买电热取暖器",
        estimatedAmount: null,
        requestedAmountCents: 10n,
        applicantNameSnapshot: "张综合",
        updatedAt: new Date("2026-12-10T01:00:00.000Z")
      },
      {
        id: "gp-v2",
        code: "ZHCG-20261210-002",
        requestProtocolVersion: 2,
        scope: "company_daily",
        projectId: null,
        category: "equipment",
        reason: "采购显示器",
        estimatedAmount: new Prisma.Decimal("1200.0000"),
        requestedAmountCents: null,
        applicantNameSnapshot: "李综合",
        updatedAt: new Date("2026-12-10T02:00:00.000Z")
      }
    ]);
    const spFindMany = jest.fn().mockResolvedValue([
      {
        id: "sp-v1",
        code: "LXCG-20261120-001",
        projectId: "project-1",
        currentVersionId: "sp-v1-ver",
        applicantUserId: "emp-1",
        updatedAt: new Date("2026-12-10T03:00:00.000Z")
      }
    ]);
    const spVersionFindMany = jest.fn().mockResolvedValue([
      {
        id: "sp-v1-ver",
        procurementId: "sp-v1",
        reason: "现场零星五金",
        estimatedTotalAmount: null,
        totalAmountCents: 35000n,
        applicationNameSnapshot: "王现场"
      }
    ]);
    Object.assign(prisma, {
      generalProcurement: { findMany: gpFindMany },
      spotProcurement: { findMany: spFindMany },
      spotProcurementVersion: { findMany: spVersionFindMany }
    });
    prisma.project.findMany.mockResolvedValue([{ id: "project-1", name: "示范项目" }]);
    prisma.user.findMany.mockResolvedValue([{ id: "emp-1", name: "王现场" }]);

    const result = await service.selectableAdvanceProcurements("user-a", {});

    expect(gpFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            {
              OR: [
                { requestProtocolVersion: 2, status: "approved_pending_procurement" },
                { requestProtocolVersion: 1, status: "archived" }
              ]
            }
          ])
        })
      })
    );
    expect(spVersionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["sp-v1-ver"] }, requestProtocolVersion: { in: [1, 2] } }
      })
    );
    expect(result.items).toEqual([
      expect.objectContaining({
        kind: "spot_material",
        id: "sp-v1",
        code: "LXCG-20261120-001",
        estimatedAmount: "350.00"
      }),
      expect.objectContaining({
        kind: "general",
        id: "gp-v2",
        code: "ZHCG-20261210-002",
        estimatedAmount: "1200"
      }),
      expect.objectContaining({
        kind: "general",
        id: "gp-v1",
        code: "ZHCG-20261124-001",
        estimatedAmount: "0.10"
      })
    ]);
  });

  it("allows employee advance reimbursement linked to V1 archived general procurement and V1 approved_in_progress spot procurement without amount cap", async () => {
    const buildAdvanceHarness = () => {
      const harness = createHarness({ roles: ["employee"] });
      harness.tx.user.findUnique.mockResolvedValue({ id: "user-a", name: "垫付员工", phone: "13800000001", isActive: true });
      harness.tx.project.findFirst.mockResolvedValue({ id: "project-1" });
      harness.tx.expenseClaim.create.mockResolvedValue({ id: "claim-adv-1", status: "draft" });
      (harness.tx as Record<string, unknown>).spotProcurement = { findUnique: jest.fn() };
      (harness.tx as Record<string, unknown>).spotProcurementVersion = { findUnique: jest.fn() };
      return harness;
    };

    // 1) V1 archived general procurement (0.10 yuan original) -> 80.50 yuan advance reimbursement succeeds
    const gpHarness = buildAdvanceHarness();
    gpHarness.tx.generalProcurement.findUnique.mockResolvedValue({
      id: "gp-v1",
      requestProtocolVersion: 1,
      status: "archived",
      scope: "project",
      projectId: "project-1"
    });
    const gpClaim = await gpHarness.service.create("user-a", {
      claimType: "reimbursement",
      generalProcurementId: "gp-v1",
      projectId: "project-1",
      paymentSubjectKind: "pending",
      applicantUserId: "user-a",
      reason: "垫付购买电热取暖器",
      requestedAmountCents: "8050",
      lines: [
        {
          expenseCategory: "办公用品",
          occurredOn: "2026-12-10",
          purpose: "电热取暖器",
          receiptCount: 1,
          amountCents: "8050",
          evidenceType: "invoice"
        }
      ]
    });
    expect(gpClaim).toMatchObject({ id: "claim-adv-1", status: "draft", requestedAmountCents: "8050" });

    // Closed V1 GP blocked
    gpHarness.tx.generalProcurement.findUnique.mockResolvedValue({
      id: "gp-v1",
      requestProtocolVersion: 1,
      status: "closed",
      scope: "project",
      projectId: "project-1"
    });
    await expect(
      gpHarness.service.create("user-a", {
        claimType: "reimbursement",
        generalProcurementId: "gp-v1",
        projectId: "project-1",
        paymentSubjectKind: "pending",
        applicantUserId: "user-a",
        reason: "办结后垫付应被拒",
        requestedAmountCents: "8050",
        lines: [
          {
            expenseCategory: "办公用品",
            occurredOn: "2026-12-10",
            purpose: "电热取暖器",
            receiptCount: 1,
            amountCents: "8050",
            evidenceType: "invoice"
          }
        ]
      })
    ).rejects.toThrow(ConflictException);

    // 2) V1 approved_in_progress spot procurement -> advance reimbursement succeeds; project mismatch & non-self rejected
    const spHarness = buildAdvanceHarness();
    const spMock = spHarness.tx as unknown as {
      spotProcurement: { findUnique: jest.Mock };
      spotProcurementVersion: { findUnique: jest.Mock };
    };
    spMock.spotProcurement.findUnique.mockResolvedValue({
      id: "sp-v1",
      status: "approved_in_progress",
      projectId: "project-1",
      currentVersionId: "sp-v1-ver"
    });
    spMock.spotProcurementVersion.findUnique.mockResolvedValue({ requestProtocolVersion: 1 });

    const spClaim = await spHarness.service.create("user-a", {
      claimType: "reimbursement",
      spotProcurementId: "sp-v1",
      projectId: "project-1",
      paymentSubjectKind: "pending",
      applicantUserId: "user-a",
      reason: "垫付零星五金材料",
      requestedAmountCents: "15200",
      lines: [
        {
          expenseCategory: "零星材料",
          occurredOn: "2026-12-10",
          purpose: "螺丝与扎带",
          receiptCount: 1,
          amountCents: "15200",
          evidenceType: "invoice"
        }
      ]
    });
    expect(spClaim).toMatchObject({ id: "claim-adv-1", status: "draft", requestedAmountCents: "15200" });

    // Non-self applicant rejected
    await expect(
      spHarness.service.create("user-a", {
        claimType: "reimbursement",
        spotProcurementId: "sp-v1",
        projectId: "project-1",
        paymentSubjectKind: "pending",
        applicantUserId: "user-b",
        reason: "代他人垫付应被拒",
        requestedAmountCents: "15200",
        lines: [
          {
            expenseCategory: "零星材料",
            occurredOn: "2026-12-10",
            purpose: "螺丝与扎带",
            receiptCount: 1,
            amountCents: "15200",
            evidenceType: "invoice"
          }
        ]
      })
    ).rejects.toThrow(ForbiddenException);

    // Project mismatch rejected
    spHarness.tx.project.findFirst.mockResolvedValue({ id: "project-2" });
    await expect(
      spHarness.service.create("user-a", {
        claimType: "reimbursement",
        spotProcurementId: "sp-v1",
        projectId: "project-2",
        paymentSubjectKind: "pending",
        applicantUserId: "user-a",
        reason: "跨项目垫付应被拒",
        requestedAmountCents: "15200",
        lines: [
          {
            expenseCategory: "零星材料",
            occurredOn: "2026-12-10",
            purpose: "螺丝与扎带",
            receiptCount: 1,
            amountCents: "15200",
            evidenceType: "invoice"
          }
        ]
      })
    ).rejects.toThrow(BadRequestException);
  });

  it("locks parent procurement before ExpenseClaim in submit() and blocks editReturnedDraft once linked spotProcurement is closed", async () => {
    const updatedAt = new Date("2026-12-10T05:00:00.000Z");
    const spotClaim = {
      id: "claim-sp-draft",
      status: "draft",
      claimType: "reimbursement",
      projectId: "project-1",
      companyEntityId: null,
      generalProcurementId: null,
      spotProcurementId: "sp-closed-1",
      actualPurchaseBatchId: null,
      approvalInstanceId: null,
      approvedAt: null,
      voidedAt: null,
      handledByUserId: "user-a",
      applicantUserId: "user-a",
      fundedAmountCents: 0n,
      submittedAt: updatedAt,
      updatedAt,
      requestedAmountCents: 4800n,
      requestedAmountYuan: null
    };
    const editLocks: string[] = [];
    const editHarness = createHarness();
    const editTx = editHarness.tx as unknown as Record<string, unknown>;
    editTx.spotProcurement = {
      findUnique: jest.fn().mockResolvedValue({ id: "sp-closed-1", status: "closed" })
    };
    editHarness.tx.expenseClaim.findUnique.mockResolvedValue(spotClaim);
    editHarness.tx.$queryRaw.mockImplementation(async (query: { sql?: string; strings?: string[] }) => {
      const sql = query.sql ?? query.strings?.join(" ") ?? "";
      if (sql.includes('"SpotProcurement"')) {
        editLocks.push("SpotProcurement");
        return [{ id: "sp-closed-1" }];
      }
      if (sql.includes('"ExpenseClaim"')) {
        editLocks.push("ExpenseClaim");
        return [spotClaim];
      }
      return [{ isActive: true }];
    });

    await expect(
      editHarness.service.editReturnedDraft(spotClaim.id, "user-a", {
        expectedUpdatedAt: updatedAt.toISOString(),
        reason: "办结后不应允许编辑草稿"
      })
    ).rejects.toThrow(new ConflictException("关联的零星材料采购申请已完成或状态已变化，不能修改报销草稿"));
    expect(editLocks).toEqual(["SpotProcurement", "ExpenseClaim"]);

    // Verify submit() locks GeneralProcurement BEFORE ExpenseClaim to match close()/editReturnedDraft() lock order
    const submitLocks: string[] = [];
    const submitHarness = createHarness();
    submitHarness.tx.expenseClaim.findUnique.mockResolvedValueOnce({
      generalProcurementId: "gp-lock-1",
      spotProcurementId: null,
      actualPurchaseBatchId: null,
      costBearingCompanySpecified: false,
      costBearingCompanyEntityId: null
    });
    submitHarness.tx.generalProcurement.findUnique.mockResolvedValue({
      id: "gp-lock-1",
      requestProtocolVersion: 1,
      status: "closed",
      applicantUserId: "user-a",
      projectId: "project-1"
    });
    submitHarness.tx.$queryRaw.mockImplementation(async (query: { sql?: string; strings?: string[] }) => {
      const sql = query.sql ?? query.strings?.join(" ") ?? "";
      if (sql.includes('"GeneralProcurement"')) {
        submitLocks.push("GeneralProcurement");
        return [{ id: "gp-lock-1" }];
      }
      if (sql.includes('"ExpenseClaim"')) {
        submitLocks.push("ExpenseClaim");
        return [{
          id: "claim-gp-lock",
          claimType: "incidental_expense",
          status: "draft",
          projectId: "project-1",
          actualPurchaseBatchId: null,
          applicantUserId: "user-a",
          companyEntityId: null,
          requestedAmountCents: 4500n,
          handledByUserId: "user-a",
          factWitnessUserId: null
        }];
      }
      return [];
    });
    await expect(submitHarness.service.submit("claim-gp-lock", "user-a")).rejects.toThrow(ConflictException);
    expect(submitLocks).toEqual(["GeneralProcurement", "ExpenseClaim"]);
  });

  it("restricts company_daily selectable procurements by global role, blocks super_admin, and checks excludeClaimId ownership (P1-9)", async () => {
    // 1) Ordinary employee querying company_daily procurements sees only own applicantUserId
    const empHarness = createHarness({ roles: ["employee"] });
    const empGpFindMany = jest.fn().mockResolvedValue([]);
    Object.assign(empHarness.prisma, {
      generalProcurement: { findMany: empGpFindMany },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) }
    });
    empHarness.prisma.companyEntity.findFirst.mockResolvedValue({ id: "comp-1" });

    await empHarness.service.selectableAdvanceProcurements("emp-1", { scope: "company_daily" });
    expect(empGpFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([
          { scope: "company_daily", projectId: null, applicantUserId: "emp-1" }
        ])
      })
    }));

    // 2) excludeClaimId belonging to another user is rejected (prevents differential association oracle)
    empHarness.prisma.expenseClaim.findUnique.mockResolvedValue({
      id: "victim-claim",
      projectId: "project-1",
      applicantUserId: "victim-user",
      handledByUserId: "victim-user"
    });
    await expect(
      empHarness.service.selectableAdvanceProcurements("emp-1", { excludeClaimId: "victim-claim" })
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 4) Non-existent excludeClaimId returns same ForbiddenException (no existence oracle)
    empHarness.prisma.expenseClaim.findUnique.mockResolvedValue(null);
    await expect(
      empHarness.service.selectableAdvanceProcurements("emp-1", { excludeClaimId: "missing-claim" })
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 5) Own excludeClaimId is permitted
    empHarness.prisma.expenseClaim.findUnique.mockResolvedValue({
      id: "own-claim",
      projectId: "project-1",
      applicantUserId: "emp-1",
      handledByUserId: "emp-1"
    });
    await expect(
      empHarness.service.selectableAdvanceProcurements("emp-1", {
        scope: "company_daily",
        excludeClaimId: "own-claim"
      })
    ).resolves.toEqual({ items: [] });

    // 6) Global comprehensive_staff can read all company_daily procurements without applicantUserId filter
    const compHarness = createHarness({ roles: ["comprehensive_staff"] });
    const compGpFindMany = jest.fn().mockResolvedValue([]);
    Object.assign(compHarness.prisma, {
      generalProcurement: { findMany: compGpFindMany },
      spotProcurement: { findMany: jest.fn().mockResolvedValue([]) }
    });
    await compHarness.service.selectableAdvanceProcurements("comp-staff-1", { scope: "company_daily" });
    expect(compGpFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        AND: expect.arrayContaining([
          { scope: "company_daily", projectId: null }
        ])
      })
    }));

    // 6) Pure super_admin is blocked from selectable procurements endpoint
    const saHarness = createHarness({ roles: ["super_admin"] });
    await expect(
      saHarness.service.selectableAdvanceProcurements("sa-1", {})
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("checks claim existence/state and roles before bcrypt on recordPayment & reverseEmployeeLoanRepayment", async () => {
    const auth = { confirmPassword: jest.fn() };
    const { service, prisma, tx } = createHarness({ roles: ["employee"], auth });
    tx.expenseClaim.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.recordPayment("missing-claim", "actor-1", {
        amountCents: "100",
        paidAt: "2026-12-01",
        paymentMethod: "银行转账",
        voucherFileId: "v-1",
        confirmationPassword: "wrong",
        registeredFunding: {
          scopeKey: "company:company-1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "100" }]
        }
      })
    ).rejects.toThrow("费用申请不存在");

    tx.expenseClaim.findUnique.mockResolvedValue({
      id: "loan-1",
      claimType: "loan",
      projectId: "project-1",
      applicantUserId: "borrower-1"
    });
    (prisma.employeeLoanRepayment as Record<string, unknown>).findUnique = jest.fn().mockResolvedValue({
      id: "rep-1",
      status: "confirmed"
    });
    await expect(
      service.reverseEmployeeLoanRepayment("loan-1", "rep-1", "employee-1", {
        reason: "误登记",
        confirmationPassword: "wrong"
      })
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("splits completed and ended statuses across the 6 ledger views and listMine for both global and ordinary users", async () => {
    const baseClaim = {
      claimType: "reimbursement",
      incidentalExpenseCategory: null,
      loanFundingChannel: null,
      projectId: "project-1",
      companyEntityNameSnapshot: "建工公司",
      paymentSubject: "company",
      paymentSubjectNameSnapshot: "建工公司",
      applicantUserId: "actor",
      handledByUserId: "actor",
      applicantNameSnapshot: "张三",
      handledByNameSnapshot: "张三",
      payeeNameSnapshot: "张三",
      requestedAmountCents: 10000n,
      requestedAmountYuan: null,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 10000n,
      fundedAmountCents: 0n,
      updatedAt: new Date("2026-12-10T08:00:00.000Z")
    };
    const allFixtureRows = [
      { ...baseClaim, id: "c-draft", code: "BX-DRAFT", status: "draft", reason: "草稿" },
      { ...baseClaim, id: "c-pending", code: "BX-PENDING", status: "approval_pending", reason: "审批中" },
      { ...baseClaim, id: "c-pay", code: "BX-PAY", status: "approved_pending_payment", reason: "待付款" },
      { ...baseClaim, id: "c-part-pay", code: "BX-PART-PAY", status: "partially_paid", reason: "部分付款" },
      { ...baseClaim, id: "c-rejected", code: "BX-REJECTED", status: "rejected", reason: "历史驳回" },
      { ...baseClaim, id: "c-paid", code: "BX-PAID", status: "paid", reason: "已补付完成", fundedAmountCents: 10000n },
      { ...baseClaim, id: "c-offset", code: "BX-OFFSET", status: "offset_completed", reason: "冲销完成", loanOffsetAmountCents: 10000n, companyPayableAmountCents: 0n },
      { ...baseClaim, id: "c-disbursed", code: "JK-DISBURSED", claimType: "loan", status: "disbursed", reason: "已放款", fundedAmountCents: 10000n },
      { ...baseClaim, id: "c-voided", code: "BX-VOIDED", status: "voided", reason: "已放弃" },
      { ...baseClaim, id: "c-withdrawn", code: "BX-WITHDRAWN", status: "withdrawn", reason: "已撤回作废" }
    ];

    for (const roles of [["employee"], ["finance_director"]] as const) {
      const { service, tx } = createHarness({ roles: [...roles] });
      tx.expenseClaim.findMany.mockResolvedValue(allFixtureRows);
      tx.project.findMany.mockResolvedValue([{ id: "project-1", code: "XM-001", name: "测试项目" }]);
      tx.expenseClaimLine.findMany.mockResolvedValue([]);

      const activeLedger = await service.listLedger("actor", { view: "all" });
      expect(activeLedger.rows.map((row) => row.code)).toEqual([
        "BX-DRAFT",
        "BX-PENDING",
        "BX-PAY",
        "BX-PART-PAY"
      ]);
      expect(activeLedger.summary).toMatchObject({
        total: 4,
        drafts: 1,
        inProgress: 1,
        pendingFunds: 2,
        completed: 3,
        ended: 3
      });

      const draftsLedger = await service.listLedger("actor", { view: "drafts" });
      expect(draftsLedger.rows.map((row) => row.code)).toEqual(["BX-DRAFT"]);
      expect(draftsLedger.summary.total).toBe(4);
      expect(draftsLedger.summary.completed).toBe(3);
      expect(draftsLedger.summary.ended).toBe(3);

      const inProgressLedger = await service.listLedger("actor", { view: "in_progress" });
      expect(inProgressLedger.rows.map((row) => row.code)).toEqual(["BX-PENDING"]);

      const pendingFundsLedger = await service.listLedger("actor", { view: "pending_funds" });
      expect(pendingFundsLedger.rows.map((row) => row.code)).toEqual(["BX-PAY", "BX-PART-PAY"]);

      const completedLedger = await service.listLedger("actor", { view: "completed" });
      expect(completedLedger.rows.map((row) => row.code)).toEqual([
        "BX-PAID",
        "BX-OFFSET",
        "JK-DISBURSED"
      ]);
      expect(completedLedger.pagination.total).toBe(3);
      expect(completedLedger.summary.total).toBe(4);
      expect(completedLedger.summary.completed).toBe(3);
      expect(completedLedger.summary.ended).toBe(3);

      const endedLedger = await service.listLedger("actor", { view: "ended" });
      expect(endedLedger.rows.map((row) => row.code)).toEqual(["BX-REJECTED", "BX-VOIDED", "BX-WITHDRAWN"]);
      expect(endedLedger.pagination.total).toBe(3);

      // claimType filter scopes completed & ended summary counts consistently
      const loanLedger = await service.listLedger("actor", { view: "all", claimType: "loan" });
      expect(loanLedger.rows).toEqual([]);
      expect(loanLedger.summary).toMatchObject({
        total: 0,
        completed: 1,
        ended: 0
      });
    }

    // listMine passes accurate status filters for completed, ended, and all (excluding closed rows)
    const { service, tx } = createHarness({ roles: ["employee"] });
    tx.expenseClaim.findMany.mockResolvedValue([]);
    await service.listMine("user-a", "completed");
    expect(tx.expenseClaim.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["paid", "offset_completed", "disbursed"] }
        })
      })
    );
    await service.listMine("user-a", "ended");
    expect(tx.expenseClaim.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["rejected", "voided", "withdrawn"] }
        })
      })
    );
    await service.listMine("user-a", "all");
    expect(tx.expenseClaim.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { notIn: ["paid", "offset_completed", "disbursed", "rejected", "voided", "withdrawn"] }
        })
      })
    );
  });

  it("falls back ledger and export payeeName via payeeNameSnapshot -> payeeAccountNameSnapshot -> applicantNameSnapshot", async () => {
    const fixtureRows = [
      {
        id: "c-acct",
        code: "BX-20261215-006",
        claimType: "reimbursement",
        incidentalExpenseCategory: null,
        loanFundingChannel: null,
        status: "approved_pending_payment",
        projectId: "project-1",
        companyEntityNameSnapshot: "云南建工",
        paymentSubject: "company",
        paymentSubjectNameSnapshot: "云南建工",
        applicantUserId: "u-ding",
        handledByUserId: "actor",
        applicantNameSnapshot: "丁文锦",
        handledByNameSnapshot: "路雪娟",
        reason: "差旅报销",
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: "丁文锦户名",
        requestedAmountCents: 185000n,
        requestedAmountYuan: null,
        loanOffsetAmountCents: 0n,
        companyPayableAmountCents: 185000n,
        fundedAmountCents: 0n,
        updatedAt: new Date("2026-12-15T08:00:00.000Z")
      },
      {
        id: "c-fallback-applicant",
        code: "BX-20261215-007",
        claimType: "reimbursement",
        incidentalExpenseCategory: null,
        loanFundingChannel: null,
        status: "approved_pending_payment",
        projectId: "project-1",
        companyEntityNameSnapshot: "云南建工",
        paymentSubject: "company",
        paymentSubjectNameSnapshot: "云南建工",
        applicantUserId: null,
        handledByUserId: "actor",
        applicantNameSnapshot: "周师傅",
        handledByNameSnapshot: "路雪娟",
        reason: "外部报销",
        payeeNameSnapshot: null,
        payeeAccountNameSnapshot: null,
        requestedAmountCents: 32000n,
        requestedAmountYuan: null,
        loanOffsetAmountCents: 0n,
        companyPayableAmountCents: 32000n,
        fundedAmountCents: 0n,
        updatedAt: new Date("2026-12-15T07:00:00.000Z")
      }
    ];

    for (const roles of [["employee"], ["finance_director"]] as const) {
      const { service, tx } = createHarness({ roles: [...roles] });
      tx.expenseClaim.findMany.mockResolvedValue(fixtureRows);
      tx.project.findMany.mockResolvedValue([{ id: "project-1", code: "XM-001", name: "测试项目" }]);
      tx.expenseClaimLine.findMany.mockResolvedValue([]);

      const listed = await service.listLedger("actor", { view: "all" });
      expect(listed.rows.map((row) => ({ code: row.code, payeeName: row.payeeName }))).toEqual([
        { code: "BX-20261215-006", payeeName: "丁文锦户名" },
        { code: "BX-20261215-007", payeeName: "周师傅" }
      ]);

      const exported = await service.exportLedger("actor", { view: "all" });
      expect(exported.buffer.length).toBeGreaterThan(0);
      const ExcelJS = await import("exceljs");
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(exported.buffer as unknown as ArrayBuffer);
      const sheet = wb.worksheets[0];
      const headerRowValues: string[] = [];
      sheet.getRow(1).eachCell((cell, colNumber) => {
        headerRowValues[colNumber] = String(cell.value ?? "");
      });
      const payeeCol = headerRowValues.findIndex((header) => header === "收款对象");
      expect(payeeCol).toBeGreaterThan(0);
      const exportedPayees = [
        String(sheet.getRow(2).getCell(payeeCol).value ?? ""),
        String(sheet.getRow(3).getCell(payeeCol).value ?? "")
      ];
      expect(exportedPayees).toEqual(["丁文锦户名", "周师傅"]);
    }
  });

  it("returns selfLoanBalances in createOptions and cascades project->general offset only when allowGeneralLoanOffset is true", async () => {
    const harness = createHarness({ roles: ["material_staff"] });
    harness.prisma.companyEntity.findMany.mockResolvedValue([]);
    harness.prisma.project.findMany.mockResolvedValue([{ id: "project-1", code: "XM-001", name: "测试项目" }]);
    harness.prisma.employeeProjectLoanAccount.findMany
      .mockResolvedValueOnce([]) // externalLoanAccounts
      .mockResolvedValueOnce([
        {
          scopeKey: "project:project-1",
          projectId: "project-1",
          companyEntityId: null,
          balanceAmountCents: 30_000n,
          reservedOffsetAmountCents: 5_000n
        },
        {
          scopeKey: "general",
          projectId: null,
          companyEntityId: null,
          balanceAmountCents: 20_000n,
          reservedOffsetAmountCents: 0n
        },
        {
          scopeKey: "project:project-hidden",
          projectId: "project-hidden",
          companyEntityId: null,
          balanceAmountCents: 99_000n,
          reservedOffsetAmountCents: 0n
        }
      ]);

    const options = await harness.service.createOptions("user-a");
    expect(options.selfLoanBalances).toEqual({
      totalAvailableOffsetAmountCents: "45000",
      general: {
        scopeKey: "general",
        projectId: null,
        companyEntityId: null,
        balanceAmountCents: "20000",
        reservedOffsetAmountCents: "0",
        availableOffsetAmountCents: "20000"
      },
      projects: [
        {
          scopeKey: "project:project-1",
          projectId: "project-1",
          companyEntityId: null,
          balanceAmountCents: "30000",
          reservedOffsetAmountCents: "5000",
          availableOffsetAmountCents: "25000"
        }
      ]
    });

    const reserveTx = {
      $queryRaw: jest.fn().mockResolvedValue([
        { id: "acc-proj", scopeKey: "project:project-1", balanceAmountCents: 30_000n, reservedOffsetAmountCents: 5_000n },
        { id: "acc-gen", scopeKey: "general", balanceAmountCents: 20_000n, reservedOffsetAmountCents: 0n }
      ]),
      employeeProjectLoanEntry: {
        findMany: jest.fn(({ where }: { where: { loanAccountId: string } }) =>
          Promise.resolve(
            where.loanAccountId === "acc-proj"
              ? [{ id: "e-proj", amountCents: 25_000n }]
              : [{ id: "e-gen", amountCents: 20_000n }]
          )
        )
      },
      expenseLoanOffsetReservation: {
        findMany: jest.fn().mockResolvedValue([]),
        aggregate: jest.fn().mockResolvedValue({ _max: { sequenceNo: null } }),
        createMany: jest.fn().mockResolvedValue({ count: 2 })
      },
      employeeProjectLoanAccount: {
        update: jest.fn().mockResolvedValue({})
      }
    };
    const internal = harness.service as unknown as {
      reserveLoanOffsets: (
        tx: typeof reserveTx,
        claim: Record<string, unknown>,
        actorUserId: string,
        opts?: { allowGeneralLoanOffset?: boolean }
      ) => Promise<{ amountCents: bigint }>;
    };

    const claimInput = {
      id: "claim-offset-1",
      claimType: "reimbursement",
      projectId: "project-1",
      applicantUserId: "user-a",
      companyEntityId: null,
      requestedAmountCents: 40_000n
    };
    const cascaded = await internal.reserveLoanOffsets(reserveTx, claimInput, "user-a", {
      allowGeneralLoanOffset: true
    });
    expect(cascaded.amountCents).toBe(40_000n);
    const createdReservations = reserveTx.expenseLoanOffsetReservation.createMany.mock.calls[0]?.[0]?.data as Array<{ loanAccountId: string; amountCents: bigint }>;
    expect(createdReservations.map((r) => [r.loanAccountId, r.amountCents])).toEqual([
      ["acc-proj", 25_000n],
      ["acc-gen", 15_000n]
    ]);
    // Verify SQL query includes 'general' when allowGeneralLoanOffset=true and omits it when false
    const sqlWithGeneral = reserveTx.$queryRaw.mock.calls[0]?.[0] as { values?: unknown[] };
    expect(sqlWithGeneral.values).toContain("general");

    reserveTx.$queryRaw.mockClear();
    reserveTx.$queryRaw.mockResolvedValueOnce([]);
    await internal.reserveLoanOffsets(reserveTx, claimInput, "user-a", {
      allowGeneralLoanOffset: false
    });
    const sqlWithoutGeneral = reserveTx.$queryRaw.mock.calls[0]?.[0] as { values?: unknown[] };
    expect(sqlWithoutGeneral.values).not.toContain("general");
  });

  it("defaults closeProcurementOnApprove to false and honors explicit true snapshot", async () => {
    const harness = createHarness({ roles: ["material_staff"] });
    const internal = harness.service as unknown as {
      shouldCloseProcurementOnApprove: (tx: Record<string, unknown>, claimId: string) => Promise<boolean>;
    };
    expect(
      await internal.shouldCloseProcurementOnApprove(
        { expenseClaimEntrySnapshot: { findFirst: jest.fn().mockResolvedValue(null) } },
        "claim-1"
      )
    ).toBe(false);
    expect(
      await internal.shouldCloseProcurementOnApprove(
        {
          expenseClaimEntrySnapshot: {
            findFirst: jest.fn().mockResolvedValue({
              valuesSnapshot: { closeProcurementOnApprove: true }
            })
          }
        },
        "claim-2"
      )
    ).toBe(true);
  });

  it("hides stale finalPaymentPdf in getMine() when a reimbursement claim is not paid (e.g. reverted after payment reversal)", async () => {
    const { service, tx, prisma } = createHarness({ roles: ["finance_director"] });
    const baseClaim = {
      id: "reimb-reversed-1",
      code: "BX-2026-REV",
      claimType: "reimbursement",
      status: "approved_pending_payment",
      projectId: "project-1",
      companyEntityId: "company-1",
      companyEntityNameSnapshot: "建工公司",
      applicantUserId: "user-a",
      handledByUserId: "user-a",
      requestedAmountCents: 15000n,
      companyPayableAmountCents: 15000n,
      loanOffsetAmountCents: 0n,
      fundedAmountCents: 0n
    };
    tx.expenseClaim.findFirst.mockResolvedValue(baseClaim);
    tx.project.findUnique.mockResolvedValue({ id: "project-1", code: "XM-001", name: "一号项目" });
    prisma.pdfDocument.findFirst.mockResolvedValue({ id: "pdf-stale-1", fileId: "file-stale-1", createdAt: new Date("2026-12-20T00:00:00Z") });

    const unpaidDetail = await service.getMine("reimb-reversed-1", "user-a");
    expect(unpaidDetail.finalPaymentPdf).toBeNull();
    expect(prisma.pdfDocument.findFirst).not.toHaveBeenCalled();

    tx.expenseClaim.findFirst.mockResolvedValue({ ...baseClaim, status: "paid", fundedAmountCents: 15000n });
    const paidDetail = await service.getMine("reimb-reversed-1", "user-a");
    expect(paidDetail.finalPaymentPdf).toMatchObject({ id: "pdf-stale-1", fileId: "file-stale-1" });
  });

  it("serializes voidedRemainingAmountCents & closedShortAt in listLedger (global and non-global) and zeros short-closed loan outstanding in exportLedger", async () => {
    const closedShortAt = new Date("2026-12-29T08:00:00.000Z");
    const loanRows = [
      {
        id: "loan-short-1",
        code: "JK-SHORT-001",
        claimType: "loan",
        incidentalExpenseCategory: null,
        loanFundingChannel: "company",
        status: "disbursed",
        projectId: null,
        companyEntityNameSnapshot: "甲公司",
        paymentSubject: "company",
        paymentSubjectNameSnapshot: "甲公司",
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        handledByNameSnapshot: "张三",
        reason: "备用金按实结清",
        payeeNameSnapshot: "张三",
        payeeAccountNameSnapshot: "张三",
        requestedAmountCents: 100000n,
        requestedAmountYuan: null,
        loanOffsetAmountCents: 0n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 40000n,
        voidedRemainingAmountCents: 60000n,
        closedShortAt,
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        submittedAt: new Date("2026-12-01T01:00:00.000Z"),
        updatedAt: closedShortAt
      },
      {
        id: "loan-void-1",
        code: "JK-VOID-001",
        claimType: "loan",
        incidentalExpenseCategory: null,
        loanFundingChannel: "company",
        status: "voided",
        projectId: null,
        companyEntityNameSnapshot: "甲公司",
        paymentSubject: "company",
        paymentSubjectNameSnapshot: "甲公司",
        applicantUserId: "emp-1",
        applicantNameSnapshot: "张三",
        handledByNameSnapshot: "张三",
        reason: "备用金整单作废",
        payeeNameSnapshot: "张三",
        payeeAccountNameSnapshot: "张三",
        requestedAmountCents: 50000n,
        requestedAmountYuan: null,
        loanOffsetAmountCents: 0n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 0n,
        voidedRemainingAmountCents: 50000n,
        closedShortAt,
        createdAt: new Date("2026-12-02T00:00:00.000Z"),
        submittedAt: new Date("2026-12-02T01:00:00.000Z"),
        updatedAt: closedShortAt
      }
    ];

    // 1. Global role path
    const globalHarness = createHarness({ roles: ["finance_director"] });
    globalHarness.prisma.expenseClaim.findMany.mockResolvedValue(loanRows);
    const completedGlobal = await globalHarness.service.listLedger("finance-1", { view: "completed" });
    expect(completedGlobal.rows).toEqual([
      expect.objectContaining({
        id: "loan-short-1",
        voidedRemainingAmountCents: "60000",
        closedShortAt: closedShortAt.toISOString()
      })
    ]);
    const endedGlobal = await globalHarness.service.listLedger("finance-1", { view: "ended" });
    expect(endedGlobal.rows).toEqual([
      expect.objectContaining({
        id: "loan-void-1",
        voidedRemainingAmountCents: "50000",
        closedShortAt: closedShortAt.toISOString()
      })
    ]);

    // Exported Excel must report 0.00 outstanding for short-closed loan (not 600.00)
    const exported = await globalHarness.service.exportLedger("finance-1", {
      view: "completed",
      columns: "code,outstandingAmount"
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.buffer as never);
    const sheet = workbook.worksheets[0]!;
    const headers = sheet.getRow(1).values as Array<string | undefined>;
    const outstandingColIndex = headers.findIndex((header) =>
      typeof header === "string" && header.includes("待付")
    );
    expect(outstandingColIndex).toBeGreaterThan(0);
    expect(sheet.getRow(2).getCell(1).value).toBe("JK-SHORT-001");
    expect(Number(sheet.getRow(2).getCell(outstandingColIndex).value)).toBe(0);

    // 2. Non-global employee path
    const employeeHarness = createHarness({ roles: ["employee"] });
    employeeHarness.prisma.expenseClaim.findMany.mockResolvedValue(loanRows);
    const completedEmployee = await employeeHarness.service.listLedger("emp-1", { view: "completed" });
    expect(completedEmployee.rows).toEqual([
      expect.objectContaining({
        id: "loan-short-1",
        voidedRemainingAmountCents: "60000",
        closedShortAt: closedShortAt.toISOString()
      })
    ]);
  });
});
