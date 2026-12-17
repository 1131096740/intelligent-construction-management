import type {
  InternalBankLedgerResponse,
  InternalBankPositionStatus
} from "../../api/internal-bank.api";

export function formatInternalBankAmount(
  raw: string | null | undefined,
  options?: { signed?: boolean; emptyText?: string }
): string {
  const emptyText = options?.emptyText ?? "—";
  if (raw === null || raw === undefined || raw.trim() === "") {
    return emptyText;
  }
  const cleaned = raw.trim().replace(/[¥￥,\s]/gu, "");
  const numeric = Number(cleaned);
  if (!Number.isFinite(numeric)) {
    return raw;
  }
  const absFormatted = Math.abs(numeric).toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  if (numeric < 0) {
    return `-¥${absFormatted}`;
  }
  if (numeric > 0 && options?.signed) {
    return `+¥${absFormatted}`;
  }
  return `¥${absFormatted}`;
}

export function internalBankStatusTagTheme(
  status: InternalBankPositionStatus
): "success" | "danger" | "default" {
  if (status === "surplus") return "success";
  if (status === "deficit") return "danger";
  return "default";
}

export function internalBankAmountClass(
  raw: string | null | undefined
): "ib-amount--positive" | "ib-amount--negative" | "ib-amount--neutral" {
  if (!raw) return "ib-amount--neutral";
  const numeric = Number(raw.trim().replace(/[¥￥,\s]/gu, ""));
  if (!Number.isFinite(numeric) || numeric === 0) return "ib-amount--neutral";
  return numeric > 0 ? "ib-amount--positive" : "ib-amount--negative";
}

export interface PoolComponentBreakdownRow {
  id: string;
  groupLabel: string;
  itemName: string;
  detailText: string;
  amountYuan: string;
  signed: boolean;
}

export function buildPoolComponentBreakdownRows(
  ledger: InternalBankLedgerResponse | null
): PoolComponentBreakdownRow[] {
  if (!ledger) return [];
  const pc = ledger.poolComponents;
  return [
    {
      id: "projects-total",
      groupLabel: "① 项目内部银行",
      itemName: "各项目综合净头寸合计（含期初归属）",
      detailText: `期初归属 ${formatInternalBankAmount(pc.projectsOpeningAttributedTotalYuan)} + 期间实收 ${formatInternalBankAmount(pc.projectsInflowTotalYuan)} − 期间实付 ${formatInternalBankAmount(pc.projectsOutflowTotalYuan)}`,
      amountYuan: pc.projectsComprehensiveTotalYuan,
      signed: true
    },
    {
      id: "company-daily",
      groupLabel: "② 公司日常收支",
      itemName: "公司日常收支净额（无项目费用/手续费/营业外）",
      detailText: `收入 ${formatInternalBankAmount(pc.companyDailyInflowYuan)} − 支出 ${formatInternalBankAmount(pc.companyDailyOutflowYuan)}（共 ${pc.companyDailyFlowCount} 笔）`,
      amountYuan: pc.companyDailyNetYuan,
      signed: true
    },
    {
      id: "external-borrowing",
      groupLabel: "③ 外部借贷资金",
      itemName: "外部借入净未还（垫资借入 − 实扣本金归还）",
      detailText: `实收借入 ${formatInternalBankAmount(pc.externalBorrowingInflowYuan)} − 实扣归还 ${formatInternalBankAmount(pc.externalBorrowingRepaidYuan)}（共 ${pc.externalBorrowingFlowCount} 笔）`,
      amountYuan: pc.externalBorrowingNetYuan,
      signed: true
    },
    {
      id: "outbound-lending",
      groupLabel: "③ 外部借贷资金",
      itemName: "对外出借及员工暂支对池影响（放款占用资金池）",
      detailText: `累计放款 ${formatInternalBankAmount(pc.outboundAndEmployeeLendingDisbursedYuan)} − 累计收回 ${formatInternalBankAmount(pc.outboundAndEmployeeLendingRepaidYuan)}（净未收 ${formatInternalBankAmount(pc.outboundAndEmployeeLendingUncollectedYuan)}，共 ${pc.outboundAndEmployeeLendingFlowCount} 笔）`,
      amountYuan: pc.outboundAndEmployeeLendingPoolEffectYuan,
      signed: true
    },
    {
      id: "company-pool-unallocated",
      groupLabel: "④ 公司统筹与期初",
      itemName: "公司统筹池 / 期初未分配基准余额及核对调整",
      detailText: `期初未分配 ${formatInternalBankAmount(pc.openingUnallocatedPoolYuan)}；期初公司日常 ${formatInternalBankAmount(pc.openingCompanyDailyYuan)}；统筹收款池 ${formatInternalBankAmount(pc.companyPoolReceiptsNetYuan)}；混池回流 ${formatInternalBankAmount(pc.companyPoolCashReturnsNetYuan)}；余额核对调整 ${formatInternalBankAmount(pc.balanceCorrectionDeltaYuan, { signed: true })}`,
      amountYuan: pc.companyPoolAndUnallocatedTotalYuan,
      signed: true
    }
  ];
}
