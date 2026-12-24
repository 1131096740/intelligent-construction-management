import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Prisma } from "@prisma/client";
import { NON_RECEIPT_FILE_BINDINGS, nonReceiptBusinessFileBindingIds } from "./file-business-binding";

describe("non-receipt file binding registry", () => {
  it("covers business FileId fields outside receipt photos and the dedicated review retention guard", () => {
    const schema = readFileSync(
      join(process.cwd(), "prisma/schema.prisma"),
      "utf8"
    );
    const schemaBindings: string[] = [];
    const modelPattern =
      /^model\s+([A-Za-z][A-Za-z0-9]*)\s+\{([\s\S]*?)^\}/gmu;
    for (const match of schema.matchAll(modelPattern)) {
      const [, model, body] = match;
      if (model === "SpotProcurementReceiptPhoto") continue;
      const fieldPattern =
        /^\s+(fileId|[A-Za-z][A-Za-z0-9]*(?:FileId|FileIdSnapshot))\s+String\??(?:\s|$)/gmu;
      for (const fieldMatch of body.matchAll(fieldPattern)) {
        // These fields reference the parent ContractArchiveFile identity, not a FileObject.
        if (
          (model === "ContractArchiveEvidenceFile" || model === "ContractV2ArchiveReview") &&
          fieldMatch[1] === "archiveFileId"
        ) continue;
        // Dedicated physical retention & exclusive-collision guards protect these files without disturbing sealed central closures.
        if (model === "ContractEconomicReviewFileReference" && fieldMatch[1] === "fileId") continue;
        if (model === "ProjectOwnerContractSupplement" && fieldMatch[1] === "fileId") continue;
        if (model === "ExternalContractApplicationFile" && fieldMatch[1] === "fileId") continue;
        // UserFormDraftAttachment is intentionally excluded from NON_RECEIPT_FILE_BINDINGS so formal submission
        // never self-collides with the user's own draft; orphan retention and owner-only download are enforced
        // directly in draft-retention.service.ts and file.service.ts.
        if (model === "UserFormDraftAttachment" && fieldMatch[1] === "fileId") continue;
        schemaBindings.push(`${model}.${fieldMatch[1]}`);
      }
    }

    const registered = NON_RECEIPT_FILE_BINDINGS.flatMap(
      ({ table, columns }) =>
        columns.map((column) => `${table}.${column}`)
    );
    expect(registered).toHaveLength(128);
    expect(registered).toContain("ExpenseClaimPaymentBatch.voucherFileId");
    expect(registered).toContain("RegisteredCompanyTransferExecution.voucherFileId");
    expect(registered).toContain("GeneralProcurement.archiveFileId");
    expect(registered).toContain("ContractArchiveEvidenceFile.fileId");
    expect(registered).toContain("TemporaryContractAdvanceAttachment.fileId");
    expect(registered).toContain("TemporaryContractAdvanceExecution.voucherFileId");
    expect(registered).toContain("TemporaryContractAdvanceRefund.voucherFileId");
    expect(registered).toContain("ProjectCashReturnRegistration.evidenceFileId");
    expect(registered).toContain("OfflinePaidBackfillRecord.approvalProofFileId");
    expect(registered).toContain("OfflinePaidBackfillRecord.paymentVoucherFileId");
    expect(registered).toContain("OfflinePaidBackfillRecord.invoiceFileId");
    expect(registered).toContain("OfflinePaidBackfillRecord.repaymentVoucherFileId");
    expect(registered).toContain("RegisteredFundAdvanceReceipt.evidenceFileId");
    expect(registered).toContain("NonOperatingIncomeRegistration.evidenceFileId");
    expect(registered).toContain("PrincipalRepaymentBackfillRecord.evidenceFileId");
    expect(registered).toContain("BankFeeRegistration.evidenceFileId");
    expect(registered).toContain("OutboundLoan.evidenceFileId");
    expect(registered).toContain("OutboundLoanDisbursement.voucherFileId");
    expect(registered).toContain("OutboundLoanRepayment.evidenceFileId");
    expect(registered).toContain("PaymentExecutionOutboundLoanOffset.crossPartyEvidenceFileId");
    expect(registered).toContain("OutboundLoanWriteOff.evidenceFileId");
    expect(registered).toContain("LoanBilateralOffsetRecord.evidenceFileId");
    expect(registered).toContain("ContractLegacyDebtOffset.evidenceFileId");
    expect(registered).toContain("CompanyPoolReceipt.evidenceFileId");
    expect(registered).toContain("GeneralProcurementCloseAttachment.fileId");
    expect(registered).toContain("SpotProcurementCloseAttachment.fileId");
    expect(registered).toContain("ContractInvoiceReceipt.attachmentFileId");
    expect(registered).toContain(
      "InvoiceEvidenceRepairResolution.replacementFileId"
    );
    expect([...registered].sort()).toEqual(
      schemaBindings.sort()
    );
  });

  it.each(["absent", "installed"] as const)("keeps regular file bindings readable with the voucher capability %s", async state => {
    const query = jest.fn(async (sql: Prisma.Sql) => {
      if (sql.text.includes("registered_payment_voucher_catalog")) return [{ state, signedContractFileBindings: "absent" }];
      if (!sql.text.includes("receipt_non_receipt_file_binding")) throw new Error("Unexpected binding query");
      if (sql.text.includes('FROM public."RegisteredPaymentVoucher"') !== (state === "installed")) {
        throw new Error("Voucher relation does not match the catalog");
      }
      return [{ fileId: "existing-binding" }];
    });
    const tx = { $queryRaw: query } as unknown as Prisma.TransactionClient;
    await expect(nonReceiptBusinessFileBindingIds(tx, ["existing-binding"])).resolves.toEqual(["existing-binding"]);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])("uses the fixed upward original voucher check only when executable (%s)", async executable => {
    const query = jest.fn(async (sql: Prisma.Sql) => {
      if (sql.text.includes("registered_payment_voucher_catalog")) return [{ state: "installed", ownerSettlementVoucher: true, signedContractFileBindings: "absent" }];
      if (sql.text.includes("has_function_privilege")) return [{ executable }];
      expect(sql.text).toContain('FROM public."RegisteredPaymentVoucher"');
      expect(sql.text).toContain(executable ? "jg_check_a08_direct_original_voucher_v1" : "jg_project_owner_settlement_voucher_bound");
      expect(sql.text).not.toContain(executable ? "jg_project_owner_settlement_voucher_bound" : "jg_check_a08_direct_original_voucher_v1");
      expect(sql.values.includes("fixed-version")).toBe(executable);
      return [{ fileId: "existing-binding" }];
    });
    const tx = { $queryRaw: query } as unknown as Prisma.TransactionClient;
    await expect(nonReceiptBusinessFileBindingIds(tx, ["existing-binding"], [], "fixed-version"))
      .resolves.toEqual(["existing-binding"]);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])("uses the permitted registered voucher helper for the current database role (read=%s)", async read => {
    const query = jest.fn(async (sql: Prisma.Sql) => {
      if (sql.text.includes("registered_payment_voucher_catalog")) return [{ state: "installed", ownerSettlementVoucher: true, signedContractFileBindings: "absent" }];
      if (sql.text.includes("has_function_privilege")) {
        expect(sql.text).toContain("current_user=session_user");
        expect(sql.text).not.toContain("jg_task01_runtime");
        return [{ executable: true }];
      }
      expect(sql.text).toContain(read ? "jg_read_registered_payment_voucher_binding_v1" : "jg_check_registered_payment_voucher_binding_v1");
      return [];
    });
    const tx = { $queryRaw: query } as unknown as Prisma.TransactionClient;
    await expect(nonReceiptBusinessFileBindingIds(tx, ["file-a"], [], undefined,
      { executionId: "execution-a", actorUserId: "actor-a", ...(read ? { read: true as const } : {}) })).resolves.toEqual([]);
  });

  it("omits both modern relations when the legacy registry is qualified", async () => {
    const query = jest.fn(async (sql: Prisma.Sql) => {
      if (sql.text.includes("registered_payment_voucher_catalog")) {
        return [{ state: "absent", signedContractFileBindings: "absent" }];
      }
      expect(sql.text).not.toMatch(/FROM (?:public\.)?"(?:ContractSignedChange|SignedContractSettlementAttachment)"/u);
      return [];
    });
    const tx = { $queryRaw: query } as unknown as Prisma.TransactionClient;
    await expect(nonReceiptBusinessFileBindingIds(tx, ["file-a"])).resolves.toEqual([]);
  });

  it("refuses to report a file unbound when the modern registry is unavailable", async () => {
    const query = jest.fn().mockResolvedValue([{ state: "installed", signedContractFileBindings: "unavailable" }]);
    const tx = { $queryRaw: query } as unknown as Prisma.TransactionClient;
    await expect(nonReceiptBusinessFileBindingIds(tx, ["file-a"])).rejects.toMatchObject({ status: 503 });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("stops before looking up bindings when the voucher installation is incomplete", async () => {
    const query = jest.fn().mockResolvedValue([{ state: "unavailable" }]);
    const tx = { $queryRaw: query } as unknown as Prisma.TransactionClient;
    await expect(nonReceiptBusinessFileBindingIds(tx, ["existing-binding"])).rejects.toMatchObject({ status: 503 });
    expect(query).toHaveBeenCalledTimes(1);
  });
});
