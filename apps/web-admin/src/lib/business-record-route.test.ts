import { describe, expect, it } from "vitest";
import {
  normalizeSafeInternalRoutePath,
  resolveArchiveBusinessRecordRoute,
  resolveAuditBusinessRoute,
  resolveBusinessRecordRoute,
  stringifyRouteLocation
} from "./business-record-route";

describe("resolveBusinessRecordRoute", () => {
  it("resolves all standalone business detail routes with safe URL encoding", () => {
    expect(resolveBusinessRecordRoute("contract", "HT-2026/001")).toBe(
      "/合同管理/HT-2026%2F001"
    );
    expect(
      resolveBusinessRecordRoute("contract", "c-1", {
        versionId: "v-2",
        signedChange: true
      })
    ).toEqual({
      path: "/合同管理/c-1",
      query: { versionId: "v-2", signedChange: "1" }
    });
    expect(
      resolveBusinessRecordRoute("contract", "c-1", {
        workbench: true,
        versionId: "v-1"
      })
    ).toEqual({
      path: "/合同工作台/c-1",
      query: { versionId: "v-1" }
    });
    expect(resolveBusinessRecordRoute("contract_workbench", "c-2")).toBe(
      "/合同工作台/c-2"
    );
    expect(resolveBusinessRecordRoute("external_contract", "ext-1")).toBe(
      "/合同工作台/表外对上/ext-1"
    );
    expect(
      resolveBusinessRecordRoute("contract_takeover", "tk-1", {
        projectId: "proj-1"
      })
    ).toEqual({
      path: "/历史合同接管",
      query: { takeoverId: "tk-1", projectId: "proj-1" }
    });
    expect(resolveBusinessRecordRoute("settlement", "JS-2026-009")).toBe(
      "/结算管理/JS-2026-009"
    );
    expect(
      resolveBusinessRecordRoute("settlement_draft", "draft-1", {
        projectId: "proj-1"
      })
    ).toEqual({
      path: "/结算工作台/新建",
      query: { draftId: "draft-1", project: "proj-1" }
    });
    expect(
      resolveBusinessRecordRoute("payment", "FK-2026-008", {
        openPayment: true
      })
    ).toEqual({
      path: "/付款管理/FK-2026-008",
      query: { openPayment: "1" }
    });
    expect(resolveBusinessRecordRoute("expense_claim", "claim-1")).toBe(
      "/费用与报销/claim-1"
    );
    expect(resolveBusinessRecordRoute("offline_paid_backfill", "bf-1")).toBe(
      "/线下已付补录/bf-1"
    );
    expect(resolveBusinessRecordRoute("spot_procurement", "sp-1")).toBe(
      "/零星采购/sp-1"
    );
    expect(
      resolveBusinessRecordRoute("spot_procurement_payment", "spp-1", {
        openPayment: true
      })
    ).toEqual({
      path: "/零星材料付款/spp-1",
      query: { tab: "current", openPayment: "1" }
    });
    expect(resolveBusinessRecordRoute("general_procurement", "gp-1")).toBe(
      "/综合采购申请/gp-1"
    );
    expect(
      resolveBusinessRecordRoute("temporary_contract_advance", "tca-1")
    ).toBe("/待补合同暂付款/tca-1");
    expect(
      resolveBusinessRecordRoute("project_expense", "pe-1", {
        projectId: "proj-9"
      })
    ).toBe("/项目支出/proj-9/pe-1");
    expect(resolveBusinessRecordRoute("project_expense", "pe-1")).toBeNull();
    expect(resolveBusinessRecordRoute("fund_account_balance", "reg-1")).toBe(
      "/资金余额复核/reg-1"
    );
    expect(resolveBusinessRecordRoute("fund_principal_return", "pr-1")).toBe(
      "/垫资本金归还/pr-1"
    );
    expect(resolveBusinessRecordRoute("business_party", "party-1")).toBe(
      "/合作单位档案/party-1"
    );
    expect(resolveBusinessRecordRoute("project", "proj-1")).toEqual({
      path: "/项目经营",
      query: { projectId: "proj-1" }
    });
  });

  it("resolves all 6 recordId drawer/fullscreen deep-link workbench routes", () => {
    expect(
      resolveBusinessRecordRoute("clearing", "case-1", { projectId: "p-1" })
    ).toEqual({
      path: "/清分工作台",
      query: { recordId: "case-1", projectId: "p-1" }
    });
    expect(
      resolveBusinessRecordRoute("company_transfer", "tr-1", {
        projectId: "p-1"
      })
    ).toEqual({
      path: "/公司互转台账",
      query: { recordId: "tr-1", projectId: "p-1" }
    });
    expect(
      resolveBusinessRecordRoute("project_fund_dispute", "disp-1", {
        projectId: "p-1"
      })
    ).toEqual({
      path: "/一般争议资金",
      query: { recordId: "disp-1", projectId: "p-1" }
    });
    expect(
      resolveBusinessRecordRoute("necessary_expense_reserve", "res-1", {
        projectId: "p-1"
      })
    ).toEqual({
      path: "/必要费用准备",
      query: { recordId: "res-1", projectId: "p-1" }
    });
    expect(
      resolveBusinessRecordRoute("history_expense", "batch-1", {
        projectId: "p-1",
        companyEntityId: "co-1"
      })
    ).toEqual({
      path: "/历史费用核实入账",
      query: { recordId: "batch-1", projectId: "p-1", companyEntityId: "co-1" }
    });
    expect(
      resolveBusinessRecordRoute("fund_execution", "case-ref-1", {
        projectId: "p-1"
      })
    ).toEqual({
      path: "/资金执行案件",
      query: { recordId: "case-ref-1", projectId: "p-1" }
    });
  });

  it("supports Chinese business type labels and gracefully returns null on invalid IDs or unknown types", () => {
    expect(resolveBusinessRecordRoute("合同", "HT-001")).toBe("/合同管理/HT-001");
    expect(resolveBusinessRecordRoute("结算", "JS-001")).toBe("/结算管理/JS-001");
    expect(resolveBusinessRecordRoute("付款", "FK-001")).toBe("/付款管理/FK-001");
    expect(resolveBusinessRecordRoute("清分事项", "cl-1")).toEqual({
      path: "/清分工作台",
      query: { recordId: "cl-1" }
    });
    expect(resolveBusinessRecordRoute("contract", "")).toBeNull();
    expect(resolveBusinessRecordRoute("contract", "—")).toBeNull();
    expect(resolveBusinessRecordRoute("contract", "相关业务")).toBeNull();
    expect(resolveBusinessRecordRoute("unknown_type", "id-1")).toBeNull();
  });

  it("resolves archive rows and audit rows without fabricating 403/404 code-as-ID detail URLs", () => {
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "合同归档",
        contractId: "c-100",
        businessRef: "HT-100"
      })
    ).toBe("/合同管理/c-100");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "结算归档",
        businessRef: "JS-2026-018 / 第3期"
      })
    ).toBe("/结算管理/JS-2026-018");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "付款凭证",
        businessRef: "FK-2026-006"
      })
    ).toBe("/付款管理/FK-2026-006");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "付款PDF留档",
        businessRef: "FK-2026-007"
      })
    ).toBe("/付款管理/FK-2026-007");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "付款凭证 PDF",
        businessRef: "FK-2026-008"
      })
    ).toBe("/付款管理/FK-2026-008");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "PDF留档",
        businessRef: "DOC-001"
      })
    ).toBeNull();
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "PDF留档",
        contractId: "c-200",
        businessRef: "DOC-002"
      })
    ).toBe("/合同管理/c-200");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "零星材料付款凭证",
        businessRef: "LXFK-001"
      })
    ).toEqual({ path: "/零星采购工作台", query: { tab: "payments" } });
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "零星采购申请",
        businessRef: "LXCG-001"
      })
    ).toBe("/零星采购工作台");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "综合采购申请",
        businessRef: "CG-001"
      })
    ).toBe("/综合采购申请");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "费用报销凭证",
        businessRef: "BX-001"
      })
    ).toBe("/费用与报销工作台");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "报销PDF留档",
        businessRef: "ZC-2026-001"
      })
    ).toBe("/项目经营");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "零星采购PDF留档",
        businessRef: "ZC-2026-002"
      })
    ).toBe("/项目经营");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "项目支出PDF留档",
        businessRef: "ZC-2026-003"
      })
    ).toBe("/项目经营");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "报销凭证 PDF",
        businessRef: "ZC-2026-004"
      })
    ).toBe("/项目经营");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "零星采购凭证 PDF",
        businessRef: "ZC-2026-005"
      })
    ).toBe("/项目经营");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "项目支出凭证 PDF",
        businessRef: "ZC-2026-006"
      })
    ).toBe("/项目经营");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "未知归档",
        businessRef: "—"
      })
    ).toBeNull();

    expect(
      resolveAuditBusinessRoute({
        action: "审批通过",
        businessType: "合同",
        businessTarget: "HT-2026-001"
      })
    ).toBe("/合同管理/HT-2026-001");
    expect(
      resolveAuditBusinessRoute({
        action: "审批通过",
        businessType: "付款",
        businessTarget: "相关业务"
      })
    ).toBe("/付款工作台");
    expect(
      resolveAuditBusinessRoute({
        action: "删除费用草稿",
        businessType: "费用申请",
        businessTarget: "BX-2026-001"
      })
    ).toBeNull();
    expect(
      resolveAuditBusinessRoute({
        action: "删除合同草稿",
        businessType: "合同",
        businessTarget: "HT-2026-009"
      })
    ).toBeNull();
    expect(
      resolveAuditBusinessRoute({
        action: "审批通过",
        businessType: "费用申请",
        businessTarget: "BX-2026-002"
      })
    ).toBe("/费用与报销工作台");
    expect(
      resolveAuditBusinessRoute({
        businessType: "人员账号",
        businessTarget: "相关业务"
      })
    ).toBeNull();
    expect(
      resolveAuditBusinessRoute({
        businessType: "合同",
        businessTarget: "—"
      })
    ).toBeNull();
    expect(
      resolveAuditBusinessRoute({
        businessType: "税务修订",
        businessTarget: "SW-001"
      })
    ).toBe("/合同工作台");
    expect(
      resolveAuditBusinessRoute({
        businessType: "税务事实修订",
        businessTarget: "SW-001"
      })
    ).toBe("/合同工作台");
    expect(
      resolveAuditBusinessRoute({
        businessType: "contract_tax_fact_revision",
        businessTarget: "SW-001"
      })
    ).toBe("/合同工作台");
    expect(
      resolveAuditBusinessRoute({
        businessType: "项目经营汇总",
        businessTarget: "相关业务"
      })
    ).toBe("/项目经营");
    expect(
      resolveAuditBusinessRoute({
        businessType: "经营投影",
        businessTarget: "相关业务"
      })
    ).toBe("/项目经营");
    expect(
      resolveAuditBusinessRoute({
        businessType: "operating_projection",
        businessTarget: "相关业务"
      })
    ).toBe("/项目经营");
  });

  it("validates safe internal route paths and prioritizes backend targetPath for archive and audit rows while preserving desensitized/deleted guards", () => {
    expect(normalizeSafeInternalRoutePath("/垫资本金归还/pr-1")).toBe("/垫资本金归还/pr-1");
    expect(normalizeSafeInternalRoutePath("  /费用与报销/claim-1?tab=audit  ")).toBe(
      "/费用与报销/claim-1?tab=audit"
    );
    expect(normalizeSafeInternalRoutePath("//evil.example/path")).toBeNull();
    expect(normalizeSafeInternalRoutePath("https://evil.example/path")).toBeNull();
    expect(normalizeSafeInternalRoutePath("javascript:alert(1)")).toBeNull();
    expect(normalizeSafeInternalRoutePath("/\\evil")).toBeNull();
    expect(normalizeSafeInternalRoutePath("")).toBeNull();
    expect(normalizeSafeInternalRoutePath(null)).toBeNull();

    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "零星采购申请",
        businessRef: "LXCG-001",
        targetPath: "/零星采购/sp-100"
      })
    ).toBe("/零星采购/sp-100");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "综合采购申请",
        businessRef: "CG-001",
        targetPath: "/综合采购申请/gp-100"
      })
    ).toBe("/综合采购申请/gp-100");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "费用报销凭证",
        businessRef: "BX-001",
        targetPath: "/费用与报销/claim-100"
      })
    ).toBe("/费用与报销/claim-100");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "项目支出PDF留档",
        businessRef: "ZC-001",
        targetPath: "/项目支出/proj-1/exp-1"
      })
    ).toBe("/项目支出/proj-1/exp-1");
    expect(
      resolveArchiveBusinessRecordRoute({
        documentType: "费用报销凭证",
        businessRef: "BX-001",
        targetPath: "//evil.example/phish"
      })
    ).toBe("/费用与报销工作台");

    expect(
      resolveAuditBusinessRoute({
        action: "审批通过",
        businessType: "费用申请",
        businessTarget: "BX-2026-002",
        targetPath: "/费用与报销/claim-200"
      })
    ).toBe("/费用与报销/claim-200");
    expect(
      resolveAuditBusinessRoute({
        action: "审批通过",
        businessType: "资金执行",
        businessTarget: "ZX-2026-009",
        targetPath: "/资金执行案件?recordId=case-9"
      })
    ).toBe("/资金执行案件?recordId=case-9");
    expect(
      resolveAuditBusinessRoute({
        action: "审批通过",
        businessType: "费用申请",
        businessTarget: "相关业务",
        targetPath: "/费用与报销/claim-secret"
      })
    ).toBe("/费用与报销工作台");
    expect(
      resolveAuditBusinessRoute({
        action: "删除费用草稿",
        businessType: "费用申请",
        businessTarget: "BX-2026-003",
        targetPath: "/费用与报销/claim-deleted"
      })
    ).toBeNull();
    expect(
      resolveAuditBusinessRoute({
        action: "审批通过",
        businessType: "费用申请",
        businessTarget: "BX-2026-002",
        targetPath: "https://evil.example/claim-200"
      })
    ).toBe("/费用与报销工作台");
  });

  it("stringifies route locations consistently", () => {
    expect(
      stringifyRouteLocation({
        path: "/清分工作台",
        query: { recordId: "c-1", projectId: "p-2" },
        hash: "#top"
      })
    ).toBe("/清分工作台?recordId=c-1&projectId=p-2#top");
  });
});
