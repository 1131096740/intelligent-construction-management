import { Prisma } from "@prisma/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { VatRateOptionService } from "./vat-rate-option.service";

function option(overrides: Record<string, unknown> = {}) {
  return {
    id: "vat-rate-13",
    rateValue: new Prisma.Decimal("13.000000"),
    label: "13% 增值税",
    enabled: true,
    sortOrder: 10,
    createdByUserId: "finance-director-1",
    createdAt: new Date("2026-07-17T00:00:00.000Z"),
    updatedAt: new Date("2026-07-17T00:00:00.000Z"),
    ...overrides
  };
}

describe("VatRateOptionService", () => {
  it("lists only enabled options in stable order and serializes Decimal as strings", async () => {
    const prisma = {
      vatRateOption: {
        findMany: jest.fn().mockResolvedValue([
          option({ rateValue: new Prisma.Decimal("13.500000") }),
          option({
            id: "vat-rate-0",
            rateValue: new Prisma.Decimal("0.000000"),
            label: "免税",
            sortOrder: 20
          })
        ])
      }
    };
    const service = new VatRateOptionService(prisma as never);

    await expect(service.listEnabled()).resolves.toEqual([
      {
        id: "vat-rate-13",
        rateValue: "13.5",
        label: "13% 增值税",
        enabled: true,
        sortOrder: 10
      },
      {
        id: "vat-rate-0",
        rateValue: "0",
        label: "免税",
        enabled: true,
        sortOrder: 20
      }
    ]);
    expect(prisma.vatRateOption.findMany).toHaveBeenCalledWith({
      where: { enabled: true },
      orderBy: [
        { sortOrder: "asc" },
        { rateValue: "asc" },
        { label: "asc" },
        { id: "asc" }
      ]
    });
    expect(typeof (await service.listEnabled())[0]?.rateValue).toBe("string");
  });

  it("falls back to statutory Chinese construction VAT rates when DB table has no enabled rows", async () => {
    const prisma = {
      vatRateOption: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const service = new VatRateOptionService(prisma as never);

    const options = await service.listEnabled();
    expect(options).toEqual([
      { id: "default-vat-13", rateValue: "13", label: "13% 销售货物/材料设备", enabled: true, sortOrder: 10 },
      { id: "default-vat-9", rateValue: "9", label: "9% 建筑工程服务", enabled: true, sortOrder: 20 },
      { id: "default-vat-6", rateValue: "6", label: "6% 现代服务/咨询", enabled: true, sortOrder: 30 },
      { id: "default-vat-3", rateValue: "3", label: "3% 小规模/简易计税", enabled: true, sortOrder: 40 },
      { id: "default-vat-1", rateValue: "1", label: "1% 阶段性减免", enabled: true, sortOrder: 50 },
      { id: "default-vat-0", rateValue: "0", label: "0% 免税/零税率", enabled: true, sortOrder: 60 }
    ]);
  });

  it("does not expose retired write or deletion methods or seed permanent tax-rate arrays", () => {
    const serviceSource = readFileSync(
      join(__dirname, "vat-rate-option.service.ts"),
      "utf8"
    );
    const migrationSource = readFileSync(
      join(
        __dirname,
        "../../prisma/migrations/20260716190000_spot_procurement_core/migration.sql"
      ),
      "utf8"
    );

    expect("delete" in VatRateOptionService.prototype).toBe(false);
    expect("create" in VatRateOptionService.prototype).toBe(false);
    expect("update" in VatRateOptionService.prototype).toBe(false);
    expect(serviceSource).not.toMatch(/(?:VAT|TAX)_RATES?\s*=/u);
    expect(serviceSource).not.toContain("spotProcurementLine");
    expect(migrationSource).not.toMatch(/INSERT\s+INTO\s+"VatRateOption"/iu);
  });
});
