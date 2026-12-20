import "reflect-metadata";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { InvoiceLedgerController } from "./invoice-ledger.controller";

describe("InvoiceLedgerController", () => {
  it("retains only the three read-only global invoice GET routes", () => {
    const retainedRoutes: Array<[keyof InvoiceLedgerController, string]> = [
      ["globalInvoiceCapabilities", "global-invoices/capabilities"],
      ["listGlobalInvoices", "global-invoices"],
      ["listGlobalInvoiceEvidenceRepairImpacts", "invoice-evidence-repair-impacts"]
    ];

    for (const [method, path] of retainedRoutes) {
      expect(
        Reflect.getMetadata(METHOD_METADATA, InvoiceLedgerController.prototype[method])
      ).toBe(RequestMethod.GET);
      expect(
        Reflect.getMetadata(PATH_METADATA, InvoiceLedgerController.prototype[method])
      ).toBe(path);
    }

    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, InvoiceLedgerController.prototype.listGlobalInvoices)
    ).toEqual(["finance_accountant", "finance_director", "chairman"]);
    expect(
      Reflect.getMetadata(
        REQUIRED_POSITIONS_KEY,
        InvoiceLedgerController.prototype.listGlobalInvoiceEvidenceRepairImpacts
      )
    ).toEqual(["finance_accountant", "finance_director", "chairman"]);
  });

  it("permanently removes all 13 retired invoice write handlers", () => {
    for (const retiredMethod of [
      "createProcurementInvoice",
      "createGlobalInvoice",
      "createRedGlobalInvoice",
      "createReissueGlobalInvoice",
      "voidGlobalInvoice",
      "createClearingAllocation",
      "reverseClearingAllocation",
      "resolveEvidenceRepairImpact",
      "reverseAllocation",
      "createNoInvoiceConfirmation",
      "reviewNoInvoiceConfirmation",
      "createInvoiceException",
      "reviewInvoiceException"
    ]) {
      expect(InvoiceLedgerController.prototype).not.toHaveProperty(retiredMethod);
    }
  });

  it("forwards the authenticated user id for retained reads", async () => {
    const service = {
      globalInvoiceCapabilities: jest.fn().mockResolvedValue({ canManage: false }),
      listGlobalInvoices: jest.fn().mockResolvedValue({ items: [] }),
      listGlobalInvoiceEvidenceRepairImpacts: jest.fn().mockResolvedValue({ items: [] })
    };
    const controller = new InvoiceLedgerController(service as never);
    const user = { id: "actor-1", positions: ["finance_director"] } as never;

    await controller.globalInvoiceCapabilities(user);
    await controller.listGlobalInvoices(user);
    await controller.listGlobalInvoiceEvidenceRepairImpacts(user);

    expect(service.globalInvoiceCapabilities).toHaveBeenCalledWith("actor-1");
    expect(service.listGlobalInvoices).toHaveBeenCalledWith("actor-1");
    expect(service.listGlobalInvoiceEvidenceRepairImpacts).toHaveBeenCalledWith("actor-1");
  });
});
