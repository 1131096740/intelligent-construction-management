import { BadRequestException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import {
  DEFAULT_UPWARD_CONTRACT_FORBIDDEN_MESSAGE,
  assertContractNotUpward,
  isEffectiveAffiliateDownstreamContract,
  isEffectiveInsideDownstreamContract,
  isUpwardContractVersion,
  isUpwardDraftData,
  loadTakeoverRootDraftDataByContractIds,
  loadTakeoverRootDraftDataForContract,
  resolveDownstreamPaymentSubject,
  type TakeoverRootDraftPrismaClient
} from "./contract-subject-guard";

// Compile-time check: both PrismaService and Prisma.TransactionClient must satisfy TakeoverRootDraftPrismaClient.
type AssertAssignable<T, U> = T extends U ? true : never;
const _prismaServiceAssignable: AssertAssignable<PrismaService, TakeoverRootDraftPrismaClient> = true;
const _txAssignable: AssertAssignable<Prisma.TransactionClient, TakeoverRootDraftPrismaClient> = true;
void _prismaServiceAssignable;
void _txAssignable;

const HISTORICAL_UPWARD_ROOT_DRAFT = {
  historicalTakeover: true,
  relationship: "upward",
  simpleForm: { contractRelationship: "upward" },
  contractBasics: { relationship: "upward" },
  simpleTakeover: { entry: "simple_takeover" },
  historicalUpwardAuthority: {
    companyEntityId: "company-1",
    companyEntityVersionId: "company-v1",
    companyName: "我方公司",
    affiliate: {
      assignmentId: "aff-1",
      businessPartyVersionId: "bpv-1",
      name: "施工企业甲"
    }
  }
};

const BRIDGED_CARRIER_DRAFT = {
  simpleOriginalContractConvergence: {
    originalContractId: "orig-contract-1",
    signedChangeId: "signed-change-1"
  }
};

describe("contract-subject-guard", () => {
  describe("isUpwardDraftData", () => {
    it("identifies all supported upward draft markers", () => {
      expect(isUpwardDraftData({ historicalTakeover: true, relationship: "upward" })).toBe(true);
      expect(isUpwardDraftData({ relationship: "upward" })).toBe(true);
      expect(isUpwardDraftData({ simpleForm: { contractRelationship: "upward" } })).toBe(true);
      expect(isUpwardDraftData({ contractBasics: { relationship: "upward" } })).toBe(true);
      expect(isUpwardDraftData({ directSigningInput: { relationship: "upward" } })).toBe(true);
    });

    it("returns false for non-upward, empty, or malformed draftData", () => {
      expect(isUpwardDraftData(null)).toBe(false);
      expect(isUpwardDraftData(undefined)).toBe(false);
      expect(isUpwardDraftData("upward")).toBe(false);
      expect(isUpwardDraftData(["upward"])).toBe(false);
      expect(isUpwardDraftData({})).toBe(false);
      expect(isUpwardDraftData({ historicalTakeover: true })).toBe(false);
      expect(isUpwardDraftData({ historicalTakeover: true, relationship: "inside" })).toBe(false);
      expect(isUpwardDraftData({ simpleForm: { contractRelationship: "in_ledger" } })).toBe(false);
      expect(isUpwardDraftData({ simpleForm: { contractRelationship: "affiliate" } })).toBe(false);
      expect(isUpwardDraftData({ contractBasics: { relationship: "outside" } })).toBe(false);
    });
  });

  describe("isUpwardContractVersion", () => {
    it("detects V2 native upward versions", () => {
      expect(isUpwardContractVersion({ signingSubjectType: "upward", draftData: {} })).toBe(true);
    });

    it("detects #682 Option A historical upward contracts stored with signingSubjectType=our_company", () => {
      expect(
        isUpwardContractVersion({
          signingSubjectType: "our_company",
          draftData: HISTORICAL_UPWARD_ROOT_DRAFT
        })
      ).toBe(true);
    });

    it("detects historical upward v2 changes via takeoverRootDraftData fallback even when v2 draftData was stripped", () => {
      expect(
        isUpwardContractVersion(
          {
            signingSubjectType: "our_company",
            draftData: { historicalTakeover: true }
          },
          HISTORICAL_UPWARD_ROOT_DRAFT
        )
      ).toBe(true);
    });

    it("returns false for genuine inside and affiliate contracts", () => {
      expect(
        isUpwardContractVersion(
          {
            signingSubjectType: "our_company",
            draftData: { historicalTakeover: true, relationship: "inside" }
          },
          { historicalTakeover: true, relationship: "inside" }
        )
      ).toBe(false);
      expect(
        isUpwardContractVersion(
          {
            signingSubjectType: "affiliate",
            draftData: { contractBasics: { relationship: "outside" } }
          },
          undefined
        )
      ).toBe(false);
    });
  });

  describe("downstream subject classification & resolution", () => {
    it("accepts genuine effective inside downstream contracts", () => {
      const input = {
        contract: { contractTypeKey: "material_purchase" },
        version: {
          signingSubjectType: "our_company",
          draftData: { contractBasics: { relationship: "inside" } },
          status: "effective"
        }
      };
      expect(isEffectiveInsideDownstreamContract(input)).toBe(true);
      expect(isEffectiveAffiliateDownstreamContract(input)).toBe(false);
      expect(resolveDownstreamPaymentSubject(input)).toBe("our_company");
    });

    it("accepts genuine effective affiliate downstream contracts", () => {
      const input = {
        contract: { contractTypeKey: "labor_subcontract" },
        version: {
          signingSubjectType: "affiliate",
          draftData: { contractBasics: { relationship: "outside" } },
          status: "effective"
        }
      };
      expect(isEffectiveInsideDownstreamContract(input)).toBe(false);
      expect(isEffectiveAffiliateDownstreamContract(input)).toBe(true);
      expect(resolveDownstreamPaymentSubject(input)).toBe("affiliate");
    });

    it("excludes V2 upward, #682 Option A upward, and v2-with-upward-takeover-root contracts", () => {
      const cases = [
        {
          contract: { contractTypeKey: "professional_subcontract" },
          version: { signingSubjectType: "upward", draftData: {} }
        },
        {
          contract: { contractTypeKey: "professional_subcontract" },
          version: {
            signingSubjectType: "our_company",
            draftData: HISTORICAL_UPWARD_ROOT_DRAFT
          }
        },
        {
          contract: { contractTypeKey: "professional_subcontract" },
          version: {
            signingSubjectType: "our_company",
            draftData: { historicalTakeover: true }
          },
          takeoverRootDraftData: HISTORICAL_UPWARD_ROOT_DRAFT
        },
        {
          contract: { contractTypeKey: "professional_subcontract" },
          version: {
            signingSubjectType: "affiliate",
            draftData: { simpleForm: { contractRelationship: "upward" } }
          }
        }
      ];

      for (const item of cases) {
        expect(isEffectiveInsideDownstreamContract(item)).toBe(false);
        expect(isEffectiveAffiliateDownstreamContract(item)).toBe(false);
        expect(resolveDownstreamPaymentSubject(item)).toBeNull();
      }
    });

    it("excludes bridged change-supplement carriers when contract metadata is provided", () => {
      const insideCarrier = {
        contract: { contractTypeKey: "change_supplement" },
        version: {
          signingSubjectType: "our_company",
          draftData: BRIDGED_CARRIER_DRAFT,
          status: "effective"
        }
      };
      const affiliateCarrier = {
        contract: { contractTypeKey: "change_supplement" },
        version: {
          signingSubjectType: "affiliate",
          draftData: BRIDGED_CARRIER_DRAFT,
          status: "effective"
        }
      };

      expect(isEffectiveInsideDownstreamContract(insideCarrier)).toBe(false);
      expect(resolveDownstreamPaymentSubject(insideCarrier)).toBeNull();
      expect(isEffectiveAffiliateDownstreamContract(affiliateCarrier)).toBe(false);
      expect(resolveDownstreamPaymentSubject(affiliateCarrier)).toBeNull();
    });

    it("returns false / null for draft_unconfirmed and missing versions", () => {
      expect(
        isEffectiveInsideDownstreamContract({
          version: { signingSubjectType: "draft_unconfirmed", draftData: {} }
        })
      ).toBe(false);
      expect(
        isEffectiveAffiliateDownstreamContract({
          version: { signingSubjectType: "draft_unconfirmed", draftData: {} }
        })
      ).toBe(false);
      expect(
        resolveDownstreamPaymentSubject({
          version: { signingSubjectType: "draft_unconfirmed", draftData: {} }
        })
      ).toBeNull();
      expect(resolveDownstreamPaymentSubject({ version: null })).toBeNull();
    });
  });

  describe("assertContractNotUpward", () => {
    it("throws BadRequestException with default or custom message for upward versions", () => {
      expect(() =>
        assertContractNotUpward({ signingSubjectType: "upward", draftData: {} })
      ).toThrow(new BadRequestException(DEFAULT_UPWARD_CONTRACT_FORBIDDEN_MESSAGE));

      expect(() =>
        assertContractNotUpward(
          { signingSubjectType: "our_company", draftData: { historicalTakeover: true } },
          HISTORICAL_UPWARD_ROOT_DRAFT,
          "自定义对上拦截提示"
        )
      ).toThrow(new BadRequestException("自定义对上拦截提示"));
    });

    it("does not throw for genuine downstream contracts", () => {
      expect(() =>
        assertContractNotUpward(
          { signingSubjectType: "our_company", draftData: { relationship: "inside" } },
          { historicalTakeover: true, relationship: "inside" }
        )
      ).not.toThrow();
    });
  });

  describe("loadTakeoverRootDraftDataByContractIds / loadTakeoverRootDraftDataForContract", () => {
    it("returns an empty Map without querying the database when contractIds is empty or blank", async () => {
      const client = {
        contractTakeover: { findMany: jest.fn() },
        contractVersion: { findMany: jest.fn() }
      };

      const empty = await loadTakeoverRootDraftDataByContractIds(client, []);
      const blanks = await loadTakeoverRootDraftDataByContractIds(client, ["", "   "]);

      expect(empty.size).toBe(0);
      expect(blanks.size).toBe(0);
      expect(client.contractTakeover.findMany).not.toHaveBeenCalled();
      expect(client.contractVersion.findMany).not.toHaveBeenCalled();
    });

    it("skips querying contractVersion when none of the contracts are takeovers", async () => {
      const client = {
        contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
        contractVersion: { findMany: jest.fn() }
      };

      const result = await loadTakeoverRootDraftDataByContractIds(client, ["c-1", "c-1", "c-2"]);

      expect(result.size).toBe(0);
      expect(client.contractTakeover.findMany).toHaveBeenCalledWith({
        where: { contractId: { in: ["c-1", "c-2"] } },
        select: { contractId: true, contractVersionId: true }
      });
      expect(client.contractVersion.findMany).not.toHaveBeenCalled();
    });

    it("batch-loads takeover root draftData for multiple contracts and deduplicates IDs", async () => {
      const client = {
        contractTakeover: {
          findMany: jest.fn().mockResolvedValue([
            { contractId: "c-upward", contractVersionId: "v-upward-root" },
            { contractId: "c-inside", contractVersionId: "v-inside-root" }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            { id: "v-upward-root", draftData: HISTORICAL_UPWARD_ROOT_DRAFT },
            { id: "v-inside-root", draftData: { historicalTakeover: true, relationship: "inside" } }
          ])
        }
      };

      const map = await loadTakeoverRootDraftDataByContractIds(client, [
        "c-upward",
        "c-inside",
        "c-normal",
        "c-upward"
      ]);

      expect(client.contractTakeover.findMany).toHaveBeenCalledTimes(1);
      expect(client.contractVersion.findMany).toHaveBeenCalledTimes(1);
      expect(client.contractVersion.findMany).toHaveBeenCalledWith({
        where: { id: { in: ["v-upward-root", "v-inside-root"] } },
        select: { id: true, draftData: true }
      });
      expect(map.get("c-upward")).toEqual(HISTORICAL_UPWARD_ROOT_DRAFT);
      expect(map.get("c-inside")).toEqual({ historicalTakeover: true, relationship: "inside" });
      expect(map.has("c-normal")).toBe(false);
    });

    it("wraps single contract lookup via loadTakeoverRootDraftDataForContract", async () => {
      const client = {
        contractTakeover: {
          findMany: jest.fn().mockResolvedValue([
            { contractId: "c-upward", contractVersionId: "v-upward-root" }
          ])
        },
        contractVersion: {
          findMany: jest.fn().mockResolvedValue([
            { id: "v-upward-root", draftData: HISTORICAL_UPWARD_ROOT_DRAFT }
          ])
        }
      };

      const found = await loadTakeoverRootDraftDataForContract(client, "c-upward");
      const missing = await loadTakeoverRootDraftDataForContract(client, "");

      expect(found).toEqual(HISTORICAL_UPWARD_ROOT_DRAFT);
      expect(missing).toBeUndefined();
      expect(client.contractTakeover.findMany).toHaveBeenCalledTimes(1);
    });

    it("degrades safely to empty Map when partial test mock omits contractTakeover", async () => {
      const map = await loadTakeoverRootDraftDataByContractIds({}, ["c-1"]);
      expect(map.size).toBe(0);
    });
  });
});
