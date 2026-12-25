import { summarizeCompanyEntityInvoiceReceipts } from "./contract-invoice-receipt.summary";

describe("summarizeCompanyEntityInvoiceReceipts", () => {
  it("excludes #682 Option A upward, v2 changed historical upward, native upward, affiliate, and bridged change_supplement carrier opening invoices from company-entity Tab 3 summary", async () => {
    const takeoverRows = [
      {
        contractId: "c-down",
        contractVersionId: "cv-down-v1",
        historicalInvoicedCents: 12_000_00n
      },
      {
        contractId: "c-up-opt-a",
        contractVersionId: "cv-up-opt-a-v1",
        historicalInvoicedCents: 50_000_00n
      },
      {
        contractId: "c-up-v2",
        contractVersionId: "cv-up-v2-root",
        historicalInvoicedCents: 60_000_00n
      },
      {
        contractId: "c-bridged",
        contractVersionId: "cv-bridged-v1",
        historicalInvoicedCents: 70_000_00n
      },
      {
        contractId: "c-up-native",
        contractVersionId: "cv-up-native-v1",
        historicalInvoicedCents: 80_000_00n
      },
      {
        contractId: "c-aff",
        contractVersionId: "cv-aff-v1",
        historicalInvoicedCents: 90_000_00n
      }
    ];

    const allVersions = [
      {
        id: "cv-down-v1",
        contractId: "c-down",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "our_company",
        draftData: { historicalTakeover: true },
        changeType: null,
        templateSnapshot: null,
        companyEntityIdSnapshot: "co-a"
      },
      {
        id: "cv-up-opt-a-v1",
        contractId: "c-up-opt-a",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "our_company",
        draftData: {
          historicalTakeover: true,
          relationship: "upward",
          historicalUpwardAuthority: { companyEntityId: "co-a" }
        },
        changeType: null,
        templateSnapshot: null,
        companyEntityIdSnapshot: "co-a"
      },
      // v2 effective version wiped draftData; v1 takeover root preserves upward marker
      {
        id: "cv-up-v2-eff",
        contractId: "c-up-v2",
        versionNo: 2,
        status: "effective",
        signingSubjectType: "our_company",
        draftData: {},
        changeType: "major_change",
        templateSnapshot: null,
        companyEntityIdSnapshot: "co-a"
      },
      {
        id: "cv-up-v2-root",
        contractId: "c-up-v2",
        versionNo: 1,
        status: "superseded",
        signingSubjectType: "our_company",
        draftData: {
          historicalTakeover: true,
          relationship: "upward",
          historicalUpwardAuthority: { companyEntityId: "co-a" }
        },
        changeType: null,
        templateSnapshot: null,
        companyEntityIdSnapshot: "co-a"
      },
      {
        id: "cv-bridged-v1",
        contractId: "c-bridged",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "our_company",
        draftData: {
          simpleOriginalContractConvergence: {
            originalContractId: "c-down",
            originalVersionId: "cv-down-v1",
            signedChangeId: "chg-1"
          }
        },
        changeType: null,
        templateSnapshot: null,
        companyEntityIdSnapshot: "co-a"
      },
      {
        id: "cv-up-native-v1",
        contractId: "c-up-native",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "upward",
        draftData: {},
        changeType: null,
        templateSnapshot: null,
        companyEntityIdSnapshot: "co-a"
      },
      {
        id: "cv-aff-v1",
        contractId: "c-aff",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "affiliate",
        draftData: {},
        changeType: null,
        templateSnapshot: null,
        companyEntityIdSnapshot: null
      }
    ];

    const contractVersionFindMany = jest.fn(async (args?: { where?: { id?: { in?: string[] } } }) => {
      if (args?.where?.id?.in) {
        const idSet = new Set(args.where.id.in);
        return allVersions.filter((v) => idSet.has(v.id));
      }
      return allVersions;
    });

    const client = {
      contractInvoiceReceipt: {
        findMany: jest.fn(async () => [{ companyEntityId: "co-a", amountCents: 30_000_00n }])
      },
      contractTakeover: {
        findMany: jest.fn(async () => takeoverRows)
      },
      contractVersion: {
        findMany: contractVersionFindMany
      },
      contract: {
        findMany: jest.fn(async () => [
          { id: "c-down", companyEntityId: "co-a", contractTypeKey: "labor_subcontract" },
          { id: "c-up-opt-a", companyEntityId: "co-a", contractTypeKey: "construction_general" },
          { id: "c-up-v2", companyEntityId: "co-a", contractTypeKey: "construction_general" },
          { id: "c-bridged", companyEntityId: "co-a", contractTypeKey: "change_supplement" },
          { id: "c-up-native", companyEntityId: "co-a", contractTypeKey: "construction_general" },
          { id: "c-aff", companyEntityId: null, contractTypeKey: "labor_subcontract" }
        ])
      }
    };

    const result = await summarizeCompanyEntityInvoiceReceipts(client as never);
    const coA = result.get("co-a");
    expect(coA).toBeDefined();
    expect(coA?.activeReceiptsNetCents).toBe(30_000_00n);
    // Only c-down (12,000.00) counts; Option A / v2 upward / bridged / native upward / affiliate are all excluded
    expect(coA?.historicalInvoicedCents).toBe(12_000_00n);
    expect(coA?.totalCents).toBe(42_000_00n);
    expect(contractVersionFindMany.mock.calls[0]?.[0]).toMatchObject({
      select: expect.objectContaining({
        draftData: true,
        signingSubjectType: true
      })
    });
  });

  it("still excludes v2 changed historical upward takeover when effective version query only returns v2 and root is resolved via loadTakeoverRootDraftDataByContractIds", async () => {
    const client = {
      contractInvoiceReceipt: {
        findMany: jest.fn(async () => [])
      },
      contractTakeover: {
        findMany: jest.fn(async () => [
          {
            contractId: "c-up-v2",
            contractVersionId: "cv-up-v1",
            historicalInvoicedCents: 45_000_00n
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn(async (args?: { where?: { id?: { in?: string[] } } }) => {
          if (args?.where?.id?.in) {
            return [
              {
                id: "cv-up-v1",
                draftData: {
                  historicalTakeover: true,
                  relationship: "upward",
                  historicalUpwardAuthority: { companyEntityId: "co-a" }
                }
              }
            ];
          }
          // Suppose primary query returned only the latest v2 effective row
          return [
            {
              id: "cv-up-v2",
              contractId: "c-up-v2",
              status: "effective",
              signingSubjectType: "our_company",
              draftData: {},
              companyEntityIdSnapshot: "co-a"
            }
          ];
        })
      },
      contract: {
        findMany: jest.fn(async () => [
          { id: "c-up-v2", companyEntityId: "co-a", contractTypeKey: "construction_general" }
        ])
      }
    };

    const result = await summarizeCompanyEntityInvoiceReceipts(client as never);
    expect(result.size).toBe(0);
  });
});
