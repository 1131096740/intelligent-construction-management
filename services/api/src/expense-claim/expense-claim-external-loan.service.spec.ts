import { BadRequestException, ConflictException } from "@nestjs/common";
import { ExpenseClaimService } from "./expense-claim.service";
import {
  creditFundAccountForLoanRepayment,
  debitFundAccountForLoanDisbursement,
  debitFundAccountForLoanRepaymentReversal
} from "./employee-loan-funding";

jest.mock("./employee-loan-funding", () => ({
  debitFundAccountForLoanDisbursement: jest.fn(),
  creditFundAccountForLoanRepayment: jest.fn(),
  debitFundAccountForLoanRepaymentReversal: jest.fn()
}));

const mockedDebitDisbursement = debitFundAccountForLoanDisbursement as jest.Mock;
const mockedCreditRepayment = creditFundAccountForLoanRepayment as jest.Mock;
const mockedDebitReversal = debitFundAccountForLoanRepaymentReversal as jest.Mock;

function createExternalLoanHarness(options?: {
  roles?: string[];
  approvalAssignments?: Array<{ userId: string; positionId: string; role: string }>;
  visibleProjectIds?: string[];
}) {
  const approvalAssignments = options?.approvalAssignments ?? [];
  const visibleProjectIds = options?.visibleProjectIds ?? ["project-1"];
  const tx = {
    companyEntity: {
      findFirst: jest.fn().mockResolvedValue({ id: "company-1", name: "建工公司" }),
      findUnique: jest.fn().mockResolvedValue({ id: "company-1", name: "建工公司" }),
      findMany: jest.fn().mockResolvedValue([{ id: "company-1", name: "建工公司" }])
    },
    projectParticipatingCompany: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([])
    },
    project: {
      findFirst: jest.fn().mockResolvedValue({ id: "project-1", code: "XM-001", name: "一号项目" }),
      findMany: jest.fn().mockResolvedValue(
        visibleProjectIds.map((id, idx) => ({ id, code: `XM-00${idx + 1}`, name: `项目${idx + 1}` }))
      ),
      findUnique: jest.fn().mockResolvedValue({ id: "project-1", code: "XM-001", name: "一号项目", isActive: true })
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        approvalAssignments.length
          ? approvalAssignments.map(({ userId, positionId, role }) => ({
              userId,
              positionId,
              projectId: role === "project_manager" ? "project-1" : null
            }))
          : (options?.roles ?? []).map((_, index) => ({ positionId: `pos-${index}`, projectId: null }))
      )
    },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    projectRosterMember: { findMany: jest.fn().mockResolvedValue(visibleProjectIds.map((projectId) => ({ projectId }))) },
    position: {
      findMany: jest.fn().mockResolvedValue(
        approvalAssignments.length
          ? approvalAssignments.map(({ positionId, role }) => ({ id: positionId, key: role }))
          : (options?.roles ?? []).map((key, index) => ({ id: `pos-${index}`, key }))
      )
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: "handler-1", name: "经办人", phone: "13900000001", isActive: true }),
      findMany: jest.fn().mockResolvedValue(
        approvalAssignments.length
          ? approvalAssignments.map(({ userId }) => ({ id: userId, name: userId }))
          : [{ id: "handler-1", name: "经办人" }]
      )
    },
    expenseClaim: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      aggregate: jest.fn()
    },
    generalProcurement: { findUnique: jest.fn() },
    expenseClaimLine: { createMany: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    expenseClaimEntrySnapshot: { create: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    expenseClaimAttachment: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]), update: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    fileObject: {
      findUnique: jest.fn().mockResolvedValue({ id: "voucher-1", uploadedByUserId: "cashier-1" }),
      findMany: jest.fn().mockResolvedValue([])
    },
    employeeProjectLoanAccount: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn()
    },
    employeeProjectLoanEntry: {
      create: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([])
    },
    employeeLoanRepayment: {
      create: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn()
    },
    expenseClaimPaymentExecution: { create: jest.fn(), findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionRefund: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 0n } }), findMany: jest.fn().mockResolvedValue([]) },
    expenseLoanOffsetReservation: {
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _max: { sequenceNo: null } }),
      createMany: jest.fn(),
      updateMany: jest.fn()
    },
    approvalInstance: { create: jest.fn(), update: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
    approvalActionLog: { create: jest.fn() },
    operatingFact: { findUnique: jest.fn().mockResolvedValue(null) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $executeRaw: jest.fn().mockResolvedValue(0),
    $queryRaw: jest.fn().mockResolvedValue([])
  };

  const prisma = {
    ...tx,
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
    pdfDocument: { findFirst: jest.fn().mockResolvedValue(null) },
    registeredFundAccount: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue(null) }
  };
  const numbering = { allocateDaily: jest.fn().mockResolvedValue("JK-20261215-001") };
  const audit = { record: jest.fn().mockResolvedValue({}) };
  const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
  const visibility = {
    businessProjectIdsInTransaction: jest.fn().mockResolvedValue(visibleProjectIds),
    visibleProjectIds: jest.fn().mockResolvedValue(visibleProjectIds),
    visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(visibleProjectIds),
    effectiveRoleScopesInTransaction: jest.fn().mockResolvedValue({ globalRoleKeys: options?.roles ?? [], projectRoleKeys: [] })
  };
  const files = { assertFileHasNoBusinessBinding: jest.fn().mockResolvedValue(undefined) };
  const operatingSources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) };
  const service = new ExpenseClaimService(
    prisma as never,
    numbering as never,
    audit as never,
    auth as never,
    visibility as never,
    files as never,
    undefined,
    operatingSources as never
  );

  return { service, tx, prisma, audit, auth, files, operatingSources };
}

describe("ExpenseClaimService external petty cash borrowers", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("create() with external petty cash borrower", () => {
    it("creates a loan claim for a non-system borrower with phone and without phone, recording proxyReason", async () => {
      const { service, tx } = createExternalLoanHarness({ roles: ["employee"] });
      tx.expenseClaim.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "claim-loan-ext-1",
        code: data.code,
        status: data.status,
        requestedAmountCents: data.requestedAmountCents,
        ...data
      }));

      // With phone
      await service.create("handler-1", {
        claimType: "loan",
        projectId: "project-1",
        loanFundingChannel: "company",
        applicantName: "  张师傅  ",
        applicantPhone: " 13800138000 ",
        reason: "现场临建备用金",
        requestedAmountCents: "50000"
      });
      expect(tx.expenseClaim.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          data: expect.objectContaining({
            claimType: "loan",
            applicantUserId: null,
            applicantNameSnapshot: "张师傅",
            applicantPhoneSnapshot: "13800138000",
            handledByUserId: "handler-1",
            proxyReason: "由经办人代办"
          })
        })
      );

      // Without phone
      await service.create("handler-1", {
        claimType: "loan",
        projectId: "project-1",
        loanFundingChannel: "public_cash",
        applicantName: "王木工",
        reason: "现场现金备用金",
        requestedAmountCents: "20000"
      });
      expect(tx.expenseClaim.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          data: expect.objectContaining({
            claimType: "loan",
            applicantUserId: null,
            applicantNameSnapshot: "王木工",
            applicantPhoneSnapshot: null,
            proxyReason: "由经办人代办"
          })
        })
      );
    });

    it("rejects external loan claim when applicantName is blank or missing", async () => {
      const { service } = createExternalLoanHarness({ roles: ["employee"] });
      await expect(
        service.create("handler-1", {
          claimType: "loan",
          projectId: "project-1",
          loanFundingChannel: "company",
          applicantName: "   ",
          reason: "现场备用金",
          requestedAmountCents: "10000"
        })
      ).rejects.toThrow("报销人或借款人姓名必填");
    });

    it("records comprehensive proxyReason when comprehensive_director proxies an external loan", async () => {
      const { service, tx } = createExternalLoanHarness({ roles: ["comprehensive_director"] });
      tx.expenseClaim.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "claim-loan-comp-1",
        code: data.code,
        status: data.status,
        requestedAmountCents: data.requestedAmountCents
      }));
      await service.create("handler-1", {
        claimType: "loan",
        loanFundingChannel: "public_cash",
        applicantName: "李司机",
        reason: "日常差旅备用金",
        requestedAmountCents: "30000"
      });
      expect(tx.expenseClaim.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            applicantUserId: null,
            applicantNameSnapshot: "李司机",
            proxyReason: "由综合部代办"
          })
        })
      );
    });
  });

  describe("detail() for external petty cash loan", () => {
    it("resolves loanAccount by borrowerKey_scopeKey and populates fundsPermissions when applicantUserId is null", async () => {
      const { service, tx } = createExternalLoanHarness({ roles: ["finance_director"] });
      tx.expenseClaim.findFirst.mockResolvedValue({
        id: "loan-ext-1",
        code: "JK-20261215-001",
        claimType: "loan",
        loanFundingChannel: "company",
        status: "disbursed",
        projectId: "project-1",
        companyEntityId: null,
        companyEntityNameSnapshot: null,
        paymentSubject: null,
        paymentSubjectNameSnapshot: null,
        applicantUserId: null,
        applicantNameSnapshot: "张  师傅",
        applicantPhoneSnapshot: "13800138000",
        handledByUserId: "handler-1",
        handledByNameSnapshot: "经办人",
        proxyReason: "由经办人代办",
        requestedAmountCents: 100000n,
        requestedAmountYuan: null,
        loanOffsetAmountCents: 0n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 100000n,
        approvedAt: new Date("2026-12-10T00:00:00.000Z"),
        voidedAt: null,
        submittedAt: new Date("2026-12-09T00:00:00.000Z"),
        approvalInstanceId: null,
        costBearingCompanyEntityId: null,
        actualPurchaseBatchId: null,
        generalProcurementId: null,
        spotProcurementId: null,
        linkedProcurementKind: null,
        loanFundingChannelAdjustedByUserId: null,
        updatedAt: new Date("2026-12-10T00:00:00.000Z")
      });
      tx.employeeProjectLoanAccount.findUnique.mockResolvedValue({
        id: "acct-ext-1",
        fundedAmountCents: 100000n,
        offsetAmountCents: 20000n,
        repaidAmountCents: 10000n,
        reservedOffsetAmountCents: 15000n,
        balanceAmountCents: 70000n
      });
      tx.employeeProjectLoanEntry.findMany.mockResolvedValue([
        {
          id: "entry-1",
          amountCents: 100000n,
          occurredAt: new Date("2026-12-10T00:00:00.000Z"),
          paymentMethod: "银行转账",
          voucherFileId: "v-1",
          fundingChannel: "company",
          fundAccountId: null,
          fundRegistrationId: null,
          note: null
        }
      ]);
      tx.employeeLoanRepayment.findMany.mockResolvedValue([
        {
          id: "rep-1",
          amountCents: 10000n,
          repaidAt: new Date("2026-12-12T00:00:00.000Z"),
          paymentMethod: "银行转账",
          voucherFileId: "v-rep-1",
          status: "confirmed",
          fundingChannel: "company",
          fundAccountId: null,
          fundRegistrationId: null,
          reversalFundRegistrationId: null,
          recordedByUserId: "cashier-1",
          confirmedByUserId: "cashier-1",
          confirmedAt: new Date("2026-12-12T00:00:00.000Z"),
          confirmationNote: null,
          reversedAt: null,
          reversedByUserId: null,
          reversalReason: null,
          createdAt: new Date("2026-12-12T00:00:00.000Z")
        }
      ]);

      const detail = await service.getMine("loan-ext-1", "handler-1");
      expect(tx.employeeProjectLoanAccount.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            borrowerKey_scopeKey: {
              borrowerKey: "external:张 师傅",
              scopeKey: "project:project-1"
            }
          }
        })
      );
      expect(detail.loanAccount).toMatchObject({
        id: "acct-ext-1",
        balanceAmountCents: "70000",
        reservedOffsetAmountCents: "15000",
        availableToRepayCents: "55000"
      });
      expect(detail.loanDisbursements).toHaveLength(1);
      expect(detail.loanRepayments).toHaveLength(1);
      expect(detail.fundsPermissions).toMatchObject({
        canRecordLoanRepayment: true,
        canReverseLoanRepayment: true,
        canGenerateLoanFinalDisbursementPdf: true
      });
    });

    it("falls back to legacy company:<companyEntityId> scope when projectId is null", async () => {
      const { service, tx } = createExternalLoanHarness({ roles: ["finance_staff"] });
      tx.expenseClaim.findFirst.mockResolvedValue({
        id: "loan-ext-legacy",
        code: "JK-20261215-002",
        claimType: "loan",
        loanFundingChannel: "company",
        status: "disbursed",
        projectId: null,
        companyEntityId: "company-1",
        companyEntityNameSnapshot: "建工公司",
        paymentSubject: null,
        paymentSubjectNameSnapshot: null,
        applicantUserId: null,
        applicantNameSnapshot: "张师傅",
        applicantPhoneSnapshot: null,
        handledByUserId: "handler-1",
        handledByNameSnapshot: "经办人",
        proxyReason: "由经办人代办",
        requestedAmountCents: 50000n,
        requestedAmountYuan: null,
        loanOffsetAmountCents: 0n,
        companyPayableAmountCents: 0n,
        fundedAmountCents: 50000n,
        approvedAt: new Date("2026-12-10T00:00:00.000Z"),
        voidedAt: null,
        submittedAt: new Date("2026-12-09T00:00:00.000Z"),
        approvalInstanceId: null,
        costBearingCompanyEntityId: null,
        actualPurchaseBatchId: null,
        generalProcurementId: null,
        spotProcurementId: null,
        linkedProcurementKind: null,
        loanFundingChannelAdjustedByUserId: null,
        updatedAt: new Date("2026-12-10T00:00:00.000Z")
      });
      tx.employeeProjectLoanAccount.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: "acct-ext-legacy",
          fundedAmountCents: 50000n,
          offsetAmountCents: 0n,
          repaidAmountCents: 0n,
          reservedOffsetAmountCents: 0n,
          balanceAmountCents: 50000n
        });

      const detail = await service.getMine("loan-ext-legacy", "handler-1");
      expect(tx.employeeProjectLoanAccount.findUnique).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: { borrowerKey_scopeKey: { borrowerKey: "external:张师傅", scopeKey: "general" } }
        })
      );
      expect(tx.employeeProjectLoanAccount.findUnique).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: { borrowerKey_scopeKey: { borrowerKey: "external:张师傅", scopeKey: "company:company-1" } }
        })
      );
      expect(detail.loanAccount?.id).toBe("acct-ext-legacy");
    });
  });

  describe("recordLoanDisbursement() for external petty cash borrower", () => {
    it("creates EmployeeProjectLoanAccount with borrowerKind='external_person', userId=null, borrowerKey='external:...'", async () => {
      const { service, tx } = createExternalLoanHarness({ roles: ["finance_staff"] });
      const claimRow = {
        id: "loan-ext-1",
        code: "JK-20261215-001",
        claimType: "loan",
        status: "approved_pending_disbursement",
        projectId: "project-1",
        companyEntityId: null,
        applicantUserId: null,
        applicantNameSnapshot: "  张\u3000师傅  ",
        applicantPhoneSnapshot: "13800138000",
        requestedAmountCents: 50000n,
        fundedAmountCents: 0n,
        loanFundingChannel: "company"
      };
      tx.expenseClaim.findUnique.mockResolvedValue(claimRow);
      mockedDebitDisbursement.mockResolvedValue({
        fundingChannel: "company",
        accountId: "fund-acct-1",
        companyEntityId: "company-1",
        accountName: "建工公司",
        registrationId: "reg-1",
        previousRegistrationId: "reg-0",
        openingTreatment: "not_included",
        openingReason: null,
        openingEvidence: null,
        authority: { mode: "cashier_direct", isDirectorProxy: false }
      });
      tx.$queryRaw
        .mockResolvedValueOnce([{ id: "project-1" }]) // FOR UPDATE Project
        .mockResolvedValueOnce([claimRow]) // FOR UPDATE claim
        .mockResolvedValueOnce([]) // FOR UPDATE existing loan account (none)
        .mockResolvedValueOnce([{ id: "acct-ext-new", fundedAmountCents: 0n, balanceAmountCents: 0n, borrowerPhoneSnapshot: "13800138000" }]) // FOR UPDATE newly created account
        .mockResolvedValueOnce([{ nextSequenceNo: 1n }]); // MAX sequenceNo
      tx.employeeProjectLoanAccount.create.mockResolvedValue({
        id: "acct-ext-new",
        fundedAmountCents: 0n,
        balanceAmountCents: 0n,
        borrowerPhoneSnapshot: "13800138000"
      });
      tx.employeeProjectLoanEntry.create.mockResolvedValue({ id: "entry-ext-1" });

      const result = await service.recordLoanDisbursement("loan-ext-1", "cashier-1", {
        amountCents: "50000",
        paidAt: "2026-12-15",
        paymentMethod: "银行转账",
        voucherFileId: "voucher-1",
        confirmationPassword: "pwd",
        registeredFunding: {
          scopeKey: "company:company-1",
          expectedRegistrationId: "reg-0",
          sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "50000" }]
        }
      });

      expect(result).toMatchObject({
        id: "entry-ext-1",
        loanAccountId: "acct-ext-new",
        amountCents: "50000",
        fundedAmountCents: "50000",
        status: "disbursed"
      });
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.$executeRaw.mock.calls[0][0].sql).toContain("pg_advisory_xact_lock");
      expect(tx.$executeRaw.mock.calls[0][0].values).toEqual([
        "employee-loan-account:external:张 师傅:project:project-1"
      ]);
      expect(tx.$queryRaw.mock.calls[0][0].sql).toContain('FROM "Project"');
      expect(tx.$queryRaw.mock.calls[1][0].sql).toContain('FROM "ExpenseClaim"');
      expect(tx.$queryRaw.mock.calls[2][0].values).toEqual(["external:张 师傅", "project:project-1"]);
      expect(tx.employeeProjectLoanAccount.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: null,
          borrowerKind: "external_person",
          borrowerKey: "external:张 师傅",
          borrowerNameSnapshot: "张 师傅",
          borrowerPhoneSnapshot: "13800138000",
          projectId: "project-1",
          scopeKey: "project:project-1"
        }),
        select: { id: true, fundedAmountCents: true, balanceAmountCents: true, borrowerPhoneSnapshot: true }
      });
      expect(tx.employeeProjectLoanAccount.update).toHaveBeenCalledWith({
        where: { id: "acct-ext-new" },
        data: { fundedAmountCents: 50000n, balanceAmountCents: 50000n }
      });
    });

    it("backfills borrowerPhoneSnapshot when disbursing to an existing external account that had no phone", async () => {
      const { service, tx } = createExternalLoanHarness({ roles: ["finance_staff"] });
      const claimRow = {
        id: "loan-ext-2",
        code: "JK-20261215-002",
        claimType: "loan",
        status: "approved_pending_disbursement",
        projectId: null,
        companyEntityId: null,
        applicantUserId: null,
        applicantNameSnapshot: "王木工",
        applicantPhoneSnapshot: "13911112222",
        requestedAmountCents: 20000n,
        fundedAmountCents: 0n,
        loanFundingChannel: "company"
      };
      tx.expenseClaim.findUnique.mockResolvedValue(claimRow);
      mockedDebitDisbursement.mockResolvedValue({
        fundingChannel: "company",
        accountId: "fund-acct-1",
        companyEntityId: "company-1",
        accountName: "建工公司",
        registrationId: "reg-2",
        previousRegistrationId: "reg-1",
        openingTreatment: "not_included",
        openingReason: null,
        openingEvidence: null,
        authority: { mode: "cashier_direct", isDirectorProxy: false }
      });
      tx.$queryRaw
        .mockResolvedValueOnce([claimRow])
        .mockResolvedValueOnce([{ id: "acct-ext-existing", fundedAmountCents: 10000n, balanceAmountCents: 10000n, borrowerPhoneSnapshot: null }])
        .mockResolvedValueOnce([{ nextSequenceNo: 2n }]);
      tx.employeeProjectLoanEntry.create.mockResolvedValue({ id: "entry-ext-2" });

      await service.recordLoanDisbursement("loan-ext-2", "cashier-1", {
        amountCents: "20000",
        paidAt: "2026-12-15",
        paymentMethod: "银行转账",
        voucherFileId: "voucher-1",
        confirmationPassword: "pwd",
        registeredFunding: {
          scopeKey: "company:company-1",
          expectedRegistrationId: "reg-1",
          sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "20000" }]
        }
      });

      expect(tx.employeeProjectLoanAccount.create).not.toHaveBeenCalled();
      expect(tx.employeeProjectLoanAccount.update).toHaveBeenCalledWith({
        where: { id: "acct-ext-existing" },
        data: {
          fundedAmountCents: 30000n,
          balanceAmountCents: 30000n,
          borrowerPhoneSnapshot: "13911112222"
        }
      });
    });

    it("locks active Project FOR UPDATE before ExpenseClaim, rejects inactive project/drift, and retries 40P01 to 409", async () => {
      const { service, tx, prisma } = createExternalLoanHarness({ roles: ["finance_staff"] });
      const claimRow = {
        id: "loan-lock-1",
        code: "JK-20261229-001",
        claimType: "loan",
        status: "approved_pending_disbursement",
        projectId: "project-1",
        companyEntityId: null,
        applicantUserId: null,
        applicantNameSnapshot: "张师傅",
        applicantPhoneSnapshot: "13800138000",
        requestedAmountCents: 50000n,
        fundedAmountCents: 0n,
        loanFundingChannel: "company"
      };
      const payload = {
        amountCents: "50000",
        paidAt: "2026-12-15",
        paymentMethod: "银行转账",
        voucherFileId: "voucher-lock-1",
        confirmationPassword: "pwd",
        registeredFunding: {
          scopeKey: "company:company-1",
          expectedRegistrationId: "reg-0",
          sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "50000" }]
        }
      };

      // 1. Inactive project rejected with HTTP 400 before locking ExpenseClaim
      tx.expenseClaim.findUnique.mockResolvedValue(claimRow);
      tx.project.findUnique.mockResolvedValueOnce({ id: "project-1", isActive: false });
      const inactiveSql: string[] = [];
      tx.$queryRaw.mockImplementation(async (q: { sql?: string }) => {
        inactiveSql.push(String(q?.sql ?? ""));
        return [{ id: "project-1" }];
      });
      await expect(service.recordLoanDisbursement("loan-lock-1", "cashier-1", payload)).rejects.toEqual(
        new BadRequestException("项目不存在或已停用，不能登记实际付款")
      );
      expect(inactiveSql).toHaveLength(1);
      expect(inactiveSql[0]).toContain('FROM "Project"');

      // 2. Project scope drift between pre-read and ExpenseClaim FOR UPDATE rejected with 409
      tx.project.findUnique.mockResolvedValue({ id: "project-1", isActive: true });
      const driftSql: string[] = [];
      tx.$queryRaw.mockReset().mockImplementation(async (q: { sql?: string }) => {
        const sql = String(q?.sql ?? "");
        driftSql.push(sql);
        if (sql.includes('FROM "Project"')) return [{ id: "project-1" }];
        if (sql.includes('FROM "ExpenseClaim"')) return [{ ...claimRow, projectId: "project-2" }];
        return [];
      });
      await expect(service.recordLoanDisbursement("loan-lock-1", "cashier-1", payload)).rejects.toThrow(
        "暂支申请的项目资金范围已变化，请刷新后重试"
      );
      expect(driftSql[0]).toContain('FROM "Project"');
      expect(driftSql[1]).toContain('FROM "ExpenseClaim"');

      // 3. Persistent 40P01 retries bounded via withSerializableRetry and maps to 409 ConflictException
      const deadlock = { code: "P2010", meta: { code: "40P01", message: "deadlock detected" } };
      (prisma.$transaction as jest.Mock).mockRejectedValue(deadlock);
      await expect(service.recordLoanDisbursement("loan-lock-1", "cashier-1", payload)).rejects.toThrow(
        ConflictException
      );
      expect(prisma.$transaction).toHaveBeenCalledTimes(5);
    });
  });

  describe("External reimbursement auto-offset lifecycle (reserve, FIFO, cross-scope, release, post)", () => {
    const approvalAssignments = [
      { userId: "comp-1", positionId: "pos-comp", role: "comprehensive_director" },
      { userId: "pm-1", positionId: "pos-pm", role: "project_manager" },
      { userId: "fin-1", positionId: "pos-fin", role: "finance_director" },
      { userId: "gm-1", positionId: "pos-gm", role: "general_manager" }
    ];

    it("reserves external borrower offset in FIFO order across multiple disbursements on submit() and enforces project scope isolation", async () => {
      const { service, tx } = createExternalLoanHarness({ approvalAssignments });
      const claim = {
        id: "reimb-ext-1",
        claimType: "reimbursement",
        status: "draft",
        projectId: "project-1",
        actualPurchaseBatchId: null,
        linkedProcurementKind: null,
        applicantUserId: null,
        applicantNameSnapshot: " 张\u3000 师傅 ",
        applicantPhoneSnapshot: "13800138000",
        companyEntityId: "company-1",
        requestedAmountCents: 70000n,
        handledByUserId: "handler-1",
        factWitnessUserId: null
      };
      tx.expenseClaim.findUnique
        .mockResolvedValueOnce({ generalProcurementId: null, spotProcurementId: null, projectId: "project-1", linkedProcurementKind: null, costBearingCompanySpecified: false, costBearingCompanyEntityId: null })
        .mockResolvedValueOnce({ ...claim, status: "approval_pending", approvalInstanceId: "inst-1", loanOffsetAmountCents: 60000n, companyPayableAmountCents: 10000n });
      tx.approvalInstance.create.mockResolvedValue({ id: "inst-1" });
      tx.expenseClaim.update.mockResolvedValue({ id: "reimb-ext-1", status: "approval_pending" });
      tx.$queryRaw.mockImplementation(async (query: { sql: string }) => {
        if (query.sql.includes('"EmployeeProjectLoanAccount"')) {
          return [{ id: "acct-ext-p1", scopeKey: "project:project-1", balanceAmountCents: 60000n, reservedOffsetAmountCents: 0n }];
        }
        if (query.sql.includes('"ExpenseClaim"')) {
          return [claim];
        }
        return [];
      });
      tx.employeeProjectLoanEntry.findMany.mockResolvedValue([
        { id: "disb-1", amountCents: 40000n },
        { id: "disb-2", amountCents: 50000n }
      ]);
      tx.expenseLoanOffsetReservation.findMany.mockResolvedValue([
        { loanEntryId: "disb-1", amountCents: 10000n }
      ]);
      tx.expenseLoanOffsetReservation.aggregate.mockResolvedValue({ _max: { sequenceNo: 1 } });

      const submitted = await service.submit("reimb-ext-1", "handler-1");
      expect(submitted).toEqual({
        id: "reimb-ext-1",
        status: "approval_pending",
        approvalInstanceId: "inst-1",
        loanOffsetAmountCents: "60000",
        companyPayableAmountCents: "10000"
      });

      const loanAccountSql = tx.$queryRaw.mock.calls.find(([q]: [{ sql: string }]) =>
        q.sql.includes('"EmployeeProjectLoanAccount"')
      )?.[0];
      expect(loanAccountSql.values).toEqual(["external:张 师傅", "project:project-1"]);

      // FIFO: disb-1 has 30000 left, disb-2 covers remaining 30000
      expect(tx.expenseLoanOffsetReservation.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ loanAccountId: "acct-ext-p1", loanEntryId: "disb-1", amountCents: 30000n, sequenceNo: 2 }),
          expect.objectContaining({ loanAccountId: "acct-ext-p1", loanEntryId: "disb-2", amountCents: 30000n, sequenceNo: 3 })
        ]
      });
      expect(tx.employeeProjectLoanAccount.update).toHaveBeenCalledWith({
        where: { id: "acct-ext-p1" },
        data: { reservedOffsetAmountCents: 60000n }
      });
    });

    it("scopes company-daily external reimbursements to ['general', 'company:<id>'] without crossing into project accounts", async () => {
      const { service, tx } = createExternalLoanHarness({ approvalAssignments });
      const claim = {
        id: "reimb-ext-general",
        claimType: "reimbursement",
        status: "draft",
        projectId: null,
        actualPurchaseBatchId: null,
        linkedProcurementKind: null,
        applicantUserId: null,
        applicantNameSnapshot: "张师傅",
        applicantPhoneSnapshot: null,
        companyEntityId: "company-1",
        requestedAmountCents: 20000n,
        handledByUserId: "handler-1",
        factWitnessUserId: null
      };
      tx.expenseClaim.findUnique
        .mockResolvedValueOnce({ generalProcurementId: null, spotProcurementId: null, projectId: null, linkedProcurementKind: null, costBearingCompanySpecified: false, costBearingCompanyEntityId: null })
        .mockResolvedValueOnce({ ...claim, status: "approval_pending", approvalInstanceId: "inst-g", loanOffsetAmountCents: 0n, companyPayableAmountCents: 20000n });
      tx.approvalInstance.create.mockResolvedValue({ id: "inst-g" });
      tx.expenseClaim.update.mockResolvedValue({ id: "reimb-ext-general", status: "approval_pending" });
      tx.$queryRaw.mockImplementation(async (query: { sql: string }) => {
        if (query.sql.includes('"ExpenseClaim"')) return [claim];
        return [];
      });

      const submitted = await service.submit("reimb-ext-general", "handler-1");
      expect(submitted.loanOffsetAmountCents).toBe("0");
      const loanAccountSql = tx.$queryRaw.mock.calls.find(([q]: [{ sql: string }]) =>
        q.sql.includes('"EmployeeProjectLoanAccount"')
      )?.[0];
      expect(loanAccountSql.values).toEqual(["external:张师傅", "general", "company:company-1"]);
    });

    it("releases reserved offset on withdrawApproval() and on review(reject) for external borrower", async () => {
      // 1. withdrawApproval
      const h1 = createExternalLoanHarness();
      const claim = {
        id: "reimb-ext-w",
        claimType: "reimbursement",
        status: "approval_pending",
        projectId: "project-1",
        applicantUserId: null,
        approvalInstanceId: "inst-w",
        handledByUserId: "handler-1",
        fundedAmountCents: 0n
      };
      const round = {
        id: "inst-w",
        applicantUserId: "handler-1",
        frozenNodes: [
          { roleKeys: ["finance_director"], mode: "any", approvedRoleKeys: [], protocolVersion: 1, executionMode: "parallel" }
        ]
      };
      h1.tx.expenseClaim.findUnique.mockResolvedValue(claim);
      h1.tx.$queryRaw.mockImplementation(async (query: { sql: string }) => {
        if (query.sql.includes('"ApprovalInstance"')) return [round];
        if (query.sql.includes('"EmployeeProjectLoanAccount"')) return [{ id: "acct-ext-p1", reservedOffsetAmountCents: 60000n }];
        if (query.sql.includes('"User"')) return [{ isActive: true }];
        return [claim];
      });
      h1.tx.expenseLoanOffsetReservation.findMany.mockResolvedValue([
        { id: "res-1", loanAccountId: "acct-ext-p1", amountCents: 60000n }
      ]);

      await expect(h1.service.withdrawApproval("reimb-ext-w", "handler-1", "inst-w")).resolves.toEqual({
        id: "reimb-ext-w",
        status: "draft"
      });
      expect(h1.tx.employeeProjectLoanAccount.update).toHaveBeenCalledWith({
        where: { id: "acct-ext-p1" },
        data: { reservedOffsetAmountCents: 0n }
      });

      // 2. review(reject)
      const h2 = createExternalLoanHarness({ roles: ["finance_director"] });
      const rejectRound = {
        id: "inst-rej",
        applicantUserId: "handler-1",
        currentNodeIndex: 0,
        frozenNodes: [
          {
            name: "财务主管",
            roleKeys: ["finance_director"],
            mode: "any",
            candidateUserIds: ["fin-1"],
            candidateUserIdsByRole: { finance_director: ["fin-1"] },
            approvedRoleKeys: [],
            protocolVersion: 1,
            executionMode: "parallel",
            candidatePolicy: "current_role_scope",
            roleScopesByRole: { finance_director: "global" }
          }
        ]
      };
      h2.tx.$queryRaw.mockImplementation(async (query: { sql: string }) => {
        if (query.sql.includes('"ApprovalInstance"')) return [rejectRound];
        if (query.sql.includes('"EmployeeProjectLoanAccount"')) return [{ id: "acct-ext-p1", reservedOffsetAmountCents: 40000n }];
        if (query.sql.includes('"User"')) return [{ isActive: true }];
        return [{ ...claim, approvalInstanceId: "inst-rej" }];
      });
      h2.tx.expenseLoanOffsetReservation.findMany.mockResolvedValue([
        { id: "res-2", loanAccountId: "acct-ext-p1", amountCents: 40000n }
      ]);

      await expect(
        h2.service.review("reimb-ext-w", "fin-1", {
          decision: "reject",
          comment: "附件不全",
          approvalInstanceId: "inst-rej",
          approvalDutyIndex: 0
        })
      ).resolves.toEqual({ id: "reimb-ext-w", status: "draft" });
      expect(h2.tx.employeeProjectLoanAccount.update).toHaveBeenCalledWith({
        where: { id: "acct-ext-p1" },
        data: { reservedOffsetAmountCents: 0n }
      });
    });

    it("posts external borrower offset reservations on final approval and appends operating ledger entry", async () => {
      const { service, tx, operatingSources } = createExternalLoanHarness({ roles: ["general_manager"] });
      const claim = {
        id: "reimb-ext-approve",
        code: "BX-20261215-009",
        claimType: "reimbursement",
        status: "approval_pending",
        projectId: "project-1",
        actualPurchaseBatchId: null,
        generalProcurementId: null,
        linkedProcurementKind: null,
        approvalInstanceId: "inst-final",
        applicantUserId: null,
        handledByUserId: "handler-1",
        factWitnessUserId: null,
        requestedAmountCents: 30000n,
        loanOffsetAmountCents: 30000n,
        companyPayableAmountCents: 0n,
        approvedAt: null,
        voidedAt: null,
        fundedAmountCents: 0n,
        costBearingCompanySpecified: false,
        costBearingCompanyEntityId: null
      };
      const round = {
        id: "inst-final",
        applicantUserId: "handler-1",
        currentNodeIndex: 0,
        frozenNodes: [
          {
            name: "董事长/总经理",
            roleKeys: ["chairman", "general_manager"],
            mode: "any",
            candidateUserIds: ["gm-1"],
            candidateUserIdsByRole: { general_manager: ["gm-1"] },
            approvedRoleKeys: [],
            protocolVersion: 1,
            executionMode: "parallel",
            candidatePolicy: "current_role_scope",
            roleScopesByRole: { chairman: "global", general_manager: "global" }
          }
        ]
      };
      tx.$queryRaw.mockImplementation(async (query: { sql: string }) => {
        if (query.sql.includes('"ApprovalInstance"')) return [round];
        if (query.sql.includes('"HandwrittenSignatureVersion"')) {
          return [{ id: "sig-1", fileId: "sig-file-1", contentSha256: "a".repeat(64) }];
        }
        if (query.sql.includes('"FileObject"')) {
          return [{ id: "sig-file-1", contentSha256: "a".repeat(64), storageStatus: "active" }];
        }
        if (query.sql.includes('"EmployeeProjectLoanAccount"')) {
          return [{ id: "acct-ext-p1", companyEntityId: null, offsetAmountCents: 0n, reservedOffsetAmountCents: 30000n, balanceAmountCents: 50000n }];
        }
        if (query.sql.includes('"EmployeeProjectLoanEntry"')) return [{ nextSequenceNo: 2n }];
        if (query.sql.includes('"User"')) return [{ id: "gm-1", isActive: true, name: "总经理" }];
        return [claim];
      });
      tx.expenseLoanOffsetReservation.findMany.mockResolvedValue([
        { id: "res-1", loanAccountId: "acct-ext-p1", loanEntryId: "disb-1", amountCents: 30000n }
      ]);
      tx.employeeProjectLoanEntry.create.mockResolvedValue({ id: "offset-entry-1" });
      tx.expenseClaim.update.mockResolvedValue({ id: "reimb-ext-approve", status: "offset_completed" });

      const result = await service.review("reimb-ext-approve", "gm-1", {
        decision: "approve",
        approvalInstanceId: "inst-final",
        approvalDutyIndex: 0
      });
      expect(result).toEqual({ id: "reimb-ext-approve", status: "offset_completed", completed: true });
      expect(tx.employeeProjectLoanAccount.update).toHaveBeenCalledWith({
        where: { id: "acct-ext-p1" },
        data: {
          offsetAmountCents: 30000n,
          reservedOffsetAmountCents: 0n,
          balanceAmountCents: 20000n
        }
      });
      expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          projectId: "project-1",
          sourceType: "employee_project_loan_entry",
          sourceBusinessId: "offset-entry-1"
        }),
        "gm-1"
      );
    });
  });

  describe("recordEmployeeLoanRepayment() & reverseEmployeeLoanRepayment() for external borrower", () => {
    it("records repayment against external borrowerKey and updates account balances", async () => {
      const { service, tx } = createExternalLoanHarness({ roles: ["finance_staff"] });
      const claim = {
        id: "loan-ext-1",
        code: "JK-20261215-001",
        claimType: "loan",
        status: "disbursed",
        projectId: "project-1",
        companyEntityId: null,
        applicantUserId: null,
        applicantNameSnapshot: "张师傅"
      };
      tx.expenseClaim.findUnique.mockResolvedValue(claim);
      tx.$queryRaw
        .mockResolvedValueOnce([{ id: "acct-ext-1", repaidAmountCents: 0n, reservedOffsetAmountCents: 10000n, balanceAmountCents: 50000n }])
        .mockResolvedValueOnce([{ nextSequenceNo: 2n }]);
      tx.employeeLoanRepayment.create.mockResolvedValue({ id: "rep-ext-1" });
      mockedCreditRepayment.mockResolvedValue({
        fundingChannel: "company",
        accountId: "fund-acct-1",
        companyEntityId: "company-1",
        accountName: "建工公司",
        registrationId: "reg-rep-1"
      });
      tx.employeeProjectLoanEntry.create.mockResolvedValue({ id: "entry-rep-1" });

      const result = await service.recordEmployeeLoanRepayment("loan-ext-1", "cashier-1", {
        amountCents: "30000",
        repaidAt: "2026-12-15",
        paymentMethod: "银行转账",
        voucherFileId: "voucher-1",
        accountScopeKey: "company:company-1",
        expectedRegistrationId: "reg-0",
        confirmationPassword: "pwd"
      });

      expect(result).toMatchObject({
        id: "rep-ext-1",
        loanAccountId: "acct-ext-1",
        amountCents: "30000",
        balanceAmountCents: "20000",
        status: "confirmed"
      });
      expect(tx.$queryRaw.mock.calls[0][0].values).toEqual(["external:张师傅", "project:project-1"]);
      expect(tx.employeeProjectLoanAccount.update).toHaveBeenCalledWith({
        where: { id: "acct-ext-1" },
        data: { repaidAmountCents: 30000n, balanceAmountCents: 20000n }
      });
    });

    it("reverses external borrower repayment when borrowerKey matches and rejects cross-borrower mismatch", async () => {
      const { service, tx } = createExternalLoanHarness({ roles: ["finance_director"] });
      const claim = {
        id: "loan-ext-1",
        code: "JK-20261215-001",
        claimType: "loan",
        status: "disbursed",
        projectId: "project-1",
        companyEntityId: null,
        applicantUserId: null,
        applicantNameSnapshot: "张师傅"
      };
      tx.expenseClaim.findUnique.mockResolvedValue(claim);
      tx.employeeLoanRepayment.findUnique.mockResolvedValue({ id: "rep-ext-1", status: "confirmed" });
      tx.employeeProjectLoanEntry.findFirst.mockResolvedValue({ id: "entry-rep-1", occurredAt: new Date("2026-12-15T00:00:00.000Z") });
      tx.employeeProjectLoanEntry.create.mockResolvedValue({ id: "entry-rev-1" });
      mockedDebitReversal.mockResolvedValue({ registrationId: "reg-rev-1" });

      tx.$queryRaw
        .mockResolvedValueOnce([{ id: "rep-ext-1", loanAccountId: "acct-ext-1", amountCents: 30000n, status: "confirmed", fundingChannel: "company", fundAccountId: "fund-acct-1", fundRegistrationId: "reg-rep-1" }])
        .mockResolvedValueOnce([{ id: "acct-ext-1", userId: null, borrowerKey: "external:张师傅", projectId: "project-1", repaidAmountCents: 30000n, balanceAmountCents: 20000n }])
        .mockResolvedValueOnce([{ nextSequenceNo: 3n }]);

      const reversed = await service.reverseEmployeeLoanRepayment("loan-ext-1", "rep-ext-1", "fin-dir-1", {
        reason: "退回金额录入错误",
        confirmationPassword: "pwd"
      });
      expect(reversed).toMatchObject({
        id: "rep-ext-1",
        status: "reversed",
        balanceAmountCents: "50000"
      });
      expect(tx.employeeProjectLoanAccount.update).toHaveBeenCalledWith({
        where: { id: "acct-ext-1" },
        data: { repaidAmountCents: 0n, balanceAmountCents: 50000n }
      });

      // Mismatched external borrower on account must be rejected with ConflictException
      tx.$queryRaw
        .mockResolvedValueOnce([{ id: "rep-ext-2", loanAccountId: "acct-ext-other", amountCents: 10000n, status: "confirmed", fundingChannel: "company", fundAccountId: null, fundRegistrationId: null }])
        .mockResolvedValueOnce([{ id: "acct-ext-other", userId: null, borrowerKey: "external:李师傅", projectId: "project-1", repaidAmountCents: 10000n, balanceAmountCents: 10000n }]);

      await expect(
        service.reverseEmployeeLoanRepayment("loan-ext-1", "rep-ext-2", "fin-dir-1", {
          reason: "误操作",
          confirmationPassword: "pwd"
        })
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("createOptions().externalLoanBorrowers aggregation & scope visibility", () => {
    it("aggregates disbursed external accounts and undisbursed external loan claims, completely omits invisible-project-only borrowers/PII, and sorts deterministically", async () => {
      const { service, tx } = createExternalLoanHarness({
        roles: ["employee"],
        visibleProjectIds: ["project-1"]
      });

      tx.employeeProjectLoanAccount.findMany.mockResolvedValue([
        {
          borrowerKey: "external:张师傅",
          borrowerNameSnapshot: "张师傅",
          borrowerPhoneSnapshot: null,
          scopeKey: "project:project-1",
          projectId: "project-1",
          companyEntityId: null,
          balanceAmountCents: 50000n,
          reservedOffsetAmountCents: 12000n
        },
        {
          // Confidential project account for an accessible borrower must NOT leak its phone or balance
          borrowerKey: "external:张师傅",
          borrowerNameSnapshot: "张师傅",
          borrowerPhoneSnapshot: "13999999999",
          scopeKey: "project:project-secret",
          projectId: "project-secret",
          companyEntityId: null,
          balanceAmountCents: 999999n,
          reservedOffsetAmountCents: 0n
        },
        {
          borrowerKey: "external:张师傅",
          borrowerNameSnapshot: "张师傅",
          borrowerPhoneSnapshot: null,
          scopeKey: "general",
          projectId: null,
          companyEntityId: null,
          balanceAmountCents: 20000n,
          reservedOffsetAmountCents: 25000n // reserved > balance -> clamps to 0
        },
        {
          // Borrower who ONLY exists in an inaccessible confidential project -> must be completely omitted
          borrowerKey: "external:李队长",
          borrowerNameSnapshot: "李队长",
          borrowerPhoneSnapshot: "13500009999",
          scopeKey: "project:project-secret",
          projectId: "project-secret",
          companyEntityId: null,
          balanceAmountCents: 80000n,
          reservedOffsetAmountCents: 0n
        },
        {
          borrowerKey: "external:赵班长",
          borrowerNameSnapshot: "赵班长",
          borrowerPhoneSnapshot: "13700001111",
          scopeKey: "company:company-1",
          projectId: null,
          companyEntityId: "company-1",
          balanceAmountCents: 100000n,
          reservedOffsetAmountCents: 10000n
        }
      ]);

      tx.expenseClaim.findMany.mockResolvedValue([
        // Brand new undisbursed external loan on accessible project
        { projectId: "project-1", applicantNameSnapshot: "  陈电工 ", applicantPhoneSnapshot: "13600002222" },
        // Brand new undisbursed external loan on company daily (projectId: null)
        { projectId: null, applicantNameSnapshot: "周焊工", applicantPhoneSnapshot: null },
        // Undisbursed external loan on confidential project -> must be completely omitted (zero PII leak)
        { projectId: "project-secret", applicantNameSnapshot: "绝密包工头", applicantPhoneSnapshot: "13100008888" },
        // Confidential claim for accessible borrower must NOT leak phone
        { projectId: "project-secret", applicantNameSnapshot: "张师傅", applicantPhoneSnapshot: "13888887777" }
      ]);

      const options = await service.createOptions("handler-1");

      // Both Prisma queries enforce project visibility in WHERE
      expect(tx.employeeProjectLoanAccount.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            borrowerKind: "external_person",
            OR: [{ projectId: null }, { projectId: { in: ["project-1"] } }]
          })
        })
      );
      expect(tx.expenseClaim.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            claimType: "loan",
            applicantUserId: null,
            OR: [{ projectId: null }, { projectId: { in: ["project-1"] } }]
          })
        })
      );

      expect(options.externalLoanBorrowers).toEqual([
        {
          borrowerKey: "external:赵班长",
          name: "赵班长",
          phone: "13700001111",
          totalBalanceAmountCents: "100000",
          scopes: [
            {
              scopeKey: "company:company-1",
              projectId: null,
              companyEntityId: "company-1",
              balanceAmountCents: "100000",
              reservedOffsetAmountCents: "10000",
              availableOffsetAmountCents: "90000"
            }
          ]
        },
        {
          borrowerKey: "external:张师傅",
          name: "张师傅",
          phone: null, // confidential project phones NOT leaked
          totalBalanceAmountCents: "70000", // 50000 + 20000 (project-secret excluded!)
          scopes: [
            {
              scopeKey: "general",
              projectId: null,
              companyEntityId: null,
              balanceAmountCents: "20000",
              reservedOffsetAmountCents: "25000",
              availableOffsetAmountCents: "0"
            },
            {
              scopeKey: "project:project-1",
              projectId: "project-1",
              companyEntityId: null,
              balanceAmountCents: "50000",
              reservedOffsetAmountCents: "12000",
              availableOffsetAmountCents: "38000"
            }
          ]
        },
        // Zero visible balance entries sorted by name ASC (陈电工 vs 周焊工); 李队长 & 绝密包工头 completely omitted
        {
          borrowerKey: "external:陈电工",
          name: "陈电工",
          phone: "13600002222",
          totalBalanceAmountCents: "0",
          scopes: []
        },
        {
          borrowerKey: "external:周焊工",
          name: "周焊工",
          phone: null,
          totalBalanceAmountCents: "0",
          scopes: []
        }
      ]);
      expect(options.externalLoanBorrowers.map((b) => b.name)).not.toContain("李队长");
      expect(options.externalLoanBorrowers.map((b) => b.name)).not.toContain("绝密包工头");
    });
  });

  it("still rejects directProcurementReimbursement for external non-system applicant", async () => {
    const { service, tx } = createExternalLoanHarness({ roles: ["comprehensive_director"] });
    Object.assign(tx.generalProcurement, {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "gp-1",
          code: "ZCG-001",
          scope: "project",
          projectId: "project-1",
          status: "approved_pending_procurement",
          requestProtocolVersion: 2
        }
      ])
    });
    Object.assign(tx, {
      expenseClaimProcurementLink: { findMany: jest.fn().mockResolvedValue([]) }
    });
    await expect(
      service.create("handler-1", {
        claimType: "reimbursement",
        projectId: "project-1",
        paymentSubjectKind: "company",
        companyEntityId: "company-1",
        generalProcurementIds: ["gp-1"],
        applicantName: "外部人员",
        reason: "代填采购报销",
        requestedAmountCents: "10000",
        lines: [{ expenseCategory: "办公用品", occurredOn: "2026-12-15", purpose: "采购", amountCents: "10000", receiptCount: 1, evidenceType: "invoice" }]
      })
    ).rejects.toThrow("综合部代填采购合并报销时，实际报销人必须选择系统内在职员工");
  });
});
