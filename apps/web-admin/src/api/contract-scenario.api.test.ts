import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  listAvailableContractBusinessScenarios,
  listContractScenarioGovernance,
  recommendContractScenarioTemplates
} from "./contract-scenario.api";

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

  it("uses project-scoped ordinary read endpoints with encoded coordinates", async () => {
    await listAvailableContractBusinessScenarios("project/1");
    await recommendContractScenarioTemplates("project/1", "scenario/1", "material purchase");

    expect(mockApiFetch.mock.calls.map(([path]) => path)).toEqual([
      "/contract-business-scenarios/available?projectId=project%2F1",
      "/contract-business-scenarios/recommendations?projectId=project%2F1&scenarioId=scenario%2F1&contractTypeKey=material+purchase"
    ]);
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
