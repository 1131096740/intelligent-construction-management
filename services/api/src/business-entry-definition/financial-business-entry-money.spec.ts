import { ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { ACTION_REQUIRED_ROLES, createBusinessEntryDefinitionRegistry, type RoleKey } from "@jiangkong/shared-domain";
import { paymentApprovalAmountEntryValues, PAYMENT_APPROVAL_AMOUNT_ENTRY_DEFINITION } from "../payment/payment-approval-amount-business-entry-definition";
import {
  PAYMENT_REQUEST_ENTRY_DEFINITION,
  paymentRequestEntryDefinition,
  paymentRequestEntryValues
} from "../payment/payment-request-business-entry-definition";
import { PAYMENT_REQUEST_ENTRY_POLICY } from "../payment/payment-request-business-entry-policy";
import { settlementBasicEntryDefinition, settlementBasicEntryValues } from "../settlement/settlement-business-entry-definition";
import { settlementLineEntryDefinition, settlementLineEntryValues } from "../settlement/settlement-line-business-entry-definition";
import { canonicalSettlementLine } from "../settlement/settlement-line-calculator";
import { BusinessEntryTransactionService } from "./business-entry-transaction.service";
import { createBusinessEntryTransactionSceneRegistry } from "./business-entry-transaction-scene-registry";

const target = (entityType: string) => ({ projectId: "project-1", entityType, entityId: `${entityType}-1` });
const valid = (definition: Parameters<typeof createBusinessEntryDefinitionRegistry>[0][number], values: Record<string, unknown>, roles: RoleKey[]) =>
  createBusinessEntryDefinitionRegistry([definition]).validateDraft({
    sceneKey: definition.key, definitionVersion: definition.version, target: target(definition.entityType), expectedRevision: 0, values
  }, roles).valid;

describe("financial business-entry money values", () => {
  it("keeps payment request and approval amounts above one thousand yuan validator-safe", () => {
    const facts = { code: "FK-1", sourceType: "settlement", paymentSubjectType: "our_company", settlementId: "settlement-1",
      contractId: "contract-1", contractVersionId: "version-1", paymentTermsVersionId: "terms-1", paymentTermsStageId: null,
      paymentMatter: null, amountCalculationExplanation: null, requestedAmountCents: 500000n };
    expect(valid(paymentRequestEntryDefinition(facts), paymentRequestEntryValues(facts), ["contract_staff"])).toBe(true);
    expect(valid(PAYMENT_APPROVAL_AMOUNT_ENTRY_DEFINITION, paymentApprovalAmountEntryValues(500000n), ["finance_director"])).toBe(true);
  });

  it("syncs paymentRequestEntryDefinition permissions with ACTION_REQUIRED_ROLES['payment.create'] for settlement and signed_settlement", () => {
    const allowedRoles = [
      "contract_staff",
      "contract_director",
      "project_manager",
      "comprehensive_director",
      "comprehensive_staff",
      "material_staff",
      "material_director",
      "engineering_director"
    ] as const satisfies readonly RoleKey[];
    const deniedRoles = [
      "employee",
      "finance_staff",
      "finance_accountant",
      "finance_director",
      "budget_staff",
      "super_admin"
    ] as const satisfies readonly RoleKey[];

    expect(ACTION_REQUIRED_ROLES["payment.create"]).toEqual(allowedRoles);
    for (const entryField of PAYMENT_REQUEST_ENTRY_DEFINITION.fields) {
      expect(entryField.permissions.view).toEqual(ACTION_REQUIRED_ROLES["payment.create"]);
      expect(entryField.permissions.edit).toEqual(ACTION_REQUIRED_ROLES["payment.create"]);
    }

    const settlementFacts = {
      code: "FK-2026-101",
      sourceType: "settlement",
      paymentSubjectType: "our_company",
      settlementId: "settlement-1",
      signedSettlementId: null,
      contractId: "contract-1",
      contractVersionId: "version-1",
      paymentTermsVersionId: "terms-1",
      paymentTermsStageId: null,
      paymentMatter: "进度结算付款",
      amountCalculationExplanation: "按已生效结算申请",
      requestedAmountCents: 500000n
    };
    const signedSettlementFacts = {
      code: "FK-2026-102",
      sourceType: "signed_settlement",
      paymentSubjectType: "our_company",
      settlementId: null,
      signedSettlementId: "signed-settlement-1",
      contractId: "contract-1",
      contractVersionId: "version-1",
      paymentTermsVersionId: "terms-1",
      paymentTermsStageId: null,
      paymentMatter: "已签结算付款",
      amountCalculationExplanation: "按最近确认一期已签结算申请",
      requestedAmountCents: 680000n
    };

    for (const facts of [settlementFacts, signedSettlementFacts]) {
      const definition = paymentRequestEntryDefinition(facts);
      const values = paymentRequestEntryValues(facts);
      for (const role of allowedRoles) {
        expect(valid(definition, values, [role])).toBe(true);
      }
      for (const role of deniedRoles) {
        expect(valid(definition, values, [role])).toBe(false);
      }
    }
  });

  it("freezes payment_request transaction snapshots via PAYMENT_REQUEST_ENTRY_POLICY for newly authorized roles while enforcing project scoping", async () => {
    const payment = {
      id: "payment-1",
      projectId: "project-1",
      code: "FK-2026-201",
      sourceType: "settlement",
      paymentSubjectType: "our_company",
      settlementId: "settlement-1",
      signedSettlementId: null,
      contractId: "contract-1",
      contractVersionId: "version-1",
      paymentTermsVersionId: "terms-1",
      paymentTermsStageId: null,
      paymentMatter: "进度款申请",
      amountCalculationExplanation: "按已生效结算申请",
      requestedAmountCents: 120000n
    };
    const makeTx = (opts: { globalRoles?: RoleKey[]; projectRoles?: RoleKey[] }) => {
      const globalPos = (opts.globalRoles ?? []).map((role) => ({
        positionId: `pos-${role}`,
        projectId: null as string | null
      }));
      const positions = (opts.globalRoles ?? []).map((role) => ({
        id: `pos-${role}`,
        key: role
      }));
      return {
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([{ projectId: payment.projectId }]),
          findUnique: jest.fn().mockResolvedValue(payment)
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({ applicantUserId: "actor-1" })
        },
        userPosition: {
          findMany: jest.fn(({ where }: { where: { projectId: string | null } }) =>
            Promise.resolve(where.projectId === null ? globalPos : [])
          )
        },
        projectMember: {
          findMany: jest.fn(({ where }: { where: { projectId: string } }) =>
            Promise.resolve(
              where.projectId === payment.projectId
                ? (opts.projectRoles ?? []).map((positionKey) => ({ positionKey }))
                : []
            )
          )
        },
        position: {
          findMany: jest.fn().mockResolvedValue(positions)
        }
      } as unknown as Prisma.TransactionClient;
    };
    const snapshots = {
      saveStandalone: jest.fn(),
      saveInTransaction: jest.fn().mockImplementation(
        async (_tx, _projectId, _actorUserId, snapshot) => snapshot
      )
    };
    const txService = new BusinessEntryTransactionService(
      createBusinessEntryDefinitionRegistry([PAYMENT_REQUEST_ENTRY_DEFINITION]),
      createBusinessEntryTransactionSceneRegistry([PAYMENT_REQUEST_ENTRY_POLICY]),
      snapshots
    );
    const payload = {
      sceneKey: PAYMENT_REQUEST_ENTRY_DEFINITION.key,
      definitionVersion: PAYMENT_REQUEST_ENTRY_DEFINITION.version,
      target: { projectId: payment.projectId, entityType: "payment_request", entityId: payment.id },
      expectedRevision: 0,
      values: paymentRequestEntryValues(payment)
    };

    for (const globalRole of ["comprehensive_director", "comprehensive_staff", "material_director"] as const) {
      await expect(
        txService.freezeSubmissionSnapshotInTransaction(
          makeTx({ globalRoles: [globalRole] }),
          "actor-1",
          payload,
          "2026-12-24T00:00:00.000Z"
        )
      ).resolves.toMatchObject({ sceneKey: "payment_request", definitionVersion: 1 });
    }
    for (const projectRole of ["material_staff", "engineering_director"] as const) {
      await expect(
        txService.freezeSubmissionSnapshotInTransaction(
          makeTx({ projectRoles: [projectRole] }),
          "actor-1",
          payload,
          "2026-12-24T00:00:00.000Z"
        )
      ).resolves.toMatchObject({ sceneKey: "payment_request", definitionVersion: 1 });

      // Erroneous global-only assignment for project-scoped role must still fail closed.
      await expect(
        txService.freezeSubmissionSnapshotInTransaction(
          makeTx({ globalRoles: [projectRole], projectRoles: [] }),
          "actor-1",
          payload
        )
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    for (const deniedRole of ["employee", "finance_staff", "finance_accountant", "finance_director", "super_admin"] as const) {
      await expect(
        txService.freezeSubmissionSnapshotInTransaction(
          makeTx({ globalRoles: [deniedRole] }),
          "actor-1",
          payload
        )
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it("keeps settlement header and line amounts above one thousand yuan validator-safe", () => {
    const basicFacts = { contractVersionId: "version-1", settlementTemplateVersionId: "template-1", code: "JS-1",
      periodLabel: "2026-09", periodEnd: null, isFinal: false, finalDeclarationSnapshot: null,
      finalCumulativeAmountCents: 500000n, fieldReviewerUserId: null, fieldReviewerRoleKey: null };
    const basic = settlementBasicEntryValues(basicFacts);
    expect(valid(settlementBasicEntryDefinition(basicFacts), basic, ["contract_staff"])).toBe(true);
    const facts = { sourceType: "manual_adjustment", name: "调整", amountCents: 500000n };
    expect(valid(settlementLineEntryDefinition(facts), settlementLineEntryValues(facts), ["contract_staff"])).toBe(true);
  });

  it("accepts exact settlement quantity text without converting it to a JavaScript number", () => {
    const facts = { sourceType: "manual_adjustment", name: "调整", quantity: "2.5", amountCents: 500000n };
    const result = createBusinessEntryDefinitionRegistry([settlementLineEntryDefinition(facts)]).validateDraft({
      sceneKey: "settlement_line", definitionVersion: 2, target: target("settlement_line"), expectedRevision: 0,
      values: settlementLineEntryValues(facts)
    }, ["contract_staff"]);
    expect(result.valid).toBe(true);
    expect(result.values.quantity).toBe("2.5");
  });

  it("accepts the legal negative manual adjustment amount without widening ordinary money", () => {
    const facts = canonicalSettlementLine({
      sourceType: "manual_adjustment", adjustmentKind: "over_settlement_offset",
      name: "超结冲减", amountCents: "-500000", reason: "冲减前期超结",
      relatedSettlementLineId: "settlement-line-previous", overageReason: "原清单工程量调减"
    }, undefined, 0);
    expect(facts).toMatchObject({ amountCents: -500000n, relatedSettlementLineId: "settlement-line-previous" });
    const result = createBusinessEntryDefinitionRegistry([settlementLineEntryDefinition(facts)]).validateDraft({
      sceneKey: "settlement_line", definitionVersion: 2, target: target("settlement_line"), expectedRevision: 0,
      values: settlementLineEntryValues(facts)
    }, ["contract_staff"]);
    expect(settlementLineEntryValues(facts).amountYuan).toBe("-5000.00");
    expect(result.valid).toBe(true);
    const ordinaryFacts = { sourceType: "manual_adjustment", name: "调整", unitPriceCents: -100n, amountCents: 500000n };
    expect(valid(settlementLineEntryDefinition(ordinaryFacts), settlementLineEntryValues(ordinaryFacts), ["contract_staff"])).toBe(false);
  });

  it.each(["1e3", "-1", "1.001", "1000000000000000000"])(
    "rejects invalid exact settlement quantity text %s",
    (quantity) => {
      const facts = { sourceType: "manual_adjustment", name: "调整", quantity, amountCents: 500000n };
      expect(valid(settlementLineEntryDefinition(facts), settlementLineEntryValues(facts), ["contract_staff"])).toBe(false);
    }
  );
});
