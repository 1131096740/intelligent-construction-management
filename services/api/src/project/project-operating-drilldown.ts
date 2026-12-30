/**
 * OPS-14 & #668：项目总览全量在履约合同与下游未付钻取。
 *
 * 已结算/已付来自经营投影同一份事实（与总览指标同源）；审批中申请、
 * 已批准待付来自付款申请，仅作为未付的构成说明分列展示，禁止与未付相加。
 * 不同合同、不同预付款与欠款不自动抵扣：每行只按本合同的已结算减已付计算。
 * 对上合同单列展示内部往来进度，在项目下游汇总中自动抵销不重复统计。
 */
import { isSettlementRequiredContract } from "@jiangkong/shared-domain";

export interface ContractDrilldownProjectionRow {
  contractKey: string;
  settledCents: string | null;
  paidCents: string;
  unpaidCents: string | null;
}

export interface ContractDrilldownRequestRow {
  contractId: string | null;
  affiliateContractLedgerId?: string | null;
  status: string;
  requestedAmountCents: bigint;
  approvedAmountCents: bigint | null;
  paidAmountCents: bigint;
  remainingWithdrawnCents?: bigint | null;
  remainingVoidedAt?: Date | string | null;
}

export interface ContractDrilldownContractInput {
  id: string;
  code: string | null;
  name: string;
  companyEntityName?: string | null;
  counterparty?: string | null;
  source?: string | null;
  contractTypeKey?: string | null;
  effectiveVersion?: {
    signingSubjectType: string | null;
    companyEntityNameSnapshot?: string | null;
    affiliateNameSnapshot?: string | null;
    settlementMode?: string | null;
    isHistoricalUpward?: boolean;
    amountLimitType: string | null;
    numericProtocolVersion: number;
    amountCents: bigint;
    amountYuan: { toString(): string; toFixed?: (dp?: number) => string } | string | null;
    signedChangeDeltaUnits?: bigint;
  } | null;
  confirmedTakeover?: {
    takeoverLevel?: string | null;
    historicalSettledCents: bigint;
    historicalPaidCents: bigint;
    historicalProxyPaidCents?: bigint;
    historicalAdvancePaidCents: bigint;
    historicalAdvanceDeductedCents?: bigint;
    advanceBalanceCents?: bigint;
  } | null;
  extraUpwardSettledCents?: bigint;
  extraUpwardReceivedCents?: bigint;
}

export interface ContractDrilldownAffiliateContractInput {
  ledgerId: string;
  entryKind?: string | null;
  externalContractReference: string | null;
  affiliateNameSnapshot?: string | null;
  counterpartyName?: string | null;
  amountNature?: string | null;
  amountCents?: bigint | null;
  effectDirection?: string | null;
  sourceMode?: string | null;
  approvalApplicationId?: string | null;
  projectId?: string;
}

export interface ContractDrilldownCompanyContractInput {
  id: string;
  contractName: string | null;
  contractReference?: string | null;
  affiliateNameSnapshot?: string | null;
  companyEntityNameSnapshot?: string | null;
  amountNature?: string | null;
  amountCents?: bigint | null;
  sourceMode?: string | null;
  approvalApplicationId?: string | null;
  projectId?: string;
  upwardSettledCents?: bigint;
  upwardReceivedCents?: bigint;
}

export interface ContractDrilldownRow {
  contractKey: string;
  contractCode: string;
  contractName: string;
  contractKindLabel: "下游合同" | "表内合同" | "表外合同" | "对上合同" | "合同";
  settledCents: string | null;
  paidCents: string;
  unpaidCents: string | null;
  approvalPendingRequestCents: string;
  approvedPendingPaymentCents: string;
  signingParty?: string | null;
  counterpartyName?: string;
  contractRelationship?: "inside" | "outside" | "upward" | "unclassified";
  isInternalUpward?: boolean;
  amountNature?: "fixed" | "uncapped";
  contractAmountYuan?: string | null;
  sourceMode?: "historical_takeover" | "system" | "post_sign_record";
  historicalAdvanceBalanceCents?: string;
  historicalDirectCostCents?: string;
  detailPath?: string;
}

const SETTLEMENT_CONTRACT_TYPE_KEYS = new Set([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_settlement"
]);

function parseYuan4Units(value: string | null | undefined): bigint | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = /^(-?\d+)(?:\.(\d+))?$/u.exec(trimmed);
  if (!match) return null;
  const [, rawWhole, rawFrac = ""] = match;
  if (rawFrac.length > 4) return null;
  const negative = rawWhole.startsWith("-");
  const wholeAbs = BigInt(negative ? rawWhole.slice(1) : rawWhole);
  const fracUnits = BigInt(rawFrac.padEnd(4, "0"));
  const total = wholeAbs * 10000n + fracUnits;
  return negative ? -total : total;
}

function formatYuan4Units(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  return `${negative ? "-" : ""}${(abs / 10000n).toString()}.${(abs % 10000n).toString().padStart(4, "0")}`;
}

function centsToYuan4(cents: bigint): string {
  return formatYuan4Units(cents * 100n);
}

function normalizeYuan4(
  value: { toString(): string; toFixed?: (dp?: number) => string } | string | null | undefined
): string | null {
  if (value === null || value === undefined) return null;
  const raw =
    typeof value === "string"
      ? value.trim()
      : typeof value.toFixed === "function"
        ? value.toFixed(4).trim()
        : value.toString().trim();
  if (!raw) return null;
  const match = /^(-?\d+)(?:\.(\d+))?$/u.exec(raw);
  if (!match) return null;
  const [, whole, frac = ""] = match;
  return `${whole}.${frac.padEnd(4, "0").slice(0, 4)}`;
}

function nonNegativeBigInt(value: bigint): bigint {
  return value > 0n ? value : 0n;
}

function isUnlimitedAmountNature(value: string | null | undefined): boolean {
  return value === "unlimited" || value === "uncapped";
}

export function mergeContractDrilldown(input: {
  projectionRows: readonly ContractDrilldownProjectionRow[];
  contracts: ReadonlyArray<ContractDrilldownContractInput>;
  affiliateContracts: ReadonlyArray<ContractDrilldownAffiliateContractInput>;
  companyContracts: ReadonlyArray<ContractDrilldownCompanyContractInput>;
  paymentRequests: readonly ContractDrilldownRequestRow[];
  includeAllEffectiveContracts?: boolean;
  projectId?: string;
}): ContractDrilldownRow[] {
  const includeAllEffective = input.includeAllEffectiveContracts === true;
  const contractById = new Map(
    input.contracts.map((row) => [row.id, row])
  );
  const affiliateById = new Map<
    string,
    {
      ledgerId: string;
      externalContractReference: string | null;
      affiliateNameSnapshot: string | null;
      counterpartyName: string | null;
      amountCents: bigint | null;
      sourceMode: string | null;
      approvalApplicationId: string | null;
      projectId?: string;
    }
  >();
  for (const row of input.affiliateContracts) {
    const existing = affiliateById.get(row.ledgerId);
    const isUncapped =
      row.amountCents === null ||
      row.amountCents === undefined ||
      isUnlimitedAmountNature(row.amountNature);
    const delta = isUncapped
      ? null
      : row.effectDirection === "decrease"
        ? -row.amountCents!
        : row.amountCents!;
    if (!existing) {
      affiliateById.set(row.ledgerId, {
        ledgerId: row.ledgerId,
        externalContractReference: row.externalContractReference,
        affiliateNameSnapshot: row.affiliateNameSnapshot ?? null,
        counterpartyName: row.counterpartyName ?? null,
        amountCents: delta,
        sourceMode: row.sourceMode ?? null,
        approvalApplicationId: row.approvalApplicationId ?? null,
        projectId: row.projectId
      });
    } else {
      if (row.entryKind === "original") {
        existing.externalContractReference =
          row.externalContractReference ?? existing.externalContractReference;
        existing.affiliateNameSnapshot =
          row.affiliateNameSnapshot ?? existing.affiliateNameSnapshot;
        existing.counterpartyName = row.counterpartyName ?? existing.counterpartyName;
        existing.sourceMode = row.sourceMode ?? existing.sourceMode;
        existing.approvalApplicationId =
          row.approvalApplicationId ?? existing.approvalApplicationId;
      } else {
        existing.externalContractReference ??= row.externalContractReference;
        existing.affiliateNameSnapshot ??= row.affiliateNameSnapshot ?? null;
        existing.counterpartyName ??= row.counterpartyName ?? null;
        existing.sourceMode ??= row.sourceMode ?? null;
        existing.approvalApplicationId ??= row.approvalApplicationId ?? null;
      }
      if (delta === null) {
        existing.amountCents = null;
      } else if (existing.amountCents !== null) {
        existing.amountCents += delta;
      }
    }
  }
  const companyById = new Map(
    input.companyContracts.map((row) => [row.id, row])
  );
  const settledByContract = new Map(
    input.projectionRows.map((row) => [row.contractKey, row])
  );
  const requestByContract = new Map<
    string,
    {
      approvalPendingRequestCents: bigint;
      approvedPendingPaymentCents: bigint;
    }
  >();
  for (const request of input.paymentRequests) {
    const targetContractKey = request.contractId ?? request.affiliateContractLedgerId ?? null;
    if (!targetContractKey) continue;
    const current = requestByContract.get(targetContractKey) ?? {
      approvalPendingRequestCents: 0n,
      approvedPendingPaymentCents: 0n
    };
    if (request.status === "approval_pending" || request.status === "in_approval") {
      current.approvalPendingRequestCents += request.requestedAmountCents;
    }
    if (request.status === "approved_pending_payment" || request.status === "partially_paid") {
      const isRemainderClosed =
        request.remainingVoidedAt != null ||
        (request.remainingWithdrawnCents != null && request.remainingWithdrawnCents > 0n);
      if (!isRemainderClosed) {
        const approved =
          request.approvedAmountCents ?? request.requestedAmountCents;
        const remaining =
          approved - request.paidAmountCents - (request.remainingWithdrawnCents ?? 0n);
        if (remaining > 0n) current.approvedPendingPaymentCents += remaining;
      }
    }
    requestByContract.set(targetContractKey, current);
  }

  const keys = new Set<string>([
    ...settledByContract.keys(),
    ...requestByContract.keys()
  ]);
  if (includeAllEffective) {
    for (const contract of input.contracts) {
      if (contract.effectiveVersion) {
        keys.add(contract.id);
      }
    }
    for (const ledgerId of affiliateById.keys()) {
      keys.add(ledgerId);
    }
    for (const companyContractId of companyById.keys()) {
      keys.add(companyContractId);
    }
  }

  return [...keys]
    .map((contractKey): ContractDrilldownRow => {
      const projection = settledByContract.get(contractKey);
      const pending = requestByContract.get(contractKey) ?? {
        approvalPendingRequestCents: 0n,
        approvedPendingPaymentCents: 0n
      };
      const contract = contractById.get(contractKey);
      const affiliate = affiliateById.get(contractKey);
      const company = companyById.get(contractKey);

      if (!includeAllEffective) {
        const legacySigningParty =
          (contract
            ? (contract.effectiveVersion?.signingSubjectType === "affiliate" ||
              contract.effectiveVersion?.signingSubjectType === "upward"
                ? (contract.effectiveVersion.affiliateNameSnapshot?.trim() ||
                    contract.companyEntityName?.trim() ||
                    contract.effectiveVersion.companyEntityNameSnapshot?.trim())
                : (contract.effectiveVersion?.companyEntityNameSnapshot?.trim() ||
                    contract.companyEntityName?.trim()))
            : affiliate
              ? affiliate.affiliateNameSnapshot?.trim()
              : company
                ? company.affiliateNameSnapshot?.trim()
                : undefined) || undefined;
        return {
          contractKey,
          contractCode: contract?.code ?? "",
          contractName:
            contract?.name ??
            affiliate?.externalContractReference ??
            company?.contractName ??
            "合同资料待核对",
          ...(legacySigningParty ? { signingParty: legacySigningParty } : {}),
          contractKindLabel: contract
            ? ("下游合同" as const)
            : affiliate
              ? ("表外合同" as const)
              : company
                ? ("对上合同" as const)
                : ("合同" as const),
          settledCents: projection ? projection.settledCents : "0",
          paidCents: projection ? projection.paidCents : "0",
          unpaidCents: projection ? projection.unpaidCents : "0",
          approvalPendingRequestCents:
            pending.approvalPendingRequestCents.toString(),
          approvedPendingPaymentCents:
            pending.approvedPendingPaymentCents.toString()
        };
      }

      if (contract) {
        const version = contract.effectiveVersion ?? null;
        const signingSubjectType = version?.signingSubjectType ?? null;
        const contractRelationship =
          signingSubjectType === "upward" || version?.isHistoricalUpward === true
            ? ("upward" as const)
            : signingSubjectType === "affiliate"
              ? ("outside" as const)
              : signingSubjectType === "our_company"
                ? ("inside" as const)
                : ("unclassified" as const);
        const isInternalUpward = contractRelationship === "upward";
        const isUnlimited =
          !version || isUnlimitedAmountNature(version.amountLimitType);
        const amountNature = isUnlimited ? ("uncapped" as const) : ("fixed" as const);
        const contractAmountYuan = isUnlimited
          ? null
          : (() => {
              const baseUnits =
                version.numericProtocolVersion === 2
                  ? (parseYuan4Units(normalizeYuan4(version.amountYuan)) ??
                      version.amountCents * 100n)
                  : version.amountCents * 100n;
              const effectiveUnits =
                baseUnits + (version.signedChangeDeltaUnits ?? 0n);
              return formatYuan4Units(effectiveUnits);
            })();
        const takeover = contract.confirmedTakeover ?? null;
        const isSettlementContract =
          version?.settlementMode !== undefined && version?.settlementMode !== null
            ? isSettlementRequiredContract(contract.contractTypeKey, version.settlementMode)
            : SETTLEMENT_CONTRACT_TYPE_KEYS.has(contract.contractTypeKey ?? "");
        const advancePaidCents = nonNegativeBigInt(
          takeover?.historicalAdvancePaidCents ?? 0n
        );
        const advanceDeductedCents = nonNegativeBigInt(
          takeover?.historicalAdvanceDeductedCents ?? 0n
        );
        const netAdvancePaidCents = nonNegativeBigInt(
          advancePaidCents - advanceDeductedCents
        );
        const advanceOutsidePaidCents =
          takeover?.takeoverLevel === "NONE" ? 0n : netAdvancePaidCents;
        const historicalProxyPaidCents = nonNegativeBigInt(
          takeover?.historicalProxyPaidCents ?? 0n
        );
        const advanceBalanceCents = nonNegativeBigInt(
          takeover?.advanceBalanceCents ?? netAdvancePaidCents
        );

        let settledCents: string | null = projection ? projection.settledCents : "0";
        let paidCents = projection ? projection.paidCents : "0";
        let unpaidCents: string | null = projection ? projection.unpaidCents : "0";
        let historicalDirectCostCents = "0";

        if (isInternalUpward) {
          const upwardSettled = nonNegativeBigInt(
            (takeover?.historicalSettledCents ?? 0n) +
              (contract.extraUpwardSettledCents ?? 0n)
          );
          const upwardReceived = nonNegativeBigInt(
            (takeover?.historicalPaidCents ?? 0n) +
              advanceOutsidePaidCents +
              (contract.extraUpwardReceivedCents ?? 0n)
          );
          settledCents = upwardSettled.toString();
          paidCents = upwardReceived.toString();
          unpaidCents = nonNegativeBigInt(upwardSettled - upwardReceived).toString();
        } else if (!isSettlementContract && takeover) {
          // 通用类合同：NONE 级 historicalPaidCents 已含历史预付款，严禁再次叠加 historicalAdvancePaidCents 导致双倍已付；
          // 同时补加历史代付，并保持与已结算差额（未付）一致。
          const genericPaid = nonNegativeBigInt(
            takeover.historicalPaidCents +
              advanceOutsidePaidCents +
              historicalProxyPaidCents
          );
          const basePaid = BigInt(paidCents);
          const nextPaid = basePaid + genericPaid;
          paidCents = nextPaid.toString();
          if (settledCents !== null) {
            unpaidCents = nonNegativeBigInt(BigInt(settledCents) - nextPaid).toString();
          }
          historicalDirectCostCents = genericPaid.toString();
        } else {
          // 结算类合同：经营投影 paidCents 仅聚合结算应付核销（payable_decrease），不含历史未扣回预付和历史代付；
          // 叠加后同步重算 unpaidCents，保证同屏 settled - paid === unpaid（下限为 0）。
          const effectiveAdvancePaid =
            advancePaidCents > 0n ? netAdvancePaidCents : advanceBalanceCents;
          const extraPaidCents = effectiveAdvancePaid + historicalProxyPaidCents;
          if (extraPaidCents > 0n) {
            const nextPaid = BigInt(paidCents) + extraPaidCents;
            paidCents = nextPaid.toString();
            if (settledCents !== null) {
              unpaidCents = nonNegativeBigInt(BigInt(settledCents) - nextPaid).toString();
            }
          }
        }

        const contractKindLabel =
          contractRelationship === "upward"
            ? ("对上合同" as const)
            : contractRelationship === "outside"
              ? ("表外合同" as const)
              : contractRelationship === "inside"
                ? ("表内合同" as const)
                : ("下游合同" as const);

        const contractSigningParty =
          (contractRelationship === "upward" || contractRelationship === "outside"
            ? (version?.affiliateNameSnapshot?.trim() ||
                contract.companyEntityName?.trim() ||
                version?.companyEntityNameSnapshot?.trim())
            : (version?.companyEntityNameSnapshot?.trim() ||
                contract.companyEntityName?.trim())) || undefined;

        return {
          contractKey,
          contractCode: contract.code ?? "",
          contractName: contract.name,
          ...(contractSigningParty ? { signingParty: contractSigningParty } : {}),
          counterpartyName: contract.counterparty ?? "",
          contractKindLabel,
          contractRelationship,
          isInternalUpward,
          amountNature,
          contractAmountYuan,
          sourceMode:
            contract.source === "historical_takeover"
              ? ("historical_takeover" as const)
              : ("system" as const),
          settledCents,
          paidCents,
          unpaidCents,
          historicalAdvanceBalanceCents:
            !isInternalUpward && isSettlementContract
              ? advanceBalanceCents.toString()
              : "0",
          historicalDirectCostCents,
          approvalPendingRequestCents:
            pending.approvalPendingRequestCents.toString(),
          approvedPendingPaymentCents:
            pending.approvedPendingPaymentCents.toString(),
          detailPath: `/合同管理/${encodeURIComponent(contract.id)}`
        };
      }

      if (affiliate) {
        const amountNature =
          affiliate.amountCents === null ? ("uncapped" as const) : ("fixed" as const);
        const targetProjectId = affiliate.projectId ?? input.projectId;
        const detailPath = affiliate.approvalApplicationId
          ? `/合同工作台/表外对上/${encodeURIComponent(affiliate.approvalApplicationId)}`
          : targetProjectId
            ? `/合同工作台/已签补录?type=outside&projectId=${encodeURIComponent(targetProjectId)}`
            : undefined;
        const affiliateSigningParty = affiliate.affiliateNameSnapshot?.trim() || undefined;
        return {
          contractKey,
          contractCode: "",
          contractName: affiliate.externalContractReference ?? "表外合同",
          ...(affiliateSigningParty ? { signingParty: affiliateSigningParty } : {}),
          counterpartyName: affiliate.counterpartyName ?? "",
          contractKindLabel: "表外合同" as const,
          contractRelationship: "outside" as const,
          isInternalUpward: false,
          amountNature,
          contractAmountYuan:
            affiliate.amountCents === null ? null : centsToYuan4(nonNegativeBigInt(affiliate.amountCents)),
          sourceMode:
            affiliate.sourceMode === "approved_new_contract"
              ? ("system" as const)
              : ("post_sign_record" as const),
          settledCents: projection ? projection.settledCents : "0",
          paidCents: projection ? projection.paidCents : "0",
          unpaidCents: projection ? projection.unpaidCents : "0",
          historicalAdvanceBalanceCents: "0",
          historicalDirectCostCents: "0",
          approvalPendingRequestCents:
            pending.approvalPendingRequestCents.toString(),
          approvedPendingPaymentCents:
            pending.approvedPendingPaymentCents.toString(),
          ...(detailPath ? { detailPath } : {})
        };
      }

      if (company) {
        const isUnlimited =
          company.amountCents === null ||
          company.amountCents === undefined ||
          isUnlimitedAmountNature(company.amountNature);
        const amountNature = isUnlimited ? ("uncapped" as const) : ("fixed" as const);
        const upwardSettled = nonNegativeBigInt(company.upwardSettledCents ?? 0n);
        const upwardReceived = nonNegativeBigInt(company.upwardReceivedCents ?? 0n);
        const targetProjectId = company.projectId ?? input.projectId;
        const detailPath = company.approvalApplicationId
          ? `/合同工作台/表外对上/${encodeURIComponent(company.approvalApplicationId)}`
          : targetProjectId
            ? `/合同工作台/已签补录?type=upward&projectId=${encodeURIComponent(targetProjectId)}`
            : undefined;
        const companySigningParty = company.affiliateNameSnapshot?.trim() || undefined;
        return {
          contractKey,
          contractCode: company.contractReference ?? "",
          contractName: company.contractName ?? "对上合同",
          ...(companySigningParty ? { signingParty: companySigningParty } : {}),
          counterpartyName: company.companyEntityNameSnapshot ?? "",
          contractKindLabel: "对上合同" as const,
          contractRelationship: "upward" as const,
          isInternalUpward: true,
          amountNature,
          contractAmountYuan: isUnlimited
            ? null
            : centsToYuan4(nonNegativeBigInt(company.amountCents!)),
          sourceMode:
            company.sourceMode === "approved_new_contract"
              ? ("system" as const)
              : ("post_sign_record" as const),
          settledCents: upwardSettled.toString(),
          paidCents: upwardReceived.toString(),
          unpaidCents: nonNegativeBigInt(upwardSettled - upwardReceived).toString(),
          historicalAdvanceBalanceCents: "0",
          historicalDirectCostCents: "0",
          approvalPendingRequestCents:
            pending.approvalPendingRequestCents.toString(),
          approvedPendingPaymentCents:
            pending.approvedPendingPaymentCents.toString(),
          ...(detailPath ? { detailPath } : {})
        };
      }

      return {
        contractKey,
        contractCode: "",
        contractName: "合同资料待核对",
        contractKindLabel: "合同" as const,
        contractRelationship: "unclassified" as const,
        isInternalUpward: false,
        amountNature: "uncapped" as const,
        contractAmountYuan: null,
        settledCents: projection ? projection.settledCents : "0",
        paidCents: projection ? projection.paidCents : "0",
        unpaidCents: projection ? projection.unpaidCents : "0",
        historicalAdvanceBalanceCents: "0",
        historicalDirectCostCents: "0",
        approvalPendingRequestCents:
          pending.approvalPendingRequestCents.toString(),
        approvedPendingPaymentCents:
          pending.approvedPendingPaymentCents.toString()
      };
    })
    .sort((left, right) => {
      const leftUpward = left.isInternalUpward ? 1 : 0;
      const rightUpward = right.isInternalUpward ? 1 : 0;
      if (leftUpward !== rightUpward) return leftUpward - rightUpward;
      return (
        left.contractCode.localeCompare(right.contractCode, "zh-CN") ||
        left.contractName.localeCompare(right.contractName, "zh-CN") ||
        left.contractKey.localeCompare(right.contractKey)
      );
    });
}
