import { describe, expect, it } from "vitest";

import {
  NECESSARY_EXPENSE_RESERVE_ENTRY_KINDS,
  NECESSARY_EXPENSE_RESERVE_REASON_KINDS,
  NECESSARY_EXPENSE_RESERVE_STATUSES,
  NECESSARY_EXPENSE_RESERVE_TRANSITION_ACTIONS,
  NECESSARY_EXPENSE_RESERVE_TRANSITIONS,
  NECESSARY_EXPENSE_RESERVE_WORKFLOW_ACTIONS,
  canRunNecessaryExpenseReserveAction,
  canTransitionNecessaryExpenseReserveStatus,
  evaluateNecessaryExpenseReserveTransition,
  isNecessaryExpenseReserveStatus
} from "./necessary-expense-reserve";

describe("necessary expense reserve contract", () => {
  it("freezes the allowed reasons, append-only entry kinds and lifecycle states", () => {
    expect(NECESSARY_EXPENSE_RESERVE_REASON_KINDS).toEqual([
      "warranty_or_remediation",
      "legal_or_compliance",
      "mandatory_closeout",
      "other_approved_necessary"
    ]);
    expect(NECESSARY_EXPENSE_RESERVE_ENTRY_KINDS).toEqual([
      "establish",
      "increase",
      "release",
      "technical_reversal"
    ]);
    expect(NECESSARY_EXPENSE_RESERVE_STATUSES).toEqual([
      "draft",
      "submitted",
      "attested",
      "confirmed",
      "returned",
      "abandoned"
    ]);
    expect(NECESSARY_EXPENSE_RESERVE_TRANSITION_ACTIONS).toEqual([
      "submit",
      "attest",
      "confirm",
      "return"
    ]);
    expect(NECESSARY_EXPENSE_RESERVE_WORKFLOW_ACTIONS).toEqual([
      "edit",
      "submit",
      "withdraw",
      "abandon",
      "attest",
      "confirm",
      "return"
    ]);
    expect(isNecessaryExpenseReserveStatus("abandoned")).toBe(true);
    expect(isNecessaryExpenseReserveStatus("invalid")).toBe(false);
  });

  it("enforces authoritative 7-action transitions, ownership, attestation and SoD", () => {
    expect(NECESSARY_EXPENSE_RESERVE_TRANSITIONS.attest.allowedRoles).toEqual([
      "project_manager"
    ]);
    expect(NECESSARY_EXPENSE_RESERVE_TRANSITIONS.submit.allowedRoles).toEqual([
      "finance_accountant",
      "finance_director"
    ]);

    expect(canTransitionNecessaryExpenseReserveStatus("submit", "draft")).toBe(true);
    expect(canTransitionNecessaryExpenseReserveStatus("submit", "returned")).toBe(true);
    expect(canTransitionNecessaryExpenseReserveStatus("submit", "submitted")).toBe(false);

    expect(
      evaluateNecessaryExpenseReserveTransition({
        action: "withdraw",
        status: "submitted",
        actorUserId: "u-1",
        preparedByUserId: "u-1",
        actorRoles: ["finance_accountant"]
      })
    ).toEqual({ ok: true, nextStatus: "draft" });

    expect(
      evaluateNecessaryExpenseReserveTransition({
        action: "withdraw",
        status: "submitted",
        actorUserId: "u-2",
        preparedByUserId: "u-1",
        actorRoles: ["finance_director"]
      })
    ).toEqual({ ok: false, reason: "owner_required" });

    expect(
      evaluateNecessaryExpenseReserveTransition({
        action: "abandon",
        status: "draft",
        actorUserId: "u-1",
        preparedByUserId: "u-1",
        actorRoles: ["finance_accountant"]
      })
    ).toEqual({ ok: true, nextStatus: "abandoned" });

    expect(
      evaluateNecessaryExpenseReserveTransition({
        action: "attest",
        status: "submitted",
        actorUserId: "u-1",
        preparedByUserId: "u-1",
        actorRoles: ["project_manager"]
      })
    ).toEqual({ ok: false, reason: "self_conflict" });

    expect(
      evaluateNecessaryExpenseReserveTransition({
        action: "attest",
        status: "submitted",
        actorUserId: "pm-1",
        preparedByUserId: "u-1",
        actorRoles: ["contract_director"]
      })
    ).toEqual({ ok: false, reason: "role_forbidden" });

    expect(
      evaluateNecessaryExpenseReserveTransition({
        action: "attest",
        status: "submitted",
        actorUserId: "pm-1",
        preparedByUserId: "u-1",
        actorRoles: ["project_manager"]
      })
    ).toEqual({ ok: true, nextStatus: "attested" });

    expect(
      evaluateNecessaryExpenseReserveTransition({
        action: "confirm",
        status: "attested",
        actorUserId: "fd-1",
        preparedByUserId: "u-1",
        attestedByUserId: null,
        actorRoles: ["finance_director"]
      })
    ).toEqual({ ok: false, reason: "attestation_required" });

    expect(
      evaluateNecessaryExpenseReserveTransition({
        action: "confirm",
        status: "attested",
        actorUserId: "fd-1",
        preparedByUserId: "u-1",
        attestedByUserId: "pm-1",
        actorRoles: ["finance_director"]
      })
    ).toEqual({ ok: true, nextStatus: "confirmed" });

    expect(
      canRunNecessaryExpenseReserveAction({
        action: "confirm",
        status: "attested",
        hasRoleCapability: true,
        allowMissingAttestationActor: true
      })
    ).toBe(true);
  });
});
