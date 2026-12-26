import { describe, expect, it } from "vitest";

import type { NecessaryExpenseReserveEntryReadModel } from "../../api/necessary-expense-reserve.api";
import {
  necessaryExpenseReserveActions,
  necessaryExpenseReserveStatusLabels
} from "./necessary-expense-reserve.state";

const entry = (
  status: NecessaryExpenseReserveEntryReadModel["status"],
  overrides: Partial<NecessaryExpenseReserveEntryReadModel> = {}
) => ({
  status,
  ...overrides
}) as NecessaryExpenseReserveEntryReadModel;
const all = { read: true, prepare: true, submit: true, attest: true, confirm: true, return: true };

describe("necessary expense reserve workbench state", () => {
  it("requires project-manager attestation before finance confirmation", () => {
    expect(necessaryExpenseReserveActions(entry("submitted"), all)).toEqual(
      expect.objectContaining({ attest: true, confirm: false, return: true })
    );
    expect(necessaryExpenseReserveActions(entry("attested"), all)).toEqual(
      expect.objectContaining({ attest: false, confirm: true, return: true, withdraw: false })
    );
  });

  it("gates withdraw and abandon by status and preparer ownership and maps abandoned/cancelled labels", () => {
    expect(
      necessaryExpenseReserveActions(
        entry("submitted", { preparedByUserId: "u-1", canWithdraw: true, canAbandon: false }),
        all,
        "u-1"
      )
    ).toEqual(expect.objectContaining({ withdraw: true, abandon: false }));
    expect(
      necessaryExpenseReserveActions(
        entry("submitted", { preparedByUserId: "u-1", canWithdraw: false, canAbandon: false }),
        all,
        "u-2"
      )
    ).toEqual(expect.objectContaining({ withdraw: false, abandon: false }));
    expect(
      necessaryExpenseReserveActions(
        entry("draft", { preparedByUserId: "u-1", canWithdraw: false, canAbandon: true }),
        all,
        "u-1"
      )
    ).toEqual(expect.objectContaining({ edit: true, submit: true, abandon: true, withdraw: false }));
    expect(necessaryExpenseReserveActions(entry("abandoned"), all)).toEqual({
      edit: false,
      submit: false,
      withdraw: false,
      abandon: false,
      attest: false,
      confirm: false,
      return: false
    });
    expect(necessaryExpenseReserveStatusLabels.abandoned).toBe("已放弃");
    expect(necessaryExpenseReserveStatusLabels.cancelled).toBe("已取消");
  });

  it("enforces authoritative shared-domain owner and self-conflict rules", () => {
    expect(
      necessaryExpenseReserveActions(
        entry("submitted", { preparedByUserId: "u-1" }),
        all,
        "u-1"
      )
    ).toEqual(expect.objectContaining({ attest: false, withdraw: true }));
    expect(
      necessaryExpenseReserveActions(
        entry("draft", { preparedByUserId: "u-1" }),
        all,
        "u-2"
      )
    ).toEqual(expect.objectContaining({ edit: false, abandon: false, submit: true }));
  });
});
