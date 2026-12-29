import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { ExpenseClaimService } from "./expense-claim.service";

describe("ExpenseClaim post-approval appended attachment zero-migration soft-delete", () => {
  function createRemovalHarness(options: {
    claimStatus: string;
    handledByUserId?: string;
    projectId?: string | null;
    attachment: {
      id: string;
      fileId: string;
      stage: string;
      attachedByUserId: string;
    } | null;
    actorRoles?: string[];
  }) {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "claim-1",
          claimType: "reimbursement",
          status: options.claimStatus,
          projectId: options.projectId === undefined ? "proj-1" : options.projectId,
          handledByUserId: options.handledByUserId ?? "handler-1"
        }
      ]),
      expenseClaimAttachment: {
        findFirst: jest.fn().mockResolvedValue(options.attachment),
        update: jest.fn().mockResolvedValue({
          id: options.attachment?.id ?? "att-1",
          removedAt: new Date("2026-12-30T00:00:00.000Z")
        })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: unknown) => Promise<unknown>) => work(tx))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ExpenseClaimService(
      prisma as never,
      {} as never,
      audit as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    jest
      .spyOn(
        service as unknown as {
          loadRoleKeys: (client: unknown, actorId: string, projectId?: string) => Promise<string[]>;
        },
        "loadRoleKeys"
      )
      .mockResolvedValue(options.actorRoles ?? []);

    return { service, tx, audit };
  }

  it("allows the original appender to soft-delete an appended attachment after approval/payment", async () => {
    const { service, tx, audit } = createRemovalHarness({
      claimStatus: "approved_pending_payment",
      attachment: {
        id: "att-appended",
        fileId: "file-appended",
        stage: "appended",
        attachedByUserId: "appender-1"
      }
    });

    await expect(
      service.removeAttachment("claim-1", "att-appended", "appender-1", { reason: "传错发票重传" })
    ).resolves.toMatchObject({ id: "att-appended" });

    expect(tx.expenseClaimAttachment.update).toHaveBeenCalledWith({
      where: { id: "att-appended" },
      data: expect.objectContaining({
        removedByUserId: "appender-1",
        removalReason: "传错发票重传"
      })
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "appender-1",
        action: "expense_claim.attachment.remove",
        businessType: "expense_claim",
        businessId: "claim-1",
        metadata: expect.objectContaining({
          attachmentId: "att-appended",
          fileId: "file-appended",
          stage: "appended",
          reason: "传错发票重传"
        })
      })
    );
  });

  it("allows finance_director to soft-delete another user's appended attachment", async () => {
    const { service, tx } = createRemovalHarness({
      claimStatus: "paid",
      attachment: {
        id: "att-appended",
        fileId: "file-appended",
        stage: "appended",
        attachedByUserId: "appender-1"
      },
      actorRoles: ["finance_director"]
    });

    await expect(
      service.removeAttachment("claim-1", "att-appended", "director-1", {})
    ).resolves.toMatchObject({ id: "att-appended" });
    expect(tx.expenseClaimAttachment.update).toHaveBeenCalledWith({
      where: { id: "att-appended" },
      data: expect.objectContaining({ removedByUserId: "director-1" })
    });
  });

  it("rejects non-appender without finance_director role with 403", async () => {
    const { service, tx } = createRemovalHarness({
      claimStatus: "approved_pending_payment",
      handledByUserId: "handler-1",
      attachment: {
        id: "att-appended",
        fileId: "file-appended",
        stage: "appended",
        attachedByUserId: "appender-1"
      },
      actorRoles: ["finance_staff", "comprehensive_director"]
    });

    await expect(
      service.removeAttachment("claim-1", "att-appended", "handler-1", {})
    ).rejects.toThrow(ForbiddenException);
    expect(tx.expenseClaimAttachment.update).not.toHaveBeenCalled();
  });

  it.each(["rejected", "voided"])(
    "rejects removing appended attachments when claim status is %s with 400",
    async (status) => {
      const { service, tx } = createRemovalHarness({
        claimStatus: status,
        attachment: {
          id: "att-appended",
          fileId: "file-appended",
          stage: "appended",
          attachedByUserId: "appender-1"
        },
        actorRoles: ["finance_director"]
      });

      await expect(
        service.removeAttachment("claim-1", "att-appended", "appender-1", {})
      ).rejects.toThrow(BadRequestException);
      expect(tx.expenseClaimAttachment.update).not.toHaveBeenCalled();
    }
  );

  it.each(["draft", "approval_frozen"])(
    "hard-locks stage=%s attachments after submission even for finance_director and original uploader",
    async (stage) => {
      const { service, tx } = createRemovalHarness({
        claimStatus: "approval_pending",
        handledByUserId: "director-1",
        attachment: {
          id: "att-frozen",
          fileId: "file-frozen",
          stage,
          attachedByUserId: "director-1"
        },
        actorRoles: ["finance_director"]
      });

      await expect(
        service.removeAttachment("claim-1", "att-frozen", "director-1", {})
      ).rejects.toThrow(BadRequestException);
      expect(tx.expenseClaimAttachment.update).not.toHaveBeenCalled();
    }
  );

  it("keeps draft attachment removal restricted to draft handler", async () => {
    const denied = createRemovalHarness({
      claimStatus: "draft",
      handledByUserId: "handler-1",
      attachment: {
        id: "att-draft",
        fileId: "file-draft",
        stage: "draft",
        attachedByUserId: "handler-1"
      }
    });
    await expect(
      denied.service.removeAttachment("claim-1", "att-draft", "other-user", {})
    ).rejects.toThrow(ForbiddenException);

    const allowed = createRemovalHarness({
      claimStatus: "draft",
      handledByUserId: "handler-1",
      attachment: {
        id: "att-draft",
        fileId: "file-draft",
        stage: "draft",
        attachedByUserId: "handler-1"
      }
    });
    await expect(
      allowed.service.removeAttachment("claim-1", "att-draft", "handler-1", {})
    ).resolves.toMatchObject({ id: "att-draft" });
  });

  it("exposes removableAttachmentIds in getActionCapability for original appender and finance_director without exposing frozen files", async () => {
    const baseDetail = {
      id: "claim-1",
      projectId: "proj-1",
      status: "approved_pending_payment",
      handledByUserId: "handler-1",
      canDeleteDraft: false,
      canAbandonReturnedDraft: false,
      canEditReturnedDraft: false,
      canWithdrawApproval: false,
      approval: null,
      attachmentPermissions: { canAppendEvidence: true },
      paymentSubjectPermissions: { canAdjust: false },
      fundsPermissions: {
        canAdjustLoanFundingChannel: false,
        canRecordPublicCashPayment: false,
        canRecordPayment: false,
        canGenerateFinalPaymentPdf: false,
        canRecordLoanPublicCashDisbursement: false,
        canRecordLoanDisbursement: false,
        canGenerateLoanFinalDisbursementPdf: false,
        canRecordLoanPublicCashRepayment: false,
        canRecordLoanRepayment: false,
        canVoidRemaining: false
      },
      attachments: [
        { id: "att-frozen", stage: "approval_frozen", attachedByUserId: "handler-1", removedAt: null },
        { id: "att-mine", stage: "post_submit_append", attachedByUserId: "appender-1", removedAt: null },
        { id: "att-other", stage: "post_submit_append", attachedByUserId: "appender-2", removedAt: null },
        { id: "att-removed", stage: "post_submit_append", attachedByUserId: "appender-1", removedAt: "2026-12-30T00:00:00.000Z" }
      ]
    };

    const service = new ExpenseClaimService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    jest.spyOn(service, "getMine").mockResolvedValue(baseDetail as never);
    const loadRoleKeys = jest.spyOn(
      service as unknown as {
        loadRoleKeys: (client: unknown, actorId: string, projectId?: string) => Promise<string[]>;
      },
      "loadRoleKeys"
    );

    loadRoleKeys.mockResolvedValueOnce(["finance_staff"]);
    const asAppender = await service.getActionCapability("claim-1", "appender-1");
    expect(asAppender.removableAttachmentIds).toEqual(["att-mine"]);
    expect(asAppender.availableActions).toContain("remove_expense_claim_attachment");

    loadRoleKeys.mockResolvedValueOnce(["finance_director"]);
    const asDirector = await service.getActionCapability("claim-1", "director-1");
    expect(asDirector.removableAttachmentIds).toEqual(["att-mine", "att-other"]);
    expect(asDirector.availableActions).toContain("remove_expense_claim_attachment");

    loadRoleKeys.mockResolvedValueOnce(["employee"]);
    const asStranger = await service.getActionCapability("claim-1", "stranger-1");
    expect(asStranger.removableAttachmentIds).toEqual([]);
    expect(asStranger.availableActions).not.toContain("remove_expense_claim_attachment");

    jest.spyOn(service, "getMine").mockResolvedValue({ ...baseDetail, status: "voided" } as never);
    const onVoided = await service.getActionCapability("claim-1", "appender-1");
    expect(onVoided.removableAttachmentIds).toEqual([]);
    expect(onVoided.availableActions).not.toContain("remove_expense_claim_attachment");
  });
});
