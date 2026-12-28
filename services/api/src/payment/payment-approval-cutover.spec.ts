import { createHash } from "node:crypto";
import { inspectPaymentApprovalHistory } from "./payment-approval-cutover";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
  "base64"
);
const PNG_DIGEST = createHash("sha256").update(PNG_1X1).digest("hex");

function buildCutoverFixture(rewindAction: "reject_previous" | "return_to_previous", currentNodeIndex = 2) {
  const t = (sec: number) => new Date(Date.UTC(2026, 10, 24, 0, 0, sec));
  const signedLog = (id: string, sec: number, role: string, userId: string, fileId: string, versionId: string) => ({
    id,
    approvalInstanceId: "round-1",
    createdAt: t(sec),
    action: "approve",
    actorUserId: userId,
    approvedRoleKey: role,
    representedUserId: userId,
    signatureFileIdSnapshot: fileId,
    signatureSha256Snapshot: PNG_DIGEST,
    signatureVersionIdSnapshot: versionId,
    metadata: { approverName: `审批人-${id}` }
  });

  const logs = [
    {
      id: "notice-0",
      approvalInstanceId: "round-1",
      createdAt: t(1),
      action: "system_notification",
      actorUserId: "applicant-1",
      approvedRoleKey: null,
      representedUserId: null,
      signatureFileIdSnapshot: null,
      signatureSha256Snapshot: null,
      signatureVersionIdSnapshot: null,
      metadata: {
        kind: "payment_approval_duty_notification",
        event: "queued",
        paymentId: "pay-1",
        projectId: "proj-1",
        anchorId: "round-1",
        recipientId: "pm-1",
        nodeIndex: 0,
        roundRevision: t(1).toISOString()
      }
    },
    signedLog("act-pm", 2, "project_manager", "pm-1", "file-pm", "ver-pm"),
    signedLog("act-fd-old", 3, "finance_director", "fd-1", "file-fd-old", "ver-fd-old"),
    {
      id: "act-rewind",
      approvalInstanceId: "round-1",
      createdAt: t(4),
      action: rewindAction,
      actorUserId: "chair-1",
      approvedRoleKey: "chairman",
      representedUserId: "chair-1",
      signatureFileIdSnapshot: null,
      signatureSha256Snapshot: null,
      signatureVersionIdSnapshot: null,
      metadata: null
    },
    {
      id: "notice-rewind",
      approvalInstanceId: "round-1",
      createdAt: t(4),
      action: "system_notification",
      actorUserId: "applicant-1",
      approvedRoleKey: null,
      representedUserId: null,
      signatureFileIdSnapshot: null,
      signatureSha256Snapshot: null,
      signatureVersionIdSnapshot: null,
      metadata: {
        kind: "payment_approval_duty_notification",
        event: "queued",
        paymentId: "pay-1",
        projectId: "proj-1",
        anchorId: "act-rewind",
        recipientId: "fd-1",
        nodeIndex: 1,
        roundRevision: t(4).toISOString()
      }
    },
    signedLog("act-fd-new", 5, "finance_director", "fd-1", "file-fd-new", "ver-fd-new")
  ];

  const signatureVersions: Record<string, { id: string; source: string; userId: string; fileId: string; contentSha256: string }> = {
    "ver-pm": { id: "ver-pm", source: "canvas", userId: "pm-1", fileId: "file-pm", contentSha256: PNG_DIGEST },
    "ver-fd-new": { id: "ver-fd-new", source: "canvas", userId: "fd-1", fileId: "file-fd-new", contentSha256: PNG_DIGEST }
  };

  const tx = {
    paymentRequest: {
      findUnique: jest.fn().mockResolvedValue({
        id: "pay-1",
        projectId: "proj-1",
        status: "approval_pending",
        sourceType: "contract_due",
        paidAmountCents: 0n,
        approvedAmountCents: null
      })
    },
    approvalInstance: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "round-1",
          applicantUserId: "applicant-1",
          currentNodeIndex,
          frozenNodes: [
            { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: ["project_manager"] },
            { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: ["finance_director"] },
            { name: "终审", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ]
        }
      ])
    },
    approvalActionLog: {
      findMany: jest.fn().mockResolvedValue(logs)
    },
    handwrittenSignatureVersion: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => signatureVersions[where.id] ?? null)
    }
  };

  const files = {
    getFileBuffer: jest.fn(async () => ({
      file: { storageStatus: "active", contentSha256: PNG_DIGEST },
      buffer: PNG_1X1
    }))
  };

  return { tx, files, logs };
}

describe("payment-approval-cutover (return_to_previous & reject_previous replay)", () => {
  it.each(["return_to_previous", "reject_previous"] as const)(
    "replays %s cleanly, discards superseded signature, and preserves anchor validation",
    async (rewindAction) => {
      const { tx, files } = buildCutoverFixture(rewindAction);
      const { plan } = await inspectPaymentApprovalHistory(tx as never, files as never, "pay-1");
      expect(plan).toEqual({
        roundId: "round-1",
        completedActionIds: ["act-pm", "act-fd-new"],
        pendingDuties: [
          { nodeIndex: 2, name: "终审", mode: "any", roleKeys: ["chairman", "general_manager"] }
        ]
      });
    }
  );

  it("rejects return_to_previous when no prior effective approval exists at node 0", async () => {
    const { tx, files, logs } = buildCutoverFixture("return_to_previous", 0);
    logs.splice(0, logs.length, {
      id: "illegal-rewind",
      approvalInstanceId: "round-1",
      createdAt: new Date(Date.UTC(2026, 10, 24, 0, 0, 2)),
      action: "return_to_previous",
      actorUserId: "pm-1",
      approvedRoleKey: "project_manager",
      representedUserId: "pm-1",
      signatureFileIdSnapshot: null,
      signatureSha256Snapshot: null,
      signatureVersionIdSnapshot: null,
      metadata: null
    });
    await expect(inspectPaymentApprovalHistory(tx as never, files as never, "pay-1")).rejects.toThrow(
      "原付款审批操作记录与岗位快照不一致"
    );
  });
});
