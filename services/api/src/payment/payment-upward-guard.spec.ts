import { BadRequestException, ConflictException } from "@nestjs/common";
import { DEFAULT_UPWARD_CONTRACT_FORBIDDEN_MESSAGE } from "../contract/contract-subject-guard";
import { reviewApproval } from "./payment-request-approval";
import { executePayment, registeredExecutionOptions } from "./payment-request-execution";
import { assertPaymentExecutionReceiptReplay } from "./payment-request-execution-receipt";

const OPTION_A_UPWARD_DRAFT = {
  historicalTakeover: true,
  relationship: "upward",
  simpleTakeover: { entry: "simple_takeover" },
  historicalUpwardAuthority: {
    companyEntityId: "comp-1",
    companyEntityVersionId: "comp-v1",
    companyName: "我方公司",
    affiliate: {
      assignmentId: "aff-1",
      businessPartyVersionId: "bp-v1",
      name: "施工企业甲"
    }
  }
};

describe("payment upward contract defense-in-depth guards (#682 Option A & v2 takeover root)", () => {
  describe("executePayment", () => {
    function buildExecutePaymentContext(params: {
      contractVersionDraftData: unknown;
      takeoverRootDraftData?: unknown;
    }) {
      const updatedAt = new Date("2026-12-20T00:00:00.000Z");
      const lockRow = {
        id: "pr-up-1",
        code: "FK-UP-001",
        projectId: "proj-1",
        contractId: "c-up-1",
        contractTypeKey: "labor_subcontract",
        contractVersionId: "cv-up-2",
        paymentTermsVersionId: "pt-1",
        paymentTermsStageId: null,
        contractDueBasis: null,
        affiliateContractFactId: null,
        affiliateContractLedgerId: null,
        affiliateSettlementFactId: null,
        settlementId: "st-1",
        signedSettlementId: null,
        sourceType: "settlement",
        updatedAt,
        paymentSubjectType: "our_company",
        signingSubjectType: "our_company",
        contractVersionDraftData: params.contractVersionDraftData,
        companyEntityIdSnapshot: "comp-1",
        companyEntityNameSnapshot: "我方公司",
        companyEntityCreditCodeSnapshot: "915300000000000001",
        companyEntityVersionId: "comp-v1",
        companyDirectoryIsActive: true,
        contractVersionStatus: "effective",
        contractProjectId: "proj-1",
        status: "approved_pending_payment",
        requestedAmountCents: 100_000n,
        approvedAmountCents: 100_000n,
        paidAmountCents: 0n,
        remainingWithdrawnCents: null
      };
      const tx = {
        $executeRaw: jest.fn().mockResolvedValue(0),
        $queryRaw: jest.fn().mockResolvedValue([lockRow]),
        paymentExecution: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn()
        },
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "pr-up-1",
            projectId: "proj-1",
            paymentSubjectType: "our_company"
          })
        },
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "cashier-1", isActive: true })
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([
            { positionId: "pos-1", position: { key: "finance_staff" } }
          ])
        },
        position: {
          findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_staff" }])
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }])
        },
        contractTakeover: {
          findMany: jest.fn().mockResolvedValue(
            params.takeoverRootDraftData
              ? [{ contractId: "c-up-1", contractVersionId: "cv-up-v1" }]
              : []
          )
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue(
            params.takeoverRootDraftData
              ? [{ id: "cv-up-v1", draftData: params.takeoverRootDraftData }]
              : []
          )
        }
      };
      const deps = {
        prisma: {
          $transaction: jest.fn(async (cb: (client: typeof tx) => unknown) => cb(tx))
        },
        files: { assertFileHasNoBusinessBinding: jest.fn() },
        audit: { record: jest.fn() },
        auth: { confirmPassword: jest.fn().mockResolvedValue(undefined) },
        operatingSources: undefined,
        sharedAllocations: undefined,
        takeoverBalances: undefined
      };
      return { deps, tx, updatedAt };
    }

    it("blocks #682 Option A historical upward contracts during executePayment", async () => {
      const { deps, tx, updatedAt } = buildExecutePaymentContext({
        contractVersionDraftData: OPTION_A_UPWARD_DRAFT
      });

      await expect(
        executePayment(deps as never, "pr-up-1", "cashier-1", {
          amountCents: "50000",
          paidAt: "2026-12-20T00:00:00.000Z",
          scopeKey: "company:company-1",
          expectedRegistrationId: "reg-1",
          openingTreatment: "not_included",
          sourceAllocations: [{ sourceBatchId: "src-1", amountCents: "50000" }],
          confirmationPassword: "test-password",
          idempotencyKey: "11111111-1111-4111-8111-111111111111",
          expectedPaymentUpdatedAt: updatedAt.toISOString()
        })
      ).rejects.toThrow(DEFAULT_UPWARD_CONTRACT_FORBIDDEN_MESSAGE);
      expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    });

    it("blocks v2 changed historical upward contracts via ContractTakeover root during executePayment", async () => {
      const { deps, tx, updatedAt } = buildExecutePaymentContext({
        contractVersionDraftData: {},
        takeoverRootDraftData: OPTION_A_UPWARD_DRAFT
      });

      await expect(
        executePayment(deps as never, "pr-up-1", "cashier-1", {
          amountCents: "50000",
          paidAt: "2026-12-20T00:00:00.000Z",
          scopeKey: "company:company-1",
          expectedRegistrationId: "reg-1",
          openingTreatment: "not_included",
          sourceAllocations: [{ sourceBatchId: "src-1", amountCents: "50000" }],
          confirmationPassword: "test-password",
          idempotencyKey: "22222222-2222-4222-8222-222222222222",
          expectedPaymentUpdatedAt: updatedAt.toISOString()
        })
      ).rejects.toThrow(DEFAULT_UPWARD_CONTRACT_FORBIDDEN_MESSAGE);
      expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    });
  });

  describe("registeredExecutionOptions", () => {
    it("rejects #682 Option A and v2 takeover-root upward contracts", async () => {
      for (const scenario of [
        { draftData: OPTION_A_UPWARD_DRAFT, takeoverRoot: undefined },
        { draftData: {}, takeoverRoot: OPTION_A_UPWARD_DRAFT }
      ]) {
        const tx = {
          user: {
            findUnique: jest.fn().mockResolvedValue({ id: "cashier-1", isActive: true })
          },
          userPosition: {
            findMany: jest.fn().mockResolvedValue([
              { positionId: "pos-1", position: { key: "finance_staff" } }
            ])
          },
          position: {
            findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_staff" }])
          },
          paymentRequest: {
            findUnique: jest.fn().mockResolvedValue({
              id: "pr-up-1",
              code: "FK-UP-001",
              projectId: "proj-1",
              contractId: "c-up-1",
              contractVersionId: "cv-up-2",
              paymentSubjectType: "our_company",
              sourceType: "settlement",
              status: "approved_pending_payment",
              remainingWithdrawnCents: null,
              updatedAt: new Date("2026-12-20T00:00:00.000Z")
            })
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              id: "cv-up-2",
              contractId: "c-up-1",
              signingSubjectType: "our_company",
              draftData: scenario.draftData
            }),
            findMany: jest.fn().mockResolvedValue(
              scenario.takeoverRoot
                ? [{ id: "cv-up-v1", draftData: scenario.takeoverRoot }]
                : []
            )
          },
          contractTakeover: {
            findMany: jest.fn().mockResolvedValue(
              scenario.takeoverRoot
                ? [{ contractId: "c-up-1", contractVersionId: "cv-up-v1" }]
                : []
            )
          },
          paymentExecution: { findMany: jest.fn().mockResolvedValue([]) }
        };
        const deps = {
          prisma: {
            $transaction: jest.fn(async (cb: (client: typeof tx) => unknown) => cb(tx))
          }
        };

        await expect(
          registeredExecutionOptions(deps as never, "pr-up-1", "cashier-1")
        ).rejects.toBeInstanceOf(ConflictException);
      }
    });
  });

  describe("assertPaymentExecutionReceiptReplay", () => {
    it("blocks receipt replay for #682 Option A and v2 takeover-root upward contracts", async () => {
      const paidAt = new Date("2026-12-20T00:00:00.000Z");
      const existing = {
        id: "exec-1",
        idempotencyKey: "idem-1",
        paymentRequestId: "pr-up-1",
        settlementId: "st-1",
        paymentSubjectType: "our_company",
        companyEntityIdSnapshot: "comp-1",
        companyEntityNameSnapshot: "我方公司",
        companyEntityCreditCodeSnapshot: "915300000000000001",
        amountCents: 100_000n,
        paidAt,
        executedByUserId: "cashier-1",
        voucherFileId: "file-1"
      };

      for (const scenario of [
        { draftData: OPTION_A_UPWARD_DRAFT, takeoverRoot: undefined },
        { draftData: {}, takeoverRoot: OPTION_A_UPWARD_DRAFT }
      ]) {
        const tx = {
          paymentRequest: {
            findFirst: jest.fn().mockResolvedValue({
              id: "pr-up-1",
              projectId: "proj-1",
              contractId: "c-up-1",
              settlementId: "st-1",
              contractVersionId: "cv-up-2",
              paymentSubjectType: "our_company"
            })
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              contractId: "c-up-1",
              signingSubjectType: "our_company",
              draftData: scenario.draftData,
              companyEntityIdSnapshot: "comp-1",
              companyEntityNameSnapshot: "我方公司",
              companyEntityCreditCodeSnapshot: "915300000000000001"
            }),
            findMany: jest.fn().mockResolvedValue(
              scenario.takeoverRoot
                ? [{ id: "cv-up-v1", draftData: scenario.takeoverRoot }]
                : []
            )
          },
          contractTakeover: {
            findMany: jest.fn().mockResolvedValue(
              scenario.takeoverRoot
                ? [{ contractId: "c-up-1", contractVersionId: "cv-up-v1" }]
                : []
            )
          }
        };

        await expect(
          assertPaymentExecutionReceiptReplay(
            { sharedAllocations: undefined },
            tx as never,
            existing,
            {
              paymentId: "pr-up-1",
              actorUserId: "cashier-1",
              idempotencyKey: "idem-1",
              amountCents: 100_000n,
              paidAt,
              voucherFileId: "file-1",
              wagePayableBindings: [],
              payerAttestation: null,
              observationSelectionRef: null
            }
          )
        ).rejects.toThrow(BadRequestException);
      }
    });
  });

  describe("reviewApproval", () => {
    it("blocks approving #682 Option A and v2 takeover-root upward contract payments", async () => {
      const updatedAt = new Date("2026-12-20T00:00:00.000Z");

      for (const scenario of [
        { draftData: OPTION_A_UPWARD_DRAFT, takeoverRoot: undefined },
        { draftData: {}, takeoverRoot: OPTION_A_UPWARD_DRAFT }
      ]) {
        const tx = {
          $queryRaw: jest.fn(async (query: { strings?: readonly string[]; sql?: string }) => {
            const sql = query.sql ?? (query.strings ? query.strings.join("?") : String(query));
            if (sql.includes('FROM "PaymentRequest"')) {
              return [
                {
                  id: "pr-up-1",
                  code: "FK-UP-001",
                  projectId: "proj-1",
                  contractId: "c-up-1",
                  contractTypeKey: "labor_subcontract",
                  contractVersionId: "cv-up-2",
                  paymentTermsVersionId: "pt-1",
                  paymentTermsStageId: null,
                  contractDueBasis: null,
                  settlementId: "st-1",
                  signedSettlementId: null,
                  sourceType: "settlement",
                  updatedAt,
                  paymentSubjectType: "our_company",
                  signingSubjectType: "our_company",
                  contractVersionDraftData: scenario.draftData,
                  companyEntityIdSnapshot: "comp-1",
                  companyEntityNameSnapshot: "我方公司",
                  companyEntityCreditCodeSnapshot: "915300000000000001",
                  companyEntityVersionId: "comp-v1",
                  companyDirectoryIsActive: true,
                  contractVersionStatus: "effective",
                  contractProjectId: "proj-1",
                  status: "approval_pending",
                  requestedAmountCents: 100_000n,
                  approvedAmountCents: null,
                  paidAmountCents: 0n,
                  remainingWithdrawnCents: null
                }
              ];
            }
            if (sql.includes('FROM "ApprovalInstance"')) {
              return [{ id: "inst-1" }];
            }
            if (sql.includes('FROM "User"')) {
              return [{ id: "gm-1", isActive: true, name: "总经理" }];
            }
            if (sql.includes('FROM "HandwrittenSignatureVersion"')) {
              return [{ id: "sig-ver-1", fileId: "sig-file-1", contentSha256: "a".repeat(64) }];
            }
            if (sql.includes('FROM "FileObject"')) {
              return [{ id: "sig-file-1", contentSha256: "a".repeat(64), storageStatus: "active" }];
            }
            return [];
          }),
          paymentRequest: {
            findFirst: jest.fn().mockResolvedValue({
              id: "pr-up-1",
              code: "FK-UP-001",
              projectId: "proj-1",
              contractId: "c-up-1",
              contractVersionId: "cv-up-2",
              paymentPlanId: null,
              sourceType: "settlement",
              paymentSubjectType: "our_company",
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "comp-1",
              companyEntityNameSnapshot: "我方公司",
              companyEntityCreditCodeSnapshot: "915300000000000001",
              status: "approval_pending",
              requestedAmountCents: 100_000n,
              approvedAmountCents: null,
              paidAmountCents: 0n,
              updatedAt
            }),
            update: jest.fn()
          },
          approvalInstance: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: "inst-1",
                businessType: "payment_request",
                businessId: "pr-up-1",
                flowType: "payment.approve",
                status: "in_progress",
                currentNodeIndex: 0,
                applicantUserId: "applicant-1",
                updatedAt,
                frozenNodes: [
                  {
                    name: "董事长/总经理审批",
                    mode: "any",
                    roleKeys: ["chairman", "general_manager"],
                    approvedRoleKeys: []
                  }
                ]
              }
            ])
          },
          user: {
            findUnique: jest.fn().mockResolvedValue({ id: "gm-1", isActive: true })
          },
          userPosition: {
            findMany: jest.fn().mockResolvedValue([
              { positionId: "pos-gm", position: { key: "general_manager" } }
            ])
          },
          position: {
            findMany: jest.fn().mockResolvedValue([{ id: "pos-gm", key: "general_manager" }])
          },
          projectMember: {
            findMany: jest.fn().mockResolvedValue([])
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              signingSubjectType: "our_company",
              draftData: scenario.draftData
            }),
            findMany: jest.fn().mockResolvedValue(
              scenario.takeoverRoot
                ? [{ id: "cv-up-v1", draftData: scenario.takeoverRoot }]
                : []
            )
          },
          contractTakeover: {
            findMany: jest.fn().mockResolvedValue(
              scenario.takeoverRoot
                ? [{ contractId: "c-up-1", contractVersionId: "cv-up-v1" }]
                : []
            )
          }
        };
        const deps = {
          prisma: {
            $transaction: jest.fn(async (cb: (client: typeof tx) => unknown) => cb(tx))
          },
          audit: { record: jest.fn() },
          approvalForms: undefined,
          approvalNotifications: undefined,
          delegations: undefined,
          registeredNotifications: undefined
        };

        await expect(
          reviewApproval(deps as never, "pr-up-1", "gm-1", {
            decision: "approve",
            expectedApprovalInstanceId: "inst-1",
            expectedNodeIndex: 0,
            expectedPaymentUpdatedAt: updatedAt.toISOString(),
            expectedApprovalUpdatedAt: updatedAt.toISOString()
          })
        ).rejects.toThrow(DEFAULT_UPWARD_CONTRACT_FORBIDDEN_MESSAGE);
        expect(tx.paymentRequest.update).not.toHaveBeenCalled();
      }
    });
  });
});
