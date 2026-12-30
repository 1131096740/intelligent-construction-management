import { hasBillPrice, normalizeContractTypeKey, normalizeNotionBill, notionBillTaxRates } from "@jiangkong/shared-domain";
import { computed, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { toastError, toastSuccess } from "../../../lib/feedback-toast";
import {
  createSimpleContractDraft, deleteSimpleContractFile, exportSimpleBillXlsx, fetchSimpleContractWorkbench, generateRichBody,
  getRichBody, importSimpleBillXlsx, listSimpleContractProjects, saveSimpleContractWorkbench, SimpleWorkbenchApiError,
  submitRichContractForApproval, uploadSimpleContractFile,
  type SimpleContractFile, type SimpleContractFilePurpose, type SimpleContractForm,
  type SimpleContractFormContractTypeKey, type SimpleContractSave,
  type SimpleContractTypeKey, type SimpleContractWorkbench, type SimpleOriginalContractSummary
} from "../../../api/simple-contract-workbench.api";
import { fetchContractDetail, fetchSignedContractChanges, saveBlob } from "../../../api/core-flow-read.api";
import { parseYuanToTenThousandthsBigInt } from "../../../lib/rmb-uppercase";
import { fetchProjectOperatingProfile } from "../../../api/project-operating-profile.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { fetchContractCreateCapabilities } from "../../../api/contract-workbench.api";
import type { ContractDraftV2SubmissionIntent, ContractHtmlTemplateKey, ContractRichBodyDocument } from "../../../api/contract-workbench.api";
import { emptyNotionBill, exportBillCsv, importBillCsv } from "./notion-bill.utils";
import { APPROVAL_SUBMIT_SMS_DIGEST_HINT } from "../../../lib/duty-sms-status";

async function createDraftWithCapability(payload: SimpleContractSave & { projectId: string; originalContractId?: string }) {
  const capability = await fetchContractCreateCapabilities(payload.projectId);
  const sameProject = capability.projectId === payload.projectId;
  if (!sameProject) throw new Error("读取的项目与当前项目不一致");
  const operationAllowed = capability.availableActions.includes("create_contract_draft");
  if (!operationAllowed) throw new Error("当前账号不能在此项目新建合同");
  return createSimpleContractDraft(payload);
}

async function saveDraftWithCapability(versionId: string, payload: SimpleContractSave) {
  const latest = await fetchSimpleContractWorkbench(versionId);
  const operationAllowed = latest.readiness.canSaveDraft;
  const sameVersion = latest.version.id === versionId;
  if (!operationAllowed) throw new Error("当前合同不可编辑，请刷新后核对");
  if (!sameVersion) throw new Error("读取的合同与当前草稿不一致");
  return saveSimpleContractWorkbench(versionId, payload);
}

async function generateInitialBodyWithCapability(versionId: string, templateKey: ContractHtmlTemplateKey) {
  const capability = await getRichBody(versionId);
  const operationAllowed = capability.canEdit;
  const document = capability.document;
  if (!operationAllowed) throw new Error("当前合同正文不可编辑，请刷新后核对");
  if (document) throw new Error("当前合同正文已变化，请重新读取后核对");
  return generateRichBody(versionId, { templateKey, expectedRevision: 0 });
}

async function uploadFileWithCapability(versionId: string, purpose: SimpleContractFilePurpose, file: File) {
  const latest = await fetchSimpleContractWorkbench(versionId);
  const operationAllowed = latest.readiness.canSaveDraft;
  const sameVersion = latest.version.id === versionId;
  if (!operationAllowed) throw new Error("当前合同不可上传附件，请刷新后核对");
  if (!sameVersion) throw new Error("读取的合同与当前草稿不一致");
  return uploadSimpleContractFile(versionId, purpose, file);
}

async function deleteFileWithCapability(versionId: string, fileId: string) {
  const latest = await fetchSimpleContractWorkbench(versionId);
  const operationAllowed = latest.readiness.canSaveDraft;
  const sameVersion = latest.version.id === versionId;
  if (!operationAllowed) throw new Error("当前合同不可删除附件，请刷新后核对");
  if (!sameVersion) throw new Error("读取的合同与当前草稿不一致");
  return deleteSimpleContractFile(versionId, fileId);
}

async function importBillWithCapability(versionId: string, file: File) {
  const latest = await fetchSimpleContractWorkbench(versionId);
  const operationAllowed = latest.readiness.canSaveDraft;
  const sameVersion = latest.version.id === versionId;
  if (!operationAllowed) throw new Error("当前合同不可导入清单，请刷新后核对");
  if (!sameVersion) throw new Error("读取的合同与当前草稿不一致");
  return importSimpleBillXlsx(versionId, file);
}

async function exportBillWithCapability(versionId: string, input: Parameters<typeof exportSimpleBillXlsx>[1]) {
  const latest = await fetchSimpleContractWorkbench(versionId);
  const operationAllowed = latest.readiness.canSaveDraft;
  const sameVersion = latest.version.id === versionId;
  if (!operationAllowed) throw new Error("当前合同不可从工作台导出清单，请刷新后核对");
  if (!sameVersion) throw new Error("读取的合同与当前草稿不一致");
  return exportSimpleBillXlsx(versionId, input);
}

type RichSubmissionIntent = Extract<ContractDraftV2SubmissionIntent, { bodySource: "rich_html_pdf" }>;

async function submitWithCapability(
  versionId: string,
  contentSha256: string | undefined,
  idempotencyKey: (intent: RichSubmissionIntent) => string
) {
  const latest = await fetchSimpleContractWorkbench(versionId);
  const operationAllowed = latest.readiness.canSubmitApproval;
  const sameVersion = latest.version.id === versionId;
  if (!sameVersion) throw new Error("读取的合同与当前草稿不一致");
  if (!operationAllowed) throw new Error("当前合同不能发起审批，请刷新后核对办理条件");
  const fingerprint = latest.version.documentContentFingerprint;
  const currentBody = latest.richBody;
  if (!fingerprint) throw new Error("当前合同没有可核对的正文，请返回第 2 步");
  if (!currentBody) throw new Error("当前合同没有可核对的正文，请返回第 2 步");
  const sameBody = currentBody.contentSha256 === contentSha256;
  if (!sameBody) throw new Error("合同正文已变化，请返回第 2 步核对后再提交");
  const intent: RichSubmissionIntent = {
    bodySource: "rich_html_pdf",
    submissionProtocolVersion: 2,
    expectedRevision: latest.version.draftRevision,
    documentContentRevision: latest.version.documentContentRevision,
    documentContentFingerprint: fingerprint,
    counterpartySignedFileIds: latest.counterpartyScans.map(file => file.id)
  };
  return submitRichContractForApproval(versionId, { ...intent, idempotencyKey: idempotencyKey(intent) });
}

export const editableDraftStates = ["draft"];
export const contractTypeOptions: Array<{ label: string; value: SimpleContractTypeKey }> = [
  { label: "材料采购", value: "material_purchase" }, { label: "设备租赁", value: "equipment_rental" },
  { label: "劳务分包", value: "labor_subcontract" }, { label: "专业分包", value: "professional_subcontract" },
  { label: "其他合同", value: "other" }, { label: "直接付款合同", value: "general_direct_payment" },
  { label: "变更补充协议", value: "change_supplement" }
];

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

function resolveRichBodyTemplateKey(
  contractTypeKey: string | null | undefined
): ContractHtmlTemplateKey {
  switch (contractTypeKey) {
    case "material_purchase":
    case "equipment_rental":
    case "labor_subcontract":
    case "professional_subcontract":
    case "change_supplement":
      return contractTypeKey;
    default:
      return "generic";
  }
}

function normalizeFormContractTypeKey(
  typeKey: string | null | undefined,
  relationship?: SimpleContractForm["contractRelationship"]
): SimpleContractTypeKey {
  if (typeKey === "change_supplement") return "change_supplement";
  const mappedRelationship =
    relationship === "upward" ? "upward" : relationship === "affiliate" ? "outside" : "inside";
  return normalizeContractTypeKey(typeKey, { relationship: mappedRelationship }) ?? "other";
}

function normalizeInitialContractTypeKey(
  typeKey: string | null | undefined,
  change: boolean
): SimpleContractFormContractTypeKey {
  if (change) return "change_supplement";
  const clean = text(typeKey);
  if (!clean) return "";
  if (clean === "change_supplement") return "change_supplement";
  return normalizeContractTypeKey(clean, { relationship: "inside" }) ?? "";
}

function newForm(typeKey: string, change: boolean): SimpleContractForm {
  const contractTypeKey: SimpleContractFormContractTypeKey = normalizeInitialContractTypeKey(typeKey, change);
  return {
    contractName: "", contractNo: "", contractTypeKey,
    contractRelationship: "in_ledger",
    ...(contractTypeKey === "change_supplement" ? { changeDirection: "increase" as const, changeAmountDeltaYuan: null } : {}),
    partyA: { name: "" }, partyB: { name: "" }, amountYuan: null,
    taxRatePercent: "", invoiceType: "", pricingMode: "", signDate: "", startDate: "", endDate: "",
    deliveryLocation: "", qualityRequirement: "", settlementMethod: "", paymentTermsText: "", extraClausesText: ""
  };
}

export function roundYuanToCentsNumber(amountYuan: number): number {
  if (!Number.isFinite(amountYuan) || amountYuan < 0) return amountYuan;
  const units = parseYuanToTenThousandthsBigInt(amountYuan.toFixed(4));
  if (units === null || units < 0n) return amountYuan;
  const cents = (units + 50n) / 100n;
  return Number(cents) / 100;
}

export function isSupplementDecreaseExceeded(
  originalEffectiveAmountYuan: string | null | undefined,
  amountYuan: number | null | undefined
): boolean {
  if (
    !originalEffectiveAmountYuan ||
    amountYuan === null ||
    amountYuan === undefined ||
    !Number.isFinite(amountYuan) ||
    amountYuan < 0
  ) {
    return false;
  }
  const origUnits = parseYuanToTenThousandthsBigInt(originalEffectiveAmountYuan);
  const rawUnits = parseYuanToTenThousandthsBigInt(amountYuan.toFixed(4));
  if (origUnits === null || rawUnits === null) return false;
  const savedUnits = ((rawUnits + 50n) / 100n) * 100n;
  return origUnits - rawUnits < 0n || origUnits - savedUnits < 0n;
}

export function computeSignedDeltaYuan(form: SimpleContractForm): string | null {
  if (form.contractTypeKey !== "change_supplement") return null;
  const rawUnits =
    form.amountYuan != null && Number.isFinite(form.amountYuan) && form.amountYuan >= 0
      ? parseYuanToTenThousandthsBigInt(form.amountYuan.toFixed(4))
      : null;
  const roundedCents = rawUnits !== null ? (rawUnits + 50n) / 100n : null;
  const direction =
    form.changeDirection ?? (roundedCents !== null && roundedCents > 0n ? "increase" : "unchanged");
  if (direction === "unchanged") return "0.0000";
  if (roundedCents === null || roundedCents < 0n) return null;
  const whole = roundedCents / 100n;
  const frac = String(roundedCents % 100n).padStart(2, "0");
  return `${direction === "decrease" && roundedCents > 0n ? "-" : ""}${whole}.${frac}00`;
}

function normalizeYuan4(raw: string | number | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).trim().replaceAll(",", "");
  if (!cleaned) return null;
  const units = parseYuanToTenThousandthsBigInt(cleaned);
  if (units === null || units < 0n) return null;
  const whole = units / 10_000n;
  const frac = String(units % 10_000n).padStart(4, "0");
  return `${whole}.${frac}`;
}

function parseBaseInfoContractAmountYuan(
  baseInfo?: ReadonlyArray<{ label: string; value: string }>
): { isUnlimited: boolean; amountYuan: string | null } {
  const row = baseInfo?.find((item) => item.label === "合同金额");
  const raw = row?.value?.trim() ?? "";
  if (!raw) return { isUnlimited: false, amountYuan: null };
  if (raw.includes("无固定总价")) return { isUnlimited: true, amountYuan: null };
  if (raw.includes("待确定")) return { isUnlimited: false, amountYuan: null };
  const numeric = raw
    .replace(/^控制金额\s*/u, "")
    .replace(/^¥\s*/u, "")
    .replace(/元$/u, "")
    .replaceAll(",", "")
    .trim();
  return { isUnlimited: false, amountYuan: normalizeYuan4(numeric) };
}

export function resolveOriginalContractAmountSummary(
  detail: {
    baseInfo?: ReadonlyArray<{ label: string; value: string }>;
    amountCents?: string | number | null;
    amountYuan?: string | number | null;
    effectiveAmountYuan?: string | number | null;
    amountLimitType?: string | null;
  },
  parent: Pick<SimpleContractWorkbench, "form">,
  signedChanges?: {
    originalAmountYuan?: string | null;
    effectiveAmountYuan?: string | null;
  } | null
): { isUnlimited: boolean; currentEffectiveAmountYuan: string | null } {
  const baseInfoParsed = parseBaseInfoContractAmountYuan(detail.baseInfo);
  const isUnlimited =
    parent.form.amountNature === "uncapped" ||
    detail.amountLimitType === "unlimited" ||
    detail.amountLimitType === "uncapped" ||
    baseInfoParsed.isUnlimited;
  if (isUnlimited) {
    return { isUnlimited: true, currentEffectiveAmountYuan: null };
  }
  const fromSignedChanges = normalizeYuan4(signedChanges?.effectiveAmountYuan);
  if (fromSignedChanges !== null) {
    return { isUnlimited: false, currentEffectiveAmountYuan: fromSignedChanges };
  }
  const fromDetailDirect = normalizeYuan4(detail.effectiveAmountYuan ?? detail.amountYuan);
  if (fromDetailDirect !== null) {
    return { isUnlimited: false, currentEffectiveAmountYuan: fromDetailDirect };
  }
  if (baseInfoParsed.amountYuan !== null) {
    return { isUnlimited: false, currentEffectiveAmountYuan: baseInfoParsed.amountYuan };
  }
  if (detail.amountCents !== undefined && detail.amountCents !== null) {
    const centsText = String(detail.amountCents).trim();
    if (/^\d+$/u.test(centsText)) {
      const cents = BigInt(centsText);
      const yuan4 = `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}00`;
      return { isUnlimited: false, currentEffectiveAmountYuan: yuan4 };
    }
  }
  const fromSignedOriginal = normalizeYuan4(signedChanges?.originalAmountYuan);
  if (fromSignedOriginal !== null) {
    return { isUnlimited: false, currentEffectiveAmountYuan: fromSignedOriginal };
  }
  const fromParentForm = normalizeYuan4(parent.form.amountYuan);
  return { isUnlimited: false, currentEffectiveAmountYuan: fromParentForm };
}

export function useSimpleContractWorkbench() {
  const route = useRoute();
  const router = useRouter();
  const step = ref(1);
  const projectId = ref("");
  const form = ref(newForm("", false));
  const notionBill = ref(emptyNotionBill());
  const snapshot = shallowRef<SimpleContractWorkbench>();
  const fallbackContractDetail = shallowRef<{ id: string; versionId: string; title: string; stage: string; isEffective: boolean } | null>(null);
  const originalContractInfo = shallowRef<SimpleOriginalContractSummary | null>(null);
  const projects = ref<Array<{ label: string; value: string }>>([]);
  const partyAOptions = ref<Array<{ companyId: string; name: string; creditCode?: string | null }>>([]);
  const partyAOptionsProjectId = ref("");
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
  const hasContractType = computed(() => Boolean(form.value.contractTypeKey.trim()));
  const canSave = computed(() => editable.value && Boolean(projectId.value && form.value.contractName.trim() && hasContractType.value));
  const hasValidPartyA = computed(() => {
    const name = form.value.partyA.name.trim();
    if (!name) return false;
    if ((form.value.contractRelationship ?? "in_ledger") !== "in_ledger") return true;
    if (projectId.value && partyAOptionsProjectId.value === projectId.value) {
      return partyAOptions.value.some(option =>
        (!form.value.partyA.companyId || option.companyId === form.value.partyA.companyId) && option.name === name
      );
    }
    return snapshot.value?.readiness.companySelectionValid ?? Boolean(form.value.partyA.companyId);
  });
  const supplementDecreaseExceeded = computed(() => {
    if (form.value.contractTypeKey !== "change_supplement" || form.value.changeDirection !== "decrease") return false;
    const orig = originalContractInfo.value;
    if (!orig || orig.isUnlimited || orig.currentEffectiveAmountYuan === null) return false;
    return isSupplementDecreaseExceeded(orig.currentEffectiveAmountYuan, form.value.amountYuan);
  });
  const hasCoreAmount = computed(() => {
    const amount = form.value.amountYuan;
    const rawUnits =
      amount !== null && Number.isFinite(amount) && amount >= 0
        ? parseYuanToTenThousandthsBigInt(amount.toFixed(4))
        : null;
    const roundedCents = rawUnits !== null ? (rawUnits + 50n) / 100n : 0n;
    if (form.value.contractTypeKey === "change_supplement") {
      const direction = form.value.changeDirection ?? (roundedCents > 0n ? "increase" : "unchanged");
      if (direction === "unchanged") return true;
      return roundedCents > 0n && !supplementDecreaseExceeded.value;
    }
    if (form.value.amountNature === "uncapped") return true;
    return roundedCents > 0n;
  });
  const hasCore = computed(() => Boolean(projectId.value && hasContractType.value && form.value.contractName.trim() && hasValidPartyA.value &&
    form.value.partyB.name.trim() && hasCoreAmount.value));
  const hasSavedBody = computed(() => Boolean(richBody.value?.html.trim() && !wordDirty.value));
  const status = computed(() => snapshot.value?.version.status ?? "draft");
  const signature = computed(() => JSON.stringify([projectId.value, form.value, notionBill.value]));
  const savedSignature = ref("");
  const submitted = ref(false);
  const hasUnsavedChanges = computed(() => {
    if (submitted.value || !editable.value || loading.value) return false;
    if (wordDirty.value) return true;
    if (!savedSignature.value) return false;
    return signature.value !== savedSignature.value;
  });
  const staleDismissed = ref("");
  const bodyStale = computed(() => Boolean(richBody.value && (serverStale.value || signature.value !== savedSignature.value) &&
    staleDismissed.value !== signature.value));
  const details = computed(() => snapshot.value && ({
    path: `/合同管理/${encodeURIComponent(snapshot.value.contract.id)}`,
    query: { versionId: snapshot.value.version.id }
  }));
  let loadSequence = 0;
  let submission: { coordinates: string; key: string } | undefined;

  watch(notionBill, bill => {
    if (!editable.value) return;
    if (
      form.value.amountNature !== "uncapped" &&
      bill.rows.some(hasBillPrice) &&
      !(form.value.contractTypeKey === "change_supplement" && form.value.changeDirection === "unchanged")
    ) {
      form.value.amountYuan =
        form.value.contractTypeKey === "change_supplement"
          ? roundYuanToCentsNumber(bill.totalAmountInclTaxYuan)
          : bill.totalAmountInclTaxYuan;
    }
    const rates = notionBillTaxRates(bill);
    if (rates.length === 1) form.value.taxRatePercent = String(rates[0]);
  }, { flush: "sync" });

  watch(() => [form.value.contractTypeKey, form.value.changeDirection, form.value.amountYuan] as const, ([typeKey, direction]) => {
    if (!editable.value || typeKey !== "change_supplement") return;
    if (direction === "unchanged" && form.value.amountYuan !== 0) {
      form.value.amountYuan = 0;
    }
    form.value.changeAmountDeltaYuan = computeSignedDeltaYuan(form.value);
  }, { flush: "sync" });

  function applyFiles(value: Pick<SimpleContractWorkbench, "qualificationFiles" | "counterpartyScans">) {
    qualificationFiles.value = value.qualificationFiles;
    counterpartyScans.value = value.counterpartyScans;
  }

  function applySnapshot(value: SimpleContractWorkbench) {
    snapshot.value = value;
    originalContractInfo.value = value.originalContract ?? null;
    projectId.value = value.contract.projectId;
    form.value = {
      ...value.form,
      contractTypeKey: normalizeFormContractTypeKey(value.form.contractTypeKey, value.form.contractRelationship),
      partyA: { ...value.form.partyA },
      partyB: { ...value.form.partyB }
    };
    const bill = normalizeNotionBill(value.notionBill, value.form.taxRatePercent);
    savedSignature.value = JSON.stringify([projectId.value, form.value, bill]);
    notionBill.value = bill;
    richBody.value = value.richBody;
    serverStale.value = value.richBodyStale;
    savedAt.value = value.version.updatedAt;
    applyFiles(value);
  }

  async function loadProjects() {
    projectError.value = "";
    try {
      projects.value = (await listSimpleContractProjects()).map(project => ({ label: project.name, value: project.id }));
      if (atNewRoute.value && !projectId.value && projects.value.length === 1) {
        const wasClean = Boolean(savedSignature.value) && signature.value === savedSignature.value;
        projectId.value = projects.value[0].value;
        if (wasClean) {
          savedSignature.value = signature.value;
        }
      }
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
    submitted.value = false;
    savedSignature.value = "";
    step.value = 1;
    error.value = "";
    snapshot.value = undefined;
    fallbackContractDetail.value = null;
    originalContractInfo.value = null;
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
          try {
            value = await fetchSimpleContractWorkbench(expectedVersion);
          } catch (innerFailure) {
            if (innerFailure instanceof SimpleWorkbenchApiError && [400, 404].includes(innerFailure.status)) {
              if (sequence !== loadSequence) return;
              const contractKey = detail.contractId || detail.id || routeId;
              fallbackContractDetail.value = {
                id: contractKey,
                versionId: detail.contractVersionId,
                title: detail.title,
                stage: detail.contractLifecycleStage ?? "",
                isEffective:
                  detail.contractLifecycleStage === "protected_formal" ||
                  detail.v2Lifecycle?.state === "archived" ||
                  detail.richBodyLifecycle?.status === "effective"
              };
              error.value = "";
              return;
            }
            throw innerFailure;
          }
        }
        if (sequence !== loadSequence) return;
        if (value.version.id !== expectedVersion || (explicitVersion && !matchesContract(value, routeId))) {
          throw new Error("读取的合同与当前链接不一致，请从合同工作台重新打开");
        }
        previousStatus.value = value.version.status === "approval_rejected"
          ? "rejected"
          : value.lastApprovalOutcome ?? "";
        applySnapshot(value);
        if (editable.value) void loadProjects();
      } else {
        void loadProjects();
        if (original) {
          const detail = await fetchContractDetail(original);
          const [parent, signedChanges] = await Promise.all([
            fetchSimpleContractWorkbench(detail.contractVersionId),
            (async () => {
              try {
                return typeof fetchSignedContractChanges === "function"
                  ? await fetchSignedContractChanges(detail.contractVersionId)
                  : null;
              } catch {
                return null;
              }
            })()
          ]);
          if (sequence !== loadSequence) return;
          projectId.value ||= parent.contract.projectId;
          form.value.contractRelationship = parent.form.contractRelationship;
          form.value.partyA = { ...parent.form.partyA };
          form.value.partyB = { ...parent.form.partyB };
          const detailRecord = detail as unknown as {
            baseInfo?: ReadonlyArray<{ label: string; value: string }>;
            amountCents?: string | number | null;
            amountYuan?: string | number | null;
            effectiveAmountYuan?: string | number | null;
            amountLimitType?: string | null;
          };
          const { isUnlimited, currentEffectiveAmountYuan } = resolveOriginalContractAmountSummary(
            detailRecord,
            parent,
            signedChanges
          );
          originalContractInfo.value = {
            id: original,
            versionId: detail.contractVersionId,
            name: parent.form.contractName || parent.contract.name,
            code: parent.form.contractNo || parent.contract.code || parent.contract.temporaryCode || "",
            isUnlimited,
            currentEffectiveAmountYuan
          };
        }
        savedSignature.value = signature.value;
      }
    } catch (failure) {
      if (sequence === loadSequence) error.value = formatUnknownApiError(failure, "读取合同资料失败，请重试");
    } finally {
      if (sequence === loadSequence) loading.value = false;
    }
  }

  watch(() => [route.params.contractId, route.query.versionId, route.query.projectId, route.query.contractTypeKey,
    route.query.contractType, route.query.originalContractId], () => void load(), { immediate: true });

  let partyASequence = 0;

  async function syncPartyAForScope(forceResetDefault = false) {
    const project = projectId.value;
    const relationship = form.value.contractRelationship ?? "in_ledger";
    if (!project || loading.value) {
      partyAOptions.value = [];
      partyAOptionsProjectId.value = "";
      return;
    }
    const sequence = ++partyASequence;
    let party: { name: string; companyId: string } | undefined;
    try {
      const profile = await fetchProjectOperatingProfile(project);
      if (sequence !== partyASequence || projectId.value !== project) return;
      const activeParticipating = profile.participatingCompanies
        .filter(row => row.status === "active" || row.status === "scheduled_inactive")
        .sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom));
      partyAOptions.value = activeParticipating.map(row => ({
        companyId: row.companyEntityId,
        name: row.companyName,
        creditCode: row.companyCreditCode ?? null
      }));
      partyAOptionsProjectId.value = project;
      if (relationship === "affiliate") {
        const enterprise = profile.constructionEnterprise;
        if (enterprise) party = { name: enterprise.name, companyId: enterprise.businessPartyId };
      } else {
        const company = activeParticipating[0];
        if (company) party = { name: company.companyName, companyId: company.companyEntityId };
      }
    } catch {
      if (sequence !== partyASequence) return;
      partyAOptions.value = [];
      partyAOptionsProjectId.value = "";
    }
    if (!editable.value || projectId.value !== project || (form.value.contractRelationship ?? "in_ledger") !== relationship) return;
    if (originalContractId.value && !forceResetDefault) return;
    if (party && (forceResetDefault || !form.value.partyA.name.trim())) {
      const wasClean = !forceResetDefault && Boolean(savedSignature.value) && signature.value === savedSignature.value;
      form.value.partyA = { ...form.value.partyA, ...party };
      if (wasClean) {
        savedSignature.value = signature.value;
      }
    }
  }

  watch([projectId, () => form.value.contractRelationship, loading], () => void syncPartyAForScope(false), { immediate: true });

  function changeCreationScope(project: string, relationship = form.value.contractRelationship) {
    const nextRelationship = relationship ?? "in_ledger";
    const changed = project !== projectId.value || nextRelationship !== (form.value.contractRelationship ?? "in_ledger");
    if (changed) {
      form.value.partyA = { name: "", companyId: null };
    }
    projectId.value = project;
    form.value.contractRelationship = nextRelationship;
    if (changed) void syncPartyAForScope(true);
  }

  async function run(kind: NonNullable<typeof operation.value>, action: () => Promise<void>) {
    if (operation.value || loading.value) return false;
    operation.value = kind;
    error.value = "";
    try {
      await action();
      return true;
    } catch (failure) {
      error.value = failure instanceof SimpleWorkbenchApiError && failure.message
        ? failure.message
        : formatUnknownApiError(failure, "操作失败，请重试");
      return false;
    } finally {
      operation.value = undefined;
    }
  }

  async function persist() {
    const resolvedContractTypeKey = form.value.contractTypeKey.trim() as SimpleContractTypeKey | "";
    if (!resolvedContractTypeKey) {
      throw new Error("请先选择合同类型；若已选「其他合同」，请明确下方结算与付款方式");
    }
    if (!canSave.value) throw new Error("请先选择所属项目、合同类型并填写合同名称");
    if (id.value && signature.value === savedSignature.value && status.value === "draft") return;
    const current = form.value;
    const payload: SimpleContractSave = {
      projectId: projectId.value,
      form: { ...current, contractTypeKey: resolvedContractTypeKey },
      notionBill: notionBill.value
    };
    const version = id.value;
    const original = originalContractId.value;
    if (!version && !Object.values(current.partyA).some(Boolean)) delete payload.form.partyA;
    if (!version && original && !Object.values(current.partyB).some(Boolean)) delete payload.form.partyB;
    const next = version ? await saveDraftWithCapability(version, payload)
      : await createDraftWithCapability({ ...payload, projectId: projectId.value, ...(original ? { originalContractId: original } : {}) });
    const dismissed = staleDismissed.value === signature.value;
    applySnapshot(next);
    if (dismissed) staleDismissed.value = signature.value;
    if (!version) {
      await router.replace(
        `/合同工作台/${encodeURIComponent(next.contract.id)}?versionId=${encodeURIComponent(next.version.id)}`
      );
    }
  }

  async function uploadPending() {
    for (const entry of pendingFiles.value) {
      try {
        applyFiles(await uploadFileWithCapability(id.value, entry.purpose, entry.file));
        pendingFiles.value = pendingFiles.value.filter(file => file.id !== entry.id);
      } catch (failure) {
        const reason = failure instanceof SimpleWorkbenchApiError && failure.message
          ? failure.message
          : formatUnknownApiError(failure, "上传合同附件失败");
        throw new SimpleWorkbenchApiError(`${entry.file.name}：${reason}`, failure instanceof SimpleWorkbenchApiError ? failure.status : 0);
      }
    }
  }

  function saveDraft() {
    return run("save", async () => {
      await persist();
      await uploadPending();
      toastSuccess("合同草稿已保存");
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
        const result = await generateInitialBodyWithCapability(
          id.value,
          resolveRichBodyTemplateKey(form.value.contractTypeKey)
        );
        bodySaved(result.document, result.formChangedSinceGenerate);
      });
    }
    step.value = 2;
  }

  function keepBody() {
    staleDismissed.value = signature.value;
  }

  function queueFiles(purpose: SimpleContractFilePurpose, files: File[]) {
    if (!editable.value || operation.value) return;
    const pattern = purpose === "qualification"
      ? /\.(pdf|jpe?g|png|webp|xlsx?)$/iu
      : /\.(pdf|jpe?g|png|webp)$/iu;
    const allowed = files.filter(file => pattern.test(file.name));
    pendingFiles.value = [...pendingFiles.value, ...allowed.map(file => ({ id: crypto.randomUUID(), purpose, file }))];
    if (allowed.length && id.value) void run("file", uploadPending);
    if (allowed.length !== files.length) {
      toastError(
        purpose === "qualification"
          ? "请选择 PDF、Excel（.xls / .xlsx）、JPG、PNG 或 WebP 附件"
          : "请选择 PDF、JPG、PNG 或 WebP 附件"
      );
    }
  }

  function removeFile(fileId: string) {
    if (pendingFiles.value.some(entry => entry.id === fileId)) {
      pendingFiles.value = pendingFiles.value.filter(entry => entry.id !== fileId);
      return;
    }
    void run("file", async () => { applyFiles(await deleteFileWithCapability(id.value, fileId)); });
  }

  function importBill(file: File) {
    return run("bill", async () => {
      if (!id.value && /\.xlsx$/iu.test(file.name)) {
        if (!canSave.value) throw new Error("请先选择项目、合同类型并填写合同名称以导入 XLSX，或直接导入 CSV");
        await persist();
      }
      if (id.value) notionBill.value = (await importBillWithCapability(id.value, file)).notionBill;
      else {
        if (file.size > 10 * 1024 * 1024 || !/\.csv$/iu.test(file.name)) throw new Error("请选择不超过十兆的 CSV 合同清单");
        notionBill.value = importBillCsv(await file.text());
      }
    });
  }

  function exportBill() {
    return run("bill", async () => {
      if (id.value) {
        const file = await exportBillWithCapability(id.value, { notionBill: notionBill.value, contractName: form.value.contractName });
        saveBlob(file.blob, file.fileName);
      } else saveBlob(exportBillCsv(notionBill.value), "合同清单.csv");
    });
  }

  async function submit() {
    if (!hasCore.value || !hasSavedBody.value) return;
    await run("submit", async () => {
      await persist();
      await uploadPending();
      const versionId = id.value;
      await submitWithCapability(versionId, richBody.value?.contentSha256, intent => {
        const coordinates = JSON.stringify([versionId, intent]);
        if (submission?.coordinates !== coordinates) submission = { coordinates, key: crypto.randomUUID() };
        return submission.key;
      });
      toastSuccess(`合同审批已发起，${APPROVAL_SUBMIT_SMS_DIGEST_HINT}`);
      submitted.value = true;
      if (details.value) await router.push(details.value);
    });
  }

  return {
    step, id, projectId, form, notionBill, projects, partyAOptions, snapshot, fallbackContractDetail, originalContractInfo, richBody, wordDirty, savedAt, previousStatus, loading,
    error, projectError, operation, qualificationFiles, counterpartyScans, pendingFiles, editable, canSave, hasCore, hasSavedBody,
    status, bodyStale, details, hasUnsavedChanges, load, loadProjects, changeCreationScope, saveDraft, advanceToBody, bodySaved, keepBody,
    queueFiles, removeFile, importBill, exportBill, submit
  };
}
