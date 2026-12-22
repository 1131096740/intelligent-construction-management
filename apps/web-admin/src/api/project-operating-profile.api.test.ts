import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addProjectParticipatingCompany,
  adjustProjectConstructionEnterpriseEffectiveDate,
  assignProjectConstructionEnterprise,
  assignProjectSelfOperatedGeneralContractor,
  deactivateProjectParticipatingCompany,
  fetchProjectOperatingProfile,
  fetchProjectParticipatingCompanyOptions,
  fetchProjectConstructionEnterpriseOptions,
  removeProjectParticipatingCompany,
  resolveProjectContractingMode,
  updateProjectOperatingProfile
} from "./project-operating-profile.api";

const mockApiFetch = vi.fn();
vi.mock("./api-fetch", () => ({ apiFetch: (...args: unknown[]) => mockApiFetch(...args) }));

describe("project operating profile api", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockImplementation(async () => new Response(JSON.stringify({}), { status: 200 }));
  });

  it("uses project-scoped profile and participant endpoints", async () => {
    await fetchProjectOperatingProfile("project/1");
    await fetchProjectParticipatingCompanyOptions("project/1");
    await fetchProjectConstructionEnterpriseOptions("project/1");
    await updateProjectOperatingProfile("project/1", { takeoverStatus: "balance_review" });
    await addProjectParticipatingCompany("project/1", {
      companyEntityId: "company-1",
      effectiveFrom: "2026-08-01",
      changeReason: "项目参与"
    });
    await assignProjectConstructionEnterprise("project/1", {
      businessPartyVersionId: "party-version-1",
      effectiveFrom: "2026-08-01T00:00:00.000Z",
      changeReason: "项目施工企业"
    });
    await adjustProjectConstructionEnterpriseEffectiveDate("project/1", {
      effectiveFrom: "2026-06-01",
      changeReason: "补录历史业主付款，向前调整生效日"
    });
    await assignProjectSelfOperatedGeneralContractor("project/1", {
      companyEntityId: "company-1",
      effectiveFrom: "2026-08-01",
      changeReason: "我方直接总包"
    });
    await deactivateProjectParticipatingCompany("project/1", "participant/1", {
      endedOn: "2026-08-14",
      changeReason: "停止新增业务"
    });
    await removeProjectParticipatingCompany("project/1", "participant/1");

    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual([
      "/projects/project%2F1/operating-profile",
      "/projects/project%2F1/participating-company-options",
      "/projects/project%2F1/construction-enterprise-options",
      "/projects/project%2F1/operating-profile",
      "/projects/project%2F1/participating-companies",
      "/projects/project%2F1/construction-enterprise",
      "/projects/project%2F1/construction-enterprise/effective-date",
      "/projects/project%2F1/self-operated-general-contractor",
      "/projects/project%2F1/participating-companies/participant%2F1/deactivation",
      "/projects/project%2F1/participating-companies/participant%2F1"
    ]);
    expect(mockApiFetch.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual([
      "GET", "GET", "GET", "PATCH", "POST", "POST", "PATCH", "POST", "PATCH", "DELETE"
    ]);
    expect(JSON.parse(String(mockApiFetch.mock.calls[6]?.[1]?.body))).toEqual({
      effectiveFrom: "2026-06-01",
      changeReason: "补录历史业主付款，向前调整生效日"
    });
    expect(JSON.parse(String(mockApiFetch.mock.calls[7]?.[1]?.body))).toEqual({
      companyEntityId: "company-1",
      effectiveFrom: "2026-08-01",
      changeReason: "我方直接总包"
    });
  });

  it("resolves contractingMode with backward compatibility for legacy read models", () => {
    expect(resolveProjectContractingMode(null)).toBe("unconfigured");
    expect(resolveProjectContractingMode({ constructionEnterprise: null })).toBe("unconfigured");
    expect(
      resolveProjectContractingMode({
        constructionEnterprise: {
          assignmentId: "a1",
          businessPartyId: "bp1",
          businessPartyVersionId: "bpv1",
          name: "外部施工企业",
          creditCode: null,
          effectiveFrom: "2026-08-01",
          lockedAt: null,
          isLocked: true
        }
      })
    ).toBe("external_construction_enterprise");
    expect(
      resolveProjectContractingMode({
        constructionEnterprise: null,
        generalContractorCompany: {
          companyEntityId: "c1",
          companyEntityVersionId: "cv1",
          name: "我方总包公司",
          creditCode: "91310000MA1FL00001",
          effectiveFrom: "2026-08-01",
          lockedAt: "2026-08-01T00:00:00.000Z",
          isLocked: true
        }
      })
    ).toBe("self_operated");
    expect(
      resolveProjectContractingMode({
        contractingMode: "self_operated",
        constructionEnterprise: null,
        generalContractorCompany: null
      })
    ).toBe("self_operated");
  });
});
