import { beforeEach, describe, expect, it, vi } from "vitest";

import { fetchFundMovements } from "./fund-movement.api";
import { apiFetch } from "./api-fetch";

vi.mock("./api-fetch", () => ({ apiFetch: vi.fn() }));

const mockApiFetch = vi.mocked(apiFetch);

describe("fund movement API", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
  });

  it("reads the aggregate list through the backend module", async () => {
    mockApiFetch.mockResolvedValue(new Response("[]", { status: 200 }));
    await expect(fetchFundMovements()).resolves.toEqual([]);
    expect(mockApiFetch).toHaveBeenCalledWith("/fund-movements");
  });

  it("formats non-JSON 502 responses into plain Chinese without raw HTTP status numbers", async () => {
    mockApiFetch.mockResolvedValueOnce(new Response("<html>502 Bad Gateway</html>", { status: 502 }));
    await expect(fetchFundMovements()).rejects.toThrow(
      "系统服务暂时繁忙，请稍后重试；如持续失败请联系管理员。"
    );
  });
});
