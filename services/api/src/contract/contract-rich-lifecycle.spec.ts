import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { ApprovalFormService } from "../approval/approval-form.service";
import { ContractHtmlDocumentService } from "../contract-html-document/contract-html-document.service";
import { contractCounterpartyScanObjectPrefix, contractRichBodyObjectPrefix } from "../file/contract-rich-body-file";
import { ContractReadService } from "./contract-read.service";
import { ContractDutyNotificationService } from "./contract-duty-notification.service";
import { ContractV2ArchiveService } from "./contract-v2-archive.service";
import { ContractV2SubmissionService } from "./contract-v2-submission.service";
import { ContractVersionActivationService } from "./contract-version-activation.service";
import { readContractV2LifecycleContext } from "./contract-v2-lifecycle-context";
import { contractParallelDutyIdentity, hasActiveContractGlobalRole } from "./contract-parallel-duty-access";
import { snapshotApprovalSignature } from "../approval/approval-signature-snapshot";

jest.mock("./contract-draft-lifecycle", () => ({
  ...jest.requireActual("./contract-draft-lifecycle"),
  lockContractDraftMutationBoundary: async (tx: Prisma.TransactionClient, id: string) => ({
    version: await tx.contractVersion.findUnique({ where: { id } }), formalBlockers: []
  })
}));
jest.mock("./contract-parallel-duty-access", () => ({
  ...jest.requireActual("./contract-parallel-duty-access"),
  contractParallelDutyIdentity: jest.fn(),
  hasActiveContractGlobalRole: jest.fn()
}));
jest.mock("../approval/approval-signature-snapshot", () => ({
  ...jest.requireActual("../approval/approval-signature-snapshot"),
  snapshotApprovalSignature: jest.fn()
}));

const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const date = new Date("2026-01-02T10:00:00Z");

it("提交冻结正文和乙方回传件，依次交付审批单、盖章待办和归档生效", async () => {
  const document = await PDFDocument.create();
  document.addPage();
  const pdf = Buffer.from(await document.save());
  const signature = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aW1cAAAAASUVORK5CYII=", "base64");
  const versionId = randomUUID();
  const contract = { id: randomUUID(), projectId: "project", code: null as string | null, ownerUserId: "handler",
    updatedAt: date, name: "测试材料合同", counterparty: "供货商", contractTypeKey: "material_purchase", source: "system", companyEntityId: "company" };
  const company = { id: "company", name: "测试公司", versionId: "company-v1", versionNo: 1, unifiedSocialCreditCode: "test-credit", registeredAddress: "测试地址" };
  const project = { id: contract.projectId, isActive: true, name: "测试项目", operatingLedgerEffectiveDate: null };
  const participant = { id: "participant", projectId: project.id, companyEntityId: company.id, companyEntityVersionId: company.versionId, effectiveFrom: date };
  const version = { id: versionId, contractId: contract.id, status: "draft", numericProtocolVersion: 2, versionNo: 1,
    changeType: "original", draftRevision: 3, documentContentRevision: 1, documentContentFingerprint: null as string | null,
    signingSubjectType: "draft_unconfirmed", amountCents: 2500n, amountYuan: new Prisma.Decimal("25.0000"),
    amountLimitType: "capped", pricingNature: "fixed_total", amountSource: "manual", updatedAt: date, clauseSnapshot: [],
    draftData: { contractName: contract.name, contractBasics: { relationship: "inside" }, companyEntitySelection: company } };
  const parties = [{ id: "party-b", contractVersionId: versionId, roleKey: "party_b", displayOrder: 0, businessPartyVersionId: null, snapshot: { name: "供货商" } }];
  const files = new Map<string, { id: string; mimeType: string; originalName: string; objectKey: string; storageStatus: string; sizeBytes: number; contentSha256: string; buffer: Buffer }>();
  function addFile(objectKey: string, originalName: string, buffer = pdf, mimeType = "application/pdf") {
    const id = randomUUID();
    const file = { id, objectKey, originalName, mimeType, buffer, sizeBytes: buffer.length, storageStatus: "active", contentSha256: sha(buffer) };
    files.set(id, file);
    return file;
  }
  const sign = addFile("signature", "签名.png", signature, "image/png");
  let round: Prisma.ApprovalInstanceUncheckedCreateInput | undefined;
  let task: Prisma.ContractSealTaskUncheckedCreateInput | undefined;
  let submission: Prisma.ContractDraftSubmissionRequestUncheckedCreateInput | undefined;
  let archive: Prisma.ContractArchiveFileUncheckedCreateInput | undefined;
  const attachments: Prisma.ContractDraftAttachmentUncheckedCreateInput[] = [];
  const evidence: Prisma.ContractArchiveEvidenceFileUncheckedCreateInput[] = [];
  const archiveReviews: Array<Record<string, unknown>> = [];
  const reviews: Prisma.ApprovalActionLogUncheckedCreateInput[] = [];
  const smsEvents = new Map<string, Prisma.AuditLogCreateManyInput>();
  const auditor = { record: jest.fn() };
  const users = { handler: "13800000001", reviewer: "13800000002", director: "13800000003", contractDirector: "13800000004" } as Record<string, string>;
  const tx = {
    contractBusinessTemplate: { findUnique: jest.fn(async () => null) },
    $queryRaw: async (sql: Prisma.Sql) => sql.text.includes('FROM "ContractVersion" v JOIN "AuditLog"') ? [{ actorUserId: "handler" }]
      : sql.text.includes("pg_try_advisory_xact_lock") ? [{ acquired: true }] : [],
    contract: { findUnique: async () => contract, findUniqueOrThrow: async () => contract, findMany: async () => [contract],
      update: async ({ data }: { data: object }) => Object.assign(contract, data) },
    contractVersion: { findUnique: async () => version, findUniqueOrThrow: async () => version, findMany: async () => [version],
      update: async ({ data }: { data: object }) => Object.assign(version, data) },
    companyEntity: { findUnique: async () => ({ isActive: true, dataStatus: "complete", currentVersionNo: 1 }) },
    companyEntityVersion: { findUnique: async () => ({ ...company, id: company.versionId, companyEntityId: company.id }) },
    projectParticipatingCompany: { findMany: async () => [participant], findUnique: async () => participant },
    project: { findUnique: async () => project, findUniqueOrThrow: async () => project, findMany: async () => [project] },
    contractPartySnapshot: { findMany: async () => parties },
    contractBill: { findMany: async () => [] }, contractBillRow: { findMany: async () => [] },
    paymentTermsVersion: { findFirst: async () => null, findMany: async () => [], updateMany: async () => ({ count: 0 }) },
    contractDraftAttachment: { findMany: async () => attachments },
    contractDraftEditLease: { findUnique: async () => ({ holderUserId: "handler", expiresAt: new Date(Date.now() + 60_000), tokenHash: sha("lease") }) },
    fileObject: { findUnique: async ({ where }: { where: { id: string } }) => files.get(where.id) ?? null,
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => files.get(where.id),
      findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.flatMap(id => files.get(id) ?? []) },
    approvalInstance: {
      findUnique: async () => round, findFirst: async () => round, findMany: async () => round ? [round] : [],
      create: async ({ data }: { data: Prisma.ApprovalInstanceUncheckedCreateInput }) => (round = { ...data, id: randomUUID(), updatedAt: date, createdAt: date }),
      update: async ({ data }: { data: object }) => Object.assign(round!, data)
    },
    approvalActionLog: {
      findMany: async () => reviews, findFirst: async () => reviews.at(-1) ?? null,
      create: async ({ data }: { data: Prisma.ApprovalActionLogUncheckedCreateInput }) => {
        const review = { ...data, id: randomUUID(), createdAt: date };
        reviews.push(review);
        return review;
      }
    },
    contractSealTask: {
      findFirst: async () => task, findUnique: async () => task, findMany: async () => task ? [task] : [],
      create: async ({ data }: { data: Prisma.ContractSealTaskUncheckedCreateInput }) => (task = { ...data, id: randomUUID() }),
      update: async ({ data }: { data: object }) => Object.assign(task!, data)
    },
    contractDraftSubmissionRequest: {
      findUnique: async () => submission,
      create: async ({ data }: { data: Prisma.ContractDraftSubmissionRequestUncheckedCreateInput }) => (submission = data)
    },
    contractArchiveFile: {
      count: async () => archive ? 1 : 0, findUnique: async () => archive, findFirst: async () => archive, findMany: async () => archive ? [archive] : [],
      create: async ({ data }: { data: Prisma.ContractArchiveFileUncheckedCreateInput }) => (archive = {
        ...data, authoritySha256: "b".repeat(64), fileManifestSha256: "c".repeat(64), authoritySnapshot: {
          ...data.authoritySnapshot as Prisma.InputJsonObject, sourceBasisSha256: "d".repeat(64)
        }
      })
    },
    contractArchiveEvidenceFile: {
      create: async ({ data }: { data: Prisma.ContractArchiveEvidenceFileUncheckedCreateInput }) => evidence.push(data),
      findMany: async () => evidence
    },
    contractV2ArchiveReview: {
      findUnique: async ({ where }: { where: { id: string } }) => archiveReviews.find(item => item.id === where.id) ?? null,
      findFirst: async ({ where }: { where?: Record<string, unknown> } = {}) =>
        [...archiveReviews].reverse().find(item =>
          (!where?.contractVersionId || item.contractVersionId === where.contractVersionId) &&
          (!where?.status || item.status === where.status)
        ) ?? null,
      findMany: async ({ where }: { where?: Record<string, unknown> } = {}) =>
        archiveReviews.filter(item =>
          (!where?.status || item.status === where.status)
        ),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const created = { id: randomUUID(), createdAt: date, updatedAt: date, reviewedAt: null, reviewedByUserId: null, returnReason: null, archiveFileId: null, ...data };
        archiveReviews.push(created);
        return created;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = archiveReviews.find(item => item.id === where.id);
        if (row) Object.assign(row, data, { updatedAt: date });
        return row;
      }
    },
    contractEconomicReview: { findMany: async () => [] },
    user: { findUnique: async ({ where }: { where: { id: string } }) => ({ name: where.id, isActive: true, phone: users[where.id] }),
      findMany: async () => Object.keys(users).map(id => ({ id, name: id })) },
    position: { findMany: async ({ where }: { where: { key: { in: string[] } } }) => where.key.in.map(id => ({ id, key: id })),
      findUnique: async ({ where }: { where: { key: string } }) => where.key === "contract_director" ? { id: "pos-contract-director", key: "contract_director" } : null },
    userPosition: {
      findFirst: async ({ where }: { where: { userId: string; positionId: string } }) =>
        where.userId === "contractDirector" && where.positionId === "pos-contract-director" ? { id: "up-cd" } : null,
      findMany: async ({ where }: { where?: { positionId?: { in: string[] } } } = {}) =>
        where?.positionId?.in
          ? where.positionId.in.map(id => ({ userId: id === "comprehensive_director" ? "director" : "reviewer" }))
          : []
    },
    projectMember: {
      findMany: async () => [],
      findFirst: async ({ where }: { where?: { userId?: string } } = {}) => where?.userId === "handler" ? { id: "membership" } : null
    },
    approvalDelegation: { groupBy: async () => [] },
    auditLog: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.flatMap(id => smsEvents.get(id) ?? []),
      createMany: async ({ data }: { data: Prisma.AuditLogCreateManyInput[] }) => {
        const before = smsEvents.size;
        for (const event of data) if (event.id) smsEvents.set(event.id, event);
        return { count: smsEvents.size - before };
      }
    }
  };
  let transactions = 0;
  const prisma = { ...tx, $transaction: async <T>(run: (client: typeof tx) => Promise<T>) => {
    transactions++;
    try { return await run(tx); } finally { transactions--; }
  }, $queryRaw: async () => [...smsEvents.values()].filter(event => event.action === "queued") };
  const auth = { confirmPassword: jest.fn() };
  const fileService = {
    uploadPrivateFile: async ({ originalName }: { originalName: string }) => addFile(`${contractRichBodyObjectPrefix(versionId)}body.pdf`, originalName),
    getFileBuffer: async (id: string) => ({ file: files.get(id), buffer: files.get(id)!.buffer }),
    discardUnlinkedContractRichBodyPdf: jest.fn(),
    assertCanAttachUnlinkedFile: jest.fn(),
    assertCanDownloadContractApprovalForm: jest.fn(),
    assertApprovalFormArchiveAnchor: jest.fn()
  };
  const sendDutyIntent = jest.fn(async () => {
    expect(transactions).toBe(0);
    return { status: "accepted" };
  });
  const notifications = new ContractDutyNotificationService(prisma as never, { available: () => true, sendDutyIntent } as never);
  const drain = jest.spyOn(notifications, "afterCommit");
  const identity = jest.mocked(contractParallelDutyIdentity);
  identity.mockImplementation(async (_tx, input, _project, actor, index) => {
    const node = (input.frozenNodes as Array<{ approvedRoleKeys: string[]; roleKeys: Array<"material_director" | "contract_director" | "project_manager" | "finance_director" | "chairman"> }>)[index];
    return actor === "reviewer" && !node.approvedRoleKeys.length
      ? { approvedRoleKey: node.roleKeys[0], representedUserId: actor, viaAssignment: false, delegationId: null } : null;
  });
  jest.mocked(hasActiveContractGlobalRole).mockImplementation(async (_tx, actor) => actor === "director");
  jest.mocked(snapshotApprovalSignature).mockResolvedValue({ fileId: sign.id, sha256: sign.contentSha256, versionId: "sign-version", actorName: "审签人" });
  const body = new ContractHtmlDocumentService(prisma as never, {
    visibleRequestedProjectIdsInTransaction: async () => [project.id],
    effectiveRoleScopesInTransaction: async () => ({ globalRoleKeys: [], projectRoleKeys: ["contract_staff"] })
  } as never, { assertCanReadVersionFile: jest.fn() } as never, auditor as never, fileService as never,
  { render: async () => pdf } as never, { assertCanWrite: jest.fn(), isFrozen: () => false } as never);
  await body.generate(versionId, "handler", {});
  await body.save(versionId, "handler", { html: "<p>编辑后的合同正文</p>" });
  const generated = await body.generatePdf(versionId, "handler");
  expect(await body.readPdf(versionId, "handler")).toMatchObject({ buffer: pdf });
  const approvalNodes = [
    ["物资主管", "material_director"], ["合同部主管", "contract_director"], ["项目经理", "project_manager"],
    ["财务主管", "finance_director"], ["董事长", "chairman"]
  ].map(([name, role]) => ({
    protocolVersion: 1, executionMode: "parallel", name, mode: "any", roleKeys: [role], approvedRoleKeys: []
  }));
  const route = { freezeNewContractRoute: async () => approvalNodes };
  const submissions = new ContractV2SubmissionService(prisma as never, fileService as never, route as never,
    { allocateDaily: async () => "HT-001" } as never, auditor as never, auth as never, notifications);
  const intent = { bodySource: "rich_html_pdf" as const, submissionProtocolVersion: 2 as const, idempotencyKey: randomUUID(),
    expectedRevision: version.draftRevision, documentContentFingerprint: generated.contentSha256, documentContentRevision: generated.revision };
  // CON-15: 提交内部审批时不强制要求预先上传乙方盖章回传件；若传了重复回传件仍严格拦截。
  const scan = addFile(`${contractCounterpartyScanObjectPrefix(versionId)}party-b.pdf`, "乙方盖章.pdf");
  attachments.push({ contractVersionId: versionId, slotKey: "counterparty_signed", fileId: scan.id, displayOrder: 0, createdByUserId: "handler" });
  await expect(submissions.submit(versionId, "handler", { ...intent, counterpartySignedFileIds: [scan.id, scan.id] }, "lease")).rejects.toThrow(/最多上传 20 份且不能重复/u);
  expect(round).toBeUndefined();
  const payload = { ...intent, counterpartySignedFileIds: [] as string[] };
  const receipt = await submissions.submit(versionId, "handler", payload, "lease");
  await drain.mock.results.at(-1)?.value;
  expect(receipt).toMatchObject({ status: "in_approval", formalCode: "HT-001" });
  expect(await submissions.submit(versionId, "handler", payload)).toEqual(receipt);
  expect(await submissions.getSubmissionResult(versionId, "handler", intent.idempotencyKey)).toMatchObject({ status: "submitted", intent: { bodySource: "rich_html_pdf", counterpartySignedFileIds: [] } });
  expect(sendDutyIntent).toHaveBeenCalledWith(users.reviewer, expect.objectContaining({ dutyName: "合同部主管" }));

  const approvalForm = new ApprovalFormService(prisma as never, fileService as never, auditor as never, auth as never);
  const downloadForm = () => approvalForm.renderForDownload("contract_version", versionId, "handler", "test-password", "核对本轮审批");
  expect(await downloadForm()).toMatchObject({ fileName: "《测试材料合同》-合同审批单.pdf" });
  for (const expectedNodeIndex of approvalNodes.keys()) {
    const approved = await submissions.reviewIfV2(versionId, "reviewer", { decision: "approve", expectedNodeIndex,
      expectedApprovalInstanceId: receipt.approvalInstanceId, expectedApprovalUpdatedAt: date.toISOString(), expectedContractUpdatedAt: date.toISOString() });
    await drain.mock.results.at(-1)?.value;
    expect(approved?.status).toBe(expectedNodeIndex === approvalNodes.length - 1 ? "approved_pending_seal" : "in_approval");
  }
  expect(sendDutyIntent).toHaveBeenCalledWith(users.director, expect.objectContaining({ dutyName: "确认已盖章" }));

  // The document store is an in-memory adapter. Render the approved form through the public path.
  jest.spyOn(approvalForm, "getOrCreateByBusiness").mockResolvedValue({ id: "form-document", fileId: generated.pdfFileId,
    approvalInstanceId: receipt.approvalInstanceId } as never);
  const finalForm = await downloadForm();
  expect(finalForm.fileName).toBe("《测试材料合同》-合同审批单.pdf");
  expect((await PDFDocument.load(finalForm.buffer)).getPageCount()).toBeGreaterThan(0);

  expect(await readContractV2LifecycleContext(tx as never, contract as never, version as never, "director", false)).toMatchObject({
    state: "pending_seal", webWriteReleased: true, sealAction: { enabled: true }
  });
  const coordinates = { expectedApprovalInstanceId: receipt.approvalInstanceId, expectedSealTaskId: task!.id!,
    documentContentRevision: generated.revision, documentContentFingerprint: generated.contentSha256 };
  expect(await submissions.confirmSeal(versionId, "director", { ...coordinates, confirmed: true })).toMatchObject({ status: "seal_approved_pending_archive" });
  await drain.mock.results.at(-1)?.value;
  expect(sendDutyIntent).toHaveBeenCalledWith(users.handler, expect.objectContaining({ dutyName: "上传双方签章原件归档" }));
  expect(await readContractV2LifecycleContext(tx as never, contract as never, version as never, "handler", false)).toMatchObject({
    state: "pending_archive",
    archiveMode: "submit_for_director_confirm",
    webWriteReleased: true,
    archiveAction: { enabled: false },
    submitArchiveAction: { enabled: true }
  });
  const archives = new ContractV2ArchiveService(prisma as never, fileService as never, auditor as never, new ContractVersionActivationService());
  const archiveIntent = { ...coordinates, archiveProtocolVersion: 2 as const, archiveSource: "generated_approval" as const,
    idempotencyKey: randomUUID(), confirmedMatchingSignedDocument: true as const };
  const signed = addFile("signed", "双方盖章.pdf");
  // Ordinary contract_staff cannot bypass contract_director dual-control confirmation (#515-B2).
  await expect(archives.archive(versionId, "handler", { ...archiveIntent, fileIds: [signed.id] })).rejects.toThrow(/合同部主管二次确认/u);
  // CON-15: 双方已签归档确认环节仍严格强制上传至少 1 份双方盖章扫描件。
  await expect(archives.submitForDirectorConfirm(versionId, "handler", { ...coordinates, fileIds: [], confirmedMatchingSignedDocument: true })).rejects.toThrow(/1 至 20 份不同的双方盖章扫描件/u);
  await expect(archives.submitForDirectorConfirm(versionId, "handler", { ...coordinates, fileIds: [generated.pdfFileId], confirmedMatchingSignedDocument: true })).rejects.toThrow(/分开上传/u);
  const firstSubmitted = await archives.submitForDirectorConfirm(versionId, "handler", {
    ...coordinates,
    fileIds: [signed.id],
    confirmedMatchingSignedDocument: true
  });
  expect(firstSubmitted).toMatchObject({ status: "pending_confirm", fileIds: [signed.id] });
  expect(await readContractV2LifecycleContext(tx as never, contract as never, version as never, "contractDirector", false)).toMatchObject({
    state: "pending_archive_confirm",
    archiveMode: "director_review",
    confirmArchiveAction: { enabled: true },
    returnArchiveAction: { enabled: true }
  });
  await archives.returnSubmission(versionId, firstSubmitted.reviewId, "contractDirector", { reason: "盖章页模糊，请重新扫描" });
  expect(await readContractV2LifecycleContext(tx as never, contract as never, version as never, "handler", false)).toMatchObject({
    state: "pending_archive",
    lastReturnedArchiveReview: { returnReason: "盖章页模糊，请重新扫描" }
  });
  const resubmitted = await archives.submitForDirectorConfirm(versionId, "handler", {
    ...coordinates,
    fileIds: [signed.id],
    confirmedMatchingSignedDocument: true
  });
  expect(await archives.confirmSubmission(versionId, resubmitted.reviewId, "contractDirector", {
    idempotencyKey: archiveIntent.idempotencyKey,
    confirmedMatchingSignedDocument: true
  })).toMatchObject({ status: "effective", fileIds: [signed.id] });
  expect(version.status).toBe("effective");
  expect(evidence).toMatchObject([{ fileId: signed.id, displayOrder: 0 }]);
  const ledger = await new ContractReadService(prisma as never).listRecent(10, [project.id], {
    actorUserId: "handler", numericProtocol: "2"
  });
  expect(ledger.rows).toEqual([expect.objectContaining({ contractVersionId: versionId, status: "effective", contractNo: "HT-001" })]);
});

// Legacy per-service direct dispatch protocol tests run with digest batching disabled.
const __origApprovalSmsDigestEnabled = process.env.APPROVAL_SMS_DIGEST_ENABLED;
beforeEach(() => { process.env.APPROVAL_SMS_DIGEST_ENABLED = "false"; });
afterAll(() => {
  if (__origApprovalSmsDigestEnabled === undefined) delete process.env.APPROVAL_SMS_DIGEST_ENABLED;
  else process.env.APPROVAL_SMS_DIGEST_ENABLED = __origApprovalSmsDigestEnabled;
});
