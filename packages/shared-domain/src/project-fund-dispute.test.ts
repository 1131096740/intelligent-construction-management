import { describe, expect, it } from "vitest";

import {
  PROJECT_FUND_DISPUTE_ENTRY_KINDS,
  PROJECT_FUND_DISPUTE_KINDS,
  PROJECT_FUND_DISPUTE_STATUSES,
  PROJECT_FUND_DISPUTE_TRANSITION_ACTIONS,
  PROJECT_FUND_DISPUTE_TRANSITIONS,
  PROJECT_FUND_DISPUTE_WORKFLOW_ACTIONS,
  canRunProjectFundDisputeAction,
  canTransitionProjectFundDisputeStatus,
  evaluateProjectFundDisputeTransition,
  isProjectFundDisputeStatus
} from "./project-fund-dispute";

describe("project fund dispute contract", () => {
  it("freezes the allowed dispute kinds, append-only entry kinds and lifecycle states", () => {
    expect(PROJECT_FUND_DISPUTE_KINDS).toEqual([
      "upstream",
      "downstream",
      "inter_subject",
      "external_restriction"
    ]);
    expect(PROJECT_FUND_DISPUTE_ENTRY_KINDS).toEqual([
      "establish",
      "increase",
      "release",
      "technical_reversal"
    ]);
    expect(PROJECT_FUND_DISPUTE_STATUSES).toEqual([
      "draft",
      "submitted",
      "attested",
      "confirmed",
      "returned",
      "abandoned"
    ]);
    expect(PROJECT_FUND_DISPUTE_TRANSITION_ACTIONS).toEqual([
      "submit",
      "attest",
      "confirm",
      "return"
    ]);
    expect(PROJECT_FUND_DISPUTE_WORKFLOW_ACTIONS).toEqual([
      "edit",
      "submit",
      "withdraw",
      "abandon",
      "attest",
      "confirm",
      "return"
    ]);
    expect(isProjectFundDisputeStatus("abandoned")).toBe(true);
    expect(isProjectFundDisputeStatus("unknown")).toBe(false);
  });

  it("enforces authoritative 7-action transitions, ownership, attestation and SoD", () => {
    expect(PROJECT_FUND_DISPUTE_TRANSITIONS.withdraw.fromStatuses).toEqual(["submitted"]);
    expect(PROJECT_FUND_DISPUTE_TRANSITIONS.withdraw.nextStatus).toBe("draft");
    expect(PROJECT_FUND_DISPUTE_TRANSITIONS.abandon.nextStatus).toBe("abandoned");

    expect(canTransitionProjectFundDisputeStatus("edit", "draft")).toBe(true);
    expect(canTransitionProjectFundDisputeStatus("edit", "returned")).toBe(true);
    expect(canTransitionProjectFundDisputeStatus("edit", "submitted")).toBe(false);
    expect(canTransitionProjectFundDisputeStatus("abandon", "abandoned")).toBe(false);

    // Owner required for edit, withdraw, abandon (fail-closed)
    expect(
      evaluateProjectFundDisputeTransition({
        action: "withdraw",
        status: "submitted",
        actorUserId: "u-1",
        preparedByUserId: "u-1",
        actorRoles: ["contract_staff"]
      })
    ).toEqual({ ok: true, nextStatus: "draft" });

    expect(
      evaluateProjectFundDisputeTransition({
        action: "withdraw",
        status: "submitted",
        actorUserId: "u-2",
        preparedByUserId: "u-1",
        actorRoles: ["contract_staff"]
      })
    ).toEqual({ ok: false, reason: "owner_required" });

    expect(
      evaluateProjectFundDisputeTransition({
        action: "abandon",
        status: "returned",
        actorUserId: "u-1",
        preparedByUserId: "u-1",
        actorRoles: ["finance_accountant"]
      })
    ).toEqual({ ok: true, nextStatus: "abandoned" });

    // Missing owner fails closed unless allowUnknownOwner is explicitly set for UI
    expect(
      evaluateProjectFundDisputeTransition({
        action: "edit",
        status: "draft",
        hasRoleCapability: true
      })
    ).toEqual({ ok: false, reason: "owner_required" });

    expect(
      canRunProjectFundDisputeAction({
        action: "edit",
        status: "draft",
        hasRoleCapability: true,
        allowUnknownOwner: true
      })
    ).toBe(true);

    // Attestation forbids self from preparer and submitter
    expect(
      evaluateProjectFundDisputeTransition({
        action: "attest",
        status: "submitted",
        actorUserId: "u-1",
        preparedByUserId: "u-1",
        submittedByUserId: "u-2",
        actorRoles: ["project_manager"]
      })
    ).toEqual({ ok: false, reason: "self_conflict" });

    expect(
      evaluateProjectFundDisputeTransition({
        action: "attest",
        status: "submitted",
        actorUserId: "u-2",
        preparedByUserId: "u-1",
        submittedByUserId: "u-2",
        actorRoles: ["contract_director"]
      })
    ).toEqual({ ok: false, reason: "self_conflict" });

    expect(
      evaluateProjectFundDisputeTransition({
        action: "attest",
        status: "submitted",
        actorUserId: "u-3",
        preparedByUserId: "u-1",
        submittedByUserId: "u-2",
        actorRoles: ["project_manager"]
      })
    ).toEqual({ ok: true, nextStatus: "attested" });

    // Confirm requires attested status + attestedByUserId + disjoint actor
    expect(
      evaluateProjectFundDisputeTransition({
        action: "confirm",
        status: "attested",
        actorUserId: "u-4",
        preparedByUserId: "u-1",
        submittedByUserId: "u-2",
        attestedByUserId: null,
        actorRoles: ["finance_director"]
      })
    ).toEqual({ ok: false, reason: "attestation_required" });

    expect(
      evaluateProjectFundDisputeTransition({
        action: "confirm",
        status: "attested",
        actorUserId: "u-3",
        preparedByUserId: "u-1",
        submittedByUserId: "u-2",
        attestedByUserId: "u-3",
        actorRoles: ["finance_director"]
      })
    ).toEqual({ ok: false, reason: "self_conflict" });

    expect(
      evaluateProjectFundDisputeTransition({
        action: "confirm",
        status: "attested",
        actorUserId: "u-4",
        preparedByUserId: "u-1",
        submittedByUserId: "u-2",
        attestedByUserId: "u-3",
        actorRoles: ["finance_director"]
      })
    ).toEqual({ ok: true, nextStatus: "confirmed" });

    // Return allowed from submitted or attested for finance_director only
    expect(
      evaluateProjectFundDisputeTransition({
        action: "return",
        status: "submitted",
        actorUserId: "u-4",
        actorRoles: ["project_manager"]
      })
    ).toEqual({ ok: false, reason: "role_forbidden" });

    expect(
      evaluateProjectFundDisputeTransition({
        action: "return",
        status: "attested",
        actorUserId: "u-4",
        actorRoles: ["finance_director"]
      })
    ).toEqual({ ok: true, nextStatus: "returned" });
  });
});
