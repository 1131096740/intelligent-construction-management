import { GoneException } from "@nestjs/common";
import { ActualPurchaseBatchController } from "./actual-purchase-batch.controller";

describe("ActualPurchaseBatchController", () => {
  const actor = { id: "user-1", name: "经办人", phone: null } as never;

  it("seals all write routes with 410 GoneException without calling the service", () => {
    const service = {
      create: jest.fn(),
      list: jest.fn(),
      detail: jest.fn(),
      update: jest.fn(),
      createSpotPayment: jest.fn(),
      requestCorrection: jest.fn(),
      confirmCorrection: jest.fn(),
      withdrawCorrection: jest.fn(),
      updateCorrectionDraft: jest.fn(),
      resubmitCorrection: jest.fn(),
      abandonCorrection: jest.fn(),
      recordRefund: jest.fn()
    };
    const controller = new ActualPurchaseBatchController(service as never);

    const writeCalls: Array<[string, () => unknown]> = [
      ["create", () => controller.create(actor, {} as never)],
      ["update", () => controller.update(actor, "batch-1", {} as never)],
      ["createSpotPayment", () => controller.createSpotPayment(actor, "batch-1", {} as never)],
      ["requestCorrection", () => controller.requestCorrection(actor, "batch-1", {} as never)],
      ["confirmCorrection", () => controller.confirmCorrection(actor, "batch-1", "corr-1", {} as never)],
      ["withdrawCorrection", () => controller.withdrawCorrection(actor, "batch-1", "corr-1", {} as never)],
      ["updateCorrectionDraft", () => controller.updateCorrectionDraft(actor, "batch-1", "corr-1", {} as never)],
      ["resubmitCorrection", () => controller.resubmitCorrection(actor, "batch-1", "corr-1", {} as never)],
      ["abandonCorrection", () => controller.abandonCorrection(actor, "batch-1", "corr-1", {} as never)],
      ["recordRefund", () => controller.recordRefund(actor, "batch-1", {} as never)]
    ];

    for (const [name, invoke] of writeCalls) {
      let caught: unknown;
      try {
        invoke();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(GoneException);
      expect((caught as GoneException).getStatus()).toBe(410);
      expect(service[name as keyof typeof service]).not.toHaveBeenCalled();
    }
  });

  it("keeps read-only list and detail routes active for historical compatibility", () => {
    const service = {
      list: jest.fn().mockReturnValue(["batch-1"]),
      detail: jest.fn().mockReturnValue({ id: "batch-1" })
    };
    const controller = new ActualPurchaseBatchController(service as never);

    expect(controller.list(actor, "proc-1", "general")).toEqual(["batch-1"]);
    expect(service.list).toHaveBeenCalledWith("user-1", { procurementId: "proc-1", kind: "general" });

    expect(controller.detail(actor, "batch-1")).toEqual({ id: "batch-1" });
    expect(service.detail).toHaveBeenCalledWith("user-1", "batch-1");
  });
});
