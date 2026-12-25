import { currentRegisteredPaymentDomain } from "./registered-payment-domain";

function fixture(overrides: { sourceType?: string; signingSubjectType?: string } = {}) {
  const tx = {
    paymentRequest: {
      findUnique: jest.fn().mockResolvedValue({
        id: "payment-1",
        sourceType: overrides.sourceType ?? "signed_settlement",
        paymentSubjectType: "our_company",
        contractVersionId: "version-1"
      })
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue({
        id: "version-1",
        signingSubjectType: overrides.signingSubjectType ?? "our_company"
      })
    },
    paymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
    paymentExecutionWagePayableBinding: { findFirst: jest.fn().mockResolvedValue(null) },
    historicalWageSummaryPaymentExecutionLink: { findFirst: jest.fn().mockResolvedValue(null) }
  };
  return { tx };
}

describe("统一实付办理范围", () => {
  it("accepts a signed settlement payment of our company in the registered payment workbench", async () => {
    const { tx } = fixture();
    const domain = await currentRegisteredPaymentDomain(tx as never, "payment-1");
    expect(domain.supportedDomain).toBe(true);
    expect(domain.payment?.sourceType).toBe("signed_settlement");
  });

  it("keeps affiliate-signed and unknown sources outside the registered payment workbench", async () => {
    const affiliate = fixture({ signingSubjectType: "affiliate" });
    await expect(
      currentRegisteredPaymentDomain(affiliate.tx as never, "payment-1")
    ).resolves.toMatchObject({ supportedDomain: false });

    const unknown = fixture({ sourceType: "other_source" });
    await expect(
      currentRegisteredPaymentDomain(unknown.tx as never, "payment-1")
    ).resolves.toMatchObject({ supportedDomain: false });
  });

  it("excludes #682 Option A historical upward contracts even when signingSubjectType is our_company", async () => {
    const upwardDraftData = {
      historicalTakeover: true,
      relationship: "upward",
      simpleTakeover: { entry: "simple_takeover" },
      historicalUpwardAuthority: {
        companyEntityId: "company-1",
        companyEntityVersionId: "company-v1",
        companyName: "我方公司",
        affiliate: {
          assignmentId: "aff-1",
          businessPartyVersionId: "bp-v1",
          name: "施工企业甲"
        }
      }
    };
    const { tx } = fixture();
    tx.paymentRequest.findUnique.mockResolvedValue({
      id: "payment-up-1",
      contractId: "contract-up-1",
      sourceType: "signed_settlement",
      paymentSubjectType: "our_company",
      contractVersionId: "version-up-1"
    });
    tx.contractVersion.findUnique.mockResolvedValue({
      id: "version-up-1",
      contractId: "contract-up-1",
      signingSubjectType: "our_company",
      draftData: upwardDraftData
    });

    await expect(
      currentRegisteredPaymentDomain(tx as never, "payment-up-1")
    ).resolves.toMatchObject({ supportedDomain: false });
  });

  it("excludes v2 changed historical upward contracts via explicit or loaded takeoverRootDraftData", async () => {
    const rootUpwardDraftData = {
      historicalTakeover: true,
      relationship: "upward",
      simpleForm: { contractRelationship: "upward" }
    };
    const { tx } = fixture();
    tx.paymentRequest.findUnique.mockResolvedValue({
      id: "payment-v2-1",
      contractId: "contract-up-v2",
      sourceType: "contract_due",
      paymentSubjectType: "our_company",
      contractVersionId: "version-up-v2"
    });
    tx.contractVersion.findUnique.mockResolvedValue({
      id: "version-up-v2",
      contractId: "contract-up-v2",
      signingSubjectType: "our_company",
      draftData: {}
    });

    // Direct takeoverRootDraftData parameter
    await expect(
      currentRegisteredPaymentDomain(tx as never, "payment-v2-1", rootUpwardDraftData)
    ).resolves.toMatchObject({ supportedDomain: false });

    // Automatic lookup via ContractTakeover -> root ContractVersion
    const txWithTakeover = {
      ...tx,
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          { contractId: "contract-up-v2", contractVersionId: "version-up-v1" }
        ])
      },
      contractVersion: {
        ...tx.contractVersion,
        findMany: jest.fn().mockResolvedValue([
          { id: "version-up-v1", draftData: rootUpwardDraftData }
        ])
      }
    };
    await expect(
      currentRegisteredPaymentDomain(txWithTakeover as never, "payment-v2-1")
    ).resolves.toMatchObject({ supportedDomain: false });
  });
});
