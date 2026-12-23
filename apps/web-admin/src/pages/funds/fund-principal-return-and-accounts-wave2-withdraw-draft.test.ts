import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runPrincipalReturnCommand } from "./principal-return-command";
import { withdrawFundCorrection } from "../../api/fund-account.api";

const apiFetchMock = vi.fn();
vi.mock("../../api/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args)
}));

function stubBrowserStorage() {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear()
  });
  vi.stubGlobal("navigator", {
    locks: {
      request: async (_name: string, _opts: unknown, cb: () => Promise<unknown>) => cb()
    }
  });
  return storage;
}

describe("Wave 2: PrincipalReturn draft/withdraw/abandon & FundAccounts withdraw modal alignment", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
    stubBrowserStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("runPrincipalReturnCommand authorizes edit_draft, resubmit, and abandon actions against server capabilities", async () => {
    const baseModel = {
      payableScopeKeys: [],
      items: [
        {
          sourceKind: "advance_receipt",
          sourceId: "src-1",
          contributorName: "张老板",
          projectId: null,
          projectName: null,
          principalYuan: "10000.0000",
          paidYuan: "0.0000",
          reservedYuan: "0.0000",
          availableYuan: "10000.0000",
          canApply: true,
          applications: [
            {
              id: "app-1",
              status: "draft",
              requestedYuan: "5000.0000",
              approvedYuan: null,
              paidYuan: "0.0000",
              reason: "归还垫资",
              revision: 2,
              approvalInstanceId: null,
              canApprove: false,
              approvalDuties: [],
              canWithdraw: false,
              canEditDraft: true,
              canResubmit: true,
              canAbandon: true,
              canReduce: false,
              canPay: false,
              payments: []
            }
          ]
        }
      ]
    };

    for (const action of ["edit_draft", "resubmit", "abandon"] as const) {
      stubBrowserStorage();
      apiFetchMock.mockReset();
      apiFetchMock
        .mockResolvedValueOnce({ ok: true, json: async () => baseModel })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            status: "recorded",
            idempotencyKey: `key-${action}`,
            applicationId: "app-1"
          })
        });

      const res = await runPrincipalReturnCommand(
        "cd-1",
        {
          idempotencyKey: `key-${action}`,
          kind: "act",
          applicationId: "app-1",
          requiresPassword: false,
          input: {
            action,
            expectedRevision: 2,
            ...(action !== "abandon" ? { amountYuan: "4000.0000", reason: "更新说明" } : {})
          }
        },
        "new",
        () => true
      );

      expect(res).toEqual({ kind: "recorded" });
    }
  });

  it("FundPrincipalReturns supports optional withdraw reason without password and exposes draft edit/resubmit/abandon UI", () => {
    const source = readFileSync(resolve(__dirname, "FundPrincipalReturns.vue"), "utf8");

    expect(source).toContain('draft: "草稿"');
    expect(source).toContain('abandoned: "已放弃"');
    expect(source).toContain("编辑草稿 / 重提");
    expect(source).toContain("仅保存草稿");
    expect(source).toContain("保存并重新提交审批");
    expect(source).toContain("放弃申请");
    expect(source).toContain('const noteOptional = effectiveAction === "withdraw" || effectiveAction === "abandon"');
    expect(source).toContain("撤回原因（选填）");
    expect(source).toContain("退回「草稿」状态");
  });

  it("FundAccountsPage balance correction withdrawal modal requires no password and makes reason optional", async () => {
    const source = readFileSync(resolve(__dirname, "FundAccountsPage.vue"), "utf8");

    const dialogStart = source.indexOf('v-if="withdrawal?.canWithdraw"');
    const dialogEnd = source.indexOf("</t-dialog>", dialogStart);
    expect(dialogStart).toBeGreaterThan(-1);
    const dialogBlock = source.slice(dialogStart, dialogEnd);

    expect(dialogBlock).toContain('placeholder="撤回原因（选填）"');
    expect(dialogBlock).not.toContain('type="password"');
    expect(dialogBlock).not.toContain("withdrawalPassword");
    expect(source).not.toContain("withdrawalPassword");

    // API helper supports calling withdrawFundCorrection without reviewNote or confirmationPassword
    apiFetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "reg-2", status: "withdrawn" })
    });
    await withdrawFundCorrection("reg-2", {
      expectedApprovalInstanceId: "round-1",
      idempotencyKey: "key-1"
    });
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/fund-accounts/registrations/reg-2/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          expectedApprovalInstanceId: "round-1",
          idempotencyKey: "key-1"
        })
      })
    );
  });
});
