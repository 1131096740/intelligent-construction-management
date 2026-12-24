import {
  ACTION_REQUIRED_ROLES,
  OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  BUSINESS_ENTRY_ACCESS_REGISTRY,
  BUSINESS_ENTRY_DEFINITION_REGISTRY,
  BUSINESS_ENTRY_SCENE_ACCESS_POLICIES,
  BUSINESS_ENTRY_SCENE_DEFINITIONS
} from "./business-entry-definition.scene-registry";
import { BUSINESS_ENTRY_TRANSACTION_SCENE_POLICIES } from "./business-entry-transaction-scene-registry";

const POL19P3_SCENES = [
  "department",
  "organization_user",
  "user_role_assignment_command",
  "company_entity",
  "business_party",
  "contract_business_template",
  "contract_layout_template_version",
  "standard_clause_version",
  "settlement_template_version",
  "user_self_profile"
] as const;

describe("POL-19P3 explicit scene contract", () => {
  it("registers the construction-enterprise upstream fund entry with exact payment routing fields", () => {
    const definition = BUSINESS_ENTRY_SCENE_DEFINITIONS.find(
      (scene) => scene.key === "project_upstream_fund_fact"
    );

    expect(definition).toMatchObject({
      entityType: "project_upstream_fund_fact",
      version: 1
    });
    expect(definition?.fields.map((field) => field.key)).toEqual([
      "factType",
      "basisType",
      "occurredAt",
      "amountYuan",
      "counterpartyName",
      "companyEntityId",
      "affiliateCompanyContractId",
      "affiliateSettlementFactId",
      "invoiceRecordId",
      "upstreamSettlementId",
      "deductionCategory",
      "description"
    ]);
    expect(
      definition?.fields.find((field) => field.key === "factType")?.options
    ).toEqual(
      expect.arrayContaining([
        { value: "owner_payment_to_affiliate", label: "业主向施工企业付款" },
        { value: "affiliate_remittance_to_company", label: "施工企业向我方拨款" },
        { value: "owner_payment_to_company", label: "业主向我方总包公司直接付款" }
      ])
    );
    expect(definition?.fields.find((field) => field.key === "companyEntityId")?.visibleWhen)
      .toEqual({
        fieldKey: "factType",
        operator: "in",
        value: ["affiliate_remittance_to_company", "owner_payment_to_company"]
      });
    for (const fieldKey of [
      "affiliateCompanyContractId",
      "affiliateSettlementFactId",
      "invoiceRecordId"
    ]) {
      expect(definition?.fields.find((field) => field.key === fieldKey)?.visibleWhen)
        .toEqual({ fieldKey: "factType", operator: "eq", value: "affiliate_remittance_to_company" });
    }
    expect(definition?.fields.find((field) => field.key === "companyEntityId")?.required).toBe(true);
    expect(definition?.fields.find((field) => field.key === "affiliateCompanyContractId")?.required).toBe(true);
    expect(definition?.fields.find((field) => field.key === "affiliateSettlementFactId")?.required).toBeFalsy();
    expect(definition?.fields.find((field) => field.key === "invoiceRecordId")?.required).toBeFalsy();
    expect(definition?.fields.find((field) => field.key === "upstreamSettlementId")?.visibleWhen)
      .toEqual({
        fieldKey: "factType",
        operator: "in",
        value: ["owner_payment_to_affiliate", "owner_payment_to_company"]
      });
    expect(BUSINESS_ENTRY_ACCESS_REGISTRY.get("project_upstream_fund_fact").permission)
      .toEqual({
        kind: "business_action",
        action: "project.upstream_fund_fact.record",
        roleScope: "project"
      });
  });

  it("syncs project_upstream_fund_fact field permissions with ACTION_REQUIRED_ROLES and keeps finance_accountant read-only", () => {
    const recordRoles = ACTION_REQUIRED_ROLES["project.upstream_fund_fact.record"];
    const definition = BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinition("project_upstream_fund_fact");

    expect(recordRoles).toHaveLength(8);
    expect(recordRoles).not.toContain("finance_accountant");
    for (const field of definition.fields) {
      expect(field.permissions.view).toEqual(OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS);
      expect(field.permissions.edit).toEqual(recordRoles);
      expect(field.permissions.import).toEqual(recordRoles);
    }

    const validDraft = {
      sceneKey: "project_upstream_fund_fact",
      definitionVersion: 1,
      target: { entityType: "project_upstream_fund_fact", entityId: "proj-1" },
      values: {
        factType: "owner_payment_to_affiliate",
        basisType: "written",
        occurredAt: "2026-10-01",
        amountYuan: "1000.00",
        counterpartyName: "建设单位甲"
      }
    };

    for (const role of recordRoles) {
      expect(
        BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinitionForRoles("project_upstream_fund_fact", [role], "view").fields
      ).toHaveLength(definition.fields.length);
      expect(
        BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinitionForRoles("project_upstream_fund_fact", [role], "edit").fields
      ).toHaveLength(definition.fields.length);
      expect(
        BUSINESS_ENTRY_DEFINITION_REGISTRY.validateDraft(validDraft, [role], "edit").valid
      ).toBe(true);
    }

    for (const readOnlyRole of ["finance_accountant", "chairman", "project_manager"] as readonly RoleKey[]) {
      expect(
        BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinitionForRoles("project_upstream_fund_fact", [readOnlyRole], "view").fields
      ).toHaveLength(definition.fields.length);
      expect(() =>
        BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinitionForRoles("project_upstream_fund_fact", [readOnlyRole], "edit")
      ).toThrow("当前岗位无权查看该业务场景");
      expect(() =>
        BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinitionForRoles("project_upstream_fund_fact", [readOnlyRole], "import")
      ).toThrow("当前岗位无权查看该业务场景");
      const draftCheck = BUSINESS_ENTRY_DEFINITION_REGISTRY.validateDraft(validDraft, [readOnlyRole], "edit");
      expect(draftCheck.valid).toBe(false);
      expect(draftCheck.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: "permission_denied" })])
      );
    }

    for (const deniedRole of ["super_admin", "employee"] as readonly RoleKey[]) {
      expect(() =>
        BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinitionForRoles("project_upstream_fund_fact", [deniedRole], "view")
      ).toThrow("当前岗位无权查看该业务场景");
      expect(() =>
        BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinitionForRoles("project_upstream_fund_fact", [deniedRole], "edit")
      ).toThrow("当前岗位无权查看该业务场景");
    }
  });

  it("discovers project creation and participant deactivation with explicit project policies", () => {
    for (const [sceneKey, entityType, keys] of [
      ["project_create", "project", ["code", "name"]],
      ["project_participating_company_deactivate", "project_participating_company", ["endedOn", "changeReason"]]
    ] as const) {
      const definition = BUSINESS_ENTRY_SCENE_DEFINITIONS.find((scene) => scene.key === sceneKey);
      expect(definition?.entityType).toBe(entityType);
      expect(definition?.fields.map((field) => field.key)).toEqual(keys);
      expect(BUSINESS_ENTRY_ACCESS_REGISTRY.get(sceneKey).target).toMatchObject({ scope: "project", entityType });
    }
  });

  it("registers the two zero-purchase application scenes with exact quantity and project create authority", () => {
    const application = BUSINESS_ENTRY_SCENE_DEFINITIONS.find((item) => item.key === "spot_procurement.application");
    const line = BUSINESS_ENTRY_SCENE_DEFINITIONS.find((item) => item.key === "spot_procurement.application_line");

    expect(application).toMatchObject({ entityType: "spot_procurement_version", version: 1 });
    expect(application?.fields.map((field) => field.key)).toEqual([
      "applicationDepartment", "applicationName", "requestedArrivalAt", "reason", "note"
    ]);
    expect(line).toMatchObject({ entityType: "spot_procurement_line", version: 1 });
    expect(line?.fields.map((field) => field.key)).toEqual([
      "materialName", "specification", "unit", "quantity", "note"
    ]);
    expect(line?.fields.find((field) => field.key === "quantity")).toMatchObject({
      type: "number",
      precision: 2,
      exactDecimalString: {
        sign: "nonnegative",
        minimumExclusive: "0",
        maximumExclusive: "1000000000000000000"
      }
    });
    for (const sceneKey of ["spot_procurement.application", "spot_procurement.application_line"]) {
      expect(BUSINESS_ENTRY_SCENE_ACCESS_POLICIES.find((item) => item.sceneKey === sceneKey)).toMatchObject({
        target: { scope: "project" },
        permission: { kind: "business_action", action: "spot_procurement.create", roleScope: "project" }
      });
      expect(BUSINESS_ENTRY_TRANSACTION_SCENE_POLICIES.find((item) => item.sceneKey === sceneKey)).toMatchObject({
        targetKind: "project_owned_entity",
        action: "spot_procurement.create"
      });
    }

    const createRoles = ACTION_REQUIRED_ROLES["spot_procurement.create"];
    expect(createRoles).toEqual(["material_staff", "material_director"]);
    for (const sceneKey of [
      "spot_procurement.application",
      "spot_procurement.application_line",
      "spot_procurement.request_v2",
      "spot_procurement.request_line_v2"
    ]) {
      const scene = BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinition(sceneKey);
      for (const field of scene.fields) {
        expect(field.permissions.view).toEqual(createRoles);
        expect(field.permissions.edit).toEqual(createRoles);
        expect(field.permissions.import).toEqual(createRoles);
      }
      for (const role of createRoles) {
        expect(
          BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinitionForRoles(sceneKey, [role], "edit").fields
        ).toHaveLength(scene.fields.length);
      }
      for (const deniedRole of ["finance_accountant", "project_manager", "employee", "super_admin"] as readonly RoleKey[]) {
        expect(() =>
          BUSINESS_ENTRY_DEFINITION_REGISTRY.getSceneDefinitionForRoles(sceneKey, [deniedRole], "edit")
        ).toThrow("当前岗位无权查看该业务场景");
      }
    }
  });

  it("allows historical spot procurement views but fails closed for stale or foreign edits", async () => {
    const application = BUSINESS_ENTRY_ACCESS_REGISTRY.get("spot_procurement.application");
    const line = BUSINESS_ENTRY_ACCESS_REGISTRY.get("spot_procurement.application_line");
    const prisma = {
      spotProcurementVersion: {
        findUnique: jest.fn().mockImplementation(({ where: { id } }) => Promise.resolve({
          status: id === "old-version" ? "approved" : "draft",
          procurementId: "procurement-1"
        }))
      },
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "project-1",
          currentVersionId: "current-version",
          applicantUserId: "applicant-1",
          handlerUserId: "handler-1",
          status: "draft"
        })
      },
      spotProcurementLine: {
        findUnique: jest.fn().mockImplementation(({ where: { id } }) => Promise.resolve({
          versionId: id === "foreign-line" ? "foreign-version" : "current-version"
        }))
      }
    };
    const resolve = (
      policy: typeof application,
      entityId: string,
      operation: "view" | "edit",
      projectId = "project-1",
      actorUserId = "applicant-1"
    ) => policy.target.resolve!({
      target: { entityType: policy.target.entityType, entityId },
      projectId,
      actorUserId,
      operation,
      scene: policy.sceneKey,
      scope: "project",
      prisma: prisma as never
    });

    await expect(resolve(application, "old-version", "view")).resolves.toBe(true);
    await expect(resolve(application, "old-version", "edit")).resolves.toBe(false);
    await expect(resolve(application, "current-version", "edit", "project-2")).resolves.toBe(false);
    await expect(resolve(application, "current-version", "edit", "project-1", "other-1")).resolves.toBe(false);
    await expect(resolve(line, "line-1", "edit")).resolves.toBe(true);
    prisma.spotProcurement.findUnique.mockResolvedValueOnce({
      projectId: "project-2",
      currentVersionId: "foreign-version",
      applicantUserId: "applicant-1",
      handlerUserId: "handler-1",
      status: "draft"
    });
    await expect(resolve(line, "foreign-line", "edit")).resolves.toBe(false);
  });

  it("registers the approved scenes without a template wildcard", () => {
    const sceneKeys = BUSINESS_ENTRY_SCENE_DEFINITIONS.map((definition) => definition.key);

    expect(sceneKeys).toEqual(expect.arrayContaining(POL19P3_SCENES));
    expect(POL19P3_SCENES.every((sceneKey) => sceneKeys.includes(sceneKey))).toBe(true);
    expect(sceneKeys.some((sceneKey) => sceneKey === "template")).toBe(false);

    for (const sceneKey of POL19P3_SCENES) {
      const policy = BUSINESS_ENTRY_SCENE_ACCESS_POLICIES.find((item) => item.sceneKey === sceneKey);
      expect(policy?.target.scope).toBe("global");
      expect(policy?.target.entityType).toBe(
        BUSINESS_ENTRY_SCENE_DEFINITIONS.find((definition) => definition.key === sceneKey)?.entityType
      );
    }
  });

  it("uses authenticated_self for the user profile rather than a role wildcard", () => {
    const definition = BUSINESS_ENTRY_SCENE_DEFINITIONS.find(
      (item) => item.key === "user_self_profile"
    );
    expect(definition?.fields.map((field) => field.key)).toEqual(["name", "phone"]);
    expect(definition?.fields.every((field) =>
      field.permissions.view.includes("authenticated_self" as never) &&
      field.permissions.edit.includes("authenticated_self" as never)
    )).toBe(true);
    expect(BUSINESS_ENTRY_ACCESS_REGISTRY.get("user_self_profile").permission).toEqual({
      kind: "authenticated_self",
      roleScope: "global"
    });
  });

  it("rejects non-draft template targets for editable operations", async () => {
    const templateTargets = [
      ["contract_business_template", "contractBusinessTemplate"],
      ["contract_layout_template_version", "contractLayoutTemplateVersion"],
      ["standard_clause_version", "standardClauseVersion"],
      ["settlement_template_version", "settlementTemplateVersion"]
    ] as const;

    for (const [sceneKey, model] of templateTargets) {
      const policy = BUSINESS_ENTRY_SCENE_ACCESS_POLICIES.find((item) => item.sceneKey === sceneKey)!;
      const resolver = policy.target.resolve!;
      const findUnique = jest.fn().mockResolvedValue(null);
      const prisma = {
        [model]: {
          findUnique
        }
      };

      await expect(resolver({
        target: { entityType: policy.target.entityType, entityId: "target-1" },
        actorUserId: "actor-1",
        operation: "edit",
        scene: sceneKey,
        scope: "global",
        prisma: prisma as never
      })).resolves.toBe(false);
      expect(findUnique).toHaveBeenCalledWith({
        where: { id: "target-1", status: "draft" },
        select: { id: true }
      });
    }
  });

  it("registers the project_fund_plan.header_v1 and line_v1 scenes with payment_plan.create authority and editable target guards", async () => {
    const header = BUSINESS_ENTRY_SCENE_DEFINITIONS.find(
      (item) => item.key === "project_fund_plan.header_v1"
    );
    const line = BUSINESS_ENTRY_SCENE_DEFINITIONS.find(
      (item) => item.key === "project_fund_plan.line_v1"
    );

    expect(header).toMatchObject({ entityType: "payment_plan", version: 1 });
    expect(header?.fields.map((field) => field.key)).toEqual([
      "title",
      "periodType",
      "periodStartDate",
      "periodEndDate",
      "remark"
    ]);
    expect(header?.fields.every((field) => field.scope === "header")).toBe(true);

    expect(line).toMatchObject({ entityType: "payment_plan_item", version: 1 });
    expect(line?.fields.map((field) => field.key)).toEqual([
      "paymentSubjectType",
      "sourceType",
      "plannedPayerAccountScopeKey",
      "requestedAmountYuan",
      "paymentMatter",
      "amountCalculationExplanation",
      "remark"
    ]);
    expect(line?.fields.every((field) => field.scope === "line")).toBe(true);
    expect(line?.fields.find((field) => field.key === "requestedAmountYuan")).toMatchObject({
      type: "money",
      precision: 2,
      exactDecimalString: {
        sign: "nonnegative",
        minimumExclusive: "0",
        maximumExclusive: "1000000000000000000"
      }
    });

    for (const sceneKey of ["project_fund_plan.header_v1", "project_fund_plan.line_v1"]) {
      expect(
        BUSINESS_ENTRY_SCENE_ACCESS_POLICIES.find((item) => item.sceneKey === sceneKey)
      ).toMatchObject({
        target: { scope: "project" },
        permission: {
          kind: "business_action",
          action: "payment_plan.create",
          roleScope: "effective"
        }
      });
      expect(
        BUSINESS_ENTRY_TRANSACTION_SCENE_POLICIES.find((item) => item.sceneKey === sceneKey)
      ).toMatchObject({
        targetKind: "project_owned_entity",
        action: "payment_plan.create"
      });
    }

    const headerTxPolicy = BUSINESS_ENTRY_TRANSACTION_SCENE_POLICIES.find(
      (item) => item.sceneKey === "project_fund_plan.header_v1"
    )!;
    const lineTxPolicy = BUSINESS_ENTRY_TRANSACTION_SCENE_POLICIES.find(
      (item) => item.sceneKey === "project_fund_plan.line_v1"
    )!;

    const editableTx = {
      paymentPlan: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "proj-1",
          createdByUserId: "user-1",
          status: "draft"
        })
      },
      paymentPlanItem: {
        findUnique: jest.fn().mockResolvedValue({ paymentPlanId: "plan-1" })
      }
    };
    await expect(
      headerTxPolicy.resolveOwnership({
        tx: editableTx as never,
        sceneKey: "project_fund_plan.header_v1",
        target: { projectId: "proj-1", entityType: "payment_plan", entityId: "plan-1" },
        actorUserId: "user-1",
        operation: "edit",
        action: "payment_plan.create",
        values: {}
      })
    ).resolves.toEqual([{ projectId: "proj-1" }]);
    await expect(
      lineTxPolicy.resolveOwnership({
        tx: editableTx as never,
        sceneKey: "project_fund_plan.line_v1",
        target: { projectId: "proj-1", entityType: "payment_plan_item", entityId: "item-1" },
        actorUserId: "user-1",
        operation: "edit",
        action: "payment_plan.create",
        values: {}
      })
    ).resolves.toEqual([{ projectId: "proj-1" }]);

    // Rejects in_approval plan or non-owner actor fail-closed
    const lockedTx = {
      paymentPlan: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "proj-1",
          createdByUserId: "user-1",
          status: "in_approval"
        })
      }
    };
    await expect(
      headerTxPolicy.resolveOwnership({
        tx: lockedTx as never,
        sceneKey: "project_fund_plan.header_v1",
        target: { projectId: "proj-1", entityType: "payment_plan", entityId: "plan-1" },
        actorUserId: "user-1",
        operation: "edit",
        action: "payment_plan.create",
        values: {}
      })
    ).resolves.toEqual([]);
  });
});
