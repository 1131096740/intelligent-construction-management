import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const signedRecordPage = readFileSync(new URL("./SignedContractRecordPage.vue", import.meta.url), "utf8");
const hubPage = readFileSync(new URL("./components/ContractWorkbenchClassificationHub.vue", import.meta.url), "utf8");
const listPage = readFileSync(new URL("./ContractListPage.vue", import.meta.url), "utf8");

describe("signed contract record dedicated page and three-entry unification (#628)", () => {
  it("provides a dedicated full page with 3 completely separate tabs and zero project-overview leakage", () => {
    expect(signedRecordPage).toContain("← 返回合同工作台");
    expect(signedRecordPage).toContain("表外合同补录（施工企业 ↔ 下游）");
    expect(signedRecordPage).toContain("对上合同补录（施工企业 ↔ 我方）");
    expect(signedRecordPage).toContain("业主主合同登记与补充协议（业主 ↔ 施工企业）");
    expect(signedRecordPage).toContain("listSimpleContractProjects");
    expect(signedRecordPage).toContain("contracts-only");
    expect(signedRecordPage).not.toContain("operating-funds-overview");
    expect(signedRecordPage).not.toContain("/项目经营");
  });

  it("unifies the three top entries on ContractListPage with explicit owner-vs-upward divider", () => {
    expect(listPage).toContain("新建合同（送审）");
    expect(listPage).toContain("已签合同补录");
    expect(listPage).toContain("历史合同接管");
    expect(listPage).toContain("— 业主总包主合同（不属对上合同）—");
    expect(listPage).toContain("表内历史合同接管（我方公司 ↔ 下游单位）");
    expect(listPage).toContain("表外历史合同接管（施工企业 ↔ 下游单位）");
    expect(listPage).toContain("对上历史合同接管（施工企业 ↔ 我方公司）");
  });

  it("aligns classification hub buttons, source badges, and owner row routing to /合同工作台/已签补录", () => {
    expect(hubPage).toContain("新建表内合同（送审）");
    expect(hubPage).toContain("表内历史合同接管");
    expect(hubPage).toContain("新建表外合同（送审）");
    expect(hubPage).toContain("补录已签表外合同");
    expect(hubPage).toContain("表外历史合同接管");
    expect(hubPage).toContain("新建对上合同（送审）");
    expect(hubPage).toContain("补录已签对上合同");
    expect(hubPage).toContain("对上历史合同接管");
    expect(hubPage).toContain("登记业主主合同");
    expect(hubPage).toContain("查看 / 补充协议");
    expect(hubPage).toContain('path: \'/合同工作台/已签补录\'');
    expect(hubPage).toContain('"新签送审"');
    expect(hubPage).toContain('"已签补录"');
    expect(hubPage).toContain('"历史接管"');
    expect(hubPage).toContain("canAccessSignedContractRecord");
    expect(hubPage).toContain("ownerContractRouteLocation");
  });

  it("constrains .signed-record-tabs-panel grid track with minmax(0, 1fr) and overflow hidden (P0-18)", () => {
    const panelBlock = signedRecordPage.match(/\.signed-record-tabs-panel\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(panelBlock).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(panelBlock).toContain("overflow: hidden");
  });
});
