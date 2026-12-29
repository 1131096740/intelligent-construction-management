import { effectScope, nextTick, ref } from "vue";
import { describe, expect, it } from "vitest";
import {
  buildRecordPageTitle,
  buildRouteDocumentTitle,
  formatDocumentTitle,
  isOpaqueIdentifierSegment,
  setDocumentTitle
} from "./document-title";
import { usePageTitle } from "./use-page-title";

describe("document-title", () => {
  it("detects UUIDs, compact hex IDs, and long numeric IDs without rejecting business codes", () => {
    expect(isOpaqueIdentifierSegment("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isOpaqueIdentifierSegment("550e8400e29b41d4a716446655440000")).toBe(true);
    expect(isOpaqueIdentifierSegment("cm1234567890abcdef123456")).toBe(true);
    expect(isOpaqueIdentifierSegment("173380000012345")).toBe(true);

    expect(isOpaqueIdentifierSegment("HT-2026-001")).toBe(false);
    expect(isOpaqueIdentifierSegment("FK-2026-012")).toBe(false);
    expect(isOpaqueIdentifierSegment("JS-2026-003")).toBe(false);
    expect(isOpaqueIdentifierSegment("项目经营")).toBe(false);
  });

  it("never leaks raw UUIDs into browser tab titles for routes without meta.title", () => {
    const uuid = "8f2a9c4b-1234-4a5b-9c8d-0123456789ab";

    expect(buildRouteDocumentTitle({ path: `/结算管理/${uuid}`, meta: {} })).toBe(
      "结算详情 - 建工智管"
    );
    expect(buildRouteDocumentTitle({ path: `/付款管理/${uuid}`, meta: {} })).toBe(
      "付款详情 - 建工智管"
    );
    expect(buildRouteDocumentTitle({ path: `/合作单位档案/${uuid}`, meta: {} })).toBe(
      "合作单位详情 - 建工智管"
    );
    expect(buildRouteDocumentTitle({ path: `/合同管理/${uuid}`, meta: {} })).toBe(
      "合同详情 - 建工智管"
    );
    expect(buildRouteDocumentTitle({ path: `/零星采购/${uuid}`, meta: {} })).toBe(
      "零星采购详情 - 建工智管"
    );
    expect(buildRouteDocumentTitle({ path: "/合同模板库", meta: {} })).toBe(
      "合同模板库 - 建工智管"
    );
  });

  it("maps public and un-titled static routes to clear Chinese tab titles", () => {
    expect(buildRouteDocumentTitle({ path: "/login", meta: { public: true } })).toBe(
      "登录 - 建工智管"
    );
    expect(buildRouteDocumentTitle({ path: "/change-password", meta: {} })).toBe(
      "修改密码 - 建工智管"
    );
    expect(buildRouteDocumentTitle({ path: "/审批中心", meta: {} })).toBe("审批中心 - 建工智管");
    expect(buildRouteDocumentTitle({ path: "/系统配置", meta: {} })).toBe("系统配置 - 建工智管");
    expect(buildRouteDocumentTitle({ path: "/委托台账", meta: {} })).toBe(
      "审批委托台账 - 建工智管"
    );
    expect(buildRouteDocumentTitle({ path: "/付款管理/FK-2026-012", meta: {} })).toBe(
      "FK-2026-012 - 建工智管"
    );
  });

  it("builds readable record titles and strips UUIDs or loading placeholders", () => {
    expect(
      buildRecordPageTitle({
        code: "HT-2026-018",
        name: "钢筋采购合同",
        fallback: "合同详情"
      })
    ).toBe("HT-2026-018 钢筋采购合同");

    expect(
      buildRecordPageTitle({
        code: "550e8400-e29b-41d4-a716-446655440000",
        name: "正在加载合同详情",
        fallback: "合同详情"
      })
    ).toBe("合同详情");

    expect(
      buildRecordPageTitle({
        code: "FK-2026-012",
        name: "",
        fallback: "付款详情"
      })
    ).toBe("付款详情 · FK-2026-012");

    expect(formatDocumentTitle("项目经营 - 建工智管")).toBe("项目经营 - 建工智管");
  });

  it("updates document.title reactively via usePageTitle and resets cleanly on dispose", async () => {
    const fakeDoc = { title: "首页 - 建工智管" };
    const code = ref<string | null>(null);
    const name = ref<string | null>(null);
    const scope = effectScope();

    scope.run(() => {
      usePageTitle(
        () => buildRecordPageTitle({ code: code.value, name: name.value, fallback: "合同详情" }),
        { fallback: "合同详情", documentRef: fakeDoc }
      );
    });
    expect(fakeDoc.title).toBe("合同详情 - 建工智管");

    code.value = "HT-2026-018";
    name.value = "钢筋采购合同";
    await nextTick();
    expect(fakeDoc.title).toBe("HT-2026-018 钢筋采购合同 - 建工智管");

    scope.stop();
    expect(fakeDoc.title).toBe("合同详情 - 建工智管");
  });

  it("does not clobber a newer route title written before dispose", () => {
    const fakeDoc = { title: "首页 - 建工智管" };
    const scope = effectScope();

    scope.run(() => {
      usePageTitle(() => "HT-2026-018 钢筋采购合同", {
        fallback: "合同详情",
        documentRef: fakeDoc
      });
    });
    expect(fakeDoc.title).toBe("HT-2026-018 钢筋采购合同 - 建工智管");

    setDocumentTitle("审批中心", "首页", fakeDoc);
    scope.stop();
    expect(fakeDoc.title).toBe("审批中心 - 建工智管");
  });
});
