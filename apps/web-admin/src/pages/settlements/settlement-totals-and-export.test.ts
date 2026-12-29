import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatTenThousandthsBigIntYuan,
  sumDisplayAmountsScaled
} from "../../lib/ledger-totals";

const apiFetchMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/api-fetch", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args)
}));

import { downloadSettlementLedgerExport } from "../../api/settlement-core.api";

describe("Settlement footer 3-4 decimal precision & workbench export filter passthrough (Wave 4B Items 4 & 8a)", () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const originalDocument = globalThis.document;

  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = vi.fn(() => "blob:settlement-export");
    URL.revokeObjectURL = vi.fn();
    vi.stubGlobal("document", {
      createElement: () => ({
        href: "",
        download: "",
        click: vi.fn(),
        remove: vi.fn()
      }),
      body: {
        appendChild: vi.fn()
      }
    });
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    if (originalDocument) {
      vi.stubGlobal("document", originalDocument);
    }
  });

  it("uses sumDisplayAmountsScaled + formatTenThousandthsBigIntYuan in SettlementListPage and SettlementDetailPage without dropping 3-4 decimal rows", () => {
    const listSource = readFileSync(new URL("./SettlementListPage.vue", import.meta.url), "utf8");
    const detailSource = readFileSync(new URL("./SettlementDetailPage.vue", import.meta.url), "utf8");

    expect(listSource).toContain("sumDisplayAmountsScaled");
    expect(listSource).toContain("formatTenThousandthsBigIntYuan");
    expect(listSource).not.toContain("sumDisplayAmounts(");

    expect(detailSource).toContain("sumDisplayAmountsScaled");
    expect(detailSource).toContain("formatTenThousandthsBigIntYuan");
    expect(detailSource).not.toContain("sumDisplayAmounts(");

    // Precision check: 100.1234 + 200.567 + 50.00 = 350.6904 (3 rows counted, zero silently skipped)
    const summed = sumDisplayAmountsScaled(["¥100.1234", "¥200.567", "¥50.00"]);
    expect(summed.count).toBe(3);
    expect(formatTenThousandthsBigIntYuan(summed.totalTenThousandths)).toBe("¥350.6904");
  });

  it("forwards view, keyword, projectId, status, archiveStatus, and sort to /settlements/ledger-export", async () => {
    apiFetchMock.mockResolvedValue({
      ok: true,
      headers: new Headers({
        "Content-Disposition": "attachment; filename*=UTF-8''%E7%BB%93%E7%AE%97%E5%8F%B0%E8%B4%A6.xlsx"
      }),
      blob: async () => new Blob(["xlsx"])
    });

    await downloadSettlementLedgerExport({
      view: "effective",
      keyword: "钢筋",
      projectId: "proj-1",
      status: "effective",
      archiveStatus: "archived",
      sort: "amount:desc"
    });

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const calledPath = String(apiFetchMock.mock.calls[0]?.[0] ?? "");
    const parsed = new URL(calledPath, "http://localhost");
    expect(parsed.pathname).toBe("/settlements/ledger-export");
    expect(parsed.searchParams.get("view")).toBe("effective");
    expect(parsed.searchParams.get("keyword")).toBe("钢筋");
    expect(parsed.searchParams.get("projectId")).toBe("proj-1");
    expect(parsed.searchParams.get("status")).toBe("effective");
    expect(parsed.searchParams.get("archiveStatus")).toBe("archived");
    expect(parsed.searchParams.get("sort")).toBe("amount:desc");

    const listSource = readFileSync(new URL("./SettlementListPage.vue", import.meta.url), "utf8");
    expect(listSource).toContain("exportSettlementWorkbenchUnified({");
    expect(listSource).toContain("view: activeTab.value");
  });
});
