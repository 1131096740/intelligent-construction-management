import type { RoleKey } from "./roles";

export const NECESSARY_EXPENSE_RESERVE_SOURCE_TYPE =
  "project_necessary_expense_reserve_entry" as const;

export const NECESSARY_EXPENSE_RESERVE_REASON_KINDS = Object.freeze([
  "warranty_or_remediation",
  "legal_or_compliance",
  "mandatory_closeout",
  "other_approved_necessary"
] as const);
export type NecessaryExpenseReserveReasonKind =
  (typeof NECESSARY_EXPENSE_RESERVE_REASON_KINDS)[number];

export const NECESSARY_EXPENSE_RESERVE_ENTRY_KINDS = Object.freeze([
  "establish",
  "increase",
  "release",
  "technical_reversal"
] as const);
export type NecessaryExpenseReserveEntryKind =
  (typeof NECESSARY_EXPENSE_RESERVE_ENTRY_KINDS)[number];

export const NECESSARY_EXPENSE_RESERVE_STATUSES = Object.freeze([
  "draft",
  "submitted",
  "attested",
  "confirmed",
  "returned",
  "abandoned"
] as const);
export type NecessaryExpenseReserveStatus =
  (typeof NECESSARY_EXPENSE_RESERVE_STATUSES)[number];

export function isNecessaryExpenseReserveStatus(
  value: unknown
): value is NecessaryExpenseReserveStatus {
  return NECESSARY_EXPENSE_RESERVE_STATUSES.includes(
    value as NecessaryExpenseReserveStatus
  );
}

export const NECESSARY_EXPENSE_RESERVE_TRANSITION_ACTIONS = Object.freeze([
  "submit",
  "attest",
  "confirm",
  "return"
] as const);
export type NecessaryExpenseReserveTransitionAction =
  (typeof NECESSARY_EXPENSE_RESERVE_TRANSITION_ACTIONS)[number];

export const NECESSARY_EXPENSE_RESERVE_WORKFLOW_ACTIONS = Object.freeze([
  "edit",
  "submit",
  "withdraw",
  "abandon",
  "attest",
  "confirm",
  "return"
] as const);
export type NecessaryExpenseReserveWorkflowAction =
  (typeof NECESSARY_EXPENSE_RESERVE_WORKFLOW_ACTIONS)[number];

export type NecessaryExpenseReserveActorField =
  | "preparedByUserId"
  | "submittedByUserId"
  | "attestedByUserId";

export interface NecessaryExpenseReserveTransitionRule {
  readonly fromStatuses: readonly NecessaryExpenseReserveStatus[];
  readonly nextStatus: NecessaryExpenseReserveStatus;
  readonly allowedRoles: readonly RoleKey[];
  readonly requiresOwner: boolean;
  readonly forbidsSelfFrom: readonly NecessaryExpenseReserveActorField[];
  readonly requiresAttestation?: boolean;
}

const RESERVE_PREPARER_ROLES = Object.freeze([
  "finance_accountant",
  "finance_director"
] as const satisfies readonly RoleKey[]);

export const NECESSARY_EXPENSE_RESERVE_TRANSITIONS: Readonly<
  Record<NecessaryExpenseReserveWorkflowAction, NecessaryExpenseReserveTransitionRule>
> = Object.freeze({
  edit: Object.freeze({
    fromStatuses: Object.freeze(["draft", "returned"] as const),
    nextStatus: "draft",
    allowedRoles: RESERVE_PREPARER_ROLES,
    requiresOwner: true,
    forbidsSelfFrom: Object.freeze([] as const)
  }),
  submit: Object.freeze({
    fromStatuses: Object.freeze(["draft", "returned"] as const),
    nextStatus: "submitted",
    allowedRoles: RESERVE_PREPARER_ROLES,
    requiresOwner: false,
    forbidsSelfFrom: Object.freeze([] as const)
  }),
  withdraw: Object.freeze({
    fromStatuses: Object.freeze(["submitted"] as const),
    nextStatus: "draft",
    allowedRoles: RESERVE_PREPARER_ROLES,
    requiresOwner: true,
    forbidsSelfFrom: Object.freeze([] as const)
  }),
  abandon: Object.freeze({
    fromStatuses: Object.freeze(["draft", "returned"] as const),
    nextStatus: "abandoned",
    allowedRoles: RESERVE_PREPARER_ROLES,
    requiresOwner: true,
    forbidsSelfFrom: Object.freeze([] as const)
  }),
  attest: Object.freeze({
    fromStatuses: Object.freeze(["submitted"] as const),
    nextStatus: "attested",
    allowedRoles: Object.freeze(["project_manager"] as const),
    requiresOwner: false,
    forbidsSelfFrom: Object.freeze(["preparedByUserId"] as const)
  }),
  confirm: Object.freeze({
    fromStatuses: Object.freeze(["attested"] as const),
    nextStatus: "confirmed",
    allowedRoles: Object.freeze(["finance_director"] as const),
    requiresOwner: false,
    forbidsSelfFrom: Object.freeze([] as const),
    requiresAttestation: true
  }),
  return: Object.freeze({
    fromStatuses: Object.freeze(["submitted", "attested"] as const),
    nextStatus: "returned",
    allowedRoles: Object.freeze(["finance_director"] as const),
    requiresOwner: false,
    forbidsSelfFrom: Object.freeze([] as const)
  })
});

export type NecessaryExpenseReserveTransitionDenyReason =
  | "role_forbidden"
  | "owner_required"
  | "invalid_status"
  | "attestation_required"
  | "self_conflict";

export interface NecessaryExpenseReserveTransitionEvaluationInput {
  action: NecessaryExpenseReserveWorkflowAction;
  status: string;
  actorUserId?: string | null;
  actorRoles?: readonly RoleKey[];
  hasRoleCapability?: boolean;
  preparedByUserId?: string | null;
  submittedByUserId?: string | null;
  attestedByUserId?: string | null;
  /** UI display fallback when actor/owner IDs are absent; defaults to false (fail-closed). */
  allowUnknownOwner?: boolean;
  /** UI display fallback when attestation actor ID is omitted; defaults to false (fail-closed). */
  allowMissingAttestationActor?: boolean;
}

export type NecessaryExpenseReserveTransitionEvaluation =
  | { ok: true; nextStatus: NecessaryExpenseReserveStatus }
  | { ok: false; reason: NecessaryExpenseReserveTransitionDenyReason };

export function canTransitionNecessaryExpenseReserveStatus(
  action: NecessaryExpenseReserveWorkflowAction,
  status: string
): boolean {
  return NECESSARY_EXPENSE_RESERVE_TRANSITIONS[action].fromStatuses.includes(
    status as NecessaryExpenseReserveStatus
  );
}

export function evaluateNecessaryExpenseReserveTransition(
  input: NecessaryExpenseReserveTransitionEvaluationInput
): NecessaryExpenseReserveTransitionEvaluation {
  const rule = NECESSARY_EXPENSE_RESERVE_TRANSITIONS[input.action];
  const hasRole =
    input.actorRoles !== undefined
      ? rule.allowedRoles.some((role) => input.actorRoles!.includes(role))
      : input.hasRoleCapability === true;
  if (!hasRole) {
    return { ok: false, reason: "role_forbidden" };
  }

  if (rule.requiresOwner) {
    if (input.actorUserId && input.preparedByUserId) {
      if (input.actorUserId !== input.preparedByUserId) {
        return { ok: false, reason: "owner_required" };
      }
    } else if (!input.allowUnknownOwner) {
      return { ok: false, reason: "owner_required" };
    }
  }

  if (!rule.fromStatuses.includes(input.status as NecessaryExpenseReserveStatus)) {
    return { ok: false, reason: "invalid_status" };
  }

  if (rule.requiresAttestation && !input.attestedByUserId) {
    if (!input.allowMissingAttestationActor) {
      return { ok: false, reason: "attestation_required" };
    }
  }

  if (input.actorUserId && rule.forbidsSelfFrom.length > 0) {
    for (const actorField of rule.forbidsSelfFrom) {
      if (input[actorField] && input[actorField] === input.actorUserId) {
        return { ok: false, reason: "self_conflict" };
      }
    }
  }

  return { ok: true, nextStatus: rule.nextStatus };
}

export function canRunNecessaryExpenseReserveAction(
  input: NecessaryExpenseReserveTransitionEvaluationInput
): boolean {
  return evaluateNecessaryExpenseReserveTransition(input).ok;
}

export const NECESSARY_EXPENSE_RESERVE_REASON_LABELS = Object.freeze({
  warranty_or_remediation: "质保、返修或缺陷整改准备",
  legal_or_compliance: "法律、合规或行政事项准备",
  mandatory_closeout: "项目收尾必要支出准备",
  other_approved_necessary: "其他已批准必要准备"
} as const satisfies Readonly<Record<NecessaryExpenseReserveReasonKind, string>>);

export type NecessaryExpenseReserveFundHolderKind =
  | "construction_enterprise"
  | "participating_company";
