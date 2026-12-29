import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import {
  contractCounterpartyScanObjectPrefix,
  contractRichBodyObjectPrefix
} from "../file/contract-rich-body-file";
import { ContractOperatingSourceAdapter } from "./contract-operating-source.adapter";
import { ContractReadService } from "./contract-read.service";
import { ContractV2ArchiveService } from "./contract-v2-archive.service";
import { ContractVersionActivationService } from "./contract-version-activation.service";
import {
  convergeChangeSupplementToOriginalContract,
  isBridgedChangeSupplementCarrier,
  readOriginalContractEffectiveAmount
} from "./contract-supplement-convergence";
import { ContractRelationshipLedgerService } from "../contract-ledger/contract-relationship-ledger.service";
import { CONTRACT_SIGNED_CHANGE_SOURCE_TYPE } from "../operating-ledger/contract-signed-change-operating-source.adapter";

const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");

function pgError(pgCode: string) {
  return new Prisma.PrismaClientKnownRequestError(`PG error ${pgCode}`, {
    code: "P2010",
    clientVersion: "5.22.0",
    meta: { code: pgCode }
  });
}

function convergenceFixture(options?: {
  direction?: "increase" | "decrease" | "unchanged";
  amountYuan?: number;
  originalAmountYuan?: string;
  originalUnlimited?: boolean;
  priorSignedChangeEffectiveYuan?: string | null;
  originalVoided?: boolean;
  hasPendingSignedChange?: boolean;
}) {
  const projectId = "proj-1";
  const originalContractId = "orig-contract-1";
  const originalVersionId = "orig-version-1";
  const carrierContractId = "supp-contract-1";
  const carrierVersionId = "supp-version-1";
  const direction = options?.direction ?? "increase";
  const amountYuan = direction === "unchanged" ? 0 : (options?.amountYuan ?? 500);
  const deltaStr =
    direction === "unchanged"
      ? "0.0000"
      : `${direction === "decrease" ? "-" : ""}${amountYuan.toFixed(4)}`;

  const originalContract = {
    id: originalContractId,
    projectId,
    name: "主体钢材采购合同",
    code: "HT-2026-001",
    temporaryCode: null,
    voidedAt: options?.originalVoided ? new Date("2026-11-01T00:00:00Z") : null
  };
  const originalVersion = {
    id: originalVersionId,
    contractId: originalContractId,
    versionNo: 1,
    status: "effective",
    draftRevision: 2,
    pricingNature: options?.originalUnlimited ? "framework" : "fixed_total",
    amountLimitType: options?.originalUnlimited ? "unlimited" : "capped",
    numericProtocolVersion: 2,
    amountYuan: options?.originalUnlimited ? null : new Prisma.Decimal(options?.originalAmountYuan ?? "1000.0000"),
    amountCents: options?.originalUnlimited ? 0n : BigInt(Math.round(Number(options?.originalAmountYuan ?? "1000") * 100))
  };
  const carrierContract = {
    id: carrierContractId,
    projectId,
    name: "钢材补充协议一",
    code: "HT-2026-002",
    temporaryCode: null,
    contractTypeKey: "change_supplement"
  };
  const carrierVersion = {
    id: carrierVersionId,
    contractId: carrierContractId,
    draftRevision: 1,
    numericProtocolVersion: 2,
    amountCents: BigInt(Math.round(amountYuan * 100)),
    amountYuan: new Prisma.Decimal(amountYuan.toFixed(4)),
    draftData: {
      simpleForm: {
        contractName: "钢材补充协议一",
        contractNo: "HT-2026-002",
        contractTypeKey: "change_supplement",
        changeDirection: direction,
        changeAmountDeltaYuan: deltaStr,
        amountYuan,
        paymentTermsText: "按月对账后 15 日内付款"
      },
      simpleOriginalContract: {
        id: originalContractId,
        versionId: originalVersionId,
        name: originalContract.name,
        code: originalContract.code
      }
    } as Record<string, unknown>
  };

  const formalFiles: Array<Record<string, unknown>> = [];
  const signedChanges: Array<Record<string, unknown>> = [];
  if (options?.priorSignedChangeEffectiveYuan) {
    signedChanges.push({
      id: "prior-change-1",
      contractId: originalContractId,
      baseVersionId: originalVersionId,
      appendixFormalFileId: "prior-formal-1",
      sequenceNo: 1,
      status: "approved",
      summary: "历史补充协议",
      paymentAgreementText: null,
      amountDeltaYuan: new Prisma.Decimal("0.0000"),
      precedingAmountYuan: new Prisma.Decimal(options.originalAmountYuan ?? "1000.0000"),
      effectiveAmountYuan: new Prisma.Decimal(options.priorSignedChangeEffectiveYuan),
      submittedByUserId: "staff-1",
      reviewedByUserId: "director-1",
      reviewedAt: new Date("2026-11-10T00:00:00Z"),
      reviewReason: null,
      createdAt: new Date("2026-11-10T00:00:00Z")
    });
  }
  if (options?.hasPendingSignedChange) {
    signedChanges.push({
      id: "pending-change-1",
      contractId: originalContractId,
      baseVersionId: originalVersionId,
      appendixFormalFileId: "pending-formal-1",
      sequenceNo: signedChanges.length + 1,
      status: "pending_review",
      summary: "手工待复核补充协议",
      paymentAgreementText: null,
      amountDeltaYuan: new Prisma.Decimal("100.0000"),
      precedingAmountYuan: new Prisma.Decimal("1000.0000"),
      effectiveAmountYuan: new Prisma.Decimal("1100.0000"),
      submittedByUserId: "staff-1",
      reviewedByUserId: null,
      reviewedAt: null,
      reviewReason: null,
      createdAt: new Date("2026-11-11T00:00:00Z")
    });
  }

  const tx = {
    $queryRaw: jest.fn<Promise<unknown[]>, [Prisma.Sql | TemplateStringsArray, ...unknown[]]>(async () => []),
    contract: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === originalContractId ? originalContract : null
      ),
      findFirst: jest.fn(async ({ where }: { where: { id: string; projectId: string; voidedAt: null } }) =>
        where.id === originalContractId && !originalContract.voidedAt ? originalContract : null
      )
    },
    contractVersion: {
      findFirst: jest.fn(async ({ where }: { where: { contractId: string; status: string } }) =>
        where.contractId === originalContractId && where.status === "effective" ? originalVersion : null
      ),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: { draftData: Record<string, unknown> } }) => {
        if (where.id === carrierVersionId) {
          carrierVersion.draftData = data.draftData;
        }
        return carrierVersion;
      })
    },
    contractFormalFile: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        formalFiles.push({ ...data });
        return data;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const target = formalFiles.find(item => item.id === where.id);
        if (target) Object.assign(target, data);
        return target;
      })
    },
    contractSignedChange: {
      findFirst: jest.fn(async ({ where, orderBy }: { where: Record<string, unknown>; orderBy?: { sequenceNo?: "desc" } }) => {
        const matched = signedChanges.filter(item =>
          (!where.contractId || item.contractId === where.contractId) &&
          (!where.baseVersionId || item.baseVersionId === where.baseVersionId) &&
          (!where.status || item.status === where.status)
        );
        if (orderBy?.sequenceNo === "desc") {
          matched.sort((left, right) => Number(right.sequenceNo) - Number(left.sequenceNo));
        }
        return matched[0] ?? null;
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { ...data, createdAt: new Date("2026-12-07T02:00:00Z") };
        signedChanges.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const target = signedChanges.find(item => item.id === where.id);
        if (target) Object.assign(target, data);
        return target;
      })
    },
    approvalActionLog: {
      findMany: jest.fn(async () => [{ actorUserId: "director-1" }])
    },
    position: {
      findMany: jest.fn(async () => [{ id: "pos-director", key: "contract_director" }])
    },
    userPosition: {
      findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
        where.userId === "director-1" ? [{ userId: "director-1" }] : []
      )
    }
  };

  const audit = { record: jest.fn() };
  const operatingSources = {
    appendConfirmedSourceIfEnabledInTransaction: jest.fn(async () => undefined)
  };
  const appendixFile = {
    fileId: "appendix-file-copy-1",
    contentSha256: "a".repeat(64),
    sizeBytes: 2048,
    pageCount: 2
  };

  return {
    tx,
    originalContract,
    originalVersion,
    carrierContract,
    carrierVersion,
    formalFiles,
    signedChanges,
    audit,
    operatingSources,
    appendixFile
  };
}

describe("contract-supplement-convergence", () => {
  const prevWitnessKey = process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;

  beforeEach(() => {
    delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
  });

  afterAll(() => {
    if (prevWitnessKey === undefined) delete process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY;
    else process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = prevWitnessKey;
  });

  it("bridges an increase change_supplement into original contract ContractSignedChange + signed_change_appendix + operating ledger, and is idempotent", async () => {
    const f = convergenceFixture({ direction: "increase", amountYuan: 250, originalAmountYuan: "1000.0000" });
    const convergedAt = new Date("2026-12-07T02:00:00Z");

    const first = await convergeChangeSupplementToOriginalContract(f.tx as never, {
      carrierContract: f.carrierContract,
      carrierVersion: f.carrierVersion as never,
      actorUserId: "staff-1",
      submitterUserId: "staff-1",
      approvalInstanceId: "round-1",
      appendixFile: f.appendixFile,
      convergedAt,
      audit: f.audit,
      operatingSources: f.operatingSources as never
    });

    expect(first).toMatchObject({
      originalContractId: f.originalContract.id,
      originalVersionId: f.originalVersion.id,
      appendixFileId: f.appendixFile.fileId,
      amountDeltaYuan: "250.0000"
    });
    expect(f.formalFiles).toHaveLength(1);
    expect(f.formalFiles[0]).toMatchObject({
      contractVersionId: f.originalVersion.id,
      purpose: "signed_change_appendix",
      fileId: f.appendixFile.fileId,
      status: "active",
      uploadedByUserId: "staff-1",
      confirmedByUserId: "director-1",
      confirmedAt: convergedAt
    });
    expect(f.signedChanges).toHaveLength(1);
    expect(f.signedChanges[0]).toMatchObject({
      contractId: f.originalContract.id,
      baseVersionId: f.originalVersion.id,
      status: "approved",
      sequenceNo: 1,
      submittedByUserId: "staff-1",
      reviewedByUserId: "director-1",
      paymentAgreementText: "按月对账后 15 日内付款"
    });
    expect((f.signedChanges[0].amountDeltaYuan as Prisma.Decimal).toFixed(4)).toBe("250.0000");
    expect((f.signedChanges[0].precedingAmountYuan as Prisma.Decimal).toFixed(4)).toBe("1000.0000");
    expect((f.signedChanges[0].effectiveAmountYuan as Prisma.Decimal).toFixed(4)).toBe("1250.0000");
    expect(f.operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledWith(
      f.tx,
      {
        projectId: f.originalContract.projectId,
        sourceType: CONTRACT_SIGNED_CHANGE_SOURCE_TYPE,
        sourceBusinessId: first!.signedChangeId
      },
      "staff-1"
    );
    expect(isBridgedChangeSupplementCarrier(f.carrierContract, { ...f.carrierVersion, status: "effective" })).toBe(true);

    // Second invocation is idempotent: zero duplicate rows or operating appends.
    const second = await convergeChangeSupplementToOriginalContract(f.tx as never, {
      carrierContract: f.carrierContract,
      carrierVersion: f.carrierVersion as never,
      actorUserId: "staff-1",
      submitterUserId: "staff-1",
      approvalInstanceId: "round-1",
      appendixFile: f.appendixFile,
      convergedAt,
      audit: f.audit,
      operatingSources: f.operatingSources as never
    });
    expect(second).toEqual(first);
    expect(f.signedChanges).toHaveLength(1);
    expect(f.operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(1);
  });

  it("bridges a decrease change_supplement with negative delta against prior approved signed change effective amount", async () => {
    const f = convergenceFixture({
      direction: "decrease",
      amountYuan: 300,
      originalAmountYuan: "1000.0000",
      priorSignedChangeEffectiveYuan: "1200.0000"
    });
    const converged = await convergeChangeSupplementToOriginalContract(f.tx as never, {
      carrierContract: f.carrierContract,
      carrierVersion: f.carrierVersion as never,
      actorUserId: "staff-1",
      submitterUserId: "staff-1",
      reviewerUserId: "director-1",
      appendixFile: f.appendixFile,
      convergedAt: new Date("2026-12-07T02:00:00Z"),
      audit: f.audit,
      operatingSources: f.operatingSources as never
    });

    expect(converged?.amountDeltaYuan).toBe("-300.0000");
    const created = f.signedChanges[1];
    expect(created.sequenceNo).toBe(2);
    expect((created.amountDeltaYuan as Prisma.Decimal).toFixed(4)).toBe("-300.0000");
    expect((created.precedingAmountYuan as Prisma.Decimal).toFixed(4)).toBe("1200.0000");
    expect((created.effectiveAmountYuan as Prisma.Decimal).toFixed(4)).toBe("900.0000");
    expect(f.operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(1);
  });

  it("bridges an unchanged change_supplement with 0.0000 delta and skips operating ledger append", async () => {
    const f = convergenceFixture({ direction: "unchanged", amountYuan: 0, originalAmountYuan: "1000.0000" });
    const converged = await convergeChangeSupplementToOriginalContract(f.tx as never, {
      carrierContract: f.carrierContract,
      carrierVersion: f.carrierVersion as never,
      actorUserId: "staff-1",
      submitterUserId: "staff-1",
      reviewerUserId: "director-1",
      appendixFile: f.appendixFile,
      convergedAt: new Date("2026-12-07T02:00:00Z"),
      audit: f.audit,
      operatingSources: f.operatingSources as never
    });

    expect(converged?.amountDeltaYuan).toBe("0.0000");
    expect((f.signedChanges[0].effectiveAmountYuan as Prisma.Decimal).toFixed(4)).toBe("1000.0000");
    expect(f.operatingSources.appendConfirmedSourceIfEnabledInTransaction).not.toHaveBeenCalled();
  });

  it("rejects over-decrease, voided original contract, and pending manual signed change", async () => {
    const over = convergenceFixture({ direction: "decrease", amountYuan: 1500, originalAmountYuan: "1000.0000" });
    await expect(
      convergeChangeSupplementToOriginalContract(over.tx as never, {
        carrierContract: over.carrierContract,
        carrierVersion: over.carrierVersion as never,
        actorUserId: "staff-1",
        submitterUserId: "staff-1",
        reviewerUserId: "director-1",
        appendixFile: over.appendixFile,
        convergedAt: new Date("2026-12-07T02:00:00Z")
      })
    ).rejects.toThrow(ConflictException);

    const voided = convergenceFixture({ originalVoided: true });
    await expect(
      convergeChangeSupplementToOriginalContract(voided.tx as never, {
        carrierContract: voided.carrierContract,
        carrierVersion: voided.carrierVersion as never,
        actorUserId: "staff-1",
        submitterUserId: "staff-1",
        reviewerUserId: "director-1",
        appendixFile: voided.appendixFile,
        convergedAt: new Date("2026-12-07T02:00:00Z")
      })
    ).rejects.toThrow(/原合同已作废/u);

    const pending = convergenceFixture({ hasPendingSignedChange: true });
    await expect(
      convergeChangeSupplementToOriginalContract(pending.tx as never, {
        carrierContract: pending.carrierContract,
        carrierVersion: pending.carrierVersion as never,
        actorUserId: "staff-1",
        submitterUserId: "staff-1",
        reviewerUserId: "director-1",
        appendixFile: pending.appendixFile,
        convergedAt: new Date("2026-12-07T02:00:00Z")
      })
    ).rejects.toThrow(/已有待复核的补充协议/u);
  });

  it("uses witness RPCs when witness key is set, fails closed on 42501, and falls back only on 42883", async () => {
    process.env.CONTRACT_SIGNED_CHANGE_SUBMIT_WITNESS_KEY = "b".repeat(64);
    const f42501 = convergenceFixture({ direction: "increase", amountYuan: 100 });
    f42501.tx.$queryRaw.mockImplementation(async (sql: Prisma.Sql | TemplateStringsArray) => {
      const text = Array.isArray(sql) ? sql.join("") : (sql as Prisma.Sql).text;
      if (text.includes("current_database")) {
        return [{ database: "jg", role: "app", xid: "1", backend: "2", expires: "1700000030" }];
      }
      if (text.includes("jg_submit_contract_signed_change_v1")) {
        throw pgError("42501");
      }
      return [];
    });

    await expect(
      convergeChangeSupplementToOriginalContract(f42501.tx as never, {
        carrierContract: f42501.carrierContract,
        carrierVersion: f42501.carrierVersion as never,
        actorUserId: "staff-1",
        submitterUserId: "staff-1",
        reviewerUserId: "director-1",
        appendixFile: f42501.appendixFile,
        convergedAt: new Date("2026-12-07T02:00:00Z")
      })
    ).rejects.toThrow(ForbiddenException);
    expect(f42501.tx.contractSignedChange.create).not.toHaveBeenCalled();

    const f42883 = convergenceFixture({ direction: "increase", amountYuan: 100 });
    f42883.tx.$queryRaw.mockImplementation(async (sql: Prisma.Sql | TemplateStringsArray) => {
      const text = Array.isArray(sql) ? sql.join("") : (sql as Prisma.Sql).text;
      if (text.includes("current_database")) {
        return [{ database: "jg", role: "app", xid: "1", backend: "2", expires: "1700000030" }];
      }
      if (text.includes("jg_submit_contract_signed_change_v1")) {
        throw pgError("42883");
      }
      return [];
    });
    const fallbackResult = await convergeChangeSupplementToOriginalContract(f42883.tx as never, {
      carrierContract: f42883.carrierContract,
      carrierVersion: f42883.carrierVersion as never,
      actorUserId: "staff-1",
      submitterUserId: "staff-1",
      reviewerUserId: "director-1",
      appendixFile: f42883.appendixFile,
      convergedAt: new Date("2026-12-07T02:00:00Z")
    });
    expect(fallbackResult?.amountDeltaYuan).toBe("100.0000");
    expect(f42883.tx.contractSignedChange.create).toHaveBeenCalledTimes(1);
  });

  it("readOriginalContractEffectiveAmount falls back to table read on 42883 and fails closed on 42501", async () => {
    const f = convergenceFixture({ originalAmountYuan: "1000.0000", priorSignedChangeEffectiveYuan: "1450.0000" });
    f.tx.$queryRaw.mockRejectedValueOnce(pgError("42883"));
    const summary = await readOriginalContractEffectiveAmount(f.tx as never, f.originalContract.id, f.originalContract.projectId);
    expect(summary?.currentEffectiveAmountYuan).toBe("1450.0000");

    f.tx.$queryRaw.mockRejectedValueOnce(pgError("42501"));
    await expect(
      readOriginalContractEffectiveAmount(f.tx as never, f.originalContract.id, f.originalContract.projectId)
    ).rejects.toThrow(ForbiddenException);
  });

  it("ContractV2ArchiveService archives a change_supplement carrier with dedicated appendix copy and bridges to original contract without duplicate contract_version operating fact", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const pdfBuffer = Buffer.from(await doc.save());
    const date = new Date("2026-12-07T02:00:00Z");
    const projectId = "proj-1";
    const carrierContractId = randomUUID();
    const carrierVersionId = randomUUID();
    const origContractId = randomUUID();
    const origVersionId = randomUUID();
    const roundId = randomUUID();
    const taskId = randomUUID();

    const files = new Map<string, {
      id: string; originalName: string; mimeType: string; sizeBytes: number;
      contentSha256: string; storageStatus: string; objectKey: string; buffer: Buffer;
    }>();
    const addFile = (id: string, originalName: string, objectKey: string) => {
      const item = {
        id, originalName, mimeType: "application/pdf", sizeBytes: pdfBuffer.length,
        contentSha256: sha(pdfBuffer), storageStatus: "active", objectKey, buffer: pdfBuffer
      };
      files.set(id, item);
      return item;
    };
    const bodyPdf = addFile(randomUUID(), "正文.pdf", `${contractRichBodyObjectPrefix(carrierVersionId)}body.pdf`);
    const scanPdf = addFile(randomUUID(), "回传.pdf", `${contractCounterpartyScanObjectPrefix(carrierVersionId)}scan.pdf`);
    const signedPdf = addFile(randomUUID(), "双方盖章补充协议.pdf", "uploads/signed.pdf");

    const origContract = {
      id: origContractId, projectId, name: "原合同", code: "HT-ORIG", temporaryCode: null, voidedAt: null
    };
    const origVersion = {
      id: origVersionId, contractId: origContractId, versionNo: 1, status: "effective", draftRevision: 1,
      pricingNature: "fixed_total", amountLimitType: "capped", numericProtocolVersion: 2,
      amountYuan: new Prisma.Decimal("5000.0000"), amountCents: 500000n
    };
    const carrierContract = {
      id: carrierContractId, projectId, name: "减项补充协议", code: "HT-SUPP-1", temporaryCode: null,
      ownerUserId: "handler", source: "system", contractTypeKey: "change_supplement", counterparty: "乙方", voidedAt: null
    };
    const company = {
      id: "company-v1", companyEntityId: "company-1", name: "我方公司", projectParticipatingCompanyId: "part-1"
    };
    const carrierVersion = {
      id: carrierVersionId, contractId: carrierContractId, versionNo: 1, changeType: "original",
      supersedesVersionId: null, status: "seal_approved_pending_archive", numericProtocolVersion: 2,
      draftRevision: 2, documentContentRevision: 1, documentContentFingerprint: "f".repeat(64),
      signingSubjectType: "our_company", companyEntityVersionId: company.id, companyEntityIdSnapshot: company.companyEntityId,
      amountLimitType: "capped", pricingNature: "fixed_total", amountSource: "manual",
      amountCents: 120000n, amountYuan: new Prisma.Decimal("1200.0000"),
      draftData: {
        simpleForm: {
          contractName: "减项补充协议", contractNo: "HT-SUPP-1", contractTypeKey: "change_supplement",
          changeDirection: "decrease", changeAmountDeltaYuan: "-1200.0000", amountYuan: 1200,
          paymentTermsText: "减项后按新进度付款"
        },
        simpleOriginalContract: { id: origContractId, versionId: origVersionId, name: "原合同", code: "HT-ORIG" }
      } as Record<string, unknown>
    };
    const richBodyDocument = {
      schemaVersion: 1,
      title: "减项补充协议",
      templateKey: "change_supplement",
      html: "<p>减项补充协议正文</p>",
      plainTextExcerpt: "减项补充协议正文",
      sourceFormSha256: "e".repeat(64),
      contentSha256: carrierVersion.documentContentFingerprint,
      revision: 1,
      generatedAt: date.toISOString(),
      updatedAt: date.toISOString(),
      updatedByUserId: "handler",
      pdfFileId: bodyPdf.id,
      pdfSha256: bodyPdf.contentSha256,
      pdfFileName: bodyPdf.originalName,
      pdfSizeBytes: bodyPdf.sizeBytes
    };
    const submissionSnapshot = {
      submissionProtocolVersion: 2,
      contractVersionId: carrierVersionId, draftRevision: 2, documentContentRevision: 1,
      documentContentFingerprint: carrierVersion.documentContentFingerprint,
      bodySource: "rich_html_pdf",
      signingIdentity: { relationship: "inside", company },
      draftData: {
        ...carrierVersion.draftData,
        richBodyDocument,
        richCounterpartySignedFileIds: [scanPdf.id]
      },
      richBodyDocumentMeta: {
        revision: 1,
        contentSha256: carrierVersion.documentContentFingerprint,
        pdfFileId: bodyPdf.id,
        pdfSha256: bodyPdf.contentSha256
      },
      requestedCounterpartySignedFileIds: [scanPdf.id],
      files: [{ fileId: bodyPdf.id, mimeType: bodyPdf.mimeType, sizeBytes: bodyPdf.sizeBytes, contentSha256: bodyPdf.contentSha256 }],
      counterpartySignedFiles: [{ fileId: scanPdf.id, displayOrder: 0, originalName: scanPdf.originalName, mimeType: scanPdf.mimeType, sizeBytes: scanPdf.sizeBytes, contentSha256: scanPdf.contentSha256 }],
      parties: [], paymentTerms: null, taxFacts: {}
    };
    const round = {
      id: roundId, businessId: carrierVersionId, businessType: "contract_version", flowType: "contract.approve",
      applicantUserId: "handler", status: "approved",
      frozenNodes: [{
        protocolVersion: 1, executionMode: "parallel", name: "合同部主管", mode: "any",
        roleKeys: ["contract_director"], approvedRoleKeys: ["contract_director"],
        submissionSnapshot
      }]
    };
    const task = {
      id: taskId, contractVersionId: carrierVersionId, approvalInstanceId: roundId,
      handlerUserId: "handler", status: "completed", completedAt: date, completedByUserId: "director-1"
    };
    let archiveRecord: Record<string, unknown> | undefined;
    const evidenceFiles: Array<Record<string, unknown>> = [];
    const formalFiles: Array<Record<string, unknown>> = [];
    const signedChanges: Array<Record<string, unknown>> = [];

    const tx = {
      $queryRaw: jest.fn(async (sql: Prisma.Sql) =>
        sql.text.includes("pg_try_advisory_xact_lock") ? [{ acquired: true }] : []
      ),
      contractVersion: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          where.id === carrierVersionId ? carrierVersion : where.id === origVersionId ? origVersion : null
        ),
        findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) =>
          where.id === carrierVersionId ? carrierVersion : origVersion
        ),
        findFirst: jest.fn(async ({ where }: { where: { contractId: string; status: string } }) =>
          where.contractId === origContractId && where.status === "effective" ? origVersion : null
        ),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          if (where.id === carrierVersionId) Object.assign(carrierVersion, data);
          return carrierVersion;
        })
      },
      contract: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          where.id === carrierContractId ? carrierContract : where.id === origContractId ? origContract : null
        ),
        findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) =>
          where.id === carrierContractId ? carrierContract : origContract
        )
      },
      project: {
        findUniqueOrThrow: jest.fn(async () => ({
          id: projectId, isActive: true, operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00Z")
        }))
      },
      projectParticipatingCompany: {
        findUnique: jest.fn(async () => ({
          id: "part-1", projectId, companyEntityId: company.companyEntityId,
          companyEntityVersionId: company.id, effectiveFrom: new Date("2026-01-01T00:00:00Z"), endedAt: null
        }))
      },
      user: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, isActive: true })) },
      position: {
        findUnique: jest.fn(async () => ({ id: "pos-director", key: "contract_director" })),
        findMany: jest.fn(async () => [{ id: "pos-director", key: "contract_director" }])
      },
      userPosition: {
        findFirst: jest.fn(async ({ where }: { where: { userId: string } }) => where.userId === "director-1" ? { id: "up-dir" } : null),
        findMany: jest.fn(async ({ where }: { where: { userId: string } }) => where.userId === "director-1" ? [{ userId: "director-1" }] : [])
      },
      projectMember: { findFirst: jest.fn(async ({ where }: { where?: { userId?: string } } = {}) => where?.userId === "handler" ? { id: "pm-1" } : null) },
      contractV2ArchiveReview: (() => {
        const rows: Array<Record<string, unknown>> = [];
        return {
          findUnique: jest.fn(async ({ where }: { where: { id: string } }) => rows.find(row => row.id === where.id) ?? null),
          findFirst: jest.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
            rows.find(row => (!where?.contractVersionId || row.contractVersionId === where.contractVersionId) && (!where?.status || row.status === where.status)) ?? null
          ),
          create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            const row = { id: randomUUID(), createdAt: new Date(), updatedAt: new Date(), ...data };
            rows.push(row);
            return row;
          }),
          update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
            const row = rows.find(item => item.id === where.id);
            if (row) Object.assign(row, data);
            return row;
          })
        };
      })(),
      approvalInstance: { findUnique: jest.fn(async () => round) },
      approvalActionLog: { findMany: jest.fn(async () => [{ actorUserId: "director-1" }]) },
      contractSealTask: { findUnique: jest.fn(async () => task) },
      contractArchiveFile: {
        findUnique: jest.fn(async () => archiveRecord),
        count: jest.fn(async () => (archiveRecord ? 1 : 0)),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          archiveRecord = {
            ...data,
            authoritySha256: "b".repeat(64),
            fileManifestSha256: "c".repeat(64),
            authoritySnapshot: { ...(data.authoritySnapshot as Record<string, unknown>), sourceBasisSha256: "d".repeat(64) }
          };
          return archiveRecord;
        })
      },
      contractArchiveEvidenceFile: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          evidenceFiles.push(data);
          return data;
        }),
        findMany: jest.fn(async () => evidenceFiles)
      },
      contractEconomicReview: { findMany: jest.fn(async () => []) },
      paymentTermsVersion: { updateMany: jest.fn(async () => ({ count: 1 })) },
      fileObject: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => files.get(where.id) ?? null),
        findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) => files.get(where.id)!),
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.flatMap(id => files.get(id) ?? [])
        )
      },
      contractDraftAttachment: {
        findMany: jest.fn(async () => [{ fileId: scanPdf.id, slotKey: "counterparty_signed", displayOrder: 0 }])
      },
      contractFormalFile: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { formalFiles.push({ ...data }); return data; }),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const item = formalFiles.find(row => row.id === where.id);
          if (item) Object.assign(item, data);
          return item;
        })
      },
      contractSignedChange: {
        findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
          signedChanges.find(row =>
            (!where.contractId || row.contractId === where.contractId) &&
            (!where.status || row.status === where.status)
          ) ?? null
        ),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { signedChanges.push({ ...data }); return data; }),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const item = signedChanges.find(row => row.id === where.id);
          if (item) Object.assign(item, data);
          return item;
        })
      }
    };
    const prisma = { ...tx, $transaction: <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
    const operatingSources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn(async () => undefined) };
    const fileService = {
      getFileBuffer: jest.fn(async (id: string) => ({ file: files.get(id)!, buffer: files.get(id)!.buffer })),
      uploadPrivateFile: jest.fn(async ({ originalName }: { originalName: string }) =>
        addFile(randomUUID(), originalName, `uploads/appendix-copy/${randomUUID()}.pdf`)
      ),
      assertCanAttachUnlinkedFile: jest.fn(async () => undefined),
      discardUnlinkedGeneratedFiles: jest.fn(async () => undefined)
    };
    const audit = { record: jest.fn() };
    const activation = new ContractVersionActivationService(operatingSources as never);
    const archiveService = new ContractV2ArchiveService(
      prisma as never,
      fileService as never,
      audit as never,
      activation,
      undefined,
      undefined,
      undefined,
      operatingSources as never
    );

    await expect(
      archiveService.archive(carrierVersionId, "handler", {
        archiveProtocolVersion: 2,
        archiveSource: "generated_approval",
        idempotencyKey: randomUUID(),
        expectedApprovalInstanceId: roundId,
        expectedSealTaskId: taskId,
        documentContentRevision: 1,
        documentContentFingerprint: carrierVersion.documentContentFingerprint,
        confirmedMatchingSignedDocument: true,
        fileIds: [signedPdf.id]
      })
    ).rejects.toThrow(/合同部主管二次确认/u);

    const submitted = await archiveService.submitForDirectorConfirm(carrierVersionId, "handler", {
      expectedApprovalInstanceId: roundId,
      expectedSealTaskId: taskId,
      documentContentRevision: 1,
      documentContentFingerprint: carrierVersion.documentContentFingerprint,
      confirmedMatchingSignedDocument: true,
      fileIds: [signedPdf.id]
    });
    const res = await archiveService.confirmSubmission(carrierVersionId, submitted.reviewId, "director-1", {
      idempotencyKey: randomUUID(),
      confirmedMatchingSignedDocument: true
    });

    expect(res).toMatchObject({ status: "effective", fileIds: [signedPdf.id] });
    expect(fileService.uploadPrivateFile).toHaveBeenCalledTimes(1);
    expect(formalFiles[0].fileId).not.toBe(signedPdf.id);
    expect(signedChanges).toHaveLength(1);
    expect((signedChanges[0].amountDeltaYuan as Prisma.Decimal).toFixed(4)).toBe("-1200.0000");
    expect((signedChanges[0].effectiveAmountYuan as Prisma.Decimal).toFixed(4)).toBe("3800.0000");
    // Only the contract_signed_change operating fact is appended — NEVER a duplicate contract_version fact!
    expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(1);
    expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ sourceType: CONTRACT_SIGNED_CHANGE_SOURCE_TYPE, sourceBusinessId: signedChanges[0].id }),
      "director-1"
    );
    const frozenAuthority = (archiveRecord as Record<string, unknown> | undefined)?.authoritySnapshot as Record<string, unknown> | undefined;
    expect(frozenAuthority?.operatingConsequence).toMatchObject({
      mode: "not_applicable",
      expectedSource: null
    });
  });

  it("prevents double-counting bridged change_supplement carriers across operating adapter, relationship ledger, and contract read service", async () => {
    const projectId = "proj-1";
    const originalContract = {
      id: "c-orig", projectId, code: "HT-001", temporaryCode: null, name: "原合同",
      counterparty: "供货商", contractTypeKey: "material_purchase", ownerUserId: "u1",
      voidedAt: null, source: "system", updatedAt: new Date("2026-12-01T00:00:00Z")
    };
    const bridgedCarrier = {
      id: "c-supp", projectId, code: "HT-002", temporaryCode: null, name: "补充协议",
      counterparty: "供货商", contractTypeKey: "change_supplement", ownerUserId: "u1",
      voidedAt: null, source: "system", updatedAt: new Date("2026-12-02T00:00:00Z")
    };
    const originalVersion = {
      id: "v-orig", contractId: "c-orig", versionNo: 1, status: "effective", changeType: "original",
      signingSubjectType: "our_company", companyEntityIdSnapshot: "co-1", companyEntityNameSnapshot: "我方公司",
      amountLimitType: "capped", numericProtocolVersion: 2, amountCents: 100000n,
      amountYuan: new Prisma.Decimal("1000.0000"), effectiveAt: new Date("2026-12-01T00:00:00Z"),
      updatedAt: new Date("2026-12-01T00:00:00Z"), draftData: {}
    };
    const bridgedVersion = {
      id: "v-supp", contractId: "c-supp", versionNo: 1, status: "effective", changeType: "original",
      signingSubjectType: "our_company", companyEntityIdSnapshot: "co-1", companyEntityNameSnapshot: "我方公司",
      amountLimitType: "capped", numericProtocolVersion: 2, amountCents: 30000n,
      amountYuan: new Prisma.Decimal("300.0000"), effectiveAt: new Date("2026-12-02T00:00:00Z"),
      updatedAt: new Date("2026-12-02T00:00:00Z"),
      draftData: {
        simpleOriginalContract: { id: "c-orig", versionId: "v-orig", name: "原合同", code: "HT-001" },
        simpleOriginalContractConvergence: {
          originalContractId: "c-orig", originalVersionId: "v-orig", signedChangeId: "sc-1",
          appendixFormalFileId: "ff-1", appendixFileId: "f-1", amountDeltaYuan: "-300.0000",
          convergedAt: "2026-12-02T00:00:00.000Z"
        }
      }
    };

    // 1. ContractOperatingSourceAdapter skips the bridged carrier
    const adapter = new ContractOperatingSourceAdapter();
    const adapterTx = {
      contractVersion: { findUnique: jest.fn(async () => bridgedVersion), findUniqueOrThrow: jest.fn(async () => bridgedVersion) },
      contract: { findFirst: jest.fn(async () => bridgedCarrier), findUniqueOrThrow: jest.fn(async () => bridgedCarrier) }
    };
    expect(
      await adapter.readSourceSnapshot(adapterTx as never, { projectId, sourceType: "contract_version", sourceBusinessId: "v-supp" })
    ).toBeNull();

    // 2. ContractRelationshipLedgerService skips bridged carrier and shows original contract net effective 700.00
    const ledgerTx = {
      project: { findMany: jest.fn(async () => [{ id: projectId, name: "项目一" }]) },
      contract: { findMany: jest.fn(async () => [originalContract, bridgedCarrier]) },
      contractVersion: { findMany: jest.fn(async () => [originalVersion, bridgedVersion]) },
      projectAffiliateContractFact: { findMany: jest.fn(async () => []) },
      projectAffiliateCompanyContract: { findMany: jest.fn(async () => []) },
      projectAffiliateSettlementFact: { findMany: jest.fn(async () => []) },
      upwardContractAmountRevision: { findMany: jest.fn(async () => []) },
      projectOwnerContract: { findMany: jest.fn(async () => []) },
      contractEconomicReview: { findMany: jest.fn(async () => []) },
      contractSignedChange: {
        findMany: jest.fn(async () => [{
          contractId: "c-orig", baseVersionId: "v-orig", status: "approved",
          amountDeltaYuan: new Prisma.Decimal("-300.0000"), reviewedAt: new Date("2026-12-02T00:00:00Z")
        }])
      }
    };
    const relLedger = new ContractRelationshipLedgerService(
      { $transaction: <T>(fn: (tx: typeof ledgerTx) => Promise<T>) => fn(ledgerTx) } as never,
      {
        visibleProjectIdsInTransaction: jest.fn(async () => [projectId]),
        effectiveRoleKeysByProjectInTransaction: jest.fn(async () => new Map([[projectId, ["contract_director"]]]))
      } as never
    );
    const relResult = await relLedger.list("director-1", { projectId, section: "contracts", asOf: "2026-12-07" });
    expect(relResult.rows).toHaveLength(1);
    expect(relResult.rows[0]).toMatchObject({ id: "v-orig", amountCents: "70000" });

    // 3. ContractReadService.listRecent skips bridged carrier and shows original contract effective 700.00
    const readPrisma = {
      contract: { findMany: jest.fn(async () => [originalContract, bridgedCarrier]) },
      contractVersion: { findMany: jest.fn(async () => [originalVersion, bridgedVersion]) },
      paymentTermsVersion: { findMany: jest.fn(async () => []) },
      project: { findMany: jest.fn(async () => [{ id: projectId, name: "项目一" }]) },
      contractTakeover: { findMany: jest.fn(async () => []) },
      contractFormalFile: { findMany: jest.fn(async () => []) },
      contractArchiveFile: { findMany: jest.fn(async () => []) },
      approvalInstance: { findMany: jest.fn(async () => []) },
      contractSealTask: { findMany: jest.fn(async () => []) },
      settlement: { findMany: jest.fn(async () => []) },
      paymentRequest: { findMany: jest.fn(async () => []) },
      contractSignedChange: {
        findMany: jest.fn(async () => [{
          contractId: "c-orig", baseVersionId: "v-orig", status: "approved",
          sequenceNo: 1, effectiveAmountYuan: new Prisma.Decimal("700.0000")
        }])
      },
      user: { findMany: jest.fn(async () => [{ id: "u1", name: "经办人" }]) },
      userPosition: { findMany: jest.fn(async () => []) },
      projectMember: { findMany: jest.fn(async () => [{ projectId, positionKey: "contract_staff" }]) }
    };
    const readService = new ContractReadService(readPrisma as never);
    const recent = await readService.listRecent(20, [projectId], { actorUserId: "u1", numericProtocol: "2" });
    expect(recent.rows).toHaveLength(1);
    expect(recent.rows[0]).toMatchObject({ contractVersionId: "v-orig", amountYuan: "700.0000" });
  });
});
