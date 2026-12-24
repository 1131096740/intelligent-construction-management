import {
  canReadContractDraftAsDirector,
  canReadDraftRecord,
  draftOwnerOnlyWhere,
  filterVisibleDraftRecords,
  isDraftOwner,
  isDraftStatus,
  withDraftOwnerOnlyWhere
} from "./draft-visibility";

describe("draft-visibility", () => {
  it("detects draft status and ownership", () => {
    expect(isDraftStatus("draft")).toBe(true);
    expect(isDraftStatus("submitted")).toBe(false);
    expect(isDraftStatus("returned", ["draft", "returned"])).toBe(true);
    expect(isDraftStatus(null)).toBe(false);

    expect(isDraftOwner("u1", ["u1"])).toBe(true);
    expect(isDraftOwner("u1", [null, "u2", "u1"])).toBe(true);
    expect(isDraftOwner("u1", ["u2"])).toBe(false);
    expect(isDraftOwner("", ["u1"])).toBe(false);
  });

  it("allows contract_director supervision only, never super_admin", () => {
    expect(canReadContractDraftAsDirector(["contract_director"])).toBe(true);
    expect(canReadContractDraftAsDirector(["super_admin"])).toBe(false);
    expect(canReadContractDraftAsDirector(["chairman", "general_manager"])).toBe(false);
    expect(canReadContractDraftAsDirector(["contract_director", "super_admin"])).toBe(true);
  });

  it("enforces owner-only read for drafts and defers non-drafts", () => {
    expect(
      canReadDraftRecord({
        status: "draft",
        actorUserId: "u1",
        ownerUserIds: ["u1"]
      })
    ).toBe(true);
    expect(
      canReadDraftRecord({
        status: "draft",
        actorUserId: "u2",
        ownerUserIds: ["u1"]
      })
    ).toBe(false);
    expect(
      canReadDraftRecord({
        status: "draft",
        actorUserId: "u2",
        ownerUserIds: ["u1"],
        allowOverride: true
      })
    ).toBe(true);
    expect(
      canReadDraftRecord({
        status: "submitted",
        actorUserId: "u2",
        ownerUserIds: ["u1"]
      })
    ).toBe(true);
  });

  it("filters out other users' drafts from record lists", () => {
    const rows = [
      { id: "1", status: "draft", createdByUserId: "u1" },
      { id: "2", status: "draft", createdByUserId: "u2" },
      { id: "3", status: "submitted", createdByUserId: "u2" }
    ];
    expect(
      filterVisibleDraftRecords(rows, {
        actorUserId: "u1",
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.createdByUserId]
      }).map((row) => row.id)
    ).toEqual(["1", "3"]);
  });

  it("builds Prisma where clauses without overwriting existing OR/AND", () => {
    expect(draftOwnerOnlyWhere("u1")).toEqual({
      OR: [{ status: { not: "draft" } }, { createdByUserId: "u1" }]
    });

    expect(
      draftOwnerOnlyWhere("u1", {
        statusField: "state",
        draftStatuses: ["draft", "returned"],
        ownerFields: ["ownerUserId", "createdByUserId"]
      })
    ).toEqual({
      OR: [
        { state: { notIn: ["draft", "returned"] } },
        { ownerUserId: "u1" },
        { createdByUserId: "u1" }
      ]
    });

    expect(
      withDraftOwnerOnlyWhere(
        { projectId: "p1", OR: [{ keyword: "a" }] },
        "u1"
      )
    ).toEqual({
      projectId: "p1",
      OR: [{ keyword: "a" }],
      AND: [{ OR: [{ status: { not: "draft" } }, { createdByUserId: "u1" }] }]
    });

    expect(
      withDraftOwnerOnlyWhere(
        { AND: [{ projectId: "p1" }] },
        "u1"
      )
    ).toEqual({
      AND: [
        { projectId: "p1" },
        { OR: [{ status: { not: "draft" } }, { createdByUserId: "u1" }] }
      ]
    });
  });
});
