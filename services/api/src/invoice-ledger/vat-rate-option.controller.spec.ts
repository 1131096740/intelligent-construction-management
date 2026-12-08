import "reflect-metadata";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { VatRateOptionController } from "./vat-rate-option.controller";

describe("VatRateOptionController", () => {
  it("exposes only the read-only GET surface after permanently removing retired write routes", () => {
    expect(Reflect.getMetadata(PATH_METADATA, VatRateOptionController)).toBe(
      "vat-rate-options"
    );
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        VatRateOptionController.prototype.listEnabled
      )
    ).toBe(RequestMethod.GET);

    const controllerSource = readFileSync(
      join(__dirname, "vat-rate-option.controller.ts"),
      "utf8"
    );
    expect(controllerSource).not.toMatch(/\b(Post|Patch|Put|Delete)\b/u);
    for (const removed of ["create", "update", "remove", "delete"]) {
      expect(VatRateOptionController.prototype).not.toHaveProperty(removed);
    }
  });

  it("keeps listEnabled readable for authenticated users and delegates to the service", async () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_POSITIONS_KEY,
        VatRateOptionController.prototype.listEnabled
      )
    ).toBeUndefined();

    const service = { listEnabled: jest.fn().mockResolvedValue([]) };
    const controller = new VatRateOptionController(service as never);

    await controller.listEnabled();

    expect(service.listEnabled).toHaveBeenCalledWith();
  });
});
