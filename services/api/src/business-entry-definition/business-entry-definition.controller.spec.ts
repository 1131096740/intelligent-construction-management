import { Reflector } from "@nestjs/core";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";
import { BusinessEntryDefinitionController } from "./business-entry-definition.controller";

describe("BusinessEntryDefinitionController", () => {
  it("does not pin any unified-entry route to the project operating-profile action", () => {
    const reflector = new Reflector();

    for (const handler of [
      BusinessEntryDefinitionController.prototype.getSceneDefinition,
      BusinessEntryDefinitionController.prototype.validateDraft,
      BusinessEntryDefinitionController.prototype.freezeSubmissionSnapshot
    ]) {
      expect(reflector.get(
        REQUIRED_PROJECT_ACTION_KEY,
        handler
      )).toBeUndefined();
    }
  });

  it("passes a global target without inventing a project scope", async () => {
    const definitions = {
      getSceneDefinitionForOperation: jest.fn().mockResolvedValue({ key: "company_profile" }),
      validateDraft: jest.fn().mockResolvedValue({ valid: true }),
      freezeSubmissionSnapshot: jest.fn().mockResolvedValue({ sceneKey: "company_profile" })
    };
    const controller = new BusinessEntryDefinitionController(definitions as never);
    const user = { id: "user-1" } as never;
    const target = {
      definitionVersion: 1,
      target: { entityType: "company_entity", entityId: "company-1" },
      values: { name: "我方公司" }
    };

    await controller.getSceneDefinition(
      "company_profile",
      undefined,
      "edit",
      "company_entity",
      "company-1",
      undefined,
      user
    );
    await controller.validateDraft("company_profile", undefined, target, user);
    await controller.freezeSubmissionSnapshot("company_profile", undefined, target, user);

    expect(definitions.getSceneDefinitionForOperation).toHaveBeenCalledWith(
      "company_profile",
      undefined,
      "user-1",
      "edit",
      { entityType: "company_entity", entityId: "company-1" }
    );
    expect(definitions.validateDraft).toHaveBeenCalledWith(
      "company_profile",
      undefined,
      "user-1",
      target
    );
    expect(definitions.freezeSubmissionSnapshot).toHaveBeenCalledWith(
      "company_profile",
      undefined,
      "user-1",
      target
    );
  });

  it("fixes business-party preparation to guarded server-owned scene semantics", async () => {
    const definitions = {
      issueBusinessPartyDefinitionProbe: jest.fn().mockResolvedValue({ createTarget: "probe" }),
      issueBusinessPartySubmissionTarget: jest.fn().mockResolvedValue({ createTarget: "submission" }),
      validateDraft: jest.fn().mockResolvedValue({ valid: true, errors: [] })
    };
    const controller = new BusinessEntryDefinitionController(definitions as never);
    const user = { id: "contract-user" } as never;

    await controller.issueBusinessPartyDefinitionProbe(
      { idempotencyKey: "55555555-5555-4555-8555-555555555555", fingerprint: "c".repeat(64) },
      user
    );
    await controller.issueBusinessPartySubmissionTarget(
      {
        probe: "probe",
        idempotencyKey: "55555555-5555-4555-8555-555555555555",
        fingerprint: "c".repeat(64)
      },
      user
    );
    await controller.validateBusinessPartyDraft(
      {
        definitionVersion: 1,
        target: { entityType: "business_party", createTarget: "submission" },
        values: { name: "受控单位" },
        operation: "import"
      },
      user
    );

    expect(definitions.issueBusinessPartyDefinitionProbe).toHaveBeenCalledWith(
      "contract-user",
      { idempotencyKey: "55555555-5555-4555-8555-555555555555", fingerprint: "c".repeat(64) }
    );
    expect(definitions.issueBusinessPartySubmissionTarget).toHaveBeenCalledWith(
      "contract-user",
      expect.objectContaining({ probe: "probe" })
    );
    expect(definitions.validateDraft).toHaveBeenCalledWith(
      "business_party",
      undefined,
      "contract-user",
      expect.objectContaining({ operation: "edit" })
    );
    for (const handler of [
      BusinessEntryDefinitionController.prototype.issueBusinessPartyDefinitionProbe,
      BusinessEntryDefinitionController.prototype.issueBusinessPartySubmissionTarget,
      BusinessEntryDefinitionController.prototype.validateBusinessPartyDraft
    ]) {
      expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler)).toBe(
        "business_party.create"
      );
    }
  });
});
