import type { Prisma } from "@prisma/client";
import type { ProjectVisibilityService } from "../auth/project-visibility.service";
import { companyTransferWorkItems } from "./company-transfer-workitems";

describe("companyTransferWorkItems", () => {
  it("classifies post-approval cashier cash duties as payment_execution/payment while keeping approvals & reviews properly tagged with applicantName and canHandle", async () => {
    const now = new Date("2026-12-12T08:00:00Z");
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: "cashier-1", isActive: true }),
        findMany: jest.fn().mockResolvedValue([
          { id: "applicant-1", name: "张三" },
          { id: "recorder-1", name: "李四" }
        ])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([
          { positionId: "pos-fs" },
          { positionId: "pos-fd" },
          { positionId: "pos-chair" }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-fs", key: "finance_staff" },
          { id: "pos-fd", key: "finance_director" },
          { id: "pos-chair", key: "chairman" }
        ])
      },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          { key: "finance_staff" },
          { key: "finance_director" },
          { key: "chairman" }
        ])
        .mockResolvedValueOnce([]),
      companyTransfer: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ct-approved",
            code: "HZ-001",
            status: "approved",
            amountCents: 100000n,
            sourceProjectId: null,
            destinationProjectId: null,
            applicantUserId: "applicant-1",
            approvalInstanceId: "ap-1",
            requiresParallelRepaymentApproval: false,
            approvedAt: now,
            createdAt: now
          },
          {
            id: "ct-submitted",
            code: "HZ-002",
            status: "submitted",
            amountCents: 50000n,
            sourceProjectId: null,
            destinationProjectId: null,
            applicantUserId: "applicant-1",
            approvalInstanceId: "ap-2",
            requiresParallelRepaymentApproval: false,
            createdAt: now
          }
        ])
      },
      approvalInstance: {
        findUnique: jest.fn().mockResolvedValue({
          id: "ap-2",
          businessType: "company_transfer",
          businessId: "ct-submitted",
          flowType: "company_transfer.approve",
          applicantUserId: "applicant-1",
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: [{ name: "董事长终审", roleKeys: ["chairman"], approvedRoleKeys: [] }]
        })
      },
      companyTransferEvent: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractBankVerificationRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "bv-1",
            projectId: null,
            status: "pending_confirm",
            recordedByUserId: "recorder-1",
            bankReference: "REF-001",
            createdAt: now
          }
        ])
      }
    } as unknown as Prisma.TransactionClient;

    const visibility = {
      visibleProjectIdsInTransaction: jest.fn().mockResolvedValue([])
    } as unknown as ProjectVisibilityService;

    const items = await companyTransferWorkItems(tx, "cashier-1", visibility);

    const cashDuty = items.find((item) => item.id.startsWith("company_transfer:ct-approved:"));
    expect(cashDuty).toMatchObject({
      type: "payment_execution",
      actionGroup: "payment",
      canHandle: true,
      applicantName: "张三"
    });

    const finalApproval = items.find((item) => item.id === "company_transfer:ct-submitted");
    expect(finalApproval).toMatchObject({
      type: "approval",
      actionGroup: "approval",
      canHandle: true,
      applicantName: "张三"
    });

    const bankVerify = items.find((item) => item.id === "contract_bank_verification:bv-1");
    expect(bankVerify).toMatchObject({
      type: "approval",
      actionGroup: "review",
      canHandle: true,
      applicantName: "李四"
    });
  });
});
