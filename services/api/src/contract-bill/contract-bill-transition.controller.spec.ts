import { ContractBillTransitionController } from "./contract-bill-transition.controller";

describe("ContractBillTransitionController retired writes", () => {
  it.each(["save", "confirm", "discard"])(
    "permanently removed retired write handler %s",
    (handler) => {
      expect(ContractBillTransitionController.prototype).not.toHaveProperty(handler);
    }
  );
});
