import "reflect-metadata";
import {
  ACTION_REQUIRED_ROLES,
  CONTRACT_LEDGER_READ_ROLE_KEYS
} from "@jiangkong/shared-domain";
import { REQUIRED_PROJECT_ACTION_KEY } from "../auth/decorators/require-project-role.decorator";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { ProjectController } from "./project.controller";

describe("project stage D capability controller wiring", () => {
  it.each(["createCapability", "updateCapability"])(
    "keeps %s aligned with project basic-data permission",
    (method) => {
      const handler = (ProjectController.prototype as unknown as Record<string, object>)[method];
      expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler)).toBe("project.basics.manage");
    }
  );

  it.each([
    ["upstreamFundRecordCapability", "project.upstream_fund_fact.record"],
    ["upstreamFundConfirmationCapability", "project.upstream_fund_fact.confirm"],
    ["uploadUpstreamFundPrivateFile", "project.upstream_fund_fact.record"],
    ["uploadAffiliateContractPrivateFile", "project.affiliate_contract_fact.record"],
    ["uploadAffiliateSettlementPrivateFile", "project.affiliate_settlement_fact.record"],
    ["uploadAffiliatePaymentPrivateFile", "project.affiliate_payment_fact.record"],
    [
      "uploadAffiliateBusinessEvidencePrivateFile",
      "project.affiliate_business_fact.evidence_supplement"
    ],
    ["updateOperatingProfile", "project.operating_profile.manage"],
    ["constructionEnterpriseOptions", "project.master_data.manage"],
    ["assignConstructionEnterprise", "project.master_data.manage"],
    ["adjustConstructionEnterpriseEffectiveDate", "project.master_data.manage"],
    ["addParticipatingCompany", "project.master_data.manage"],
    ["deactivateParticipatingCompany", "project.master_data.manage"],
    ["removeParticipatingCompany", "project.master_data.manage"],
    ["assignAffiliate", "project.master_data.manage"]
  ])("guards %s with %s", (method, action) => {
    const handler = (ProjectController.prototype as unknown as Record<string, object>)[method];
    expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler)).toBe(action);
  });

  it("guards participatingCompanyOptions with scoped fund-flow and contract-ledger read roles", () => {
    const handler = ProjectController.prototype.participatingCompanyOptions;
    expect(Reflect.getMetadata(REQUIRED_PROJECT_ACTION_KEY, handler)).toBeUndefined();
    const scoped = Reflect.getMetadata(REQUIRED_POSITIONS_KEY, handler) as string[];
    expect(scoped).toEqual(
      expect.arrayContaining([
        ...ACTION_REQUIRED_ROLES["fund_flow.read"],
        ...CONTRACT_LEDGER_READ_ROLE_KEYS
      ])
    );
  });

  it("keeps operating-profile input DTOs as runtime validation metatypes", () => {
    const updateTypes = Reflect.getMetadata(
      "design:paramtypes",
      ProjectController.prototype,
      "updateOperatingProfile"
    );
    const participantTypes = Reflect.getMetadata(
      "design:paramtypes",
      ProjectController.prototype,
      "addParticipatingCompany"
    );
    expect(updateTypes).toEqual(expect.arrayContaining([expect.any(Function)]));
    expect(participantTypes).toEqual(expect.arrayContaining([expect.any(Function)]));
  });

  it("rejects affiliate evidence upload before the file service stores anything", async () => {
    const denied = new Error("当前岗位不能为该施工企业外部事实补充依据");
    const affiliateBusiness = {
      assertEvidenceUploadAllowed: jest.fn().mockRejectedValue(denied)
    };
    const files = { uploadPrivateFile: jest.fn() };
    const controller = new ProjectController(
      {} as never,
      affiliateBusiness as never,
      undefined,
      files as never
    );

    await expect(
      controller.uploadAffiliateBusinessEvidencePrivateFile(
        "project-1",
        "contract-fact-1",
        {
          originalname: "evidence.pdf",
          mimetype: "application/pdf",
          size: 8,
          buffer: Buffer.from("evidence")
        },
        { id: "employee-1" } as never,
        { businessType: "contract" }
      )
    ).rejects.toBe(denied);
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });
});
