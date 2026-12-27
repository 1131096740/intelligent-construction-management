import { describe, expect, it } from "vitest";
import { createBusinessEntryDefinitionRegistry } from "./business-entry-definition";
import {
  OPERATING_TAKEOVER_SCENE_DEFINITIONS,
  OPERATING_TAKEOVER_SCENE_KEYS
} from "./operating-takeover";
import { ACTION_REQUIRED_ROLES } from "./permissions";

describe("operating takeover scene catalog", () => {
  it("freezes the twelve business templates and the combined workbook contract", () => {
    expect(OPERATING_TAKEOVER_SCENE_DEFINITIONS).toHaveLength(12);
    expect(OPERATING_TAKEOVER_SCENE_KEYS).toHaveLength(12);

    for (const scene of OPERATING_TAKEOVER_SCENE_DEFINITIONS) {
      expect(scene.entityType).toBe("operating_takeover_row");
      expect(scene.name).not.toMatch(/ID|id|键|JSON|版本/u);
      expect(scene.fields.length).toBeGreaterThan(0);
      expect(scene.fields.every((field) => field.excel.column === field.label)).toBe(true);
      expect(scene.fields.some((field) => /附件|file|File|ID|id|键/u.test(field.label))).toBe(false);
      expect(scene.fields.some((field) => field.key === "attachmentFileName")).toBe(false);
      expect(scene.fields.some((field) => field.key === "evidenceLevel" || field.label === "证据等级")).toBe(false);
      expect(scene.rules.some((rule) => rule.key === "c_level_is_gap_only")).toBe(false);
    }
  });

  it("keeps finance-only facts separate from contract-side confirmations", () => {
    const expense = OPERATING_TAKEOVER_SCENE_DEFINITIONS.find(
      (scene) => scene.key === "historical_expense"
    );
    const downstreamPayment = OPERATING_TAKEOVER_SCENE_DEFINITIONS.find(
      (scene) => scene.key === "construction_enterprise_downstream_payment"
    );

    expect(expense?.requiredProfessions).toEqual(["finance"]);
    expect(downstreamPayment?.requiredProfessions).toEqual(["contract", "finance"]);

    const companyPayment = OPERATING_TAKEOVER_SCENE_DEFINITIONS.find(
      (scene) => scene.key === "construction_enterprise_company_payment"
    );
    expect(companyPayment?.defaultFactKind).toBe("fund_movement");
  });

  it("derives view from operating_takeover.read and edit/import strictly from operating_takeover.manage without accountant write leakage", () => {
    const expense = OPERATING_TAKEOVER_SCENE_DEFINITIONS.find((scene) => scene.key === "historical_expense");
    const settlement = OPERATING_TAKEOVER_SCENE_DEFINITIONS.find((scene) => scene.key === "owner_settlement");
    const amount = expense?.fields.find((field) => field.key === "amountYuan");

    expect(expense?.permissions?.view).toEqual(["finance_accountant", "finance_director", "chairman"]);
    expect(expense?.permissions?.export).toEqual(["finance_accountant", "finance_director", "chairman"]);
    expect(expense?.permissions?.edit).toEqual(["finance_director"]);
    expect(expense?.permissions?.import).toEqual(["finance_director"]);

    expect(settlement?.permissions?.view).toEqual(ACTION_REQUIRED_ROLES["operating_takeover.read"]);
    expect(settlement?.permissions?.export).toEqual(ACTION_REQUIRED_ROLES["operating_takeover.read"]);
    expect(settlement?.permissions?.edit).toEqual(ACTION_REQUIRED_ROLES["operating_takeover.manage"]);
    expect(settlement?.permissions?.import).toEqual(ACTION_REQUIRED_ROLES["operating_takeover.manage"]);
    expect(amount?.permissions?.sensitive).toBeUndefined();

    const manageRoleSet = new Set(ACTION_REQUIRED_ROLES["operating_takeover.manage"]);
    const readRoleSet = new Set(ACTION_REQUIRED_ROLES["operating_takeover.read"]);
    const registry = createBusinessEntryDefinitionRegistry(OPERATING_TAKEOVER_SCENE_DEFINITIONS);

    for (const scene of OPERATING_TAKEOVER_SCENE_DEFINITIONS) {
      expect(scene.permissions?.edit?.every((role) => manageRoleSet.has(role))).toBe(true);
      expect(scene.permissions?.import?.every((role) => manageRoleSet.has(role))).toBe(true);
      expect(scene.permissions?.view?.every((role) => readRoleSet.has(role))).toBe(true);
      expect(scene.permissions?.edit).not.toContain("finance_accountant");
      expect(scene.permissions?.import).not.toContain("finance_accountant");
      expect(scene.permissions?.edit).not.toContain("chairman");
      expect(scene.permissions?.import).not.toContain("chairman");
      expect(scene.permissions?.view).toContain("finance_accountant");
      expect(scene.permissions?.view).toContain("chairman");

      for (const field of scene.fields) {
        expect(field.permissions.edit).toEqual(scene.permissions?.edit);
        expect(field.permissions.import).toEqual(scene.permissions?.import);
        expect(field.permissions.view).toEqual(scene.permissions?.view);
      }

      // finance_accountant & chairman retain read-only view, but are denied edit/import
      expect(registry.getSceneDefinitionForRoles(scene.key, ["finance_accountant"], "view").fields.length).toBe(
        scene.fields.length
      );
      expect(registry.getSceneDefinitionForRoles(scene.key, ["chairman"], "view").fields.length).toBe(
        scene.fields.length
      );
      expect(() => registry.getSceneDefinitionForRoles(scene.key, ["finance_accountant"], "edit")).toThrow(
        "当前岗位无权查看该业务场景"
      );
      expect(() => registry.getSceneDefinitionForRoles(scene.key, ["finance_accountant"], "import")).toThrow(
        "当前岗位无权查看该业务场景"
      );
      expect(() => registry.getSceneDefinitionForRoles(scene.key, ["chairman"], "edit")).toThrow(
        "当前岗位无权查看该业务场景"
      );
      // finance_director is authorized to edit/import every takeover scene
      expect(registry.getSceneDefinitionForRoles(scene.key, ["finance_director"], "edit").fields.length).toBe(
        scene.fields.length
      );
      expect(registry.getSceneDefinitionForRoles(scene.key, ["finance_director"], "import").fields.length).toBe(
        scene.fields.length
      );
    }

    // Validate draft rejects finance_accountant edit/import fail-closed
    const validation = registry.validateDraft(
      {
        sceneKey: "historical_expense",
        definitionVersion: 1,
        target: { entityType: "operating_takeover_row", entityId: "proj-1" },
        values: {
          businessRef: "EXP-1",
          occurredAt: "2026-08-16",
          amountYuan: "100.00",
          counterpartyName: "供应商甲",
          costCategoryCode: "material",
          sourceDescription: "原始凭据"
        }
      },
      ["finance_accountant"],
      "edit"
    );
    expect(validation.valid).toBe(false);
    expect(validation.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "permission_denied" })])
    );
  });
});
