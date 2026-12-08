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
