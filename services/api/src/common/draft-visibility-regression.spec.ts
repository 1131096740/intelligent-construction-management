import { ForbiddenException, NotFoundException } from "@nestjs/common";
import {
  projectContractDraftLifecycleViews,
  type ContractDraftLifecycleClassification
} from "../contract/contract-draft-lifecycle";
import { ContractReadService } from "../contract/contract-read.service";
import { ContractWorkbenchService } from "../contract-workbench/contract-workbench.service";
import { ContractSignedChangeService } from "../contract/contract-signed-change.service";
import { PaymentReadService } from "../payment/payment-read.service";
import { PaymentPlanService } from "../payment-plan/payment-plan.service";
import { ExternalContractApplicationService } from "../external-contract-application/external-contract-application.service";
import { OperatingTakeoverService } from "../operating-takeover/operating-takeover.service";
import { HistoryExpenseService } from "../history-expense/history-expense.service";
import { CompanyHistoryExpenseService } from "../history-expense/company-history-expense.service";
import { OutboundLoanRepaymentService } from "../outbound-loan/outbound-loan-repayment.service";
import { LoanBilateralOffsetService } from "../outbound-loan/loan-bilateral-offset.service";
import { OfflinePaidBackfillService } from "../fund-account/offline-paid-backfill.service";
import { BankFeeService } from "../fund-account/bank-fee.service";
import { FundAccountAdvanceService } from "../fund-account/fund-account-advance.service";
import { FundAccountTransferService } from "../fund-account/fund-account-transfer.service";
import { FundMovementService } from "../fund-movement/fund-movement.service";
import { FundExecutionService } from "../fund-execution/fund-execution.service";
import { NecessaryExpenseReserveService } from "../necessary-expense-reserve/necessary-expense-reserve.service";
import { ProjectFundDisputeService } from "../project-fund-dispute/project-fund-dispute.service";
import { ClearingService } from "../clearing/clearing.service";
import { independentPendingWorkItems } from "../me/independent-pending-work-items";
import { SOURCES } from "../approval/independent-approval-progress.sources";

function makeGlobalRoleTx(userId: string, roleKey: string) {
  return {
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: userId, isActive: true })
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue([{ positionId: `pos-${roleKey}`, projectId: null }]),
      findFirst: jest.fn().mockImplementation(async ({ where }) =>
        where?.positionId === `pos-${roleKey}` ? { id: `up-${roleKey}`, positionId: `pos-${roleKey}` } : null
      )
    },
    position: {
      findMany: jest.fn().mockResolvedValue([{ id: `pos-${roleKey}`, key: roleKey }]),
      findUnique: jest.fn().mockImplementation(async ({ where }) =>
        where?.key === roleKey ? { id: `pos-${roleKey}`, key: roleKey } : null
      )
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null)
    }
  };
}

describe("Site-wide draft visibility isolation regressions", () => {
  describe("Ordinary contract drafts (contract_director supervision only, no super_admin)", () => {
    const lifecycleMap = (
      stage: "unsubmitted_draft" | "returned_editable"
    ): Map<string, ContractDraftLifecycleClassification> =>
      new Map([
        [
          "v1",
          {
            lifecycleKind: "approval_draft",
            contractLifecycleStage: stage,
            capabilities: {
              canView: true,
              canEdit: true,
              canSubmit: true,
              canAbandon: true,
              canPhysicallyDelete: stage === "unsubmitted_draft",
              canDownload: true,
              historyRetention: "none"
            },
            expectedAction:
              stage === "unsubmitted_draft"
                ? "delete_pristine_draft"
                : "abandon_application",
            blockers: []
          }
        ]
      ]);

    it.each(["unsubmitted_draft", "returned_editable"] as const)(
      "allows owner and contract_director for %s, blocks super_admin and chairman",
      (stage) => {
        const contract = { ownerUserId: "u-owner", voidedAt: null };
        const versions = [{ id: "v1", status: "draft", changeType: "original" }];
        const viewKey = stage === "unsubmitted_draft" ? "my_drafts" : "returned_for_revision";

        expect(
          projectContractDraftLifecycleViews(contract, versions, lifecycleMap(stage), "u-owner", ["contract_staff"]).matches[viewKey]
        ).toBe(true);
        expect(
          projectContractDraftLifecycleViews(contract, versions, lifecycleMap(stage), "u-director", ["contract_director"]).matches[viewKey]
        ).toBe(true);
        expect(
          projectContractDraftLifecycleViews(contract, versions, lifecycleMap(stage), "u-admin", ["super_admin"]).matches[viewKey]
        ).toBe(false);
        expect(
          projectContractDraftLifecycleViews(contract, versions, lifecycleMap(stage), "u-boss", ["chairman"]).matches[viewKey]
        ).toBe(false);
      }
    );

    it("blocks super_admin from reading another user's draft in ContractWorkbenchService.getDraft while allowing contract_director", async () => {
      const makeService = (globalRoleKey: string) => {
        const prisma = {
          contract: {
            findUnique: jest.fn().mockResolvedValue({
              id: "c1",
              projectId: "p1",
              ownerUserId: "u-owner",
              voidedAt: null
            })
          },
          userPosition: {
            findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1", projectId: null }])
          },
          position: {
            findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: globalRoleKey }])
          },
          contractVersion: {
            findFirst: jest.fn().mockResolvedValue(null)
          }
        };
        return new ContractWorkbenchService(
          prisma as never,
          {} as never,
          {} as never,
          {} as never
        );
      };

      await expect(makeService("super_admin").getDraft("c1", "u-admin")).rejects.toBeInstanceOf(
        ForbiddenException
      );
      // contract_director passes assertCanView and proceeds to look up version (throws NotFound on empty mock)
      await expect(makeService("contract_director").getDraft("c1", "u-director")).rejects.toBeInstanceOf(
        NotFoundException
      );
    });

    it("hides another user's draft signed supplemental change in ContractSignedChangeService.list", async () => {
      const tx = {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "v1",
            contractId: "c1",
            status: "effective",
            versionNo: 1,
            amountCents: 100000n,
            draftData: null
          }),
          findFirst: jest.fn().mockResolvedValue({
            id: "v1",
            contractId: "c1",
            status: "effective",
            versionNo: 1,
            amountCents: 100000n,
            draftData: null
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "c1",
            projectId: "p1",
            ownerUserId: "u-owner",
            voidedAt: null
          })
        },
        project: {
          findUnique: jest.fn().mockResolvedValue({ id: "p1", isActive: true })
        },
        ...makeGlobalRoleTx("u-director", "contract_director"),
        $queryRaw: jest.fn().mockResolvedValue([
          {
            id: "sc-approved",
            baseVersionId: "v1",
            sequenceNo: 1,
            status: "approved",
            summary: "已确认补充",
            paymentAgreementText: null,
            amountDeltaYuan: { toFixed: () => "100.0000" },
            precedingAmountYuan: { toFixed: () => "1000.0000" },
            effectiveAmountYuan: { toFixed: () => "1100.0000" },
            reviewReason: null,
            reviewedAt: new Date("2026-12-01T00:00:00Z"),
            createdAt: new Date("2026-12-01T00:00:00Z"),
            submittedByUserId: "u-staff",
            appendixFileId: "f1"
          },
          {
            id: "sc-other-draft",
            baseVersionId: "v1",
            sequenceNo: 2,
            status: "draft",
            summary: "他人草稿补充",
            paymentAgreementText: null,
            amountDeltaYuan: { toFixed: () => "200.0000" },
            precedingAmountYuan: { toFixed: () => "1100.0000" },
            effectiveAmountYuan: { toFixed: () => "1300.0000" },
            reviewReason: null,
            reviewedAt: null,
            createdAt: new Date("2026-12-02T00:00:00Z"),
            submittedByUserId: "u-staff",
            appendixFileId: "f2"
          }
        ]),
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
        paymentRequest: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const service = new ContractSignedChangeService(prisma as never, {} as never, {} as never);
      const res = await service.list("v1", "u-director");
      expect(res.changes.map((c) => c.id)).toEqual(["sc-approved"]);
    });

    it("blocks super_admin and non-director non-owners from returned_editable and unsubmitted_draft in ContractReadService all view", () => {
      const readService = new ContractReadService({} as never) as unknown as {
        canReadContractVersionDraft: (
          version: { status: string; firstSubmittedAt?: Date | null },
          ownerUserId: string | null,
          actorUserId: string | undefined,
          projectRoleKeys: readonly string[]
        ) => boolean;
        matchesWorkbenchView: (
          view: string,
          version: { id: string; status: string },
          draftLifecycle: ReturnType<typeof lifecycleMap> extends Map<string, infer V> ? V : never,
          ownerUserId: string | null,
          actorUserId: string,
          pendingVersionIds: ReadonlySet<string>,
          projectRoleKeys: readonly string[]
        ) => boolean;
      };

      const returnedVersion = { id: "v1", status: "draft", firstSubmittedAt: new Date("2026-12-01T00:00:00Z") };
      const returnedLifecycle = lifecycleMap("returned_editable").get("v1")!;
      const unsubmittedLifecycle = lifecycleMap("unsubmitted_draft").get("v1")!;

      expect(readService.canReadContractVersionDraft(returnedVersion, "u-owner", "u-owner", ["contract_staff"])).toBe(true);
      expect(readService.canReadContractVersionDraft(returnedVersion, "u-owner", "u-director", ["contract_director"])).toBe(true);
      expect(readService.canReadContractVersionDraft(returnedVersion, "u-owner", "u-admin", ["super_admin"])).toBe(false);
      expect(readService.canReadContractVersionDraft(returnedVersion, "u-owner", "u-boss", ["chairman"])).toBe(false);

      expect(readService.matchesWorkbenchView("all", returnedVersion, returnedLifecycle, "u-owner", "u-owner", new Set(), ["contract_staff"])).toBe(true);
      expect(readService.matchesWorkbenchView("all", returnedVersion, returnedLifecycle, "u-owner", "u-director", new Set(), ["contract_director"])).toBe(true);
      expect(readService.matchesWorkbenchView("all", returnedVersion, returnedLifecycle, "u-owner", "u-admin", new Set(), ["super_admin"])).toBe(false);
      expect(readService.matchesWorkbenchView("all", returnedVersion, returnedLifecycle, "u-owner", "u-boss", new Set(), ["chairman"])).toBe(false);
      expect(readService.matchesWorkbenchView("all", { id: "v1", status: "draft" }, unsubmittedLifecycle, "u-owner", "u-admin", new Set(), ["super_admin"])).toBe(false);
    });
  });

  describe("PaymentRequest, PaymentPlan, ExternalContractApplication draft isolation", () => {
    it("blocks non-applicant (including super_admin) from PaymentReadService.getDetail on draft payment", async () => {
      const prisma = {
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "pay-1",
            code: "PAY-001",
            projectId: "p1",
            status: "draft",
            requestedAmountCents: 1000n,
            paidAmountCents: 0n
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "app-1",
            status: "returned",
            applicantUserId: "u-owner",
            currentNodeIndex: 0,
            createdAt: new Date()
          })
        }
      };
      const service = new PaymentReadService(prisma as never);
      await expect(service.getDetail("pay-1", ["p1"], "u-admin")).rejects.toBeInstanceOf(
        NotFoundException
      );
    });

    it("blocks non-creator from PaymentPlanService.detail on draft plan and scopes list query", async () => {
      const prisma = {
        paymentPlan: {
          count: jest.fn().mockResolvedValue(0),
          findMany: jest.fn().mockResolvedValue([]),
          findUnique: jest.fn().mockResolvedValue({
            id: "pp-1",
            projectId: "p1",
            status: "draft",
            createdByUserId: "u-owner",
            submittedByUserId: null,
            project: { id: "p1", name: "P1", contractingMode: "self_operated" },
            items: []
          })
        }
      };
      const visibility = {
        effectiveRoleKeys: jest.fn().mockResolvedValue(["chairman", "super_admin"])
      };
      const service = new PaymentPlanService(
        prisma as never,
        visibility as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never
      );
      await service.list({}, ["p1"], "u-boss");
      expect(prisma.paymentPlan.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            AND: [
              {
                OR: [
                  { status: { not: "draft" } },
                  { createdByUserId: "u-boss" },
                  { submittedByUserId: "u-boss" }
                ]
              }
            ]
          })
        })
      );
      await expect(service.detail("pp-1", ["p1"], "u-boss")).rejects.toBeInstanceOf(
        ForbiddenException
      );
    });

    it("hides others' draft from ExternalContractApplicationService.list and blocks getDetail", async () => {
      const draftApp = {
        id: "eca-1",
        applicationCode: "ECA-1",
        paperContractNumber: null,
        applicationType: "outside_fact",
        projectId: "p1",
        contractTypeKey: "labor",
        contractName: "他人草稿表外合同",
        affiliateNameSnapshot: "甲",
        counterpartyName: "乙",
        amountNature: "fixed",
        amountCents: 10000n,
        taxRateBps: 900,
        status: "draft",
        applicantUserId: "u-owner",
        approvalInstanceId: null,
        submittedAt: null,
        approvedAt: null,
        sealConfirmedAt: null,
        signedAt: null,
        archiveConfirmedAt: null,
        sealConfirmedByUserId: null,
        archiveUploadedByUserId: null,
        archiveConfirmedByUserId: null,
        materializedAffiliateFactId: null,
        materializedAffiliateCompanyContractId: null,
        files: [],
        createdAt: new Date("2026-12-01T00:00:00Z"),
        updatedAt: new Date("2026-12-01T00:00:00Z")
      };
      const prisma = {
        externalContractApplication: {
          findMany: jest.fn().mockResolvedValue([draftApp]),
          findUnique: jest.fn().mockResolvedValue(draftApp)
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: "pos-chair", projectId: null }])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "pos-chair", key: "chairman" }])
        },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const visibility = {
        visibleProjectIds: jest.fn().mockResolvedValue(["p1"]),
        effectiveRoleKeysByProject: jest.fn().mockResolvedValue(new Map([["p1", ["chairman"]]]))
      };
      const service = new ExternalContractApplicationService(
        prisma as never,
        {} as never,
        {} as never,
        undefined,
        visibility as never
      );
      const list = await service.list("u-boss", {});
      expect(list.items).toHaveLength(0);
      await expect(service.getDetail("eca-1", "u-boss")).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe("Takeover, History Expense, and Outbound Loan draft isolation", () => {
    it("hides others' draft batches in OperatingTakeoverService and HistoryExpenseService", async () => {
      const draftBatch = {
        id: "b-1",
        projectId: "p1",
        batchNo: "OT-1",
        status: "draft",
        revision: 1,
        totalRows: 1,
        readyRows: 1,
        blockedRows: 0,
        warningRows: 0,
        createdByUserId: "u-owner",
        sourceFileId: null,
        sourceFileName: null,
        importFingerprint: "fp",
        sceneKeys: ["history_expense"],
        createdAt: new Date("2026-12-01T00:00:00Z"),
        updatedAt: new Date("2026-12-01T00:00:00Z"),
        activatedAt: null,
        rows: [],
        confirmations: [],
        activation: null,
        attachmentGroups: [],
        issues: []
      };
      const prisma = {
        operatingTakeoverBatch: {
          findMany: jest.fn().mockResolvedValue([draftBatch]),
          findFirst: jest.fn().mockResolvedValue(draftBatch)
        },
        project: {
          findUnique: jest.fn().mockResolvedValue({ id: "p1", isActive: true, name: "P1" })
        }
      };
      const visibility = {
        visibleProjectIds: jest.fn().mockResolvedValue(["p1"]),
        effectiveRoleKeys: jest.fn().mockResolvedValue(["finance_director"])
      };
      const ot = new OperatingTakeoverService(
        prisma as never,
        {} as never,
        visibility as never,
        {} as never,
        {} as never,
        {} as never
      );
      expect(await ot.list("p1", "u-other")).toEqual([]);
      await expect(ot.detail("p1", "b-1", "u-other")).rejects.toBeInstanceOf(ForbiddenException);

      const he = new HistoryExpenseService(
        prisma as never,
        visibility as never,
        {} as never,
        {} as never
      );
      expect(await he.list("p1", "u-other")).toEqual([]);
      await expect(he.detail("p1", "b-1", "u-other")).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("hides lifecycle-overridden draft in CompanyHistoryExpenseService.list and blocks detail", async () => {
      const batch = {
        id: "cb-1",
        companyEntityId: "co-1",
        batchNo: "CHE-1",
        status: "draft",
        importFingerprint: "fp",
        revision: 1,
        confirmedRevision: null,
        confirmedAt: null,
        confirmedByUserId: null,
        activatedAt: null,
        withdrawnAt: new Date("2026-12-02T00:00:00Z"),
        withdrawnByUserId: "u-owner",
        withdrawReason: "改一下",
        abandonedAt: null,
        abandonedByUserId: null,
        abandonReason: null,
        createdByUserId: "u-owner",
        createdAt: new Date("2026-12-01T00:00:00Z"),
        rows: []
      };
      const tx = {
        companyEntity: {
          findUnique: jest.fn().mockResolvedValue({ id: "co-1", isActive: true, name: "C1" }),
          findFirst: jest.fn().mockResolvedValue({
            id: "co-1",
            isActive: true,
            name: "C1",
            currentVersionNo: 1,
            unifiedSocialCreditCode: "91310000MA1FL00000"
          })
        },
        companyHistoryExpenseBatch: {
          findMany: jest.fn().mockResolvedValue([batch]),
          findFirst: jest.fn().mockResolvedValue(batch)
        },
        companyHistoryExpenseFact: { findMany: jest.fn().mockResolvedValue([]) },
        auditLog: {
          findMany: jest.fn().mockResolvedValue([
            {
              businessId: "cb-1",
              action: "company_history_expense.withdraw",
              metadata: { reason: "改一下" },
              createdAt: new Date("2026-12-02T00:00:00Z")
            }
          ])
        }
      };
      const prisma = {
        ...tx,
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const roles = {
        resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_director"]),
        resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_director"])
      };
      const companyAccess = {
        assertCanRead: jest.fn().mockResolvedValue(undefined)
      };
      const service = new CompanyHistoryExpenseService(
        prisma as never,
        roles as never,
        companyAccess as never,
        {} as never
      );
      expect(await service.list("co-1", "u-other")).toEqual([]);
      await expect(service.detail("co-1", "cb-1", "u-other")).rejects.toBeInstanceOf(
        ForbiddenException
      );
    });

    it("blocks non-creator from OutboundLoanRepaymentService and LoanBilateralOffsetService drafts", async () => {
      const tx = {
        ...makeGlobalRoleTx("u-boss", "chairman"),
        outboundLoanRepayment: {
          findUnique: jest.fn().mockResolvedValue({
            id: "rep-1",
            status: "draft",
            createdByUserId: "u-owner"
          })
        },
        loanBilateralOffsetRecord: {
          findUnique: jest.fn().mockResolvedValue({
            id: "off-1",
            status: "draft",
            createdByUserId: "u-owner"
          })
        }
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const roles = {
        resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["chairman"])
      };
      const rep = new OutboundLoanRepaymentService(prisma as never, roles as never, {} as never);
      await expect(rep.detail("u-boss", "rep-1")).rejects.toBeInstanceOf(ForbiddenException);

      const off = new LoanBilateralOffsetService(prisma as never, {} as never, {} as never);
      await expect(off.detail("u-boss", "off-1")).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe("Fund-account, Fund-movement, Fund-execution, Reserve, Dispute, Clearing isolation", () => {
    it("hides others' draft AND returned records in OfflinePaidBackfillService.list and blocks getById", async () => {
      const returnedRow = {
        id: "ob-1",
        code: "OB-1",
        status: "returned",
        businessType: "expense_claim",
        scopeKey: "public_cash",
        accountKind: "public_cash",
        accountNameSnapshot: "公共现金",
        openingTreatment: "post_opening",
        paidOn: "2026-12-01",
        paidAmountCents: 10000n,
        projectId: null,
        projectNameSnapshot: null,
        expenseCategory: "office",
        payeeName: "张三",
        loanBorrowerUserId: null,
        loanBorrowerNameSnapshot: null,
        loanBorrowerPhoneSnapshot: null,
        loanOffsetStatus: null,
        loanOffsetAmountCents: 0n,
        loanRepaidAmountCents: 0n,
        remainingLoanAmountCents: 0n,
        summary: "退回补录",
        reason: "原因",
        offlineDocumentNo: null,
        createdByUserId: "u-owner",
        createdByNameSnapshot: "经办人",
        confirmedByNameSnapshot: null,
        confirmedAt: null,
        reversedAt: null,
        updatedAt: new Date("2026-12-01T00:00:00Z"),
        revision: 1,
        allocations: []
      };
      const tx = {
        ...makeGlobalRoleTx("u-boss", "chairman"),
        offlinePaidBackfillRecord: {
          findMany: jest.fn().mockResolvedValue([returnedRow]),
          findUnique: jest.fn().mockResolvedValue(returnedRow)
        },
        registeredFundAccount: { findUnique: jest.fn().mockResolvedValue(null) }
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const service = new OfflinePaidBackfillService(
        prisma as never,
        {} as never,
        {} as never
      );
      const list = await service.list("u-boss", {});
      expect(list.items).toEqual([]);
      await expect(service.getById("u-boss", "ob-1")).rejects.toBeInstanceOf(ForbiddenException);

      // Once submitted (pending_review), normal read roles can see it again.
      const submittedRow = { ...returnedRow, id: "ob-2", status: "pending_review" };
      tx.offlinePaidBackfillRecord.findMany.mockResolvedValueOnce([returnedRow, submittedRow]);
      const submittedList = await service.list("u-boss", {});
      expect(submittedList.items.map((item) => item.id)).toEqual(["ob-2"]);
    });

    it("excludes others' drafts from BankFeeService.list summary and blocks detail", async () => {
      const draftFee = {
        id: "bf-1",
        status: "draft",
        createdByUserId: "u-owner",
        accountId: "acc-1",
        openingTreatment: "post_opening",
        entryMode: "standalone",
        feeCategory: "transfer_fee",
        companyEntityId: "co-1",
        companyEntity: { name: "C1" },
        amountCents: 500n,
        occurredOn: "2026-12-01"
      };
      const tx = {
        bankFeeRegistration: {
          findMany: jest.fn().mockResolvedValue([draftFee]),
          findUnique: jest.fn().mockResolvedValue(draftFee)
        }
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const roles = {
        resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_director"])
      };
      const service = new BankFeeService(
        prisma as never,
        {} as never,
        {} as never,
        roles as never
      );
      const list = await service.list("u-other", {});
      expect(list.items).toEqual([]);
      await expect(service.detail("u-other", "bf-1")).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("blocks non-creator on FundAccountAdvanceService.detail and hides others' draft in FundAccountTransferService.list", async () => {
      const tx = {
        ...makeGlobalRoleTx("u-other", "finance_director"),
        registeredFundAdvanceReceipt: {
          findUnique: jest.fn().mockResolvedValue({
            id: "adv-1",
            status: "draft",
            createdByUserId: "u-owner",
            accountId: "acc-1"
          })
        },
        registeredFundTransfer: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "tr-1",
              status: "draft",
              createdByUserId: "u-owner",
              sourceAccount: { scopeKey: "public_cash", kind: "public_cash" },
              destinationAccount: { scopeKey: "co-1" },
              amountYuan: { toFixed: () => "100.0000" },
              revision: 1,
              transferredOn: "2026-12-01",
              evidenceReference: "ref",
              lines: [],
              actions: []
            }
          ])
        },
        registeredFundAccount: { findUnique: jest.fn().mockResolvedValue(null) }
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const roles = {
        resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_director"])
      };
      const adv = new FundAccountAdvanceService(prisma as never, roles as never, {} as never);
      await expect(adv.detail("u-other", "adv-1")).rejects.toBeInstanceOf(ForbiddenException);

      const tr = new FundAccountTransferService(prisma as never, {} as never);
      const trList = await tr.list("u-other");
      expect("transfers" in trList ? trList.transfers : []).toEqual([]);
    });

    it("isolates FundMovementService drafts from non-writers/super_admin while allowing finance writers SoD submission", async () => {
      const draftRow = {
        id: "fm-1",
        kind: "same_project_company_transfer",
        status: "draft",
        revision: 1,
        paymentExecutionId: null,
        sourceProjectId: "p1",
        beneficiaryProjectId: "p1",
        sourceCompanyEntityId: "c1",
        beneficiaryCompanyEntityId: "c2",
        paymentAmountCents: 100n,
        projectFundUsedCents: 100n,
        companyAdvanceCents: 0n,
        createdByUserId: "u-owner",
        submittedByUserId: null,
        confirmedByUserId: null,
        lastWithdrawnByUserId: null,
        abandonedByUserId: null,
        createdAt: new Date("2026-12-01T00:00:00Z"),
        submittedAt: null,
        confirmedAt: null,
        lastWithdrawnAt: null,
        withdrawReason: null,
        abandonedAt: null,
        abandonReason: null,
        relationshipEntries: [],
        legs: []
      };
      const prisma = {
        fundMovement: {
          findMany: jest.fn().mockResolvedValue([draftRow]),
          findUnique: jest.fn().mockResolvedValue(draftRow)
        },
        project: { findMany: jest.fn().mockResolvedValue([]) },
        companyEntity: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const roles = {
        resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_accountant"])
      };
      const service = new FundMovementService(prisma as never, roles as never, {} as never, {} as never);
      expect(await service.list("u-accountant")).toEqual([]);
      await expect(service.get("u-accountant", "fm-1")).rejects.toBeInstanceOf(ForbiddenException);

      roles.resolveActiveRoleScopes.mockResolvedValue(["chairman"]);
      expect(await service.list("u-chairman")).toEqual([]);
      await expect(service.get("u-chairman", "fm-1")).rejects.toBeInstanceOf(ForbiddenException);

      // Finance writers (finance_staff / finance_director) see drafts for DB-enforced POL-13C 3-person SoD submission
      roles.resolveActiveRoleScopes.mockResolvedValue(["finance_staff"]);
      const writerList = await service.list("u-other-writer");
      expect(writerList).toHaveLength(1);
      expect(writerList[0]?.canResubmit).toBe(true);
      const writerDetail = await service.get("u-other-writer", "fm-1");
      expect(writerDetail.canResubmit).toBe(true);

      // Creator cannot resubmit own draft under POL-13C 3-person SoD
      const ownList = await service.list("u-owner");
      expect(ownList).toHaveLength(1);
      expect(ownList[0]?.canResubmit).toBe(false);
    });

    it("blocks non-creator from FundExecutionService.getCase on draft case", async () => {
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue({ id: "u-other", isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "p-fd", projectId: null }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "p-fd", key: "finance_director" }]) },
        approvalDelegation: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn().mockResolvedValue([
          {
            internalCaseId: "fec-1",
            caseId: "CASE-1",
            status: "draft",
            auditAction: "create",
            revision: 1,
            reason: "草稿",
            executionKind: "payment",
            direction: "outflow",
            amountCents: 100n,
            currencyCode: "CNY",
            occurredAt: new Date(),
            approvalStatus: null,
            approvalInstanceId: null,
            approvalApplicantUserId: null,
            approvalCurrentNodeIndex: null,
            approvalFrozenNodes: null,
            classificationLineCount: 0,
            createdByUserId: "u-owner",
            submittedByUserId: null,
            returnReason: null,
            createdAt: new Date()
          }
        ])
      };
      const prisma = {
        $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
      };
      const roles = {
        resolveActiveRoleScopesInTransaction: jest.fn().mockResolvedValue(["finance_director"])
      };
      const service = new FundExecutionService(
        prisma as never,
        roles as never,
        {} as never,
        {} as never
      );
      await expect(service.getCase("u-other", "CASE-1")).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("hides others' draft-only containers in Reserve, Dispute, and Clearing", async () => {
      const txReserve = {
        ...makeGlobalRoleTx("u-other", "finance_director"),
        projectNecessaryExpenseReserve: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "r-1",
              projectId: "p1",
              createdByUserId: "u-owner",
              fundHolderKind: "affiliate",
              fundHolderId: "a1",
              entries: [{ id: "e-1", status: "draft", preparedByUserId: "u-owner", replacements: [] }]
            }
          ])
        }
      };
      const prismaReserve = {
        $transaction: jest.fn(async (cb: (client: typeof txReserve) => Promise<unknown>) => cb(txReserve))
      };
      const reserveSvc = new NecessaryExpenseReserveService(
        prismaReserve as never,
        {} as never,
        {} as never
      );
      const reserveRes = await reserveSvc.getWorkbench({ projectId: "p1" }, { userId: "u-other" } as never);
      expect(reserveRes.reserves).toEqual([]);

      const txDispute = {
        ...makeGlobalRoleTx("u-other", "finance_director"),
        projectFundDispute: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "d-1",
              projectId: "p1",
              createdByUserId: "u-owner",
              fundHolderKind: "affiliate",
              fundHolderId: "a1",
              entries: [{ id: "de-1", status: "draft", preparedByUserId: "u-owner", submittedByUserId: null, replacements: [] }]
            }
          ])
        }
      };
      const prismaDispute = {
        $transaction: jest.fn(async (cb: (client: typeof txDispute) => Promise<unknown>) => cb(txDispute))
      };
      const disputeSvc = new ProjectFundDisputeService(
        prismaDispute as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never
      );
      const disputeRes = await disputeSvc.getWorkbench({ projectId: "p1" }, { userId: "u-other" } as never);
      expect(disputeRes.disputes).toEqual([]);

      const prismaClearing = {
        clearingCase: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cc-1",
            projectId: "p1",
            createdByUserId: "u-owner",
            events: [{ id: "ce-1", workflowStatus: "draft", createdByUserId: "u-owner", versions: [] }]
          })
        }
      };
      const rolesClearing = { resolveActiveRoleScopes: jest.fn().mockResolvedValue(["finance_director"]) };
      const clearingSvc = new ClearingService(
        prismaClearing as never,
        rolesClearing as never,
        {} as never,
        {} as never
      );
      await expect(clearingSvc.detail("u-other", "cc-1")).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("keeps draft/withdrawn/abandoned Issue #917 records isolated in pending work items and approval progress readers with empty AuditLog", async () => {
      const t1 = new Date("2026-12-20T08:00:00Z");
      const auditFindMany = jest.fn().mockResolvedValue([]);
      const prisma = {
        publicCashHandover: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "pch-w",
              status: "withdrawn",
              fromCustodianId: "u-owner",
              toCustodianId: "u-other",
              startedByUserId: "u-owner",
              startedRevision: 1,
              deliveredYuan: "100.0000",
              evidenceReference: "HO-1",
              createdAt: t1,
              receipt: null,
              account: { writeRevision: 1, publicCashCustody: { currentCustodianId: "u-owner" } }
            }
          ])
        },
        projectCloseDecisionSubmission: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "pcds-w",
              projectId: "p1",
              decisionKind: "final_profit",
              revision: 1,
              status: "withdrawn",
              submittedByUserId: "u-owner",
              submittedAt: t1,
              profitConfirmation: null,
              distribution: null
            }
          ])
        },
        companyHistoryExpenseBatch: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "cheb-draft",
              batchNo: "CHE-D",
              status: "draft",
              revision: 1,
              confirmedRevision: null,
              activatedAt: null,
              createdByUserId: "u-owner",
              createdAt: t1,
              company: { name: "C1" },
              rows: [{ id: "r1" }]
            },
            {
              id: "cheb-abandoned",
              batchNo: "CHE-A",
              status: "abandoned",
              revision: 1,
              confirmedRevision: null,
              activatedAt: null,
              createdByUserId: "u-owner",
              createdAt: t1,
              company: { name: "C1" },
              rows: [{ id: "r2" }]
            }
          ])
        },
        auditLog: { findMany: auditFindMany },
        user: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const pendingItems = await independentPendingWorkItems({
        prisma: prisma as never,
        userId: "u-other",
        scopes: [{ projectId: "p1", roleKeys: ["chairman", "finance_director"] }],
        globalRoleKeys: ["comprehensive_director", "finance_director", "chairman"],
        projectNameById: new Map([["p1", "P1"]]),
        evaluatedAt: t1,
        mode: "pending"
      });
      expect(pendingItems).toEqual([]);

      const progressDb = {
        companyHistoryExpenseBatch: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cheb-draft",
            status: "draft",
            batchNo: "CHE-D",
            revision: 1,
            confirmedRevision: null,
            activatedAt: null,
            createdByUserId: "u-owner",
            createdAt: t1
          })
        },
        fundMovement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "fm-draft",
            status: "draft",
            sourceProjectId: "p1",
            createdByUserId: "u-owner",
            kind: "cross_project_payment",
            createdAt: t1
          })
        },
        auditLog: { findMany: auditFindMany }
      };
      const histSource = SOURCES.find((s) => s.kind === "company_history_expense_batch")!;
      const fmSource = SOURCES.find((s) => s.kind === "fund_movement")!;
      expect(await histSource.load(progressDb as never, "cheb-draft")).toBeNull();
      expect(await fmSource.load(progressDb as never, "fm-draft")).toBeNull();
      expect(auditFindMany).not.toHaveBeenCalled();
    });
  });
});
