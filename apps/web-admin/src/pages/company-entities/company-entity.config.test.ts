import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COMPANY_ENTITY_LEDGER_COLUMNS,
  DEFAULT_COMPANY_ENTITY_SORT,
  companyEntityActionLabel,
  companyEntityCapabilities,
  companyEntityDataStatusLabel,
  companyEntityFieldChanges,
  companyEntityRoleLabel,
  companyEntityWritableFields,
  createCompanyEntityRequestGate,
  createCompanyEntitySubmitGuard,
  parseCompanyEntitySortContext,
  resolveNextCompanyEntitySort,
  sortCompanyEntityRows
} from "./company-entity.config";

const pageSource = readFileSync(new URL("./CompanyEntityListPage.vue", import.meta.url), "utf8");
const formSource = readFileSync(new URL("./components/CompanyEntityFormDrawer.vue", import.meta.url), "utf8");
const historySource = readFileSync(new URL("./components/CompanyEntityHistoryDrawer.vue", import.meta.url), "utf8");
const settingsSource = readFileSync(new URL("../settings/SettingsPage.vue", import.meta.url), "utf8");

describe("company entity ledger configuration", () => {
  it("derives capabilities from company-global roles only", () => {
    expect(companyEntityCapabilities(["comprehensive_director"])).toEqual({ canRead: true, canMaintain: true });
    expect(companyEntityCapabilities(["contract_staff"])).toEqual({ canRead: true, canMaintain: false });
    expect(companyEntityCapabilities(["contract_director"])).toEqual({ canRead: true, canMaintain: false });
    expect(companyEntityCapabilities(["finance_staff"])).toEqual({ canRead: true, canMaintain: false });
    expect(companyEntityCapabilities(["finance_director"])).toEqual({ canRead: true, canMaintain: false });
    expect(companyEntityCapabilities(["chairman"])).toEqual({ canRead: true, canMaintain: true });
    expect(companyEntityCapabilities(["general_manager"])).toEqual({ canRead: true, canMaintain: false });
    expect(companyEntityCapabilities(["deputy_general_manager"])).toEqual({ canRead: true, canMaintain: false });
    expect(companyEntityCapabilities(["super_admin"])).toEqual({ canRead: false, canMaintain: false });
    expect(companyEntityCapabilities([])).toEqual({ canRead: false, canMaintain: false });
  });

  it("limits the write model to the three approved facts", () => {
    expect(companyEntityWritableFields).toEqual([
      "name",
      "unifiedSocialCreditCode",
      "registeredAddress"
    ]);
    expect(formSource).toContain("<BusinessEntryForm");
    expect(formSource).toContain("fetchCompanyEntityManagementCapability");
    expect(formSource).not.toMatch(/法定代表人|联系电话|银行账户|公章图片|营业执照附件|备注/);
  });

  it("provides Chinese action, role, status and adjacent-version change labels", () => {
    expect(companyEntityActionLabel("legacy_backfill")).toBe("历史资料建档");
    expect(companyEntityActionLabel("disable")).toBe("停用");
    expect(companyEntityRoleLabel("contract_director")).toBe("合同部主管");
    expect(companyEntityRoleLabel("deputy_general_manager")).toBe("副总经理");
    expect(companyEntityDataStatusLabel("legacy_incomplete")).toBe("资料待补全");
    expect(companyEntityFieldChanges(
      { name: "新公司", unifiedSocialCreditCode: "91350211M000100Y46", registeredAddress: null, isActive: false },
      { name: "旧公司", unifiedSocialCreditCode: "91350211M000100Y46", registeredAddress: "原地址", isActive: true }
    )).toEqual([
      { label: "公司全称", before: "旧公司", after: "新公司" },
      { label: "注册地址", before: "原地址", after: "未填写" },
      { label: "启停状态", before: "启用", after: "停用" }
    ]);
  });

  it("uses the governed responsive ledger and approved components", () => {
    expect(pageSource).toContain("jg-responsive-ledger");
    expect(pageSource).toContain("jg-table-region");
    expect(pageSource).toContain('scroll-mode="viewport"');
    expect(pageSource).not.toContain(':horizontal-scroll-affixed-bottom="true"');
    expect(pageSource).toContain("<JgLedgerTable");
    expect(pageSource).toContain('pageId: "company-entity-ledger"');
    expect(pageSource).toContain("schemaVersion: 3");
    expect(pageSource).toContain('template #createdAt="{ row }"');
    expect(pageSource).not.toContain("<t-table");
    expect(COMPANY_ENTITY_LEDGER_COLUMNS.find((col) => col.key === "operation")).toMatchObject({
      required: true,
      fixed: "right"
    });
    expect(COMPANY_ENTITY_LEDGER_COLUMNS.find((col) => col.key === "createdAt")).toMatchObject({
      label: "创建时间",
      sortable: true
    });
    expect(pageSource).toContain("<JgPageHeader");
    expect(pageSource).toContain("<JgFilterBar");
    expect(pageSource).toContain('filter-mode="server"');
    expect(pageSource).toContain("<BusinessFeedback");
    expect(pageSource).toContain("我方公司资料维护");
    expect(pageSource).not.toContain("<SensitiveActionDialog");
    expect(pageSource).toContain("<CompanyEntityFormDrawer");
    expect(pageSource).not.toMatch(/overflow-x\s*:|100vw|min-width\s*:\s*[89]\d{2}px|min-width\s*:\s*\d{4,}px/);
  });

  it("supports smooth default-desc header sorting across createdAt, updatedAt, name, and status", () => {
    const first = resolveNextCompanyEntitySort(
      parseCompanyEntitySortContext(undefined),
      DEFAULT_COMPANY_ENTITY_SORT
    );
    expect(first).toEqual({ key: "updatedAt", direction: "asc" });
    expect(resolveNextCompanyEntitySort(parseCompanyEntitySortContext(undefined), first)).toEqual(
      DEFAULT_COMPANY_ENTITY_SORT
    );

    const sample = [
      {
        id: "c1",
        name: "乙建工有限公司",
        unifiedSocialCreditCode: "91350211M000100Y46",
        registeredAddress: null,
        dataStatus: "legacy_incomplete" as const,
        isActive: false,
        currentVersionNo: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-03-01T00:00:00.000Z"
      },
      {
        id: "c2",
        name: "甲建工有限公司",
        unifiedSocialCreditCode: "91350211M000100Y47",
        registeredAddress: "厦门市",
        dataStatus: "complete" as const,
        isActive: true,
        currentVersionNo: 2,
        createdAt: "2026-02-01T00:00:00.000Z",
        updatedAt: "2026-02-15T00:00:00.000Z"
      }
    ];

    expect(sortCompanyEntityRows(sample, null).map((r) => r.id)).toEqual(["c1", "c2"]);
    expect(sortCompanyEntityRows(sample, { key: "createdAt", direction: "desc" }).map((r) => r.id)).toEqual(["c2", "c1"]);
    expect(sortCompanyEntityRows(sample, { key: "name", direction: "asc" }).map((r) => r.id)).toEqual(["c2", "c1"]);
    expect(sortCompanyEntityRows(sample, { key: "isActive", direction: "desc" }).map((r) => r.id)).toEqual(["c2", "c1"]);
  });

  it("keeps maintenance behind the server capability and preserves history", () => {
    expect(pageSource).toContain("查看历史");
    expect(pageSource).toContain('v-if="canMaintain"');
    expect(pageSource).toContain("fetchCompanyEntityManagementCapability");
    expect(pageSource).toContain("updateCompanyEntityStatus");
    expect(pageSource).not.toContain("<t-link");
    expect(historySource).toContain("item.actorName");
    expect(historySource).toContain('title="暂无历史版本"');
    expect(historySource).not.toContain("actorUserId");
    expect(`${pageSource}${historySource}`).not.toMatch(/导出|exportCompany|回滚|删除/);
  });

  it("discards stale or invalidated request tokens across query and entity changes", () => {
    const gate = createCompanyEntityRequestGate();
    const first = gate.begin("inactive:旧查询");
    const second = gate.begin("active:新查询");
    const applied: string[] = [];

    if (gate.isCurrent(second, "active:新查询")) applied.push("新结果");
    if (gate.isCurrent(first, "inactive:旧查询")) applied.push("旧结果");

    expect(applied).toEqual(["新结果"]);
    expect(gate.isCurrent(first, "inactive:旧查询")).toBe(false);
    expect(gate.isCurrent(second, "active:新查询")).toBe(true);
    expect(gate.isCurrent(second, "inactive:界面已变更")).toBe(false);

    gate.invalidate();
    expect(gate.isCurrent(second, "active:新查询")).toBe(false);
  });

  it("allows only one submit until the active write releases its guard", () => {
    const guard = createCompanyEntitySubmitGuard();

    expect(guard.tryStart()).toBe(true);
    expect(guard.tryStart()).toBe(false);
    guard.finish();
    expect(guard.tryStart()).toBe(true);
    expect(formSource).toMatch(/async function save\(\) \{\n {2}if \(saving\.value \|\| !definition\.value\) return;/);
  });

  it("removes the obsolete settings entry while preserving account and signature settings", () => {
    expect(settingsSource).toContain('title="我的账号"');
    expect(settingsSource).toContain('title="个人签名"');
    expect(settingsSource).not.toContain('title="公司主体字典"');
    expect(settingsSource).not.toMatch(/companyEntities|entityForm|submitEntity|createCompanyEntity|fetchCompanyEntities/);
  });
});
