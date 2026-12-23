import { BadRequestException } from "@nestjs/common";
import { normalizeFundReviewCommand } from "./fund-account-receipt";

describe("fund-account-receipt withdraw optional reviewNote", () => {
  it("allows omitting reviewNote on withdraw while keeping it required on approve and reject", () => {
    const withdrawn = normalizeFundReviewCommand(
      "reg-1",
      {
        idempotencyKey: "idem-1",
        expectedApprovalInstanceId: "round-1"
      },
      "withdraw"
    );
    expect(withdrawn.reviewNote).toBe("");

    expect(() =>
      normalizeFundReviewCommand(
        "reg-1",
        {
          idempotencyKey: "idem-2",
          expectedApprovalInstanceId: "round-1"
        },
        "approve"
      )
    ).toThrow(BadRequestException);

    expect(() =>
      normalizeFundReviewCommand(
        "reg-1",
        {
          idempotencyKey: "idem-3",
          expectedApprovalInstanceId: "round-1"
        },
        "reject"
      )
    ).toThrow(BadRequestException);
  });
});
