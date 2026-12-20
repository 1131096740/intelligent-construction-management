import { Readable } from "node:stream";

import { BadRequestException, type INestApplication, RequestMethod } from "@nestjs/common";
import { METHOD_METADATA } from "@nestjs/common/constants";
import { Test } from "@nestjs/testing";
import {
  POSITION_SCOPE_KEY,
  REQUIRED_POSITIONS_KEY
} from "../auth/decorators/require-positions.decorator";
import { PROJECT_OVERVIEW_READ_POSITION_KEYS } from "../auth/ledger-read-positions";
import { createApiValidationPipe } from "../validation/api-validation";
import { OperatingProjectionExportDto } from "./dto/operating-projection-export.dto";
import { configureProjectionExportJson } from "./projection-export-json";
import { OperatingProjectionService } from "./operating-projection.service";

import {
  asOfQuery,
  OperatingProjectionController
} from "./operating-projection.controller";

describe("OperatingProjectionController query", () => {
  it("exposes the sensitive export only as a POST action", () => {
    expect(Reflect.getMetadata(
      METHOD_METADATA,
      OperatingProjectionController.prototype.export
    )).toBe(RequestMethod.POST);
  });

  it("keeps project reads scoped, company/as-of/export global, and details/export finance-only", () => {
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, OperatingProjectionController)
    ).toEqual(PROJECT_OVERVIEW_READ_POSITION_KEYS);
    expect(
      Reflect.getMetadata(POSITION_SCOPE_KEY, OperatingProjectionController)
    ).toBe("global");
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, OperatingProjectionController.prototype.project)
    ).toEqual(PROJECT_OVERVIEW_READ_POSITION_KEYS);
    expect(
      Reflect.getMetadata(POSITION_SCOPE_KEY, OperatingProjectionController.prototype.project)
    ).toBe("scoped");
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, OperatingProjectionController.prototype.projectDetails)
    ).toEqual(["finance_staff", "finance_accountant", "finance_director", "chairman"]);
    expect(
      Reflect.getMetadata(POSITION_SCOPE_KEY, OperatingProjectionController.prototype.projectDetails)
    ).toBe("scoped");
    for (const method of ["companyDetails", "asOfDetails", "export"] as const) {
      expect(Reflect.getMetadata(
        REQUIRED_POSITIONS_KEY,
        OperatingProjectionController.prototype[method]
      )).toEqual(["finance_staff", "finance_accountant", "finance_director", "chairman"]);
      expect(Reflect.getMetadata(
        POSITION_SCOPE_KEY,
        OperatingProjectionController.prototype[method]
      )).toBe("global");
    }
    for (const method of ["company", "asOf"] as const) {
      expect(Reflect.getMetadata(
        REQUIRED_POSITIONS_KEY,
        OperatingProjectionController.prototype[method]
      )).toBeUndefined();
      expect(Reflect.getMetadata(
        POSITION_SCOPE_KEY,
        OperatingProjectionController.prototype[method]
      )).toBeUndefined();
    }
  });

  it("exposes project, company, as-of, and export through the same authenticated service", async () => {
    const projections = {
      getProjectView: jest.fn().mockResolvedValue({ scope: { kind: "project" } }),
      getCompanyView: jest.fn().mockResolvedValue({ scope: { kind: "company" } }),
      getAsOfView: jest.fn().mockResolvedValue({ scope: { kind: "projects" } }),
      getProjectDetailPage: jest.fn().mockResolvedValue({ items: [] }),
      getCompanyDetailPage: jest.fn().mockResolvedValue({ items: [] }),
      getAsOfDetailPage: jest.fn().mockResolvedValue({ items: [] }),
      exportView: jest.fn().mockResolvedValue({
        fileName: "经营投影.csv",
        contentType: "text/csv; charset=utf-8",
        stream: Readable.from([])
      })
    };
    const controller = new OperatingProjectionController(projections as never);
    const user = { id: "user-1" } as never;

    await controller.project(user, "project-1", {
      asOf: "2026-09-05",
      sourceType: "owner_settlement"
    });
    await controller.company(user, "company-1", { asOf: "2026-09-05" });
    await controller.asOf(user, {
      scopeKind: "projects",
      projectIds: "project-1,project-2",
      costCategoryCode: "project_management"
    });
    await controller.projectDetails(user, "project-1", {
      asOf: "2026-09-05",
      pageSize: "25"
    });
    await controller.companyDetails(user, "company-1", {
      asOf: "2026-09-05",
      cursor: "cursor-1"
    });
    await controller.asOfDetails(user, {
      scopeKind: "projects",
      projectIds: "project-1,project-2",
      pageSize: "50"
    });
    await controller.export(user, {
      scopeKind: "project",
      projectId: "project-1",
      asOf: "2026-09-05",
      exportKind: "project_operating_ledger_detail",
      confirmationPassword: "current-password"
    });

    expect(projections.getProjectView).toHaveBeenCalledWith("user-1", {
      projectId: "project-1",
      asOf: "2026-09-05",
      constructionEnterpriseId: undefined,
      companyEntityId: undefined,
      counterpartyId: undefined,
      costCategoryCode: undefined,
      sourceType: "owner_settlement"
    });
    expect(projections.getCompanyView).toHaveBeenCalledWith("user-1", {
      companyEntityId: "company-1",
      asOf: "2026-09-05",
      constructionEnterpriseId: undefined,
      counterpartyId: undefined,
      costCategoryCode: undefined,
      sourceType: undefined
    });
    expect(projections.getAsOfView).toHaveBeenCalledWith("user-1", expect.objectContaining({
      scopeKind: "projects",
      projectIds: ["project-1", "project-2"],
      costCategoryCode: "project_management"
    }));
    expect(projections.getProjectDetailPage).toHaveBeenCalledWith("user-1", expect.objectContaining({
      projectId: "project-1",
      asOf: "2026-09-05",
      pageSize: "25"
    }));
    expect(projections.getCompanyDetailPage).toHaveBeenCalledWith("user-1", expect.objectContaining({
      companyEntityId: "company-1",
      cursor: "cursor-1"
    }));
    expect(projections.getAsOfDetailPage).toHaveBeenCalledWith("user-1", expect.objectContaining({
      scopeKind: "projects",
      projectIds: "project-1,project-2",
      pageSize: "50"
    }));
    expect(projections.exportView).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        scopeKind: "project",
        projectId: "project-1",
        asOf: "2026-09-05"
      }),
      "current-password",
      "project_operating_ledger_detail"
    );
  });

  it("fails closed instead of defaulting an absent or unknown scope", () => {
    expect(() => asOfQuery({})).toThrow(BadRequestException);
    expect(() => asOfQuery({ scopeKind: "unknown" })).toThrow(BadRequestException);
  });

  it("normalizes explicit project sets without expanding an empty request", () => {
    expect(asOfQuery({
      scopeKind: "projects",
      projectIds: " project-1,project-2, "
    })).toEqual(expect.objectContaining({
      scopeKind: "projects",
      projectIds: ["project-1", "project-2"]
    }));
    expect(asOfQuery({ scopeKind: "projects", projectIds: "" }).projectIds)
      .toEqual([]);
  });

  it.each([
    ["projectIds", []],
    ["projectId", 1],
    ["companyEntityId", {}],
    ["asOf", false],
    ["constructionEnterpriseId", []],
    ["counterpartyId", null],
    ["costCategoryCode", 1],
    ["sourceType", {}],
    ["exportKind", {}]
  ])("rejects a non-string export %s before calling the service", async (field, value) => {
    await expect(createApiValidationPipe().transform({
      scopeKind: "project",
      projectId: "project-1",
      exportKind: "project_operating_ledger_detail",
      confirmationPassword: "current-password",
      [field]: value
    }, {
      type: "body",
      metatype: OperatingProjectionExportDto
    })).rejects.toBeInstanceOf(BadRequestException);
  });

  it("accepts the frozen export JSON contract with an explicit export kind", async () => {
    await expect(createApiValidationPipe().transform({
      scopeKind: "projects",
      projectIds: "project-1,project-2",
      sourceType: "owner_settlement",
      exportKind: "takeover_coverage_evidence_gap",
      confirmationPassword: "current-password"
    }, {
      type: "body",
      metatype: OperatingProjectionExportDto
    })).resolves.toEqual(expect.objectContaining({
      scopeKind: "projects",
      projectIds: "project-1,project-2",
      exportKind: "takeover_coverage_evidence_gap"
    }));
  });

  it("rejects absent, unknown, and overlong export inputs", async () => {
    const transform = (body: Record<string, unknown>) => createApiValidationPipe().transform(
      body,
      { type: "body", metatype: OperatingProjectionExportDto }
    );
    const valid = {
      scopeKind: "project",
      projectId: "project-1",
      exportKind: "project_operating_ledger_detail",
      confirmationPassword: "current-password"
    };
    await expect(transform({ ...valid, exportKind: undefined }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(transform({ ...valid, exportKind: "unknown" }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(transform({ ...valid, projectIds: "p".repeat(2_049) }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(transform({ ...valid, confirmationPassword: "p".repeat(257) }))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});

describe("OperatingProjectionController real HTTP query validation", () => {
  let app: INestApplication;
  const projections = {
    getProjectView: jest.fn().mockResolvedValue({}),
    getCompanyView: jest.fn().mockResolvedValue({}),
    getAsOfView: jest.fn().mockResolvedValue({}),
    getProjectDetailPage: jest.fn().mockResolvedValue({ items: [] }),
    getCompanyDetailPage: jest.fn().mockResolvedValue({ items: [] }),
    getAsOfDetailPage: jest.fn().mockResolvedValue({ items: [] }),
    exportView: jest.fn()
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [OperatingProjectionController],
      providers: [{ provide: OperatingProjectionService, useValue: projections }]
    }).compile();
    app = moduleRef.createNestApplication();
    configureProjectionExportJson(app);
    app.useGlobalPipes(createApiValidationPipe());
    app.use((request: { user?: unknown }, _response: unknown, next: () => void) => {
      request.user = { id: "finance-query-user", name: "财务经办", phone: null };
      next();
    });
    await app.listen(0, "127.0.0.1");
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    for (const method of Object.values(projections)) {
      if (jest.isMockFunction(method)) method.mockClear();
    }
  });

  it.each([
    ["project aggregate", "/operating-projections/project/project-1?sourceType=a&sourceType=b", "getProjectView"],
    ["project detail", "/operating-projections/project/project-1/details?sourceType=a&sourceType=b", "getProjectDetailPage"],
    ["company aggregate", "/operating-projections/company/company-1?sourceType=a&sourceType=b", "getCompanyView"],
    ["company detail", "/operating-projections/company/company-1/details?sourceType=a&sourceType=b", "getCompanyDetailPage"],
    ["as-of aggregate", "/operating-projections/as-of?scopeKind=projects&sourceType=a&sourceType=b", "getAsOfView"],
    ["as-of detail", "/operating-projections/as-of/details?scopeKind=projects&sourceType=a&sourceType=b", "getAsOfDetailPage"]
  ])("rejects duplicate-key arrays on %s before the service", async (_label, path, method) => {
    const response = await fetch(`${await app.getUrl()}${path}`);

    expect(response.status).toBe(400);
    expect(projections[method as keyof typeof projections]).not.toHaveBeenCalled();
  });

  it("enforces frozen 256/2048 limits and rejects unknown query fields", async () => {
    const base = `${await app.getUrl()}/operating-projections`;
    const fiftySixProjectIds = Array.from({ length: 56 }, (_value, index) =>
      `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`
    ).join(",");
    expect((await fetch(`${base}/project/project-1/details?sourceType=${"s".repeat(256)}`)).status)
      .toBe(200);
    expect((await fetch(`${base}/project/project-1/details?sourceType=${"s".repeat(257)}`)).status)
      .toBe(400);
    expect((await fetch(`${base}/company/company-1/details?cursor=${"c".repeat(2_048)}`)).status)
      .toBe(200);
    expect((await fetch(`${base}/company/company-1/details?cursor=${"c".repeat(2_049)}`)).status)
      .toBe(400);
    expect((await fetch(`${base}/as-of/details?scopeKind=projects&projectIds=${"p".repeat(2_048)}`)).status)
      .toBe(200);
    expect((await fetch(`${base}/as-of/details?scopeKind=projects&projectIds=${"p".repeat(2_049)}`)).status)
      .toBe(400);
    expect((await fetch(
      `${base}/as-of?scopeKind=projects&projectIds=${encodeURIComponent(fiftySixProjectIds)}`
    )).status).toBe(400);
    expect((await fetch(`${base}/project/project-1?unknownField=blocked`)).status).toBe(400);
  });

  it.each(["occurredFrom", "occurredTo", "rowStatus"])("rejects duplicate JSON %s before export", async (key) => {
    const response = await fetch(`${await app.getUrl()}/operating-projections/export`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: `{"scopeKind":"project","projectId":"project-1","exportKind":"project_operating_ledger_detail","confirmationPassword":"pw","${key}":"a","${key}":"b"}`
    });
    expect(response.status).toBe(400);
    expect(projections.exportView).not.toHaveBeenCalled();
  });

  it.each([
    { occurredFrom: ["2026-09-01", "2026-09-02"] },
    { occurredTo: "2026-02-30" }, { occurredFrom: "2026/09/01" },
    { occurredTo: "2026-09-01T00:00:00Z" }, { rowStatus: "unknown" },
    { rowStatus: ["confirmed"] }, { occurredFrom: "x".repeat(257) }
  ])("rejects invalid export filter %j before export", async (filters) => {
    const response = await fetch(`${await app.getUrl()}/operating-projections/export`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scopeKind: "project", projectId: "project-1",
        exportKind: "project_operating_ledger_detail", confirmationPassword: "pw", ...filters })
    });
    expect(response.status).toBe(400);
    expect(projections.exportView).not.toHaveBeenCalled();
  });

  it("passes all export filters through the HTTP boundary without changing GET contracts", async () => {
    projections.exportView.mockResolvedValueOnce({ fileName: "明细.csv", contentType: "text/csv",
      stream: Readable.from(["完成"]) });
    const response = await fetch(`${await app.getUrl()}/operating-projections/export`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scopeKind: "project", projectId: "project-1",
        exportKind: "project_operating_ledger_detail", confirmationPassword: "pw",
        occurredFrom: "2026-09-01", occurredTo: "2026-09-05", rowStatus: "retroactive_confirmation" })
    });
    expect(response.status).toBe(201);
    await response.text();
    expect(projections.exportView).toHaveBeenCalledWith("finance-query-user", expect.objectContaining({
      occurredFrom: "2026-09-01", occurredTo: "2026-09-05", rowStatus: "retroactive_confirmation"
    }), "pw", "project_operating_ledger_detail");
    expect((await fetch(`${await app.getUrl()}/operating-projections/project/project-1?occurredFrom=2026-09-01`)).status).toBe(400);
  });

  it("preserves every legal detail query field as a validated string", async () => {
    const query = new URLSearchParams({
      asOf: "2026-09-05",
      constructionEnterpriseId: "affiliate-1",
      companyEntityId: "company-1",
      counterpartyId: "owner-1",
      costCategoryCode: "project_management",
      sourceType: "owner_settlement",
      cursor: "cursor-1",
      pageSize: "25"
    });
    const response = await fetch(
      `${await app.getUrl()}/operating-projections/project/project-1/details?${query}`
    );

    expect(response.status).toBe(200);
    expect(projections.getProjectDetailPage).toHaveBeenCalledWith(
      "finance-query-user",
      expect.objectContaining({
        projectId: "project-1",
        asOf: "2026-09-05",
        constructionEnterpriseId: "affiliate-1",
        companyEntityId: "company-1",
        counterpartyId: "owner-1",
        costCategoryCode: "project_management",
        sourceType: "owner_settlement",
        cursor: "cursor-1",
        pageSize: "25"
      })
    );
  });

  it.each([
    "2026/09/05",
    "2026-09-05T00:00:00.000Z",
    "2026-02-30"
  ])("rejects non-canonical or nonexistent asOf %s", async (asOf) => {
    const response = await fetch(
      `${await app.getUrl()}/operating-projections/project/project-1/details?asOf=${encodeURIComponent(asOf)}`
    );
    expect(response.status).toBe(400);
  });

  it.each(["0", "01", "1.0", " 1", "201"])(
    "rejects non-canonical pageSize %s",
    async (pageSize) => {
      const response = await fetch(
        `${await app.getUrl()}/operating-projections/project/project-1/details?pageSize=${encodeURIComponent(pageSize)}`
      );
      expect(response.status).toBe(400);
    }
  );
});
