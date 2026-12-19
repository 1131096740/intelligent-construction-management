import "reflect-metadata";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";
import { SERVICE_SCOPED_AUTH_KEY } from "../auth/decorators/service-scoped-auth.decorator";
import { createApiValidationPipe } from "../validation/api-validation";
import { BusinessPartyController } from "./business-party.controller";
import {
  BusinessPartyCreateIntentDto,
  UpdateBusinessPartyDto,
  UpdateBusinessPartyStatusDto
} from "./dto/business-party.dto";

describe("BusinessPartyController creation-result recovery", () => {
  it("keeps the read-only recovery route behind the company create capability", () => {
    expect(Reflect.getMetadata(
      REQUIRED_PROJECT_ACTION_KEY,
      BusinessPartyController.prototype.creationResult
    )).toBe("business_party.create");
  });

  it("serves createCapability as a service-scoped probe while keeping write and maintenance routes strictly guarded", () => {
    expect(Reflect.getMetadata(
      REQUIRED_PROJECT_ACTION_KEY,
      BusinessPartyController.prototype.createCapability
    )).toBeUndefined();
    expect(Reflect.getMetadata(
      SERVICE_SCOPED_AUTH_KEY,
      BusinessPartyController.prototype.createCapability
    )).toBeTruthy();
    for (const method of ["create", "maintenanceCapability", "updateStatus", "createVersion"] as const) {
      expect(Reflect.getMetadata(
        REQUIRED_PROJECT_ACTION_KEY,
        BusinessPartyController.prototype[method]
      )).toBe("business_party.create");
    }
  });

  it("binds recovery lookup to the authenticated actor", async () => {
    const businessParties = {
      getCreationResult: jest.fn().mockResolvedValue({
        status: "completed",
        partyId: "party-1"
      })
    };
    const controller = new BusinessPartyController(businessParties as never);

    await expect(controller.creationResult(
      "11111111-1111-4111-8111-111111111111",
      "a".repeat(64),
      { id: "staff-1" } as never
    )).resolves.toEqual({ status: "completed", partyId: "party-1" });
    expect(businessParties.getCreationResult).toHaveBeenCalledWith(
      "staff-1",
      "11111111-1111-4111-8111-111111111111",
      "a".repeat(64)
    );
  });

  it("passes the authenticated user id to list and get", async () => {
    const businessParties = {
      list: jest.fn().mockResolvedValue([]),
      get: jest.fn().mockResolvedValue({ party: { id: "party-1" }, versions: [] })
    };
    const controller = new BusinessPartyController(businessParties as never);

    await controller.list({ id: "user-1" } as never, "供应商", "supplier");
    await controller.get("party-1", { id: "user-1" } as never);

    expect(businessParties.list).toHaveBeenCalledWith("供应商", "supplier", "user-1");
    expect(businessParties.get).toHaveBeenCalledWith("party-1", "user-1");
  });

  it("emits runtime DTO classes and rejects unknown properties via ValidationPipe", async () => {
    const createParams = Reflect.getMetadata(
      "design:paramtypes",
      BusinessPartyController.prototype,
      "create"
    );
    const statusParams = Reflect.getMetadata(
      "design:paramtypes",
      BusinessPartyController.prototype,
      "updateStatus"
    );
    const versionParams = Reflect.getMetadata(
      "design:paramtypes",
      BusinessPartyController.prototype,
      "createVersion"
    );
    expect(createParams[0]).toBe(BusinessPartyCreateIntentDto);
    expect(statusParams[2]).toBe(UpdateBusinessPartyStatusDto);
    expect(versionParams[1]).toBe(UpdateBusinessPartyDto);

    const pipe = createApiValidationPipe();
    await expect(
      pipe.transform(
        { expectedVersionNo: 1, name: "测试单位", evilInjectedField: "hack" },
        { type: "body", metatype: UpdateBusinessPartyDto }
      )
    ).rejects.toThrow();
  });
});
