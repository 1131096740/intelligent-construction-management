import { ConflictException } from "@nestjs/common";

export const SIX_STATE_REVIEW_STATUSES = [
  "draft",
  "pending_review",
  "returned",
  "confirmed",
  "cancelled",
  "reversed"
] as const;

export type SixStateReviewStatus = (typeof SIX_STATE_REVIEW_STATUSES)[number];

export const SIX_STATE_REVIEW_ACTIONS = [
  "confirm",
  "return",
  "withdraw",
  "edit_draft",
  "resubmit",
  "cancel",
  "reverse"
] as const;

export type SixStateReviewAction = (typeof SIX_STATE_REVIEW_ACTIONS)[number];

export const SIX_STATE_REVIEW_TRANSITIONS: Readonly<
  Record<SixStateReviewStatus, Readonly<Partial<Record<SixStateReviewAction, SixStateReviewStatus>>>>
> = {
  draft: {
    edit_draft: "draft",
    resubmit: "pending_review",
    cancel: "cancelled"
  },
  pending_review: {
    confirm: "confirmed",
    return: "returned",
    withdraw: "draft"
  },
  returned: {
    resubmit: "pending_review",
    cancel: "cancelled"
  },
  confirmed: {
    reverse: "reversed"
  },
  cancelled: {},
  reversed: {}
};

export const CLEARED_SIX_STATE_RETURN_FIELDS = {
  returnedAt: null,
  returnedByUserId: null,
  returnReason: null
} as const;

export type SixStateReviewRejectionMessage = string | ((currentState: string) => string);

const SIX_STATE_REVIEW_STATUS_SET: ReadonlySet<string> = new Set(SIX_STATE_REVIEW_STATUSES);

export function isSixStateReviewStatus(value: unknown): value is SixStateReviewStatus {
  return typeof value === "string" && SIX_STATE_REVIEW_STATUS_SET.has(value);
}

export function initialSixStateReviewStatus(options?: {
  saveAsDraft?: boolean;
  directConfirm?: boolean;
}): SixStateReviewStatus {
  if (options?.saveAsDraft) {
    return "draft";
  }
  if (options?.directConfirm) {
    return "confirmed";
  }
  return "pending_review";
}

export function canSixStateReviewTransition(
  state: string,
  action: SixStateReviewAction
): boolean {
  if (!isSixStateReviewStatus(state)) {
    return false;
  }
  return SIX_STATE_REVIEW_TRANSITIONS[state][action] !== undefined;
}

export function sixStateReviewStateAfterAction(
  state: string,
  action: SixStateReviewAction,
  rejectionMessageOrResolver: SixStateReviewRejectionMessage
): SixStateReviewStatus {
  if (isSixStateReviewStatus(state)) {
    const next = SIX_STATE_REVIEW_TRANSITIONS[state][action];
    if (next !== undefined) {
      return next;
    }
  }
  const message =
    typeof rejectionMessageOrResolver === "function"
      ? rejectionMessageOrResolver(state)
      : rejectionMessageOrResolver;
  throw new ConflictException(message);
}
