import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { ProjectAffiliateBusinessService } from "./project-affiliate-business.service";
import { ProjectConstructionPaymentCorrectionService } from "./project-construction-payment-correction.service";
import { ProjectOwnerContractService } from "./project-owner-contract.service";
import { ProjectService } from "./project.service";

describe("Project domain password verification order", () => {
  it("checks authorization, existence, and state before bcrypt across project confirmation flows", async () => {
    const auth = {
      preparePasswordConfirmation: jest.fn(),
      assertConfirmedPasswordInTransaction: jest.fn(),
      confirmPassword: jest.fn()
    };
    const prisma = {
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectOwnerContract: { findFirst: jest.fn().mockResolvedValue(null) },
      projectSettlementExceptionQuota: { findFirst: jest.fn().mockResolvedValue({ id: "q-1", projectId: "project-1", status: "approved" }) },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([{ id: "app-1", currentNodeIndex: 0, frozenNodes: [{ roleKeys: ["finance_director"] }] }])
      },
      projectFinancingQuota: {
        findFirst: jest.fn().mockResolvedValue({ id: "fq-1", projectId: "project-1", status: "approval_pending" })
      },
      approvalActionLog: { findUnique: jest.fn().mockResolvedValue(null) },
      projectAffiliateContractFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue({
          id: "fact-1",
          projectId: "project-1",
          basisType: "written",
          status: "pending_confirm",
          recordedByUserId: "other-1"
        })
      },
      projectAffiliatePaymentFact: { findFirst: jest.fn().mockResolvedValue(null) },
      projectUpstreamFundFact: { findFirst: jest.fn().mockResolvedValue(null) },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "outsider-1", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn()
    };

    const projectService = new ProjectService(prisma as never, undefined, auth as never);
    const ownerContractService = new ProjectOwnerContractService(prisma as never, { record: jest.fn() } as never, auth as never);
    const affiliateService = new ProjectAffiliateBusinessService(prisma as never, { record: jest.fn() } as never, auth as never);
    const correctionService = new ProjectConstructionPaymentCorrectionService(prisma as never, { record: jest.fn() } as never, auth as never);

    await expect(
      projectService.confirmOwnerContract("project-1", "owner-contract-1", "outsider-1", { confirmationPassword: "wrong" })
    ).rejects.toThrow(BadRequestException);

    await expect(
      projectService.reviewSettlementExceptionQuota("project-1", "q-1", "outsider-1", {
        decision: "approve",
        confirmationPassword: "wrong"
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      projectService.reviewProjectFinancingQuota("project-1", "fq-1", "outsider-1", {
        actionId: "11111111-1111-4111-8111-111111111111",
        expectedLifecycleToken: "a".repeat(64),
        decision: "approve",
        confirmationPassword: "wrong"
      } as never)
    ).rejects.toThrow(ForbiddenException);

    await expect(
      ownerContractService.voidOwnerContract("project-1", "owner-contract-1", "outsider-1", {
        reason: "作废",
        confirmationPassword: "wrong"
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      affiliateService.confirmContractFact("project-1", "fact-1", "outsider-1", {
        confirmationActionId: "11111111-1111-4111-8111-111111111111",
        confirmationPassword: "wrong"
      })
    ).rejects.toThrow(ForbiddenException);

    await expect(
      correctionService.confirmCorrection("project-1", "downstream_payment", "fact-1", "outsider-1", {
        confirmationActionId: "11111111-1111-4111-8111-111111111111",
        confirmationPassword: "wrong"
      })
    ).rejects.toThrow(ForbiddenException);

    expect(auth.preparePasswordConfirmation).not.toHaveBeenCalled();
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
