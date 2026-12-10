import {
  calculateContractOwnerRisk,
  DOWNSTREAM_CONTRACT_OCCUPANCY_STATUSES,
  DOWNSTREAM_CONTRACT_SIGNING_SUBJECT_TYPES,
  formatContractOwnerRiskMessage,
  loadContractOwnerRisk
} from "./contract-owner-risk";

describe("contract owner master risk", () => {
  it("returns a visible non-blocking risk when no effective owner contract exists", () => {
    expect(
      calculateContractOwnerRisk({
        ownerContracts: [],
        downstreamVersions: [
          { contractId: "contract-1", amountCents: 5000n, signingSubjectType: "our_company" }
        ]
      })
    ).toEqual({
      status: "missing_owner_contract",
      ownerContractAmountCents: 0n,
      downstreamContractAmountCents: 5000n,
      excessAmountCents: 5000n
    });
  });

  it("aggregates both inside and outside downstream contracts while excluding upward contracts", () => {
    expect(
      calculateContractOwnerRisk({
        ownerContracts: [{ id: "oc-1", amountNature: "fixed", amountCents: 10000n }],
        ownerContractSupplements: [
          { ownerContractId: "oc-1", changeDirection: "increase", amountDeltaCents: 5000n },
          { ownerContractId: "oc-1", changeDirection: "decrease", amountDeltaCents: 2000n }
        ],
        downstreamVersions: [
          { contractId: "contract-1", amountCents: 7000n, signingSubjectType: "our_company" },
          { contractId: "contract-1", amountCents: 9000n, signingSubjectType: "our_company" },
          { contractId: "affiliate-1", amountCents: 3000n, signingSubjectType: "affiliate" },
          { contractId: "upward-1", amountCents: 999999n, signingSubjectType: "upward" }
        ],
        affiliateContractFacts: [
          { ledgerId: "af-1", effectDirection: "increase", amountNature: "fixed", amountCents: 4000n },
          { ledgerId: "af-1", effectDirection: "decrease", amountNature: "fixed", amountCents: 1000n }
        ]
      })
    ).toEqual({
      status: "exceeds_owner_contract",
      ownerContractAmountCents: 13000n,
      downstreamContractAmountCents: 15000n,
      excessAmountCents: 2000n
    });
  });

  it("reports uncapped_owner_contract instead of missing_owner_contract when all effective owner contracts are uncapped without estimate", () => {
    expect(
      calculateContractOwnerRisk({
        ownerContracts: [
          { id: "oc-uncapped", amountNature: "uncapped", amountCents: null, estimatedAmountCents: null }
        ],
        downstreamVersions: [
          { contractId: "contract-1", amountCents: 9000n, signingSubjectType: "our_company" }
        ]
      })
    ).toEqual({
      status: "uncapped_owner_contract",
      ownerContractAmountCents: 0n,
      downstreamContractAmountCents: 9000n,
      excessAmountCents: 0n
    });
  });

  it("loads every pre-effective and effective inside/outside occupancy state and supplements", async () => {
    const tx = {
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "oc-1", amountNature: "fixed", amountCents: 10000n, estimatedAmountCents: null }
        ])
      },
      projectOwnerContractSupplement: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([{ id: "contract-1" }])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            contractId: "contract-1",
            amountCents: 9000n,
            signingSubjectType: "our_company"
          }
        ])
      }
    };

    await expect(
      loadContractOwnerRisk(tx as never, "project-1")
    ).resolves.toMatchObject({
      status: "clear",
      downstreamContractAmountCents: 9000n
    });
    expect(tx.contractVersion.findMany).toHaveBeenCalledWith({
      where: {
        contractId: { in: ["contract-1"] },
        signingSubjectType: { in: [...DOWNSTREAM_CONTRACT_SIGNING_SUBJECT_TYPES] },
        status: { in: [...DOWNSTREAM_CONTRACT_OCCUPANCY_STATUSES] }
      },
      select: {
        contractId: true,
        amountCents: true,
        signingSubjectType: true,
        amountLimitType: true,
        draftData: true
      }
    });
  });

  it("counts uncapped downstream contracts separately from fixed totals and appends approval risk notice (#627)", () => {
    const risk = calculateContractOwnerRisk({
      ownerContracts: [{ id: "oc-1", amountNature: "fixed", amountCents: 100_000n }],
      downstreamVersions: [
        { contractId: "c-fixed", amountCents: 40_000n, signingSubjectType: "our_company", amountLimitType: "capped" },
        { contractId: "c-open", amountCents: 0n, signingSubjectType: "our_company", amountLimitType: "unlimited" },
        { contractId: "c-upward-open", amountCents: 0n, signingSubjectType: "upward", amountLimitType: "unlimited" }
      ],
      affiliateContractFacts: [
        { ledgerId: "af-open", effectDirection: "increase", amountNature: "uncapped", amountCents: null }
      ],
      additionalUncappedDownstreamCount: 1
    });

    expect(risk).toEqual({
      status: "clear",
      ownerContractAmountCents: 100_000n,
      downstreamContractAmountCents: 40_000n,
      excessAmountCents: 0n,
      uncappedDownstreamContractCount: 3
    });
    expect(formatContractOwnerRiskMessage(risk)).toContain(
      "本合同/本项目含 3 份无固定总价敞口合同，请审批人重点核对单价及后续实际结算规模。"
    );
  });

  it("excludes Option A historical upward takeovers (our_company + isHistoricalUpwardDraft) from downstream owner occupancy and uncapped count (#682)", async () => {
    const upwardDraft = {
      historicalTakeover: true,
      relationship: "upward",
      simpleTakeover: { entry: "simple_takeover" }
    };
    const risk = calculateContractOwnerRisk({
      ownerContracts: [{ id: "oc-1", amountNature: "fixed", amountCents: 1_000_000n }],
      downstreamVersions: [
        { contractId: "c-down", amountCents: 400_000n, signingSubjectType: "our_company", amountLimitType: "capped", draftData: {} },
        { contractId: "c-up-fixed", amountCents: 1_304_000_000n, signingSubjectType: "our_company", amountLimitType: "capped", draftData: upwardDraft },
        { contractId: "c-up-open", amountCents: 0n, signingSubjectType: "our_company", amountLimitType: "unlimited", draftData: upwardDraft }
      ]
    });

    expect(risk).toEqual({
      status: "clear",
      ownerContractAmountCents: 1_000_000n,
      downstreamContractAmountCents: 400_000n,
      excessAmountCents: 0n
    });

    const tx = {
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "oc-1", amountNature: "fixed", amountCents: 1_000_000n, estimatedAmountCents: null }
        ])
      },
      projectOwnerContractSupplement: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "c-down" }, { id: "c-up-fixed" }]) },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          { contractId: "c-down", amountCents: 400_000n, signingSubjectType: "our_company", amountLimitType: "capped", draftData: {} },
          { contractId: "c-up-fixed", amountCents: 1_304_000_000n, signingSubjectType: "our_company", amountLimitType: "capped", draftData: upwardDraft }
        ])
      }
    };

    await expect(loadContractOwnerRisk(tx as never, "project-1")).resolves.toEqual({
      status: "clear",
      ownerContractAmountCents: 1_000_000n,
      downstreamContractAmountCents: 400_000n,
      excessAmountCents: 0n
    });
  });
});
