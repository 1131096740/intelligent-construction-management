import { Test } from "@nestjs/testing";
import { ContractV2SubmissionService } from "./contract-v2-submission.service";
import { ContractDraftController } from "../contract-workbench/contract-draft.controller";
import { ContractDraftAggregateService } from "../contract-workbench/contract-draft-aggregate.service";
import { ContractDraftEditLeaseService } from "../contract-workbench/contract-draft-edit-lease.service";
import { PristineDraftDeletionService } from "../contract-workbench/pristine-draft-deletion.service";
import { ContractDocumentService } from "../contract-document/contract-document.service";
import { attachApprovalSignatureFixture as attachBaseApprovalSignatureFixture } from "../approval/approval-evidence-test-fixture";
jest.mock("../contract-ledger/contract-economic-coverage", () => ({ ...jest.requireActual("../contract-ledger/contract-economic-coverage"), lockEconomicProject: jest.fn().mockResolvedValue(undefined), assertEconomicContractReady: jest.fn().mockResolvedValue(undefined) }));
import {
  BadRequestException,
  ForbiddenException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { ContractReadinessService } from "../contract-workbench/contract-readiness.service";
import { ContractWorkbenchService } from "../contract-workbench/contract-workbench.service";
import { PrismaService } from "../database/prisma.service";
import { ContractService } from "./contract.service";
import { ContractGovernanceDenial } from "./contract-formal-file.service";
import { createBusinessEntryDefinitionRegistry } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { BusinessEntryTransactionService } from "../business-entry-definition/business-entry-transaction.service";
import { PrismaBusinessEntrySnapshotStore } from "../business-entry-definition/business-entry-definition.snapshot-store";
import { BUSINESS_ENTRY_TRANSACTION_REGISTRY } from "../business-entry-definition/business-entry-transaction-scene-registry";
import { CONTRACT_BASIC_ENTRY_DEFINITION, CONTRACT_COMMERCIAL_ENTRY_DEFINITION, CONTRACT_PARTY_ENTRY_DEFINITION, CONTRACT_PAYMENT_STAGE_ENTRY_DEFINITION, CONTRACT_PAYMENT_TERMS_ENTRY_DEFINITION } from "../contract-workbench/contract-business-entry-definition";

// Each legacy synthetic contract has one explicit creation audit; negative provenance cases override it.
function attachContractCreationAuditFixture(transaction: object) {
  const tx = transaction as { $queryRaw?: jest.Mock };
  const prior = tx.$queryRaw?.bind(tx);
  tx.$queryRaw = jest.fn(async (query: { strings?: readonly string[] }, ...args: unknown[]) =>
    query.strings?.join("").includes('"AuditLog"')
      ? [{ actorUserId: "original-contract-creator" }]
      : prior ? prior(query, ...args) : []);
}
function attachApprovalSignatureFixture(transaction: Parameters<typeof attachBaseApprovalSignatureFixture>[0]) {
  attachBaseApprovalSignatureFixture(transaction);
  attachContractCreationAuditFixture(transaction);
}

// Keep the production definition, ownership, authorization and snapshot services.
// These legacy unit fixtures replace only the database boundary.
function connectBusinessEntryFixture(
  service: ContractService,
  transaction: object,
  version: { id: string; contractId: string },
  actorUserId: string
) {
  const completeCommercialFixture = (candidate: Record<string, unknown>) => {
    candidate.pricingNature ??= "fixed_total";
    candidate.amountSource ??= "manual";
    candidate.amountCents ??= 10000n;
    candidate.taxMode ??= "single_rate";
    candidate.taxFactSource ??= "contract_document";
    return candidate;
  };
  completeCommercialFixture(version as unknown as Record<string, unknown>);
  attachContractCreationAuditFixture(transaction);
  const tx = transaction as Prisma.TransactionClient;
  const previousQueryRaw = tx.$queryRaw.bind(tx) as (...args: unknown[]) => Promise<unknown>;
  Object.assign(tx, { $queryRaw: jest.fn(async (...args: unknown[]) => {
    const rows = await previousQueryRaw(...args);
    return Array.isArray(rows) ? rows.map((row) => {
      if (!row || typeof row !== "object") return row;
      const candidate = row as Record<string, unknown>;
      return candidate.id === version.id && candidate.contractId === version.contractId
        ? completeCommercialFixture(candidate)
        : row;
    }) : rows;
  }) });
  const previousFindMany = tx.contract.findMany;
  Object.assign(tx.contract, {
    findMany: jest.fn((args: { where?: { id?: unknown } }) =>
      args.where?.id === version.contractId
        ? Promise.resolve([{ projectId: "project-1" }])
        : previousFindMany(args as never))
  });
  Object.assign(tx.contractVersion, { findUnique: jest.fn().mockResolvedValue(version) });
  if (!tx.contractPartySnapshot) Object.assign(tx, { contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) } });
  if (tx.contractPartySnapshot) {
    const partyFindMany = tx.contractPartySnapshot.findMany;
    Object.assign(tx.contractPartySnapshot, { findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
      (await partyFindMany({ where: { contractVersionId: version.id } } as never)).find((party: { id: string }) => party.id === where.id) ?? null) });
  }
  if (!tx.paymentTermsVersion) Object.assign(tx, { paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) } });
  if (tx.paymentTermsVersion && !tx.paymentTermsVersion.findUnique) {
    Object.assign(tx.paymentTermsVersion, { findUnique: jest.fn(async () => tx.paymentTermsVersion.findFirst({ where: { contractVersionId: version.id } })) });
  }
  if (tx.paymentTermsStage && !tx.paymentTermsStage.findUnique) {
    Object.assign(tx.paymentTermsStage, { findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
      (await tx.paymentTermsStage.findMany({ where: {} } as never)).find((stage: { id: string }) => stage.id === where.id) ?? null) });
  }
  const snapshots: Array<Record<string, unknown>> = [];
  Object.assign(tx, {
    user: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
      where.id === actorUserId ? {
name: "签批人甲", id: actorUserId, isActive: true } : null) },
    userPosition: { findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
      where.userId === actorUserId
        ? [{ userId: actorUserId, projectId: "project-1", positionId: "entry-contract-staff" }] : []) },
    position: { findMany: jest.fn().mockResolvedValue([{ id: "entry-contract-staff", key: "contract_staff" }]) },
    projectMember: { findMany: jest.fn().mockResolvedValue([]) },
    businessEntrySubmissionSnapshot: {
      findFirst: jest.fn(async () => snapshots.at(-1) ?? null),
      findMany: jest.fn(async () => [...snapshots].reverse()),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const record = { id: `entry-snapshot-${snapshots.length + 1}`, ...data };
        snapshots.push(record);
        return record;
      })
    }
  });
  if (!tx.auditLog) Object.assign(tx, { auditLog: { create: jest.fn() } });
  if (!tx.contractDraftSubmissionRequest) {
    Object.assign(tx, { contractDraftSubmissionRequest: { create: jest.fn() } });
  }
  Reflect.set(service, "businessEntry", new BusinessEntryTransactionService(
    createBusinessEntryDefinitionRegistry([
      CONTRACT_BASIC_ENTRY_DEFINITION, CONTRACT_COMMERCIAL_ENTRY_DEFINITION, CONTRACT_PARTY_ENTRY_DEFINITION,
      CONTRACT_PAYMENT_TERMS_ENTRY_DEFINITION, CONTRACT_PAYMENT_STAGE_ENTRY_DEFINITION
    ]),
    BUSINESS_ENTRY_TRANSACTION_REGISTRY,
    new PrismaBusinessEntrySnapshotStore({} as PrismaService, new AuditService())
  ));
}

const CONTRACT_REVIEW_VERSION_UPDATED_AT = new Date("2026-08-02T01:00:00.000Z");
const CONTRACT_REVIEW_APPROVAL_UPDATED_AT = new Date("2026-08-02T01:00:01.000Z");
const contractReviewCoordinates = (expectedNodeIndex = 0) => ({
  expectedContractUpdatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT.toISOString(),
  expectedApprovalInstanceId: "approval-instance-1",
  expectedNodeIndex,
  expectedApprovalUpdatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT.toISOString()
});
const contractWithdrawalCoordinates = contractReviewCoordinates();

function contractLifecycleReadStubs() {
  return {
    approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
    approvalActionLog: { count: jest.fn().mockResolvedValue(0) },
    contractFormalFile: { findMany: jest.fn().mockResolvedValue([]) },
    contractAuthorization: { count: jest.fn().mockResolvedValue(0) },
    contractVersionAuthorizationLink: { count: jest.fn().mockResolvedValue(0) },
    contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
    contractArchiveFile: { count: jest.fn().mockResolvedValue(0) },
    settlement: { count: jest.fn().mockResolvedValue(0) },
    paymentRequest: { count: jest.fn().mockResolvedValue(0) }
  };
}

describe("ContractService", () => {
  it("copies a non-ended technical abandoned draft into a new draft identity", async () => {
    const updatedAt = new Date("2026-07-20T02:00:00.000Z");
    const sourceVersion = {
      id: "source-version",
      contractId: "source-contract",
      versionNo: 1,
      changeType: "original",
      status: "abandoned",
      amountCents: 1200n,
      amountLimitType: "capped",
      businessTemplateVersionId: "template-version",
      layoutTemplateVersionId: null,
      pricingNature: "fixed_total",
      amountSource: "manual",
      amountAdjustmentReason: null,
      invoiceType: "vat_special",
      taxMode: "single_rate",
      defaultTaxRatePercent: null,
      taxFactSource: "contract",
      taxFactExplanation: null,
      companyEntityIdSnapshot: null,
      companyEntityVersionId: null,
      companyEntityNameSnapshot: null,
      companyEntityCreditCodeSnapshot: null,
      companyEntityRegisteredAddressSnapshot: null,
      draftData: { fieldValues: { projectName: "示例项目" } },
      templateSnapshot: { fieldSchema: [] },
      clauseSnapshot: [],
      updatedAt,
      firstSubmittedAt: null,
      endedAt: null,
      abandonedAt: updatedAt,
      abandonedByUserId: "owner-1",
      abandonReason: null,
      ownerUserId: "owner-1",
      hasHistoricalTakeoverRelation: false
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([sourceVersion]),
      ...contractLifecycleReadStubs(),
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "source-contract",
          projectId: "project-1",
          source: "system",
          name: "旧合同",
          counterparty: "乙方",
          companyEntityId: null,
          companyEntityName: null,
          contractTypeKey: "material_purchase",
          ownerUserId: "owner-1",
          businessScenarioId: null,
          scenarioTemplateMappingId: null,
          scenarioSnapshot: null
        }),
        create: jest.fn().mockImplementation(({ data }) => ({ id: "new-contract", ...data }))
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" }) },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(sourceVersion),
        create: jest.fn().mockImplementation(({ data }) => ({ id: "new-version", ...data }))
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "source-terms", originalText: "归档后付款" }),
        create: jest.fn().mockResolvedValue({ id: "new-terms" })
      },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
      contractBill: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const audit = { record: jest.fn() };
    const service = new ContractService(prisma as never, audit as never);

    const result = await service.copyAbandonedDraft(
      "source-version",
      "owner-1",
      { expectedUpdatedAt: updatedAt.toISOString() }
    );
    expect(tx.contractVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contractId: "new-contract",
        status: "draft",
        copiedFromContractVersionId: "source-version",
        taxFactStatus: "draft"
      })
    });
    expect(result).toMatchObject({ contract: { id: "new-contract" }, version: { id: "new-version" } });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "contract.draft.copy"
    }));
  });

  it.each([
    ["abandoned", {
      firstSubmittedAt: new Date("2026-07-19T02:00:00.000Z"),
      endedAt: new Date("2026-07-20T02:00:00.000Z"),
      abandonedAt: new Date("2026-07-20T02:00:00.000Z"),
      abandonedByUserId: "owner-1",
      abandonReason: "不再继续"
    }],
    ["approval_rejected", {
      firstSubmittedAt: new Date("2026-07-19T02:00:00.000Z"),
      endedAt: new Date("2026-07-20T02:00:00.000Z"),
      abandonedAt: null,
      abandonedByUserId: null,
      abandonReason: null
    }]
  ] as const)("rejects copying an ended %s application before creating a new draft", async (status, lifecycleFacts) => {
    const updatedAt = new Date("2026-07-20T02:00:00.000Z");
    const sourceVersion = {
      id: "source-version",
      contractId: "source-contract",
      versionNo: 1,
      changeType: "original",
      status,
      updatedAt,
      ownerUserId: "owner-1",
      hasHistoricalTakeoverRelation: false,
      ...lifecycleFacts
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([sourceVersion]),
      ...contractLifecycleReadStubs(),
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "source-contract",
          projectId: "project-1",
          ownerUserId: "owner-1"
        }),
        create: jest.fn()
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(sourceVersion),
        create: jest.fn()
      }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const audit = { record: jest.fn() };
    const service = new ContractService(prisma as never, audit as never);

    await expect(service.copyAbandonedDraft(
      "source-version",
      "owner-1",
      { expectedUpdatedAt: updatedAt.toISOString() }
    )).rejects.toMatchObject({
      response: {
        statusCode: 400,
        code: "CONTRACT_ENDED_APPLICATION_READ_ONLY"
      }
    });
    expect(tx.contract.create).not.toHaveBeenCalled();
    expect(tx.contractVersion.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each(["abandoned", "approval_rejected"] as const)(
    "rejects a non-owner before exposing the %s source lifecycle",
    async (status) => {
      const updatedAt = new Date("2026-07-20T02:00:00.000Z");
      const sourceVersion = {
        id: "source-version",
        contractId: "source-contract",
        versionNo: 1,
        changeType: "original",
        status,
        updatedAt,
        ownerUserId: "owner-1",
        hasHistoricalTakeoverRelation: false,
        firstSubmittedAt: updatedAt,
        endedAt: updatedAt,
        abandonedAt: status === "abandoned" ? updatedAt : null,
        abandonedByUserId: status === "abandoned" ? "owner-1" : null,
        abandonReason: status === "abandoned" ? "不再继续" : null
      };
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([sourceVersion]),
        contract: { findUnique: jest.fn(), create: jest.fn() },
        contractVersion: { create: jest.fn() }
      };
      const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
      const audit = { record: jest.fn() };
      const service = new ContractService(prisma as never, audit as never);

      await expect(service.copyAbandonedDraft(
        "source-version",
        "other-user",
        { expectedUpdatedAt: updatedAt.toISOString() }
      )).rejects.toThrow("只能复制本人已放弃的合同草稿");
      expect(tx.contract.create).not.toHaveBeenCalled();
      expect(tx.contractVersion.create).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it("blocks copying an abandoned relation-only takeover before creating a contract", async () => {
    const updatedAt = new Date("2026-08-01T02:00:00.000Z");
    const sourceVersion = {
      id: "source-version",
      contractId: "source-contract",
      versionNo: 1,
      changeType: "original",
      status: "abandoned",
      updatedAt,
      ownerUserId: "owner-1",
      hasHistoricalTakeoverRelation: true
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([sourceVersion]),
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "source-contract",
          projectId: "project-1",
          source: "system",
          name: "关系漂移的历史接管合同",
          ownerUserId: "owner-1"
        }),
        create: jest.fn().mockResolvedValue({ id: "new-contract", projectId: "project-1" })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(sourceVersion),
        create: jest.fn().mockResolvedValue({ id: "new-version", amountCents: 0n })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true, name: "签批人甲" })
      },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      contractBill: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const copyAudit = { record: jest.fn() };
    const service = new ContractService(prisma as never, copyAudit as never);

    await expect(service.copyAbandonedDraft(
      "source-version",
      "owner-1",
      { expectedUpdatedAt: updatedAt.toISOString() }
    )).rejects.toMatchObject({
      response: {
        statusCode: 400,
        code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED",
        projectId: null,
        takeoverId: null
      }
    });

    expect(tx.contractVersion.findUnique).not.toHaveBeenCalled();
    expect(tx.project.findUnique).not.toHaveBeenCalled();
    expect(tx.contract.create).not.toHaveBeenCalled();
    expect(tx.contractVersion.create).not.toHaveBeenCalled();
    expect(copyAudit.record).not.toHaveBeenCalled();
  });

  const audit = {
    record: jest.fn()
  };
  const auth = {
    confirmPassword: jest.fn()
  };

  beforeEach(() => {
    audit.record.mockReset();
    auth.confirmPassword.mockReset();
    auth.confirmPassword.mockResolvedValue({ ok: true });
  });

  it.each([
    { code: "P2034" },
    { code: "40001" },
    { code: "40P01" },
    { code: "P2010", meta: { code: "40001" } },
    { code: "P2010", meta: { code: "40P01" } }
  ])("maps a concurrent contract-route freeze conflict to a stable retry message", async (details) => {
    const prisma = {
      $transaction: jest.fn().mockRejectedValue(
        Object.assign(new Error("serialization conflict"), details)
      )
    };
    const service = new ContractService(prisma as never, audit as never);

    await expect(service.submitApproval("version-1", "contract-staff-1"))
      .rejects.toThrow("合同审批资料正在被更新，请稍后刷新并重新提交");
    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: "Serializable" }
    );
  });

  it("maps a structured submission serialization conflict to the stable draft contract", async () => {
    const prisma = {
      $transaction: jest.fn().mockRejectedValue(
        Object.assign(new Error("serialization conflict"), { code: "P2034" })
      ),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ draftRevision: 9 })
      },
      contractDraftEditLease: {
        findUnique: jest.fn().mockResolvedValue({
          expiresAt: new Date(Date.now() + 120_000)
        })
      }
    };
    const service = new ContractService(prisma as never, audit as never);

    await expect(
      service.submitApproval(
        "version-1",
        "owner-1",
        {
          expectedRevision: 8,
          idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125"
        },
        "opaque-lease-token"
      )
    ).rejects.toMatchObject({
      response: {
        statusCode: 409,
        code: "DRAFT_REVISION_CONFLICT",
        message: expect.any(String),
        latestRevision: 9,
        conflictReason: "serialization_failure",
        canReacquireLease: false
      }
    });
  });

  it("distinguishes an idempotency receipt collision from a formal-code collision", async () => {
    const prisma = {
      $transaction: jest.fn().mockRejectedValue(
        Object.assign(new Error("unique conflict"), {
          code: "P2002",
          meta: { target: ["idempotencyKey"] }
        })
      )
    };
    const service = new ContractService(prisma as never, audit as never);

    await expect(
      service.submitApproval(
        "version-1",
        "owner-1",
        {
          expectedRevision: 8,
          idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125"
        },
        "opaque-lease-token"
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        statusCode: 409,
        code: "IDEMPOTENCY_KEY_REUSED"
      })
    });
  });

  it.each([{}, { expectedRevision: 4, idempotencyKey: "da868e1b-302c-4397-8731-cc298dcfcd01" }])("retires submission without the current protocol before any business writes (%j)", async (body) => {
    const version = { id: "version-1", contractId: "contract-1", status: "draft", changeType: "original", numericProtocolVersion: 2 };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "contract-1", ownerUserId: "owner-1" }), update: jest.fn() },
      contractVersion: { update: jest.fn() },
      approvalInstance: { create: jest.fn() },
      contractDraftSubmissionRequest: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn() },
      paymentRequest: { create: jest.fn() }
    };
    const service = new ContractService({ $transaction: jest.fn(async (run: (client: typeof tx) => unknown) => run(tx)) } as never, audit as never);
    const module = await Test.createTestingModule({ controllers: [ContractDraftController], providers: [
      { provide: ContractService, useValue: service },
      ...[ContractDraftAggregateService, ContractDraftEditLeaseService, PristineDraftDeletionService, ContractDocumentService, ContractV2SubmissionService].map(provide => ({ provide, useValue: {} }))
    ] }).compile();
    const app = module.createNestApplication();
    app.use((request: { user?: unknown }, _response: unknown, next: () => void) => { request.user = { id: "owner-1" }; next(); });
    try {
      await app.listen(0, "127.0.0.1");
      const response = await fetch(`${await app.getUrl()}/contract-drafts/version-1/submission`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(response.status).toBe(410);
      expect(await response.json()).toMatchObject({ code: "OLD_WRITE_ENTRY_RETIRED" });
      for (const write of [tx.contract.update, tx.contractVersion.update, tx.approvalInstance.create, tx.contractDraftSubmissionRequest.create, tx.paymentRequest.create, audit.record]) expect(write).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it("does not recalculate a route for an existing in-progress contract", async () => {
    const version = {
      id: "version-1",
      contractId: "contract-1",
      status: "in_approval",
      changeType: "original"
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contract: { findUnique: jest.fn() }
    };
    const routes = { freezeNewContractRoute: jest.fn() };
    const service = new ContractService(
      {
        $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
      } as never,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      routes as never
    );

    await expect(service.submitApproval("version-1", "staff-1"))
      .rejects.toThrow("当前合同版本不在草稿状态，不能重复提交审批");
    expect(routes.freezeNewContractRoute).not.toHaveBeenCalled();
    expect(tx.contract.findUnique).not.toHaveBeenCalled();
  });

  it("rejects a historical takeover before generic approval submission", async () => {
    const version = {
      id: "version-1",
      contractId: "contract-1",
      status: "draft",
      changeType: "historical_takeover"
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contract: { findUnique: jest.fn() }
    };
    const service = new ContractService(
      {
        $transaction: jest.fn(
          async (callback: (client: typeof tx) => unknown) => callback(tx)
        )
      } as never,
      audit as never
    );

    await expect(
      service.submitApproval("version-1", "owner-1")
    ).rejects.toThrow("历史接管工作台");
    expect(tx.contract.findUnique).not.toHaveBeenCalled();
  });

  it("blocks an exact takeover relation before replaying an existing submission receipt", async () => {
    const version = {
      id: "version-1",
      contractId: "contract-1",
      status: "in_approval",
      changeType: "original",
      draftRevision: 8
    };
    const takeoverRelation = {
      id: "takeover-1",
      contractId: "contract-1",
      projectId: "project-1"
    };
    const tx = {
      $queryRaw: submitQueryLocks(version, { takeoverRelation }),
      contractDraftSubmissionRequest: {
        findUnique: jest.fn().mockResolvedValue({
          contractVersionId: "version-1",
          expectedRevision: 8,
          applicantUserId: "owner-1",
          requestSha256: createHash("sha256")
            .update(JSON.stringify({
              applicantUserId: "owner-1",
              contractVersionId: "version-1",
              expectedRevision: 8
            }))
            .digest("hex"),
          responseSnapshot: { approvalInstanceId: "approval-1" }
        })
      }
    };
    const service = new ContractService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    } as never, audit as never);

    const failure = await service.submitApproval(
      "version-1",
      "owner-1",
      {
        expectedRevision: 8,
        idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125"
      },
      "expired-or-lost-token"
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(BadRequestException);
    const response = (failure as BadRequestException).getResponse();
    expect(response).toEqual(expect.objectContaining({
      code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED",
      projectId: null,
      takeoverId: null
    }));
    expect(tx.contractDraftSubmissionRequest.findUnique).not.toHaveBeenCalled();
  });

  it("blocks approval submission until a contract director confirms the settlement mode", async () => {
    const version = {
      id: "version-1",
      contractId: "contract-1",
      status: "draft",
      changeType: "original",
      settlementMode: null,
      settlementModeConfirmedAt: null
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "contract-staff-1",
          voidedAt: null
        })
      }
    };
    const service = new ContractService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    } as never, audit as never);

    await expect(service.submitApproval("version-1", "contract-staff-1")).rejects.toThrow(
      "合同结算方式尚未由合同部主管确认"
    );
    expect(tx.contract.findUnique).toHaveBeenCalled();
  });

  it("blocks approval submission when progress payment terms contradict the confirmed mode", async () => {
    const version = {
      id: "version-1",
      contractId: "contract-1",
      status: "draft",
      changeType: "original",
      settlementMode: "direct_payment",
      settlementModeConfirmedAt: new Date("2026-07-27T00:00:00.000Z")
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "contract-staff-1",
          voidedAt: null
        })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-1" })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          { stageType: "progress", basis: "current_settlement" }
        ])
      }
    };
    const service = new ContractService({
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    } as never, audit as never);

    await expect(service.submitApproval("version-1", "contract-staff-1")).rejects.toThrow(
      "付款条款与已确认的合同结算方式不一致"
    );
  });

  it("fails closed before numbering or writes when the locked project is inactive", async () => {
    const version = {
      id: "version-1",
      contractId: "contract-1",
      status: "draft",
      changeType: "original"
    };
    const tx = {
      $queryRaw: submitQueryLocks(version, { projectActive: false }),
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          ownerUserId: "staff-1",
          voidedAt: null
        }),
        updateMany: jest.fn()
      },
      contractVersion: { updateMany: jest.fn() },
      approvalInstance: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const numbering = { allocateDaily: jest.fn() };
    const routes = { freezeNewContractRoute: jest.fn() };
    const service = new ContractService(
      {
        $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
      } as never,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      numbering as never,
      routes as never
    );

    await expect(service.submitApproval("version-1", "staff-1", {}))
      .rejects.toThrow("合同所属项目不存在或已停用，不能提交审批");
    expect(numbering.allocateDaily).not.toHaveBeenCalled();
    expect(routes.freezeNewContractRoute).not.toHaveBeenCalled();
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.contract.updateMany).not.toHaveBeenCalled();
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  function installDraftLocks<T extends Record<string, unknown>>(
    tx: T
  ): T & { $queryRaw: jest.Mock } {
    const delegates = tx as T & {
      contractBusinessTemplateVersion?: { findUnique: jest.Mock };
      contractBusinessTemplate?: { findUnique: jest.Mock };
      contractBusinessScenario?: { findUnique: jest.Mock };
      contractScenarioTemplateMapping?: { findUnique: jest.Mock };
      $queryRaw?: jest.Mock;
    };
    delegates.$queryRaw = jest.fn(async (query: { strings?: string[] }) => {
      const sql = query.strings?.join(" ") ?? "";
      if (sql.includes('FROM "Project"')) return [{ id: "project-1", isActive: true, name: "签批人甲" }];
      if (sql.includes('FROM "ContractBusinessTemplate"')) {
        const template = await delegates.contractBusinessTemplate?.findUnique({});
        if (template === undefined) {
          return [{ id: "template-1", contractTypeKey: "material_purchase" }];
        }
        return template ? [template] : [];
      }
      if (sql.includes('FROM "ContractBusinessTemplateVersion"')) {
        const version = await delegates.contractBusinessTemplateVersion?.findUnique({});
        return version ? [version] : [];
      }
      if (sql.includes('FROM "ContractBusinessScenario"')) {
        const scenario = await delegates.contractBusinessScenario?.findUnique({});
        return scenario ? [scenario] : [];
      }
      if (sql.includes('FROM "ContractScenarioTemplateMapping"')) {
        const mapping = await delegates.contractScenarioTemplateMapping?.findUnique({});
        return mapping ? [mapping] : [];
      }
      return [];
    });
    return delegates as T & { $queryRaw: jest.Mock };
  }

  function submitQueryLocks(
    version: Record<string, unknown>,
    options: {
      projectActive?: boolean;
      takeoverRelation?: { id: string; contractId: string; projectId: string } | null;
    } = {}
  ): jest.Mock {
    return jest.fn(async (query: { strings?: string[] }) => {
      const sql = query.strings?.join(" ") ?? "";
      if (sql.includes('FROM "Contract" c')) {
        return [{ id: String(version["contractId"] ?? "contract-1") }];
      }
      if (sql.includes('FROM "ContractFormalFile"')) {
        return [{
          hasSignedFormalFile: Boolean(version["hasSignedFormalFile"]),
          hasActiveSealTask: Boolean(version["hasActiveSealTask"]),
          hasArchiveFile: Boolean(version["hasArchiveFile"]),
          hasSettlement: Boolean(version["hasSettlement"]),
          hasPaymentRequest: Boolean(version["hasPaymentRequest"])
        }];
      }
      if (sql.includes('FROM "ContractVersion"')) {
        return [{
          ...version,
          hasHistoricalTakeoverRelation: Boolean(options.takeoverRelation)
        }];
      }
      if (sql.includes('FROM "Project"')) {
        return [{ id: "project-1", isActive: options.projectActive ?? true }];
      }
      if (sql.includes('FROM "CompanyEntity"')) return [{ id: "entity-1" }];
      return [];
    });
  }

  function submissionTransactionHarness(options: {
    failApproval?: boolean;
    initialCode?: string | null;
  } = {}) {
    const state = {
      status: "draft",
      code: options.initialCode ?? null,
      firstSubmittedAt: null as Date | null,
      sequence: 0,
      approvalCount: 0
    };
    const receipts = new Map<string, Record<string, unknown>>();
    const version = {
      id: "version-concurrent",
      contractId: "contract-concurrent",
      changeType: "original",
      status: "draft",
      draftRevision: 8,
      firstSubmittedAt: null,
      amountCents: 1_000n,
      pricingNature: "fixed_total",
      amountLimitType: "capped",
      readinessSnapshot: null,
      templateSnapshot: {},
      clauseSnapshot: [],
      draftData: {
        contractName: "合成合同",
        companyEntitySelection: {
          id: "company-1",
          versionNo: 1
        }
      }
    };
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: string[] }) => {
        const sql = query.strings?.join(" ") ?? "";
        if (sql.includes("FOR UPDATE OF c, v")) {
          return [{
            id: version.id,
            contractId: version.contractId,
            versionNo: 1,
            changeType: version.changeType,
            status: state.status,
            draftRevision: version.draftRevision,
            firstSubmittedAt: state.firstSubmittedAt,
            abandonedAt: null,
            abandonedByUserId: null,
            abandonReason: null,
            ownerUserId: "owner-1",
            hasHistoricalTakeoverRelation: false
          }];
        }
        if (sql.includes('FROM "Contract" c')) {
          return [{ id: "contract-concurrent" }];
        }
        if (sql.includes('FROM "ContractVersion"')) {
          return [{
            ...version,
            status: state.status,
            firstSubmittedAt: state.firstSubmittedAt,
            hasSignedFormalFile: false,
            hasActiveSealTask: false,
            hasArchiveFile: false,
            hasSettlement: false,
            hasPaymentRequest: false
          }];
        }
        if (sql.includes('FROM "ContractDraftEditLease"')) {
          return [{ contractVersionId: version.id }];
        }
        if (sql.includes('FROM "Project"')) {
          return [{ id: "project-1", isActive: true, name: "签批人甲" }];
        }
        return [];
      }),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractDraftSubmissionRequest: {
        findUnique: jest.fn(async ({ where }) =>
          receipts.get(where.idempotencyKey) ?? null
        ),
        create: jest.fn(async ({ data }) => {
          receipts.set(data.idempotencyKey, data);
          return data;
        })
      },
      contractDraftEditLease: {
        findUnique: jest.fn().mockResolvedValue({
          holderUserId: "owner-1",
          tokenHash: createHash("sha256")
            .update("opaque-lease-token")
            .digest("hex"),
          expiresAt: new Date(Date.now() + 120_000)
        }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contract: {
        findUnique: jest.fn(async () => ({
          id: "contract-concurrent",
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          ownerUserId: "owner-1",
          companyEntityId: "company-1",
          voidedAt: null,
          code: state.code
        })),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn(async ({ data }) => {
          state.code = data.code;
          return { count: 1 };
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn(async ({ where, data }) => {
          if (state.status !== where.status) return { count: 0 };
          state.status = data.status;
          if (data.firstSubmittedAt !== undefined) {
            state.firstSubmittedAt = data.firstSubmittedAt;
          }
          return { count: 1 };
        })
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 10_000n }])
      },
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({
name: "签批人甲",
          id: "company-1",
          isActive: true,
          dataStatus: "complete",
          currentVersionNo: 1
        })
      },
      companyEntityVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "company-version-1",
          companyEntityId: "company-1",
          versionNo: 1,
          name: "建工智管建设有限公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: null
        })
      },
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn(async () => {
          if (options.failApproval) {
            throw new Error("approval insert failed");
          }
          state.approvalCount += 1;
          return { id: `approval-${state.approvalCount}` };
        })
      },
      approvalActionLog: { count: jest.fn().mockResolvedValue(0) },
      contractFormalFile: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractAuthorization: {
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractVersionAuthorizationLink: {
        count: jest.fn().mockResolvedValue(0)
      },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { count: jest.fn().mockResolvedValue(0) },
      settlement: { count: jest.fn().mockResolvedValue(0) },
      paymentRequest: { count: jest.fn().mockResolvedValue(0) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      contractGeneratedDocument: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractNegotiationRound: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractOfflineRevision: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractDocumentComparison: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      }
    };
    attachApprovalSignatureFixture(tx);
    let queue: Promise<unknown> = Promise.resolve();
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => Promise<unknown>) => {
        const run = queue.then(async () => {
          const before = { ...state };
          const receiptBefore = new Map(receipts);
          try {
            return await callback(tx);
          } catch (error) {
            Object.assign(state, before);
            receipts.clear();
            for (const [key, value] of receiptBefore) receipts.set(key, value);
            throw error;
          }
        });
        queue = run.then(
          () => undefined,
          () => undefined
        );
        return run;
      })
    };
    const businessNumbers = {
      allocateDaily: jest.fn(async () => {
        state.sequence += 1;
        return `HT-20260728-${String(state.sequence).padStart(3, "0")}`;
      })
    };
    const readiness = {
      check: jest.fn().mockResolvedValue({
        blocking: [],
        warnings: [],
        checkedRevision: 8
      }),
      freeze: jest.fn().mockResolvedValue({
        checkedRevision: 8,
        blocking: [],
        warnings: []
      })
    };
    const routes = {
      freezeNewContractRoute: jest.fn().mockResolvedValue([{
        name: "董事长/总经理",
        mode: "any",
        roleKeys: ["chairman", "general_manager"],
        candidateUserIds: ["chairman-1"],
        candidateUserIdsByRole: {
          chairman: ["chairman-1"],
          general_manager: []
        }
      }])
    };
    const localAudit = { record: jest.fn().mockResolvedValue({ id: "audit-1" }) };
    const service = new ContractService(
      prisma as never,
      localAudit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      readiness as never,
      businessNumbers as never,
      routes as never
    );
    connectBusinessEntryFixture(service, tx, version, "owner-1");
    return {
      state,
      receipts,
      tx,
      prisma,
      businessNumbers,
      localAudit,
      service
    };
  }

  it("serializes concurrent idempotent submissions into one code and one approval", async () => {
    const { service, state, receipts, tx, businessNumbers } =
      submissionTransactionHarness();
    const input = {
      expectedRevision: 8,
      idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125"
    };

    const [first, second] = await Promise.all([
      service.submitApproval(
        "version-concurrent",
        "owner-1",
        input,
        "opaque-lease-token"
      ),
      service.submitApproval(
        "version-concurrent",
        "owner-1",
        input,
        "opaque-lease-token"
      )
    ]);

    expect(second).toEqual(first);
    expect(state).toMatchObject({
      status: "in_approval",
      code: "HT-20260728-001",
      sequence: 1,
      approvalCount: 1
    });
    expect(state.firstSubmittedAt).toBeInstanceOf(Date);
    expect(receipts.size).toBe(1);
    expect(businessNumbers.allocateDaily).toHaveBeenCalledTimes(1);
    expect(tx.approvalInstance.create).toHaveBeenCalledTimes(1);
  });

  it("rejects a tombstoned formal code in the actual approval submission path", async () => {
    const { service, state, tx, businessNumbers } = submissionTransactionHarness();
    tx.contractNumberTombstone.findUnique.mockResolvedValue({ id: "tombstone-1" });

    await expect(
      service.submitApproval(
        "version-concurrent",
        "owner-1",
        {
          expectedRevision: 8,
          idempotencyKey: "b441ad7e-dd0c-4c29-b267-cf1344333115"
        },
        "opaque-lease-token"
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        statusCode: 409,
        code: "CONTRACT_FORMAL_CODE_TOMBSTONED"
      })
    });

    expect(businessNumbers.allocateDaily).toHaveBeenCalledWith(tx, "HT");
    expect(tx.contractNumberTombstone.findUnique).toHaveBeenCalledWith({
      where: { formalCode: "HT-20260728-001" },
      select: { id: true }
    });
    expect(state).toMatchObject({ status: "draft", code: null, approvalCount: 0 });
  });

  it("rejects a tombstoned preallocated formal code without allocating another", async () => {
    const { service, state, tx, businessNumbers } = submissionTransactionHarness({
      initialCode: "HT-REUSED-001"
    });
    tx.contractNumberTombstone.findUnique.mockResolvedValue({ id: "tombstone-1" });

    await expect(
      service.submitApproval(
        "version-concurrent",
        "owner-1",
        {
          expectedRevision: 8,
          idempotencyKey: "3d288503-7308-4554-90bc-671043b3252d"
        },
        "opaque-lease-token"
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        statusCode: 409,
        code: "CONTRACT_FORMAL_CODE_TOMBSTONED"
      })
    });

    expect(businessNumbers.allocateDaily).not.toHaveBeenCalled();
    expect(tx.contractNumberTombstone.findUnique).toHaveBeenCalledWith({
      where: { formalCode: "HT-REUSED-001" },
      select: { id: true }
    });
    expect(state).toMatchObject({
      status: "draft",
      code: "HT-REUSED-001",
      approvalCount: 0
    });
  });

  it.each(["submission", "abandonment"] as const)(
    "serializes a concurrent submission/abandonment race with %s as the sole winner",
    async (winner) => {
      const {
        service,
        state,
        tx,
        localAudit
      } = submissionTransactionHarness();
      const submit = () => service.submitApproval(
        "version-concurrent",
        "owner-1",
        {
          expectedRevision: 8,
          idempotencyKey: "31c57237-6754-429e-a37d-bc6b11649a69"
        },
        "opaque-lease-token"
      );
      const abandon = () => service.abandonDraft(
        "version-concurrent",
        "owner-1",
        {
          expectedRevision: 8,
          action: "delete_pristine_draft"
        }
      );

      // The FIFO transaction queue models PostgreSQL's serializable parent-row
      // lock: the losing transaction can only inspect state committed by the
      // winner. The SQL-order assertions below make the test fail if submission
      // stops crossing the shared Contract -> exact ContractVersion boundary.
      const outcomes = winner === "submission"
        ? await Promise.allSettled([submit(), abandon()])
        : await Promise.allSettled([abandon(), submit()]);

      expect(outcomes[0]).toMatchObject({ status: "fulfilled" });
      expect(outcomes[1]).toMatchObject({ status: "rejected" });
      if (winner === "submission") {
        expect(state.status).toBe("in_approval");
        expect(outcomes[1]).toMatchObject({
          reason: expect.objectContaining({
            name: "ConflictException",
            message: expect.stringContaining("合同状态已变化")
          })
        });
      } else {
        expect(state.status).toBe("abandoned");
        expect(outcomes[1]).toMatchObject({
          reason: expect.objectContaining({
            response: expect.objectContaining({
              statusCode: 400,
              code: "CONTRACT_ENDED_APPLICATION_READ_ONLY"
            })
          })
        });
      }

      const auditActions = localAudit.record.mock.calls.map(
        ([, entry]) => entry.action
      );
      expect(auditActions).toEqual([
        winner === "submission"
          ? "contract.approval.submit"
          : "contract.draft.delete"
      ]);
      expect(tx.contractVersion.updateMany).toHaveBeenCalledTimes(1);
      expect(tx.approvalInstance.create).toHaveBeenCalledTimes(
        winner === "submission" ? 1 : 0
      );
      expect(tx.contractDraftSubmissionRequest.create).toHaveBeenCalledTimes(
        winner === "submission" ? 1 : 0
      );
      expect(tx.contractDraftEditLease.deleteMany).toHaveBeenCalledTimes(
        winner === "abandonment" ? 1 : 0
      );

      const lockSql = tx.$queryRaw.mock.calls.map(
        ([query]) =>
          (query as { strings?: readonly string[] }).strings?.join(" ") ?? ""
      );
      const submitParentLock = lockSql.findIndex(
        (sql) =>
          sql.includes('FROM "Contract" c') &&
          sql.includes("FOR UPDATE OF c") &&
          !sql.includes("FOR UPDATE OF c, v")
      );
      const submitVersionLock = lockSql.findIndex((sql) =>
        sql.includes('FROM "ContractVersion" cv') &&
        sql.includes("FOR UPDATE OF cv")
      );
      expect(submitParentLock).toBeGreaterThanOrEqual(0);
      expect(submitVersionLock).toBeGreaterThan(submitParentLock);
      expect(lockSql).toEqual(expect.arrayContaining([
        expect.stringContaining("FOR UPDATE OF c, v")
      ]));
    }
  );

  it("rolls back the code, status and first-submission fact when approval creation fails", async () => {
    const { service, state, receipts, tx } = submissionTransactionHarness({
      failApproval: true
    });

    await expect(
      service.submitApproval(
        "version-concurrent",
        "owner-1",
        {
          expectedRevision: 8,
          idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125"
        },
        "opaque-lease-token"
      )
    ).rejects.toThrow("approval insert failed");
    expect(tx.contractVersion.updateMany).toHaveBeenCalled();
    expect(tx.contract.updateMany).toHaveBeenCalled();
    expect(state).toEqual({
      status: "draft",
      code: null,
      firstSubmittedAt: null,
      sequence: 0,
      approvalCount: 0
    });
    expect(receipts.size).toBe(0);
    expect(tx.contractDraftSubmissionRequest.create).not.toHaveBeenCalled();
  });

  it("rechecks revision and lease before allocating a formal code", async () => {
    const stale = submissionTransactionHarness();
    await expect(
      stale.service.submitApproval(
        "version-concurrent",
        "owner-1",
        {
          expectedRevision: 7,
          idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125"
        },
        "opaque-lease-token"
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: "DRAFT_REVISION_CONFLICT",
        latestRevision: 8,
        conflictReason: "draft_revision_changed"
      })
    });
    expect(stale.businessNumbers.allocateDaily).not.toHaveBeenCalled();

    const lost = submissionTransactionHarness();
    await expect(
      lost.service.submitApproval(
        "version-concurrent",
        "owner-1",
        {
          expectedRevision: 8,
          idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125"
        },
        "wrong-token"
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: "EDIT_LEASE_LOST",
        latestRevision: 8,
        conflictReason: "lease_token_mismatch"
      })
    });
    expect(lost.businessNumbers.allocateDaily).not.toHaveBeenCalled();
  });

  it("rejects an invalid fixed payment amount as HTTP 400 before opening a transaction", async () => {
    const prisma = { $transaction: jest.fn() };
    const service = new ContractService(prisma as never, audit as never);

    const error = await service
      .createDraft(
        {
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          businessTemplateVersionId: "template-version-1",
          paymentStages: [
            {
              name: "预付款",
              stageType: "advance",
              basis: "fixed_amount",
              fixedAmountCents: "1e3",
              triggerAnchor: "contract_effective",
              triggerEvent: "合同生效",
              dueDays: 0,
              requiresInvoice: false,
              allowsEarlyPayment: false,
              allowsInstallments: true,
              originalText: "合同生效后支付预付款"
            }
          ]
        },
        "contract-staff-1"
      )
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getStatus()).toBe(400);
    expect((error as Error).message).toBe("第 1 条固定金额必须大于 0。");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["fixedAmountCents", "9223372036854775808", "第 1 条固定金额必须大于 0。"],
    ["dueDays", 2_147_483_648, "第 1 条付款期限必须是非负天数。"]
  ] as const)(
    "rejects an out-of-storage payment-stage %s before opening a transaction",
    async (field, value, message) => {
      const prisma = { $transaction: jest.fn() };
      const service = new ContractService(prisma as never, audit as never);

      const error = await service
        .createDraft(
          {
            projectId: "project-1",
            contractTypeKey: "material_purchase",
            businessTemplateVersionId: "template-version-1",
            paymentStages: [
              {
                name: "预付款",
                stageType: "advance",
                basis: "fixed_amount",
                fixedAmountCents: "100",
                triggerAnchor: "contract_effective",
                triggerEvent: "合同生效",
                dueDays: 0,
                requiresInvoice: false,
                allowsEarlyPayment: false,
                allowsInstallments: true,
                originalText: "合同生效后支付预付款",
                [field]: value
              }
            ]
          },
          "contract-staff-1"
        )
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as Error).message).toBe(message);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    }
  );

  function pdfHexText(value: string) {
    const buffer = Buffer.from(value, "utf16le");
    for (let index = 0; index < buffer.length; index += 2) {
      const low = buffer[index];
      buffer[index] = buffer[index + 1];
      buffer[index + 1] = low;
    }
    return buffer.toString("hex").toUpperCase();
  }

  function approvalRoleTables(roleKey: string) {
    const globalRole = [
      "contract_director",
      "material_director",
      "comprehensive_director",
      "finance_director",
      "chairman",
      "general_manager"
    ].includes(roleKey);
    const position = { id: `position-${roleKey}`, key: roleKey };
    return {
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-1" }),
        findMany: jest.fn().mockResolvedValue([{ id: "contract-1" }])
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 5000000n }])
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { projectId: string | null } }) =>
          Promise.resolve(globalRole && where.projectId === null ? [{ positionId: position.id }] : [])
        )
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue(globalRole ? [] : [{ positionKey: roleKey }])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true })
      },
      position: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
          Promise.resolve(where.id.in.includes(position.id) ? [position] : [])
        )
      }
    };
  }

  it("creates an owned workbench draft with structured payment stages", async () => {
    const templateSnapshot = {
      fieldSchema: [{ key: "project_name", label: "项目名称", type: "text" }],
      billSchema: [
        {
          key: "main_bill",
          name: "主合同清单",
          amountRole: "included",
          pricingMode: "tax_inclusive",
          quantityScale: 2,
          unitPriceScale: 2,
          columns: []
        }
      ],
      clauseSchema: [{ key: "clause_1", title: "第一条", numberingMode: "automatic", content: {} }],
      attachmentSchema: [],
      validationSchema: []
    };
    const tx = {
      contractBusinessTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-version-1",
          templateId: "template-1",
          status: "published",
          fieldSchema: templateSnapshot.fieldSchema,
          billSchema: templateSnapshot.billSchema,
          clauseSchema: templateSnapshot.clauseSchema,
          attachmentSchema: templateSnapshot.attachmentSchema,
          validationSchema: templateSnapshot.validationSchema
        })
      },
      contractBusinessTemplate: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-1",
          contractTypeKey: "material_purchase"
        })
      },
      contract: {
        create: jest.fn().mockResolvedValue({
          id: "contract-1",
          temporaryCode: "草稿-20260625-12345678",
          code: null
        })
      },
      contractVersion: {
        create: jest.fn().mockResolvedValue({
          id: "version-1",
          versionNo: 1,
          status: "draft"
        })
      },
      contractBill: {
        createMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      paymentTermsVersion: {
        create: jest.fn().mockResolvedValue({
          id: "terms-1",
          versionNo: 1
        })
      },
      paymentTermsStage: {
        createMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const lockedTx = installDraftLocks(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof lockedTx) => unknown) =>
        callback(lockedTx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    const result = await service.createDraft(
      {
        projectId: "project-1",
        contractTypeKey: "material_purchase",
        businessTemplateVersionId: "template-version-1",
        paymentTermsOriginalText: "结算归档确认后30天内付款80%。",
        paymentStages: [
          {
            name: "当期结算款",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 8000,
            triggerAnchor: "settlement_effective",
            triggerEvent: "结算归档确认生效",
            dueDays: 30,
            requiresInvoice: true,
            allowsEarlyPayment: false,
            allowsInstallments: true,
            originalText: "结算归档确认后30天内付款80%。"
          }
        ]
      },
      "contract-user"
    );

    expect(tx.contract.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: "project-1",
        contractTypeKey: "material_purchase",
        ownerUserId: "contract-user",
        temporaryCode: expect.stringMatching(/^草稿-/),
        code: null
      })
    });
    expect(tx.contractVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contractId: "contract-1",
        status: "draft",
        taxFactStatus: "draft",
        contractGovernanceVersion: 1,
        settlementMode: "settlement_required",
        settlementModeSource: "rule"
      })
    });
    expect(tx.contractBill.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          contractVersionId: "version-1",
          pricingMode: "tax_inclusive",
          quantityScale: 2,
          unitPriceScale: 2
        })
      ]
    });
    expect(tx.paymentTermsVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contractId: "contract-1",
        contractVersionId: "version-1",
        status: "draft",
        originalText: "结算归档确认后30天内付款80%。"
      })
    });
    expect(tx.paymentTermsStage.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          paymentTermsVersionId: "terms-1",
          name: "当期结算款",
          basis: "current_settlement",
          ratioBps: 8000,
          triggerEvent: "结算归档确认生效",
          dueDays: 30,
          requiresInvoice: true
        })
      ]
    });
    expect(result.version.status).toBe("draft");
  });

  it("requires scenario and exact mapping identifiers to appear as a pair before transaction", async () => {
    const prisma = { $transaction: jest.fn() };
    const service = new ContractService(prisma as never, audit as never);

    await expect(
      service.createDraft(
        {
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          businessTemplateVersionId: "template-version-1",
          businessScenarioId: "scenario-1"
        },
        "contract-user"
      )
    ).rejects.toThrow("业务场景与场景模板映射必须同时选择或同时留空");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("blocks direct-template draft creation when the project is missing or inactive", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1", isActive: false }]),
      contractBusinessTemplateVersion: { findUnique: jest.fn() },
      contract: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.createDraft(
        {
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          businessTemplateVersionId: "template-version-1"
        },
        "contract-user"
      )
    ).rejects.toThrow("项目不存在或已停用");
    expect(tx.contractBusinessTemplateVersion.findUnique).not.toHaveBeenCalled();
    expect(tx.contract.create).not.toHaveBeenCalled();
  });

  it("rechecks an active exact mapping and freezes its configured scenario snapshot", async () => {
    const tx = {
      contractBusinessTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-version-1",
          templateId: "template-1",
          status: "published",
          fieldSchema: [],
          billSchema: [],
          clauseSchema: [],
          attachmentSchema: [],
          validationSchema: []
        })
      },
      contractBusinessTemplate: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-1",
          contractTypeKey: "material_purchase"
        })
      },
      contractBusinessScenario: {
        findUnique: jest.fn().mockResolvedValue({
          id: "scenario-1",
          code: "materials",
          name: "材料采购",
          description: "采购主材",
          active: true,
          revision: 4
        })
      },
      contractScenarioTemplateMapping: {
        findUnique: jest.fn().mockResolvedValue({
          id: "mapping-1",
          businessScenarioId: "scenario-1",
          contractTypeKey: "material_purchase",
          businessTemplateVersionId: "template-version-1",
          reason: "用于材料采购合同",
          active: true,
          revision: 6
        })
      },
      contract: {
        create: jest.fn().mockImplementation(({ data }) => ({ id: "contract-1", ...data }))
      },
      contractVersion: {
        create: jest.fn().mockResolvedValue({ id: "version-1", status: "draft", amountCents: 0n })
      },
      contractBill: { createMany: jest.fn() },
      paymentTermsVersion: {
        create: jest.fn().mockResolvedValue({ id: "terms-1", status: "draft" })
      },
      paymentTermsStage: { createMany: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const scenarioTx = installDraftLocks(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof scenarioTx) => unknown) =>
        callback(scenarioTx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await service.createDraft(
      {
        projectId: "project-1",
        contractTypeKey: "material_purchase",
        businessTemplateVersionId: "template-version-1",
        businessScenarioId: "scenario-1",
        scenarioTemplateMappingId: "mapping-1"
      },
      "contract-user"
    );

    expect(tx.contract.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessScenarioId: "scenario-1",
        scenarioTemplateMappingId: "mapping-1",
        scenarioSnapshot: {
          scenario: {
            id: "scenario-1",
            code: "materials",
            name: "材料采购",
            description: "采购主材",
            revision: 4
          },
          mapping: {
            id: "mapping-1",
            revision: 6,
            reason: "用于材料采购合同",
            contractTypeKey: "material_purchase",
            businessTemplateVersionId: "template-version-1"
          }
        }
      })
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        metadata: expect.objectContaining({
          businessScenarioId: "scenario-1",
          scenarioTemplateMappingId: "mapping-1"
        })
      })
    );
    expect(scenarioTx.$queryRaw).toHaveBeenCalledTimes(5);
    expect(scenarioTx.$queryRaw.mock.invocationCallOrder[4]).toBeLessThan(
      tx.contract.create.mock.invocationCallOrder[0]
    );
  });

  it("does not create a contract when scenario mapping is inactive or not exact", async () => {
    const tx = {
      contractBusinessTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-version-1",
          templateId: "template-1",
          status: "published"
        })
      },
      contractBusinessTemplate: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-1",
          contractTypeKey: "material_purchase"
        })
      },
      contractBusinessScenario: {
        findUnique: jest.fn().mockResolvedValue({ id: "scenario-1", active: true })
      },
      contractScenarioTemplateMapping: {
        findUnique: jest.fn().mockResolvedValue({
          id: "mapping-1",
          active: true,
          businessScenarioId: "scenario-1",
          contractTypeKey: "equipment_rental",
          businessTemplateVersionId: "template-version-1"
        })
      },
      contract: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(installDraftLocks(tx))
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.createDraft(
        {
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          businessTemplateVersionId: "template-version-1",
          businessScenarioId: "scenario-1",
          scenarioTemplateMappingId: "mapping-1"
        },
        "contract-user"
      )
    ).rejects.toThrow("不是同一精确映射");
    expect(tx.contract.create).not.toHaveBeenCalled();
  });

  it("rejects draft creation when selected template type does not match input type", async () => {
    const tx = {
      contractBusinessTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-version-1",
          templateId: "template-1",
          status: "published",
          fieldSchema: [],
          billSchema: [],
          clauseSchema: [],
          attachmentSchema: [],
          validationSchema: []
        })
      },
      contractBusinessTemplate: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-1",
          contractTypeKey: "equipment_rental"
        })
      },
      contract: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(installDraftLocks(tx))
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.createDraft(
        {
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          businessTemplateVersionId: "template-version-1"
        },
        "contract-user"
      )
    ).rejects.toThrow("所选模板与合同类型不一致，请重新选择匹配的模板");

    expect(tx.contract.create).not.toHaveBeenCalled();
  });

  it.each([
    [
      "template version missing",
      null,
      undefined,
      "未找到所选合同模板，请重新选择后再新建合同"
    ],
    [
      "template version unpublished",
      { id: "template-version-1", templateId: "template-1", status: "draft" },
      undefined,
      "所选合同模板尚未发布，不能用于新建合同"
    ],
    [
      "template master missing",
      { id: "template-version-1", templateId: "template-1", status: "published" },
      null,
      "未找到合同模板主信息，请重新选择模板后重试"
    ]
  ])(
    "rejects draft creation when %s",
    async (_case, templateVersion, template, message) => {
      const tx = {
        contractBusinessTemplateVersion: {
          findUnique: jest.fn().mockResolvedValue(templateVersion)
        },
        contractBusinessTemplate: {
          findUnique: jest.fn().mockResolvedValue(template)
        },
        contract: {
          create: jest.fn()
        }
      };
      const prisma = {
        $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
          callback(installDraftLocks(tx))
        )
      } as unknown as PrismaService;
      const service = new ContractService(prisma, audit as never);

      await expect(
        service.createDraft(
          {
            projectId: "project-1",
            contractTypeKey: "material_purchase",
            businessTemplateVersionId: "template-version-1"
          },
          "contract-user"
        )
      ).rejects.toThrow(message);

      expect(tx.contract.create).not.toHaveBeenCalled();
    }
  );

  it("uploads a signed contract archive file and waits for director confirmation", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "seal_approved_pending_archive"
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "pending_archive_confirm"
        })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1"
        })
      },
      contractArchiveFile: {
        create: jest.fn().mockResolvedValue({
          id: "archive-file-1",
          status: "pending_confirm"
        })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const files = {
      assertCanDownloadFile: jest.fn().mockResolvedValue({ id: "file-1" })
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      files as never
    );

    const result = await service.uploadArchiveFile("contract-version-1", "user-contract-staff", {
      fileId: "file-1"
    });

    expect(result.status).toBe("pending_confirm");
    expect(files.assertCanDownloadFile).toHaveBeenCalledWith(tx, "file-1", "user-contract-staff");
    expect(tx.contractArchiveFile.create).toHaveBeenCalledWith({
      data: {
        contractVersionId: "contract-version-1",
        fileId: "file-1",
        uploadedByUserId: "user-contract-staff",
        status: "pending_confirm"
      }
    });
    expect(tx.contractVersion.update).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      data: { status: "pending_archive_confirm" }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "user-contract-staff",
      action: "contract.archive.upload",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        fileId: "file-1",
        archiveFileId: "archive-file-1"
      }
    });
  });

  it("合同版本不存在时不能上传归档文件", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn()
      },
      contractArchiveFile: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const files = {
      assertCanDownloadFile: jest.fn()
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      files as never
    );

    await expect(
      service.uploadArchiveFile("contract-version-missing", "user-contract-staff", {
        fileId: "file-1"
      })
    ).rejects.toThrow("未找到合同版本，请刷新合同台账后重试");
    expect(files.assertCanDownloadFile).not.toHaveBeenCalled();
    expect(tx.contractArchiveFile.create).not.toHaveBeenCalled();
  });

  it("合同尚未完成用章审批时不能上传归档文件", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "in_approval"
        }),
        update: jest.fn()
      },
      contractArchiveFile: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const files = {
      assertCanDownloadFile: jest.fn()
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      files as never
    );

    await expect(
      service.uploadArchiveFile("contract-version-1", "user-contract-staff", {
        fileId: "file-1"
      })
    ).rejects.toThrow("当前合同尚不能上传签字归档文件，请先完成合同审批和用章审批");
    expect(files.assertCanDownloadFile).not.toHaveBeenCalled();
    expect(tx.contractArchiveFile.create).not.toHaveBeenCalled();
  });

  it("合同归档文件服务不可用时不能上传归档文件", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "seal_approved_pending_archive"
        }),
        update: jest.fn()
      },
      contractArchiveFile: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.uploadArchiveFile("contract-version-1", "user-contract-staff", {
        fileId: "file-1"
      })
    ).rejects.toThrow("合同归档文件服务暂不可用，请稍后重试或联系管理员");
    expect(tx.contractArchiveFile.create).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
  });

  it("submits a draft and freezes the locked contract name when the draft omits the inherited name", async () => {
    const version = {
      id: "contract-version-1",
      contractId: "contract-1",
      changeType: "original",
      status: "draft",
      contractGovernanceVersion: 1,
      draftRevision: 4,
      amountCents: BigInt(5000000),
      pricingNature: "fixed_total",
      amountLimitType: "capped",
      readinessSnapshot: null,
      templateSnapshot: { fieldSchema: [] },
      clauseSnapshot: [],
      draftData: {
        contractName: "",
        companyEntitySelection: {
          id: "entity-1",
          versionId: "entity-version-3",
          versionNo: 3,
          name: "旧名称",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: "旧地址"
        }
      }
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "user-contract-staff",
          voidedAt: null,
          code: null,
          name: "锁内主单合同名称",
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          companyEntityId: "entity-1",
          companyEntityName: "旧名称"
        }),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: BigInt(200000000) }])
      },
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({
name: "签批人甲",
          id: "entity-1",
          isActive: true,
          dataStatus: "complete",
          currentVersionNo: 3
        })
      },
      companyEntityVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "entity-version-3",
          companyEntityId: "entity-1",
          versionNo: 3,
          name: "云南某建设有限公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: "昆明市"
        })
      },
      approvalInstance: {
        create: jest.fn().mockResolvedValue({ id: "approval-1" })
      },
      contractDraftEditLease: {
        findUnique: jest.fn().mockResolvedValue({
          holderUserId: "user-contract-staff",
          tokenHash: createHash("sha256")
            .update("opaque-lease-token")
            .digest("hex"),
          expiresAt: new Date(Date.now() + 120_000)
        })
      },
      contractDraftSubmissionRequest: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const readiness = {
      check: jest.fn().mockResolvedValue({
        blocking: [],
        warnings: [],
        checkedRevision: 4
      }),
      freeze: jest.fn().mockResolvedValue({
        draftRevision: 4,
        layoutTemplateVersionId: "layout-1",
        internalReviewDocument: { id: "document-1" }
      })
    };
    const numbering = {
      allocateDaily: jest.fn().mockResolvedValue("HT-20260728-001")
    };
    const frozenRoute = [
      {
        name: "合同部主管",
        mode: "any",
        roleKeys: ["contract_director"],
        candidateUserIds: ["director-1"],
        candidateUserIdsByRole: { contract_director: ["director-1"] }
      },
      {
        name: "物资主管",
        mode: "any",
        roleKeys: ["material_director"],
        candidateUserIds: ["material-1"],
        candidateUserIdsByRole: { material_director: ["material-1"] }
      },
      {
        name: "项目经理",
        mode: "any",
        roleKeys: ["project_manager"],
        candidateUserIds: ["manager-1"],
        candidateUserIdsByRole: { project_manager: ["manager-1"] }
      },
      {
        name: "财务主管",
        mode: "any",
        roleKeys: ["finance_director"],
        candidateUserIds: ["finance-1"],
        candidateUserIdsByRole: { finance_director: ["finance-1"] }
      },
      {
        name: "董事长/总经理",
        mode: "any",
        roleKeys: ["chairman", "general_manager"],
        candidateUserIds: ["chairman-1"],
        candidateUserIdsByRole: { chairman: ["chairman-1"], general_manager: [] }
      }
    ];
    const routes = { freezeNewContractRoute: jest.fn().mockResolvedValue(frozenRoute) };
    const formalFiles = {
      freezeFromCounterparty: jest.fn().mockResolvedValue(null),
      freeze: jest.fn().mockResolvedValue({
        id: "formal-1",
        fileId: "file-formal-1",
        contentSha256: "a".repeat(64),
        pageCount: 3,
        sourceRevision: 4
      })
    };
    const authorizations = {
      freeze: jest.fn().mockResolvedValue([
        { side: "first_party", required: false, authorization: null },
        { side: "counterparty", required: false, authorization: null }
      ])
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      readiness as never,
      numbering as never,
      routes as never,
      formalFiles as never,
      authorizations as never
    );
    connectBusinessEntryFixture(service, tx, version, "user-contract-staff");

    const blankNameFailure = await service.submitApproval(
      "contract-version-1",
      "user-contract-staff",
      {
        expectedRevision: 4,
        idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457100"
      },
      "opaque-lease-token"
    ).catch((error: unknown) => error);
    expect(blankNameFailure).toBeInstanceOf(BadRequestException);
    expect((blankNameFailure as BadRequestException).getResponse()).toMatchObject({
      valid: false,
      sceneKey: "contract_basic",
      errors: [expect.objectContaining({
        code: "required_field",
        fieldKey: "contractName"
      })]
    });
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect((tx as unknown as {
      businessEntrySubmissionSnapshot: { create: jest.Mock };
    }).businessEntrySubmissionSnapshot.create).not.toHaveBeenCalled();
    expect(tx.contractDraftSubmissionRequest.create).not.toHaveBeenCalled();
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.contract.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    Reflect.deleteProperty(version.draftData, "contractName");

    const result = await service.submitApproval(
      "contract-version-1",
      "user-contract-staff",
      {
        expectedRevision: 4,
        idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125"
      },
      "opaque-lease-token"
    );

    expect(result).toMatchObject({
      contractVersionId: "contract-version-1",
      approvalInstanceId: "approval-1",
      status: "in_approval",
      formalCode: "HT-20260728-001",
      draftRevision: 4,
      firstSubmittedAt: expect.any(String),
      businessEntrySnapshot: expect.objectContaining({
        values: expect.objectContaining({ contractName: "锁内主单合同名称" })
      })
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: "Serializable" }
    );
    const lockSql = tx.$queryRaw.mock.calls.map(([query]) => query.strings?.join(" ") ?? "");
    expect(lockSql[0]).toContain('FOR UPDATE OF c');
    expect(lockSql[1]).toContain('FROM "ContractVersion"');
    expect(lockSql.some((sql) => sql.includes('FROM "ContractAuthorization"'))).toBe(true);
    expect(lockSql.some((sql) => sql.includes('FROM "ContractFormalFile"'))).toBe(true);
    const projectLockIndex = lockSql.findIndex((sql) => sql.includes('FROM "Project"'));
    expect(projectLockIndex).toBeGreaterThan(1);
    const companyLockIndex = lockSql.findIndex((sql) => sql.includes('FROM "CompanyEntity"'));
    const authorizationLockIndex = lockSql.findIndex((sql) => sql.includes('FROM "ContractAuthorization"'));
    expect(projectLockIndex).toBeGreaterThan(1);
    expect(companyLockIndex).toBeGreaterThan(projectLockIndex);
    expect(companyLockIndex).toBeLessThan(authorizationLockIndex);
    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith({
      where: {
        id: "contract-version-1",
        status: "draft",
        draftRevision: 4
      },
      data: expect.objectContaining({
        status: "in_approval",
        taxFactStatus: "frozen",
        taxFactsFrozenAt: expect.any(Date),
        firstSubmittedAt: expect.any(Date),
        companyEntityIdSnapshot: "entity-1",
        companyEntityVersionId: "entity-version-3",
        companyEntityNameSnapshot: "云南某建设有限公司",
        companyEntityCreditCodeSnapshot: "91350211M000100Y46",
        companyEntityRegisteredAddressSnapshot: "昆明市",
        readinessSnapshot: {
          blocking: [],
          warnings: [],
          checkedRevision: 4
        },
        templateSnapshot: expect.objectContaining({
          submissionSnapshot: expect.objectContaining({
            draftRevision: 4,
            formalCode: "HT-20260728-001",
            governance: expect.objectContaining({ version: 1 })
          })
        }),
        clauseSnapshot: []
      })
    });
    expect(tx.contract.updateMany).toHaveBeenCalledWith({
      where: {
        id: "contract-1",
        ownerUserId: "user-contract-staff",
        voidedAt: null
      },
      data: {
        ownerUserId: "user-contract-staff",
        code: "HT-20260728-001"
      }
    });
    expect(tx.approvalInstance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        flowType: "contract.approve",
        businessType: "contract_version",
        businessId: "contract-version-1",
        status: "in_progress",
        currentNodeIndex: 0,
        frozenNodes: frozenRoute.map(node => ({ ...node, originatorUserIds: ["original-contract-creator"] })),
        applicantUserId: "user-contract-staff"
      })
    });
    expect(routes.freezeNewContractRoute).toHaveBeenCalledWith(
      tx,
      {
        id: "contract-1",
        projectId: "project-1",
        contractTypeKey: "material_purchase"
      },
      "user-contract-staff"
    );
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "user-contract-staff",
      action: "contract.approval.submit",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        fromStatus: "draft",
        toStatus: "in_approval",
        formalCode: "HT-20260728-001",
        draftRevision: 4,
        governanceSubmissionSnapshot: expect.objectContaining({ version: 1 }),
        submissionSnapshot: expect.objectContaining({
          draftRevision: 4,
          formalCode: "HT-20260728-001"
        })
      }
    });
    expect(numbering.allocateDaily).toHaveBeenCalledWith(tx, "HT");
    expect(tx.contractNumberTombstone.findUnique).toHaveBeenCalledWith({
      where: { formalCode: "HT-20260728-001" },
      select: { id: true }
    });
    expect(tx.contractDraftSubmissionRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125",
        contractVersionId: "contract-version-1",
        expectedRevision: 4,
        applicantUserId: "user-contract-staff",
        approvalInstanceId: "approval-1",
        formalCode: "HT-20260728-001",
        requestSha256: expect.stringMatching(/^[0-9a-f]{64}$/u),
        responseSnapshot: expect.objectContaining({
          approvalInstanceId: "approval-1",
          formalCode: "HT-20260728-001"
        })
      })
    });
    expect(authorizations.freeze).toHaveBeenCalledWith(
      tx,
      expect.objectContaining(version)
    );
    expect(formalFiles.freeze).toHaveBeenCalledWith(
      tx,
      expect.objectContaining(version)
    );
    expect(formalFiles.freeze.mock.invocationCallOrder[0])
      .toBeLessThan(authorizations.freeze.mock.invocationCallOrder[0]);
  });

  it("prefers the confirmed counterparty bridge over the legacy approval PDF freeze", async () => {
    const version = {
      id: "contract-version-1",
      contractId: "contract-1",
      changeType: "original",
      status: "draft",
      contractGovernanceVersion: 1,
      draftRevision: 4,
      amountCents: BigInt(5000000),
      pricingNature: "fixed_total",
      amountLimitType: "capped",
      readinessSnapshot: null,
      templateSnapshot: { fieldSchema: [] },
      clauseSnapshot: [],
      draftData: {
        contractName: "合成合同",
        companyEntitySelection: {
          id: "entity-1",
          versionId: "entity-version-3",
          versionNo: 3,
          name: "旧名称",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: "旧地址"
        }
      }
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "user-contract-staff",
          voidedAt: null,
          code: null,
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          companyEntityId: "entity-1",
          companyEntityName: "旧名称"
        }),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: BigInt(200000000) }])
      },
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({
name: "签批人甲",
          id: "entity-1",
          isActive: true,
          dataStatus: "complete",
          currentVersionNo: 3
        })
      },
      companyEntityVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "entity-version-3",
          companyEntityId: "entity-1",
          versionNo: 3,
          name: "云南某建设有限公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: "昆明市"
        })
      },
      approvalInstance: {
        create: jest.fn().mockResolvedValue({ id: "approval-1" })
      },
      contractDraftEditLease: {
        findUnique: jest.fn().mockResolvedValue({
          holderUserId: "user-contract-staff",
          tokenHash: createHash("sha256")
            .update("opaque-lease-token")
            .digest("hex"),
          expiresAt: new Date(Date.now() + 120_000)
        })
      },
      contractDraftSubmissionRequest: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const readiness = {
      check: jest.fn().mockResolvedValue({
        blocking: [],
        warnings: [],
        checkedRevision: 4
      }),
      freeze: jest.fn().mockResolvedValue({
        draftRevision: 4,
        layoutTemplateVersionId: "layout-1",
        counterpartySignedPreview: { id: "preview-1" }
      })
    };
    const numbering = {
      allocateDaily: jest.fn().mockResolvedValue("HT-20260728-001")
    };
    const frozenRoute = [
      {
        name: "合同部主管",
        mode: "any",
        roleKeys: ["contract_director"],
        candidateUserIds: ["director-1"],
        candidateUserIdsByRole: { contract_director: ["director-1"] }
      },
      {
        name: "物资主管",
        mode: "any",
        roleKeys: ["material_director"],
        candidateUserIds: ["material-1"],
        candidateUserIdsByRole: { material_director: ["material-1"] }
      },
      {
        name: "项目经理",
        mode: "any",
        roleKeys: ["project_manager"],
        candidateUserIds: ["manager-1"],
        candidateUserIdsByRole: { project_manager: ["manager-1"] }
      },
      {
        name: "财务主管",
        mode: "any",
        roleKeys: ["finance_director"],
        candidateUserIds: ["finance-1"],
        candidateUserIdsByRole: { finance_director: ["finance-1"] }
      },
      {
        name: "董事长/总经理",
        mode: "any",
        roleKeys: ["chairman", "general_manager"],
        candidateUserIds: ["chairman-1"],
        candidateUserIdsByRole: { chairman: ["chairman-1"], general_manager: [] }
      }
    ];
    const routes = { freezeNewContractRoute: jest.fn().mockResolvedValue(frozenRoute) };
    const bridgeSnapshot = {
      id: "formal-bridge",
      fileId: "file-preview",
      contentSha256: "b".repeat(64),
      pageCount: 2,
      sourceRevision: 4,
      declarationSnapshot: { kind: "counterparty_bridge" }
    };
    const formalFiles = {
      freezeFromCounterparty: jest.fn().mockResolvedValue(bridgeSnapshot),
      freeze: jest.fn().mockResolvedValue({
        id: "formal-1",
        fileId: "file-formal-1",
        contentSha256: "a".repeat(64),
        pageCount: 3,
        sourceRevision: 4
      })
    };
    const authorizations = {
      freeze: jest.fn().mockResolvedValue([
        { side: "first_party", required: false, authorization: null },
        { side: "counterparty", required: false, authorization: null }
      ])
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      readiness as never,
      numbering as never,
      routes as never,
      formalFiles as never,
      authorizations as never
    );
    connectBusinessEntryFixture(service, tx, version, "user-contract-staff");

    const result = await service.submitApproval(
      "contract-version-1",
      "user-contract-staff",
      {
        expectedRevision: 4,
        idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457126"
      },
      "opaque-lease-token"
    );

    expect(result).toMatchObject({
      contractVersionId: "contract-version-1",
      approvalInstanceId: "approval-1",
      status: "in_approval",
      formalCode: "HT-20260728-001"
    });
    expect(formalFiles.freezeFromCounterparty).toHaveBeenCalledWith(
      tx,
      expect.objectContaining(version)
    );
    expect(formalFiles.freeze).not.toHaveBeenCalled();
    expect(authorizations.freeze).toHaveBeenCalled();
    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "contract-version-1" }),
        data: expect.objectContaining({
          templateSnapshot: expect.objectContaining({
            submissionSnapshot: expect.objectContaining({
              governance: expect.objectContaining({ formalFile: bridgeSnapshot })
            })
          })
        })
      })
    );
  });

  it("replays the first authoritative submission receipt before current status or lease checks", async () => {
    const responseSnapshot = {
      contractVersionId: "version-1",
      approvalInstanceId: "approval-1",
      status: "in_approval",
      formalCode: "HT-20260728-001",
      draftRevision: 8,
      firstSubmittedAt: "2026-07-28T10:00:00.000Z"
    };
    const version = {
      id: "version-1",
      contractId: "contract-1",
      status: "in_approval",
      draftRevision: 8
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractDraftSubmissionRequest: {
        findUnique: jest.fn().mockResolvedValue({
          contractVersionId: "version-1",
          expectedRevision: 8,
          applicantUserId: "owner-1",
          requestSha256: createHash("sha256")
            .update(JSON.stringify({
              applicantUserId: "owner-1",
              contractVersionId: "version-1",
              expectedRevision: 8
            }))
            .digest("hex"),
          responseSnapshot
        })
      },
      contractDraftEditLease: { findUnique: jest.fn() },
      contract: { findUnique: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ContractService(prisma as never, audit as never);

    await expect(
      service.submitApproval(
        "version-1",
        "owner-1",
        {
          expectedRevision: 8,
          idempotencyKey: "7ea6e68d-18cd-4ca7-83b8-99e7d1457125"
        },
        "expired-or-lost-token"
      )
    ).resolves.toEqual(responseSnapshot);
    expect(tx.contractDraftEditLease.findUnique).not.toHaveBeenCalled();
    expect(tx.contract.findUnique).not.toHaveBeenCalled();
  });

  it("governed submission denial keeps the draft untouched and persists a denial audit", async () => {
    const version = {
      id: "contract-version-governed",
      contractId: "contract-governed",
      changeType: "original",
      status: "draft",
      draftRevision: 2,
      contractGovernanceVersion: 1,
      amountCents: 1_000n,
      draftData: {
        companyEntitySelection: { id: "entity-1", versionNo: 1 }
      }
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-governed",
          ownerUserId: "owner-1",
          voidedAt: null,
          projectId: "project-1",
          companyEntityId: "entity-1"
        })
      },
      contractVersion: { updateMany: jest.fn() },
      companyEntity: { findUnique: jest.fn().mockResolvedValue({
name: "签批人甲",
        id: "entity-1", isActive: true, dataStatus: "complete", currentVersionNo: 1
      }) },
      companyEntityVersion: { findUnique: jest.fn().mockResolvedValue({
        id: "entity-version-1", companyEntityId: "entity-1", versionNo: 1,
        name: "我方公司", unifiedSocialCreditCode: "91350211M000100Y46",
        registeredAddress: null
      }) },
      approvalInstance: { create: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const authorizations = {
      freeze: jest.fn().mockRejectedValue(new ContractGovernanceDenial(
        "尚未明确我方是否需要授权委托书",
        "contract.authorization.submission_denied"
      ))
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        freeze: jest.fn(),
        freezeFromCounterparty: jest.fn().mockResolvedValue(null)
      } as never,
      authorizations as never
    );

    await expect(service.submitApproval(version.id, "owner-1", {}))
      .rejects.toThrow("尚未明确我方是否需要授权委托书");
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "contract.authorization.submission_denied",
      businessId: version.id
    }));
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      { isActive: false, dataStatus: "complete", currentVersionNo: 3 },
      { id: "entity-version-3", unifiedSocialCreditCode: "91350211M000100Y46" },
      "所选我方公司主体已停用，请回到基本信息重新选择"
    ],
    [
      { isActive: true, dataStatus: "legacy_incomplete", currentVersionNo: 3 },
      { id: "entity-version-3", unifiedSocialCreditCode: null },
      "所选我方公司主体资料待补全"
    ],
    [
      { isActive: true, dataStatus: "complete", currentVersionNo: 4 },
      { id: "entity-version-4", unifiedSocialCreditCode: "91350211M000100Y46" },
      "所选我方公司主体资料已更新"
    ],
    [
      { isActive: true, dataStatus: "complete", currentVersionNo: 3 },
      null,
      "我方公司主体版本缺失"
    ]
  ])("blocks an invalid company entity before snapshot freeze", async (
    entity,
    entityVersion,
    message
  ) => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "entity-1" }]),
      companyEntity: { findUnique: jest.fn().mockResolvedValue({ id: "entity-1", ...entity }) },
      companyEntityVersion: { findUnique: jest.fn().mockResolvedValue(entityVersion) }
    };
    const service = new ContractService({} as PrismaService, audit as never);
    const subject = service as unknown as {
      lockCompanyEntityForSubmission: (
        client: typeof tx,
        version: { draftData: unknown },
        contract: { companyEntityId: string }
      ) => Promise<unknown>;
    };

    await expect(subject.lockCompanyEntityForSubmission(tx, {
      draftData: {
        companyEntitySelection: {
          id: "entity-1",
          versionNo: 3
        }
      }
    }, { companyEntityId: "entity-1" })).rejects.toThrow(message);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("uses the single fixed contract-change approval route without threshold enhancement", () => {
    const service = new ContractService({} as never, {} as never) as unknown as {
      approvalNodesForVersion(version: {
        changeType: string;
        amountLimitType: string;
        changeAmountCents: bigint | null;
        originalBaseAmountCents: bigint | null;
        cumulativeIncreaseCents: bigint;
        cumulativeDecreaseCents: bigint;
      }): Array<{ name: string; mode: string; roleKeys: string[] }>;
    };

    expect(
      service.approvalNodesForVersion({
        changeType: "change",
        amountLimitType: "capped",
        changeAmountCents: 200_000n,
        originalBaseAmountCents: 1_000_000n,
        cumulativeIncreaseCents: 200_000n,
        cumulativeDecreaseCents: 0n
      })
    ).toEqual([
      {
        name: "项目经理",
        mode: "any",
        roleKeys: ["project_manager"],
        roleScopesByRole: { project_manager: "project" }
      },
      {
        name: "合同部主管",
        mode: "any",
        roleKeys: ["contract_director"],
        roleScopesByRole: { contract_director: "global" }
      },
      {
        name: "财务主管",
        mode: "any",
        roleKeys: ["finance_director"],
        roleScopesByRole: { finance_director: "global" }
      },
      {
        name: "副总经理",
        mode: "any",
        roleKeys: ["deputy_general_manager"],
        roleScopesByRole: { deputy_general_manager: "global" }
      },
      {
        name: "董事长/总经理",
        mode: "any",
        roleKeys: ["chairman", "general_manager"],
        roleScopesByRole: { chairman: "global", general_manager: "global" }
      }
    ]);
  });

  it("uses the fixed route for every change and refreezes owned original drafts", async () => {
    const routes = {
      freezeNewContractRoute: jest.fn().mockResolvedValue([{
        name: "物资主管",
        mode: "any",
        roleKeys: ["material_director"],
        candidateUserIds: ["material-1"],
        candidateUserIdsByRole: { material_director: ["material-1"] }
      }]),
      freezeContractChangeRoute: jest.fn().mockResolvedValue([{
        name: "项目经理",
        mode: "any",
        roleKeys: ["project_manager"],
        candidateUserIds: ["manager-1"],
        candidateUserIdsByRole: { project_manager: ["manager-1"] }
      }])
    };
    const service = new ContractService(
      {} as PrismaService,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      routes as never
    );
    const subject = service as unknown as {
      approvalNodesForSubmission: (
        tx: object,
        version: Record<string, unknown>,
        contract: Record<string, unknown>,
        actorUserId: string
      ) => Promise<Array<{ roleKeys: string[] }>>;
    };
    const baseVersion = {
      amountLimitType: "capped",
      changeAmountCents: null,
      originalBaseAmountCents: null,
      cumulativeIncreaseCents: 0n,
      cumulativeDecreaseCents: 0n
    };
    const baseContract = {
      id: "contract-1",
      projectId: "project-1",
      contractTypeKey: "material_purchase"
    };

    await expect(subject.approvalNodesForSubmission(
      {},
      { ...baseVersion, changeType: "original" },
      { ...baseContract, ownerUserId: null },
      "historical-handler"
    )).resolves.toEqual([{
      name: "董事长/总经理",
      mode: "any",
      roleKeys: ["chairman", "general_manager"],
      roleScopesByRole: { chairman: "global", general_manager: "global" }
    }]);
    await subject.approvalNodesForSubmission(
      {},
      { ...baseVersion, changeType: "change" },
      { ...baseContract, ownerUserId: null },
      "staff-1"
    );
    await subject.approvalNodesForSubmission(
      {},
      { ...baseVersion, changeType: "supplement" },
      { ...baseContract, ownerUserId: "staff-1" },
      "staff-1"
    );
    expect(routes.freezeContractChangeRoute).toHaveBeenCalledTimes(1);
    expect(routes.freezeNewContractRoute).not.toHaveBeenCalled();

    await subject.approvalNodesForSubmission(
      {},
      { ...baseVersion, changeType: "original" },
      { ...baseContract, ownerUserId: "staff-1" },
      "staff-1"
    );
    await subject.approvalNodesForSubmission(
      {},
      { ...baseVersion, changeType: "original" },
      { ...baseContract, ownerUserId: "staff-1" },
      "staff-1"
    );
    expect(routes.freezeNewContractRoute).toHaveBeenCalledTimes(2);
  });

  it("fails closed when an owned original draft has no route provider", async () => {
    const service = new ContractService({} as PrismaService, audit as never);
    const subject = service as unknown as {
      approvalNodesForSubmission: (
        tx: object,
        version: Record<string, unknown>,
        contract: Record<string, unknown>,
        actorUserId: string
      ) => Promise<unknown>;
    };

    await expect(subject.approvalNodesForSubmission(
      {},
      {
        changeType: "original",
        amountLimitType: "capped",
        changeAmountCents: null,
        originalBaseAmountCents: null,
        cumulativeIncreaseCents: 0n,
        cumulativeDecreaseCents: 0n
      },
      {
        id: "contract-1",
        projectId: "project-1",
        contractTypeKey: "material_purchase",
        ownerUserId: "staff-1"
      },
      "staff-1"
    )).rejects.toThrow("新合同审批路线服务暂不可用");
  });

  it("creates a governed change from complete frozen company facts without legacy party_a", async () => {
    const templateSnapshot = {
      fieldSchema: [],
      billSchema: [],
      clauseSchema: [],
      attachmentSchema: [],
      validationSchema: []
    };
    const effective = {
      id: "version-1",
      contractId: "contract-1",
      versionNo: 1,
      status: "effective",
      effectiveAt: new Date("2026-07-01T00:00:00.000Z"),
      changeType: "original",
      baseVersionId: null,
      amountCents: 1_000_000n,
      amountLimitType: "capped",
      originalBaseAmountCents: null,
      cumulativeIncreaseCents: 0n,
      cumulativeDecreaseCents: 0n,
      settlementMode: "settlement_required",
      settlementModeConfirmedByUserId: "director-1",
      settlementModeConfirmedAt: new Date("2026-07-02T00:00:00.000Z"),
      businessTemplateVersionId: "template-1",
      layoutTemplateVersionId: null,
      pricingNature: "fixed_total",
      amountSource: "manual",
      amountAdjustmentReason: null,
      invoiceType: "vat_special",
      taxMode: "single_rate",
      defaultTaxRatePercent: null,
      taxFactStatus: "frozen",
      taxFactSource: "contract_document",
      taxFactExplanation: null,
      taxFactEvidenceFileId: null,
      taxFactRevision: 1,
      companyEntityIdSnapshot: "entity-1",
      companyEntityVersionId: "entity-version-3",
      companyEntityNameSnapshot: "我方建设公司",
      companyEntityCreditCodeSnapshot: "91350211M000100Y46",
      companyEntityRegisteredAddressSnapshot: null,
      draftData: {},
      templateSnapshot,
      clauseSnapshot: []
    };
    const contract = {
      id: "contract-1",
      ownerUserId: "owner-1",
      voidedAt: null,
      code: "HT-001",
      source: "system",
      contractTypeKey: "material_purchase",
      companyEntityName: "我方建设公司",
      counterparty: "乙方公司"
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([contract]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ id: "version-1", contractId: "contract-1" }),
        findFirst: jest.fn()
          .mockResolvedValueOnce(effective)
          .mockResolvedValueOnce({ versionNo: 1 })
          .mockResolvedValueOnce(null),
        findMany: jest.fn().mockResolvedValue([effective]),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "version-2",
          ...data
        }))
      },
      contractPartySnapshot: {
        findMany: jest.fn().mockResolvedValue([{
          roleKey: "party_b",
          displayOrder: 1,
          businessPartyVersionId: "party-b-version-1",
          snapshot: { name: "乙方公司", attachments: [] }
        }]),
        createMany: jest.fn()
      },
      contractBill: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn() },
      contractBillRow: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-1",
          originalText: "原付款条款"
        }),
        create: jest.fn().mockResolvedValue({ id: "terms-2" })
      },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(service.createChangeDraft("version-1", {
      changeType: "change",
      changeReason: "补充工程量",
      changeDirection: "increase",
      changeAmountCents: "100000"
    }, "owner-1")).resolves.toMatchObject({ id: "version-2" });

    expect(tx.contractVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyEntityIdSnapshot: "entity-1",
        companyEntityVersionId: "entity-version-3",
        companyEntityNameSnapshot: "我方建设公司",
        companyEntityCreditCodeSnapshot: "91350211M000100Y46",
        companyEntityRegisteredAddressSnapshot: null,
        contractGovernanceVersion: 1,
        settlementMode: "settlement_required",
        settlementModeSource: "inherited",
        settlementModeConfirmedByUserId: "director-1"
      })
    });
  });

  it("keeps historical supplement agreements read-only and rejects new supplement drafts", async () => {
    const prisma = { $transaction: jest.fn() } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(service.createChangeDraft("version-1", {
      changeType: "supplement" as never,
      changeReason: "客户端伪造补充协议",
      changeDirection: "increase",
      changeAmountCents: "100"
    }, "owner-1")).rejects.toThrow("新建流程仅支持合同变更");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("labels an unfrozen historical supplement projection without inventing an approval route", () => {
    const service = new ContractService({} as PrismaService, audit as never) as unknown as {
      changeVersionProjection: (version: {
        id: string;
        contractId: string;
        versionNo: number;
        changeType: string;
        status: string;
        amountCents: bigint;
        baseVersionId: string | null;
        supersedesVersionId: string | null;
        changeReason: string | null;
        changeDirection: string | null;
        changeAmountCents: bigint | null;
        originalBaseAmountCents: bigint | null;
        cumulativeIncreaseCents: bigint;
        cumulativeDecreaseCents: bigint;
        amountLimitType: string;
      }) => { approvalRouteLabel: string; approvalRoute: unknown[] };
    };

    const projection = service.changeVersionProjection({
      id: "version-2",
      contractId: "contract-1",
      versionNo: 2,
      changeType: "supplement",
      status: "effective",
      amountCents: 1_100_000n,
      baseVersionId: "version-1",
      supersedesVersionId: "version-1",
      changeReason: "历史补充协议",
      changeDirection: "increase",
      changeAmountCents: 100_000n,
      originalBaseAmountCents: 1_000_000n,
      cumulativeIncreaseCents: 100_000n,
      cumulativeDecreaseCents: 0n,
      amountLimitType: "capped"
    });

    expect(projection.approvalRoute).toEqual([]);
    expect(projection.approvalRouteLabel).toBe("历史路线未冻结");
  });

  it("still blocks governed change drafts that lack both frozen company facts and legacy party_a", () => {
    const service = new ContractService({} as PrismaService, audit as never) as unknown as {
      prepareChangeDraftSource: (input: Record<string, unknown>) => {
        ok: boolean;
        reason?: string;
      };
    };

    const result = service.prepareChangeDraftSource({
      contract: {
        source: "system",
        contractTypeKey: "material_purchase",
        companyEntityName: "我方建设公司",
        counterparty: "乙方公司"
      },
      latest: {
        templateSnapshot: {
          fieldSchema: [],
          billSchema: [],
          clauseSchema: [],
          attachmentSchema: [],
          validationSchema: []
        },
        companyEntityIdSnapshot: null,
        companyEntityVersionId: null,
        companyEntityNameSnapshot: null,
        companyEntityCreditCodeSnapshot: null
      },
      parties: [{
        roleKey: "party_b",
        displayOrder: 1,
        businessPartyVersionId: "party-b-version-1",
        snapshot: { name: "乙方公司", attachments: [] }
      }],
      bills: [],
      sourceTerms: { id: "terms-1" }
    });

    expect(result).toEqual({
      ok: false,
      reason: "当前生效合同缺少完整签约主体快照，不能发起合同变更"
    });
  });

  it("rejects approval submission when the contract amount is zero", async () => {
    const version = {
      id: "contract-version-1",
      contractId: "contract-1",
      status: "draft",
      draftRevision: 4,
      amountCents: BigInt(0),
      readinessSnapshot: null,
      templateSnapshot: { fieldSchema: [] },
      clauseSnapshot: []
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      projectOwnerContract: { findMany: jest.fn() },
      contractVersion: {
        findMany: jest.fn(),
        updateMany: jest.fn()
      },
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({
name: "签批人甲",
          id: "entity-1",
          isActive: true,
          dataStatus: "complete",
          currentVersionNo: 1
        })
      },
      companyEntityVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "entity-version-1",
          companyEntityId: "entity-1",
          versionNo: 1,
          name: "我方公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: null
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: null,
          voidedAt: null,
          code: "HT-JGXM-2026-材料-001",
          projectId: "project-1"
        }),
        findMany: jest.fn(),
        updateMany: jest.fn()
      },
      approvalInstance: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.submitApproval("contract-version-1", "user-contract-staff")
    ).rejects.toThrow("合同金额必须大于 0，不能提交零金额或负数合同审批");
    expect(tx.projectOwnerContract.findMany).not.toHaveBeenCalled();
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
  });

  it("submits a zero-amount unlimited framework only after real readiness checks pass", async () => {
    const version = {
      id: "contract-version-framework",
      contractId: "contract-framework",
      changeType: "original",
      status: "draft",
      draftRevision: 1,
      amountCents: 0n,
      pricingNature: "framework",
      amountLimitType: "unlimited",
      amountSource: "bill_sum",
      amountAdjustmentReason: null,
      invoiceType: "vat_special",
      taxMode: "single_rate",
      defaultTaxRatePercent: new Prisma.Decimal("13"),
      taxFactStatus: "draft",
      taxFactSource: "contract_document",
      taxFactRevision: 2,
      taxFactsFrozenAt: null,
      layoutTemplateVersionId: "layout-1",
      readinessSnapshot: null,
      templateSnapshot: {
        fieldSchema: [],
        billSchema: [{
          key: "main_bill",
          name: "劳务范围清单",
          amountRole: "included",
          pricingMode: "tax_inclusive",
          quantityScale: 2,
          unitPriceScale: 2,
          required: true,
          columns: [{ key: "item_name", label: "工作内容", type: "text", required: true }]
        }],
        clauseSchema: [{
          key: "payment",
          title: "付款条款",
          numberingMode: "automatic",
          required: true,
          content: {}
        }],
        attachmentSchema: [],
        validationSchema: [{
          key: "payment_basis",
          level: "block",
          targetClauseKey: "payment",
          requiredPhrases: ["结算", "付款"],
          message: "付款条款缺少结算付款依据"
        }]
      },
      clauseSnapshot: [{
        key: "payment",
        title: "付款条款",
        numberingMode: "automatic",
        required: true,
        content: { text: "按实际发生量结算后付款" }
      }],
      draftData: {
        contractName: "合成合同",
        companyEntitySelection: {
          id: "entity-1",
          versionId: "entity-version-1",
          versionNo: 1,
          name: "我方公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: null
        }
      }
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractVersion: {
        findUnique: jest.fn().mockImplementation(async () => version),
        findMany: jest.fn(),
        updateMany: jest.fn().mockImplementation(async ({ data }: {
          data: Record<string, unknown>;
        }) => {
          if (data["pricingNature"] !== undefined) {
            Object.assign(version, {
              draftData: data["draftData"],
              clauseSnapshot: data["clauseSnapshot"],
              pricingNature: data["pricingNature"],
              amountSource: data["amountSource"],
              amountCents: data["amountCents"],
              amountAdjustmentReason: data["amountAdjustmentReason"],
              invoiceType: data["invoiceType"],
              taxMode: data["taxMode"],
              defaultTaxRatePercent: data["defaultTaxRatePercent"],
              taxFactStatus: data["taxFactStatus"],
              taxFactSource: data["taxFactSource"],
              taxFactRevision: version.taxFactRevision + 1,
              taxFactsFrozenAt: data["taxFactsFrozenAt"],
              layoutTemplateVersionId: data["layoutTemplateVersionId"],
              draftRevision: version.draftRevision + 1
            });
          }
          return { count: 1 };
        })
      },
      projectOwnerContract: { findMany: jest.fn() },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-framework",
          ownerUserId: "staff-1",
          voidedAt: null,
          code: null,
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          companyEntityId: "entity-1"
        }),
        findMany: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({
name: "签批人甲",
          id: "entity-1",
          isActive: true,
          dataStatus: "complete",
          currentVersionNo: 1
        })
      },
      companyEntityVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "entity-version-1",
          name: "我方公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: null
        })
      },
      contractBill: {
        findMany: jest.fn().mockResolvedValue([{
          id: "bill-1",
          billKey: "main_bill",
          amountRole: "included",
          taxInclusiveAmountCents: 0n
        }])
      },
      contractBillRow: {
        findMany: jest.fn().mockResolvedValue([{
          contractBillId: "bill-1",
          itemName: "零星劳务",
          unit: "项",
          quantity: null,
          unitPrice: new Prisma.Decimal("1000"),
          taxRate: new Prisma.Decimal("13"),
          taxRateSource: "version_default",
          pricingFactStatus: "confirmed",
          taxInclusiveAmountCents: null,
          taxExclusiveAmountCents: null,
          taxAmountCents: null,
          customData: { item_name: "零星劳务" }
        }])
      },
      contractPartySnapshot: {
        findMany: jest.fn().mockResolvedValue([
          { id: "party-a", roleKey: "party_a", displayOrder: 0, snapshot: { name: "我方公司" } },
          { id: "party-b", roleKey: "party_b", displayOrder: 1, snapshot: { name: "合成相对方" } }
        ])
      },
      contractLayoutTemplateVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "layout-1",
          layoutTemplateId: "layout-template-1",
          status: "published"
        })
      },
      contractLayoutTemplate: {
        findUnique: jest.fn().mockResolvedValue({
          id: "layout-template-1",
          contractTypeKey: "material_purchase"
        })
      },
      contractGeneratedDocument: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([{
          id: "document-1",
          purpose: "internal_review",
          status: "success",
          sourceRevision: 2,
          layoutTemplateVersionId: "layout-1"
        }])
      },
      contractNegotiationRound: { findMany: jest.fn().mockResolvedValue([]) },
      contractOfflineRevision: { findMany: jest.fn().mockResolvedValue([]) },
      contractDocumentComparison: { findMany: jest.fn().mockResolvedValue([]) },
      contractDocumentDifference: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-1",
          originalText: "按实际发生量结算后付款"
        }),
        update: jest.fn().mockResolvedValue({ id: "terms-1" })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([{
          id: "stage-1", paymentTermsVersionId: "terms-1", name: "进度款", stageType: "progress",
          basis: "current_settlement", ratioBps: 10000, fixedAmountCents: null,
          triggerAnchor: "settlement_effective", triggerEvent: "结算归档确认生效", dueDays: 0,
          advanceDeductionMode: "none", advanceDeductionRatioBps: null,
          advanceDeductionStartRatioBps: null, requiresInvoice: true,
          allowsEarlyPayment: false, allowsInstallments: true, retentionBps: null,
          originalText: "按实际发生量结算后付款", createdAt: new Date("2026-07-01T00:00:00.000Z")
        }]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      approvalInstance: { create: jest.fn().mockResolvedValue({ id: "approval-1" }) },
      auditLog: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const readiness = new ContractReadinessService();
    const numbering = {
      allocateDaily: jest.fn().mockResolvedValue("HT-FRAMEWORK-001")
    };
    const frozenRoute = [{
      name: "董事长/总经理",
      mode: "any",
      roleKeys: ["chairman", "general_manager"],
      candidateUserIds: ["chairman-1"],
      candidateUserIdsByRole: { chairman: ["chairman-1"], general_manager: [] }
    }];
    const routes = { freezeNewContractRoute: jest.fn().mockResolvedValue(frozenRoute) };
    const workbench = new ContractWorkbenchService(
      prisma as never,
      audit as never,
      readiness
    );
    const service = new ContractService(
      prisma as never,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      readiness as never,
      numbering as never,
      routes as never
    );
    connectBusinessEntryFixture(service, tx, version, "staff-1");

    await workbench.saveDraft("contract-version-framework", "staff-1", {
      expectedRevision: 1,
      draftData: { contractName: "合成合同" },
      clauses: version.clauseSnapshot,
      pricingNature: "framework",
      amountSource: "bill_sum",
      taxFacts: {
        invoiceType: "vat_special",
        taxMode: "single_rate",
        defaultTaxRatePercent: "13",
        source: "contract_document"
      },
      layoutTemplateVersionId: "layout-1",
      paymentTermsOriginalText: "按实际发生量结算后付款",
      paymentStages: [{
        name: "进度款",
        basis: "current_settlement",
        ratioBps: 10000,
        triggerEvent: "结算归档确认生效",
        dueDays: 0,
        requiresInvoice: true,
        allowsInstallments: true,
        originalText: "按实际发生量结算后付款"
      }]
    });
    expect(version).toMatchObject({
      pricingNature: "framework",
      amountLimitType: "unlimited",
      amountSource: "bill_sum",
      amountCents: 0n,
      draftRevision: 2,
      invoiceType: "vat_special",
      defaultTaxRatePercent: new Prisma.Decimal("13")
    });
    expect(tx.paymentTermsVersion.update).toHaveBeenCalled();
    expect(tx.paymentTermsStage.createMany).toHaveBeenCalled();

    const invalidReadiness = await readiness.check(
      {
        ...tx,
        contractBillRow: {
          findMany: jest.fn().mockResolvedValue([{
            contractBillId: "bill-1",
            itemName: "",
            unit: "项",
            quantity: null,
            unitPrice: null,
            taxRate: null,
            taxRateSource: "version_default",
            pricingFactStatus: "draft",
            taxInclusiveAmountCents: null,
            taxExclusiveAmountCents: null,
            taxAmountCents: null,
            customData: {}
          }])
        }
      } as never,
      { ...version, defaultTaxRatePercent: null, clauseSnapshot: [] } as never,
      { contractTypeKey: "material_purchase" }
    );
    expect(invalidReadiness.blocking.map((item) => item.key)).toEqual(
      expect.arrayContaining([
        "clause.payment",
        "payment_basis",
        "bill.main_bill.row.0.item_name",
        "bill.main_bill.row.0.unit_price",
        "bill.main_bill.row.0.pricing_fact",
        "tax.default_rate"
      ])
    );

    const savedReadiness = await readiness.check(
      tx as never,
      version as never,
      { contractTypeKey: "material_purchase" }
    );
    expect(savedReadiness.blocking).toEqual([]);

    const frameworkResult = await service.submitApproval("contract-version-framework", "staff-1", {});
    expect(frameworkResult).toMatchObject({ status: "in_approval", amountCents: "0" });
    expect(tx.projectOwnerContract.findMany).not.toHaveBeenCalled();
    expect(tx.contract.findMany).toHaveBeenCalledWith({
      where: { id: "contract-framework" }, select: { projectId: true }, take: 2
    });
    expect(routes.freezeNewContractRoute).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ id: "contract-framework", projectId: "project-1" }),
      "staff-1"
    );
    expect(tx.approvalInstance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ frozenNodes: frozenRoute.map(node => ({ ...node, originatorUserIds: ["original-contract-creator"] })) })
    });
  });

  it("keeps numbering, status, instance and audit unwritten when route freezing fails", async () => {
    const version = {
      id: "version-route-failure",
      contractId: "contract-1",
      changeType: "original",
      status: "draft",
      draftRevision: 1,
      amountCents: 0n,
      pricingNature: "framework",
      amountLimitType: "unlimited",
      readinessSnapshot: null,
      templateSnapshot: {},
      clauseSnapshot: [],
      draftData: { companyEntitySelection: { id: "entity-1", versionNo: 1 } }
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          ownerUserId: "staff-1",
          companyEntityId: "entity-1",
          code: null,
          voidedAt: null
        }),
        updateMany: jest.fn()
      },
      contractVersion: { updateMany: jest.fn() },
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({
name: "签批人甲",
          id: "entity-1",
          isActive: true,
          dataStatus: "complete",
          currentVersionNo: 1
        })
      },
      companyEntityVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "entity-version-1",
          name: "我方公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: null
        })
      },
      approvalInstance: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const readiness = {
      check: jest.fn().mockResolvedValue({ blocking: [], warnings: [], checkedRevision: 1 }),
      freeze: jest.fn().mockResolvedValue({ draftRevision: 1 })
    };
    const numbering = { allocateDaily: jest.fn() };
    const routes = {
      freezeNewContractRoute: jest.fn().mockRejectedValue(
        new BadRequestException("物资主管没有可审批本合同的人员，请先完善岗位配置")
      )
    };
    const service = new ContractService(
      { $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)) } as never,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      readiness as never,
      numbering as never,
      routes as never
    );

    await expect(service.submitApproval(
      "version-route-failure",
      "staff-1",
      {}
    )).rejects.toThrow("物资主管没有可审批本合同的人员");
    expect(numbering.allocateDaily).not.toHaveBeenCalled();
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.contract.updateMany).not.toHaveBeenCalled();
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("continues approval submission when downstream amounts exceed the effective owner contract", async () => {
    const version = {
      id: "contract-version-1",
      contractId: "contract-1",
      status: "draft",
      draftRevision: 4,
      amountCents: BigInt(5000000),
      readinessSnapshot: null,
      templateSnapshot: { fieldSchema: [] },
      clauseSnapshot: [],
      draftData: {
        contractName: "合成合同",
        companyEntitySelection: {
          id: "entity-1",
          versionId: "entity-version-1",
          versionNo: 1,
          name: "我方公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: null
        }
      }
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: BigInt(10000000) }])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "contract-old",
            versionNo: 1,
            status: "effective",
            amountCents: BigInt(6000000)
          }
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "user-contract-staff",
          voidedAt: null,
          code: null,
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          companyEntityId: "entity-1",
          companyEntityName: "我方公司"
        }),
        findMany: jest.fn().mockResolvedValue([{ id: "contract-old" }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      approvalInstance: {
        create: jest.fn().mockResolvedValue({ id: "approval-1" })
      },
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({
name: "签批人甲",
          id: "entity-1",
          isActive: true,
          dataStatus: "complete",
          currentVersionNo: 1
        })
      },
      companyEntityVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "entity-version-1",
          companyEntityId: "entity-1",
          versionNo: 1,
          name: "我方公司",
          unifiedSocialCreditCode: "91350211M000100Y46",
          registeredAddress: null
        })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const readiness = {
      check: jest.fn().mockResolvedValue({
        blocking: [],
        warnings: [],
        checkedRevision: 4
      }),
      freeze: jest.fn().mockResolvedValue({
        draftRevision: 4,
        layoutTemplateVersionId: "layout-1"
      })
    };
    const numbering = {
      allocateDaily: jest.fn().mockResolvedValue("HT-JGXM-2026-材料-002")
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      readiness as never,
      numbering as never
    );
    connectBusinessEntryFixture(service, tx, version, "user-contract-staff");

    await expect(
      service.submitApproval("contract-version-1", "user-contract-staff", {})
    ).resolves.toMatchObject({ status: "in_approval" });
    expect(numbering.allocateDaily).toHaveBeenCalledWith(tx, "HT");
    expect(tx.approvalInstance.create).toHaveBeenCalled();
    expect(tx.projectOwnerContract.findMany).not.toHaveBeenCalled();
  });

  it("blocks approval submission when readiness check returns blocking issues", async () => {
    const version = {
      id: "contract-version-1",
      contractId: "contract-1",
      status: "draft",
      draftRevision: 4,
      readinessSnapshot: null,
      templateSnapshot: { fieldSchema: [] },
      clauseSnapshot: []
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractVersion: {
        updateMany: jest.fn()
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "user-contract-staff",
          voidedAt: null,
          code: null,
          projectId: "project-1",
          contractTypeKey: "material_purchase",
          companyEntityId: null,
          companyEntityName: null
        }),
        updateMany: jest.fn()
      },
      approvalInstance: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const readiness = {
      check: jest.fn().mockResolvedValue({
        blocking: [{ key: "field.x", section: "fields", message: "缺少必填字段" }],
        warnings: [],
        checkedRevision: 4
      }),
      freeze: jest.fn()
    };
    const numbering = {
      allocateDaily: jest.fn()
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      readiness as never,
      numbering as never
    );

    await expect(
      service.submitApproval("contract-version-1", "user-contract-staff", {})
    ).rejects.toMatchObject({
      message: "合同资料尚未满足提交审批条件，请按阻断项补齐后再提交"
    });
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(numbering.allocateDaily).not.toHaveBeenCalled();
  });

  it("requires the readiness service for an owned workbench contract", async () => {
    const version = {
      id: "contract-version-1",
      contractId: "contract-1",
      status: "draft"
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: "user-contract-staff",
          voidedAt: null
        })
      }
    };
    const service = new ContractService(
      {
        $transaction: jest.fn(
          async (callback: (transaction: typeof tx) => unknown) => callback(tx)
        )
      } as unknown as PrismaService,
      audit as never
    );

    await expect(
      service.submitApproval("contract-version-1", "user-contract-staff")
    ).rejects.toThrow("合同提交审批服务暂不可用");
  });

  it.each([
    [
      "voided",
      { id: "contract-1", ownerUserId: "user-contract-staff", voidedAt: new Date() },
      "作废合同不能提交审批，请重新选择有效合同"
    ],
    [
      "non-owner",
      { id: "contract-1", ownerUserId: "another-user", voidedAt: null },
      "只有合同经办人可以提交该合同审批"
    ]
  ])("rejects %s contract approval submission", async (_case, contract, message) => {
    const version = {
      id: "contract-version-1",
      contractId: "contract-1",
      status: "draft"
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractVersion: {
        updateMany: jest.fn()
      },
      contract: { findUnique: jest.fn().mockResolvedValue(contract) },
      approvalInstance: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const service = new ContractService(
      {
        $transaction: jest.fn(
          async (callback: (transaction: typeof tx) => unknown) => callback(tx)
        )
      } as unknown as PrismaService,
      audit as never
    );

    await expect(
      service.submitApproval("contract-version-1", "user-contract-staff")
    ).rejects.toThrow(message);
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
  });

  it.each([
    ["missing owner", null],
    ["another owner", "another-user"]
  ])(
    "fails closed with forbidden for structured submission by %s",
    async (_case, ownerUserId) => {
      const version = {
        id: "contract-version-1",
        contractId: "contract-1",
        changeType: "original",
        status: "draft",
        draftRevision: 8
      };
      const tx = {
        $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
        contractDraftSubmissionRequest: {
          findUnique: jest.fn().mockResolvedValue(null)
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            ownerUserId,
            voidedAt: null
          })
        }
      };
      const service = new ContractService(
        {
          $transaction: jest.fn(
            async (callback: (transaction: typeof tx) => unknown) =>
              callback(tx)
          )
        } as unknown as PrismaService,
        audit as never
      );

      await expect(
        service.submitApproval(
          "contract-version-1",
          "user-contract-staff",
          {
            expectedRevision: 8,
            idempotencyKey: "d0ad030e-e97c-443c-a27b-cc631b24e059"
          },
          "opaque-lease-token"
        )
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  );

  it("rejects submission when a draft-status version already has signed formal evidence", async () => {
    const version = {
      id: "contract-version-1",
      contractId: "contract-1",
      changeType: "original",
      status: "draft",
      draftRevision: 8,
      hasSignedFormalFile: true
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractDraftSubmissionRequest: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contract: { findUnique: jest.fn() }
    };
    const service = new ContractService(
      {
        $transaction: jest.fn(
          async (callback: (transaction: typeof tx) => unknown) =>
            callback(tx)
        )
      } as unknown as PrismaService,
      audit as never
    );

    await expect(
      service.submitApproval(
        "contract-version-1",
        "user-contract-staff",
        {
          expectedRevision: 8,
          idempotencyKey: "bd774fd1-ae2a-4b15-bec2-13f82bcb635f"
        },
        "opaque-lease-token"
      )
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: "DRAFT_NOT_EDITABLE"
      })
    });
    expect(tx.contract.findUnique).not.toHaveBeenCalled();
  });

  it("replays a matching submission receipt after signed formal evidence appears", async () => {
    const idempotencyKey = "5dcab069-33a5-4475-b2d1-f3e52e560b7f";
    const version = {
      id: "contract-version-1",
      contractId: "contract-1",
      changeType: "original",
      status: "in_seal",
      draftRevision: 8,
      hasSignedFormalFile: true
    };
    const responseSnapshot = {
      contractVersionId: "contract-version-1",
      approvalInstanceId: "approval-1",
      formalCode: "HT-20260730-001",
      status: "in_approval"
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractDraftSubmissionRequest: {
        findUnique: jest.fn().mockResolvedValue({
          idempotencyKey,
          contractVersionId: "contract-version-1",
          expectedRevision: 8,
          applicantUserId: "user-contract-staff",
          requestSha256: createHash("sha256").update(JSON.stringify({
            applicantUserId: "user-contract-staff",
            contractVersionId: "contract-version-1",
            expectedRevision: 8
          })).digest("hex"),
          responseSnapshot
        })
      },
      contract: { findUnique: jest.fn() }
    };
    const service = new ContractService(
      {
        $transaction: jest.fn(
          async (callback: (transaction: typeof tx) => unknown) =>
            callback(tx)
        )
      } as unknown as PrismaService,
      audit as never
    );

    await expect(
      service.submitApproval(
        "contract-version-1",
        "user-contract-staff",
        { expectedRevision: 8, idempotencyKey },
        "opaque-lease-token"
      )
    ).resolves.toEqual(responseSnapshot);
    expect(tx.contract.findUnique).not.toHaveBeenCalled();
  });

  it("rejects a submit status CAS conflict without creating approval", async () => {
    const version = {
      id: "contract-version-1",
      contractId: "contract-1",
      status: "draft",
      draftRevision: 1,
      amountCents: BigInt(5000000),
      readinessSnapshot: null,
      templateSnapshot: {},
      clauseSnapshot: [],
      draftData: { contractName: "合成合同", companyEntitySelection: { id: "entity-1" } }
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: BigInt(200000000) }])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: null,
          voidedAt: null,
          code: "HT-LEGACY-001",
          projectId: "project-1"
        }),
        findMany: jest.fn().mockResolvedValue([])
      },
      approvalInstance: { create: jest.fn().mockResolvedValue({ id: "approval-1" }) }
    };
    attachApprovalSignatureFixture(tx);
    const service = new ContractService(
      {
        $transaction: jest.fn(
          async (callback: (transaction: typeof tx) => unknown) => callback(tx)
        )
      } as unknown as PrismaService,
      audit as never
    );
    connectBusinessEntryFixture(service, tx, version, "user-contract-staff");

    await expect(
      service.submitApproval("contract-version-1", "user-contract-staff")
    ).rejects.toThrow("合同提交审批时数据已变化，请刷新合同后重试");
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects a submit parent CAS conflict without creating approval", async () => {
    const version = {
      id: "contract-version-1",
      contractId: "contract-1",
      status: "draft",
      draftRevision: 1,
      amountCents: BigInt(5000000),
      readinessSnapshot: null,
      templateSnapshot: {},
      clauseSnapshot: [],
      draftData: { contractName: "合成合同", companyEntitySelection: { id: "entity-1" } }
    };
    const tx = {
      $queryRaw: submitQueryLocks(version),
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: BigInt(200000000) }])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          ownerUserId: null,
          voidedAt: null,
          code: "HT-LEGACY-001",
          projectId: "project-1"
        }),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      approvalInstance: { create: jest.fn().mockResolvedValue({ id: "approval-1" }) }
    };
    attachApprovalSignatureFixture(tx);
    const service = new ContractService(
      {
        $transaction: jest.fn(
          async (callback: (transaction: typeof tx) => unknown) => callback(tx)
        )
      } as unknown as PrismaService,
      audit as never
    );
    connectBusinessEntryFixture(service, tx, version, "user-contract-staff");

    await expect(
      service.submitApproval("contract-version-1", "user-contract-staff")
    ).rejects.toThrow("合同提交审批时数据已变化，请刷新合同后重试");
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("approves a contract version and moves it to pending seal", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT,
          contractGovernanceVersion: 1
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "approved_pending_seal",
          contractGovernanceVersion: 1
        }),
        findMany: jest.fn().mockResolvedValue([{
          contractId: "contract-1",
          amountCents: 5000000n,
          signingSubjectType: "our_company"
        }])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"],
              candidateUserIdsByRole: { chairman: ["chairman-1"], general_manager: [] },
              candidateUserIds: ["chairman-1"]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "chairman-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([{ id: "sig-version-chair", fileId: "sig-chair", contentSha256: "a".repeat(64) }])
        .mockResolvedValueOnce([{ id: "sig-chair", contentSha256: "a".repeat(64), storageStatus: "active" }]),
      ...approvalRoleTables("chairman")
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const seals = { ensurePendingTask: jest.fn().mockResolvedValue({ id: "seal-1" }) };
    attachContractCreationAuditFixture(tx);
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      seals as never
    );

    const result = await service.reviewApproval("contract-version-1", "chairman-1", {
      ...contractReviewCoordinates(),
      decision: "approve"
    });

    expect(result.status).toBe("approved_pending_seal");
    expect(tx.contractVersion.update).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      data: { status: "approved_pending_seal" }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: {
        currentNodeIndex: 1,
        status: "approved"
      }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "approve",
        actorUserId: "chairman-1",
        comment: undefined,
        approvedRoleKey: "chairman",
        representedUserId: "chairman-1",
        metadata: {
          approverName: "签批人甲",
          ownerContractRisk: {
            status: "clear",
            ownerContractAmountCents: "5000000",
            downstreamContractAmountCents: "5000000",
            excessAmountCents: "0"
          }
        },
        signatureFileIdSnapshot: "sig-chair",
        signatureSha256Snapshot: "a".repeat(64),
        signatureVersionIdSnapshot: "sig-version-chair"
      }
    });
    expect(seals.ensurePendingTask).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ id: "contract-version-1", status: "approved_pending_seal" }),
      "approval-instance-1",
      "applicant-1",
      "chairman-1"
    );
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "chairman-1",
      action: "contract.approval.approve",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        fromStatus: "in_approval",
        toStatus: "approved_pending_seal",
        nodeName: "董事长/总经理",
        approvedRoleKey: "chairman",
        representedUserId: "chairman-1",
        ...contractReviewCoordinates(),
        ownerContractRisk: {
          status: "clear",
          ownerContractAmountCents: "5000000",
          downstreamContractAmountCents: "5000000",
          excessAmountCents: "0"
        }
      }
    });
  });

  it("合同终审后审批单生成失败不回滚审批，并记录可重试事实", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT,
          contractGovernanceVersion: 1
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "approved_pending_seal",
          contractGovernanceVersion: 1
        }),
        findMany: jest.fn().mockResolvedValue([{
          contractId: "contract-1",
          amountCents: 5000000n,
          signingSubjectType: "our_company"
        }])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [{
            name: "董事长/总经理",
            mode: "any",
            roleKeys: ["chairman", "general_manager"],
            candidateUserIdsByRole: { chairman: ["chairman-1"], general_manager: [] },
            candidateUserIds: ["chairman-1"]
          }]
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "chairman-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([{ id: "sig-version-chair", fileId: "sig-chair", contentSha256: "a".repeat(64) }])
        .mockResolvedValueOnce([{ id: "sig-chair", contentSha256: "a".repeat(64), storageStatus: "active" }]),
      ...approvalRoleTables("chairman")
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const approvalForms = {
      generateForInstance: jest.fn().mockRejectedValue(new Error("PDF renderer unavailable"))
    };
    const seals = { ensurePendingTask: jest.fn().mockResolvedValue({ id: "seal-1" }) };
    attachContractCreationAuditFixture(tx);
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      undefined,
      approvalForms as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      seals as never
    );

    await expect(service.reviewApproval("contract-version-1", "chairman-1", {
      ...contractReviewCoordinates(),
      decision: "approve"
    })).resolves.toMatchObject({ status: "approved_pending_seal" });

    expect(seals.ensurePendingTask).toHaveBeenCalledTimes(1);
    expect(approvalForms.generateForInstance).toHaveBeenCalledWith(
      "approval-instance-1",
      "chairman-1"
    );
    expect(audit.record).toHaveBeenCalledWith(prisma, {
      actorUserId: "chairman-1",
      action: "contract.approval_form.generate_failed",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        approvalInstanceId: "approval-instance-1",
        errorType: "Error",
        retryAvailable: true
      }
    });
  });

  it("合同经办人兼当前合同部主管时按合同部主管节点自审并归因", async () => {
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "contract-director-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([{ id: "signature-version-1", fileId: "signature-file-1", contentSha256: "a".repeat(64) }])
        .mockResolvedValueOnce([{ id: "signature-file-1", storageStatus: "active", contentSha256: "a".repeat(64) }]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "in_approval"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [
            {
              name: "合同部主管",
              mode: "any",
              roleKeys: ["contract_director"],
              candidateUserIdsByRole: { contract_director: ["contract-director-1"] },
              roleScopesByRole: { contract_director: "global" }
            },
            {
              name: "项目经理",
              mode: "any",
              roleKeys: ["project_manager"]
            }
          ],
          applicantUserId: "contract-director-1"
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() },
      ...approvalRoleTables("contract_director"),
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { projectId: string | null } }) =>
          Promise.resolve(where.projectId === null ? [{ positionId: "position-contract-director" }] : [])
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-contract-director", key: "contract_director" }
        ])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);

    await expect(service.reviewApproval("contract-version-1", "contract-director-1", {
      ...contractReviewCoordinates(),
      decision: "approve",
      selfReviewReason: "项目合同经办与合同部主管由本人兼任",
      confirmationPassword: "current-password"
    })).resolves.toMatchObject({ status: "in_approval" });
    expect(auth.confirmPassword).toHaveBeenCalledWith("contract-director-1", "current-password");
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: { currentNodeIndex: 1, status: "in_progress" }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "contract-director-1",
        approvedRoleKey: "contract_director",
        representedUserId: "contract-director-1",
        metadata: { selfReview: true, selfReviewReason: "项目合同经办与合同部主管由本人兼任", approverName: "签批人甲" }
      })
    });
  });

  it("全局合同部主管冻结节点拒绝已转为本项目同岗位的经办人自审", async () => {
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "contract-director-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([{ id: "signature-version-1", fileId: "signature-file-1", contentSha256: "a".repeat(64) }])
        .mockResolvedValueOnce([{ id: "signature-file-1", storageStatus: "active", contentSha256: "a".repeat(64) }]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [{
            name: "合同部主管",
            mode: "any",
            roleKeys: ["contract_director"],
            candidateUserIdsByRole: { contract_director: ["contract-director-1"] },
            roleScopesByRole: { contract_director: "global" }
          }, {
            name: "项目经理",
            mode: "any",
            roleKeys: ["project_manager"]
          }],
          applicantUserId: "contract-director-1"
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() },
      ...approvalRoleTables("contract_director"),
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { projectId: string | null } }) =>
          Promise.resolve(where.projectId === null ? [] : [{ positionId: "position-contract-director" }])
        )
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-contract-director", key: "contract_director" }
        ])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);

    await expect(service.reviewApproval("contract-version-1", "contract-director-1", {
      ...contractReviewCoordinates(),
      decision: "approve",
      selfReviewReason: "已调任项目合同部主管",
      confirmationPassword: "current-password"
    })).rejects.toThrow("当前账号无权处理该合同审批节点");
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  });

  it("合同部主管兼经办人不能跳过项目经理节点", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [{
            name: "项目经理",
            mode: "any",
            roleKeys: ["project_manager"]
          }],
          applicantUserId: "contract-director-1"
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() },
      ...approvalRoleTables("contract_director")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);

    await expect(service.reviewApproval("contract-version-1", "contract-director-1", {
      ...contractReviewCoordinates(),
      decision: "approve",
      selfReviewReason: "不能跳过",
      confirmationPassword: "current-password"
    })).rejects.toThrow("当前账号无权处理该合同审批节点");
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  });

  function contractLeaderSelfReviewFixture() {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "approved_pending_seal"
        }),
        findMany: jest.fn().mockResolvedValue([{
          contractId: "contract-1",
          amountCents: 5000000n,
          signingSubjectType: "our_company"
        }])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ],
          applicantUserId: "leader-1"
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);
    return { service, tx };
  }

  it("合同转交后原创建人审批仍须自审确认", async () => {
    const { service, tx } = contractLeaderSelfReviewFixture();
    const instance = await tx.approvalInstance.findFirst();
    tx.approvalInstance.findFirst.mockResolvedValue({ ...instance, applicantUserId: "receiver" });
    tx.$queryRaw.mockImplementation(async (query: { strings: string[] }) => query.strings.join("").includes('"AuditLog"') ? [{ actorUserId: "leader-1" }] : []);
    await expect(service.reviewApproval("contract-version-1", "leader-1", {
      ...contractReviewCoordinates(), decision: "approve"
    })).rejects.toThrow("请填写自审原因");
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
  });

  it.each([[], [{ actorUserId: "a" }, { actorUserId: "b" }]])("合同创建来源缺失或多义时拒绝审批且零写入", async (...rows) => {
    const { service, tx } = contractLeaderSelfReviewFixture();
    const instance = await tx.approvalInstance.findFirst();
    tx.approvalInstance.findFirst.mockResolvedValue({ ...instance, applicantUserId: "receiver" });
    tx.$queryRaw.mockImplementation(async (query: { strings: string[] }) => query.strings.join("").includes('"AuditLog"') ? rows : []);
    await expect(service.reviewApproval("contract-version-1", "leader-1", {
      ...contractReviewCoordinates(), decision: "approve"
    })).rejects.toThrow("联系合同主管核实");
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
  });

  it.each([
    [
      { decision: "approve", confirmationPassword: "top-secret" },
      "董事长或总经理审批自己发起的业务时，请填写自审原因"
    ],
    [
      { decision: "approve", selfReviewReason: "业务紧急" },
      "董事长或总经理自审前，请输入当前密码完成二次确认"
    ]
  ] as const)("合同领导自审缺少确认事实时零写入", async (input, message) => {
    const { service, tx } = contractLeaderSelfReviewFixture();

    await expect(service.reviewApproval("contract-version-1", "leader-1", {
      ...contractReviewCoordinates(),
      ...input
    })).rejects.toThrow(message);
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("合同领导自审当前密码错误时零写入", async () => {
    auth.confirmPassword.mockRejectedValue(new Error("当前密码不正确，请重新输入"));
    const { service, tx } = contractLeaderSelfReviewFixture();

    await expect(
      service.reviewApproval("contract-version-1", "leader-1", {
        ...contractReviewCoordinates(),
        decision: "approve",
        selfReviewReason: "业务紧急",
        confirmationPassword: "wrong-password"
      })
    ).rejects.toThrow("当前密码不正确，请重新输入");
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("合同领导自审成功后只记录修剪后的原因和自审标记", async () => {
    const { service, tx } = contractLeaderSelfReviewFixture();

    await service.reviewApproval("contract-version-1", "leader-1", {
      ...contractReviewCoordinates(),
      decision: "approve",
      selfReviewReason: "  业务紧急且由本人发起  ",
      confirmationPassword: "top-secret"
    });

    expect(auth.confirmPassword).toHaveBeenCalledWith("leader-1", "top-secret");
    const actionMetadata = tx.approvalActionLog.create.mock.calls[0]?.[0].data.metadata;
    const auditMetadata = audit.record.mock.calls[0]?.[1].metadata;
    expect(actionMetadata).toEqual({
      approverName: "签批人甲",
      selfReview: true,
      selfReviewReason: "业务紧急且由本人发起",
      ownerContractRisk: {
        status: "clear",
        ownerContractAmountCents: "5000000",
        downstreamContractAmountCents: "5000000",
        excessAmountCents: "0"
      }
    });
    expect(auditMetadata).toEqual(expect.objectContaining({
      selfReview: true,
      selfReviewReason: "业务紧急且由本人发起"
    }));
    expect(JSON.stringify(actionMetadata)).not.toContain("confirmationPassword");
    expect(JSON.stringify(actionMetadata)).not.toContain("top-secret");
    expect(JSON.stringify(auditMetadata)).not.toContain("confirmationPassword");
    expect(JSON.stringify(auditMetadata)).not.toContain("top-secret");
  });

  it("lets a standing delegate approve a contract node as the delegator's role", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "approved_pending_seal"
        }),
        findMany: jest.fn().mockResolvedValue([{
          contractId: "contract-1",
          amountCents: 5000000n,
          signingSubjectType: "our_company"
        }])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ projectId: "project-1" }),
        findMany: jest.fn().mockResolvedValue([{ id: "contract-1" }])
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 5000000n }])
      },
      userPosition: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { userId: string; projectId: string | null } }) =>
          Promise.resolve(
            where.userId === "delegator-1" && where.projectId === null
              ? [{ positionId: "position-chairman" }]
              : []
          )
        )
      },
      position: {
        findMany: jest.fn().mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
          Promise.resolve(where.id.in.includes("position-chairman")
            ? [{ id: "position-chairman", key: "chairman" }]
            : [])
        )
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true, name: "原审批人乙" }) }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const delegations = {
      activeDelegatorIds: jest.fn().mockResolvedValue(["delegator-1"])
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      delegations as never
    );

    const result = await service.reviewApproval("contract-version-1", "delegate-user-1", {
      ...contractReviewCoordinates(),
      decision: "approve"
    });

    expect(result.status).toBe("approved_pending_seal");
    expect(delegations.activeDelegatorIds).toHaveBeenCalledWith(tx, "delegate-user-1");
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "contract.approval.approve",
        metadata: expect.objectContaining({ approvedRoleKey: "chairman" })
      })
    );
  });

  it("rejects a contract approval and closes the approval instance", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "approval_rejected"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      ...approvalRoleTables("general_manager")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    const result = await service.reviewApproval("contract-version-1", "general-manager-1", {
      ...contractReviewCoordinates(),
      decision: "reject",
      comment: "合同条款需调整"
    });

    expect(result.status).toBe("approval_rejected");
    expect(tx.contractVersion.update).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      data: {
        status: "approval_rejected",
        taxFactStatus: "draft",
        taxFactsFrozenAt: null,
        endedAt: expect.any(Date)
      }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: {
        currentNodeIndex: 0,
        status: "rejected"
      }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "reject",
        actorUserId: "general-manager-1",
        comment: "合同条款需调整",
        approvedRoleKey: "general_manager",
        representedUserId: "general-manager-1"
      }
    });
  });

  it("rejects unsupported contract approval decisions before the transaction", async () => {
    const prisma = {
      $transaction: jest.fn()
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.reviewApproval("contract-version-1", "chairman-1", {
        decision: "invalid"
      } as never)
    ).rejects.toThrow("不支持的合同审批处理方式，请刷新页面后重试");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("requires a comment when rejecting or returning contract approval", async () => {
    const prisma = {
      $transaction: jest.fn()
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.reviewApproval("contract-version-1", "chairman-1", {
        ...contractReviewCoordinates(),
        decision: "reject",
        comment: "   "
      })
    ).rejects.toMatchObject({
      status: 400,
      response: {
        statusCode: 400,
        message: "请填写审批意见，说明驳回或退回原因"
      }
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("合同版本不存在时不能处理审批", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.reviewApproval("contract-version-missing", "chairman-1", {
        ...contractReviewCoordinates(),
        decision: "approve"
      })
    ).rejects.toThrow("未找到合同版本，请刷新合同台账后重试");
    expect(tx.approvalInstance.findFirst).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
  });

  it("合同版本不在审批中时不能处理审批", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "approved_pending_seal",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({
            id: "approval-instance-1",
            applicantUserId: "contract-staff-1",
            currentNodeIndex: 1,
            updatedAt: new Date("2026-08-02T01:00:02.000Z"),
            status: "approved",
            frozenNodes: [{
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"],
              candidateUserIdsByRole: {
                chairman: ["chairman-1"],
                general_manager: []
              },
              candidateUserIds: ["chairman-1"]
            }]
          })
          .mockResolvedValueOnce(null)
      },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.reviewApproval("contract-version-1", "chairman-1", {
        ...contractReviewCoordinates(),
        decision: "approve"
      })
    ).rejects.toMatchObject({
      status: 409,
      response: { code: "CONTRACT_APPROVAL_REVIEW_CONFLICT" }
    });
    expect(tx.approvalInstance.findFirst).toHaveBeenCalledTimes(2);
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
  });

  it("缺少进行中的合同审批流程时不能处理审批", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({
            id: "approval-instance-1",
            applicantUserId: "contract-staff-1",
            currentNodeIndex: 0,
            updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
            status: "returned_to_applicant",
            frozenNodes: [{
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }]
          })
          .mockResolvedValueOnce(null)
      },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.reviewApproval("contract-version-1", "chairman-1", {
        ...contractReviewCoordinates(),
        decision: "approve"
      })
    ).rejects.toMatchObject({
      status: 409,
      response: { code: "CONTRACT_APPROVAL_REVIEW_CONFLICT" }
    });
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
  });

  it("当前合同审批节点异常时不能处理审批", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: []
        })
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.reviewApproval("contract-version-1", "chairman-1", {
        ...contractReviewCoordinates(),
        decision: "approve"
      })
    ).rejects.toMatchObject({
      status: 403,
      response: {
        statusCode: 403,
        message: "当前账号无权处理该合同审批节点"
      }
    });
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
  });

  it("项目经理不能越过冻结节点处理新签合同终审", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"],
              candidateUserIdsByRole: {
                chairman: ["chairman-1"],
                general_manager: []
              },
              candidateUserIds: ["chairman-1"]
            }
          ]
        })
      },
      ...approvalRoleTables("project_manager")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.reviewApproval("contract-version-1", "project-manager-1", {
        ...contractReviewCoordinates(),
        decision: "approve"
      })
    ).rejects.toMatchObject({
      status: 403,
      response: {
        statusCode: 403,
        message: "当前账号无权处理该合同审批节点"
      }
    });
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
  });

  it("rejects a contract approval to the previous node and keeps it in approval", async () => {
    const frozenNodes = [
      {
        name: "合同部主管",
        mode: "any",
        roleKeys: ["contract_director"],
        approvedRoleKeys: ["contract_director"]
      },
      {
        name: "董事长/总经理",
        mode: "any",
        roleKeys: ["chairman", "general_manager"],
        approvedRoleKeys: ["chairman"]
      }
    ];
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "in_approval"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 1,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    const result = await service.reviewApproval("contract-version-1", "chairman-1", {
      ...contractReviewCoordinates(1),
      decision: "reject_previous",
      comment: "请上一节点补充说明"
    });

    expect(result.status).toBe("in_approval");
    expect(tx.contractVersion.update).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      data: { status: "in_approval" }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: {
        currentNodeIndex: 0,
        frozenNodes: [
          {
            ...frozenNodes[0],
            approvedRoleKeys: []
          },
          {
            ...frozenNodes[1],
            approvedRoleKeys: []
          }
        ],
        status: "in_progress"
      }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "reject_previous",
        actorUserId: "chairman-1",
        comment: "请上一节点补充说明",
        approvedRoleKey: "chairman",
        representedUserId: "chairman-1"
      }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "chairman-1",
      action: "contract.approval.reject_previous",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        fromStatus: "in_approval",
        toStatus: "in_approval",
        fromNodeName: "董事长/总经理",
        toNodeName: "合同部主管",
        approvedRoleKey: "chairman",
        representedUserId: "chairman-1",
        ...contractReviewCoordinates(1)
      }
    });
  });

  it("rejects returning a contract approval to previous node from first node", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.reviewApproval("contract-version-1", "chairman-1", {
        ...contractReviewCoordinates(),
        decision: "reject_previous",
        comment: "无法退回上一节点"
      })
    ).rejects.toThrow("当前已是第一个审批节点，不能退回上一节点");
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
  });

  it("returns a contract approval to applicant as draft and closes the instance", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "draft"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      ...approvalRoleTables("general_manager")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    const result = await service.reviewApproval("contract-version-1", "general-manager-1", {
      ...contractReviewCoordinates(),
      decision: "return_to_applicant",
      comment: "退回申请人补充资料"
    });

    expect(result.status).toBe("draft");
    expect(tx.contractVersion.update).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      data: {
        status: "draft",
        taxFactStatus: "draft",
        taxFactsFrozenAt: null
      }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: { status: "returned_to_applicant" }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "return_to_applicant",
        actorUserId: "general-manager-1",
        comment: "退回申请人补充资料",
        approvedRoleKey: "general_manager",
        representedUserId: "general-manager-1"
      }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "general-manager-1",
      action: "contract.approval.return_to_applicant",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        fromStatus: "in_approval",
        toStatus: "draft",
        nodeName: "董事长/总经理",
        approvedRoleKey: "general_manager",
        representedUserId: "general-manager-1",
        ...contractReviewCoordinates()
      }
    });
  });

  it("transfers the current contract approval node", async () => {
    const frozenNodes = [
      {
        name: "董事长/总经理",
        mode: "any",
        roleKeys: ["chairman", "general_manager"]
      }
    ];
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes
        }),
        update: jest.fn().mockResolvedValue({ id: "approval-instance-1" })
      },
      approvalActionLog: {
        create: jest.fn()
      },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const service = new ContractService(prisma as never, audit as never);

    await service.transferApproval("contract-version-1", "chairman-1", {
      toUserId: "transfer-user-1"
    });

    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: {
        frozenNodes: [
          {
            ...frozenNodes[0],
            assignments: [
              {
                kind: "transfer",
                fromUserId: "chairman-1",
                fromRoleKey: "chairman",
                toUserId: "transfer-user-1"
              }
            ]
          }
        ]
      }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "transfer",
        actorUserId: "chairman-1",
        approvedRoleKey: "chairman",
        representedUserId: "chairman-1",
        metadata: {
          kind: "transfer",
          fromUserId: "chairman-1",
          toUserId: "transfer-user-1",
          fromRoleKey: "chairman"
        }
      }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "chairman-1",
      action: "contract.approval.transfer",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        nodeName: "董事长/总经理",
        fromRoleKey: "chairman",
        toUserId: "transfer-user-1"
      }
    });
  });

  it("合同审批转交接收人无效时直接拒绝", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const service = new ContractService(prisma as never, audit as never);

    await expect(
      service.transferApproval("contract-version-1", "chairman-1", {
        toUserId: "chairman-1"
      })
    ).rejects.toThrow("请选择有效的审批接收人，不能选择当前操作人");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    [
      "合同版本不存在",
      {
        contractVersion: { findUnique: jest.fn().mockResolvedValue(null) },
        approvalInstance: { findFirst: jest.fn(), update: jest.fn() },
        approvalActionLog: { create: jest.fn() }
      },
      "未找到要处理的合同审批任务，请刷新审批中心后重试"
    ],
    [
      "合同不在审批中",
      {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "approved_pending_seal"
          })
        },
        approvalInstance: { findFirst: jest.fn(), update: jest.fn() },
        approvalActionLog: { create: jest.fn() }
      },
      "当前合同不在审批中，不能转交或委托审批"
    ],
    [
      "审批流程缺失",
      {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "in_approval"
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue(null),
          update: jest.fn()
        },
        approvalActionLog: { create: jest.fn() }
      },
      "未找到进行中的合同审批流程，请刷新审批中心后重试"
    ],
    [
      "当前审批节点异常",
      {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "in_approval"
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "approval-instance-1",
            currentNodeIndex: 0,
            frozenNodes: []
          }),
          update: jest.fn()
        },
        approvalActionLog: { create: jest.fn() }
      },
      "当前合同审批节点异常，请刷新后重试"
    ],
    [
      "当前账号无权处理",
      {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "in_approval"
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "approval-instance-1",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "董事长/总经理",
                mode: "any",
                roleKeys: ["chairman", "general_manager"]
              }
            ]
          }),
          update: jest.fn()
        },
        approvalActionLog: { create: jest.fn() },
        ...approvalRoleTables("employee")
      },
      "当前账号无权转交或委托该合同审批节点"
    ],
    [
      "合同主信息缺失",
      {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "in_approval"
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "approval-instance-1",
            currentNodeIndex: 0,
            frozenNodes: [
              {
                name: "董事长/总经理",
                mode: "any",
                roleKeys: ["chairman", "general_manager"]
              }
            ]
          }),
          update: jest.fn()
        },
        approvalActionLog: { create: jest.fn() },
        contract: { findUnique: jest.fn().mockResolvedValue(null) },
        userPosition: { findMany: jest.fn() },
        projectMember: { findMany: jest.fn() },
        position: { findMany: jest.fn() },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) }
      },
      "未找到合同主信息，请刷新合同后重试"
    ]
  ])("合同审批转交在%s时给出中文业务提示", async (_case, tx, message) => {
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const service = new ContractService(prisma as never, audit as never);

    await expect(
      service.transferApproval("contract-version-1", "chairman-1", {
        toUserId: "transfer-user-1"
      })
    ).rejects.toThrow(message);

    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("throws HTTP ConflictException instead of raw Error when transferApproval is invoked on a parallel contract round (P0-14)", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "cv-parallel",
          contractId: "c-parallel",
          status: "in_approval"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "round-parallel",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              protocolVersion: 1,
              executionMode: "parallel",
              name: "合同部主管",
              mode: "any",
              roleKeys: ["contract_director"],
              approvedRoleKeys: []
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() }
    };
    const prisma = { $transaction: jest.fn(async (cb) => cb(tx)) };
    const service = new ContractService(prisma as never, audit as never);
    await expect(
      service.transferApproval("cv-parallel", "director-1", { toUserId: "user-2" })
    ).rejects.toMatchObject({ status: 409 });
  });

  it("lets the transferred user approve a contract as the source role", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "approved_pending_seal"
        }),
        findMany: jest.fn().mockResolvedValue([{
          contractId: "contract-1",
          amountCents: 5000000n,
          signingSubjectType: "our_company"
        }])
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"],
              candidateUserIdsByRole: {
                chairman: ["chairman-1"],
                general_manager: []
              },
              candidateUserIds: ["chairman-1"],
              assignments: [
                {
                  kind: "transfer",
                  fromUserId: "chairman-1",
                  fromRoleKey: "chairman",
                  toUserId: "transfer-user-1"
                }
              ]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "transfer-user-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([{ id: "sig-version-transfer", fileId: "sig-transfer", contentSha256: "d".repeat(64) }])
        .mockResolvedValueOnce([{ id: "sig-transfer", contentSha256: "d".repeat(64), storageStatus: "active" }]),
      ...approvalRoleTables("employee")
    };
    tx.user.findUnique.mockResolvedValue({ id: "chairman-1", isActive: true, name: "董事长乙" });
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    attachContractCreationAuditFixture(tx);
    const service = new ContractService(prisma as never, audit as never);

    const result = await service.reviewApproval("contract-version-1", "transfer-user-1", {
      ...contractReviewCoordinates(),
      decision: "approve"
    });

    expect(result.status).toBe("approved_pending_seal");
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "transfer-user-1",
      action: "contract.approval.approve",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        fromStatus: "in_approval",
        toStatus: "approved_pending_seal",
        nodeName: "董事长/总经理",
        approvedRoleKey: "chairman",
        representedUserId: "chairman-1",
        ...contractReviewCoordinates(),
        ownerContractRisk: {
          status: "clear",
          ownerContractAmountCents: "5000000",
          downstreamContractAmountCents: "5000000",
          excessAmountCents: "0"
        }
      }
    });
  });

  it("delegates the current contract approval node and records delegation ledger", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn().mockResolvedValue({ id: "approval-instance-1" })
      },
      approvalActionLog: {
        create: jest.fn()
      },
      approvalDelegation: {
        create: jest.fn().mockResolvedValue({ id: "delegation-contract-1" }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      ...approvalRoleTables("general_manager")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const service = new ContractService(prisma as never, audit as never);

    await service.delegateApproval("contract-version-1", "general-manager-1", {
      toUserId: "agent-user-1"
    });

    expect(tx.approvalDelegation.create).toHaveBeenCalledWith({
      data: {
        fromUserId: "general-manager-1",
        toUserId: "agent-user-1",
        startsAt: expect.any(Date),
        endsAt: expect.any(Date),
        actionKey: "contract.approve",
        resourceType: "contract_version",
        resourceId: "contract-version-1"
      }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: {
        frozenNodes: [
          expect.objectContaining({
            assignments: [
              expect.objectContaining({
                kind: "delegate",
                fromUserId: "general-manager-1",
                fromRoleKey: "general_manager",
                toUserId: "agent-user-1",
                delegationId: "delegation-contract-1",
                startsAt: expect.any(String),
                endsAt: expect.any(String)
              })
            ]
          })
        ]
      }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "delegate",
        actorUserId: "general-manager-1",
        approvedRoleKey: "general_manager",
        representedUserId: "general-manager-1",
        metadata: {
          kind: "delegate",
          fromUserId: "general-manager-1",
          toUserId: "agent-user-1",
          fromRoleKey: "general_manager",
          delegationId: "delegation-contract-1",
          startsAt: expect.any(String),
          endsAt: expect.any(String)
        }
      }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "general-manager-1",
      action: "contract.approval.delegate",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        nodeName: "董事长/总经理",
        fromRoleKey: "general_manager",
        toUserId: "agent-user-1",
        delegationId: "delegation-contract-1",
        startsAt: expect.any(String),
        endsAt: expect.any(String)
      }
    });
  });

  it("P0-3: blocks legacy delegateApproval and transferApproval on V2 serial contract rounds", async () => {
    for (const [label, versionOverrides, frozenNodes] of [
      [
        "V2 serial protocol round",
        { numericProtocolVersion: 2 },
        [
          {
            protocolVersion: 1,
            executionMode: "serial",
            name: "项目经理",
            mode: "any",
            roleKeys: ["project_manager"],
            approvedRoleKeys: []
          }
        ]
      ],
      [
        "isSerialApprovalRound without explicit numericProtocolVersion=2",
        { numericProtocolVersion: 1 },
        [
          {
            protocolVersion: 1,
            executionMode: "serial",
            name: "合同部主管",
            mode: "any",
            roleKeys: ["contract_director"],
            approvedRoleKeys: []
          }
        ]
      ]
    ] as const) {
      const tx = {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cv-v2-1",
            contractId: "contract-v2-1",
            status: "in_approval",
            ...versionOverrides
          })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "inst-v2-1",
            currentNodeIndex: 0,
            applicantUserId: "applicant-1",
            frozenNodes
          }),
          update: jest.fn()
        },
        approvalActionLog: { create: jest.fn() },
        approvalDelegation: { create: jest.fn() },
        ...approvalRoleTables("project_manager")
      };
      const prisma = {
        $transaction: jest.fn(async (callback) => callback(tx))
      };
      const service = new ContractService(prisma as never, audit as never);

      await expect(
        service.delegateApproval("cv-v2-1", "pm-1", { toUserId: "agent-user-1" })
      ).rejects.toThrow("新版合同审批需按当前职责办理，暂不支持旧转审或旧委托入口");
      await expect(
        service.transferApproval("cv-v2-1", "pm-1", { toUserId: "agent-user-1" })
      ).rejects.toThrow("新版合同审批需按当前职责办理，暂不支持旧转审或旧委托入口");
      expect(tx.approvalInstance.update).not.toHaveBeenCalled();
      expect(tx.approvalDelegation.create).not.toHaveBeenCalled();
      expect(label).toBeTruthy();
    }
  });

  it("approves contract seal and opens signed archive upload", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "approved_pending_seal"
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "seal_approved_pending_archive"
        })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    const result = await service.approveSeal("contract-version-1", "user-contract-staff");

    expect(result.status).toBe("seal_approved_pending_archive");
    expect(tx.contractVersion.update).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      data: { status: "seal_approved_pending_archive" }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "user-contract-staff",
      action: "contract.seal.approve",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        fromStatus: "approved_pending_seal",
        toStatus: "seal_approved_pending_archive"
      }
    });
  });

  it("rejects the legacy seal-approval entry for governed contracts", async () => {
    const prisma = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ contractGovernanceVersion: 1 })
      }
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(service.approveSeal("contract-version-1", "user-contract-staff"))
      .rejects.toThrow("受治理合同请使用用章确认入口");
  });

  it.each([
    [
      "合同版本不存在",
      null,
      "未找到要用章确认的合同版本，请刷新合同台账后重试"
    ],
    [
      "合同尚未完成审批",
      { id: "contract-version-1", status: "in_approval" },
      "当前合同尚不能用章确认，请先完成合同审批"
    ]
  ])("合同用章确认在%s时给出中文业务提示", async (_case, version, message) => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(version),
        update: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.approveSeal("contract-version-1", "user-contract-staff")
    ).rejects.toThrow(message);
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("confirms a signed contract archive file and makes the version effective", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "pending_archive_confirm"
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "effective"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "material_purchase" })
      },
      contractArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({
          id: "archive-file-1",
          status: "pending_confirm"
        }),
        update: jest.fn().mockResolvedValue({
          id: "archive-file-1",
          status: "confirmed"
        })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-version-1" }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([{
          id: "stage-1",
          stageType: "progress",
          basis: "current_settlement",
          ratioBps: 8000,
          fixedAmountCents: null,
          triggerAnchor: "settlement_effective",
          dueDays: 0
        }])
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);

    const result = await service.confirmArchiveFile(
      "contract-version-1",
      "user-contract-director",
      {
        archiveFileId: "archive-file-1",
        confirmationPassword: "current-password"
      }
    );

    expect(result.status).toBe("effective");
    expect(auth.confirmPassword).toHaveBeenCalledWith(
      "user-contract-director",
      "current-password"
    );
    expect(tx.contractArchiveFile.update).toHaveBeenCalledWith({
      where: { id: "archive-file-1" },
      data: {
        confirmedByUserId: "user-contract-director",
        confirmedAt: expect.any(Date),
        status: "confirmed"
      }
    });
    expect(tx.contractVersion.update).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      data: {
        status: "effective",
        taxFactStatus: "confirmed",
        effectiveAt: expect.any(Date)
      }
    });
    expect(tx.paymentTermsStage.findMany).toHaveBeenCalledWith({
      where: { paymentTermsVersionId: "terms-version-1" },
      select: {
        id: true,
        stageType: true,
        basis: true,
        ratioBps: true,
        fixedAmountCents: true,
        triggerAnchor: true,
        dueDays: true
      }
    });
    expect(tx.paymentTermsVersion.updateMany).toHaveBeenCalledWith({
      where: { contractVersionId: "contract-version-1" },
      data: { status: "effective" }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "user-contract-director",
      action: "contract.archive.confirm",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        archiveFileId: "archive-file-1"
      }
    });
  });

  it("does not confirm archive when structured settlement payment stage is missing", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "pending_archive_confirm"
        }),
        update: jest.fn()
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "material_purchase" })
      },
      contractArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({
          id: "archive-file-1",
          status: "pending_confirm"
        }),
        update: jest.fn()
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-version-1" }),
        updateMany: jest.fn()
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([])
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);

    await expect(
      service.confirmArchiveFile("contract-version-1", "user-contract-director", {
        archiveFileId: "archive-file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("合同付款条款缺少结算款阶段");

    expect(tx.contractArchiveFile.update).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.paymentTermsVersion.updateMany).not.toHaveBeenCalled();
  });

  it("accepts a generic contract only when it has an executable frozen direct-payment stage", async () => {
    const tx = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "generic_contract" })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-version-1" })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([{
          id: "stage-direct-1",
          stageType: "progress",
          basis: "contract_amount",
          ratioBps: 10000,
          fixedAmountCents: null,
          triggerAnchor: "contract_effective",
          dueDays: 0
        }])
      }
    };
    const service = new ContractService({} as PrismaService, audit as never, auth as never);

    await expect((service as unknown as {
      assertStructuredSettlementPaymentStage(
        transaction: typeof tx,
        contractVersionId: string,
        contractId: string
      ): Promise<void>;
    }).assertStructuredSettlementPaymentStage(
      tx,
      "contract-version-1",
      "contract-1"
    )).resolves.toBeUndefined();

    expect(tx.paymentTermsStage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { paymentTermsVersionId: "terms-version-1" } })
    );
  });

  it("rejects a generic archive when any non-advance stage has ambiguous amount facts", async () => {
    const tx = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "generic_contract" })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-version-1" })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-valid",
            stageType: "progress",
            basis: "contract_amount",
            ratioBps: 5000,
            fixedAmountCents: null,
            triggerAnchor: "contract_effective",
            dueDays: 0
          },
          {
            id: "stage-ambiguous",
            stageType: "progress",
            basis: "contract_amount",
            ratioBps: 5000,
            fixedAmountCents: 50_000n,
            triggerAnchor: "contract_effective",
            dueDays: 0
          }
        ])
      }
    };
    const service = new ContractService({} as PrismaService, audit as never, auth as never);

    await expect((service as unknown as {
      assertStructuredSettlementPaymentStage(
        transaction: typeof tx,
        contractVersionId: string,
        contractId: string
      ): Promise<void>;
    }).assertStructuredSettlementPaymentStage(
      tx,
      "contract-version-1",
      "contract-1"
    )).rejects.toThrow("直接付款合同付款条款缺少可执行的直接付款阶段");
  });

  it.each([
    "material_purchase",
    "equipment_rental",
    "labor_subcontract",
    "professional_subcontract"
  ])("keeps %s on a positive current-settlement payment stage", async (contractTypeKey) => {
    const tx = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({ contractTypeKey })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-version-1" })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([{
          id: "stage-settlement-1",
          stageType: "progress",
          basis: "current_settlement",
          ratioBps: 8000,
          fixedAmountCents: null,
          triggerAnchor: "settlement_effective",
          dueDays: 0
        }])
      }
    };
    const service = new ContractService({} as PrismaService, audit as never, auth as never);

    await expect((service as unknown as {
      assertStructuredSettlementPaymentStage(
        transaction: typeof tx,
        contractVersionId: string,
        contractId: string
      ): Promise<void>;
    }).assertStructuredSettlementPaymentStage(
      tx,
      "contract-version-1",
      "contract-1"
    )).resolves.toBeUndefined();

    expect(tx.paymentTermsStage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { paymentTermsVersionId: "terms-version-1" } })
    );
  });

  it("rejects a generic contract whose frozen terms have no executable direct-payment stage", async () => {
    const tx = {
      contract: {
        findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "generic_contract" })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-version-1" })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new ContractService({} as PrismaService, audit as never, auth as never);

    await expect((service as unknown as {
      assertStructuredSettlementPaymentStage(
        transaction: typeof tx,
        contractVersionId: string,
        contractId: string
      ): Promise<void>;
    }).assertStructuredSettlementPaymentStage(
      tx,
      "contract-version-1",
      "contract-1"
    )).rejects.toThrow("直接付款合同付款条款缺少可执行的直接付款阶段");
  });

  it.each([null, "", "unsupported_contract"])(
    "fails closed when archive payment terms use unknown contract type %p",
    async (contractTypeKey) => {
      const tx = {
        contract: {
          findUnique: jest.fn().mockResolvedValue({ contractTypeKey })
        },
        paymentTermsVersion: {
          findFirst: jest.fn()
        },
        paymentTermsStage: {
          findMany: jest.fn()
        }
      };
      const service = new ContractService({} as PrismaService, audit as never, auth as never);

      await expect((service as unknown as {
        assertStructuredSettlementPaymentStage(
          transaction: typeof tx,
          contractVersionId: string,
          contractId: string
        ): Promise<void>;
      }).assertStructuredSettlementPaymentStage(
        tx,
        "contract-version-1",
        "contract-1"
      )).rejects.toThrow("合同类型不在支持范围内，不能确认归档生效");

      expect(tx.paymentTermsVersion.findFirst).not.toHaveBeenCalled();
      expect(tx.paymentTermsStage.findMany).not.toHaveBeenCalled();
    }
  );

  it("rejects contract archive confirmation without a confirmation password", async () => {
    const prisma = {
      $transaction: jest.fn()
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);

    await expect(
      service.confirmArchiveFile("contract-version-1", "user-contract-director", {
        archiveFileId: "archive-file-1",
        confirmationPassword: ""
      })
    ).rejects.toThrow("确认合同归档需要当前登录密码");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });

  it("rejects contract archive confirmation when password service is unavailable", async () => {
    const prisma = {
      $transaction: jest.fn()
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.confirmArchiveFile("contract-version-1", "user-contract-director", {
        archiveFileId: "archive-file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("当前密码校验服务暂不可用，请稍后重试或联系管理员");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects contract archive confirmation when the version is unavailable", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contractArchiveFile: {
        update: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);

    await expect(
      service.confirmArchiveFile("contract-version-missing", "user-contract-director", {
        archiveFileId: "archive-file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("未找到合同版本，请刷新合同台账后重试");
    expect(tx.contractArchiveFile.update).not.toHaveBeenCalled();
  });

  it("rejects contract archive confirmation before signed archive upload", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "seal_approved_pending_archive"
        }),
        update: jest.fn()
      },
      contractArchiveFile: {
        findFirst: jest.fn(),
        update: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);

    await expect(
      service.confirmArchiveFile("contract-version-1", "user-contract-director", {
        archiveFileId: "archive-file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("当前合同版本尚不能确认归档，请先完成用印并上传已签署合同归档文件");
    expect(tx.contractArchiveFile.findFirst).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
  });

  it("rejects contract archive confirmation when the archive file is unavailable", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "pending_archive_confirm"
        }),
        update: jest.fn()
      },
      contractArchiveFile: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);

    await expect(
      service.confirmArchiveFile("contract-version-1", "user-contract-director", {
        archiveFileId: "archive-file-missing",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("未找到待确认的合同归档文件，请刷新后重试");
    expect(tx.contractArchiveFile.update).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
  });

  it("rejects contract archive confirmation when the archive file is already handled", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "pending_archive_confirm"
        }),
        update: jest.fn()
      },
      contractArchiveFile: {
        findFirst: jest.fn().mockResolvedValue({
          id: "archive-file-1",
          status: "confirmed"
        }),
        update: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);

    await expect(
      service.confirmArchiveFile("contract-version-1", "user-contract-director", {
        archiveFileId: "archive-file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("该合同归档文件已处理，不能重复确认");
    expect(tx.contractArchiveFile.update).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
  });

  it("generates a contract PDF file and records its archive", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          versionNo: 1,
          status: "effective",
          amountCents: 1_000_000n
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-001",
          name: "钢材采购合同",
          counterparty: "供应商A"
        })
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "pdf-1" })
      },
      archiveRecord: {
        create: jest.fn().mockResolvedValue({ id: "archive-1" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const files = {
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-generated" })
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      files as never
    );

    const result = await service.generatePdfArchive("contract-version-1", "contract-staff-1");

    expect(result.pdfDocument.id).toBe("pdf-1");
    expect(files.uploadPrivateFile).toHaveBeenCalledWith({
      originalName: "HT-2026-001-v1-contract_archive.pdf",
      mimeType: "application/pdf",
      sizeBytes: expect.any(Number),
      uploadedByUserId: "contract-staff-1",
      buffer: expect.any(Buffer)
    });
    const uploadedBuffer = files.uploadPrivateFile.mock.calls[0][0].buffer as Buffer;
    const pdfText = uploadedBuffer.toString("ascii");
    expect(pdfText.slice(0, 8)).toBe("%PDF-1.4");
    expect(pdfText).toContain(pdfHexText("合同归档单"));
    expect(pdfText).toContain(pdfHexText("合同编号：HT-2026-001"));
    expect(pdfText).not.toContain("Contract Archive");
    expect(pdfText).not.toContain("Contract Code");
    expect(tx.pdfDocument.create).toHaveBeenCalledWith({
      data: {
        businessType: "contract_version",
        businessId: "contract-version-1",
        fileId: "file-generated",
        templateKey: "contract_archive"
      }
    });
  });

  it("rejects contract PDF generation when PDF service is unavailable", async () => {
    const tx = {
      pdfDocument: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never);

    await expect(
      service.generatePdfArchive("contract-version-1", "contract-staff-1")
    ).rejects.toThrow("合同归档 PDF 服务暂不可用，请稍后重试或联系管理员");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects contract PDF generation when the contract version is unavailable", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const files = {
      uploadPrivateFile: jest.fn()
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      files as never
    );

    await expect(
      service.generatePdfArchive("contract-version-missing", "contract-staff-1")
    ).rejects.toThrow("未找到合同版本，请刷新合同台账后重试");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(tx.pdfDocument.create).not.toHaveBeenCalled();
  });

  it("rejects contract PDF generation before the contract version is effective", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "pending_archive_confirm"
        })
      },
      contract: {
        findUnique: jest.fn()
      },
      pdfDocument: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const files = {
      uploadPrivateFile: jest.fn()
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      files as never
    );

    await expect(
      service.generatePdfArchive("contract-version-1", "contract-staff-1")
    ).rejects.toThrow("当前合同版本尚未生效，暂不能生成归档 PDF");
    expect(tx.contract.findUnique).not.toHaveBeenCalled();
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("rejects contract PDF generation when the contract master data is unavailable", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-missing",
          status: "effective"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const files = {
      uploadPrivateFile: jest.fn()
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      files as never
    );

    await expect(
      service.generatePdfArchive("contract-version-1", "contract-staff-1")
    ).rejects.toThrow("未找到合同主数据，请刷新合同台账后重试");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
    expect(tx.pdfDocument.create).not.toHaveBeenCalled();
  });

  it("rejects contract PDF generation when the archive already exists", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          code: "HT-2026-001",
          name: "钢材采购合同",
          counterparty: "供应商A"
        })
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({ id: "pdf-existing" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (transaction: typeof tx) => unknown) =>
        callback(tx)
      )
    } as unknown as PrismaService;
    const files = {
      uploadPrivateFile: jest.fn()
    };
    const service = new ContractService(
      prisma,
      audit as never,
      undefined,
      undefined,
      files as never
    );

    await expect(
      service.generatePdfArchive("contract-version-1", "contract-staff-1")
    ).rejects.toThrow("合同归档 PDF 已生成，请勿重复生成");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("does not confirm a contract archive when the confirmation password is wrong", async () => {
    auth.confirmPassword.mockRejectedValueOnce(new Error("当前密码不正确，请重新输入"));
    const prisma = {
      $transaction: jest.fn()
    } as unknown as PrismaService;
    const service = new ContractService(prisma, audit as never, auth as never);

    await expect(
      service.confirmArchiveFile("contract-version-1", "user-contract-director", {
        archiveFileId: "archive-file-1",
        confirmationPassword: "wrong-password"
      })
    ).rejects.toThrow("当前密码不正确，请重新输入");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("lets the applicant remind an overdue in-progress contract approval", async () => {
    const lastActivityAt = new Date("2026-06-23T00:00:00.000Z");
    const now = new Date("2026-06-25T00:00:00.000Z"); // +48h, hits the default SLA
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          currentNodeIndex: 0,
          updatedAt: lastActivityAt,
          frozenNodes: [
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ]
        })
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "action-log-1", action: "remind" })
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const contractService = new ContractService(prisma as never, audit as never);

    const result = await contractService.remindApproval("contract-version-1", "applicant-1", now);

    expect(result.action).toBe("remind");
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "remind",
        actorUserId: "applicant-1"
      }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "applicant-1",
      action: "contract.approval.remind",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        approvalInstanceId: "approval-instance-1",
        currentNodeIndex: 0,
        nodeName: "董事长/总经理",
        overdueHours: 48
      }
    });
  });

  it("rejects a contract approval reminder before the SLA has elapsed", async () => {
    const lastActivityAt = new Date("2026-06-23T00:00:00.000Z");
    const now = new Date("2026-06-24T00:00:00.000Z"); // +24h, under the default 48h SLA
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          currentNodeIndex: 0,
          updatedAt: lastActivityAt,
          frozenNodes: [
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ]
        })
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const contractService = new ContractService(prisma as never, audit as never);

    await expect(
      contractService.remindApproval("contract-version-1", "applicant-1", now)
    ).rejects.toThrow("当前合同审批还未达到催办时间，请稍后再试");
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  });

  it("rejects a contract approval reminder from a non-applicant", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          currentNodeIndex: 0,
          updatedAt: new Date("2026-06-23T00:00:00.000Z"),
          frozenNodes: [
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ]
        })
      },
      approvalActionLog: {
        findFirst: jest.fn(),
        create: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const contractService = new ContractService(prisma as never, audit as never);

    await expect(
      contractService.remindApproval(
        "contract-version-1",
        "intruder-1",
        new Date("2026-06-25T00:00:00.000Z")
      )
    ).rejects.toThrow("只有合同审批申请人可以发起催办");
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  });

  it.each([
    [
      "合同版本不存在",
      {
        contractVersion: { findUnique: jest.fn().mockResolvedValue(null) },
        approvalInstance: { findFirst: jest.fn() },
        approvalActionLog: { findFirst: jest.fn(), create: jest.fn() }
      },
      "未找到要催办的合同审批任务，请刷新审批中心后重试"
    ],
    [
      "合同不在审批中",
      {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "approved_pending_seal"
          })
        },
        approvalInstance: { findFirst: jest.fn() },
        approvalActionLog: { findFirst: jest.fn(), create: jest.fn() }
      },
      "当前合同不在审批中，不能发起催办"
    ],
    [
      "审批流程缺失",
      {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "in_approval"
          })
        },
        approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) },
        approvalActionLog: { findFirst: jest.fn(), create: jest.fn() }
      },
      "未找到进行中的合同审批流程，请刷新审批中心后重试"
    ]
  ])("合同审批催办在%s时给出中文业务提示", async (_case, tx, message) => {
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const contractService = new ContractService(prisma as never, audit as never);

    await expect(
      contractService.remindApproval(
        "contract-version-1",
        "applicant-1",
        new Date("2026-06-25T00:00:00.000Z")
      )
    ).rejects.toThrow(message);
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("lets the contract approval applicant withdraw back to draft before approval completes", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          status: "draft"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT
        }),
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT
        }]),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({ id: "approval-instance-1" })
      },
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const contractService = new ContractService(prisma as never, audit as never);

    const result = await contractService.withdrawApproval(
      "contract-version-1",
      "applicant-1",
      contractWithdrawalCoordinates
    );

    expect(result.status).toBe("draft");
    expect(tx.contractVersion.update).toHaveBeenCalledWith({
      where: { id: "contract-version-1" },
      data: {
        status: "draft",
        taxFactStatus: "draft",
        taxFactsFrozenAt: null
      }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: { status: "withdrawn" }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "withdraw",
        actorUserId: "applicant-1"
      }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "applicant-1",
      action: "contract.approval.withdraw",
      businessType: "contract_version",
      businessId: "contract-version-1",
      metadata: {
        fromStatus: "in_approval",
        toStatus: "draft",
        applicantUserId: "applicant-1",
        ...contractWithdrawalCoordinates
      }
    });
  });

  it("rejects contract approval withdrawal from a non-applicant", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "in_approval",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT
        }),
        findMany: jest.fn(),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const contractService = new ContractService(prisma as never, audit as never);

    await expect(
      contractService.withdrawApproval(
        "contract-version-1",
        "other-user",
        contractWithdrawalCoordinates
      )
    ).rejects.toThrow("只有合同审批申请人可以撤回审批");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
  });

  it.each([
    [
      "合同版本不存在",
      {
        $queryRaw: jest.fn().mockResolvedValue([]),
        contractVersion: { findUnique: jest.fn().mockResolvedValue(null), update: jest.fn() },
        approvalInstance: { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
        approvalActionLog: { create: jest.fn() }
      },
      "未找到要撤回的合同审批任务，请刷新审批中心后重试"
    ],
    [
      "审批申请人身份无法确认",
      {
        $queryRaw: jest.fn().mockResolvedValue([]),
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "in_approval",
            updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
          }),
          update: jest.fn()
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn(),
          update: jest.fn()
        },
        approvalActionLog: { create: jest.fn() }
      },
      "只有合同审批申请人可以撤回审批"
    ]
  ])("合同审批撤回在%s时给出中文业务提示", async (_case, tx, message) => {
    const prisma = {
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(
          _case === "审批申请人身份无法确认"
            ? null
            : { id: "approval-instance-1" }
        )
      },
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const contractService = new ContractService(prisma as never, audit as never);

    await expect(
      contractService.withdrawApproval(
        "contract-version-1",
        "applicant-1",
        contractWithdrawalCoordinates
      )
    ).rejects.toThrow(message);
    expect(tx.contractVersion.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects contract approval withdrawal once it has left in_approval", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "approved_pending_seal",
          updatedAt: CONTRACT_REVIEW_VERSION_UPDATED_AT
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "approved",
          currentNodeIndex: 0,
          updatedAt: CONTRACT_REVIEW_APPROVAL_UPDATED_AT
        }),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({ id: "approval-instance-1" })
      },
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const contractService = new ContractService(prisma as never, audit as never);

    await expect(
      contractService.withdrawApproval(
        "contract-version-1",
        "applicant-1",
        contractWithdrawalCoordinates
      )
    ).rejects.toMatchObject({
      response: { code: "CONTRACT_APPROVAL_WITHDRAWAL_CONFLICT" }
    });
    expect(tx.approvalInstance.findFirst).toHaveBeenCalledTimes(1);
  });

  function abandonDraftTx(overrides: Record<string, unknown> = {}) {
    return {
      $queryRaw: jest.fn().mockResolvedValue([{
        id: "contract-version-1",
        contractId: "contract-1",
        versionNo: 1,
        changeType: "original",
        status: "draft",
        draftRevision: 3,
        firstSubmittedAt: null,
        abandonedAt: null,
        abandonedByUserId: null,
        abandonReason: null,
        ownerUserId: "owner-1",
        hasHistoricalTakeoverRelation: false
      }]),
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      approvalActionLog: { count: jest.fn().mockResolvedValue(0) },
      contractFormalFile: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractAuthorization: {
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractVersionAuthorizationLink: { count: jest.fn().mockResolvedValue(0) },
      contractSealTask: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { count: jest.fn().mockResolvedValue(0) },
      settlement: { count: jest.fn().mockResolvedValue(0) },
      paymentRequest: { count: jest.fn().mockResolvedValue(0) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      contractDraftEditLease: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      contractGeneratedDocument: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      contractNegotiationRound: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractOfflineRevision: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      contractDocumentComparison: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 })
      },
      ...overrides
    };
  }

  it("keeps a never-submitted original contract as technical cleanup without an ended timestamp", async () => {
    const tx = abandonDraftTx();
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new ContractService(prisma as never, audit as never);

    const result = await service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 3,
      action: "delete_pristine_draft"
    });

    expect(result).toMatchObject({
      status: "abandoned",
      lifecycleKind: "pristine_draft",
      action: "delete_pristine_draft",
      abandonedAt: expect.any(Date),
      abandonedByUserId: "owner-1",
      idempotent: false
    });
    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ draftRevision: 3, status: "draft" }),
      data: expect.objectContaining({
        status: "abandoned",
        abandonedAt: expect.any(Date),
        abandonedByUserId: "owner-1",
        abandonReason: null,
        endedAt: null
      })
    }));
    expect(tx.contractGeneratedDocument.updateMany).toHaveBeenCalledWith({
      where: {
        contractVersionId: "contract-version-1",
        status: { in: ["queued", "processing"] }
      },
      data: { status: "stale", completedAt: expect.any(Date), errorMessage: null }
    });
    expect(tx.contractDraftEditLease.deleteMany).toHaveBeenCalledWith({
      where: { contractVersionId: "contract-version-1" }
    });
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({
      action: "contract.draft.delete",
      businessId: "contract-version-1",
      metadata: expect.objectContaining({ editLeaseClosedCount: 1 })
    }));
    expect((tx as Record<string, unknown>).contractDraftAttachment).toBeUndefined();
  });

  it("stales active offline revisions while retaining completed comparison history", async () => {
    const tx = abandonDraftTx({
      contractOfflineRevision: {
        findMany: jest.fn().mockResolvedValue([
          { id: "offline-2" },
          { id: "offline-1" }
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 2 })
      },
      contractDocumentComparison: {
        findMany: jest.fn().mockResolvedValue([
          { id: "comparison-2" },
          { id: "comparison-1" }
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 2 })
      }
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new ContractService(prisma as never, audit as never);

    await service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 3,
      action: "delete_pristine_draft"
    });

    expect(tx.contractOfflineRevision.findMany).toHaveBeenCalledWith({
      where: {
        contractVersionId: "contract-version-1",
        status: { in: ["queued", "processing"] }
      },
      orderBy: { id: "asc" },
      select: { id: true }
    });
    expect(tx.contractOfflineRevision.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["offline-2", "offline-1"] },
        status: { in: ["queued", "processing"] }
      },
      data: {
        status: "stale",
        completedAt: expect.any(Date),
        errorMessage: null
      }
    });
    expect(tx.contractDocumentComparison.findMany).toHaveBeenCalledWith({
      where: {
        status: { in: ["queued", "processing"] },
        offlineRevisionId: { in: ["offline-2", "offline-1"] }
      },
      orderBy: { id: "asc" },
      select: { id: true }
    });
    expect(tx.contractDocumentComparison.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["comparison-2", "comparison-1"] },
        status: { in: ["queued", "processing"] }
      },
      data: {
        status: "stale",
        completedAt: expect.any(Date),
        errorMessage: null
      }
    });
    expect((tx as Record<string, unknown>).contractDocumentDifference).toBeUndefined();
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        metadata: expect.objectContaining({
          negotiationRoundsClosedCount: 0,
          offlineRevisionsStaledCount: 2,
          documentComparisonsStaledCount: 2
        })
      })
    );
  });

  it("rejects application abandonment when the server still classifies a pristine draft", async () => {
    const tx = abandonDraftTx();
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new ContractService(prisma as never, audit as never);

    await expect(service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 3,
      action: "abandon_application",
      reason: "客户端动作已经过期"
    })).rejects.toThrow("当前合同仍是纯净草稿");

    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("requires application abandonment when firstSubmittedAt proves prior submission", async () => {
    const tx = abandonDraftTx({
      $queryRaw: jest.fn().mockResolvedValue([{
        id: "contract-version-1",
        contractId: "contract-1",
        versionNo: 1,
        changeType: "original",
        status: "draft",
        draftRevision: 3,
        firstSubmittedAt: new Date("2026-07-30T01:00:00.000Z"),
        abandonedAt: null,
        abandonedByUserId: null,
        abandonReason: null,
        ownerUserId: "owner-1"
      }])
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new ContractService(prisma as never, audit as never);

    await expect(service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 3,
      action: "delete_pristine_draft"
    })).rejects.toThrow("只能放弃申请");

    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("requires abandonment and a reason after the contract has approval evidence", async () => {
    const tx = abandonDraftTx({
      approvalInstance: { findMany: jest.fn().mockResolvedValue([{ id: "approval-1" }]) },
      approvalActionLog: { count: jest.fn().mockResolvedValue(1) }
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new ContractService(prisma as never, audit as never);

    await expect(service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 3,
      action: "delete_pristine_draft"
    })).rejects.toThrow("只能放弃申请");
    await expect(service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 3,
      action: "abandon_application",
      reason: "   "
    })).rejects.toThrow("放弃合同申请必须填写原因");
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("cancels a returned approval instance in the same abandonment transaction", async () => {
    const tx = abandonDraftTx({
      approvalInstance: {
        findMany: jest.fn().mockResolvedValue([{ id: "approval-returned" }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      approvalActionLog: { count: jest.fn().mockResolvedValue(1) }
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new ContractService(prisma as never, audit as never);

    await service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 3,
      action: "abandon_application",
      reason: "退回后不再继续办理"
    });

    expect(tx.approvalInstance.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["approval-returned"] },
        status: {
          in: ["approval_pending", "in_progress", "returned_to_applicant"]
        }
      },
      data: { status: "cancelled" }
    });
  });

  it("fails closed when downstream facts prove this is already a formal record", async () => {
    const tx = abandonDraftTx({
      settlement: { count: jest.fn().mockResolvedValue(1) }
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new ContractService(prisma as never, audit as never);

    await expect(service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 3,
      action: "abandon_application",
      reason: "客户端错误地把正式记录当作草稿"
    })).rejects.toThrow("正式业务事实");

    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.approvalInstance.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("routes a historical takeover version to its dedicated abandonment API", async () => {
    const tx = abandonDraftTx({
      $queryRaw: jest.fn().mockResolvedValue([{
        id: "contract-version-takeover",
        contractId: "contract-takeover",
        versionNo: 1,
        changeType: "historical_takeover",
        status: "draft",
        draftRevision: 2,
        firstSubmittedAt: null,
        abandonedAt: null,
        abandonedByUserId: null,
        abandonReason: null,
        ownerUserId: "owner-1"
      }])
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new ContractService(prisma as never, audit as never);

    await expect(service.abandonDraft(
      "contract-version-takeover",
      "owner-1",
      {
        expectedRevision: 2,
        action: "abandon_application",
        reason: "不再接管"
      }
    )).rejects.toThrow("历史接管工作台");

    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("checks abandonment authorization before the exact takeover relation gate", async () => {
    const tx = abandonDraftTx({
      $queryRaw: jest.fn().mockResolvedValue([{
        id: "contract-version-1",
        contractId: "contract-1",
        versionNo: 1,
        changeType: "original",
        status: "draft",
        draftRevision: 3,
        firstSubmittedAt: null,
        abandonedAt: null,
        abandonedByUserId: null,
        abandonReason: null,
        ownerUserId: "owner-1",
        hasHistoricalTakeoverRelation: true
      }])
    });
    const service = new ContractService({
      $transaction: jest.fn(async (callback) => callback(tx))
    } as never, audit as never);

    await expect(service.abandonDraft("contract-version-1", "intruder-1", {
      expectedRevision: 3,
      action: "abandon_application",
      reason: "不再继续"
    })).rejects.toBeInstanceOf(ForbiddenException);

    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("blocks a relation-only takeover before terminal abandonment replay with null coordinates", async () => {
    const tx = abandonDraftTx({
      $queryRaw: jest.fn().mockResolvedValue([{
        id: "contract-version-1",
        contractId: "contract-1",
        versionNo: 1,
        changeType: "original",
        status: "abandoned",
        draftRevision: 4,
        firstSubmittedAt: null,
        abandonedAt: new Date("2026-08-01T01:00:00.000Z"),
        abandonedByUserId: "owner-1",
        abandonReason: null,
        ownerUserId: "owner-1",
        hasHistoricalTakeoverRelation: true
      }])
    });
    const service = new ContractService({
      $transaction: jest.fn(async (callback) => callback(tx))
    } as never, audit as never);

    const failure = await service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 4,
      action: "delete_pristine_draft"
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(BadRequestException);
    const response = (failure as BadRequestException).getResponse();
    expect(response).toEqual(expect.objectContaining({
      code: "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED",
      projectId: null,
      takeoverId: null
    }));
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("abandons a change draft without changing the effective contract or payment terms", async () => {
    const tx = abandonDraftTx({
      $queryRaw: jest.fn().mockResolvedValue([{
        id: "contract-version-2",
        contractId: "contract-1",
        versionNo: 2,
        changeType: "change",
        status: "draft",
        draftRevision: 1,
        firstSubmittedAt: null,
        abandonedAt: null,
        abandonedByUserId: null,
        abandonReason: null,
        ownerUserId: "owner-1"
      }])
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new ContractService(prisma as never, audit as never);

    const result = await service.abandonDraft("contract-version-2", "owner-1", {
      expectedRevision: 1,
      action: "abandon_application",
      reason: "不再实施本次变更"
    });

    expect(result).toMatchObject({ lifecycleKind: "approval_draft", action: "abandon_application" });
    expect(tx.contractVersion.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "contract-version-2" }),
      data: expect.objectContaining({ abandonReason: "不再实施本次变更" })
    }));
    expect((tx as Record<string, unknown>).contract).toBeUndefined();
    expect((tx as Record<string, unknown>).paymentTermsVersion).toBeUndefined();
  });

  it("rejects a non-owner and a stale revision with explicit business errors", async () => {
    const nonOwnerTx = abandonDraftTx();
    let prisma = { $transaction: jest.fn(async (callback) => callback(nonOwnerTx)) };
    let service = new ContractService(prisma as never, audit as never);
    await expect(service.abandonDraft("contract-version-1", "other-user", {
      expectedRevision: 3,
      action: "delete_pristine_draft"
    })).rejects.toThrow("只有当前合同经办人");

    const staleTx = abandonDraftTx();
    prisma = { $transaction: jest.fn(async (callback) => callback(staleTx)) };
    service = new ContractService(prisma as never, audit as never);
    await expect(service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 2,
      action: "delete_pristine_draft"
    })).rejects.toThrow("合同草稿已被更新");
    expect(staleTx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("allows a contract director to proxy-delete a pristine draft without reason or password", async () => {
    const tx = abandonDraftTx({
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "position-director" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-director", key: "contract_director" }
        ])
      }
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ContractService(
      prisma as never,
      audit as never,
      auth as never
    );

    await expect(
      service.abandonDraft("contract-version-1", "director-1", {
        expectedRevision: 3,
        action: "delete_pristine_draft"
      })
    ).resolves.toMatchObject({
      status: "abandoned",
      lifecycleKind: "pristine_draft",
      abandonedAt: expect.any(Date),
      abandonedByUserId: "director-1",
      reason: null
    });
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        metadata: expect.objectContaining({
          proxyCleanup: true,
          ownerUserId: "owner-1",
          reason: null
        })
      })
    );
  });

  it("blocks a global super admin from proxy-deleting or abandoning another user's contract draft", async () => {
    const tx = abandonDraftTx({
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "position-admin" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-admin", key: "super_admin" }
        ])
      }
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ContractService(
      prisma as never,
      audit as never,
      auth as never
    );

    await expect(service.abandonDraft("contract-version-1", "admin-1", {
      expectedRevision: 3,
      action: "delete_pristine_draft"
    })).rejects.toThrow("只有当前合同经办人或合同部主管可以删除纯净草稿");

    await expect(service.abandonDraft("contract-version-1", "admin-1", {
      expectedRevision: 3,
      action: "abandon_application",
      reason: "管理员不得代放弃业务草稿"
    })).rejects.toThrow("只有当前合同经办人可以删除草稿或放弃申请");
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("returns the existing deleting fact for a repeated pristine-delete request", async () => {
    const tx = abandonDraftTx({
      $queryRaw: jest.fn().mockResolvedValue([{
        id: "contract-version-1",
        contractId: "contract-1",
        versionNo: 1,
        changeType: "original",
        status: "deleting",
        draftRevision: 4,
        firstSubmittedAt: null,
        abandonedAt: null,
        abandonedByUserId: null,
        abandonReason: null,
        ownerUserId: "owner-1"
      }])
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new ContractService(prisma as never, audit as never);

    await expect(service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 3,
      action: "delete_pristine_draft"
    })).resolves.toMatchObject({
      idempotent: true,
      status: "deleting",
      abandonedAt: null,
      abandonedByUserId: null
    });
    expect(tx.approvalInstance.findMany).not.toHaveBeenCalled();
    expect(tx.approvalInstance.updateMany).not.toHaveBeenCalled();
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a repeated terminal request that names the opposite lifecycle action", async () => {
    const tx = abandonDraftTx({
      $queryRaw: jest.fn().mockResolvedValue([{
        id: "contract-version-1",
        contractId: "contract-1",
        versionNo: 1,
        changeType: "original",
        status: "deleting",
        draftRevision: 4,
        firstSubmittedAt: null,
        abandonedAt: null,
        abandonedByUserId: null,
        abandonReason: null,
        ownerUserId: "owner-1"
      }])
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new ContractService(prisma as never, audit as never);

    await expect(service.abandonDraft("contract-version-1", "owner-1", {
      expectedRevision: 3,
      action: "abandon_application",
      reason: "客户端误用了相反动作"
    })).rejects.toThrow("已按另一种方式结束");
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
  });

  it("does not invent a new proxy-cleanup reason when replaying a pristine terminal fact", async () => {
    const tx = abandonDraftTx({
      $queryRaw: jest.fn().mockResolvedValue([{
        id: "contract-version-1",
        contractId: "contract-1",
        versionNo: 1,
        changeType: "original",
        status: "deleting",
        draftRevision: 4,
        firstSubmittedAt: null,
        abandonedAt: null,
        abandonedByUserId: null,
        abandonReason: null,
        ownerUserId: "owner-1"
      }]),
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "position-director" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "position-director", key: "contract_director" }
        ])
      }
    });
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ContractService(
      prisma as never,
      audit as never,
      auth as never
    );

    await expect(service.abandonDraft(
      "contract-version-1",
      "director-new",
      {
        expectedRevision: 3,
        action: "delete_pristine_draft",
        reason: "这是本次重试输入，不是历史终态事实",
        currentPassword: "current-password"
      }
    )).resolves.toMatchObject({
      idempotent: true,
      action: "delete_pristine_draft",
      reason: null
    });
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "P2034" }],
    [{ code: "P2010", meta: { code: "40001" } }],
    [{ code: "40001" }],
    [{ code: "40P01" }]
  ])("maps a plain serialization failure to the stable draft conflict", async (error) => {
    const prisma = { $transaction: jest.fn().mockRejectedValue(error) };
    const service = new ContractService(prisma as never, audit as never);

    await expect(service.abandonDraft(
      "contract-version-1",
      "owner-1",
      {
        expectedRevision: 3,
        action: "delete_pristine_draft"
      }
    )).rejects.toThrow("合同草稿正在被其他操作处理");
  });

  describe("self_operated project external/upward/direct_signed hard-blocks", () => {
    it("returns false for canCreateUpwardPendingDraft on a self_operated project", async () => {
      const tx = {
        project: {
          findUnique: jest.fn().mockResolvedValue({
            isActive: true,
            contractingMode: "self_operated"
          })
        }
      };
      const prisma = { $transaction: jest.fn(async (work: (c: typeof tx) => unknown) => work(tx)) };
      const service = new ContractService(prisma as never, audit as never);
      await expect(service.canCreateUpwardPendingDraft("proj-self", "staff-1")).resolves.toBe(false);
    });

    it("hard-blocks V1 affiliate, V2 outside/upward, and direct_signed drafts on self_operated projects while allowing inside drafts", async () => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([
          { id: "proj-self", isActive: true, contractingMode: "self_operated" }
        ]),
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: "proj-self",
            isActive: true,
            contractingMode: "self_operated"
          })
        },
        contract: {
          create: jest.fn().mockResolvedValue({ id: "c-inside-1", projectId: "proj-self" })
        },
        contractVersion: {
          create: jest.fn().mockResolvedValue({ id: "cv-inside-1", contractId: "c-inside-1" })
        },
        contractBill: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
        paymentTermsVersion: {
          create: jest.fn().mockResolvedValue({ id: "ptv-1" })
        }
      };
      const prisma = {
        project: tx.project,
        $transaction: jest.fn(async (work: (c: typeof tx) => unknown) => work(tx))
      };
      const service = new ContractService(prisma as never, { record: jest.fn() } as never);

      await expect(
        service.createDraft(
          {
            projectId: "proj-self",
            contractTypeKey: "material_purchase",
            signingSubjectType: "affiliate",
            businessTemplateVersionId: "tpl-v1",
            name: "表外草稿",
            counterparty: "供应商甲",
            amountCents: "10000"
          } as never,
          "staff-1"
        )
      ).rejects.toThrow("自营总包项目无外部施工企业，不支持表外、对上或已签直接登记合同");

      await expect(
        service.createDraft(
          {
            projectId: "proj-self",
            numericProtocolVersion: 2,
            contractTypeKey: "material_purchase",
            relationship: "outside"
          } as never,
          "staff-1"
        )
      ).rejects.toThrow("自营总包项目无外部施工企业，不支持表外、对上或已签直接登记合同");

      await expect(
        service.createDraft(
          {
            projectId: "proj-self",
            numericProtocolVersion: 2,
            contractTypeKey: "material_purchase",
            relationship: "upward",
            handlingMode: "direct_signed"
          } as never,
          "staff-1"
        )
      ).rejects.toThrow("自营总包项目无外部施工企业，不支持表外、对上或已签直接登记合同");

      const inside = await service.createDraft(
        {
          projectId: "proj-self",
          numericProtocolVersion: 2,
          contractTypeKey: "material_purchase",
          relationship: "inside"
        } as never,
        "staff-1"
      );
      expect(inside.contract.id).toBe("c-inside-1");
    });
  });
});
