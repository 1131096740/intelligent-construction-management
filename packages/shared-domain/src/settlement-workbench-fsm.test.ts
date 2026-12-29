import { describe, expect, it } from "vitest";
import {
  SETTLEMENT_WORKBENCH_BUCKETS,
  SETTLEMENT_WORKBENCH_DIRECTIONS,
  SETTLEMENT_WORKBENCH_STAGES,
  SETTLEMENT_WORKBENCH_STAGE_FILTERS,
  classifyAffiliateSettlementFactForWorkbench,
  classifyLegacySettlementForWorkbench,
  classifySignedContractSettlementForWorkbench,
  classifyUpstreamOwnerSettlementForWorkbench,
  isSettlementWorkbenchBucket,
  isSettlementWorkbenchDirectionFilter,
  isSettlementWorkbenchSourceMode,
  isSettlementWorkbenchStageFilter,
  matchesSettlementWorkbenchStageFilter,
  resolveSettlementDirectionFromUnits,
  settlementWorkbenchBucketLabel,
  settlementWorkbenchDirectionLabel,
  settlementWorkbenchSourceModeLabel,
  settlementWorkbenchStageLabel,
  settlementWorkbenchStatusLabel
} from "./settlement-workbench-fsm";

describe("settlement-workbench-fsm", () => {
  it("exports canonical bucket, stage, filter, and direction guards and labels", () => {
    expect(SETTLEMENT_WORKBENCH_BUCKETS).toEqual([
      "in_progress",
      "my_drafts",
      "returned_for_revision",
      "ended"
    ]);
    expect(SETTLEMENT_WORKBENCH_STAGES).toEqual([
      "pending_review",
      "pending_confirm",
      "legacy_in_progress",
      "draft",
      "returned",
      "ended"
    ]);
    expect(SETTLEMENT_WORKBENCH_STAGE_FILTERS).toEqual([
      "pending_review",
      "pending_confirm",
      "legacy_in_progress",
      "returned_for_revision"
    ]);
    expect(SETTLEMENT_WORKBENCH_DIRECTIONS).toEqual(["positive", "negative"]);

    expect(isSettlementWorkbenchBucket("in_progress")).toBe(true);
    expect(isSettlementWorkbenchBucket("all")).toBe(false);
    expect(isSettlementWorkbenchStageFilter("pending_review")).toBe(true);
    expect(isSettlementWorkbenchStageFilter("draft")).toBe(false);
    expect(isSettlementWorkbenchDirectionFilter("positive")).toBe(true);
    expect(isSettlementWorkbenchDirectionFilter("negative")).toBe(true);
    expect(isSettlementWorkbenchDirectionFilter("unknown")).toBe(false);
    expect(isSettlementWorkbenchSourceMode("signed_settlement")).toBe(true);
    expect(isSettlementWorkbenchSourceMode("other")).toBe(false);

    expect(settlementWorkbenchBucketLabel("in_progress")).toBe("办理中");
    expect(settlementWorkbenchStageLabel("pending_review")).toBe("待合同主管复核");
    expect(settlementWorkbenchDirectionLabel("negative")).toBe("负数冲减");
    expect(settlementWorkbenchSourceModeLabel("owner_settlement_record")).toBe("业主结算登记");
  });

  it("classifies SignedContractSettlement enforcing S1 (1A exit for confirmed)", () => {
    expect(classifySignedContractSettlementForWorkbench({ state: "confirmed" })).toMatchObject({
      includeInWorkbench: false,
      bucket: null,
      stage: null
    });
    expect(classifySignedContractSettlementForWorkbench({ state: "draft" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "my_drafts",
      stage: "draft",
      statusLabel: "草稿待提交"
    });
    expect(
      classifySignedContractSettlementForWorkbench({ state: "pending_review" })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_review",
      statusLabel: "待合同主管复核"
    });
    expect(classifySignedContractSettlementForWorkbench({ state: "returned" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      statusLabel: "退回待修改"
    });
    expect(classifySignedContractSettlementForWorkbench({ state: "voided" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      statusLabel: "已作废"
    });
  });

  it("classifies ProjectAffiliateSettlementFact and ProjectUpstreamSettlement accurately", () => {
    expect(classifyAffiliateSettlementFactForWorkbench({ status: "confirmed" }).includeInWorkbench).toBe(
      false
    );
    expect(classifyAffiliateSettlementFactForWorkbench({ status: "pending_confirm" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm"
    });
    expect(classifyAffiliateSettlementFactForWorkbench({ status: "voided" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended"
    });

    expect(
      classifyUpstreamOwnerSettlementForWorkbench({ status: "confirmed", voidedAt: null })
        .includeInWorkbench
    ).toBe(false);
    expect(
      classifyUpstreamOwnerSettlementForWorkbench({
        status: "confirmed",
        voidedAt: "2026-12-01T00:00:00.000Z"
      })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      effectiveStatus: "voided"
    });
    expect(
      classifyUpstreamOwnerSettlementForWorkbench({ status: "pending_confirm", voidedAt: null })
    ).toMatchObject({
      includeInWorkbench: true,
      bucket: "in_progress",
      stage: "pending_confirm"
    });
  });

  it("classifies legacy Settlement excluding effective/paid and separating approval_rejected into ended (B15)", () => {
    for (const exited of ["effective", "partially_paid", "paid"]) {
      expect(classifyLegacySettlementForWorkbench({ status: exited }).includeInWorkbench).toBe(
        false
      );
    }
    for (const inProgress of [
      "in_approval",
      "approval_pending",
      "pending_generation",
      "approved_pending_archive",
      "archive_pending",
      "pending_archive_confirm"
    ]) {
      expect(classifyLegacySettlementForWorkbench({ status: inProgress })).toMatchObject({
        includeInWorkbench: true,
        bucket: "in_progress",
        stage: "legacy_in_progress"
      });
    }
    expect(classifyLegacySettlementForWorkbench({ status: "draft" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      statusLabel: "退回待修改"
    });
    expect(classifyLegacySettlementForWorkbench({ status: "withdrawn" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "returned_for_revision",
      stage: "returned",
      statusLabel: "已撤回待修改"
    });
    expect(classifyLegacySettlementForWorkbench({ status: "approval_rejected" })).toMatchObject({
      includeInWorkbench: true,
      bucket: "ended",
      stage: "ended",
      statusLabel: "审批已驳回"
    });
    expect(settlementWorkbenchStatusLabel("approval_rejected")).toBe("审批已驳回");
    expect(settlementWorkbenchStatusLabel("unknown_future_status")).toBe("状态待核对");
  });

  it("matches stage filters and resolves settlement amount directions", () => {
    expect(matchesSettlementWorkbenchStageFilter("pending_review", "in_progress", "pending_review")).toBe(true);
    expect(matchesSettlementWorkbenchStageFilter("pending_confirm", "in_progress", "pending_review")).toBe(false);
    expect(matchesSettlementWorkbenchStageFilter("pending_confirm", "in_progress", "pending_confirm")).toBe(true);
    expect(matchesSettlementWorkbenchStageFilter("legacy_in_progress", "in_progress", "legacy_in_progress")).toBe(true);
    expect(matchesSettlementWorkbenchStageFilter("returned", "returned_for_revision", "returned_for_revision")).toBe(true);

    expect(resolveSettlementDirectionFromUnits(10000n)).toBe("positive");
    expect(resolveSettlementDirectionFromUnits(-100n)).toBe("negative");
    expect(resolveSettlementDirectionFromUnits(0n)).toBe("unknown");
    expect(resolveSettlementDirectionFromUnits(null)).toBe("unknown");
  });
});
