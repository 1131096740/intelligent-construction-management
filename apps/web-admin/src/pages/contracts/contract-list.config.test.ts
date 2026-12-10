import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  contractFilterFields,
  contractLedgerColumns,
  contractLedgerFilterOptions,
  historicalTakeoverRouteForContractLedgerRow,
  historicalTakeoverOperationLabel,
  historicalTakeoverReturnTargetFromError,
  isHistoricalTakeoverLedgerRow,
  contractWorkbenchRouteContractId,
  contractPaginationBlockReason,
  contractSummaryItems,
  emptyContractLedgerFilters,
  filterContractLedgerRows,
  type ContractLedgerRow
} from "./contract-list.config";

describe("contract ledger page configuration", () => {
  it("uses the shared enterprise ledger structure without native controls", () => {
    const source = readFileSync(new URL("./ContractListPage.vue", import.meta.url), "utf8");
    expect(source).toContain("<BusinessPageHeader");
    expect(source).toContain("<BusinessStatusSummary");
    expect(source).toContain("<JgFilterBar");
    expect(source).toContain("<BusinessFeedback");
    expect(source).toContain("<EmptyBusinessState");
    expect(source).not.toContain("<input");
    expect(source).toContain(":title=\"formalLedgerOnly ? '合同台账' : '合同工作台'\"");
    expect(source).toContain('openRouteInNewTab(router, "/合同工作台/新建")');
    expect(source).toContain("新建合同（送审）");
    expect(source).toContain("已签合同补录");
    expect(source).toContain("历史合同接管");
    expect(source).toContain("/合同工作台/已签补录");
    expect(source).not.toContain('path: "/项目经营"');
    expect(source).toContain("<ContractWorkbenchClassificationHub");
  });

  it("uses the approved compact enterprise filter fields", () => {
    expect(contractFilterFields.map((field) => field.label)).toEqual([
      "项目",
      "合同状态",
      "归档状态",
      "关键词"
    ]);
  });

  it("keeps the compact summary strip focused on contract states", () => {
    expect(contractSummaryItems.map((item) => item.label)).toEqual([
      "正式台账",
      "我的草稿",
      "退回待修改",
      "已结束"
    ]);
  });

  it("keeps ended contract history readable without exposing the abandoned-draft copy mutation", () => {
    const source = readFileSync(new URL("./ContractListPage.vue", import.meta.url), "utf8");
    expect(source).toContain("activeTab === 'ended'");
    expect(source).toContain("fetchContractLifecycleLedger(");
    expect(source).toContain("activeTab.value === \"ended\" ? row.contractVersionId : undefined");
    expect(source).not.toContain("row.copyAvailable");
    expect(source).not.toContain("copyEndedContract");
    expect(source).not.toContain("copyAbandonedContractDraft");
    expect(source).not.toContain("复制为新草稿");
  });

  it("does not describe editable withdrawals as ended history", () => {
    const source = readFileSync(new URL("./ContractListPage.vue", import.meta.url), "utf8");
    expect(source).toContain(
      "展示已放弃或最终驳回的合同申请记录；仅保留查看详情能力。"
    );
    expect(source).not.toContain("已结束、已作废或已撤回");
  });

  it("defaults an unqualified workbench visit to the formal lifecycle ledger", () => {
    const source = readFileSync(new URL("./ContractListPage.vue", import.meta.url), "utf8");
    expect(source).toMatch(
      /const requested = typeof value === "string"[\s\S]+?\s: "formal_ledger";/s
    );
    expect(source).toContain('pending_action: "returned_for_revision"');
    expect(source).toContain('all: "formal_ledger"');
  });

  it("reads server-advertised draft lifecycle actions before showing the confirmation", () => {
    const source = readFileSync(new URL("./workbench/SimpleContractDraftActions.vue", import.meta.url), "utf8");
    expect(source).toContain("fetchContractDraftWorkbench(props.versionId)");
    expect(source).toContain('item.enabled && (item.key === "delete_pristine_draft" || item.key === "abandon_application")');
    expect(source).toContain('<SensitiveActionDialog');
  });

  it("routes pristine-draft deletion through the exact workbench instead of mutating from the ledger", () => {
    const source = readFileSync(new URL("./ContractListPage.vue", import.meta.url), "utf8");
    expect(source).toContain(
      'canDeleteDraftFromLedger(row) ? "进入工作台删除草稿" : "进入工作台"'
    );
    expect(source).toContain("openLifecycleRow(row)");
    expect(source).toContain(
      "path: `/合同工作台/${encodeURIComponent(contractWorkbenchRouteContractId(row))}`"
    );
    expect(source).toContain(
      "query: row.contractVersionId ? { versionId: row.contractVersionId } : undefined"
    );
    expect(source).toContain('activeTab.value === "my_drafts"');
    expect(source).toContain('row.lifecycleKind === "pristine_draft"');
    expect(source).toContain('row.workbenchEditable === true');
    expect(source).not.toContain("abandonContractDraft");
    expect(source).not.toContain("confirmDraftDeletion");
    expect(source).not.toContain("<SensitiveActionDialog");
  });

  it("does not publish the dedicated takeover entry to a ledger-only role", () => {
    const source = readFileSync(new URL("./ContractListPage.vue", import.meta.url), "utf8");
    expect(source).toContain(
      "canReadTakeovers.value && row.takeoverReadable !== false"
    );
    expect(source).toContain(
      "row.takeoverReadable === false"
    );
    expect(source).toContain("openDetail(row.id)");
  });

  it("exposes payment initiation from formal ledger rows only when server marks canCreatePayment", () => {
    const source = readFileSync(new URL("./ContractListPage.vue", import.meta.url), "utf8");
    expect(source).toContain("canInitiatePayment(row)");
    expect(source).toContain('activeTab.value === "formal_ledger"');
    expect(source).toContain("row.canCreatePayment === true");
    expect(source).toContain("paymentWorkbenchRouteLocation(row)");
    expect(source).toContain('path: "/付款工作台"');
    expect(source).toContain("发起付款");
  });

  it("routes a coded draft by its internal contract id", () => {
    expect(
      contractWorkbenchRouteContractId(
        contractRow({
          id: "HT-2026-001",
          contractId: "contract-internal-1"
        })
      )
    ).toBe("contract-internal-1");
  });

  it("routes historical takeover rows back to their dedicated project record", () => {
    const row = contractRow({
      id: "HT-TAKEOVER-1",
      contractId: "contract-takeover-1",
      projectId: "project-2",
      source: "historical_takeover",
      changeType: "historical_takeover",
      takeoverId: "takeover-1",
      takeoverStatus: "draft"
    });

    expect(historicalTakeoverRouteForContractLedgerRow(row)).toEqual({
      path: "/历史合同接管",
      query: { projectId: "project-2", takeoverId: "takeover-1" }
    });
    expect(historicalTakeoverOperationLabel(row)).toBe("继续接管");
    expect(historicalTakeoverRouteForContractLedgerRow(contractRow())).toBeNull();
    expect(historicalTakeoverRouteForContractLedgerRow(contractRow({
      source: "historical_takeover",
      changeType: "historical_takeover",
      projectId: "project-2",
      takeoverId: null
    }))).toBeNull();
  });

  it("builds a takeover return target only from non-empty string coordinates", () => {
    expect(historicalTakeoverReturnTargetFromError({
      projectId: " project-2 ",
      takeoverId: " takeover-1 "
    })).toEqual({ projectId: "project-2", takeoverId: "takeover-1" });
    expect(historicalTakeoverReturnTargetFromError({
      projectId: null,
      takeoverId: null
    })).toBeNull();
    expect(historicalTakeoverReturnTargetFromError({
      projectId: "null",
      takeoverId: undefined
    })).toBeNull();
  });

  it("prefers the stable historical-flow flag and fails closed on relation drift", () => {
    expect(isHistoricalTakeoverLedgerRow(contractRow({
      historicalTakeoverFlow: true,
      source: "system",
      changeType: "original"
    }))).toBe(true);
    expect(isHistoricalTakeoverLedgerRow(contractRow({
      historicalTakeoverFlow: false,
      source: "historical_takeover",
      changeType: "historical_takeover"
    }))).toBe(false);
    expect(isHistoricalTakeoverLedgerRow(contractRow({
      source: "historical_takeover",
      changeType: "historical_takeover"
    }))).toBe(true);

    const mismatch = contractRow({
      historicalTakeoverFlow: true,
      takeoverRelationMismatch: true,
      projectId: "project-2",
      source: "system",
      changeType: "original",
      takeoverId: "takeover-1",
      takeoverStatus: "draft"
    });
    expect(historicalTakeoverRouteForContractLedgerRow(mismatch)).toBeNull();
    expect(historicalTakeoverOperationLabel(mismatch)).toBe("检查关联");
  });

  it("keeps confirmed historical takeovers on the dedicated read path", () => {
    expect(historicalTakeoverOperationLabel(contractRow({
      source: "historical_takeover",
      changeType: "historical_takeover",
      takeoverStatus: "confirmed"
    }))).toBe("查看接管");
  });

  it("keeps abandoned takeovers out of the active takeover workspace", () => {
    const row = contractRow({
      source: "historical_takeover",
      changeType: "historical_takeover",
      takeoverStatus: "abandoned",
      projectId: "project-2",
      takeoverId: "takeover-abandoned"
    });

    expect(historicalTakeoverOperationLabel(row)).toBe("查看详情");
    expect(historicalTakeoverRouteForContractLedgerRow(row)).toBeNull();
  });

  it("keeps later changes to a historical contract in the normal contract workbench", () => {
    expect(isHistoricalTakeoverLedgerRow(contractRow({
      source: "historical_takeover",
      changeType: "change"
    }))).toBe(false);
    expect(historicalTakeoverRouteForContractLedgerRow(contractRow({
      source: "historical_takeover",
      changeType: "change",
      projectId: "project-2",
      takeoverId: "takeover-1"
    }))).toBeNull();
  });

  it("recognizes simple historical takeover rows (changeType original) and maps pending_finance/pending_review labels (P0-7)", () => {
    const row = contractRow({
      source: "historical_takeover",
      changeType: "original",
      projectId: "project-2",
      takeoverId: "takeover-simple-1",
      takeoverStatus: "pending_finance"
    });
    expect(isHistoricalTakeoverLedgerRow(row)).toBe(true);
    expect(historicalTakeoverOperationLabel(row)).toBe("财务核对");
    expect(historicalTakeoverOperationLabel({ takeoverStatus: "pending_review" })).toBe("主管复核");
    expect(historicalTakeoverRouteForContractLedgerRow(row)).toEqual({
      path: "/历史合同接管",
      query: { projectId: "project-2", takeoverId: "takeover-simple-1" }
    });
  });

  it("builds stable select options from the currently loaded contract ledger", () => {
    const rows = [
      contractRow({
        project: "乙项目",
        currentNode: "待归档确认",
        nextAction: "确认归档",
        paymentTermsVersion: "条款 v2"
      }),
      contractRow({
        project: "甲项目",
        currentNode: "审批中",
        nextAction: "等待审批",
        paymentTermsVersion: "条款 v1"
      }),
      contractRow({
        project: "甲项目",
        currentNode: "已生效",
        nextAction: "发起结算",
        paymentTermsVersion: "条款 v1"
      })
    ];

    expect(contractLedgerFilterOptions(rows)).toEqual({
      project: [
        { label: "全部项目", value: "" },
        { label: "甲项目", value: "甲项目" },
        { label: "乙项目", value: "乙项目" }
      ],
      contractStatus: [
        { label: "全部合同状态", value: "" },
        { label: "待归档确认", value: "待归档确认" },
        { label: "审批中", value: "审批中" },
        { label: "已生效", value: "已生效" }
      ],
      archiveStatus: [
        { label: "全部归档状态", value: "" },
        { label: "待归档确认", value: "待归档确认" },
        { label: "未进入归档", value: "未进入归档" },
        { label: "已生效", value: "已生效" }
      ]
    });
    expect(contractPaginationBlockReason).toContain("服务端分页");
  });

  it("shows version, archive, owner, and next-node columns in the ledger", () => {
    expect(contractLedgerColumns.map((column) => column.title)).toEqual([
      "合同分类",
      "合同编号",
      "合同名称",
      "项目",
      "甲方",
      "乙方",
      "经办人",
      "类型/计价方式",
      "金额/控制金额",
      "版本",
      "当前节点",
      "当前处理人",
      "停留时长",
      "退回原因",
      "下一步动作",
      "更新时间",
      "操作"
    ]);
    const code = contractLedgerColumns.find((col) => col.colKey === "contractNo");
    const amount = contractLedgerColumns.find((col) => col.colKey === "amount");
    const fixedCols = contractLedgerColumns.filter((col) => col.fixed);
    expect(Number(code?.width)).toBeGreaterThanOrEqual(168);
    expect(Number(amount?.width)).toBeGreaterThanOrEqual(164);
    expect(amount?.align).toBe("right");
    expect(fixedCols.map((col) => col.colKey)).toEqual(["operation"]);
  });

  it("filters ledger rows by project, status, archive text, payment terms, and keyword", () => {
    const rows: ContractLedgerRow[] = [
      contractRow({
        id: "contract-1",
        project: "E2E 项目",
        currentNode: "待归档确认",
        nextAction: "确认归档",
        paymentTermsVersion: "条款 v2",
        counterparty: "钢材供应商"
      }),
      contractRow({
        id: "contract-2",
        project: "其他项目",
        currentNode: "已生效",
        nextAction: "发起结算",
        paymentTermsVersion: "条款 v1",
        counterparty: "劳务班组"
      })
    ];

    expect(
      filterContractLedgerRows(rows, {
        ...emptyContractLedgerFilters(),
        project: "E2E",
        contractStatus: "归档",
        archiveStatus: "待归档确认",
        keyword: "钢材"
      }).map((row) => row.id)
    ).toEqual(["contract-1"]);
  });
});

function contractRow(overrides: Partial<ContractLedgerRow> = {}): ContractLedgerRow {
  return {
    id: "contract",
    contractNo: "HT-001",
    name: "钢材采购合同",
    project: "项目",
    counterparty: "供应商",
    amount: "¥1.00",
    version: "v1",
    currentNode: "审批中",
    nodeTone: "primary",
    ownerDepartment: "合同部",
    pendingOwner: "合同部",
    stalledFor: "1天",
    returnReason: "-",
    nextAction: "待处理",
    updatedAt: "2026-07-08",
    ...overrides
  };
}
