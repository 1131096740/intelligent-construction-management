import { ContractRelationshipLedgerService } from "../contract-ledger/contract-relationship-ledger.service";
import { ContractReadService } from "../contract/contract-read.service";
import { SettlementReadService } from "../settlement/settlement-read.service";
import { PaymentReadService } from "../payment/payment-read.service";
import { RegisteredPaymentExecutionService } from "../payment/registered-payment-execution.service";
import { ExpenseClaimService } from "../expense-claim/expense-claim.service";
import { SpotProcurementReadService } from "../spot-procurement/spot-procurement-read.service";
import { GeneralProcurementService } from "../general-procurement/general-procurement.service";
import { TemporaryContractAdvanceService } from "../temporary-contract-advance/temporary-contract-advance.service";
import { NecessaryExpenseReserveService } from "../necessary-expense-reserve/necessary-expense-reserve.service";
import { normalizeLedgerExportQuery } from "./ledger-export-query";

describe("Batch 2 core 8 business ledger fields and createdAt/header sorting", () => {
  it("1. ContractRelationshipLedgerService returns initiatorName & createdAt and sorts by createdAt", async () => {
    const t1 = new Date("2026-06-01T08:00:00.000Z");
    const t2 = new Date("2026-06-05T08:00:00.000Z");
    const tx = {
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "示范项目" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c1",
            projectId: "p1",
            code: "HT-001",
            temporaryCode: null,
            name: "早期创建合同",
            counterparty: "供应商甲",
            ownerUserId: "u-contract",
            source: "system",
            voidedAt: null,
            createdAt: t1,
            updatedAt: t2
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v1",
            contractId: "c1",
            versionNo: 1,
            amountCents: 100_00n,
            amountLimitType: "capped",
            numericProtocolVersion: 1,
            amountYuan: null,
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            companyEntityNameSnapshot: "我方公司",
            affiliateNameSnapshot: null,
            draftData: null,
            effectiveAt: t2,
            createdAt: t1,
            documentContentRevision: 1
          }
        ])
      },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ext-1",
            ledgerId: "led-1",
            projectId: "p1",
            entryKind: "original",
            effectDirection: "increase",
            externalContractReference: "EXT-002",
            affiliateNameSnapshot: "施工企业甲",
            counterpartyName: "供应商乙",
            amountCents: 200_00n,
            signedAt: t1,
            createdAt: t2,
            recordedByUserId: "u-recorder",
            sourceMode: "post_sign_record",
            approvalApplicationId: null,
            documentVersion: 1,
            status: "confirmed"
          }
        ])
      },
      projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectOwnerContract: { findMany: jest.fn().mockResolvedValue([]) },
      contractEconomicReview: { findMany: jest.fn().mockResolvedValue([]) },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      upwardContractAmountRevision: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-contract", name: "张合同" },
          { id: "u-recorder", name: "李补录" }
        ])
      }
    };
    const prisma = {
      $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
    };
    const visibility = {
      visibleProjectIdsInTransaction: jest.fn().mockResolvedValue(["p1"]),
      effectiveRoleKeysByProjectInTransaction: jest
        .fn()
        .mockResolvedValue(new Map([["p1", ["contract_director"]]]))
    };

    const service = new ContractRelationshipLedgerService(prisma as never, visibility as never);
    const defaultResult = await service.list("actor", { section: "contracts", asOf: "2026-06-30" });
    expect(defaultResult.rows.map((row) => ({
      id: row.id,
      initiatorName: row.initiatorName,
      createdAt: row.createdAt
    }))).toEqual([
      { id: "ext-1", initiatorName: "李补录", createdAt: t2.toISOString() },
      { id: "v1", initiatorName: "张合同", createdAt: t1.toISOString() }
    ]);

    const ascResult = await service.list("actor", {
      section: "contracts",
      asOf: "2026-06-30",
      sort: "createdAt:asc"
    });
    expect(ascResult.rows.map((row) => row.id)).toEqual(["v1", "ext-1"]);
  });

  it("2. ContractReadService.lifecycleLedger returns createdAt, defaults to createdAt DESC, and supports createdAt:asc", async () => {
    const oldCreated = new Date("2026-05-01T00:00:00.000Z");
    const newCreated = new Date("2026-05-10T00:00:00.000Z");
    const prisma = {
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-old",
            projectId: "p1",
            code: "HT-OLD",
            temporaryCode: null,
            name: "老合同新更新",
            counterparty: "乙方A",
            ownerUserId: "u1",
            source: "system",
            voidedAt: null,
            createdAt: oldCreated,
            updatedAt: new Date("2026-05-20T00:00:00.000Z")
          },
          {
            id: "c-new",
            projectId: "p1",
            code: "HT-NEW",
            temporaryCode: null,
            name: "新合同旧更新",
            counterparty: "乙方B",
            ownerUserId: "u1",
            source: "system",
            voidedAt: null,
            createdAt: newCreated,
            updatedAt: new Date("2026-05-11T00:00:00.000Z")
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-old",
            contractId: "c-old",
            versionNo: 1,
            changeType: "original",
            status: "effective",
            amountCents: 100_00n,
            numericProtocolVersion: 1,
            amountYuan: null,
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方公司",
            draftRevision: 1,
            firstSubmittedAt: oldCreated,
            effectiveAt: oldCreated,
            createdAt: oldCreated,
            updatedAt: new Date("2026-05-20T00:00:00.000Z")
          },
          {
            id: "v-new",
            contractId: "c-new",
            versionNo: 1,
            changeType: "original",
            status: "effective",
            amountCents: 200_00n,
            numericProtocolVersion: 1,
            amountYuan: null,
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方公司",
            draftRevision: 1,
            firstSubmittedAt: newCreated,
            effectiveAt: newCreated,
            createdAt: newCreated,
            updatedAt: new Date("2026-05-11T00:00:00.000Z")
          }
        ])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u1", name: "经办人" }]) }
    };
    const visibility = {
      effectiveRoleKeysByProject: jest
        .fn()
        .mockResolvedValue(new Map([["p1", ["contract_director"]]]))
    };
    const service = new ContractReadService(prisma as never, visibility as never);

    const defaultPage = await service.lifecycleLedger("formal_ledger", 1, 20, ["p1"], "actor");
    expect(defaultPage.rows.map((row) => ({
      contractNo: row.contractNo,
      createdAt: row.createdAt
    }))).toEqual([
      { contractNo: "HT-NEW", createdAt: newCreated.toISOString() },
      { contractNo: "HT-OLD", createdAt: oldCreated.toISOString() }
    ]);

    const ascPage = await service.lifecycleLedger("formal_ledger", 1, 20, ["p1"], "actor", undefined, {
      query: normalizeLedgerExportQuery({ sort: "createdAt:asc" })
    });
    expect(ascPage.rows.map((row) => row.contractNo)).toEqual(["HT-OLD", "HT-NEW"]);
  });

  it("3. SettlementReadService.workbenchLedger returns createdAt and supports createdAt/updatedAt/settlementAmount/code sorting", async () => {
    const t1 = new Date("2026-07-01T00:00:00.000Z");
    const t2 = new Date("2026-07-10T00:00:00.000Z");
    const prisma = {
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "s1",
            code: "JS-B",
            contractId: "c1",
            contractVersionId: "cv1",
            projectId: "p1",
            periodLabel: "2026-06",
            status: "effective",
            amountCents: 300_00n,
            paymentTermsVersionId: "pt1",
            preparedByUserId: "u1",
            createdAt: t1,
            updatedAt: new Date("2026-07-20T00:00:00.000Z")
          },
          {
            id: "s2",
            code: "JS-A",
            contractId: "c1",
            contractVersionId: "cv1",
            projectId: "p1",
            periodLabel: "2026-07",
            status: "effective",
            amountCents: 100_00n,
            paymentTermsVersionId: "pt1",
            preparedByUserId: "u1",
            createdAt: t2,
            updatedAt: new Date("2026-07-11T00:00:00.000Z")
          }
        ])
      },
      settlementDraft: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c1", code: "HT-1", temporaryCode: null, name: "合同甲", counterparty: "乙公司" }
        ])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([{ id: "pt1", versionNo: 1 }]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u1", name: "经办甲" }]) },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv1",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            companyEntityVersionId: "cov-1",
            affiliateAssignmentId: null,
            affiliateBusinessPartyVersionId: null,
            draftData: null
          }
        ])
      }
    };
    const visibility = {
      effectiveRoleKeysByProject: jest
        .fn()
        .mockResolvedValue(new Map([["p1", ["contract_director"]]]))
    };
    const service = new SettlementReadService(prisma as never, visibility as never);

    const defaultPage = await service.workbenchLedger("all", 1, 20, ["p1"], "actor");
    expect(defaultPage.rows.map((row) => ({
      settlementNo: row.settlementNo,
      createdAt: row.createdAt
    }))).toEqual([
      { settlementNo: "JS-A", createdAt: t2.toISOString() },
      { settlementNo: "JS-B", createdAt: t1.toISOString() }
    ]);

    const byCreatedAsc = await service.workbenchLedger("all", 1, 20, ["p1"], "actor", {
      sort: "createdAt:asc"
    });
    expect(byCreatedAsc.rows.map((row) => row.settlementNo)).toEqual(["JS-B", "JS-A"]);

    const byAmountDesc = await service.workbenchLedger("all", 1, 20, ["p1"], "actor", {
      sort: "settlementAmount:desc"
    });
    expect(byAmountDesc.rows.map((row) => row.settlementNo)).toEqual(["JS-B", "JS-A"]);

    const byCodeAsc = await service.workbenchLedger("all", 1, 20, ["p1"], "actor", {
      sort: "code:asc"
    });
    expect(byCodeAsc.rows.map((row) => row.settlementNo)).toEqual(["JS-A", "JS-B"]);

    const byUpdatedDesc = await service.workbenchLedger("all", 1, 20, ["p1"], "actor", {
      sort: "updatedAt:desc"
    });
    expect(byUpdatedDesc.rows.map((row) => row.settlementNo)).toEqual(["JS-B", "JS-A"]);
  });

  it("4a. PaymentReadService.listLedger returns createdAt, defaults to createdAt DESC, and supports createdAt & requestedAmount sorting", async () => {
    const t1 = new Date("2026-08-01T00:00:00.000Z");
    const t2 = new Date("2026-08-05T00:00:00.000Z");
    const prisma = {
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-1",
            code: "FK-001",
            projectId: "p1",
            contractId: "c1",
            contractVersionId: "cv1",
            settlementId: null,
            sourceType: "contract_due",
            paymentSubjectType: "our_company",
            paymentMatter: "进度款一",
            status: "approved_pending_payment",
            requestedAmountCents: 500_00n,
            approvedAmountCents: 500_00n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null,
            createdAt: t1,
            updatedAt: new Date("2026-08-10T00:00:00.000Z")
          },
          {
            id: "pay-2",
            code: "FK-002",
            projectId: "p1",
            contractId: "c1",
            contractVersionId: "cv1",
            settlementId: null,
            sourceType: "contract_due",
            paymentSubjectType: "our_company",
            paymentMatter: "进度款二",
            status: "approved_pending_payment",
            requestedAmountCents: 100_00n,
            approvedAmountCents: 100_00n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null,
            createdAt: t2,
            updatedAt: new Date("2026-08-06T00:00:00.000Z")
          }
        ])
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c1", code: "HT-1", name: "施工合同", companyEntityName: "我方公司", counterparty: "分包甲", voidedAt: null }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv1",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            companyEntityVersionId: "cov-1",
            companyEntityNameSnapshot: "我方公司",
            affiliateAssignmentId: null,
            affiliateBusinessPartyVersionId: null,
            affiliateNameSnapshot: null,
            draftData: null
          }
        ])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_staff"]),
      effectiveRoleKeysByProject: jest.fn().mockResolvedValue(new Map([["p1", ["finance_staff"]]]))
    };
    const service = new PaymentReadService(prisma as never, visibility as never);

    const defaultPage = await service.listLedger(
      { view: "formal_ledger", page: 1, pageSize: 20 },
      ["p1"],
      "finance-1"
    );
    expect(defaultPage.rows.map((row) => ({
      paymentNo: row.paymentNo,
      createdAt: row.createdAt
    }))).toEqual([
      { paymentNo: "FK-002", createdAt: t2.toISOString() },
      { paymentNo: "FK-001", createdAt: t1.toISOString() }
    ]);

    const ascPage = await service.listLedger(
      { view: "formal_ledger", page: 1, pageSize: 20, sort: "createdAt:asc" },
      ["p1"],
      "finance-1"
    );
    expect(ascPage.rows.map((row) => row.paymentNo)).toEqual(["FK-001", "FK-002"]);

    const byAmountDesc = await service.listLedger(
      { view: "formal_ledger", page: 1, pageSize: 20, sort: "requestedAmount:desc" },
      ["p1"],
      "finance-1"
    );
    expect(byAmountDesc.rows.map((row) => row.paymentNo)).toEqual(["FK-001", "FK-002"]);
  });

  it("4b. RegisteredPaymentExecutionService enriches workItems and recordedItems with projectName, payeeName, paymentMatter, and paymentRequestId", async () => {
    const createdAt = new Date("2026-08-02T09:00:00.000Z");
    const paidAt = new Date("2026-08-03T00:00:00.000Z");
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "cashier-1", isActive: true, name: "出纳甲" })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1", projectId: null }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_staff" }])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-1",
            code: "FK-2026-001",
            projectId: "p1",
            contractId: "c1",
            contractVersionId: "cv1",
            sourceType: "contract_due",
            paymentSubjectType: "our_company",
            paymentMatter: "主体钢筋款",
            amountCalculationExplanation: null,
            requestedAmountCents: 100_00n,
            approvedAmountCents: 100_00n,
            paidAmountCents: 0n,
            status: "approved_pending_payment",
            remainingWithdrawnCents: null,
            createdAt,
            updatedAt: createdAt
          }
        ]),
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-1",
          code: "FK-2026-001",
          projectId: "p1",
          contractId: "c1",
          contractVersionId: "cv1",
          sourceType: "contract_due",
          paymentSubjectType: "our_company",
          paymentMatter: "主体钢筋款",
          amountCalculationExplanation: null,
          requestedAmountCents: 100_00n,
          approvedAmountCents: 100_00n,
          paidAmountCents: 50_00n,
          status: "partially_paid",
          remainingWithdrawnCents: null,
          createdAt,
          updatedAt: createdAt
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv1",
          contractId: "c1",
          signingSubjectType: "our_company",
          companyEntityIdSnapshot: "co-1",
          companyEntityNameSnapshot: "我方公司",
          companyEntityCreditCodeSnapshot: "915301000000000001"
        })
      },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exec-1",
            paymentRequestId: "pr-1",
            amountCents: 50_00n,
            paidAt,
            createdAt,
            executedByUserId: "cashier-1",
            voucherFileId: "file-v1",
            idempotencyKey: "idem-1"
          }
        ])
      },
      registeredPaymentFunding: {
        findMany: jest.fn().mockResolvedValue([
          {
            executionId: "exec-1",
            actualPayerKind: "company",
            actualPayerSnapshot: { name: "我方公司" }
          }
        ])
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "app-1",
            businessType: "payment_request",
            businessId: "pr-1",
            flowType: "payment.approve",
            status: "approved",
            applicantUserId: "u-apply",
            createdAt
          }
        ])
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ name: "示范大厦项目" })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ counterparty: "钢筋供应商有限公司" })
      },
      paymentExecutionVoucher: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecutionWagePayableBinding: { findFirst: jest.fn().mockResolvedValue(null) },
      historicalWageSummaryPaymentExecutionLink: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
    };

    const service = new RegisteredPaymentExecutionService(prisma as never);
    const work = await service.workItems("cashier-1");
    expect(work.items[0]).toMatchObject({
      paymentId: "pr-1",
      paymentRequestId: "pr-1",
      projectName: "示范大厦项目",
      payeeName: "钢筋供应商有限公司",
      paymentMatter: "主体钢筋款",
      createdAt: createdAt.toISOString()
    });

    const recorded = await service.recordedItems("cashier-1");
    expect(recorded.items[0]).toMatchObject({
      executionId: "exec-1",
      paymentId: "pr-1",
      paymentRequestId: "pr-1",
      projectName: "示范大厦项目",
      payeeName: "钢筋供应商有限公司",
      paymentMatter: "主体钢筋款",
      createdAt: createdAt.toISOString()
    });
  });

  it("5. ExpenseClaimService.listLedger returns createdAt/submittedAt, defaults to createdAt DESC, and supports createdAt:asc", async () => {
    const t1 = new Date("2026-09-01T00:00:00.000Z");
    const t2 = new Date("2026-09-05T00:00:00.000Z");
    const prisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ec-1",
            code: "BX-001",
            claimType: "reimbursement",
            incidentalExpenseCategory: null,
            loanFundingChannel: null,
            status: "approval_pending",
            projectId: "p1",
            companyEntityNameSnapshot: "我方公司",
            paymentSubject: "company",
            paymentSubjectNameSnapshot: "我方公司",
            applicantUserId: "u1",
            applicantNameSnapshot: "报销人甲",
            handledByNameSnapshot: "经办人甲",
            reason: "差旅费",
            payeeNameSnapshot: "报销人甲",
            payeeAccountNameSnapshot: null,
            requestedAmountCents: 500_00n,
            requestedAmountYuan: null,
            loanOffsetAmountCents: 0n,
            companyPayableAmountCents: 500_00n,
            fundedAmountCents: 0n,
            createdAt: t1,
            submittedAt: t1,
            updatedAt: new Date("2026-09-10T00:00:00.000Z")
          },
          {
            id: "ec-2",
            code: "BX-002",
            claimType: "reimbursement",
            incidentalExpenseCategory: null,
            loanFundingChannel: null,
            status: "approval_pending",
            projectId: "p1",
            companyEntityNameSnapshot: "我方公司",
            paymentSubject: "company",
            paymentSubjectNameSnapshot: "我方公司",
            applicantUserId: "u1",
            applicantNameSnapshot: "报销人乙",
            handledByNameSnapshot: "经办人乙",
            reason: "办公用品",
            payeeNameSnapshot: "报销人乙",
            payeeAccountNameSnapshot: null,
            requestedAmountCents: 200_00n,
            requestedAmountYuan: null,
            loanOffsetAmountCents: 0n,
            companyPayableAmountCents: 200_00n,
            fundedAmountCents: 0n,
            createdAt: t2,
            submittedAt: t2,
            updatedAt: new Date("2026-09-06T00:00:00.000Z")
          }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", code: "PRJ-1", name: "项目一" }]) },
      expenseClaimLine: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["p1"])
    };
    const service = new ExpenseClaimService(
      prisma as never,
      undefined as never,
      undefined as never,
      visibility as never
    );

    const defaultPage = await service.listLedger("fin-1", {});
    expect(defaultPage.rows.map((row) => ({
      code: row.code,
      createdAt: row.createdAt,
      submittedAt: row.submittedAt
    }))).toEqual([
      { code: "BX-002", createdAt: t2.toISOString(), submittedAt: t2.toISOString() },
      { code: "BX-001", createdAt: t1.toISOString(), submittedAt: t1.toISOString() }
    ]);

    const ascPage = await service.listLedger("fin-1", { sort: "createdAt:asc" });
    expect(ascPage.rows.map((row) => row.code)).toEqual(["BX-001", "BX-002"]);

    const byAmountAsc = await service.listLedger("fin-1", { sort: "requestedAmount:asc" });
    expect(byAmountAsc.rows.map((row) => row.code)).toEqual(["BX-002", "BX-001"]);
  });

  it("6. SpotProcurementReadService.listPayments returns procurementSummary & createdAt and supports sort", async () => {
    const t1 = new Date("2026-09-01T00:00:00.000Z");
    const t2 = new Date("2026-09-05T00:00:00.000Z");
    const prisma = {
      spotProcurementPayment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "sp-pay-1",
            projectId: "p1",
            procurementId: "sp-1",
            procurementVersionId: "spv-1",
            code: "LXFK-001",
            status: "approved_pending_payment",
            approvalAmountCents: 300_00n,
            companyPaymentAmountCents: 300_00n,
            canceledCompanyPaymentAmountCents: 0n,
            paidAmountCents: 0n,
            paymentType: "company_direct",
            payerCompanyNameSnapshot: "我方公司",
            merchantNameSnapshot: "五金店甲",
            payeeNameSnapshot: "五金店甲",
            payeeAccountNameSnapshot: "五金店甲",
            payeeBankAccountSnapshot: "622200001234",
            paymentNote: null,
            handlerUserId: "u1",
            createdAt: t1,
            updatedAt: new Date("2026-09-10T00:00:00.000Z")
          },
          {
            id: "sp-pay-2",
            projectId: "p1",
            procurementId: "sp-2",
            procurementVersionId: "spv-2",
            code: "LXFK-002",
            status: "approved_pending_payment",
            approvalAmountCents: 100_00n,
            companyPaymentAmountCents: 100_00n,
            canceledCompanyPaymentAmountCents: 0n,
            paidAmountCents: 0n,
            paymentType: "company_direct",
            payerCompanyNameSnapshot: "我方公司",
            merchantNameSnapshot: "建材店乙",
            payeeNameSnapshot: "建材店乙",
            payeeAccountNameSnapshot: "建材店乙",
            payeeBankAccountSnapshot: "622200005678",
            paymentNote: "加急辅材款",
            handlerUserId: "u1",
            createdAt: t2,
            updatedAt: new Date("2026-09-06T00:00:00.000Z")
          }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", code: "P1", name: "项目一" }]) },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "sp-1", projectId: "p1", code: "LXCG-001", status: "approved_in_progress", handlerUserId: "u1" },
          { id: "sp-2", projectId: "p1", code: "LXCG-002", status: "approved_in_progress", handlerUserId: "u1" }
        ])
      },
      spotProcurementVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spv-1", procurementId: "sp-1", totalAmountCents: null, reason: "现场应急施工", note: null },
          { id: "spv-2", procurementId: "sp-2", totalAmountCents: null, reason: "", note: null }
        ])
      },
      spotProcurementLine: {
        findMany: jest.fn().mockResolvedValue([
          { id: "l1", versionId: "spv-1", materialName: "膨胀螺栓", specification: "M12", sortOrder: 1 }
        ])
      },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: "u1", name: "物资员" }]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "fin-1", projectId: null, positionId: "pos-1" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentLine: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentMethodOption: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementReceipt: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementRefund: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementDiscrepancy: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = { visibleProjectIds: jest.fn().mockResolvedValue(["p1"]) };
    const access = {
      accessiblePaymentIds: jest.fn().mockResolvedValue(new Set(["sp-pay-1", "sp-pay-2"]))
    };
    const service = new SpotProcurementReadService(
      prisma as never,
      visibility as never,
      access as never,
      {} as never
    );

    const allDefault = await service.listPayments("fin-1", { view: "all" });
    expect(allDefault.items.map((item) => ({
      id: item.id,
      createdAt: item.createdAt,
      procurementSummary: item.procurementSummary
    }))).toEqual([
      { id: "sp-pay-2", createdAt: t2.toISOString(), procurementSummary: "加急辅材款" },
      { id: "sp-pay-1", createdAt: t1.toISOString(), procurementSummary: "膨胀螺栓（M12） · 现场应急施工" }
    ]);

    const byCreatedAsc = await service.listPayments("fin-1", { view: "all", sort: "createdAt:asc" });
    expect(byCreatedAsc.items.map((item) => item.id)).toEqual(["sp-pay-1", "sp-pay-2"]);

    const byAmountDesc = await service.listPayments("fin-1", { view: "all", sort: "requestedAmount:desc" });
    expect(byAmountDesc.items.map((item) => item.id)).toEqual(["sp-pay-1", "sp-pay-2"]);
  });

  it("7. GeneralProcurementService.list defaults to createdAt DESC when sort is omitted", async () => {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1", projectId: null }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "comprehensive_director" }]) },
      generalProcurement: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0)
      }
    };
    const service = new GeneralProcurementService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );

    await service.list("u1", { page: 1, pageSize: 20 } as never);
    expect(prisma.generalProcurement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      })
    );

    await service.list("u1", { page: 1, pageSize: 20, sort: "updatedAt:asc" } as never);
    expect(prisma.generalProcurement.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        orderBy: [{ updatedAt: "asc" }, { id: "desc" }]
      })
    );
  });

  it("8a. TemporaryContractAdvanceService.list defaults to createdAt DESC and supports sort", async () => {
    const prisma = {
      temporaryContractAdvance: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["p1"]),
      effectiveRoleKeysByProject: jest
        .fn()
        .mockResolvedValue(new Map([["p1", ["finance_director"]]]))
    };
    const service = new TemporaryContractAdvanceService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      visibility as never,
      {} as never,
      {} as never
    );

    await service.list("fin-1", {});
    expect(prisma.temporaryContractAdvance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      })
    );

    await service.list("fin-1", { sort: "requestedAmount:asc" });
    expect(prisma.temporaryContractAdvance.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        orderBy: [{ requestedAmountCents: "asc" }, { id: "desc" }]
      })
    );
  });

  it("8b. NecessaryExpenseReserveService.getWorkbench resolves preparedByName, projectName, custodianCompanyName, reasonSummary, createdAt and supports sort", async () => {
    const t1 = new Date("2026-10-01T00:00:00.000Z");
    const t2 = new Date("2026-10-05T00:00:00.000Z");
    const tx = {
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1", projectId: null }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_director" }]) },
      projectNecessaryExpenseReserve: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "res-1",
            projectId: "p1",
            businessCode: "BYZB-001",
            reasonKind: "mandatory_closeout",
            title: "竣工资料整理预留",
            affiliateNameSnapshot: "施工企业甲",
            fundHolderKind: "participating_company",
            fundHolderId: "co-1",
            basisKind: "written_evidence",
            basisBusinessIdOrEvidenceSha256: "a".repeat(64),
            basisSummary: "按竣工验收清单预留",
            createdAt: t1,
            updatedAt: t2,
            entries: [
              {
                id: "ent-1",
                reserveId: "res-1",
                sequenceNo: 1,
                draftRevision: 1,
                entryKind: "establish",
                adjustsEntryId: null,
                amountCents: 300_00n,
                occurredAt: t1,
                reason: "首次建立收尾预留",
                evidenceLevel: "B",
                evidenceFileId: "f1",
                evidenceSha256: "a".repeat(64),
                status: "confirmed",
                fingerprint: "b".repeat(64),
                preparedByUserId: "user-uuid-1",
                submittedByUserId: "user-uuid-1",
                attestedByUserId: "pm-1",
                confirmedByUserId: "fin-1",
                confirmedAt: t1,
                returnReason: null,
                submittedAt: t1,
                attestedAt: t1,
                returnedAt: null,
                createdAt: t1,
                updatedAt: t2,
                replacements: []
              },
              {
                id: "ent-2",
                reserveId: "res-1",
                sequenceNo: 2,
                draftRevision: 1,
                entryKind: "increase",
                adjustsEntryId: null,
                amountCents: 100_00n,
                occurredAt: t2,
                reason: "增补消防检测费",
                evidenceLevel: "B",
                evidenceFileId: "f2",
                evidenceSha256: "c".repeat(64),
                status: "confirmed",
                fingerprint: "d".repeat(64),
                preparedByUserId: "user-uuid-2",
                submittedByUserId: "user-uuid-2",
                attestedByUserId: "pm-1",
                confirmedByUserId: "fin-1",
                confirmedAt: t2,
                returnReason: null,
                submittedAt: t2,
                attestedAt: t2,
                returnedAt: null,
                createdAt: t2,
                updatedAt: t2,
                replacements: []
              }
            ]
          }
        ])
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "体育中心项目" }) },
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([
          { id: "user-uuid-1", name: "王会计" },
          { id: "user-uuid-2", name: "赵出纳" }
        ])
      },
      companyEntity: {
        findMany: jest.fn().mockResolvedValue([{ id: "co-1", name: "云南建工参与公司" }])
      }
    };
    const prisma = {
      $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
    };

    const service = new NecessaryExpenseReserveService(prisma as never, {} as never, {} as never);
    const defaultWb = await service.getWorkbench({ projectId: "p1" }, { userId: "fin-1" });
    expect(defaultWb.projectName).toBe("体育中心项目");
    expect(defaultWb.reserves[0]).toMatchObject({
      projectName: "体育中心项目",
      custodianCompanyName: "云南建工参与公司",
      reasonSummary: "按竣工验收清单预留",
      createdAt: t1.toISOString()
    });
    expect(defaultWb.reserves[0]?.entries.map((entry) => ({
      id: entry.id,
      preparedByName: entry.preparedByName,
      projectName: entry.projectName,
      custodianCompanyName: entry.custodianCompanyName,
      reasonSummary: entry.reasonSummary,
      createdAt: entry.createdAt
    }))).toEqual([
      {
        id: "ent-2",
        preparedByName: "赵出纳",
        projectName: "体育中心项目",
        custodianCompanyName: "云南建工参与公司",
        reasonSummary: "增补消防检测费",
        createdAt: t2.toISOString()
      },
      {
        id: "ent-1",
        preparedByName: "王会计",
        projectName: "体育中心项目",
        custodianCompanyName: "云南建工参与公司",
        reasonSummary: "首次建立收尾预留",
        createdAt: t1.toISOString()
      }
    ]);

    const byCreatedAsc = await service.getWorkbench(
      { projectId: "p1", sort: "createdAt:asc" },
      { userId: "fin-1" }
    );
    expect(byCreatedAsc.reserves[0]?.entries.map((entry) => entry.id)).toEqual(["ent-1", "ent-2"]);

    const byAmountDesc = await service.getWorkbench(
      { projectId: "p1", sort: "amountCents:desc" },
      { userId: "fin-1" }
    );
    expect(byAmountDesc.reserves[0]?.entries.map((entry) => entry.id)).toEqual(["ent-1", "ent-2"]);
  });

  it("9. Export columns include createdAtIso (expense/payment) and initiatorName/createdAt (contract)", async () => {
    const t1 = new Date("2026-09-01T00:00:00.000Z");

    // 9a. ExpenseClaimService listLedger columns + exportLedger with createdAt & createdAtIso
    const expenseAudit = { record: jest.fn().mockResolvedValue(undefined) };
    const expensePrisma = {
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, name: "财务总监", phone: "13800138000" }) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ec-exp-1",
            code: "BX-EXP-1",
            claimType: "reimbursement",
            incidentalExpenseCategory: null,
            loanFundingChannel: null,
            status: "approval_pending",
            projectId: "p1",
            companyEntityNameSnapshot: "我方公司",
            paymentSubject: "company",
            paymentSubjectNameSnapshot: "我方公司",
            applicantUserId: "u1",
            applicantNameSnapshot: "报销人",
            handledByNameSnapshot: "经办人",
            reason: "差旅",
            payeeNameSnapshot: "报销人",
            payeeAccountNameSnapshot: null,
            requestedAmountCents: 100_00n,
            requestedAmountYuan: null,
            loanOffsetAmountCents: 0n,
            companyPayableAmountCents: 100_00n,
            fundedAmountCents: 0n,
            createdAt: t1,
            submittedAt: t1,
            updatedAt: t1
          }
        ])
      },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", code: "P1", name: "项目一" }]) },
      expenseClaimLine: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const expenseService = new ExpenseClaimService(
      expensePrisma as never,
      undefined as never,
      expenseAudit as never,
      undefined as never,
      { visibleProjectIds: jest.fn().mockResolvedValue(["p1"]) } as never
    );
    const expenseLedger = await expenseService.listLedger("fin-1", {});
    expect(expenseLedger.columns).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "createdAtIso", header: "提交时间" })])
    );
    await expenseService.exportLedger("fin-1", { columns: "code,createdAt" });
    expect(expenseAudit.record).toHaveBeenCalledWith(
      expensePrisma,
      expect.objectContaining({
        metadata: expect.objectContaining({
          exportedColumns: expect.arrayContaining(["createdAtIso"])
        })
      })
    );

    // 9b. PaymentReadService listLedger columns + exportLedger with createdAt & createdAtIso
    const paymentAudit = { record: jest.fn().mockResolvedValue(undefined) };
    const paymentPrisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, name: "财务总监", phone: "13800138000" }) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pay-exp-1",
            code: "FK-EXP-1",
            projectId: "p1",
            contractId: "c1",
            contractVersionId: "cv1",
            settlementId: null,
            sourceType: "contract_due",
            paymentSubjectType: "our_company",
            paymentMatter: "进度款",
            status: "approved_pending_payment",
            requestedAmountCents: 100_00n,
            approvedAmountCents: 100_00n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null,
            createdAt: t1,
            updatedAt: t1
          }
        ])
      },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c1", code: "HT-1", name: "施工合同", companyEntityName: "我方公司", counterparty: "分包甲", voidedAt: null }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "cv1",
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "co-1",
            companyEntityVersionId: "cov-1",
            companyEntityNameSnapshot: "我方公司",
            affiliateAssignmentId: null,
            affiliateBusinessPartyVersionId: null,
            affiliateNameSnapshot: null,
            draftData: null
          }
        ])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const paymentService = new PaymentReadService(
      paymentPrisma as never,
      {
        effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"]),
        effectiveRoleKeysByProject: jest.fn().mockResolvedValue(new Map([["p1", ["finance_director"]]]))
      } as never,
      undefined,
      paymentAudit as never
    );
    const paymentLedger = await paymentService.listLedger(
      { view: "formal_ledger", page: 1, pageSize: 20 },
      ["p1"],
      "fin-1"
    );
    expect(paymentLedger.columns).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "createdAtIso", header: "提交时间" })])
    );
    await paymentService.exportLedger(["p1"], "fin-1", { columns: "paymentNo,createdAt" });
    expect(paymentAudit.record).toHaveBeenCalledWith(
      paymentPrisma,
      expect.objectContaining({
        metadata: expect.objectContaining({
          exportedColumns: expect.arrayContaining(["createdAtIso"])
        })
      })
    );

    // 9c. ContractReadService exportLedger includes initiatorName & createdAt
    const contractAudit = { record: jest.fn().mockResolvedValue(undefined) };
    const contractPrisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true, name: "合同主管", phone: "13800138000" }),
        findMany: jest.fn().mockResolvedValue([{ id: "u1", name: "经办甲" }])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-exp-1",
            projectId: "p1",
            code: "HT-EXP-1",
            temporaryCode: null,
            name: "测试合同",
            counterparty: "乙方甲",
            ownerUserId: "u1",
            source: "system",
            voidedAt: null,
            createdAt: t1,
            updatedAt: t1
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-exp-1",
            contractId: "c-exp-1",
            versionNo: 1,
            changeType: "original",
            status: "effective",
            amountCents: 100_00n,
            numericProtocolVersion: 1,
            amountYuan: null,
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "我方公司",
            draftRevision: 1,
            firstSubmittedAt: t1,
            effectiveAt: t1,
            createdAt: t1,
            updatedAt: t1
          }
        ])
      },
      paymentTermsVersion: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p1", name: "项目一" }]) }
    };
    const contractService = new ContractReadService(
      contractPrisma as never,
      {
        effectiveRoleKeysByProject: jest.fn().mockResolvedValue(new Map([["p1", ["contract_director"]]]))
      } as never,
      contractAudit as never
    );
    await contractService.exportLedger(["p1"], "actor", {
      scope: "formal_ledger",
      columns: "contractNo,initiatorName,createdAt"
    });
    expect(contractAudit.record).toHaveBeenCalledWith(
      contractPrisma,
      expect.objectContaining({
        metadata: expect.objectContaining({
          exportedColumns: expect.arrayContaining(["initiatorName", "createdAt"])
        })
      })
    );
  });
});
