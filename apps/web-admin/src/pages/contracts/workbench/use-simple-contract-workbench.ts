import { computed, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { MessagePlugin } from "tdesign-vue-next";
import {
  createSimpleContractDraft, deleteSimpleContractFile, exportSimpleBillXlsx, fetchSimpleContractWorkbench, generateRichBody,
  importSimpleBillXlsx, listSimpleContractProjects, saveSimpleContractWorkbench, SimpleWorkbenchApiError,
  submitRichContractForApproval, uploadSimpleContractFile,
  type SimpleContractFile, type SimpleContractFilePurpose, type SimpleContractForm, type SimpleContractSave, type SimpleContractWorkbench
} from "../../../api/simple-contract-workbench.api";
import { fetchContractDetail, saveBlob } from "../../../api/core-flow-read.api";
import { fetchActiveCompanyEntities } from "../../../api/company-entity.api";
import { fetchProjectOperatingProfile } from "../../../api/project-operating-profile.api";
import { formatUnknownApiError } from "../../../api/error-message";
import type { ContractHtmlTemplateKey, ContractRichBodyDocument } from "../../../api/contract-workbench.api";
import { emptyNotionBill, exportBillCsv, importBillCsv } from "./notion-bill.utils";

export const editableDraftStates = ["draft", "rejected", "withdrawn"];
export const contractTypeOptions: Array<{ label: string; value: ContractHtmlTemplateKey }> = [
  { label: "材料采购", value: "material_purchase" }, { label: "设备租赁", value: "equipment_rental" },
  { label: "劳务分包", value: "labor_subcontract" }, { label: "通用合同", value: "generic" },
  { label: "变更补充协议", value: "change_supplement" }
];

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

function newForm(typeKey: string, change: boolean): SimpleContractForm {
  const selected = contractTypeOptions.find(option => option.value === typeKey);
  return {
    contractName: "", contractNo: "", contractTypeKey: change ? "change_supplement" : selected?.value ?? "generic",
    contractRelationship: "in_ledger", partyA: { name: "" }, partyB: { name: "" }, amountYuan: null,
    taxRatePercent: "", invoiceType: "", pricingMode: "", signDate: "", startDate: "", endDate: "",
    deliveryLocation: "", qualityRequirement: "", settlementMethod: "", paymentTermsText: "", extraClausesText: ""
  };
}

export function useSimpleContractWorkbench() {
  const route = useRoute();
  const router = useRouter();
  const step = ref(1);
  const projectId = ref("");
  const form = ref(newForm("", false));
  const notionBill = ref(emptyNotionBill());
  const snapshot = shallowRef<SimpleContractWorkbench>();
  const projects = ref<Array<{ label: string; value: string }>>([]);
  const richBody = shallowRef<ContractRichBodyDocument | null>(null);
  const serverStale = ref(false);
  const wordDirty = ref(false);
  const savedAt = ref("");
  const previousStatus = ref("");
  const loading = ref(true);
  const error = ref("");
  const projectError = ref("");
  const operation = ref<"save" | "generate" | "file" | "bill" | "submit">();
  const qualificationFiles = ref<SimpleContractFile[]>([]);
  const counterpartyScans = ref<SimpleContractFile[]>([]);
  const pendingFiles = shallowRef<Array<{ id: string; purpose: SimpleContractFilePurpose; file: File }>>([]);
  const id = computed(() => snapshot.value?.version.id ?? "");
  const originalContractId = computed(() => text(route.query.originalContractId));
  const atNewRoute = computed(() => !text(route.params.contractId));
  const editable = computed(() => snapshot.value ? editableDraftStates.includes(snapshot.value.version.status) && snapshot.value.readiness.canSaveDraft : atNewRoute.value && !loading.value);
  const canSave = computed(() => editable.value && Boolean(projectId.value && form.value.contractName.trim()));
  const hasCore = computed(() => Boolean(projectId.value && form.value.contractName.trim() && form.value.partyA.name.trim() &&
    form.value.partyB.name.trim() && Math.round((form.value.amountYuan ?? 0) * 100) > 0));
  const hasSavedBody = computed(() => Boolean(richBody.value?.html.trim() && !wordDirty.value));
  const status = computed(() => snapshot.value?.version.status ?? "draft");
  const signature = computed(() => JSON.stringify([projectId.value, form.value, notionBill.value]));
  const savedSignature = ref("");
  const staleDismissed = ref("");
  const bodyStale = computed(() => Boolean(richBody.value && (serverStale.value || signature.value !== savedSignature.value) &&
    staleDismissed.value !== signature.value));
  const details = computed(() => snapshot.value && ({
    path: `/合同管理/${encodeURIComponent(snapshot.value.contract.id)}`,
    query: { versionId: snapshot.value.version.id }
  }));
  let loadSequence = 0;
  let submission: { coordinates: string; key: string } | undefined;

  function applyFiles(value: Pick<SimpleContractWorkbench, "qualificationFiles" | "counterpartyScans">) {
    qualificationFiles.value = value.qualificationFiles;
    counterpartyScans.value = value.counterpartyScans;
  }

  function applySnapshot(value: SimpleContractWorkbench) {
    snapshot.value = value;
    projectId.value = value.contract.projectId;
    form.value = { ...value.form, partyA: { ...value.form.partyA }, partyB: { ...value.form.partyB } };
    notionBill.value = value.notionBill;
    richBody.value = value.richBody;
    serverStale.value = value.richBodyStale;
    savedSignature.value = signature.value;
    savedAt.value = value.version.updatedAt;
    applyFiles(value);
  }

  async function loadProjects() {
    projectError.value = "";
    try {
      projects.value = (await listSimpleContractProjects()).map(project => ({ label: project.name, value: project.id }));
    } catch (failure) {
      projectError.value = formatUnknownApiError(failure, "读取项目失败，请重试");
    }
  }

  function matchesContract(value: SimpleContractWorkbench, routeId: string) {
    return [value.version.id, value.contract.id, value.contract.code, value.contract.temporaryCode].includes(routeId);
  }

  async function load() {
    const routeId = text(route.params.contractId);
    const explicitVersion = text(route.query.versionId);
    if (snapshot.value && (explicitVersion || routeId) === id.value && matchesContract(snapshot.value, routeId)) return;
    const sequence = ++loadSequence;
    const original = originalContractId.value;
    loading.value = true;
    step.value = 1;
    error.value = "";
    snapshot.value = undefined;
    wordDirty.value = false;
    previousStatus.value = "";
    pendingFiles.value = [];
    submission = undefined;
    staleDismissed.value = "";
    richBody.value = null;
    serverStale.value = false;
    savedAt.value = "";
    form.value = newForm(text(route.query.contractTypeKey) || text(route.query.contractType), Boolean(original));
    notionBill.value = emptyNotionBill();
    applyFiles({ qualificationFiles: [], counterpartyScans: [] });
    projectId.value = text(route.query.projectId);
    try {
      if (routeId) {
        let expectedVersion = explicitVersion || routeId;
        let value: SimpleContractWorkbench;
        try {
          value = await fetchSimpleContractWorkbench(expectedVersion);
        } catch (failure) {
          if (explicitVersion || !(failure instanceof SimpleWorkbenchApiError) || ![400, 404].includes(failure.status)) throw failure;
          const detail = await fetchContractDetail(routeId);
          expectedVersion = detail.contractVersionId;
          value = await fetchSimpleContractWorkbench(expectedVersion);
        }
        if (sequence !== loadSequence) return;
        if (value.version.id !== expectedVersion || (explicitVersion && !matchesContract(value, routeId))) {
          throw new Error("读取的合同与当前链接不一致，请从合同工作台重新打开");
        }
        if (["rejected", "withdrawn"].includes(value.version.status)) previousStatus.value = value.version.status;
        applySnapshot(value);
        if (editable.value) void loadProjects();
      } else {
        void loadProjects();
        if (original) {
          const detail = await fetchContractDetail(original);
          const parent = await fetchSimpleContractWorkbench(detail.contractVersionId);
          if (sequence !== loadSequence) return;
          projectId.value ||= parent.contract.projectId;
          form.value.contractRelationship = parent.form.contractRelationship;
          form.value.partyA = { ...parent.form.partyA };
          form.value.partyB = { ...parent.form.partyB };
        }
      }
    } catch (failure) {
      if (sequence === loadSequence) error.value = formatUnknownApiError(failure, "读取合同资料失败，请重试");
    } finally {
      if (sequence === loadSequence) loading.value = false;
    }
  }

  watch(() => [route.params.contractId, route.query.versionId, route.query.projectId, route.query.contractTypeKey,
    route.query.contractType, route.query.originalContractId], () => void load(), { immediate: true });

  async function defaultPartyA() {
    const project = projectId.value;
    const relationship = form.value.contractRelationship;
    if (!project || !atNewRoute.value || originalContractId.value || loading.value || form.value.partyA.name.trim()) return;
    let party: { name: string; companyId: string } | undefined;
    try {
      const profile = await fetchProjectOperatingProfile(project);
      if (relationship === "affiliate") {
        const enterprise = profile.constructionEnterprise;
        if (enterprise) party = { name: enterprise.name, companyId: enterprise.businessPartyId };
      } else {
        const company = profile.participatingCompanies.filter(row => row.status === "active" || row.status === "scheduled_inactive")
          .sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom))[0];
        if (company) party = { name: company.companyName, companyId: company.companyEntityId };
      }
    } catch {
      // The create endpoint also resolves project signing defaults when party A is omitted.
    }
    if (!party && relationship !== "affiliate") {
      const companies = await fetchActiveCompanyEntities().catch(() => []);
      if (companies.length === 1) party = { name: companies[0].name, companyId: companies[0].id };
    }
    if (party && atNewRoute.value && projectId.value === project && form.value.contractRelationship === relationship && !form.value.partyA.name.trim()) {
      form.value.partyA = { ...form.value.partyA, ...party };
    }
  }

  watch([projectId, () => form.value.contractRelationship, loading], () => void defaultPartyA(), { immediate: true });

  function changeCreationScope(project: string, relationship = form.value.contractRelationship) {
    if (!id.value && form.value.partyA.companyId && !originalContractId.value) form.value.partyA = { name: "" };
    projectId.value = project;
    form.value.contractRelationship = relationship;
  }

  async function run(kind: NonNullable<typeof operation.value>, action: () => Promise<void>) {
    if (operation.value || loading.value) return false;
    operation.value = kind;
    error.value = "";
    try {
      await action();
      return true;
    } catch (failure) {
      error.value = formatUnknownApiError(failure, "操作失败，请重试");
      return false;
    } finally {
      operation.value = undefined;
    }
  }

  async function persist() {
    if (!canSave.value) throw new Error("请先选择所属项目并填写合同名称");
    if (id.value && signature.value === savedSignature.value && status.value === "draft") return;
    const current = form.value;
    const payload: SimpleContractSave = { form: { ...current }, notionBill: notionBill.value };
    const version = id.value;
    const original = originalContractId.value;
    if (!version && !Object.values(current.partyA).some(Boolean)) delete payload.form.partyA;
    if (!version && original && !Object.values(current.partyB).some(Boolean)) delete payload.form.partyB;
    const next = version ? await saveSimpleContractWorkbench(version, payload)
      : await createSimpleContractDraft({ ...payload, projectId: projectId.value, ...(original ? { originalContractId: original } : {}) });
    const dismissed = staleDismissed.value === signature.value;
    applySnapshot(next);
    if (dismissed) staleDismissed.value = signature.value;
    if (!version) await router.replace(`/合同工作台/${encodeURIComponent(next.version.id)}`);
  }

  async function uploadPending() {
    for (const entry of pendingFiles.value) {
      try {
        applyFiles(await uploadSimpleContractFile(id.value, entry.purpose, entry.file));
        pendingFiles.value = pendingFiles.value.filter(file => file.id !== entry.id);
      } catch (failure) {
        throw new Error(`${entry.file.name}：${formatUnknownApiError(failure, "上传合同附件失败")}`);
      }
    }
  }

  function saveDraft() {
    return run("save", async () => {
      await persist();
      await uploadPending();
    });
  }

  function bodySaved(body: ContractRichBodyDocument, changed: boolean) {
    richBody.value = body;
    serverStale.value = changed;
    if (!changed) staleDismissed.value = "";
  }

  async function advanceToBody() {
    const saved = await saveDraft();
    if (!saved) return;
    if (!richBody.value) {
      await run("generate", async () => {
        const result = await generateRichBody(id.value, { templateKey: form.value.contractTypeKey, expectedRevision: 0 });
        bodySaved(result.document, result.formChangedSinceGenerate);
      });
    }
    step.value = 2;
  }

  function keepBody() {
    staleDismissed.value = signature.value;
  }

  function syncAmount(total: number) {
    form.value.amountYuan = total;
    MessagePlugin.success("已将清单合计同步为合同总金额");
  }

  function queueFiles(purpose: SimpleContractFilePurpose, files: File[]) {
    if (!editable.value || operation.value) return;
    const allowed = files.filter(file => /\.(pdf|jpe?g|png|webp)$/iu.test(file.name));
    pendingFiles.value = [...pendingFiles.value, ...allowed.map(file => ({ id: crypto.randomUUID(), purpose, file }))];
    if (allowed.length && id.value) void run("file", uploadPending);
    if (allowed.length !== files.length) MessagePlugin.error("请选择 PDF、JPG、PNG 或 WebP 附件");
  }

  function removeFile(fileId: string) {
    if (pendingFiles.value.some(entry => entry.id === fileId)) {
      pendingFiles.value = pendingFiles.value.filter(entry => entry.id !== fileId);
      return;
    }
    void run("file", async () => { applyFiles(await deleteSimpleContractFile(id.value, fileId)); });
  }

  function importBill(file: File) {
    return run("bill", async () => {
      if (!id.value && /\.xlsx$/iu.test(file.name)) {
        if (!canSave.value) throw new Error("请先选择项目并填写合同名称以导入 XLSX，或直接导入 CSV");
        await persist();
      }
      if (id.value) notionBill.value = (await importSimpleBillXlsx(id.value, file)).notionBill;
      else {
        if (file.size > 10 * 1024 * 1024 || !/\.csv$/iu.test(file.name)) throw new Error("请选择不超过十兆的 CSV 合同清单");
        notionBill.value = importBillCsv(await file.text());
      }
    });
  }

  function exportBill() {
    return run("bill", async () => {
      if (id.value) {
        const file = await exportSimpleBillXlsx(id.value, { notionBill: notionBill.value, contractName: form.value.contractName });
        saveBlob(file.blob, file.fileName);
      } else saveBlob(exportBillCsv(notionBill.value), "合同清单.csv");
    });
  }

  async function submit() {
    if (!hasCore.value || !hasSavedBody.value || !counterpartyScans.value.length) return;
    await run("submit", async () => {
      await persist();
      await uploadPending();
      const latest = await fetchSimpleContractWorkbench(id.value);
      if (!latest.readiness.canSubmitApproval) throw new Error(latest.readiness.missingForApproval.join("；") || "当前合同不能发起审批");
      const fingerprint = latest.version.documentContentFingerprint;
      if (!fingerprint || latest.richBody?.contentSha256 !== richBody.value?.contentSha256) {
        throw new Error("合同正文已变化，请返回第 2 步核对后再提交");
      }
      const intent = {
        bodySource: "rich_html_pdf" as const,
        submissionProtocolVersion: 2 as const,
        expectedRevision: latest.version.draftRevision,
        documentContentRevision: latest.version.documentContentRevision,
        documentContentFingerprint: fingerprint,
        counterpartySignedFileIds: latest.counterpartyScans.map(file => file.id)
      };
      const coordinates = JSON.stringify([id.value, intent]);
      if (submission?.coordinates !== coordinates) submission = { coordinates, key: crypto.randomUUID() };
      await submitRichContractForApproval(id.value, { ...intent, idempotencyKey: submission.key });
      MessagePlugin.success("合同审批已发起，系统将向审批人发送短信提醒");
      if (details.value) await router.push(details.value);
    });
  }

  return {
    step, id, projectId, form, notionBill, projects, snapshot, richBody, wordDirty, savedAt, previousStatus, loading,
    error, projectError, operation, qualificationFiles, counterpartyScans, pendingFiles, editable, canSave, hasCore, hasSavedBody,
    status, bodyStale, details, load, loadProjects, changeCreationScope, saveDraft, advanceToBody, bodySaved, keepBody,
    syncAmount, queueFiles, removeFile, importBill, exportBill, submit
  };
}
