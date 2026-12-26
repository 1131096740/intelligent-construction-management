import { describe, expect, it } from "vitest";
import {
  TEMPORARY_CONTRACT_ADVANCE_STATUSES,
  TEMPORARY_CONTRACT_ADVANCE_STATUS_LABELS,
  normalizeTemporaryAdvanceCounterpartyName
} from "./temporary-contract-advance";

describe("temporary contract advance domain contract", () => {
  it("includes draft status and provides a Chinese label for every status", () => {
    expect(TEMPORARY_CONTRACT_ADVANCE_STATUSES).toContain("draft");
    expect(TEMPORARY_CONTRACT_ADVANCE_STATUS_LABELS.draft).toBe("草稿");
    for (const status of TEMPORARY_CONTRACT_ADVANCE_STATUSES) {
      expect(TEMPORARY_CONTRACT_ADVANCE_STATUS_LABELS[status]).toBeTruthy();
    }
  });

  it("normalizes counterparty names consistently", () => {
    expect(normalizeTemporaryAdvanceCounterpartyName("  abc　公司 ")).toBe("ABC公司");
  });
});
