import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  USER_FORM_DRAFT_FORM_KEYS,
  USER_FORM_DRAFT_FORM_LABELS,
  USER_FORM_DRAFT_REVISION_CONFLICT_CODE,
  USER_FORM_DRAFT_TARGET_PATHS,
  UserFormDraftConflictError,
  broadcastUserFormDraftSync,
  buildUserFormDraftRoutePath,
  createUserFormDraft,
  deleteUserFormDraft,
  fetchUserFormDraft,
  isUserFormDraftConflictError,
  isUserFormDraftFormKey,
  listUserFormDrafts,
  stripSensitiveDraftFields,
  updateUserFormDraft,
  type UserFormDraftDetail
} from "./user-form-draft.api";

vi.mock("./api-fetch", () => ({ apiFetch: vi.fn() }));
import { apiFetch } from "./api-fetch";

const mockApiFetch = vi.mocked(apiFetch);

function sampleDraft(overrides: Partial<UserFormDraftDetail> = {}): UserFormDraftDetail {
  return {
    id: "draft-1",
    formKey: "fund_cash_return",
    schemaVersion: 1,
    revision: 1,
    title: "示例项目 · 项目现金回流",
    amountText: "¥50,000.00",
    projectId: "proj-1",
    scopeKey: "acct-1",
    attachmentCount: 1,
    createdAt: "2026-12-11T08:00:00.000Z",
    updatedAt: "2026-12-11T08:15:00.000Z",
    payload: { amountYuan: "50000.00", remark: "测试备注" },
    attachments: [
      {
        id: "att-1",
        slotKey: "evidence",
        fileId: "file-1",
        originalName: "receipt.pdf",
        sizeBytes: 2048,
        mimeType: "application/pdf",
        createdAt: "2026-12-11T08:10:00.000Z"
      }
    ],
    ...overrides
  };
}

describe("user-form-draft API", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("recursively strips password/passwd fields case-insensitively without mutating input", () => {
    const original = {
      projectId: "proj-1",
      password: "secret",
      confirmationPassword: "secret",
      currentPasswd: "secret",
      USER_PASSWORD_CONFIRM: "secret",
      pwd: "secret",
      user_pwd: "secret",
      confirmPwd: "secret",
      nested: {
        keep: "ok",
        adminPasswd: "secret",
        items: [
          { amount: "100", submitPassword: "secret" },
          { note: "clean", deep: { passWordHash: "secret", label: "valid" } }
        ]
      }
    };

    const cleaned = stripSensitiveDraftFields(original);

    expect(cleaned).toEqual({
      projectId: "proj-1",
      nested: {
        keep: "ok",
        items: [
          { amount: "100" },
          { note: "clean", deep: { label: "valid" } }
        ]
      }
    });
    expect(original.password).toBe("secret");
  });

  it("uses exact routes, query encoding and strips sensitive fields on create/update", async () => {
    const created = sampleDraft();
    const updated = sampleDraft({ revision: 2 });

    mockApiFetch
      .mockResolvedValueOnce(Response.json({ items: [created] }))
      .mockResolvedValueOnce(Response.json(created))
      .mockResolvedValueOnce(Response.json(created, { status: 201 }))
      .mockResolvedValueOnce(Response.json(updated))
      .mockResolvedValueOnce(Response.json({ deleted: true, id: "draft/1" }));

    await expect(
      listUserFormDrafts({ formKey: "fund_cash_return", scopeKey: "acct/1 & test" })
    ).resolves.toEqual({ items: [created] });
    await expect(fetchUserFormDraft("draft/1")).resolves.toEqual(created);
    await expect(
      createUserFormDraft({
        formKey: "fund_cash_return",
        schemaVersion: 1,
        title: created.title,
        amountText: created.amountText,
        projectId: created.projectId,
        scopeKey: created.scopeKey,
        payload: {
          amountYuan: "50000.00",
          confirmationPassword: "must-not-leave-browser",
          nested: { currentPasswd: "nope", keep: true }
        },
        attachments: [{ slotKey: "evidence", fileId: "file-1" }]
      })
    ).resolves.toEqual(created);
    await expect(
      updateUserFormDraft("draft/1", {
        expectedRevision: 1,
        title: "更新标题",
        payload: { remark: "新备注", password: "nope" }
      })
    ).resolves.toEqual(updated);
    await expect(deleteUserFormDraft("draft/1")).resolves.toEqual({
      deleted: true,
      id: "draft/1"
    });

    expect(mockApiFetch.mock.calls.map(([path, init]) => [path, init?.method ?? "GET"])).toEqual([
      ["/user-form-drafts?formKey=fund_cash_return&scopeKey=acct%2F1+%26+test", "GET"],
      ["/user-form-drafts/draft%2F1", "GET"],
      ["/user-form-drafts", "POST"],
      ["/user-form-drafts/draft%2F1", "PATCH"],
      ["/user-form-drafts/draft%2F1", "DELETE"]
    ]);

    const postBody = JSON.parse(String(mockApiFetch.mock.calls[2][1]?.body)) as Record<string, unknown>;
    expect(postBody.payload).toEqual({
      amountYuan: "50000.00",
      nested: { keep: true }
    });
    const patchBody = JSON.parse(String(mockApiFetch.mock.calls[3][1]?.body)) as Record<string, unknown>;
    expect(patchBody).toEqual({
      expectedRevision: 1,
      title: "更新标题",
      payload: { remark: "新备注" }
    });
  });

  it("throws UserFormDraftConflictError with latestDraft on 409 revision conflict", async () => {
    const latest = sampleDraft({ revision: 3, title: "另一标签页保存的草稿" });
    mockApiFetch.mockResolvedValueOnce(
      Response.json(
        {
          statusCode: 409,
          code: USER_FORM_DRAFT_REVISION_CONFLICT_CODE,
          message: "该草稿已在其他页面更新，请刷新加载最新草稿或确认覆盖。",
          latestDraft: latest
        },
        { status: 409 }
      )
    );

    let caught: unknown;
    try {
      await updateUserFormDraft("draft-1", { expectedRevision: 1, title: "旧内容" });
    } catch (error) {
      caught = error;
    }

    expect(isUserFormDraftConflictError(caught)).toBe(true);
    expect(caught).toBeInstanceOf(UserFormDraftConflictError);
    const conflictError = caught as UserFormDraftConflictError;
    expect(conflictError.status).toBe(409);
    expect(conflictError.code).toBe(USER_FORM_DRAFT_REVISION_CONFLICT_CODE);
    expect(conflictError.message).toBe("该草稿已在其他页面更新，请刷新加载最新草稿或确认覆盖。");
    expect(conflictError.latestDraft).toEqual(latest);
  });

  it("formats non-409 validation and server errors cleanly", async () => {
    mockApiFetch
      .mockResolvedValueOnce(
        Response.json({ message: ["草稿标题不能为空", "附件不可用"] }, { status: 400 })
      )
      .mockResolvedValueOnce(
        Response.json({ message: "Internal server error" }, { status: 500 })
      );

    await expect(
      createUserFormDraft({ formKey: "payment_request", title: "", payload: {} })
    ).rejects.toThrow("草稿标题不能为空；附件不可用");
    await expect(fetchUserFormDraft("draft-500")).rejects.toThrow(
      "系统暂时无法完成操作，请稍后重试或联系管理员。"
    );
  });

  it("builds draft deep-link paths for all 15 formKeys and degrades safely when BroadcastChannel is unavailable", () => {
    expect(USER_FORM_DRAFT_FORM_KEYS).toHaveLength(15);
    for (const key of USER_FORM_DRAFT_FORM_KEYS) {
      expect(isUserFormDraftFormKey(key)).toBe(true);
      expect(USER_FORM_DRAFT_FORM_LABELS[key]).toBeTruthy();
      expect(USER_FORM_DRAFT_TARGET_PATHS[key]).toBeTruthy();
    }
    expect(buildUserFormDraftRoutePath("fund_cash_return", "d-1")).toBe(
      "/资金账户/项目现金回流/新建?draftId=d-1"
    );
    expect(buildUserFormDraftRoutePath("temporary_contract_advance", "d-2")).toBe(
      "/待补合同暂付款?draftId=d-2"
    );
    expect(buildUserFormDraftRoutePath("project_fund_plan", "d-3")).toBe(
      "/项目资金计划/新建?draftId=d-3"
    );
    expect(buildUserFormDraftRoutePath("company_pool_receipt", "d-4")).toBe(
      "/资金账户/统筹资金入账/新建?draftId=d-4"
    );
    expect(buildUserFormDraftRoutePath("principal_repayment_backfill", "d-5")).toBe(
      "/资金账户/已归还本金补录/新建?draftId=d-5"
    );
    expect(buildUserFormDraftRoutePath("bank_fee", "d-6")).toBe(
      "/资金账户/银行扣费/新建?draftId=d-6"
    );
    expect(buildUserFormDraftRoutePath("contract_legacy_debt_offset", "d-7")).toBe(
      "/合同管理/老项目旧欠抵扣/新建?draftId=d-7"
    );
    expect(buildUserFormDraftRoutePath("outbound_loan", "d-8")).toBe(
      "/借款总台账/对外出借/新建?draftId=d-8"
    );
    expect(buildUserFormDraftRoutePath("outbound_loan_repayment", "d-9")).toBe(
      "/借款总台账/收回本金/新建?draftId=d-9"
    );
    expect(buildUserFormDraftRoutePath("outbound_loan_backfill", "d-10")).toBe(
      "/借款总台账/补录已出借/新建?draftId=d-10"
    );
    expect(buildUserFormDraftRoutePath("loan_bilateral_offset", "d-11")).toBe(
      "/借款总台账/双向互抵/新建?draftId=d-11"
    );

    vi.stubGlobal("BroadcastChannel", undefined);
    expect(
      broadcastUserFormDraftSync({
        type: "deleted",
        draftId: "d-1",
        formKey: "fund_cash_return",
        revision: 2,
        senderId: "s-1"
      })
    ).toBe(false);
  });
});
