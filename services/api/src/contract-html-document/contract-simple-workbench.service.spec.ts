import { BadRequestException, NotFoundException } from "@nestjs/common";
import * as ExcelJS from "exceljs";
import { Readable } from "node:stream";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { ContractV2SubmissionService } from "../contract/contract-v2-submission.service";
import { ContractHtmlDocumentService } from "./contract-html-document.service";
import { ContractSimpleWorkbenchService } from "./contract-simple-workbench.service";
import { exportSimpleBill, importSimpleBill } from "./contract-simple-workbench-excel";
import { computeSimpleSourceSha256, normalizeNotionBill, simpleContractPdfName } from "./contract-simple-workbench.types";
import { contractCounterpartyScanObjectPrefix, contractQualificationObjectPrefix, contractRichBodyObjectPrefix } from "../file/contract-rich-body-file";
import type { UploadPrivateFileInput } from "../file/file.service";

const actor = "handler";
const projectId = randomUUID();
const versionId = randomUUID();
const pdf = Buffer.from("%PDF-1.7 sample");
const upload = (buffer: Buffer, originalname: string, mimetype = "application/pdf") =>
  ({ buffer, originalname, mimetype, size: buffer.length });
const existingCompany = { id: "company", currentVersionNo: 1, name: "项目甲方", isActive: true, dataStatus: "complete" };
const companyVersion = { ...existingCompany, id: "company-v1", companyEntityId: existingCompany.id, versionNo: 1,
  unifiedSocialCreditCode: "code", registeredAddress: "地址" };

function fixture() {
  const contract: Record<string, unknown> = { id: randomUUID(), ownerUserId: actor, source: "system", projectId, voidedAt: null };
  const version = { id: versionId, status: "draft", draftRevision: 1, documentContentRevision: 1, contractId: contract.id,
    draftData: {} as Record<string, unknown>, amountCents: 0n, versionNo: 1, changeType: "original", endedAt: null };
  const history = new Map<string, { roleKey: string; snapshot: Record<string, unknown> }>();
  const stored = new Map<string, { objectKey: string; id: string; storageStatus: string; contentSha256: string;
    mimeType: string; originalName: string; sizeBytes: number; buffer: Buffer }>();
  let links: { slotKey: string; fileId: string; displayOrder: number }[] = [];
  const tx = {
    $queryRaw: jest.fn(async ({ text }: Prisma.Sql) => {
      if (text.includes('FROM "ContractVersion" v JOIN "AuditLog"')) return [{ actorUserId: actor }];
      if (text.includes('FOR UPDATE OF cv')) return [version];
      if (text.includes('FOR UPDATE OF c')) return [contract];
      return [];
    }),
    project: { findUnique: jest.fn(async () => ({ isActive: true, name: "项目" })) },
    projectParticipatingCompany: {
      findFirst: jest.fn(async () => ({ companyEntityId: existingCompany.id, companyNameSnapshot: existingCompany.name })),
      findMany: jest.fn(async () => [{ id: "participant" }])
    },
    companyEntity: { findUnique: jest.fn(async () => existingCompany) },
    companyEntityVersion: { findUnique: jest.fn(async () => companyVersion) },
    contract: {
      findFirst: jest.fn<Promise<unknown>, []>().mockResolvedValue(null),
      findMany: jest.fn(async () => [{ code: "HT-2000-999" }]),
      findUnique: jest.fn(async () => contract),
      create: jest.fn(async ({ data }) => Object.assign(contract, data)),
      update: jest.fn(async ({ data }) => Object.assign(contract, data))
    },
    contractVersion: {
      findFirst: jest.fn<Promise<unknown>, []>().mockResolvedValue(null),
      findUnique: jest.fn(async () => version),
      create: jest.fn(async ({ data }) => Object.assign(version, data)),
      update: jest.fn(async ({ data }) => {
        if (typeof data.draftRevision === "object") data.draftRevision = version.draftRevision + data.draftRevision.increment;
        return Object.assign(version, data);
      })
    },
    contractDraftAttachment: {
      findMany: jest.fn(async ({ where }) => links.filter(link => !where.slotKey || link.slotKey === where.slotKey)),
      findFirst: jest.fn(async ({ where }) => links.filter(link => link.slotKey === where.slotKey).at(-1)),
      create: jest.fn(async ({ data }) => links.push(data)),
      deleteMany: jest.fn(async ({ where }) => { links = links.filter(link => link.fileId !== where.fileId); })
    },
    contractPartySnapshot: {
      findMany: jest.fn(async () => [...history.values()]),
      findUnique: jest.fn(async ({ where }) => history.get(where.contractVersionId_roleKey_displayOrder.roleKey)),
      upsert: jest.fn(async ({ create }) => history.set(create.roleKey, create))
    },
    contractFormalFile: { findMany: jest.fn(async () => []) },
    paymentTermsVersion: { findFirst: jest.fn(async () => null) },
    fileObject: {
      findMany: jest.fn(async ({ where }) => [...stored.values()].filter(file => where.id.in.includes(file.id))),
      findUnique: jest.fn(async ({ where }) => stored.get(where.id))
    },
    contractBusinessTemplate: { findUnique: jest.fn(async () => null) },
    contractNumberTombstone: { findMany: jest.fn(async () => []), findUnique: jest.fn(async () => null) },
    contractBill: { findMany: jest.fn(async () => []) },
    contractBillRow: { createMany: jest.fn(), findMany: jest.fn(async () => []) },
    approvalInstance: {
      create: jest.fn(async ({ data }) => ({ ...data, id: randomUUID() }))
    },
    contractDraftSubmissionRequest: {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async ({ data }) => data)
    }
  };
  const prisma = { ...tx, $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
  const visibility = {
    visibleRequestedProjectIdsInTransaction: jest.fn(async () => [projectId]),
    effectiveRoleScopesInTransaction: jest.fn(async () => ({ globalRoleKeys: [], projectRoleKeys: ["contract_staff"] }))
  };
  const contractRead = { assertCanReadVersionFile: jest.fn(async (_db: unknown, _id: string, user: string) => {
    if (![actor, "approver"].includes(user)) throw new NotFoundException("未找到有权读取的合同文档");
  }) };
  const audit = { record: jest.fn() };
  const fileService = {
    uploadPrivateFile: jest.fn(async (input: UploadPrivateFileInput) => {
      const prefix = input.contractQualificationVersionId ? contractQualificationObjectPrefix(input.contractQualificationVersionId)
        : input.contractCounterpartyScanVersionId ? contractCounterpartyScanObjectPrefix(input.contractCounterpartyScanVersionId)
        : contractRichBodyObjectPrefix(input.contractRichBodyVersionId!);
      const id = randomUUID();
      const file = { id, objectKey: prefix + id, contentSha256: createHash("sha256").update(input.buffer).digest("hex"),
        storageStatus: "active", sizeBytes: input.sizeBytes, originalName: input.originalName, mimeType: input.mimeType, buffer: input.buffer };
      stored.set(id, file);
      return file;
    }),
    getFileBuffer: jest.fn(async (id: string) => ({ file: stored.get(id), buffer: stored.get(id)!.buffer })),
    discardUnlinkedGeneratedFiles: jest.fn(),
    discardUnlinkedContractRichBodyPdf: jest.fn()
  };
  const freeze = { assertCanWrite: jest.fn(), isFrozen: () => false };
  const workbench = new ContractSimpleWorkbenchService(prisma as never, visibility as never, contractRead as never,
    fileService as never, audit as never, freeze as never);
  const documents = new ContractHtmlDocumentService(prisma as never, visibility as never, contractRead as never, audit as never,
    fileService as never, { render: jest.fn(async () => pdf) } as never, freeze as never);
  const notifications = { queue: jest.fn(), afterCommit: jest.fn() };
  const routes = { freezeNewContractRoute: jest.fn(async () => [{
    name: "合同部主管", mode: "any", roleKeys: ["contract_director"], executionMode: "parallel", protocolVersion: 1, approvedRoleKeys: []
  }]) };
  const submissions = new ContractV2SubmissionService(prisma as never, fileService as never, routes as never,
    {} as never, audit as never, {} as never, notifications as never);
  return { workbench, documents, tx, version, stored, fileService, visibility, history, submissions, notifications };
}

const minimal = { projectId, contractName: "材料合同" };
const tagBill = {
  columns: [{ id: "label", name: "标签<>", type: "multi_select", options: ["红", "蓝"] }],
  rows: [{ id: "row", cells: { name: "钢材", quantity: 2, unitPrice: 6.123, label: ["红", "蓝"] } }]
};

it("用项目和名称新建保存并返回同一份快照，无清单或旧结算模式前置", async () => {
  const { workbench, tx, history } = fixture();
  const initial = await workbench.create(actor, minimal);
  expect(initial).toEqual(await workbench.get(versionId, actor));
  expect(initial.form).toMatchObject({ contractName: minimal.contractName, partyA: { name: "项目甲方" }, partyB: { name: "" }, amountYuan: null });
  expect(initial.form.contractNo).toMatch(/^HT-\d{4}-\d{3,}$/u);
  expect(initial.readiness).toMatchObject({ canSaveDraft: true, canSubmitApproval: false });
  const saved = await workbench.save(versionId, actor, { form: { contractNo: "自定义-01", partyB: { name: "新乙方" }, amountYuan: 32.456 } });
  expect(saved.contract).toMatchObject({ code: "自定义-01", counterparty: "新乙方" });
  expect(saved.version).toMatchObject({ draftRevision: 2, amountCents: "3246" });
  expect(history.get("party_b")?.snapshot.name).toBe("新乙方");
  expect(saved.readiness.hasCoreFields).toBe(true);
  expect(JSON.stringify(saved.readiness)).not.toMatch(/结算模式|清单|资质/u);
  expect(tx.contractBillRow.createMany).not.toHaveBeenCalled();
});

it("从同项目原合同继承甲乙方并创建独立补充协议，保留原合同依据", async () => {
  const { workbench, documents, tx, version } = fixture();
  tx.contract.findFirst.mockResolvedValueOnce({
    id: "original", projectId, name: "原合同", code: "HT-OLD", companyEntityName: "项目甲方",
    counterparty: "原乙方", contractTypeKey: "material_purchase"
  });
  tx.contractVersion.findFirst.mockResolvedValueOnce({
    id: "original-version", status: "effective", changeType: "original", signingSubjectType: "our_company",
    draftData: { contractBasics: { relationship: "inside" } }, amountCents: 30000n, amountYuan: new Prisma.Decimal(300)
  });
  const created = await workbench.create(actor, { ...minimal, originalContractId: "original", contractName: "补充协议" });
  expect(created.form).toMatchObject({
    contractTypeKey: "change_supplement", amountYuan: null, partyA: { name: "项目甲方" }, partyB: { name: "原乙方" }
  });
  expect(version.draftData.simpleOriginalContract).toMatchObject({ id: "original", versionId: "original-version", code: "HT-OLD" });
  expect((await documents.generate(versionId, actor, {})).document.html).toContain("原合同：原合同（HT-OLD）");
});

it("编号冲突返回清晰的业务错误，权限按项目和经办人限制", async () => {
  const { workbench, tx, visibility } = fixture();
  tx.contract.findFirst.mockResolvedValueOnce({ id: "another" });
  await expect(workbench.create(actor, { ...minimal, contractNo: "重复编号" })).rejects.toThrow("该合同编号已被使用，请更换后重试");
  await workbench.create(actor, minimal);
  tx.contract.update.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Duplicate", {
    code: "P2002", clientVersion: "5", meta: { target: ["code"] }
  }));
  await expect(workbench.save(versionId, actor, { contractNo: "并发编号" })).rejects.toBeInstanceOf(BadRequestException);
  await expect(workbench.save(versionId, "approver", minimal)).rejects.toMatchObject({ status: 403 });
  visibility.visibleRequestedProjectIdsInTransaction.mockResolvedValueOnce([]);
  await expect(workbench.create(actor, minimal)).rejects.toMatchObject({ status: 403 });
});

it("锁定系统列、规范自定义列和手工金额，重新计算总计", () => {
  const value = normalizeNotionBill({
    columns: [...tagBill.columns, { id: "label", name: "重复" }, { id: "__proto__", name: "无效" }],
    rows: [...tagBill.rows, { id: "row", cells: { name: "运费", quantity: 9, unitPrice: 9, amount: "7.235" }, amountManual: true }],
    totalAmountYuan: 999
  });
  expect(value.columns).toHaveLength(12);
  expect(value.columns.slice(0, 11).every(column => column.locked)).toBe(true);
  expect(value.rows.map(row => row.cells.amountInclTax)).toEqual([12.25, 7.24]);
  expect(value.rows.map(row => row.id)).toEqual(["row", "row-2"]);
  expect(value.totalAmountYuan).toBe(19.49);
  expect(normalizeNotionBill(value)).toEqual(value);
});

it.each([
  ["incl", "unitPriceInclTax", 113, 10366.97, 933.03, 11300],
  ["excl", "unitPriceExclTax", 100, 10000, 900, 10900]
] as const)("保存及重算 %s 输入模式、三项小计和合同价税", async (priceInputMode, priceKey, price, net, tax, gross) => {
  const { workbench, version } = fixture();
  const cells = { quantity: 100, taxRate: 13, [priceKey]: price };
  const draft = await workbench.create(actor, { ...minimal, notionBill: { rows: [{ id: "row", cells, priceInputMode }] } });
  expect(draft.form).toMatchObject({ amountYuan: 11300, taxRatePercent: "13" });
  expect(draft.notionBill.rows[0].cells).toMatchObject({
    unitPriceExclTax: 100, unitPriceInclTax: 113, amountExclTax: 10000, taxAmount: 1300, amountInclTax: 11300
  });
  const edited = await workbench.save(versionId, actor, { notionBill: {
    ...draft.notionBill, rows: [{ ...draft.notionBill.rows[0], cells: { ...draft.notionBill.rows[0].cells, taxRate: 9 } }]
  } });
  expect(edited.form).toMatchObject({ amountYuan: gross, taxRatePercent: "9" });
  expect(version.amountCents).toBe(BigInt(gross * 100));
  expect(edited.notionBill.rows[0]).toMatchObject({ priceInputMode, cells: {
    [priceKey]: price, amountExclTax: net, taxAmount: tax, amountInclTax: gross
  } });
  expect(edited.notionBill).toMatchObject({
    totalAmountExclTaxYuan: net, totalTaxAmountYuan: tax, totalAmountInclTaxYuan: gross, totalAmountYuan: gross
  });
  expect(net + tax).toBe(gross);
});

it("读取旧草稿时保留含税金额、手工金额和自定义列，并使用合同税率", () => {
  const value = normalizeNotionBill({
    columns: [{ id: "u", systemKey: "unitPrice" }, { id: "a", systemKey: "amount" },
      { id: "taxRate", name: "旧自定义列", type: "text" }],
    rows: [{ id: "auto", cells: { quantity: 100, u: 113, a: 11300, taxRate: "保留" } },
      { id: "manual", amountManual: true, cells: { a: 113 } }]
  }, "13");
  expect(value.rows[0]).toMatchObject({ priceInputMode: "incl", cells: {
    unitPriceInclTax: 113, unitPriceExclTax: 100, amountInclTax: 11300, amountExclTax: 10000, taxAmount: 1300, taxRate: 13
  } });
  const custom = value.columns.find(column => column.name === "旧自定义列")!;
  expect(value.rows[0].cells[custom.id]).toBe("保留");
  expect(value.rows[1]).toMatchObject({ amountManual: true, cells: { amountInclTax: 113, amountExclTax: 100, taxAmount: 13 } });
  expect(normalizeNotionBill(value)).toEqual(value);
});

it("导入正式与旧版 CSV，导出 XLSX 的十一列及对齐的三项合计可以回读", async () => {
  const csv = Buffer.from('﻿品名,规格,单位,数量,税率,不含税单价,含税单价,不含税金额,税金,含税金额,备注,自定义\r\n"钢材,普通",规格一,套,100,13%,100,113,10000,1300,11300,验收,"两项"\r\n');
  const imported = await importSimpleBill(upload(csv, "合同清单.csv", "text/csv"));
  expect(imported.columns.slice(0, 11).map(column => column.name)).toEqual([
    "名称", "规格型号", "单位", "数量", "税率(%)", "不含税单价(元)", "含税单价(元)",
    "不含税合价(元)", "税金(元)", "含税合价(元)", "备注"
  ]);
  expect(imported.rows[0].cells).toMatchObject({ name: "钢材,普通", taxRate: 13, "import-12": "两项" });
  const xlsx = await exportSimpleBill(imported);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.read(Readable.from([xlsx]));
  const totals = workbook.worksheets[0].getRow(3);
  expect([1, 8, 9, 10].map(column => totals.getCell(column).value)).toEqual(["合计", 10000, 1300, 11300]);
  expect(totals.font?.bold).toBe(true);
  expect(await importSimpleBill(upload(xlsx, "合同清单.xlsx"))).toEqual(imported);
  const legacy = await importSimpleBill(upload(Buffer.from("品名,数量,单价,金额\n钢材,2,5,9.25"), "旧清单.csv"));
  expect(legacy.rows[0]).toMatchObject({ amountManual: true, cells: { unitPriceInclTax: 5, amountInclTax: 9.25 } });
  await expect(importSimpleBill(upload(Buffer.from("not excel"), "bad.xlsx"))).rejects.toThrow("无法读取合同清单");
});

it("平铺附件区分用途，校验文件内容，允许有权审批人预览并拒绝跨版本和删除后的引用", async () => {
  const { workbench, fileService, version, stored } = fixture();
  await workbench.create(actor, minimal);
  await expect(workbench.upload(versionId, actor, "qualification", upload(Buffer.from("bad"), "资质.pdf"))).rejects.toMatchObject({ status: 400 });
  expect(fileService.uploadPrivateFile).not.toHaveBeenCalled();
  const qualification = await workbench.upload(versionId, actor, "qualification", upload(pdf, "资质.pdf"));
  const scan = await workbench.upload(versionId, actor, "counterparty_scan", upload(pdf, "盖章.pdf"));
  expect(scan).toMatchObject({ qualificationFiles: [{ originalName: "资质.pdf" }], counterpartyScans: [{ originalName: "盖章.pdf" }],
    readiness: { hasCounterpartyScan: true } });
  await expect(workbench.readFile(versionId, "approver", qualification.file.id)).resolves.toMatchObject({ fileName: "资质.pdf", buffer: pdf });
  await expect(workbench.readFile(versionId, "outside", qualification.file.id)).rejects.toMatchObject({ status: 404 });
  const record = stored.get(qualification.file.id)!;
  record.objectKey = contractQualificationObjectPrefix(randomUUID()) + "wrong.pdf";
  await expect(workbench.readFile(versionId, actor, qualification.file.id)).rejects.toMatchObject({ status: 404 });
  expect((await workbench.removeFile(versionId, actor, scan.file.id)).counterpartyScans).toEqual([]);
  await expect(workbench.readFile(versionId, actor, scan.file.id)).rejects.toMatchObject({ status: 404 });
  expect(version.draftData.richCounterpartySignedFileIds).toEqual([]);
});

it.each(["rejected", "withdrawn"])("编辑 %s 合同后回到草稿，保留手工正文并报告过期", async status => {
  const { workbench, documents, version } = fixture();
  await workbench.create(actor, {
    ...minimal, partyA: { name: "项目甲方", contactName: "联系人", bankAccountName: "开户名", bankAccountNo: "123" },
    partyB: { name: "供货商" }, amountYuan: 120, notionBill: tagBill, extraClausesText: "第一条 <单位>\n第二条"
  });
  version.status = status;
  const rendered = await documents.generate(versionId, actor, {});
  expect(rendered.document.html).toContain("标签&lt;&gt;");
  expect(rendered.document.html).toContain("红、蓝");
  expect(rendered.document.html).toContain("<tfoot>");
  expect(rendered.document.html).toContain("特别约定及补充条款");
  expect(rendered.document.html).toContain("<p>第一条 &lt;单位&gt;</p><p>第二条</p>");
  expect(rendered.document.html).toContain("开户名");
  expect(rendered.document.html).toContain("合同编号");
  const manual = await documents.save(versionId, actor, { html: "<p>手工改写</p>" });
  const before = await workbench.get(versionId, actor);
  expect(before.richBodyStale).toBe(false);
  expect(manual.document.sourceFormSha256).toBe(computeSimpleSourceSha256(before.form, before.notionBill));
  expect(await documents.generatePdf(versionId, actor)).toMatchObject({ fileName: "《材料合同》-合同正文.pdf" });
  expect(await documents.readPdf(versionId, "approver")).toMatchObject({ fileName: "《材料合同》-合同正文.pdf" });
  const after = await workbench.save(versionId, actor, { extraClausesText: "已变更补充条款" });
  expect(after.version.status).toBe("draft");
  expect(after.richBodyStale).toBe(true);
  expect(after.richBody?.html).toBe(manual.document.html);
  expect(simpleContractPdfName("材料/合同", "合同审批单")).toBe("《材料 合同》-合同审批单.pdf");
});

it("无资质亦可用已保存回传件提交，退回或撤回后编辑并产生新轮及待办", async () => {
  const { workbench, documents, submissions, notifications, tx, version } = fixture();
  await workbench.create(actor, {
    ...minimal, partyB: { name: "供货商" }, amountYuan: 120, notionBill: tagBill, extraClausesText: "提交条款"
  });
  await documents.generate(versionId, actor, {});
  await documents.save(versionId, actor, { html: "<p>本轮手工正文</p>" });
  await workbench.upload(versionId, actor, "counterparty_scan", upload(pdf, "盖章.pdf"));
  const generated = await documents.generatePdf(versionId, actor);
  const attempt = () => submissions.submit(versionId, actor, {
    richBody: true, submissionProtocolVersion: 2, idempotencyKey: randomUUID(), expectedRevision: version.draftRevision,
    documentContentRevision: generated.revision, documentContentFingerprint: generated.contentSha256
  });
  const first = await attempt();
  // Both formal withdrawal and returned review expose the same editable version.
  for (const status of ["rejected", "withdrawn"]) {
    version.status = status;
    const edited = await workbench.save(versionId, actor, { extraClausesText: `重提条款 ${status}` });
    expect(edited).toMatchObject({ version: { status: "draft" }, readiness: { canSubmitApproval: true } });
    expect(edited.richBody?.html).toBe("<p>本轮手工正文</p>");
    const next = await attempt();
    expect(next.approvalInstanceId).not.toBe(first.approvalInstanceId);
  }
  expect(tx.approvalInstance.create).toHaveBeenCalledTimes(3);
  expect(notifications.queue).toHaveBeenCalledTimes(3);
  expect(notifications.afterCommit).toHaveBeenCalledTimes(3);
  const round = tx.approvalInstance.create.mock.calls[0][0].data.frozenNodes[0].submissionSnapshot;
  expect(round).toMatchObject({ qualificationFiles: [], counterpartySignedFiles: [{ originalName: "盖章.pdf" }] });
  expect(tx.contractBillRow.createMany).not.toHaveBeenCalled();
});
