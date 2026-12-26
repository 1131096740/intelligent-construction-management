import { ConflictException } from "@nestjs/common";
import {
  CLEARED_SIX_STATE_RETURN_FIELDS,
  SIX_STATE_REVIEW_ACTIONS,
  SIX_STATE_REVIEW_STATUSES,
  SIX_STATE_REVIEW_TRANSITIONS,
  canSixStateReviewTransition,
  initialSixStateReviewStatus,
  isSixStateReviewStatus,
  sixStateReviewStateAfterAction,
  type SixStateReviewAction,
  type SixStateReviewStatus
} from "./six-state-review-lifecycle";

describe("six-state-review-lifecycle", () => {
  it("resolves initial status for draft, directConfirm, and default pending_review", () => {
    expect(initialSixStateReviewStatus()).toBe("pending_review");
    expect(initialSixStateReviewStatus({})).toBe("pending_review");
    expect(initialSixStateReviewStatus({ saveAsDraft: false, directConfirm: false })).toBe("pending_review");
    expect(initialSixStateReviewStatus({ saveAsDraft: true })).toBe("draft");
    expect(initialSixStateReviewStatus({ saveAsDraft: true, directConfirm: true })).toBe("draft");
    expect(initialSixStateReviewStatus({ directConfirm: true })).toBe("confirmed");
  });

  it("identifies valid six-state statuses with runtime guard", () => {
    for (const status of SIX_STATE_REVIEW_STATUSES) {
      expect(isSixStateReviewStatus(status)).toBe(true);
    }
    expect(isSixStateReviewStatus("unknown")).toBe(false);
    expect(isSixStateReviewStatus("")).toBe(false);
    expect(isSixStateReviewStatus(null)).toBe(false);
    expect(isSixStateReviewStatus(undefined)).toBe(false);
    expect(isSixStateReviewStatus(123)).toBe(false);
  });

  it("exhaustively enforces the 6x7 transition matrix", () => {
    const expectedAllowed: Record<SixStateReviewStatus, Partial<Record<SixStateReviewAction, SixStateReviewStatus>>> = {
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

    expect(SIX_STATE_REVIEW_TRANSITIONS).toEqual(expectedAllowed);

    for (const status of SIX_STATE_REVIEW_STATUSES) {
      for (const action of SIX_STATE_REVIEW_ACTIONS) {
        const expectedNext = expectedAllowed[status][action];
        if (expectedNext) {
          expect(canSixStateReviewTransition(status, action)).toBe(true);
          expect(
            sixStateReviewStateAfterAction(status, action, "不允许的状态转换")
          ).toBe(expectedNext);
        } else {
          expect(canSixStateReviewTransition(status, action)).toBe(false);
          expect(() =>
            sixStateReviewStateAfterAction(status, action, "不允许的状态转换")
          ).toThrow(ConflictException);
          expect(() =>
            sixStateReviewStateAfterAction(status, action, "不允许的状态转换")
          ).toThrow("不允许的状态转换");
        }
      }
    }
  });

  it("supports per-state rejection message resolver and rejects unknown states", () => {
    const resolver = (currentState: string) =>
      currentState === "reversed"
        ? "该单据已冲销，请勿重复操作"
        : `当前状态(${currentState})不允许操作`;

    expect(() =>
      sixStateReviewStateAfterAction("reversed", "reverse", resolver)
    ).toThrow(new ConflictException("该单据已冲销，请勿重复操作"));

    expect(() =>
      sixStateReviewStateAfterAction("draft", "reverse", resolver)
    ).toThrow(new ConflictException("当前状态(draft)不允许操作"));

    expect(canSixStateReviewTransition("unexpected_status", "confirm")).toBe(false);
    expect(() =>
      sixStateReviewStateAfterAction("unexpected_status", "confirm", resolver)
    ).toThrow(new ConflictException("当前状态(unexpected_status)不允许操作"));
  });

  it("exposes cleared return metadata fields for resubmit", () => {
    expect(CLEARED_SIX_STATE_RETURN_FIELDS).toEqual({
      returnedAt: null,
      returnedByUserId: null,
      returnReason: null
    });
  });
});
