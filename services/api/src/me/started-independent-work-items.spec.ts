import { startedAdditionalIndependentWorkItems } from "./started-independent-work-items";

describe("startedAdditionalIndependentWorkItems (P1-4 contract_seal progressInstanceId guard)", () => {
  const now = new Date("2026-12-28T10:00:00.000Z");

  it("omits progressInstanceId on governed V1/V2 contract_seal when seal task is missing or cancelled, and keeps it when active seal task exists or contract is non-governed legacy V1", async () => {
    const prisma = {
      contract: {
        findMany: jest.fn(async () => [
          {
            id: "c-legacy",
            projectId: "proj-1",
            code: "HT-LEGACY-1",
            temporaryCode: null,
            name: "旧版非受控合同",
            counterparty: "乙公司",
            companyEntityName: "甲公司",
            ownerUserId: "u-owner",
            voidedAt: null
          },
          {
            id: "c-gov-no-task",
            projectId: "proj-1",
            code: "HT-GOV-NOTASK",
            temporaryCode: null,
            name: "受控V1未建用章任务合同",
            counterparty: "乙公司",
            companyEntityName: "甲公司",
            ownerUserId: "u-owner",
            voidedAt: null
          },
          {
            id: "c-gov-cancelled",
            projectId: "proj-1",
            code: "HT-GOV-CANCELLED",
            temporaryCode: null,
            name: "受控V1用章任务已取消合同",
            counterparty: "乙公司",
            companyEntityName: "甲公司",
            ownerUserId: "u-owner",
            voidedAt: null
          },
          {
            id: "c-gov-active",
            projectId: "proj-1",
            code: "HT-GOV-ACTIVE",
            temporaryCode: null,
            name: "受控V2有用章任务合同",
            counterparty: "乙公司",
            companyEntityName: "甲公司",
            ownerUserId: "u-owner",
            voidedAt: null
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn(async () => [
          {
            id: "v-legacy",
            contractId: "c-legacy",
            status: "approved_pending_seal",
            contractGovernanceVersion: null,
            numericProtocolVersion: 1,
            amountCents: 100_000n,
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "甲公司",
            affiliateNameSnapshot: null,
            updatedAt: now
          },
          {
            id: "v-gov-no-task",
            contractId: "c-gov-no-task",
            status: "approved_pending_seal",
            contractGovernanceVersion: 1,
            numericProtocolVersion: 1,
            amountCents: 200_000n,
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "甲公司",
            affiliateNameSnapshot: null,
            updatedAt: now
          },
          {
            id: "v-gov-cancelled",
            contractId: "c-gov-cancelled",
            status: "approved_pending_seal",
            contractGovernanceVersion: 1,
            numericProtocolVersion: 1,
            amountCents: 300_000n,
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "甲公司",
            affiliateNameSnapshot: null,
            updatedAt: now
          },
          {
            id: "v-gov-active",
            contractId: "c-gov-active",
            status: "approved_pending_seal",
            contractGovernanceVersion: 1,
            numericProtocolVersion: 2,
            amountCents: 400_000n,
            signingSubjectType: "our_company",
            companyEntityNameSnapshot: "甲公司",
            affiliateNameSnapshot: null,
            updatedAt: now
          }
        ])
      },
      contractSealTask: {
        findMany: jest.fn(async ({ where }: { where?: { handlerUserId?: string; contractVersionId?: { in?: string[] } } }) => {
          if (where?.handlerUserId) {
            return [];
          }
          return [
            { contractVersionId: "v-gov-cancelled", status: "cancelled" },
            { contractVersionId: "v-gov-active", status: "pending_approval" }
          ];
        })
      },
      contractArchiveFile: { findMany: jest.fn(async () => []) },
      contractFormalFile: { findMany: jest.fn(async () => []) },
      contractV2ArchiveReview: { findMany: jest.fn(async () => []) }
    };

    const items = await startedAdditionalIndependentWorkItems({
      prisma: prisma as never,
      userId: "u-owner",
      projectNameById: new Map([["proj-1", "示范项目"]]),
      evaluatedAt: now
    });

    const byBusinessId = new Map(items.map((item) => [item.businessId, item]));
    expect(byBusinessId.get("v-legacy")?.progressInstanceId).toBe("independent:contract_seal:v-legacy");
    expect(byBusinessId.get("v-gov-active")?.progressInstanceId).toBe("independent:contract_seal:v-gov-active");
    expect(byBusinessId.get("v-gov-no-task")?.progressInstanceId).toBeUndefined();
    expect(byBusinessId.get("v-gov-cancelled")?.progressInstanceId).toBeUndefined();
  });

  it("B19: points contract_economic_review to /合同工作台/专项核对 and routes upward/bank/proxy/receipt deep links off removed Table 3", async () => {
    const prisma = {
      contractEconomicReview: {
        findMany: jest.fn(async () => [
          { id: "rev-1", projectId: "proj-1", status: "pending_review", reason: "疑似重复", preparedByUserId: "u-owner", createdAt: now }
        ])
      },
      upwardContractAmountRevision: {
        findMany: jest.fn(async () => [
          { id: "ur-1", projectId: "proj-1", status: "pending_confirm", reason: "调增", amountCents: 100n, recordedByUserId: "u-owner", createdAt: now }
        ])
      },
      contractBankVerificationRequest: {
        findMany: jest.fn(async () => [
          { id: "bv-1", projectId: "proj-1", status: "pending_confirm", companyName: "甲公司", reason: "核验", amountCents: 100n, recordedByUserId: "u-owner", createdAt: now }
        ])
      },
      contractProxyExecution: {
        findMany: jest.fn(async () => [
          { id: "pe-1", projectId: "proj-1", status: "pending_confirm", reason: "代付", amountCents: 100n, recordedByUserId: "u-owner", createdAt: now }
        ])
      },
      upwardReceiptMatch: {
        findMany: jest.fn(async () => [
          { id: "rm-1", projectId: "proj-1", status: "pending_confirm", reason: "核销", amountCents: 100n, recordedByUserId: "u-owner", createdAt: now }
        ])
      }
    };

    const items = await startedAdditionalIndependentWorkItems({
      prisma: prisma as never,
      userId: "u-owner",
      projectNameById: new Map([["proj-1", "示范项目"]]),
      evaluatedAt: now
    });
    const byType = new Map(items.map((item) => [item.businessType, item]));
    expect(byType.get("contract_economic_review")?.targetPath).toBe("/合同工作台/专项核对?projectId=proj-1&reviewId=rev-1");
    expect(byType.get("upward_contract_amount_revision")?.targetPath).toBe("/合同工作台/已签补录?type=upward&projectId=proj-1");
    expect(byType.get("contract_bank_verification")?.targetPath).toBe("/项目经营?projectId=proj-1&tab=relationship-ledger&ledgerSection=payments");
    expect(byType.get("contract_proxy_execution")?.targetPath).toBe("/项目经营?projectId=proj-1&tab=relationship-ledger&ledgerSection=payments");
    expect(byType.get("upward_receipt_match")?.targetPath).toBe("/项目经营?projectId=proj-1&tab=relationship-ledger&ledgerSection=receipts");

    // P1-6: non-overview role (e.g. contract_staff, empty projectOverviewProjectSet) never receives 403 /项目经营 links
    const nonOverviewItems = await startedAdditionalIndependentWorkItems({
      prisma: prisma as never,
      userId: "u-owner",
      projectNameById: new Map([["proj-1", "示范项目"]]),
      evaluatedAt: now,
      projectOverviewProjectSet: new Set()
    });
    const nonOverviewByType = new Map(nonOverviewItems.map((item) => [item.businessType, item]));
    expect(nonOverviewByType.get("contract_bank_verification")?.targetPath).toBe("/付款工作台?projectId=proj-1");
    expect(nonOverviewByType.get("contract_proxy_execution")?.targetPath).toBe("/付款工作台?projectId=proj-1");
    expect(nonOverviewByType.get("upward_receipt_match")?.targetPath).toBe("/合同工作台?projectId=proj-1");
  });
});
