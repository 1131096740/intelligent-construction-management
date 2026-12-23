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
    draftData: {} as Record<string, unknown>, amountCents: 0n, versionNo: 1, changeType: "original", endedAt: null,
    settlementMode: null as string | null, paymentAgreementText: null as string | null };
  const history = new Map<string, { roleKey: string; snapshot: Record<string, unknown> }>();
  const stored = new Map<string, { objectKey: string; id: string; storageStatus: string; contentSha256: string;
    mimeType: string; originalName: string; sizeBytes: number; buffer: Buffer }>();
  let links: { slotKey: string; fileId: string; displayOrder: number }[] = [];
  const paymentTermsVersions: Array<Record<string, unknown>> = [];
  const paymentTermsStages: Array<Record<string, unknown>> = [];
  const contractBills: Array<Record<string, unknown>> = [];
  const contractBillRows: Array<Record<string, unknown>> = [];
  const tx = {
    $queryRaw: jest.fn(async ({ text }: Prisma.Sql) => {
      if (text.includes('FROM "ContractVersion" v JOIN "AuditLog"')) return [{ actorUserId: actor }];
      if (text.includes('FOR UPDATE OF cv')) return [version];
      if (text.includes('FOR UPDATE OF c')) return [contract];
      return [];
    }),
    project: { findUnique: jest.fn(async () => ({ isActive: true, name: "项目" })) },
    projectParticipatingCompany: {
      findFirst: jest.fn<Promise<{ companyEntityId: string; companyNameSnapshot: string } | null>, []>(async () => ({
        companyEntityId: existingCompany.id,
        companyNameSnapshot: existingCompany.name
      })),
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
    paymentTermsVersion: {
      findFirst: jest.fn(async ({ where }) => paymentTermsVersions.find(item =>
        (!where.contractVersionId || item.contractVersionId === where.contractVersionId) &&
        (!where.contractId || item.contractId === where.contractId) &&
        (!where.status || item.status === where.status)
      ) ?? null),
      create: jest.fn(async ({ data }) => {
        const created = { id: randomUUID(), ...data };
        paymentTermsVersions.push(created);
        return created;
      }),
      update: jest.fn(async ({ where, data }) => {
        const found = paymentTermsVersions.find(item => item.id === where.id);
        if (found) Object.assign(found, data);
        return found;
      })
    },
    paymentTermsStage: {
      findMany: jest.fn(async ({ where }) => paymentTermsStages.filter(item => item.paymentTermsVersionId === where.paymentTermsVersionId)),
      create: jest.fn(async ({ data }) => {
        paymentTermsStages.push(data);
        return data;
      }),
      update: jest.fn(async ({ where, data }) => {
        const found = paymentTermsStages.find(item => item.id === where.id);
        if (found) Object.assign(found, data);
        return found;
      }),
      deleteMany: jest.fn(async ({ where }) => {
        const before = paymentTermsStages.length;
        for (let index = paymentTermsStages.length - 1; index >= 0; index -= 1) {
          const item = paymentTermsStages[index]!;
          if (
            (!where.paymentTermsVersionId || item.paymentTermsVersionId === where.paymentTermsVersionId) &&
            (!where.basis || item.basis === where.basis)
          ) {
            paymentTermsStages.splice(index, 1);
          }
        }
        return { count: before - paymentTermsStages.length };
      })
    },
    fileObject: {
      findMany: jest.fn(async ({ where }) => [...stored.values()].filter(file => where.id.in.includes(file.id))),
      findUnique: jest.fn(async ({ where }) => stored.get(where.id))
    },
    contractBusinessTemplate: { findUnique: jest.fn(async () => null) },
    contractNumberTombstone: { findMany: jest.fn(async () => []), findUnique: jest.fn(async () => null) },
    contractBill: {
      findMany: jest.fn(async ({ where }) => contractBills.filter(item => item.contractVersionId === where.contractVersionId)),
      create: jest.fn(async ({ data }) => {
        const created = { id: randomUUID(), ...data };
        contractBills.push(created);
        return created;
      }),
      deleteMany: jest.fn(async ({ where }) => {
        const ids = new Set(where.id?.in ?? []);
        for (let i = contractBills.length - 1; i >= 0; i--) {
          if (ids.has(contractBills[i].id)) contractBills.splice(i, 1);
        }
      })
    },
    contractBillRow: {
      createMany: jest.fn(async ({ data }) => {
        contractBillRows.push(...data);
      }),
      findMany: jest.fn(async ({ where }) => contractBillRows.filter(item => where.contractBillId?.in?.includes(item.contractBillId))),
      deleteMany: jest.fn(async ({ where }) => {
        const ids = new Set(where.contractBillId?.in ?? []);
        for (let i = contractBillRows.length - 1; i >= 0; i--) {
          if (ids.has(contractBillRows[i].contractBillId)) contractBillRows.splice(i, 1);
        }
      })
    },
    approvalInstance: {
      findFirst: jest.fn<Promise<unknown>, []>().mockResolvedValue(null),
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
  const downloadAnomalyMonitor = { recordDownloadAndInspect: jest.fn().mockResolvedValue(undefined) };
  const workbench = new ContractSimpleWorkbenchService(prisma as never, visibility as never, contractRead as never,
    fileService as never, audit as never, freeze as never, downloadAnomalyMonitor as never);
  const documents = new ContractHtmlDocumentService(prisma as never, visibility as never, contractRead as never, audit as never,
    fileService as never, { render: jest.fn(async () => pdf) } as never, freeze as never);
  const notifications = { queue: jest.fn(), afterCommit: jest.fn() };
  const routes = { freezeNewContractRoute: jest.fn(async () => [{
    name: "合同部主管", mode: "any", roleKeys: ["contract_director"], executionMode: "parallel", protocolVersion: 1, approvedRoleKeys: []
  }]) };
  const submissions = new ContractV2SubmissionService(prisma as never, fileService as never, routes as never,
    {} as never, audit as never, {} as never, notifications as never);
  return { workbench, documents, tx, version, stored, fileService, visibility, history, submissions, notifications,
    paymentTermsVersions, paymentTermsStages, contractBills, contractBillRows, audit, downloadAnomalyMonitor };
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

it.each([
  ["rejected", "rejected"],
  ["withdrawn", "withdrawn"]
] as const)("编辑审批%s后回到草稿的合同，保留手工正文并报告过期", async (roundStatus, expectedOutcome) => {
  const { workbench, documents, tx, version } = fixture();
  await workbench.create(actor, {
    ...minimal, partyA: { name: "项目甲方", contactName: "联系人", bankAccountName: "开户名", bankAccountNo: "123" },
    partyB: { name: "供货商" }, amountYuan: 120, notionBill: tagBill, extraClausesText: "第一条 <单位>\n第二条"
  });
  version.status = "draft";
  tx.approvalInstance.findFirst.mockResolvedValue({ status: roundStatus });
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
  expect(before.lastApprovalOutcome).toBe(expectedOutcome);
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

it("无资质亦可用已保存回传件提交，退回或撤回后编辑并产生新轮及待办，且同步冻结 v2 清单与付款条款", async () => {
  const { workbench, documents, submissions, notifications, tx, version, paymentTermsVersions, paymentTermsStages, contractBills, contractBillRows } = fixture();
  await workbench.create(actor, {
    ...minimal, partyB: { name: "供货商" }, amountYuan: 120, notionBill: tagBill, extraClausesText: "提交条款"
  });
  expect(paymentTermsVersions).toHaveLength(1);
  expect(paymentTermsStages).toHaveLength(0);
  expect(contractBills).toHaveLength(1);
  expect(contractBills[0]).toMatchObject({ numericProtocolVersion: 2, quantityScale: 4, unitPriceScale: 4 });
  expect(contractBillRows).toHaveLength(1);
  expect(contractBillRows[0]).toMatchObject({ numericProtocolVersion: 2, precisionPolicy: "four_decimal" });
  await documents.generate(versionId, actor, {});
  await documents.save(versionId, actor, { html: "<p>本轮手工正文</p>" });
  await workbench.upload(versionId, actor, "counterparty_scan", upload(pdf, "盖章.pdf"));
  const generated = await documents.generatePdf(versionId, actor);
  const attempt = () => submissions.submit(versionId, actor, {
    richBody: true, submissionProtocolVersion: 2, idempotencyKey: randomUUID(), expectedRevision: version.draftRevision,
    documentContentRevision: generated.revision, documentContentFingerprint: generated.contentSha256
  });
  const first = await attempt();
  // Both formal withdrawal and returned parallel review return version.status to "draft".
  for (const roundStatus of ["rejected", "withdrawn"] as const) {
    version.status = "draft";
    tx.approvalInstance.findFirst.mockResolvedValue({ status: roundStatus });
    const edited = await workbench.save(versionId, actor, { extraClausesText: `重提条款 ${roundStatus}` });
    expect(edited).toMatchObject({ version: { status: "draft" }, lastApprovalOutcome: roundStatus, readiness: { canSubmitApproval: true } });
    expect(edited.richBody?.html).toBe("<p>本轮手工正文</p>");
    const next = await attempt();
    expect(next.approvalInstanceId).not.toBe(first.approvalInstanceId);
  }
  expect(tx.approvalInstance.create).toHaveBeenCalledTimes(3);
  expect(notifications.queue).toHaveBeenCalledTimes(3);
  expect(notifications.afterCommit).toHaveBeenCalledTimes(3);
  const round = tx.approvalInstance.create.mock.calls[0][0].data.frozenNodes[0].submissionSnapshot;
  expect(round).toMatchObject({ qualificationFiles: [], counterpartySignedFiles: [{ originalName: "盖章.pdf" }] });
  expect(round.bills).toHaveLength(1);
  expect(round.rows).toHaveLength(1);
  expect(round.paymentTerms).toMatchObject({ stages: [] });
});

it("CON-15：保存核心字段与正文后，无需上传乙方盖章回传件即可满足提审就绪条件", async () => {
  const { workbench, documents, submissions, tx, version } = fixture();
  await workbench.create(actor, { ...minimal, partyB: { name: "供货商" }, amountYuan: 120 });
  await documents.generate(versionId, actor, {});
  const generated = await documents.generatePdf(versionId, actor);
  const ready = await workbench.get(versionId, actor);
  expect(ready.readiness).toMatchObject({
    hasCoreFields: true,
    hasRichBody: true,
    hasCounterpartyScan: false,
    canSubmitApproval: true,
    missingForApproval: []
  });
  const submitted = await submissions.submit(versionId, actor, {
    richBody: true,
    submissionProtocolVersion: 2,
    idempotencyKey: randomUUID(),
    expectedRevision: version.draftRevision,
    documentContentRevision: generated.revision,
    documentContentFingerprint: generated.contentSha256
  });
  expect(submitted.status).toBe("in_approval");
  expect(tx.approvalInstance.create.mock.calls[0][0].data.frozenNodes[0].submissionSnapshot).toMatchObject({
    counterpartySignedFiles: []
  });
});

it("规范映射通用合同为 other、支持无票(none)与多税率，拦截非表内关系与非法清单值", async () => {
  const { workbench, tx, version, contractBillRows, paymentTermsStages } = fixture();
  await expect(workbench.create(actor, { ...minimal, contractRelationship: "affiliate" }))
    .rejects.toThrow("极简新签工作台当前仅支持表内我方签约合同");
  await expect(workbench.create(actor, { ...minimal, contractRelationship: "upward" }))
    .rejects.toThrow("极简新签工作台当前仅支持表内我方签约合同");
  await expect(workbench.create(actor, { ...minimal, contractTypeKey: "change_supplement" }))
    .rejects.toThrow("变更补充协议必须关联有效原合同");
  await expect(workbench.create(actor, { ...minimal, notionBill: { rows: [{ id: "r1", cells: { taxRate: 120 } }] } }))
    .rejects.toThrow("0% 到 100%");
  await expect(workbench.create(actor, { ...minimal, notionBill: { rows: [{ id: "r1", cells: { quantity: -2, unitPriceInclTax: 10 } }] } }))
    .rejects.toThrow("不能为负数");

  const created = await workbench.create(actor, {
    ...minimal, contractTypeKey: "generic", invoiceType: "无票", partyB: { name: "供货商" }, amountYuan: 500,
    notionBill: { rows: [{ id: "r0", cells: { name: "零税率项", quantity: 2, unitPriceInclTax: 1.2345, taxRate: 0 } }] }
  });
  expect(created.contract).toMatchObject({ contractTypeKey: "other" });
  expect(created.form.contractTypeKey).toBe("other");
  expect(paymentTermsStages).toHaveLength(0);
  expect(tx.paymentTermsStage.create).not.toHaveBeenCalled();
  expect(version).toMatchObject({
    invoiceType: "none",
    taxMode: "single_rate",
    settlementMode: "settlement_required",
    settlementModeSource: "rule"
  });
  expect((version as Record<string, unknown>).defaultTaxRatePercent?.toString()).toBe("0");
  expect(contractBillRows[0]).toMatchObject({
    numericProtocolVersion: 2,
    pricingFactStatus: "confirmed",
    precisionPolicy: "four_decimal"
  });
  expect((contractBillRows[0].taxRate as Prisma.Decimal).toString()).toBe("0");
  expect((contractBillRows[0].unitPrice as Prisma.Decimal).toString()).toBe("1.2345");

  // Multi-rate bill sets taxMode = multiple_rate and clears defaultTaxRatePercent
  await workbench.save(versionId, actor, {
    notionBill: {
      rows: [
        { id: "r1", cells: { name: "材料A", quantity: 1, unitPriceInclTax: 113, taxRate: 13 } },
        { id: "r2", cells: { name: "材料B", quantity: 1, unitPriceInclTax: 109, taxRate: 9 } }
      ]
    }
  });
  expect(version).toMatchObject({ taxMode: "multiple_rate", defaultTaxRatePercent: null });

  // Unmatched partyA blocks readiness before step 3 submission
  tx.projectParticipatingCompany.findFirst.mockResolvedValueOnce(null);
  const unmatched = await workbench.save(versionId, actor, {
    form: { partyA: { name: "手填外部公司" }, partyB: { name: "供货商" }, amountYuan: 500 }
  });
  expect(unmatched.readiness.companySelectionValid).toBe(false);
  expect(unmatched.readiness.hasCoreFields).toBe(false);
  expect(unmatched.readiness.missingForApproval).toContain("甲方单位未命中本项目有效参与公司，请重新选择");
});

it("导入 Excel 时公式型百分比税率正确乘以 100", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("清单");
  sheet.addRow(["名称", "数量", "税率(%)", "含税单价(元)"]);
  const row = sheet.addRow(["钢筋", 10, { formula: "0.13", result: 0.13 }, 113]);
  row.getCell(3).numFmt = "0%";
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const imported = await importSimpleBill(upload(buffer, "formula.xlsx"));
  expect(imported.rows[0].cells.taxRate).toBe(13);
  expect(imported.rows[0].cells.amountExclTax).toBe(1000);
});

it("导入简化合同清单 Excel 前拦截 ZIP 炸弹 (#657)", async () => {
  const { buildXlsxZipBomb } = await import("../file/bounded-xlsx.test-support");
  const bomb = buildXlsxZipBomb();
  await expect(importSimpleBill(upload(bomb, "bomb.xlsx"))).rejects.toThrow("压缩包结构异常或解压后内容过大");
});

it("变更补充协议支持增项、减项、金额不变，校验减项不超原合同有效金额，并在正文中明确渲染变更方向与变更后金额", async () => {
  const { workbench, documents, tx, version } = fixture();
  const originalContract = {
    id: "original", projectId, name: "主体材料合同", code: "HT-ORIG-01", temporaryCode: null,
    companyEntityName: "项目甲方", counterparty: "原乙方", contractTypeKey: "material_purchase", voidedAt: null
  };
  const originalVersion = {
    id: "original-version", contractId: "original", status: "effective", changeType: "original",
    signingSubjectType: "our_company", pricingNature: "fixed_total", amountLimitType: "capped",
    numericProtocolVersion: 2, draftData: { contractBasics: { relationship: "inside" } },
    amountCents: 100000n, amountYuan: new Prisma.Decimal("1000.0000")
  };
  tx.contract.findFirst.mockImplementation((async ({ where }: { where?: { id?: string } }) =>
    where?.id === "original" ? originalContract : null
  ) as never);
  tx.contractVersion.findFirst.mockImplementation((async ({ where }: { where?: { contractId?: string } }) =>
    where?.contractId === "original" ? originalVersion : null
  ) as never);
  // Prior approved signed change raised original effective amount from 1000 to 1200
  tx.$queryRaw.mockImplementation(async ({ text }: Prisma.Sql) => {
    if (text.includes("jg_read_effective_contract_change_amount_v1")) {
      return [{ effectiveAmountYuan: new Prisma.Decimal("1200.0000") }];
    }
    if (text.includes('FROM "ContractVersion" v JOIN "AuditLog"')) return [{ actorUserId: actor }];
    if (text.includes('FOR UPDATE OF cv')) return [version];
    if (text.includes('FOR UPDATE OF c')) return [{ id: version.contractId, ownerUserId: actor, source: "system", projectId, voidedAt: null }];
    return [];
  });

  // 1. Over-decrease (> 1200) is rejected with clear Chinese business error
  await expect(
    workbench.create(actor, {
      ...minimal, originalContractId: "original", contractName: "超额减项补充协议",
      changeDirection: "decrease", amountYuan: 1300
    })
  ).rejects.toThrow(/减项金额不能超过原合同当前有效金额（¥1200\.00元）/u);

  // 2. Valid decrease (<= 1200) keeps carrier amountCents non-negative and stores negative signed delta
  const decreased = await workbench.create(actor, {
    ...minimal, originalContractId: "original", contractName: "减项补充协议",
    changeDirection: "decrease", amountYuan: 300
  });
  expect(decreased.form).toMatchObject({
    contractTypeKey: "change_supplement",
    changeDirection: "decrease",
    amountYuan: 300,
    changeAmountDeltaYuan: "-300.0000"
  });
  expect(decreased.version.amountCents).toBe("30000");
  expect(decreased.originalContract).toMatchObject({
    id: "original",
    currentEffectiveAmountYuan: "1200.0000",
    isUnlimited: false
  });
  expect(decreased.readiness.hasCoreFields).toBe(true);
  const decreaseBody = await documents.generate(versionId, actor, {});
  expect(decreaseBody.document.html).toContain("变更方向：减项");
  expect(decreaseBody.document.html).toContain("本次减项金额（含税）：-人民币（小写）¥300.00元");
  expect(decreaseBody.document.html).toContain("原合同当前有效金额：人民币（小写）¥1,200.00元");
  expect(decreaseBody.document.html).toContain("变更后合同金额：人民币（小写）¥900.00元");

  // 3. Explicit increase with positive delta renders 增项 and increased amount
  const increased = await workbench.save(versionId, actor, {
    form: { changeDirection: "increase", amountYuan: 250 }
  });
  expect(increased.form).toMatchObject({
    changeDirection: "increase",
    amountYuan: 250,
    changeAmountDeltaYuan: "250.0000"
  });
  const increaseBody = await documents.generate(versionId, actor, {});
  expect(increaseBody.document.html).toContain("变更方向：增项");
  expect(increaseBody.document.html).toContain("本次增项金额（含税）：+人民币（小写）¥250.00元");
  expect(increaseBody.document.html).toContain("变更后合同金额：人民币（小写）¥1,450.00元");

  // 4. Unchanged rejects positive amountYuan, normalizes to 0, and still satisfies hasCoreFields
  await expect(
    workbench.save(versionId, actor, { form: { changeDirection: "unchanged", amountYuan: 50 } })
  ).rejects.toThrow("选择「金额不变」时，本次变更金额必须为 0");

  const unchanged = await workbench.save(versionId, actor, {
    form: { changeDirection: "unchanged" }
  });
  expect(unchanged.form).toMatchObject({
    changeDirection: "unchanged",
    amountYuan: 0,
    changeAmountDeltaYuan: "0.0000"
  });
  expect(unchanged.version.amountCents).toBe("0");
  expect(unchanged.readiness.hasCoreFields).toBe(true);
  const unchangedBody = await documents.generate(versionId, actor, {});
  expect(unchangedBody.document.html).toContain("变更方向：金额不变");
  expect(unchangedBody.document.html).toContain("本次补充协议不调整合同总金额");
  expect(unchangedBody.document.html).toContain("变更后合同金额：人民币（小写）¥1,200.00元");
});

it("Stage 1B (#458) + 其他合同/直接付款合同统一: 6类极简新签合同均不合成 dummy PaymentTermsStage，other 走需要结算、general_direct_payment 走直接付款，且兼容读取并清理历史 generic_contract 草稿阶段", async () => {
  for (const contractTypeKey of [
    "material_purchase",
    "equipment_rental",
    "labor_subcontract",
    "professional_subcontract",
    "other",
    "general_direct_payment"
  ] as const) {
    const { workbench, documents, submissions, tx, version, paymentTermsVersions, paymentTermsStages } = fixture();
    const created = await workbench.create(actor, {
      ...minimal,
      contractTypeKey,
      partyB: { name: "极简合同乙方" },
      amountYuan: 500,
      paymentTermsText: "按合同约定验后 30 日内付款"
    });
    expect(created.contract.contractTypeKey).toBe(contractTypeKey);
    expect(created.form.contractTypeKey).toBe(contractTypeKey);
    expect(version.settlementMode).toBe(
      contractTypeKey === "general_direct_payment" ? "direct_payment" : "settlement_required"
    );
    expect(version.paymentAgreementText).toBe("按合同约定验后 30 日内付款");
    expect(paymentTermsVersions).toHaveLength(1);
    expect(paymentTermsVersions[0]).toMatchObject({ originalText: "按合同约定验后 30 日内付款" });
    expect(paymentTermsStages).toHaveLength(0);
    expect(tx.paymentTermsStage.create).not.toHaveBeenCalled();

    await documents.generate(versionId, actor, {});
    await workbench.upload(versionId, actor, "counterparty_scan", upload(pdf, "盖章.pdf"));
    const generated = await documents.generatePdf(versionId, actor);
    await submissions.submit(versionId, actor, {
      richBody: true,
      submissionProtocolVersion: 2,
      idempotencyKey: randomUUID(),
      expectedRevision: version.draftRevision,
      documentContentRevision: generated.revision,
      documentContentFingerprint: generated.contentSha256
    });
    const round = tx.approvalInstance.create.mock.calls[0][0].data.frozenNodes[0].submissionSnapshot;
    expect(round.paymentTerms).toMatchObject({
      originalText: "按合同约定验后 30 日内付款",
      stages: []
    });
  }

  // Backward compatibility: a legacy draft stored with contractTypeKey="generic_contract" and settlementMode="direct_payment"
  // reads back as "general_direct_payment" and clears any stale dummy stage on save.
  const legacy = fixture();
  await legacy.workbench.create(actor, {
    ...minimal,
    contractTypeKey: "general_direct_payment",
    partyB: { name: "历史通用乙方" },
    amountYuan: 300,
    paymentTermsText: "按约定直付"
  });
  const legacyContract = await legacy.tx.contract.findUnique();
  legacyContract.contractTypeKey = "generic_contract";
  legacy.paymentTermsStages.push({
    id: "stale-dummy-stage",
    paymentTermsVersionId: legacy.paymentTermsVersions[0]!.id,
    basis: "contract_amount"
  });

  const loadedLegacy = await legacy.workbench.get(versionId, actor);
  expect(loadedLegacy.form.contractTypeKey).toBe("general_direct_payment");

  const savedLegacy = await legacy.workbench.save(versionId, actor, {
    form: { paymentTermsText: "按实际服务验收后直付" }
  });
  expect(savedLegacy.contract).toMatchObject({ contractTypeKey: "general_direct_payment" });
  expect(savedLegacy.form.contractTypeKey).toBe("general_direct_payment");
  expect(legacy.paymentTermsStages).toHaveLength(0);
  expect(legacy.paymentTermsVersions[0]).toMatchObject({ originalText: "按实际服务验收后直付" });
  expect(legacy.version.paymentAgreementText).toBe("按实际服务验收后直付");

  // Stage 3 (#458): readSimpleWorkbenchForm prefers ContractVersion.paymentAgreementText
  // when draft simpleForm has no paymentTermsText, and falls back to PaymentTermsVersion.originalText when null.
  legacy.version.draftData = {};
  legacy.version.paymentAgreementText = "版本主字段付款约定";
  legacy.paymentTermsVersions[0]!.originalText = "旧条款表付款约定";
  expect((await legacy.workbench.get(versionId, actor)).form.paymentTermsText).toBe("版本主字段付款约定");

  legacy.version.paymentAgreementText = null;
  expect((await legacy.workbench.get(versionId, actor)).form.paymentTermsText).toBe("旧条款表付款约定");
});

it("支持无固定总价（敞口合同）表内新签，不写 0 元总价、支持无清单或仅填单价清单、可正常发起审批并输出统一文案 (#627)", async () => {
  const { workbench, documents, submissions, version } = fixture();
  const created = await workbench.create(actor, {
    ...minimal,
    partyB: { name: "钢筋框架供应商" },
    amountNature: "uncapped",
    amountYuan: null,
    advanceLimitYuan: 50000,
    notionBill: {
      version: 1,
      columns: [],
      rows: [{ id: "r-unit", cells: { name: "螺纹钢 HRB400E", unit: "吨", unitPrice: 4100, taxRate: 13 } }]
    }
  });
  expect(created.form.amountNature).toBe("uncapped");
  expect(created.form.amountYuan).toBeNull();
  expect(created.form.advanceLimitYuan).toBe(50000);
  expect(created.readiness.hasCoreFields).toBe(true);
  const rawVersion = version as unknown as Record<string, unknown>;
  expect(rawVersion.amountLimitType).toBe("unlimited");
  expect(rawVersion.pricingNature).toBe("framework");
  expect(rawVersion.amountYuan).toBeNull();

  const generated = await documents.generate(versionId, actor, {});
  expect(generated.document.html).toContain("无固定总价");
  expect(generated.document.html).toContain("50,000.00");
  expect(generated.document.html).not.toContain("合同总金额（含税）：人民币（小写）¥0.00");

  await workbench.upload(versionId, actor, "counterparty_scan", upload(pdf, "盖章.pdf"));
  const bodyPdf = await documents.generatePdf(versionId, actor);
  const submitted = await submissions.submit(versionId, actor, {
    richBody: true,
    submissionProtocolVersion: 2,
    idempotencyKey: randomUUID(),
    expectedRevision: version.draftRevision,
    documentContentRevision: bodyPdf.revision,
    documentContentFingerprint: bodyPdf.contentSha256
  });
  expect(submitted.status).toBe("in_approval");

  // Fixed-price contract with zero amount must still be blocked on submit.
  const zeroFixed = fixture();
  await zeroFixed.workbench.create(actor, {
    ...minimal,
    partyB: { name: "零元固定供应商" },
    amountNature: "fixed",
    amountYuan: 0
  });
  await zeroFixed.documents.generate(versionId, actor, {});
  await zeroFixed.workbench.upload(versionId, actor, "counterparty_scan", upload(pdf, "盖章.pdf"));
  const zeroPdf = await zeroFixed.documents.generatePdf(versionId, actor);
  await expect(
    zeroFixed.submissions.submit(versionId, actor, {
      richBody: true,
      submissionProtocolVersion: 2,
      idempotencyKey: randomUUID(),
      expectedRevision: zeroFixed.version.draftRevision,
      documentContentRevision: zeroPdf.revision,
      documentContentFingerprint: zeroPdf.contentSha256
    })
  ).rejects.toThrow("无固定总价");
});

it("限制资质与参考附件最多上传 20 份，超限拦截且不写入私有存储", async () => {
  const { workbench, fileService } = fixture();
  await workbench.create(actor, minimal);
  for (let index = 1; index <= 20; index += 1) {
    await workbench.upload(versionId, actor, "qualification", upload(pdf, `资质-${index}.pdf`));
  }
  expect(fileService.uploadPrivateFile).toHaveBeenCalledTimes(20);
  await expect(
    workbench.upload(versionId, actor, "qualification", upload(pdf, "资质-21.pdf"))
  ).rejects.toThrow("资质与参考附件最多可上传二十份");
  expect(fileService.uploadPrivateFile).toHaveBeenCalledTimes(20);
});

it("导入超过磁盘溢出阈值的简化合同清单 TempFile 也能正常解析 (#761)", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "simple-bill-spill-"));
  try {
    const xlsxPath = join(dir, "spilled.xlsx");
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("清单");
    sheet.addRow(["名称", "数量", "含税单价(元)"]);
    sheet.addRow(["大体积钢材", 5, 100]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    await writeFile(xlsxPath, buffer);
    const imported = await importSimpleBill({
      originalname: "spilled.xlsx",
      mimetype: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      size: buffer.length,
      path: xlsxPath
    });
    expect(imported.rows[0].cells.name).toBe("大体积钢材");
    expect(imported.rows[0].cells.amountInclTax).toBe(500);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("读取极简工作台合同附件时写入明细审计并通知 DownloadAnomalyMonitorService (#761)", async () => {
  const { workbench, stored, audit, downloadAnomalyMonitor } = fixture();
  await workbench.create(actor, minimal);
  const uploaded = await workbench.upload(versionId, actor, "qualification", upload(pdf, "营业执照.pdf"));
  const fileRecord = stored.get(uploaded.file.id)!;
  const result = await workbench.readFile(versionId, actor, uploaded.file.id);

  expect(result.fileName).toBe("营业执照.pdf");
  expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    actorUserId: actor,
    action: "contract.simple.file.read",
    businessType: "contract_version",
    businessId: versionId,
    metadata: {
      fileId: uploaded.file.id,
      originalName: "营业执照.pdf",
      sizeBytes: fileRecord.sizeBytes
    }
  }));
  expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
    actorUserId: actor,
    fileCount: 1,
    totalBytes: fileRecord.sizeBytes,
    source: "file_download",
    targetLabel: "营业执照.pdf"
  });
});

it("exportSimpleBill 对表头、文本及多选标签进行公式注入转义，并保持数值型金额/税率单元格", async () => {
  const bill = normalizeNotionBill({
    columns: [
      { id: "name", systemKey: "name", name: "名称", type: "text" },
      { id: "spec", systemKey: "spec", name: "规格型号", type: "text" },
      { id: "quantity", systemKey: "quantity", name: "数量", type: "number" },
      { id: "taxRate", systemKey: "taxRate", name: "税率(%)", type: "number" },
      { id: "unitPriceInclTax", systemKey: "unitPriceInclTax", name: "含税单价(元)", type: "number" },
      { id: "amountInclTax", systemKey: "amountInclTax", name: "含税合价(元)", type: "number" },
      { id: "remark", systemKey: "remark", name: "备注", type: "text" },
      { id: "customFormulaHeader", name: "=SUM(A1)", type: "text" },
      { id: "tags", name: "标签", type: "multi_select" }
    ],
    rows: [
      {
        id: "r1",
        cells: {
          name: "=HYPERLINK(\"http://evil\")",
          spec: "+1+1",
          quantity: 10,
          taxRate: 13,
          unitPriceInclTax: 113,
          amountInclTax: 1130,
          remark: "=CMD()",
          customFormulaHeader: "@evil",
          tags: ["=tag1", "正常标签"]
        }
      }
    ]
  });
  // 模拟未经过 normalize trim 的前导空白/控制符注入文本（例如历史库内脏数据或绕过情况）
  bill.rows[0]!.cells.spec = " +1+1";
  bill.rows[0]!.cells.remark = "\n=CMD()";
  bill.rows[0]!.cells[bill.columns.find((c) => c.name === "=SUM(A1)")!.id] = "\u00a0@evil";

  const buffer = await exportSimpleBill(bill);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  const sheet = workbook.worksheets[0]!;
  const headers = sheet.getRow(1).values as unknown[];
  const col = (label: string) => headers.indexOf(label);

  expect(col("'=SUM(A1)")).toBeGreaterThan(11);
  expect(sheet.getRow(2).getCell(col("名称")).value).toBe("'=HYPERLINK(\"http://evil\")");
  expect(sheet.getRow(2).getCell(col("规格型号")).value).toBe("' +1+1");
  expect(sheet.getRow(2).getCell(col("数量")).value).toBe(10);
  expect(sheet.getRow(2).getCell(col("税率(%)")).value).toBe(13);
  expect(sheet.getRow(2).getCell(col("含税单价(元)")).value).toBe(113);
  expect(sheet.getRow(2).getCell(col("含税合价(元)")).value).toBe(1130);
  expect(sheet.getRow(2).getCell(col("备注")).value).toBe("'\n=CMD()");
  expect(sheet.getRow(2).getCell(col("'=SUM(A1)")).value).toBe("'\u00a0@evil");
  expect(sheet.getRow(2).getCell(col("标签")).value).toBe("'=tag1、正常标签");
  expect(sheet.getRow(3).getCell(col("名称")).value).toBe("合计");
  expect(sheet.getRow(3).getCell(col("含税合价(元)")).value).toBe(1130);
});

test("self_operated project hard-blocks affiliate and upward drafts in ContractSimpleWorkbenchService while allowing in_ledger", async () => {
  const f = fixture();
  f.tx.project.findUnique.mockResolvedValue({ isActive: true, name: "自营项目", contractingMode: "self_operated" } as never);

  await expect(
    f.workbench.create(actor, {
      projectId,
      form: {
        contractName: "自营项目表外合同",
        contractRelationship: "affiliate",
        contractTypeKey: "material_purchase",
        partyA: { name: "施工企业甲" },
        partyB: { name: "供应商甲" }
      }
    })
  ).rejects.toThrow("自营总包项目无外部施工企业，不支持表外或对上合同");

  await expect(
    f.workbench.create(actor, {
      projectId,
      form: {
        contractName: "自营项目对上合同",
        contractRelationship: "upward",
        contractTypeKey: "other",
        partyA: { name: "施工企业甲" },
        partyB: { name: "我方公司" }
      }
    })
  ).rejects.toThrow("自营总包项目无外部施工企业，不支持表外或对上合同");

  const inside = await f.workbench.create(actor, {
    projectId,
    form: {
      contractName: "自营项目表内采购合同",
      contractRelationship: "in_ledger",
      contractTypeKey: "material_purchase",
      partyA: { name: existingCompany.name, companyId: existingCompany.id },
      partyB: { name: "供应商甲" }
    }
  });
  expect(inside.form.contractName).toBe("自营项目表内采购合同");
});

test("表内新签合同资质与参考附件支持上传 Excel（.xls/.xlsx）、在线预览转 PDF、原版下载与送审冻结，且乙方盖章件仍禁止 Excel", async () => {
  const f = fixture();
  const convertedPdf = Buffer.from("%PDF-1.7 excel-preview");
  (f.fileService as unknown as { getOfficePreviewPdfBuffer: jest.Mock }).getOfficePreviewPdfBuffer = jest.fn(
    async () => convertedPdf
  );
  f.fileService.uploadPrivateFile.mockImplementation(async (input: UploadPrivateFileInput) => {
    const prefix = input.contractQualificationVersionId
      ? contractQualificationObjectPrefix(input.contractQualificationVersionId)
      : input.contractCounterpartyScanVersionId
        ? contractCounterpartyScanObjectPrefix(input.contractCounterpartyScanVersionId)
        : contractRichBodyObjectPrefix(input.contractRichBodyVersionId!);
    const id = randomUUID();
    const lowerName = input.originalName.toLowerCase();
    const canonicalMime = lowerName.endsWith(".xlsx")
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      : lowerName.endsWith(".xls")
        ? "application/vnd.ms-excel"
        : input.mimeType;
    const file = {
      id,
      objectKey: prefix + id,
      contentSha256: createHash("sha256").update(input.buffer).digest("hex"),
      storageStatus: "active",
      sizeBytes: input.sizeBytes,
      originalName: input.originalName,
      mimeType: canonicalMime,
      buffer: input.buffer
    };
    f.stored.set(id, file);
    return file;
  });

  await f.workbench.create(actor, {
    ...minimal,
    partyA: { name: existingCompany.name, companyId: existingCompany.id },
    partyB: { name: "供货商" },
    amountYuan: 120
  });

  const xlsxMagicBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  const xlsMagicBytes = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]);
  const fakeHtmlXlsx = Buffer.from("<html><body>not excel</body></html>");

  // 伪装 HTML 的 .xlsx 必须被魔数校验拒绝
  await expect(
    f.workbench.upload(versionId, actor, "qualification", upload(fakeHtmlXlsx, "伪造清单.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
  ).rejects.toMatchObject({ status: 400 });

  // 乙方盖章回传件仍严格禁止 Excel
  await expect(
    f.workbench.upload(versionId, actor, "counterparty_scan", upload(xlsxMagicBytes, "单价表.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
  ).rejects.toMatchObject({ status: 400 });

  // 即使浏览器上报 application/octet-stream，合法魔数的 .xlsx 与 .xls 均可作为资质与参考附件上传
  const xlsxUploaded = await f.workbench.upload(
    versionId,
    actor,
    "qualification",
    upload(xlsxMagicBytes, "合同单价表.xlsx", "application/octet-stream")
  );
  const xlsUploaded = await f.workbench.upload(
    versionId,
    actor,
    "qualification",
    upload(xlsMagicBytes, "历史报价表.xls", "application/octet-stream")
  );
  expect(xlsxUploaded.file.originalName).toBe("合同单价表.xlsx");
  expect(xlsUploaded.qualificationFiles.map((item) => item.originalName)).toEqual([
    "合同单价表.xlsx",
    "历史报价表.xls"
  ]);

  // 预览模式转 PDF，下载模式返回原始 Excel
  await expect(
    f.workbench.readFile(versionId, "approver", xlsxUploaded.file.id, { preview: true })
  ).resolves.toMatchObject({
    mimeType: "application/pdf",
    fileName: "合同单价表.pdf",
    buffer: convertedPdf
  });
  await expect(
    f.workbench.readFile(versionId, "approver", xlsxUploaded.file.id, { preview: false })
  ).resolves.toMatchObject({
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    fileName: "合同单价表.xlsx",
    buffer: xlsxMagicBytes
  });

  // 补齐正文与乙方盖章件后送审，Excel 附件须完整冻结进审批快照
  await f.documents.generate(versionId, actor, {});
  const generated = await f.documents.generatePdf(versionId, actor);
  await f.workbench.upload(versionId, actor, "counterparty_scan", upload(pdf, "乙方盖章件.pdf"));
  await f.submissions.submit(versionId, actor, {
    richBody: true,
    submissionProtocolVersion: 2,
    idempotencyKey: randomUUID(),
    expectedRevision: f.version.draftRevision,
    documentContentRevision: generated.revision,
    documentContentFingerprint: generated.contentSha256
  });
  const round = f.tx.approvalInstance.create.mock.calls[0][0].data.frozenNodes[0].submissionSnapshot;
  expect(round.qualificationFiles).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fileId: xlsxUploaded.file.id,
        originalName: "合同单价表.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      }),
      expect.objectContaining({
        fileId: xlsUploaded.file.id,
        originalName: "历史报价表.xls",
        mimeType: "application/vnd.ms-excel"
      })
    ])
  );
});

it("CON-15 + ModuleRef：未上传乙方扫描件（[] 或省略）且正文 pdfFileId 为空时，提审自动补生成正文 PDF 并成功进入审批", async () => {
  for (const counterpartySignedFileIds of [[] as string[], undefined]) {
    const f = fixture();
    await f.workbench.create(actor, {
      ...minimal,
      contractTypeKey: "other",
      partyB: { name: "临时通道合作方" },
      amountYuan: 500
    });
    const generatedDoc = await f.documents.generate(versionId, actor, {});
    expect(generatedDoc.document.pdfFileId).toBeNull();

    const generatePdfSpy = jest.spyOn(f.documents, "generatePdf");
    const moduleRef = {
      get: jest.fn((token: unknown) => {
        if (token === ContractHtmlDocumentService) return f.documents;
        throw new Error(`Unexpected token: ${String(token)}`);
      })
    };
    const prismaMock = {
      ...f.tx,
      $transaction: <T>(run: (client: typeof f.tx) => Promise<T>) => run(f.tx)
    };
    const routesMock = {
      freezeNewContractRoute: jest.fn(async () => [{
        name: "合同部主管",
        mode: "any",
        roleKeys: ["contract_director"],
        executionMode: "parallel",
        protocolVersion: 1,
        approvedRoleKeys: []
      }])
    };
    const submissionsWithModuleRef = new ContractV2SubmissionService(
      prismaMock as never,
      f.fileService as never,
      routesMock as never,
      {} as never,
      f.audit as never,
      {} as never,
      f.notifications as never,
      moduleRef as never
    );

    const submitted = await submissionsWithModuleRef.submit(versionId, actor, {
      bodySource: "rich_html_pdf",
      richBody: true,
      submissionProtocolVersion: 2,
      idempotencyKey: randomUUID(),
      expectedRevision: f.version.draftRevision,
      documentContentRevision: generatedDoc.document.revision,
      documentContentFingerprint: generatedDoc.document.contentSha256,
      ...(counterpartySignedFileIds !== undefined ? { counterpartySignedFileIds } : {})
    });

    expect(generatePdfSpy).toHaveBeenCalledTimes(1);
    expect(generatePdfSpy).toHaveBeenCalledWith(versionId, actor);
    expect(submitted.status).toBe("in_approval");
    const snapshot = f.tx.approvalInstance.create.mock.calls[0][0].data.frozenNodes[0].submissionSnapshot;
    expect(snapshot.counterpartySignedFiles).toEqual([]);
    expect(snapshot.files).toHaveLength(1);
  }
});

it("变更补充协议减项金额按 4 位小数精度严格校验，与提审及前端保持一致", async () => {
  const setupWithEffectiveAmount = (effectiveAmountYuan: string) => {
    const f = fixture();
    const originalContract = {
      id: "original",
      projectId,
      name: "原主体合同",
      code: "HT-ORIG-4D",
      temporaryCode: null,
      companyEntityName: "项目甲方",
      counterparty: "原乙方",
      contractTypeKey: "material_purchase",
      voidedAt: null
    };
    const originalVersion = {
      id: "original-version",
      contractId: "original",
      status: "effective",
      changeType: "original",
      signingSubjectType: "our_company",
      pricingNature: "fixed_total",
      amountLimitType: "capped",
      numericProtocolVersion: 2,
      draftData: { contractBasics: { relationship: "inside" } },
      amountCents: 120000n,
      amountYuan: new Prisma.Decimal(effectiveAmountYuan)
    };
    f.tx.contract.findFirst.mockImplementation((async ({ where }: { where?: { id?: string } }) =>
      where?.id === "original" ? originalContract : null
    ) as never);
    f.tx.contractVersion.findFirst.mockImplementation((async ({ where }: { where?: { contractId?: string } }) =>
      where?.contractId === "original" ? originalVersion : null
    ) as never);
    f.tx.$queryRaw.mockImplementation(async ({ text }: Prisma.Sql) => {
      if (text.includes("jg_read_effective_contract_change_amount_v1")) {
        return [{ effectiveAmountYuan: new Prisma.Decimal(effectiveAmountYuan) }];
      }
      if (text.includes('FROM "ContractVersion" v JOIN "AuditLog"')) return [{ actorUserId: actor }];
      if (text.includes('FOR UPDATE OF cv')) return [f.version];
      if (text.includes('FOR UPDATE OF c')) {
        return [{ id: f.version.contractId, ownerUserId: actor, source: "system", projectId, voidedAt: null }];
      }
      return [];
    });
    return f;
  };

  // 原合同当前有效金额 1200.0000：减项 1200.0001（超出 0.0001）必须拦截，不能按 2 位小数舍入放行
  const f1 = setupWithEffectiveAmount("1200.0000");
  await expect(
    f1.workbench.create(actor, {
      ...minimal,
      originalContractId: "original",
      contractName: "四位小数超额减项",
      changeDirection: "decrease",
      amountYuan: 1200.0001
    })
  ).rejects.toThrow(/减项金额不能超过原合同当前有效金额（¥1200\.00元）/u);

  // 原合同当前有效金额 1200.0005：减项 1200.0006 拦截，恰好 1200.0005 放行
  const f2 = setupWithEffectiveAmount("1200.0005");
  await expect(
    f2.workbench.create(actor, {
      ...minimal,
      originalContractId: "original",
      contractName: "四位小数超额减项2",
      changeDirection: "decrease",
      amountYuan: 1200.0006
    })
  ).rejects.toThrow(/减项金额不能超过原合同当前有效金额（¥1200\.00元）/u);

  const exactAllowed = await f2.workbench.create(actor, {
    ...minimal,
    originalContractId: "original",
    contractName: "四位小数边界放行",
    changeDirection: "decrease",
    amountYuan: 1200.0005
  });
  expect(exactAllowed.form.changeDirection).toBe("decrease");
  expect(exactAllowed.form.amountYuan).toBe(1200.0005);
});

it("Wave 2: 原始表内草稿放开修改 projectId（先改 Contract 再改 ContractVersion 并重置参与公司快照），变更补充协议继续锁定项目", async () => {
  const f = fixture();
  await f.workbench.create(actor, { ...minimal, partyB: { name: "乙方材料商" }, amountYuan: 50000 });

  // Track strict update order: Contract.update MUST precede ContractVersion.update
  const order: string[] = [];
  const origContractUpdate = f.tx.contract.update;
  const origVersionUpdate = f.tx.contractVersion.update;
  f.tx.contract.update = jest.fn(async (arg: unknown) => {
    order.push("contract.update");
    return origContractUpdate(arg as never);
  }) as typeof origContractUpdate;
  f.tx.contractVersion.update = jest.fn(async (arg: unknown) => {
    order.push("contractVersion.update");
    return origVersionUpdate(arg as never);
  }) as typeof origVersionUpdate;

  const project2Id = randomUUID();
  // Target project project2Id has a different participating company
  f.tx.project.findUnique = jest.fn(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    isActive: true,
    contractingMode: "self_operated"
  })) as never;
  f.tx.projectParticipatingCompany.findFirst = jest.fn(async ({ where }: { where: { projectId?: string } }) =>
    where.projectId === project2Id
      ? { companyEntityId: "company-2", companyNameSnapshot: "新项目我方公司" }
      : { companyEntityId: "company-1", companyNameSnapshot: "我方公司" }
  ) as never;
  f.tx.companyEntity.findUnique = jest.fn(async ({ where }: { where: { id: string } }) => ({
    id: where.id,
    isActive: true,
    currentVersionNo: 1
  })) as never;
  f.tx.companyEntityVersion.findUnique = jest.fn(async ({ where }: { where: { companyEntityId_versionNo: { companyEntityId: string } } }) =>
    where.companyEntityId_versionNo.companyEntityId === "company-2"
      ? {
          id: "cv-2",
          companyEntityId: "company-2",
          versionNo: 1,
          name: "新项目我方公司",
          unifiedSocialCreditCode: "91530000NEW0002",
          registeredAddress: "昆明市新址"
        }
      : {
          id: "cv-1",
          companyEntityId: "company-1",
          versionNo: 1,
          name: "我方公司",
          unifiedSocialCreditCode: "91530000OLD0001",
          registeredAddress: "昆明市旧址"
        }
  ) as never;

  // Unauthorized target project MUST be rejected before mutating Contract or ContractVersion
  await expect(
    f.workbench.save(versionId, actor, {
      projectId: "project-denied",
      form: { contractName: "无权迁入项目" }
    })
  ).rejects.toThrow("当前账号无权在目标项目编辑或迁入合同草稿");
  expect(order).toEqual([]);

  // Authorize project2Id for actor
  f.visibility.visibleRequestedProjectIdsInTransaction.mockResolvedValue([projectId, project2Id]);

  const saved = await f.workbench.save(versionId, actor, {
    projectId: project2Id,
    form: { contractName: "迁入新项目合同", partyA: { name: "新项目我方公司", companyId: "company-2" } }
  });
  expect(saved.contract.projectId).toBe(project2Id);
  expect(order).toEqual(["contract.update", "contractVersion.update"]);
  expect(f.tx.contractVersion.update).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        companyEntityIdSnapshot: "company-2",
        companyEntityVersionId: "cv-2",
        companyEntityNameSnapshot: "新项目我方公司",
        affiliateAssignmentId: null
      })
    })
  );

  // Change supplement (with simpleOriginalContract) MUST remain locked to original project
  f.version.draftData = {
    ...(f.version.draftData as Record<string, unknown>),
    simpleOriginalContract: { id: "orig-c1", versionId: "orig-v1", name: "原合同", code: "HT-2026-000" }
  };
  await expect(
    f.workbench.save(versionId, actor, {
      projectId: "project-3",
      form: { contractName: "补充协议尝试改项目", contractTypeKey: "change_supplement" }
    })
  ).rejects.toThrow("变更补充协议或后续修订版本不可修改所属项目");
});
