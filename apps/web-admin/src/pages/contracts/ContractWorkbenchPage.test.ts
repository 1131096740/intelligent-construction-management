import { readFileSync } from "node:fs";
import { normalizeNotionBill } from "@jiangkong/shared-domain";
import { effectScope, nextTick, reactive } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContractRichBodyDocument } from "../../api/contract-workbench.api";
import type { SimpleContractFile, SimpleContractForm, SimpleContractWorkbench } from "../../api/simple-contract-workbench.api";
import { contractTypeOptions, useSimpleContractWorkbench } from "./workbench/use-simple-contract-workbench";
import { emptyNotionBill, priceBill } from "./workbench/notion-bill.utils";

const mocks = vi.hoisted(() => ({
  create: vi.fn(), fetch: vi.fn(), save: vi.fn(), generate: vi.fn(), submit: vi.fn(), upload: vi.fn(),
  replace: vi.fn(), push: vi.fn(), success: vi.fn(), regenerate: vi.fn(), delete: vi.fn(), detail: vi.fn(),
  createCapability: vi.fn(), readBody: vi.fn()
}));
const route = reactive<{ params: Record<string, string>; query: Record<string, string> }>({ params: {}, query: {} });
vi.mock("vue-router", () => ({
  useRoute: () => route, useRouter: () => ({ replace: mocks.replace, push: mocks.push })
}));
vi.mock("tdesign-vue-next", () => ({ MessagePlugin: { success: mocks.success, error: vi.fn() } }));
vi.mock("../../api/core-flow-read.api", () => ({ fetchContractDetail: mocks.detail, saveBlob: vi.fn() }));
vi.mock("../../api/contract-workbench.api", () => ({ fetchContractCreateCapabilities: mocks.createCapability }));
vi.mock("../../api/project-operating-profile.api", () => ({
  fetchProjectOperatingProfile: async () => ({
    participatingCompanies: [{ companyEntityId: "a", companyName: "我方公司", status: "active", effectiveFrom: "2026-12-01" }],
    constructionEnterprise: null
  })
}));
vi.mock("../../api/company-entity.api", () => ({ fetchActiveCompanyEntities: async () => [] }));
vi.mock("../../api/simple-contract-workbench.api", () => ({
  SimpleWorkbenchApiError: Error, createSimpleContractDraft: mocks.create, fetchSimpleContractWorkbench: mocks.fetch,
  saveSimpleContractWorkbench: mocks.save, getRichBody: mocks.readBody, generateRichBody: mocks.generate, submitRichContractForApproval: mocks.submit,
  uploadSimpleContractFile: mocks.upload, deleteSimpleContractFile: mocks.delete, fetchSimpleContractFileBlob: vi.fn(),
  listSimpleContractProjects: async () => [{ id: "p1", name: "滨河项目" }]
}));
const form: SimpleContractForm = {
  contractName: "项目供应合同", contractNo: "HT-2026-101", contractTypeKey: "material_purchase",
  contractRelationship: "in_ledger", partyA: { name: "我方公司" }, partyB: { name: "乙方公司", bankAccountNo: "0001" },
  amountYuan: 100, taxRatePercent: "13", invoiceType: "", pricingMode: "", signDate: "", startDate: "",
  endDate: "", deliveryLocation: "", qualityRequirement: "", settlementMethod: "", paymentTermsText: "按月付款",
  extraClausesText: "补充约定"
};
const body: ContractRichBodyDocument = {
  html: "<p>手工约定仍在</p>", title: form.contractName, plainTextExcerpt: "手工约定仍在",
  schemaVersion: 1, templateKey: "material_purchase", sourceFormSha256: "source", contentSha256: "fingerprint",
  revision: 4, updatedAt: "2026-12-06T01:00:00Z", generatedAt: "2026-12-06T01:00:00Z", updatedByUserId: "u1",
  pdfFileId: null, pdfSha256: null, pdfFileName: null, pdfSizeBytes: null
};
const scan: SimpleContractFile = { id: "scan", originalName: "盖章.pdf", mimeType: "application/pdf", sizeBytes: 1000, contentSha256: "scan", downloadUrl: "" };
const qualification: SimpleContractFile = { ...scan, id: "qualification", originalName: "参考.pdf" };

function workbench(overrides: Partial<SimpleContractWorkbench> = {}): SimpleContractWorkbench {
  return {
    contract: { id: "c1", projectId: "p1", name: form.contractName },
    version: { id: "v1", status: "draft", draftRevision: 2, changeType: "original", documentContentRevision: 4,
      documentContentFingerprint: body.contentSha256, updatedAt: "2026-12-06T01:00:00Z" },
    form: structuredClone(form), notionBill: emptyNotionBill(), richBody: body, richBodyStale: false,
    qualificationFiles: [], counterpartyScans: [],
    readiness: { canSaveDraft: true, hasCoreFields: true, hasRichBody: true, hasCounterpartyScan: false,
      canSubmitApproval: false, missingForApproval: ["请上传乙方盖章回传件"] }, ...overrides
  };
}

let unmount: (() => void) | undefined;
beforeEach(() => {
  vi.resetAllMocks();
  route.params = {};
  route.query = { projectId: "p1", contractTypeKey: "material_purchase" };
  mocks.replace.mockImplementation(async (target: string) => {
    const [rawPath, rawQuery = ""] = target.split("?");
    route.params = { contractId: rawPath.split("/").at(-1)! };
    route.query = Object.fromEntries(new URLSearchParams(rawQuery));
  });
  mocks.generate.mockResolvedValue({ document: body, formChangedSinceGenerate: false });
  mocks.createCapability.mockImplementation(async (projectId: string) => ({ projectId, availableActions: ["create_contract_draft"] }));
  mocks.readBody.mockResolvedValue({ canEdit: true, document: null });
  mocks.fetch.mockResolvedValue(workbench());
});
afterEach(() => unmount?.());

async function mount() {
  const scope = effectScope();
  unmount = () => scope.stop();
  const state = scope.run(useSimpleContractWorkbench)!;
  for (let index = 0; index < 12; index++) await Promise.resolve();
  await nextTick();
  return state;
}

describe("ContractWorkbenchPage state", () => {
  it("saves with only project and name, updates the URL, and generates the first body on step 2", async () => {
    mocks.create.mockResolvedValue(workbench({ richBody: null, form: { ...form, amountYuan: null, partyB: { name: "" } } }));
    const page = await mount();
    expect(page.canSave.value).toBe(false);
    page.form.value.contractName = form.contractName;
    expect(page.canSave.value).toBe(true);
    await page.saveDraft();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "p1", notionBill: expect.objectContaining({ rows: [] }),
      form: expect.objectContaining({ contractName: form.contractName, partyA: expect.objectContaining({ name: "我方公司" }),
        partyB: { name: "" }, amountYuan: null })
    }));
    expect(mocks.replace).toHaveBeenCalledWith("/合同工作台/c1?versionId=v1");
    expect(mocks.success).toHaveBeenCalledWith(expect.objectContaining({ content: "合同草稿已保存" }));
    expect(page.savedAt.value).toBe("2026-12-06T01:00:00Z");
    await page.advanceToBody();
    expect(mocks.generate).toHaveBeenCalledWith("v1", { templateKey: "material_purchase", expectedRevision: 0 });
    expect(page.step.value).toBe(2);
    expect(page.hasCore.value).toBe(false);
    expect(page.hasSavedBody.value).toBe(true);
    expect(page.counterpartyScans.value).toEqual([]);
  });

  it("auto-preselects the sole authorized project when creating a new draft without projectId", async () => {
    route.query = { contractTypeKey: "material_purchase" };
    const page = await mount();
    expect(page.projectId.value).toBe("p1");
    expect(page.hasUnsavedChanges.value).toBe(false);
  });

  it("uses the original contract's project and parties to create a supplement", async () => {
    route.query = { originalContractId: "original" };
    mocks.detail.mockResolvedValue({ contractVersionId: "parent-version" });
    mocks.create.mockResolvedValue(workbench({ richBody: null }));
    const page = await mount();
    expect(mocks.fetch).toHaveBeenCalledWith("parent-version");
    expect(page.projectId.value).toBe("p1");
    expect(page.form.value.contractTypeKey).toBe("change_supplement");
    expect(page.form.value.partyB).toEqual(form.partyB);
    page.form.value.contractName = "材料采购补充协议";
    await page.saveDraft();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      originalContractId: "original", projectId: "p1",
      form: expect.objectContaining({ contractTypeKey: "change_supplement", partyB: form.partyB })
    }));
  });

  it("does not open an explicit version belonging to another contract", async () => {
    route.params = { contractId: "c2" };
    route.query = { versionId: "v1" };
    const page = await mount();
    expect(page.error.value).toContain("读取的合同与当前链接不一致");
    expect(page.editable.value).toBe(false);
    expect(page.details.value).toBeUndefined();
  });

  it("reports real save errors and retries without losing entered fields", async () => {
    mocks.create.mockRejectedValueOnce(new Error("该合同编号已被使用，请更换后重试")).mockResolvedValue(workbench());
    const page = await mount();
    page.form.value.contractName = form.contractName;
    expect(await page.saveDraft()).toBe(false);
    expect(page.error.value).toContain("该合同编号已被使用，请更换后重试");
    expect(page.form.value.contractName).toBe(form.contractName);
    expect(await page.saveDraft()).toBe(true);
    await page.saveDraft();
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });

  it("preserves the form when the project no longer allows draft creation", async () => {
    mocks.createCapability.mockResolvedValue({ projectId: "p1", availableActions: [] });
    const page = await mount();
    page.form.value.contractName = form.contractName;
    expect(await page.saveDraft()).toBe(false);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(page.form.value.contractName).toBe(form.contractName);
  });

  it("retains a stale manual body and allows dismissing the warning until the form changes again", async () => {
    route.params = { contractId: "v1" };
    const page = await mount();
    page.step.value = 1;
    page.form.value.extraClausesText = "新增验收约定";
    page.step.value = 2;
    expect(page.bodyStale.value).toBe(true);
    expect(page.richBody.value?.html).toBe(body.html);
    page.keepBody();
    expect(page.bodyStale.value).toBe(false);
    expect(mocks.generate).not.toHaveBeenCalled();
    page.form.value.extraClausesText = "再次编辑的条款";
    expect(page.bodyStale.value).toBe(true);
  });

  it.each([
    ["rejected"],
    ["withdrawn"]
  ] as const)("preserves form, bill, clauses, body and files when resubmitting a %s draft", async lastApprovalOutcome => {
    route.params = { contractId: "c1" };
    route.query = { versionId: "v1" };
    const original = workbench({ counterpartyScans: [scan], qualificationFiles: [qualification], lastApprovalOutcome });
    original.notionBill = priceBill({ ...emptyNotionBill(), rows: [
      { id: "row", cells: { name: "钢材", quantity: 2, unitPriceInclTax: 2, taxRate: 13 } }
    ] });
    original.form.amountYuan = 4;
    original.version.status = "draft";
    const editedForm = { ...original.form, extraClausesText: `重提条款 ${lastApprovalOutcome}` };
    const saved = { ...original, form: editedForm, version: { ...original.version, status: "draft", draftRevision: 3 },
      readiness: { ...original.readiness, hasCounterpartyScan: true, canSubmitApproval: true, missingForApproval: [] } };
    mocks.fetch.mockResolvedValueOnce(original).mockResolvedValue(saved);
    mocks.save.mockResolvedValue(saved);
    const page = await mount();
    expect(page.previousStatus.value).toBe(lastApprovalOutcome);
    expect(page.counterpartyScans.value).toEqual([scan]);
    expect(page.qualificationFiles.value).toEqual([qualification]);
    page.form.value.extraClausesText = editedForm.extraClausesText;
    await page.submit();
    expect(mocks.save).toHaveBeenCalledWith("v1", expect.objectContaining({ notionBill: original.notionBill, form: editedForm }));
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.submit).toHaveBeenCalledWith("v1", expect.objectContaining({
      bodySource: "rich_html_pdf", expectedRevision: 3, documentContentRevision: 4,
      documentContentFingerprint: body.contentSha256, counterpartySignedFileIds: ["scan"]
    }));
    expect(mocks.success).toHaveBeenCalledWith({
      content:
        "合同审批已发起，系统将在工作日 09:30 / 14:30 汇总短信提醒审批人；如紧急请点击【短信催办】",
      duration: 2500,
      closeBtn: false
    });
    expect(mocks.push).toHaveBeenCalledWith({ path: "/合同管理/c1", query: { versionId: "v1" } });
  });

  it("syncs bill totals and a single tax rate, and preserves the selectable default with mixed rates", async () => {
    const page = await mount();
    page.form.value.amountYuan = 42;
    page.form.value.taxRatePercent = "6";
    const row = { id: "steel", cells: { quantity: 100, taxRate: 13, unitPriceInclTax: 113 } };
    page.notionBill.value = priceBill({ ...emptyNotionBill(), rows: [row] });
    expect(page.form.value).toMatchObject({ amountYuan: 11300, taxRatePercent: "13" });
    expect(page.notionBill.value).toMatchObject({ totalAmountExclTaxYuan: 10000, totalTaxAmountYuan: 1300 });
    page.notionBill.value = priceBill({ ...emptyNotionBill(), rows: [row, {
      id: "cement", priceInputMode: "excl", cells: { quantity: 1, taxRate: 9, unitPriceExclTax: 100 }
    }] });
    expect(page.form.value).toMatchObject({ amountYuan: 11409, taxRatePercent: "13" });
    expect(page.notionBill.value).toMatchObject({ totalAmountExclTaxYuan: 10100, totalTaxAmountYuan: 1309 });
    page.form.value.taxRatePercent = "9";
    page.notionBill.value = emptyNotionBill();
    page.form.value.amountYuan = 25;
    expect(page.form.value).toMatchObject({ amountYuan: 25, taxRatePercent: "9" });
  });

  it("requires a saved body while counterparty scans and qualifications are optional for submission (#861)", async () => {
    route.params = { contractId: "v1" };
    const saved = workbench({
      readiness: {
        canSaveDraft: true,
        hasCoreFields: true,
        hasRichBody: true,
        hasCounterpartyScan: false,
        canSubmitApproval: true,
        missingForApproval: []
      }
    });
    mocks.fetch.mockResolvedValue(saved);
    const page = await mount();
    page.wordDirty.value = true;
    await page.submit();
    expect(mocks.submit).not.toHaveBeenCalled();
    page.wordDirty.value = false;
    expect(page.counterpartyScans.value).toEqual([]);
    expect(page.qualificationFiles.value).toEqual([]);
    await page.submit();
    expect(mocks.submit).toHaveBeenCalledTimes(1);
    expect(mocks.submit).toHaveBeenCalledWith("v1", expect.objectContaining({
      counterpartySignedFileIds: []
    }));
  });

  it.each(["in_approval", "approved", "effective"])("provides a read-only detail link for %s versions", async status => {
    route.params = { contractId: "v1" };
    const item = workbench();
    item.version.status = status;
    item.readiness.canSaveDraft = false;
    mocks.fetch.mockResolvedValue(item);
    const page = await mount();
    expect(page.editable.value).toBe(false);
    expect(page.details.value).toEqual({ path: "/合同管理/c1", query: { versionId: "v1" } });
  });

  it("validates partyA against project participating companies and resets partyA when scope changes", async () => {
    const page = await mount();
    expect(page.partyAOptions.value).toEqual([{ companyId: "a", name: "我方公司", creditCode: null }]);
    page.form.value.contractName = "合同";
    page.form.value.partyB.name = "乙方";
    page.form.value.amountYuan = 100;
    expect(page.hasCore.value).toBe(true);

    page.form.value.partyA = { name: "未参与公司", companyId: null };
    expect(page.hasCore.value).toBe(false);

    page.changeCreationScope("p2", "in_ledger");
    expect(page.projectId.value).toBe("p2");
    expect(page.form.value.partyA.name).toBe("");
    for (let index = 0; index < 8; index++) await Promise.resolve();
    expect(page.form.value.partyA).toMatchObject({ name: "我方公司", companyId: "a" });
  });

  it("does not overwrite contract amount to 0 when bill row only has quantity or unit price", async () => {
    const page = await mount();
    page.form.value.amountYuan = 500;
    page.notionBill.value = priceBill({
      ...emptyNotionBill(),
      rows: [{ id: "partial", cells: { name: "钢材", quantity: 10 } }]
    });
    expect(page.form.value.amountYuan).toBe(500);
  });

  it("supports increase, decrease (with original amount cap check), and unchanged directions on change_supplement", async () => {
    route.query = { originalContractId: "original" };
    mocks.detail.mockResolvedValue({ contractVersionId: "parent-version", amountCents: "100000", amountLimitType: "capped" });
    const parentWb = workbench({ form: { ...form, amountYuan: 1000 } });
    mocks.fetch.mockResolvedValue(parentWb);
    mocks.create.mockImplementation(async (payload: { form: SimpleContractForm }) =>
      workbench({
        richBody: null,
        form: { ...form, ...payload.form, contractTypeKey: "change_supplement" },
        originalContract: {
          id: "original",
          versionId: "parent-version",
          name: form.contractName,
          code: form.contractNo,
          isUnlimited: false,
          currentEffectiveAmountYuan: "1000.0000"
        }
      })
    );
    const page = await mount();
    expect(page.form.value.contractTypeKey).toBe("change_supplement");
    expect(page.form.value.changeDirection).toBe("increase");
    expect(page.originalContractInfo.value?.currentEffectiveAmountYuan).toBe("1000.0000");

    page.form.value.contractName = "工期与金额补充协议";

    // Decrease within cap -> hasCore true, negative signed delta
    page.form.value.changeDirection = "decrease";
    page.form.value.amountYuan = 200;
    expect(page.form.value.changeAmountDeltaYuan).toBe("-200.0000");
    expect(page.hasCore.value).toBe(true);

    // Decrease exceeding original contract effective amount -> hasCore false
    page.form.value.amountYuan = 1500;
    expect(page.hasCore.value).toBe(false);

    // 4-decimal cap check: 1000.0001 and 1000.004 both exceed 1000.0000; exact 1000.0000 is valid; sub-cent 0.0001 is rejected like backend
    page.form.value.amountYuan = 1000.004;
    expect(page.hasCore.value).toBe(false);
    page.form.value.amountYuan = 1000.0001;
    expect(page.hasCore.value).toBe(false);
    page.form.value.amountYuan = 1000.0000;
    expect(page.hasCore.value).toBe(true);
    expect(page.form.value.changeAmountDeltaYuan).toBe("-1000.0000");
    page.form.value.amountYuan = 0.0001;
    expect(page.hasCore.value).toBe(false);

    // Unchanged -> normalizes amountYuan to 0, delta to 0.0000, hasCore true
    page.form.value.changeDirection = "unchanged";
    expect(page.form.value.amountYuan).toBe(0);
    expect(page.form.value.changeAmountDeltaYuan).toBe("0.0000");
    expect(page.hasCore.value).toBe(true);

    await page.saveDraft();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      originalContractId: "original",
      form: expect.objectContaining({
        contractTypeKey: "change_supplement",
        changeDirection: "unchanged",
        amountYuan: 0,
        changeAmountDeltaYuan: "0.0000"
      })
    }));
  });

  it("includes professional_subcontract option and generates body with matching templateKey", async () => {
    expect(contractTypeOptions).toContainEqual({ label: "专业分包", value: "professional_subcontract" });
    route.query = { projectId: "p1", contractTypeKey: "professional_subcontract" };
    mocks.create.mockResolvedValue(workbench({
      richBody: null,
      form: { ...form, contractName: "幕墙专业分包合同", contractTypeKey: "professional_subcontract" }
    }));
    const page = await mount();
    expect(page.form.value.contractTypeKey).toBe("professional_subcontract");
    page.form.value.contractName = "幕墙专业分包合同";
    await page.advanceToBody();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      form: expect.objectContaining({ contractTypeKey: "professional_subcontract" })
    }));
    expect(mocks.generate).toHaveBeenCalledWith("v1", { templateKey: "professional_subcontract", expectedRevision: 0 });
  });

  it("supports uncapped contracts with null amountYuan, optional unit-price bill, and fixed advance limit (#627)", async () => {
    route.query = { projectId: "p1", contractTypeKey: "material_purchase" };
    mocks.create.mockImplementation(async (payload: { form: SimpleContractForm }) =>
      workbench({
        richBody: null,
        form: { ...form, ...payload.form, amountNature: "uncapped", amountYuan: null }
      })
    );
    const page = await mount();
    page.form.value.contractName = "钢筋单价框架敞口合同";
    page.form.value.partyA = { companyId: "a", name: "我方公司" };
    page.form.value.partyB = { name: "乙供应商" };
    page.form.value.amountNature = "uncapped";
    page.form.value.amountYuan = null;
    page.form.value.advanceLimitYuan = 50000;
    expect(page.hasCore.value).toBe(true);

    // Updating a bill on an uncapped contract must NOT invent or overwrite amountYuan
    page.notionBill.value = normalizeNotionBill({
      version: 1,
      columns: [],
      rows: [{ id: "r1", cells: { name: "螺纹钢", unitPrice: 4200, taxRate: 13 } }]
    }, "13");
    expect(page.form.value.amountYuan).toBeNull();
    expect(page.form.value.taxRatePercent).toBe("13");

    await page.saveDraft();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      form: expect.objectContaining({
        amountNature: "uncapped",
        amountYuan: null,
        advanceLimitYuan: 50000
      })
    }));
  });

  it("clears hasUnsavedChanges synchronously before router.replace on new draft save and before router.push on submit (#675)", async () => {
    const savedDraft = workbench({
      counterpartyScans: [scan],
      readiness: {
        canSaveDraft: true,
        hasCoreFields: true,
        hasRichBody: true,
        hasCounterpartyScan: true,
        canSubmitApproval: true,
        missingForApproval: []
      }
    });
    mocks.create.mockResolvedValue(savedDraft);
    mocks.fetch.mockResolvedValue(savedDraft);
    mocks.submit.mockResolvedValue({ ok: true });

    const page = await mount();
    // Clean right after initial mount (even with default partyA autofilled)
    expect(page.hasUnsavedChanges.value).toBe(false);

    page.form.value.contractName = form.contractName;
    expect(page.hasUnsavedChanges.value).toBe(true);

    let dirtyDuringReplace: boolean | null = null;
    mocks.replace.mockImplementation(async (target: string) => {
      dirtyDuringReplace = page.hasUnsavedChanges.value;
      const [rawPath, rawQuery = ""] = target.split("?");
      route.params = { contractId: rawPath.split("/").at(-1)! };
      route.query = Object.fromEntries(new URLSearchParams(rawQuery));
    });

    await page.saveDraft();
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(dirtyDuringReplace).toBe(false);
    expect(page.hasUnsavedChanges.value).toBe(false);

    let dirtyDuringSubmitPush: boolean | null = null;
    mocks.push.mockImplementation(async () => {
      dirtyDuringSubmitPush = page.hasUnsavedChanges.value;
    });

    await page.submit();
    expect(mocks.submit).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(dirtyDuringSubmitPush).toBe(false);
  });

  it("allows Excel (.xls/.xlsx) files for qualification attachments while keeping counterparty_scan restricted to PDF/images", async () => {
    const page = await mount();
    const xlsx = new File(["PK\x03\x04"], "合同单价表.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
    const xls = new File(["OLE2"], "历史单价表.xls", {
      type: "application/vnd.ms-excel"
    });

    page.queueFiles("qualification", [xlsx, xls]);
    expect(page.pendingFiles.value.filter((item) => item.purpose === "qualification").map((item) => item.file.name)).toEqual([
      "合同单价表.xlsx",
      "历史单价表.xls"
    ]);

    page.queueFiles("counterparty_scan", [xlsx]);
    expect(page.pendingFiles.value.filter((item) => item.purpose === "counterparty_scan")).toEqual([]);
  });

  it("exposes unified 6 main contract types and maps both other and general_direct_payment to generic rich-body template", async () => {
    const mainOptions = contractTypeOptions.filter((option) => option.value !== "change_supplement");
    expect(mainOptions).toEqual([
      { label: "材料采购", value: "material_purchase" },
      { label: "设备租赁", value: "equipment_rental" },
      { label: "劳务分包", value: "labor_subcontract" },
      { label: "专业分包", value: "professional_subcontract" },
      { label: "其他合同", value: "other" },
      { label: "直接付款合同", value: "general_direct_payment" }
    ]);

    route.query = { projectId: "p1", contractTypeKey: "general_direct_payment" };
    mocks.create.mockResolvedValue(workbench({
      richBody: null,
      form: { ...form, contractName: "技术咨询直付合同", contractTypeKey: "general_direct_payment" }
    }));
    const page = await mount();
    expect(page.form.value.contractTypeKey).toBe("general_direct_payment");
    page.form.value.contractName = "技术咨询直付合同";
    await page.advanceToBody();
    expect(mocks.generate).toHaveBeenCalledWith("v1", { templateKey: "generic", expectedRevision: 0 });
  });

  it("preserves empty string taxRatePercent and invoiceType in saved JSON payload after clearing", async () => {
    route.params = { contractId: "c1" };
    route.query = { versionId: "v1" };
    const existing = workbench({
      form: { ...form, taxRatePercent: "13", invoiceType: "增值税专用发票" }
    });
    mocks.fetch.mockResolvedValue(existing);
    mocks.save.mockImplementation(async (_id: string, payload: { form: SimpleContractForm }) =>
      workbench({ form: { ...existing.form, ...payload.form } })
    );
    const page = await mount();
    page.form.value.taxRatePercent = "";
    page.form.value.invoiceType = "";

    await page.saveDraft();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    const [, rawPayload] = mocks.save.mock.calls[0] as [string, { form: SimpleContractForm }];
    const wireBody = JSON.parse(JSON.stringify(rawPayload)) as { form: Record<string, unknown> };
    expect(wireBody.form).toHaveProperty("taxRatePercent", "");
    expect(wireBody.form).toHaveProperty("invoiceType", "");
  });

  it("aligns desktop step 2 next-step button labels with optional counterparty scan policy", () => {
    const pageSource = readFileSync(new URL("./ContractWorkbenchPage.vue", import.meta.url), "utf8");
    const step2Source = readFileSync(new URL("./workbench/SimpleContractStep2Body.vue", import.meta.url), "utf8");

    expect(pageSource).toContain("前往提交审批");
    expect(pageSource).not.toContain("上传乙方盖章件");
    expect(step2Source).toContain("下一步：核对并发起审批 →");
    expect(step2Source).not.toContain("下一步：上传乙方盖章件 →");
  });

  it("Wave 2: passes updated projectId when saving an existing original draft after switching project, while ContractWorkbenchPage & ContractTakeoverPage unlock original drafts", async () => {
    route.params = { contractId: "c1" };
    route.query = { versionId: "v1" };
    const existing = workbench();
    mocks.fetch.mockResolvedValue(existing);
    mocks.save.mockResolvedValue(workbench({ contract: { id: "c1", projectId: "p2", name: form.contractName } }));

    const page = await mount();
    page.changeCreationScope("p2", "in_ledger");
    for (let index = 0; index < 6; index++) await Promise.resolve();
    await nextTick();
    expect(page.projectId.value).toBe("p2");

    await page.saveDraft();
    expect(mocks.save).toHaveBeenCalledWith(
      "v1",
      expect.objectContaining({ projectId: "p2" })
    );

    const fs = await import("node:fs");
    const path = await import("node:path");
    const workbenchSrc = fs.readFileSync(path.resolve(__dirname, "./ContractWorkbenchPage.vue"), "utf8");
    const takeoverSrc = fs.readFileSync(path.resolve(__dirname, "./ContractTakeoverPage.vue"), "utf8");
    expect(workbenchSrc).toContain("snapshot.version.changeType !== 'original'");
    expect(takeoverSrc).not.toContain(':project-locked="Boolean(takeoverId)"');
    expect(takeoverSrc).toContain("projectId: projectId.value");
  });

  it("Handfeel B: does not silently default new draft contractTypeKey to 'other' and blocks saving empty contractTypeKey", async () => {
    route.query = { projectId: "p1" };
    mocks.create.mockResolvedValue(workbench({
      richBody: null,
      form: { ...form, contractName: "显式选择结算方式合同", contractTypeKey: "general_direct_payment" }
    }));

    const page = await mount();
    expect(page.form.value.contractTypeKey).toBe("");
    page.form.value.contractName = "显式选择结算方式合同";
    page.form.value.partyB.name = "合作方";
    page.form.value.amountYuan = 5000;
    expect(page.canSave.value).toBe(false);
    expect(page.hasCore.value).toBe(false);

    expect(await page.saveDraft()).toBe(false);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(page.error.value).toContain("请先选择合同类型");

    page.form.value.contractTypeKey = "general_direct_payment";
    expect(page.canSave.value).toBe(true);
    expect(page.hasCore.value).toBe(true);
    expect(await page.saveDraft()).toBe(true);
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        form: expect.objectContaining({ contractTypeKey: "general_direct_payment" })
      })
    );
  });

  it("Handfeel B: Step 3 submit checklist echoes contract type & settlement dual badges with one-click jump back to step 1", () => {
    const workbenchSrc = readFileSync(new URL("./ContractWorkbenchPage.vue", import.meta.url), "utf8");
    const step3Src = readFileSync(new URL("./workbench/SimpleContractStep3Submit.vue", import.meta.url), "utf8");

    expect(workbenchSrc).toContain(':contract-type-key="form.contractTypeKey"');
    expect(workbenchSrc).toContain(':contract-relationship="form.contractRelationship"');
    expect(step3Src).toContain("resolveContractTypeDisplayBadges");
    expect(step3Src).toContain("<JgStatusTag");
    expect(step3Src).toContain("合同类型与结算口径");
    expect(step3Src).toContain("@click=\"$emit('go-step', 1)\"");
  });
});
