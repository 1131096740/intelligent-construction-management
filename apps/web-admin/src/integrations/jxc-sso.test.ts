import { describe, expect, it, vi } from "vitest";
import { ROLE_KEYS, type RoleKey } from "@jiangkong/shared-domain";
import {
  canOpenJxcSystem,
  JXC_SSO_POPUP_BLOCKED_MESSAGE,
  openJxcSystem,
  requestJxcSsoLaunch,
  type JxcPopupWindowLike,
  type JxcWindowLike
} from "./jxc-sso";

const ALLOWED_ROLES = new Set<RoleKey>([
  "super_admin",
  "chairman",
  "general_manager",
  "deputy_general_manager",
  "finance_director",
  "finance_staff",
  "finance_accountant",
  "material_director",
  "material_staff"
]);

describe("jxc-sso frontend integration helper", () => {
  it("delegates entry visibility to shared-domain matrix for all 21 roles", () => {
    expect(canOpenJxcSystem(null)).toBe(false);
    expect(canOpenJxcSystem(undefined)).toBe(false);
    expect(canOpenJxcSystem({ roleKeys: [] })).toBe(false);

    for (const role of ROLE_KEYS) {
      expect(canOpenJxcSystem({ roleKeys: [role] }), `role=${role}`).toBe(ALLOWED_ROLES.has(role));
    }
  });

  it("posts to /api/integrations/jxc/sso-ticket with Bearer token and validates launchUrl", async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(
      new Response(
        JSON.stringify({
          launchUrl: "https://jxc.jgzg.site/api/v1/sso/callback?ticket=abc.def",
          expiresInSeconds: 30
        }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      )
    );

    const result = await requestJxcSsoLaunch("token-123", { fetchImpl: fetchMock as unknown as typeof fetch });

    expect(result).toEqual({
      launchUrl: "https://jxc.jgzg.site/api/v1/sso/callback?ticket=abc.def",
      expiresInSeconds: 30
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/integrations/jxc/sso-ticket");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer token-123");
  });

  it("rejects non-http(s) launch URLs returned from the server", async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(
      new Response(
        JSON.stringify({ launchUrl: "javascript:alert(1)", expiresInSeconds: 30 }),
        { status: 201 }
      )
    );

    await expect(requestJxcSsoLaunch("token-123", { fetchImpl: fetchMock as unknown as typeof fetch })).rejects.toThrow(
      "未获取到有效的建材进销存免登地址，请联系管理员"
    );
  });

  it("requires https launchUrl in production and permits loopback http only in non-production", async () => {
    const mockFetchFor = (launchUrl: string) =>
      vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(
        new Response(JSON.stringify({ launchUrl, expiresInSeconds: 30 }), { status: 201 })
      ) as unknown as typeof fetch;

    // Non-production allows loopback http://localhost and http://127.0.0.1, rejects non-loopback http://
    await expect(
      requestJxcSsoLaunch("tok", {
        fetchImpl: mockFetchFor("http://localhost:18732/api/v1/sso/callback?ticket=a.b"),
        isProduction: false
      })
    ).resolves.toMatchObject({
      launchUrl: "http://localhost:18732/api/v1/sso/callback?ticket=a.b"
    });
    await expect(
      requestJxcSsoLaunch("tok", {
        fetchImpl: mockFetchFor("http://127.0.0.1:18732/api/v1/sso/callback?ticket=a.b"),
        isProduction: false
      })
    ).resolves.toMatchObject({
      launchUrl: "http://127.0.0.1:18732/api/v1/sso/callback?ticket=a.b"
    });
    await expect(
      requestJxcSsoLaunch("tok", {
        fetchImpl: mockFetchFor("http://jxc.jgzg.site/api/v1/sso/callback?ticket=a.b"),
        isProduction: false
      })
    ).rejects.toThrow("未获取到有效的建材进销存免登地址");

    // Production rejects ALL http:// URLs including localhost/127.0.0.1
    for (const httpUrl of [
      "http://jxc.jgzg.site/api/v1/sso/callback?ticket=a.b",
      "http://localhost:18732/api/v1/sso/callback?ticket=a.b",
      "http://127.0.0.1:18732/api/v1/sso/callback?ticket=a.b"
    ]) {
      await expect(
        requestJxcSsoLaunch("tok", { fetchImpl: mockFetchFor(httpUrl), isProduction: true })
      ).rejects.toThrow("未获取到有效的建材进销存免登地址");
    }

    // Production allows https://
    await expect(
      requestJxcSsoLaunch("tok", {
        fetchImpl: mockFetchFor("https://jxc.jgzg.site/api/v1/sso/callback?ticket=a.b"),
        isProduction: true
      })
    ).resolves.toMatchObject({
      launchUrl: "https://jxc.jgzg.site/api/v1/sso/callback?ticket=a.b"
    });
  });

  it("opens blank tab synchronously, clears opener, and navigates via location.replace", async () => {
    const callOrder: string[] = [];
    const popup: JxcPopupWindowLike = {
      opener: { existing: true },
      location: {
        replace: vi.fn((url: string) => {
          callOrder.push(`replace:${url}`);
        })
      },
      close: vi.fn()
    };
    const windowRef: JxcWindowLike = {
      open: vi.fn((url?: string, target?: string) => {
        callOrder.push(`open:${url}:${target}`);
        return popup;
      })
    };
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => {
      callOrder.push("fetch");
      return new Response(
        JSON.stringify({
          launchUrl: "https://jxc.jgzg.site/api/v1/sso/callback?ticket=t.s",
          expiresInSeconds: 30
        }),
        { status: 201 }
      );
    });

    const onError = vi.fn();
    const result = await openJxcSystem({
      accessToken: "token-abc",
      fetchImpl: fetchMock as unknown as typeof fetch,
      windowRef,
      onError
    });

    expect(result).toEqual({
      ok: true,
      launchUrl: "https://jxc.jgzg.site/api/v1/sso/callback?ticket=t.s"
    });
    expect(callOrder).toEqual([
      "open:about:blank:_blank",
      "fetch",
      "replace:https://jxc.jgzg.site/api/v1/sso/callback?ticket=t.s"
    ]);
    expect(popup.opener).toBeNull();
    expect(popup.close).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("closes blank tab and reports Chinese error when API returns 403 or 503", async () => {
    const popup: JxcPopupWindowLike = {
      opener: {},
      location: { replace: vi.fn() },
      close: vi.fn()
    };
    const windowRef: JxcWindowLike = {
      open: vi.fn(() => popup)
    };
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(
      new Response(
        JSON.stringify({ message: "当前账号岗位未获授权访问建材进销存" }),
        { status: 403 }
      )
    );
    const onError = vi.fn();

    const result = await openJxcSystem({
      accessToken: "token-denied",
      fetchImpl: fetchMock as unknown as typeof fetch,
      windowRef,
      onError
    });

    expect(result).toEqual({
      ok: false,
      error: "当前账号岗位未获授权访问建材进销存"
    });
    expect(popup.close).toHaveBeenCalledTimes(1);
    expect(popup.location.replace).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith("当前账号岗位未获授权访问建材进销存");
  });

  it("reports informative Chinese error when popup is blocked by browser", async () => {
    const windowRef: JxcWindowLike = {
      open: vi.fn(() => null)
    };
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>().mockResolvedValue(
      new Response(
        JSON.stringify({
          launchUrl: "https://jxc.jgzg.site/api/v1/sso/callback?ticket=t.s",
          expiresInSeconds: 30
        }),
        { status: 201 }
      )
    );
    const onError = vi.fn();

    const result = await openJxcSystem({
      accessToken: "token-ok",
      fetchImpl: fetchMock as unknown as typeof fetch,
      windowRef,
      onError
    });

    expect(result).toEqual({
      ok: false,
      error: JXC_SSO_POPUP_BLOCKED_MESSAGE
    });
    expect(onError).toHaveBeenCalledWith(JXC_SSO_POPUP_BLOCKED_MESSAGE);
  });
});
