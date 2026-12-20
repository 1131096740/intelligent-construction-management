import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildGlobalSearchItems,
  filterGlobalSearchItems,
  GLOBAL_SEARCH_DEFAULT_SORT,
  globalSearchColumns,
  resolveNextGlobalSearchSort,
  sortGlobalSearchItems,
  type GlobalSearchSources
} from "./global-search.config";

describe("global search configuration", () => {
  it("maps contract, settlement, payment, and archive ledgers into searchable items with direct archive targetPath", () => {
    const items = buildGlobalSearchItems(sampleSources());

    expect(items.map((item) => item.type)).toEqual(["合同", "结算", "付款", "资料"]);
    expect(items.map((item) => item.targetPath)).toEqual([
      "/合同管理/contract-1",
      "/结算管理/settlement-1",
      "/付款管理/payment-1",
      "/合同管理/HT-2026-001"
    ]);
  });

  it("prioritizes backend targetPath on archive items and falls back to /资料库 only when no record route exists", () => {
    const sources = sampleSources();
    sources.archives = [
      {
        ...sources.archives[0]!,
        id: "archive-expense",
        documentNo: "GD-BX-001",
        documentType: "费用报销凭证",
        businessRef: "BX-2026-001",
        targetPath: "/费用与报销/claim-9"
      },
      {
        ...sources.archives[0]!,
        id: "archive-unknown",
        documentNo: "GD-UN-001",
        documentType: "其他资料",
        businessRef: "—"
      }
    ];
    const archiveItems = buildGlobalSearchItems(sources).filter((item) => item.type === "资料");
    expect(archiveItems.map((item) => item.targetPath)).toEqual(["/费用与报销/claim-9", "/资料库"]);
  });

  it("supports smooth updatedAt DESC -> ASC -> DESC header sorting and JgLedgerTable without legacy details toggle", () => {
    expect(GLOBAL_SEARCH_DEFAULT_SORT).toEqual({ key: "updatedAt", direction: "desc" });
    expect(resolveNextGlobalSearchSort(null, { key: "updatedAt", direction: "desc" })).toEqual({
      key: "updatedAt",
      direction: "asc"
    });
    expect(resolveNextGlobalSearchSort(null, { key: "updatedAt", direction: "asc" })).toEqual({
      key: "updatedAt",
      direction: "desc"
    });

    const items = buildGlobalSearchItems(sampleSources());
    expect(sortGlobalSearchItems(items, null).map((item) => item.title)).toEqual([
      "GD-2026-001",
      "FK-2026-001",
      "JS-2026-001",
      "HT-2026-001"
    ]);
    expect(
      sortGlobalSearchItems(items, { key: "updatedAt", direction: "asc" }).map((item) => item.title)
    ).toEqual(["HT-2026-001", "JS-2026-001", "FK-2026-001", "GD-2026-001"]);

    const pageSource = readFileSync(new URL("./GlobalSearchPage.vue", import.meta.url), "utf8");
    expect(pageSource).toContain("<JgLedgerTable");
    expect(pageSource).toContain('pageId: "global-search-ledger"');
    expect(pageSource).toContain("schemaVersion: 2");
    expect(pageSource).not.toContain("<details");
    expect(pageSource).not.toContain("column-strip");
  });

  it("filters by multiple keywords across business code, project, status, and related text", () => {
    const items = buildGlobalSearchItems(sampleSources());

    expect(filterGlobalSearchItems(items, "付款 项目A 待付").map((item) => item.title)).toEqual([
      "FK-2026-001"
    ]);
    expect(filterGlobalSearchItems(items, "HT-2026 项目A").map((item) => item.title)).toEqual([
      "HT-2026-001",
      "JS-2026-001",
      "GD-2026-001"
    ]);
  });

  it("defines concise columns for a dense enterprise search result table", () => {
    expect(globalSearchColumns.map((column) => column.title)).toEqual([
      "类型",
      "业务编号/文件",
      "说明",
      "项目",
      "当前状态",
      "更新时间",
      "操作"
    ]);
  });

  it("never leaks literal undefined when amounts are missing and gates archives by ARCHIVE_READ_ROLE_KEYS", () => {
    const sources = sampleSources();
    sources.contracts[0] = {
      ...sources.contracts[0]!,
      amount: undefined as unknown as string
    };
    sources.settlements[0] = {
      ...sources.settlements[0]!,
      amount: undefined as unknown as string
    };
    sources.payments[0] = {
      ...sources.payments[0]!,
      requestedAmount: undefined as unknown as string
    };
    const items = buildGlobalSearchItems(sources);
    for (const item of items) {
      expect(item.subtitle).not.toContain("undefined");
      expect(item.keywords).not.toContain("undefined");
    }

    const pageSource = readFileSync(new URL("./GlobalSearchPage.vue", import.meta.url), "utf8");
    expect(pageSource).toContain("ARCHIVE_READ_ROLE_KEYS");
    expect(pageSource).toContain('v-if="canReadArchives"');
    expect(pageSource).toContain('if (needed.includes("资料") && canReadArchives.value)');
  });
});

function sampleSources(): GlobalSearchSources {
  return {
    contracts: [
      {
        id: "contract-1",
        contractNo: "HT-2026-001",
        name: "钢筋采购合同",
        project: "项目A",
        counterparty: "供应商A",
        amount: "100,000.00",
        version: "v1",
        currentNode: "已生效",
        nodeTone: "success",
        ownerDepartment: "合同部",
        pendingOwner: "合同主管",
        stalledFor: "0天",
        returnReason: "-",
        nextAction: "发起结算",
        updatedAt: "2026-07-08 10:00"
      }
    ],
    settlements: [
      {
        id: "settlement-1",
        settlementNo: "JS-2026-001",
        contractNo: "HT-2026-001",
        project: "项目A",
        period: "2026-06",
        amount: "80,000.00",
        paymentTermsVersion: "v1",
        currentNode: "已生效",
        nodeTone: "success",
        ownerDepartment: "预算部",
        pendingOwner: "预算主管",
        stalledFor: "0天",
        returnReason: "-",
        nextAction: "发起付款",
        updatedAt: "2026-07-08 11:00"
      }
    ],
    payments: [
      {
        id: "payment-1",
        paymentNo: "FK-2026-001",
        contractNo: "HT-2026-001 · 材料采购合同",
        settlementNo: "JS-2026-001",
        project: "项目A",
        requestedAmount: "50,000.00",
        approvalStatus: "已批待付",
        approvalTone: "warning",
        paymentStatus: "未付款",
        paymentTone: "warning",
        currentNode: "出纳实付",
        ownerDepartment: "财务部",
        pendingOwner: "出纳",
        stalledFor: "1天",
        returnReason: "-",
        nextAction: "登记实付",
        updatedAt: "2026-07-08 12:00"
      }
    ],
    archives: [
      {
        id: "archive-1",
        documentNo: "GD-2026-001",
        fileId: "file-1",
        documentType: "合同归档件",
        businessRef: "HT-2026-001",
        project: "项目A",
        fileSource: "合同扫描件.pdf",
        fileSizeBytes: 1024,
        canDownload: true,
        disabledReason: null,
        archiveStatus: "已确认",
        statusTone: "success",
        uploadDepartment: "合同部",
        confirmedBy: "合同主管",
        lastAction: "2026-07-08 13:00"
      }
    ]
  };
}
