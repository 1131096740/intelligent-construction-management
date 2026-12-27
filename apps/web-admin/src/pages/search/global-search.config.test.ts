import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildGlobalSearchItems,
  filterGlobalSearchItems,
  GLOBAL_SEARCH_DEFAULT_SORT,
  globalSearchColumns,
  resolveAllowedGlobalSearchSections,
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

  it("includes expense claims, spot procurements, and general procurements, gates by role without 403 fanout, supports pinyin initials & full pinyin, syncs tab counts, and deduplicates match count", () => {
    expect(resolveAllowedGlobalSearchSections(["employee"], ["employee"])).toEqual([
      "费用报销",
      "零星采购",
      "综合采购"
    ]);
    expect(resolveAllowedGlobalSearchSections(["super_admin"], ["super_admin"])).toEqual([]);
    expect(resolveAllowedGlobalSearchSections(["chairman"], ["chairman"])).toEqual([
      "合同",
      "结算",
      "付款",
      "费用报销",
      "零星采购",
      "综合采购",
      "资料"
    ]);

    const sources: GlobalSearchSources = {
      ...sampleSources(),
      expenseClaims: [
        {
          id: "ec-1",
          code: "BX-2026-001",
          claimType: "reimbursement",
          claimTypeLabel: "费用报销",
          categoryLabel: "差旅费",
          status: "approval_pending",
          statusLabel: "审批中",
          projectId: "p-1",
          projectName: "昆明项目A",
          companyName: "甲公司",
          applicantName: "张三",
          handledByName: "张三",
          reason: "昆明出差交通住宿报销",
          payeeName: "张三",
          requestedAmountCents: "120000",
          requestedAmountYuan: "1,200.00",
          loanOffsetAmountCents: "0",
          companyPayableAmountCents: "120000",
          fundedAmountCents: "0",
          updatedAt: "2026-07-08 14:00"
        }
      ],
      spotProcurements: [
        {
          id: "sp-1",
          code: "LXCG-2026-001",
          project: { id: "p-1", code: "XM-A", name: "昆明项目A" },
          supplierPartyId: null,
          supplierName: "五金机电行",
          reason: "现场水电零星配件采购",
          applicant: { id: "u-1", name: "李四" },
          handler: { id: "u-1", name: "李四" },
          approvedAmountCents: "0",
          currentTotalAmountCents: "0",
          actualCostCents: null,
          actualCost: { available: false, status: "not_available", label: "—" },
          invoiceComposition: { mode: "none", summary: "" } as never,
          payment: { available: false, status: "not_available", label: "—" } as never,
          receipt: { available: false, status: "not_available", label: "—" },
          invoiceCoverage: { available: false, status: "not_available", label: "—" },
          status: "approved_in_progress",
          statusLabel: "审批通过办理中",
          approval: { status: "approved", statusLabel: "已通过", currentNodeName: "已通过", currentRoleKeys: [] },
          receiptWorkbench: { materialSummary: "PVC管材与阀门" } as never,
          createdAt: "2026-07-08 15:00",
          updatedAt: "2026-07-08 15:00",
          estimatedTotalAmount: "800.00"
        }
      ],
      generalProcurements: [
        {
          id: "gp-1",
          code: "ZHCG-2026-001",
          projectName: "公司总部",
          applicantName: "王五",
          categoryLabel: "办公用品",
          reason: "采购打印纸与墨盒",
          requestedAmountCents: "50000",
          estimatedAmount: "500.00",
          status: "approval_pending",
          statusLabel: "审批中",
          updatedAt: "2026-07-08 16:00"
        }
      ]
    };

    const items = buildGlobalSearchItems(sources);
    expect(items.find((item) => item.id === "expense:ec-1")?.targetPath).toBe("/费用与报销/ec-1");
    expect(items.find((item) => item.id === "spot:sp-1")?.targetPath).toBe("/零星采购/sp-1");
    expect(items.find((item) => item.id === "general:gp-1")?.targetPath).toBe("/综合采购申请/gp-1");

    // 拼音首字母检索
    expect(filterGlobalSearchItems(items, "ht").some((item) => item.type === "合同")).toBe(true);
    expect(filterGlobalSearchItems(items, "js").some((item) => item.type === "结算")).toBe(true);
    expect(filterGlobalSearchItems(items, "fk").some((item) => item.type === "付款")).toBe(true);
    expect(filterGlobalSearchItems(items, "bx").some((item) => item.type === "费用报销")).toBe(true);
    expect(filterGlobalSearchItems(items, "cg").some((item) => item.type === "零星采购")).toBe(true);
    expect(filterGlobalSearchItems(items, "cg").some((item) => item.type === "综合采购")).toBe(true);

    // 全拼检索
    expect(filterGlobalSearchItems(items, "baoxiao chailv").map((item) => item.id)).toEqual(["expense:ec-1"]);
    expect(filterGlobalSearchItems(items, "hetong gangjin").map((item) => item.id)).toEqual(["contract:contract-1"]);
    expect(filterGlobalSearchItems(items, "lingxingcaigou").map((item) => item.id)).toEqual(["spot:sp-1"]);
    expect(filterGlobalSearchItems(items, "zonghecaigou").map((item) => item.id)).toEqual(["general:gp-1"]);

    const pageSource = readFileSync(new URL("./GlobalSearchPage.vue", import.meta.url), "utf8");
    // 标签页数字徽标随关键词同步（使用 queryMatchedItems 而非 allItems）
    expect(pageSource).toContain("`全部 ${queryMatchedItems.length}`");
    expect(pageSource).toContain("return queryMatchedItems.value.filter((item) => item.type === type).length;");
    // 仅保留 1 处当前匹配计数
    expect(pageSource.match(/当前匹配/g)?.length).toBe(1);
    expect(pageSource).not.toContain("search-table-count");
  });

  it("populates structured 5-element fields (project, parties, summary, amount, statusTone) and renders JgMobileRecordCard/JgAmount/JgPartyPair/JgStatusTag in GlobalSearchPage", () => {
    const sources: GlobalSearchSources = {
      ...sampleSources(),
      contracts: [
        {
          ...sampleSources().contracts[0]!,
          signingParty: "贵州建工总公司"
        }
      ],
      expenseClaims: [
        {
          id: "ec-5",
          code: "BX-2026-005",
          claimType: "reimbursement",
          claimTypeLabel: "费用报销",
          categoryLabel: "机械租赁费",
          status: "approval_pending",
          statusLabel: "待财务主管审批",
          projectId: "p-1",
          projectName: "昆明项目A",
          companyName: "贵州建工总公司",
          applicantName: "张三",
          handledByName: "张三",
          reason: "塔吊临时维修报销",
          payeeName: "宏达机电部",
          requestedAmountCents: "365000",
          requestedAmountYuan: "3,650.00",
          loanOffsetAmountCents: "0",
          companyPayableAmountCents: "365000",
          fundedAmountCents: "0",
          updatedAt: "2026-07-08 14:00"
        }
      ]
    };
    const items = buildGlobalSearchItems(sources);
    const contractItem = items.find((item) => item.id === "contract:contract-1");
    expect(contractItem).toMatchObject({
      project: "项目A",
      payerName: "贵州建工总公司",
      payeeName: "供应商A",
      payerLabel: "甲方",
      payeeLabel: "乙方",
      amountValue: "100,000.00",
      status: "已生效",
      statusTone: "success"
    });
    expect(contractItem?.summary).toContain("钢筋采购合同");

    // 资料类不把上传部门误标成交易相对方，而是放入 summary
    const archiveItem = items.find((item) => item.id === "archive:archive-1");
    expect(archiveItem?.payerName).toBeUndefined();
    expect(archiveItem?.payeeName).toBeUndefined();
    expect(archiveItem?.summary).toContain("上传部门：合同部");

    // 结算与付款映射可用的 signingParty / counterparty 字段
    const extendedSources: GlobalSearchSources = {
      ...sources,
      settlements: [
        {
          ...sources.settlements[0]!,
          counterparty: "钢材供应商乙",
          ...({ signingParty: "贵州建工一公司" } as Record<string, unknown>)
        }
      ],
      payments: [
        {
          ...sources.payments[0]!,
          ...({ signingParty: "贵州建工一公司", counterparty: "钢材供应商乙" } as Record<string, unknown>)
        }
      ]
    };
    const extendedItems = buildGlobalSearchItems(extendedSources);
    expect(extendedItems.find((item) => item.id === "settlement:settlement-1")).toMatchObject({
      payerName: "贵州建工一公司",
      payeeName: "钢材供应商乙",
      payerLabel: "甲方",
      payeeLabel: "乙方"
    });
    expect(extendedItems.find((item) => item.id === "payment:payment-1")).toMatchObject({
      payerName: "贵州建工一公司",
      payeeName: "钢材供应商乙",
      payerLabel: "付款方",
      payeeLabel: "收款方"
    });

    const expenseItem = items.find((item) => item.id === "expense:ec-5");
    expect(expenseItem).toMatchObject({
      project: "昆明项目A",
      payerName: "贵州建工总公司",
      payeeName: "宏达机电部",
      amountValue: "3,650.00",
      status: "待财务主管审批",
      statusTone: "warning"
    });
    expect(expenseItem?.summary).toContain("塔吊临时维修报销");

    const pageSource = readFileSync(new URL("./GlobalSearchPage.vue", import.meta.url), "utf8");
    expect(pageSource).toContain("<JgMobileRecordCard");
    expect(pageSource).toContain("<JgPartyPair");
    expect(pageSource).toContain("<JgAmount");
    expect(pageSource).toContain("<JgStatusTag");
    expect(pageSource).not.toContain("<t-tag");

    const spotItems = buildGlobalSearchItems({
      ...sampleSources(),
      spotProcurements: [
        {
          id: "sp-1",
          code: "LXCG-202612-001",
          supplierName: "昆明宏达五金建材经营部",
          reason: "工地零星五金采购",
          estimatedTotalAmount: "1200.00",
          status: "approval_pending",
          statusLabel: "审批中",
          updatedAt: "2026-12-27 10:00",
          project: { id: "p-1", code: "XM-01", name: "昆明项目A" }
        } as never
      ]
    });
    expect(spotItems.find((item) => item.id === "spot:sp-1")).toMatchObject({
      payeeName: "昆明宏达五金建材经营部",
      payeeLabel: "供应商",
      allowSingleSide: true
    });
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
