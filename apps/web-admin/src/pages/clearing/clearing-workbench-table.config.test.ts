import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ClearingCaseReadModel, ClearingEventReadModel } from "../../api/clearing.api";
import {
  DEFAULT_CLEARING_CASE_SORT,
  DEFAULT_CLEARING_EVENT_SORT,
  resolveClearingEventBusinessReason,
  resolveNextSmoothSort,
  sortClearingCases,
  sortClearingEvents
} from "./clearing-workbench-table.config";

const clearingSource = readFileSync(
  new URL("./ClearingWorkbenchPage.vue", import.meta.url),
  "utf8"
);

describe("ClearingWorkbenchPage table config and sorting", () => {
  it("transitions desc -> undefined -> asc smoothly on default-DESC tables", () => {
    const asc = resolveNextSmoothSort(
      undefined,
      DEFAULT_CLEARING_CASE_SORT,
      DEFAULT_CLEARING_CASE_SORT
    );
    expect(asc).toEqual({ key: "createdAt", direction: "asc" });

    const backDesc = resolveNextSmoothSort(
      { sortBy: "createdAt", descending: true },
      asc,
      DEFAULT_CLEARING_CASE_SORT
    );
    expect(backDesc).toEqual({ key: "createdAt", direction: "desc" });

    const capAsc = resolveNextSmoothSort(
      { sortBy: "authoritativeGrossCapCents", descending: false },
      backDesc,
      DEFAULT_CLEARING_CASE_SORT
    );
    expect(capAsc).toEqual({ key: "authoritativeGrossCapCents", direction: "asc" });

    const restored = resolveNextSmoothSort(undefined, capAsc, DEFAULT_CLEARING_CASE_SORT);
    expect(restored).toEqual(DEFAULT_CLEARING_CASE_SORT);
  });

  it("extracts clearing event businessReason from top-level field or current version payloadSnapshot", () => {
    const withDirectReason: Pick<ClearingEventReadModel, "businessReason" | "currentVersionNo" | "versions"> = {
      businessReason: "按季度管理费对账补扣",
      currentVersionNo: 1,
      versions: []
    };
    expect(resolveClearingEventBusinessReason(withDirectReason)).toBe("按季度管理费对账补扣");

    const fromSnapshot: Pick<ClearingEventReadModel, "businessReason" | "currentVersionNo" | "versions"> = {
      businessReason: null,
      currentVersionNo: 2,
      versions: [
        {
          id: "v1",
          versionNo: 1,
          workflowStatus: "submitted",
          amountCents: "100",
          evidenceLevel: "A",
          payableRef: null,
          payloadSnapshot: { businessReason: "旧版本事由" },
          createdAt: "2026-12-01T00:00:00Z"
        },
        {
          id: "v2",
          versionNo: 2,
          workflowStatus: "draft",
          amountCents: "200",
          evidenceLevel: "A",
          payableRef: null,
          payloadSnapshot: { businessReason: "修订后事由" },
          createdAt: "2026-12-02T00:00:00Z"
        }
      ]
    };
    expect(resolveClearingEventBusinessReason(fromSnapshot)).toBe("修订后事由");
  });

  it("sorts clearing cases and events accurately", () => {
    const cases: ClearingCaseReadModel[] = [
      {
        id: "c1",
        projectId: "p1",
        constructionEnterpriseAssignmentId: "a1",
        category: "management_fee",
        governedSubjectKey: "管理费",
        status: "active",
        revision: 1,
        authoritativeGrossCapCents: "100000",
        currencyCode: "CNY",
        handlerName: "王财务",
        createdAt: "2026-12-01T08:00:00Z",
        updatedAt: "2026-12-01T09:00:00Z",
        events: []
      },
      {
        id: "c2",
        projectId: "p1",
        constructionEnterpriseAssignmentId: "a1",
        category: "tax",
        governedSubjectKey: "税费",
        status: "active",
        revision: 3,
        authoritativeGrossCapCents: "500000",
        currencyCode: "CNY",
        handlerName: "赵财务",
        createdAt: "2026-12-05T08:00:00Z",
        updatedAt: "2026-12-05T09:00:00Z",
        events: []
      }
    ];
    expect(sortClearingCases(cases, DEFAULT_CLEARING_CASE_SORT).map((c) => c.id)).toEqual(["c2", "c1"]);
    expect(
      sortClearingCases(cases, { key: "authoritativeGrossCapCents", direction: "asc" }).map((c) => c.id)
    ).toEqual(["c1", "c2"]);

    const events: ClearingEventReadModel[] = [
      {
        id: "e1",
        kind: "withheld",
        workflowStatus: "confirmed",
        revision: 1,
        currentVersionNo: 1,
        createdAt: "2026-12-01T08:00:00Z",
        versions: [
          {
            id: "ev1",
            versionNo: 1,
            workflowStatus: "confirmed",
            amountCents: "90000",
            evidenceLevel: "A",
            payableRef: null,
            payloadSnapshot: {},
            createdAt: "2026-12-01T08:00:00Z"
          }
        ]
      },
      {
        id: "e2",
        kind: "final_confirmed",
        workflowStatus: "draft",
        revision: 2,
        currentVersionNo: 1,
        createdAt: "2026-12-03T08:00:00Z",
        versions: [
          {
            id: "ev2",
            versionNo: 1,
            workflowStatus: "draft",
            amountCents: "30000",
            evidenceLevel: "A",
            payableRef: null,
            payloadSnapshot: {},
            createdAt: "2026-12-03T08:00:00Z"
          }
        ]
      }
    ];
    expect(sortClearingEvents(events, DEFAULT_CLEARING_EVENT_SORT).map((e) => e.id)).toEqual(["e2", "e1"]);
    expect(
      sortClearingEvents(events, { key: "amount", direction: "desc" }).map((e) => e.id)
    ).toEqual(["e1", "e2"]);
  });

  it("migrates clearing cases/events/timeline to JgLedgerTable with required columns", () => {
    expect(clearingSource).not.toContain("<t-table");
    expect(clearingSource.match(/<JgLedgerTable\b/g)?.length).toBe(3);
    expect(clearingSource).toContain('pageId: "clearing-case-ledger"');
    expect(clearingSource).toContain('pageId: "clearing-event-ledger"');
    expect(clearingSource).toContain('pageId: "clearing-timeline-ledger"');
    expect(clearingSource).toContain('<JgLedgerSummaryCell :text="eventBusinessReason(row)"');
    expect(clearingSource).toContain('key: "handlerName"');
    expect(clearingSource).toContain('key: "businessReason"');
    expect(clearingSource).toContain('key: "createdAt"');
  });
});
