import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { PrismaService } from "../database/prisma.service";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import { canReadContractFullRecord, canReadContractVersionDraft } from "./approval-insights-access";
import type {
  ContractDiffField,
  ContractDiffMilestone,
  ContractDiffResult,
  ContractSignedChangeDiffItem
} from "./approval-insights.types";

const PRICING_NATURE_LABELS: Record<string, string> = {
  fixed_total: "固定总价",
  provisional_total: "暂定总价",
  unit_price: "固定单价",
  unit_price_open: "开口单价",
  cost_plus: "成本加酬金",
  framework: "框架合同",
  framework_rate: "框架费率",
  other: "其他计价"
};

const AMOUNT_LIMIT_LABELS: Record<string, string> = {
  capped: "有固定总价上限",
  unlimited: "无固定总价（按实结算）",
  uncapped: "无固定总价（按实结算）"
};

const TAX_MODE_LABELS: Record<string, string> = {
  single_rate: "单一税率",
  multiple_rate: "多税率",
  mixed_rate: "多税率",
  tax_exclusive: "不含税",
  tax_exempt: "免税"
};

const INVOICE_TYPE_LABELS: Record<string, string> = {
  vat_special: "增值税专用发票",
  vat_general: "增值税普通发票",
  none: "无票"
};

const SIGNED_CHANGE_STATUS_LABELS: Record<string, string> = {
  pending_review: "待合同主管复核",
  approved: "已复核生效",
  rejected: "已驳回"
};

function recordObj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readString(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

function formatCentsDisplay(cents: bigint, amountLimitType?: string): string {
  if (amountLimitType === "unlimited" && cents === 0n) {
    return "无固定总价";
  }
  return `¥${formatMoneyCentsAsYuan(cents)}`;
}

function formatPercentDelta(baseCents: bigint, targetCents: bigint): number | null {
  if (baseCents === 0n) return null;
  const delta = targetCents - baseCents;
  const scaled = Number((delta * 10000n) / baseCents) / 100;
  return Number.isFinite(scaled) ? Math.round(scaled * 100) / 100 : null;
}

function formatDeltaText(deltaCents: bigint, deltaPercent: number | null): string | null {
  if (deltaCents === 0n) return null;
  const sign = deltaCents > 0n ? "+" : "-";
  const absCents = deltaCents < 0n ? -deltaCents : deltaCents;
  const pct = deltaPercent !== null ? ` (${deltaPercent > 0 ? "+" : ""}${deltaPercent.toFixed(2)}%)` : "";
  return `${sign}¥${formatMoneyCentsAsYuan(absCents)}${pct}`;
}

function extractBankInfoFromSnapshots(
  snapshots: ReadonlyArray<{ roleKey: string; snapshot: unknown }>,
  draftData: Record<string, unknown>
): string {
  const counterpartySnap = snapshots.find((s) =>
    ["party_b", "counterparty", "supplier", "subcontractor", "payee"].includes(s.roleKey)
  );
  const snapObj = recordObj(counterpartySnap?.snapshot);
  const simpleForm = recordObj(draftData.simpleForm);
  const accountName = readString(snapObj, "bankAccountName", "accountName", "name")
    || readString(simpleForm, "partyBAccountName", "payeeAccountName", "bankAccountName")
    || readString(draftData, "payeeAccountName", "bankAccountName");
  const bankName = readString(snapObj, "bankName", "openBankName")
    || readString(simpleForm, "partyBBankName", "payeeBankName", "bankName")
    || readString(draftData, "payeeBankName", "bankName");
  const bankAccount = readString(snapObj, "bankAccount", "accountNo")
    || readString(simpleForm, "partyBBankAccount", "payeeBankAccount", "bankAccount")
    || readString(draftData, "payeeBankAccount", "bankAccount");
  const parts = [accountName, bankName, bankAccount].filter(Boolean);
  return parts.length ? parts.join(" / ") : "未填写";
}

function extractCounterpartyFromSnapshots(
  snapshots: ReadonlyArray<{ roleKey: string; snapshot: unknown }>,
  fallbackCounterparty: string
): string {
  const counterpartySnap = snapshots.find((s) =>
    ["party_b", "counterparty", "supplier", "subcontractor", "payee"].includes(s.roleKey)
  );
  const snapObj = recordObj(counterpartySnap?.snapshot);
  return readString(snapObj, "name", "partyName", "companyName") || fallbackCounterparty || "—";
}

function extractScopeSummary(draftData: Record<string, unknown>): string {
  const simpleForm = recordObj(draftData.simpleForm);
  return (
    readString(simpleForm, "scopeSummary", "workScope", "contractScope", "extraClausesText") ||
    readString(draftData, "scopeSummary", "workScope", "contractScope", "extraClausesText") ||
    "—"
  );
}

function formatTaxInfo(version: {
  taxMode: string;
  defaultTaxRatePercent: { toString(): string } | null;
  invoiceType: string | null;
}): string {
  const modeLabel = TAX_MODE_LABELS[version.taxMode] ?? "其他税率模式";
  const rate = version.defaultTaxRatePercent !== null ? `${Number(version.defaultTaxRatePercent.toString())}%` : "未填税率";
  const rawInvoice = version.invoiceType?.trim() || "";
  const invoice = rawInvoice
    ? (INVOICE_TYPE_LABELS[rawInvoice] ?? (/[\u4e00-\u9fff]/u.test(rawInvoice) ? rawInvoice : "其他发票类型"))
    : "未填票种";
  return `${modeLabel} · ${rate} · ${invoice}`;
}

function describeStage(stage: {
  name: string;
  ratioBps: number | null;
  fixedAmountCents: bigint | null;
  triggerEvent: string;
  dueDays: number;
  requiresInvoice: boolean;
  originalText: string;
}): string {
  const ratioPart = stage.ratioBps !== null ? `比例 ${(stage.ratioBps / 100).toFixed(2)}%` : "";
  const fixedPart = stage.fixedAmountCents !== null ? `定额 ¥${formatMoneyCentsAsYuan(stage.fixedAmountCents)}` : "";
  const triggerPart = stage.triggerEvent ? `节点：${stage.triggerEvent}` : "";
  const duePart = stage.dueDays > 0 ? `${stage.dueDays}天内` : "";
  const invPart = stage.requiresInvoice ? "需先票后款" : "";
  const structured = [ratioPart, fixedPart, triggerPart, duePart, invPart].filter(Boolean).join(" · ");
  return structured || stage.originalText || "—";
}

@Injectable()
export class ContractDiffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly visibility: ProjectVisibilityService
  ) {}

  async getContractDiff(
    actorUserId: string,
    contractId: string,
    options: { targetVersionId?: string; baseVersionId?: string } = {}
  ): Promise<ContractDiffResult> {
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
      select: {
        id: true,
        projectId: true,
        ownerUserId: true,
        contractTypeKey: true,
        code: true,
        name: true,
        counterparty: true
      }
    });
    if (!contract) {
      throw new NotFoundException("未找到该合同");
    }

    const visibleProjectIds = await this.visibility.visibleProjectIds(actorUserId);
    const visibleProjectSet = new Set(visibleProjectIds);
    if (!visibleProjectSet.has(contract.projectId)) {
      throw new ForbiddenException("当前账号无权查看该合同的版本对照");
    }

    const allVersions = await this.prisma.contractVersion.findMany({
      where: { contractId: contract.id, status: { not: "deleting" } },
      orderBy: { versionNo: "asc" },
      select: {
        id: true,
        versionNo: true,
        changeType: true,
        status: true,
        firstSubmittedAt: true,
        amountCents: true,
        amountLimitType: true,
        baseVersionId: true,
        supersedesVersionId: true,
        changeReason: true,
        pricingNature: true,
        taxMode: true,
        defaultTaxRatePercent: true,
        invoiceType: true,
        paymentAgreementText: true,
        draftData: true,
        createdAt: true
      }
    });

    const contractAccess = await canReadContractFullRecord(
      this.prisma,
      this.visibility,
      contract,
      allVersions,
      actorUserId,
      visibleProjectSet
    );
    if (!contractAccess.allowed) {
      throw new ForbiddenException("当前账号无权查看该合同的版本对照");
    }

    const versions = allVersions.filter((v) =>
      canReadContractVersionDraft(v, contract.ownerUserId, actorUserId, contractAccess.scopes)
    );
    if (
      (options.targetVersionId &&
        allVersions.some((v) => v.id === options.targetVersionId) &&
        !versions.some((v) => v.id === options.targetVersionId)) ||
      (options.baseVersionId &&
        allVersions.some((v) => v.id === options.baseVersionId) &&
        !versions.some((v) => v.id === options.baseVersionId))
    ) {
      throw new ForbiddenException("当前账号无权查看该未提交合同草稿版本");
    }

    const signedChanges = await this.prisma.contractSignedChange.findMany({
      where: {
        contractId: contract.id,
        status: { notIn: ["rejected", "voided"] }
      },
      orderBy: { sequenceNo: "asc" },
      select: {
        id: true,
        sequenceNo: true,
        status: true,
        summary: true,
        paymentAgreementText: true,
        amountDeltaYuan: true,
        precedingAmountYuan: true,
        effectiveAmountYuan: true,
        baseVersionId: true,
        createdAt: true
      }
    });

    const versionById = new Map(versions.map((v) => [v.id, v]));

    // Build offline signed supplemental change diffs cleanly
    const signedChangeDiffs: ContractSignedChangeDiffItem[] = [];
    let runningAgreement: string | null = versions[0]?.paymentAgreementText ?? null;
    for (const sc of signedChanges) {
      if (sc.status === "rejected" || sc.status === "voided") continue;
      const baseVer = versionById.get(sc.baseVersionId);
      const beforeAgreement = runningAgreement ?? baseVer?.paymentAgreementText ?? null;
      const afterAgreement = sc.paymentAgreementText ?? beforeAgreement;
      const beforeYuan = sc.precedingAmountYuan?.toString() ?? null;
      const afterYuan = sc.effectiveAmountYuan?.toString() ?? null;
      const deltaYuan = sc.amountDeltaYuan.toString();
      const beforeNum = beforeYuan !== null ? Number(beforeYuan) : null;
      const deltaNum = Number(deltaYuan);
      const deltaPercent =
        beforeNum !== null && Number.isFinite(beforeNum) && beforeNum !== 0 && Number.isFinite(deltaNum)
          ? Math.round((deltaNum / beforeNum) * 10000) / 100
          : null;

      signedChangeDiffs.push({
        id: sc.id,
        sequenceNo: sc.sequenceNo,
        status: sc.status,
        statusLabel: SIGNED_CHANGE_STATUS_LABELS[sc.status] ?? "处理中",
        summary: sc.summary,
        beforeAmountYuan: beforeYuan,
        afterAmountYuan: afterYuan,
        deltaAmountYuan: deltaYuan,
        deltaPercent,
        beforePaymentAgreement: beforeAgreement,
        afterPaymentAgreement: afterAgreement,
        createdAt: sc.createdAt.toISOString()
      });

      if (sc.status === "approved" && sc.paymentAgreementText) {
        runningAgreement = sc.paymentAgreementText;
      }
    }

    // Resolve target & base version pair if >= 2 versions exist
    const targetVersion = options.targetVersionId
      ? versionById.get(options.targetVersionId)
      : versions[versions.length - 1];
    let baseVersion = options.baseVersionId
      ? versionById.get(options.baseVersionId)
      : undefined;

    if (!baseVersion && targetVersion) {
      const explicitBaseId = targetVersion.baseVersionId ?? targetVersion.supersedesVersionId;
      if (explicitBaseId && versionById.has(explicitBaseId)) {
        baseVersion = versionById.get(explicitBaseId);
      } else {
        const targetIndex = versions.findIndex((v) => v.id === targetVersion!.id);
        if (targetIndex > 0) {
          baseVersion = versions[targetIndex - 1];
        }
      }
    }

    if (baseVersion && targetVersion && baseVersion.id !== targetVersion.id) {
      const pairIds = [baseVersion.id, targetVersion.id];
      const [partySnapshots, termsVersions] = await Promise.all([
        this.prisma.contractPartySnapshot.findMany({
          where: { contractVersionId: { in: pairIds } },
          select: { contractVersionId: true, roleKey: true, snapshot: true }
        }),
        this.prisma.paymentTermsVersion.findMany({
          where: { contractVersionId: { in: pairIds } },
          orderBy: { versionNo: "desc" },
          select: { id: true, contractVersionId: true, originalText: true }
        })
      ]);

      const baseTerms = termsVersions.find((t) => t.contractVersionId === baseVersion!.id);
      const targetTerms = termsVersions.find((t) => t.contractVersionId === targetVersion!.id);
      const termsIds = [baseTerms?.id, targetTerms?.id].filter(Boolean) as string[];
      const stages = termsIds.length
        ? await this.prisma.paymentTermsStage.findMany({
            where: { paymentTermsVersionId: { in: termsIds } },
            orderBy: { createdAt: "asc" },
            select: {
              paymentTermsVersionId: true,
              name: true,
              ratioBps: true,
              fixedAmountCents: true,
              triggerEvent: true,
              dueDays: true,
              requiresInvoice: true,
              originalText: true
            }
          })
        : [];

      const basePartySnaps = partySnapshots.filter((s) => s.contractVersionId === baseVersion!.id);
      const targetPartySnaps = partySnapshots.filter((s) => s.contractVersionId === targetVersion!.id);
      const baseDraft = recordObj(baseVersion.draftData);
      const targetDraft = recordObj(targetVersion.draftData);

      const amountDeltaCents = targetVersion.amountCents - baseVersion.amountCents;
      const amountDeltaPercent = formatPercentDelta(baseVersion.amountCents, targetVersion.amountCents);

      const baseAmountDisplay = formatCentsDisplay(baseVersion.amountCents, baseVersion.amountLimitType);
      const targetAmountDisplay = formatCentsDisplay(targetVersion.amountCents, targetVersion.amountLimitType);

      const baseCounterparty = extractCounterpartyFromSnapshots(basePartySnaps, contract.counterparty);
      const targetCounterparty = extractCounterpartyFromSnapshots(targetPartySnaps, contract.counterparty);

      const basePricing = `${PRICING_NATURE_LABELS[baseVersion.pricingNature] ?? "其他计价"} · ${AMOUNT_LIMIT_LABELS[baseVersion.amountLimitType] ?? "按合同约定"}`;
      const targetPricing = `${PRICING_NATURE_LABELS[targetVersion.pricingNature] ?? "其他计价"} · ${AMOUNT_LIMIT_LABELS[targetVersion.amountLimitType] ?? "按合同约定"}`;

      const baseTax = formatTaxInfo(baseVersion);
      const targetTax = formatTaxInfo(targetVersion);

      const basePaymentText = baseVersion.paymentAgreementText?.trim() || baseTerms?.originalText?.trim() || "未填写";
      const targetPaymentText = targetVersion.paymentAgreementText?.trim() || targetTerms?.originalText?.trim() || "未填写";

      const baseScope = extractScopeSummary(baseDraft);
      const targetScope = extractScopeSummary(targetDraft);

      const baseBank = extractBankInfoFromSnapshots(basePartySnaps, baseDraft);
      const targetBank = extractBankInfoFromSnapshots(targetPartySnaps, targetDraft);

      const fieldDiffs: ContractDiffField[] = [
        {
          key: "amount",
          label: "合同总金额",
          kind: "money",
          before: baseAmountDisplay,
          after: targetAmountDisplay,
          changed: baseVersion.amountCents !== targetVersion.amountCents || baseVersion.amountLimitType !== targetVersion.amountLimitType,
          deltaText: formatDeltaText(amountDeltaCents, amountDeltaPercent)
        },
        {
          key: "counterparty",
          label: "签约相对方",
          kind: "text",
          before: baseCounterparty,
          after: targetCounterparty,
          changed: baseCounterparty !== targetCounterparty
        },
        {
          key: "pricing",
          label: "计价与上限方式",
          kind: "text",
          before: basePricing,
          after: targetPricing,
          changed: basePricing !== targetPricing
        },
        {
          key: "tax",
          label: "税率与发票口径",
          kind: "text",
          before: baseTax,
          after: targetTax,
          changed: baseTax !== targetTax
        },
        {
          key: "bank",
          label: "收款银行账户",
          kind: "text",
          before: baseBank,
          after: targetBank,
          changed: baseBank !== targetBank
        },
        {
          key: "paymentTerms",
          label: "付款约定条款",
          kind: "multiline",
          before: basePaymentText,
          after: targetPaymentText,
          changed: basePaymentText !== targetPaymentText
        },
        {
          key: "scope",
          label: "合同范围与补充条款",
          kind: "multiline",
          before: baseScope,
          after: targetScope,
          changed: baseScope !== targetScope
        }
      ];

      // Compare payment milestones by stage name
      const baseStages = stages.filter((s) => s.paymentTermsVersionId === baseTerms?.id);
      const targetStages = stages.filter((s) => s.paymentTermsVersionId === targetTerms?.id);
      const baseStageMap = new Map(baseStages.map((s) => [s.name, describeStage(s)]));
      const targetStageMap = new Map(targetStages.map((s) => [s.name, describeStage(s)]));
      const allStageNames = [...new Set([...baseStageMap.keys(), ...targetStageMap.keys()])];
      const milestoneDiffs: ContractDiffMilestone[] = allStageNames.map((stageName) => {
        const beforeText = baseStageMap.get(stageName) ?? null;
        const afterText = targetStageMap.get(stageName) ?? null;
        if (beforeText === null) {
          return { status: "added", stageName, beforeText: null, afterText };
        }
        if (afterText === null) {
          return { status: "removed", stageName, beforeText, afterText: null };
        }
        return {
          status: beforeText === afterText ? "unchanged" : "changed",
          stageName,
          beforeText,
          afterText
        };
      });

      return {
        contractId: contract.id,
        hasDiff: true,
        sourceKind: "version",
        baseLabel: `V${baseVersion.versionNo}（旧版）`,
        targetLabel: `V${targetVersion.versionNo}（当前版）`,
        changeReason: targetVersion.changeReason ?? null,
        amountDeltaCents: amountDeltaCents.toString(),
        amountDeltaPercent,
        fieldDiffs,
        milestoneDiffs,
        signedChangeDiffs
      };
    }

    // Fallback: single formal version with active offline signed supplemental changes
    const effectiveSignedChangeDiffs = signedChangeDiffs.filter(
      (item) => item.status !== "rejected" && item.status !== "voided"
    );
    if (effectiveSignedChangeDiffs.length > 0) {
      const latest = effectiveSignedChangeDiffs[effectiveSignedChangeDiffs.length - 1];
      const fieldDiffs: ContractDiffField[] = [
        {
          key: "amount",
          label: "有效合同金额",
          kind: "money",
          before: latest.beforeAmountYuan ? `¥${latest.beforeAmountYuan}` : "—",
          after: latest.afterAmountYuan ? `¥${latest.afterAmountYuan}` : "—",
          changed: latest.beforeAmountYuan !== latest.afterAmountYuan,
          deltaText:
            Number(latest.deltaAmountYuan) !== 0
              ? `${Number(latest.deltaAmountYuan) > 0 ? "+" : "-"}¥${latest.deltaAmountYuan.replace(/^[+-]/, "")}${
                  latest.deltaPercent !== null
                    ? ` (${latest.deltaPercent > 0 ? "+" : ""}${latest.deltaPercent.toFixed(2)}%)`
                    : ""
                }`
              : null
        },
        {
          key: "paymentTerms",
          label: "补充付款约定",
          kind: "multiline",
          before: latest.beforePaymentAgreement || "沿用原合同付款约定",
          after: latest.afterPaymentAgreement || "沿用原合同付款约定",
          changed: (latest.beforePaymentAgreement ?? "") !== (latest.afterPaymentAgreement ?? "")
        }
      ];

      return {
        contractId: contract.id,
        hasDiff: true,
        sourceKind: "signed_change",
        baseLabel: `第 ${latest.sequenceNo} 次补充前`,
        targetLabel: `第 ${latest.sequenceNo} 次补充后（${latest.statusLabel}）`,
        changeReason: latest.summary,
        amountDeltaCents: null,
        amountDeltaPercent: latest.deltaPercent,
        fieldDiffs,
        milestoneDiffs: [],
        signedChangeDiffs
      };
    }

    return {
      contractId: contract.id,
      hasDiff: false,
      sourceKind: "none",
      baseLabel: "",
      targetLabel: "",
      changeReason: null,
      amountDeltaCents: null,
      amountDeltaPercent: null,
      fieldDiffs: [],
      milestoneDiffs: [],
      signedChangeDiffs: []
    };
  }
}
