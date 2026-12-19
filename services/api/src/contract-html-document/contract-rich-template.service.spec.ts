import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { ContractRichTemplateService } from "./contract-rich-template.service";
import { findContractRichTemplateOverride, RICH_TEMPLATE_STORAGE_TYPE } from "./contract-rich-template.store";

const content = {
  title: "  项目补充协议  ",
  introduction: "双方确认调整事项。\r\n请查阅附件。",
  clauses: [["进场", "<img src=x onerror=alert(1)>按约定进场"]],
  signatureNote: "签署前核对版本。"
};

function fixture() {
  const roots: Array<{ id: string; code: string; contractTypeKey: string }> = [];
  const versions: Array<{ id: string; templateId: string; clauseSchema: Prisma.JsonValue; status: string }> = [];
  const client = {
    user: { findUnique: jest.fn(async () => ({ isActive: true })) },
    userPosition: { findMany: jest.fn(async ({ where }: { where: { userId: string; projectId: string | null } }) =>
      where.projectId === null ? [{ positionId: where.userId }] : []) },
    position: { findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map(id => ({ id, key: id }))) },
    $queryRaw: jest.fn(async () => []),
    contractBusinessTemplate: {
      findMany: jest.fn(async () => roots),
      findUnique: jest.fn(async ({ where }: { where: { code: string } }) => roots.find(root => root.code === where.code) ?? null),
      create: jest.fn(async ({ data }: { data: Omit<typeof roots[number], "id"> }) => {
        const root = { ...data, id: "template" };
        roots.push(root);
        return root;
      })
    },
    contractBusinessTemplateVersion: {
      findMany: jest.fn(async () => versions),
      findUnique: jest.fn(async ({ where }: { where: { templateId_versionNo: { templateId: string } } }) =>
        versions.find(item => item.templateId === where.templateId_versionNo.templateId) ?? null),
      create: jest.fn(async ({ data }: { data: Omit<typeof versions[number], "id"> }) => {
        const version = { ...data, id: "version" };
        versions.push(version);
        return version;
      }),
      update: jest.fn(async ({ data }: { data: { clauseSchema: Prisma.JsonValue } }) => Object.assign(versions[0], data))
    }
  };
  const prisma = { ...client, $transaction: <Result>(work: (tx: typeof client) => Promise<Result>) => work(client) };
  const audit = { record: jest.fn<Promise<void>, [unknown, unknown]>().mockResolvedValue(undefined) };
  const pdf = { render: jest.fn<Promise<Buffer>, [string, unknown?, unknown?]>().mockResolvedValue(Buffer.from("%PDF")) };
  return { service: new ContractRichTemplateService(prisma as never, audit as never, pdf as never), client, roots, audit, pdf };
}

describe("合同正文模板管理", () => {
  it("列出内置模板，将发布内容应用到生成读取，并在恢复后继续校验修订号", async () => {
    const { service, client, roots, audit } = fixture();
    const templates = await service.list("contract_director");
    expect(templates.map(template => template.key)).toEqual([
      "material_purchase",
      "equipment_rental",
      "labor_subcontract",
      "professional_subcontract",
      "generic",
      "change_supplement"
    ]);
    expect(templates.every(template => template.revision === 0 && !template.customized)).toBe(true);
    await expect(service.publish("change_supplement", "contract_director", 0, content)).resolves.toMatchObject({
      revision: 1, customized: true, content: { title: "项目补充协议", introduction: "双方确认调整事项。\n请查阅附件。" }
    });
    expect(roots[0].contractTypeKey).toBe(RICH_TEMPLATE_STORAGE_TYPE);
    expect(await findContractRichTemplateOverride(client as never, "change_supplement")).toMatchObject({ title: "项目补充协议" });
    await expect(service.publish("change_supplement", "contract_director", 0, content)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.reset("change_supplement", "super_admin", 1)).resolves.toMatchObject({
      revision: 2, customized: false, content: { title: "合同补充协议" }
    });
    await expect(findContractRichTemplateOverride(client as never, "change_supplement")).resolves.toBeUndefined();
    await expect(service.publish("change_supplement", "contract_director", 1, content)).rejects.toBeInstanceOf(ConflictException);
    expect(audit.record).toHaveBeenCalledTimes(2);
    expect(audit.record).toHaveBeenLastCalledWith(client, expect.objectContaining({
      action: "contract.rich_template.update", actorUserId: "super_admin",
      metadata: { templateKey: "change_supplement", revision: 2, operation: "reset" }
    }));
  });

  it("只为授权岗位预览已校验的未发布样张，模板文字不能执行 HTML", async () => {
    const { service, pdf, audit } = fixture();
    await expect(service.getEditCapability("contract_director")).resolves.toEqual({ canEdit: true });
    await expect(service.getEditCapability("contract_staff")).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.list("contract_staff")).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.preview("change_supplement", "contract_staff", content)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.preview("change_supplement", "super_admin", { ...content, clauses: [["进场", " "]] }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.preview("change_supplement", "super_admin", content)).resolves.toEqual(Buffer.from("%PDF"));
    const [html, attachments, options] = pdf.render.mock.calls[0];
    expect(attachments).toEqual([]);
    expect(options).toEqual({ draftWatermark: true });
    for (const value of ["滨河产业园", "新增钢筋供应", "甲方盖章", "乙方盖章", "签署前核对版本。", "&lt;img"]) {
      expect(html).toContain(value);
    }
    expect(html).not.toContain("<img");
    expect(audit.record).not.toHaveBeenCalled();

    const professionalTemplate = (await service.list("contract_director")).find(item => item.key === "professional_subcontract")!;
    expect(professionalTemplate).toMatchObject({ builtInTitle: "专业分包合同", revision: 0, customized: false });
    await expect(service.preview("professional_subcontract", "contract_director", professionalTemplate.content)).resolves.toEqual(Buffer.from("%PDF"));
    const [professionalHtml] = pdf.render.mock.calls[1];
    expect(professionalHtml).toContain("专业分包合同");
    expect(professionalHtml).toContain("地下室防水专业分包");
    expect(professionalHtml).toContain("9%");
  });
});
