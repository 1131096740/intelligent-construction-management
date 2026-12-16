import { Prisma } from "@prisma/client";
import { BUSINESS_ENTRY_SCENE_DEFINITIONS } from "../business-entry-definition/business-entry-definition.scene-registry";
import { BusinessEntrySceneAuthorizationService } from "../business-entry-definition/business-entry-scene-authorization.service";
import { operationalWriteModulesFor } from "../operational-write-freeze/operational-write-freeze.registry";
import { ProjectAffiliateBusinessService } from "./project-affiliate-business.service";
import { ProjectAffiliateCompanyContractService } from "./project-affiliate-company-contract.service";
import {
  resolveCurrentProjectAffiliate,
  SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE
} from "./project-affiliate-subject";
import { ProjectConstructionEnterpriseDeductionService } from "./project-construction-enterprise-deduction.service";
import { ProjectController } from "./project.controller";
import { ProjectOperatingProfileService } from "./project-operating-profile.service";
import { ProjectOwnerSettlementEntryOperatingSourceAdapter } from "./project-operating-source.adapter";
import { ProjectOwnerContractService } from "./project-owner-contract.service";
import {
  assignAffiliate,
  assignSelfOperatedGeneralContractor,
  getAffiliateMappingReport
} from "./project-roster";
import { ProjectService } from "./project.service";

function transactionPrisma(tx: object) {
  return {
    $transaction: jest.fn(async (callback: (client: object) => unknown) => callback(tx))
  };
}

function buildSelfOperatedTx(overrides: Record<string, unknown> = {}) {
  const company = {
    id: "company-gc-1",
    name: "建工自营总包有限公司",
    unifiedSocialCreditCode: "91530000GC000001",
    currentVersionNo: 2,
    isActive: true,
    dataStatus: "complete"
  };
  const companyVersion = {
    id: "company-gc-ver-2",
    companyEntityId: "company-gc-1",
    versionNo: 2,
    name: "建工自营总包有限公司",
    unifiedSocialCreditCode: "91530000GC000001",
    isActive: true
  };
  const projectState = {
    id: "project-1",
    isActive: true,
    contractingMode: "unconfigured",
    generalContractorCompanyEntityId: null as string | null,
    generalContractorCompanyEntityVersionId: null as string | null,
    constructionEnterpriseLockedAt: null as Date | null,
    operatingLedgerEffectiveDate: null as Date | null
  };
  const participants: Array<{
    id: string;
    effectiveFrom: Date;
    endedAt: Date | null;
  }> = [];

  const tx = {
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce([projectState])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: company.id }]),
    $executeRawUnsafe: jest.fn().mockResolvedValue(undefined),
    project: {
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(projectState, data);
        return { ...projectState };
      }),
      findUnique: jest.fn(async () => ({ ...projectState }))
    },
    companyEntity: {
      findUnique: jest.fn().mockResolvedValue(company)
    },
    companyEntityVersion: {
      findUnique: jest.fn().mockResolvedValue(companyVersion)
    },
    businessParty: {
      create: jest.fn(),
      upsert: jest.fn()
    },
    projectAffiliateAssignment: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "anchor-1",
        ...data
      })),
      findFirst: jest.fn(async () => ({
        effectiveFrom: new Date("2026-06-01T00:00:00.000Z")
      }))
    },
    projectParticipatingCompany: {
      findMany: jest.fn(async () => participants),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const created = {
          id: "participant-gc-1",
          effectiveFrom: data.effectiveFrom as Date,
          endedAt: (data.endedAt as Date | null) ?? null,
          ...data
        };
        participants.push({
          id: created.id,
          effectiveFrom: created.effectiveFrom,
          endedAt: created.endedAt
        });
        return created;
      })
    },
    auditLog: { create: jest.fn() },
    ...overrides
  };

  return { tx, projectState, company, companyVersion, participants };
}

describe("Self-operated general contractor (PR 1 core)", () => {
  const masterDataAccess = {
    assertCanMaintain: jest.fn().mockResolvedValue(undefined),
    canMaintain: jest.fn().mockResolvedValue(true)
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("assignSelfOperatedGeneralContractor", () => {
    it("binds self-operated GC, creates anchor without touching BusinessParty, auto-adds participant, and activates ledger in one step", async () => {
      const { tx } = buildSelfOperatedTx();
      const result = await assignSelfOperatedGeneralContractor(
        {
          prisma: transactionPrisma(tx) as never,
          audit: audit as never,
          masterDataAccess: masterDataAccess as never
        },
        "project-1",
        "chairman-1",
        {
          companyEntityId: "company-gc-1",
          effectiveFrom: "2026-06-01",
          changeReason: "本项目由我方公司直接总包承建"
        }
      );

      expect(masterDataAccess.assertCanMaintain).toHaveBeenCalledWith("chairman-1", tx);
      expect(tx.businessParty.create).not.toHaveBeenCalled();
      expect(tx.businessParty.upsert).not.toHaveBeenCalled();
      expect(tx.project.update).toHaveBeenNthCalledWith(1, {
        where: { id: "project-1" },
        data: expect.objectContaining({
          contractingMode: "self_operated",
          generalContractorCompanyEntityId: "company-gc-1",
          generalContractorCompanyEntityVersionId: "company-gc-ver-2",
          constructionEnterpriseLockedAt: expect.any(Date)
        })
      });
      expect(tx.projectAffiliateAssignment.create).toHaveBeenCalledWith({
        data: {
          projectId: "project-1",
          assignmentKind: "self_operated_anchor",
          projectContractingMode: "self_operated",
          sourceCompanyEntityId: "company-gc-1",
          sourceCompanyEntityVersionId: "company-gc-ver-2",
          businessPartyId: "company-gc-1",
          businessPartyVersionId: "company-gc-ver-2",
          affiliateNameSnapshot: "建工自营总包有限公司",
          affiliateCreditCodeSnapshot: "91530000GC000001",
          effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
          changeReason: "本项目由我方公司直接总包承建",
          assignedByUserId: "chairman-1"
        }
      });
      expect(tx.projectParticipatingCompany.create).toHaveBeenCalledWith({
        data: {
          projectId: "project-1",
          companyEntityId: "company-gc-1",
          companyEntityVersionId: "company-gc-ver-2",
          companyNameSnapshot: "建工自营总包有限公司",
          companyCreditCodeSnapshot: "91530000GC000001",
          effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
          endedAt: null,
          changeReason: "绑定项目自营总包公司自动加入",
          addedByUserId: "chairman-1"
        }
      });
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "project.participating_company.add",
          businessId: "participant-gc-1"
        })
      );
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "project.self_operated_general_contractor.assign",
          businessType: "project",
          businessId: "project-1"
        })
      );
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "project.operating_profile.auto_activate",
          metadata: {
            operatingLedgerEffectiveDate: "2026-06-01",
            triggerSource: "self_operated_general_contractor"
          }
        })
      );
      expect(result).toEqual({
        projectId: "project-1",
        contractingMode: "self_operated",
        generalContractorCompany: {
          companyEntityId: "company-gc-1",
          companyEntityVersionId: "company-gc-ver-2",
          name: "建工自营总包有限公司",
          creditCode: "91530000GC000001",
          effectiveFrom: "2026-06-01",
          lockedAt: expect.any(String),
          isLocked: true
        },
        autoAddedParticipatingCompany: true,
        operatingLedgerEffectiveDate: "2026-06-01"
      });
    });

    it("reuses an existing covering participating company without duplicating it", async () => {
      const { tx, participants } = buildSelfOperatedTx();
      participants.push({
        id: "participant-existing",
        effectiveFrom: new Date("2026-05-01T00:00:00.000Z"),
        endedAt: null
      });

      const result = await assignSelfOperatedGeneralContractor(
        {
          prisma: transactionPrisma(tx) as never,
          audit: audit as never,
          masterDataAccess: masterDataAccess as never
        },
        "project-1",
        "chairman-1",
        {
          companyEntityId: "company-gc-1",
          effectiveFrom: "2026-06-01",
          changeReason: "沿用已登记参与期间"
        }
      );

      expect(tx.projectParticipatingCompany.create).not.toHaveBeenCalled();
      expect(result.autoAddedParticipatingCompany).toBe(false);
      expect(result.operatingLedgerEffectiveDate).toBe("2026-06-01");
    });

    it("rejects when existing participating company starts after general contractor effectiveFrom or has endedAt", async () => {
      const { tx, participants } = buildSelfOperatedTx();
      participants.push({
        id: "participant-late",
        effectiveFrom: new Date("2026-06-15T00:00:00.000Z"),
        endedAt: null
      });

      await expect(
        assignSelfOperatedGeneralContractor(
          {
            prisma: transactionPrisma(tx) as never,
            audit: audit as never,
            masterDataAccess: masterDataAccess as never
          },
          "project-1",
          "chairman-1",
          {
            companyEntityId: "company-gc-1",
            effectiveFrom: "2026-06-01",
            changeReason: "尝试在晚于总包生效日的参与记录下绑定"
          }
        )
      ).rejects.toThrow("生效日晚于总包生效日或已设置停止日期");
      expect(tx.project.update).not.toHaveBeenCalled();
      expect(tx.projectAffiliateAssignment.create).not.toHaveBeenCalled();
    });

    it("blocks duplicate binding on an already self_operated project and switching from external mode", async () => {
      const selfOperatedTx = {
        $queryRaw: jest.fn().mockResolvedValueOnce([
          {
            id: "project-1",
            isActive: true,
            contractingMode: "self_operated",
            generalContractorCompanyEntityId: "company-gc-1",
            constructionEnterpriseLockedAt: new Date("2026-06-01T00:00:00.000Z"),
            operatingLedgerEffectiveDate: new Date("2026-06-01T00:00:00.000Z")
          }
        ])
      };
      await expect(
        assignSelfOperatedGeneralContractor(
          {
            prisma: transactionPrisma(selfOperatedTx) as never,
            audit: audit as never,
            masterDataAccess: masterDataAccess as never
          },
          "project-1",
          "chairman-1",
          {
            companyEntityId: "company-gc-2",
            effectiveFrom: "2026-06-01",
            changeReason: "重复绑定"
          }
        )
      ).rejects.toThrow("项目已绑定我方自营总包公司，不能重复绑定或更换总包公司");

      const externalTx = {
        $queryRaw: jest.fn().mockResolvedValueOnce([
          {
            id: "project-2",
            isActive: true,
            contractingMode: "external_construction_enterprise",
            generalContractorCompanyEntityId: null,
            constructionEnterpriseLockedAt: null,
            operatingLedgerEffectiveDate: null
          }
        ])
      };
      await expect(
        assignSelfOperatedGeneralContractor(
          {
            prisma: transactionPrisma(externalTx) as never,
            audit: audit as never,
            masterDataAccess: masterDataAccess as never
          },
          "project-2",
          "chairman-1",
          {
            companyEntityId: "company-gc-1",
            effectiveFrom: "2026-06-01",
            changeReason: "跨模式切换"
          }
        )
      ).rejects.toThrow("项目已绑定外部施工企业，不能切换为我方自营总包模式");
    });

    it("rejects assignAffiliate on a self_operated project and promotes unconfigured projects on normal external binding", async () => {
      const blockedTx = {
        $queryRaw: jest.fn().mockResolvedValueOnce([
          {
            id: "project-1",
            isActive: true,
            contractingMode: "self_operated",
            generalContractorCompanyEntityId: "company-gc-1",
            constructionEnterpriseLockedAt: new Date("2026-06-01T00:00:00.000Z"),
            operatingLedgerEffectiveDate: new Date("2026-06-01T00:00:00.000Z")
          }
        ])
      };
      await expect(
        assignAffiliate(
          {
            prisma: transactionPrisma(blockedTx) as never,
            audit: audit as never,
            masterDataAccess: masterDataAccess as never
          },
          "project-1",
          "chairman-1",
          {
            businessPartyVersionId: "party-ver-1",
            effectiveFrom: "2026-06-01",
            changeReason: "误绑外部企业"
          }
        )
      ).rejects.toThrow("项目已绑定我方自营总包公司，不能再绑定外部施工企业");

      const externalTx = {
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "project-2",
              isActive: true,
              contractingMode: "unconfigured",
              generalContractorCompanyEntityId: null,
              constructionEnterpriseLockedAt: null,
              operatingLedgerEffectiveDate: null
            }
          ])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ id: "party-1" }]),
        project: {
          update: jest.fn().mockResolvedValue({ id: "project-2" })
        },
        businessPartyVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "party-ver-1",
            businessPartyId: "party-1",
            snapshot: { name: "外部施工总包公司", unifiedSocialCreditCode: "91530000EXT001" }
          })
        },
        businessParty: {
          findUnique: jest.fn().mockResolvedValue({ id: "party-1", status: "active" })
        },
        projectAffiliateAssignment: {
          create: jest.fn().mockResolvedValue({ id: "assign-ext-1" })
        }
      };
      await assignAffiliate(
        {
          prisma: transactionPrisma(externalTx) as never,
          audit: audit as never,
          masterDataAccess: masterDataAccess as never
        },
        "project-2",
        "chairman-1",
        {
          businessPartyVersionId: "party-ver-1",
          effectiveFrom: "2026-06-01",
          changeReason: "外部绑定"
        }
      );
      expect(externalTx.project.update).toHaveBeenCalledWith({
        where: { id: "project-2" },
        data: { contractingMode: "external_construction_enterprise" }
      });
      expect(externalTx.projectAffiliateAssignment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          assignmentKind: "external_affiliate",
          projectContractingMode: "external_construction_enterprise"
        })
      });
    });

    it("excludes self_operated projects and filters external_affiliate in getAffiliateMappingReport", async () => {
      const prisma = {
        project: {
          findMany: jest.fn().mockResolvedValue([
            { id: "p-ext", code: "P01", name: "外部项目", contractingMode: "external_construction_enterprise" },
            { id: "p-self", code: "P02", name: "自营项目", contractingMode: "self_operated" }
          ])
        },
        projectAffiliateAssignment: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "assign-ext",
              projectId: "p-ext",
              businessPartyVersionId: "bpv-1",
              affiliateNameSnapshot: "外部施工企业",
              affiliateCreditCodeSnapshot: "91530000EXT",
              effectiveFrom: new Date("2026-05-01T00:00:00.000Z")
            }
          ])
        }
      };

      const report = await getAffiliateMappingReport({ prisma: prisma as never });

      expect(prisma.project.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { isActive: true, contractingMode: { not: "self_operated" } }
        })
      );
      expect(prisma.projectAffiliateAssignment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { endedAt: null, assignmentKind: "external_affiliate" }
        })
      );
      expect(report.rows.map((r) => r.projectId)).toEqual(["p-ext"]);
      expect(report.summary).toEqual({ ready: 1, missing: 0, conflict: 0 });
    });
  });

  describe("ProjectOperatingProfileService DTO isolation and GC participant protection", () => {
    it("returns generalContractorCompany and constructionEnterprise: null on self_operated project without leaking anchor ID", async () => {
      const prisma = {
        businessEntrySubmissionSnapshot: { findMany: jest.fn().mockResolvedValue([]) },
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: "project-1",
            operatingLedgerEffectiveDate: new Date("2026-06-01T00:00:00.000Z"),
            takeoverCompletedDate: null,
            takeoverStatus: "preparing",
            constructionEnterpriseLockedAt: new Date("2026-06-02T03:00:00.000Z"),
            contractingMode: "self_operated",
            generalContractorCompanyEntityId: "company-gc-1",
            generalContractorCompanyEntityVersionId: "company-gc-ver-2"
          })
        },
        projectAffiliateAssignment: {
          findFirst: jest.fn().mockResolvedValue({
            sourceCompanyEntityId: "company-gc-1",
            sourceCompanyEntityVersionId: "company-gc-ver-2",
            affiliateNameSnapshot: "建工自营总包有限公司",
            affiliateCreditCodeSnapshot: "91530000GC000001",
            effectiveFrom: new Date("2026-06-01T00:00:00.000Z")
          })
        },
        projectParticipatingCompany: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "participant-gc-1",
              companyEntityId: "company-gc-1",
              companyNameSnapshot: "建工自营总包有限公司",
              companyCreditCodeSnapshot: "91530000GC000001",
              effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
              endedAt: null,
              changeReason: "绑定项目自营总包公司自动加入"
            }
          ])
        },
        user: { findUnique: jest.fn().mockResolvedValue({ id: "finance-1", isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_director" }]) },
        position: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const service = new ProjectOperatingProfileService(
        prisma as never,
        audit as never,
        masterDataAccess as never
      );

      const profile = await service.getProfile("project-1", "finance-1");

      expect(profile.contractingMode).toBe("self_operated");
      expect(profile.constructionEnterprise).toBeNull();
      expect(profile.generalContractorCompany).toEqual({
        companyEntityId: "company-gc-1",
        companyEntityVersionId: "company-gc-ver-2",
        name: "建工自营总包有限公司",
        creditCode: "91530000GC000001",
        effectiveFrom: "2026-06-01",
        lockedAt: "2026-06-02T03:00:00.000Z",
        isLocked: true
      });
      expect(prisma.projectAffiliateAssignment.findFirst).toHaveBeenCalledTimes(1);
      expect(prisma.projectAffiliateAssignment.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { projectId: "project-1", endedAt: null, assignmentKind: "self_operated_anchor" }
        })
      );
    });

    it("blocks removing and deactivating the self-operated general contractor company", async () => {
      const removeTx = {
        $queryRaw: jest.fn().mockResolvedValueOnce([
          {
            id: "participant-gc-1",
            projectId: "project-1",
            companyEntityId: "company-gc-1",
            companyEntityVersionId: "company-gc-ver-2",
            effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
            endedAt: null,
            generalContractorCompanyEntityId: "company-gc-1"
          }
        ]),
        projectParticipatingCompany: { delete: jest.fn() }
      };
      const removeService = new ProjectOperatingProfileService(
        transactionPrisma(removeTx) as never,
        audit as never,
        masterDataAccess as never
      );
      await expect(
        removeService.removeParticipatingCompany("project-1", "participant-gc-1", "chairman-1")
      ).rejects.toThrow("自营总包公司不可移出或停用项目参与公司名单");
      expect(removeTx.projectParticipatingCompany.delete).not.toHaveBeenCalled();

      const deactivateTx = {
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "project-1",
              contractingMode: "self_operated",
              generalContractorCompanyEntityId: "company-gc-1"
            }
          ])
          .mockResolvedValueOnce([
            {
              id: "participant-gc-1",
              projectId: "project-1",
              companyEntityId: "company-gc-1",
              companyEntityVersionId: "company-gc-ver-2",
              effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
              endedAt: null
            }
          ]),
        projectParticipatingCompany: { update: jest.fn() }
      };
      const deactivateService = new ProjectOperatingProfileService(
        transactionPrisma(deactivateTx) as never,
        audit as never,
        masterDataAccess as never
      );
      await expect(
        deactivateService.deactivateParticipatingCompany("project-1", "participant-gc-1", "chairman-1", {
          endedOn: "2026-08-01",
          changeReason: "尝试停用总包公司"
        })
      ).rejects.toThrow("自营总包公司不可移出或停用项目参与公司名单");
      expect(deactivateTx.projectParticipatingCompany.update).not.toHaveBeenCalled();
    });

    it("includes ProjectUpstreamFundFact in formal-fact check when removing a non-GC participant", async () => {
      const tx = {
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "participant-other",
              projectId: "project-1",
              companyEntityId: "company-other",
              companyEntityVersionId: "company-other-ver-1",
              effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
              endedAt: null,
              generalContractorCompanyEntityId: "company-gc-1"
            }
          ])
          .mockResolvedValueOnce([{ hasFormalFacts: true, breaksLedgerCoverage: false }]),
        projectParticipatingCompany: { delete: jest.fn() }
      };
      const service = new ProjectOperatingProfileService(
        transactionPrisma(tx) as never,
        audit as never,
        masterDataAccess as never
      );

      await expect(
        service.removeParticipatingCompany("project-1", "participant-other", "chairman-1")
      ).rejects.toThrow("该公司已有正式经营事实，只能停止新增业务，不能删除");
      const factQuery = JSON.stringify(tx.$queryRaw.mock.calls[1][0]);
      expect(factQuery).toContain("ProjectUpstreamFundFact");
      expect(factQuery).toContain("companyEntityId");
    });
  });

  describe("External-affiliate guards and self-operated owner settlement", () => {
    it("rejects self_operated projects in resolveCurrentProjectAffiliate and filters external_affiliate", async () => {
      const selfTx = {
        project: {
          findUnique: jest.fn().mockResolvedValue({ contractingMode: "self_operated" })
        },
        projectAffiliateAssignment: { findMany: jest.fn() }
      };
      await expect(resolveCurrentProjectAffiliate(selfTx as never, "project-1")).rejects.toThrow(
        SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE
      );
      expect(selfTx.projectAffiliateAssignment.findMany).not.toHaveBeenCalled();

      const externalTx = {
        project: {
          findUnique: jest.fn().mockResolvedValue({
            contractingMode: "external_construction_enterprise"
          })
        },
        projectAffiliateAssignment: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "assign-ext-1",
              businessPartyId: "party-1",
              businessPartyVersionId: "party-ver-1",
              affiliateNameSnapshot: "外部施工企业",
              affiliateCreditCodeSnapshot: "91530000EXT"
            }
          ])
        }
      };
      await expect(resolveCurrentProjectAffiliate(externalTx as never, "project-2")).resolves.toMatchObject({
        assignmentId: "assign-ext-1"
      });
      expect(externalTx.projectAffiliateAssignment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { projectId: "project-2", endedAt: null, assignmentKind: "external_affiliate" }
        })
      );
    });

    it("blocks external-only services on self_operated projects", async () => {
      const selfProjectTx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1" }]),
        project: {
          findFirst: jest.fn().mockResolvedValue({
            id: "project-1",
            contractingMode: "self_operated"
          })
        },
        projectAffiliateContractFact: { findUnique: jest.fn().mockResolvedValue(null) },
        projectAffiliateCompanyContract: { findUnique: jest.fn().mockResolvedValue(null) },
        projectUpstreamFundFact: { findUnique: jest.fn().mockResolvedValue(null) }
      };
      const affiliateBusiness = new ProjectAffiliateBusinessService(
        transactionPrisma(selfProjectTx) as never
      );
      await expect(
        affiliateBusiness.recordContractFact("project-1", "staff-1", {
          contractType: "material_purchase",
          externalContractReference: "EXT-001",
          counterpartyName: "下游供应商",
          signedAt: "2026-06-01",
          amountNature: "fixed",
          amountCents: "10000",
          advanceAllowed: false,
          basisType: "oral",
          idempotencyKey: "idem-contract-1"
        })
      ).rejects.toThrow(SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE);

      const affiliateCompanyContract = new ProjectAffiliateCompanyContractService(
        transactionPrisma(selfProjectTx) as never
      );
      await expect(
        affiliateCompanyContract.record("project-1", "staff-1", {
          contractReference: "UP-001",
          contractName: "对上合同",
          signedAt: "2026-06-01",
          rightsObligationsSummary: "权利义务",
          amountNature: "fixed",
          amountCents: "10000",
          companyEntityId: "company-gc-1",
          fileId: "file-1",
          idempotencyKey: "idem-up-1"
        })
      ).rejects.toThrow(SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE);

      const deductionService = new ProjectConstructionEnterpriseDeductionService(
        transactionPrisma(selfProjectTx) as never
      );
      await expect(
        deductionService.recordDeduction("project-1", "director-1", {
          feeName: "管理费",
          amountCents: "5000",
          occurredAt: "2026-06-01",
          idempotencyKey: "idem-ded-1"
        })
      ).rejects.toThrow(SELF_OPERATED_NO_EXTERNAL_AFFILIATE_MESSAGE);

      const ownerContractTx = {
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: "project-1",
            name: "自营项目",
            code: "P-SELF",
            isActive: true
          })
        },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "chairman" }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateAssignment: { findFirst: jest.fn().mockResolvedValue(null) },
        projectOwnerContract: { findMany: jest.fn().mockResolvedValue([]) },
        projectOwnerContractSupplement: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const ownerContracts = new ProjectOwnerContractService(
        transactionPrisma(ownerContractTx) as never
      );
      const listResult = await ownerContracts.listByProject("project-1", "chairman-1");
      expect(listResult.constructionEnterprise).toBeNull();
      expect(ownerContractTx.projectAffiliateAssignment.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { projectId: "project-1", endedAt: null, assignmentKind: "external_affiliate" }
        })
      );
    });

    it("records self-operated owner settlement using anchor FK and participating_company creditor", async () => {
      const tx = {
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([{ id: "project-1" }]) // lockMasterDataRow
          .mockResolvedValueOnce([
            {
              uploadedByUserId: "contract-1",
              storageStatus: "active",
              contentSha256: "a".repeat(64)
            }
          ]) // FileObject check
          .mockResolvedValueOnce([{ amountYuan: "0.0000" }]), // readOwnerSettlementCumulative
        user: { findUnique: jest.fn().mockResolvedValue({ id: "contract-1", isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([{ positionKey: "finance_accountant" }]) },
        position: { findMany: jest.fn().mockResolvedValue([]) },
        projectOwnerSettlementEntry: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({
            id: "owner-settlement-1",
            ownerName: "某市水务局",
            settledAt: new Date("2026-06-15T00:00:00.000Z"),
            amountYuan: new Prisma.Decimal("50000.0000"),
            periodLabel: null,
            remark: null
          })
        },
        project: {
          findFirst: jest.fn().mockResolvedValue({
            operatingLedgerEffectiveDate: new Date("2026-06-01T00:00:00.000Z"),
            contractingMode: "self_operated",
            generalContractorCompanyEntityId: "company-gc-1"
          })
        },
        projectAffiliateAssignment: {
          findFirst: jest.fn().mockResolvedValue({
            id: "anchor-1",
            businessPartyId: "bp-gc-1",
            businessPartyVersionId: "company-gc-ver-2"
          })
        },
        auditLog: { create: jest.fn() }
      };
      const operatingSources = {
        appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(true)
      };
      const service = new ProjectService(
        transactionPrisma(tx) as never,
        audit as never,
        undefined,
        undefined,
        operatingSources as never
      );

      await expect(
        service.recordOwnerSettlement("project-1", "contract-1", {
          ownerName: "某市水务局",
          settledAt: "2026-06-15",
          amountYuan: "50000.0000",
          voucherFileId: "voucher-1",
          idempotencyKey: "owner-settle-idem-1"
        })
      ).resolves.toEqual(
        expect.objectContaining({ id: "owner-settlement-1", amountYuan: "50000.0000" })
      );

      expect(tx.projectAffiliateAssignment.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { projectId: "project-1", endedAt: null, assignmentKind: "self_operated_anchor" }
        })
      );
      expect(tx.projectOwnerSettlementEntry.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          affiliateAssignmentId: "anchor-1",
          affiliateBusinessPartyVersionId: "company-gc-ver-2"
        })
      });

      const adapter = new ProjectOwnerSettlementEntryOperatingSourceAdapter();
      const fact = adapter.toOperatingFactInput({
        projectId: "project-1",
        sourceType: "project_owner_settlement_entry",
        sourceBusinessId: "owner-settlement-1",
        sourceBusinessCode: "业主结算/owner-settlement-1",
        sourceVersion: 1,
        status: "confirmed",
        sourceSnapshot: {
          formalStatus: "confirmed",
          ownerName: "某市水务局",
          ownerSubjectId: "owner:某市水务局",
          settledAt: "2026-06-15T00:00:00.000Z",
          recordedAt: "2026-06-15T08:00:00.000Z",
          recordedByUserId: "contract-1",
          signedAmountYuan: "50000.0000",
          voucherFileId: "voucher-1",
          voucherSha256: "a".repeat(64),
          contractingMode: "self_operated",
          generalContractorCompanyEntityId: "company-gc-1",
          affiliate: {
            assignmentId: "anchor-1",
            businessPartyVersionId: "company-gc-ver-2",
            name: "建工自营总包有限公司",
            creditCode: "91530000GC000001"
          }
        }
      });
      expect(fact.entryKind).toBe("original");
      if (fact.entryKind === "original") {
        expect(fact.input.subjects.creditor).toEqual({
          kind: "participating_company",
          id: "company-gc-1"
        });
        expect(fact.input.impacts.every((i) => i.subject?.kind === "participating_company" && i.subject.id === "company-gc-1")).toBe(true);
      }
    });
  });

  describe("Unified entry scene & operational-write-freeze registration", () => {
    it("registers project_self_operated_general_contractor scene, authorization, and project write-freeze classification", async () => {
      const scene = BUSINESS_ENTRY_SCENE_DEFINITIONS.find(
        (item) => item.key === "project_self_operated_general_contractor"
      );
      expect(scene).toBeDefined();
      expect(scene?.fields.map((f) => [f.key, f.label])).toEqual([
        ["companyEntityId", "我方总包公司"],
        ["effectiveFrom", "生效日"],
        ["changeReason", "绑定依据及原因"]
      ]);

      const projectOperatingProfiles = {
        assertCanMaintainBusinessEntry: jest.fn().mockResolvedValue(undefined)
      };
      const authService = new BusinessEntrySceneAuthorizationService(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        projectOperatingProfiles as never,
        {} as never,
        {} as never,
        {} as never
      );
      await authService.assertAuthorized({
        sceneKey: "project_self_operated_general_contractor",
        actorUserId: "chairman-1",
        projectId: "project-1",
        operation: "edit",
        scope: "project",
        target: { entityType: "project", entityId: "project-1" },
        values: {}
      });
      expect(projectOperatingProfiles.assertCanMaintainBusinessEntry).toHaveBeenCalledWith(
        "project-1",
        "chairman-1",
        undefined
      );

      expect(
        operationalWriteModulesFor(
          ProjectController,
          ProjectController.prototype.assignSelfOperatedGeneralContractor
        )
      ).toEqual(["project"]);
    });
  });
});
