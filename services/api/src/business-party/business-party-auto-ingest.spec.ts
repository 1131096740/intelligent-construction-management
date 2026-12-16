import { BadRequestException } from "@nestjs/common";
import { ensureDownstreamBusinessPartyInTransaction } from "./business-party-auto-ingest";

describe("ensureDownstreamBusinessPartyInTransaction", () => {
  function makeTx(options: {
    ownCompanies?: Array<{ id: string; name: string }>;
    affiliates?: Array<{
      businessPartyId: string;
      businessPartyVersionId: string;
      affiliateNameSnapshot: string;
    }>;
    existingParty?: {
      id: string;
      name: string;
      normalizedName: string;
      status: string;
      categories: string[];
      unifiedSocialCreditCode?: string | null;
    } | null;
    existingVersion?: { id: string; businessPartyId: string; versionNo: number } | null;
  } = {}) {
    const ownCompanies = options.ownCompanies ?? [];
    const affiliates = options.affiliates ?? [];
    return {
      $executeRaw: jest.fn().mockResolvedValue(1),
      companyEntityVersion: {
        findFirst: jest.fn().mockImplementation(async ({ where }: { where: { name: string } }) =>
          ownCompanies.find((c) => c.name === where.name) ?? null
        )
      },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue(affiliates)
      },
      businessParty: {
        findUnique: jest.fn().mockResolvedValue(options.existingParty ?? null),
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: "bp-created-1",
          ...data
        })),
        update: jest.fn().mockImplementation(async ({ data }) => ({
          id: options.existingParty?.id ?? "bp-existing-1",
          ...data
        }))
      },
      businessPartyVersion: {
        findUnique: jest.fn().mockResolvedValue(options.existingVersion ?? null),
        findFirst: jest.fn().mockResolvedValue(options.existingVersion ?? null),
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: "bpv-created-1",
          ...data
        }))
      }
    };
  }

  it("auto-creates a new downstream BusinessParty with contract-type category and audit log", async () => {
    const tx = makeTx();
    const audit = { record: jest.fn().mockResolvedValue(undefined) };

    const result = await ensureDownstreamBusinessPartyInTransaction(
      tx as never,
      {
        projectId: "proj-1",
        actorUserId: "user-1",
        partyName: "  福建建安建材有限公司  ",
        contractTypeKey: "material_purchase",
        contactName: "张工",
        contactPhone: "13800138000",
        sourceLabel: "合同业务自动建档（表外已签补录）",
        sourceBusinessType: "project_affiliate_contract_fact",
        sourceBusinessId: "fact-1"
      },
      audit
    );

    expect(result).toEqual({
      businessPartyId: "bp-created-1",
      businessPartyVersionId: "bpv-created-1",
      name: "福建建安建材有限公司",
      categories: ["material_supplier"],
      created: true,
      categoryAdded: true
    });
    expect(tx.businessParty.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: "福建建安建材有限公司",
        normalizedName: "福建建安建材有限公司",
        unifiedSocialCreditCode: null,
        categories: ["material_supplier"],
        autoCreatedSource: "合同业务自动建档（表外已签补录）",
        status: "active"
      })
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "business_party.auto_create_from_contract",
        metadata: expect.objectContaining({
          categories: ["material_supplier"],
          creditCodePending: true
        })
      })
    );
  });

  it("reuses existing BusinessParty by normalized name and appends category without overwriting existing tags", async () => {
    const tx = makeTx({
      existingParty: {
        id: "bp-1",
        name: "福建建安建材有限公司",
        normalizedName: "福建建安建材有限公司",
        status: "active",
        categories: ["material_supplier"],
        unifiedSocialCreditCode: "91350200MA0000001X"
      },
      existingVersion: { id: "bpv-2", businessPartyId: "bp-1", versionNo: 2 }
    });

    const result = await ensureDownstreamBusinessPartyInTransaction(tx as never, {
      projectId: "proj-1",
      actorUserId: "user-1",
      partyName: "福建建安建材有限公司",
      contractTypeKey: "equipment_rental",
      sourceLabel: "合同业务自动建档",
      sourceBusinessType: "contract_version"
    });

    expect(result).toEqual({
      businessPartyId: "bp-1",
      businessPartyVersionId: "bpv-2",
      name: "福建建安建材有限公司",
      categories: ["material_supplier", "equipment_lessor"],
      created: false,
      categoryAdded: true
    });
    expect(tx.businessParty.create).not.toHaveBeenCalled();
    expect(tx.businessParty.update).toHaveBeenCalledWith({
      where: { id: "bp-1" },
      data: { categories: ["material_supplier", "equipment_lessor"] }
    });
  });

  it("blocks own company entities from auto-ingesting as downstream BusinessParty", async () => {
    const tx = makeTx({
      ownCompanies: [{ id: "co-v1", name: "我方工程有限公司" }]
    });

    await expect(
      ensureDownstreamBusinessPartyInTransaction(tx as never, {
        projectId: "proj-1",
        actorUserId: "user-1",
        partyName: "我方工程有限公司",
        contractTypeKey: "material_purchase",
        sourceLabel: "合同业务自动建档",
        sourceBusinessType: "project_affiliate_contract_fact"
      })
    ).rejects.toThrow(BadRequestException);
    expect(tx.businessParty.create).not.toHaveBeenCalled();
  });

  it("blocks the project's construction enterprise from auto-ingesting as downstream BusinessParty", async () => {
    const tx = makeTx({
      affiliates: [
        {
          businessPartyId: "bp-ce",
          businessPartyVersionId: "bpv-ce",
          affiliateNameSnapshot: "中建某局集团有限公司"
        }
      ]
    });

    await expect(
      ensureDownstreamBusinessPartyInTransaction(tx as never, {
        projectId: "proj-1",
        actorUserId: "user-1",
        partyName: "中建某局集团有限公司",
        contractTypeKey: "labor_subcontract",
        sourceLabel: "合同业务自动建档",
        sourceBusinessType: "project_affiliate_contract_fact"
      })
    ).rejects.toThrow("该单位属于本项目施工企业");
    expect(tx.projectAffiliateAssignment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: "proj-1", assignmentKind: "external_affiliate" }
      })
    );
    expect(tx.businessParty.create).not.toHaveBeenCalled();
  });

  it("uses a mode-neutral error message when blocking own company entities", async () => {
    const tx = makeTx({
      ownCompanies: [{ id: "co-v1", name: "我方自营总包公司" }]
    });

    await expect(
      ensureDownstreamBusinessPartyInTransaction(tx as never, {
        projectId: "proj-self",
        actorUserId: "user-1",
        partyName: "我方自营总包公司",
        contractTypeKey: "material_purchase",
        sourceLabel: "合同业务自动建档",
        sourceBusinessType: "contract_version"
      })
    ).rejects.toThrow("该单位与我方公司主体档案一致，不能作为下游合作单位入档");
  });
});
