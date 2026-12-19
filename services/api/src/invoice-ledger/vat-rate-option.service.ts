import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";

type VatRateOptionRow = {
  id: string;
  rateValue: Prisma.Decimal;
  label: string;
  enabled: boolean;
  sortOrder: number;
};

const DEFAULT_STATUTORY_OPTIONS: ReadonlyArray<{
  id: string;
  rateValue: string;
  label: string;
  enabled: boolean;
  sortOrder: number;
}> = [
  { id: "default-vat-13", rateValue: "13", label: "13% 销售货物/材料设备", enabled: true, sortOrder: 10 },
  { id: "default-vat-9", rateValue: "9", label: "9% 建筑工程服务", enabled: true, sortOrder: 20 },
  { id: "default-vat-6", rateValue: "6", label: "6% 现代服务/咨询", enabled: true, sortOrder: 30 },
  { id: "default-vat-3", rateValue: "3", label: "3% 小规模/简易计税", enabled: true, sortOrder: 40 },
  { id: "default-vat-1", rateValue: "1", label: "1% 阶段性减免", enabled: true, sortOrder: 50 },
  { id: "default-vat-0", rateValue: "0", label: "0% 免税/零税率", enabled: true, sortOrder: 60 }
];

@Injectable()
export class VatRateOptionService {
  constructor(private readonly prisma: PrismaService) {}

  async listEnabled() {
    const options = await this.prisma.vatRateOption.findMany({
      where: { enabled: true },
      orderBy: [
        { sortOrder: "asc" },
        { rateValue: "asc" },
        { label: "asc" },
        { id: "asc" }
      ]
    });
    if (options.length === 0) {
      return DEFAULT_STATUTORY_OPTIONS.map((option) => ({ ...option }));
    }
    return options.map((option) => this.readModel(option));
  }

  private readModel(option: VatRateOptionRow) {
    return {
      id: option.id,
      rateValue: option.rateValue.toString(),
      label: option.label,
      enabled: option.enabled,
      sortOrder: option.sortOrder
    };
  }
}
