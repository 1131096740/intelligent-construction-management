import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it, vi } from "vitest";
import { useTablePreferences } from "../../app/use-table-preferences";
import type {
  NecessaryExpenseReserveCapabilities,
  NecessaryExpenseReserveReadModel
} from "../../api/necessary-expense-reserve.api";
import CashRestrictionEntryActions from "./components/CashRestrictionEntryActions.vue";
import {
  buildNecessaryExpenseReserveRows,
  DEFAULT_NECESSARY_EXPENSE_RESERVE_SORT,
  NECESSARY_EXPENSE_RESERVE_COLUMNS,
  resolveNextNecessaryExpenseReserveSort,
  sortNecessaryExpenseReserveRows,
  toNecessaryExpenseReserveSortParam
} from "./necessary-expense-reserve-list.config";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    }
  };
}

const readOnlyCapabilities: NecessaryExpenseReserveCapabilities = {
  read: true,
  prepare: false,
  submit: false,
  attest: false,
  confirm: false,
  return: false
};

function makeReserve(
  overrides: Partial<NecessaryExpenseReserveReadModel> = {}
): NecessaryExpenseReserveReadModel {
  return {
    id: "res-1",
    businessCode: "NER-2026-001",
    reasonKind: "mandatory_closeout",
    title: "竣工收尾缺陷整改预留",
    fundHolderKind: "construction_enterprise",
    fundHolderId: "bpv-1",
    basisKind: "written_evidence",
    basisBusinessIdOrEvidenceSha256: "a".repeat(64),
    basisSummary: "监理竣工验收整改通知书",
    projectName: "贵阳示范项目",
    custodianCompanyName: "贵州建工一公司",
    reasonSummary: "竣工验收整改阶段必要预留资金",
    createdAt: "2026-12-10T08:00:00.000Z",
    updatedAt: "2026-12-11T09:00:00.000Z",
    entries: [
      {
        id: "entry-1",
        reserveId: "res-1",
        sequenceNo: 1,
        revision: 1,
        entryKind: "establish",
        adjustsEntryId: null,
        amountCents: "5000000",
        occurredAt: "2026-12-10",
        reason: "竣工验收整改预留",
        evidenceLevel: "A",
        evidenceFileId: "file-1",
        evidenceSha256: "a".repeat(64),
        status: "confirmed",
        fingerprint: "fp-1",
        preparedByUserId: "550e8400-e29b-41d4-a716-446655440000",
        preparedByName: "张会计",
        submittedByUserId: "550e8400-e29b-41d4-a716-446655440000",
        attestedByUserId: "550e8400-e29b-41d4-a716-446655440001",
        confirmedByUserId: "550e8400-e29b-41d4-a716-446655440002",
        confirmedAt: "2026-12-11T09:00:00.000Z",
        returnReason: null,
        createdAt: "2026-12-10T08:00:00.000Z",
        updatedAt: "2026-12-11T09:00:00.000Z",
        projectName: "贵阳示范项目",
        custodianCompanyName: "贵州建工一公司",
        reasonSummary: "竣工验收整改阶段必要预留资金",
        replacements: []
      }
    ],
    ...overrides
  };
}

describe("necessary-expense-reserve-list.config & workbench structure", () => {
  it("integrates NECESSARY_EXPENSE_RESERVE_COLUMNS with useTablePreferences and exposes all 5 enriched fields", () => {
    const prefs = useTablePreferences({
      pageId: "necessary-expense-reserve-ledger",
      schemaVersion: 2,
      userId: "user-99",
      columns: NECESSARY_EXPENSE_RESERVE_COLUMNS,
      defaultSort: DEFAULT_NECESSARY_EXPENSE_RESERVE_SORT,
      storage: createMemoryStorage()
    });

    expect(prefs.storageKey.value).toBe(
      "jiangkong:web-admin:table:necessary-expense-reserve-ledger:v2:user-99"
    );
    expect(prefs.sort.value).toEqual({ key: "createdAt", direction: "desc" });

    // 补齐的 5 个核心字段全部默认可见
    expect(prefs.visibleColumnKeys.value).toContain("projectName");
    expect(prefs.visibleColumnKeys.value).toContain("preparedByName");
    expect(prefs.visibleColumnKeys.value).toContain("custodianCompanyName");
    expect(prefs.visibleColumnKeys.value).toContain("reasonSummary");
    expect(prefs.visibleColumnKeys.value).toContain("createdAt");
    // 更新时间作为可选列在列设置中提供
    expect(prefs.visibleColumnKeys.value).not.toContain("updatedAt");
    expect(prefs.columnSettingsOptions.value.some((col) => col.key === "updatedAt")).toBe(true);

    for (const col of prefs.resolvedColumns.value) {
      expect(col.ellipsis, `column ${String(col.colKey)} must not set ellipsis`).toBe(false);
    }

    const colByKey = new Map(NECESSARY_EXPENSE_RESERVE_COLUMNS.map((col) => [col.key, col]));
    expect(colByKey.get("projectName")?.cellRole).toBe("full-name");
    expect(colByKey.get("custodianCompanyName")?.cellRole).toBe("full-name");
    expect(colByKey.get("reasonSummary")?.cellRole).toBe("summary");
    expect(colByKey.get("preparedByName")?.cellRole).toBe("short");
    expect(colByKey.get("createdAt")?.sortable).toBe(true);
    expect(colByKey.get("updatedAt")?.sortable).toBe(true);
    expect(colByKey.get("amountCents")?.sortable).toBe(true);
  });

  it("builds table rows using enriched backend fields and never leaks raw preparedByUserId UUID", () => {
    const enrichedRows = buildNecessaryExpenseReserveRows(
      [makeReserve()],
      readOnlyCapabilities
    );
    expect(enrichedRows).toHaveLength(1);
    expect(enrichedRows[0]).toMatchObject({
      projectName: "贵阳示范项目",
      preparedByName: "张会计",
      custodianCompanyName: "贵州建工一公司",
      reasonSummary: "竣工验收整改阶段必要预留资金",
      createdAt: "2026-12-10T08:00:00.000Z",
      updatedAt: "2026-12-11T09:00:00.000Z"
    });

    // 后端未返回新字段时：安全兜底且严禁把 preparedByUserId UUID 暴露到界面
    const legacyReserve = makeReserve({
      projectName: undefined,
      custodianCompanyName: undefined,
      reasonSummary: undefined,
      createdAt: undefined,
      updatedAt: undefined,
      entries: [
        {
          ...makeReserve().entries[0],
          preparedByName: null,
          projectName: undefined,
          custodianCompanyName: undefined,
          reasonSummary: undefined,
          createdAt: undefined,
          updatedAt: undefined
        }
      ]
    });
    const fallbackRows = buildNecessaryExpenseReserveRows([legacyReserve], readOnlyCapabilities, {
      projectName: "兜底项目名",
      profile: {
        projectId: "proj-1",
        projectName: "兜底项目名",
        constructionEnterprise: {
          assignmentId: "a-1",
          businessPartyVersionId: "bpv-1",
          name: "贵州建工兜底总包公司"
        },
        participatingCompanies: []
      } as never
    });
    expect(fallbackRows[0]?.projectName).toBe("兜底项目名");
    expect(fallbackRows[0]?.custodianCompanyName).toBe("贵州建工兜底总包公司");
    expect(fallbackRows[0]?.preparedByName).toBe("—");
    expect(fallbackRows[0]?.preparedByName).not.toContain("550e8400");
    expect(fallbackRows[0]?.reasonSummary).toContain("竣工验收整改预留");
    expect(fallbackRows[0]?.reasonSummary).toContain("监理竣工验收整改通知书");
  });

  it("maps header sort states to backend sort params and sorts rows by createdAt, updatedAt, and amountCents", () => {
    expect(toNecessaryExpenseReserveSortParam(null)).toBe("createdAt:desc");
    expect(toNecessaryExpenseReserveSortParam({ key: "createdAt", direction: "asc" })).toBe(
      "createdAt:asc"
    );
    expect(toNecessaryExpenseReserveSortParam({ key: "updatedAt", direction: "desc" })).toBe(
      "updatedAt:desc"
    );
    expect(toNecessaryExpenseReserveSortParam({ key: "amountCents", direction: "asc" })).toBe(
      "amountCents:asc"
    );

    const rows = buildNecessaryExpenseReserveRows(
      [
        makeReserve({
          id: "res-a",
          businessCode: "NER-001",
          entries: [
            {
              ...makeReserve().entries[0],
              id: "entry-old",
              amountCents: "9000000",
              createdAt: "2026-12-01T08:00:00.000Z",
              updatedAt: "2026-12-15T08:00:00.000Z"
            },
            {
              ...makeReserve().entries[0],
              id: "entry-new",
              sequenceNo: 2,
              amountCents: "3000000",
              createdAt: "2026-12-12T08:00:00.000Z",
              updatedAt: "2026-12-12T09:00:00.000Z"
            },
            {
              ...makeReserve().entries[0],
              id: "entry-mid",
              sequenceNo: 3,
              amountCents: "6000000",
              createdAt: "2026-12-06T08:00:00.000Z",
              updatedAt: "2026-12-13T08:00:00.000Z"
            }
          ]
        })
      ],
      readOnlyCapabilities
    );

    expect(sortNecessaryExpenseReserveRows(rows, null).map((r) => r.id)).toEqual([
      "entry-new",
      "entry-mid",
      "entry-old"
    ]);
    expect(
      sortNecessaryExpenseReserveRows(rows, { key: "createdAt", direction: "asc" }).map((r) => r.id)
    ).toEqual(["entry-old", "entry-mid", "entry-new"]);
    expect(
      sortNecessaryExpenseReserveRows(rows, { key: "updatedAt", direction: "desc" }).map(
        (r) => r.id
      )
    ).toEqual(["entry-old", "entry-mid", "entry-new"]);
    expect(
      sortNecessaryExpenseReserveRows(rows, { key: "amountCents", direction: "asc" }).map(
        (r) => r.id
      )
    ).toEqual(["entry-new", "entry-mid", "entry-old"]);

    // TDesign 默认 createdAt DESC 时首次点击「提交时间」表头会发 undefined，应顺滑切到 createdAt ASC
    expect(
      resolveNextNecessaryExpenseReserveSort(undefined, { key: "createdAt", direction: "desc" })
    ).toEqual({ key: "createdAt", direction: "asc" });
    expect(
      resolveNextNecessaryExpenseReserveSort(
        { sortBy: "createdAt", descending: true },
        { key: "createdAt", direction: "asc" }
      )
    ).toEqual({ key: "createdAt", direction: "desc" });
    expect(
      resolveNextNecessaryExpenseReserveSort(undefined, { key: "amountCents", direction: "desc" })
    ).toEqual({ key: "createdAt", direction: "desc" });
  });

  it("renders an explicit 查看详情 button in CashRestrictionEntryActions for read-only roles with zero workflow actions", async () => {
    const onViewDetail = vi.fn();
    const TButtonStub = defineComponent({
      name: "TButton",
      props: {
        size: { type: String, default: undefined },
        variant: { type: String, default: undefined },
        theme: { type: String, default: undefined }
      },
      emits: ["click"],
      setup(_, { slots }) {
        return () => h("button", { type: "button" }, slots.default?.());
      }
    });
    const TPopconfirmStub = defineComponent({
      name: "TPopconfirm",
      setup(_, { slots }) {
        return () => h("span", slots.default?.());
      }
    });

    const app = createSSRApp({
      render: () =>
        h(CashRestrictionEntryActions, {
          actions: {
            edit: false,
            submit: false,
            attest: false,
            confirm: false,
            return: false
          },
          canAppend: false,
          canDeleteDraft: false,
          showViewDetail: true,
          witnessLabel: "项目经理见证",
          onViewDetail
        })
    });
    app.component("TButton", TButtonStub);
    app.component("TPopconfirm", TPopconfirmStub);

    const html = await renderToString(app);
    expect(html).toContain("查看详情");
    expect(html).not.toContain("修改草稿");
    expect(html).not.toContain("提交");
    expect(html).not.toContain("项目经理见证");
    expect(html).not.toContain("财务确认");
  });

  it("wires JgLedgerTable, useTablePreferences, JgLedgerSummaryCell, and explicit 查看详情 in NecessaryExpenseReserveWorkbenchPage", () => {
    const source = readFileSync(
      resolve(__dirname, "NecessaryExpenseReserveWorkbenchPage.vue"),
      "utf8"
    );
    expect(source).toContain("<JgLedgerTable");
    expect(source).toContain('pageId: "necessary-expense-reserve-ledger"');
    expect(source).toContain("schemaVersion: 2");
    expect(source).toContain("userId: () => auth.user?.id");
    expect(source).toContain('<JgLedgerSummaryCell :text="row.reasonSummary"');
    expect(source).toContain(':show-view-detail="true"');
    expect(source).toContain('@view-detail="selectEntry(row.id)"');
    expect(source).toContain("#projectName");
    expect(source).toContain("#custodianCompanyName");
    expect(source).toContain("#preparedByName");
    expect(source).toContain("#createdAt");
    expect(source).toContain("#updatedAt");
    expect(source).not.toContain("ellipsis: true");
    expect(source).not.toContain("row.preparedByUserId");
  });
});
