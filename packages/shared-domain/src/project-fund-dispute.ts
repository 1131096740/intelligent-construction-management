import type { RoleKey } from "./roles";

export const PROJECT_FUND_DISPUTE_SOURCE_TYPE =
  "project_fund_dispute_entry" as const;

export const PROJECT_FUND_DISPUTE_KINDS = Object.freeze([
  "upstream",
  "downstream",
  "inter_subject",
  "external_restriction"
] as const);
export type ProjectFundDisputeKind =
  (typeof PROJECT_FUND_DISPUTE_KINDS)[number];

export const PROJECT_FUND_DISPUTE_ENTRY_KINDS = Object.freeze([
  "establish",
  "increase",
  "release",
  "technical_reversal"
] as const);
export type ProjectFundDisputeEntryKind =
  (typeof PROJECT_FUND_DISPUTE_ENTRY_KINDS)[number];

export const PROJECT_FUND_DISPUTE_STATUSES = Object.freeze([
  "draft",
  "submitted",
  "attested",
  "confirmed",
  "returned",
  "abandoned"
] as const);
export type ProjectFundDisputeStatus =
  (typeof PROJECT_FUND_DISPUTE_STATUSES)[number];

export function isProjectFundDisputeStatus(
  value: unknown
): value is ProjectFundDisputeStatus {
  return PROJECT_FUND_DISPUTE_STATUSES.includes(
    value as ProjectFundDisputeStatus
  );
}

export const PROJECT_FUND_DISPUTE_TRANSITION_ACTIONS = Object.freeze([
  "submit",
  "attest",
  "confirm",
  "return"
] as const);
export type ProjectFundDisputeTransitionAction =
  (typeof PROJECT_FUND_DISPUTE_TRANSITION_ACTIONS)[number];

export const PROJECT_FUND_DISPUTE_WORKFLOW_ACTIONS = Object.freeze([
  "edit",
  "submit",
  "withdraw",
  "abandon",
  "attest",
  "confirm",
  "return"
] as const);
export type ProjectFundDisputeWorkflowAction =
  (typeof PROJECT_FUND_DISPUTE_WORKFLOW_ACTIONS)[number];

export type ProjectFundDisputeActorField =
  | "preparedByUserId"
  | "submittedByUserId"
  | "attestedByUserId";

export interface ProjectFundDisputeTransitionRule {
  readonly fromStatuses: readonly ProjectFundDisputeStatus[];
  readonly nextStatus: ProjectFundDisputeStatus;
  readonly allowedRoles: readonly RoleKey[];
  readonly requiresOwner: boolean;
  readonly forbidsSelfFrom: readonly ProjectFundDisputeActorField[];
  readonly requiresAttestation?: boolean;
}

const DISPUTE_PREPARER_ROLES = Object.freeze([
  "contract_staff",
  "contract_director",
  "finance_accountant",
  "finance_director"
] as const satisfies readonly RoleKey[]);

export const PROJECT_FUND_DISPUTE_TRANSITIONS: Readonly<
  Record<ProjectFundDisputeWorkflowAction, ProjectFundDisputeTransitionRule>
> = Object.freeze({
  edit: Object.freeze({
    fromStatuses: Object.freeze(["draft", "returned"] as const),
    nextStatus: "draft",
    allowedRoles: DISPUTE_PREPARER_ROLES,
    requiresOwner: true,
    forbidsSelfFrom: Object.freeze([] as const)
  }),
  submit: Object.freeze({
    fromStatuses: Object.freeze(["draft", "returned"] as const),
    nextStatus: "submitted",
    allowedRoles: DISPUTE_PREPARER_ROLES,
    requiresOwner: false,
    forbidsSelfFrom: Object.freeze([] as const)
  }),
  withdraw: Object.freeze({
    fromStatuses: Object.freeze(["submitted"] as const),
    nextStatus: "draft",
    allowedRoles: DISPUTE_PREPARER_ROLES,
    requiresOwner: true,
    forbidsSelfFrom: Object.freeze([] as const)
  }),
  abandon: Object.freeze({
    fromStatuses: Object.freeze(["draft", "returned"] as const),
    nextStatus: "abandoned",
    allowedRoles: DISPUTE_PREPARER_ROLES,
    requiresOwner: true,
    forbidsSelfFrom: Object.freeze([] as const)
  }),
  attest: Object.freeze({
    fromStatuses: Object.freeze(["submitted"] as const),
    nextStatus: "attested",
    allowedRoles: Object.freeze(["project_manager", "contract_director"] as const),
    requiresOwner: false,
    forbidsSelfFrom: Object.freeze(["preparedByUserId", "submittedByUserId"] as const)
  }),
  confirm: Object.freeze({
    fromStatuses: Object.freeze(["attested"] as const),
    nextStatus: "confirmed",
    allowedRoles: Object.freeze(["finance_director"] as const),
    requiresOwner: false,
    forbidsSelfFrom: Object.freeze([
      "preparedByUserId",
      "submittedByUserId",
      "attestedByUserId"
    ] as const),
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

export type ProjectFundDisputeTransitionDenyReason =
  | "role_forbidden"
  | "owner_required"
  | "invalid_status"
  | "attestation_required"
  | "self_conflict";

export interface ProjectFundDisputeTransitionEvaluationInput {
  action: ProjectFundDisputeWorkflowAction;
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

export type ProjectFundDisputeTransitionEvaluation =
  | { ok: true; nextStatus: ProjectFundDisputeStatus }
  | { ok: false; reason: ProjectFundDisputeTransitionDenyReason };

export function canTransitionProjectFundDisputeStatus(
  action: ProjectFundDisputeWorkflowAction,
  status: string
): boolean {
  return PROJECT_FUND_DISPUTE_TRANSITIONS[action].fromStatuses.includes(
    status as ProjectFundDisputeStatus
  );
}

export function evaluateProjectFundDisputeTransition(
  input: ProjectFundDisputeTransitionEvaluationInput
): ProjectFundDisputeTransitionEvaluation {
  const rule = PROJECT_FUND_DISPUTE_TRANSITIONS[input.action];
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

  if (!rule.fromStatuses.includes(input.status as ProjectFundDisputeStatus)) {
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

export function canRunProjectFundDisputeAction(
  input: ProjectFundDisputeTransitionEvaluationInput
): boolean {
  return evaluateProjectFundDisputeTransition(input).ok;
}

export const PROJECT_FUND_DISPUTE_KIND_LABELS = Object.freeze({
  upstream: "上游已收项目资金争议",
  downstream: "下游已持有项目资金争议",
  inter_subject: "施工企业与参与公司资金归属争议",
  external_restriction: "司法、行政或其他外部限制"
} as const satisfies Readonly<Record<ProjectFundDisputeKind, string>>);

export type ProjectFundDisputeFundHolderKind =
  | "construction_enterprise"
  | "participating_company";
