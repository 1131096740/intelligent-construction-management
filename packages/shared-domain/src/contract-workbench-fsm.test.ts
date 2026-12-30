import { describe, expect, it } from "vitest";
import {
  CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS,
  CONTRACT_WORKBENCH_BUCKETS,
  CONTRACT_WORKBENCH_STAGES,
  classifyContractSignedChangeForWorkbench,
  classifyContractVersionForWorkbench,
  classifyExternalContractApplicationForWorkbench,
  classifyOwnerContractForWorkbench,
  classifyPendingConfirmRecordForWorkbench,
  contractWorkbenchStatusLabel,
  matchesContractWorkbenchStageFilter
} from "./index";

describe("contract-workbench-fsm", () => {
  it("exports CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS excluding employee and super_admin", () => {
    expect(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS).toContain("contract_staff");
    expect(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS).toContain("budget_staff");
    expect(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS).not.toContain("employee");
    expect(CONTRACT_LEDGER_SIDEBAR_ROLE_KEYS).not.toContain("super_admin");
    expect(CONTRACT_WORKBENCH_BUCKETS).toEqual([
      "in_progress",
      "my_drafts",
      "returned_for_revision",
      "ended"
    ]);
    expect(CONTRACT_WORKBENCH_STAGES).toContain("pending_archive_confirm");
  });

  it("enforces 1A: effective and superseded contract versions exit the workbench", () => {
    expect(classifyContractVersionForWorkbench({ versionStatus: "effective" })).toMatchObject({
      includeInWorkbench: false,
      bucket: null
    });
    expect(classifyContractVersionForWorkbench({ versionStatus: "superseded" })).toMatchObject({
      includeInWorkbench: false,
      bucket: null
    });
    expect(
      classifyContractVersionForWorkbench({
        versionStatus: "effective",
        isHistoricalTakeover: true,
        takeoverStatus: "confirmed"
      })
    ).toMatchObject({
      includeInWorkbench: false,
      bucket: null
    });
  });

  it("fixes B10: unsubmitted derived v2 draft enters my_drafts, while returned/withdrawn draft enters returned_for_revision", () => {
    expect(
      classifyContractVersionForWorkbench({
        versionStatus: "draft",
        hasApprovalFacts: false
      })
    ).toEqual({
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft",
      effectiveStatus: "draft"
    });
    expect(
      classifyContractVersionForWorkbench({
        versionStatus: "draft",
        hasApprovalFacts: true
      })
    ).toEqual({
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      effectiveStatus: "draft"
    });
  });

  it("fixes B14: overlays ContractV2ArchiveReview pending_confirm onto seal_approved_pending_archive", () => {
    expect(
      classifyContractVersionForWorkbench({
        versionStatus: "seal_approved_pending_archive",
        hasPendingV2ArchiveReview: false
      })
    ).toEqual({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_archive_upload",
      effectiveStatus: "seal_approved_pending_archive"
    });
    expect(
      classifyContractVersionForWorkbench({
        versionStatus: "seal_approved_pending_archive",
        hasPendingV2ArchiveReview: true
      })
    ).toEqual({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_archive_confirm",
      effectiveStatus: "pending_archive_confirm"
    });
  });

  it("classifies historical takeover statuses into the right workbench buckets", () => {
    expect(
      classifyContractVersionForWorkbench({
        versionStatus: "draft",
        isHistoricalTakeover: true,
        takeoverStatus: "pending_cashier"
      })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm",
      effectiveStatus: "pending_cashier"
    });
    expect(
      classifyContractVersionForWorkbench({
        versionStatus: "draft",
        isHistoricalTakeover: true,
        takeoverStatus: "needs_supplement"
      })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned"
    });
    expect(
      classifyContractVersionForWorkbench({
        versionStatus: "abandoned",
        isHistoricalTakeover: true,
        takeoverStatus: "abandoned"
      })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended"
    });
  });

  it("fixes B13/B15 for ExternalContractApplication withdrawn drafts, rejected/abandoned ended, and effective exit", () => {
    expect(
      classifyExternalContractApplicationForWorkbench({
        status: "draft",
        latestApprovalStatus: "withdrawn"
      })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned"
    });
    expect(
      classifyExternalContractApplicationForWorkbench({
        status: "draft",
        latestApprovalStatus: null
      })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft"
    });
    expect(
      classifyExternalContractApplicationForWorkbench({ status: "rejected" })
    ).toMatchObject({ includeInWorkbench: true, bucket: "ended", stage: "ended" });
    expect(
      classifyExternalContractApplicationForWorkbench({ status: "abandoned" })
    ).toMatchObject({ includeInWorkbench: true, bucket: "ended", stage: "ended" });
    expect(
      classifyExternalContractApplicationForWorkbench({ status: "effective" })
    ).toMatchObject({ includeInWorkbench: false, bucket: null });
    expect(
      classifyExternalContractApplicationForWorkbench({ status: "approved_pending_archive" })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_archive_upload"
    });
  });

  it("classifies pending_confirm facts, owner contracts/supplements, and signed changes consistently", () => {
    expect(classifyPendingConfirmRecordForWorkbench({ status: "pending_confirm" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm"
    });
    expect(classifyPendingConfirmRecordForWorkbench({ status: "confirmed" })).toMatchObject({
      includeInWorkbench: false
    });
    expect(
      classifyOwnerContractForWorkbench({ status: "draft", withdrawnAt: new Date("2026-12-01") })
    ).toMatchObject({ includeInWorkbench: true, bucket: "returned_for_revision", stage: "returned" });
    expect(classifyOwnerContractForWorkbench({ status: "draft", withdrawnAt: null })).toMatchObject({
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft"
    });
    expect(classifyOwnerContractForWorkbench({ status: "effective" })).toMatchObject({
      includeInWorkbench: false
    });
    expect(classifyOwnerContractForWorkbench({ status: "confirmed" })).toMatchObject({
      includeInWorkbench: false
    });
    expect(classifyOwnerContractForWorkbench({ status: "abandoned" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended"
    });
    expect(classifyContractSignedChangeForWorkbench({ status: "pending_review" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm"
    });
    expect(classifyContractSignedChangeForWorkbench({ status: "draft" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft"
    });
    expect(classifyContractSignedChangeForWorkbench({ status: "approved" })).toMatchObject({
      includeInWorkbench: false
    });
    expect(classifyContractSignedChangeForWorkbench({ status: "cancelled" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: "cancelled"
    });
    expect(classifyContractSignedChangeForWorkbench({ status: "returned" })).toMatchObject({
      includeInWorkbench: false,
      bucket: null
    });
    // Wave 3 statuses on pending_confirm records (e.g. UpwardContractAmountRevision)
    expect(classifyPendingConfirmRecordForWorkbench({ status: "draft" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft"
    });
    expect(classifyPendingConfirmRecordForWorkbench({ status: "returned" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned"
    });
    expect(classifyPendingConfirmRecordForWorkbench({ status: "cancelled" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended"
    });
    // Confirmed historical takeover superseded by v2 must exit workbench per 1A
    expect(
      classifyContractVersionForWorkbench({
        versionStatus: "superseded",
        isHistoricalTakeover: true,
        takeoverStatus: "confirmed"
      })
    ).toMatchObject({
      includeInWorkbench: false,
      bucket: null,
      stage: null,
      effectiveStatus: "superseded"
    });
  });

  it("provides complete Chinese labels (B15) and exact stage filter matching", () => {
    expect(contractWorkbenchStatusLabel("abandoned")).toBe("已放弃");
    expect(contractWorkbenchStatusLabel("cancelled")).toBe("已取消");
    expect(contractWorkbenchStatusLabel("sealed_pending_archive")).toBe("待归档确认");
    expect(contractWorkbenchStatusLabel("approval_rejected")).toBe("审批已驳回");
    expect(
      contractWorkbenchStatusLabel("draft", {
        bucket: "returned_for_revision",
        isWithdrawn: true
      })
    ).toBe("已撤回待修改");
    expect(
      matchesContractWorkbenchStageFilter(
        "pending_confirm",
        "in_progress",
        "pending_archive_confirm_or_confirm"
      )
    ).toBe(true);
    expect(
      matchesContractWorkbenchStageFilter(
        "pending_archive_confirm",
        "in_progress",
        "pending_archive_confirm_or_confirm"
      )
    ).toBe(true);
    expect(
      matchesContractWorkbenchStageFilter("returned", "returned_for_revision", "returned_for_revision")
    ).toBe(true);
  });
});
