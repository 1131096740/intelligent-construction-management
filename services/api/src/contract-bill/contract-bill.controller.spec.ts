import type { AuthenticatedUser } from "../auth/auth.types";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";
import { createApiValidationPipe } from "../validation/api-validation";
import { ContractBillController } from "./contract-bill.controller";
import { CancelBillRowRemainderDto } from "./dto/contract-bill.dto";

describe("ContractBillController", () => {
  it("keeps only remainder cancellation after permanently retiring legacy row write routes", () => {
    for (const removed of ["addRow", "updateRow", "deleteRow", "reorderRows", "replaceRows"]) {
      expect(ContractBillController.prototype).not.toHaveProperty(removed);
    }
  });

  it("forwards the complete remainder-cancellation CAS coordinate", async () => {
    const service = { cancelRemainder: jest.fn().mockResolvedValue({ rows: [] }) };
    const controller = new ContractBillController(service as never);
    const user = { id: "user-1" } as AuthenticatedUser;
    const input = Object.assign(new CancelBillRowRemainderDto(), {
      expectedBillRevision: 7,
      expectedDraftRevision: 12,
      expectedOccupancyToken: "a".repeat(64),
      reason: "现场范围核减"
    });

    await expect(controller.cancelRemainder(
      "bill-1",
      "row/key",
      user,
      "lease-token",
      input
    ))
      .resolves.toEqual({ rows: [] });
    expect(service.cancelRemainder).toHaveBeenCalledWith(
      "bill-1",
      "row/key",
      user.id,
      "lease-token",
      input
    );
  });

  it("requires contract.create for remainder cancellation", () => {
    expect(Reflect.getMetadata(
      REQUIRED_PROJECT_ACTION_KEY,
      ContractBillController.prototype.cancelRemainder
    )).toBe("contract.create");
  });

  it("validates remainder-cancellation revisions, token, reason, and field whitelist", async () => {
    const pipe = createApiValidationPipe();
    const metadata = {
      type: "body" as const,
      metatype: CancelBillRowRemainderDto,
      data: undefined
    };
    const valid = {
      expectedBillRevision: 7,
      expectedDraftRevision: 12,
      expectedOccupancyToken: "a".repeat(64),
      reason: "现场范围核减"
    };

    await expect(pipe.transform(valid, metadata)).resolves.toEqual(valid);
    for (const invalid of [
      { ...valid, expectedBillRevision: 0 },
      { ...valid, expectedDraftRevision: 1.5 },
      { ...valid, expectedOccupancyToken: "not-a-sha" },
      { ...valid, reason: "   " },
      { ...valid, reason: "原".repeat(501) },
      { ...valid, unexpected: true }
    ]) {
      await expect(pipe.transform(invalid, metadata)).rejects.toThrow();
    }
  });
});
