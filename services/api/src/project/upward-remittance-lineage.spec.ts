import { Prisma } from "@prisma/client";
import {
  listUpwardRemittanceContracts,
  listUpwardRemittanceReferences,
  listUpwardRemittanceSettlements,
  loadNonAffiliateUpwardSettlementEffectiveMap,
  locateUpwardRemittanceSettlement,
  lockUpwardRemittanceSettlement,
  resolveNonAffiliateUpwardSettlementCoverageBase,
  resolveUpwardRemittanceContract,
  signedContractSettlementAmountYuanToCents
} from "./upward-remittance-lineage";

function historicalUpwardDraftData(overrides: Record<string, unknown> = {}) {
  return {
    historicalTakeover: true,
    relationship: "upward",
    historicalUpwardAuthority: {
      companyEntityId: "company-1",
      companyEntityVersionId: "company-v1",
      companyName: "我方一公司",
      affiliate: {
        assignmentId: "assignment-1",
        businessPartyVersionId: "party-v1",
        name: "施工企业甲"
      }
    },
    ...overrides
  };
}

describe("upward-remittance-lineage", () => {
  describe("signedContractSettlementAmountYuanToCents", () => {
    it("converts decimal yuan strings and Decimal objects to exact integer cents without floats", () => {
      expect(signedContractSettlementAmountYuanToCents("12345.67")).toBe(1234567n);
      expect(signedContractSettlementAmountYuanToCents("12345.6700")).toBe(1234567n);
      expect(
        signedContractSettlementAmountYuanToCents(new Prisma.Decimal("99999999999999.9900"))
      ).toBe(9999999999999999n);
      expect(signedContractSettlementAmountYuanToCents("100.1250")).toBe(10013n);
      expect(signedContractSettlementAmountYuanToCents("100.1249")).toBe(10012n);
      expect(signedContractSettlementAmountYuanToCents("0.0000")).toBeNull();
      expect(signedContractSettlementAmountYuanToCents("-10.00")).toBeNull();
      expect(signedContractSettlementAmountYuanToCents(null)).toBeNull();
      expect(signedContractSettlementAmountYuanToCents("invalid")).toBeNull();
    });
  });

  describe("listUpwardRemittanceContracts & resolveUpwardRemittanceContract", () => {
    it("merges affiliate company contracts, historical takeover upward contracts, and V2 upward contracts while excluding carriers and downstream contracts", async () => {
      const client = {
        projectAffiliateCompanyContract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "cc-1",
              contractReference: "DS-001",
              contractName: "补录对上协议",
              companyEntityId: "company-1",
              companyEntityNameSnapshot: "我方一公司",
              affiliateAssignmentId: "assignment-1",
              affiliateBusinessPartyVersionId: "party-v1",
              affiliateNameSnapshot: "施工企业甲",
              signedAt: new Date("2026-07-10T00:00:00.000Z")
            }
          ])
        },
        contract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-hist-upward",
              code: "HT-HIST-001",
              temporaryCode: null,
              name: "砂石料历史接管对上合同",
              counterparty: "施工企业甲",
              contractTypeKey: "material_purchase",
              voidedAt: null,
              createdAt: new Date("2026-07-01T00:00:00.000Z"),
              updatedAt: new Date("2026-08-01T00:00:00.000Z")
            },
            {
              id: "c-v2-upward",
              code: null,
              temporaryCode: "TMP-V2-002",
              name: "水泥V2对上合同",
              counterparty: "施工企业甲",
              contractTypeKey: "material_purchase",
              voidedAt: null,
              createdAt: new Date("2026-07-15T00:00:00.000Z"),
              updatedAt: new Date("2026-07-16T00:00:00.000Z")
            },
            {
              id: "c-carrier",
              code: "BC-001",
              temporaryCode: null,
              name: "桥接补充协议载体",
              counterparty: "施工企业甲",
              contractTypeKey: "change_supplement",
              voidedAt: null,
              createdAt: new Date("2026-08-05T00:00:00.000Z"),
              updatedAt: new Date("2026-08-05T00:00:00.000Z")
            },
            {
              id: "c-downstream",
              code: "HT-DOWN-001",
              temporaryCode: null,
              name: "下游表内采购合同",
              counterparty: "下游供应商",
              contractTypeKey: "material_purchase",
              voidedAt: null,
              createdAt: new Date("2026-08-02T00:00:00.000Z"),
              updatedAt: new Date("2026-08-02T00:00:00.000Z")
            }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-hist-2",
              contractId: "c-hist-upward",
              versionNo: 2,
              status: "effective",
              effectiveAt: new Date("2026-08-01T00:00:00.000Z"),
              signingSubjectType: "our_company",
              draftData: historicalUpwardDraftData()
            },
            {
              id: "v-v2-1",
              contractId: "c-v2-upward",
              versionNo: 1,
              status: "effective",
              effectiveAt: new Date("2026-07-20T00:00:00.000Z"),
              signingSubjectType: "upward",
              companyEntityIdSnapshot: "company-2",
              companyEntityNameSnapshot: "我方二公司",
              affiliateAssignmentId: "assignment-1",
              affiliateBusinessPartyVersionId: "party-v1",
              affiliateNameSnapshot: "施工企业甲",
              draftData: {}
            },
            {
              id: "v-carrier-1",
              contractId: "c-carrier",
              versionNo: 1,
              status: "effective",
              effectiveAt: new Date("2026-08-05T00:00:00.000Z"),
              signingSubjectType: "upward",
              companyEntityIdSnapshot: "company-1",
              companyEntityNameSnapshot: "我方一公司",
              affiliateAssignmentId: "assignment-1",
              affiliateBusinessPartyVersionId: "party-v1",
              affiliateNameSnapshot: "施工企业甲",
              draftData: {
                simpleOriginalContractConvergence: {
                  originalContractId: "c-v2-upward",
                  signedChangeId: "sc-1"
                }
              }
            },
            {
              id: "v-down-1",
              contractId: "c-downstream",
              versionNo: 1,
              status: "effective",
              effectiveAt: new Date("2026-08-02T00:00:00.000Z"),
              signingSubjectType: "our_company",
              companyEntityIdSnapshot: "company-1",
              companyEntityNameSnapshot: "我方一公司",
              draftData: {}
            }
          ])
        },
        projectAffiliateSettlementFact: { findMany: jest.fn() }
      };

      const contracts = await listUpwardRemittanceContracts(
        client as never,
        "project-1"
      );

      expect(contracts.map((c) => c.id)).toEqual([
        "c-hist-upward",
        "c-v2-upward",
        "cc-1"
      ]);
      expect(contracts[0]).toMatchObject({
        id: "c-hist-upward",
        source: "contract",
        contractReference: "HT-HIST-001",
        contractName: "砂石料历史接管对上合同",
        companyEntityId: "company-1",
        companyEntityNameSnapshot: "我方一公司",
        affiliateAssignmentId: "assignment-1",
        affiliateBusinessPartyVersionId: "party-v1",
        affiliateNameSnapshot: "施工企业甲"
      });
      expect(contracts[1]).toMatchObject({
        id: "c-v2-upward",
        source: "contract",
        contractReference: "TMP-V2-002",
        companyEntityId: "company-2",
        companyEntityNameSnapshot: "我方二公司"
      });
    });

    it("resolves a single historical takeover upward contract and rejects downstream contracts", async () => {
      const client = {
        projectAffiliateCompanyContract: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        projectAffiliateSettlementFact: { findFirst: jest.fn() },
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "c-hist-upward",
            code: "HT-HIST-001",
            temporaryCode: null,
            name: "历史接管对上合同",
            counterparty: "施工企业甲",
            contractTypeKey: "material_purchase",
            voidedAt: null,
            createdAt: new Date("2026-07-01T00:00:00.000Z"),
            updatedAt: new Date("2026-08-01T00:00:00.000Z")
          })
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-hist-1",
              contractId: "c-hist-upward",
              versionNo: 1,
              status: "effective",
              effectiveAt: new Date("2026-08-01T00:00:00.000Z"),
              signingSubjectType: "our_company",
              draftData: historicalUpwardDraftData()
            }
          ])
        }
      };

      const resolved = await resolveUpwardRemittanceContract(
        client as never,
        "project-1",
        "c-hist-upward"
      );
      expect(resolved).toMatchObject({
        id: "c-hist-upward",
        source: "contract",
        companyEntityId: "company-1",
        companyEntityNameSnapshot: "我方一公司"
      });

      client.contractVersion.findMany.mockResolvedValueOnce([
        {
          id: "v-down-1",
          contractId: "c-hist-upward",
          versionNo: 1,
          status: "effective",
          signingSubjectType: "our_company",
          draftData: {}
        }
      ]);
      await expect(
        resolveUpwardRemittanceContract(client as never, "project-1", "c-hist-upward")
      ).resolves.toBeNull();
    });
  });

  describe("listUpwardRemittanceSettlements & 42501 safe degradation", () => {
    it("merges affiliate settlements, HT-OPEN & regular contract settlements, and confirmed signed settlements sorted descending", async () => {
      const client = {
        projectAffiliateCompanyContract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "cc-1",
              contractReference: "DS-001",
              contractName: "补录对上协议",
              companyEntityId: "company-1",
              companyEntityNameSnapshot: "我方一公司",
              affiliateAssignmentId: "assignment-1",
              affiliateBusinessPartyVersionId: "party-v1",
              affiliateNameSnapshot: "施工企业甲",
              signedAt: new Date("2026-07-01T00:00:00.000Z")
            }
          ])
        },
        contract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-hist-upward",
              code: "HT-HIST-001",
              temporaryCode: null,
              name: "历史接管对上合同",
              counterparty: "施工企业甲",
              contractTypeKey: "material_purchase",
              voidedAt: null,
              createdAt: new Date("2026-07-01T00:00:00.000Z"),
              updatedAt: new Date("2026-07-02T00:00:00.000Z")
            }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-hist-1",
              contractId: "c-hist-upward",
              versionNo: 1,
              status: "effective",
              effectiveAt: new Date("2026-07-02T00:00:00.000Z"),
              signingSubjectType: "our_company",
              draftData: historicalUpwardDraftData()
            }
          ])
        },
        projectAffiliateSettlementFact: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "asf-1",
              ledgerId: "ledger-asf-1",
              affiliateCompanyContractId: "cc-1",
              periodLabel: "2026-07 补录结算",
              counterpartyName: "我方一公司",
              effectDirection: "increase",
              amountCents: 30000n,
              settledAt: new Date("2026-07-15T00:00:00.000Z"),
              affiliateAssignmentId: "assignment-1",
              affiliateBusinessPartyVersionId: "party-v1"
            }
          ])
        },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "set-open-1",
              contractId: "c-hist-upward",
              code: "HT-OPEN-tk-1",
              periodLabel: "历史期初",
              status: "effective",
              amountCents: 100000n,
              paidAmountCents: 40000n,
              sourceType: "historical_takeover",
              periodEnd: null,
              createdAt: new Date("2026-07-10T00:00:00.000Z")
            },
            {
              id: "set-reg-2",
              contractId: "c-hist-upward",
              code: "JS-2026-002",
              periodLabel: "2026年8月进度结算",
              status: "effective",
              amountCents: 50000n,
              paidAmountCents: 0n,
              sourceType: "system",
              periodEnd: new Date("2026-08-20T00:00:00.000Z"),
              createdAt: new Date("2026-08-21T00:00:00.000Z")
            }
          ])
        },
        signedContractSettlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "signed-1",
              contractId: "c-hist-upward",
              contractKind: "upward",
              state: "confirmed",
              number: "YJ-2026-009",
              amountYuan: new Prisma.Decimal("250.5000"),
              reviewedAt: new Date("2026-09-01T00:00:00.000Z"),
              createdAt: new Date("2026-08-30T00:00:00.000Z")
            },
            {
              id: "signed-zero",
              contractId: "c-hist-upward",
              contractKind: "upward",
              state: "confirmed",
              number: "YJ-ZERO",
              amountYuan: new Prisma.Decimal("0.0000"),
              reviewedAt: new Date("2026-09-02T00:00:00.000Z"),
              createdAt: new Date("2026-09-02T00:00:00.000Z")
            }
          ])
        }
      };

      const { contracts, settlements } = await listUpwardRemittanceReferences(
        client as never,
        "project-1"
      );

      expect(contracts).toHaveLength(2);
      expect(settlements.map((s) => s.id)).toEqual([
        "signed-1",
        "set-reg-2",
        "asf-1",
        "set-open-1"
      ]);
      expect(settlements[0]).toMatchObject({
        id: "signed-1",
        source: "signed_contract_settlement",
        ledgerId: "signed-1",
        affiliateCompanyContractId: "c-hist-upward",
        periodLabel: "YJ-2026-009",
        amountCents: 25050n
      });
      expect(settlements[3]).toMatchObject({
        id: "set-open-1",
        source: "contract_settlement",
        periodLabel: "历史期初",
        amountCents: 100000n,
        historicalPaidBaseCents: 40000n
      });
    });

    it("degrades gracefully on PostgreSQL 42501 with SAVEPOINT rollback inside a transaction", async () => {
      const executeRawUnsafe = jest.fn().mockResolvedValue(0);
      const pg42501 = new Prisma.PrismaClientKnownRequestError(
        "permission denied for table SignedContractSettlement",
        { code: "P2010", clientVersion: "5.22.0", meta: { code: "42501" } }
      );
      const tx = {
        $executeRawUnsafe: executeRawUnsafe,
        projectAffiliateCompanyContract: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
        contract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-hist-upward",
              code: "HT-HIST-001",
              temporaryCode: null,
              name: "历史接管对上合同",
              counterparty: "施工企业甲",
              contractTypeKey: "material_purchase",
              voidedAt: null,
              createdAt: new Date("2026-07-01T00:00:00.000Z"),
              updatedAt: new Date("2026-07-01T00:00:00.000Z")
            }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-hist-1",
              contractId: "c-hist-upward",
              versionNo: 1,
              status: "effective",
              effectiveAt: new Date("2026-07-01T00:00:00.000Z"),
              signingSubjectType: "our_company",
              draftData: historicalUpwardDraftData()
            }
          ])
        },
        settlement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "set-open-1",
              contractId: "c-hist-upward",
              code: "HT-OPEN-tk-1",
              periodLabel: "历史期初",
              status: "effective",
              amountCents: 80000n,
              paidAmountCents: 0n,
              sourceType: "historical_takeover",
              periodEnd: null,
              createdAt: new Date("2026-07-01T00:00:00.000Z")
            }
          ])
        },
        signedContractSettlement: {
          findMany: jest.fn().mockRejectedValue(pg42501)
        }
      };

      const settlements = await listUpwardRemittanceSettlements(
        tx as never,
        "project-1"
      );

      expect(settlements.map((s) => s.id)).toEqual(["set-open-1"]);
      expect(executeRawUnsafe.mock.calls).toEqual([
        ["SAVEPOINT jg_upward_signed_settlement_v1"],
        ["ROLLBACK TO SAVEPOINT jg_upward_signed_settlement_v1"],
        ["RELEASE SAVEPOINT jg_upward_signed_settlement_v1"]
      ]);
    });

    it("deterministically orders settlements under the same contract by latest settlement date then createdAt desc so index 0 is the newest cumulative settlement", async () => {
      const client = {
        projectAffiliateCompanyContract: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "c-aff-1",
              contractReference: "DS-001",
              contractName: "对上合同甲",
              companyEntityId: "company-1",
              companyEntityNameSnapshot: "我方公司",
              affiliateAssignmentId: "assign-1",
              affiliateBusinessPartyVersionId: "party-v1",
              affiliateNameSnapshot: "施工企业甲",
              signedAt: new Date("2026-07-01T00:00:00.000Z")
            }
          ])
        },
        projectAffiliateSettlementFact: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "set-a-same-day-older",
              ledgerId: "ledger-1",
              affiliateCompanyContractId: "c-aff-1",
              periodLabel: "2026-09 第1次",
              counterpartyName: "我方公司",
              effectDirection: "increase",
              amountCents: 100000n,
              settledAt: new Date("2026-09-20T00:00:00.000Z"),
              createdAt: new Date("2026-09-20T01:00:00.000Z"),
              affiliateAssignmentId: "assign-1",
              affiliateBusinessPartyVersionId: "party-v1"
            },
            {
              id: "set-z-same-day-newer",
              ledgerId: "ledger-2",
              affiliateCompanyContractId: "c-aff-1",
              periodLabel: "2026-09 第2次累计",
              counterpartyName: "我方公司",
              effectDirection: "increase",
              amountCents: 150000n,
              settledAt: new Date("2026-09-20T00:00:00.000Z"),
              createdAt: new Date("2026-09-20T09:30:00.000Z"),
              affiliateAssignmentId: "assign-1",
              affiliateBusinessPartyVersionId: "party-v1"
            },
            {
              id: "set-0-earlier-date",
              ledgerId: "ledger-0",
              affiliateCompanyContractId: "c-aff-1",
              periodLabel: "2026-08",
              counterpartyName: "我方公司",
              effectDirection: "increase",
              amountCents: 80000n,
              settledAt: new Date("2026-08-25T00:00:00.000Z"),
              createdAt: new Date("2026-09-25T00:00:00.000Z"),
              affiliateAssignmentId: "assign-1",
              affiliateBusinessPartyVersionId: "party-v1"
            }
          ])
        }
      };

      const settlements = await listUpwardRemittanceSettlements(
        client as never,
        "project-1"
      );

      expect(settlements.map((s) => s.id)).toEqual([
        "set-z-same-day-newer",
        "set-a-same-day-older",
        "set-0-earlier-date"
      ]);
    });
  });

  describe("locateUpwardRemittanceSettlement & lockUpwardRemittanceSettlement", () => {
    it("locates and row-locks Settlement and SignedContractSettlement while rejecting downstream settlements", async () => {
      const queryRaw = jest.fn().mockResolvedValue([{ id: "set-1" }]);
      const tx = {
        $queryRaw: queryRaw,
        projectAffiliateCompanyContract: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        projectAffiliateSettlementFact: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        contract: {
          findFirst: jest.fn().mockResolvedValue({
            id: "c-hist-upward",
            code: "HT-HIST-001",
            temporaryCode: null,
            name: "历史接管对上合同",
            counterparty: "施工企业甲",
            contractTypeKey: "material_purchase",
            voidedAt: null
          })
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "v-hist-1",
              contractId: "c-hist-upward",
              versionNo: 1,
              status: "effective",
              signingSubjectType: "our_company",
              draftData: historicalUpwardDraftData()
            }
          ])
        },
        settlement: {
          findFirst: jest.fn().mockResolvedValue({
            id: "set-open-1",
            contractId: "c-hist-upward",
            status: "effective",
            amountCents: 100000n
          })
        },
        signedContractSettlement: {
          findFirst: jest.fn().mockResolvedValue(null)
        }
      };

      const located = await locateUpwardRemittanceSettlement(
        tx as never,
        "project-1",
        "set-open-1"
      );
      expect(located).toEqual({
        source: "contract_settlement",
        id: "set-open-1",
        ledgerId: "set-open-1",
        contractId: "c-hist-upward"
      });

      await lockUpwardRemittanceSettlement(tx as never, "project-1", located!);
      expect(queryRaw).toHaveBeenCalledTimes(1);
      const sqlArg = queryRaw.mock.calls[0][0] as { sql: string };
      expect(sqlArg.sql).toContain('FROM "Settlement"');
      expect(sqlArg.sql).toContain("FOR UPDATE");

      // SignedContractSettlement locate + lock
      tx.settlement.findFirst.mockResolvedValueOnce(null);
      tx.signedContractSettlement.findFirst.mockResolvedValueOnce({
        id: "signed-1",
        contractId: "c-hist-upward",
        contractKind: "upward",
        state: "confirmed",
        amountYuan: new Prisma.Decimal("500.0000")
      });
      const locatedSigned = await locateUpwardRemittanceSettlement(
        tx as never,
        "project-1",
        "signed-1"
      );
      expect(locatedSigned).toEqual({
        source: "signed_contract_settlement",
        id: "signed-1",
        ledgerId: "signed-1",
        contractId: "c-hist-upward",
        contractKind: "upward"
      });
      await lockUpwardRemittanceSettlement(tx as never, "project-1", locatedSigned!);
      const signedSqlArg = queryRaw.mock.calls[1][0] as { sql: string };
      expect(signedSqlArg.sql).toContain('FROM "SignedContractSettlement"');
      expect(signedSqlArg.sql).toContain("FOR UPDATE");
    });

    it("resolves coverage bases for historical_takeover Settlement and SignedContractSettlement", async () => {
      const tx = {
        projectAffiliateCompanyContract: { findMany: jest.fn() },
        projectAffiliateSettlementFact: { findMany: jest.fn() },
        settlement: {
          findFirst: jest.fn().mockResolvedValue({
            id: "set-open-1",
            contractId: "c-hist-upward",
            status: "effective",
            amountCents: 100000n,
            paidAmountCents: 40000n,
            sourceType: "historical_takeover"
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "set-open-1",
              status: "effective",
              amountCents: 100000n,
              paidAmountCents: 40000n,
              sourceType: "historical_takeover"
            }
          ])
        },
        signedContractSettlement: {
          findFirst: jest.fn().mockResolvedValue({
            id: "signed-1",
            contractId: "c-hist-upward",
            contractKind: "upward",
            state: "confirmed",
            amountYuan: new Prisma.Decimal("300.0000")
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "signed-1",
              state: "confirmed",
              contractKind: "upward",
              amountYuan: new Prisma.Decimal("300.0000")
            }
          ])
        }
      };

      const openBase = await resolveNonAffiliateUpwardSettlementCoverageBase(
        tx as never,
        "project-1",
        "set-open-1"
      );
      expect(openBase).toEqual({
        source: "contract_settlement",
        settlementId: "set-open-1",
        contractId: "c-hist-upward",
        effectiveAmountCents: 100000n,
        historicalPaidBaseCents: 40000n
      });

      tx.settlement.findFirst.mockResolvedValueOnce(null);
      const signedBase = await resolveNonAffiliateUpwardSettlementCoverageBase(
        tx as never,
        "project-1",
        "signed-1"
      );
      expect(signedBase).toEqual({
        source: "signed_contract_settlement",
        settlementId: "signed-1",
        contractId: "c-hist-upward",
        effectiveAmountCents: 30000n,
        historicalPaidBaseCents: 0n
      });

      const effectiveMap = await loadNonAffiliateUpwardSettlementEffectiveMap(
        tx as never,
        "project-1",
        ["set-open-1", "signed-1"]
      );
      expect(effectiveMap.get("set-open-1")).toEqual({
        ledgerId: "set-open-1",
        effectiveAmountCents: 100000n,
        historicalPaidBaseCents: 40000n
      });
      expect(effectiveMap.get("signed-1")).toEqual({
        ledgerId: "signed-1",
        effectiveAmountCents: 30000n,
        historicalPaidBaseCents: 0n
      });
    });
  });
});
