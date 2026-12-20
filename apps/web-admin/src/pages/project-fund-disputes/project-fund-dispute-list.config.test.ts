import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type {
  ProjectFundDisputeCapabilities,
  ProjectFundDisputeReadModel
} from "../../api/project-fund-dispute.api";
import {
  buildProjectFundDisputeRows,
  DEFAULT_PROJECT_FUND_DISPUTE_SORT,
  PROJECT_FUND_DISPUTE_COLUMNS,
  resolveNextProjectFundDisputeSort,
  sortProjectFundDisputeRows
} from "./project-fund-dispute-list.config";

const pageSource = readFileSync(
  new URL("./ProjectFundDisputeWorkbenchPage.vue", import.meta.url),
  "utf8"
);

const readonlyCapabilities: ProjectFundDisputeCapabilities = {
  read: true,
  prepare: false,
  submit: false,
  attest: false,
  confirm: false,
  return: false
};

function sampleDisputes(): ProjectFundDisputeReadModel[] {
  return [
    {
      id: "dispute-1",
      businessCode: "ZY-2026-001",
      disputeKind: "upstream",
      counterpartyKind: "organization",
      counterpartyId: "cp-1",
      counterpartyNameSnapshot: "甲建材供应商",
      fundHolderKind: "construction_enterprise",
      fundHolderId: "party-v1",
      custodianCompanyName: "第一建设集团",
      handlerName: "张财务",
      createdAt: "2026-12-01T08:00:00Z",
      updatedAt: "2026-12-02T08:00:00Z",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: "sha-1",
      referenceCode: "REF-001",
      entries: [
        {
          id: "entry-1",
          disputeId: "dispute-1",
          sequenceNo: 1,
          revision: 1,
          entryKind: "establish",
          adjustsEntryId: null,
          amountCents: "1500000",
          occurredAt: "2026-12-01",
          disputeSummary: "因质量验收争议暂冻结工程款",
          resolutionBasisSummary: null,
          evidenceLevel: "A",
          evidenceFileId: "file-1",
          evidenceSha256: "sha-1",
          status: "confirmed",
          fingerprint: "fp-1",
          preparedByUserId: "uuid-secret-user-1",
          handlerName: "李经办",
          createdAt: "2026-12-01T09:30:00Z",
          submittedByUserId: "u-1",
          attestedByUserId: "u-2",
          confirmedByUserId: "u-3",
          confirmedAt: "2026-12-01T12:00:00Z",
          returnReason: null,
          replacements: []
        }
      ]
    },
    {
      id: "dispute-2",
      businessCode: "ZY-2026-002",
      disputeKind: "downstream",
      counterpartyKind: "organization",
      counterpartyId: "cp-2",
      counterpartyNameSnapshot: "乙劳务班组",
      fundHolderKind: "participating_company",
      fundHolderId: "co-2",
      basisKind: "written_evidence",
      basisBusinessIdOrEvidenceSha256: "sha-2",
      referenceCode: "REF-002",
      entries: [
        {
          id: "entry-2",
          disputeId: "dispute-2",
          sequenceNo: 1,
          revision: 1,
          entryKind: "establish",
          adjustsEntryId: null,
          amountCents: "300000",
          occurredAt: "2026-12-05",
          disputeSummary: "班组进度量差待核对",
          resolutionBasisSummary: null,
          evidenceLevel: "A",
          evidenceFileId: "file-2",
          evidenceSha256: "sha-2",
          status: "submitted",
          fingerprint: "fp-2",
          preparedByUserId: "uuid-secret-user-2",
          createdAt: "2026-12-05T10:00:00Z",
          submittedByUserId: "u-2",
          attestedByUserId: null,
          confirmedByUserId: null,
          confirmedAt: null,
          returnReason: null,
          replacements: []
        }
      ]
    }
  ];
}

describe("ProjectFundDisputeWorkbenchPage ledger config and structure", () => {
  it("declares desktop summary, custodian, handler, createdAt columns without ellipsis", () => {
    const keys = PROJECT_FUND_DISPUTE_COLUMNS.map((col) => col.key);
    expect(keys).toContain("disputeSummary");
    expect(keys).toContain("custodianCompanyName");
    expect(keys).toContain("handlerName");
    expect(keys).toContain("createdAt");
    expect(PROJECT_FUND_DISPUTE_COLUMNS.find((c) => c.key === "disputeSummary")?.cellRole).toBe("summary");
    expect(PROJECT_FUND_DISPUTE_COLUMNS.every((col) => !col.ellipsis)).toBe(true);
  });

  it("maps custodian, handler, createdAt without ever leaking raw preparedByUserId UUID", () => {
    const rows = buildProjectFundDisputeRows(sampleDisputes(), readonlyCapabilities, {
      projectId: "proj-1",
      operatingMode: "construction_enterprise",
      constructionEnterprise: {
        assignmentId: "a-1",
        businessPartyVersionId: "party-v1",
        name: "第一建设集团",
        creditCode: null
      },
      participatingCompanies: [
        {
          id: "pc-1",
          companyEntityId: "co-2",
          companyName: "我方二公司",
          status: "active",
          effectiveFrom: "2026-01-01",
          effectiveTo: null
        }
      ]
    } as never);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      businessCode: "ZY-2026-001",
      custodianCompanyName: "第一建设集团",
      handlerName: "李经办",
      disputeSummary: "因质量验收争议暂冻结工程款",
      createdAt: "2026-12-01T09:30:00Z"
    });
    expect(rows[1]).toMatchObject({
      businessCode: "ZY-2026-002",
      custodianCompanyName: "我方二公司",
      handlerName: "—",
      disputeSummary: "班组进度量差待核对"
    });
    expect(rows[1]!.handlerName).not.toContain("uuid-secret");
  });

  it("handles smooth desc -> undefined -> asc sorting on default createdAt DESC", () => {
    const firstClick = resolveNextProjectFundDisputeSort(
      undefined,
      DEFAULT_PROJECT_FUND_DISPUTE_SORT
    );
    expect(firstClick).toEqual({ key: "createdAt", direction: "asc" });

    const secondClick = resolveNextProjectFundDisputeSort(
      { sortBy: "createdAt", descending: true },
      firstClick
    );
    expect(secondClick).toEqual({ key: "createdAt", direction: "desc" });

    const amountAsc = resolveNextProjectFundDisputeSort(
      { sortBy: "amountCents", descending: false },
      secondClick
    );
    expect(amountAsc).toEqual({ key: "amountCents", direction: "asc" });

    const resetAfterOtherCol = resolveNextProjectFundDisputeSort(undefined, amountAsc);
    expect(resetAfterOtherCol).toEqual(DEFAULT_PROJECT_FUND_DISPUTE_SORT);
  });

  it("sorts rows by createdAt DESC by default and supports amountCents BigInt sorting", () => {
    const rows = buildProjectFundDisputeRows(sampleDisputes(), readonlyCapabilities, null);
    expect(sortProjectFundDisputeRows(rows, DEFAULT_PROJECT_FUND_DISPUTE_SORT).map((r) => r.id)).toEqual([
      "entry-2",
      "entry-1"
    ]);
    expect(
      sortProjectFundDisputeRows(rows, { key: "amountCents", direction: "desc" }).map((r) => r.id)
    ).toEqual(["entry-1", "entry-2"]);
    expect(
      sortProjectFundDisputeRows(rows, { key: "amountCents", direction: "asc" }).map((r) => r.id)
    ).toEqual(["entry-2", "entry-1"]);
  });

  it("wires JgLedgerTable, schemaVersion 2 preferences, JgLedgerSummaryCell, and explicit readonly 查看详情 action", () => {
    expect(pageSource).toContain("<JgLedgerTable");
    expect(pageSource).toContain('pageId: "project-fund-dispute-ledger"');
    expect(pageSource).toContain("schemaVersion: 2");
    expect(pageSource).toContain('<JgLedgerSummaryCell :text="row.disputeSummary"');
    expect(pageSource).toContain(':show-view-detail="true"');
    expect(pageSource).toContain('@view-detail="selectEntry(row.id)"');
    expect(pageSource).toContain('@sort-change="handleTableSortChange"');
    expect(pageSource).not.toContain("<t-table");
  });
});
