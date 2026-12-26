import { describe, expect, it } from "vitest";

import type { ProjectFundDisputeEntryReadModel } from "../../api/project-fund-dispute.api";
import {
  projectFundDisputeActions,
  projectFundDisputeStatusLabels
} from "./project-fund-dispute.state";

const entry = (
  status: ProjectFundDisputeEntryReadModel["status"],
  overrides: Partial<ProjectFundDisputeEntryReadModel> = {}
) => ({
  status,
  ...overrides
}) as ProjectFundDisputeEntryReadModel;
const all = { read: true, prepare: true, submit: true, attest: true, confirm: true, return: true };

describe("project fund dispute workbench state", () => {
  it("requires independent attestation before finance confirmation", () => {
    expect(projectFundDisputeActions(entry("submitted"), all)).toEqual(
      expect.objectContaining({ attest: true, confirm: false, return: true })
    );
    expect(projectFundDisputeActions(entry("attested"), all)).toEqual(
      expect.objectContaining({ attest: false, confirm: true, return: true, withdraw: false })
    );
  });

  it("gates withdraw and abandon by status and preparer ownership and maps abandoned/cancelled labels", () => {
    expect(
      projectFundDisputeActions(
        entry("submitted", { preparedByUserId: "u-1", canWithdraw: true, canAbandon: false }),
        all,
        "u-1"
      )
    ).toEqual(expect.objectContaining({ withdraw: true, abandon: false }));
    expect(
      projectFundDisputeActions(
        entry("submitted", { preparedByUserId: "u-1", canWithdraw: false, canAbandon: false }),
        all,
        "u-2"
      )
    ).toEqual(expect.objectContaining({ withdraw: false, abandon: false }));
    expect(
      projectFundDisputeActions(
        entry("draft", { preparedByUserId: "u-1", canWithdraw: false, canAbandon: true }),
        all,
        "u-1"
      )
    ).toEqual(expect.objectContaining({ edit: true, submit: true, abandon: true, withdraw: false }));
    expect(projectFundDisputeActions(entry("abandoned"), all)).toEqual({
      edit: false,
      submit: false,
      withdraw: false,
      abandon: false,
      attest: false,
      confirm: false,
      return: false
    });
    expect(projectFundDisputeStatusLabels.abandoned).toBe("已放弃");
    expect(projectFundDisputeStatusLabels.cancelled).toBe("已取消");
  });

  it("enforces authoritative shared-domain owner and self-conflict rules", () => {
    expect(
      projectFundDisputeActions(
        entry("submitted", { preparedByUserId: "u-1", submittedByUserId: "u-1" }),
        all,
        "u-1"
      )
    ).toEqual(expect.objectContaining({ attest: false, withdraw: true }));
    expect(
      projectFundDisputeActions(
        entry("attested", { preparedByUserId: "u-1", attestedByUserId: "u-2" }),
        all,
        "u-2"
      )
    ).toEqual(expect.objectContaining({ confirm: false }));
    expect(
      projectFundDisputeActions(
        entry("draft", { preparedByUserId: "u-1" }),
        all,
        "u-2"
      )
    ).toEqual(expect.objectContaining({ edit: false, abandon: false, submit: true }));
  });
});
