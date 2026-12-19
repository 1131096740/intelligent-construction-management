import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { downloadFundFlowExport, fetchFundFlows } from "./fund-flow.api";

describe("fund-flow.api error parsing (P0-26)", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("extracts backend JSON Chinese message instead of swallowing it as technical text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ statusCode: 400, message: "开始日期不能晚于结束日期" }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        )
      ) as never
    );

    await expect(fetchFundFlows({ dateFrom: "2026-12-20", dateTo: "2026-12-01" })).rejects.toThrow(
      "开始日期不能晚于结束日期"
    );
  });

  it("joins array messages and appends requestId hint on 500 export failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ statusCode: 500, message: ["导出暂不可用", "请稍后再试"], requestId: "REQ-FF001" }),
          { status: 500, headers: { "Content-Type": "application/json" } }
        )
      ) as never
    );

    await expect(downloadFundFlowExport({})).rejects.toThrow(/导出暂不可用；请稍后再试.*REQ-FF001/u);
  });
});
