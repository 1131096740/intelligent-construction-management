import type { SpotProcurementListItemReadModel } from "../../api/spot-procurement.api";

/**
 * 零星采购申请阶段（PUR03）不提前录入供应商，仅历史旧单在主记录保留供应商快照。
 * 在工作台可选列中安全读取，避免与新建申请表单的 PUR03 边界混淆。
 */
export function resolveSpotProcurementLegacySupplier(
  row: SpotProcurementListItemReadModel
): string {
  const legacySupplier = typeof row.supplierName === "string" ? row.supplierName.trim() : "";
  if (legacySupplier) {
    return legacySupplier;
  }
  return row.form === "real_application" ? "付款阶段确定" : "—";
}
