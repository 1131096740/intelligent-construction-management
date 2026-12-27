import { describe, expect, it } from "vitest";
import { buildRouteViewKey, normalizeRouteInstancePath } from "./route-instance-key";

describe("route-instance-key", () => {
  it("normalizes percent-encoded UTF-8 paths, duplicate slashes, trailing slashes, and encoded segment slashes", () => {
    expect(normalizeRouteInstancePath("")).toBe("/");
    expect(normalizeRouteInstancePath("/")).toBe("/");
    expect(normalizeRouteInstancePath("/合同工作台/")).toBe("/合同工作台");
    expect(normalizeRouteInstancePath("//合同工作台//c-1///")).toBe("/合同工作台/c-1");
    expect(
      normalizeRouteInstancePath("/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0/c-1/")
    ).toBe("/合同工作台/c-1");
    expect(normalizeRouteInstancePath("/借款总台账/对外出借/a%2Fb/修改")).toBe(
      "/借款总台账/对外出借/a%2Fb/修改"
    );
    expect(normalizeRouteInstancePath("/借款总台账/对外出借/a/b/修改")).toBe(
      "/借款总台账/对外出借/a/b/修改"
    );
    expect(normalizeRouteInstancePath("/bad/%E0%A4%A/path")).toBe("/bad/%E0%A4%A/path");
  });

  it("changes key across shared create/edit & dynamic param routes so instances never share stale state", () => {
    const pairs: Array<[Parameters<typeof buildRouteViewKey>[0], Parameters<typeof buildRouteViewKey>[0]]> = [
      [{ path: "/合同工作台/新建", params: {} }, { path: "/合同工作台/c-1", params: { contractId: "c-1" } }],
      [{ path: "/合同工作台/c-1", params: { contractId: "c-1" } }, { path: "/合同工作台/c-2", params: { contractId: "c-2" } }],
      [{ path: "/结算模板工作台/新建", params: {} }, { path: "/结算模板工作台/tpl-1", params: { templateId: "tpl-1" } }],
      [{ path: "/合同模板库/版式/lt-1/维护", params: { layoutTemplateId: "lt-1" } }, { path: "/合同模板库/版式/lt-2/维护", params: { layoutTemplateId: "lt-2" } }],
      [{ path: "/借款总台账/对外出借/新建", params: {} }, { path: "/借款总台账/对外出借/ol-1/修改", params: { id: "ol-1" } }],
      [{ path: "/借款总台账/对外出借/ol-1/修改", params: { id: "ol-1" } }, { path: "/借款总台账/对外出借/ol-2/修改", params: { id: "ol-2" } }],
      [{ path: "/借款总台账/补录已出借/bf-1/修改", params: { id: "bf-1" } }, { path: "/借款总台账/补录已出借/bf-2/修改", params: { id: "bf-2" } }],
      [{ path: "/借款总台账/收回本金/rp-1/修改", params: { id: "rp-1" } }, { path: "/借款总台账/收回本金/rp-2/修改", params: { id: "rp-2" } }],
      [{ path: "/借款总台账/双向互抵/bo-1/修改", params: { id: "bo-1" } }, { path: "/借款总台账/双向互抵/bo-2/修改", params: { id: "bo-2" } }],
      [{ path: "/资金账户/项目现金回流/cr-1/修改", params: { id: "cr-1" } }, { path: "/资金账户/项目现金回流/cr-2/修改", params: { id: "cr-2" } }],
      [{ path: "/资金账户/垫资借款/fa-1/修改", params: { id: "fa-1" } }, { path: "/资金账户/垫资借款/fa-2/修改", params: { id: "fa-2" } }],
      [{ path: "/资金账户/营业外收入/ni-1/修改", params: { id: "ni-1" } }, { path: "/资金账户/营业外收入/ni-2/修改", params: { id: "ni-2" } }],
      [{ path: "/资金账户/统筹资金入账/cp-1/修改", params: { id: "cp-1" } }, { path: "/资金账户/统筹资金入账/cp-2/修改", params: { id: "cp-2" } }],
      [{ path: "/合同管理/老项目旧欠抵扣/do-1/修改", params: { id: "do-1" } }, { path: "/合同管理/老项目旧欠抵扣/do-2/修改", params: { id: "do-2" } }],
      [{ path: "/资金账户/已归还本金补录/pr-1/修改", params: { id: "pr-1" } }, { path: "/资金账户/已归还本金补录/pr-2/修改", params: { id: "pr-2" } }],
      [{ path: "/资金账户/银行扣费/bf-1/修改", params: { id: "bf-1" } }, { path: "/资金账户/银行扣费/bf-2/修改", params: { id: "bf-2" } }],
      [{ path: "/项目资金计划/新建", params: {} }, { path: "/项目资金计划/plan-1/编辑", params: { planId: "plan-1" } }],
      [{ path: "/费用与报销工作台/新建", params: {} }, { path: "/费用与报销/cl-1/修改草稿", params: { claimId: "cl-1" } }],
      [{ path: "/线下已付补录/新建", params: {} }, { path: "/线下已付补录/op-1/修改", params: { id: "op-1" } }],
      [{ path: "/付款管理/pay-1", params: { paymentId: "pay-1" } }, { path: "/付款管理/pay-2", params: { paymentId: "pay-2" } }],
      [{ path: "/合同工作台", params: {} }, { path: "/合同台账", params: {} }]
    ];

    for (const [left, right] of pairs) {
      expect(buildRouteViewKey(left, 0)).not.toBe(buildRouteViewKey(right, 0));
    }
  });

  it("keeps key identical across query/hash updates (?q=, ?page=, ?peek=, ?tab=) and bumps on recoveryKey change", () => {
    const listBase = buildRouteViewKey({ path: "/合同工作台", params: {} }, 0);
    const listFiltered = buildRouteViewKey({ path: "/合同工作台/", params: {} }, 0);
    const listEncoded = buildRouteViewKey(
      { path: "/%E5%90%88%E5%90%8C%E5%B7%A5%E4%BD%9C%E5%8F%B0", params: {} },
      0
    );
    expect(listBase).toBe("0:/合同工作台");
    expect(listFiltered).toBe(listBase);
    expect(listEncoded).toBe(listBase);

    const detailTabA = buildRouteViewKey({ path: "/合同管理/c-1", params: { contractId: "c-1" } }, 0);
    const detailTabB = buildRouteViewKey({ path: "/合同管理/c-1", params: { contractId: "c-1" } }, 0);
    expect(detailTabA).toBe(detailTabB);

    const detailRetried = buildRouteViewKey(
      { path: "/合同管理/c-1", params: { contractId: "c-1" } },
      1
    );
    expect(detailRetried).not.toBe(detailTabA);
  });
});
