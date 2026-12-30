import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { Prisma, type Contract, type ContractTakeover, type ContractVersion } from "@prisma/client";
import { canReadDraftRecord } from "../common/draft-visibility";
import { randomUUID } from "node:crypto";
import { open, rm } from "node:fs/promises";
import {
  DEFAULT_CJK_FONT_STACK,
  OFFLINE_PDF_CSP_META,
  escapeHtml,
  getOptionalInlineFontFaceCss,
  renderOfflineHtmlToPdf
} from "../pdf/html-to-pdf";
import {
  HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS,
  canPerform,
  chinaDateOnly,
  hasBillPrice,
  isDirectPaymentContract,
  isSettlementRequiredContract,
  notionBillTaxRates,
  type NotionBillRow,
  type RoleKey
} from "@jiangkong/shared-domain";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { approvalDateTime } from "../approval/approval-date";
import {
  resolveRoleHolderNamesBatch,
  type MyApprovalTurnState,
  type PendingHandlerFields,
  type RoleHolderLookupRequest
} from "../approval/pending-handler-display";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { IndependentRejectionNotificationService } from "../approval/independent-rejection-notification.service";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { ensureDownstreamBusinessPartyInTransaction } from "../business-party/business-party-auto-ingest";
import { isActiveSuperAdmin } from "../auth/super-admin-check";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { ContractTaxFactsService } from "../contract-tax-facts/contract-tax-facts.service";
import { assertFormalContractCodeNotTombstoned } from "../contract-workbench/contract-formal-code-tombstone";
import { summarizeContractInvoiceReceiptsByContractIds } from "../contract-invoice-receipt/contract-invoice-receipt.summary";
import { normalizePaymentAgreementText } from "../contract/contract-payment-agreement";
import { parseMoneyCentsInput, yuanTextToCents } from "../money/decimal-money";
import { settlementStatusForNetPaid } from "../payment/payment-financial-facts";
import { isWithinPostgresBigIntRange } from "../money/money-storage-range";
import { recordValue } from "../contract-html-document/contract-html-document.types";
import {
  NOTION_BILL_KEY,
  SIMPLE_FORM_KEY,
  type NotionBillDocument,
  type SimpleContractForm
} from "../contract-html-document/contract-simple-workbench.types";
import { PrismaService } from "../database/prisma.service";
import { isContractCounterpartyScan } from "../file/contract-rich-body-file";
import { FileService } from "../file/file.service";
import { normalizeUploadedOriginalName, type DiskOrMemoryUploadedFile } from "../file/uploaded-file";
import { DownloadAnomalyMonitorService } from "../security/download-anomaly-monitor.service";
import {
  OperatingSourceReplayService,
  missingOperatingSourceReplayService,
  type OperatingSourceAppendPort
} from "../operating-ledger/operating-source-replay.service";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import { autoActivateProjectOperatingLedgerIfReadyInTransaction } from "../project/project-operating-activation";
import {
  CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
  SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
  simpleTakeoverOpeningPaidSourceBusinessId
} from "./contract-takeover-operating-source.adapter";
import {
  SIMPLE_TAKEOVER_KEY,
  SIMPLE_TAKEOVER_SIGNED_SCAN_LIMIT,
  normalizeNonNegativeYuan,
  normalizeNotionBill,
  normalizeSimpleForm,
  normalizeSimpleTakeoverMetadata,
  simpleText,
  toPersistedTakeoverContractTypeKey,
  toSimpleFormContractTypeKey,
  type SimpleTakeoverFileRef,
  type SimpleTakeoverMetadata,
  type SimpleTakeoverStatus
} from "./contract-simple-takeover.types";

type Tx = Prisma.TransactionClient;
type TakeoverScope = { takeover: ContractTakeover; contract: Contract; version: ContractVersion };

const SETTLEMENT_CONTRACT_TYPE_KEYS = new Set([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_settlement"
]);

const EDITABLE_TAKEOVER_STATUSES = new Set(["draft", "returned", "needs_supplement"]);

function isPristineSimpleTakeoverDraft(takeover: Pick<
  ContractTakeover,
  "takeoverStatus" | "submittedAt" | "cashierFilledAt" | "historicalBalanceConfirmedAt" | "reviewComment" | "activatedAt" | "confirmedAt"
>) {
  return (
    takeover.takeoverStatus === "draft" &&
    !takeover.submittedAt &&
    !takeover.cashierFilledAt &&
    !takeover.historicalBalanceConfirmedAt &&
    !takeover.reviewComment &&
    !takeover.activatedAt &&
    !takeover.confirmedAt
  );
}

function toSimpleTakeoverStatus(dbStatus: string): SimpleTakeoverStatus {
  if (dbStatus === "needs_supplement") return "returned";
  if (dbStatus === "pending_finance") return "pending_cashier";
  if (
    dbStatus === "pending_cashier" ||
    dbStatus === "pending_finance_review" ||
    dbStatus === "pending_review" ||
    dbStatus === "confirmed" ||
    dbStatus === "returned" ||
    dbStatus === "voided" ||
    dbStatus === "abandoned"
  ) {
    return dbStatus;
  }
  return "draft";
}

function toDbTakeoverStatusWhere(status: string): Prisma.ContractTakeoverWhereInput {
  if (status === "returned") return { takeoverStatus: "needs_supplement" };
  if (status === "pending_cashier") return { takeoverStatus: { in: ["pending_cashier", "pending_finance"] } };
  return { takeoverStatus: status };
}

type SimpleTakeoverWithdrawStage = "applicant" | "cashier" | "finance_director";

function resolveSimpleTakeoverWithdrawStage(
  takeover: Pick<
    ContractTakeover,
    | "takeoverStatus"
    | "createdByUserId"
    | "submittedByUserId"
    | "cashierFilledByUserId"
    | "cashierFilledAt"
    | "historicalBalanceConfirmedByUserId"
    | "historicalBalanceConfirmedAt"
    | "confirmedAt"
    | "activatedAt"
  >,
  actor: string,
  isSuperAdmin: boolean
): SimpleTakeoverWithdrawStage | null {
  if (isSuperAdmin || takeover.confirmedAt || takeover.activatedAt) {
    return null;
  }
  if (
    (takeover.takeoverStatus === "pending_cashier" ||
      (takeover.takeoverStatus === "pending_finance" && !takeover.historicalBalanceConfirmedAt)) &&
    !takeover.cashierFilledAt
  ) {
    const applicantId = takeover.submittedByUserId ?? takeover.createdByUserId;
    return applicantId === actor ? "applicant" : null;
  }
  if (
    takeover.takeoverStatus === "pending_finance_review" &&
    !takeover.historicalBalanceConfirmedAt
  ) {
    return takeover.cashierFilledByUserId === actor ? "cashier" : null;
  }
  if (takeover.takeoverStatus === "pending_review") {
    return takeover.historicalBalanceConfirmedByUserId === actor ? "finance_director" : null;
  }
  return null;
}

function isTakeoverChainParticipant(
  takeover: Pick<
    ContractTakeover,
    "createdByUserId" | "submittedByUserId" | "cashierFilledByUserId" | "historicalBalanceConfirmedByUserId" | "confirmedByUserId"
  >,
  actor: string
): boolean {
  return (
    takeover.createdByUserId === actor ||
    takeover.submittedByUserId === actor ||
    takeover.cashierFilledByUserId === actor ||
    takeover.historicalBalanceConfirmedByUserId === actor ||
    takeover.confirmedByUserId === actor
  );
}

function codeCollision(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }
  const target = error.meta?.target;
  if (target === "Contract_code_key" || target === "Contract_temporaryCode_key") {
    return true;
  }
  if (Array.isArray(target)) {
    return target.includes("code") || target.includes("temporaryCode");
  }
  return false;
}

function duplicateNumber() {
  return new BadRequestException("该合同编号已被使用，请更换后重试");
}

function readNumericCell(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const clean = value.normalize("NFKC").replace(/,/gu, "").trim();
    if (!clean) return undefined;
    const parsed = Number(clean);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function parseStrictTaxRate(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  const cleaned = typeof value === "string"
    ? value.normalize("NFKC").replace(/,/gu, "").trim().replace(/%$/u, "").trim()
    : value;
  if (cleaned === "") return undefined;
  const parsed = typeof cleaned === "number" ? cleaned : Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    throw new BadRequestException(`${label}必须在 0% 到 100% 之间`);
  }
  return Math.round(parsed * 10000) / 10000;
}

function assertSupportedTakeoverScope(
  rawForm: Record<string, unknown>,
  form: SimpleContractForm,
  persistedTypeKey?: string
) {
  const rawType = simpleText(rawForm.contractTypeKey);
  if (
    rawType === "change_supplement" ||
    form.contractTypeKey === "change_supplement" ||
    persistedTypeKey === "change_supplement"
  ) {
    throw new BadRequestException("历史合同接管暂不支持直接录入变更补充协议，请先接管原合同后再发起合同变更");
  }
  const relationship = form.contractRelationship ?? rawForm.contractRelationship;
  if (
    relationship === "upward" &&
    (isDirectPaymentContract(rawType) ||
      isDirectPaymentContract(form.contractTypeKey) ||
      isDirectPaymentContract(persistedTypeKey))
  ) {
    throw new BadRequestException("对上历史合同不支持直接付款合同类型，请选择材料采购、设备租赁、劳务分包、专业分包或其他合同");
  }
}

function assertValidTaxRatesAndBillNumbers(
  rawForm: Record<string, unknown>,
  rawBill: unknown,
  form: SimpleContractForm,
  normalizedBill: NotionBillDocument
) {
  if (Object.hasOwn(rawForm, "taxRatePercent")) {
    parseStrictTaxRate(rawForm.taxRatePercent, "合同税率");
  }
  parseStrictTaxRate(form.taxRatePercent, "合同税率");

  const billObj = recordValue(rawBill);
  if (Array.isArray(billObj.rows)) {
    const rawCols = Array.isArray(billObj.columns) ? billObj.columns.map(recordValue) : [];
    const colIdsFor = (systemKey: string) => {
      const ids = new Set<string>([systemKey]);
      for (const col of rawCols) {
        if (col.systemKey === systemKey && typeof col.id === "string" && col.id) {
          ids.add(col.id);
        }
      }
      return Array.from(ids);
    };
    const taxRateIds = colIdsFor("taxRate");
    const nonNegativeKeys: Array<[string, string]> = [
      ["quantity", "清单行数量"],
      ["unitPriceInclTax", "清单行含税单价"],
      ["unitPriceExclTax", "清单行不含税单价"],
      ["amountInclTax", "清单行含税合价"],
      ["amountExclTax", "清单行不含税合价"]
    ];
    for (const rawRow of billObj.rows) {
      const cells = recordValue(recordValue(rawRow).cells);
      for (const colId of taxRateIds) {
        if (Object.hasOwn(cells, colId)) {
          parseStrictTaxRate(cells[colId], "清单行税率");
        }
      }
      for (const [sysKey, label] of nonNegativeKeys) {
        for (const colId of colIdsFor(sysKey)) {
          if (!Object.hasOwn(cells, colId)) continue;
          const val = readNumericCell(cells[colId]);
          if (val !== undefined && val < 0) {
            throw new BadRequestException(`${label}不能为负数`);
          }
        }
      }
    }
  }

  const normalizedTaxColId = normalizedBill.columns.find(c => c.systemKey === "taxRate")?.id ?? "taxRate";
  for (const row of normalizedBill.rows) {
    if (Object.hasOwn(row.cells, normalizedTaxColId)) {
      parseStrictTaxRate(row.cells[normalizedTaxColId], "清单行税率");
    }
  }
}

function parseOptionalNonNegativeInvoicedCents(
  rawYuan: unknown,
  rawCents?: unknown
): bigint | undefined {
  if (rawCents !== undefined && rawCents !== null && String(rawCents).trim() !== "") {
    return parseMoneyCentsInput(
      String(rawCents).trim(),
      "期初已收票金额",
      "期初已收票金额（分）必须为非负整数"
    );
  }
  if (rawYuan === undefined || rawYuan === null) {
    return undefined;
  }
  const text =
    typeof rawYuan === "number"
      ? (Number.isFinite(rawYuan) ? new Prisma.Decimal(rawYuan).toFixed() : "NaN")
      : String(rawYuan).replaceAll(",", "").trim();
  if (!text) return undefined;
  let cents: bigint;
  try {
    cents = yuanTextToCents(text, "期初已收票金额");
  } catch {
    throw new BadRequestException("期初已收票金额必须为大于或等于 0 的数字，最多保留两位小数");
  }
  if (cents < 0n || !isWithinPostgresBigIntRange(cents)) {
    throw new BadRequestException("期初已收票金额必须大于或等于 0 且不超过系统可保存范围");
  }
  return cents;
}

export function yuanToExactCentsBigInt(value: number | string | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  const raw =
    typeof value === "number"
      ? (Number.isFinite(value) ? new Prisma.Decimal(value).toFixed(4) : "0")
      : value.trim();
  if (!raw) return 0n;
  const normalized = new Prisma.Decimal(raw)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
    .toFixed(2);
  const negative = normalized.startsWith("-");
  const [whole, frac = "00"] = (negative ? normalized.slice(1) : normalized).split(".");
  const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, "0").slice(0, 2));
  return negative ? -cents : cents;
}

function assertOpeningAmountsValid(
  persistedTypeKey: string,
  amountYuan: number | null,
  historicalSettledYuan: number,
  historicalPaidYuan: number,
  isUpward = false
) {
  const isSettlementContract = SETTLEMENT_CONTRACT_TYPE_KEYS.has(persistedTypeKey);
  const settledCents = yuanToExactCentsBigInt(historicalSettledYuan);
  const paidCents = yuanToExactCentsBigInt(historicalPaidYuan);
  if (!isSettlementContract && settledCents > 0n) {
    throw new BadRequestException("直接付款合同不支持填写接管前历史已结算金额，请保持为 0");
  }
  const contractAmountCents = amountYuan !== null ? yuanToExactCentsBigInt(amountYuan) : 0n;
  if (contractAmountCents > 0n) {
    if (settledCents > contractAmountCents) {
      throw new BadRequestException("接管前历史已结算金额不能超过合同总金额");
    }
    if (paidCents > contractAmountCents) {
      throw new BadRequestException(
        isUpward
          ? "接管前历史已收金额不能超过合同总金额"
          : "接管前历史已付金额不能超过合同总金额"
      );
    }
  }
}

function billHasCalculatedAmount(bill: NotionBillDocument) {
  const amountColId = bill.columns.find(c => c.systemKey === "amountInclTax")?.id ?? "amountInclTax";
  return bill.rows.some(row => {
    const val = row.cells[amountColId];
    return typeof val === "number" && Number.isFinite(val);
  });
}

function totalHistoricalPaidYuanFromTakeover(takeover: Pick<ContractTakeover, "historicalPaidCents" | "historicalAdvancePaidCents">) {
  return Number(takeover.historicalPaidCents + (takeover.historicalAdvancePaidCents ?? 0n)) / 100;
}

async function buildOpeningSettlementEvidencePdf(params: {
  takeoverId: string;
  contractCode: string;
  settledYuan: number;
  paidYuan: number;
  approvedAt: Date;
  isUpward?: boolean;
}): Promise<Buffer> {
  const fontFaceCss = await getOptionalInlineFontFaceCss();
  const title = params.isUpward
    ? "历史合同接管 · 对上期初结算确认依据"
    : "历史合同接管 · 期初结算确认依据";
  const paidLabel = params.isUpward
    ? "接管前历史已收金额（施工企业已付我方）"
    : "接管前历史已付金额";
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  ${OFFLINE_PDF_CSP_META}
  <title>${escapeHtml(title)}</title>
  <style>
    ${fontFaceCss}
    @page {
      size: 595pt 420pt;
      margin: 48pt 40pt 40pt 40pt;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #000000;
      font-family: ${DEFAULT_CJK_FONT_STACK};
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    h1 {
      margin: 0 0 12pt 0;
      font-size: 15pt;
      font-weight: 400;
      line-height: 1.35;
      color: #000000;
    }
    p {
      margin: 0 0 7pt 0;
      font-size: 11pt;
      line-height: 1.45;
      color: #000000;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    p:last-child {
      margin-bottom: 0;
    }
  </style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <p>接管单号：${escapeHtml(params.takeoverId)}</p>
  <p>合同编号：${escapeHtml(params.contractCode)}</p>
  <p>接管前历史已结算金额：${escapeHtml(params.settledYuan.toFixed(2))} 元</p>
  <p>${escapeHtml(paidLabel)}：${escapeHtml(params.paidYuan.toFixed(2))} 元</p>
  <p>确认时间：${escapeHtml(approvalDateTime(params.approvedAt))}（北京时间）</p>
</body>
</html>`;
  return renderOfflineHtmlToPdf(html, {
    pageSize: { width: 595, height: 420 },
    unavailableMessage: "历史期初结算确认依据 PDF 渲染服务暂未就绪，请联系管理员",
    timeoutMessage: "历史期初结算确认依据 PDF 生成超时，请稍后重试",
    failureMessage: "历史期初结算确认依据 PDF 生成失败，请稍后重试"
  });
}

function parseInput(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new BadRequestException("请输入历史合同接管资料");
  }
  const body = recordValue(input);
  if (body.form !== undefined && (!body.form || typeof body.form !== "object" || Array.isArray(body.form))) {
    throw new BadRequestException("合同表单格式不正确");
  }
  return { body, rawForm: { ...body, ...recordValue(body.form) } };
}

function syncBillTerms(form: SimpleContractForm, bill: NotionBillDocument) {
  if (form.amountNature === "uncapped") {
    form.amountYuan = null;
  } else if (billHasCalculatedAmount(bill)) {
    const amount = bill.totalAmountInclTaxYuan;
    form.amountYuan = amount >= 0 && Number.isSafeInteger(Math.round(amount * 100)) ? amount : null;
  }
  const rates = notionBillTaxRates(bill);
  if (rates.length === 1) form.taxRatePercent = String(rates[0]);
}

function mapInvoiceType(invoice: string): "vat_special" | "vat_general" | "none" | null {
  const mapped: Record<string, "vat_special" | "vat_general" | "none"> = {
    "增值税专用发票": "vat_special",
    "增值税普通发票": "vat_general",
    "无票": "none",
    vat_special: "vat_special",
    vat_general: "vat_general",
    none: "none"
  };
  return mapped[invoice] ?? null;
}

function parseSignedDate(dateStr: string): Date {
  const clean = simpleText(dateStr);
  if (!clean) return new Date();
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(clean)) {
    throw new BadRequestException("历史合同签订日期格式不正确，请按 YYYY-MM-DD 填写有效日期");
  }
  const parsed = new Date(`${clean}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== clean) {
    throw new BadRequestException("历史合同签订日期格式不正确，请按 YYYY-MM-DD 填写有效日期");
  }
  if (clean < "1900-01-01") {
    throw new BadRequestException("历史合同签订日期不能早于 1900-01-01");
  }
  if (clean > chinaDateOnly(new Date())) {
    throw new BadRequestException("历史合同签订日期不能晚于当前日期");
  }
  return parsed;
}

function parseApplicantOpeningAmounts(body: Record<string, unknown>, fallback?: SimpleTakeoverMetadata) {
  try {
    const historicalSettledYuan = body.historicalSettledYuan === undefined
      ? (fallback?.historicalSettledYuan ?? 0)
      : normalizeNonNegativeYuan(body.historicalSettledYuan, "接管前历史已结算金额");
    if (body.historicalPaidYuan !== undefined && body.historicalPaidYuan !== null && body.historicalPaidYuan !== "") {
      const requestedPaid = normalizeNonNegativeYuan(body.historicalPaidYuan, "接管前历史已付/已收金额");
      if (requestedPaid > 0) {
        throw new BadRequestException("合同经办人不可填写期初已付/已收金额，提交后将由出纳专岗填写");
      }
    }
    return { historicalSettledYuan, historicalPaidYuan: 0 };
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException(error instanceof Error ? error.message : "历史期初金额格式不正确");
  }
}

function extractConfirmationPassword(body: Record<string, unknown>): string | undefined {
  if (typeof body.confirmationPassword === "string" && body.confirmationPassword.trim()) {
    return body.confirmationPassword;
  }
  if (typeof body.password === "string" && body.password.trim()) {
    return body.password;
  }
  return typeof body.confirmationPassword === "string"
    ? body.confirmationPassword
    : typeof body.password === "string"
      ? body.password
      : undefined;
}

@Injectable()
export class ContractSimpleTakeoverService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService,
    private readonly files: FileService,
    private readonly audit: AuditService,
    private readonly freeze: OperationalWriteFreezeService,
    @Optional() _sms?: ApprovalSmsService,
    @Optional()
    @Inject(OperatingSourceReplayService)
    private readonly operatingSources: OperatingSourceAppendPort = missingOperatingSourceReplayService(),
    @Optional() private readonly independentNotices?: IndependentRejectionNotificationService,
    @Optional() private readonly auth?: AuthService,
    @Optional() private readonly downloadAnomalyMonitor?: DownloadAnomalyMonitorService,
    @Optional() private readonly taxFacts?: ContractTaxFactsService
  ) {}

  async list(actor: string, filters: { projectId?: string; status?: string } = {}) {
    const visibleProjectIds = await this.visibility.visibleProjectIds(actor);
    const requestedProjectId = simpleText(filters.projectId);
    const projectIds = requestedProjectId
      ? (visibleProjectIds.includes(requestedProjectId) ? [requestedProjectId] : [])
      : visibleProjectIds;
    if (!projectIds.length) return [];

    const statusFilter = simpleText(filters.status);
    const statusWhere: Prisma.ContractTakeoverWhereInput = !statusFilter
      ? { takeoverStatus: { notIn: ["abandoned", "voided"] } }
      : statusFilter === "ended" || statusFilter === "abandoned"
        ? { takeoverStatus: { in: ["abandoned", "voided"] } }
        : toDbTakeoverStatusWhere(statusFilter);
    const takeovers = await this.prisma.contractTakeover.findMany({
      where: {
        projectId: { in: projectIds },
        ...statusWhere
      },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }]
    });
    if (!takeovers.length) return [];

    const isSuperAdmin = await isActiveSuperAdmin(this.prisma, actor);

    const userIdsToLoad = Array.from(
      new Set(
        takeovers.flatMap(item => [
          item.createdByUserId,
          ...(item.cashierFilledByUserId ? [item.cashierFilledByUserId] : []),
          ...(item.historicalBalanceConfirmedByUserId ? [item.historicalBalanceConfirmedByUserId] : [])
        ])
      )
    );
    const takeoverRoleRequests = takeovers.flatMap<RoleHolderLookupRequest>((item) => {
      if (item.takeoverStatus === "pending_cashier" || item.takeoverStatus === "pending_finance") {
        return [{ key: item.id, roleKeys: ["finance_staff"], projectId: item.projectId, scope: "global" }];
      }
      if (item.takeoverStatus === "pending_finance_review") {
        return [{ key: item.id, roleKeys: ["finance_director"], projectId: item.projectId, scope: "global" }];
      }
      if (item.takeoverStatus === "pending_review") {
        return [{ key: item.id, roleKeys: ["contract_director"], projectId: item.projectId, scope: "any" }];
      }
      return [];
    });
    const [projects, contracts, versions, users, pendingCorrections, takeoverRoleHolders] = await Promise.all([
      this.prisma.project.findMany({
        where: { id: { in: Array.from(new Set(takeovers.map(item => item.projectId))) } },
        select: { id: true, name: true }
      }),
      this.prisma.contract.findMany({
        where: { id: { in: Array.from(new Set(takeovers.map(item => item.contractId))) } }
      }),
      this.prisma.contractVersion.findMany({
        where: { id: { in: takeovers.map(item => item.contractVersionId) } }
      }),
      this.prisma.user.findMany({
        where: { id: { in: userIdsToLoad } },
        select: { id: true, name: true }
      }),
      typeof this.prisma.contractTakeoverCorrection?.findMany === "function"
        ? this.prisma.contractTakeoverCorrection.findMany({
            where: {
              takeoverId: { in: takeovers.map(item => item.id) },
              schemaVersion: 1,
              correctionType: SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
              status: "submitted"
            },
            select: { takeoverId: true }
          })
        : Promise.resolve([]),
      takeoverRoleRequests.length
        ? resolveRoleHolderNamesBatch(this.prisma, takeoverRoleRequests)
        : Promise.resolve(new Map<string, string[]>())
    ]);

    const projectNameById = new Map(projects.map(item => [item.id, item.name]));
    const contractById = new Map(contracts.map(item => [item.id, item]));
    const versionById = new Map(versions.map(item => [item.id, item]));
    const userNameById = new Map(users.map(item => [item.id, item.name]));
    const pendingCorrectionCountByTakeover = new Map<string, number>();
    for (const row of pendingCorrections) {
      pendingCorrectionCountByTakeover.set(
        row.takeoverId,
        (pendingCorrectionCountByTakeover.get(row.takeoverId) ?? 0) + 1
      );
    }
    const rolesByProject = new Map<string, string[]>();

    const results = [];
    for (const takeover of takeovers) {
      const contract = contractById.get(takeover.contractId);
      const version = versionById.get(takeover.contractVersionId);
      if (!contract || !version) continue;
      const draft = recordValue(version.draftData);
      const meta = recordValue(draft[SIMPLE_TAKEOVER_KEY]);
      if (meta.entry !== "simple_takeover") continue;

      if (
        !canReadDraftRecord({
          status: takeover.takeoverStatus,
          actorUserId: actor,
          ownerUserIds: [takeover.createdByUserId]
        })
      ) {
        continue;
      }

      let roles = rolesByProject.get(takeover.projectId);
      if (!roles) {
        roles = await this.visibility.effectiveRoleKeys(actor, takeover.projectId);
        rolesByProject.set(takeover.projectId, roles);
      }
      if (
        !isSuperAdmin &&
        !isTakeoverChainParticipant(takeover, actor) &&
        !roles.some(role => (HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS as readonly string[]).includes(role))
      ) {
        continue;
      }

      const normalizedMeta = normalizeSimpleTakeoverMetadata(meta);
      const form = this.readForm(contract, version, draft);

      const canEdit = !isSuperAdmin &&
        EDITABLE_TAKEOVER_STATUSES.has(takeover.takeoverStatus) &&
        takeover.createdByUserId === actor &&
        canPerform("contract.create", roles as never);
      const canCashierFill = !isSuperAdmin &&
        (takeover.takeoverStatus === "pending_cashier" || takeover.takeoverStatus === "pending_finance") &&
        canPerform("contract.takeover.cashier.submit", roles as never);
      const canFinanceReview = !isSuperAdmin &&
        takeover.takeoverStatus === "pending_finance_review" &&
        Boolean(takeover.cashierFilledAt) &&
        canPerform("contract.takeover.finance_facts.confirm", roles as never);
      const canContractReview = !isSuperAdmin &&
        takeover.takeoverStatus === "pending_review" &&
        canPerform("contract.archive.confirm", roles as never);
      const canReview = canContractReview;
      const withdrawStage = resolveSimpleTakeoverWithdrawStage(takeover, actor, isSuperAdmin);
      const canWithdraw = withdrawStage !== null;
      const pristine = isPristineSimpleTakeoverDraft(takeover);
      const isCreator = !isSuperAdmin && takeover.createdByUserId === actor && canPerform("contract.create", roles as never);
      const canDeleteDraft = pristine && isCreator;
      const isReturnedOrSubmittedDraft =
        takeover.takeoverStatus === "needs_supplement" ||
        takeover.takeoverStatus === "returned" ||
        (takeover.takeoverStatus === "draft" && !pristine);
      const canAbandon =
        !takeover.activatedAt &&
        !takeover.confirmedAt &&
        ((isReturnedOrSubmittedDraft && (isCreator || isSuperAdmin)) ||
          (isSuperAdmin && pristine && !isCreator));

      const isUncappedVersion =
        version.amountLimitType === "unlimited" ||
        version.amountLimitType === "uncapped" ||
        form.amountNature === "uncapped";
      const createdByName = userNameById.get(takeover.createdByUserId) ?? "";
      const handlerFields: PendingHandlerFields = (() => {
        const dbStatus = takeover.takeoverStatus;
        const canFinanceNext = !isSuperAdmin && canPerform("contract.takeover.finance_facts.confirm", roles as never);
        const canContractNext = !isSuperAdmin && canPerform("contract.archive.confirm", roles as never);
        if (dbStatus === "pending_cashier" || dbStatus === "pending_finance") {
          const holders = takeoverRoleHolders.get(takeover.id) ?? [];
          let myApprovalTurnState: MyApprovalTurnState = "none";
          let nodesAheadCount: number | null = null;
          let myUpcomingNodeName: string | null = null;
          if (canCashierFill) {
            myApprovalTurnState = "current";
          } else if (canFinanceNext) {
            myApprovalTurnState = "upcoming";
            nodesAheadCount = 1;
            myUpcomingNodeName = "财务主管复核";
          } else if (canContractNext) {
            myApprovalTurnState = "upcoming";
            nodesAheadCount = 2;
            myUpcomingNodeName = "合同部主管复核并归档";
          }
          return {
            currentHandlerNames: holders,
            currentHandlerMode: holders.length > 1 ? "any" : "single",
            currentHandlerSubtitle: "待出纳填期初已付",
            myApprovalTurnState,
            nodesAheadCount,
            myUpcomingNodeName
          };
        }
        if (dbStatus === "pending_finance_review") {
          const holders = takeoverRoleHolders.get(takeover.id) ?? [];
          let myApprovalTurnState: MyApprovalTurnState = "none";
          let nodesAheadCount: number | null = null;
          let myUpcomingNodeName: string | null = null;
          if (canFinanceReview) {
            myApprovalTurnState = "current";
          } else if (canContractNext) {
            myApprovalTurnState = "upcoming";
            nodesAheadCount = 1;
            myUpcomingNodeName = "合同部主管复核并归档";
          }
          return {
            currentHandlerNames: holders,
            currentHandlerMode: holders.length > 1 ? "any" : "single",
            currentHandlerSubtitle: "待财务主管复核",
            myApprovalTurnState,
            nodesAheadCount,
            myUpcomingNodeName
          };
        }
        if (dbStatus === "pending_review") {
          const holders = takeoverRoleHolders.get(takeover.id) ?? [];
          return {
            currentHandlerNames: holders,
            currentHandlerMode: holders.length > 1 ? "any" : "single",
            currentHandlerSubtitle: "待合同部主管复核并归档",
            myApprovalTurnState: canContractReview ? "current" : "none",
            nodesAheadCount: null,
            myUpcomingNodeName: null
          };
        }
        if (dbStatus === "draft") {
          return {
            currentHandlerNames: createdByName ? [createdByName] : [],
            currentHandlerMode: "single",
            currentHandlerSubtitle: "草稿待提交"
          };
        }
        if (dbStatus === "needs_supplement" || dbStatus === "returned") {
          return {
            currentHandlerNames: createdByName ? [createdByName] : [],
            currentHandlerMode: "single",
            currentHandlerSubtitle: "已退回待补充"
          };
        }
        return {};
      })();
      results.push({
        takeoverId: takeover.id,
        contractId: contract.id,
        contractVersionId: version.id,
        projectId: takeover.projectId,
        projectName: projectNameById.get(takeover.projectId) ?? "",
        contractNo: contract.code ?? (form.contractNo || contract.temporaryCode || ""),
        contractName: contract.name,
        contractTypeKey: contract.contractTypeKey ?? "other",
        contractRelationship: form.contractRelationship ?? "in_ledger",
        amountNature: isUncappedVersion ? ("uncapped" as const) : ("fixed" as const),
        partyAName:
          form.partyA.name ||
          (form.contractRelationship === "affiliate" || form.contractRelationship === "upward"
            ? version.affiliateNameSnapshot
            : contract.companyEntityName || version.companyEntityNameSnapshot) ||
          "",
        counterparty: contract.counterparty,
        amountYuan: isUncappedVersion
          ? null
          : (version.amountYuan ? Number(version.amountYuan) : Number(version.amountCents) / 100),
        historicalSettledYuan: Number(takeover.historicalSettledCents) / 100,
        historicalPaidYuan: totalHistoricalPaidYuanFromTakeover(takeover),
        historicalInvoicedCents: (takeover.historicalInvoicedCents ?? 0n).toString(),
        historicalInvoicedYuan: Number(takeover.historicalInvoicedCents ?? 0n) / 100,
        signedScanCount: normalizedMeta.signedScanIds.length,
        takeoverStatus: toSimpleTakeoverStatus(takeover.takeoverStatus),
        reviewComment: takeover.reviewComment,
        abandonReason: takeover.abandonReason ?? null,
        abandonedAt: takeover.abandonedAt?.toISOString() ?? null,
        createdByName,
        ...handlerFields,
        cashierFilledByName: takeover.cashierFilledByUserId ? (userNameById.get(takeover.cashierFilledByUserId) ?? null) : null,
        cashierFilledAt: takeover.cashierFilledAt?.toISOString() ?? null,
        cashierNote: takeover.cashierNote ?? null,
        financeReviewedByName: takeover.historicalBalanceConfirmedByUserId ? (userNameById.get(takeover.historicalBalanceConfirmedByUserId) ?? null) : null,
        financeReviewedAt: takeover.historicalBalanceConfirmedAt?.toISOString() ?? null,
        financeReviewNote: takeover.financeReviewNote ?? null,
        canEdit,
        canDeleteDraft,
        canAbandon,
        canCashierFill,
        canFinanceReview,
        canContractReview,
        canReview,
        canWithdraw,
        withdrawStage,
        pendingOpeningPaidCorrectionCount: pendingCorrectionCountByTakeover.get(takeover.id) ?? 0,
        canReviewOpeningPaidCorrection:
          !isSuperAdmin &&
          takeover.takeoverStatus === "confirmed" &&
          (pendingCorrectionCountByTakeover.get(takeover.id) ?? 0) > 0 &&
          roles.includes("finance_director"),
        createdAt: takeover.createdAt.toISOString(),
        updatedAt: takeover.updatedAt.toISOString()
      });
    }
    return results;
  }

  async getProjectParties(actor: string, rawProjectId: string) {
    const projectId = simpleText(rawProjectId);
    if (!projectId) {
      throw new BadRequestException("请选择所属项目");
    }
    const visibleProjectIds = await this.visibility.visibleProjectIds(actor);
    if (!visibleProjectIds.includes(projectId)) {
      throw new ForbiddenException("当前账号无权查看该项目历史合同签约主体");
    }
    await this.assertCanRead(projectId, actor);
    const now = new Date();
    const [enterprise, participants] = await Promise.all([
      this.prisma.projectAffiliateAssignment.findFirst({
        where: {
          projectId,
          assignmentKind: "external_affiliate",
          endedAt: null,
          effectiveFrom: { lte: now }
        },
        orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
        select: {
          businessPartyId: true,
          affiliateNameSnapshot: true,
          affiliateCreditCodeSnapshot: true
        }
      }),
      this.prisma.projectParticipatingCompany.findMany({
        where: {
          projectId,
          effectiveFrom: { lte: now },
          OR: [{ endedAt: null }, { endedAt: { gt: now } }]
        },
        orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }],
        select: {
          companyEntityId: true,
          companyNameSnapshot: true,
          companyCreditCodeSnapshot: true,
          effectiveFrom: true,
          endedAt: true
        }
      })
    ]);
    return {
      projectId,
      constructionEnterprise: enterprise
        ? {
            businessPartyId: enterprise.businessPartyId,
            name: enterprise.affiliateNameSnapshot,
            creditCode: enterprise.affiliateCreditCodeSnapshot
          }
        : null,
      participatingCompanies: participants.map((row) => ({
        companyEntityId: row.companyEntityId,
        companyName: row.companyNameSnapshot,
        companyCreditCode: row.companyCreditCodeSnapshot,
        effectiveFrom: row.effectiveFrom.toISOString().slice(0, 10),
        status: row.endedAt ? ("scheduled_inactive" as const) : ("active" as const)
      }))
    };
  }

  async create(actor: string, input: unknown) {
    const { body, rawForm } = parseInput(input);
    const projectId = simpleText(body.projectId);
    if (!projectId || !simpleText(rawForm.contractName)) {
      throw new BadRequestException("请选择所属项目并填写合同名称");
    }
    const opening = parseApplicantOpeningAmounts(body);
    try {
      return await this.prisma.$transaction(async tx => {
        if (await isActiveSuperAdmin(tx, actor)) {
          throw new ForbiddenException("技术管理员账号不得办理历史合同接管业务");
        }
        const roles = await this.visibility.effectiveRoleKeys(actor, projectId);
        if (!canPerform("contract.create", roles as never)) {
          throw new ForbiddenException("当前账号无权在此项目录入历史合同接管");
        }
        const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true, name: true, isActive: true, contractingMode: true } });
        if (!project?.isActive) throw new BadRequestException("项目不存在或已停用，不能录入历史合同");

        const form = normalizeSimpleForm({
          ...rawForm,
          contractNo: simpleText(rawForm.contractNo)
        });
        form.contractRelationship ??= "in_ledger";
        assertSupportedTakeoverScope(rawForm, form);
        await this.assertTakeoverRelationshipAllowed(tx, projectId, form.contractRelationship, project.contractingMode);
        const signedAt = parseSignedDate(form.signDate);
        if (rawForm.partyA === undefined) {
          form.partyA = await this.defaultPartyA(tx, projectId, form.contractRelationship);
        }
        if (form.contractRelationship === "upward" && rawForm.partyB === undefined) {
          form.partyB = await this.defaultParticipatingCompany(tx, projectId);
        }
        const notionBill = normalizeNotionBill(body.notionBill, form.taxRatePercent);
        assertValidTaxRatesAndBillNumbers(rawForm, body.notionBill, form, notionBill);
        syncBillTerms(form, notionBill);

        const persistedTypeKey = toPersistedTakeoverContractTypeKey(
          simpleText(rawForm.contractTypeKey) || form.contractTypeKey,
          form.contractRelationship
        );
        assertOpeningAmountsValid(
          persistedTypeKey,
          form.amountYuan,
          opening.historicalSettledYuan,
          opening.historicalPaidYuan,
          form.contractRelationship === "upward"
        );
        if (form.contractNo) await this.assertAvailableCode(tx, form.contractNo);

        const { contractValues, versionValues, companySelection } = await this.draftValues(tx, projectId, form, persistedTypeKey);
        const tempPrefix = form.contractRelationship === "upward" ? "DS-TK-" : "HT-TK-";
        const tempCode = form.contractNo || `${tempPrefix}${randomUUID().slice(0, 8).toUpperCase()}`;

        const contract = await tx.contract.create({
          data: {
            ...contractValues,
            code: null,
            temporaryCode: tempCode,
            source: "historical_takeover",
            projectId,
            ownerUserId: actor
          }
        });

        const meta: SimpleTakeoverMetadata = {
          entry: "simple_takeover",
          historicalSettledYuan: opening.historicalSettledYuan,
          historicalPaidYuan: opening.historicalPaidYuan,
          signedScanIds: [],
          originalContractTypeKey: persistedTypeKey
        };

        const version = await tx.contractVersion.create({
          data: {
            ...versionValues,
            contractId: contract.id,
            versionNo: 1,
            changeType: "original",
            status: "draft",
            draftRevision: 1,
            templateSnapshot: { historicalTakeover: true, entry: "simple_takeover" },
            clauseSnapshot: [],
            draftData: this.mergeDraft({}, form, notionBill, meta, companySelection)
          }
        });

        await this.syncParties(tx, version.id, form);

        const terms = await tx.paymentTermsVersion.create({
          data: {
            contractId: contract.id,
            contractVersionId: version.id,
            versionNo: 1,
            status: "draft",
            originalText: form.paymentTermsText || "按合同约定付款"
          }
        });

        const takeover = await tx.contractTakeover.create({
          data: {
            projectId,
            contractId: contract.id,
            contractVersionId: version.id,
            paymentTermsVersionId: terms.id,
            takeoverLevel: "A",
            takeoverStatus: "draft",
            lifecycleStatus: "in_progress",
            signedAt,
            historicalSettledCents: yuanToExactCentsBigInt(opening.historicalSettledYuan),
            historicalPaidCents: yuanToExactCentsBigInt(opening.historicalPaidYuan),
            balanceSourceSummary: "极简接管期初",
            createdByUserId: actor
          }
        });

        await this.audit.record(tx, {
          actorUserId: actor,
          action: "contract_takeover.simple.create",
          businessType: "contract_takeover",
          businessId: takeover.id,
          metadata: { projectId, contractId: contract.id, contractVersionId: version.id, contractTypeKey: persistedTypeKey }
        });

        return this.snapshot(tx, { takeover, contract, version }, actor);
      });
    } catch (error) {
      if (codeCollision(error)) throw duplicateNumber();
      throw error;
    }
  }

  async get(takeoverId: string, actor: string) {
    return this.prisma.$transaction(async tx => {
      const scope = await this.loadScope(tx, takeoverId);
      await this.assertCanRead(scope.takeover.projectId, actor, scope.takeover);
      return this.snapshot(tx, scope, actor);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async listTaxFactRevisions(takeoverId: string, actor: string) {
    const takeover = await this.prisma.contractTakeover.findUnique({ where: { id: takeoverId } });
    if (!takeover) {
      throw new NotFoundException("未找到该历史合同接管记录");
    }
    await this.assertCanRead(takeover.projectId, actor, takeover);
    if (!this.taxFacts) {
      throw new ServiceUnavailableException("历史合同税务事实复核服务尚未就绪，请稍后重试");
    }
    return this.taxFacts.list(takeover.projectId, takeoverId, actor);
  }

  async save(takeoverId: string, actor: string, input: unknown) {
    const { body, rawForm } = parseInput(input);
    try {
      return await this.prisma.$transaction(async tx => {
        const scope = await this.lockEditable(tx, takeoverId, actor);
        const draft = recordValue(scope.version.draftData);
        const currentMeta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
        const currentForm = this.readForm(scope.contract, scope.version, draft);
        const form = normalizeSimpleForm(rawForm, currentForm);
        const rawTypeKey = simpleText(rawForm.contractTypeKey);
        if (!form.contractName) throw new BadRequestException("请填写合同名称");
        form.contractRelationship ??= "in_ledger";
        assertSupportedTakeoverScope(rawForm, form);
        const requestedProjectId = simpleText(body.projectId);
        const isSwitchingProject = Boolean(
          requestedProjectId && requestedProjectId !== scope.contract.projectId
        );
        if (isSwitchingProject) {
          if (scope.version.versionNo !== 1 || scope.version.changeType !== "original") {
            throw new BadRequestException("变更补充协议或后续修订版本不可修改所属项目");
          }
          const targetRoles = await this.visibility.effectiveRoleKeys(actor, requestedProjectId);
          if (!canPerform("contract.create", targetRoles as never)) {
            throw new ForbiddenException("当前账号无权在目标项目录入或迁入历史合同接管");
          }
          const targetProject = await tx.project.findUnique({
            where: { id: requestedProjectId },
            select: { id: true, name: true, isActive: true, contractingMode: true }
          });
          if (!targetProject?.isActive) {
            throw new BadRequestException("目标项目不存在或已停用，不能切换所属项目");
          }
          await this.assertTakeoverRelationshipAllowed(
            tx,
            requestedProjectId,
            form.contractRelationship,
            targetProject.contractingMode
          );
        } else {
          await this.assertTakeoverRelationshipAllowed(tx, scope.contract.projectId, form.contractRelationship);
        }
        const effectiveProjectId = isSwitchingProject ? requestedProjectId : scope.contract.projectId;
        const signedAt = parseSignedDate(form.signDate);

        const notionBill = body.notionBill === undefined
          ? normalizeNotionBill(draft[NOTION_BILL_KEY], currentForm.taxRatePercent)
          : normalizeNotionBill(body.notionBill, form.taxRatePercent);
        assertValidTaxRatesAndBillNumbers(
          rawForm,
          body.notionBill === undefined ? draft[NOTION_BILL_KEY] : body.notionBill,
          form,
          notionBill
        );
        if (body.notionBill !== undefined) syncBillTerms(form, notionBill);

        const opening = parseApplicantOpeningAmounts(body, currentMeta);
        const persistedTypeKey = toPersistedTakeoverContractTypeKey(
          rawTypeKey || currentMeta.originalContractTypeKey || form.contractTypeKey,
          form.contractRelationship
        );
        assertOpeningAmountsValid(
          persistedTypeKey,
          form.amountYuan,
          opening.historicalSettledYuan,
          opening.historicalPaidYuan,
          form.contractRelationship === "upward"
        );
        if (form.contractNo) await this.assertAvailableCode(tx, form.contractNo, scope.contract.id);

        const { contractValues, versionValues, companySelection } = await this.draftValues(tx, effectiveProjectId, form, persistedTypeKey);
        if (isSwitchingProject && !companySelection) {
          if (form.contractRelationship === "in_ledger") {
            form.partyA = { ...form.partyA, companyId: null };
          } else if (form.contractRelationship === "upward") {
            form.partyB = { ...form.partyB, companyId: null };
          }
        }
        let targetAffiliateSnapshot: {
          affiliateAssignmentId: string | null;
          affiliateBusinessPartyVersionId: string | null;
          affiliateNameSnapshot: string | null;
          affiliateCreditCodeSnapshot: string | null;
        } = {
          affiliateAssignmentId: null,
          affiliateBusinessPartyVersionId: null,
          affiliateNameSnapshot: null,
          affiliateCreditCodeSnapshot: null
        };
        if (
          isSwitchingProject &&
          (form.contractRelationship === "affiliate" || form.contractRelationship === "upward") &&
          typeof tx.projectAffiliateAssignment?.findFirst === "function"
        ) {
          const now = new Date();
          const aff = await tx.projectAffiliateAssignment.findFirst({
            where: {
              projectId: effectiveProjectId,
              assignmentKind: "external_affiliate",
              endedAt: null,
              effectiveFrom: { lte: now }
            },
            orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
          });
          if (aff) {
            targetAffiliateSnapshot = {
              affiliateAssignmentId: aff.id,
              affiliateBusinessPartyVersionId: aff.businessPartyVersionId,
              affiliateNameSnapshot: aff.affiliateNameSnapshot,
              affiliateCreditCodeSnapshot: aff.affiliateCreditCodeSnapshot
            };
          }
        }
        const tempPrefix = form.contractRelationship === "upward" ? "DS-TK-" : "HT-TK-";
        const nextTempCode = form.contractNo
          ? form.contractNo
          : (scope.contract.temporaryCode?.startsWith(tempPrefix)
              ? scope.contract.temporaryCode
              : `${tempPrefix}${randomUUID().slice(0, 8).toUpperCase()}`);

        // 严格顺序：先更新 Contract.projectId 与 ContractTakeover.projectId，再更新 ContractVersion 快照
        const updatedContract = await tx.contract.update({
          where: { id: scope.contract.id },
          data: {
            ...contractValues,
            ...(isSwitchingProject ? { projectId: effectiveProjectId } : {}),
            code: null,
            temporaryCode: nextTempCode
          }
        });

        const updatedTakeover = await tx.contractTakeover.update({
          where: { id: scope.takeover.id },
          data: {
            ...(isSwitchingProject ? { projectId: effectiveProjectId } : {}),
            signedAt,
            historicalSettledCents: yuanToExactCentsBigInt(opening.historicalSettledYuan),
            historicalPaidCents: 0n,
            historicalAdvancePaidCents: 0n,
            cashierFilledByUserId: null,
            cashierFilledAt: null,
            cashierNote: null
          }
        });

        const nextMeta: SimpleTakeoverMetadata = {
          ...currentMeta,
          historicalSettledYuan: opening.historicalSettledYuan,
          historicalPaidYuan: opening.historicalPaidYuan,
          originalContractTypeKey: persistedTypeKey
        };

        const updatedVersion = await tx.contractVersion.update({
          where: { id: scope.version.id },
          data: {
            ...versionValues,
            ...(isSwitchingProject
              ? {
                  companyEntityIdSnapshot: companySelection?.id ?? null,
                  companyEntityVersionId: companySelection?.versionId ?? null,
                  companyEntityNameSnapshot: companySelection?.name ?? null,
                  companyEntityCreditCodeSnapshot: companySelection?.unifiedSocialCreditCode ?? null,
                  companyEntityRegisteredAddressSnapshot: companySelection?.registeredAddress ?? null,
                  ...targetAffiliateSnapshot
                }
              : {}),
            draftRevision: { increment: 1 },
            draftData: this.mergeDraft(draft, form, notionBill, nextMeta, companySelection)
          }
        });

        await this.syncParties(tx, scope.version.id, form);
        await tx.paymentTermsVersion.update({
          where: { id: scope.takeover.paymentTermsVersionId },
          data: { originalText: form.paymentTermsText || "按合同约定付款" }
        });

        await this.audit.record(tx, {
          actorUserId: actor,
          action: "contract_takeover.simple.save",
          businessType: "contract_takeover",
          businessId: scope.takeover.id,
          metadata: {
            contractVersionId: scope.version.id,
            ...(isSwitchingProject
              ? { previousProjectId: scope.contract.projectId, projectId: effectiveProjectId }
              : {})
          }
        });

        return this.snapshot(tx, { takeover: updatedTakeover, contract: updatedContract, version: updatedVersion }, actor);
      });
    } catch (error) {
      if (codeCollision(error)) throw duplicateNumber();
      throw error;
    }
  }

  async uploadSignedScan(takeoverId: string, actor: string, upload: DiskOrMemoryUploadedFile | undefined) {
    const invalidScanError = () =>
      new BadRequestException("请选择有效的 PDF、JPG、PNG 或 WebP 已签合同扫描件");
    if (!upload) {
      throw invalidScanError();
    }
    const cleanupTempUpload = async () => {
      if (upload.path) {
        await rm(upload.path, { force: true }).catch(() => undefined);
      }
    };

    let file;
    if (upload.path) {
      let validScan = false;
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await open(upload.path, "r");
        const fileStat = await handle.stat();
        const headerBuffer = Buffer.alloc(512);
        const { bytesRead } = await handle.read(headerBuffer, 0, 512, 0);
        validScan =
          fileStat.isFile() &&
          fileStat.size === upload.size &&
          isContractCounterpartyScan(upload.mimetype, headerBuffer.subarray(0, bytesRead));
      } catch {
        validScan = false;
      } finally {
        await handle?.close().catch(() => undefined);
      }
      if (!validScan) {
        await cleanupTempUpload();
        throw invalidScanError();
      }
      try {
        this.freeze.assertCanWrite("files");
        await this.prisma.$transaction(tx => this.lockEditable(tx, takeoverId, actor));
      } catch (error) {
        await cleanupTempUpload();
        throw error;
      }
      file = await this.files.uploadPrivateFileFromTempFile({
        originalName: normalizeUploadedOriginalName(upload.originalname),
        mimeType: upload.mimetype,
        sizeBytes: upload.size,
        uploadedByUserId: actor,
        tempFilePath: upload.path
      });
    } else {
      if (
        !upload.buffer ||
        upload.size !== upload.buffer.length ||
        !isContractCounterpartyScan(upload.mimetype, upload.buffer)
      ) {
        throw invalidScanError();
      }
      this.freeze.assertCanWrite("files");
      await this.prisma.$transaction(tx => this.lockEditable(tx, takeoverId, actor));
      file = await this.files.uploadPrivateFile({
        originalName: normalizeUploadedOriginalName(upload.originalname),
        mimeType: upload.mimetype,
        sizeBytes: upload.size,
        uploadedByUserId: actor,
        buffer: upload.buffer
      });
    }

    try {
      return await this.prisma.$transaction(async tx => {
        const scope = await this.lockEditable(tx, takeoverId, actor);
        const draft = recordValue(scope.version.draftData);
        const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
        if (meta.signedScanIds.length >= SIMPLE_TAKEOVER_SIGNED_SCAN_LIMIT) {
          throw new BadRequestException("已签合同扫描件最多可上传二十份");
        }
        const nextMeta: SimpleTakeoverMetadata = {
          ...meta,
          signedScanIds: [...meta.signedScanIds, file.id]
        };
        const updatedVersion = await tx.contractVersion.update({
          where: { id: scope.version.id },
          data: {
            draftRevision: { increment: 1 },
            draftData: { ...draft, [SIMPLE_TAKEOVER_KEY]: nextMeta } as unknown as Prisma.InputJsonObject
          }
        });
        await this.audit.record(tx, {
          actorUserId: actor,
          action: "contract_takeover.simple.file.upload",
          businessType: "contract_takeover",
          businessId: scope.takeover.id,
          metadata: { fileId: file.id }
        });
        const snap = await this.snapshot(tx, { ...scope, version: updatedVersion }, actor);
        return {
          file: snap.signedScans.find(item => item.id === file.id)!,
          signedScans: snap.signedScans,
          readiness: snap.readiness
        };
      });
    } catch (error) {
      await this.files.discardUnlinkedGeneratedFiles([file.id], actor);
      throw error;
    }
  }

  async removeSignedScan(takeoverId: string, actor: string, fileId: string) {
    const result = await this.prisma.$transaction(async tx => {
      const scope = await this.lockEditable(tx, takeoverId, actor);
      const draft = recordValue(scope.version.draftData);
      const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
      if (!meta.signedScanIds.includes(fileId)) {
        throw new NotFoundException("未找到该已签合同扫描件");
      }
      const nextMeta: SimpleTakeoverMetadata = {
        ...meta,
        signedScanIds: meta.signedScanIds.filter(id => id !== fileId)
      };
      const updatedVersion = await tx.contractVersion.update({
        where: { id: scope.version.id },
        data: {
          draftRevision: { increment: 1 },
          draftData: { ...draft, [SIMPLE_TAKEOVER_KEY]: nextMeta } as unknown as Prisma.InputJsonObject
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.file.remove",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: { fileId }
      });
      const snap = await this.snapshot(tx, { ...scope, version: updatedVersion }, actor);
      return { signedScans: snap.signedScans, readiness: snap.readiness };
    });
    if (typeof this.files?.discardUnlinkedGeneratedFiles === "function") {
      await this.files.discardUnlinkedGeneratedFiles([fileId], actor);
    }
    return result;
  }

  async readSignedScan(takeoverId: string, actor: string, fileId: string) {
    const result = await this.prisma.$transaction(async tx => {
      const scope = await this.loadScope(tx, takeoverId);
      await this.assertCanRead(scope.takeover.projectId, actor, scope.takeover);
      const draft = recordValue(scope.version.draftData);
      const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
      if (!meta.signedScanIds.includes(fileId)) {
        throw new NotFoundException("未找到该已签合同扫描件");
      }
      const fileObj = await tx.fileObject.findUnique({ where: { id: fileId } });
      if (!fileObj) throw new NotFoundException("附件文件不存在或已清理");
      const { buffer } = await this.files.getFileBuffer(fileId, tx);
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.file.read",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: {
          fileId,
          originalName: fileObj.originalName,
          sizeBytes: fileObj.sizeBytes
        }
      });
      return {
        buffer,
        fileName: fileObj.originalName,
        mimeType: fileObj.mimeType,
        sizeBytes: fileObj.sizeBytes
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    if (this.downloadAnomalyMonitor) {
      void this.downloadAnomalyMonitor
        .recordDownloadAndInspect({
          actorUserId: actor,
          fileCount: 1,
          totalBytes: result.sizeBytes ?? result.buffer.length,
          source: "file_download",
          targetLabel: result.fileName
        })
        .catch(() => undefined);
    }
    return { buffer: result.buffer, fileName: result.fileName, mimeType: result.mimeType };
  }

  async assertCanImportBill(takeoverId: string, actor: string) {
    await this.prisma.$transaction(tx => this.lockEditable(tx, takeoverId, actor));
  }

  async abandon(
    takeoverId: string,
    actor: string,
    input: { action?: "delete_pristine_draft" | "abandon_application"; reason?: string } = {}
  ) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "ContractTakeover" WHERE id = ${takeoverId} FOR UPDATE`);
      const scope = await this.loadScope(tx, takeoverId);
      const { takeover, contract, version } = scope;
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "Contract" WHERE id = ${contract.id} FOR UPDATE`);
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "ContractVersion" WHERE id = ${version.id} FOR UPDATE`);

      const [roles, isSuperAdmin] = await Promise.all([
        this.visibility.effectiveRoleKeys(actor, takeover.projectId),
        isActiveSuperAdmin(tx, actor)
      ]);
      const isCreator = !isSuperAdmin && takeover.createdByUserId === actor && canPerform("contract.create", roles as never);
      if (!isCreator && !isSuperAdmin) {
        throw new ForbiddenException("只有历史合同接管经办人或系统管理员可以删除草稿或放弃退回的申请");
      }
      if (takeover.takeoverStatus === "abandoned") {
        return {
          takeoverId: takeover.id,
          status: "abandoned" as const,
          action: "abandon_application" as const,
          abandonedAt: takeover.abandonedAt?.toISOString() ?? null,
          alreadyEnded: true
        };
      }
      if (
        takeover.activatedAt ||
        takeover.confirmedAt ||
        !EDITABLE_TAKEOVER_STATUSES.has(takeover.takeoverStatus)
      ) {
        throw new ConflictException("当前历史合同接管状态不可放弃，仅草稿或退回修改状态可清理");
      }

      const [settlementCount, paymentCount] = await Promise.all([
        typeof tx.settlement?.count === "function"
          ? tx.settlement.count({ where: { contractId: contract.id } })
          : Promise.resolve(0),
        typeof tx.paymentRequest?.count === "function"
          ? tx.paymentRequest.count({ where: { contractId: contract.id } })
          : Promise.resolve(0)
      ]);
      if (settlementCount > 0 || paymentCount > 0) {
        throw new ConflictException("该历史合同已关联结算或付款记录，不可放弃");
      }

      const pristine = isPristineSimpleTakeoverDraft(takeover);
      const requestedAction =
        input.action ?? (pristine && isCreator ? "delete_pristine_draft" : "abandon_application");

      if (requestedAction === "delete_pristine_draft") {
        if (!pristine || !isCreator) {
          throw new ConflictException("当前历史合同已流转或非本人纯净草稿，请使用「放弃申请」");
        }
        const [result] = await tx.$queryRaw<Array<{ deleted: boolean }>>(Prisma.sql`
          SELECT public.jg_delete_unsubmitted_takeover(${takeover.id}, ${actor}, (${takeover.updatedAt}::timestamptz AT TIME ZONE 'UTC')) AS deleted
        `);
        if (!result?.deleted) {
          throw new ConflictException("接管草稿已有确认、审批或状态变化，不能直接删除，请刷新后核对");
        }
        return {
          takeoverId: takeover.id,
          status: "deleted" as const,
          action: "delete_pristine_draft" as const,
          abandonedAt: null,
          alreadyEnded: false
        };
      }

      const reason = simpleText(input.reason);
      if (!reason) {
        throw new BadRequestException("请填写放弃历史合同接管的原因");
      }
      if (pristine && !isSuperAdmin) {
        throw new ConflictException("从未提交核对的草稿请直接使用「删除草稿」");
      }

      const now = new Date();
      const updatedTakeover = await tx.contractTakeover.updateMany({
        where: { id: takeover.id, takeoverStatus: takeover.takeoverStatus },
        data: {
          takeoverStatus: "abandoned",
          abandonedAt: now,
          abandonedByUserId: actor,
          abandonReason: reason
        }
      });
      if (updatedTakeover.count !== 1) {
        throw new ConflictException("历史合同接管状态已变化，请刷新后重试");
      }
      const closedVersion = await tx.contractVersion.updateMany({
        where: {
          id: version.id,
          status: { in: ["draft", "approval_rejected"] },
          abandonedAt: null
        },
        data: {
          status: "abandoned",
          abandonedAt: now,
          abandonedByUserId: actor,
          abandonReason: reason
        }
      });
      const closedTerms = await tx.paymentTermsVersion.updateMany({
        where: { id: takeover.paymentTermsVersionId, status: "draft" },
        data: { status: "voided" }
      });
      if (closedVersion.count !== 1 || closedTerms.count !== 1) {
        throw new ConflictException("接管关联的合同版本或付款条款状态已变化，不可放弃，请刷新后核对");
      }
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.application.abandon",
        businessType: "contract_takeover",
        businessId: takeover.id,
        metadata: {
          projectId: takeover.projectId,
          contractId: contract.id,
          contractVersionId: version.id,
          previousStatus: takeover.takeoverStatus,
          reason,
          bySuperAdmin: isSuperAdmin && !isCreator
        }
      });
      return {
        takeoverId: takeover.id,
        status: "abandoned" as const,
        action: "abandon_application" as const,
        abandonedAt: now.toISOString(),
        alreadyEnded: false
      };
    });
  }

  async submitReview(takeoverId: string, actor: string) {
    const result = await this.prisma.$transaction(async tx => {
      const scope = await this.lockEditable(tx, takeoverId, actor);
      const draft = recordValue(scope.version.draftData);
      const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
      const form = this.readForm(scope.contract, scope.version, draft);
      parseSignedDate(form.signDate);
      if (scope.takeover.signedAt && chinaDateOnly(scope.takeover.signedAt) > chinaDateOnly(new Date())) {
        throw new BadRequestException("历史合同签订日期不能晚于当前日期");
      }
      const notionBill = normalizeNotionBill(draft[NOTION_BILL_KEY], form.taxRatePercent);
      const rawTypeKey = meta.originalContractTypeKey || scope.contract.contractTypeKey || form.contractTypeKey;
      assertSupportedTakeoverScope({}, form, rawTypeKey);
      await this.assertTakeoverRelationshipAllowed(tx, scope.contract.projectId, form.contractRelationship);
      assertValidTaxRatesAndBillNumbers({}, draft[NOTION_BILL_KEY], form, notionBill);
      const persistedTypeKey = toPersistedTakeoverContractTypeKey(
        rawTypeKey,
        form.contractRelationship
      );
      assertOpeningAmountsValid(
        persistedTypeKey,
        form.amountYuan,
        Number(scope.takeover.historicalSettledCents) / 100,
        totalHistoricalPaidYuanFromTakeover(scope.takeover),
        form.contractRelationship === "upward"
      );
      const snap = await this.snapshot(tx, scope, actor);
      if (!snap.readiness.canSubmitReview) {
        throw new BadRequestException(snap.readiness.missingForReview.join("；") || "请补齐历史合同必填资料后再推送财务核对");
      }
      const now = new Date();
      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: scope.takeover.id },
        data: {
          takeoverStatus: "pending_cashier",
          submittedByUserId: actor,
          submittedAt: now,
          historicalPaidCents: 0n,
          historicalAdvancePaidCents: 0n,
          cashierFilledByUserId: null,
          cashierFilledAt: null,
          cashierNote: null,
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null,
          financeReviewNote: null,
          reviewComment: null
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.submit_review",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: {
          projectId: scope.takeover.projectId,
          contractId: scope.contract.id,
          contractName: scope.contract.name,
          signedScanCount: snap.signedScans.length,
          nextStatus: "pending_cashier"
        }
      });
      const cashierReviewers = await this.loadCashierReviewers(tx, scope.takeover.projectId);
      if (this.independentNotices && cashierReviewers.length > 0) {
        await this.independentNotices.queueDuty(tx, {
          domain: "fund_ledger",
          reviewKind: "contract_simple_takeover_cashier",
          businessId: scope.takeover.id,
          recipientUserIds: cashierReviewers.map(reviewer => reviewer.id),
          actorUserId: actor,
          eventKey: `submit:${now.toISOString()}`,
          stage: "cashier"
        });
      }
      const updatedSnapshot = await this.snapshot(tx, { ...scope, takeover: updatedTakeover }, actor);
      return { snapshot: updatedSnapshot, cashierReviewers };
    });

    if (this.independentNotices && result.cashierReviewers.length > 0) {
      void this.independentNotices.afterCommit();
    }
    return result.snapshot;
  }

  async withdraw(takeoverId: string, actor: string, rawInput?: unknown) {
    const parsed = rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
      ? recordValue(rawInput)
      : {};
    const reason = simpleText(parsed.reason) || null;
    if (reason && reason.length > 500) {
      throw new BadRequestException("撤回原因不能超过 500 字");
    }

    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "ContractTakeover" WHERE id = ${takeoverId} FOR UPDATE`);
      const scope = await this.loadScope(tx, takeoverId);
      const { takeover } = scope;
      if (await isActiveSuperAdmin(tx, actor)) {
        throw new ForbiddenException("技术管理员账号不得撤回历史合同接管");
      }
      if (takeover.confirmedAt || takeover.activatedAt || takeover.takeoverStatus === "confirmed") {
        throw new ConflictException("该历史合同接管已终审归档生效，不可撤回");
      }

      const applicantId = takeover.submittedByUserId ?? takeover.createdByUserId;
      const status = takeover.takeoverStatus;
      let stage: SimpleTakeoverWithdrawStage;
      let nextStatus: "draft" | "pending_cashier" | "pending_finance_review";
      let updateData: Prisma.ContractTakeoverUpdateInput;

      if (
        status === "pending_cashier" ||
        (status === "pending_finance" && !takeover.historicalBalanceConfirmedAt)
      ) {
        if (takeover.cashierFilledAt) {
          throw new ConflictException("出纳已完成核对提交，不可撤回");
        }
        if (applicantId !== actor) {
          throw new ForbiddenException("仅原提交的合同经办人本人可撤回该历史合同接管");
        }
        stage = "applicant";
        nextStatus = "draft";
        updateData = {
          takeoverStatus: "draft",
          submittedByUserId: null,
          submittedAt: null,
          historicalPaidCents: 0n,
          historicalAdvancePaidCents: 0n,
          cashierFilledByUserId: null,
          cashierFilledAt: null,
          cashierNote: null,
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null,
          financeReviewNote: null,
          reviewComment: reason
        };
      } else if (status === "pending_finance_review") {
        if (takeover.historicalBalanceConfirmedAt) {
          throw new ConflictException("财务主管已完成复核提交，出纳不可撤回");
        }
        if (takeover.cashierFilledByUserId !== actor) {
          if (applicantId === actor) {
            throw new ConflictException("出纳已完成核对并提交财务主管复核，原合同经办人不可撤回");
          }
          throw new ForbiddenException("仅原提交核对的出纳本人可撤回至待出纳填写状态");
        }
        stage = "cashier";
        nextStatus = "pending_cashier";
        updateData = {
          takeoverStatus: "pending_cashier",
          cashierFilledByUserId: null,
          cashierFilledAt: null,
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null,
          financeReviewNote: null,
          reviewComment: reason
        };
      } else if (status === "pending_review") {
        if (takeover.historicalBalanceConfirmedByUserId !== actor) {
          if (applicantId === actor || takeover.cashierFilledByUserId === actor) {
            throw new ConflictException("下一环节已确认推进，原提交人不可撤回");
          }
          throw new ForbiddenException("仅原复核提交的财务主管本人可撤回至待财务主管复核状态");
        }
        stage = "finance_director";
        nextStatus = "pending_finance_review";
        updateData = {
          takeoverStatus: "pending_finance_review",
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null,
          financeReviewNote: null,
          reviewComment: reason
        };
      } else {
        throw new ConflictException("当前历史合同接管状态不在可撤回环节，请刷新后核对");
      }

      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: takeover.id },
        data: updateData
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.withdraw",
        businessType: "contract_takeover",
        businessId: takeover.id,
        metadata: {
          projectId: takeover.projectId,
          contractId: scope.contract.id,
          stage,
          fromStatus: status,
          toStatus: nextStatus,
          reason
        }
      });
      return this.snapshot(tx, { ...scope, takeover: updatedTakeover }, actor);
    });
  }

  async cashierSubmit(takeoverId: string, actor: string, input: unknown) {
    const body = input && typeof input === "object" && !Array.isArray(input) ? recordValue(input) : {};
    const cashierNote = simpleText(body.note) || null;
    const confirmationPassword = extractConfirmationPassword(body);

    const result = await this.prisma.$transaction(async tx => {
      const { scope, roles } = await this.lockPendingCashierForCashierWithRoles(tx, takeoverId, actor);
      if (body.historicalSettledYuan !== undefined) {
        throw new BadRequestException("出纳仅可填写期初已付/已收金额，不可修改历史已结算金额");
      }
      if (body.historicalPaidYuan === undefined || body.historicalPaidYuan === null || body.historicalPaidYuan === "") {
        throw new BadRequestException("请明确填写期初已付/已收金额（如接管前确无历史收付，请填 0）");
      }
      let historicalPaidYuan: number;
      try {
        historicalPaidYuan = normalizeNonNegativeYuan(body.historicalPaidYuan, "接管前历史已付/已收金额");
      } catch (error) {
        throw new BadRequestException(error instanceof Error ? error.message : "期初已付/已收金额格式不正确");
      }
      const draft = recordValue(scope.version.draftData);
      const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
      const form = this.readForm(scope.contract, scope.version, draft);
      await this.assertTakeoverRelationshipAllowed(tx, scope.contract.projectId, form.contractRelationship);
      const persistedTypeKey = toPersistedTakeoverContractTypeKey(
        meta.originalContractTypeKey || scope.contract.contractTypeKey || form.contractTypeKey,
        form.contractRelationship
      );
      const frozenSettledYuan = Number(scope.takeover.historicalSettledCents) / 100;
      assertOpeningAmountsValid(
        persistedTypeKey,
        form.amountYuan,
        frozenSettledYuan,
        historicalPaidYuan,
        form.contractRelationship === "upward"
      );
      const reviewAuth = await this.verifyConfirmationAuth(tx, {
        actor,
        applicantUserId: scope.takeover.createdByUserId,
        roles,
        approvedRoleKey: "finance_staff",
        confirmationPassword,
        selfReviewReason: body.selfReviewReason
      });
      const nextMeta: SimpleTakeoverMetadata = {
        ...meta,
        historicalSettledYuan: frozenSettledYuan,
        historicalPaidYuan
      };
      const now = new Date();
      const updatedVersion = await tx.contractVersion.update({
        where: { id: scope.version.id },
        data: {
          draftRevision: { increment: 1 },
          draftData: { ...draft, [SIMPLE_TAKEOVER_KEY]: nextMeta } as unknown as Prisma.InputJsonObject
        }
      });
      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: scope.takeover.id },
        data: {
          takeoverStatus: "pending_finance_review",
          historicalPaidCents: yuanToExactCentsBigInt(historicalPaidYuan),
          historicalAdvancePaidCents: 0n,
          cashierFilledByUserId: actor,
          cashierFilledAt: now,
          cashierNote,
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null,
          financeReviewNote: null,
          reviewComment: null
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.cashier_submit",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: {
          historicalSettledYuan: frozenSettledYuan,
          historicalPaidYuan,
          cashierNote,
          selfReviewed: reviewAuth.isSelfReview,
          ...(reviewAuth.isSelfReview ? { selfReviewReason: reviewAuth.metadata.selfReviewReason } : {})
        }
      });
      const financeDirectors = await this.loadFinanceDirectors(tx, scope.takeover.projectId);
      if (this.independentNotices && financeDirectors.length > 0) {
        await this.independentNotices.queueDuty(tx, {
          domain: "fund_ledger",
          reviewKind: "contract_simple_takeover_finance",
          businessId: scope.takeover.id,
          recipientUserIds: financeDirectors.map(director => director.id),
          actorUserId: actor,
          eventKey: `cashier_submit:${now.toISOString()}`,
          stage: "finance_review"
        });
      }
      const updatedSnapshot = await this.snapshot(
        tx,
        { ...scope, version: updatedVersion, takeover: updatedTakeover },
        actor
      );
      return { snapshot: updatedSnapshot, financeDirectors };
    });

    if (this.independentNotices && result.financeDirectors.length > 0) {
      void this.independentNotices.afterCommit();
    }
    return result.snapshot;
  }

  async cashierReject(takeoverId: string, actor: string, rawReason: unknown) {
    const reason = simpleText(rawReason);
    if (!reason) throw new BadRequestException("退回修改时请填写退回原因");
    const result = await this.prisma.$transaction(async tx => {
      const { scope } = await this.lockPendingCashierForCashierWithRoles(tx, takeoverId, actor);
      const now = new Date();
      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: scope.takeover.id },
        data: {
          takeoverStatus: "needs_supplement",
          historicalPaidCents: 0n,
          historicalAdvancePaidCents: 0n,
          cashierFilledByUserId: null,
          cashierFilledAt: null,
          cashierNote: null,
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null,
          financeReviewNote: null,
          reviewComment: reason
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.cashier_reject",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: { reason, returnTarget: "applicant" }
      });
      const recipientId = scope.takeover.submittedByUserId ?? scope.takeover.createdByUserId;
      let noticeQueued = false;
      if (this.independentNotices && recipientId) {
        noticeQueued = await this.independentNotices.queueRejection(tx, {
          domain: "contract",
          reviewKind: "contract_simple_takeover_finance",
          businessId: scope.takeover.id,
          recipientUserId: recipientId,
          actorUserId: actor,
          eventKey: `cashier_reject:${now.toISOString()}`
        });
      }
      return {
        snapshot: await this.snapshot(tx, { ...scope, takeover: updatedTakeover }, actor),
        noticeQueued
      };
    });
    if (this.independentNotices && result.noticeQueued) {
      void this.independentNotices.afterCommit();
    }
    return result.snapshot;
  }

  async financeConfirm(takeoverId: string, actor: string, input: unknown) {
    const body = input && typeof input === "object" && !Array.isArray(input) ? recordValue(input) : {};
    const financeReviewNote = simpleText(body.note) || null;
    const confirmationPassword = extractConfirmationPassword(body);
    const parsedHistoricalInvoicedCents = parseOptionalNonNegativeInvoicedCents(
      body.historicalInvoicedYuan,
      body.historicalInvoicedCents
    );

    const result = await this.prisma.$transaction(async tx => {
      const { scope, roles } = await this.lockPendingFinanceReviewForDirectorWithRoles(tx, takeoverId, actor);
      if (body.historicalSettledYuan !== undefined || body.historicalPaidYuan !== undefined) {
        throw new BadRequestException("财务主管复核不可修改历史结算金额或期初已付/已收金额，如需调整请退回出纳或经办人");
      }
      if (!scope.takeover.cashierFilledAt) {
        throw new ConflictException("出纳尚未填写期初已付/已收金额，财务主管不可直接复核通过");
      }
      const draft = recordValue(scope.version.draftData);
      const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
      const form = this.readForm(scope.contract, scope.version, draft);
      if (
        form.contractRelationship === "upward" &&
        parsedHistoricalInvoicedCents !== undefined &&
        parsedHistoricalInvoicedCents > 0n
      ) {
        throw new BadRequestException("对上合同不支持录入期初已收票金额");
      }
      await this.assertTakeoverRelationshipAllowed(tx, scope.contract.projectId, form.contractRelationship);
      const persistedTypeKey = toPersistedTakeoverContractTypeKey(
        meta.originalContractTypeKey || scope.contract.contractTypeKey || form.contractTypeKey,
        form.contractRelationship
      );
      const frozenSettledYuan = Number(scope.takeover.historicalSettledCents) / 100;
      const frozenPaidYuan = totalHistoricalPaidYuanFromTakeover(scope.takeover);
      assertOpeningAmountsValid(
        persistedTypeKey,
        form.amountYuan,
        frozenSettledYuan,
        frozenPaidYuan,
        form.contractRelationship === "upward"
      );
      const reviewAuth = await this.verifyConfirmationAuth(tx, {
        actor,
        applicantUserId: scope.takeover.createdByUserId,
        roles,
        approvedRoleKey: "finance_director",
        confirmationPassword,
        selfReviewReason: body.selfReviewReason
      });
      const now = new Date();
      const nextHistoricalInvoicedCents =
        parsedHistoricalInvoicedCents !== undefined
          ? parsedHistoricalInvoicedCents
          : (scope.takeover.historicalInvoicedCents ?? 0n);
      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: scope.takeover.id },
        data: {
          takeoverStatus: "pending_review",
          historicalBalanceConfirmedByUserId: actor,
          historicalBalanceConfirmedAt: now,
          financeReviewNote,
          reviewComment: null,
          ...(parsedHistoricalInvoicedCents !== undefined
            ? { historicalInvoicedCents: parsedHistoricalInvoicedCents }
            : {})
        }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.finance_confirm",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: {
          historicalSettledYuan: frozenSettledYuan,
          historicalPaidYuan: frozenPaidYuan,
          historicalInvoicedCents: nextHistoricalInvoicedCents.toString(),
          historicalInvoicedYuan: Number(nextHistoricalInvoicedCents) / 100,
          financeReviewNote,
          cashierFilledByUserId: scope.takeover.cashierFilledByUserId,
          cashierFilledAt: scope.takeover.cashierFilledAt.toISOString(),
          selfReviewed: reviewAuth.isSelfReview,
          ...(reviewAuth.isSelfReview ? { selfReviewReason: reviewAuth.metadata.selfReviewReason } : {})
        }
      });
      const directors = await this.loadContractDirectors(tx);
      if (this.independentNotices && directors.length > 0) {
        await this.independentNotices.queueDuty(tx, {
          domain: "fund_ledger",
          reviewKind: "contract_simple_takeover_review",
          businessId: scope.takeover.id,
          recipientUserIds: directors.map(director => director.id),
          actorUserId: actor,
          eventKey: `finance_confirm:${now.toISOString()}`
        });
      }
      const updatedSnapshot = await this.snapshot(
        tx,
        { ...scope, takeover: updatedTakeover },
        actor
      );
      return { snapshot: updatedSnapshot, directors };
    });

    if (this.independentNotices && result.directors.length > 0) {
      void this.independentNotices.afterCommit();
    }
    return result.snapshot;
  }

  /**
   * 已确认历史合同接管的「期初已收票金额」补录或更正（仅 `finance_accountant` / `finance_director`）。
   * 绝不触动经营成本、现金池、历史结算/已付金额或付款上限。
   */
  async updateHistoricalInvoiced(
    takeoverId: string,
    actor: string,
    input: {
      historicalInvoicedCents?: string;
      historicalInvoicedYuan?: number | string | null;
      reason?: string;
    }
  ) {
    const reason = simpleText(input?.reason);
    if (!reason) {
      throw new BadRequestException("请填写期初已收票补录或修改原因");
    }
    if (reason.length > 500) {
      throw new BadRequestException("补录/修改原因不能超过 500 字");
    }
    const nextCents = parseOptionalNonNegativeInvoicedCents(
      input?.historicalInvoicedYuan,
      input?.historicalInvoicedCents
    );
    if (nextCents === undefined) {
      throw new BadRequestException("请填写期初已收票金额");
    }

    return this.prisma.$transaction(async (tx) => {
      const takeover = await tx.contractTakeover.findUnique({ where: { id: takeoverId } });
      if (!takeover) {
        throw new NotFoundException("未找到该历史合同接管记录");
      }
      if (typeof tx.$queryRaw === "function") {
        await tx.$queryRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`contract-invoice:${takeover.contractId}`}, 0))::text AS "lockResult"`
        );
      }

      const [lockedTakeover, contract, version] = await Promise.all([
        tx.contractTakeover.findUnique({ where: { id: takeover.id } }),
        tx.contract.findUnique({ where: { id: takeover.contractId } }),
        tx.contractVersion.findUnique({ where: { id: takeover.contractVersionId } })
      ]);
      if (!lockedTakeover || !contract || !version) {
        throw new NotFoundException("未找到该历史合同接管记录");
      }

      const [visibleProjectIds, roleScopes, isSuperAdmin] = await Promise.all([
        this.visibility.visibleProjectIdsInTransaction(tx, actor),
        this.visibility.effectiveRoleScopesInTransaction(tx, actor, lockedTakeover.projectId),
        isActiveSuperAdmin(tx, actor)
      ]);
      const effectiveRoles = Array.from(
        new Set<RoleKey>([...roleScopes.globalRoleKeys, ...roleScopes.projectRoleKeys])
      );
      const nonAdminRoles = effectiveRoles.filter((role) => role !== "super_admin");
      const isSuperAdminOnly = isSuperAdmin && nonAdminRoles.length === 0;
      const canEdit =
        visibleProjectIds.includes(lockedTakeover.projectId) &&
        !isSuperAdminOnly &&
        effectiveRoles.some(
          (role) => role === "finance_accountant" || role === "finance_director"
        );
      if (!canEdit) {
        throw new ForbiddenException("仅会计或财务主管可补录或修改历史接管期初已收票金额");
      }

      if (lockedTakeover.takeoverStatus !== "confirmed") {
        throw new ConflictException("仅已确认归档的历史合同接管支持补录期初已收票金额");
      }
      if (contract.voidedAt) {
        throw new ConflictException("合同已作废，不可修改期初已收票金额");
      }
      const draft = recordValue(version.draftData);
      const form = this.readForm(contract, version, draft);
      if (version.signingSubjectType === "upward" || form.contractRelationship === "upward") {
        throw new BadRequestException("对上合同不支持补录期初已收票金额");
      }

      const beforeCents = BigInt(lockedTakeover.historicalInvoicedCents ?? 0n);
      if (nextCents < beforeCents) {
        const summaryMap = await summarizeContractInvoiceReceiptsByContractIds(tx, [contract.id]);
        const currentSummary = summaryMap.get(contract.id);
        if (currentSummary) {
          const projectedNetCents = currentSummary.totalInvoicedCents - beforeCents + nextCents;
          if (projectedNetCents < 0n) {
            throw new ConflictException(
              "调整期初已收票金额后合同累计净收票金额将小于 0，请先作废相关红冲记录"
            );
          }
        }
      }

      const updated = await tx.contractTakeover.update({
        where: { id: lockedTakeover.id },
        data: {
          historicalInvoicedCents: nextCents
        }
      });

      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.historical_invoiced.updated",
        businessType: "contract_takeover",
        businessId: lockedTakeover.id,
        metadata: {
          projectId: lockedTakeover.projectId,
          contractId: lockedTakeover.contractId,
          contractCode: contract.code ?? contract.temporaryCode,
          beforeHistoricalInvoicedCents: beforeCents.toString(),
          afterHistoricalInvoicedCents: nextCents.toString(),
          deltaCents: (nextCents - beforeCents).toString(),
          reason
        }
      });

      return {
        takeoverId: updated.id,
        contractId: updated.contractId,
        projectId: updated.projectId,
        beforeHistoricalInvoicedCents: beforeCents.toString(),
        historicalInvoicedCents: updated.historicalInvoicedCents.toString(),
        historicalInvoicedYuan: Number(updated.historicalInvoicedCents) / 100,
        updatedAt: updated.updatedAt.toISOString()
      };
    });
  }

  async financeReject(
    takeoverId: string,
    actor: string,
    rawInput: unknown
  ) {
    const parsed = typeof rawInput === "string"
      ? { reason: rawInput, returnTarget: "cashier" as const }
      : recordValue(rawInput);
    const reason = simpleText(parsed.reason);
    if (!reason) throw new BadRequestException("退回修改时请填写退回原因");
    const rawTarget = simpleText(parsed.returnTarget);
    const returnTarget: "cashier" | "applicant" = rawTarget === "applicant" ? "applicant" : "cashier";
    if (rawTarget && rawTarget !== "cashier" && rawTarget !== "applicant") {
      throw new BadRequestException("退回目标仅支持退回出纳或退回合同经办人");
    }

    const result = await this.prisma.$transaction(async tx => {
      const { scope } = await this.lockPendingFinanceReviewForDirectorWithRoles(tx, takeoverId, actor);
      const previousCashierId = scope.takeover.cashierFilledByUserId;
      const now = new Date();
      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: scope.takeover.id },
        data: returnTarget === "cashier"
          ? {
              takeoverStatus: "pending_cashier",
              cashierFilledAt: null,
              historicalBalanceConfirmedByUserId: null,
              historicalBalanceConfirmedAt: null,
              financeReviewNote: null,
              reviewComment: reason
            }
          : {
              takeoverStatus: "needs_supplement",
              historicalPaidCents: 0n,
              historicalAdvancePaidCents: 0n,
              cashierFilledByUserId: null,
              cashierFilledAt: null,
              cashierNote: null,
              historicalBalanceConfirmedByUserId: null,
              historicalBalanceConfirmedAt: null,
              financeReviewNote: null,
              reviewComment: reason
            }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.finance_reject",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: { reason, returnTarget }
      });
      let noticeQueued = false;
      if (this.independentNotices) {
        if (returnTarget === "cashier") {
          if (previousCashierId) {
            const rejectedQueued = await this.independentNotices.queueRejection(tx, {
              domain: "fund_ledger",
              reviewKind: "contract_simple_takeover_finance",
              businessId: scope.takeover.id,
              recipientUserId: previousCashierId,
              actorUserId: actor,
              eventKey: `finance_reject_cashier:${now.toISOString()}`
            });
            noticeQueued = noticeQueued || rejectedQueued;
          }
          const cashiers = await this.loadCashierReviewers(tx, scope.takeover.projectId);
          if (cashiers.length > 0) {
            const dutyQueued = await this.independentNotices.queueDuty(tx, {
              domain: "fund_ledger",
              reviewKind: "contract_simple_takeover_cashier",
              businessId: scope.takeover.id,
              recipientUserIds: cashiers.map(c => c.id),
              actorUserId: actor,
              eventKey: `finance_return_cashier:${now.toISOString()}`,
              stage: "cashier"
            });
            noticeQueued = noticeQueued || dutyQueued;
          }
        } else {
          const applicantId = scope.takeover.submittedByUserId ?? scope.takeover.createdByUserId;
          if (applicantId) {
            noticeQueued = await this.independentNotices.queueRejection(tx, {
              domain: "contract",
              reviewKind: "contract_simple_takeover_finance",
              businessId: scope.takeover.id,
              recipientUserId: applicantId,
              actorUserId: actor,
              eventKey: `finance_reject_applicant:${now.toISOString()}`
            });
          }
        }
      }
      return {
        snapshot: await this.snapshot(tx, { ...scope, takeover: updatedTakeover }, actor),
        noticeQueued
      };
    });
    if (this.independentNotices && result.noticeQueued) {
      void this.independentNotices.afterCommit();
    }
    return result.snapshot;
  }

  async rejectReview(takeoverId: string, actor: string, rawInput: unknown) {
    const parsed = typeof rawInput === "string"
      ? { reason: rawInput, returnTarget: "applicant" as const }
      : recordValue(rawInput);
    const reason = simpleText(parsed.reason);
    if (!reason) throw new BadRequestException("退回修改时请填写退回原因");
    const rawTarget = simpleText(parsed.returnTarget);
    const returnTarget: "applicant" | "cashier" = rawTarget === "cashier" ? "cashier" : "applicant";
    if (rawTarget && rawTarget !== "applicant" && rawTarget !== "cashier") {
      throw new BadRequestException("退回目标仅支持退回合同经办人或退回出纳");
    }

    const result = await this.prisma.$transaction(async tx => {
      const scope = await this.lockPendingReviewForDirector(tx, takeoverId, actor);
      const previousCashierId = scope.takeover.cashierFilledByUserId;
      const now = new Date();
      const updatedTakeover = await tx.contractTakeover.update({
        where: { id: scope.takeover.id },
        data: returnTarget === "cashier"
          ? {
              takeoverStatus: "pending_cashier",
              cashierFilledAt: null,
              historicalBalanceConfirmedByUserId: null,
              historicalBalanceConfirmedAt: null,
              financeReviewNote: null,
              reviewComment: reason
            }
          : {
              takeoverStatus: "needs_supplement",
              historicalPaidCents: 0n,
              historicalAdvancePaidCents: 0n,
              cashierFilledByUserId: null,
              cashierFilledAt: null,
              cashierNote: null,
              historicalBalanceConfirmedByUserId: null,
              historicalBalanceConfirmedAt: null,
              financeReviewNote: null,
              reviewComment: reason
            }
      });
      await this.audit.record(tx, {
        actorUserId: actor,
        action: "contract_takeover.simple.reject_review",
        businessType: "contract_takeover",
        businessId: scope.takeover.id,
        metadata: { reason, returnTarget }
      });
      let noticeQueued = false;
      if (this.independentNotices) {
        if (returnTarget === "cashier") {
          if (previousCashierId) {
            const rejectedQueued = await this.independentNotices.queueRejection(tx, {
              domain: "fund_ledger",
              reviewKind: "contract_simple_takeover_review",
              businessId: scope.takeover.id,
              recipientUserId: previousCashierId,
              actorUserId: actor,
              eventKey: `director_reject_cashier:${now.toISOString()}`
            });
            noticeQueued = noticeQueued || rejectedQueued;
          }
          const cashiers = await this.loadCashierReviewers(tx, scope.takeover.projectId);
          if (cashiers.length > 0) {
            const dutyQueued = await this.independentNotices.queueDuty(tx, {
              domain: "fund_ledger",
              reviewKind: "contract_simple_takeover_cashier",
              businessId: scope.takeover.id,
              recipientUserIds: cashiers.map(c => c.id),
              actorUserId: actor,
              eventKey: `director_return_cashier:${now.toISOString()}`,
              stage: "cashier"
            });
            noticeQueued = noticeQueued || dutyQueued;
          }
        } else {
          const applicantId = scope.takeover.submittedByUserId ?? scope.takeover.createdByUserId;
          if (applicantId) {
            noticeQueued = await this.independentNotices.queueRejection(tx, {
              domain: "contract",
              reviewKind: "contract_simple_takeover_review",
              businessId: scope.takeover.id,
              recipientUserId: applicantId,
              actorUserId: actor,
              eventKey: `director_reject_applicant:${now.toISOString()}`
            });
          }
        }
      }
      return {
        snapshot: await this.snapshot(tx, { ...scope, takeover: updatedTakeover }, actor),
        noticeQueued
      };
    });
    if (this.independentNotices && result.noticeQueued) {
      void this.independentNotices.afterCommit();
    }
    return result.snapshot;
  }

  async approveReview(
    takeoverId: string,
    actor: string,
    input: { password?: string; confirmationPassword?: string; selfReviewReason?: string } = {}
  ) {
    const confirmationPassword = extractConfirmationPassword(recordValue(input));
    let uploadedEvidenceFileId: string | null = null;
    let evidenceFileBound = false;
    if (await isActiveSuperAdmin(this.prisma, actor)) {
      throw new ForbiddenException("技术管理员账号不得审批或确认历史合同接管");
    }
    let verifiedAuth: { isSelfReview: boolean; metadata: { selfReview?: true; selfReviewReason?: string } } | null = null;
    let verifiedApplicantId: string | null = null;

    if (
      typeof this.prisma.contractTakeover?.findUnique === "function" &&
      typeof this.prisma.contract?.findUnique === "function" &&
      typeof this.files?.uploadPrivateFile === "function"
    ) {
      const preTakeover = await this.prisma.contractTakeover.findUnique({
        where: { id: takeoverId },
        select: {
          id: true,
          projectId: true,
          contractId: true,
          contractVersionId: true,
          createdByUserId: true,
          takeoverStatus: true,
          historicalSettledCents: true,
          historicalPaidCents: true,
          historicalAdvancePaidCents: true
        }
      });
      if (preTakeover) {
        const preRoles = await this.visibility.effectiveRoleKeys(actor, preTakeover.projectId);
        if (!canPerform("contract.archive.confirm", preRoles as never)) {
          throw new ForbiddenException("只有合同部主管可以复核历史合同接管");
        }
        if (preTakeover.takeoverStatus !== "pending_review") {
          throw new ConflictException("当前历史合同不在待复核状态，请刷新后核对");
        }
        verifiedAuth = await this.verifyConfirmationAuth(this.prisma, {
          actor,
          applicantUserId: preTakeover.createdByUserId,
          roles: preRoles,
          approvedRoleKey: "contract_director",
          confirmationPassword,
          selfReviewReason: input.selfReviewReason
        });
        verifiedApplicantId = preTakeover.createdByUserId;
        if (preTakeover.historicalSettledCents > 0n) {
          const [preContract, preVersion] = await Promise.all([
            this.prisma.contract.findUnique({
              where: { id: preTakeover.contractId },
              select: { contractTypeKey: true, code: true, temporaryCode: true }
            }),
            typeof this.prisma.contractVersion?.findUnique === "function" && preTakeover.contractVersionId
              ? this.prisma.contractVersion.findUnique({
                  where: { id: preTakeover.contractVersionId },
                  select: { draftData: true, signingSubjectType: true, settlementMode: true }
                })
              : Promise.resolve(null)
          ]);
          const preDraft = recordValue(preVersion?.draftData);
          const preSimpleForm = recordValue(preDraft[SIMPLE_FORM_KEY]);
          const preIsUpward =
            preVersion?.signingSubjectType === "upward" ||
            preDraft.relationship === "upward" ||
            preSimpleForm.contractRelationship === "upward";
          if (
            preContract &&
            (preVersion?.settlementMode
              ? isSettlementRequiredContract(preContract.contractTypeKey, preVersion.settlementMode)
              : SETTLEMENT_CONTRACT_TYPE_KEYS.has(preContract.contractTypeKey ?? ""))
          ) {
            const existingEvidence = typeof this.prisma.contractTakeoverSettlementEvidence?.findFirst === "function"
              ? await this.prisma.contractTakeoverSettlementEvidence.findFirst({
                  where: { takeoverId },
                  select: { id: true }
                })
              : null;
            if (!existingEvidence) {
              this.freeze.assertCanWrite("files");
              const pdfBuffer = await buildOpeningSettlementEvidencePdf({
                takeoverId,
                contractCode: preContract.code || preContract.temporaryCode || takeoverId.slice(0, 8),
                settledYuan: Number(preTakeover.historicalSettledCents) / 100,
                paidYuan: totalHistoricalPaidYuanFromTakeover(preTakeover),
                approvedAt: new Date(),
                isUpward: preIsUpward
              });
              const uploaded = await this.files.uploadPrivateFile({
                originalName: `历史期初结算确认依据-${takeoverId.slice(0, 8)}.pdf`,
                mimeType: "application/pdf",
                sizeBytes: pdfBuffer.length,
                uploadedByUserId: actor,
                buffer: pdfBuffer
              });
              uploadedEvidenceFileId = uploaded.id;
            }
          }
        }
      }
    }

    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await this.prisma.$transaction(async tx => {
            const { scope, roles } = await this.lockPendingReviewForDirectorWithRoles(tx, takeoverId, actor);
            const draft = recordValue(scope.version.draftData);
            const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
            const form = this.readForm(scope.contract, scope.version, draft);
            parseSignedDate(form.signDate);
            if (scope.takeover.signedAt && chinaDateOnly(scope.takeover.signedAt) > chinaDateOnly(new Date())) {
              throw new BadRequestException("历史合同签订日期不能晚于当前日期");
            }
            const notionBill = normalizeNotionBill(draft[NOTION_BILL_KEY], form.taxRatePercent);

            const rawTypeKey = meta.originalContractTypeKey || scope.contract.contractTypeKey || form.contractTypeKey;
            assertSupportedTakeoverScope({}, form, rawTypeKey);
            assertValidTaxRatesAndBillNumbers({}, draft[NOTION_BILL_KEY], form, notionBill);

            if (meta.signedScanIds.length < 1 || meta.signedScanIds.length > SIMPLE_TAKEOVER_SIGNED_SCAN_LIMIT) {
              throw new BadRequestException("请至少保留一份已签合同扫描件后再复核通过");
            }
            const isUncappedContract = form.amountNature === "uncapped";
            const amountCents = isUncappedContract ? 0n : yuanToExactCentsBigInt(form.amountYuan ?? 0);
            if (!isUncappedContract && amountCents <= 0n) {
              throw new BadRequestException("合同总金额必须大于 0");
            }

            const persistedTypeKey = toPersistedTakeoverContractTypeKey(
              rawTypeKey,
              form.contractRelationship
            );
            const isSettlementContract = SETTLEMENT_CONTRACT_TYPE_KEYS.has(persistedTypeKey);
            const isUpwardContract = form.contractRelationship === "upward";
            const openingSettledYuan = Number(scope.takeover.historicalSettledCents) / 100;
            const openingPaidYuan = totalHistoricalPaidYuanFromTakeover(scope.takeover);
            assertOpeningAmountsValid(
              persistedTypeKey,
              form.amountYuan,
              openingSettledYuan,
              openingPaidYuan,
              isUpwardContract
            );
            const reviewAuth =
              verifiedAuth && verifiedApplicantId === scope.takeover.createdByUserId
                ? verifiedAuth
                : await this.verifyConfirmationAuth(tx, {
                    actor,
                    applicantUserId: scope.takeover.createdByUserId,
                    roles,
                    approvedRoleKey: "contract_director",
                    confirmationPassword,
                    selfReviewReason: input.selfReviewReason
                  });
            verifiedAuth = reviewAuth;
            verifiedApplicantId = scope.takeover.createdByUserId;

            const approvedAt = new Date();
            const project = await tx.project.findUnique({
              where: { id: scope.contract.projectId },
              select: { id: true, operatingLedgerEffectiveDate: true, contractingMode: true }
            });
            await this.assertTakeoverRelationshipAllowed(
              tx,
              scope.contract.projectId,
              form.contractRelationship,
              project?.contractingMode
            );
            const activeConstructionEnterprise = await tx.projectAffiliateAssignment.findFirst({
              where: {
                projectId: scope.contract.projectId,
                endedAt: null,
                effectiveFrom: { lte: approvedAt }
              },
              orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
            });
            if (!activeConstructionEnterprise) {
              throw new BadRequestException("当前项目在生效日尚未配置有效的唯一施工企业，请先在项目经营配置中设置后再复核归档");
            }
            const effectiveOperatingLedgerDate =
              project?.operatingLedgerEffectiveDate ??
              (await autoActivateProjectOperatingLedgerIfReadyInTransaction(tx, {
                projectId: scope.contract.projectId,
                actorUserId: actor,
                audit: this.audit,
                triggerSource: "contract_simple_takeover_approve"
              }));

            const signingSubjectType = isUpwardContract
              ? "upward"
              : form.contractRelationship === "affiliate"
                ? "affiliate"
                : "our_company";
            // Option A (#682): PG16 sealed upward closure (`20261110090000` + `ContractVersion_upward_draft_source_check`)
            // reserves DB `signingSubjectType = "upward"` for V2 generated/direct-signed upward workflows.
            // Historical upward takeovers persist `signingSubjectType = "our_company"` (with null `affiliate*` columns to
            // satisfy `ContractVersion_signing_subject_check`) and freeze upward identity in `draftData.historicalTakeover`
            // + `draftData.relationship = "upward"` + `draftData.historicalUpwardAuthority`.
            const persistedSigningSubjectType = isUpwardContract ? "our_company" : signingSubjectType;
            const effectiveForm: SimpleContractForm = {
              ...form,
              partyA: { ...form.partyA },
              partyB: { ...form.partyB }
            };
            if (signingSubjectType === "affiliate" || signingSubjectType === "upward") {
              effectiveForm.partyA = {
                ...effectiveForm.partyA,
                name: activeConstructionEnterprise.affiliateNameSnapshot,
                companyId: activeConstructionEnterprise.businessPartyId,
                ...(activeConstructionEnterprise.affiliateCreditCodeSnapshot
                  ? { unifiedSocialCreditCode: activeConstructionEnterprise.affiliateCreditCodeSnapshot }
                  : {})
              };
            }

            const formalCode =
              simpleText(effectiveForm.contractNo) ||
              (await this.nextFormalCode(tx, signingSubjectType === "upward" ? "DS" : "HT"));
            await this.assertAvailableCode(tx, formalCode, scope.contract.id);
            effectiveForm.contractNo = formalCode;

            const { contractValues, versionValues, companySelection } = await this.draftValues(
              tx,
              scope.contract.projectId,
              effectiveForm,
              persistedTypeKey,
              approvedAt
            );

            if ((signingSubjectType === "our_company" || signingSubjectType === "upward") && !companySelection) {
              const activeParticipantsCount = await tx.projectParticipatingCompany.count({
                where: {
                  projectId: scope.contract.projectId,
                  effectiveFrom: { lte: approvedAt },
                  OR: [{ endedAt: null }, { endedAt: { gt: approvedAt } }]
                }
              });
              if (signingSubjectType === "upward") {
                if (activeParticipantsCount > 0) {
                  throw new BadRequestException("对上合同乙方必须为本项目有效参与公司，请退回并在第 1 步从项目参与公司中选择乙方后再复核归档");
                }
                throw new BadRequestException("当前项目尚未配置有效参与公司，请先在项目经营配置中添加参与公司后再复核对上合同");
              }
              if (activeParticipantsCount > 0) {
                throw new BadRequestException("表内合同甲方必须为本项目有效参与公司，请退回并在第 1 步从项目参与公司中选择甲方后再复核归档");
              }
              throw new BadRequestException("当前项目尚未配置有效参与公司，请先在项目经营配置中添加参与公司后再复核表内合同");
            }
            if (signingSubjectType === "our_company" && companySelection) {
              effectiveForm.partyA = {
                ...effectiveForm.partyA,
                companyId: companySelection.id,
                name: companySelection.name,
                ...(companySelection.unifiedSocialCreditCode
                  ? { unifiedSocialCreditCode: companySelection.unifiedSocialCreditCode }
                  : {})
              };
            }
            if (signingSubjectType === "upward" && companySelection) {
              effectiveForm.partyB = {
                ...effectiveForm.partyB,
                companyId: companySelection.id,
                name: companySelection.name,
                ...(companySelection.unifiedSocialCreditCode
                  ? { unifiedSocialCreditCode: companySelection.unifiedSocialCreditCode }
                  : {})
              };
            }

            const invoiceType = versionValues.invoiceType ?? "vat_special";
            const billRates = notionBillTaxRates(notionBill);
            const parsedFormRate = parseStrictTaxRate(effectiveForm.taxRatePercent, "合同税率");
            const effectiveRateNum = billRates.length === 1
              ? billRates[0]
              : (parsedFormRate ?? (billRates[0] ?? (invoiceType === "none" ? 0 : 13)));
            const defaultTaxRatePercent = new Prisma.Decimal(effectiveRateNum);
            const taxMode = billRates.length > 1 ? "multiple_rate" : "single_rate";
            const settlementMode = isSettlementContract ? "settlement_required" : "direct_payment";

            const updatedContract = await tx.contract.update({
              where: { id: scope.contract.id },
              data: {
                ...contractValues,
                companyEntityId:
                  signingSubjectType === "our_company" || signingSubjectType === "upward"
                    ? (companySelection?.id ?? null)
                    : null,
                companyEntityName:
                  signingSubjectType === "upward"
                    ? (companySelection?.name ?? effectiveForm.partyB.name ?? null)
                    : (effectiveForm.partyA.name || null),
                counterparty:
                  signingSubjectType === "upward"
                    ? (companySelection?.name ?? effectiveForm.partyB.name)
                    : effectiveForm.partyB.name,
                code: formalCode,
                temporaryCode: formalCode
              }
            });

            const syncedMeta: SimpleTakeoverMetadata = {
              ...meta,
              historicalSettledYuan: isSettlementContract ? openingSettledYuan : 0,
              historicalPaidYuan: openingPaidYuan,
              originalContractTypeKey: persistedTypeKey
            };

            const historicalUpwardAuthority =
              signingSubjectType === "upward" && companySelection
                ? {
                    affiliate: {
                      assignmentId: activeConstructionEnterprise.id,
                      businessPartyVersionId: activeConstructionEnterprise.businessPartyVersionId,
                      name: activeConstructionEnterprise.affiliateNameSnapshot,
                      ...(activeConstructionEnterprise.affiliateCreditCodeSnapshot
                        ? { creditCode: activeConstructionEnterprise.affiliateCreditCodeSnapshot }
                        : {})
                    },
                    companyEntityId: companySelection.id,
                    companyEntityVersionId: companySelection.versionId,
                    companyName: companySelection.name
                  }
                : undefined;

            const updatedVersion = await tx.contractVersion.update({
              where: { id: scope.version.id },
              data: {
                ...versionValues,
                status: "effective",
                effectiveAt: approvedAt,
                taxFactsFrozenAt: approvedAt,
                taxFactStatus: "confirmed",
                taxFactSource: "contract_document",
                invoiceType,
                defaultTaxRatePercent,
                taxMode,
                settlementMode,
                settlementModeSource: "backfill",
                settlementModeConfirmedByUserId: actor,
                settlementModeConfirmedAt: approvedAt,
                signingSubjectType: persistedSigningSubjectType,
                ...(persistedSigningSubjectType === "affiliate"
                  ? {
                      affiliateAssignmentId: activeConstructionEnterprise.id,
                      affiliateBusinessPartyVersionId: activeConstructionEnterprise.businessPartyVersionId,
                      affiliateNameSnapshot: activeConstructionEnterprise.affiliateNameSnapshot,
                      affiliateCreditCodeSnapshot: activeConstructionEnterprise.affiliateCreditCodeSnapshot,
                      companyEntityIdSnapshot: null,
                      companyEntityVersionId: null,
                      companyEntityNameSnapshot: null,
                      companyEntityCreditCodeSnapshot: null,
                      companyEntityRegisteredAddressSnapshot: null
                    }
                  : {
                      affiliateAssignmentId: null,
                      affiliateBusinessPartyVersionId: null,
                      affiliateNameSnapshot: null,
                      affiliateCreditCodeSnapshot: null,
                      ...(companySelection
                        ? {
                            companyEntityIdSnapshot: companySelection.id,
                            companyEntityVersionId: companySelection.versionId,
                            companyEntityNameSnapshot: companySelection.name,
                            companyEntityCreditCodeSnapshot: companySelection.unifiedSocialCreditCode,
                            companyEntityRegisteredAddressSnapshot: companySelection.registeredAddress
                          }
                        : {})
                    }),
                draftData: this.mergeDraft(
                  draft,
                  effectiveForm,
                  notionBill,
                  syncedMeta,
                  companySelection,
                  historicalUpwardAuthority ? { historicalUpwardAuthority } : undefined
                )
              }
            });

            // Redline: upward contracts (construction enterprise <-> our company) must NEVER auto-ingest into downstream BusinessParty.
            let autoIngestedPartyBVersionId: string | undefined;
            if (signingSubjectType !== "upward" && effectiveForm.partyB.name?.trim()) {
              const autoPartyB = await ensureDownstreamBusinessPartyInTransaction(
                tx,
                {
                  projectId: scope.takeover.projectId,
                  actorUserId: actor,
                  partyName: effectiveForm.partyB.name,
                  contractTypeKey: persistedTypeKey,
                  businessPartyVersionId: undefined,
                  contactName: effectiveForm.partyB.contactName,
                  contactPhone: effectiveForm.partyB.contactPhone,
                  bankName: effectiveForm.partyB.bankName,
                  bankAccountName: effectiveForm.partyB.bankAccountName,
                  bankAccountNo: effectiveForm.partyB.bankAccountNo,
                  sourceLabel: "合同业务自动建档（历史合同接管）",
                  sourceBusinessType: "contract_takeover",
                  sourceBusinessId: scope.takeover.id
                },
                this.audit
              );
              if (autoPartyB) {
                autoIngestedPartyBVersionId = autoPartyB.businessPartyVersionId;
              }
            }

            const syncedParties = await this.syncParties(
              tx,
              scope.version.id,
              effectiveForm,
              signingSubjectType === "affiliate" || signingSubjectType === "upward"
                ? activeConstructionEnterprise.businessPartyVersionId
                : undefined,
              autoIngestedPartyBVersionId
            );
            if (signingSubjectType !== "upward" && effectiveOperatingLedgerDate && !syncedParties.partyBVersionId) {
              throw new BadRequestException("当前项目已启用经营账，乙方单位必须关联已登记的受控往来单位主数据，请退回并在第 1 步从「搜索往来单位」中选择乙方后再复核归档");
            }

            // Freeze ContractBill & ContractBillRow (numericProtocolVersion: 2) for downstream settlement creation.
            await this.freezeContractBill(tx, scope.version.id, notionBill, effectiveRateNum);

            // Freeze PaymentTermsVersion. Stage 1B (#458): simple takeover persists generic
            // contracts as contractTypeKey="other" and creates ZERO PaymentTermsStage rows
            // for all contract types (text_agreement_v1 for direct-pay, 100% fallback for V1 settlement).
            const termsText = effectiveForm.paymentTermsText || "按合同约定付款";
            await tx.paymentTermsVersion.update({
              where: { id: scope.takeover.paymentTermsVersionId },
              data: { status: "effective", originalText: termsText }
            });

            // Archive all uploaded signed contract scan files into ContractArchiveFile (protocol v1).
            const scanObjects = await tx.fileObject.findMany({
              where: { id: { in: syncedMeta.signedScanIds } },
              select: { id: true }
            });
            if (scanObjects.length !== syncedMeta.signedScanIds.length) {
              throw new BadRequestException("部分已签合同扫描件已丢失，请重新上传后再复核");
            }
            for (const fileId of syncedMeta.signedScanIds) {
              await tx.contractArchiveFile.create({
                data: {
                  contractVersionId: scope.version.id,
                  fileId,
                  archiveProtocolVersion: 1,
                  uploadedByUserId: scope.takeover.createdByUserId,
                  confirmedByUserId: actor,
                  confirmedAt: approvedAt,
                  status: "confirmed"
                }
              });
            }

            // Aligned P0-6 opening balances (takeoverLevel: "A"):
            // - Generic contract: historicalSettledCents = 0, historicalPaidCents = totalPaid, historicalAdvancePaidCents = 0, no balance account.
            // - Settlement contract: normal = min(totalPaid, settled), excess = max(0, totalPaid - settled),
            //   historicalPaidCents = normal, historicalAdvancePaidCents = excess, balance account only when excess > 0.
            const historicalSettledCents = isSettlementContract
              ? BigInt(scope.takeover.historicalSettledCents)
              : 0n;
            const historicalPaidTotalCents =
              BigInt(scope.takeover.historicalPaidCents) +
              BigInt(scope.takeover.historicalAdvancePaidCents ?? 0n);
            const normalAllocatedCents = isSettlementContract
              ? (historicalPaidTotalCents < historicalSettledCents ? historicalPaidTotalCents : historicalSettledCents)
              : historicalPaidTotalCents;
            const excessAllocatedCents = isSettlementContract ? historicalPaidTotalCents - normalAllocatedCents : 0n;

            let historicalInitialSettlementId: string | null = null;
            if (isSettlementContract && historicalSettledCents > 0n) {
              const initialSettlementStatus = settlementStatusForNetPaid(
                normalAllocatedCents,
                historicalSettledCents
              );
              const settlement = await tx.settlement.create({
                data: {
                  projectId: scope.takeover.projectId,
                  contractId: scope.contract.id,
                  contractVersionId: scope.version.id,
                  paymentTermsVersionId: scope.takeover.paymentTermsVersionId,
                  code: `HT-OPEN-${scope.takeover.id}`,
                  periodLabel: "历史期初",
                  status: initialSettlementStatus,
                  amountCents: historicalSettledCents,
                  payableAmountCents: historicalSettledCents,
                  paidAmountCents: normalAllocatedCents,
                  sourceType: "historical_takeover",
                  sourceTakeoverId: scope.takeover.id,
                  isFinal: false
                },
                select: { id: true }
              });
              historicalInitialSettlementId = settlement.id;

              if (typeof tx.contractTakeoverSettlementEvidence?.findFirst === "function") {
                const existingEvidence = await tx.contractTakeoverSettlementEvidence.findFirst({
                  where: { takeoverId: scope.takeover.id },
                  select: { id: true }
                });
                if (!existingEvidence && uploadedEvidenceFileId) {
                  await tx.contractTakeoverSettlementEvidence.create({
                    data: {
                      takeoverId: scope.takeover.id,
                      fileId: uploadedEvidenceFileId,
                      displayOrder: 0,
                      createdByUserId: actor
                    }
                  });
                  evidenceFileBound = true;
                }
              }
            }

            if (signingSubjectType !== "upward" && isSettlementContract && excessAllocatedCents > 0n) {
              const account = await tx.contractTakeoverBalanceAccount.create({
                data: {
                  takeoverId: scope.takeover.id,
                  balanceType: "historical_advance",
                  openingCents: excessAllocatedCents,
                  balanceCents: excessAllocatedCents
                },
                select: { id: true }
              });
              await tx.contractTakeoverBalanceEntry.create({
                data: {
                  accountId: account.id,
                  entryKind: "opening",
                  amountCents: excessAllocatedCents,
                  settlementId: historicalInitialSettlementId,
                  idempotencyKey: `simple-takeover:${scope.takeover.id}:opening:historical_advance`,
                  createdByUserId: actor
                }
              });
            }

            const updatedTakeover = await tx.contractTakeover.update({
              where: { id: scope.takeover.id },
              data: {
                takeoverStatus: "confirmed",
                takeoverLevel: "A",
                confirmedByUserId: actor,
                confirmedAt: approvedAt,
                historicalSettledCents,
                historicalPaidCents: normalAllocatedCents,
                historicalAdvancePaidCents: excessAllocatedCents,
                historicalBalanceConfirmedByUserId: scope.takeover.historicalBalanceConfirmedByUserId ?? actor,
                historicalBalanceConfirmedAt: scope.takeover.historicalBalanceConfirmedAt ?? approvedAt,
                activatedByUserId: actor,
                activatedAt: approvedAt,
                activationIdempotencyKey: `simple-takeover:${scope.takeover.id}`,
                historicalInitialSettlementId,
                reviewComment: null
              }
            });

            await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
              tx,
              {
                projectId: scope.takeover.projectId,
                sourceType: "contract_version",
                sourceBusinessId: scope.version.id
              },
              actor
            );
            if (historicalInitialSettlementId) {
              await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
                tx,
                {
                  projectId: scope.takeover.projectId,
                  sourceType: "settlement",
                  sourceBusinessId: historicalInitialSettlementId
                },
                actor
              );
            }
            const shouldAppendSimpleOpeningPaid = isSettlementContract
              ? signingSubjectType === "upward"
                ? normalAllocatedCents > 0n && Boolean(historicalInitialSettlementId)
                : (normalAllocatedCents > 0n && Boolean(historicalInitialSettlementId)) ||
                  excessAllocatedCents > 0n
              : signingSubjectType !== "upward" && historicalPaidTotalCents > 0n;
            if (shouldAppendSimpleOpeningPaid) {
              await this.operatingSources.appendConfirmedSourceIfEnabledInTransaction(
                tx,
                {
                  projectId: scope.takeover.projectId,
                  sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
                  sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId(scope.takeover.id)
                },
                actor
              );
            }

            await this.audit.record(tx, {
              actorUserId: actor,
              action: "contract_takeover.simple.approve_review",
              businessType: "contract_takeover",
              businessId: scope.takeover.id,
              metadata: {
                contractId: updatedContract.id,
                contractVersionId: updatedVersion.id,
                formalCode,
                contractRelationship: effectiveForm.contractRelationship ?? "in_ledger",
                signingSubjectType: persistedSigningSubjectType,
                archivedScanCount: syncedMeta.signedScanIds.length,
                historicalSettledCents: historicalSettledCents.toString(),
                historicalPaidCents: normalAllocatedCents.toString(),
                historicalAdvancePaidCents: excessAllocatedCents.toString(),
                historicalPaidTotalCents: historicalPaidTotalCents.toString(),
                historicalInitialSettlementId,
                selfReviewed: reviewAuth.isSelfReview,
                ...(reviewAuth.isSelfReview ? { selfReviewReason: reviewAuth.metadata.selfReviewReason } : {})
              }
            });

            return this.snapshot(tx, { takeover: updatedTakeover, contract: updatedContract, version: updatedVersion }, actor);
          });
        } catch (error) {
          evidenceFileBound = false;
          if (!codeCollision(error) || attempt === 2) {
            if (codeCollision(error)) throw duplicateNumber();
            throw error;
          }
        }
      }
      throw duplicateNumber();
    } finally {
      if (uploadedEvidenceFileId && !evidenceFileBound && typeof this.files?.discardUnlinkedGeneratedFiles === "function") {
        await this.files.discardUnlinkedGeneratedFiles([uploadedEvidenceFileId], actor);
      }
    }
  }

  private async freezeContractBill(
    tx: Tx,
    contractVersionId: string,
    notionBill: NotionBillDocument,
    defaultTaxRate: number
  ) {
    const oldBills = await tx.contractBill.findMany({ where: { contractVersionId }, select: { id: true } });
    if (oldBills.length) {
      await tx.contractBillRow.deleteMany({ where: { contractBillId: { in: oldBills.map(b => b.id) } } });
      await tx.contractBill.deleteMany({ where: { id: { in: oldBills.map(b => b.id) } } });
    }

    const colByKey = new Map(notionBill.columns.filter(c => c.systemKey).map(c => [c.systemKey!, c.id]));
    const meaningfulRows = notionBill.rows.filter(row => {
      const name = simpleText(row.cells[colByKey.get("name") ?? "name"]);
      const qty = readNumericCell(row.cells[colByKey.get("quantity") ?? "quantity"]);
      const inclPrice = readNumericCell(row.cells[colByKey.get("unitPriceInclTax") ?? "unitPriceInclTax"]);
      const exclPrice = readNumericCell(row.cells[colByKey.get("unitPriceExclTax") ?? "unitPriceExclTax"]);
      return Boolean(name) || hasBillPrice(row) || qty !== undefined || inclPrice !== undefined || exclPrice !== undefined;
    });
    if (!meaningfulRows.length) return;

    const one = new Prisma.Decimal(1);
    const hundred = new Prisma.Decimal(100);
    const preparedRows = meaningfulRows.map((row: NotionBillRow, index: number) => {
      const itemName = simpleText(row.cells[colByKey.get("name") ?? "name"]) || `清单项 ${index + 1}`;
      const specification = simpleText(row.cells[colByKey.get("spec") ?? "spec"]) || null;
      const unit = simpleText(row.cells[colByKey.get("unit") ?? "unit"]) || "项";
      const qtyNum = readNumericCell(row.cells[colByKey.get("quantity") ?? "quantity"]);
      const inclPriceNum = readNumericCell(row.cells[colByKey.get("unitPriceInclTax") ?? "unitPriceInclTax"]);
      const exclPriceNum = readNumericCell(row.cells[colByKey.get("unitPriceExclTax") ?? "unitPriceExclTax"]);
      const rowRateNum = parseStrictTaxRate(row.cells[colByKey.get("taxRate") ?? "taxRate"], "清单行税率");
      const effectiveRate = rowRateNum ?? parseStrictTaxRate(defaultTaxRate, "合同税率") ?? 0;
      const inclAmountNum = readNumericCell(row.cells[colByKey.get("amountInclTax") ?? "amountInclTax"]);

      const taxRateDec = new Prisma.Decimal(effectiveRate).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
      const rateFactor = one.plus(taxRateDec.div(hundred));

      const quantityDec = qtyNum !== undefined && qtyNum > 0
        ? new Prisma.Decimal(qtyNum).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : null;
      const unitPriceDec = inclPriceNum !== undefined && inclPriceNum >= 0
        ? new Prisma.Decimal(inclPriceNum).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : (exclPriceNum !== undefined && exclPriceNum >= 0
            ? new Prisma.Decimal(exclPriceNum).mul(rateFactor).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
            : null);
      const taxExclusiveUnitPriceDec = unitPriceDec !== null
        ? unitPriceDec.div(rateFactor).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : null;

      const formulaInclYuan = quantityDec !== null && unitPriceDec !== null
        ? quantityDec.mul(unitPriceDec).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : null;
      const manualInclYuan = inclAmountNum !== undefined && inclAmountNum >= 0
        ? new Prisma.Decimal(inclAmountNum).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : null;
      const usesManualAmount = Boolean(row.amountManual && manualInclYuan !== null && (!formulaInclYuan || !formulaInclYuan.eq(manualInclYuan))) ||
        (formulaInclYuan === null && manualInclYuan !== null);

      const taxInclusiveAmountYuan = usesManualAmount ? manualInclYuan : formulaInclYuan;
      const taxExclusiveAmountYuan = taxInclusiveAmountYuan !== null
        ? taxInclusiveAmountYuan.div(rateFactor).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : null;
      const taxAmountYuan = taxInclusiveAmountYuan !== null && taxExclusiveAmountYuan !== null
        ? taxInclusiveAmountYuan.minus(taxExclusiveAmountYuan).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : null;

      const taxInclusiveAmountCents = taxInclusiveAmountYuan !== null
        ? BigInt(taxInclusiveAmountYuan.mul(hundred).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toFixed(0))
        : null;
      const taxExclusiveAmountCents = taxExclusiveAmountYuan !== null
        ? BigInt(taxExclusiveAmountYuan.mul(hundred).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toFixed(0))
        : null;
      const taxAmountCents = taxInclusiveAmountCents !== null && taxExclusiveAmountCents !== null
        ? taxInclusiveAmountCents - taxExclusiveAmountCents
        : null;

      const confirmedPricing = unitPriceDec !== null;
      const numericSource = usesManualAmount ? "legacy_cents" : "decimal_input";
      const numericReviewStatus = usesManualAmount ? "not_assessed" : "verified";

      return {
        rowKey: row.id || `row-${index + 1}`,
        sortOrder: index + 1,
        itemCode: `ITEM-${String(index + 1).padStart(3, "0")}`,
        itemName,
        specification,
        unit,
        quantity: quantityDec,
        unitPrice: unitPriceDec,
        taxExclusiveUnitPrice: taxExclusiveUnitPriceDec,
        taxRate: taxRateDec,
        taxRateSource: rowRateNum !== undefined && rowRateNum !== defaultTaxRate ? "row_override" : "version_default",
        pricingFactStatus: confirmedPricing ? "confirmed" : "unconfirmed",
        precisionPolicy: "four_decimal",
        numericProtocolVersion: 2,
        numericSource,
        numericReviewStatus,
        taxInclusiveAmountYuan,
        taxExclusiveAmountYuan,
        taxAmountYuan,
        taxInclusiveAmountCents,
        taxExclusiveAmountCents,
        taxAmountCents,
        isProvisional: false,
        settlementBasis: null,
        customData: {
          historicalTakeover: true,
          simpleTakeover: true,
          note: simpleText(row.cells[colByKey.get("remark") ?? "remark"])
        } as Prisma.InputJsonValue
      };
    });

    const totals = preparedRows.reduce(
      (sum, row) => ({
        taxInclusiveAmountYuan: sum.taxInclusiveAmountYuan.plus(row.taxInclusiveAmountYuan ?? 0),
        taxExclusiveAmountYuan: sum.taxExclusiveAmountYuan.plus(row.taxExclusiveAmountYuan ?? 0),
        taxInclusiveAmountCents: sum.taxInclusiveAmountCents + (row.taxInclusiveAmountCents ?? 0n),
        taxExclusiveAmountCents: sum.taxExclusiveAmountCents + (row.taxExclusiveAmountCents ?? 0n)
      }),
      {
        taxInclusiveAmountYuan: new Prisma.Decimal("0.0000"),
        taxExclusiveAmountYuan: new Prisma.Decimal("0.0000"),
        taxInclusiveAmountCents: 0n,
        taxExclusiveAmountCents: 0n
      }
    );
    const billTaxInclusiveYuan = totals.taxInclusiveAmountYuan.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    const billTaxExclusiveYuan = totals.taxExclusiveAmountYuan.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    const billTaxAmountYuan = billTaxInclusiveYuan.minus(billTaxExclusiveYuan).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

    const bill = await tx.contractBill.create({
      data: {
        contractVersionId,
        billKey: "main",
        name: "合同清单",
        amountRole: "included",
        pricingMode: "tax_inclusive",
        quantityScale: 4,
        unitPriceScale: 4,
        numericProtocolVersion: 2,
        taxInclusiveAmountYuan: billTaxInclusiveYuan,
        taxExclusiveAmountYuan: billTaxExclusiveYuan,
        taxAmountYuan: billTaxAmountYuan,
        taxInclusiveAmountCents: totals.taxInclusiveAmountCents,
        taxExclusiveAmountCents: totals.taxExclusiveAmountCents,
        taxAmountCents: totals.taxInclusiveAmountCents - totals.taxExclusiveAmountCents,
        schemaSnapshot: {
          historicalTakeover: true,
          simpleTakeover: true,
          columns: ["itemCode", "itemName", "specification", "unit", "quantity", "unitPrice", "taxRate"]
        } as Prisma.InputJsonValue
      }
    });

    await tx.contractBillRow.createMany({
      data: preparedRows.map(row => ({
        ...row,
        contractBillId: bill.id
      }))
    });
  }

  private async loadScope(tx: Tx, takeoverId: string): Promise<TakeoverScope> {
    const takeover = await tx.contractTakeover.findUnique({ where: { id: takeoverId } });
    if (!takeover) throw new NotFoundException("未找到该历史合同接管记录");
    const [contract, version] = await Promise.all([
      tx.contract.findUnique({ where: { id: takeover.contractId } }),
      tx.contractVersion.findUnique({ where: { id: takeover.contractVersionId } })
    ]);
    if (!contract || !version) throw new NotFoundException("历史合同关联版本不完整，请联系管理员");
    const draft = recordValue(version.draftData);
    const meta = recordValue(draft[SIMPLE_TAKEOVER_KEY]);
    if (meta.entry !== "simple_takeover") {
      throw new NotFoundException("该记录不属于极简历史合同接管流程，请在原历史接管页面办理");
    }
    return { takeover, contract, version };
  }

  private async verifyConfirmationAuth(
    persistence: PrismaService | Tx,
    input: {
      actor: string;
      applicantUserId: string;
      roles: readonly string[];
      approvedRoleKey: RoleKey;
      confirmationPassword?: unknown;
      selfReviewReason?: unknown;
    }
  ) {
    const confirmationPassword = typeof input.confirmationPassword === "string"
      ? input.confirmationPassword
      : "";
    const selfReviewReason = typeof input.selfReviewReason === "string"
      ? input.selfReviewReason
      : undefined;
    const isSelfReview = input.applicantUserId === input.actor;
    if (isSelfReview) {
      return confirmApprovalSelfReview({
        applicantUserId: input.applicantUserId,
        actorUserId: input.actor,
        actorRoleKeys: input.roles as RoleKey[],
        approvedRoleKey: input.approvedRoleKey,
        representedUserId: input.actor,
        viaAssignment: false,
        selfReviewReason,
        confirmationPassword,
        confirmPassword: async (password) => {
          if (!this.auth || typeof this.auth.confirmPassword !== "function") {
            throw new ServiceUnavailableException("身份确认服务暂不可用，请稍后重试");
          }
          await this.auth.confirmPassword(input.actor, password, persistence as Tx);
        }
      });
    }
    if (!confirmationPassword.trim()) {
      throw new BadRequestException("确认前请输入当前登录密码完成二次确认");
    }
    if (!this.auth || typeof this.auth.confirmPassword !== "function") {
      throw new ServiceUnavailableException("身份确认服务暂不可用，请稍后重试");
    }
    await this.auth.confirmPassword(input.actor, confirmationPassword, persistence as Tx);
    return { isSelfReview: false as const, metadata: {} as { selfReview?: true; selfReviewReason?: string } };
  }

  private async lockEditable(tx: Tx, takeoverId: string, actor: string): Promise<TakeoverScope> {
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "ContractTakeover" WHERE id = ${takeoverId} FOR UPDATE`);
    const scope = await this.loadScope(tx, takeoverId);
    if (await isActiveSuperAdmin(tx, actor)) {
      throw new ForbiddenException("技术管理员账号不得编辑或提交历史合同接管");
    }
    const roles = await this.visibility.effectiveRoleKeys(actor, scope.takeover.projectId);
    if (!canPerform("contract.create", roles as never)) {
      throw new ForbiddenException("只有具备项目权限的合同经办人可以编辑历史合同接管草稿");
    }
    if (scope.takeover.createdByUserId !== actor) {
      throw new ForbiddenException("只有当前历史合同经办人可以编辑草稿");
    }
    if (!EDITABLE_TAKEOVER_STATUSES.has(scope.takeover.takeoverStatus)) {
      throw new ConflictException("当前历史合同接管状态已提交复核或已归档，不能继续修改");
    }
    return scope;
  }

  private async lockPendingCashierForCashierWithRoles(
    tx: Tx,
    takeoverId: string,
    actor: string
  ): Promise<{ scope: TakeoverScope; roles: string[] }> {
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "ContractTakeover" WHERE id = ${takeoverId} FOR UPDATE`);
    const scope = await this.loadScope(tx, takeoverId);
    if (await isActiveSuperAdmin(tx, actor)) {
      throw new ForbiddenException("技术管理员账号不得办理或审批历史合同接管");
    }
    const roles = await this.visibility.effectiveRoleKeys(actor, scope.takeover.projectId);
    if (!canPerform("contract.takeover.cashier.submit", roles as never)) {
      throw new ForbiddenException("只有出纳（财务专员）可以填写历史合同期初已付/已收金额");
    }
    if (scope.takeover.takeoverStatus !== "pending_cashier" && scope.takeover.takeoverStatus !== "pending_finance") {
      throw new ConflictException("当前历史合同不在待出纳填写期初已付状态，请刷新后核对");
    }
    return { scope, roles };
  }

  private async lockPendingFinanceReviewForDirectorWithRoles(
    tx: Tx,
    takeoverId: string,
    actor: string
  ): Promise<{ scope: TakeoverScope; roles: string[] }> {
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "ContractTakeover" WHERE id = ${takeoverId} FOR UPDATE`);
    const scope = await this.loadScope(tx, takeoverId);
    if (await isActiveSuperAdmin(tx, actor)) {
      throw new ForbiddenException("技术管理员账号不得办理或审批历史合同接管");
    }
    const roles = await this.visibility.effectiveRoleKeys(actor, scope.takeover.projectId);
    if (!canPerform("contract.takeover.finance_facts.confirm", roles as never)) {
      throw new ForbiddenException("只有财务主管可以审批复核历史合同期初金额");
    }
    if (scope.takeover.takeoverStatus !== "pending_finance_review") {
      throw new ConflictException("当前历史合同不在待财务主管复核状态，请刷新后核对");
    }
    return { scope, roles };
  }

  private async lockPendingReviewForDirectorWithRoles(
    tx: Tx,
    takeoverId: string,
    actor: string
  ): Promise<{ scope: TakeoverScope; roles: string[] }> {
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "ContractTakeover" WHERE id = ${takeoverId} FOR UPDATE`);
    const scope = await this.loadScope(tx, takeoverId);
    if (await isActiveSuperAdmin(tx, actor)) {
      throw new ForbiddenException("技术管理员账号不得审批或确认历史合同接管");
    }
    const roles = await this.visibility.effectiveRoleKeys(actor, scope.takeover.projectId);
    if (!canPerform("contract.archive.confirm", roles as never)) {
      throw new ForbiddenException("只有合同部主管可以复核历史合同接管");
    }
    if (scope.takeover.takeoverStatus !== "pending_review") {
      throw new ConflictException("当前历史合同不在待复核状态，请刷新后核对");
    }
    return { scope, roles };
  }

  private async lockPendingReviewForDirector(tx: Tx, takeoverId: string, actor: string): Promise<TakeoverScope> {
    return (await this.lockPendingReviewForDirectorWithRoles(tx, takeoverId, actor)).scope;
  }

  private async assertCanRead(
    projectId: string,
    actor: string,
    takeover?: Pick<
      ContractTakeover,
      "takeoverStatus" | "createdByUserId" | "submittedByUserId" | "cashierFilledByUserId" | "historicalBalanceConfirmedByUserId" | "confirmedByUserId"
    >
  ) {
    if (
      takeover &&
      !canReadDraftRecord({
        status: takeover.takeoverStatus,
        actorUserId: actor,
        ownerUserIds: [takeover.createdByUserId]
      })
    ) {
      throw new ForbiddenException("当前账号无权查看他人历史合同接管草稿");
    }
    if (takeover && isTakeoverChainParticipant(takeover, actor)) {
      return;
    }
    const [roles, isSuperAdmin] = await Promise.all([
      this.visibility.effectiveRoleKeys(actor, projectId),
      isActiveSuperAdmin(this.prisma, actor)
    ]);
    if (
      !isSuperAdmin &&
      !roles.some(role => (HISTORICAL_CONTRACT_TAKEOVER_READ_ROLE_KEYS as readonly string[]).includes(role))
    ) {
      throw new ForbiddenException("当前账号无权查看该项目历史合同接管记录");
    }
  }

  private readForm(contract: Contract, version: ContractVersion, draft: Record<string, unknown>): SimpleContractForm {
    const invoiceByCode: Record<string, string> = {
      vat_special: "增值税专用发票",
      vat_general: "增值税普通发票",
      none: "无票"
    };
    const inferredRelationship: SimpleContractForm["contractRelationship"] =
      version.signingSubjectType === "upward" || draft.relationship === "upward"
        ? "upward"
        : version.signingSubjectType === "affiliate" || draft.relationship === "outside"
          ? "affiliate"
          : "in_ledger";
    const mappedTypeKey = toSimpleFormContractTypeKey(
      contract.contractTypeKey,
      version.settlementMode,
      inferredRelationship
    );
    const fallbackPartyAName =
      inferredRelationship === "affiliate" || inferredRelationship === "upward"
        ? (version.affiliateNameSnapshot ?? contract.companyEntityName ?? "")
        : (contract.companyEntityName ?? version.companyEntityNameSnapshot ?? "");
    const isUncappedVersion =
      version.amountLimitType === "unlimited" || version.amountLimitType === "uncapped";
    const storedForm = recordValue(draft[SIMPLE_FORM_KEY]);
    const storedRawType = typeof storedForm.contractTypeKey === "string" ? storedForm.contractTypeKey.trim() : "";
    const storedFormResolved =
      storedRawType === "generic" || storedRawType === "generic_contract" || storedRawType === "other"
        ? {
            ...storedForm,
            contractTypeKey: toSimpleFormContractTypeKey(
              storedRawType,
              version.settlementMode,
              inferredRelationship
            )
          }
        : storedForm;
    return normalizeSimpleForm(storedFormResolved, normalizeSimpleForm({
      contractName: contract.name,
      contractNo: contract.code ?? "",
      contractTypeKey: mappedTypeKey,
      contractRelationship: inferredRelationship,
      ...(isUncappedVersion ? { amountNature: "uncapped" as const } : {}),
      partyA: { name: fallbackPartyAName },
      partyB: { name: contract.counterparty },
      amountYuan: isUncappedVersion ? null : (version.amountYuan ? Number(version.amountYuan) : Number(version.amountCents) / 100),
      invoiceType: version.invoiceType ? (invoiceByCode[version.invoiceType] ?? "") : "",
      taxRatePercent: version.defaultTaxRatePercent?.toString() ?? "",
      paymentTermsText: normalizePaymentAgreementText(version.paymentAgreementText) ?? ""
    }));
  }

  private async defaultParticipatingCompany(tx: Tx, projectId: string) {
    const now = new Date();
    const participant = await tx.projectParticipatingCompany.findFirst({
      where: {
        projectId,
        effectiveFrom: { lte: now },
        OR: [{ endedAt: null }, { endedAt: { gt: now } }]
      },
      orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
    });
    if (participant) return { name: participant.companyNameSnapshot, companyId: participant.companyEntityId };
    return { name: "" };
  }

  private async assertTakeoverRelationshipAllowed(
    tx: Tx,
    projectId: string,
    relationship: SimpleContractForm["contractRelationship"] | undefined,
    knownContractingMode?: string | null
  ) {
    if (relationship !== "affiliate" && relationship !== "upward") {
      return;
    }
    let contractingMode = knownContractingMode;
    if (contractingMode === undefined && typeof tx.project?.findUnique === "function") {
      const project = await tx.project.findUnique({
        where: { id: projectId },
        select: { contractingMode: true }
      });
      contractingMode = project?.contractingMode;
    }
    if (contractingMode === "self_operated") {
      throw new BadRequestException("自营总包项目无外部施工企业，不支持表外或对上合同接管");
    }
  }

  private async defaultPartyA(tx: Tx, projectId: string, relationship: SimpleContractForm["contractRelationship"]) {
    const now = new Date();
    if (relationship === "affiliate" || relationship === "upward") {
      const assignments = await tx.projectAffiliateAssignment.findMany({
        where: { projectId, assignmentKind: "external_affiliate", endedAt: null, effectiveFrom: { lte: now } },
        take: 2
      });
      if (assignments.length === 1) {
        return { name: assignments[0].affiliateNameSnapshot, companyId: assignments[0].businessPartyId };
      }
      return { name: "" };
    }
    return this.defaultParticipatingCompany(tx, projectId);
  }

  private async draftValues(
    tx: Tx,
    projectId: string,
    form: SimpleContractForm,
    persistedTypeKey: string,
    asOf: Date = new Date()
  ) {
    let member = null;
    const companyParty =
      form.contractRelationship === "upward"
        ? form.partyB
        : form.contractRelationship !== "affiliate"
          ? form.partyA
          : null;
    if (companyParty && (companyParty.companyId || companyParty.name)) {
      if (companyParty.companyId) {
        member = await tx.projectParticipatingCompany.findFirst({
          where: {
            projectId,
            companyEntityId: companyParty.companyId,
            effectiveFrom: { lte: asOf },
            OR: [{ endedAt: null }, { endedAt: { gt: asOf } }]
          },
          orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
        });
      }
      if (!member && companyParty.name) {
        member = await tx.projectParticipatingCompany.findFirst({
          where: {
            projectId,
            companyNameSnapshot: companyParty.name,
            effectiveFrom: { lte: asOf },
            OR: [{ endedAt: null }, { endedAt: { gt: asOf } }]
          },
          orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }]
        });
      }
    }
    const company = member
      ? await tx.companyEntity.findUnique({ where: { id: member.companyEntityId } })
      : null;
    const companyVersion = company?.isActive
      ? await tx.companyEntityVersion.findUnique({
          where: { companyEntityId_versionNo: { companyEntityId: company.id, versionNo: company.currentVersionNo } }
        })
      : null;
    const companySelection = companyVersion
      ? {
          id: companyVersion.companyEntityId,
          versionId: companyVersion.id,
          versionNo: companyVersion.versionNo,
          name: companyVersion.name,
          unifiedSocialCreditCode: companyVersion.unifiedSocialCreditCode,
          registeredAddress: companyVersion.registeredAddress
        }
      : null;

    const parsedRate = parseStrictTaxRate(form.taxRatePercent, "合同税率");
    const isUncapped = form.amountNature === "uncapped";
    const amountCents =
      isUncapped || form.amountYuan == null
        ? 0n
        : yuanToExactCentsBigInt(form.amountYuan);
    return {
      contractValues: {
        name: form.contractName,
        contractTypeKey: persistedTypeKey,
        counterparty:
          form.contractRelationship === "upward"
            ? (companySelection?.name ?? form.partyB.name)
            : form.partyB.name,
        companyEntityId: companySelection?.id ?? null,
        companyEntityName:
          form.contractRelationship === "upward"
            ? ((companySelection?.name ?? form.partyB.name) || null)
            : ((companySelection?.name ?? form.partyA.name) || null)
      },
      versionValues: {
        numericProtocolVersion: 2,
        amountLimitType: isUncapped ? "unlimited" : "capped",
        pricingNature: isUncapped ? "framework" : "fixed_total",
        amountCents,
        amountYuan:
          isUncapped || form.amountYuan === null
            ? null
            : new Prisma.Decimal(amountCents.toString()).div(100),
        defaultTaxRatePercent: parsedRate !== undefined ? new Prisma.Decimal(parsedRate) : null,
        invoiceType: mapInvoiceType(form.invoiceType),
        paymentAgreementText: normalizePaymentAgreementText(form.paymentTermsText) ?? "按合同约定付款"
      },
      companySelection
    };
  }

  private mergeDraft(
    draft: Record<string, unknown>,
    form: SimpleContractForm,
    bill: NotionBillDocument,
    meta: SimpleTakeoverMetadata,
    companySelection: unknown,
    extraFields?: Record<string, unknown>
  ) {
    const relationship =
      form.contractRelationship === "upward"
        ? "upward"
        : form.contractRelationship === "affiliate"
          ? "outside"
          : "inside";
    return {
      ...draft,
      ...(extraFields ?? {}),
      historicalTakeover: true,
      relationship,
      [SIMPLE_FORM_KEY]: form,
      [NOTION_BILL_KEY]: bill,
      [SIMPLE_TAKEOVER_KEY]: meta,
      contractName: form.contractName,
      companyEntitySelection: companySelection,
      contractBasics: {
        ...recordValue(draft.contractBasics),
        businessType: form.contractTypeKey,
        relationship
      }
    } as unknown as Prisma.InputJsonObject;
  }

  private async resolveBusinessPartyVersionId(
    tx: Tx,
    party: SimpleContractForm["partyA"]
  ): Promise<string | null> {
    if (!party.name && !party.companyId) return null;
    if (
      typeof tx.businessParty?.findFirst !== "function" ||
      typeof tx.businessPartyVersion?.findFirst !== "function"
    ) {
      return null;
    }
    let bp = party.companyId
      ? await tx.businessParty.findFirst({
          where: { id: party.companyId, status: "active" },
          select: { id: true, name: true }
        })
      : null;
    if (bp && party.name && bp.name !== party.name) {
      bp = null;
    }
    if (!bp && party.name) {
      bp = await tx.businessParty.findFirst({
        where: { normalizedName: party.name, status: "active" },
        select: { id: true, name: true }
      });
    }
    if (!bp) return null;
    const latestVersion = await tx.businessPartyVersion.findFirst({
      where: { businessPartyId: bp.id },
      orderBy: { versionNo: "desc" },
      select: { id: true }
    });
    return latestVersion?.id ?? null;
  }

  private async syncParties(
    tx: Tx,
    versionId: string,
    form: SimpleContractForm,
    affiliatePartyAVersionId?: string,
    resolvedPartyBVersionId?: string
  ): Promise<{ partyAVersionId: string | null; partyBVersionId: string | null }> {
    let partyAVersionId: string | null = null;
    let partyBVersionId: string | null = null;
    for (const [roleKey, party] of [["party_a", form.partyA], ["party_b", form.partyB]] as const) {
      const where = { contractVersionId: versionId, roleKey, displayOrder: 0 };
      const existing = await tx.contractPartySnapshot.findUnique({ where: { contractVersionId_roleKey_displayOrder: where } });
      if (!party.name && !existing) continue;
      const sameParty = existing && recordValue(existing.snapshot).name === party.name;
      const resolvedVersionId = roleKey === "party_a"
        ? (affiliatePartyAVersionId ??
            (form.contractRelationship === "affiliate" || form.contractRelationship === "upward"
              ? await this.resolveBusinessPartyVersionId(tx, party)
              : null))
        : (form.contractRelationship === "upward"
            ? null
            : (resolvedPartyBVersionId ?? await this.resolveBusinessPartyVersionId(tx, party)));
      const nextVersionId = resolvedVersionId ?? (sameParty ? existing?.businessPartyVersionId ?? null : null);
      if (roleKey === "party_a") partyAVersionId = nextVersionId;
      else partyBVersionId = nextVersionId;
      const snapshot = {
        ...(sameParty ? recordValue(existing.snapshot) : {}),
        ...party,
        contactName: party.contactName ?? "",
        contactPhone: party.contactPhone ?? "",
        bankName: party.bankName ?? "",
        bankAccountName: party.bankAccountName ?? "",
        bankAccountNo: party.bankAccountNo ?? "",
        openingBank: party.bankName ?? "",
        bankAccount: party.bankAccountNo ?? ""
      } as Prisma.InputJsonObject;
      await tx.contractPartySnapshot.upsert({
        where: { contractVersionId_roleKey_displayOrder: where },
        create: { ...where, businessPartyVersionId: nextVersionId, snapshot },
        update: { snapshot, businessPartyVersionId: nextVersionId }
      });
    }
    return { partyAVersionId, partyBVersionId };
  }

  private async assertAvailableCode(tx: Tx, code: string, contractId?: string) {
    const existing = await tx.contract.findFirst({
      where: {
        OR: [{ code }, { temporaryCode: code }],
        ...(contractId ? { id: { not: contractId } } : {})
      },
      select: { id: true }
    });
    if (existing) throw duplicateNumber();
    await assertFormalContractCodeNotTombstoned(tx, code);
  }

  private async nextFormalCode(tx: Tx, codePrefix: "HT" | "DS" = "HT") {
    const prefix = `${codePrefix}-${chinaDateOnly(new Date()).slice(0, 4)}-`;
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${prefix})::bigint)`);
    const [used, reserved, externalApps, upwardContracts] = await Promise.all([
      tx.contract.findMany({
        where: { OR: [{ code: { startsWith: prefix } }, { temporaryCode: { startsWith: prefix } }] },
        select: { code: true, temporaryCode: true }
      }),
      tx.contractNumberTombstone.findMany({ where: { formalCode: { startsWith: prefix } }, select: { formalCode: true } }),
      codePrefix === "DS" && typeof tx.externalContractApplication?.findMany === "function"
        ? tx.externalContractApplication.findMany({
            where: { applicationCode: { startsWith: prefix } },
            select: { applicationCode: true }
          })
        : Promise.resolve([]),
      codePrefix === "DS" && typeof tx.projectAffiliateCompanyContract?.findMany === "function"
        ? tx.projectAffiliateCompanyContract.findMany({
            where: { contractReference: { startsWith: prefix } },
            select: { contractReference: true }
          })
        : Promise.resolve([])
    ]);
    const numbers = [
      ...used.flatMap(item => [item.code, item.temporaryCode]),
      ...reserved.map(item => item.formalCode),
      ...externalApps.map(item => item.applicationCode),
      ...upwardContracts.map(item => item.contractReference)
    ];
    const max = numbers.reduce((largest, code) => {
      const suffix = code?.slice(prefix.length) ?? "";
      const num = /^\d{3,9}$/u.test(suffix) ? Number(suffix) : 0;
      return Math.max(largest, num);
    }, 0);
    return `${prefix}${String(max + 1).padStart(3, "0")}`;
  }

  private async loadUsersByRoles(tx: Tx, projectId: string, roleKeys: readonly string[]) {
    const positions = await tx.position.findMany({
      where: { key: { in: [...roleKeys] } },
      select: { id: true }
    });
    const [assignments, projectMembers] = await Promise.all([
      positions.length
        ? tx.userPosition.findMany({
            where: {
              positionId: { in: positions.map(p => p.id) },
              OR: [{ projectId: null }, { projectId }]
            },
            select: { userId: true }
          })
        : Promise.resolve([]),
      typeof tx.projectMember?.findMany === "function"
        ? tx.projectMember.findMany({
            where: { projectId, positionKey: { in: [...roleKeys] } },
            select: { userId: true }
          })
        : Promise.resolve([])
    ]);
    const userIds = Array.from(
      new Set([...assignments.map(a => a.userId), ...projectMembers.map(m => m.userId)])
    );
    if (!userIds.length) return [];
    return tx.user.findMany({
      where: { id: { in: userIds }, isActive: true },
      select: { id: true, name: true, phone: true }
    });
  }

  private async loadCashierReviewers(tx: Tx, projectId: string) {
    return this.loadUsersByRoles(tx, projectId, ["finance_staff"]);
  }

  private async loadFinanceDirectors(tx: Tx, projectId: string) {
    return this.loadUsersByRoles(tx, projectId, ["finance_director"]);
  }

  private async loadContractDirectors(tx: Tx) {
    const position = await tx.position.findUnique({ where: { key: "contract_director" }, select: { id: true } });
    if (!position) return [];
    const assignments = await tx.userPosition.findMany({
      where: { positionId: position.id, projectId: null },
      select: { userId: true }
    });
    if (!assignments.length) return [];
    return tx.user.findMany({
      where: { id: { in: Array.from(new Set(assignments.map(a => a.userId))) }, isActive: true },
      select: { id: true, name: true, phone: true }
    });
  }

  private async snapshot(tx: Tx, { takeover, contract, version }: TakeoverScope, actor: string) {
    const draft = recordValue(version.draftData);
    const meta = normalizeSimpleTakeoverMetadata(draft[SIMPLE_TAKEOVER_KEY]);
    const form = this.readForm(contract, version, draft);
    const notionBill = normalizeNotionBill(draft[NOTION_BILL_KEY], form.taxRatePercent);
    const [files, project, roles, cashierFiller, financeConfirmer, isSuperAdmin, pendingOpeningPaidCorrectionCount] = await Promise.all([
      meta.signedScanIds.length
        ? tx.fileObject.findMany({
            where: { id: { in: meta.signedScanIds } },
            select: { id: true, originalName: true, mimeType: true, sizeBytes: true, createdAt: true }
          })
        : Promise.resolve([]),
      tx.project.findUnique({ where: { id: takeover.projectId }, select: { id: true, name: true } }),
      this.visibility.effectiveRoleKeys(actor, takeover.projectId),
      takeover.cashierFilledByUserId
        ? tx.user.findUnique({
            where: { id: takeover.cashierFilledByUserId },
            select: { name: true }
          })
        : Promise.resolve(null),
      takeover.historicalBalanceConfirmedByUserId
        ? tx.user.findUnique({
            where: { id: takeover.historicalBalanceConfirmedByUserId },
            select: { name: true }
          })
        : Promise.resolve(null),
      isActiveSuperAdmin(tx, actor),
      takeover.takeoverStatus === "confirmed" &&
      typeof tx.contractTakeoverCorrection?.count === "function"
        ? tx.contractTakeoverCorrection.count({
            where: {
              takeoverId: takeover.id,
              schemaVersion: 1,
              correctionType: SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
              status: "submitted"
            }
          })
        : Promise.resolve(0)
    ]);

    const fileById = new Map(files.map(file => [file.id, file]));
    const signedScans: SimpleTakeoverFileRef[] = meta.signedScanIds.flatMap(id => {
      const file = fileById.get(id);
      return file
        ? [{ id: file.id, originalName: file.originalName, mimeType: file.mimeType, sizeBytes: file.sizeBytes, createdAt: file.createdAt.toISOString() }]
        : [];
    });

    const editable = !isSuperAdmin &&
      EDITABLE_TAKEOVER_STATUSES.has(takeover.takeoverStatus) &&
      takeover.createdByUserId === actor &&
      canPerform("contract.create", roles as never);
    const pristine = isPristineSimpleTakeoverDraft(takeover);
    const isCreator = !isSuperAdmin && takeover.createdByUserId === actor && canPerform("contract.create", roles as never);
    const canDeleteDraft = pristine && isCreator;
    const isReturnedOrSubmittedDraft =
      takeover.takeoverStatus === "needs_supplement" ||
      takeover.takeoverStatus === "returned" ||
      (takeover.takeoverStatus === "draft" && !pristine);
    const canAbandon =
      !takeover.activatedAt &&
      !takeover.confirmedAt &&
      ((isReturnedOrSubmittedDraft && (isCreator || isSuperAdmin)) ||
        (isSuperAdmin && pristine && !isCreator));
    const canCashierFill = !isSuperAdmin &&
      (takeover.takeoverStatus === "pending_cashier" || takeover.takeoverStatus === "pending_finance") &&
      canPerform("contract.takeover.cashier.submit", roles as never);
    const canFinanceReview = !isSuperAdmin &&
      takeover.takeoverStatus === "pending_finance_review" &&
      Boolean(takeover.cashierFilledAt) &&
      canPerform("contract.takeover.finance_facts.confirm", roles as never);
    const canContractReview = !isSuperAdmin &&
      takeover.takeoverStatus === "pending_review" &&
      canPerform("contract.archive.confirm", roles as never);
    const canReview = canContractReview;
    const withdrawStage = resolveSimpleTakeoverWithdrawStage(takeover, actor, isSuperAdmin);
    const canWithdraw = withdrawStage !== null;

    const missingCore = [
      [form.contractName, "请填写合同名称"],
      [takeover.projectId, "请选择所属项目"],
      [form.partyA.name, "请填写甲方单位名称"],
      [form.partyB.name, "请填写乙方单位名称"],
      [form.amountNature === "uncapped" || Math.round((form.amountYuan ?? 0) * 100) > 0, "请填写大于零的合同金额，或选择「无固定总价」"]
    ].filter(([ok]) => !ok).map(([, msg]) => String(msg));

    const hasSignedScans = signedScans.length >= 1;
    const missingForReview = [
      ...missingCore,
      ...(!hasSignedScans ? ["请上传至少一份已签合同扫描件"] : [])
    ];

    return {
      takeover: {
        id: takeover.id,
        projectId: takeover.projectId,
        projectName: project?.name ?? "",
        contractId: contract.id,
        contractVersionId: version.id,
        takeoverStatus: toSimpleTakeoverStatus(takeover.takeoverStatus),
        reviewComment: takeover.reviewComment,
        abandonReason: takeover.abandonReason ?? null,
        abandonedAt: takeover.abandonedAt?.toISOString() ?? null,
        historicalSettledYuan: Number(takeover.historicalSettledCents) / 100,
        historicalPaidYuan: totalHistoricalPaidYuanFromTakeover(takeover),
        historicalInvoicedCents: (takeover.historicalInvoicedCents ?? 0n).toString(),
        historicalInvoicedYuan: Number(takeover.historicalInvoicedCents ?? 0n) / 100,
        cashierFilledByName: cashierFiller?.name ?? null,
        cashierFilledAt: takeover.cashierFilledAt?.toISOString() ?? null,
        cashierNote: takeover.cashierNote ?? null,
        financeReviewedByName: financeConfirmer?.name ?? null,
        financeReviewedAt: takeover.historicalBalanceConfirmedAt?.toISOString() ?? null,
        financeReviewNote: takeover.financeReviewNote ?? null,
        financeConfirmedByName: financeConfirmer?.name ?? null,
        financeConfirmedAt: takeover.historicalBalanceConfirmedAt?.toISOString() ?? null,
        historicalInitialSettlementId: takeover.historicalInitialSettlementId,
        submittedAt: takeover.submittedAt?.toISOString() ?? null,
        confirmedAt: takeover.confirmedAt?.toISOString() ?? null,
        createdAt: takeover.createdAt.toISOString(),
        updatedAt: takeover.updatedAt.toISOString()
      },
      contract: {
        id: contract.id,
        code: contract.code,
        temporaryCode: contract.temporaryCode,
        name: contract.name,
        contractTypeKey: contract.contractTypeKey,
        counterparty: contract.counterparty,
        companyEntityName: contract.companyEntityName,
        source: contract.source
      },
      version: {
        id: version.id,
        versionNo: version.versionNo,
        status: version.status,
        draftRevision: version.draftRevision,
        amountCents: version.amountCents.toString(),
        amountYuan: version.amountYuan?.toString() ?? null,
        effectiveAt: version.effectiveAt?.toISOString() ?? null,
        taxFactsFrozenAt: version.taxFactsFrozenAt?.toISOString() ?? null
      },
      form,
      notionBill,
      signedScans,
      canEdit: editable,
      canDeleteDraft,
      canAbandon,
      canCashierFill,
      canFinanceReview,
      canContractReview,
      canReview,
      canWithdraw,
      withdrawStage,
      pendingOpeningPaidCorrectionCount,
      canSubmitOpeningPaidCorrection:
        !isSuperAdmin &&
        takeover.takeoverStatus === "confirmed" &&
        Boolean(takeover.activatedAt) &&
        pendingOpeningPaidCorrectionCount === 0 &&
        (roles.includes("finance_staff") || roles.includes("finance_director")),
      canReviewOpeningPaidCorrection:
        !isSuperAdmin &&
        takeover.takeoverStatus === "confirmed" &&
        Boolean(takeover.activatedAt) &&
        roles.includes("finance_director"),
      canEditHistoricalInvoiced:
        !isSuperAdmin &&
        takeover.takeoverStatus === "confirmed" &&
        form.contractRelationship !== "upward" &&
        (roles.includes("finance_accountant") || roles.includes("finance_director")),
      requiresCashierSelfReview: Boolean(canCashierFill && takeover.createdByUserId === actor),
      requiresFinanceSelfReview: Boolean(canFinanceReview && takeover.createdByUserId === actor),
      requiresReviewSelfReview: Boolean(canReview && takeover.createdByUserId === actor),
      requiresContractReviewSelfReview: Boolean(canContractReview && takeover.createdByUserId === actor),
      readiness: {
        canSaveDraft: editable && Boolean(form.contractName.trim()),
        canExportBill: true,
        hasCoreFields: missingCore.length === 0,
        hasSignedScans,
        canSubmitReview: editable && missingForReview.length === 0,
        missingForReview
      }
    };
  }
}

export type SimpleContractTakeoverSnapshot = Awaited<ReturnType<ContractSimpleTakeoverService["get"]>>;
