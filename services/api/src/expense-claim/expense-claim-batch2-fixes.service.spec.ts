import { ForbiddenException } from "@nestjs/common";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import { FileService, PrivateFileStorage } from "../file/file.service";
import { BusinessNumberingService } from "../business-number/business-numbering.service";
import { type OperatingSourceAppendPort } from "../operating-ledger/operating-source-replay.service";
import { sharedChromiumPool } from "../pdf/shared-chromium.service";
import { renderExpenseClaimFinalPaymentPdf } from "./expense-claim-final-payment-pdf";
import { ExpenseClaimFundingNotificationService } from "./expense-claim-funding-notification.service";
import { ExpenseClaimService } from "./expense-claim.service";
import * as registeredOperationalPayment from "../fund-account/registered-operational-payment";

describe("ExpenseClaim Batch 2 fixes & Scheme A", () => {
  afterAll(async () => {
    await sharedChromiumPool.close();
  });

  function makeExpenseHarness(overrides?: {
    claim?: Record<string, unknown>;
    rolesByUser?: Record<string, string[]>;
    projectRolesByUser?: Record<string, Record<string, string[]>>;
  }) {
    const updatedAt = new Date("2026-12-09T06:00:00.000Z");
    const defaultClaim = {
      id: "claim-1",
      code: "BX20261209001",
      claimType: "reimbursement",
      incidentalExpenseCategory: null,
      status: "approved_pending_payment",
      projectId: "project-1",
      applicantUserId: "applicant-1",
      handledByUserId: "handler-1",
      companyEntityId: "company-1",
      companyEntityNameSnapshot: "贵州华鑫公司",
      costBearingCompanySpecified: false,
      costBearingCompanyEntityId: null,
      approvalInstanceId: "approval-1",
      paymentSubject: "company",
      paymentSubjectCompanyEntityId: "company-1",
      paymentSubjectNameSnapshot: "贵州华鑫公司",
      paymentSubjectAdjustmentReason: null,
      paymentSubjectAdjustedAt: null,
      paymentSubjectAdjustedByUserId: null,
      paymentSubjectAdjustedByRoleKey: null,
      loanFundingChannel: null,
      loanFundingChannelAdjustmentReason: null,
      loanFundingChannelAdjustedAt: null,
      loanFundingChannelAdjustedByUserId: null,
      loanFundingChannelAdjustedByRoleKey: null,
      applicantNameSnapshot: "王报销",
      applicantPhoneSnapshot: "13800001111",
      handledByNameSnapshot: "李代办",
      proxyReason: "由综合部代办",
      factWitnessUserId: null,
      factWitnessNameSnapshot: null,
      reason: "测试报销",
      requestedAmountCents: 100000n,
      requestedAmountYuan: null,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 100000n,
      fundedAmountCents: 40000n,
      paymentMethod: "bank_transfer",
      payeeNameSnapshot: "王报销",
      payeeAccountNameSnapshot: "王报销",
      payeeBankNameSnapshot: "工商银行",
      payeeBankAccountSnapshot: "6222021234567890123",
      loanExpectedClearanceAt: null,
      submittedAt: new Date("2026-12-09T05:00:00.000Z"),
      approvedAt: new Date("2026-12-09T05:30:00.000Z"),
      voidedAt: null,
      updatedAt,
      generalProcurementId: null,
      spotProcurementId: null,
      actualPurchaseBatchId: null,
      ...overrides?.claim
    };

    const rolesByUser = overrides?.rolesByUser ?? {};
    const projectRolesByUser = overrides?.projectRolesByUser ?? {};
    const positionKeyMap = new Map<string, string>();
    const allRoleKeys = new Set<string>([
      ...Object.values(rolesByUser).flat(),
      ...Object.values(projectRolesByUser).flatMap((projects) => Object.values(projects).flat())
    ]);
    for (const key of allRoleKeys) {
      positionKeyMap.set(`pos-${key}`, key);
    }

    const tx = {
      $queryRaw: jest.fn(async () => [{ ...defaultClaim, isActive: true }]),
      user: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          name: `用户-${where.id}`,
          phone: "13800000000",
          isActive: true
        })),
        findMany: jest.fn(async ({ where }: { where: { id?: { in?: string[] } } }) =>
          (where.id?.in ?? []).map((id) => ({ id, name: `用户-${id}`, isActive: true }))
        )
      },
      userPosition: {
        findMany: jest.fn(async ({ where }: { where: { userId?: string; OR?: Array<{ projectId?: string | null }> } }) => {
          const userId = where.userId ?? "";
          const globalRoles = rolesByUser[userId] ?? [];
          const rows: Array<{ userId: string; positionId: string; projectId: string | null }> =
            globalRoles.map((role) => ({ userId, positionId: `pos-${role}`, projectId: null }));
          const projectId = where.OR?.find((item) => item.projectId)?.projectId;
          if (projectId) {
            const pRoles = projectRolesByUser[userId]?.[projectId] ?? [];
            for (const role of pRoles) {
              rows.push({ userId, positionId: `pos-${role}`, projectId });
            }
          }
          return rows;
        })
      },
      projectMember: {
        findMany: jest.fn(async () => [])
      },
      position: {
        findMany: jest.fn(async ({ where }: { where?: { id?: { in?: string[] } } }) =>
          (where?.id?.in ?? []).map((id) => ({ id, key: positionKeyMap.get(id) ?? id.replace(/^pos-/, "") }))
        )
      },
      companyEntity: {
        findFirst: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          name: where.id === "company-2" ? "贵阳建工公司" : "贵州华鑫公司"
        })),
        findUnique: jest.fn(async () => null),
        findMany: jest.fn(async () => [
          { id: "company-1", name: "贵州华鑫公司" },
          { id: "company-2", name: "贵阳建工公司" }
        ])
      },
      project: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          code: "XM-01",
          name: "测试项目",
          isActive: true
        })),
        findFirst: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          isActive: true
        })),
        findMany: jest.fn(async () => [{ id: "project-1", code: "XM-01", name: "测试项目" }])
      },
      expenseClaim: {
        findFirst: jest.fn(async () => defaultClaim),
        findUnique: jest.fn(async () => defaultClaim),
        findMany: jest.fn(async () => [defaultClaim]),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          ...defaultClaim,
          ...data,
          id: "created-claim-1"
        })),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          ...defaultClaim,
          ...data
        }))
      },
      expenseClaimLine: {
        findMany: jest.fn(async () => [
          {
            id: "line-1",
            expenseClaimId: defaultClaim.id,
            sortOrder: 1,
            expenseCategory: "差旅费",
            occurredOn: new Date("2026-12-09T00:00:00.000Z"),
            purpose: "出差",
            quantity: null,
            receiptCount: 1,
            amountCents: 100000n,
            amountYuan: null,
            evidenceType: "invoice",
            noEvidenceReason: null,
            remark: null
          }
        ]),
        createMany: jest.fn(async () => ({ count: 1 })),
        deleteMany: jest.fn(async () => ({ count: 1 }))
      },
      expenseClaimAttachment: {
        findMany: jest.fn(async () => []),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "att-1",
          ...data,
          createdAt: new Date()
        }))
      },
      expenseClaimPaymentExecution: {
        findMany: jest.fn(async () => []),
        findUnique: jest.fn(async () => null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "exec-1", ...data }))
      },
      paymentExecutionRefund: {
        findMany: jest.fn(async () => []),
        aggregate: jest.fn(async () => ({ _sum: { amountCents: 0n } }))
      },
      pdfDocument: { findFirst: jest.fn(async () => null) },
      approvalInstance: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
      approvalActionLog: { findMany: jest.fn(async () => []) },
      expenseClaimEntrySnapshot: { findMany: jest.fn(async () => []) },
      projectParticipatingCompany: { findMany: jest.fn(async () => []) },
      fileObject: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          uploadedByUserId: "cashier-1"
        })),
        findMany: jest.fn(async () => [])
      }
    };

    const prisma = {
      ...tx,
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx)
    } as unknown as PrismaService;
    const audit = { record: jest.fn(async () => undefined) } as unknown as AuditService;
    const numbering = { allocateDaily: jest.fn(async () => "LXFY20261209001") } as unknown as BusinessNumberingService;
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn(async () => undefined)
    } as unknown as OperatingSourceAppendPort;
    const visibility = {
      visibleProjectIds: jest.fn(async () => ["project-1"]),
      visibleProjectIdsInTransaction: jest.fn(async () => ["project-1"]),
      businessProjectIdsInTransaction: jest.fn(async () => ["project-1"])
    } as unknown as ProjectVisibilityService;
    const files = {
      assertFileHasNoBusinessBinding: jest.fn(async (_tx: unknown, fileId: string) => ({
        id: fileId,
        uploadedByUserId: "applicant-1"
      }))
    } as unknown as FileService;
    const fundingNotifications = {
      queue: jest.fn(async () => true),
      afterCommit: jest.fn(async () => undefined)
    } as unknown as ExpenseClaimFundingNotificationService;
    const auth = {
      confirmPassword: jest.fn(async () => undefined)
    } as unknown as AuthService;

    const service = new ExpenseClaimService(
      prisma,
      numbering,
      audit,
      auth,
      visibility,
      files,
      undefined,
      operatingSources,
      undefined,
      fundingNotifications
    );

    return { service, tx, fundingNotifications, files };
  }

  it("Scheme A: allows company-daily incidental_expense (projectId=null) with no fact witness", async () => {
    const { service, tx } = makeExpenseHarness({ rolesByUser: { "staff-1": ["employee"] } });
    const created = await service.create("staff-1", {
      claimType: "incidental_expense",
      incidentalExpenseCategory: "temporary_service",
      paymentSubjectKind: "company",
      companyEntityId: "company-1",
      applicantUserId: "staff-1",
      payeeName: "外部维保单位",
      reason: "总部消防年检无合同直付",
      requestedAmountCents: "350000"
    });
    expect(created.code).toBe("LXFY20261209001");
    expect(tx.expenseClaim.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          claimType: "incidental_expense",
          projectId: undefined,
          factWitnessUserId: null,
          payeeNameSnapshot: "外部维保单位"
        })
      })
    );
  });

  it("Bug 1: allows proxy-reimbursed applicantUserId to append post-approval attachments", async () => {
    const { service } = makeExpenseHarness({
      rolesByUser: { "applicant-1": ["employee"] }
    });
    const detail = await service.getMine("claim-1", "applicant-1");
    expect(detail.attachmentPermissions.canAppendEvidence).toBe(true);

    const appended = await service.appendAttachment("claim-1", "applicant-1", {
      fileId: "file-inv-1",
      category: "invoice"
    });
    expect(appended.stage).toBe("post_submit_append");
  });

  it("Bug 2: lets chairman, general_manager, deputy_general_manager, and project_manager read approved claim detail without 404 (while keeping append restricted)", async () => {
    const { service } = makeExpenseHarness({
      rolesByUser: {
        "chair-1": ["chairman"],
        "gm-1": ["general_manager"],
        "dgm-1": ["deputy_general_manager"]
      },
      projectRolesByUser: {
        "pm-1": { "project-1": ["project_manager"] }
      }
    });

    for (const actorId of ["chair-1", "gm-1", "dgm-1", "pm-1"]) {
      const detail = await service.getMine("claim-1", actorId);
      expect(detail.id).toBe("claim-1");
      expect(detail.attachmentPermissions.canAppendEvidence).toBe(false);
    }
  });

  it("Bug 4: exportLedger subtracts fundedAmountCents, supports frontend column aliases, resolves procurement_* labels, and loads categories for non-global roles", async () => {
    const { service, tx } = makeExpenseHarness({
      claim: {
        id: "claim-gp-1",
        claimType: "incidental_expense",
        incidentalExpenseCategory: "procurement_equipment",
        companyPayableAmountCents: 100000n,
        fundedAmountCents: 40000n
      },
      rolesByUser: { "applicant-1": ["employee"] }
    });
    tx.expenseClaim.findMany.mockResolvedValueOnce([
      {
        id: "claim-gp-1",
        code: "LXFY001",
        claimType: "incidental_expense",
        incidentalExpenseCategory: "procurement_equipment",
        loanFundingChannel: null,
        status: "partially_paid",
        projectId: "project-1",
        project: { id: "project-1", code: "XM-01", name: "测试项目" },
        companyEntityNameSnapshot: "贵州华鑫公司",
        paymentSubject: "company",
        paymentSubjectNameSnapshot: "贵州华鑫公司",
        applicantNameSnapshot: "王报销",
        handledByNameSnapshot: "李代办",
        reason: "设备直付",
        payeeNameSnapshot: "供应商A",
        requestedAmountCents: 100000n,
        requestedAmountYuan: null,
        loanOffsetAmountCents: 0n,
        companyPayableAmountCents: 100000n,
        fundedAmountCents: 40000n,
        updatedAt: new Date("2026-12-09T06:00:00.000Z")
      }
    ] as never);

    const ledger = await service.listLedger("applicant-1", { claimType: "incidental_expense" });
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0].claimTypeLabel).toBe("无合同直接付款");
    expect(ledger.rows[0].categoryLabel).toBe("综合采购·设备");
    expect(ledger.filters.claimType).toBe("incidental_expense");

    const exported = await service.exportLedger("applicant-1", {
      columns: "code,requestedAmount,settledAmount,outstandingAmount,updatedAt"
    });
    expect(exported.buffer.byteLength).toBeGreaterThan(0);
    expect(exported.fileName).toContain("费用与报销台账");
  });

  it("Bug 5: allows recording payment on today's Beijing calendar date even during 00:00-07:59 Beijing time", async () => {
    // 2026-12-09T17:30:00Z is 2026-12-10 01:30 Beijing time
    jest.useFakeTimers().setSystemTime(new Date("2026-12-09T17:30:00.000Z"));
    const registeredSpy = jest
      .spyOn(registeredOperationalPayment, "appendRegisteredOperationalPayment")
      .mockResolvedValue({
        accountId: "acc-1",
        accountName: "贵州华鑫基本户",
        scopeKey: "company:company-1",
        openingTreatment: "not_included",
        ledgerEntries: [],
        sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "50000" }]
      } as never);
    try {
      const { service } = makeExpenseHarness({
        claim: {
          fundedAmountCents: 0n,
          companyPayableAmountCents: 100000n,
          status: "approved_pending_payment"
        },
        rolesByUser: {
          "cashier-1": ["finance_staff"]
        }
      });
      const beijingToday = chinaDateOnly(new Date());
      expect(beijingToday).toBe("2026-12-10");
      const registeredFunding = {
        scopeKey: "company:company-1",
        expectedRegistrationId: "reg-1",
        sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "50000" }]
      };
      const result = await service.recordPayment("claim-1", "cashier-1", {
        amountCents: "50000",
        paidAt: beijingToday,
        paymentMethod: "bank_transfer",
        voucherFileId: "voucher-1",
        confirmationPassword: "secret",
        registeredFunding
      });
      expect(result.status).toBe("partially_paid");

      await expect(
        service.recordPayment("claim-1", "cashier-1", {
          amountCents: "10000",
          paidAt: "2026-12-11",
          paymentMethod: "bank_transfer",
          voucherFileId: "voucher-2",
          confirmationPassword: "secret",
          registeredFunding: {
            scopeKey: "company:company-1",
            expectedRegistrationId: "reg-1",
            sourceAllocations: [{ sourceBatchId: "batch-1", amountCents: "10000" }]
          }
        })
      ).rejects.toThrow("付款日期不能晚于当前时间");
    } finally {
      registeredSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it("Bug 6: re-queues funding notification when adjustPaymentSubject switches company <-> public_cash", async () => {
    const { service, fundingNotifications } = makeExpenseHarness({
      claim: { fundedAmountCents: 0n, paymentSubject: "company" },
      rolesByUser: { "fin-dir": ["finance_director"] }
    });
    await service.adjustPaymentSubject("claim-1", "fin-dir", {
      paymentSubjectKind: "public_cash",
      reason: "改由公共现金实付"
    });
    expect(fundingNotifications.queue).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "claim-1", paymentSubject: "public_cash" }),
      "fin-dir"
    );
    expect(fundingNotifications.afterCommit).toHaveBeenCalledTimes(1);
  });

  it("Bug 7: allows editing unsubmitted draft, updates payee/bank on reimbursement & incidental_expense, loads paymentSubjectCompanyEntities, and formats loan disbursement PDF cleanly", async () => {
    const updatedAt = new Date("2026-12-09T06:00:00.000Z");
    const { service, tx } = makeExpenseHarness({
      claim: {
        status: "draft",
        submittedAt: null,
        approvedAt: null,
        approvalInstanceId: null,
        fundedAmountCents: 0n,
        claimType: "incidental_expense",
        incidentalExpenseCategory: "temporary_service",
        updatedAt
      }
    });

    const detail = await service.getMine("claim-1", "handler-1");
    expect(detail.canEditReturnedDraft).toBe(true);
    expect(detail.paymentSubjectCompanyEntities).toHaveLength(2);

    await service.editReturnedDraft("claim-1", "handler-1", {
      expectedUpdatedAt: updatedAt.toISOString(),
      reason: "更新后的事由",
      payeeName: "新收款单位",
      payeeBankName: "招商银行",
      payeeBankAccount: "6225880100009999",
      incidentalExpenseCategory: "sporadic_labor"
    });
    expect(tx.expenseClaim.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payeeNameSnapshot: "新收款单位",
          payeeBankNameSnapshot: "招商银行",
          payeeBankAccountSnapshot: "6225880100009999",
          incidentalExpenseCategory: "sporadic_labor"
        })
      })
    );

    const pdf = await renderExpenseClaimFinalPaymentPdf({
      title: "暂支备用金放款凭证单",
      offsetLabel: "放款渠道",
      offsetValueText: "公司账户（财务放款）",
      payableLabel: "批准放款",
      paidLabel: "实际放款",
      code: "JK20261209001",
      companyName: "公司账户（财务放款）",
      paymentSubjectName: "详见下方放款明细",
      projectName: "无项目（公司日常）",
      applicantName: "张员工",
      reason: "项目备用金",
      requestedAmountCents: 500000n,
      loanOffsetAmountCents: 0n,
      companyPayableAmountCents: 500000n,
      paidAmountCents: 500000n,
      payments: [{ paidAt: new Date("2026-12-09T00:00:00.000Z"), paymentMethod: "bank_transfer", amountCents: 500000n, note: null }]
    });
    expect(pdf.byteLength).toBeGreaterThan(1000);
  });

  it("Bug 3: FileService grants access to payment/disbursement/repayment vouchers and non-project final/approval PDFs for authorized actors and blocks strangers", async () => {
    const fileService = new FileService(
      {} as PrismaService,
      { record: jest.fn() } as unknown as AuditService,
      {} as PrivateFileStorage
    );
    const makeTx = (opts: {
      paymentExecution?: { expenseClaimId: string; recordedByUserId: string } | null;
      loanEntry?: { sourceExpenseClaimId: string | null; createdByUserId: string; loanAccountId: string } | null;
      loanRepayment?: { loanAccountId: string; recordedByUserId: string } | null;
      pdfDoc?: { businessType: string; businessId: string; templateKey: string } | null;
      roles?: string[];
    }) => {
      const base: Record<string, unknown> = {
        $queryRaw: jest.fn(async (query: { sql?: string }) => {
          const sql = typeof query?.sql === "string" ? query.sql : "";
          if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
          if (sql.includes("contract_economic_review_file_reference_catalog")) return [{ state: "legacy" }];
          return [];
        }),
        expenseClaimPaymentExecution: { findFirst: jest.fn(async () => opts.paymentExecution ?? null) },
        employeeProjectLoanEntry: { findFirst: jest.fn(async () => opts.loanEntry ?? null) },
        employeeLoanRepayment: { findFirst: jest.fn(async () => opts.loanRepayment ?? null) },
        employeeProjectLoanAccount: {
          findUnique: jest.fn(async () => ({ userId: "applicant-1", projectId: null }))
        },
        expenseClaim: {
          findUnique: jest.fn(async () => ({
            projectId: null,
            applicantUserId: "applicant-1",
            handledByUserId: "handler-1",
            approvalInstanceId: null
          }))
        },
        pdfDocument: {
          findFirst: jest.fn(async () => opts.pdfDoc ?? null),
          findMany: jest.fn(async () => [])
        },
        userPosition: {
          findMany: jest.fn(async () =>
            (opts.roles ?? []).map((role) => ({ positionId: `pos-${role}`, projectId: null, position: { key: role } }))
          )
        },
        position: {
          findMany: jest.fn(async () =>
            (opts.roles ?? []).map((role) => ({ id: `pos-${role}`, key: role }))
          )
        },
        projectMember: { findMany: jest.fn(async () => []) }
      };
      return new Proxy(base, {
        get(target, prop) {
          if (prop in target) return target[prop as string];
          if (typeof prop === "string") {
            return {
              findFirst: jest.fn(async () => null),
              findUnique: jest.fn(async () => null),
              findMany: jest.fn(async () => []),
              groupBy: jest.fn(async () => [])
            };
          }
          return undefined;
        }
      });
    };

    const assertDownload = (tx: unknown, fileId: string, actorId: string) =>
      (
        fileService as unknown as {
          assertCanDownloadFileObject(
            client: unknown,
            file: { id: string; uploadedByUserId: string },
            actor: string
          ): Promise<void>;
        }
      ).assertCanDownloadFileObject(tx, { id: fileId, uploadedByUserId: "uploader-other" }, actorId);

    // 1. Payment voucher readable by applicant & finance, denied to stranger
    await expect(
      assertDownload(makeTx({ paymentExecution: { expenseClaimId: "claim-1", recordedByUserId: "cashier-1" } }), "v-1", "applicant-1")
    ).resolves.toBeUndefined();
    await expect(
      assertDownload(makeTx({ paymentExecution: { expenseClaimId: "claim-1", recordedByUserId: "cashier-1" }, roles: ["employee"] }), "v-1", "stranger-1")
    ).rejects.toThrow(ForbiddenException);

    // 2. Loan repayment voucher readable by borrower & comprehensive_director, denied to stranger
    await expect(
      assertDownload(makeTx({ loanRepayment: { loanAccountId: "acct-1", recordedByUserId: "cashier-1" } }), "v-repay", "applicant-1")
    ).resolves.toBeUndefined();
    await expect(
      assertDownload(makeTx({ loanRepayment: { loanAccountId: "acct-1", recordedByUserId: "cashier-1" }, roles: ["comprehensive_director"] }), "v-repay", "comp-dir")
    ).resolves.toBeUndefined();
    await expect(
      assertDownload(makeTx({ loanRepayment: { loanAccountId: "acct-1", recordedByUserId: "cashier-1" }, roles: ["employee"] }), "v-repay", "stranger-1")
    ).rejects.toThrow(ForbiddenException);

    // 2b. External borrower loan repayment voucher (account.userId === null): recorder & finance allowed, stranger denied
    const externalTx = makeTx({
      loanRepayment: { loanAccountId: "acct-ext-1", recordedByUserId: "cashier-1" },
      roles: ["finance_staff"]
    });
    (externalTx as { employeeProjectLoanAccount: { findUnique: jest.Mock } }).employeeProjectLoanAccount.findUnique.mockResolvedValue({
      userId: null,
      projectId: null
    });
    await expect(assertDownload(externalTx, "v-repay-ext", "cashier-1")).resolves.toBeUndefined();
    await expect(assertDownload(externalTx, "v-repay-ext", "fin-other")).resolves.toBeUndefined();
    const externalStrangerTx = makeTx({
      loanRepayment: { loanAccountId: "acct-ext-1", recordedByUserId: "cashier-1" },
      roles: ["employee"]
    });
    (externalStrangerTx as { employeeProjectLoanAccount: { findUnique: jest.Mock } }).employeeProjectLoanAccount.findUnique.mockResolvedValue({
      userId: null,
      projectId: null
    });
    await expect(assertDownload(externalStrangerTx, "v-repay-ext", "stranger-1")).rejects.toThrow(ForbiddenException);

    // 3. Non-project final payment PDF readable by finance/applicant, denied to stranger
    await expect(
      assertDownload(
        makeTx({
          pdfDoc: { businessType: "expense_claim", businessId: "claim-1", templateKey: "expense_claim_final_payment_a5" },
          roles: ["finance_director"]
        }),
        "pdf-final-1",
        "fin-dir"
      )
    ).resolves.toBeUndefined();
    await expect(
      assertDownload(
        makeTx({
          pdfDoc: { businessType: "expense_claim", businessId: "claim-1", templateKey: "expense_claim_final_payment_a5" },
          roles: ["employee"]
        }),
        "pdf-final-1",
        "stranger-1"
      )
    ).rejects.toThrow(ForbiddenException);
  });
});
