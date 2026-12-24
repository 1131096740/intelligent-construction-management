import * as ExcelJS from "exceljs";
import { GeneralProcurementService } from "./general-procurement.service";

describe("GeneralProcurement money audit fixes (deterministic multi-reimbursement & numeric Excel export)", () => {
  function buildFixture() {
    const gpRow = {
      id: "gp-1",
      code: "ZHCG-2026-001",
      requestProtocolVersion: 2,
      scope: "project",
      projectId: "proj-1",
      companyEntityId: "co-1",
      companyNameSnapshot: "甲公司",
      applicantUserId: "u-comp",
      applicantNameSnapshot: "综合员",
      category: "office_supplies",
      reason: "办公用品采购",
      estimatedAmount: "200.00",
      requestedAmountCents: null,
      status: "approved_pending_procurement",
      revision: 1,
      approvalInstanceId: null,
      submissions: [],
      createdAt: new Date("2026-12-01T00:00:00Z"),
      updatedAt: new Date("2026-12-02T00:00:00Z")
    };

    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-1", projectId: null }])
      },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "comprehensive_director" }])
      },
      generalProcurement: {
        findMany: jest.fn().mockResolvedValue([gpRow]),
        count: jest.fn().mockResolvedValue(1)
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", name: "测试项目A" }])
      },
      actualPurchaseBatch: { findMany: jest.fn().mockResolvedValue([]) },
      expenseClaim: {
        findMany: jest.fn().mockResolvedValue([])
      },
      expenseClaimProcurementLink: {
        findMany: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.generalProcurementId) {
            return [
              {
                generalProcurementId: "gp-1",
                expenseClaimId: "claim-single-1",
                expenseClaim: {
                  id: "claim-single-1",
                  code: "BX-SINGLE-01",
                  claimType: "reimbursement",
                  status: "paid",
                  handledByUserId: "u-comp",
                  payeeNameSnapshot: "张三",
                  applicantNameSnapshot: "张三",
                  requestedAmountCents: 5000n,
                  fundedAmountCents: 5000n,
                  createdAt: new Date("2026-12-02T01:00:00Z")
                }
              },
              {
                generalProcurementId: "gp-1",
                expenseClaimId: "claim-merged-1",
                expenseClaim: {
                  id: "claim-merged-1",
                  code: "BX-MERGED-02",
                  claimType: "reimbursement",
                  status: "paid",
                  handledByUserId: "u-comp",
                  payeeNameSnapshot: "李四",
                  applicantNameSnapshot: "李四",
                  requestedAmountCents: 30000n,
                  fundedAmountCents: 30000n,
                  createdAt: new Date("2026-12-02T02:00:00Z")
                }
              }
            ];
          }
          // Sibling links: claim-single-1 has 1 link, claim-merged-1 has 2 links
          return [
            { expenseClaimId: "claim-single-1" },
            { expenseClaimId: "claim-merged-1" },
            { expenseClaimId: "claim-merged-1" }
          ];
        })
      },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new GeneralProcurementService(
      prisma as never,
      { visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]) } as never,
      {} as never,
      audit as never,
      {} as never,
      {} as never,
      {} as never
    );

    return { service, prisma };
  }

  it("returns deterministic mergedReimbursement (prefers merged link) + full ordered mergedReimbursements list and preserves single-linked actualAmountCents", async () => {
    const { service } = buildFixture();
    const res = await service.list("u-comp", { page: 1, pageSize: 20 } as never);
    expect(res.items).toHaveLength(1);
    const item = res.items[0] as unknown as {
      actualAmountCents: string | null;
      mergedReimbursement: { claimCode: string; linkedProcurementCount: number } | null;
      mergedReimbursements: Array<{ claimCode: string; fundedAmountCents: string }>;
    };

    expect(item.actualAmountCents).toBe("5000");
    expect(item.mergedReimbursement).toMatchObject({
      claimCode: "BX-MERGED-02",
      linkedProcurementCount: 2
    });
    expect(item.mergedReimbursements.map((c) => c.claimCode)).toEqual([
      "BX-SINGLE-01",
      "BX-MERGED-02"
    ]);
    expect(item.mergedReimbursements[0]!.fundedAmountCents).toBe("5000");
  });

  it("exports numeric actualAmountYuan (never Chinese text) in Excel number column and places merged reimbursement text in dedicated note column", async () => {
    const { service } = buildFixture();
    const exported = await service.exportLedger("u-comp", {});

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(exported.buffer as unknown as ArrayBuffer);
    const sheet = workbook.getWorksheet("综合采购台账");
    expect(sheet).toBeDefined();

    // Find header row containing "实际采购金额（元）" and "合并报销说明"
    let headerRowNumber = -1;
    let actualColIdx = -1;
    let noteColIdx = -1;
    sheet!.eachRow((row, rowNumber) => {
      row.eachCell((cell, colNumber) => {
        if (String(cell.value ?? "").trim() === "实际采购金额（元）") {
          headerRowNumber = rowNumber;
          actualColIdx = colNumber;
        }
        if (String(cell.value ?? "").trim() === "合并报销说明") {
          noteColIdx = colNumber;
        }
      });
    });

    expect(headerRowNumber).toBeGreaterThan(0);
    expect(actualColIdx).toBeGreaterThan(0);
    expect(noteColIdx).toBeGreaterThan(0);

    const dataRow = sheet!.getRow(headerRowNumber + 1);
    const actualCellVal = dataRow.getCell(actualColIdx).value;
    const noteCellVal = String(dataRow.getCell(noteColIdx).value ?? "");

    // Number column must hold a numeric value (50) or null — NEVER Chinese text!
    expect(typeof actualCellVal === "number" || actualCellVal === null).toBe(true);
    expect(actualCellVal).toBe(50);
    // Note column holds the merged reimbursement explanation
    expect(noteCellVal).toContain("合并报销（共2单合计¥300.00，单号BX-MERGED-02）");
  });
});
