import "reflect-metadata";
import { StreamableFile } from "@nestjs/common";
import {
  POSITION_SCOPE_KEY,
  REQUIRED_POSITIONS_KEY
} from "../auth/decorators/require-positions.decorator";
import type { AuthenticatedUser } from "../auth/auth.types";
import { FinanceReportsController } from "./finance-reports.controller";
import {
  FINANCE_REPORTS_READ_ROLE_KEYS,
  type FinanceReportsService
} from "./finance-reports.service";

describe("FinanceReportsController", () => {
  const actor: AuthenticatedUser = {
    id: "u-chairman",
    name: "董事长",
    phone: "13800000001",
    isActive: true
  } as AuthenticatedUser;

  const expectedRoles = [
    "chairman",
    "general_manager",
    "deputy_general_manager",
    "finance_director",
    "finance_staff",
    "finance_accountant",
    "comprehensive_director"
  ];

  it("enforces exact @RequireGlobalPositions metadata on every single endpoint", () => {
    const methods: Array<keyof FinanceReportsController> = [
      "getCounterparties",
      "getCounterpartyDetail",
      "exportCounterpartiesExcel",
      "getProjectsOverview",
      "exportProjectsOverviewExcel",
      "getCompaniesMatrix",
      "exportCompaniesMatrixExcel",
      "getCompanyOverhead",
      "exportCompanyOverheadExcel"
    ];

    expect([...FINANCE_REPORTS_READ_ROLE_KEYS].sort()).toEqual([...expectedRoles].sort());
    expect(FINANCE_REPORTS_READ_ROLE_KEYS).not.toContain("super_admin");

    for (const methodName of methods) {
      const positions = Reflect.getMetadata(
        REQUIRED_POSITIONS_KEY,
        FinanceReportsController.prototype[methodName]
      );
      const scope = Reflect.getMetadata(
        POSITION_SCOPE_KEY,
        FinanceReportsController.prototype[methodName]
      );
      expect(positions).toEqual(FINANCE_REPORTS_READ_ROLE_KEYS);
      expect(scope).toBe("global");
    }
  });

  it("delegates JSON endpoints and sets download headers on all 4 Excel export endpoints", async () => {
    const fakeBuffer = Buffer.from("xlsx-bytes");
    const serviceMock = {
      getCounterpartiesReport: jest.fn().mockResolvedValue({ rows: [] }),
      getCounterpartyDetail: jest.fn().mockResolvedValue({ counterpartyKey: "k1" }),
      exportCounterpartiesExcel: jest.fn().mockResolvedValue({
        buffer: fakeBuffer,
        fileName: "供应商.xlsx",
        exportedRows: 1
      }),
      getProjectsOverviewReport: jest.fn().mockResolvedValue({ rows: [] }),
      exportProjectsOverviewExcel: jest.fn().mockResolvedValue({
        buffer: fakeBuffer,
        fileName: "项目总览.xlsx",
        exportedRows: 2
      }),
      getCompaniesMatrixReport: jest.fn().mockResolvedValue({ companies: [], matrix: [], netPairs: [] }),
      exportCompaniesMatrixExcel: jest.fn().mockResolvedValue({
        buffer: fakeBuffer,
        fileName: "公司矩阵.xlsx",
        exportedRows: 3
      }),
      getCompanyOverheadReport: jest.fn().mockResolvedValue({ monthlyRows: [] }),
      exportCompanyOverheadExcel: jest.fn().mockResolvedValue({
        buffer: fakeBuffer,
        fileName: "公司费用.xlsx",
        exportedRows: 4
      })
    };

    const controller = new FinanceReportsController(
      serviceMock as unknown as FinanceReportsService
    );

    await controller.getCounterparties(actor, { keyword: "水泥", onlyWithBalance: "true" });
    expect(serviceMock.getCounterpartiesReport).toHaveBeenCalledWith("u-chairman", {
      keyword: "水泥",
      onlyWithBalance: "true"
    });

    await controller.getCounterpartyDetail(actor, { counterpartyKey: "party:bp-1" });
    expect(serviceMock.getCounterpartyDetail).toHaveBeenCalledWith("u-chairman", {
      counterpartyKey: "party:bp-1"
    });

    await controller.getProjectsOverview(actor, {
      mode: "self_operated_general_contractor",
      projectId: "proj-drill-1"
    });
    expect(serviceMock.getProjectsOverviewReport).toHaveBeenCalledWith("u-chairman", {
      mode: "self_operated_general_contractor",
      projectId: "proj-drill-1"
    });

    await controller.getCompaniesMatrix(actor);
    expect(serviceMock.getCompaniesMatrixReport).toHaveBeenCalledWith("u-chairman");

    await controller.getCompanyOverhead(actor, { year: "2026", month: "6" });
    expect(serviceMock.getCompanyOverheadReport).toHaveBeenCalledWith("u-chairman", {
      year: "2026",
      month: "6"
    });

    const response = { set: jest.fn() };
    const stream1 = await controller.exportCounterpartiesExcel(actor, response, {});
    expect(stream1).toBeInstanceOf(StreamableFile);
    expect(response.set).toHaveBeenCalledWith(
      expect.objectContaining({
        "Cache-Control": "no-store",
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      })
    );

    const stream2 = await controller.exportProjectsOverviewExcel(actor, response, {
      projectId: "proj-drill-1"
    });
    expect(stream2).toBeInstanceOf(StreamableFile);
    expect(serviceMock.exportProjectsOverviewExcel).toHaveBeenCalledWith("u-chairman", {
      projectId: "proj-drill-1"
    });

    const stream3 = await controller.exportCompaniesMatrixExcel(actor, response);
    expect(stream3).toBeInstanceOf(StreamableFile);

    const stream4 = await controller.exportCompanyOverheadExcel(actor, response, { year: "2026" });
    expect(stream4).toBeInstanceOf(StreamableFile);
  });
});
