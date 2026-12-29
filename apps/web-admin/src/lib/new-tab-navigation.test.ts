import { describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import { webAdminRoutes } from "../routes/route-records";
import {
  clearRouteQueryKeys,
  createReturnFocusRefreshController,
  isSafeInternalHref,
  isSafeInternalRouteTarget,
  isSafePreviewOrDownloadUrl,
  NEW_TAB_WINDOW_FEATURES,
  openBlobInNewTab,
  openRouteInNewTab,
  openUrlInNewTab,
  readSingleRouteQuery,
  resolveRouteHref,
  resolveSafeInternalRedirect
} from "./new-tab-navigation";

describe("new-tab-navigation", () => {
  it("resolves internal hrefs via router.resolve including base URL and Chinese paths", () => {
    const router = createRouter({
      history: createMemoryHistory("/admin/"),
      routes: webAdminRoutes
    });

    const href = resolveRouteHref(router, {
      path: "/公司互转台账",
      query: { recordId: "case-1", projectId: "proj-1" }
    });
    expect(href).toContain("/admin/");
    expect(href).toContain("recordId=case-1");
    expect(href).toContain("projectId=proj-1");
  });

  it("opens internal routes with noopener,noreferrer and never leaks window.opener", () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: webAdminRoutes
    });
    const pushSpy = vi.spyOn(router, "push").mockResolvedValue(undefined);
    const fakePopup: { opener: unknown } = { opener: { leaked: true } };
    const openSpy = vi.fn(() => fakePopup as unknown as Window);

    const opened = openRouteInNewTab(router, "/合同管理/HT-001", {
      windowRef: { open: openSpy }
    });

    expect(opened).toBe(true);
    expect(openSpy).toHaveBeenCalledWith(
      router.resolve("/合同管理/HT-001").href,
      "_blank",
      NEW_TAB_WINDOW_FEATURES
    );
    expect(fakePopup.opener).toBeNull();
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it("does not double-navigate current tab when modern browser returns null for noopener, and falls back when window.open is unavailable or throws or fallbackOnNullReturn is enabled", () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: webAdminRoutes
    });
    const pushSpy = vi.spyOn(router, "push").mockResolvedValue(undefined);

    // 1. Modern browser noopener returns null even on success -> stay on current tab
    const nullOpen = vi.fn(() => null);
    expect(
      openRouteInNewTab(router, "/付款管理/FK-001", {
        windowRef: { open: nullOpen }
      })
    ).toBe(true);
    expect(pushSpy).not.toHaveBeenCalled();

    // 2. Explicit popup-blocked fallback when requested
    expect(
      openRouteInNewTab(router, "/付款管理/FK-001", {
        windowRef: { open: nullOpen },
        fallbackOnNullReturn: true
      })
    ).toBe(false);
    expect(pushSpy).toHaveBeenCalledWith("/付款管理/FK-001");

    // 3. Fallback when window.open throws
    pushSpy.mockClear();
    const throwingOpen = vi.fn(() => {
      throw new Error("blocked");
    });
    expect(
      openRouteInNewTab(router, "/结算管理/JS-001", {
        windowRef: { open: throwingOpen }
      })
    ).toBe(false);
    expect(pushSpy).toHaveBeenCalledWith("/结算管理/JS-001");

    // 4. Fallback when window is unavailable
    pushSpy.mockClear();
    expect(
      openRouteInNewTab(router, "/结算管理/JS-002", { windowRef: null })
    ).toBe(false);
    expect(pushSpy).toHaveBeenCalledWith("/结算管理/JS-002");
  });

  it("rejects unsafe protocols, backslash/control-char open redirects, and external redirects", () => {
    expect(isSafeInternalHref("/合同管理/HT-1")).toBe(true);
    expect(isSafeInternalHref("//evil.example/phish")).toBe(false);
    expect(isSafeInternalHref("/\\evil.example")).toBe(false);
    expect(isSafeInternalHref("/\t/evil.example")).toBe(false);
    expect(isSafeInternalHref("/\n/evil.example")).toBe(false);
    expect(isSafeInternalHref("/\r/evil.example")).toBe(false);
    expect(isSafeInternalHref("/foo\r\nbar")).toBe(false);
    expect(isSafeInternalHref("javascript:alert(1)")).toBe(false);
    expect(isSafeInternalHref("java\tscript:alert(1)")).toBe(false);
    expect(isSafeInternalHref("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeInternalHref("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeInternalHref("https://evil.example")).toBe(false);
    expect(isSafeInternalHref("/%2f/evil.example")).toBe(false);
    expect(isSafeInternalHref("/%5cevil.example")).toBe(false);
    expect(isSafeInternalHref("/\u0085/evil.example")).toBe(false);

    expect(isSafeInternalRouteTarget("/合同工作台/HT-1?tab=overview")).toBe(true);
    expect(isSafeInternalRouteTarget("//evil.example")).toBe(false);
    expect(isSafeInternalRouteTarget(["/首页"])).toBe(false);
    expect(resolveSafeInternalRedirect(" /合同工作台/HT-1?tab=overview ")).toBe("/合同工作台/HT-1?tab=overview");
    expect(resolveSafeInternalRedirect("//evil.example")).toBe("/首页");
    expect(resolveSafeInternalRedirect("/\\evil.example")).toBe("/首页");
    expect(resolveSafeInternalRedirect("/\t/evil.example")).toBe("/首页");
    expect(resolveSafeInternalRedirect("https://evil.example")).toBe("/首页");
    expect(resolveSafeInternalRedirect("javascript:alert(1)")).toBe("/首页");
    expect(resolveSafeInternalRedirect(undefined)).toBe("/首页");

    expect(isSafePreviewOrDownloadUrl("blob:https://jgzg.site/123")).toBe(true);
    expect(isSafePreviewOrDownloadUrl("/api/files/download?ticket=abc")).toBe(true);
    expect(isSafePreviewOrDownloadUrl("https://jgzg.site/files/doc.pdf")).toBe(true);
    expect(isSafePreviewOrDownloadUrl("/\\evil.example")).toBe(false);
    expect(isSafePreviewOrDownloadUrl("/\t/evil.example")).toBe(false);
    expect(isSafePreviewOrDownloadUrl("/\r\n/evil.example")).toBe(false);
    expect(isSafePreviewOrDownloadUrl("javascript:alert(1)")).toBe(false);
    expect(isSafePreviewOrDownloadUrl("java\tscript:alert(1)")).toBe(false);
    expect(isSafePreviewOrDownloadUrl("data:text/html,hi")).toBe(false);
    expect(isSafePreviewOrDownloadUrl("vbscript:msgbox(1)")).toBe(false);

    const openSpy = vi.fn(() => null);
    expect(openUrlInNewTab("javascript:alert(1)", { open: openSpy })).toBe(false);
    expect(openUrlInNewTab("/\\evil.example", { open: openSpy })).toBe(false);
    expect(openUrlInNewTab("/\t/evil.example", { open: openSpy })).toBe(false);
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("opens PDF/image blobs via an independent ObjectURL with noopener,noreferrer", () => {
    vi.useFakeTimers();
    try {
      const openSpy = vi.fn(() => null);
      const createObjectURL = vi.fn(() => "blob:https://jgzg.site/preview-1");
      const revokeObjectURL = vi.fn();

      const ok = openBlobInNewTab(new Blob(["pdf"], { type: "application/pdf" }), {
        windowRef: { open: openSpy },
        createObjectURL,
        revokeObjectURL,
        revokeAfterMs: 1000
      });

      expect(ok).toBe(true);
      expect(openSpy).toHaveBeenCalledWith(
        "blob:https://jgzg.site/preview-1",
        "_blank",
        "noopener,noreferrer"
      );
      expect(revokeObjectURL).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:https://jgzg.site/preview-1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses to open HTML, SVG, XML, or unknown blobs in a same-origin tab and degrades safely to attachment download", () => {
    const openSpy = vi.fn(() => null);
    const createObjectURL = vi.fn(() => "blob:https://jgzg.site/neutered-download");
    const revokeObjectURL = vi.fn();

    for (const dangerousMime of [
      "text/html",
      "text/html; charset=utf-8",
      "image/svg+xml",
      "application/xhtml+xml",
      "text/xml",
      "application/octet-stream",
      ""
    ]) {
      openSpy.mockClear();
      const downloaded: Array<{ type: string; fileName: string }> = [];
      const ok = openBlobInNewTab(new Blob(["<script>alert(1)</script>"], { type: dangerousMime }), {
        fileName: "可疑文件.pdf",
        windowRef: { open: openSpy },
        createObjectURL,
        revokeObjectURL,
        downloadFallback: (safeBlob, fileName) => {
          downloaded.push({ type: safeBlob.type, fileName });
        }
      });

      expect(ok).toBe(true);
      expect(openSpy).not.toHaveBeenCalled();
      expect(downloaded).toEqual([
        { type: "application/octet-stream", fileName: "可疑文件.pdf" }
      ]);
    }
  });

  it("reads single route query values and strips deep-link keys cleanly without redundant replace", () => {
    expect(readSingleRouteQuery({ recordId: "  rec-1  " }, "recordId")).toBe("rec-1");
    expect(readSingleRouteQuery({ recordId: ["", "rec-2"] }, "recordId")).toBe("rec-2");
    expect(readSingleRouteQuery({}, "recordId")).toBe("");

    const replace = vi.fn();
    expect(
      clearRouteQueryKeys(
        { replace },
        { path: "/公司互转台账", query: { projectId: "p-1" }, hash: "" },
        ["recordId"]
      )
    ).toBe(false);
    expect(replace).not.toHaveBeenCalled();

    expect(
      clearRouteQueryKeys(
        { replace },
        {
          path: "/公司互转台账",
          query: { projectId: "p-1", recordId: "case-1" },
          hash: ""
        },
        ["recordId"]
      )
    ).toBe(true);
    expect(replace).toHaveBeenCalledWith({
      path: "/公司互转台账",
      query: { projectId: "p-1" },
      hash: ""
    });
  });

  it("throttles return-focus refreshes and deduplicates back-to-back visibilitychange + focus events", () => {
    let currentNow = 10_000;
    const listeners = new Map<string, Set<() => void>>();
    const makeTarget = (prefix: string) => ({
      addEventListener: (event: string, fn: () => void) => {
        const key = `${prefix}:${event}`;
        if (!listeners.has(key)) listeners.set(key, new Set());
        listeners.get(key)!.add(fn);
      },
      removeEventListener: (event: string, fn: () => void) => {
        listeners.get(`${prefix}:${event}`)?.delete(fn);
      }
    });
    const doc = { ...makeTarget("doc"), visibilityState: "visible" as DocumentVisibilityState };
    const win = makeTarget("win");
    const onRefresh = vi.fn();
    let busy = false;

    const controller = createReturnFocusRefreshController(onRefresh, {
      minIntervalMs: 5_000,
      initialDelayMs: 1_500,
      shouldRefresh: () => !busy,
      now: () => currentNow,
      windowRef: win,
      documentRef: doc
    });

    // Too soon after mount -> ignored
    currentNow += 500;
    listeners.get("win:focus")?.forEach((fn) => fn());
    expect(onRefresh).not.toHaveBeenCalled();

    // Return after 6 seconds: both visibilitychange & focus fire together -> only 1 refresh
    currentNow += 6_000;
    listeners.get("doc:visibilitychange")?.forEach((fn) => fn());
    listeners.get("win:focus")?.forEach((fn) => fn());
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // Within cooldown -> ignored
    currentNow += 2_000;
    listeners.get("win:focus")?.forEach((fn) => fn());
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // After cooldown while busy -> skipped
    currentNow += 4_000;
    busy = true;
    listeners.get("win:focus")?.forEach((fn) => fn());
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // Once not busy -> fires
    busy = false;
    listeners.get("win:focus")?.forEach((fn) => fn());
    expect(onRefresh).toHaveBeenCalledTimes(2);

    // After dispose -> listeners removed
    controller.dispose();
    currentNow += 10_000;
    listeners.get("win:focus")?.forEach((fn) => fn());
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });
});
