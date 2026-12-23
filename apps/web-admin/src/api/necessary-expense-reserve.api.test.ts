import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api-fetch", () => ({ apiFetch: vi.fn() }));

import { apiFetch } from "./api-fetch";
import {
  abandonNecessaryExpenseReserveEntry,
  fetchNecessaryExpenseReserveCapabilities,
  fetchNecessaryExpenseReserveWorkbench,
  saveNecessaryExpenseReserveDraft,
  transitionNecessaryExpenseReserve,
  withdrawNecessaryExpenseReserveEntry
} from "./necessary-expense-reserve.api";

const mockApiFetch = vi.mocked(apiFetch);

function response(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

describe("necessary expense reserve API", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  it("uses the dedicated capability, workbench, draft and transition interface", async () => {
    mockApiFetch.mockImplementation(async () => response({ reserves: [] }));

    await fetchNecessaryExpenseReserveWorkbench("project-1");
    await fetchNecessaryExpenseReserveCapabilities("project-1");
    await saveNecessaryExpenseReserveDraft({ projectId: "project-1" });
    await transitionNecessaryExpenseReserve("entry-1", {
      action: "submit",
      expectedRevision: 1,
      expectedFingerprint: "a".repeat(64),
      idempotencyKey: crypto.randomUUID()
    });

    expect(mockApiFetch).toHaveBeenNthCalledWith(
      1,
      "/necessary-expense-reserves/workbench?projectId=project-1"
    );
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      2,
      "/necessary-expense-reserves/capabilities?projectId=project-1"
    );
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      3,
      "/necessary-expense-reserves/drafts",
      expect.objectContaining({ method: "POST" })
    );
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      4,
      "/necessary-expense-reserves/entries/entry-1/transition",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("forwards optional sort query parameter and preserves enriched workbench fields", async () => {
    mockApiFetch.mockImplementation(async () =>
      response({
        projectId: "project-1",
        projectName: "贵阳示范项目",
        capabilities: {
          read: true,
          prepare: false,
          submit: false,
          attest: false,
          confirm: false,
          return: false
        },
        reserves: [
          {
            id: "res-1",
            businessCode: "NER-2026-001",
            reasonKind: "mandatory_closeout",
            title: "收尾缺陷整改预留",
            fundHolderKind: "construction_enterprise",
            fundHolderId: "holder-1",
            basisKind: "written_evidence",
            basisBusinessIdOrEvidenceSha256: "a".repeat(64),
            basisSummary: "整改通知单",
            projectName: "贵阳示范项目",
            custodianCompanyName: "贵州建工一公司",
            reasonSummary: "竣工验收整改预留",
            createdAt: "2026-12-10T08:00:00.000Z",
            updatedAt: "2026-12-11T09:00:00.000Z",
            entries: [
              {
                id: "entry-1",
                reserveId: "res-1",
                sequenceNo: 1,
                revision: 1,
                entryKind: "establish",
                adjustsEntryId: null,
                amountCents: "5000000",
                occurredAt: "2026-12-10",
                reason: "竣工验收整改预留",
                evidenceLevel: "A",
                evidenceFileId: "file-1",
                evidenceSha256: "a".repeat(64),
                status: "confirmed",
                fingerprint: "fp-1",
                preparedByUserId: "uuid-user-1",
                preparedByName: "张会计",
                submittedByUserId: "uuid-user-1",
                attestedByUserId: "uuid-user-2",
                confirmedByUserId: "uuid-user-3",
                confirmedAt: "2026-12-11T09:00:00.000Z",
                returnReason: null,
                createdAt: "2026-12-10T08:00:00.000Z",
                updatedAt: "2026-12-11T09:00:00.000Z",
                projectName: "贵阳示范项目",
                custodianCompanyName: "贵州建工一公司",
                reasonSummary: "竣工验收整改预留",
                replacements: []
              }
            ]
          }
        ]
      })
    );

    const result = await fetchNecessaryExpenseReserveWorkbench(
      "project-1",
      undefined,
      "createdAt:desc"
    );

    expect(mockApiFetch).toHaveBeenCalledWith(
      "/necessary-expense-reserves/workbench?projectId=project-1&sort=createdAt%3Adesc"
    );
    expect(result.reserves[0]?.entries[0]?.preparedByName).toBe("张会计");
    expect(result.reserves[0]?.custodianCompanyName).toBe("贵州建工一公司");
  });

  it("calls withdraw and abandon endpoints for reserve entries", async () => {
    mockApiFetch.mockImplementation(async () => response({ id: "entry-1", status: "draft" }));
    const withdrawKey = crypto.randomUUID();
    const abandonKey = crypto.randomUUID();

    await withdrawNecessaryExpenseReserveEntry("entry-1", {
      expectedRevision: 1,
      expectedFingerprint: "a".repeat(64),
      idempotencyKey: withdrawKey,
      reason: "核对金额"
    });
    await abandonNecessaryExpenseReserveEntry("entry-1", {
      expectedRevision: 1,
      expectedFingerprint: "a".repeat(64),
      idempotencyKey: abandonKey
    });

    expect(mockApiFetch).toHaveBeenNthCalledWith(
      1,
      "/necessary-expense-reserves/entries/entry-1/withdraw",
      expect.objectContaining({ method: "POST" })
    );
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      2,
      "/necessary-expense-reserves/entries/entry-1/abandon",
      expect.objectContaining({ method: "POST" })
    );
  });
});
