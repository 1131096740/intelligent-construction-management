import { ConflictException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { activeScopedApprovalDelegatorIds } from "./active-approval-delegations";
import { ApprovalFormController } from "./approval-form.controller";
import { ApprovalProgressService } from "./approval-progress.service";

describe("Approval defensive boundaries", () => {
  afterEach(() => jest.restoreAllMocks());

  it("rejects a reminder replay for different recipients and never sends twice", async () => {
    const requestId = randomUUID();
    const tx = { $queryRaw: jest.fn(), approvalActionLog: { create: jest.fn() } };
    const sms = { send: jest.fn() };
    const service = new ApprovalProgressService({
      $transaction: (run: (client: typeof tx) => unknown) => run(tx)
    } as never, sms as never);
    const logs = [{
      id: requestId, actorUserId: "applicant-one",
      metadata: { kind: "sms_request", recipientIds: ["recipient-one", "recipient-two"] }
    }];
    jest.spyOn(service as unknown as { context: () => Promise<{ logs: typeof logs }> }, "context")
      .mockResolvedValue({ logs });
    const detail = jest.spyOn(service, "detail").mockResolvedValue({ id: "round-one" } as never);

    await expect(service.remind("round-one", "applicant-one", requestId, "", ["recipient-three"]))
      .rejects.toBeInstanceOf(ConflictException);
    expect(detail).not.toHaveBeenCalled();
    await expect(service.remind("round-one", "applicant-one", requestId, "", ["recipient-two", "recipient-one"]))
      .resolves.toEqual({ id: "round-one" });
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(sms.send).not.toHaveBeenCalled();
  });

  it("excludes delegations at the exact expiry time and scopes the lookup to the approval duty", async () => {
    const now = new Date("2026-12-06T00:00:00.000Z");
    const scope = { actionKey: "spot_procurement.approve", resourceType: "spot_procurement_duty", resourceId: "duty-one" };
    const where = {
      ...scope, toUserId: "recipient-one", enabled: true, startsAt: { lte: now }, endsAt: { gt: now }
    };
    const findMany = jest.fn().mockResolvedValue([]);
    const groupBy = jest.fn().mockResolvedValue([]);
    const userLookup = jest.fn();
    await expect(activeScopedApprovalDelegatorIds({
      approvalDelegation: { findMany, groupBy }, user: { findMany: userLookup }
    } as never, "recipient-one", scope, now)).resolves.toEqual([]);
    expect([...findMany.mock.calls, ...groupBy.mock.calls]).toEqual([[expect.objectContaining({ where })]]);
    expect(userLookup).not.toHaveBeenCalled();
  });

  it("sets safe download headers on the authorized, watermarked approval PDF", async () => {
    const response = { set: jest.fn() };
    const renderForDownload = jest.fn().mockResolvedValue({
      fileName: "审批(一).pdf", buffer: Buffer.from("approval-form")
    });
    const controller = new ApprovalFormController({ renderForDownload } as never);
    await controller.download("settlement", "settlement-one", { id: "actor-one" } as never, undefined, response);
    expect(renderForDownload).toHaveBeenCalledWith("settlement", "settlement-one", "actor-one", undefined, undefined, undefined, "attachment");
    expect(response.set).toHaveBeenCalledWith(expect.objectContaining({
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "attachment; filename*=UTF-8''%E5%AE%A1%E6%89%B9%28%E4%B8%80%29.pdf"
    }));
  });
});
