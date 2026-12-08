import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { ContractTemplateService } from "./contract-template.service";

describe("ContractTemplateService", () => {
  const audit = {
    record: jest.fn()
  };

  beforeEach(() => {
    audit.record.mockReset();
  });

  const validSchema = {
    fields: [{ key: "field1", label: "Field 1", type: "text" as const }],
    bills: [],
    clauses: [],
    attachments: [],
    validations: []
  };

  const governedBill = {
    key: "main_bill",
    name: "主清单",
    amountRole: "included" as const,
    pricingMode: "tax_inclusive" as const,
    quantityScale: 2,
    unitPriceScale: 2,
    columns: [
      { key: "itemName", label: "项目名称", type: "text" as const, required: true }
    ]
  };

  const zeroTaxRateField = {
    key: "taxRatePercent",
    label: "税率(%)",
    type: "single_select" as const,
    required: true,
    options: [
      { label: "0%", value: "0" },
      { label: "13%", value: "13" }
    ]
  };

  it("returns supervisor template detail with descending versions and complete schemas", async () => {
    const template = {
      id: "template-1",
      code: "TPL-001",
      businessCode: "合同模板-钢材采购-V1",
      name: "钢材采购合同模板",
      contractTypeKey: "material_purchase",
      status: "published",
      createdByUserId: "contract-staff-1",
      createdAt: new Date("2026-07-10T00:00:00.000Z"),
      updatedAt: new Date("2026-07-11T00:00:00.000Z")
    };
    const versions = [
      {
        id: "version-2",
        templateId: "template-1",
        versionNo: 2,
        status: "draft",
        fieldSchema: validSchema.fields,
        billSchema: validSchema.bills,
        clauseSchema: validSchema.clauses,
        attachmentSchema: validSchema.attachments,
        validationSchema: validSchema.validations,
        submittedByUserId: null,
        publishedByUserId: null,
        publishedAt: null,
        stoppedAt: null,
        revokedAt: null,
        changeSummary: "补充字段",
        createdAt: new Date("2026-07-11T00:00:00.000Z"),
        updatedAt: new Date("2026-07-11T00:00:00.000Z")
      },
      {
        id: "version-1",
        templateId: "template-1",
        versionNo: 1,
        status: "published",
        fieldSchema: [],
        billSchema: [],
        clauseSchema: [],
        attachmentSchema: [],
        validationSchema: [],
        submittedByUserId: "contract-staff-1",
        publishedByUserId: "contract-director-1",
        publishedAt: new Date("2026-07-10T08:00:00.000Z"),
        stoppedAt: null,
        revokedAt: null,
        changeSummary: "首次发布",
        createdAt: new Date("2026-07-10T00:00:00.000Z"),
        updatedAt: new Date("2026-07-10T08:00:00.000Z")
      }
    ];
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "position-1" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "position-1", key: "contract_director" }]) },
      contractBusinessTemplate: { findUnique: jest.fn().mockResolvedValue(template) },
      contractBusinessTemplateVersion: { findMany: jest.fn().mockResolvedValue(versions) },
      contractScenarioTemplateMapping: { findFirst: jest.fn().mockResolvedValue(null) },
      contractVersion: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new ContractTemplateService(prisma, audit as never);

    await expect(service.getTemplate("template-1", "staff-1")).resolves.toEqual({
      template,
      versions: [
        expect.objectContaining({ id: "version-2", versionNo: 2, schema: validSchema }),
        expect.objectContaining({
          id: "version-1",
          versionNo: 1,
          schema: { fields: [], bills: [], clauses: [], attachments: [], validations: [] }
        })
      ]
    });
    expect(tx.contractBusinessTemplateVersion.findMany).toHaveBeenCalledWith({
      where: { templateId: "template-1", status: { not: "discarded" } },
      orderBy: { versionNo: "desc" }
    });
    expect(audit.record).not.toHaveBeenCalled();
    const result = await service.getTemplate("template-1", "staff-1");
    expect(result.versions[0]?.availableActions).toContainEqual(
      expect.objectContaining({ key: "discard_version", enabled: true })
    );
    expect(result.versions[0]?.availableActions).toContainEqual(
      expect.objectContaining({
        key: "risk_stop",
        enabled: false,
        disabledReason: expect.stringContaining("只有已发布的业务模板版本可以风险停用")
      })
    );
    expect(result.versions[1]?.availableActions).toContainEqual(
      expect.objectContaining({ key: "discard_version", enabled: false })
    );
    expect(result.versions[1]?.availableActions).toContainEqual(
      expect.objectContaining({
        key: "risk_stop",
        enabled: true,
        disabledReason: null
      })
    );
  });

  it("only enables the server risk-stop action for a director and an unmapped published version", async () => {
    const version = {
      id: "version-1",
      templateId: "template-1",
      versionNo: 1,
      status: "published",
      fieldSchema: [],
      billSchema: [],
      clauseSchema: [],
      attachmentSchema: [],
      validationSchema: [],
      submittedByUserId: "staff-1",
      publishedByUserId: "director-1",
      publishedAt: new Date("2026-07-10T08:00:00.000Z"),
      stoppedAt: null,
      revokedAt: null,
      changeSummary: "首次发布",
      createdAt: new Date("2026-07-10T00:00:00.000Z"),
      updatedAt: new Date("2026-07-10T08:00:00.000Z")
    };
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "position-1" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "position-1", key: "contract_director" }]) },
      contractBusinessTemplate: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-1",
          code: "TPL-001",
          name: "采购合同模板",
          contractTypeKey: "material_purchase",
          status: "published"
        })
      },
      contractBusinessTemplateVersion: { findMany: jest.fn().mockResolvedValue([version]) },
      contractScenarioTemplateMapping: { findFirst: jest.fn().mockResolvedValue(null) },
      contractVersion: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const service = new ContractTemplateService(
      { $transaction: jest.fn(async (callback) => callback(tx)) } as never,
      audit as never
    );

    const result = await service.getTemplate("template-1", "director-1");

    expect(result.versions[0]?.availableActions).toContainEqual(
      expect.objectContaining({
        key: "risk_stop",
        label: "风险停用",
        kind: "danger",
        enabled: true,
        disabledReason: null
      })
    );
  });

  it("disables the server risk-stop action while an active scenario mapping exists", async () => {
    const version = {
      id: "version-1",
      templateId: "template-1",
      versionNo: 1,
      status: "published",
      fieldSchema: [],
      billSchema: [],
      clauseSchema: [],
      attachmentSchema: [],
      validationSchema: [],
      submittedByUserId: "staff-1",
      publishedByUserId: "director-1",
      publishedAt: new Date("2026-07-10T08:00:00.000Z"),
      stoppedAt: null,
      revokedAt: null,
      changeSummary: "首次发布",
      createdAt: new Date("2026-07-10T00:00:00.000Z"),
      updatedAt: new Date("2026-07-10T08:00:00.000Z")
    };
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "position-1" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "position-1", key: "contract_director" }]) },
      contractBusinessTemplate: {
        findUnique: jest.fn().mockResolvedValue({
          id: "template-1",
          code: "TPL-001",
          name: "采购合同模板",
          contractTypeKey: "material_purchase",
          status: "published"
        })
      },
      contractBusinessTemplateVersion: { findMany: jest.fn().mockResolvedValue([version]) },
      contractScenarioTemplateMapping: {
        findFirst: jest.fn().mockResolvedValue({ id: "mapping-1", active: true })
      },
      contractVersion: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const service = new ContractTemplateService(
      { $transaction: jest.fn(async (callback) => callback(tx)) } as never,
      audit as never
    );

    const result = await service.getTemplate("template-1", "director-1");

    expect(result.versions[0]?.availableActions).toContainEqual(
      expect.objectContaining({
        key: "risk_stop",
        enabled: false,
        disabledReason: "该模板版本仍有启用的业务场景映射，请先停用映射"
      })
    );
    expect(tx.contractScenarioTemplateMapping.findFirst).toHaveBeenCalledWith({
      where: { businessTemplateVersionId: "version-1", active: true },
      select: { id: true }
    });
  });

  it("returns a fixed not-found error for missing template detail", async () => {
    const tx = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "position-1" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "position-1", key: "contract_staff" }]) },
      contractBusinessTemplate: { findUnique: jest.fn().mockResolvedValue(null) },
      contractBusinessTemplateVersion: { findMany: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    } as unknown as PrismaService;
    const service = new ContractTemplateService(prisma, audit as never);

    await expect(service.getTemplate("missing-template", "staff-1")).rejects.toEqual(
      new NotFoundException("业务模板不存在")
    );
    expect(tx.contractBusinessTemplateVersion.findMany).not.toHaveBeenCalled();
  });

  it("keeps legacy published precision and zero-percent options readable without rewriting them", async () => {
    const legacySchema = {
      fields: [zeroTaxRateField],
      bills: [{ ...governedBill, quantityScale: 3 }],
      clauses: [],
      attachments: [],
      validations: []
    };
    const template = {
      id: "template-legacy",
      status: "published"
    };
    const version = {
      id: "version-legacy",
      templateId: "template-legacy",
      versionNo: 1,
      status: "published",
      fieldSchema: legacySchema.fields,
      billSchema: legacySchema.bills,
      clauseSchema: [],
      attachmentSchema: [],
      validationSchema: [],
      submittedByUserId: "contract-staff-1",
      publishedByUserId: "contract-director-1",
      publishedAt: new Date("2026-07-01T00:00:00.000Z"),
      stoppedAt: null,
      revokedAt: null,
      changeSummary: "历史模板",
      createdAt: new Date("2026-07-01T00:00:00.000Z"),
      updatedAt: new Date("2026-07-01T00:00:00.000Z")
    };
    const tx = {
        contractBusinessTemplate: {
          findUnique: jest.fn().mockResolvedValue(template)
        },
        contractBusinessTemplateVersion: {
          findMany: jest.fn().mockResolvedValue([version])
        },
        contractScenarioTemplateMapping: { findFirst: jest.fn().mockResolvedValue(null) },
        contractVersion: { findFirst: jest.fn().mockResolvedValue(null) },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "position-1" }]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "position-1", key: "contract_staff" }]) }
      };
    const service = new ContractTemplateService(
      { $transaction: jest.fn(async (callback) => callback(tx)) } as never,
      audit as never
    );

    await expect(service.getTemplate("template-legacy", "staff-1")).resolves.toMatchObject({
      versions: [
        {
          id: "version-legacy",
          schema: legacySchema
        }
      ]
    });
  });

  it("listPublished returns only templates with a published version", async () => {
    const newestPublishedSchema = {
      fields: [
        {
          key: "supplier_name",
          label: "供应商名称",
          type: "text",
          required: true,
          defaultValue: "不得下发",
          group: "主体信息",
          visibleWhen: { fieldKey: "kind", operator: "eq", value: "supplier" }
        }
      ],
      bills: [
        {
          key: "materials",
          name: "材料清单",
          amountRole: "included",
          pricingMode: "tax_inclusive",
          quantityScale: 3,
          unitPriceScale: 2,
          columns: [
            { key: "material_name", label: "材料名称", type: "text", required: true }
          ]
        }
      ],
      clauses: [
        {
          key: "payment",
          title: "付款约定",
          numberingMode: "automatic",
          required: true,
          standardClauseVersionId: "clause-version-secret",
          content: { text: "不得下发的条款正文" }
        }
      ],
      attachments: [
        { key: "quote", name: "报价单", required: true, mustBeValid: true }
      ],
      validations: [
        {
          key: "payment-check",
          level: "block",
          targetClauseKey: "payment",
          requiredPhrases: ["不得下发"],
          message: "请补齐付款约定"
        }
      ]
    };
    const tx = {
      contractBusinessTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-2",
            templateId: "template-published",
            versionNo: 2,
            fieldSchema: newestPublishedSchema.fields,
            billSchema: newestPublishedSchema.bills,
            clauseSchema: newestPublishedSchema.clauses,
            attachmentSchema: newestPublishedSchema.attachments,
            validationSchema: newestPublishedSchema.validations
          },
          {
            id: "version-1",
            templateId: "template-published",
            versionNo: 1,
            fieldSchema: [{ key: "old", label: "旧版字段", type: "text" }],
            billSchema: [],
            clauseSchema: [],
            attachmentSchema: [],
            validationSchema: []
          }
        ])
      },
      contractBusinessTemplate: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "template-published",
            code: "TPL-PUB",
            businessCode: "合同模板-采购-V1",
            name: "采购合同模板",
            contractTypeKey: "procurement",
            createdByUserId: "internal-user",
            createdAt: new Date("2026-07-01T00:00:00.000Z"),
            updatedAt: new Date("2026-07-02T00:00:00.000Z")
          }
        ])
      }
    };
    const prisma = {
      ...tx,
      $transaction: jest.fn(
        async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractTemplateService(prisma, audit as never);

    const result = await service.listPublished();

    // version lookup restricted to published status
    expect(
      tx.contractBusinessTemplateVersion.findMany
    ).toHaveBeenCalledWith({
      where: { status: "published" },
      select: {
        id: true,
        templateId: true,
        versionNo: true,
        fieldSchema: true,
        billSchema: true,
        clauseSchema: true,
        attachmentSchema: true,
        validationSchema: true
      },
      orderBy: { versionNo: "desc" }
    });
    // template query restricted to the published template ids only
    expect(tx.contractBusinessTemplate.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["template-published"] }, NOT: { contractTypeKey: "rich_contract_body" } },
      select: {
        id: true,
        code: true,
        businessCode: true,
        name: true,
        contractTypeKey: true
      },
      orderBy: { createdAt: "asc" }
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead
    });
    expect(result.map((t: { id: string }) => t.id)).toEqual(["template-published"]);
    expect(result).toEqual([
      {
        id: "template-published",
        code: "TPL-PUB",
        businessCode: "合同模板-采购-V1",
        name: "采购合同模板",
        contractTypeKey: "procurement",
        status: "published",
        versionId: "version-2",
        versionNo: 2,
        usagePreview: {
          fields: [
            {
              label: "供应商名称",
              type: "text",
              required: true,
              group: "主体信息",
              conditional: true
            }
          ],
          bills: [
            {
              name: "材料清单",
              amountRole: "included",
              pricingMode: "tax_inclusive",
              columns: [{ label: "材料名称", type: "text", required: true }]
            }
          ],
          clauses: [{ title: "付款约定", required: true }],
          attachments: [{ name: "报价单", required: true, mustBeValid: true }],
          validations: [{ level: "block", message: "请补齐付款约定" }]
        }
      }
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("旧版字段");
    expect(serialized).not.toContain("不得下发");
    expect(serialized).not.toContain("clause-version-secret");
    expect(serialized).not.toContain("internal-user");
    expect(serialized).not.toContain("2026-07-01");
    expect(audit.record).not.toHaveBeenCalled();
    expect(result.map((t: { id: string }) => t.id)).not.toContain("template-draft");
    expect(result.map((t: { id: string }) => t.id)).not.toContain("template-stopped");
  });

  it("fails closed with one fixed error when a published schema is malformed", async () => {
    const tx = {
      contractBusinessTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-broken",
            templateId: "template-broken",
            versionNo: 1,
            fieldSchema: { secret: "不得泄漏" },
            billSchema: [],
            clauseSchema: [],
            attachmentSchema: [],
            validationSchema: []
          }
        ])
      },
      contractBusinessTemplate: {
        findMany: jest.fn().mockResolvedValue([
          { id: "template-broken", name: "异常模板", contractTypeKey: "procurement" }
        ])
      }
    };
    const prisma = {
      ...tx,
      $transaction: jest.fn(
        async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractTemplateService(prisma, audit as never);

    await expect(service.listPublished()).rejects.toEqual(
      new BadRequestException("已发布业务模板结构异常，请联系合同部主管处理")
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("listPublished returns empty when no template has a published version", async () => {
    const tx = {
      contractBusinessTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([])
      },
      contractBusinessTemplate: {
        findMany: jest.fn()
      }
    };
    const prisma = {
      ...tx,
      $transaction: jest.fn(
        async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)
      )
    } as unknown as PrismaService;
    const service = new ContractTemplateService(prisma, audit as never);

    const result = await service.listPublished();

    expect(result).toEqual([]);
    expect(tx.contractBusinessTemplate.findMany).not.toHaveBeenCalled();
  });

  it("listPublishedClauses returns latest published version content with clause metadata", async () => {
    const prisma = {
      standardClauseVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-2",
            clauseId: "clause-published",
            versionNo: 2,
            title: "付款条款 v2",
            content: { text: "结算确认后30天内付款。" }
          },
          {
            id: "version-1",
            clauseId: "clause-published",
            versionNo: 1,
            title: "付款条款 v1",
            content: { text: "旧付款条款。" }
          }
        ])
      },
      standardClause: {
        findMany: jest.fn().mockResolvedValue([
          { id: "clause-published", code: "CLS-PUB", name: "付款标准条款", category: "payment" }
        ])
      }
    } as unknown as PrismaService;
    const service = new ContractTemplateService(prisma, audit as never);

    const result = await service.listPublishedClauses("payment");

    expect((prisma.standardClauseVersion.findMany as jest.Mock)).toHaveBeenCalledWith({
      where: { status: "published" },
      select: { id: true, clauseId: true, versionNo: true, title: true, content: true },
      orderBy: [{ clauseId: "asc" }, { versionNo: "desc" }]
    });
    expect((prisma.standardClause.findMany as jest.Mock)).toHaveBeenCalledWith({
      where: { id: { in: ["clause-published"] }, category: "payment" },
      orderBy: { createdAt: "asc" }
    });
    expect(result).toEqual([
      {
        standardClauseVersionId: "version-2",
        versionId: "version-2",
        versionNo: 2,
        title: "付款条款 v2",
        content: { text: "结算确认后30天内付款。" },
        clauseId: "clause-published",
        code: "CLS-PUB",
        name: "付款标准条款",
        category: "payment"
      }
    ]);
  });

  it("permanently removes retired business template & clause write methods", () => {
    for (const m of ["createTemplate","updateDraftVersion","cloneVersion","discardVersion","submitVersion","publishVersion","revokeVersion","createClause","submitClauseVersion","discardClauseVersion","publishClauseVersion"]) {
      expect(m in ContractTemplateService.prototype).toBe(false);
    }
  });
});
