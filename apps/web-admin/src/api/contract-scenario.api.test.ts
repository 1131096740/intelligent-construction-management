import { beforeEach, describe, expect, it, vi } from "vitest";
import { listContractScenarioGovernance } from "./contract-scenario.api";

vi.mock("./api-fetch", () => ({ apiFetch: vi.fn() }));
import { apiFetch } from "./api-fetch";

const mockApiFetch = vi.mocked(apiFetch);

describe("contract scenario API", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    mockApiFetch.mockImplementation(async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
  });

  it("keeps governance read endpoint separate from ordinary reads", async () => {
    await listContractScenarioGovernance();

    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual([
      "/contract-business-scenarios"
    ]);
    expect(mockApiFetch.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual([
      "GET"
    ]);
  });
});
